/**
 * 全局自动实时刷新引擎（无需手动下拉刷新）
 *
 * 实现方式：在 app.js 最顶部 install() 一次，劫持全局 Page()，
 * 对每个页面自动接管 onLoad / onShow / onHide / onUnload：
 *
 *   1) onLoad / onShow 期间（含其后 2s 异步窗口）记录页面自己调用的
 *      "数据加载方法"：load* / fetch* / reload / refresh* / sync* / query*，
 *      连同实参快照（只接受基本类型参数，分页类调用会被忽略）；
 *   2) 页面 onShow 后启动定时器，按固定间隔重放这些加载方法 →
 *      页面数据自动更新，无需用户手动刷新；
 *   3) onHide / onUnload / 小程序切后台时停止，避免无效请求与耗电；
 *   4) 重放前做安全判断：正在 loading、已上拉分页（data.page > 1）、
 *      上一次刷新未结束（静默期）都会跳过，保证不会打断用户操作；
 *   5) setData 去重：html 与当前完全一致时不再触发渲染，避免闪烁与无谓开销。
 *
 * 页面级定制（在 Page({...}) 里或本文件 PAGE_POLICY 中二选一）：
 *   liveRefresh: false                     // 关闭该页自动刷新
 *   liveRefresh: 8000                      // 自定义间隔（毫秒）
 *   liveRefresh: { interval, loaders }     // 只刷新指定方法（可带 interval）
 *   onLiveRefresh() { ... }                // 完全自定义一次刷新动作（优先生效）
 *
 * 全局可调：wx.setStorageSync('liveRefreshInterval', 8000)
 */

const DEFAULT_INTERVAL = 10000; // 默认 10s 一次
const MIN_INTERVAL = 2000;
const RECORD_WINDOW = 2000; // onLoad / onShow 之后的异步采样窗口
const BUSY_MS = 5000; // 单次刷新后的静默期，避免与自身请求并发
const SILENCE_MS = 1200; // 自动刷新期间抑制提示，尽量短以免吞掉用户主动操作的反馈

// 数据加载方法命名约定
const LOADER_RE = /^(load|fetch|reload|refresh|sync|query)([A-Z0-9_]|$)/i;
// 上拉加载更多类方法，绝不参与自动刷新
const PAGER_RE = /(More|Next|Prev)/i;

const LIFECYCLE_KEYS = { onLoad: 1, onShow: 1, onHide: 1, onUnload: 1 };

/**
 * 页面级策略
 *   false              → 不自动刷新
 *   { interval, loaders } → 自定义间隔 / 只刷新指定方法
 * 未列出的页面走默认策略（重放 onLoad / onShow 期间记录到的加载方法）。
 */
const PAGE_POLICY = {
  // 已有 WebSocket 实时通道，且存在输入框 / 草稿 / 消息滚动位置，轮询会打断输入
  'pages/chat/chat': false,
  // 管理端弹窗内有表单，onShow 自带 !popup 守卫，定时刷新会绕过该守卫
  'pages/admin/admin': false,
  // 发票页每次加载都会切回 loading 骨架，打断发票表单输入
  'pages/invoice/invoice': false,
  // 选择流程页面（选择收货地址 / 选择优惠券），列表重排会丢失当前选择
  'pages/address/address': false,
  'pages/coupon/coupon': false,
  // 个人资料页的 nickname 是可编辑输入框，刷新会把正在输入的内容覆盖掉
  'pages/profile/profile': false,

  // 购物车：只同步服务端条目，不重放 loadCart（避免重置积分抵扣 / 会员折扣开关）
  'pages/cart/cart': { loaders: ['loadCartItems'] },
  // 商品详情：只刷新价格 / 库存 / 收藏 / 评价，不重放 initProduct（避免重置已选规格）
  'pages/product-detail/product-detail': {
    loaders: ['loadProductInfo', 'refreshFav', 'refreshCartCount', 'loadReviews']
  },
  // 推荐流：按当前选中的 tab 刷新，避免被 loadTab(0) 拽回第一个 tab
  'pages/recommend/recommend': { loaders: ['loadCurrentTab'] },
  // 我的：只刷资料，避免重放其它加载逻辑
  'pages/mine/mine': { loaders: ['loadProfile'], interval: 15000 },
  // 首页：企业展示页为静态内容，无需轮询
  'pages/index/index': false
};

