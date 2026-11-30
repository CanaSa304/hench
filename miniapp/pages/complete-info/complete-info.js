const api = require('../../utils/api.js');
const userStore = require('../../utils/user.js');

// 原生「完善资料」页：用微信官方推荐的原生组件获取头像与昵称。
// - 头像：button open-type="chooseAvatar"（e.detail.avatarUrl 为临时路径，需上传）
// - 昵称：input type="nickname"（真机会提供「微信昵称」快捷填充）
// 注意：mp-html 无法承载 open-type 按钮，故单独用原生页面实现。
Page({
  data: {
    avatarUrl: '',       // 本地临时路径（用于预览）
    uploadedAvatar: '',  // 上传后后端返回的文件名
    nickname: '',
    submitting: false,
    canSkip: true
  },

  onChooseAvatar(e) {
    const avatarUrl = e.detail && e.detail.avatarUrl;
    if (!avatarUrl) return;
    this.setData({ avatarUrl });
    wx.showLoading({ title: '上传中' });
    api.uploadAvatar(avatarUrl)
      .then((data) => {
        const avatar = (data && data.avatar) || (data && data.url) || '';
        this.setData({ uploadedAvatar: avatar });
        wx.hideLoading();
      })
      .catch((err) => {
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '头像上传失败', icon: 'none' });
      });
  },

  onNicknameInput(e) {
    this.setData({ nickname: (e.detail.value || '').trim() });
  },

  onSubmit() {
    if (this.data.submitting) return;
    const nickname = this.data.nickname;
    const avatar = this.data.uploadedAvatar;
    if (!nickname && !avatar) {
      wx.showToast({ title: '请至少设置头像或昵称', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    const user = userStore.getUser();
    const payload = { username: user.username };
    if (nickname) payload.nickname = nickname;
    if (avatar) payload.avatar = avatar;
    wx.showLoading({ title: '保存中' });
    api.updateProfile(payload)
      .then(() => {
        const patch = {};
        if (nickname) patch.nickname = nickname;
        if (avatar) patch.avatar = avatar;
        userStore.saveUser(patch);
        wx.hideLoading();
        wx.reLaunch({ url: '/pages/recommend/recommend' });
      })
      .catch((err) => {
        this.setData({ submitting: false });
        wx.hideLoading();
        wx.showToast({ title: (err && err.message) || '保存失败', icon: 'none' });
      });
  },

  onSkip() {
    wx.reLaunch({ url: '/pages/recommend/recommend' });
  }
});
