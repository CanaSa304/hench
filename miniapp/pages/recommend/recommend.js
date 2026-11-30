const { createRenderer } = require('../../utils/rich.js');
const newsData = require('../../utils/news.js');
const productsUtil = require('../../utils/products.js');
const tabbarReserve = require('../../utils/tabbarReserve.js');
const api = require('../../utils/api');

// 商品目录版本轮询间隔：后台删除商品后，推荐页最迟在这个时间内把该商品隐藏
const CATALOG_WATCH_INTERVAL = 2000;

// 推荐页：为你推荐（个性化）；顶部频道 Tab 已移除，页面固定展示个性化推荐流
// 说明：整页 HTML 字符串 + mp-html 渲染（rich-text 不识别外部 class，样式内联在 PAGE_WXSS）

const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding-bottom: calc(env(safe-area-inset-bottom) + 20px);
}
.topbar {
  background: #f8f5ec;
  padding: 8px 0 10px;
  box-shadow: var(--md-elev-4);
}
.tabs {
  background: var(--md-surface);
  white-space: nowrap;
  border-bottom: 1px solid var(--md-divider);
  overflow-x: auto;
}
.tabs-inner { display: inline-flex; padding: 4px 14px; }
.tab {
  font-size: 13px;
  font-weight: 500;
  color: #000000;
  padding: 8px 12px;
  margin: 0 2px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
}
.tab-active {
  color: #000000;
  border-bottom-color: var(--md-primary);
  font-weight: 600;
}
.section-note { font-size: 11px; color: #000000; padding: 10px 16px 0; }
.grid { display: block; padding: 10px 10px 0; font-size: 0; }
.pcard {
  /* 两行两列：mp-html 中 <a> 默认 display:inline，用 inline-block + 百分比宽度实现 2 列，
     卡片之间不留文本空白，第三张自动换到第二行左侧。 */
  display: inline-block;
  vertical-align: top;
  width: 47%;
  margin: 0 2% 10px 0;
  font-size: 13px;
  text-align: left;
  box-sizing: border-box;
  background: #ffffff;
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--md-radius-lg);
  padding: 12px;
  box-shadow: none;
}
.pcard-cover {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  width: 100%; height: 100px; margin-bottom: 8px;
  border-radius: var(--md-radius); overflow: hidden;
  background: linear-gradient(135deg,#F4EDFF 0%,#EFE6FB 100%);
}
.pcard-cover-icon { font-size: 32px; line-height: 1; margin-bottom: 5px; }
.pcard-cover-label { font-size: 10px; color: #000000; letter-spacing: 1px; }
.pcard-name {
  display: block;
  font-size: 13px;
  font-weight: 500;
  color: #000000;
  line-height: 1.35;
  margin-bottom: 6px;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.pcard-bottom { display: flex; align-items: baseline; justify-content: space-between; }
.pcard-price { font-size: 13px; font-weight: 500; color: #000000; }
.pcard-price-pending { font-size: 13px; font-weight: 500; }
.pcard-tag { font-size: 10px; color: #000000; background: var(--md-surface-2); border-radius: var(--md-radius-pill); padding: 2px 7px; }
.pcard-soon {
  display: inline-flex; align-items: center; justify-content: center;
  min-height: 174px; text-align: center;
  background: #ffffff; color: #999999; font-size: 13px;
}
.rank {
  display: inline-block;
  font-size: 11px;
  font-weight: 700;
  color: #fff;
  background: var(--md-tertiary);
  border-radius: var(--md-radius-pill);
  padding: 2px 8px;
  margin-bottom: 6px;
}
.ccard {
  /* 卡片整体是 <a> 标签，mp-html 会强制 display:inline，这里显式覆盖为 block */
  display: block;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius-lg);
  padding: 14px;
  margin: 0 16px 10px;
  box-shadow: var(--md-elev-1);
}
.ccard-title { display: block; font-size: 14px; font-weight: 600; color: #000000; line-height: 1.4; margin-bottom: 6px; }
.ccard-content {
  display: block;
  font-size: 12px;
  color: #000000;
  line-height: 1.6;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.ccard-meta { display: block; font-size: 11px; color: #000000; margin-top: 8px; }
.ccard-more { display: block; margin: 4px 16px 0; text-align: center; font-size: 12px; color: #000000; }
.hero { background: var(--md-surface); }
.hero-card {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 20px 22px 22px;
  box-sizing: border-box;
  background: var(--md-surface);
  border-radius: var(--md-radius-lg);
  overflow: hidden;
  margin: 0 16px;
  box-shadow: var(--md-elev-1);
}
.hero-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 11px; }
.hero-emoji { font-size: 45px; }
.hero-cat {
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.5px;
  color: #000000;
  background: rgba(248, 245, 236, 0.12);
  padding: 4px 9px;
  border-radius: var(--md-radius-pill);
}
.hero-title { font-size: 21px; font-weight: 500; color: #000000; line-height: 1.2; letter-spacing: -0.5px; margin-bottom: 8px; }
.hero-desc {
  font-size: 13px;
  color: #000000;
  line-height: 1.6;
  margin-bottom: auto;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.hero-meta { font-size: 11px; color: #000000; margin-top: 11px; letter-spacing: 0.5px; }
.news-list { background: var(--md-surface); padding: 12px 0; }
.news {
  display: flex;
  background: #f8f5ec;
  margin: 0 16px 12px;
  padding: 16px;
  border-radius: var(--md-radius-lg);
  box-shadow: var(--md-elev-1);
}
.news-thumb {
  width: 90px;
  height: 90px;
  border-radius: var(--md-radius);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.06);
}
.news-emoji { font-size: 40px; }
.news-body { flex: 1; margin-left: 14px; display: flex; flex-direction: column; min-width: 0; }
.news-cat { font-size: 11px; color: #000000; font-weight: 500; letter-spacing: 0.5px; margin-bottom: 6px; }
.news-title { font-size: 16px; font-weight: 500; color: #000000; line-height: 1.35; margin-bottom: 6px; }
.news-desc {
  font-size: 12px;
  color: #000000;
  line-height: 1.55;
  margin-bottom: 8px;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.news-meta { font-size: 11px; color: #000000; margin-top: auto; }
.empty { text-align: center; color: #000000; font-size: 13px; padding: 40px 0; }
`;

const rich = createRenderer(PAGE_WXSS);

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 后台未定价（价格 0 / 空 / 非数字）时卡片价格统一显示「价格待定」，与详情页保持一致
function hasPrice(price) {
  const n = Number(price);
  return isFinite(n) && n > 0;
}

// 自定义导航栏（navigationStyle: custom）：头部按原生导航栏的高度还原，
// 即 状态栏 + 44px（实测等价于胶囊底部 + 8px），标题与右上角胶囊垂直居中对齐，
// 与使用原生导航栏的「购物车」等页面保持一致的高度。
let headerLayout = null;
function getHeaderLayout() {
  if (headerLayout) return headerLayout;
  let menu = null;
  try {
    if (typeof wx.getMenuButtonBoundingClientRect === 'function') {
      menu = wx.getMenuButtonBoundingClientRect();
    }
  } catch (e) {}
  if (menu && menu.bottom > 0) {
    headerLayout = {
      // 原生导航栏下沿 ≈ 胶囊底部下移 8px
      height: Math.ceil(menu.bottom + 8),
      titleTop: Math.round(menu.top + (menu.height - 20) / 2)
    };
  } else {
    let statusBar = 20;
    try {
      const info = typeof wx.getWindowInfo === 'function'
        ? wx.getWindowInfo() : wx.getSystemInfoSync();
      statusBar = (info && info.statusBarHeight) || 20;
    } catch (e) {}
    headerLayout = {
      height: Math.ceil(statusBar + 44),
      titleTop: Math.round(statusBar + 12)
    };
  }
  return headerLayout;
}

// 推荐接口不可用时的本地兜底：展示真实目录中全部商品（内存目录已是固定顺序），
// hidePids 里的已删商品一律不展示，保证产品页在兜底时也保持同样的排列。
function localFallback(limit, hidePids) {
  return (productsUtil.getProducts() || [])
    .filter(function (p) {
      return !(hidePids && hidePids[String(p.id || p.pid || '')]);
    })
    .slice(0, limit)
    .map(function (p) {
      return {
        pid: p.id, name: p.name, emoji: p.emoji || '📦', price: p.price,
        tag: p.tag || '', reason: '产品展示'
      };
    });
}

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    // 顶部频道 Tab 已移除；activeTab 恒为 0（为你推荐），供加载 / 渲染逻辑复用
    activeTab: 0,
    products: [],
    posts: [],
    loading: false,
    // 资讯（原新闻内容）
    headlines: newsData.headlines,
    categories: ['全部', '公司动态', '产品发布', '行业资讯', '投资者关系'],
    activeCat: 0,
    allNews: newsData.allNews,
    // 悬浮 tabBar 的底部预留高度（px，实时测量，见 utils/tabbarReserve.js）
    tabbarReserve: 0
  },

  onLoad() {
    // 目录版本基线 / 需要立即隐藏的已删商品 / 版本轮询定时器
    this.__catalogVersion = null;
    this.__hidePids = {};
    this.__versionChecking = false;
    this.__catalogTimer = null;
    // loadCurrentTab 内部先同步真实目录再拉推荐流，首屏不会闪出已删除的商品
    this.loadCurrentTab();
    this.startCatalogWatch();
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 });
    }
    tabbarReserve.onShow(this);
    // 回到推荐页立即用真实目录校准并刷新推荐流（首次进入由 onLoad 拉起）
    if (this.__entered) this.loadCurrentTab();
    this.__entered = true;
    // 页面重新可见时立刻校准一次目录版本，无需等下一个轮询周期
    this.startCatalogWatch();
    this.checkCatalogVersion();
  },

  onHide() { this.stopCatalogWatch(); },

  onUnload() { this.stopCatalogWatch(); },

  // ---------------- 商品目录变更实时感知 ----------------
  // 后台删除商品后，推荐服务会失效缓存并递增目录版本；这里轻量轮询版本接口，
  // 发现变化就先把已删商品从页面隐藏，再重新拉取推荐流。
  startCatalogWatch() {
    if (this.__catalogTimer) return;
    const self = this;
    this.__catalogTimer = setInterval(function () {
      self.checkCatalogVersion();
    }, CATALOG_WATCH_INTERVAL);
  },

  stopCatalogWatch() {
    if (this.__catalogTimer) {
      clearInterval(this.__catalogTimer);
      this.__catalogTimer = null;
    }
  },

  // 以商品服务的真实目录为准同步内存目录；成功后立刻重渲染，
  // 渲染层会用这份目录把推荐缓存里的已删除商品过滤掉。
  syncLiveCatalog() {
    const self = this;
    return productsUtil.refreshLive().then(function (ok) {
      if (ok) self.render();
      return ok;
    });
  },

  checkCatalogVersion() {
    if (this.__versionChecking) return;
    const self = this;
    this.__versionChecking = true;
    api.getRecommendCatalogVersion(this.__catalogVersion || 0)
      .then(function (res) {
        const version = Number(res && res.version) || 0;
        const deleted = (res && res.deleted) || [];
        const first = self.__catalogVersion === null;
        const changed = !first && version !== self.__catalogVersion;
        let hidden = false;
        deleted.forEach(function (pid) {
          const key = String(pid || '');
          if (key && !self.__hidePids[key]) {
            self.__hidePids[key] = true;
            hidden = true;
          }
        });
        self.__catalogVersion = version;
        // 首次只建立基线（onLoad 已在拉取推荐流），顺手挡住历史已删商品
        if (first) {
          if (hidden) self.render();
          return;
        }
        if (!changed && !hidden) return;
        // 1) 不等网络返回，先按本地黑名单重渲染，做到「实时隐藏」
        self.render();
        // 2) 同步真实目录（渲染层据此过滤残留缓存），再重拉推荐流
        self.loadCurrentTab();
      })
      .catch(function () {
        // 版本接口不可用时静默跳过；liveRefresh.js 的 10s 重放仍会同步目录并重拉
      })
      .then(function () { self.__versionChecking = false; });
  },

  // 过滤已删除商品：先按商品服务的真实目录白名单，再按版本接口的删除黑名单。
  // 推荐服务缓存陈旧 / 请求在途时，已删商品也不会被渲染出来。
  filterLiveProducts(list) {
    const hide = this.__hidePids;
    const live = productsUtil.filterLive(list);
    if (!hide) return live || [];
    return (live || []).filter(function (p) {
      return !hide[String((p && (p.pid || p.id)) || '')];
    });
  },

  // 滑到底部：校准悬浮栏预留高度，保证最后一段内容不被遮挡
  onReachBottom() {
    tabbarReserve.onReachBottom(this);
  },

  onPullDownRefresh() {
    this.loadCurrentTab();
    this.checkCatalogVersion();
    setTimeout(function () { wx.stopPullDownRefresh(); }, 2500);
  },

  // 统一刷新入口：先同步商品服务的真实目录（后台删除的商品立刻从白名单消失），
  // 再拉推荐流。首屏 / onShow / 下拉 / 版本变化 / liveRefresh 10s 轮询都走这里，
  // 保证任何刷新路径都不会绕过目录同步而展示陈旧缓存。
  loadCurrentTab() {
    const self = this;
    return this.syncLiveCatalog().then(function () {
      return self.loadTab(self.data.activeTab);
    });
  },

  loadTab(index) {
    if (index === 3) {
      this.setData({ products: [], posts: [] }, () => this.render());
      return;
    }
    if (index === 2) return this.loadCommunity();
    if (index === 1) return this.loadHot();
    return this.loadForYou();
  },

  // 统一落地推荐结果：服务端成功返回时以它的目录为准，失败时才用本地兜底，
  // 两种情况都会过滤掉版本接口告知的已删除商品。
  applyRecommendList(list, fallback) {
    const self = this;
    const fromServer = !!(list && list.length);
    const raw = fromServer ? list : fallback;
    if (fromServer) {
      // 服务端结果已是最新目录：只保留「它仍返回了已删商品」的隐藏标记，
      // 其余黑名单可以清空，避免误判导致正常商品被长期隐藏。
      const stillHidden = {};
      const hide = this.__hidePids || {};
      list.forEach(function (p) {
        const pid = String((p && (p.pid || p.id)) || '');
        if (pid && hide[pid]) stillHidden[pid] = true;
      });
      this.__hidePids = stillHidden;
    }
    this.setData({ products: this.filterLiveProducts(raw), loading: false }, function () {
      self.render();
    });
  },

  // 为你推荐：登录用户走个性化（协同过滤 + 品类偏好），未登录回落热门
  loadForYou() {
    const self = this;
    this.setData({ loading: true });
    api.getForYouProducts(12)
      .then(function (res) {
        self.applyRecommendList((res && res.list) || [], localFallback(8, self.__hidePids));
      })
      .catch(function () {
        self.applyRecommendList([], localFallback(8, self.__hidePids));
      });
  },

  // 热门榜单
  loadHot() {
    const self = this;
    this.setData({ loading: true });
    api.getHotProducts(10)
      .then(function (res) {
        self.applyRecommendList((res && res.list) || [], localFallback(8, self.__hidePids));
      })
      .catch(function () {
        self.applyRecommendList([], localFallback(8, self.__hidePids));
      });
  },

  // 社区精选：社区热门晒单
  loadCommunity() {
    const self = this;
    this.setData({ loading: true });
    api.listCommunityPosts({ sort: 'hot', limit: 8 })
      .then((res) => {
        self.setData({ posts: (res && res.list) || [], loading: false }, () => self.render());
      })
      .catch(() => {
        self.setData({ posts: [], loading: false }, () => self.render());
      });
  },

  onProduct(params) {
    const pid = (params && params.pid) || '';
    if (!pid) return;
    wx.navigateTo({ url: '/pages/product-detail/product-detail?id=' + encodeURIComponent(pid) });
  },

  onOpenPost(params) {
    const id = (params && params.id) || '';
    if (!id) return;
    wx.navigateTo({ url: '/pages/community-detail/community-detail?id=' + encodeURIComponent(id) });
  },

  onGoCommunity() {
    wx.navigateTo({ url: '/pages/community/community' });
  },

  onNewsCat(params) {
    const index = Number((params && params.index) || 0);
    if (index === this.data.activeCat) return;
    this.setData({ activeCat: index }, () => this.render());
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t } = rich;
    const data = this.data;

    const layout = getHeaderLayout();
    // 高度直接取原生导航栏高（状态栏 + 44px），标题绝对定位、行高固定 20px，
    // 保证与购物车等原生导航栏页面的标题、胶囊处于同一水平线。
    const topbar = d('topbar',
      t('nav-title', '产品',
        'position:absolute;left:0;right:0;top:' + layout.titleTop + 'px;' +
        'text-align:center;font-size:16px;font-weight:500;color:#000000;' +
        'line-height:20px;pointer-events:none;'),
      'position:relative;height:' + layout.height + 'px;'
    );

    let body = '';
    if (data.activeTab === 0 || data.activeTab === 1) {
      body = this.buildProductSection(data.activeTab === 1);
    } else if (data.activeTab === 2) {
      body = this.buildCommunitySection();
    } else {
      body = this.buildNewsSection();
    }

    return d('page', topbar + body);
  },

  buildProductSection(withRank) {
    const { d, t, e, img } = rich;
    // 推荐接口返回的商品快照可能不带封面，封面一律以商品服务的实时目录为准。
    const coverByPid = {};
    (productsUtil.getProducts() || []).forEach(function (p) {
      const key = String(p.pid || p.id || '');
      if (key && p.cover) coverByPid[key] = p.cover;
    });
    // 渲染前再过滤一次：版本变化时可立即隐藏已删商品，不必等推荐接口返回。
    // 推荐接口按实时分数返回，这里统一改为固定顺序，保证产品页排列不随热度/偏好变化。
    const list = productsUtil.sortByFixedOrder(this.filterLiveProducts(this.data.products));
    if (!list.length) {
      return d('empty', this.data.loading ? '加载中…' : '暂无推荐内容');
    }
    const note = withRank ? d('section-note', '按全场浏览 / 加购 / 成交热度排序') : '';
    const cards = list.map(function (p, i) {
      const rank = (i < 3 && withRank)
        ? t('rank', 'TOP ' + (i + 1))
        : '';
      // 有封面就展示后台配置的商品图，未配置封面的商品仍保留占位，避免卡片塌陷。
      const src = api.absoluteUrl(coverByPid[String(p.pid || p.id || '')] || p.cover || '');
      const cover = d('pcard-cover',
        src
          ? img(esc(src).replace(/'/g, '%27'),
              'width:100%;height:100px;display:block;object-fit:cover;flex-shrink:0;')
          : t('pcard-cover-icon', p.emoji || '📦') +
            t('pcard-cover-label', '封面图')
      );
      return e('a', 'pcard',
        rank +
        cover +
        t('pcard-name', esc(p.name || '')) +
        d('pcard-bottom',
          (hasPrice(p.price)
            ? t('pcard-price', p.price + '元')
            : t('pcard-price pcard-price-pending', '价格待定')) +
          (p.tag ? t('pcard-tag', esc(p.tag)) : '')
        ),
        '', { href: 'action:onProduct?pid=' + encodeURIComponent(p.pid || p.id || '') });
    }).join('');
    // 占位卡片用普通 div 渲染（非链接），点击不会触发 linktap，因此不会进入商品详情页。
    const comingSoonCard = d('pcard pcard-soon', '其他功能正在开发');
    return note + d('grid', cards + comingSoonCard);
  },

  buildCommunitySection() {
    const { d, t, e } = rich;
    const posts = this.data.posts;
    if (!posts.length) {
      return d('empty', this.data.loading ? '加载中…' : '社区还没有内容，去发第一条晒单吧');
    }
    const cardsWithLink = posts.map(function (p) {
      return e('a', 'ccard',
        t('ccard-title', (p.status === 'top' ? '📌 ' : '') + esc(p.title || p.content || '')) +
        t('ccard-content', esc(p.content || '')) +
        t('ccard-meta', esc(p.nickname || p.author || '') + ' · ♥ ' + (p.like_count || 0) +
          ' · 💬 ' + (p.comment_count || 0)),
        '', { href: 'action:onOpenPost?id=' + p.id });
    }).join('');
    return d('section-note', '社区热门晒单 · 真实使用反馈') + cardsWithLink +
      e('a', 'ccard-more', '进入社区 ›', '', { href: 'action:onGoCommunity' });
  },

  buildNewsSection() {
    const { d, t, e } = rich;
    const data = this.data;
    const cat = data.categories[data.activeCat];
    const list = data.activeCat === 0
      ? data.allNews
      : data.allNews.filter(function (n) { return n.cat === cat; });

    const subTabs = d('tabs',
      d('tabs-inner', data.categories.map(function (c, i) {
        return e('a', 'tab' + (i === data.activeCat ? ' tab-active' : ''), c, '',
          { href: 'action:onNewsCat?index=' + i });
      }).join(''))
    );

    const hero = d('hero', data.headlines.map(function (h) {
      return d('hero-card',
        d('hero-top', t('hero-emoji', h.emoji) + t('hero-cat', h.cat)) +
        t('hero-title', h.title) +
        t('hero-desc', h.desc) +
        t('hero-meta', h.date + ' · ' + h.source)
      );
    }).join(''));

    let news;
    if (!list.length) {
      news = d('empty', '该分类暂无新闻');
    } else {
      news = d('news-list', list.map(function (n) {
        return e('a', 'news',
          d('news-thumb', t('news-emoji', n.emoji)) +
          d('news-body',
            t('news-cat', n.cat) +
            t('news-title', n.title) +
            t('news-desc', n.desc) +
            t('news-meta', n.date + ' · ' + n.source)
          ),
          '', { href: '/pages/news-detail/news-detail?id=' + encodeURIComponent(n.id) });
      }).join(''));
    }
    return subTabs + hero + news;
  }
});
