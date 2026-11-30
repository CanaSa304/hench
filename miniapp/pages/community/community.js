const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api');

// UGC 商品社区首页：话题筛选 + 最新 / 最热排序 + 晒单卡片（点赞 / 评论 / 详情）

const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 0 0 calc(env(safe-area-inset-bottom) + 90px);
}
.topbar {
  background: var(--md-primary);
  padding: 10px 16px 12px;
  box-shadow: var(--md-elev-4);
}
.topbar-title { font-size: 17px; font-weight: 600; color: #000000; }
.topbar-sub { display: block; font-size: 11px; color: #000000; margin-top: 3px; }
.tabs {
  background: var(--md-surface);
  white-space: nowrap;
  overflow-x: auto;
  border-bottom: 1px solid var(--md-divider);
}
.tabs-inner { display: inline-flex; align-items: center; padding: 6px 14px; }
.tab {
  font-size: 13px;
  color: #000000;
  padding: 6px 12px;
  margin: 0 2px;
  border: none;
  border-radius: var(--md-radius-pill);
  background: transparent;
}
.tab-active { color: #000000; background: var(--md-primary); font-weight: 600; }
.sortbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px 4px;
  background: var(--md-bg);
}
.sort-hint { font-size: 12px; color: #000000; }
.sort-group { display: flex; align-items: center; }
.sort-btn {
  font-size: 12px;
  color: #000000;
  padding: 5px 12px;
  border: 1px solid var(--md-divider);
  background: var(--md-surface);
}
.sort-btn-on { color: #000000; background: var(--md-primary); border-color: var(--md-primary); font-weight: 600; }
.list { padding: 10px 16px 0; }
.card {
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius-lg);
  padding: 14px;
  margin-bottom: 10px;
  box-shadow: var(--md-elev-1);
}
.card-top { border: none; box-shadow: 0 0 0 1px var(--md-primary), var(--md-elev-1); }
.badge-top {
  display: inline-block;
  font-size: 10px;
  font-weight: 600;
  color: #fff;
  background: var(--md-tertiary);
  border-radius: var(--md-radius-pill);
  padding: 2px 7px;
  margin-right: 6px;
  vertical-align: middle;
}
.head { display: flex; align-items: center; margin-bottom: 9px; }
.avatar {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--md-primary-container);
  color: #000000;
  font-size: 14px;
  font-weight: 600;
  text-align: center;
  line-height: 34px;
  margin-right: 9px;
  flex-shrink: 0;
}
.head-body { flex: 1; min-width: 0; }
.author { display: block; font-size: 13px; font-weight: 600; color: #000000; }
.time { display: block; font-size: 11px; color: #000000; margin-top: 2px; }
.title { font-size: 15px; font-weight: 600; color: #000000; line-height: 1.4; margin-bottom: 6px; }
.content {
  font-size: 13px;
  color: #000000;
  line-height: 1.65;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
.imgs { display: flex; flex-wrap: wrap; margin-top: 10px; }
.pimg { width: 78px; height: 78px; border-radius: var(--md-radius); margin: 0 6px 6px 0; }
.topics { display: flex; flex-wrap: wrap; margin-top: 10px; }
.chip {
  font-size: 11px;
  color: #000000;
  background: rgba(248, 245, 236, 0.12);
  border-radius: var(--md-radius-pill);
  padding: 3px 9px;
  margin: 0 6px 6px 0;
}
.product {
  margin-top: 10px;
  background: var(--md-surface-2);
  border-radius: var(--md-radius);
  padding: 8px 10px;
}
.product-text { font-size: 12px; color: #000000; }
.foot { display: flex; align-items: center; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--md-divider); }
.ft-item { font-size: 12px; color: #000000; margin-right: 20px; }
.ft-on { color: #E91E63; font-weight: 600; }
.ft-right { margin-left: auto; margin-right: 0; font-size: 12px; color: #000000; font-weight: 500; }
.fab {
  position: fixed;
  right: 16px;
  bottom: calc(env(safe-area-inset-bottom) + 20px);
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: var(--md-primary);
  color: #000000;
  font-size: 28px;
  line-height: 54px;
  text-align: center;
  box-shadow: var(--md-elev-4);
}
.empty { display: flex; flex-direction: column; align-items: center; padding: 80px 0; }
.empty-emoji { font-size: 48px; margin-bottom: 12px; }
.empty-text { font-size: 14px; color: #000000; margin-bottom: 16px; }
.empty-btn {
  background: var(--md-primary);
  color: #000000;
  font-size: 14px;
  font-weight: 500;
  padding: 8px 20px;
  border-radius: var(--md-radius);
}
.more { text-align: center; font-size: 12px; color: #000000; padding: 14px 0 4px; }
`;

const rich = createRenderer(PAGE_WXSS);

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 相对路径（/community/uploads/xx）补全为可访问的绝对地址
function absUrl(u) {
  return api.absoluteUrl(u);
}

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    posts: [],
    topics: [],
    tabs: ['全部'],
    activeTab: 0,
    sort: 'latest',
    page: 1,
    hasMore: true,
    loading: false,
    keyword: ''
  },

  onLoad() {
    this.loadTopics();
    this.loadPosts(true);
  },

  onShow() {
    // 发布 / 点赞后回到列表时刷新
    if (this.data.posts.length) this.loadPosts(true);
  },

  onPullDownRefresh() {
    this.loadPosts(true, function () { wx.stopPullDownRefresh(); });
    setTimeout(function () { wx.stopPullDownRefresh(); }, 3000);
  },

  onReachBottom() {
    if (this.data.hasMore) this.loadPosts(false);
  },

  loadTopics() {
    const self = this;
    api.getCommunityTopics()
      .then((list) => {
        const names = (list || []).map(function (t) { return t.name; }).slice(0, 8);
        self.setData({ topics: list || [], tabs: ['全部'].concat(names) }, () => self.render());
      })
      .catch(() => {});
  },

  loadPosts(reset, done) {
    if (this.data.loading) return;
    const page = reset ? 1 : this.data.page + 1;
    const topic = this.data.activeTab === 0 ? '' : this.data.tabs[this.data.activeTab];
    const self = this;
    this.setData({ loading: true });
    api.listCommunityPosts({ topic: topic, sort: this.data.sort, page: page, limit: 10 })
      .then((res) => {
        const list = (res && res.list) || [];
        const merged = reset ? list : self.data.posts.concat(list);
        self.setData({
          posts: merged,
          page: page,
          hasMore: list.length >= 10,
          loading: false
        }, () => self.render());
      })
      .catch(() => {
        self.setData({ loading: false }, () => self.render());
      })
      .then(() => { if (typeof done === 'function') done(); });
  },

  onTab(params) {
    const index = Number((params && params.index) || 0);
    if (index === this.data.activeTab) return;
    this.setData({ activeTab: index }, () => this.loadPosts(true));
  },

  onSort(params) {
    const sort = (params && params.sort) || 'latest';
    if (sort === this.data.sort) return;
    this.setData({ sort: sort }, () => this.loadPosts(true));
  },

  // 点赞 / 取消点赞（本地即时反馈，失败回滚）
  onLike(params) {
    const id = Number((params && params.id) || 0);
    if (!id) return;
    const self = this;
    const posts = this.data.posts.map(function (p) {
      if (p.id !== id) return p;
      return Object.assign({}, p, {
        liked: !p.liked,
        like_count: Math.max(0, (p.like_count || 0) + (p.liked ? -1 : 1))
      });
    });
    this.setData({ posts: posts }, () => this.render());
    api.toggleCommunityLike(id)
      .then((res) => {
        const fixed = self.data.posts.map(function (p) {
          if (p.id !== id || !res) return p;
          return Object.assign({}, p, {
            liked: !!res.liked,
            like_count: res.like_count != null ? res.like_count : p.like_count
          });
        });
        self.setData({ posts: fixed }, () => self.render());
      })
      .catch(() => {
        wx.showToast({ title: '需要先登录', icon: 'none' });
        self.setData({ posts: self.data.posts.map(function (p) {
          if (p.id !== id) return p;
          return Object.assign({}, p, {
            liked: !p.liked,
            like_count: Math.max(0, (p.like_count || 0) + (p.liked ? -1 : 1))
          });
        }) }, () => self.render());
      });
  },

  onOpen(params) {
    const id = (params && params.id) || '';
    if (!id) return;
    wx.navigateTo({ url: '/pages/community-detail/community-detail?id=' + encodeURIComponent(id) });
  },

  onCreate() {
    if (!(wx.getStorageSync('token') || '')) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/community-post/community-post' });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e, img } = rich;
    const data = this.data;

    const topbar = d('topbar',
      t('topbar-title', '社区') +
      t('topbar-sub', '真实晒单 · 选购参考 · 使用交流')
    );

    const tabs = d('tabs',
      d('tabs-inner', data.tabs.map(function (name, i) {
        return e('a', 'tab' + (i === data.activeTab ? ' tab-active' : ''), esc(name), '',
          { href: 'action:onTab?index=' + i });
      }).join(''))
    );

    const sortbar = d('sortbar',
      t('sort-hint', data.sort === 'hot' ? '按热度排序' : '按发布时间排序') +
      d('sort-group',
        e('a', 'sort-btn' + (data.sort === 'latest' ? ' sort-btn-on' : ''), '最新', '',
          { href: 'action:onSort?sort=latest' }) +
        e('a', 'sort-btn' + (data.sort === 'hot' ? ' sort-btn-on' : ''), '最热', '',
          { href: 'action:onSort?sort=hot' })
      )
    );

    let list;
    if (!data.posts.length) {
      list = d('empty',
        t('empty-emoji', '📝') +
        t('empty-text', data.loading ? '加载中…' : '还没有内容，来发第一条晒单吧') +
        e('a', 'empty-btn', '发布晒单', '', { href: 'action:onCreate' })
      );
    } else {
      list = d('list', data.posts.map(function (p) {
        const initial = (p.nickname || p.author || '?').trim().charAt(0) || '?';
        const images = (p.images || []).slice(0, 3).map(function (u) {
          return img(absUrl(u), '', '');
        }).join('');
        const chips = (p.topics || []).map(function (tp) {
          return t('chip', '#' + esc(tp));
        }).join('');
        const product = p.pid
          ? d('product', e('a', 'product-text', '🛍 ' + esc(p.product_name || p.pid), '',
              { href: '/pages/product-detail/product-detail?id=' + encodeURIComponent(p.pid) }))
          : '';
        return d('card' + (p.status === 'top' ? ' card-top' : ''),
          d('head',
            d('avatar', esc(initial)) +
            d('head-body',
              t('author', esc(p.nickname || p.author || '匿名用户')) +
              t('time', (p.created_at || '').split(' ')[0])
            )
          ) +
          (p.title
            ? e('a', 'title', (p.status === 'top' ? t('badge-top', '置顶') : '') + esc(p.title), '',
                { href: 'action:onOpen?id=' + p.id })
            : '') +
          d('content', esc(p.content || '')) +
          (images ? d('imgs', images) : '') +
          (chips ? d('topics', chips) : '') +
          product +
          d('foot',
            e('span', 'ft-item' + (p.liked ? ' ft-on' : ''),
              (p.liked ? '♥ ' : '♡ ') + (p.like_count || 0) + ' 赞', '',
              { href: 'action:onLike?id=' + p.id }) +
            e('span', 'ft-item', '💬 ' + (p.comment_count || 0) + ' 评论') +
            e('a', 'ft-right', '查看详情 ›', '', { href: 'action:onOpen?id=' + p.id })
          )
        );
      }).join('') + d('more', data.hasMore ? '上拉加载更多' : '没有更多内容了'));
    }

    const fab = e('a', 'fab', '＋', '', { href: 'action:onCreate' });

    return d('page', topbar + tabs + sortbar + list + fab);
  }
});
