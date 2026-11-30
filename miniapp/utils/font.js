/**
 * utils/font.js
 * ----------------------------------------------------------------------------
 * 连笔草书艺术字体加载器。
 *
 * 小程序无法直接引用包内字体文件（包体限制，且 wx.loadFontFace 只接受
 * 网络 / base64 字体源），所以这里通过 wx.loadFontFace 加载网络 TTF：
 *   - 首选 "Liu Jian Mao Cao（柳建毛草）"：草书，笔画连绵、单字一笔贯通，
 *     最接近“几个字一笔画完”的连线观感
 *   - 备选 "Long Cang（龙藏）"：毛笔草书，字形更放
 *   - 备选 "Zhi Mang Xing（智莽行书）"：行书，连带较弱但更易读
 * 任一字体源加载成功即停止；全部失败则静默回退到系统行楷 / 楷体，
 * 不阻塞页面渲染，也不影响任何功能。
 *
 * 上线前需在小程序后台「开发管理 → 开发设置 → 服务器域名 → downloadFile
 * 合法域名」中加入字体所在的 CDN 域名；开发者工具勾选「不校验合法域名」
 * 时无需配置。
 */
const FAMILY = 'HenchBrush';

// 多镜像按序尝试：任一成功即用，全部失败则回退系统字体。
// 已实测：jsdmirror / fastly / gcore 可访问，jsdelivr 主站与 raw.githubusercontent
// 在国内网络下不可用，故不再列入首选。
const SOURCES = [
  'https://cdn.jsdmirror.com/gh/google/fonts@main/ofl/liujianmaocao/LiuJianMaoCao-Regular.ttf',
  'https://fastly.jsdelivr.net/gh/google/fonts@main/ofl/liujianmaocao/LiuJianMaoCao-Regular.ttf',
  'https://gcore.jsdelivr.net/gh/google/fonts@main/ofl/liujianmaocao/LiuJianMaoCao-Regular.ttf',
  'https://fastly.jsdelivr.net/gh/google/fonts@main/ofl/longcang/LongCang-Regular.ttf',
  'https://fastly.jsdelivr.net/gh/google/fonts@main/ofl/zhimangxing/ZhiMangXing-Regular.ttf'
];

let loaded = false;
let settled = false;
let pending = null;

// 依次尝试各字体源，返回 Promise<boolean>（是否加载成功）。
function load() {
  if (settled) return Promise.resolve(loaded);
  if (pending) return pending;
  pending = new Promise(function (resolve) {
    let i = 0;
    const next = function () {
      if (i >= SOURCES.length) {
        settled = true;
        console.warn('[font] 连笔草书字体加载失败，已回退系统字体');
        resolve(false);
        return;
      }
      const src = SOURCES[i++];
      try {
        wx.loadFontFace({
          family: FAMILY,
          source: 'url("' + src + '")',
          scopes: ['webview', 'native'],
          global: true,
          success: function () {
            loaded = true;
            settled = true;
            resolve(true);
          },
          fail: next
        });
      } catch (e) {
        next();
      }
    };
    next();
  });
  return pending;
}

function isLoaded() {
  return loaded;
}

module.exports = {
  FAMILY: FAMILY,
  load: load,
  isLoaded: isLoaded
};
