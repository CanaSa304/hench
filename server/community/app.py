"""UGC 商品社区服务：用户晒单 / 种草内容的发布、浏览、点赞与评论。

数据落在 server/community/community.db。

运行：
    python app.py                # 默认 http://127.0.0.1:5016
    python app.py --port 6016

接口：
    GET    /api/health                              健康检查
    GET    /api/community/posts                     帖子列表 ?topic=&pid=&author=&sort=latest|hot&page=&limit=
    POST   /api/community/posts                     发布帖子 { title, content, images[], topics[], pid?, rating? }
    GET    /api/community/posts/<id>                帖子详情（并累计浏览量）
    DELETE /api/community/posts/<id>                删除帖子（本人或管理员）
    PUT    /api/community/posts/<id>/status         置顶 / 隐藏（管理端）：{ status: normal|top|hidden }
    POST   /api/community/posts/<id>/like           点赞 / 取消点赞 -> { liked, like_count }
    GET    /api/community/posts/<id>/comments       评论列表
    POST   /api/community/posts/<id>/comments       发表评论 { content, reply_to? }
    DELETE /api/community/comments/<id>             删除评论（本人或管理员）
    GET    /api/community/topics                    热门话题 [{ name, count }]
    GET    /api/community/mine                      我发布的帖子（需登录）

鉴权：发布 / 点赞 / 评论需登录（Bearer token 经共享用户库校验）；管理员可置顶、隐藏、
删除任意内容。
"""
from __future__ import annotations

import argparse
import base64
import json
import urllib.parse
import urllib.request

import os
import uuid

from flask import Flask, jsonify, request, send_from_directory
from werkzeug.utils import secure_filename

import db

db.init_db()

# 社区图片上传目录（经网关 /community/uploads/<file> 访问）
UPLOAD_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)
_ALLOWED_EXT = ("png", "jpg", "jpeg", "gif", "webp", "bmp")

import json as _cfg_json
import os as _cfg_os
_CFG_ROOT = _cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.abspath(__file__))))
with open(_cfg_os.path.join(_CFG_ROOT, "miniapp", "config.json"), encoding="utf-8") as _cfg_f:
    CFG = _cfg_json.load(_cfg_f)

MANAGER_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["manager"])

app = Flask(__name__)
try:
    app.json.ensure_ascii = False
except AttributeError:
    app.config["JSON_AS_ASCII"] = False


def ok(data=None, **extra):
    payload = {"code": 0, "message": "ok"}
    if data is not None:
        payload["data"] = data
    payload.update(extra)
    return jsonify(payload)


def fail(message: str, code: int = 1, status: int = 400):
    return jsonify({"code": code, "message": message}), status


@app.after_request
def add_cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
    return resp


@app.route("/api/health")
def health():
    return ok({"db": db.DB_PATH, "service": "community", "posts": db.list_posts(limit=1)["total"]})


# ----------------------------- 图片上传（UGC 配图） -----------------------------

@app.route("/uploads/<path:filename>")
def serve_upload(filename: str):
    """静态访问社区图片（经网关 /community/uploads/<file> 转发）。"""
    return send_from_directory(UPLOAD_DIR, filename)


@app.route("/api/community/upload", methods=["POST", "OPTIONS"])
def upload_image():
    """上传晒单配图：{ data(base64 或 dataURL), filename } -> { url }（需登录）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    data = (body.get("data") or "").strip()
    filename = (body.get("filename") or "image.png").strip()
    if not data:
        return fail("缺少图片数据", status=400)
    if "," in data and data.split(",", 1)[0].lower().startswith("data:"):
        data = data.split(",", 1)[1]
    try:
        raw = base64.b64decode(data)
    except Exception:
        return fail("图片数据无效", status=400)
    if len(raw) > 5 * 1024 * 1024:
        return fail("图片过大（上限 5MB）", status=400)
    ext = (secure_filename(filename).rsplit(".", 1)[-1] if "." in filename else "png").lower()
    if ext not in _ALLOWED_EXT:
        ext = "png"
    fname = uuid.uuid4().hex + "." + ext
    with open(os.path.join(UPLOAD_DIR, fname), "wb") as f:
        f.write(raw)
    return ok({"url": "/community/uploads/" + fname}, message="上传成功")


def _token() -> str:
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:].strip()
    return request.args.get("token", "").strip()


def _current_user() -> dict | None:
    return db.get_user_by_token(_token())


def _is_admin(token: str = "") -> bool:
    token = token or _token()
    user = db.get_user_by_token(token)
    if user is None:
        return False
    uuid = user.get("uuid") or ""
    if not uuid:
        return False
    url = f"http://{MANAGER_BASE}/api/admins/check?uuid=" + urllib.parse.quote(uuid)
    try:
        with urllib.request.urlopen(urllib.request.Request(url), timeout=5) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return False
    return bool(body.get("code") == 0 and body.get("data", {}).get("isAdmin"))


def _int(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


# ----------------------------- 帖子列表 / 详情 -----------------------------

@app.route("/api/community/posts", methods=["GET", "OPTIONS"])
def list_posts():
    if request.method == "OPTIONS":
        return ("", 204)
    viewer = ""
    user = _current_user()
    if user:
        viewer = user["username"]
    token = _token()
    is_admin = bool(token and _is_admin(token))
    return ok(db.list_posts(
        topic=(request.args.get("topic") or "").strip(),
        pid=(request.args.get("pid") or "").strip(),
        author=(request.args.get("author") or "").strip(),
        sort=(request.args.get("sort") or "latest").strip(),
        page=_int(request.args.get("page", 1), 1),
        limit=_int(request.args.get("limit", 20), 20),
        viewer=viewer,
        include_hidden=is_admin,
        status=(request.args.get("status") or "").strip() if is_admin else "",
        keyword=(request.args.get("keyword") or "").strip() if is_admin else "",
    ))


@app.route("/api/community/admin/stats", methods=["GET", "OPTIONS"])
def admin_stats():
    """管理员：社区内容概览（帖子 / 置顶 / 隐藏 / 评论 / 点赞 / 浏览）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    if not _is_admin():
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.get_admin_stats())


