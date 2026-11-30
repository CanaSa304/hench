"""聊天数据的 SQLite 存储层。

数据库文件：server/contact/chat.db

表结构：
- contacts  会话（联系人），按 owner（用户标识）隔离，每个用户只看到自己的会话
- messages  消息（一个会话对应多条消息）

单独运行可初始化并写入示例数据：
    python db.py
"""
from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import uuid as _uuid
from contextlib import contextmanager
from datetime import datetime, timedelta

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "chat.db")

# 令牌有效期（天）：签发时写入 users.token_expires_at，过期后所有服务一律拒绝
TOKEN_TTL_DAYS = 30

# 管理员 / 成员身份服务库（server/manager/manager.db），其中 members 表登记了
# 被系统标注身份（如「客服」）的账号。客服会话从这里挑选真实账号。
MANAGER_DB_PATH = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "manager", "manager.db"))

# 客服身份标识：在 members.role 中标注为「客服」的账号，才可被系统分配为客服。
CUSTOMER_SERVICE_ROLE = "客服"

SCHEMA = """
CREATE TABLE IF NOT EXISTS contacts (
    id           TEXT PRIMARY KEY,
    owner        TEXT NOT NULL DEFAULT '',   -- 会话归属用户（token 对应的 username）
    name         TEXT NOT NULL,
    avatar       TEXT NOT NULL DEFAULT '',
    color        TEXT NOT NULL DEFAULT '#007aff',
    online       INTEGER NOT NULL DEFAULT 0,
    last_active  TEXT NOT NULL DEFAULT '',
    mute         INTEGER NOT NULL DEFAULT 0,
    draft        TEXT NOT NULL DEFAULT '',
    updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id  TEXT NOT NULL,
    sender      TEXT NOT NULL,          -- self: 我发出的  other: 对方发出的
    content     TEXT NOT NULL,
    is_read     INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_contact ON messages(contact_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages(contact_id, sender, is_read);

CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,
    uuid          TEXT NOT NULL DEFAULT '',   -- 账号唯一标识（UUID v4），独立于 username
    password_hash TEXT NOT NULL,
    openid        TEXT NOT NULL DEFAULT '',
    nickname      TEXT NOT NULL DEFAULT '',
    avatar        TEXT NOT NULL DEFAULT '',
    token         TEXT NOT NULL DEFAULT '',
    token_expires_at TEXT NOT NULL DEFAULT '',  -- 令牌过期时间（空 = 历史令牌，视为有效，登录后自动补上）
    created_at    TEXT NOT NULL,
    login_count    INTEGER NOT NULL DEFAULT 0,  -- 累计登录次数（含微信登录 / 静默登录 / 密码登录）
    first_login_at TEXT NOT NULL DEFAULT '',    -- 首次登录时间
    last_login_at  TEXT NOT NULL DEFAULT '',    -- 最近一次登录时间（可读）
    last_login_ip  TEXT NOT NULL DEFAULT '',    -- 最近一次登录 IP
    last_login_ts  INTEGER NOT NULL DEFAULT 0   -- 最近一次登录时间戳（Unix 秒）
);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _parse(value: str) -> datetime:
    return datetime.strptime(value, "%Y-%m-%d %H:%M:%S")


WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]


def format_time(value: str) -> str:
    """把数据库时间转成小程序列表展示用的短格式：10:24 / 昨天 / 周三 / 8月12日。"""
    try:
        dt = _parse(value)
    except (TypeError, ValueError):
        return ""

    now = datetime.now()
    if dt > now + timedelta(minutes=1):
        return dt.strftime("%H:%M")

    delta = now - dt
    if delta < timedelta(minutes=1):
        return "刚刚"
    if dt.date() == now.date():
        return dt.strftime("%H:%M")
    if dt.date() == (now - timedelta(days=1)).date():
        return "昨天"
    if delta < timedelta(days=7):
        return WEEKDAYS[dt.weekday()]
    if dt.year == now.year:
        return f"{dt.month}月{dt.day}日"
    return dt.strftime("%Y/%m/%d")


@contextmanager
def get_conn():
    """每次操作独立建立连接（Flask 多线程下使用安全）。"""
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def gen_uuid() -> str:
    """生成账号唯一标识（UUID v4，带连字符，与小程序端格式一致）。"""
    return str(_uuid.uuid4())


def _uuid_of(conn: sqlite3.Connection, row: sqlite3.Row) -> str:
    """返回用户 uuid；历史数据为空时即时补发并落库。

    兜底原因：uuid 只在登录/校验接口返回，前端完全依赖它展示与鉴权。
    若库中存在 uuid 为空的历史账号（旧版本建号、或库被手工迁移），启动时的
    init_db 未必被调用，接口就会一直返回空串，小程序只能显示「未获取到 UUID」。
    """
    value = (row["uuid"] or "").strip()
    if value:
        return value
    value = gen_uuid()
    conn.execute("UPDATE users SET uuid = ? WHERE id = ?", (value, row["id"]))
    return value


def init_db(seed: bool = True) -> None:
    """建表；补齐历史库缺失的列。"""
    with get_conn() as conn:
        conn.executescript(SCHEMA)
        # 兼容已有数据库：补齐 users / contacts 的列
        user_cols = [r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()]
        if "uuid" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN uuid TEXT NOT NULL DEFAULT ''")
        for col, ddl in (
            ("openid", "ALTER TABLE users ADD COLUMN openid TEXT NOT NULL DEFAULT ''"),
            ("nickname", "ALTER TABLE users ADD COLUMN nickname TEXT NOT NULL DEFAULT ''"),
            ("avatar", "ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''"),
            ("login_count", "ALTER TABLE users ADD COLUMN login_count INTEGER NOT NULL DEFAULT 0"),
            ("first_login_at", "ALTER TABLE users ADD COLUMN first_login_at TEXT NOT NULL DEFAULT ''"),
            ("last_login_at", "ALTER TABLE users ADD COLUMN last_login_at TEXT NOT NULL DEFAULT ''"),
            ("last_login_ip", "ALTER TABLE users ADD COLUMN last_login_ip TEXT NOT NULL DEFAULT ''"),
            ("last_login_ts", "ALTER TABLE users ADD COLUMN last_login_ts INTEGER NOT NULL DEFAULT 0"),
            ("token_expires_at", "ALTER TABLE users ADD COLUMN token_expires_at TEXT NOT NULL DEFAULT ''"),
        ):
            if col not in user_cols:
                conn.execute(ddl)

        # 存量用户补发 uuid（新注册/微信建号会自动带 uuid）
        for row in conn.execute("SELECT id FROM users WHERE uuid IS NULL OR uuid = ''").fetchall():
            conn.execute("UPDATE users SET uuid = ? WHERE id = ?", (gen_uuid(), row["id"]))
        # 保证 uuid 唯一（回填后已无空串，可安全建唯一索引）
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_uuid ON users(uuid)")

        contact_cols = [r["name"] for r in conn.execute("PRAGMA table_info(contacts)").fetchall()]
        if "owner" not in contact_cols:
            conn.execute("ALTER TABLE contacts ADD COLUMN owner TEXT NOT NULL DEFAULT ''")


# ----------------------------- 查询 -----------------------------

_LAST_MSG = "(SELECT content FROM messages m WHERE m.contact_id = c.id ORDER BY m.id DESC LIMIT 1)"
_LAST_TIME = "(SELECT created_at FROM messages m WHERE m.contact_id = c.id ORDER BY m.id DESC LIMIT 1)"


def list_chats(owner: str, keyword: str = "") -> list[dict]:
    """某用户的会话列表（含最后一条消息、未读数、展示用时间）。"""
    sql = f"""
        SELECT c.id, c.name, c.avatar, c.color, c.online, c.last_active, c.mute, c.draft,
               COALESCE({_LAST_MSG}, '') AS last_msg,
               {_LAST_TIME} AS last_time,
               (SELECT COUNT(*) FROM messages m
                  WHERE m.contact_id = c.id AND m.sender = 'other' AND m.is_read = 0) AS unread
        FROM contacts c
        WHERE c.owner = ?
    """
    params: list = [owner or ""]
    kw = (keyword or "").strip()
    if kw:
        sql += """ AND (c.name LIKE ?
                      OR EXISTS (SELECT 1 FROM messages m
                                 WHERE m.contact_id = c.id AND m.content LIKE ?)) """
        like = f"%{kw}%"
        params += [like, like]
    sql += f" ORDER BY COALESCE({_LAST_TIME}, c.updated_at) DESC"

    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()

    result = []
    for row in rows:
        item = dict(row)
        last_time = item.pop("last_time", None) or item.get("updated_at")
        item["time"] = format_time(last_time) if last_time else ""
        item["lastMsg"] = item.pop("last_msg", "")
        item["unread"] = item.get("unread", 0)
        item["mute"] = bool(item.get("mute"))
        item["online"] = bool(item.get("online"))
        result.append(item)

    total_unread = sum(x["unread"] for x in result)
    return {"list": result, "unreadTotal": total_unread}


# ----------------------------- 管理端：客户会话（联系商家） -----------------------------
# 消息方向以小程序（客户）视角存储：sender='self' 是客户发的，'other' 是商家/客服发的。
# 管理端因此把 self 显示为「客户」，other 显示为「商家回复」。

_ADMIN_CHAT_SELECT = """
    SELECT c.id, c.name, c.avatar, c.color, c.owner, c.updated_at,
           COALESCE(u.username, c.owner, '') AS account,
           COALESCE(u.uuid, '') AS uuid,
           COALESCE(u.nickname, '') AS nickname,
           COALESCE(u.avatar, '') AS user_avatar,
           (SELECT content     FROM messages m WHERE m.contact_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_msg,
           (SELECT sender      FROM messages m WHERE m.contact_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_sender,
           (SELECT created_at  FROM messages m WHERE m.contact_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_time,
           (SELECT COUNT(*)    FROM messages m WHERE m.contact_id = c.id) AS msg_count,
           (SELECT COUNT(*)    FROM messages m WHERE m.contact_id = c.id AND m.sender = 'self')  AS customer_count,
           (SELECT COUNT(*)    FROM messages m WHERE m.contact_id = c.id AND m.sender = 'other') AS merchant_count,
           (SELECT COUNT(*)    FROM messages m
              WHERE m.contact_id = c.id AND m.sender = 'self'
                AND m.id > COALESCE((SELECT MAX(r.id) FROM messages r
                                      WHERE r.contact_id = c.id AND r.sender = 'other'), 0)) AS unread
    FROM contacts c
    LEFT JOIN users u ON u.username = c.owner
"""


def _admin_chat_dict(row: sqlite3.Row) -> dict:
    item = dict(row)
    last_time = item.pop("last_time", None) or ""
    item["lastTime"] = last_time
    item["time"] = format_time(last_time) if last_time else ""
    item["lastMsg"] = item.pop("last_msg", "") or ""
    item["lastSender"] = item.pop("last_sender", "") or ""
    item["pending"] = bool(item.get("unread"))
    item["displayName"] = item.get("nickname") or item.get("account") or "未命名客户"
    return item


def list_admin_chats(keyword: str = "", pending: bool = False, limit: int = 200) -> list[dict]:
    """管理员：所有客户在小程序「联系商家」里产生的会话（按最近消息倒序）。

    keyword 支持客户账号 / 昵称 / UUID / 会话名 / 消息内容搜索；
    pending=True 只返回「客户最新消息尚未得到商家回复」的会话。
    """
    sql = "SELECT * FROM (" + _ADMIN_CHAT_SELECT + ") t WHERE t.msg_count > 0"
    params: list = []
    if pending:
        sql += " AND t.unread > 0"
    kw = (keyword or "").strip()
    if kw:
        sql += """ AND (t.name LIKE ? OR t.owner LIKE ? OR t.nickname LIKE ?
                        OR t.account LIKE ? OR t.uuid LIKE ? OR t.last_msg LIKE ?
                        OR EXISTS (SELECT 1 FROM messages m
                                    WHERE m.contact_id = t.id AND m.content LIKE ?))"""
        like = f"%{kw}%"
        params += [like] * 7
    sql += " ORDER BY COALESCE(t.last_time, t.updated_at) DESC, t.id DESC LIMIT ?"
    params.append(min(max(1, int(limit)), 500))
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [_admin_chat_dict(r) for r in rows]


def get_admin_chat(chat_id: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute(_ADMIN_CHAT_SELECT + " WHERE c.id = ?", (chat_id,)).fetchone()
    return _admin_chat_dict(row) if row is not None else None


def admin_chats_summary() -> dict:
    """管理员：客户咨询概览（会话数 / 客户数 / 客户消息数 / 待回复 / 今日咨询）。"""
    today = datetime.now().strftime("%Y-%m-%d")
    with get_conn() as conn:
        chats = conn.execute("SELECT COUNT(DISTINCT contact_id) AS c FROM messages").fetchone()["c"]
        customers = conn.execute(
            """SELECT COUNT(DISTINCT c.owner) AS c FROM contacts c
                WHERE EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = c.id)"""
        ).fetchone()["c"]
        customer_msgs = conn.execute(
            "SELECT COUNT(*) AS c FROM messages WHERE sender = 'self'"
        ).fetchone()["c"]
        today_msgs = conn.execute(
            "SELECT COUNT(*) AS c FROM messages WHERE sender = 'self' AND created_at >= ?",
            (today + " 00:00:00",),
        ).fetchone()["c"]
        pending = conn.execute(
            """SELECT COUNT(*) AS c FROM contacts c
                WHERE (SELECT MAX(m1.id) FROM messages m1
                        WHERE m1.contact_id = c.id AND m1.sender = 'self')
                      > COALESCE((SELECT MAX(m2.id) FROM messages m2
                                   WHERE m2.contact_id = c.id AND m2.sender = 'other'), 0)"""
        ).fetchone()["c"]
    return {
        "chats": chats, "customers": customers, "customerMessages": customer_msgs,
        "pending": pending, "todayMessages": today_msgs,
    }


def get_chat(chat_id: str, owner: str = "") -> dict | None:
    with get_conn() as conn:
        if owner:
            row = conn.execute(
                "SELECT * FROM contacts WHERE id = ? AND owner = ?", (chat_id, owner)
            ).fetchone()
        else:
            row = conn.execute("SELECT * FROM contacts WHERE id = ?", (chat_id,)).fetchone()
        if row is None:
            return None
        item = dict(row)
        last = conn.execute(
            "SELECT created_at FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 1",
            (chat_id,),
        ).fetchone()
    item["online"] = bool(item.get("online"))
    item["mute"] = bool(item.get("mute"))
    item["timeTip"] = format_time(last["created_at"]) if last else ""
    item["timeTip"] = f"今天 {item['timeTip']}" if item["timeTip"] and ":" in item["timeTip"] else item["timeTip"]
    return item


def get_messages(chat_id: str, owner: str = "", limit: int = 200) -> list[dict]:
    with get_conn() as conn:
        # 校验会话归属
        if owner:
            ok = conn.execute(
                "SELECT 1 FROM contacts WHERE id = ? AND owner = ?", (chat_id, owner)
            ).fetchone()
            if ok is None:
                return []
        # 先取最新 limit 条，再按时间正序返回，避免历史消息过多时新消息永远看不到
        rows = conn.execute(
            """SELECT * FROM (
                   SELECT id, sender AS type, content, created_at, is_read
                   FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT ?
               ) ORDER BY id ASC""",
            (chat_id, limit),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "type": r["type"],
            "content": r["content"],
            "time": format_time(r["created_at"]),
            "createdAt": r["created_at"],
        }
        for r in rows
    ]


# ----------------------------- 写入 -----------------------------

def add_message(chat_id: str, content: str, sender: str = "self", owner: str = "") -> dict | None:
    """新增一条消息。sender: self(我) / other(对方)。对方消息记为未读。"""
    content = (content or "").strip()
    if not content:
        return None
    if sender not in ("self", "other"):
        sender = "self"

    now = datetime.now()
    is_read = 1 if sender == "self" else 0
    with get_conn() as conn:
        if owner:
            exists = conn.execute(
                "SELECT 1 FROM contacts WHERE id = ? AND owner = ?", (chat_id, owner)
            ).fetchone()
        else:
            exists = conn.execute("SELECT 1 FROM contacts WHERE id = ?", (chat_id,)).fetchone()
        if exists is None:
            return None
        cur = conn.execute(
            """INSERT INTO messages (contact_id, sender, content, is_read, created_at)
               VALUES (?, ?, ?, ?, ?)""",
            (chat_id, sender, content, is_read, _iso(now)),
        )
        conn.execute(
            "UPDATE contacts SET updated_at = ?, draft = '' WHERE id = ?", (_iso(now), chat_id)
        )
        msg_id = cur.lastrowid

    return {
        "id": msg_id,
        "type": sender,
        "content": content,
        "time": format_time(_iso(now)),
        "createdAt": _iso(now),
    }


def mark_read(chat_id: str, owner: str = "") -> int:
    """把某个会话中对方的消息标记为已读，返回受影响行数。"""
    with get_conn() as conn:
        if owner:
            ok = conn.execute(
                "SELECT 1 FROM contacts WHERE id = ? AND owner = ?", (chat_id, owner)
            ).fetchone()
            if ok is None:
                return 0
        cur = conn.execute(
            "UPDATE messages SET is_read = 1 WHERE contact_id = ? AND sender = 'other' AND is_read = 0",
            (chat_id,),
        )
        return cur.rowcount


def mark_all_read(owner: str = "") -> int:
    with get_conn() as conn:
        if owner:
            cur = conn.execute(
                """UPDATE messages SET is_read = 1
                   WHERE sender = 'other' AND is_read = 0
                     AND contact_id IN (SELECT id FROM contacts WHERE owner = ?)""",
                (owner,),
            )
        else:
            cur = conn.execute(
                "UPDATE messages SET is_read = 1 WHERE sender = 'other' AND is_read = 0"
            )
        return cur.rowcount


def save_draft(chat_id: str, draft: str, owner: str = "") -> bool:
    with get_conn() as conn:
        if owner:
            cur = conn.execute(
                "UPDATE contacts SET draft = ? WHERE id = ? AND owner = ?",
                (draft or "", chat_id, owner),
            )
        else:
            cur = conn.execute("UPDATE contacts SET draft = ? WHERE id = ?", (draft or "", chat_id))
        return cur.rowcount > 0


def create_contact(
    owner: str,
    name: str,
    avatar: str = "",
    color: str = "#007aff",
    online: int = 0,
    last_active: str = "",
    contact_id: str | None = None,
) -> dict:
    """为某个用户创建一条会话，返回会话详情。"""
    owner = owner or ""
    cid = contact_id or ("c_" + secrets.token_hex(12))
    now = _iso(datetime.now())
    with get_conn() as conn:
        conn.execute(
            """INSERT OR REPLACE INTO contacts
               (id, owner, name, avatar, color, online, last_active, mute, draft, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 0, '', ?)""",
            (cid, owner, name, avatar, color, online, last_active or "刚刚", now),
        )
    return get_chat(cid, owner) or {
        "id": cid, "owner": owner, "name": name, "avatar": avatar,
        "color": color, "online": bool(online), "mute": False,
        "draft": "", "lastMsg": "", "time": "", "unread": 0,
    }


def _manager_conn():
    """打开管理员库（server/manager/manager.db）；库或表不存在返回 None。"""
    if not os.path.exists(MANAGER_DB_PATH):
        return None
    try:
        conn = sqlite3.connect(MANAGER_DB_PATH, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("SELECT 1 FROM admins LIMIT 1")
    except sqlite3.OperationalError:
        return None
    return conn


def admin_count() -> int:
    """已登记的管理员数量；用于判断是否处于「首位管理员」引导阶段。"""
    conn = _manager_conn()
    if conn is None:
        return 0
    try:
        row = conn.execute("SELECT COUNT(*) AS n FROM admins").fetchone()
        return int(row["n"] or 0)
    finally:
        conn.close()


def is_admin_uuid(uuid: str) -> bool:
    """判断某账号 UUID 是否已被登记为管理员。"""
    uuid = (uuid or "").strip()
    if not uuid:
        return False
    conn = _manager_conn()
    if conn is None:
        return False
    try:
        return conn.execute("SELECT 1 FROM admins WHERE uuid = ?", (uuid,)).fetchone() is not None
    finally:
        conn.close()


def _resolve_user_by_uuid(target_uuid: str) -> dict | None:
    """在共享用户库（chat.db）按 uuid 解析真实账号（username/nickname/avatar）。"""
    target_uuid = (target_uuid or "").strip()
    if not target_uuid:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT username, nickname, avatar FROM users WHERE uuid = ?", (target_uuid,)
        ).fetchone()
    if row is None:
        return None
    return {
        "uuid": target_uuid,
        "username": row["username"],
        "nickname": row["nickname"],
        "avatar": row["avatar"],
    }


def list_customer_service_accounts() -> list[dict]:
    """读取系统标注身份为「客服」的成员，并解析为真实账号。

    数据来源：server/manager/manager.db 的 members 表（role='客服'）。
    仅返回在共享用户库中确实存在的账号，避免出现“幽灵客服”。
    """
    if not os.path.exists(MANAGER_DB_PATH):
        return []
    try:
        mconn = sqlite3.connect(MANAGER_DB_PATH, timeout=10)
        mconn.row_factory = sqlite3.Row
        try:
            rows = mconn.execute(
                "SELECT uuid, account FROM members WHERE TRIM(role) = ? ORDER BY created_at ASC",
                (CUSTOMER_SERVICE_ROLE,),
            ).fetchall()
        finally:
            mconn.close()
    except sqlite3.OperationalError:
        return []

    result = []
    for r in rows:
        info = _resolve_user_by_uuid(r["uuid"])
        if info is None:
            continue
        # 优先用成员登记时的展示名，其次用账号昵称
        info["account"] = (r["account"] or info["nickname"] or info["username"])
        result.append(info)
    return result


def assign_customer_service(user_key: str) -> dict | None:
    """系统分配：从身份为「客服」的成员中，为该用户稳定地挑选一名客服。

    分配策略：以 user_key（优先 uuid，其次 owner）的哈希决定下标，保证同一用户
    始终分配到同一名客服，且多名客服之间分布均匀。返回被选中客服的真实账号，
    若无任何客服则返回 None。
    """
    candidates = list_customer_service_accounts()
    if not candidates:
        return None
    key = (user_key or "").strip()
    digest = hashlib.md5(key.encode("utf-8")).hexdigest()
    index = int(digest, 16) % len(candidates)
    return candidates[index]


def find_or_create_customer_service(owner: str, user_uuid: str = "") -> dict:
    """为用户分配一名系统客服（身份为「客服」的真实账号），并创建会话。

    客服选择：系统标注身份为「客服」的用户；系统按 owner/uuid 稳定地分配其中一名。
    若系统中尚未配置任何客服，则返回提示（不再使用内置虚拟客服）。
    同一用户与同一名客服只创建一次会话（会话 id 固定）。
    """
    owner = owner or ""
    cs = assign_customer_service(user_uuid or owner)
    if cs is None:
        raise ValueError("系统暂未配置客服，请联系管理员为账号标记「客服」身份")

    cs_key = re.sub(r"\W", "", cs["username"])[:20] or "cs"
    owner_key = re.sub(r"\W", "", owner)[:20] or "me"
    cid = "cs_" + owner_key + "_" + cs_key
    name = cs["account"] or cs["nickname"] or cs["username"]
    avatar = cs["avatar"] or "客"
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id FROM contacts WHERE id = ? AND owner = ?", (cid, owner)
        ).fetchone()
        if row is None:
            conn.execute(
                """INSERT INTO contacts
                   (id, owner, name, avatar, color, online, last_active, mute, draft, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, 0, '', ?)""",
                (cid, owner, name, avatar, "#ff8c00", 1, "刚刚", _iso(datetime.now())),
            )
    chat = get_chat(cid, owner)
    chat["customerServiceUuid"] = cs["uuid"]
    chat["customerServiceUsername"] = cs["username"]
    return chat


def _seed_demo_chats(conn: sqlite3.Connection, owner: str) -> None:
    """（已废弃）早期全局示例数据；现改为按用户隔离，新用户默认无任何会话。"""
    return None


# ----------------------------- 账号认证 -----------------------------

_USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,20}$")


# ----------------------------- 密码动态加密（随机盐 + 服务端 pepper） -----------------------------

# pepper 持久化文件：首次运行随机生成，后续复用；不进数据库，数据库泄露也无法离线破解。
_PEPPER_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".pepper")
_PBKDF2_ALGO = "pbkdf2_sha256"
_PBKDF2_ITERATIONS = 200_000
_PEPPER = None  # 进程内缓存


def _load_pepper() -> str:
    """加载服务端 pepper：首次运行随机生成并落盘，重启后保持一致。"""
    global _PEPPER
    if _PEPPER is not None:
        return _PEPPER
    try:
        with open(_PEPPER_PATH, "r", encoding="utf-8") as f:
            pepper = f.read().strip()
        if pepper:
            _PEPPER = pepper
            return _PEPPER
    except FileNotFoundError:
        pass
    pepper = secrets.token_hex(32)
    with open(_PEPPER_PATH, "w", encoding="utf-8") as f:
        f.write(pepper)
    _PEPPER = pepper
    return _PEPPER


def hash_password(password: str) -> str:
    """动态加密密码：每次调用生成新的随机 salt，结合服务端 pepper 做 PBKDF2。

    返回格式：pbkdf2_sha256$iterations$salt$hash（均十六进制）。
    相同明文每次密文都不同（salt 随机），即“动态加密”。
    """
    pepper = _load_pepper()
    salt = secrets.token_hex(16)  # 16 字节随机盐，每次不同
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        (pepper + salt).encode("utf-8"),
        _PBKDF2_ITERATIONS,
    )
    return f"{_PBKDF2_ALGO}${_PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    """校验明文密码与存储的动态密文是否匹配；格式不符直接返回 False。"""
    if not stored or "$" not in stored:
        return False
    try:
        algo, iters_s, salt, hash_hex = stored.split("$")
    except ValueError:
        return False
    if algo != _PBKDF2_ALGO:
        return False
    try:
        iterations = int(iters_s)
    except ValueError:
        return False
    pepper = _load_pepper()
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        (pepper + salt).encode("utf-8"),
        iterations,
    )
    return hmac.compare_digest(dk.hex(), hash_hex)


def rename_user(old_username: str, new_username: str) -> dict:
    """修改账号名（主键），并级联更新其会话归属 owner。

    返回新的 {username, uuid}（uuid 不变）；失败抛出 ValueError。
    """
    old_username = (old_username or "").strip()
    new_username = (new_username or "").strip()
    if not _USERNAME_RE.match(new_username):
        raise ValueError("账号需为 3-20 位字母、数字或下划线")
    if old_username == new_username:
        raise ValueError("新账号名与原账号名相同")
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (new_username,)).fetchone():
            raise ValueError("该账号名已被占用")
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (old_username,)).fetchone() is None:
            raise ValueError("原账号不存在")
        row = conn.execute("SELECT uuid FROM users WHERE username = ?", (old_username,)).fetchone()
        conn.execute("UPDATE users SET username = ? WHERE username = ?", (new_username, old_username))
        conn.execute("UPDATE contacts SET owner = ? WHERE owner = ?", (new_username, old_username))
    return {"username": new_username, "uuid": row["uuid"] or ""}


def _issue_token(conn, user_id: int) -> str:
    """为指定用户生成并写入新令牌（带有效期），返回 token 串。"""
    token = "tk_" + secrets.token_hex(16)
    expires_at = _iso(datetime.now() + timedelta(days=TOKEN_TTL_DAYS))
    conn.execute(
        "UPDATE users SET token = ?, token_expires_at = ? WHERE id = ?",
        (token, expires_at, user_id),
    )
    return token


# ----------------------------- 登录统计（次数 / 时间 / IP / 时间戳） -----------------------------

def record_login(user_id: int, ip: str = "") -> dict:
    """记录一次登录：累计次数 +1，并更新最近登录时间 / IP / 时间戳。

    返回本次登录的统计信息，其中 firstLogin 表示这是该账号的首次登录
    （小程序据此弹出「授权微信昵称头像」的全屏弹窗）。
    """
    now = datetime.now()
    now_iso = _iso(now)
    now_ts = int(now.timestamp())
    ip = (ip or "").strip()[:64]

    with get_conn() as conn:
        row = conn.execute(
            "SELECT login_count, first_login_at FROM users WHERE id = ?", (user_id,)
        ).fetchone()
        if row is None:
            return {
                "loginCount": 0, "firstLogin": False, "firstLoginAt": "",
                "lastLoginAt": "", "lastLoginIp": "", "lastLoginTs": 0,
                "loginAt": now_iso, "loginIp": ip, "loginTs": now_ts,
            }
        count = (row["login_count"] or 0) + 1
        first_at = (row["first_login_at"] or "").strip() or now_iso
        conn.execute(
            """UPDATE users
               SET login_count = ?, first_login_at = ?, last_login_at = ?,
                   last_login_ip = ?, last_login_ts = ?
               WHERE id = ?""",
            (count, first_at, now_iso, ip, now_ts, user_id),
        )

    return {
        "loginCount": count,
        "firstLogin": count == 1,
        "firstLoginAt": first_at,
        "lastLoginAt": now_iso,
        "lastLoginIp": ip,
        "lastLoginTs": now_ts,
        "loginAt": now_iso,
        "loginIp": ip,
        "loginTs": now_ts,
    }


def get_login_stats(user_id: int) -> dict:
    """查询账号的登录统计（不写库）；账号不存在返回空统计。"""
    with get_conn() as conn:
        row = conn.execute(
            """SELECT login_count, first_login_at, last_login_at, last_login_ip, last_login_ts
               FROM users WHERE id = ?""",
            (user_id,),
        ).fetchone()
    if row is None:
        return {
            "loginCount": 0, "firstLogin": False, "firstLoginAt": "",
            "lastLoginAt": "", "lastLoginIp": "", "lastLoginTs": 0,
        }
    count = row["login_count"] or 0
    return {
        "loginCount": count,
        "firstLogin": count == 1,
        "firstLoginAt": row["first_login_at"] or "",
        "lastLoginAt": row["last_login_at"] or "",
        "lastLoginIp": row["last_login_ip"] or "",
        "lastLoginTs": row["last_login_ts"] or 0,
    }


def update_user_profile(user_id: int, nickname: str | None = None,
                        avatar: str | None = None) -> dict | None:
    """更新账号主资料（昵称 / 头像），登录接口返回的就是这里的值。

    - nickname 传 None 表示不修改；传空串表示清空
    - avatar 为头像文件名（由资料服务上传后返回），不是外链 URL
    返回 {username, uuid, nickname, avatar}；账号不存在返回 None。
    """
    sets, params = [], []
    if nickname is not None:
        sets.append("nickname = ?")
        params.append(str(nickname).strip()[:40])
    if avatar is not None:
        sets.append("avatar = ?")
        params.append(str(avatar).strip()[:120])
    with get_conn() as conn:
        if sets:
            conn.execute(
                f"UPDATE users SET {', '.join(sets)} WHERE id = ?", (*params, user_id)
            )
        row = conn.execute(
            "SELECT username, uuid, nickname, avatar FROM users WHERE id = ?", (user_id,)
        ).fetchone()
        if row is None:
            return None
        user_uuid = _uuid_of(conn, row)
    return {
        "username": row["username"],
        "uuid": user_uuid,
        "nickname": row["nickname"] or "",
        "avatar": row["avatar"] or "",
    }


def find_or_create_wechat_user(openid: str, nickname: str = "", avatar: str = "") -> dict:
    """按微信 openid 查找用户；不存在则自动注册（新用户自动建号）。
    返回 {id, username, uuid, token, nickname, avatar}。"""
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, username, uuid, token, nickname, avatar FROM users WHERE openid = ?", (openid,)
        ).fetchone()
        if row is not None:
            token = row["token"] or _issue_token(conn, row["id"])
            # 同步微信侧最新昵称/头像
            new_nick = nickname or row["nickname"] or ""
            new_ava = avatar or row["avatar"] or ""
            if (nickname and nickname != row["nickname"]) or (avatar and avatar != row["avatar"]):
                conn.execute(
                    "UPDATE users SET nickname = ?, avatar = ? WHERE id = ?",
                    (new_nick, new_ava, row["id"]),
                )
            return {
                "id": row["id"], "username": row["username"], "uuid": _uuid_of(conn, row),
                "token": token,
                "nickname": new_nick, "avatar": new_ava,
            }

        # 新用户：用 openid 派生稳定且唯一的账号名
        base = "wx_" + re.sub(r"\W", "", openid)[-10:]
        username = base
        suffix = 1
        while conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            suffix += 1
            username = f"{base}{suffix}"

        user_uuid = gen_uuid()
        password_hash = hash_password(secrets.token_hex(8))
        now = _iso(datetime.now())
        cur = conn.execute(
            """INSERT INTO users (username, uuid, password_hash, openid, nickname, avatar, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (username, user_uuid, password_hash, openid, nickname or "", avatar or "", now),
        )
        user_id = cur.lastrowid
        token = _issue_token(conn, user_id)
    # 新用户默认没有任何会话（聊天记录），保持联系页为空
    return {
        "id": user_id, "username": username, "uuid": user_uuid,
        "token": token,
        "nickname": nickname or "", "avatar": avatar or "",
    }


def bind_wechat_to_user(user_id: int, openid: str, nickname: str = "", avatar: str = "") -> dict:
    """把指定账号绑定到某个微信 openid（同一微信只能绑定一个账号）。
    返回 {username, uuid, nickname, avatar}。"""
    with get_conn() as conn:
        clash = conn.execute(
            "SELECT id, username FROM users WHERE openid = ? AND id <> ?", (openid, user_id)
        ).fetchone()
        if clash is not None:
            raise ValueError("该微信已绑定账号「" + clash["username"] + "」，无法重复绑定")
        conn.execute(
            """UPDATE users
               SET openid = ?,
                   nickname = COALESCE(NULLIF(?, ''), nickname),
                   avatar = COALESCE(NULLIF(?, ''), avatar)
               WHERE id = ?""",
            (openid, nickname or "", avatar or "", user_id),
        )
        row = conn.execute(
            "SELECT username, uuid, nickname, avatar FROM users WHERE id = ?", (user_id,)
        ).fetchone()
    return {
        "username": row["username"], "uuid": row["uuid"] or "",
        "nickname": row["nickname"], "avatar": row["avatar"],
    }


def get_user_by_openid(openid: str) -> dict | None:
    """按微信 openid 查找已绑定账号（仅查询，不自动创建）。

    用于小程序启动时的静默自动登录：找到则返回新签发的 token，
    找不到（未绑定微信）返回 None，由调用方回退到其它登录方式。
    """
    if not openid:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, username, uuid, nickname, avatar FROM users WHERE openid = ? AND openid != ''",
            (openid,),
        ).fetchone()
        if row is None:
            return None
        token = _issue_token(conn, row["id"])
        user_uuid = _uuid_of(conn, row)
    return {
        "id": row["id"],
        "username": row["username"],
        "uuid": user_uuid,
        "nickname": row["nickname"],
        "avatar": row["avatar"],
        "token": token,
    }


def get_user_by_uuid(uuid: str) -> dict | None:
    """按账号 UUID 查找用户并返回可用 token（管理后台凭 UUID 登录用）。

    优先复用账号当前 token：若每次后台登录都重新签发，会把小程序等其它端已登录的
    token 顶掉（本系统一个账号只保留一个 token），反之亦然，两边都记不住登录状态。
    仅当账号还没有 token（从未登录过）时才新签发。
    """
    uuid = (uuid or "").strip()
    if not uuid:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, username, uuid, nickname, avatar, token FROM users WHERE uuid = ?", (uuid,)
        ).fetchone()
        if row is None:
            return None
        token = row["token"] or _issue_token(conn, row["id"])
        user_uuid = _uuid_of(conn, row)
    return {
        "id": row["id"],
        "username": row["username"],
        "uuid": user_uuid,
        "nickname": row["nickname"] or "",
        "avatar": row["avatar"] or "",
        "token": token,
    }


