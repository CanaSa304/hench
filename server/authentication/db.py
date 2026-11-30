"""身份认证服务存储层。

数据库文件：server/authentication/auth.db

表结构：
- verifications  实名认证记录，按 username 隔离（一个账号一条）

令牌与账号归属由 账号服务（server/contact/chat.db）维护，
本服务通过 SHARED_USERS_DB 读取 token 对应的 username 完成身份鉴别。
"""
from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime

# 共享的用户库（账号/令牌由 server/contact 维护）。可用环境变量覆盖。
_SHARED_DEFAULT = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))
SHARED_USERS_DB = os.environ.get("SHARED_USERS_DB", _SHARED_DEFAULT)

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "auth.db")

# 证件号哈希用的服务端盐（禁止明文 SHA-256，避免库泄露后被彩虹表反查）
_PEPPER_PATH = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", ".id_pepper"))

# 是否自动通过实名认证：默认关闭（需管理员在后台审核），联调可设 REALNAME_AUTO_APPROVE=1
AUTO_APPROVE = os.environ.get("REALNAME_AUTO_APPROVE", "") == "1"

SCHEMA = """
CREATE TABLE IF NOT EXISTS verifications (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,
    real_name     TEXT NOT NULL DEFAULT '',
    id_type       TEXT NOT NULL DEFAULT 'id_card',   -- id_card(身份证) | passport(护照)
    id_hash       TEXT NOT NULL DEFAULT '',          -- 证件号哈希（用于校验，不存明文）
    id_mask       TEXT NOT NULL DEFAULT '',          -- 脱敏展示：*******1234
    status        TEXT NOT NULL DEFAULT 'approved',  -- approved | rejected | pending
    reject_reason TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    verified_at   TEXT NOT NULL DEFAULT '',
    updated_at    TEXT NOT NULL
);
"""

# 证件类型展示文案
ID_TYPE_LABELS = {"id_card": "身份证", "passport": "护照"}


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
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(verifications)").fetchall()]
        for col, ddl in (
            ("reject_reason", "ALTER TABLE verifications ADD COLUMN reject_reason TEXT NOT NULL DEFAULT ''"),
            ("verified_at", "ALTER TABLE verifications ADD COLUMN verified_at TEXT NOT NULL DEFAULT ''"),
        ):
            if col not in cols:
                conn.execute(ddl)


# ----------------------------- 账号/令牌校验（读取共享库） -----------------------------

