const api = require('../../utils/api');

function describe(c) {
  const t = c.type;
  if (t === 'full_reduce') return '满 ' + c.threshold + ' 减 ' + c.value;
  if (t === 'fixed') return '无门槛立减 ' + c.value;
  if (t === 'discount') return (c.value * 10) + ' 折' + (c.max_discount ? '（封顶 ' + c.max_discount + '）' : '');
  return '';
}

function amountText(c) {
  const t = c.type;
  if (t === 'discount') return { big: (c.value * 10), small: '折' };
  return { big: c.value, small: '元' };
}

// 把接口数据整理为视图模型（金额 / 描述 / 状态）
function decorate(list, myCodes) {
  return (list || []).map(function (c) {
    const amt = amountText(c);
    return {
      code: c.code,
      title: c.title,
      cond: describe(c),
      big: amt.big,
      small: amt.small,
      used: !!c.used,
      owned: !!(myCodes && myCodes[c.code])
    };
  });
}

Page({
  data: { available: [], mine: [], mode: '', loading: false },

  onLoad(options) {
    this.setData({ mode: (options && options.mode) === 'select' ? 'select' : '' });
  },

  onShow() { this.load(); },

  load() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    const self = this;
    Promise.all([
      api.getCoupons().catch(() => []),
      api.getMyCoupons().catch(() => [])
    ]).then(function (rs) {
      const myCodes = {};
      (rs[1] || []).forEach(function (m) { if (!m.used) myCodes[m.code] = true; });
      self.setData({
        available: decorate(rs[0], myCodes),
        mine: decorate(rs[1]),
        loading: false
      });
    }).catch(function () {
      self.setData({ loading: false });
    });
  },

  onClaimTap(e) {
    const code = e.currentTarget.dataset.code;
    if (!code || this._claiming) return;
    const self = this;
    this._claiming = true;
    wx.showLoading({ title: '领取中', mask: true });
    api.claimCoupon(code)
      .then(function () {
        self._claiming = false;
        wx.hideLoading();
        wx.showToast({ title: '领取成功', icon: 'success' });
        self.load();
      })
      .catch(function (err) {
        self._claiming = false;
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '领取失败', icon: 'none' });
      });
  },

  onSelectTap(e) {
    if (this.data.mode !== 'select') return;
    const code = e.currentTarget.dataset.code;
    if (!code) return;
    try {
      const ch = this.getOpenerEventChannel && this.getOpenerEventChannel();
      if (ch && ch.emit) ch.emit('selectedCoupon', { code: code });
    } catch (err) {}
    wx.navigateBack();
  }
});
