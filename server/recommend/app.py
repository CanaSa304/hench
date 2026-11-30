"""推荐引擎服务：行为埋点、热门榜单、猜你喜欢、相关推荐。

数据落在 server/recommend/recommend.db（行为事件 + 商品元数据缓存）。

运行：
    python app.py                # 默认 http://127.0.0.1:5017
    python app.py --port 6017

接口：
    GET    /api/health                           健康检查
    POST   /api/recommend/events                 行为埋点 { pid, type: view|click|cart|fav|buy }
    GET    /api/recommend/hot?limit=             热门榜单（全场行为加权 + 时间衰减）
    GET    /api/recommend/for-you?limit=         猜你喜欢（登录：Item-Based CF + 品类偏好；未登录回落热门）
    GET    /api/recommend/related?pid=&limit=    相关推荐 / 看了又看（共现相似度 + 同品类兜底）
    GET    /api/recommend/feed?limit=            推荐页混合流（个性化 + 热门 + 新品）
    POST   /api/recommend/products/sync          同步商品元数据（商品服务 -> 推荐库）
    POST   /api/recommend/products/changed       内部接口：商品服务通知目录变更，立即失效已删商品
    GET    /api/recommend/products/version?since= 目录版本 + 自 since 起被删除的 pid（小程序实时感知）

推荐结果统一返回：{ list: [{ pid, name, emoji, tag, category, price, score, reason }], total }
商品信息缺失时以 featured 商品兜底，保证接口始终有内容可展示。

删除商品实时生效：商品服务删除成功后会调用 products/changed，本服务立即清掉该
商品缓存并递增目录版本；小程序轮询版本接口发现变化后立即重拉推荐流并隐藏已删商品。
即使通知丢失，全量对齐（SYNC_TTL 兜底）也会清理陈旧缓存并递增版本。
"""
from __future__ import annotations

import argparse
import hmac
import json
import os
import secrets
import threading
import time
import urllib.parse
import urllib.request

from flask import Flask, jsonify, request

import db

db.init_db()

_CFG_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
with open(os.path.join(_CFG_ROOT, "miniapp", "config.json"), encoding="utf-8") as _cfg_f:
    CFG = json.load(_cfg_f)

PRODUCT_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["product"])
MANAGER_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["manager"])

# 服务间内部调用密钥：与 product / order 服务共享 server/.internal_key，
# 环境变量 INTERNAL_KEY 优先；商品服务用它通知本服务目录变更。
_INTERNAL_KEY_PATH = os.path.normpath(os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".internal_key"))

app = Flask(__name__)
try:
    app.json.ensure_ascii = False
except AttributeError:
    app.config["JSON_AS_ASCII"] = False


def ok(data=None, **extra):
    payload = {"code": 0, "message": "ok"}
    if data is not None:
        payload["data"] = data
    payload.update(extra)
    return jsonify(payload)


def fail(message: str, code: int = 1, status: int = 400):
    return jsonify({"code": code, "message": message}), status


def _internal_key() -> str:
    """读取（必要时创建）服务间共享密钥，与 product 服务的实现保持一致。"""
    key = os.environ.get("INTERNAL_KEY", "").strip()
    if key:
        return key
    for _ in range(20):
        try:
            with open(_INTERNAL_KEY_PATH, "r", encoding="utf-8") as f:
                key = f.read().strip()
            if key:
                return key
        except FileNotFoundError:
            pass
        try:
            fd = os.open(_INTERNAL_KEY_PATH, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            try:
                os.write(fd, secrets.token_hex(32).encode("utf-8"))
            finally:
                os.close(fd)
        except FileExistsError:
            pass
        except OSError:
            break
        time.sleep(0.05)
    return secrets.token_hex(32)


def _internal_ok() -> bool:
    got = request.headers.get("X-Internal-Key", "").strip()
    return bool(got) and hmac.compare_digest(got, _internal_key())


@app.after_request
def add_cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
    return resp


@app.route("/api/health")
def health():
    return ok({"db": db.DB_PATH, "service": "recommend", "products": len(db.get_meta())})


def _token() -> str:
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:].strip()
    return request.args.get("token", "").strip()


def _current_user() -> dict | None:
    return db.get_user_by_token(_token())


def _is_admin(user) -> bool:
    """校验当前用户是否管理员（读 manager 服务的名单）。"""
    uuid = (user or {}).get("uuid") or ""
    if not uuid:
        return False
    url = f"http://{MANAGER_BASE}/api/admins/check?uuid=" + urllib.parse.quote(uuid)
    try:
        with urllib.request.urlopen(urllib.request.Request(url), timeout=5) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return False
    data = (body or {}).get("data") or {}
    return bool((body or {}).get("code") == 0 and data.get("isAdmin"))


