// 收货地址（本地存储）。后端 createOrder 已支持 address 字段，
// 这里先用本地数据源，后续可替换为 /api/addresses。
const KEY = 'hc_addresses';

function getList() {
  try { return wx.getStorageSync(KEY) || []; } catch (e) { return []; }
}

function save(list) {
  try { wx.setStorageSync(KEY, list); } catch (e) {}
}

function add(addr) {
  const list = getList();
  const item = Object.assign({
    id: 'addr_' + Date.now() + '_' + Math.floor(Math.random() * 100000),
    isDefault: false
  }, addr);
  if (list.length === 0) item.isDefault = true;
  list.push(item);
  save(list);
  return item;
}

// 后端 id 是数字、本地 id 可能是字符串（'1'）或离线临时 id（'addr_xxx'），
// 统一按字符串比较，避免“改完本地没更新 / 删不掉”的脏数据问题
function sameId(a, b) {
  return String(a) === String(b);
}

function isLocalId(id) {
  return String(id).indexOf('addr_') === 0;
}

function update(id, patch) {
  const list = getList().map(function (a) {
    return sameId(a.id, id) ? Object.assign({}, a, patch) : a;
  });
  save(list);
}

// 按 id 新增或更新（本地没有该 id 时补写一条），保证编辑结果一定落到本地缓存
function upsert(item) {
  if (!item || item.id === undefined || item.id === null || item.id === '') {
    return add(item);
  }
  const list = getList();
  const idx = list.findIndex(function (a) { return sameId(a.id, item.id); });
  if (idx >= 0) {
    list[idx] = Object.assign({}, list[idx], item);
  } else {
    list.push(Object.assign({ isDefault: list.length === 0 }, item));
  }
  save(list);
  return list.find(function (a) { return sameId(a.id, item.id); });
}

// 以后端列表为准回写本地缓存：清掉服务端已不存在的旧数据，
// 仅保留尚未同步到后端的离线地址（addr_ 前缀，且后端没有同一条）
function syncFromBackend(backendList) {
  const list = backendList || [];
  const pending = getList().filter(function (a) {
    if (!isLocalId(a.id)) return false;
    return !list.some(function (b) {
      return String(b.phone || '').trim() === String(a.phone || '').trim() &&
        String(b.detail || '').trim() === String(a.detail || '').trim();
    });
  });
  const merged = list.concat(pending);
  save(merged);
  return merged;
}

function remove(id) {
  let list = getList().filter(function (a) { return !sameId(a.id, id); });
  if (list.length && !list.some(function (a) { return a.isDefault; })) {
    list[0].isDefault = true;
  }
  save(list);
}

function setDefault(id) {
  const list = getList().map(function (a) {
    return Object.assign({}, a, { isDefault: sameId(a.id, id) });
  });
  save(list);
}

function getDefault() {
  const list = getList();
  return list.find(function (a) { return a.isDefault; }) || list[0] || null;
}

// 格式化为下单用的单行地址
function format(addr) {
  if (!addr) return '';
  return [addr.name, addr.phone, (addr.region || '') + (addr.detail || '')].join(' ');
}

module.exports = {
  KEY: KEY,
  getList: getList,
  add: add,
  update: update,
  upsert: upsert,
  syncFromBackend: syncFromBackend,
  remove: remove,
  setDefault: setDefault,
  getDefault: getDefault,
  format: format
};
