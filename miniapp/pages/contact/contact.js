const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.contact-page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding-bottom: env(safe-area-inset-bottom);
}
.search-box {
  display: flex;
  align-items: center;
  height: 40px;
  margin: 10px 16px 6px;
  padding: 0 12px;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius-pill);
  box-shadow: var(--md-elev-1);
  box-sizing: border-box;
}
.search-icon { font-size: 14px; margin-right: 7px; color: #000000; }
.search-input { flex: 1; font-size: 14px; color: #000000; height: 40px; }
.search-ph { color: #000000; }
.search-clear {
  font-size: 13px;
  color: #000000;
  padding: 0 4px;
}
.list-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 16px 9px;
}
.lb-text { font-size: 12px; color: #000000; font-weight: 500; }
.lb-action { font-size: 12px; color: #000000; font-weight: 600; }
.chat-list {
  background: var(--md-surface);
  margin: 0 16px;
  border: none;
  border-radius: var(--md-radius);
  overflow: hidden;
  box-shadow: var(--md-elev-1);
}
.chat-item {
  display: flex;
  align-items: center;
  padding: 12px;
  border-bottom: 1px solid var(--md-divider);
}
.avatar-wrap {
  position: relative;
  width: 46px;
  height: 46px;
  border-radius: 50%;
  border: none;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.avatar-text {
  font-size: 17px;
  color: #000000;
  font-weight: 700;
}
.badge {
  position: absolute;
  top: -2px;
  right: -2px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  box-sizing: border-box;
  border-radius: var(--md-radius-pill);
  background: var(--md-primary);
  border: 1px solid var(--md-surface);
  color: #000000;
  font-size: 10px;
  line-height: 15px;
  text-align: center;
}
.chat-body {
  flex: 1;
  min-width: 0;
  margin-left: 11px;
}
.chat-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.chat-name {
  font-size: 15px;
  font-weight: 500;
  color: #000000;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.chat-time {
  font-size: 11px;
  color: #000000;
  flex-shrink: 0;
  margin-left: 8px;
}
.chat-line-sub { margin-top: 6px; }
.chat-msg {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: #000000;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.mute { font-size: 11px; margin-left: 6px; flex-shrink: 0; }
.state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 30px 0;
}
.state-text { font-size: 13px; color: #000000; }
.state-actions { display: flex; margin-top: 10px; }
.state-retry {
  margin-top: 10px;
  font-size: 13px;
  color: #000000;
  padding: 5px 20px;
  border: 1px solid var(--md-primary);
  border-radius: var(--md-radius);
  font-weight: 500;
  background: transparent;
  margin-right: 10px;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 100px;
}
.empty-emoji { font-size: 55px; }
.empty-text { font-size: 14px; color: #000000; margin-top: 12px; }
.empty-actions { margin-top: 20px; }
.empty-btn {
  display: inline-block;
  padding: 8px 28px;
  font-size: 14px;
  font-weight: 500;
  color: #000000;
  background: var(--md-primary);
  border-radius: var(--md-radius);
  box-shadow: var(--md-elev-1);
}
.list-tip {
  text-align: center;
  font-size: 11px;
  color: #000000;
  padding: 15px 0;
}
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    keyword: '',
    chats: [],
    list: [],
    unreadTotal: 0,
    loading: true,
    error: '',
    needLogin: false
  },

  onShow() {
    const token = wx.getStorageSync('token') || '';
    if (!token) {
      this.setData({
        loading: false, error: '', needLogin: true,
        list: [], chats: [], unreadTotal: 0
      }, () => this.render());
      return;
    }
    this.setData({ needLogin: false });
    this.loadChats();
  },

  onPullDownRefresh() {
    this.loadChats().then(() => wx.stopPullDownRefresh(), () => wx.stopPullDownRefresh());
  },

  loadChats() {
    return api.getContacts().then(data => {
      const chats = data.list || [];
      this.setData({
        chats, list: chats,
        unreadTotal: data.unreadTotal || 0,
        loading: false, error: ''
      }, () => this.render());
    }).catch(err => {
      if (err && (err.statusCode === 401 || err.code === 401)) {
        wx.removeStorageSync('token');
        wx.removeStorageSync('user');
        const app = typeof getApp === 'function' ? getApp() : null;
        if (app && app.globalData) { app.globalData.token = ''; app.globalData.user = null; }
        this.setData({
          loading: false, error: '', needLogin: true,
          list: [], chats: [], unreadTotal: 0
        }, () => this.render());
        return;
      }
      this.setData({ loading: false, error: err.message || '加载失败' }, () => this.render());
    });
  },

  onSearch(e) { this.setData({ keyword: e.detail }, () => this.applyKeyword()); },
  onClearSearch() { this.setData({ keyword: '' }, () => this.applyKeyword()); },

  applyKeyword() {
    const kw = (this.data.keyword || '').trim().toLowerCase();
    const list = kw
      ? this.data.chats.filter(c => (c.name || '').toLowerCase().includes(kw) ||
                                   (c.lastMsg || '').toLowerCase().includes(kw))
      : this.data.chats;
    this.setData({ list }, () => this.render());
  },

  // 点击会话项在 buildHtml 中已渲染为可跳转的 <a>，这里仅保留“全部已读”
  onReadAll() {
    api.markAllRead()
      .then(() => this.loadChats())
      .catch(() => this.loadChats());
  },
  onGoLogin() { wx.navigateTo({ url: '/pages/login/login' }); },

  render() {
    this.setData({ html: this.buildHtml() });
  },

  buildHtml() {
    const { d, t, e } = rich;
    const data = this.data;

    if (data.needLogin) {
      return d('contact-page',
        d('empty', t('empty-emoji', '🔒') + t('empty-text', '登录后才能查看会话')) +
        d('empty-actions', d('empty-btn', '去登录'))
      );
    }
    if (data.loading) {
      return d('contact-page', d('state', t('state-text', '加载中…')));
    }
    if (data.error) {
      return d('contact-page', d('state',
        t('state-text', data.error) +
        d('state-actions',
          d('state-retry', '重试') + d('state-retry', '设置服务地址')
        )
      ));
    }

    let inner = '';
    if (data.unreadTotal > 0) {
      inner += d('list-bar', t('lb-text', data.unreadTotal + ' 条未读消息') +
        e('a', 'lb-action', '全部已读', '', { href: 'action:onReadAll' }));
    }

    if (data.list.length === 0) {
      const tip = data.keyword ? '没有找到相关聊天' : '暂无聊天消息';
      inner += d('empty', t('empty-emoji', '💬') + t('empty-text', tip));
    } else {
      inner += d('chat-list',
        data.list.map(function (item) {
          const badge = item.unread > 0
            ? d('badge', item.unread > 99 ? '99+' : String(item.unread))
            : '';
          const msgCls = item.draft ? 'chat-msg is-draft' : 'chat-msg';
          const body =
            e('div', 'avatar-wrap',
              t('avatar-text', item.avatar) + badge,
              'background:' + (item.color || '#f8f5ec') + ';'
            ) +
            d('chat-body',
              d('chat-line', t('chat-name', item.name) + t('chat-time', item.time)) +
              d('chat-line chat-line-sub',
                t(msgCls, (item.draft ? '[草稿] ' : '') + item.lastMsg) +
                (item.mute ? d('mute', '🔕') : '')
              )
            );
          return e('a', 'chat-item', body, '',
            { href: '/pages/chat/chat?id=' + encodeURIComponent(item.id) + '&name=' + encodeURIComponent(item.name || '') });
        }).join('')
      );
      inner += d('list-tip', '共 ' + data.list.length + ' 个会话');
    }

    return d('contact-page',
      d('search-box', t('search-icon', '🔍') + t('search-ph', '搜索联系人或消息')) + inner
    );
  }
});