def get_user_by_token(token: str) -> dict | None:
    if not token:
        return None
    with get_conn() as conn:
        row = conn.execute(
            """SELECT id, username, uuid, token, nickname, avatar, openid
               FROM users
               WHERE token = ? AND (token_expires_at = '' OR token_expires_at > ?)""",
            (token, _iso(datetime.now())),
        ).fetchone()
        if row is None or row["token"] != token:
            return None
        return {
            "id": row["id"],
            "username": row["username"],
            "uuid": _uuid_of(conn, row),
            "nickname": row["nickname"],
            "avatar": row["avatar"],
            "wechat_bound": bool(row["openid"]),
        }


def list_users(keyword: str = "", page: int = 1, limit: int = 20, role: str = "") -> dict:
    """管理员：分页列出小程序账号（含登录统计）。

    支持账号 / 昵称 / UUID 模糊搜索，以及 role=admin|member|wechat 身份过滤
    （管理员 / 成员身份来自 manager 库，按 uuid 关联过滤，保证分页总数准确）。
    """
    try:
        page = max(1, int(page))
    except (TypeError, ValueError):
        page = 1
    try:
        limit = min(max(1, int(limit)), 200)
    except (TypeError, ValueError):
        limit = 20
    offset = (page - 1) * limit
    keyword = (keyword or "").strip()
    role = (role or "").strip()
    ident = _admin_uuid_set()
    where = []
    params: list = []
    if keyword:
        where.append("(username LIKE ? OR nickname LIKE ? OR uuid LIKE ?)")
        like = "%" + keyword + "%"
        params.extend([like, like, like])
    if role in ("admin", "member"):
        uuids = sorted(ident["admins"] if role == "admin" else ident["members"])
        if not uuids:
            return {"list": [], "total": 0, "page": page, "limit": limit}
        where.append("uuid IN (" + ",".join("?" * len(uuids)) + ")")
        params.extend(uuids)
    elif role == "wechat":
        where.append("openid != ''")
    clause = (" WHERE " + " AND ".join(where)) if where else ""
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM users" + clause, params).fetchone()["c"]
        rows = conn.execute(
            """SELECT id, username, uuid, nickname, avatar, created_at,
                      login_count, first_login_at, last_login_at, last_login_ip,
                      (openid != '') AS wechat_bound
               FROM users""" + clause + " ORDER BY id DESC LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
        result = []
        for r in rows:
            user_uuid = r["uuid"] or ""
            result.append({
                "id": r["id"],
                "username": r["username"],
                "uuid": user_uuid,
                "nickname": r["nickname"] or "",
                "avatar": r["avatar"] or "",
                "created_at": r["created_at"],
                "login_count": r["login_count"] or 0,
                "first_login_at": r["first_login_at"] or "",
                "last_login_at": r["last_login_at"] or "",
                "last_login_ip": r["last_login_ip"] or "",
                "wechat_bound": bool(r["wechat_bound"]),
                "is_admin": user_uuid in ident["admins"],
                "is_member": user_uuid in ident["members"],
            })
    return {"list": result, "total": total, "page": page, "limit": limit}


def _admin_uuid_set(admin_table: str = "admins", member_table: str = "members") -> dict:
    """读取管理员库中的 uuid 集合（用于用户列表标记身份）；库不可用时返回空集合。"""
    out = {"admins": set(), "members": set()}
    if not os.path.exists(MANAGER_DB_PATH):
        return out
    try:
        conn = sqlite3.connect(MANAGER_DB_PATH, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            for key, table in (("admins", admin_table), ("members", member_table)):
                try:
                    out[key] = {r["uuid"] for r in conn.execute(
                        "SELECT uuid FROM " + table).fetchall() if r["uuid"]}
                except sqlite3.OperationalError:
                    pass
        finally:
            conn.close()
    except sqlite3.OperationalError:
        pass
    return out


def get_user_summary() -> dict:
    """管理员：账号总览（总数 / 今日新增 / 今日活跃 / 微信绑定数）。"""
    today = datetime.now().strftime("%Y-%m-%d")
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
        today_new = conn.execute(
            "SELECT COUNT(*) AS c FROM users WHERE created_at >= ?", (today + " 00:00:00",)
        ).fetchone()["c"]
        today_active = conn.execute(
            "SELECT COUNT(*) AS c FROM users WHERE last_login_at >= ?", (today + " 00:00:00",)
        ).fetchone()["c"]
        wechat = conn.execute(
            "SELECT COUNT(*) AS c FROM users WHERE openid != ''"
        ).fetchone()["c"]
    return {
        "total": total, "todayNew": today_new,
        "todayActive": today_active, "wechatBound": wechat,
    }


# ----------------------------- 账号 + 密码 注册 / 登录 -----------------------------

def register_user(username: str, password: str) -> dict:
    """账号 + 密码注册：用户名唯一校验 + 动态加密存储，成功返回 {id, username, uuid, token}。"""
    username = (username or "").strip()
    password = password or ""
    if not _USERNAME_RE.match(username):
        raise ValueError("账号需为 3-20 位字母、数字或下划线")
    if len(password) < 6:
        raise ValueError("密码至少 6 位")
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            raise ValueError("该账号名已被占用")
        user_uuid = gen_uuid()
        password_hash = hash_password(password)
        now = _iso(datetime.now())
        cur = conn.execute(
            """INSERT INTO users (username, uuid, password_hash, created_at)
               VALUES (?, ?, ?, ?)""",
            (username, user_uuid, password_hash, now),
        )
        user_id = cur.lastrowid
        token = _issue_token(conn, user_id)
    return {"id": user_id, "username": username, "uuid": user_uuid, "token": token}


def verify_user_credentials(username: str, password: str) -> dict | None:
    """只校验账号密码并返回最小用户信息，不签发 / 轮换 token。

    远程 UUID 查询等只读场景不能用 authenticate_user()：后者会 _issue_token()
    覆盖 users.token，把小程序端已登录的会话挤下线。
    """
    username = (username or "").strip()
    password = password or ""
    if not username or not password:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, username, uuid, password_hash FROM users WHERE username = ?",
            (username,),
        ).fetchone()
        if row is None or not verify_password(password, row["password_hash"]):
            return None
        return {
            "id": row["id"],
            "username": row["username"],
            "uuid": _uuid_of(conn, row),
        }


def authenticate_user(username: str, password: str) -> dict | None:
    """账号 + 密码登录：校验动态密文，成功签发新 token 并返回用户信息。失败返回 None。"""
    username = (username or "").strip()
    password = password or ""
    if not username or not password:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, username, uuid, password_hash, nickname, avatar FROM users WHERE username = ?",
            (username,),
        ).fetchone()
        if row is None:
            return None
        # 微信占位账号的 password_hash 格式不同，verify_password 会返回 False
        if not verify_password(password, row["password_hash"]):
            return None
        token = _issue_token(conn, row["id"])
        user_uuid = _uuid_of(conn, row)
    return {
        "id": row["id"],
        "username": row["username"],
        "uuid": user_uuid,
        "nickname": row["nickname"] or "",
        "avatar": row["avatar"] or "",
        "token": token,
    }


if __name__ == "__main__":
    init_db()
    # 演示：列出某个用户的会话（默认空用户，应为空）
    data = list_chats("")
    print(f"数据库已初始化：{DB_PATH}")
    print(f"会话数：{len(data['list'])}，未读总数：{data['unreadTotal']}")
    for c in data["list"]:
        print(f"  [{c['id']}] {c['name']}  未读 {c['unread']}  {c['time']}  {c['lastMsg'][:20]}")
