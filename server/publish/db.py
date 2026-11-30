"""发布内容存储层。

数据库文件：server/publish/publish.db

表结构：
- posts  用户发布的内容，按频道（channel）归类；
         频道取值对应首页快捷入口 id：discount / buy-hench / buy-xbox / buy-hengchi。
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "publish.db")

# 合法的频道 id（与首页快捷入口保持一致）
CHANNELS = ("discount", "buy-hench", "buy-xbox", "buy-hengchi")

SCHEMA = """
CREATE TABLE IF NOT EXISTS posts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    channel     TEXT NOT NULL,                -- 频道 id
    content     TEXT NOT NULL,                -- 发布内容
    author      TEXT NOT NULL DEFAULT '',      -- 发布者展示名（昵称），匿名则为空
    author_username TEXT NOT NULL DEFAULT '', -- 发布者账号（判权用，唯一可信）
    created_at  TEXT NOT NULL                 -- 发布时间
);
CREATE INDEX IF NOT EXISTS idx_posts_channel ON posts(channel);
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


@contextmanager
def get_conn():
    """每次操作独立连接（Flask 多线程下使用安全）。"""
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
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(posts)").fetchall()]
        if "author_username" not in cols:
            conn.execute("ALTER TABLE posts ADD COLUMN author_username TEXT NOT NULL DEFAULT ''")


# 共享用户库（账号/令牌由 server/contact 维护），用于校验 token 并解析发布者。
_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))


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


def _row_to_dict(row) -> dict:
    return {
        "id": row["id"],
        "channel": row["channel"],
        "content": row["content"],
        "author": row["author"],
        "createdAt": row["created_at"],
    }


def is_valid_channel(channel: str) -> bool:
    return (channel or "").strip() in CHANNELS


def add_post(channel: str, content: str, author: str = "", author_username: str = "") -> dict:
    """发布一条内容到指定频道。返回新建记录。"""
    channel = (channel or "").strip()
    content = (content or "").strip()
    author = (author or "").strip()
    author_username = (author_username or "").strip()
    if not channel:
        raise ValueError("请选择发布频道")
    if channel not in CHANNELS:
        raise ValueError("无效的发布频道")
    if not content:
        raise ValueError("发布内容不能为空")

    now = _iso(datetime.now())
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO posts (channel, content, author, author_username, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (channel, content, author, author_username, now),
        )
        pid = cur.lastrowid
    return get_post(pid)


def get_post_owner(pid: int) -> str:
    """取内容发布者的账号名（判权用）；不存在或历史数据返回空串。"""
    with get_conn() as conn:
        row = conn.execute(
            "SELECT author_username FROM posts WHERE id = ?", (pid,)
        ).fetchone()
    return (row["author_username"] or "") if row is not None else ""


def list_posts(channel: str = "", limit: int = 200, page: int = 1) -> list[dict]:
    """列出已发布内容；可按频道过滤，按发布时间倒序，支持分页（page 从 1 开始）。"""
    ch = (channel or "").strip()
    limit = max(1, min(int(limit or 200), 500))
    page = max(1, int(page or 1))
    offset = (page - 1) * limit
    with get_conn() as conn:
        if ch:
            rows = conn.execute(
                "SELECT * FROM posts WHERE channel = ? "
                "ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
                (ch, limit, offset),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM posts ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
                (limit, offset),
            ).fetchall()
    return [_row_to_dict(r) for r in rows]


def count_posts(channel: str = "") -> int:
    """统计已发布内容总数；可按频道过滤。"""
    ch = (channel or "").strip()
    with get_conn() as conn:
        if ch:
            row = conn.execute("SELECT COUNT(*) FROM posts WHERE channel = ?", (ch,)).fetchone()
        else:
            row = conn.execute("SELECT COUNT(*) FROM posts").fetchone()
    return int(row[0]) if row else 0


def get_post(pid: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (pid,)).fetchone()
    return _row_to_dict(row) if row is not None else None


def delete_post(pid: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM posts WHERE id = ?", (pid,))
        return cur.rowcount > 0


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
