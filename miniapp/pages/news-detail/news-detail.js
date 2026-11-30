const { createRenderer } = require('../../utils/rich.js');
const newsData = require('../../utils/news.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 12px 16px calc(env(safe-area-inset-bottom) + 20px);
}
.hero {
  background: var(--md-surface);
  border: none;
  border-radius: var(--md-radius-lg);
  overflow: hidden;
  box-shadow: var(--md-elev-1);
}
.hero-bar {
  height: 5px;
  background: var(--md-primary);
}
.hero-inner { padding: 24px 20px 22px; }
.hero-top {
  display: flex;
  align-items: center;
  margin-bottom: 14px;
}
.hero-emoji { font-size: 30px; margin-right: 10px; color: #000000; }
.hero-cat {
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.5px;
  color: #000000;
  background: rgba(248, 245, 236, 0.12);
  padding: 4px 9px;
  border-radius: var(--md-radius-pill);
}
.hero-title {
  display: block;
  font-size: 22px;
  font-weight: 500;
  color: #000000;
  line-height: 1.2;
  letter-spacing: -0.5px;
  margin-bottom: 11px;
}
.hero-meta {
  display: flex;
  align-items: center;
  font-size: 12px;
  color: #000000;
  letter-spacing: 0.5px;
}
.meta-dot { margin: 0 6px; color: #000000; }
.body {
  background: var(--md-surface);
  margin-top: 12px;
  border: none;
  border-radius: var(--md-radius-lg);
  padding: 22px 20px 20px;
  box-shadow: var(--md-elev-1);
}
.lead {
  font-size: 15px;
  font-weight: 500;
  color: #000000;
  line-height: 1.7;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--md-divider);
}
.paras { padding-top: 16px; }
.para {
  font-size: 15px;
  color: #000000;
  line-height: 1.95;
  margin-bottom: 15px;
  text-align: justify;
}
.divider {
  height: 1px;
  background: var(--md-divider);
  margin: 8px 0 18px;
}
.feedback { display: flex; gap: 12px; }
.fb-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 46px;
  border-radius: var(--md-radius);
  border: 1px solid var(--md-primary);
  background: transparent;
  color: #000000;
  font-size: 14px;
  font-weight: 500;
}
.fb-icon { font-size: 16px; margin-right: 6px; }
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 80px 0;
}
.empty-emoji { font-size: 48px; margin-bottom: 12px; }
.empty-text { font-size: 14px; color: #000000; }
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    news: null,
    liked: false,
    likeCount: 0
  },

  onLoad(options) {
    const ec = this.getOpenerEventChannel && this.getOpenerEventChannel();
    if (ec && ec.on) {
      ec.on('newsData', (item) => {
        this.applyNews(item);
      });
    }
    if ((!ec || !ec.on) && options && options.id) {
      this.applyNews(newsData.getNewsById(options.id));
    }
  },

  applyNews(item) {
    if (!item) {
      this.setData({ html: this.buildEmpty() });
      return;
    }
    const likeCount = 128 + (item.id.charCodeAt(1) % 40);
    this.setData({ html: this.buildHtml(item, false, likeCount) });
    wx.setNavigationBarTitle({ title: item.cat || '新闻详情' });
  },

  buildHtml(news, liked, likeCount) {
    const { d, t } = rich;
    const fbNormal = 'flex:1;display:flex;align-items:center;justify-content:center;height:46px;border-radius:var(--md-radius);border:1px solid var(--md-primary);background:transparent;color:#000000;font-size:14px;font-weight:500;';
    const fbActive = 'flex:1;display:flex;align-items:center;justify-content:center;height:46px;border-radius:var(--md-radius);border:1px solid var(--md-primary);background:var(--md-primary);color:#000000;font-size:14px;font-weight:500;';
    const likeStyle = liked ? fbActive : fbNormal;

    const hero = d('hero',
      d('hero-bar') +
      d('hero-inner',
        d('hero-top',
          t('hero-emoji', news.emoji) + t('hero-cat', news.cat)
        ) +
        t('hero-title', news.title) +
        d('hero-meta',
          t('', news.date) + t('meta-dot', '·') + t('', news.source)
        )
      )
    );

    const body = d('body',
      t('lead', news.desc) +
      d('paras',
        news.content.map(function (para) {
          return d('para', para);
        }).join('')
      ) +
      d('divider') +
      d('feedback',
        "<div style='" + likeStyle + "'>" +
          "<span style='font-size:16px;margin-right:6px;'>" + (liked ? '♥' : '♡') + "</span>" +
          "<span style='font-size:14px;'>" + likeCount + "</span>" +
        "</div>" +
        "<div style='" + fbNormal + "'>" +
          "<span style='font-size:16px;margin-right:6px;'>↗</span>" +
          "<span style='font-size:14px;'>分享</span>" +
        "</div>"
      )
    );

    return d('page', hero + body);
  },

  buildEmpty() {
    const { d, t } = rich;
    return d('page',
      d('empty',
        t('empty-emoji', '🔍') + t('empty-text', '未找到该新闻内容')
      )
    );
  }
});
