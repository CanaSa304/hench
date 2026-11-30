"""订单 / 支付数据的 SQLite 存储层。

数据库文件：server/order/order.db

表结构：
- orders        订单主表（order_no 唯一，状态机：pending -> paid -> shipped -> completed，可 cancel -> cancelled）
- order_items   订单商品子表（一条订单对应多条商品，含 pid / variant 用于库存回滚）
- logistics     物流轨迹表（发货后按时间记录物流事件）
- refunds       退款 / 售后表（status: pending / approved / rejected / done）

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import os
import random
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "order.db")

# 订单状态机：pending(待支付) -> paid(已支付/待发货) -> shipped(已发货) -> completed(已完成)
# 任意非终态可取消 -> cancelled(已取消)
STATUS_LIST = ("pending", "paid", "shipped", "completed", "cancelled")
PAYABLE = ("pending",)          # 可支付
CANCELABLE = ("pending", "paid")  # 可取消
SHIPPABLE = ("paid",)           # 可发货（商家）
CONFIRMABLE = ("shipped",)      # 可确认收货（用户）

# 退款状态机：pending -> approved(同意) / rejected(拒绝)；approved/退货类可到 done
REFUND_STATUS = ("pending", "approved", "rejected", "done")

SCHEMA = """
CREATE TABLE IF NOT EXISTS orders (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no     TEXT NOT NULL UNIQUE,
    username     TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending',
    total_amount REAL NOT NULL DEFAULT 0,
    discount     REAL NOT NULL DEFAULT 0,
    paid_amount  REAL NOT NULL DEFAULT 0,
    coupon_code  TEXT NOT NULL DEFAULT '',
    member_discount REAL NOT NULL DEFAULT 0,
    points_used  INTEGER NOT NULL DEFAULT 0,
    points_value REAL NOT NULL DEFAULT 0,       -- 积分抵扣金额（元）
    freight_fee  REAL NOT NULL DEFAULT 0,       -- 运费（由运费服务试算后落库）
    freight_detail TEXT NOT NULL DEFAULT '',    -- 运费试算明细（JSON 快照）
    address      TEXT NOT NULL DEFAULT '',
    remark       TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_username ON orders(username);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

CREATE TABLE IF NOT EXISTS order_items (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id  INTEGER NOT NULL,
    emoji     TEXT NOT NULL DEFAULT '',
    name      TEXT NOT NULL DEFAULT '',
    spec      TEXT NOT NULL DEFAULT '',
    price     REAL NOT NULL DEFAULT 0,
    count     INTEGER NOT NULL DEFAULT 1,
    pid       TEXT NOT NULL DEFAULT '',
    variant   TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

CREATE TABLE IF NOT EXISTS logistics (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id    INTEGER NOT NULL,
    event       TEXT NOT NULL DEFAULT '',
    location    TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_logistics_order ON logistics(order_id);

CREATE TABLE IF NOT EXISTS refunds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id    INTEGER NOT NULL,
    refund_no   TEXT NOT NULL UNIQUE,
    type        TEXT NOT NULL DEFAULT 'refund',
    reason      TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'pending',
    amount      REAL NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id);

-- 发票 / 电子发票申请：用户下单后申请，商家审核并开具（status: pending / issued / rejected）
CREATE TABLE IF NOT EXISTS invoices (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_no      TEXT NOT NULL UNIQUE,
    order_id        INTEGER NOT NULL,
    order_no        TEXT NOT NULL DEFAULT '',
    username        TEXT NOT NULL DEFAULT '',
    type            TEXT NOT NULL DEFAULT 'personal',   -- personal(个人) / company(企业)
    title           TEXT NOT NULL DEFAULT '',           -- 发票抬头
    tax_no          TEXT NOT NULL DEFAULT '',           -- 税号（企业必填）
    email           TEXT NOT NULL DEFAULT '',           -- 电子发票接收邮箱
    content         TEXT NOT NULL DEFAULT '',           -- 发票内容 / 备注
    status          TEXT NOT NULL DEFAULT 'pending',
    issued_no       TEXT NOT NULL DEFAULT '',           -- 开具后的发票号码
    issued_at       TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_invoices_order ON invoices(order_id);
CREATE INDEX IF NOT EXISTS idx_invoices_user ON invoices(username);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _gen_order_no() -> str:
    now = datetime.now()
    rand = random.randint(1000, 9999)
    return "H" + now.strftime("%Y%m%d%H%M%S") + str(rand)


def gen_order_no() -> str:
    """预生成订单号：让下单前的积分抵扣、券核销都能关联到同一笔订单。"""
    return _gen_order_no()


def _gen_refund_no() -> str:
    now = datetime.now()
    rand = random.randint(1000, 9999)
    return "RF" + now.strftime("%Y%m%d%H%M%S") + str(rand)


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
        conn.executescript(SCHEMA)
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(orders)").fetchall()]
        for col, ddl in (
            ("discount", "REAL NOT NULL DEFAULT 0"),
            ("paid_amount", "REAL NOT NULL DEFAULT 0"),
            ("coupon_code", "TEXT NOT NULL DEFAULT ''"),
            ("member_discount", "REAL NOT NULL DEFAULT 0"),
            ("points_used", "INTEGER NOT NULL DEFAULT 0"),
            ("points_value", "REAL NOT NULL DEFAULT 0"),
            ("freight_fee", "REAL NOT NULL DEFAULT 0"),
            ("freight_detail", "TEXT NOT NULL DEFAULT ''"),
        ):
            if col not in cols:
                conn.execute(f"ALTER TABLE orders ADD COLUMN {col} {ddl}")
        # 历史库的订单明细可能缺少 pid / variant（商品排行与后台详情依赖这两列）
        item_cols = [r["name"] for r in conn.execute("PRAGMA table_info(order_items)").fetchall()]
        for col, ddl in (
            ("pid", "TEXT NOT NULL DEFAULT ''"),
            ("variant", "TEXT NOT NULL DEFAULT ''"),
        ):
            if col not in item_cols:
                conn.execute(f"ALTER TABLE order_items ADD COLUMN {col} {ddl}")


def _row_to_item(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "emoji": row["emoji"],
        "name": row["name"],
        "spec": row["spec"],
        "price": row["price"],
        "count": row["count"],
        "pid": row["pid"],
        "variant": row["variant"],
    }


def _row_to_order(row: sqlite3.Row, items: list[dict] | None = None) -> dict:
    def f(v):
        try:
            return round(float(v), 2)
        except (TypeError, ValueError):
            return 0.0
    return {
        "id": row["id"],
        "order_no": row["order_no"],
        "username": row["username"],
        "status": row["status"],
        "total_amount": f(row["total_amount"]),
        "discount": f(row["discount"]),
        "paid_amount": f(row["paid_amount"]),
        "coupon_code": row["coupon_code"],
        "member_discount": f(row["member_discount"]),
        "points_used": int(row["points_used"] or 0),
        "points_value": f(row["points_value"]),
        "freight_fee": f(row["freight_fee"]),
        "freight_detail": row["freight_detail"] or "",
        "address": row["address"],
        "remark": row["remark"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "items": items if items is not None else [],
    }


# ----------------------------- 写入 -----------------------------

def create_order(username: str, items: list[dict], address: str = "", remark: str = "",
                 coupon_code: str = "", discount: float = 0,
                 member_discount: float = 0, points_used: int = 0,
                 points_value: float = 0, freight_fee: float = 0,
                 freight_detail: str = "", order_no: str = "") -> dict | None:
    """创建订单。items 为空返回 None。金额由服务端按 price*count 汇总，不信任客户端。

    结算口径：paid_amount = 商品合计 + 运费 - 优惠券 - 会员折扣 - 积分抵扣。
    """
    if not username:
        return None
    items = items or []
    if not items:
        return None

    try:
        discount = round(float(discount), 2)
    except (TypeError, ValueError):
        discount = 0.0
    try:
        member_discount = round(float(member_discount), 2)
    except (TypeError, ValueError):
        member_discount = 0.0
    try:
        points_used = int(points_used or 0)
    except (TypeError, ValueError):
        points_used = 0
    try:
        points_value = round(float(points_value), 2)
    except (TypeError, ValueError):
        points_value = 0.0
    try:
        freight_fee = round(float(freight_fee), 2)
    except (TypeError, ValueError):
        freight_fee = 0.0
    if freight_fee < 0:
        freight_fee = 0.0

    # 允许复用下单前预生成的订单号，让积分抵扣 / 券核销可关联同一笔订单
    order_no = (order_no or "").strip() or _gen_order_no()
    now = _iso(datetime.now())

    with get_conn() as conn:
        cur = conn.execute(
            """INSERT INTO orders (order_no, username, status, total_amount, discount, paid_amount, coupon_code,
                                   member_discount, points_used, points_value, freight_fee, freight_detail,
                                   address, remark, created_at, updated_at)
               VALUES (?, ?, 'pending', 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (order_no, username, discount, coupon_code or "", member_discount, points_used,
             points_value, freight_fee, freight_detail or "",
             address or "", remark or "", now, now),
        )
        order_id = cur.lastrowid

        total = 0.0
        for it in items:
            try:
                price = float(it.get("price", 0) or 0)
            except (TypeError, ValueError):
                price = 0.0
            try:
                count = int(it.get("count", 1) or 1)
            except (TypeError, ValueError):
                count = 1
            if count < 1:
                count = 1
            name = (it.get("name") or "").strip()
            if not name:
                continue
            conn.execute(
                """INSERT INTO order_items (order_id, emoji, name, spec, price, count, pid, variant)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (order_id, (it.get("emoji") or "").strip(), name,
                 (it.get("spec") or "").strip(), price, count,
                 (it.get("pid") or "").strip(), (it.get("variant") or "").strip()),
            )
            total += price * count

        total_discount = min(discount + member_discount + points_value, total + freight_fee)
        paid = round(total + freight_fee - total_discount, 2)
        if paid < 0:
            paid = 0.0
        conn.execute(
            """UPDATE orders SET total_amount = ?, discount = ?, member_discount = ?,
                                 points_value = ?, freight_fee = ?, paid_amount = ?
               WHERE id = ?""",
            (round(total, 2), discount, member_discount, points_value, freight_fee, paid, order_id),
        )
        row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        item_rows = conn.execute("SELECT * FROM order_items WHERE order_id = ?", (order_id,)).fetchall()

    return _row_to_order(row, [_row_to_item(r) for r in item_rows])


# ----------------------------- 查询 -----------------------------

def list_all_orders(status: str | None = None, page: int = 1, limit: int = 50,
                    keyword: str | None = None, start: str | None = None,
                    end: str | None = None) -> dict:
    """管理员：列出全部订单（可按状态 / 订单号或用户名 / 日期区间过滤、分页）。"""
    page = max(1, page)
    limit = min(max(1, limit), 200)
    offset = (page - 1) * limit
    where = []
    params: list = []
    if status:
        where.append("status = ?")
        params.append(status)
    keyword = (keyword or "").strip()
    if keyword:
        where.append("(order_no LIKE ? OR username LIKE ?)")
        like = "%" + keyword + "%"
        params.extend([like, like])
    start = (start or "").strip()
    if start:
        where.append("created_at >= ?")
        params.append(start[:10] + " 00:00:00")
    end = (end or "").strip()
    if end:
        where.append("created_at <= ?")
        params.append(end[:10] + " 23:59:59")
    clause = (" WHERE " + " AND ".join(where)) if where else ""
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM orders" + clause, params).fetchone()["c"]
        rows = conn.execute(
            "SELECT * FROM orders" + clause + " ORDER BY id DESC LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
        result = []
        for r in rows:
            item_rows = conn.execute("SELECT * FROM order_items WHERE order_id = ?", (r["id"],)).fetchall()
            result.append(_row_to_order(r, [_row_to_item(x) for x in item_rows]))
    return {"list": result, "total": total, "page": page, "limit": limit}


def get_stats() -> dict:
    """管理员：运营数据看板。返回订单总数、各状态分布、营业额、待处理退款数。"""
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM orders").fetchone()["c"]
        by_status = {}
        for s in STATUS_LIST:
            by_status[s] = conn.execute(
                "SELECT COUNT(*) AS c FROM orders WHERE status = ?", (s,)
            ).fetchone()["c"]
        rev_row = conn.execute(
            "SELECT COALESCE(SUM(paid_amount),0) AS r FROM orders WHERE status IN ('paid','shipped','completed')"
        ).fetchone()
        revenue = float(rev_row["r"]) if rev_row else 0.0
        refund_row = conn.execute(
            "SELECT COUNT(*) AS c FROM refunds WHERE status = 'pending'"
        ).fetchone()
        pending_refunds = refund_row["c"] if refund_row else 0
    return {
        "totalOrders": total,
        "byStatus": by_status,
        "revenue": round(revenue, 2),
        "pendingRefunds": pending_refunds,
    }


def get_admin_summary() -> dict:
    """管理员：首页待办 + 今日 / 昨日经营对比（供运营后台概览与实时推送）。"""
    today = datetime.now().strftime("%Y-%m-%d")
    yesterday = (datetime.now() - timedelta(days=1)).strftime("%Y-%m-%d")

    def _day(day: str) -> dict:
        with get_conn() as conn:
            row = conn.execute(
                """SELECT COUNT(*) AS c,
                          COALESCE(SUM(CASE WHEN status IN ('paid','shipped','completed')
                                            THEN paid_amount ELSE 0 END), 0) AS rev
                   FROM orders WHERE created_at >= ? AND created_at <= ?""",
                (day + " 00:00:00", day + " 23:59:59"),
            ).fetchone()
        return {"orders": int(row["c"] or 0), "revenue": round(float(row["rev"] or 0), 2)}

    t = _day(today)
    y = _day(yesterday)
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM orders").fetchone()["c"]
        rev = conn.execute(
            "SELECT COALESCE(SUM(paid_amount),0) AS r FROM orders WHERE status IN ('paid','shipped','completed')"
        ).fetchone()["r"]
        pending_ship = conn.execute(
            "SELECT COUNT(*) AS c FROM orders WHERE status = 'paid'"
        ).fetchone()["c"]
        pending_refund = conn.execute(
            "SELECT COUNT(*) AS c FROM refunds WHERE status = 'pending'"
        ).fetchone()["c"]
        pending_invoice = conn.execute(
            "SELECT COUNT(*) AS c FROM invoices WHERE status = 'pending'"
        ).fetchone()["c"]
        shipped = conn.execute(
            "SELECT COUNT(*) AS c FROM orders WHERE status = 'shipped'"
        ).fetchone()["c"]
        completed = conn.execute(
            "SELECT COUNT(*) AS c FROM orders WHERE status = 'completed'"
        ).fetchone()["c"]
    revenue = round(float(rev or 0), 2)
    total = int(total or 0)
    return {
        "todayOrders": t["orders"], "todayRevenue": t["revenue"],
        "yesterdayOrders": y["orders"], "yesterdayRevenue": y["revenue"],
        "totalOrders": total, "revenue": revenue,
        "avgOrderValue": round(revenue / total, 2) if total else 0.0,
        "pendingShip": int(pending_ship or 0),
        "pendingRefund": int(pending_refund or 0),
        "pendingInvoice": int(pending_invoice or 0),
        "shipped": int(shipped or 0), "completed": int(completed or 0),
    }


def get_admin_order_detail(order_id: int) -> dict | None:
    """管理员：订单完整详情（订单 + 商品 + 物流轨迹 + 退款 + 发票）。"""
    order = get_order(order_id)
    if order is None:
        return None
    with get_conn() as conn:
        rf = conn.execute(
            "SELECT * FROM refunds WHERE order_id = ? ORDER BY id DESC LIMIT 1", (order_id,)
        ).fetchone()
        iv = conn.execute(
            "SELECT * FROM invoices WHERE order_id = ? ORDER BY id DESC LIMIT 1", (order_id,)
        ).fetchone()
    order["logistics"] = get_logistics(order_id)
    order["refund"] = _row_to_refund(rf) if rf else None
    order["invoice"] = _row_to_invoice(iv) if iv else None
    return order


def admin_cancel_order(order_id: int) -> dict | None:
    """管理员：取消任意待支付 / 待发货订单（不受下单账号限制）。"""
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        if row is None:
            return None
        if row["status"] not in CANCELABLE:
            return _row_to_order(row)
        now = _iso(datetime.now())
        conn.execute("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?", (now, order_id))
        conn.execute(
            "INSERT INTO logistics (order_id, event, location, created_at) VALUES (?, ?, '', ?)",
            (order_id, "管理员取消订单", now),
        )
        row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        item_rows = conn.execute("SELECT * FROM order_items WHERE order_id = ?", (order_id,)).fetchall()
    return _row_to_order(row, [_row_to_item(x) for x in item_rows])


def get_sales_trend(days: int = 7) -> dict:
    """管理员：最近 N 天销售趋势（按下单日期聚合订单数与成交额）。"""
    try:
        days = int(days)
    except (TypeError, ValueError):
        days = 7
    days = min(max(days, 1), 90)
    today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    start = today - timedelta(days=days - 1)
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT created_at, status, paid_amount FROM orders
               WHERE created_at >= ?""",
            (_iso(start),),
        ).fetchall()
    buckets = {}
    for i in range(days):
        d = (start + timedelta(days=i)).strftime("%Y-%m-%d")
        buckets[d] = {"date": d, "orders": 0, "revenue": 0.0}
    for r in rows:
        d = (r["created_at"] or "")[:10]
        b = buckets.get(d)
        if b is None:
            continue
        b["orders"] += 1
        if r["status"] in ("paid", "shipped", "completed"):
            b["revenue"] += float(r["paid_amount"] or 0)
    out = []
    for k in sorted(buckets):
        b = buckets[k]
        b["revenue"] = round(b["revenue"], 2)
        out.append(b)
    return {"days": days, "list": out}


def get_top_products(limit: int = 5) -> list[dict]:
    """管理员：商品销量排行（按已支付订单的商品数量统计）。"""
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        limit = 5
    limit = min(max(limit, 1), 50)
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT i.name AS name, i.pid AS pid, SUM(i.count) AS qty,
                      SUM(i.price * i.count) AS amount
               FROM order_items i JOIN orders o ON o.id = i.order_id
               WHERE o.status IN ('paid', 'shipped', 'completed')
               GROUP BY i.pid, i.name
               ORDER BY qty DESC LIMIT ?""",
            (limit,),
        ).fetchall()
    return [{
        "name": r["name"], "pid": r["pid"] or "",
        "qty": int(r["qty"] or 0), "amount": round(float(r["amount"] or 0), 2),
    } for r in rows]


def get_orders(username: str, status: str | None = None,
               page: int = 1, limit: int = 10) -> list[dict]:
    """当前用户订单列表（按 id 倒序分页）。page 从 1 开始，limit 上限 100。"""
    try:
        page = max(1, int(page or 1))
    except (TypeError, ValueError):
        page = 1
    try:
        limit = min(100, max(1, int(limit or 10)))
    except (TypeError, ValueError):
        limit = 10
    sql = "SELECT * FROM orders WHERE username = ?"
    params: list = [username]
    if status:
        sql += " AND status = ?"
        params.append(status)
    sql += " ORDER BY id DESC LIMIT ? OFFSET ?"
    params.extend([limit, (page - 1) * limit])
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
        result = []
        for r in rows:
            item_rows = conn.execute(
                "SELECT * FROM order_items WHERE order_id = ?", (r["id"],)
            ).fetchall()
            result.append(_row_to_order(r, [_row_to_item(x) for x in item_rows]))
    return result


def get_order(order_id, username: str | None = None) -> dict | None:
    with get_conn() as conn:
        if username:
            row = conn.execute(
                "SELECT * FROM orders WHERE id = ? AND username = ?", (order_id, username)
            ).fetchone()
        else:
            row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        if row is None:
            return None
        item_rows = conn.execute(
            "SELECT * FROM order_items WHERE order_id = ?", (row["id"],)
        ).fetchall()
        return _row_to_order(row, [_row_to_item(x) for x in item_rows])


def get_order_by_no(order_no, username: str | None = None) -> dict | None:
    with get_conn() as conn:
        if username:
            row = conn.execute(
                "SELECT * FROM orders WHERE order_no = ? AND username = ?", (order_no, username)
            ).fetchone()
        else:
            row = conn.execute("SELECT * FROM orders WHERE order_no = ?", (order_no,)).fetchone()
        if row is None:
            return None
        item_rows = conn.execute(
            "SELECT * FROM order_items WHERE order_id = ?", (row["id"],)
        ).fetchall()
        return _row_to_order(row, [_row_to_item(x) for x in item_rows])


# ----------------------------- 状态流转 -----------------------------

def pay_order(order_id, username: str) -> dict | None:
    """支付：仅 pending 可支付，置为 paid（独占事务 + 条件更新，防止并发重复支付）。"""
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT * FROM orders WHERE id = ? AND username = ?", (order_id, username)
            ).fetchone()
            if row is None:
                return None
            if row["status"] not in PAYABLE:
                return _row_to_order(row)
            now = _iso(datetime.now())
            cur = conn.execute(
                "UPDATE orders SET status = 'paid', updated_at = ? "
                "WHERE id = ? AND status = 'pending'", (now, order_id),
            )
            if cur.rowcount != 1:
                conn.rollback()
                return None
            row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
            item_rows = conn.execute("SELECT * FROM order_items WHERE order_id = ?", (row["id"],)).fetchall()
        except Exception:
            conn.rollback()
            raise
    return _row_to_order(row, [_row_to_item(x) for x in item_rows])


def cancel_order(order_id, username: str) -> dict | None:
    """取消：仅 pending / paid 可取消，置为 cancelled（状态变更原子化）。"""
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT * FROM orders WHERE id = ? AND username = ?", (order_id, username)
            ).fetchone()
            if row is None:
                return None
            if row["status"] not in CANCELABLE:
                return _row_to_order(row)
            now = _iso(datetime.now())
            cur = conn.execute(
                "UPDATE orders SET status = 'cancelled', updated_at = ? "
                "WHERE id = ? AND status IN ('pending', 'paid')", (now, order_id),
            )
            if cur.rowcount != 1:
                conn.rollback()
                return None
            row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
            item_rows = conn.execute("SELECT * FROM order_items WHERE order_id = ?", (row["id"],)).fetchall()
        except Exception:
            conn.rollback()
            raise
    return _row_to_order(row, [_row_to_item(x) for x in item_rows])


def pay_order_by_no(order_no, username: str) -> dict | None:
    """按商户订单号支付（供微信回调使用）：仅 pending 可支付，置为 paid。"""
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT * FROM orders WHERE order_no = ? AND username = ?", (order_no, username)
            ).fetchone()
            if row is None:
                return None
            if row["status"] not in PAYABLE:
                return _row_to_order(row)
            now = _iso(datetime.now())
            cur = conn.execute(
                "UPDATE orders SET status = 'paid', updated_at = ? "
                "WHERE id = ? AND status = 'pending'", (now, row["id"]),
            )
            if cur.rowcount != 1:
                conn.rollback()
                return None
            row = conn.execute("SELECT * FROM orders WHERE id = ?", (row["id"],)).fetchone()
            item_rows = conn.execute("SELECT * FROM order_items WHERE order_id = ?", (row["id"],)).fetchall()
        except Exception:
            conn.rollback()
            raise
    return _row_to_order(row, [_row_to_item(x) for x in item_rows])


def ship_order(order_id, username: str, company: str = "", tracking_no: str = "") -> dict | None:
    """商家发货：paid -> shipped，并写入首条物流轨迹。"""
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        if row is None:
            return None
        if row["status"] not in SHIPPABLE:
            return _row_to_order(row)
        now = _iso(datetime.now())
        conn.execute("UPDATE orders SET status = 'shipped', updated_at = ? WHERE id = ?", (now, order_id))
        event = "商家已发货" + (("（" + company + (tracking_no and (" " + tracking_no) or "") + "）") if company else "")
        conn.execute(
            "INSERT INTO logistics (order_id, event, location, created_at) VALUES (?, ?, '', ?)",
            (order_id, event, now),
        )
        row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        item_rows = conn.execute("SELECT * FROM order_items WHERE order_id = ?", (row["id"],)).fetchall()
    return _row_to_order(row, [_row_to_item(x) for x in item_rows])


def confirm_order(order_id, username: str) -> dict | None:
    """用户确认收货：shipped -> completed。"""
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM orders WHERE id = ? AND username = ?", (order_id, username)
        ).fetchone()
        if row is None:
            return None
        if row["status"] not in CONFIRMABLE:
            return _row_to_order(row)
        now = _iso(datetime.now())
        conn.execute("UPDATE orders SET status = 'completed', updated_at = ? WHERE id = ?", (now, order_id))
        conn.execute(
            "INSERT INTO logistics (order_id, event, location, created_at) VALUES (?, ?, '', ?)",
            (order_id, "买家已确认收货", now),
        )
        row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        item_rows = conn.execute("SELECT * FROM order_items WHERE order_id = ?", (row["id"],)).fetchall()
    return _row_to_order(row, [_row_to_item(x) for x in item_rows])


