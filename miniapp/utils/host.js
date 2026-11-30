/**
 * 动态主机解析：不再依赖「编译期写死的 IP」。
 *
 * 背景：本机局域网 IP 会随路由器 / 换网 / DHCP 变化，写死在 config.js 里会频繁失效。
 * 做法：首次发请求前，对若干候选主机并行「探测」网关根路径（GET /，返回 code:0），
 *       命中即用并缓存；之后所有请求都指向该主机。探测全部失败时退回配置值。
 *
 * 候选优先级（首个可连通者胜出）：
 *   1) 开发者手动指定（storage: apiHostOverride，可用 setHost 设置）
 *   2) 微信开发者工具模拟器 → 127.0.0.1（模拟器与后端通常同机，最稳）
 *   3) config.js 中的 serverHost（后端启动脚本会自动同步为本机真实 IP）
 *   4) 上次探测成功的主机（storage: apiResolvedHost）
 *   5) 开发者工具下再用 localhost / 127.0.0.1 兜底
 *
 * 自愈：请求失败（网络类）时调用 invalidate()，下一次会自动重新探测，IP 变了也能恢复。
 */
const CFG = require('../config');
const FE = CFG.frontend || {};
const BE = CFG.backend || {};

const GATEWAY_PORT = BE.gatewayPort || 5000;
const HTTP_PROTOCOL = FE.httpProtocol || 'http';
const CONFIGURED_HOST = FE.serverHost || '';

const OVERRIDE_KEY = 'apiHostOverride';
const RESOLVED_KEY = 'apiResolvedHost';
const PROBE_TIMEOUT = 1500;   // 单个候选探测超时（毫秒）
const RETRY_COOLDOWN = 3000;  // 全部失败后的冷却，避免后端未启动时频繁探测

let _host = '';          // 当前已确认可用的主机（空表示尚未成功解析）
let _inflight = null;    // 进行中的解析 Promise，避免并发重复探测
let _lastFailAt = 0;     // 上次解析全部失败的时间戳

function readStorage(key) {
  try { return wx.getStorageSync(key) || ''; } catch (e) { return ''; }
}

function writeStorage(key, val) {
  try {
    if (val) wx.setStorageSync(key, val);
    else wx.removeStorageSync(key);
  } catch (e) {}
}

function isDevtools() {
  try {
    if (typeof wx.getDeviceInfo === 'function') {
      const info = wx.getDeviceInfo();
      if (info && info.platform) return info.platform === 'devtools';
    }
    const sys = wx.getSystemInfoSync();
    return !!(sys && sys.platform === 'devtools');
  } catch (e) {
    return false;
  }
}

// 按优先级生成候选主机列表（去重）
function buildCandidates() {
  const list = [];
  const devtools = isDevtools();
  const push = (h) => {
    h = (h || '').trim();
    if (h && list.indexOf(h) === -1) list.push(h);
  };
  push(readStorage(OVERRIDE_KEY));
  if (devtools) push('127.0.0.1');   // 模拟器与后端同机时最稳
  push(CONFIGURED_HOST);             // 启动脚本会同步为最新本机 IP
  push(readStorage(RESOLVED_KEY));   // 上次探测成功的主机
  if (devtools) { push('localhost'); push('127.0.0.1'); }
  return list;
}

// 探测单个主机：请求网关根路径，约定 { code: 0, message: 'api gateway ok' }
function probe(host) {
  return new Promise((resolve) => {
    const url = HTTP_PROTOCOL + '://' + host + ':' + GATEWAY_PORT + '/';
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    try {
      wx.request({
        url: url,
        method: 'GET',
        timeout: PROBE_TIMEOUT,
        success(res) {
          let body = res && res.data;
          if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch (e) { body = null; }
          }
          finish(!!(body && body.code === 0));
        },
        fail() { finish(false); }
      });
    } catch (e) {
      finish(false);
    }
  });
}

async function resolveOnce() {
  const candidates = buildCandidates();
  // 并行探测：整体耗时≈最慢一个（上限 PROBE_TIMEOUT），再按优先级取首个成功者
  const results = await Promise.all(candidates.map((h) => probe(h)));
  for (let i = 0; i < candidates.length; i++) {
    if (results[i]) {
      _host = candidates[i];
      writeStorage(RESOLVED_KEY, _host);
      return _host;
    }
  }
  _lastFailAt = Date.now();
  _host = '';
  writeStorage(RESOLVED_KEY, '');
  return getResolvedHost();
}

// 获取当前生效主机（未解析成功时退回配置值）
function getResolvedHost() {
  return _host || CONFIGURED_HOST || '127.0.0.1';
}

// 确保主机已解析；并发调用共用同一次探测
function ensure() {
  if (_host) return Promise.resolve(_host);
  if (_inflight) return _inflight;
  if (_lastFailAt && (Date.now() - _lastFailAt) < RETRY_COOLDOWN) {
    return Promise.resolve(getResolvedHost());
  }
  _inflight = resolveOnce().then(
    (h) => { _inflight = null; return h; },
    () => { _inflight = null; return getResolvedHost(); }
  );
  return _inflight;
}

// 请求失败时调用：清空缓存并进入冷却，下次请求会重新探测（IP 变化自愈）
function invalidate() {
  _host = '';
  _lastFailAt = Date.now();
  writeStorage(RESOLVED_KEY, '');
}

// 手动指定主机（调试用）
function setHost(host) {
  host = (host || '').trim();
  writeStorage(OVERRIDE_KEY, host);
  _lastFailAt = 0;
  _host = host;
  writeStorage(RESOLVED_KEY, host || '');
}

// 把任意后端 URL 的主机部分替换为当前解析到的主机（统一走网关端口）
function rewrite(url) {
  if (!url) return url;
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^\/?#]+)([\s\S]*)$/.exec(url);
  if (!m) return url;
  return m[1] + getResolvedHost() + ':' + GATEWAY_PORT + m[3];
}

module.exports = {
  ensure,
  getResolvedHost,
  invalidate,
  setHost,
  rewrite,
  isDevtools,
  GATEWAY_PORT
};
