/* 页面设计助手 · 拖拽画布
   纯前端工作区：组件库、画板、属性、图层、撤销、页面、预览、导入导出。
   草稿保存在浏览器 localStorage，所有用户文案只走 textContent。 */
(function () {
  'use strict';

  var STORAGE_KEY = 'tb_da_canvas_v1';
  var MAX_PAGES = 20;
  var MAX_ITEMS = 200;
  var MAX_TEXT = 500;
  var MAX_NAME = 40;
  var MIN_W = 320, MAX_W = 1600, MIN_H = 360, MAX_H = 2000;
  var HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  var DEVICES = {
    desktop: { w: 1200, h: 820 },
    tablet: { w: 768, h: 900 },
    phone: { w: 390, h: 760 }
  };

  function style(over) {
    var base = {
      background: 'transparent', color: '#465064', borderColor: 'transparent',
      borderWidth: 0, borderStyle: 'solid', radius: 0, fontSize: 14,
      fontWeight: 400, align: 'left', padding: 0, opacity: 1
    };
    if (over) {
      Object.keys(over).forEach(function (k) { base[k] = over[k]; });
    }
    return base;
  }

  var TYPES = {
    appbar: {
      group: '布局', label: '应用顶栏', short: '▤', valign: 'center',
      w: 1080, h: 64, text: '我的产品',
      style: style({ background: '#FFFFFF', color: '#1B2234', borderColor: '#E4E8F0', borderWidth: 1, fontSize: 13, fontWeight: 700, padding: 16 })
    },
    sidebar: {
      group: '布局', label: '侧栏', short: '◫', valign: 'top',
      w: 220, h: 640, text: '组件库',
      style: style({ background: '#F7F8FC', color: '#465064', borderColor: '#E4E8F0', borderWidth: 1, fontSize: 12, fontWeight: 650, padding: 14 })
    },
    canvasbox: {
      group: '布局', label: '画布区', short: '▧', valign: 'top',
      w: 640, h: 640, text: '画布区域\n把组件拖到这里',
      style: style({ background: '#FBFCFE', color: '#8490A5', borderColor: '#BFC8D8', borderWidth: 1, borderStyle: 'dashed', fontSize: 12, padding: 14 })
    },
    panel: {
      group: '布局', label: '属性面板', short: '◻', valign: 'top',
      w: 260, h: 640, text: '属性面板',
      style: style({ background: '#FFFFFF', color: '#465064', borderColor: '#E4E8F0', borderWidth: 1, fontSize: 12, fontWeight: 650, padding: 14 })
    },
    card: {
      group: '布局', label: '卡片', short: '▭', valign: 'top',
      w: 300, h: 170, text: '卡片标题\n这里是卡片说明，可以换成你的内容。',
      style: style({ background: '#FFFFFF', color: '#465064', borderColor: '#E4E8F0', borderWidth: 1, radius: 14, fontSize: 12, lineHeight: 1.6, padding: 16 })
    },
    heading: {
      group: '基础', label: '标题', short: 'H', valign: 'center',
      w: 360, h: 56, text: '页面标题',
      style: style({ color: '#1B2234', fontSize: 30, fontWeight: 750 })
    },
    text: {
      group: '基础', label: '正文', short: '¶', valign: 'top',
      w: 360, h: 76, text: '这里放一段说明文字，用一句话讲清这个页面要做什么。',
      style: style({ color: '#5B6478', fontSize: 14, lineHeight: 1.65 })
    },
    button: {
      group: '基础', label: '按钮', short: '⬭', valign: 'center',
      w: 128, h: 42, text: '按钮',
      style: style({ background: '#5B6CFF', color: '#FFFFFF', borderColor: '#5B6CFF', borderWidth: 0, radius: 10, fontSize: 13, fontWeight: 700, align: 'center' })
    },
    input: {
      group: '基础', label: '输入框', short: '⌨', valign: 'center',
      w: 280, h: 42, text: '请输入内容',
      style: style({ background: '#FFFFFF', color: '#8490A5', borderColor: '#D9DEE8', borderWidth: 1, radius: 9, fontSize: 12, padding: 12 })
    },
    textarea: {
      group: '基础', label: '多行输入', short: '☰', valign: 'top',
      w: 320, h: 96, text: '请输入内容',
      style: style({ background: '#FFFFFF', color: '#8490A5', borderColor: '#D9DEE8', borderWidth: 1, radius: 9, fontSize: 12, padding: 12 })
    },
    select: {
      group: '基础', label: '下拉框', short: '▾', valign: 'center',
      w: 220, h: 42, text: '请选择',
      style: style({ background: '#FFFFFF', color: '#5B6478', borderColor: '#D9DEE8', borderWidth: 1, radius: 9, fontSize: 12, padding: 12 })
    },
    badge: {
      group: '基础', label: '标签', short: '●', valign: 'center',
      w: 90, h: 26, text: '标签',
      style: style({ background: '#EEF0FF', color: '#5B6CFF', borderColor: '#CBD1FF', borderWidth: 1, radius: 999, fontSize: 11, fontWeight: 700, align: 'center' })
    },
    image: {
      group: '基础', label: '图片', short: '▨', valign: 'center',
      w: 280, h: 160, text: '图片区域',
      style: style({ background: '#EEF1F8', radius: 10 })
    },
    table: {
      group: '基础', label: '表格', short: '▦', valign: 'top',
      w: 440, h: 200, text: '',
      style: style({ background: '#FFFFFF', borderColor: '#E4E8F0', borderWidth: 1, radius: 9, fontSize: 10 })
    },
    divider: {
      group: '基础', label: '分隔线', short: '─', valign: 'center',
      w: 360, h: 2, text: '',
      style: style({ background: '#E4E8F0' })
    }
  };

  var GROUPS = [
    { name: '布局', types: ['appbar', 'sidebar', 'canvasbox', 'panel', 'card'] },
    { name: '基础', types: ['heading', 'text', 'button', 'input', 'textarea', 'select', 'badge', 'image', 'table', 'divider'] }
  ];

  var S = {
    ready: false, doc: null, page: 0, selected: '', zoom: 0.6, zoomMode: 'fit',
    history: [], hi: -1, saveTimer: 0, dirty: false, gesture: null,
    previewOpen: false, fullscreen: false, sideCollapsed: false, lastFocus: null,
    aiOpen: false, aiBusy: false, aiMode: 'replace', aiController: null, aiHistory: []
  };

  function $(id) { return document.getElementById(id); }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function clamp(n, a, b) { return Math.min(b, Math.max(a, n)); }
  function round4(n) { return Math.round(n / 4) * 4; }
  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : fallback;
  }
  function uid(prefix) {
    return (prefix || 'i') + '_' + Date.now().toString(36) + '_' +
      Math.random().toString(36).slice(2, 8);
  }
  function cleanText(v, max) {
    return String(v == null ? '' : v).replace(/\r\n?/g, '\n').slice(0, max == null ? MAX_TEXT : max);
  }
  function cleanName(v, fallback) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
    return s || fallback || '图层';
  }
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function colorValue(v, fallback) {
    var s = String(v == null ? '' : v).trim();
    if (!s || s.length > 40 || /[;{}<>\\]/.test(s)) return fallback;
    return s;
  }
  function hexValue(v, fallback) {
    var s = String(v || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s;
    if (/^#[0-9a-f]{3}$/i.test(s)) {
      return '#' + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2) + s.charAt(3) + s.charAt(3);
    }
    return fallback || '#FFFFFF';
  }
  function toast(text) {
    var node = $('daToast');
    if (!node) return;
    node.textContent = text;
    node.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { node.classList.remove('show'); }, 2200);
  }

  function defaultPage() {
    return {
      id: uid('p'), name: '页面 1', width: 1200, height: 820,
      background: '#FFFFFF', items: []
    };
  }
  function defaultDoc() {
    return { version: 1, pages: [defaultPage()] };
  }

  function normalizeStyle(raw, def) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var out = style(def);
    out.background = colorValue(src.background, def.background);
    out.color = colorValue(src.color, def.color);
    out.borderColor = colorValue(src.borderColor, def.borderColor);
    out.borderWidth = clamp(Math.round(num(src.borderWidth, def.borderWidth)), 0, 20);
    out.borderStyle = src.borderStyle === 'dashed' ? 'dashed' : (def.borderStyle || 'solid');
    out.radius = clamp(Math.round(num(src.radius, def.radius)), 0, 200);
    out.fontSize = clamp(Math.round(num(src.fontSize, def.fontSize)), 8, 96);
    out.fontWeight = clamp(Math.round(num(src.fontWeight, def.fontWeight) / 50) * 50, 300, 800);
    out.align = ['left', 'center', 'right'].indexOf(src.align) >= 0 ? src.align : def.align;
    out.padding = clamp(Math.round(num(src.padding, def.padding)), 0, 60);
    out.opacity = clamp(num(src.opacity, def.opacity), 0.1, 1);
    return out;
  }

  function normalizeDoc(raw) {
    var pagesRaw = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.pages) ? raw.pages : null);
    if (!pagesRaw || !pagesRaw.length) return defaultDoc();
    var pages = [];
    pagesRaw.slice(0, MAX_PAGES).forEach(function (rp, pi) {
      if (!rp || typeof rp !== 'object') return;
      var width = clamp(Math.round(num(rp.width, 1200)), MIN_W, MAX_W);
      var height = clamp(Math.round(num(rp.height, 820)), MIN_H, MAX_H);
      var page = {
        id: /^[A-Za-z0-9_-]{1,64}$/.test(String(rp.id || '')) ? String(rp.id) : uid('p'),
        name: cleanName(rp.name, '页面 ' + (pi + 1)),
        width: width, height: height,
        background: colorValue(rp.background, '#FFFFFF'),
        items: []
      };
      var used = {};
      var rawItems = Array.isArray(rp.items) ? rp.items.slice(0, MAX_ITEMS) : [];
      rawItems.forEach(function (ri) {
        if (!ri || typeof ri !== 'object' || !TYPES[ri.type]) return;
        var type = ri.type;
        var def = TYPES[type];
        var id = /^[A-Za-z0-9_-]{1,64}$/.test(String(ri.id || '')) ? String(ri.id) : uid('i');
        if (used[id]) id = uid('i');
        used[id] = true;
        var w = clamp(Math.round(num(ri.w, def.w)), type === 'divider' ? 20 : 24, width);
        var h = clamp(Math.round(num(ri.h, def.h)), type === 'divider' ? 2 : 20, height);
        var x = clamp(Math.round(num(ri.x, 0)), 0, Math.max(0, width - w));
        var y = clamp(Math.round(num(ri.y, 0)), 0, Math.max(0, height - h));
        page.items.push({
          id: id, type: type,
          name: cleanName(ri.name, def.label),
          text: cleanText(ri.text == null ? def.text : ri.text, MAX_TEXT),
          x: x, y: y, w: w, h: h,
          visible: ri.visible !== false,
          style: normalizeStyle(ri.style, def.style)
        });
      });
      pages.push(page);
    });
    if (!pages.length) return defaultDoc();
    return { version: 1, pages: pages };
  }

  function currentPage() { return S.doc.pages[S.page]; }
  function currentItem() {
    var page = currentPage();
    if (!page) return null;
    for (var i = 0; i < page.items.length; i++) {
      if (page.items[i].id === S.selected) return page.items[i];
    }
    return null;
  }
  function itemIndex(id) {
    var items = currentPage().items;
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return i;
    return -1;
  }

  /* ── 保存与历史 ─────────────────────────────────────── */
  function setSaveState(text, state) {
    var node = $('dcSaveState');
    if (!node) return;
    node.textContent = text;
    node.classList.toggle('is-dirty', state === 'dirty');
    node.classList.toggle('is-error', state === 'error');
  }
  function saveSoon() {
    if (!S.ready) return;
    S.dirty = true;
    setSaveState('未保存', 'dirty');
    clearTimeout(S.saveTimer);
    S.saveTimer = setTimeout(saveNow, 420);
  }
  function saveNow() {
    if (!S.ready) return;
    clearTimeout(S.saveTimer);
    S.saveTimer = 0;
    try {
      var data = clone(S.doc);
      data.activePage = S.page;
      data.updatedAt = new Date().toISOString();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      S.dirty = false;
      var now = new Date();
      setSaveState('已保存到本机 · ' + ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2), 'ok');
    } catch (e) {
      setSaveState('本机存储不可用，请及时导出', 'error');
    }
  }
  function snapshot() { return JSON.stringify(S.doc); }
  function resetHistory() {
    S.history = [snapshot()];
    S.hi = 0;
    updateHistoryButtons();
  }
  function pushHistory() {
    var cur = snapshot();
    if (S.history[S.hi] === cur) return;
    S.history = S.history.slice(0, S.hi + 1);
    S.history.push(cur);
    if (S.history.length > 60) S.history.shift();
    S.hi = S.history.length - 1;
    updateHistoryButtons();
  }
  function applyHistory(index) {
    var doc = normalizeDoc(JSON.parse(S.history[index]));
    if (!doc.pages.length) doc = defaultDoc();
    S.doc = doc;
    S.page = clamp(S.page, 0, doc.pages.length - 1);
    if (!currentItem()) S.selected = '';
    S.hi = index;
    renderAll();
    saveSoon();
    updateHistoryButtons();
  }
  function undo() {
    if (S.hi <= 0) return;
    applyHistory(S.hi - 1);
  }
  function redo() {
    if (S.hi >= S.history.length - 1) return;
    applyHistory(S.hi + 1);
  }
  function updateHistoryButtons() {
    if (!S.ready) return;
    $('dcUndo').disabled = S.hi <= 0;
    $('dcRedo').disabled = S.hi >= S.history.length - 1;
  }
  function afterEdit(render) {
    pushHistory();
    saveSoon();
    if (render !== false) renderAll();
  }

  /* ── 组件库 ─────────────────────────────────────────── */
  function renderPalette() {
    var host = $('dcPaletteList');
    if (!host) return;
    host.innerHTML = '';
    GROUPS.forEach(function (group) {
      var box = document.createElement('div');
      box.className = 'dc-palette-group';
      var h = document.createElement('h3');
      h.textContent = group.name;
      box.appendChild(h);
      var grid = document.createElement('div');
      grid.className = 'dc-palette-grid';
      group.types.forEach(function (type) {
        var def = TYPES[type];
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dc-comp';
        btn.draggable = true;
        btn.dataset.type = type;
        btn.title = '点击添加，或拖到画布';
        var ico = document.createElement('span');
        ico.className = 'dc-comp-ico';
        ico.textContent = def.short;
        var name = document.createElement('span');
        name.className = 'dc-comp-name';
        name.textContent = def.label;
        btn.appendChild(ico);
        btn.appendChild(name);
        btn.addEventListener('click', function () { addItem(type); });
        btn.addEventListener('dragstart', function (e) {
          if (!e.dataTransfer) return;
          e.dataTransfer.effectAllowed = 'copy';
          e.dataTransfer.setData('text/plain', type);
          btn.classList.add('is-dragging');
        });
        btn.addEventListener('dragend', function () { btn.classList.remove('is-dragging'); });
        grid.appendChild(btn);
      });
      box.appendChild(grid);
      host.appendChild(box);
    });
    $('dcPaletteCount').textContent = Object.keys(TYPES).length + ' 个';
  }

  function addItem(type, at) {
    var def = TYPES[type];
    if (!def) return;
    var page = currentPage();
    if (page.items.length >= MAX_ITEMS) { toast('这一页最多放 200 个图层'); return; }
    var w = Math.min(def.w, page.width);
    var h = Math.min(def.h, page.height);
    var x, y;
    if (at) {
      x = clamp(round4(at.x - w / 2), 0, Math.max(0, page.width - w));
      y = clamp(round4(at.y - h / 2), 0, Math.max(0, page.height - h));
    } else {
      var placed = smartPosition(type, w, h, page);
      x = placed.x; y = placed.y; w = placed.w; h = placed.h;
    }
    var count = page.items.filter(function (it) { return it.type === type; }).length + 1;
    var item = {
      id: uid('i'), type: type, name: def.label + ' ' + count,
      text: def.text, x: x, y: y, w: w, h: h, visible: true,
      style: clone(def.style)
    };
    page.items.push(item);
    S.selected = item.id;
    afterEdit();
    scrollSelectedIntoView();
  }

  function smartPosition(type, w, h, page) {
    var has = function (t) { return page.items.some(function (it) { return it.type === t; }); };
    var top = has('appbar') ? 64 : 0;
    if (type === 'appbar') return { x: 0, y: 0, w: page.width, h: Math.min(h, page.height) };
    if (type === 'sidebar') {
      return { x: 0, y: top, w: Math.min(w, page.width), h: Math.max(120, page.height - top) };
    }
    if (type === 'panel') {
      return { x: Math.max(0, page.width - w), y: top, w: Math.min(w, page.width), h: Math.max(120, page.height - top) };
    }
    if (type === 'canvasbox') {
      var left = has('sidebar') ? 220 : 0;
      var right = has('panel') ? 260 : 0;
      return {
        x: Math.min(left, Math.max(0, page.width - 80)),
        y: top,
        w: Math.max(120, page.width - left - right),
        h: Math.max(120, page.height - top)
      };
    }
    var offset = (page.items.length % 5) * 16;
    return {
      x: clamp(round4(page.width / 2 - w / 2 + offset), 0, Math.max(0, page.width - w)),
      y: clamp(round4(page.height / 2 - h / 2 + offset), 0, Math.max(0, page.height - h)),
      w: w, h: h
    };
  }
  function scrollSelectedIntoView() {
    var page = currentPage();
    if (!page) return;
    var node = $('dcArtboard').querySelector('.dc-item.selected');
    if (!node) return;
    var wrap = $('dcStageWrap');
    var nr = node.getBoundingClientRect();
    var wr = wrap.getBoundingClientRect();
    if (nr.bottom > wr.bottom - 12 || nr.top < wr.top + 12) {
      wrap.scrollTop += nr.top - wr.top - 80;
    }
  }

  /* ── 画布渲染 ───────────────────────────────────────── */
  function applyZoom() {
    if (!S.ready) return;
    var page = currentPage();
    var board = $('dcArtboard');
    var scale = $('dcCanvasScale');
    if (!page || !board || !scale) return;
    if (S.zoomMode === 'fit') {
      var wrap = $('dcStageWrap');
      var aw = wrap.clientWidth - 56;
      var ah = wrap.clientHeight - 56;
      if (aw > 80 && ah > 80) {
        S.zoom = clamp(Math.min(aw / page.width, ah / page.height, 1), 0.25, 1.25);
        S.zoom = Math.round(S.zoom * 100) / 100;
      }
    }
    scale.style.width = Math.round(page.width * S.zoom) + 'px';
    scale.style.height = Math.round(page.height * S.zoom) + 'px';
    board.style.transform = 'scale(' + S.zoom + ')';
    updateZoomSelect();
  }

  function updateZoomSelect() {
    var sel = $('dcZoom');
    if (!sel) return;
    if (S.zoomMode === 'fit') {
      sel.value = 'fit';
    } else {
      var v = String(S.zoom);
      var found = false;
      Array.prototype.forEach.call(sel.options, function (o) {
        if (o.value === v) found = true;
      });
      sel.value = found ? v : 'fit';
    }
  }

  function applyItemStyle(node, item) {
    var st = item.style;
    node.style.background = st.background;
    node.style.color = st.color;
    node.style.borderColor = st.borderColor;
    node.style.borderWidth = st.borderWidth + 'px';
    node.style.borderStyle = st.borderStyle;
    node.style.borderRadius = st.radius + 'px';
    node.style.fontSize = st.fontSize + 'px';
    node.style.fontWeight = st.fontWeight;
    node.style.textAlign = st.align;
    node.style.padding = st.padding + 'px';
    node.style.opacity = st.opacity;
    node.style.justifyContent = st.align === 'center' ? 'center' : (st.align === 'right' ? 'flex-end' : 'flex-start');
    node.style.display = 'flex';
    node.style.alignItems = TYPES[item.type] && TYPES[item.type].valign === 'top' ? 'flex-start' : 'center';
    node.style.textAlign = st.align;
  }

  function mk(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function contentNode(item) {
    var def = TYPES[item.type];
    var box, tag, lines, i;
    if (item.type === 'image') {
      box = mk('div', 'dc-image-ph');
      box.appendChild(mk('b', null, '▨'));
      box.appendChild(mk('span', null, item.text || '图片区域'));
      return box;
    }
    if (item.type === 'table') {
      box = mk('div', 'dc-table-wrap');
      var table = document.createElement('table');
      var thead = document.createElement('thead');
      var hr = document.createElement('tr');
      ['名称', '状态', '操作'].forEach(function (s) {
        hr.appendChild(mk('th', null, s));
      });
      thead.appendChild(hr);
      var tbody = document.createElement('tbody');
      [['组件 A', '已发布', '···'], ['组件 B', '草稿', '···'], ['组件 C', '审核中', '···']].forEach(function (row) {
        var tr = document.createElement('tr');
        row.forEach(function (s) { tr.appendChild(mk('td', null, s)); });
        tbody.appendChild(tr);
      });
      table.appendChild(thead);
      table.appendChild(tbody);
      box.appendChild(table);
      return box;
    }
    if (item.type === 'divider') return null;
    if (item.type === 'appbar') {
      box = mk('div', 'dc-fill');
      box.style.flexDirection = 'row';
      box.style.alignItems = 'center';
      box.appendChild(mk('span', 'dc-fill-tag', item.text || '应用顶栏'));
      var dots = mk('span', 'dc-appbar-dots');
      for (i = 0; i < 3; i++) dots.appendChild(mk('i'));
      box.appendChild(dots);
      return box;
    }
    if (item.type === 'sidebar' || item.type === 'panel') {
      box = mk('div', 'dc-fill');
      box.appendChild(mk('span', 'dc-fill-tag', item.text || def.label));
      lines = mk('div', 'dc-fill-lines');
      ['w1', 'w2', 'w3'].forEach(function (w) { lines.appendChild(mk('span', 'dc-fill-line ' + w)); });
      lines.appendChild(mk('span', 'dc-fill-line w1'));
      box.appendChild(lines);
      var boxes = mk('div', 'dc-fill-boxes');
      for (i = 0; i < 3; i++) boxes.appendChild(mk('span', 'dc-fill-box'));
      box.appendChild(boxes);
      return box;
    }
    if (item.type === 'canvasbox') {
      var parts = String(item.text || '').split('\n');
      box = mk('div', 'dc-canvas-inner');
      box.appendChild(mk('b', null, parts[0] || '画布区域'));
      box.appendChild(mk('span', null, parts.slice(1).join(' ') || '把组件拖到这里'));
      return box;
    }
    if (item.type === 'input' || item.type === 'textarea' || item.type === 'select') {
      box = mk('div', 'dc-control');
      box.appendChild(mk('span', null, item.text || def.text));
      if (item.type === 'select') box.appendChild(mk('i', null, '▾'));
      return box;
    }
    return mk('span', 'dc-text', item.text || '');
  }

  function createItemNode(item, preview) {
    var def = TYPES[item.type];
    var node = document.createElement('div');
    node.className = 'dc-item';
    node.dataset.id = item.id;
    node.dataset.label = def.label;
    node.style.left = item.x + 'px';
    node.style.top = item.y + 'px';
    node.style.width = item.w + 'px';
    node.style.height = item.h + 'px';
    if (item.visible === false) node.classList.add('is-hidden');
    if (!preview && S.selected === item.id) node.classList.add('selected');
    applyItemStyle(node, item);
    var content = contentNode(item);
    if (content) node.appendChild(content);
    if (!preview && S.selected === item.id) {
      HANDLES.forEach(function (dir) {
        var handle = document.createElement('span');
        handle.className = 'dc-handle dc-h-' + dir;
        handle.dataset.handle = dir;
        node.appendChild(handle);
      });
    }
    return node;
  }

  function renderArtboard() {
    var page = currentPage();
    var board = $('dcArtboard');
    if (!page || !board) return;
    board.innerHTML = '';
    board.style.width = page.width + 'px';
    board.style.height = page.height + 'px';
    board.style.background = page.background;
    board.appendChild(mk('div', 'dc-grid'));

    if (!page.items.length) {
      var empty = mk('div', 'dc-empty');
      empty.appendChild(mk('span', 'dc-empty-ico', '＋'));
      empty.appendChild(mk('b', null, '把想法拖成画布'));
      empty.appendChild(mk('span', null, '从左侧点选或拖入组件，或打开右下角 AI 设计描述你想画的页面。'));
      var sample = mk('button', null, '载入设计工具示例');
      sample.type = 'button';
      sample.dataset.action = 'sample-page';
      empty.appendChild(sample);
      board.appendChild(empty);
    }

    var layer = mk('div', 'dc-items-layer');
    page.items.forEach(function (item) {
      layer.appendChild(createItemNode(item, false));
    });
    board.appendChild(layer);
    applyZoom();
  }

  function renderPageTabs() {
    var host = $('dcPages');
    if (!host) return;
    host.innerHTML = '';
    S.doc.pages.forEach(function (page, index) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dc-page' + (index === S.page ? ' is-on' : '');
      btn.textContent = page.name || ('页面 ' + (index + 1));
      btn.title = page.name + ' · ' + page.width + ' × ' + page.height;
      btn.addEventListener('click', function () {
        if (S.page === index) return;
        S.page = index;
        S.selected = '';
        renderAll();
        saveSoon();
      });
      host.appendChild(btn);
    });
    var add = document.createElement('button');
    add.type = 'button';
    add.className = 'dc-page-add';
    add.title = '新建页面';
    add.setAttribute('aria-label', '新建页面');
    add.textContent = '+';
    add.addEventListener('click', addPage);
    host.appendChild(add);
  }

  function renderLayers() {
    var host = $('dcLayers');
    if (!host) return;
    var page = currentPage();
    host.innerHTML = '';
    $('dcLayerCount').textContent = page.items.length ? page.items.length + ' 个' : '';
    if (!page.items.length) {
      host.appendChild(mk('div', 'dc-layers-empty', '还没有图层。从左侧添加组件后，这里会按层级列出。'));
      return;
    }
    page.items.slice().reverse().forEach(function (item) {
      var index = itemIndex(item.id);
      var def = TYPES[item.type];
      var row = document.createElement('div');
      row.className = 'dc-layer';
      if (item.id === S.selected) row.classList.add('is-on');
      if (item.visible === false) row.classList.add('is-hidden');
      row.dataset.id = item.id;

      var eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'dc-layer-btn';
      eye.dataset.action = 'toggle-visible';
      eye.title = item.visible === false ? '显示' : '隐藏';
      eye.textContent = item.visible === false ? '○' : '◉';
      row.appendChild(eye);

      var ico = mk('span', 'dc-layer-ico', def.short);
      row.appendChild(ico);

      var name = document.createElement('button');
      name.type = 'button';
      name.className = 'dc-layer-name';
      name.textContent = item.name || def.label;
      name.title = item.name || def.label;
      row.appendChild(name);

      var up = document.createElement('button');
      up.type = 'button';
      up.className = 'dc-layer-btn';
      up.dataset.action = 'layer-up';
      up.title = '上移一层';
      up.textContent = '↑';
      up.disabled = index === page.items.length - 1;
      row.appendChild(up);

      var down = document.createElement('button');
      down.type = 'button';
      down.className = 'dc-layer-btn';
      down.dataset.action = 'layer-down';
      down.title = '下移一层';
      down.textContent = '↓';
      down.disabled = index === 0;
      row.appendChild(down);

      row.addEventListener('click', function (e) {
        var action = e.target.closest('[data-action]');
        if (action) {
          var act = action.dataset.action;
          if (act === 'toggle-visible') toggleVisible(item.id);
          else if (act === 'layer-up') moveLayer(item.id, 'up');
          else if (act === 'layer-down') moveLayer(item.id, 'down');
          return;
        }
        selectItem(item.id);
      });
      host.appendChild(row);
    });
  }

  /* ── 属性面板 ───────────────────────────────────────── */
  function colorField(label, key, value, canClear) {
    var raw = value || 'transparent';
    var hex = hexValue(raw, '#FFFFFF');
    return '<div class="dc-field"><span>' + esc(label) + '</span>' +
      '<div class="dc-color-field">' +
      '<input type="color" data-style-color="' + esc(key) + '" value="' + hex + '" aria-label="' + esc(label) + '">' +
      '<span class="dc-color-chip">' + esc(raw) + '</span>' +
      (canClear ? '<button type="button" class="dc-mini-btn" data-action="clear-fill">透明</button>' : '') +
      '</div></div>';
  }
  function option(value, label, selected) {
    return '<option value="' + esc(value) + '"' + (String(value) === String(selected) ? ' selected' : '') + '>' + esc(label) + '</option>';
  }
  function numberField(label, attr, value, min, max, step) {
    return '<label class="dc-field"><span>' + esc(label) + '</span>' +
      '<input type="number" ' + attr + ' value="' + Math.round(value) + '" min="' + min + '" max="' + max + '" step="' + (step || 1) + '"></label>';
  }

  function renderInspector() {
    var host = $('dcInspector');
    if (!host) return;
    host.innerHTML = '';
    var item = currentItem();
    if (!item) { host.innerHTML = pageInspectorHTML(); return; }
    var def = TYPES[item.type];
    var hasText = item.type !== 'divider' && item.type !== 'table';
    var html = '';
    html += '<div class="dc-insp-head"><span class="dc-type-tag">' + esc(def.label) + '</span>' +
      '<span class="dc-insp-id">' + esc(def.group) + ' · ' + (item.visible ? '显示中' : '已隐藏') + '</span></div>';
    html += '<label class="dc-field"><span>图层名称</span><input type="text" data-item="name" maxlength="40" value="' + esc(item.name) + '"></label>';
    if (hasText) {
      html += '<label class="dc-field"><span>文案</span><textarea data-item="text" maxlength="500" rows="3">' + esc(item.text) + '</textarea></label>';
    }
    html += '<div class="dc-insp-section"><div class="dc-insp-section-title">位置与尺寸</div><div class="dc-insp-grid">' +
      numberField('X', 'data-geo="x"', item.x, 0, currentPage().width, 1) +
      numberField('Y', 'data-geo="y"', item.y, 0, currentPage().height, 1) +
      numberField('宽', 'data-geo="w"', item.w, item.type === 'divider' ? 20 : 24, currentPage().width, 1) +
      numberField('高', 'data-geo="h"', item.h, item.type === 'divider' ? 2 : 20, currentPage().height, 1) +
      '</div></div>';
    html += '<div class="dc-insp-section"><div class="dc-insp-section-title">外观</div>';
    html += colorField('背景', 'background', item.style.background, true);
    html += colorField('文字颜色', 'color', item.style.color, false);
    html += colorField('描边颜色', 'borderColor', item.style.borderColor, false);
    html += '<div class="dc-insp-grid">' +
      numberField('圆角', 'data-style="radius"', item.style.radius, 0, 200, 1) +
      numberField('描边', 'data-style="borderWidth"', item.style.borderWidth, 0, 20, 1) +
      numberField('字号', 'data-style="fontSize"', item.style.fontSize, 8, 96, 1) +
      numberField('内边距', 'data-style="padding"', item.style.padding, 0, 60, 1) +
      '</div>';
    html += '<div class="dc-insp-grid">' +
      '<label class="dc-field"><span>字重</span><select data-style="fontWeight">' +
      option(300, '细体 300', item.style.fontWeight) + option(400, '常规 400', item.style.fontWeight) +
      option(500, '中等 500', item.style.fontWeight) + option(600, '半粗 600', item.style.fontWeight) +
      option(700, '加粗 700', item.style.fontWeight) + option(800, '特粗 800', item.style.fontWeight) +
      '</select></label>' +
      '<label class="dc-field"><span>对齐</span><select data-style="align">' +
      option('left', '左对齐', item.style.align) + option('center', '居中', item.style.align) +
      option('right', '右对齐', item.style.align) + '</select></label></div>';
    html += '</div>';
    html += '<div class="dc-insp-actions">' +
      '<button type="button" data-action="duplicate-item">复制</button>' +
      '<button type="button" data-action="toggle-visible">' + (item.visible ? '隐藏' : '显示') + '</button>' +
      '<button type="button" data-action="delete-item" class="danger">删除</button></div>';
    html += '<div class="dc-insp-note">拖动元素移动，拖四角缩放。方向键微调，Shift 加速；Ctrl+D 复制。</div>';
    host.innerHTML = html;
  }

  function pageInspectorHTML() {
    var page = currentPage();
    var canDelete = S.doc.pages.length > 1;
    var html = '';
    html += '<div class="dc-insp-kicker">页面设置</div>';
    html += '<label class="dc-field"><span>页面名称</span><input type="text" data-page="name" maxlength="30" value="' + esc(page.name) + '"></label>';
    html += '<div class="dc-insp-grid" style="margin-top:9px">' +
      numberField('宽度', 'data-page="width"', page.width, MIN_W, MAX_W, 1) +
      numberField('高度', 'data-page="height"', page.height, MIN_H, MAX_H, 1) +
      '</div>';
    html += '<div class="dc-field"><span>画板背景</span><div class="dc-color-field">' +
      '<input type="color" data-page="background" value="' + hexValue(page.background, '#FFFFFF') + '" aria-label="画板背景">' +
      '<span class="dc-color-chip">' + esc(page.background) + '</span></div></div>';
    html += '<div class="dc-insp-actions">' +
      '<button type="button" data-action="duplicate-page">复制页面</button>' +
      '<button type="button" data-action="sample-page">载入示例</button>' +
      '<button type="button" data-action="clear-page" class="danger"' + (page.items.length ? '' : ' disabled') + '>清空页面</button>' +
      '<button type="button" data-action="delete-page" class="danger"' + (canDelete ? '' : ' disabled') + '>删除页面</button>' +
      '</div>';
    html += '<div class="dc-insp-note">未选中图层。点击画布里的元素可以调整文案、位置和样式；点击空白处回到页面设置。</div>';
    return html;
  }

  function updatePageField(target) {
    var page = currentPage();
    var key = target.dataset.page;
    if (key === 'name') {
      page.name = String(target.value || '').slice(0, 30);
      renderPageTabs();
      updateToolbarMeta();
      saveSoon();
      return;
    }
    if (key === 'width' || key === 'height') {
      if (String(target.value).trim() === '') return;
      var v = Number(target.value);
      if (!isFinite(v)) return;
      page[key] = clamp(Math.round(v), key === 'width' ? MIN_W : MIN_H, key === 'width' ? MAX_W : MAX_H);
      renderArtboard();
      updateToolbarMeta();
      saveSoon();
      return;
    }
    if (key === 'background') {
      page.background = target.value;
      $('dcArtboard').style.background = page.background;
      var chip = target.parentNode.querySelector('.dc-color-chip');
      if (chip) chip.textContent = page.background;
      saveSoon();
    }
  }
  function updateItemField(target) {
    var item = currentItem();
    if (!item) return;
    var key = target.dataset.item;
    if (key === 'name') {
      item.name = String(target.value || '').slice(0, MAX_NAME);
      renderLayers();
    } else if (key === 'text') {
      item.text = cleanText(target.value, MAX_TEXT);
      renderArtboard();
    }
    saveSoon();
  }
  function updateGeometry(target) {
    var item = currentItem();
    if (!item) return;
    var key = target.dataset.geo;
    if (String(target.value).trim() === '') return;
    var v = Number(target.value);
    if (!isFinite(v)) return;
    var page = currentPage();
    if (key === 'x') item.x = clamp(Math.round(v), 0, Math.max(0, page.width - item.w));
    else if (key === 'y') item.y = clamp(Math.round(v), 0, Math.max(0, page.height - item.h));
    else if (key === 'w') {
      item.w = clamp(Math.round(v), item.type === 'divider' ? 20 : 24, page.width - item.x);
    } else if (key === 'h') {
      item.h = clamp(Math.round(v), item.type === 'divider' ? 2 : 20, page.height - item.y);
    }
    renderArtboard();
    saveSoon();
  }
  function updateStyle(target) {
    var item = currentItem();
    if (!item) return;
    var key, value;
    if (target.hasAttribute('data-style-color')) {
      key = target.dataset.styleColor;
      value = target.value;
      var chip = target.parentNode.querySelector('.dc-color-chip');
      if (chip) chip.textContent = value;
    } else {
      key = target.dataset.style;
      value = target.value;
    }
    if (!key) return;
    if (key === 'align') {
      if (['left', 'center', 'right'].indexOf(value) < 0) return;
      item.style.align = value;
    } else if (key === 'fontWeight') {
      item.style.fontWeight = clamp(Math.round(Number(value) / 50) * 50, 300, 800);
    } else if (['radius', 'borderWidth', 'fontSize', 'padding'].indexOf(key) >= 0) {
      var limits = { radius: [0, 200], borderWidth: [0, 20], fontSize: [8, 96], padding: [0, 60] };
      if (String(value).trim() === '') return;
      var n = Number(value);
      if (!isFinite(n)) return;
      item.style[key] = clamp(Math.round(n), limits[key][0], limits[key][1]);
    } else {
      item.style[key] = colorValue(value, item.style[key]);
    }
    renderArtboard();
    saveSoon();
  }

  /* ── 选择与操作 ─────────────────────────────────────── */
  function selectItem(id) {
    var page = currentPage();
    if (id && !page.items.some(function (it) { return it.id === id; })) id = '';
    if (S.selected === id) return;
    S.selected = id || '';
    renderArtboard();
    renderInspector();
    renderLayers();
  }
  function toggleVisible(id) {
    var item = pageItem(id);
    if (!item) return;
    item.visible = item.visible === false;
    afterEdit();
  }
  function moveLayer(id, dir) {
    var items = currentPage().items;
    var index = itemIndex(id);
    if (index < 0) return;
    var next = dir === 'up' ? index + 1 : index - 1;
    if (next < 0 || next >= items.length) return;
    var tmp = items[index];
    items[index] = items[next];
    items[next] = tmp;
    afterEdit();
  }
  function duplicateItem() {
    var item = currentItem();
    if (!item) return;
    var page = currentPage();
    if (page.items.length >= MAX_ITEMS) { toast('这一页最多放 200 个图层'); return; }
    var copy = clone(item);
    copy.id = uid('i');
    copy.name = cleanName((item.name || TYPES[item.type].label) + ' 副本', TYPES[item.type].label + ' 副本');
    copy.x = clamp(item.x + 20, 0, Math.max(0, page.width - item.w));
    copy.y = clamp(item.y + 20, 0, Math.max(0, page.height - item.h));
    page.items.push(copy);
    S.selected = copy.id;
    afterEdit();
  }
  function deleteItem() {
    var item = currentItem();
    if (!item) return;
    currentPage().items = currentPage().items.filter(function (it) { return it.id !== item.id; });
    S.selected = '';
    afterEdit();
  }
  function pageItem(id) {
    var items = currentPage().items;
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i];
    return null;
  }

  function addPage() {
    if (S.doc.pages.length >= MAX_PAGES) { toast('最多 20 个页面'); return; }
    var base = currentPage();
    var used = {};
    S.doc.pages.forEach(function (p) { used[p.name] = true; });
    var n = S.doc.pages.length + 1;
    while (used['页面 ' + n]) n++;
    var page = {
      id: uid('p'), name: '页面 ' + n, width: base.width, height: base.height,
      background: base.background, items: []
    };
    S.doc.pages.push(page);
    S.page = S.doc.pages.length - 1;
    S.selected = '';
    afterEdit();
    toast('已新建页面');
  }
  function duplicatePage() {
    if (S.doc.pages.length >= MAX_PAGES) { toast('最多 20 个页面'); return; }
    var copy = clone(currentPage());
    copy.id = uid('p');
    copy.name = cleanName((currentPage().name || '页面') + ' 副本', '页面副本');
    copy.items = copy.items.map(function (item) {
      item.id = uid('i');
      return item;
    });
    S.doc.pages.splice(S.page + 1, 0, copy);
    S.page += 1;
    S.selected = '';
    afterEdit();
    toast('已复制页面');
  }
  function clearPage() {
    var page = currentPage();
    if (!page.items.length) return;
    if (!window.confirm('清空「' + page.name + '」里的所有图层？')) return;
    page.items = [];
    S.selected = '';
    afterEdit();
    toast('当前页已清空');
  }
  function deletePage() {
    if (S.doc.pages.length <= 1) return;
    if (!window.confirm('删除「' + currentPage().name + '」？')) return;
    S.doc.pages.splice(S.page, 1);
    S.page = clamp(S.page, 0, S.doc.pages.length - 1);
    S.selected = '';
    afterEdit();
    toast('页面已删除');
  }
  function loadSample() {
    var page = currentPage();
    if (page.items.length && !window.confirm('当前页面已有内容，载入示例会替换当前页。继续？')) return;
    var w = page.width, h = page.height;
    var items = [];
    function make(type, x, y, iw, ih, text, name) {
      var def = TYPES[type];
      var item = {
        id: uid('i'), type: type, name: name || def.label,
        text: cleanText(text == null ? def.text : text, MAX_TEXT),
        x: clamp(Math.round(x), 0, Math.max(0, w - 24)),
        y: clamp(Math.round(y), 0, Math.max(0, h - 24)),
        w: clamp(Math.round(iw), 24, w),
        h: clamp(Math.round(ih), type === 'divider' ? 2 : 20, h),
        visible: true, style: clone(def.style)
      };
      item.x = Math.min(item.x, Math.max(0, w - item.w));
      item.y = Math.min(item.y, Math.max(0, h - item.h));
      items.push(item);
      return item;
    }
    if (w >= 700) {
      var top = 64, side = 210, panel = 250;
      var canvasW = Math.max(280, w - side - panel);
      make('appbar', 0, 0, w, 64, '我的产品', '应用顶栏');
      make('sidebar', 0, top, side, h - top, '组件库', '组件库');
      make('panel', w - panel, top, panel, h - top, '属性面板', '属性面板');
      make('canvasbox', side, top, canvasW, h - top, '画布区域\n把组件拖到这里', '画布区');
      var cx = side + 40;
      var cw = Math.max(220, Math.min(380, canvasW - 80));
      make('heading', cx, top + 44, Math.min(360, cw), 56, '页面标题', '标题');
      make('text', cx, top + 110, cw, 54, '拖一拖，把想法排成可以看的界面。', '说明');
      make('button', cx, top + 182, 122, 42, '生成原型', '主按钮');
      make('card', cx, top + 248, Math.min(300, cw), 138, '卡片标题\n这里是卡片说明，可以换成你的内容。', '卡片');
      make('badge', cx + (Math.min(300, cw) + 16), top + 182, 82, 26, 'MVP', '状态标签');
    } else {
      var pad = 20;
      make('appbar', 0, 0, w, 56, '我的产品', '应用顶栏');
      make('heading', pad, 82, w - pad * 2, 50, '页面标题', '标题');
      make('text', pad, 140, w - pad * 2, 64, '拖一拖，把想法排成可以看的界面。', '说明');
      make('button', pad, 222, 116, 42, '生成原型', '主按钮');
      make('card', pad, 286, w - pad * 2, 136, '卡片标题\n这里是卡片说明，可以换成你的内容。', '卡片');
    }
    page.items = items;
    S.selected = '';
    afterEdit();
    toast('示例已载入，可以直接拖动调整');
  }

  /* ── 拖拽 / 缩放 ───────────────────────────────────── */
  function startGesture(e, node, direction) {
    if (!node) return;
    var item = pageItem(node.dataset.id);
    if (!item) return;
    S.gesture = {
      mode: direction ? 'resize' : 'move', dir: direction || '',
      id: item.id, sx: e.clientX, sy: e.clientY,
      x0: item.x, y0: item.y, w0: item.w, h0: item.h, moved: false
    };
    if (S.gesture.mode === 'move') node.classList.add('is-dragging');
    var cursors = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
      nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };
    document.body.style.cursor = direction ? (cursors[direction] || 'default') : 'grabbing';
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endGesture);
    window.addEventListener('pointercancel', endGesture);
  }

  function onPointerMove(e) {
    var g = S.gesture;
    if (!g) return;
    var item = pageItem(g.id);
    if (!item) { endGesture(); return; }
    var dx = (e.clientX - g.sx) / S.zoom;
    var dy = (e.clientY - g.sy) / S.zoom;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) g.moved = true;
    var page = currentPage();
    var minW = item.type === 'divider' ? 20 : 24;
    var minH = item.type === 'divider' ? 2 : 20;
    if (g.mode === 'move') {
      item.x = clamp(round4(g.x0 + dx), 0, Math.max(0, page.width - item.w));
      item.y = clamp(round4(g.y0 + dy), 0, Math.max(0, page.height - item.h));
    } else {
      var x = g.x0, y = g.y0, w = g.w0, h = g.h0, d = g.dir;
      if (d.indexOf('e') >= 0) w = round4(g.w0 + dx);
      if (d.indexOf('s') >= 0) h = round4(g.h0 + dy);
      if (d.indexOf('w') >= 0) { x = round4(g.x0 + dx); w = round4(g.w0 - dx); }
      if (d.indexOf('n') >= 0) { y = round4(g.y0 + dy); h = round4(g.h0 - dy); }
      if (w < minW) { if (d.indexOf('w') >= 0) x -= (minW - w); w = minW; }
      if (h < minH) { if (d.indexOf('n') >= 0) y -= (minH - h); h = minH; }
      if (x < 0) { w += x; x = 0; }
      if (y < 0) { h += y; y = 0; }
      if (x + w > page.width) w = page.width - x;
      if (y + h > page.height) h = page.height - y;
      item.x = clamp(x, 0, page.width - minW);
      item.y = clamp(y, 0, page.height - minH);
      item.w = clamp(w, minW, page.width - item.x);
      item.h = clamp(h, minH, page.height - item.y);
    }
    var node = $('dcArtboard').querySelector('.dc-item[data-id="' + g.id + '"]');
    if (node) {
      node.style.left = item.x + 'px';
      node.style.top = item.y + 'px';
      node.style.width = item.w + 'px';
      node.style.height = item.h + 'px';
    }
    syncInspectorGeometry(item);
    e.preventDefault();
  }

  function syncInspectorGeometry(item) {
    if (S.selected !== item.id) return;
    var host = $('dcInspector');
    if (!host) return;
    ['x', 'y', 'w', 'h'].forEach(function (key) {
      var input = host.querySelector('[data-geo="' + key + '"]');
      if (input && document.activeElement !== input) input.value = Math.round(item[key]);
    });
  }

  function endGesture() {
    var g = S.gesture;
    if (!g) return;
    S.gesture = null;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endGesture);
    window.removeEventListener('pointercancel', endGesture);
    document.body.style.cursor = '';
    var node = $('dcArtboard').querySelector('.dc-item[data-id="' + g.id + '"]');
    if (node) node.classList.remove('is-dragging');
    if (g.moved) {
      pushHistory();
      saveSoon();
      renderLayers();
    }
  }

  /* ── 工具栏 / 预览 / 导入导出 ───────────────────────── */
  function updateToolbarMeta() {
    if (!S.ready) return;
    var page = currentPage();
    var sel = $('dcDevice');
    var key = '';
    Object.keys(DEVICES).forEach(function (k) {
      if (DEVICES[k].w === page.width && DEVICES[k].h === page.height) key = k;
    });
    if (!sel.querySelector('option[value="custom"]')) {
      var op = document.createElement('option');
      op.value = 'custom';
      op.disabled = true;
      op.textContent = '自定义';
      sel.appendChild(op);
    }
    sel.value = key || 'custom';
    $('dcDocMeta').textContent = page.width + ' × ' + page.height + ' · ' +
      page.items.length + ' 个图层 · 第 ' + (S.page + 1) + '/' + S.doc.pages.length + ' 页';
    updateHistoryButtons();
  }

  function setPageSize(width, height) {
    var page = currentPage();
    page.width = clamp(Math.round(width), MIN_W, MAX_W);
    page.height = clamp(Math.round(height), MIN_H, MAX_H);
    pushHistory();
    saveSoon();
    renderAll();
  }

  function openPreview() {
    var page = currentPage();
    var modal = $('dcPreviewModal');
    var stage = $('dcPreviewStage');
    if (!modal || !stage) return;
    S.lastFocus = document.activeElement;
    stage.innerHTML = '';
    modal.hidden = false;
    S.previewOpen = true;

    var board = mk('div', 'dc-artboard');
    board.style.width = page.width + 'px';
    board.style.height = page.height + 'px';
    board.style.background = page.background;
    page.items.forEach(function (item) { board.appendChild(createItemNode(item, true)); });

    var availW = stage.clientWidth - 56;
    var availH = stage.clientHeight - 56;
    var scale = clamp(Math.min(availW / page.width, availH / page.height, 1), 0.2, 1);
    var outer = mk('div', 'dc-preview-canvas');
    outer.style.width = Math.round(page.width * scale) + 'px';
    outer.style.height = Math.round(page.height * scale) + 'px';
    board.style.transform = 'scale(' + scale + ')';
    outer.appendChild(board);
    stage.appendChild(outer);
    $('dcPreviewTitle').textContent = page.name || '预览';
    $('dcPreviewMeta').textContent = page.width + ' × ' + page.height + ' · ' + page.items.length + ' 个图层';
    $('dcPreviewClose').focus();
  }
  function closePreview() {
    if (!S.previewOpen) return;
    S.previewOpen = false;
    $('dcPreviewModal').hidden = true;
    $('dcPreviewStage').innerHTML = '';
    if (S.lastFocus && S.lastFocus.focus) {
      try { S.lastFocus.focus(); } catch (e) {}
    }
  }

  function exportJson() {
    var data = clone(S.doc);
    data.activePage = S.page;
    data.exportedAt = new Date().toISOString();
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var d = new Date();
    var stamp = d.getFullYear() + ('0' + (d.getMonth() + 1)).slice(-2) + ('0' + d.getDate()).slice(-2) + '-' + ('0' + d.getHours()).slice(-2) + ('0' + d.getMinutes()).slice(-2);
    var safeName = (currentPage().name || '页面设计').replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
    a.href = url;
    a.download = safeName + '-' + stamp + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('已导出 JSON，可随时再导入');
  }

  function importFile(file) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast('文件太大，请选择 2MB 以内的 JSON'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(String(reader.result || ''));
        if (!data || !Array.isArray(data.pages) || !data.pages.length) throw new Error('bad file');
        if (!window.confirm('导入会替换当前所有页面，继续？')) return;
        var doc = normalizeDoc(data);
        S.doc = doc;
        S.page = clamp(Math.round(num(data.activePage, 0)), 0, doc.pages.length - 1);
        S.selected = '';
        renderAll();
        resetHistory();
        saveNow();
        toast('已导入设计文件');
      } catch (e) {
        toast('导入失败：不是有效的设计 JSON');
      }
    };
    reader.onerror = function () { toast('读取文件失败'); };
    reader.readAsText(file, 'utf-8');
  }

  /* ── AI 设计对话 ─────────────────────────────────────── */
  function aiMsg(role, text, opts) {
    var host = $('dcAiMsgs');
    if (!host) return null;
    var cls = 'dc-ai-msg ' + (role === 'user' ? 'user' : (opts && opts.error ? 'ai err' : 'ai'));
    var row = mk('div', cls);
    var bub = mk('div', 'dc-ai-bub' + (opts && opts.pending ? ' is-pending' : ''), text);
    if (opts && opts.meta) bub.appendChild(mk('span', 'dc-ai-meta', opts.meta));
    row.appendChild(bub);
    host.appendChild(row);
    host.scrollTop = host.scrollHeight;
    return row;
  }

  function aiSeed() {
    var host = $('dcAiMsgs');
    if (!host || host.childNodes.length) return;
    aiMsg('ai', '告诉我你想画什么页面，或者想改哪里。我会直接生成图层画到当前画板上，画完还可以用左侧组件和右侧属性继续微调。');
    var page = currentPage();
    var narrow = page && page.width < 600;
    var tips = narrow
      ? ['画一个手机端登录页', '画一个手机端个人主页', '画一个活动详情页']
      : ['画一个登录页面', '画一个数据看板', '画一个活动落地页'];
    var box = mk('div', 'dc-ai-tips');
    tips.forEach(function (text) {
      var btn = mk('button', 'dc-ai-tip', text);
      btn.type = 'button';
      btn.addEventListener('click', function () {
        var input = $('dcAiInput');
        if (!input) return;
        input.value = text;
        try { input.focus(); } catch (e) {}
      });
      box.appendChild(btn);
    });
    host.appendChild(box);
  }

  function aiSetOpen(open) {
    S.aiOpen = !!open;
    var root = $('dcAi');
    var panel = $('dcAiPanel');
    var fab = $('dcAiToggle');
    if (!root || !panel || !fab) return;
    if (S.aiOpen) aiSeed();
    panel.hidden = !S.aiOpen;
    root.classList.toggle('is-open', S.aiOpen);
    fab.setAttribute('aria-expanded', String(S.aiOpen));
    if (S.aiOpen) {
      var input = $('dcAiInput');
      setTimeout(function () {
        try { if (input) input.focus(); } catch (e) {}
      }, 30);
    }
  }

  function aiSetMode(mode) {
    S.aiMode = mode === 'append' ? 'append' : 'replace';
    var root = $('dcAi');
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll('.dc-ai-mode-btn'), function (btn) {
      var on = btn.dataset.aiMode === S.aiMode;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    var tip = $('dcAiModeTip');
    if (tip) {
      tip.textContent = S.aiMode === 'append'
        ? '只新增图层，不覆盖已有内容'
        : 'AI 会重新排布整页并替换当前页';
    }
  }

  function aiSetBusy(busy) {
    S.aiBusy = !!busy;
    var send = $('dcAiSend');
    var stop = $('dcAiStop');
    if (send) {
      send.disabled = S.aiBusy;
      send.textContent = S.aiBusy ? '生成中…' : '生成';
    }
    if (stop) stop.hidden = !S.aiBusy;
  }

  function aiPagePayload() {
    var page = currentPage();
    if (!page) return null;
    var items = page.items.slice(0, 80).map(function (it) {
      return {
        type: it.type, name: it.name, text: cleanText(it.text, 80),
        x: it.x, y: it.y, w: it.w, h: it.h
      };
    });
    return {
      page: {
        width: page.width, height: page.height,
        name: page.name, background: page.background
      },
      items: items
    };
  }

  function aiApplyItems(rawItems, mode) {
    if (!S.ready || !S.doc) return 0;
    var page = currentPage();
    if (!page) return 0;
    var incoming = Array.isArray(rawItems) ? rawItems : [];
    if (!incoming.length) return 0;
    var prevCount = page.items.length;
    var source = mode === 'append' ? page.items.concat(incoming) : incoming;
    var cleaned = normalizeDoc({
      version: 1,
      pages: [{
        id: page.id, name: page.name, width: page.width, height: page.height,
        background: page.background, items: source
      }]
    }).pages[0].items;
    var count = 0;
    if (mode === 'append') {
      var added = cleaned.slice(prevCount);
      if (!added.length) return 0;
      page.items = page.items.concat(added);
      count = added.length;
    } else {
      if (!cleaned.length) return 0;
      page.items = cleaned;
      count = cleaned.length;
    }
    S.selected = '';
    afterEdit();
    var wrap = $('dcStageWrap');
    if (wrap) { wrap.scrollTop = 0; wrap.scrollLeft = 0; }
    return count;
  }

  function aiSubmit() {
    if (S.aiBusy) return;
    var input = $('dcAiInput');
    if (!input) return;
    var request = String(input.value || '').replace(/\r\n?/g, '\n').trim();
    if (!request) {
      try { input.focus(); } catch (e) {}
      return;
    }
    if (request.length > 1000) request = request.slice(0, 1000);
    if (!S.ready) initWorkspace();
    var payload = aiPagePayload();
    if (!payload) { toast('画布还没准备好，请稍后再试'); return; }
    if (typeof fetch !== 'function') {
      aiMsg('ai', '当前浏览器不支持请求模型，请更换浏览器后再试。', { error: true });
      return;
    }
    var mode = S.aiMode === 'append' ? 'append' : 'replace';
    var targetPageId = currentPage() ? currentPage().id : '';
    input.value = '';
    aiMsg('user', request);
    S.aiHistory.push({ role: 'user', content: request });
    var pending = aiMsg('ai', '正在设计页面并生成图层…', { pending: true });
    aiSetBusy(true);
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    S.aiController = controller;
    var history = S.aiHistory.slice(-9, -1);
    function settle(restore) {
      if (pending && pending.parentNode) pending.parentNode.removeChild(pending);
      S.aiController = null;
      aiSetBusy(false);
      if (restore && !input.value.trim()) input.value = request;
    }
    fetch('/design-assistant/api/canvas-design', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        request: request, mode: mode,
        page: payload.page, items: payload.items,
        history: history
      }),
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok || !data || !data.ok) {
          throw new Error((data && data.message) || ('AI 设计请求失败（' + res.status + '）'));
        }
        return data;
      });
    }).then(function (data) {
      settle(false);
      var reply = String(data.reply || '').trim() || '已经处理好了。';
      var items = Array.isArray(data.items) ? data.items : [];
      var resultMode = data.mode === 'append' ? 'append' : 'replace';
      var samePage = !!(currentPage() && currentPage().id === targetPageId);
      var count = (items.length && samePage) ? aiApplyItems(items, resultMode) : 0;
      var meta = '';
      if (items.length && !samePage) {
        meta = '你已切换页面，这次结果没有画到画板；切回原页面再发一次即可。';
      } else if (count > 0) {
        meta = resultMode === 'append'
          ? ('已追加 ' + count + ' 个图层到当前页 · 可用撤销或 Ctrl+Z 回退')
          : ('已绘制 ' + count + ' 个图层到当前页 · 可用撤销或 Ctrl+Z 回退');
      } else if (items.length) {
        meta = '当前页图层已满或内容没有变化，未改动画板';
      }
      aiMsg('ai', reply, { meta: meta });
      S.aiHistory.push({ role: 'assistant', content: reply });
      if (S.aiHistory.length > 12) S.aiHistory = S.aiHistory.slice(-12);
      if (count > 0) {
        toast(resultMode === 'append'
          ? 'AI 已追加到当前页，Ctrl+Z 可撤销'
          : 'AI 已完成绘制，Ctrl+Z 可撤销');
      }
    }).catch(function (err) {
      settle(true);
      if (err && err.name === 'AbortError') {
        aiMsg('ai', '已停止生成。');
        return;
      }
      aiMsg('ai', (err && err.message) ? err.message : '生成失败，请稍后重试。', { error: true });
    });
  }

  /* ── 键盘 ───────────────────────────────────────────── */
  function onKeydown(e) {
    if (S.previewOpen) {
      if (e.key === 'Escape') { e.preventDefault(); closePreview(); }
      return;
    }
    if (!S.ready || $('daPanelDesign').hidden) return;
    var target = e.target;
    var typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' || target.isContentEditable);
    if (typing) return;
    var meta = e.ctrlKey || e.metaKey;
    var key = String(e.key || '').toLowerCase();
    if (meta && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if (meta && key === 'y') { e.preventDefault(); redo(); return; }
    if (meta && key === 'd' && S.selected) { e.preventDefault(); duplicateItem(); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && S.selected) {
      e.preventDefault(); deleteItem(); return;
    }
    if (e.key === 'Escape') {
      if (S.fullscreen) { e.preventDefault(); setFullscreen(false); return; }
      selectItem(''); closeSide(); return;
    }
    var item = currentItem();
    if (!item) return;
    var step = e.shiftKey ? 8 : 1;
    var moved = false;
    var page = currentPage();
    if (e.key === 'ArrowLeft') { item.x = clamp(item.x - step, 0, page.width - item.w); moved = true; }
    else if (e.key === 'ArrowRight') { item.x = clamp(item.x + step, 0, page.width - item.w); moved = true; }
    else if (e.key === 'ArrowUp') { item.y = clamp(item.y - step, 0, page.height - item.h); moved = true; }
    else if (e.key === 'ArrowDown') { item.y = clamp(item.y + step, 0, page.height - item.h); moved = true; }
    if (moved) {
      e.preventDefault();
      renderArtboard();
      syncInspectorGeometry(item);
      pushHistory();
      saveSoon();
    }
  }

  /* ── 侧栏 / 布局 ─────────────────────────────────────── */
  function openSide() {
    var side = $('dcSide');
    if (side) side.classList.add('is-open');
  }
  function closeSide() {
    var side = $('dcSide');
    if (side) side.classList.remove('is-open');
  }

  function setSideCollapsed(on) {
    var shell = document.querySelector('.dc-shell');
    if (!shell) return;
    S.sideCollapsed = !!on;
    shell.classList.toggle('side-collapsed', S.sideCollapsed);
    var open = $('dcSideOpen');
    if (open) open.hidden = !S.sideCollapsed;
    if (S.sideCollapsed) closeSide();
    requestAnimationFrame(function () {
      if (S.ready && S.zoomMode === 'fit') applyZoom();
    });
  }

  function setFullscreen(on) {
    var panel = $('daPanelDesign');
    if (!panel) return;
    S.fullscreen = !!on;
    panel.classList.toggle('is-fullscreen', S.fullscreen);
    document.body.classList.toggle('da-canvas-full', S.fullscreen);
    var btn = $('dcFullscreen');
    if (btn) {
      btn.textContent = S.fullscreen ? '退出全屏' : '全屏';
      btn.setAttribute('aria-pressed', String(S.fullscreen));
      btn.title = S.fullscreen ? '退出全屏（Esc）' : '全屏编辑（Esc 退出）';
    }
    if (S.fullscreen) closeSide();
    requestAnimationFrame(function () {
      if (S.ready && S.zoomMode === 'fit') applyZoom();
    });
  }

  function toggleFullscreen() { setFullscreen(!S.fullscreen); }

  function onResize() {
    if (!S.ready || $('daPanelDesign').hidden) return;
    applyZoom();
  }

  /* ── 初始化 ─────────────────────────────────────────── */
  function bindWorkspace() {
    renderPalette();

    var board = $('dcArtboard');
    board.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      var handle = e.target.closest('.dc-handle');
      var node = e.target.closest('.dc-item');
      if (!node) {
        if (!e.target.closest('button')) selectItem('');
        return;
      }
      e.preventDefault();
      var id = node.dataset.id;
      if (S.selected !== id) selectItem(id);
      var fresh = board.querySelector('.dc-item[data-id="' + id + '"]');
      startGesture(e, fresh, handle ? handle.dataset.handle : null);
    });
    board.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action="sample-page"]');
      if (btn) loadSample();
    });
    board.addEventListener('dragover', function (e) {
      if (!e.dataTransfer) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      board.classList.add('is-drop');
    });
    board.addEventListener('dragleave', function (e) {
      if (!board.contains(e.relatedTarget)) board.classList.remove('is-drop');
    });
    board.addEventListener('drop', function (e) {
      e.preventDefault();
      board.classList.remove('is-drop');
      var type = e.dataTransfer && e.dataTransfer.getData('text/plain');
      if (!type || !TYPES[type]) return;
      var rect = board.getBoundingClientRect();
      addItem(type, { x: (e.clientX - rect.left) / S.zoom, y: (e.clientY - rect.top) / S.zoom });
    });

    $('dcLayers').addEventListener('click', function (e) { /* 行内已绑定，保留占位 */ });
    $('dcInspector').addEventListener('input', function (e) {
      var t = e.target;
      if (t.dataset.page) updatePageField(t);
      else if (t.dataset.item) updateItemField(t);
      else if (t.dataset.geo) updateGeometry(t);
      else if (t.dataset.style || t.dataset.styleColor) updateStyle(t);
    });
    $('dcInspector').addEventListener('change', function (e) {
      var t = e.target;
      if (t.dataset.page || t.dataset.item || t.dataset.geo || t.dataset.style || t.dataset.styleColor) {
        if (t.dataset.item === 'name') {
          var item = currentItem();
          if (item && !String(t.value || '').trim()) {
            item.name = TYPES[item.type].label;
            t.value = item.name;
            renderLayers();
          }
        }
        if (t.dataset.style || t.dataset.styleColor) updateStyle(t);
        else if (t.dataset.geo) updateGeometry(t);
        pushHistory();
        saveSoon();
        if (t.dataset.page === 'name') renderPageTabs();
        if (t.dataset.page === 'width' || t.dataset.page === 'height') renderArtboard();
      }
    });
    $('dcInspector').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var action = btn.dataset.action;
      if (action === 'duplicate-item') duplicateItem();
      else if (action === 'delete-item') deleteItem();
      else if (action === 'toggle-visible') {
        var item = currentItem();
        if (item) toggleVisible(item.id);
      } else if (action === 'clear-fill') {
        var cur = currentItem();
        if (cur) { cur.style.background = 'transparent'; afterEdit(); }
      } else if (action === 'duplicate-page') duplicatePage();
      else if (action === 'clear-page') clearPage();
      else if (action === 'delete-page') deletePage();
      else if (action === 'sample-page') loadSample();
    });

    $('dcUndo').addEventListener('click', undo);
    $('dcRedo').addEventListener('click', redo);
    $('dcDevice').addEventListener('change', function () {
      var d = DEVICES[this.value];
      if (d) setPageSize(d.w, d.h);
    });
    $('dcZoom').addEventListener('change', function () {
      if (this.value === 'fit') {
        S.zoomMode = 'fit';
      } else {
        S.zoomMode = 'fixed';
        S.zoom = Number(this.value) || 1;
      }
      applyZoom();
    });
    $('dcPreview').addEventListener('click', openPreview);
    $('dcFullscreen').addEventListener('click', toggleFullscreen);
    $('dcPreviewClose').addEventListener('click', closePreview);
    $('dcPreviewModal').addEventListener('click', function (e) {
      if (e.target === this) closePreview();
    });
    $('dcExport').addEventListener('click', exportJson);
    $('dcImport').addEventListener('click', function () { $('dcImportFile').click(); });
    $('dcImportFile').addEventListener('change', function () {
      var file = this.files && this.files[0];
      importFile(file);
      this.value = '';
    });
    $('dcPropsToggle').addEventListener('click', openSide);
    $('dcSideFold').addEventListener('click', function () { setSideCollapsed(true); });
    $('dcSideOpen').addEventListener('click', function () { setSideCollapsed(false); });
    $('dcSideClose').addEventListener('click', closeSide);

    var aiToggle = $('dcAiToggle');
    if (aiToggle) aiToggle.addEventListener('click', function () { aiSetOpen(true); });
    var aiClose = $('dcAiClose');
    if (aiClose) aiClose.addEventListener('click', function () { aiSetOpen(false); });
    var aiRoot = $('dcAi');
    if (aiRoot) {
      Array.prototype.forEach.call(aiRoot.querySelectorAll('.dc-ai-mode-btn'), function (btn) {
        btn.addEventListener('click', function () { aiSetMode(btn.dataset.aiMode); });
      });
    }
    var aiForm = $('dcAiForm');
    if (aiForm) aiForm.addEventListener('submit', function (e) {
      e.preventDefault();
      aiSubmit();
    });
    var aiInput = $('dcAiInput');
    if (aiInput) {
      aiInput.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          aiSetOpen(false);
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          if (e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          aiSubmit();
        }
      });
    }
    var aiStop = $('dcAiStop');
    if (aiStop) {
      aiStop.addEventListener('click', function () {
        if (!S.aiController) return;
        try { S.aiController.abort(); } catch (e) {}
      });
    }
    aiSetMode(S.aiMode);

    document.addEventListener('keydown', onKeydown);
    window.addEventListener('resize', onResize);
    window.addEventListener('pagehide', function () {
      if (S.dirty) saveNow();
    });
  }

  function initWorkspace() {
    if (S.ready) return;
    var restored = false;
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.pages) && parsed.pages.length) {
          S.doc = normalizeDoc(parsed);
          S.page = clamp(Math.round(num(parsed.activePage, 0)), 0, S.doc.pages.length - 1);
          restored = true;
        }
      }
    } catch (e) { /* 草稿损坏就开新画布 */ }
    if (!S.doc) S.doc = defaultDoc();
    S.selected = '';
    S.ready = true;
    S.zoomMode = 'fit';
    bindWorkspace();
    renderAll();
    resetHistory();
    setSaveState(restored ? '已恢复本机草稿' : '新画布 · 自动保存到本机', 'ok');
  }

  function renderAll() {
    renderPageTabs();
    renderArtboard();
    renderInspector();
    renderLayers();
    updateToolbarMeta();
    updateHistoryButtons();
  }

  /* ── 页签 ───────────────────────────────────────────── */
  function syncUrl(tab) {
    try {
      var u = new URL(window.location.href);
      if (tab === 'design' || tab === 'sense') u.searchParams.set('tab', tab);
      else u.searchParams.delete('tab');
      if (u.hash === '#design' || u.hash === '#sense') u.hash = '';
      window.history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) { /* ignore */ }
  }

  function switchTab(name, sync) {
    var tab = (name === 'design' || name === 'sense') ? name : 'doc';
    var panels = { doc: $('daPanelDoc'), design: $('daPanelDesign'), sense: $('daPanelSense') };
    var tabs = { doc: $('daTabDoc'), design: $('daTabDesign'), sense: $('daTabSense') };
    if (!panels.doc || !panels.design) return;
    Object.keys(panels).forEach(function (key) {
      if (panels[key]) panels[key].hidden = key !== tab;
      if (tabs[key]) {
        tabs[key].classList.toggle('is-on', key === tab);
        tabs[key].setAttribute('aria-selected', String(key === tab));
      }
    });
    var design = tab === 'design';
    document.body.classList.toggle('da-design-mode', design);
    if (design) {
      initWorkspace();
      requestAnimationFrame(function () {
        if (S.zoomMode === 'fit') applyZoom();
      });
    } else {
      closePreview();
      closeSide();
      setFullscreen(false);
      if (S.ready) saveNow();
      window.scrollTo(0, 0);
    }
    if (sync) syncUrl(tab);
  }

  function boot() {
    var docTab = $('daTabDoc');
    var designTab = $('daTabDesign');
    var senseTab = $('daTabSense');
    if (!docTab || !designTab) return;
    docTab.addEventListener('click', function () { switchTab('doc', true); });
    designTab.addEventListener('click', function () { switchTab('design', true); });
    if (senseTab) {
      senseTab.addEventListener('click', function () { switchTab('sense', true); });
    }
    var params = new URLSearchParams(window.location.search);
    var tabParam = params.get('tab');
    var hash = window.location.hash;
    var want = (tabParam === 'design' || hash === '#design') ? 'design'
      : (tabParam === 'sense' || hash === '#sense') ? 'sense'
      : 'doc';
    switchTab(want, false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
