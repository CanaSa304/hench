"""商品 / 目录 / SKU / 库存数据的 SQLite 存储层。

数据库文件：server/product/product.db

表结构：
- products        商品主表（pid 唯一，category 用作分类，featured 标记精选）
- product_variants 商品规格（SKU）子表（每个商品可有多规格，含 price / stock）

单独运行可初始化表结构（不再写入示例商品）：
    python db.py
"""
from __future__ import annotations

import os
import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "product.db")

# 共享用户库（账号/令牌由 server/contact 维护），用于校验 token 并解析 owner。
_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

CATEGORIES = ("material", "tech")

SCHEMA = """
CREATE TABLE IF NOT EXISTS products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    pid         TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    emoji       TEXT NOT NULL DEFAULT '',
    tag         TEXT NOT NULL DEFAULT '',
    category    TEXT NOT NULL DEFAULT 'material',
    featured    INTEGER NOT NULL DEFAULT 0,
    spec        TEXT NOT NULL DEFAULT '',
    price       REAL NOT NULL DEFAULT 0,
    desc        TEXT NOT NULL DEFAULT '',
    cover       TEXT NOT NULL DEFAULT '',
    images      TEXT NOT NULL DEFAULT '[]',
    video       TEXT NOT NULL DEFAULT '',          -- 商品视频 URL（管理端上传，详情页轮播最后一屏播放）
    weight      REAL NOT NULL DEFAULT 0,           -- 单件重量(kg)，按重量计费的运费模板使用
    freight_template_id INTEGER NOT NULL DEFAULT 0, -- 运费模板 ID（0 = 使用默认模板）
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE INDEX IF NOT EXISTS idx_products_featured ON products(featured);

CREATE TABLE IF NOT EXISTS product_variants (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id  INTEGER NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    spec        TEXT NOT NULL DEFAULT '',
    price       REAL NOT NULL DEFAULT 0,
    stock       INTEGER NOT NULL DEFAULT 0,
    low_stock_threshold INTEGER NOT NULL DEFAULT 10,
    created_at  TEXT NOT NULL,
    UNIQUE (product_id, name)
);

CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id);

-- 品牌主表：商品按 brand_id 归属到品牌，支撑「品牌专区 / 品牌旗舰店」聚合与筛选
CREATE TABLE IF NOT EXISTS brands (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    bid         TEXT NOT NULL UNIQUE,        -- 品牌唯一编码（业务侧引用，如 hengchi-material）
    name        TEXT NOT NULL,
    logo        TEXT NOT NULL DEFAULT '',     -- emoji 或图片 URL
    slogan      TEXT NOT NULL DEFAULT '',
    intro       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_brands_bid ON brands(bid);
"""

# 示例品牌（幂等写入，与示例商品通过 brand_id 关联）
_BRAND_SEED = [
    {"bid": "hengchi-material", "name": "恒睿聚达材料", "logo": "🏭",
     "slogan": "高性能材料专家",
     "intro": "专注高分子复合材料、纤维复合板与功能膜材料，服务工业设备、建筑门窗及环保化工等场景。"},
    {"bid": "hench", "name": "Hench", "logo": "💻",
     "slogan": "商用智能硬件",
     "intro": "Hench 商用轻薄本，搭载低发热静音设计，为移动办公与商务演示而生。"},
    {"bid": "xbox", "name": "Xbox", "logo": "🎮",
     "slogan": "精英游戏外设",
     "intro": "Xbox Elite 系列高品质无线控制器，握感舒适、响应灵敏，适配主机与 PC。"},
    {"bid": "hengchi-soft", "name": "恒睿聚达数字", "logo": "🌐",
     "slogan": "软件与订阅服务",
     "intro": "恒睿聚达 365、恒睿聚达 Edge 等软件订阅与数字服务，守护你的数字生活。"},
]

