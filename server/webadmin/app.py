"""HENCH 品牌电商 · 网页运营后台（独立门户，端口 6013）。

在一处同时提供三件事，方便「在网页上实时管控小程序」：
  1) 托管运营后台单页（本目录下的 index.html / app.js / styles.css）；
  2) 反向代理 /<service>/... 到统一网关（5000），使后台页面里的相对 API 路径可直接解析；
  3) 实时推送 /api/stream（Server-Sent Events）：轮询订单 / 库存 / 退款等服务，
     把「今日经营、新订单、低库存、退款」实时推送给打开后台的浏览器；
  4) 运行时元数据 /api/meta：下发 config.json 里的服务清单 / 路由前缀 / 端口，
     前端「服务监控」与商品选择器据此工作，新增微服务无需改前端代码。

后台的任意写操作（改商品、发货、开票…）都会落到与小程序相同的后端数据库，
因此小程序侧下次拉取即可看到变更；后台自身通过 SSE 实时刷新看板与订单列表。

运行：
    python app.py                # 默认 http://0.0.0.0:6013
    python app.py --port 6013

注意：不要使用 6000 —— 它属于 Chrome/Edge 的内置「不安全端口」列表（X11），
浏览器会直接拦截并报 ERR_UNSAFE_PORT。
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from flask import Flask, Response, request, jsonify, send_file

# 集中配置：读取 miniapp/config.json（与网关 / 各微服务一致）
import json as _cfg_json
import os as _cfg_os
_CFG_ROOT = _cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.abspath(__file__))))
with open(_cfg_os.path.join(_CFG_ROOT, "miniapp", "config.json"), encoding="utf-8") as _cfg_f:
    CFG = _cfg_json.load(_cfg_f)

ROUTES = CFG["backend"]["routes"]
GATEWAY = f"http://{CFG['backend']['internalHost']}:{CFG['backend']['gatewayPort']}"
ALLOW_ORIGINS = {str(o).rstrip("/") for o in (CFG["backend"].get("corsOrigins") or []) if o}

# 后台单页来源：本服务自身目录
STATIC_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_FILES = ("index.html", "app.js", "styles.css")

app = Flask(__name__)

_HOP_BY_HOP_REQ = ("host", "content-length", "connection", "transfer-encoding", "accept-encoding")
_HOP_BY_HOP_RESP = ("transfer-encoding", "connection", "content-length", "content-encoding")


@app.after_request
def add_cors(resp):
    """后台与接口同源，默认不放行跨域；确需联调时在 config.json 的 corsOrigins 里登记来源。"""
    for h in ("Access-Control-Allow-Origin", "Access-Control-Allow-Headers",
              "Access-Control-Allow-Methods", "Access-Control-Allow-Credentials"):
        if h in resp.headers:
            del resp.headers[h]
    origin = (request.headers.get("Origin") or "").rstrip("/")
    if origin and origin in ALLOW_ORIGINS:
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
        resp.headers["Vary"] = "Origin"
    return resp


def _proxy_to_gateway(target_url: str) -> Response:
    """把请求转发到统一网关（网关再按路径转发到对应微服务），并回传响应。"""
    headers = {k: v for k, v in request.headers.items() if k.lower() not in _HOP_BY_HOP_REQ}
    data = request.get_data() if request.method not in ("GET", "HEAD") else None
    req = urllib.request.Request(target_url, data=data, method=request.method, headers=headers)
    # 大文件（如商品视频）转发需要更长的窗口；普通接口仍保持 10s 快速失败
    timeout = 60 if data and len(data) > 1024 * 1024 else 10
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read()
            status = resp.getcode()
            resp_headers = {k: v for k, v in resp.getheaders() if k.lower() not in _HOP_BY_HOP_RESP}
    except urllib.error.HTTPError as e:
        body = e.read()
        status = e.code
        resp_headers = {k: v for k, v in e.headers.items() if k.lower() not in _HOP_BY_HOP_RESP}
    return Response(body, status=status, headers=resp_headers)


def _gateway_get(path: str, token: str):
    """服务端代后台去网关拉数据（SSE 轮询用，不带浏览器上下文）。"""
    url = GATEWAY + "/" + path
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def _poll(token: str) -> dict:
    """汇总实时经营数据，供 SSE 推送。"""
    out = {"ok": True, "ts": int(time.time())}
    stats = _gateway_get("order/api/orders/admin/stats", token)
    if stats and stats.get("code") == 0:
        out["stats"] = stats.get("data") or {}
    else:
        out["ok"] = False
    summary = _gateway_get("order/api/orders/admin/summary", token)
    if summary and summary.get("code") == 0:
        out["summary"] = summary.get("data") or {}
    orders = _gateway_get("order/api/orders/admin/all?limit=6", token)
    if orders and orders.get("code") == 0:
        out["latestOrders"] = (orders.get("data") or {}).get("list") or []
    lows = _gateway_get("product/api/products/low-stock", token)
    if lows and lows.get("code") == 0:
        d = lows.get("data") or {}
        out["lowStock"] = {"low_stock": d.get("low_stock", 0), "out_of_stock": d.get("out_of_stock", 0)}
    rf = _gateway_get("order/api/orders/admin/refunds?status=pending", token)
    if rf and rf.get("code") == 0:
        out["pendingRefunds"] = len(rf.get("data") or [])
    return out


# 后台展示用的服务中文名（顺序与 config.json routes 一致，新增服务只需改这里）
SERVICE_NAMES = {
    "contact": "聊天 / 账号",
    "profile": "个人资料",
    "cart": "购物车",
    "auth": "鉴权",
    "manager": "权限 / 管理",
    "publish": "发布",
    "order": "订单 / 支付",
    "product": "商品",
    "address": "地址",
    "favorite": "收藏",
    "review": "评价",
    "coupon": "优惠券",
    "membership": "会员",
    "freight": "运费",
    "community": "社区",
    "recommend": "推荐引擎",
    "seckill": "秒杀",
    "groupbuy": "拼团",
    "distribution": "分销",
    "live": "直播",
    "contribution": "贡献星盘",
    "featureflag": "功能开关",
    "notification": "站内通知",
}


@app.route("/api/health")
def health():
    return jsonify({"code": 0, "message": "ok", "data": {
        "service": "webadmin", "gateway": GATEWAY,
        "services": len(ROUTES), "ts": int(time.time()),
    }})


@app.route("/api/meta")
def meta():
    """后台元数据：服务清单 / 路由前缀 / 网关地址，前端不再硬编码服务列表。"""
    services = [
        {"key": key, "name": SERVICE_NAMES.get(key, key), "prefix": prefix}
        for key, prefix in ROUTES.items()
    ]
    return jsonify({"code": 0, "message": "ok", "data": {
        "services": services,
        "ports": CFG["backend"]["ports"],
        "gateway": GATEWAY,
        "version": "2.0",
        "sse": "/api/stream",
    }})


_METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]


@app.route("/", defaults={"p": ""}, methods=_METHODS)
@app.route("/<path:p>", methods=_METHODS)
def catch(p: str = ""):
    name = (p or "").split("?")[0]
    # 已知静态资源：直接返回后台单页文件
    if name in ("", "index.html"):
        return send_file(os.path.join(STATIC_DIR, "index.html"))
    if name in STATIC_FILES:
        return send_file(os.path.join(STATIC_DIR, name))
    # 含 "/" 的路径视为微服务 API：反向代理到网关
    if "/" in name:
        qs = request.query_string.decode("utf-8")
        target = GATEWAY + "/" + name + ("?" + qs if qs else "")
        return _proxy_to_gateway(target)
    return jsonify({"code": 1, "message": "not found"}), 404


# 实时流的短期票据：浏览器 EventSource 只能把凭证放在 URL 里，
# 因此先用 Authorization 头换一张一次性短票据，避免把长期 token 写进访问日志。
_STREAM_TICKETS: dict = {}
_TICKET_TTL = 60  # 秒
_TICKET_LOCK = threading.Lock()


def _issue_ticket(token: str) -> str:
    ticket = secrets.token_urlsafe(24)
    now = time.time()
    with _TICKET_LOCK:
        for k, v in list(_STREAM_TICKETS.items()):
            if v[1] <= now:
                _STREAM_TICKETS.pop(k, None)
        _STREAM_TICKETS[ticket] = (token, now + _TICKET_TTL)
    return ticket


def _consume_ticket(ticket: str) -> str:
    """票据只能使用一次，过期立即失效。"""
    ticket = (ticket or "").strip()
    if not ticket:
        return ""
    now = time.time()
    with _TICKET_LOCK:
        item = _STREAM_TICKETS.pop(ticket, None)
    if item is None:
        return ""
    token, exp = item
    return token if exp > now else ""


@app.route("/api/stream-ticket", methods=["POST", "OPTIONS"])
def stream_ticket():
    """用 Authorization 头换一次性 SSE 票据（token 不再出现在 URL / 日志中）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not token:
        return jsonify({"code": 401, "message": "请先登录"}), 401
    me = _gateway_get("contact/api/auth/me", token)
    if not me or me.get("code") != 0:
        return jsonify({"code": 401, "message": "登录已失效"}), 401
    return jsonify({"code": 0, "message": "ok", "data": {
        "ticket": _issue_ticket(token), "expiresIn": _TICKET_TTL}})


