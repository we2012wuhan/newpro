/* 知识库 /kb 前端：上传文档 -> 自动生成思维导图 -> 点导图节点聚焦提问 -> 带原文引用回答。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  var S = {
    status: null,
    docs: [],
    doc: null,
    messages: [],
    tree: null,
    focus: null,          // {id, text, path:[...]}
    chart: null,
    chartTall: false,
    style: 'candy',
    selHighlight: -1,
    pollTimer: null,
    loadToken: 0,
    asking: false,
    mapping: false,
    savingMap: false,
    reindexing: false,
    uploading: false,
    toastTimer: null,
    /* 知识图谱 */
    view: 'map',            // 'map' | 'graph' | 'chat'（chat 只在手机端标签里出现）
    graph: null,            // { docId, loaded, loading, hasGraph, graph, status, error, stats, updatedAt, model }
    graphChart: null,
    graphLayout: null,      // { key, layout } 确定性布局缓存
    graphCore: null,        // 核心视图缓存 { g, data }
    graphSel: null,         // 选中的实体 id
    graphSelEdge: null,     // 选中的关系 id
    graphEgo: null,         // 一跳关联视图的中心实体 id
    graphScope: 'core',     // 'core' | 'all'
    graphHiddenTypes: {},
    graphSeed: 1,
    graphIndex: {},         // 实体 id -> 当前图表 dataIndex
    graphDisplay: null,     // 当前显示的 { entities, relations }
    graphHighlightIdx: -1,
    graphSearchTimer: null,
    graphPollTimer: null,
    generatingGraphs: {}    // docId -> true（图谱生成中）
  };

  /* ---------------- 基础工具 ---------------- */
  function errMsg(err) {
    if (err && err.message) { return err.message; }
    return '操作失败，请稍后再试';
  }

  function api(url, opts) {
    return fetch(url, opts).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (data) {
        if (!resp.ok || data.ok === false) {
          var err = new Error((data && data.message) || ('请求失败（' + resp.status + '）'));
          err.status = resp.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    }, function () {
      throw new Error('网络连接失败，请稍后再试');
    });
  }

  function postJson(url, body) {
    return api(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
  }

  function toast(msg, isErr) {
    var el = $('kbToast');
    if (!el) { return; }
    el.textContent = msg;
    el.className = 'toast' + (isErr ? ' err' : '');
    if (S.toastTimer) { clearTimeout(S.toastTimer); }
    S.toastTimer = setTimeout(function () {
      S.toastTimer = null;
      el.classList.add('hide');
    }, 3600);
  }

  function badge(text, cls) {
    var span = document.createElement('span');
    span.className = 'badge' + (cls ? ' ' + cls : '');
    span.textContent = text;
    return span;
  }

  function fmtTime(s) {
    return s ? String(s).slice(0, 16) : '';
  }

  function countNodes(nodes) {
    var total = 0;
    (function walk(list) {
      (Array.isArray(list) ? list : []).forEach(function (n) {
        if (!n || typeof n !== 'object') { return; }
        total += 1;
        walk(n.children);
      });
    })(nodes);
    return total;
  }

  /* ---------------- 状态区 / 文档列表 ---------------- */
  function renderStatus() {
    var box = $('kbStatus');
    if (!box) { return; }
    var st = S.status || {};
    box.textContent = '';

    var line1 = document.createElement('div');
    line1.className = 'line';
    var dot1 = document.createElement('span');
    dot1.className = 'dot ' + (st.embedReady ? 'ok' : 'warn');
    var t1 = document.createElement('span');
    if (st.embedReady) {
      t1.textContent = '向量模型：' + (st.embedModel || '') + (st.embedDim ? '（' + st.embedDim + ' 维）' : '');
    } else {
      t1.textContent = '未配置向量模型：' + (st.embedMissingHint || '仅关键词检索');
    }
    line1.appendChild(dot1);
    line1.appendChild(t1);
    box.appendChild(line1);

    var line2 = document.createElement('div');
    line2.className = 'line';
    var dot2 = document.createElement('span');
    dot2.className = 'dot ' + (st.vectorBackendActive === 'milvus' ? 'ok' : '');
    var t2 = document.createElement('span');
    if (st.vectorBackendActive === 'milvus') {
      t2.textContent = '向量索引：Milvus Lite';
    } else {
      t2.textContent = '向量索引：SQLite 回退';
      if (st.vectorReason) { t2.title = st.vectorReason; }
    }
    line2.appendChild(dot2);
    line2.appendChild(t2);
    box.appendChild(line2);

    $('kbUploadHint').textContent = '支持 txt / md / html / pdf / docx / xlsx，最大 ' + (st.uploadMb || 30) + ' MB';
  }

  function renderDocs() {
    var box = $('kbDocs');
    if (!box) { return; }
    box.textContent = '';
    var docMax = (S.status && S.status.docMax) || 100;
    $('kbDocCount').textContent = S.docs.length ? '（' + S.docs.length + ' / ' + docMax + '）' : '';
    if (!S.docs.length) {
      var empty = document.createElement('div');
      empty.className = 'docs-empty';
      empty.textContent = '还没有文档，先在上面上传一份吧。';
      box.appendChild(empty);
      return;
    }
    S.docs.forEach(function (d) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'doc-item' + (S.doc && S.doc.id === d.id ? ' on' : '');
      var title = document.createElement('div');
      title.className = 'doc-item-title';
      title.textContent = d.title || d.filename || d.id;
      title.title = d.title || '';
      btn.appendChild(title);

      var row = document.createElement('div');
      row.className = 'doc-item-row';
      var ext = String(d.ext || '').replace('.', '').toUpperCase();
      if (ext) { row.appendChild(badge(ext, '')); }
      if (d.hasMap) {
        row.appendChild(badge('导图 ' + (d.mapNodes || 0), 'ok'));
        if (d.mapStatus === 'failed') { row.appendChild(badge('更新失败', 'err')); }
      } else if (d.mapStatus === 'running') {
        row.appendChild(badge('导图生成中', 'warn'));
      } else if (d.mapStatus === 'failed') {
        row.appendChild(badge('导图失败', 'err'));
      }
      var gStats = d.graphStats || {};
      if (d.hasGraph) {
        row.appendChild(badge('图谱 ' + (gStats.entityCount || 0), 'ok'));
        if (d.graphStatus === 'failed') { row.appendChild(badge('图谱更新失败', 'err')); }
      } else if (d.graphStatus === 'running') {
        row.appendChild(badge('图谱生成中', 'warn'));
      } else if (d.graphStatus === 'failed') {
        row.appendChild(badge('图谱失败', 'err'));
      }
      if (d.embedStatus === 'ok') { row.appendChild(badge('向量', 'ok')); }
      else if (d.embedStatus === 'partial') { row.appendChild(badge('部分向量', 'warn')); }
      else if (d.embedStatus === 'failed') { row.appendChild(badge('向量失败', 'err')); }
      btn.appendChild(row);

      btn.addEventListener('click', function () { selectDoc(d.id); });
      box.appendChild(btn);
    });
  }

  function refreshDocs(silent) {
    return api('/kb/api/docs').then(function (data) {
      S.docs = data.docs || [];
      renderDocs();
    }).catch(function (err) {
      if (!silent) { toast(errMsg(err), true); }
    });
  }

  /* ---------------- 导图树模型 ---------------- */
  function ensureTree(nodes) {
    var seq = 0;
    var byId = {};
    var parent = {};
    function walk(list, pid) {
      var out = [];
      (Array.isArray(list) ? list : []).forEach(function (raw) {
        if (!raw || typeof raw !== 'object') { return; }
        seq += 1;
        var id = 'n' + seq;
        var node = {
          id: id,
          text: String(raw.text || '').trim(),
          collapsed: false,
          children: []
        };
        if (pid) { parent[id] = pid; }
        byId[id] = node;
        node.children = walk(raw.children, id);
        out.push(node);
      });
      return out;
    }
    var roots = walk(nodes, '');
    S.tree = { roots: roots, byId: byId, parent: parent, count: seq };
    if (S.focus && !byId[S.focus.id]) { S.focus = null; }
  }

  function nodePath(id) {
    var tr = S.tree;
    if (!tr) { return []; }
    var out = [];
    var cur = id;
    var guard = 0;
    while (cur && tr.byId[cur] && guard < 64) {
      out.unshift(tr.byId[cur].text);
      cur = tr.parent[cur];
      guard += 1;
    }
    return out;
  }

  function focusLabel(item) {
    if (!item) { return ''; }
    var parts = (item.path || []).slice();
    if (item.text) { parts.push(item.text); }
    var label = parts.join(' > ');
    return label.length > 70 ? '…' + label.slice(-69) : label;
  }

  function setFocus(id) {
    if (!S.tree || !S.tree.byId[id]) { return; }
    if (S.focus && S.focus.id === id) {
      S.focus = null;
    } else {
      var full = nodePath(id);
      S.focus = { id: id, text: S.tree.byId[id].text, path: full.slice(0, -1) };
    }
    updateFocusUI();
    drawChart();
  }

  function toggleBranch() {
    if (!S.focus || !S.tree) { return; }
    var node = S.tree.byId[S.focus.id];
    if (!node || !node.children.length) { return; }
    node.collapsed = !node.collapsed;
    updateFocusUI();
    drawChart();
  }

  function updateFocusUI() {
    var chip = $('kbFocusChip');
    var row = $('kbFocusRow');
    var textEl = $('kbFocusText');
    var toggleBtn = $('kbToggleBranchBtn');
    if (!chip || !row || !textEl) { return; }
    if (!S.focus || !S.doc) {
      chip.classList.add('hide');
      row.classList.add('hide');
      return;
    }
    var full = S.focus.path.concat([S.focus.text]);
    var label = '聚焦：' + (full.length > 2
      ? full[0] + ' > … > ' + full.slice(-2).join(' > ')
      : full.join(' > '));
    textEl.textContent = label;
    textEl.title = full.join(' > ');
    row.textContent = label;
    row.title = full.join(' > ');
    chip.classList.remove('hide');
    row.classList.remove('hide');
    var node = S.tree && S.tree.byId[S.focus.id];
    if (node && node.children.length) {
      toggleBtn.classList.remove('hide');
      toggleBtn.textContent = node.collapsed ? '展开分支' : '收起分支';
    } else {
      toggleBtn.classList.add('hide');
    }
  }

  /* ---------------- ECharts 只读导图 ----------------
     渲染方式与样式完全沿用「思维导图助手」(static/study-map.js)：
     圆角描边节点框 + 直角折线、按可见叶子数自动拉高画布、长标签按列宽截断，
     并共用 localStorage 的样式键 tb_study_map_style（在思维导图助手里选哪套，
     这里就显示哪套；没选过时默认用第二张截图的 blueprint 蓝图风格）。 */
  var LABEL_FULL_MAX = 10;
  var CHART_ROW = 40;
  var CHART_PAD = 60;
  var CHART_MAX = 12000;
  var STYLE_KEY = 'tb_study_map_style';
  var STYLE_NAMES = ['candy', 'minimal', 'blueprint', 'neon'];
  var BRANCH_HUES = [262, 338, 24, 172, 210, 286, 8, 150];
  var BP_COLORS = ['#67e8f9', '#7dd3fc', '#a5b4fc', '#5eead4',
                   '#93c5fd', '#c4b5fd', '#f0abfc', '#fda4af'];
  var NEON_COLORS = ['#22d3ee', '#a78bfa', '#f472b6', '#fbbf24',
                     '#34d399', '#60a5fa', '#fb7185', '#c084fc'];

  function tb(name, fallback) {
    try {
      var value = window.TBc ? window.TBc(name) : '';
      return value || fallback;
    } catch (e) { return fallback; }
  }

  function isDarkTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  function hsl(h, s, l, a) {
    return 'hsla(' + h + ',' + s + '%,' + l + '%,' + (a == null ? 1 : a) + ')';
  }

  function readMapStyle() {
    try {
      var value = localStorage.getItem(STYLE_KEY);
      return STYLE_NAMES.indexOf(value) >= 0 ? value : 'candy';
    } catch (e) { return 'candy'; }
  }

  function saveMapStyle(name) {
    try { localStorage.setItem(STYLE_KEY, name); } catch (e) { /* 忽略 */ }
  }

  function syncStyleUI() {
    var pick = $('kbMapStyle');
    if (pick && pick.value !== S.style) { pick.value = S.style; }
  }

  function assign(target) {
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) { continue; }
      for (var key in src) {
        if (Object.prototype.hasOwnProperty.call(src, key)) { target[key] = src[key]; }
      }
    }
    return target;
  }

  /* 四套样式只影响导图视图；节点颜色按第一层分支分组，子孙继承同一条分支色。 */
  function styleConfig() {
    var dark = isDarkTheme();
    var ink = tb('--tb-ink', '#e8edf7');
    var muted = tb('--tb-muted', '#94a3b8');
    var field = tb('--tb-field', '#111827');
    var tipBg = tb('--tb-tip-bg', '#1e293b');
    var tipLine = tb('--tb-tip-line', '#334155');
    var family = '"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif';

    if (S.style === 'minimal') {
      var lineColor = dark ? 'rgba(148,163,184,.5)' : 'rgba(120,132,178,.5)';
      var dotColor = dark ? '#94a3b8' : '#64748b';
      return {
        family: family, curveness: .3,
        tooltipBg: tipBg, tooltipLine: tipLine, tooltipInk: ink,
        emphasisInk: dark ? '#f1f5ff' : '#0f172a',
        selectColor: dark ? '#cbd5e1' : '#475569',
        branch: function () { return dotColor; },
        labelColor: function (depth) { return depth <= 1 ? ink : muted; },
        edge: function () {
          return { color: lineColor, width: 1.2, opacity: 1, curveness: 0 };
        },
        label: function (depth, isLeaf, color) {
          return { position: 'right', align: 'left',
                   verticalAlign: 'middle', distance: 0,
                   fontSize: depth <= 1 ? 13.5 : 12.3,
                   fontWeight: depth <= 1 ? 600 : 400,
                   backgroundColor: dark ? '#0a0f1e' : field, borderColor: color, borderWidth: 1,
                   borderRadius: 6, padding: [4, 9] };
        }
      };
    }

    if (S.style === 'blueprint') {
      var bp = function (i) { return BP_COLORS[i % BP_COLORS.length]; };
      return {
        family: 'Consolas,"Courier New",monospace',
        curveness: .2,
        tooltipBg: '#07172c', tooltipLine: 'rgba(103,232,249,.35)', tooltipInk: '#dbeafe',
        emphasisInk: '#f0fdff',
        selectColor: '#67e8f9',
        branch: bp,
        labelColor: function (depth, i) {
          return depth <= 1 ? bp(i) : '#9cc7e8';
        },
        edge: function (color, depth) {
          return { color: color || '#67e8f9', width: depth <= 1 ? 1.5 : 1.1,
                   opacity: .55, type: 'dashed', curveness: .2 };
        },
        label: function (depth, isLeaf, color) {
          return { position: 'right', align: 'left',
                   verticalAlign: 'middle', distance: 0,
                   fontSize: depth <= 1 ? 13.5 : 12.2,
                   fontWeight: depth <= 1 ? 700 : 400,
                   fontFamily: 'Consolas,"Courier New",monospace',
                   backgroundColor: '#07172c', borderColor: color, borderWidth: 1,
                   borderRadius: 3, padding: [4, 10] };
        }
      };
    }

    if (S.style === 'neon') {
      var neon = function (i) { return NEON_COLORS[i % NEON_COLORS.length]; };
      return {
        family: family, curveness: .38,
        tooltipBg: '#080d19', tooltipLine: 'rgba(34,211,238,.4)', tooltipInk: '#dbeafe',
        emphasisInk: '#f0fdff',
        selectColor: '#22d3ee',
        branch: neon,
        labelColor: function (depth, i) { return depth <= 1 ? neon(i) : '#cbd5e1'; },
        edge: function (color, depth) {
          return { color: color, width: depth <= 1 ? 2 : 1.5, opacity: .9,
                   curveness: .38, shadowBlur: 6, shadowColor: color };
        },
        label: function (depth, isLeaf, color) {
          var out = { position: 'right', align: 'left',
                      verticalAlign: 'middle', distance: 0,
                      fontSize: depth <= 1 ? 14 : 12.2,
                      fontWeight: depth <= 1 ? 700 : 400,
                      backgroundColor: '#070b16', borderColor: color, borderWidth: 1,
                      borderRadius: 7, padding: [4, 10] };
          if (depth <= 1) { out.textShadowColor = 'rgba(34,211,238,.45)'; out.textShadowBlur = 10; }
          return out;
        }
      };
    }

    /* candy：取消分支描边时的颜色点方案，连线统一成淡蓝灰直角折线。 */
    var candyDot = function (i) { return hsl(BRANCH_HUES[i % 8], dark ? 78 : 70, dark ? 66 : 56); };
    var candyText = function (i) { return hsl(BRANCH_HUES[i % 8], dark ? 82 : 64, dark ? 80 : 36); };
    var candyLine = dark ? 'rgba(148,163,184,.5)' : 'rgba(122,136,180,.55)';
    return {
      family: family, curveness: 0,
      tooltipBg: tipBg, tooltipLine: tipLine, tooltipInk: ink,
      emphasisInk: dark ? '#f1f5ff' : '#0f172a',
      selectColor: dark ? '#fde68a' : '#7c3aed',
      branch: candyDot,
      labelColor: function (depth, i) {
        return depth <= 1 ? candyText(i) : (depth === 2 ? ink : muted);
      },
      edge: function () {
        return { color: candyLine, width: 1.3, opacity: 1, curveness: 0 };
      },
      label: function (depth, isLeaf, color) {
        return { position: 'right', align: 'left',
                 verticalAlign: 'middle', distance: 0,
                 fontSize: depth <= 1 ? 14 : (depth === 2 ? 12.8 : 12.2),
                 fontWeight: depth <= 1 ? 700 : 400,
                 /* 给文字垫一层和画布同色的底，直角连线从背后穿过时不会压字。 */
                 backgroundColor: dark ? '#0a0f1e' : field,
                 borderColor: color,
                 borderWidth: 1,
                 borderRadius: 7,
                 padding: [4, 9] };
      }
    };
  }

  /* 胶囊不设固定宽度，直接随文字伸缩；只有超出所在列宽时才截断加省略号。 */
  function fitLabelText(text, max) {
    text = String(text || '');
    if (!text) { return ' '; }
    var budget = Math.max(24, max || 200);
    var i, ch, cw, width = 0;
    for (i = 0; i < text.length; i++) {
      width += /[⺀-￿]/.test(text.charAt(i)) ? 13.8 : 7.6;
    }
    if (width <= budget) { return text; }
    var out = '';
    width = 0;
    for (i = 0; i < text.length; i++) {
      ch = text.charAt(i);
      cw = /[⺀-￿]/.test(ch) ? 13.8 : 7.6;
      if (width + cw > budget - 9) { break; }
      out += ch;
      width += cw;
    }
    return (out || '') + '…';
  }

  function depthOf(id) {
    var tr = S.tree;
    if (!tr) { return 0; }
    var d = 0;
    var cur = id;
    var guard = 0;
    while (cur && tr.byId[cur] && tr.parent[cur] && guard < 64) {
      d += 1;
      cur = tr.parent[cur];
      guard += 1;
    }
    return d;
  }

  /* 画图时真正会展开的孩子：折叠节点不展开。 */
  function visibleChildren(node) {
    if (!node || node.collapsed) { return []; }
    var kids = node.children;
    if (!kids || !kids.length) { return []; }
    return kids;
  }

  function chartItem(node, depth, level, branchIndex, cfg, childMode, maxLabel, leafMax, maxDepth) {
    var children = visibleChildren(node);
    var isLeaf = !children.length;
    var color = cfg.branch(branchIndex);
    var text = node.text || '';
    /* 只有最深一列的叶子可以放宽到右留白；中间列的叶子若也放宽，
       会伸进下一列，和那边的节点框叠在一起。 */
    var labelLimit = (isLeaf && depth >= maxDepth ? (leafMax || maxLabel) : maxLabel) || 200;
    /* 10 个字以内完整显示；更长的仍按当前列宽截断，超出部分用省略号。 */
    var shown = !text ? ' ' : (text.length <= LABEL_FULL_MAX ? text : fitLabelText(text, labelLimit));
    var label = cfg.label(depth, isLeaf, color);
    label.formatter = function () { return shown; };
    var item = {
      name: text,
      rawId: node.id,
      label: assign(label, {
        color: cfg.labelColor(depth, branchIndex)
      }),
      lineStyle: cfg.edge(color, depth)
    };
    if (children.length) {
      item.children = children.map(function (child, index) {
        return chartItem(child, depth + 1, level + 1,
                         childMode === 'bySibling' ? index : branchIndex, cfg, null,
                         maxLabel, leafMax, maxDepth);
      });
    }
    return item;
  }

  function buildChartRoot(cfg, maxLabel, leafMax, maxDepth) {
    var roots = (S.tree && S.tree.roots) || [];
    if (roots.length === 1) {
      /* 只有一个根时直接把它当导图根：落在最左边，文字向右展开。 */
      return chartItem(roots[0], 0, 0, 0, cfg, 'bySibling', maxLabel, leafMax, maxDepth);
    }
    /* 多根时用虚拟根挂第一层节点；虚拟根不画，出线也整组藏掉。 */
    return {
      name: S.doc && S.doc.title ? String(S.doc.title) : '导图',
      symbol: 'none',
      label: { show: false },
      lineStyle: { opacity: 0 },
      children: roots.map(function (node, index) {
        return chartItem(node, 1, 0, index, cfg, null, maxLabel, leafMax, maxDepth);
      })
    };
  }

  /* 可见树的最大深度，用来限制浅树的横向间距。 */
  function forestChartDepth() {
    function walk(node) {
      var kids = visibleChildren(node);
      if (!kids.length) { return 0; }
      var max = 0;
      for (var i = 0; i < kids.length; i++) { max = Math.max(max, walk(kids[i])); }
      return max + 1;
    }
    var roots = (S.tree && S.tree.roots) || [];
    var max = 0;
    for (var i = 0; i < roots.length; i++) { max = Math.max(max, walk(roots[i])); }
    if (!roots.length) { return 0; }
    return roots.length === 1 ? max : max + 1;
  }

  /* 当前视图里真正落到最右边的叶子数，决定纵向需要多少高度。 */
  function visibleLeafCount() {
    var leaves = 0;
    function walk(list) {
      for (var i = 0; i < list.length; i++) {
        var node = list[i];
        if (!node || typeof node !== 'object') { continue; }
        var kids = visibleChildren(node);
        if (kids.length) { walk(kids); } else { leaves++; }
      }
    }
    walk((S.tree && S.tree.roots) || []);
    return Math.max(1, leaves);
  }

  /* 把画布拉高到叶子不重叠；返回是否超过了基准高度（用于滚轮让路）。 */
  function applyChartHeight(el) {
    var wrap = el.parentNode;
    var base = Math.max(320, (wrap && wrap.clientHeight) || 0);
    var need = CHART_PAD + (Math.max(1, visibleLeafCount()) - 1) * CHART_ROW;
    var height = Math.max(base, Math.min(CHART_MAX, Math.round(need)));
    S.chartTall = height > base + 1;
    el.style.height = height + 'px';
    return S.chartTall;
  }

  function chartGeometry(width, depth) {
    var w = Math.max(360, width || 900);
    var left = Math.max(24, Math.round(w * 0.03));
    var rightFloor = Math.max(60, Math.round(w * 0.17));
    var room = Math.max(0, w - left - rightFloor);
    var shortRoom = depth > 0 ? Math.min(156, room / depth) : 156;
    var spacing = Math.round(Math.min(168, Math.max(w * 0.2, shortRoom)));
    var right = Math.max(rightFloor, w - left - depth * spacing - 24);
    var gap = depth > 0 ? (w - left - right) / depth : 0;
    var maxLabel = labelMaxForGap(gap);
    if (depth > 0) {
      var need = maxLabel + 34;
      if (need > right) {
        right = need;
        gap = (w - left - right) / depth;
        maxLabel = labelMaxForGap(gap);
      }
    }
    var leafMax = Math.max(34, Math.min(200, Math.round(right) - 34));
    return { width: w, left: left, right: right, gap: gap,
             maxLabel: maxLabel, leafMax: leafMax };
  }

  /* 内部节点的标签胶囊最长不超过分叉点，避免框压在折线上。 */
  function labelMaxForGap(gap) {
    if (!gap) { return 200; }
    return Math.max(48, Math.min(200, Math.round(gap * 0.88) - 50));
  }

  function treeOption(root, cfg, geo) {
    var leftPx = geo.left;
    var rightPx = geo.right;
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'item',
        triggerOn: 'mousemove',
        renderMode: 'richText',
        backgroundColor: cfg.tooltipBg,
        borderColor: cfg.tooltipLine,
        textStyle: { color: cfg.tooltipInk, fontSize: 12.5, fontFamily: cfg.family },
        formatter: function (p) {
          return p && p.data && p.data.name ? p.data.name : '';
        }
      },
      series: [{
        type: 'tree',
        data: [root],
        top: '8%',
        left: leftPx,
        bottom: '6%',
        right: rightPx,
        orient: 'LR',
        roam: true,
        expandAndCollapse: false,
        initialTreeDepth: -1,
        selectedMode: false,
        /* 幕布式直角折线：先出横线，再竖线分叉，最后横线接到子节点。 */
        edgeShape: 'polyline',
        edgeForkPosition: '88%',
        symbol: 'none',
        symbolSize: 0,
        label: {
          show: true,
          fontSize: 12.5,
          color: cfg.tooltipInk
        },
        leaves: {
          label: { position: 'right', align: 'left' }
        },
        lineStyle: { color: cfg.branch(0), width: 1.6, curveness: cfg.curveness },
        itemStyle: { color: cfg.branch(0) },
        emphasis: {
          focus: 'none',
          label: { color: cfg.emphasisInk, fontWeight: 700 }
        },
        animationDuration: 500,
        animationDurationUpdate: 0,
        animationEasingUpdate: 'cubicOut'
      }]
    };
  }

  function chartDataIndex(id) {
    var chart = S.chart;
    if (!chart) { return -1; }
    try {
      var model = chart.getModel();
      var series = model && model.getSeriesByIndex(0);
      var data = series && series.getData();
      if (!data) { return -1; }
      for (var i = 0; i < data.count(); i++) {
        var raw = data.getRawDataItem(i);
        if (raw && raw.rawId && String(raw.rawId) === String(id)) { return i; }
      }
    } catch (e) { /* 忽略 */ }
    return -1;
  }

  function chartClearSelect() {
    var chart = S.chart;
    if (!chart || S.selHighlight < 0) { return; }
    try { chart.dispatchAction({ type: 'downplay', seriesIndex: 0, dataIndex: S.selHighlight }); } catch (e) { /* 忽略 */ }
    S.selHighlight = -1;
  }

  function chartSelect(id) {
    var chart = S.chart;
    if (!chart || !id) { return; }
    var idx = chartDataIndex(id);
    if (idx < 0) { return; }
    if (S.selHighlight >= 0 && S.selHighlight !== idx) { chartClearSelect(); }
    try { chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: idx }); } catch (e) { /* 忽略 */ }
    S.selHighlight = idx;
  }

  function expandAllBranches() {
    if (!S.tree) { return; }
    Object.keys(S.tree.byId).forEach(function (id) { S.tree.byId[id].collapsed = false; });
    updateFocusUI();
    drawChart();
  }

  function collapseBranches() {
    if (!S.tree) { return; }
    Object.keys(S.tree.byId).forEach(function (id) {
      var n = S.tree.byId[id];
      if (n.children.length && depthOf(id) >= 1) { n.collapsed = true; }
    });
    updateFocusUI();
    drawChart();
  }

  function disposeChart() {
    if (S.chart) {
      try { S.chart.dispose(); } catch (e) { /* 忽略 */ }
      S.chart = null;
    }
    S.chartTall = false;
    S.selHighlight = -1;
    var el = $('kbMap');
    if (el) { el.style.height = '100%'; }
  }

  function clearChart() {
    if (S.chart) {
      try { S.chart.clear(); } catch (e) { /* 忽略 */ }
    }
    S.chartTall = false;
    S.selHighlight = -1;
    var el = $('kbMap');
    if (el) { el.style.height = '100%'; }
  }

  /* ECharts 树默认只允许在树的包围盒内拖拽漫游；画布空白处左键拖不动。
     把漫游的命中检查放宽到整张画布（与思维导图助手一致）。 */
  function widenChartRoam(chart) {
    if (!chart) { return; }
    try {
      var model = chart.getModel().getSeriesByIndex(0);
      var view = model && chart.getViewOfSeriesModel(model);
      var ctrl = view && view._controller;
      if (ctrl && ctrl.setPointerChecker) {
        ctrl.setPointerChecker(function () { return true; });
      }
    } catch (e) { /* 忽略 */ }
  }

  /* 画布被自动拉高后滚轮让给容器 / 页面滚动；Ctrl+滚轮仍交给 ECharts 缩放。 */
  function onChartWheel(e) {
    if (!S.chartTall || e.ctrlKey || e.metaKey) { return; }
    var el = $('kbMap');
    if (!el) { return; }
    e.preventDefault();
    e.stopPropagation();
    var delta = e.deltaY || 0;
    if (!delta) { return; }
    var wrap = el.parentNode;
    if (wrap && wrap.scrollHeight > wrap.clientHeight + 2) {
      wrap.scrollTop += delta;
    } else {
      window.scrollBy(0, delta);
    }
  }

  function drawChart() {
    if (!S.tree || !S.tree.roots.length) { return false; }
    if (!window.echarts) {
      showMaskMsg('图表组件没有加载，导图暂时无法显示（问答仍然可用）', '');
      return false;
    }
    var el = $('kbMap');
    if (!el) { return false; }
    S.style = readMapStyle();
    syncStyleUI();
    var box = el.parentNode;
    if (box && box.className && box.className.indexOf('map-box') >= 0) {
      box.setAttribute('data-map-style', S.style);
    }
    if (!S.chart) {
      S.chart = window.echarts.init(el, null, { renderer: 'canvas' });
      S.chart.on('click', function (p) {
        if (!p || !p.data || !p.data.rawId) { return; }
        setFocus(p.data.rawId);
      });
      S.chart.on('dblclick', function (p) {
        if (!p || !p.data || !p.data.rawId || !S.tree) { return; }
        var node = S.tree.byId[p.data.rawId];
        if (!node || !node.children.length) { return; }
        node.collapsed = !node.collapsed;
        if (!S.focus || S.focus.id !== node.id) {
          var full = nodePath(node.id);
          S.focus = { id: node.id, text: node.text, path: full.slice(0, -1) };
        }
        updateFocusUI();
        drawChart();
      });
    }
    if (!box || !box.clientWidth) { return false; }
    var cfg = styleConfig();
    var depth = forestChartDepth();
    applyChartHeight(el);
    var geo = chartGeometry(box.clientWidth, depth);
    try { S.chart.clear(); } catch (e) { /* 忽略 */ }
    S.selHighlight = -1;
    S.chart.setOption(treeOption(buildChartRoot(cfg, geo.maxLabel, geo.leafMax, depth), cfg, geo), true);
    widenChartRoam(S.chart);
    S.chart.resize();
    widenChartRoam(S.chart);
    if (S.focus && S.tree.byId[S.focus.id]) {
      var focusId = S.focus.id;
      setTimeout(function () {
        if (!S.chart) { return; }
        chartClearSelect();
        chartSelect(focusId);
      }, 20);
    }
    return true;
  }

  function hideMask() {
    var mask = $('kbMapMask');
    if (mask) { mask.classList.add('hide'); }
  }

  function showMaskSpin(text) {
    var mask = $('kbMapMask');
    var textEl = $('kbMapMaskText');
    var retry = $('kbMapRetryBtn');
    if (!mask || !textEl) { return; }
    while (textEl.firstChild) { textEl.removeChild(textEl.firstChild); }
    var sp = document.createElement('span');
    sp.className = 'spinner';
    textEl.appendChild(sp);
    textEl.appendChild(document.createTextNode(text));
    if (retry) { retry.classList.add('hide'); }
    mask.classList.remove('hide');
  }

  function showMaskMsg(text, retryLabel) {
    var mask = $('kbMapMask');
    var textEl = $('kbMapMaskText');
    var retry = $('kbMapRetryBtn');
    if (!mask || !textEl) { return; }
    textEl.textContent = text;
    if (retry) {
      if (retryLabel) {
        retry.textContent = retryLabel;
        retry.classList.remove('hide');
      } else {
        retry.classList.add('hide');
      }
    }
    mask.classList.remove('hide');
  }

  function renderMap() {
    var d = S.doc;
    if (!d) { return; }
    var errBox = $('kbMapError');
    if (errBox) {
      errBox.classList.add('hide');
      errBox.textContent = '';
    }
    var nodes = d.nodes || null;
    var status = d.mapStatus || 'pending';
    if (status === 'failed' && nodes && nodes.length && errBox) {
      errBox.textContent = '更新导图失败：' + (d.mapError || '未知原因');
      errBox.classList.remove('hide');
    }
    if (nodes && nodes.length) {
      if (!S.tree) { ensureTree(nodes); }
      var drawn = drawChart();
      if (drawn) { hideMask(); }
      return;
    }
    clearChart();
    if (S.mapping || status === 'running') {
      showMaskSpin(S.mapping ? '正在生成导图（长文档会先分段提炼）…' : '导图正在生成中，请稍等…');
    } else if (status === 'failed') {
      showMaskMsg('导图生成失败：' + (d.mapError || '未知原因'), '重试生成');
    } else {
      showMaskMsg('这份文档还没有导图', '生成导图');
    }
  }

  /* ---------------- 知识图谱 ----------------
     - 后端把实体 / 关系 / 原文依据存成 graph JSON，按需生成（POST /kb/api/docs/{id}/graph）。
     - 前端做确定性力导向布局（固定随机种子，无抖动）：按类别分扇区初始化 + 斥力 / 碰撞 /
       连线弹簧 / 向心重力迭代，标签只给重要度前 10 的枢纽节点显示，避免拥挤。
     - 默认「核心视图」最多 24 实体 / 36 关系，可一键切到全部（最多 80 / 200）。 */
  var GRAPH_HINT = '单击实体查看详情并高亮一跳关系；双击实体只看它的一跳关系；悬停连线显示关系，点击连线看原文依据；拖动平移，滚轮缩放';
  var MAP_HINT = '单击节点选中为提问上下文，再点一次取消；双击节点展开/收起分支；拖动平移，Ctrl+滚轮缩放';
  var GRAPH_CATS = [
    { name: '概念', color: '#6d7cff' },
    { name: '人物', color: '#f59e0b' },
    { name: '组织', color: '#2dd4bf' },
    { name: '方法', color: '#a78bfa' },
    { name: '指标', color: '#fb7185' },
    { name: '其他', color: '#38bdf8' }
  ];
  var GRAPH_COLOR = {};
  GRAPH_CATS.forEach(function (c) { GRAPH_COLOR[c.name] = c.color; });
  var GRAPH_CORE_ENTITIES = 24;
  var GRAPH_CORE_RELATIONS = 36;
  var GRAPH_CORE_HUBS = 5;
  var GRAPH_TOP_LABELS = 10;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (text != null) { node.textContent = text; }
    return node;
  }

  function graphTypeOf(type) {
    var t = String(type || '');
    for (var i = 0; i < GRAPH_CATS.length; i++) {
      if (GRAPH_CATS[i].name === t) { return t; }
    }
    return '其他';
  }

  function graphColorOf(type) {
    return GRAPH_COLOR[graphTypeOf(type)] || '#38bdf8';
  }

  function graphShort(name) {
    var s = String(name || '');
    return s.length > 8 ? s.slice(0, 8) + '…' : s;
  }

  function graphFindEntity(id) {
    var g = S.graph && S.graph.graph;
    if (!g) { return null; }
    var list = g.entities || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { return list[i]; }
    }
    return null;
  }

  function graphFindRelation(id) {
    var g = S.graph && S.graph.graph;
    if (!g) { return null; }
    var list = g.relations || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { return list[i]; }
    }
    return null;
  }

  function graphChunkBySeq(seq) {
    var g = S.graph && S.graph.graph;
    var list = (g && g.chunks) || [];
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].seq) === Number(seq)) { return list[i]; }
    }
    return null;
  }

  function graphEntityName(id) {
    var e = graphFindEntity(id);
    return e ? e.name : String(id || '');
  }

  /* 核心视图：先选度最高的 5 个枢纽，再按 度*2+重要度 补到 24 个（尽量选与已选节点相连的），
     关系按权重 / 端点度取前 36 条，去掉选完后没有连线的孤立点。 */
  function coreGraphOf(g) {
    if (S.graphCore && S.graphCore.g === g) { return S.graphCore.data; }
    var ents = (g && g.entities) || [];
    var rels = (g && g.relations) || [];
    var idx = {};
    var deg = {};
    var score = {};
    ents.forEach(function (e, i) {
      idx[e.id] = i;
      deg[e.id] = 0;
    });
    rels.forEach(function (r) {
      if (deg[r.source] == null || deg[r.target] == null) { return; }
      deg[r.source] += 1;
      deg[r.target] += 1;
    });
    ents.forEach(function (e) {
      score[e.id] = (deg[e.id] || 0) * 2 + (Number(e.importance) || 3);
    });
    function byScore(a, b) {
      return (score[b.id] - score[a.id]) || ((deg[b.id] || 0) - (deg[a.id] || 0)) ||
        (idx[a.id] - idx[b.id]);
    }
    function byHub(a, b) {
      return ((deg[b.id] || 0) - (deg[a.id] || 0)) || (score[b.id] - score[a.id]) ||
        (idx[a.id] - idx[b.id]);
    }
    var ranked = ents.slice().sort(byScore);
    var chosen = [];
    var picked = {};
    function add(e) {
      if (e && !picked[e.id]) {
        picked[e.id] = true;
        chosen.push(e);
      }
    }
    ents.slice().sort(byHub).slice(0, GRAPH_CORE_HUBS).forEach(add);
    while (chosen.length < GRAPH_CORE_ENTITIES) {
      var rest = ranked.filter(function (e) { return !picked[e.id]; });
      if (!rest.length) { break; }
      var linked = rest.filter(function (e) {
        for (var i = 0; i < rels.length; i++) {
          var r = rels[i];
          if (r.source === e.id && picked[r.target]) { return true; }
          if (r.target === e.id && picked[r.source]) { return true; }
        }
        return false;
      });
      add(linked.length ? linked[0] : rest[0]);
    }
    var ids = {};
    chosen.forEach(function (e) { ids[e.id] = true; });
    var selRels = rels.filter(function (r) { return ids[r.source] && ids[r.target]; });
    selRels.sort(function (a, b) {
      var ea = (deg[a.source] || 0) + (deg[a.target] || 0);
      var eb = (deg[b.source] || 0) + (deg[b.target] || 0);
      return ((Number(b.weight) || 1) - (Number(a.weight) || 1)) || (eb - ea);
    });
    selRels = selRels.slice(0, GRAPH_CORE_RELATIONS);
    if (selRels.length) {
      var hasEdge = {};
      selRels.forEach(function (r) { hasEdge[r.source] = true; hasEdge[r.target] = true; });
      var keptEnts = chosen.filter(function (e) { return hasEdge[e.id]; });
      var keptIds = {};
      keptEnts.forEach(function (e) { keptIds[e.id] = true; });
      selRels = selRels.filter(function (r) { return keptIds[r.source] && keptIds[r.target]; });
      chosen = keptEnts;
    }
    var data = { entities: chosen, relations: selRels };
    S.graphCore = { g: g, data: data };
    return data;
  }

  function graphCtx() {
    var g = S.graph && S.graph.graph;
    var out = {
      totalEntities: 0, totalRelations: 0, layoutKind: 'all',
      layoutEntities: [], layoutRelations: [], entities: [], relations: []
    };
    if (!g) { return out; }
    var allEnts = g.entities || [];
    var allRels = g.relations || [];
    out.totalEntities = allEnts.length;
    out.totalRelations = allRels.length;
    if (S.graphEgo) {
      var egoId = S.graphEgo;
      var keep = {};
      keep[egoId] = true;
      allRels.forEach(function (r) {
        if (r.source === egoId) { keep[r.target] = true; }
        if (r.target === egoId) { keep[r.source] = true; }
      });
      out.layoutKind = 'ego';
      out.layoutEntities = allEnts.filter(function (e) { return keep[e.id]; });
      out.layoutRelations = allRels.filter(function (r) {
        return keep[r.source] && keep[r.target];
      });
    } else if (S.graphScope === 'core') {
      var core = coreGraphOf(g);
      out.layoutKind = 'core';
      out.layoutEntities = core.entities;
      out.layoutRelations = core.relations;
    } else {
      out.layoutKind = 'all';
      out.layoutEntities = allEnts;
      out.layoutRelations = allRels;
    }
    var vis = {};
    out.entities = out.layoutEntities.filter(function (e) {
      return !S.graphHiddenTypes[graphTypeOf(e.type)];
    });
    out.entities.forEach(function (e) { vis[e.id] = true; });
    out.relations = out.layoutRelations.filter(function (r) {
      return vis[r.source] && vis[r.target];
    });
    return out;
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function graphLabelWidth(name) {
    return Math.min(8, String(name || '').length) * 12 + 10;
  }

  /* 确定性布局：同一个 seed / 画布尺寸 / 节点集合永远得到同一张图（不抖动）。 */
  function computeGraphLayout(entities, relations, width, height, seed) {
    var n = entities.length;
    var W = Math.max(320, width || 800);
    var H = Math.max(260, height || 460);
    var pad = 56;
    var cx = W / 2;
    var cy = H / 2;
    var rnd = mulberry32(((Math.imul(seed || 1, 2654435761) ^ 0x9e3779b9) >>> 0));
    var deg = {};
    var idx = {};
    entities.forEach(function (e, i) { deg[e.id] = 0; idx[e.id] = i; });
    relations.forEach(function (r) {
      if (deg[r.source] != null) { deg[r.source] += 1; }
      if (deg[r.target] != null) { deg[r.target] += 1; }
    });
    var topLabels = {};
    entities.slice().sort(function (a, b) {
      var sa = (deg[a.id] || 0) * 2 + (Number(a.importance) || 3);
      var sb = (deg[b.id] || 0) * 2 + (Number(b.importance) || 3);
      return (sb - sa) || ((deg[b.id] || 0) - (deg[a.id] || 0)) || (idx[a.id] - idx[b.id]);
    }).slice(0, Math.min(GRAPH_TOP_LABELS, n))
      .forEach(function (e) { topLabels[e.id] = true; });

    var radius = {};
    var eff = {};
    entities.forEach(function (e) {
      var imp = Math.max(1, Math.min(5, Number(e.importance) || 3));
      var r = 8 + (imp - 1) * 1.5 + Math.min(4, (deg[e.id] || 0) * 0.5);
      radius[e.id] = r;
      var extra = topLabels[e.id] ? Math.min(46, graphLabelWidth(e.name) / 2 + 4) : 0;
      eff[e.id] = r + extra + 13;
    });

    var pos = {};
    var groups = {};
    entities.forEach(function (e) {
      var cat = graphTypeOf(e.type);
      if (!groups[cat]) { groups[cat] = []; }
      groups[cat].push(e);
    });
    var present = [];
    GRAPH_CATS.forEach(function (c) {
      if (groups[c.name] && groups[c.name].length) { present.push(c.name); }
    });
    var minSide = Math.min(W, H);
    var baseR = Math.max(64, minSide * 0.3);
    var aspectX = W / minSide;
    var aspectY = H / minSide;
    var start = -Math.PI / 2;
    present.forEach(function (cat) {
      var members = groups[cat];
      var block = Math.PI * 2 * (members.length / Math.max(1, n));
      members.forEach(function (e, i) {
        var angle = start + block * ((i + 0.5) / members.length) +
          (rnd() - 0.5) * block * 0.18;
        var rad = baseR * (0.5 + rnd() * 0.5);
        var x = cx + Math.cos(angle) * rad * aspectX * 0.62;
        var y = cy + Math.sin(angle) * rad * aspectY * 0.62;
        pos[e.id] = {
          x: Math.max(pad, Math.min(W - pad, x)),
          y: Math.max(pad, Math.min(H - pad, y))
        };
      });
      start += block;
    });

    var links = [];
    relations.forEach(function (r) {
      if (pos[r.source] && pos[r.target] && r.source !== r.target) {
        links.push([r.source, r.target]);
      }
    });
    var ideal = n > 48 ? 86 : (n > 30 ? 102 : 118);
    var repelRange = n > 48 ? 130 : 165;

    for (var it = 0; it < 170; it++) {
      var disp = {};
      entities.forEach(function (e) { disp[e.id] = { x: 0, y: 0 }; });
      for (var i = 0; i < n; i++) {
        var a = entities[i].id;
        var pa = pos[a];
        var da = disp[a];
        for (var j = i + 1; j < n; j++) {
          var b = entities[j].id;
          var pb = pos[b];
          var dx = pb.x - pa.x;
          var dy = pb.y - pa.y;
          var d = Math.sqrt(dx * dx + dy * dy) || 0.01;
          var minD = eff[a] + eff[b];
          var push = 0;
          if (d < minD) {
            push = (minD - d) * 0.58;
          } else if (d < repelRange) {
            push = (repelRange - d) * 0.012;
          }
          if (push) {
            var ux = dx / d;
            var uy = dy / d;
            da.x -= ux * push;
            da.y -= uy * push;
            var db = disp[b];
            db.x += ux * push;
            db.y += uy * push;
          }
        }
      }
      if (links.length) {
        for (var k = 0; k < links.length; k++) {
          var s = links[k][0];
          var t = links[k][1];
          var ps = pos[s];
          var pt = pos[t];
          var lx = pt.x - ps.x;
          var ly = pt.y - ps.y;
          var ld = Math.sqrt(lx * lx + ly * ly) || 0.01;
          var lf = (ld - ideal) * 0.014;
          var lux = lx / ld;
          var luy = ly / ld;
          disp[s].x += lux * lf;
          disp[s].y += luy * lf;
          disp[t].x -= lux * lf;
          disp[t].y -= luy * lf;
        }
      }
      var cen = {};
      entities.forEach(function (e) {
        var c = graphTypeOf(e.type);
        if (!cen[c]) { cen[c] = { x: 0, y: 0, m: 0 }; }
        cen[c].x += pos[e.id].x;
        cen[c].y += pos[e.id].y;
        cen[c].m += 1;
      });
      present.forEach(function (c) {
        if (cen[c] && cen[c].m) {
          cen[c].x /= cen[c].m;
          cen[c].y /= cen[c].m;
        }
      });
      entities.forEach(function (e) {
        var dp = disp[e.id];
        var p = pos[e.id];
        var c = cen[graphTypeOf(e.type)];
        if (c) {
          dp.x += (c.x - p.x) * 0.014;
          dp.y += (c.y - p.y) * 0.014;
        }
        dp.x += (cx - p.x) * 0.005;
        dp.y += (cy - p.y) * 0.005;
        var len = Math.sqrt(dp.x * dp.x + dp.y * dp.y);
        if (len > 18) {
          dp.x *= 18 / len;
          dp.y *= 18 / len;
        }
        p.x = Math.max(pad, Math.min(W - pad, p.x + dp.x));
        p.y = Math.max(pad, Math.min(H - pad, p.y + dp.y));
      });
    }
    return { pos: pos, radius: radius, deg: deg, topLabels: topLabels, width: W, height: H };
  }

  function graphDownloadHighlight() {
    if (S.graphChart && S.graphHighlightIdx >= 0) {
      try {
        S.graphChart.dispatchAction({
          type: 'downplay', seriesIndex: 0, dataIndex: S.graphHighlightIdx
        });
      } catch (e) { /* 忽略 */ }
    }
    S.graphHighlightIdx = -1;
  }

  function closeEntityCard() {
    var card = $('kbEntityCard');
    if (card) { card.classList.add('hide'); }
    var body = $('kbEntityBody');
    if (body) { body.textContent = ''; }
  }

  function openEntityCard() {
    var card = $('kbEntityCard');
    if (card) { card.classList.remove('hide'); }
  }

  function clearGraphSelection() {
    graphDownloadHighlight();
    S.graphSel = null;
    S.graphSelEdge = null;
    closeEntityCard();
  }

  function appendGraphChunks(container, seqs) {
    var list = Array.isArray(seqs) ? seqs : [];
    var added = 0;
    list.forEach(function (seq) {
      var ch = graphChunkBySeq(seq);
      if (!ch) { return; }
      var det = document.createElement('details');
      det.className = 'ent-chunk';
      var sum = document.createElement('summary');
      var label = '第 ' + (Number(ch.seq) + 1) + ' 段';
      if (ch.heading) { label += ' · ' + ch.heading; }
      sum.textContent = label;
      det.appendChild(sum);
      var body = el('div', 'ent-chunk-body', ch.text || '');
      det.appendChild(body);
      container.appendChild(det);
      added += 1;
    });
    return added;
  }

  function applyGraphFocus(text, path) {
    if (!S.doc) { return; }
    var cleanPath = (path || []).filter(function (p) {
      return String(p == null ? '' : p).trim() !== '';
    }).map(function (p) { return String(p).slice(0, 120); }).slice(0, 8);
    S.focus = {
      id: null,
      text: String(text || '').slice(0, 200),
      path: cleanPath
    };
    updateFocusUI();
    if (window.matchMedia && window.matchMedia('(max-width:1024px)').matches) {
      switchView('chat');
    }
    var input = $('kbAskInput');
    if (input) {
      try { input.focus(); } catch (e) { /* 忽略 */ }
    }
    toast('已设为提问聚焦，可以在对话框里就它提问了');
  }

  function showEntityCard(ent) {
    var body = $('kbEntityBody');
    if (!body || !ent) { return; }
    body.textContent = '';
    var head = el('div', 'ent-head');
    head.appendChild(el('h3', 'ent-name', ent.name));
    body.appendChild(head);

    var tags = el('div', 'ent-head');
    var type = graphTypeOf(ent.type);
    var typeBadge = el('span', 'ent-type');
    var dot = el('span', 'legend-dot');
    dot.style.background = graphColorOf(type);
    typeBadge.appendChild(dot);
    typeBadge.appendChild(document.createTextNode(type));
    tags.appendChild(typeBadge);
    var imp = Math.max(1, Math.min(5, Number(ent.importance) || 3));
    var starEl = el('span', 'ent-stars',
      '★★★★★'.slice(0, imp) + '☆☆☆☆☆'.slice(0, 5 - imp));
    starEl.title = '重要度 ' + imp + ' / 5';
    tags.appendChild(starEl);
    body.appendChild(tags);

    if (ent.aliases && ent.aliases.length) {
      body.appendChild(el('div', 'ent-alias', '别名：' + ent.aliases.join('、')));
    }
    if (ent.desc) {
      body.appendChild(el('div', 'ent-desc', ent.desc));
    }

    var acts = el('div', 'ent-actions');
    var askBtn = el('button', 'btn btn-main btn-sm', '就这个实体提问');
    askBtn.type = 'button';
    askBtn.addEventListener('click', function () {
      applyGraphFocus(ent.name, ['知识图谱', type, ent.desc || '']);
    });
    acts.appendChild(askBtn);
    var egoBtn = el('button', 'tool-btn', '只看一跳关系');
    egoBtn.type = 'button';
    egoBtn.addEventListener('click', function () { enterGraphEgo(ent.id); });
    acts.appendChild(egoBtn);
    body.appendChild(acts);

    var g = S.graph.graph || { relations: [], chunks: [] };
    var rels = (g.relations || []).filter(function (r) {
      return r.source === ent.id || r.target === ent.id;
    });
    if (rels.length) {
      body.appendChild(el('div', 'ent-sec-title', '关联（' + rels.length + '）'));
      var list = el('div', 'ent-rels');
      rels.forEach(function (r) {
        var out = r.source === ent.id;
        var otherId = out ? r.target : r.source;
        var otherName = graphEntityName(otherId);
        var btn = el('button', 'ent-rel');
        btn.type = 'button';
        btn.appendChild(el('span', 'rel-arrow', out ? '→' : '←'));
        btn.appendChild(el('span', 'rel-label', r.label || '相关'));
        btn.appendChild(el('span', 'rel-name', otherName));
        btn.title = (r.label || '相关') + ' · ' + otherName;
        btn.addEventListener('click', function () {
          selectGraphEntity(otherId, { fromList: true });
        });
        list.appendChild(btn);
      });
      body.appendChild(list);
    }

    var chunkBox = el('div', 'ent-rels');
    if (appendGraphChunks(chunkBox, ent.chunks)) {
      body.appendChild(el('div', 'ent-sec-title', '原文出处'));
      body.appendChild(chunkBox);
    }
    openEntityCard();
    body.scrollTop = 0;
  }

  function showEdgeCard(rel) {
    var body = $('kbEntityBody');
    if (!body || !rel) { return; }
    S.graphSel = null;
    S.graphSelEdge = rel.id;
    graphDownloadHighlight();
    body.textContent = '';

    body.appendChild(el('div', 'ent-sec-title', '关系'));
    body.appendChild(el('h3', 'ent-name', rel.label || '相关'));
    var path = el('div', 'ent-edge-path');
    var srcBtn = el('button', 'ent-edge-node', graphEntityName(rel.source));
    srcBtn.type = 'button';
    srcBtn.addEventListener('click', function () { selectGraphEntity(rel.source); });
    var arrow = el('span', 'ent-edge-arrow', '—' + (rel.label || '相关') + '→');
    var tgtBtn = el('button', 'ent-edge-node', graphEntityName(rel.target));
    tgtBtn.type = 'button';
    tgtBtn.addEventListener('click', function () { selectGraphEntity(rel.target); });
    path.appendChild(srcBtn);
    path.appendChild(arrow);
    path.appendChild(tgtBtn);
    body.appendChild(path);

    if (rel.evidence) {
      body.appendChild(el('div', 'ent-sec-title', '原文依据'));
      body.appendChild(el('div', 'ent-evidence', rel.evidence));
    }
    var chunkBox = el('div', 'ent-rels');
    if (appendGraphChunks(chunkBox, rel.chunks)) {
      body.appendChild(el('div', 'ent-sec-title', '出处段落'));
      body.appendChild(chunkBox);
    }
    var acts = el('div', 'ent-actions');
    var askBtn = el('button', 'btn btn-main btn-sm', '就这条关系提问');
    askBtn.type = 'button';
    askBtn.addEventListener('click', function () {
      var sName = graphEntityName(rel.source);
      var tName = graphEntityName(rel.target);
      applyGraphFocus(sName + ' → ' + tName,
        ['知识图谱', rel.label || '关系', rel.evidence || '']);
    });
    acts.appendChild(askBtn);
    body.appendChild(acts);
    openEntityCard();
    body.scrollTop = 0;
  }

  function selectGraphEntity(id, opts) {
    opts = opts || {};
    var g = S.graph && S.graph.graph;
    if (!g) { return; }
    var ent = graphFindEntity(id);
    if (!ent) { return; }
    var idx = S.graphIndex ? S.graphIndex[id] : null;
    if (idx == null) {
      // 不在当前显示集合里：取消分类隐藏 / 退出 ego / 必要时切到全部视图
      if (S.graphEgo) {
        S.graphEgo = null;
        S.graphLayout = null;
      }
      S.graphHiddenTypes[graphTypeOf(ent.type)] = false;
      S.graphSel = id;
      S.graphSelEdge = null;
      var ctxNow = graphCtx();
      var visibleNow = ctxNow.entities.some(function (e) { return e.id === id; });
      if (!visibleNow && S.graphScope === 'core') {
        S.graphScope = 'all';
      }
      drawGraph();
      showEntityCard(ent);
      return;
    }
    if (S.graphSel === id && S.graphSelEdge == null && !opts.force && !opts.fromList) {
      clearGraphSelection();
      return;
    }
    graphDownloadHighlight();
    S.graphSel = id;
    S.graphSelEdge = null;
    S.graphHighlightIdx = idx;
    if (S.graphChart) {
      try {
        S.graphChart.dispatchAction({
          type: 'highlight', seriesIndex: 0, dataIndex: idx
        });
      } catch (e) { /* 忽略 */ }
    }
    showEntityCard(ent);
  }

  function enterGraphEgo(id) {
    if (!S.graph || !S.graph.graph) { return; }
    var ent = graphFindEntity(id);
    if (!ent) { return; }
    S.graphEgo = id;
    S.graphSel = id;
    S.graphSelEdge = null;
    S.graphLayout = null;
    drawGraph();
    showEntityCard(ent);
  }

  function exitGraphEgo() {
    if (!S.graphEgo) { return; }
    S.graphEgo = null;
    S.graphLayout = null;
    drawGraph();
  }

  function runGraphSearch(q) {
    var g = S.graph && S.graph.graph;
    var input = $('kbGraphSearch');
    if (!g || !q) { return; }
    var qq = q.toLowerCase();
    var hits = (g.entities || []).filter(function (e) {
      if (String(e.name || '').toLowerCase().indexOf(qq) >= 0) { return true; }
      return (e.aliases || []).some(function (a) {
        return String(a || '').toLowerCase().indexOf(qq) >= 0;
      });
    });
    if (!hits.length) {
      if (input) {
        input.classList.add('miss');
        input.title = '没有找到匹配的实体';
      }
      return;
    }
    if (input) {
      input.classList.remove('miss');
      input.title = '';
    }
    var pick = hits[0];
    var displayed = (S.graphDisplay && S.graphDisplay.entities) || [];
    for (var i = 0; i < hits.length; i++) {
      for (var j = 0; j < displayed.length; j++) {
        if (displayed[j].id === hits[i].id) {
          pick = hits[i];
          i = hits.length;
          break;
        }
      }
    }
    selectGraphEntity(pick.id, { force: true });
  }

  function onGraphSearch() {
    var input = $('kbGraphSearch');
    if (!input) { return; }
    input.classList.remove('miss');
    input.title = '';
    var q = String(input.value || '').trim();
    if (S.graphSearchTimer) {
      clearTimeout(S.graphSearchTimer);
      S.graphSearchTimer = null;
    }
    if (!q) { return; }
    S.graphSearchTimer = setTimeout(function () {
      S.graphSearchTimer = null;
      runGraphSearch(q);
    }, 180);
  }

  function ensureGraphChart() {
    if (S.graphChart) { return S.graphChart; }
    var target = $('kbGraph');
    if (!target || !window.echarts) { return null; }
    var chart = window.echarts.init(target, null, { renderer: 'canvas' });
    S.graphChart = chart;
    chart.on('click', function (p) {
      if (!p || !p.data) { return; }
      var d = p.data;
      if (p.dataType === 'edge' || d._edgeId) {
        var rel = graphFindRelation(d._edgeId);
        if (rel) { showEdgeCard(rel); }
        return;
      }
      if (d._nodeId) { selectGraphEntity(d._nodeId); }
    });
    chart.on('dblclick', function (p) {
      if (!p || !p.data || !p.data._nodeId) { return; }
      enterGraphEgo(p.data._nodeId);
    });
    if (chart.getZr()) {
      chart.getZr().on('click', function (ev) {
        if (!ev || ev.target) { return; }
        clearGraphSelection();
      });
    }
    return chart;
  }

  function renderGraphTools(ctx) {
    var g = S.graph && S.graph.graph;
    var legend = $('kbGraphLegend');
    if (legend) {
      legend.textContent = '';
      if (g) {
        var counts = {};
        (g.entities || []).forEach(function (e) {
          var cat = graphTypeOf(e.type);
          counts[cat] = (counts[cat] || 0) + 1;
        });
        GRAPH_CATS.forEach(function (cat) {
          var count = counts[cat.name] || 0;
          if (!count) { return; }
          var off = !!S.graphHiddenTypes[cat.name];
          var chip = el('button', 'legend-chip' + (off ? ' off' : ''));
          chip.type = 'button';
          chip.title = off ? '点击显示「' + cat.name + '」类实体' : '点击隐藏「' + cat.name + '」类实体';
          var dot = el('span', 'legend-dot');
          dot.style.background = cat.color;
          chip.appendChild(dot);
          chip.appendChild(document.createTextNode(cat.name + ' ' + count));
          chip.addEventListener('click', function () {
            S.graphHiddenTypes[cat.name] = !S.graphHiddenTypes[cat.name];
            drawGraph();
          });
          legend.appendChild(chip);
        });
      }
    }
    var scopeBtn = $('kbGraphScopeBtn');
    if (scopeBtn) {
      scopeBtn.classList.toggle('hide', !!S.graphEgo);
      scopeBtn.textContent = S.graphScope === 'core' ? '查看全部节点' : '只看核心视图';
      scopeBtn.title = S.graphScope === 'core'
        ? '当前为核心视图，点击切到全部节点'
        : '当前为全部节点，点击切回核心视图';
    }
    var backBtn = $('kbGraphBackBtn');
    if (backBtn) { backBtn.classList.toggle('hide', !S.graphEgo); }
    var regen = $('kbGraphRegenBtn');
    if (regen) {
      var busy = !!(S.doc && S.generatingGraphs[S.doc.id]) ||
        (S.graph && S.graph.status === 'running');
      regen.disabled = busy;
      regen.textContent = busy ? '生成中…' : '重新生成图谱';
    }
    var countEl = $('kbGraphCount');
    if (countEl) {
      var shown = ctx.entities.length;
      var shownRel = ctx.relations.length;
      var txt;
      if (S.graphEgo) {
        txt = '关联视图 ' + shown + ' 个节点 · ' + shownRel + ' 条关系';
      } else if (S.graphScope === 'core') {
        txt = '核心视图 ' + shown + ' / ' + ctx.totalEntities + ' 节点 · ' +
          shownRel + ' / ' + ctx.totalRelations + ' 条关系';
      } else {
        txt = '全部 ' + shown + ' / ' + ctx.totalEntities + ' 节点 · ' +
          shownRel + ' / ' + ctx.totalRelations + ' 条关系';
      }
      if (!shown) { txt = '当前筛选下没有可显示的实体'; }
      countEl.textContent = txt;
    }
  }

  function drawGraph() {
    var g = S.graph && S.graph.graph;
    if (!g) { return; }
    if (!window.echarts) {
      showMaskMsg('图表组件没有加载，图谱暂时无法显示', '');
      return;
    }
    var box = $('kbMapBox');
    var target = $('kbGraph');
    if (!box || !target || !box.clientWidth) { return; }

    S.style = readMapStyle();
    syncStyleUI();
    if (box.className && box.className.indexOf('map-box') >= 0) {
      box.setAttribute('data-map-style', S.style);
    }
    var W = box.clientWidth;
    var H = box.clientHeight || 420;
    var ctx = graphCtx();
    renderGraphTools(ctx);

    var layoutKey = [
      (S.doc && S.doc.id) || '', S.graph.updatedAt || '', ctx.layoutKind,
      S.graphEgo || '', S.graphScope, S.graphSeed, W, H
    ].join('|');
    if (!S.graphLayout || S.graphLayout.key !== layoutKey) {
      S.graphLayout = {
        key: layoutKey,
        layout: computeGraphLayout(ctx.layoutEntities, ctx.layoutRelations, W, H, S.graphSeed)
      };
    }
    var layout = S.graphLayout.layout;
    var chart = ensureGraphChart();
    if (!chart) { return; }

    var dark = isDarkTheme();
    var family = '"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif';
    var ink = tb('--tb-ink', dark ? '#e8edf7' : '#1e293b');
    var cardBg = tb('--tb-card', dark ? '#111827' : '#ffffff');
    var tipBg = tb('--tb-tip-bg', dark ? '#1e293b' : '#ffffff');
    var tipLine = tb('--tb-tip-line', dark ? '#334155' : '#dbe2f0');
    var labelBg = dark ? 'rgba(9,14,26,.88)' : 'rgba(255,255,255,.93)';
    var edgeColor = dark ? 'rgba(148,163,184,.9)' : 'rgba(100,116,139,.85)';
    var ringColor = dark ? '#f8fafc' : '#0f172a';
    var nodeShadow = dark ? 'rgba(0,0,0,.55)' : 'rgba(15,23,42,.22)';

    var nodes = [];
    var nodeIndex = {};
    ctx.entities.forEach(function (e) {
      var pos = layout.pos[e.id];
      if (!pos) { return; }
      var cat = graphTypeOf(e.type);
      var color = graphColorOf(cat);
      var labeled = !!layout.topLabels[e.id];
      nodeIndex[e.id] = nodes.length;
      nodes.push({
        id: e.id,
        name: e.name,
        x: pos.x,
        y: pos.y,
        symbolSize: (layout.radius[e.id] || 10) * 2,
        itemStyle: {
          color: color,
          borderColor: cardBg,
          borderWidth: 2,
          shadowBlur: 8,
          shadowColor: nodeShadow
        },
        label: {
          show: labeled,
          formatter: graphShort(e.name),
          position: 'bottom',
          distance: 5,
          fontSize: 12,
          fontFamily: family,
          color: ink,
          backgroundColor: labelBg,
          borderColor: color,
          borderWidth: 1,
          borderRadius: 6,
          padding: [2, 5]
        },
        _nodeId: e.id,
        _type: cat,
        _imp: Number(e.importance) || 3,
        _desc: e.desc || '',
        _alias: e.aliases || []
      });
    });
    var links = [];
    ctx.relations.forEach(function (r) {
      if (nodeIndex[r.source] == null || nodeIndex[r.target] == null) { return; }
      links.push({
        source: r.source,
        target: r.target,
        value: Number(r.weight) || 1,
        _edgeId: r.id,
        _label: r.label || '',
        _evidence: r.evidence || '',
        lineStyle: {
          color: edgeColor,
          width: Math.min(2.2, 1.2 + (Number(r.weight) || 1) * 0.25),
          opacity: 0.35,
          curveness: 0.15
        }
      });
    });

    var option = {
      backgroundColor: 'transparent',
      animationDuration: 420,
      animationDurationUpdate: 0,
      tooltip: {
        trigger: 'item',
        confine: true,
        renderMode: 'richText',
        backgroundColor: tipBg,
        borderColor: tipLine,
        textStyle: { color: ink, fontSize: 12.5, fontFamily: family },
        formatter: function (p) {
          if (!p) { return ''; }
          var d = p.data || {};
          if (p.dataType === 'edge' || d._edgeId) {
            return (d._label || '关系') + (d._evidence ? '\n' + d._evidence : '');
          }
          var lines = [String(p.name || d.name || '')];
          var meta = [];
          if (d._type) { meta.push(d._type); }
          if (d._imp) { meta.push('重要度 ' + d._imp + '/5'); }
          if (meta.length) { lines.push(meta.join(' · ')); }
          if (d._alias && d._alias.length) { lines.push('别名：' + d._alias.join('、')); }
          if (d._desc) { lines.push(d._desc); }
          return lines.join('\n');
        }
      },
      series: [{
        type: 'graph',
        layout: 'none',
        roam: true,
        draggable: false,
        zoom: 1,
        scaleLimit: { min: 0.4, max: 3 },
        data: nodes,
        links: links,
        edgeSymbol: ['none', 'arrow'],
        edgeSymbolSize: [0, 6],
        edgeLabel: {
          show: false,
          formatter: function (p) { return (p && p.data && p.data._label) || ''; },
          fontSize: 11,
          fontFamily: family,
          color: ink,
          backgroundColor: tipBg,
          borderColor: tipLine,
          borderWidth: 1,
          borderRadius: 4,
          padding: [2, 5]
        },
        labelLayout: { hideOverlap: true },
        emphasis: {
          focus: 'adjacency',
          scale: 1.15,
          label: {
            show: true,
            fontWeight: 700,
            color: ink,
            backgroundColor: labelBg,
            borderColor: ink,
            borderWidth: 1,
            borderRadius: 6,
            padding: [2, 5]
          },
          itemStyle: { borderColor: ringColor, borderWidth: 3, shadowBlur: 16 },
          lineStyle: { width: 2.2, opacity: 0.95 },
          edgeLabel: { show: true, opacity: 1 }
        },
        blur: {
          itemStyle: { opacity: 0.16 },
          label: { show: false },
          lineStyle: { opacity: 0.07 },
          edgeLabel: { show: false }
        }
      }]
    };

    S.graphIndex = nodeIndex;
    S.graphDisplay = { entities: ctx.entities, relations: ctx.relations };
    S.graphHighlightIdx = -1;
    try { chart.resize(); } catch (e) { /* 忽略 */ }
    try { chart.setOption(option, true); } catch (e) { /* 忽略 */ }

    if (S.graphSel && nodeIndex[S.graphSel] == null) {
      S.graphSel = null;
      closeEntityCard();
    }
    if (S.graphSelEdge) {
      var still = ctx.relations.some(function (r) { return r.id === S.graphSelEdge; });
      if (!still) {
        S.graphSelEdge = null;
        closeEntityCard();
      }
    }
    if (S.graphSel && nodeIndex[S.graphSel] != null) {
      S.graphHighlightIdx = nodeIndex[S.graphSel];
      try {
        chart.dispatchAction({
          type: 'highlight', seriesIndex: 0, dataIndex: S.graphHighlightIdx
        });
      } catch (e) { /* 忽略 */ }
    } else if (S.graphSelEdge) {
      var selectedRel = graphFindRelation(S.graphSelEdge);
      if (selectedRel) { showEdgeCard(selectedRel); }
    }
    hideMask();
  }

  function resetGraphViewState() {
    if (S.graphPollTimer) {
      clearTimeout(S.graphPollTimer);
      S.graphPollTimer = null;
    }
    if (S.graphSearchTimer) {
      clearTimeout(S.graphSearchTimer);
      S.graphSearchTimer = null;
    }
    S.graphLayout = null;
    S.graphCore = null;
    S.graphSel = null;
    S.graphSelEdge = null;
    S.graphEgo = null;
    S.graphHiddenTypes = {};
    S.graphSeed = 1;
    S.graphIndex = {};
    S.graphDisplay = null;
    S.graphHighlightIdx = -1;
    closeEntityCard();
    var search = $('kbGraphSearch');
    if (search) {
      search.value = '';
      search.classList.remove('miss');
      search.title = '';
    }
  }

  function resetGraphState(docId) {
    resetGraphViewState();
    S.graph = {
      docId: docId || '', loaded: false, loading: false, hasGraph: false,
      graph: null, status: 'none', error: '',
      stats: { entityCount: 0, relationCount: 0, truncated: false },
      updatedAt: '', model: ''
    };
    if (S.graphChart) {
      try { S.graphChart.clear(); } catch (e) { /* 忽略 */ }
    }
  }

  function initGraphFromDoc(doc) {
    if (!doc) { return; }
    resetGraphState(doc.id);
    S.graph.status = doc.graphStatus || 'none';
    S.graph.error = doc.graphError || '';
    S.graph.hasGraph = !!doc.hasGraph;
    S.graph.stats = doc.graphStats ||
      { entityCount: 0, relationCount: 0, truncated: false };
    S.graph.updatedAt = doc.graphUpdatedAt || '';
    S.graph.model = doc.graphModel || '';
  }

  function syncGraphDocMeta() {
    if (!S.doc || !S.graph) { return; }
    S.doc.hasGraph = !!S.graph.graph;
    if (S.graph.hasGraph && !S.graph.loaded && !S.graph.graph) {
      S.doc.hasGraph = true;
    }
    S.doc.graphStatus = S.graph.status || 'none';
    S.doc.graphError = S.graph.error || '';
    S.doc.graphStats = S.graph.stats ||
      { entityCount: 0, relationCount: 0, truncated: false };
    S.doc.graphUpdatedAt = S.graph.updatedAt || '';
    S.doc.graphModel = S.graph.model || '';
  }

  function applyGraphData(data, opts) {
    opts = opts || {};
    if (!S.graph) { resetGraphState(S.doc ? S.doc.id : ''); }
    var prevStatus = S.graph.status;
    var payload = (data && data.graph && typeof data.graph === 'object') ? data.graph : null;
    var status = (data && data.graphStatus) || (payload ? 'ok' : 'none');
    S.graph.graph = payload;
    S.graph.status = status;
    S.graph.error = (data && data.graphError) || '';
    S.graph.hasGraph = payload ? true : !!((data && data.hasGraph));
    var stats = (data && data.graphStats) || (data && data.stats) || {};
    if (payload) {
      var gs = payload.stats || {};
      stats = {
        entityCount: (payload.entities || []).length,
        relationCount: (payload.relations || []).length,
        truncated: !!(gs.truncated || stats.truncated)
      };
    } else {
      stats = {
        entityCount: Number(stats.entityCount) || 0,
        relationCount: Number(stats.relationCount) || 0,
        truncated: !!stats.truncated
      };
    }
    S.graph.stats = stats;
    S.graph.updatedAt = (data && (data.graphUpdatedAt || data.updatedAt)) || '';
    S.graph.model = (data && (data.graphModel || data.model)) || '';
    if (!opts.keepLayout || !payload) { S.graphLayout = null; }
    S.graphCore = null;
    if (!opts.keepSelection || !payload) {
      S.graphSel = null;
      S.graphSelEdge = null;
      S.graphEgo = null;
      S.graphHiddenTypes = {};
      S.graphIndex = {};
      S.graphDisplay = null;
      S.graphHighlightIdx = -1;
      closeEntityCard();
    }
    syncGraphDocMeta();
    return prevStatus;
  }

  function scheduleGraphPoll(docId) {
    if (S.graphPollTimer) {
      clearTimeout(S.graphPollTimer);
      S.graphPollTimer = null;
    }
    S.graphPollTimer = setTimeout(function () {
      S.graphPollTimer = null;
      if (!S.doc || S.doc.id !== docId) { return; }
      if (S.generatingGraphs[docId]) { return; }
      loadGraph(true);
    }, 3000);
  }

  function loadGraph(force) {
    if (!S.doc) { return; }
    var docId = S.doc.id;
    if (!S.graph || S.graph.docId !== docId) {
      initGraphFromDoc(S.doc);
    }
    if (S.graph.loading) { return; }
    if (!force && S.graph.loaded) {
      if (S.view === 'graph') { renderGraphView(); }
      return;
    }
    S.graph.loading = true;
    if (S.view === 'graph') { renderGraphView(); }
    api('/kb/api/docs/' + encodeURIComponent(docId) + '/graph').then(function (data) {
      if (!S.doc || S.doc.id !== docId) { return; }
      S.graph.loading = false;
      S.graph.loaded = true;
      var prev = applyGraphData(data, { keepLayout: true, keepSelection: true });
      if (S.graphPollTimer) {
        clearTimeout(S.graphPollTimer);
        S.graphPollTimer = null;
      }
      renderHeader();
      if (S.view === 'graph') { renderGraphView(); }
      if (S.graph.status === 'running' && !S.generatingGraphs[docId]) {
        scheduleGraphPoll(docId);
      } else if (prev === 'running' && S.graph.status !== 'running') {
        refreshDocs(true);
      }
    }).catch(function (err) {
      if (!S.doc || S.doc.id !== docId) { return; }
      S.graph.loading = false;
      S.graph.loaded = true;
      if (!S.graph.graph) { S.graph.status = 'failed'; }
      S.graph.error = errMsg(err);
      syncGraphDocMeta();
      renderHeader();
      if (S.view === 'graph') { renderGraphView(); }
      toast('读取图谱失败：' + errMsg(err), true);
    });
  }

  function generateGraph() {
    if (!S.doc) { return; }
    var docId = S.doc.id;
    if (S.generatingGraphs[docId]) { return; }
    if (!S.graph || S.graph.docId !== docId) { initGraphFromDoc(S.doc); }
    S.generatingGraphs[docId] = true;
    S.graph.status = 'running';
    S.graph.error = '';
    syncGraphDocMeta();
    renderHeader();
    renderGraphView();
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/graph', {}).then(function (data) {
      delete S.generatingGraphs[docId];
      if (!S.doc || S.doc.id !== docId) { return; }
      S.graph.docId = docId;
      S.graph.loaded = true;
      S.graph.loading = false;
      applyGraphData(data, { keepLayout: false, keepSelection: false });
      renderHeader();
      renderGraphView();
      refreshDocs(true);
      var st = S.graph.stats || {};
      toast('知识图谱已生成：' + (st.entityCount || 0) + ' 个实体 · ' +
        (st.relationCount || 0) + ' 条关系' +
        (st.truncated ? '（文档较长，只抽取了主要部分）' : ''));
    }).catch(function (err) {
      delete S.generatingGraphs[docId];
      if (!S.doc || S.doc.id !== docId) { return; }
      S.graph.status = 'failed';
      S.graph.error = errMsg(err);
      syncGraphDocMeta();
      renderHeader();
      renderGraphView();
      toast('生成图谱失败：' + errMsg(err), true);
    });
  }

  function applyPanel() {
    var panel = S.view === 'graph' ? 'graph' : 'map';
    var card = $('kbMapCard');
    if (card) { card.classList.toggle('graph-view', panel === 'graph'); }
    var mapEl = $('kbMap');
    var graphEl = $('kbGraph');
    if (mapEl) { mapEl.classList.toggle('hide', panel === 'graph'); }
    if (graphEl) { graphEl.classList.toggle('hide', panel !== 'graph'); }
    var box = $('kbMapBox');
    if (box) { box.classList.toggle('graph-mode', panel === 'graph'); }
    var tools = $('kbGraphTools');
    if (tools) {
      tools.classList.toggle('hide', !(panel === 'graph' && S.graph && S.graph.graph));
    }
    var hint = $('kbMapHint');
    if (hint) { hint.textContent = panel === 'graph' ? GRAPH_HINT : MAP_HINT; }
    var segMap = $('kbSegMap');
    var segGraph = $('kbSegGraph');
    if (segMap) {
      segMap.classList.toggle('on', panel === 'map');
      segMap.setAttribute('aria-selected', panel === 'map' ? 'true' : 'false');
    }
    if (segGraph) {
      segGraph.classList.toggle('on', panel === 'graph');
      segGraph.setAttribute('aria-selected', panel === 'graph' ? 'true' : 'false');
    }
    var fullBtn = $('kbMapFullBtn');
    if (fullBtn) {
      fullBtn.title = panel === 'graph' ? '全屏查看图谱' : '全屏查看导图';
    }
  }

  function renderGraphView() {
    if (!S.doc) { return; }
    var docId = S.doc.id;
    if (!S.graph || S.graph.docId !== docId) {
      initGraphFromDoc(S.doc);
    }
    applyPanel();
    if (S.view !== 'graph') { return; }
    var errBox = $('kbMapError');
    var payload = S.graph.graph;
    var status = S.graph.status;
    var generating = !!S.generatingGraphs[docId];
    if (errBox) {
      if (payload && status === 'failed' && S.graph.error) {
        errBox.textContent = '更新图谱失败：' + S.graph.error;
        errBox.classList.remove('hide');
      } else {
        errBox.classList.add('hide');
        errBox.textContent = '';
      }
    }
    if (S.graph.loading && !generating) {
      showMaskSpin('正在加载知识图谱…');
      return;
    }
    if (generating || status === 'running') {
      var regenBtn = $('kbGraphRegenBtn');
      if (regenBtn) {
        regenBtn.disabled = true;
        regenBtn.textContent = '生成中…';
      }
      showMaskSpin('正在抽取知识图谱（长文档会分段抽取，请稍等）…');
      return;
    }
    if (payload) {
      drawGraph();
      return;
    }
    if (S.graphChart) {
      try { S.graphChart.clear(); } catch (e) { /* 忽略 */ }
    }
    S.graphIndex = {};
    S.graphDisplay = null;
    S.graphLayout = null;
    var legend = $('kbGraphLegend');
    if (legend) { legend.textContent = ''; }
    var countEl = $('kbGraphCount');
    if (countEl) { countEl.textContent = ''; }
    if (status === 'failed') {
      showMaskMsg('图谱生成失败：' + (S.graph.error || '未知原因'), '重试生成');
    } else {
      showMaskMsg('这份文档还没有知识图谱，AI 会从正文抽取实体与关系并排布成图', '生成图谱');
    }
  }

  function switchView(view) {
    var dv = $('kbDocView');
    if (!dv) { return; }
    var v = (view === 'graph' || view === 'chat') ? view : 'map';
    S.view = v;
    var isChat = v === 'chat';
    dv.classList.remove('mob-map', 'mob-chat');
    dv.classList.add(isChat ? 'mob-chat' : 'mob-map');
    var tm = $('kbTabMap');
    var tg = $('kbTabGraph');
    var tc = $('kbTabChat');
    if (tm) {
      tm.classList.toggle('on', v === 'map');
      tm.setAttribute('aria-selected', v === 'map' ? 'true' : 'false');
    }
    if (tg) {
      tg.classList.toggle('on', v === 'graph');
      tg.setAttribute('aria-selected', v === 'graph' ? 'true' : 'false');
    }
    if (tc) {
      tc.classList.toggle('on', v === 'chat');
      tc.setAttribute('aria-selected', v === 'chat' ? 'true' : 'false');
    }
    applyPanel();
    if (v === 'graph') {
      loadGraph(false);
      renderGraphView();
      resizeChartSoon();
    } else if (v === 'map') {
      renderMap();
      resizeChartSoon();
    }
  }

  /* ---------------- 文档头 / 按钮 ---------------- */
  function docEmbedState() {
    var d = S.doc;
    var st = S.status || {};
    var base = { label: '', cls: '', note: '', stale: false };
    if (!d) { return base; }
    var stale = !!(d.embedModel && st.embedReady &&
      (d.embedModel !== st.embedModel || (d.embedDim && d.embedDim !== st.embedDim)));
    if (stale) {
      return { label: '向量模型已更换，需重建', cls: 'warn', note: '当前模型：' + (st.embedModel || ''), stale: true };
    }
    if (d.embedStatus === 'ok') { return { label: '向量就绪', cls: 'ok', note: '', stale: false }; }
    if (d.embedStatus === 'partial') { return { label: '向量部分就绪', cls: 'warn', note: d.embedError || '', stale: false }; }
    if (d.embedStatus === 'failed') { return { label: '向量生成失败', cls: 'err', note: d.embedError || '', stale: false }; }
    if (d.embedStatus === 'skipped') { return { label: '未生成向量', cls: 'warn', note: d.embedError || '', stale: false }; }
    return { label: '未生成向量', cls: 'warn', note: d.embedError || '', stale: false };
  }

  function renderModeNote(lastMode, lastDegraded) {
    var el = $('kbModeNote');
    if (!el) { return; }
    var st = S.status || {};
    var d = S.doc;
    var text = '';
    if (lastMode === 'hybrid') {
      text = '混合检索：关键词 + 语义';
    } else if (lastMode === 'bm25') {
      text = '仅关键词检索' + (lastDegraded ? '：' + lastDegraded : '');
    } else if (!st.embedReady) {
      text = '仅关键词检索：' + (st.embedMissingHint || '未配置向量模型');
    } else if (!d) {
      text = '混合检索：关键词 + 语义';
    } else {
      var es = docEmbedState();
      if (es.cls === 'ok') { text = '混合检索：关键词 + 语义'; }
      else { text = '仅关键词检索：' + (es.note || es.label); }
    }
    el.textContent = text;
    el.title = text;
  }

  function updateDocButtons() {
    var d = S.doc;
    if (!d) { return; }
    var st = S.status || {};

    var regen = $('kbRegenBtn');
    if (regen) {
      var busy = S.mapping || d.mapStatus === 'running';
      regen.disabled = busy;
      var hasNodes = !!(d.nodes && d.nodes.length);
      regen.textContent = busy ? '生成中…' : ((d.hasMap || hasNodes) ? '重新生成导图' : '生成导图');
    }

    var reindex = $('kbReindexBtn');
    if (reindex) {
      var es = docEmbedState();
      var needReindex = !!st.embedReady && (d.embedStatus !== 'ok' || es.stale);
      if (needReindex) {
        reindex.classList.remove('hide');
        reindex.disabled = S.reindexing || S.mapping;
        reindex.textContent = S.reindexing ? '正在重建向量…' : '重建向量';
      } else {
        reindex.classList.add('hide');
      }
    }

    var saveBtn = $('kbSaveMapBtn');
    var savedLink = $('kbSavedLink');
    if (saveBtn && savedLink) {
      if (d.mapSavedRecord) {
        saveBtn.classList.add('hide');
        savedLink.classList.remove('hide');
      } else {
        savedLink.classList.add('hide');
        saveBtn.classList.remove('hide');
        var hasMapNodes = !!(d.nodes && d.nodes.length);
        saveBtn.disabled = !hasMapNodes || S.mapping || S.savingMap || d.mapStatus === 'running';
        saveBtn.textContent = S.savingMap ? '保存中…' : '存到我的导图';
      }
    }

    var clearBtn = $('kbClearChatBtn');
    if (clearBtn) { clearBtn.disabled = !S.messages.length; }
  }

  function renderHeader() {
    var d = S.doc;
    if (!d) { return; }
    $('kbDocTitle').textContent = d.title || d.filename || '未命名文档';
    $('kbDocExt').textContent = String(d.ext || '').replace('.', '').toUpperCase() || 'DOC';

    var meta = [];
    if (d.filename) { meta.push(d.filename); }
    meta.push((d.charCount || 0) + ' 字');
    meta.push((d.chunkCount || 0) + ' 段');
    if (d.createdAt) { meta.push('上传于 ' + fmtTime(d.createdAt)); }
    $('kbDocMeta').textContent = meta.join(' · ');

    var badges = $('kbDocBadges');
    badges.textContent = '';
    if (d.truncated) {
      badges.appendChild(badge('文档较长，仅保留前 ' + (d.charCount || 0) + ' 字', 'warn'));
    }
    var es = docEmbedState();
    if (es.label) {
      var eb = badge(es.label, es.cls);
      if (es.note) { eb.title = es.note; }
      badges.appendChild(eb);
    }
    var mapLabel = '';
    var mapCls = '';
    if (d.mapStatus === 'ok' && d.hasMap) {
      mapLabel = '导图 ' + (d.mapNodes || 0) + ' 节点';
      mapCls = 'ok';
    } else if (d.mapStatus === 'running' || (d.mapStatus === 'pending' && S.mapping)) {
      mapLabel = '导图生成中';
      mapCls = 'warn';
    } else if (d.mapStatus === 'failed') {
      mapLabel = '导图生成失败';
      mapCls = 'err';
    } else if (d.hasMap) {
      mapLabel = '导图 ' + (d.mapNodes || 0) + ' 节点';
      mapCls = 'ok';
    }
    if (mapLabel) {
      var mb = badge(mapLabel, mapCls);
      if (d.mapError) { mb.title = d.mapError; }
      badges.appendChild(mb);
    }

    var gLabel = '';
    var gCls = '';
    var gStats = d.graphStats || {};
    if (S.generatingGraphs[d.id] || d.graphStatus === 'running') {
      gLabel = '图谱生成中';
      gCls = 'warn';
    } else if (d.graphStatus === 'failed') {
      gLabel = '图谱生成失败';
      gCls = 'err';
    } else if (d.hasGraph) {
      gLabel = '图谱 ' + (gStats.entityCount || 0) + ' 实体 · ' +
        (gStats.relationCount || 0) + ' 关系';
      gCls = 'ok';
    }
    if (gLabel) {
      var gb = badge(gLabel, gCls);
      if (d.graphError) { gb.title = d.graphError; }
      badges.appendChild(gb);
    }

    updateDocButtons();
    renderModeNote();
  }

  /* ---------------- 消息 ---------------- */
  function scrollMsgs() {
    var box = $('kbMsgs');
    if (box) { box.scrollTop = box.scrollHeight; }
  }

  function renderAnswer(container, text, citations) {
    var known = {};
    (citations || []).forEach(function (src) { known[String(src.n)] = true; });
    var str = String(text || '');
    var re = /\[(\d{1,3})\]/g;
    var last = 0;
    var m;
    while ((m = re.exec(str)) !== null) {
      if (m.index > last) {
        container.appendChild(document.createTextNode(str.slice(last, m.index)));
      }
      var n = m[1];
      if (known[n]) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cite-btn';
        btn.setAttribute('data-n', n);
        btn.setAttribute('aria-expanded', 'false');
        btn.title = '查看原文出处';
        btn.textContent = '[' + n + ']';
        container.appendChild(btn);
      } else {
        container.appendChild(document.createTextNode(m[0]));
      }
      last = m.index + m[0].length;
    }
    if (last < str.length) {
      container.appendChild(document.createTextNode(str.slice(last)));
    }
    if (!str.trim()) {
      container.appendChild(document.createTextNode('（没有回答内容）'));
    }
  }

  function renderMessage(msg) {
    var wrap = document.createElement('div');
    var isBot = msg.role === 'assistant';
    wrap.className = 'msg ' + (isBot ? 'bot' : 'user');

    var bubble = document.createElement('div');
    bubble.className = 'bubble';

    if (msg.pending) {
      wrap.className += ' pending';
      bubble.textContent = msg.content || '正在检索原文并思考…';
      wrap.appendChild(bubble);
      return wrap;
    }

    if (isBot) {
      renderAnswer(bubble, msg.content || '', msg.citations || []);
    } else {
      bubble.textContent = msg.content || '';
    }
    wrap.appendChild(bubble);

    if (!isBot && msg.focus && msg.focus.length) {
      var fc = document.createElement('div');
      fc.className = 'msg-focus';
      fc.textContent = '聚焦：' + focusLabel(msg.focus[0]);
      fc.title = fc.textContent;
      wrap.appendChild(fc);
    }

    if (isBot) {
      var meta = document.createElement('div');
      meta.className = 'msg-meta';
      if (msg.mode) {
        meta.appendChild(badge(msg.mode === 'hybrid' ? '混合检索' : '仅关键词检索',
          msg.mode === 'hybrid' ? 'acc' : 'warn'));
      }
      var cites = msg.citations || [];
      if (!cites.length) {
        var warn = document.createElement('span');
        warn.className = 'warn-note';
        warn.textContent = '回答未标注出处，请核对原文';
        meta.appendChild(warn);
      }
      if (meta.childNodes.length) { wrap.appendChild(meta); }

      if (cites.length) {
        var cards = document.createElement('div');
        cards.className = 'cite-cards';
        cards.style.display = 'flex';
        cards.style.flexDirection = 'column';
        cards.style.gap = '6px';
        cites.forEach(function (src) {
          var card = document.createElement('div');
          card.className = 'cite-card hide';
          card.setAttribute('data-n', String(src.n));
          var head = document.createElement('div');
          head.className = 'cite-card-head';
          head.textContent = '[' + src.n + '] ' + ((src.heading || '正文') +
            ' · 第 ' + ((Number(src.seq) || 0) + 1) + ' 段');
          var body = document.createElement('div');
          body.textContent = src.text || '';
          card.appendChild(head);
          card.appendChild(body);
          cards.appendChild(card);
        });
        var btns = bubble.querySelectorAll('.cite-btn');
        Array.prototype.forEach.call(btns, function (btn) {
          btn.addEventListener('click', function () {
            var n = btn.getAttribute('data-n');
            var target = null;
            Array.prototype.forEach.call(cards.children, function (card) {
              if (card.getAttribute('data-n') === n) { target = card; }
            });
            if (!target) { return; }
            var willShow = target.classList.contains('hide');
            target.classList.toggle('hide');
            btn.setAttribute('aria-expanded', willShow ? 'true' : 'false');
          });
        });
        wrap.appendChild(cards);
      }
    }
    return wrap;
  }

  function renderMessages() {
    var box = $('kbMsgs');
    if (!box) { return; }
    box.textContent = '';
    if (!S.messages.length) {
      var empty = document.createElement('div');
      empty.className = 'msgs-empty';
      empty.textContent = '还没有提问。在导图上单击节点可以聚焦到某个分支，再在下面输入问题。';
      box.appendChild(empty);
    } else {
      S.messages.forEach(function (msg) { box.appendChild(renderMessage(msg)); });
    }
    scrollMsgs();
  }

  function setAskBusy(busy) {
    var btn = $('kbAskBtn');
    if (!btn) { return; }
    btn.disabled = busy || !S.doc;
    btn.textContent = busy ? '思考中…' : '提问';
  }

  /* ---------------- 文档视图 ---------------- */
  function renderDoc() {
    if (!S.doc) { clearDocView(); return; }
    $('kbEmpty').classList.add('hide');
    $('kbDocView').classList.remove('hide');
    renderHeader();
    applyPanel();
    if (S.view === 'graph') {
      loadGraph(false);
      renderGraphView();
    } else {
      renderMap();
    }
    renderMessages();
    updateFocusUI();
    setAskBusy(S.asking);
  }

  function clearDocView() {
    stopPoll();
    if (isFull()) { setFull(false); }
    S.doc = null;
    S.messages = [];
    S.focus = null;
    S.tree = null;
    disposeChart();
    resetGraphState(null);
    if (S.graphChart) {
      try { S.graphChart.dispose(); } catch (e) { /* 忽略 */ }
      S.graphChart = null;
    }
    $('kbDocView').classList.add('hide');
    $('kbEmpty').classList.remove('hide');
    renderDocs();
  }

  function stopPoll() {
    if (S.pollTimer) {
      clearTimeout(S.pollTimer);
      S.pollTimer = null;
    }
  }

  function startPolling() {
    stopPoll();
    var docId = S.doc && S.doc.id;
    if (!docId) { return; }
    S.pollTimer = setTimeout(function () {
      S.pollTimer = null;
      if (!S.doc || S.doc.id !== docId) { return; }
      api('/kb/api/docs/' + encodeURIComponent(docId)).then(function (data) {
        if (!S.doc || S.doc.id !== docId) { return; }
        S.doc = data.doc;
        S.tree = null;
        if (S.doc.nodes && S.doc.nodes.length) { ensureTree(S.doc.nodes); }
        renderDoc();
        if (S.doc.mapStatus === 'running' || S.doc.mapStatus === 'pending') {
          startPolling();
        } else {
          refreshDocs(true);
        }
      }).catch(function () {
        if (S.doc && S.doc.id === docId) { startPolling(); }
      });
    }, 3000);
  }

  function selectDoc(docId, opts) {
    opts = opts || {};
    S.loadToken += 1;
    var token = S.loadToken;
    stopPoll();
    resetGraphState(null);
    S.focus = null;
    api('/kb/api/docs/' + encodeURIComponent(docId)).then(function (data) {
      if (token !== S.loadToken) { return null; }
      S.doc = data.doc;
      S.tree = null;
      S.messages = [];
      ensureTree(S.doc.nodes || []);
      return api('/kb/api/docs/' + encodeURIComponent(docId) + '/messages').then(function (mdata) {
        if (token !== S.loadToken) { return; }
        S.messages = (mdata && mdata.messages) || [];
        renderDocs();
        renderDoc();
        if (opts.autoMap && S.doc.mapStatus === 'pending' &&
            !(S.doc.nodes && S.doc.nodes.length)) {
          generateMap();
        } else if (S.doc.mapStatus === 'running') {
          startPolling();
        }
      });
    }).catch(function (err) {
      if (token === S.loadToken) { toast(errMsg(err), true); }
    });
  }

  /* ---------------- 上传 ---------------- */
  function showUploadMsg(text, isErr) {
    var el = $('kbUploadMsg');
    if (!el) { return; }
    el.textContent = text;
    el.className = 'upload-msg' + (isErr ? ' err' : '');
  }

  function hideUploadMsg() {
    var el = $('kbUploadMsg');
    if (el) { el.classList.add('hide'); }
  }

  function uploadFile(file) {
    if (!file || S.uploading) { return; }
    var name = String(file.name || '');
    var dot = name.lastIndexOf('.');
    var ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
    if (['.txt', '.md', '.markdown', '.html', '.htm', '.pdf', '.docx', '.xlsx', '.xls'].indexOf(ext) < 0) {
      showUploadMsg('暂不支持这种文件格式，请上传 txt / md / markdown / html / pdf / docx / xlsx。', true);
      return;
    }
    var maxMb = (S.status && S.status.uploadMb) || 30;
    if (file.size > maxMb * 1024 * 1024) {
      showUploadMsg('文件太大了，最多 ' + maxMb + ' MB。', true);
      return;
    }
    S.uploading = true;
    $('kbDrop').classList.add('busy');
    showUploadMsg('正在解析、切分并建立索引…', false);
    var fd = new FormData();
    fd.append('file', file);
    api('/kb/api/docs', { method: 'POST', body: fd }).then(function (data) {
      S.uploading = false;
      $('kbDrop').classList.remove('busy');
      showUploadMsg('上传成功，正在生成导图…', false);
      var docId = data.doc.id;
      return refreshDocs(true).then(function () {
        selectDoc(docId, { autoMap: true });
        setTimeout(function () {
          var el = $('kbUploadMsg');
          if (el && el.textContent.indexOf('上传成功') === 0) { hideUploadMsg(); }
        }, 4000);
      });
    }).catch(function (err) {
      S.uploading = false;
      $('kbDrop').classList.remove('busy');
      showUploadMsg(errMsg(err), true);
    });
  }

  /* ---------------- 导图生成 / 重建向量 / 保存 / 删除 / 清空 ---------------- */
  function generateMap() {
    if (!S.doc || S.mapping) { return; }
    var docId = S.doc.id;
    S.mapping = true;
    S.doc.mapStatus = 'running';
    S.doc.mapError = '';
    renderHeader();
    renderMap();
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/map', {}).then(function (data) {
      if (!S.doc || S.doc.id !== docId) { S.mapping = false; return; }
      S.mapping = false;
      S.doc.nodes = data.nodes || [];
      S.doc.mapTitle = data.title || '';
      S.doc.hasMap = true;
      S.doc.mapStatus = 'ok';
      S.doc.mapError = '';
      S.doc.mapNodes = data.nodeCount || countNodes(data.nodes);
      S.doc.mapModel = data.model || '';
      S.doc.mapSavedRecord = 0;
      S.tree = null;
      S.focus = null;
      ensureTree(S.doc.nodes);
      updateFocusUI();
      renderHeader();
      renderMap();
      setAskBusy(S.asking);
      refreshDocs(true);
    }).catch(function (err) {
      S.mapping = false;
      if (S.doc && S.doc.id === docId) {
        S.doc.mapStatus = 'failed';
        S.doc.mapError = errMsg(err);
        renderHeader();
        renderMap();
      }
      toast('生成导图失败：' + errMsg(err), true);
    });
  }

  function reindexDoc() {
    if (!S.doc || S.reindexing) { return; }
    var docId = S.doc.id;
    S.reindexing = true;
    updateDocButtons();
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/reindex', {}).then(function (data) {
      S.reindexing = false;
      if (!S.doc || S.doc.id !== docId) { return; }
      S.doc.embedStatus = data.embedStatus;
      S.doc.embedError = data.embedError || '';
      S.doc.embedModel = data.embedModel || '';
      S.doc.embedDim = data.embedDim || 0;
      renderHeader();
      renderModeNote();
      if (data.embedStatus === 'ok') {
        toast('向量已重建（' + (data.embedded || 0) + ' / ' + (data.total || 0) + ' 段）');
      } else {
        toast('向量重建结果：' + (data.embedError || data.embedStatus || '未完成'), true);
      }
      refreshDocs(true);
    }).catch(function (err) {
      S.reindexing = false;
      updateDocButtons();
      toast('重建向量失败：' + errMsg(err), true);
    });
  }

  function saveMapToMaps() {
    if (!S.doc || S.savingMap || S.doc.mapSavedRecord) { return; }
    if (!(S.doc.nodes && S.doc.nodes.length)) { return; }
    var docId = S.doc.id;
    S.savingMap = true;
    updateDocButtons();
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/save-to-maps', {}).then(function (data) {
      S.savingMap = false;
      if (!S.doc || S.doc.id !== docId) { return; }
      S.doc.mapSavedRecord = data.recordId || 1;
      updateDocButtons();
      toast('已存到「我的导图」：' + (data.title || ''));
      refreshDocs(true);
    }).catch(function (err) {
      S.savingMap = false;
      updateDocButtons();
      toast(errMsg(err), true);
    });
  }

  function deleteDoc() {
    if (!S.doc) { return; }
    var docId = S.doc.id;
    var title = S.doc.title || S.doc.filename || '这份文档';
    if (!window.confirm('确定删除《' + title + '》吗？文档、导图和对话记录会一起删掉。')) { return; }
    api('/kb/api/docs/' + encodeURIComponent(docId), { method: 'DELETE' }).then(function () {
      toast('文档已删除');
      return refreshDocs(true).then(function () {
        if (S.docs.length) { selectDoc(S.docs[0].id); }
        else { clearDocView(); }
      });
    }).catch(function (err) {
      toast('删除失败：' + errMsg(err), true);
    });
  }

  function clearChat() {
    if (!S.doc || !S.messages.length) { return; }
    if (!window.confirm('清空这份文档的全部对话？')) { return; }
    var docId = S.doc.id;
    api('/kb/api/docs/' + encodeURIComponent(docId) + '/messages', { method: 'DELETE' }).then(function () {
      if (!S.doc || S.doc.id !== docId) { return; }
      S.messages = [];
      renderMessages();
      updateDocButtons();
      toast('对话已清空');
    }).catch(function (err) {
      toast('清空失败：' + errMsg(err), true);
    });
  }

  /* ---------------- 提问 ---------------- */
  function autoGrow() {
    var el = $('kbAskInput');
    if (!el) { return; }
    el.style.height = 'auto';
    var h = Math.min(150, Math.max(58, el.scrollHeight));
    el.style.height = h + 'px';
  }

  function ask() {
    if (S.asking || !S.doc) { return; }
    var input = $('kbAskInput');
    var question = input.value.trim();
    if (!question) { input.focus(); return; }
    var docId = S.doc.id;
    var focusPayload = S.focus ? [{ text: S.focus.text, path: S.focus.path.slice() }] : [];
    var focusForUi = focusPayload.slice();

    S.asking = true;
    setAskBusy(true);
    input.value = '';
    autoGrow();

    S.messages.push({ role: 'user', content: question, focus: focusForUi, citations: [] });
    S.messages.push({ role: 'assistant', content: '正在检索原文并思考…', citations: [], pending: true });
    renderMessages();
    updateDocButtons();

    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/ask',
      { question: question, focus: focusPayload }).then(function (data) {
      if (!S.doc || S.doc.id !== docId) { return; }
      S.messages.pop();
      S.messages.pop();
      S.messages.push({ id: data.userMessageId, role: 'user', content: question,
        focus: focusForUi, citations: [] });
      S.messages.push({ id: data.assistantMessageId, role: 'assistant', content: data.answer,
        citations: data.sources || [], mode: data.mode, model: data.model });
      renderMessages();
      renderModeNote(data.mode, data.degraded);
      updateDocButtons();
    }).catch(function (err) {
      if (S.doc && S.doc.id === docId) {
        S.messages.pop();
        S.messages.pop();
        renderMessages();
        var errEl = document.createElement('div');
        errEl.className = 'chat-error';
        errEl.textContent = '提问失败：' + errMsg(err);
        $('kbMsgs').appendChild(errEl);
        scrollMsgs();
        input.value = question;
        autoGrow();
        updateDocButtons();
      }
    }).then(function () {
      S.asking = false;
      setAskBusy(false);
    });
  }

  /* ---------------- 布局：全屏导图 / 收起文档栏 / 手机端标签 ---------------- */
  var resizeTimer = 0;
  function resizeChartSoon() {
    if (resizeTimer) { clearTimeout(resizeTimer); }
    resizeTimer = setTimeout(function () {
      resizeTimer = 0;
      if (S.view === 'graph') {
        if (S.graph && S.graph.graph) {
          drawGraph();
        } else if (S.graphChart) {
          try { S.graphChart.resize(); } catch (e) { /* 忽略 */ }
        }
        return;
      }
      if (S.tree && S.tree.roots.length && S.doc && S.doc.nodes && S.doc.nodes.length) {
        drawChart();
      } else if (S.chart) {
        try { S.chart.resize(); } catch (e) { /* 忽略 */ }
      }
    }, 80);
  }

  function isFull() {
    return document.body.classList.contains('kb-full');
  }

  function setFull(on) {
    document.body.classList.toggle('kb-full', !!on);
    var btn = $('kbMapFullBtn');
    if (btn) {
      btn.textContent = on ? '退出全屏' : '全屏';
      btn.classList.toggle('on', !!on);
    }
    if (on && window.scrollTo) {
      try { window.scrollTo(0, 0); } catch (e) { /* 忽略 */ }
    }
    resizeChartSoon();
  }

  function setSideOff(off) {
    var layout = $('kbLayout');
    if (!layout) { return; }
    layout.classList.toggle('side-off', !!off);
    resizeChartSoon();
  }

  /* ---------------- 事件绑定 / 启动 ---------------- */
  function bindMic() {
    var btn = $('kbMicBtn');
    var input = $('kbAskInput');
    if (!btn || !input) { return; }
    if (!window.TBASR) { btn.classList.add('hide'); return; }
    window.TBASR.bind(btn, {
      input: input,
      onError: function (msg) { toast(msg, true); }
    });
  }

  function bindEvents() {
    var drop = $('kbDrop');
    var fileInput = $('kbFile');
    if (drop && fileInput) {
      drop.addEventListener('click', function () {
        if (!S.uploading) { fileInput.click(); }
      });
      drop.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!S.uploading) { fileInput.click(); }
        }
      });
      fileInput.addEventListener('change', function () {
        var f = fileInput.files && fileInput.files[0];
        if (f) { uploadFile(f); }
        fileInput.value = '';
      });
      ['dragenter', 'dragover'].forEach(function (ev) {
        drop.addEventListener(ev, function (e) {
          e.preventDefault();
          e.stopPropagation();
          drop.classList.add('over');
        });
      });
      ['dragleave', 'dragend'].forEach(function (ev) {
        drop.addEventListener(ev, function (e) {
          e.preventDefault();
          e.stopPropagation();
          drop.classList.remove('over');
        });
      });
      drop.addEventListener('drop', function (e) {
        e.preventDefault();
        e.stopPropagation();
        drop.classList.remove('over');
        var files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length) { uploadFile(files[0]); }
      });
    }

    $('kbRegenBtn').addEventListener('click', generateMap);
    $('kbMapRetryBtn').addEventListener('click', function () {
      if (S.view === 'graph') {
        generateGraph();
      } else {
        generateMap();
      }
    });
    $('kbReindexBtn').addEventListener('click', reindexDoc);
    $('kbDeleteBtn').addEventListener('click', deleteDoc);
    $('kbSaveMapBtn').addEventListener('click', saveMapToMaps);
    $('kbClearChatBtn').addEventListener('click', clearChat);
    $('kbAskBtn').addEventListener('click', ask);
    $('kbFocusClear').addEventListener('click', function () {
      S.focus = null;
      updateFocusUI();
      if (S.view !== 'graph') { drawChart(); }
    });
    $('kbToggleBranchBtn').addEventListener('click', toggleBranch);
    $('kbSideToggle').addEventListener('click', function () { setSideOff(true); });
    $('kbSideShow').addEventListener('click', function () { setSideOff(false); });
    $('kbMapFitBtn').addEventListener('click', function () {
      if (S.view === 'graph') {
        if (S.graph && S.graph.graph) { drawGraph(); }
      } else if (S.tree && S.tree.roots.length) {
        drawChart();
      }
    });
    var stylePick = $('kbMapStyle');
    if (stylePick) {
      stylePick.addEventListener('change', function () {
        var name = stylePick.value;
        if (STYLE_NAMES.indexOf(name) < 0) { stylePick.value = S.style; return; }
        if (name === S.style) { return; }
        S.style = name;
        saveMapStyle(name);
        syncStyleUI();
        var box = $('kbMapBox');
        if (box) { box.setAttribute('data-map-style', name); }
        if (S.view === 'graph') {
          if (S.graph && S.graph.graph) { drawGraph(); }
        } else if (S.tree && S.tree.roots.length) {
          drawChart();
        }
      });
    }
    $('kbMapExpandBtn').addEventListener('click', expandAllBranches);
    $('kbMapCollapseBtn').addEventListener('click', collapseBranches);
    $('kbMapFullBtn').addEventListener('click', function () { setFull(!isFull()); });
    $('kbTabMap').addEventListener('click', function () { switchView('map'); });
    $('kbTabGraph').addEventListener('click', function () { switchView('graph'); });
    $('kbTabChat').addEventListener('click', function () { switchView('chat'); });
    $('kbSegMap').addEventListener('click', function () {
      if (S.view === 'graph') { switchView('map'); }
    });
    $('kbSegGraph').addEventListener('click', function () {
      if (S.view !== 'graph') { switchView('graph'); }
    });
    $('kbGraphScopeBtn').addEventListener('click', function () {
      if (!S.graph || !S.graph.graph) { return; }
      S.graphScope = (S.graphScope === 'core') ? 'all' : 'core';
      S.graphEgo = null;
      S.graphLayout = null;
      drawGraph();
    });
    $('kbGraphBackBtn').addEventListener('click', exitGraphEgo);
    $('kbGraphRelayoutBtn').addEventListener('click', function () {
      if (!S.graph || !S.graph.graph) { return; }
      S.graphSeed = (S.graphSeed || 1) + 1;
      S.graphLayout = null;
      drawGraph();
    });
    $('kbGraphRegenBtn').addEventListener('click', generateGraph);
    var graphSearch = $('kbGraphSearch');
    if (graphSearch) {
      graphSearch.addEventListener('input', onGraphSearch);
      graphSearch.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          if (S.graphSearchTimer) {
            clearTimeout(S.graphSearchTimer);
            S.graphSearchTimer = null;
          }
          runGraphSearch(String(graphSearch.value || '').trim());
        }
      });
    }
    var entityClose = $('kbEntityClose');
    if (entityClose) { entityClose.addEventListener('click', clearGraphSelection); }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && isFull()) { setFull(false); }
    });

    var input = $('kbAskInput');
    if (input) {
      input.addEventListener('input', autoGrow);
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          ask();
        }
      });
    }
    bindMic();

    window.addEventListener('tbthemechange', function () {
      if (S.view === 'graph') {
        if (S.graph && S.graph.graph) { drawGraph(); }
      } else if (S.doc && S.doc.nodes && S.doc.nodes.length) {
        drawChart();
      }
    });
    window.addEventListener('resize', resizeChartSoon);
    var mapEl = $('kbMap');
    if (mapEl) {
      mapEl.addEventListener('wheel', onChartWheel, { passive: false, capture: true });
    }
    if (window.ResizeObserver) {
      try {
        var ro = new ResizeObserver(resizeChartSoon);
        ro.observe($('kbMapBox'));
      } catch (e) { /* 忽略 */ }
    }
  }

  function boot() {
    bindEvents();
    S.style = readMapStyle();
    syncStyleUI();
    S.view = 'map';
    applyPanel();
    var mapBox = $('kbMapBox');
    if (mapBox) { mapBox.setAttribute('data-map-style', S.style); }
    Promise.all([api('/kb/api/status'), api('/kb/api/docs')]).then(function (res) {
      S.status = res[0] || {};
      S.docs = (res[1] && res[1].docs) || [];
      renderStatus();
      renderDocs();
      if (S.docs.length) { selectDoc(S.docs[0].id); }
      else { clearDocView(); }
    }).catch(function (err) {
      toast(errMsg(err), true);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
