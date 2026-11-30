"""直播（品牌直播带货）数据存储层。

数据库文件：server/live/live.db

表结构：
- live_rooms      直播间（标题、主播、封面、状态 live/upcoming/ended、时间窗、推荐商品 pid、推流/播放地址）
- live_products   直播商品（直播间挂载的商品清单）
- live_views      观看记录（统计在线人数，enter 记一次、leave 减一次）

说明：直播流地址（push_url / play_url）由管理端在创建/开播时填入，
本项目为演示，前端仅展示房间信息与商品，真实推流可对接微信直播组件 / 自建 RTMP。

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "live.db")

_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))


SCHEMA = """
CREATE TABLE IF NOT EXISTS live_rooms (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    title        TEXT NOT NULL DEFAULT '',
    anchor       TEXT NOT NULL DEFAULT '',
    cover        TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL DEFAULT 'upcoming',
    start_time   TEXT NOT NULL,
    end_time     TEXT NOT NULL,
    pid          TEXT NOT NULL DEFAULT '',
    push_url     TEXT NOT NULL DEFAULT '',
    play_url     TEXT NOT NULL DEFAULT '',
    viewers      INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_status ON live_rooms(status);

CREATE TABLE IF NOT EXISTS live_products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id     INTEGER NOT NULL,
    pid         TEXT NOT NULL DEFAULT '',
    title       TEXT NOT NULL DEFAULT '',
    price       REAL NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_prod_room ON live_products(room_id);

CREATE TABLE IF NOT EXISTS live_views (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id     INTEGER NOT NULL,
    username    TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_view_room ON live_views(room_id);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _now() -> str:
    return _iso(datetime.now())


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
        cur = conn.execute("SELECT COUNT(*) AS c FROM live_rooms")
        if cur.fetchone()["c"] == 0:
            start = _now()
            end = _iso(datetime.fromtimestamp(datetime.now().timestamp() + 2 * 3600))
            conn.execute(
                """INSERT INTO live_rooms (title, anchor, cover, status, start_time, end_time, pid, push_url, play_url, viewers, created_at)
                   VALUES (?, ?, '', 'upcoming', ?, ?, 'DEMO-LIVE', '', '', 0, ?)""",
                ("示例直播·新品首发", "HENCH 官方主播", start, end, _now()),
            )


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


def _row_to_room(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "title": row["title"],
        "anchor": row["anchor"],
        "cover": row["cover"],
        "status": row["status"],
        "start_time": row["start_time"],
        "end_time": row["end_time"],
        "pid": row["pid"],
        "push_url": row["push_url"],
        "play_url": row["play_url"],
        "viewers": row["viewers"],
        "created_at": row["created_at"],
    }


def _row_to_product(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "room_id": row["room_id"],
        "pid": row["pid"],
        "title": row["title"],
        "price": row["price"],
        "created_at": row["created_at"],
    }


# ----------------------------- 查询 -----------------------------

def list_rooms(status: str | None = None) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM live_rooms ORDER BY status='live' DESC, start_time DESC").fetchall()
    items = [_row_to_room(r) for r in rows]
    if status:
        items = [it for it in items if it["status"] == status]
    return items


def get_room(rid: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM live_rooms WHERE id = ?", (rid,)).fetchone()
    return _row_to_room(row) if row else None


def list_products(rid: int) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM live_products WHERE room_id = ? ORDER BY id ASC", (rid,)
        ).fetchall()
    return [_row_to_product(r) for r in rows]


# ----------------------------- 写入（管理端） -----------------------------

def create_room(body: dict) -> dict:
    title = (body.get("title") or "").strip()
    if not title:
        raise ValueError("直播标题不能为空")
    anchor = (body.get("anchor") or "").strip()
    start = (body.get("start_time") or "").strip() or _now()
    end = (body.get("end_time") or "").strip() or _iso(
        datetime.fromtimestamp(datetime.now().timestamp() + 2 * 3600))
    with get_conn() as conn:
        cur = conn.execute(
            """INSERT INTO live_rooms (title, anchor, cover, status, start_time, end_time, pid, push_url, play_url, viewers, created_at)
               VALUES (?, ?, ?, 'upcoming', ?, ?, ?, ?, ?, 0, ?)""",
            (title, anchor, (body.get("cover") or "").strip(), start, end,
             (body.get("pid") or "").strip(), (body.get("push_url") or "").strip(),
             (body.get("play_url") or "").strip(), _now()),
        )
        row = conn.execute("SELECT * FROM live_rooms WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_room(row)


def update_room(rid: int, body: dict) -> dict | None:
    """编辑直播间基础信息（标题 / 主播 / 封面 / 计划时间 / 推流与播放地址）。"""
    fields, params = [], []
    mapping = {
        "title": "title", "anchor": "anchor", "cover": "cover",
        "start_time": "start_time", "end_time": "end_time", "pid": "pid",
        "push_url": "push_url", "play_url": "play_url",
    }
    for key, col in mapping.items():
        if key in body and body.get(key) is not None:
            value = body.get(key)
            fields.append(col + " = ?")
            params.append(str(value).strip())
    if not fields:
        return get_room(rid)
    if "title" in body and not str(body.get("title") or "").strip():
        raise ValueError("直播标题不能为空")
    params.append(rid)
    with get_conn() as conn:
        cur = conn.execute("UPDATE live_rooms SET " + ", ".join(fields) + " WHERE id = ?", params)
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM live_rooms WHERE id = ?", (rid,)).fetchone()
    return _row_to_room(row)


def set_status(rid: int, status: str) -> dict | None:
    if status not in ("upcoming", "live", "ended"):
        raise ValueError("非法状态")
    with get_conn() as conn:
        cur = conn.execute("UPDATE live_rooms SET status = ? WHERE id = ?", (status, rid))
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM live_rooms WHERE id = ?", (rid,)).fetchone()
    return _row_to_room(row)


def add_product(rid: int, body: dict) -> dict:
    pid = (body.get("pid") or "").strip()
    title = (body.get("title") or "").strip()
    if not pid or not title:
        raise ValueError("缺少商品编号或标题")
    try:
        price = float(body.get("price", 0) or 0)
    except (TypeError, ValueError):
        price = 0.0
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO live_products (room_id, pid, title, price, created_at) VALUES (?, ?, ?, ?, ?)",
            (rid, pid, title, price, _now()),
        )
        row = conn.execute("SELECT * FROM live_products WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_product(row)


def remove_product(pid: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM live_products WHERE id = ?", (pid,))
    return cur.rowcount > 0


# ----------------------------- 观看人数（用户） -----------------------------

def enter(rid: int, username: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM live_rooms WHERE id = ?", (rid,)).fetchone()
        if row is None:
            return None
        # 同一用户重复进入不重复计数，否则 leave 只减 1 会让 viewers 永久虚高
        had = conn.execute(
            "SELECT 1 FROM live_views WHERE room_id = ? AND username = ?", (rid, username)
        ).fetchone()
        if not had:
            conn.execute(
                "INSERT INTO live_views (room_id, username, created_at) VALUES (?, ?, ?)",
                (rid, username, _now()),
            )
            conn.execute("UPDATE live_rooms SET viewers = viewers + 1 WHERE id = ?", (rid,))
        row = conn.execute("SELECT * FROM live_rooms WHERE id = ?", (rid,)).fetchone()
    return _row_to_room(row)


def leave(rid: int, username: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM live_rooms WHERE id = ?", (rid,)).fetchone()
        if row is None:
            return None
        # 按实际删除的进入记录数回减，避免重复进入后只减 1 造成人数虚高
        cur = conn.execute(
            "DELETE FROM live_views WHERE room_id = ? AND username = ?", (rid, username)
        )
        if cur.rowcount > 0:
            conn.execute(
                "UPDATE live_rooms SET viewers = MAX(0, viewers - ?) WHERE id = ?",
                (cur.rowcount, rid),
            )
        row = conn.execute("SELECT * FROM live_rooms WHERE id = ?", (rid,)).fetchone()
    return _row_to_room(row)


if __name__ == "__main__":
    init_db()
    print("数据库已初始化：", DB_PATH)
