"""微信配置（登录 + 支付）统一读取入口。

需要 AppID / AppSecret / 商户信息的服务（authentication、order）都从这里读
server/wxpay.env，避免各服务重复实现解析逻辑，也保证「只填一处」。

优先级：进程环境变量 > server/wxpay.env
（可用环境变量 WXPAY_ENV_FILE 指定其它配置文件路径）
"""
from __future__ import annotations

import os

_ENV_FILE_ENV = "WXPAY_ENV_FILE"
ENV_PATH = os.environ.get(_ENV_FILE_ENV, "").strip() or os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "wxpay.env"
)

_loaded = False


def load_env_file(path: str | None = None) -> bool:
    """把配置文件里的 key=value 写入 os.environ（已存在的环境变量不覆盖）。

    返回值：是否成功读到文件（文件不存在返回 False）。
    """
    global _loaded
    target = path or ENV_PATH
    try:
        with open(target, "r", encoding="utf-8-sig") as f:
            lines = f.readlines()
    except OSError:
        return False
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.lower().startswith("export "):
            line = line[7:].strip()
        key, sep, value = line.partition("=")
        if not sep:
            continue
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value
    _loaded = True
    return True


def is_loaded() -> bool:
    return _loaded


def get(key: str, default: str = "") -> str:
    """读取配置项（不自动加载文件，调用方需先 load_env_file）。"""
    return (os.environ.get(key) or default).strip()


def mask(value: str, keep: int = 4) -> str:
    """脱敏：仅保留首尾若干字符，用于日志 / 接口返回。"""
    if not value:
        return ""
    if len(value) <= keep * 2:
        return value[:keep] + "*" * max(len(value) - keep, 0)
    return value[:keep] + "*" * (len(value) - keep * 2) + value[-keep:]
