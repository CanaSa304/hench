const { createRenderer } = require('../../utils/rich.js');
const products = require('../../utils/products.js');

// 商品列表（商城入口）：点击任意商品卡片进入「商品详情页」。
// 详情页负责规格选择、库存、收藏、评价与加购。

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
  margin-top: 12px;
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
.products { display: flex; flex-direction: column; gap: 8px; }
.product {
  position: relative;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  padding: 16px 16px 14px;
  box-shadow: var(--md-elev-1);
  display: block;
}
.product-featured { box-shadow: 0 0 0 1px var(--md-primary), var(--md-elev-1); }
.product-tag {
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
.product-head { display: flex; align-items: center; }
.product-emoji { font-size: 26px; margin-right: 10px; color: #000000; }
.product-meta { display: flex; flex-direction: column; min-width: 0; }
.product-name { font-size: 16px; font-weight: 500; color: #000000; }
.product-spec { margin-top: 5px; font-size: 12px; color: #000000; }
.product-bottom { margin-top: 11px; display: flex; align-items: center; justify-content: space-between; }
.product-price { display: flex; align-items: baseline; color: #000000; }
.product-price-symbol { font-size: 13px; font-weight: 700; }
.product-price-num { font-size: 22px; font-weight: 700; margin: 0 2px; }
.product-price-free { font-size: 18px; font-weight: 700; }
.product-go { font-size: 13px; color: #000000; }
.footer {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 9px 16px calc(env(safe-area-inset-bottom) + 9px);
  background: var(--md-surface);
  box-shadow: 0 -1px 4px rgba(0,0,0,0.10), 0 -2px 8px rgba(0,0,0,0.08);
}
.btn-cart {
  display: block;
  height: 48px;
  line-height: 48px;
  border-radius: var(--md-radius);
  background: var(--md-primary);
  color: #000000;
  font-size: 15px;
  font-weight: 500;
  letter-spacing: 1px;
  text-align: center;
  border: none;
  box-shadow: var(--md-elev-1);
}
.empty { text-align: center; color: #000000; font-size: 13px; padding: 40px 0; }
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    products: []
  },

  onLoad(options) {
    this.__category = (options && options.category) || '';
    // 先用本地兜底目录渲染，再后台拉取真实目录
    this.setData({ products: products.getProducts(this.__category) }, () => this.render());
    this.loadProducts();
  },

  onShow() {
    // 首次进入由 onLoad 拉起，之后每次回到页面立即刷新（定时刷新由自动刷新引擎重放 loadProducts）
    if (this.__entered) this.loadProducts();
    this.__entered = true;
  },

  // 拉取商品目录（自动刷新引擎会定时重放此方法）
  loadProducts() {
    const self = this;
    const category = this.__category || '';
    return products.refresh()
      .then(function () {
        self.setData({ products: products.getProducts(category) }, function () { self.render(); });
      })
      .catch(function () { self.render(); });
  },

  onGoCart() { wx.switchTab({ url: '/pages/cart/cart' }); },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const data = this.data;

    const hero = d('hero',
      d('hero-bar') +
      d('hero-inner', t('hero-title', '恒睿聚达优选商城') + t('hero-subtitle', '高性能材料现货直供，点击商品查看详情'))
    );

    let body;
    if (data.products.length === 0) {
      body = d('empty', '暂无商品');
    } else {
      body = d('products',
        data.products.map(p => {
          const priceBlock = p.price > 0
            ? d('product-price', t('product-price-symbol', '¥') + t('product-price-num', String(p.price)))
            : d('product-price', t('product-price-free', '免费'));
          return e('a', 'product' + (p.featured ? ' product-featured' : ''),
            (p.tag ? d('product-tag', p.tag) : '') +
            d('product-head',
              t('product-emoji', p.emoji) +
              d('product-meta',
                t('product-name', p.name) +
                t('product-spec', p.spec || '', 'color:#000000')
              )
            ) +
            d('product-bottom',
              priceBlock +
              t('product-go', '查看详情 ›')
            ),
            '',
            { href: '/pages/product-detail/product-detail?id=' + encodeURIComponent(p.id) }
          );
        }).join('')
      );
    }

    const footer = d('footer',
      e('a', 'btn-cart', '去购物车', '', { href: 'action:onGoCart' })
    );

    return d('page', hero + d('section-title', '全部商品') + body + footer);
  }
});
