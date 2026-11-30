const { createRenderer } = require('../../utils/rich.js');
const api = require('../../utils/api.js');

// 该页原 WXSS（转为内联样式，rich-text 不识别外部 class）
const PAGE_WXSS = `
.page {
  min-height: 100vh;
  box-sizing: border-box;
  background: var(--md-bg);
  padding: 0 0 calc(30px + env(safe-area-inset-bottom));
}
.head { padding: 22px 16px 6px; }
.title { font-size: 22px; font-weight: 500; color: #000000; letter-spacing: -0.5px; }
.subtitle { font-size: 13px; color: #000000; margin-top: 4px; }
.card {
  background: var(--md-surface);
  margin: 12px 16px;
  border: none;
  border-radius: var(--md-radius);
  padding: 6px 14px 14px;
  box-shadow: var(--md-elev-1);
}
.form-row { display: flex; align-items: center; justify-content: space-between; padding: 10px 0; }
.form-row.col { flex-direction: column; align-items: stretch; }
.form-row.col .label { margin-bottom: 6px; }
.label { font-size: 15px; font-weight: 500; color: #000000; }
.field {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  background: var(--md-surface-2);
  border: none;
  border-radius: var(--md-radius);
  font-size: 14px;
  color: #000000;
}
.field-ph { color: #000000; }
.picker-field { display: flex; align-items: center; justify-content: space-between; width: 100%; }
.picker-arrow { color: #000000; font-size: 14px; }
.btn-save {
  margin-top: 14px;
  width: 100%;
  background: var(--md-primary);
  color: #000000;
  font-size: 15px;
  font-weight: 500;
  border: none;
  border-radius: var(--md-radius);
  line-height: 2.8;
  text-align: center;
  box-shadow: var(--md-elev-1);
}
.tip { font-size: 12px; color: #000000; margin-top: 9px; line-height: 1.5; padding: 0 16px; }
`;

const rich = createRenderer(PAGE_WXSS);

Page({
  onHtmlTap(e) { require('../../utils/htmlTap.js').handle(e, this); },

  data: {
    html: '',
    uuidInput: '',
    roles: ['客服', '运营', '内容审核', '普通成员'],
    roleIndex: 0,
    note: '',
    submitting: false
  },

  onUuid(e) { this.setData({ uuidInput: e.detail }, () => this.render()); },
  onRoleChange(e) { this.setData({ roleIndex: Number(e.detail.value) }, () => this.render()); },
  onNote(e) { this.setData({ note: e.detail }, () => this.render()); },
  onSubmit() {
    const roles = this.data.roles;
    wx.showModal({
      title: '用户 UUID',
      editable: true,
      placeholderText: '请输入要标记的用户 UUID',
      content: this.data.uuidInput || '',
      success: (res) => {
        if (!res.confirm) return;
        const uuid = (res.content || '').trim();
        if (!uuid) { wx.showToast({ title: 'UUID 不能为空', icon: 'none' }); return; }
        wx.showActionSheet({
          itemList: roles,
          success: (r) => {
            const role = roles[r.tapIndex];
            wx.showModal({
              title: '备注（选填）',
              editable: true,
              placeholderText: '备注信息',
              content: this.data.note || '',
              success: (res2) => {
                if (!res2.confirm) return;
                const note = (res2.content || '').trim();
                wx.showLoading({ title: '提交中' });
                api.addMember({ uuid: uuid, role: role, note: note })
                  .then(() => {
                    wx.hideLoading();
                    wx.showToast({ title: '添加成功', icon: 'success' });
                    setTimeout(() => wx.navigateBack(), 600);
                  })
                  .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '提交失败', icon: 'none' }); });
              }
            });
          }
        });
      }
    });
  },

  render() { this.setData({ html: this.buildHtml() }); },

  buildHtml() {
    const { d, t, e } = rich;
    const head = d('head', d('title', '添加成员') + t('subtitle', '输入用户 UUID，并为其标记身份'));

    const uuidField = this.data.uuidInput
      ? t('field', this.data.uuidInput)
      : t('field field-ph', '请输入要标记的用户 UUID');

    const roleField = e('div', 'picker-field',
      t('field', this.data.roles[this.data.roleIndex]) + t('picker-arrow', '▾')
    );

    const noteField = this.data.note
      ? t('field', this.data.note)
      : t('field field-ph', '备注信息');

    const card = d('card',
      d('form-row col', d('label', '用户 UUID') + uuidField) +
      d('form-row col', d('label', '身份') + roleField) +
      d('form-row col', d('label', '备注（选填）') + noteField)
    );

    const saveBtn = e('a', 'btn-save', '确认添加', '', { href: 'action:onSubmit' });
    const tip = t('tip', '标识为「客服」的用户将获得对应身份。UUID 可在「我的」页面长按复制。');

    return d('page', head + card + saveBtn + tip);
  }
});