# ----------------------------- 物流轨迹 -----------------------------

def add_logistics(order_id: int, event: str, location: str = "") -> None:
    now = _iso(datetime.now())
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO logistics (order_id, event, location, created_at) VALUES (?, ?, ?, ?)",
            (order_id, event, location, now),
        )


def get_logistics(order_id: int) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM logistics WHERE order_id = ? ORDER BY id ASC", (order_id,)
        ).fetchall()
    return [{"id": r["id"], "event": r["event"], "location": r["location"], "created_at": r["created_at"]}
            for r in rows]


# ----------------------------- 退款 / 售后 -----------------------------

def apply_refund(order_id: int, username: str, rtype: str = "refund", reason: str = "", amount: float = 0) -> dict | None:
    """提交退款申请（仅 paid / shipped 可退）。返回退款记录。"""
    with get_conn() as conn:
        # 已退额度统计与退款单写入必须在同一把独占事务内，避免并发生成等额退款单
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT * FROM orders WHERE id = ? AND username = ?", (order_id, username)
        ).fetchone()
        if row is None:
            return None
        if row["status"] not in ("paid", "shipped"):
            return None
        try:
            paid = round(float(row["paid_amount"] or 0), 2)
        except (TypeError, ValueError):
            paid = 0.0
        # 已占用（待处理 / 已同意 / 已完成）的退款额度不能重复申请
        used = conn.execute(
            """SELECT COALESCE(SUM(amount), 0) AS s FROM refunds
               WHERE order_id = ? AND status IN ('pending', 'approved', 'done')""",
            (order_id,),
        ).fetchone()["s"]
        remain = round(max(0.0, paid - float(used or 0)), 2)
        if remain <= 0:
            return None
        try:
            amount = round(float(amount or 0), 2)
        except (TypeError, ValueError):
            amount = 0.0
        if amount <= 0:
            amount = remain
        # 退款金额不得超过订单实付（含已申请部分）
        amount = min(amount, remain)
        refund_no = _gen_refund_no()
        now = _iso(datetime.now())
        conn.execute(
            """INSERT INTO refunds (order_id, refund_no, type, reason, status, amount, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)""",
            (order_id, refund_no, rtype, reason or "", round(float(amount), 2), now, now),
        )
        r = conn.execute("SELECT * FROM refunds WHERE refund_no = ?", (refund_no,)).fetchone()
    return _row_to_refund(r)


