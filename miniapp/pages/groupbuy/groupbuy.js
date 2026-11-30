const api = require('../../utils/api');

Page({
  data: {
    activities: [],
    groups: [],
    groupsByAct: {},
    loading: true,
    statusText: { active: '进行中', upcoming: '未开始', ended: '已结束', paused: '已暂停' }
  },

  onShow() { this.load(); },

  load() {
    this.setData({ loading: true });
    Promise.all([
      api.getGroupbuyActivities().catch(() => []),
      api.getGroupbuyGroups().catch(() => [])
    ]).then((rs) => {
      const acts = rs[0] || [];
      const groups = rs[1] || [];
      const byAct = {};
      groups.forEach((g) => {
        if (g.success || g.expired) return;
        (byAct[g.activity_id] = byAct[g.activity_id] || []).push(g);
      });
      this.setData({ activities: acts, groups: groups, groupsByAct: byAct, loading: false });
    }).catch(() => this.setData({ activities: [], loading: false }));
  },

  _needLogin() {
    const token = wx.getStorageSync('token') || '';
    if (!token) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      return false;
    }
    return true;
  },

  onOpen(e) {
    if (this._submitting || !this._needLogin()) return;
    const id = e.currentTarget.dataset.id;
    this._submitting = true;
    wx.showLoading({ title: '开团中', mask: true });
    api.openGroup({ activity_id: id, count: 1 })
      .then((order) => {
        if (!order || !order.id) throw new Error('开团未成功，请重试');
        return api.payGroup(order.id).then(() => order);
      })
      .then(() => {
        this._submitting = false;
        wx.hideLoading();
        wx.showToast({ title: '开团成功', icon: 'success' });
        this.load();
      })
      .catch((err) => {
        this._submitting = false;
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '开团失败', icon: 'none' });
      });
  },

  onJoin(e) {
    if (this._submitting || !this._needLogin()) return;
    const no = e.currentTarget.dataset.no;
    this._submitting = true;
    wx.showLoading({ title: '参团中', mask: true });
    api.joinGroup({ group_no: no, count: 1 })
      .then((order) => {
        if (!order || !order.id) throw new Error('参团未成功，请重试');
        return api.payGroup(order.id).then(() => order);
      })
      .then(() => {
        this._submitting = false;
        wx.hideLoading();
        wx.showToast({ title: '参团成功', icon: 'success' });
        this.load();
      })
      .catch((err) => {
        this._submitting = false;
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '参团失败', icon: 'none' });
      });
  }
});
