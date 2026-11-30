"""聊天服务：对外提供会话 / 消息接口，数据落在 server/contact/chat.db。

运行：
    python app.py                # 默认 http://127.0.0.1:5001
    python app.py --port 6000

接口：
    GET    /api/health
    GET    /api/contacts?keyword=            会话列表
    GET    /api/contacts/<id>                会话详情
    GET    /api/contacts/<id>/messages       消息列表
    POST   /api/contacts/<id>/messages       发消息  {content, sender?}
    PUT    /api/contacts/<id>/read           标记该会话已读
    PUT    /api/contacts/read-all            全部已读
    PUT    /api/contacts/<id>/draft          保存草稿 {draft}

    POST   /api/auth/register                     账号+密码注册 {username, password}
    POST   /api/auth/login                         账号+密码登录 {username, password}
    POST   /api/auth/admin-login                   管理后台登录：管理员账号 + 密码 {username, password}
    POST   /api/auth/wechat                       微信登录 {code, deviceId?, nickname?, avatar?}
    POST   /api/auth/bind-wechat                  绑定微信（需登录）{token, code, deviceId?, nickname?, avatar?}
    POST   /api/auth/silent                       静默自动登录（启动）{code, deviceId?}
    GET    /api/auth/me                           Token 校验（Authorization: Bearer <token>）

远程 UUID 查询（用户设备 PowerShell 经网关 /uuid 访问）：
    GET    /api/uuid?token=xxx[&format=text]      Token 查询（也支持 Authorization: Bearer）
    POST   /api/uuid                              {token} 或 {username, password} 查询

管理端（需管理员 token）：
    GET    /api/admin/chats?keyword=&pending=    客户咨询会话列表 + 概览
    GET    /api/admin/chats/<id>/messages        会话 + 消息（客户 / 商家回复）
    POST   /api/admin/chats/<id>/messages        商家回复 {content}，并实时推送到小程序
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import urllib.parse
import urllib.request
import sys
import threading
import time

from flask import Flask, Response, jsonify, request
from flask_sock import Sock

import db

# 微信登录配置（AppID / AppSecret）与订单服务共用 server/wxpay.env，只填一处即可
_SERVER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SERVER_DIR not in sys.path:
    sys.path.insert(0, _SERVER_DIR)
import wechat_env  # noqa: E402

wechat_env.load_env_file()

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

sock = Sock(app)

# 在线 WebSocket 连接：chat_id -> 连接列表（用于同一会话内的实时广播）
_CHAT_LOCK = threading.Lock()
_CHAT_CLIENTS: dict = {}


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
    return ok({"db": db.DB_PATH, "service": "contact"})


def _current_user():
    """从 Authorization: Bearer <token> 解析当前登录用户。"""
    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    else:
        token = request.args.get("token", "")
    return db.get_user_by_token(token)


def _client_ip() -> str:
    """取真实客户端 IP：优先反向代理头 X-Forwarded-For，其次 remote_addr。"""
    forwarded = request.headers.get("X-Forwarded-For", "")
    ip = forwarded.split(",")[0].strip() if forwarded else ""
    if not ip:
        ip = request.remote_addr or ""
    # 兼容 IPv4-mapped IPv6：::ffff:192.168.1.5 -> 192.168.1.5
    if ip.lower().startswith("::ffff:"):
        ip = ip[7:]
    return ip


# ----------------------------- 登录失败限流 -----------------------------
_LOGIN_FAILS: dict = {}
_LOGIN_LOCK = threading.Lock()
LOGIN_MAX_FAILS = 8      # 窗口内允许的失败次数
LOGIN_WINDOW = 300       # 统计窗口（秒）
LOGIN_BLOCK = 600        # 超限后的封禁时长（秒）


def _login_key(username: str) -> str:
    return (username or "").strip().lower() + "|" + _client_ip()


def _login_blocked(username: str) -> bool:
    key = _login_key(username)
    now = time.time()
    with _LOGIN_LOCK:
        item = _LOGIN_FAILS.get(key)
        if not item:
            return False
        fails, first_ts, blocked_until = item
        if blocked_until and blocked_until > now:
            return True
        if now - first_ts > LOGIN_WINDOW:
            _LOGIN_FAILS.pop(key, None)
            return False
        return fails >= LOGIN_MAX_FAILS


def _record_login_fail(username: str) -> None:
    key = _login_key(username)
    now = time.time()
    with _LOGIN_LOCK:
        fails, first_ts, _ = _LOGIN_FAILS.get(key, (0, now, 0))
        if now - first_ts > LOGIN_WINDOW:
            fails, first_ts = 0, now
        fails += 1
        blocked_until = now + LOGIN_BLOCK if fails >= LOGIN_MAX_FAILS else 0
        _LOGIN_FAILS[key] = (fails, first_ts, blocked_until)
        # 简单防膨胀：记录过多时清掉已解封的条目
        if len(_LOGIN_FAILS) > 5000:
            for k, v in list(_LOGIN_FAILS.items()):
                if v[2] and v[2] < now:
                    _LOGIN_FAILS.pop(k, None)


def _clear_login_fail(username: str) -> None:
    with _LOGIN_LOCK:
        _LOGIN_FAILS.pop(_login_key(username), None)


@app.route("/api/contacts")
def contacts():
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    keyword = request.args.get("keyword", "")
    return ok(db.list_chats(user["username"], keyword))


@app.route("/api/contacts", methods=["POST", "OPTIONS"])
def create_contact():
    """创建会话：{ kind: "service" } 创建客服会话，或 { name, avatar?, color? } 自定义。"""
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    kind = (body.get("kind") or "").strip()
    if kind == "service":
        try:
            chat = db.find_or_create_customer_service(user["username"], user.get("uuid", ""))
        except ValueError as e:
            return fail(str(e), status=409)
    else:
        name = (body.get("name") or "").strip()
        if not name:
            return fail("缺少会话名称", status=400)
        chat = db.create_contact(
            user["username"], name,
            body.get("avatar", ""), body.get("color", "#007aff"),
        )
    return ok(chat)


@app.route("/api/contacts/<chat_id>")
def contact_detail(chat_id: str):
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    chat = db.get_chat(chat_id, user["username"])
    if chat is None:
        return fail("会话不存在", status=404)
    return ok(chat)


@app.route("/api/contacts/<chat_id>/messages")
def messages(chat_id: str):
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    if db.get_chat(chat_id, user["username"]) is None:
        return fail("会话不存在", status=404)
    limit = request.args.get("limit", 200, type=int)
    return ok(db.get_messages(chat_id, user["username"], limit))


@app.route("/api/contacts/<chat_id>/messages", methods=["POST", "OPTIONS"])
def post_message(chat_id: str):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    content = body.get("content") or body.get("msg") or ""
    sender = body.get("sender", "self")
    msg = db.add_message(chat_id, content, sender, user["username"])
    if msg is None:
        return fail("会话不存在或内容为空", status=400)
    return ok(msg)


@app.route("/api/contacts/<chat_id>/read", methods=["PUT", "POST", "OPTIONS"])
def read_chat(chat_id: str):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok({"id": chat_id, "updated": db.mark_read(chat_id, user["username"])})


@app.route("/api/contacts/read-all", methods=["PUT", "POST", "OPTIONS"])
def read_all():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    return ok({"updated": db.mark_all_read(user["username"])})


@app.route("/api/contacts/<chat_id>/draft", methods=["PUT", "POST", "OPTIONS"])
def save_draft(chat_id: str):
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    draft = body.get("draft", "")
    if not db.save_draft(chat_id, draft, user["username"]):
        return fail("会话不存在", status=404)
    return ok({"id": chat_id, "draft": draft})


# ----------------------------- 实时聊天 WebSocket -----------------------------

def _flip(sender: str) -> str:
    return "other" if sender == "self" else "self"


def _broadcast(chat_id: str, payload: dict) -> None:
    """把一条消息广播给该会话的所有在线连接；type 按各连接视角（self/other）翻转。"""
    with _CHAT_LOCK:
        conns = list(_CHAT_CLIENTS.get(chat_id, []))
    for c in conns:
        try:
            msg = dict(payload)
            msg["type"] = payload["type"] if c["is_owner"] else _flip(payload["type"])
            c["ws"].send(json.dumps({"type": "message", "data": msg}))
        except Exception:
            pass


@sock.route("/ws/chat")
def ws_chat(ws):
    """聊天 WebSocket：连接即下发历史；收到消息则落库并广播到同会话其他连接。

    协议（与 miniapp/utils/chatSocket.js 对齐）：
      连接： ws://<host>/ws/chat?chatId=<id>&token=<token>
      客户端 -> 服务端： {"type":"message","content":...,"clientId":...} / {"type":"sync"}
      服务端 -> 客户端： {"type":"history","data":[...]} / {"type":"message","data":{...}}
    """
    chat_id = (request.args.get("chatId") or "").strip()
    token = (request.args.get("token") or "").strip()
    user = db.get_user_by_token(token)
    if not user:
        return
    owner = user["username"]
    chat = db.get_chat(chat_id, owner)
    if not chat:
        return
    is_owner = (owner == chat.get("owner"))

    conn = {"ws": ws, "username": owner, "is_owner": is_owner}
    with _CHAT_LOCK:
        _CHAT_CLIENTS.setdefault(chat_id, []).append(conn)
    try:
        ws.send(json.dumps({"type": "history", "data": db.get_messages(chat_id, owner)}))
        while True:
            raw = ws.receive()
            if raw is None:
                break
            try:
                obj = json.loads(raw)
            except (TypeError, ValueError):
                continue
            t = obj.get("type")
            if t == "sync":
                ws.send(json.dumps({"type": "history", "data": db.get_messages(chat_id, owner)}))
            elif t == "message":
                content = (obj.get("content") or "").strip()
                if not content:
                    continue
                client_id = obj.get("clientId")
                stored = db.add_message(chat_id, content, sender="self" if is_owner else "other", owner=owner)
                if stored:
                    stored["clientId"] = client_id
                    _broadcast(chat_id, stored)
    finally:
        with _CHAT_LOCK:
            lst = _CHAT_CLIENTS.get(chat_id)
            if lst and conn in lst:
                lst.remove(conn)


# ----------------------------- 账号认证 -----------------------------

def _auth_body():
    return request.get_json(silent=True) or {}


# 微信小程序 AppID / AppSecret（在微信公众平台获取，写在 server/wxpay.env）。
# 未配置时走本地模拟：用 code 派生稳定 openid，方便无 AppID 时联调；
# 但模拟出来的 dev_openid_* 无法用于微信支付，真实收款必须配置 AppSecret。
WX_APPID = wechat_env.get("WX_APPID")
WX_SECRET = wechat_env.get("WX_SECRET")


def _code_to_openid(code: str, device_id: str = "") -> str:
    """用登录 code 换取微信 openid。
    配置了 AppID/Secret 时走官方接口（openid 天然稳定，与微信账号一一对应）；
    否则本地模拟：用设备级稳定标识派生 openid，保证同一微信用户始终对应同一账号。
    """
    if WX_APPID and WX_SECRET:
        url = "https://api.weixin.qq.com/sns/jscode2session?" + urllib.parse.urlencode({
            "appid": WX_APPID,
            "secret": WX_SECRET,
            "js_code": code,
            "grant_type": "authorization_code",
        })
        try:
            with urllib.request.urlopen(url, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception as e:  # pragma: no cover
            raise ValueError("微信登录请求失败：" + str(e))
        if data.get("errcode"):
            raise ValueError("微信登录失败：" + str(data.get("errmsg") or data.get("errcode")))
        if not data.get("openid"):
            raise ValueError("微信登录失败：未返回 openid")
        return data["openid"]
    # 本地模拟：优先用设备级稳定标识，确保重复登录是同一账号
    seed = (device_id or code or "default").strip()
    return "dev_openid_" + hashlib.sha256(seed.encode("utf-8")).hexdigest()[:20]


@app.route("/api/auth/set-username", methods=["POST", "OPTIONS"])
def auth_set_username():
    """已登录账号修改账号名（主键），并级联更新会话归属。入参 { username }。"""
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = _auth_body()
    new_username = (body.get("username") or "").strip()
    try:
        result = db.rename_user(user["username"], new_username)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok({
        "username": result["username"],
        "uuid": result["uuid"],
    }, message="账号名修改成功")


@app.route("/api/auth/register", methods=["POST", "OPTIONS"])
def auth_register():
    """账号 + 密码注册：密码经服务端动态加密（随机盐 + pepper）后落库。"""
    if request.method == "OPTIONS":
        return ("", 204)
    body = _auth_body()
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""
    try:
        user = db.register_user(username, password)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok({
        "token": user["token"],
        "username": user["username"],
        "uuid": user["uuid"],
    }, message="注册成功")


@app.route("/api/auth/login", methods=["POST", "OPTIONS"])
def auth_login():
    """账号 + 密码登录：校验动态密文，成功返回新签发的 token。"""
    if request.method == "OPTIONS":
        return ("", 204)
    body = _auth_body()
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""
    if _login_blocked(username):
        return fail("尝试次数过多，请稍后再试", code=429, status=429)
    user = db.authenticate_user(username, password)
    if user is None:
        _record_login_fail(username)
        return fail("账号或密码错误", code=1, status=401)
    _clear_login_fail(username)
    login = db.record_login(user["id"], _client_ip())
    return ok({
        "token": user["token"],
        "username": user["username"],
        "uuid": user["uuid"],
        "nickname": user["nickname"],
        "avatar": user["avatar"],
        **login,
    }, message="登录成功")


@app.route("/api/auth/admin-login", methods=["POST", "OPTIONS"])
def auth_admin_login():
    """管理后台专用登录：管理员账号 + 密码。

    安全约束（原「凭 UUID 换 token」接口已移除，UUID 不是凭证）：
    - 必须提供正确的账号密码；
    - 管理员表已登记过管理员时，账号还必须是已登记的管理员；
    - 管理员表为空（首次引导）时，允许任意可登录账号进入后台把自己登记为首位管理员。
    """
    if request.method == "OPTIONS":
        return ("", 204)
    body = _auth_body()
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""
    if not username or not password:
        return fail("请输入管理员账号与密码", status=400)
    if _login_blocked(username):
        return fail("尝试次数过多，请稍后再试", code=429, status=429)
    user = db.authenticate_user(username, password)
    if user is None:
        _record_login_fail(username)
        return fail("账号或密码错误", code=1, status=401)
    _clear_login_fail(username)
    if db.admin_count() > 0 and not db.is_admin_uuid(user["uuid"]):
        return fail("该账号不是管理员，无权限进入后台", code=403, status=403)
    login = db.record_login(user["id"], _client_ip())
    return ok({
        "token": user["token"],
        "username": user["username"],
        "uuid": user["uuid"],
        "nickname": user["nickname"],
        "avatar": user["avatar"],
        **login,
    }, message="登录成功")


@app.route("/api/auth/wechat", methods=["POST", "OPTIONS"])
def auth_wechat():
    if request.method == "OPTIONS":
        return ("", 204)
    body = _auth_body()
    code = (body.get("code") or "").strip()
    device_id = (body.get("deviceId") or "").strip()
    nickname = (body.get("nickname") or "").strip()
    avatar = (body.get("avatar") or "").strip()
    if not code:
        return fail("缺少微信登录 code", status=400)
    try:
        openid = _code_to_openid(code, device_id)
    except ValueError as e:
        return fail(str(e), status=401)
    user = db.find_or_create_wechat_user(openid, nickname, avatar)
    # 登录统计：累计次数 + 最近登录时间 / IP / 时间戳；首次登录会返回 firstLogin=True
    login = db.record_login(user["id"], _client_ip())
    return ok({
        "token": user["token"],
        "username": user["username"],
        "uuid": user["uuid"],
        "nickname": user["nickname"],
        "avatar": user["avatar"],
        **login,
    }, message="微信登录成功")


@app.route("/api/auth/bind-wechat", methods=["POST", "OPTIONS"])
def auth_bind_wechat():
    if request.method == "OPTIONS":
        return ("", 204)
    body = _auth_body()
    code = (body.get("code") or "").strip()
    device_id = (body.get("deviceId") or "").strip()
    nickname = (body.get("nickname") or "").strip()
    avatar = (body.get("avatar") or "").strip()

    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    else:
        token = body.get("token") or ""
    user = db.get_user_by_token(token)
    if user is None:
        return fail("请先登录后再绑定微信", code=401, status=401)
    if not code:
        return fail("缺少微信登录 code", status=400)
    try:
        openid = _code_to_openid(code, device_id)
        result = db.bind_wechat_to_user(user["id"], openid, nickname, avatar)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok({
        "username": result["username"],
        "uuid": result["uuid"],
        "nickname": result["nickname"],
        "avatar": result["avatar"],
        "bound": True,
    }, message="微信绑定成功")


@app.route("/api/auth/silent", methods=["POST", "OPTIONS"])
def auth_silent():
    """小程序启动时静默自动登录（无需用户手势）。

    入参 { code, deviceId? }，与微信登录共用 code→openid 逻辑。
    仅当该微信已绑定账号时返回 { token, username, nickname, avatar }；
    未绑定或缺少 code 时返回 code=2，由小程序回退到手动点击微信登录。
    """
    if request.method == "OPTIONS":
        return ("", 204)
    body = _auth_body()
    code = (body.get("code") or "").strip()
    device_id = (body.get("deviceId") or "").strip()
    if not code:
        return fail("缺少微信登录 code", code=2, status=400)
    try:
        openid = _code_to_openid(code, device_id)
    except ValueError as e:
        return fail(str(e), code=2, status=401)
    user = db.get_user_by_openid(openid)
    if user is None:
        return fail("该微信尚未绑定账号，请先手动登录", code=2, status=401)
    login = db.record_login(user["id"], _client_ip())
    return ok({
        "token": user["token"],
        "username": user["username"],
        "uuid": user["uuid"],
        "nickname": user["nickname"],
        "avatar": user["avatar"],
        **login,
    }, message="静默登录成功")


@app.route("/api/auth/profile", methods=["POST", "OPTIONS"])
def auth_update_profile():
    """保存当前登录账号的昵称 / 头像（手动授权微信昵称头像后调用）。

    入参 { nickname?, avatar? }（avatar 为资料服务上传后返回的文件名）。
    写入共享用户库，后续登录接口返回的就是这里保存的值。
    """
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = _auth_body()
    nickname = body.get("nickname")
    avatar = body.get("avatar")
    if nickname is None and avatar is None:
        return fail("缺少需要更新的资料", status=400)
    result = db.update_user_profile(
        user["id"],
        nickname=(str(nickname).strip()[:40] if nickname is not None else None),
        avatar=(str(avatar).strip()[:120] if avatar is not None else None),
    )
    if result is None:
        return fail("账号不存在", code=404, status=404)
    return ok(result, message="资料已保存")


@app.route("/api/auth/me", methods=["GET", "OPTIONS"])
def auth_me():
    if request.method == "OPTIONS":
        return ("", 204)
    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    else:
        token = request.args.get("token", "")
    user = db.get_user_by_token(token)
    if user is None:
        return fail("未登录或登录已失效", code=401, status=401)
    return ok({
        "username": user["username"],
        "uuid": user["uuid"],
        "nickname": user["nickname"],
        "avatar": user["avatar"],
        "wechatBound": user["wechat_bound"],
        **db.get_login_stats(user["id"]),
    })


# ----------------------------- 远程 UUID 查询 -----------------------------

def _request_token() -> str:
    """从 Authorization: Bearer 或 ?token= 提取 token。"""
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:].strip()
    return (request.args.get("token") or "").strip()


def _wants_plain_text() -> bool:
    """PowerShell 想直接拿到一行 UUID：format=text 或 Accept: text/plain。"""
    if (request.args.get("format") or "").strip().lower() == "text":
        return True
    return (request.headers.get("Accept") or "").lower().startswith("text/plain")


def _uuid_result(user: dict):
    user_uuid = (user.get("uuid") or "").strip()
    if not user_uuid:
        return fail("账号尚未生成 UUID，请先在小程序登录一次", code=404, status=404)
    if _wants_plain_text():
        return Response(user_uuid, mimetype="text/plain")
    return ok({"uuid": user_uuid, "username": user.get("username") or ""})


@app.route("/api/uuid", methods=["GET", "POST", "OPTIONS"])
def remote_uuid():
    """远程查询当前账号的 UUID：只读，不签发 token，UUID 也不是登录凭证。

    鉴权二选一：
      - Token：GET /api/uuid?token=xxx、Authorization: Bearer xxx 或 POST {"token": "xxx"}
      - 账号密码：POST {"username": "...", "password": "..."}（只校验，不轮换已有 token）
    默认返回 {"code":0,"data":{"uuid":"...","username":"..."}}；
    ?format=text 或 Accept: text/plain 时只返回 UUID 纯文本，方便 PowerShell 直接取值。
    账号密码方式复用登录限流（8 次 / 300 秒，超限封禁 600 秒）。
    """
    if request.method == "OPTIONS":
        return ("", 204)
    body = _auth_body() if request.method == "POST" else {}
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""
    token = (body.get("token") or "").strip()

    if username or password:
        if not username or not password:
            return fail("请同时提供账号和密码", status=400)
        if _login_blocked(username):
            return fail("尝试次数过多，请稍后再试", code=429, status=429)
        user = db.verify_user_credentials(username, password)
        if user is None:
            _record_login_fail(username)
            return fail("账号或密码错误", code=1, status=401)
        _clear_login_fail(username)
        return _uuid_result(user)

    user = db.get_user_by_token(token or _request_token())
    if user is None:
        return fail("未登录或登录已失效，请提供 token 或账号密码", code=401, status=401)
    return _uuid_result(user)


# ----------------------------- 管理端：账号总览 -----------------------------

def _is_admin_request() -> bool:
    """当前请求是否由已登记管理员发起（后台用户管理用）。"""
    user = _current_user()
    if user is None:
        return False
    return db.is_admin_uuid(user.get("uuid") or "")


@app.route("/api/admin/users", methods=["GET", "OPTIONS"])
def admin_users():
    """管理员：分页查看小程序账号（账号 / 昵称 / UUID 搜索）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    if not _is_admin_request():
        return fail("无权限（需管理员）", code=403, status=403)
    keyword = request.args.get("keyword", "")
    page = request.args.get("page", 1)
    limit = request.args.get("limit", 20)
    role = request.args.get("role", "")
    return ok(db.list_users(keyword, page, limit, role))


