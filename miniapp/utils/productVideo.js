/**
 * utils/productVideo.js
 * ----------------------------------------------------------------------------
 * 商品详情页轮播图里的「商品视频」。
 *
 * 规则：一个商品对应自己的一段视频，不同商品之间不共用、不混用。
 *   1) 商品数据自带 video / video_url / videos[0] 时优先使用（后端配置的真实视频）；
 *   2) 内置示例商品在 PID_VIDEO 里各自对应一段占位视频；
 *   3) 其它商品按 pid 做稳定哈希取模，保证「同一商品每次进入都是同一段视频」。
 *
 * 说明：当前挂的是公开的轻量演示视频（约 0.3MB ~ 1.2MB），仅作占位。
 * 接入真实商品视频时，只需给商品数据补 video 字段（或改 PID_VIDEO / VIDEO_POOL）。
 */

// 轻量占位视频池（尽量小体积，便于演示时不浪费流量）
const VIDEO_POOL = [
  'https://www.w3schools.com/html/movie.mp4',
  'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/friday.mp4',
  'https://www.w3schools.com/html/mov_bbb.mp4',
  'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4',
  'https://test-videos.co.uk/vids/jellyfish/mp4/h264/360/Jellyfish_360_10s_1MB.mp4',
  'https://test-videos.co.uk/vids/sintel/mp4/h264/360/Sintel_360_10s_1MB.mp4',
  'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'
];

// 示例商品 -> 各自的占位视频（一一对应，互不复用）
const PID_VIDEO = {
  'seal-tape': VIDEO_POOL[0],
  'composite-sheet': VIDEO_POOL[1],
  'membrane': VIDEO_POOL[2],
  'hench-laptop': VIDEO_POOL[3],
  'xbox-elite': VIDEO_POOL[4],
  'hengchi-365': VIDEO_POOL[5],
  'hengchi-edge': VIDEO_POOL[6]
};

// 稳定哈希：同一 pid 永远落在同一个下标，避免每次进入视频乱跳
function hashId(text) {
  const s = String(text || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 131 + s.charCodeAt(i)) % 1000000007;
  }
  return h;
}

// 取该商品的视频地址（无商品或无 pid 时返回空串，由页面隐藏视频幻灯片）
function getVideo(product) {
  if (!product) return '';
  const explicit = product.video
    || product.video_url
    || (Array.isArray(product.videos) && product.videos[0])
    || '';
  if (explicit) return String(explicit);
  const id = String(product.id || product.pid || '');
  if (!id) return '';
  return PID_VIDEO[id] || VIDEO_POOL[hashId(id) % VIDEO_POOL.length];
}

// 取视频封面：优先专用封面，其次商品首图 / 主图；没有图片时返回空串（页面用渐变兜底）
// 注意：商品详情页的轮播视频已不再使用封面（改由 video 组件显示自身首帧），
// 因为商品首图多为带文案的横版营销图，当作封面会在竖直视频框里缩成一张带黑边的卡片。
// 该函数保留给其它需要视频缩略图的场景复用。
function getPoster(product) {
  if (!product) return '';
  const direct = product.video_poster || product.poster || '';
  if (direct) return String(direct);
  const imgs = (product.images && product.images.length)
    ? product.images
    : (product.cover ? [product.cover] : []);
  return imgs[0] ? String(imgs[0]) : '';
}

module.exports = {
  VIDEO_POOL: VIDEO_POOL,
  PID_VIDEO: PID_VIDEO,
  getVideo: getVideo,
  getPoster: getPoster
};
