"""商品评价 / 晒单数据的 SQLite 存储层。

数据库文件：server/review/review.db

表结构：
- reviews  商品评价（按 pid 归属商品，owner 标记评价人）

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "review.db")

_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS reviews (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    pid         TEXT NOT NULL DEFAULT '',
    owner       TEXT NOT NULL DEFAULT '',
    nickname    TEXT NOT NULL DEFAULT '',
    rating      INTEGER NOT NULL DEFAULT 5,
    content     TEXT NOT NULL DEFAULT '',
    images      TEXT NOT NULL DEFAULT '[]',
    anonymous   INTEGER NOT NULL DEFAULT 0,
    merchant_reply      TEXT NOT NULL DEFAULT '',
    merchant_reply_at   TEXT NOT NULL DEFAULT '',
    replied     INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reviews_pid ON reviews(pid);
CREATE INDEX IF NOT EXISTS idx_reviews_owner ON reviews(owner);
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
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(reviews)").fetchall()]
        for col, ddl in (
            ("merchant_reply", "TEXT NOT NULL DEFAULT ''"),
            ("merchant_reply_at", "TEXT NOT NULL DEFAULT ''"),
            ("replied", "INTEGER NOT NULL DEFAULT 0"),
        ):
            if col not in cols:
                conn.execute(f"ALTER TABLE reviews ADD COLUMN {col} {ddl}")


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


def _row_to_review(row: sqlite3.Row) -> dict:
    try:
        images = json.loads(row["images"]) if row["images"] else []
    except (ValueError, TypeError):
        images = []
    return {
        "id": row["id"],
        "pid": row["pid"],
        "nickname": "匿名用户" if row["anonymous"] else (row["nickname"] or row["owner"]),
        "rating": row["rating"],
        "content": row["content"],
        "images": images,
        "anonymous": bool(row["anonymous"]),
        "merchant_reply": row["merchant_reply"] or "",
        "merchant_reply_at": row["merchant_reply_at"] or "",
        "replied": bool(row["replied"]),
        "created_at": row["created_at"],
    }


def list_all_reviews(page: int = 1, limit: int = 50, pid: str = "", rating: int = 0,
                     keyword: str = "", replied: str = "") -> dict:
    """管理员：列出全部评价（可按商品编号 / 星级 / 关键字 / 是否已回复过滤、分页）。"""
    page = max(1, page)
    limit = min(max(1, limit), 200)
    offset = (page - 1) * limit
    where = []
    params: list = []
    if pid:
        where.append("pid = ?")
        params.append(pid)
    if rating:
        where.append("rating = ?")
        params.append(rating)
    keyword = (keyword or "").strip()
    if keyword:
        like = "%" + keyword + "%"
        where.append("(content LIKE ? OR nickname LIKE ? OR owner LIKE ? OR pid LIKE ?)")
        params.extend([like, like, like, like])
    if replied == "1":
        where.append("replied = 1")
    elif replied == "0":
        where.append("(replied = 0 OR replied IS NULL)")
    clause = (" WHERE " + " AND ".join(where)) if where else ""
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM reviews" + clause, params).fetchone()["c"]
        rows = conn.execute(
            "SELECT * FROM reviews" + clause + " ORDER BY id DESC LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
    return {"list": [_row_to_review(r) for r in rows], "total": total, "page": page, "limit": limit}


def delete_review(rid: int) -> bool:
    """管理员：删除一条评价。"""
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM reviews WHERE id = ?", (rid,))
        return cur.rowcount > 0


def list_reviews(pid: str, page: int = 1, limit: int = 50) -> dict:
    page = max(1, page)
    limit = min(max(1, limit), 200)
    offset = (page - 1) * limit
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM reviews WHERE pid = ?", (pid,)).fetchone()["c"]
        rows = conn.execute(
            "SELECT * FROM reviews WHERE pid = ? ORDER BY id DESC LIMIT ? OFFSET ?",
            (pid, limit, offset),
        ).fetchall()
    return {"list": [_row_to_review(r) for r in rows], "total": total, "page": page, "limit": limit}


def get_admin_stats() -> dict:
    """管理员：全站评价概览（总数 / 均分 / 星级分布 / 回复情况）。"""
    with get_conn() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS c, COALESCE(AVG(rating),0) AS avg FROM reviews"
        ).fetchone()
        dist_rows = conn.execute(
            "SELECT rating, COUNT(*) AS c FROM reviews GROUP BY rating"
        ).fetchall()
        replied = conn.execute(
            "SELECT COUNT(*) AS c FROM reviews WHERE replied = 1"
        ).fetchone()["c"]
        with_images = conn.execute(
            "SELECT COUNT(*) AS c FROM reviews WHERE images IS NOT NULL AND images != '' AND images != '[]'"
        ).fetchone()["c"]
    total = int(row["c"] or 0)
    dist = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0}
    for r in dist_rows:
        dist[int(r["rating"])] = int(r["c"] or 0)
    good = dist[4] + dist[5]
    return {
        "total": total,
        "avg": round(float(row["avg"] or 0), 1),
        "distribution": dist,
        "replied": int(replied or 0),
        "pendingReply": max(0, total - int(replied or 0)),
        "withImages": int(with_images or 0),
        "goodRate": round(good / total * 100, 1) if total else 0.0,
    }


def get_stats(pid: str) -> dict:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS c, COALESCE(AVG(rating),0) AS avg FROM reviews WHERE pid = ?", (pid,)
        ).fetchone()
    count = row["c"] if row else 0
    avg = float(row["avg"]) if row else 0.0
    # 各星级分布
    dist = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0}
    with get_conn() as conn:
        rows = conn.execute("SELECT rating, COUNT(*) AS c FROM reviews WHERE pid = ? GROUP BY rating", (pid,)).fetchall()
    for r in rows:
        dist[int(r["rating"])] = r["c"]
    return {"count": count, "avg": round(avg, 1), "distribution": dist}


def add_review(owner: str, data: dict) -> dict:
    now = _iso(datetime.now())
    pid = (data.get("pid") or "").strip()
    if not pid:
        raise ValueError("缺少商品编号")
    content = (data.get("content") or "").strip()
    try:
        rating = int(data.get("rating", 5))
    except (TypeError, ValueError):
        rating = 5
    rating = max(1, min(5, rating))
    images = data.get("images") or []
    if isinstance(images, list):
        images = json.dumps(images, ensure_ascii=False)
    anonymous = 1 if data.get("anonymous") else 0
    nickname = (data.get("nickname") or "")
    with get_conn() as conn:
        cur = conn.execute(
            """INSERT INTO reviews (pid, owner, nickname, rating, content, images, anonymous, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (pid, owner, nickname, rating, content, images, anonymous, now),
        )
        rid = cur.lastrowid
        row = conn.execute("SELECT * FROM reviews WHERE id = ?", (rid,)).fetchone()
    return _row_to_review(row)


def list_my_reviews(owner: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM reviews WHERE owner = ? ORDER BY id DESC", (owner,)
        ).fetchall()
    return [_row_to_review(r) for r in rows]


def reply_review(rid: int, content: str) -> dict | None:
    """商家 / 客服对某条评价进行回复（覆盖式，可二次编辑）。返回更新后的评价；不存在返回 None。"""
    content = (content or "").strip()
    if not content:
        raise ValueError("回复内容不能为空")
    now = _iso(datetime.now())
    with get_conn() as conn:
        row = conn.execute("SELECT id FROM reviews WHERE id = ?", (rid,)).fetchone()
        if row is None:
            return None
        conn.execute(
            "UPDATE reviews SET merchant_reply = ?, merchant_reply_at = ?, replied = 1 WHERE id = ?",
            (content, now, rid),
        )
        new_row = conn.execute("SELECT * FROM reviews WHERE id = ?", (rid,)).fetchone()
    return _row_to_review(new_row)


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
