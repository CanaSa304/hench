"""身份认证服务（实名认证）：对外提供身份认证提交 / 查询接口。

运行：
    python app.py                # 默认 http://127.0.0.1:5004
    python app.py --port 6000

接口：
    GET    /api/health
    GET    /api/verify              查询当前登录用户的认证状态（Authorization: Bearer <token>）
    POST   /api/verify              提交实名认证 { realName, idType, idNumber }
                                    支持 idType: id_card(身份证) / passport(护照)
"""
from __future__ import annotations

import argparse
import json
import re
import urllib.parse
import urllib.request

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
    return ok({"db": db.DB_PATH, "shared_users_db": db.SHARED_USERS_DB, "service": "authentication"})


def _current_user():
    """从 Authorization: Bearer <token> 解析当前登录用户（复用账号服务的用户库）。"""
    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    else:
        token = request.args.get("token", "")
    return db.get_user_by_token(token)


def _is_admin(user) -> bool:
    """复用 manager 服务的管理员名单校验当前 token 是否属于管理员。"""
    uuid = (user or {}).get("uuid") or ""
    if not uuid:
        return False
    url = (f"http://{CFG['backend']['internalHost']}:{CFG['backend']['ports']['manager']}"
           "/api/admins/check?uuid=" + urllib.parse.quote(uuid))
    try:
        with urllib.request.urlopen(urllib.request.Request(url), timeout=5) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return False
    data = (body or {}).get("data") or {}
    return bool((body or {}).get("code") == 0 and data.get("isAdmin"))


_ID_CARD_RE = re.compile(r"^\d{17}[\dXx]$")


def _valid_id_card(number: str) -> bool:
    """校验 18 位居民身份证号（含校验位）。"""
    s = number.strip().upper()
    if not _ID_CARD_RE.match(s):
        return False
    weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
    check_map = "10X98765432"
    total = sum(int(s[i]) * weights[i] for i in range(17))
    return check_map[total % 11] == s[17]


@app.route("/api/verify")
def get_verify():
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    rec = db.get_verification(user["username"])
    if rec is None:
        return ok({"exists": False, "status": "none"})
    return ok({"exists": True, **rec})


@app.route("/api/verify", methods=["POST", "OPTIONS"])
def post_verify():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)

    body = request.get_json(silent=True) or {}
    real_name = (body.get("realName") or "").strip()
    id_type = (body.get("idType") or "id_card").strip()
    id_number = (body.get("idNumber") or "").strip()

    if not real_name:
        return fail("请输入真实姓名", status=400)
    if not id_number:
        return fail("请输入证件号码", status=400)

    if id_type == "id_card":
        if not _valid_id_card(id_number):
            return fail("身份证号格式不正确", status=400)
    elif id_type == "passport":
        if len(id_number) < 5 or not id_number.isalnum():
            return fail("护照号码格式不正确（至少 5 位字母或数字）", status=400)
    else:
        return fail("不支持的证件类型", status=400)

    existing = db.get_verification(user["username"])
    if existing and existing.get("status") == "approved":
        return fail("该账号已通过实名认证，无需重复提交", status=400)

    try:
        rec = db.upsert_verification(user["username"], real_name, id_type, id_number)
    except ValueError as e:
        return fail(str(e), status=409)
    message = "身份认证成功" if rec.get("status") == "approved" else "已提交，等待管理员审核"
    return ok(rec, message=message)


# ------------------------- 管理端：实名认证审核 -------------------------

@app.route("/api/verify/admin/list", methods=["GET", "OPTIONS"])
def admin_verify_list():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    if not _is_admin(user):
        return fail("无权限操作", code=403, status=403)
    status = request.args.get("status", "pending")
    limit = request.args.get("limit", 200)
    return ok(db.list_verifications(status, limit))


@app.route("/api/verify/admin/<int:record_id>/approve", methods=["POST", "OPTIONS"])
def admin_verify_approve(record_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    if not _is_admin(user):
        return fail("无权限操作", code=403, status=403)
    try:
        rec = db.review_verification(record_id, True, reviewer=user["username"])
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(rec, message="已通过认证")


@app.route("/api/verify/admin/<int:record_id>/reject", methods=["POST", "OPTIONS"])
def admin_verify_reject(record_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    if not _is_admin(user):
        return fail("无权限操作", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        rec = db.review_verification(record_id, False, reason=(body.get("reason") or ""),
                                     reviewer=user["username"])
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(rec, message="已驳回")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="身份认证服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["auth"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"身份认证服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    print(f"共享用户库（令牌校验）：{db.SHARED_USERS_DB}")
    app.run(host=args.host, port=args.port, debug=args.debug)
