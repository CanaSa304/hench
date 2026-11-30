const api = require('../../utils/api.js');
const refund = require('../../utils/refund.js');

Page({
  data: {
    orderId: '',
    type: '仅退款',
    types: ['仅退款', '退货退款'],
    reason: '',
    submitting: false
  },

  onLoad(options) {
    this.setData({ orderId: (options && options.id) || '' });
  },

  onTypeChange(e) { this.setData({ type: e.detail }); },

  onReason(e) { this.setData({ reason: e.detail }); },

  onSubmit() {
    const reason = (this.data.reason || '').trim();
    if (!reason) {
      wx.showToast({ title: '请填写退款原因', icon: 'none' });
      return;
    }
    if (!this.data.orderId) {
      wx.showToast({ title: '订单信息缺失，请重新进入', icon: 'none' });
      return;
    }
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    const rtype = this.data.type === '退货退款' ? 'return' : 'refund';
    const payload = { type: rtype, reason: reason };
    api.applyRefund(this.data.orderId, payload)
      .then(() => {
        refund.apply(this.data.orderId, payload);
        wx.showToast({ title: '申请已提交', icon: 'success' });
        setTimeout(() => { wx.navigateBack(); }, 500);
      })
      .catch((err) => {
        this.setData({ submitting: false });
        wx.showToast({ title: (err && err.message) || '提交失败，请重试', icon: 'none' });
      });
  }
});
