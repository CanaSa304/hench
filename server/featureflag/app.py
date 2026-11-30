"""功能开关（Feature Flags）服务：统一存放「0 关闭 / 1 开启」的功能开关。

运行：
    python app.py                # 默认 http://127.0.0.1:5023
    python app.py --port 6023

对外接口（网关前缀 /featureflag）：
    GET  /api/health                       健康检查
    GET  /api/flags?group=home             开关映射（公开只读，小程序用）-> { flags: {"home.nav": 1, ...} }
    GET  /api/flags/admin/all              开关明细 + 分组（需管理员，后台配置页用）
    PUT  /api/flags/admin/toggle           单项切换（需管理员）{ key, enabled: 0|1 }
    PUT  /api/flags/admin/batch            批量保存（需管理员）{ flags: { key: 0|1, ... } }
    POST /api/flags/admin/reset            恢复内置默认值（需管理员，只重置 enabled）

说明：
- 读取接口公开且不校验登录，小程序冷启动即可拿到配置；写接口一律要求管理员。
- 开关值只落 0 / 1，前端未登记的 key 按「默认开启」处理，避免服务未启动时首页空白。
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
    return request.headers.get("Authorization", "").replace("Bearer ", "").strip()


def _is_admin(token: str) -> bool:
    """与其它微服务一致：先解析共享用户库 token，再向 manager 服务确认管理员身份。"""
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


def _require_admin():
    if not _is_admin(_token()):
        return fail("无权限（需管理员）", code=403, status=403)
    return None


def _admin_groups() -> list[dict]:
    """按分组组织开关明细，板块行在前、子项紧随其后，供后台渲染成两层清单。"""
    items = db.list_flags()
    order = list(db.GROUP_NAMES.keys())
    for it in items:
        if it["group_key"] not in order:
            order.append(it["group_key"])
    return [
        {
            "key": g,
            "name": db.GROUP_NAMES.get(g, g),
            "items": [it for it in items if it["group_key"] == g],
        }
        for g in order
    ]


@app.route("/api/health")
def health():
    return ok({"db": db.DB_PATH, "service": "featureflag", "flags": len(db.list_flags())})


@app.route("/api/flags", methods=["GET", "OPTIONS"])
def get_flags():
    """公开只读：返回 {key: 0|1} 映射，可按 group 过滤。"""
    if request.method == "OPTIONS":
        return ("", 204)
    group = (request.args.get("group") or "").strip() or None
    return ok({"group": group or "all", "flags": db.flag_map(group)})


@app.route("/api/flags/admin/all", methods=["GET", "OPTIONS"])
def admin_all():
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    return ok({"groups": _admin_groups(), "flags": db.flag_map()})


@app.route("/api/flags/admin/toggle", methods=["PUT", "OPTIONS"])
def admin_toggle():
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    key = str(body.get("key") or "").strip()
    if not key:
        return fail("请提供开关 key", status=400)
    row = db.set_flag(key, body.get("enabled", 1))
    if row is None:
        return fail("开关不存在", code=404, status=404)
    return ok(row, message="已更新")


@app.route("/api/flags/admin/batch", methods=["PUT", "OPTIONS"])
def admin_batch():
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    flags = body.get("flags")
    if not isinstance(flags, dict):
        return fail("请提供开关映射 flags", status=400)
    changed = db.set_flags_batch(flags)
    return ok({"updated": changed, "flags": db.flag_map()}, message=f"已保存 {changed} 项开关")


@app.route("/api/flags/admin/reset", methods=["POST", "OPTIONS"])
def admin_reset():
    """恢复内置默认开关值（不删除任何行，只覆盖 enabled）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    defaults = {k: (1 if e else 0) for (k, _g, _p, _n, _d, e, _s) in db.DEFAULT_FLAGS}
    changed = db.set_flags_batch(defaults)
    return ok({"updated": changed, "flags": db.flag_map()}, message="已恢复默认开关")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="功能开关服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["featureflag"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"功能开关服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
