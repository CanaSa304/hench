// 退款 / 售后申请：本地存储实现，按订单 id 维护申请记录。
// 后续若后端提供 /api/orders/:id/refund，可在此切换为接口调用，对外方法不变。
const KEY = 'orderRefunds';

function getAll() {
  try {
    return wx.getStorageSync(KEY) || {};
  } catch (e) {
    return {};
  }
}

// 返回该订单的退款状态（null 表示未申请）
function getStatus(orderId) {
  const all = getAll();
  return all[orderId] ? all[orderId].status : null;
}

// 提交退款申请：{ type, reason } -> 返回最新记录
function apply(orderId, data) {
  const all = getAll();
  all[orderId] = Object.assign({ createdAt: Date.now(), status: 'pending' }, data);
  try {
    wx.setStorageSync(KEY, all);
  } catch (e) {}
  return all[orderId];
}

module.exports = {
  getAll: getAll,
  getStatus: getStatus,
  apply: apply
};
