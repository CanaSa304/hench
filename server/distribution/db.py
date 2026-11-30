"""分销（推广赚佣金）数据存储层。

数据库文件：server/distribution/distribution.db

表结构：
- distributors       分销商（用户成为分销商后获得专属推广码 my_code，可填上级 parent_code）
- distribution_links 推广链接（分销商为某商品生成的分享链接，带 code）
- distribution_orders 分销订单（通过推广码产生的购买记录，按规则计算佣金，pending -> settled -> cancelled）

佣金规则：
- 默认佣金比例 commission_rate（分销商登记时设定，默认 10%）。
- 记录一笔分销订单时按 amount * rate 计算 commission，状态 pending；
  管理员结算后转 settled（模拟打款），失败/取消转 cancelled 并回退。

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "distribution.db")

_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

# 订单库：记录分销订单前必须核对真实订单（只读）
ORDER_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "order", "order.db"))

# 佣金比例只能由平台设定，分销商不能自定义
DEFAULT_COMMISSION_RATE = 0.1
MAX_COMMISSION_RATE = 0.3      # 服务端硬上限，超过一律回落到默认值
PAID_STATUS = ("paid", "shipped", "completed")


SCHEMA = """
CREATE TABLE IF NOT EXISTS distributors (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    username     TEXT NOT NULL DEFAULT '',
    my_code      TEXT NOT NULL DEFAULT '',
    parent_code  TEXT NOT NULL DEFAULT '',
    commission_rate REAL NOT NULL DEFAULT 0.1,
    status       TEXT NOT NULL DEFAULT 'active',
    created_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dist_username ON distributors(username);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dist_code ON distributors(my_code);

CREATE TABLE IF NOT EXISTS distribution_links (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    distributor TEXT NOT NULL DEFAULT '',
    pid         TEXT NOT NULL DEFAULT '',
    code        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dist_link_user ON distribution_links(distributor);

CREATE TABLE IF NOT EXISTS distribution_orders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no    TEXT NOT NULL DEFAULT '',
    distributor TEXT NOT NULL DEFAULT '',
    from_user   TEXT NOT NULL DEFAULT '',
    pid         TEXT NOT NULL DEFAULT '',
    amount      REAL NOT NULL DEFAULT 0,
    commission_rate REAL NOT NULL DEFAULT 0.1,
    commission  REAL NOT NULL DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'pending',
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dist_ord_user ON distribution_orders(distributor);
CREATE INDEX IF NOT EXISTS idx_dist_ord_no ON distribution_orders(order_no);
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


def _row_to_distributor(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "username": row["username"],
        "my_code": row["my_code"],
        "parent_code": row["parent_code"],
        "commission_rate": row["commission_rate"],
        "status": row["status"],
        "created_at": row["created_at"],
    }


def _row_to_link(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "distributor": row["distributor"],
        "pid": row["pid"],
        "code": row["code"],
        "created_at": row["created_at"],
    }


def _row_to_order(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "order_no": row["order_no"],
        "distributor": row["distributor"],
        "from_user": row["from_user"],
        "pid": row["pid"],
        "amount": row["amount"],
        "commission_rate": row["commission_rate"],
        "commission": row["commission"],
        "status": row["status"],
        "created_at": row["created_at"],
    }


# ----------------------------- 分销商 -----------------------------

def get_distributor(username: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM distributors WHERE username = ?", (username,)).fetchone()
    return _row_to_distributor(row) if row else None


def register(username: str, parent_code: str = "", rate: float = DEFAULT_COMMISSION_RATE) -> dict:
    parent_code = (parent_code or "").strip().upper()
    if get_distributor(username):
        raise ValueError("你已是分销商")
    # 佣金比例由平台统一决定，忽略调用方传入值
    rate = DEFAULT_COMMISSION_RATE
    with get_conn() as conn:
        # 生成唯一推广码
        while True:
            code = "D" + uuid.uuid4().hex[:7].upper()
            ex = conn.execute("SELECT 1 FROM distributors WHERE my_code = ?", (code,)).fetchone()
            if not ex:
                break
        if parent_code:
            p = conn.execute("SELECT username FROM distributors WHERE my_code = ?", (parent_code,)).fetchone()
            if not p:
                raise ValueError("上级推广码无效")
        cur = conn.execute(
            """INSERT INTO distributors (username, my_code, parent_code, commission_rate, status, created_at)
               VALUES (?, ?, ?, ?, 'active', ?)""",
            (username, code, parent_code, rate, _now()),
        )
        row = conn.execute("SELECT * FROM distributors WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_distributor(row)


def get_stats(username: str) -> dict:
    with get_conn() as conn:
        d = conn.execute("SELECT * FROM distributors WHERE username = ?", (username,)).fetchone()
        if d is None:
            return {"is_distributor": False}
        dist = _row_to_distributor(d)
        links = conn.execute(
            "SELECT COUNT(*) AS c FROM distribution_links WHERE distributor = ?", (username,)
        ).fetchone()["c"]
        orders = conn.execute(
            "SELECT COUNT(*) AS c, COALESCE(SUM(commission),0) AS comm, COALESCE(SUM(amount),0) AS amt "
            "FROM distribution_orders WHERE distributor = ? AND status = 'settled'",
            (username,),
        ).fetchone()
        pending = conn.execute(
            "SELECT COALESCE(SUM(commission),0) AS comm FROM distribution_orders "
            "WHERE distributor = ? AND status = 'pending'",
            (username,),
        ).fetchone()["comm"]
        invited = conn.execute(
            "SELECT COUNT(*) AS c FROM distributors WHERE parent_code = ?", (dist["my_code"],)
        ).fetchone()["c"]
    return {
        "is_distributor": True,
        "my_code": dist["my_code"],
        "commission_rate": dist["commission_rate"],
        "link_count": int(links),
        "settled_orders": int(orders["c"]),
        "settled_commission": round(float(orders["comm"]), 2),
        "settled_amount": round(float(orders["amt"]), 2),
        "pending_commission": round(float(pending), 2),
        "invited_count": int(invited),
    }


# ----------------------------- 推广链接 -----------------------------

def create_link(username: str, pid: str) -> dict:
    pid = (pid or "").strip()
    if not pid:
        raise ValueError("缺少商品编号")
    with get_conn() as conn:
        d = conn.execute("SELECT my_code FROM distributors WHERE username = ?", (username,)).fetchone()
        if d is None:
            raise ValueError("请先成为分销商")
        code = d["my_code"]
        cur = conn.execute(
            "INSERT INTO distribution_links (distributor, pid, code, created_at) VALUES (?, ?, ?, ?)",
            (username, pid, code, _now()),
        )
        row = conn.execute("SELECT * FROM distribution_links WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_link(row)


def list_links(username: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM distribution_links WHERE distributor = ? ORDER BY id DESC", (username,)
        ).fetchall()
    return [_row_to_link(r) for r in rows]


# ----------------------------- 分销订单 / 佣金 -----------------------------

def _paid_order(order_no: str, from_user: str) -> dict | None:
    """读取订单库校验：订单真实存在、属于该买家、且已支付；返回订单摘要。"""
    if not order_no or not os.path.exists(ORDER_DB):
        return None
    try:
        conn = sqlite3.connect(ORDER_DB, timeout=5)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT id, username, status, paid_amount FROM orders WHERE order_no = ?",
                (order_no,),
            ).fetchone()
            if row is None:
                return None
            item = conn.execute(
                "SELECT pid FROM order_items WHERE order_id = ? LIMIT 1", (row["id"],)
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.OperationalError:
        return None
    if row["username"] != from_user or row["status"] not in PAID_STATUS:
        return None
    return {
        "amount": round(float(row["paid_amount"] or 0), 2),
        "pid": item["pid"] if item else "",
    }


def record_order(code: str, from_user: str, pid: str, amount: float, order_no: str = "") -> dict:
    """通过推广码记录一笔分销购买，计算佣金（状态 pending）。

    安全约束：必须引用真实且已支付的订单，金额取订单实付；禁止自购返佣；同一订单只能记录一次。
    """
    code = (code or "").strip().upper()
    if not code:
        raise ValueError("缺少推广码")
    order_no = (order_no or "").strip()
    if not order_no:
        raise ValueError("缺少订单号，无法记录分销")
    with get_conn() as conn:
        d = conn.execute("SELECT * FROM distributors WHERE my_code = ?", (code,)).fetchone()
        if d is None:
            raise ValueError("推广码无效")
        if d["username"] == from_user:
            raise ValueError("不能为自己的订单计算佣金")
        if conn.execute(
            "SELECT 1 FROM distribution_orders WHERE order_no = ?", (order_no,)
        ).fetchone():
            raise ValueError("该订单已记录过分销")

    real = _paid_order(order_no, from_user)
    if real is None:
        raise ValueError("订单不存在、未支付或不属于当前账号")

    amount = real["amount"]
    if amount <= 0:
        raise ValueError("订单实付金额为 0，无法计算佣金")
    if real["pid"]:
        pid = real["pid"]
    try:
        rate = float(d["commission_rate"] or DEFAULT_COMMISSION_RATE)
    except (TypeError, ValueError):
        rate = DEFAULT_COMMISSION_RATE
    if rate <= 0 or rate > MAX_COMMISSION_RATE:
        rate = DEFAULT_COMMISSION_RATE
    commission = round(amount * rate, 2)

    with get_conn() as conn:
        if conn.execute(
            "SELECT 1 FROM distribution_orders WHERE order_no = ?", (order_no,)
        ).fetchone():
            raise ValueError("该订单已记录过分销")
        cur = conn.execute(
            """INSERT INTO distribution_orders
               (order_no, distributor, from_user, pid, amount, commission_rate, commission, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)""",
            (order_no, d["username"], from_user, pid, amount, rate, commission, _now()),
        )
        row = conn.execute("SELECT * FROM distribution_orders WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_order(row)


def list_orders(username: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM distribution_orders WHERE distributor = ? ORDER BY id DESC", (username,)
        ).fetchall()
    return [_row_to_order(r) for r in rows]


def list_all_orders(status: str | None = None) -> list[dict]:
    with get_conn() as conn:
        if status:
            rows = conn.execute(
                "SELECT * FROM distribution_orders WHERE status = ? ORDER BY id DESC", (status,)
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM distribution_orders ORDER BY id DESC").fetchall()
    return [_row_to_order(r) for r in rows]


def settle(order_no: str) -> dict | None:
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE distribution_orders SET status = 'settled' WHERE order_no = ? AND status = 'pending'",
            (order_no,),
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM distribution_orders WHERE order_no = ?", (order_no,)).fetchone()
    return _row_to_order(row)


def cancel(order_no: str) -> dict | None:
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE distribution_orders SET status = 'cancelled' WHERE order_no = ? AND status = 'pending'",
            (order_no,),
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM distribution_orders WHERE order_no = ?", (order_no,)).fetchone()
    return _row_to_order(row)


if __name__ == "__main__":
    init_db()
    print("数据库已初始化：", DB_PATH)
