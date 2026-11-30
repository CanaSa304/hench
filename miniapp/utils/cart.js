// 本地购物车：基于 wx.storage，离线也能用。
// 同时尽力同步到后端 server/shopping cart（服务可用时），保证两端一致。
const LOCAL_KEY = 'hc_local_cart';

const api = require('./api');

// 去重键：优先用商品编号 + 规格（后端库存扣减需要 pid），否则退化为名称 + 规格
function dedupeKey(item) {
  if (item.pid) {
    return 'P:' + item.pid + '|' + (item.variant || item.spec || '');
  }
  return (item.name || '') + '|' + (item.spec || '');
}

function getItems() {
  try {
    return wx.getStorageSync(LOCAL_KEY) || [];
  } catch (e) {
    return [];
  }
}

function saveItems(list) {
  try {
    wx.setStorageSync(LOCAL_KEY, list);
  } catch (e) {
    console.error('[cart] 写入本地失败', e);
  }
}

// 加入购物车：本地优先，尽力同步后端
function addItem(item) {
  const list = getItems();
  const key = dedupeKey(item);
  const count = item.count || 1;
  const exist = list.find(it => dedupeKey(it) === key);
  let itemId;
  if (exist) {
    exist.count += count;
    // 历史条目可能没有封面，再次加购时顺手补上
    if (!exist.cover && item.cover) exist.cover = item.cover;
    itemId = exist.id;
  } else {
    itemId = 'local_' + Date.now() + '_' + Math.floor(Math.random() * 100000);
    list.push({
      id: itemId,
      emoji: item.emoji || '🛒',
      // 商品封面（绝对地址）：购物车条目直接展示商品图，没有封面时回退到 emoji 占位
      cover: item.cover || '',
      name: item.name,
      spec: item.spec || '',
      price: item.price,
      count: count,
      checked: true,
      pid: item.pid || '',
      variant: item.variant || item.spec || ''
    });
  }
  saveItems(list);

  // 尽力同步后端（失败不影响本地）。
  // 回填服务端真实 id：否则删除 / 改数量打不到服务端，残留条目会在下次合并时
  // 被重新补进列表，购物车就会出现「用户没加过 / 已删掉」的内容。
  try {
    if (exist && !/^(local_|srv_)/.test(String(itemId))) {
      // 已同步过的同款：只累加数量，避免服务端产生重复条目
      api.updateCartItem(itemId, { count: exist.count }).catch(() => {});
    } else {
      api.addToCart({
        emoji: item.emoji,
        name: item.name,
        spec: item.spec,
        price: item.price,
        count: count
      }).then(saved => {
        const realId = saved && saved.id;
        if (realId === undefined || realId === null) return;
        const current = getItems();
        const target = current.find(it => String(it.id) === String(itemId));
        if (!target || String(target.id) === String(realId)) return;
        if (current.some(it => it !== target && String(it.id) === String(realId))) return;
        target.id = String(realId);
        saveItems(current);
      }).catch(() => {});
    }
  } catch (e) {}

  return list;
}

// 是否已在购物车内（与 addItem 使用同一个去重键：商品编号 + 规格）
function hasItem(item) {
  const key = dedupeKey(item || {});
  return getItems().some(it => dedupeKey(it) === key);
}

// 每种商品仅添加一次：已在车内则静默跳过，不新增条目、也不累加数量。
// 数量不受此限制，车内条目仍可通过购物车页的步进器自由增减。
// 返回本次是否真正写入，调用方据此决定后续动作（不弹 toast 提醒用户）。
function addOnce(item) {
  if (hasItem(item)) return false;
  addItem(item);
  return true;
}

// 变更数量 / 勾选：本地优先，尽力同步后端
function patchItem(id, patch) {
  const list = getItems();
  const it = list.find(x => String(x.id) === String(id));
  if (!it) return list;
  Object.assign(it, patch);
  saveItems(list);
  try {
    api.updateCartItem(id, patch).catch(() => {});
  } catch (e) {}
  return list;
}

function removeItem(id) {
  const list = getItems().filter(x => String(x.id) !== String(id));
  saveItems(list);
  try {
    api.removeCartItem(id).catch(() => {});
  } catch (e) {}
  return list;
}

function clear() {
  saveItems([]);
  try {
    api.clearCart().catch(() => {});
  } catch (e) {}
}

// 仅本地补全封面（历史条目 / 服务端条目没有 cover）：
// 购物车服务不存封面字段，这里只写本地缓存，不回写服务端。
// covers 形如 { 条目id: 封面绝对地址 }
function setCovers(covers) {
  if (!covers) return false;
  const list = getItems();
  let changed = false;
  list.forEach(function (it) {
    const cover = covers[String(it.id)];
    if (!it.cover && cover) {
      it.cover = cover;
      changed = true;
    }
  });
  if (changed) saveItems(list);
  return changed;
}

// 合并后端数据：只反映该账号的真实加购记录。
// 同款以本地条目为准，但把本地临时 id 对齐成服务端 id，保证后续删除 / 改数量
// 能真正同步到服务端，不会被残留数据「补回」列表。
function mergeFromServer(serverList) {
  const list = getItems();
  const serverIds = Object.create(null);
  (serverList || []).forEach(s => {
    const sKey = dedupeKey(s);
    // 兜底 id 必须稳定，否则每次合并都会把同一条重新 push 一遍
    const srvId = String(s.id != null ? s.id : ('srv_' + sKey));
    serverIds[srvId] = true;
    // 本地条目同步成功后会回填成服务端 id，优先按 id 认领：
    // 否则本地带 pid 的条目与服务端只带 spec 的条目去重键不同，会被当成两条补进列表
    const local = list.find(it => String(it.id) === srvId)
      || list.find(it => dedupeKey(it) === sKey);
    if (local) {
      if (/^(local_|srv_)/.test(String(local.id)) && String(local.id) !== srvId) {
        local.id = srvId;
      }
      return;
    }
    list.push({
      id: srvId,
      emoji: s.emoji || '🛒',
      cover: s.cover || '',
      name: s.name,
      spec: s.spec || '',
      price: s.price,
      count: s.count || 1,
      checked: !!s.checked,
      pid: s.pid || '',
      variant: s.variant || s.spec || ''
    });
  });
  // 已同步过的条目以服务端列表为准：服务端已删除的不要残留在本地，
  // 仅保留尚未同步成功的本地临时条目（local_ / srv_ 前缀）
  const merged = list.filter(function (it) {
    const id = String(it.id);
    return id.indexOf('local_') === 0 || id.indexOf('srv_') === 0 || serverIds[id];
  });
  saveItems(merged);
  return merged;
}

// 计算合计 / 全选状态
function summarize(list) {
  const total = (list || []).reduce(
    (sum, it) => sum + (it.checked ? it.price * it.count : 0), 0
  );
  const allChecked = list.length > 0 && list.every(it => it.checked);
  return { total, allChecked };
}

module.exports = {
  LOCAL_KEY,
  getItems,
  saveItems,
  addItem,
  addOnce,
  hasItem,
  patchItem,
  removeItem,
  clear,
  setCovers,
  mergeFromServer,
  summarize,
  dedupeKey
};
