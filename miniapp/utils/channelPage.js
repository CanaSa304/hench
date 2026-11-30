/**
 * utils/channelPage.js
 * 频道占位页（折扣专区 / 技术服务 / 企业支持 / 个人定制）共用逻辑。
 * 整页渲染为 HTML 字符串，由 mp-html 组件渲染（支持内部事件）。
 * 已支持上拉加载更多（分页）。
 */
const { createRenderer } = require('./rich.js');
const htmlTap = require('./htmlTap');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 12px 16px calc(env(safe-area-inset-bottom) + 20px);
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
  padding: 20px 20px 18px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.hero-title { font-size: 22px; font-weight: 500; color: #000000; line-height: 1.15; letter-spacing: -0.5px; }
.hero-subtitle { margin-top: 6px; font-size: 13px; color: #000000; }
.section-title {
  margin: 24px 0 12px;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 1px;
  text-transform: uppercase;
  color: #000000;
}
.post-list { display: flex; flex-direction: column; gap: 8px; }
.post-item {
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  padding: 16px 16px 14px;
  box-shadow: var(--md-elev-1);
}
.post-content {
  font-size: 15px;
  line-height: 1.65;
  color: #000000;
  white-space: pre-wrap;
  word-break: break-all;
}
.post-meta { margin-top: 10px; display: flex; align-items: center; gap: 8px; }
.post-author { font-size: 12px; color: #000000; font-weight: 500; }
.post-time { font-size: 11px; color: #000000; }
.empty { margin-top: 40px; text-align: center; font-size: 13px; color: #000000; }
.foot { text-align: center; font-size: 12px; color: #000000; padding: 16px 0; }
`;

const rich = createRenderer(PAGE_WXSS);
const PAGE_SIZE = 10;

function makeChannelPage(channel, title, subtitle) {
  return {
    data: {
      html: '',
      title: title,
      subtitle: subtitle,
      posts: [],
      page: 1,
      limit: PAGE_SIZE,
      loading: false,
      finished: false,
      loadingMore: false
    },

    onShow() { this.loadPosts(null, true); },

    onReachBottom() {
      if (!this.data.finished && !this.data.loading) this.loadPosts(null, false);
    },

    // mp-html 点击分发（见 utils/htmlTap.js）
    onHtmlTap(e) { htmlTap.handle(e, this); },

    onPullDownRefresh() { this.loadPosts(function () { wx.stopPullDownRefresh(); }, true); },

    loadPosts(done, reset) {
      const page = reset ? 1 : this.data.page + 1;
      this.setData({ loading: !reset ? true : this.data.loading });
      const api = require('./api');
      api.listPosts(channel, this.data.limit, page)
        .then(function (posts) {
          const arr = posts || [];
          const list = reset ? arr : this.data.posts.concat(arr);
          this.setData({
            posts: list,
            page: page,
            finished: arr.length < this.data.limit,
            loading: false
          });
          this.render();
        }.bind(this))
        .catch(function () {
          this.setData({ loading: false });
          if (reset) { this.setData({ posts: [] }); this.render(); }
          wx.showToast({ title: '加载失败，请确认后端已启动', icon: 'none' });
        }.bind(this))
        .then(function () { if (done) done(); });
    },

    render() { this.setData({ html: this.buildHtml() }); },

    buildHtml() {
      const d = rich.d, t = rich.t;
      const hero = d('hero',
        d('hero-bar') + d('hero-inner', t('hero-title', this.data.title) + t('hero-subtitle', this.data.subtitle))
      );
      let body;
      if (!this.data.loading && this.data.posts.length === 0) {
        body = d('empty', '暂无内容，去「发布」页发布吧');
      } else {
        body = d('post-list',
          this.data.posts.map(function (p) {
            return d('post-item',
              t('post-content', p.content) +
              d('post-meta', (p.author ? t('post-author', p.author) : '') + t('post-time', p.createdAt || ''))
            );
          }).join('')
        );
      }
      const foot = this.data.posts.length
        ? (this.data.finished ? d('foot', '没有更多了') : d('foot', this.data.loading ? '加载中…' : '上拉加载更多'))
        : '';
      return d('page', hero + d('section-title', '已发布内容') + body + foot);
    }
  };
}

module.exports = { makeChannelPage };
