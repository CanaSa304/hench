"""收货地址数据的 SQLite 存储层。

数据库文件：server/address/address.db

表结构：
- addresses  收货地址（按 owner 隔离，每个登录账号只看到自己的地址）

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "address.db")

# 共享用户库（账号/令牌由 server/contact 维护），用于校验 token 并解析 owner。
_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS addresses (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL DEFAULT '',
    phone       TEXT NOT NULL DEFAULT '',
    province    TEXT NOT NULL DEFAULT '',
    city        TEXT NOT NULL DEFAULT '',
    district    TEXT NOT NULL DEFAULT '',
    detail      TEXT NOT NULL DEFAULT '',
    is_default  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_addresses_owner ON addresses(owner);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


@contextmanager
def get_conn():
    """每次操作独立建立连接（Flask 多线程下使用安全）。"""
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(SCHEMA)


def get_user_by_token(token: str) -> dict | None:
    if not token:
        return None
    if not os.path.exists(_SHARED_USERS_DB):
        return None
    try:
        conn = sqlite3.connect(_SHARED_USERS_DB, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT id, username, uuid, nickname, avatar, openid, token FROM users "
                "WHERE token = ? AND (token_expires_at = '' OR token_expires_at > datetime('now','localtime'))",
                (token,),
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.OperationalError:
        return None
    if row is None or row["token"] != token:
        return None
    return {
        "id": row["id"],
        "username": row["username"],
        "uuid": row["uuid"] or "",
        "nickname": row["nickname"] or "",
        "avatar": row["avatar"] or "",
        "wechat_bound": bool(row["openid"]),
    }


def _row_to_addr(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "phone": row["phone"],
        "province": row["province"],
        "city": row["city"],
        "district": row["district"],
        "detail": row["detail"],
        "is_default": bool(row["is_default"]),
        # 小程序端统一使用 isDefault，两个命名都返回，兼容运营后台的 snake_case
        "isDefault": bool(row["is_default"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_addresses(owner: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM addresses WHERE owner = ? ORDER BY is_default DESC, id DESC", (owner,)
        ).fetchall()
    return [_row_to_addr(r) for r in rows]


def get_address(owner: str, addr_id: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM addresses WHERE owner = ? AND id = ?", (owner, addr_id)
        ).fetchone()
    return _row_to_addr(row) if row else None


def get_default(owner: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM addresses WHERE owner = ? AND is_default = 1", (owner,)
        ).fetchone()
        if row is None:
            row = conn.execute(
                "SELECT * FROM addresses WHERE owner = ? ORDER BY id DESC", (owner,)
            ).fetchone()
    return _row_to_addr(row) if row else None


def add_address(owner: str, data: dict) -> dict:
    now = _iso(datetime.now())
    # 小程序传 isDefault，运营后台传 is_default，两种命名都接受
    is_default = 1 if (data.get("is_default") or data.get("isDefault")) else 0
    with get_conn() as conn:
        if is_default:
            conn.execute("UPDATE addresses SET is_default = 0 WHERE owner = ?", (owner,))
        elif conn.execute("SELECT 1 FROM addresses WHERE owner = ?", (owner,)).fetchone() is None:
            is_default = 1
        cur = conn.execute(
            """INSERT INTO addresses (owner, name, phone, province, city, district, detail, is_default, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (owner, data.get("name", ""), data.get("phone", ""), data.get("province", ""),
             data.get("city", ""), data.get("district", ""), data.get("detail", ""),
             is_default, now, now),
        )
        addr_id = cur.lastrowid
        row = conn.execute("SELECT * FROM addresses WHERE id = ?", (addr_id,)).fetchone()
    return _row_to_addr(row)


def update_address(owner: str, addr_id: int, data: dict) -> dict | None:
    now = _iso(datetime.now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM addresses WHERE owner = ? AND id = ?", (owner, addr_id)).fetchone()
        if row is None:
            return None
        fields = []
        params: list = []
        for f in ("name", "phone", "province", "city", "district", "detail"):
            if f in data:
                fields.append(f + " = ?")
                params.append(data[f])
        if "is_default" in data or "isDefault" in data:
            wanted = data.get("is_default", data.get("isDefault"))
            fields.append("is_default = ?")
            params.append(1 if wanted else 0)
            if wanted:
                conn.execute("UPDATE addresses SET is_default = 0 WHERE owner = ? AND id <> ?", (owner, addr_id))
        if fields:
            fields.append("updated_at = ?")
            params.append(now)
            params.append(owner)
            params.append(addr_id)
            conn.execute("UPDATE addresses SET " + ", ".join(fields) + " WHERE owner = ? AND id = ?", params)
        row = conn.execute("SELECT * FROM addresses WHERE owner = ? AND id = ?", (owner, addr_id)).fetchone()
    return _row_to_addr(row) if row else None


def delete_address(owner: str, addr_id: int) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM addresses WHERE owner = ? AND id = ?", (owner, addr_id)).fetchone()
        if row is None:
            return False
        conn.execute("DELETE FROM addresses WHERE owner = ? AND id = ?", (owner, addr_id))
        if row["is_default"]:
            another = conn.execute("SELECT id FROM addresses WHERE owner = ? ORDER BY id DESC LIMIT 1", (owner,)).fetchone()
            if another:
                conn.execute("UPDATE addresses SET is_default = 1 WHERE id = ?", (another["id"],))
    return True


def set_default(owner: str, addr_id: int) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM addresses WHERE owner = ? AND id = ?", (owner, addr_id)).fetchone()
        if row is None:
            return False
        conn.execute("UPDATE addresses SET is_default = 0 WHERE owner = ?", (owner,))
        conn.execute("UPDATE addresses SET is_default = 1 WHERE owner = ? AND id = ?", (owner, addr_id))
    return True


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
