"""管理员账号服务：对外提供管理员 UUID 账号的登记 / 查询 / 校验接口。

运行：
    python app.py                # 默认 http://127.0.0.1:5005
    python app.py --port 6000

接口：
    GET    /api/health                  健康检查
    POST   /api/admins                 登记管理员 { uuid, account?, note? }
                                        被记录的账号即被标记为管理员（幂等）
    GET    /api/admins                 列出所有管理员 ?keyword= 关键字过滤
    GET    /api/admins/check            校验某 UUID 是否为管理员 ?uuid=
    GET    /api/admins/<uuid>          查询单个管理员
    DELETE /api/admins/<uuid>          移除管理员标记
    POST   /api/members                标记成员身份 { uuid, account?, role, note? }
                                        为账号标记身份（如「客服」），幂等
    GET    /api/members                列出所有成员 ?keyword= 关键字过滤
    GET    /api/members/check           校验某 UUID 是否已标记身份 ?uuid=
    GET    /api/members/<uuid>         查询单个成员身份
    DELETE /api/members/<uuid>         移除成员身份标记
"""
from __future__ import annotations

import argparse

from flask import Flask, jsonify, request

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
    return ok({
        "db": db.DB_PATH,
        "shared_users_db": db.SHARED_USERS_DB,
        "service": "manager",
        "admin_count": len(db.list_admins()),
    })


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


def _authorize_admin():
    """管理者写操作的鉴权。

    返回 (user, error_or_None)。
    - 管理员表非空：必须登录且为管理员（否则 401/403）。
    - 管理员表为空（首次引导）：仅允许「本机引导脚本」或「任意已登录用户」
      创建第一个管理员，对应 server/set_admin.ps1 的初始化流程；
      不再允许任意匿名远程请求直接登记管理员。
    """
    user = _current_user()
    if db.list_admins():
        if user is None:
            return None, ("请先登录", 401)
        if not db.is_admin(user["uuid"]):
            return user, ("需要管理员权限", 403)
        return user, None
    if user is None:
        ip = (request.remote_addr or "").strip()
        # 只允许「本机直连」的引导脚本（不带网关注入的 X-Forwarded-For）
        via_proxy = bool(request.headers.get("X-Forwarded-For"))
        if ip in ("127.0.0.1", "::1") and not via_proxy:
            return None, None
        return None, ("请先登录", 401)
    return user, None


