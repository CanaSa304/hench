const TOKEN_KEY = 'token';
const USER_KEY = 'user';

// 全局自动实时刷新：必须最先安装（早于任何页面调用 Page()），
// 之后每个页面在可见期间都会自动刷新数据，无需手动下拉。
if (!require('./utils/liveRefresh.js').install()) {
  console.warn('[liveRefresh] 自动刷新未能启用（Page 劫持失败）');
}

App({
  onLaunch() {
    // 小程序启动时同步登录态到全局
    const token = wx.getStorageSync(TOKEN_KEY) || '';
    const user = wx.getStorageSync(USER_KEY) || null;
    this.globalData.token = token;
    this.globalData.user = user;
    // 拉取真实商品目录（失败则保留本地兜底数据）
    try {
      require('./utils/products.js').refresh();
    } catch (e) {}
    // 预加载连笔草书艺术字体（收货地址姓名等处使用，失败自动回退系统字体）
    try {
      require('./utils/font.js').load();
    } catch (e) {}
  },

  globalData: {
    token: '',
    user: null,
    // 后端接口地址（server/contact）
    apiBase: '',
    // 用户资料服务地址（server/profile）
    profileApiBase: '',
    // 购物车服务地址（server/shopping cart）
    cartApiBase: '',
    // 聊天 WebSocket 地址（server/contact）
    wsApiBase: ''
  },

  // 是否已登录
  isLogin() {
    return !!wx.getStorageSync(TOKEN_KEY);
  },

  // 退出登录并回到登录页
  logout() {
    wx.removeStorageSync(TOKEN_KEY);
    wx.removeStorageSync(USER_KEY);
    // 账号相关的本地缓存必须一并清除，否则换账号会读到上一个用户的数据
    ['hc_local_cart', 'hc_addresses', 'favoriteProducts', 'productReviews', 'orderRefunds']
      .forEach(function (key) {
        try { wx.removeStorageSync(key); } catch (e) {}
      });
    this.globalData.token = '';
    this.globalData.user = null;
    wx.reLaunch({ url: '/pages/login/login' });
  }
});
