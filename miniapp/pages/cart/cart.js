const { createRenderer } = require('../../utils/rich.js');
const cart = require('../../utils/cart');
const api = require('../../utils/api');
const address = require('../../utils/address.js');
const productsUtil = require('../../utils/products.js');
const tabbarReserve = require('../../utils/tabbarReserve.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.cart-page {
  min-height: 100vh;
  background: var(--md-bg);
  /* 只预留结算栏高度；悬浮 tabBar 的高度由页面底部占位 view 动态撑开 */
  padding-bottom: 75px;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 100px;
}
.empty-emoji { font-size: 60px; }
.empty-text { font-size: 15px; color: #000000; margin: 15px 0 20px; }
.empty-btn {
  background: var(--md-primary);
  color: #000000;
  border-radius: var(--md-radius);
  border: none;
  font-weight: 500;
  box-shadow: var(--md-elev-1);
  padding: 0 24px;
  line-height: 2.6;
}
.cart-list { padding: 12px 16px; }
.cart-item {
  display: flex;
  align-items: center;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  padding: 12px;
  margin-bottom: 8px;
  box-shadow: var(--md-elev-1);
}
.item-visual {
  width: 60px;
  height: 60px;
  border-radius: var(--md-radius);
  background: var(--md-surface-2);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: hidden;
}
.item-emoji { font-size: 32px; }
.item-body { flex: 1; margin-left: 11px; min-width: 0; }
.item-name { font-size: 15px; font-weight: 500; color: #000000; display: block; margin-bottom: 9px; }
.item-spec { font-size: 12px; color: #000000; margin: 4px 0 9px; display: block; }
.item-bottom { display: flex; align-items: center; justify-content: space-between; }
.item-price { font-size: 16px; font-weight: 700; color: #000000; }
.stepper { display: flex; align-items: center; border: 1px solid var(--md-divider); border-radius: var(--md-radius); overflow: hidden; }
.step-btn {
  width: 28px;
  height: 28px;
  line-height: 28px;
  text-align: center;
  font-size: 18px;
  font-weight: 700;
  color: #000000;
  background: var(--md-surface);
}
.step-num { min-width: 32px; text-align: center; font-size: 14px; font-weight: 700; color: #000000; }
.item-remove { font-size: 18px; padding: 5px 3px 5px 8px; margin-left: 4px; color: #000000; }
/* 结算栏已移到页面 WXML 原生 view（见 cart.wxml / cart.wxss） */
.cart-coupon {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  /* 左右 16px 与 .cart-list 一致，内部 12px 与 .cart-item 一致，保证卡片及文字同时对齐 */
  padding: 12px;
  margin: 0 16px 8px;
  box-shadow: var(--md-elev-1);
}
.cart-coupon-label { font-size: 14px; font-weight: 500; color: #000000; }
.cart-coupon-value { font-size: 14px; font-weight: 700; color: #000000; }
.cart-coupon-hint { font-size: 13px; color: #000000; }
`;

const rich = createRenderer(PAGE_WXSS);

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    items: [],
    total: 0,
    loading: false,
    pendingItems: [],
    pendingCoupon: '',
    couponDiscount: 0,
    membership: null,
    useMemberDiscount: false,
    memberDiscount: 0,
    usePoints: false,
    pointsValue: 0,
    maxPointsRedeem: 0,
    // shipAddress 为结算选择的收货地址（全店包邮，不再计算运费）
    shipAddress: null,
    // 应付金额（页面原生结算栏展示）
    payable: '0.00',
    // 悬浮 tabBar 实际占用的高度（px）：先用设计常量兜底，onShow 再实测校准
    tabbarReserve: tabbarReserve.fallbackHeight()
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 });
    }
    // 量到悬浮栏真实高度后重绘，让固定结算栏恰好停在悬浮栏上方
    tabbarReserve.onShow(this).then(() => this.render());
    this.loadCart();
  },

  // 滑到底部：再次校准预留高度，保证最后一条商品不被遮住
  onReachBottom() {
    tabbarReserve.onReachBottom(this).then(() => this.render());
  },

  loadCart() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    let items = cart.getItems();
    this.applyItems(items);
    api.getCart()
      .then(res => {
        const serverList = (res && res.list) || [];
        const merged = cart.mergeFromServer(serverList);
        this.applyItems(merged);
      })
      .catch(() => {})
      .finally(() => { this.setData({ loading: false }); });
    this.loadMembership();
  },

  // 自动刷新：只同步服务端购物车条目，不重置积分抵扣 / 会员折扣等用户选择
  // （由 utils/liveRefresh.js 定时重放）
  loadCartItems() {
    return api.getCart()
      .then((res) => {
        const merged = cart.mergeFromServer((res && res.list) || []);
        this.applyItems(merged);
      })
      .catch(() => {});
  },

  // 拉取会员信息，计算会员折扣与可抵扣积分（不影响主流程）
  loadMembership() {
    const self = this;
    api.getMembership()
      .then(function (info) {
        if (!info || !info.tier) { self.setData({ membership: null }); return; }
        const rate = parseFloat(info.tier.discount_rate || 1);
        const cashRate = parseInt(info.pointsCashRate || 100);
        const maxRatio = parseFloat(info.maxRedeemRatio || 0);
        const total = self.data.total;
        const memberDiscount = (rate < 1 && total > 0) ? Math.round(total * (1 - rate) * 100) / 100 : 0;
        const maxPoints = Math.min(
          parseInt(info.points || 0),
          Math.floor(total * maxRatio * cashRate)
        );
        self.setData({
          membership: info,
          useMemberDiscount: rate < 1,
          memberDiscount: memberDiscount,
          maxPointsRedeem: maxPoints,
          pointsValue: 0
        }, () => self.render());
      })
      .catch(function () { self.setData({ membership: null }); });
  },

  applyItems(items) {
    // 勾选框已移除：购物车内所有商品默认全部参与结算。
    // 历史条目 / 服务端条目可能残留 checked:false，这里统一视为已选，避免合计漏算。
    const list = (items || []).map(function (it) {
      return it && it.checked === false ? Object.assign({}, it, { checked: true }) : it;
    });
    this.fillCovers(list);
    const total = list.reduce(function (sum, it) {
      return sum + (it ? it.price * it.count : 0);
    }, 0);
    this.setData({ items: list, total: Math.round(total * 100) / 100 });
    this.recomputeBenefits();
  },

  // 用商品服务的实时目录补全条目封面（按 pid 优先、名称兜底）：
  // 历史条目和仅来自服务端的条目没有 cover 字段，这里补上并写回本地缓存，
  // 购物车商品图就不会再退化成 emoji 占位。
  fillCovers(list) {
    const items = list || this.data.items || [];
    if (!items.length) return 0;
    const byPid = {};
    const byName = {};
    (productsUtil.getProducts() || []).forEach(function (p) {
      const cover = (p && p.cover) || '';
      if (!cover) return;
      const pid = String((p && (p.id || p.pid)) || '');
      if (pid) byPid[pid] = cover;
      const name = String((p && p.name) || '');
      if (name) byName[name] = cover;
    });
    const covers = {};
    items.forEach(function (it) {
      if (!it || it.cover) return;
      const cover = byPid[String(it.pid || '')] || byName[String(it.name || '')] || '';
      if (!cover) return;
      it.cover = cover;
      covers[String(it.id)] = cover;
    });
    const filled = Object.keys(covers).length;
    if (filled) cart.setCovers(covers);
    // 直接进购物车时商品目录可能还没同步：拉一次真实目录后重绘
    const missing = items.some(function (it) { return it && !it.cover; });
    if (missing && !productsUtil.hasCatalog()) this.refreshCatalog();
    return filled;
  },

  // 同步真实商品目录，仅为补全封面，失败静默（保持 emoji 占位）
  refreshCatalog() {
    if (this._catalogRefreshing) return;
    this._catalogRefreshing = true;
    const self = this;
    productsUtil.refreshLive()
      .then(function () {
        self._catalogRefreshing = false;
        if (self.fillCovers(self.data.items)) self.render();
      })
      .catch(function () { self._catalogRefreshing = false; });
  },

  // 根据最新合计金额重算会员折扣与可抵扣积分
  recomputeBenefits() {
    const m = this.data.membership;
    const total = this.data.total;
    if (!m || !m.tier) { this.setData({ memberDiscount: 0, maxPointsRedeem: 0, pointsValue: 0 }, () => this.render()); return; }
    const rate = parseFloat(m.tier.discount_rate || 1);
    const cashRate = parseInt(m.pointsCashRate || 100);
    const maxRatio = parseFloat(m.maxRedeemRatio || 0);
    const memberDiscount = (rate < 1 && total > 0) ? Math.round(total * (1 - rate) * 100) / 100 : 0;
    const maxPoints = Math.min(parseInt(m.points || 0), Math.floor(total * maxRatio * cashRate));
    const pointsValue = this.data.usePoints ? Math.round((maxPoints / cashRate) * 100) / 100 : 0;
    this.setData({
      useMemberDiscount: rate < 1,
      memberDiscount: memberDiscount,
      maxPointsRedeem: maxPoints,
      pointsValue: pointsValue
    }, () => this.render());
  },

  // 选择收货地址（全店包邮，仅用于下单收货）
  onSelectAddress() {
    const self = this;
    wx.navigateTo({
      url: '/pages/address/address?mode=select',
      events: {
        selectedAddress: (addr) => {
          self.setData({ shipAddress: addr || null }, () => self.render());
        }
      }
    });
  },

  onTogglePoints() {
    if (this.data.maxPointsRedeem <= 0) {
      wx.showToast({ title: '暂无可抵扣积分', icon: 'none' });
      return;
    }
    this.setData({ usePoints: !this.data.usePoints }, () => this.recomputeBenefits());
  },

  onStepper(params) {
    const id = params && params.item;
    const delta = Number((params && params.delta) || 0);
    if (!id || !delta) return;
    const it = this.data.items.find(x => String(x.id) === String(id));
    if (!it) return;
    const count = Math.max(1, it.count + delta);
    this.applyItems(cart.patchItem(id, { count: count }));
  },

  onRemove(params) {
    const id = params && params.item;
    if (!id) return;
    this.applyItems(cart.removeItem(id));
  },

  onCheckout() {
    if (this._creating) return;
    // 无勾选：车内商品全部参与结算
    const all = this.data.items;
    if (all.length === 0) {
      wx.showToast({ title: '购物车是空的', icon: 'none' });
      return;
    }
    const items = all.map(it => ({
      id: it.id,
      emoji: it.emoji, name: it.name, spec: it.spec, price: it.price, count: it.count,
      pid: it.pid || '', variant: it.variant || it.spec || ''
    }));
    this.setData({ pendingItems: items });
    // 进入地址选择（无地址时可在该页新建），选中后通过 eventChannel 回传
    const self = this;
    wx.navigateTo({
      url: '/pages/address/address?mode=select',
      events: {
        selectedAddress: (addr) => { self.doCreateOrder(addr); }
      }
    });
  },

  // 选择优惠券（结算栏点击）
  onSelectCoupon() {
    const self = this;
    wx.navigateTo({
      url: '/pages/coupon/coupon?mode=select',
      events: {
        selectedCoupon: (c) => {
          const code = c && c.code ? c.code : '';
          if (!code) { self.setData({ pendingCoupon: '', couponDiscount: 0 }); self.render(); return; }
          api.validateCoupon(code, self.data.total)
            .then((res) => {
              if (res && res.valid) {
                self.setData({ pendingCoupon: code, couponDiscount: res.discount || 0 }, () => self.render());
              } else {
                self.setData({ pendingCoupon: '', couponDiscount: 0 }, () => self.render());
                wx.showToast({ title: '优惠券不可用', icon: 'none' });
              }
            })
            .catch(() => {
              self.setData({ pendingCoupon: '', couponDiscount: 0 }, () => self.render());
              wx.showToast({ title: '优惠券校验失败', icon: 'none' });
            });
        }
      }
    });
  },

  doCreateOrder(addr) {
    const items = this.data.pendingItems || [];
    if (!items.length || this._creating) return;
    this._creating = true;
    const addressText = address.format(addr);
    wx.showLoading({ title: '提交中', mask: true });
    const couponCode = this.data.pendingCoupon || '';
    const payload = { items: items, address: addressText };
    if (addr) {
      // 全店包邮：仅回传地区信息用于订单记录，服务端不再计算运费
      const parts = (addr.region || '').split(/\s+/);
      payload.province = addr.province || parts[0] || '';
      payload.city = addr.city || parts[1] || '';
      payload.district = addr.district || parts[2] || '';
      this.setData({ shipAddress: addr });
    }
    if (couponCode) payload.coupon_code = couponCode;
    if (this.data.useMemberDiscount) payload.use_member_discount = true;
    if (this.data.usePoints && this.data.maxPointsRedeem > 0) payload.use_points = this.data.maxPointsRedeem;
    api.createOrder(payload)
      .then((order) => {
        items.forEach(it => cart.removeItem(it.id));
        this.applyItems(cart.getItems());
        this.setData({ pendingItems: [], pendingCoupon: '', couponDiscount: 0 });
        wx.hideLoading();
        wx.showToast({ title: '下单成功', icon: 'success' });
        const id = (order && (order.id !== undefined ? order.id : order.order_no)) || '';
        setTimeout(() => {
          wx.navigateTo({ url: '/pages/orders/orders' + (id ? '?highlight=' + id : '') });
        }, 500);
      })
      .catch((err) => {
        this._creating = false;
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '下单失败', icon: 'none' });
      });
  },

  onGoShopping() { wx.switchTab({ url: '/pages/recommend/recommend' }); },

  goMembership() { wx.navigateTo({ url: '/pages/membership/membership' }); },

  // 应付金额 = 商品合计 - 优惠（包邮，不计运费；供页面原生结算栏展示）
  computePayable() {
    const data = this.data;
    const saved = (data.couponDiscount || 0) + (data.memberDiscount || 0) + (data.pointsValue || 0);
    return Math.max(0, (data.total || 0) - saved).toFixed(2);
  },

  render() {
    this.setData({ html: this.buildHtml(), payable: this.computePayable() });
  },

  buildHtml() {
    const { d, t, e, img } = rich;
    const data = this.data;

    if (data.items.length === 0) {
      return d('cart-page',
        d('empty',
          t('empty-emoji', '🛒') +
          t('empty-text', '购物车还是空的') +
          e('a', 'empty-btn', '去逛逛', '', { href: 'action:onGoShopping' })
        )
      );
    }

    const list = d('cart-list',
      data.items.map(item => {
        // 无勾选框：车内商品一律参与结算
        const stepper = d('stepper',
          e('a', 'step-btn', '−', '', { href: 'action:onStepper?item=' + encodeURIComponent(item.id) + '&delta=-1' }) +
          d('step-num', String(item.count)) +
          e('a', 'step-btn', '+', '', { href: 'action:onStepper?item=' + encodeURIComponent(item.id) + '&delta=1' })
        );
        // 商品图：优先封面，未配置封面时回退 emoji 占位，避免缩略图塌陷
        const cover = item.cover ? esc(api.absoluteUrl(item.cover)).replace(/'/g, '%27') : '';
        const visual = d('item-visual',
          cover
            ? img(cover, 'width:60px;height:60px;display:block;object-fit:cover;')
            : t('item-emoji', item.emoji)
        );
        return d('cart-item',
          visual +
          d('item-body',
            t('item-name', item.name) +
            d('item-bottom', t('item-price', '¥' + item.price) + stepper)
          ) +
          e('a', 'item-remove', '🗑️', '', { href: 'action:onRemove?item=' + encodeURIComponent(item.id) })
        );
      }).join('')
    );

    const couponRow = d('cart-coupon',
      t('cart-coupon-label', '优惠券') +
      (data.pendingCoupon
        ? e('a', 'cart-coupon-value', '-¥' + data.couponDiscount.toFixed(2) + ' ›', '', { href: 'action:onSelectCoupon' })
        : e('a', 'cart-coupon-hint', '选择优惠券 ›', '', { href: 'action:onSelectCoupon' }))
    );

    // 会员折扣行（自动享受，按当前等级折扣率）
    let memberRow = '';
    if (data.membership && data.membership.tier && data.memberDiscount > 0) {
      memberRow = d('cart-coupon',
        t('cart-coupon-label', '会员折扣（' + esc(data.membership.tier.name) + '）') +
        e('a', 'cart-coupon-value', '-¥' + data.memberDiscount.toFixed(2) + ' ›', '', { href: 'action:goMembership' })
      );
    }

    // 积分抵扣行（可开关）
    let pointsRow = '';
    if (data.membership && data.maxPointsRedeem > 0) {
      const cashRate = data.membership.pointsCashRate || 100;
      const maxYuan = (data.maxPointsRedeem / cashRate).toFixed(2);
      pointsRow = d('cart-coupon',
        t('cart-coupon-label', '积分抵扣（剩 ' + data.membership.points + '，最多抵 ¥' + maxYuan + '）') +
        e('a', 'cart-coupon-value', data.usePoints ? ('已抵 ¥' + data.pointsValue.toFixed(2) + ' ✓') : '去使用 ›',
          '', { href: 'action:onTogglePoints' })
      );
    }

    // 配送地址行（全店包邮，运费恒为 0，不再展示运费金额 / 包邮进度）
    const addr = data.shipAddress;
    const addrText = addr
      ? ((addr.region || '') + ' ' + (addr.detail || '')).trim() || (addr.name || '已选地址')
      : '选择收货地址';
    const freightRow = d('cart-coupon',
      t('cart-coupon-label', esc(addrText)) +
      e('a', 'cart-coupon-value', addr ? '包邮 ✓' : '选择地址 ›', '', { href: 'action:onSelectAddress' })
    );

    // 已优惠汇总
    const saved = (data.couponDiscount || 0) + (data.memberDiscount || 0) + (data.pointsValue || 0);
    const summary = saved > 0
      ? d('cart-coupon', t('cart-coupon-hint', '已优惠 ¥' + saved.toFixed(2)))
      : '';

    // 结算栏由 cart.wxml 的原生 view 渲染：
    // 若继续放在 mp-html 的 HTML 里，position:fixed 会以内容容器为参照，
    // 再叠加 tabbarReserve 的 bottom 偏移，整条栏会被顶到屏幕中间。
    return d('cart-page', list + freightRow + summary + couponRow + memberRow + pointsRow);
  }
});
