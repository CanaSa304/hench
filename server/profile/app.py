"""用户资料服务：对外提供资料查询 / 更新 / 头像上传接口。

运行：
    python app.py                # 默认 http://127.0.0.1:5002
    python app.py --port 6002

接口：
    GET    /api/health                      健康检查
    GET    /api/profile                     获取当前用户资料 {username, avatar}
    PUT    /api/profile                     更新资料 {username?, avatar?}
    POST   /api/profile/avatar              上传头像（multipart: file），返回 {avatar}
    GET    /avatar/<filename>               访问已上传的头像图片

头像图片保存在 server/profile picture/，文件名使用 UUID（保留原扩展名）。
"""
from __future__ import annotations

import argparse
import os
import uuid

from flask import Flask, jsonify, request, send_from_directory
from werkzeug.utils import secure_filename

import db

# 集中配置：读取 miniapp/config.json（前后端共享，IP / 端口改这里即可）
import json as _cfg_json
import os as _cfg_os
_CFG_ROOT = _cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.abspath(__file__))))
with open(_cfg_os.path.join(_CFG_ROOT, "miniapp", "config.json"), encoding="utf-8") as _cfg_f:
    CFG = _cfg_json.load(_cfg_f)

app = Flask(__name__)
try:  # Flask >= 2.3
    app.json.ensure_ascii = False
except AttributeError:  # pragma: no cover
    app.config["JSON_AS_ASCII"] = False

ALLOWED_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"}
MAX_CONTENT_LENGTH = 8 * 1024 * 1024  # 8MB
app.config["MAX_CONTENT_LENGTH"] = MAX_CONTENT_LENGTH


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
    """方便小程序开发者工具 / 本地页面直接调试。"""
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
    return resp


@app.route("/api/health")
def health():
    return ok({"db": db.DB_PATH, "picture_dir": db.PICTURE_DIR, "service": "profile"})


def _current_user() -> dict | None:
    """从 Authorization: Bearer <token> 解析当前登录用户（复用 contact 用户库）。"""
    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    else:
        token = request.args.get("token", "")
    if not token:
        return None
    return db.get_user_by_token(token)


# ----------------------------- 资料 -----------------------------

@app.route("/api/profile")
def profile():
    """读取资料（公开只读信息：username/nickname/avatar）。"""
    username = (request.args.get("username") or "").strip()
    if not username:
        return fail("缺少 username", status=400)
    user = db.get_user(username)
    return ok({
        "username": user["username"],
        "nickname": user.get("nickname") or user["username"],
        "avatar": user["avatar"],
    })


@app.route("/api/profile", methods=["PUT", "POST", "OPTIONS"])
def update_profile():
    """更新资料：必须登录，且只能修改当前登录账号自己的资料。"""
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    username = user["username"]

    body = request.get_json(silent=True) or {}
    nickname = body.get("nickname")
    avatar = body.get("avatar")

    if nickname is not None:
        nickname = (str(nickname).strip())[:40]
    if avatar is not None and not _is_safe_filename(str(avatar)):
        avatar = None

    user = db.update_user(username=username, nickname=nickname, avatar=avatar)
    return ok({
        "username": user["username"],
        "nickname": user.get("nickname") or user["username"],
        "avatar": user["avatar"],
    })


# ----------------------------- 头像上传 -----------------------------

@app.route("/api/profile/avatar", methods=["POST", "OPTIONS"])
def upload_avatar():
    if request.method == "OPTIONS":
        return ("", 204)

    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)

    file = request.files.get("file")
    if file is None or not file.filename:
        return fail("未收到文件", status=400)

    ext = os.path.splitext(secure_filename(file.filename))[1].lower()
    if ext not in ALLOWED_EXT:
        return fail("不支持的图片格式（允许 png/jpg/jpeg/gif/webp/bmp）", status=400)

    # 使用 UUID 命名，避免重名与特殊字符
    filename = uuid.uuid4().hex + ext
    os.makedirs(db.PICTURE_DIR, exist_ok=True)
    save_path = os.path.join(db.PICTURE_DIR, filename)
    file.save(save_path)

    # 直接把头像绑定到当前登录账号
    db.update_user(username=user["username"], avatar=filename)

    return ok({"avatar": filename, "url": "/avatar/" + filename})


def _is_safe_filename(name: str) -> bool:
    """确保头像文件名是本地生成的 UUID 文件名，杜绝路径穿越。"""
    base = os.path.basename(name)
    if base != name:
        return False
    ext = os.path.splitext(base)[1].lower()
    return ext in ALLOWED_EXT and len(base) <= 64


# ----------------------------- 头像静态访问 -----------------------------

@app.route("/avatar/<path:filename>")
def serve_avatar(filename: str):
    if not _is_safe_filename(filename):
        return fail("非法文件名", status=400)
    directory = db.PICTURE_DIR
    if not os.path.isfile(os.path.join(directory, filename)):
        return fail("头像不存在", status=404)
    return send_from_directory(directory, filename)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="用户资料服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["profile"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"用户资料服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    print(f"头像目录：{db.PICTURE_DIR}")
    app.run(host=args.host, port=args.port, debug=args.debug)
