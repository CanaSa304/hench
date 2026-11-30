const list = [
  { pagePath: '/pages/index/index', text: '首页', icon: 'home-o' },
  { pagePath: '/pages/recommend/recommend', text: '产品', icon: 'star-o' },
  { pagePath: '/pages/cart/cart', text: '购物车', icon: 'shopping-cart-o' },
  { pagePath: '/pages/mine/mine', text: '我的', icon: 'user-o' }
];

function readWindowInfo() {
  try {
    if (typeof wx.getWindowInfo === 'function') {
      const info = wx.getWindowInfo();
      if (info && info.windowWidth) return info;
    }
  } catch (e) {}
  try {
    return wx.getSystemInfoSync() || {};
  } catch (e) {
    return {};
  }
}

// .md-tabbar 的 bottom = 24rpx + env(safe-area-inset-bottom)，按 CSS 常量换算为 px
function bottomGap() {
  const info = readWindowInfo();
  const rpx = (info.windowWidth || 375) / 750;
  const safeBottom = info.safeArea && info.screenHeight
    ? Math.max(0, info.screenHeight - info.safeArea.bottom)
    : 0;
  return 24 * rpx + safeBottom;
}

Component({
  data: {
    selected: 0,
    list
  },
  methods: {
    onChange(e) {
      const index = e.detail;
      wx.switchTab({ url: this.data.list[index].pagePath });
    },

    // 量取悬浮栏在屏幕底部实际占用的高度（栏高 + 悬浮间距 + 安全区）。
    // 页面据此自适应预留底部空间，避免内容被毛玻璃栏遮挡（见 utils/tabbarReserve.js）。
    // 组件内 fixed 节点的 rect.top 在布局未稳定时可能相对宿主容器，
    // windowHeight - rect.top 会算出接近整屏的错误值，把以该值为 bottom 的
    // 固定结算栏顶到屏幕中间；因此先用「栏高 + 底部间距 + 安全区」估算合理区间，
    // 实测坐标落在区间内才采用，否则回退到估算值。
    // attempt：首次查询可能早于布局完成，失败时最多再重试 2 次。
    measureReservedHeight(attempt) {
      const self = this;
      const tried = attempt || 0;
      return new Promise(function (resolve) {
        wx.nextTick(function () {
          self.createSelectorQuery()
            .select('.md-tabbar')
            .boundingClientRect()
            .exec(function (res) {
              const rect = res && res[0];
              if (rect && rect.height > 0) {
                const winHeight = readWindowInfo().windowHeight || 0;
                const estimated = Math.ceil(rect.height + bottomGap());
                // 坐标可信时优先用实测值（自动包含真实安全区）；布局未稳定时
                // rect.top 可能相对宿主容器，算出来接近整屏，这时退回设计常量。
                const measured = (winHeight > 0 && rect.top >= 0)
                  ? Math.ceil(winHeight - rect.top)
                  : 0;
                const trusted = measured >= estimated - 24 && measured <= estimated + 24;
                resolve(trusted ? measured : estimated);
                return;
              }
              if (tried < 2) {
                setTimeout(function () {
                  self.measureReservedHeight(tried + 1).then(resolve);
                }, 120);
                return;
              }
              resolve(0);
            });
        });
      });
    }
  }
});
