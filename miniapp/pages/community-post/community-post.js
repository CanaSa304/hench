const api = require('../../utils/api');
const products = require('../../utils/products.js');

// UGC 社区 · 发布晒单：文字 + 图片 + 话题 + 关联商品（原声 wxml 交互，便于图片选择与输入）

function absUrl(u) {
  return api.absoluteUrl(u);
}

Page({
  data: {
    title: '',
    content: '',
    images: [],        // 提交用的相对路径
    imageUrls: [],     // 预览用的绝对地址
    topicOptions: [],  // 热门话题
    topics: [],
    customTopic: '',
    products: [],
    pid: '',
    productName: '',
    rating: 0,
    submitting: false
  },

  onLoad() {
    this.loadTopics();
    const list = products.getProducts() || [];
    this.setData({
      products: list.map(function (p) { return { id: p.id, name: p.name }; }).slice(0, 20)
    });
  },

  loadTopics() {
    const self = this;
    api.getCommunityTopics()
      .then((list) => {
        self.setData({
          topicOptions: (list || []).map(function (t) {
            return { name: t.name, selected: self.data.topics.indexOf(t.name) >= 0 };
          })
        });
      })
      .catch(() => {});
  },

  // 同步话题选中态（WXML 不支持在模板里调用 indexOf，故在 JS 中维护 selected）
  syncTopics(topics) {
    const options = this.data.topicOptions.map(function (o) {
      return { name: o.name, selected: topics.indexOf(o.name) >= 0 };
    });
    this.setData({ topics: topics, topicOptions: options });
  },

  onInput(e) { this.setData({ content: (e.detail.value || '').slice(0, 2000) }); },

  onTitle(e) { this.setData({ title: (e.detail.value || '').slice(0, 60) }); },

  onCustomTopic(e) { this.setData({ customTopic: (e.detail.value || '').slice(0, 20) }); },

  // 选择图片：压缩后转 base64 上传到社区服务（/uploads 静态目录）
  onChooseImage() {
    const left = 9 - this.data.images.length;
    if (left <= 0) {
      wx.showToast({ title: '最多 9 张', icon: 'none' });
      return;
    }
    const self = this;
    wx.chooseMedia({
      count: left,
      mediaType: ['image'],
      sizeType: ['compressed'],
      success(res) {
        const files = (res.tempFiles || []).slice(0, left);
        if (!files.length) return;
        wx.showLoading({ title: '上传中' });
        const tasks = files.map(function (f) {
          return new Promise(function (resolve) {
            const fs = wx.getFileSystemManager();
            fs.readFile({
              filePath: f.tempFilePath,
              encoding: 'base64',
              success(r) {
                api.uploadCommunityImage({
                  data: r.data,
                  filename: (f.tempFilePath || '').split('/').pop() || 'image.jpg'
                })
                  .then((up) => resolve((up && up.url) || ''))
                  .catch(() => resolve(''));
              },
              fail() { resolve(''); }
            });
          });
        });
        Promise.all(tasks)
          .then((urls) => {
            wx.hideLoading();
            const okUrls = urls.filter(Boolean);
            if (!okUrls.length) {
              wx.showToast({ title: '图片上传失败', icon: 'none' });
              return;
            }
            const images = self.data.images.concat(okUrls);
            self.setData({ images: images, imageUrls: images.map(absUrl) });
          })
          .catch(() => { wx.hideLoading(); });
      }
    });
  },

  onPreview(e) {
    const index = Number((e.currentTarget.dataset && e.currentTarget.dataset.index) || 0);
    wx.previewImage({ current: this.data.imageUrls[index], urls: this.data.imageUrls });
  },

  onRemoveImage(e) {
    const index = Number((e.currentTarget.dataset && e.currentTarget.dataset.index) || 0);
    const images = this.data.images.slice();
    images.splice(index, 1);
    this.setData({ images: images, imageUrls: images.map(absUrl) });
  },

  onToggleTopic(e) {
    const name = (e.currentTarget.dataset && e.currentTarget.dataset.name) || '';
    if (!name) return;
    const topics = this.data.topics.slice();
    const at = topics.indexOf(name);
    if (at >= 0) {
      topics.splice(at, 1);
    } else {
      if (topics.length >= 5) {
        wx.showToast({ title: '最多 5 个话题', icon: 'none' });
        return;
      }
      topics.push(name);
    }
    this.syncTopics(topics);
  },

  onAddTopic() {
    const name = (this.data.customTopic || '').trim();
    if (!name) return;
    const topics = this.data.topics.slice();
    if (topics.indexOf(name) >= 0) {
      this.setData({ customTopic: '' });
      return;
    }
    if (topics.length >= 5) {
      wx.showToast({ title: '最多 5 个话题', icon: 'none' });
      return;
    }
    topics.push(name);
    this.syncTopics(topics);
    this.setData({ customTopic: '' });
  },

  onRemoveTopic(e) {
    const name = (e.currentTarget.dataset && e.currentTarget.dataset.name) || '';
    this.syncTopics(this.data.topics.filter(function (t) { return t !== name; }));
  },

  // 关联商品（底部弹层选择）
  onPickProduct() {
    const self = this;
    const items = ['不关联商品'].concat(this.data.products.map(function (p) { return p.name; }));
    wx.showActionSheet({
      itemList: items.slice(0, 6),
      success(res) {
        const index = res.tapIndex;
        if (index === 0) {
          self.setData({ pid: '', productName: '', rating: 0 });
          return;
        }
        const p = self.data.products[index - 1];
        if (p) self.setData({ pid: p.id, productName: p.name, rating: 5 });
      },
      fail() {}
    });
  },

  onRate(e) {
    const v = Number((e.currentTarget.dataset && e.currentTarget.dataset.v) || 0);
    this.setData({ rating: v });
  },

  onSubmit() {
    const content = (this.data.content || '').trim();
    if (!content) {
      wx.showToast({ title: '请先写点什么', icon: 'none' });
      return;
    }
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    wx.showLoading({ title: '发布中' });
    const self = this;
    api.createCommunityPost({
      title: (this.data.title || '').trim(),
      content: content,
      images: this.data.images,
      topics: this.data.topics,
      pid: this.data.pid,
      product_name: this.data.productName,
      rating: this.data.rating || 0
    })
      .then(() => {
        wx.hideLoading();
        self.setData({ submitting: false });
        wx.showToast({ title: '发布成功', icon: 'success' });
        setTimeout(function () { wx.navigateBack(); }, 600);
      })
      .catch((err) => {
        wx.hideLoading();
        self.setData({ submitting: false });
        wx.showToast({ title: (err && err.message) || '发布失败', icon: 'none' });
      });
  }
});
