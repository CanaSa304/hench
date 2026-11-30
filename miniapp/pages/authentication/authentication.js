const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');
const userStore = require('../../utils/user.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 0 0 calc(50px + env(safe-area-inset-bottom) + 15px);
}
.head { padding: 22px 16px 6px; }
.title { font-size: 22px; font-weight: 500; color: #000000; letter-spacing: -0.5px; }
.subtitle { font-size: 13px; color: #000000; margin-top: 4px; }
.card {
  background: var(--md-surface);
  margin: 12px 16px 10px;
  border: none;
  border-radius: var(--md-radius);
  box-shadow: var(--md-elev-1);
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 15px 14px;
  border-bottom: 1px solid var(--md-divider);
}
.row:last-child { border-bottom: none; }
.label { font-size: 15px; font-weight: 500; color: #000000; }
.value { font-size: 14px; color: #000000; }
.admin-bar { margin: 12px 16px 10px; }
.btn-admin {
  width: 100%;
  background: var(--md-primary);
  color: #000000;
  font-size: 15px;
  font-weight: 500;
  border: none;
  border-radius: var(--md-radius);
  line-height: 2.8;
  text-align: center;
  box-shadow: var(--md-elev-1);
}
.tip { font-size: 12px; color: #000000; margin-top: 9px; line-height: 1.5; padding: 0 16px; }
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    isAdmin: false,
    role: ''
  },

  onShow() { this.loadIdentity(); },

  loadIdentity() {
    userStore.ensureUuid().then((uuid) => {
      uuid = (uuid || '').trim();
      if (!uuid) { this.setData({ isAdmin: false, role: '' }, () => this.render()); return; }
      this.loadIdentityByUuid(uuid);
    }).catch(() => { this.setData({ isAdmin: false, role: '' }, () => this.render()); });
  },

  loadIdentityByUuid(uuid) {
    api.checkAdmin(uuid).then((res) => {
      const isAdmin = !!(res && res.isAdmin);
      this.setData({ isAdmin });
      if (!isAdmin) {
        api.checkMember(uuid).then((m) => {
          this.setData({ role: (m && m.role) || '' }, () => this.render());
        }).catch(() => { this.setData({ role: '' }, () => this.render()); });
      } else {
        this.setData({ role: '' }, () => this.render());
      }
    }).catch(() => { this.setData({ isAdmin: false, role: '' }, () => this.render()); });
  },

  goAddMember() { wx.navigateTo({ url: '/pages/addMember/addMember' }); },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t } = rich;
    const head = d('head', d('title', '身份认证') + t('subtitle', '查看你的身份组与认证状态'));

    let body;
    if (this.data.isAdmin) {
      body = d('admin-bar',
        d('btn-admin', '添加成员') +
        t('tip', '你拥有管理员权限，可为其他用户分配身份组。')
      );
    } else {
      body = d('card',
        d('row', d('label', '我的身份组') + t('value', this.data.role || '未分配'))
      ) + t('tip', '你尚未被分配到任何身份组，请联系管理员进行分配。');
    }

    return d('page', head + body);
  }
});
