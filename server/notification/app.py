"""站内通知服务：为「我的 - 通知」tab 与首页通知铃铛提供同一份用户通知。

通知按账号隔离：前端只传 Bearer token，服务端从共享用户库解析 username，
不会返回其它账号的通知。列表拉取前会只读聚合该账号的真实业务事件
（注册 / 登录、订单与退款状态、优惠券、会员积分），并幂等写入通知表。

运行：
    python app.py                # 默认 http://127.0.0.1:5024
    python app.py --port 6024

对外接口（网关前缀 /notification）：
    GET  /api/health                        健康检查
    GET  /api/notifications?limit=50         我的通知 -> { list, unread, total }（Bearer）
    POST /api/notifications/read             标记已读 { id } 或 { all: true } -> { unread }（Bearer）
    POST /api/notifications/publish          推送通知（Bearer；管理员可指定 to / all）
"""
from __future__ import annotations

import argparse
import json
import urllib.parse
import urllib.request

from flask import Flask, jsonify, request

import db

db.init_db()

import os as _cfg_os
_CFG_ROOT = _cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.abspath(__file__))))
with open(_cfg_os.path.join(_CFG_ROOT, "miniapp", "config.json"), encoding="utf-8") as _cfg_f:
    CFG = json.load(_cfg_f)

MANAGER_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["manager"])

app = Flask(__name__)
try:  # Flask >= 2.3
    app.json.ensure_ascii = False
except AttributeError:  # pragma: no cover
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


def _token() -> str:
    auth = request.headers.get("Authorization", "")
    return (auth[7:].strip() if auth.startswith("Bearer ")
            else (request.args.get("token") or "").strip())


def _current_user() -> dict | None:
    return db.get_user_by_token(_token())


def _require_user():
    user = _current_user()
    if user is None:
        return None, fail("请先登录", code=401, status=401)
    return user, None


def _is_admin(user: dict) -> bool:
    """与其它微服务一致：先解析共享用户库 token，再向 manager 服务确认管理员身份。"""
    user_uuid = user.get("uuid") or ""
    if not user_uuid:
        return False
    url = "http://{}/api/admins/check?uuid={}".format(
        MANAGER_BASE, urllib.parse.quote(user_uuid))
    try:
        with urllib.request.urlopen(urllib.request.Request(url), timeout=5) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return False
    return bool(body.get("code") == 0 and (body.get("data") or {}).get("isAdmin"))


@app.route("/api/health")
def health():
    return ok({"service": "notification", "db": db.DB_PATH})


@app.route("/api/notifications", methods=["GET", "OPTIONS"])
def notifications():
    if request.method == "OPTIONS":
        return ("", 204)
    user, denied = _require_user()
    if denied:
        return denied
    db.sync_user(user)
    try:
        limit = int(request.args.get("limit") or 50)
    except (TypeError, ValueError):
        limit = 50
    return ok(db.list_notifications(user["username"], limit))


@app.route("/api/notifications/read", methods=["POST", "OPTIONS"])
def read():
    if request.method == "OPTIONS":
        return ("", 204)
    user, denied = _require_user()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    all_read = body.get("all") in (True, 1, "1", "true")
    try:
        notice_id = int(body.get("id") or 0) or None
    except (TypeError, ValueError):
        notice_id = None
    return ok(db.mark_read(user["username"], notice_id, all_read), message="已标记已读")


@app.route("/api/notifications/publish", methods=["POST", "OPTIONS"])
def publish():
    """推送通知：普通登录用户可发给自己；管理员可发给指定账号(to)或全员(all)。"""
    if request.method == "OPTIONS":
        return ("", 204)
    user, denied = _require_user()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    title = str(body.get("title") or "").strip()
    if not title:
        return fail("请填写通知标题")
    to = str(body.get("to") or "").strip()
    broadcast = body.get("all") in (True, 1, "1", "true")
    if broadcast or (to and to != user["username"]):
        if not _is_admin(user):
            return fail("无权限（需管理员）", code=403, status=403)
        targets = db.list_usernames() if broadcast else [to]
    else:
        targets = [user["username"]]

    written = db.publish(
        targets,
        kind=str(body.get("kind") or "system"),
        emoji=str(body.get("emoji") or "🔔"),
        title=title,
        content=str(body.get("content") or ""),
        link=str(body.get("link") or ""),
    )
    return ok({"sent": written}, message="通知已发送")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="站内通知服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["notification"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"站内通知服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
