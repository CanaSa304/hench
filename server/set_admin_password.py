"""本机运维脚本：为指定小程序账号设置后台登录密码。

背景：网页后台已改为「管理员账号 + 密码」登录（UUID 不再作为凭证）。
通过微信自动创建的账号没有可用密码，需要在服务器本机执行本脚本设置一次。

用法（在 server 目录下执行）：
    python set_admin_password.py <账号名> <新密码>

示例：
    python set_admin_password.py wx_a4d118ee2a MyStrongPass!2026

注意：
- 该脚本只能在本机运行，修改的是 server/contact/chat.db 的 password_hash；
- 密码至少 8 位，建议包含大小写字母、数字与符号；
- 设置后请到小程序「我的」页确认账号名（不是昵称），并确认该账号已在
  manager 服务登记为管理员（server/set_admin.ps1 或后台「成员 / 权限」页）。
"""
from __future__ import annotations

import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(_HERE, "contact"))

import db  # noqa: E402  (contact/db.py)


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(__doc__)
        return 2
    username, password = argv[1].strip(), argv[2]
    if len(password) < 8:
        print("密码至少 8 位")
        return 2

    db.init_db()
    with db.get_conn() as conn:
        row = conn.execute(
            "SELECT id, username FROM users WHERE username = ?", (username,)
        ).fetchone()
        if row is None:
            print(f"账号不存在：{username}")
            return 1
        conn.execute(
            "UPDATE users SET password_hash = ?, token = '' WHERE id = ?",
            (db.hash_password(password), row["id"]),
        )
    print(f"已为 {username} 设置登录密码，并注销其历史 token（需重新登录）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
