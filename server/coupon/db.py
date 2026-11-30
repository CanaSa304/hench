"""优惠券 / 促销引擎数据的 SQLite 存储层。

数据库文件：server/coupon/coupon.db

表结构：
- coupons        优惠券模板（满减 / 折扣 / 立减，含门槛、总量、有效期）
- user_coupons  用户领取记录（owner + coupon_code，标记是否已使用）

单独运行可初始化并写入示例优惠券：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "coupon.db")

_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS coupons (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    code         TEXT NOT NULL UNIQUE,
    title        TEXT NOT NULL DEFAULT '',
    type         TEXT NOT NULL DEFAULT 'full_reduce',   -- full_reduce(满减) / discount(折扣) / fixed(立减)
    threshold    REAL NOT NULL DEFAULT 0,               -- 使用门槛（order_amount >= threshold）
    value        REAL NOT NULL DEFAULT 0,               -- 满减/立减金额 或 折扣率(0.9 表示 9 折)
    total        INTEGER NOT NULL DEFAULT 0,            -- 发放总量
    claimed      INTEGER NOT NULL DEFAULT 0,            -- 已领取数量
    per_user     INTEGER NOT NULL DEFAULT 1,           -- 每人限领
    max_discount REAL NOT NULL DEFAULT 0,               -- 折扣券封顶（0 表示不封顶）
    start_at     TEXT NOT NULL DEFAULT '',
    end_at       TEXT NOT NULL DEFAULT '',
    active       INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_coupons_active ON coupons(active);

CREATE TABLE IF NOT EXISTS user_coupons (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    owner        TEXT NOT NULL DEFAULT '',
    coupon_code  TEXT NOT NULL DEFAULT '',
    used         INTEGER NOT NULL DEFAULT 0,
    claimed_at   TEXT NOT NULL,
    used_at      TEXT NOT NULL DEFAULT '',
    UNIQUE (owner, coupon_code)
);

CREATE INDEX IF NOT EXISTS idx_user_coupons_owner ON user_coupons(owner);

-- 已退回优惠券的订单（退款 / 取消幂等标记，避免重复把券置为未使用）
CREATE TABLE IF NOT EXISTS coupon_restores (
    order_no    TEXT PRIMARY KEY,
    owner       TEXT NOT NULL,
    code        TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _now() -> datetime:
    return datetime.now()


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
    seed()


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


# ----------------------------- 示例优惠券 -----------------------------

_SEED = [
    {"code": "WELCOME20", "title": "新人立减 20 元", "type": "fixed", "threshold": 0, "value": 20,
     "total": 9999, "per_user": 1, "max_discount": 0},
    {"code": "FULL500_50", "title": "满 500 减 50", "type": "full_reduce", "threshold": 500, "value": 50,
     "total": 1000, "per_user": 2, "max_discount": 0},
    {"code": "FULL1000_120", "title": "满 1000 减 120", "type": "full_reduce", "threshold": 1000, "value": 120,
     "total": 500, "per_user": 1, "max_discount": 0},
    {"code": "DISCOUNT90", "title": "全场 9 折（封顶 200）", "type": "discount", "threshold": 0, "value": 0.9,
     "total": 2000, "per_user": 1, "max_discount": 200},
]


def seed() -> None:
    now = _iso(_now())
    with get_conn() as conn:
        for c in _SEED:
            if conn.execute("SELECT 1 FROM coupons WHERE code = ?", (c["code"],)).fetchone():
                continue
            conn.execute(
                """INSERT INTO coupons (code, title, type, threshold, value, total, claimed, per_user, max_discount, start_at, end_at, active, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, '', '', 1, ?)""",
                (c["code"], c["title"], c["type"], c["threshold"], c["value"], c["total"],
                 c["per_user"], c["max_discount"], now),
            )


# ----------------------------- 映射 -----------------------------

def _row_to_coupon(row: sqlite3.Row) -> dict:
    return {
        "code": row["code"],
        "title": row["title"],
        "type": row["type"],
        "threshold": row["threshold"],
        "value": row["value"],
        "total": row["total"],
        "claimed": row["claimed"],
        "per_user": row["per_user"],
        "max_discount": row["max_discount"],
        "start_at": row["start_at"],
        "end_at": row["end_at"],
        "active": bool(row["active"]),
    }


# ----------------------------- 查询 -----------------------------

def list_active_coupons() -> list[dict]:
    now = _iso(_now())
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT * FROM coupons
               WHERE active = 1 AND (total = 0 OR claimed < total)
                 AND (start_at = '' OR start_at <= ?)
                 AND (end_at = '' OR end_at >= ?)
               ORDER BY id ASC""",
            (now, now),
        ).fetchall()
    return [_row_to_coupon(r) for r in rows]


def list_all_coupons() -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM coupons ORDER BY id ASC").fetchall()
    return [_row_to_coupon(r) for r in rows]


