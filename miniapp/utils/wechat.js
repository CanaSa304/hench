// 微信登录相关的小工具：设备级稳定标识。
// 昵称 / 头像不做静默获取（getUserProfile 已返回占位值），
// 统一由登录页弹窗里的 chooseAvatar + input type="nickname" 手动授权。

// 生成一个本机稳定的 deviceId，作为本地无 AppID 时模拟 openid 的种子，
// 保证同一微信用户（同一设备）每次登录都映射到同一个账号。
function getStableDeviceId() {
  let id = '';
  try {
    id = wx.getStorageSync('wx_device_id') || '';
  } catch (e) {
    id = '';
  }
  if (!id) {
    id = 'd_' + Date.now().toString(16) + Math.random().toString(16).slice(2, 10);
    try {
      wx.setStorageSync('wx_device_id', id);
    } catch (e) {}
  }
  return id;
}

module.exports = {
  getStableDeviceId
};
