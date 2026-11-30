const { createRenderer } = require('../../utils/rich.js');
const products = require('../../utils/products.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.search-page { min-height: 100vh; background: var(--md-bg); }
.search-bar {
  display: flex;
  align-items: center;
  background: var(--md-surface);
  padding: 9px 14px;
  padding-top: calc(9px + env(safe-area-inset-top));
  box-shadow: var(--md-elev-2);
}
.search-input-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  background: var(--md-surface-2);
  border: none;
  border-radius: var(--md-radius-pill);
  padding: 7px 13px;
}
.search-ico { font-size: 15px; margin-right: 7px; color: #000000; }
.search-input { flex: 1; font-size: 14px; color: #000000; }
.search-clear { font-size: 13px; color: #000000; margin-left: 7px; padding: 0 3px; }
.search-cancel { font-size: 14px; color: #000000; font-weight: 500; margin-left: 11px; flex-shrink: 0; }
.panel { padding: 15px 14px; }
.panel-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.panel-title { font-size: 12px; font-weight: 500; letter-spacing: 1px; text-transform: uppercase; color: #000000; }
.panel-clear { font-size: 13px; color: #000000; font-weight: 500; }
.tag-row { display: flex; flex-wrap: wrap; margin-bottom: 20px; }
.tag {
  font-size: 13px;
  font-weight: 500;
  color: #000000;
  background: rgba(248, 245, 236, 0.10);
  border-radius: var(--md-radius-pill);
  padding: 7px 15px;
  margin: 0 9px 9px 0;
}
.results { padding: 12px 14px; }
.result-head { font-size: 13px; color: #000000; margin-bottom: 10px; font-weight: 500; }
.result-item {
  display: flex;
  align-items: center;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  padding: 12px;
  margin-bottom: 9px;
  box-shadow: var(--md-elev-1);
}
.result-visual {
  width: 55px;
  height: 55px;
  border-radius: var(--md-radius);
  background: var(--md-surface-2);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.result-emoji { font-size: 29px; }
.result-body { flex: 1; margin-left: 11px; min-width: 0; }
.result-name { font-size: 15px; font-weight: 500; color: #000000; display: block; }
.result-desc { font-size: 12px; color: #000000; margin-top: 4px; display: block; }
.result-price { font-size: 15px; font-weight: 700; color: #000000; flex-shrink: 0; margin-left: 8px; }
.result-more {
  background: var(--md-primary);
  color: #000000;
  border-radius: var(--md-radius);
  margin-top: 5px;
  font-weight: 500;
  text-align: center;
  padding: 8px 0;
}
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    keyword: '',
    hotWords: ['Hench Laptop', 'Xbox', '恒睿聚达 365', 'Hench 11', 'Surface', 'Copilot', 'Azure', '必应壁纸'],
    history: ['Hench Pro', 'Teams', 'Edge 浏览器'],
    results: [],
    searching: false
  },

  onInput(e) { this.setData({ keyword: e.detail }); },
  onClear() { this.setData({ keyword: '', searching: false }, () => this.render()); },

  onShow() { this.loadCatalog(); },

  // 拉取真实商品目录后用最新数据重算搜索结果（失败保留本地兜底）
  // 自动刷新引擎会定时重放此方法，搜索结果无需手动刷新
  loadCatalog() {
    const self = this;
    return products.refresh().then(function () {
      if (self.data.searching && self.data.keyword.trim()) {
        self.setData({ results: products.searchProducts(self.data.keyword.trim()) }, () => self.render());
      }
    }).catch(function () {});
  },
  onSearch() {
    const kw = this.data.keyword.trim();
    if (!kw) { wx.showToast({ title: '请输入搜索内容', icon: 'none' }); return; }
    const history = [kw, ...this.data.history.filter(h => h !== kw)].slice(0, 10);
    const results = products.searchProducts(kw);
    this.setData({ history, results, searching: true }, () => this.render());
  },
  onWord(e) {
    const word = e.currentTarget.dataset.word;
    this.setData({ keyword: word }, () => this.onSearch());
  },
  onClearHistory() { this.setData({ history: [] }, () => this.render()); },
  onResult() {},

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const data = this.data;

    const bar = d('search-bar',
      d('search-input-wrap',
        t('search-ico', '🔍') +
        t('search-input', data.keyword || '搜索 恒睿聚达 产品与服务')
      ) +
      t('search-cancel', '取消')
    );

    let body;
    if (data.searching) {
      if (data.results.length === 0) {
        body = d('results',
          d('result-head', '未找到与“' + data.keyword + '”相关的商品') +
          e('a', 'result-more', '去商城逛逛', '', { href: '/pages/buy/buy' })
        );
      } else {
        body = d('results',
          t('result-head', '找到 ' + data.results.length + ' 个结果') +
          data.results.map(function (r) {
            const inner =
              d('result-visual', t('result-emoji', r.emoji)) +
              d('result-body', t('result-name', r.name) + t('result-desc', r.spec || '')) +
              t('result-price', r.price > 0 ? '¥' + r.price : '免费');
            return e('a', 'result-item', inner, '', { href: '/pages/product-detail/product-detail?id=' + encodeURIComponent(r.id) });
          }).join('') +
          e('a', 'result-more', '查看更多', '', { href: '/pages/buy/buy' })
        );
      }
    } else {
      let historyBlock = '';
      if (data.history.length > 0) {
        historyBlock = d('panel-head',
          t('panel-title', '搜索历史') + t('panel-clear', '清空')
        ) + d('tag-row',
          data.history.map(w => d('tag', w)).join('')
        );
      }
      const hotBlock = d('panel-head', t('panel-title', '热门搜索')) +
        d('tag-row', data.hotWords.map(w => d('tag', w)).join(''));
      body = d('panel', historyBlock + hotBlock);
    }

    return d('search-page', bar + body);
  }
});