def get_refund(order_id: int, username: str | None = None) -> dict | None:
    with get_conn() as conn:
        if username:
            row = conn.execute(
                """SELECT r.* FROM refunds r JOIN orders o ON o.id = r.order_id
                   WHERE r.order_id = ? AND o.username = ? ORDER BY r.id DESC LIMIT 1""",
                (order_id, username),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT * FROM refunds WHERE order_id = ? ORDER BY id DESC LIMIT 1", (order_id,)
            ).fetchone()
    return _row_to_refund(row) if row else None


def list_refunds() -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM refunds ORDER BY id DESC").fetchall()
    return [_row_to_refund(r) for r in rows]


def list_all_refunds(status: str | None = None, keyword: str | None = None) -> list[dict]:
    """管理员：列出退款单（可按状态 / 退款单号 / 订单号 / 用户过滤），并附上关联订单信息。"""
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM refunds ORDER BY id DESC").fetchall()
        result = []
        keyword = (keyword or "").strip()
        for r in rows:
            if status and r["status"] != status:
                continue
            rf = _row_to_refund(r)
            orow = conn.execute(
                "SELECT order_no, username, paid_amount FROM orders WHERE id = ?", (r["order_id"],)
            ).fetchone()
            if orow:
                rf["order_no"] = orow["order_no"]
                rf["username"] = orow["username"]
                rf["order_paid"] = round(float(orow["paid_amount"] or 0), 2)
            if keyword:
                hay = " ".join(str(rf.get(k) or "") for k in ("refund_no", "order_no", "username", "reason"))
                if keyword not in hay:
                    continue
            result.append(rf)
    return result


