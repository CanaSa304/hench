const { createRenderer } = require('../../utils/rich.js');
const cart = require('../../utils/cart');

// 订阅计划：只展示可选方案，不预置购物车内容；仅用户点击「加入购物车」才写入。
const PLANS = [
  { id: 'monthly', name: '月度订阅', emoji: '📦', price: 99, spec: '按月订阅 · 随时取消', tag: '', featured: false },
  { id: 'quarterly', name: '季度订阅', emoji: '🚀', price: 269, spec: '按季订阅 · 立省 ¥28', tag: '推荐', featured: true },
  { id: 'yearly', name: '年度订阅', emoji: '👑', price: 899, spec: '按年订阅 · 立省 25%', tag: '超值', featured: false }
];

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 0 16px calc(env(safe-area-inset-bottom) + 100px);
}
.hero {
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius-lg);
  overflow: hidden;
  box-shadow: var(--md-elev-1);
}
.hero-bar { height: 5px; background: var(--md-primary); }
.hero-inner {
  padding: 22px 20px 20px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.hero-title { font-size: 22px; font-weight: 500; color: #000000; line-height: 1.15; letter-spacing: -0.5px; }
.hero-subtitle { margin-top: 7px; font-size: 13px; color: #000000; line-height: 1.5; }
.section-title {
  margin: 24px 0 12px;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 1px;
  text-transform: uppercase;
  color: #000000;
}
.plans { display: flex; flex-direction: column; gap: 8px; }
.plan {
  position: relative;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  padding: 18px 16px 16px;
  box-shadow: var(--md-elev-1);
}
.plan-featured { box-shadow: 0 0 0 1px var(--md-primary), var(--md-elev-1); }
.plan-tag {
  position: absolute;
  top: 0;
  right: 0;
  background: var(--md-primary);
  color: #000000;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.5px;
  padding: 4px 10px;
  border-radius: 0 0 0 var(--md-radius);
}
.plan-head { display: flex; align-items: center; }
.plan-emoji { font-size: 22px; margin-right: 8px; color: #000000; }
.plan-name { font-size: 16px; font-weight: 500; color: #000000; }
.plan-spec { display: block; margin-top: 7px; font-size: 13px; color: #000000; }
.plan-price { margin-top: 11px; display: flex; align-items: baseline; color: #000000; }
.plan-price-symbol { font-size: 14px; font-weight: 700; }
.plan-price-num { font-size: 24px; font-weight: 700; margin: 0 3px; }
.plan-price-unit { font-size: 12px; color: #000000; }
.plan-radio { position: absolute; right: 16px; bottom: 16px; }
.plan-dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1px solid var(--md-on-surface-medium);
  box-sizing: border-box;
  background: var(--md-surface);
}
.auto-tip {
  margin-top: 14px;
  display: flex;
  align-items: center;
  background: rgba(248, 245, 236, 0.10);
  border: 1px solid var(--md-primary);
  border-radius: var(--md-radius);
  padding: 11px 14px;
}
.auto-tip-icon { font-size: 15px; margin-right: 7px; color: #000000; }
.auto-tip-text { font-size: 13px; color: #000000; font-weight: 500; }
.footer {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  gap: 10px;
  padding: 9px 16px calc(env(safe-area-inset-bottom) + 9px);
  background: var(--md-surface);
  box-shadow: 0 -1px 4px rgba(0,0,0,0.10), 0 -2px 8px rgba(0,0,0,0.08);
}
.btn-cart, .btn-add {
  flex: 1;
  height: 48px;
  line-height: 48px;
  border-radius: var(--md-radius);
  font-size: 15px;
  font-weight: 500;
  letter-spacing: 1px;
  text-align: center;
  border: none;
}
.btn-cart { background: transparent; color: #000000; border: 1px solid var(--md-primary); }
.btn-add { background: var(--md-primary); color: #000000; box-shadow: var(--md-elev-1); }
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    plans: PLANS,
    selectedId: 'quarterly',
    added: false,
    adding: false
  },

  onLoad(options) {
    const id = (options && options.planId) || 'quarterly';
    this.setData({ selectedId: id }, () => this.render());
  },

  onSelect(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    this.setData({ selectedId: id, added: false }, () => this.render());
  },

  // 只有用户主动点击「加入购物车」才写入，页面本身不预置任何条目
  addPlanToCart(id) {
    if (this.data.adding) return;
    const plan = this.data.plans.find(p => p.id === id);
    if (!plan) return;
    this.setData({ adding: true });
    try {
      cart.addItem({
        emoji: plan.emoji,
        name: '订阅 · ' + plan.name,
        spec: plan.spec,
        price: plan.price,
        count: 1
      });
      wx.showToast({ title: '已加入购物车', icon: 'success' });
      this.setData({ added: true, adding: false }, () => this.render());
    } catch (err) {
      console.error('[subscribe] 加购失败', err);
      wx.showToast({ title: '加购失败', icon: 'none' });
      this.setData({ adding: false });
    }
  },

  onAddToCart() {
    if (this.data.adding) return;
    this.addPlanToCart(this.data.selectedId);
  },
  onGoCart() { wx.switchTab({ url: '/pages/cart/cart' }); },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t } = rich;
    const data = this.data;

    const hero = d('hero',
      d('hero-bar') +
      d('hero-inner',
        t('hero-title', '恒睿聚达订阅服务') +
        t('hero-subtitle', '选择适合您的订阅方案，享持续材料与服务支持')
      )
    );

    const plans = d('plans',
      data.plans.map(p => {
        const active = p.id === data.selectedId;
        const planExtra = active ? 'background:#f8f5ec;color:#000000;' : '';
        const nameColor = '#000000';
        const specColor = '#000000';
        const dotOn = active
          ? 'border-color:#f8f5ec;background:#f8f5ec;box-shadow:inset 0 0 0 3px #FFFFFF;'
          : '';
        return d('plan' + (p.featured ? ' plan-featured' : '') + (active ? ' plan-active' : ''), planExtra,
          (p.tag ? d('plan-tag', p.tag) : '') +
          d('plan-head', t('plan-emoji', p.emoji) + t('plan-name', p.name, 'color:' + nameColor)) +
          t('plan-spec', p.spec, 'color:' + specColor) +
          d('plan-price',
            t('plan-price-symbol', '¥') + t('plan-price-num', String(p.price)) + t('plan-price-unit', '/ 期')
          ) +
          d('plan-radio', d('plan-dot', '', dotOn))
        );
      }).join('')
    );

    let footerExtra = '';
    if (data.added) footerExtra = d('auto-tip',
      t('auto-tip-icon', '✅') + t('auto-tip-text', '已将所选方案加入购物车')
    );

    const footer = d('footer',
      d('btn-cart', '去购物车') +
      d('btn-add', data.added ? '再次加入购物车' : '加入购物车')
    );

    return d('page', hero + d('section-title', '订阅方案') + plans + footerExtra + footer);
  }
});
