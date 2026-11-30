"""微信支付 JSAPI（API v2）封装。

仅依赖 Python 标准库（urllib / hashlib / xml），签名使用商户 API 密钥（MD5），
回调无需解密，适合本地 / 小中型商户直连。

配置来源（按优先级）：
    1. 进程环境变量（CI / 临时覆盖）
    2. 配置文件 server/wxpay.env（可用环境变量 WXPAY_ENV_FILE 指定其它路径）

需要填写的配置项（对应 server/wxpay.env）：
    WX_APPID        小程序 AppID
    WX_MCH_ID       微信支付商户号
    WX_MCH_KEY      商户 API 密钥（32 位，商户平台「API 安全」中设置）
    WX_SECRET       小程序 AppSecret（登录服务用它换真实 openid，支付必需）
    WX_NOTIFY_BASE  公网可访问的回调基址，如 https://example.com
                    （程序自动补 /order/api/orders/wxnotify 网关路径）
    WX_NOTIFY_URL   可选，完整回调地址，填写后优于 WX_NOTIFY_BASE
    WX_SPBILL_IP    可选，终端 IP，默认 127.0.0.1

未配置 AppID / 商户号 / API 密钥时 is_configured() 返回 False，
订单服务回退为「模拟支付」（需显式开启 ALLOW_MOCK_PAY=1）。
"""
from __future__ import annotations

import hashlib
import hmac
import os
import sys
import time
import uuid
import urllib.request
import xml.etree.ElementTree as ET

# 配置文件 server/wxpay.env 由 server/wechat_env.py 统一解析（登录服务共用同一份）
_SERVER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SERVER_DIR not in sys.path:
    sys.path.insert(0, _SERVER_DIR)

import wechat_env  # noqa: E402

ENV_PATH = wechat_env.ENV_PATH

# 支付回调在本服务内的路径；经网关对外访问需再加 /order 前缀
NOTIFY_PATH = "/api/orders/wxnotify"
GATEWAY_PREFIX = "/order"

load_env_file = wechat_env.load_env_file  # 兼容旧调用
ENV_FILE_LOADED = wechat_env.load_env_file()

WX_APPID = os.environ.get("WX_APPID", "").strip()
WX_SECRET = os.environ.get("WX_SECRET", "").strip()
WX_MCH_ID = os.environ.get("WX_MCH_ID", "").strip()
WX_MCH_KEY = os.environ.get("WX_MCH_KEY", "").strip()
WX_NOTIFY_BASE = os.environ.get("WX_NOTIFY_BASE", "").strip()
WX_NOTIFY_URL = os.environ.get("WX_NOTIFY_URL", "").strip()
WX_SPBILL_IP = os.environ.get("WX_SPBILL_IP", "").strip() or "127.0.0.1"

UNIFIEDORDER_URL = "https://api.mch.weixin.qq.com/pay/unifiedorder"

# 必填项 -> 中文名（用于报错与自检提示）
REQUIRED_FIELDS = {
    "WX_APPID": "小程序 AppID",
    "WX_MCH_ID": "微信支付商户号",
    "WX_MCH_KEY": "商户 API 密钥",
}


def is_configured() -> bool:
    """三项商户信息齐全即视为已开通真实支付。"""
    return bool(WX_APPID and WX_MCH_ID and WX_MCH_KEY)


def _mask(value: str, keep: int = 4) -> str:
    if not value:
        return ""
    if len(value) <= keep * 2:
        return value[:keep] + "*" * max(len(value) - keep, 0)
    return value[:keep] + "*" * (len(value) - keep * 2) + value[-keep:]


def notify_url() -> str:
    """支付结果回调地址（公网可访问，需经网关 /order 前缀转发到本服务）。"""
    if WX_NOTIFY_URL:
        return WX_NOTIFY_URL
    base = WX_NOTIFY_BASE.rstrip("/")
    if not base:
        return ""
    if base.endswith(GATEWAY_PREFIX):
        return base + NOTIFY_PATH
    return base + GATEWAY_PREFIX + NOTIFY_PATH


def validate() -> list[str]:
    """格式校验，返回问题列表（空列表表示格式没问题，不代表商户后台已开通）。"""
    problems: list[str] = []
    if WX_APPID and not (WX_APPID.startswith("wx") and len(WX_APPID) == 18):
        problems.append("WX_APPID 格式可疑（应以 wx 开头且长度为 18）")
    if WX_MCH_ID and not (WX_MCH_ID.isdigit() and len(WX_MCH_ID) == 10):
        problems.append("WX_MCH_ID 格式可疑（应为 10 位数字）")
    if WX_MCH_KEY and len(WX_MCH_KEY) != 32:
        problems.append("WX_MCH_KEY 长度异常（API 密钥固定 32 位）")
    if not notify_url():
        problems.append("未配置支付回调地址（WX_NOTIFY_BASE 或 WX_NOTIFY_URL），微信下单会失败")
    elif not notify_url().startswith(("http://", "https://")):
        problems.append("回调地址必须以 http:// 或 https:// 开头")
    elif notify_url().startswith("http://") and not _is_local_host(notify_url()):
        problems.append("回调地址建议使用 https://（微信生产环境要求）")
    if not WX_SECRET:
        problems.append("未配置 WX_SECRET（小程序 AppSecret），登录换不到真实 openid，真实支付会被微信拒绝")
    return problems


