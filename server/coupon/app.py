"""优惠券 / 促销引擎服务：对外提供优惠券领取、我的券、校验，及管理端创建。

运行：
    python app.py                # 默认 http://127.0.0.1:5012
    python app.py --port 6012

接口：
    GET    /api/health                      健康检查
    GET    /api/coupons                     可领取的优惠券列表
    POST   /api/coupons/<code>/claim        领取优惠券
    GET    /api/coupons/mine                我的优惠券（含是否已用）
    POST   /api/coupons/validate            校验并计算优惠 { code, amount } -> { valid, discount, ... }
    POST   /api/coupons                     管理端创建优惠券（需管理员）
    GET    /api/coupons/admin/all            管理端查看全部
"""
from __future__ import annotations

import argparse
import hmac
import json
import os
import urllib.parse
import urllib.request

from flask import Flask, jsonify, request

import db

# 服务间内部调用密钥（与 order / product / membership 服务共享同一个文件）
_INTERNAL_KEY_PATH = os.path.normpath(os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".internal_key"))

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

MANAGER_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["manager"])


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
    return ok({"db": db.DB_PATH, "service": "coupon",
               "available": len(db.list_active_coupons())})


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


def _internal_key() -> str:
    key = os.environ.get("INTERNAL_KEY", "").strip()
    if key:
        return key
    try:
        with open(_INTERNAL_KEY_PATH, "r", encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return ""


def _internal_ok() -> bool:
    """校验请求来自可信的内部服务（订单服务）。"""
    got = request.headers.get("X-Internal-Key", "").strip()
    return bool(got and hmac.compare_digest(got, _internal_key()))


@app.route("/api/coupons", methods=["GET", "OPTIONS"])
def list_coupons():
    if request.method == "OPTIONS":
        return ("", 204)
    return ok(db.list_active_coupons())


@app.route("/api/coupons/<code>/claim", methods=["POST", "OPTIONS"])
def claim(code: str):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    try:
        coupon = db.claim_coupon(user["username"], code.upper())
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(coupon, message="领取成功")


@app.route("/api/coupons/mine", methods=["GET", "OPTIONS"])
def mine():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_my_coupons(user["username"]))


@app.route("/api/coupons/validate", methods=["POST", "OPTIONS"])
def validate():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    code = (body.get("code") or "").strip().upper()
    try:
        amount = float(body.get("amount", 0) or 0)
    except (TypeError, ValueError):
        amount = 0.0
    if not code:
        return ok({"valid": False, "discount": 0, "reason": "未使用优惠券"})
    result = db.compute_discount(code, user["username"], amount)
    return ok(result)


@app.route("/api/coupons/<code>/use", methods=["POST", "OPTIONS"])
def use(code: str):
    """核销优惠券（下单成功后由订单服务调用）。同一张券只能成功核销一次。"""
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    try:
        result = db.use_coupon(user["username"], code)
    except ValueError as e:
        return fail(str(e), status=409)
    return ok(result, message="优惠券已核销")


@app.route("/api/coupons/<code>/restore", methods=["POST", "OPTIONS"])
def restore(code: str):
    """订单退款 / 取消后把已核销的券退回为未使用（仅供订单服务内部调用）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    if not _internal_ok():
        return fail("该接口仅供内部服务调用", code=403, status=403)
    if _current_user() is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    order_no = str(body.get("order_no") or "").strip()
    username = str(body.get("username") or "").strip()
    if not order_no or not username:
        return fail("缺少订单号或账号", status=400)
    try:
        result = db.restore_coupon(username, code, order_no)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(result, message="优惠券已退回")


@app.route("/api/coupons", methods=["POST", "OPTIONS"])
def create_coupon():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        coupon = db.create_coupon(body)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(coupon, message="已创建优惠券")


@app.route("/api/coupons/admin/all", methods=["GET", "OPTIONS"])
def admin_all():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.list_all_coupons())


@app.route("/api/coupons/<code>", methods=["PUT", "DELETE", "OPTIONS"])
def admin_coupon(code: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    if request.method == "DELETE":
        try:
            db.delete_coupon(code)
        except ValueError as e:
            return fail(str(e), status=404)
        return ok({"code": code}, message="已删除")
    body = request.get_json(silent=True) or {}
    try:
        coupon = db.update_coupon(code, body)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(coupon, message="已更新")


@app.route("/api/coupons/<code>/records", methods=["GET", "OPTIONS"])
def admin_coupon_records(code: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.list_coupon_records(code, request.args.get("limit", 200)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="优惠券 / 促销引擎服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["coupon"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"优惠券服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