def get_coupon(code: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM coupons WHERE code = ?", (code,)).fetchone()
    return _row_to_coupon(row) if row else None


def list_my_coupons(owner: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT c.code, c.title, c.type, c.threshold, c.value, c.max_discount,
                      u.used, u.claimed_at, u.used_at
               FROM user_coupons u JOIN coupons c ON c.code = u.coupon_code
               WHERE u.owner = ? ORDER BY u.claimed_at DESC""",
            (owner,),
        ).fetchall()
    return [{
        "code": r["code"], "title": r["title"], "type": r["type"],
        "threshold": r["threshold"], "value": r["value"], "max_discount": r["max_discount"],
        "used": bool(r["used"]), "claimed_at": r["claimed_at"], "used_at": r["used_at"],
    } for r in rows]


def user_claimed_count(owner: str, code: str) -> int:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS c FROM user_coupons WHERE owner = ? AND coupon_code = ?",
            (owner, code),
        ).fetchone()
    return row["c"] if row else 0


def claim_coupon(owner: str, code: str) -> dict:
    now = _iso(_now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM coupons WHERE code = ?", (code,)).fetchone()
        if row is None:
            raise ValueError("优惠券不存在")
        if not row["active"]:
            raise ValueError("优惠券已停用")
        if row["start_at"] and now < row["start_at"]:
            raise ValueError("优惠券尚未开始领取")
        if row["end_at"] and now > row["end_at"]:
            raise ValueError("优惠券已过期")
        if row["total"] and row["claimed"] >= row["total"]:
            raise ValueError("优惠券已抢光")
        owned = conn.execute(
            "SELECT COUNT(*) AS c FROM user_coupons WHERE owner = ? AND coupon_code = ?",
            (owner, code),
        ).fetchone()["c"]
        if owned >= row["per_user"]:
            raise ValueError("已超过领取上限")
        cur = conn.execute(
            """INSERT OR IGNORE INTO user_coupons (owner, coupon_code, used, claimed_at, used_at)
               VALUES (?, ?, 0, ?, '')""",
            (owner, code, now),
        )
        # 唯一约束导致 INSERT 被忽略时不能虚耗发放量
        if cur.rowcount == 1:
            conn.execute("UPDATE coupons SET claimed = claimed + 1 WHERE code = ?", (code,))
        row = conn.execute("SELECT * FROM coupons WHERE code = ?", (code,)).fetchone()
    return _row_to_coupon(row)


def mark_used(owner: str, code: str) -> None:
    now = _iso(_now())
    with get_conn() as conn:
        conn.execute(
            "UPDATE user_coupons SET used = 1, used_at = ? WHERE owner = ? AND coupon_code = ?",
            (now, owner, code),
        )


def use_coupon(owner: str, code: str) -> dict:
    """核销优惠券（下单后调用）。

    原子地把 used 从 0 改为 1，重复/并发核销只会成功一次；
    未领取、已使用、未生效或已过期一律抛 ValueError。
    """
    code = (code or "").strip().upper()
    if not code:
        raise ValueError("缺少优惠券编码")
    now = _iso(_now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM coupons WHERE code = ?", (code,)).fetchone()
        if row is None:
            raise ValueError("优惠券不存在")
        if not row["active"]:
            raise ValueError("优惠券已停用")
        if row["start_at"] and now < row["start_at"]:
            raise ValueError("优惠券尚未生效")
        if row["end_at"] and now > row["end_at"]:
            raise ValueError("优惠券已过期")
        cur = conn.execute(
            """UPDATE user_coupons SET used = 1, used_at = ?
               WHERE owner = ? AND coupon_code = ? AND used = 0""",
            (now, owner, code),
        )
        if cur.rowcount == 0:
            raise ValueError("优惠券未领取或已被使用")
    return {"code": code, "used": True, "used_at": now}


def restore_coupon(owner: str, code: str, order_no: str) -> dict:
    """订单退款 / 取消后把已核销的优惠券退回为未使用（按订单号幂等）。"""
    code = (code or "").strip().upper()
    order_no = (order_no or "").strip()
    if not code or not owner or not order_no:
        raise ValueError("缺少优惠券编码、账号或订单号")
    now = _iso(_now())
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            if conn.execute(
                "SELECT 1 FROM coupon_restores WHERE order_no = ?", (order_no,)
            ).fetchone():
                return {"restored": False, "reason": "already_restored", "code": code}
            cur = conn.execute(
                "UPDATE user_coupons SET used = 0, used_at = '' "
                "WHERE owner = ? AND coupon_code = ? AND used = 1",
                (owner, code),
            )
            conn.execute(
                "INSERT OR IGNORE INTO coupon_restores (order_no, owner, code, created_at) "
                "VALUES (?, ?, ?, ?)", (order_no, owner, code, now),
            )
        except Exception:
            conn.rollback()
            raise
    return {"restored": cur.rowcount > 0, "code": code,
            "reason": "" if cur.rowcount else "not_used"}


# ----------------------------- 促销引擎：计算优惠金额 -----------------------------

def compute_discount(code: str, owner: str, order_amount: float) -> dict:
    """校验优惠券并返回可减免金额。

    返回 { valid, discount, title, reason }
    """
    coupon = get_coupon(code)
    if coupon is None:
        return {"valid": False, "discount": 0, "title": "", "reason": "优惠券不存在"}
    if not coupon["active"]:
        return {"valid": False, "discount": 0, "title": coupon["title"], "reason": "优惠券已停用"}
    now = _iso(_now())
    if coupon["start_at"] and now < coupon["start_at"]:
        return {"valid": False, "discount": 0, "title": coupon["title"], "reason": "优惠券尚未生效"}
    if coupon["end_at"] and now > coupon["end_at"]:
        return {"valid": False, "discount": 0, "title": coupon["title"], "reason": "优惠券已过期"}
    with get_conn() as conn:
        uc = conn.execute(
            "SELECT used FROM user_coupons WHERE owner = ? AND coupon_code = ?", (owner, code)
        ).fetchone()
    if uc is None:
        return {"valid": False, "discount": 0, "title": coupon["title"], "reason": "未领取该优惠券"}
    if uc["used"]:
        return {"valid": False, "discount": 0, "title": coupon["title"], "reason": "该优惠券已使用"}
    if coupon["threshold"] and order_amount < coupon["threshold"]:
        return {"valid": False, "discount": 0, "title": coupon["title"],
                "reason": "未满 " + str(int(coupon["threshold"])) + " 元"}
    if coupon["type"] == "discount":
        discount = round(order_amount * (1 - coupon["value"]), 2)
        if coupon["max_discount"] and discount > coupon["max_discount"]:
            discount = round(coupon["max_discount"], 2)
    else:
        discount = round(coupon["value"], 2)
    if discount > order_amount:
        discount = round(order_amount, 2)
    return {"valid": True, "discount": discount, "title": coupon["title"], "reason": ""}


# ----------------------------- 管理端 -----------------------------

def create_coupon(data: dict) -> dict:
    now = _iso(_now())
    code = (data.get("code") or "").strip().upper()
    if not code:
        raise ValueError("优惠券编码不能为空")
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM coupons WHERE code = ?", (code,)).fetchone():
            raise ValueError("优惠券编码已存在")
        conn.execute(
            """INSERT INTO coupons (code, title, type, threshold, value, total, per_user, max_discount, active, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)""",
            (code, data.get("title", ""), data.get("type", "full_reduce"),
             float(data.get("threshold", 0) or 0), float(data.get("value", 0) or 0),
             int(data.get("total", 0) or 0), int(data.get("per_user", 1) or 1),
             float(data.get("max_discount", 0) or 0), now),
        )
        row = conn.execute("SELECT * FROM coupons WHERE code = ?", (code,)).fetchone()
    return _row_to_coupon(row)


def update_coupon(code: str, data: dict) -> dict:
    """管理员：编辑优惠券（字段出现即更新，支持启停）。"""
    code = (code or "").strip().upper()
    allowed = {
        "title": str, "type": str, "threshold": float, "value": float,
        "total": int, "per_user": int, "max_discount": float,
        "start_at": str, "end_at": str,
    }
    sets = []
    params: list = []
    for key, caster in allowed.items():
        if key not in data:
            continue
        raw = data.get(key)
        try:
            val = caster(raw if raw is not None else ("" if caster is str else 0))
        except (TypeError, ValueError):
            continue
        sets.append(key + " = ?")
        params.append(val)
    if "active" in data:
        sets.append("active = ?")
        params.append(1 if data.get("active") else 0)
    if not sets:
        raise ValueError("没有可更新的字段")
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM coupons WHERE code = ?", (code,)).fetchone() is None:
            raise ValueError("优惠券不存在")
        conn.execute("UPDATE coupons SET " + ", ".join(sets) + " WHERE code = ?", params + [code])
        row = conn.execute("SELECT * FROM coupons WHERE code = ?", (code,)).fetchone()
    return _row_to_coupon(row)


def delete_coupon(code: str) -> None:
    """管理员：删除优惠券（同时清理用户已领取记录）。"""
    code = (code or "").strip().upper()
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM coupons WHERE code = ?", (code,)).fetchone() is None:
            raise ValueError("优惠券不存在")
        conn.execute("DELETE FROM user_coupons WHERE coupon_code = ?", (code,))
        conn.execute("DELETE FROM coupons WHERE code = ?", (code,))


def list_coupon_records(code: str | None = None, limit: int = 200) -> list[dict]:
    """管理员：优惠券领取 / 使用记录。"""
    limit = min(max(1, int(limit or 200)), 500)
    sql = """SELECT u.owner, u.coupon_code, u.used, u.claimed_at, u.used_at,
                    c.title, c.type, c.value
             FROM user_coupons u JOIN coupons c ON c.code = u.coupon_code"""
    params: list = []
    if code:
        sql += " WHERE u.coupon_code = ?"
        params.append((code or "").strip().upper())
    sql += " ORDER BY u.claimed_at DESC LIMIT ?"
    params.append(limit)
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [{
        "owner": r["owner"], "code": r["coupon_code"], "title": r["title"],
        "type": r["type"], "value": r["value"], "used": bool(r["used"]),
        "claimed_at": r["claimed_at"], "used_at": r["used_at"],
    } for r in rows]


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
    print("示例优惠券：", [c["code"] for c in list_active_coupons()])