let installed = false;
let appHidden = false;
let silentUntil = 0;

function isSilent() {
  return Date.now() < silentUntil;
}

// 后台自动刷新失败时不应该打扰用户：静默期间吞掉 toast / loading
function installSilencer() {
  if (typeof wx === 'undefined' || wx.__lrSilenced) return;
  wx.__lrSilenced = true;
  ['showToast', 'showLoading'].forEach(function (name) {
    const raw = wx[name];
    if (typeof raw !== 'function') return;
    wx[name] = function () {
      if (isSilent()) return;
      return raw.apply(wx, arguments);
    };
  });
}

function globalObject() {
  if (typeof globalThis !== 'undefined') return globalThis;
  if (typeof global !== 'undefined') return global;
  return null;
}

function readInterval() {
  let ms = 0;
  try {
    ms = parseInt(wx.getStorageSync('liveRefreshInterval'), 10);
  } catch (e) {
    ms = 0;
  }
  return ms && ms >= MIN_INTERVAL ? ms : DEFAULT_INTERVAL;
}

function isPrimitive(v) {
  const t = typeof v;
  return t === 'string' || t === 'number' || t === 'boolean' || v === null || t === 'undefined';
}

// 只记录可安全重放的调用：纯基本类型参数，且不是“加载更多”
function isReplayable(name, args) {
  if (PAGER_RE.test(name)) return false;
  if (!args || !args.length) return true;
  for (let i = 0; i < args.length; i++) {
    if (!isPrimitive(args[i])) return false;
  }
  // loadXxx(false) 表示“加载下一页”，重放会无限翻页
  if (args[0] === false) return false;
  return true;
}

function remember(page, name, args) {
  if (!page.__lrLoaders) page.__lrLoaders = [];
  const list = page.__lrLoaders;
  const snapshot = Array.prototype.slice.call(args || []);
  for (let i = 0; i < list.length; i++) {
    if (list[i].name === name) {
      list[i] = { name: name, args: snapshot };
      return;
    }
  }
  list.push({ name: name, args: snapshot });
}

function beginRecordWindow(page) {
  if (!page) return;
  page.__lrRecording = true;
  clearTimeout(page.__lrRecordTimer);
  page.__lrRecordTimer = setTimeout(function () {
    page.__lrRecording = false;
  }, RECORD_WINDOW);
}

function endRecordWindow(page) {
  if (!page) return;
  page.__lrRecording = false;
  clearTimeout(page.__lrRecordTimer);
}

function routeOf(page) {
  if (!page) return '';
  return page.__lrRoute || page.route || '';
}

function pagePolicy(page) {
  const inline = page && page.__lrConfig;
  const route = routeOf(page);
  const policy = Object.prototype.hasOwnProperty.call(PAGE_POLICY, route) ? PAGE_POLICY[route] : undefined;
  const base = inline !== undefined ? inline : policy;

  if (base === false) return null;
  if (base && typeof base === 'object') {
    const interval = Math.max(MIN_INTERVAL, parseInt(base.interval, 10) || readInterval());
    return { interval: interval, loaders: Array.isArray(base.loaders) ? base.loaders : null };
  }
  if (typeof base === 'number' && base >= MIN_INTERVAL) {
    return { interval: base, loaders: policy && typeof policy === 'object' && Array.isArray(policy.loaders) ? policy.loaders : null };
  }
  if (policy && typeof policy === 'object') {
    return {
      interval: Math.max(MIN_INTERVAL, parseInt(policy.interval, 10) || readInterval()),
      loaders: Array.isArray(policy.loaders) ? policy.loaders : null
    };
  }
  return { interval: readInterval(), loaders: null };
}