# 示例商品 pid -> 品牌 bid（供 seed 写入与历史库迁移回填）
PID_BRAND = {
    "seal-tape": "hengchi-material",
    "composite-sheet": "hengchi-material",
    "membrane": "hengchi-material",
    "hench-laptop": "hench",
    "xbox-elite": "xbox",
    "hengchi-365": "hengchi-soft",
    "hengchi-edge": "hengchi-soft",
}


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
    """建表；商品目录以库内真实数据为准，不再写入任何示例商品。"""
    with get_conn() as conn:
        conn.executescript(SCHEMA)
        # 兼容历史库缺失的 images 列
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(products)").fetchall()]
        if "images" not in cols:
            conn.execute("ALTER TABLE products ADD COLUMN images TEXT NOT NULL DEFAULT '[]'")
        # 兼容历史库缺失的 product_variants.low_stock_threshold 列
        vcols = [r["name"] for r in conn.execute("PRAGMA table_info(product_variants)").fetchall()]
        if "low_stock_threshold" not in vcols:
            conn.execute("ALTER TABLE product_variants ADD COLUMN low_stock_threshold INTEGER NOT NULL DEFAULT 10")
        # 运费体系 / 商品视频所需字段（历史库补齐）
        for col, ddl in (
            ("weight", "REAL NOT NULL DEFAULT 0"),
            ("freight_template_id", "INTEGER NOT NULL DEFAULT 0"),
            ("video", "TEXT NOT NULL DEFAULT ''"),
        ):
            if col not in cols:
                conn.execute(f"ALTER TABLE products ADD COLUMN {col} {ddl}")
        # 品牌维度（历史库补齐）：商品归属到品牌，支撑品牌专区 / 旗舰店
        if "brand_id" not in cols:
            conn.execute("ALTER TABLE products ADD COLUMN brand_id TEXT NOT NULL DEFAULT ''")
            # 历史库已有示例商品：按 PID_BRAND 回填品牌归属
            for pid, bid in PID_BRAND.items():
                conn.execute("UPDATE products SET brand_id = ? WHERE pid = ? AND (brand_id IS NULL OR brand_id = '')", (bid, pid))
    seed_brands()
    seed()


# ----------------------------- 账号/令牌校验（读取共享库） -----------------------------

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


# ----------------------------- 行映射 -----------------------------

def _row_to_variant(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "spec": row["spec"],
        "price": row["price"],
        "stock": row["stock"],
        "low_stock_threshold": int(row["low_stock_threshold"] or 0),
    }


def _row_to_product(row: sqlite3.Row, variants: list[dict] | None = None, brand: dict | None = None) -> dict:
    try:
        price = float(row["price"])
    except (TypeError, ValueError):
        price = 0.0
    try:
        images = json.loads(row["images"]) if row["images"] else []
    except (ValueError, TypeError):
        images = []
    if not isinstance(images, list):
        images = []
    try:
        weight = round(float(row["weight"] or 0), 3)
    except (IndexError, TypeError, ValueError):
        weight = 0.0
    try:
        freight_template_id = int(row["freight_template_id"] or 0)
    except (IndexError, TypeError, ValueError):
        freight_template_id = 0
    brand_id = row["brand_id"] if "brand_id" in (row.keys() if hasattr(row, "keys") else []) else ""
    video = row["video"] if "video" in (row.keys() if hasattr(row, "keys") else []) else ""
    return {
        "id": row["id"],
        "pid": row["pid"],
        "name": row["name"],
        "emoji": row["emoji"],
        "tag": row["tag"],
        "category": row["category"],
        "featured": bool(row["featured"]),
        "spec": row["spec"],
        "price": round(price, 2),
        "desc": row["desc"],
        "cover": row["cover"],
        "images": images,
        "video": video or "",
        "weight": weight,
        "freight_template_id": freight_template_id,
        "brand_id": brand_id or "",
        "brand": brand,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "variants": variants if variants is not None else [],
    }


# ----------------------------- 示例数据 -----------------------------

# 运营已在后台下架全部示例商品，商品目录以 product.db 的真实数据为准。
# seed() 会在每次服务启动时执行，这里必须保持为空，否则已删除的示例商品
# 会在重启后「复活」，重新出现在后台和小程序产品页。
_SEED = []


def seed() -> None:
    """保留接口兼容；不再写入示例商品，商品目录完全以 product.db 为准。"""
    return


# ----------------------------- 品牌（品牌专区 / 品牌旗舰店） -----------------------------

