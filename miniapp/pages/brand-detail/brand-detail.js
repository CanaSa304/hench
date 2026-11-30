const { createRenderer } = require('../../utils/rich.js');
const products = require('../../utils/products.js');
const api = require('../../utils/api');

// 品牌旗舰店页：品牌介绍 + 该品牌下商品网格（支持排序与搜索入口）。
// 商品优先走商品服务（?brand_id 筛选），失败回退本地目录按 brand_id 过滤。

const PAGE_WXSS = `
.page { min-height: 100vh; box-sizing: border-box; background: var(--md-bg); padding: 0 0 calc(env(safe-area-inset-bottom) + 12px); }
.topbar {
  display: flex; align-items: center; background: var(--md-surface);
  padding: 10px 14px; padding-top: calc(10px + env(safe-area-inset-top));
  box-shadow: var(--md-elev-2);
}
.brand { font-size: 17px; font-weight: 500; color: #000000; flex: 1; }
.brand-sub { font-size: 11px; color: #000000; margin-top: 2px; }
.search-ico { font-size: 19px; color: #000000; padding: 4px 6px; }
.banner { background: linear-gradient(135deg, #f8f5ec 0%, #f8f5ec 100%); color: #000000; margin: 12px; border-radius: var(--md-radius-lg); overflow: hidden; }
.banner-inner { padding: 22px 20px; }
.banner-logo { font-size: 44px; line-height: 1; }
.banner-name { font-size: 22px; font-weight: 600; margin-top: 10px; }
.banner-slogan { font-size: 13px; opacity: 0.88; margin-top: 6px; }
.banner-intro { font-size: 12px; opacity: 0.8; margin-top: 10px; line-height: 1.7; }
.sortbar { display: flex; background: var(--md-surface); border-bottom: 1px solid var(--md-divider); margin-top: 4px; }
.sort-tab { flex: 1; text-align: center; font-size: 13px; padding: 11px 0; color: #000000; }
.sort-on { color: #000000; font-weight: 600; box-shadow: inset 0 -2px 0 var(--md-primary); }
.grid { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px; }
.pcard { width: calc((100% - 8px) / 2); box-sizing: border-box; background: var(--md-surface); border-radius: var(--md-radius); padding: 12px; box-shadow: var(--md-elev-1); position: relative; }
.pcard-tag { position: absolute; top: 0; right: 0; background: var(--md-primary); color: #000000; font-size: 10px; padding: 3px 8px; border-radius: 0 0 0 var(--md-radius); }
.pcard-emoji { font-size: 30px; line-height: 1; }
.pcard-name { display: block; font-size: 14px; font-weight: 500; color: #000000; margin-top: 8px; line-height: 1.3; }
.pcard-spec { display: block; font-size: 11px; color: #000000; margin-top: 4px; line-height: 1.4; }
.pcard-price { display: flex; align-items: baseline; color: #000000; margin-top: 8px; }
.pcard-symbol { font-size: 12px; font-weight: 700; }
.pcard-num { font-size: 18px; font-weight: 700; margin: 0 1px; }
.pcard-free { font-size: 15px; font-weight: 700; }
.empty { text-align: center; color: #000000; font-size: 13px; padding: 40px 0; }
`;

const SORTS = [
  { key: 'default', label: '综合' },
  { key: 'price_asc', label: '价格↑' },
  { key: 'price_desc', label: '价格↓' },
  { key: 'new', label: '新品' }
];

const rich = createRenderer(PAGE_WXSS);

// 后端不支持排序时的客户端兜底排序
function sortLocal(list, sort) {
  const arr = list.slice();
  if (sort === 'price_asc') arr.sort(function (a, b) { return a.price - b.price; });
  else if (sort === 'price_desc') arr.sort(function (a, b) { return b.price - a.price; });
  return arr;
}

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    bid: '',
    brand: null,
    products: [],
    activeSort: 'default'
  },

  onLoad(options) {
    const bid = (options && options.bid) || '';
    this.setData({ bid: bid });
    this.loadBrand();
    this.loadProducts();
  },

  onShow() { this.render(); },

  loadBrand() {
    const self = this;
    const bid = this.data.bid;
    if (!bid) return;
    api.getBrand(bid)
      .then(function (b) { self.setData({ brand: b || products.getBrandById(bid) }, function () { self.render(); }); })
      .catch(function () { self.setData({ brand: products.getBrandById(bid) }, function () { self.render(); }); });
  },

  loadProducts() {
    const self = this;
    const bid = this.data.bid;
    const sort = this.data.activeSort;
    products.getProductsByBrand(bid)
      .then(function (list) {
        if (sort === 'price_asc' || sort === 'price_desc') list = sortLocal(list, sort);
        self.setData({ products: list }, function () { self.render(); });
      })
      .catch(function () { self.render(); });
  },

  setSort(params) {
    const key = (params && params.key) || 'default';
    if (key === this.data.activeSort) return;
    this.setData({ activeSort: key }, () => { this.render(); this.loadProducts(); });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const data = this.data;
    const b = data.brand || {};

    const topbar = d('topbar',
      d('brand',
        t('brand', '品牌旗舰店') +
        t('brand-sub', b.name || '全部商品')
      ) +
      e('a', 'search-ico', '🔍', '', { href: '/pages/search/search' })
    );

    let banner = '';
    if (b && b.name) {
      banner = d('banner',
        d('banner-inner',
          t('banner-logo', b.logo || '🏷️') +
          t('banner-name', b.name) +
          (b.slogan ? t('banner-slogan', b.slogan) : '') +
          (b.intro ? t('banner-intro', b.intro) : '')
        )
      );
    }

    const sortbar = d('sortbar', SORTS.map(function (s) {
      return e('a', 'sort-tab' + (s.key === data.activeSort ? ' sort-on' : ''),
        s.label, '', { href: 'action:setSort?key=' + s.key });
    }).join(''));

    let body;
    if (data.products.length === 0) {
      body = d('empty', '该品牌暂无在售商品');
    } else {
      body = d('grid', data.products.map(function (p) {
        const price = p.price > 0
          ? d('pcard-price', t('pcard-symbol', '¥') + t('pcard-num', String(p.price)))
          : d('pcard-price', t('pcard-free', '免费'));
        return e('a', 'pcard',
          (p.tag ? d('pcard-tag', p.tag) : '') +
          t('pcard-emoji', p.emoji) +
          t('pcard-name', p.name) +
          t('pcard-spec', p.spec || '') +
          price,
          '',
          { href: '/pages/product-detail/product-detail?id=' + encodeURIComponent(p.id) }
        );
      }).join(''));
    }

    return d('page', topbar + banner + sortbar + body);
  }
});
