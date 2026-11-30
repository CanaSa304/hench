const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');
const userStore = require('../../utils/user.js');
const chatSocket = require('../../utils/chatSocket.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.chat-container {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  box-sizing: border-box;
  background-color: var(--md-bg);
}
.time-tip { text-align: center; font-size: 12px; color: #000000; padding: 10px 0 5px; }
.msg-list { flex: 1; padding: 10px 12px; box-sizing: border-box; }
.msg-space { height: 10px; }
.msg-row { display: flex; align-items: flex-start; margin-bottom: 14px; }
.avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: none;
  background: var(--md-primary-container);
  color: #000000;
  font-size: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: hidden;
}
.msg-fail { font-size: 11px; color: var(--md-error); margin-top: 4px; align-self: flex-end; font-weight: 500; }
.bubble-wrap { display: flex; flex-direction: column; max-width: 62%; margin: 0 9px; min-width: 0; }
.bubble {
  max-width: 100%;
  padding: 9px 11px;
  font-size: 14px;
  line-height: 1.5;
  border-radius: var(--md-corner-lg);
  word-break: break-all;
  box-sizing: border-box;
}
.bubble-other { background-color: var(--md-surface-variant); color: #000000; border-top-left-radius: var(--md-corner-sm); }
.bubble-self { background-color: var(--md-primary-container); color: #000000; border-top-right-radius: var(--md-corner-sm); }
.state { display: flex; flex-direction: column; align-items: center; padding: 40px 0; }
.state-text { font-size: 13px; color: #000000; }
.state-actions { display: flex; margin-top: 10px; }
.state-retry {
  margin-top: 10px;
  font-size: 13px;
  color: #000000;
  padding: 5px 20px;
  border: 1px solid var(--md-outline);
  border-radius: var(--md-corner-full);
  font-weight: 500;
  background: transparent;
  margin-right: 10px;
}
.input-bar {
  display: flex;
  align-items: center;
  padding: 8px 10px;
  background-color: var(--md-surface);
  border-top: 1px solid var(--md-outline-variant);
  padding-bottom: calc(8px + env(safe-area-inset-bottom));
}
.voice-icon, .plus-icon {
  font-size: 20px;
  width: 30px;
  text-align: center;
  flex-shrink: 0;
  color: #000000;
}
.msg-input {
  flex: 1;
  height: 36px;
  margin: 0 6px;
  padding: 0 12px;
  background-color: var(--md-surface-variant);
  border: none;
  border-radius: var(--md-corner-full);
  font-size: 14px;
  color: #000000;
  display: flex;
  align-items: center;
}
.msg-input-ph { color: #000000; }
.send-btn {
  height: 36px;
  padding: 0 14px;
  border-radius: var(--md-corner-full);
  background-color: var(--md-primary);
  color: #000000;
  font-size: 14px;
  font-weight: 500;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  // 复用全局 liveRefresh：仅同步自己的头像，不重放消息加载，避免打断输入/滚动
  liveRefresh: 5000,
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    chatId: '',
    contactName: '聊天',
    avatarText: '恒',
    avatarColor: '#007aff',
    selfAvatarUrl: '',
    online: false,
    connected: false,
    lastActive: '',
    timeTip: '',
    inputValue: '',
    scrollToId: '',
    messages: [],
    loading: true,
    error: ''
  },

  onLoad(options) {
    const id = options.id || 'c1';
    const name = options.name ? decodeURIComponent(options.name) : '';
    this.setData({ chatId: id, contactName: name || '聊天' });
    if (name) wx.setNavigationBarTitle({ title: name });
    this.refreshSelfAvatar();
    this.loadChat();
    this.connectSocket();
  },

  onUnload() {
    this.disconnectSocket();
    const value = (this.data.inputValue || '').trim();
    if (this.data.chatId && value) {
      api.saveDraft(this.data.chatId, value).catch(() => {});
    }
  },

  onHide() {
    // 页面不可见时断开，避免无意义的长连接
    this.disconnectSocket();
  },

  onShow() {
    // 从其他页返回且未连接时重连；同时立即同步「我的」页头像
    if (!this.socket && this.data.chatId) this.connectSocket();
    this.refreshSelfAvatar();
  },

  // WebSocket 实时连接（替代轮询）
  connectSocket() {
    this.disconnectSocket();
    const token = wx.getStorageSync('token') || '';
    const self = this;
    this.socket = chatSocket.createConnection({
      chatId: this.data.chatId,
      token: token,
      onOpen() {
        self.setData({ connected: true });
        if (self.socket) self.socket.send({ type: 'sync' });
      },
      onMessage(data) { self.handleMessage(data); },
      onClose() { self.setData({ connected: false }); },
      onError(err) {
        self.setData({ connected: false });
        console.error('[chat ws]', err);
      }
    });
  },

  disconnectSocket() {
    if (this.socket) { this.socket.close(); this.socket = null; }
    this.setData({ connected: false });
  },

  handleMessage(data) {
    if (!data) return;
    if (data.type === 'history' && Array.isArray(data.data)) {
      const list = data.data;
      this.setData({ messages: list, loading: false, error: '' });
      this.scrollToBottom(list);
      this.render();
      return;
    }
    const m = data.type === 'message' ? data.data : data;
    if (!m) return;
    this.upsertMessage(m);
  },

  // 插入/更新单条消息：clientId 命中乐观消息则就地替换，否则按 id 去重或追加
  upsertMessage(m) {
    const list = this.data.messages.slice();
    if (m.clientId) {
      const idx = list.findIndex(function (x) { return x.clientId === m.clientId; });
      if (idx >= 0) {
        list[idx] = Object.assign({}, list[idx], m, { pending: false, failed: false });
        this.setData({ messages: list });
        this.scrollToBottom(list);
        this.render();
        return;
      }
    }
    if (m.id != null) {
      const idx = list.findIndex(function (x) { return String(x.id) === String(m.id); });
      if (idx >= 0) {
        list[idx] = Object.assign({}, list[idx], m);
        this.setData({ messages: list });
        this.render();
        return;
      }
    }
    list.push(m);
    this.setData({ messages: list });
    this.scrollToBottom(list);
    this.render();
  },

  markFailed(clientId) {
    const list = this.data.messages.slice();
    const idx = list.findIndex(function (x) { return x.clientId === clientId; });
    if (idx >= 0) {
      list[idx] = Object.assign({}, list[idx], { pending: false, failed: true });
      this.setData({ messages: list });
      this.render();
    }
  },

  onPullDownRefresh() {
    this.loadMessages().then(() => wx.stopPullDownRefresh(), () => wx.stopPullDownRefresh());
  },

  loadChat() {
    this.setData({ loading: true, error: '' });
    return api.getChat(this.data.chatId).then(chat => {
      this.setData({
        contactName: chat.name || this.data.contactName,
        avatarText: chat.avatar || '恒',
        avatarColor: chat.color || '#007aff',
        online: !!chat.online,
        lastActive: chat.last_active || '',
        timeTip: chat.timeTip || ''
      });
      wx.setNavigationBarTitle({ title: chat.name || this.data.contactName });
      return this.loadMessages();
    }).catch(err => {
      this.setData({ loading: false, error: err.message || '加载失败' });
      this.render();
    });
  },

  loadMessages() {
    return api.getMessages(this.data.chatId).then(list => {
      const messages = list || [];
      this.setData({ messages, loading: false, error: '' });
      this.scrollToBottom(messages);
      this.render();
    }).catch(err => {
      this.setData({ loading: false, error: err.message || '加载失败' });
      this.render();
    });
  },

  scrollToBottom(messages) {
    const last = messages[messages.length - 1];
    if (last) this.setData({ scrollToId: 'msg-' + last.id });
  },

  onInput(e) { this.setData({ inputValue: e.detail.value }); },

  onSend() {
    const content = (this.data.inputValue || '').trim();
    if (!content) return;
    this.setData({ inputValue: '' });
    if (this.socket && this.socket.isConnected()) {
      // 通过 WebSocket 发送，先乐观插入（pending），等服务端回执/广播再替换为正式消息
      const clientId = 'tmp_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
      this.upsertMessage({ id: clientId, clientId: clientId, type: 'self', content: content, pending: true, createdAt: Date.now() });
      const ok = this.socket.send({ type: 'message', content: content, clientId: clientId });
      if (!ok) this.markFailed(clientId);
    } else {
      // 未连接 WebSocket 时回退到 REST 发送
      this.doSend(content);
    }
  },

  doSend(content) {
    wx.showLoading({ title: '发送中' });
    api.sendMessage(this.data.chatId, content, 'self')
      .then(() => this.loadMessages())
      .then(() => wx.hideLoading())
      .catch((err) => {
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '发送失败', icon: 'none' });
      });
  },

  resend(params) {
    const id = params && params.id;
    const msg = this.data.messages.find(m => String(m.id) === String(id));
    if (!msg) return;
    this.doSend(msg.content);
  },
  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack();
    else wx.redirectTo({ url: '/pages/contact/contact' });
  },

  // liveRefresh 只调这个：头像变了才重渲染，不碰消息列表 / 输入框
  onLiveRefresh() { this.refreshSelfAvatar(); },

  // 与「我的」/「个人资料」页使用同一头像：本地缓存先渲染，再向服务端校准
  refreshSelfAvatar() {
    const self = this;
    const apply = function (user) {
      const filename = (user && user.avatar) || '';
      const url = filename ? api.getProfileBaseUrl() + '/avatar/' + filename : '';
      if (url === self.data.selfAvatarUrl) return;
      self.setData({ selfAvatarUrl: url }, function () { self.render(); });
    };
    apply(userStore.getUser());
    if (userStore.getToken()) {
      userStore.refreshUser().then(apply).catch(function () {});
    }
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const data = this.data;

    let body;
    if (data.loading) {
      body = d('state', t('state-text', '加载中…'));
    } else if (data.error) {
      body = d('state',
        t('state-text', data.error) +
        d('state-actions', d('state-retry', '重试') + d('state-retry', '设置服务地址'))
      );
    } else if (data.messages.length === 0) {
      body = d('state', t('state-text', '还没有消息，打个招呼吧'));
    } else {
      body = d('msg-list',
        data.messages.map(function (m) {
          const isSelf = m.type === 'self';
          const rowExtra = isSelf ? 'flex-direction:row-reverse;' : '';
          const avatarBg = isSelf ? '#007aff' : data.avatarColor;
          // 自己显示「我的」页同一张头像；未上传时回退原文字占位
          const avatarInner = isSelf && data.selfAvatarUrl
            ? rich.img(data.selfAvatarUrl, 'width:100%;height:100%;display:block;object-fit:cover;')
            : (isSelf ? '我' : data.avatarText);
          const bubbleCls = isSelf ? 'bubble bubble-self' : 'bubble bubble-other';
          let bubbleExtra = '';
          if (m.pending) bubbleExtra += 'opacity:0.55;';
          if (m.failed) bubbleExtra += 'box-shadow:0 0 0 1px var(--md-error);';
          const failCls = isSelf ? 'msg-fail' : 'msg-fail';
          const failExtra = isSelf ? 'align-self:flex-start;' : '';
          return d('msg-row ' + (isSelf ? 'self' : 'other'),
            e('div', 'avatar', avatarInner, 'background:' + avatarBg + ';') +
            d('bubble-wrap',
              e('div', bubbleCls, m.content, bubbleExtra) +
              (m.failed ? e('a', failCls, '发送失败 · 重试', failExtra, { href: 'action:resend?id=' + m.id }) : '')
            ),
            rowExtra
          );
        }).join('') + d('msg-space')
      );
    }

    return d('chat-container', (data.timeTip ? t('time-tip', data.timeTip) : '') + body);
  }
});
