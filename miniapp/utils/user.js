/**
 * utils/user.js
 * ----------------------------------------------------------------------------
 * 账号本地缓存（storage: user）的唯一读写入口。
 *
 * 背景：uuid 只在登录接口返回，登录后靠本地缓存 user.uuid 展示 / 鉴权。
 * 之前多处代码直接 `wx.setStorageSync('user', { username, nickname, avatar })`
 * 重建对象写入，只要有一处没带 uuid，就会把已缓存的 uuid 抹掉，「我的」页随即
 * 显示「未获取到 UUID」。这里统一改为「合并写入（patch）」，并在缓存缺失时用
 * /api/auth/me 从服务端补回，避免同类问题再次出现。
 */
const api = require('./api.js');

const USER_KEY = 'user';
const TOKEN_KEY = 'token';

function getUser() {
  let raw = null;
  try {
    raw = wx.getStorageSync(USER_KEY);
  } catch (e) {
    raw = null;
  }
  // 兼容历史版本可能写入的 JSON 字符串，避免 user.uuid 永远取不到
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (e) { raw = null; }
  }
  return (raw && typeof raw === 'object') ? raw : {};
}

function getToken() {
  try {
    return wx.getStorageSync(TOKEN_KEY) || '';
  } catch (e) {
    return '';
  }
}

// 合并写入：只覆盖传入字段，其余字段（尤其是 uuid）保留
function saveUser(patch) {
  const user = Object.assign({}, getUser(), patch || {});
  try {
    wx.setStorageSync(USER_KEY, user);
  } catch (e) {}
  return user;
}

function clearUser() {
  try {
    wx.removeStorageSync(USER_KEY);
  } catch (e) {}
}

// 并发去重：多个页面同时触发校准只发一次请求
let inflight = null;

/**
 * 向服务端校准本地缓存（以 /api/auth/me 为准），成功后合并写回。
 * 失败（未登录 / 网络异常 / 后端未启动）时返回本地缓存，绝不主动清空已有 uuid。
 */
function refreshUser() {
  const token = getToken();
  if (!token) return Promise.resolve(getUser());
  if (inflight) return inflight;

  inflight = api.getMe(token)
    .then((me) => {
      if (!me) return getUser();
      const cached = getUser();
      return saveUser({
        username: me.username || cached.username || '',
        uuid: me.uuid || cached.uuid || '',
        nickname: me.nickname || cached.nickname || '',
        avatar: me.avatar || cached.avatar || '',
        wechatBound: !!me.wechatBound
      });
    })
    .catch(() => getUser())
    .then((user) => {
      inflight = null;
      return user;
    });
  return inflight;
}

/** 确保能拿到 uuid：本地有就直接用，没有则问服务端补。 */
function ensureUuid() {
  const uuid = (getUser().uuid || '').trim();
  if (uuid) return Promise.resolve(uuid);
  return refreshUser().then((user) => (user && user.uuid) || '');
}

module.exports = {
  USER_KEY,
  TOKEN_KEY,
  getUser,
  getToken,
  saveUser,
  clearUser,
  refreshUser,
  ensureUuid
};
