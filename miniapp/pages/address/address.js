const { createRenderer } = require('../../utils/rich.js');
const address = require('../../utils/address.js');
const api = require('../../utils/api');
const brushFont = require('../../utils/font.js');

const PAGE_WXSS = `
.page { min-height:100vh; box-sizing:border-box; background:var(--md-bg); padding:12px 16px calc(env(safe-area-inset-bottom) + 16px); }
.head { font-size:12px; font-weight:500; letter-spacing:1px; text-transform:uppercase; color:#000000; margin:8px 4px 12px; }
.card { background:var(--md-surface); border:1rpx solid #E5E5E5; border-radius:var(--md-radius-lg); padding:14px; margin-bottom:12px; box-shadow:none; }
.card-default { box-shadow:0 0 0 1px var(--md-primary), var(--md-elev-1); }
.card-hit { display:block; }
.badge { display:inline-block; font-size:11px; font-weight:500; color:#000000; background:var(--md-primary); padding:2px 8px; border-radius:999rpx; margin-left:8px; vertical-align:middle; }
.name { font-size:96px; font-weight:400; color:#000000; font-family:HenchBrush,STXingkai,华文行楷,STKaiti,KaiTi,cursive; letter-spacing:-0.1em; line-height:1.25; }
.name-text { display:inline; font-family:HenchBrush,STXingkai,华文行楷,STKaiti,KaiTi,cursive; }
.phone { font-size:14px; color:#000000; margin-left:0; }
.detail { font-size:13px; color:#000000; margin-top:6px; line-height:1.5; }
.actions { display:flex; gap:8px; margin-top:12px; border-top:1px solid var(--md-divider); padding-top:10px; }
.act { font-size:13px; font-weight:500; padding:6px 14px; border-radius:var(--md-radius); border:1px solid var(--md-divider); color:#000000; }
.act-primary { border-color:var(--md-primary); color:#000000; }
.act-danger { border-color:var(--md-error); color:var(--md-error); }
.empty { display:flex; flex-direction:column; align-items:center; padding:80px 0; }
.empty-emoji { font-size:48px; margin-bottom:12px; }
.empty-text { font-size:14px; color:#000000; margin-bottom:16px; }
.empty-btn { background:var(--md-primary); color:#000000; font-size:14px; font-weight:500; padding:8px 20px; border-radius:var(--md-radius); }
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: { html: '', addresses: [], mode: '', loading: false, fontReady: false },

  onLoad(options) {
    this.setData({ mode: (options && options.mode) === 'select' ? 'select' : '' });
  },

  onShow() {
    this.load();
    // 草书字体是异步加载的：就绪后重渲染一次，让姓名切换为连笔字形
    const self = this;
    brushFont.load().then(function (ok) {
      if (ok && !self.data.fontReady) {
        self.setData({ fontReady: true }, function () { self.render(); });
      }
    });
  },

  load() {
    // 先用本地兜底数据渲染，再尝试从后端拉取真实地址
    this.setData({ addresses: address.getList() }, () => this.render());
    const self = this;
    api.getAddresses()
      .then((res) => {
        const list = (res || []).map((a) => ({
          id: a.id, name: a.name, phone: a.phone,
          province: a.province || '', city: a.city || '', district: a.district || '',
          region: [a.province, a.city, a.district].filter(Boolean).join(' '),
          detail: a.detail, isDefault: !!(a.isDefault || a.is_default)
        }));
        // 以服务端为准回写本地缓存：清掉改名前的旧数据，
        // 同时保留离线创建、尚未同步到后端的本地地址，避免被覆盖丢失
        address.syncFromBackend(list);
        self.setData({ addresses: address.getList() }, () => self.render());
      })
      .catch(() => {});
  },

  onAdd() {
    const url = '/pages/address-edit/address-edit' + (this.data.mode ? '?mode=select' : '');
    wx.navigateTo({ url: url });
  },

  onEdit(params) {
    const id = params && params.id;
    if (!id) return;
    const addr = this.data.addresses.find(function (a) { return String(a.id) === String(id); });
    const ed = addr ? Object.assign({}, addr) : null;
    if (ed) {
      const parts = (ed.region || '').split(/\s+/);
      ed.province = parts[0] || ''; ed.city = parts[1] || ''; ed.district = parts[2] || '';
    }
    try { getApp().globalData.editingAddress = ed; } catch (e) {}
    const url = '/pages/address-edit/address-edit?id=' + encodeURIComponent(id) + (this.data.mode ? '&mode=select' : '');
    wx.navigateTo({ url: url });
  },

  onSetDefault(params) {
    const id = params && params.id;
    if (!id) return;
    const self = this;
    api.setDefaultAddress(id)
      .then(() => self.load())
      .catch(() => { address.setDefault(id); self.load(); });
  },

  onRemove(params) {
    const id = params && params.id;
    if (!id) return;
    const self = this;
    wx.showModal({
      title: '删除地址',
      content: '确定删除该收货地址吗？',
      success: (res) => {
        if (!res.confirm) return;
        api.deleteAddress(id)
          .then(() => self.load())
          .catch(() => { address.remove(id); self.load(); });
      }
    });
  },

  onSelect(params) {
    const id = params && params.id;
    if (!id) return;
    const addr = this.data.addresses.find(function (a) { return String(a.id) === String(id); });
    if (!addr) return;
    try {
      const ch = this.getOpenerEventChannel && this.getOpenerEventChannel();
      if (ch && ch.emit) ch.emit('selectedAddress', addr);
    } catch (e) {}
    wx.navigateBack();
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const data = this.data;
    const selectMode = data.mode === 'select';

    if (data.addresses.length === 0) {
      return d('page',
        d('empty',
          t('empty-emoji', '📍') +
          t('empty-text', selectMode ? '还没有地址，先新建一个' : '还没有收货地址') +
          e('a', 'empty-btn', '新建地址', '', { href: 'action:onAdd' })
        )
      );
    }

    // 手机号 / 默认标记 / 详细地址文案不再展示，但保留原节点并设为不可见，
    // 使卡片高度与换行占位完全维持原样。
    const GHOST = 'visibility:hidden;';
    // 字体加载前后字距不同，使缓存下来的 HTML 变化，触发 mp-html 重渲染；
    // 用 em 单位，任意字数的姓名都能按字号等比收紧，不会因字数不同而失衡
    const NAME_STYLE = brushFont.isLoaded() ? 'letter-spacing:-0.1em;' : 'letter-spacing:0;';
    const cards = data.addresses.map(function (a) {
      const head = d('name', t('name-text', a.name), NAME_STYLE) + t('phone', a.phone, GHOST) + (a.isDefault ? d('badge', '默认', GHOST) : '');
      const detail = d('detail', (a.region || '') + (a.region && a.detail ? ' ' : '') + (a.detail || ''), GHOST);
      // 整张卡片可点击：默认进入编辑页
      const body = e('a', 'card-hit', head + detail, '', {
        href: 'action:onEdit?id=' + encodeURIComponent(a.id)
      });
      let actions = '';
      if (!a.isDefault) {
        actions += e('a', 'act', '设为默认', '', { href: 'action:onSetDefault?id=' + encodeURIComponent(a.id) });
      }
      if (selectMode) {
        actions += e('a', 'act act-primary', '选择并使用', '', { href: 'action:onSelect?id=' + encodeURIComponent(a.id) });
      }
      return d('card' + (a.isDefault ? ' card-default' : ''), body + (actions ? d('actions', actions) : ''));
    }).join('');

    return d('page', d('head', selectMode ? '选择收货地址' : '我的收货地址') + cards);
  }
});
