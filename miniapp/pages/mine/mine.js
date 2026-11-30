const { createRenderer } = require('../../utils/rich.js');
const tabbarReserve = require('../../utils/tabbarReserve.js');
const api = require('../../utils/api.js');
const userStore = require('../../utils/user.js');

// 「我的」页 UUID 展示卡片默认隐藏；需要恢复展示时改为 true 即可
const SHOW_UUID_CARD = false;

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  box-sizing: border-box;
  background: var(--md-bg);
  color: #000000;
  padding-bottom: env(safe-area-inset-bottom);
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  border-bottom: 1px solid var(--md-divider);
  padding: 0 14px;
  background: var(--md-surface);
}
.notify-entry {
  display: flex;
  align-items: center;
  padding: 8px 4px;
  color: #000000;
  font-size: 14px;
  font-weight: 500;
}
.notify-arrow { margin-left: 4px; font-size: 16px; }
.avatar {
  border-radius: 50%;
  background: var(--md-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
}
.avatar-emoji { font-size: 40px; color: #000000; }
.avatar-lg { width: 80px; height: 80px; }
.avatar-lg .avatar-emoji { font-size: 50px; color: #000000; }
.avatar-img { width: 100%; height: 100%; }
.profile-head {
  display: flex;
  align-items: center;
  padding: 22px 16px 16px;
  background: var(--md-surface);
  border-bottom: 1px solid var(--md-divider);
}
.username { font-size: 18px; font-weight: 500; color: #000000; margin-left: 13px; letter-spacing: -0.5px; }
.status-box {
  display: flex;
  align-items: center;
  margin: 16px;
  border: none;
  border-radius: var(--md-radius);
  padding: 11px 13px;
  background: var(--md-surface);
  box-shadow: var(--md-elev-1);
}
.status-text { font-size: 14px; color: #000000; word-break: break-all; }
.myorder-link {
  display: block;
  margin: 14px 16px 0;
  padding: 12px 14px;
  background: var(--md-surface);
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--md-radius);
  color: #000000;
  font-size: 14px;
  font-weight: 500;
  box-shadow: none;
}

.myfav-link {
  display: block;
  margin: 10px 16px 0;
  padding: 12px 14px;
  background: var(--md-surface);
  border: 1px solid var(--md-outline-variant);
  border-radius: var(--md-radius);
  color: #000000;
  font-size: 14px;
  font-weight: 500;
  box-shadow: none;
}

.notify-badge {
  display: inline-block;
  margin-left: 5px;
  min-width: 16px;
  height: 16px;
  line-height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--md-error);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
  vertical-align: middle;
}

`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    username: 'fbb20021115',
    uuid: '',
    avatar: '',
    avatarUrl: '',
    // 右上角通知入口的未读角标；通知列表由独立页面 pages/notify/notify 负责
    unread: 0,
    // 悬浮 tabBar 的底部预留高度（px，实时测量，见 utils/tabbarReserve.js）
    tabbarReserve: 0
  },

  onLoad() {
    // 首次渲染前先用缓存兜底，避免冷启动时先闪出「未获取到 UUID」
    const user = userStore.getUser();
    const patch = {};
    if (user.username) patch.username = user.username;
    if (user.uuid) patch.uuid = user.uuid;
    if (patch.username || patch.uuid) this.setData(patch);
    this.render();
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    const user = userStore.getUser();

    // 先把缓存里的 uuid 立即写进 data 并重渲染：
    // 旧实现只在「缓存没有 uuid」的兜底分支里 setData({ uuid })，缓存里明明有
    // uuid 时从未赋值给 this.data.uuid，页面每次冷启动都只能渲染出「未获取到 UUID」。
    const patch = {};
    if (user.username) patch.username = user.username;
    if (user.uuid) patch.uuid = user.uuid;
    if (patch.username || patch.uuid) {
      this.setData(patch, () => this.render());
    }

    // 缓存缺失（或旧版本被覆盖丢失）时，从服务端补回并持久化；成功后再渲染一次，
    // 因为 html 是预渲染字符串，只 setData({ uuid }) 不会刷新页面内容。
    if (!user.uuid) {
      userStore.refreshUser().then((me) => {
        const uuid = (me && me.uuid) || '';
        if (!uuid) return;
        this.setData({ uuid }, () => this.render());
      }).catch(() => {});
    }

    this.loadProfile();
    // 从通知页返回时刷新右上角未读角标
    this.loadUnread();
    tabbarReserve.onShow(this);
  },

  // 下拉刷新：更新资料与通知角标
  onPullDownRefresh() {
    this.loadProfile();
    this.loadUnread(function () { wx.stopPullDownRefresh(); });
    setTimeout(function () { wx.stopPullDownRefresh(); }, 3000);
  },

  // 滑到底部：校准悬浮栏预留高度，保证最后一段内容不被遮挡
  onReachBottom() {
    tabbarReserve.onReachBottom(this);
  },

  // 头像字段存的是服务端文件名（UUID.ext），必须拼成 /avatar/<filename> 才能访问
  avatarUrlOf(filename) {
    return filename ? api.getProfileBaseUrl() + '/avatar/' + filename : '';
  },

  loadProfile() {
    const user = wx.getStorageSync('user') || {};
    // 先用登录缓存兜底渲染，避免接口慢 / 失败时头像一直空着
    if (user.avatar) {
      this.setData({ avatar: user.avatar, avatarUrl: this.avatarUrlOf(user.avatar) }, () => this.render());
    }
    api.getProfile(user.username).then((profile) => {
      const localAvatar = profile.avatar || user.avatar || '';
      const displayName = profile.nickname || user.nickname || user.username || this.data.username;
      this.setData({
        username: displayName, avatar: localAvatar, avatarUrl: this.avatarUrlOf(localAvatar)
      }, () => this.render());
    }).catch(() => {});
  },

  goProfile() { wx.navigateTo({ url: '/pages/profile/profile' }); },
  goOrders() { wx.navigateTo({ url: '/pages/orders/orders' }); },

  onStatus() {
    const uuid = this.data.uuid;
    if (uuid) {
      wx.setClipboardData({ data: uuid, success: () => wx.showToast({ title: 'UUID 已复制', icon: 'none' }) });
      return;
    }
    // 没有 uuid 时点击可主动重试一次（常见于冷启动时后端尚未就绪）
    wx.showLoading({ title: '获取中' });
    userStore.refreshUser().then((user) => {
      wx.hideLoading();
      const next = (user && user.uuid) || '';
      if (!next) {
        wx.showToast({ title: '未登录或网络异常，请稍后重试', icon: 'none' });
        return;
      }
      this.setData({ uuid: next }, () => this.render());
    }).catch(() => {
      wx.hideLoading();
      wx.showToast({ title: '未登录或网络异常，请稍后重试', icon: 'none' });
    });
  },
  goFavorite() { wx.navigateTo({ url: '/pages/favorite/favorite' }); },

  goCoupon() { wx.navigateTo({ url: '/pages/coupon/coupon' }); },

  goMembership() { wx.navigateTo({ url: '/pages/membership/membership' }); },

  // 右上角入口只显示未读角标；通知列表、已读与详情跳转由独立页面 pages/notify/notify 负责
  loadUnread(done) {
    api.getNotifications(1)
      .then((res) => {
        const unread = (res && Number(res.unread)) || 0;
        if (unread === this.data.unread) return;
        this.setData({ unread }, () => this.render());
      })
      .catch(() => {})
      .then(() => { if (typeof done === 'function') done(); });
  },

  render() {
    this.setData({ html: this.buildHtml() });
  },

  buildHtml() {
    const { d, t, e } = rich;

    // 通知移到右上角，点击跳转独立通知页，未读数作为角标常驻
    const badge = this.data.unread > 0
      ? t('notify-badge', this.data.unread > 99 ? '99+' : String(this.data.unread))
      : '';
    const topbar = d('topbar',
      e('a', 'notify-entry',
        '通知' + badge + t('notify-arrow', '›'),
        'text-decoration:none;',
        { href: '/pages/notify/notify' })
    );

    // 有头像（已授权的微信头像 / 用户上传）就渲染真实图片，否则回退 emoji 占位
    const avatarInner = this.data.avatarUrl
      ? rich.img(this.data.avatarUrl, 'width:100%;height:100%;display:block;object-fit:cover;')
      : d('avatar-emoji', '👾');
    const profileHead = d('profile-head',
      d('avatar avatar-lg', avatarInner) +
      t('username', this.data.username)
    );

    // 有 uuid 点击复制、没有时点击重试（长按同样可复制）；卡片默认隐藏
    const uuidCard = SHOW_UUID_CARD
      ? e('a', 'status-box', t('status-text', this.data.uuid || '未获取到 UUID，点击重试'), 'text-decoration:none;', { href: 'action:onStatus' })
      : '';
    const myOrderLink = e('a', 'myorder-link', '我的订单 ›', '', { href: 'action:goOrders' });

    const myFavLink = e('a', 'myfav-link', '我的收藏 ›', '', { href: 'action:goFavorite' });
    const myCouponLink = e('a', 'myfav-link', '我的优惠券 ›', '', { href: 'action:goCoupon' });
    const myMemberLink = e('a', 'myfav-link', '会员中心 ›', '', { href: 'action:goMembership' });
    const addressLink = e('a', 'myfav-link', '收货地址 ›', '', { href: '/pages/address/address' });
    const overview = profileHead + uuidCard + myOrderLink + myFavLink + myCouponLink + myMemberLink + addressLink;
    return d('page', topbar + overview);
  }
});
