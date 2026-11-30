"""购物车数据的 SQLite 存储层。

数据库文件：server/shopping cart/cart.db

表结构：
- cart_items  购物车条目（按 owner 隔离，每个登录账号只看到自己的购物车）

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cart.db")

# 共享用户库（账号/令牌由 server/contact 维护），用于校验 token 并解析 owner。
_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS cart_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       TEXT NOT NULL DEFAULT '',        -- 条目归属用户（token 对应 username），按用户隔离
    emoji       TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL,
    spec        TEXT NOT NULL DEFAULT '',
    price       REAL NOT NULL DEFAULT 0,
    count       INTEGER NOT NULL DEFAULT 1,
    checked     INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cart_items_owner ON cart_items(owner);
CREATE INDEX IF NOT EXISTS idx_cart_items_created ON cart_items(created_at);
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
    """建表；兼容历史库缺失的列。"""
    with get_conn() as conn:
        # 先确保表存在。若历史库已存在但不含 owner 列，executescript(SCHEMA) 中的
        # CREATE INDEX ... ON cart_items(owner) 会因找不到列而失败，故将建表拆开执行。
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS cart_items (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                owner       TEXT NOT NULL DEFAULT '',
                emoji       TEXT NOT NULL DEFAULT '',
                name        TEXT NOT NULL,
                spec        TEXT NOT NULL DEFAULT '',
                price       REAL NOT NULL DEFAULT 0,
                count       INTEGER NOT NULL DEFAULT 1,
                checked     INTEGER NOT NULL DEFAULT 1,
                created_at  TEXT NOT NULL
            )
            """
        )
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(cart_items)").fetchall()]
        if "owner" not in cols:
            conn.execute("ALTER TABLE cart_items ADD COLUMN owner TEXT NOT NULL DEFAULT ''")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_cart_items_owner ON cart_items(owner)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_cart_items_created ON cart_items(created_at)")


# ----------------------------- 账号/令牌校验（读取共享库） -----------------------------

def get_user_by_token(token: str) -> dict | None:
    """从共享用户库校验 token，返回 {id, username, uuid, nickname, avatar}；无效返回 None。"""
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


def _row_to_item(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "emoji": row["emoji"],
        "name": row["name"],
        "spec": row["spec"],
        "price": row["price"],
        "count": row["count"],
        "checked": bool(row["checked"]),
    }


# ----------------------------- 查询 -----------------------------

def list_items(owner: str = "") -> list[dict]:
    """返回某用户购物车全部条目（按加入时间升序）。"""
    owner = owner or ""
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM cart_items WHERE owner = ? ORDER BY created_at ASC, id ASC",
            (owner,),
        ).fetchall()
    return [_row_to_item(r) for r in rows]


# ----------------------------- 写入 -----------------------------

def add_item(owner: str, emoji: str, name: str, spec: str, price: float, count: int = 1) -> dict | None:
    """新增一条购物车条目（归属 owner）。name 为空返回 None。"""
    name = (name or "").strip()
    if not name:
        return None
    owner = (owner or "").strip()

    emoji = (emoji or "").strip()
    spec = (spec or "").strip()
    try:
        price = float(price)
    except (TypeError, ValueError):
        price = 0.0
    try:
        count = int(count)
    except (TypeError, ValueError):
        count = 1
    if count < 1:
        count = 1

    now = _iso(datetime.now())
    with get_conn() as conn:
        cur = conn.execute(
            """INSERT INTO cart_items (owner, emoji, name, spec, price, count, checked, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 1, ?)""",
            (owner, emoji, name, spec, price, count, now),
        )
        item_id = cur.lastrowid
        row = conn.execute("SELECT * FROM cart_items WHERE id = ?", (item_id,)).fetchone()
    return _row_to_item(row)


def update_item(owner: str, item_id: int, count: int | None = None, checked: bool | None = None) -> dict | None:
    """更新某用户条目（owner 限定归属）的数量 / 勾选状态。count 最小为 1。"""
    owner = owner or ""
    fields = []
    params: list = []
    if count is not None:
        try:
            c = int(count)
        except (TypeError, ValueError):
            c = 1
        if c < 1:
            c = 1
        fields.append("count = ?")
        params.append(c)
    if checked is not None:
        fields.append("checked = ?")
        params.append(1 if checked else 0)

    if not fields:
        with get_conn() as conn:
            row = conn.execute(
                "SELECT * FROM cart_items WHERE id = ? AND owner = ?", (item_id, owner)
            ).fetchone()
        return _row_to_item(row) if row else None

    params.append(item_id)
    params.append(owner)
    with get_conn() as conn:
        conn.execute(
            "UPDATE cart_items SET " + ", ".join(fields) + " WHERE id = ? AND owner = ?",
            params,
        )
        row = conn.execute(
            "SELECT * FROM cart_items WHERE id = ? AND owner = ?", (item_id, owner)
        ).fetchone()
    return _row_to_item(row) if row else None


def remove_item(owner: str, item_id: int) -> bool:
    """删除某用户的一条目，返回是否成功。"""
    owner = owner or ""
    with get_conn() as conn:
        cur = conn.execute(
            "DELETE FROM cart_items WHERE id = ? AND owner = ?", (item_id, owner)
        )
        return cur.rowcount > 0


def set_all_checked(owner: str, checked: bool) -> int:
    """某用户全选 / 取消全选，返回受影响行数。"""
    owner = owner or ""
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE cart_items SET checked = ? WHERE owner = ?", (1 if checked else 0, owner)
        )
        return cur.rowcount


def clear(owner: str) -> int:
    """清空某用户购物车，返回删除行数。"""
    owner = owner or ""
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM cart_items WHERE owner = ?", (owner,))
        return cur.rowcount


if __name__ == "__main__":
    init_db()
    items = list_items()
    print(f"数据库已初始化：{DB_PATH}")
    print(f"购物车条目数：{len(items)}（默认空）")
