"""贡献星盘（GitHub 风格热力图）数据的 SQLite 存储 / 聚合层。

数据库文件：server/contribution/contribution.db

数据来源（真实行为，无需其它服务额外打点）：
    直接只读聚合各业务库中属于该账号的行为：
    - order/order.db       已支付 / 已发货 / 已完成的订单
    - review/review.db     商品评价
    - community/community.db  晒单 / 评论 / 点赞
    - publish/publish.db   发布的动态
    - favorite/favorite.db 商品收藏
    - contact/chat.db      注册时间（作为「第一个方块」= 加入 Hench 的那天）

本库自身只额外保存一张 contribution_events 表，用于记录聚合不到的手工 / 扩展
贡献（POST /api/contribution/record 写入，按 (username, ref) 幂等）。

单独运行可初始化数据库：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from typing import Any, Iterable

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "contribution.db")

_BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def _sibling(*parts: str) -> str:
    """定位同项目下其它服务的数据库（server/<service>/xxx.db）。"""
    return os.path.normpath(os.path.join(_BASE_DIR, "..", *parts))


# 共享用户库（账号 / 令牌由 server/contact 维护），用于校验 token 并解析账号。
_SHARED_USERS_DB = _sibling("contact", "chat.db")

# 各来源的贡献权重：越多权重越高，当天方块颜色越深
SOURCE_WEIGHTS = {
    "order": 3,      # 支付成功订单
    "review": 2,     # 商品评价
    "post": 2,       # 社区晒单
    "comment": 1,    # 社区评论
    "like": 1,       # 社区点赞
    "publish": 1,    # 发布内容
    "favorite": 1,   # 收藏商品
    "join": 1,       # 加入 Hench（第一个方块）
    "manual": 1,     # 手工 / 扩展贡献
}

SOURCE_LABELS = {
    "order": "下单",
    "review": "评价",
    "post": "晒单",
    "comment": "评论",
    "like": "点赞",
    "publish": "发布",
    "favorite": "收藏",
    "join": "加入",
    "manual": "贡献",
}

_MONTH_NAMES = ["一月", "二月", "三月", "四月", "五月", "六月",
                "七月", "八月", "九月", "十月", "十一月", "十二月"]

# 前端星期标签（周日为一行，与热力图行对齐）
WEEK_DAYS = ["", "星期一", "", "星期三", "", "星期五", ""]

# 聚合窗口：最多回看一年多一点，避免全表扫描
_HORIZON_DAYS = 400

DEFAULT_WEEKS = 27
MAX_WEEKS = 53
MIN_WEEKS = 4

SCHEMA = """
CREATE TABLE IF NOT EXISTS contribution_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    username    TEXT NOT NULL,
    source      TEXT NOT NULL DEFAULT 'manual',
    ref         TEXT NOT NULL DEFAULT '',
    weight      REAL NOT NULL DEFAULT 1,
    occurred_on TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    UNIQUE (username, ref)
);

