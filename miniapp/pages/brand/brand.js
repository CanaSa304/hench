const { createRenderer } = require('../../utils/rich.js');
const products = require('../../utils/products.js');

// 品牌专区页：品牌叙事 + 品牌列表（品牌旗舰店入口）+ 精选商品 + 导流按钮。
// 品牌列表优先从商品服务 /api/brands 拉取（含商品数量），失败回退本地目录。

const PAGE_WXSS = `
.page { min-height: 100vh; box-sizing: border-box; background: var(--md-bg); padding: 0 16px calc(env(safe-area-inset-bottom) + 12px); }
.hero { background: linear-gradient(135deg, #f8f5ec 0%, #f8f5ec 100%); border-radius: var(--md-radius-lg); overflow: hidden; color: #000000; margin-top: 12px; }
.hero-inner { padding: 30px 22px 26px; }
.hero-logo { font-size: 50px; line-height: 1; }
.hero-name { font-size: 25px; font-weight: 600; margin-top: 12px; letter-spacing: 0.5px; }
.hero-slogan { font-size: 13px; opacity: 0.88; margin-top: 8px; line-height: 1.6; }
.section { margin-top: 24px; }
.section-title { font-size: 15px; font-weight: 600; color: #000000; display: flex; align-items: center; }
.section-bar { width: 4px; height: 15px; background: var(--md-primary); border-radius: 2px; margin-right: 9px; }
.section-body { font-size: 14px; line-height: 1.8; color: #000000; margin-top: 10px; }
.timeline { margin-top: 12px; }
.tl-item { display: flex; gap: 12px; padding-bottom: 14px; align-items: flex-start; }
.tl-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--md-primary); margin-top: 6px; flex: 0 0 auto; }
.tl-year { font-size: 13px; font-weight: 600; color: #000000; width: 52px; flex: 0 0 auto; }
.tl-text { font-size: 13px; color: #000000; line-height: 1.6; flex: 1; }
.values { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.value { width: calc((100% - 8px) / 2); box-sizing: border-box; background: var(--md-surface); border-radius: var(--md-radius); padding: 14px; box-shadow: var(--md-elev-1); }
.value-emoji { font-size: 22px; line-height: 1; }
.value-title { font-size: 14px; font-weight: 500; color: #000000; margin-top: 7px; display: block; }
.value-desc { font-size: 11px; color: #000000; margin-top: 4px; line-height: 1.5; display: block; }
.bgrid { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
.bcard { width: calc((100% - 10px) / 2); box-sizing: border-box; background: var(--md-surface); border-radius: var(--md-radius); padding: 16px; box-shadow: var(--md-elev-1); position: relative; }
.bcard-logo { font-size: 34px; line-height: 1; }
.bcard-name { display: block; font-size: 15px; font-weight: 600; color: #000000; margin-top: 10px; }
.bcard-slogan { display: block; font-size: 11px; color: #000000; margin-top: 4px; line-height: 1.5; }
.bcard-count { display: inline-block; margin-top: 10px; font-size: 11px; font-weight: 500; color: #000000; background: rgba(248,245,236,0.12); border-radius: 999rpx; padding: 3px 10px; }
.grid { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.pcard { width: calc((100% - 8px) / 2); box-sizing: border-box; background: var(--md-surface); border-radius: var(--md-radius); padding: 12px; box-shadow: var(--md-elev-1); position: relative; }
.pcard-tag { position: absolute; top: 0; right: 0; background: var(--md-primary); color: #000000; font-size: 10px; padding: 3px 8px; border-radius: 0 0 0 var(--md-radius); }
.pcard-emoji { font-size: 28px; line-height: 1; }
.pcard-name { display: block; font-size: 13px; font-weight: 500; color: #000000; margin-top: 8px; line-height: 1.3; }
.pcard-price { display: flex; align-items: baseline; color: #000000; margin-top: 6px; }
.pcard-symbol { font-size: 11px; font-weight: 700; }
.pcard-num { font-size: 16px; font-weight: 700; margin: 0 1px; }
.pcard-free { font-size: 14px; font-weight: 700; }
.actions { display: flex; gap: 10px; margin-top: 24px; }
.btn { flex: 1; height: 46px; line-height: 46px; text-align: center; border-radius: var(--md-radius); font-size: 15px; font-weight: 500; }
.btn-primary { background: var(--md-primary); color: #000000; box-shadow: var(--md-elev-1); }
.btn-outline { background: transparent; color: #000000; border: 1px solid var(--md-primary); }
`;

