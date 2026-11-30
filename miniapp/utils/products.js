// 统一商品目录：buy / 搜索 / 首页 / 产品页共用，避免各页写死不同数据。
//
// 目录唯一权威来源是商品服务（server/product，经网关 /product）。这里不再内置
// 任何商品或示例品牌：接口不可用时不展示旧商品，后台删除的商品也不会被兜底
// 数据「复活」。内存目录由 refresh()/refreshLive() 用后端结果整体替换，
// 后端返回空目录时同样清空。
//
// refreshLive() 额外返回本次同步是否成功，供产品页用真实目录过滤推荐缓存。

const api = require('./api.js');

// ----------------------------- 运行时商品目录 -----------------------------
const PRODUCTS = [];
// 产品页固定展示顺序（按后台录入的商品名称）。推荐分数、精选标记、库存、
// 创建时间等都会变化，这里用名称白名单把这三个产品的位置固定下来；
// 未列入白名单的商品按固定顺序排在后面，并用名称 + 编号做稳定决胜。
const FIXED_PRODUCT_ORDER = ['全遮光便利贴', '复合遮光布', '柔性可擦粘贴白板'];

function sortByFixedOrder(list) {
  if (!Array.isArray(list)) return [];
  function rank(p) {
    const name = String((p && p.name) || '').trim();
    const i = FIXED_PRODUCT_ORDER.indexOf(name);
    return i < 0 ? FIXED_PRODUCT_ORDER.length : i;
  }
  return list.slice().sort(function (a, b) {
    const diff = rank(a) - rank(b);
    if (diff) return diff;
    const an = String((a && a.name) || '');
    const bn = String((b && b.name) || '');
    if (an !== bn) return an < bn ? -1 : 1;
    const aid = String((a && (a.pid || a.id)) || '');
    const bid = String((b && (b.pid || b.id)) || '');
    return aid < bid ? -1 : (aid > bid ? 1 : 0);
  });
}

// 品牌以服务端 /api/brands 为准，不再内置已下架商品关联的示例品牌。
const BRANDS = [];
// 是否至少成功同步过一次真实目录（未同步前不做白名单过滤，避免首屏被误清空）
let catalogLoaded = false;

// 后台尚未录入 SKU 的商品（管理端只填了名称 / 介绍）在详情页也要能选规格。
// 这里按商品名称给出兜底规格，价格与库存沿用商品本体；
// 一旦管理端通过「＋ 添加规格」录入真实 SKU，getSpecs() 会完全以服务端数据为准。
const FALLBACK_SPECS = {
  '全遮光便利贴': [
    { name: 'Φ20mm·30片', spec: '小号圆形贴片，30 片/包，适合指示灯遮挡' },
    { name: 'Φ30mm·20片', spec: '中号圆形贴片，20 片/包，适合显示器 / 电视指示灯' },
    { name: 'Φ50mm·10片', spec: '大号圆形贴片，10 片/包，适合较大面积光源' }
  ],
  '复合遮光布': [
    { name: '幅宽0.5m，长度按米定制', spec: '幅宽0.5m，长度按米定制' }
  ],
  '柔性可擦粘贴白板': [
    { name: '宽0.5m*长10m/卷', spec: '宽0.5m*长10m/卷' }
  ]
};
const DEFAULT_SPECS = [{ name: '标准款', spec: '默认规格' }];

function getBrandById(bid) {
  return BRANDS.find(function (b) { return b.bid === bid; }) || null;
}

// 品牌列表（以后端为准，后端不可用时不展示旧品牌）
function getBrands() {
  return api.getBrands()
    .then(function (list) { return list && list.length ? list : BRANDS.slice(); })
    .catch(function () { return BRANDS.slice(); });
}

// 按品牌取商品（优先后端筛选，失败回退本地过滤）
function getProductsByBrand(bid) {
  if (!bid) return Promise.resolve([]);
  return api.getProducts({ brand_id: bid, limit: 200 })
    .then(function (res) {
      const list = (res && res.list) || [];
      return list.length ? list.map(normalizeBackend) : PRODUCTS.filter(function (p) { return p.brand_id === bid; });
    })
    .catch(function () {
      return PRODUCTS.filter(function (p) { return p.brand_id === bid; });
    });
}

// 将后端返回的 product 归一化为本地结构（id 取 pid，便于页面兼容）
function normalizeBackend(p) {
  const variants = (p.variants || []).map(function (v) {
    return {
      name: v.name,
      spec: v.spec || '',
      price: v.price,
      stock: v.stock,
      low_stock_threshold: v.low_stock_threshold || 0
    };
  });
  const images = (Array.isArray(p.images) ? p.images : []).map(function (u) { return api.absoluteUrl(u); });
  return {
    id: p.pid,
    pid: p.pid,
    name: p.name,
    emoji: p.emoji || '',
    tag: p.tag || '',
    category: p.category || 'material',
    featured: !!p.featured,
    spec: p.spec || '',
    price: p.price,
    desc: p.desc || '',
    // 后台上传的图片 / 视频返回的是 /product/uploads/xxx 相对地址，
    // 小程序 image / video 组件必须用带主机的绝对地址才能加载。
    // 卡片封面兜底取轮播第一张，保证历史数据也显示一致。
    cover: api.absoluteUrl(p.cover || '') || images[0] || '',
    images: images,
    // 商品视频：后端可按商品配置专属视频（详情页轮播图里播放）
    video: api.absoluteUrl(p.video || p.video_url || (Array.isArray(p.videos) ? (p.videos[0] || '') : '') || ''),
    video_poster: api.absoluteUrl(p.video_poster || p.poster || ''),
    brand_id: p.brand_id || '',
    brand: p.brand || getBrandById(p.brand_id) || null,
    variants: variants
  };
}

