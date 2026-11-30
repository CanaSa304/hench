// 聊天 WebSocket 封装：连接、断线重连、收发。
//
// 与后端约定的协议（server/contact）：
//   连接： ws://<host>/ws/chat?chatId=<id>&token=<token>
//   客户端 -> 服务端（JSON 文本）：
//     { "type": "message", "content": "文本", "clientId": "tmp_xxx" }  发送消息
//     { "type": "sync" }                                              拉取历史（可选）
//   服务端 -> 客户端（JSON 文本）：
//     { "type": "message", "data": { id, type, content, createdAt, ... } }  新消息
//     { "type": "history", "data": [ ... ] }                             历史（可选）
//   也兼容服务端直接下发单条消息对象（无 type 时按消息处理）。

const api = require('./api');

function buildUrl(chatId, token) {
  const base = (api.getWsBaseUrl() || '').replace(/\/$/, '');
  const q = [];
  if (chatId) q.push('chatId=' + encodeURIComponent(chatId));
  if (token) q.push('token=' + encodeURIComponent(token));
  return base + '/ws/chat' + (q.length ? '?' + q.join('&') : '');
}

function createConnection(opts) {
  const chatId = opts.chatId;
  const token = opts.token;
  const onOpen = opts.onOpen;
  const onMessage = opts.onMessage;
  const onClose = opts.onClose;
  const onError = opts.onError;

  let task = null;
  let connected = false;
  let closedByUser = false;
  let retry = 0;
  let retryTimer = null;

  async function open() {
    if (closedByUser) return;
    // 先确保后端主机已自适应解析，再拼接 WebSocket 地址
    try { await api.ensureHost(); } catch (e) {}
    // 主机解析期间用户可能已关闭连接，此处必须复查，否则会建立无法关闭的泄漏连接
    if (closedByUser) return;
    let url;
    try { url = buildUrl(chatId, token); } catch (e) { url = ''; }
    if (!url) {
      if (onError) onError(new Error('WebSocket 地址未配置'));
      return;
    }
    task = wx.connectSocket({
      url: url,
      fail(err) { if (onError) onError(err); }
    });
    task.onOpen(function () {
      connected = true;
      retry = 0;
      if (onOpen) onOpen();
    });
    task.onMessage(function (res) {
      let data = res.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch (e) { data = { raw: data }; }
      }
      if (onMessage) onMessage(data);
    });
    task.onClose(function () {
      connected = false;
      if (closedByUser) { if (onClose) onClose(); return; }
      scheduleReconnect();
    });
    task.onError(function (err) { if (onError) onError(err); });
  }

  function scheduleReconnect() {
    if (closedByUser) return;
    if (retry >= 5) {
      if (onError) onError(new Error('WebSocket 连接失败，已停止重试'));
      return;
    }
    retry++;
    const delay = Math.min(1000 * Math.pow(2, retry - 1), 10000);
    retryTimer = setTimeout(function () { if (!closedByUser) open(); }, delay);
  }

  function send(obj) {
    if (task && connected) {
      task.send({
        data: JSON.stringify(obj),
        fail(err) { if (onError) onError(err); }
      });
      return true;
    }
    return false;
  }

  function close() {
    closedByUser = true;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (task) { try { task.close({}); } catch (e) {} }
  }

  open();

  return {
    send: send,
    close: close,
    isConnected: function () { return connected; }
  };
}

module.exports = {
  buildUrl: buildUrl,
  createConnection: createConnection
};
