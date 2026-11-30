const { createRenderer } = require('../../utils/rich.js');
const cart = require('../../utils/cart');
const products = require('../../utils/products.js');
const favorite = require('../../utils/favorite.js');
const productVideo = require('../../utils/productVideo.js');
const api = require('../../utils/api');

// 相关推荐由后台「功能开关」控制：product-detail.related（默认关闭）
const RELATED_FLAG_GROUP = 'product-detail';
const RELATED_FLAG_KEY = 'product-detail.related';

// 商品详情页：从 options.id 读取商品，展示规格选择 / 库存 / 收藏，并支持添加购物车、联系商家与立即购买。
// 与 buy 页不同，本页聚焦「单个商品」的完整信息，作为商品列表卡片的跳转目标。

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
// 注意：rich.js 只按「完整 class 字符串」查表，因此每个状态类都写全量样式，不使用多 class 叠加。
const PAGE_WXSS = `
/* ---------------- 页面容器 ----------------
   主图轮播已改为原生 swiper（见 product-detail.wxml / .wxss），
   这里只负责正文区块的左右留白与底部操作栏的安全距离。 */
.page {
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 0 16px calc(env(safe-area-inset-bottom) + 104px);
}

/* ---------------- 价格 / 标题信息 ---------------- */
.info { margin-top: 12px; padding: 16px; border: 2rpx solid var(--md-outline-variant); border-radius: var(--md-radius-lg); background: var(--md-surface); }
.price-row { display: flex; align-items: center; justify-content: space-between; }
.price-wrap { display: flex; align-items: baseline; min-width: 0; }
.price { display: flex; align-items: baseline; color: #000000; }
.price-symbol { font-size: 15px; font-weight: 700; }
.price-num { margin: 0 2px; font-size: 30px; font-weight: 700; line-height: 1.05; }
.price-tbd { font-size: 18px; font-weight: 600; line-height: 1.2; color: #000000; }
.price-member { margin-left: 8px; padding: 3px 8px; border-radius: 999rpx; background: var(--md-tertiary); color: #FFFFFF; font-size: 11px; font-weight: 500; }
.chip-low { flex: none; padding: 4px 10px; border-radius: 999rpx; background: rgba(237,108,2,0.12); color: #B25E00; font-size: 11px; font-weight: 500; }
.chip-out { flex: none; padding: 4px 10px; border-radius: 999rpx; background: rgba(179,38,30,0.10); color: #B3261E; font-size: 11px; font-weight: 500; }
.info-name { margin-top: 10px; font-size: 19px; font-weight: 600; line-height: 1.36; color: #000000; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.info-sub { margin-top: 7px; font-size: 12px; line-height: 1.6; color: #000000; }
.info-tags { display: flex; flex-wrap: wrap; align-items: center; margin-top: 10px; }
.tag { margin-right: 8px; padding: 3px 9px; border-radius: var(--md-corner-sm); background: var(--md-primary-container); color: #000000; font-size: 11px; font-weight: 500; }
.brand { padding: 3px 9px; border-radius: 999rpx; background: var(--md-surface-2); color: #000000; font-size: 11px; }
/* ---------------- 运费 ---------------- */
.freight { margin-top: 12px; padding-top: 11px; border-top: 1px solid var(--md-divider); font-size: 12px; line-height: 1.55; color: #000000; }

/* ---------------- 区块标题 ---------------- */
.section-head { display: flex; align-items: center; justify-content: space-between; margin: 22px 2px 10px; }
.section-title { display: flex; align-items: center; font-size: 15px; font-weight: 600; color: #000000; }
.section-bar { display: inline-block; width: 3px; height: 13px; margin-right: 7px; border-radius: 2px; background: var(--md-primary); }
.section-meta { font-size: 12px; color: #000000; }

/* ---------------- 通用卡片 ---------------- */
.card { padding: 16px; border: 2rpx solid var(--md-outline-variant); border-radius: var(--md-radius-lg); background: var(--md-surface); }
.desc { font-size: 13px; line-height: 1.8; color: #000000; }

/* ---------------- 规格 / 数量 ---------------- */
.pick-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.pick-label { font-size: 13px; font-weight: 500; color: #000000; }
.pick-value { font-size: 12px; color: #000000; }
.vchip-row { display: flex; flex-wrap: wrap; }
.vchip { display: inline-block; margin: 0 8px 8px 0; padding: 7px 14px; border: 1px solid var(--md-surface-2); border-radius: 999rpx; background: var(--md-surface-2); color: #000000; font-size: 13px; }
.vchip-on { display: inline-block; margin: 0 8px 8px 0; padding: 7px 14px; border: 1px solid var(--md-primary); border-radius: 999rpx; background: var(--md-primary-container); color: #000000; font-size: 13px; font-weight: 600; }
.vchip-off { display: inline-block; margin: 0 8px 8px 0; padding: 7px 14px; border: 1px dashed var(--md-outline-variant); border-radius: 999rpx; background: var(--md-surface-2); color: #000000; font-size: 13px; }
.vchip-price { margin-left: 4px; font-size: 11px; opacity: 0.72; }
.pick-note { display: block; margin: -2px 0 6px; font-size: 11px; line-height: 1.5; color: #000000; }
.qty-row { display: flex; align-items: center; justify-content: space-between; margin-top: 0; padding-top: 14px; border-top: 1px solid var(--md-divider); }
.qty-row-top { display: flex; align-items: center; justify-content: space-between; }
.qty-info { display: block; }
.qty-label { display: block; font-size: 13px; font-weight: 500; color: #000000; }
.qty-stock { display: block; margin-top: 3px; font-size: 11px; color: #000000; }
.qty-control { display: flex; align-items: center; padding: 3px; border-radius: 999rpx; background: var(--md-surface-2); }
.qty-btn { display: inline-block; width: 28px; height: 28px; line-height: 28px; text-align: center; border-radius: 999rpx; background: var(--md-surface); color: #000000; font-size: 16px; font-weight: 600; box-shadow: var(--md-elev-1); }
.qty-btn-off { display: inline-block; width: 28px; height: 28px; line-height: 28px; text-align: center; border-radius: 999rpx; background: transparent; color: #000000; font-size: 16px; font-weight: 600; }
.qty-num { min-width: 40px; text-align: center; font-size: 15px; font-weight: 600; color: #000000; }
.spec-info { display: block; }
.spec-row { display: flex; align-items: center; padding: 6px 0; font-size: 13px; line-height: 1.6; }
.spec-row-label { flex: none; width: 52px; font-weight: 600; color: #000000; }
.spec-row-value { flex: 1; color: #000000; }
.purchase-wrap { margin-top: 22px; }

/* ---------------- 相关推荐 ---------------- */
.rel-grid { display: flex; flex-wrap: wrap; justify-content: space-between; }
.rel { flex: 0 0 48%; margin-bottom: 10px; padding: 10px; border-radius: var(--md-radius); background: var(--md-surface); box-shadow: var(--md-elev-1); }
.rel-top { display: flex; align-items: center; }
.rel-emoji { flex: none; width: 32px; height: 32px; line-height: 32px; margin-right: 8px; border-radius: var(--md-corner-sm); background: var(--md-surface-2); font-size: 17px; text-align: center; }
.rel-name { flex: 1; min-width: 0; font-size: 12px; font-weight: 500; line-height: 1.35; color: #000000; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.rel-price { margin-top: 9px; font-size: 14px; font-weight: 700; color: #000000; }
.rel-reason { margin-top: 4px; font-size: 11px; line-height: 1.4; color: #000000; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden; }

/* ---------------- 底部操作栏 ----------------
   注意：mp-html 把 <a> 渲染成 <view style="display:inline"> 且内部再套一层
   display:inherit 的 <node>，<a> 上的 width/height/flex/display:flex 在真机上
   不可靠（会被挤成内容宽度、子元素也会退化为行内流）。
   因此这里所有盒子都用 <div> 承载，<a> 只作为绝对定位的点击热区（.hit）。 */
.footer { position: fixed; left: 0; right: 0; bottom: 0; display: flex; align-items: center; padding: 8px 12px calc(env(safe-area-inset-bottom) + 8px); background: var(--md-surface); border-top: 1px solid var(--md-outline-variant); box-shadow: 0 -6px 20px rgba(28,27,31,0.06); }
.iitem { position: relative; flex: none; width: 44px; height: 44px; margin-right: 6px; padding-top: 5px; border-radius: var(--md-radius); text-align: center; }
.iitem-fav { position: relative; flex: none; width: 44px; height: 44px; margin-right: 6px; padding-top: 5px; border-radius: var(--md-radius); background: #f8f5ec; text-align: center; }
.iitem-ico { display: block; font-size: 18px; line-height: 20px; text-align: center; color: #000000; }
.iitem-ico-on { display: block; font-size: 18px; line-height: 20px; text-align: center; color: #000000; }
.iitem-label { display: block; font-size: 10px; line-height: 14px; text-align: center; color: #000000; }
.iitem-label-on { display: block; font-size: 10px; line-height: 14px; text-align: center; color: #000000; }
/* 添加购物车：文案比「购物车」长，单独加宽容器并缩小字号，保证一行显示 */
.iitem-cart { position: relative; flex: none; width: 58px; height: 44px; margin-right: 6px; padding-top: 5px; border-radius: var(--md-radius); text-align: center; }
.iitem-cart-label { display: block; font-size: 9px; line-height: 14px; text-align: center; color: #000000; white-space: nowrap; }
.badge { position: absolute; top: 2px; right: 2px; z-index: 3; min-width: 15px; height: 15px; line-height: 15px; padding: 0 4px; border: 1px solid #FFFFFF; border-radius: 999rpx; background: #B3261E; color: #FFFFFF; font-size: 9px; font-weight: 600; text-align: center; }
.btn-contact { position: relative; flex: 1; height: 44px; line-height: 44px; margin-right: 8px; border: 1px solid #f8f5ec; border-radius: 999rpx; background: var(--md-primary-container); color: #000000; font-size: 14px; font-weight: 600; letter-spacing: 0.5px; text-align: center; white-space: nowrap; overflow: hidden; }
.btn-buy { position: relative; flex: 1; height: 44px; line-height: 44px; border-radius: 999rpx; background: var(--md-primary); color: #000000; font-size: 14px; font-weight: 600; letter-spacing: 0.5px; text-align: center; white-space: nowrap; overflow: hidden; box-shadow: 0 2px 8px rgba(248,245,236,0.30); }
.btn-buy-off { position: relative; flex: 1; height: 44px; line-height: 44px; border-radius: 999rpx; background: var(--md-surface-variant); color: #000000; font-size: 14px; font-weight: 600; letter-spacing: 0.5px; text-align: center; white-space: nowrap; overflow: hidden; }
.hit { display: block; position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 2; }

/* ---------------- 空态 ---------------- */
.empty { display: flex; flex-direction: column; align-items: center; padding: 140px 0; }
.empty-emoji { margin-bottom: 12px; font-size: 44px; }
.empty-text { font-size: 13px; color: #000000; }
`;

