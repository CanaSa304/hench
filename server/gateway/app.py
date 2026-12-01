"""统一网关：监听 gatewayPort（默认 5000），按 routes 中定义的页面路径前缀把请求
反向代理到各微服务。

   /contact  -> contact:5001
   /profile  -> profile:5002
   /cart     -> shopping cart:5003
   /auth     -> authentication:5004
   /manager  -> manager:5005
   /publish  -> publish:5006
   /order    -> order:5007

这样前端 / 小程序只需连一个地址（http://<host>:5000），按路径区分各功能页，
无需为每个服务记端口。各微服务仍独立运行在各自端口（见 config.json 的 ports），
网关只做 HTTP 反向代理（无新增依赖，使用标准库 urllib）。

另提供远程 UUID 查询短入口 /uuid -> contact 服务 /api/uuid：
用户设备在 PowerShell 里访问 http://<host>:5000/uuid 即可查询自己的账号 UUID，
无需知道内部服务名与端口（详见 server/get_uuid.ps1）。

运行：
    python app.py                # 默认 http://0.0.0.0:5000
    python app.py --port 6000
"""
from __future__ import annotations

import argparse
import urllib.error
import urllib.parse
import urllib.request

from flask import Flask, request, Response, jsonify
from flask_sock import Sock
from simple_websocket import Client

# 集中配置：读取 miniapp/config.json（前后端共享，IP / 端口 / 路由改这里即可）
import json as _cfg_json
import os as _cfg_os
_CFG_ROOT = _cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.abspath(__file__))))
with open(_cfg_os.path.join(_CFG_ROOT, "miniapp", "config.json"), encoding="utf-8") as _cfg_f:
    CFG = _cfg_json.load(_cfg_f)

ROUTES = CFG["backend"]["routes"]          # {服务: 页面路径前缀, 如 "contact": "/contact"}
PORTS = CFG["backend"]["ports"]              # {服务: 内部端口, 如 "contact": 5001}
INTERNAL = CFG["backend"]["internalHost"]   # 网关转发到的内部地址
# 允许跨域访问的前端源（默认空 = 只允许同源 / 小程序，不发送任何 CORS 放行头）
ALLOW_ORIGINS = {str(o).rstrip("/") for o in (CFG["backend"].get("corsOrigins") or []) if o}

app = Flask(__name__)
sock = Sock(app)

# 请求中需要丢弃的逐跳（hop-by-hop）头，避免 urllib 重复处理
_HOP_BY_HOP_REQ = ("host", "content-length", "connection", "transfer-encoding", "accept-encoding")
_HOP_BY_HOP_RESP = ("transfer-encoding", "connection", "content-length", "content-encoding")


def _proxy(target_url: str) -> Response:
    headers = {
        k: v for k, v in request.headers.items()
        if k.lower() not in _HOP_BY_HOP_REQ
    }
    # 透传真实客户端 IP（登录日志需要）：只使用本层 TCP 连接看到的来源 IP，
    # 丢弃客户端自带的 X-Forwarded-For / X-Real-IP，避免日志与风控被伪造。
    client_ip = (request.remote_addr or "").strip()
    for k in list(headers.keys()):
        if k.lower() in ("x-forwarded-for", "x-real-ip", "forwarded"):
            headers.pop(k)
    if client_ip:
        headers["X-Forwarded-For"] = client_ip
    data = request.get_data() if request.method not in ("GET", "HEAD") else None
    req = urllib.request.Request(
        target_url, data=data, method=request.method, headers=headers
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            body = resp.read()
            status = resp.getcode()
            resp_headers = {
                k: v for k, v in resp.getheaders()
                if k.lower() not in _HOP_BY_HOP_RESP
            }
    except urllib.error.HTTPError as e:
        body = e.read()
        status = e.code
        resp_headers = {
            k: v for k, v in e.headers.items()
            if k.lower() not in _HOP_BY_HOP_RESP
        }
    return Response(body, status=status, headers=resp_headers)


@app.after_request
def _cors(resp):
    """只对白名单来源放行跨域，其余一律去掉后端带出的通配 CORS 头。"""
    for h in ("Access-Control-Allow-Origin", "Access-Control-Allow-Headers",
              "Access-Control-Allow-Methods", "Access-Control-Allow-Credentials",
              "Access-Control-Max-Age"):
        if h in resp.headers:
            del resp.headers[h]
    origin = (request.headers.get("Origin") or "").rstrip("/")
    if origin and origin in ALLOW_ORIGINS:
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
        resp.headers["Access-Control-Max-Age"] = "600"
        resp.headers["Vary"] = "Origin"
    return resp


@app.route("/uuid", methods=["GET", "POST", "OPTIONS"])
def uuid_shortcut():
    """远程 UUID 查询短入口：/uuid -> contact 服务 /api/uuid。

    用户设备只需记住一个地址（http://<host>:5000/uuid），无需知道内部服务名与端口；
    query（token / format）与请求体原样透传，实际鉴权由 contact 服务完成。
    """
    target = f"http://{INTERNAL}:{PORTS['contact']}/api/uuid"
    qs = urllib.parse.quote(
        request.query_string.decode("utf-8", "replace"), safe="=&?%+/:,&"
    )
    if qs:
        target += "?" + qs
    return _proxy(target)


@app.route("/__tcb_probe__", methods=["GET", "HEAD"])
def tcb_probe():
    """微信云托管健康检查探针。"""
    return "ok", 200


@app.route("/", defaults={"p": ""}, methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH", "HEAD"])
@app.route("/<path:p>", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH", "HEAD"])
def route(p: str) -> Response:
    if not p:
        return jsonify({"code": 0, "message": "api gateway ok"}), 200
    svc, _, rest = p.partition("/")
    if svc not in ROUTES:
        return jsonify({"code": 1, "message": f"unknown service: {svc}"}), 404
    # WSGI 已把 path / query 解码过，转发前需重新编码，
    # 否则中文、空格、非 UTF-8 字节会导致 500 或参数丢失
    rest_quoted = "/".join(urllib.parse.quote(seg, safe="") for seg in rest.split("/"))
    target = f"http://{INTERNAL}:{PORTS[svc]}/{rest_quoted}"
    qs = urllib.parse.quote(
        request.query_string.decode("utf-8", "replace"), safe="=&?%+/:,&"
    )
    if qs:
        target += "?" + qs
    return _proxy(target)


@sock.route('/<path:p>')
def ws_proxy(ws, p: str):
    """WebSocket 反向代理：把 /<service>/... 的 WS 连接隧道转发到对应后端微服务。"""
    svc, _, rest = p.partition('/')
    if svc not in ROUTES:
        return
    qs = request.query_string.decode('utf-8')
    target = f"ws://{INTERNAL}:{PORTS[svc]}/{rest}"
    if qs:
        target += '?' + qs
    try:
        backend = Client(target)
    except Exception:
        return

    def pump(src, dst):
        try:
            while True:
                m = src.receive()
                if m is None:
                    break
                dst.send(m)
        except Exception:
            pass
        finally:
            try:
                dst.close()
            except Exception:
                pass

    import threading
    threading.Thread(target=pump, args=(backend, ws), daemon=True).start()
    pump(ws, backend)
    try:
        backend.close()
    except Exception:
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default=CFG["backend"]["bindHost"])
    parser.add_argument("--port", type=int, default=CFG["backend"]["gatewayPort"])
    args = parser.parse_args()
    app.run(host=args.host, port=args.port, threaded=True)
