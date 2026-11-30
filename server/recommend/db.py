"""推荐引擎数据的 SQLite 存储层：行为埋点 + 商品元数据缓存。

数据库文件：server/recommend/recommend.db

表结构：
- events        用户行为（view / click / cart / fav / buy），用于热门榜与协同过滤
- product_meta  商品元数据缓存（定时 / 按需从商品服务同步，避免推荐时频繁跨服务调用）

推荐策略（见 recommend.py 中的打分逻辑，本模块只提供数据）：
- 热门榜：按行为加权求和 + 时间衰减；
- 猜你喜欢：Item-Based 协同过滤（用户共现相似度）+ 品类偏好；
- 相关推荐：共现相似度优先，同品类兜底。

单独运行可初始化空表：
    python db.py
"""
from __future__ import annotations

import math
import os
import sqlite3
from collections import defaultdict
from contextlib import contextmanager
from datetime import datetime, timedelta

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "recommend.db")

_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

# 行为类型与权重（越接近成交权重越高）
EVENT_TYPES = {
    "view": 1.0,
    "click": 2.0,
    "cart": 4.0,
    "fav": 5.0,
    "buy": 10.0,
}

# 时间衰减窗口（天）：越新的行为权重越高
DECAY_DAYS = 30

SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    username   TEXT NOT NULL DEFAULT '',
    pid        TEXT NOT NULL DEFAULT '',
    type       TEXT NOT NULL DEFAULT 'view',
    weight     REAL NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_user ON events(username);
CREATE INDEX IF NOT EXISTS idx_events_pid ON events(pid);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(type);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);

CREATE TABLE IF NOT EXISTS product_meta (
    pid         TEXT PRIMARY KEY,
    name        TEXT NOT NULL DEFAULT '',
    emoji       TEXT NOT NULL DEFAULT '',
    tag         TEXT NOT NULL DEFAULT '',
    category    TEXT NOT NULL DEFAULT '',
    price       REAL NOT NULL DEFAULT 0,
    featured    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT '',
    synced_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_meta_category ON product_meta(category);
CREATE INDEX IF NOT EXISTS idx_meta_featured ON product_meta(featured);

-- 商品目录版本：商品新增 / 修改 / 删除时自增。小程序按版本判断是否需要立即
-- 重新拉取推荐流，是「后台删商品、推荐页实时隐藏」的感知依据。
CREATE TABLE IF NOT EXISTS catalog_state (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    version      INTEGER NOT NULL DEFAULT 0,
    last_sync_at TEXT NOT NULL DEFAULT '',
    updated_at   TEXT NOT NULL DEFAULT ''
);

-- 已删除商品：供小程序按版本增量取回需要立即隐藏的 pid。
-- 即使推荐缓存还没来得及清理，客户端也能先在渲染层把这些商品过滤掉。
CREATE TABLE IF NOT EXISTS deleted_pids (
    pid         TEXT NOT NULL,
    version     INTEGER NOT NULL,
    deleted_at  TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (pid, version)
);
CREATE INDEX IF NOT EXISTS idx_deleted_version ON deleted_pids(version);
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
        # 版本行必须存在，否则首次变更 / 首次查询会拿不到版本号
        conn.execute(
            "INSERT OR IGNORE INTO catalog_state (id, version, last_sync_at, updated_at) "
            "VALUES (1, 0, '', '')"
        )


# ----------------------------- 账号 -----------------------------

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
                "SELECT id, username, uuid, nickname, avatar, token FROM users "
                "WHERE token = ? AND (token_expires_at = '' OR token_expires_at > datetime('now','localtime'))",
                (token,),
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.OperationalError:
        return None
    if row is None or row["token"] != token:
        return None
    return {"id": row["id"], "username": row["username"], "uuid": row["uuid"] or ""}


# ----------------------------- 埋点 -----------------------------

def add_event(username: str, pid: str, etype: str = "view") -> dict | None:
    pid = (pid or "").strip()
    if not pid:
        return None
    etype = (etype or "view").strip()
    if etype not in EVENT_TYPES:
        etype = "view"
    now = _iso(datetime.now())
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO events (username, pid, type, weight, created_at) VALUES (?, ?, ?, ?, ?)",
            (username or "", pid, etype, EVENT_TYPES[etype], now),
        )
        row = conn.execute("SELECT * FROM events WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"id": row["id"], "pid": row["pid"], "type": row["type"], "weight": row["weight"]}


def recent_events(days: int = DECAY_DAYS) -> list[sqlite3.Row]:
    """读取最近 N 天的行为（含时间衰减后的有效权重）。"""
    since = _iso(datetime.now() - timedelta(days=max(1, days)))
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT username, pid, type, weight, created_at FROM events WHERE created_at >= ?",
            (since,),
        ).fetchall()
    return rows


