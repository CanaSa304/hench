"""秒杀（限时抢购）服务：对外提供活动列表 / 详情、抢购、支付，及管理端 CRUD。

运行：
    python app.py                # 默认 http://127.0.0.1:5018
    python app.py --port 6018

接口：
    GET    /api/health                             健康检查
    GET    /api/seckill/activities?status=         活动列表（status=active|upcoming|ended|paused，不传返回全部）
    GET    /api/seckill/activities/<id>            活动详情（含剩余库存 / 进度）
    POST   /api/seckill/activities                 创建活动（管理端）
    POST   /api/seckill/activities/<id>/restock    补货（管理端）{ count }
    PUT    /api/seckill/activities/<id>/toggle     暂停 / 启用（管理端）{ enabled }
    POST   /api/seckill/grab                       抢购（需登录）{ activity_id, count }
    POST   /api/seckill/orders/<id>/pay            支付（需登录，模拟）
    PUT    /api/seckill/orders/<id>/cancel         取消（需登录，pending 才允许）
    GET    /api/seckill/my                         我的秒杀订单（需登录）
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
    return ok({"db": db.DB_PATH, "service": "seckill"})


@app.route("/api/seckill/activities", methods=["GET", "OPTIONS"])
def list_activities():
    if request.method == "OPTIONS":
        return ("", 204)
    status = request.args.get("status", "").strip()
    return ok(db.list_activities(status or None))


@app.route("/api/seckill/activities/<int:aid>", methods=["GET", "OPTIONS"])
def activity_detail(aid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    act = db.get_activity(aid)
    if act is None:
        return fail("活动不存在", code=404, status=404)
    return ok(act)


@app.route("/api/seckill/activities", methods=["POST", "OPTIONS"])
def create_activity():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        act = db.create_activity(body)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(act, message="已创建秒杀活动")


@app.route("/api/seckill/activities/<int:aid>/restock", methods=["POST", "OPTIONS"])
def restock(aid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        count = int(body.get("count", 0) or 0)
    except (TypeError, ValueError):
        count = 0
    try:
        act = db.restock(aid, count)
    except ValueError as e:
        return fail(str(e), status=400)
    if act is None:
        return fail("活动不存在", code=404, status=404)
    return ok(act, message="已补货")


@app.route("/api/seckill/activities/<int:aid>/toggle", methods=["PUT", "OPTIONS"])
def toggle(aid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    raw = body.get("enabled", True)
    enabled = (raw.strip().lower() not in ("false", "0", "no", "")
               if isinstance(raw, str) else bool(raw))
    act = db.set_enabled(aid, enabled)
    if act is None:
        return fail("活动不存在", code=404, status=404)
    return ok(act, message="已更新")


@app.route("/api/seckill/grab", methods=["POST", "OPTIONS"])
def grab():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    try:
        aid = int(body.get("activity_id") or 0)
    except (TypeError, ValueError):
        aid = 0
    try:
        count = int(body.get("count", 1) or 1)
    except (TypeError, ValueError):
        count = 1
    try:
        order = db.grab(user["username"], aid, count)
    except ValueError as e:
        return fail(str(e), status=409)
    return ok(order, message="抢购成功，请尽快支付")


@app.route("/api/seckill/orders/<int:oid>/pay", methods=["POST", "OPTIONS"])
def pay(oid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    current = db.get_order(oid)
    if current is None or current.get("username") != user["username"]:
        return fail("订单不存在", code=404, status=404)
    if current.get("status") != "pending":
        return fail("当前状态不可支付", status=409)
    order = db.pay_order(oid, user["username"])
    if order is None or order.get("status") != "paid":
        return fail("支付失败，请重试", status=409)
    return ok(order, message="支付成功（模拟）")


@app.route("/api/seckill/orders/<int:oid>/cancel", methods=["PUT", "OPTIONS"])
def cancel(oid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    order = db.cancel_order(oid, user["username"])
    if order is None:
        return fail("订单不存在或不可取消", code=404, status=404)
    return ok(order, message="已取消")


@app.route("/api/seckill/my", methods=["GET", "OPTIONS"])
def my_orders():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_my_orders(user["username"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="秒杀服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["seckill"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"秒杀服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
