// 后端接口封装：server/contact/app.py
//
// 端口 / 路由集中配置在 miniapp/config.js（前端运行期）与 miniapp/config.json（后端 / 网关）两处：
//   backend.ports.*      各微服务端口
//   backend.bindHost     后端服务监听地址（默认 0.0.0.0，便于真机 / 局域网访问）
// 主机 IP 不再需要手改：server/start_all.ps1 启动时会自动探测本机 IP 并写入配置；
// 运行时 utils/host.js 还会自适应探测可用主机（开发者工具优先 127.0.0.1），请求失败会重新探测。
// 调试前置条件：
// 1) 启动后端：执行 server/start_all.ps1（会自动启动全部服务并同步 IP）
// 2) 开发者工具「详情 → 本地设置」勾选：不校验合法域名、web-view、TLS 版本以及 HTTPS 证书
// 3) 真机预览需手机与电脑在同一局域网，并在微信「开发调试」中开启调试
const CFG = require('../config');
const FE = CFG.frontend;
const BE = CFG.backend;
// 运行时自适应主机解析（探测可用主机，避免写死 IP）
const host = require('./host');

// 统一网关地址：所有微服务都挂在 gatewayPort(5000) 下，按路径前缀区分（见 server/gateway/app.py）。
// 主机名由 utils/host.js 在运行时探测确定，这里只负责拼接。
function gatewayBase() {
  return FE.httpProtocol + '://' + host.getResolvedHost() + ':' + BE.gatewayPort;
}

let DEFAULT_BASE_URL = gatewayBase() + '/contact';
const BASE_URL_KEY = 'apiBaseUrl';

// 用户资料服务（server/profile）
let DEFAULT_PROFILE_BASE_URL = gatewayBase() + '/profile';
const PROFILE_BASE_URL_KEY = 'apiProfileBaseUrl';

// 购物车服务（server/shopping cart）
let DEFAULT_CART_BASE_URL = gatewayBase() + '/cart';
const CART_BASE_URL_KEY = 'apiCartBaseUrl';

// 身份认证服务（server/authentication）
let DEFAULT_AUTH_BASE_URL = gatewayBase() + '/auth';
const AUTH_BASE_URL_KEY = 'apiAuthBaseUrl';

// 管理员 / 成员管理服务（server/manager）
let DEFAULT_MANAGER_BASE_URL = gatewayBase() + '/manager';
const MANAGER_BASE_URL_KEY = 'apiManagerBaseUrl';

// 发布内容服务（server/publish）
let DEFAULT_PUBLISH_BASE_URL = gatewayBase() + '/publish';
const PUBLISH_BASE_URL_KEY = 'apiPublishBaseUrl';

// 订单 / 支付服务（server/order）
let DEFAULT_ORDER_BASE_URL = gatewayBase() + '/order';
const ORDER_BASE_URL_KEY = 'apiOrderBaseUrl';

// 商品 / 目录服务（server/product）
let DEFAULT_PRODUCT_BASE_URL = gatewayBase() + '/product';
const PRODUCT_BASE_URL_KEY = 'apiProductBaseUrl';

// 收货地址服务（server/address）
let DEFAULT_ADDRESS_BASE_URL = gatewayBase() + '/address';
const ADDRESS_BASE_URL_KEY = 'apiAddressBaseUrl';

// 商品收藏服务（server/favorite）
let DEFAULT_FAVORITE_BASE_URL = gatewayBase() + '/favorite';
const FAVORITE_BASE_URL_KEY = 'apiFavoriteBaseUrl';

// 商品评价服务（server/review）
let DEFAULT_REVIEW_BASE_URL = gatewayBase() + '/review';
const REVIEW_BASE_URL_KEY = 'apiReviewBaseUrl';

// 优惠券 / 促销引擎（server/coupon）
let DEFAULT_COUPON_BASE_URL = gatewayBase() + '/coupon';
const COUPON_BASE_URL_KEY = 'apiCouponBaseUrl';

// 会员 / 成长值 / 积分（server/membership）
let DEFAULT_MEMBERSHIP_BASE_URL = gatewayBase() + '/membership';
const MEMBERSHIP_BASE_URL_KEY = 'apiMembershipBaseUrl';

// 运费体系（server/freight）
let DEFAULT_FREIGHT_BASE_URL = gatewayBase() + '/freight';
const FREIGHT_BASE_URL_KEY = 'apiFreightBaseUrl';

// UGC 商品社区（server/community）
let DEFAULT_COMMUNITY_BASE_URL = gatewayBase() + '/community';
const COMMUNITY_BASE_URL_KEY = 'apiCommunityBaseUrl';

// 推荐引擎（server/recommend）
let DEFAULT_RECOMMEND_BASE_URL = gatewayBase() + '/recommend';
const RECOMMEND_BASE_URL_KEY = 'apiRecommendBaseUrl';

// 秒杀（server/seckill）
let DEFAULT_SECKILL_BASE_URL = gatewayBase() + '/seckill';
const SECKILL_BASE_URL_KEY = 'apiSeckillBaseUrl';

// 拼团（server/groupbuy）
let DEFAULT_GROUPBUY_BASE_URL = gatewayBase() + '/groupbuy';
const GROUPBUY_BASE_URL_KEY = 'apiGroupbuyBaseUrl';

// 分销（server/distribution）
let DEFAULT_DISTRIBUTION_BASE_URL = gatewayBase() + '/distribution';
const DISTRIBUTION_BASE_URL_KEY = 'apiDistributionBaseUrl';

// 直播（server/live）
let DEFAULT_LIVE_BASE_URL = gatewayBase() + '/live';
const LIVE_BASE_URL_KEY = 'apiLiveBaseUrl';

// 贡献星盘（server/contribution）
let DEFAULT_CONTRIBUTION_BASE_URL = gatewayBase() + '/contribution';
const CONTRIBUTION_BASE_URL_KEY = 'apiContributionBaseUrl';

// 功能开关（server/featureflag）：0 关闭 / 1 开启
let DEFAULT_FEATUREFLAG_BASE_URL = gatewayBase() + '/featureflag';
const FEATUREFLAG_BASE_URL_KEY = 'apiFeatureflagBaseUrl';

// 站内通知（server/notification）
let DEFAULT_NOTIFICATION_BASE_URL = gatewayBase() + '/notification';
const NOTIFICATION_BASE_URL_KEY = 'apiNotificationBaseUrl';

// 聊天 WebSocket（经网关 /contact 转发到 server/contact；协议 ws，路径 /ws/chat）
let DEFAULT_WS_BASE_URL = FE.wsProtocol + '://' + host.getResolvedHost() + ':' + BE.gatewayPort + '/contact';
const WS_BASE_URL_KEY = 'apiWsBaseUrl';

