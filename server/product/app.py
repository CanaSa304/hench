"""商品 / 目录服务：对外提供商品列表、详情、分类，以及管理端 CRUD 与下单库存扣减。

运行：
    python app.py                # 默认 http://127.0.0.1:5008
    python app.py --port 6008

接口：
    GET    /api/health                      健康检查
    GET    /api/products?category=&keyword=&brand_id=&featured=&page=&limit=&sort=   商品列表（分页，sort=default|price_asc|price_desc|new，可按品牌筛选）
    GET    /api/categories                  分类列表（含数量）
    GET    /api/brands                      品牌列表（含商品数量，品牌专区）
    GET    /api/brands/<bid>                品牌详情（含商品数量）
    POST   /api/brands                      新增品牌（管理端，需管理员）
    PUT    /api/brands/<bid>                更新品牌（管理端，需管理员）
    DELETE /api/brands/<bid>                删除品牌（管理端，需管理员）
    GET    /api/products/<pid>              商品详情（含规格、品牌）
    POST   /api/products                    新增商品（管理端，需管理员）
    PUT    /api/products/<pid>              更新商品（管理端，需管理员）
    DELETE /api/products/<pid>              删除商品（管理端，需管理员）
    GET    /api/products/brief               按 PID 批量取商品摘要（后台还原名称用）
    POST   /api/products/decrement          下单库存扣减（订单服务内部调用，需登录）
    GET    /api/products/low-stock           低库存 / 售罄预警列表（管理端）
    GET    /api/products/admin/stats         商品 / SKU / 库存 / 品牌统计（管理端）
    POST   /api/products/<pid>/restock        指定 SKU 补货（管理端）
    POST   /api/products/restock-batch       批量补货（管理端）
    POST   /api/upload                         上传商品图片（管理端，JSON base64）
    POST   /api/upload/video                   上传商品视频（管理端，multipart file）
    GET    /uploads/<file>                     访问已上传的图片 / 视频
"""
from __future__ import annotations

import argparse
import base64
import hmac
import json
import os
import secrets
import time
import urllib.parse
import urllib.request
import uuid

from flask import Flask, jsonify, request, send_from_directory
from werkzeug.utils import secure_filename

import db

# 导入即确保表结构 + 示例数据存在
db.init_db()

# 商品图片 / 视频上传目录（经网关 /product/uploads/<file> 访问）
UPLOAD_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)
_ALLOWED_EXT = {"png", "jpg", "jpeg", "gif", "webp"}
_ALLOWED_VIDEO_EXT = {"mp4", "webm", "mov", "m4v", "ogv"}
_MAX_VIDEO_SIZE = 50 * 1024 * 1024

# 集中配置：读取 miniapp/config.json（前后端共享，IP / 端口改这里即可）
import json as _cfg_json
import os as _cfg_os
_CFG_ROOT = _cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.dirname(_cfg_os.path.abspath(__file__))))
with open(_cfg_os.path.join(_CFG_ROOT, "miniapp", "config.json"), encoding="utf-8") as _cfg_f:
    CFG = _cfg_json.load(_cfg_f)

app = Flask(__name__)
try:  # Flask >= 2.3
    app.json.ensure_ascii = False
except AttributeError:  # pragma: no cover
    app.config["JSON_AS_ASCII"] = False

# 管理 / 成员服务地址（用于校验管理员身份）
MANAGER_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["manager"])
# 推荐服务地址（商品目录变更后主动通知，保证小程序推荐页实时隐藏已删商品）
RECOMMEND_BASE = CFG["backend"]["internalHost"] + ":" + str(CFG["backend"]["ports"]["recommend"])

# 服务间内部调用密钥（与 order 服务共享同一个文件；环境变量 INTERNAL_KEY 优先）
_INTERNAL_KEY_PATH = os.path.normpath(os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".internal_key"))


def _internal_key() -> str:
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
    return os.environ.get("INTERNAL_KEY", "") or secrets.token_hex(32)


def _internal_ok() -> bool:
    """校验请求是否来自可信的内部服务（订单服务）。"""
    got = request.headers.get("X-Internal-Key", "").strip()
    if not got:
        return False
    return hmac.compare_digest(got, _internal_key())


def ok(data=None, **extra):
    payload = {"code": 0, "message": "ok"}
    if data is not None:
        payload["data"] = data
    payload.update(extra)
    return jsonify(payload)


def fail(message: str, code: int = 1, status: int = 400):
    return jsonify({"code": code, "message": message}), status


