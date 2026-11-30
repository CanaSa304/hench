"""运费体系服务：运费模板、地区计费规则与运费试算。

数据落在 server/freight/freight.db。

运行：
    python app.py                # 默认 http://127.0.0.1:5015
    python app.py --port 6015

接口：
    GET    /api/health                          健康检查
    GET    /api/freight/templates               运费模板列表（非管理员仅返回启用中的）
    POST   /api/freight/templates               新建模板（管理端）
    PUT    /api/freight/templates/<id>          修改模板（管理端）
    DELETE /api/freight/templates/<id>          删除模板（管理端）
    GET    /api/freight/rules?template_id=      地区规则列表
    POST   /api/freight/rules                   新建地区规则（管理端）
    PUT    /api/freight/rules/<id>              修改地区规则（管理端）
    DELETE /api/freight/rules/<id>              删除地区规则（管理端）
    POST   /api/freight/calc                    运费试算（下单 / 结算页实时调用）
    GET    /api/freight/calc                    运费试算（GET 便捷版，参数见下）

POST /api/freight/calc 请求体：
    {
      "province": "广东", "city": "深圳",
      "amount": 199,                            // 商品金额，不传则按 items 汇总
      "items": [{"pid": "seal-tape", "count": 2, "price": 199, "weight": 0.5}]
    }
返回：
    { freight, base, surcharge, free_shipping, threshold, gap, template_name,
      charge_mode, qty, amount, region, groups[] }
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


@app.route("/api/health")
def health():
    return ok({"db": db.DB_PATH, "service": "freight", "templates": len(db.list_templates())})


def _token() -> str:
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:].strip()
    return request.args.get("token", "").strip()


def _current_user() -> dict | None:
    return db.get_user_by_token(_token())


def _is_admin(token: str = "") -> bool:
    token = token or _token()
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
    if not _is_admin():
        return fail("无权限（需管理员）", code=403, status=403)
    return None


def _num(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _int(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


# ----------------------------- 运费试算 -----------------------------

def _do_calc(payload: dict) -> dict:
    items = payload.get("items") or []
    if not isinstance(items, list):
        items = []
    norm_items = []
    for it in items:
        if not isinstance(it, dict):
            continue
        norm_items.append({
            "pid": it.get("pid") or "",
            "count": _int(it.get("count", 1), 1),
            "price": _num(it.get("price", 0)),
            "weight": _num(it.get("weight", 0)),
            "freight_template_id": _int(it.get("freight_template_id", 0), 0),
        })
    if not norm_items:
        norm_items = [{
            "pid": "", "count": _int(payload.get("count", 1), 1),
            "price": _num(payload.get("price", 0)),
            "weight": _num(payload.get("weight", 0)),
            "freight_template_id": _int(payload.get("template_id", 0), 0),
        }]
    amount = payload.get("amount")
    amount = None if amount in (None, "") else _num(amount)
    def _text(v):
        if isinstance(v, str):
            return v.strip()
        return "" if v is None else str(v)
    province = _text(payload.get("province"))
    city = _text(payload.get("city"))
    if not province:
        # 前端未上传省 / 市时，从单行地址文本回推
        province, city = db.guess_region(_text(payload.get("address")))
    return db.calc_freight(norm_items, province=province, city=city, amount=amount)


@app.route("/api/freight/calc", methods=["POST", "OPTIONS"])
def calc_post():
    if request.method == "OPTIONS":
        return ("", 204)
    body = request.get_json(silent=True) or {}
    return ok(_do_calc(body))


@app.route("/api/freight/calc", methods=["GET", "OPTIONS"])
def calc_get():
    if request.method == "OPTIONS":
        return ("", 204)
    args = request.args
    payload = {
        "province": args.get("province", ""),
        "city": args.get("city", ""),
        "amount": args.get("amount", ""),
        "count": args.get("count", 1),
        "weight": args.get("weight", 0),
        "template_id": args.get("template_id", 0),
        "items": [],
    }
    pids = [p for p in (args.get("pid", "") or "").split(",") if p]
    if pids:
        counts = [c for c in (args.get("count_list", "") or "").split(",")]
        for i, p in enumerate(pids):
            payload["items"].append({
                "pid": p,
                "count": _int(counts[i] if i < len(counts) else 1, 1),
                "price": _num(args.get("price", 0)),
                "weight": _num(args.get("weight", 0)),
            })
    return ok(_do_calc(payload))


# ----------------------------- 运费模板 -----------------------------

@app.route("/api/freight/templates", methods=["GET", "OPTIONS"])
def list_templates():
    if request.method == "OPTIONS":
        return ("", 204)
    only_enabled = not _is_admin()
    return ok(db.list_templates(only_enabled=only_enabled))


@app.route("/api/freight/templates", methods=["POST", "OPTIONS"])
def add_template():
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    try:
        return ok(db.create_template(body), message="已创建运费模板")
    except ValueError as e:
        return fail(str(e), status=400)


@app.route("/api/freight/templates/<int:tid>", methods=["PUT", "OPTIONS"])
def edit_template(tid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    tpl = db.update_template(tid, body)
    if tpl is None:
        return fail("模板不存在", code=404, status=404)
    return ok(tpl, message="已更新")


@app.route("/api/freight/templates/<int:tid>", methods=["DELETE", "OPTIONS"])
def remove_template(tid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    if not db.delete_template(tid):
        return fail("模板不存在", code=404, status=404)
    return ok({"id": tid}, message="已删除")


# ----------------------------- 地区规则 -----------------------------

@app.route("/api/freight/rules", methods=["GET", "OPTIONS"])
def list_rules():
    if request.method == "OPTIONS":
        return ("", 204)
    tid = request.args.get("template_id", "")
    return ok(db.list_rules(_int(tid, 0) or None))


@app.route("/api/freight/rules", methods=["POST", "OPTIONS"])
def add_rule():
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    try:
        return ok(db.create_rule(body), message="已创建地区规则")
    except ValueError as e:
        return fail(str(e), status=400)


@app.route("/api/freight/rules/<int:rid>", methods=["PUT", "OPTIONS"])
def edit_rule(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    rule = db.update_rule(rid, body)
    if rule is None:
        return fail("规则不存在", code=404, status=404)
    return ok(rule, message="已更新")


@app.route("/api/freight/rules/<int:rid>", methods=["DELETE", "OPTIONS"])
def remove_rule(rid: int):
    if request.method == "OPTIONS":
        return ("", 204)
    denied = _require_admin()
    if denied:
        return denied
    if not db.delete_rule(rid):
        return fail("规则不存在", code=404, status=404)
    return ok({"id": rid}, message="已删除")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="运费体系服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["freight"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"运费服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
