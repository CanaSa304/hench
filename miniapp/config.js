/**
 * 前端运行期配置（与 miniapp/config.json 保持内容同步）。
 *
 * 说明：微信小程序无法 require 位于项目根目录的 config.json
 * （根 config.json 会被开发者工具当作项目级配置预处理，不进模块包，
 *  运行时 require 会报 "module 'config.json.js' is not defined" 导致整页白屏）。
 * 因此前端改用此 .js 模块；后端 / 网关仍读取 miniapp/config.json。
 *
 * serverHost 说明（无需再手改）：
 *   1) 启动后端时 server/start_all.ps1 会自动探测本机局域网 IP 并写入这里与 config.json；
 *   2) 小程序运行时 utils/host.js 还会对候选主机做自适应探测（开发者工具优先 127.0.0.1），
 *      即使这里的 IP 过期，也会自动切换到可用地址（请求失败还会触发重新探测）。
 *   如需手动指定，可在启动时传入： start_all.ps1 -ServerHost 192.168.x.x
 */
module.exports = {
  frontend: {
    serverHost: '192.168.10.86',
    httpProtocol: 'http',
    wsProtocol: 'ws'
  },
  backend: {
    bindHost: '0.0.0.0',
    internalHost: '127.0.0.1',
    gatewayPort: 5000,
    routes: {
      contact: '/contact',
      profile: '/profile',
      cart: '/cart',
      auth: '/auth',
      manager: '/manager',
      publish: '/publish',
      order: '/order',
      product: '/product',
      address: '/address',
      favorite: '/favorite',
      review: '/review',
      coupon: '/coupon',
      membership: '/membership',
      freight: '/freight',
      community: '/community',
      recommend: '/recommend',
      contribution: '/contribution',
      featureflag: '/featureflag',
      notification: '/notification',
      seckill: '/seckill',
      groupbuy: '/groupbuy',
      distribution: '/distribution',
      live: '/live'
    },
    ports: {
      contact: 5001,
      profile: 5002,
      cart: 5003,
      auth: 5004,
      manager: 5005,
      publish: 5006,
      order: 5007,
      product: 5008,
      address: 5009,
      favorite: 5010,
      review: 5011,
      coupon: 5012,
      membership: 5014,
      freight: 5015,
      community: 5016,
      recommend: 5017,
      contribution: 5022,
      featureflag: 5023,
      notification: 5024,
      seckill: 5018,
      groupbuy: 5019,
      distribution: 5020,
      live: 5021,
      webadmin: 6013
    }
  }
};