@app.route("/api/admins/status", methods=["GET", "OPTIONS"])
def admin_status():
    """公开只读：后台是否已初始化（不泄露任何 UUID / 账号信息）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    count = len(db.list_admins())
    return ok({"initialized": count > 0, "count": count})


@app.route("/api/admins", methods=["POST", "OPTIONS"])
def post_admin():
    if request.method == "OPTIONS":
        return ("", 204)
    user, err = _authorize_admin()
    if err is not None:
        return fail(err[0], code=err[1], status=err[1])

    body = request.get_json(silent=True) or {}
    uuid = (body.get("uuid") or "").strip()
    account = (body.get("account") or "").strip()
    note = (body.get("note") or "").strip()

    if not uuid:
        return fail("请提供账号 UUID", status=400)
    try:
        rec = db.add_admin(uuid, account, note)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(rec, message="已标记为管理员")


@app.route("/api/admins", methods=["GET", "OPTIONS"])
def get_admins():
    """管理员列表（需管理员）：包含 UUID，不能再匿名暴露。"""
    if request.method == "OPTIONS":
        return ("", 204)
    user, err = _authorize_admin()
    if err is not None:
        return fail(err[0], code=err[1], status=err[1])
    keyword = request.args.get("keyword", "")
    return ok(db.list_admins(keyword))


@app.route("/api/admins/check", methods=["GET", "OPTIONS"])
def check_admin():
    if request.method == "OPTIONS":
        return ("", 204)
    uuid = (request.args.get("uuid") or "").strip()
    if not uuid:
        return fail("请提供待校验的账号 UUID", status=400)
    return ok({"uuid": uuid, "isAdmin": db.is_admin(uuid)})


@app.route("/api/admins/<path:uuid>", methods=["GET", "OPTIONS"])
def get_admin(uuid):
    if request.method == "OPTIONS":
        return ("", 204)
    user, err = _authorize_admin()
    if err is not None:
        return fail(err[0], code=err[1], status=err[1])
    uuid = (uuid or "").strip()
    rec = db.get_admin(uuid)
    if rec is None:
        return fail("该账号不是管理员", code=404, status=404)
    return ok(rec)


@app.route("/api/admins/<path:uuid>", methods=["DELETE", "OPTIONS"])
def delete_admin(uuid):
    if request.method == "OPTIONS":
        return ("", 204)
    user, err = _authorize_admin()
    if err is not None:
        return fail(err[0], code=err[1], status=err[1])
    uuid = (uuid or "").strip()
    if not uuid:
        return fail("请提供账号 UUID", status=400)
    removed = db.remove_admin(uuid)
    if not removed:
        return fail("该账号不是管理员", code=404, status=404)
    return ok({"uuid": uuid}, message="已移除管理员标记")


# ----------------------------- 成员身份标记 -----------------------------

@app.route("/api/members", methods=["POST", "OPTIONS"])
def post_member():
    if request.method == "OPTIONS":
        return ("", 204)
    user, err = _authorize_admin()
    if err is not None:
        return fail(err[0], code=err[1], status=err[1])
    body = request.get_json(silent=True) or {}
    uuid = (body.get("uuid") or "").strip()
    account = (body.get("account") or "").strip()
    role = (body.get("role") or "").strip()
    note = (body.get("note") or "").strip()

    if not uuid:
        return fail("请提供账号 UUID", status=400)
    try:
        rec = db.add_member(uuid, account, role, note)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(rec, message="已标记成员身份")


@app.route("/api/members", methods=["GET", "OPTIONS"])
def get_members():
    """成员列表（需管理员）：包含 UUID。"""
    if request.method == "OPTIONS":
        return ("", 204)
    user, err = _authorize_admin()
    if err is not None:
        return fail(err[0], code=err[1], status=err[1])
    keyword = request.args.get("keyword", "")
    return ok(db.list_members(keyword))


@app.route("/api/members/check", methods=["GET", "OPTIONS"])
def check_member():
    if request.method == "OPTIONS":
        return ("", 204)
    uuid = (request.args.get("uuid") or "").strip()
    if not uuid:
        return fail("请提供待校验的账号 UUID", status=400)
    rec = db.get_member(uuid)
    return ok({
        "uuid": uuid,
        "isMember": rec is not None,
        "role": rec["role"] if rec is not None else "",
    })


@app.route("/api/members/<path:uuid>", methods=["GET", "OPTIONS"])
def get_member(uuid):
    if request.method == "OPTIONS":
        return ("", 204)
    user, err = _authorize_admin()
    if err is not None:
        return fail(err[0], code=err[1], status=err[1])
    uuid = (uuid or "").strip()
    rec = db.get_member(uuid)
    if rec is None:
        return fail("尚未标记该成员身份", code=404, status=404)
    return ok(rec)


@app.route("/api/members/<path:uuid>", methods=["DELETE", "OPTIONS"])
def delete_member(uuid):
    if request.method == "OPTIONS":
        return ("", 204)
    user, err = _authorize_admin()
    if err is not None:
        return fail(err[0], code=err[1], status=err[1])
    uuid = (uuid or "").strip()
    if not uuid:
        return fail("请提供账号 UUID", status=400)
    removed = db.remove_member(uuid)
    if not removed:
        return fail("尚未标记该成员身份", code=404, status=404)
    return ok({"uuid": uuid}, message="已移除成员身份标记")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="管理员账号服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["manager"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"管理员账号服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    print(f"共享用户库（账号解析）：{db.SHARED_USERS_DB}")
    app.run(host=args.host, port=args.port, debug=args.debug)