CREATE INDEX IF NOT EXISTS idx_contribution_events_user ON contribution_events(username, occurred_on);
"""


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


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
    """建表（幂等）。"""
    with get_conn() as conn:
        conn.executescript(SCHEMA)


# ----------------------------- 账号 / 令牌校验（读取共享库） -----------------------------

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
                "SELECT id, username, uuid, nickname, avatar, openid, token, created_at FROM users "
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
        "joined_at": (row["created_at"] or "")[:10],
    }


# ----------------------------- 其它业务库只读查询 -----------------------------

def _query(db_file: str, sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
    """只读查询其它服务的库；库 / 表缺失时安静返回空列表（不影响星盘展示）。"""
    if not os.path.exists(db_file):
        return []
    try:
        conn = sqlite3.connect(db_file, timeout=5)
        conn.row_factory = sqlite3.Row
        try:
            return conn.execute(sql, tuple(params)).fetchall()
        finally:
            conn.close()
    except sqlite3.Error:
        return []


def _daily_activity(username: str) -> dict[str, dict[str, int]]:
    """汇总该账号每天各来源的原始行为次数：{ 'YYYY-MM-DD': {source: count} }。"""
    daily: dict[str, dict[str, int]] = {}
    horizon = date.today() - timedelta(days=_HORIZON_DAYS)

    def add(raw_date: Any, source: str, count: int = 1) -> None:
        day = str(raw_date or "")[:10]
        try:
            if date.fromisoformat(day) < horizon:
                return
        except ValueError:
            return
        bucket = daily.setdefault(day, {})
        bucket[source] = bucket.get(source, 0) + int(count or 0)

    # 订单：支付 / 发货 / 完成都算贡献（取消的不算）
    for r in _query(
        _sibling("order", "order.db"),
        "SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c FROM orders "
        "WHERE username = ? AND status IN ('paid', 'shipped', 'completed') GROUP BY d",
        (username,),
    ):
        add(r["d"], "order", r["c"])

    # 商品评价
    for r in _query(
        _sibling("review", "review.db"),
        "SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c FROM reviews "
        "WHERE owner = ? GROUP BY d",
        (username,),
    ):
        add(r["d"], "review", r["c"])

    # 社区晒单 / 评论 / 点赞
    for source, sql, key in (
        ("post", "SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c FROM posts WHERE author = ? GROUP BY d", "d"),
        ("comment", "SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c FROM comments WHERE username = ? GROUP BY d", "d"),
        ("like", "SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c FROM likes WHERE username = ? GROUP BY d", "d"),
    ):
        for r in _query(_sibling("community", "community.db"), sql, (username,)):
            add(r[key], source, r["c"])

    # 发布内容
    for r in _query(
        _sibling("publish", "publish.db"),
        "SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c FROM posts "
        "WHERE author = ? GROUP BY d",
        (username,),
    ):
        add(r["d"], "publish", r["c"])

    # 商品收藏
    for r in _query(
        _sibling("favorite", "favorite.db"),
        "SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c FROM favorites "
        "WHERE owner = ? GROUP BY d",
        (username,),
    ):
        add(r["d"], "favorite", r["c"])

    # 加入 Hench 的那天 = 第一个方块
    for r in _query(
        _SHARED_USERS_DB,
        "SELECT substr(created_at, 1, 10) AS d FROM users WHERE username = ?",
        (username,),
    ):
        add(r["d"], "join", 1)

    # 手工 / 扩展贡献（按记录时填写的权重累计）
    for r in _query(
        DB_PATH,
        "SELECT occurred_on AS d, SUM(weight) AS c FROM contribution_events "
        "WHERE username = ? GROUP BY occurred_on",
        (username,),
    ):
        add(r["d"], "manual", r["c"])

    return daily


def _weighted(daily: dict[str, dict[str, int]]) -> dict[str, int]:
    """把「行为次数」按来源权重折算成当天的贡献值。"""
    out: dict[str, int] = {}
    for day, sources in daily.items():
        total = 0
        for source, count in sources.items():
            total += SOURCE_WEIGHTS.get(source, 1) * int(count or 0)
        if total > 0:
            out[day] = total
    return out


def _level(count: int, max_count: int) -> int:
    """按当天贡献值占区间峰值的比例划分 0~4 档（0 = 无贡献）。"""
    if count <= 0:
        return 0
    if max_count <= 1:
        return 1
    ratio = count / float(max_count)
    if ratio <= 0.25:
        return 1
    if ratio <= 0.5:
        return 2
    if ratio <= 0.75:
        return 3
    return 4


def _clamp_weeks(weeks: Any) -> int:
    try:
        value = int(weeks)
    except (TypeError, ValueError):
        return DEFAULT_WEEKS
    return max(MIN_WEEKS, min(MAX_WEEKS, value))


def _streaks(days: set[str], today: date) -> tuple[int, int]:
    """返回 (当前连续天数, 历史最长连续天数)。今天还没贡献时从昨天起算。"""
    current = 0
    cursor = today
    if today.isoformat() not in days:
        cursor = today - timedelta(days=1)
    while cursor.isoformat() in days:
        current += 1
        cursor -= timedelta(days=1)

    longest = 0
    run = 0
    prev: date | None = None
    for raw in sorted(days):
        try:
            day = date.fromisoformat(raw)
        except ValueError:
            continue
        if prev is not None and (day - prev).days == 1:
            run += 1
        else:
            run = 1
        longest = max(longest, run)
        prev = day
    return current, longest


def get_heatmap(username: str, weeks: Any = DEFAULT_WEEKS) -> dict:
    """生成热力图数据：按周分列、按星期分行，附统计摘要。"""
    weeks = _clamp_weeks(weeks)
    today = date.today()
    # 列 = 周（周日为一周起点，与 WEEK_DAYS 行对齐），最后一列是本周
    end = today + timedelta(days=(5 - today.weekday()) % 7)   # 本周六
    start = end - timedelta(days=weeks * 7 - 1)               # 第一列的周日

    raw_daily = _daily_activity(username)
    daily = _weighted(raw_daily)
    span = weeks * 7
    values: list[int] = []
    for i in range(span):
        values.append(daily.get((start + timedelta(days=i)).isoformat(), 0))
    max_count = max(values) if values else 0

    grid: list[list[int]] = []
    month_labels: list[str] = []
    last_month = -1
    for w in range(weeks):
        column = [_level(values[w * 7 + d], max_count) for d in range(7)]
        grid.append(column)
        first_day = start + timedelta(days=w * 7)
        month_labels.append(_MONTH_NAMES[first_day.month - 1] if first_day.month != last_month else "")
        last_month = first_day.month

    # 统计摘要（只统计窗口内）
    active_days = {day for day, count in daily.items() if count > 0
                   and start <= date.fromisoformat(day) <= end}
    total = sum(daily.get((start + timedelta(days=i)).isoformat(), 0) for i in range(span))
    best_day = ""
    best_count = 0
    for i in range(span):
        day = (start + timedelta(days=i)).isoformat()
        count = daily.get(day, 0)
        if count > best_count:
            best_count = count
            best_day = day

    current_streak, longest_streak = _streaks(active_days, today)

    # 来源分布（原始行为次数，便于前端说明「贡献来自哪里」）
    source_stats: list[dict] = []
    for source in SOURCE_WEIGHTS:
        count = 0
        for day, sources in raw_daily.items():
            try:
                if not (start <= date.fromisoformat(day) <= end):
                    continue
            except ValueError:
                continue
            count += int(sources.get(source, 0) or 0)
        if count:
            source_stats.append({
                "source": source,
                "label": SOURCE_LABELS.get(source, source),
                "count": count,
                "weight": SOURCE_WEIGHTS.get(source, 1),
            })
    source_stats.sort(key=lambda item: item["count"] * item["weight"], reverse=True)

    user = _user_joined_at(username)
    first_active = min(active_days) if active_days else ""

    return {
        "username": username,
        "weeks": grid,
        "monthLabels": month_labels,
        "weekDays": WEEK_DAYS,
        "weekCount": weeks,
        "startDate": start.isoformat(),
        "endDate": end.isoformat(),
        "today": today.isoformat(),
        "total": total,                       # 窗口内贡献值合计（加权）
        "max": max_count,                     # 单日峰值
        "activeDays": len(active_days),
        "currentStreak": current_streak,
        "longestStreak": longest_streak,
        "bestDay": best_day,
        "bestDayCount": best_count,
        "firstContribution": first_active,
        "joinedAt": user,
        "sources": source_stats,
        "updatedAt": _iso(datetime.now()),
    }


def _user_joined_at(username: str) -> str:
    rows = _query(_SHARED_USERS_DB,
                  "SELECT substr(created_at, 1, 10) AS d FROM users WHERE username = ?",
                  (username,))
    return (rows[0]["d"] or "") if rows else ""


def record_event(username: str, source: str = "manual", ref: str = "",
                 weight: float = 1, occurred_on: str = "", note: str = "") -> dict:
    """记录一笔聚合不到的手工 / 扩展贡献（按 (username, ref) 幂等）。"""
    source = (source or "manual").strip() or "manual"
    ref = (ref or "").strip()
    occurred_on = (occurred_on or "").strip()[:10]
    if not occurred_on:
        occurred_on = date.today().isoformat()
    try:
        date.fromisoformat(occurred_on)
    except ValueError:
        raise ValueError("occurred_on 需为 YYYY-MM-DD")
    try:
        weight = float(weight or 1)
    except (TypeError, ValueError):
        raise ValueError("weight 需为数字")
    if weight <= 0:
        raise ValueError("weight 需大于 0")
    if not ref:
        ref = f"{source}:{occurred_on}:{int(datetime.now().timestamp() * 1000)}"

    with get_conn() as conn:
        conn.execute(
            """INSERT INTO contribution_events (username, source, ref, weight, occurred_on, note, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(username, ref) DO UPDATE SET
                 source = excluded.source, weight = excluded.weight,
                 occurred_on = excluded.occurred_on, note = excluded.note""",
            (username, source, ref, weight, occurred_on, note or "", _iso(datetime.now())),
        )
        row = conn.execute(
            "SELECT * FROM contribution_events WHERE username = ? AND ref = ?",
            (username, ref),
        ).fetchone()
    return {
        "id": row["id"],
        "username": row["username"],
        "source": row["source"],
        "ref": row["ref"],
        "weight": float(row["weight"]),
        "occurred_on": row["occurred_on"],
        "note": row["note"],
    }


if __name__ == "__main__":
    init_db()
    print(f"贡献星盘数据库已初始化：{DB_PATH}")
    for src, weight in SOURCE_WEIGHTS.items():
        print(f"  {SOURCE_LABELS.get(src, src):<4} 权重 {weight}")
