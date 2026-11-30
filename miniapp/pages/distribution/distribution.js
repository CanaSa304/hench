const api = require('../../utils/api');

Page({
  data: {
    me: { is_distributor: false },
    pid: '',
    links: [],
    orders: [],
    statusText: { pending: '待结算', settled: '已结算', cancelled: '已取消' }
  },

  onShow() { this.load(); },

  load() {
    const token = wx.getStorageSync('token') || '';
    if (!token) {
      this.setData({ me: { is_distributor: false } });
      return;
    }
    api.getDistributionMe()
      .then((me) => {
        this.setData({ me: me || { is_distributor: false } });
        if (me && me.is_distributor) {
          Promise.all([
            api.getDistributionLinks().catch(() => []),
            api.getMyDistributionOrders().catch(() => [])
          ]).then((rs) => this.setData({ links: rs[0] || [], orders: rs[1] || [] }));
        }
      })
      .catch(() => this.setData({ me: { is_distributor: false } }));
  },

  onRegister() {
    const token = wx.getStorageSync('token') || '';
    if (!token) { wx.showToast({ title: '请先登录', icon: 'none' }); return; }
    if (this._submitting) return;
    this._submitting = true;
    wx.showLoading({ title: '提交中', mask: true });
    // 佣金比例由平台统一设定，后端只读取 parent_code（邀请码）
    api.registerDistributor({})
      .then(() => {
        this._submitting = false;
        wx.hideLoading();
        wx.showToast({ title: '已成为分销商', icon: 'success' });
        this.load();
      })
      .catch((err) => {
        this._submitting = false;
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '失败', icon: 'none' });
      });
  },

  onCopy() {
    wx.setClipboardData({
      data: this.data.me.my_code,
      success() { wx.showToast({ title: '已复制推广码', icon: 'success' }); }
    });
  },

  onPid(e) { this.setData({ pid: e.detail }); },

  onCreateLink() {
    const pid = (this.data.pid || '').trim();
    if (!pid) { wx.showToast({ title: '请输入商品编号', icon: 'none' }); return; }
    if (this._creatingLink) return;
    this._creatingLink = true;
    wx.showLoading({ title: '生成中', mask: true });
    api.createDistributionLink({ pid })
      .then(() => {
        this._creatingLink = false;
        wx.hideLoading();
        wx.showToast({ title: '已生成', icon: 'success' });
        this.load();
      })
      .catch((err) => {
        this._creatingLink = false;
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '失败', icon: 'none' });
      });
  }
});
