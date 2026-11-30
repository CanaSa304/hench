"""收货地址服务：对外提供收货地址增删改查接口，数据落在 server/address/address.db。

运行：
    python app.py                # 默认 http://127.0.0.1:5009
    python app.py --port 6009

接口：
    GET    /api/health                      健康检查
    GET    /api/addresses                   当前用户地址列表（默认地址置顶）
    POST   /api/addresses                   新增地址 { name, phone, province, city, district, detail, is_default? }
    GET    /api/addresses/<id>              地址详情
    PUT    /api/addresses/<id>              更新地址
    DELETE /api/addresses/<id>              删除地址（若删默认则自动顺延）
    PUT    /api/addresses/<id>/default      设为默认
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
    return ok({"db": db.DB_PATH, "service": "address"})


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


@app.route("/api/addresses", methods=["GET", "OPTIONS"])
def list_addresses():
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_addresses(owner))


@app.route("/api/addresses", methods=["POST", "OPTIONS"])
def add_address():
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    if not (body.get("name") and body.get("phone")):
        return fail("请填写收货人姓名与电话", status=400)
    return ok(db.add_address(owner, body), message="已保存")


@app.route("/api/addresses/<int:addr_id>", methods=["GET", "OPTIONS"])
def get_address(addr_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    addr = db.get_address(owner, addr_id)
    if addr is None:
        return fail("地址不存在", code=404, status=404)
    return ok(addr)


@app.route("/api/addresses/<int:addr_id>", methods=["PUT", "OPTIONS"])
def update_address(addr_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    addr = db.update_address(owner, addr_id, body)
    if addr is None:
        return fail("地址不存在", code=404, status=404)
    return ok(addr, message="已更新")


@app.route("/api/addresses/<int:addr_id>", methods=["DELETE", "OPTIONS"])
def delete_address(addr_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    if not db.delete_address(owner, addr_id):
        return fail("地址不存在", code=404, status=404)
    return ok({"id": addr_id}, message="已删除")


@app.route("/api/addresses/<int:addr_id>/default", methods=["PUT", "OPTIONS"])
def set_default(addr_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    owner = _current_owner()
    if not owner:
        return fail("请先登录", code=401, status=401)
    if not db.set_default(owner, addr_id):
        return fail("地址不存在", code=404, status=404)
    return ok({"id": addr_id}, message="已设为默认")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="收货地址服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["address"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"地址服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