const rich = createRenderer(PAGE_WXSS);

// 轮播图渐变色板（无真实图片时，用渐变卡片展示主图与各个规格）
const GRADIENTS = [
  'linear-gradient(135deg,#f8f5ec 0%,#9A82DB 100%)',
  'linear-gradient(135deg,#7D5260 0%,#B5838D 100%)',
  'linear-gradient(135deg,#386A20 0%,#7CB342 100%)',
  'linear-gradient(135deg,#006874 0%,#4DB6AC 100%)',
  'linear-gradient(135deg,#8A4F2E 0%,#C08A5E 100%)'
];

// 视频幻灯片的兜底背景（视频未加载 / 加载失败时衬托原生 video 的黑底）
const VIDEO_GRAD = 'linear-gradient(135deg,#1C1B1F 0%,#49454F 100%)';

// 轮播内容宽度：.gallery-wrap 左右各留 16px
function galleryContentWidth() {
  let windowWidth = 375;
  try {
    const info = typeof wx.getWindowInfo === 'function'
      ? wx.getWindowInfo() : wx.getSystemInfoSync();
    if (info && info.windowWidth) windowWidth = info.windowWidth;
  } catch (e) {}
  return Math.max(1, windowWidth - 32);
}

// 轮播框架高度：固定为 1:1 方形（高度 = 内容宽度），
// 不再随图片原始比例变化，图片由 aspectFit 在框内居中完整显示。
function galleryFrameHeight() {
  return galleryContentWidth();
}

