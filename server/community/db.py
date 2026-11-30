"""UGC 商品社区（晒单 / 种草）数据的 SQLite 存储层。

数据库文件：server/community/community.db

表结构：
- posts      社区帖子（晒单 / 种草，可关联商品 pid、话题、图片）
- likes      点赞（post_id + username 唯一，支持取消）
- comments   评论（支持回复某条评论）

单独运行可初始化空表并写入示例内容：
    python db.py
"""
from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "community.db")

_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

# 帖子状态：normal 正常 / top 置顶 / hidden 隐藏（仅管理端可见）
POST_STATUS = ("normal", "top", "hidden")

SCHEMA = """
CREATE TABLE IF NOT EXISTS posts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    author        TEXT NOT NULL DEFAULT '',          -- 发布者 username
    nickname      TEXT NOT NULL DEFAULT '',
    avatar        TEXT NOT NULL DEFAULT '',
    title         TEXT NOT NULL DEFAULT '',
    content       TEXT NOT NULL DEFAULT '',
    images        TEXT NOT NULL DEFAULT '[]',
    topics        TEXT NOT NULL DEFAULT '[]',
    pid           TEXT NOT NULL DEFAULT '',          -- 关联商品编号（可为空）
    product_name  TEXT NOT NULL DEFAULT '',
    rating        INTEGER NOT NULL DEFAULT 0,        -- 关联商品评分（0 = 未评分）
    status        TEXT NOT NULL DEFAULT 'normal',
    like_count    INTEGER NOT NULL DEFAULT 0,
    comment_count INTEGER NOT NULL DEFAULT 0,
    view_count    INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_posts_pid ON posts(pid);
CREATE INDEX IF NOT EXISTS idx_posts_author ON posts(author);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(status);
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at);

CREATE TABLE IF NOT EXISTS likes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id    INTEGER NOT NULL,
    username   TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (post_id, username)
);

CREATE INDEX IF NOT EXISTS idx_likes_post ON likes(post_id);

CREATE TABLE IF NOT EXISTS comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id    INTEGER NOT NULL,
    username   TEXT NOT NULL DEFAULT '',
    nickname   TEXT NOT NULL DEFAULT '',
    content    TEXT NOT NULL DEFAULT '',
    reply_to   TEXT NOT NULL DEFAULT '',       -- 被回复人昵称（可为空）
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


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


# ----------------------------- 示例内容 -----------------------------

_SEED_POSTS = [
    {
        "author": "demo", "nickname": "恒睿聚达老用户", "title": "密封胶条装机三个月，聊聊真实体验",
        "content": "车间两条线都换成了恒睿聚达高性能密封胶条，耐高温表现确实比之前用的杂牌好很多，连续跑三个月没出现龟裂。安装时注意先把接缝清理干净，压实后效果最好。",
        "topics": ["实测分享", "密封胶条"], "pid": "seal-tape", "product_name": "恒睿聚达高性能密封胶条",
        "rating": 5, "status": "top",
    },
    {
        "author": "demo2", "nickname": "设备维护阿凯", "title": "加厚款值得加钱吗？一次说清",
        "content": "如果你的设备震动大、接缝位移明显，直接上加厚款；常规静态密封标准款就够，性价比更高。两张对比图放上面了，肉眼能看出厚度差异。",
        "topics": ["选购攻略", "密封胶条"], "pid": "seal-tape", "product_name": "恒睿聚达高性能密封胶条",
        "rating": 4, "status": "normal",
    },
    {
        "author": "demo3", "nickname": "技术宅小李", "title": "恒睿聚达技术服务实测：响应比预期快",
        "content": "上周报了技术服务，工程师当天就远程定位了问题，第二天上门处理完毕。整体流程比较顺，适合没有专职维护团队的中小企业。",
        "topics": ["服务体验", "技术服务"], "pid": "", "product_name": "",
        "rating": 5, "status": "normal",
    },
]


def seed() -> None:
    with get_conn() as conn:
        n = conn.execute("SELECT COUNT(*) AS c FROM posts").fetchone()["c"]
        if n:
            return
        now = _iso(datetime.now())
        for p in _SEED_POSTS:
            conn.execute(
                """INSERT INTO posts
                   (author, nickname, avatar, title, content, images, topics, pid, product_name,
                    rating, status, like_count, comment_count, view_count, created_at, updated_at)
                   VALUES (?, ?, '', ?, ?, '[]', ?, ?, ?, ?, ?, 0, 0, 0, ?, ?)""",
                (p["author"], p["nickname"], p["title"], p["content"],
                 json.dumps(p["topics"], ensure_ascii=False), p["pid"], p["product_name"],
                 p["rating"], p["status"], now, now),
            )
        # 给首条示例内容补一条评论，便于详情页展示
        conn.execute(
            """INSERT INTO comments (post_id, username, nickname, content, reply_to, created_at)
               VALUES (1, 'demo2', '设备维护阿凯', '同款，用了一年多，确实耐用。', '', ?)""",
            (now,),
        )
        conn.execute("UPDATE posts SET comment_count = 1 WHERE id = 1")


# ----------------------------- 账号 / 令牌 -----------------------------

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
    }


# ----------------------------- 行映射 -----------------------------

def _json_list(text: str) -> list:
    try:
        data = json.loads(text) if text else []
    except (ValueError, TypeError):
        return []
    return data if isinstance(data, list) else []


def _row_to_post(row: sqlite3.Row, liked: bool = False) -> dict:
    return {
        "id": row["id"],
        "author": row["author"],
        "nickname": row["nickname"] or row["author"],
        "avatar": row["avatar"] or "",
        "title": row["title"],
        "content": row["content"],
        "images": _json_list(row["images"]),
        "topics": _json_list(row["topics"]),
        "pid": row["pid"],
        "product_name": row["product_name"],
        "rating": int(row["rating"] or 0),
        "status": row["status"] or "normal",
        "like_count": int(row["like_count"] or 0),
        "comment_count": int(row["comment_count"] or 0),
        "view_count": int(row["view_count"] or 0),
        "liked": bool(liked),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _row_to_comment(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "post_id": row["post_id"],
        "username": row["username"],
        "nickname": row["nickname"] or row["username"],
        "content": row["content"],
        "reply_to": row["reply_to"] or "",
        "created_at": row["created_at"],
    }


# ----------------------------- 帖子 -----------------------------

def _liked_set(conn, username: str, post_ids: list[int]) -> set:
    if not username or not post_ids:
        return set()
    marks = ",".join("?" * len(post_ids))
    rows = conn.execute(
        f"SELECT post_id FROM likes WHERE username = ? AND post_id IN ({marks})",
        [username] + list(post_ids),
    ).fetchall()
    return {int(r["post_id"]) for r in rows}


def list_posts(topic: str = "", pid: str = "", author: str = "", sort: str = "latest",
               page: int = 1, limit: int = 20, viewer: str = "",
               include_hidden: bool = False, status: str = "", keyword: str = "") -> dict:
    page = max(1, page)
    limit = min(max(1, limit), 100)
    offset = (page - 1) * limit
    where, params = [], []
    status = (status or "").strip()
    if status in ("normal", "top", "hidden"):
        where.append("status = ?")
        params.append(status)
    elif not include_hidden:
        where.append("status != 'hidden'")
    if topic:
        where.append("topics LIKE ?")
        params.append('%' + topic + '%')
    if pid:
        where.append("pid = ?")
        params.append(pid)
    if author:
        where.append("author = ?")
        params.append(author)
    keyword = (keyword or "").strip()
    if keyword:
        like = "%" + keyword + "%"
        where.append("(title LIKE ? OR content LIKE ? OR nickname LIKE ? OR author LIKE ? OR pid LIKE ?)")
        params.extend([like, like, like, like, like])
    clause = (" WHERE " + " AND ".join(where)) if where else ""
    order = "ORDER BY (status = 'top') DESC, id DESC"      # latest
    if sort == "hot":
        order = "ORDER BY (status = 'top') DESC, (like_count * 3 + comment_count * 2 + view_count) DESC, id DESC"
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM posts" + clause, params).fetchone()["c"]
        rows = conn.execute(
            "SELECT * FROM posts" + clause + " " + order + " LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
        liked = _liked_set(conn, viewer, [int(r["id"]) for r in rows])
    return {
        "list": [_row_to_post(r, r["id"] in liked) for r in rows],
        "total": total, "page": page, "limit": limit,
    }


def get_admin_stats() -> dict:
    """管理员：社区内容概览（帖子 / 正常 / 置顶 / 隐藏 / 评论 / 点赞 / 浏览）。"""
    with get_conn() as conn:
        posts = conn.execute("SELECT COUNT(*) AS c FROM posts").fetchone()["c"]
        top = conn.execute("SELECT COUNT(*) AS c FROM posts WHERE status = 'top'").fetchone()["c"]
        hidden = conn.execute("SELECT COUNT(*) AS c FROM posts WHERE status = 'hidden'").fetchone()["c"]
        comments = conn.execute("SELECT COUNT(*) AS c FROM comments").fetchone()["c"]
        likes = conn.execute("SELECT COALESCE(SUM(like_count),0) AS s FROM posts").fetchone()["s"]
        views = conn.execute("SELECT COALESCE(SUM(view_count),0) AS s FROM posts").fetchone()["s"]
    return {
        "posts": int(posts or 0),
        "normal": max(0, int(posts or 0) - int(top or 0) - int(hidden or 0)),
        "top": int(top or 0), "hidden": int(hidden or 0),
        "comments": int(comments or 0), "likes": int(likes or 0), "views": int(views or 0),
    }


def get_post(post_id: int, viewer: str = "", inc_view: bool = True) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
        if row is None:
            return None
        if inc_view:
            conn.execute("UPDATE posts SET view_count = view_count + 1 WHERE id = ?", (post_id,))
        liked = False
        if viewer:
            liked = conn.execute(
                "SELECT id FROM likes WHERE post_id = ? AND username = ?", (post_id, viewer)
            ).fetchone() is not None
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
    return _row_to_post(row, liked)


def create_post(author: str, data: dict) -> dict:
    now = _iso(datetime.now())
    content = (data.get("content") or "").strip()
    if not content:
        raise ValueError("内容不能为空")
    if len(content) > 5000:
        raise ValueError("内容过长（最多 5000 字）")
    title = (data.get("title") or "").strip()[:60]
    topics = data.get("topics") or []
    if isinstance(topics, str):
        topics = [t.strip() for t in topics.replace("，", ",").split(",") if t.strip()]
    topics = [str(t).strip()[:20] for t in topics if str(t).strip()][:5]
    images = data.get("images") or []
    if not isinstance(images, list):
        images = []
    images = [str(i) for i in images][:9]
    try:
        rating = int(data.get("rating", 0) or 0)
    except (TypeError, ValueError):
        rating = 0
    rating = max(0, min(5, rating))
    with get_conn() as conn:
        cur = conn.execute(
            """INSERT INTO posts
               (author, nickname, avatar, title, content, images, topics, pid, product_name,
                rating, status, like_count, comment_count, view_count, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', 0, 0, 0, ?, ?)""",
            (author, (data.get("nickname") or "").strip(), (data.get("avatar") or "").strip(),
             title, content, json.dumps(images, ensure_ascii=False),
             json.dumps(topics, ensure_ascii=False),
             (data.get("pid") or "").strip(), (data.get("product_name") or "").strip(),
             rating, now, now),
        )
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_post(row)


