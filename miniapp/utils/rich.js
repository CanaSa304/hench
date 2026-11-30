/**
 * utils/rich.js
 * ----------------------------------------------------------------------------
 * 将小程序 WXML / WXSS 结构转换为可被内置 <rich-text> 组件渲染的 HTML 字符串。
 *
 * 关键约束（小程序 rich-text 限制）：
 *   1. rich-text 不识别外部 WXSS 的 class 选择器，所有样式必须写成「内联 style」。
 *   2. 不支持 rpx 单位 —— 这里统一换算为 px（1rpx ≈ 0.5px，按 750rpx 设计稿）。
 *   3. 不支持 CSS 变量 var(--x) —— 这里用 VARS 表把 MD3 / 液态玻璃变量解析为具体值。
 *   4. 不支持伪类(:active / :hover / ::after)、组合选择器、Vant 等自定义组件。
 *   5. 内部元素无法绑定 bindtap 等事件 —— 原交互在 rich-text 下退化为静态展示。
 *
 * 用法：
 *   const { createRenderer } = require('../../utils/rich.js');
 *   const rich = createRenderer(PAGE_WXSS);      // PAGE_WXSS 为该页原 wxss 文本
 *   const { d, t, e } = rich;                    // div / span / 任意标签 构建器
 *   const html = d('page', d('hero', t('title', data.title)) );
 *   Page({ data: { html }, onLoad() { this.setData({ html }); } });
 */

// ---- MD3 / Liquid Glass 设计变量（取自 app.wxss 的 page{} 作用域，已解析具体值）----
const VARS = {
  '--md-primary': '#f8f5ec',
  '--md-on-primary': '#000000',
  '--md-primary-container': '#f8f5ec',
  '--md-on-primary-container': '#000000',
  '--md-primary-dark': '#f8f5ec',
  '--md-secondary': '#625B71',
  '--md-on-secondary': '#FFFFFF',
  '--md-secondary-container': '#E8DEF8',
  '--md-on-secondary-container': '#1D192B',
  '--md-tertiary': '#7D5260',
  '--md-on-tertiary': '#FFFFFF',
  '--md-tertiary-container': '#FFD8E4',
  '--md-on-tertiary-container': '#31111D',
  '--md-error': '#B3261E',
  '--md-on-error': '#FFFFFF',
  '--md-error-container': '#F9DEDC',
  '--md-on-error-container': '#410E0B',
  '--md-bg': '#FFFFFF',
  '--md-surface': '#FFFFFF',
  '--md-surface-2': '#F3EDF7',
  '--md-surface-variant': '#E7E0EC',
  '--md-on-surface': '#000000',
  '--md-on-surface-medium': '#000000',
  '--md-on-surface-hint': '#000000',
  '--md-outline': '#79747E',
  '--md-outline-variant': '#CAC4D0',
  '--md-divider': 'var(--md-outline-variant)',
  '--md-font': '"Roboto","PingFang SC","Microsoft YaHei",sans-serif',
  '--md-corner-xs': '4rpx',
  '--md-corner-sm': '8rpx',
  '--md-corner-md': '12rpx',
  '--md-corner-lg': '16rpx',
  '--md-corner-xl': '28rpx',
  '--md-corner-full': '999rpx',
  '--md-elev-1': '0 1rpx 2rpx rgba(0,0,0,0.08),0 1rpx 3rpx rgba(0,0,0,0.10)',
  '--md-elev-2': '0 2rpx 6rpx rgba(0,0,0,0.08),0 1rpx 2rpx rgba(0,0,0,0.10)',
  '--md-elev-4': '0 6rpx 10rpx rgba(0,0,0,0.08),0 2rpx 3rpx rgba(0,0,0,0.10)',
  '--md-elev-6': '0 10rpx 14rpx rgba(0,0,0,0.08),0 4rpx 6rpx rgba(0,0,0,0.10)',
  '--md-elev-8': '0 14rpx 22rpx rgba(0,0,0,0.10),0 8rpx 10rpx rgba(0,0,0,0.10)',
  '--md-radius': 'var(--md-corner-md)',
  '--md-radius-lg': 'var(--md-corner-lg)',
  '--md-radius-pill': 'var(--md-corner-full)',
  '--md-on-surface-variant': 'var(--md-on-surface-medium)',
  '--md-secondary-dark': 'var(--md-primary-dark)',
  '--md-divider-color': 'var(--md-outline-variant)',
  '--lg-fill': 'rgba(255,255,255,0.55)',
  '--lg-fill-strong': 'rgba(255,255,255,0.72)',
  '--lg-fill-dark': 'rgba(28,27,31,0.42)',
  '--lg-blur': '40rpx',
  '--lg-saturate': '180%',
  '--lg-border': 'rgba(255,255,255,0.6)',
  '--lg-border-dark': 'rgba(255,255,255,0.18)',
  '--lg-rim': 'inset 0 1rpx 1rpx rgba(255,255,255,0.75),inset 0 -1rpx 1rpx rgba(255,255,255,0.18)',
  '--lg-rim-dark': 'inset 0 1rpx 1rpx rgba(255,255,255,0.22),inset 0 -1rpx 1rpx rgba(0,0,0,0.25)',
  '--lg-shadow': '0 8rpx 30rpx rgba(31,38,135,0.12)',
  '--lg-primary-tint': 'rgba(248,245,236,0.5)',
  '--accent': '#f8f5ec',
  '--tint': '#f8f5ec'
};