// 视频中央播放键（56×56）在方形框架内的定位
function centerPlayStyle(size) {
  const side = Math.max(1, Number(size) || 343);
  const left = Math.round((side - 56) / 2);
  const top = Math.round((side - 56) / 2);
  return 'left: ' + left + 'px; top: ' + top + 'px;';
}

// 视频时间显示：秒 → mm:ss
function fmtTime(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return (m < 10 ? '0' + m : String(m)) + ':' + (s < 10 ? '0' + s : String(s));
}

// 计算轮播图每一屏的内容（供原生 swiper 使用）：
//   优先用商品图片，否则用「主图 + 各规格」渐变卡片兜底；
//   商品自己的视频（每个商品一段，见 utils/productVideo.js）固定在最后一屏。
// 兜底图只放 emoji 与简短说明，避免与下方标题/价格重复。
// key 供 wxml 的 wx:key 使用，保证同一屏不会被重复创建（视频不会因此重载）。
function getGallerySlides(p) {
  if (!p) return [];
  const imgs = (p.images && p.images.length) ? p.images : (p.cover ? [p.cover] : []);
  const slides = [];
  if (imgs.length) {
    imgs.slice(0, 6).forEach(function (src, i) {
      slides.push({ key: 'img' + i, type: 'img', src: src });
    });
  } else {
    slides.push({ key: 'fb0', type: 'fb', emoji: p.emoji, caption: '', grad: GRADIENTS[0] });
    if (products.hasVariants(p)) {
      p.variants.slice(0, 4).forEach(function (v, i) {
        slides.push({
          key: 'fb' + (i + 1), type: 'fb', emoji: p.emoji, caption: v.name,
          grad: GRADIENTS[(i + 1) % GRADIENTS.length]
        });
      });
    } else {
      const sentences = (p.desc || '').split(/[。；;]/).map(function (s) { return s.trim(); })
        .filter(function (s) { return s.length > 4; }).slice(0, 2);
      sentences.forEach(function (s, i) {
        slides.push({
          key: 'fb' + (i + 1), type: 'fb', emoji: p.emoji, caption: s,
          grad: GRADIENTS[(i + 1) % GRADIENTS.length]
        });
      });
    }
  }
  const video = productVideo.getVideo(p);
  if (video) {
    // 不设 poster：让 video 组件显示自己的首帧，避免把带文字的横版主图
    // 拉伸/留黑边地贴进视频框（详见 utils/productVideo.js getPoster 的说明）
    slides.push({
      key: 'video',
      type: 'video',
      src: video,
      grad: VIDEO_GRAD
    });
  }
  return slides;
}

