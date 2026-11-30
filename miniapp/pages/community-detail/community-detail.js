const api = require('../../utils/api');

// UGC 社区 · 晒单详情：正文 + 配图 + 点赞 + 评论

function absUrl(u) {
  return api.absoluteUrl(u);
}

Page({
  data: {
    id: '',
    post: null,
    imageUrls: [],
    comments: [],
    input: '',
    submitting: false,
    mine: false
  },

  onLoad(options) {
    const id = (options && options.id) || '';
    this.setData({ id: id });
    this.loadPost();
    this.loadComments();
  },

  onShow() {
    if (this.data.id) this.loadComments();
  },

  loadPost() {
    const self = this;
    api.getCommunityPost(this.data.id)
      .then((post) => {
        const username = ((wx.getStorageSync('user') || {}).username) || '';
        self.setData({
          post: post,
          imageUrls: ((post && post.images) || []).map(absUrl),
          mine: !!(username && post && post.author === username)
        });
        if (post && post.title) wx.setNavigationBarTitle({ title: post.title.slice(0, 12) });
      })
      .catch(() => {
        wx.showToast({ title: '内容不存在', icon: 'none' });
      });
  },

  loadComments() {
    const self = this;
    api.listCommunityComments(this.data.id, 100)
      .then((list) => { self.setData({ comments: list || [] }); })
      .catch(() => { self.setData({ comments: [] }); });
  },

  onInput(e) { this.setData({ input: (e.detail.value || '').slice(0, 500) }); },

  onLike() {
    const post = this.data.post;
    if (!post) return;
    const self = this;
    this.setData({
      post: Object.assign({}, post, {
        liked: !post.liked,
        like_count: Math.max(0, (post.like_count || 0) + (post.liked ? -1 : 1))
      })
    });
    api.toggleCommunityLike(post.id)
      .then((res) => {
        if (!res) return;
        self.setData({
          post: Object.assign({}, self.data.post, {
            liked: !!res.liked,
            like_count: res.like_count != null ? res.like_count : self.data.post.like_count
          })
        });
      })
      .catch(() => {
        wx.showToast({ title: '需要先登录', icon: 'none' });
        self.loadPost();
      });
  },

  onOpenProduct() {
    const pid = this.data.post && this.data.post.pid;
    if (!pid) return;
    wx.navigateTo({ url: '/pages/product-detail/product-detail?id=' + encodeURIComponent(pid) });
  },

  onSubmitComment() {
    const content = (this.data.input || '').trim();
    if (!content) {
      wx.showToast({ title: '请输入评论内容', icon: 'none' });
      return;
    }
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    const self = this;
    api.addCommunityComment(this.data.id, { content: content })
      .then(() => {
        self.setData({ input: '', submitting: false });
        wx.showToast({ title: '评论成功', icon: 'success' });
        self.loadComments();
        self.loadPost();
      })
      .catch((err) => {
        self.setData({ submitting: false });
        wx.showToast({ title: (err && err.message) || '评论失败', icon: 'none' });
      });
  },

  onDeleteComment(e) {
    const cid = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!cid) return;
    const self = this;
    wx.showModal({
      title: '删除评论',
      content: '确定删除这条评论吗？',
      success(res) {
        if (!res.confirm) return;
        api.deleteCommunityComment(cid)
          .then(() => { wx.showToast({ title: '已删除', icon: 'success' }); self.loadComments(); })
          .catch((err) => wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' }));
      }
    });
  },

  onDeletePost() {
    const self = this;
    wx.showModal({
      title: '删除晒单',
      content: '确定删除这条内容吗？',
      success(res) {
        if (!res.confirm) return;
        api.deleteCommunityPost(self.data.id)
          .then(() => {
            wx.showToast({ title: '已删除', icon: 'success' });
            setTimeout(function () { wx.navigateBack(); }, 600);
          })
          .catch((err) => wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' }));
      }
    });
  }
});
