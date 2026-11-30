const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');
const wechat = require('../../utils/wechat.js');
const userStore = require('../../utils/user.js');
const TOKEN_KEY = 'token';
const LOGO_SRC = '/assets/hengrui-logo.png';

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  background: var(--md-bg);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  box-sizing: border-box;
  padding: 0 20px calc(30px + env(safe-area-inset-bottom));
}
.status-bar { height: 44px; }
.header { margin-top: 20px; margin-bottom: 40px; }
.logo {
  width: 76px;
  height: 56px;
  display: flex;
  align-items: center;
  margin-bottom: 20px;
}
.title { font-size: 28px; font-weight: 500; line-height: 1.15; letter-spacing: -0.5px; color: #000000; }
.subtitle { margin-top: 8px; font-size: 13px; color: #000000; }
.form { width: 100%; display: flex; flex-direction: column; align-items: stretch; }
.wechat-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 48px;
  border-radius: var(--md-radius);
  background: #07c160;
  color: #000000;
  font-size: 16px;
  font-weight: 500;
  letter-spacing: 1px;
  border: none;
  box-shadow: var(--md-elev-1);
}
.wechat-icon {
  width: 22px;
  height: 22px;
  line-height: 22px;
  text-align: center;
  border-radius: var(--md-radius-sm);
  background: #fff;
  color: #07c160;
  font-size: 12px;
  font-weight: 700;
  margin-right: 8px;
}
.wechat-text { line-height: 48px; }
.tip { margin-top: 14px; text-align: left; font-size: 13px; color: #000000; }
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    wechatLoading: false,
    error: '',
    // 首次登录全屏授权弹窗
    showAuthPopup: false,
    authAvatarUrl: '',        // 本地临时路径（仅用于预览）
    authUploadedAvatar: '',   // 上传后后端返回的文件名
    authNickname: '',
    authUploading: false,
    authSubmitting: false
  },

  onLoad() { this.runAutoLogin(); this.render(); },

  runAutoLogin() {
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    if (token) {
      api.getMe(token)
        .then((res) => this.enterHome(res))
        .catch(() => {
          wx.removeStorageSync(TOKEN_KEY);
          userStore.clearUser();
          this.runSilentWechat();
        });
      return;
    }
    this.runSilentWechat();
  },

  runSilentWechat() {
    const deviceId = wechat.getStableDeviceId();
    wx.login({
      success: (res) => {
        if (!res.code) return;
        api.silentLogin({ code: res.code, deviceId })
          .then((loginRes) => this.finishLogin(loginRes, true, true))
          .catch(() => {});
      },
      fail: () => {}
    });
  },

  enterHome(res) {
    // 必须走合并写入：这里是「有 token 时自动登录」的路径，旧实现用不含 uuid 的
    // 新对象直接覆盖 storage，会把上一次登录缓存下来的 uuid 抹掉，导致「我的」
    // 页反复显示「未获取到 UUID」。
    userStore.saveUser({
      username: res.username,
      uuid: res.uuid || '',
      nickname: res.nickname || res.username,
      avatar: res.avatar || '',
      wechatBound: !!res.wechatBound
    });
    wx.reLaunch({ url: '/pages/recommend/recommend' });
  },

  onWechatLogin() {
    if (this.data.wechatLoading) return;
    this.setData({ wechatLoading: true, error: '' });
    this.render();
    const deviceId = wechat.getStableDeviceId();
    // 不再调用 wx.getUserProfile：新版基础库只返回「微信用户」+ 灰色头像占位，
    // 昵称头像改为登录后由全屏弹窗里的 chooseAvatar / type=nickname 手动授权。
    wx.login({
      success: (res) => {
        if (!res.code) {
          this.setData({ wechatLoading: false, error: '微信登录失败：未获取到登录凭证' });
          this.render();
          return;
        }
        api.wechatLogin({ code: res.code, deviceId })
          .then((loginRes) => this.finishLogin(loginRes, true))
          .catch((err) => {
            this.setData({ wechatLoading: false, error: (err && err.message) || '微信登录失败' });
            this.render();
          });
      },
      fail: () => {
        this.setData({ wechatLoading: false, error: '微信登录失败，请稍后重试' });
        this.render();
      }
    });
  },

  finishLogin(res, isWechat, silent) {
    const token = res.token;
    wx.setStorageSync(TOKEN_KEY, token);
    // 合并写入，避免后端某个登录接口未返回 uuid 时把本地已有 uuid 清空
    userStore.saveUser({
      username: res.username,
      uuid: res.uuid || '',
      nickname: res.nickname || res.username,
      avatar: res.avatar || '',
      wechatBound: !!isWechat
    });
    api.updateProfile({ username: res.username, nickname: res.nickname || res.username }).catch(() => {});
    this.setData({ wechatLoading: false });

    // 首次登录（后端按 login_count == 1 判定）：先不跳首页，
    // 弹出覆盖全屏的白色弹窗，引导用户手动授权微信昵称 / 头像。
    if (isWechat && !silent && res.firstLogin) {
      this.openAuthPopup(res);
      return;
    }

    if (silent) { wx.reLaunch({ url: '/pages/recommend/recommend' }); return; }
    wx.showToast({ title: '微信登录成功', icon: 'success', duration: 600 });
    setTimeout(() => { wx.reLaunch({ url: '/pages/recommend/recommend' }); }, 600);
  },

  // ----------------------------- 首次登录 · 全屏授权弹窗 -----------------------------

  openAuthPopup(res) {
    this.setData({
      showAuthPopup: true,
      authAvatarUrl: '',
      authUploadedAvatar: '',
      authNickname: (res && res.nickname) || '',
      authUploading: false,
      authSubmitting: false
    });
  },

  closeAuthPopup() {
    this.setData({ showAuthPopup: false });
  },

  onAuthChooseAvatar(e) {
    const avatarUrl = e.detail && e.detail.avatarUrl;
    if (!avatarUrl) return;
    // chooseAvatar 返回的是临时文件路径，必须上传到自己的存储后才能长期使用
    this.setData({ authAvatarUrl: avatarUrl, authUploadedAvatar: '', authUploading: true });
    wx.showLoading({ title: '上传中', mask: true });
    api.uploadAvatar(avatarUrl)
      .then((data) => {
        const avatar = (data && data.avatar) || (data && data.url) || '';
        this.setData({ authUploadedAvatar: avatar });
        wx.hideLoading();
      })
      .catch((err) => {
        this.setData({ authAvatarUrl: '' });
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '头像上传失败', icon: 'none' });
      })
      .then(() => this.setData({ authUploading: false }));
  },

  onAuthNicknameInput(e) {
    this.setData({ authNickname: (e.detail.value || '').trim() });
  },

  onAuthSubmit() {
    if (this.data.authSubmitting) return;
    if (this.data.authUploading) {
      wx.showToast({ title: '头像上传中，请稍候', icon: 'none' });
      return;
    }
    const nickname = (this.data.authNickname || '').trim();
    const avatar = this.data.authUploadedAvatar || '';
    if (!nickname && !avatar) {
      wx.showToast({ title: '请先选择头像或填写昵称', icon: 'none' });
      return;
    }

    const user = userStore.getUser();
    const payload = {};
    if (nickname) payload.nickname = nickname;
    if (avatar) payload.avatar = avatar;

    this.setData({ authSubmitting: true });
    wx.showLoading({ title: '保存中', mask: true });
    // 主存储：共享用户库（登录接口返回的昵称/头像以这里为准）
    api.updateUserProfile(payload)
      .then(() => {
        // 资料服务同步一份（「我的」页 / 他人主页读取的是这份）
        const profilePayload = { username: user.username };
        if (nickname) profilePayload.nickname = nickname;
        if (avatar) profilePayload.avatar = avatar;
        return api.updateProfile(profilePayload).catch(() => {});
      })
      .then(() => {
        const patch = {};
        if (nickname) patch.nickname = nickname;
        if (avatar) patch.avatar = avatar;
        userStore.saveUser(patch);
        wx.hideLoading();
        this.closeAuthPopup();
        wx.reLaunch({ url: '/pages/recommend/recommend' });
      })
      .catch((err) => {
        this.setData({ authSubmitting: false });
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '保存失败', icon: 'none' });
      });
  },

  onAuthSkip() {
    if (this.data.authUploading) {
      wx.showToast({ title: '头像上传中，请稍候', icon: 'none' });
      return;
    }
    this.closeAuthPopup();
    wx.reLaunch({ url: '/pages/recommend/recommend' });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e, img } = rich;
    const header = d('header',
      d('logo', img(LOGO_SRC, 'width:76px;height:56px;display:block;')) + d('title', '欢迎使用 Hench') + d('subtitle', '请使用微信登录')
    );
    const label = this.data.wechatLoading ? '登录中...' : '微信登录';
    const btnInner = t('wechat-icon', '微') + t('wechat-text', label);
    // 微信登录按钮必须可点击：用 <a href="action:onWechatLogin"> 让 mp-html 经
    // linktap -> onHtmlTap -> 调用本页 onWechatLogin 方法（与全局 action: 约定一致）。
    // 登录中去掉 <a> 包裹，避免重复触发。
    const btn = this.data.wechatLoading
      ? d('wechat-btn', btnInner)
      : e('a', '', d('wechat-btn', btnInner), 'text-decoration:none;display:block;width:100%;', { href: 'action:onWechatLogin' });
    const form = d('form',
      btn +
      (this.data.error ? t('tip', this.data.error) : '')
    );
    return d('page', d('status-bar') + header + form);
  }
});