def _int(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


# ----------------------------- 商品元数据同步 -----------------------------

SYNC_TTL = 60  # 秒：内部通知丢失时的兜底全量对齐间隔
_SYNC_PAGE_LIMIT = 200
_sync_lock = threading.Lock()
_force_sync = threading.Event()


def _fetch_products() -> list[dict] | None:
    """分页拉取商品服务的完整目录；失败返回 None（区别于「目录为空」的 []）。

    必须拉全量：只取第一页时，第二页往后的商品会被全量对齐误判为「已删除」。
    """
    products: list[dict] = []
    page = 1
    while page <= 50:  # 最多 10000 条，防御异常分页
        url = f"http://{PRODUCT_BASE}/api/products?limit={_SYNC_PAGE_LIMIT}&page={page}"
        try:
            with urllib.request.urlopen(urllib.request.Request(url), timeout=5) as resp:
                body = json.loads(resp.read().decode("utf-8"))
        except Exception:
            return None
        if not isinstance(body, dict) or body.get("code") != 0:
            return None
        data = body.get("data") or {}
        items = data if isinstance(data, list) else (data.get("list") or [])
        if not isinstance(items, list):
            return None
        products.extend(items)
        if isinstance(data, list) or len(items) < _SYNC_PAGE_LIMIT:
            break
        try:
            if int(data.get("total")) <= len(products):
                break
        except (TypeError, ValueError):
            break
        page += 1
    return products


def sync_products(force: bool = False) -> dict | None:
    """按需把商品元数据缓存与商品服务的真实目录全量对齐。

    触发条件：商品服务通知了目录变更（_force_sync）、显式 force，
    或距上次对齐超过 SYNC_TTL 秒（通知丢失 / 服务重启时的兜底）。
    商品服务不可用时不改动缓存，避免把正常商品误清掉。
    """
    force = force or _force_sync.is_set()
    if not force and db.catalog_synced_recently(SYNC_TTL):
        return None
    with _sync_lock:
        force = force or _force_sync.is_set()
        if not force and db.catalog_synced_recently(SYNC_TTL):
            return None
        products = _fetch_products()
        if products is None:
            return None  # 保留 _force_sync，下次推荐请求继续重试
        result = db.replace_products(products)
        _force_sync.clear()
        return result


@app.route("/api/recommend/products/sync", methods=["POST", "OPTIONS"])
def sync():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    if not _is_admin(user):
        return fail("无权限操作", code=403, status=403)
    result = sync_products(force=True)
    if result is None:
        return fail("商品服务不可用，同步未完成", status=502)
    return ok({
        "synced": result["upserted"],
        "removed": result["removed"],
        "version": result["version"],
    }, message="商品元数据已同步")


@app.route("/api/recommend/products/changed", methods=["POST", "OPTIONS"])
def products_changed():
    """内部接口：商品服务在商品新增 / 修改 / 删除后主动通知。

    删除时立刻清除该商品缓存、记录删除事件并递增目录版本；
    新增 / 修改时递增版本，并标记下次推荐请求强制全量对齐。
    这里不反向调用商品服务，避免删除请求尚未返回时形成回环。
    """
    if request.method == "OPTIONS":
        return ("", 204)
    if not _internal_ok():
        return fail("该接口仅供内部服务调用", code=403, status=403)
    body = request.get_json(silent=True) or {}
    pid = (body.get("pid") or "").strip()[:64]
    action = (body.get("action") or "").strip().lower()
    if action not in ("created", "updated", "deleted"):
        return fail("不支持的变更类型", status=400)
    if action == "deleted":
        if not pid:
            return fail("缺少商品编号", status=400)
        version = db.mark_product_deleted(pid)
        removed = [pid]
    else:
        version = db.bump_catalog_version()
        removed = []
    _force_sync.set()
    return ok({"pid": pid, "action": action, "version": version, "removed": removed},
              message="目录变更已生效")


@app.route("/api/recommend/products/version", methods=["GET", "OPTIONS"])
def products_version():
    """小程序轻量轮询：目录版本 + 自 since 版本以来被删除的 pid。

    版本变化即代表商品目录有增删改；deleted 让小程序无需等待推荐接口返回，
    就能立刻把已删除商品从当前页面隐藏。
    """
    if request.method == "OPTIONS":
        return ("", 204)
    since = _int(request.args.get("since", 0), 0)
    resp = ok({
        "version": db.catalog_version(),
        "deleted": db.deleted_since(since),
        "serverTime": int(time.time()),
    })
    resp.headers["Cache-Control"] = "no-store, max-age=0"
    return resp


# ----------------------------- 埋点 -----------------------------

@app.route("/api/recommend/events", methods=["POST", "OPTIONS"])
def add_event():
    if request.method == "OPTIONS":
        return ("", 204)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    username = user["username"]
    body = request.get_json(silent=True) or {}
    pid = (body.get("pid") or "").strip()[:64]
    if not pid:
        return fail("缺少商品编号", status=400)
    etype = (body.get("type") or "view").strip().lower()
    if etype not in ("view", "click", "cart", "fav", "buy"):
        return fail("不支持的行为类型", status=400)
    event = db.add_event(username, pid, etype)
    return ok(event, message="已记录")


# ----------------------------- 推荐结果组装 -----------------------------

def _build(meta: dict, pid: str, score: float, reason: str) -> dict | None:
    item = meta.get(pid)
    if not item:
        return None
    return {
        "pid": item["pid"],
        "name": item["name"],
        "emoji": item["emoji"] or "📦",
        "tag": item["tag"],
        "category": item["category"],
        "price": item["price"],
        "featured": item["featured"],
        "score": round(float(score), 4),
        "reason": reason,
    }


def _pack(scores: dict[str, float], reasons: dict[str, str], limit: int,
          exclude: set | None = None, fill_hot: bool = True) -> dict:
    """按分数排序组装推荐结果；不足 limit 时用热门 / 精选商品兜底。"""
    sync_products()
    meta = db.get_meta()
    exclude = exclude or set()
    ranked = sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))
    result = []
    seen = set()
    for pid, score in ranked:
        if pid in exclude or pid in seen:
            continue
        item = _build(meta, pid, score, reasons.get(pid, "为你推荐"))
        if not item:
            continue
        result.append(item)
        seen.add(pid)
        if len(result) >= limit:
            break

    if fill_hot and len(result) < limit:
        hot = db.hot_scores()
        fallback = []
        for pid, score in sorted(hot.items(), key=lambda kv: (-kv[1], kv[0])):
            if pid in exclude or pid in seen:
                continue
            fallback.append((pid, score))
        # 热门不足时，用精选商品补位（保证新站也有内容）
        for item in sorted(meta.values(), key=lambda m: (not m["featured"], m["pid"])):
            if item["pid"] in exclude or item["pid"] in seen:
                continue
            fallback.append((item["pid"], 0.0))
        for pid, score in fallback:
            item = _build(meta, pid, score, "热门商品" if score else "精选好物")
            if not item:
                continue
            result.append(item)
            seen.add(pid)
            if len(result) >= limit:
                break
    return {"list": result[:limit], "total": len(result[:limit])}


