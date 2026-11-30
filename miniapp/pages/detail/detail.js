const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  display: flex;
  flex-direction: column;
}
.page-scroll {
  flex: 1;
  box-sizing: border-box;
  padding: 12px 16px 4px;
}
.action-bar {
  flex: none;
  box-sizing: border-box;
  padding: 8px 16px calc(env(safe-area-inset-bottom) + 8px);
  background: var(--md-surface);
  box-shadow: 0 -1px 4px rgba(0,0,0,0.10), 0 -2px 8px rgba(0,0,0,0.08);
}
.service-btn {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  height: 48px;
  border-radius: var(--md-radius);
  background: var(--md-primary);
  color: #000000;
  font-size: 16px;
  font-weight: 500;
  letter-spacing: 1px;
  line-height: 1;
  border: none;
  box-shadow: var(--md-elev-1);
}
.service-icon { font-size: 18px; margin-right: 6px; }
.service-text { font-size: 16px; }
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
.hero-inner {
  padding: 24px 20px 22px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.hero-emoji {
  font-size: 40px;
  margin-bottom: 12px;
  color: #000000;
}
.hero-title {
  font-size: 22px;
  font-weight: 500;
  color: #000000;
  line-height: 1.2;
  letter-spacing: -0.5px;
}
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
    detail: null
  },

  onLoad() {
    const ec = this.getOpenerEventChannel && this.getOpenerEventChannel();
    if (ec && ec.on) {
      ec.on('detailData', (detail) => {
        if (!detail) return;
        this.setData({ html: this.buildHtml(detail) });
        wx.setNavigationBarTitle({ title: detail.title || '详情' });
      });
    }
  },

  // 联系客服（通过 a 链接的 action:onContactService 伪协议触发）
  onContactService() {
    const token = wx.getStorageSync('token') || '';
    if (!token) {
      wx.showModal({
        title: '提示',
        content: '请先登录后再联系客服',
        confirmText: '去登录',
        cancelText: '取消',
        success: res => {
          if (res.confirm) wx.navigateTo({ url: '/pages/login/login' });
        }
      });
      return;
    }
    const title = (this.data.detail && this.data.detail.title) || '详情';
    wx.showLoading({ title: '创建会话中' });
    api.createContact({ kind: 'service' })
      .then(chat => {
        return api.getMessages(chat.id, 1).then(list => {
          if (!list || list.length === 0) {
            return api.sendMessage(
              chat.id,
              '您好，我在《' + title + '》页面，想咨询一下相关问题。',
              'self'
            ).catch(() => ({}));
          }
          return {};
        }).then(() => chat).catch(() => chat);
      })
      .then(chat => {
        wx.hideLoading();
        wx.navigateTo({
          url: '/pages/chat/chat?id=' + chat.id + '&name=' + encodeURIComponent(chat.name || '客服')
        });
      })
      .catch(err => {
        wx.hideLoading();
        wx.showToast({ title: err.message || '操作失败', icon: 'none' });
      });
  },

  buildHtml(detail) {
    const { d, t, e } = rich;
    if (!detail) {
      return d('page',
        d('page-scroll',
          d('empty',
            t('empty-emoji', '🔍') + t('empty-text', '未找到该详情内容')
          )
        )
      );
    }

    const hero = d('hero',
      d('hero-bar') +
      d('hero-inner',
        t('hero-emoji', detail.icon) + t('hero-title', detail.title)
      )
    );

    const body = d('body',
      t('lead', detail.lead) +
      d('paras',
        detail.paragraphs.map(function (para) {
          return d('para', para);
        }).join('')
      )
    );

    const actionBar = d('action-bar',
      e('a', 'service-btn',
        t('service-icon', '💬') + t('service-text', '联系客服'),
        '',
        { href: 'action:onContactService' }
      )
    );

    return d('page', d('page-scroll', hero + body) + actionBar);
  }
});
