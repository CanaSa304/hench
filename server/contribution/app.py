"""贡献星盘服务：把「我的」页的贡献热力图从静态 UI 变成真实数据。

数据不是另存一份流水，而是按账号只读聚合各业务库中已有的真实行为
（订单 / 评价 / 社区 / 发布 / 收藏 + 加入日期），因此用户下一单、写条评价、
晒个单，星盘下次刷新就会自动变亮，无需其它服务配合打点。

运行：
    python app.py                # 默认 http://127.0.0.1:5022
    python app.py --port 6022

接口：
    GET  /api/health                     健康检查
    GET  /api/contribution/heatmap       我的贡献星盘（Bearer，?weeks=27）
    GET  /api/contribution/summary       我的贡献摘要（Bearer）
    POST /api/contribution/record        记录手工 / 扩展贡献（Bearer，按 ref 幂等）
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
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
    return resp


def _current_user() -> dict | None:
    auth = request.headers.get("Authorization", "")
    token = auth[7:].strip() if auth.startswith("Bearer ") else request.args.get("token", "")
    if not token:
        return None
    return db.get_user_by_token(token)


@app.route("/api/health")
def health():
    return ok({"service": "contribution", "db": db.DB_PATH,
               "sources": list(db.SOURCE_WEIGHTS.keys())})


@app.route("/api/contribution/heatmap", methods=["GET", "OPTIONS"])
def heatmap():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok(db.get_heatmap(user["username"], request.args.get("weeks")))


@app.route("/api/contribution/summary", methods=["GET", "OPTIONS"])
def summary():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    data = db.get_heatmap(user["username"], request.args.get("weeks"))
    return ok({k: data[k] for k in (
        "username", "weekCount", "startDate", "endDate", "total", "max", "activeDays",
        "currentStreak", "longestStreak", "bestDay", "bestDayCount",
        "firstContribution", "joinedAt", "sources", "updatedAt",
    )})


@app.route("/api/contribution/record", methods=["POST", "OPTIONS"])
def record():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    try:
        event = db.record_event(
            user["username"],
            source=body.get("source", "manual"),
            ref=body.get("ref", ""),
            weight=body.get("weight", 1),
            occurred_on=body.get("occurred_on", ""),
            note=body.get("note", ""),
        )
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(event, message="贡献已记录")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="贡献星盘服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["contribution"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"贡献星盘服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
