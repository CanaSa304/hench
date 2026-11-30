"""微信支付配置自检脚本。

用法（在工程根目录执行）：
    python server/order/check_wxpay.py            # 人类可读报告
    python server/order/check_wxpay.py --json     # 机器可读（便于接监控）
    python server/order/check_wxpay.py --probe    # 额外测试微信支付接口连通性

退出码：0 = 可以发起真实支付；1 = 配置不全 / 有问题。
只读本地配置，不会下单、不会扣款。
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import wxpay  # noqa: E402  （依赖上面的 sys.path 注入）

OK = "[OK]"
WARN = "[WARN]"
ERR = "[FAIL]"


def _rewrite_stdout() -> None:
    """Windows 控制台默认 GBK，中文输出需要切到 UTF-8。"""
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass


def probe_network() -> tuple[bool, str]:
    """测试与微信支付接口（api.mch.weixin.qq.com:443）的连通性。"""
    host, port = "api.mch.weixin.qq.com", 443
    try:
        with socket.create_connection((host, port), timeout=5):
            return True, f"可连通 {host}:{port}"
    except OSError as e:
        return False, f"无法连通 {host}:{port}（{e}）"


def openid_stats() -> dict:
    """统计用户库里 openid 的真实情况：真实 / 模拟 / 空。"""
    import sqlite3

    db_path = os.path.join(os.path.dirname(wxpay.ENV_PATH), "contact", "chat.db")
    info = {"db": db_path, "total": 0, "real": 0, "mock": 0, "empty": 0}
    if not os.path.exists(db_path):
        return info
    try:
        conn = sqlite3.connect(db_path, timeout=3)
        rows = conn.execute("SELECT openid FROM users").fetchall()
        conn.close()
    except Exception:  # pragma: no cover  数据库被占用 / 表不存在
        return info
    info["total"] = len(rows)
    for row in rows:
        oid = (row[0] or "").strip()
        if not oid:
            info["empty"] += 1
        elif oid.startswith("dev_openid_"):
            info["mock"] += 1
        else:
            info["real"] += 1
    return info


def main() -> int:
    parser = argparse.ArgumentParser(description="微信支付配置自检")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    parser.add_argument("--probe", action="store_true", help="测试微信支付接口网络连通性")
    args = parser.parse_args()

    info = wxpay.status()
    problems = list(info["problems"])
    net_ok, net_msg = (probe_network() if args.probe else (True, "未测试（加 --probe 开启）"))
    if args.probe and not net_ok:
        problems.append(net_msg)
    openids = openid_stats()

    if args.json:
        print(json.dumps({**info, "network": {"ok": net_ok, "message": net_msg}, "openid": openids},
                         ensure_ascii=False, indent=2))
        return 0 if (info["configured"] and not problems) else 1

    _rewrite_stdout()
    print("=" * 62)
    print(" 微信支付配置自检（API v2 / JSAPI）")
    print("=" * 62)
    print(f"配置文件  : {info['envFile']}")
    print(f"文件状态  : {'已读取' if info['envFileLoaded'] else '未找到'}"
          f"（存在={info['envFileExists']}）")
    print(f"AppID     : {info['appId'] or '（未填写）'}")
    print(f"商户号    : {info['mchId'] or '（未填写）'}")
    print(f"回调地址  : {info['notifyUrl'] or '（未配置）'}")
    print(f"终端 IP   : {info['spbillCreateIp']}")
    print(f"登录密钥  : {'已配置（openid 由微信下发）' if info['loginSecretSet'] else '未配置（openid 为本地模拟值 dev_openid_*）'}")
    print(f"网络连通  : {net_msg}")
    print(f"用户库    : 共 {openids['total']} 人 / 真实 openid {openids['real']} 人 / "
          f"模拟 {openids['mock']} 人 / 空 {openids['empty']} 人")
    print("-" * 62)

    if info["missing"]:
        print(f"{ERR} 缺少必填项：" + "、".join(info["missing"]))
    for p in problems:
        if p not in info["missing"]:
            print(f"{WARN} {p}")

    if not info["configured"]:
        print("-" * 62)
        print("结论：微信支付【未开通】，下单支付会返回 503。")
        print("下一步：编辑 server/wxpay.env 填写 WX_APPID / WX_SECRET / WX_MCH_ID /")
        print("        WX_MCH_KEY / WX_NOTIFY_BASE，然后重启 contact 与 order 服务")
        print(f"        （当前模拟支付开关 ALLOW_MOCK_PAY={'开' if info['mockAllowed'] else '关'}）")
        return 1

    if problems:
        print("-" * 62)
        print("结论：商户信息已填写，但存在上述问题，真实支付可能失败。")
        return 1

    print("-" * 62)
    if openids["real"] == 0:
        print(f"{WARN} 用户库中还没有真实 openid：请在小程序内重新登录一次，由 jscode2session 换回真实 openid。")
    print(f"{OK} 结论：配置完整，可发起真实支付。")
    print("提醒：")
    print("  1. 回调地址必须公网可访问，且经网关转发到订单服务（路径含 /order 前缀）。")
    print("  2. 支付用户需在小程序内登录过，用户库中存在其真实 openid，否则会提示「未绑定微信」。")
    print("  3. 真实验证请在小程序内下单支付 0.01 元；支付结果以回调 / 订单状态为准。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
