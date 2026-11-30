"""分销（推广赚佣金）服务：对外提供分销商登记、推广链接、分销订单 / 佣金结算。

运行：
    python app.py                # 默认 http://127.0.0.1:5020
    python app.py --port 6020

接口：
    GET    /api/health                             健康检查
    POST   /api/distribution/register              成为分销商（需登录）{ parent_code?, commission_rate? }
    GET    /api/distribution/me                     我的分销中心（需登录）：推广码 / 邀请数 / 佣金统计
    POST   /api/distribution/links                 生成推广链接（需登录）{ pid }
    GET    /api/distribution/links                  我的推广链接（需登录）
    POST   /api/distribution/record                记录一笔分销购买（需登录，买家身份）{ code, pid, amount }
    GET    /api/distribution/orders                 我的分销订单（需登录）
    GET    /api/distribution/admin/orders           全部分销订单（管理端）?status=
    PUT    /api/distribution/orders/<no>/settle     结算佣金（管理端）
    PUT    /api/distribution/orders/<no>/cancel     取消佣金（管理端）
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
    return ok({"db": db.DB_PATH, "service": "distribution"})


@app.route("/api/distribution/register", methods=["POST", "OPTIONS"])
def register():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    parent = (body.get("parent_code") or "").strip()
    # 佣金比例由平台统一设定，客户端传入的 commission_rate 一律忽略
    try:
        d = db.register(user["username"], parent)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(d, message="已成为分销商")


@app.route("/api/distribution/me", methods=["GET", "OPTIONS"])
def me():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.get_stats(user["username"]))


@app.route("/api/distribution/links", methods=["POST", "OPTIONS"])
def create_link():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    try:
        link = db.create_link(user["username"], (body.get("pid") or "").strip())
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(link, message="已生成推广链接")


@app.route("/api/distribution/links", methods=["GET", "OPTIONS"])
def list_links():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_links(user["username"]))


@app.route("/api/distribution/record", methods=["POST", "OPTIONS"])
def record():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    try:
        order = db.record_order(
            (body.get("code") or "").strip(),
            user["username"],
            (body.get("pid") or "").strip(),
            0.0,
            (body.get("order_no") or "").strip(),
        )
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(order, message="已记录分销订单")


@app.route("/api/distribution/orders", methods=["GET", "OPTIONS"])
def my_orders():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_orders(user["username"]))


@app.route("/api/distribution/admin/orders", methods=["GET", "OPTIONS"])
def admin_orders():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    status = request.args.get("status", "").strip()
    return ok(db.list_all_orders(status or None))


@app.route("/api/distribution/orders/<no>/settle", methods=["PUT", "OPTIONS"])
def settle(no: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    order = db.settle(no)
    if order is None:
        return fail("订单不存在或已处理", code=404, status=404)
    return ok(order, message="已结算佣金")


@app.route("/api/distribution/orders/<no>/cancel", methods=["PUT", "OPTIONS"])
def cancel(no: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    order = db.cancel(no)
    if order is None:
        return fail("订单不存在或已处理", code=404, status=404)
    return ok(order, message="已取消")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="分销服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["distribution"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"分销服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