const STORY = {
  name: 'HENCH · 恒睿聚达',
  slogan: '以技术驱动价值 · 高性能材料与数字化服务专家',
  about: '恒睿聚达是一家专注于高性能材料与技术服务的高新技术企业。我们持续聚焦材料科学与数字化服务的深度融合，为制造、建筑、办公等多个行业客户提供可靠的产品与解决方案。',
  mission: '坚持“以技术驱动价值”，在密封材料、复合材料、膜材料等领域不断积累核心能力，与上下游伙伴共建开放协同的产业生态。',
  timeline: [
    { year: '2018', text: '公司成立，切入高性能密封材料研发与产业化。' },
    { year: '2020', text: '纤维复合板与功能膜材料量产，服务交通与新能源行业。' },
    { year: '2023', text: '推出恒睿聚达 365 数字化服务，迈向“材料 + 软件”双引擎。' },
    { year: '2026', text: '全面拥抱 AI，发布 Copilot 企业版，服务超 200 家企业客户。' }
  ],
  values: [
    { emoji: '🔬', title: '技术驱动', desc: '持续研发投入，沉淀核心材料工艺' },
    { emoji: '🤝', title: '开放协同', desc: '与上下游共建产业生态' },
    { emoji: '🛡️', title: '品质承诺', desc: '全流程质控，稳定可靠交付' },
    { emoji: '🌱', title: '绿色制造', desc: '低碳环保，可持续材料方案' }
  ]
};

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    brands: [],
    featured: []
  },

  onLoad() {
    this.loadBrands();
  },

  onShow() {
    // 进入页面 / 定时刷新时重新拉取品牌与精选（自动刷新引擎会重放 loadBrands）
    if (this.__entered) this.loadBrands();
    this.__entered = true;
  },

  // 拉取品牌列表 + 精选商品（供自动刷新引擎定时重放）
  loadBrands() {
    const self = this;
    products.getBrands()
      .then(function (brands) {
        self.setData({ brands: brands || [] }, function () { self.render(); });
      })
      .catch(function () { self.render(); });

    return products.refresh()
      .then(function () {
        const feat = products.getProducts().filter(function (p) { return p.featured; }).slice(0, 4);
        self.setData({ featured: feat }, function () { self.render(); });
      })
      .catch(function () { self.render(); });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const s = STORY;
    const data = this.data;

    const hero = d('hero',
      d('hero-inner',
        t('hero-logo', '🏢') +
        t('hero-name', s.name) +
        t('hero-slogan', s.slogan)
      )
    );

    const about = d('section',
      d('section-title', d('section-bar') + t('section-bar-t', '关于我们')) +
      t('section-body', s.about)
    );

    const mission = d('section',
      d('section-title', d('section-bar') + t('section-bar-t', '品牌使命')) +
      t('section-body', s.mission)
    );

    const timeline = d('section',
      d('section-title', d('section-bar') + t('section-bar-t', '发展历程')) +
      d('timeline', s.timeline.map(function (it) {
        return d('tl-item',
          d('tl-dot') + t('tl-year', it.year) + t('tl-text', it.text)
        );
      }).join(''))
    );

    const values = d('section',
      d('section-title', d('section-bar') + t('section-bar-t', '核心能力')) +
      d('values', s.values.map(function (v) {
        return d('value',
          t('value-emoji', v.emoji) +
          t('value-title', v.title) +
          t('value-desc', v.desc)
        );
      }).join(''))
    );

    // 品牌专区：品牌旗舰店入口
    let brandBlock = '';
    if (data.brands.length) {
      brandBlock = d('section',
        d('section-title', d('section-bar') + t('section-bar-t', '品牌专区')) +
        d('bgrid', data.brands.map(function (b) {
          const count = b.product_count || 0;
          return e('a', 'bcard',
            t('bcard-logo', b.logo || '🏷️') +
            t('bcard-name', b.name) +
            t('bcard-slogan', b.slogan || '') +
            t('bcard-count', count + ' 件好物'),
            '',
            { href: '/pages/brand-detail/brand-detail?bid=' + encodeURIComponent(b.bid) }
          );
        }).join(''))
      );
    }

    let featuredBlock = '';
    if (data.featured.length) {
      featuredBlock = d('section',
        d('section-title', d('section-bar') + t('section-bar-t', '精选好物')) +
        d('grid', data.featured.map(function (p) {
          const price = p.price > 0
            ? d('pcard-price', t('pcard-symbol', '¥') + t('pcard-num', String(p.price)))
            : d('pcard-price', t('pcard-free', '免费'));
          return e('a', 'pcard',
            (p.tag ? d('pcard-tag', p.tag) : '') +
            t('pcard-emoji', p.emoji) +
            t('pcard-name', p.name) +
            price,
            '',
            { href: '/pages/product-detail/product-detail?id=' + encodeURIComponent(p.id) }
          );
        }).join(''))
      );
    }

    const actions = d('actions',
      e('a', 'btn btn-primary', '去商城逛逛', '', { href: '/pages/buy/buy' }) +
      e('a', 'btn btn-outline', '分类导购', '', { href: '/pages/category/category' })
    );

    return d('page', hero + about + mission + timeline + values + brandBlock + featuredBlock + actions);
  }
});
