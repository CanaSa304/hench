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
.account-head {
  display: flex;
  align-items: center;
  padding: 20px 16px;
  background: var(--md-surface);
  box-shadow: var(--md-elev-2);
}
.account-info { margin-left: 12px; display: flex; flex-direction: column; }
.account-name { font-size: 18px; font-weight: 500; color: #000000; letter-spacing: -0.5px; }
.account-sub { font-size: 13px; color: #000000; margin-top: 4px; }
.card {
  background: var(--md-surface);
  margin: 12px 16px;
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
.label { font-size: 15px; font-weight: 500; color: #000000; }
.row-right { display: flex; align-items: center; }
.value { font-size: 14px; color: #000000; margin-right: 6px; }
.arrow { font-size: 18px; color: #000000; }
.avatar {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  border: none;
  background: var(--md-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
}
.avatar-lg { width: 55px; height: 55px; }
.avatar-img { width: 100%; height: 100%; }
.avatar-emoji { font-size: 26px; color: #000000; }
.section-title {
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 1px;
  text-transform: uppercase;
  color: #000000;
  padding: 20px 16px 8px;
}
.name-value {
  text-align: right;
  font-size: 14px;
  color: #000000;
}
.field {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  background: var(--md-surface-2);
  border: none;
  border-radius: var(--md-radius);
  font-size: 14px;
  color: #000000;
  margin-top: 8px;
}
.field-ph { color: #000000; }
.btn-save {
  margin-top: 12px;
  width: 100%;
  background: var(--md-primary);
  color: #000000;
  font-size: 15px;
  font-weight: 500;
  border: none;
  border-radius: var(--md-radius);
  text-align: center;
  box-shadow: var(--md-elev-1);
}
.logout-wrap { padding: 12px 16px; }
.btn-logout {
  width: 100%;
  background: transparent;
  color: #000000;
  font-size: 15px;
  font-weight: 500;
  border: 1px solid var(--md-primary);
  border-radius: var(--md-radius);
  text-align: center;
  padding: 10px 0;
}
.tip {
  display: block;
  font-size: 12px;
  color: #000000;
  padding: 8px 16px 0;
  line-height: 1.5;
}
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    username: '',
    loginName: '',
    avatarUrl: '',
    wechatBound: false,
    newUsername: '',
    savingName: false,
    authStatusText: ''
  },

  onShow() {
    const user = userStore.getUser();
    if (user && user.username) {
      this.setData({ loginName: user.username, wechatBound: !!user.wechatBound });
    }
    this.loadProfile();
    this.loadAuthStatus();
  },

  loadAuthStatus() {
    // 本地缓存可能因旧版本覆盖丢过 uuid，这里先向服务端补齐再判定认证状态
    userStore.ensureUuid()
      .then((uuid) => {
        if (!uuid) { this.setData({ authStatusText: '未认证' }, () => this.render()); return; }
        this.loadAuthStatusByUuid(uuid);
      })
      .catch(() => { this.setData({ authStatusText: '未认证' }, () => this.render()); });
  },

  loadAuthStatusByUuid(uuid) {
    api.checkAdmin(uuid).then((res) => {
      if (res && res.isAdmin) { this.setData({ authStatusText: '已认证' }, () => this.render()); return { stop: true }; }
      return api.checkMember(uuid).then((m) => {
        if (m && m.role) { this.setData({ authStatusText: '已认证' }, () => this.render()); return { stop: true }; }
        return { stop: false };
      });
    }).then((state) => {
      if (state && state.stop) return;
      return api.getVerification().then((res) => {
        let text = '未认证';
        if (res && res.exists) {
          if (res.status === 'approved') text = '已认证';
          else if (res.status === 'pending') text = '审核中';
          else if (res.status === 'rejected') text = '未通过';
        }
        this.setData({ authStatusText: text }, () => this.render());
      });
    }).catch(() => { this.setData({ authStatusText: '未认证' }, () => this.render()); });
  },

  goAuth() { wx.navigateTo({ url: '/pages/authentication/authentication' }); },

  // 头像字段存的是服务端文件名（UUID.ext），必须拼成 /avatar/<filename> 才能访问
  avatarUrlOf(filename) {
    return filename ? api.getProfileBaseUrl() + '/avatar/' + filename : '';
  },

  loadProfile() {
    const user = userStore.getUser();
    // 先用登录缓存兜底渲染，避免接口慢 / 失败时头像一直空着
    if (user.avatar) {
      this.setData({ avatarUrl: this.avatarUrlOf(user.avatar) }, () => this.render());
    }
    api.getProfile(user.username).then((profile) => {
      const localAvatar = profile.avatar || user.avatar || '';
      const displayName = profile.nickname || user.nickname || user.username || this.data.username;
      this.setData({ username: displayName, avatarUrl: this.avatarUrlOf(localAvatar) }, () => this.render());
    }).catch(() => {});
  },

  goProfile() { wx.navigateTo({ url: '/pages/profile/profile' }); },
  onNewUsername(e) { this.setData({ newUsername: e.detail }, () => this.render()); },

  onSetUsername() {
    const user = wx.getStorageSync('user') || {};
    wx.showModal({
      title: '修改账号名',
      editable: true,
      placeholderText: '3-20 位字母/数字/下划线',
      content: this.data.newUsername || user.username || '',
      success: (res) => {
        if (!res.confirm) return;
        const name = (res.content || '').trim();
        if (!name) { wx.showToast({ title: '账号名不能为空', icon: 'none' }); return; }
        wx.showLoading({ title: '保存中' });
        api.setUsername({ username: name })
          .then(() => {
            userStore.saveUser({ username: name });
            this.setData({ loginName: name, newUsername: '' }, () => this.render());
            wx.hideLoading();
            wx.showToast({ title: '已保存', icon: 'success' });
          })
          .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '保存失败', icon: 'none' }); });
      }
    });
  },

  onLogout() {
    wx.showModal({
      title: '退出登录',
      content: '确定要退出当前账号吗？',
      success: (res) => {
        if (!res.confirm) return;
        const app = getApp();
        if (app && app.logout) app.logout();
        else { wx.removeStorageSync('token'); wx.removeStorageSync('user'); wx.reLaunch({ url: '/pages/login/login' }); }
      }
    });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const avatar = d('avatar avatar-lg', this.data.avatarUrl
      ? rich.img(this.data.avatarUrl, 'width:100%;height:100%;display:block;object-fit:cover;')
      : d('avatar-emoji', '👾'));

    const head = e('a', 'account-head',
      avatar +
      d('account-info',
        t('account-name', this.data.username) +
        t('account-sub', '查看与编辑个人资料 ›')
      ),
      '', { href: 'action:goProfile' }
    );

    const bindCard = d('card',
      d('row', d('label', '微信绑定') + d('row-right', t('value', this.data.wechatBound ? '已绑定' : '未绑定'))) +
      e('a', 'row', d('label', '身份认证') + d('row-right', t('value', this.data.authStatusText) + d('arrow', '›')),
        '', { href: 'action:goAuth' })
    );

    const newNameField = this.data.newUsername
      ? t('field', this.data.newUsername)
      : t('field field-ph', '3-20 位字母/数字/下划线');

    const securityCard = d('card',
      d('row', d('label', '登录账号') + d('row-right', t('value', this.data.loginName))) +
      d('row', d('label', '新账号名') + d('row-right', newNameField))
    );

    const saveBtn = e('a', 'btn-save', '保存账号名', '', { href: 'action:onSetUsername' });
    const logout = d('logout-wrap', e('a', 'btn-logout', '退出登录', '', { href: 'action:onLogout' }));

    return d('page', head + d('section-title', '账号安全') + bindCard + securityCard + saveBtn + logout);
  }
});
