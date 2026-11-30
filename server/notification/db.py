"""站内通知（Notification）数据存储层。

数据库文件：server/notification/notification.db

设计要点：
- 通知按账号（username）隔离，前端用 Bearer token 换取用户身份，不能读取他人通知。
- 数据不靠前端写死：每次拉取时从各业务库「只读聚合」属于该账号的真实事件
  （账号注册 / 登录、订单状态、退款、优惠券领取、会员积分变动），
  再以 (username, source_key) 幂等写入通知表，因此：
    * 用户下单、发货、领券后，通知会自动出现；
    * 重复刷新 / 重启服务不会产生重复通知，也不会把用户已读状态重置。
- 运营推送的通知通过 POST /api/notifications/publish 写入，source_key 以 push: 开头，
  与自动聚合的通知互不覆盖。

表结构：
- notifications  通知（username + source_key 唯一）

单独运行可初始化数据库：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
import uuid as uuid_lib
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "notification.db")
_BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def _sibling(*parts: str) -> str:
    """定位同项目下其它服务的数据库（server/<service>/xxx.db）。"""
    return os.path.normpath(os.path.join(_BASE_DIR, "..", *parts))


# 共享用户库（账号 / 令牌由 server/contact 维护），用于校验 token 并解析账号
_SHARED_USERS_DB = _sibling("contact", "chat.db")
_ORDER_DB = _sibling("order", "order.db")
_COUPON_DB = _sibling("coupon", "coupon.db")
_MEMBERSHIP_DB = _sibling("membership", "membership.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS notifications (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    username    TEXT NOT NULL,
    source_key  TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'system',
    emoji       TEXT NOT NULL DEFAULT '🔔',
    title       TEXT NOT NULL,
    content     TEXT NOT NULL DEFAULT '',
    link        TEXT NOT NULL DEFAULT '',
    is_read     INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
    created_at  TEXT NOT NULL,
    read_at     TEXT NOT NULL DEFAULT '',
    UNIQUE (username, source_key)
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(username, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(username, is_read);
"""

# 订单状态 -> (图标, 标题, 内容模板)
ORDER_STATUS = {
    "pending": ("⏳", "订单待支付", "订单 {no} 已提交，应付 ¥{amount}，请及时完成支付。"),
    "paid": ("✅", "订单支付成功", "订单 {no} 已支付 ¥{amount}，商家正在为你备货。"),
    "shipped": ("📦", "订单已发货", "订单 {no} 已发货，可在「我的订单」查看物流轨迹。"),
    "completed": ("🎉", "订单已完成", "订单 {no} 已确认收货，感谢你的购买。"),
    "cancelled": ("🚫", "订单已取消", "订单 {no} 已取消，如已扣款将原路退回。"),
}

REFUND_STATUS = {
    "pending": ("📝", "退款申请已提交", "订单 {no} 的退款申请已提交，等待商家审核。"),
    "approved": ("👍", "退款申请已通过", "订单 {no} 的退款申请已通过，款项将原路退回。"),
    "rejected": ("❗", "退款申请未通过", "订单 {no} 的退款申请未通过，可在订单详情查看原因。"),
    "done": ("💰", "退款已完成", "订单 {no} 的退款 ¥{amount} 已处理完成。"),
}


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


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


# ----------------------------- 账号 / 令牌校验（读取共享库） -----------------------------

