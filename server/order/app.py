"""订单 / 支付服务：对外提供订单创建、查询、支付、取消、发货、确认收货、物流、退款接口。

数据落在 server/order/order.db。下单时联动：
- 商品服务（server/product）扣减库存；
- 优惠券服务（server/coupon）校验并计算优惠。

运行：
    python app.py                # 默认 http://127.0.0.1:5007
    python app.py --port 6007

接口：
    GET    /api/health                      健康检查（含微信支付配置状态）
    GET    /api/pay/config                  支付配置详情（脱敏，排查用）
    POST   /api/orders                      创建订单（需登录，支持 coupon_code）
    GET    /api/orders?status=              当前用户订单列表（可按状态过滤）
    GET    /api/orders/<id>                 订单详情
    PUT    /api/orders/<id>/cancel          取消订单（仅 pending / paid）
    POST   /api/orders/<id>/pay             模拟 / 真实支付，pending -> paid
    PUT    /api/orders/<id>/ship            商家发货（管理端），paid -> shipped
    POST   /api/orders/<id>/confirm         确认收货，shipped -> completed
    GET    /api/orders/<id>/logistics       物流轨迹
    POST   /api/orders/<id>/refund          申请退款（paid / shipped）
    GET    /api/orders/<id>/refund          退款状态
    PUT    /api/orders/refund/<no>          商家处理退款（approve / reject，管理端）
    POST   /api/orders/wxnotify             微信支付回调（验签置 paid）
    发票：
    POST   /api/orders/<id>/invoice          申请发票（需登录，订单需已支付）
    GET    /api/orders/<id>/invoice          查询订单发票
    GET    /api/invoices/mine                我的发票列表
    GET    /api/invoices/admin/all           全部发票申请（管理端）
    PUT    /api/invoices/<no>/issue          开具发票（管理端）
    管理端（运营后台）：
    GET    /api/orders/admin/all             全部订单（状态 / 订单号 / 用户 / 日期区间 + 分页）
    GET    /api/orders/admin/stats           累计经营指标
    GET    /api/orders/admin/summary         今日 / 昨日对比 + 待发货 / 退款 / 发票待办
    GET    /api/orders/admin/trend           近 N 天趋势
    GET    /api/orders/admin/top-products    商品销量排行
    GET    /api/orders/admin/refunds         退款单（状态 / 关键字过滤）
    GET    /api/orders/admin/<id>            订单完整详情（含物流 / 退款 / 发票）
    PUT    /api/orders/admin/<id>/cancel     管理员取消订单
    POST   /api/orders/admin/<id>/logistics  追加物流轨迹

鉴权：订单归属当前登录用户，token 经 contact 服务（默认 5001）/api/auth/me 校验。
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import sqlite3
import time
import urllib.parse
import urllib.request

from flask import Flask, jsonify, request

import db
import wxpay

CONTACT_DB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "contact", "chat.db")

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

CONTACT_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["contact"])
PRODUCT_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["product"])
COUPON_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["coupon"])
MEMBERSHIP_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["membership"])
FREIGHT_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["freight"])

# 服务间内部调用密钥（与 product 服务共享同一个文件；环境变量 INTERNAL_KEY 优先）
_INTERNAL_KEY_PATH = os.path.normpath(os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".internal_key"))


def _internal_key() -> str:
    key = os.environ.get("INTERNAL_KEY", "").strip()
    if key:
        return key
    for _ in range(20):
        try:
            with open(_INTERNAL_KEY_PATH, "r", encoding="utf-8") as f:
                key = f.read().strip()
            if key:
                return key
        except FileNotFoundError:
            pass
        try:
            fd = os.open(_INTERNAL_KEY_PATH, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            try:
                os.write(fd, secrets.token_hex(32).encode("utf-8"))
            finally:
                os.close(fd)
        except FileExistsError:
            pass
        except OSError:
            break
        time.sleep(0.05)
    return os.environ.get("INTERNAL_KEY", "") or secrets.token_hex(32)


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


@app.route("/api/health")
def health():
    return ok({
        "db": db.DB_PATH,
        "service": "order",
        "wxpay": wxpay.is_configured(),
        "wxpayStatus": wxpay.status(),
    })


@app.route("/api/pay/config")
def pay_config():
    """支付通道配置状态（脱敏）：用于前端 / 运营后台排查「为什么付不了款」。"""
    info = wxpay.status()
    info["mockEnabled"] = ALLOW_MOCK_PAY
    info["payable"] = bool(info["configured"] and info["notifyUrl"]) or ALLOW_MOCK_PAY
    return ok(info)


def _current_username() -> str | None:
    """经 contact 服务校验 Bearer token，返回当前登录用户名。"""
    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    else:
        token = request.args.get("token", "")
    if not token:
        return None
    # CONTACT_BASE 不含协议头，这里必须补 http://，否则 urllib 抛 unknown url type 被吞成 None
    url = "http://" + CONTACT_BASE + "/api/auth/me?token=" + urllib.parse.quote(token)
    try:
        req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
        with urllib.request.urlopen(req, timeout=5) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None
    if body.get("code") == 0 and body.get("data"):
        return body["data"].get("username")
    return None


def get_openid_by_username(username: str) -> str | None:
    if not username or not os.path.exists(CONTACT_DB):
        return None
    try:
        conn = sqlite3.connect(CONTACT_DB, timeout=5)
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT openid FROM users WHERE username = ?", (username,)).fetchone()
        conn.close()
        return row["openid"] if row and row["openid"] else None
    except Exception:
        return None


def get_token_by_username(username: str) -> str:
    """按用户名取共享用户库中仍然有效的 token。

    微信支付回调没有用户请求头，发积分时又必须带 Bearer，故在此按订单归属
    换取有效登录态（订单数据本身不含 token 字段）。
    """
    if not username or not os.path.exists(CONTACT_DB):
        return ""
    try:
        conn = sqlite3.connect(CONTACT_DB, timeout=5)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT token FROM users WHERE username = ? AND token <> '' "
                "AND (token_expires_at = '' OR token_expires_at > datetime('now','localtime'))",
                (username,),
            ).fetchone()
        finally:
            conn.close()
        return row["token"] if row else ""
    except Exception:
        return ""


def _xml_return(code: str, msg: str):
    return (
        "<xml><return_code><![CDATA[%s]]></return_code>"
        "<return_msg><![CDATA[%s]]></return_msg></xml>" % (code, msg)
    ), 200, {"Content-Type": "text/xml"}


def _call_service(base: str, path: str, method: str = "POST", data: dict | None = None,
                  token: str = "", extra_headers: dict | None = None) -> dict | None:
    """内部服务调用（product / coupon），失败返回 None。"""
    url = f"http://{base}{path}"
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if extra_headers:
        headers.update(extra_headers)
    body = json.dumps(data or {}).encode("utf-8") if data is not None else None
    try:
        req = urllib.request.Request(url, data=body, method=method, headers=headers)
        with urllib.request.urlopen(req, timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


def _restock_order_items(order: dict, token: str) -> None:
    """取消 / 退款 / 下单补偿：把已扣减的商品库存加回（内部接口，失败不阻断主流程）。"""
    items = [
        {"pid": it.get("pid"), "variant_name": it.get("variant"), "count": it.get("count", 1)}
        for it in (order.get("items") or []) if it.get("pid")
    ]
    if not items:
        return
    _call_service(PRODUCT_BASE, "/api/products/increment", "POST", {"items": items},
                  token, extra_headers={"X-Internal-Key": _internal_key()})


def _freight_calc(body: dict, items: list[dict], amount: float, address: str) -> dict:
    """全店包邮：运费恒为 0，不再向运费服务试算。"""
    return {"freight": 0.0, "free_shipping": True, "error": False, "reason": "全店包邮",
            "template_name": "", "threshold": 0.0, "gap": 0.0, "surcharge": 0.0,
            "base": 0.0, "region": "", "groups": []}


def _membership_me(token: str) -> dict | None:
    """查询当前会员信息（含等级折扣、积分、兑换规则），失败返回 None。"""
    res = _call_service(MEMBERSHIP_BASE, "/api/membership/me", "GET", token=token)
    if res and res.get("code") == 0:
        return res.get("data")
    return None


def _membership_redeem(token: str, points: int, order_no: str) -> int:
    """抵扣积分，返回实际抵扣的积分；失败返回 0。"""
    res = _call_service(MEMBERSHIP_BASE, "/api/membership/points/redeem", "POST",
                        {"points": points, "order_no": order_no}, token)
    if res and res.get("code") == 0:
        return int((res.get("data") or {}).get("used", 0) or 0)
    return 0


def _membership_award(token: str, order_no: str, amount: float) -> None:
    """支付成功后发放成长值 + 积分（按会员服务幂等处理）。"""
    _call_service(MEMBERSHIP_BASE, "/api/membership/earn", "POST",
                  {"order_no": order_no, "amount": round(float(amount or 0), 2)}, token)


def _membership_revoke(token: str, order_no: str, username: str) -> None:
    """退款 / 取消已支付订单后，回退该订单发放的成长值与积分（按订单号幂等）。"""
    if not order_no or not username:
        return
    res = _call_service(MEMBERSHIP_BASE, "/api/membership/revoke", "POST",
                        {"order_no": order_no, "username": username}, token,
                        extra_headers={"X-Internal-Key": _internal_key()})
    if not (isinstance(res, dict) and res.get("code") == 0):
        app.logger.warning("会员发放回退失败：order_no=%s username=%s", order_no, username)


def _membership_restore_points(token: str, order_no: str, username: str) -> None:
    """订单取消 / 退款 / 下单失败时，退回该订单已抵扣的积分（按订单号幂等）。"""
    if not order_no or not username:
        return
    res = _call_service(MEMBERSHIP_BASE, "/api/membership/points/restore", "POST",
                        {"order_no": order_no, "username": username}, token,
                        extra_headers={"X-Internal-Key": _internal_key()})
    if not (isinstance(res, dict) and res.get("code") == 0):
        app.logger.warning("积分抵扣退回失败：order_no=%s username=%s", order_no, username)


def _coupon_restore(token: str, code: str, order_no: str, username: str) -> None:
    """订单取消 / 退款时，把已核销的优惠券退回为未使用（按订单号幂等）。"""
    if not code or not order_no or not username:
        return
    res = _call_service(COUPON_BASE, "/api/coupons/" + urllib.parse.quote(code) + "/restore",
                        "POST", {"order_no": order_no, "username": username}, token,
                        extra_headers={"X-Internal-Key": _internal_key()})
    if not (isinstance(res, dict) and res.get("code") == 0):
        app.logger.warning("优惠券退回失败：order_no=%s code=%s", order_no, code)


def _compensate_order(token: str, order: dict, revoke_awards: bool = False) -> None:
    """取消 / 退款 / 下单失败时统一回滚：库存、发放奖励、积分抵扣、优惠券。"""
    if not order:
        return
    order_no = order.get("order_no") or ""
    username = order.get("username") or ""
    _restock_order_items(order, token)
    if revoke_awards:
        _membership_revoke(token, order_no, username)
    _membership_restore_points(token, order_no, username)
    if order.get("coupon_code"):
        _coupon_restore(token, order["coupon_code"], order_no, username)


# ----------------------------- 订单 -----------------------------

MAX_ITEM_COUNT = 999   # 单 SKU 单次下单上限，避免异常大数
ALLOW_MOCK_PAY = os.environ.get("ALLOW_MOCK_PAY", "").strip().lower() in ("1", "true", "yes")


def _authoritative_items(items: list) -> list[dict]:
    """按商品服务里的真实数据重算下单明细。

    价格 / 名称 / 规格 / 变体一律以服务端为准，客户端传入的同名字段全部忽略，
    杜绝「改请求体里的 price 就能低价下单」的价格篡改。
    """
    result: list[dict] = []
    for it in items:
        if not isinstance(it, dict):
            raise ValueError("商品明细格式不正确")
        pid = str(it.get("pid") or "").strip()
        if not pid:
            raise ValueError("商品明细缺少商品编号")
        try:
            count = int(it.get("count", 1) or 1)
        except (TypeError, ValueError):
            count = 1
        if count < 1:
            count = 1
        if count > MAX_ITEM_COUNT:
            raise ValueError("单个商品购买数量超出上限")

        res = _call_service(PRODUCT_BASE, "/api/products/" + urllib.parse.quote(pid), "GET")
        data = res.get("data") if isinstance(res, dict) else None
        if not isinstance(data, dict):
            raise ValueError("商品不存在或已下架：" + pid)

        want = str(it.get("variant") or it.get("spec") or "").strip()
        variants = [v for v in (data.get("variants") or []) if isinstance(v, dict)]
        chosen = None
        # 商品后台录入了 SKU 才按名称校验规格；未录入 SKU 时，前端的兜底规格
        # 只是随订单记录的说明文本，不应因此拒绝下单。
        if want and variants:
            for v in variants:
                if str(v.get("name") or "").strip() == want:
                    chosen = v
                    break
            if chosen is None:
                raise ValueError("商品规格不存在：" + pid + " / " + want)
        elif len(variants) == 1:
            chosen = variants[0]

        raw_price = chosen.get("price") if chosen else data.get("price")
        try:
            price = round(float(raw_price or 0), 2)
        except (TypeError, ValueError):
            price = 0.0
        if price < 0:
            price = 0.0

        result.append({
            "pid": pid,
            "name": (data.get("name") or "").strip() or pid,
            "emoji": (data.get("emoji") or "").strip(),
            "spec": str((chosen or {}).get("spec") or (chosen or {}).get("name") or (data.get("spec") or want or "")).strip(),
            "variant": str((chosen or {}).get("name") or want or "").strip(),
            "price": price,
            "count": count,
        })
    return result


@app.route("/api/orders", methods=["POST", "OPTIONS"])
def create_order():
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    raw_items = body.get("items") or []
    if not raw_items:
        return fail("订单商品不能为空", status=400)
    try:
        items = _authoritative_items(raw_items)
    except ValueError as e:
        return fail(str(e), status=400)
    if not items:
        return fail("订单商品不能为空", status=400)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    # 订单号在落库前生成，供积分抵扣 / 券核销 / 失败补偿关联同一笔订单
    planned_order_no = db.gen_order_no()

    # 1) 优惠券校验与优惠计算
    coupon_code = (body.get("coupon_code") or "").strip()
    discount = 0.0
    total_est = round(sum(it["price"] * it["count"] for it in items), 2)
    if coupon_code:
        res = _call_service(COUPON_BASE, "/api/coupons/validate", "POST",
                            {"code": coupon_code, "amount": total_est}, token)
        if res and res.get("code") == 0 and res.get("data", {}).get("valid"):
            discount = float(res["data"]["discount"])
        else:
            return fail("优惠券不可用：" + (res.get("data", {}).get("reason", "") if res else "服务不可用"), status=400)

    # 1.2) 运费试算（服务端按收货地区 + 件数 / 重量计算，不信任客户端传值）
    address_text = (body.get("address") or "").strip()
    freight_info = _freight_calc(body, items, total_est, address_text)
    if freight_info.get("error"):
        return fail("运费服务暂不可用，请稍后重试", status=503)
    try:
        freight_fee = round(float(freight_info.get("freight", 0) or 0), 2)
    except (TypeError, ValueError):
        freight_fee = 0.0

    # 1.5) 会员折扣 / 积分抵扣（仅做只读计算，副作用推迟到库存扣减成功之后）
    member_discount = 0.0
    points_used = 0
    points_value = 0.0
    use_member_discount = bool(body.get("use_member_discount"))
    try:
        use_points = max(0, int(body.get("use_points") or 0))
    except (TypeError, ValueError):
        use_points = 0
    mem = _membership_me(token)  # 会员服务不可用时为 None，自动跳过
    remaining = total_est - discount
    if remaining > 0 and mem:
        tier = mem.get("tier") or {}
        rate = float(tier.get("discount_rate", 1.0) or 1.0)
        if use_member_discount and rate < 1:
            member_discount = round(remaining * (1 - rate), 2)
            remaining -= member_discount

    # 2) 库存扣减（仅对带 pid 的商品）
    stock_items = [{"pid": it.get("pid"), "variant_name": it.get("variant"), "count": it.get("count", 1)}
                   for it in items if it.get("pid")]
    if stock_items:
        dec = _call_service(PRODUCT_BASE, "/api/products/decrement", "POST", {"items": stock_items},
                            token, extra_headers={"X-Internal-Key": _internal_key()})
        if dec is None or dec.get("code") != 0:
            reason = dec.get("message", "商品服务不可用") if dec else "商品服务不可用"
            return fail("下单失败：" + reason, status=409)

    # 2.5) 库存已锁定，再执行积分抵扣（副作用）：从 remaining 中扣除积分价值
    if remaining > 0 and mem and use_points > 0:
        cash_rate = int(mem.get("pointsCashRate") or 100)
        max_ratio = float(mem.get("maxRedeemRatio") or 0)
        available = int(mem.get("points") or 0)
        max_by_ratio = int(remaining * max_ratio * cash_rate)
        allow = min(use_points, available, max_by_ratio)
        if allow > 0:
            used = _membership_redeem(token, allow, planned_order_no)
            if used > 0:
                points_used = used
                points_value = round(used / cash_rate, 2)
                remaining -= points_value

    # 3) 落库（金额服务端重算，优惠已校验；运费按服务端试算结果落库）
    try:
        freight_detail = json.dumps(freight_info, ensure_ascii=False)
    except (TypeError, ValueError):
        freight_detail = ""
    try:
        order = db.create_order(
            username, items,
            address=address_text,
            remark=(body.get("remark") or "").strip(),
            coupon_code=coupon_code,
            discount=discount,
            member_discount=member_discount,
            points_used=points_used,
            points_value=points_value,
            freight_fee=freight_fee,
            freight_detail=freight_detail,
            order_no=planned_order_no,
        )
    except Exception:
        _compensate_order(token, {"order_no": planned_order_no, "username": username,
                                  "items": items, "coupon_code": ""}, False)
        app.logger.exception("订单落库失败：order_no=%s", planned_order_no)
        return fail("下单失败，请稍后重试", status=500)
    if order is None:
        _compensate_order(token, {"order_no": planned_order_no, "username": username,
                                  "items": items, "coupon_code": ""}, False)
        return fail("订单商品不能为空", status=400)

    # 4) 核销优惠券：并发下再校验一次，失败则回滚订单
    if coupon_code:
        used = _call_service(
            COUPON_BASE,
            "/api/coupons/" + urllib.parse.quote(coupon_code) + "/use",
            "POST", {"order_no": order["order_no"]}, token,
        )
        if not (isinstance(used, dict) and used.get("code") == 0):
            cancelled = db.cancel_order(order["id"], username)
            # 回滚库存、已抵扣积分，以及可能已被并发核销的优惠券
            _compensate_order(token, cancelled or order, False)
            return fail("优惠券已被使用或已失效，请重新选择", status=409)

    order["freight_info"] = freight_info
    return ok(order, message="下单成功")


@app.route("/api/orders/preview", methods=["POST", "OPTIONS"])
def preview_order():
    """结算预览（不落库、不扣库存）：汇总优惠券 / 会员折扣 / 积分抵扣 / 运费。

    请求：{ items, province?, city?, address?, coupon_code?, use_member_discount?, use_points? }
    返回：{ total, discount, member_discount, points_used, points_value, freight, freight_info, payable }
    """
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    raw_items = body.get("items") or []
    if not raw_items:
        return fail("订单商品不能为空", status=400)
    try:
        items = _authoritative_items(raw_items)
    except ValueError as e:
        return fail(str(e), status=400)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()

    total = round(sum(it["price"] * it["count"] for it in items), 2)

    discount = 0.0
    coupon_code = (body.get("coupon_code") or "").strip()
    if coupon_code:
        res = _call_service(COUPON_BASE, "/api/coupons/validate", "POST",
                            {"code": coupon_code, "amount": total}, token)
        if res and res.get("code") == 0 and res.get("data", {}).get("valid"):
            discount = float(res["data"]["discount"])
        else:
            discount = 0.0

    member_discount = 0.0
    points_used = 0
    points_value = 0.0
    mem = _membership_me(token)
    remaining = total - discount
    if remaining > 0 and mem:
        tier = mem.get("tier") or {}
        rate = float(tier.get("discount_rate", 1.0) or 1.0)
        if body.get("use_member_discount") and rate < 1:
            member_discount = round(remaining * (1 - rate), 2)
            remaining -= member_discount
        try:
            wanted_points = max(0, int(body.get("use_points") or 0))
        except (TypeError, ValueError):
            wanted_points = 0
        if wanted_points > 0:
            cash_rate = int(mem.get("pointsCashRate") or 100)
            max_ratio = float(mem.get("maxRedeemRatio") or 0)
            available = int(mem.get("points") or 0)
            allow = min(wanted_points, available, int(remaining * max_ratio * cash_rate))
            if allow > 0:
                points_used = allow
                points_value = round(allow / cash_rate, 2)
                remaining -= points_value

    address_text = (body.get("address") or "").strip()
    freight_info = _freight_calc(body, items, total, address_text)
    if freight_info.get("error"):
        return fail("运费服务暂不可用，请稍后重试", status=503)
    freight = round(float(freight_info.get("freight", 0) or 0), 2)

    payable = round(total + freight - discount - member_discount - points_value, 2)
    if payable < 0:
        payable = 0.0
    return ok({
        "total": total,
        "discount": round(discount, 2),
        "member_discount": member_discount,
        "points_used": points_used,
        "points_value": points_value,
        "freight": freight,
        "freight_info": freight_info,
        "payable": payable,
    })


@app.route("/api/orders")
def list_orders():
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    status = request.args.get("status", "")
    try:
        page = max(1, int(request.args.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        limit = min(100, max(1, int(request.args.get("limit", 10))))
    except (TypeError, ValueError):
        limit = 10
    return ok(db.get_orders(username, status or None, page, limit))


@app.route("/api/orders/<int:order_id>")
def order_detail(order_id: int):
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    order = db.get_order(order_id, username)
    if order is None:
        return fail("订单不存在", status=404)
    return ok(order)


@app.route("/api/orders/admin/all", methods=["GET", "OPTIONS"])
def admin_list_orders():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    status = request.args.get("status", "").strip()
    keyword = request.args.get("keyword", "").strip()
    start = request.args.get("start", "").strip()
    end = request.args.get("end", "").strip()
    try:
        page = int(request.args.get("page", 1))
    except ValueError:
        page = 1
    try:
        limit = int(request.args.get("limit", 50))
    except ValueError:
        limit = 50
    return ok(db.list_all_orders(status or None, page, limit, keyword or None,
                                 start or None, end or None))


@app.route("/api/orders/admin/stats", methods=["GET", "OPTIONS"])
def admin_stats():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.get_stats())


@app.route("/api/orders/admin/summary", methods=["GET", "OPTIONS"])
def admin_summary():
    """管理员：今日 / 昨日经营对比 + 待办计数（概览与实时推送共用）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.get_admin_summary())