def seed_brands() -> None:
    """幂等写入示例品牌。"""
    now = _iso(datetime.now())
    with get_conn() as conn:
        for b in _BRAND_SEED:
            if conn.execute("SELECT 1 FROM brands WHERE bid = ?", (b["bid"],)).fetchone():
                continue
            conn.execute(
                """INSERT INTO brands (bid, name, logo, slogan, intro, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (b["bid"], b["name"], b.get("logo", ""), b.get("slogan", ""),
                 b.get("intro", ""), now, now),
            )


def _row_to_brand(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "bid": row["bid"],
        "name": row["name"],
        "logo": row["logo"] or "",
        "slogan": row["slogan"] or "",
        "intro": row["intro"] or "",
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def get_brands_map() -> dict:
    """返回 {bid: 精简品牌信息}，供商品聚合品牌名称 / logo 使用。"""
    with get_conn() as conn:
        rows = conn.execute("SELECT bid, name, logo, slogan FROM brands").fetchall()
    return {r["bid"]: {"bid": r["bid"], "name": r["name"], "logo": r["logo"] or "", "slogan": r["slogan"] or ""}
            for r in rows}


def list_brands() -> list[dict]:
    """品牌列表（含商品数量），用于品牌专区。"""
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT b.id AS id, b.bid AS bid, b.name AS name, b.logo AS logo,
                      b.slogan AS slogan, b.intro AS intro, b.created_at AS created_at,
                      b.updated_at AS updated_at,
                      COUNT(p.id) AS product_count
               FROM brands b
               LEFT JOIN products p ON p.brand_id = b.bid
               GROUP BY b.id
               ORDER BY b.id ASC"""
        ).fetchall()
    out = []
    for r in rows:
        b = _row_to_brand(r)
        b["product_count"] = int(r["product_count"] or 0)
        out.append(b)
    return out


