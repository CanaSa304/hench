// 商品评价 / 晒单：本地存储实现，按商品 id 维护评价数组。
// 后续若后端提供 /api/products/:id/reviews，可在此切换为接口调用，对外方法不变。
const KEY = 'productReviews';

function getAll() {
  try {
    return wx.getStorageSync(KEY) || {};
  } catch (e) {
    return {};
  }
}

function getList(productId) {
  const all = getAll();
  return all[productId] || [];
}

// 新增一条评价：{ rating(1-5), content, images?, anonymous? }
function add(productId, review) {
  const all = getAll();
  if (!all[productId]) all[productId] = [];
  all[productId].unshift(Object.assign({ createdAt: Date.now() }, review));
  try {
    wx.setStorageSync(KEY, all);
  } catch (e) {}
  return all[productId];
}

// 评分统计：{ count, avg }
function getStats(productId) {
  const list = getList(productId);
  const count = list.length;
  const avg = count
    ? list.reduce(function (s, r) { return s + (r.rating || 0); }, 0) / count
    : 0;
  return { count: count, avg: avg };
}

module.exports = {
  getList: getList,
  add: add,
  getStats: getStats
};
