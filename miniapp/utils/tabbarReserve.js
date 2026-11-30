/**
 * utils/tabbarReserve.js
 * ----------------------------------------------------------------------------
 * 悬浮底部 tabBar 的「自适应预留高度」。
 *
 * 自定义 tabBar 是一层悬浮毛玻璃（fixed，距屏幕底部 24rpx + 安全区），
 * 页面内容若不做预留，滚动到底部时最后一段内容会被它遮住。
 *
 * 做法：
 *   1. 向 custom-tab-bar 量取它实际占据的高度（栏高 + 悬浮间距 + 安全区）；
 *   2. 页面把它写进 data.tabbarReserve，WXML 底部用同高度的占位 view 撑开；
 *   3. 页面 onShow 时校准（换设备 / 改字号 / 安全区变化都能自适配），
 *      滑到底部时再校准一次，保证内容永远能滑到悬浮栏上方。
 *
 * 用法（仅 tab 页需要）：
 *   const tabbarReserve = require('../../utils/tabbarReserve.js');
 *   Page({
 *     data: { tabbarReserve: 0 },
 *     onShow() { tabbarReserve.onShow(this); },
 *     onReachBottom() { tabbarReserve.onReachBottom(this); }
 *   });
 * 对应 WXML：
 *   <view wx:if="{{tabbarReserve > 0}}" style="height: {{tabbarReserve}}px;"></view>
 */

const EXTRA_GAP = 8;       // 额外留白（px），避免内容紧贴悬浮栏顶边
const FALLBACK_BAR = 52;   // 栏高兜底（px）：内容自适应后的实测值 ≈ 图标22 + 间距4 + 文字12 + 上下内边距12
const FALLBACK_GAP = 12;   // 悬浮栏距屏幕底部间距（24rpx）
// 悬浮栏占位上限（px）：栏高约 56 + 悬浮间距 12 + 最大安全区 34 + 余量。
// 超过此值说明测量时布局尚未稳定（拿到了接近整屏的坐标），不能拿去当底部固定栏的 bottom，
// 否则结算栏会被整体顶到屏幕中间。
const MAX_RESERVE = 160;

// 读取窗口信息（新旧基础库兼容）
function readWindowInfo() {
  try {
    if (typeof wx.getWindowInfo === 'function') {
      const info = wx.getWindowInfo();
      if (info && info.windowHeight) return info;
    }
  } catch (e) {}
  try {
    return wx.getSystemInfoSync() || {};
  } catch (e) {
    return {};
  }
}

// 测量失败时的兜底高度：按设计常量 + 设备安全区估算
function fallbackHeight() {
  const info = readWindowInfo();
  const safeBottom = info && info.safeArea && info.screenHeight
    ? Math.max(0, info.screenHeight - info.safeArea.bottom)
    : 0;
  return Math.round(FALLBACK_BAR + FALLBACK_GAP + safeBottom + EXTRA_GAP);
}

// 量取悬浮栏真实占用高度；custom-tab-bar 尚未挂载时延迟重试一次
function measure(page, retried) {
  return new Promise(function (resolve) {
    const bar = page && typeof page.getTabBar === 'function' ? page.getTabBar() : null;
    if (!bar || typeof bar.measureReservedHeight !== 'function') {
      if (!retried) {
        setTimeout(function () { measure(page, true).then(resolve); }, 200);
        return;
      }
      resolve(fallbackHeight());
      return;
    }
    bar.measureReservedHeight()
      .then(function (height) {
        // 异常值（测量失败 / 布局未稳定时的整屏坐标）一律回退到设计常量，
        // 保证底部固定栏始终紧贴悬浮 tabBar 上方，而不是被顶到屏幕中间
        if (!(height > 0) || height + EXTRA_GAP > MAX_RESERVE) {
          resolve(fallbackHeight());
          return;
        }
        resolve(Math.ceil(height + EXTRA_GAP));
      })
      .catch(function () { resolve(fallbackHeight()); });
  });
}

// 测量并写入 data.tabbarReserve（高度没变则不触发渲染）
function apply(page) {
  if (!page) return Promise.resolve(0);
  return measure(page).then(function (height) {
    // 页面可能在测量期间被销毁，此时 setData 会报错，这里吞掉即可
    try {
      if (page.data && page.data.tabbarReserve !== height) {
        page.setData({ tabbarReserve: height });
      }
    } catch (e) {}
    return height;
  });
}

module.exports = {
  apply: apply,
  fallbackHeight: fallbackHeight,
  // 页面显示：重新测量（设备 / 安全区 / 字号变化都能自适配）
  onShow: apply,
  // 滑到底部：再次校准，确保最后一段内容能滑到悬浮栏上方
  onReachBottom: apply
};
