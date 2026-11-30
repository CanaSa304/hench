"""管理员账号存储层。

数据库文件：server/manager/manager.db

表结构：
- admins  管理员账号登记表，以账号 UUID 为主键；
          任意被写入（记录）的 UUID 即视为“已标记为管理员”。

账号 UUID 说明：
- 这里的“UUID 账号”指能唯一标识一个账号的字符串，优先取账号的 uuid 字段
  （server/contact/chat.db 的 users.uuid，UUID v4，独立于 username）。
  传入的串若不是 uuid，也会兼容按 openid / username 匹配。
  写入时若能在共享用户库中找到对应账号，会自动补全 account 展示名，便于人工核对。
- 其它服务可直接 import 本模块的 is_admin(uuid) 来判断某账号是否为管理员。
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

# 共享的用户库（账号/openid 由 server/contact 维护）。可用环境变量覆盖。
_SHARED_DEFAULT = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))
SHARED_USERS_DB = os.environ.get("SHARED_USERS_DB", _SHARED_DEFAULT)

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "manager.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS admins (
    uuid         TEXT PRIMARY KEY,            -- 账号 UUID（openid / 唯一标识）
    account      TEXT NOT NULL DEFAULT '',    -- 账号名/昵称，便于展示
    note         TEXT NOT NULL DEFAULT '',    -- 备注（如添加原因）
    created_at   TEXT NOT NULL                -- 被标记为管理员的时间
);

CREATE TABLE IF NOT EXISTS members (
    uuid         TEXT PRIMARY KEY,            -- 被标记用户的账号 UUID
    account      TEXT NOT NULL DEFAULT '',    -- 账号名/昵称，便于展示
    role         TEXT NOT NULL DEFAULT '',    -- 身份标识：客服 / 运营 / 内容审核 / 普通成员 ...
    note         TEXT NOT NULL DEFAULT '',    -- 备注
    created_at   TEXT NOT NULL                -- 被标记时间
);
"""

# 账号唯一标识可能的字段名（按优先级尝试匹配共享用户库）
# 优先匹配独立的 uuid 字段；兼容历史传入的 openid / username。
_UUID_CANDIDATES = ("uuid", "openid", "username")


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
    """建表；兼容历史库缺失的列。"""
    with get_conn() as conn:
        conn.executescript(SCHEMA)
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(admins)").fetchall()]
        for col, ddl in (
            ("note", "ALTER TABLE admins ADD COLUMN note TEXT NOT NULL DEFAULT ''"),
        ):
            if col not in cols:
                conn.execute(ddl)


# ----------------------------- 共享用户库查询（只读，用于补全账号展示名） -----------------------------

def get_user_by_token(token: str) -> dict | None:
    """从共享用户库校验 token，返回 {id, username, uuid, nickname, avatar}；无效返回 None。"""
    if not token:
        return None
    if not os.path.exists(SHARED_USERS_DB):
        return None
    try:
        conn = sqlite3.connect(SHARED_USERS_DB, timeout=10)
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