// 把值中的 rpx 换算为 px，并递归解析 var() 引用，直至稳定。
function resolveVal(val, vars) {
  let prev;
  let guard = 0;
  do {
    prev = val;
    val = val.replace(/(\d+(?:\.\d+)?)rpx/g, function (_, n) {
      return (parseFloat(n) / 2) + 'px';
    });
    val = val.replace(/var\((--[A-Za-z0-9-]+)\)/g, function (_, name) {
      return vars[name] !== undefined ? vars[name] : name;
    });
    guard++;
  } while (val !== prev && guard < 12);
  return val;
}

// 将一段 WXSS 文本解析为「类名 -> 内联样式字符串」映射。
// 仅处理「单一 class 选择器」（如 .foo）；跳过伪类、组合选择器与自定义属性声明。
function cssToInline(css, vars) {
  vars = vars || VARS;
  const map = {};
  // 去掉注释
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = ruleRe.exec(css))) {
    const selectors = m[1].split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    const body = m[2];
    let decls = '';
    body.split(';').forEach(function (raw) {
      const p = raw.trim();
      if (!p) return;
      const idx = p.indexOf(':');
      if (idx < 0) return;
      const prop = p.slice(0, idx).trim();
      // 折叠换行/连续空白，避免多行声明把 style 属性写出多余换行
      const value = p.slice(idx + 1).replace(/\s+/g, ' ').trim();
      if (!prop || !value) return;
      if (prop.charAt(0) === '-' && prop.charAt(1) === '-') return; // 跳过自定义属性
      decls += prop + ':' + resolveVal(value, vars) + ';';
    });
    if (!decls) continue;
    selectors.forEach(function (sel) {
      if (!/^\.[A-Za-z0-9_-]+$/.test(sel)) return; // 仅接受简单 class
      const name = sel.slice(1);
      map[name] = (map[name] ? map[name] + ' ' : '') + 'box-sizing:border-box;' + decls;
    });
  }
  return map;
}

// 将属性对象序列化为 HTML 属性字符串（用于 data-* 等）。
// 对值做最小化转义，避免破坏标签结构。
function attrsToString(attrs) {
  if (!attrs || typeof attrs !== 'object') return '';
  let s = '';
  Object.keys(attrs).forEach(function (k) {
    const raw = attrs[k];
    if (raw === null || raw === undefined) return;
    let v = String(raw);
    v = v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    s += ' ' + k + '="' + v + '"';
  });
  return s;
}

// 创建渲染器：绑定某页的样式映射，返回 HTML 构建辅助函数。
// 注意：e(tag, cls, inner, extra, attrs) / d(cls, inner, extra, attrs) 的 inner 只能是一个字符串，
// 多个子节点必须先用 + 拼接后传入，否则会被当成 extra / attrs，输出成乱码。
function createRenderer(wxss, vars) {
  const STYLE = cssToInline(wxss || '', vars);
  function e(tag, cls, inner, extra, attrs) {
    tag = tag || 'div';
    let body = inner === null || inner === undefined ? '' : String(inner);
    let styleExtra = extra;
    // 容错：若把子节点（HTML 片段）误当成 extra 传入，则并入子内容，避免污染 style 属性
    if (typeof styleExtra === 'string' && styleExtra.indexOf('<') >= 0) {
      body += styleExtra;
      styleExtra = '';
    } else if (styleExtra !== null && styleExtra !== undefined && typeof styleExtra !== 'string') {
      if (!attrs) attrs = styleExtra;
      styleExtra = '';
    }
    // 支持「多 class」：如 d('tier tier-current')，按声明顺序合并，后者覆盖前者
    const base = String(cls || '').trim().split(/\s+/).filter(Boolean)
      .map(function (n) { return STYLE[n] || ''; }).join('');
    const style = base + (styleExtra || '');
    const c = cls ? ' class="' + cls + '"' : '';
    const s = style ? ' style="' + style + '"' : '';
    const a = attrsToString(attrs);
    return '<' + tag + c + s + a + '>' + body + '</' + tag + '>';
  }
  function d(cls, inner, extra, attrs) { return e('div', cls, inner, extra, attrs); }
  function t(cls, inner, extra, attrs) { return e('span', cls, inner, extra, attrs); }
  function p(cls, inner, extra, attrs) { return e('p', cls, inner, extra, attrs); }
  function img(src, extra, attrs) {
    const style = (extra || '');
    const a = attrsToString(attrs);
    return "<img src='" + src + "' style='" + style + "'" + a + "/>";
  }
  return { e: e, d: d, t: t, p: p, img: img, STYLE: STYLE };
}

module.exports = {
  VARS: VARS,
  resolveVal: resolveVal,
  cssToInline: cssToInline,
  createRenderer: createRenderer
};