def _decay(created_at: str, days: int = DECAY_DAYS) -> float:
    try:
        dt = datetime.strptime(created_at, "%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError):
        return 0.3
    age = (datetime.now() - dt).total_seconds() / 86400.0
    if age <= 0:
        return 1.0
    return max(0.1, 1.0 - age / float(days))


def hot_scores(days: int = DECAY_DAYS) -> dict[str, float]:
    """热门度打分：行为权重 × 时间衰减 求和。"""
    scores: dict[str, float] = defaultdict(float)
    for r in recent_events(days):
        pid = r["pid"] or ""
        if not pid:
            continue
        try:
            w = float(r["weight"] or 0)
        except (TypeError, ValueError):
            w = 1.0
        scores[pid] += w * _decay(r["created_at"], days)
    return dict(scores)


def user_profile(username: str, days: int = DECAY_DAYS) -> dict[str, float]:
    """单个用户对各商品的兴趣分（行为权重 × 时间衰减）。"""
    profile: dict[str, float] = defaultdict(float)
    if not username:
        return {}
    for r in recent_events(days):
        if (r["username"] or "") != username:
            continue
        pid = r["pid"] or ""
        if not pid:
            continue
        try:
            w = float(r["weight"] or 0)
        except (TypeError, ValueError):
            w = 1.0
        profile[pid] += w * _decay(r["created_at"], days)
    return dict(profile)


def user_bought(username: str) -> set:
    if not username:
        return set()
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT DISTINCT pid FROM events WHERE username = ? AND type = 'buy'", (username,)
        ).fetchall()
    return {r["pid"] for r in rows if r["pid"]}


def cooccurrence(days: int = DECAY_DAYS) -> tuple[dict, dict]:
    """构建 Item-Based 协同过滤所需的共现矩阵。

    返回 (pair_counter, item_counter)：
        pair_counter[(a, b)] = 同时对该两商品产生过行为的用户数（a < b）
        item_counter[pid]    = 对该商品产生过行为的用户数
    """
    user_items: dict[str, set] = defaultdict(set)
    for r in recent_events(days):
        username = r["username"] or ""
        pid = r["pid"] or ""
        if not username or not pid:
            continue
        user_items[username].add(pid)
    pair: dict[tuple, int] = defaultdict(int)
    item: dict[str, int] = defaultdict(int)
    for _, items in user_items.items():
        for pid in items:
            item[pid] += 1
        items = sorted(items)
        for i in range(len(items)):
            for j in range(i + 1, len(items)):
                pair[(items[i], items[j])] += 1
    return dict(pair), dict(item)


def similarity(a: str, b: str, pair: dict, item: dict) -> float:
    """余弦型共现相似度：co(a,b) / sqrt(n(a) * n(b))。"""
    if a == b:
        return 0.0
    key = (a, b) if a < b else (b, a)
    co = pair.get(key, 0)
    if not co:
        return 0.0
    na, nb = item.get(a, 0), item.get(b, 0)
    if na <= 0 or nb <= 0:
        return 0.0
    return co / math.sqrt(na * nb)


# ----------------------------- 商品元数据 -----------------------------

_UPSERT_META_SQL = """
INSERT INTO product_meta (pid, name, emoji, tag, category, price, featured, created_at, synced_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(pid) DO UPDATE SET
    name = excluded.name, emoji = excluded.emoji, tag = excluded.tag,
    category = excluded.category, price = excluded.price,
    featured = excluded.featured, created_at = excluded.created_at,
    synced_at = excluded.synced_at
"""


def _normalize_products(products: list[dict], now: str) -> list[tuple]:
    """把商品服务返回的目录归一化成 product_meta 的行参数。"""
    rows: list[tuple] = []
    for p in products or []:
        pid = (p.get("pid") or p.get("id") or "").strip()
        if not pid:
            continue
        try:
            price = float(p.get("price", 0) or 0)
        except (TypeError, ValueError):
            price = 0.0
        rows.append((
            pid, (p.get("name") or "").strip(), (p.get("emoji") or "").strip(),
            (p.get("tag") or "").strip(), (p.get("category") or "").strip(), price,
            1 if p.get("featured") else 0, (p.get("created_at") or "").strip(), now,
        ))
    return rows


def upsert_products(products: list[dict]) -> int:
    """写入 / 更新商品元数据缓存，返回处理条数。"""
    rows = _normalize_products(products, _iso(datetime.now()))
    with get_conn() as conn:
        conn.executemany(_UPSERT_META_SQL, rows)
    return len(rows)


