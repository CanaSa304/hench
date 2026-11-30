/* HENCH 运营后台 · 单页控制台
 * 通过网关（与页面同源）调用各微服务管理员接口。
 */
(function () {
  "use strict";

  // --------------------- 内容保护：屏蔽文本选中 / 右键菜单 ---------------------
  // 样式里已用 user-select 关掉选中，这里再兜底拦一次原生行为（含拖拽图片），
  // 同时放行输入类控件，保证账号、密码、搜索框、表单可正常操作。
  (function guardContent() {
    var EDITABLE = "input, textarea, select, [contenteditable='true']";

    function isEditable(target) {
      return !!(target && target.closest && target.closest(EDITABLE));
    }

    function blockWhenNotEditable(type) {
      document.addEventListener(type, function (e) {
        if (!isEditable(e.target)) e.preventDefault();
      }, true);
    }

    blockWhenNotEditable("contextmenu");
    blockWhenNotEditable("selectstart");
    blockWhenNotEditable("dragstart");
  })();

  var state = {
    token: localStorage.getItem("hench_admin_token") || "",
    user: null, // {username, uuid, nickname}
    tab: "overview",
    pages: { products: 1, orders: 1, coupons: 1, reviews: 1, community: 1, users: 1, members: 1 },
    filters: {
      products: { keyword: "", category: "", featured: "", brand: "", sort: "default" },
      orders: { status: "", keyword: "", start: "", end: "", preset: "" },
      stock: { level: "", keyword: "" },
      coupons: { keyword: "", active: "", sort: "default" },
      reviews: { rating: "", keyword: "", replied: "" },
      community: { sort: "latest", status: "", keyword: "", topic: "" },
      members: { keyword: "" },
      users: { keyword: "", role: "" },
      distribution: { status: "", keyword: "" },
      live: { status: "" },
      reports: { range: "30" },
      recommend: { pid: "" },
    },
    orderView: "list",
    marketingView: "seckill",
    staffView: "admins",
    recommendView: "hot",
    trendDays: 7,
    systemAuto: false,
    flagsGroups: [],
    flagsDirty: false,
    meta: null,
    master: null,
    pendingRefund: 0,
  };

  var STATUS_LABEL = {
    pending: "待支付", paid: "待发货", shipped: "待收货",
    completed: "已完成", cancelled: "已取消",
  };
  var REFUND_LABEL = {
    pending: "待处理", approved: "已同意", rejected: "已拒绝", done: "已完成",
  };
  var CATEGORY_LABEL = { material: "材料优选", tech: "技术服务" };

  // ----------------------------- 基础工具 -----------------------------
  // 登录态可能在会话中途失效（同一账号在其它端登录会重新签发 token），
  // 这里对失效响应统一「静默续登 + 重试一次」，避免刷新页面后又要手动登录。
  function needRelogin(res) {
    if (!res) return false;
    var d = res.data || {};
    if (res.status === 401 || d.code === 401) return true;
    // 各微服务对失效 token 一律返回 403「无权限（需管理员）」
    if (res.status === 403 || d.code === 403) return /登录|无权限|token/i.test(d.message || "");
    return false;
  }

  function api(path, opts) {
    opts = opts || {};
    var fetchOpts = Object.assign({}, opts);
    delete fetchOpts.noAuthRetry;
    delete fetchOpts.headers;
    // FormData（视频上传）必须让浏览器自动带上 multipart boundary，不能写死 JSON 头
    var headers = Object.assign(opts.body instanceof FormData ? {} : { "Content-Type": "application/json" }, opts.headers || {});
    if (state.token) headers["Authorization"] = "Bearer " + state.token;
    return fetch(path, Object.assign({ headers: headers }, fetchOpts)).then(function (r) {
      return r.text().then(function (text) {
        var d;
        try { d = JSON.parse(text); } catch (e) { d = { code: -1, message: text || ("HTTP " + r.status) }; }
        return { status: r.status, ok: r.ok, data: d };
      });
    }).then(function (out) {
      if (opts.noAuthRetry || !needRelogin(out)) return out;
      expireSession();
      return out;
    });
  }

  function safeApi(path, opts) {
    return api(path, opts).catch(function () { return null; });
  }

  function dataOf(res, fallback) {
    if (res && res.data && res.data.code === 0 && res.data.data !== undefined) return res.data.data;
    return fallback;
  }
  function arrOf(res) { var d = dataOf(res, null); return Array.isArray(d) ? d : []; }
  function msgOf(res, fallback) {
    return (res && res.data && res.data.message) || fallback || "操作失败";
  }

  function qs(params) {
    var parts = [];
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v === undefined || v === null || v === "") return;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(v));
    });
    return parts.length ? "?" + parts.join("&") : "";
  }

  function toast(msg) {
    var t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.add("hidden"); }, 2400);
  }

  function esc(s) {
    if (s === null || s === undefined) return "";
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function money(n) { return "¥" + (Number(n || 0)).toFixed(2); }
  function fmt(t) { return t ? String(t) : "—"; }
  function pct(a, b) { return b ? Math.min(100, Math.round((a / b) * 100)) : 0; }
  function int(n) { var v = parseInt(n, 10); return isNaN(v) ? 0 : v; }

  // 环比：prev 为 0 时不下结论，避免出现 ∞
  function deltaTag(cur, prev, opts) {
    opts = opts || {};
    cur = Number(cur || 0);
    if (!prev) return '<span class="delta flat">较上期 —</span>';
    var d = ((cur - Number(prev)) / Number(prev)) * 100;
    var up = d >= 0;
    var good = opts.invert ? !up : up;
    return '<span class="delta ' + (Math.abs(d) < 0.05 ? "flat" : (good ? "up" : "down")) + '">' +
      (up ? "▲ " : "▼ ") + Math.abs(d).toFixed(1) + "%</span>";
  }

  // 商品 PID -> 摘要缓存（订单 / 评价 / 库存 / 直播里把 PID 还原成名称）
  var briefCache = {};
  function loadBriefs(pids) {
    var need = [];
    (pids || []).forEach(function (p) {
      p = String(p || "").trim();
      if (p && !briefCache[p] && need.indexOf(p) < 0) need.push(p);
    });
    if (!need.length) return Promise.resolve(briefCache);
    return api("/product/api/products/brief?pids=" + encodeURIComponent(need.slice(0, 100).join(",")))
      .then(function (r) {
        arrOf(r).forEach(function (p) { briefCache[p.pid] = p; });
        return briefCache;
      })
      .catch(function () { return briefCache; });
  }
  function pidLabel(pid) {
    var b = briefCache[String(pid || "")];
    if (!b) return String(pid || "—");
    return (b.emoji ? b.emoji + " " : "") + b.name;
  }
  function pidCell(pid) {
    if (!pid) return '<span class="muted">—</span>';
    var b = briefCache[pid];
    return "<div>" + esc(pidLabel(pid)) + "</div><div class='cell-sub'>" + esc(pid) + "</div>" +
      (b ? "" : "");
  }

  // 批量顺序执行，避免并发写库；返回成功 / 失败计数
  function runBatch(items, fn) {
    var okCount = 0, failCount = 0;
    var chain = Promise.resolve();
    items.forEach(function (item) {
      chain = chain.then(function () {
        return fn(item).then(function (ok) { if (ok) okCount++; else failCount++; })
          .catch(function () { failCount++; });
      });
    });
    return chain.then(function () { return { ok: okCount, fail: failCount }; });
  }

  // 页内跳转（可带上目标子视图 / 筛选条件）
  function gotoTab(tab, extra) {
    extra = extra || {};
    if (extra.orderView) state.orderView = extra.orderView;
    if (extra.marketingView) state.marketingView = extra.marketingView;
    if (extra.staffView) state.staffView = extra.staffView;
    if (extra.recommendView) state.recommendView = extra.recommendView;
    if (extra.productsFilter) {
      state.filters.products = Object.assign({ keyword: "", category: "", featured: "", brand: "", sort: "default" }, extra.productsFilter);
      state.pages.products = 1;
    }
    if (extra.usersFilter) {
      state.filters.users = Object.assign({ keyword: "", role: "" }, extra.usersFilter);
      state.pages.users = 1;
    }
    switchTab(tab);
  }

  function statusTag(status, kind) {
    var cls = kind === "refund" ? "refund-" + status : status;
    var label = kind === "refund" ? (REFUND_LABEL[status] || status) : (STATUS_LABEL[status] || status);
    return '<span class="tag ' + cls + '">' + esc(label) + "</span>";
  }
  function statusLabel(s) { return STATUS_LABEL[s] || s; }
  function onOffTag(on) {
    return on ? '<span class="tag on">启用</span>' : '<span class="tag off">停用</span>';
  }

  function modal(html, wide) {
    var root = document.getElementById("modal-root");
    root.innerHTML = '<div class="modal-mask"><div class="modal' + (wide ? " wide" : "") + '">' + html + "</div></div>";
    root.querySelector(".modal-mask").addEventListener("click", function (e) {
      if (e.target.classList.contains("modal-mask")) closeModal();
    });
    return root;
  }
  function closeModal() { document.getElementById("modal-root").innerHTML = ""; }
  function modalOpen() { return !!document.querySelector(".modal-mask"); }

  function copyText(text) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast("已复制"); }, function () { toast("复制失败"); });
      return;
    }
    var ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); toast("已复制"); } catch (e) { toast("复制失败"); }
    document.body.removeChild(ta);
  }

  function loading(text) { return '<div class="panel loading">' + esc(text || "正在加载…") + "</div>"; }
  function failBox(text) { return '<div class="panel empty">' + esc(text || "数据加载失败，请确认服务已启动。") + "</div>"; }

  function table(headers, rows, emptyText, minWidth) {
    return '<div class="table-scroll"><table' + (minWidth ? ' style="min-width:' + minWidth + 'px"' : "") + "><thead><tr>" +
      headers.map(function (h) { return "<th>" + h + "</th>"; }).join("") + "</tr></thead><tbody>" +
      (rows.length ? rows.join("") : '<tr><td colspan="' + headers.length + '" class="empty">' + esc(emptyText || "暂无数据") + "</td></tr>") +
      "</tbody></table></div>";
  }

  function pageHead(title, actions) {
    return '<div class="page-head"><div class="page-title">' + esc(title) + "</div><div>" + (actions || "") + "</div></div>";
  }

  function downloadCsv(filename, headers, rows) {
    var lines = [headers.join(",")];
    rows.forEach(function (r) {
      lines.push(r.map(function (c) {
        var s = (c === null || c === undefined) ? "" : String(c);
        return '"' + s.replace(/"/g, '""') + '"';
      }).join(","));
    });
    var blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  }

  function todayStamp() {
    var d = new Date();
    return d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
  }

  // ----------------------------- 通用表单弹窗 -----------------------------
  function fieldHtml(f) {
    var id = "f-" + f.key;
    var val = (f.value === undefined || f.value === null) ? "" : f.value;
    if (f.type === "checkbox") {
      return '<div class="field"><label class="check-line"><input type="checkbox" id="' + id + '"' + (f.value ? " checked" : "") +
        "/> " + esc(f.label) + "</label>" + (f.hint ? '<div class="hint">' + esc(f.hint) + "</div>" : "") + "</div>";
    }
    var input;
    if (f.type === "select") {
      input = "<select id=\"" + id + "\">" + (f.options || []).map(function (o) {
        var ov = String(o.value);
        return '<option value="' + esc(ov) + '"' + (String(val) === ov ? " selected" : "") + ">" +
          esc(o.label === undefined ? o.value : o.label) + "</option>";
      }).join("") + "</select>";
    } else if (f.type === "textarea") {
      input = '<textarea id="' + id + '" placeholder="' + esc(f.placeholder || "") + '">' + esc(val) + "</textarea>";
    } else if (f.type === "product") {
      input = '<div class="picker">' +
        '<div class="picker-row"><input id="' + id + '" value="' + esc(val) + '" placeholder="' +
          esc(f.placeholder || "商品 PID") + '" autocomplete="off"/>' +
          '<button type="button" class="mini-btn" data-pick="' + esc(f.key) + '">选择商品</button></div>' +
        '<div class="picker-list hidden" id="' + id + '-list"></div></div>';
    } else {
      var type = f.type === "number" ? "number" : (f.type === "datetime" ? "datetime-local" : (f.type === "date" ? "date" : "text"));
      input = '<input id="' + id + '" type="' + type + '"' + (f.step ? ' step="' + f.step + '"' : "") +
        ' value="' + esc(val) + '" placeholder="' + esc(f.placeholder || "") + '"/>';
    }
    return '<div class="field"><label>' + esc(f.label) + (f.required ? " *" : "") + "</label>" + input +
      (f.hint ? '<div class="hint">' + esc(f.hint) + "</div>" : "") + "</div>";
  }

  function openForm(title, fields, onSave, opts) {
    opts = opts || {};
    var html = "<h3>" + esc(title) + "</h3>";
    fields.forEach(function (f) {
      if (f && f.type === "group") {
        html += '<div class="row">' + f.fields.map(fieldHtml).join("") + "</div>";
      } else {
        html += fieldHtml(f);
      }
    });
    html += '<div class="modal-actions"><button class="btn ghost" id="f-cancel">取消</button>' +
      '<button class="btn" id="f-save">' + esc(opts.saveText || "保存") + "</button></div>";
    modal(html);

    // 商品选择器：按名称 / PID 搜索商品，选中后回填 PID 及联动字段
    var flatFields = [];
    fields.forEach(function (f) {
      if (f && f.type === "group") f.fields.forEach(function (sf) { flatFields.push(sf); });
      else flatFields.push(f);
    });
    flatFields.forEach(function (f) {
      if (!f || f.type !== "product") return;
      var btn = document.querySelector('[data-pick="' + f.key + '"]');
      var listBox = document.getElementById("f-" + f.key + "-list");
      var input = document.getElementById("f-" + f.key);
      if (!btn || !listBox || !input) return;

      function renderList(keyword) {
        var res = listBox.querySelector(".picker-res");
        res.innerHTML = '<div class="muted" style="padding:6px">正在搜索…</div>';
        api("/product/api/products" + qs({ keyword: keyword, limit: 12 })).then(function (r) {
          var items = ((dataOf(r, {}) || {}).list) || [];
          res.innerHTML = items.length ? items.map(function (p) {
            return '<button type="button" class="picker-item" data-item-pid="' + esc(p.pid) + '">' +
              "<span>" + esc((p.emoji ? p.emoji + " " : "") + p.name) + "</span>" +
              '<span class="muted">' + esc(p.pid) + " · " + money(p.price) + " · 库存 " + int(p.stock || 0) + "</span></button>";
          }).join("") : '<div class="muted" style="padding:6px">未找到商品</div>';
          res.querySelectorAll("[data-item-pid]").forEach(function (b2) {
            b2.addEventListener("click", function () {
              var picked = items.filter(function (x) { return x.pid === b2.getAttribute("data-item-pid"); })[0] || {};
              input.value = picked.pid || "";
              Object.keys(f.fill || {}).forEach(function (target) {
                var el = document.getElementById("f-" + target);
                var v = picked[f.fill[target]];
                if (el && v !== undefined && v !== null) el.value = v;
              });
              listBox.classList.add("hidden");
            });
          });
        }).catch(function () {
          res.innerHTML = '<div class="muted" style="padding:6px">商品服务不可用</div>';
        });
      }

      btn.addEventListener("click", function () {
        if (!listBox.classList.contains("hidden")) { listBox.classList.add("hidden"); return; }
        if (!listBox.getAttribute("data-ready")) {
          listBox.innerHTML = '<input class="picker-search" placeholder="输入商品名称 / PID 后回车"/><div class="picker-res"></div>';
          listBox.setAttribute("data-ready", "1");
          listBox.querySelector(".picker-search").addEventListener("keydown", function (e) {
            if (e.key === "Enter") { e.preventDefault(); renderList(e.target.value.trim()); }
          });
          renderList("");
        }
        listBox.classList.remove("hidden");
        var q = listBox.querySelector(".picker-search");
        if (q) q.focus();
      });
    });

    document.getElementById("f-cancel").addEventListener("click", closeModal);
    document.getElementById("f-save").addEventListener("click", function () {
      var values = {}, missing = null;
      fields.forEach(function (f) {
        var list = f && f.type === "group" ? f.fields : [f];
        list.forEach(function (x) {
          var el = document.getElementById("f-" + x.key);
          if (!el) return;
          var v;
          if (x.type === "checkbox") v = el.checked;
          else if (x.type === "number") v = el.value === "" ? "" : parseFloat(el.value);
          else v = el.value.trim();
          if (x.required && (v === "" || v === null || (typeof v === "number" && isNaN(v)))) {
            if (!missing) missing = x.label;
          }
          values[x.key] = v;
        });
      });
      if (missing) { toast("请填写：" + missing); return; }
      onSave(values);
    });
  }

  // ----------------------------- 登录（管理员账号 + 密码） -----------------------------
  function setLoginError(msg) {
    document.getElementById("login-error").textContent = msg || "";
  }

  function hideBoot() {
    var b = document.getElementById("boot-view");
    if (b) b.classList.add("hidden");
  }

  function showLogin() {
    hideBoot();
    document.getElementById("login-view").classList.remove("hidden");
    document.getElementById("app-view").classList.add("hidden");
    document.getElementById("login-form").classList.remove("hidden");
    document.getElementById("init-admin").classList.add("hidden");
    var inp = document.getElementById("login-username");
    if (inp) inp.value = localStorage.getItem("hench_admin_user") || "";
    var pwd = document.getElementById("login-password");
    if (pwd) pwd.value = "";
    setLoginError("");
  }
  function showApp() {
    hideBoot();
    document.getElementById("login-view").classList.add("hidden");
    document.getElementById("app-view").classList.remove("hidden");
    document.getElementById("admin-name").textContent =
      state.user.nickname || state.user.username || "";
    document.getElementById("admin-name").title = state.user.uuid || "";
  }

  // 记住登录状态：只保存 token（UUID 不是凭证，不再落盘）
  function rememberSession() {
    if (state.token) localStorage.setItem("hench_admin_token", state.token);
    var name = (state.user && state.user.username) || "";
    if (name) localStorage.setItem("hench_admin_user", name);
  }

  function clearSession() {
    state.token = ""; state.user = null;
    localStorage.removeItem("hench_admin_token");
  }

  // 清除登录态并遗忘账号名（登录失败 / 非管理员等异常场景使用）
  function forgetSession() {
    clearSession();
    localStorage.removeItem("hench_admin_user");
    localStorage.removeItem("hench_admin_uuid");
  }

  // 切换账号：作废当前令牌回到登录页，由另一个管理员账号重新登录（不再提供退出登录）
  function switchAccount() {
    disconnectStream();
    if (modalOpen()) closeModal();
    clearSession();
    showLogin();
    var inp = document.getElementById("login-username");
    if (inp) { inp.focus(); inp.select(); }
    toast("请登录另一个管理员账号");
  }

  // 续登也失败：仅当后台已打开时退回登录页，避免用户卡在空白看板
  function expireSession() {
    disconnectStream();
    clearSession();
    var appView = document.getElementById("app-view");
    if (appView && !appView.classList.contains("hidden")) {
      showLogin();
      setLoginError("登录状态已失效，请重新登录");
    }
  }

  // 校验登录账号是否为管理员；非管理员时给出「首位管理员」引导
  function afterLogin() {
    var uuid = (state.user && state.user.uuid) || "";
    if (!uuid) { forgetSession(); showLogin(); return Promise.resolve(false); }
    return api("/manager/api/admins/check?uuid=" + encodeURIComponent(uuid)).then(function (res) {
      if (res && res.data.code === 0 && res.data.data && res.data.data.isAdmin) { enterApp(); return true; }
      // 未登记为管理员：若系统还没有管理员，则引导把当前账号登记为首位管理员
      return api("/manager/api/admins/status").then(function (st) {
        var d = st && st.data && st.data.data;
        if (st && st.data.code === 0 && d && !d.initialized) {
          showLogin();
          document.getElementById("login-form").classList.add("hidden");
          document.getElementById("init-admin").classList.remove("hidden");
          return false;
        }
        forgetSession();
        showLogin();
        setLoginError("该账号不是管理员，无权限进入后台");
        return false;
      });
    });
  }

  function bindLogin() {
    document.getElementById("login-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var username = document.getElementById("login-username").value.trim();
      var password = document.getElementById("login-password").value;
      if (!username || !password) { setLoginError("请输入管理员账号与密码"); return; }
      setLoginError("");
      api("/contact/api/auth/admin-login", {
        method: "POST",
        body: JSON.stringify({ username: username, password: password }),
        noAuthRetry: true
      })
        .then(function (res) {
          if (res.data.code !== 0) throw new Error(res.data.message || "登录失败");
          state.token = res.data.data.token;
          state.user = res.data.data;
          rememberSession();
          return afterLogin();
        })
        .catch(function (err) {
          clearSession();
          setLoginError(err.message || "登录失败");
        });
    });

    document.getElementById("init-admin-btn").addEventListener("click", function () {
      api("/manager/api/admins", { method: "POST", body: JSON.stringify({ uuid: state.user.uuid }) })
        .then(function (res) {
          if (res.data.code !== 0) throw new Error(res.data.message || "初始化失败");
          toast("已设为首位管理员");
          enterApp();
        })
        .catch(function (err) { setLoginError(err.message || "初始化失败"); });
    });

    document.getElementById("switch-account-btn").addEventListener("click", switchAccount);
  }

  var tabsBound = false;
  function enterApp() {
    showApp();
    if (!tabsBound) { bindTabs(); tabsBound = true; }
    refreshServicesFromMeta();
    switchTab("overview");
    connectStream();
  }

  // 服务清单由后台 /api/meta 下发（读取 miniapp/config.json），避免前后端服务列表各改一份
  function refreshServicesFromMeta() {
    return api("/api/meta").then(function (r) {
      var m = dataOf(r, null);
      if (!m || !(m.services || []).length) return;
      state.meta = m;
      SERVICES = m.services.map(function (s) {
        return { key: s.key, name: s.name, prefix: s.prefix };
      });
    }).catch(function () { });
  }

  // ----------------------------- 标签切换 -----------------------------
  function bindTabs() {
    document.querySelectorAll(".sidebar nav a").forEach(function (a) {
      a.addEventListener("click", function () { switchTab(a.getAttribute("data-tab")); });
    });
  }

  var RENDERERS = {
    overview: function () { renderOverview(); },
    reports: function () { renderReports(); },
    orders: function () { renderOrders(); },
    distribution: function () { renderDistribution(); },
    products: function () { renderProducts(); },
    stock: function () { renderStock(); },
    brands: function () { renderBrands(); },
    coupons: function () { renderCoupons(); },
    marketing: function () { renderMarketing(); },
    live: function () { renderLive(); },
    recommend: function () { renderRecommend(); },
    reviews: function () { renderReviews(); },
    community: function () { renderCommunity(); },
    users: function () { renderUsers(); },
    customers: function () { renderCustomers(); },
    verify: function () { renderVerify(); },
    members: function () { renderMembers(); },
    flags: function () { renderFlags(); },
    freight: function () { renderFreight(); },
    staff: function () { renderStaff(); },
    system: function () { renderSystem(); },
  };

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll(".sidebar nav a").forEach(function (a) {
      a.classList.toggle("active", a.getAttribute("data-tab") === tab);
    });
    document.querySelectorAll(".tab-pane").forEach(function (p) {
      p.classList.toggle("active", p.id === "tab-" + tab);
    });
    var fn = RENDERERS[tab];
    if (fn) fn();
  }

  // ----------------------------- 客户信息（小程序「联系商家」消息） -----------------------------
  var customerView = {
    bound: false, built: false, pollTimer: null,
    list: [], summary: {}, chat: null, messages: [],
    activeId: "", keyword: "", pending: false,
    loading: false, sending: false,
  };
  var CUSTOMER_POLL_MS = 6000;

  function ciEl(id) { return document.getElementById(id); }
  function ciColor(color) { return /^#[0-9a-fA-F]{3,8}$/.test(color || "") ? color : "#6a5af9"; }

  function renderCustomers() {
    state.master = renderCustomers;
    var box = ciEl("tab-customers");
    if (!customerView.built) {
      box.innerHTML = pageHead("客户信息",
        '<span class="muted" style="font-size:12px">小程序「联系商家」消息 · 每 6 秒自动刷新</span>' +
        '<button class="btn ghost sm" data-ci="refresh">立即刷新</button>') +
        '<div class="stat-grid" id="ci-stats"></div>' +
        '<div class="ci-layout">' +
          '<div class="ci-side">' +
            '<div class="ci-search">' +
              '<input id="ci-keyword" type="text" placeholder="搜索客户 / 消息内容" />' +
              '<button class="btn sm" data-ci="search">搜索</button>' +
            '</div>' +
            '<div class="ci-tabs">' +
              '<button class="ci-tab active" data-ci="all">全部会话</button>' +
              '<button class="ci-tab" data-ci="pending">待回复</button>' +
            '</div>' +
            '<div class="ci-list" id="ci-list"></div>' +
          '</div>' +
          '<div class="ci-main">' +
            '<div class="ci-head" id="ci-head"></div>' +
            '<div class="ci-messages" id="ci-messages"></div>' +
            '<div class="ci-reply">' +
              '<div class="ci-quick"><span>常用语</span>' +
                '<button class="ci-chip" data-ci="quick" data-text="您好，已收到您的咨询，我们会尽快为您处理～">已收到</button>' +
                '<button class="ci-chip" data-ci="quick" data-text="您好，请问还有什么可以帮到您？">继续沟通</button>' +
                '<button class="ci-chip" data-ci="quick" data-text="感谢您的咨询，祝您购物愉快！">结束语</button>' +
              '</div>' +
              '<div class="ci-input-row">' +
                '<textarea id="ci-input" rows="2" placeholder="输入给客户的回复…（Ctrl + Enter 发送）"></textarea>' +
                '<button class="btn ci-send" id="ci-send" data-ci="send">发送回复</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>';
      customerView.built = true;
      bindCustomerEvents(box);
    }
    refreshCustomers();
    startCustomerPolling();
  }

  function paintCustomerStats() {
    var s = customerView.summary || {};
    ciEl("ci-stats").innerHTML =
      statCard(int(s.chats), "客户会话", "", "来自小程序联系商家") +
      statCard(int(s.customers), "咨询客户", "", "独立账号数") +
      statCard(int(s.customerMessages), "客户消息", "", "今日 " + int(s.todayMessages) + " 条") +
      statCard(int(s.pending), "待回复", int(s.pending) ? "var(--warn)" : "", "客户最新消息未回复");
  }

  function paintCustomerList() {
    ciEl("ci-list").innerHTML = customerView.list.length ? customerView.list.map(function (c) {
      var active = String(c.id) === String(customerView.activeId);
      var initial = String(c.displayName || "客").trim().charAt(0) || "客";
      return '<button class="ci-item' + (active ? " active" : "") + '" data-ci="chat" data-id="' + esc(c.id) + '">' +
        '<span class="ci-avatar" style="background:' + ciColor(c.color) + '">' + esc(initial) + '</span>' +
        '<span class="ci-item-main">' +
          '<span class="ci-item-top"><b>' + esc(c.displayName) + '</b><i>' + esc(c.time || "") + '</i></span>' +
          '<span class="ci-item-sub">' + esc(c.account || c.owner || "") + " · " + esc(c.name || "商家") + '</span>' +
          '<span class="ci-item-preview">' + esc(String(c.lastMsg || "暂无消息").slice(0, 50)) + '</span>' +
        '</span>' +
        (int(c.unread) ? '<span class="ci-badge">' + int(c.unread) + '</span>' : "") +
      '</button>';
    }).join("") : '<div class="empty">没有匹配的客户会话</div>';
  }

  function paintCustomerHead() {
    var c = customerView.chat;
    var head = ciEl("ci-head");
    if (!c) {
      head.innerHTML = '<div><div class="ci-head-title">客户信息</div>' +
        '<div class="ci-head-sub">从左侧选择一位客户，查看并回复其在小程序发送的消息</div></div>';
      return;
    }
    head.innerHTML = '<div class="ci-avatar lg" style="background:' + ciColor(c.color) + '">' +
        esc(String(c.displayName || "客").trim().charAt(0) || "客") + '</div>' +
      '<div class="ci-head-info"><div class="ci-head-title">' + esc(c.displayName) +
        (int(c.unread) ? '<span class="tag pending">待回复</span>' : "") + '</div>' +
        '<div class="ci-head-sub">账号 ' + esc(c.account || c.owner || "—") +
          ' · 会话「' + esc(c.name || "商家") + '」 · 共 ' + int(c.msg_count) + ' 条消息</div></div>' +
      '<div class="ci-head-extra">UUID ' + esc(c.uuid || "—") + '</div>';
    var send = ciEl("ci-send");
    var input = ciEl("ci-input");
    if (send) send.disabled = customerView.sending;
    if (input) input.disabled = false;
  }

  function paintCustomerMessages(keepPosition) {
    var pane = ciEl("ci-messages");
    var prevTop = pane.scrollTop;
    var nearBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80;
    var whoCustomer = customerView.chat ? customerView.chat.displayName : "客户";
    pane.innerHTML = customerView.messages.length ? customerView.messages.map(function (m) {
      var mine = m.type !== "self";   // 小程序视角：self=客户，other=商家
      return '<div class="ci-msg' + (mine ? " mine" : "") + '">' +
        '<span class="ci-avatar sm">' + esc(mine ? "商" : (String(whoCustomer).trim().charAt(0) || "客")) + '</span>' +
        '<div class="ci-msg-body"><div class="ci-meta">' + esc(mine ? "商家（我）" : whoCustomer) +
          ' · ' + esc(m.createdAt || m.time || "") + '</div>' +
          '<div class="ci-bubble">' + esc(m.content) + '</div></div>' +
      '</div>';
    }).join("") : '<div class="empty">暂无消息</div>';
    pane.scrollTop = (keepPosition && !nearBottom) ? prevTop : pane.scrollHeight;
  }

  function bindCustomerEvents(box) {
    if (customerView.bound) return;
    customerView.bound = true;
    box.addEventListener("click", function (e) {
      var el = e.target.closest ? e.target.closest("[data-ci]") : null;
      if (!el || !box.contains(el)) return;
      var act = el.getAttribute("data-ci");
      if (act === "refresh") { refreshCustomers(false, true); return; }
      if (act === "search") { doCustomerSearch(); return; }
      if (act === "all" || act === "pending") {
        customerView.pending = (act === "pending");
        box.querySelectorAll(".ci-tab").forEach(function (b) {
          b.classList.toggle("active", b.getAttribute("data-ci") === act);
        });
        customerView.activeId = "";
        refreshCustomers(false, true);
        return;
      }
      if (act === "chat") { switchCustomerChat(el.getAttribute("data-id")); return; }
      if (act === "send") { sendCustomerReply(); return; }
      if (act === "quick") {
        var input = ciEl("ci-input");
        input.value = el.getAttribute("data-text") || "";
        input.focus();
      }
    });
    box.addEventListener("keydown", function (e) {
      if (e.target.id === "ci-keyword" && e.key === "Enter") doCustomerSearch();
      if (e.target.id === "ci-input" && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        sendCustomerReply();
      }
    });
  }

  function doCustomerSearch() {
    var input = ciEl("ci-keyword");
    customerView.keyword = input ? input.value.trim() : "";
    customerView.activeId = "";
    refreshCustomers(false, true);
  }

  function switchCustomerChat(id) {
    if (!id) return;
    customerView.activeId = id;
    customerView.chat = null;
    customerView.messages = [];
    paintCustomerList();
    paintCustomerHead();
    ciEl("ci-messages").innerHTML = loading("正在加载消息…");
    loadCustomerMessages(id, false);
  }

  function refreshCustomers(silent, force) {
    if (customerView.loading && !force) return Promise.resolve();
    customerView.loading = true;
    var q = qs({ keyword: customerView.keyword, pending: customerView.pending ? 1 : "" });
    return api("/contact/api/admin/chats" + q).then(function (r) {
      customerView.loading = false;
      var d = dataOf(r, null);
      if (!d) {
        if (!silent) paintCustomerError(msgOf(r, "客户信息加载失败，请确认聊天服务已启动"));
        return;
      }
      customerView.list = d.list || [];
      customerView.summary = d.summary || {};
      paintCustomerStats();
      var ids = customerView.list.map(function (x) { return String(x.id); });
      if (customerView.activeId && ids.indexOf(String(customerView.activeId)) < 0) customerView.activeId = "";
      if (!customerView.activeId && customerView.list.length) customerView.activeId = customerView.list[0].id;
      paintCustomerList();
      if (!customerView.activeId) {
        customerView.chat = null;
        customerView.messages = [];
        paintCustomerHead();
        paintCustomerMessages(false);
        var noSend = ciEl("ci-send"), noInput = ciEl("ci-input");
        if (noSend) noSend.disabled = true;
        if (noInput) noInput.disabled = true;
        return;
      }
      return loadCustomerMessages(customerView.activeId, silent);
    }).catch(function () {
      customerView.loading = false;
      if (!silent) paintCustomerError("客户信息加载失败，请确认聊天服务已启动");
    });
  }

  function paintCustomerError(text) {
    ciEl("ci-stats").innerHTML = "";
    ciEl("ci-list").innerHTML = '<div class="empty">' + esc(text) + '</div>';
    ciEl("ci-head").innerHTML = '<div><div class="ci-head-title">客户信息</div>' +
      '<div class="ci-head-sub">' + esc(text) + '</div></div>';
    ciEl("ci-messages").innerHTML = '<div class="empty">' + esc(text) + '</div>';
  }

  function loadCustomerMessages(id, silent) {
    return api("/contact/api/admin/chats/" + encodeURIComponent(id) + "/messages?limit=200")
      .then(function (r) {
        var d = dataOf(r, null);
        if (!d || String((d.chat || {}).id) !== String(id)) {
          if (!silent) toast(msgOf(r, "消息加载失败"));
          return;
        }
        customerView.chat = d.chat || null;
        customerView.messages = d.list || [];
        paintCustomerHead();
        paintCustomerMessages(silent);
      }).catch(function () {
        if (!silent) toast("消息加载失败");
      });
  }

  function sendCustomerReply() {
    var input = ciEl("ci-input");
    var btn = ciEl("ci-send");
    if (!input || !btn) return;
    if (!customerView.activeId) { toast("请先选择一位客户"); return; }
    var content = (input.value || "").trim();
    if (!content) { toast("请输入回复内容"); return; }
    if (customerView.sending) return;
    customerView.sending = true;
    btn.disabled = true;
    api("/contact/api/admin/chats/" + encodeURIComponent(customerView.activeId) + "/messages", {
      method: "POST", body: JSON.stringify({ content: content }),
    }).then(function (r) {
      customerView.sending = false;
      btn.disabled = false;
      if (!r || r.data.code !== 0) { toast(msgOf(r, "回复失败")); return; }
      input.value = "";
      toast("回复已发送，客户可在小程序看到");
      refreshCustomers(true, true);
    }).catch(function () {
      customerView.sending = false;
      btn.disabled = false;
      toast("回复失败，请检查服务");
    });
  }

  function startCustomerPolling() {
    if (customerView.pollTimer) return;
    customerView.pollTimer = setInterval(function () {
      if (!state.token || state.tab !== "customers" || modalOpen()) return;
      refreshCustomers(true);
    }, CUSTOMER_POLL_MS);
  }

  // ----------------------------- 概览 -----------------------------
  function statCardHtml(num, lbl, color, subHtml) {
    return '<div class="stat-card"><div class="num"' + (color ? ' style="color:' + color + '"' : "") + ">" +
      esc(num) + '</div><div class="lbl">' + esc(lbl) + "</div>" +
      (subHtml ? '<div class="sub">' + subHtml + "</div>" : "") + "</div>";
  }
  function statCard(num, lbl, color, sub) {
    return statCardHtml(num, lbl, color, sub ? esc(sub) : "");
  }

  function renderOverview() {
    state.master = renderOverview;
    var box = document.getElementById("tab-overview");
    box.innerHTML = loading("正在加载运营数据…");
    Promise.all([
      safeApi("/order/api/orders/admin/summary"),
      safeApi("/order/api/orders/admin/trend?days=" + state.trendDays),
      safeApi("/order/api/orders/admin/top-products?limit=6"),
      safeApi("/product/api/products/admin/stats"),
      safeApi("/product/api/products/low-stock"),
      safeApi("/order/api/orders/admin/all?limit=6"),
      safeApi("/contact/api/admin/users/summary"),
      safeApi("/membership/api/membership/admin/stats"),
      safeApi("/community/api/community/admin/stats"),
    ]).then(function (rs) {
      var sum = dataOf(rs[0], {}) || {};
      var trendList = (dataOf(rs[1], {}) || {}).list || [];
      var top = dataOf(rs[2], []) || [];
      var pstat = dataOf(rs[3], {}) || {};
      var low = dataOf(rs[4], {}) || {};
      var recent = (dataOf(rs[5], {}) || {}).list || [];
      var users = dataOf(rs[6], {}) || {};
      var mstat = dataOf(rs[7], {}) || {};
      var cstat = dataOf(rs[8], {}) || {};
      var lowCount = int(low.low_stock) + int(low.out_of_stock);

      loadBriefs(recent.map(function (o) { return (o.items || [])[0] && (o.items || [])[0].pid; }));

      var maxRev = 1;
      trendList.forEach(function (d) { if (Number(d.revenue || 0) > maxRev) maxRev = Number(d.revenue); });
      var bars = trendList.map(function (d) {
        var h = Math.max(3, Math.round((Number(d.revenue || 0) / maxRev) * 150));
        return '<div class="bar-wrap"><div class="bar" style="height:' + h + 'px">' +
          '<span class="tip">' + (d.revenue ? money(d.revenue) : "") + "</span></div>" +
          '<div class="bar-x">' + esc((d.date || "").slice(5)) + " · " + d.orders + "单</div></div>";
      }).join("");

      var topRows = top.map(function (t, i) {
        return '<div class="rank-row" data-go-pid="' + esc(t.pid || "") + '"><span class="rank-no">' + (i + 1) +
          '</span><span class="rank-name">' + esc(t.name) + '</span><span class="muted">' + t.qty +
          " 件</span><span>" + money(t.amount) + "</span></div>";
      }).join("") || '<div class="empty">暂无销售数据</div>';

      var recentRows = recent.map(function (o) {
        return "<tr><td><span class='nowrap'>" + esc(o.order_no) + "</span></td><td>" + esc(o.username) +
          "</td><td>" + money(o.paid_amount) + "</td><td>" + statusTag(o.status) + "</td><td class='muted nowrap'>" +
          esc(fmt(o.created_at)) + "</td><td><button class='mini-btn' data-ov-detail='" + o.id + "'>详情</button></td></tr>";
      }).join("");

      var todos = [
        { key: "ship", label: "待发货订单", count: sum.pendingShip, color: int(sum.pendingShip) ? "var(--warn)" : "", sub: "仓库待出库" },
        { key: "refund", label: "待处理退款", count: sum.pendingRefund, color: int(sum.pendingRefund) ? "var(--danger)" : "", sub: "需审核售后" },
        { key: "invoice", label: "待开发票", count: sum.pendingInvoice, color: int(sum.pendingInvoice) ? "var(--warn)" : "", sub: "开票信息待处理" },
        { key: "stock", label: "库存预警", count: lowCount, color: lowCount ? "var(--danger)" : "", sub: "缺货 " + int(low.out_of_stock) + " · 低库存 " + int(low.low_stock) },
      ];
      var todoHtml = todos.map(function (t) {
        return '<button class="todo-card" data-todo="' + t.key + '"><span class="todo-num" style="color:' + (t.color || "var(--text)") +
          '">' + int(t.count) + '</span><span class="todo-lbl">' + esc(t.label) + '</span><span class="todo-sub">' + esc(t.sub) + "</span></button>";
      }).join("");

      box.innerHTML =
        pageHead("数据概览", '<button class="btn ghost sm" id="ov-refresh">刷新数据</button>' +
          '<button class="btn sm" id="ov-todo-orders">处理待发货</button>') +
        '<div class="stat-grid">' +
          statCardHtml(sum.todayOrders || 0, "今日订单", "", deltaTag(sum.todayOrders, sum.yesterdayOrders) + " 昨日 " + int(sum.yesterdayOrders) + " 单") +
          statCardHtml(money(sum.todayRevenue || 0), "今日营业额", "", deltaTag(sum.todayRevenue, sum.yesterdayRevenue) + " 昨日 " + money(sum.yesterdayRevenue || 0)) +
          statCard(money(sum.revenue || 0), "累计营业额", "", "订单 " + int(sum.totalOrders) + " 笔 · 客单价 " + money(sum.avgOrderValue || 0)) +
          statCard(int(sum.pendingShip), "待发货", int(sum.pendingShip) ? "var(--warn)" : "", "已发货 " + int(sum.shipped) + " · 已完成 " + int(sum.completed)) +
          statCard(int(sum.pendingRefund), "待处理退款", int(sum.pendingRefund) ? "var(--danger)" : "", "及时审核避免客诉") +
          statCard(int(sum.pendingInvoice), "待开发票", int(sum.pendingInvoice) ? "var(--warn)" : "", "电子发票开具") +
          statCard(lowCount, "库存预警", lowCount ? "var(--danger)" : "", "缺货 " + int(low.out_of_stock) + " · 低库存 " + int(low.low_stock)) +
          statCard(int(users.total), "注册用户", "", "今日新增 " + int(users.todayNew) + " · 活跃 " + int(users.todayActive)) +
        "</div>" +
        '<div class="panel" style="margin-top:18px"><div class="card-title">今日待办</div>' +
          '<div class="todo-grid">' + todoHtml + "</div></div>" +
        '<div class="grid-2" style="margin-top:18px">' +
          '<div class="panel"><div class="card-title">销售趋势' +
            '<select id="ov-days" class="mini-select">' +
              [7, 14, 30, 90].map(function (d) {
                return '<option value="' + d + '"' + (state.trendDays === d ? " selected" : "") + ">近 " + d + " 天</option>";
              }).join("") +
            "</select></div>" +
            (trendList.length ? '<div class="chart">' + bars + "</div>" : '<div class="empty">暂无订单数据</div>') + "</div>" +
          '<div class="panel"><div class="card-title">商品销量 TOP6</div>' + topRows + "</div>" +
        "</div>" +
        '<div class="grid-2" style="margin-top:18px">' +
          '<div class="panel"><div class="card-title">最新订单</div>' +
            '<div class="table-scroll"><table class="compact"><thead><tr><th>订单号</th><th>用户</th><th>实付</th><th>状态</th><th>时间</th><th></th></tr></thead><tbody>' +
            (recentRows || '<tr><td colspan="6" class="empty">暂无订单</td></tr>') + "</tbody></table></div>" +
            '<div style="margin-top:12px;text-align:right"><button class="btn ghost sm" id="ov-all-orders">查看全部订单</button></div></div>' +
          '<div class="panel"><div class="card-title">经营结构 / 实时活动</div>' +
            '<div class="mini-stats">' +
              '<div><b>' + int(pstat.products) + "</b><span>商品</span></div>" +
              '<div><b>' + int(pstat.variants) + "</b><span>SKU</span></div>" +
              '<div><b>' + money(pstat.stockValue || 0) + "</b><span>库存货值</span></div>" +
              '<div><b>' + int(mstat.total) + "</b><span>会员</span></div>" +
              '<div><b>' + int(cstat.posts) + "</b><span>社区帖</span></div>" +
              '<div><b>' + int(cstat.comments) + "</b><span>评论</span></div>" +
            "</div>" +
            '<div class="notice" style="margin-top:12px">库存提醒：' +
              (lowCount ? "有 " + lowCount + " 个 SKU 需要补货（" + int(low.out_of_stock) + " 个已缺货）" : "库存充足") + "</div>" +
            '<div id="live-feed"><div class="feed-item"><span class="muted">等待实时推送…</span></div></div></div>' +
        "</div>";

      document.getElementById("ov-refresh").addEventListener("click", renderOverview);
      document.getElementById("ov-todo-orders").addEventListener("click", function () {
        state.filters.orders.status = "paid";
        state.pages.orders = 1;
        gotoTab("orders", { orderView: "list" });
      });
      document.getElementById("ov-all-orders").addEventListener("click", function () { gotoTab("orders", { orderView: "list" }); });
      box.querySelectorAll("[data-todo]").forEach(function (b) {
        b.addEventListener("click", function () {
          var key = b.getAttribute("data-todo");
          if (key === "ship") {
            state.filters.orders.status = "paid";
            state.pages.orders = 1;
            gotoTab("orders", { orderView: "list" });
          } else if (key === "refund") {
            gotoTab("orders", { orderView: "refunds" });
          } else if (key === "invoice") {
            gotoTab("orders", { orderView: "invoices" });
          } else {
            gotoTab("stock");
          }
        });
      });
      box.querySelectorAll("[data-go-pid]").forEach(function (r) {
        var pid = r.getAttribute("data-go-pid");
        if (!pid) return;
        r.style.cursor = "pointer";
        r.addEventListener("click", function () { gotoTab("products", { productsFilter: { keyword: pid } }); });
      });
      box.querySelectorAll("[data-ov-detail]").forEach(function (b) {
        b.addEventListener("click", function () { openOrderDetail(b.getAttribute("data-ov-detail")); });
      });
      document.getElementById("ov-days").addEventListener("change", function (e) {
        state.trendDays = parseInt(e.target.value, 10) || 7;
        renderOverview();
      });
    }).catch(function () { box.innerHTML = failBox(); });
  }

  // ----------------------------- 订单 / 退款 / 发票 -----------------------------
  function subTabs(items, active) {
    return '<div class="sub-tabs">' + items.map(function (it) {
      return '<button data-sub="' + it.key + '"' + (it.key === active ? ' class="active"' : "") + ">" + esc(it.label) +
        (it.count ? '<span class="tab-count">' + esc(it.count) + "</span>" : "") + "</button>";
    }).join("") + "</div>";
  }
  function bindSubTabs(box, handler) {
    box.querySelectorAll("[data-sub]").forEach(function (b) {
      b.addEventListener("click", function () { handler(b.getAttribute("data-sub")); });
    });
  }

  function renderOrders() {
    state.master = renderOrders;
    var box = document.getElementById("tab-orders");
    if (!state.ordersSummary) box.innerHTML = loading("正在加载订单概览…");
    Promise.all([
      safeApi("/order/api/orders/admin/summary"),
      safeApi("/order/api/orders/admin/stats"),
    ]).then(function (rs) {
      var sum = dataOf(rs[0], null);
      var stats = dataOf(rs[1], null);
      if (sum) state.ordersSummary = sum;
      if (stats) state.orderStats = stats;
      var s = state.ordersSummary || {};
      var byStatus = (state.orderStats || {}).byStatus || {};
      box.innerHTML =
        pageHead("订单管理", '<button class="btn ghost sm" id="o-reload">刷新</button>') +
        subTabs([
          { key: "list", label: "订单列表", count: int(s.totalOrders) || "" },
          { key: "refunds", label: "退款 / 售后", count: int(s.pendingRefund) || "" },
          { key: "invoices", label: "发票管理", count: int(s.pendingInvoice) || "" },
        ], state.orderView) +
        '<div class="quick-chips" id="o-chips">' + [["", "全部", int(s.totalOrders)]]
          .concat(["pending", "paid", "shipped", "completed", "cancelled"].map(function (k) {
            return [k, STATUS_LABEL[k], int(byStatus[k])];
          }))
          .map(function (it) {
            return '<button class="quick-chip' + (state.filters.orders.status === it[0] ? " active" : "") +
              '" data-ostatus="' + it[0] + '">' + esc(it[1]) + '<b>' + it[2] + "</b></button>";
          }).join("") + "</div>" +
        '<div id="order-body">' + loading() + "</div>";
      box.querySelector("#o-reload").addEventListener("click", renderOrders);
      bindSubTabs(box, function (key) { state.orderView = key; renderOrders(); });
      box.querySelectorAll("[data-ostatus]").forEach(function (b) {
        b.addEventListener("click", function () {
          state.filters.orders.status = b.getAttribute("data-ostatus");
          state.pages.orders = 1;
          if (state.orderView !== "list") { state.orderView = "list"; renderOrders(); return; }
          renderOrderList(document.getElementById("order-body"));
          box.querySelectorAll("[data-ostatus]").forEach(function (x) {
            x.classList.toggle("active", x === b);
          });
        });
      });

      var body = document.getElementById("order-body");
      if (state.orderView === "refunds") renderRefundList(body);
      else if (state.orderView === "invoices") renderInvoiceList(body);
      else renderOrderList(body);
    });
  }

  function orderQuery(page) {
    var f = state.filters.orders;
    return qs({
      page: page, limit: 20,
      status: f.status, keyword: f.keyword, start: f.start, end: f.end,
    });
  }

  function renderOrderList(body) {
    body.innerHTML = loading("正在加载订单…");
    var f = state.filters.orders;
    api("/order/api/orders/admin/all" + orderQuery(state.pages.orders)).then(function (res) {
      if (!res || res.data.code !== 0) { body.innerHTML = failBox(msgOf(res, "订单加载失败")); return; }
      var d = res.data.data || {};
      var rows = (d.list || []).map(function (o) {
        var items = (o.items || []);
        var summary = items.length ? (esc(items[0].name) + (items.length > 1 ? " 等" + items.length + "件" : "")) : "—";
        var canShip = o.status === "paid";
        var canCancel = o.status === "pending" || o.status === "paid";
        return "<tr><td>" + (canShip
            ? '<input type="checkbox" class="o-pick" value="' + o.id + '"/>' : '<span class="muted">—</span>') +
          "</td><td><span class='nowrap'>" + esc(o.order_no) + "</span>" +
          '<div class="cell-sub"><button class="link-mini" data-copy="' + esc(o.order_no) + '">复制单号</button></div></td>' +
          "<td>" + esc(o.username) + "</td><td>" + summary + "</td><td class='nowrap'>" + money(o.paid_amount) +
          (o.discount ? ' <span class="muted">（省' + money(o.discount) + "）</span>" : "") + "</td><td>" +
          statusTag(o.status) + "</td><td class='nowrap muted'>" + esc(fmt(o.created_at)) + "</td><td class='nowrap-actions'>" +
          (canShip ? "<button class='btn sm ok' data-ship='" + o.id + "'>发货</button>" : "") +
          "<button class='mini-btn' data-detail='" + o.id + "'>详情</button>" +
          (canCancel ? "<button class='mini-btn danger' data-cancel='" + o.id + "'>取消</button>" : "") + "</td></tr>";
      });
      body.innerHTML =
        '<div class="filter-bar">' +
          '<input id="o-keyword" placeholder="订单号 / 用户名" value="' + esc(f.keyword) + '"/>' +
          '<input id="o-start" type="date" value="' + esc(f.start) + '"/>' +
          '<input id="o-end" type="date" value="' + esc(f.end) + '"/>' +
          '<button class="btn sm" id="o-search">查询</button>' +
          '<button class="btn ghost sm" id="o-reset">重置</button>' +
          '<span class="preset-group">' +
            '<button class="mini-btn" data-range="today">今天</button>' +
            '<button class="mini-btn" data-range="7">近 7 天</button>' +
            '<button class="mini-btn" data-range="30">近 30 天</button>' +
          "</span>" +
          '<button class="btn ghost sm" id="o-export">导出 CSV</button>' +
          '<button class="btn sm ok" id="o-batch-ship">批量发货</button>' +
          '<span class="muted" id="o-picked" style="align-self:center;font-size:12px">未选择订单</span>' +
        "</div>" +
        table(['<input type="checkbox" id="o-check-all"/>', "订单号", "用户", "商品", "实付", "状态", "下单时间", "操作"], rows, "暂无订单", 1020) +
        pagination(d.total, state.pages.orders, 20, "orders");

      function applyFilters() {
        f.keyword = document.getElementById("o-keyword").value.trim();
        f.start = document.getElementById("o-start").value;
        f.end = document.getElementById("o-end").value;
        state.pages.orders = 1;
        renderOrderList(body);
      }
      body.querySelector("#o-search").addEventListener("click", applyFilters);
      body.querySelector("#o-keyword").addEventListener("keydown", function (e) {
        if (e.key === "Enter") applyFilters();
      });
      body.querySelector("#o-reset").addEventListener("click", function () {
        state.filters.orders = { status: "", keyword: "", start: "", end: "", preset: "" };
        state.pages.orders = 1;
        renderOrders();
      });
      body.querySelectorAll("[data-range]").forEach(function (b) {
        b.addEventListener("click", function () {
          var range = b.getAttribute("data-range");
          var days = range === "today" ? 1 : parseInt(range, 10);
          f.start = rangeStart(days);
          f.end = dateStr(new Date());
          f.preset = range;
          state.pages.orders = 1;
          renderOrderList(body);
          var chips = document.querySelectorAll("[data-ostatus]");
          chips.forEach(function (x) { x.classList.toggle("active", x.getAttribute("data-ostatus") === f.status); });
        });
      });
      body.querySelector("#o-export").addEventListener("click", function () {
        var q = qs({ limit: 200, status: f.status, keyword: f.keyword, start: f.start, end: f.end });
        api("/order/api/orders/admin/all" + q).then(function (r2) {
          var list = ((dataOf(r2, {}) || {}).list) || [];
          if (!list.length) { toast("没有可导出的订单"); return; }
          downloadCsv("orders-" + todayStamp() + ".csv",
            ["订单号", "用户", "状态", "合计", "运费", "优惠", "积分抵扣", "实付", "下单时间", "收货地址", "备注"],
            list.map(function (o) {
              return [o.order_no, o.username, statusLabel(o.status), o.total_amount, o.freight_fee, o.discount,
                o.points_value, o.paid_amount, o.created_at, o.address, o.remark];
            }));
          toast("已导出 " + list.length + " 条订单");
        });
      });
      function pickedIds() {
        var ids = [];
        body.querySelectorAll(".o-pick:checked").forEach(function (c) { ids.push(c.value); });
        return ids;
      }
      function syncPicked() {
        var n = pickedIds().length;
        var tip = body.querySelector("#o-picked");
        if (tip) tip.textContent = n ? "已选择 " + n + " 单" : "未选择订单";
        var all = body.querySelector("#o-check-all");
        var boxes = body.querySelectorAll(".o-pick");
        if (all) all.checked = boxes.length > 0 && n === boxes.length;
      }
      body.querySelectorAll(".o-pick").forEach(function (c) { c.addEventListener("change", syncPicked); });
      var checkAll = body.querySelector("#o-check-all");
      if (checkAll) checkAll.addEventListener("change", function () {
        body.querySelectorAll(".o-pick").forEach(function (c) { c.checked = checkAll.checked; });
        syncPicked();
      });
      body.querySelector("#o-batch-ship").addEventListener("click", function () {
        var ids = pickedIds();
        if (!ids.length) { toast("请先勾选待发货订单"); return; }
        openForm("批量发货 · " + ids.length + " 单", [
          { key: "company", label: "物流公司", placeholder: "如 顺丰速运", required: true },
          { key: "tracking_no", label: "运单号（可选，留空则逐单填写为空）" },
        ], function (v) {
          runBatch(ids, function (id) {
            return api("/order/api/orders/" + id + "/ship", {
              method: "PUT", body: JSON.stringify({ company: v.company, tracking_no: v.tracking_no }),
            }).then(function (r) { return r.data && r.data.code === 0; });
          }).then(function (r) {
            toast("发货成功 " + r.ok + " 单" + (r.fail ? "，失败 " + r.fail + " 单" : ""));
            closeModal();
            renderOrderList(body);
          });
        }, { saveText: "确认批量发货" });
      });
      body.querySelectorAll("[data-ship]").forEach(function (b) {
        b.addEventListener("click", function () {
          openForm("订单发货", [
            { key: "company", label: "物流公司", placeholder: "如 顺丰速运" },
            { key: "tracking_no", label: "运单号", placeholder: "可选" },
          ], function (v) {
            api("/order/api/orders/" + b.getAttribute("data-ship") + "/ship", {
              method: "PUT", body: JSON.stringify({ company: v.company, tracking_no: v.tracking_no }),
            }).then(function (r) {
              toast(msgOf(r, "已发货"));
              if (r.data.code === 0) { closeModal(); renderOrderList(body); }
            });
          }, { saveText: "确认发货" });
        });
      });
      body.querySelectorAll("[data-cancel]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("确认取消该订单？取消后不可恢复。")) return;
          api("/order/api/orders/admin/" + b.getAttribute("data-cancel") + "/cancel", { method: "PUT" })
            .then(function (r) { toast(msgOf(r, "已取消")); if (r.data.code === 0) renderOrderList(body); });
        });
      });
      body.querySelectorAll("[data-copy]").forEach(function (b) {
        b.addEventListener("click", function () { copyText(b.getAttribute("data-copy")); });
      });
      body.querySelectorAll("[data-detail]").forEach(function (b) {
        b.addEventListener("click", function () { openOrderDetail(b.getAttribute("data-detail")); });
      });
      bindPagination(body, "orders", function () { renderOrderList(body); });
    });
  }

  function openOrderDetail(id) {
    modal('<h3>订单详情</h3><div class="muted">正在加载订单与售后信息…</div>');
    api("/order/api/orders/admin/" + id).then(function (res) {
      if (!res || res.data.code !== 0) { toast(msgOf(res, "订单不存在或无权查看")); closeModal(); return; }
      var o = res.data.data;
      var items = (o.items || []).map(function (it) {
        return "<tr><td>" + esc(it.emoji || "") + " " + esc(it.name) + "<div class='cell-sub'>" + esc(it.pid || "—") + "</div></td>" +
          "<td>" + esc(it.spec || "—") + "</td><td>" + money(it.price) + "</td><td>×" + it.count + "</td></tr>";
      }).join("");

      var logi = (o.logistics || []).map(function (l) {
        return '<li class="trace-item"><span class="trace-dot"></span><div><div>' + esc(l.event) + "</div>" +
          '<div class="cell-sub">' + esc(fmt(l.created_at)) + (l.location ? " · " + esc(l.location) : "") + "</div></div></li>";
      }).join("");

      var refund = o.refund;
      var refundHtml = !refund ? '<div class="muted" style="font-size:12px">无退款申请</div>' :
        '<div class="sub-block"><div><span class="tag refund-' + esc(refund.status) + '">' + esc(REFUND_LABEL[refund.status] || refund.status) +
        "</span> " + money(refund.amount) + ' <span class="muted">' + esc(fmt(refund.created_at)) + "</span></div>" +
        '<div class="cell-sub">原因：' + esc(refund.reason || "—") + "</div>" +
        (refund.status === "pending"
          ? '<div class="filter-bar" style="margin-top:8px"><button class="btn sm ok" id="od-rf-ap">同意退款</button>' +
            '<button class="btn sm danger" id="od-rf-rj">拒绝退款</button></div>'
          : "") + "</div>";

      var invoice = o.invoice;
      var invoiceHtml = !invoice ? '<div class="muted" style="font-size:12px">无开票申请</div>' :
        '<div class="sub-block"><div><span class="tag ' + (invoice.status === "issued" ? "on" : "pending") + '">' +
        (invoice.status === "issued" ? "已开具" : "待开具") + "</span> " + esc(invoice.type === "company" ? "企业" : "个人") +
        " · " + esc(invoice.title || "—") + "</div>" +
        '<div class="cell-sub">' + esc(invoice.tax_no || "无税号") + " · " + esc(invoice.email || "无邮箱") +
        (invoice.issued_no ? " · 发票号 " + esc(invoice.issued_no) : "") + "</div>" +
        (invoice.status !== "issued" ? '<div class="filter-bar" style="margin-top:8px"><input id="od-inv-no" placeholder="发票号码"/>' +
          '<button class="btn sm" id="od-inv-issue">开具发票</button></div>' : "") + "</div>";

      var canShip = o.status === "paid";
      var canCancel = o.status === "pending" || o.status === "paid";
      var html =
        "<h3>订单详情 · " + esc(o.order_no) + "</h3>" +
        '<div class="detail-grid">' +
          "<div><span class='muted'>用户</span><div>" + esc(o.username) + "</div></div>" +
          "<div><span class='muted'>状态</span><div>" + statusTag(o.status) + "</div></div>" +
          "<div><span class='muted'>下单时间</span><div>" + esc(fmt(o.created_at)) + "</div></div>" +
          "<div><span class='muted'>更新时间</span><div>" + esc(fmt(o.updated_at)) + "</div></div>" +
        "</div>" +
        '<div class="sub-block"><div class="cell-title">金额明细</div>' +
          '<div class="kv"><span>商品合计</span><b>' + money(o.total_amount) + "</b></div>" +
          '<div class="kv"><span>运费</span><b>' + money(o.freight_fee) + "</b></div>" +
          '<div class="kv"><span>优惠券 / 会员 / 积分</span><b>' + money(Number(o.discount || 0) + Number(o.member_discount || 0) + Number(o.points_value || 0)) +
            "（积分 " + int(o.points_used) + "）</b></div>" +
          '<div class="kv strong"><span>实付</span><b>' + money(o.paid_amount) + "</b></div>" +
        "</div>" +
        '<div class="sub-block"><div class="cell-title">收货信息</div>' +
          '<div style="font-size:13px">' + esc(o.address || "—") + "</div>" +
          '<div class="cell-sub">备注：' + esc(o.remark || "—") + "</div></div>" +
        '<div class="sub-block"><div class="cell-title">商品</div>' +
          '<div class="table-scroll"><table class="compact"><thead><tr><th>商品</th><th>规格</th><th>单价</th><th>数量</th></tr></thead><tbody>' +
          (items || '<tr><td colspan="4" class="empty">无商品明细</td></tr>') + "</tbody></table></div></div>" +
        '<div class="grid-2">' +
          '<div class="sub-block"><div class="cell-title">物流轨迹</div>' +
            (logi ? '<ul class="trace">' + logi + "</ul>" : '<div class="muted" style="font-size:12px">暂无物流记录</div>') +
            '<div class="filter-bar" style="margin-top:10px"><input id="od-logi-event" placeholder="补录物流节点，如 已到达杭州转运中心"/>' +
              '<button class="mini-btn" id="od-logi-add">追加</button></div></div>' +
          '<div class="sub-block"><div class="cell-title">退款 / 发票</div>' + refundHtml + invoiceHtml + "</div>" +
        "</div>" +
        '<div class="modal-actions">' +
          '<button class="btn ghost" id="od-copy">复制单号</button>' +
          (canShip ? '<button class="btn ok" id="od-ship">发货</button>' : "") +
          (canCancel ? '<button class="btn danger" id="od-cancel">取消订单</button>' : "") +
          '<button class="btn" id="od-close">关闭</button>' +
        "</div>";
      modal(html, true);

      document.getElementById("od-close").addEventListener("click", closeModal);
      document.getElementById("od-copy").addEventListener("click", function () { copyText(o.order_no); });

      var shipBtn = document.getElementById("od-ship");
      if (shipBtn) shipBtn.addEventListener("click", function () {
        openForm("订单发货 · " + o.order_no, [
          { key: "company", label: "物流公司", placeholder: "如 顺丰速运", required: true },
          { key: "tracking_no", label: "运单号" },
        ], function (v) {
          api("/order/api/orders/" + o.id + "/ship", {
            method: "PUT", body: JSON.stringify({ company: v.company, tracking_no: v.tracking_no }),
          }).then(function (r) {
            toast(msgOf(r, "操作失败"));
            if (r.data.code === 0) { closeModal(); openOrderDetail(o.id); refreshMaster(); }
          });
        }, { saveText: "确认发货" });
      });
      var cancelBtn = document.getElementById("od-cancel");
      if (cancelBtn) cancelBtn.addEventListener("click", function () {
        if (!confirm("确认取消该订单？")) return;
        api("/order/api/orders/admin/" + o.id + "/cancel", { method: "PUT" }).then(function (r) {
          toast(msgOf(r, "操作失败"));
          if (r.data.code === 0) { openOrderDetail(o.id); refreshMaster(); }
        });
      });
      var logiAdd = document.getElementById("od-logi-add");
      if (logiAdd) logiAdd.addEventListener("click", function () {
        var ev = document.getElementById("od-logi-event").value.trim();
        if (!ev) { toast("请填写物流节点"); return; }
        api("/order/api/orders/admin/" + o.id + "/logistics", {
          method: "POST", body: JSON.stringify({ event: ev }),
        }).then(function (r) {
          toast(msgOf(r, "操作失败"));
          if (r.data.code === 0) openOrderDetail(o.id);
        });
      });
      var ap = document.getElementById("od-rf-ap");
      if (ap) ap.addEventListener("click", function () {
        if (!confirm("同意退款？订单将置为已取消。")) return;
        api("/order/api/orders/refund/" + encodeURIComponent(refund.refund_no), {
          method: "PUT", body: JSON.stringify({ action: "approve" }),
        }).then(function (r) {
          toast(msgOf(r, "操作失败"));
          if (r.data.code === 0) { openOrderDetail(o.id); refreshMaster(); }
        });
      });
      var rj = document.getElementById("od-rf-rj");
      if (rj) rj.addEventListener("click", function () {
        if (!confirm("拒绝该退款申请？")) return;
        api("/order/api/orders/refund/" + encodeURIComponent(refund.refund_no), {
          method: "PUT", body: JSON.stringify({ action: "reject" }),
        }).then(function (r) {
          toast(msgOf(r, "操作失败"));
          if (r.data.code === 0) { openOrderDetail(o.id); refreshMaster(); }
        });
      });
      var issue = document.getElementById("od-inv-issue");
      if (issue) issue.addEventListener("click", function () {
        var no = document.getElementById("od-inv-no").value.trim();
        api("/order/api/invoices/" + encodeURIComponent(invoice.invoice_no) + "/issue", {
          method: "PUT", body: JSON.stringify({ issued_no: no, email: invoice.email || "" }),
        }).then(function (r) {
          toast(msgOf(r, "操作失败"));
          if (r.data.code === 0) openOrderDetail(o.id);
        });
      });
    });
  }

  function refreshMaster() {
    if (modalOpen()) return;
    if (state.master) state.master();
  }

  function renderRefundList(body) {
    if (!state.refundFilter) state.refundFilter = { status: "", keyword: "" };
    var f = state.refundFilter;
    body.innerHTML = loading("正在加载退款单…");
    api("/order/api/orders/admin/refunds" + qs({ status: f.status, keyword: f.keyword })).then(function (res) {
      if (!res || res.data.code !== 0) { body.innerHTML = failBox(msgOf(res, "退款单加载失败")); return; }
      var list = res.data.data || [];
      var pendingAmount = 0, doneAmount = 0;
      list.forEach(function (rf) {
        if (rf.status === "pending") pendingAmount += Number(rf.amount || 0);
        if (rf.status === "done") doneAmount += Number(rf.amount || 0);
      });
      var rows = list.map(function (rf) {
        return "<tr><td><span class='nowrap'>" + esc(rf.refund_no) + "</span></td>" +
          "<td><button class='link-mini' data-order='" + rf.order_id + "'>" + esc(rf.order_no || "—") + "</button></td>" +
          "<td>" + esc(rf.username || "—") + "</td><td>" + money(rf.amount) + "</td>" +
          '<td class="muted">' + money(rf.order_paid || 0) + "</td><td>" + esc(rf.reason || "—") +
          "</td><td>" + statusTag(rf.status, "refund") + "</td><td class='nowrap muted'>" + esc(fmt(rf.created_at)) +
          "</td><td class='nowrap-actions'>" +
          (rf.status === "pending"
            ? "<button class='btn sm ok' data-ap='" + esc(rf.refund_no) + "'>同意</button> <button class='btn sm danger' data-rj='" + esc(rf.refund_no) + "'>拒绝</button>"
            : "<span class='muted'>—</span>") + "</td></tr>";
      });
      body.innerHTML =
        '<div class="stat-grid">' +
          statCard(list.filter(function (x) { return x.status === "pending"; }).length, "待处理退款", "var(--danger)", "金额 " + money(pendingAmount)) +
          statCard(list.filter(function (x) { return x.status === "done"; }).length, "已退款", "", "金额 " + money(doneAmount)) +
          statCard(list.length, "退款单总数", "", "含已拒绝") +
        "</div>" +
        '<div class="filter-bar" style="margin-top:16px">' +
          '<select id="rf-status"><option value="">全部状态</option>' +
            [["pending", "待处理"], ["done", "已退款"], ["rejected", "已拒绝"]].map(function (it) {
              return '<option value="' + it[0] + '"' + (f.status === it[0] ? " selected" : "") + ">" + it[1] + "</option>";
            }).join("") + "</select>" +
          '<input id="rf-keyword" placeholder="退款单 / 订单号 / 用户" value="' + esc(f.keyword) + '"/>' +
          '<button class="btn sm" id="rf-search">查询</button>' +
          '<button class="btn ghost sm" id="rf-reset">重置</button>' +
        "</div>" +
        table(["退款单号", "订单号", "用户", "退款金额", "订单实付", "原因", "状态", "申请时间", "操作"], rows, "暂无退款单", 1080);

      body.querySelector("#rf-status").addEventListener("change", function (e) {
        f.status = e.target.value; renderRefundList(body);
      });
      body.querySelector("#rf-search").addEventListener("click", function () {
        f.keyword = document.getElementById("rf-keyword").value.trim(); renderRefundList(body);
      });
      body.querySelector("#rf-keyword").addEventListener("keydown", function (e) {
        if (e.key === "Enter") body.querySelector("#rf-search").click();
      });
      body.querySelector("#rf-reset").addEventListener("click", function () {
        state.refundFilter = { status: "", keyword: "" }; renderRefundList(body);
      });
      body.querySelectorAll("[data-order]").forEach(function (b) {
        b.addEventListener("click", function () { openOrderDetail(b.getAttribute("data-order")); });
      });
      body.querySelectorAll("[data-ap]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("同意退款？订单将置为已取消。")) return;
          api("/order/api/orders/refund/" + encodeURIComponent(b.getAttribute("data-ap")), {
            method: "PUT", body: JSON.stringify({ action: "approve" }),
          }).then(function (r) { toast(msgOf(r, "已处理")); if (r.data.code === 0) renderOrders(); });
        });
      });
      body.querySelectorAll("[data-rj]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("拒绝该退款申请？")) return;
          api("/order/api/orders/refund/" + encodeURIComponent(b.getAttribute("data-rj")), {
            method: "PUT", body: JSON.stringify({ action: "reject" }),
          }).then(function (r) { toast(msgOf(r, "已处理")); if (r.data.code === 0) renderOrders(); });
        });
      });
    });
  }

  function renderInvoiceList(body) {
    if (!state.invoiceFilter) state.invoiceFilter = { status: "", keyword: "" };
    var f = state.invoiceFilter;
    body.innerHTML = loading("正在加载发票…");
    api("/order/api/invoices/admin/all" + qs({ status: f.status })).then(function (res) {
      if (!res || res.data.code !== 0) { body.innerHTML = failBox(msgOf(res, "发票加载失败")); return; }
      var all = res.data.data || [];
      var list = all.filter(function (iv) {
        if (!f.keyword) return true;
        var hay = [iv.invoice_no, iv.order_no, iv.username, iv.title, iv.tax_no].join(" ");
        return hay.indexOf(f.keyword) >= 0;
      });
      var pending = all.filter(function (iv) { return iv.status !== "issued"; }).length;
      var rows = list.map(function (iv) {
        return "<tr><td><span class='nowrap'>" + esc(iv.invoice_no) + "</span></td>" +
          "<td><button class='link-mini' data-order='" + iv.order_id + "'>" + esc(iv.order_no || "—") + "</button></td>" +
          "<td>" + esc(iv.username || "—") + '</td><td>' + (iv.type === "company" ? "企业" : "个人") +
          "</td><td>" + esc(iv.title || "—") + "</td><td>" + esc(iv.tax_no || "—") + "</td><td>" + esc(iv.email || "—") +
          "</td><td>" + (iv.status === "issued" ? '<span class="tag on">已开具</span>' : '<span class="tag pending">待开具</span>') +
          (iv.issued_no ? "<div class='cell-sub'>" + esc(iv.issued_no) + "</div>" : "") +
          "</td><td class='nowrap-actions'>" +
          (iv.status !== "issued" ? "<button class='btn sm' data-issue='" + esc(iv.invoice_no) + "'>开票</button>" : "<span class='muted'>—</span>") +
          "</td></tr>";
      });
      body.innerHTML =
        '<div class="stat-grid">' +
          statCard(all.length, "发票申请", "", "累计申请数") +
          statCard(pending, "待开具", pending ? "var(--warn)" : "", "需财务处理") +
          statCard(all.filter(function (iv) { return iv.type === "company"; }).length, "企业抬头", "", "需核对税号") +
        "</div>" +
        '<div class="filter-bar" style="margin-top:16px">' +
          '<select id="iv-status"><option value="">全部状态</option>' +
            '<option value="pending"' + (f.status === "pending" ? " selected" : "") + ">待开具</option>" +
            '<option value="issued"' + (f.status === "issued" ? " selected" : "") + ">已开具</option></select>" +
          '<input id="iv-keyword" placeholder="发票号 / 订单号 / 抬头" value="' + esc(f.keyword) + '"/>' +
          '<button class="btn sm" id="iv-search">查询</button>' +
          '<button class="btn ghost sm" id="iv-reset">重置</button>' +
        "</div>" +
        table(["发票号", "订单号", "用户", "类型", "抬头", "税号", "邮箱", "状态", "操作"], rows, "暂无发票申请", 1120);

      body.querySelector("#iv-status").addEventListener("change", function (e) {
        f.status = e.target.value; renderInvoiceList(body);
      });
      body.querySelector("#iv-search").addEventListener("click", function () {
        f.keyword = document.getElementById("iv-keyword").value.trim(); renderInvoiceList(body);
      });
      body.querySelector("#iv-reset").addEventListener("click", function () {
        state.invoiceFilter = { status: "", keyword: "" }; renderInvoiceList(body);
      });
      body.querySelectorAll("[data-order]").forEach(function (b) {
        b.addEventListener("click", function () { openOrderDetail(b.getAttribute("data-order")); });
      });
      body.querySelectorAll("[data-issue]").forEach(function (b) {
        b.addEventListener("click", function () {
          openForm("开具发票", [
            { key: "issued_no", label: "发票号码", placeholder: "如 044001900111" },
            { key: "email", label: "接收邮箱", placeholder: "留空则保留原邮箱" },
          ], function (v) {
            api("/order/api/invoices/" + encodeURIComponent(b.getAttribute("data-issue")) + "/issue", {
              method: "PUT", body: JSON.stringify({ issued_no: v.issued_no, email: v.email }),
            }).then(function (r) {
              toast(msgOf(r, "已开票"));
              if (r.data.code === 0) { closeModal(); renderInvoiceList(body); }
            });
          }, { saveText: "确认开票" });
        });
      });
    });
  }

  // ----------------------------- 商品管理 -----------------------------
  function renderProducts() {
    state.master = renderProducts;
    var box = document.getElementById("tab-products");
    box.innerHTML = loading("正在加载商品…");
    var f = state.filters.products;
    var q = qs({
      page: state.pages.products, limit: 20,
      keyword: f.keyword, category: f.category, featured: f.featured, brand: f.brand, sort: f.sort,
    });
    Promise.all([
      api("/product/api/products" + q),
      safeApi("/product/api/products/admin/stats"),
      safeApi("/product/api/brands"),
    ]).then(function (rs) {
      var res = rs[0];
      if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "商品加载失败")); return; }
      var d = res.data.data || {};
      var stat = dataOf(rs[1], {}) || {};
      var brands = arrOf(rs[2]);
      var rows = (d.list || []).map(function (p) {
        var stock = (p.variants || []).reduce(function (s, v) { return s + (Number(v.stock) || 0); }, 0);
        var cover = p.cover
          ? '<img class="cell-img" src="' + esc(p.cover) + '"/>'
          : '<div class="cell-img" style="display:flex;align-items:center;justify-content:center;font-size:22px">' + esc(p.emoji || "🛍") + "</div>";
        return "<tr><td><input type='checkbox' class='p-pick' value='" + esc(p.pid) + "'/></td><td>" + cover + "</td>" +
          "<td><div>" + esc(p.name) + "</div><div class='cell-sub'>" + esc(p.pid) +
          (p.brand ? " · " + esc(p.brand.name) : "") + "</div></td>" +
          "<td>" + esc(CATEGORY_LABEL[p.category] || p.category) + "</td>" +
          "<td>" + money(p.price) + "</td>" +
          "<td" + (stock <= 5 ? ' style="color:var(--danger);font-weight:600"' : "") + ">" + stock +
          "<div class='cell-sub'>" + (p.variants || []).length + " 个规格</div></td>" +
          "<td>" + (p.featured ? '<span class="tag completed">精选</span>' : '<span class="muted">—</span>') + "</td>" +
          "<td class='nowrap-actions'>" +
            "<button class='mini-btn' data-detail='" + esc(p.pid) + "'>详情</button>" +
            "<button class='btn sm' data-edit='" + esc(p.pid) + "'>编辑</button>" +
            "<button class='mini-btn' data-feature='" + esc(p.pid) + "' data-on='" + (p.featured ? "1" : "0") + "'>" + (p.featured ? "取消精选" : "设为精选") + "</button>" +
            "<button class='mini-btn' data-restock='" + esc(p.pid) + "'>补货</button>" +
            "<button class='mini-btn danger' data-del='" + esc(p.pid) + "'>删除</button>" +
          "</td></tr>";
      });
      box.innerHTML =
        pageHead("商品管理", '<button class="btn ghost sm" id="p-export">导出 CSV</button>' +
          '<button class="btn" id="add-product">＋ 新建商品</button>') +
        '<div class="stat-grid">' +
          statCard(int(stat.products), "商品数", "", "SKU " + int(stat.variants) + " 个") +
          statCard(int(stat.stock), "总库存", "", "货值 " + money(stat.stockValue || 0)) +
          statCard(int(stat.lowStock) + int(stat.outOfStock), "库存预警", (int(stat.lowStock) + int(stat.outOfStock)) ? "var(--danger)" : "", "缺货 " + int(stat.outOfStock) + " · 低库存 " + int(stat.lowStock)) +
          statCard(int(stat.featured), "精选商品", "", "品牌 " + int(stat.brands) + " 个") +
        "</div>" +
        '<div class="filter-bar" style="margin-top:18px">' +
          '<input id="p-keyword" placeholder="商品名称 / 规格 / PID" value="' + esc(f.keyword) + '"/>' +
          '<select id="p-cat"><option value="">全部分类</option>' +
            (stat.categories || []).map(function (c) {
              return '<option value="' + esc(c.key) + '"' + (f.category === c.key ? " selected" : "") + ">" + esc(c.name) + "（" + c.count + "）</option>";
            }).join("") + "</select>" +
          '<select id="p-brand"><option value="">全部品牌</option>' + brands.map(function (b) {
            return '<option value="' + esc(b.bid) + '"' + (f.brand === b.bid ? " selected" : "") + ">" + esc(b.name) + "</option>";
          }).join("") + "</select>" +
          '<select id="p-featured"><option value="">全部</option><option value="1"' + (f.featured === "1" ? " selected" : "") + ">仅精选</option>" +
            '<option value="0"' + (f.featured === "0" ? " selected" : "") + ">非精选</option></select>" +
          '<select id="p-sort"><option value="default"' + (f.sort === "default" ? " selected" : "") + ">默认排序</option>" +
            '<option value="price_asc"' + (f.sort === "price_asc" ? " selected" : "") + ">价格升序</option>" +
            '<option value="price_desc"' + (f.sort === "price_desc" ? " selected" : "") + ">价格降序</option>" +
            '<option value="stock_asc"' + (f.sort === "stock_asc" ? " selected" : "") + ">库存从少到多</option>" +
            '<option value="stock_desc"' + (f.sort === "stock_desc" ? " selected" : "") + ">库存从多到少</option>" +
            '<option value="new"' + (f.sort === "new" ? " selected" : "") + ">最新上架</option></select>" +
          '<button class="btn sm" id="p-search">查询</button>' +
          '<button class="btn ghost sm" id="p-reset">重置</button>' +
        "</div>" +
        '<div class="filter-bar">' +
          '<span class="muted" id="p-picked">未选择商品</span>' +
          '<button class="mini-btn" id="p-set-featured">批量设为精选</button>' +
          '<button class="mini-btn" id="p-unset-featured">批量取消精选</button>' +
        "</div>" +
        table(['<input type="checkbox" id="p-check-all"/>', "封面", "名称", "分类", "价格", "库存", "精选", "操作"], rows, "暂无商品", 1100) +
        pagination(d.total, state.pages.products, 20, "products");

      box.querySelector("#add-product").addEventListener("click", function () { openProductModal(null); });
      function applyFilters() {
        f.keyword = document.getElementById("p-keyword").value.trim();
        f.category = document.getElementById("p-cat").value;
        f.brand = document.getElementById("p-brand").value;
        f.featured = document.getElementById("p-featured").value;
        f.sort = document.getElementById("p-sort").value;
        state.pages.products = 1;
        renderProducts();
      }
      box.querySelector("#p-search").addEventListener("click", applyFilters);
      box.querySelector("#p-keyword").addEventListener("keydown", function (e) {
        if (e.key === "Enter") applyFilters();
      });
      box.querySelector("#p-reset").addEventListener("click", function () {
        state.filters.products = { keyword: "", category: "", featured: "", brand: "", sort: "default" };
        state.pages.products = 1;
        renderProducts();
      });
      box.querySelector("#p-export").addEventListener("click", function () {
        api("/product/api/products" + qs({ limit: 200, keyword: f.keyword, category: f.category, featured: f.featured, brand: f.brand, sort: f.sort }))
          .then(function (r) {
            var list = ((dataOf(r, {}) || {}).list) || [];
            if (!list.length) { toast("没有可导出的商品"); return; }
            downloadCsv("products-" + todayStamp() + ".csv",
              ["PID", "名称", "分类", "品牌", "展示价", "规格数", "总库存", "货值", "精选", "更新时间"],
              list.map(function (p) {
                var vs = p.variants || [];
                var stock = vs.reduce(function (s, v) { return s + int(v.stock); }, 0);
                return [p.pid, p.name, CATEGORY_LABEL[p.category] || p.category,
                  (p.brand && p.brand.name) || "", p.price, vs.length, stock,
                  stock * Number(p.price || 0), p.featured ? "是" : "否", p.updated_at];
              }));
            toast("已导出 " + list.length + " 个商品");
          });
      });
      box.querySelectorAll("[data-detail]").forEach(function (b) {
        b.addEventListener("click", function () { openProductDetail(b.getAttribute("data-detail")); });
      });
      box.querySelectorAll("[data-edit]").forEach(function (b) {
        b.addEventListener("click", function () { openProductModal(b.getAttribute("data-edit")); });
      });
      box.querySelectorAll("[data-feature]").forEach(function (b) {
        b.addEventListener("click", function () {
          var pid = b.getAttribute("data-feature");
          var next = b.getAttribute("data-on") !== "1";
          api("/product/api/products/" + encodeURIComponent(pid), {
            method: "PUT", body: JSON.stringify({ featured: next }),
          }).then(function (r) { toast(msgOf(r, "已更新")); if (r.data.code === 0) renderProducts(); });
        });
      });
      box.querySelectorAll("[data-restock]").forEach(function (b) {
        b.addEventListener("click", function () { openRestock(b.getAttribute("data-restock"), null); });
      });
      box.querySelectorAll("[data-del]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("确认删除该商品？")) return;
          api("/product/api/products/" + encodeURIComponent(b.getAttribute("data-del")), { method: "DELETE" })
            .then(function (r) { toast(msgOf(r, "已删除")); if (r.data.code === 0) renderProducts(); });
        });
      });

      function picked() {
        var out = [];
        box.querySelectorAll(".p-pick:checked").forEach(function (c) { out.push(c.value); });
        return out;
      }
      function syncPicked() {
        var n = picked().length;
        document.getElementById("p-picked").textContent = n ? "已选择 " + n + " 个商品" : "未选择商品";
        var all = document.getElementById("p-check-all");
        var boxes = box.querySelectorAll(".p-pick");
        if (all) all.checked = boxes.length > 0 && n === boxes.length;
      }
      box.querySelectorAll(".p-pick").forEach(function (c) { c.addEventListener("change", syncPicked); });
      box.querySelector("#p-check-all").addEventListener("change", function (e) {
        box.querySelectorAll(".p-pick").forEach(function (c) { c.checked = e.target.checked; });
        syncPicked();
      });
      function batchFeature(target) {
        var pids = picked();
        if (!pids.length) { toast("请先勾选商品"); return; }
        runBatch(pids, function (pid) {
          return api("/product/api/products/" + encodeURIComponent(pid), {
            method: "PUT", body: JSON.stringify({ featured: target }),
          }).then(function (r) { return r.data && r.data.code === 0; });
        }).then(function (r) {
          toast((target ? "已设为精选 " : "已取消精选 ") + r.ok + " 个" + (r.fail ? "，失败 " + r.fail + " 个" : ""));
          renderProducts();
        });
      }
      box.querySelector("#p-set-featured").addEventListener("click", function () { batchFeature(true); });
      box.querySelector("#p-unset-featured").addEventListener("click", function () { batchFeature(false); });
      bindPagination(box, "products", renderProducts);
    });
  }

  // 商品详情：规格级库存 + 图库 + 品牌，作为「编辑」之外的只读视图
  function openProductDetail(pid) {
    api("/product/api/products/" + encodeURIComponent(pid)).then(function (res) {
      var p = dataOf(res, null);
      if (!p) { toast("商品不存在"); return; }
      var variantRows = (p.variants || []).map(function (v) {
        return "<tr><td>" + esc(v.name) + "</td><td>" + esc(v.spec || "—") + "</td><td>" + money(v.price) +
          "</td><td" + (int(v.stock) <= int(v.low_stock_threshold) ? " style='color:var(--danger);font-weight:600'" : "") + ">" +
          int(v.stock) + "</td><td>" + int(v.low_stock_threshold) + "</td><td>" +
          "<button class='mini-btn' data-vrestock='" + esc(v.name) + "'>补货</button></td></tr>";
      });
      var imgs = (p.images || []).map(function (u) {
        return '<img class="detail-img" src="' + esc(u) + '"/>';
      }).join("");
      modal("<h3>" + esc(p.name) + "</h3>" +
        '<div class="detail-grid">' +
          "<div><span class='muted'>PID</span><div>" + esc(p.pid) + "</div></div>" +
          "<div><span class='muted'>分类</span><div>" + esc(CATEGORY_LABEL[p.category] || p.category) + "</div></div>" +
          "<div><span class='muted'>品牌</span><div>" + esc((p.brand && p.brand.name) || "—") + "</div></div>" +
          "<div><span class='muted'>展示价</span><div>" + money(p.price) + "</div></div>" +
          "<div><span class='muted'>重量</span><div>" + Number(p.weight || 0) + " kg</div></div>" +
          "<div><span class='muted'>精选</span><div>" + (p.featured ? "是" : "否") + "</div></div>" +
        "</div>" +
        '<div class="sub-block"><div class="cell-title">卖点 / 描述</div><div style="font-size:13px">' +
          esc(p.tag ? "【" + p.tag + "】" : "") + esc(p.desc || "—") + "</div></div>" +
        '<div class="sub-block"><div class="cell-title">规格库存</div>' +
          table(["规格", "说明", "价格", "库存", "预警阈值", "操作"], variantRows, "该商品使用展示价，无规格", 720) + "</div>" +
        (imgs ? '<div class="sub-block"><div class="cell-title">商品图库</div><div class="detail-imgs">' + imgs + "</div></div>" : "") +
        (p.video ? '<div class="sub-block"><div class="cell-title">商品视频</div><video class="detail-video" src="' + esc(p.video) + '" controls playsinline preload="metadata"></video></div>' : "") +
        '<div class="modal-actions"><button class="btn ghost" id="pd-edit">编辑商品</button>' +
        '<button class="btn" id="pd-close">关闭</button></div>');
      document.getElementById("pd-close").addEventListener("click", closeModal);
      document.getElementById("pd-edit").addEventListener("click", function () { openProductModal(p.pid); });
      document.querySelectorAll("[data-vrestock]").forEach(function (b) {
        b.addEventListener("click", function () { openRestock(p.pid, b.getAttribute("data-vrestock")); });
      });
    });
  }

  function openRestock(pid, variantName) {
    api("/product/api/products/" + encodeURIComponent(pid)).then(function (res) {
      var p = dataOf(res, null);
      if (!p) { toast("商品不存在"); return; }
      var variants = p.variants || [];
      if (!variants.length) { toast("该商品没有规格，无法补货"); return; }
      openForm("补货 · " + p.name, [
        { key: "variant_name", label: "规格", type: "select", value: variantName || variants[0].name,
          options: variants.map(function (v) { return { value: v.name, label: v.name + "（现有 " + v.stock + "）" }; }) },
        { key: "count", label: "补货数量", type: "number", value: 10, required: true, hint: "仅支持增加库存" },
      ], function (v) {
        api("/product/api/products/" + encodeURIComponent(pid) + "/restock", {
          method: "POST", body: JSON.stringify({ variant_name: v.variant_name, count: parseInt(v.count, 10) }),
        }).then(function (r) {
          toast(r.data.code === 0 ? "已补货" : msgOf(r, "补货失败"));
          if (r.data.code === 0) { closeModal(); if (state.tab === "stock") renderStock(); else renderProducts(); }
        });
      }, { saveText: "确认补货" });
    });
  }

  function openProductModal(pid) {
    var isEdit = !!pid;
    var p = null;
    var load = isEdit
      ? api("/product/api/products/" + encodeURIComponent(pid)).then(function (r) { if (r.data.code === 0) p = r.data.data; })
      : Promise.resolve();
    load.then(function () {
      var v = (p && p.variants) || [];
      var gallery = (p && p.images) || [];
      var html =
        "<h3>" + (isEdit ? "编辑商品" : "新建商品") + "</h3>" +
        '<div class="row"><div class="field"><label>商品编号 PID</label>' +
          '<input id="p-pid" value="' + esc(p ? p.pid : "") + '" ' + (isEdit ? "disabled" : 'placeholder="留空自动生成"') + "/></div>" +
        '<div class="field"><label>名称 *</label><input id="p-name" value="' + esc(p ? p.name : "") + '"/></div></div>' +
        '<div class="row"><div class="field"><label>分类</label><select id="p-category">' +
          '<option value="material"' + (p && p.category === "material" ? " selected" : "") + ">材料优选</option>" +
          '<option value="tech"' + (p && p.category === "tech" ? " selected" : "") + ">技术服务</option></select></div>" +
        '<div class="field"><label>标签（如：热销）</label><input id="p-tag" value="' + esc(p ? p.tag : "") + '"/></div>' +
        '<div class="field"><label>emoji 图标</label><input id="p-emoji" value="' + esc(p ? p.emoji : "") + '"/></div>' +
        '<div class="field"><label><input type="checkbox" id="p-featured" ' + (p && p.featured ? "checked" : "") + "/> 设为精选</label></div></div>" +
        '<div class="row"><div class="field"><label>所属品牌</label><select id="p-brand"><option value="">不设置</option></select></div>' +
        '<div class="field"><label>品牌编码（当前）</label><input id="p-brand-ref" disabled value="' + esc(p ? p.brand_id : "") + '"/></div></div>' +
        '<div class="row"><div class="field"><label>展示价（无规格时生效）</label><input id="p-price" type="number" step="0.01" value="' + esc(p ? p.price : "") + '"/></div>' +
        '<div class="field"><label>规格说明</label><input id="p-spec" value="' + esc(p ? p.spec : "") + '"/></div></div>' +
        '<div class="field"><label>详情描述</label><textarea id="p-desc">' + esc(p ? p.desc : "") + "</textarea></div>" +
        '<div class="field"><label>封面图</label><button type="button" class="btn ghost sm" id="p-cover-btn">上传封面图</button>' +
          '<div class="preview-list" id="p-cover-prev">' + (p && p.cover ? '<div class="pv"><img src="' + esc(p.cover) + '"/><button class="del" data-x="cover">×</button></div>' : "") + "</div>" +
          '<input type="file" id="p-cover-file" accept="image/*" style="display:none"/></div>' +
        '<div class="field"><label>商品图库（多张）</label><button type="button" class="btn ghost sm" id="p-img-btn">上传图片</button>' +
          '<div class="preview-list" id="p-img-prev">' + gallery.map(function (u) { return '<div class="pv"><img src="' + esc(u) + '"/><button class="del" data-x="' + esc(u) + '">×</button></div>'; }).join("") + "</div>" +
          '<input type="file" id="p-img-file" accept="image/*" multiple style="display:none"/></div>' +
        '<div class="field"><label>商品视频（选填）</label><button type="button" class="btn ghost sm" id="p-video-btn">上传视频</button>' +
          '<span class="muted" style="margin-left:8px;font-size:12px">支持 mp4 / webm / mov，单个不超过 50MB</span>' +
          '<div class="preview-list" id="p-video-prev"></div>' +
          '<input type="file" id="p-video-file" accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v,.ogv" style="display:none"/></div>' +
        '<div class="field"><label>规格 / SKU</label><div id="p-variants"></div>' +
          '<button type="button" class="btn ghost sm" id="p-add-variant">＋ 添加规格</button></div>' +
        '<div class="modal-actions"><button class="btn ghost" id="p-cancel">取消</button>' +
          '<button class="btn" id="p-save">保存</button></div>';
      modal(html);
      var coverUrl = p ? (p.cover || "") : "";
      var galleryUrls = gallery.slice();
      var videoUrl = p ? (p.video || "") : "";

      function renderVideo() {
        var prev = document.getElementById("p-video-prev");
        prev.innerHTML = videoUrl
          ? '<div class="pv"><video src="' + esc(videoUrl) + '" controls muted playsinline preload="metadata"></video><button class="del" data-x="video">×</button></div>'
          : "";
        var del = prev.querySelector(".del");
        if (del) del.addEventListener("click", function () { videoUrl = ""; renderVideo(); });
      }
      renderVideo();

      function renderVariants() {
        var box2 = document.getElementById("p-variants");
        box2.innerHTML = v.map(function (vv, i) {
          return '<div class="variant-row" data-i="' + i + '">' +
            '<input placeholder="规格名" value="' + esc(vv.name) + '" data-k="name"/>' +
            '<input placeholder="规格说明" value="' + esc(vv.spec) + '" data-k="spec"/>' +
            '<input placeholder="价格" type="number" step="0.01" value="' + esc(vv.price) + '" data-k="price" style="max-width:90px"/>' +
            '<input placeholder="库存" type="number" value="' + esc(vv.stock) + '" data-k="stock" style="max-width:80px"/>' +
            '<input placeholder="预警阈值" type="number" value="' + esc(vv.low_stock_threshold === undefined ? "" : vv.low_stock_threshold) + '" data-k="low_stock_threshold" style="max-width:90px"/>' +
            '<button class="btn sm danger" data-del-v="1">×</button></div>';
        }).join("") || '<div class="muted" style="margin-bottom:8px">暂无规格，将使用上面的展示价</div>';
        box2.querySelectorAll(".variant-row").forEach(function (row) {
          row.querySelectorAll("input").forEach(function (inp) {
            inp.addEventListener("input", function () { v[+row.getAttribute("data-i")][inp.getAttribute("data-k")] = inp.value; });
          });
          row.querySelector("[data-del-v]").addEventListener("click", function () {
            v.splice(+row.getAttribute("data-i"), 1); renderVariants();
          });
        });
      }
      renderVariants();
      // 填充品牌下拉
      (function () {
        var sel = document.getElementById("p-brand");
        api("/product/api/brands").then(function (r) {
          if (r.data.code !== 0) return;
          (r.data.data || []).forEach(function (b) {
            var o = document.createElement("option");
            o.value = b.bid; o.textContent = b.name;
            if (p && p.brand_id === b.bid) o.selected = true;
            sel.appendChild(o);
          });
        });
      })();
      document.getElementById("p-add-variant").addEventListener("click", function () {
        v.push({ name: "", spec: "", price: 0, stock: 0, low_stock_threshold: 5 }); renderVariants();
      });

      function bindUpload(btnId, fileId, onDone) {
        document.getElementById(btnId).addEventListener("click", function () { document.getElementById(fileId).click(); });
        document.getElementById(fileId).addEventListener("change", function (e) {
          var files = e.target.files; if (!files.length) return;
          Array.prototype.forEach.call(files, function (f) {
            var fr = new FileReader();
            fr.onload = function () {
              api("/product/api/upload", { method: "POST", body: JSON.stringify({ filename: f.name, data: fr.result }) })
                .then(function (r) { if (r.data.code === 0) onDone(r.data.data.url); else toast(r.data.message || "上传失败"); });
            };
            fr.readAsDataURL(f);
          });
          e.target.value = "";
        });
      }
      bindUpload("p-cover-btn", "p-cover-file", function (url) {
        coverUrl = url;
        document.getElementById("p-cover-prev").innerHTML = '<div class="pv"><img src="' + esc(url) + '"/><button class="del" data-x="cover">×</button></div>';
        document.querySelector("#p-cover-prev .del").addEventListener("click", function () { coverUrl = ""; document.getElementById("p-cover-prev").innerHTML = ""; });
      });
      bindUpload("p-img-btn", "p-img-file", function (url) {
        galleryUrls.unshift(url);
        var prev = document.getElementById("p-img-prev");
        var div = document.createElement("div"); div.className = "pv";
        div.innerHTML = '<img src="' + esc(url) + '"/><button class="del" data-x="' + esc(url) + '">×</button>';
        div.querySelector(".del").addEventListener("click", function () {
          galleryUrls = galleryUrls.filter(function (x) { return x !== url; }); div.remove();
        });
        prev.appendChild(div);
      });
      document.querySelectorAll("#p-cover-prev .del").forEach(function (b) {
        b.addEventListener("click", function () { coverUrl = ""; document.getElementById("p-cover-prev").innerHTML = ""; });
      });
      document.querySelectorAll("#p-img-prev .del").forEach(function (b) {
        b.addEventListener("click", function () {
          var x = b.getAttribute("data-x"); galleryUrls = galleryUrls.filter(function (u) { return u !== x; }); b.parentElement.remove();
        });
      });

      document.getElementById("p-video-btn").addEventListener("click", function () {
        document.getElementById("p-video-file").click();
      });
      document.getElementById("p-video-file").addEventListener("change", function (e) {
        var f = e.target.files && e.target.files[0];
        e.target.value = "";
        if (!f) return;
        if (f.size > 50 * 1024 * 1024) { toast("视频过大（上限 50MB）"); return; }
        var btn = document.getElementById("p-video-btn");
        btn.disabled = true; btn.textContent = "上传中…";
        var fd = new FormData(); fd.append("file", f);
        api("/product/api/upload/video", { method: "POST", body: fd }).then(function (r) {
          btn.disabled = false; btn.textContent = "上传视频";
          if (r.data.code === 0) { videoUrl = r.data.data.url; renderVideo(); toast("视频已上传"); }
          else toast(r.data.message || "视频上传失败");
        }).catch(function () {
          btn.disabled = false; btn.textContent = "上传视频"; toast("视频上传失败");
        });
      });

      document.getElementById("p-cancel").addEventListener("click", closeModal);
      document.getElementById("p-save").addEventListener("click", function () {
        var payload = {
          name: document.getElementById("p-name").value.trim(),
          category: document.getElementById("p-category").value,
          tag: document.getElementById("p-tag").value.trim(),
          emoji: document.getElementById("p-emoji").value.trim(),
          featured: document.getElementById("p-featured").checked,
          price: parseFloat(document.getElementById("p-price").value || 0),
          spec: document.getElementById("p-spec").value.trim(),
          desc: document.getElementById("p-desc").value.trim(),
          brand_id: document.getElementById("p-brand").value,
          cover: galleryUrls[0] || coverUrl,
          images: galleryUrls,

          video: videoUrl,
          variants: v.map(function (vv) {
            return {
              name: vv.name, spec: vv.spec, price: parseFloat(vv.price || 0),
              stock: parseInt(vv.stock || 0, 10),
              low_stock_threshold: parseInt(vv.low_stock_threshold || 0, 10),
            };
          }),
        };
        if (!payload.name) { toast("请填写商品名称"); return; }
        if (isEdit) payload.pid = p.pid;
        else { var pidv = document.getElementById("p-pid").value.trim(); if (pidv) payload.pid = pidv; }
        var req = isEdit
          ? api("/product/api/products/" + encodeURIComponent(p.pid), { method: "PUT", body: JSON.stringify(payload) })
          : api("/product/api/products", { method: "POST", body: JSON.stringify(payload) });
        req.then(function (r) { if (r.data.code === 0) { closeModal(); toast("已保存"); renderProducts(); } else toast(r.data.message || "保存失败"); });
      });
    });
  }

  // ----------------------------- 库存预警 -----------------------------
  function renderStock() {
    state.master = renderStock;
    var box = document.getElementById("tab-stock");
    var f = state.filters.stock;
    box.innerHTML = loading("正在检查库存…");
    Promise.all([
      api("/product/api/products/low-stock"),
      safeApi("/product/api/products/admin/stats"),
    ]).then(function (rs) {
      var res = rs[0];
      if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "库存加载失败")); return; }
      var d = res.data.data || {};
      var stat = dataOf(rs[1], {}) || {};
      var all = d.list || [];
      var list = all.filter(function (it) {
        if (f.level && it.level !== f.level) return false;
        if (f.keyword) {
          var hay = [it.pid, it.product_name, it.variant_name, it.spec].join(" ");
          if (hay.indexOf(f.keyword) < 0) return false;
        }
        return true;
      });
      var rows = list.map(function (it) {
        return "<tr><td><input type='checkbox' class='s-pick' value='" + esc(it.pid) + "' data-variant='" + esc(it.variant_name || "") +
          "' data-threshold='" + int(it.low_stock_threshold) + "'/></td>" +
          "<td>" + esc(it.emoji || "📦") + " " + esc(it.product_name) + "<div class='cell-sub'>" + esc(it.pid) + "</div></td>" +
          "<td>" + esc(it.variant_name || "—") + "</td><td>" + esc(it.spec || "—") + "</td>" +
          "<td style='font-weight:700;color:" + (it.level === "out" ? "var(--danger)" : "var(--warn)") + "'>" + it.stock + "</td>" +
          "<td>" + int(it.low_stock_threshold) + "</td><td>" +
          (it.level === "out" ? '<span class="tag refund-pending">缺货</span>' : '<span class="tag pending">低库存</span>') +
          "</td><td class='nowrap-actions'><button class='btn sm' data-restock='" + esc(it.pid) + "' data-variant='" + esc(it.variant_name || "") + "'>补货</button>" +
          "<button class='mini-btn' data-detail='" + esc(it.pid) + "'>商品</button></td></tr>";
      });
      box.innerHTML = pageHead("库存预警", '<button class="btn ghost sm" id="st-refresh">重新检测</button>' +
          '<button class="btn ghost sm" id="st-export">导出 CSV</button>') +
        '<div class="stat-grid">' +
          statCard(int(d.total), "预警 SKU", "", "缺货 " + int(d.out_of_stock) + " · 低库存 " + int(d.low_stock)) +
          statCard(int(stat.stock), "总库存", "", "货值 " + money(stat.stockValue || 0)) +
          statCard(int(stat.outOfStock), "已缺货", "var(--danger)", "影响下单转化") +
          statCard(int(stat.lowStock), "低库存", "var(--warn)", "低于预警阈值") +
        "</div>" +
        '<div class="filter-bar" style="margin-top:18px">' +
          '<input id="st-keyword" placeholder="商品 / PID / 规格" value="' + esc(f.keyword) + '"/>' +
          '<select id="st-level"><option value="">全部等级</option>' +
            '<option value="out"' + (f.level === "out" ? " selected" : "") + ">仅缺货</option>" +
            '<option value="low"' + (f.level === "low" ? " selected" : "") + ">仅低库存</option></select>" +
          '<button class="btn sm" id="st-search">查询</button>' +
          '<button class="btn ghost sm" id="st-reset">重置</button>' +
          '<span class="muted" id="st-picked">未选择 SKU</span>' +
          '<input id="st-count" type="number" value="50" style="max-width:90px" title="每个 SKU 补货数量"/>' +
          '<button class="mini-btn" id="st-batch">批量补货</button>' +
          '<button class="mini-btn" id="st-batch-threshold" title="把每个 SKU 补到预警阈值的 2 倍">补到阈值 ×2</button>' +
        "</div>" +
        '<div class="panel">' +
          table(['<input type="checkbox" id="st-check-all"/>', "商品", "规格", "规格说明", "剩余库存", "预警阈值", "等级", "操作"], rows, "库存充足，暂无预警", 940) +
        "</div>";

      box.querySelector("#st-refresh").addEventListener("click", renderStock);
      box.querySelector("#st-search").addEventListener("click", function () {
        f.keyword = document.getElementById("st-keyword").value.trim();
        f.level = document.getElementById("st-level").value;
        renderStock();
      });
      box.querySelector("#st-keyword").addEventListener("keydown", function (e) {
        if (e.key === "Enter") box.querySelector("#st-search").click();
      });
      box.querySelector("#st-reset").addEventListener("click", function () {
        state.filters.stock = { level: "", keyword: "" };
        renderStock();
      });
      box.querySelector("#st-export").addEventListener("click", function () {
        if (!list.length) { toast("没有可导出的预警 SKU"); return; }
        downloadCsv("stock-alert-" + todayStamp() + ".csv",
          ["PID", "商品", "规格", "规格说明", "库存", "预警阈值", "等级"],
          list.map(function (it) {
            return [it.pid, it.product_name, it.variant_name, it.spec, it.stock, it.low_stock_threshold,
              it.level === "out" ? "缺货" : "低库存"];
          }));
        toast("已导出 " + list.length + " 条预警");
      });
      box.querySelectorAll("[data-restock]").forEach(function (b) {
        b.addEventListener("click", function () { openRestock(b.getAttribute("data-restock"), b.getAttribute("data-variant")); });
      });
      box.querySelectorAll("[data-detail]").forEach(function (b) {
        b.addEventListener("click", function () { openProductDetail(b.getAttribute("data-detail")); });
      });

      function picks() {
        var out = [];
        box.querySelectorAll(".s-pick:checked").forEach(function (c) {
          out.push({
            pid: c.value,
            variant_name: c.getAttribute("data-variant"),
            threshold: parseInt(c.getAttribute("data-threshold"), 10) || 0,
          });
        });
        return out;
      }
      function sync() {
        var n = picks().length;
        box.querySelector("#st-picked").textContent = n ? "已选择 " + n + " 个 SKU" : "未选择 SKU";
      }
      box.querySelectorAll(".s-pick").forEach(function (c) { c.addEventListener("change", sync); });
      box.querySelector("#st-check-all").addEventListener("change", function (e) {
        box.querySelectorAll(".s-pick").forEach(function (c) { c.checked = e.target.checked; });
        sync();
      });
      function batchRestock(toThreshold) {
        var items = picks();
        if (!items.length) { toast("请先勾选要补货的 SKU"); return; }
        var count = parseInt(document.getElementById("st-count").value, 10) || 0;
        var payload = items.map(function (it) {
          return {
            pid: it.pid,
            variant_name: it.variant_name,
            count: toThreshold ? Math.max(1, it.threshold * 2) : count,
          };
        });
        api("/product/api/products/restock-batch", { method: "POST", body: JSON.stringify({ items: payload }) })
          .then(function (r) {
            if (!r || r.data.code !== 0) { toast(msgOf(r, "补货失败")); return; }
            var d2 = dataOf(r, {}) || {};
            toast("成功补货 " + int(d2.ok_count) + " 个 SKU" + (d2.failed_count ? "，失败 " + d2.failed_count + " 个" : ""));
            renderStock();
          });
      }
      box.querySelector("#st-batch").addEventListener("click", function () { batchRestock(false); });
      box.querySelector("#st-batch-threshold").addEventListener("click", function () { batchRestock(true); });
    });
  }

  // ----------------------------- 品牌管理 -----------------------------
  function renderBrands() {
    state.master = renderBrands;
    var box = document.getElementById("tab-brands");
    box.innerHTML = loading("正在加载品牌…");
    api("/product/api/brands").then(function (res) {
      if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "品牌加载失败")); return; }
      var brands = res.data.data || [];
      var totalProducts = brands.reduce(function (s, b) { return s + int(b.product_count); }, 0);
      var rows = brands.map(function (b) {
        var logo = /^(https?:\/\/|\/)/.test(String(b.logo || ""))
          ? '<img class="cell-img" src="' + esc(b.logo) + '"/>'
          : '<span style="font-size:20px">' + esc(b.logo || "🏷") + "</span>";
        return "<tr><td>" + logo + "</td><td><div>" + esc(b.name) + "</div>" +
          '<div class="cell-sub">' + esc(b.bid) + "</div></td><td>" + esc(b.slogan || "—") +
          "</td><td><button class='link-mini' data-products='" + esc(b.bid) + "'>" + int(b.product_count) + " 个</button>" +
          (b.intro ? '<div class="cell-sub">' + esc(String(b.intro).slice(0, 28)) + "</div>" : "") +
          "</td><td class='nowrap-actions'>" +
          "<button class='mini-btn' data-products='" + esc(b.bid) + "'>查看商品</button>" +
          "<button class='btn sm' data-edit='" + esc(b.bid) + "'>编辑</button>" +
          "<button class='mini-btn danger' data-del='" + esc(b.bid) + "'>删除</button></td></tr>";
      });
      box.innerHTML = pageHead("品牌管理", '<button class="btn" id="add-brand">＋ 新建品牌</button>') +
        '<div class="stat-grid">' +
          statCard(brands.length, "品牌数", "", "含未关联商品的品牌") +
          statCard(totalProducts, "已归属商品", "", "按商品 brand_id 统计") +
          statCard(brands.filter(function (b) { return !int(b.product_count); }).length, "空品牌", "", "可用于新建商品") +
        "</div>" +
        '<div class="panel" style="margin-top:18px">' +
        table(["logo", "名称", "主张", "商品数", "操作"], rows, "暂无品牌", 860) + "</div>";
      box.querySelectorAll("[data-products]").forEach(function (b) {
        b.addEventListener("click", function () {
          gotoTab("products", { productsFilter: { brand: b.getAttribute("data-products") } });
        });
      });
      box.querySelector("#add-brand").addEventListener("click", function () { openBrandModal(null); });
      box.querySelectorAll("[data-edit]").forEach(function (b) {
        b.addEventListener("click", function () { openBrandModal(b.getAttribute("data-edit")); });
      });
      box.querySelectorAll("[data-del]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("确认删除该品牌？其商品将解除品牌归属。")) return;
          api("/product/api/brands/" + encodeURIComponent(b.getAttribute("data-del")), { method: "DELETE" })
            .then(function (r) { toast(msgOf(r, "已删除")); if (r.data.code === 0) renderBrands(); });
        });
      });
    });
  }

  function openBrandModal(bid) {
    var isEdit = !!bid;
    var b = null;
    var load = isEdit
      ? api("/product/api/brands/" + encodeURIComponent(bid)).then(function (r) { if (r.data.code === 0) b = r.data.data; })
      : Promise.resolve();
    load.then(function () {
      openForm(isEdit ? "编辑品牌" : "新建品牌", [
        { key: "bid", label: "品牌编码（唯一，留空自动生成）", value: b ? b.bid : "", hint: isEdit ? "编码不可修改" : "" },
        { key: "name", label: "名称", value: b ? b.name : "", required: true },
        { type: "group", fields: [
          { key: "logo", label: "logo（emoji 或图片 URL）", value: b ? b.logo : "" },
          { key: "slogan", label: "主张 / slogan", value: b ? b.slogan : "" },
        ] },
        { key: "intro", label: "品牌简介", type: "textarea", value: b ? b.intro : "" },
      ], function (v) {
        var payload = { name: v.name, logo: v.logo, slogan: v.slogan, intro: v.intro };
        if (!isEdit && v.bid) payload.bid = v.bid;
        var req = isEdit
          ? api("/product/api/brands/" + encodeURIComponent(b.bid), { method: "PUT", body: JSON.stringify(payload) })
          : api("/product/api/brands", { method: "POST", body: JSON.stringify(payload) });
        req.then(function (r) {
          toast(msgOf(r, "保存失败"));
          if (r.data.code === 0) { closeModal(); renderBrands(); }
        });
      });
    });
  }

  // ----------------------------- 优惠券 -----------------------------
  function renderCoupons() {
    state.master = renderCoupons;
    var box = document.getElementById("tab-coupons");
    box.innerHTML = loading("正在加载优惠券…");
    var f = state.filters.coupons;
    api("/coupon/api/coupons/admin/all").then(function (res) {
      if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "优惠券加载失败")); return; }
      var all = res.data.data || [];
      var list = all.filter(function (c) {
        if (f.active === "1" && !c.active) return false;
        if (f.active === "0" && c.active) return false;
        if (f.keyword) {
          var hay = [c.code, c.title, c.type].join(" ");
          if (hay.indexOf(f.keyword) < 0) return false;
        }
        return true;
      });
      if (f.sort === "claimed") list = list.slice().sort(function (a, b) { return int(b.claimed) - int(a.claimed); });
      var claimed = all.reduce(function (s, c) { return s + int(c.claimed); }, 0);
      var totalQuota = all.reduce(function (s, c) { return s + int(c.total); }, 0);
      var typeLabel = { full_reduce: "满减", discount: "折扣", fixed: "立减" };
      var rows = list.map(function (c) {
        var valDesc = c.type === "discount"
          ? (Number(c.value) * 10) + " 折" + (c.max_discount ? "（封顶" + money(c.max_discount) + "）" : "")
          : money(c.value);
        return "<tr><td><div>" + esc(c.code) + " <button class='link-mini' data-copy='" + esc(c.code) + "'>复制</button></div>" +
          "<div class='cell-sub'>" + esc(c.title) + "</div></td>" +
          "<td>" + (typeLabel[c.type] || c.type) + "</td><td>" + (c.threshold ? "满" + money(c.threshold) : "无门槛") + "</td>" +
          "<td>" + valDesc + "</td><td>" + int(c.claimed) + " / " + (int(c.total) || "∞") + "</td>" +
          "<td>" + onOffTag(c.active) + "</td><td class='nowrap-actions'>" +
          "<button class='btn sm' data-edit='" + esc(c.code) + "'>编辑</button>" +
          "<button class='mini-btn' data-on='" + esc(c.code) + "' data-active='" + (c.active ? "1" : "0") + "'>" + (c.active ? "停用" : "启用") + "</button>" +
          "<button class='mini-btn' data-records='" + esc(c.code) + "'>领取记录</button>" +
          "<button class='mini-btn danger' data-del='" + esc(c.code) + "'>删除</button>" +
          "</td></tr>";
      });
      box.innerHTML = pageHead("优惠券", '<button class="btn" id="add-coupon">＋ 新建优惠券</button>') +
        '<div class="stat-grid">' +
          statCard(all.length, "券模板", "", "启用 " + all.filter(function (c) { return c.active; }).length + " 个") +
          statCard(claimed, "累计领取", "", "发放总量 " + (totalQuota || "不限")) +
          statCard(totalQuota ? Math.round(claimed / totalQuota * 100) + "%" : "—", "领取进度", "", "已领 / 配额") +
          statCard(all.filter(function (c) { return int(c.total) > 0 && int(c.claimed) >= int(c.total); }).length, "已领完", "", "可追加配额") +
        "</div>" +
        '<div class="filter-bar" style="margin-top:18px">' +
          '<input id="c-keyword" placeholder="券码 / 标题" value="' + esc(f.keyword) + '"/>' +
          '<select id="c-active"><option value="">全部状态</option>' +
            '<option value="1"' + (f.active === "1" ? " selected" : "") + ">仅启用</option>" +
            '<option value="0"' + (f.active === "0" ? " selected" : "") + ">仅停用</option></select>" +
          '<select id="c-sort"><option value="default"' + (f.sort !== "claimed" ? " selected" : "") + ">默认排序</option>" +
            '<option value="claimed"' + (f.sort === "claimed" ? " selected" : "") + ">按领取量</option></select>" +
          '<button class="btn sm" id="c-search">查询</button>' +
          '<button class="btn ghost sm" id="c-reset">重置</button>' +
        "</div>" +
        table(["编码 / 标题", "类型", "门槛", "优惠", "已领 / 总量", "状态", "操作"], rows, "暂无优惠券", 940);

      box.querySelector("#add-coupon").addEventListener("click", function () { openCouponModal(null); });
      function applyFilters() {
        f.keyword = document.getElementById("c-keyword").value.trim();
        f.active = document.getElementById("c-active").value;
        f.sort = document.getElementById("c-sort").value;
        renderCoupons();
      }
      box.querySelector("#c-search").addEventListener("click", applyFilters);
      box.querySelector("#c-keyword").addEventListener("keydown", function (e) {
        if (e.key === "Enter") applyFilters();
      });
      box.querySelector("#c-reset").addEventListener("click", function () {
        state.filters.coupons = { keyword: "", active: "", sort: "default" };
        renderCoupons();
      });
      box.querySelectorAll("[data-copy]").forEach(function (b) {
        b.addEventListener("click", function () { copyText(b.getAttribute("data-copy")); });
      });
      box.querySelectorAll("[data-edit]").forEach(function (b) {
        b.addEventListener("click", function () {
          var c = all.filter(function (x) { return x.code === b.getAttribute("data-edit"); })[0];
          openCouponModal(c);
        });
      });
      box.querySelectorAll("[data-on]").forEach(function (b) {
        b.addEventListener("click", function () {
          var code = b.getAttribute("data-on");
          var next = b.getAttribute("data-active") !== "1";
          api("/coupon/api/coupons/" + encodeURIComponent(code), {
            method: "PUT", body: JSON.stringify({ active: next }),
          }).then(function (r) { toast(msgOf(r, "已更新")); if (r.data.code === 0) renderCoupons(); });
        });
      });
      box.querySelectorAll("[data-records]").forEach(function (b) {
        b.addEventListener("click", function () { openCouponRecords(b.getAttribute("data-records")); });
      });
      box.querySelectorAll("[data-del]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("删除该优惠券？用户已领取记录也会清理。")) return;
          api("/coupon/api/coupons/" + encodeURIComponent(b.getAttribute("data-del")), { method: "DELETE" })
            .then(function (r) { toast(msgOf(r, "已删除")); if (r.data.code === 0) renderCoupons(); });
        });
      });
    });
  }

  function openCouponModal(c) {
    var isEdit = !!c;
    openForm(isEdit ? "编辑优惠券 · " + c.code : "新建优惠券", [
      { key: "code", label: "编码（唯一）", value: c ? c.code : "", required: !isEdit, hint: isEdit ? "编码不可修改" : "如 FULL500_50" },
      { key: "title", label: "标题", value: c ? c.title : "", required: true, placeholder: "如 满500减50" },
      { type: "group", fields: [
        { key: "type", label: "类型", type: "select", value: c ? c.type : "full_reduce", options: [
          { value: "full_reduce", label: "满减" }, { value: "discount", label: "折扣" }, { value: "fixed", label: "立减" },
        ] },
        { key: "threshold", label: "使用门槛金额", type: "number", step: "0.01", value: c ? c.threshold : 0 },
      ] },
      { type: "group", fields: [
        { key: "value", label: "优惠值（折扣率 0.9=9折）", type: "number", step: "0.01", value: c ? c.value : 0 },
        { key: "max_discount", label: "折扣封顶（0 不封顶）", type: "number", step: "0.01", value: c ? c.max_discount : 0 },
      ] },
      { type: "group", fields: [
        { key: "total", label: "发放总量（0 不限）", type: "number", value: c ? c.total : 100 },
        { key: "per_user", label: "每人限领", type: "number", value: c ? c.per_user : 1 },
      ] },
    ], function (v) {
      if (isEdit) {
        api("/coupon/api/coupons/" + encodeURIComponent(c.code), {
          method: "PUT", body: JSON.stringify({
            title: v.title, type: v.type, threshold: v.threshold, value: v.value,
            max_discount: v.max_discount, total: v.total, per_user: v.per_user,
          }),
        }).then(function (r) {
          toast(msgOf(r, "保存失败"));
          if (r.data.code === 0) { closeModal(); renderCoupons(); }
        });
        return;
      }
      api("/coupon/api/coupons", {
        method: "POST", body: JSON.stringify({
          code: v.code.toUpperCase(), title: v.title, type: v.type, threshold: v.threshold,
          value: v.value, max_discount: v.max_discount, total: v.total, per_user: v.per_user,
        }),
      }).then(function (r) {
        toast(msgOf(r, "创建失败"));
        if (r.data.code === 0) { closeModal(); renderCoupons(); }
      });
    }, { saveText: isEdit ? "保存" : "创建" });
  }

  function openCouponRecords(code) {
    api("/coupon/api/coupons/" + encodeURIComponent(code) + "/records").then(function (res) {
      var list = arrOf(res);
      var usedCount = list.filter(function (r) { return r.used; }).length;
      var rows = list.map(function (r) {
        return "<tr><td>" + esc(r.owner) + "</td><td>" + (r.used ? '<span class="tag on">已使用</span>' : '<span class="tag pending">未使用</span>') +
          "</td><td>" + esc(fmt(r.claimed_at)) + "</td><td>" + esc(fmt(r.used_at)) + "</td></tr>";
      });
      modal("<h3>领取记录 · " + esc(code) + "</h3>" +
        '<div class="stat-grid">' +
          statCard(list.length, "领取人次", "", "按用户去重") +
          statCard(usedCount, "已核销", "", "核销率 " + (list.length ? Math.round(usedCount / list.length * 100) : 0) + "%") +
          statCard(list.length - usedCount, "未使用", "", "可提醒用户使用") +
        "</div>" +
        '<div style="margin-top:14px">' +
        table(["用户", "状态", "领取时间", "使用时间"], rows, "暂无领取记录", 620) + "</div>" +
        '<div class="modal-actions"><button class="btn" id="cr-close">关闭</button></div>');
      document.getElementById("cr-close").addEventListener("click", closeModal);
    });
  }

  // ----------------------------- 秒杀 / 拼团 -----------------------------
  function renderMarketing() {
    state.master = renderMarketing;
    var box = document.getElementById("tab-marketing");
    box.innerHTML = pageHead("秒杀 / 拼团", "") +
      subTabs([{ key: "seckill", label: "秒杀活动" }, { key: "groupbuy", label: "拼团活动" }], state.marketingView) +
      '<div id="mk-body">' + loading() + "</div>";
    bindSubTabs(box, function (key) { state.marketingView = key; renderMarketing(); });
    if (state.marketingView === "groupbuy") renderGroupbuy(document.getElementById("mk-body"));
    else renderSeckill(document.getElementById("mk-body"));
  }

  // 活动时间窗口 -> 运营视角状态
  function activityState(a) {
    var now = Date.now();
    var start = a.start_time ? Date.parse(String(a.start_time).replace(" ", "T")) : 0;
    var end = a.end_time ? Date.parse(String(a.end_time).replace(" ", "T")) : 0;
    if (start && now < start) return { key: "soon", label: "未开始", cls: "tag pending" };
    if (end && now > end) return { key: "end", label: "已结束", cls: "tag off" };
    return { key: "running", label: "进行中", cls: "tag on" };
  }

  function renderSeckill(body) {
    body.innerHTML = loading("正在加载秒杀活动…");
    api("/seckill/api/seckill/activities").then(function (res) {
      if (!res || res.data.code !== 0) { body.innerHTML = failBox(msgOf(res, "秒杀活动加载失败")); return; }
      var list = res.data.data || [];
      loadBriefs(list.map(function (a) { return a.pid; })).then(function () {
        var running = 0, sold = 0, stock = 0;
        list.forEach(function (a) {
          if (a.enabled && activityState(a).key === "running") running++;
          sold += int(a.sold);
          stock += int(a.total_stock);
        });
        var rows = list.map(function (a) {
          var st = activityState(a);
          return "<tr><td><div>" + esc(a.title) + "</div><div class='cell-sub'>" +
            (a.pid ? esc(pidLabel(a.pid)) + " · " + esc(a.pid) : "未绑定商品") + "</div></td>" +
            "<td>" + money(a.seckill_price) + "</td>" +
            "<td><div>" + int(a.sold) + " / " + int(a.total_stock) + "</div><div class='bar-mini'><i style='width:" + pct(a.sold, a.total_stock) + "%'></i></div></td>" +
            "<td>" + (a.per_limit || 1) + "</td><td class='muted nowrap'>" + esc(fmt(a.start_time)) + "<br/>" + esc(fmt(a.end_time)) + "</td>" +
            "<td><span class='" + st.cls + "'>" + st.label + "</span>" +
            (a.enabled ? "" : '<div class="cell-sub">已停用</div>') + "</td>" +
            "<td class='nowrap-actions'>" +
            "<button class='mini-btn' data-restock='" + a.id + "'>补库存</button>" +
            "<button class='mini-btn' data-toggle='" + a.id + "' data-enabled='" + (a.enabled ? "1" : "0") + "'>" + (a.enabled ? "停用" : "启用") + "</button>" +
            "</td></tr>";
        });
        body.innerHTML =
          '<div class="stat-grid">' +
            statCard(list.length, "秒杀活动", "", "启用 " + list.filter(function (a) { return a.enabled; }).length + " 个") +
            statCard(running, "进行中", running ? "var(--ok)" : "", "按活动时间实时判断") +
            statCard(sold, "累计售出", "", "总库存 " + stock) +
            statCard(stock ? Math.round(sold / stock * 100) + "%" : "—", "售罄进度", "", "已售 / 活动库存") +
          "</div>" +
          '<div class="filter-bar" style="margin-top:16px"><button class="btn" id="sk-add">＋ 新建秒杀活动</button></div>' +
          table(["活动", "秒杀价", "已售 / 库存", "限购", "起止时间", "状态", "操作"], rows, "暂无秒杀活动", 1040);
        body.querySelector("#sk-add").addEventListener("click", openSeckillModal);
        body.querySelectorAll("[data-toggle]").forEach(function (b) {
          b.addEventListener("click", function () {
            var next = b.getAttribute("data-enabled") !== "1";
            api("/seckill/api/seckill/activities/" + b.getAttribute("data-toggle") + "/toggle", {
              method: "PUT", body: JSON.stringify({ enabled: next }),
            }).then(function (r) { toast(msgOf(r, "已更新")); if (r.data.code === 0) renderSeckill(body); });
          });
        });
        body.querySelectorAll("[data-restock]").forEach(function (b) {
          b.addEventListener("click", function () {
            openForm("秒杀活动补库存", [{ key: "count", label: "增加库存数量", type: "number", value: 10, required: true }], function (v) {
              api("/seckill/api/seckill/activities/" + b.getAttribute("data-restock") + "/restock", {
                method: "POST", body: JSON.stringify({ count: parseInt(v.count, 10) }),
              }).then(function (r) {
                toast(msgOf(r, "已补库存"));
                if (r.data.code === 0) { closeModal(); renderSeckill(body); }
              });
            }, { saveText: "确认" });
          });
        });
      });
    });
  }

  function dtValue(v) {
    if (!v) return "";
    var s = String(v).replace("T", " ");
    return s.length === 16 ? s + ":00" : s;
  }

  function dtInput(v) {
    if (!v) return "";
    return String(v).replace(" ", "T").slice(0, 16);
  }

  function openSeckillModal() {
    openForm("新建秒杀活动", [
      { key: "title", label: "活动标题", required: true, placeholder: "如 618 限时秒杀" },
      { type: "group", fields: [
        { key: "pid", label: "商品", type: "product", placeholder: "可搜索选择商品", fill: { seckill_price: "price" } },
        { key: "seckill_price", label: "秒杀价", type: "number", step: "0.01", required: true },
      ] },
      { type: "group", fields: [
        { key: "total_stock", label: "活动库存", type: "number", required: true, value: 100 },
        { key: "per_limit", label: "每人限购", type: "number", value: 1 },
      ] },
      { type: "group", fields: [
        { key: "start_time", label: "开始时间", type: "datetime" },
        { key: "end_time", label: "结束时间", type: "datetime" },
      ] },
    ], function (v) {
      api("/seckill/api/seckill/activities", {
        method: "POST", body: JSON.stringify({
          title: v.title, pid: v.pid, seckill_price: v.seckill_price,
          total_stock: parseInt(v.total_stock, 10), per_limit: parseInt(v.per_limit, 10),
          start_time: dtValue(v.start_time), end_time: dtValue(v.end_time),
        }),
      }).then(function (r) {
        toast(msgOf(r, "创建失败"));
        if (r.data.code === 0) { closeModal(); renderMarketing(); }
      });
    }, { saveText: "创建" });
  }

  function renderGroupbuy(body) {
    body.innerHTML = loading("正在加载拼团活动…");
    api("/groupbuy/api/groupbuy/activities").then(function (res) {
      if (!res || res.data.code !== 0) { body.innerHTML = failBox(msgOf(res, "拼团活动加载失败")); return; }
      var list = res.data.data || [];
      loadBriefs(list.map(function (a) { return a.pid; })).then(function () {
        var running = 0, sold = 0, stock = 0;
        list.forEach(function (a) {
          if (a.enabled && activityState(a).key === "running") running++;
          sold += int(a.sold);
          stock += int(a.total_stock);
        });
        var rows = list.map(function (a) {
          var st = activityState(a);
          return "<tr><td><div>" + esc(a.title) + "</div><div class='cell-sub'>" +
            (a.pid ? esc(pidLabel(a.pid)) + " · " + esc(a.pid) : "未绑定商品") + "</div></td>" +
            "<td>" + money(a.group_price) + "</td><td>" + (a.group_size || 2) + " 人团</td>" +
            "<td><div>" + int(a.sold) + " / " + int(a.total_stock) + "</div><div class='bar-mini'><i style='width:" + pct(a.sold, a.total_stock) + "%'></i></div></td>" +
            "<td>" + (a.valid_hours || 24) + " 小时</td><td class='muted nowrap'>" + esc(fmt(a.start_time)) + "<br/>" + esc(fmt(a.end_time)) + "</td>" +
            "<td><span class='" + st.cls + "'>" + st.label + "</span>" +
            (a.enabled ? "" : '<div class="cell-sub">已停用</div>') + "</td>" +
            "<td class='nowrap-actions'>" +
            "<button class='mini-btn' data-groups='" + a.id + "'>查看团</button>" +
            "<button class='mini-btn' data-restock='" + a.id + "'>补库存</button>" +
            "<button class='mini-btn' data-toggle='" + a.id + "' data-enabled='" + (a.enabled ? "1" : "0") + "'>" + (a.enabled ? "停用" : "启用") + "</button>" +
            "</td></tr>";
        });
        body.innerHTML =
          '<div class="stat-grid">' +
            statCard(list.length, "拼团活动", "", "启用 " + list.filter(function (a) { return a.enabled; }).length + " 个") +
            statCard(running, "进行中", running ? "var(--ok)" : "", "按活动时间实时判断") +
            statCard(sold, "累计成团销量", "", "总库存 " + stock) +
            statCard(stock ? Math.round(sold / stock * 100) + "%" : "—", "售罄进度", "", "已售 / 活动库存") +
          "</div>" +
          '<div class="filter-bar" style="margin-top:16px"><button class="btn" id="gb-add">＋ 新建拼团活动</button></div>' +
          table(["活动", "拼团价", "成团人数", "已售 / 库存", "有效期", "起止时间", "状态", "操作"], rows, "暂无拼团活动", 1120);
        body.querySelector("#gb-add").addEventListener("click", openGroupbuyModal);
        body.querySelectorAll("[data-toggle]").forEach(function (b) {
          b.addEventListener("click", function () {
            var next = b.getAttribute("data-enabled") !== "1";
            api("/groupbuy/api/groupbuy/activities/" + b.getAttribute("data-toggle") + "/toggle", {
              method: "PUT", body: JSON.stringify({ enabled: next }),
            }).then(function (r) { toast(msgOf(r, "已更新")); if (r.data.code === 0) renderGroupbuy(body); });
          });
        });
        body.querySelectorAll("[data-restock]").forEach(function (b) {
          b.addEventListener("click", function () {
            openForm("拼团活动补库存", [{ key: "count", label: "增加库存数量", type: "number", value: 10, required: true }], function (v) {
              api("/groupbuy/api/groupbuy/activities/" + b.getAttribute("data-restock") + "/restock", {
                method: "POST", body: JSON.stringify({ count: parseInt(v.count, 10) }),
              }).then(function (r) {
                toast(msgOf(r, "已补库存"));
                if (r.data.code === 0) { closeModal(); renderGroupbuy(body); }
              });
            }, { saveText: "确认" });
          });
        });
        body.querySelectorAll("[data-groups]").forEach(function (b) {
          b.addEventListener("click", function () { openGroupList(b.getAttribute("data-groups")); });
        });
      });
    });
  }

  function openGroupbuyModal() {
    openForm("新建拼团活动", [
      { key: "title", label: "活动标题", required: true, placeholder: "如 3 人成团" },
      { type: "group", fields: [
        { key: "pid", label: "商品", type: "product", placeholder: "可搜索选择商品", fill: { group_price: "price" } },
        { key: "group_price", label: "拼团价", type: "number", step: "0.01", required: true },
      ] },
      { type: "group", fields: [
        { key: "group_size", label: "成团人数（≥2）", type: "number", value: 3, required: true },
        { key: "total_stock", label: "活动库存", type: "number", value: 100, required: true },
      ] },
      { type: "group", fields: [
        { key: "valid_hours", label: "成团有效期（小时）", type: "number", value: 24 },
        { key: "start_time", label: "开始时间", type: "datetime" },
      ] },
      { key: "end_time", label: "结束时间", type: "datetime" },
    ], function (v) {
      api("/groupbuy/api/groupbuy/activities", {
        method: "POST", body: JSON.stringify({
          title: v.title, pid: v.pid, group_price: v.group_price,
          group_size: parseInt(v.group_size, 10), total_stock: parseInt(v.total_stock, 10),
          valid_hours: parseInt(v.valid_hours, 10) || 24,
          start_time: dtValue(v.start_time), end_time: dtValue(v.end_time),
        }),
      }).then(function (r) {
        toast(msgOf(r, "创建失败"));
        if (r.data.code === 0) { closeModal(); renderMarketing(); }
      });
    }, { saveText: "创建" });
  }

  function openGroupList(activityId) {
    api("/groupbuy/api/groupbuy/groups?activity_id=" + encodeURIComponent(activityId)).then(function (res) {
      var list = arrOf(res);
      var success = list.filter(function (g) { return g.success; }).length;
      var expired = list.filter(function (g) { return !g.success && g.expired; }).length;
      var rows = list.map(function (g) {
        var names = (g.members || []).map(function (m) { return m.username; }).join("、");
        var state = g.success ? '<span class="tag on">已成团</span>' : (g.expired ? '<span class="tag off">已过期</span>' : '<span class="tag pending">进行中</span>');
        return "<tr><td>" + esc(g.group_no) + "</td><td>" + esc(names || "—") +
          "</td><td>" + (g.paid_count || 0) + " / " + (g.group_size || 0) + "（还差 " + (g.remaining || 0) + " 人）" +
          "</td><td>" + state + "</td><td>" + esc(fmt(g.expire_at)) + "</td></tr>";
      });
      modal("<h3>拼团明细 · 活动 #" + esc(activityId) + "</h3>" +
        '<div class="stat-grid">' +
          statCard(list.length, "团总数", "", "含已结束") +
          statCard(success, "已成团", success ? "var(--ok)" : "", "成团率 " + (list.length ? Math.round(success / list.length * 100) : 0) + "%") +
          statCard(expired, "已过期", expired ? "var(--danger)" : "", "未在有效期内成团") +
        "</div>" +
        '<div style="margin-top:14px">' +
        table(["团号", "成员", "已付 / 成团", "状态", "到期"], rows, "暂无拼团记录", 640) + "</div>" +
        '<div class="modal-actions"><button class="btn" id="gl-close">关闭</button></div>');
      document.getElementById("gl-close").addEventListener("click", closeModal);
    });
  }

  // ----------------------------- 直播管理 -----------------------------
  function renderLive() {
    state.master = renderLive;
    var box = document.getElementById("tab-live");
    var f = state.filters.live;
    box.innerHTML = loading("正在加载直播间…");
    api("/live/api/live/rooms").then(function (res) {
      if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "直播间加载失败")); return; }
      var all = res.data.data || [];
      var list = all.filter(function (r) { return !f.status || r.status === f.status; });
      var counts = { live: 0, upcoming: 0, ended: 0 };
      all.forEach(function (r) { counts[r.status] = int(counts[r.status]) + 1; });
      var totalViewers = all.reduce(function (s, r) { return s + int(r.viewers); }, 0);
      var rows = list.map(function (r) {
        var tag = r.status === "live" ? '<span class="tag live">直播中</span>'
          : r.status === "upcoming" ? '<span class="tag upcoming">未开播</span>' : '<span class="tag off">已结束</span>';
        return "<tr><td><div>" + esc(r.title) + "</div><div class='cell-sub'>主播 " + esc(r.anchor || "—") +
          (r.cover ? " · 已设置封面" : "") + "</div></td>" +
          "<td>" + tag + "</td><td>" + int(r.viewers) + "</td><td class='muted nowrap'>" +
          esc(fmt(r.start_time)) + "<br/>" + esc(fmt(r.end_time)) + "</td>" +
          "<td class='nowrap-actions'>" +
          (r.status === "upcoming" ? "<button class='btn sm ok' data-start='" + r.id + "'>开播</button>" : "") +
          (r.status === "live" ? "<button class='btn sm danger' data-end='" + r.id + "'>下播</button>" : "") +
          "<button class='mini-btn' data-products='" + r.id + "'>商品</button>" +
          "<button class='mini-btn' data-edit='" + r.id + "'>编辑</button>" +
          (r.play_url ? "<button class='mini-btn' data-copy='" + esc(r.play_url) + "'>复制播放地址</button>" : "") +
          "</td></tr>";
      });
      box.innerHTML = pageHead("直播管理", '<button class="btn" id="lv-add">＋ 创建直播间</button>') +
        '<div class="stat-grid">' +
          statCard(counts.live || 0, "直播中", counts.live ? "var(--danger)" : "", "实时在线推流") +
          statCard(counts.upcoming || 0, "待开播", "", "已排期直播间") +
          statCard(counts.ended || 0, "已结束", "", "可回看数据") +
          statCard(totalViewers, "累计观看", "", "全部直播间") +
        "</div>" +
        '<div class="quick-chips" style="margin-top:16px">' +
          [["", "全部", all.length], ["live", "直播中", counts.live || 0], ["upcoming", "未开播", counts.upcoming || 0], ["ended", "已结束", counts.ended || 0]]
            .map(function (it) {
              return '<button class="quick-chip' + (f.status === it[0] ? " active" : "") + '" data-lvstatus="' + it[0] + '">' +
                esc(it[1]) + "<b>" + it[2] + "</b></button>";
            }).join("") + "</div>" +
        table(["直播间", "状态", "观看", "时间", "操作"], rows,
          f.status ? "该状态下暂无直播间" : "暂无直播间", 1000);
      box.querySelector("#lv-add").addEventListener("click", function () { openLiveModal(null); });
      box.querySelectorAll("[data-lvstatus]").forEach(function (b) {
        b.addEventListener("click", function () { f.status = b.getAttribute("data-lvstatus"); renderLive(); });
      });
      box.querySelectorAll("[data-start]").forEach(function (b) {
        b.addEventListener("click", function () { liveAction(b.getAttribute("data-start"), "start"); });
      });
      box.querySelectorAll("[data-end]").forEach(function (b) {
        b.addEventListener("click", function () { liveAction(b.getAttribute("data-end"), "end"); });
      });
      box.querySelectorAll("[data-products]").forEach(function (b) {
        b.addEventListener("click", function () { openLiveProducts(b.getAttribute("data-products")); });
      });
      box.querySelectorAll("[data-edit]").forEach(function (b) {
        b.addEventListener("click", function () {
          var room = all.filter(function (x) { return String(x.id) === b.getAttribute("data-edit"); })[0];
          openLiveModal(room);
        });
      });
      box.querySelectorAll("[data-copy]").forEach(function (b) {
        b.addEventListener("click", function () { copyText(b.getAttribute("data-copy")); });
      });
    });
  }

  function liveAction(id, action) {
    if (action === "end" && !confirm("确认结束直播？")) return;
    api("/live/api/live/rooms/" + id + "/" + action, { method: "PUT" }).then(function (r) {
      toast(msgOf(r, "操作失败"));
      if (r.data.code === 0) renderLive();
    });
  }

  function openLiveModal(room) {
    var isEdit = !!room;
    openForm(isEdit ? "编辑直播间 · " + room.title : "创建直播间", [
      { key: "title", label: "直播标题", required: true, value: room ? room.title : "" },
      { type: "group", fields: [
        { key: "anchor", label: "主播", placeholder: "可选", value: room ? room.anchor : "" },
        { key: "cover", label: "封面图 URL", placeholder: "可选", value: room ? room.cover : "" },
      ] },
      { type: "group", fields: [
        { key: "start_time", label: "计划开播", type: "datetime", value: room ? dtInput(room.start_time) : "" },
        { key: "end_time", label: "计划结束", type: "datetime", value: room ? dtInput(room.end_time) : "" },
      ] },
      { type: "group", fields: [
        { key: "push_url", label: "推流地址", placeholder: "可选", value: room ? room.push_url : "" },
        { key: "play_url", label: "播放地址", placeholder: "可选", value: room ? room.play_url : "" },
      ] },
    ], function (v) {
      var payload = {
        title: v.title, anchor: v.anchor, cover: v.cover, push_url: v.push_url, play_url: v.play_url,
        start_time: dtValue(v.start_time), end_time: dtValue(v.end_time),
      };
      var req = isEdit
        ? api("/live/api/live/rooms/" + room.id, { method: "PUT", body: JSON.stringify(payload) })
        : api("/live/api/live/rooms", { method: "POST", body: JSON.stringify(payload) });
      req.then(function (r) {
        toast(msgOf(r, isEdit ? "保存失败" : "创建失败"));
        if (r.data.code === 0) { closeModal(); renderLive(); }
      });
    }, { saveText: isEdit ? "保存" : "创建" });
  }

  function openLiveProducts(roomId) {
    api("/live/api/live/rooms/" + roomId + "/products").then(function (res) {
      var list = arrOf(res);
      var rows = list.map(function (p) {
        return "<tr><td>" + esc(p.title) + "</td><td class='muted'>" + esc(p.pid) + "</td><td>" + money(p.price) +
          "</td><td><button class='mini-btn danger' data-delp='" + p.id + "'>移除</button></td></tr>";
      });
      var html = "<h3>直播商品 · 房间 #" + esc(roomId) + "</h3>" +
        '<div class="stat-grid">' +
          statCard(list.length, "讲解商品", "", "直播中可挂车") +
          statCard(money(list.reduce(function (s, p) { return s + Number(p.price || 0); }, 0)), "商品价格合计", "", "按直播价累加") +
        "</div>" +
        '<div style="margin-top:14px">' +
        table(["商品", "PID", "价格", "操作"], rows, "暂无直播商品", 520) + "</div>" +
        '<div class="sub-block"><div class="cell-title">添加商品</div>' +
          '<div class="picker-row"><input id="lp-search" placeholder="搜索商品名称 / PID 后回车"/>' +
            '<button class="mini-btn" id="lp-find">搜索</button></div>' +
          '<div class="picker-list" id="lp-results"></div>' +
        "</div>" +
        '<div class="row" style="margin-top:8px">' +
          '<div class="field"><label>商品 PID *</label><input id="lp-pid"/></div>' +
          '<div class="field"><label>商品标题 *</label><input id="lp-title"/></div>' +
          '<div class="field"><label>直播价</label><input id="lp-price" type="number" step="0.01" value="0"/></div>' +
        "</div>" +
        '<div class="modal-actions"><button class="btn ghost" id="lp-close">关闭</button>' +
        '<button class="btn" id="lp-add">添加商品</button></div>';
      modal(html);

      function searchProducts() {
        var kw = document.getElementById("lp-search").value.trim();
        var boxEl = document.getElementById("lp-results");
        boxEl.innerHTML = '<div class="muted" style="padding:6px">正在搜索…</div>';
        api("/product/api/products" + qs({ keyword: kw, limit: 10 })).then(function (r) {
          var items = ((dataOf(r, {}) || {}).list) || [];
          boxEl.innerHTML = items.length ? items.map(function (p, i) {
            return "<button type='button' class='picker-item' data-i='" + i + "'><span>" +
              esc((p.emoji ? p.emoji + " " : "") + p.name) + "</span><span class='muted'>" +
              esc(p.pid) + " · " + money(p.price) + "</span></button>";
          }).join("") : '<div class="muted" style="padding:6px">未找到商品</div>';
          boxEl.querySelectorAll("[data-i]").forEach(function (b) {
            b.addEventListener("click", function () {
              var p = items[parseInt(b.getAttribute("data-i"), 10)] || {};
              document.getElementById("lp-pid").value = p.pid || "";
              document.getElementById("lp-title").value = p.name || "";
              document.getElementById("lp-price").value = p.price || 0;
            });
          });
        });
      }
      document.getElementById("lp-find").addEventListener("click", searchProducts);
      document.getElementById("lp-search").addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); searchProducts(); }
      });
      document.getElementById("lp-close").addEventListener("click", closeModal);
      document.getElementById("lp-add").addEventListener("click", function () {
        var pid = document.getElementById("lp-pid").value.trim();
        var title = document.getElementById("lp-title").value.trim();
        if (!pid || !title) { toast("请选择商品或填写 PID 与标题"); return; }
        api("/live/api/live/rooms/" + roomId + "/products", {
          method: "POST", body: JSON.stringify({ pid: pid, title: title, price: parseFloat(document.getElementById("lp-price").value || 0) }),
        }).then(function (r) {
          toast(msgOf(r, "添加失败"));
          if (r.data.code === 0) openLiveProducts(roomId);
        });
      });
      document.querySelectorAll("[data-delp]").forEach(function (b) {
        b.addEventListener("click", function () {
          api("/live/api/live/products/" + b.getAttribute("data-delp"), { method: "DELETE" }).then(function (r) {
            toast(msgOf(r, "已移除"));
            if (r.data.code === 0) openLiveProducts(roomId);
          });
        });
      });
    });
  }

  // ----------------------------- 评价管理 -----------------------------
  // ----------------------------- 实名审核 -----------------------------
  var verifyStatus = "pending";

  function renderVerify() {
    state.master = renderVerify;
    var box = document.getElementById("tab-verify");
    if (!box) return;
    box.innerHTML = loading("正在加载实名认证申请…");
    api("/auth/api/verify/admin/list?status=" + encodeURIComponent(verifyStatus) + "&limit=200")
      .then(function (res) {
        if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "实名认证申请加载失败")); return; }
        var list = dataOf(res, []) || [];
        var rows = list.map(function (v) {
          var tag = v.status === "approved" ? '<span class="tag on">已通过</span>'
            : v.status === "rejected" ? '<span class="tag off">已驳回</span>'
              : '<span class="tag pending">待审核</span>';
          var ops = v.status === "approved" ? "<span class='muted'>—</span>"
            : "<button class='btn sm' data-approve='" + v.id + "'>通过</button>" +
              "<button class='mini-btn danger' data-reject='" + v.id + "'>驳回</button>";
          return "<tr><td>" + esc(v.username) +
            "</td><td>" + esc(v.realName || "—") +
            "</td><td>" + esc(v.idMask || "—") +
            "</td><td>" + esc(v.idType === "passport" ? "护照" : "身份证") +
            "</td><td>" + tag + (v.rejectReason ? "<div class='cell-sub'>" + esc(v.rejectReason) + "</div>" : "") +
            "</td><td class='muted nowrap'>" + esc(fmt(v.submittedAt)) +
            "</td><td class='muted nowrap'>" + (v.verifiedAt ? esc(fmt(v.verifiedAt)) : "—") +
            "</td><td class='nowrap-actions'>" + ops + "</td></tr>";
        });
        box.innerHTML = pageHead("实名认证审核",
          '<div class="quick-chips">' +
            [["pending", "待审核"], ["approved", "已通过"], ["rejected", "已驳回"], ["all", "全部"]]
              .map(function (it) {
                return '<button class="quick-chip' + (verifyStatus === it[0] ? " active" : "") +
                  '" data-vstatus="' + it[0] + '">' + it[1] + "</button>";
              }).join("") +
          "</div>") +
          table(["账号", "真实姓名", "证件号", "证件类型", "状态", "提交时间", "审核时间", "操作"],
            rows, "暂无实名认证申请", 1080);

        box.querySelectorAll("[data-vstatus]").forEach(function (b) {
          b.addEventListener("click", function () {
            verifyStatus = b.getAttribute("data-vstatus");
            renderVerify();
          });
        });
        box.querySelectorAll("[data-approve]").forEach(function (b) {
          b.addEventListener("click", function () {
            if (!confirm("确认通过该账号的实名认证？")) return;
            api("/auth/api/verify/admin/" + b.getAttribute("data-approve") + "/approve", { method: "POST" })
              .then(function (r) {
                toast(msgOf(r, "操作完成"));
                if (r.data.code === 0) renderVerify();
              });
          });
        });
        box.querySelectorAll("[data-reject]").forEach(function (b) {
          b.addEventListener("click", function () {
            var id = b.getAttribute("data-reject");
            openForm("驳回实名认证", [
              { key: "reason", label: "驳回原因", type: "textarea", required: true,
                placeholder: "将展示给用户，例如：证件照片不清晰" },
            ], function (v) {
              api("/auth/api/verify/admin/" + id + "/reject", {
                method: "POST", body: JSON.stringify({ reason: v.reason }),
              }).then(function (r) {
                toast(msgOf(r, "操作完成"));
                if (r.data.code === 0) { closeModal(); renderVerify(); }
              });
            }, { saveText: "确认驳回" });
          });
        });
      })
      .catch(function (e) { box.innerHTML = failBox(e.message || "加载失败"); });
  }

  function renderReviews() {
    state.master = renderReviews;
    var box = document.getElementById("tab-reviews");
    box.innerHTML = loading("正在加载评价…");
    var f = state.filters.reviews;
    var q = qs({
      page: state.pages.reviews, limit: 20,
      rating: f.rating, keyword: f.keyword, replied: f.replied,
    });
    Promise.all([
      api("/review/api/reviews/admin/all" + q),
      safeApi("/review/api/reviews/admin/stats"),
    ]).then(function (rs) {
      var res = rs[0];
      if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "评价加载失败")); return; }
      var d = res.data.data || {};
      var list = d.list || [];
      var stat = dataOf(rs[1], {}) || {};
      var dist = stat.distribution || {};
      loadBriefs(list.map(function (rv) { return rv.pid; })).then(function () {
        var rows = list.map(function (rv) {
          var stars = "★★★★★".slice(0, rv.rating) + "☆☆☆☆☆".slice(0, 5 - rv.rating);
          var imgs = (rv.images || []).map(function (u) { return '<img class="cell-img" src="' + esc(u) + '" style="width:34px;height:34px"/>'; }).join("");
          return "<tr><td>" + (rv.pid ? "<div>" + esc(pidLabel(rv.pid)) + "</div><div class='cell-sub'>" + esc(rv.pid) + "</div>" : "<span class='muted'>—</span>") +
            "</td><td>" + esc(rv.nickname) + "</td><td style='color:#f5a623;white-space:nowrap'>" + stars +
            "</td><td><div>" + esc((rv.content || "—").slice(0, 80)) + "</div>" +
            (rv.merchant_reply ? '<div class="cell-sub">商家回复：' + esc(rv.merchant_reply) + "</div>" : "") +
            "</td><td>" + (imgs || "<span class='muted'>—</span>") + "</td>" +
            "<td>" + (rv.replied ? '<span class="tag on">已回复</span>' : '<span class="tag pending">待回复</span>') + "</td>" +
            "<td class='muted nowrap'>" + esc(fmt(rv.created_at)) +
            "</td><td class='nowrap-actions'><button class='btn sm' data-reply='" + rv.id + "'>" + (rv.replied ? "修改回复" : "回复") + "</button>" +
            "<button class='mini-btn danger' data-del='" + rv.id + "'>删除</button></td></tr>";
        });
        box.innerHTML = pageHead("评价管理", '<button class="btn ghost sm" id="rv-export">导出 CSV</button>') +
          '<div class="stat-grid">' +
            statCard(int(stat.total), "评价总数", "", "带图 " + int(stat.withImages) + " 条") +
            statCard(Number(stat.avg || 0).toFixed(1), "平均评分", "", "满分 5 分") +
            statCard((stat.goodRate || 0) + "%", "好评率", "", "4-5 星占比") +
            statCard(int(stat.pendingReply), "待回复", int(stat.pendingReply) ? "var(--warn)" : "", "已回复 " + int(stat.replied)) +
          "</div>" +
          '<div class="quick-chips" style="margin-top:16px">' +
            [["", "全部", int(stat.total)]].concat([5, 4, 3, 2, 1].map(function (n) {
              return [String(n), n + " 星", int(dist[n])];
            })).map(function (it) {
              return '<button class="quick-chip' + (f.rating === it[0] ? " active" : "") + '" data-rating="' + it[0] + '">' +
                esc(it[1]) + "<b>" + it[2] + "</b></button>";
            }).join("") + "</div>" +
          '<div class="filter-bar">' +
            '<input id="rv-keyword" placeholder="评价内容 / 用户 / PID" value="' + esc(f.keyword) + '"/>' +
            '<select id="rv-replied"><option value="">全部回复状态</option>' +
              '<option value="0"' + (f.replied === "0" ? " selected" : "") + ">待回复</option>" +
              '<option value="1"' + (f.replied === "1" ? " selected" : "") + ">已回复</option></select>" +
            '<button class="btn sm" id="rv-search">查询</button>' +
            '<button class="btn ghost sm" id="rv-reset">重置</button>' +
          "</div>" +
          table(["商品", "用户", "评分", "内容", "图片", "回复状态", "时间", "操作"], rows, "暂无评价", 1120) +
          pagination(d.total, state.pages.reviews, 20, "reviews");

        box.querySelectorAll("[data-rating]").forEach(function (b) {
          b.addEventListener("click", function () {
            f.rating = b.getAttribute("data-rating");
            state.pages.reviews = 1;
            renderReviews();
          });
        });
        box.querySelector("#rv-search").addEventListener("click", function () {
          f.keyword = document.getElementById("rv-keyword").value.trim();
          f.replied = document.getElementById("rv-replied").value;
          state.pages.reviews = 1;
          renderReviews();
        });
        box.querySelector("#rv-keyword").addEventListener("keydown", function (e) {
          if (e.key === "Enter") box.querySelector("#rv-search").click();
        });
        box.querySelector("#rv-reset").addEventListener("click", function () {
          state.filters.reviews = { rating: "", keyword: "", replied: "" };
          state.pages.reviews = 1;
          renderReviews();
        });
        box.querySelector("#rv-export").addEventListener("click", function () {
          api("/review/api/reviews/admin/all" + qs({ limit: 200, rating: f.rating, keyword: f.keyword, replied: f.replied }))
            .then(function (r2) {
              var all = ((dataOf(r2, {}) || {}).list) || [];
              if (!all.length) { toast("没有可导出的评价"); return; }
              downloadCsv("reviews-" + todayStamp() + ".csv",
                ["PID", "商品", "用户", "评分", "内容", "商家回复", "是否带图", "时间"],
                all.map(function (rv) {
                  return [rv.pid, pidLabel(rv.pid), rv.nickname, rv.rating, rv.content,
                    rv.merchant_reply || "", (rv.images || []).length ? "是" : "否", rv.created_at];
                }));
              toast("已导出 " + all.length + " 条评价");
            });
        });
        box.querySelectorAll("[data-reply]").forEach(function (b) {
          b.addEventListener("click", function () {
            var rv = list.filter(function (x) { return String(x.id) === b.getAttribute("data-reply"); })[0] || {};
            openForm("回复评价 · " + (rv.nickname || ""), [
              { key: "content", label: "回复内容", type: "textarea", required: true,
                value: rv.merchant_reply || "", placeholder: "将展示在小程序评价下方" },
            ], function (v) {
              api("/review/api/reviews/" + b.getAttribute("data-reply") + "/reply", {
                method: "POST", body: JSON.stringify({ content: v.content }),
              }).then(function (r) {
                toast(msgOf(r, "回复失败"));
                if (r.data.code === 0) { closeModal(); renderReviews(); }
              });
            }, { saveText: "提交回复" });
          });
        });
        box.querySelectorAll("[data-del]").forEach(function (b) {
          b.addEventListener("click", function () {
            if (!confirm("确认删除该评价？")) return;
            api("/review/api/reviews/" + b.getAttribute("data-del"), { method: "DELETE" })
              .then(function (r) { toast(msgOf(r, "已删除")); if (r.data.code === 0) renderReviews(); });
          });
        });
        bindPagination(box, "reviews", renderReviews);
      });
    });
  }

  // ----------------------------- 社区运营 -----------------------------
  function renderCommunity() {
    state.master = renderCommunity;
    var box = document.getElementById("tab-community");
    box.innerHTML = loading("正在加载社区内容…");
    var f = state.filters.community;
    Promise.all([
      api("/community/api/community/posts" + qs({
        sort: f.sort, status: f.status, keyword: f.keyword, topic: f.topic,
        page: state.pages.community, limit: 20,
      })),
      safeApi("/community/api/community/admin/stats"),
      safeApi("/community/api/community/topics"),
    ]).then(function (rs) {
      var res = rs[0];
      if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "社区内容加载失败")); return; }
      var d = res.data.data || {};
      var list = d.list || [];
      var stat = dataOf(rs[1], {}) || {};
      var topics = arrOf(rs[2]);
      loadBriefs(list.map(function (p) { return p.pid; })).then(function () {
        var rows = list.map(function (p) {
          var badge = p.status === "top" ? '<span class="tag top">置顶</span>'
            : p.status === "hidden" ? '<span class="tag hidden">已隐藏</span>' : '<span class="tag on">正常</span>';
          var imgs = (p.images || []).map(function (u) { return '<img class="cell-img" src="' + esc(u) + '" style="width:34px;height:34px"/>'; }).join("");
          var topicTags = (p.topics || []).map(function (t) { return '<span class="chip small">#' + esc(t) + "</span>"; }).join(" ");
          return "<tr><td><div style='font-weight:600'>" + esc(p.title || "(无标题)") + "</div>" +
            "<div class='cell-sub'>" + esc((p.content || "").slice(0, 60)) + "</div>" +
            (imgs ? "<div>" + imgs + "</div>" : "") +
            (p.pid ? "<div class='cell-sub'>关联商品：" + esc(pidLabel(p.pid)) + "</div>" : "") +
            (topicTags ? "<div style='margin-top:4px'>" + topicTags + "</div>" : "") + "</td>" +
            "<td>" + esc(p.nickname || p.author) + "</td><td>" + int(p.like_count) + " / " + int(p.comment_count) +
            "<div class='cell-sub'>浏览 " + int(p.view_count) + "</div></td>" +
            "<td>" + badge + "</td><td class='muted nowrap'>" + esc(fmt(p.created_at)) + "</td>" +
            "<td class='nowrap-actions'>" +
            "<button class='mini-btn' data-comments='" + p.id + "'>评论 " + int(p.comment_count) + "</button>" +
            (p.status === "top"
              ? "<button class='mini-btn' data-status='" + p.id + "' data-to='normal'>取消置顶</button>"
              : "<button class='mini-btn' data-status='" + p.id + "' data-to='top'>置顶</button>") +
            (p.status === "hidden"
              ? "<button class='mini-btn' data-status='" + p.id + "' data-to='normal'>恢复显示</button>"
              : "<button class='mini-btn' data-status='" + p.id + "' data-to='hidden'>隐藏</button>") +
            "<button class='mini-btn danger' data-del='" + p.id + "'>删除</button></td></tr>";
        });
        box.innerHTML = pageHead("社区运营", "") +
          '<div class="stat-grid">' +
            statCard(int(stat.posts), "帖子总数", "", "正常 " + int(stat.normal) + " · 置顶 " + int(stat.top)) +
            statCard(int(stat.comments), "评论总数", "", "待审核可隐藏帖子") +
            statCard(int(stat.likes), "累计点赞", "", "浏览 " + int(stat.views)) +
            statCard(int(stat.hidden), "已隐藏", int(stat.hidden) ? "var(--warn)" : "", "仅管理员可见") +
          "</div>" +
          '<div class="filter-bar" style="margin-top:16px">' +
            '<input id="cm-keyword" placeholder="标题 / 内容 / 作者 / PID" value="' + esc(f.keyword) + '"/>' +
            '<select id="cm-topic"><option value="">全部话题</option>' + topics.map(function (t) {
              var tk = typeof t === "string" ? t : (t.topic || t.name || "");
              var tc = typeof t === "string" ? "" : (t.count || t.posts || "");
              return '<option value="' + esc(tk) + '"' + (f.topic === tk ? " selected" : "") + ">#" + esc(tk) +
                (tc ? "（" + tc + "）" : "") + "</option>";
            }).join("") + "</select>" +
            '<select id="cm-sort"><option value="latest"' + (f.sort === "latest" ? " selected" : "") + ">最新</option>" +
              '<option value="hot"' + (f.sort === "hot" ? " selected" : "") + ">最热</option></select>" +
            '<button class="btn sm" id="cm-search">查询</button>' +
            '<button class="btn ghost sm" id="cm-reset">重置</button>' +
          "</div>" +
          '<div class="quick-chips">' +
            [["", "全部", int(stat.posts)], ["normal", "正常", int(stat.normal)], ["top", "置顶", int(stat.top)], ["hidden", "已隐藏", int(stat.hidden)]]
              .map(function (it) {
                return '<button class="quick-chip' + (f.status === it[0] ? " active" : "") + '" data-cmstatus="' + it[0] + '">' +
                  esc(it[1]) + "<b>" + it[2] + "</b></button>";
              }).join("") + "</div>" +
          table(["帖子", "作者", "赞 / 评", "状态", "时间", "操作"], rows, "暂无社区内容", 1120) +
          pagination(d.total, state.pages.community, 20, "community");

        box.querySelectorAll("[data-cmstatus]").forEach(function (b) {
          b.addEventListener("click", function () {
            f.status = b.getAttribute("data-cmstatus");
            state.pages.community = 1;
            renderCommunity();
          });
        });
        box.querySelector("#cm-sort").addEventListener("change", function (e) {
          f.sort = e.target.value; state.pages.community = 1; renderCommunity();
        });
        box.querySelector("#cm-topic").addEventListener("change", function (e) {
          f.topic = e.target.value; state.pages.community = 1; renderCommunity();
        });
        box.querySelector("#cm-search").addEventListener("click", function () {
          f.keyword = document.getElementById("cm-keyword").value.trim();
          f.sort = document.getElementById("cm-sort").value;
          f.topic = document.getElementById("cm-topic").value;
          state.pages.community = 1;
          renderCommunity();
        });
        box.querySelector("#cm-keyword").addEventListener("keydown", function (e) {
          if (e.key === "Enter") box.querySelector("#cm-search").click();
        });
        box.querySelector("#cm-reset").addEventListener("click", function () {
          state.filters.community = { sort: "latest", status: "", keyword: "", topic: "" };
          state.pages.community = 1;
          renderCommunity();
        });
        box.querySelectorAll("[data-comments]").forEach(function (b) {
          b.addEventListener("click", function () { openPostComments(b.getAttribute("data-comments")); });
        });
        box.querySelectorAll("[data-status]").forEach(function (b) {
          b.addEventListener("click", function () {
            api("/community/api/community/posts/" + b.getAttribute("data-status") + "/status", {
              method: "PUT", body: JSON.stringify({ status: b.getAttribute("data-to") }),
            }).then(function (r) { toast(msgOf(r, "操作失败")); if (r.data.code === 0) renderCommunity(); });
          });
        });
        box.querySelectorAll("[data-del]").forEach(function (b) {
          b.addEventListener("click", function () {
            if (!confirm("确认删除该帖子？")) return;
            api("/community/api/community/posts/" + b.getAttribute("data-del"), { method: "DELETE" })
              .then(function (r) { toast(msgOf(r, "已删除")); if (r.data.code === 0) renderCommunity(); });
          });
        });
        bindPagination(box, "community", renderCommunity);
      });
    });
  }

  function openPostComments(postId) {
    api("/community/api/community/posts/" + encodeURIComponent(postId) + "/comments?limit=100").then(function (res) {
      var list = arrOf(res);
      var rows = list.map(function (c) {
        return "<tr><td>" + esc(c.nickname || c.author) + "</td><td>" + esc(c.content) +
          "</td><td class='muted nowrap'>" + esc(fmt(c.created_at)) + "</td>" +
          "<td><button class='mini-btn danger' data-delc='" + c.id + "'>删除</button></td></tr>";
      });
      modal("<h3>帖子评论 · #" + esc(postId) + "</h3>" +
        table(["用户", "评论内容", "时间", "操作"], rows, "暂无评论", 620) +
        '<div class="modal-actions"><button class="btn" id="pc-close">关闭</button></div>');
      document.getElementById("pc-close").addEventListener("click", closeModal);
      document.querySelectorAll("[data-delc]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("删除该评论？")) return;
          api("/community/api/community/comments/" + b.getAttribute("data-delc"), { method: "DELETE" })
            .then(function (r) {
              toast(msgOf(r, "已删除"));
              if (r.data.code === 0) openPostComments(postId);
            });
        });
      });
    });
  }

  // ----------------------------- 用户管理 -----------------------------
  function renderUsers() {
    state.master = renderUsers;
    var box = document.getElementById("tab-users");
    box.innerHTML = loading("正在加载用户…");
    var f = state.filters.users;
    Promise.all([
      safeApi("/contact/api/admin/users" + qs({ keyword: f.keyword, role: f.role, page: state.pages.users, limit: 20 })),
      safeApi("/contact/api/admin/users/summary"),
    ]).then(function (rs) {
      if (!rs[0] || rs[0].data.code !== 0) { box.innerHTML = failBox(msgOf(rs[0], "用户接口不可用，请重启 contact 服务")); return; }
      var d = rs[0].data.data || {};
      var sum = dataOf(rs[1], {}) || {};
      var list = d.list || [];
      var rows = list.map(function (u) {
        var avatar = u.avatar ? '<img class="avatar" src="' + esc(u.avatar) + '"/>' : '<div class="avatar"></div>';
        var tags = "";
        if (u.is_admin) tags += '<span class="tag completed">管理员</span> ';
        if (u.is_member) tags += '<span class="tag shipped">成员</span> ';
        if (u.wechat_bound) tags += '<span class="tag on">微信</span>';
        return "<tr><td>" + avatar + "</td><td><div>" + esc(u.nickname || u.username) + "</div>" +
          "<div class='cell-sub'>" + esc(u.username) + "</div></td>" +
          "<td><span class='cell-sub' style='word-break:break-all'>" + esc(u.uuid || "—") + "</span></td>" +
          "<td>" + int(u.login_count) + "</td><td class='muted'>" + esc(fmt(u.last_login_at)) +
          (u.last_login_ip ? "<div class='cell-sub'>" + esc(u.last_login_ip) + "</div>" : "") +
          "</td><td class='muted nowrap'>" + esc(fmt(u.created_at)) + "</td><td>" + (tags || '<span class="muted">普通用户</span>') +
          "</td><td class='nowrap-actions'>" +
          "<button class='mini-btn' data-user='" + esc(u.uuid || "") + "'>详情</button>" +
          "<button class='mini-btn' data-copy='" + esc(u.uuid || "") + "'>复制 UUID</button>" +
          (u.is_admin ? "" : "<button class='mini-btn' data-add-admin='" + esc(u.uuid || "") + "' data-account='" + esc(u.username) + "'>设为管理员</button>") +
          "</td></tr>";
      });
      box.innerHTML = pageHead("用户管理", '<button class="btn ghost sm" id="u-export">导出 CSV</button>') +
        '<div class="stat-grid">' +
          statCard(int(sum.total), "注册用户", "", "累计账号数") +
          statCard(int(sum.todayNew), "今日新增", "", "按注册时间统计") +
          statCard(int(sum.todayActive), "今日活跃", "", "有登录记录") +
          statCard(int(sum.wechatBound), "微信绑定", "", "可发起微信支付") +
        "</div>" +
        '<div class="filter-bar" style="margin-top:18px">' +
          '<input id="u-keyword" placeholder="账号 / 昵称 / UUID" value="' + esc(f.keyword) + '"/>' +
          '<select id="u-role"><option value="">全部身份</option>' +
            '<option value="admin"' + (f.role === "admin" ? " selected" : "") + ">管理员</option>" +
            '<option value="member"' + (f.role === "member" ? " selected" : "") + ">成员</option>" +
            '<option value="wechat"' + (f.role === "wechat" ? " selected" : "") + ">已绑定微信</option></select>" +
          '<button class="btn sm" id="u-search">搜索</button>' +
          '<button class="btn ghost sm" id="u-reset">重置</button>' +
        "</div>" +
        table(["头像", "用户", "UUID", "登录次数", "最近登录", "注册时间", "身份", "操作"], rows, "没有符合条件的用户", 1180) +
        pagination(d.total, state.pages.users, 20, "users");

      box.querySelector("#u-search").addEventListener("click", function () {
        f.keyword = document.getElementById("u-keyword").value.trim();
        f.role = document.getElementById("u-role").value;
        state.pages.users = 1;
        renderUsers();
      });
      box.querySelector("#u-keyword").addEventListener("keydown", function (e) {
        if (e.key === "Enter") box.querySelector("#u-search").click();
      });
      box.querySelector("#u-role").addEventListener("change", function () {
        box.querySelector("#u-search").click();
      });
      box.querySelector("#u-reset").addEventListener("click", function () {
        state.filters.users = { keyword: "", role: "" }; state.pages.users = 1; renderUsers();
      });
      box.querySelector("#u-export").addEventListener("click", function () {
        api("/contact/api/admin/users" + qs({ keyword: f.keyword, role: f.role, limit: 200 })).then(function (r2) {
          var all = ((dataOf(r2, {}) || {}).list) || [];
          if (!all.length) { toast("没有可导出的用户"); return; }
          downloadCsv("users-" + todayStamp() + ".csv",
            ["账号", "昵称", "UUID", "登录次数", "首次登录", "最近登录", "最近IP", "注册时间", "管理员", "成员", "微信绑定"],
            all.map(function (u) {
              return [u.username, u.nickname, u.uuid, u.login_count, u.first_login_at, u.last_login_at,
                u.last_login_ip, u.created_at, u.is_admin ? "是" : "否", u.is_member ? "是" : "否", u.wechat_bound ? "是" : "否"];
            }));
          toast("已导出 " + all.length + " 个用户");
        });
      });
      box.querySelectorAll("[data-copy]").forEach(function (b) {
        b.addEventListener("click", function () { copyText(b.getAttribute("data-copy")); });
      });
      box.querySelectorAll("[data-user]").forEach(function (b) {
        b.addEventListener("click", function () {
          var u = list.filter(function (x) { return x.uuid === b.getAttribute("data-user"); })[0];
          if (u) openUserDetail(u);
        });
      });
      box.querySelectorAll("[data-add-admin]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("将 " + b.getAttribute("data-account") + " 设为管理员？")) return;
          api("/manager/api/admins", {
            method: "POST",
            body: JSON.stringify({ uuid: b.getAttribute("data-add-admin"), account: b.getAttribute("data-account") }),
          }).then(function (r) { toast(msgOf(r, "操作失败")); if (r.data.code === 0) renderUsers(); });
        });
      });
      bindPagination(box, "users", renderUsers);
    });
  }

  // 用户画像：账号信息 + 会员账户 + 最近订单，跨服务聚合
  function openUserDetail(u) {
    modal("<h3>用户详情</h3><div class='muted'>正在加载关联数据…</div>");
    Promise.all([
      safeApi("/membership/api/membership/admin/members" + qs({ keyword: u.username, limit: 5 })),
      safeApi("/order/api/orders/admin/all" + qs({ keyword: u.username, limit: 5 })),
      safeApi("/contact/api/admin/users/summary"),
    ]).then(function (rs) {
      var mm = ((dataOf(rs[0], {}) || {}).list) || [];
      var member = mm.filter(function (m) { return m.username === u.username; })[0];
      var orders = ((dataOf(rs[1], {}) || {}).list) || [];
      var orderRows = orders.map(function (o) {
        return "<tr><td>" + esc(o.order_no) + "</td><td>" + money(o.paid_amount) + "</td><td>" + statusTag(o.status) +
          "</td><td class='muted nowrap'>" + esc(fmt(o.created_at)) + "</td>" +
          "<td><button class='mini-btn' data-uorder='" + o.id + "'>查看</button></td></tr>";
      });
      var tier = member && member.tier ? (member.tier.icon + " " + member.tier.name) : "—";
      modal("<h3>" + esc(u.nickname || u.username) + "</h3>" +
        '<div class="detail-grid">' +
          "<div><span class='muted'>账号</span><div>" + esc(u.username) + "</div></div>" +
          "<div><span class='muted'>UUID</span><div style='word-break:break-all'>" + esc(u.uuid || "—") + "</div></div>" +
          "<div><span class='muted'>登录次数</span><div>" + int(u.login_count) + "</div></div>" +
          "<div><span class='muted'>最近登录</span><div>" + esc(fmt(u.last_login_at)) + "</div></div>" +
          "<div><span class='muted'>最近 IP</span><div>" + esc(u.last_login_ip || "—") + "</div></div>" +
          "<div><span class='muted'>注册时间</span><div>" + esc(fmt(u.created_at)) + "</div></div>" +
          "<div><span class='muted'>身份</span><div>" + (u.is_admin ? "管理员" : (u.is_member ? "成员" : "普通用户")) + "</div></div>" +
          "<div><span class='muted'>微信</span><div>" + (u.wechat_bound ? "已绑定" : "未绑定") + "</div></div>" +
        "</div>" +
        '<div class="sub-block"><div class="cell-title">会员账户</div>' +
          (member
            ? '<div class="kv"><span>当前等级</span><b>' + esc(tier) + "</b></div>" +
              '<div class="kv"><span>成长值 / 积分</span><b>' + int(member.growth) + " / " + int(member.points) + "</b></div>" +
              '<div class="kv"><span>累计消费</span><b>' + money(member.total_spent) + "</b></div>"
            : '<div class="muted" style="font-size:12px">暂无会员数据（下单支付后自动生成）</div>') +
        "</div>" +
        '<div class="sub-block"><div class="cell-title">最近订单（' + orders.length + " 笔）</div>" +
          table(["订单号", "实付", "状态", "下单时间", "操作"], orderRows, "该用户暂无订单", 620) + "</div>" +
        '<div class="modal-actions">' +
          '<button class="btn ghost" id="ud-member">设为成员</button>' +
          (u.is_admin
            ? '<button class="btn danger" id="ud-remove-admin">移除管理员</button>'
            : '<button class="btn ok" id="ud-add-admin">设为管理员</button>') +
          '<button class="btn" id="ud-close">关闭</button>' +
        "</div>");

      document.getElementById("ud-close").addEventListener("click", closeModal);
      document.querySelectorAll("[data-uorder]").forEach(function (b) {
        b.addEventListener("click", function () { openOrderDetail(b.getAttribute("data-uorder")); });
      });
      var addAdminBtn = document.getElementById("ud-add-admin");
      if (addAdminBtn) addAdminBtn.addEventListener("click", function () {
        api("/manager/api/admins", { method: "POST", body: JSON.stringify({ uuid: u.uuid, account: u.username }) })
          .then(function (r) { toast(msgOf(r, "操作失败")); if (r.data.code === 0) { closeModal(); renderUsers(); } });
      });
      var rm = document.getElementById("ud-remove-admin");
      if (rm) rm.addEventListener("click", function () {
        if (!confirm("移除该账号的管理员权限？")) return;
        api("/manager/api/admins/" + encodeURIComponent(u.uuid), { method: "DELETE" })
          .then(function (r) { toast(msgOf(r, "操作失败")); if (r.data.code === 0) { closeModal(); renderUsers(); } });
      });
      document.getElementById("ud-member").addEventListener("click", function () {
        openForm("新增成员 · " + u.username, [
          { key: "role", label: "角色", type: "select", value: "客服", options: [
            { value: "客服" }, { value: "运营" }, { value: "仓管" }, { value: "财务" },
          ] },
        ], function (v) {
          api("/manager/api/members", {
            method: "POST", body: JSON.stringify({ uuid: u.uuid, account: u.username, role: v.role }),
          }).then(function (r) { toast(msgOf(r, "操作失败")); if (r.data.code === 0) { closeModal(); renderUsers(); } });
        }, { saveText: "添加成员" });
      });
    });
  }

  // ----------------------------- 会员管理 -----------------------------
  function renderMembers() {
    state.master = renderMembers;
    var box = document.getElementById("tab-members");
    box.innerHTML = loading("正在加载会员体系…");
    var f = state.filters.members;
    Promise.all([
      safeApi("/membership/api/membership/tiers"),
      safeApi("/membership/api/membership/admin/members" + qs({ keyword: f.keyword, page: state.pages.members, limit: 20 })),
      safeApi("/membership/api/membership/admin/stats"),
    ]).then(function (rs) {
      var tiers = arrOf(rs[0]);
      var md = dataOf(rs[1], {}) || {};
      var members = md.list || [];
      var stat = dataOf(rs[2], {}) || {};
      var dist = stat.distribution || [];
      var tierRows = tiers.map(function (t) {
        return "<tr data-level='" + t.level + "'><td>" + t.level + "</td><td><input data-k='name' value='" + esc(t.name) + "'/></td>" +
          "<td><input data-k='min_growth' type='number' value='" + t.min_growth + "' style='max-width:100px'/></td>" +
          "<td><input data-k='discount_rate' type='number' step='0.01' value='" + t.discount_rate + "' style='max-width:90px'/></td>" +
          "<td><input data-k='points_rate' type='number' step='0.1' value='" + t.points_rate + "' style='max-width:90px'/></td>" +
          "<td><input data-k='icon' value='" + esc(t.icon) + "' style='max-width:60px'/></td>" +
          "<td><input data-k='benefits' value='" + esc(t.benefits) + "'/></td></tr>";
      });
      var mRows = members.map(function (m) {
        return "<tr><td>" + esc(m.username) + "</td><td>" + esc((m.tier && (m.tier.icon + " " + m.tier.name)) || "—") +
          "</td><td>" + Number(m.growth || 0).toFixed(0) + "</td><td>" + int(m.points) + "</td><td>" + money(m.total_spent) +
          "</td><td class='muted nowrap'>" + esc(fmt(m.updated_at)) + "</td><td class='nowrap-actions'>" +
          "<button class='btn sm' data-adjust='" + esc(m.username) + "'>调整</button>" +
          "<button class='mini-btn' data-log='" + esc(m.username) + "'>积分流水</button></td></tr>";
      });
      var distHtml = dist.map(function (d) {
        return '<div class="dist-row"><span>' + esc(d.icon || "") + " " + esc(d.name) + "</span>" +
          '<span class="muted">Lv.' + d.level + "</span><b>" + int(d.count) + "</b></div>";
      }).join("");
      box.innerHTML =
        pageHead("会员管理", '<button class="btn ghost sm" id="mb-export">导出 CSV</button>' +
          '<button class="btn" id="mb-save-tiers">保存等级配置</button>') +
        '<div class="stat-grid">' +
          statCard(int(stat.total), "会员总数", "", "下单支付后自动生成") +
          statCard(int(stat.points), "积分总量", "", "可用于积分抵扣") +
          statCard(money(stat.totalSpent || 0), "会员累计消费", "", "客单 " + money(stat.avgSpent || 0)) +
          statCard(int(stat.total) ? money(Number(stat.totalSpent || 0) / int(stat.total)) : money(0), "会员客单价", "", "累计消费 / 会员数") +
        "</div>" +
        '<div class="grid-2" style="margin-top:18px">' +
          '<div class="panel"><div class="card-title">等级分布</div>' + (distHtml || '<div class="empty">暂无会员</div>') + "</div>" +
          '<div class="panel"><div class="card-title">等级阶梯（成长值门槛 / 折扣率 / 积分倍率）</div>' +
            '<div class="table-scroll"><table class="compact"><thead><tr><th>等级</th><th>名称</th><th>成长值</th><th>折扣率</th><th>积分倍率</th><th>图标</th><th>权益说明</th></tr></thead><tbody>' +
            (tierRows.join("") || '<tr><td colspan="7" class="empty">暂无等级配置</td></tr>') + "</tbody></table></div></div>" +
        "</div>" +
        '<div class="panel"><div class="card-title">会员账户</div>' +
          '<div class="filter-bar"><input id="m-keyword" placeholder="会员账号" value="' + esc(f.keyword) + '"/>' +
            '<button class="btn sm" id="m-search">搜索</button><button class="btn ghost sm" id="m-reset">重置</button></div>' +
          table(["账号", "当前等级", "成长值", "积分", "累计消费", "更新时间", "操作"], mRows, "暂无会员数据（用户下单支付后自动生成）", 940) +
          pagination(md.total, state.pages.members, 20, "members") + "</div>";

      box.querySelector("#mb-save-tiers").addEventListener("click", function () {
        var list = [];
        box.querySelectorAll("tr[data-level]").forEach(function (tr) {
          var o = { level: parseInt(tr.getAttribute("data-level"), 10) };
          tr.querySelectorAll("input[data-k]").forEach(function (inp) {
            var k = inp.getAttribute("data-k");
            o[k] = inp.type === "number" ? parseFloat(inp.value || 0) : inp.value.trim();
          });
          list.push(o);
        });
        api("/membership/api/membership/admin/tiers", { method: "PUT", body: JSON.stringify({ tiers: list }) })
          .then(function (r) { toast(msgOf(r, "保存失败")); if (r.data.code === 0) renderMembers(); });
      });
      box.querySelector("#mb-export").addEventListener("click", function () {
        api("/membership/api/membership/admin/members" + qs({ keyword: f.keyword, limit: 200 })).then(function (r2) {
          var all = ((dataOf(r2, {}) || {}).list) || [];
          if (!all.length) { toast("没有可导出的会员"); return; }
          downloadCsv("members-" + todayStamp() + ".csv",
            ["账号", "等级", "成长值", "积分", "累计消费", "更新时间"],
            all.map(function (m) {
              return [m.username, (m.tier && m.tier.name) || "", m.growth, m.points, m.total_spent, m.updated_at];
            }));
          toast("已导出 " + all.length + " 个会员");
        });
      });
      box.querySelector("#m-search").addEventListener("click", function () {
        f.keyword = document.getElementById("m-keyword").value.trim();
        state.pages.members = 1;
        renderMembers();
      });
      box.querySelector("#m-keyword").addEventListener("keydown", function (e) {
        if (e.key === "Enter") box.querySelector("#m-search").click();
      });
      box.querySelector("#m-reset").addEventListener("click", function () {
        state.filters.members = { keyword: "" }; state.pages.members = 1; renderMembers();
      });
      box.querySelectorAll("[data-log]").forEach(function (b) {
        b.addEventListener("click", function () { openMemberLog(b.getAttribute("data-log")); });
      });
      box.querySelectorAll("[data-adjust]").forEach(function (b) {
        b.addEventListener("click", function () {
          var username = b.getAttribute("data-adjust");
          openForm("调整会员 · " + username, [
            { type: "group", fields: [
              { key: "points_delta", label: "积分增减（可负数）", type: "number", value: 0 },
              { key: "growth_delta", label: "成长值增减（可负数）", type: "number", value: 0 },
            ] },
            { key: "reason", label: "调整原因", placeholder: "如 活动补偿 / 手工修正" },
          ], function (v) {
            api("/membership/api/membership/admin/adjust", {
              method: "POST", body: JSON.stringify({
                username: username, points_delta: v.points_delta, growth_delta: v.growth_delta, reason: v.reason,
              }),
            }).then(function (r) {
              toast(msgOf(r, "调整失败"));
              if (r.data.code === 0) { closeModal(); renderMembers(); }
            });
          }, { saveText: "确认调整" });
        });
      });
      bindPagination(box, "members", renderMembers);
    });
  }

  function openMemberLog(username) {
    api("/membership/api/membership/admin/log" + qs({ username: username, limit: 100 })).then(function (res) {
      var list = arrOf(res);
      var gain = 0, cost = 0;
      list.forEach(function (l) {
        if (Number(l.change) >= 0) gain += Number(l.change); else cost += Math.abs(Number(l.change));
      });
      var rows = list.map(function (l) {
        return "<tr><td>" + esc(fmt(l.created_at)) + "</td><td>" + esc(l.kind || "—") + "</td>" +
          "<td style='font-weight:600;color:" + (Number(l.change) >= 0 ? "var(--ok)" : "var(--danger)") + "'>" +
          (Number(l.change) >= 0 ? "+" : "") + Number(l.change || 0).toFixed(0) + "</td>" +
          "<td>" + esc(l.reason || "—") + "</td><td class='muted'>" + esc(l.order_no || "—") + "</td></tr>";
      });
      modal("<h3>积分流水 · " + esc(username) + "</h3>" +
        '<div class="stat-grid">' +
          statCard(list.length, "流水条数", "", "最近 100 条") +
          statCard("+" + gain.toFixed(0), "累计获得", "var(--ok)", "含下单 / 调整") +
          statCard("-" + cost.toFixed(0), "累计消耗", "var(--danger)", "含抵扣 / 退款") +
        "</div>" +
        '<div style="margin-top:14px">' +
        table(["时间", "类型", "变动", "原因", "订单号"], rows, "暂无积分流水", 700) + "</div>" +
        '<div class="modal-actions"><button class="btn" id="ml-close">关闭</button></div>');
      document.getElementById("ml-close").addEventListener("click", closeModal);
    });
  }

  // ----------------------------- 运费模板 -----------------------------
  function renderFreight() {
    state.master = renderFreight;
    var box = document.getElementById("tab-freight");
    box.innerHTML = loading("正在加载运费模板…");
    api("/freight/api/freight/templates").then(function (res) {
      if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "运费模板加载失败")); return; }
      var list = res.data.data || [];
      var modeLabel = { piece: "按件", weight: "按重量", amount: "按金额" };
      var rows = list.map(function (t) {
        return "<tr><td><div>" + esc(t.name) + "</div>" + (t.is_default ? '<span class="tag completed">默认</span>' : "") + "</td>" +
          "<td>" + (modeLabel[t.charge_mode] || t.charge_mode) + "</td><td>" + t.first_qty + " / " + money(t.first_fee) + "</td>" +
          "<td>" + t.add_qty + " / " + money(t.add_fee) + "</td><td>" + (t.free_threshold ? money(t.free_threshold) : "—") + "</td>" +
          "<td>" + onOffTag(t.enabled) + "</td><td class='nowrap-actions'>" +
          "<button class='btn sm' data-edit='" + t.id + "'>编辑</button>" +
          "<button class='mini-btn' data-toggle='" + t.id + "'>" + (t.enabled ? "停用" : "启用") + "</button>" +
          "<button class='mini-btn' data-rules='" + t.id + "'>地区规则</button>" +
          "<button class='mini-btn danger' data-del='" + t.id + "'>删除</button></td></tr>";
      });
      box.innerHTML = pageHead("运费模板", '<button class="btn" id="ft-add">＋ 新建模板</button>') +
        '<div class="stat-grid">' +
          statCard(list.length, "模板数", "", "默认 " + (list.filter(function (t) { return t.is_default; }).length) + " 个") +
          statCard(list.filter(function (t) { return t.enabled; }).length, "启用中", "", "停用后回落到默认模板") +
          statCard(list.filter(function (t) { return Number(t.free_threshold) > 0; }).length, "含包邮门槛", "", "满额自动免运费") +
        "</div>" +
        '<div class="panel" style="margin-top:18px"><div class="card-title">运费试算（与小程序下单同一套计费逻辑）</div>' +
          '<div class="filter-bar">' +
            '<input id="fc-province" placeholder="省份，如 浙江省" style="max-width:150px"/>' +
            '<input id="fc-count" type="number" value="1" style="max-width:80px" title="件数"/>' +
            '<input id="fc-amount" type="number" value="100" style="max-width:110px" title="商品金额"/>' +
            '<input id="fc-weight" type="number" step="0.1" value="0" style="max-width:100px" title="单件重量 kg"/>' +
            '<button class="btn sm" id="fc-run">计算运费</button>' +
          "</div>" +
          '<div id="fc-result" class="notice">输入收货省份与订单信息后点击计算</div>' +
        "</div>" +
        '<div class="panel" style="margin-top:18px">' +
        table(["模板", "计费方式", "首件 / 首费", "续件 / 续费", "包邮门槛", "状态", "操作"], rows, "暂无运费模板", 940) + "</div>";
      box.querySelector("#ft-add").addEventListener("click", function () { openFreightModal(null); });
      box.querySelector("#fc-run").addEventListener("click", function () {
        var payload = {
          province: document.getElementById("fc-province").value.trim(),
          count: parseInt(document.getElementById("fc-count").value, 10) || 1,
          amount: parseFloat(document.getElementById("fc-amount").value || 0),
          weight: parseFloat(document.getElementById("fc-weight").value || 0),
        };
        api("/freight/api/freight/calc", { method: "POST", body: JSON.stringify(payload) }).then(function (r) {
          var d2 = dataOf(r, null);
          var boxEl = document.getElementById("fc-result");
          if (!d2) { boxEl.textContent = msgOf(r, "计算失败"); return; }
          boxEl.innerHTML = "运费 <b>" + money(d2.freight) + "</b> · 基础 " + money(d2.base) +
            (Number(d2.surcharge) ? " + 偏远附加 " + money(d2.surcharge) : "") +
            " · 模板「" + esc(d2.template_name || "—") + "」 · 计费量 " + d2.qty +
            (d2.free_shipping ? " · <span class='tag on'>已包邮</span>" :
              (Number(d2.threshold) ? " · 再买 " + money(d2.gap) + " 可包邮" : ""));
        });
      });
      box.querySelectorAll("[data-toggle]").forEach(function (b) {
        b.addEventListener("click", function () {
          var tpl = list.filter(function (x) { return String(x.id) === b.getAttribute("data-toggle"); })[0];
          api("/freight/api/freight/templates/" + b.getAttribute("data-toggle"), {
            method: "PUT", body: JSON.stringify({ enabled: !(tpl && tpl.enabled) }),
          }).then(function (r) { toast(msgOf(r, "已更新")); if (r.data.code === 0) renderFreight(); });
        });
      });
      box.querySelectorAll("[data-edit]").forEach(function (b) {
        b.addEventListener("click", function () {
          openFreightModal(list.filter(function (x) { return String(x.id) === b.getAttribute("data-edit"); })[0]);
        });
      });
      box.querySelectorAll("[data-rules]").forEach(function (b) {
        b.addEventListener("click", function () { openFreightRules(b.getAttribute("data-rules")); });
      });
      box.querySelectorAll("[data-del]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("确认删除该运费模板？")) return;
          api("/freight/api/freight/templates/" + b.getAttribute("data-del"), { method: "DELETE" })
            .then(function (r) { toast(msgOf(r, "已删除")); if (r.data.code === 0) renderFreight(); });
        });
      });
    });
  }

  function openFreightModal(t) {
    var isEdit = !!t;
    openForm(isEdit ? "编辑运费模板" : "新建运费模板", [
      { key: "name", label: "模板名称", value: t ? t.name : "", required: true },
      { type: "group", fields: [
        { key: "charge_mode", label: "计费方式", type: "select", value: t ? t.charge_mode : "piece", options: [
          { value: "piece", label: "按件" }, { value: "weight", label: "按重量" }, { value: "amount", label: "按金额" },
        ] },
        { key: "is_default", label: "设为默认模板", type: "checkbox", value: t ? !!t.is_default : false },
      ] },
      { type: "group", fields: [
        { key: "first_qty", label: "首件数量", type: "number", value: t ? t.first_qty : 1 },
        { key: "first_fee", label: "首件运费", type: "number", step: "0.01", value: t ? t.first_fee : 0 },
      ] },
      { type: "group", fields: [
        { key: "add_qty", label: "续件数量", type: "number", value: t ? t.add_qty : 1 },
        { key: "add_fee", label: "续件运费", type: "number", step: "0.01", value: t ? t.add_fee : 0 },
      ] },
      { type: "group", fields: [
        { key: "free_threshold", label: "包邮门槛（0 不包邮）", type: "number", step: "0.01", value: t ? t.free_threshold : 0 },
        { key: "max_fee", label: "运费封顶（0 不限）", type: "number", step: "0.01", value: t ? t.max_fee : 0 },
      ] },
      { key: "enabled", label: "启用该模板", type: "checkbox", value: t ? !!t.enabled : true },
      { key: "note", label: "备注", value: t ? t.note : "" },
    ], function (v) {
      var payload = {
        name: v.name, charge_mode: v.charge_mode, first_qty: parseInt(v.first_qty, 10),
        first_fee: v.first_fee, add_qty: parseInt(v.add_qty, 10), add_fee: v.add_fee,
        free_threshold: v.free_threshold, max_fee: v.max_fee,
        is_default: v.is_default, enabled: v.enabled, note: v.note,
      };
      var req = isEdit
        ? api("/freight/api/freight/templates/" + t.id, { method: "PUT", body: JSON.stringify(payload) })
        : api("/freight/api/freight/templates", { method: "POST", body: JSON.stringify(payload) });
      req.then(function (r) {
        toast(msgOf(r, "保存失败"));
        if (r.data.code === 0) { closeModal(); renderFreight(); }
      });
    });
  }

  function openFreightRules(templateId) {
    api("/freight/api/freight/rules?template_id=" + encodeURIComponent(templateId)).then(function (res) {
      var list = arrOf(res);
      var rows = list.map(function (r) {
        return "<tr><td>" + esc(r.province || "全部") + "</td><td>" + esc(r.city || "—") + "</td>" +
          "<td>" + r.first_qty + " / " + money(r.first_fee) + "</td><td>" + r.add_qty + " / " + money(r.add_fee) + "</td>" +
          "<td>" + (Number(r.free_threshold) === -1 ? "继承" : (r.free_threshold ? money(r.free_threshold) : "—")) + "</td>" +
          "<td>" + money(r.surcharge) + "</td><td><button class='mini-btn danger' data-delr='" + r.id + "'>删除</button></td></tr>";
      });
      modal("<h3>地区运费规则</h3>" +
        table(["省份", "城市", "首件 / 首费", "续件 / 续费", "包邮门槛", "偏远加收", "操作"], rows, "暂无地区规则（将使用模板默认规则）", 700) +
        '<div class="row" style="margin-top:12px">' +
          '<div class="field"><label>省份</label><input id="fr-province" placeholder="如 新疆"/></div>' +
          '<div class="field"><label>城市（可选）</label><input id="fr-city"/></div>' +
          '<div class="field"><label>首件运费</label><input id="fr-first" type="number" step="0.01" value="0"/></div>' +
          '<div class="field"><label>偏远加收</label><input id="fr-surcharge" type="number" step="0.01" value="0"/></div>' +
        "</div>" +
        '<div class="modal-actions"><button class="btn ghost" id="fr-close">关闭</button>' +
        '<button class="btn" id="fr-add">添加规则</button></div>');
      document.getElementById("fr-close").addEventListener("click", closeModal);
      document.getElementById("fr-add").addEventListener("click", function () {
        var province = document.getElementById("fr-province").value.trim();
        if (!province) { toast("请填写省份"); return; }
        api("/freight/api/freight/rules", {
          method: "POST", body: JSON.stringify({
            template_id: parseInt(templateId, 10), province: province,
            city: document.getElementById("fr-city").value.trim(),
            first_qty: 1, first_fee: parseFloat(document.getElementById("fr-first").value || 0),
            add_qty: 1, add_fee: 0, surcharge: parseFloat(document.getElementById("fr-surcharge").value || 0),
            enabled: true,
          }),
        }).then(function (r) {
          toast(msgOf(r, "添加失败"));
          if (r.data.code === 0) { closeModal(); openFreightRules(templateId); }
        });
      });
      document.querySelectorAll("[data-delr]").forEach(function (b) {
        b.addEventListener("click", function () {
          api("/freight/api/freight/rules/" + b.getAttribute("data-delr"), { method: "DELETE" }).then(function (r) {
            toast(msgOf(r, "已删除"));
            if (r.data.code === 0) { closeModal(); openFreightRules(templateId); }
          });
        });
      });
    });
  }

  // ----------------------------- 分销佣金 -----------------------------
  function renderDistribution() {
    state.master = renderDistribution;
    var box = document.getElementById("tab-distribution");
    var f = state.filters.distribution;
    box.innerHTML = loading("正在加载分销订单…");
    api("/distribution/api/distribution/admin/orders" + qs({ status: f.status })).then(function (res) {
      if (!res || res.data.code !== 0) { box.innerHTML = failBox(msgOf(res, "分销数据加载失败")); return; }
      var all = res.data.data || [];
      var list = all.filter(function (o) {
        if (!f.keyword) return true;
        var hay = [o.order_no, o.distributor, o.from_user, o.pid].join(" ");
        return hay.indexOf(f.keyword) >= 0;
      });
      var pending = 0, settled = 0;
      all.forEach(function (o) {
        if (o.status === "pending") pending += Number(o.commission || 0);
        if (o.status === "settled") settled += Number(o.commission || 0);
      });
      loadBriefs(list.map(function (o) { return o.pid; })).then(function () {
        // 按分销商汇总，运营可直接看出该给谁结算多少
        var agg = {};
        all.forEach(function (o) {
          var k = o.distributor || "—";
          if (!agg[k]) agg[k] = { name: k, count: 0, pending: 0, settled: 0 };
          agg[k].count++;
          if (o.status === "pending") agg[k].pending += Number(o.commission || 0);
          if (o.status === "settled") agg[k].settled += Number(o.commission || 0);
        });
        var aggList = Object.keys(agg).map(function (k) { return agg[k]; })
          .sort(function (a, b) { return (b.pending + b.settled) - (a.pending + a.settled); }).slice(0, 8);
        var aggRows = aggList.map(function (a2) {
          return '<div class="rank-row"><span class="rank-name">' + esc(a2.name) + '</span><span class="muted">' + a2.count +
            ' 单</span><span style="color:var(--warn)">' + money(a2.pending) + '</span><span class="muted">' + money(a2.settled) + "</span></div>";
        }).join("");

        var rows = list.map(function (o) {
          var tag = o.status === "settled" ? '<span class="tag on">已结算</span>'
            : o.status === "cancelled" ? '<span class="tag off">已取消</span>' : '<span class="tag pending">待结算</span>';
          return "<tr><td><span class='nowrap'>" + esc(o.order_no) + "</span></td><td>" + esc(o.distributor) +
            "</td><td>" + esc(o.from_user || "—") + "</td><td>" + esc(o.pid ? pidLabel(o.pid) : "—") +
            "<div class='cell-sub'>" + esc(o.pid || "") + "</div></td><td>" + money(o.amount) +
            "</td><td>" + money(o.commission) + "</td><td>" + tag + "</td><td class='muted nowrap'>" + esc(fmt(o.created_at)) +
            "</td><td class='nowrap-actions'>" +
            (o.status === "pending"
              ? "<button class='btn sm ok' data-settle='" + esc(o.order_no) + "'>结算</button>" +
                "<button class='mini-btn danger' data-cancel='" + esc(o.order_no) + "'>取消</button>"
              : "<span class='muted'>—</span>") + "</td></tr>";
        });
        box.innerHTML = pageHead("分销佣金", '<button class="btn ghost sm" id="db-export">导出 CSV</button>') +
          '<div class="stat-grid">' +
            statCard(money(pending), "待结算佣金", "var(--warn)", "需人工结算") +
            statCard(money(settled), "已结算佣金", "var(--ok)", "累计已支付") +
            statCard(all.length, "分销订单", "", "当前筛选结果 " + list.length + " 单") +
            statCard(Object.keys(agg).length, "分销商", "", "参与佣金结算") +
          "</div>" +
          '<div class="grid-2" style="margin-top:18px">' +
            '<div class="panel"><div class="card-title">分销商排行（按佣金）</div>' +
              (aggRows || '<div class="empty">暂无分销数据</div>') + "</div>" +
            '<div class="panel"><div class="card-title">筛选</div>' +
              '<div class="filter-bar">' +
                '<select id="db-status"><option value="">全部状态</option>' +
                  [["pending", "待结算"], ["settled", "已结算"], ["cancelled", "已取消"]].map(function (it) {
                    return '<option value="' + it[0] + '"' + (f.status === it[0] ? " selected" : "") + ">" + it[1] + "</option>";
                  }).join("") + "</select>" +
                '<input id="db-keyword" placeholder="订单号 / 分销商 / 用户" value="' + esc(f.keyword) + '"/>' +
                '<button class="btn sm" id="db-search">查询</button>' +
                '<button class="btn ghost sm" id="db-reset">重置</button>' +
              "</div>" +
              '<div class="notice">佣金比例与结算状态由分销服务维护，结算前请核对订单是否已完成。</div>' +
            "</div>" +
          "</div>" +
          '<div class="panel" style="margin-top:18px">' +
            table(["订单号", "分销商", "来源用户", "商品", "订单金额", "佣金", "状态", "时间", "操作"], rows, "暂无分销订单", 1120) +
          "</div>";

        box.querySelector("#db-status").addEventListener("change", function (e) {
          f.status = e.target.value; renderDistribution();
        });
        box.querySelector("#db-search").addEventListener("click", function () {
          f.keyword = document.getElementById("db-keyword").value.trim(); renderDistribution();
        });
        box.querySelector("#db-keyword").addEventListener("keydown", function (e) {
          if (e.key === "Enter") box.querySelector("#db-search").click();
        });
        box.querySelector("#db-reset").addEventListener("click", function () {
          state.filters.distribution = { status: "", keyword: "" }; renderDistribution();
        });
        box.querySelector("#db-export").addEventListener("click", function () {
          if (!list.length) { toast("没有可导出的分销订单"); return; }
          downloadCsv("distribution-" + todayStamp() + ".csv",
            ["订单号", "分销商", "来源用户", "商品", "订单金额", "佣金", "状态", "时间"],
            list.map(function (o) {
              return [o.order_no, o.distributor, o.from_user, pidLabel(o.pid), o.amount, o.commission,
                o.status === "settled" ? "已结算" : (o.status === "cancelled" ? "已取消" : "待结算"), o.created_at];
            }));
          toast("已导出 " + list.length + " 条记录");
        });
        box.querySelectorAll("[data-settle]").forEach(function (b) {
          b.addEventListener("click", function () {
            if (!confirm("确认结算该笔佣金？")) return;
            api("/distribution/api/distribution/orders/" + encodeURIComponent(b.getAttribute("data-settle")) + "/settle", { method: "PUT" })
              .then(function (r) { toast(msgOf(r, "操作失败")); if (r.data.code === 0) renderDistribution(); });
          });
        });
        box.querySelectorAll("[data-cancel]").forEach(function (b) {
          b.addEventListener("click", function () {
            if (!confirm("取消该笔分销佣金？")) return;
            api("/distribution/api/distribution/orders/" + encodeURIComponent(b.getAttribute("data-cancel")) + "/cancel", { method: "PUT" })
              .then(function (r) { toast(msgOf(r, "操作失败")); if (r.data.code === 0) renderDistribution(); });
          });
        });
      });
    });
  }

  // ----------------------------- 权限管理 -----------------------------
  function renderStaff() {
    state.master = renderStaff;
    var box = document.getElementById("tab-staff");
    box.innerHTML = pageHead("权限管理", "") +
      subTabs([{ key: "admins", label: "管理员" }, { key: "members", label: "成员 / 客服" }], state.staffView) +
      '<div id="staff-body">' + loading() + "</div>";
    bindSubTabs(box, function (key) { state.staffView = key; renderStaff(); });
    if (state.staffView === "members") renderMembersList(document.getElementById("staff-body"));
    else renderAdminsList(document.getElementById("staff-body"));
  }

  function renderAdminsList(body) {
    body.innerHTML = loading("正在加载管理员…");
    Promise.all([
      api("/manager/api/admins"),
      safeApi("/contact/api/admin/users?limit=200"),
    ]).then(function (rs) {
      var list = arrOf(rs[0]);
      var users = ((dataOf(rs[1], {}) || {}).list) || [];
      var userMap = {};
      users.forEach(function (u) { userMap[u.uuid] = u; });
      var keyword = (state.filters.staff || {}).keyword || "";
      var view = list.filter(function (a) {
        if (!keyword) return true;
        return [a.uuid, a.account, a.note].join(" ").indexOf(keyword) >= 0;
      });
      var rows = view.map(function (a) {
        var u = userMap[a.uuid];
        return "<tr><td><span class='cell-sub' style='word-break:break-all'>" + esc(a.uuid) +
          " <button class='link-mini' data-copy='" + esc(a.uuid) + "'>复制</button></span></td>" +
          "<td>" + esc(a.account || (u && u.username) || "—") + "</td><td>" + esc(a.note || "—") +
          "</td><td class='muted nowrap'>" + (u ? esc(fmt(u.last_login_at)) + "<div class='cell-sub'>登录 " + int(u.login_count) + " 次</div>" : "未登录过") +
          "</td><td class='muted nowrap'>" + esc(fmt(a.createdAt)) +
          "</td><td class='nowrap-actions'>" +
          "<button class='mini-btn' data-view-user='" + esc(a.account || (u && u.username) || "") + "'>用户资料</button>" +
          "<button class='mini-btn danger' data-del-admin='" + esc(a.uuid) + "'>移除</button></td></tr>";
      });
      body.innerHTML = '<div class="notice">管理员拥有全部后台操作权限；建议仅授予核心运营同学。最近登录数据来自账号服务。</div>' +
        '<div class="stat-grid">' +
          statCard(list.length, "管理员", "", "拥有全部权限") +
          statCard(list.filter(function (a) { return userMap[a.uuid]; }).length, "已登录过", "", "可在用户管理中查看资料") +
          statCard(list.filter(function (a) { return !userMap[a.uuid]; }).length, "未登录账号", "", "确认 UUID 是否正确") +
        "</div>" +
        '<div class="filter-bar" style="margin-top:16px">' +
          '<input id="st-keyword" placeholder="UUID / 账号 / 备注" value="' + esc(keyword) + '"/>' +
          '<button class="btn sm" id="st-search">搜索</button>' +
          '<button class="btn ghost sm" id="st-reset">重置</button>' +
          '<button class="btn" id="st-add-admin">＋ 添加管理员</button>' +
        "</div>" +
        table(["UUID", "账号", "备注", "最近登录", "添加时间", "操作"], rows, "暂无管理员", 900);

      body.querySelector("#st-add-admin").addEventListener("click", function () {
        openForm("添加管理员", [
          { key: "uuid", label: "账号 UUID", required: true },
          { type: "group", fields: [
            { key: "account", label: "账号名（备注用）" },
            { key: "note", label: "备注" },
          ] },
        ], function (v) {
          api("/manager/api/admins", { method: "POST", body: JSON.stringify(v) }).then(function (r) {
            toast(msgOf(r, "添加失败"));
            if (r.data.code === 0) { closeModal(); renderStaff(); }
          });
        }, { saveText: "添加" });
      });
      function applyKeyword() {
        state.filters.staff = { keyword: document.getElementById("st-keyword").value.trim() };
        renderStaff();
      }
      body.querySelector("#st-search").addEventListener("click", applyKeyword);
      body.querySelector("#st-keyword").addEventListener("keydown", function (e) {
        if (e.key === "Enter") applyKeyword();
      });
      body.querySelector("#st-reset").addEventListener("click", function () {
        state.filters.staff = { keyword: "" }; renderStaff();
      });
      body.querySelectorAll("[data-view-user]").forEach(function (b) {
        b.addEventListener("click", function () {
          gotoTab("users", { usersFilter: { keyword: b.getAttribute("data-view-user") } });
        });
      });
      body.querySelectorAll("[data-copy]").forEach(function (b) {
        b.addEventListener("click", function () { copyText(b.getAttribute("data-copy")); });
      });
      body.querySelectorAll("[data-del-admin]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("确认移除该管理员？")) return;
          api("/manager/api/admins/" + encodeURIComponent(b.getAttribute("data-del-admin")), { method: "DELETE" })
            .then(function (r) { toast(msgOf(r, "已移除")); if (r.data.code === 0) renderStaff(); });
        });
      });
    });
  }

  function renderMembersList(body) {
    body.innerHTML = loading("正在加载成员…");
    api("/manager/api/members").then(function (res) {
      var list = arrOf(res);
      var rows = list.map(function (m) {
        return "<tr><td><span class='cell-sub' style='word-break:break-all'>" + esc(m.uuid) +
          " <button class='link-mini' data-copy='" + esc(m.uuid) + "'>复制</button></span></td>" +
          "<td>" + esc(m.account || "—") + "</td><td><span class='tag shipped'>" + esc(m.role || "成员") +
          "</span></td><td>" + esc(m.note || "—") + "</td><td class='nowrap-actions'>" +
          "<button class='mini-btn' data-view-user='" + esc(m.account || "") + "'>用户资料</button>" +
          "<button class='mini-btn danger' data-del-member='" + esc(m.uuid) + "'>移除</button></td></tr>";
      });
      body.innerHTML = '<div class="notice">成员角色用于后台与客服分配，例如把某账号标注为「客服」后即可承接客服会话。</div>' +
        '<div class="stat-grid">' +
          statCard(list.length, "成员", "", "含客服 / 运营 / 仓管") +
          statCard(list.filter(function (m) { return (m.role || "").indexOf("客服") >= 0; }).length, "客服", "", "承接会话") +
          statCard(list.filter(function (m) { return (m.role || "").indexOf("仓管") >= 0; }).length, "仓管", "", "负责发货") +
        "</div>" +
        '<div class="filter-bar" style="margin-top:16px"><button class="btn" id="st-add-member">＋ 添加成员</button></div>' +
        table(["UUID", "账号", "角色", "备注", "操作"], rows, "暂无成员", 820);
      body.querySelector("#st-add-member").addEventListener("click", function () {
        openForm("添加成员", [
          { key: "uuid", label: "账号 UUID", required: true },
          { type: "group", fields: [
            { key: "account", label: "账号名" },
            { key: "role", label: "角色", type: "select", value: "客服", options: [
              { value: "客服" }, { value: "运营" }, { value: "仓管" }, { value: "财务" },
            ] },
          ] },
          { key: "note", label: "备注" },
        ], function (v) {
          if (!v.role) { toast("请选择角色"); return; }
          api("/manager/api/members", { method: "POST", body: JSON.stringify(v) }).then(function (r) {
            toast(msgOf(r, "添加失败"));
            if (r.data.code === 0) { closeModal(); renderStaff(); }
          });
        }, { saveText: "添加" });
      });
      body.querySelectorAll("[data-view-user]").forEach(function (b) {
        b.addEventListener("click", function () {
          gotoTab("users", { usersFilter: { keyword: b.getAttribute("data-view-user") } });
        });
      });
      body.querySelectorAll("[data-copy]").forEach(function (b) {
        b.addEventListener("click", function () { copyText(b.getAttribute("data-copy")); });
      });
      body.querySelectorAll("[data-del-member]").forEach(function (b) {
        b.addEventListener("click", function () {
          if (!confirm("确认移除该成员？")) return;
          api("/manager/api/members/" + encodeURIComponent(b.getAttribute("data-del-member")), { method: "DELETE" })
            .then(function (r) { toast(msgOf(r, "已移除")); if (r.data.code === 0) renderStaff(); });
        });
      });
    });
  }

  // ----------------------------- 数据报表 -----------------------------
  function dateStr(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function rangeStart(days) {
    var d = new Date();
    d.setDate(d.getDate() - (Math.max(1, days) - 1));
    return dateStr(d);
  }

  function renderReports() {
    state.master = renderReports;
    var box = document.getElementById("tab-reports");
    box.innerHTML = loading("正在汇总经营数据…");
    var days = parseInt(state.filters.reports.range, 10) || 30;
    var start = rangeStart(days);
    var end = dateStr(new Date());
    Promise.all([
      safeApi("/order/api/orders/admin/trend?days=" + days),
      safeApi("/order/api/orders/admin/all" + qs({ page: 1, limit: 200, start: start, end: end })),
      safeApi("/order/api/orders/admin/refunds"),
      safeApi("/order/api/invoices/admin/all"),
      safeApi("/contact/api/admin/users/summary"),
      safeApi("/contact/api/admin/users" + qs({ page: 1, limit: 1 })),
      safeApi("/product/api/products?limit=1"),
      safeApi("/coupon/api/coupons/admin/all"),
    ]).then(function (rs) {
      var list = (dataOf(rs[0], {}) || {}).list || [];
      var orders = (dataOf(rs[1], {}) || {}).list || [];
      var refunds = arrOf(rs[2]);
      var invoices = arrOf(rs[3]);
      var users = dataOf(rs[4], {}) || {};
      var usersAll = dataOf(rs[5], {}) || {};
      var prodAll = dataOf(rs[6], {}) || {};
      var coupons = arrOf(rs[7]);

      var totalOrders = 0, revenue = 0, best = { date: "—", revenue: 0 };
      list.forEach(function (d) {
        var o = Number(d.orders || 0), r = Number(d.revenue || 0);
        totalOrders += o; revenue += r;
        if (r > Number(best.revenue || 0)) best = d;
      });
      var aov = totalOrders ? revenue / totalOrders : 0;
      var refundAmount = refunds.reduce(function (s, r) { return s + Number(r.amount || 0); }, 0);
      var pendingInvoices = invoices.filter(function (iv) { return iv.status !== "issued"; }).length;
      var statusCount = {};
      orders.forEach(function (o) { statusCount[o.status] = (statusCount[o.status] || 0) + 1; });

      var maxRev = 1;
      list.forEach(function (d) { if (Number(d.revenue || 0) > maxRev) maxRev = Number(d.revenue); });
      var bars = list.map(function (d) {
        var h = Math.max(3, Math.round((Number(d.revenue || 0) / maxRev) * 150));
        return '<div class="bar-wrap"><div class="bar" style="height:' + h + 'px">' +
          '<span class="tip">' + (d.revenue ? money(d.revenue) : "") + "</span></div>" +
          '<div class="bar-x">' + esc(String(d.date || "").slice(5)) + "</div></div>";
      }).join("");

      var dailyRows = list.map(function (d, i) {
        var cur = Number(d.revenue || 0);
        var prev = i > 0 ? Number(list[i - 1].revenue || 0) : null;
        var delta = (prev === null || prev === 0) ? null : ((cur - prev) / prev) * 100;
        var deltaHtml = delta === null ? '<span class="muted">—</span>'
          : delta >= 0 ? '<span style="color:var(--ok)">▲ ' + delta.toFixed(1) + "%</span>"
          : '<span style="color:var(--danger)">▼ ' + Math.abs(delta).toFixed(1) + "%</span>";
        return "<tr><td>" + esc(d.date) + "</td><td>" + Number(d.orders || 0) + "</td><td>" + money(cur) +
          "</td><td>" + money(Number(d.orders || 0) ? cur / Number(d.orders) : 0) + "</td><td>" + deltaHtml + "</td></tr>";
      }).reverse().join("");

      var chips = ["paid", "shipped", "completed", "pending", "cancelled"].filter(function (s) { return statusCount[s]; })
        .map(function (s) { return '<span class="chip">' + esc(STATUS_LABEL[s] || s) + "：" + statusCount[s] + "</span>"; }).join("");

      box.innerHTML =
        pageHead("数据报表", '<div class="filter-bar" style="margin:0">' +
            '<select id="rp-range">' + [7, 30, 90].map(function (d) {
              return '<option value="' + d + '"' + (days === d ? " selected" : "") + ">近 " + d + " 天</option>";
            }).join("") + "</select>" +
            '<button class="btn ghost sm" id="rp-refresh">刷新</button></div>') +
        '<div class="notice">统计区间：' + esc(start) + " ~ " + esc(end) +
          "；营业额只统计已支付（含发货 / 完成）订单，明细导出最多最近 200 单。</div>" +
        '<div class="stat-grid">' +
          statCard(money(revenue), "期间营业额", "", "峰值 " + (best.date || "—") + " · " + money(best.revenue || 0)) +
          statCard(totalOrders, "期间订单", "", "日均 " + (days ? (totalOrders / days).toFixed(1) : "0") + " 单") +
          statCard(money(aov), "订单均价", "", "营业额 / 订单数") +
          statCard(refunds.length, "退款单", refunds.length ? "var(--warn)" : "", "金额 " + money(refundAmount)) +
          statCard(pendingInvoices, "待开发票", pendingInvoices ? "var(--warn)" : "", "共 " + invoices.length + " 条申请") +
          statCard(users.todayNew || 0, "今日新增用户", "", "累计 " + (users.total || 0) + " 人") +
          statCard(prodAll.total || 0, "在售商品", "", "账号库 " + (usersAll.total || 0) + " 个") +
          statCard(coupons.length, "优惠券模板", "", "含启用 / 停用") +
        "</div>" +
        '<div class="grid-2" style="margin-top:18px">' +
          '<div class="panel"><div class="card-title">每日营业额</div>' +
            (list.length ? '<div class="chart">' + bars + "</div>" : '<div class="empty">暂无订单数据</div>') + "</div>" +
          '<div class="panel"><div class="card-title">期间订单结构</div>' +
            '<div class="chips">' + (chips || '<span class="muted">暂无订单</span>') + "</div>" +
            '<div class="notice" style="margin-top:14px">经营提示：' +
              (refunds.length ? "有 " + refunds.length + " 笔退款需关注" : "暂无退款") + "；" +
              (pendingInvoices ? pendingInvoices + " 张发票待开具" : "发票已处理完毕") + "。</div>" +
            '<div class="filter-bar" style="margin-top:12px">' +
              '<button class="btn ghost sm" id="rp-exp-orders">导出订单明细</button>' +
              '<button class="btn ghost sm" id="rp-exp-products">导出商品清单</button>' +
              '<button class="btn ghost sm" id="rp-exp-users">导出用户清单</button>' +
              '<button class="btn ghost sm" id="rp-exp-coupons">导出优惠券</button>' +
              '<button class="btn ghost sm" id="rp-exp-refunds">导出退款单</button>' +
            "</div></div>" +
        "</div>" +
        '<div class="panel" style="margin-top:18px"><div class="card-title">每日明细</div>' +
          '<div class="table-scroll"><table class="compact"><thead><tr><th>日期</th><th>订单数</th><th>营业额</th><th>单均</th><th>环比</th></tr></thead><tbody>' +
          (dailyRows || '<tr><td colspan="5" class="empty">暂无数据</td></tr>') + "</tbody></table></div>" +
          '<div class="pagination"><button class="btn ghost sm" id="rp-exp-daily">导出日报 CSV</button></div></div>';

      box.querySelector("#rp-range").addEventListener("change", function (e) {
        state.filters.reports.range = e.target.value;
        renderReports();
      });
      box.querySelector("#rp-refresh").addEventListener("click", renderReports);
      box.querySelector("#rp-exp-daily").addEventListener("click", function () {
        if (!list.length) { toast("暂无数据可导出"); return; }
        downloadCsv("report-" + start + "_" + end + ".csv", ["日期", "订单数", "营业额"],
          list.map(function (d) { return [d.date, d.orders, d.revenue]; }));
        toast("已导出 " + list.length + " 天数据");
      });
      box.querySelector("#rp-exp-orders").addEventListener("click", function () {
        if (!orders.length) { toast("区间内没有订单"); return; }
        downloadCsv("orders-" + start + "_" + end + ".csv",
          ["订单号", "用户", "状态", "合计", "优惠", "实付", "下单时间", "收货地址"],
          orders.map(function (o) {
            return [o.order_no, o.username, statusLabel(o.status), o.total_amount, o.discount,
              o.paid_amount, o.created_at, o.address];
          }));
        toast("已导出 " + orders.length + " 条订单");
      });
      box.querySelector("#rp-exp-products").addEventListener("click", function () {
        api("/product/api/products?limit=200").then(function (r) {
          var plist = (dataOf(r, {}) || {}).list || [];
          if (!plist.length) { toast("暂无商品"); return; }
          downloadCsv("products-" + todayStamp() + ".csv",
            ["PID", "名称", "分类", "价格", "规格数", "总库存", "精选"],
            plist.map(function (p) {
              var variants = p.variants || [];
              var stock = variants.reduce(function (s, v) { return s + Number(v.stock || 0); }, 0);
              return [p.pid, p.name, CATEGORY_LABEL[p.category] || p.category,
                p.price, variants.length, stock, p.featured ? "是" : "否"];
            }));
          toast("已导出 " + plist.length + " 个商品");
        });
      });
      box.querySelector("#rp-exp-users").addEventListener("click", function () {
        api("/contact/api/admin/users?limit=200").then(function (r) {
          var ulist = (dataOf(r, {}) || {}).list || [];
          if (!ulist.length) { toast("暂无用户"); return; }
          downloadCsv("users-" + todayStamp() + ".csv",
            ["账号", "昵称", "UUID", "登录次数", "最近登录", "注册时间", "微信绑定", "身份"],
            ulist.map(function (u) {
              return [u.username, u.nickname, u.uuid, u.login_count || 0, u.last_login_at,
                u.created_at, u.wechat_bound ? "是" : "否",
                u.is_admin ? "管理员" : (u.is_member ? "成员" : "普通用户")];
            }));
          toast("已导出 " + ulist.length + " 个账号");
        });
      });
      box.querySelector("#rp-exp-coupons").addEventListener("click", function () {
        if (!coupons.length) { toast("暂无优惠券"); return; }
        downloadCsv("coupons-" + todayStamp() + ".csv",
          ["编码", "标题", "类型", "门槛", "优惠值", "已领", "总量", "启用"],
          coupons.map(function (c) {
            return [c.code, c.title, c.type, c.threshold, c.value, c.claimed || 0, c.total || "不限", c.active ? "是" : "否"];
          }));
        toast("已导出 " + coupons.length + " 个优惠券");
      });
      box.querySelector("#rp-exp-refunds").addEventListener("click", function () {
        if (!refunds.length) { toast("暂无退款单"); return; }
        downloadCsv("refunds-" + todayStamp() + ".csv",
          ["退款单号", "订单号", "用户", "金额", "原因", "状态", "申请时间"],
          refunds.map(function (rf) {
            return [rf.refund_no, rf.order_no, rf.username, rf.amount, rf.reason,
              REFUND_LABEL[rf.status] || rf.status, rf.created_at];
          }));
        toast("已导出 " + refunds.length + " 条退款单");
      });
    }).catch(function () { box.innerHTML = failBox("报表加载失败，请确认网关与订单服务已启动。"); });
  }

  // ----------------------------- 推荐运营 -----------------------------
  function renderRecommend() {
    state.master = renderRecommend;
    var box = document.getElementById("tab-recommend");
    box.innerHTML =
      pageHead("推荐运营", '<button class="btn ghost sm" id="rc-sync">同步商品元数据</button>' +
        '<button class="btn sm" id="rc-refresh">刷新</button>') +
      subTabs([
        { key: "hot", label: "热门榜" },
        { key: "for-you", label: "猜你喜欢" },
        { key: "feed", label: "推荐流" },
        { key: "related", label: "相关推荐" },
      ], state.recommendView) +
      '<div id="rc-body">' + loading() + "</div>";
    box.querySelector("#rc-sync").addEventListener("click", function () {
      api("/recommend/api/recommend/products/sync", { method: "POST" }).then(function (r) {
        var synced = (dataOf(r, {}) || {}).synced || 0;
        toast(r.data.code === 0 ? "已同步 " + synced + " 个商品" : msgOf(r, "同步失败"));
        if (r.data.code === 0) loadRecommend();
      });
    });
    box.querySelector("#rc-refresh").addEventListener("click", loadRecommend);
    bindSubTabs(box, function (key) { state.recommendView = key; renderRecommend(); });
    loadRecommend();
  }

  function recommendRows(list) {
    return list.map(function (p, i) {
      return "<tr data-rec-pid='" + esc(p.pid || "") + "' style='cursor:pointer'><td><span class='rank-no'>" + (i + 1) + "</span></td><td>" +
        "<div>" + esc(p.emoji || "🛍") + " " + esc(p.name) + "</div>" +
        "<div class='cell-sub'>" + esc(p.pid) + "</div></td><td>" +
        esc(CATEGORY_LABEL[p.category] || p.category || "—") + "</td><td>" + money(p.price) +
        "</td><td>" + Number(p.score || 0).toFixed(2) + "</td><td>" + esc(p.reason || "—") +
        (p.section ? "<div class='cell-sub'>" + esc(p.section) + "</div>" : "") + "</td></tr>";
    });
  }

  function loadRecommend() {
    var holder = document.getElementById("rc-body");
    if (!holder) return;
    holder.innerHTML = loading("正在计算推荐结果…");
    var view = state.recommendView;
    var pid = state.filters.recommend.pid;
    var urls = {
      hot: "/recommend/api/recommend/hot?limit=30",
      "for-you": "/recommend/api/recommend/for-you?limit=30",
      feed: "/recommend/api/recommend/feed?limit=30",
      related: "/recommend/api/recommend/related?limit=20" + (pid ? "&pid=" + encodeURIComponent(pid) : ""),
    };
    Promise.all([safeApi(urls[view]), safeApi("/recommend/api/health")]).then(function (rs) {
      var list = (dataOf(rs[0], {}) || {}).list || [];
      var health = dataOf(rs[1], {}) || {};
      var tip = view === "hot" ? "热门榜按全场行为加权 + 时间衰减排序。"
        : view === "for-you" ? "猜你喜欢基于当前登录账号的行为；无行为时回落热门。"
        : view === "feed" ? "推荐流混合个性化、热门与新品，供首页信息流使用。"
        : "相关推荐按商品共现相似度计算，同品类兜底。";
      holder.innerHTML =
        '<div class="stat-grid" style="margin-bottom:18px">' +
          statCard(health.products || 0, "推荐库商品", "", "来自商品服务元数据") +
          statCard(list.length, "当前结果", "", "榜单条目") +
          statCard(list.length ? Number(list[0].score || 0).toFixed(2) : "0.00", "最高得分", "", "行为加权后") +
        "</div>" +
        (view === "related"
          ? '<div class="filter-bar"><input id="rc-pid" list="rc-pid-list" placeholder="输入或选择商品 PID" value="' + esc(pid) + '"/>' +
            '<datalist id="rc-pid-list"></datalist>' +
            '<button class="btn sm" id="rc-query">查询相关推荐</button>' +
            '<button class="mini-btn" id="rc-pick">载入商品列表</button></div>'
          : '<div class="notice">' + tip + "</div>") +
        table(["#", "商品", "分类", "价格", "得分", "推荐理由"], recommendRows(list),
          view === "related" ? "暂无相关推荐（可先同步商品元数据）" : "暂无推荐数据", 820) +
        '<div class="notice" style="margin-top:12px">点击任意商品行可跳转到商品管理查看对应商品。</div>';
      holder.querySelectorAll("[data-rec-pid]").forEach(function (tr) {
        tr.addEventListener("click", function () {
          var pid2 = tr.getAttribute("data-rec-pid");
          if (pid2) gotoTab("products", { productsFilter: { keyword: pid2 } });
        });
      });
      var qb = holder.querySelector("#rc-query");
      if (qb) {
        var doQuery = function () {
          state.filters.recommend.pid = holder.querySelector("#rc-pid").value.trim();
          loadRecommend();
        };
        qb.addEventListener("click", doQuery);
        holder.querySelector("#rc-pid").addEventListener("keydown", function (e) {
          if (e.key === "Enter") doQuery();
        });
        holder.querySelector("#rc-pick").addEventListener("click", function () {
          api("/product/api/products?limit=50&sort=new").then(function (r) {
            var items = ((dataOf(r, {}) || {}).list) || [];
            var dl = holder.querySelector("#rc-pid-list");
            dl.innerHTML = items.map(function (p) {
              return '<option value="' + esc(p.pid) + '">' + esc(p.name) + "</option>";
            }).join("");
            toast("已载入 " + items.length + " 个商品，输入框可下拉选择");
          });
        });
      }
    });
  }

  // ----------------------------- 服务监控 -----------------------------
  var SERVICES = [
    { key: "contact", name: "聊天 / 账号", prefix: "/contact" },
    { key: "profile", name: "个人资料", prefix: "/profile" },
    { key: "cart", name: "购物车", prefix: "/cart" },
    { key: "auth", name: "鉴权", prefix: "/auth" },
    { key: "manager", name: "权限 / 管理", prefix: "/manager" },
    { key: "publish", name: "发布", prefix: "/publish" },
    { key: "order", name: "订单 / 支付", prefix: "/order" },
    { key: "product", name: "商品", prefix: "/product" },
    { key: "address", name: "地址", prefix: "/address" },
    { key: "favorite", name: "收藏", prefix: "/favorite" },
    { key: "review", name: "评价", prefix: "/review" },
    { key: "coupon", name: "优惠券", prefix: "/coupon" },
    { key: "membership", name: "会员", prefix: "/membership" },
    { key: "freight", name: "运费", prefix: "/freight" },
    { key: "community", name: "社区", prefix: "/community" },
    { key: "recommend", name: "推荐引擎", prefix: "/recommend" },
    { key: "seckill", name: "秒杀", prefix: "/seckill" },
    { key: "groupbuy", name: "拼团", prefix: "/groupbuy" },
    { key: "distribution", name: "分销", prefix: "/distribution" },
    { key: "live", name: "直播", prefix: "/live" },
  ];

  var sysTimer = null;

  function pingService(svc) {
    var started = (window.performance && performance.now) ? performance.now() : Date.now();
    function finish(obj) {
      var now = (window.performance && performance.now) ? performance.now() : Date.now();
      obj.ms = Math.round(now - started);
      return obj;
    }
    return fetch(svc.prefix + "/api/health", { cache: "no-store" })
      .then(function (r) {
        return r.text().then(function (text) {
          var json = null;
          try { json = JSON.parse(text); } catch (e) { json = null; }
          if (!r.ok || !json || json.code !== 0) {
            return finish({ svc: svc, ok: false, text: "HTTP " + r.status });
          }
          return finish({ svc: svc, ok: true, data: json.data || {} });
        });
      })
      .catch(function (e) {
        return finish({ svc: svc, ok: false, text: (e && e.message) ? e.message : "无法连接" });
      });
  }

  function setSystemAuto(on) {
    state.systemAuto = !!on;
    if (sysTimer) { clearInterval(sysTimer); sysTimer = null; }
    if (state.systemAuto) {
      sysTimer = setInterval(function () {
        if (state.tab === "system" && !modalOpen()) loadSystem(true);
      }, 30000);
    }
  }

  function renderSystem() {
    state.master = renderSystem;
    var box = document.getElementById("tab-system");
    if (!box.querySelector("#sys-results")) {
      box.innerHTML =
        pageHead("服务监控", '<label class="check-line" style="margin-right:10px"><input type="checkbox" id="sys-auto"' +
          (state.systemAuto ? " checked" : "") + "/> 自动刷新（30 秒）</label>" +
          '<button class="btn ghost sm" id="sys-export">导出诊断</button>' +
          '<button class="btn sm" id="sys-refresh">立即检测</button>') +
        '<div class="notice">通过统一网关逐个探测微服务 /api/health，用于快速定位某个服务未启动。小程序与后台共用同一网关，这里显示的就是真实可用性。</div>' +
        '<div id="sys-meta"></div>' +
        '<div id="sys-stats"></div>' +
        '<div id="sys-results" class="panel" style="margin-top:18px">' + loading("正在检测服务…") + "</div>";
      box.querySelector("#sys-refresh").addEventListener("click", function () { loadSystem(false); });
      box.querySelector("#sys-auto").addEventListener("change", function (e) { setSystemAuto(e.target.checked); });
      box.querySelector("#sys-export").addEventListener("click", function () { exportDiagnostics(); });
    }
    loadSystem(false);
  }

  function exportDiagnostics() {
    var results = state.sysLast || [];
    var payload = {
      generated_at: new Date().toISOString(),
      meta: state.meta || null,
      gateway: state.meta ? state.meta.gateway : "",
      services: results.map(function (r) {
        return { key: r.svc.key, name: r.svc.name, prefix: r.svc.prefix, ok: r.ok, ms: r.ms, data: r.data || null, error: r.text || "" };
      }),
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "diagnostics-" + todayStamp() + ".json";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    toast("已导出诊断信息");
  }

  function loadSystem(silent) {
    var holder = document.getElementById("sys-results");
    if (!holder) return;
    if (!silent) holder.innerHTML = loading("正在检测 " + SERVICES.length + " 个微服务…");
    var started = Date.now();
    Promise.all(SERVICES.map(pingService)).then(function (results) {
      state.sysLast = results;
      var online = results.filter(function (r) { return r.ok; });
      var total = results.length;
      var sum = results.reduce(function (s, r) { return s + r.ms; }, 0);
      var slow = results.slice().sort(function (a, b) { return b.ms - a.ms; })[0] || { ms: 0, svc: { name: "—" } };
      var rows = results.map(function (r) {
        var d = r.data || {};
        var extra = Object.keys(d).filter(function (k) { return ["db", "service"].indexOf(k) < 0; })
          .map(function (k) { return k + "=" + (typeof d[k] === "object" ? JSON.stringify(d[k]) : d[k]); }).join(" · ");
        var level = !r.ok ? '<span class="tag off">离线</span>'
          : (r.ms > 800 ? '<span class="tag slow">较慢</span>' : '<span class="tag on">在线</span>');
        return "<tr><td>" + esc(r.svc.name) + "<div class='cell-sub'>" + esc(r.svc.key) + "</div></td>" +
          "<td><span class='cell-sub'>" + esc(r.svc.prefix || "—") + "</span></td><td class='nowrap'>" + level + "</td>" +
          "<td class='nowrap' style='font-weight:600;color:" + (!r.ok ? "var(--danger)" : (r.ms > 800 ? "var(--warn)" : "var(--ok)")) + "'>" + r.ms + " ms</td>" +
          "<td class='cell-sub' style='word-break:break-all'>" + esc(d.db || r.text || "—") + "</td>" +
          "<td class='cell-sub'>" + esc(extra || "—") + "</td></tr>";
      });
      var metaBox = document.getElementById("sys-meta");
      if (metaBox && !metaBox.getAttribute("data-ready")) {
        api("/api/meta").then(function (r) {
          var m = dataOf(r, null);
          if (!m) return;
          state.meta = m;
          var ports = m.ports || {};
          metaBox.innerHTML = '<div class="panel"><div class="card-title">运行环境</div>' +
            '<div class="detail-grid">' +
              "<div><span class='muted'>后台版本</span><div>" + esc(m.version || "—") + "</div></div>" +
              "<div><span class='muted'>网关</span><div>" + esc(m.gateway || "—") + "</div></div>" +
              "<div><span class='muted'>微服务</span><div>" + (m.services || []).length + " 个</div></div>" +
              "<div><span class='muted'>实时推送</span><div>" + (m.sse ? "已启用" : "未启用") + "</div></div>" +
            "</div>" +
            '<div class="chips" style="margin-top:10px">' + (m.services || []).map(function (s) {
              return '<span class="chip">' + esc(s.name) + " · :" + esc(ports[s.key] || "") + "</span>";
            }).join("") + "</div></div>";
          metaBox.setAttribute("data-ready", "1");
        });
      }
      var stats = document.getElementById("sys-stats");
      if (stats) {
        stats.innerHTML = '<div class="stat-grid">' +
          statCard(online.length + " / " + total, "在线服务", online.length < total ? "var(--danger)" : "var(--ok)",
            online.length < total ? "有服务未启动" : "全部正常") +
          statCard(Math.round(sum / (total || 1)) + " ms", "平均响应", "", "含网关转发耗时") +
          statCard(slow.ms + " ms", "最慢服务", "", slow.svc.name) +
          statCard(new Date().toLocaleTimeString(), "检测时间", "", state.systemAuto ? "每 30 秒自动刷新" : "手动刷新") +
        "</div>";
      }
      holder.innerHTML = table(["服务", "路由前缀", "状态", "响应", "数据库 / 错误", "附加信息"], rows, "暂无数据", 980) +
        '<div class="pagination"><span>共 ' + total + " 个服务，耗时 " + (Date.now() - started) + " ms</span></div>";
    });
  }

  // ----------------------------- 分页 -----------------------------
  function pagination(total, page, limit, key) {
    total = Number(total) || 0;
    var pages = Math.max(1, Math.ceil(total / limit));
    if (pages <= 1) return "";
    var prev = page > 1 ? '<button class="btn sm ghost" data-pg="' + (page - 1) + '">上一页</button>' : "<span class='muted'>上一页</span>";
    var next = page < pages ? '<button class="btn sm ghost" data-pg="' + (page + 1) + '">下一页</button>' : "<span class='muted'>下一页</span>";
    return '<div class="pagination">' + prev + "<span>第 " + page + " / " + pages + " 页 · 共 " + total + " 条</span>" + next + "</div>";
  }
  function bindPagination(box, key, render) {
    box.querySelectorAll("[data-pg]").forEach(function (b) {
      b.addEventListener("click", function () { state.pages[key] = +b.getAttribute("data-pg"); render(); });
    });
  }

  // ----------------------------- 实时推送（SSE） -----------------------------
  var liveConnected = false;

  function setLive(ok) {
    var dot = document.getElementById("live-dot");
    if (!dot) return;
    if (ok) { dot.textContent = "实时已连接"; dot.className = "live-dot on"; }
    else { dot.textContent = "实时未连接"; dot.className = "live-dot off"; }
  }

  function refreshLiveTab() {
    if (modalOpen()) return;
    if (["overview", "orders", "products", "stock"].indexOf(state.tab) < 0) return;
    if (state.master) state.master();
  }

  var streamES = null;
  var streamBad = 0;       // 连续拉取失败次数（多数是 token 被其它端顶掉）
  var streamRetry = 0;     // 断线重连次数（票据只能用一次，重连需要重新换票）
  var lastAuthFix = 0;

  function connectStream() {
    if (!window.EventSource || !state.token) return;
    disconnectStream();
    streamBad = 0;
    var token = state.token;
    // 用一次性短票据建流：token 不再出现在 URL 与访问日志里
    api("/api/stream-ticket", { method: "POST", noAuthRetry: true }).then(function (r) {
      if (state.token !== token) return;   // 已经切换登录态，丢弃旧请求
      var d = r && r.data;
      var ticket = d && d.code === 0 && d.data && d.data.ticket;
      if (!ticket) { liveConnected = false; setLive(false); return; }
      openStream(ticket);
    }).catch(function () { liveConnected = false; setLive(false); });
  }

  function openStream(ticket) {
    var es = new EventSource("/api/stream?ticket=" + encodeURIComponent(ticket));
    streamES = es;
    es.addEventListener("update", function (e) {
      var d; try { d = JSON.parse(e.data); } catch (err) { return; }
      if (!d.ok) {
        streamBad++;
        // 连续拉不到数据：确认登录态是否还有效，失效才退回登录页
        if (streamBad >= 3 && Date.now() - lastAuthFix > 30000) {
          lastAuthFix = Date.now();
          streamBad = 0;
          api("/contact/api/auth/me", { noAuthRetry: true }).then(function (res) {
            if (!res || res.data.code !== 0) expireSession();
          }).catch(function () { /* 网络抖动，保持登录态 */ });
        }
        return;
      }
      streamBad = 0;
      streamRetry = 0;
      if (!liveConnected) { liveConnected = true; setLive(true); }
      renderLiveFeed(d);
      if (d.newOrder || d.stockChanged || d.refundChanged) refreshLiveTab();
    });
    es.onerror = function () {
      if (streamES !== es) return;
      liveConnected = false; setLive(false);
      try { es.close(); } catch (e) { /* ignore */ }
      streamES = null;
      // 票据一次性，断线后需要重新换票；限制重试次数，避免无谓循环
      if (streamRetry < 6 && state.token) {
        streamRetry++;
        setTimeout(function () {
          if (state.token && !streamES) connectStream();
        }, 5000);
      }
    };
  }

  function disconnectStream() {
    if (streamES) {
      try { streamES.close(); } catch (e) { /* 已关闭 */ }
      streamES = null;
    }
    liveConnected = false;
    setLive(false);
  }

  // token 静默续登后重连实时流（旧连接仍带着失效 token，服务端拉不到数据）
  function reconnectStream() {
    var appView = document.getElementById("app-view");
    if (!appView || appView.classList.contains("hidden")) return;
    connectStream();
  }

  function renderLiveFeed(d) {
    var box = document.getElementById("live-feed");
    if (!box) return;
    var items = [];
    var sum = d.summary || {};
    if (sum.todayOrders !== undefined) {
      items.push({ t: "今日经营", c: "", txt: sum.todayOrders + " 单 · " + money(sum.todayRevenue) + " · 待发货 " + int(sum.pendingShip) });
    }
    (d.latestOrders || []).forEach(function (o) {
      items.push({ t: "新订单", c: "ok", txt: (o.order_no || "") + " · " + money(o.paid_amount) + " · " + (o.username || "") });
    });
    var low = d.lowStock || {};
    if (low.out_of_stock || low.low_stock) {
      items.push({ t: "库存预警", c: "warn", txt: "缺货 " + (low.out_of_stock || 0) + " · 低库存 " + (low.low_stock || 0) });
    }
    if (d.pendingRefunds) {
      items.push({ t: "退款待处理", c: "danger", txt: d.pendingRefunds + " 笔" });
    }
    if (!items.length) items.push({ t: "实时", c: "", txt: "暂无新动态" });
    box.innerHTML = items.slice(0, 6).map(function (it) {
      return '<div class="feed-item"><span class="feed-tag ' + it.c + '">' + esc(it.t) + "</span><span>" + esc(it.txt) + "</span></div>";
    }).join("");
  }

  // ----------------------------- 功能开关 -----------------------------
  // 后端：server/featureflag/featureflag.db 的 feature_flags.enabled，0 = 关闭 / 1 = 开启
  var FLAG_API = "/featureflag/api/flags";

  function flagValueTag(v) {
    return v === 1 ? '<span class="tag on">1 开启</span>' : '<span class="tag off">0 关闭</span>';
  }

  function allFlagItems() {
    var out = [];
    (state.flagsGroups || []).forEach(function (g) { out = out.concat(g.items || []); });
    return out;
  }

  function renderFlags() {
    // 存在未保存的修改时，实时刷新不重绘，避免丢失编辑
    state.master = function () { if (!state.flagsDirty) renderFlags(); };
    var box = document.getElementById("tab-flags");
    box.innerHTML = loading("正在加载功能开关…");
    api(FLAG_API + "/admin/all").then(function (res) {
      if (!res || res.data.code !== 0) {
        box.innerHTML = pageHead("功能开关") +
          failBox(msgOf(res, "开关加载失败，请确认功能开关服务（featureflag）已启动"));
        return;
      }
      state.flagsGroups = (res.data.data && res.data.data.groups) || [];
      state.flagsDirty = false;
      box.innerHTML = pageHead("功能开关",
        '<button class="btn ghost sm" id="flags-reset">恢复默认</button>' +
        '<button class="btn ghost sm" id="flags-reload">重新加载</button>' +
        '<button class="btn sm" id="flags-save">保存设置</button>') +
        '<div class="notice">0 = 关闭，1 = 开启。关闭「板块」后该板块整块不显示；板块开启时，可再单独关闭其中的每一项。配置保存在后端 featureflag.db，小程序按分组读取开关：商品详情页在页面重新可见时同步，重新进入页面立即生效；「商品详情页 · 相关推荐」默认关闭。</div>' +
        '<div id="flags-stat" class="stat-grid" style="margin-top:18px"></div>' +
        '<div id="flags-list"></div>';
      box.querySelector("#flags-reload").addEventListener("click", function () { renderFlags(); });
      box.querySelector("#flags-save").addEventListener("click", saveFlags);
      box.querySelector("#flags-reset").addEventListener("click", resetFlags);
      drawFlags();
    }).catch(function () {
      box.innerHTML = pageHead("功能开关") +
        failBox("功能开关服务不可用，请确认 server/featureflag 已启动");
    });
  }

  function drawFlags() {
    updateFlagStats();
    var list = document.getElementById("flags-list");
    if (!list) return;
    list.innerHTML = (state.flagsGroups || []).map(function (g) {
      var rows = (g.items || []).map(function (it) {
        var child = !!it.parent_key;
        return '<label class="flag-row' + (child ? " child" : "") + '">' +
          '<input type="checkbox" data-key="' + esc(it.key) + '"' +
          (it.enabled === 1 ? " checked" : "") + '/>' +
          '<span class="flag-name">' + esc(it.name) + "</span>" +
          '<span class="flag-key">' + esc(it.key) + "</span>" +
          '<span class="flag-desc">' + esc(it.description || "") + "</span>" +
          '<span class="flag-val">' + flagValueTag(it.enabled) + "</span>" +
          "</label>";
      }).join("");
      return '<div class="panel" style="margin-top:18px"><div class="card-title">' + esc(g.name) +
        '<span class="muted" style="font-size:12px;font-weight:400;margin-left:auto">' +
        (g.items || []).length + " 项</span></div>" +
        '<div class="flag-group">' + rows + "</div></div>";
    }).join("") || failBox("暂无开关配置");

    list.querySelectorAll("input[data-key]").forEach(function (input) {
      input.addEventListener("change", function () {
        var key = input.getAttribute("data-key");
        var val = input.checked ? 1 : 0;
        allFlagItems().forEach(function (it) { if (it.key === key) it.enabled = val; });
        state.flagsDirty = true;
        var row = input.closest(".flag-row");
        var valEl = row && row.querySelector(".flag-val");
        if (valEl) valEl.innerHTML = flagValueTag(val);
        updateFlagStats();
      });
    });
  }

  function updateFlagStats() {
    var el = document.getElementById("flags-stat");
    if (!el) return;
    var items = allFlagItems();
    var on = items.filter(function (it) { return it.enabled === 1; }).length;
    el.innerHTML = statCard(items.length, "开关总数", "", "按板块 / 子项两级控制") +
      statCard(on, "已开启（1）", "#0a8a5f", "") +
      statCard(items.length - on, "已关闭（0）", "#767c91", "");
  }

  function saveFlags() {
    var map = {};
    allFlagItems().forEach(function (it) { map[it.key] = it.enabled === 1 ? 1 : 0; });
    if (!Object.keys(map).length) { toast("没有可保存的开关"); return; }
    api(FLAG_API + "/admin/batch", { method: "PUT", body: JSON.stringify({ flags: map }) }).then(function (res) {
      if (!res || res.data.code !== 0) { toast(msgOf(res, "保存失败")); return; }
      var saved = (res.data.data && res.data.data.flags) || map;
      allFlagItems().forEach(function (it) {
        if (saved[it.key] !== undefined) it.enabled = Number(saved[it.key]) === 1 ? 1 : 0;
      });
      state.flagsDirty = false;
      toast(msgOf(res, "已保存"));
      drawFlags();
    });
  }

  function resetFlags() {
    if (!window.confirm("确定把所有功能开关恢复为内置默认值吗？")) return;
    api(FLAG_API + "/admin/reset", { method: "POST", body: "{}" }).then(function (res) {
      if (!res || res.data.code !== 0) { toast(msgOf(res, "恢复失败")); return; }
      state.flagsDirty = false;
      toast(msgOf(res, "已恢复默认"));
      renderFlags();
    });
  }

  // ----------------------------- 启动 -----------------------------
  function boot() {
    // 商品 / 品牌图片缺失时不显示破图占位，避免表格错位
    document.addEventListener("error", function (e) {
      var t = e.target;
      if (t && t.tagName === "IMG") t.style.visibility = "hidden";
    }, true);
    bindLogin();
    // 没有 token 直接显示登录框（UUID 不再是登录凭证）
    if (!state.token) { showLogin(); return; }
    // 有 token 先校验；失效就退回登录页，必须重新输入密码
    api("/contact/api/auth/me", { noAuthRetry: true }).then(function (res) {
      if (res && res.data.code === 0 && res.data.data) {
        state.user = res.data.data;
        return afterLogin();
      }
      clearSession();
      showLogin();
      return false;
    }).catch(function () { showLogin(); });
  }
  boot();
})();
