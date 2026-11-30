"""运费体系数据的 SQLite 存储层。

数据库文件：server/freight/freight.db

表结构：
- freight_templates  运费模板（计价方式、首件/首重、续件/续重、包邮门槛、封顶运费）
- freight_rules      模板下的地区规则（省 / 市 维度覆盖计价，偏远地区附加费）

计价逻辑（见 calc_freight）：
    1) 按 freight_template_id 把订单商品分组，逐组独立计算；
    2) 每组匹配最具体的地区规则（市 > 省 > 全国 > 模板默认值）；
    3) 首费 + ceil((计费量 - 首量) / 续量) × 续费，叠加偏远附加费；
    4) 商品金额达到包邮门槛则本组基础运费归零（偏远附加费仍保留）；
    5) 命中模板封顶运费时取封顶值。

单独运行可初始化空表并写入默认模板：
    python db.py
"""
from __future__ import annotations

import math
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "freight.db")

_SHARED_USERS_DB = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "contact", "chat.db"))

# 计价方式：piece 按件 / weight 按重量(kg)
CHARGE_MODES = ("piece", "weight")

# 常见偏远地区（用于初始化示例规则，附加费不参与包邮减免）
REMOTE_PROVINCES = ("新疆", "西藏", "内蒙古", "青海", "宁夏", "甘肃", "海南")

# 省级行政区（用于从下单地址文本中回推省 / 市，前端未显式传参时的兜底）
PROVINCES = (
    "北京", "天津", "上海", "重庆", "河北", "山西", "辽宁", "吉林", "黑龙江",
    "江苏", "浙江", "安徽", "福建", "江西", "山东", "河南", "湖北", "湖南",
    "广东", "海南", "四川", "贵州", "云南", "陕西", "甘肃", "青海", "台湾",
    "内蒙古", "广西", "西藏", "宁夏", "新疆", "香港", "澳门",
)


def guess_region(address: str) -> tuple[str, str]:
    """从「姓名 手机号 省 市 区 详细地址」这类单行地址里回推 (省, 市)。

    仅用于前端未显式上传省 / 市时的兜底；识别不出返回 ("", "")。
    """
    text = (address or "").strip()
    if not text:
        return "", ""
    province = ""
    for p in PROVINCES:
        if p in text:
            province = p
            break
    city = ""
    if province:
        idx = text.find(province) + len(province)
        rest = text[idx:].strip()
        # 直辖市：省名后紧跟「市辖区 / 区」
        if province in ("北京", "天津", "上海", "重庆"):
            city = province
        else:
            for token in rest.split():
                token = token.strip()
                if not token:
                    continue
                if token.endswith("市") and len(token) > 1:
                    city = token[:-1]
                    break
                if token.endswith("区") and len(token) > 1:
                    city = province
                    break
    return province, city

