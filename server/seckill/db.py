"""秒杀（限时抢购）数据存储层。

数据库文件：server/seckill/seckill.db

表结构：
- seckill_activities  秒杀活动（关联商品 pid、秒杀价、库存、时间窗、每人限购）
- seckill_orders     秒杀订单（用户抢购记录，pending -> paid）

设计要点：
- 库存扣减在单个 BEGIN IMMEDIATE 事务内完成，避免并发超卖。
- 活动状态（upcoming / active / ended）按 start_time / end_time 实时推算，
  管理员可额外用 enabled 字段暂停。

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "seckill.db")

# 共享用户库（账号 / 令牌由 server/contact 维护），用于校验 token 并解析 owner。
_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))


SCHEMA = """
CREATE TABLE IF NOT EXISTS seckill_activities (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    pid          TEXT NOT NULL DEFAULT '',
    title        TEXT NOT NULL DEFAULT '',
    seckill_price REAL NOT NULL DEFAULT 0,
    total_stock  INTEGER NOT NULL DEFAULT 0,
    sold         INTEGER NOT NULL DEFAULT 0,
    per_limit    INTEGER NOT NULL DEFAULT 1,
    start_time   TEXT NOT NULL,
    end_time     TEXT NOT NULL,
    enabled      INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sk_pid ON seckill_activities(pid);

CREATE TABLE IF NOT EXISTS seckill_orders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    activity_id INTEGER NOT NULL,
    username    TEXT NOT NULL DEFAULT '',
    pid         TEXT NOT NULL DEFAULT '',
    count       INTEGER NOT NULL DEFAULT 1,
    amount      REAL NOT NULL DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'pending',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sk_order_user ON seckill_orders(username);
CREATE INDEX IF NOT EXISTS idx_sk_order_act ON seckill_orders(activity_id);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _now() -> str:
    return _iso(datetime.now())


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
        # 首次运行灌入一条示例活动，方便前端联调
        cur = conn.execute("SELECT COUNT(*) AS c FROM seckill_activities")
        if cur.fetchone()["c"] == 0:
            start = _now()
            end = _iso(datetime.fromtimestamp(datetime.now().timestamp() + 7 * 86400))
            conn.execute(
                """INSERT INTO seckill_activities
                   (pid, title, seckill_price, total_stock, sold, per_limit, start_time, end_time, enabled, created_at)
                   VALUES (?, ?, ?, ?, 0, ?, ?, ?, 1, ?)""",
                ("DEMO-SK", "示例秒杀·HENCH 联名款", 99.0, 100, 2, start, end, _now()),
            )


# ----------------------------- 账号 / 令牌校验（读取共享库） -----------------------------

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


def _row_to_activity(row: sqlite3.Row) -> dict:
    start = row["start_time"]
    end = row["end_time"]
    now = _now()
    if not row["enabled"]:
        eff = "paused"
    elif now < start:
        eff = "upcoming"
    elif now > end:
        eff = "ended"
    else:
        eff = "active"
    remaining = max(0, int(row["total_stock"]) - int(row["sold"]))
    return {
        "id": row["id"],
        "pid": row["pid"],
        "title": row["title"],
        "seckill_price": row["seckill_price"],
        "total_stock": row["total_stock"],
        "sold": row["sold"],
        "remaining": remaining,
        "per_limit": row["per_limit"],
        "start_time": start,
        "end_time": end,
        "enabled": bool(row["enabled"]),
        "status": eff,
        "progress": round(int(row["sold"]) / int(row["total_stock"]) * 100, 1) if int(row["total_stock"]) > 0 else 100,
    }


def _row_to_order(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "activity_id": row["activity_id"],
        "username": row["username"],
        "pid": row["pid"],
        "count": row["count"],
        "amount": row["amount"],
        "status": row["status"],
        "created_at": row["created_at"],
    }


# ----------------------------- 查询 -----------------------------

def list_activities(status: str | None = None) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM seckill_activities ORDER BY start_time DESC"
        ).fetchall()
    items = [_row_to_activity(r) for r in rows]
    if status:
        items = [it for it in items if it["status"] == status]
    return items


def get_activity(aid: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM seckill_activities WHERE id = ?", (aid,)
        ).fetchone()
    return _row_to_activity(row) if row else None