def get_user_by_token(token: str) -> dict | None:
    """从共享用户库校验 token，返回账号信息；无效 / 过期返回 None。"""
    if not token or not os.path.exists(_SHARED_USERS_DB):
        return None
    try:
        conn = sqlite3.connect(_SHARED_USERS_DB, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT id, username, uuid, nickname, avatar, openid, token, created_at, "
                "first_login_at, last_login_at, last_login_ip, login_count FROM users "
                "WHERE token = ? AND (token_expires_at = '' OR token_expires_at > datetime('now','localtime'))",
                (token,),
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return None
    if row is None or row["token"] != token:
        return None
    return {
        "id": row["id"],
        "username": row["username"],
        "uuid": row["uuid"] or "",
        "nickname": row["nickname"] or "",
        "avatar": row["avatar"] or "",
        "created_at": row["created_at"] or "",
        "first_login_at": row["first_login_at"] or "",
        "last_login_at": row["last_login_at"] or "",
        "last_login_ip": row["last_login_ip"] or "",
        "login_count": int(row["login_count"] or 0),
    }


def list_usernames() -> list[str]:
    """全员推送用：读取共享用户库里的所有账号名。"""
    if not os.path.exists(_SHARED_USERS_DB):
        return []
    try:
        conn = sqlite3.connect(_SHARED_USERS_DB, timeout=10)
        try:
            return [r[0] for r in conn.execute("SELECT username FROM users").fetchall()]
        finally:
            conn.close()
    except sqlite3.Error:
        return []


# ----------------------------- 业务库只读聚合 -----------------------------

def _query(path: str, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
    """读取其它微服务的 SQLite 库；库不存在 / 表结构不同时静默跳过。"""
    if not os.path.exists(path):
        return []
    try:
        conn = sqlite3.connect(path, timeout=5)
        conn.row_factory = sqlite3.Row
        try:
            return conn.execute(sql, params).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return []


def _amount(value) -> str:
    try:
        return "{:.2f}".format(float(value or 0))
    except (TypeError, ValueError):
        return "0.00"


def _collect(user: dict) -> list[dict]:
    """把账号在各业务库中的真实事件转换成待写入的通知。"""
    username = user["username"]
    name = user.get("nickname") or username
    items: list[dict] = []

    # 账号 welcoming（注册时间来自共享用户库）
    joined = user.get("created_at") or _now()
    items.append({
        "source_key": "account:welcome",
        "kind": "system", "emoji": "👋",
        "title": "欢迎加入 HENCH",
        "content": "{name}，你的账号已于 {date} 创建，可以在「我的」查看账号信息与专属权益。".format(
            name=name, date=joined[:10]),
        "link": "/pages/profile/profile", "created_at": joined,
    })

    # 最近一次登录（每次登录时间不同 -> 生成一条新的安全提醒）
    last_login = user.get("last_login_at") or ""
    if last_login:
        ip = user.get("last_login_ip") or "未知设备"
        items.append({
            "source_key": "account:login:" + last_login,
            "kind": "security", "emoji": "🛡️",
            "title": "账号登录提醒",
            "content": "你的账号于 {time} 从 {ip} 登录，如非本人操作请及时修改密码。".format(
                time=last_login, ip=ip),
            "link": "", "created_at": last_login,
        })

    # 订单状态（每个状态一条，状态推进时自动新增通知）
    for row in _query(
        _ORDER_DB,
        "SELECT order_no, status, paid_amount, total_amount, created_at, updated_at "
        "FROM orders WHERE username = ? ORDER BY id DESC LIMIT 10",
        (username,),
    ):
        status = row["status"] or "pending"
        emoji, title, tpl = ORDER_STATUS.get(status, ("🔔", "订单状态更新", "订单 {no} 状态有更新。"))
        items.append({
            "source_key": "order:{}:{}".format(row["order_no"], status),
            "kind": "order", "emoji": emoji, "title": title,
            "content": tpl.format(no=row["order_no"], amount=_amount(row["paid_amount"] or row["total_amount"])),
            "link": "/pages/orders/orders",
            "created_at": (row["updated_at"] if status != "pending" else row["created_at"]) or _now(),
        })

    # 退款 / 售后进度
    for row in _query(
        _ORDER_DB,
        "SELECT r.refund_no, r.status, r.amount, r.created_at, r.updated_at, o.order_no "
        "FROM refunds r JOIN orders o ON o.id = r.order_id "
        "WHERE o.username = ? ORDER BY r.id DESC LIMIT 5",
        (username,),
    ):
        status = row["status"] or "pending"
        emoji, title, tpl = REFUND_STATUS.get(status, ("🔔", "退款进度更新", "订单 {no} 的退款有新的进展。"))
        items.append({
            "source_key": "refund:{}:{}".format(row["refund_no"], status),
            "kind": "order", "emoji": emoji, "title": title,
            "content": tpl.format(no=row["order_no"], amount=_amount(row["amount"])),
            "link": "/pages/orders/orders",
            "created_at": (row["updated_at"] if status != "pending" else row["created_at"]) or _now(),
        })

    # 已领取的优惠券
    for row in _query(
        _COUPON_DB,
        "SELECT uc.coupon_code, uc.claimed_at, c.title, c.end_at FROM user_coupons uc "
        "LEFT JOIN coupons c ON c.code = uc.coupon_code "
        "WHERE uc.owner = ? ORDER BY uc.id DESC LIMIT 5",
        (username,),
    ):
        title = row["title"] or row["coupon_code"]
        end_at = row["end_at"] or ""
        items.append({
            "source_key": "coupon:{}".format(row["coupon_code"]),
            "kind": "promo", "emoji": "🏷️",
            "title": "优惠券已到账",
            "content": "「{}」已放入你的卡包{}，下单时可直接使用。".format(
                title, ("，有效期至 " + end_at[:10]) if end_at else ""),
            "link": "/pages/coupon/coupon",
            "created_at": row["claimed_at"] or _now(),
        })

    # 会员积分 / 成长值变动
    for row in _query(
        _MEMBERSHIP_DB,
        "SELECT id, kind, change, reason, created_at FROM points_log "
        "WHERE username = ? ORDER BY id DESC LIMIT 5",
        (username,),
    ):
        is_points = (row["kind"] or "points") == "points"
        value = row["change"] or 0
        items.append({
            "source_key": "member:points:{}".format(row["id"]),
            "kind": "member", "emoji": "⭐" if is_points else "📈",
            "title": ("积分" if is_points else "成长值") + ("增加" if value >= 0 else "变动"),
            "content": "{}{} {}{}".format(
                "+" if value >= 0 else "", value,
                "积分" if is_points else "成长值",
                ("（" + row["reason"] + "）") if row["reason"] else ""),
            "link": "/pages/membership/membership",
            "created_at": row["created_at"] or _now(),
        })
    return items


def upsert_many(username: str, items: list[dict]) -> None:
    """幂等写入：已存在的通知只更新内容，绝不重置 is_read / read_at。"""
    if not items:
        return
    with get_conn() as conn:
        conn.executemany(
            """INSERT INTO notifications
                   (username, source_key, kind, emoji, title, content, link, is_read, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
               ON CONFLICT(username, source_key) DO UPDATE SET
                   kind       = excluded.kind,
                   emoji      = excluded.emoji,
                   title      = excluded.title,
                   content    = excluded.content,
                   link       = excluded.link,
                   created_at = excluded.created_at
            """,
            [(username, it["source_key"], it["kind"], it["emoji"], it["title"],
              it["content"], it.get("link", ""), it.get("created_at") or _now())
             for it in items],
        )


def sync_user(user: dict) -> None:
    """拉取通知前先同步一次真实业务事件。"""
    upsert_many(user["username"], _collect(user))


# ----------------------------- 通知读写 -----------------------------

def _row(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "kind": row["kind"] or "system",
        "emoji": row["emoji"] or "🔔",
        "title": row["title"] or "",
        "desc": row["content"] or "",
        "link": row["link"] or "",
        "read": bool(row["is_read"]),
        "time": row["created_at"] or "",
    }


def list_notifications(username: str, limit: int = 50) -> dict:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM notifications WHERE username = ? "
            "ORDER BY created_at DESC, id DESC LIMIT ?",
            (username, max(1, min(int(limit or 50), 100))),
        ).fetchall()
        unread = conn.execute(
            "SELECT COUNT(*) AS c FROM notifications WHERE username = ? AND is_read = 0",
            (username,),
        ).fetchone()["c"]
        total = conn.execute(
            "SELECT COUNT(*) AS c FROM notifications WHERE username = ?", (username,)
        ).fetchone()["c"]
    return {"list": [_row(r) for r in rows], "unread": int(unread or 0), "total": int(total or 0)}


def mark_read(username: str, notice_id: int | None = None, all: bool = False) -> dict:
    with get_conn() as conn:
        if all:
            conn.execute(
                "UPDATE notifications SET is_read = 1, read_at = ? "
                "WHERE username = ? AND is_read = 0", (_now(), username),
            )
        elif notice_id:
            conn.execute(
                "UPDATE notifications SET is_read = 1, read_at = ? WHERE username = ? AND id = ?",
                (_now(), username, notice_id),
            )
        return {"unread": _unread(conn, username)}


def _unread(conn: sqlite3.Connection, username: str) -> int:
    row = conn.execute(
        "SELECT COUNT(*) AS c FROM notifications WHERE username = ? AND is_read = 0",
        (username,),
    ).fetchone()
    return int(row["c"] or 0)


def publish(usernames: list[str], kind: str, emoji: str, title: str,
            content: str, link: str = "") -> int:
    """运营 / 系统推送：为一批账号写入通知，返回写入条数。"""
    if not title or not usernames:
        return 0
    now = _now()
    # 同一批次共用一个随机批次号，避免同一秒内标题相同的推送被唯一键去重
    batch = uuid_lib.uuid4().hex[:12]
    rows = []
    for username in usernames:
        source_key = "push:{}:{}:{}:{}".format(now, batch, username, title[:40])
        rows.append((username, source_key, kind or "system", emoji or "🔔",
                     title, content or "", link or "", now))
    with get_conn() as conn:
        conn.executemany(
            """INSERT OR IGNORE INTO notifications
                   (username, source_key, kind, emoji, title, content, link, is_read, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)""",
            rows,
        )
    return len(rows)


if __name__ == "__main__":
    init_db()
    print(f"通知数据库已初始化：{DB_PATH}")