def _hot(limit: int, exclude: set | None = None) -> dict:
    sync_products()
    scores = db.hot_scores()
    meta = db.get_meta()
    # 新站无行为时，用精选商品构造初始热门
    if not scores:
        scores = {pid: (10.0 if m["featured"] else 1.0) for pid, m in meta.items()}
    return _pack(scores, {pid: "大家都在看" for pid in scores}, limit, exclude=exclude)


# ----------------------------- 接口 -----------------------------

@app.route("/api/recommend/hot", methods=["GET", "OPTIONS"])
def hot():
    if request.method == "OPTIONS":
        return ("", 204)
    return ok(_hot(min(max(1, _int(request.args.get("limit", 10), 10)), 50)))


@app.route("/api/recommend/for-you", methods=["GET", "OPTIONS"])
def for_you():
    if request.method == "OPTIONS":
        return ("", 204)
    limit = min(max(1, _int(request.args.get("limit", 10), 10)), 50)
    user = _current_user()
    if not user:
        return ok(_hot(limit))
    username = user["username"]
    profile = db.user_profile(username)
    if not profile:
        return ok(_hot(limit))

    bought = db.user_bought(username)
    pair, item_counter = db.cooccurrence()
    sync_products()
    meta = db.get_meta()

    # 品类偏好：用户交互过的商品所属品类加权
    category_pref: dict[str, float] = {}
    for pid, w in profile.items():
        cat = (meta.get(pid) or {}).get("category") or ""
        if cat:
            category_pref[cat] = category_pref.get(cat, 0.0) + w

    scores: dict[str, float] = {}
    reasons: dict[str, str] = {}
    for seed_pid, seed_w in profile.items():
        for cand in meta:
            if cand == seed_pid:
                continue
            sim = db.similarity(seed_pid, cand, pair, item_counter)
            if sim <= 0:
                continue
            scores[cand] = scores.get(cand, 0.0) + sim * seed_w
            if not reasons.get(cand):
                seed_name = (meta.get(seed_pid) or {}).get("name") or "你看过的商品"
                reasons[cand] = "看过「" + seed_name[:12] + "」的人也在看"
    # 品类偏好加成
    for cand, m in meta.items():
        cat = m.get("category") or ""
        if cat and category_pref.get(cat):
            bonus = min(2.0, category_pref[cat] * 0.15)
            scores[cand] = scores.get(cand, 0.0) + bonus
            if cand not in reasons:
                reasons[cand] = "与你关注的品类相关"

    if not scores:
        return ok(_hot(limit, exclude=bought))
    return ok(_pack(scores, reasons, limit, exclude=bought))


