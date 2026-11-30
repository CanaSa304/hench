const address = require('../../utils/address.js');
const api = require('../../utils/api');

// 输入停止后多久触发自动保存
const AUTO_SAVE_DELAY = 500;

function regionToPCA(region) {
  const parts = (region || '').trim().split(/\s+/);
  return { province: parts[0] || '', city: parts[1] || '', district: parts[2] || '' };
}

Page({
  data: {
    editId: '',
    mode: '',
    form: { name: '', phone: '', region: '', detail: '' },
    isDefault: false,
    saveTip: '',
    saveState: ''
  },

  onLoad(options) {
    this._timer = null;
    this._saving = false;
    this._dirty = false;
    this._localId = '';
    this._backendId = '';

    const mode = (options && options.mode) || '';
    this.setData({ mode: mode });
    const id = (options && options.id) || '';
    let item = null;
    // 优先使用列表页通过全局传入的地址对象（支持编辑后端地址）
    try {
      const app = getApp();
      const ed = app && app.globalData && app.globalData.editingAddress;
      if (ed && String(ed.id) === String(id)) item = ed;
    } catch (e) {}
    if (!item && id) {
      item = address.getList().find(function (a) { return String(a.id) === String(id); });
    }
    if (item) {
      if (String(item.id).indexOf('addr_') === 0) this._localId = String(item.id);
      else this._backendId = String(item.id);
      this.setData({
        editId: item.id,
        form: {
          name: item.name || '',
          phone: item.phone || '',
          region: item.region || [item.province, item.city, item.district].filter(Boolean).join(' '),
          detail: item.detail || ''
        },
        isDefault: !!item.isDefault
      });
    }
  },

  onName(e) { this.setData({ 'form.name': e.detail.value }); this.scheduleAutoSave(); },
  onPhone(e) { this.setData({ 'form.phone': e.detail.value }); this.scheduleAutoSave(); },
  onRegion(e) { this.setData({ 'form.region': e.detail.value }); this.scheduleAutoSave(); },
  onDetail(e) { this.setData({ 'form.detail': e.detail.value }); this.scheduleAutoSave(); },
  onToggleDefault(e) { this.setData({ isDefault: e.detail.value }); this.scheduleAutoSave(); },

  buildPayload() {
    const f = this.data.form;
    const pca = regionToPCA(f.region.trim());
    return {
      name: f.name.trim(),
      phone: f.phone.trim(),
      province: pca.province,
      city: pca.city,
      district: pca.district,
      detail: f.detail.trim(),
      isDefault: this.data.isDefault
    };
  },

  isFormValid() {
    const f = this.data.form;
    return !!f.name.trim() &&
      /^1\d{10}$/.test(f.phone.trim()) &&
      !!f.region.trim() &&
      !!f.detail.trim();
  },

  hasInput() {
    const f = this.data.form;
    return !!(f.name.trim() || f.phone.trim() || f.region.trim() || f.detail.trim());
  },

  scheduleAutoSave() {
    if (this._timer) clearTimeout(this._timer);
    const self = this;
    this._timer = setTimeout(function () {
      self._timer = null;
      self.autoSave();
    }, AUTO_SAVE_DELAY);
    if (!this.isFormValid()) {
      this.setData({ saveState: 'hint', saveTip: this.hasInput() ? '填写完整后自动保存' : '' });
    }
  },

  autoSave() {
    if (!this.isFormValid()) {
      this.setData({ saveState: 'hint', saveTip: this.hasInput() ? '填写完整后自动保存' : '' });
      return;
    }
    if (this._saving) { this._dirty = true; return; }

    this._saving = true;
    this._dirty = false;
    this.setData({ saveState: 'saving', saveTip: '正在保存…' });

    const payload = this.buildPayload();
    this.persistLocal(payload);

    const self = this;
    const finish = function (tip) {
      self._saving = false;
      self.setData({ saveState: 'done', saveTip: tip || '已自动保存' });
      if (self._dirty || self._timer) {
        self._dirty = false;
        if (self._timer) { clearTimeout(self._timer); self._timer = null; }
        self.autoSave();
      }
    };

    this.syncBackend(payload).then(function () {
      finish('已自动保存');
    }, function () {
      finish('已保存到本地');
    });
  },

  // 本地留档：保证离开页面后数据不丢
  persistLocal(payload) {
    const patch = Object.assign({}, payload, { region: this.data.form.region.trim() });
    const id = this._localId || this._backendId;
    if (id) {
      // 本地没有这条后端地址的记录时也补写一条，
      // 否则改名结果只落在服务端，本地缓存仍是旧姓名，离线/请求失败时列表会显示旧值
      address.upsert(Object.assign({ id: id }, patch));
    } else {
      const item = address.add(patch);
      this._localId = item.id;
      this.setData({ editId: item.id });
    }
    if (payload.isDefault && id) address.setDefault(id);
  },

  syncBackend(payload) {
    const self = this;
    if (this._backendId) return api.updateAddress(this._backendId, payload);
    return api.addAddress(payload).then(function (saved) {
      if (saved && saved.id != null) {
        const newId = String(saved.id);
        self._backendId = newId;
        if (self._localId) {
          address.update(self._localId, { id: newId });
          self._localId = newId;
          self.setData({ editId: newId });
        }
      }
    });
  },

  // 页面隐藏/返回时立即落地未保存的改动
  flushAutoSave() {
    const pending = !!(this._timer || this._dirty);
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (!pending || !this.isFormValid()) return;

    const payload = this.buildPayload();
    this.persistLocal(payload);
    // 已有请求在途时不再触发新增，避免后端产生重复地址
    if (this._saving) return;

    this._saving = true;
    const self = this;
    this.syncBackend(payload).then(function () {
      self._saving = false;
    }, function () {
      self._saving = false;
    });
  },

  onHide() { this.flushAutoSave(); },

  onUnload() {
    this.flushAutoSave();
    try { getApp().globalData.editingAddress = null; } catch (e) {}
  }
});
