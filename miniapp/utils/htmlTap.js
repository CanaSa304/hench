/**
 * utils/htmlTap.js
 * ----------------------------------------------------------------------------
 * mp-html 2.5.2 只有 imgtap / linktap 两类事件（没有通用 tap），因此本方案把
 * 可点击元素写成 <a href="...">，通过 bind:linktap 统一分发：
 *
 *   - href="/pages/xxx/xxx"             -> wx.navigateTo 跳转到该页面
 *   - href="/pages/detail/detail?card=ID" -> 取该页详情数据后跳详情页（eventChannel 传参）
 *   - href="action:方法名"              -> 调用页面自身的某个方法（如联系客服这类带逻辑的交互）
 *
 * 用法（在各页 Page 中）：
 *   Page({
 *     onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); }
 *   });
 * 并在页面 wxml 中：<mp-html content="{{html}}" bind:linktap="onHtmlTap" copyLink="{{false}}"></mp-html>
 */

function handle(e, page) {
  const href = e && e.detail && e.detail.href;
  if (!href) return;

  // 伪协议：调用页面自带的方法（用于带业务逻辑的按钮，如“联系客服”）
  // 支持携带参数：action:方法名?key=val&key2=val2  ->  page.方法名({ key, key2 })
  if (href.indexOf('action:') === 0) {
    const rest = href.slice('action:'.length);
    const qIndex = rest.indexOf('?');
    let method = rest;
    let rawParams = '';
    if (qIndex >= 0) {
      method = rest.slice(0, qIndex);
      rawParams = rest.slice(qIndex + 1);
    }
    const params = {};
    if (rawParams) {
      rawParams.split('&').forEach(function (pair) {
        const kv = pair.split('=');
        let k = kv[0];
        let v = kv[1] !== undefined ? kv[1] : '';
        try { k = decodeURIComponent(k); v = decodeURIComponent(v); } catch (err) {}
        params[k] = v;
      });
    }
    if (typeof page[method] === 'function') {
      page[method].call(page, params);
    }
    return;
  }

  // 详情卡片：带 card=ID，取详情数据并通过 eventChannel 传给详情页
  const m = href.match(/\/pages\/detail\/detail\?card=(.+)$/);
  if (m) {
    let id = m[1];
    try { id = decodeURIComponent(id); } catch (err) {}
    let detail = null;
    if (typeof page.getDetailData === 'function') {
      detail = page.getDetailData(id);
    } else if (page.data && page.data.detailMap) {
      detail = page.data.detailMap[id];
    }
    if (detail) {
      wx.navigateTo({
        url: '/pages/detail/detail',
        success(res) { res.eventChannel.emit('detailData', detail); }
      });
    }
    return;
  }

  // 普通页面跳转：tabBar 页必须用 switchTab，navigateTo 会静默失败
  const tabPaths = ['/pages/index/index', '/pages/recommend/recommend', '/pages/cart/cart', '/pages/mine/mine'];
  const path = href.split('?')[0];
  if (tabPaths.indexOf(path) >= 0) {
    wx.switchTab({ url: path });
    return;
  }
  wx.navigateTo({ url: href });
}

module.exports = { handle: handle };