def get_user_by_token(token: str) -> dict | None:
    """从共享用户库校验 token，返回 {id, username, uuid}；无效/未初始化返回 None。"""
    if not token:
        return None
    if not os.path.exists(SHARED_USERS_DB):
        return None
    try:
        conn = sqlite3.connect(SHARED_USERS_DB, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute(
                "SELECT id, username, uuid FROM users "
                "WHERE token = ? AND (token_expires_at = '' OR token_expires_at > datetime('now','localtime'))",
                (token,),
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.OperationalError:
        # users 表尚未初始化（contact 服务未启动过），视为未登录
        return None
    if row is None:
        return None
    return {"id": row["id"], "username": row["username"], "uuid": row["uuid"] or ""}


# ----------------------------- 认证记录 -----------------------------

def _pepper() -> bytes:
    """读取（或首次生成）服务端盐，环境变量 ID_PEPPER 优先。"""
    env = os.environ.get("ID_PEPPER", "").strip()
    if env:
        return env.encode("utf-8")
    try:
        with open(_PEPPER_PATH, "rb") as f:
            data = f.read().strip()
            if data:
                return data
    except OSError:
        pass
    data = secrets.token_hex(32).encode("utf-8")
    with open(_PEPPER_PATH, "wb") as f:
        f.write(data)
    try:
        os.chmod(_PEPPER_PATH, 0o600)
    except OSError:
        pass
    return data


def _hash_id(id_number: str) -> str:
    """HMAC-SHA256 哈希证件号：不落明文，且无法用彩虹表反查。"""
    return hmac.new(_pepper(), id_number.strip().upper().encode("utf-8"),
                    hashlib.sha256).hexdigest()


def _mask_id(id_number: str) -> str:
    """脱敏：仅保留末 4 位。"""
    s = id_number.strip()
    if len(s) <= 4:
        return "*" * len(s)
    return "*" * (len(s) - 4) + s[-4:]


def _row_to_dict(row) -> dict:
    return {
        "id": row["id"],
        "username": row["username"],
        "realName": row["real_name"],
        "idType": row["id_type"],
        "idMask": row["id_mask"],
        "status": row["status"],
        "rejectReason": row["reject_reason"],
        "submittedAt": row["created_at"],
        "verifiedAt": row["verified_at"] or "",
        "updatedAt": row["updated_at"],
    }


def get_verification(username: str) -> dict | None:
    """查询某账号的认证记录；无记录返回 None。"""
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM verifications WHERE username = ?", (username,)
        ).fetchone()
    return _row_to_dict(row) if row is not None else None


def upsert_verification(username: str, real_name: str, id_type: str, id_number: str) -> dict:
    """写入/更新认证记录。默认进入待审核（pending），管理员通过后才算认证成功。

    - 同一证件号不能同时被多个账号占用（防止一证多号）；
    - 联调时可用 REALNAME_AUTO_APPROVE=1 恢复自动通过。
    """
    id_hash = _hash_id(id_number)
    id_mask = _mask_id(id_number)
    now = _iso(datetime.now())
    status = "approved" if AUTO_APPROVE else "pending"
    verified_at = now if AUTO_APPROVE else ""
    with get_conn() as conn:
        dup = conn.execute(
            """SELECT username FROM verifications
               WHERE id_hash = ? AND username <> ? AND status IN ('pending', 'approved')
               LIMIT 1""",
            (id_hash, username),
        ).fetchone()
        if dup is not None:
            raise ValueError("该证件已绑定其他账号，请勿重复提交")
        row = conn.execute(
            "SELECT id FROM verifications WHERE username = ?", (username,)
        ).fetchone()
        if row is None:
            conn.execute(
                """INSERT INTO verifications
                   (username, real_name, id_type, id_hash, id_mask, status, created_at, verified_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (username, real_name, id_type, id_hash, id_mask, status, now, verified_at, now),
            )
        else:
            conn.execute(
                """UPDATE verifications
                   SET real_name = ?, id_type = ?, id_hash = ?, id_mask = ?, status = ?,
                       reject_reason = '', verified_at = ?, updated_at = ?
                   WHERE username = ?""",
                (real_name, id_type, id_hash, id_mask, status, verified_at, now, username),
            )
    return get_verification(username)


def list_verifications(status: str = "pending", limit: int = 200) -> list[dict]:
    """后台审核列表：按状态查询（pending / approved / rejected / all）。"""
    status = (status or "pending").strip()
    try:
        limit = max(1, min(int(limit), 500))
    except (TypeError, ValueError):
        limit = 200
    sql = "SELECT * FROM verifications"
    params: list = []
    if status not in ("all", ""):
        sql += " WHERE status = ?"
        params.append(status)
    sql += " ORDER BY id DESC LIMIT ?"
    params.append(limit)
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [_row_to_dict(r) for r in rows]


def review_verification(record_id: int, approve: bool, reason: str = "", reviewer: str = "") -> dict:
    """管理员审核：approve=True 通过，False 驳回（需填写原因）。"""
    now = _iso(datetime.now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM verifications WHERE id = ?", (record_id,)).fetchone()
        if row is None:
            raise ValueError("认证记录不存在")
        if approve:
            dup = conn.execute(
                """SELECT id FROM verifications
                   WHERE id_hash = ? AND id <> ? AND status = 'approved' LIMIT 1""",
                (row["id_hash"], record_id),
            ).fetchone()
            if dup is not None:
                raise ValueError("该证件已被其他账号通过认证")
            conn.execute(
                """UPDATE verifications
                   SET status = 'approved', reject_reason = '', verified_at = ?, updated_at = ?
                   WHERE id = ?""",
                (now, now, record_id),
            )
        else:
            reason = (reason or "").strip() or "资料不清晰，请重新提交"
            conn.execute(
                """UPDATE verifications
                   SET status = 'rejected', reject_reason = ?, verified_at = '', updated_at = ?
                   WHERE id = ?""",
                (reason[:200], now, record_id),
            )
    rec = get_verification(row["username"])
    if rec is not None and reviewer:
        rec["reviewedBy"] = reviewer
    return rec


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
