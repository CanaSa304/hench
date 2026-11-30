from __future__ import annotations

import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CONFIG_PATH = ROOT / "miniapp" / "config.json"
SERVER_DIR = ROOT / "server"
DIR_MAP = {"cart": "shopping cart", "auth": "authentication"}


def load_config() -> dict:
    with CONFIG_PATH.open(encoding="utf-8") as fh:
        return json.load(fh)


def child_env() -> dict:
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    return env


def pump_output(name: str, stream) -> None:
    try:
        for line in stream:
            sys.stdout.write(f"[{name}] {line}")
            sys.stdout.flush()
    except Exception:
        pass


def start_child(name: str, script: Path, host: str, port: int, children: list) -> subprocess.Popen:
    cmd = [sys.executable, "-u", str(script), "--host", host, "--port", str(port)]
    proc = subprocess.Popen(
        cmd,
        cwd=str(script.parent),
        env=child_env(),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )
    children.append((name, proc))
    threading.Thread(target=pump_output, args=(name, proc.stdout), daemon=True).start()
    return proc


def wait_until_listening(name: str, proc: subprocess.Popen, host: str, port: int,
                         stop_event: threading.Event, timeout: int = 60) -> None:
    connect_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if stop_event.is_set():
            return
        code = proc.poll()
        if code is not None:
            raise RuntimeError(f"{name} 启动失败，退出码 {code}")
        try:
            with socket.create_connection((connect_host, int(port)), timeout=0.3):
                print(f"[supervisor] {name} 已监听 {host}:{port}", flush=True)
                return
        except OSError:
            time.sleep(0.2)
    raise TimeoutError(f"{name} 在 {timeout} 秒内未监听 {host}:{port}")


def terminate_all(children: list) -> None:
    for name, proc in children:
        if proc.poll() is None:
            print(f"[supervisor] 停止 {name}", flush=True)
            proc.terminate()
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline and any(p.poll() is None for _, p in children):
        time.sleep(0.1)
    for name, proc in children:
        if proc.poll() is None:
            print(f"[supervisor] 强制结束 {name}", flush=True)
            proc.kill()


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="在单个容器中启动 HENCH 所有后端服务和网关")
    parser.add_argument("--host", default="0.0.0.0", help="网关监听地址，默认 0.0.0.0")
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("PORT") or 80),
        help="网关监听端口，默认取环境变量 PORT，否则 80",
    )
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    cfg = load_config()
    backend = cfg["backend"]
    routes = backend["routes"]
    ports = backend["ports"]
    internal_host = backend.get("internalBindHost") or "127.0.0.1"

    stop_event = threading.Event()

    def handle_signal(signum, _frame):
        print(f"[supervisor] 收到信号 {signum}，准备退出", flush=True)
        stop_event.set()

    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, handle_signal)

    children: list[tuple[str, subprocess.Popen]] = []
    try:
        internal = []
        for key, _prefix in routes.items():
            dir_name = DIR_MAP.get(key, key)
            script = SERVER_DIR / dir_name / "app.py"
            port = ports.get(key)
            if not script.is_file():
                raise RuntimeError(f"缺少服务入口: {script}")
            if port is None:
                raise RuntimeError(f"config.json 缺少服务端口: {key}")
            proc = start_child(key, script, internal_host, int(port), children)
            internal.append((key, proc, internal_host, int(port)))

        for name, proc, host, port in internal:
            wait_until_listening(name, proc, host, port, stop_event)
            if stop_event.is_set():
                return 0

        if os.environ.get("START_WEBADMIN", "").strip().lower() in ("1", "true", "yes"):
            webadmin_script = SERVER_DIR / "webadmin" / "app.py"
            webadmin_port = int(ports.get("webadmin", 6013))
            start_child("webadmin", webadmin_script, args.host, webadmin_port, children)
            wait_until_listening("webadmin", children[-1][1], args.host, webadmin_port, stop_event)

        gateway_script = SERVER_DIR / "gateway" / "app.py"
        start_child("gateway", gateway_script, args.host, args.port, children)
        print(f"[supervisor] 网关已启动于 {args.host}:{args.port}", flush=True)

        while not stop_event.is_set():
            for name, proc in list(children):
                code = proc.poll()
                if code is not None:
                    raise RuntimeError(f"{name} 意外退出，退出码 {code}")
            time.sleep(0.5)
        return 0
    except Exception as exc:
        print(f"[supervisor] 错误: {exc}", file=sys.stderr, flush=True)
        return 1
    finally:
        terminate_all(children)


if __name__ == "__main__":
    raise SystemExit(main())