// 点击热区：mp-html 把 <a> 渲染成 display:inline 的 view 且内部再套一层
// display:inherit 的 node，width/height/flex 均不可靠；因此热区一律绝对定位铺满
// 父容器（父级需 position:relative），盒子尺寸与视觉样式交给父级 div。
function hitArea(href) {
  return rich.e('a', 'hit', '', '', { href: href });
}

// 后台未定价（价格 0 / 空 / 非数字）时，详情页统一显示「价格待定」而不是 ¥0
function hasPrice(price) {
  const n = Number(price);
  return isFinite(n) && n > 0;
}

function priceLabel(price) {
  return hasPrice(price) ? ('¥' + price) : '价格待定';
}

// 规格名称 / 说明来自后台，拼进 rich-text 前做最小化转义
function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 区块标题：左侧色条 + 标题 + 可选右侧元信息
function sectionTitle(label, meta) {
  const { d, t } = rich;
  return d('section-head',
    d('section-title', t('section-bar', '') + t('section-label', label)) +
    (meta ? t('section-meta', meta) : '')
  );
}

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    id: '',
    product: null,
    slides: [],
    slideIndex: 0,
    autoplay: false,
    galleryHeight: 343,
    // 视频自绘控制层状态（原生控件已关闭，见 product-detail.wxml）
    videoPlaying: false,
    videoTimeText: '00:00',
    videoDurationText: '00:00',
    videoPercent: 0,
    videoPlayStyle: '',
    variantName: '',
    count: 1,
    favorite: false,
    cartCount: 0,
    membership: null,
    related: [],
    relatedEnabled: false
  },

  onLoad(options) {
    const h = galleryFrameHeight();
    this.setData({ galleryHeight: h, videoPlayStyle: centerPlayStyle(h) });
    const id = (options && options.id) || '';
    products.refresh().then(() => {
      const product = id ? products.findProduct(id) : null;
      if (product) {
        this.initProduct(product);
        return;
      }
      // 目录里没有（列表分页 / 刷新失败 / 外部带 pid 进入）时，按 pid 直接查详情，避免空白页
      if (!id) { this.showEmpty(); return; }
      const self = this;
      api.getProduct(id)
        .then((raw) => {
          if (!raw) { self.showEmpty(); return; }
          self.initProduct(products.normalizeBackend(raw));
        })
        .catch(() => { self.showEmpty(); });
    });
  },

  // 商品数据就绪后统一初始化（详情页主流程）
  initProduct(product) {
    const h = galleryFrameHeight();
    const videoState = this.resetVideoState();
    this.setData({
      id: product.id,
      product: product,
      slides: getGallerySlides(product),
      slideIndex: 0,
      galleryHeight: h,
      videoPlayStyle: centerPlayStyle(h),
      videoPlaying: videoState.videoPlaying,
      videoTimeText: videoState.videoTimeText,
      videoDurationText: videoState.videoDurationText,
      videoPercent: videoState.videoPercent,
      variantName: products.getDefaultVariant(product).name
    }, () => {
      this.render();
      this.syncAutoplay();
    });
    this.refreshFav();
    this.refreshCartCount();
    this.loadMembership();
    this.loadRelatedIfEnabled();
    this.track('view');
  },

  // 自动刷新：只更新价格 / 库存等商品本体信息，保留用户已选规格与数量
  // （由 utils/liveRefresh.js 定时重放，不会调用 initProduct 重置选择）
  loadProductInfo() {
    const id = this.data.id;
    if (!id) return;
    const self = this;
    api.getProduct(id)
      .then((raw) => {
        if (!raw) { self.showEmpty(); return; }
        const product = products.normalizeBackend(raw);
        const keep = self.data.variantName;
        const names = products.getSpecs(product).map(function (v) { return v.name; });
        const patch = {
          product: product,
          variantName: names.indexOf(keep) >= 0 ? keep : products.getDefaultVariant(product).name
        };
        // 轮播内容没变就不回写，避免定时刷新时把正在播放的视频重载
        const slides = getGallerySlides(product);
        if (JSON.stringify(slides) !== JSON.stringify(self.data.slides || [])) {
          patch.slides = slides;
          if (self.data.slideIndex >= slides.length) {
            patch.slideIndex = Math.max(0, slides.length - 1);
          }
        }
        self.setData(patch, () => self.render());
      })
      .catch((err) => {
        // 商品被后台删除时详情接口返回 404，立即隐藏详情页；网络异常保留当前内容
        if (err && err.statusCode === 404) self.showEmpty();
      });
  },

  showEmpty() {
    // 清空商品数据，避免其它定时刷新回调重新渲染出已下架商品
    const patch = { product: null, slides: [], autoplay: false, html: this.buildEmpty() };
    Object.assign(patch, this.resetVideoState());
    this.setData(patch);
    wx.setNavigationBarTitle({ title: '商品详情' });
  },

  // 相关推荐开关：默认关闭；开关服务不可用或分组缺失时也保持关闭，避免功能意外出现。
  // 后台在「功能开关 → 商品详情页」开启后，页面重新可见即可生效。
  loadRelatedIfEnabled() {
    const now = Date.now();
    if (this._flagsLoading || (this._flagsCheckedAt && now - this._flagsCheckedAt < 5000)) return;
    this._flagsCheckedAt = now;
    this._flagsLoading = true;
    const self = this;
    api.getFeatureFlags(RELATED_FLAG_GROUP)
      .then(function (res) {
        const flags = (res && res.flags) || {};
        return Number(flags[RELATED_FLAG_KEY]) === 1;
      })
      .catch(function () { return false; })
      .then(function (enabled) {
        const patch = {};
        if (self.data.relatedEnabled !== enabled) patch.relatedEnabled = enabled;
        if (!enabled && self.data.related.length) patch.related = [];
        self._flagsLoading = false;
        if (Object.keys(patch).length) {
          self.setData(patch, function () { self.render(); });
        }
        if (enabled) self.loadRelated();
      });
  },

  // 相关推荐 / 看了又看（仅在开关开启时调用）
  loadRelated() {
    const self = this;
    api.getRelatedProducts(this.data.id, 6)
      .then((res) => {
        const list = products.filterLive((res && res.list) || []);
        self.setData({
          related: list.map(function (it) {
            return {
              id: it.pid || it.id,
              name: it.name || '',
              emoji: it.emoji || '📦',
              price: it.price || 0,
              reason: it.reason || ''
            };
          }).filter(function (it) { return it.id && it.id !== self.data.id; }).slice(0, 6)
        }, () => self.render());
      })
      .catch(() => {});
  },

  // 行为埋点（供推荐引擎学习偏好）：view / click / cart / fav / buy
  track(type, pid) {
    const id = pid || this.data.id;
    if (!id) return;
    api.trackEvent({ pid: id, type: type }).catch(() => {});
  },

  // 拉取会员信息以展示会员价（best-effort）
  loadMembership() {
    const self = this;
    api.getMembership()
      .then((info) => { self.setData({ membership: info || null }, () => self.render()); })
      .catch(() => { self.setData({ membership: null }); });
  },

  onShow() {
    this._pageVisible = true;
    if (this.data.product) {
      this.refreshFav();
      this.refreshCartCount();
      this.loadRelatedIfEnabled();
      this.render();
    }
    this.syncAutoplay();
  },

  onHide() {
    this._pageVisible = false;
    // 退出详情页即恢复自动滑动（下次进入时生效）
    this._galleryUserPaused = false;
    this.pauseGalleryVideo();
    this.syncAutoplay();
  },

  onUnload() {
    this._galleryUserPaused = false;
    clearTimeout(this._galleryResumeTimer);
  },

  // 轮播切换：更新指示点（框架尺寸固定，不做高度动画）；离开视频时暂停播放
  onGalleryChange(e) {
    const current = Number((e.detail && e.detail.current) || 0);
    this.setData({ slideIndex: current }, () => {
      const videoIndex = this.videoSlideIndex();
      if (videoIndex >= 0 && current !== videoIndex) this.pauseGalleryVideo();
      this.syncAutoplay({ index: current });
    });
  },

  // 自动滚动开关：多屏且当前不是视频、页面可见、用户未在触摸、用户未点击暂停时开启；
  // 视频屏（让用户看完）、触摸中（避免干扰手势）、页面隐藏、用户点击暂停时关闭。
  syncAutoplay(opts) {
    const options = opts || {};
    const slides = this.data.slides || [];
    const index = options.index !== undefined ? options.index : this.data.slideIndex;
    const current = slides[index];
    const on = slides.length > 1
      && this._pageVisible !== false
      && !this._galleryTouching
      && !this._galleryUserPaused
      && !!current
      && current.type !== 'video';
    if (this.data.autoplay !== on) this.setData({ autoplay: on });
  },

  // 用户点击轮播图后切换为手动滑动，暂停自动播放；退出详情页时由 onHide/onUnload 恢复
  onGalleryTap() {
    this._galleryUserPaused = true;
    this.syncAutoplay();
  },

  onGalleryTouchStart() {
    clearTimeout(this._galleryResumeTimer);
    this._galleryTouching = true;
    this.syncAutoplay();
  },

  onGalleryTouchEnd() {
    const self = this;
    clearTimeout(this._galleryResumeTimer);
    // 保持“手势中”标记直到惯性滑动稳定，避免 change 事件提前恢复自动播放、打断切换动画
    this._galleryResumeTimer = setTimeout(function () {
      self._galleryTouching = false;
      self.syncAutoplay();
    }, 600);
  },

  videoSlideIndex() {
    const list = this.data.slides || [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].type === 'video') return i;
    }
    return -1;
  },

  pauseGalleryVideo() {
    if (this.videoSlideIndex() < 0) return;
    try {
      wx.createVideoContext('galleryVideo', this).pause();
    } catch (e) {
      // 视频还没创建（或基础库不支持）时忽略
    }
  },

  // 自绘控制层状态归零（切换商品 / 空态时调用）
  resetVideoState() {
    this._videoDuration = 0;
    this._videoPercent = 0;
    this._videoTick = 0;
    return {
      videoPlaying: false,
      videoTimeText: '00:00',
      videoDurationText: '00:00',
      videoPercent: 0
    };
  },

  onVideoPlay() {
    this.setData({ videoPlaying: true });
  },

  onVideoPause() {
    this.setData({ videoPlaying: false });
  },

  // 元数据就绪：拿到总时长，先填上右侧总时长
  onVideoLoadedMeta(e) {
    const dur = Number((e.detail && e.detail.duration) || 0);
    if (!dur || dur === this._videoDuration) return;
    this._videoDuration = dur;
    this.setData({ videoDurationText: fmtTime(dur) });
  },

  // 播放进度：按「整秒 + 进度变化 ≥ 1%」节流，避免高频 setData
  onVideoTimeUpdate(e) {
    const info = e.detail || {};
    const cur = Number(info.currentTime) || 0;
    const dur = Number(info.duration) || this._videoDuration || 0;
    if (dur && dur !== this._videoDuration) this._videoDuration = dur;
    const percent = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
    const tick = Math.floor(cur);
    if (tick === this._videoTick && Math.abs(percent - (this._videoPercent || 0)) < 1) return;
    this._videoTick = tick;
    this._videoPercent = percent;
    this.setData({
      videoTimeText: fmtTime(cur),
      videoDurationText: fmtTime(dur),
      videoPercent: percent
    });
  },

  // 播放 / 暂停（中央按钮与底部按钮共用）
  onVideoToggle() {
    const playing = this.data.videoPlaying;
    try {
      const ctx = wx.createVideoContext('galleryVideo', this);
      if (playing) ctx.pause(); else ctx.play();
    } catch (e) {}
    // play/pause 事件回调有延迟，这里先翻转状态，保证点击有反馈
    this.setData({ videoPlaying: !playing });
  },

  // 点击进度条跳转：按点击位置换算播放比例
  onVideoSeek(e) {
    const dur = this._videoDuration || 0;
    if (!dur) return;
    const touch = (e.changedTouches && e.changedTouches[0])
      || (e.touches && e.touches[0]) || {};
    const x = touch.pageX !== undefined ? touch.pageX : (e.detail && e.detail.x);
    if (x === undefined) return;
    const self = this;
    wx.createSelectorQuery().in(this)
      .select('.gallery-video-track')
      .boundingClientRect(function (rect) {
        if (!rect || !rect.width) return;
        const ratio = Math.min(1, Math.max(0, (x - rect.left) / rect.width));
        const target = dur * ratio;
        try { wx.createVideoContext('galleryVideo', self).seek(target); } catch (err) {}
        self._videoTick = Math.floor(target);
        self._videoPercent = ratio * 100;
        self.setData({ videoTimeText: fmtTime(target), videoPercent: ratio * 100 });
      })
      .exec();
  },

  // 视频源加载失败（占位视频偶尔取不到）时退化为渐变卡片，避免整屏黑块
  onVideoError() {
    const p = this.data.product;
    const slides = (this.data.slides || []).map(function (s) {
      return s.type === 'video'
        ? {
          key: s.key, type: 'fb', grad: s.grad,
          emoji: (p && p.emoji) || '📦', caption: '商品视频加载失败'
        }
        : s;
    });
    this.setData({ slides: slides });
  },

  // 底部栏购物车角标：本地购物车件数合计（只做展示，失败不影响主流程）
  refreshCartCount() {
    let n = 0;
    try {
      (cart.getItems() || []).forEach(function (it) { n += Number(it.count) || 0; });
    } catch (e) {
      n = 0;
    }
    this.setData({ cartCount: n }, () => this.render());
  },

  // 拉取收藏状态（后端优先，失败回退本地）
  refreshFav() {
    const id = this.data.id;
    if (!id) return;
    api.checkFavorite(id)
      .then((res) => { this.setData({ favorite: !!(res && res.favorite) }); this.render(); })
      .catch(() => { this.setData({ favorite: favorite.isFav(id) }); this.render(); });
  },

  getSelectedVariant() {
    const p = this.data.product;
    return products.getVariant(p, this.data.variantName);
  },

  // 选择规格（SKU）
  onSelectVariant(params) {
    const name = params && params.name;
    if (!name) return;
    const v = products.getVariant(this.data.product, name);
    const stock = v ? v.stock : 1;
    let count = this.data.count;
    // 售罄时保持原数量（按钮置灰），其余情况约束在 [1, stock]
    if (stock > 0 && (count > stock || count < 1)) {
      count = Math.max(1, Math.min(stock, count));
    }
    this.setData({ variantName: name, count: count }, () => {
      this.render();
    });
  },

  // 数量步进（受库存上限约束，售罄时不再变化）
  onStep(params) {
    const delta = Number((params && params.delta) || 0);
    if (!delta) return;
    const v = this.getSelectedVariant();
    const stock = v ? v.stock : 1;
    const max = stock > 0 ? stock : this.data.count;
    const count = Math.min(max, Math.max(1, this.data.count + delta));
    this.setData({ count: count }, () => this.render());
  },

  // 收藏 / 取消收藏
  onToggleFav() {
    const id = this.data.id;
    const p = this.data.product;
    const payload = p ? {
      pid: id, name: p.name, emoji: p.emoji,
      price: products.getVariant(p, this.data.variantName).price,
      spec: this.getSelectedVariant().name
    } : { pid: id };
    const self = this;
    api.toggleFavorite(payload)
      .then((res) => {
        const on = res && res.favorite;
        self.setData({ favorite: !!on }, () => self.render());
        if (on) self.track('fav');
        wx.showToast({ title: on ? '已收藏' : '已取消收藏', icon: 'none' });
      })
      .catch(() => {
        favorite.toggle(id);
        self.setData({ favorite: favorite.isFav(id) }, () => self.render());
        wx.showToast({ title: favorite.isFav(id) ? '已收藏' : '已取消收藏', icon: 'none' });
      });
  },

  // 加入购物车：每种商品（同规格）仅添加一次，数量不限制（在购物车页用步进器调整）。
  // 不弹 toast：加购结果由底部角标体现，重复添加静默跳过。
  // 返回 true=新加入 / 'exists'=已在车内 / false=售罄或异常。
  addProductToCart(id, count) {
    const product = products.findProduct(id)
      || (this.data.product && this.data.product.id === id ? this.data.product : null);
    if (!product) return false;
    const variant = products.getVariant(product, this.data.variantName);
    if (!variant || variant.stock <= 0) return false;
    if (count > variant.stock) count = variant.stock;
    const item = {
      emoji: product.emoji,
      // 购物车条目展示商品封面图（normalizeBackend 已转成绝对地址）
      cover: product.cover || '',
      name: product.name,
      // 兜底规格的 spec 是说明文案，购物车里展示规格名更直观
      spec: variant.fallback ? variant.name : (variant.spec || variant.name),
      price: variant.price,
      count: count || 1,
      pid: product.id,
      variant: variant.name
    };
    let added;
    try {
      added = cart.addOnce(item);
    } catch (err) {
      console.error('[product-detail] 加购失败', err);
      return false;
    }
    if (!added) return 'exists';
    this.track('cart', id);
    this.refreshCartCount();
    return true;
  },

  // 底部「添加购物车」按钮：按当前选中规格与数量加购，不跳转页面
  onAddToCart() {
    this.addProductToCart(this.data.id, this.data.count);
  },

  promptLogin(content) {
    wx.showModal({
      title: '提示',
      content: content || '请先登录后再联系商家',
      confirmText: '去登录',
      cancelText: '取消',
      success: res => {
        if (res.confirm) wx.navigateTo({ url: '/pages/login/login' });
      }
    });
  },

  // 打开商家会话：优先复用已有会话 / 系统分配的客服会话；
  // 后端未配置客服（409）时降级为本地「商家」会话，避免直接报错
  resolveMerchantChat() {
    return api.getContacts()
      .then(data => {
        const list = (data && data.list) || [];
        for (let i = 0; i < list.length; i++) {
          if (/商家|客服/.test(list[i].name || '')) return list[i];
        }
        return null;
      })
      .catch(() => null)
      .then(existing => existing || api.createContact({ kind: 'service' })
        .catch(() => api.createContact({ name: '商家', avatar: '🏪', color: '#f8f5ec' })));
  },

  // 联系商家：进入会话，首次咨询时带上当前商品与规格作为开场白
  onContactMerchant() {
    const token = wx.getStorageSync('token') || '';
    if (!token) { this.promptLogin(); return; }
    const p = this.data.product;
    const variant = this.getSelectedVariant();
    const name = (p && p.name) || '商品';
    const spec = (variant && (variant.spec || variant.name)) || '';
    wx.showLoading({ title: '正在连接商家' });
    this.resolveMerchantChat()
      .then(chat => {
        if (!chat || !chat.id) throw new Error('会话创建失败');
        return api.getMessages(chat.id, 1).then(list => {
          if (list && list.length) return chat;
          return api.sendMessage(
            chat.id,
            '您好，我想咨询《' + name + '》' + (spec ? '（' + spec + '）' : '') + '相关问题。',
            'self'
          ).catch(() => ({})).then(() => chat);
        }).catch(() => chat);
      })
      .then(chat => {
        wx.hideLoading();
        wx.navigateTo({
          url: '/pages/chat/chat?id=' + encodeURIComponent(chat.id) +
            '&name=' + encodeURIComponent(chat.name || '商家')
        });
      })
      .catch(err => {
        wx.hideLoading();
        if (err && (err.statusCode === 401 || err.code === 401)) {
          wx.removeStorageSync('token');
          this.promptLogin('登录已失效，请重新登录后再联系商家');
          return;
        }
        wx.showToast({ title: (err && err.message) || '暂时无法联系商家', icon: 'none' });
      });
  },

  onBuyNow() {
    // 商品已在车内时不重复添加，但仍需进入购物车结算
    if (this.addProductToCart(this.data.id, this.data.count) !== false) {
      wx.switchTab({ url: '/pages/cart/cart' });
    }
  },

  render() { this.setData({ html: this.buildHtml() }); },

  // 运费说明文案（全店包邮）
  freightText() {
    return '包邮';
  },

  buildHtml() {
    const { d, t, e } = rich;
    const data = this.data;
    const p = data.product;
    if (!p) return this.buildEmpty();

    const variant = products.getVariant(p, data.variantName);
    const out = variant.stock <= 0;
    const low = !out && variant.low_stock_threshold && variant.stock <= variant.low_stock_threshold;
    const priceNum = variant.price;
    const fav = data.favorite;
    // 品牌：后端商品自带 brand 对象，本地兜底数据只有 brand_id
    const brand = (p.brand && p.brand.bid)
      ? p.brand
      : (p.brand_id ? products.getBrandById(p.brand_id) : null);

    // 会员价（按当前等级折扣率）
    let memberTag = '';
    const m = data.membership;
    if (m && m.tier && m.tier.discount_rate < 1 && hasPrice(priceNum)) {
      const memberPrice = Math.round(Number(priceNum) * m.tier.discount_rate * 100) / 100;
      memberTag = t('price-member', '会员 ¥' + memberPrice);
    }

    // ① 价格 / 标题 / 关键指标
    const info = d('info',
      d('price-row',
        d('price-wrap',
          d('price',
            hasPrice(priceNum)
              ? (t('price-symbol', '¥') + t('price-num', String(priceNum)))
              : t('price-tbd', '价格待定')
          ) + memberTag
        ) +
        (out ? t('chip-out', '已售罄') : (low ? t('chip-low', '仅剩 ' + variant.stock + ' 件') : ''))
      ) +
      d('info-name', p.name) +
      (p.spec ? d('info-sub', p.spec) : '') +
      (p.tag || brand
        ? d('info-tags',
          (p.tag ? t('tag', p.tag) : '') +
          (brand
            ? e('a', 'brand', (brand.logo || '🏷️') + ' ' + brand.name, '',
              { href: '/pages/brand-detail/brand-detail?bid=' + encodeURIComponent(brand.bid) })
            : '')
        )
        : '')
    );

    // ② 规格 / 数量 / 运费
    // 复合遮光布按米定制、柔性可擦粘贴白板按卷售卖，均没有固定数量，隐藏「数量」一栏
    const productName = String(p.name || '').trim();
    const isCompositeCloth = productName === '复合遮光布';
    const isWhiteboard = productName === '柔性可擦粘贴白板';
    const hideQuantity = isCompositeCloth || isWhiteboard;
    const specRows = d('spec-info',
      d('spec-row',
        t('spec-row-label', '规格') + t('spec-row-value',
          isCompositeCloth ? '幅宽0.5m，长度按米定制'
            : isWhiteboard ? '宽0.5m*长10m/卷'
              : '黑色，直径5cm圆形贴片')
      ) +
      (hideQuantity ? '' : d('spec-row',
        t('spec-row-label', '数量') + t('spec-row-value', '200片/盒')
      ))
    );
    const purchase = d('card',
      specRows +
      d('freight', this.freightText())
    );

    // ③ 商品介绍
    const intro = d('card', d('desc', p.desc || p.spec || '暂无商品介绍'));

    // ④ 相关推荐（受后台功能开关控制，默认关闭）
    let relatedBlock = '';
    if (data.relatedEnabled && data.related.length) {
      relatedBlock = sectionTitle('相关推荐') +
        d('rel-grid', data.related.map(function (r) {
          return e('a', 'rel',
            d('rel-top', t('rel-emoji', r.emoji || '📦') + t('rel-name', r.name)) +
            d('rel-price', priceLabel(r.price)) +
            (r.reason ? d('rel-reason', r.reason) : ''),
            '', { href: '/pages/product-detail/product-detail?id=' + encodeURIComponent(r.id) });
        }).join(''));
    }

    // ⑤ 底部操作栏：盒子用 div 布局，<a> 仅作绝对定位热区（见 .hit 说明）
    const cartCount = Number(data.cartCount) || 0;
    const badge = cartCount > 0
      ? t('badge', cartCount > 99 ? '99+' : String(cartCount), 'right:8px;')
      : '';
    const footer = d('footer',
      d(fav ? 'iitem-fav' : 'iitem',
        d(fav ? 'iitem-ico-on' : 'iitem-ico', fav ? '♥' : '♡') +
        d(fav ? 'iitem-label-on' : 'iitem-label', '收藏') +
        hitArea('action:onToggleFav')) +
      // 添加购物车：按当前规格与数量加购，角标仍展示购物车内件数
      d('iitem-cart',
        d('iitem-ico', '🛒') +
        d('iitem-cart-label', '添加购物车') +
        badge +
        hitArea('action:onAddToCart')) +
      d('btn-contact',
        '联系商家' + hitArea('action:onContactMerchant')) +
      d(out ? 'btn-buy-off' : 'btn-buy',
        (out ? '已售罄' : '立即购买') + hitArea('action:onBuyNow'))
    );

    return d('page',
      info +
      d('purchase-wrap', purchase) +
      sectionTitle('商品介绍') + intro +
      relatedBlock +
      footer
    );
  },

  buildEmpty() {
    const { d, t } = rich;
    return d('page',
      d('empty',
        t('empty-emoji', '🔍') + t('empty-text', '未找到该商品')
      )
    );
  }
});
