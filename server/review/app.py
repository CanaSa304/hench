"""商品评价服务：对外提供商品评价列表、统计、发布接口，数据落在 server/review/review.db。

运行：
    python app.py                # 默认 http://127.0.0.1:5011
    python app.py --port 6011

接口：
    GET    /api/health                      健康检查
    GET    /api/reviews?pid=&page=&limit=   某商品评价列表
    GET    /api/reviews/<pid>/stats         评分统计 { count, avg, distribution }
    GET    /api/reviews/mine                我的评价
    POST   /api/reviews                     发布评价 { pid, rating, content, images?, anonymous? }
    POST   /api/reviews/<rid>/reply          商家 / 客服回复评价（管理端）
"""
from __future__ import annotations

import argparse
import json
import urllib.parse
import urllib.request

from flask import Flask, jsonify, request

import db

db.init_db()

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
    return ok({"db": db.DB_PATH, "service": "review"})


def _current_user() -> dict | None:
    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    else:
        token = request.args.get("token", "")
    if not token:
        return None
    return db.get_user_by_token(token)


def _is_admin(token: str) -> bool:
    """校验当前登录用户是否为管理员（经 manager 服务）。"""
    user = db.get_user_by_token(token)
    if user is None:
        return False
    uuid = user.get("uuid") or ""
    if not uuid:
        return False
    url = f"http://{MANAGER_BASE}/api/admins/check?uuid=" + urllib.parse.quote(uuid)
    try:
        req = urllib.request.Request(url)
        with urllib.request.urlopen(req, timeout=5) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return False
    return bool(body.get("code") == 0 and body.get("data", {}).get("isAdmin"))


@app.route("/api/reviews", methods=["GET", "OPTIONS"])
def list_reviews():
    if request.method == "OPTIONS":
        return ("", 204)
    pid = request.args.get("pid", "").strip()
    if not pid:
        return fail("缺少商品编号", status=400)
    try:
        page = int(request.args.get("page", 1))
    except ValueError:
        page = 1
    try:
        limit = int(request.args.get("limit", 50))
    except ValueError:
        limit = 50
    return ok(db.list_reviews(pid, page, limit))


@app.route("/api/reviews/<pid>/stats", methods=["GET", "OPTIONS"])
def review_stats(pid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    return ok(db.get_stats(pid))


@app.route("/api/reviews/mine", methods=["GET", "OPTIONS"])
def my_reviews():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_my_reviews(user["username"]))


@app.route("/api/reviews", methods=["POST", "OPTIONS"])
def add_review():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    try:
        review = db.add_review(
            user["username"],
            {
                "pid": body.get("pid"),
                "rating": body.get("rating", 5),
                "content": body.get("content", ""),
                "images": body.get("images") or [],
                "anonymous": body.get("anonymous"),
                "nickname": user["nickname"] or user["username"],
            },
        )
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(review, message="评价成功")


@app.route("/api/reviews/admin/stats", methods=["GET", "OPTIONS"])
def admin_stats():
    """管理员：全站评价概览（均分 / 星级分布 / 待回复）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.get_admin_stats())


@app.route("/api/reviews/admin/all", methods=["GET", "OPTIONS"])
def admin_list_reviews():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    pid = request.args.get("pid", "").strip()
    try:
        rating = int(request.args.get("rating", 0))
    except ValueError:
        rating = 0
    try:
        page = int(request.args.get("page", 1))
    except ValueError:
        page = 1
    try:
        limit = int(request.args.get("limit", 50))
    except ValueError:
        limit = 50
    return ok(db.list_all_reviews(
        page, limit, pid, rating,
        keyword=request.args.get("keyword", ""),
        replied=request.args.get("replied", ""),
    ))


@app.route("/api/reviews/<int:rid>", methods=["DELETE", "OPTIONS"])
def admin_delete_review(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    if not db.delete_review(rid):
        return fail("评价不存在", code=404, status=404)
    return ok({"id": rid}, message="已删除")


@app.route("/api/reviews/<int:rid>/reply", methods=["POST", "OPTIONS"])
def merchant_reply(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员 / 客服）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    content = (body.get("content") or "").strip()
    try:
        review = db.reply_review(rid, content)
    except ValueError as e:
        return fail(str(e), status=400)
    if review is None:
        return fail("评价不存在", code=404, status=404)
    return ok(review, message="已回复")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="商品评价服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["review"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"评价服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
