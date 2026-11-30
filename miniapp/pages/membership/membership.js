const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');

// 该页原 WXSS（rich-text 只认内联样式，由 createRenderer 转换）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 12px 16px calc(env(safe-area-inset-bottom) + 24px);
}

/* ---------- 会员卡 ---------- */
.hero {
  border-radius: 18px;
  padding: 20px 18px 18px;
  margin-bottom: 12px;
  color: #000000;
  background: linear-gradient(140deg, #7A63B8 0%, #5B4696 46%, #43307A 100%);
  box-shadow: 0 10px 22px rgba(79,55,139,0.22);
}
.hero-hd { display: flex; align-items: center; }
.hero-avatar {
  width: 46px; height: 46px; border-radius: 50%; margin-right: 12px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  font-size: 24px; line-height: 1;
  background: rgba(255,255,255,0.18);
  border: 1px solid rgba(255,255,255,0.35);
}
.hero-hd-main { flex: 1; min-width: 0; }
.hero-name-row { display: flex; align-items: center; }
.hero-name { font-size: 18px; font-weight: 600; letter-spacing: 0.2px; }
.hero-chip {
  margin-left: 8px; padding: 0 7px; border-radius: 999px;
  font-size: 10px; font-weight: 600; letter-spacing: 0.5px; line-height: 1.6;
  color: #000000; background: rgba(255,255,255,0.24);
}
.hero-sub { display: block; margin-top: 5px; font-size: 11px; color: #000000; }

.hero-stats {
  display: flex; margin-top: 18px; padding-top: 16px;
  border-top: 1px solid rgba(255,255,255,0.16);
}
.hero-stat { flex: 1; text-align: center; }
.hero-stat-line { border-left: 1px solid rgba(255,255,255,0.14); }
.hero-stat-num { display: block; font-size: 19px; font-weight: 600; letter-spacing: 0.2px; }
.hero-stat-label { display: block; margin-top: 3px; font-size: 11px; color: #000000; }

.hero-progress { margin-top: 16px; }
.hero-progress-row { display: flex; align-items: center; justify-content: space-between; }
.hero-progress-text { font-size: 11px; color: #000000; }
.hero-progress-pct { font-size: 11px; font-weight: 600; color: #000000; }
.hero-track {
  height: 6px; margin-top: 8px; border-radius: 999px;
  background: rgba(255,255,255,0.20); overflow: hidden;
}
.hero-fill {
  height: 6px; border-radius: 999px;
  background: linear-gradient(90deg, #FFFFFF 0%, #E8DEF8 100%);
}

/* ---------- 通用卡片 ---------- */
.card {
  padding: 16px 14px;
  margin-bottom: 12px;
  border-radius: 14px;
  background: var(--md-surface);
  box-shadow: var(--md-elev-1);
}
.card-hd { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 12px; }
.card-title { font-size: 14px; font-weight: 600; color: #000000; }
.card-hint { font-size: 11px; color: #000000; }

/* ---------- 权益三宫格 ---------- */
.benefit-grid { display: flex; }
.benefit {
  flex: 1; margin-right: 8px; padding: 12px 6px; text-align: center;
  border-radius: 10px; background: var(--md-surface-2);
}
.benefit-last { margin-right: 0; }
.benefit-icon { display: block; font-size: 17px; line-height: 1.2; }
.benefit-val { display: block; margin-top: 5px; font-size: 15px; font-weight: 600; color: #000000; }
.benefit-label { display: block; margin-top: 3px; font-size: 11px; color: #000000; }

/* ---------- 等级列表 ---------- */
.tier { display: flex; align-items: center; padding: 11px 10px; border-radius: 12px; }
.tier-cur { background: var(--md-primary-container); }
.tier-emblem {
  width: 36px; height: 36px; border-radius: 50%; margin-right: 11px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  font-size: 18px; line-height: 1;
  background: var(--md-surface-variant);
}
.tier-emblem-cur { background: rgba(255,255,255,0.75); }
.tier-main { flex: 1; min-width: 0; }
.tier-name-row { display: flex; align-items: center; }
.tier-name { font-size: 14px; font-weight: 600; color: #000000; }
.tier-name-cur { color: #000000; }
.tier-now {
  margin-left: 7px; padding: 0 6px; border-radius: 999px;
  font-size: 10px; line-height: 1.6; color: #000000; background: var(--md-primary);
}
.tier-benefit { display: block; margin-top: 4px; font-size: 11px; color: #000000; }
.tier-right { flex-shrink: 0; margin-left: 8px; text-align: right; }
.tier-discount { display: block; font-size: 13px; font-weight: 600; color: #000000; }
.tier-threshold { display: block; margin-top: 3px; font-size: 10px; color: #000000; }
.divider { height: 1px; margin: 4px 10px; background: var(--md-surface-variant); }

/* ---------- 规则说明 ---------- */
.note {
  padding: 12px 14px; border-radius: 12px;
  background: var(--md-surface-2);
  font-size: 11px; line-height: 1.7; color: #000000;
}
.note-line { display: block; }

/* ---------- 加载骨架 ---------- */
.skeleton { padding: 18px 16px; border-radius: 14px; background: var(--md-surface); box-shadow: var(--md-elev-1); }
.skeleton-line { height: 12px; border-radius: 6px; margin-bottom: 10px; background: var(--md-surface-2); }
.skeleton-line-lg { height: 26px; border-radius: 8px; margin-bottom: 14px; background: var(--md-surface-2); }

/* ---------- 空态 / 未登录 ---------- */
.empty-card {
  margin-top: 36px; padding: 36px 24px; border-radius: 16px; text-align: center;
  background: var(--md-surface); box-shadow: var(--md-elev-1);
}
.empty-badge {
  width: 64px; height: 64px; margin: 0 auto 16px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center; font-size: 30px;
  background: var(--md-surface-2);
}
.empty-title { display: block; font-size: 16px; font-weight: 600; color: #000000; }
.empty-desc { display: block; margin-top: 8px; font-size: 12px; line-height: 1.6; color: #000000; }
.empty-btn {
  display: inline-block; margin-top: 18px; padding: 9px 26px; border-radius: 999px;
  font-size: 13px; font-weight: 500; color: #000000; text-decoration: none;
  background: var(--md-primary);
}
`;

const rich = createRenderer(PAGE_WXSS);

// 首次进入的占位骨架，避免白屏。
// 放在模块作用域而非 Page 方法里：避免热重载/缓存导致页面实例上方法缺失时抛
// "this.buildSkeleton is not a function"。
function buildSkeletonHtml() {
  const { d } = rich;
  return d('page', d('skeleton',
    d('skeleton-line-lg') +
    d('skeleton-line') +
    d('skeleton-line') +
    d('skeleton-line', '', 'width:60%;')
  ));
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// 千分位整数，用于成长值 / 积分 / 消费金额
function fmt(n) {
  const v = Math.floor(Math.abs(Number(n) || 0));
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function num(v) {
  const n = parseFloat(v);
  return isFinite(n) ? n : 0;
}

// 折扣率 -> 「9.5折」/「无折扣」
function discountText(rate) {
  const r = num(rate);
  if (!(r > 0) || r >= 1) return '无折扣';
  const v = Math.round(r * 1000) / 100;
  return (v % 1 === 0 ? v.toFixed(0) : v.toFixed(1)) + '折';
}

// 积分倍率 -> 「1.2×」
function rateText(rate) {
  const r = num(rate) || 1;
  return (r % 1 === 0 ? r.toFixed(0) : r.toFixed(1)) + '×';
}

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: { html: '', loading: false, info: null, needLogin: false, errMsg: '' },

  onShow() { this.load(); },

  load() {
    if (this.data.loading) return;
    const self = this;
    const patch = { loading: true, needLogin: !wx.getStorageSync('token') };
    if (!this.data.html) patch.html = buildSkeletonHtml();
    this.setData(patch);
    api.getMembership()
      .then(function (info) {
        self.setData({ info: info || null, loading: false, errMsg: '' }, function () { self.render(); });
      })
      .catch(function (err) {
        self.setData({
          info: null,
          loading: false,
          errMsg: (err && err.message) || '会员服务暂不可用'
        }, function () { self.render(); });
      });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const info = this.data.info;

    if (!info) return this.buildEmpty(d, t, e);

    const tier = info.tier || {};
    const next = info.nextTier;
    const growth = num(info.growth);
    const points = num(info.points);
    const spent = Math.max(0, num(info.total_spent));
    const cashRate = num(info.pointsCashRate) || 100;
    const maxRatio = num(info.maxRedeemRatio);

    // ---------- 会员卡 ----------
    const stat = (value, label, lined) => d(
      lined ? 'hero-stat hero-stat-line' : 'hero-stat',
      t('hero-stat-num', value) + t('hero-stat-label', label)
    );

    let progress = '';
    if (next) {
      const base = num(tier.min_growth);
      const target = num(next.min_growth);
      const span = target - base;
      const pct = span > 0 ? Math.min(100, Math.max(0, Math.round(((growth - base) / span) * 100))) : 0;
      const need = Math.max(0, Math.ceil(num(info.growthToNext)));
      progress = d('hero-progress',
        d('hero-progress-row',
          t('hero-progress-text', '还差 ' + fmt(need) + ' 成长值升级「' + esc(next.name) + '」') +
          t('hero-progress-pct', pct + '%')
        ) +
        d('hero-track', d('hero-fill', '', 'width:' + pct + '%;'))
      );
    } else {
      progress = d('hero-progress',
        d('hero-progress-row',
          t('hero-progress-text', '已达最高等级，尊享全部会员权益') +
          t('hero-progress-pct', '100%')
        ) +
        d('hero-track', d('hero-fill', '', 'width:100%;'))
      );
    }

    const hero = d('hero',
      d('hero-hd',
        d('hero-avatar', esc(tier.icon || '👤')) +
        d('hero-hd-main',
          d('hero-name-row',
            t('hero-name', esc(tier.name || '普通会员')) +
            t('hero-chip', 'LV.' + (num(tier.level) || 1))
          ) +
          t('hero-sub', esc(info.username ? ('会员账号 ' + info.username) : 'HENCH MEMBER'))
        )
      ) +
      d('hero-stats',
        stat(fmt(growth), '成长值') +
        stat(fmt(points), '可用积分', true) +
        stat('¥' + fmt(spent), '累计消费', true)
      ) +
      progress
    );

    // ---------- 权益 ----------
    const benefit = (icon, val, label, last) => d(last ? 'benefit benefit-last' : 'benefit',
      t('benefit-icon', icon) +
      t('benefit-val', val) +
      t('benefit-label', label)
    );

    const benefits = d('card',
      d('card-hd',
        t('card-title', '我的权益') +
        t('card-hint', '当前等级专属')
      ) +
      d('benefit-grid',
        benefit('🏷️', discountText(tier.discount_rate), '会员折扣') +
        benefit('✨', rateText(tier.points_rate), '积分倍率') +
        benefit('💰', cashRate + '分', '抵 1 元现金', true)
      )
    );

    // ---------- 等级阶梯 ----------
    const tiers = info.tiers || [];
    const rows = tiers.map(function (tr, i) {
      const cur = num(tr.level) === num(tier.level);
      const row = d(cur ? 'tier tier-cur' : 'tier',
        d(cur ? 'tier-emblem tier-emblem-cur' : 'tier-emblem', esc(tr.icon || '👤')) +
        d('tier-main',
          d('tier-name-row',
            t(cur ? 'tier-name tier-name-cur' : 'tier-name', esc(tr.name)) +
            (cur ? t('tier-now', '当前') : '')
          ) +
          t('tier-benefit', esc(tr.benefits || '—'))
        ) +
        d('tier-right',
          t('tier-discount', discountText(tr.discount_rate)) +
          t('tier-threshold', num(tr.min_growth) > 0 ? ('满 ' + fmt(tr.min_growth) + ' 成长值') : '注册即享')
        )
      );
      return (i > 0 ? d('divider') : '') + row;
    }).join('');

    const ladder = d('card',
      d('card-hd',
        t('card-title', '会员等级') +
        t('card-hint', '共 ' + tiers.length + ' 个等级')
      ) +
      rows
    );

    // ---------- 规则说明 ----------
    const note = d('note',
      t('note-line', '· 消费 1 元累计 1 成长值，等级越高积分倍率越高') +
      t('note-line', '· ' + cashRate + ' 积分可抵 1 元现金' +
        (maxRatio > 0 ? ('，单笔最高抵扣订单金额的 ' + Math.round(maxRatio * 100) + '%') : '') +
        '，下单时可在结算页使用') +
      t('note-line', '· 等级与权益由品牌统一运营，最终解释权归 HENCH 所有')
    );

    return d('page', hero + benefits + ladder + note);
  },

  // 兼容旧调用：骨架实际由模块级 buildSkeletonHtml 生成
  buildSkeleton() {
    return buildSkeletonHtml();
  },

  buildEmpty(d, t, e) {
    if (this.data.needLogin) {
      return d('page', d('empty-card',
        d('empty-badge', '🪪') +
        t('empty-title', '登录后查看会员中心') +
        t('empty-desc', '登录即可查看会员等级、成长值、积分与专属权益') +
        e('a', 'empty-btn', '立即登录', '', { href: '/pages/login/login' })
      ));
    }
    return d('page', d('empty-card',
      d('empty-badge', '🪪') +
      t('empty-title', '会员信息加载失败') +
      t('empty-desc', esc(this.data.errMsg || '请稍后重试，或检查网络连接'))
    ));
  }
});