// 主机解析完成后刷新所有默认地址（首次请求前调用 ensureHost）
function rebuildDefaults() {
  const gw = gatewayBase();
  DEFAULT_BASE_URL = gw + '/contact';
  DEFAULT_PROFILE_BASE_URL = gw + '/profile';
  DEFAULT_CART_BASE_URL = gw + '/cart';
  DEFAULT_AUTH_BASE_URL = gw + '/auth';
  DEFAULT_MANAGER_BASE_URL = gw + '/manager';
  DEFAULT_PUBLISH_BASE_URL = gw + '/publish';
  DEFAULT_ORDER_BASE_URL = gw + '/order';
  DEFAULT_PRODUCT_BASE_URL = gw + '/product';
  DEFAULT_ADDRESS_BASE_URL = gw + '/address';
  DEFAULT_FAVORITE_BASE_URL = gw + '/favorite';
  DEFAULT_REVIEW_BASE_URL = gw + '/review';
  DEFAULT_COUPON_BASE_URL = gw + '/coupon';
  DEFAULT_MEMBERSHIP_BASE_URL = gw + '/membership';
  DEFAULT_FREIGHT_BASE_URL = gw + '/freight';
  DEFAULT_COMMUNITY_BASE_URL = gw + '/community';
  DEFAULT_RECOMMEND_BASE_URL = gw + '/recommend';
  DEFAULT_SECKILL_BASE_URL = gw + '/seckill';
  DEFAULT_GROUPBUY_BASE_URL = gw + '/groupbuy';
  DEFAULT_DISTRIBUTION_BASE_URL = gw + '/distribution';
  DEFAULT_LIVE_BASE_URL = gw + '/live';
  DEFAULT_CONTRIBUTION_BASE_URL = gw + '/contribution';
  DEFAULT_FEATUREFLAG_BASE_URL = gw + '/featureflag';
  DEFAULT_NOTIFICATION_BASE_URL = gw + '/notification';
  DEFAULT_WS_BASE_URL = FE.wsProtocol + '://' + host.getResolvedHost() + ':' + BE.gatewayPort + '/contact';
}

// 确保主机已解析，并同步刷新各服务默认地址
async function ensureHost() {
  try {
    await host.ensure();
  } catch (e) {}
  rebuildDefaults();
}

// 请求失败时清空主机缓存，下次请求重新探测（IP 变化自愈）
function invalidateHost() {
  host.invalidate();
}

// 把后端返回的相对路径（如 /community/uploads/xx）补全为可访问的绝对地址，
// 使用当前自适应解析到的主机，避免图片等静态资源因 IP 变化而失效。
function absoluteUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//.test(path)) return path;
  const p = path.charAt(0) === '/' ? path : '/' + path;
  return gatewayBase() + p;
}

function getBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.apiBase) || '';
  }
  return (custom || DEFAULT_BASE_URL).replace(/\/$/, '');
}

function getProfileBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(PROFILE_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.profileApiBase) || '';
  }
  return (custom || DEFAULT_PROFILE_BASE_URL).replace(/\/$/, '');
}

function getCartBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(CART_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.cartApiBase) || '';
  }
  return (custom || DEFAULT_CART_BASE_URL).replace(/\/$/, '');
}

function getAuthBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(AUTH_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.authApiBase) || '';
  }
  return (custom || DEFAULT_AUTH_BASE_URL).replace(/\/$/, '');
}

function getManagerBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(MANAGER_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.managerApiBase) || '';
  }
  return (custom || DEFAULT_MANAGER_BASE_URL).replace(/\/$/, '');
}

function getPublishBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(PUBLISH_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.publishApiBase) || '';
  }
  return (custom || DEFAULT_PUBLISH_BASE_URL).replace(/\/$/, '');
}

function getOrderBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(ORDER_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.orderApiBase) || '';
  }
  return (custom || DEFAULT_ORDER_BASE_URL).replace(/\/$/, '');
}

function getProductBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(PRODUCT_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.productApiBase) || '';
  }
  return (custom || DEFAULT_PRODUCT_BASE_URL).replace(/\/$/, '');
}

function getAddressBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(ADDRESS_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.addressApiBase) || '';
  }
  return (custom || DEFAULT_ADDRESS_BASE_URL).replace(/\/$/, '');
}

function getFavoriteBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(FAVORITE_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.favoriteApiBase) || '';
  }
  return (custom || DEFAULT_FAVORITE_BASE_URL).replace(/\/$/, '');
}

function getReviewBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(REVIEW_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.reviewApiBase) || '';
  }
  return (custom || DEFAULT_REVIEW_BASE_URL).replace(/\/$/, '');
}

function getCouponBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(COUPON_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.couponApiBase) || '';
  }
  return (custom || DEFAULT_COUPON_BASE_URL).replace(/\/$/, '');
}

function getMembershipBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(MEMBERSHIP_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.membershipApiBase) || '';
  }
  return (custom || DEFAULT_MEMBERSHIP_BASE_URL).replace(/\/$/, '');
}

function getFreightBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(FREIGHT_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.freightApiBase) || '';
  }
  return (custom || DEFAULT_FREIGHT_BASE_URL).replace(/\/$/, '');
}

function getCommunityBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(COMMUNITY_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.communityApiBase) || '';
  }
  return (custom || DEFAULT_COMMUNITY_BASE_URL).replace(/\/$/, '');
}

function getRecommendBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(RECOMMEND_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.recommendApiBase) || '';
  }
  return (custom || DEFAULT_RECOMMEND_BASE_URL).replace(/\/$/, '');
}

function getSeckillBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(SECKILL_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.seckillApiBase) || '';
  }
  return (custom || DEFAULT_SECKILL_BASE_URL).replace(/\/$/, '');
}

function getGroupbuyBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(GROUPBUY_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.groupbuyApiBase) || '';
  }
  return (custom || DEFAULT_GROUPBUY_BASE_URL).replace(/\/$/, '');
}

function getDistributionBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(DISTRIBUTION_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.distributionApiBase) || '';
  }
  return (custom || DEFAULT_DISTRIBUTION_BASE_URL).replace(/\/$/, '');
}

function getLiveBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(LIVE_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.liveApiBase) || '';
  }
  return (custom || DEFAULT_LIVE_BASE_URL).replace(/\/$/, '');
}

function getContributionBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(CONTRIBUTION_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.contributionApiBase) || '';
  }
  return (custom || DEFAULT_CONTRIBUTION_BASE_URL).replace(/\/$/, '');
}

function getNotificationBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(NOTIFICATION_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.notificationApiBase) || '';
  }
  return (custom || DEFAULT_NOTIFICATION_BASE_URL).replace(/\/$/, '');
}

function getWsBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(WS_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.wsApiBase) || '';
  }
  return (custom || DEFAULT_WS_BASE_URL).replace(/\/$/, '');
}

function setWsBaseUrl(url) {
  const value = (url || '').trim().replace(/\/$/, '');
  wx.setStorageSync(WS_BASE_URL_KEY, value || DEFAULT_WS_BASE_URL);
  return value || DEFAULT_WS_BASE_URL;
}

function setBaseUrl(url) {
  const value = (url || '').trim().replace(/\/$/, '');
  wx.setStorageSync(BASE_URL_KEY, value || DEFAULT_BASE_URL);
  return value || DEFAULT_BASE_URL;
}

function friendlyError(err, url) {
  const raw = (err && err.errMsg) || '';
  let tip = '无法连接 ' + url;
  if (raw.indexOf('url not in domain list') >= 0 || raw.indexOf('不在以下 request 合法域名列表') >= 0) {
    tip += '｜请在「详情-本地设置」勾选“不校验合法域名”';
  } else if (raw.indexOf('request:fail') >= 0 || raw.indexOf('request:ok') === -1) {
    tip += '｜请确认后端已启动，且手机与电脑处于同一局域网';
  }
  if (raw) tip += '（' + raw + '）';
  return new Error(tip);
}

async function request(method, path, data, base, authToken) {
  // 先确保主机已解析（首次会自适应探测），再把 URL 主机部分统一指向可用主机
  await ensureHost();
  const root = (base || getBaseUrl()).replace(/\/$/, '');
  const url = host.rewrite(root + path);
  const header = { 'content-type': 'application/json' };
  if (authToken) {
    header['Authorization'] = 'Bearer ' + authToken;
  }
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method,
      data: data || {},
      header,
      timeout: 10000,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          const body = res.data || {};
          if (body.code === 0) {
            resolve(body.data);
          } else {
            const e = new Error(body.message || '请求失败');
            e.statusCode = body.code || res.statusCode;
            reject(e);
          }
        } else {
          const body = res.data || {};
          if (res.statusCode === 401) {
            try {
              wx.removeStorageSync('token');
              wx.removeStorageSync('user');
            } catch (e2) {}
          }
          const e = new Error(
            res.statusCode === 401
              ? (body.message || '登录已失效，请重新登录')
              : '服务异常 HTTP ' + res.statusCode + '（' + url + '）'
          );
          e.statusCode = res.statusCode;
          reject(e);
        }
      },
      fail(err) {
        console.error('[api]', method, url, err);
        invalidateHost();
        reject(friendlyError(err, url));
      }
    });
  });
}

// ----------------------- 商品 / 目录（server/product） -----------------------
function productPing() {
  return request('GET', '/api/health', null, getProductBaseUrl());
}

// 商品列表：{ category, keyword, featured, page, limit }
function getProducts(params) {
  params = params || {};
  return request('GET', '/api/products', params, getProductBaseUrl());
}

// 分类列表（含数量）
function getCategories() {
  return request('GET', '/api/categories', null, getProductBaseUrl());
}

// 品牌列表（含商品数量，品牌专区）
function getBrands() {
  return request('GET', '/api/brands', null, getProductBaseUrl());
}

// 品牌详情（含商品数量）
function getBrand(bid) {
  return request('GET', '/api/brands/' + encodeURIComponent(bid), null, getProductBaseUrl());
}

// 新增品牌（管理端）：{ name, logo?, slogan?, intro?, bid? }
function createBrand(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/brands', data || {}, getProductBaseUrl(), token);
}

// 更新品牌（管理端）：{ name?, logo?, slogan?, intro? }
function updateBrand(bid, data) {
  const token = wx.getStorageSync('token') || '';
  return request('PUT', '/api/brands/' + encodeURIComponent(bid), data || {}, getProductBaseUrl(), token);
}

// 删除品牌（管理端）
function deleteBrand(bid) {
  const token = wx.getStorageSync('token') || '';
  return request('DELETE', '/api/brands/' + encodeURIComponent(bid), null, getProductBaseUrl(), token);
}

// 商品详情
function getProduct(pid) {
  return request('GET', '/api/products/' + encodeURIComponent(pid), null, getProductBaseUrl());
}

// 低库存 / 售罄预警列表（管理端）
function getLowStock() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/products/low-stock', null, getProductBaseUrl(), token);
}

// 指定 SKU 补货（管理端）：{ variant_name, count }
function restockProduct(pid, data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/products/' + encodeURIComponent(pid) + '/restock', data || {}, getProductBaseUrl(), token);
}

// ----------------------- 收货地址（server/address） -----------------------
function addressPing() {
  return request('GET', '/api/health', null, getAddressBaseUrl());
}

function getAddresses() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/addresses', null, getAddressBaseUrl(), token);
}

function addAddress(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/addresses', data || {}, getAddressBaseUrl(), token);
}

function updateAddress(id, data) {
  const token = wx.getStorageSync('token') || '';
  return request('PUT', '/api/addresses/' + id, data || {}, getAddressBaseUrl(), token);
}

function deleteAddress(id) {
  const token = wx.getStorageSync('token') || '';
  return request('DELETE', '/api/addresses/' + id, null, getAddressBaseUrl(), token);
}

function setDefaultAddress(id) {
  const token = wx.getStorageSync('token') || '';
  return request('PUT', '/api/addresses/' + id + '/default', null, getAddressBaseUrl(), token);
}

// ----------------------- 商品收藏（server/favorite） -----------------------
function favoritePing() {
  return request('GET', '/api/health', null, getFavoriteBaseUrl());
}

function getFavorites() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/favorites', null, getFavoriteBaseUrl(), token);
}

function checkFavorite(pid) {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/favorites/' + encodeURIComponent(pid) + '/check', null, getFavoriteBaseUrl(), token);
}

function addFavorite(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/favorites', data || {}, getFavoriteBaseUrl(), token);
}

function toggleFavorite(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/favorites/toggle', data || {}, getFavoriteBaseUrl(), token);
}

function removeFavorite(pid) {
  const token = wx.getStorageSync('token') || '';
  return request('DELETE', '/api/favorites/' + encodeURIComponent(pid), null, getFavoriteBaseUrl(), token);
}

// ----------------------- 商品评价（server/review） -----------------------
function reviewPing() {
  return request('GET', '/api/health', null, getReviewBaseUrl());
}

function getReviews(pid, page, limit) {
  const params = { pid: pid };
  if (page) params.page = page;
  if (limit) params.limit = limit;
  return request('GET', '/api/reviews', params, getReviewBaseUrl());
}

