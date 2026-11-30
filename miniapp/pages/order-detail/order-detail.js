const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');
const refund = require('../../utils/refund.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page { min-height: 100vh; box-sizing: border-box; background: var(--md-bg); padding: 12px 16px calc(env(safe-area-inset-bottom) + 16px); }
.od-card { background: var(--md-surface); border: none; border-radius: var(--md-radius-lg); padding: 16px; margin-bottom: 12px; box-shadow: var(--md-elev-1); }
.od-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.od-no { font-size: 15px; font-weight: 500; color: #000000; }
.od-status { font-size: 12px; font-weight: 500; padding: 2px 8px; border-radius: var(--md-radius-pill); }
.status-pending { color: #ed6c02; background: rgba(237,108,2,0.12); }
.status-paid { color: #000000; background: rgba(248,245,236,0.12); }
.status-shipped { color: #0288d1; background: rgba(2,136,209,0.12); }
.status-completed { color: #2e7d32; background: rgba(46,125,50,0.12); }
.status-cancelled { color: #000000; background: rgba(0,0,0,0.06); }
.od-row { display: flex; justify-content: space-between; padding: 7px 0; font-size: 13px; }
.od-label { color: #000000; }
.od-value { color: #000000; text-align: right; }
.od-items { padding: 12px 0; border-top: 1px solid var(--md-divider); border-bottom: 1px solid var(--md-divider); }
.od-item { display: flex; align-items: center; padding: 7px 0; }
.od-emoji { font-size: 20px; margin-right: 10px; }
.od-body { flex: 1; display: flex; flex-direction: column; }
.od-name { font-size: 14px; color: #000000; }
.od-sub { font-size: 12px; color: #000000; }
.od-total { font-size: 16px; font-weight: 600; color: #000000; text-align: right; padding-top: 12px; }
.od-actions { display: flex; gap: 10px; margin-top: 16px; }
.od-btn { flex: 1; text-align: center; padding: 11px 0; border-radius: var(--md-radius); font-size: 14px; font-weight: 500; border: 1px solid var(--md-divider); color: #000000; display: block; }
.od-btn-pay { border-color: var(--md-primary); color: #000000; }
.od-empty { display: flex; flex-direction: column; align-items: center; padding: 80px 0; }
.od-empty-text { font-size: 14px; color: #000000; }
`;

const rich = createRenderer(PAGE_WXSS);

const STATUS_TEXT = {
  pending: '待支付', paid: '已支付', shipped: '已发货', completed: '已完成', cancelled: '已取消'
};

const REFUND_TEXT = {
  pending: '退款审核中', approved: '退款已同意', rejected: '退款被拒绝', done: '退款完成'
};

const INV_TEXT = {
  pending: '开票审核中', issued: '已开具发票', rejected: '发票申请被拒绝'
};

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: { html: '', order: null, orderId: '', refundStatus: null, invoice: null },

  onLoad(options) {
    this.setData({ orderId: (options && options.id) ? String(options.id) : '' });
  },

  onShow() { this.loadOrder(); },

  loadOrder() {
    const id = this.data.orderId;
    if (!id) { this.render(); return; }
    api.getOrder(id)
      .then((order) => {
        this.setData({ order: order || null }, () => {
          this.checkRefund();
          this.checkInvoice();
          this.render();
        });
      })
      .catch(() => {
        this.setData({ order: null }, () => {
          this.checkRefund();
          this.render();
        });
      });
  },

  // 读取发票状态
  checkInvoice() {
    const id = this.data.orderId;
    if (!id) { this.setData({ invoice: null }); return; }
    api.getInvoice(id)
      .then((res) => { this.setData({ invoice: res || null }); })
      .catch(() => { this.setData({ invoice: null }); });
  },

  // 读取退款状态（后端优先，失败回退本地记录）
  checkRefund() {
    const id = this.data.orderId;
    if (!id) { this.setData({ refundStatus: null }); return; }
    api.getRefund(id)
      .then((res) => { this.setData({ refundStatus: res && res.status ? res.status : null }); })
      .catch(() => { this.setData({ refundStatus: id ? refund.getStatus(id) : null }); });
  },

  onPay() {
    const id = this.data.orderId;
    if (!id) return;
    wx.showLoading({ title: '发起支付' });
    api.payOrder(id)
      .then((res) => {
        wx.hideLoading();
        if (res && res.payParams) {
          wx.requestPayment(Object.assign({}, res.payParams, {
            success: () => { wx.showToast({ title: '支付成功', icon: 'success' }); this.loadOrder(); },
            fail: () => { wx.showToast({ title: '支付未完成', icon: 'none' }); }
          }));
        } else {
          wx.showToast({ title: '支付成功', icon: 'success' });
          this.loadOrder();
        }
      })
      .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '支付失败', icon: 'none' }); });
  },

  onCancel() {
    const id = this.data.orderId;
    if (!id) return;
    wx.showModal({
      title: '取消订单',
      content: '确定取消该订单吗？',
      success: (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '取消中' });
        api.cancelOrder(id)
          .then(() => { wx.hideLoading(); wx.showToast({ title: '已取消', icon: 'success' }); this.loadOrder(); })
          .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '取消失败', icon: 'none' }); });
      }
    });
  },

  onLogistics() {
    const o = this.data.order;
    if (!o) return;
    wx.navigateTo({
      url: '/pages/logistics/logistics?id=' + this.data.orderId + '&status=' + (o.status || '')
    });
  },

  onRefund() {
    wx.navigateTo({ url: '/pages/refund/refund?id=' + this.data.orderId });
  },

  onInvoice() {
    wx.navigateTo({ url: '/pages/invoice/invoice?id=' + this.data.orderId });
  },

  onConfirm() {
    const id = this.data.orderId;
    if (!id) return;
    const self = this;
    wx.showModal({
      title: '确认收货',
      content: '确认已收到商品？',
      success: (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '提交中' });
        api.confirmOrder(id)
          .then(() => { wx.hideLoading(); wx.showToast({ title: '已确认收货', icon: 'success' }); self.loadOrder(); })
          .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '操作失败', icon: 'none' }); });
      }
    });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const o = this.data.order;
    if (!o) {
      return d('page', d('od-empty', t('od-empty-text', '订单不存在或已删除')));
    }
    const rs = this.data.refundStatus;
    const items = (o.items || []).map((it) =>
      d('od-item',
        t('od-emoji', it.emoji || '🛍️') +
        d('od-body',
          t('od-name', it.name) +
          t('od-sub', (it.spec ? it.spec + ' · ' : '') + '¥' + Number(it.price).toFixed(2) + ' x' + it.count)
        )
      )
    ).join('');

    const inv = this.data.invoice;
    const invoiceAction = inv
      ? e('a', 'od-btn', '查看发票', '', { href: 'action:onInvoice' })
      : ((o.status === 'paid' || o.status === 'shipped' || o.status === 'completed')
          ? e('a', 'od-btn', '申请发票', '', { href: 'action:onInvoice' }) : '');

    const actions =
      (o.status === 'pending' ? e('a', 'od-btn od-btn-pay', '立即支付', '', { href: 'action:onPay' }) : '') +
      ((o.status === 'pending' || o.status === 'paid') ? e('a', 'od-btn od-btn-cancel', '取消订单', '', { href: 'action:onCancel' }) : '') +
      (o.status === 'shipped' ? e('a', 'od-btn od-btn-pay', '确认收货', '', { href: 'action:onConfirm' }) : '') +
      ((o.status === 'shipped' || o.status === 'completed') ? e('a', 'od-btn', '查看物流', '', { href: 'action:onLogistics' }) : '') +
      ((o.status === 'paid' || o.status === 'shipped') ? e('a', 'od-btn', '申请退款', '', { href: 'action:onRefund' }) : '') +
      invoiceAction;

    // 运费行（下单时由运费服务试算并落库）
    const freightFee = Number(o.freight_fee || 0);
    const freightRow = d('od-row',
      d('od-label', '运费') +
      t('od-value', freightFee > 0 ? ('¥' + freightFee.toFixed(2)) : '包邮')
    );

    // 会员折扣 / 积分抵扣
    const extraRows =
      (Number(o.member_discount || 0) > 0
        ? d('od-row', d('od-label', '会员折扣') + t('od-value', '- ¥' + Number(o.member_discount).toFixed(2)))
        : '') +
      (Number(o.points_value || 0) > 0
        ? d('od-row', d('od-label', '积分抵扣（' + (o.points_used || 0) + ' 分）') +
            t('od-value', '- ¥' + Number(o.points_value).toFixed(2)))
        : '');

    const discountRow = (Number(o.discount || 0) > 0)
      ? d('od-row', d('od-label', '优惠抵扣') + t('od-value', '- ¥' + Number(o.discount || 0).toFixed(2)))
      : '';

    return d('page',
      d('od-card',
        d('od-head',
          t('od-no', '订单 ' + o.order_no) +
          d('od-status status-' + o.status, STATUS_TEXT[o.status] || o.status)
        ) +
        d('od-row', d('od-label', '下单时间') + t('od-value', o.created_at || '-')) +
        (o.address ? d('od-row', d('od-label', '收货地址') + t('od-value', o.address)) : '') +
        (o.remark ? d('od-row', d('od-label', '备注') + t('od-value', o.remark)) : '') +
        (rs ? d('od-row', d('od-label', '退款状态') + t('od-value', REFUND_TEXT[rs] || rs)) : '') +
        (inv ? d('od-row', d('od-label', '发票状态') + t('od-value', INV_TEXT[inv.status] || inv.status)) : '') +
        d('od-items', items) +
        discountRow + extraRows + freightRow +
        d('od-row', d('od-label', '实付金额') + t('od-value', '¥' + Number(o.paid_amount || 0).toFixed(2))) +
        t('od-total', '商品合计 ¥' + Number(o.total_amount || 0).toFixed(2)) +
        (actions ? d('od-actions', actions) : '')
      )
    );
  }
});