@app.after_request
def add_cors(resp):
    """方便小程序开发者工具 / 本地页面直接调试。"""
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    resp.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
    return resp


@app.route("/api/health")
def health():
    return ok({"db": db.DB_PATH, "service": "product", "categories": db.get_categories()})


def _current_user() -> dict | None:
    auth = request.headers.get("Authorization", "")
    token = ""
    if auth.startswith("Bearer "):
        token = auth[7:].strip()
    else:
        token = request.args.get("token", "")
    if not token:
        return None
    return db.get_user_by_token(token)


def _is_admin(token: str) -> bool:
    """校验当前登录用户是否为管理员（经 manager 服务）。"""
    user = db.get_user_by_token(token)
    if user is None:
        return False
    uuid = user.get("uuid") or ""
    if not uuid:
        return False
    url = f"http://{MANAGER_BASE}/api/admins/check?uuid=" + urllib.parse.quote(uuid)
    try:
        req = urllib.request.Request(url)
        with urllib.request.urlopen(req, timeout=5) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return False
    return bool(body.get("code") == 0 and body.get("data", {}).get("isAdmin"))


def _notify_recommend(pid: str, action: str) -> None:
    """商品目录变更后主动通知推荐服务失效缓存（内部密钥鉴权）。

    删除商品时推荐服务会立即清除该商品的推荐缓存并递增目录版本，
    小程序据此立即隐藏已删除商品。通知失败只记日志、不阻断商品管理操作，
    推荐服务自身还有定时全量对齐作为兜底。
    """
    url = f"http://{RECOMMEND_BASE}/api/recommend/products/changed"
    body = json.dumps({"pid": pid or "", "action": action}).encode("utf-8")
    req = urllib.request.Request(
        url, data=body, method="POST",
        headers={"Content-Type": "application/json", "X-Internal-Key": _internal_key()},
    )
    try:
        with urllib.request.urlopen(req, timeout=2) as resp:
            result = json.loads(resp.read().decode("utf-8"))
        if not isinstance(result, dict) or result.get("code") != 0:
            app.logger.warning("推荐服务未接受商品变更通知：%s", result)
    except Exception as exc:
        app.logger.warning("通知推荐服务商品变更失败（%s %s）：%s", action, pid, exc)


# ----------------------------- 商品查询 -----------------------------

@app.route("/api/products", methods=["GET", "OPTIONS"])
def list_products():
    if request.method == "OPTIONS":
        return ("", 204)
    category = request.args.get("category", "").strip()
    keyword = request.args.get("keyword", "").strip()
    brand_id = request.args.get("brand_id", "").strip()
    featured = request.args.get("featured", "").strip()
    sort = (request.args.get("sort", "") or "default").strip()
    try:
        page = int(request.args.get("page", 1))
    except ValueError:
        page = 1
    try:
        limit = int(request.args.get("limit", 50))
    except ValueError:
        limit = 50
    feat = None
    if featured == "1" or featured == "true":
        feat = True
    elif featured == "0" or featured == "false":
        feat = False
    return ok(db.list_products(category or None, keyword or None, feat,
                               brand_id or None, page, limit, sort))


@app.route("/api/categories", methods=["GET", "OPTIONS"])
def categories():
    if request.method == "OPTIONS":
        return ("", 204)
    return ok(db.get_categories())


# ----------------------------- 品牌（品牌专区 / 品牌旗舰店） -----------------------------

@app.route("/api/brands", methods=["GET", "OPTIONS"])
def list_brands():
    if request.method == "OPTIONS":
        return ("", 204)
    return ok(db.list_brands())