function getReviewStats(pid) {
  return request('GET', '/api/reviews/' + encodeURIComponent(pid) + '/stats', null, getReviewBaseUrl());
}

function getMyReviews() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/reviews/mine', null, getReviewBaseUrl(), token);
}

// 全部评价（管理端，可按商品 / 星级过滤）
function adminReviews(pid, rating) {
  const token = wx.getStorageSync('token') || '';
  let qs = '';
  const kv = [];
  if (pid) kv.push('pid=' + encodeURIComponent(pid));
  if (rating) kv.push('rating=' + encodeURIComponent(rating));
  if (kv.length) qs = '?' + kv.join('&');
  return request('GET', '/api/reviews/admin/all' + qs, null, getReviewBaseUrl(), token);
}

function addReview(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/reviews', data || {}, getReviewBaseUrl(), token);
}

// 商家 / 客服回复评价（管理端）：{ content }
function replyReview(rid, content) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/reviews/' + rid + '/reply', { content: content }, getReviewBaseUrl(), token);
}

// ----------------------- 优惠券 / 促销（server/coupon） -----------------------
function couponPing() {
  return request('GET', '/api/health', null, getCouponBaseUrl());
}

// 可领取的优惠券列表
function getCoupons() {
  return request('GET', '/api/coupons', null, getCouponBaseUrl());
}

// 领取优惠券：code
function claimCoupon(code) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/coupons/' + encodeURIComponent(code) + '/claim', null, getCouponBaseUrl(), token);
}

// 我的优惠券
function getMyCoupons() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/coupons/mine', null, getCouponBaseUrl(), token);
}

// 校验并计算优惠：{ code, amount } -> { valid, discount, title, reason }
function validateCoupon(code, amount) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/coupons/validate', { code: code, amount: amount }, getCouponBaseUrl(), token);
}

// 管理端创建优惠券：{ code, title, type, threshold, value, total, per_user }
function createCoupon(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/coupons', data || {}, getCouponBaseUrl(), token);
}

// ----------------------- 会员 / 成长值 / 积分（server/membership） -----------------------

// 服务自检
function membershipPing() {
  return request('GET', '/api/health', null, getMembershipBaseUrl());
}

// 等级阶梯（公开）
function getTiers() {
  return request('GET', '/api/membership/tiers', null, getMembershipBaseUrl());
}

// 我的会员信息：等级 / 成长值 / 积分 / 升级进度 / 兑换规则
function getMembership() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/membership/me', null, getMembershipBaseUrl(), token);
}

// 我的积分 / 成长值流水
function getPointsLog(limit) {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/membership/log', limit ? { limit } : {}, getMembershipBaseUrl(), token);
}

// ----------------------- 运费体系（server/freight） -----------------------

// 服务自检
function freightPing() {
  return request('GET', '/api/health', null, getFreightBaseUrl());
}

// 运费试算：{ province, city, address?, amount?, items:[{pid,count,price,weight}] }
// -> { freight, base, surcharge, free_shipping, threshold, gap, template_name, region }
function calcFreight(data) {
  return request('POST', '/api/freight/calc', data || {}, getFreightBaseUrl());
}

// 运费模板列表（管理端可见全部）
function getFreightTemplates() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/freight/templates', null, getFreightBaseUrl(), token);
}

function createFreightTemplate(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/freight/templates', data || {}, getFreightBaseUrl(), token);
}

function updateFreightTemplate(id, data) {
  const token = wx.getStorageSync('token') || '';
  return request('PUT', '/api/freight/templates/' + id, data || {}, getFreightBaseUrl(), token);
}

function deleteFreightTemplate(id) {
  const token = wx.getStorageSync('token') || '';
  return request('DELETE', '/api/freight/templates/' + id, null, getFreightBaseUrl(), token);
}

function getFreightRules(templateId) {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/freight/rules', templateId ? { template_id: templateId } : {}, getFreightBaseUrl(), token);
}

function createFreightRule(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/freight/rules', data || {}, getFreightBaseUrl(), token);
}

function updateFreightRule(id, data) {
  const token = wx.getStorageSync('token') || '';
  return request('PUT', '/api/freight/rules/' + id, data || {}, getFreightBaseUrl(), token);
}

function deleteFreightRule(id) {
  const token = wx.getStorageSync('token') || '';
  return request('DELETE', '/api/freight/rules/' + id, null, getFreightBaseUrl(), token);
}

// ----------------------- UGC 商品社区（server/community） -----------------------

function communityPing() {
  return request('GET', '/api/health', null, getCommunityBaseUrl());
}

// 上传晒单配图（base64）：{ data, filename } -> { url }
function uploadCommunityImage(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/community/upload', data || {}, getCommunityBaseUrl(), token);
}

// 晒单列表：{ topic, pid, author, sort: latest|hot, page, limit }
function listCommunityPosts(params) {
  return request('GET', '/api/community/posts', params || {}, getCommunityBaseUrl());
}

// 晒单详情
function getCommunityPost(id) {
  return request('GET', '/api/community/posts/' + id, null, getCommunityBaseUrl());
}

// 发布晒单：{ title, content, images, topics, pid, rating? }
function createCommunityPost(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/community/posts', data || {}, getCommunityBaseUrl(), token);
}

function deleteCommunityPost(id) {
  const token = wx.getStorageSync('token') || '';
  return request('DELETE', '/api/community/posts/' + id, null, getCommunityBaseUrl(), token);
}

// 点赞 / 取消点赞：-> { liked, like_count }
function toggleCommunityLike(id) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/community/posts/' + id + '/like', null, getCommunityBaseUrl(), token);
}

function listCommunityComments(id, limit) {
  return request('GET', '/api/community/posts/' + id + '/comments', limit ? { limit } : {}, getCommunityBaseUrl());
}

// 评论晒单：{ content, reply_to? }
function addCommunityComment(id, data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/community/posts/' + id + '/comments', data || {}, getCommunityBaseUrl(), token);
}

function deleteCommunityComment(id) {
  const token = wx.getStorageSync('token') || '';
  return request('DELETE', '/api/community/comments/' + id, null, getCommunityBaseUrl(), token);
}

// 热门话题：-> [{ name, count }]
function getCommunityTopics() {
  return request('GET', '/api/community/topics', null, getCommunityBaseUrl());
}

function getMyCommunityPosts() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/community/mine', null, getCommunityBaseUrl(), token);
}

// ----------------------- 推荐引擎（server/recommend） -----------------------

function recommendPing() {
  return request('GET', '/api/health', null, getRecommendBaseUrl());
}

// 行为埋点：{ pid, type: view|click|cart|fav|buy }
function trackEvent(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/recommend/events', data || {}, getRecommendBaseUrl(), token);
}