def get_meta(pids: list[str] | None = None) -> dict[str, dict]:
    with get_conn() as conn:
        if pids:
            marks = ",".join("?" * len(pids))
            rows = conn.execute(
                f"SELECT * FROM product_meta WHERE pid IN ({marks})", list(pids)
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM product_meta").fetchall()
    return {r["pid"]: {
        "pid": r["pid"], "name": r["name"], "emoji": r["emoji"], "tag": r["tag"],
        "category": r["category"], "price": round(float(r["price"] or 0), 2),
        "featured": bool(r["featured"]), "created_at": r["created_at"],
    } for r in rows}


def all_meta_list() -> list[dict]:
    return list(get_meta().values())


def meta_synced_recently(seconds: int = 300) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT MAX(synced_at) AS m FROM product_meta").fetchone()
    if not row or not row["m"]:
        return False
    try:
        dt = datetime.strptime(row["m"], "%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError):
        return False
    return (datetime.now() - dt).total_seconds() < seconds


# ----------------------------- 商品目录版本 / 失效同步 -----------------------------

_DELETED_LOG_KEEP = 500  # 保留最近 N 个版本内的删除记录，避免日志无限增长


def _next_version(conn) -> int:
    """在同一事务内自增目录版本并返回新值。"""
    now = _iso(datetime.now())
    conn.execute(
        "INSERT INTO catalog_state (id, version, last_sync_at, updated_at) VALUES (1, 1, '', ?) "
        "ON CONFLICT(id) DO UPDATE SET version = version + 1, updated_at = excluded.updated_at",
        (now,),
    )
    row = conn.execute("SELECT version FROM catalog_state WHERE id = 1").fetchone()
    return int(row["version"])


def _log_deleted(conn, pids, version: int, now: str) -> None:
    for pid in pids:
        conn.execute(
            "INSERT OR REPLACE INTO deleted_pids (pid, version, deleted_at) VALUES (?, ?, ?)",
            (pid, version, now),
        )
    conn.execute("DELETE FROM deleted_pids WHERE version < ?", (version - _DELETED_LOG_KEEP,))


def mark_product_deleted(pid: str) -> int:
    """商品被删除：立即清除推荐缓存中该商品 + 记录删除事件 + 版本自增。

    删除操作一完成，推荐结果里就不再出现这个 pid；小程序也会因版本变化
    立刻重新拉取推荐流，实现「后台删商品、推荐页实时隐藏」。
    """
    pid = (pid or "").strip()
    now = _iso(datetime.now())
    with get_conn() as conn:
        conn.execute("DELETE FROM product_meta WHERE pid = ?", (pid,))
        version = _next_version(conn)
        if pid:
            _log_deleted(conn, [pid], version, now)
    return version


def bump_catalog_version() -> int:
    """商品新增 / 修改：递增版本，让小程序重新拉取最新目录。"""
    with get_conn() as conn:
        return _next_version(conn)


def catalog_version() -> int:
    with get_conn() as conn:
        row = conn.execute("SELECT version FROM catalog_state WHERE id = 1").fetchone()
    return int(row["version"]) if row else 0


def deleted_since(version: int = 0) -> list[str]:
    """返回自指定版本之后被删除的商品 pid（去重）。"""
    try:
        since = int(version)
    except (TypeError, ValueError):
        since = 0
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT DISTINCT pid FROM deleted_pids WHERE version > ?", (since,)
        ).fetchall()
    return [r["pid"] for r in rows if r["pid"]]


def replace_products(products: list[dict]) -> dict:
    """用商品服务的真实目录全量对齐缓存。

    与 upsert_products 的区别：除了新增 / 更新，还会删除真实目录里已不存在的 pid
    （后台物理删除商品后，旧缓存不会再被当成「热门 / 精选」推荐出来）。
    清理到陈旧记录时同步递增版本，作为内部通知丢失时的兜底感知通道。
    """
    now = _iso(datetime.now())
    rows = _normalize_products(products, now)
    valid = {r[0] for r in rows}
    with get_conn() as conn:
        old = {r["pid"] for r in conn.execute("SELECT pid FROM product_meta").fetchall()}
        stale = old - valid
        conn.executemany(_UPSERT_META_SQL, rows)
        if stale:
            conn.executemany("DELETE FROM product_meta WHERE pid = ?", [(p,) for p in stale])
            version = _next_version(conn)
            _log_deleted(conn, sorted(stale), version, now)
        else:
            row = conn.execute("SELECT version FROM catalog_state WHERE id = 1").fetchone()
            version = int(row["version"]) if row else 0
        conn.execute("UPDATE catalog_state SET last_sync_at = ? WHERE id = 1", (now,))
    return {"upserted": len(rows), "removed": sorted(stale), "version": version}


def catalog_synced_recently(seconds: int = 60) -> bool:
    """上次全量对齐是否在 N 秒内（内部通知丢失时的兜底刷新依据）。"""
    with get_conn() as conn:
        row = conn.execute("SELECT last_sync_at FROM catalog_state WHERE id = 1").fetchone()
    if not row or not row["last_sync_at"]:
        return False
    try:
        dt = datetime.strptime(row["last_sync_at"], "%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError):
        return False
    return (datetime.now() - dt).total_seconds() < seconds


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
