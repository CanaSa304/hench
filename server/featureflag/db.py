"""功能开关（Feature Flags）数据存储层。

数据库文件：server/featureflag/featureflag.db

数值约定（全项目通用）：
    enabled = 0 → 关闭
    enabled = 1 → 开启

表结构：
- feature_flags  功能开关（一个开关一行，按 group_key / parent_key 组织层级）

设计要点：
- 开关清单「内置」在 DEFAULT_FLAGS 中，首次启动（或每次启动）以 INSERT OR IGNORE
  幂等补齐；已存在的行只更新展示文案 / 排序，绝不覆盖管理员设置的 enabled，
  因此重启服务不会丢失配置，后续版本新增开关也会自动出现。
- 首页按「板块级开关 + 板块内子项开关」两级控制：
  板块开关关闭时整块不渲染；板块开时再由子项开关决定每一条是否显示。
- 功能页（如商品详情页）用独立分组单独控制，开关关闭时页面不请求也不渲染对应模块。
- 未来新增其它功能（如商城、直播入口）只需在 DEFAULT_FLAGS 里加一行，
  无需改动表结构或前端读取逻辑。

单独运行可初始化数据库文件：
    python db.py
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "featureflag.db")

# 共享用户库（账号 / 令牌由 server/contact 维护），用于校验管理员 token。
_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS feature_flags (
    key         TEXT PRIMARY KEY,
    group_key   TEXT NOT NULL DEFAULT 'home',
    parent_key  TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    sort_order  INTEGER NOT NULL DEFAULT 0,
    updated_at  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_flags_group ON feature_flags(group_key, sort_order);
CREATE INDEX IF NOT EXISTS idx_flags_parent ON feature_flags(parent_key);
"""

# 分组中文名（后台配置页用；新增分组时在此登记即可）
GROUP_NAMES = {
    "home": "首页模块显示",
    "product-detail": "商品详情页",
}

# 内置开关清单：(key, group_key, parent_key, name, description, enabled, sort_order)
# sort_order 同时决定后台配置页与前端的展示顺序，按 10 递增便于以后插队。
DEFAULT_FLAGS = [
    # ---- 首页：顶部导航 ----
    ("home.nav", "home", "", "顶部导航", "HENCH 标题栏与通知铃铛", 1, 10),

    # ---- 首页：轮播图板块 + 每一张轮播 ----
    ("home.banner", "home", "", "轮播图板块", "首页顶部整块轮播区域", 1, 20),
    ("home.banner.brand", "home", "home.banner", "轮播 · 恒睿聚达", "第 1 张品牌轮播", 1, 21),
    ("home.banner.seal", "home", "home.banner", "轮播 · 高性能密封胶条", "第 2 张产品轮播", 1, 22),
    ("home.banner.service", "home", "home.banner", "轮播 · 企业专属技术服务", "第 3 张服务轮播", 1, 23),

    # ---- 首页：公司简介板块（内容区第一个板块，位于快捷入口上方） ----
    ("home.about", "home", "", "公司简介板块", "首页内容区顶部的公司简介卡片", 1, 25),

    # ---- 首页：快捷入口板块 + 每一个入口（默认关闭） ----
    ("home.entries", "home", "", "快捷入口板块", "横向滑动的快捷入口区域（含标题）", 0, 30),
    ("home.entries.category", "home", "home.entries", "入口 · 分类导购", "快捷入口", 1, 31),
    ("home.entries.brand", "home", "home.entries", "入口 · 品牌专区", "快捷入口", 1, 32),
    ("home.entries.discount", "home", "home.entries", "入口 · 折扣专区", "快捷入口", 1, 33),
    ("home.entries.buy-hench", "home", "home.entries", "入口 · 技术服务", "快捷入口", 1, 34),
    ("home.entries.buy-xbox", "home", "home.entries", "入口 · 企业支持", "快捷入口", 1, 35),
    ("home.entries.buy-hengchi", "home", "home.entries", "入口 · 个人定制", "快捷入口", 1, 36),
    ("home.entries.community", "home", "home.entries", "入口 · 社区", "快捷入口", 1, 37),
    ("home.entries.publish", "home", "home.entries", "入口 · 发布", "快捷入口", 1, 38),
    ("home.entries.marketing", "home", "home.entries", "入口 · 营销中心", "快捷入口", 1, 39),

    # ---- 首页：数据型板块（默认关闭；开启后还需有数据才展示） ----
    ("home.featured", "home", "", "精选好物板块", "来自商品服务的 featured 商品", 0, 40),
    ("home.foryou", "home", "", "猜你喜欢板块", "来自推荐引擎的个性化商品", 0, 50),

    # ---- 首页：服务中心板块 + 每一张卡片（板块默认关闭，子项保持开启便于重新启用） ----
    ("home.cards", "home", "", "服务中心板块", "底部四宫格服务卡片（含标题）", 0, 60),
    ("home.cards.about", "home", "home.cards", "卡片 · 公司简介", "服务中心卡片", 1, 61),
    ("home.cards.products", "home", "home.cards", "卡片 · 产品与服务", "服务中心卡片", 1, 62),
    ("home.cards.news", "home", "home.cards", "卡片 · 新闻动态", "服务中心卡片", 1, 63),
    ("home.cards.contact", "home", "home.cards", "卡片 · 联系我们", "服务中心卡片", 1, 64),

    # ---- 首页：产品列表板块（服务中心下方，一列多行展示商品） ----
    ("home.products", "home", "", "产品列表板块", "服务中心下方的一列多行商品列表", 1, 70),

    # ---- 商品详情页：相关推荐（默认关闭） ----
    ("product-detail.related", "product-detail", "", "相关推荐",
     "商品详情页底部的相关推荐 / 看了又看板块（关闭后不请求推荐接口、不渲染）", 0, 10),
]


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
    """建表并幂等补齐内置开关；不覆盖管理员已保存的 enabled 值。"""
    with get_conn() as conn:
        conn.executescript(SCHEMA)
        # 历史库兼容：早期版本若缺列则补上（与项目其它服务保持同一范式）
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(feature_flags)").fetchall()]
        if cols and "description" not in cols:
            conn.execute("ALTER TABLE feature_flags ADD COLUMN description TEXT NOT NULL DEFAULT ''")
        if cols and "sort_order" not in cols:
            conn.execute("ALTER TABLE feature_flags ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0")
        if cols and "parent_key" not in cols:
            conn.execute("ALTER TABLE feature_flags ADD COLUMN parent_key TEXT NOT NULL DEFAULT ''")
        conn.executemany(
            """INSERT INTO feature_flags
                   (key, group_key, parent_key, name, description, enabled, sort_order, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET
                   group_key   = excluded.group_key,
                   parent_key  = excluded.parent_key,
                   name        = excluded.name,
                   description = excluded.description,
                   sort_order  = excluded.sort_order
            """,
            [(k, g, p, n, d, 1 if e else 0, s, _now())
             for (k, g, p, n, d, e, s) in DEFAULT_FLAGS],
        )