// 只有栈顶（用户正在看的）页面才刷新
function isTopPage(page) {
  try {
    const stack = getCurrentPages() || [];
    if (!stack.length) return true;
    return stack[stack.length - 1] === page;
  } catch (e) {
    return true;
  }
}

// 定时刷新时跳过会让内容“倒退”的场景
function shouldSkip(page) {
  if (!page || !page.__lrActive) return true;
  if (appHidden) return true;
  if (!isTopPage(page)) return true;
  const data = page.data || {};
  if (data.loading) return true; // 上一轮请求还没回来
  if (data.needLogin) return true; // 未登录态页面无需轮询
  if (typeof data.page === 'number' && data.page > 1) return true; // 已上拉分页，重置会丢内容
  if (page.__lrBusyUntil && Date.now() < page.__lrBusyUntil) return true;
  return false;
}

// html 完全相同时不再触发渲染，避免闪烁
function installSetDataGuard(page) {
  if (!page || page.__lrSetDataPatched || typeof page.setData !== 'function') return;
  page.__lrSetDataPatched = true;
  const rawSetData = page.setData;
  page.setData = function (payload, cb) {
    try {
      if (payload && typeof payload === 'object' && typeof payload.html === 'string') {
        const keys = Object.keys(payload);
        if (keys.length === 1 && payload.html === this.data.html) {
          if (typeof cb === 'function') cb.call(this);
          return;
        }
      }
    } catch (e) {}
    return rawSetData.apply(this, arguments);
  };
}

function runLoaders(page, names) {
  const calls = names
    ? names.map(function (n) { return { name: n, args: [] }; })
    : (page.__lrLoaders || []);
  let fired = 0;
  for (let i = 0; i < calls.length; i++) {
    const call = calls[i];
    const fn = page[call.name];
    if (typeof fn !== 'function') continue;
    fired++;
    try {
      fn.apply(page, call.args || []);
    } catch (e) {
      console.warn('[liveRefresh] ' + call.name + ' 刷新失败', e);
    }
  }
  return fired;
}

function tick(page) {
  if (shouldSkip(page)) return false;

  const custom = typeof page.onLiveRefresh === 'function';
  const policy = page.__lrPolicy || pagePolicy(page);
  const names = policy && policy.loaders;
  const recorded = page.__lrLoaders || [];
  if (!custom && !(names && names.length) && !recorded.length) return false;

  page.__lrBusyUntil = Date.now() + BUSY_MS;

  if (custom) {
    try {
      page.onLiveRefresh();
      return true;
    } catch (e) {
      console.warn('[liveRefresh] onLiveRefresh 失败', e);
      return false;
    }
  }
  const fired = runLoaders(page, names);
  // 只有确实触发了后台刷新才进入静默期，避免无刷新时白吞用户提示
  if (fired > 0) silentUntil = Date.now() + SILENCE_MS;
  return fired > 0;
}

function startTimer(page) {
  stopTimer(page);
  const policy = pagePolicy(page);
  if (!policy) return;
  page.__lrPolicy = policy;
  page.__lrActive = true;
  page.__lrBusyUntil = 0;
  page.__lrTimer = setInterval(function () {
    tick(page);
  }, policy.interval);
}

function stopTimer(page) {
  if (!page) return;
  page.__lrActive = false;
  if (page.__lrTimer) {
    clearInterval(page.__lrTimer);
    page.__lrTimer = null;
  }
}