@app.route("/api/recommend/related", methods=["GET", "OPTIONS"])
def related():
    if request.method == "OPTIONS":
        return ("", 204)
    pid = (request.args.get("pid") or "").strip()
    limit = min(max(1, _int(request.args.get("limit", 6), 6)), 20)
    if not pid:
        return fail("缺少商品编号", status=400)
    sync_products()
    meta = db.get_meta()
    pair, item_counter = db.cooccurrence()
    scores: dict[str, float] = {}
    reasons: dict[str, str] = {}
    for cand in meta:
        if cand == pid:
            continue
        sim = db.similarity(pid, cand, pair, item_counter)
        if sim > 0:
            scores[cand] = sim * 10
            reasons[cand] = "买了又买"
    # 同品类兜底
    base = meta.get(pid) or {}
    cat = base.get("category") or ""
    if cat:
        for cand, m in meta.items():
            if cand == pid or m.get("category") != cat:
                continue
            if cand in scores:
                continue
            scores[cand] = 2.0 + (1.0 if m.get("featured") else 0.0)
            reasons[cand] = "同类商品"
    return ok(_pack(scores, reasons, limit, exclude={pid}))


@app.route("/api/recommend/feed", methods=["GET", "OPTIONS"])
def feed():
    """推荐页混合流：个性化 + 热门 + 新品（按上架时间）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    limit = min(max(1, _int(request.args.get("limit", 12), 12)), 50)
    user = _current_user()
    sync_products()
    meta = db.get_meta()
    result = []

    if user:
        for_you = _pack(*_personal_scores(user["username"], meta), limit,
                        exclude=db.user_bought(user["username"]), fill_hot=False)
        for it in for_you["list"]:
            it["section"] = "为你推荐"
            result.append(it)

    hot_res = _hot(6, exclude={it["pid"] for it in result})
    for it in hot_res["list"]:
        it["section"] = "热门榜单"
        result.append(it)

    # 新品上架：按商品创建时间倒序
    seen = {it["pid"] for it in result}
    news = sorted([m for m in meta.values() if m["pid"] not in seen],
                  key=lambda m: (m.get("created_at") or ""), reverse=True)[:6]
    for m in news:
        result.append({
            "pid": m["pid"], "name": m["name"], "emoji": m["emoji"] or "📦",
            "tag": m["tag"], "category": m["category"], "price": m["price"],
            "featured": m["featured"], "score": 0.0, "reason": "新品上架", "section": "新品上架",
        })
    return ok({"list": result[:limit], "total": len(result[:limit])})


def _personal_scores(username: str, meta: dict) -> tuple[dict, dict]:
    """为 feed 复用：返回 (scores, reasons)。"""
    profile = db.user_profile(username)
    pair, item_counter = db.cooccurrence()
    scores: dict[str, float] = {}
    reasons: dict[str, str] = {}
    if not profile:
        return scores, reasons
    category_pref: dict[str, float] = {}
    for pid, w in profile.items():
        cat = (meta.get(pid) or {}).get("category") or ""
        if cat:
            category_pref[cat] = category_pref.get(cat, 0.0) + w
    for seed_pid, seed_w in profile.items():
        for cand in meta:
            if cand == seed_pid:
                continue
            sim = db.similarity(seed_pid, cand, pair, item_counter)
            if sim <= 0:
                continue
            scores[cand] = scores.get(cand, 0.0) + sim * seed_w
            if not reasons.get(cand):
                seed_name = (meta.get(seed_pid) or {}).get("name") or "你看过的商品"
                reasons[cand] = "看过「" + seed_name[:12] + "」的人也在看"
    for cand, m in meta.items():
        cat = m.get("category") or ""
        if cat and category_pref.get(cat):
            scores[cand] = scores.get(cand, 0.0) + min(2.0, category_pref[cat] * 0.15)
            if cand not in reasons:
                reasons[cand] = "与你关注的品类相关"
    return scores, reasons


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="推荐引擎服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["recommend"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"推荐服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
