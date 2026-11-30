const api = require('../../utils/api');

Page({
  data: {
    activities: [],
    loading: true,
    statusText: { active: '进行中', upcoming: '未开始', ended: '已结束', paused: '已暂停' }
  },

  onShow() { this.load(); },

  load() {
    this.setData({ loading: true });
    api.getSeckillActivities()
      .then((list) => this.setData({ activities: list || [], loading: false }))
      .catch(() => this.setData({ activities: [], loading: false }));
  },

  onGrab(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || this._submitting) return;
    const token = wx.getStorageSync('token') || '';
    if (!token) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      return;
    }
    this._submitting = true;
    wx.showLoading({ title: '抢购中', mask: true });
    api.grabSeckill({ activity_id: id, count: 1 })
      .then((order) => {
        if (!order || !order.id) throw new Error('抢购未成功，请重试');
        return api.paySeckill(order.id).then(() => order);
      })
      .then(() => {
        this._submitting = false;
        wx.hideLoading();
        wx.showToast({ title: '抢购成功', icon: 'success' });
        this.load();
      })
      .catch((err) => {
        this._submitting = false;
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '抢购失败', icon: 'none' });
      });
  }
});
