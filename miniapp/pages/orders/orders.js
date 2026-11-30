const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page { min-height: 100vh; box-sizing: border-box; background: var(--md-bg); padding: 12px 16px calc(env(safe-area-inset-bottom) + 16px); }
.order-card { background: var(--md-surface); border: none; border-radius: var(--md-radius-lg); padding: 14px; margin-bottom: 12px; box-shadow: var(--md-elev-1); }
.order-hl { outline: 2px solid var(--md-primary); }
.order-head { display: flex; align-items: center; justify-content: space-between; padding-bottom: 10px; border-bottom: 1px solid var(--md-divider); }
.order-no { font-size: 13px; font-weight: 500; color: #000000; }
.order-status { font-size: 12px; font-weight: 500; padding: 2px 8px; border-radius: var(--md-radius-pill); }
.status-pending { color: #ed6c02; background: rgba(237,108,2,0.12); }
.status-paid { color: #000000; background: rgba(248,245,236,0.12); }
.status-shipped { color: #0288d1; background: rgba(2,136,209,0.12); }
.status-completed { color: #2e7d32; background: rgba(46,125,50,0.12); }
.status-cancelled { color: #000000; background: rgba(0,0,0,0.06); }
.order-items { padding: 10px 0; }
.order-item { display: flex; align-items: center; padding: 6px 0; }
.oi-emoji { font-size: 20px; margin-right: 10px; }
.oi-body { flex: 1; display: flex; flex-direction: column; }
.oi-name { font-size: 14px; color: #000000; }
.oi-price { font-size: 12px; color: #000000; }
.oi-count { font-size: 12px; color: #000000; }
.order-foot { display: flex; align-items: center; justify-content: space-between; padding-top: 10px; border-top: 1px solid var(--md-divider); }
.order-total { font-size: 14px; font-weight: 600; color: #000000; }
.order-actions { display: flex; gap: 8px; }
.obtn { font-size: 13px; font-weight: 500; padding: 6px 14px; border-radius: var(--md-radius); border: 1px solid var(--md-divider); color: #000000; display: block; }
.obtn-pay { border-color: var(--md-primary); color: #000000; }
.obtn-cancel { border-color: var(--md-divider); color: #000000; }
.obtn-detail { border-color: var(--md-divider); color: #000000; }
.empty { display: flex; flex-direction: column; align-items: center; padding: 80px 0; }
.empty-emoji { font-size: 48px; margin-bottom: 12px; }
.empty-text { font-size: 14px; color: #000000; margin-bottom: 16px; }
.empty-btn { background: var(--md-primary); color: #000000; font-size: 14px; font-weight: 500; padding: 8px 20px; border-radius: var(--md-radius); display: block; }
.foot { text-align: center; font-size: 12px; color: #000000; padding: 16px 0; }
`;

const rich = createRenderer(PAGE_WXSS);

const STATUS_TEXT = {
  pending: '待支付', paid: '已支付', shipped: '已发货', completed: '已完成', cancelled: '已取消'
};

const PAGE_SIZE = 10;

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: { html: '', orders: [], loading: false, finished: false, page: 1, highlight: '' },

  onLoad(options) {
    this.setData({ highlight: (options && options.highlight) ? String(options.highlight) : '' });
  },

  onShow() { this.loadOrders(true); },

  // 上拉加载更多
  onReachBottom() { this.loadOrders(false); },

  loadOrders(reset) {
    if (this.data.loading) return;
    if (!reset && this.data.finished) return;
    const page = reset ? 1 : this.data.page + 1;
    this.setData({ loading: true });
    api.getOrders('', page, PAGE_SIZE)
      .then((list) => {
        const arr = list || [];
        const orders = reset ? arr : this.data.orders.concat(arr);
        this.setData({
          orders: orders,
          page: page,
          loading: false,
          finished: arr.length < PAGE_SIZE
        }, () => this.render());
      })
      .catch(() => {
        this.setData({ loading: false }, () => this.render());
      });
  },

  onPay(params) {
    const id = params && params.id;
    if (!id) return;
    wx.showLoading({ title: '发起支付' });
    api.payOrder(id)
      .then((res) => {
        wx.hideLoading();
        if (res && res.payParams) {
          wx.requestPayment(Object.assign({}, res.payParams, {
            success: () => { wx.showToast({ title: '支付成功', icon: 'success' }); this.loadOrders(true); },
            fail: () => { wx.showToast({ title: '支付未完成', icon: 'none' }); }
          }));
        } else {
          wx.showToast({ title: '支付成功', icon: 'success' });
          this.loadOrders(true);
        }
      })
      .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '支付失败', icon: 'none' }); });
  },

  onCancel(params) {
    const id = params && params.id;
    if (!id) return;
    wx.showModal({
      title: '取消订单',
      content: '确定取消该订单吗？',
      success: (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '取消中' });
        api.cancelOrder(id)
          .then(() => { wx.hideLoading(); wx.showToast({ title: '已取消', icon: 'success' }); this.loadOrders(true); })
          .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '取消失败', icon: 'none' }); });
      }
    });
  },

  onDetail(params) {
    const id = params && params.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/order-detail/order-detail?id=' + id });
  },

  onConfirm(params) {
    const id = params && params.id;
    if (!id) return;
    const self = this;
    wx.showModal({
      title: '确认收货',
      content: '确认已收到商品？',
      success: (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '提交中' });
        api.confirmOrder(id)
          .then(() => { wx.hideLoading(); wx.showToast({ title: '已确认收货', icon: 'success' }); self.loadOrders(true); })
          .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '操作失败', icon: 'none' }); });
      }
    });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    if (this.data.orders.length === 0 && !this.data.loading) {
      return d('page',
        d('empty', t('empty-emoji', '📦') + t('empty-text', '还没有订单') +
          e('a', 'empty-btn', '去逛逛', '', { href: '/pages/recommend/recommend' }))
      );
    }
    const hl = this.data.highlight;
    const cards = this.data.orders.map((o) => {
      const cls = 'order-card' + (String(o.id) === hl ? ' order-hl' : '');
      const items = o.items.map((it) =>
        d('order-item',
          t('oi-emoji', it.emoji || '🛍️') +
          d('oi-body',
            t('oi-name', it.name + (it.spec ? '（' + it.spec + '）' : '')) +
            t('oi-price', '¥' + (it.price * it.count).toFixed(2)) +
            t('oi-count', 'x' + it.count)
          )
        )
      ).join('');
      const actions =
        e('a', 'obtn obtn-detail', '查看', '', { href: 'action:onDetail?id=' + o.id }) +
        (o.status === 'pending' ? e('a', 'obtn obtn-pay', '支付', '', { href: 'action:onPay?id=' + o.id }) : '') +
        (o.status === 'shipped' ? e('a', 'obtn obtn-pay', '确认收货', '', { href: 'action:onConfirm?id=' + o.id }) : '') +
        ((o.status === 'pending' || o.status === 'paid') ? e('a', 'obtn obtn-cancel', '取消', '', { href: 'action:onCancel?id=' + o.id }) : '');
      return d(cls,
        d('order-head',
          t('order-no', '订单 ' + o.order_no) +
          d('order-status status-' + o.status, STATUS_TEXT[o.status] || o.status)
        ) +
        d('order-items', items) +
        d('order-foot',
          t('order-total', '合计 ¥' + Number(o.total_amount || 0).toFixed(2)) +
          d('order-actions', actions)
        )
      );
    }).join('');

    const foot = this.data.finished
      ? d('foot', '没有更多了')
      : d('foot', this.data.loading ? '加载中…' : '上拉加载更多');

    return d('page', cards + foot);
  }
});