@app.route("/api/brands/<bid>", methods=["GET", "OPTIONS"])
def brand_detail(bid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    brand = db.get_brand(bid)
    if brand is None:
        return fail("品牌不存在", code=404, status=404)
    return ok(brand)


@app.route("/api/brands", methods=["POST", "OPTIONS"])
def create_brand():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        brand = db.create_brand(body)
    except ValueError as e:
        return fail(str(e), status=400)
    return ok(brand, message="已新增品牌")


@app.route("/api/brands/<bid>", methods=["PUT", "OPTIONS"])
def update_brand(bid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        brand = db.update_brand(bid, body)
    except ValueError as e:
        return fail(str(e), status=400)
    if brand is None:
        return fail("品牌不存在", code=404, status=404)
    return ok(brand, message="已更新")


@app.route("/api/brands/<bid>", methods=["DELETE", "OPTIONS"])
def delete_brand(bid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    if not db.delete_brand(bid):
        return fail("品牌不存在", code=404, status=404)
    return ok({"bid": bid}, message="已删除")


@app.route("/api/products/<pid>", methods=["GET", "OPTIONS"])
def product_detail(pid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    product = db.get_product(pid)
    if product is None:
        return fail("商品不存在", code=404, status=404)
    return ok(product)


# ----------------------------- 商品管理（管理端） -----------------------------

@app.route("/api/products", methods=["POST", "OPTIONS"])
def create_product():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        product = db.create_product(body)
    except ValueError as e:
        return fail(str(e), status=400)
    _notify_recommend((product or {}).get("pid") or "", "created")
    return ok(product, message="已新增商品")


@app.route("/api/products/<pid>", methods=["PUT", "OPTIONS"])
def update_product(pid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    try:
        product = db.update_product(pid, body)
    except ValueError as e:
        return fail(str(e), status=400)
    if product is None:
        return fail("商品不存在", code=404, status=404)
    _notify_recommend(pid, "updated")
    return ok(product, message="已更新")


@app.route("/api/products/<pid>", methods=["DELETE", "OPTIONS"])
def delete_product(pid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    if not db.delete_product(pid):
        return fail("商品不存在", code=404, status=404)
    # 关键：删除成功后立即让推荐服务失效该商品缓存并递增目录版本，
    # 小程序推荐页会在下一次版本轮询（2s）中把它隐藏。
    _notify_recommend(pid, "deleted")
    return ok({"pid": pid}, message="已删除")


# ----------------------------- 库存扣减（内部） -----------------------------

@app.route("/api/products/decrement", methods=["POST", "OPTIONS"])
def decrement():
    if request.method == "OPTIONS":
        return ("", 204)
    # 仅供订单服务内部调用：普通用户不再能直接扣减任意商品的库存
    if not _internal_ok():
        return fail("该接口仅供内部服务调用", code=403, status=403)
    user = _current_user()
    if user is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    items = body.get("items") or []
    if not items:
        return fail("缺少扣减明细", status=400)
    try:
        db.decrement_stock(items)
    except ValueError as e:
        return fail(str(e), status=409)
    return ok({"ok": True}, message="库存已扣减")


@app.route("/api/products/increment", methods=["POST", "OPTIONS"])
def increment():
    """订单取消 / 退款时回补库存（仅供订单服务内部调用，需登录态 + 内部密钥）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    if not _internal_ok():
        return fail("该接口仅供内部服务调用", code=403, status=403)
    if _current_user() is None:
        return fail("请先登录", code=401, status=401)
    body = request.get_json(silent=True) or {}
    items = body.get("items") or []
    if not isinstance(items, list) or not items:
        return fail("缺少回补明细", status=400)
    result = db.restock_batch(items)
    if result["failed_count"]:
        return fail("部分 SKU 回补失败", status=409)
    return ok(result, message="库存已回补")


# ----------------------------- 库存预警 / 补货（管理端） -----------------------------

@app.route("/api/products/admin/stats", methods=["GET", "OPTIONS"])
def admin_stats():
    """管理员：商品 / SKU / 库存 / 品牌总览。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    return ok(db.get_admin_stats())


@app.route("/api/products/brief", methods=["GET", "OPTIONS"])
def products_brief():
    """按 PID 批量取商品摘要 ?pids=a,b,c（用于后台还原名称 / 封面 / 库存）。"""
    if request.method == "OPTIONS":
        return ("", 204)
    pids = [p for p in (request.args.get("pids", "") or "").split(",") if p.strip()]
    if len(pids) > 100:
        pids = pids[:100]
    return ok(db.get_brief(pids))


@app.route("/api/products/restock-batch", methods=["POST", "OPTIONS"])
def restock_batch():
    """管理员：批量补货 { items: [{ pid, variant_name, count }] }。"""
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    items = body.get("items") or []
    if not isinstance(items, list) or not items:
        return fail("缺少补货明细", status=400)
    result = db.restock_batch(items)
    message = "已补货 %d 个 SKU" % result["ok_count"]
    if result["failed_count"]:
        message += "，%d 个失败" % result["failed_count"]
    return ok(result, message=message)


@app.route("/api/products/low-stock", methods=["GET", "OPTIONS"])
def low_stock():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    items = db.list_low_stock()
    out = sum(1 for it in items if it["level"] == "out")
    low = sum(1 for it in items if it["level"] == "low")
    return ok({"list": items, "total": len(items), "out_of_stock": out, "low_stock": low})


@app.route("/api/products/<pid>/restock", methods=["POST", "OPTIONS"])
def restock(pid: str):
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    vname = (body.get("variant_name") or body.get("name") or "").strip()
    count = int(body.get("count", 0) or 0)
    if not vname:
        return fail("缺少规格名称", status=400)
    if count <= 0:
        return fail("补货数量必须为正数", status=400)
    variant = db.restock(pid, vname, count)
    if variant is None:
        return fail("商品或规格不存在", code=404, status=404)
    return ok(variant, message="已补货")


# ----------------------------- 图片 / 视频上传与访问（管理端） -----------------------------

@app.route("/uploads/<path:filename>")
def serve_upload(filename):
    """静态访问已上传的商品图片 / 视频（经网关 /product/uploads/<file> 转发）。"""
    return send_from_directory(UPLOAD_DIR, filename)


@app.route("/api/upload", methods=["POST", "OPTIONS"])
def upload_image():
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    body = request.get_json(silent=True) or {}
    data = (body.get("data") or "").strip()
    filename = (body.get("filename") or "image.png").strip()
    if not data:
        return fail("缺少图片数据", status=400)
    # 支持 data URL 或纯 base64
    if "," in data and data.split(",", 1)[0].lower().startswith("data:"):
        data = data.split(",", 1)[1]
    try:
        raw = base64.b64decode(data)
    except Exception:
        return fail("图片数据无效", status=400)
    if len(raw) > 5 * 1024 * 1024:
        return fail("图片过大（上限 5MB）", status=400)
    ext = (secure_filename(filename).rsplit(".", 1)[-1] if "." in filename else "png").lower()
    if ext not in _ALLOWED_EXT:
        ext = "png"
    fname = uuid.uuid4().hex + "." + ext
    with open(os.path.join(UPLOAD_DIR, fname), "wb") as f:
        f.write(raw)
    url = "/product/uploads/" + fname
    return ok({"url": url}, message="上传成功")


@app.route("/api/upload/video", methods=["POST", "OPTIONS"])
def upload_video():
    """上传商品视频：multipart/form-data 的 file 字段 -> { url }（需管理员，上限 50MB）。

    视频比图片大得多，不用 base64 JSON，改用原生 multipart 直传，避免多层代理
    重复放大请求体；图片上传接口 /api/upload 保持原协议不变。
    """
    if request.method == "OPTIONS":
        return ("", 204)
    token = request.headers.get("Authorization", "").replace("Bearer ", "").strip()
    if not _is_admin(token):
        return fail("无权限（需管理员）", code=403, status=403)
    file = request.files.get("file")
    if file is None or not file.filename:
        return fail("缺少视频文件", status=400)
    # 扩展名必须从原始文件名取：secure_filename 会删掉中文等非 ASCII 字符并 strip("._")，
    # 纯中文名 "视频.mp4" 会被清成 "mp4"，扩展名变成空，导致 mp4 被误判为不支持。
    # 落盘文件名本身用 uuid，ext 仅用于白名单比对，直接取原始后缀即可。
    raw_name = (file.filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    ext = os.path.splitext(raw_name)[1].lstrip(".").lower()
    if ext not in _ALLOWED_VIDEO_EXT:
        return fail("不支持的视频格式（允许 mp4/webm/mov/m4v/ogv）", status=400)
    # 最多读上限 + 1 字节，超限直接拒绝，避免把超大文件完整读进内存
    raw = file.read(_MAX_VIDEO_SIZE + 1)
    if not raw:
        return fail("视频文件为空", status=400)
    if len(raw) > _MAX_VIDEO_SIZE:
        return fail("视频过大（上限 50MB）", status=400)
    fname = uuid.uuid4().hex + "." + ext
    with open(os.path.join(UPLOAD_DIR, fname), "wb") as f:
        f.write(raw)
    return ok({"url": "/product/uploads/" + fname, "size": len(raw)}, message="视频上传成功")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="商品 / 目录服务")
    parser.add_argument("--host", default=CFG["backend"].get("internalBindHost", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=CFG["backend"]["ports"]["product"])
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    db.init_db()
    print(f"商品服务已启动：http://{args.host}:{args.port}  数据库：{db.DB_PATH}")
    app.run(host=args.host, port=args.port, debug=args.debug)