function decorate(options) {
  if (!options || options.__lrDecorated) return options;
  options.__lrDecorated = true;

  const raw = {
    onLoad: options.onLoad,
    onShow: options.onShow,
    onHide: options.onHide,
    onUnload: options.onUnload
  };

  // 记录数据加载方法的调用（只包装命名符合约定的方法，其他方法保持原样）
  Object.keys(options).forEach(function (key) {
    if (LIFECYCLE_KEYS[key] || key === 'data') return;
    const fn = options[key];
    if (typeof fn !== 'function' || !LOADER_RE.test(key)) return;
    options[key] = function () {
      try {
        return fn.apply(this, arguments);
      } finally {
        if (this && this.__lrRecording && isReplayable(key, arguments)) {
          remember(this, key, arguments);
        }
      }
    };
  });

  options.onLoad = function () {
    installSetDataGuard(this);
    this.__lrRoute = this.route || '';
    this.__lrConfig = options.liveRefresh;
    this.__lrLoaders = [];
    this.__lrActive = false;
    beginRecordWindow(this);
    return raw.onLoad ? raw.onLoad.apply(this, arguments) : undefined;
  };

  options.onShow = function () {
    installSetDataGuard(this);
    if (!this.__lrRoute) this.__lrRoute = this.route || '';
    beginRecordWindow(this);
    const ret = raw.onShow ? raw.onShow.apply(this, arguments) : undefined;
    startTimer(this);
    return ret;
  };

  options.onHide = function () {
    endRecordWindow(this);
    stopTimer(this);
    return raw.onHide ? raw.onHide.apply(this, arguments) : undefined;
  };

  options.onUnload = function () {
    endRecordWindow(this);
    stopTimer(this);
    return raw.onUnload ? raw.onUnload.apply(this, arguments) : undefined;
  };

  return options;
}

function install() {
  if (installed) return true;
  const g = globalObject();
  const rawPage = (g && typeof g.Page === 'function' && g.Page) || (typeof Page === 'function' ? Page : null);
  if (!rawPage) return false;

  const patched = function (options) {
    try {
      decorate(options);
    } catch (e) {
      console.warn('[liveRefresh] 页面包装失败', e);
    }
    return rawPage(options);
  };
  // 透传 Page 上的静态属性（如有）
  Object.keys(rawPage).forEach(function (k) {
    try {
      patched[k] = rawPage[k];
    } catch (e) {}
  });

  let patchedOK = false;
  try {
    if (g && typeof g.Page === 'function') {
      g.Page = patched;
      patchedOK = true;
    }
  } catch (e) {}
  if (!patchedOK) {
    try {
      Page = patched;
      patchedOK = true;
    } catch (e2) {}
  }
  installed = patchedOK;
  if (!patchedOK) return false;

  // 小程序切后台时暂停刷新；回前台立即刷新当前页一次
  try {
    if (wx.onAppHide) wx.onAppHide(function () { appHidden = true; });
    if (wx.onAppShow) {
      wx.onAppShow(function () {
        appHidden = false;
        try {
          const stack = getCurrentPages() || [];
          const page = stack[stack.length - 1];
          if (page && page.__lrActive) {
            page.__lrBusyUntil = 0;
            tick(page);
          }
        } catch (e) {}
      });
    }
    installSilencer();
  } catch (e) {}

  return true;
}

// 立即刷新某个页面（不传则取当前栈顶页面），可忽略“上一次刷新未结束”的静默期
function refreshNow(page) {
  let target = page;
  if (!target && typeof getCurrentPages === 'function') {
    const stack = getCurrentPages() || [];
    target = stack[stack.length - 1];
  }
  if (!target) return false;
  const policy = target.__lrPolicy || pagePolicy(target);
  if (!policy) return false;
  target.__lrBusyUntil = 0;
  const fired = runLoaders(target, policy.loaders);
  if (fired > 0) target.__lrBusyUntil = Date.now() + BUSY_MS;
  return fired > 0;
}

module.exports = {
  install,
  refreshNow,
  startTimer,
  stopTimer,
  PAGE_POLICY,
  DEFAULT_INTERVAL
};