SCHEMA = """
CREATE TABLE IF NOT EXISTS freight_templates (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL DEFAULT '',
    charge_mode     TEXT NOT NULL DEFAULT 'piece',   -- piece 按件 / weight 按重量
    first_qty       REAL NOT NULL DEFAULT 1,         -- 首件（首重 kg）
    first_fee       REAL NOT NULL DEFAULT 0,         -- 首件运费
    add_qty         REAL NOT NULL DEFAULT 1,         -- 续件（续重 kg）
    add_fee         REAL NOT NULL DEFAULT 0,         -- 续件运费
    free_threshold  REAL NOT NULL DEFAULT 0,         -- 满额包邮门槛（0 = 不自动包邮）
    max_fee         REAL NOT NULL DEFAULT 0,         -- 单笔封顶运费（0 = 不封顶）
    is_default      INTEGER NOT NULL DEFAULT 0,
    enabled         INTEGER NOT NULL DEFAULT 1,
    note            TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ft_default ON freight_templates(is_default);
CREATE INDEX IF NOT EXISTS idx_ft_enabled ON freight_templates(enabled);

CREATE TABLE IF NOT EXISTS freight_rules (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    template_id     INTEGER NOT NULL,
    province        TEXT NOT NULL DEFAULT '',        -- 空 = 全国兜底
    city            TEXT NOT NULL DEFAULT '',        -- 空 = 全省通用
    first_qty       REAL NOT NULL DEFAULT 0,         -- 0 = 沿用模板
    first_fee       REAL NOT NULL DEFAULT 0,
    add_qty         REAL NOT NULL DEFAULT 0,         -- 0 = 沿用模板
    add_fee         REAL NOT NULL DEFAULT 0,
    free_threshold  REAL NOT NULL DEFAULT -1,        -- -1 = 沿用模板；0 = 该地区不包邮
    surcharge       REAL NOT NULL DEFAULT 0,         -- 偏远地区附加费（不参与包邮减免）
    enabled         INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fr_template ON freight_rules(template_id);
CREATE INDEX IF NOT EXISTS idx_fr_province ON freight_rules(province);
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


# ----------------------------- 默认模板 -----------------------------

def seed() -> None:
    """首次运行写入一套可直接使用的默认运费模板（幂等：已有模板则跳过）。"""
    with get_conn() as conn:
        n = conn.execute("SELECT COUNT(*) AS c FROM freight_templates").fetchone()["c"]
        if n:
            return
        now = _iso(datetime.now())
        cur = conn.execute(
            """INSERT INTO freight_templates
               (name, charge_mode, first_qty, first_fee, add_qty, add_fee, free_threshold, max_fee,
                is_default, enabled, note, created_at, updated_at)
               VALUES (?, 'piece', 1, 12, 1, 5, 199, 0, 1, 1, ?, ?, ?)""",
            ("标准快递", "全国首件 12 元，续件 5 元，满 199 包邮", now, now),
        )
        tid = cur.lastrowid
        conn.execute(
            """INSERT INTO freight_templates
               (name, charge_mode, first_qty, first_fee, add_qty, add_fee, free_threshold, max_fee,
                is_default, enabled, note, created_at, updated_at)
               VALUES (?, 'weight', 1, 10, 0.5, 4, 299, 60, 0, 1, ?, ?, ?)""",
            ("大件重物物流（按重量）", "首重 10 元/kg，续重 4 元/0.5kg，满 299 包邮，单笔封顶 60 元", now, now),
        )
        for p in REMOTE_PROVINCES:
            conn.execute(
                """INSERT INTO freight_rules
                   (template_id, province, city, first_qty, first_fee, add_qty, add_fee,
                    free_threshold, surcharge, enabled, created_at, updated_at)
                   VALUES (?, ?, '', 1, 20, 1, 8, 0, 15, 1, ?, ?)""",
                (tid, p, now, now),
            )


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

def _row_to_template(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "charge_mode": row["charge_mode"] or "piece",
        "first_qty": float(row["first_qty"] or 0),
        "first_fee": round(float(row["first_fee"] or 0), 2),
        "add_qty": float(row["add_qty"] or 0),
        "add_fee": round(float(row["add_fee"] or 0), 2),
        "free_threshold": round(float(row["free_threshold"] or 0), 2),
        "max_fee": round(float(row["max_fee"] or 0), 2),
        "is_default": bool(row["is_default"]),
        "enabled": bool(row["enabled"]),
        "note": row["note"] or "",
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _row_to_rule(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "template_id": row["template_id"],
        "province": row["province"] or "",
        "city": row["city"] or "",
        "first_qty": float(row["first_qty"] or 0),
        "first_fee": round(float(row["first_fee"] or 0), 2),
        "add_qty": float(row["add_qty"] or 0),
        "add_fee": round(float(row["add_fee"] or 0), 2),
        "free_threshold": round(float(row["free_threshold"] if row["free_threshold"] is not None else -1), 2),
        "surcharge": round(float(row["surcharge"] or 0), 2),
        "enabled": bool(row["enabled"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


# ----------------------------- 模板 CRUD -----------------------------

def list_templates(only_enabled: bool = False) -> list[dict]:
    sql = "SELECT * FROM freight_templates"
    if only_enabled:
        sql += " WHERE enabled = 1"
    sql += " ORDER BY is_default DESC, id ASC"
    with get_conn() as conn:
        return [_row_to_template(r) for r in conn.execute(sql).fetchall()]


def get_template(tid: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM freight_templates WHERE id = ?", (tid,)).fetchone()
    return _row_to_template(row) if row else None


def get_default_template() -> dict | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM freight_templates WHERE enabled = 1 ORDER BY is_default DESC, id ASC LIMIT 1"
        ).fetchone()
    return _row_to_template(row) if row else None


def create_template(data: dict) -> dict:
    now = _iso(datetime.now())
    name = (data.get("name") or "").strip()
    if not name:
        raise ValueError("模板名称不能为空")
    mode = (data.get("charge_mode") or "piece").strip()
    if mode not in CHARGE_MODES:
        mode = "piece"
    is_default = 1 if data.get("is_default") else 0
    with get_conn() as conn:
        if is_default:
            conn.execute("UPDATE freight_templates SET is_default = 0")
        cur = conn.execute(
            """INSERT INTO freight_templates
               (name, charge_mode, first_qty, first_fee, add_qty, add_fee, free_threshold, max_fee,
                is_default, enabled, note, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (name, mode,
             float(data.get("first_qty", 1) or 1), float(data.get("first_fee", 0) or 0),
             float(data.get("add_qty", 1) or 1), float(data.get("add_fee", 0) or 0),
             float(data.get("free_threshold", 0) or 0), float(data.get("max_fee", 0) or 0),
             is_default, 0 if data.get("enabled") is False else 1,
             (data.get("note") or "").strip(), now, now),
        )
        row = conn.execute("SELECT * FROM freight_templates WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_template(row)


def update_template(tid: int, data: dict) -> dict | None:
    now = _iso(datetime.now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM freight_templates WHERE id = ?", (tid,)).fetchone()
        if row is None:
            return None
        fields, params = [], []
        for key in ("name", "charge_mode", "first_qty", "first_fee", "add_qty", "add_fee",
                    "free_threshold", "max_fee", "note"):
            if key in data:
                fields.append(f"{key} = ?")
                params.append(data[key])
        if "is_default" in data:
            if data["is_default"]:
                conn.execute("UPDATE freight_templates SET is_default = 0")
            fields.append("is_default = ?")
            params.append(1 if data["is_default"] else 0)
        if "enabled" in data:
            fields.append("enabled = ?")
            params.append(1 if data["enabled"] else 0)
        if not fields:
            return _row_to_template(row)
        fields.append("updated_at = ?")
        params.append(now)
        params.append(tid)
        conn.execute("UPDATE freight_templates SET " + ", ".join(fields) + " WHERE id = ?", params)
        row = conn.execute("SELECT * FROM freight_templates WHERE id = ?", (tid,)).fetchone()
    return _row_to_template(row)


def delete_template(tid: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM freight_templates WHERE id = ?", (tid,))
        conn.execute("DELETE FROM freight_rules WHERE template_id = ?", (tid,))
        return cur.rowcount > 0


# ----------------------------- 地区规则 CRUD -----------------------------

def list_rules(template_id: int | None = None) -> list[dict]:
    sql = "SELECT * FROM freight_rules"
    params: list = []
    if template_id:
        sql += " WHERE template_id = ?"
        params.append(template_id)
    sql += " ORDER BY template_id ASC, province ASC, city ASC, id ASC"
    with get_conn() as conn:
        return [_row_to_rule(r) for r in conn.execute(sql, params).fetchall()]


def get_rule(rid: int) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM freight_rules WHERE id = ?", (rid,)).fetchone()
    return _row_to_rule(row) if row else None


def create_rule(data: dict) -> dict:
    now = _iso(datetime.now())
    try:
        tid = int(data.get("template_id") or 0)
    except (TypeError, ValueError):
        tid = 0
    if not tid:
        raise ValueError("缺少运费模板")
    with get_conn() as conn:
        if conn.execute("SELECT id FROM freight_templates WHERE id = ?", (tid,)).fetchone() is None:
            raise ValueError("运费模板不存在")
        cur = conn.execute(
            """INSERT INTO freight_rules
               (template_id, province, city, first_qty, first_fee, add_qty, add_fee,
                free_threshold, surcharge, enabled, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (tid, (data.get("province") or "").strip(), (data.get("city") or "").strip(),
             float(data.get("first_qty", 0) or 0), float(data.get("first_fee", 0) or 0),
             float(data.get("add_qty", 0) or 0), float(data.get("add_fee", 0) or 0),
             float(data.get("free_threshold", -1) if data.get("free_threshold") is not None else -1),
             float(data.get("surcharge", 0) or 0),
             0 if data.get("enabled") is False else 1, now, now),
        )
        row = conn.execute("SELECT * FROM freight_rules WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_rule(row)


def update_rule(rid: int, data: dict) -> dict | None:
    now = _iso(datetime.now())
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM freight_rules WHERE id = ?", (rid,)).fetchone()
        if row is None:
            return None
        fields, params = [], []
        for key in ("province", "city", "first_qty", "first_fee", "add_qty", "add_fee",
                    "free_threshold", "surcharge"):
            if key in data and data[key] is not None:
                fields.append(f"{key} = ?")
                params.append(data[key])
        if "enabled" in data and data["enabled"] is not None:
            fields.append("enabled = ?")
            params.append(1 if data["enabled"] else 0)
        if not fields:
            return _row_to_rule(row)
        fields.append("updated_at = ?")
        params.append(now)
        params.append(rid)
        conn.execute("UPDATE freight_rules SET " + ", ".join(fields) + " WHERE id = ?", params)
        row = conn.execute("SELECT * FROM freight_rules WHERE id = ?", (rid,)).fetchone()
    return _row_to_rule(row)


def delete_rule(rid: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM freight_rules WHERE id = ?", (rid,))
        return cur.rowcount > 0


# ----------------------------- 运费计算 -----------------------------

def _norm(text: str) -> str:
    """地区名归一：去掉「省/市/自治区/特别行政区/地区」等后缀，便于模糊匹配。"""
    s = (text or "").strip()
    for suffix in ("特别行政区", "维吾尔自治区", "壮族自治区", "回族自治区", "自治区", "省", "市", "区", "县"):
        if len(s) > len(suffix) and s.endswith(suffix):
            s = s[: -len(suffix)]
            break
    return s


def _match_rule(rules: list[dict], province: str, city: str) -> dict | None:
    """按「市 > 省 > 全国」的顺序匹配最具体的启用规则。"""
    p, c = _norm(province), _norm(city)
    best = None
    for r in rules:
        if not r["enabled"]:
            continue
        rp, rc = _norm(r["province"]), _norm(r["city"])
        if not rp:                       # 全国兜底
            score = 1
        elif rp == p and rc and rc == c:
            score = 3
        elif rp == p and not rc:
            score = 2
        else:
            continue
        if best is None or score > best[0]:
            best = (score, r)
    return best[1] if best else None


def _calc_group(template: dict, rule: dict | None, qty: float, amount: float) -> dict:
    """计算单个运费模板分组的运费明细。"""
    first_qty = template["first_qty"]
    first_fee = template["first_fee"]
    add_qty = template["add_qty"]
    add_fee = template["add_fee"]
    threshold = template["free_threshold"]
    surcharge = 0.0
    if rule:
        if rule["first_qty"] > 0:
            first_qty = rule["first_qty"]
        if rule["first_fee"] > 0:
            first_fee = rule["first_fee"]
        if rule["add_qty"] > 0:
            add_qty = rule["add_qty"]
        if rule["add_fee"] > 0:
            add_fee = rule["add_fee"]
        if rule["free_threshold"] >= 0:
            threshold = rule["free_threshold"]
        surcharge = rule["surcharge"]

    qty = max(0.0, float(qty or 0))
    base = float(first_fee)
    if qty > first_qty and add_qty > 0:
        base += math.ceil((qty - first_qty) / add_qty) * float(add_fee)

    free_shipping = False
    if threshold > 0 and amount >= threshold:
        base = 0.0
        free_shipping = True

    total = base + surcharge
    capped = False
    if template["max_fee"] > 0 and total > template["max_fee"]:
        total = template["max_fee"]
        capped = True

    return {
        "template_id": template["id"],
        "template_name": template["name"],
        "charge_mode": template["charge_mode"],
        "qty": round(qty, 3),
        "base": round(base, 2),
        "surcharge": round(surcharge, 2),
        "freight": round(total, 2),
        "free_shipping": free_shipping,
        "threshold": round(threshold, 2),
        "capped": capped,
        "rule_id": rule["id"] if rule else 0,
    }


def calc_freight(items: list[dict], province: str = "", city: str = "",
                 amount: float | None = None) -> dict:
    """计算整单运费。

    items: [{ pid?, count?, price?, weight?, freight_template_id? }]
    province / city: 收货地址省 / 市（可为空，命中全国兜底规则）
    amount: 商品金额；不传则按 items 的 price*count 汇总

    返回：{ freight, base, surcharge, free_shipping, threshold, gap, template_name,
            charge_mode, qty, groups[] }
    """
    items = items or []
    if amount is None:
        amount = 0.0
        for it in items:
            try:
                amount += float(it.get("price", 0) or 0) * int(it.get("count", 1) or 1)
            except (TypeError, ValueError):
                continue
    try:
        amount = round(float(amount or 0), 2)
    except (TypeError, ValueError):
        amount = 0.0

    default_tpl = get_default_template()
    if default_tpl is None:
        return {
            "freight": 0.0, "base": 0.0, "surcharge": 0.0, "free_shipping": True,
            "threshold": 0.0, "gap": 0.0, "template_name": "免运费", "charge_mode": "piece",
            "qty": 0.0, "groups": [], "note": "未配置运费模板，默认免运费",
        }

    # 1) 按模板分组
    groups: dict[int, dict] = {}
    for it in items or [{}]:
        try:
            tid = int(it.get("freight_template_id") or 0)
        except (TypeError, ValueError):
            tid = 0
        tpl = get_template(tid) if tid else None
        if tpl is None or not tpl["enabled"]:
            tpl = default_tpl
        try:
            count = int(it.get("count", 1) or 1)
        except (TypeError, ValueError):
            count = 1
        count = max(1, count)
        try:
            weight = float(it.get("weight", 0) or 0)
        except (TypeError, ValueError):
            weight = 0.0
        try:
            price = float(it.get("price", 0) or 0)
        except (TypeError, ValueError):
            price = 0.0
        g = groups.setdefault(tpl["id"], {"template": tpl, "count": 0, "weight": 0.0, "amount": 0.0})
        g["count"] += count
        g["weight"] += weight * count
        g["amount"] += price * count

    if not groups:
        groups[default_tpl["id"]] = {"template": default_tpl, "count": 1, "weight": 0.0, "amount": amount}

    rules = list_rules()
    total_freight = 0.0
    total_base = 0.0
    total_surcharge = 0.0
    group_list = []
    for tid, g in groups.items():
        tpl = g["template"]
        qty = g["weight"] if tpl["charge_mode"] == "weight" else g["count"]
        if tpl["charge_mode"] == "weight" and qty <= 0:
            qty = g["count"] * 1.0     # 未维护重量时退化为按件（每件按 1kg 计）
        rule = _match_rule([r for r in rules if r["template_id"] == tid], province, city)
        detail = _calc_group(tpl, rule, qty, g["amount"] if g["amount"] else amount)
        detail["amount"] = round(g["amount"], 2)
        group_list.append(detail)
        total_freight += detail["freight"]
        total_base += detail["base"]
        total_surcharge += detail["surcharge"]

    threshold = max([g["threshold"] for g in group_list] or [0])
    gap = round(max(0.0, threshold - amount), 2) if threshold > 0 else 0.0
    free_shipping = all(g["free_shipping"] for g in group_list) and total_surcharge <= 0

    return {
        "freight": round(total_freight, 2),
        "base": round(total_base, 2),
        "surcharge": round(total_surcharge, 2),
        "free_shipping": free_shipping,
        "threshold": round(threshold, 2),
        "gap": gap,
        "template_name": " / ".join(dict.fromkeys(g["template_name"] for g in group_list)),
        "charge_mode": group_list[0]["charge_mode"],
        "qty": round(sum(g["qty"] for g in group_list), 3),
        "amount": amount,
        "region": (" ".join([x for x in (_norm(province), _norm(city)) if x])) or "全国",
        "groups": group_list,
    }


if __name__ == "__main__":
    init_db()
    print(f"数据库已初始化：{DB_PATH}")
