"""拼团（多人成团）数据存储层。

数据库文件：server/groupbuy/groupbuy.db

表结构：
- groupbuy_activities  拼团活动（关联商品 pid、拼团价、成团人数、时间窗、有效小时）
- groupbuy_orders     拼团订单（同一 group_no 的成员属于一个团；role=leader|member）

成团规则：
- 一个团由团长（leader）开团，group_no 唯一标识。
- 成员（member）加入同一 group_no。
- 当某团「已支付」人数 >= group_size 时，整团成功（success）。
- 超过 valid_hours 仍未成团，整团失败（failed，视为退款）。

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "groupbuy.db")

_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))


SCHEMA = """
CREATE TABLE IF NOT EXISTS groupbuy_activities (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    pid          TEXT NOT NULL DEFAULT '',
    title        TEXT NOT NULL DEFAULT '',
    group_price  REAL NOT NULL DEFAULT 0,
    group_size   INTEGER NOT NULL DEFAULT 2,
    total_stock  INTEGER NOT NULL DEFAULT 0,
    sold         INTEGER NOT NULL DEFAULT 0,
    start_time   TEXT NOT NULL,
    end_time     TEXT NOT NULL,
    valid_hours  REAL NOT NULL DEFAULT 24,
    enabled      INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gb_pid ON groupbuy_activities(pid);

CREATE TABLE IF NOT EXISTS groupbuy_orders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    activity_id INTEGER NOT NULL,
    group_no    TEXT NOT NULL DEFAULT '',
    username    TEXT NOT NULL DEFAULT '',
    pid         TEXT NOT NULL DEFAULT '',
    count       INTEGER NOT NULL DEFAULT 1,
    amount      REAL NOT NULL DEFAULT 0,
    role        TEXT NOT NULL DEFAULT 'leader',
    status      TEXT NOT NULL DEFAULT 'ongoing',
    expire_at   TEXT NOT NULL,
    paid_at     TEXT,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gb_order_group ON groupbuy_orders(group_no);
CREATE INDEX IF NOT EXISTS idx_gb_order_user ON groupbuy_orders(username);
CREATE INDEX IF NOT EXISTS idx_gb_order_act ON groupbuy_orders(activity_id);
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
        cur = conn.execute("SELECT COUNT(*) AS c FROM groupbuy_activities")
        if cur.fetchone()["c"] == 0:
            start = _now()
            end = _iso(datetime.now() + timedelta(days=7))
            conn.execute(
                """INSERT INTO groupbuy_activities
                   (pid, title, group_price, group_size, total_stock, sold, start_time, end_time, valid_hours, enabled, created_at)
                   VALUES (?, ?, ?, 3, 200, 0, ?, ?, 24, 1, ?)""",
                ("DEMO-GB", "示例拼团·三人成团", 199.0, start, end, _now()),
            )


# ----------------------------- 账号 / 令牌校验 -----------------------------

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
    now = _now()
    if not row["enabled"]:
        eff = "paused"
    elif now < row["start_time"]:
        eff = "upcoming"
    elif now > row["end_time"]:
        eff = "ended"
    else:
        eff = "active"
    return {
        "id": row["id"],
        "pid": row["pid"],
        "title": row["title"],
        "group_price": row["group_price"],
        "group_size": row["group_size"],
        "total_stock": row["total_stock"],
        "sold": row["sold"],
        "remaining": max(0, int(row["total_stock"]) - int(row["sold"])),
        "start_time": row["start_time"],
        "end_time": row["end_time"],
        "valid_hours": row["valid_hours"],
        "enabled": bool(row["enabled"]),
        "status": eff,
    }


def _row_to_order(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "activity_id": row["activity_id"],
        "group_no": row["group_no"],
        "username": row["username"],
        "pid": row["pid"],
        "count": row["count"],
        "amount": row["amount"],
        "role": row["role"],
        "status": row["status"],
        "expire_at": row["expire_at"],
        "paid_at": row["paid_at"],
        "created_at": row["created_at"],
    }


# ----------------------------- 查询 -----------------------------

def list_activities(status: str | None = None) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM groupbuy_activities ORDER BY start_time DESC").fetchall()
    items = [_row_to_activity(r) for r in rows]
    if status:
        items = [it for it in items if it["status"] == status]
    return items


def get_activity(aid: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM groupbuy_activities WHERE id = ?", (aid,)).fetchone()
    return _row_to_activity(row) if row else None


def get_order(oid: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM groupbuy_orders WHERE id = ?", (oid,)).fetchone()
    return _row_to_order(row) if row else None


def list_my_orders(username: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM groupbuy_orders WHERE username = ? ORDER BY id DESC", (username,)
        ).fetchall()
    return [_row_to_order(r) for r in rows]


def list_groups(activity_id: int | None = None) -> list[dict]:
    """返回进行中（未成团）的团列表，含成员与已付人数。"""
    with get_conn() as conn:
        if activity_id:
            rows = conn.execute(
                "SELECT * FROM groupbuy_orders WHERE activity_id = ? ORDER BY id DESC", (activity_id,)
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM groupbuy_orders ORDER BY id DESC").fetchall()
    orders = [_row_to_order(r) for r in rows]
    groups: dict[str, list[dict]] = {}
    for o in orders:
        groups.setdefault(o["group_no"], []).append(o)
    now = _now()
    out = []
    for gno, members in groups.items():
        # 仅展示仍有成员且未全失败的团
        if all(m["status"] == "failed" for m in members):
            continue
        paid = [m for m in members if m["status"] in ("paid", "success")]
        # 取活动成团人数
        act = members[0]
        aid = act["activity_id"]
        size = conn_size(aid)
        expire = members[0]["expire_at"]
        expired = now > expire and not all(m["status"] == "success" for m in members)
        out.append({
            "group_no": gno,
            "activity_id": aid,
            "members": members,
            "paid_count": len(paid),
            "group_size": size,
            "remaining": max(0, size - len(paid)),
            "expire_at": expire,
            "expired": expired,
            "success": all(m["status"] == "success" for m in members),
        })
    return out


def conn_size(activity_id: int) -> int:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT group_size FROM groupbuy_activities WHERE id = ?", (activity_id,)
        ).fetchone()
    return int(row["group_size"]) if row else 0


# ----------------------------- 写入（管理端） -----------------------------

def create_activity(body: dict) -> dict:
    pid = (body.get("pid") or "").strip()
    title = (body.get("title") or "").strip()
    if not title:
        raise ValueError("活动标题不能为空")
    try:
        price = float(body.get("group_price", 0) or 0)
    except (TypeError, ValueError):
        price = 0.0
    if price <= 0:
        raise ValueError("拼团价必须大于 0")
    try:
        size = int(body.get("group_size", 2) or 2)
    except (TypeError, ValueError):
        size = 2
    if size < 2:
        raise ValueError("成团人数至少 2 人")
    try:
        total = int(body.get("total_stock", 0) or 0)
    except (TypeError, ValueError):
        total = 0
    if total <= 0:
        raise ValueError("库存必须大于 0")
    try:
        valid_hours = float(body.get("valid_hours", 24) or 24)
    except (TypeError, ValueError):
        valid_hours = 24
    start = (body.get("start_time") or "").strip() or _now()
    end = (body.get("end_time") or "").strip() or _iso(datetime.now() + timedelta(days=7))
    with get_conn() as conn:
        cur = conn.execute(
            """INSERT INTO groupbuy_activities
               (pid, title, group_price, group_size, total_stock, sold, start_time, end_time, valid_hours, enabled, created_at)
               VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 1, ?)""",
            (pid, title, price, size, total, start, end, valid_hours, _now()),
        )
        aid = cur.lastrowid
        row = conn.execute("SELECT * FROM groupbuy_activities WHERE id = ?", (aid,)).fetchone()
    return _row_to_activity(row)


def restock(aid: int, count: int) -> dict | None:
    if count <= 0:
        raise ValueError("补货数量必须为正数")
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE groupbuy_activities SET total_stock = total_stock + ? WHERE id = ?", (count, aid)
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM groupbuy_activities WHERE id = ?", (aid,)).fetchone()
    return _row_to_activity(row)


def set_enabled(aid: int, enabled: bool) -> dict | None:
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE groupbuy_activities SET enabled = ? WHERE id = ?", (1 if enabled else 0, aid)
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM groupbuy_activities WHERE id = ?", (aid,)).fetchone()
    return _row_to_activity(row)


# ----------------------------- 开团 / 参团 -----------------------------

def open_group(username: str, aid: int, count: int) -> dict:
    if count < 1:
        raise ValueError("购买数量至少为 1")
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT * FROM groupbuy_activities WHERE id = ?", (aid,)).fetchone()
            if row is None:
                raise ValueError("活动不存在")
            if not row["enabled"]:
                raise ValueError("活动已暂停")
            now = _now()
            if now < row["start_time"]:
                raise ValueError("活动未开始")
            if now > row["end_time"]:
                raise ValueError("活动已结束")
            remaining = int(row["total_stock"]) - int(row["sold"])
            if remaining < count:
                raise ValueError("库存不足")
            group_no = "GB" + uuid.uuid4().hex[:10].upper()
            try:
                vh = float(row["valid_hours"])
            except (TypeError, ValueError):
                vh = 24
            expire = _iso(datetime.now() + timedelta(hours=vh))
            amount = round(float(row["group_price"]) * count, 2)
            cur = conn.execute(
                """INSERT INTO groupbuy_orders
                   (activity_id, group_no, username, pid, count, amount, role, status, expire_at, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, 'leader', 'ongoing', ?, ?)""",
                (aid, group_no, username, row["pid"], count, amount, expire, _now()),
            )
            conn.execute(
                "UPDATE groupbuy_activities SET sold = sold + ? WHERE id = ?", (count, aid)
            )
            oid = cur.lastrowid
            order = conn.execute("SELECT * FROM groupbuy_orders WHERE id = ?", (oid,)).fetchone()
        except Exception:
            conn.rollback()
            raise
    return _row_to_order(order)


def join_group(username: str, group_no: str, count: int) -> dict:
    if count < 1:
        raise ValueError("购买数量至少为 1")
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            leader = conn.execute(
                "SELECT * FROM groupbuy_orders WHERE group_no = ? AND role = 'leader'", (group_no,)
            ).fetchone()
            if leader is None:
                raise ValueError("拼团不存在")
            aid = leader["activity_id"]
            act = conn.execute("SELECT * FROM groupbuy_activities WHERE id = ?", (aid,)).fetchone()
            if act is None:
                raise ValueError("活动不存在")
            if not act["enabled"]:
                raise ValueError("活动已暂停")
            now = _now()
            if now > act["end_time"]:
                raise ValueError("活动已结束")
            if now > leader["expire_at"]:
                raise ValueError("该团已过期，请开新团")
            # 是否已参加本团
            joined = conn.execute(
                "SELECT COUNT(*) AS c FROM groupbuy_orders WHERE group_no = ? AND username = ?",
                (group_no, username),
            ).fetchone()["c"]
            if joined > 0:
                raise ValueError("你已在该团中")
            # 已支付人数
            paid = conn.execute(
                "SELECT COUNT(*) AS c FROM groupbuy_orders WHERE group_no = ? AND status IN ('paid','success')",
                (group_no,),
            ).fetchone()["c"]
            if int(paid) >= int(act["group_size"]):
                raise ValueError("该团已满员")
            remaining = int(act["total_stock"]) - int(act["sold"])
            if remaining < count:
                raise ValueError("库存不足")
            amount = round(float(act["group_price"]) * count, 2)
            cur = conn.execute(
                """INSERT INTO groupbuy_orders
                   (activity_id, group_no, username, pid, count, amount, role, status, expire_at, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, 'member', 'ongoing', ?, ?)""",
                (aid, group_no, username, act["pid"], count, amount, leader["expire_at"], _now()),
            )
            conn.execute("UPDATE groupbuy_activities SET sold = sold + ? WHERE id = ?", (count, aid))
            oid = cur.lastrowid
            order = conn.execute("SELECT * FROM groupbuy_orders WHERE id = ?", (oid,)).fetchone()
        except Exception:
            conn.rollback()
            raise
    return _row_to_order(order)


def _refresh_group(conn, group_no: str) -> None:
    """根据已支付人数刷新整团状态：满员 -> success；过期未成团 -> failed。"""
    leader = conn.execute(
        "SELECT * FROM groupbuy_orders WHERE group_no = ? AND role = 'leader'", (group_no,)
    ).fetchone()
    if leader is None:
        return
    aid = leader["activity_id"]
    act = conn.execute("SELECT group_size FROM groupbuy_activities WHERE id = ?", (aid,)).fetchone()
    size = int(act["group_size"]) if act else 0
    now = _now()
    members = conn.execute(
        "SELECT * FROM groupbuy_orders WHERE group_no = ?", (group_no,)
    ).fetchall()
    paid = [m for m in members if m["status"] in ("paid", "success")]
    expired = now > leader["expire_at"]
    if len(paid) >= size:
        for m in members:
            if m["status"] in ("paid", "success"):
                conn.execute("UPDATE groupbuy_orders SET status = 'success' WHERE id = ?", (m["id"],))
    elif expired:
        for m in members:
            if m["status"] in ("ongoing", "paid"):
                conn.execute("UPDATE groupbuy_orders SET status = 'failed' WHERE id = ?", (m["id"],))


def pay_order(oid: int, username: str) -> dict | None:
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT * FROM groupbuy_orders WHERE id = ? AND username = ?", (oid, username)
            ).fetchone()
            if row is None:
                return None
            if row["status"] != "ongoing":
                order = conn.execute("SELECT * FROM groupbuy_orders WHERE id = ?", (oid,)).fetchone()
                return _row_to_order(order)
            conn.execute(
                "UPDATE groupbuy_orders SET status = 'paid', paid_at = ? WHERE id = ?",
                (_now(), oid),
            )
            _refresh_group(conn, row["group_no"])
            order = conn.execute("SELECT * FROM groupbuy_orders WHERE id = ?", (oid,)).fetchone()
        except Exception:
            conn.rollback()
            raise
    return _row_to_order(order)


def cancel_order(oid: int, username: str) -> dict | None:
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT * FROM groupbuy_orders WHERE id = ? AND username = ?", (oid, username)
            ).fetchone()
            if row is None or row["status"] not in ("ongoing", "paid"):
                return None
            conn.execute(
                "UPDATE groupbuy_orders SET status = 'cancelled' WHERE id = ?", (oid,)
            )
            conn.execute(
                "UPDATE groupbuy_activities SET sold = MAX(0, sold - ?) WHERE id = ?",
                (row["count"], row["activity_id"]),
            )
            _refresh_group(conn, row["group_no"])
            order = conn.execute("SELECT * FROM groupbuy_orders WHERE id = ?", (oid,)).fetchone()
        except Exception:
            conn.rollback()
            raise
    return _row_to_order(order)


if __name__ == "__main__":
    init_db()
    print("数据库已初始化：", DB_PATH)