def _row(row: sqlite3.Row) -> dict:
    return {
        "key": row["key"],
        "group_key": row["group_key"],
        "parent_key": row["parent_key"] or "",
        "name": row["name"],
        "description": row["description"] or "",
        "enabled": int(row["enabled"]),
        "sort_order": int(row["sort_order"]),
        "updated_at": row["updated_at"] or "",
    }


def list_flags(group: str | None = None) -> list[dict]:
    """返回开关明细（后台配置页用），按分组 / 排序输出。"""
    with get_conn() as conn:
        if group:
            rows = conn.execute(
                "SELECT * FROM feature_flags WHERE group_key = ? ORDER BY sort_order, key",
                (group,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM feature_flags ORDER BY group_key, sort_order, key"
            ).fetchall()
    return [_row(r) for r in rows]


def flag_map(group: str | None = None) -> dict[str, int]:
    """返回 {开关 key: 0/1} 精简映射（小程序读，未登记的 key 前端按默认开启处理）。"""
    with get_conn() as conn:
        if group:
            rows = conn.execute(
                "SELECT key, enabled FROM feature_flags WHERE group_key = ?", (group,)
            ).fetchall()
        else:
            rows = conn.execute("SELECT key, enabled FROM feature_flags").fetchall()
    return {r["key"]: int(r["enabled"]) for r in rows}


def set_flag(key: str, enabled) -> dict | None:
    """单项切换，仅允许更新已内置登记的开关，返回更新后的行。"""
    value = 1 if (enabled is True or enabled == 1 or enabled == "1") else 0
    with get_conn() as conn:
        row = conn.execute("SELECT key FROM feature_flags WHERE key = ?", (key,)).fetchone()
        if row is None:
            return None
        conn.execute(
            "UPDATE feature_flags SET enabled = ?, updated_at = ? WHERE key = ?",
            (value, _now(), key),
        )
        updated = conn.execute(
            "SELECT * FROM feature_flags WHERE key = ?", (key,)
        ).fetchone()
    return _row(updated)


def set_flags_batch(mapping: dict) -> int:
    """批量保存 {key: 0/1}，未知 key 静默忽略，返回实际更新条数。"""
    if not isinstance(mapping, dict) or not mapping:
        return 0
    now = _now()
    changed = 0
    with get_conn() as conn:
        known = {r["key"] for r in conn.execute("SELECT key FROM feature_flags").fetchall()}
        for key, enabled in mapping.items():
            if key not in known:
                continue
            value = 1 if (enabled is True or enabled == 1 or enabled == "1") else 0
            conn.execute(
                "UPDATE feature_flags SET enabled = ?, updated_at = ? WHERE key = ?",
                (value, now, key),
            )
            changed += 1
    return changed


# ----------------------------- 账号 / 令牌校验（读取共享库） -----------------------------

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
        "id": row["id"],
        "username": row["username"],
        "uuid": row["uuid"] or "",
        "nickname": row["nickname"] or "",
        "avatar": row["avatar"] or "",
        "wechat_bound": bool(row["openid"]),
    }


if __name__ == "__main__":
    init_db()
    print(f"功能开关数据库已初始化：{DB_PATH}（共 {len(list_flags())} 个开关）")
