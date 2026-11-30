const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page { min-height: 100vh; box-sizing: border-box; background: var(--md-bg); padding: 12px 16px calc(env(safe-area-inset-bottom) + 16px); }
.card { background: var(--md-surface); border: none; border-radius: var(--md-radius-lg); padding: 16px; box-shadow: var(--md-elev-1); }
.lh { font-size: 15px; font-weight: 500; color: #000000; margin-bottom: 14px; }
.timeline { position: relative; padding-left: 18px; }
.timeline:before { content: ''; position: absolute; left: 5px; top: 4px; bottom: 4px; width: 2px; background: var(--md-divider); }
.node { position: relative; padding: 0 0 16px; }
.node:last-child { padding-bottom: 0; }
.dot { position: absolute; left: -18px; top: 4px; width: 12px; height: 12px; border-radius: 50%; background: var(--md-surface-2); border: 2px solid var(--md-divider); box-sizing: border-box; }
.dot-on { background: var(--md-primary); border-color: var(--md-primary); }
.node-text { font-size: 14px; color: #000000; }
.node-on .node-text { color: #000000; font-weight: 500; }
.node-time { font-size: 11px; color: #000000; margin-top: 3px; }
.empty { text-align: center; color: #000000; font-size: 13px; padding: 40px 0; }
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: { html: '', orderId: '', status: '', tracks: [] },

  onLoad(options) {
    this.setData({
      orderId: (options && options.id) || '',
      status: (options && options.status) || ''
    }, () => this.load());
  },

  // 回到页面立即刷新轨迹（首次进入由 onLoad 拉起），之后由自动刷新引擎定时重放 load()
  onShow() {
    if (this.__entered) this.load();
    this.__entered = true;
  },

  load() {
    const id = this.data.orderId;
    if (!id) { this.render(); return; }
    api.getLogistics(id)
      .then((data) => {
        if (data && data.tracks && data.tracks.length) {
          this.setData({ tracks: data.tracks }, () => this.render());
        } else {
          this.setData({ tracks: this.mockTracks(this.data.status) }, () => this.render());
        }
      })
      .catch(() => {
        this.setData({ tracks: this.mockTracks(this.data.status) }, () => this.render());
      });
  },

  // 按订单状态生成本地模拟轨迹（后端未实现时兜底）
  mockTracks(status) {
    const base = [
      { text: '订单已提交', on: true },
      { text: '商家已接单', on: status !== 'pending' },
      { text: '商品已发货', on: (status === 'shipped' || status === 'completed') },
      { text: '运输中', on: (status === 'shipped' || status === 'completed') },
      { text: '已签收', on: status === 'completed' }
    ];
    const now = Date.now();
    const len = base.length;
    return base.map(function (b, i) {
      return Object.assign({}, b, {
        time: b.on ? this.fmt(now - (len - 1 - i) * 86400000) : ''
      });
    }, this);
  },

  fmt(ts) {
    const d = new Date(ts);
    const p = function (n) { return ('' + n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t } = rich;
    if (!this.data.tracks.length) {
      return d('page', d('empty', '暂无物流信息'));
    }
    const tl = d('timeline',
      this.data.tracks.map(function (tr) {
        return d('node' + (tr.on ? ' node-on' : ''),
          d('dot' + (tr.on ? ' dot-on' : '')) +
          t('node-text', tr.text) +
          (tr.time ? t('node-time', tr.time) : '')
        );
      }).join('')
    );
    return d('page', d('card', t('lh', '物流追踪') + tl));
  }
});