def delete_post(post_id: int, username: str = "", force: bool = False) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT author FROM posts WHERE id = ?", (post_id,)).fetchone()
        if row is None:
            return False
        if not force and username and row["author"] != username:
            return False
        conn.execute("DELETE FROM likes WHERE post_id = ?", (post_id,))
        conn.execute("DELETE FROM comments WHERE post_id = ?", (post_id,))
        cur = conn.execute("DELETE FROM posts WHERE id = ?", (post_id,))
        return cur.rowcount > 0


def set_status(post_id: int, status: str) -> dict | None:
    if status not in POST_STATUS:
        raise ValueError("无效的状态")
    now = _iso(datetime.now())
    with get_conn() as conn:
        if conn.execute("SELECT id FROM posts WHERE id = ?", (post_id,)).fetchone() is None:
            return None
        conn.execute("UPDATE posts SET status = ?, updated_at = ? WHERE id = ?", (status, now, post_id))
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
    return _row_to_post(row)


def list_my_posts(username: str) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM posts WHERE author = ? ORDER BY id DESC", (username,)
        ).fetchall()
        liked = _liked_set(conn, username, [int(r["id"]) for r in rows])
    return [_row_to_post(r, r["id"] in liked) for r in rows]


# ----------------------------- 点赞 / 评论 -----------------------------