@app.route("/api/stream")
def stream():
    token = _consume_ticket(request.args.get("ticket", ""))
    if not token:
        return jsonify({"code": 401, "message": "无效或已过期的实时流票据"}), 401
    last_order_id = None
    last_low = None
    last_refund = None

    def gen():
        nonlocal last_order_id, last_low, last_refund
        while True:
            try:
                data = _poll(token)
            except Exception:
                data = {"ok": False, "ts": int(time.time())}
            # 检测新订单
            latest = (data.get("latestOrders") or [{}])
            top_id = latest[0].get("id") if latest else None
            if top_id is not None and last_order_id is not None and top_id != last_order_id:
                data["newOrder"] = True
            if top_id is not None:
                last_order_id = top_id
            # 检测库存 / 退款变化
            low = data.get("lowStock")
            if low is not None:
                key = (low.get("low_stock"), low.get("out_of_stock"))
                if last_low is not None and key != last_low:
                    data["stockChanged"] = True
                last_low = key
            pr = data.get("pendingRefunds")
            if pr is not None:
                if last_refund is not None and pr != last_refund:
                    data["refundChanged"] = True
                last_refund = pr
            try:
                yield "event: update\ndata: " + json.dumps(data, ensure_ascii=False) + "\n\n"
            except Exception:
                return  # 客户端断开
            time.sleep(4)

    return Response(gen(), mimetype="text/event-stream",
                   headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no",
                            "Connection": "keep-alive"})