def resolve_account(uuid: str) -> str:
    """在共享用户库按 openid / username 查找账号展示名；找不到返回空串。"""
    uuid = (uuid or "").strip()
    if not uuid or not os.path.exists(SHARED_USERS_DB):
        return ""
    try:
        conn = sqlite3.connect(SHARED_USERS_DB, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            for field in _UUID_CANDIDATES:
                row = conn.execute(
                    f"SELECT username, nickname FROM users WHERE {field} = ?", (uuid,)
                ).fetchone()
                if row is not None:
                    return row["nickname"] or row["username"] or ""
        finally:
            conn.close()
    except sqlite3.OperationalError:
        # users 表尚未初始化（contact 服务未启动过），视为无法解析
        return ""
    return ""


# ----------------------------- 管理员标记 -----------------------------

def _row_to_dict(row) -> dict:
    return {
        "uuid": row["uuid"],
        "account": row["account"],
        "note": row["note"],
        "createdAt": row["created_at"],
    }


def add_admin(uuid: str, account: str = "", note: str = "") -> dict:
    """记录一个管理员账号（以 UUID 为主键）。已存在则更新备注，幂等。

    被写入即视为“已标记为管理员”。返回最新记录。
    """
    uuid = (uuid or "").strip()
    if not uuid:
        raise ValueError("账号 UUID 不能为空")

    # 未显式传入展示名时，尝试从共享用户库解析
    if not account:
        account = resolve_account(uuid)
    account = (account or "").strip()
    note = (note or "").strip()
    now = _iso(datetime.now())

    with get_conn() as conn:
        row = conn.execute("SELECT 1 FROM admins WHERE uuid = ?", (uuid,)).fetchone()
        if row is None:
            conn.execute(
                "INSERT INTO admins (uuid, account, note, created_at) VALUES (?, ?, ?, ?)",
                (uuid, account, note, now),
            )
        else:
            conn.execute(
                "UPDATE admins SET account = ?, note = ?, created_at = ? WHERE uuid = ?",
                (account, note, now, uuid),
            )
    return get_admin(uuid)


def get_admin(uuid: str) -> dict | None:
    """查询单个管理员记录；无记录返回 None。"""
    uuid = (uuid or "").strip()
    if not uuid:
        return None
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM admins WHERE uuid = ?", (uuid,)).fetchone()
    return _row_to_dict(row) if row is not None else None


def is_admin(uuid: str) -> bool:
    """判断某账号 UUID 是否为管理员（供其它服务调用）。"""
    return get_admin(uuid) is not None


def list_admins(keyword: str = "") -> list[dict]:
    """列出所有管理员（按标记时间倒序）；支持按账号/备注关键字过滤。"""
    kw = (keyword or "").strip()
    with get_conn() as conn:
        if kw:
            like = f"%{kw}%"
            rows = conn.execute(
                """SELECT * FROM admins
                   WHERE uuid LIKE ? OR account LIKE ? OR note LIKE ?
                   ORDER BY created_at DESC""",
                (like, like, like),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM admins ORDER BY created_at DESC"
            ).fetchall()
    return [_row_to_dict(r) for r in rows]


def remove_admin(uuid: str) -> bool:
    """移除管理员标记（删除记录）；返回是否成功删除。"""
    uuid = (uuid or "").strip()
    if not uuid:
        return False
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM admins WHERE uuid = ?", (uuid,))
        return cur.rowcount > 0


# ----------------------------- 成员身份标记 -----------------------------

def _member_row_to_dict(row) -> dict:
    return {
        "uuid": row["uuid"],
        "account": row["account"],
        "role": row["role"],
        "note": row["note"],
        "createdAt": row["created_at"],
    }


def add_member(uuid: str, account: str = "", role: str = "", note: str = "") -> dict:
    """为某账号标记身份（成员）。已存在则更新身份与备注，幂等。

    role 表示身份/职能，例如「客服」。返回最新记录。
    """
    uuid = (uuid or "").strip()
    if not uuid:
        raise ValueError("账号 UUID 不能为空")
    role = (role or "").strip()
    if not role:
        raise ValueError("请选择要标记的身份")

    # 未显式传入展示名时，尝试从共享用户库解析
    if not account:
        account = resolve_account(uuid)
    account = (account or "").strip()
    note = (note or "").strip()
    now = _iso(datetime.now())

    with get_conn() as conn:
        row = conn.execute("SELECT 1 FROM members WHERE uuid = ?", (uuid,)).fetchone()
        if row is None:
            conn.execute(
                "INSERT INTO members (uuid, account, role, note, created_at) VALUES (?, ?, ?, ?, ?)",
                (uuid, account, role, note, now),
            )
        else:
            conn.execute(
                "UPDATE members SET account = ?, role = ?, note = ?, created_at = ? WHERE uuid = ?",
                (account, role, note, now, uuid),
            )
    return get_member(uuid)


def get_member(uuid: str) -> dict | None:
    """查询单个成员记录；无记录返回 None。"""
    uuid = (uuid or "").strip()
    if not uuid:
        return None
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM members WHERE uuid = ?", (uuid,)).fetchone()
    return _member_row_to_dict(row) if row is not None else None


def is_member(uuid: str) -> bool:
    """判断某账号是否已被标记身份。"""
    return get_member(uuid) is not None


def get_member_role(uuid: str) -> str | None:
    """返回某账号被标记的身份（role），未标记返回 None。"""
    rec = get_member(uuid)
    return rec["role"] if rec is not None else None


def list_members(keyword: str = "") -> list[dict]:
    """列出所有被标记身份的成员（按标记时间倒序）；支持关键字过滤。"""
    kw = (keyword or "").strip()
    with get_conn() as conn:
        if kw:
            like = f"%{kw}%"
            rows = conn.execute(
                """SELECT * FROM members
                   WHERE uuid LIKE ? OR account LIKE ? OR role LIKE ? OR note LIKE ?
                   ORDER BY created_at DESC""",
                (like, like, like, like),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM members ORDER BY created_at DESC"
            ).fetchall()
    return [_member_row_to_dict(r) for r in rows]


def remove_member(uuid: str) -> bool:
    """移除成员身份标记（删除记录）；返回是否成功删除。"""
    uuid = (uuid or "").strip()
    if not uuid:
        return False
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM members WHERE uuid = ?", (uuid,))
        return cur.rowcount > 0


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