def toggle_like(post_id: int, username: str) -> dict | None:
    """点赞 / 取消点赞，返回 { liked, like_count }；帖子不存在返回 None。"""
    now = _iso(datetime.now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
        if row is None:
            return None
        exist = conn.execute(
            "SELECT id FROM likes WHERE post_id = ? AND username = ?", (post_id, username)
        ).fetchone()
        if exist:
            conn.execute("DELETE FROM likes WHERE post_id = ? AND username = ?", (post_id, username))
            liked = False
        else:
            conn.execute(
                "INSERT INTO likes (post_id, username, created_at) VALUES (?, ?, ?)",
                (post_id, username, now),
            )
            liked = True
        delta = 1 if liked else -1
        conn.execute(
            "UPDATE posts SET like_count = MAX(0, like_count + ?), updated_at = ? WHERE id = ?",
            (delta, now, post_id),
        )
        count = conn.execute("SELECT like_count FROM posts WHERE id = ?", (post_id,)).fetchone()["like_count"]
    return {"liked": liked, "like_count": int(count or 0)}


def list_comments(post_id: int, limit: int = 100) -> list[dict]:
    limit = min(max(1, limit), 200)
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM comments WHERE post_id = ? ORDER BY id ASC LIMIT ?", (post_id, limit)
        ).fetchall()
    return [_row_to_comment(r) for r in rows]


