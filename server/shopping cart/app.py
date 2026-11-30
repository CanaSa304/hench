"""购物车服务：对外提供购物车条目增删改查接口，数据落在 server/shopping cart/cart.db。

运行：
    python app.py                # 默认 http://127.0.0.1:5003
    python app.py --port 6003

接口：
    GET    /api/health                      健康检查
    GET    /api/cart                        获取购物车全部条目（默认空）
    POST   /api/cart                        加入购物车 {emoji?, name, spec?, price, count?}
    PUT    /api/cart/<id>                   更新条目 {count?, checked?}
    DELETE /api/cart/<id>                   删除条目
    PUT    /api/cart/check-all              全选 / 取消全选 {checked}
    DELETE /api/cart                        清空购物车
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
    return ok({"db": db.DB_PATH, "service": "shopping-cart"})


def _current_username() -> str | None:
    """从 Authorization: Bearer <token> 解析当前登录用户（复用 contact 用户库）。"""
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


# ----------------------------- 购物车 -----------------------------

@app.route("/api/cart")
def get_cart():
    """获取当前用户购物车全部条目及其合计信息。"""
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    items = db.list_items(username)
    total = round(sum((float(it["price"]) * int(it["count"])) for it in items if it["checked"]), 2)
    all_checked = len(items) > 0 and all(it["checked"] for it in items)
    return ok(
        {
            "list": items,
            "total": total,
            "count": len(items),
            "allChecked": all_checked,
        }
    )


@app.route("/api/cart", methods=["POST", "OPTIONS"])
def add_cart():
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    item = db.add_item(
        username,
        emoji=body.get("emoji", ""),
        name=body.get("name", ""),
        spec=body.get("spec", ""),
        price=body.get("price", 0),
        count=body.get("count", 1),
    )
    if item is None:
        return fail("商品名称不能为空", status=400)
    return ok(item, message="已加入购物车")


@app.route("/api/cart/<int:item_id>", methods=["PUT", "OPTIONS"])
def update_cart(item_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    has_count = "count" in body
    has_checked = "checked" in body
    if not has_count and not has_checked:
        return fail("缺少更新字段（count 或 checked）", status=400)
    item = db.update_item(
        username,
        item_id,
        count=body.get("count") if has_count else None,
        checked=body.get("checked") if has_checked else None,
    )
    if item is None:
        return fail("购物车条目不存在", status=404)
    return ok(item)


@app.route("/api/cart/<int:item_id>", methods=["DELETE", "OPTIONS"])
def remove_cart(item_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    if not db.remove_item(username, item_id):
        return fail("购物车条目不存在", status=404)
    return ok({"id": item_id})


@app.route("/api/cart/check-all", methods=["PUT", "OPTIONS"])
def check_all():
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    raw = body.get("checked", True)
    checked = (raw.strip().lower() not in ("false", "0", "no", "")
               if isinstance(raw, str) else bool(raw))
    updated = db.set_all_checked(username, checked)
    return ok({"checked": checked, "updated": updated})


@app.route("/api/cart", methods=["DELETE", "OPTIONS"])
def clear_cart():
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    deleted = db.clear(username)
    return ok({"deleted": deleted})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="购物车服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["cart"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"购物车服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
