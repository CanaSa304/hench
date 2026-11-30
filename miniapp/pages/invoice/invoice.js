const api = require('../../utils/api.js');

// 发票申请 / 查看页：
// - 未申请且订单已支付：展示申请表单（个人 / 企业电子发票）
// - 已申请：展示发票状态（待开票 / 已开具，含发票号码）
// - 底部附带「我的发票」列表
Page({
  data: {
    orderId: '',
    order: null,
    invoice: null,
    type: 'personal',        // personal | company
    title: '',
    taxNo: '',
    email: '',
    content: '',
    myInvoices: [],
    loading: true,
    submitting: false
  },

  onLoad(options) {
    const id = (options && options.id) ? String(options.id) : '';
    this.setData({ orderId: id }, () => this.loadAll());
  },

  onShow() { this.loadAll(); },

  loadAll() {
    this.setData({ loading: true });
    const self = this;
    const id = this.data.orderId;
    const tasks = [];
    if (id) {
      tasks.push(api.getOrder(id).then((o) => self.setData({ order: o || null })).catch(() => {}));
      tasks.push(api.getInvoice(id).then((inv) => self.setData({ invoice: inv || null })).catch(() => {}));
    }
    tasks.push(api.myInvoices().then((list) => self.setData({ myInvoices: (list || []).slice(0, 10) })).catch(() => {}));
    Promise.all(tasks).then(() => self.setData({ loading: false }));
  },

  onTypeChange(e) {
    this.setData({ type: e.detail });
  },

  onTitle(e) { this.setData({ title: e.detail }); },
  onTaxNo(e) { this.setData({ taxNo: e.detail }); },
  onEmail(e) { this.setData({ email: e.detail }); },
  onContent(e) { this.setData({ content: e.detail }); },

  // 预填：企业发票标题默认用抬头，个人默认「个人」
  onSubmit() {
    if (this.data.submitting) return;
    const type = this.data.type;
    if (!this.data.orderId) {
      wx.showToast({ title: '订单信息缺失，请重新进入', icon: 'none' });
      return;
    }
    let title = (this.data.title || '').trim();
    const taxNo = (this.data.taxNo || '').trim();
    const email = (this.data.email || '').trim();
    const content = (this.data.content || '').trim();

    if (type === 'company') {
      if (!title) { wx.showToast({ title: '请填写发票抬头', icon: 'none' }); return; }
      if (!taxNo) { wx.showToast({ title: '请填写纳税人识别号', icon: 'none' }); return; }
    } else {
      if (!title) title = '个人';
    }
    if (!email) { wx.showToast({ title: '请填写接收邮箱', icon: 'none' }); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      wx.showToast({ title: '邮箱格式不正确', icon: 'none' }); return;
    }

    this.setData({ submitting: true });
    const self = this;
    api.applyInvoice(this.data.orderId, { type: type, title: title, tax_no: taxNo, email: email, content: content })
      .then((inv) => {
        self.setData({ submitting: false, invoice: inv, title: '', taxNo: '', email: '', content: '' });
        wx.showToast({ title: '申请已提交', icon: 'success' });
        self.loadAll();
      })
      .catch((err) => {
        self.setData({ submitting: false });
        wx.showToast({ title: (err && err.message) || '提交失败', icon: 'none' });
      });
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pages/order-detail/order-detail?id=' + id });
  }
});