@app.route("/api/orders/admin/<int:order_id>", methods=["GET", "OPTIONS"])
def admin_order_detail(order_id: int):
    """管理员：订单完整详情（物流轨迹 / 退款 / 发票一并在内），可查看任意用户订单。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    order = db.get_admin_order_detail(order_id)
    if order is None:
        return fail("订单不存在", code=404, status=404)
    return ok(order)


@app.route("/api/orders/admin/<int:order_id>/cancel", methods=["PUT", "OPTIONS"])
def admin_cancel(order_id: int):
    """管理员：取消待支付 / 待发货订单。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    before = db.get_order(order_id)
    order = db.admin_cancel_order(order_id)
    if order is None:
        return fail("订单不存在", code=404, status=404)
    if order["status"] != "cancelled":
        return fail("当前状态不可取消", code=409, status=409)
    _compensate_order(token, order, bool(before and before["status"] == "paid"))
    return ok(order, message="已取消订单")


@app.route("/api/orders/admin/<int:order_id>/logistics", methods=["POST", "OPTIONS"])
def admin_add_logistics(order_id: int):
    """管理员：为订单追加一条物流轨迹（补录 / 手工更新物流节点）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    if db.get_order(order_id) is None:
        return fail("订单不存在", code=404, status=404)
    body = request.get_json(silent=True) or {}
    event = (body.get("event") or "").strip()
    if not event:
        return fail("请填写物流节点说明", status=400)
    db.add_logistics(order_id, event, (body.get("location") or "").strip())
    return ok({"order_id": order_id, "logistics": db.get_logistics(order_id)}, message="已追加物流轨迹")


@app.route("/api/orders/admin/trend", methods=["GET", "OPTIONS"])
def admin_trend():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    days = request.args.get("days", 7)
    return ok(db.get_sales_trend(days))


@app.route("/api/orders/admin/top-products", methods=["GET", "OPTIONS"])
def admin_top_products():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    limit = request.args.get("limit", 5)
    return ok(db.get_top_products(limit))


@app.route("/api/orders/admin/refunds", methods=["GET", "OPTIONS"])
def admin_list_refunds():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    status = request.args.get("status", "").strip()
    keyword = request.args.get("keyword", "").strip()
    return ok(db.list_all_refunds(status or None, keyword or None))


@app.route("/api/orders/<int:order_id>/cancel", methods=["PUT", "OPTIONS"])
def cancel_order(order_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    before = db.get_order(order_id, username)
    if before is None:
        return fail("订单不存在", status=404)
    if before["status"] not in ("pending", "paid"):
        return fail("当前状态不可取消", status=409)
    order = db.cancel_order(order_id, username)
    if order is None or order["status"] != "cancelled":
        return fail("当前状态不可取消", status=409)
    # 仅在实际发生状态变更时回补库存，重复取消不会重复加库存
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    _compensate_order(token, order, before["status"] == "paid")
    return ok(order, message="已取消")


@app.route("/api/orders/<int:order_id>/pay", methods=["POST", "OPTIONS"])
def pay_order(order_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    order = db.get_order(order_id, username)
    if order is None:
        return fail("订单不存在", status=404)
    if order["status"] != "pending":
        return fail("当前状态不可支付", status=409)

    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()

    if not wxpay.is_configured() or not wxpay.notify_url():
        # 未配置微信支付时默认拒绝支付，避免「不付钱也能把订单置为已支付」。
        # 仅在显式开启 ALLOW_MOCK_PAY=1（本地联调）时才允许模拟支付成功。
        if not ALLOW_MOCK_PAY:
            detail = wxpay.status()
            reason = "、".join(detail["missing"]) or "支付回调地址 WX_NOTIFY_BASE 未配置"
            return fail("支付通道未配置（缺少：" + reason + "），暂不可支付。"
                        "请在 server/wxpay.env 填写后重启订单服务，联调可设 ALLOW_MOCK_PAY=1",
                        code=503, status=503)
        paid = db.pay_order(order_id, username)
        if not paid or paid.get("status") != "paid":
            return fail("当前状态不可支付", status=409)
        # 模拟支付：即时发放成长值 + 积分
        _membership_award(token, paid["order_no"], paid["paid_amount"])
        return ok({"mock": True, "order": paid}, message="支付成功（模拟）")

    openid = get_openid_by_username(username)
    if not openid:
        return fail("该账号未绑定微信，无法发起支付", status=400)
    if openid.startswith("dev_openid_"):
        return fail("当前账号的 openid 是本地模拟值，微信支付会拒绝。"
                    "请在 server/wxpay.env 填写 WX_SECRET 并重启服务后，重新登录小程序再支付",
                    status=409)
    total_fen = int(round(float(order["paid_amount"]) * 100))
    first_name = (order.get("items") or [{}])[0].get("name", "")
    description = ("HENCH·" + first_name)[:120] if first_name else "HENCH 订单"
    notify_url = wxpay.notify_url()
    try:
        pay_params = wxpay.create_jsapi_order(
            order["order_no"], description, total_fen, openid, notify_url
        )
    except Exception as e:
        return fail("微信下单失败：" + str(e), status=502)
    return ok({"payParams": pay_params, "order": order}, message="请完成支付")


@app.route("/api/orders/wxnotify", methods=["POST", "OPTIONS"])
def wx_notify():
    """微信支付结果回调（API v2）：验签后标记订单为已支付。"""
    if request.method == "OPTIONS":
        return ("", 204)
    xml_text = request.get_data(as_text=True)
    try:
        data = wxpay.verify_notify(xml_text)
    except ValueError as e:
        return _xml_return("FAIL", str(e))
    if data.get("return_code") != "SUCCESS" or data.get("result_code") != "SUCCESS":
        return _xml_return("FAIL", "支付未成功")
    if data.get("appid") != wxpay.WX_APPID or data.get("mch_id") != wxpay.WX_MCH_ID:
        return _xml_return("FAIL", "商户信息不匹配")
    out_trade_no = data.get("out_trade_no", "")
    order = db.get_order_by_no(out_trade_no)
    if order is None:
        return _xml_return("FAIL", "订单不存在")
    try:
        total_fen = int(data.get("total_fee") or 0)
    except (TypeError, ValueError):
        return _xml_return("FAIL", "金额格式错误")
    if total_fen != int(round(float(order["paid_amount"]) * 100)):
        return _xml_return("FAIL", "支付金额与订单不符")
    # 微信会重复通知；已支付订单直接确认，不再重复发放积分
    if order["status"] == "paid":
        return _xml_return("SUCCESS", "OK")
    paid = db.pay_order_by_no(out_trade_no, order["username"])
    if not paid or paid.get("status") != "paid":
        return _xml_return("FAIL", "订单状态不可支付")
    # 订单数据不含 token，按归属用户换取有效登录态后发放成长值 + 积分
    token = get_token_by_username(order["username"])
    if token:
        _membership_award(token, out_trade_no, paid.get("paid_amount", 0))
    return _xml_return("SUCCESS", "OK")


# ----------------------------- 发货 / 确认收货（商家端） -----------------------------

def _get_shared_user(token: str) -> dict | None:
    """从共享用户库（contact/chat.db）直接校验 token，返回 {uuid}；无效返回 None。"""
    if not token or not os.path.exists(CONTACT_DB):
        return None
    try:
        conn = sqlite3.connect(CONTACT_DB, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT uuid, token FROM users "
                "WHERE token = ? AND (token_expires_at = '' OR token_expires_at > datetime('now','localtime'))",
                (token,),
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.OperationalError:
        return None
    if row is None or row["token"] != token:
        return None
    return {"uuid": row["uuid"] or ""}


def _is_admin(token: str) -> bool:
    # 直接读共享用户库解析 uuid（与 product/review/coupon 一致，避免内部 HTTP 调用），
    # 再经 manager 服务校验管理员身份。
    user = _get_shared_user(token)
    if not user:
        return False
    uuid = user.get("uuid") or ""
    if not uuid:
        return False
    mgr = f"http://{CFG['backend']['internalHost']}:{CFG['backend']['ports']['manager']}/api/admins/check?uuid=" + urllib.parse.quote(uuid)
    try:
        with urllib.request.urlopen(urllib.request.Request(mgr), timeout=5) as resp:
            mbody = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return False
    return bool(mbody.get("code") == 0 and mbody.get("data", {}).get("isAdmin"))


@app.route("/api/orders/<int:order_id>/ship", methods=["PUT", "OPTIONS"])
def ship_order(order_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    order = db.ship_order(order_id, "", company=(body.get("company") or ""), tracking_no=(body.get("tracking_no") or ""))
    if order is None:
        return fail("订单不存在", code=404, status=404)
    if order["status"] != "shipped":
        return fail("当前状态不可发货", status=409)
    return ok(order, message="已发货")


@app.route("/api/orders/<int:order_id>/confirm", methods=["POST", "OPTIONS"])
def confirm_order(order_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    order = db.confirm_order(order_id, username)
    if order is None:
        return fail("订单不存在", code=404, status=404)
    if order["status"] != "completed":
        return fail("当前状态不可确认收货", status=409)
    return ok(order, message="已确认收货")


# ----------------------------- 物流轨迹 -----------------------------

@app.route("/api/orders/<int:order_id>/logistics", methods=["GET", "OPTIONS"])
def logistics(order_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    order = db.get_order(order_id, username)
    if order is None:
        return fail("订单不存在", code=404, status=404)
    return ok(db.get_logistics(order_id))


# ----------------------------- 退款 / 售后 -----------------------------

@app.route("/api/orders/<int:order_id>/refund", methods=["POST", "OPTIONS"])
def apply_refund(order_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    try:
        amount = float(body.get("amount") or 0)
    except (TypeError, ValueError):
        amount = 0.0
    refund = db.apply_refund(
        order_id, username,
        rtype=(body.get("type") or "refund"),
        reason=(body.get("reason") or ""),
        amount=amount,
    )
    if refund is None:
        return fail("订单不存在或当前状态不可退款", status=409)
    return ok(refund, message="退款申请已提交")


@app.route("/api/orders/<int:order_id>/refund", methods=["GET", "OPTIONS"])
def get_refund(order_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    return ok(db.get_refund(order_id, username))


@app.route("/api/orders/refund/<refund_no>", methods=["PUT", "OPTIONS"])
def process_refund(refund_no: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    action = (body.get("action") or "").strip()
    if action not in ("approve", "reject"):
        return fail("无效操作", status=400)
    refund = db.process_refund(refund_no, action)
    if refund is None:
        return fail("退款单不存在、已处理或订单状态已变更", code=404, status=404)
    if action == "approve" and refund.get("status") == "done":
        order = db.get_order(refund.get("order_id"))
        if order:
            _compensate_order(token, order, True)
    return ok(refund, message="已处理")


# ----------------------------- 发票 / 电子发票 -----------------------------

@app.route("/api/orders/<int:order_id>/invoice", methods=["POST", "OPTIONS"])
def apply_invoice(order_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    try:
        invoice = db.create_invoice(order_id, username, body)
    except ValueError as e:
        return fail(str(e), status=409)
    if invoice is None:
        return fail("订单不存在", code=404, status=404)
    return ok(invoice, message="发票申请已提交")


@app.route("/api/orders/<int:order_id>/invoice", methods=["GET", "OPTIONS"])
def get_order_invoice(order_id: int):
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    invoice = db.get_invoice_by_order(order_id, username)
    if invoice is None:
        return ok(None)
    return ok(invoice)


@app.route("/api/invoices/mine", methods=["GET", "OPTIONS"])
def my_invoices():
    if request.method == "OPTIONS":
        return ("", 204)
    username = _current_username()
    if not username:
        return fail("请先登录", code=401, status=401)
    return ok(db.list_invoices_by_user(username))


@app.route("/api/invoices/admin/all", methods=["GET", "OPTIONS"])
def admin_invoices():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    status = request.args.get("status", "").strip()
    return ok(db.list_all_invoices(status or None))


@app.route("/api/invoices/<invoice_no>/issue", methods=["PUT", "OPTIONS"])
def issue_invoice(invoice_no: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    invoice = db.issue_invoice(
        invoice_no,
        issued_no=(body.get("issued_no") or "").strip(),
        email=(body.get("email") or "").strip(),
    )
    if invoice is None:
        return fail("发票申请不存在", code=404, status=404)
    return ok(invoice, message="已开具发票")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="订单 / 支付服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["order"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"订单服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
