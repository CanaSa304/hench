const api = require('../../utils/api');

Page({
  data: {
    rooms: [],
    selectedId: 0,
    products: [],
    loading: true,
    statusText: { live: '直播中', upcoming: '预告', ended: '回放' }
  },

  onShow() { this.load(); },

  load() {
    this.setData({ loading: true });
    api.getLiveRooms()
      .then((list) => this.setData({ rooms: list || [], loading: false }))
      .catch(() => this.setData({ rooms: [], loading: false }));
  },

  _needLogin() {
    const token = wx.getStorageSync('token') || '';
    if (!token) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      return false;
    }
    return true;
  },

  onRoom(e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.selectedId === id) {
      this.setData({ selectedId: 0, products: [] });
      return;
    }
    this.setData({ selectedId: id, products: [] });
    api.getLiveRoom(id)
      .then((res) => this.setData({ products: (res && res.products) || [] }))
      .catch(() => this.setData({ products: [] }));
    // 进入直播间（直播中累加观看人数）
    if (this._needLogin()) {
      api.liveEnter(id).then((room) => {
        if (room) {
          const rooms = this.data.rooms.map((r) => r.id === id ? Object.assign({}, r, { viewers: room.viewers }) : r);
          this.setData({ rooms: rooms });
        }
      }).catch(() => {});
    }
  },

  onLeave(e) {
    const id = e.currentTarget.dataset.id;
    if (!this._needLogin()) return;
    api.liveLeave(id).then((room) => {
      if (room) {
        const rooms = this.data.rooms.map((r) => r.id === id ? Object.assign({}, r, { viewers: room.viewers }) : r);
        this.setData({ rooms: rooms });
      }
    }).catch(() => {});
  },

  noop() {}
});
