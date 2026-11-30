const tabbarReserve = require('../../utils/tabbarReserve.js');

// 图片素材：取自首页设计稿，主视觉已去掉原图上的文字，避免与页面渲染的标题重影。
// 素材放在 ./images/，替换同名文件即可换图；把 src 置空则回退到灰色占位块。
const heroImage = '/pages/index/images/hero.jpg';
const sceneImages = [
  { id: 'scene-1', src: '/pages/index/images/scene-1.jpg', label: '应用场景 01' },
  { id: 'scene-2', src: '/pages/index/images/scene-2.jpg', label: '应用场景 02' },
  { id: 'scene-3', src: '/pages/index/images/scene-3.jpg', label: '应用场景 03' },
  { id: 'scene-4', src: '/pages/index/images/scene-4.jpg', label: '应用场景 04' },
  { id: 'scene-5', src: '/pages/index/images/scene-5.jpg', label: '应用场景 05' }
];
const factoryImages = [
  { id: 'factory-1', src: '/pages/index/images/factory-1.jpg', label: '研发生产 01' },
  { id: 'factory-2', src: '/pages/index/images/factory-2.jpg', label: '研发生产 02' },
  { id: 'factory-3', src: '/pages/index/images/factory-3.jpg', label: '研发生产 03' }
];

// 自定义导航下页面从屏幕顶端开始，主视觉内容需要避开状态栏
function readStatusBarHeight() {
  try {
    const info = typeof wx.getWindowInfo === 'function'
      ? wx.getWindowInfo()
      : wx.getSystemInfoSync();
    return (info && info.statusBarHeight) || 20;
  } catch (e) {
    return 20;
  }
}

Page({
  data: {
    heroImage: heroImage,
    sceneImages: sceneImages,
    factoryImages: factoryImages,
    statusBarHeight: 20,
    // 悬浮 tabBar 的底部预留高度（px，实时测量，见 utils/tabbarReserve.js）
    tabbarReserve: 0
  },

  onLoad() {
    this.setData({ statusBarHeight: readStatusBarHeight() });
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }
    tabbarReserve.onShow(this);
  },

  // 滑到底部：校准悬浮栏预留高度，保证页脚不被遮挡
  onReachBottom() {
    tabbarReserve.onReachBottom(this);
  }
});