def process_refund(refund_no: str, action: str) -> dict | None:
    """商家处理退款：action=approve 同意（标记 done 并取消订单）/reject 拒绝。"""
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM refunds WHERE refund_no = ?", (refund_no,)).fetchone()
        if row is None:
            return None
        if row["status"] != "pending":
            return _row_to_refund(row)
        now = _iso(datetime.now())
        if action == "approve":
            orow = conn.execute("SELECT status FROM orders WHERE id = ?", (row["order_id"],)).fetchone()
            if orow is None or orow["status"] not in ("paid", "shipped", "completed"):
                return None
            conn.execute("UPDATE refunds SET status = 'done', updated_at = ? WHERE refund_no = ?", (now, refund_no))
            conn.execute("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?", (now, row["order_id"]))
        elif action == "reject":
            conn.execute("UPDATE refunds SET status = 'rejected', updated_at = ? WHERE refund_no = ?", (now, refund_no))
        else:
            return None
        row = conn.execute("SELECT * FROM refunds WHERE refund_no = ?", (refund_no,)).fetchone()
    return _row_to_refund(row)


# ----------------------------- 发票 / 电子发票 -----------------------------

def _gen_invoice_no() -> str:
    now = datetime.now()
    rand = random.randint(1000, 9999)
    return "INV" + now.strftime("%Y%m%d%H%M%S") + str(rand)


