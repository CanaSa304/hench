const { createRenderer } = require('../../utils/rich.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.notify-page {
  min-height: 100vh;
  background: var(--md-bg);
  padding-bottom: calc(20px + env(safe-area-inset-bottom));
}
.notify-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--md-surface);
  padding: 14px 16px;
  padding-top: calc(14px + env(safe-area-inset-top));
  box-shadow: var(--md-elev-2);
}
.nb-title { font-size: 17px; font-weight: 500; color: #000000; letter-spacing: 0.5px; }
.nb-all { font-size: 13px; color: #000000; font-weight: 500; }
.notice-list { padding: 12px 16px; }
.notice-item {
  display: flex;
  align-items: flex-start;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  padding: 13px 12px;
  margin-bottom: 8px;
  box-shadow: var(--md-elev-1);
}
.notice-visual {
  width: 44px;
  height: 44px;
  border-radius: var(--md-radius);
  background: var(--md-surface-2);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.notice-emoji { font-size: 24px; }
.notice-body { flex: 1; margin-left: 11px; min-width: 0; }
.notice-top { display: flex; align-items: center; justify-content: space-between; }
.notice-title { font-size: 15px; font-weight: 500; color: #000000; }
.notice-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--md-primary);
  flex-shrink: 0;
  margin-left: 6px;
}
.notice-desc { font-size: 13px; color: #000000; margin: 5px 0; display: block; line-height: 1.5; }
.notice-time { font-size: 11px; color: #000000; display: block; }
.empty { display: flex; flex-direction: column; align-items: center; padding-top: 100px; }
.empty-emoji { font-size: 55px; }
.empty-text { font-size: 15px; color: #000000; margin-top: 13px; }
.empty-sub { font-size: 12px; color: #000000; margin-top: 6px; text-align: center; line-height: 1.6; }
.empty-retry {
  display: block;
  margin-top: 16px;
  padding: 8px 20px;
  border-radius: var(--md-radius);
  background: var(--md-primary);
  color: #000000;
  font-size: 13px;
}
`;

const rich = createRenderer(PAGE_WXSS);
const api = require('../../utils/api.js');

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 后端返回 "YYYY-MM-DD HH:mm:ss"（不用 Date.parse，避免 iOS 解析失败）
function formatTime(value) {
  const s = String(value || '');
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(s);
  if (!m) return s;
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  const now = new Date();
  const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yest = yesterday.getFullYear() + '-' + pad(yesterday.getMonth() + 1) + '-' + pad(yesterday.getDate());
  const day = m[1] + '-' + m[2] + '-' + m[3];
  const hm = m[4] + ':' + m[5];
  if (day === today) return '今天 ' + hm;
  if (day === yest) return '昨天 ' + hm;
  return m[2] + '-' + m[3] + ' ' + hm;
}

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    unread: 0,
    notices: [],
    loading: false,
    error: ''
  },

  onLoad() { this.render(); },

  onShow() { this.loadNotifications(); },

  onPullDownRefresh() {
    this.loadNotifications(function () { wx.stopPullDownRefresh(); });
    setTimeout(function () { wx.stopPullDownRefresh(); }, 3000);
  },

  // 与「我的」页右上角通知入口共用同一个接口，两处已读状态始终一致
  loadNotifications(done) {
    if (this.data.loading) {
      if (typeof done === 'function') done();
      return;
    }
    const firstLoad = !this.data.notices.length && !this.data.error;
    this.setData({ loading: true }, () => { if (firstLoad) this.render(); });
    api.getNotifications(50)
      .then((res) => {
        const data = res || {};
        this.setData({
          notices: data.list || [],
          unread: data.unread || 0,
          loading: false,
          error: ''
        }, () => this.render());
      })
      .catch((err) => {
        this.setData({
          loading: false,
          error: (err && err.message) || '通知加载失败'
        }, () => this.render());
      })
      .then(() => { if (typeof done === 'function') done(); });
  },

  onRetry() {
    this.setData({ error: '' }, () => this.loadNotifications());
  },

  onReadAll() { this.markRead({ all: true }); },

  onTap(params) {
    const id = Number(params && params.id);
    const item = this.data.notices.filter((n) => n.id === id)[0];
    if (!item) return;
    if (!item.read) this.markRead({ id: id });
    const link = item.link || '';
    if (link.indexOf('/pages/') === 0) wx.navigateTo({ url: link });
  },

  markRead(payload) {
    const target = payload || {};
    const notices = this.data.notices.map((n) =>
      (target.all || n.id === target.id) ? Object.assign({}, n, { read: true }) : n);
    const unread = notices.filter((n) => !n.read).length;
    this.setData({ notices, unread }, () => this.render());
    api.readNotifications(target).then((res) => {
      if (res && typeof res.unread === 'number' && res.unread !== this.data.unread) {
        this.setData({ unread: res.unread }, () => this.render());
      }
    }).catch(() => {
      wx.showToast({ title: '标记已读失败', icon: 'none' });
      this.loadNotifications();
    });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const data = this.data;
    const bar = d('notify-bar',
      d('nb-title', '通知' + (data.unread ? ' · ' + data.unread + ' 条未读' : '')) +
      (data.unread > 0 ? e('a', 'nb-all', '全部已读', 'text-decoration:none;', { href: 'action:onReadAll' }) : '')
    );

    let body;
    if (data.loading && !data.notices.length) {
      body = d('empty', t('empty-emoji', '⏳') + t('empty-text', '正在加载通知…'));
    } else if (!data.notices.length && data.error) {
      body = d('empty',
        t('empty-emoji', '📭') +
        t('empty-text', '暂时无法加载通知') +
        t('empty-sub', esc(data.error)) +
        e('a', 'empty-retry', '重新加载', 'text-decoration:none;', { href: 'action:onRetry' }));
    } else if (!data.notices.length) {
      body = d('empty',
        t('empty-emoji', '🔔') +
        t('empty-text', '暂无通知') +
        t('empty-sub', '订单、优惠券、会员与账号动态会在这里提醒你'));
    } else {
      body = d('notice-list',
        data.notices.map((n) => {
          const extra = n.read ? 'opacity:0.6;' : '';
          const inner =
            d('notice-visual', t('notice-emoji', esc(n.emoji || '🔔'))) +
            d('notice-body',
              d('notice-top', t('notice-title', esc(n.title)) + (n.read ? '' : d('notice-dot'))) +
              t('notice-desc', esc(n.desc)) +
              t('notice-time', esc(formatTime(n.time)))
            );
          return e('a', 'notice-item', inner, extra,
            { href: 'action:onTap?id=' + n.id });
        }).join('')
      );
    }
    return d('notify-page', bar + body);
  }
});