// 热门榜单
function getHotProducts(limit) {
  return request('GET', '/api/recommend/hot', limit ? { limit } : {}, getRecommendBaseUrl());
}

// 猜你喜欢（登录用户按行为个性化，未登录回落热门）
function getForYouProducts(limit) {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/recommend/for-you', limit ? { limit } : {}, getRecommendBaseUrl(), token);
}

// 相关推荐 / 看了又看
function getRelatedProducts(pid, limit) {
  return request('GET', '/api/recommend/related', { pid: pid, limit: limit || 6 }, getRecommendBaseUrl());
}

// 推荐页混合流：{ limit }
function getRecommendFeed(params) {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/recommend/feed', params || {}, getRecommendBaseUrl(), token);
}

// 推荐商品目录版本（轻量轮询用）：{ version, deleted, serverTime }
// since 传上次拿到的 version；后台删除商品后 version 递增，
// deleted 是自 since 起被删除的 pid 列表，推荐页据此立即隐藏这些商品。
function getRecommendCatalogVersion(since) {
  return request('GET', '/api/recommend/products/version',
    { since: since || 0, _t: Date.now() }, getRecommendBaseUrl());
}

// ----------------------- 高阶营销：秒杀（server/seckill） -----------------------

function seckillPing() {
  return request('GET', '/api/health', null, getSeckillBaseUrl());
}

// 活动列表：?status=active|upcoming|ended|paused
function getSeckillActivities(status) {
  const params = status ? { status: status } : {};
  return request('GET', '/api/seckill/activities', params, getSeckillBaseUrl());
}

function getSeckillActivity(id) {
  return request('GET', '/api/seckill/activities/' + id, null, getSeckillBaseUrl());
}

// 抢购：{ activity_id, count }
function grabSeckill(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/seckill/grab', data || {}, getSeckillBaseUrl(), token);
}

// 支付秒杀订单（模拟）：-> { id, status }
function paySeckill(id) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/seckill/orders/' + id + '/pay', null, getSeckillBaseUrl(), token);
}

function cancelSeckill(id) {
  const token = wx.getStorageSync('token') || '';
  return request('PUT', '/api/seckill/orders/' + id + '/cancel', null, getSeckillBaseUrl(), token);
}

function getMySeckill() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/seckill/my', null, getSeckillBaseUrl(), token);
}

// ----------------------- 高阶营销：拼团（server/groupbuy） -----------------------

function groupbuyPing() {
  return request('GET', '/api/health', null, getGroupbuyBaseUrl());
}

function getGroupbuyActivities(status) {
  const params = status ? { status: status } : {};
  return request('GET', '/api/groupbuy/activities', params, getGroupbuyBaseUrl());
}

function getGroupbuyActivity(id) {
  return request('GET', '/api/groupbuy/activities/' + id, null, getGroupbuyBaseUrl());
}

// 进行中的团列表：?activity_id=
function getGroupbuyGroups(activityId) {
  const params = activityId ? { activity_id: activityId } : {};
  return request('GET', '/api/groupbuy/groups', params, getGroupbuyBaseUrl());
}

// 开团：{ activity_id, count }
function openGroup(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/groupbuy/open', data || {}, getGroupbuyBaseUrl(), token);
}

// 参团：{ group_no, count }
function joinGroup(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/groupbuy/join', data || {}, getGroupbuyBaseUrl(), token);
}

function payGroup(id) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/groupbuy/orders/' + id + '/pay', null, getGroupbuyBaseUrl(), token);
}

function cancelGroup(id) {
  const token = wx.getStorageSync('token') || '';
  return request('PUT', '/api/groupbuy/orders/' + id + '/cancel', null, getGroupbuyBaseUrl(), token);
}

function getMyGroup() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/groupbuy/my', null, getGroupbuyBaseUrl(), token);
}

// ----------------------- 高阶营销：分销（server/distribution） -----------------------

function distributionPing() {
  return request('GET', '/api/health', null, getDistributionBaseUrl());
}

// 成为分销商：{ parent_code?, commission_rate? }
function registerDistributor(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/distribution/register', data || {}, getDistributionBaseUrl(), token);
}

// 我的分销中心：推广码 / 邀请数 / 佣金统计
function getDistributionMe() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/distribution/me', null, getDistributionBaseUrl(), token);
}

// 生成推广链接：{ pid }
function createDistributionLink(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/distribution/links', data || {}, getDistributionBaseUrl(), token);
}

function getDistributionLinks() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/distribution/links', null, getDistributionBaseUrl(), token);
}

// 记录一笔分销购买（买家身份）：{ code, pid, amount, order_no? }
function recordDistribution(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/distribution/record', data || {}, getDistributionBaseUrl(), token);
}

function getMyDistributionOrders() {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/distribution/orders', null, getDistributionBaseUrl(), token);
}

function adminDistributionOrders(status) {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/distribution/admin/orders' + (status ? ('?status=' + status) : ''), null, getDistributionBaseUrl(), token);
}

function settleDistribution(no) {
  const token = wx.getStorageSync('token') || '';
  return request('PUT', '/api/distribution/orders/' + encodeURIComponent(no) + '/settle', null, getDistributionBaseUrl(), token);
}

function cancelDistribution(no) {
  const token = wx.getStorageSync('token') || '';
  return request('PUT', '/api/distribution/orders/' + encodeURIComponent(no) + '/cancel', null, getDistributionBaseUrl(), token);
}

// ----------------------- 高阶营销：直播（server/live） -----------------------

function livePing() {
  return request('GET', '/api/health', null, getLiveBaseUrl());
}

function getLiveRooms(status) {
  const params = status ? { status: status } : {};
  return request('GET', '/api/live/rooms', params, getLiveBaseUrl());
}

function getLiveRoom(id) {
  return request('GET', '/api/live/rooms/' + id, null, getLiveBaseUrl());
}

function liveEnter(id) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/live/rooms/' + id + '/enter', null, getLiveBaseUrl(), token);
}

function liveLeave(id) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/live/rooms/' + id + '/leave', null, getLiveBaseUrl(), token);
}

// ----------------------- 贡献星盘（server/contribution） -----------------------

function contributionPing() {
  return request('GET', '/api/health', null, getContributionBaseUrl());
}

// 我的贡献热力图：?weeks=27 -> { weeks:[[0-4]*7], monthLabels, total, activeDays,
//   currentStreak, longestStreak, bestDay, sources, joinedAt, updatedAt }
function getContributionHeatmap(weeks) {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/contribution/heatmap', weeks ? { weeks } : {}, getContributionBaseUrl(), token);
}

// 只取统计摘要（不带网格）
function getContributionSummary(weeks) {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/contribution/summary', weeks ? { weeks } : {}, getContributionBaseUrl(), token);
}

