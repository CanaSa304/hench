Page({
  go(e) {
    const page = e.currentTarget.dataset.page;
    if (!page) return;
    wx.navigateTo({ url: '/pages/' + page + '/' + page });
  }
});
