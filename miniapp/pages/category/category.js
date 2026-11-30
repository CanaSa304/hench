const { createRenderer } = require('../../utils/rich.js');
const products = require('../../utils/products.js');
const api = require('../../utils/api');

// 分类导购页：头部（标题 + 搜索入口）→ 分类 chips → 排序分段控件（综合 / 价格↑↓ / 新品）→ 商品网格。
// 数据优先走商品服务（支持 sort 参数），失败回退到本地商品目录并做客户端排序。

const PAGE_WXSS = `
.page { min-height: 100vh; box-sizing: border-box; background: var(--md-bg); padding: 0 0 calc(env(safe-area-inset-bottom) + 16px); }
.hero { padding: 12px 14px 14px; background: linear-gradient(180deg,#F2EAFF 0%,#FFFBFE 100%); }
.hero-row { display: flex; align-items: center; }
.hero-txt { flex: 1; }
.hero-title { display: block; font-size: 21px; font-weight: 700; color: #000000; letter-spacing: 0.3px; }
.hero-sub { display: block; font-size: 12px; color: #000000; margin-top: 5px; }
.search-btn {
  flex: 0 0 auto; width: 38px; height: 38px; margin-left: 12px; border-radius: 999px;
  background: var(--md-surface); color: #000000; font-size: 16px; line-height: 38px;
  text-align: center; box-shadow: 0 2px 8px rgba(248,245,236,0.18);
}
.catbar { display: flex; overflow-x: auto; gap: 8px; padding: 4px 14px 2px; background: var(--md-bg); -webkit-overflow-scrolling: touch; }
.cat-chip {
  flex: 0 0 auto; font-size: 13px; color: #000000; background: var(--md-surface);
  border-radius: 999px; padding: 8px 15px; white-space: nowrap; box-shadow: inset 0 0 0 1px var(--md-outline-variant);
}
.cat-on { background: var(--md-primary); color: #000000; font-weight: 600; box-shadow: 0 4px 10px rgba(248,245,236,0.28); }
.filterbar { display: flex; align-items: center; margin: 12px 14px 2px; }
.sort { display: flex; flex: 1; background: var(--md-surface-2); border-radius: 999px; padding: 4px; }
.sort-tab { flex: 1; text-align: center; font-size: 12px; color: #000000; padding: 8px 0; border-radius: 999px; white-space: nowrap; }
.sort-on { background: var(--md-primary); color: #000000; font-weight: 600; box-shadow: 0 2px 6px rgba(248,245,236,0.32); }
.sort-arrow { font-size: 10px; margin-left: 2px; color: #000000; }
.sort-arrow-on { color: #000000; }
.count { flex: 0 0 auto; margin-left: 10px; font-size: 11px; color: #000000; }
.grid { display: flex; flex-wrap: wrap; gap: 10px; padding: 12px 14px 0; }
.pcard {
  display: flex; flex-direction: column; width: calc((100% - 10px) / 2); background: var(--md-surface);
  border-radius: 16px; padding: 10px; position: relative;
  box-shadow: 0 1px 2px rgba(28,27,31,0.06), 0 6px 16px rgba(248,245,236,0.07);
}
.pcard-media { height: 90px; border-radius: 12px; background: linear-gradient(135deg,#F4EDFF 0%,#EFE6FB 100%); text-align: center; line-height: 90px; }
.pcard-emoji { font-size: 34px; }
.pcard-tag {
  position: absolute; top: 16px; right: 16px; font-size: 10px; color: #000000;
  background: rgba(248,245,236,0.92); padding: 3px 9px; border-radius: 999px;
  box-shadow: 0 2px 6px rgba(248,245,236,0.30);
}
.pcard-name { display: block; font-size: 13px; font-weight: 600; color: #000000; line-height: 1.4; margin-top: 9px; }
.pcard-spec { display: block; font-size: 11px; color: #000000; line-height: 1.45; margin-top: 4px; }
.pcard-foot { display: flex; align-items: baseline; margin-top: auto; padding-top: 10px; }
.pcard-price { display: flex; align-items: baseline; color: #000000; }
.pcard-symbol { font-size: 11px; font-weight: 700; }
.pcard-num { font-size: 18px; font-weight: 700; margin: 0 1px; }
.pcard-free { font-size: 15px; font-weight: 700; }
.empty { text-align: center; padding: 56px 0; }
.empty-ico { display: block; font-size: 38px; }
.empty-txt { display: block; font-size: 13px; color: #000000; margin-top: 10px; }
`;

// 排序入口：价格合并为一个入口，重复点击切换升序/降序（省一次点击、少一个按钮）
const SORTS = [
  { key: 'default', label: '综合' },
  { key: 'price', label: '价格' },
  { key: 'new', label: '新品' }
];

