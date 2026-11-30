"""发布内容服务：对外提供内容的发布 / 查询 / 删除接口。

运行：
    python app.py                # 默认 http://127.0.0.1:5006
    python app.py --port 6000

接口：
    GET    /api/health         健康检查
    POST   /api/posts          发布内容 { channel, content, author? }
    GET    /api/posts          列出内容 ?channel=&limit=&page= （按发布时间倒序，page 从 1 开始）
    GET    /api/posts/<id>     查询单条内容
    DELETE /api/posts/<id>     删除单条内容

频道 channel 取值对应首页快捷入口 id：
    discount    折扣专区
    buy-hench   技术服务
    buy-xbox    企业支持
    buy-hengchi 个人定制
"""
from __future__ import annotations

import argparse

from flask import Flask, jsonify, request

import db

# 导入即确保表结构存在（既覆盖 `python app.py` 启动，也覆盖测试 / 导入场景）
db.init_db()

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
        "service": "publish",
        "channels": list(db.CHANNELS),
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


@app.route("/api/posts", methods=["POST", "OPTIONS"])
def post_post():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    channel = (body.get("channel") or "").strip()
    content = (body.get("content") or "").strip()

    if not content:
        return fail("发布内容不能为空", status=400)
    if not channel:
        return fail("请选择发布频道", status=400)
    if channel not in db.CHANNELS:
        return fail("无效的发布频道", status=400)
    # 发布者强制绑定为登录用户，不信任客户端传入的 author，杜绝冒名。
    author = user["nickname"] or user["username"]
    try:
        rec = db.add_post(channel, content, author, user["username"])
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(rec, message="发布成功")


@app.route("/api/posts", methods=["GET", "OPTIONS"])
def get_posts():
    if request.method == "OPTIONS":
        return ("", 204)
    channel = request.args.get("channel", "").strip()
    try:
        limit = int(request.args.get("limit", 200))
    except ValueError:
        limit = 200
    try:
        page = int(request.args.get("page", 1))
    except ValueError:
        page = 1
    if channel and channel not in db.CHANNELS:
        return fail("无效的频道", status=400)
    page = max(1, page)
    items = db.list_posts(channel, limit, page)
    return ok(items, total=db.count_posts(channel), page=page)


@app.route("/api/posts/<int:pid>", methods=["GET", "OPTIONS"])
def get_post(pid):
    if request.method == "OPTIONS":
        return ("", 204)
    rec = db.get_post(pid)
    if rec is None:
        return fail("内容不存在", code=404, status=404)
    return ok(rec)


@app.route("/api/posts/<int:pid>", methods=["DELETE", "OPTIONS"])
def delete_post(pid):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    rec = db.get_post(pid)
    if rec is None:
        return fail("内容不存在", code=404, status=404)
    # 仅允许发布者本人删除：优先按写入时绑定的账号判权（昵称可改、可重名，不能作为凭证）
    identity = user["username"]
    owner = db.get_post_owner(pid)
    if owner:
        if owner != identity:
            return fail("只能删除自己发布的内容", code=403, status=403)
    else:
        # 历史数据没有账号字段：昵称可随意修改且不唯一，不能作为删除凭证
        author = rec.get("author") or ""
        if author != identity:
            return fail("该历史内容缺少归属信息，无法删除", code=403, status=403)
    removed = db.delete_post(pid)
    if not removed:
        return fail("内容不存在", code=404, status=404)
    return ok({"id": pid}, message="已删除")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="发布内容服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["publish"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"发布内容服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