@app.route("/api/admin/users/summary", methods=["GET", "OPTIONS"])
def admin_users_summary():
    if request.method == "OPTIONS":
        return ("", 204)
    if not _is_admin_request():
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.get_user_summary())


# ----------------------------- 管理端：客户信息 / 商家回复 -----------------------------

@app.route("/api/admin/chats", methods=["GET", "OPTIONS"])
def admin_chats():
    """管理员：查看小程序「联系商家」产生的全部客户会话与消息概览。"""
    if request.method == "OPTIONS":
        return ("", 204)
    if not _is_admin_request():
        return fail("无权限（需管理员）", code=403, status=403)
    keyword = request.args.get("keyword", "")
    pending = request.args.get("pending", "") in ("1", "true", "yes")
    limit = request.args.get("limit", 200, type=int) or 200
    return ok({
        "list": db.list_admin_chats(keyword, pending, limit),
        "summary": db.admin_chats_summary(),
    })


@app.route("/api/admin/chats/<chat_id>/messages", methods=["GET", "POST", "OPTIONS"])
def admin_chat_messages(chat_id: str):
    """管理员：读取某客户会话的消息；POST 则以商家身份回复并实时广播给小程序。"""
    if request.method == "OPTIONS":
        return ("", 204)
    if not _is_admin_request():
        return fail("无权限（需管理员）", code=403, status=403)
    chat = db.get_admin_chat(chat_id)
    if chat is None:
        return fail("会话不存在", status=404)

    if request.method == "GET":
        limit = request.args.get("limit", 200, type=int) or 200
        return ok({"chat": chat, "list": db.get_messages(chat_id, "", min(limit, 500))})

    body = request.get_json(silent=True) or {}
    content = (body.get("content") or body.get("msg") or "").strip()
    if not content:
        return fail("回复内容不能为空", status=400)
    if len(content) > 1000:
        return fail("回复内容不能超过 1000 字", status=400)
    # 小程序视角：'other' 即商家发来的消息，会显示在聊天气泡左侧、计入未读
    stored = db.add_message(chat_id, content, "other")
    if stored is None:
        return fail("回复发送失败", status=400)
    # 客户若正打开聊天页，通过 WebSocket 立刻收到这条回复
    _broadcast(chat_id, stored)
    return ok(stored, message="回复已发送")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="聊天服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["contact"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"聊天服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
