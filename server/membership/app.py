"""会员 / 成长值 / 积分服务：对外提供会员等级、成长值、积分查询与兑换，以及
订单服务在支付成功后内部调用的发奖 / 抵扣接口。

运行：
    python app.py                # 默认 http://127.0.0.1:5014
    python app.py --port 6014

接口：
    GET    /api/health                          健康检查
    GET    /api/membership/tiers                 等级阶梯（公开）
    GET    /api/membership/me                    我的会员信息（Bearer）
    GET    /api/membership/log                   我的积分 / 成长值流水（Bearer）
    POST   /api/membership/earn                  支付后发成长值 + 积分（Bearer，按 order_no 幂等）
    POST   /api/membership/revoke                退款/取消后回退发放（内部密钥 + Bearer，幂等）
    POST   /api/membership/points/redeem         抵扣积分（Bearer，下单时调用）
    PUT    /api/membership/admin/tiers           管理端更新等级配置（需管理员）
"""
from __future__ import annotations

import argparse
import hmac
import os
import sqlite3

from flask import Flask, jsonify, request

import db

# 服务间内部调用密钥（与 order / product 服务共享同一个文件）
_INTERNAL_KEY_PATH = os.path.normpath(os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".internal_key"))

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

MANAGER_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["manager"])

# 订单库：发奖前核对订单是否真实存在且已支付（只读）
ORDER_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "order", "order.db"))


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
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
    return resp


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
    import urllib.parse
    import urllib.request
    url = f"http://{MANAGER_BASE}/api/admins/check?uuid=" + urllib.parse.quote(uuid)
    try:
        with urllib.request.urlopen(urllib.request.Request(url), timeout=5) as resp:
            body = _cfg_json.loads(resp.read().decode("utf-8"))
    except Exception:
        return False
    return bool(body.get("code") == 0 and body.get("data", {}).get("isAdmin"))


@app.route("/api/health")
def health():
    return ok({"db": db.DB_PATH, "service": "membership", "tiers": len(db.get_tiers())})


@app.route("/api/membership/tiers", methods=["GET", "OPTIONS"])
def tiers():
    if request.method == "OPTIONS":
        return ("", 204)
    return ok(db.get_tiers())


@app.route("/api/membership/me", methods=["GET", "OPTIONS"])
def me():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.get_membership_with_tier(user["username"]))


@app.route("/api/membership/log", methods=["GET", "OPTIONS"])
def log():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    limit = request.args.get("limit", 50)
    try:
        limit = int(limit)
    except ValueError:
        limit = 50
    return ok(db.get_points_log(user["username"], limit))


PAID_STATUS = ("paid", "shipped", "completed")


def _verified_paid_amount(order_no: str, username: str) -> float | None:
    """读取订单库校验：订单存在、属于该用户、且已支付；返回实付金额。"""
    if not order_no or not username or not os.path.exists(ORDER_DB):
        return None
    try:
        conn = sqlite3.connect(ORDER_DB, timeout=5)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT username, status, paid_amount FROM orders WHERE order_no = ?",
                (order_no,),
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.OperationalError:
        return None
    if row is None or row["username"] != username or row["status"] not in PAID_STATUS:
        return None
    try:
        return round(float(row["paid_amount"] or 0), 2)
    except (TypeError, ValueError):
        return 0.0


@app.route("/api/membership/earn", methods=["POST", "OPTIONS"])
def earn():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    order_no = (body.get("order_no") or "").strip()
    if not order_no:
        return fail("缺少订单号", status=400)
    # 金额与订单归属一律以订单服务里的真实数据为准，客户端传的 amount 不再采信
    amount = _verified_paid_amount(order_no, user["username"])
    if amount is None:
        return fail("订单不存在、未支付或不属于当前账号", code=403, status=403)
    if amount <= 0:
        return fail("订单实付金额为 0，无需发放", status=400)
    return ok(db.award_on_paid(user["username"], order_no, amount), message="已发放成长值与积分")


@app.route("/api/membership/revoke", methods=["POST", "OPTIONS"])
def revoke():
    """订单退款 / 取消后回退该订单发放的成长值与积分（仅供订单服务内部调用）。

    发奖接口按登录态归属校验，而退款由管理员操作，故这里要求内部密钥 +
    有效登录态，并由订单服务显式传入订单归属账号。
    """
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
        result = db.revoke_on_refund(username, order_no)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(result, message="已回退成长值与积分")


@app.route("/api/membership/points/restore", methods=["POST", "OPTIONS"])
def restore_points():
    """订单退款 / 取消 / 下单失败后退回该订单抵扣的积分（仅供订单服务内部调用）。"""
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
        result = db.restore_redeemed_points(username, order_no)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(result, message="已退回抵扣积分")


@app.route("/api/membership/points/redeem", methods=["POST", "OPTIONS"])
def redeem():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    try:
        want = int(body.get("points", 0) or 0)
    except (TypeError, ValueError):
        return fail("积分数量格式不正确", status=400)
    order_no = str(body.get("order_no") or "").strip()
    try:
        result = db.redeem_points(user["username"], want, order_no)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(result, message="积分已抵扣")


@app.route("/api/membership/admin/tiers", methods=["PUT", "OPTIONS"])
def admin_tiers():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    tiers = body.get("tiers") or []
    if not isinstance(tiers, list) or not tiers:
        return fail("请提供等级配置数组", status=400)
    with db.get_conn() as conn:
        for t in tiers:
            lvl = int(t.get("level", 0))
            if lvl <= 0:
                continue
            now = db._iso(__import__("datetime").datetime.now())
            conn.execute(
                """INSERT INTO tiers (level, name, min_growth, discount_rate, points_rate, icon, benefits, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(level) DO UPDATE SET
                     name=excluded.name, min_growth=excluded.min_growth,
                     discount_rate=excluded.discount_rate, points_rate=excluded.points_rate,
                     icon=excluded.icon, benefits=excluded.benefits, updated_at=excluded.updated_at""",
                (lvl, t.get("name", ""), float(t.get("min_growth", 0) or 0),
                 float(t.get("discount_rate", 1.0) or 1.0), float(t.get("points_rate", 1.0) or 1.0),
                 t.get("icon", "") or "", t.get("benefits", "") or "", now),
            )
    return ok(db.get_tiers(), message="等级配置已更新")


@app.route("/api/membership/admin/stats", methods=["GET", "OPTIONS"])
def admin_stats():
    """管理员：会员体系概览（等级分布 / 积分 / 消费）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.get_admin_stats())


@app.route("/api/membership/admin/log", methods=["GET", "OPTIONS"])
def admin_log():
    """管理员：查看会员积分 / 成长值流水 ?username=&limit=。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.get_admin_log(request.args.get("username", ""), request.args.get("limit", 100)))


@app.route("/api/membership/admin/members", methods=["GET", "OPTIONS"])
def admin_members():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.list_members(
        request.args.get("keyword", ""),
        request.args.get("page", 1),
        request.args.get("limit", 20),
    ))


@app.route("/api/membership/admin/adjust", methods=["POST", "OPTIONS"])
def admin_adjust():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    operator = _current_user()
    try:
        result = db.admin_adjust(
            body.get("username", ""),
            body.get("points_delta", 0),
            body.get("growth_delta", 0),
            body.get("reason", ""),
            (operator or {}).get("username", ""),
        )
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(result, message="已调整会员数值")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="会员 / 成长值 / 积分服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["membership"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"会员服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
