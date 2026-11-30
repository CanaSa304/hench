const api = require('../../utils/api.js');
const userStore = require('../../utils/user.js');

// 商家后台：库存预警 / 补货、发票审核 / 开票、评价回复。
// 仅管理员可用；非管理员提示后返回。
Page({
  data: {
    isAdmin: false,
    activeTab: 0,
    // 库存预警
    lowStock: [],
    lowTotal: 0,
    outOfStock: 0,
    lowCount: 0,
    // 发票
    invoices: [],
    // 评价
    reviews: [],
    // 运费模板
    freightTemplates: [],
    freightRules: [],
    freightForm: { name: '', charge_mode: 'piece', first_qty: 1, first_fee: 12, add_qty: 1, add_fee: 5, free_threshold: 199, max_fee: 0 },
    ruleForm: { template_id: 0, province: '', city: '', first_fee: 0, add_fee: 0, surcharge: 0, free_threshold: 0 },
    // 弹窗
    popup: '',            // '' | 'restock' | 'invoice' | 'reply' | 'freight' | 'freightRule' | 'mkt'
    popupItem: null,
    popupInput: '',
    popupErr: '',
    submitting: false,
    // 营销管理
    mktSub: 'seckill',
    mktType: 'seckill',
    seckillActs: [],
    groupbuyActs: [],
    liveRooms: [],
    distOrders: [],
    mktForm: { title: '', pid: '', price: '', stock: '', per_limit: '1', group_size: '3', valid_hours: '24', anchor: '' }
  },

  onLoad() {
    userStore.ensureUuid().then((uuid) => {
      if (!uuid) { this.setData({ isAdmin: false }); return; }
      return api.checkAdmin(uuid).then((res) => {
        if (res && res.isAdmin) {
          this.setData({ isAdmin: true }, () => this.reload());
        } else {
          this.setData({ isAdmin: false });
        }
      });
    }).catch(() => this.setData({ isAdmin: false }));
  },

  onShow() {
    if (this.data.isAdmin && !this.data.popup) this.reload();
  },

  reload() {
    this.loadLowStock();
    this.loadInvoices();
    this.loadReviews();
    this.loadFreight();
    this.loadMarketing();
  },

  // ----------------- 营销管理 -----------------
  loadMarketing() {
    this.loadSeckill();
    this.loadGroupbuy();
    this.loadLive();
    this.loadDist();
  },

  loadSeckill() {
    api.getSeckillActivities().then((list) => this.setData({ seckillActs: list || [] })).catch(() => {});
  },

  loadGroupbuy() {
    api.getGroupbuyActivities().then((list) => this.setData({ groupbuyActs: list || [] })).catch(() => {});
  },

  loadLive() {
    api.getLiveRooms().then((list) => this.setData({ liveRooms: list || [] })).catch(() => {});
  },

  loadDist() {
    api.adminDistributionOrders('pending').then((list) => this.setData({ distOrders: list || [] })).catch(() => {});
  },

  switchMkt(e) {
    this.setData({ mktSub: e.currentTarget.dataset.sub });
  },

  openMkt(e) {
    const type = (e.currentTarget.dataset && e.currentTarget.dataset.type) || 'seckill';
    this.setData({
      popup: 'mkt', mktType: type, popupErr: '',
      mktForm: { title: '', pid: '', price: '', stock: '', per_limit: '1', group_size: '3', valid_hours: '24', anchor: '' }
    });
  },

  onMktInput(e) {
    const field = (e.currentTarget.dataset && e.currentTarget.dataset.field) || '';
    if (!field) return;
    this.setData({ ['mktForm.' + field]: e.detail });
  },

  toggleSeckill(e) {
    const id = e.currentTarget.dataset.id;
    const enabled = !this._truthy(e.currentTarget.dataset.enabled);
    this._mktToggle(api.getSeckillBaseUrl(), '/api/seckill/activities/' + id + '/toggle', { enabled: enabled }, 'loadSeckill');
  },

  toggleGroupbuy(e) {
    const id = e.currentTarget.dataset.id;
    const enabled = !this._truthy(e.currentTarget.dataset.enabled);
    this._mktToggle(api.getGroupbuyBaseUrl(), '/api/groupbuy/activities/' + id + '/toggle', { enabled: enabled }, 'loadGroupbuy');
  },

  _truthy(v) {
    return v === true || v === 'true' || v === 1 || v === '1';
  },

  _mktToggle(base, path, body, reloadFn) {
    const self = this;
    const token = wx.getStorageSync('token') || '';
    wx.request({
      url: base + path,
      method: 'PUT',
      header: { 'content-type': 'application/json', Authorization: 'Bearer ' + token },
      data: body,
      success() { self[reloadFn](); },
      fail() { wx.showToast({ title: '操作失败', icon: 'none' }); }
    });
  },

  liveStart(e) {
    const id = e.currentTarget.dataset.id;
    this._mktToggle(api.getLiveBaseUrl(), '/api/live/rooms/' + id + '/start', {}, 'loadLive');
  },

  liveEnd(e) {
    const id = e.currentTarget.dataset.id;
    this._mktToggle(api.getLiveBaseUrl(), '/api/live/rooms/' + id + '/end', {}, 'loadLive');
  },

  settleDist(e) {
    const no = e.currentTarget.dataset.no;
    const token = wx.getStorageSync('token') || '';
    const self = this;
    wx.request({
      url: api.getDistributionBaseUrl() + '/api/distribution/orders/' + encodeURIComponent(no) + '/settle',
      method: 'PUT',
      header: { 'content-type': 'application/json', Authorization: 'Bearer ' + token },
      success() { wx.showToast({ title: '已结算', icon: 'success' }); self.loadDist(); },
      fail() { wx.showToast({ title: '结算失败', icon: 'none' }); }
    });
  },

  // ----------------- 运费模板 -----------------
  loadFreight() {
    api.getFreightTemplates().then((list) => {
      this.setData({ freightTemplates: list || [] });
    }).catch(() => {});
    api.getFreightRules().then((list) => {
      this.setData({ freightRules: list || [] });
    }).catch(() => {});
  },

  openFreight() {
    this.setData({
      popup: 'freight', popupItem: null, popupErr: '',
      freightForm: { name: '', charge_mode: 'piece', first_qty: 1, first_fee: 12, add_qty: 1, add_fee: 5, free_threshold: 199, max_fee: 0 }
    });
  },

  openFreightRule(e) {
    const item = (e.currentTarget.dataset && e.currentTarget.dataset.item) || null;
    this.setData({
      popup: 'freightRule', popupItem: item, popupErr: '',
      ruleForm: { template_id: item ? item.id : 0, province: '', city: '', first_fee: 0, add_fee: 0, surcharge: 15, free_threshold: 0 }
    });
  },

  onMode(e) {
    const mode = (e.currentTarget.dataset && e.currentTarget.dataset.mode) || 'piece';
    this.setData({ 'freightForm.charge_mode': mode });
  },

  onFormInput(e) {
    const field = (e.currentTarget.dataset && e.currentTarget.dataset.field) || '';
    const value = e.detail;
    if (!field) return;
    if (field.indexOf('rule.') === 0) {
      this.setData({ ['ruleForm.' + field.slice(5)]: value });
    } else {
      this.setData({ ['freightForm.' + field]: value });
    }
  },

  onFreightDefault(e) {
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!id) return;
    api.updateFreightTemplate(id, { is_default: true })
      .then(() => { wx.showToast({ title: '已设为默认', icon: 'success' }); this.loadFreight(); })
      .catch((err) => wx.showToast({ title: (err && err.message) || '设置失败', icon: 'none' }));
  },

  onFreightToggle(e) {
    const item = (e.currentTarget.dataset && e.currentTarget.dataset.item) || null;
    if (!item) return;
    api.updateFreightTemplate(item.id, { enabled: !item.enabled })
      .then(() => { wx.showToast({ title: item.enabled ? '已停用' : '已启用', icon: 'success' }); this.loadFreight(); })
      .catch((err) => wx.showToast({ title: (err && err.message) || '操作失败', icon: 'none' }));
  },

  onFreightDelete(e) {
    const item = (e.currentTarget.dataset && e.currentTarget.dataset.item) || null;
    if (!item) return;
    const self = this;
    wx.showModal({
      title: '删除运费模板',
      content: '确定删除「' + item.name + '」及其地区规则吗？',
      success(res) {
        if (!res.confirm) return;
        api.deleteFreightTemplate(item.id)
          .then(() => { wx.showToast({ title: '已删除', icon: 'success' }); self.loadFreight(); })
          .catch((err) => wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' }));
      }
    });
  },

  loadLowStock() {
    api.getLowStock().then((res) => {
      this.setData({
        lowStock: (res && res.list) || [],
        lowTotal: (res && res.total) || 0,
        outOfStock: (res && res.out_of_stock) || 0,
        lowCount: (res && res.low_stock) || 0
      });
    }).catch(() => {});
  },

  loadInvoices() {
    api.adminInvoices().then((list) => {
      // 待开票优先
      const arr = list || [];
      arr.sort((a, b) => (a.status === 'pending' ? -1 : 1) - (b.status === 'pending' ? -1 : 1));
      this.setData({ invoices: arr });
    }).catch(() => {});
  },

  loadReviews() {
    api.adminReviews().then((res) => {
      const list = (res && res.list) || res || [];
      const withStars = list.map((r) => Object.assign({}, r, {
        stars: '★★★★★'.slice(0, r.rating || 0) + '☆☆☆☆☆'.slice(0, 5 - (r.rating || 0))
      }));
      this.setData({ reviews: withStars });
    }).catch(() => {});
  },

  onTab(e) {
    this.setData({ activeTab: e.detail.index });
  },

  // ----------------- 补货弹窗 -----------------
  openRestock(e) {
    const item = e.currentTarget.dataset.item;
    this.setData({ popup: 'restock', popupItem: item, popupInput: '', popupErr: '' });
  },

  // ----------------- 开票弹窗 -----------------
  openInvoice(e) {
    const item = e.currentTarget.dataset.item;
    this.setData({ popup: 'invoice', popupItem: item, popupInput: '', popupErr: '' });
  },

  // ----------------- 回复弹窗 -----------------
  openReply(e) {
    const item = e.currentTarget.dataset.item;
    this.setData({ popup: 'reply', popupItem: item, popupInput: item.merchant_reply || '', popupErr: '' });
  },

  onPopupInput(e) { this.setData({ popupInput: e.detail }); },

  closePopup() { this.setData({ popup: '', popupItem: null, popupInput: '', popupErr: '' }); },

  confirmPopup() {
    if (this.data.submitting) return;
    const { popup, popupItem, popupInput } = this.data;
    const val = (popupInput || '').trim();
    if (popup === 'restock') {
      const count = parseInt(val, 10);
      if (!count || count <= 0) { this.setData({ popupErr: '请输入大于 0 的补货数量' }); return; }
      this.setData({ submitting: true });
      api.restockProduct(popupItem.pid, { variant_name: popupItem.variant_name, count: count })
        .then(() => { this.setData({ submitting: false }); wx.showToast({ title: '已补货', icon: 'success' }); this.closePopup(); this.loadLowStock(); })
        .catch((err) => { this.setData({ submitting: false, popupErr: (err && err.message) || '补货失败' }); });
    } else if (popup === 'invoice') {
      this.setData({ submitting: true });
      api.issueInvoice(popupItem.invoice_no, { issued_no: val, email: popupItem.email })
        .then(() => { this.setData({ submitting: false }); wx.showToast({ title: '已开具', icon: 'success' }); this.closePopup(); this.loadInvoices(); })
        .catch((err) => { this.setData({ submitting: false, popupErr: (err && err.message) || '开票失败' }); });
    } else if (popup === 'reply') {
      if (!val) { this.setData({ popupErr: '回复内容不能为空' }); return; }
      this.setData({ submitting: true });
      api.replyReview(popupItem.id, val)
        .then(() => { this.setData({ submitting: false }); wx.showToast({ title: '已回复', icon: 'success' }); this.closePopup(); this.loadReviews(); })
        .catch((err) => { this.setData({ submitting: false, popupErr: (err && err.message) || '回复失败' }); });
    } else if (popup === 'freight') {
      const form = this.data.freightForm;
      if (!String(form.name || '').trim()) { this.setData({ popupErr: '请填写模板名称' }); return; }
      this.setData({ submitting: true });
      api.createFreightTemplate({
        name: String(form.name).trim(),
        charge_mode: form.charge_mode,
        first_qty: Number(form.first_qty) || 1,
        first_fee: Number(form.first_fee) || 0,
        add_qty: Number(form.add_qty) || 1,
        add_fee: Number(form.add_fee) || 0,
        free_threshold: Number(form.free_threshold) || 0,
        max_fee: Number(form.max_fee) || 0
      })
        .then(() => { this.setData({ submitting: false }); wx.showToast({ title: '已创建', icon: 'success' }); this.closePopup(); this.loadFreight(); })
        .catch((err) => { this.setData({ submitting: false, popupErr: (err && err.message) || '创建失败' }); });
    } else if (popup === 'freightRule') {
      const rf = this.data.ruleForm;
      if (!rf.template_id) { this.setData({ popupErr: '缺少运费模板' }); return; }
      this.setData({ submitting: true });
      api.createFreightRule({
        template_id: rf.template_id,
        province: String(rf.province).trim(),
        city: String(rf.city || '').trim(),
        first_fee: Number(rf.first_fee) || 0,
        add_fee: Number(rf.add_fee) || 0,
        surcharge: Number(rf.surcharge) || 0,
        free_threshold: Number(rf.free_threshold) || 0
      })
        .then(() => { this.setData({ submitting: false }); wx.showToast({ title: '已创建', icon: 'success' }); this.closePopup(); this.loadFreight(); })
        .catch((err) => { this.setData({ submitting: false, popupErr: (err && err.message) || '创建失败' }); });
    }
    else if (popup === 'mkt') {
      const mkt = this.data.mktType;
      const f = this.data.mktForm;
      if (!String(f.title || '').trim()) { this.setData({ popupErr: '请填写活动标题' }); return; }
      let base, path, body;
      if (mkt === 'seckill') {
        if (!Number(f.price) || !Number(f.stock)) { this.setData({ popupErr: '请填写活动价与库存' }); return; }
        base = api.getSeckillBaseUrl(); path = '/api/seckill/activities';
        body = { title: f.title.trim(), pid: (f.pid || '').trim(), seckill_price: Number(f.price), total_stock: Number(f.stock), per_limit: Number(f.per_limit) || 1 };
      } else if (mkt === 'groupbuy') {
        if (!Number(f.price) || !Number(f.stock)) { this.setData({ popupErr: '请填写活动价与库存' }); return; }
        base = api.getGroupbuyBaseUrl(); path = '/api/groupbuy/activities';
        body = { title: f.title.trim(), pid: (f.pid || '').trim(), group_price: Number(f.price), total_stock: Number(f.stock), group_size: Number(f.group_size) || 2, valid_hours: Number(f.valid_hours) || 24 };
      } else {
        base = api.getLiveBaseUrl(); path = '/api/live/rooms';
        body = { title: f.title.trim(), pid: (f.pid || '').trim(), anchor: (f.anchor || '').trim() };
      }
      const token = wx.getStorageSync('token') || '';
      this.setData({ submitting: true });
      wx.request({
        url: base + path,
        method: 'POST',
        header: { 'content-type': 'application/json', Authorization: 'Bearer ' + token },
        data: body,
        success: (res) => {
          this.setData({ submitting: false });
          if (res.statusCode >= 200 && res.statusCode < 300) {
            wx.showToast({ title: '已创建', icon: 'success' });
            this.closePopup();
            if (mkt === 'seckill') this.loadSeckill();
            else if (mkt === 'groupbuy') this.loadGroupbuy();
            else this.loadLive();
          } else {
            const msg = (res.data && res.data.message) || '创建失败';
            this.setData({ popupErr: msg });
          }
        },
        fail: () => { this.setData({ submitting: false, popupErr: '创建失败，请确认后端已启动' }); }
      });
    }
  }
});
