"""用户资料存储层（SQLite）。

数据库文件：server/profile/profile.db
头像图片文件：server/profile picture/<UUID>.<ext>

表结构：
- users  每个登录账号一份资料，以 username（即登录账号名）为主键隔离。

单独运行可初始化并写入默认资料：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
# 头像目录：server/profile/../profile picture  ->  server/profile picture
PICTURE_DIR = os.path.normpath(os.path.join(BASE_DIR, "..", "profile picture"))
DB_PATH = os.path.join(BASE_DIR, "profile.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    username    TEXT PRIMARY KEY,           -- 登录账号名（与 contact 服务的账号一致）
    nickname    TEXT NOT NULL DEFAULT '',   -- 展示昵称，缺省等于 username
    avatar      TEXT NOT NULL DEFAULT '',   -- 头像文件名（UUID.ext），空串表示未设置
    updated_at  TEXT NOT NULL
);
"""

# 兼容旧版单用户库（固定 id='me' 的全局资料）的兜底默认值
LEGACY_DEFAULT_USERNAME = "fbb20021115"


def _iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


@contextmanager
def get_conn():
    """每次操作独立连接（Flask 多线程下安全）。"""
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db(seed: bool = True) -> None:
    """建表；并把旧版单用户表（固定 id='me'）迁移为多用户表。"""
    os.makedirs(PICTURE_DIR, exist_ok=True)
    with get_conn() as conn:
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()]
        if cols and "id" in cols:
            # 旧版单用户表（id='me' 主键）：取出唯一一行，重建为多用户表后迁移
            row = conn.execute(
                "SELECT username, avatar, updated_at FROM users WHERE id = 'me'"
            ).fetchone()
            conn.execute("DROP TABLE users")
            conn.executescript(SCHEMA)
            if row is not None:
                uname = (row["username"] or LEGACY_DEFAULT_USERNAME).strip() or LEGACY_DEFAULT_USERNAME
                conn.execute(
                    "INSERT OR IGNORE INTO users (username, nickname, avatar, updated_at) VALUES (?, ?, ?, ?)",
                    (uname, uname, row["avatar"] or "", row["updated_at"] or _iso()),
                )
        else:
            conn.executescript(SCHEMA)


# 共享用户库（账号/令牌由 server/contact 维护），用于校验 token 并解析归属用户。
_SHARED_USERS_DB = os.path.normpath(os.path.join(BASE_DIR, "..", "contact", "chat.db"))


def get_user_by_token(token: str) -> dict | None:
    """从共享用户库校验 token，返回 {id, username, uuid, nickname, avatar}；无效返回 None。"""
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


def get_user(username: str) -> dict:
    """按登录账号名取资料；账号不存在时返回一份默认（不落库，便于前端展示）。"""
    username = (username or "").strip()
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE username = ?", (username,)
        ).fetchone()
    if row is None:
        return {
            "username": username,
            "nickname": username,
            "avatar": "",
            "hasAvatar": False,
        }
    item = dict(row)
    item["hasAvatar"] = bool(item.get("avatar"))
    return item


def update_user(username: str, nickname: str | None = None,
                avatar: str | None = None) -> dict:
    """更新某账号的昵称 / 头像（不存在则自动创建）。

    返回更新后的完整用户行。
    """
    username = (username or "").strip()
    old_avatar: str | None = None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE username = ?", (username,)
        ).fetchone()
        if row is None:
            new_name = username if nickname is None else nickname
            new_avatar = avatar if avatar is not None else ""
            conn.execute(
                "INSERT INTO users (username, nickname, avatar, updated_at) VALUES (?, ?, ?, ?)",
                (username, new_name, new_avatar, _iso()),
            )
        else:
            old_avatar = row["avatar"]
            new_name = row["nickname"] if nickname is None else nickname
            new_avatar = row["avatar"] if avatar is None else avatar
            conn.execute(
                "UPDATE users SET nickname = ?, avatar = ?, updated_at = ? WHERE username = ?",
                (new_name, new_avatar, _iso(), username),
            )

    if avatar is not None and old_avatar and old_avatar != avatar:
        _remove_picture(old_avatar)

    return get_user(username)


def rename_user(old_username: str, new_username: str) -> dict | None:
    """把某账号的资料主键从 old_username 改为 new_username（账号名变更时同步）。

    返回新账号的资料；若旧账号不存在返回 None。
    """
    old_username = (old_username or "").strip()
    new_username = (new_username or "").strip()
    if not old_username or not new_username or old_username == new_username:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE username = ?", (old_username,)
        ).fetchone()
        if row is None:
            return None
        # 目标账号若已存在，则合并（保留目标昵称/头像），否则直接改主键
        target = conn.execute(
            "SELECT * FROM users WHERE username = ?", (new_username,)
        ).fetchone()
        if target is None:
            conn.execute(
                "UPDATE users SET username = ? WHERE username = ?",
                (new_username, old_username),
            )
        else:
            conn.execute(
                "UPDATE users SET nickname = ?, avatar = ? WHERE username = ?",
                (target["nickname"], target["avatar"], new_username),
            )
            conn.execute("DELETE FROM users WHERE username = ?", (old_username,))
    return get_user(new_username)


def _remove_picture(filename: str) -> None:
    try:
        path = os.path.join(PICTURE_DIR, filename)
        if os.path.isfile(path):
            os.remove(path)
    except OSError:
        pass


def picture_path(filename: str) -> str:
    return os.path.join(PICTURE_DIR, filename)


if __name__ == "__main__":
    init_db()
    u = get_user(LEGACY_DEFAULT_USERNAME)
    print(f"数据库已初始化：{DB_PATH}")
    print(f"头像目录：{PICTURE_DIR}")
    print(f"默认用户：username={u['username']} nickname={u['nickname']} avatar={u['avatar'] or '(无)'}")
