"""直播（品牌直播带货）服务：对外提供直播间列表 / 详情、开播 / 下播、挂载商品、观看人数。

运行：
    python app.py                # 默认 http://127.0.0.1:5021
    python app.py --port 6021

接口：
    GET    /api/health                             健康检查
    GET    /api/live/rooms?status=                 直播间列表（status=live|upcoming|ended）
    GET    /api/live/rooms/<id>                    直播间详情（含商品清单 / 观看人数）
    GET    /api/live/rooms/<id>/products           直播商品清单
    POST   /api/live/rooms                         创建直播间（管理端）
    PUT    /api/live/rooms/<id>/start              开播（管理端）-> status=live
    PUT    /api/live/rooms/<id>/end                下播（管理端）-> status=ended
    POST   /api/live/rooms/<id>/products           挂载商品（管理端）{ pid, title, price }
    DELETE /api/live/products/<id>                 移除商品（管理端）
    POST   /api/live/rooms/<id>/enter              进入直播间（需登录，观看 +1）
    POST   /api/live/rooms/<id>/leave              离开直播间（需登录，观看 -1）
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


def _current_user() -> dict | None:
    auth = request.headers.get("Authorization", "")
    token = auth[7:].strip() if auth.startswith("Bearer ") else request.args.get("token", "")
    if not token:
        return None
    return db.get_user_by_token(token)


def _is_admin(token: str) -> bool:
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


@app.route("/api/health")
def health():
    return ok({"db": db.DB_PATH, "service": "live"})


@app.route("/api/live/rooms", methods=["GET", "OPTIONS"])
def list_rooms():
    if request.method == "OPTIONS":
        return ("", 204)
    status = request.args.get("status", "").strip()
    return ok(db.list_rooms(status or None))


@app.route("/api/live/rooms/<int:rid>", methods=["GET", "OPTIONS"])
def room_detail(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    room = db.get_room(rid)
    if room is None:
        return fail("直播间不存在", code=404, status=404)
    products = db.list_products(rid)
    return ok({"room": room, "products": products})


@app.route("/api/live/rooms/<int:rid>/products", methods=["GET", "OPTIONS"])
def room_products(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    return ok(db.list_products(rid))


@app.route("/api/live/rooms", methods=["POST", "OPTIONS"])
def create_room():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        room = db.create_room(body)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(room, message="已创建直播间")


@app.route("/api/live/rooms/<int:rid>", methods=["PUT", "OPTIONS"])
def update_room(rid: int):
    """管理员：编辑直播间信息（标题 / 主播 / 封面 / 时间 / 推流播放地址）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        room = db.update_room(rid, body)
    except ValueError as e:
        return fail(str(e), status=400)
    if room is None:
        return fail("直播间不存在", code=404, status=404)
    return ok(room, message="已更新直播间")


@app.route("/api/live/rooms/<int:rid>/start", methods=["PUT", "OPTIONS"])
def start(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    try:
        room = db.set_status(rid, "live")
    except ValueError as e:
        return fail(str(e), status=400)
    if room is None:
        return fail("直播间不存在", code=404, status=404)
    return ok(room, message="已开播")


@app.route("/api/live/rooms/<int:rid>/end", methods=["PUT", "OPTIONS"])
def end(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    try:
        room = db.set_status(rid, "ended")
    except ValueError as e:
        return fail(str(e), status=400)
    if room is None:
        return fail("直播间不存在", code=404, status=404)
    return ok(room, message="已下播")


@app.route("/api/live/rooms/<int:rid>/products", methods=["POST", "OPTIONS"])
def add_product(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        p = db.add_product(rid, body)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(p, message="已挂载商品")


@app.route("/api/live/products/<int:pid>", methods=["DELETE", "OPTIONS"])
def remove_product(pid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    if not db.remove_product(pid):
        return fail("商品不存在", code=404, status=404)
    return ok({"id": pid}, message="已移除")


@app.route("/api/live/rooms/<int:rid>/enter", methods=["POST", "OPTIONS"])
def enter(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    room = db.enter(rid, user["username"])
    if room is None:
        return fail("直播间不存在", code=404, status=404)
    return ok(room)


@app.route("/api/live/rooms/<int:rid>/leave", methods=["POST", "OPTIONS"])
def leave(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    room = db.leave(rid, user["username"])
    if room is None:
        return fail("直播间不存在", code=404, status=404)
    return ok(room)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="直播服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["live"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"直播服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
