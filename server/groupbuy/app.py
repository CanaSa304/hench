"""拼团（多人成团）服务：对外提供活动列表 / 详情、开团、参团、支付、团列表，及管理端 CRUD。

运行：
    python app.py                # 默认 http://127.0.0.1:5019
    python app.py --port 6019

接口：
    GET    /api/health                             健康检查
    GET    /api/groupbuy/activities?status=        活动列表
    GET    /api/groupbuy/activities/<id>           活动详情
    GET    /api/groupbuy/groups?activity_id=       进行中的团列表（含成员 / 已付人数 / 剩余）
    POST   /api/groupbuy/activities                 创建活动（管理端）
    POST   /api/groupbuy/activities/<id>/restock    补货（管理端）{ count }
    PUT    /api/groupbuy/activities/<id>/toggle     暂停 / 启用（管理端）{ enabled }
    POST   /api/groupbuy/open                       开团（需登录）{ activity_id, count }
    POST   /api/groupbuy/join                       参团（需登录）{ group_no, count }
    POST   /api/groupbuy/orders/<id>/pay            支付（需登录，模拟）
    PUT    /api/groupbuy/orders/<id>/cancel         取消（需登录）
    GET    /api/groupbuy/my                         我的拼团订单（需登录）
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
    return ok({"db": db.DB_PATH, "service": "groupbuy"})


@app.route("/api/groupbuy/activities", methods=["GET", "OPTIONS"])
def list_activities():
    if request.method == "OPTIONS":
        return ("", 204)
    status = request.args.get("status", "").strip()
    return ok(db.list_activities(status or None))


@app.route("/api/groupbuy/activities/<int:aid>", methods=["GET", "OPTIONS"])
def activity_detail(aid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    act = db.get_activity(aid)
    if act is None:
        return fail("活动不存在", code=404, status=404)
    return ok(act)


@app.route("/api/groupbuy/groups", methods=["GET", "OPTIONS"])
def groups():
    if request.method == "OPTIONS":
        return ("", 204)
    aid = request.args.get("activity_id", "").strip()
    try:
        aid = int(aid) if aid else None
    except (TypeError, ValueError):
        aid = None
    return ok(db.list_groups(aid))


@app.route("/api/groupbuy/activities", methods=["POST", "OPTIONS"])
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
    return ok(act, message="已创建拼团活动")


@app.route("/api/groupbuy/activities/<int:aid>/restock", methods=["POST", "OPTIONS"])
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


@app.route("/api/groupbuy/activities/<int:aid>/toggle", methods=["PUT", "OPTIONS"])
def toggle(aid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    act = db.set_enabled(aid, bool(body.get("enabled", True)))
    if act is None:
        return fail("活动不存在", code=404, status=404)
    return ok(act, message="已更新")


@app.route("/api/groupbuy/open", methods=["POST", "OPTIONS"])
def open_group():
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
        order = db.open_group(user["username"], aid, count)
    except ValueError as e:
        return fail(str(e), status=409)
    return ok(order, message="开团成功，快邀请好友参团")


@app.route("/api/groupbuy/join", methods=["POST", "OPTIONS"])
def join_group():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    group_no = (body.get("group_no") or "").strip()
    if not group_no:
        return fail("缺少拼团编号", status=400)
    try:
        count = int(body.get("count", 1) or 1)
    except (TypeError, ValueError):
        count = 1
    try:
        order = db.join_group(user["username"], group_no, count)
    except ValueError as e:
        return fail(str(e), status=409)
    return ok(order, message="参团成功，请完成支付")


@app.route("/api/groupbuy/orders/<int:oid>/pay", methods=["POST", "OPTIONS"])
def pay(oid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    current = db.get_order(oid)
    if current is None or current.get("username") != user["username"]:
        return fail("订单不存在", code=404, status=404)
    if current.get("status") != "ongoing":
        return fail("当前状态不可支付", status=409)
    try:
        order = db.pay_order(oid, user["username"])
    except ValueError as e:
        return fail(str(e), status=409)
    if order is None:
        return fail("订单不存在", code=404, status=404)
    tip = "支付成功（模拟）"
    if order["status"] == "success":
        tip = "已成团，拼团成功"
    return ok(order, message=tip)


@app.route("/api/groupbuy/orders/<int:oid>/cancel", methods=["PUT", "OPTIONS"])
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


@app.route("/api/groupbuy/my", methods=["GET", "OPTIONS"])
def my_orders():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_my_orders(user["username"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="拼团服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["groupbuy"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"拼团服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
