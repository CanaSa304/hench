"""商品收藏（心愿单）服务：对外提供收藏增删查 / 切换接口，数据落在 server/favorite/favorite.db。

运行：
    python app.py                # 默认 http://127.0.0.1:5010
    python app.py --port 6010

接口：
    GET    /api/health                      健康检查
    GET    /api/favorites                   当前用户收藏列表（按收藏时间倒序）
    GET    /api/favorites/<pid>/check       查询某商品是否已收藏
    POST   /api/favorites                   添加收藏 { pid, name?, emoji?, price?, spec? }
    POST   /api/favorites/toggle            切换收藏状态，返回 { pid, favorite }
    DELETE /api/favorites/<pid>             取消收藏
"""
from __future__ import annotations

import argparse

from flask import Flask, jsonify, request

import db

db.init_db()

import json as _cfg_json
import os as _cfg_os
_CFG_ROOT = _cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.abspath(__file__))))
with open(_cfg_os.path.join(_CFG_ROOT, "miniapp", "config.json"), encoding="utf-8") as _cfg_f:
    CFG = _cfg_json.load(_cfg_f)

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
    return ok({"db": db.DB_PATH, "service": "favorite"})


def _current_owner() -> str | None:
    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    else:
        token = request.args.get("token", "")
    if not token:
        return None
    user = db.get_user_by_token(token)
    return user["username"] if user else None


@app.route("/api/favorites", methods=["GET", "OPTIONS"])
def list_favorites():
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_favorites(owner))


@app.route("/api/favorites/<pid>/check", methods=["GET", "OPTIONS"])
def check_favorite(pid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    return ok({"pid": pid, "favorite": db.is_favorite(owner, pid)})


@app.route("/api/favorites", methods=["POST", "OPTIONS"])
def add_favorite():
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    if not body.get("pid"):
        return fail("缺少商品编号", status=400)
    return ok(db.add_favorite(owner, body), message="已收藏")


@app.route("/api/favorites/toggle", methods=["POST", "OPTIONS"])
def toggle_favorite():
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    if not body.get("pid"):
        return fail("缺少商品编号", status=400)
    return ok(db.toggle_favorite(owner, body))


@app.route("/api/favorites/<pid>", methods=["DELETE", "OPTIONS"])
def remove_favorite(pid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    if not db.remove_favorite(owner, pid):
        return fail("未收藏", code=404, status=404)
    return ok({"pid": pid}, message="已取消收藏")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="商品收藏服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["favorite"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"收藏服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