def get_brand(bid: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM brands WHERE bid = ?", (bid,)).fetchone()
        if row is None:
            return None
        cnt = conn.execute("SELECT COUNT(*) AS c FROM products WHERE brand_id = ?", (bid,)).fetchone()["c"]
    b = _row_to_brand(row)
    b["product_count"] = int(cnt or 0)
    return b


def create_brand(data: dict) -> dict:
    now = _iso(datetime.now())
    name = (data.get("name") or "").strip()
    if not name:
        raise ValueError("品牌名称不能为空")
    bid = (data.get("bid") or "").strip()
    if not bid:
        bid = "b_" + now.replace(" ", "").replace(":", "").replace("-", "") + str(abs(hash(name)) % 1000)
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM brands WHERE bid = ?", (bid,)).fetchone():
            raise ValueError("品牌编码已存在")
        conn.execute(
            """INSERT INTO brands (bid, name, logo, slogan, intro, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (bid, name, data.get("logo", "") or "", data.get("slogan", "") or "",
             data.get("intro", "") or "", now, now),
        )
        row = conn.execute("SELECT * FROM brands WHERE bid = ?", (bid,)).fetchone()
    b = _row_to_brand(row)
    b["product_count"] = 0
    return b


def update_brand(bid: str, data: dict) -> dict | None:
    now = _iso(datetime.now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM brands WHERE bid = ?", (bid,)).fetchone()
        if row is None:
            return None
        fields = []
        params: list = []
        for col in ("name", "logo", "slogan", "intro"):
            if col in data:
                fields.append(col + " = ?")
                params.append(data[col] if data[col] is not None else "")
        if fields:
            fields.append("updated_at = ?")
            params.append(now)
            params.append(bid)
            conn.execute("UPDATE brands SET " + ", ".join(fields) + " WHERE bid = ?", params)
        row = conn.execute("SELECT * FROM brands WHERE bid = ?", (bid,)).fetchone()
        cnt = conn.execute("SELECT COUNT(*) AS c FROM products WHERE brand_id = ?", (bid,)).fetchone()["c"]
    b = _row_to_brand(row)
    b["product_count"] = int(cnt or 0)
    return b


def delete_brand(bid: str) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT id FROM brands WHERE bid = ?", (bid,)).fetchone()
        if row is None:
            return False
        # 解除该品牌下商品的归属，避免出现悬空 brand_id
        conn.execute("UPDATE products SET brand_id = '' WHERE brand_id = ?", (bid,))
        conn.execute("DELETE FROM brands WHERE bid = ?", (bid,))
    return True


# ----------------------------- 查询 -----------------------------

# 排序方式 -> SQL ORDER BY（安全：仅允许白名单内的列与方向）
_SORT_WHITELIST = {
    "default": "p.featured DESC, p.id ASC",
    "price_asc": "p.price ASC, p.id ASC",
    "price_desc": "p.price DESC, p.id ASC",
    "new": "p.created_at DESC, p.id DESC",
    "stock_asc": "(SELECT COALESCE(SUM(stock),0) FROM product_variants WHERE product_id = p.id) ASC, p.id ASC",
    "stock_desc": "(SELECT COALESCE(SUM(stock),0) FROM product_variants WHERE product_id = p.id) DESC, p.id ASC",
}


def list_products(category: str | None = None, keyword: str | None = None,
                  featured: bool | None = None, brand_id: str | None = None,
                  page: int = 1, limit: int = 50, sort: str = "default") -> dict:
    page = max(1, page)
    limit = min(max(1, limit), 200)
    offset = (page - 1) * limit
    where = []
    params: list = []
    if category:
        where.append("p.category = ?")
        params.append(category)
    if brand_id:
        where.append("p.brand_id = ?")
        params.append(brand_id)
    if keyword:
        like = "%" + keyword + "%"
        where.append("(p.name LIKE ? OR p.spec LIKE ? OR p.desc LIKE ? OR p.pid LIKE ?)")
        params.extend([like, like, like, like])
    if featured is not None:
        where.append("p.featured = ?")
        params.append(1 if featured else 0)
    clause = (" WHERE " + " AND ".join(where)) if where else ""
    order_by = _SORT_WHITELIST.get(sort, _SORT_WHITELIST["default"])

    brand_map = get_brands_map()
    with get_conn() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM products p" + clause, params).fetchone()["c"]
        rows = conn.execute(
            "SELECT * FROM products p" + clause + " ORDER BY " + order_by + " LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
        result = []
        for r in rows:
            vrows = conn.execute(
                "SELECT * FROM product_variants WHERE product_id = ? ORDER BY id ASC", (r["id"],)
            ).fetchall()
            b = brand_map.get(r["brand_id"]) if r["brand_id"] else None
            result.append(_row_to_product(r, [_row_to_variant(v) for v in vrows], b))
    return {"list": result, "total": total, "page": page, "limit": limit}


def get_product(pid: str) -> dict | None:
    brand_map = get_brands_map()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM products WHERE pid = ?", (pid,)).fetchone()
        if row is None:
            return None
        vrows = conn.execute(
            "SELECT * FROM product_variants WHERE product_id = ? ORDER BY id ASC", (row["id"],)
        ).fetchall()
        b = brand_map.get(row["brand_id"]) if row["brand_id"] else None
        return _row_to_product(row, [_row_to_variant(v) for v in vrows], b)


def get_categories() -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT category, COUNT(*) AS count FROM products GROUP BY category ORDER BY category"
        ).fetchall()
    labels = {"material": "材料优选", "tech": "技术服务"}
    return [{"key": r["category"], "name": labels.get(r["category"], r["category"]), "count": r["count"]}
            for r in rows]


# ----------------------------- 写入（管理端） -----------------------------

def _normalize_images(value) -> list:
    """轮播图统一为 URL 字符串数组，过滤空值与重复项。"""
    if not isinstance(value, list):
        return []
    result = []
    for item in value:
        url = str(item or "").strip()
        if url and url not in result:
            result.append(url)
    return result


def create_product(data: dict) -> dict:
    now = _iso(datetime.now())
    pid = (data.get("pid") or "").strip()
    name = (data.get("name") or "").strip()
    if not name:
        raise ValueError("商品名称不能为空")
    if not pid:
        pid = "p_" + now.replace(" ", "").replace(":", "").replace("-", "") + str(abs(hash(name)) % 1000)
    category = data.get("category") or "material"
    if category not in CATEGORIES:
        category = "material"
    images = _normalize_images(data.get("images"))
    cover = images[0] if images else str(data.get("cover", "") or "").strip()
    images = json.dumps(images, ensure_ascii=False)
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM products WHERE pid = ?", (pid,)).fetchone():
            raise ValueError("商品编号已存在")
        cur = conn.execute(
            """INSERT INTO products (pid, name, emoji, tag, category, featured, spec, price, desc, cover, images, video, brand_id, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (pid, name, data.get("emoji", ""), data.get("tag", ""),
             category, 1 if data.get("featured") else 0, data.get("spec", ""),
             float(data.get("price", 0) or 0), data.get("desc", ""), cover,
             images, str(data.get("video") or "").strip(),
             data.get("brand_id", "") or "", now, now),
        )
        pid_id = cur.lastrowid
        for v in (data.get("variants") or []):
            conn.execute(
                """INSERT INTO product_variants (product_id, name, spec, price, stock, low_stock_threshold, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (pid_id, v.get("name", ""), v.get("spec", ""), float(v.get("price", 0) or 0),
                 int(v.get("stock", 0) or 0), int(v.get("low_stock_threshold", 10) or 10), now),
            )
        row = conn.execute("SELECT * FROM products WHERE id = ?", (pid_id,)).fetchone()
        vrows = conn.execute("SELECT * FROM product_variants WHERE product_id = ?", (pid_id,)).fetchall()
    return _row_to_product(row, [_row_to_variant(v) for v in vrows])


def update_product(pid: str, data: dict) -> dict | None:
    now = _iso(datetime.now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM products WHERE pid = ?", (pid,)).fetchone()
        if row is None:
            return None
        fields = []
        params: list = []
        if "name" in data:
            fields.append("name = ?"); params.append((data["name"] or "").strip())
        if "emoji" in data:
            fields.append("emoji = ?"); params.append(data["emoji"])
        if "tag" in data:
            fields.append("tag = ?"); params.append(data["tag"])
        if "category" in data:
            fields.append("category = ?"); params.append(data["category"])
        if "featured" in data:
            fields.append("featured = ?"); params.append(1 if data["featured"] else 0)
        if "spec" in data:
            fields.append("spec = ?"); params.append(data["spec"])
        if "price" in data:
            fields.append("price = ?"); params.append(float(data["price"] or 0))
        if "desc" in data:
            fields.append("desc = ?"); params.append(data["desc"])
        if "images" in data:
            imgs = _normalize_images(data.get("images"))
            fields.append("images = ?"); params.append(json.dumps(imgs, ensure_ascii=False))
            if imgs:
                fields.append("cover = ?"); params.append(imgs[0])
        elif "cover" in data:
            fields.append("cover = ?"); params.append(data["cover"] or "")
        if "video" in data:
            fields.append("video = ?"); params.append(str(data["video"] or "").strip())
        if "brand_id" in data:
            fields.append("brand_id = ?"); params.append(data["brand_id"] or "")
        if "weight" in data:
            fields.append("weight = ?"); params.append(float(data["weight"] or 0))
        if "freight_template_id" in data:
            fields.append("freight_template_id = ?"); params.append(int(data["freight_template_id"] or 0))
        if fields:
            fields.append("updated_at = ?"); params.append(now)
            params.append(pid)
            conn.execute("UPDATE products SET " + ", ".join(fields) + " WHERE pid = ?", params)
        if "variants" in data:
            conn.execute("DELETE FROM product_variants WHERE product_id = ?", (row["id"],))
            for v in data["variants"]:
                conn.execute(
                    """INSERT INTO product_variants (product_id, name, spec, price, stock, low_stock_threshold, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (row["id"], v.get("name", ""), v.get("spec", ""), float(v.get("price", 0) or 0),
                     int(v.get("stock", 0) or 0), int(v.get("low_stock_threshold", 10) or 10), now),
                )
        row = conn.execute("SELECT * FROM products WHERE pid = ?", (pid,)).fetchone()
        vrows = conn.execute("SELECT * FROM product_variants WHERE product_id = ?", (row["id"],)).fetchall()
    return _row_to_product(row, [_row_to_variant(v) for v in vrows])


def delete_product(pid: str) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT id FROM products WHERE pid = ?", (pid,)).fetchone()
        if row is None:
            return False
        conn.execute("DELETE FROM product_variants WHERE product_id = ?", (row["id"],))
        conn.execute("DELETE FROM products WHERE pid = ?", (pid,))
    return True


# ----------------------------- 库存扣减（下单时由 order 服务内部调用） -----------------------------

def decrement_stock(items: list[dict]) -> list[dict]:
    """按 [{pid, variant_name, count}] 扣减库存，库存不足时整体失败并回滚。

    返回扣减后的明细；任一商品库存不足则抛出 ValueError（不提交）。
    """
    now = _iso(datetime.now())
    with get_conn() as conn:
        # 独占事务：串行化「校验 + 扣减」，避免并发请求都读到旧库存后各自扣一次
        conn.execute("BEGIN IMMEDIATE")
        try:
            normalized = []
            for it in items:
                pid = (it.get("pid") or "").strip()
                vname = (it.get("variant_name") or it.get("name") or "").strip()
                try:
                    count = int(it.get("count", 1) or 1)
                except (TypeError, ValueError):
                    count = 1
                if count < 1:
                    count = 1
                row = conn.execute("SELECT id FROM products WHERE pid = ?", (pid,)).fetchone()
                if row is None:
                    raise ValueError("商品不存在：" + pid)
                vrow = conn.execute(
                    "SELECT id, stock FROM product_variants WHERE product_id = ? AND name = ?",
                    (row["id"], vname),
                ).fetchone()
                if vrow is None:
                    # 商品未录入 SKU 时没有可扣减的规格库存：详情所选规格仅作为
                    # 订单说明文本，跳过库存扣减，不应阻断下单。
                    sku_total = conn.execute(
                        "SELECT COUNT(*) AS c FROM product_variants WHERE product_id = ?",
                        (row["id"],),
                    ).fetchone()["c"]
                    if sku_total:
                        raise ValueError("规格不存在：" + (vname or "默认"))
                    continue
                if vrow["stock"] < count:
                    raise ValueError("库存不足：" + pid + " / " + vname)
                normalized.append((row["id"], vname, count))
            # 二次遍历真正扣减，UPDATE 自带库存条件作为最后一道防线
            for product_id, vname, count in normalized:
                cur = conn.execute(
                    "UPDATE product_variants SET stock = stock - ? "
                    "WHERE product_id = ? AND name = ? AND stock >= ?",
                    (count, product_id, vname, count),
                )
                if cur.rowcount != 1:
                    raise ValueError("库存不足：" + vname)
        except Exception:
            conn.rollback()
            raise
    return items


# ----------------------------- 库存预警 / 补货 -----------------------------

def list_low_stock() -> list[dict]:
    """返回低于预警阈值（含已售罄）的 SKU 列表，供商家后台做补货提醒。

    返回项含归属商品信息、当前库存、阈值与预警级别（out=售罄 / low=低库存）。
    """
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT p.pid AS pid, p.name AS pname, p.emoji AS emoji,
                      v.name AS variant_name, v.spec AS spec, v.stock AS stock,
                      v.low_stock_threshold AS low_stock_threshold
               FROM product_variants v
               JOIN products p ON p.id = v.product_id
               WHERE v.stock <= v.low_stock_threshold
               ORDER BY (v.stock <= 0) DESC, v.stock ASC, p.id ASC"""
        ).fetchall()
    result = []
    for r in rows:
        stock = int(r["stock"] or 0)
        thr = int(r["low_stock_threshold"] or 0)
        level = "out" if stock <= 0 else "low"
        result.append({
            "pid": r["pid"],
            "product_name": r["pname"],
            "emoji": r["emoji"] or "",
            "variant_name": r["variant_name"],
            "spec": r["spec"] or "",
            "stock": stock,
            "low_stock_threshold": thr,
            "level": level,
        })
    return result


def restock_batch(items: list[dict]) -> dict:
    """批量补货：[{pid, variant_name, count}]，逐条独立处理，返回成功 / 失败明细。

    失败原因区分「商品或规格不存在」「数量非法」，便于后台提示具体 SKU。
    """
    ok_items, failed = [], []
    for it in items or []:
        pid = (it.get("pid") or "").strip()
        vname = (it.get("variant_name") or it.get("name") or "").strip()
        try:
            count = int(it.get("count", 0) or 0)
        except (TypeError, ValueError):
            count = 0
        if not pid or not vname or count <= 0:
            failed.append({"pid": pid, "variant_name": vname, "reason": "缺少商品 / 规格或数量非法"})
            continue
        variant = restock(pid, vname, count)
        if variant is None:
            failed.append({"pid": pid, "variant_name": vname, "reason": "商品或规格不存在"})
        else:
            ok_items.append({"pid": pid, "variant_name": vname, "stock": variant.get("stock", 0)})
    return {"ok": ok_items, "failed": failed, "ok_count": len(ok_items), "failed_count": len(failed)}


def get_admin_stats() -> dict:
    """管理员：商品 / 库存 / 品牌总览（后台概览、商品页、库存页共用）。"""
    with get_conn() as conn:
        products = conn.execute("SELECT COUNT(*) AS c FROM products").fetchone()["c"]
        variants = conn.execute("SELECT COUNT(*) AS c FROM product_variants").fetchone()["c"]
        stock = conn.execute("SELECT COALESCE(SUM(stock),0) AS s FROM product_variants").fetchone()["s"]
        value = conn.execute(
            "SELECT COALESCE(SUM(stock * price),0) AS v FROM product_variants"
        ).fetchone()["v"]
        out_of_stock = conn.execute(
            "SELECT COUNT(*) AS c FROM product_variants WHERE stock <= 0"
        ).fetchone()["c"]
        low = conn.execute(
            "SELECT COUNT(*) AS c FROM product_variants WHERE stock > 0 AND stock <= low_stock_threshold"
        ).fetchone()["c"]
        featured = conn.execute("SELECT COUNT(*) AS c FROM products WHERE featured = 1").fetchone()["c"]
        brands = conn.execute("SELECT COUNT(*) AS c FROM brands").fetchone()["c"]
        cats = conn.execute(
            "SELECT category, COUNT(*) AS c FROM products GROUP BY category"
        ).fetchall()
    labels = {"material": "材料优选", "tech": "技术服务"}
    return {
        "products": int(products or 0),
        "variants": int(variants or 0),
        "stock": int(stock or 0),
        "stockValue": round(float(value or 0), 2),
        "outOfStock": int(out_of_stock or 0),
        "lowStock": int(low or 0),
        "featured": int(featured or 0),
        "brands": int(brands or 0),
        "categories": [
            {"key": r["category"], "name": labels.get(r["category"], r["category"]), "count": r["c"]}
            for r in cats
        ],
    }


def get_brief(pids: list[str]) -> list[dict]:
    """按 PID 批量取商品摘要（供后台把订单 / 评价 / 库存里的 PID 还原成名称）。"""
    cleaned = []
    for p in pids or []:
        p = (p or "").strip()
        if p and p not in cleaned:
            cleaned.append(p)
    if not cleaned:
        return []
    marks = ",".join("?" * len(cleaned))
    with get_conn() as conn:
        rows = conn.execute(
            f"""SELECT pid, name, emoji, category, price, cover, featured FROM products
                WHERE pid IN ({marks})""",
            cleaned,
        ).fetchall()
        result = []
        for r in rows:
            try:
                price = round(float(r["price"]), 2)
            except (TypeError, ValueError):
                price = 0.0
            stock = conn.execute(
                "SELECT COALESCE(SUM(stock),0) AS s FROM product_variants "
                "WHERE product_id = (SELECT id FROM products WHERE pid = ?)", (r["pid"],)
            ).fetchone()["s"]
            result.append({
                "pid": r["pid"], "name": r["name"], "emoji": r["emoji"] or "",
                "category": r["category"], "price": price, "cover": r["cover"] or "",
                "featured": bool(r["featured"]), "stock": int(stock or 0),
            })
    return result


def restock(pid: str, variant_name: str, count: int) -> dict | None:
    """为某 SKU 补货（增加库存），返回更新后的变体；参数非法或记录不存在返回 None。"""
    pid = (pid or "").strip()
    vname = (variant_name or "").strip()
    try:
        count = int(count)
    except (TypeError, ValueError):
        return None
    if count <= 0:
        return None
    with get_conn() as conn:
        row = conn.execute("SELECT id FROM products WHERE pid = ?", (pid,)).fetchone()
        if row is None:
            return None
        vrow = conn.execute(
            "SELECT id, stock FROM product_variants WHERE product_id = ? AND name = ?",
            (row["id"], vname),
        ).fetchone()
        if vrow is None:
            return None
        conn.execute(
            "UPDATE product_variants SET stock = stock + ? WHERE id = ?",
            (count, vrow["id"]),
        )
        new_row = conn.execute(
            "SELECT * FROM product_variants WHERE id = ?", (vrow["id"],)
        ).fetchone()
    return _row_to_variant(new_row)


if __name__ == "__main__":
    init_db()
