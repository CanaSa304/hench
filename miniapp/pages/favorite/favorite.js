const { createRenderer } = require('../../utils/rich.js');
const favorite = require('../../utils/favorite.js');
const products = require('../../utils/products.js');
const api = require('../../utils/api');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page { min-height: 100vh; box-sizing: border-box; background: var(--md-bg); padding: 12px 16px calc(env(safe-area-inset-bottom) + 16px); }
.section-title { margin: 8px 0 12px; font-size: 12px; font-weight: 500; letter-spacing: 1px; text-transform: uppercase; color: #000000; }
.fav-list { display: flex; flex-direction: column; gap: 8px; }
.fav-item {
  display: flex;
  align-items: center;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  padding: 12px;
  box-shadow: var(--md-elev-1);
}
.fav-emoji { font-size: 30px; margin-right: 11px; flex-shrink: 0; }
.fav-body { flex: 1; min-width: 0; }
.fav-name { display: block; font-size: 15px; font-weight: 500; color: #000000; }
.fav-spec { display: block; font-size: 12px; color: #000000; margin-top: 4px; }
.fav-price { font-size: 15px; font-weight: 700; color: #000000; flex-shrink: 0; margin-left: 8px; }
.empty { display: flex; flex-direction: column; align-items: center; padding-top: 100px; }
.empty-emoji { font-size: 55px; }
.empty-text { font-size: 15px; color: #000000; margin-top: 13px; }
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: { html: '', list: [] },

  onShow() { this.loadFavorites(); },

  // 本地收藏与服务端列表都按商品服务的真实目录过滤，删除的商品立即消失
  loadFavorites() {
    this.setData({ list: products.filterLive(favorite.getDetailList()) }, () => this.render());
    return products.refreshLive()
      .then(() => api.getFavorites())
      .then((res) => {
        const list = products.filterLive((res || []).map((f) => ({
          id: f.pid, pid: f.pid, name: f.name,
          emoji: f.emoji, spec: f.spec, price: f.price
        })));
        this.setData({ list: list }, () => this.render());
      })
      .catch(() => {});
  },

  onItem(params) {
    const id = params && params.id;
    if (id) wx.navigateTo({ url: '/pages/product-detail/product-detail?id=' + encodeURIComponent(id) });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    if (!this.data.list.length) {
      return d('page', d('empty', t('empty-emoji', '❤️') + t('empty-text', '还没有收藏的商品')));
    }
    const list = d('fav-list',
      this.data.list.map(p =>
        e('a', 'fav-item',
          t('fav-emoji', p.emoji) +
          d('fav-body', t('fav-name', p.name) + t('fav-spec', p.spec || '')) +
          t('fav-price', p.price > 0 ? '¥' + p.price : '免费'),
          '',
          { href: 'action:onItem?id=' + encodeURIComponent(p.id) }
        )
      ).join('')
    );
    return d('page', d('section-title', '我的收藏') + list);
  }
});
