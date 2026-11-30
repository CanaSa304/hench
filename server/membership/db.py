"""会员 / 成长值 / 积分数据的 SQLite 存储层。

数据库文件：server/membership/membership.db

表结构：
- tiers          会员等级配置（level 越小等级越低；min_growth 为升级所需成长值门槛）
- memberships    会员账户（按 username 隔离，记录成长值 / 积分 / 累计消费）
- points_log    积分流水（成长值与积分的每一笔变动都留痕，便于对账与幂等发奖）

单独运行可初始化并写入默认等级：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "membership.db")

# 共享用户库（账号 / 令牌由 server/contact 维护），用于校验 token 并解析 owner。
_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

# 积分兑换规则（全局配置，前端会随 /me 一起下发，保持一致）
POINTS_CASH_RATE = 100      # 100 积分 = 1 元
MAX_REDEEM_RATIO = 0.5      # 积分最多抵扣订单金额的 50%

# 默认等级阶梯：门槛为成长值；折扣率 < 1 表示会员专享折扣；积分倍率影响消费得积分。
_DEFAULT_TIERS = [
    {"level": 1, "name": "普通会员", "min_growth": 0, "discount_rate": 1.0, "points_rate": 1.0,
     "icon": "👤", "benefits": "消费得积分，积分可抵现"},
    {"level": 2, "name": "银卡会员", "min_growth": 500, "discount_rate": 0.95, "points_rate": 1.2,
     "icon": "🥈", "benefits": "全场 95 折，积分 1.2 倍，专属客服"},
    {"level": 3, "name": "金卡会员", "min_growth": 2000, "discount_rate": 0.90, "points_rate": 1.5,
     "icon": "🥇", "benefits": "全场 9 折，积分 1.5 倍，生日礼遇"},
    {"level": 4, "name": "钻石会员", "min_growth": 8000, "discount_rate": 0.85, "points_rate": 2.0,
     "icon": "💎", "benefits": "全场 85 折，积分 2 倍，优先发货 + 专属顾问"},
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS tiers (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    level         INTEGER NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    min_growth    REAL NOT NULL DEFAULT 0,
    discount_rate REAL NOT NULL DEFAULT 1.0,
    points_rate   REAL NOT NULL DEFAULT 1.0,
    icon          TEXT NOT NULL DEFAULT '',
    benefits      TEXT NOT NULL DEFAULT '',
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
    username     TEXT PRIMARY KEY,
    growth       REAL NOT NULL DEFAULT 0,
    points       INTEGER NOT NULL DEFAULT 0,
    total_spent  REAL NOT NULL DEFAULT 0,
    updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS points_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    username    TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'points',   -- points(积分) / growth(成长值)
    change      REAL NOT NULL DEFAULT 0,
    reason      TEXT NOT NULL DEFAULT '',
    order_no    TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_points_log_user ON points_log(username);
CREATE INDEX IF NOT EXISTS idx_points_log_order ON points_log(order_no);

-- 已完成发放回退的订单（退款 / 取消的幂等标记，避免重复回退）
CREATE TABLE IF NOT EXISTS award_revocations (
    order_no    TEXT PRIMARY KEY,
    username    TEXT NOT NULL,
    created_at  TEXT NOT NULL
);

-- 已退回「积分抵扣」的订单（与发放回退分开记账，同一订单可两者兼有）
CREATE TABLE IF NOT EXISTS point_restores (
    order_no    TEXT PRIMARY KEY,
    username    TEXT NOT NULL,
    points      INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);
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
    """建表并写入默认等级（幂等）。"""
    with get_conn() as conn:
        conn.executescript(SCHEMA)
        for t in _DEFAULT_TIERS:
            if conn.execute("SELECT 1 FROM tiers WHERE level = ?", (t["level"],)).fetchone():
                continue
            now = _iso(datetime.now())
            conn.execute(
                """INSERT INTO tiers (level, name, min_growth, discount_rate, points_rate, icon, benefits, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (t["level"], t["name"], t["min_growth"], t["discount_rate"],
                 t["points_rate"], t["icon"], t["benefits"], now),
            )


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


