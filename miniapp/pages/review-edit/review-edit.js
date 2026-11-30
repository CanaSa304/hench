const products = require('../../utils/products.js');
const review = require('../../utils/review.js');
const api = require('../../utils/api');

Page({
  data: {
    productId: '',
    productName: '',
    rating: 5,
    content: '',
    submitting: false
  },

  onLoad(options) {
    const id = (options && options.productId) || '';
    const p = products.findProduct(id);
    this.setData({ productId: id, productName: p ? p.name : '' });
  },

  onRate(e) { this.setData({ rating: e.detail }); },

  onInput(e) { this.setData({ content: e.detail }); },

  onSubmit() {
    const content = (this.data.content || '').trim();
    if (!content) {
      wx.showToast({ title: '请填写评价内容', icon: 'none' });
      return;
    }
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    const self = this;
    const payload = { pid: this.data.productId, rating: this.data.rating, content: content };
    api.addReview(payload)
      .then(() => {
        review.add(self.data.productId, payload);
        wx.showToast({ title: '评价成功', icon: 'success' });
        setTimeout(() => { wx.navigateBack(); }, 500);
      })
      .catch((err) => {
        self.setData({ submitting: false });
        wx.showToast({ title: (err && err.message) || '评价提交失败，请重试', icon: 'none' });
      });
  }
});