const CAT_LABELS = { material: '材料优选', tech: '技术服务' };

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
    categories: [],
    products: [],
    activeCategory: '',
    activeSort: 'default'
  },

  onLoad() {
    this.loadCategories();
    this.loadProducts();
  },

  onShow() { this.render(); },

  loadCategories() {
    const self = this;
    api.getCategories()
      .then(function (cats) { self.setData({ categories: cats || [] }, function () { self.render(); }); })
      .catch(function () { self.setData({ categories: self.localCategories() }, function () { self.render(); }); });
  },

  localCategories() {
    const map = {};
    products.getProducts().forEach(function (p) { map[p.category] = (map[p.category] || 0) + 1; });
    return Object.keys(map).map(function (k) {
      return { key: k, name: CAT_LABELS[k] || k, count: map[k] };
    });
  },

  loadProducts() {
    const self = this;
    const cat = this.data.activeCategory;
    const sort = this.data.activeSort;
    const params = { sort: sort, limit: 200 };
    if (cat) params.category = cat;
    api.getProducts(params)
      .then(function (res) {
        // 后端商品字段是 pid（无 id），统一归一化为本地结构，避免卡片跳转丢 id
        let list = ((res && res.list) || []).map(products.normalizeBackend);
        if (sort === 'price_asc' || sort === 'price_desc') list = sortLocal(list, sort);
        self.setData({ products: list }, function () { self.render(); });
      })
      .catch(function () {
        let list = products.getProducts(cat || undefined);
        list = sortLocal(list, sort);
        self.setData({ products: list }, function () { self.render(); });
      });
  },

  setCategory(params) {
    const key = (params && params.key) || '';
    if (key === this.data.activeCategory) return;
    this.setData({ activeCategory: key }, () => { this.render(); this.loadProducts(); });
  },

  setSort(params) {
    const key = (params && params.key) || 'default';
    // 「价格」为切换型入口：未排序时先升序，已升序则切降序，已降序则回到升序
    let next = key;
    if (key === 'price') next = this.data.activeSort === 'price_asc' ? 'price_desc' : 'price_asc';
    if (next === this.data.activeSort) return;
    this.setData({ activeSort: next }, () => { this.render(); this.loadProducts(); });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const data = this.data;
    const total = data.products.length;

    // 1. 头部：标题 + 副标题 + 搜索入口（渐隐背景与导航栏衔接）
    const hero = d('hero',
      d('hero-row',
        d('hero-txt',
          t('hero-title', '分类导购') +
          t('hero-sub', '按分类与价格挑好物')
        ) +
        e('a', 'search-btn', '🔍', '', { href: '/pages/search/search' })
      )
    );

    // 2. 分类筛选：横向滚动的胶囊 chips（先选分类，再决定排序）
    const cats = [{ key: '', name: '全部' }].concat(data.categories);
    const catbar = d('catbar', cats.map(function (c) {
      return e('a', 'cat-chip' + (c.key === data.activeCategory ? ' cat-on' : ''),
        c.name, '', { href: 'action:setCategory?key=' + encodeURIComponent(c.key) });
    }).join(''));

    // 3. 排序：分段控件 + 右侧结果数，选中态为实心胶囊
    const priceOn = data.activeSort === 'price_asc' || data.activeSort === 'price_desc';
    const arrowOf = { default: '', price: priceOn ? (data.activeSort === 'price_asc' ? '↑' : '↓') : '↕', new: '' };
    const filterbar = d('filterbar',
      d('sort', SORTS.map(function (s) {
        const on = s.key === 'price' ? priceOn : s.key === data.activeSort;
        const arrow = arrowOf[s.key];
        const inner = t('sort-label', s.label) +
          (arrow ? t('sort-arrow' + (on ? ' sort-arrow-on' : ''), arrow) : '');
        return e('a', 'sort-tab' + (on ? ' sort-on' : ''), inner, '',
          { href: 'action:setSort?key=' + s.key });
      }).join('')) +
      t('count', total + ' 件')
    );

    // 4. 商品网格：统等高卡片（图区 + 名称 + 规格 + 底部价格）
    let body;
    if (total === 0) {
      body = d('empty', t('empty-ico', '🗂') + t('empty-txt', '该分类下暂无商品'));
    } else {
      body = d('grid', data.products.map(function (p) {
        const price = p.price > 0
          ? d('pcard-price', t('pcard-symbol', '¥') + t('pcard-num', String(p.price)))
          : d('pcard-price', t('pcard-free', '免费'));
        return e('a', 'pcard',
          (p.tag ? t('pcard-tag', p.tag) : '') +
          d('pcard-media', t('pcard-emoji', p.emoji)) +
          t('pcard-name', p.name) +
          t('pcard-spec', p.spec || '') +
          d('pcard-foot', price),
          '',
          { href: '/pages/product-detail/product-detail?id=' + encodeURIComponent(p.pid || p.id || '') }
        );
      }).join(''));
    }

    return d('page', hero + catbar + filterbar + body);
  }
});
