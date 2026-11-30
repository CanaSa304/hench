const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');
const userStore = require('../../utils/user.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 12px 16px calc(env(safe-area-inset-bottom) + 20px);
}
.card {
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius);
  overflow: hidden;
  box-shadow: var(--md-elev-1);
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 15px 14px;
  border-bottom: 1px solid var(--md-divider);
}
.label {
  font-size: 15px;
  font-weight: 500;
  color: #000000;
}
.row-right { display: flex; align-items: center; }
.arrow { font-size: 20px; color: #000000; margin-left: 8px; }
.name-value {
  text-align: right;
  font-size: 15px;
  color: #000000;
}
.name-placeholder { color: #000000; }
.avatar {
  border-radius: 50%;
  background: var(--md-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
}
.avatar-emoji { font-size: 50px; color: #000000; }
.avatar-lg { width: 60px; height: 60px; border: none; }
.avatar-img { width: 100%; height: 100%; }
.save-btn {
  margin: 20px 0 10px;
  background: var(--md-primary);
  color: #000000;
  font-size: 16px;
  font-weight: 500;
  border: none;
  border-radius: var(--md-radius);
  line-height: 2.8;
  text-align: center;
  box-shadow: var(--md-elev-1);
}
.tip {
  display: block;
  text-align: left;
  font-size: 12px;
  color: #000000;
  padding: 0;
  line-height: 1.5;
}
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    username: '',
    avatar: '',
    avatarUrl: '',
    savedAvatar: '',
    saving: false
  },

  onLoad() { this.loadProfile(); },

  loadProfile() {
    // 先用登录缓存兜底渲染，避免接口慢 / 失败时头像一直空着
    const cached = userStore.getUser().avatar || '';
    if (cached) {
      this.setData({ avatar: cached, avatarUrl: this.buildUrl(cached) }, () => this.render());
    }
    api.getProfile().then((profile) => {
      const avatar = profile.avatar || cached;
      this.setData({
        username: profile.username || '',
        avatar,
        savedAvatar: avatar,
        avatarUrl: avatar ? this.buildUrl(avatar) : ''
      }, () => this.render());
    }).catch(() => {
      wx.showToast({ title: '加载资料失败', icon: 'none' });
    });
  },

  buildUrl(filename) { return api.getProfileBaseUrl() + '/avatar/' + filename; },
  onNameInput(e) { this.setData({ username: e.detail.value }, () => this.render()); },

  onChooseAvatar() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const file = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!file) return;
        wx.showLoading({ title: '上传中' });
        api.uploadAvatar(file)
          .then((data) => {
            const avatar = (data && data.avatar) || (data && data.url) || '';
            const user = userStore.getUser();
            return api.updateProfile({ username: user.username, avatar })
              // 同步到共享用户库，登录接口返回的 avatar 才会是这个头像
              .then(() => api.updateUserProfile({ avatar }).catch(() => {}))
              .then(() => {
                userStore.saveUser({ avatar });
                this.setData({ avatar, savedAvatar: avatar, avatarUrl: this.buildUrl(avatar) }, () => this.render());
              });
          })
          .catch((err) => { wx.showToast({ title: (err && err.message) || '上传失败', icon: 'none' }); })
          .then(() => wx.hideLoading());
      }
    });
  },

  onEditName() { this.promptName(); },
  onSave() { this.promptName(); },

  promptName() {
    const user = userStore.getUser();
    wx.showModal({
      title: '修改名称',
      editable: true,
      placeholderText: '请输入名称',
      content: this.data.username || '',
      success: (res) => {
        if (!res.confirm) return;
        const name = (res.content || '').trim();
        if (!name) { wx.showToast({ title: '名称不能为空', icon: 'none' }); return; }
        wx.showLoading({ title: '保存中' });
        api.updateProfile({ username: user.username, nickname: name })
          .then(() => {
            userStore.saveUser({ nickname: name });
            this.setData({ username: name }, () => this.render());
            wx.hideLoading();
            wx.showToast({ title: '已保存', icon: 'success' });
          })
          .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '保存失败', icon: 'none' }); });
      }
    });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    // 有头像就渲染真实图片，否则回退 emoji 占位
    const avatar = d('avatar avatar-lg', this.data.avatarUrl
      ? rich.img(this.data.avatarUrl, 'width:100%;height:100%;display:block;object-fit:cover;')
      : d('avatar-emoji', '👾'));
    const nameVal = this.data.username
      ? t('name-value', this.data.username)
      : t('name-value name-placeholder', '请输入名称');

    const rows = d('card',
      e('a', 'row', d('label', '头像') + d('row-right', avatar) + d('arrow', '›'), '',
        { href: 'action:onChooseAvatar' }) +
      e('a', 'row', d('label', '名称') + d('row-right', nameVal), '',
        { href: 'action:onEditName' })
    );

    const saveBtn = e('a', 'save-btn', '保存', '', { href: 'action:onSave' });
    const tip = t('tip', '点击头像可上传图片，图片将以 UUID 命名保存在服务端。');
    return d('page', rows + saveBtn + tip);
  }
});