def add_comment(post_id: int, username: str, data: dict) -> dict | None:
    now = _iso(datetime.now())
    content = (data.get("content") or "").strip()
    if not content:
        raise ValueError("评论内容不能为空")
    if len(content) > 500:
        raise ValueError("评论过长（最多 500 字）")
    with get_conn() as conn:
        if conn.execute("SELECT id FROM posts WHERE id = ?", (post_id,)).fetchone() is None:
            return None
        cur = conn.execute(
            """INSERT INTO comments (post_id, username, nickname, content, reply_to, created_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (post_id, username, (data.get("nickname") or "").strip(), content,
             (data.get("reply_to") or "").strip()[:40], now),
        )
        conn.execute("UPDATE posts SET comment_count = comment_count + 1, updated_at = ? WHERE id = ?",
                     (now, post_id))
        row = conn.execute("SELECT * FROM comments WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_comment(row)


def delete_comment(comment_id: int, username: str = "", force: bool = False) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM comments WHERE id = ?", (comment_id,)).fetchone()
        if row is None:
            return False
        if not force and username and row["username"] != username:
            return False
        conn.execute("DELETE FROM comments WHERE id = ?", (comment_id,))
        conn.execute(
            "UPDATE posts SET comment_count = MAX(0, comment_count - 1) WHERE id = ?",
            (row["post_id"],),
        )
        return True


# ----------------------------- 话题 -----------------------------

def list_topics(limit: int = 20) -> list[dict]:
    """聚合热门话题（按出现次数降序）。"""
    counter: dict[str, int] = {}
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT topics FROM posts WHERE status != 'hidden' ORDER BY id DESC LIMIT 500"
        ).fetchall()
    for r in rows:
        for t in _json_list(r["topics"]):
            name = str(t).strip()
            if name:
                counter[name] = counter.get(name, 0) + 1
    topics = sorted(counter.items(), key=lambda kv: (-kv[1], kv[0]))
    return [{"name": n, "count": c} for n, c in topics[:max(1, limit)]]


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
