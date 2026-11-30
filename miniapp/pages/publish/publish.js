const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api');

// 频道列表：id 与首页快捷入口、后端 channel 字段保持一致
const CHANNELS = [
  { id: 'discount',    title: '折扣专区' },
  { id: 'buy-hench',   title: '技术服务' },
  { id: 'buy-xbox',    title: '企业支持' },
  { id: 'buy-hengchi', title: '个人定制' }
];

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 12px 16px calc(env(safe-area-inset-bottom) + 20px);
}
.tip {
  margin: 4px 0 14px;
  font-size: 12px;
  color: #000000;
  line-height: 1.6;
}
.card {
  position: relative;
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  padding: 16px 16px 60px;
  box-shadow: var(--md-elev-1);
}
.input {
  width: 100%;
  min-height: 180px;
  box-sizing: border-box;
  font-size: 15px;
  line-height: 1.6;
  color: #000000;
  white-space: pre-wrap;
}
.input-ph { color: #000000; }
.channel-tag {
  margin-top: 10px;
  display: inline-flex;
  align-items: center;
  padding: 5px 11px;
  background: rgba(248, 245, 236, 0.10);
  border: 1px solid var(--md-primary);
  border-radius: var(--md-radius-pill);
}
.channel-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--md-primary);
  margin-right: 6px;
}
.channel-text { font-size: 12px; color: #000000; font-weight: 500; }
.actions {
  position: absolute;
  right: 14px;
  bottom: 14px;
  display: flex;
  gap: 9px;
}
.btn {
  height: 36px;
  line-height: 36px;
  padding: 0 22px;
  border-radius: var(--md-radius);
  border: 1px solid var(--md-primary);
  font-size: 15px;
  font-weight: 500;
  text-align: center;
}
.btn-select { background: transparent; color: #000000; }
.btn-publish { background: var(--md-primary); color: #000000; border-color: var(--md-primary); box-shadow: var(--md-elev-1); }
.mask {
  position: fixed;
  left: 0; top: 0; right: 0; bottom: 0;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: flex-end;
  z-index: 50;
}
.sheet {
  width: 100%;
  background: var(--md-surface);
  border-radius: var(--md-radius-lg) var(--md-radius-lg) 0 0;
  padding: 8px 16px calc(env(safe-area-inset-bottom) + 12px);
  box-sizing: border-box;
}
.sheet-title {
  text-align: left;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 2px;
  text-transform: uppercase;
  color: #000000;
  padding: 12px 0 6px;
}
.sheet-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 0;
  border-top: 1px solid var(--md-divider);
}
.sheet-item-title { font-size: 16px; font-weight: 500; color: #000000; }
.sheet-check { font-size: 18px; color: #000000; font-weight: 700; }
.sheet-cancel {
  margin-top: 8px;
  text-align: center;
  padding: 15px 0;
  font-size: 16px;
  font-weight: 500;
  color: #000000;
  background: var(--md-primary);
  border-radius: var(--md-radius);
}
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    content: '',
    channels: CHANNELS,
    channel: '',
    channelTitle: '',
    showChannels: false
  },

  onInput(e) { this.setData({ content: e.detail.value }, () => this.render()); },
  onShowChannels() { this.setData({ showChannels: true }, () => this.render()); },
  onHideChannels() { this.setData({ showChannels: false }, () => this.render()); },
  noop() {},
  onSelectChannel(e) {
    const id = e.currentTarget.dataset.id;
    const title = e.currentTarget.dataset.title;
    this.setData({ channel: id, channelTitle: title, showChannels: false }, () => this.render());
  },

  onPublish() {
    const content = (this.data.content || '').trim();
    if (!content) { wx.showToast({ title: '请输入要发布的内容', icon: 'none' }); return; }
    if (!this.data.channel) { wx.showToast({ title: '请先选择发布频道', icon: 'none' }); return; }
    let author = '';
    try { const user = wx.getStorageSync('user'); author = (user && (user.username || user.nickname)) || ''; } catch (e) {}
    wx.showLoading({ title: '发布中…', mask: true });
    api.publishPost({ channel: this.data.channel, content, author })
      .then(() => { wx.hideLoading(); wx.showToast({ title: '发布成功', icon: 'success' }); this.setData({ content: '', channel: '', channelTitle: '' }, () => this.render()); })
      .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '发布失败', icon: 'none' }); });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t } = rich;
    const data = this.data;

    const inputInner = data.content
      ? t('input', data.content)
      : t('input input-ph', '说点什么吧……（选填发布频道）');

    const tag = data.channelTitle
      ? d('channel-tag', d('channel-dot') + t('channel-text', data.channelTitle))
      : '';

    const card = d('card',
      inputInner + tag +
      d('actions',
        d('btn btn-select', '选择频道') + d('btn btn-publish', '发布')
      )
    );

    let overlay = '';
    if (data.showChannels) {
      overlay = d('mask',
        d('sheet',
          d('sheet-title', '选择发布频道') +
          data.channels.map(c =>
            d('sheet-item',
              t('sheet-item-title', c.title) +
              (c.id === data.channel ? d('sheet-check', '✓') : '')
            )
          ).join('') +
          d('sheet-cancel', '取消')
        )
      );
    }

    return d('page', t('tip', '发布内容将展示在所选频道中，请遵守社区规范。') + card + overlay);
  }
});