// 记录一笔聚合不到的手工贡献：{ source?, ref?, weight?, occurred_on?, note? }
function recordContribution(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/contribution/record', data || {}, getContributionBaseUrl(), token);
}


// ----------------------- 功能开关（server/featureflag） -----------------------

function getFeatureflagBaseUrl() {
  let custom = '';
  try {
    custom = wx.getStorageSync(FEATUREFLAG_BASE_URL_KEY) || '';
  } catch (e) {
    custom = '';
  }
  if (!custom) {
    const app = typeof getApp === 'function' ? getApp() : null;
    custom = (app && app.globalData && app.globalData.featureflagApiBase) || '';
  }
  return (custom || DEFAULT_FEATUREFLAG_BASE_URL).replace(/\/$/, '');
}

function featureflagPing() {
  return request('GET', '/api/health', null, getFeatureflagBaseUrl());
}

// 读取功能开关：?group=home -> { group, flags: { 'home.nav': 1, ... } }（0 关闭 / 1 开启）
// 接口异常时返回 null，页面按「默认全开」兜底，避免配置服务不可用导致首页空白。
function getFeatureFlags(group) {
  return request('GET', '/api/flags', group ? { group: group } : {}, getFeatureflagBaseUrl())
    .catch(function () { return null; });
}

// ----------------------- 站内通知（server/notification） -----------------------

function notificationPing() {
  return request('GET', '/api/health', null, getNotificationBaseUrl());
}

// 我的通知：{ list: [{ id, kind, emoji, title, desc, link, read, time }], unread, total }
function getNotifications(limit) {
  const token = wx.getStorageSync('token') || '';
  return request('GET', '/api/notifications', limit ? { limit: limit } : {},
    getNotificationBaseUrl(), token);
}

// 标记已读：{ id } 标记单条 / { all: true } 全部已读 -> { unread }
function readNotifications(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/notifications/read', data || {}, getNotificationBaseUrl(), token);
}

// 推送通知：{ title, content?, kind?, emoji?, link?, to?, all? }（管理员可指定收件人或全员）
function publishNotification(data) {
  const token = wx.getStorageSync('token') || '';
  return request('POST', '/api/notifications/publish', data || {}, getNotificationBaseUrl(), token);
}