@app.route("/api/community/posts", methods=["POST", "OPTIONS"])
def add_post():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    data = dict(body)
    data["nickname"] = user["nickname"] or user["username"]
    data["avatar"] = user["avatar"] or ""
    try:
        post = db.create_post(user["username"], data)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(post, message="发布成功")


@app.route("/api/community/posts/<int:post_id>", methods=["GET", "OPTIONS"])
def post_detail(post_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    viewer = ""
    user = _current_user()
    if user:
        viewer = user["username"]
    post = db.get_post(post_id, viewer=viewer)
    if post is None:
        return fail("内容不存在", code=404, status=404)
    # 被管理员隐藏的内容不能再通过详情接口直接读取（作者本人仍可见）
    if post.get("status") == "hidden" and (post.get("author") or "") != viewer:
        return fail("内容不存在", code=404, status=404)
    return ok(post)


@app.route("/api/community/posts/<int:post_id>", methods=["DELETE", "OPTIONS"])
def remove_post(post_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    force = _is_admin()
    if not db.delete_post(post_id, user["username"], force=force):
        return fail("内容不存在或只能删除自己的内容", code=403, status=403)
    return ok({"id": post_id}, message="已删除")


@app.route("/api/community/posts/<int:post_id>/status", methods=["PUT", "OPTIONS"])
def change_status(post_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    if not _is_admin():
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        post = db.set_status(post_id, (body.get("status") or "").strip())
    except ValueError as e:
        return fail(str(e), status=400)
    if post is None:
        return fail("内容不存在", code=404, status=404)
    return ok(post, message="已更新")


# ----------------------------- 点赞 / 评论 -----------------------------

@app.route("/api/community/posts/<int:post_id>/like", methods=["POST", "OPTIONS"])
def like_post(post_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    result = db.toggle_like(post_id, user["username"])
    if result is None:
        return fail("内容不存在", code=404, status=404)
    return ok(result, message="已点赞" if result["liked"] else "已取消点赞")


@app.route("/api/community/posts/<int:post_id>/comments", methods=["GET", "OPTIONS"])
def list_post_comments(post_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    return ok(db.list_comments(post_id, _int(request.args.get("limit", 100), 100)))


@app.route("/api/community/posts/<int:post_id>/comments", methods=["POST", "OPTIONS"])
def add_post_comment(post_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    body = dict(body)
    body["nickname"] = user["nickname"] or user["username"]
    try:
        comment = db.add_comment(post_id, user["username"], body)
    except ValueError as e:
        return fail(str(e), status=400)
    if comment is None:
        return fail("内容不存在", code=404, status=404)
    return ok(comment, message="评论成功")


@app.route("/api/community/comments/<int:comment_id>", methods=["DELETE", "OPTIONS"])
def remove_comment(comment_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    force = _is_admin()
    if not db.delete_comment(comment_id, user["username"], force=force):
        return fail("评论不存在或只能删除自己的评论", code=403, status=403)
    return ok({"id": comment_id}, message="已删除")


# ----------------------------- 话题 / 我的 -----------------------------

@app.route("/api/community/topics", methods=["GET", "OPTIONS"])
def topics():
    if request.method == "OPTIONS":
        return ("", 204)
    return ok(db.list_topics(_int(request.args.get("limit", 20), 20)))


@app.route("/api/community/mine", methods=["GET", "OPTIONS"])
def my_posts():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_my_posts(user["username"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="UGC 商品社区服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["community"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"社区服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