# ----------------------------- 等级 -----------------------------

def get_tiers() -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM tiers ORDER BY level ASC").fetchall()
    return [_row_to_tier(r) for r in rows]


def get_tier_by_growth(growth: float) -> dict:
    """根据成长值返回当前应处等级（取门槛 <= growth 的最高等级）。"""
    tiers = get_tiers()
    current = tiers[0] if tiers else None
    for t in tiers:
        if growth >= t["min_growth"]:
            current = t
        else:
            break
    return current


def _row_to_tier(row: sqlite3.Row) -> dict:
    return {
        "level": row["level"],
        "name": row["name"],
        "min_growth": float(row["min_growth"]),
        "discount_rate": float(row["discount_rate"]),
        "points_rate": float(row["points_rate"]),
        "icon": row["icon"] or "",
        "benefits": row["benefits"] or "",
    }


# ----------------------------- 会员账户 -----------------------------

def get_or_create_membership(username: str) -> dict:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
        if row is None:
            now = _iso(datetime.now())
            conn.execute(
                "INSERT INTO memberships (username, growth, points, total_spent, updated_at) VALUES (?, 0, 0, 0, ?)",
                (username, now),
            )
            row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
    return _row_to_membership(row)


def get_membership(username: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
    return _row_to_membership(row) if row else None


def _row_to_membership(row: sqlite3.Row) -> dict:
    return {
        "username": row["username"],
        "growth": float(row["growth"]),
        "points": int(row["points"]),
        "total_spent": float(row["total_spent"]),
        "updated_at": row["updated_at"],
    }


def _apply_tier(m: dict) -> dict:
    """在会员账户基础上附加等级信息与升级进度。"""
    growth = m["growth"]
    tiers = get_tiers()
    current = get_tier_by_growth(growth)
    next_tier = None
    growth_to_next = 0
    for t in tiers:
        if t["level"] > current["level"]:
            next_tier = t
            growth_to_next = max(0, t["min_growth"] - growth)
            break
    m["tier"] = current
    m["nextTier"] = next_tier
    m["growthToNext"] = growth_to_next
    m["pointsCashRate"] = POINTS_CASH_RATE
    m["maxRedeemRatio"] = MAX_REDEEM_RATIO
    m["tiers"] = tiers
    return m


def get_membership_with_tier(username: str) -> dict | None:
    m = get_or_create_membership(username)
    return _apply_tier(m)


# ----------------------------- 积分 / 成长值变动 -----------------------------

def _add_log(conn, username: str, kind: str, change: float, reason: str, order_no: str) -> None:
    now = _iso(datetime.now())
    conn.execute(
        "INSERT INTO points_log (username, kind, change, reason, order_no, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (username, kind, change, reason, order_no or "", now),
    )


def _order_awarded(conn, order_no: str) -> bool:
    """该订单是否已发放过成长值 / 积分（幂等判断）。"""
    row = conn.execute(
        "SELECT 1 FROM points_log WHERE order_no = ? AND kind = 'growth' LIMIT 1",
        (order_no,),
    ).fetchone()
    return row is not None


def award_on_paid(username: str, order_no: str, amount: float) -> dict:
    """订单支付成功后发放成长值 + 积分（按当前等级倍率；对同一 order_no 幂等）。

    成长值：每消费 1 元得 1 成长值。
    积分：floor(消费金额 / 10 * 等级倍率)。
    """
    amount = float(amount or 0)
    m = get_or_create_membership(username)
    tier = get_tier_by_growth(m["growth"])
    growth_gain = round(amount, 2)
    points_gain = int(amount // 10 * tier["points_rate"])

    with get_conn() as conn:
        if _order_awarded(conn, order_no):
            # 已发放过，直接返回当前账户（避免重复发奖）
            row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
            return _apply_tier(_row_to_membership(row))
        now = _iso(datetime.now())
        conn.execute(
            "UPDATE memberships SET growth = growth + ?, points = points + ?, total_spent = total_spent + ?, updated_at = ? WHERE username = ?",
            (growth_gain, points_gain, round(amount, 2), now, username),
        )
        _add_log(conn, username, "growth", growth_gain, "消费获得成长值", order_no)
        if points_gain:
            _add_log(conn, username, "points", points_gain, "消费获得积分", order_no)
        row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
    return _apply_tier(_row_to_membership(row))


def revoke_on_refund(username: str, order_no: str) -> dict:
    """退款 / 取消已支付订单后，回退该订单发放的成长值、积分与累计消费。

    以 points_log 中该订单的正向发放记录为准；按订单号幂等。积分若已被消费，
    最多回退到 0，不产生负余额。回退会写入负向流水，便于用户与管理员对账。
    """
    order_no = (order_no or "").strip()
    if not order_no or not username:
        raise ValueError("缺少订单号或账号")
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            if conn.execute(
                "SELECT 1 FROM award_revocations WHERE order_no = ?", (order_no,)
            ).fetchone():
                row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
                return {"revoked": False, "reason": "already_revoked",
                        "membership": _apply_tier(_row_to_membership(row)) if row else None}
            logs = conn.execute(
                "SELECT kind, change FROM points_log "
                "WHERE order_no = ? AND username = ? AND kind IN ('growth', 'points') AND change > 0",
                (order_no, username),
            ).fetchall()
            growth = round(sum(float(r["change"]) for r in logs if r["kind"] == "growth"), 2)
            points = int(sum(float(r["change"]) for r in logs if r["kind"] == "points"))
            now = _iso(datetime.now())
            if growth <= 0 and points <= 0:
                # 未发放过也标记，避免同一订单反复尝试
                conn.execute(
                    "INSERT OR IGNORE INTO award_revocations (order_no, username, created_at) VALUES (?, ?, ?)",
                    (order_no, username, now),
                )
                return {"revoked": False, "reason": "no_award"}
            row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
            if row is None:
                conn.execute(
                    "INSERT OR IGNORE INTO memberships (username, growth, points, total_spent, updated_at) "
                    "VALUES (?, 0, 0, 0, ?)", (username, now),
                )
                row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
            actual_points = min(points, max(0, int(row["points"])))
            actual_growth = min(growth, max(0.0, float(row["growth"])))
            actual_spent = min(growth, max(0.0, float(row["total_spent"])))
            conn.execute(
                "UPDATE memberships SET growth = MAX(0, growth - ?), points = MAX(0, points - ?), "
                "total_spent = MAX(0, total_spent - ?), updated_at = ? WHERE username = ?",
                (actual_growth, actual_points, actual_spent, now, username),
            )
            if actual_growth:
                _add_log(conn, username, "growth", -actual_growth, "订单退款/取消回退成长值", order_no)
            if actual_points:
                _add_log(conn, username, "points", -actual_points, "订单退款/取消回退积分", order_no)
            conn.execute(
                "INSERT OR IGNORE INTO award_revocations (order_no, username, created_at) VALUES (?, ?, ?)",
                (order_no, username, now),
            )
            row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
        except Exception:
            conn.rollback()
            raise
        return {"revoked": True, "growth": actual_growth, "points": actual_points,
                "membership": _apply_tier(_row_to_membership(row))}


def restore_redeemed_points(username: str, order_no: str) -> dict:
    """订单取消 / 退款 / 下单失败时退回该订单已抵扣的积分（按订单号幂等）。

    抵扣记录来自 points_log 中该订单的负向「积分抵扣」流水，退回写正向流水。
    """
    order_no = (order_no or "").strip()
    if not order_no or not username:
        raise ValueError("缺少订单号或账号")
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            if conn.execute("SELECT 1 FROM point_restores WHERE order_no = ?", (order_no,)).fetchone():
                return {"restored": False, "reason": "already_restored"}
            logs = conn.execute(
                "SELECT change FROM points_log WHERE order_no = ? AND username = ? "
                "AND kind = 'points' AND change < 0 AND reason = ?",
                (order_no, username, "积分抵扣"),
            ).fetchall()
            points = int(sum(-float(r["change"]) for r in logs))
            now = _iso(datetime.now())
            if points <= 0:
                conn.execute(
                    "INSERT OR IGNORE INTO point_restores (order_no, username, points, created_at) "
                    "VALUES (?, ?, 0, ?)", (order_no, username, now),
                )
                return {"restored": False, "reason": "no_redeem"}
            row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
            if row is None:
                conn.execute(
                    "INSERT OR IGNORE INTO memberships (username, growth, points, total_spent, updated_at) "
                    "VALUES (?, 0, 0, 0, ?)", (username, now),
                )
            conn.execute(
                "UPDATE memberships SET points = points + ?, updated_at = ? WHERE username = ?",
                (points, now, username),
            )
            _add_log(conn, username, "points", points, "订单取消/退款退回积分抵扣", order_no)
            conn.execute(
                "INSERT OR IGNORE INTO point_restores (order_no, username, points, created_at) "
                "VALUES (?, ?, ?, ?)", (order_no, username, points, now),
            )
            row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
        except Exception:
            conn.rollback()
            raise
        return {"restored": True, "points": points,
                "membership": _apply_tier(_row_to_membership(row))}


def redeem_points(username: str, want_points: int, order_no: str = "") -> dict:
    """抵扣积分：校验余额后扣减，返回实际抵扣的积分与剩余积分。余额不足时按可用余额抵扣。"""
    want_points = int(want_points or 0)
    if want_points <= 0:
        raise ValueError("抵扣积分需大于 0")
    m = get_or_create_membership(username)
    used = min(want_points, m["points"])
    if used <= 0:
        raise ValueError("可用积分不足")
    with get_conn() as conn:
        now = _iso(datetime.now())
        conn.execute(
            "UPDATE memberships SET points = points - ?, updated_at = ? WHERE username = ?",
            (used, now, username),
        )
        _add_log(conn, username, "points", -used, "积分抵扣", order_no)
        row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
    return {"used": used, "remaining": int(row["points"]), "value": round(used / POINTS_CASH_RATE, 2)}


def get_points_log(username: str, limit: int = 50) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM points_log WHERE username = ? ORDER BY id DESC LIMIT ?",
            (username, limit),
        ).fetchall()
    return [
        {
            "id": r["id"], "kind": r["kind"], "change": float(r["change"]),
            "reason": r["reason"], "order_no": r["order_no"], "created_at": r["created_at"],
        }
        for r in rows
    ]


# ----------------------------- 管理端：会员列表 / 手工调整 -----------------------------

def list_members(keyword: str = "", page: int = 1, limit: int = 20) -> dict:
    """管理员：分页列出会员账户（附带当前等级与升级进度）。"""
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
    where = ""
    params: list = []
    if keyword:
        where = " WHERE username LIKE ?"
        params = ["%" + keyword + "%"]
    tiers = get_tiers()
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM memberships" + where, params).fetchone()["c"]
        rows = conn.execute(
            "SELECT * FROM memberships" + where + " ORDER BY growth DESC, username ASC LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
        result = []
        for r in rows:
            m = _row_to_membership(r)
            tier = tiers[0] if tiers else {"level": 1, "name": "普通会员", "icon": ""}
            next_tier = None
            for t in tiers:
                if m["growth"] >= t["min_growth"]:
                    tier = t
                elif next_tier is None:
                    next_tier = t
            result.append({
                **m,
                "tier": tier,
                "nextTier": next_tier,
                "growthToNext": round(next_tier["min_growth"] - m["growth"], 2) if next_tier else 0,
            })
    return {"list": result, "total": total, "page": page, "limit": limit}


def get_admin_log(username: str = "", limit: int = 100) -> list[dict]:
    """管理员：查看任意会员的积分 / 成长值流水（不传账号则返回全站最近流水）。"""
    try:
        limit = min(max(1, int(limit)), 500)
    except (TypeError, ValueError):
        limit = 100
    username = (username or "").strip()
    with get_conn() as conn:
        if username:
            rows = conn.execute(
                "SELECT * FROM points_log WHERE username = ? ORDER BY id DESC LIMIT ?",
                (username, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM points_log ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
    return [
        {
            "id": r["id"], "username": r["username"], "kind": r["kind"],
            "change": float(r["change"]), "reason": r["reason"],
            "order_no": r["order_no"], "created_at": r["created_at"],
        }
        for r in rows
    ]


def get_admin_stats() -> dict:
    """管理员：会员体系概览（人数 / 各等级分布 / 积分与成长值总量 / 累计消费）。"""
    tiers = get_tiers()
    with get_conn() as conn:
        row = conn.execute(
            """SELECT COUNT(*) AS c, COALESCE(SUM(points),0) AS p, COALESCE(SUM(growth),0) AS g,
                      COALESCE(SUM(total_spent),0) AS s FROM memberships"""
        ).fetchone()
        rows = conn.execute("SELECT growth FROM memberships").fetchall()
    distribution = [{"level": t["level"], "name": t["name"], "icon": t["icon"], "count": 0} for t in tiers]
    for r in rows:
        growth = float(r["growth"] or 0)
        idx = 0
        for i, t in enumerate(tiers):
            if growth >= t["min_growth"]:
                idx = i
            else:
                break
        if distribution:
            distribution[idx]["count"] += 1
    total = int(row["c"] or 0)
    return {
        "total": total,
        "points": int(row["p"] or 0),
        "growth": round(float(row["g"] or 0), 2),
        "totalSpent": round(float(row["s"] or 0), 2),
        "avgSpent": round(float(row["s"] or 0) / total, 2) if total else 0.0,
        "distribution": distribution,
    }


def admin_adjust(username: str, points_delta: float = 0, growth_delta: float = 0,
                 reason: str = "", operator: str = "") -> dict:
    """管理员：手工增减积分 / 成长值（写入变动流水，返回调整后的会员信息）。"""
    username = (username or "").strip()
    if not username:
        raise ValueError("请提供会员账号")
    try:
        points_delta = float(points_delta or 0)
        growth_delta = float(growth_delta or 0)
    except (TypeError, ValueError):
        raise ValueError("积分 / 成长值需为数字")
    if not points_delta and not growth_delta:
        raise ValueError("积分与成长值至少填写一项")
    reason = (reason or "").strip() or "管理员调整"
    if operator:
        reason = reason + "（操作人：" + operator + "）"
    m = get_or_create_membership(username)
    now = _iso(datetime.now())
    with get_conn() as conn:
        new_points = max(0, int(m["points"] + points_delta))
        new_growth = max(0.0, round(m["growth"] + growth_delta, 2))
        conn.execute(
            "UPDATE memberships SET points = ?, growth = ?, updated_at = ? WHERE username = ?",
            (new_points, new_growth, now, username),
        )
        applied_points = new_points - int(m["points"])
        applied_growth = round(new_growth - float(m["growth"]), 2)
        if applied_points:
            _add_log(conn, username, "points", applied_points, reason, "")
        if applied_growth:
            _add_log(conn, username, "growth", applied_growth, reason, "")
        row = conn.execute("SELECT * FROM memberships WHERE username = ?", (username,)).fetchone()
    return _apply_tier(_row_to_membership(row))


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
    print("等级阶梯：")
    for t in get_tiers():
        print(f"  L{t['level']} {t['name']}  门槛{t['min_growth']}  折扣{t['discount_rate']}  积分倍率{t['points_rate']}")