module.exports = {
  DEFAULT_BASE_URL,
  DEFAULT_PROFILE_BASE_URL,
  DEFAULT_CART_BASE_URL,
  DEFAULT_AUTH_BASE_URL,
  DEFAULT_MANAGER_BASE_URL,
  DEFAULT_PUBLISH_BASE_URL,
  DEFAULT_ORDER_BASE_URL,
  DEFAULT_PRODUCT_BASE_URL,
  DEFAULT_ADDRESS_BASE_URL,
  DEFAULT_FAVORITE_BASE_URL,
  DEFAULT_REVIEW_BASE_URL,
  DEFAULT_COUPON_BASE_URL,
  DEFAULT_MEMBERSHIP_BASE_URL,
  DEFAULT_FREIGHT_BASE_URL,
  DEFAULT_COMMUNITY_BASE_URL,
  DEFAULT_RECOMMEND_BASE_URL,
  DEFAULT_SECKILL_BASE_URL,
  DEFAULT_GROUPBUY_BASE_URL,
  DEFAULT_DISTRIBUTION_BASE_URL,
  DEFAULT_LIVE_BASE_URL,
  DEFAULT_CONTRIBUTION_BASE_URL,
  DEFAULT_FEATUREFLAG_BASE_URL,
  DEFAULT_NOTIFICATION_BASE_URL,
  DEFAULT_WS_BASE_URL,
  // 主机自适应解析（WebSocket 等场景可先等待主机确定）
  ensureHost,
  invalidateHost,
  absoluteUrl,
  getBaseUrl,
  getProfileBaseUrl,
  getCartBaseUrl,
  getAuthBaseUrl,
  getManagerBaseUrl,
  getPublishBaseUrl,
  getOrderBaseUrl,
  getProductBaseUrl,
  getAddressBaseUrl,
  getFavoriteBaseUrl,
  getReviewBaseUrl,
  getCouponBaseUrl,
  getMembershipBaseUrl,
  getFreightBaseUrl,
  getCommunityBaseUrl,
  getRecommendBaseUrl,
  getSeckillBaseUrl,
  getGroupbuyBaseUrl,
  getDistributionBaseUrl,
  getLiveBaseUrl,
  getContributionBaseUrl,
  getFeatureflagBaseUrl,
  getNotificationBaseUrl,
  getWsBaseUrl,
  setWsBaseUrl,
  setBaseUrl,

  // 商品 / 目录
  productPing,
  getProducts,
  getCategories,
  getProduct,
  getLowStock,
  restockProduct,

  // 品牌（品牌专区 / 品牌旗舰店）
  getBrands,
  getBrand,
  createBrand,
  updateBrand,
  deleteBrand,
  // 收货地址
  addressPing,
  getAddresses,
  addAddress,
  updateAddress,
  deleteAddress,
  setDefaultAddress,
  // 商品收藏
  favoritePing,
  getFavorites,
  checkFavorite,
  addFavorite,
  toggleFavorite,
  removeFavorite,
  // 商品评价
  reviewPing,
  getReviews,
  getReviewStats,
  getMyReviews,
  addReview,
  replyReview,
  adminReviews,
  // 优惠券 / 促销
  couponPing,
  getCoupons,
  claimCoupon,
  getMyCoupons,
  validateCoupon,
  createCoupon,

  // 会员 / 成长值 / 积分
  membershipPing,
  getTiers,
  getMembership,
  getPointsLog,

  // 运费体系
  freightPing,
  calcFreight,
  getFreightTemplates,
  createFreightTemplate,
  updateFreightTemplate,
  deleteFreightTemplate,
  getFreightRules,
  createFreightRule,
  updateFreightRule,
  deleteFreightRule,

  // UGC 商品社区
  communityPing,
  uploadCommunityImage,
  listCommunityPosts,
  getCommunityPost,
  createCommunityPost,
  deleteCommunityPost,
  toggleCommunityLike,
  listCommunityComments,
  addCommunityComment,
  deleteCommunityComment,
  getCommunityTopics,
  getMyCommunityPosts,

  // 推荐引擎
  recommendPing,
  trackEvent,
  getHotProducts,
  getForYouProducts,
  getRelatedProducts,
  getRecommendFeed,
  getRecommendCatalogVersion,

  // ----------------------- 高阶营销：秒杀 -----------------------
  seckillPing,
  getSeckillActivities,
  getSeckillActivity,
  grabSeckill,
  paySeckill,
  cancelSeckill,
  getMySeckill,

  // ----------------------- 高阶营销：拼团 -----------------------
  groupbuyPing,
  getGroupbuyActivities,
  getGroupbuyActivity,
  getGroupbuyGroups,
  openGroup,
  joinGroup,
  payGroup,
  cancelGroup,
  getMyGroup,

  // ----------------------- 高阶营销：分销 -----------------------
  distributionPing,
  registerDistributor,
  getDistributionMe,
  createDistributionLink,
  getDistributionLinks,
  recordDistribution,
  getMyDistributionOrders,
  adminDistributionOrders,
  settleDistribution,
  cancelDistribution,

  // ----------------------- 高阶营销：直播 -----------------------
  livePing,
  getLiveRooms,
  getLiveRoom,
  liveEnter,
  liveLeave,

  // ----------------------- 贡献星盘 -----------------------
  contributionPing,
  getContributionHeatmap,
  getContributionSummary,
  recordContribution,

  // ----------------------- 功能开关 -----------------------
  featureflagPing,
  getFeatureFlags,

  // ----------------------- 站内通知 -----------------------
  notificationPing,
  getNotifications,
  readNotifications,
  publishNotification,

  // 连通性自检
  ping() {
    return request('GET', '/api/health');
  },

  // 发布内容服务自检
  publishPing() {
    return request('GET', '/api/health', null, getPublishBaseUrl());
  },

  // ----------------------- 发布内容（server/publish） -----------------------

  // 发布内容：{ channel, content, author? } -> 新建记录
  publishPost(data) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/posts', data || {}, getPublishBaseUrl(), token);
  },

  // 列出已发布内容：?channel= 按频道过滤，?page=&limit= 分页
  listPosts(channel, limit, page) {
    const params = {};
    if (channel) params.channel = channel;
    if (limit) params.limit = limit;
    if (page) params.page = page;
    return request('GET', '/api/posts', params, getPublishBaseUrl());
  },

  // 查询单条内容：-> 记录
  getPost(id) {
    return request('GET', '/api/posts/' + id, null, getPublishBaseUrl());
  },

  // 删除单条内容
  deletePost(id) {
    const token = wx.getStorageSync('token') || '';
    return request('DELETE', '/api/posts/' + id, null, getPublishBaseUrl(), token);
  },

  // ----------------------- 身份认证（server/authentication） -----------------------

  // 服务自检
  authPing() {
    return request('GET', '/api/health', null, getAuthBaseUrl());
  },

  // ----------------------- 管理 / 成员（server/manager） -----------------------

  // 服务自检
  managerPing() {
    return request('GET', '/api/health', null, getManagerBaseUrl());
  },

  // 校验某账号 UUID 是否为管理员：-> { uuid, isAdmin }
  checkAdmin(uuid) {
    return request('GET', '/api/admins/check?uuid=' + encodeURIComponent(uuid || ''), null, getManagerBaseUrl());
  },

  // 校验某账号 UUID 是否已标记成员身份：-> { uuid, isMember, role }
  checkMember(uuid) {
    return request('GET', '/api/members/check?uuid=' + encodeURIComponent(uuid || ''), null, getManagerBaseUrl());
  },

  // 标记成员身份：{ uuid, role, account?, note? } -> 最新记录
  addMember(data) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/members', data || {}, getManagerBaseUrl(), token);
  },

  // 列出已标记成员：?keyword= 关键字过滤
  listMembers(keyword) {
    return request('GET', '/api/members', keyword ? { keyword } : {}, getManagerBaseUrl());
  },

  // 查询当前用户申请状态：-> { exists, status, uuidMask?, verifiedAt?, ... }
  getVerification() {
    const token = (wx.getStorageSync('token') || '');
    return request('GET', '/api/verify', null, getAuthBaseUrl(), token);
  },

  // 提交邀请制申请：{ uuid } -> 最新申请记录
  submitVerification(data) {
    const token = (wx.getStorageSync('token') || '');
    return request('POST', '/api/verify', data, getAuthBaseUrl(), token);
  },

  // ----------------------- 购物车（server/shopping cart） -----------------------
  cartPing() {
    return request('GET', '/api/health', null, getCartBaseUrl());
  },

  // 获取购物车：{ list, total, count, allChecked }
  getCart() {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/cart', null, getCartBaseUrl(), token);
  },

  // 加入购物车：{ emoji?, name, spec?, price, count? }
  addToCart(data) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/cart', data, getCartBaseUrl(), token);
  },

  // 更新条目：{ count?, checked? }
  updateCartItem(id, data) {
    const token = wx.getStorageSync('token') || '';
    return request('PUT', '/api/cart/' + id, data, getCartBaseUrl(), token);
  },

  // 删除条目
  removeCartItem(id) {
    const token = wx.getStorageSync('token') || '';
    return request('DELETE', '/api/cart/' + id, null, getCartBaseUrl(), token);
  },

  // 全选 / 取消全选：{ checked }
  checkAllCart(checked) {
    const token = wx.getStorageSync('token') || '';
    return request('PUT', '/api/cart/check-all', { checked }, getCartBaseUrl(), token);
  },

  // 清空购物车
  clearCart() {
    const token = wx.getStorageSync('token') || '';
    return request('DELETE', '/api/cart', null, getCartBaseUrl(), token);
  },

  // ----------------------- 订单 / 支付（server/order） -----------------------
  orderPing() {
    return request('GET', '/api/health', null, getOrderBaseUrl());
  },

  // 创建订单：{ items:[{emoji?, name, spec?, price, count, pid?, variant?}], address?, province?, city?,
  //              remark?, coupon_code?, use_member_discount?, use_points? }
  // -> { id, order_no, status, total_amount, discount, member_discount, points_used,
  //      freight_fee, paid_amount, freight_info, ... }
  createOrder(data) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/orders', data || {}, getOrderBaseUrl(), token);
  },

  // 结算预览（不落库）：汇总优惠券 / 会员折扣 / 积分抵扣 / 运费
  // -> { total, discount, member_discount, points_used, points_value, freight, freight_info, payable }
  previewOrder(data) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/orders/preview', data || {}, getOrderBaseUrl(), token)
      .catch(() => null);
  },

  // 当前用户订单列表：?status= 可选过滤，?page=&limit= 分页
  getOrders(status, page, limit) {
    const token = wx.getStorageSync('token') || '';
    const params = {};
    if (status) params.status = status;
    if (page) params.page = page;
    if (limit) params.limit = limit;
    return request('GET', '/api/orders', params, getOrderBaseUrl(), token);
  },

  // 订单详情
  getOrder(id) {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/orders/' + id, null, getOrderBaseUrl(), token);
  },

  // 取消订单：仅 pending / paid 可取消
  cancelOrder(id) {
    const token = wx.getStorageSync('token') || '';
    return request('PUT', '/api/orders/' + id + '/cancel', null, getOrderBaseUrl(), token);
  },

  // 支付：配置微信支付时返回 { payParams }（前端调 wx.requestPayment）；未配置时模拟支付成功返回 { mock:true }
  payOrder(id) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/orders/' + id + '/pay', null, getOrderBaseUrl(), token);
  },

  // 物流轨迹：后端未实现时返回 null，交由页面用本地 mock 兜底
  getLogistics(id) {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/orders/' + id + '/logistics', null, getOrderBaseUrl(), token)
      .catch(() => null);
  },

  // 申请退款：{ type, reason } -> { refund_no, status }
  // 后端已实现，失败必须抛出，否则页面会把失败误报成「申请已提交」
  applyRefund(id, data) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/orders/' + id + '/refund', data || {}, getOrderBaseUrl(), token);
  },

  // 退款状态查询（后端已实现，失败抛给页面处理）
  getRefund(id) {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/orders/' + id + '/refund', null, getOrderBaseUrl(), token);
  },

  // 确认收货：shipped -> completed
  confirmOrder(id) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/orders/' + id + '/confirm', null, getOrderBaseUrl(), token);
  },

  // 申请发票（订单需已支付）：{ type:'personal'|'company', title, tax_no?, email?, content? }
  applyInvoice(id, data) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/orders/' + id + '/invoice', data || {}, getOrderBaseUrl(), token);
  },

  // 查询订单的发票
  getInvoice(id) {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/orders/' + id + '/invoice', null, getOrderBaseUrl(), token);
  },

  // 我的发票列表
  myInvoices() {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/invoices/mine', null, getOrderBaseUrl(), token);
  },

  // 全部发票申请（管理端）：?status=pending
  adminInvoices(status) {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/invoices/admin/all' + (status ? ('?status=' + status) : ''), null, getOrderBaseUrl(), token);
  },

  // 开具发票（管理端）：{ issued_no?, email? }
  issueInvoice(invoiceNo, data) {
    const token = wx.getStorageSync('token') || '';
    return request('PUT', '/api/invoices/' + encodeURIComponent(invoiceNo) + '/issue', data || {}, getOrderBaseUrl(), token);
  },

  // ----------------------- 用户资料（server/profile） -----------------------
  profilePing() {
    return request('GET', '/api/health', null, getProfileBaseUrl());
  },

  // 获取当前用户资料：需传 username（资料按账号隔离）
  // -> { username, nickname, avatar }
  getProfile(username) {
    const name = (username || wx.getStorageSync('user') && (wx.getStorageSync('user').username || '')) || '';
    return request('GET', '/api/profile?username=' + encodeURIComponent(name), null, getProfileBaseUrl());
  },

  // 更新资料：{ username, nickname?, avatar? }
  updateProfile(data) {
    const token = (wx.getStorageSync('token') || '');
    return request('PUT', '/api/profile', data, getProfileBaseUrl(), token);
  },

  // 保存账号主资料（昵称 / 头像）：{ nickname?, avatar? }，需登录
  // 写入共享用户库，登录接口返回的 nickname / avatar 即为这里的值
  updateUserProfile(data) {
    const token = (wx.getStorageSync('token') || '');
    return request('POST', '/api/auth/profile', data, null, token);
  },

  // 已登录账号修改账号名：{ username }
  setUsername(data) {
    const token = (wx.getStorageSync('token') || '');
    return request('POST', '/api/auth/set-username', data, null, token);
  },

  // 上传头像文件，返回 { avatar, url }
  async uploadAvatar(filePath) {
    await ensureHost();
    const base = getProfileBaseUrl();
    const url = host.rewrite(base + '/api/profile/avatar');
    const token = (wx.getStorageSync('token') || '');
    return new Promise((resolve, reject) => {
      wx.uploadFile({
        url,
        filePath,
        name: 'file',
        timeout: 15000,
        header: token ? { Authorization: 'Bearer ' + token } : {},
        success(res) {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            let body;
            try { body = JSON.parse(res.data); } catch (e) { body = {}; }
            if (body.code === 0) {
              resolve(body.data);
            } else {
              reject(new Error(body.message || '上传失败'));
            }
          } else {
            reject(new Error('上传失败 HTTP ' + res.statusCode + '（' + url + '）'));
          }
        },
        fail(err) {
          console.error('[api] uploadAvatar', url, err);
          invalidateHost();
          reject(friendlyError(err, url));
        }
      });
    });
  },

  // 会话列表（keyword 为空返回全部），需登录
  getContacts(keyword) {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/contacts', keyword ? { keyword } : {}, null, token);
  },

  // 创建会话：{ kind: 'service' } 客服会话，或 { name, avatar?, color? }
  createContact(data) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/contacts', data || {}, null, token);
  },

  getChat(chatId) {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/contacts/' + chatId, null, null, token);
  },

  getMessages(chatId, limit) {
    const token = wx.getStorageSync('token') || '';
    return request('GET', '/api/contacts/' + chatId + '/messages', limit ? { limit } : {}, null, token);
  },

  sendMessage(chatId, content, sender) {
    const token = wx.getStorageSync('token') || '';
    return request('POST', '/api/contacts/' + chatId + '/messages', {
      content,
      sender: sender || 'self'
    }, null, token);
  },

  markRead(chatId) {
    const token = wx.getStorageSync('token') || '';
    return request('PUT', '/api/contacts/' + chatId + '/read', null, null, token);
  },

  markAllRead() {
    const token = wx.getStorageSync('token') || '';
    return request('PUT', '/api/contacts/read-all', null, null, token);
  },

  saveDraft(chatId, draft) {
    const token = wx.getStorageSync('token') || '';
    return request('PUT', '/api/contacts/' + chatId + '/draft', { draft }, null, token);
  },

  // ----------------------- 账号认证（server/contact） -----------------------

  // 微信登录：{ code, deviceId?, nickname?, avatar? } -> { token, username, nickname, avatar }
  wechatLogin(data) {
    return request('POST', '/api/auth/wechat', data);
  },

  // 静默自动登录（启动）：{ code, deviceId? } -> { token, username, nickname, avatar }
  silentLogin(data) {
    return request('POST', '/api/auth/silent', data);
  },

  // 绑定微信（需登录）：{ code, deviceId?, nickname?, avatar? } -> { username, nickname, avatar, bound }
  bindWechat(data) {
    const token = (wx.getStorageSync('token') || '');
    return request('POST', '/api/auth/bind-wechat', data, null, token);
  },

  // 令牌校验：传入 token，返回 { username }
  getMe(token) {
    return request('GET', '/api/auth/me', null, null, token);
  }
};