def _row_to_invoice(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "invoice_no": row["invoice_no"],
        "order_id": row["order_id"],
        "order_no": row["order_no"],
        "username": row["username"],
        "type": row["type"],
        "title": row["title"],
        "tax_no": row["tax_no"],
        "email": row["email"],
        "content": row["content"],
        "status": row["status"],
        "issued_no": row["issued_no"],
        "issued_at": row["issued_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def create_invoice(order_id: int, username: str, data: dict) -> dict | None:
    """为某订单申请发票（个人 / 企业）。重复申请返回已存在记录。仅已支付订单可开票。"""
    with get_conn() as conn:
        orow = conn.execute(
            "SELECT id, order_no, status, paid_amount FROM orders WHERE id = ? AND username = ?",
            (order_id, username),
        ).fetchone()
        if orow is None:
            return None
        if orow["status"] not in ("paid", "shipped", "completed"):
            raise ValueError("仅已支付订单可申请发票")
        existing = conn.execute(
            "SELECT * FROM invoices WHERE order_id = ?", (order_id,)
        ).fetchone()
        if existing is not None:
            return _row_to_invoice(existing)
        itype = (data.get("type") or "personal").strip()
        if itype not in ("personal", "company"):
            itype = "personal"
        title = (data.get("title") or "").strip()
        if not title:
            title = "个人" if itype == "personal" else ""
        tax_no = (data.get("tax_no") or "").strip() if itype == "company" else ""
        email = (data.get("email") or "").strip()
        content = (data.get("content") or "").strip()
        now = _iso(datetime.now())
        cur = conn.execute(
            """INSERT INTO invoices
               (invoice_no, order_id, order_no, username, type, title, tax_no, email, content, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)""",
            ( _gen_invoice_no(), order_id, orow["order_no"], username,
              itype, title, tax_no, email, content, now, now),
        )
        row = conn.execute("SELECT * FROM invoices WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_invoice(row)


def get_invoice_by_order(order_id: int, username: str | None = None) -> dict | None:
    with get_conn() as conn:
        if username:
            row = conn.execute(
                "SELECT * FROM invoices WHERE order_id = ? AND username = ?",
                (order_id, username),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT * FROM invoices WHERE order_id = ?", (order_id,)
            ).fetchone()
    return _row_to_invoice(row) if row else None


def list_invoices_by_user(username: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM invoices WHERE username = ? ORDER BY id DESC", (username,)
        ).fetchall()
    return [_row_to_invoice(r) for r in rows]


def list_all_invoices(status: str | None = None) -> list[dict]:
    with get_conn() as conn:
        if status:
            rows = conn.execute(
                "SELECT * FROM invoices WHERE status = ? ORDER BY id DESC", (status,)
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM invoices ORDER BY id DESC").fetchall()
    return [_row_to_invoice(r) for r in rows]


def issue_invoice(invoice_no: str, issued_no: str = "", email: str = "") -> dict | None:
    """商家开具发票：置为 issued（可指定发票号码与接收邮箱）。"""
    now = _iso(datetime.now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM invoices WHERE invoice_no = ?", (invoice_no,)).fetchone()
        if row is None:
            return None
        conn.execute(
            """UPDATE invoices SET status = 'issued', issued_no = ?, issued_at = ?,
               email = CASE WHEN ? = '' THEN email ELSE ? END, updated_at = ?
               WHERE invoice_no = ?""",
            (issued_no or "", now, email or "", email or "", now, invoice_no),
        )
        row = conn.execute("SELECT * FROM invoices WHERE invoice_no = ?", (invoice_no,)).fetchone()
    return _row_to_invoice(row)


def _row_to_refund(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "order_id": row["order_id"],
        "refund_no": row["refund_no"],
        "type": row["type"],
        "reason": row["reason"],
        "status": row["status"],
        "amount": round(float(row["amount"] or 0), 2),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