def _lan_ips() -> list:
    """本机局域网 IPv4（跳过回环 / 169.254 链路本地），用于打印内网访问地址。"""
    ips = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith(("127.", "169.254.")) and ip not in ips:
                ips.append(ip)
    except OSError:
        pass
    if not ips:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("8.8.8.8", 80))  # 不实际发包，仅取出口网卡地址
            ips.append(s.getsockname()[0])
        except OSError:
            pass
        finally:
            s.close()
    return ips


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="HENCH 网页运营后台（实时）")
    parser.add_argument("--host", default=CFG["backend"]["bindHost"])
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"].get("webadmin", 6013))
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()
    print(f"HENCH 网页运营后台（实时）已启动：http://{args.host}:{args.port}/")
    if args.host in ("0.0.0.0", "::", ""):
        for ip in _lan_ips():
            print(f"内网访问（同一 WiFi / 局域网设备）：http://{ip}:{args.port}/")
        print("提示：若内网设备打不开，请在 Windows 防火墙放行该端口的入站 TCP。")
    else:
        print(f"仅绑定 {args.host}：内网其他设备无法访问，如需开放请用 --host 0.0.0.0")
    print(f"统一网关：{GATEWAY}  后台单页目录：{STATIC_DIR}")
    app.run(host=args.host, port=args.port, threaded=True)