def _is_local_host(url: str) -> bool:
    host = url.split("://", 1)[-1].split("/", 1)[0].split(":")[0].lower()
    return host in ("localhost", "127.0.0.1") or host.startswith("192.168.") or host.startswith("10.")


def status() -> dict:
    """支付配置状态（脱敏，可安全返回给前端 / 管理后台排查用）。"""
    missing = [f"{key}（{label}）" for key, label in REQUIRED_FIELDS.items()
               if not os.environ.get(key, "").strip()]
    return {
        "configured": is_configured(),
        "mockAllowed": os.environ.get("ALLOW_MOCK_PAY", "").strip().lower() in ("1", "true", "yes"),
        "missing": missing,
        "problems": validate(),
        "appId": _mask(WX_APPID),
        "mchId": _mask(WX_MCH_ID, 3),
        "loginSecretSet": bool(WX_SECRET),
        "openidMode": "wechat" if (WX_APPID and WX_SECRET) else "mock",
        "notifyUrl": notify_url(),
        "spbillCreateIp": WX_SPBILL_IP,
        "signType": "MD5",
        "apiVersion": "v2",
        "envFile": ENV_PATH,
        "envFileExists": os.path.exists(ENV_PATH),
        "envFileLoaded": ENV_FILE_LOADED,
    }


def _nonce() -> str:
    return uuid.uuid4().hex


def _sign(params: dict) -> str:
    """API v2 签名：参数按 ASCII 升序，拼接 key=val&...&key=KEY 后 MD5 大写。"""
    items = []
    for k in sorted(params.keys()):
        v = params[k]
        if v is None or v == "":
            continue
        items.append(f"{k}={v}")
    raw = "&".join(items) + "&key=" + WX_MCH_KEY
    return hashlib.md5(raw.encode("utf-8")).hexdigest().upper()


def _to_xml(params: dict) -> str:
    parts = ["<xml>"]
    for k, v in params.items():
        if v is None:
            continue
        parts.append(f"<{k}><![CDATA[{v}]]></{k}>")
    parts.append("</xml>")
    return "".join(parts)


def _from_xml(text: str) -> dict:
    root = ET.fromstring(text)
    return {child.tag: (child.text or "") for child in root}


def create_jsapi_order(out_trade_no: str, description: str, total_fen: int,
                       openid: str, notify_url: str) -> dict:
    """调用统一下单（JSAPI），返回可直传给 wx.requestPayment 的支付参数。"""
    params = {
        "appid": WX_APPID,
        "mch_id": WX_MCH_ID,
        "nonce_str": _nonce(),
        "body": description,
        "out_trade_no": out_trade_no,
        "total_fee": int(total_fen),
        "spbill_create_ip": WX_SPBILL_IP,
        "notify_url": notify_url,
        "trade_type": "JSAPI",
        "openid": openid,
    }
    params["sign"] = _sign(params)
    xml_body = _to_xml(params).encode("utf-8")
    req = urllib.request.Request(
        UNIFIEDORDER_URL,
        data=xml_body,
        headers={"Content-Type": "text/xml"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        xml_resp = resp.read().decode("utf-8")
    data = _from_xml(xml_resp)
    if data.get("return_code") != "SUCCESS" or data.get("result_code") != "SUCCESS":
        raise ValueError(data.get("return_msg") or data.get("err_code_des") or "微信下单失败")
    prepay_id = data.get("prepay_id")
    if not prepay_id:
        raise ValueError("微信下单未返回 prepay_id")
    return build_pay_params(prepay_id)


def build_pay_params(prepay_id: str) -> dict:
    """生成小程序前端 wx.requestPayment 所需的参数（signType=MD5）。"""
    ts = str(int(time.time()))
    nonce = _nonce()
    package = "prepay_id=" + prepay_id
    pay_sign_params = {
        "appId": WX_APPID,
        "timeStamp": ts,
        "nonceStr": nonce,
        "package": package,
        "signType": "MD5",
    }
    pay_sign_params["sign"] = _sign(pay_sign_params)
    return {
        "appId": WX_APPID,
        "timeStamp": ts,
        "nonceStr": nonce,
        "package": package,
        "signType": "MD5",
        "paySign": pay_sign_params["sign"],
    }


def verify_notify(xml_text: str) -> dict:
    """校验回调签名（API v2），返回解析后的参数字典；失败抛 ValueError。"""
    data = _from_xml(xml_text)
    sign = data.pop("sign", None)
    computed = _sign(data)
    if not sign or not hmac.compare_digest(computed, sign):
        raise ValueError("回调签名校验失败")
    return data
