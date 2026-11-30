// 商品收藏（心愿单）：本地存储实现，按商品 id 维护。
// 后续若后端提供 /api/favorites，可在此切换为接口调用，对外方法不变。
const products = require('./products.js');
const KEY = 'favoriteProducts';

function getList() {
  try {
    return wx.getStorageSync(KEY) || [];
  } catch (e) {
    return [];
  }
}

function isFav(id) {
  return getList().indexOf(id) >= 0;
}

// 切换收藏状态，返回最新列表
function toggle(id) {
  const list = getList();
  const i = list.indexOf(id);
  if (i >= 0) {
    list.splice(i, 1);
  } else {
    list.push(id);
  }
  try {
    wx.setStorageSync(KEY, list);
  } catch (e) {}
  return list;
}

// 返回收藏商品的完整数据（按收藏顺序）
function getDetailList() {
  return getList()
    .map(function (id) { return products.findProduct(id); })
    .filter(Boolean);
}

module.exports = {
  getList: getList,
  isFav: isFav,
  toggle: toggle,
  getDetailList: getDetailList
};