// 用后端结果替换内存中的商品目录。后端返回空目录（商品全部下架）时也必须清空。
function setProducts(list) {
  if (!Array.isArray(list)) return false;
  PRODUCTS.length = 0;
  sortByFixedOrder(list.map(normalizeBackend)).forEach(function (p) { PRODUCTS.push(p); });
  catalogLoaded = true;
  return true;
}

// 从后端刷新目录，并返回本次是否成功：成功（含空目录）以服务端结果为准；
// 失败 / 结构异常时保留上一次目录，不再回退到任何硬编码商品。
function refreshLive() {
  return api.getProducts({ limit: 200 })
    .then(function (res) {
      const list = (res && Array.isArray(res.list)) ? res.list : null;
      if (!list) return false;
      return setProducts(list);
    })
    .catch(function () { return false; });
}

// 兼容原有调用：始终 resolve 为当前内存目录，失败也不抛出。
function refresh() {
  return refreshLive().then(function () { return PRODUCTS.slice(); });
}

// 目录是否已成功从后端加载（未加载时不做白名单过滤，避免误伤首屏）
function hasCatalog() {
  return catalogLoaded;
}

// 用真实目录过滤任意商品列表（推荐流 / 收藏列表等）：即使推荐服务缓存或其它
// 服务里的商品快照尚未清理，已删除商品也不会被渲染出来。
function filterLive(list) {
  if (!catalogLoaded || !Array.isArray(list)) return list || [];
  const live = {};
  PRODUCTS.forEach(function (p) { live[String(p.id || p.pid || '')] = true; });
  return list.filter(function (p) {
    const pid = String((p && (p.pid || p.id)) || '');
    return !!pid && !!live[pid];
  });
}

function getProducts(category) {
  if (category) return PRODUCTS.filter(function (p) { return p.category === category; });
  return PRODUCTS.slice();
}

function findProduct(id) {
  return PRODUCTS.find(function (p) { return p.id === id; }) || null;
}

// 可选规格列表：优先使用服务端 SKU；后台未录入 SKU 时使用兜底规格，
// 保证「规格与数量」区块永远有可选的规格，而不是只剩购买数量。
function getSpecs(p) {
  if (!p) return [];
  if (p.variants && p.variants.length) return p.variants;
  const list = FALLBACK_SPECS[String(p.name || '').trim()] || DEFAULT_SPECS;
  const price = Number(p.price) || 0;
  return list.map(function (s) {
    return {
      name: s.name,
      spec: s.spec || '',
      price: price,
      stock: 99,
      low_stock_threshold: 10,
      fallback: true
    };
  });
}

// 默认规格（规格列表第一项）
function getDefaultVariant(p) {
  const specs = getSpecs(p);
  if (specs.length) return specs[0];
  return { name: p ? p.spec : '', spec: p ? p.spec : '', price: p ? p.price : 0, stock: 99 };
}

// 按规格名称取规格
function getVariant(p, name) {
  return getSpecs(p).find(function (v) { return v.name === name; }) || getDefaultVariant(p);
}

// 单个商品是否录入了多个后端 SKU（轮播兜底图按此决定是否展示规格屏）
function hasVariants(p) {
  return !!(p && p.variants && p.variants.length > 1);
}

// 按关键字（名称 + 规格）模糊匹配
function searchProducts(keyword) {
  const kw = (keyword || '').trim().toLowerCase();
  if (!kw) return [];
  return PRODUCTS.filter(function (p) {
    return (p.name + ' ' + (p.spec || '')).toLowerCase().indexOf(kw) >= 0;
  });
}

module.exports = {
  PRODUCTS: PRODUCTS,
  BRANDS: BRANDS,
  getProducts: getProducts,
  findProduct: findProduct,
  getSpecs: getSpecs,
  getDefaultVariant: getDefaultVariant,
  getVariant: getVariant,
  hasVariants: hasVariants,
  searchProducts: searchProducts,
  normalizeBackend: normalizeBackend,
  sortByFixedOrder: sortByFixedOrder,
  setProducts: setProducts,
  refresh: refresh,
  refreshLive: refreshLive,
  hasCatalog: hasCatalog,
  filterLive: filterLive,
  getBrands: getBrands,
  getBrandById: getBrandById,
  getProductsByBrand: getProductsByBrand
};