def get_order(oid: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM seckill_orders WHERE id = ?", (oid,)).fetchone()
    return _row_to_order(row) if row else None


def list_my_orders(username: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM seckill_orders WHERE username = ? ORDER BY id DESC", (username,)
        ).fetchall()
    return [_row_to_order(r) for r in rows]


# ----------------------------- 写入（管理端） -----------------------------

def create_activity(body: dict) -> dict:
    pid = (body.get("pid") or "").strip()
    title = (body.get("title") or "").strip()
    if not title:
        raise ValueError("活动标题不能为空")
    try:
        price = float(body.get("seckill_price", 0) or 0)
    except (TypeError, ValueError):
        price = 0.0
    if price <= 0:
        raise ValueError("秒杀价必须大于 0")
    try:
        total = int(body.get("total_stock", 0) or 0)
    except (TypeError, ValueError):
        total = 0
    if total <= 0:
        raise ValueError("库存必须大于 0")
    try:
        per_limit = int(body.get("per_limit", 1) or 1)
    except (TypeError, ValueError):
        per_limit = 1
    if per_limit < 1:
        per_limit = 1
    start = (body.get("start_time") or "").strip() or _now()
    end = (body.get("end_time") or "").strip() or _iso(
        datetime.fromtimestamp(datetime.now().timestamp() + 7 * 86400))
    with get_conn() as conn:
        cur = conn.execute(
            """INSERT INTO seckill_activities
               (pid, title, seckill_price, total_stock, sold, per_limit, start_time, end_time, enabled, created_at)
               VALUES (?, ?, ?, ?, 0, ?, ?, ?, 1, ?)""",
            (pid, title, price, total, per_limit, start, end, _now()),
        )
        aid = cur.lastrowid
        row = conn.execute("SELECT * FROM seckill_activities WHERE id = ?", (aid,)).fetchone()
    return _row_to_activity(row)


def restock(aid: int, count: int) -> dict | None:
    if count <= 0:
        raise ValueError("补货数量必须为正数")
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE seckill_activities SET total_stock = total_stock + ? WHERE id = ?",
            (count, aid),
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM seckill_activities WHERE id = ?", (aid,)).fetchone()
    return _row_to_activity(row)


def set_enabled(aid: int, enabled: bool) -> dict | None:
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE seckill_activities SET enabled = ? WHERE id = ?",
            (1 if enabled else 0, aid),
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM seckill_activities WHERE id = ?", (aid,)).fetchone()
    return _row_to_activity(row)


# ----------------------------- 抢购（核心：原子扣减） -----------------------------

def grab(username: str, aid: int, count: int) -> dict:
    """原子抢购：在 BEGIN IMMEDIATE 事务内校验并扣减库存，防超卖。"""
    if count < 1:
        raise ValueError("购买数量至少为 1")
    with get_conn() as conn:
        # 以独占事务开始，锁住数据库连接，避免并发超卖
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT * FROM seckill_activities WHERE id = ?", (aid,)
            ).fetchone()
            if row is None:
                raise ValueError("活动不存在")
            if not row["enabled"]:
                raise ValueError("活动已暂停")
            now = _now()
            if now < row["start_time"]:
                raise ValueError("活动未开始")
            if now > row["end_time"]:
                raise ValueError("活动已结束")
            per_limit = int(row["per_limit"])
            if count > per_limit:
                raise ValueError("超过每人限购（%d 件）" % per_limit)
            # 已购数量
            bought = conn.execute(
                "SELECT COALESCE(SUM(count),0) AS s FROM seckill_orders WHERE activity_id = ? AND username = ? AND status != 'cancelled'",
                (aid, username),
            ).fetchone()["s"]
            if int(bought) + count > per_limit:
                raise ValueError("超过每人限购（%d 件）" % per_limit)
            remaining = int(row["total_stock"]) - int(row["sold"])
            if remaining < count:
                raise ValueError("已抢光")
            amount = round(float(row["seckill_price"]) * count, 2)
            cur = conn.execute(
                """INSERT INTO seckill_orders (activity_id, username, pid, count, amount, status, created_at)
                   VALUES (?, ?, ?, ?, ?, 'pending', ?)""",
                (aid, username, row["pid"], count, amount, _now()),
            )
            conn.execute(
                "UPDATE seckill_activities SET sold = sold + ? WHERE id = ?",
                (count, aid),
            )
            oid = cur.lastrowid
            order = conn.execute("SELECT * FROM seckill_orders WHERE id = ?", (oid,)).fetchone()
        except Exception:
            conn.rollback()
            raise
    return _row_to_order(order)


def pay_order(oid: int, username: str) -> dict | None:
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT * FROM seckill_orders WHERE id = ? AND username = ?", (oid, username)
            ).fetchone()
            if row is None:
                return None
            if row["status"] != "pending":
                return _row_to_order(row)
            cur = conn.execute(
                "UPDATE seckill_orders SET status = 'paid' WHERE id = ? AND status = 'pending'",
                (oid,),
            )
            if cur.rowcount != 1:
                conn.rollback()
                return None
            order = conn.execute("SELECT * FROM seckill_orders WHERE id = ?", (oid,)).fetchone()
        except Exception:
            conn.rollback()
            raise
    return _row_to_order(order)


def cancel_order(oid: int, username: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM seckill_orders WHERE id = ? AND username = ?", (oid, username)
        ).fetchone()
        if row is None or row["status"] != "pending":
            return None
        conn.execute(
            "UPDATE seckill_orders SET status = 'cancelled' WHERE id = ?", (oid,)
        )
        # 释放库存
        conn.execute(
            "UPDATE seckill_activities SET sold = MAX(0, sold - ?) WHERE id = ?",
            (row["count"], row["activity_id"]),
        )
        order = conn.execute("SELECT * FROM seckill_orders WHERE id = ?", (oid,)).fetchone()
    return _row_to_order(order)


if __name__ == "__main__":
    init_db()
    print("数据库已初始化：", DB_PATH)
