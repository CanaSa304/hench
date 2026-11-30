"""商品收藏（心愿单）数据的 SQLite 存储层。

数据库文件：server/favorite/favorite.db

表结构：
- favorites  收藏记录（按 owner 隔离，pid 唯一）

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "favorite.db")

_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS favorites (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       TEXT NOT NULL DEFAULT '',
    pid         TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL DEFAULT '',
    emoji       TEXT NOT NULL DEFAULT '',
    price       REAL NOT NULL DEFAULT 0,
    spec        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    UNIQUE (owner, pid)
);

CREATE INDEX IF NOT EXISTS idx_favorites_owner ON favorites(owner);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


@contextmanager
def get_conn():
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
        "id": row["id"], "username": row["username"], "uuid": row["uuid"] or "",
        "nickname": row["nickname"] or "", "avatar": row["avatar"] or "",
        "wechat_bound": bool(row["openid"]),
    }


def _row_to_fav(row: sqlite3.Row) -> dict:
    try:
        price = float(row["price"])
    except (TypeError, ValueError):
        price = 0.0
    return {
        "id": row["id"],
        "pid": row["pid"],
        "name": row["name"],
        "emoji": row["emoji"],
        "price": round(price, 2),
        "spec": row["spec"],
        "created_at": row["created_at"],
    }


def list_favorites(owner: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM favorites WHERE owner = ? ORDER BY id DESC", (owner,)
        ).fetchall()
    return [_row_to_fav(r) for r in rows]


def is_favorite(owner: str, pid: str) -> bool:
    with get_conn() as conn:
        return conn.execute(
            "SELECT 1 FROM favorites WHERE owner = ? AND pid = ?", (owner, pid)
        ).fetchone() is not None


def add_favorite(owner: str, data: dict) -> dict:
    now = _iso(datetime.now())
    pid = (data.get("pid") or "").strip()
    try:
        price = float(data.get("price", 0) or 0)
    except (TypeError, ValueError):
        price = 0.0
    with get_conn() as conn:
        conn.execute(
            """INSERT OR REPLACE INTO favorites (owner, pid, name, emoji, price, spec, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (owner, pid, data.get("name", ""), data.get("emoji", ""),
             price, data.get("spec", ""), now),
        )
        row = conn.execute(
            "SELECT * FROM favorites WHERE owner = ? AND pid = ?", (owner, pid)
        ).fetchone()
    return _row_to_fav(row)


def remove_favorite(owner: str, pid: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute(
            "DELETE FROM favorites WHERE owner = ? AND pid = ?", (owner, pid)
        )
    return cur.rowcount > 0


def toggle_favorite(owner: str, data: dict) -> dict:
    pid = (data.get("pid") or "").strip()
    if is_favorite(owner, pid):
        remove_favorite(owner, pid)
        return {"pid": pid, "favorite": False}
    add_favorite(owner, data)
    return {"pid": pid, "favorite": True}


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
