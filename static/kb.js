/* 知识库 /kb 前端：上传文档 -> 自动生成思维导图 -> 点导图节点聚焦提问 -> 带原文引用回答。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  var SIDE_TAB_KEY = 'tb_kb_side_tab';

  var S = {
    status: null,
    docs: [],
    folders: [],
    folderMax: 50,
    /* 左栏页签：'upload' 只放上传 / 导入，'files' 放文件夹与未分类文档 */
    sideTab: 'upload',
    sideTabPinned: false,
    folderCreating: false,
    folderRenamingId: '',
    folderMoving: {},
    doc: null,
    messages: [],
    /* 右侧面板：'chat' AI 提问 | 'source' 原文预览 | 'note' 节点笔记 | 'ask' 提问助手 */
    rightMode: 'chat',
    source: null,           // { docId, loading, error, data }
    sourceSeq: 0,
    sourceFocus: null,      // { docId, nodeId } 原文预览当前定位到的节点
    sourceRenderedDocId: '',
    /* 原文全屏阅读：{ open, renderedDocId, toc, activeId, spyLock, scrollTimer } */
    sourceFull: { open: false, renderedDocId: '', toc: [], activeId: '', spyLock: 0, scrollTimer: 0 },
    /* 提问助手：文档速览 + 分层问题 + 回答/状态自动保存 */
    askHelper: {
      docId: '', loading: false, loaded: false, error: '',
      generating: false, genError: '', pack: null, filter: 'all',
      seq: 0, genSeq: 0, lastRandomId: '',
      drafts: {}, draftTimers: {}, saveSeq: {}, saving: {}, pending: {},
      statusBusy: {}, deleting: {}, addOpen: false, addDraft: '', addBusy: false
    },
    tree: null,
    focus: null,          // {id, text, path:[...]}
    chart: null,
    chartTall: false,
    chartWide: false,
    chartSig: '',           // 当前画布对应的可见节点结构签名，重绘时用来决定是否保留平移/缩放
    chartTrunc: {},         // nodeId -> true（标签被省略号截断，点击可看完整文字）
    style: 'candy',
    selHighlight: -1,
    pollTimer: null,
    loadToken: 0,
    asking: false,
    askMode: 'doc',         // 'doc' 当前材料（只答文档）| 'web' 自由发挥（联网搜索）
    mapping: false,
    savingMap: false,
    reindexing: false,
    uploading: false,
    importingUrl: false,
    renamingDocId: '',
    /* 文件夹弹窗：展示某个文件夹下的全部文档 */
    folderModal: { open: false, id: '', query: '', renaming: false },
    folderDocRenameId: '',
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
    generatingGraphs: {},   // docId -> true（图谱生成中）
    /* 学习辅助：节点来源原文 / 掌握度 / 只看没掌握 / 遮盖自测 / 分支出题 */
    mastery: {},            // nodeId -> known | fuzzy | unknown
    masterySeq: {},         // nodeId -> 最近一次保存请求序号（防旧响应覆盖）
    onlyWeak: false,
    branchOnlyId: '',       // 单分支：只显示这个节点所在的分支（祖先链 + 子树）
    filterTree: null,       // 只看没掌握 / 单分支时的裁剪树 {roots, byId, parent, count}
    recallMode: false,
    revealed: {},           // nodeId -> true（遮盖自测里已揭晓）
    sourceCache: {},        // nodeId -> {nodeId, loading, error, items}
    nodeSource: null,
    nodePanelNodeId: null,
    nodeFont: 'normal',      // 节点学习面板字号：normal | large | xlarge
    /* 原文 / 节点原文里的高亮颜色、加粗与下划线标记（按文档存储） */
    annotations: [],          // [{id, docId, quote, prefix, suffix, color, underline, bold, ...}]
    annotationsDocId: '',
    annotationsLoading: '',
    annotationsSeq: 0,
    annotationBusy: false,
    selAnchor: null,         // 当前选区可标记时的锚点 {kind, docId, quote, prefix, suffix, markIds}
    nodeSelAnchor: null,     // 节点学习面板原文依据里当前选中的文字（顶部标记工具栏使用）
    nodeSelText: '',
    sourceSelAnchor: null,   // 右侧原文预览里当前选中的文字（顶部标记工具栏使用）
    sourceSelText: '',
    quiz: null,             // {nodeId, loading, error, questions, index, selected, checked, correct, done}
    quizSeq: 0,
    /* 右键节点菜单 / 费曼学习法弹窗 */
    nodeMenu: { open: false, nodeId: null },
    selText: '',            // 选中文字右键菜单当前保存的选中内容
    feyn: null,
    feynSeq: 0,
    feynVoiceSeq: null,
    /* 节点讲解动画弹窗：先生成口播稿，可编辑后带到动画制作页 */
    anim: null,
    animSeq: 0,
    /* 节点笔记：当前文档笔记、右侧笔记面板与全局「我的笔记」 */
    notes: [],              // 当前文档的笔记列表（新→旧）
    noteCounts: {},         // nodeId -> 已绑定笔记条数（用于导图节点标记）
    notesState: { docId: '', loading: false, loaded: false, error: '' },
    notesSeq: 0,
    notePaneNodeId: null,
    noteFocusId: null,
    noteDrafts: {},         // noteId -> 正在编辑但未保存的正文
    noteDraftTimers: {},
    noteSaveSeq: {},
    noteDeleting: {},
    noteNewDrafts: {},      // docId|nodeId -> 新笔记输入框草稿
    noteNewTimer: null,
    noteNewPending: null,
    noteNewBusy: false,
    noteNewSeq: 0,
    notesIndex: {
      open: false, notes: [], truncated: false, limit: 300, loading: false,
      error: '', query: '', docId: '', seq: 0,
      rebind: null, rebindNodes: {}, rebindPick: {}, rebindLoading: false,
      rebindError: '', rebindBusy: false
    },
    notesSearchTimer: null,
    /* 豆包聊天：知识库内嵌实时语音通话（默认「学习歇会」场景，可收起成悬浮条） */
    doubao: {
      open: false, active: false, minimized: false, loadingOptions: false,
      loadedOptions: false, startedAt: 0, timer: null, ctl: null,
      scenes: [], voices: []
    },
    /* 提问三件套：页面内全屏弹层（三个子工具 iframe 懒加载、切换不重载） */
    askHub: {
      open: false, tab: 'why', loaded: {}, injected: {}
    }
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

  function sourceLabel(url) {
    var s = String(url || '');
    try {
      var u = new URL(s);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return u.hostname.replace(/^www\./, '') || '查看原文';
      }
    } catch (e) { /* 忽略 */ }
    return s.length > 40 ? s.slice(0, 40) + '…' : s;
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
    var st = S.status || {};
    var hint = $('kbUploadHint');
    if (hint) {
      hint.textContent = '支持 txt / md / html / pdf / docx / xlsx，最大 ' + (st.uploadMb || 30) + ' MB';
    }
  }

  function docBadgeRow(d) {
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
    return row;
  }

  function renderDocs() {
    var box = $('kbDocs');
    if (!box) { return; }
    var hasFolders = !!(S.folders && S.folders.length);
    var docs = (S.docs || []).filter(function (d) { return !d.folderId; });
    var showDocs = docs.length > 0 || !hasFolders;
    var titleEl = $('kbDocsTitle');
    var labelEl = $('kbDocsLabel');
    if (titleEl) { titleEl.classList.toggle('hide', !showDocs); }
    if (labelEl) { labelEl.textContent = hasFolders ? '未分类文档' : '文档'; }
    box.classList.toggle('hide', !showDocs);
    box.textContent = '';
    var docMax = (S.status && S.status.docMax) || 100;
    var countEl = $('kbDocCount');
    if (countEl) {
      if (!S.docs.length) {
        countEl.textContent = '';
      } else if (S.folders && S.folders.length) {
        countEl.textContent = '（' + docs.length + ' 篇 · 总计 ' + S.docs.length + ' / ' + docMax + '）';
      } else {
        countEl.textContent = '（' + S.docs.length + ' / ' + docMax + '）';
      }
    }
    if (!docs.length) {
      var empty = document.createElement('div');
      empty.className = 'docs-empty';
      empty.textContent = (S.folders && S.folders.length)
        ? '未分类里没有文档。点开上面的文件夹查看，或到「上传」页签上传新文档。'
        : '还没有文档，在「上传」页签上传一份吧。';
      box.appendChild(empty);
      return;
    }
    docs.forEach(function (d) {
      var item = document.createElement('div');
      item.className = 'doc-item' + (S.doc && S.doc.id === d.id ? ' on' : '');
      item.setAttribute('role', 'button');
      item.tabIndex = 0;

      var head = document.createElement('div');
      head.className = 'doc-item-head';
      var title = document.createElement('div');
      title.className = 'doc-item-title';
      title.textContent = d.title || d.filename || d.id;
      title.title = d.title || '';
      var edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'doc-item-edit';
      edit.title = '重命名';
      edit.setAttribute('aria-label', '重命名：' + (d.title || d.filename || d.id));
      edit.textContent = '✎';
      head.appendChild(title);
      head.appendChild(edit);
      item.appendChild(head);
      item.appendChild(docBadgeRow(d));
      if (S.folders && S.folders.length) {
        var moveRow = document.createElement('div');
        moveRow.className = 'doc-move-row';
        var moveSel = document.createElement('select');
        moveSel.className = 'doc-move-select';
        moveSel.setAttribute('aria-label', '移动《' + (d.title || d.filename || d.id) + '》到文件夹');
        moveSel.title = '移动到文件夹';
        var movePh = document.createElement('option');
        movePh.value = '';
        movePh.textContent = '移动到文件夹…';
        moveSel.appendChild(movePh);
        S.folders.forEach(function (f) {
          var opt = document.createElement('option');
          opt.value = f.id;
          opt.textContent = f.name || '未命名文件夹';
          moveSel.appendChild(opt);
        });
        moveSel.value = '';
        moveSel.addEventListener('click', function (e) { e.stopPropagation(); });
        moveSel.addEventListener('change', function (e) {
          e.stopPropagation();
          if (moveSel.value) { moveDocToFolder(d, moveSel.value, moveSel); }
        });
        moveRow.appendChild(moveSel);
        item.appendChild(moveRow);
      }

      item.addEventListener('click', function (e) {
        if (e.target && e.target.closest &&
            (e.target.closest('.doc-item-edit') || e.target.closest('.doc-move-row'))) { return; }
        if (S.renamingDocId === d.id) { return; }
        selectDoc(d.id);
      });
      item.addEventListener('keydown', function (e) {
        if (e.target !== item || S.renamingDocId === d.id) { return; }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectDoc(d.id);
        }
      });
      edit.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        startRenameDoc(d, item);
      });
      box.appendChild(item);
    });
  }

  /* ---------------- 文件夹 ---------------- */
  function readSideTab() {
    try {
      var v = window.localStorage.getItem(SIDE_TAB_KEY);
      return (v === 'upload' || v === 'files') ? v : '';
    } catch (e) {
      return '';
    }
  }

  function syncSideTab() {
    var tab = S.sideTab === 'upload' ? 'upload' : 'files';
    var rows = [
      ['upload', 'kbSideTabUpload', 'kbSidePaneUpload'],
      ['files', 'kbSideTabFiles', 'kbSidePaneFiles']
    ];
    rows.forEach(function (row) {
      var active = row[0] === tab;
      var btn = $(row[1]);
      var pane = $(row[2]);
      if (btn) {
        btn.classList.toggle('on', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      }
      if (pane) { pane.classList.toggle('hide', !active); }
    });
  }

  function setSideTab(tab, opts) {
    S.sideTab = tab === 'upload' ? 'upload' : 'files';
    syncSideTab();
    if (opts && opts.skipSave) { return; }
    S.sideTabPinned = true;
    try { window.localStorage.setItem(SIDE_TAB_KEY, S.sideTab); } catch (e) { /* 忽略 */ }
  }

  function folderIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'folder-ico-svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    var shell = document.createElementNS(ns, 'path');
    shell.setAttribute('d', 'M3.2 7.6A2.6 2.6 0 0 1 5.8 5h3.4l2 2h7A2.6 2.6 0 0 1 20.8 9.6v7.8A2.6 2.6 0 0 1 18.2 20H5.8a2.6 2.6 0 0 1-2.6-2.6V7.6Z');
    shell.setAttribute('fill', 'currentColor');
    shell.setAttribute('fill-opacity', '.14');
    shell.setAttribute('stroke', 'currentColor');
    shell.setAttribute('stroke-width', '1.7');
    shell.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(shell);
    var seam = document.createElementNS(ns, 'path');
    seam.setAttribute('d', 'M3.2 10.2h17.6');
    seam.setAttribute('stroke', 'currentColor');
    seam.setAttribute('stroke-width', '1.2');
    seam.setAttribute('stroke-opacity', '.55');
    svg.appendChild(seam);
    var dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', '8.2');
    dot.setAttribute('cy', '14.9');
    dot.setAttribute('r', '1.2');
    dot.setAttribute('fill', 'currentColor');
    svg.appendChild(dot);
    var line = document.createElementNS(ns, 'path');
    line.setAttribute('d', 'M11.4 14.9h4.8');
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '1.7');
    line.setAttribute('stroke-linecap', 'round');
    svg.appendChild(line);
    return svg;
  }

  function folderById(folderId) {
    var list = S.folders || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === folderId) { return list[i]; }
    }
    return null;
  }

  function renderFolderTarget() {
    var sel = $('kbFolderTarget');
    if (!sel) { return; }
    var prev = sel.value || '';
    sel.textContent = '';
    var folders = S.folders || [];
    if (!folders.length) {
      var none = document.createElement('option');
      none.value = '';
      none.textContent = '请先在「文件列表」新建文件夹';
      sel.appendChild(none);
      sel.disabled = true;
      sel.value = '';
      return;
    }
    var exists = false;
    folders.forEach(function (f) {
      var o = document.createElement('option');
      o.value = f.id;
      o.textContent = f.name || '未命名文件夹';
      sel.appendChild(o);
      if (f.id === prev) { exists = true; }
    });
    sel.disabled = false;
    sel.value = exists ? prev : folders[0].id;
  }

  function renderFolders() {
    var box = $('kbFolders');
    if (!box) { return; }
    box.textContent = '';
    renderFolderTarget();
    var countEl = $('kbFolderCount');
    if (countEl) {
      var max = S.folderMax || 50;
      countEl.textContent = '（' + (S.folders || []).length + ' / ' + max + '）';
    }
    if (!S.folders || !S.folders.length) {
      box.appendChild(el('div', 'folders-empty', '还没有文件夹。新建一个，把文档归类吧。'));
      return;
    }
    S.folders.forEach(function (f) {
      var row = el('div', 'folder-item' +
        (S.folderModal.open && S.folderModal.id === f.id ? ' on' : ''));
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.title = '打开文件夹：' + (f.name || '');
      var ico = el('span', 'folder-ico');
      ico.setAttribute('aria-hidden', 'true');
      ico.appendChild(folderIcon());
      var name = el('span', 'folder-name', f.name || '未命名文件夹');
      var cnt = el('span', 'folder-count', String(Number(f.docCount || 0)));
      cnt.title = '文件夹里有 ' + Number(f.docCount || 0) + ' 份文档';
      var acts = el('div', 'folder-acts');
      var rename = el('button', 'folder-act', '✎');
      rename.type = 'button';
      rename.title = '重命名文件夹';
      rename.setAttribute('aria-label', '重命名文件夹：' + (f.name || ''));
      var del = el('button', 'folder-act danger', '🗑');
      del.type = 'button';
      del.title = '删除文件夹';
      del.setAttribute('aria-label', '删除文件夹：' + (f.name || ''));
      acts.appendChild(rename);
      acts.appendChild(del);
      acts.addEventListener('click', function (e) { e.stopPropagation(); });
      rename.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        startRenameFolder(f, row);
      });
      del.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        deleteFolder(f);
      });
      row.appendChild(ico);
      row.appendChild(name);
      row.appendChild(cnt);
      row.appendChild(acts);
      row.addEventListener('click', function () {
        if (S.folderRenamingId === f.id) { return; }
        openFolderModal(f.id);
      });
      row.addEventListener('keydown', function (e) {
        if (e.target !== row || S.folderRenamingId === f.id) { return; }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openFolderModal(f.id);
        }
      });
      ['dragenter', 'dragover'].forEach(function (ev) {
        row.addEventListener(ev, function (e) {
          e.preventDefault();
          e.stopPropagation();
          row.classList.add('over');
        });
      });
      ['dragleave', 'dragend'].forEach(function (ev) {
        row.addEventListener(ev, function (e) {
          e.preventDefault();
          e.stopPropagation();
          row.classList.remove('over');
        });
      });
      row.addEventListener('drop', function (e) {
        e.preventDefault();
        e.stopPropagation();
        row.classList.remove('over');
        var files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length) { uploadFile(files[0], f.id); }
      });
      box.appendChild(row);
    });
  }

  function openNewFolder() {
    var row = $('kbFolderNewRow');
    var input = $('kbFolderNewInput');
    if (!row || !input) { return; }
    row.classList.remove('hide');
    input.disabled = false;
    input.value = '';
    try { input.focus(); } catch (e) { /* 忽略 */ }
  }

  function closeNewFolder() {
    var row = $('kbFolderNewRow');
    var input = $('kbFolderNewInput');
    if (row) { row.classList.add('hide'); }
    if (input) {
      input.value = '';
      input.disabled = false;
    }
  }

  function submitNewFolder() {
    var input = $('kbFolderNewInput');
    if (!input || S.folderCreating) { return; }
    var name = String(input.value || '').replace(/\s+/g, ' ').trim();
    if (!name) {
      toast('文件夹名称不能为空。', true);
      input.focus();
      return;
    }
    if (name.length > 40) {
      toast('文件夹名称最多 40 个字符。', true);
      input.focus();
      return;
    }
    S.folderCreating = true;
    input.disabled = true;
    postJson('/kb/api/folders', { name: name }).then(function (data) {
      S.folderCreating = false;
      var folder = (data && data.folder) || null;
      var newId = folder && folder.id;
      toast('已新建文件夹「' + ((folder && folder.name) || name) + '」');
      closeNewFolder();
      return refreshDocs(true).then(function () {
        var sel = $('kbFolderTarget');
        if (sel && newId && folderById(newId)) { sel.value = newId; }
      });
    }).catch(function (err) {
      S.folderCreating = false;
      input.disabled = false;
      toast('新建文件夹失败：' + errMsg(err), true);
    });
  }

  function startRenameFolder(folder, row) {
    if (!folder || !row || S.folderRenamingId) { return; }
    var nameEl = row.querySelector('.folder-name');
    var acts = row.querySelector('.folder-acts');
    if (!nameEl) { return; }
    var oldName = String(folder.name || '');
    S.folderRenamingId = folder.id;
    row.classList.add('renaming');
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'doc-item-input folder-rename-input';
    input.maxLength = 40;
    input.value = oldName;
    input.setAttribute('aria-label', '文件夹名称');
    nameEl.classList.add('hide');
    if (acts) { acts.classList.add('hide'); }
    row.insertBefore(input, nameEl.nextSibling);
    var finished = false;
    function closeEditor() {
      S.folderRenamingId = '';
      row.classList.remove('renaming');
      if (input.parentNode) { input.parentNode.removeChild(input); }
      nameEl.classList.remove('hide');
      nameEl.textContent = folder.name || '未命名文件夹';
      if (acts) { acts.classList.remove('hide'); }
    }
    function finish(save) {
      if (finished) { return; }
      var val = String(input.value || '').replace(/\s+/g, ' ').trim();
      if (!save || val === oldName) {
        finished = true;
        closeEditor();
        return;
      }
      if (!val) {
        finished = true;
        closeEditor();
        toast('文件夹名称不能为空，已保留原名。', true);
        return;
      }
      finished = true;
      input.disabled = true;
      api('/kb/api/folders/' + encodeURIComponent(folder.id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: val })
      }).then(function (data) {
        var nf = data && data.folder;
        var newName = (nf && nf.name) || val;
        folder.name = newName;
        closeEditor();
        toast('已重命名为「' + newName + '」');
        return refreshDocs(true);
      }).catch(function (err) {
        finished = false;
        input.disabled = false;
        closeEditor();
        toast('重命名文件夹失败：' + errMsg(err), true);
      });
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      } else if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      } else {
        e.stopPropagation();
      }
    });
    input.addEventListener('click', function (e) { e.stopPropagation(); });
    input.addEventListener('blur', function () { finish(true); });
    try { input.focus(); input.select(); } catch (e) { /* 忽略 */ }
  }

  function deleteFolder(folder) {
    if (!folder) { return; }
    var n = Number(folder.docCount || 0);
    var msg = '确定删除文件夹「' + (folder.name || '') + '」吗？' +
      (n ? '里面的 ' + n + ' 份文档会移回「未分类」，不会删除文档。' : '文件夹里没有文档。');
    if (!window.confirm(msg)) { return; }
    api('/kb/api/folders/' + encodeURIComponent(folder.id), { method: 'DELETE' }).then(function (data) {
      var moved = Number(data && data.moved) || 0;
      toast(moved ? '文件夹已删除，' + moved + ' 份文档已移回未分类' : '文件夹已删除');
      if (S.folderModal.open && S.folderModal.id === folder.id) { closeFolderModal(); }
      var sel = $('kbFolderTarget');
      if (sel && sel.value === folder.id) { sel.value = ''; }
      return refreshDocs(true);
    }).catch(function (err) {
      toast('删除文件夹失败：' + errMsg(err), true);
    });
  }

  function applyDocTitle(d, newTitle) {
    if (!d) { return; }
    d.title = newTitle;
    if (S.doc && S.doc.id === d.id) {
      S.doc.title = newTitle;
      renderHeader();
      if (S.source && S.source.docId === d.id && S.source.data) {
        S.source.data.title = newTitle;
        if (S.rightMode === 'source') { renderSourcePane(); }
      }
    }
  }

  function renameDocRequest(d, val) {
    return api('/kb/api/docs/' + encodeURIComponent(d.id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: val })
    }).then(function (data) {
      var newTitle = (data && data.doc && data.doc.title) || val;
      applyDocTitle(d, newTitle);
      return newTitle;
    });
  }

  function startRenameDoc(d, item) {
    if (!d || !item || S.renamingDocId) { return; }
    var head = item.querySelector('.doc-item-head');
    var titleEl = item.querySelector('.doc-item-title');
    var editBtn = item.querySelector('.doc-item-edit');
    if (!head || !titleEl) { return; }
    var oldName = String(d.title || d.filename || '');
    S.renamingDocId = d.id;
    item.classList.add('renaming');
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'doc-item-input';
    input.maxLength = 120;
    input.value = oldName;
    input.setAttribute('aria-label', '文档名称');
    titleEl.classList.add('hide');
    if (editBtn) { editBtn.classList.add('hide'); }
    head.insertBefore(input, editBtn || null);

    var finished = false;
    function closeEditor() {
      S.renamingDocId = '';
      item.classList.remove('renaming');
      if (input.parentNode) { input.parentNode.removeChild(input); }
      titleEl.classList.remove('hide');
      if (editBtn) { editBtn.classList.remove('hide'); }
    }
    function finish(save) {
      if (finished) { return; }
      var val = String(input.value || '').replace(/\s+/g, ' ').trim();
      if (!save || val === oldName) {
        finished = true;
        closeEditor();
        return;
      }
      if (!val) {
        finished = true;
        closeEditor();
        toast('文档名称不能为空，已保留原名。', true);
        return;
      }
      finished = true;
      input.disabled = true;
      renameDocRequest(d, val).then(function (newTitle) {
        closeEditor();
        renderDocs();
        if (S.folderModal.open) { renderFolderModal(); }
        toast('已重命名为「' + newTitle + '」');
      }).catch(function (err) {
        finished = false;
        input.disabled = false;
        closeEditor();
        toast('重命名失败：' + errMsg(err), true);
      });
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      } else if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      } else {
        e.stopPropagation();
      }
    });
    input.addEventListener('click', function (e) { e.stopPropagation(); });
    input.addEventListener('blur', function () { finish(true); });
    input.focus();
    try { input.select(); } catch (e) { /* 忽略 */ }
  }

  function refreshDocs(silent) {
    return api('/kb/api/docs').then(function (data) {
      S.docs = data.docs || [];
      S.folders = data.folders || [];
      if (typeof data.folderMax === 'number') { S.folderMax = data.folderMax; }
      if (S.doc) {
        for (var i = 0; i < S.docs.length; i++) {
          if (S.docs[i].id === S.doc.id) {
            S.doc.folderId = S.docs[i].folderId || '';
            break;
          }
        }
      }
      renderFolders();
      renderDocs();
      if (S.folderModal.open) {
        if (folderById(S.folderModal.id)) { renderFolderModal(); }
        else { closeFolderModal(); }
      }
    }).catch(function (err) {
      if (!silent) { toast(errMsg(err), true); }
    });
  }

  /* ---------------- 文件夹弹窗 ---------------- */
  function showFolderMsg(text, isErr) {
    var box = $('kbFolderMsg');
    if (!box) { return; }
    box.textContent = text;
    box.className = 'folder-msg' + (isErr ? ' err' : '');
  }

  function hideFolderMsg() {
    var box = $('kbFolderMsg');
    if (box) {
      box.className = 'folder-msg hide';
      box.textContent = '';
    }
  }

  function closeFolderModalRename() {
    var row = $('kbFolderRenameRow');
    var titleEl = $('kbFolderTitle');
    var input = $('kbFolderRenameInput');
    if (input) { input.disabled = false; }
    if (row) { row.classList.add('hide'); }
    if (titleEl) { titleEl.classList.remove('hide'); }
    if (S.folderModal.renaming && S.folderRenamingId === S.folderModal.id) {
      S.folderRenamingId = '';
    }
    S.folderModal.renaming = false;
  }

  function openFolderModal(folderId) {
    var folder = folderById(folderId);
    if (!folder) {
      toast('文件夹不存在或已删除。', true);
      refreshDocs(true);
      return;
    }
    closeFolderModalRename();
    S.folderModal.open = true;
    S.folderModal.id = folderId;
    S.folderModal.query = '';
    S.folderModal.renaming = false;
    hideFolderMsg();
    var search = $('kbFolderSearch');
    if (search) { search.value = ''; }
    var mask = $('kbFolderMask');
    if (mask) { mask.classList.remove('hide'); }
    document.body.classList.add('kb-folder-open');
    renderFolders();
    renderFolderModal();
    if (search) {
      try { search.focus(); } catch (e) { /* 忽略 */ }
    }
  }

  function closeFolderModal() {
    var mask = $('kbFolderMask');
    if (mask) { mask.classList.add('hide'); }
    closeFolderModalRename();
    hideFolderMsg();
    S.folderModal.open = false;
    S.folderModal.id = '';
    S.folderModal.query = '';
    S.folderModal.renaming = false;
    S.folderDocRenameId = '';
    document.body.classList.remove('kb-folder-open');
    renderFolders();
  }

  function folderDocs(folderId) {
    return (S.docs || []).filter(function (d) { return d.folderId === folderId; });
  }

  function openDocFromFolder(d) {
    if (!d) { return; }
    var wasCurrent = !!(S.doc && S.doc.id === d.id);
    closeFolderModal();
    if (!wasCurrent) { selectDoc(d.id); }
  }

  function moveDocToFolder(d, folderId, selectEl) {
    if (!d || S.folderMoving[d.id]) {
      if (selectEl) { selectEl.value = d ? (d.folderId || '') : ''; }
      return;
    }
    S.folderMoving[d.id] = true;
    if (selectEl) { selectEl.disabled = true; }
    api('/kb/api/docs/' + encodeURIComponent(d.id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderId: folderId || '' })
    }).then(function (data) {
      delete S.folderMoving[d.id];
      var next = (data && data.doc) ? (data.doc.folderId || '') : (folderId || '');
      d.folderId = next;
      if (S.doc && S.doc.id === d.id) { S.doc.folderId = next; }
      var target = next ? folderById(next) : null;
      toast(target ? '已移动到「' + target.name + '」' : '已移回未分类');
      return refreshDocs(true);
    }).catch(function (err) {
      delete S.folderMoving[d.id];
      if (selectEl) {
        selectEl.disabled = false;
        selectEl.value = d.folderId || '';
      }
      toast('移动失败：' + errMsg(err), true);
    });
  }

  function startModalRenameDoc(d, row) {
    if (!d || !row || S.folderDocRenameId || S.renamingDocId) { return; }
    var titleEl = row.querySelector('.folder-doc-title');
    if (!titleEl) { return; }
    var oldName = String(d.title || d.filename || '');
    S.folderDocRenameId = d.id;
    row.classList.add('renaming');
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'doc-item-input';
    input.maxLength = 120;
    input.value = oldName;
    input.setAttribute('aria-label', '文档名称');
    titleEl.classList.add('hide');
    titleEl.parentNode.insertBefore(input, titleEl);
    var finished = false;
    function closeEditor() {
      S.folderDocRenameId = '';
      row.classList.remove('renaming');
      if (input.parentNode) { input.parentNode.removeChild(input); }
      titleEl.classList.remove('hide');
    }
    function finish(save) {
      if (finished) { return; }
      var val = String(input.value || '').replace(/\s+/g, ' ').trim();
      if (!save || val === oldName) {
        finished = true;
        closeEditor();
        return;
      }
      if (!val) {
        finished = true;
        closeEditor();
        toast('文档名称不能为空，已保留原名。', true);
        return;
      }
      finished = true;
      input.disabled = true;
      renameDocRequest(d, val).then(function (newTitle) {
        closeEditor();
        toast('已重命名为「' + newTitle + '」');
        return refreshDocs(true);
      }).catch(function (err) {
        finished = false;
        input.disabled = false;
        closeEditor();
        toast('重命名失败：' + errMsg(err), true);
      });
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      } else if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      } else {
        e.stopPropagation();
      }
    });
    input.addEventListener('click', function (e) { e.stopPropagation(); });
    input.addEventListener('blur', function () { finish(true); });
    try { input.focus(); input.select(); } catch (e) { /* 忽略 */ }
  }

  function renderFolderDoc(d, folder) {
    var row = el('div', 'folder-doc' + (S.doc && S.doc.id === d.id ? ' on' : ''));
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    var main = el('div', 'folder-doc-main');
    var titleRow = el('div', 'folder-doc-title-row');
    var title = el('div', 'folder-doc-title', d.title || d.filename || d.id);
    title.title = d.title || '';
    titleRow.appendChild(title);
    if (S.doc && S.doc.id === d.id) { titleRow.appendChild(badge('当前', 'acc')); }
    main.appendChild(titleRow);
    var metaText = d.filename || '';
    if (d.createdAt) { metaText += (metaText ? ' · ' : '') + fmtTime(d.createdAt); }
    if (metaText) { main.appendChild(el('div', 'folder-doc-meta', metaText)); }
    main.appendChild(docBadgeRow(d));
    row.appendChild(main);

    var acts = el('div', 'folder-doc-acts');
    acts.addEventListener('click', function (e) { e.stopPropagation(); });
    acts.addEventListener('keydown', function (e) { e.stopPropagation(); });
    var renameBtn = el('button', 'link-btn', '重命名');
    renameBtn.type = 'button';
    renameBtn.title = '重命名文档';
    renameBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      startModalRenameDoc(d, row);
    });
    var moveSel = document.createElement('select');
    moveSel.className = 'folder-doc-move';
    moveSel.setAttribute('aria-label', '移动《' + (d.title || d.filename || d.id) + '》到文件夹');
    moveSel.title = '移动到文件夹';
    var optNone = document.createElement('option');
    optNone.value = '';
    optNone.textContent = '未分类';
    moveSel.appendChild(optNone);
    (S.folders || []).forEach(function (f) {
      var opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.id === folder.id
        ? (f.name || '未命名文件夹') + '（当前文件夹）'
        : '移到：' + (f.name || '未命名文件夹');
      moveSel.appendChild(opt);
    });
    moveSel.value = d.folderId || '';
    moveSel.addEventListener('change', function (e) {
      e.stopPropagation();
      moveDocToFolder(d, moveSel.value, moveSel);
    });
    moveSel.addEventListener('click', function (e) { e.stopPropagation(); });
    var delBtn = el('button', 'link-btn danger', '删除');
    delBtn.type = 'button';
    delBtn.title = '删除文档';
    delBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      deleteDocById(d);
    });
    acts.appendChild(renameBtn);
    acts.appendChild(moveSel);
    acts.appendChild(delBtn);
    row.appendChild(acts);

    row.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.folder-doc-acts')) { return; }
      if (S.folderDocRenameId === d.id) { return; }
      openDocFromFolder(d);
    });
    row.addEventListener('keydown', function (e) {
      if (e.target !== row || S.folderDocRenameId === d.id) { return; }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDocFromFolder(d);
      }
    });
    return row;
  }

  function renderFolderModal() {
    if (!S.folderModal.open) { return; }
    var folder = folderById(S.folderModal.id);
    if (!folder) { closeFolderModal(); return; }
    var titleEl = $('kbFolderTitle');
    if (titleEl) { titleEl.textContent = folder.name || '未命名文件夹'; }
    var docs = folderDocs(folder.id);
    var q = String(S.folderModal.query || '').trim().toLowerCase();
    var shown = q ? docs.filter(function (d) {
      var hay = (String(d.title || '') + ' ' + String(d.filename || '')).toLowerCase();
      return hay.indexOf(q) >= 0;
    }) : docs;
    var metaEl = $('kbFolderMeta');
    if (metaEl) {
      var meta = '共 ' + docs.length + ' 份文档';
      if (q) { meta = '匹配 ' + shown.length + ' / ' + docs.length + ' 份文档'; }
      if (folder.createdAt) { meta += ' · 创建于 ' + fmtTime(folder.createdAt); }
      metaEl.textContent = meta;
    }
    var body = $('kbFolderList');
    if (!body) { return; }
    body.textContent = '';
    if (!docs.length) {
      body.appendChild(el('div', 'folder-empty',
        '这个文件夹还没有文档。点右上角「上传文档」，或把文件拖到左侧的文件夹上。'));
      return;
    }
    if (!shown.length) {
      body.appendChild(el('div', 'folder-empty',
        '没有匹配「' + String(S.folderModal.query || '').trim() + '」的文档。'));
      return;
    }
    shown.forEach(function (d) { body.appendChild(renderFolderDoc(d, folder)); });
  }

  function beginFolderModalRename() {
    var folder = folderById(S.folderModal.id);
    var row = $('kbFolderRenameRow');
    var titleEl = $('kbFolderTitle');
    var input = $('kbFolderRenameInput');
    if (!folder || !row || !input) { return; }
    if (S.folderRenamingId) { return; }
    S.folderRenamingId = folder.id;
    S.folderModal.renaming = true;
    input.value = folder.name || '';
    input.disabled = false;
    if (titleEl) { titleEl.classList.add('hide'); }
    row.classList.remove('hide');
    try { input.focus(); input.select(); } catch (e) { /* 忽略 */ }
  }

  function saveFolderModalRename() {
    var folder = folderById(S.folderModal.id);
    var input = $('kbFolderRenameInput');
    if (!folder || !input || !S.folderModal.renaming || input.disabled) { return; }
    var oldName = String(folder.name || '');
    var val = String(input.value || '').replace(/\s+/g, ' ').trim();
    if (!val) {
      toast('文件夹名称不能为空。', true);
      input.focus();
      return;
    }
    if (val === oldName) {
      closeFolderModalRename();
      return;
    }
    input.disabled = true;
    api('/kb/api/folders/' + encodeURIComponent(folder.id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: val })
    }).then(function (data) {
      var nf = data && data.folder;
      var newName = (nf && nf.name) || val;
      folder.name = newName;
      closeFolderModalRename();
      toast('已重命名为「' + newName + '」');
      return refreshDocs(true);
    }).catch(function (err) {
      input.disabled = false;
      toast('重命名文件夹失败：' + errMsg(err), true);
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
        /* 新导图节点自带稳定的 UUID（与后端掌握度索引一致）；老数据没有 id 时按 DFS 次序兜底。 */
        var rawId = raw.id != null ? String(raw.id).trim() : '';
        var id = (rawId && !byId[rawId]) ? rawId : ('n' + seq);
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
    S.filterTree = null;
    if (S.focus && !byId[S.focus.id]) { S.focus = null; }
    if (S.branchOnlyId && !byId[S.branchOnlyId]) {
      S.branchOnlyId = '';
      updateBranchOnlyUI();
    }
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

  function setFocus(id, opts) {
    opts = opts || {};
    if (!S.tree || !S.tree.byId[id]) { return; }
    var needRedraw = false;
    if (S.branchOnlyId && !inBranchOnly(id)) {
      /* 选到了当前单分支之外的节点（例如从笔记跳转过来）：自动恢复全部分支 */
      S.branchOnlyId = '';
      S.filterTree = null;
      updateBranchOnlyUI();
      needRedraw = true;
    }
    if (S.onlyWeak) {
      buildFilterTree();
      if (S.filterTree && !S.filterTree.byId[id]) { return; }
    }
    if (S.focus && S.focus.id === id && !opts.force) {
      clearFocusState();
      if (needRedraw) { drawChart(); } else { syncChartFocus(''); }
      return;
    }
    var full = nodePath(id);
    S.focus = { id: id, text: S.tree.byId[id].text, path: full.slice(0, -1) };
    if (!S.quiz || S.quiz.nodeId !== id) {
      S.quiz = null;
      S.quizSeq += 1;
    }
    if (!opts.keepPanel && S.nodePanelNodeId && S.nodePanelNodeId !== id) {
      closeNodePanel();
    }
    updateFocusUI();
    syncSourceFocus();
    if (opts.openPanel) { openNodePanel(id); }
    /* 普通选中只更新高亮，不重绘整棵树：重绘会清掉用户拖拽/缩放后的视图，看起来像页面跳动。
       只有真正改变了树结构或节点显示内容的操作（折叠/展开、揭开遮盖、单分支自动恢复）才重绘。 */
    if (opts.redraw || needRedraw) { drawChart(); } else { syncChartFocus(id); }
  }

  function updateFocusUI() {
    var row = $('kbFocusRow');
    var menuBtn = $('kbFocusMenuBtn');
    if (!S.focus || !S.doc) {
      if (row) { row.classList.add('hide'); }
      if (menuBtn) { menuBtn.classList.add('hide'); }
      scheduleMapBar();
      return;
    }
    var full = S.focus.path.concat([S.focus.text]);
    var label = '聚焦：' + (full.length > 2
      ? full[0] + ' > … > ' + full.slice(-2).join(' > ')
      : full.join(' > '));
    if (row) {
      row.textContent = label;
      row.title = full.join(' > ');
      row.classList.remove('hide');
    }
    if (menuBtn) { menuBtn.classList.remove('hide'); }
    scheduleMapBar();
  }

  /* ---------------- 学习辅助：掌握度 / 只看没掌握 / 遮盖自测 / 原文依据 / 分支出题 ---------------- */
  var MASTERY_ORDER = ['unknown', 'fuzzy', 'known'];
  var MASTERY_LABEL = { known: '会', fuzzy: '模糊', unknown: '不会' };
  var MASTERY_MARK = { known: '✓', fuzzy: '?', unknown: '✗' };
  var MASTERY_COLOR = { known: '#22c55e', fuzzy: '#f59e0b', unknown: '#ef4444' };

  function masteryOf(id) {
    return (id && S.mastery && S.mastery[id]) || '';
  }

  function isWeak(id) {
    var m = masteryOf(id);
    return m === 'fuzzy' || m === 'unknown';
  }

  function masteryCounts() {
    var counts = { known: 0, fuzzy: 0, unknown: 0, total: 0 };
    if (!S.tree) { return counts; }
    Object.keys(S.tree.byId).forEach(function (id) {
      var m = masteryOf(id);
      if (counts[m] !== undefined) {
        counts[m] += 1;
        counts.total += 1;
      }
    });
    return counts;
  }

  /* 单分支：id 是否在当前选中分支的祖先链或子树里。 */
  function inBranchOnly(id) {
    var tr = S.tree;
    var rootId = S.branchOnlyId;
    if (!rootId || !tr || !tr.byId[rootId] || !tr.byId[id]) { return true; }
    var cur = id;
    var guard = 0;
    while (cur && guard < 64) {
      if (cur === rootId) { return true; }
      cur = tr.parent[cur] || '';
      guard += 1;
    }
    cur = rootId;
    guard = 0;
    while (cur && guard < 64) {
      if (cur === id) { return true; }
      cur = tr.parent[cur] || '';
      guard += 1;
    }
    return false;
  }

  /* 只看没掌握 / 单分支：把树裁剪成只保留需要的节点，节点 id 不变。
     单分支保留选中节点的祖先链 + 整棵子树；两个开关可以叠加。 */
  function buildFilterTree() {
    if (!S.tree || (!S.onlyWeak && !S.branchOnlyId)) {
      S.filterTree = null;
      return;
    }
    if (S.branchOnlyId && !S.tree.byId[S.branchOnlyId]) {
      S.branchOnlyId = '';
      updateBranchOnlyUI();
      if (!S.onlyWeak) { S.filterTree = null; return; }
    }
    var keep = null;
    if (S.branchOnlyId) {
      keep = {};
      var tr = S.tree;
      var cur = S.branchOnlyId;
      var guard = 0;
      while (cur && tr.byId[cur] && guard < 64) {
        keep[cur] = true;
        cur = tr.parent[cur] || '';
        guard += 1;
      }
      (function mark(n) {
        keep[n.id] = true;
        (n.children || []).forEach(mark);
      })(tr.byId[S.branchOnlyId]);
    }
    var weakOnly = !!S.onlyWeak;
    var byId = {};
    var parent = {};
    function prune(node, pid) {
      if (keep && !keep[node.id]) { return null; }
      var kids = [];
      (node.children || []).forEach(function (child) {
        var kept = prune(child, node.id);
        if (kept) { kids.push(kept); }
      });
      if (weakOnly) {
        var weak = isWeak(node.id);
        if (!weak && !kids.length) { return null; }
      }
      var copy = {
        id: node.id,
        text: node.text,
        collapsed: node.collapsed,
        children: kids
      };
      if (weakOnly) { copy.context = !isWeak(node.id); }
      byId[copy.id] = copy;
      if (pid) { parent[copy.id] = pid; }
      return copy;
    }
    var roots = [];
    S.tree.roots.forEach(function (root) {
      var kept = prune(root, '');
      if (kept) { roots.push(kept); }
    });
    S.filterTree = { roots: roots, byId: byId, parent: parent, count: Object.keys(byId).length };
  }

  function chartTreeRoots() {
    if (S.onlyWeak || S.branchOnlyId) { return (S.filterTree && S.filterTree.roots) || []; }
    return (S.tree && S.tree.roots) || [];
  }

  /* 遮盖自测：根节点和「有子节点的一级分支」保留作为提示，其余节点先遮住。 */
  function isNodeMasked(id) {
    if (!S.recallMode || !S.tree || !S.tree.byId[id]) { return false; }
    if (S.revealed[id]) { return false; }
    if (!S.tree.parent[id]) { return false; }
    var node = S.tree.byId[id];
    var pid = S.tree.parent[id];
    if (pid && !S.tree.parent[pid] && node.children && node.children.length) { return false; }
    return true;
  }

  function updateMasteryUI() {
    var counts = masteryCounts();
    var countEl = $('kbMasteryCount');
    if (countEl) {
      countEl.textContent = counts.total
        ? ('已标记 ' + counts.total + '：会 ' + counts.known + ' · 模糊 ' + counts.fuzzy + ' · 不会 ' + counts.unknown)
        : '';
    }
    var weakBtn = $('kbOnlyWeakBtn');
    if (weakBtn) {
      var weak = counts.fuzzy + counts.unknown;
      weakBtn.classList.toggle('on', !!S.onlyWeak);
      weakBtn.setAttribute('aria-pressed', S.onlyWeak ? 'true' : 'false');
      weakBtn.textContent = '只看没掌握' + (weak ? '（' + weak + '）' : '');
    }
    var recallBtn = $('kbRecallBtn');
    if (recallBtn) {
      recallBtn.classList.toggle('on', !!S.recallMode);
      recallBtn.setAttribute('aria-pressed', S.recallMode ? 'true' : 'false');
    }
    var resetBtn = $('kbRecallResetBtn');
    if (resetBtn) { resetBtn.classList.toggle('hide', !S.recallMode); }
    updateBranchOnlyUI();
    scheduleMapBar();
  }

  function updateBranchOnlyUI() {
    var btn = $('kbBranchOnlyBtn');
    if (!btn) { return; }
    var on = !!S.branchOnlyId;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = on ? '恢复显示全部分支' : '只显示选中节点的分支，其他分支遮盖起来';
    scheduleMapBar();
  }

  function closeNodePanel() {
    var panel = $('kbNodePanel');
    if (panel) { panel.classList.add('hide'); }
    S.nodePanelNodeId = null;
    clearNodeSelection();
  }

  var NODE_FONT_KEY = 'tb_kb_node_font';
  var NODE_FONT_OPTIONS = ['normal', 'large', 'xlarge'];

  function readNodeFont() {
    try {
      var value = window.localStorage.getItem(NODE_FONT_KEY);
      if (NODE_FONT_OPTIONS.indexOf(value) >= 0) { return value; }
    } catch (e) { /* 忽略 */ }
    return 'normal';
  }

  function syncNodeFontUI() {
    var panel = $('kbNodePanel');
    if (!panel) { return; }
    var cur = NODE_FONT_OPTIONS.indexOf(S.nodeFont) >= 0 ? S.nodeFont : 'normal';
    panel.setAttribute('data-font', cur);
    var btns = panel.querySelectorAll('[data-node-font]');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-node-font') === cur;
      btns[i].classList.toggle('on', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function setNodeFont(name) {
    if (NODE_FONT_OPTIONS.indexOf(name) < 0) { return; }
    S.nodeFont = name;
    try { window.localStorage.setItem(NODE_FONT_KEY, name); } catch (e) { /* 忽略 */ }
    syncNodeFontUI();
  }

  function clearFocusState() {
    S.focus = null;
    S.nodeSource = null;
    S.sourceFocus = null;
    S.quiz = null;
    S.quizSeq += 1;
    closeNodeMenu();
    closeNodePanel();
    updateFocusUI();
    if (S.rightMode === 'source') { renderSourcePane(); }
  }

  function resetLearningState(mastery) {
    if (S.feyn && S.feyn.open) { closeFeynman({ force: true }); }
    if (S.anim && S.anim.open) { closeNodeAnim({ force: true }); }
    closeNodeMenu();
    var hadSourceFocus = !!S.sourceFocus;
    S.mastery = mastery || {};
    S.masterySeq = {};
    S.onlyWeak = false;
    S.branchOnlyId = '';
    S.filterTree = null;
    S.recallMode = false;
    S.revealed = {};
    S.sourceCache = {};
    S.sourceFocus = null;
    S.nodeSource = null;
    S.nodePanelNodeId = null;
    S.quiz = null;
    S.quizSeq += 1;
    closeNodePanel();
    updateMasteryUI();
    if (hadSourceFocus && S.rightMode === 'source') { renderSourcePane(); }
  }

  function refreshMapView() {
    if (!S.doc || S.view === 'graph') { return; }
    if (S.doc.nodes && S.doc.nodes.length) { renderMap(); }
    else if (S.tree) { drawChart(); }
  }

  function fetchNodeSource(id) {
    if (!S.doc || !S.tree || !S.tree.byId[id]) { return; }
    var docId = S.doc.id;
    var loading = { nodeId: id, loading: true, error: '', items: [] };
    S.sourceCache[id] = loading;
    if (S.focus && S.focus.id === id) {
      S.nodeSource = loading;
      renderNodePanel();
    }
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/node-source', { nodeId: id }).then(function (data) {
      if (!S.doc || S.doc.id !== docId) { return; }
      var result = { nodeId: id, loading: false, error: '', items: (data && data.sources) || [] };
      S.sourceCache[id] = result;
      if (S.focus && S.focus.id === id) {
        S.nodeSource = result;
        renderNodePanel();
      }
      if (S.rightMode === 'source' && S.sourceFocus &&
          S.sourceFocus.docId === docId && S.sourceFocus.nodeId === id) {
        renderSourcePane();
      }
    }).catch(function (err) {
      if (!S.doc || S.doc.id !== docId) { return; }
      var result = { nodeId: id, loading: false, error: errMsg(err), items: [] };
      S.sourceCache[id] = result;
      if (S.focus && S.focus.id === id) {
        S.nodeSource = result;
        renderNodePanel();
      }
      if (S.rightMode === 'source' && S.sourceFocus &&
          S.sourceFocus.docId === docId && S.sourceFocus.nodeId === id) {
        renderSourcePane();
      }
    });
  }

  function openNodePanel(id) {
    if (!S.doc || !S.tree || !S.tree.byId[id]) { return; }
    closeNodeMenu();
    ensureAnnotationsLoaded(false);
    if (!S.focus || S.focus.id !== id) {
      setFocus(id, { force: true, keepPanel: true });
    }
    if (!S.focus || S.focus.id !== id) { return; }
    var panel = $('kbNodePanel');
    if (panel) { panel.classList.remove('hide'); }
    var cached = S.sourceCache[id];
    if (cached) {
      S.nodeSource = cached;
      renderNodePanel();
      return;
    }
    S.nodeSource = null;
    renderNodePanel();
    fetchNodeSource(id);
  }

  function setMastery(id, level) {
    if (!S.doc || !S.tree || !S.tree.byId[id]) { return; }
    var docId = S.doc.id;
    var prev = masteryOf(id);
    var next = prev === level ? '' : level;
    var seq = (S.masterySeq[id] || 0) + 1;
    S.masterySeq[id] = seq;
    if (next) { S.mastery[id] = next; } else { delete S.mastery[id]; }

    buildFilterTree();
    var removedFocus = false;
    if (S.onlyWeak && S.focus && S.filterTree && !S.filterTree.byId[S.focus.id]) {
      clearFocusState();
      removedFocus = true;
    }
    if (!removedFocus) { renderNodePanel(); }
    syncFeynMastery(id);
    updateMasteryUI();
    refreshMapView();

    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/mastery', {
      nodeId: id,
      level: next
    }).then(function (data) {
      if (seq !== S.masterySeq[id]) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      var applied = (data && typeof data.level === 'string') ? data.level : next;
      if (applied) { S.mastery[id] = applied; } else { delete S.mastery[id]; }
      S.doc.mastery = S.mastery;
      buildFilterTree();
      if (S.onlyWeak && S.focus && (!S.filterTree || !S.filterTree.byId[S.focus.id])) {
        clearFocusState();
      } else if (S.focus) {
        renderNodePanel();
      }
      syncFeynMastery(id);
      updateMasteryUI();
      refreshMapView();
    }).catch(function (err) {
      if (seq !== S.masterySeq[id]) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      if (prev) { S.mastery[id] = prev; } else { delete S.mastery[id]; }
      buildFilterTree();
      syncFeynMastery(id);
      updateMasteryUI();
      if (S.focus) { renderNodePanel(); }
      refreshMapView();
      toast('保存掌握度失败：' + errMsg(err), true);
    });
  }

  function startBranchQuiz(id) {
    if (!S.doc || !S.tree || !S.tree.byId[id]) { return; }
    var docId = S.doc.id;
    S.quizSeq += 1;
    var seq = S.quizSeq;
    S.quiz = {
      nodeId: id, loading: true, error: '', questions: [],
      index: 0, selected: null, checked: false, correct: 0, done: false
    };
    renderNodePanel();
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/quiz', { nodeId: id }).then(function (data) {
      if (seq !== S.quizSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      S.quiz = {
        nodeId: id, loading: false, error: '',
        questions: (data && data.questions) || [],
        index: 0, selected: null, checked: false, correct: 0, done: false
      };
      if (!S.quiz.questions.length) {
        S.quiz.error = '这次没有生成可用题目，请再试一次。';
      }
      if (S.focus && S.focus.id === id) { renderNodePanel(); }
    }).catch(function (err) {
      if (seq !== S.quizSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      S.quiz = {
        nodeId: id, loading: false, error: errMsg(err), questions: [],
        index: 0, selected: null, checked: false, correct: 0, done: false
      };
      if (S.focus && S.focus.id === id) { renderNodePanel(); }
    });
  }

  function optionKey(index) {
    var i = Number(index);
    if (!isFinite(i) || i < 0 || i > 25) { return '?'; }
    return String.fromCharCode(65 + i);
  }

  function renderBranchQuiz(sec, q, node) {
    var total = q.questions.length;
    if (q.done) {
      var summary = el('div', 'npq-summary');
      summary.appendChild(el('div', 'npq-score', '本轮答对 ' + q.correct + ' / ' + total + ' 题'));
      var pct = total ? Math.round(q.correct * 100 / total) : 0;
      summary.appendChild(el('div', 'npq-score-sub',
        pct >= 80 ? '掌握得不错，可以标记为「会」了。'
          : (pct >= 50 ? '还有模糊的细节，建议回到原文再看一眼。'
            : '这个分支还不熟，建议先看原文依据再重考。')));
      sec.appendChild(summary);
      var acts = el('div', 'npq-actions');
      var retry = el('button', 'np-btn np-btn-main', '再考一次');
      retry.type = 'button';
      retry.addEventListener('click', function () {
        if (S.quiz !== q) { return; }
        q.index = 0; q.selected = null; q.checked = false; q.correct = 0; q.done = false;
        renderNodePanel();
      });
      acts.appendChild(retry);
      var regen = el('button', 'np-btn', '换一组新题');
      regen.type = 'button';
      regen.addEventListener('click', function () { startBranchQuiz(node.id); });
      acts.appendChild(regen);
      sec.appendChild(acts);
      return;
    }

    var idx = Math.max(0, Math.min(q.index, total - 1));
    var item = q.questions[idx];
    if (!item || !item.options || !item.options.length) {
      sec.appendChild(el('div', 'np-note', '题目数据不完整，请换一组新题。'));
      var regenBad = el('button', 'np-btn', '换一组新题');
      regenBad.type = 'button';
      regenBad.addEventListener('click', function () { startBranchQuiz(node.id); });
      sec.appendChild(regenBad);
      return;
    }

    var top = el('div', 'npq-top');
    top.appendChild(el('span', 'npq-progress', '第 ' + (idx + 1) + ' / ' + total + ' 题'));
    var regenTop = el('button', 'npq-regen', '换一组');
    regenTop.type = 'button';
    regenTop.addEventListener('click', function () { startBranchQuiz(node.id); });
    top.appendChild(regenTop);
    sec.appendChild(top);

    sec.appendChild(el('div', 'npq-stem', item.stem || ''));

    var opts = el('div', 'npq-options');
    item.options.forEach(function (text, i) {
      var btn = el('button', 'npq-opt');
      btn.type = 'button';
      btn.appendChild(el('span', 'npq-opt-key', optionKey(i)));
      btn.appendChild(el('span', 'npq-opt-text', text));
      if (q.checked) {
        btn.disabled = true;
        if (i === item.answer) { btn.classList.add('right'); }
        else if (i === q.selected) { btn.classList.add('wrong'); }
      } else if (i === q.selected) {
        btn.classList.add('on');
      }
      btn.addEventListener('click', function () {
        if (q.checked || S.quiz !== q) { return; }
        q.selected = i;
        renderNodePanel();
      });
      opts.appendChild(btn);
    });
    sec.appendChild(opts);

    if (!q.checked) {
      var submit = el('button', 'np-btn np-btn-main', '提交答案');
      submit.type = 'button';
      submit.disabled = q.selected == null;
      submit.addEventListener('click', function () {
        if (q.selected == null || S.quiz !== q) { return; }
        q.checked = true;
        if (q.selected === item.answer) { q.correct += 1; }
        renderNodePanel();
      });
      sec.appendChild(submit);
    } else {
      var right = q.selected === item.answer;
      var fb = el('div', 'npq-feedback ' + (right ? 'ok' : 'err'));
      fb.appendChild(el('div', 'npq-verdict', right
        ? '回答正确 ✓'
        : ('回答错误，正确答案是 ' + optionKey(item.answer) + '。')));
      if (item.explanation) { fb.appendChild(el('div', 'npq-explain', item.explanation)); }
      if (item.point) { fb.appendChild(el('div', 'npq-point', '考点：' + item.point)); }
      sec.appendChild(fb);
      var next = el('button', 'np-btn np-btn-main', idx >= total - 1 ? '查看结果' : '下一题');
      next.type = 'button';
      next.addEventListener('click', function () {
        if (S.quiz !== q) { return; }
        if (idx >= total - 1) { q.done = true; }
        else { q.index = idx + 1; q.selected = null; q.checked = false; }
        renderNodePanel();
      });
      sec.appendChild(next);
    }
  }

  function renderNodePanel() {
    var panel = $('kbNodePanel');
    var body = $('kbNodeBody');
    if (!panel || !body) { return; }
    if (!S.doc || !S.tree || !S.focus || !S.tree.byId[S.focus.id]) {
      panel.classList.add('hide');
      clearNodeSelection();
      return;
    }
    if (panel.classList.contains('hide') && S.nodePanelNodeId !== S.focus.id) {
      return;
    }
    var id = S.focus.id;
    var node = S.tree.byId[id];
    var sameNode = S.nodePanelNodeId === id;
    if (!sameNode) { clearNodeSelection(); }
    var prevScroll = sameNode ? body.scrollTop : 0;
    panel.classList.remove('hide');
    body.textContent = '';

    var full = nodePath(id);
    var head = el('div', 'np-head');
    head.appendChild(el('h4', 'np-title', node.text || '（未命名节点）'));
    var pathText = full.length > 1 ? full.slice(0, -1).join(' › ') : '根节点';
    var pathEl = el('div', 'np-path', pathText);
    pathEl.title = full.join(' › ');
    head.appendChild(pathEl);
    body.appendChild(head);

    /* 掌握度标记 */
    var msec = el('div', 'np-sec');
    msec.appendChild(el('div', 'np-sec-title', '掌握度（再点一次可取消）'));
    var mbtns = el('div', 'np-mastery');
    var cur = masteryOf(id);
    MASTERY_ORDER.forEach(function (level) {
      var b = el('button', 'np-mbtn ' + level + (cur === level ? ' on' : ''), MASTERY_LABEL[level]);
      b.type = 'button';
      b.setAttribute('aria-pressed', cur === level ? 'true' : 'false');
      b.addEventListener('click', function () { setMastery(id, level); });
      mbtns.appendChild(b);
    });
    msec.appendChild(mbtns);
    body.appendChild(msec);

    /* 原文依据 */
    var ssec = el('div', 'np-sec');
    ssec.appendChild(el('div', 'np-sec-title', '原文依据'));
    var src = (S.nodeSource && S.nodeSource.nodeId === id) ? S.nodeSource : null;
    if (!src || src.loading) {
      var loadingEl = el('div', 'np-note');
      loadingEl.appendChild(el('span', 'np-spinner'));
      loadingEl.appendChild(document.createTextNode('正在查找对应原文…'));
      ssec.appendChild(loadingEl);
    } else if (src.error) {
      ssec.appendChild(el('div', 'np-err', '原文查找失败：' + src.error));
      var srcRetry = el('button', 'np-btn', '重试');
      srcRetry.type = 'button';
      srcRetry.addEventListener('click', function () { fetchNodeSource(id); });
      ssec.appendChild(srcRetry);
    } else if (!src.items.length) {
      ssec.appendChild(el('div', 'np-note', '没有找到明显对应的原文段落，可以结合文档内容自行核对。'));
    } else {
      src.items.forEach(function (item) {
        var card = el('div', 'np-src');
        var heading = item.heading || '正文';
        card.appendChild(el('div', 'np-src-head',
          '第 ' + ((Number(item.seq) || 0) + 1) + ' 段 · ' + heading));
        var srcBody = el('div', 'np-src-body source-rendered');
        sourceRenderContent(srcBody, item.text || '', null);
        applyAnnotations(srcBody);
        card.appendChild(srcBody);
        ssec.appendChild(card);
      });
    }
    body.appendChild(ssec);

    /* 分支出题 */
    var qsec = el('div', 'np-sec np-quiz-sec');
    qsec.appendChild(el('div', 'np-sec-title', '分支出题'));
    var q = (S.quiz && S.quiz.nodeId === id) ? S.quiz : null;
    if (!q) {
      qsec.appendChild(el('div', 'np-note', '根据这个分支的原文内容生成 5 道单选题，检测是否真的掌握。'));
      var startBtn = el('button', 'np-btn np-btn-main', '就这个分支出题');
      startBtn.type = 'button';
      startBtn.addEventListener('click', function () { startBranchQuiz(id); });
      qsec.appendChild(startBtn);
    } else if (q.loading) {
      var qload = el('div', 'np-note');
      qload.appendChild(el('span', 'np-spinner'));
      qload.appendChild(document.createTextNode('正在根据这个分支的原文出题…'));
      qsec.appendChild(qload);
    } else if (q.error) {
      qsec.appendChild(el('div', 'np-err', q.error));
      var qretry = el('button', 'np-btn np-btn-main', '重新出题');
      qretry.type = 'button';
      qretry.addEventListener('click', function () { startBranchQuiz(id); });
      qsec.appendChild(qretry);
    } else if (q.questions && q.questions.length) {
      renderBranchQuiz(qsec, q, node);
    }
    body.appendChild(qsec);

    body.scrollTop = prevScroll;
    S.nodePanelNodeId = id;
    syncNodeMarkBar();
  }

  /* ---------------- 导图节点右键菜单 ---------------- */
  function closeNodeMenu() {
    var menu = $('kbNodeMenu');
    if (menu) { menu.classList.add('hide'); }
    S.nodeMenu = { open: false, nodeId: null };
  }

  function showNodeMenu(id, x, y) {
    var menu = $('kbNodeMenu');
    if (!menu || !S.tree || !S.tree.byId[id]) { return; }
    if (isNodeMasked(id)) { closeNodeMenu(); return; }
    var node = S.tree.byId[id];
    var full = nodePath(id);
    var title = $('kbNodeMenuTitle');
    var pathEl = $('kbNodeMenuPath');
    if (title) { title.textContent = node.text || '（未命名节点）'; }
    if (pathEl) {
      pathEl.textContent = full.length > 1 ? full.slice(0, -1).join(' › ') : '根节点';
      pathEl.title = full.join(' › ');
    }
    var noteCount = countOfNode(id);
    var noteLabel = $('kbMenuNoteLabel');
    var noteSub = $('kbMenuNoteSub');
    if (noteLabel) {
      noteLabel.textContent = noteCount ? ('查看笔记（' + noteCount + '）') : '记笔记';
    }
    if (noteSub) {
      noteSub.textContent = noteCount
        ? ('这个节点已有 ' + noteCount + ' 条笔记，点开查看或继续写')
        : '给这个节点写一条纯文本笔记';
    }
    var branchBtn = $('kbMenuBranch');
    if (branchBtn) {
      var kids = node.children || [];
      branchBtn.classList.toggle('hide', !kids.length);
      var label = branchBtn.querySelector('strong');
      if (label) {
        label.textContent = (node.collapsed ? '展开分支' : '收起分支') + '（' + kids.length + ' 个子节点）';
      }
    }
    menu.classList.remove('hide');
    menu.style.left = '0px';
    menu.style.top = '0px';
    var rect = menu.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    var vh = window.innerHeight || document.documentElement.clientHeight || 768;
    var left = Math.max(8, Math.min(Number(x) || 0, vw - rect.width - 8));
    var top = Math.max(8, Math.min(Number(y) || 0, vh - rect.height - 8));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    S.nodeMenu = { open: true, nodeId: id };
    var first = $('kbMenuFeynman');
    if (first) {
      try { first.focus({ preventScroll: true }); } catch (e) { first.focus(); }
    }
  }

  function menuPointFromEvent(p) {
    var ev = p && p.event;
    var raw = ev && ev.event ? ev.event : ev;
    var x = raw ? Number(raw.clientX) : NaN;
    var y = raw ? Number(raw.clientY) : NaN;
    if (!isFinite(x) || !isFinite(y)) {
      var box = $('kbMapBox');
      if (box) {
        var rect = box.getBoundingClientRect();
        x = rect.left + rect.width / 2;
        y = rect.top + rect.height / 2;
      } else {
        x = 100;
        y = 100;
      }
    }
    return { x: x, y: y };
  }

  /* 非全屏时被省略号截断的节点，单击后在节点下方弹出完整文字。 */
  function closeLabelPop() {
    var pop = $('kbLabelPop');
    if (pop) { pop.classList.add('hide'); }
  }

  function showLabelPop(id, x, y) {
    var pop = $('kbLabelPop');
    if (!pop || !S.tree || !S.tree.byId[id]) { return; }
    var node = S.tree.byId[id];
    var full = node.text ? String(node.text) : '';
    if (!full) { return; }
    pop.textContent = full;
    pop.classList.remove('hide');
    var w = pop.offsetWidth || 220;
    var h = pop.offsetHeight || 40;
    var left = Math.min(Math.max(8, x - 12), Math.max(8, window.innerWidth - w - 8));
    var top = y + 14;
    if (top + h > window.innerHeight - 8) { top = Math.max(8, y - h - 14); }
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }

  /* ---------------- 费曼学习法弹窗 ---------------- */
  var FEYNMAN_MAX = 4000;
  var FEYNMAN_AUD_MAX = 40;

  function feynDraftKey(docId, nodeId) {
    return 'tb_kb_feyn_draft_' + docId + '_' + nodeId;
  }

  function readFeynDraft(docId, nodeId) {
    try {
      var raw = window.localStorage.getItem(feynDraftKey(docId, nodeId));
      if (!raw) { return null; }
      var data = JSON.parse(raw);
      if (!data || typeof data !== 'object') { return null; }
      var text = typeof data.text === 'string' ? data.text : '';
      var audience = typeof data.audience === 'string' ? data.audience : '';
      if (!text && !audience) { return null; }
      return {
        text: text.slice(0, FEYNMAN_MAX),
        audience: audience.slice(0, FEYNMAN_AUD_MAX)
      };
    } catch (e) { return null; }
  }

  function saveFeynDraft() {
    var f = S.feyn;
    if (!f || !f.docId || !f.nodeId) { return; }
    try {
      var text = String(f.explanation || '');
      var audience = String(f.audience || '');
      if (!text && !audience) {
        window.localStorage.removeItem(feynDraftKey(f.docId, f.nodeId));
        return;
      }
      window.localStorage.setItem(feynDraftKey(f.docId, f.nodeId), JSON.stringify({
        text: text, audience: audience
      }));
    } catch (e) { /* 忽略本地草稿写入失败 */ }
  }

  function maxFeynVersion(rounds) {
    var max = 0;
    (rounds || []).forEach(function (r) {
      var v = Number(r && r.version) || 0;
      if (v > max) { max = v; }
    });
    return max;
  }

  function findFeynRound(rounds, id) {
    if (!rounds || !id) { return null; }
    for (var i = 0; i < rounds.length; i++) {
      if (rounds[i] && rounds[i].id === id) { return rounds[i]; }
    }
    return null;
  }

  function setFeynStep(node, on, done) {
    if (!node) { return; }
    node.classList.toggle('on', !!on);
    node.classList.toggle('done', !!done);
  }

  function scrollFeynTo(body, target, offset) {
    if (!body || !target) { return; }
    var top = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    body.scrollTop = Math.max(0, top - (offset || 12));
  }

  function closeFeynman(opts) {
    if (!S.feyn || !S.feyn.open) { return true; }
    if (!(opts && opts.force) && S.feyn.dirty && !S.feyn.submitting) {
      var ok = window.confirm('这段讲解还没提交给 AI。关闭后会保留草稿，确定关闭吗？');
      if (!ok) { return false; }
    }
    saveFeynDraft();
    cancelFeynVoice();
    S.feynVoiceSeq = null;
    S.feyn.open = false;
    S.feynSeq += 1;
    var mask = $('kbFeynMask');
    if (mask) { mask.classList.add('hide'); }
    document.body.classList.remove('kb-feyn-open');
    S.feyn = null;
    return true;
  }

  function openFeynman(id) {
    if (!S.doc || !S.tree || !S.tree.byId[id]) { return; }
    closeNodeMenu();
    if (S.feyn && S.feyn.open) {
      if (!closeFeynman({ force: true })) { return; }
    }
    if (!S.focus || S.focus.id !== id) {
      setFocus(id, { force: true, keepPanel: true });
    }
    if (!S.focus || S.focus.id !== id) { return; }
    var node = S.tree.byId[id];
    var full = nodePath(id);
    S.feynSeq += 1;
    var seq = S.feynSeq;
    S.feyn = {
      open: true, seq: seq, docId: S.doc.id, nodeId: id,
      nodeText: node.text || '', path: full.slice(0, -1),
      loading: true, error: '',
      outline: '', sources: [],
      rounds: [], card: null,
      explanation: '', audience: '',
      submitting: false, errorSubmit: '',
      cardBusy: false, errorCard: '',
      activeRoundId: null, feedback: null,
      dirty: false, showHistory: false
    };
    var draft = readFeynDraft(S.doc.id, id);
    if (draft) {
      S.feyn.explanation = draft.text || '';
      S.feyn.audience = draft.audience || '';
    }
    var body = $('kbFeynBody');
    if (body) { body.scrollTop = 0; }
    document.body.classList.add('kb-feyn-open');
    renderFeynman();
    loadFeynmanState(S.doc.id, id, seq);
  }

  function loadFeynmanState(docId, nodeId, seq) {
    api('/kb/api/docs/' + encodeURIComponent(docId) + '/feynman?nodeId=' +
        encodeURIComponent(nodeId)).then(function (data) {
      if (!S.feyn || !S.feyn.open || S.feyn.seq !== seq) { return; }
      if (S.feyn.docId !== docId || S.feyn.nodeId !== nodeId) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      var f = S.feyn;
      f.loading = false;
      f.error = '';
      if (data && data.node) {
        if (data.node.text) { f.nodeText = String(data.node.text); }
        if (Array.isArray(data.node.path)) { f.path = data.node.path; }
      }
      f.outline = (data && typeof data.outline === 'string') ? data.outline : '';
      f.sources = (data && Array.isArray(data.sources)) ? data.sources : [];
      f.rounds = (data && Array.isArray(data.rounds)) ? data.rounds : [];
      f.card = (data && data.card) || null;
      var draft = readFeynDraft(docId, nodeId);
      if (!f.explanation && draft && draft.text) { f.explanation = draft.text; }
      if (!f.audience && draft && draft.audience) { f.audience = draft.audience; }
      if (!String(f.explanation || '').trim() && f.rounds.length) {
        f.explanation = String(f.rounds[0].explanation || '');
      }
      if (f.rounds.length) {
        var keep = findFeynRound(f.rounds, f.activeRoundId);
        if (!keep) {
          f.activeRoundId = f.rounds[0].id;
          f.feedback = f.rounds[0].feedback || null;
        }
      }
      renderFeynman();
    }).catch(function (err) {
      if (!S.feyn || !S.feyn.open || S.feyn.seq !== seq) { return; }
      if (S.feyn.docId !== docId || S.feyn.nodeId !== nodeId) { return; }
      S.feyn.loading = false;
      S.feyn.error = errMsg(err);
      renderFeynman();
    });
  }

  function retryFeynmanLoad() {
    var f = S.feyn;
    if (!f || !f.open) { return; }
    f.loading = true;
    f.error = '';
    renderFeynman();
    loadFeynmanState(f.docId, f.nodeId, f.seq);
  }

  function syncFeynMastery(nodeId) {
    if (!S.feyn || !S.feyn.open || S.feyn.nodeId !== nodeId) { return; }
    var cur = masteryOf(nodeId);
    var btns = document.querySelectorAll('#kbFeynBody .feyn-mbtn');
    Array.prototype.forEach.call(btns, function (btn) {
      var level = btn.getAttribute('data-level') || '';
      var on = level === cur;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function feynCiteNodes(num, src) {
    var wrap = el('span', 'feyn-cite-wrap');
    var btn = el('button', 'feyn-cite', '[' + num + ']');
    btn.type = 'button';
    btn.title = '查看第 ' + num + ' 条原文摘录';
    btn.setAttribute('aria-label', '查看原文摘录 ' + num);
    var pop = el('span', 'feyn-cite-box');
    pop.hidden = true;
    pop.appendChild(el('span', 'feyn-cite-head',
      '第 ' + ((Number(src.seq) || 0) + 1) + ' 段' + (src.heading ? ' · ' + src.heading : '')));
    pop.appendChild(el('span', 'feyn-cite-body', src.text || ''));
    btn.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) { ev.stopPropagation(); }
      pop.hidden = !pop.hidden;
      btn.classList.toggle('on', !pop.hidden);
    });
    wrap.appendChild(btn);
    return { wrap: wrap, pop: pop };
  }

  function appendFeynRich(parent, text, sources) {
    var s = String(text || '');
    if (!s) { return; }
    var map = {};
    (sources || []).forEach(function (item) {
      if (item && item.n != null) { map[Number(item.n)] = item; }
    });
    var re = /\[(\d{1,3})\]/g;
    var last = 0;
    var m;
    while ((m = re.exec(s))) {
      if (m.index > last) {
        parent.appendChild(document.createTextNode(s.slice(last, m.index)));
      }
      var num = Number(m[1]);
      var src = map[num];
      if (src) {
        var nodes = feynCiteNodes(num, src);
        parent.appendChild(nodes.wrap);
        parent.appendChild(nodes.pop);
      } else {
        parent.appendChild(document.createTextNode(m[0]));
      }
      last = re.lastIndex;
    }
    if (last < s.length) {
      parent.appendChild(document.createTextNode(s.slice(last)));
    }
  }

  function updateFeynSubmitUI() {
    var f = S.feyn;
    if (!f) { return; }
    var ta = $('kbFeynInput');
    var btn = $('kbFeynSubmit');
    var count = $('kbFeynCount');
    var len = ta ? ta.value.length : String(f.explanation || '').length;
    if (count) { count.textContent = len + ' / ' + FEYNMAN_MAX + ' 字'; }
    if (!btn) { return; }
    if (f.submitting) {
      btn.disabled = true;
      btn.textContent = '';
      btn.appendChild(el('span', 'np-spinner'));
      btn.appendChild(document.createTextNode('AI 正在听你讲…'));
    } else {
      btn.disabled = !String(f.explanation || '').trim();
      btn.textContent = (f.rounds && f.rounds.length) ? '提交这一轮' : '提交给 AI 反馈';
    }
  }

  function saveFeynDraftFromInputs() {
    var f = S.feyn;
    if (!f) { return; }
    var ta = $('kbFeynInput');
    if (ta) { f.explanation = ta.value; }
    var aud = $('kbFeynAudience');
    if (aud) { f.audience = aud.value; }
  }

  function submitFeynman() {
    var f = S.feyn;
    if (!f || !f.open || f.submitting) { return; }
    saveFeynDraftFromInputs();
    var text = String(f.explanation || '').trim();
    if (!text) {
      toast('先写下你的讲解，再让 AI 反馈', true);
      var ta0 = $('kbFeynInput');
      if (ta0) { ta0.focus(); }
      return;
    }
    cancelFeynVoice();
    var docId = f.docId;
    var nodeId = f.nodeId;
    var seq = f.seq;
    var audience = String(f.audience || '').trim().slice(0, FEYNMAN_AUD_MAX);
    saveFeynDraft();
    f.submitting = true;
    f.errorSubmit = '';
    renderFeynman();
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/feynman', {
      nodeId: nodeId,
      explanation: text,
      audience: audience
    }).then(function (data) {
      if (!S.feyn || !S.feyn.open || S.feyn.seq !== seq) { return; }
      if (S.feyn.docId !== docId || S.feyn.nodeId !== nodeId) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      var f2 = S.feyn;
      f2.submitting = false;
      var round = data && data.round;
      if (round) {
        f2.rounds = (f2.rounds || []).filter(function (r) { return r.id !== round.id; });
        f2.rounds.unshift(round);
        f2.activeRoundId = round.id;
        f2.feedback = round.feedback || null;
      }
      f2.dirty = false;
      f2.errorSubmit = '';
      saveFeynDraft();
      renderFeynman();
      toast(round && round.passed
        ? '这一轮通过啦，可以生成费曼卡片了'
        : 'AI 反馈好了，按追问再讲一轮吧');
      setTimeout(function () {
        if (!S.feyn || S.feyn.seq !== seq) { return; }
        var body = $('kbFeynBody');
        var fb = body ? body.querySelector('.feyn-fb') : null;
        scrollFeynTo(body, fb, 12);
      }, 30);
    }).catch(function (err) {
      if (!S.feyn || !S.feyn.open || S.feyn.seq !== seq) { return; }
      if (S.feyn.docId !== docId || S.feyn.nodeId !== nodeId) { return; }
      S.feyn.submitting = false;
      S.feyn.errorSubmit = errMsg(err);
      saveFeynDraft();
      renderFeynman();
      toast('AI 反馈失败：' + errMsg(err), true);
    });
  }

  function generateFeynCard() {
    var f = S.feyn;
    if (!f || !f.open || f.cardBusy) { return; }
    saveFeynDraftFromInputs();
    saveFeynDraft();
    var docId = f.docId;
    var nodeId = f.nodeId;
    var seq = f.seq;
    f.cardBusy = true;
    f.errorCard = '';
    renderFeynman();
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/feynman/card', {
      nodeId: nodeId
    }).then(function (data) {
      if (!S.feyn || !S.feyn.open || S.feyn.seq !== seq) { return; }
      if (S.feyn.docId !== docId || S.feyn.nodeId !== nodeId) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      S.feyn.cardBusy = false;
      S.feyn.card = (data && data.card) || null;
      S.feyn.errorCard = '';
      renderFeynman();
      toast('费曼卡片已生成并保存');
      setTimeout(function () {
        if (!S.feyn || S.feyn.seq !== seq) { return; }
        var body = $('kbFeynBody');
        var cs = body ? body.querySelector('.feyn-card-sec') : null;
        scrollFeynTo(body, cs, 12);
      }, 30);
    }).catch(function (err) {
      if (!S.feyn || !S.feyn.open || S.feyn.seq !== seq) { return; }
      if (S.feyn.docId !== docId || S.feyn.nodeId !== nodeId) { return; }
      S.feyn.cardBusy = false;
      S.feyn.errorCard = errMsg(err);
      renderFeynman();
      toast('生成费曼卡片失败：' + errMsg(err), true);
    });
  }

  function loadFeynRoundForEdit(round) {
    var f = S.feyn;
    if (!f || !round) { return; }
    f.explanation = String(round.explanation || '');
    f.dirty = true;
    f.showHistory = true;
    saveFeynDraft();
    renderFeynman();
    var ta = $('kbFeynInput');
    if (ta) {
      ta.focus();
      try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) { /* 忽略 */ }
      var sec = ta.closest ? ta.closest('.feyn-sec') : null;
      var body = $('kbFeynBody');
      scrollFeynTo(body, sec, 12);
    }
  }

  function renderFeynmanFeedback(body, f) {
    var round = findFeynRound(f.rounds, f.activeRoundId);
    var fb = f.feedback || (round && round.feedback) || null;
    if (!fb) { return; }
    var passed = !!fb.passed;
    var sec = el('section', 'feyn-sec feyn-fb ' + (passed ? 'feyn-fb-pass' : 'feyn-fb-fail'));
    var titleRow = el('div', 'feyn-sec-title-row');
    titleRow.appendChild(el('div', 'feyn-sec-title',
      'AI 反馈' + (round ? ' · 第 ' + round.version + ' 轮' : '')));
    titleRow.appendChild(badge(passed ? '通过' : '再讲一轮', passed ? 'ok' : 'warn'));
    sec.appendChild(titleRow);

    if (fb.verdict) {
      var verdict = el('div', 'feyn-verdict');
      appendFeynRich(verdict, fb.verdict, f.sources);
      sec.appendChild(verdict);
    }

    var covered = Array.isArray(fb.covered) ? fb.covered : [];
    if (covered.length) {
      sec.appendChild(el('div', 'feyn-group-title', '你讲清楚了'));
      var ul = el('ul', 'feyn-list');
      covered.forEach(function (item) {
        var li = el('li', '');
        appendFeynRich(li, item, f.sources);
        ul.appendChild(li);
      });
      sec.appendChild(ul);
    }

    var gaps = Array.isArray(fb.gaps) ? fb.gaps : [];
    if (gaps.length) {
      sec.appendChild(el('div', 'feyn-group-title', passed ? '可以再补的细节' : '需要补全与追问'));
      gaps.forEach(function (gap) {
        var box = el('div', 'feyn-gap');
        if (gap && gap.point) {
          var p = el('div', 'feyn-gap-point');
          appendFeynRich(p, gap.point, f.sources);
          box.appendChild(p);
        }
        if (gap && gap.question) {
          var q = el('div', 'feyn-follow');
          q.appendChild(el('b', '', '追问：'));
          appendFeynRich(q, gap.question, f.sources);
          box.appendChild(q);
        }
        if (box.childNodes.length) { sec.appendChild(box); }
      });
    }

    var jargon = Array.isArray(fb.jargon) ? fb.jargon : [];
    if (jargon.length) {
      sec.appendChild(el('div', 'feyn-group-title', '换成人话'));
      var tags = el('div', 'feyn-tags');
      jargon.forEach(function (word) {
        tags.appendChild(el('span', 'feyn-tag', String(word || '')));
      });
      sec.appendChild(tags);
    }

    var mis = Array.isArray(fb.misconceptions) ? fb.misconceptions : [];
    if (mis.length) {
      sec.appendChild(el('div', 'feyn-group-title', '理解偏差与纠正'));
      mis.forEach(function (item) {
        var box = el('div', 'feyn-mis');
        appendFeynRich(box, item, f.sources);
        sec.appendChild(box);
      });
    }

    if (passed && !f.card) {
      sec.appendChild(el('div', 'feyn-sub', '这一轮通过了，可以在下方生成并保存费曼卡片。'));
    } else if (!passed) {
      sec.appendChild(el('div', 'feyn-sub', '按上面的追问再讲一轮，把漏洞补上。'));
    } else if (f.card) {
      sec.appendChild(el('div', 'feyn-sub', '最新一轮已通过，可以按最新讲述重新生成卡片。'));
    }
    body.appendChild(sec);
  }

  function renderFeynCard(body, f) {
    var csec = el('section', 'feyn-sec feyn-card-sec');
    var head = el('div', 'feyn-sec-title-row');
    head.appendChild(el('div', 'feyn-sec-title', '费曼卡片'));
    if (f.card) { head.appendChild(badge('已保存', 'ok')); }
    csec.appendChild(head);

    var latest = f.rounds.length ? f.rounds[0] : null;
    var canCard = !!(latest && latest.passed);
    if (f.card) {
      var c = f.card;
      if (c.summary) { csec.appendChild(el('div', 'feyn-card-summary', c.summary)); }
      var addField = function (label, value) {
        if (!value) { return; }
        var field = el('div', 'feyn-card-field');
        field.appendChild(el('div', 'feyn-card-label', label));
        field.appendChild(el('div', 'feyn-card-text', value));
        csec.appendChild(field);
      };
      addField('大白话解释', c.plain);
      addField('生活类比', c.analogy);
      addField('适用边界', c.boundary);
      var pitfalls = Array.isArray(c.pitfalls) ? c.pitfalls : [];
      if (pitfalls.length) {
        var pf = el('div', 'feyn-card-field');
        pf.appendChild(el('div', 'feyn-card-label', '易错点'));
        var ul = el('ul', 'feyn-list');
        pitfalls.forEach(function (item) { ul.appendChild(el('li', '', String(item || ''))); });
        pf.appendChild(ul);
        csec.appendChild(pf);
      }
      addField('自测问题', c.selfCheck);
      if (c.audience) { addField('讲给谁听', c.audience); }
      var foot = el('div', 'feyn-card-foot');
      foot.appendChild(el('span', 'feyn-card-time',
        c.updatedAt ? ('更新于 ' + fmtTime(c.updatedAt)) : ''));
      if (canCard) {
        var regen = el('button', 'np-btn', f.cardBusy ? '正在重新生成…' : '按最新讲述重新生成');
        regen.type = 'button';
        regen.disabled = !!f.cardBusy;
        if (f.cardBusy) {
          regen.appendChild(el('span', 'np-spinner'));
        }
        regen.addEventListener('click', generateFeynCard);
        foot.appendChild(regen);
      }
      csec.appendChild(foot);
      if (!canCard) {
        csec.appendChild(el('div', 'feyn-sub', '最近一轮讲解还没有通过；卡片保留上一次通过的版本，补全后再重新生成。'));
      }
    } else if (canCard) {
      csec.appendChild(el('div', 'feyn-sub',
        '把刚才讲对的理解压缩成一张卡片：一句话本质、大白话解释、生活类比、适用边界和易错点。'));
      var gen = el('button', 'np-btn np-btn-main');
      gen.type = 'button';
      gen.disabled = !!f.cardBusy;
      if (f.cardBusy) {
        gen.appendChild(el('span', 'np-spinner'));
        gen.appendChild(document.createTextNode('正在生成费曼卡片…'));
      } else {
        gen.textContent = '生成费曼卡片';
      }
      gen.addEventListener('click', generateFeynCard);
      csec.appendChild(gen);
    } else {
      csec.appendChild(el('div', 'feyn-sub', '先通过一轮讲述，AI 会帮你把理解沉淀成一张费曼卡片。'));
    }
    if (f.errorCard) { csec.appendChild(el('div', 'np-err', f.errorCard)); }

    if (f.card || canCard) {
      var mrow = el('div', 'feyn-mastery-row');
      mrow.appendChild(el('div', 'feyn-mastery-label', '掌握了？顺手标记这个节点的掌握度（不会自动修改）：'));
      var cur = masteryOf(f.nodeId);
      MASTERY_ORDER.forEach(function (level) {
        var mb = el('button',
          'np-mbtn feyn-mbtn ' + level + (cur === level ? ' on' : ''), MASTERY_LABEL[level]);
        mb.type = 'button';
        mb.setAttribute('data-level', level);
        mb.setAttribute('aria-pressed', cur === level ? 'true' : 'false');
        mb.addEventListener('click', function () {
          if (!S.feyn || S.feyn.nodeId !== f.nodeId) { return; }
          setMastery(f.nodeId, level);
        });
        mrow.appendChild(mb);
      });
      csec.appendChild(mrow);
    }
    body.appendChild(csec);
  }

  function renderFeynHistory(body, f) {
    if (!f.rounds.length) { return; }
    var hist = document.createElement('details');
    hist.className = 'feyn-history';
    if (f.showHistory) { hist.open = true; }
    hist.addEventListener('toggle', function () {
      if (S.feyn && S.feyn.open && S.feyn.nodeId === f.nodeId && S.feyn.docId === f.docId) {
        S.feyn.showHistory = hist.open;
      }
    });
    hist.appendChild(el('summary', '', '历史记录（' + f.rounds.length + ' 轮）'));
    var list = el('div', 'feyn-hlist');
    f.rounds.forEach(function (round) {
      var item = el('div', 'feyn-hitem' + (round.id === f.activeRoundId ? ' on' : ''));
      var row = el('div', 'feyn-hrow');
      row.appendChild(el('span', 'feyn-htitle',
        '第 ' + (round.version || '?') + ' 轮' + (round.createdAt ? ' · ' + fmtTime(round.createdAt) : '')));
      row.appendChild(badge(round.passed ? '通过' : '未通过', round.passed ? 'ok' : 'warn'));
      item.appendChild(row);
      var verdict = round.feedback && round.feedback.verdict;
      if (verdict) { item.appendChild(el('div', 'feyn-hverdict', verdict)); }
      var acts = el('div', 'feyn-hacts');
      if (round.id !== f.activeRoundId) {
        var viewBtn = el('button', 'np-btn', '看反馈');
        viewBtn.type = 'button';
        viewBtn.addEventListener('click', function () {
          if (!S.feyn || S.feyn.seq !== f.seq) { return; }
          S.feyn.activeRoundId = round.id;
          S.feyn.feedback = round.feedback || null;
          S.feyn.showHistory = true;
          renderFeynman();
        });
        acts.appendChild(viewBtn);
      }
      var loadBtn = el('button', 'np-btn', '载入再改');
      loadBtn.type = 'button';
      loadBtn.addEventListener('click', function () {
        if (!S.feyn || S.feyn.seq !== f.seq) { return; }
        loadFeynRoundForEdit(round);
      });
      acts.appendChild(loadBtn);
      item.appendChild(acts);
      list.appendChild(item);
    });
    hist.appendChild(list);
    body.appendChild(hist);
  }

  function renderFeynman() {
    var mask = $('kbFeynMask');
    var body = $('kbFeynBody');
    var f = S.feyn;
    if (!mask || !body) { return; }
    if (!f || !f.open) {
      mask.classList.add('hide');
      document.body.classList.remove('kb-feyn-open');
      return;
    }
    mask.classList.remove('hide');
    document.body.classList.add('kb-feyn-open');
    var mic = $('kbFeynMicBtn');
    if (mic) { mic.disabled = !!(f.loading || f.error || f.submitting); }
    var prevScroll = body.scrollTop;
    var title = $('kbFeynTitle');
    var pathEl = $('kbFeynPath');
    if (title) { title.textContent = f.nodeText || '（未命名节点）'; }
    if (pathEl) {
      var pathArr = Array.isArray(f.path) ? f.path : [];
      pathEl.textContent = pathArr.length ? pathArr.join(' › ') : '根节点';
      pathEl.title = pathArr.concat([f.nodeText || '']).join(' › ');
    }
    var bestRound = f.rounds.length ? f.rounds[0] : null;
    var hasFeedback = !!(f.feedback || f.rounds.length);
    var hasPassed = !!(bestRound && bestRound.passed);
    var hasCard = !!f.card;
    setFeynStep($('kbFeynStep1'), !hasFeedback && !hasCard, hasFeedback || hasCard);
    setFeynStep($('kbFeynStep2'),
      hasFeedback && !hasCard && !hasPassed, hasCard || hasPassed);
    setFeynStep($('kbFeynStep3'), hasPassed && !hasCard, hasCard);

    body.textContent = '';
    if (f.loading) {
      var loading = el('div', 'feyn-loading');
      loading.appendChild(el('span', 'np-spinner'));
      loading.appendChild(document.createTextNode('正在读取这个节点的费曼学习记录…'));
      body.appendChild(loading);
      body.scrollTop = 0;
      return;
    }
    if (f.error) {
      var errSec = el('div', 'feyn-sec');
      errSec.appendChild(el('div', 'np-err', '加载费曼记录失败：' + f.error));
      var retry = el('button', 'np-btn np-btn-main', '重试');
      retry.type = 'button';
      retry.addEventListener('click', retryFeynmanLoad);
      errSec.appendChild(retry);
      body.appendChild(errSec);
      body.scrollTop = prevScroll;
      return;
    }

    /* 原文与分支大纲（先折叠，鼓励先自己讲） */
    var hint = document.createElement('details');
    hint.className = 'feyn-hint';
    hint.appendChild(el('summary', '', '查看原文与分支大纲（先自己讲完再看，效果更好）'));
    if (f.outline) { hint.appendChild(el('pre', 'feyn-outline', f.outline)); }
    if (f.sources && f.sources.length) {
      var srcs = el('div', 'feyn-srcs');
      f.sources.forEach(function (item) {
        var box = el('div', 'feyn-src');
        box.appendChild(el('div', 'feyn-src-head',
          '[' + item.n + '] 第 ' + ((Number(item.seq) || 0) + 1) + ' 段' +
          (item.heading ? ' · ' + item.heading : '')));
        box.appendChild(el('div', 'feyn-src-body', item.text || ''));
        srcs.appendChild(box);
      });
      hint.appendChild(srcs);
    } else {
      hint.appendChild(el('div', 'feyn-src-body',
        '没有找到明显对应的原文段落，可以按导图分支大纲来讲解，或对照整份文档。'));
    }
    body.appendChild(hint);

    /* 第 1 步：用户讲解 */
    var sec = el('section', 'feyn-sec');
    var nextVersion = maxFeynVersion(f.rounds) + 1;
    var titleRow = el('div', 'feyn-sec-title-row');
    titleRow.appendChild(el('div', 'feyn-sec-title', '第 ' + nextVersion + ' 轮：用自己的话讲一遍'));
    titleRow.appendChild(el('div', 'feyn-sub', '不要先看原文，讲给完全不懂的人听'));
    sec.appendChild(titleRow);
    sec.appendChild(el('p', 'feyn-sub',
      '讲清楚它是什么、为什么重要、怎么用或有什么例子。讲不下去的地方，就是 AI 会追问你的地方。'));

    var ta = document.createElement('textarea');
    ta.id = 'kbFeynInput';
    ta.className = 'feyn-textarea';
    ta.maxLength = FEYNMAN_MAX;
    ta.rows = 7;
    ta.placeholder = '例如：这个节点其实是在说……';
    ta.value = f.explanation || '';
    ta.disabled = !!f.submitting;
    ta.setAttribute('aria-label', '你的讲解');
    ta.addEventListener('input', function () {
      if (!S.feyn) { return; }
      S.feyn.explanation = ta.value;
      S.feyn.dirty = true;
      saveFeynDraft();
      updateFeynSubmitUI();
    });
    sec.appendChild(ta);

    var aud = el('div', 'feyn-aud');
    var audLabel = el('label', '', '讲给谁听（可选）');
    audLabel.setAttribute('for', 'kbFeynAudience');
    aud.appendChild(audLabel);
    var audInput = document.createElement('input');
    audInput.id = 'kbFeynAudience';
    audInput.type = 'text';
    audInput.maxLength = FEYNMAN_AUD_MAX;
    audInput.value = f.audience || '';
    audInput.placeholder = '例如：10 岁孩子 / 非技术同事 / 面试官';
    audInput.disabled = !!f.submitting;
    audInput.addEventListener('input', function () {
      if (!S.feyn) { return; }
      S.feyn.audience = audInput.value;
      saveFeynDraft();
    });
    aud.appendChild(audInput);
    sec.appendChild(aud);

    var acts = el('div', 'feyn-acts');
    var count = el('span', 'feyn-count', '');
    count.id = 'kbFeynCount';
    acts.appendChild(count);
    var actsRight = el('div', 'feyn-acts-right');
    var submitBtn = el('button', 'np-btn np-btn-main');
    submitBtn.id = 'kbFeynSubmit';
    submitBtn.type = 'button';
    submitBtn.addEventListener('click', submitFeynman);
    actsRight.appendChild(submitBtn);
    acts.appendChild(actsRight);
    sec.appendChild(acts);
    if (f.errorSubmit) { sec.appendChild(el('div', 'np-err', f.errorSubmit)); }
    body.appendChild(sec);

    /* 第 2 步：AI 反馈 / 追问 */
    if (f.submitting) {
      var fbLoad = el('div', 'feyn-loading feyn-fb-loading');
      fbLoad.appendChild(el('span', 'np-spinner'));
      fbLoad.appendChild(document.createTextNode('AI 正在对照原文检查你的讲解，可能会追问一两个问题…'));
      body.appendChild(fbLoad);
    } else if (f.feedback) {
      renderFeynmanFeedback(body, f);
    }

    /* 第 3 步：费曼卡片 + 掌握度建议 */
    renderFeynCard(body, f);

    /* 历史记录 */
    renderFeynHistory(body, f);

    if (document.activeElement !== ta && document.activeElement !== audInput) {
      body.scrollTop = prevScroll;
    }
    updateFeynSubmitUI();
    if (!f.rounds.length && !f.submitting) {
      try { ta.focus({ preventScroll: true }); } catch (e) { ta.focus(); }
    }
  }

  /* ---------------- 节点讲解动画弹窗 ---------------- */
  var ANIM_HANDOFF_KEY = 'tb_kb_animation_brief';
  var ANIM_SCRIPT_MAX = 3000;

  function closeNodeAnim(opts) {
    if (!S.anim || !S.anim.open) { return true; }
    var a = S.anim;
    var changed = !!a.loaded && !a.going &&
      String(a.script || '').trim() !== String(a.initialScript || '').trim();
    if (!(opts && opts.force) && changed) {
      var ok = window.confirm('讲解稿已修改但还没生成动画，确定关闭吗？');
      if (!ok) { return false; }
    }
    S.anim.open = false;
    S.animSeq += 1;
    var mask = $('kbAnimMask');
    if (mask) { mask.classList.add('hide'); }
    document.body.classList.remove('kb-feyn-open');
    S.anim = null;
    return true;
  }

  function openNodeAnim(id) {
    if (!S.doc || !S.tree || !S.tree.byId[id]) { return; }
    closeNodeMenu();
    if (S.anim && S.anim.open) {
      if (!closeNodeAnim({ force: true })) { return; }
    }
    if (!S.focus || S.focus.id !== id) {
      setFocus(id, { force: true, keepPanel: true });
    }
    if (!S.focus || S.focus.id !== id) { return; }
    var node = S.tree.byId[id];
    var full = nodePath(id);
    S.animSeq += 1;
    S.anim = {
      open: true, seq: S.animSeq, docId: S.doc.id, nodeId: id,
      nodeText: node.text || '', path: full.slice(0, -1),
      loading: true, loaded: false, error: '',
      title: '', script: '', initialScript: '',
      sources: [], grounded: false,
      style: 'whiteboard', aspect: '16:9', duration: 60,
      going: false
    };
    var body = $('kbAnimBody');
    if (body) { body.scrollTop = 0; }
    document.body.classList.add('kb-feyn-open');
    renderNodeAnim();
    fetchNodeAnimScript(S.doc.id, id, S.anim.seq);
  }

  function fetchNodeAnimScript(docId, nodeId, seq) {
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/node-animation',
      { nodeId: nodeId }).then(function (data) {
      if (!S.anim || !S.anim.open || S.anim.seq !== seq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      var a = S.anim;
      a.loading = false;
      a.loaded = true;
      a.error = '';
      if (data && data.node) {
        if (data.node.text) { a.nodeText = String(data.node.text); }
        if (Array.isArray(data.node.path)) { a.path = data.node.path; }
      }
      a.title = String((data && data.title) || a.nodeText || '节点讲解');
      a.script = String((data && data.script) || '');
      a.initialScript = a.script;
      a.sources = (data && Array.isArray(data.sources)) ? data.sources : [];
      a.grounded = !!(data && data.grounded);
      a.style = (data && data.style) || 'whiteboard';
      a.aspect = (data && data.aspect) || '16:9';
      a.duration = Number(data && data.duration) || 60;
      renderNodeAnim();
    }).catch(function (err) {
      if (!S.anim || !S.anim.open || S.anim.seq !== seq) { return; }
      S.anim.loading = false;
      S.anim.error = errMsg(err);
      renderNodeAnim();
    });
  }

  function retryNodeAnim() {
    var a = S.anim;
    if (!a || a.loading) { return; }
    a.loading = true;
    a.error = '';
    a.going = false;
    renderNodeAnim();
    fetchNodeAnimScript(a.docId, a.nodeId, a.seq);
  }

  function regenerateNodeAnim() {
    var a = S.anim;
    if (!a || a.loading || a.going) { return; }
    if (a.loaded && !a.error &&
        String(a.script || '').trim() !== String(a.initialScript || '').trim() &&
        !window.confirm('重新生成会覆盖当前修改的讲解稿，确定继续吗？')) {
      return;
    }
    a.loading = true;
    a.error = '';
    renderNodeAnim();
    fetchNodeAnimScript(a.docId, a.nodeId, a.seq);
  }

  function syncNodeAnimUI() {
    var a = S.anim;
    if (!a || !a.open) { return; }
    var ta = $('kbAnimScriptInput');
    if (ta) { a.script = ta.value; }
    var text = String(a.script || '');
    var count = $('kbAnimCount');
    if (count) { count.textContent = text.length + ' / ' + ANIM_SCRIPT_MAX; }
    var ok = !a.loading && !a.error && !a.going &&
      text.trim().length >= 10 && text.length <= ANIM_SCRIPT_MAX;
    var go = $('kbAnimGoBtn');
    if (go) {
      go.disabled = !ok;
      go.textContent = a.going ? '正在前往动画页…' : '生成讲解动画';
    }
    var regen = $('kbAnimRegenBtn');
    if (regen) { regen.disabled = !!(a.loading || a.going); }
  }

  function launchNodeAnim() {
    var a = S.anim;
    if (!a || !a.open || a.loading || a.error || a.going) { return; }
    var ta = $('kbAnimScriptInput');
    if (ta) { a.script = ta.value; }
    var text = String(a.script || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (text.length < 10) {
      toast('讲解稿太短，至少需要 10 个字。', true);
      return;
    }
    if (text.length > ANIM_SCRIPT_MAX) { text = text.slice(0, ANIM_SCRIPT_MAX); }
    a.script = text;
    try {
      window.sessionStorage.setItem(ANIM_HANDOFF_KEY, JSON.stringify({
        v: 1, source: 'kb', text: text,
        title: a.title || a.nodeText || '节点讲解',
        nodeTitle: a.nodeText || '',
        docTitle: (S.doc && S.doc.title) || '',
        nodeId: a.nodeId,
        style: a.style || 'whiteboard',
        aspect: a.aspect || '16:9',
        duration: a.duration || 60
      }));
    } catch (err) {
      toast('浏览器存储不可用，没法把讲解稿带到动画页。', true);
      return;
    }
    a.going = true;
    syncNodeAnimUI();
    window.location.href = '/video-gen?tab=animation&from=kb&auto=1';
  }

  function renderNodeAnim() {
    var mask = $('kbAnimMask');
    var body = $('kbAnimBody');
    var a = S.anim;
    if (!mask || !body) { return; }
    if (!a || !a.open) {
      mask.classList.add('hide');
      document.body.classList.remove('kb-feyn-open');
      return;
    }
    mask.classList.remove('hide');
    document.body.classList.add('kb-feyn-open');
    var title = $('kbAnimTitle');
    var pathEl = $('kbAnimPath');
    if (title) { title.textContent = a.nodeText || '（未命名节点）'; }
    if (pathEl) {
      var pathArr = Array.isArray(a.path) ? a.path : [];
      pathEl.textContent = pathArr.length ? pathArr.join(' › ') : '根节点';
      pathEl.title = pathArr.concat([a.nodeText || '']).join(' › ');
    }
    var prevScroll = body.scrollTop;
    body.textContent = '';
    if (a.loading) {
      var loading = el('div', 'feyn-loading');
      loading.appendChild(el('span', 'np-spinner'));
      loading.appendChild(document.createTextNode('正在读取节点内容与原文，并写 60 秒讲解稿，可能需要十几秒…'));
      body.appendChild(loading);
      body.scrollTop = 0;
      return;
    }
    if (a.error) {
      var errSec = el('div', 'feyn-sec');
      errSec.appendChild(el('div', 'np-err', '生成讲解稿失败：' + a.error));
      var retry = el('button', 'np-btn np-btn-main', '重试');
      retry.type = 'button';
      retry.addEventListener('click', retryNodeAnim);
      errSec.appendChild(retry);
      body.appendChild(errSec);
      body.scrollTop = prevScroll;
      return;
    }
    var meta = el('div', 'kb-anim-meta');
    meta.appendChild(badge('白板讲解 · 16:9 · 约 1 分钟', ''));
    meta.appendChild(el('span', 'kb-anim-tip',
      '可以直接生成，也可以先改讲解稿；到动画制作页会自动拆镜、配音并预览。'));
    body.appendChild(meta);
    if (!a.grounded) {
      body.appendChild(el('div', 'kb-anim-warn',
        '没有匹配到原文段落，这份讲解稿主要基于导图结构生成，建议先核对原文或手动修改。'));
    }
    var sec = el('div', 'feyn-sec');
    var row = el('div', 'feyn-sec-title-row');
    row.appendChild(el('div', 'feyn-sec-title', '讲解稿'));
    if (a.title) { row.appendChild(el('span', 'kb-anim-title', '标题：' + a.title)); }
    sec.appendChild(row);
    var ta = document.createElement('textarea');
    ta.id = 'kbAnimScriptInput';
    ta.className = 'feyn-textarea kb-anim-textarea';
    ta.maxLength = ANIM_SCRIPT_MAX;
    ta.value = a.script || '';
    ta.placeholder = '给这个节点写一段口语化讲解稿…';
    ta.addEventListener('input', function () {
      if (!S.anim || S.anim !== a) { return; }
      a.script = ta.value;
      syncNodeAnimUI();
    });
    sec.appendChild(ta);
    var acts = el('div', 'feyn-acts');
    var count = el('span', 'feyn-count', '');
    count.id = 'kbAnimCount';
    acts.appendChild(count);
    var actsRight = el('div', 'feyn-acts-right');
    var regen = el('button', 'np-btn', '重新生成');
    regen.id = 'kbAnimRegenBtn';
    regen.type = 'button';
    regen.addEventListener('click', regenerateNodeAnim);
    actsRight.appendChild(regen);
    var go = el('button', 'np-btn np-btn-main', '生成讲解动画');
    go.id = 'kbAnimGoBtn';
    go.type = 'button';
    go.addEventListener('click', launchNodeAnim);
    actsRight.appendChild(go);
    acts.appendChild(actsRight);
    sec.appendChild(acts);
    body.appendChild(sec);
    if (a.sources && a.sources.length) {
      var hint = document.createElement('details');
      hint.className = 'feyn-hint';
      hint.appendChild(el('summary', '', '讲解依据（' + a.sources.length + ' 段原文）'));
      var srcs = el('div', 'feyn-srcs');
      a.sources.forEach(function (item) {
        var box = el('div', 'feyn-src');
        var label = '第 ' + ((Number(item.seq) || 0) + 1) + ' 段';
        if (item.heading) { label += ' · ' + item.heading; }
        box.appendChild(el('div', 'feyn-src-head', label));
        box.appendChild(el('div', 'feyn-src-body', String(item.text || '')));
        srcs.appendChild(box);
      });
      hint.appendChild(srcs);
      body.appendChild(hint);
    }
    syncNodeAnimUI();
    if (document.activeElement !== ta) {
      body.scrollTop = prevScroll;
    }
  }

  /* ---------------- ECharts 只读导图 ----------------
     渲染方式与样式完全沿用「思维导图助手」(static/study-map.js)：
     圆角描边节点框 + 直角折线、按可见叶子数自动拉高画布、长标签按列宽截断，
     并共用 localStorage 的样式键 tb_study_map_style（在思维导图助手里选哪套，
     这里就显示哪套；没选过时默认用第二张截图的 blueprint 蓝图风格）。 */
  var LABEL_FULL_MAX = 10;
  var CHART_ROW = 40;
  var CHART_LINE_HEIGHT = 18;
  var CHART_PAD = 60;
  var CHART_MAX = 12000;
  var CHART_MIN_GAP = 190;   // 深层导图每列至少留出的横向空间，不够时横向滚动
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
      /* 糖果样式下，二级及以下节点统一用正文墨色和同样的字号，叶子不再泛灰。 */
      labelColor: function (depth, i) {
        return depth <= 1 ? candyText(i) : ink;
      },
      edge: function () {
        return { color: candyLine, width: 1.3, opacity: 1, curveness: 0 };
      },
      label: function (depth, isLeaf, color) {
        return { position: 'right', align: 'left',
                 verticalAlign: 'middle', distance: 0,
                 fontSize: depth <= 1 ? 14 : 12.8,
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

  function labelCharWidth(ch) {
    return /[⺀-￿]/.test(ch) ? 13.8 : 7.6;
  }

  function labelTextWidth(text) {
    var i, width = 0;
    for (i = 0; i < text.length; i++) {
      width += labelCharWidth(text.charAt(i));
    }
    return width;
  }

  /* 胶囊不设固定宽度，直接随文字伸缩；只有超出所在列宽时才截断加省略号。 */
  function fitLabelText(text, max) {
    text = String(text || '');
    if (!text) { return ' '; }
    var budget = Math.max(24, max || 200);
    if (labelTextWidth(text) <= budget) { return text; }
    var out = '';
    var i, ch;
    for (i = 0; i < text.length; i++) {
      ch = text.charAt(i);
      if (labelTextWidth(out + ch + '…') > budget) { break; }
      out += ch;
    }
    return (out || '') + '…';
  }

  /* 中间列节点：文字快要伸进下一列时按可用宽度自动换行，优先在标点 / 空格处断行；
     最多 3 行，仍放不下的部分才用省略号截断。 */
  function wrapLabelText(text, max, maxLines) {
    text = String(text || '');
    if (!text) { return ' '; }
    /* 10 个字以内保持单行，超过 10 个字才允许自动折行。 */
    if (text.length <= LABEL_FULL_MAX) { return text; }
    var budget = Math.max(48, max || 200);
    if (labelTextWidth(text) <= budget) { return text; }
    var limit = Math.max(1, maxLines || 3);
    var lines = [];
    var rest = text;
    while (rest && lines.length < limit - 1) {
      var width = 0;
      var cut = 0;
      var preferred = 0;
      var i, ch, cw;
      for (i = 0; i < rest.length; i++) {
        ch = rest.charAt(i);
        cw = labelCharWidth(ch);
        if (width + cw > budget && cut > 0) { break; }
        width += cw;
        cut = i + 1;
        if (/[：:，,、；;。.!！?？\s]/.test(ch)) { preferred = i + 1; }
      }
      if (cut <= 0) { cut = 1; }
      if (preferred > 0 && preferred < cut && labelTextWidth(rest.slice(0, preferred)) >= budget * 0.45) {
        cut = preferred;
      }
      lines.push(rest.slice(0, cut).replace(/\s+$/, ''));
      rest = rest.slice(cut).replace(/^\s+/, '');
    }
    if (rest) { lines.push(fitLabelText(rest, budget)); }
    return lines.join('\n') || ' ';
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

  function chartLabelLimit(depth, isLeaf, maxLabel, leafMax, maxDepth) {
    /* 只有最深一列的叶子可以放宽到右留白；中间列的叶子若也放宽，
       会伸进下一列，和那边的节点框叠在一起。 */
    return (isLeaf && depth >= maxDepth ? (leafMax || maxLabel) : maxLabel) || 200;
  }

  function chartShownText(node, depth, isLeaf, maxLabel, leafMax, maxDepth) {
    var text = node.text || '';
    var masked = isNodeMasked(node.id);
    var mastery = masked ? '' : masteryOf(node.id);
    var limit = chartLabelLimit(depth, isLeaf, maxLabel, leafMax, maxDepth);
    var shown;
    if (masked) {
      shown = '？ 点击回忆';
    } else if (!text) {
      shown = ' ';
    } else if (depth < maxDepth) {
      /* 全屏时文字快伸进下一列可以折行；非全屏保持单行，超出用省略号，点击节点看完整文字。 */
      shown = isFull() ? wrapLabelText(text, limit, 3) : fitLabelText(text, limit);
    } else {
      /* 最右一列空间最宽，10 个字以内完整显示；更长的仍按列宽截断加省略号。 */
      shown = text.length <= LABEL_FULL_MAX ? text : fitLabelText(text, limit);
    }
    if (!masked && shown !== text) { S.chartTrunc[node.id] = true; }
    if (mastery) { shown += ' ' + (MASTERY_MARK[mastery] || ''); }
    if (!masked) {
      var noteCount = countOfNode(node.id);
      if (noteCount) { shown += ' 📝' + (noteCount > 1 ? String(noteCount) : ''); }
    }
    return shown;
  }

  /* 统计折行后最多几行，用来放大叶子之间的行距，避免多行节点框上下叠在一起。 */
  function chartMaxLabelLines(maxLabel, leafMax, maxDepth) {
    var maxLines = 1;
    var roots = chartTreeRoots();
    var rootDepth = roots.length === 1 ? 0 : 1;
    function visit(node, depth) {
      var kids = visibleChildren(node);
      var shown = chartShownText(node, depth, !kids.length, maxLabel, leafMax, maxDepth);
      var count = shown.split('\n').length;
      if (count > maxLines) { maxLines = count; }
      for (var i = 0; i < kids.length; i++) { visit(kids[i], depth + 1); }
    }
    for (var i = 0; i < roots.length; i++) { visit(roots[i], rootDepth); }
    return maxLines;
  }

  function chartItem(node, depth, level, branchIndex, cfg, childMode, maxLabel, leafMax, maxDepth) {
    var children = visibleChildren(node);
    var isLeaf = !children.length;
    var color = cfg.branch(branchIndex);
    var text = node.text || '';
    var masked = isNodeMasked(node.id);
    var mastery = masked ? '' : masteryOf(node.id);
    var shown = chartShownText(node, depth, isLeaf, maxLabel, leafMax, maxDepth);
    var label = cfg.label(depth, isLeaf, color);
    label.formatter = function () { return shown; };
    var labelStyle = assign(label, {
      color: masked ? tb('--tb-muted', '#94a3b8') : cfg.labelColor(depth, branchIndex)
    });
    if (shown.indexOf('\n') >= 0) { labelStyle.lineHeight = CHART_LINE_HEIGHT; }
    if (mastery && MASTERY_COLOR[mastery]) {
      labelStyle.borderColor = MASTERY_COLOR[mastery];
      labelStyle.borderWidth = 2.2;
    }
    var item = {
      name: masked ? '？ 点击回忆' : text,
      rawId: node.id,
      label: labelStyle,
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
    var roots = chartTreeRoots();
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
    var roots = chartTreeRoots();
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
    walk(chartTreeRoots());
    return Math.max(1, leaves);
  }

  /* 把画布拉高到叶子不重叠；有折行节点时行距跟着放大。
     返回是否超过了基准高度（用于滚轮让路）。 */
  function applyChartHeight(el, rowHeight) {
    var wrap = el.parentNode;
    var base = Math.max(320, (wrap && wrap.clientHeight) || 0);
    var row = rowHeight || CHART_ROW;
    var need = CHART_PAD + (Math.max(1, visibleLeafCount()) - 1) * row;
    var height = Math.max(base, Math.min(CHART_MAX, Math.round(need)));
    S.chartTall = height > base + 1;
    el.style.height = height + 'px';
    return S.chartTall;
  }

  var FORK_POS = 0.88;      // 折线竖向分叉点默认位置（占列间距的比例）
  var FORK_POS_MAX = 0.94;  // 单行节点较宽时最多把分叉点右移到这里
  var FORK_CLEAR = 14;      // 标签框右边缘与分叉竖线之间至少留出的空隙

  /* 当前样式下标签胶囊的左右内边距。 */
  function chartPadX() {
    return (S.style === 'blueprint' || S.style === 'neon') ? 10 : 9;
  }

  /* 统计当前可见节点的标签尺寸，用来保证节点框不会压到折线上：
     - suffixMax：掌握度 / 笔记角标占用的最大宽度；
     - shortBox：全屏时不超过 10 字、保持单行的节点里最宽的标签框；
     - shortLeaf：最右列保持单行的短标签文字宽度。 */
  function chartLabelMetrics(maxDepth) {
    var pad = chartPadX();
    var metrics = { pad: pad, suffixMax: 0, shortBox: 0, shortLeaf: 0 };
    var full = isFull();
    var roots = chartTreeRoots();
    var rootDepth = roots.length === 1 ? 0 : 1;
    function visit(node, depth) {
      var kids = visibleChildren(node);
      var masked = isNodeMasked(node.id);
      var text = masked ? '？ 点击回忆' : String(node.text || '');
      var suffix = '';
      if (!masked) {
        var mastery = masteryOf(node.id);
        if (mastery && MASTERY_MARK[mastery]) { suffix += ' ' + MASTERY_MARK[mastery]; }
        var notes = countOfNode(node.id);
        if (notes) { suffix += ' 📝' + (notes > 1 ? String(notes) : ''); }
      }
      var suffixW = labelTextWidth(suffix);
      if (suffixW > metrics.suffixMax) { metrics.suffixMax = suffixW; }
      /* 10 字以内的节点保持单行；超过 10 字的会按列宽折行 / 截断。 */
      var unwrapped = masked || text.length <= LABEL_FULL_MAX;
      var textW = unwrapped ? labelTextWidth(text) : 0;
      if (depth >= maxDepth) {
        if (unwrapped && textW + suffixW > metrics.shortLeaf) {
          metrics.shortLeaf = textW + suffixW;
        }
      } else if (unwrapped && (full || masked)) {
        var box = textW + suffixW + pad * 2 + 2;
        if (box > metrics.shortBox) { metrics.shortBox = box; }
      }
      for (var i = 0; i < kids.length; i++) { visit(kids[i], depth + 1); }
    }
    for (var i = 0; i < roots.length; i++) { visit(roots[i], rootDepth); }
    return metrics;
  }

  /* 全屏单行列距需求：分叉点最远移到 FORK_POS_MAX，仍要留出空隙。 */
  function chartGapNeed(metrics) {
    if (!metrics || !metrics.shortBox) { return 0; }
    return Math.ceil((metrics.shortBox + FORK_CLEAR) / FORK_POS_MAX);
  }

  /* 最右列留白需求：短标签不折行也要能完整放下，长标签截断后和角标一起放得下。 */
  function chartRightNeed(metrics) {
    if (!metrics) { return 0; }
    var pad = metrics.pad || 9;
    var suffix = metrics.suffixMax || 0;
    var base = pad * 2 + 2 + FORK_CLEAR;
    return Math.max((metrics.shortLeaf || 0) + base, 34 + suffix + base);
  }

  /* 分叉竖线位置：节点标签较宽时在允许范围内右移，避免和节点框叠在一起。 */
  function chartForkPos(gap, metrics) {
    if (!gap || !metrics || !metrics.shortBox) { return FORK_POS; }
    var need = (metrics.shortBox + FORK_CLEAR) / gap;
    return Math.max(FORK_POS, Math.min(FORK_POS_MAX, need));
  }

  /* 导图层级多时按最小列距撑宽画布；超出容器就靠 #kbMapScroll 横向滚动。
     全屏单行标签较宽时继续撑宽，直到标签框能完整留在分叉线左侧。 */
  function applyChartWidth(el, boxWidth, depth, metrics) {
    metrics = metrics || { pad: 9, suffixMax: 0, shortBox: 0, shortLeaf: 0 };
    var base = Math.max(360, boxWidth || 0);
    var need = depth >= 3 ? Math.ceil(depth * CHART_MIN_GAP / 0.8) : 0;
    var width = Math.max(base, need);
    var gapNeed = chartGapNeed(metrics);
    var rightNeed = chartRightNeed(metrics);
    var geo = chartGeometry(width, depth, metrics);
    var guard = 0;
    while (guard < 6) {
      var extra = 0;
      if (depth > 0 && gapNeed && geo.gap < gapNeed - 0.5) {
        extra = Math.max(extra, Math.ceil((gapNeed - geo.gap) * depth / 0.8) + 4);
      }
      if (geo.right < rightNeed - 0.5) {
        extra = Math.max(extra, Math.ceil((rightNeed - geo.right) / 0.17) + 4);
      }
      if (!extra) { break; }
      width += extra;
      geo = chartGeometry(width, depth, metrics);
      guard += 1;
    }
    if (width > base + 1) {
      el.style.width = width + 'px';
    } else {
      el.style.width = '';
    }
    S.chartWide = (el.clientWidth || width) > (boxWidth || 0) + 1;
    return Math.max(width, el.clientWidth || 0);
  }

  function chartGeometry(width, depth, metrics) {
    metrics = metrics || { pad: 9, suffixMax: 0, shortBox: 0, shortLeaf: 0 };
    var w = Math.max(360, width || 900);
    var left = Math.max(24, Math.round(w * 0.03));
    var rightFloor = Math.max(60, Math.round(w * 0.17));
    var room = Math.max(0, w - left - rightFloor);
    var shortRoom = depth > 0 ? Math.min(156, room / depth) : 156;
    var spacing = Math.round(Math.min(168, Math.max(w * 0.2, shortRoom)));
    spacing = Math.max(spacing, chartGapNeed(metrics));
    var right = Math.max(rightFloor, w - left - depth * spacing - 24);
    var gap = depth > 0 ? (w - left - right) / depth : 0;
    var maxLabel = labelMaxForGap(gap, metrics);
    if (depth > 0) {
      var need = maxLabel + 34 + metrics.suffixMax;
      if (need > right) {
        right = need;
        gap = (w - left - right) / depth;
        maxLabel = labelMaxForGap(gap, metrics);
      }
    }
    var rightNeed = chartRightNeed(metrics);
    if (rightNeed > right) {
      right = rightNeed;
      if (depth > 0) {
        gap = (w - left - right) / depth;
        maxLabel = labelMaxForGap(gap, metrics);
      }
    }
    var leafMax = Math.max(34, Math.min(200,
      Math.round(right) - metrics.pad * 2 - 2 - metrics.suffixMax - FORK_CLEAR));
    return { width: w, left: left, right: right, gap: gap,
             maxLabel: maxLabel, leafMax: leafMax,
             fork: chartForkPos(gap, metrics) };
  }

  /* 内部节点的标签胶囊最长不超过分叉点，避免框压在折线上；
     角标（掌握度、笔记数）也计入预算，折行后仍和分叉线保持空隙。 */
  function labelMaxForGap(gap, metrics) {
    if (!gap) { return 200; }
    var pad = metrics ? (metrics.pad || 9) : 9;
    var suffix = metrics ? (metrics.suffixMax || 0) : 0;
    var room = Math.round(gap * FORK_POS) - pad * 2 - 2 - suffix - FORK_CLEAR;
    return Math.max(48, Math.min(200, room));
  }

  function treeOption(root, cfg, geo, view) {
    var leftPx = geo.left;
    var rightPx = geo.right;
    var series = {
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
      /* 幕布式直角折线：先出横线，再竖线分叉，最后横线接到子节点。
         分叉竖线位置随标签宽度在 88%~94% 之间自适应，避免压到父节点框。 */
      edgeShape: 'polyline',
      edgeForkPosition: (Math.round((geo.fork || FORK_POS) * 1000) / 10) + '%',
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
    };
    /* 重绘前如果结构没变，把用户当前的缩放/平移位置写回配置，避免每次重绘弹回默认视图。 */
    if (view) {
      if (typeof view.zoom === 'number' && isFinite(view.zoom) && view.zoom > 0) {
        series.zoom = view.zoom;
      }
      if (view.center && view.center.length === 2 &&
          isFinite(view.center[0]) && isFinite(view.center[1])) {
        series.center = [view.center[0], view.center[1]];
      }
    }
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
          if (!p || !p.data) { return ''; }
          var rawId = p.data.rawId;
          if (rawId && isNodeMasked(rawId)) { return '？ 点击回忆并揭晓'; }
          var base = p.data.name ? String(p.data.name) : '';
          var m = rawId ? masteryOf(rawId) : '';
          return m ? (base + '\n掌握度：' + MASTERY_LABEL[m]) : base;
        }
      },
      series: [series]
    };
  }

  /* 当前可见树（含折叠/筛选后）的节点顺序签名：结构不变时才保留平移/缩放视图。 */
  function chartLayoutSig() {
    var parts = [];
    var roots = chartTreeRoots();
    function walk(node) {
      parts.push(node.id);
      var kids = visibleChildren(node);
      parts.push('(' + kids.length + ')');
      for (var i = 0; i < kids.length; i++) { walk(kids[i]); }
    }
    for (var i = 0; i < roots.length; i++) { walk(roots[i]); }
    return parts.join(',');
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

  /* 只刷新节点高亮，不重绘导图，保留当前平移/缩放/滚动位置。 */
  function syncChartFocus(id) {
    if (!S.chart) { return; }
    chartClearSelect();
    if (!id || !S.tree || !S.tree.byId[id]) { return; }
    if ((S.onlyWeak || S.branchOnlyId) && S.filterTree && !S.filterTree.byId[id]) { return; }
    chartSelect(id);
  }

  function expandAllBranches() {
    if (!S.tree) { return; }
    Object.keys(S.tree.byId).forEach(function (id) { S.tree.byId[id].collapsed = false; });
    updateFocusUI();
    drawChart();
  }

  function expandBranchSubtree(id) {
    if (!S.tree || !S.tree.byId[id]) { return; }
    var tr = S.tree;
    var cur = id;
    var guard = 0;
    while (cur && tr.byId[cur] && guard < 64) {
      tr.byId[cur].collapsed = false;
      cur = tr.parent[cur] || '';
      guard += 1;
    }
    (function walk(n) {
      n.collapsed = false;
      (n.children || []).forEach(walk);
    })(tr.byId[id]);
  }

  function toggleBranchOnly() {
    if (!S.tree) { return; }
    if (S.branchOnlyId) {
      S.branchOnlyId = '';
      S.filterTree = null;
      updateBranchOnlyUI();
      drawChart();
      toast('已恢复全部分支');
      return;
    }
    if (!S.focus || !S.tree.byId[S.focus.id]) {
      toast('先单击选中导图里的一个节点，再点「单分支」');
      return;
    }
    var id = S.focus.id;
    if (!S.tree.parent[id]) {
      toast('根节点就是整张导图，请选中具体分支节点');
      return;
    }
    S.branchOnlyId = id;
    S.filterTree = null;
    expandBranchSubtree(id);
    updateBranchOnlyUI();
    drawChart();
    toast('只显示选中的分支，再点「单分支」恢复全部分支');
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
    closeLabelPop();
    S.chartTrunc = {};
    if (S.chart) {
      try { S.chart.dispose(); } catch (e) { /* 忽略 */ }
      S.chart = null;
    }
    S.chartTall = false;
    S.chartWide = false;
    S.chartSig = '';
    S.selHighlight = -1;
    var el = $('kbMap');
    if (el) {
      el.style.height = '100%';
      el.style.width = '';
    }
    var scrollEl = $('kbMapScroll');
    if (scrollEl) {
      scrollEl.scrollLeft = 0;
      scrollEl.scrollTop = 0;
    }
  }

  function clearChart() {
    closeLabelPop();
    if (S.chart) {
      try { S.chart.clear(); } catch (e) { /* 忽略 */ }
    }
    S.chartTall = false;
    S.chartWide = false;
    S.chartSig = '';
    S.selHighlight = -1;
    var el = $('kbMap');
    if (el) {
      el.style.height = '100%';
      el.style.width = '';
    }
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

  /* 画布被自动拉高或撑宽后滚轮让给容器 / 页面滚动；Ctrl+滚轮仍交给 ECharts 缩放。 */
  function onChartWheel(e) {
    if (e.ctrlKey || e.metaKey) { return; }
    var el = $('kbMap');
    if (!el) { return; }
    var wrap = el.parentNode;
    var dx = e.deltaX || 0;
    var dy = e.deltaY || 0;
    var horiz = Math.abs(dx) > Math.abs(dy) || (e.shiftKey && dy);
    if (horiz && wrap && wrap.scrollWidth > wrap.clientWidth + 2) {
      e.preventDefault();
      e.stopPropagation();
      wrap.scrollLeft += dx || dy;
      return;
    }
    if (!S.chartTall || !dy) { return; }
    e.preventDefault();
    e.stopPropagation();
    if (wrap && wrap.scrollHeight > wrap.clientHeight + 2) {
      wrap.scrollTop += dy;
    } else {
      window.scrollBy(0, dy);
    }
  }

  function drawChart() {
    if (!S.tree || !S.tree.roots.length) { return false; }
    closeLabelPop();
    S.chartTrunc = {};
    buildFilterTree();
    if (S.onlyWeak && !chartTreeRoots().length) {
      clearChart();
      showMaskMsg(S.branchOnlyId
        ? '这个分支里没有标记为「模糊」或「不会」的节点。可以换个分支，或关掉「只看没掌握」。'
        : '还没有标记为「模糊」或「不会」的节点。先单击节点标记掌握度，再回来看没掌握的。', '');
      return false;
    }
    if (!window.echarts) {
      showMaskMsg('图表组件没有加载，导图暂时无法显示（问答仍然可用）', '');
      return false;
    }
    var el = $('kbMap');
    if (!el) { return false; }
    var scrollEl = $('kbMapScroll');
    var keepScroll = scrollEl ? { left: scrollEl.scrollLeft, top: scrollEl.scrollTop } : null;
    function restoreScroll() {
      if (scrollEl && keepScroll) {
        scrollEl.scrollLeft = keepScroll.left;
        scrollEl.scrollTop = keepScroll.top;
      }
    }
    S.style = readMapStyle();
    syncStyleUI();
    var box = $('kbMapBox');
    if (box) {
      box.setAttribute('data-map-style', S.style);
    }
    if (!S.chart) {
      S.chart = window.echarts.init(el, null, { renderer: 'canvas' });
      S.chart.on('click', function (p) {
        closeNodeMenu();
        closeLabelPop();
        if (!p || !p.data || !p.data.rawId) { return; }
        var id = String(p.data.rawId);
        if (isNodeMasked(id)) {
          S.revealed[id] = true;
          setFocus(id, { force: true, redraw: true });
          return;
        }
        var truncated = !!(S.chartTrunc && S.chartTrunc[id]);
        var labelPt = truncated ? menuPointFromEvent(p) : null;
        setFocus(id);
        if (truncated) { showLabelPop(id, labelPt.x, labelPt.y); }
      });
      S.chart.on('dblclick', function (p) {
        closeNodeMenu();
        closeLabelPop();
        if (!p || !p.data || !p.data.rawId || !S.tree) { return; }
        var id = String(p.data.rawId);
        var node = S.tree.byId[id];
        if (!node) { return; }
        if (isNodeMasked(id)) {
          S.revealed[id] = true;
          setFocus(id, { force: true, redraw: true });
          return;
        }
        if (node.children.length) { node.collapsed = !node.collapsed; }
        setFocus(id, { force: true, redraw: true });
      });
      S.chart.on('contextmenu', function (p) {
        var ev = p && p.event;
        var nativeEv = ev && ev.event ? ev.event : ev;
        try {
          if (nativeEv && nativeEv.preventDefault) { nativeEv.preventDefault(); }
          if (ev && ev.preventDefault) { ev.preventDefault(); }
        } catch (e) { /* 忽略 */ }
        if (!p || !p.data || !p.data.rawId || !S.tree) {
          closeNodeMenu();
          return;
        }
        var id = String(p.data.rawId);
        if (!S.tree.byId[id]) { return; }
        if (isNodeMasked(id)) {
          closeNodeMenu();
          return;
        }
        var pt = menuPointFromEvent(p);
        showNodeMenu(id, pt.x, pt.y);
      });
    }
    if (!box || !box.clientWidth) { return false; }
    var cfg = styleConfig();
    var depth = forestChartDepth();
    var metrics = chartLabelMetrics(depth);
    var viewW = applyChartWidth(el, box.clientWidth, depth, metrics);
    var geo = chartGeometry(viewW, depth, metrics);
    var maxLines = chartMaxLabelLines(geo.maxLabel, geo.leafMax, depth);
    var rowHeight = Math.max(CHART_ROW, maxLines * CHART_LINE_HEIGHT + 24);
    applyChartHeight(el, rowHeight);
    /* 结构没变（缩放窗口、切换全屏、改样式、掌握度/笔记角标等）时记录当前平移/缩放，重绘后还原；
       结构变了（折叠/展开、单分支、只看没掌握）则回到默认适配视图。 */
    var sig = chartLayoutSig();
    var keepView = null;
    if (S.chart && S.chartSig && S.chartSig === sig) {
      try {
        var oldSeries = S.chart.getModel().getSeriesByIndex(0);
        var oldZoom = oldSeries ? oldSeries.get('zoom') : null;
        var oldCenter = oldSeries ? oldSeries.get('center') : null;
        if (oldZoom || oldCenter) {
          keepView = {};
          if (typeof oldZoom === 'number' && isFinite(oldZoom) && oldZoom > 0) {
            keepView.zoom = oldZoom;
          }
          if (oldCenter && oldCenter.length === 2 &&
              isFinite(oldCenter[0]) && isFinite(oldCenter[1])) {
            keepView.center = [oldCenter[0], oldCenter[1]];
          }
        }
      } catch (e) { keepView = null; }
    }
    try { S.chart.clear(); } catch (e) { /* 忽略 */ }
    S.selHighlight = -1;
    S.chart.setOption(treeOption(buildChartRoot(cfg, geo.maxLabel, geo.leafMax, depth), cfg, geo, keepView), true);
    widenChartRoam(S.chart);
    S.chart.resize();
    widenChartRoam(S.chart);
    restoreScroll();
    S.chartSig = sig;
    var focusVisible = S.focus && S.tree.byId[S.focus.id] &&
      ((!S.onlyWeak && !S.branchOnlyId) || (S.filterTree && S.filterTree.byId[S.focus.id]));
    if (focusVisible) {
      var focusId = S.focus.id;
      setTimeout(function () {
        if (!S.chart) { return; }
        chartClearSelect();
        chartSelect(focusId);
        restoreScroll();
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
      setRightMode('chat');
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

  /* ---------------- 导图工具栏：单行 + 溢出「⋯」下拉 ---------------- */
  var mapBarItems = null;
  var mapBarLeftEl = null;
  var mapBarToolsEl = null;
  var mapBarMoreBtnEl = null;
  var mapBarPopEl = null;
  var mapBarTimer = 0;
  var mapMoreOpen = false;

  function mapBarGap(el, fallback) {
    if (!el || !window.getComputedStyle) { return fallback; }
    try {
      var cs = window.getComputedStyle(el);
      var value = parseFloat(cs.columnGap || cs.gap || '');
      return isNaN(value) ? fallback : value;
    } catch (e) { return fallback; }
  }

  function mapBarHasVisibleChild(group) {
    if (!group) { return false; }
    for (var i = 0; i < group.children.length; i++) {
      if (group.children[i].getClientRects().length) { return true; }
    }
    return false;
  }

  function updateMapBarEmpty() {
    if (mapBarLeftEl) {
      mapBarLeftEl.classList.toggle('map-bar-empty', !mapBarHasVisibleChild(mapBarLeftEl));
    }
    if (mapBarToolsEl) {
      mapBarToolsEl.classList.toggle('map-bar-empty', !mapBarHasVisibleChild(mapBarToolsEl));
    }
  }

  function closeMapMore() {
    mapMoreOpen = false;
    if (mapBarPopEl) { mapBarPopEl.classList.add('hide'); }
    if (mapBarMoreBtnEl) {
      mapBarMoreBtnEl.classList.remove('on');
      mapBarMoreBtnEl.setAttribute('aria-expanded', 'false');
    }
  }

  function openMapMore() {
    if (!mapBarPopEl || !mapBarMoreBtnEl) { return; }
    mapMoreOpen = true;
    mapBarPopEl.classList.remove('hide');
    mapBarMoreBtnEl.classList.add('on');
    mapBarMoreBtnEl.setAttribute('aria-expanded', 'true');
  }

  function refreshMapBar() {
    var bar = $('kbMapBar');
    if (!bar || !mapBarItems || !mapBarLeftEl || !mapBarToolsEl ||
        !mapBarMoreBtnEl || !mapBarPopEl) { return; }
    var i;
    mapBarLeftEl.classList.remove('map-bar-empty');
    mapBarToolsEl.classList.remove('map-bar-empty');
    /* 先把所有控件放回原分组，保持原始顺序，再统一测量并决定哪些收进下拉。 */
    for (i = 0; i < mapBarItems.length; i++) {
      var item = mapBarItems[i];
      if (item.group === 0) {
        mapBarLeftEl.appendChild(item.el);
      } else {
        mapBarToolsEl.insertBefore(item.el, mapBarMoreBtnEl);
      }
    }
    var barW = bar.clientWidth;
    if (!barW) {
      mapBarMoreBtnEl.classList.add('hide');
      if (mapMoreOpen) { closeMapMore(); }
      return;
    }
    var vis = [];
    for (i = 0; i < mapBarItems.length; i++) {
      var el = mapBarItems[i].el;
      if (el.getClientRects().length) {
        vis.push({ item: mapBarItems[i], width: el.getBoundingClientRect().width });
      }
    }
    var gapL = mapBarGap(mapBarLeftEl, 8);
    var gapT = mapBarGap(mapBarToolsEl, 6);
    var gapB = mapBarGap(bar, 8);
    function totalWidth(count, withMore, moreWidth) {
      var sum = 0;
      var nL = 0;
      var nT = 0;
      for (var j = 0; j < count; j++) {
        sum += vis[j].width;
        if (vis[j].item.group === 0) { nL += 1; } else { nT += 1; }
      }
      if (withMore) {
        sum += moreWidth;
        nT += 1;
      }
      if (nL > 1) { sum += gapL * (nL - 1); }
      if (nT > 1) { sum += gapT * (nT - 1); }
      if (nL > 0 && nT > 0) { sum += gapB; }
      return sum;
    }
    if (totalWidth(vis.length, false, 0) <= barW + 0.5) {
      mapBarMoreBtnEl.classList.add('hide');
      updateMapBarEmpty();
      if (mapMoreOpen) {
        closeMapMore();
      } else {
        mapBarMoreBtnEl.classList.remove('on');
        mapBarMoreBtnEl.setAttribute('aria-expanded', 'false');
      }
      return;
    }
    mapBarMoreBtnEl.classList.remove('hide');
    var moreW = mapBarMoreBtnEl.getBoundingClientRect().width || 32;
    var keep = -1;
    for (var n = vis.length; n >= 0; n--) {
      if (totalWidth(n, true, moreW) <= barW + 0.5) {
        keep = n;
        break;
      }
    }
    if (keep < 0) { keep = 0; }
    for (i = keep; i < vis.length; i++) {
      mapBarPopEl.appendChild(vis[i].item.el);
    }
    updateMapBarEmpty();
    if (mapMoreOpen) {
      openMapMore();
    } else {
      mapBarPopEl.classList.add('hide');
      mapBarMoreBtnEl.classList.remove('on');
      mapBarMoreBtnEl.setAttribute('aria-expanded', 'false');
    }
  }

  function scheduleMapBar() {
    if (mapBarTimer) { return; }
    mapBarTimer = setTimeout(function () {
      mapBarTimer = 0;
      refreshMapBar();
    }, 0);
  }

  function toggleMapMore() {
    if (mapMoreOpen) {
      closeMapMore();
      return;
    }
    refreshMapBar();
    if (!mapBarMoreBtnEl || mapBarMoreBtnEl.classList.contains('hide')) { return; }
    openMapMore();
  }

  function initMapBar() {
    mapBarLeftEl = $('kbMapBarLeft');
    mapBarToolsEl = $('kbMapBarTools');
    mapBarMoreBtnEl = $('kbMapMoreBtn');
    mapBarPopEl = $('kbMapMore');
    if (!mapBarLeftEl || !mapBarToolsEl || !mapBarMoreBtnEl || !mapBarPopEl) { return; }
    mapBarItems = [];
    var i;
    for (i = 0; i < mapBarLeftEl.children.length; i++) {
      mapBarItems.push({ el: mapBarLeftEl.children[i], group: 0 });
    }
    for (i = 0; i < mapBarToolsEl.children.length; i++) {
      var child = mapBarToolsEl.children[i];
      if (child === mapBarMoreBtnEl) { continue; }
      mapBarItems.push({ el: child, group: 1 });
    }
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
    if (panel === 'graph') {
      closeNodePanel();
    } else if (S.focus) {
      renderNodePanel();
    }
    if (panel === 'graph') { closeNodeMenu(); }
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
    scheduleMapBar();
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
    scheduleMapBar();
  }

  function renderHeader() {
    var d = S.doc;
    if (!d) { return; }
    $('kbDocTitle').textContent = d.title || d.filename || '未命名文档';
    $('kbDocExt').textContent = String(d.ext || '').replace('.', '').toUpperCase() || 'DOC';

    var meta = [];
    meta.push((d.charCount || 0) + ' 字');
    meta.push((d.chunkCount || 0) + ' 段');
    if (d.createdAt) {
      meta.push((d.sourceUrl ? '导入于 ' : '上传于 ') + fmtTime(d.createdAt));
    }
    var metaBox = $('kbDocMeta');
    metaBox.textContent = '';
    meta.forEach(function (t, i) {
      if (i) { metaBox.appendChild(document.createTextNode(' · ')); }
      metaBox.appendChild(document.createTextNode(t));
    });
    if (d.sourceUrl && /^https?:\/\//i.test(d.sourceUrl)) {
      metaBox.appendChild(document.createTextNode(' · 来源：'));
      var srcLink = document.createElement('a');
      srcLink.className = 'doc-source';
      srcLink.href = d.sourceUrl;
      srcLink.target = '_blank';
      srcLink.rel = 'noopener';
      srcLink.title = d.sourceUrl;
      srcLink.textContent = sourceLabel(d.sourceUrl);
      metaBox.appendChild(srcLink);
    }

    var badges = $('kbDocBadges');
    if (badges) {
      badges.textContent = '';
      if (d.truncated) {
        badges.appendChild(badge('文档较长，仅保留前 ' + (d.charCount || 0) + ' 字', 'warn'));
      }
    }

    updateDocButtons();
  }

  /* ---------------- 消息 ---------------- */
  function scrollMsgs() {
    var box = $('kbMsgs');
    if (box) { box.scrollTop = box.scrollHeight; }
  }

  /* ---------------- 朗读（/static/voice.js） ---------------- */
  function speechText(text) {
    /* 引用角标 [1] 不用念出来 */
    return String(text || '').replace(/\[\d{1,3}\]/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
  }

  function speakSvg() {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    ['M11 5 6 9H3v6h3l5 4V5Z',
     'M15.5 8.5a5 5 0 0 1 0 7',
     'M18.8 5.2a9.5 9.5 0 0 1 0 13.6'].forEach(function (d) {
      var path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }

  function voiceReady() {
    return !!(window.TBVoice && window.TBVoice.available && window.TBVoice.available());
  }

  function makeSpeakBtn(text) {
    var spoken = speechText(text);
    if (!spoken || !voiceReady()) { return null; }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'msg-speak';
    btn._sayText = spoken;
    btn.setAttribute('aria-pressed', 'false');
    btn.title = '朗读这条回答';
    btn.setAttribute('aria-label', '朗读这条回答');
    btn.appendChild(speakSvg());
    var label = document.createElement('span');
    label.textContent = '朗读';
    btn.appendChild(label);
    btn.addEventListener('click', function () {
      if (window.TBVoice) { window.TBVoice.toggle(spoken); }
    });
    return btn;
  }

  function syncSpeakButtons(st) {
    if (!window.TBVoice) { return; }
    st = st || { speaking: window.TBVoice.isSpeaking(), text: window.TBVoice.currentText() };
    var cur = String(st.text || '');
    var btns = document.querySelectorAll('#kbMsgs .msg-speak');
    Array.prototype.forEach.call(btns, function (btn) {
      var on = !!(st.speaking && btn._sayText && btn._sayText === cur);
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.title = on ? '停止朗读' : '朗读这条回答';
      btn.setAttribute('aria-label', btn.title);
      var label = btn.querySelector('span');
      if (label) { label.textContent = on ? '停止' : '朗读'; }
    });
  }

  function stopVoice() {
    if (voiceReady()) { window.TBVoice.stop(); }
  }

  function initVoice() {
    if (!voiceReady()) { return; }
    document.addEventListener('tbvoice:error', function (e) {
      toast((e.detail && e.detail.message) || '朗读失败了', true);
    });
    window.TBVoice.on(syncSpeakButtons);
  }

  /* ---------------- 回答 Markdown 渲染（只用 DOM API，不拼 HTML 字符串） ---------------- */
  function mdSafeUrl(url) {
    url = String(url || '').trim();
    return /^https?:\/\/[^\s)]+$/i.test(url) ? url : '';
  }

  function mdCitationBtn(n) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cite-btn';
    btn.setAttribute('data-n', n);
    btn.setAttribute('aria-expanded', 'false');
    btn.title = '查看原文出处';
    btn.textContent = '[' + n + ']';
    return btn;
  }

  /* 行内 Markdown：加粗 / 斜体 / 删除线 / 行内代码 / 链接 / 图片占位 / [n] 引用按钮。
     不支持或未闭合的标记按原文显示，不会吞字。 */
  function mdInline(parent, text, known) {
    var i = 0;
    var len = text.length;
    var buf = '';
    function flush() {
      if (buf) {
        parent.appendChild(document.createTextNode(buf));
        buf = '';
      }
    }
    function findPairClose(from, marker) {
      var search = from;
      while (search < len) {
        var idx = text.indexOf(marker, search);
        if (idx < 0) { return -1; }
        var inner = text.slice(from, idx);
        if (inner && inner.indexOf('\n') < 0 &&
            !/\s/.test(inner.charAt(inner.length - 1)) &&
            (marker.length > 1 || (text.charAt(idx + 1) !== marker && text.charAt(idx - 1) !== marker))) {
          return idx;
        }
        search = idx + marker.length;
      }
      return -1;
    }
    while (i < len) {
      var ch = text.charAt(i);
      if (ch === '\n') {
        flush();
        parent.appendChild(document.createElement('br'));
        i += 1;
        continue;
      }
      if (ch === '\\' && i + 1 < len && /[\\`*_{}\[\]()#+\-.!~>]/.test(text.charAt(i + 1))) {
        buf += text.charAt(i + 1);
        i += 2;
        continue;
      }
      if (ch === '`') {
        var codeEnd = text.indexOf('`', i + 1);
        if (codeEnd > i + 1 && text.slice(i + 1, codeEnd).indexOf('\n') < 0) {
          flush();
          parent.appendChild(el('code', 'md-code', text.slice(i + 1, codeEnd)));
          i = codeEnd + 1;
          continue;
        }
      }
      var two = text.substr(i, 2);
      if (two === '**' || two === '__' || two === '~~') {
        var strongEnd = -1;
        if (i + 2 < len && !/\s/.test(text.charAt(i + 2))) {
          strongEnd = findPairClose(i + 2, two);
        }
        if (strongEnd > i + 2) {
          flush();
          var strong = document.createElement(two === '~~' ? 'del' : 'strong');
          mdInline(strong, text.slice(i + 2, strongEnd), known);
          parent.appendChild(strong);
          i = strongEnd + 2;
          continue;
        }
      }
      if (ch === '*' || ch === '_') {
        var italicNext = i + 1 < len ? text.charAt(i + 1) : '';
        var italicPrev = i > 0 ? text.charAt(i - 1) : '';
        if (italicNext && !/\s/.test(italicNext) && two !== '**' && two !== '__' &&
            !(ch === '_' && /[A-Za-z0-9]/.test(italicPrev))) {
          var italicEnd = findPairClose(i + 1, ch);
          if (italicEnd > i + 1) {
            flush();
            var em = document.createElement('em');
            mdInline(em, text.slice(i + 1, italicEnd), known);
            parent.appendChild(em);
            i = italicEnd + 1;
            continue;
          }
        }
      }
      if (two === '![') {
        var imgM = /^!\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/.exec(text.slice(i));
        if (imgM) {
          flush();
          parent.appendChild(el('span', 'md-image-ref',
            '[图片' + (imgM[1] ? '：' + imgM[1] : '') + ']'));
          i += imgM[0].length;
          continue;
        }
      }
      if (ch === '[') {
        var linkM = /^\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/.exec(text.slice(i));
        if (linkM && mdSafeUrl(linkM[2])) {
          flush();
          var a = document.createElement('a');
          a.className = 'md-link';
          a.href = linkM[2];
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          mdInline(a, linkM[1], known);
          parent.appendChild(a);
          i += linkM[0].length;
          continue;
        }
        var citeM = /^\[(\d{1,3})\]/.exec(text.slice(i));
        if (citeM && known && known[citeM[1]]) {
          flush();
          parent.appendChild(mdCitationBtn(citeM[1]));
          i += citeM[0].length;
          continue;
        }
      }
      buf += ch;
      i += 1;
    }
    flush();
  }

  function mdIsHr(line) {
    return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
  }

  function mdListMatch(line) {
    if (mdIsHr(line)) { return null; }
    var m = /^(\s{0,4})([-*+])\s+(.*)$/.exec(line);
    if (m) { return { ordered: false, text: m[3] }; }
    m = /^(\s{0,4})(\d{1,3})[.)]\s+(.*)$/.exec(line);
    if (m) { return { ordered: true, text: m[3], num: parseInt(m[2], 10) }; }
    return null;
  }

  function mdBlockStart(line) {
    if (!line.trim()) { return true; }
    if (mdIsHr(line)) { return true; }
    if (/^\s{0,3}(```|~~~)/.test(line)) { return true; }
    if (/^\s{0,3}#{1,6}\s+/.test(line)) { return true; }
    if (/^\s{0,3}>\s?/.test(line)) { return true; }
    if (mdListMatch(line)) { return true; }
    return false;
  }

  /* 块级 Markdown：标题 / 列表 / 引用 / 代码块 / 分隔线 / 段落。 */
  function mdBlocks(container, text, known) {
    var src = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var lines = src.split('\n');
    var total = lines.length;
    var i = 0;
    while (i < total) {
      var line = lines[i];
      if (!line.trim()) { i += 1; continue; }
      var fence = /^\s{0,3}(```+|~~~+)/.exec(line);
      if (fence) {
        var fch = fence[1].charAt(0);
        var closeRe = new RegExp('^\\s{0,3}' + (fch === '`' ? '`' : '~') + '{3,}\\s*$');
        var codeLines = [];
        i += 1;
        while (i < total) {
          if (closeRe.test(lines[i])) { i += 1; break; }
          codeLines.push(lines[i]);
          i += 1;
        }
        var pre = el('pre', 'md-pre');
        pre.appendChild(el('code', 'md-pre-code', codeLines.join('\n')));
        container.appendChild(pre);
        continue;
      }
      var hm = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (hm) {
        var lvl = Math.min(6, hm[1].length);
        var tag = lvl <= 2 ? 'h3' : (lvl === 3 ? 'h4' : 'h5');
        var h = el(tag, 'md-h md-h' + lvl);
        mdInline(h, hm[2], known);
        container.appendChild(h);
        i += 1;
        continue;
      }
      if (mdIsHr(line)) {
        container.appendChild(el('hr', 'md-hr'));
        i += 1;
        continue;
      }
      if (/^\s{0,3}>\s?/.test(line)) {
        var quoteLines = [];
        while (i < total && /^\s{0,3}>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
          i += 1;
        }
        var bq = el('blockquote', 'md-quote');
        mdBlocks(bq, quoteLines.join('\n'), known);
        container.appendChild(bq);
        continue;
      }
      var item0 = mdListMatch(line);
      if (item0) {
        var ordered = item0.ordered;
        var list = document.createElement(ordered ? 'ol' : 'ul');
        list.className = 'md-list' + (ordered ? ' md-ol' : ' md-ul');
        if (ordered && item0.num && item0.num !== 1) {
          list.setAttribute('start', String(item0.num));
        }
        while (i < total) {
          var item = mdListMatch(lines[i]);
          if (!item || item.ordered !== ordered) { break; }
          var itemText = item.text;
          i += 1;
          while (i < total && lines[i].trim() && /^\s{2,}/.test(lines[i]) && !mdListMatch(lines[i])) {
            itemText += '\n' + lines[i].trim();
            i += 1;
          }
          var li = document.createElement('li');
          mdInline(li, itemText, known);
          list.appendChild(li);
        }
        container.appendChild(list);
        continue;
      }
      var paraLines = [line];
      i += 1;
      while (i < total && !mdBlockStart(lines[i])) {
        paraLines.push(lines[i]);
        i += 1;
      }
      var p = el('p', 'md-p');
      mdInline(p, paraLines.join('\n'), known);
      container.appendChild(p);
    }
  }

  function renderAnswer(container, text, citations) {
    var known = {};
    (citations || []).forEach(function (src) { known[String(src.n)] = true; });
    var str = String(text || '');
    if (!str.trim()) {
      container.appendChild(document.createTextNode('（没有回答内容）'));
      return;
    }
    mdBlocks(container, str, known);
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
      var acts = document.createElement('div');
      acts.className = 'msg-acts';
      var speakBtn = makeSpeakBtn(msg.content || '');
      if (speakBtn) { acts.appendChild(speakBtn); }
      var meta = document.createElement('div');
      meta.className = 'msg-meta';
      if (msg.mode) {
        var modeLabel = msg.mode === 'hybrid' ? '混合检索'
          : (msg.mode === 'web' ? '联网搜索' : '仅关键词检索');
        meta.appendChild(badge(modeLabel, msg.mode === 'bm25' ? 'warn' : 'acc'));
      }
      var cites = msg.citations || [];
      if (!cites.length) {
        var warn = document.createElement('span');
        warn.className = 'warn-note';
        warn.textContent = msg.mode === 'web'
          ? '回答未引用网络来源，请自行核实'
          : '回答未标注出处，请核对原文';
        meta.appendChild(warn);
      }
      if (meta.childNodes.length) { acts.appendChild(meta); }
      if (acts.childNodes.length) { wrap.appendChild(acts); }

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
          var body = document.createElement('div');
          if (src.url) {
            head.textContent = '[' + src.n + '] ' + (src.title || src.host || '网络来源');
            card.appendChild(head);
            var metaLine = document.createElement('div');
            metaLine.className = 'cite-card-meta';
            var bits = [];
            if (src.host) { bits.push(src.host); }
            if (src.publishedTime) { bits.push(src.publishedTime); }
            if (src.quality) { bits.push(src.quality); }
            metaLine.appendChild(document.createTextNode(bits.join(' · ')));
            if (/^https?:\/\//i.test(src.url)) {
              var link = document.createElement('a');
              link.className = 'cite-link';
              link.href = src.url;
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
              link.textContent = '打开原网页';
              metaLine.appendChild(document.createTextNode(bits.length ? ' · ' : ''));
              metaLine.appendChild(link);
            }
            card.appendChild(metaLine);
          } else {
            head.textContent = '[' + src.n + '] ' + ((src.heading || '正文') +
              ' · 第 ' + ((Number(src.seq) || 0) + 1) + ' 段');
            card.appendChild(head);
          }
          body.textContent = src.text || '';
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
    syncSpeakButtons();
  }

  function setAskBusy(busy) {
    var btn = $('kbAskBtn');
    if (!btn) { return; }
    btn.disabled = busy || !S.doc;
    if (busy) { btn.classList.add('busy'); }
    else { btn.classList.remove('busy'); }
    btn.title = busy ? '正在思考…' : '提问';
    btn.setAttribute('aria-label', busy ? '正在思考' : '提问');
    var modeSel = $('kbAskMode');
    if (modeSel) { modeSel.disabled = !!busy; }
  }

  /* ---------------- 节点笔记：右侧笔记面板 / 全局「我的笔记」 ---------------- */
  var NOTE_MAX = 10000;

  function noteKey(docId, nodeId) {
    return String(docId || '') + '|' + String(nodeId || '');
  }

  function noteNormalize(value) {
    return String(value == null ? '' : value).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  function hasNoteDraft(noteId) {
    return Object.prototype.hasOwnProperty.call(S.noteDrafts, noteId);
  }

  function countOfNode(id) {
    return Number(S.noteCounts && S.noteCounts[id]) || 0;
  }

  function findCurrentNote(noteId) {
    var list = S.notes || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === noteId) { return list[i]; }
    }
    return null;
  }

  function recomputeNoteCounts() {
    var counts = {};
    (S.notes || []).forEach(function (n) {
      if (n && n.status !== 'orphan' && n.nodeId) {
        counts[n.nodeId] = (counts[n.nodeId] || 0) + 1;
      }
    });
    S.noteCounts = counts;
  }

  function notesForNode(nodeId) {
    return (S.notes || []).filter(function (n) {
      return n && n.nodeId === nodeId && n.status !== 'orphan';
    });
  }

  function redrawNotesOnMap() {
    if (S.view !== 'graph' && S.tree && S.doc && S.doc.nodes && S.doc.nodes.length) {
      drawChart();
    }
  }

  function clearNoteTimers() {
    Object.keys(S.noteDraftTimers || {}).forEach(function (id) {
      clearTimeout(S.noteDraftTimers[id]);
    });
    S.noteDraftTimers = {};
    if (S.noteNewTimer) {
      clearTimeout(S.noteNewTimer);
      S.noteNewTimer = null;
    }
    S.noteNewPending = null;
  }

  function resetNotesState() {
    S.notesSeq += 1;
    S.notes = [];
    S.noteCounts = {};
    S.notesState = { docId: '', loading: false, loaded: false, error: '' };
    S.notePaneNodeId = null;
    S.noteFocusId = null;
    S.noteDrafts = {};
    S.noteSaveSeq = {};
    S.noteDeleting = {};
    S.noteNewDrafts = {};
    S.noteNewSeq += 1;
    S.noteNewBusy = false;
    clearNoteTimers();
  }

  function ensureNotesLoaded(force) {
    var d = S.doc;
    if (!d) { return; }
    var st = S.notesState || {};
    if (!force && st.docId === d.id && (st.loading || st.loaded)) {
      if (S.rightMode === 'note') { renderNotePane(); }
      return;
    }
    S.notesSeq += 1;
    var seq = S.notesSeq;
    var docId = d.id;
    var keep = !!force && st.docId === docId;
    if (!keep) {
      S.notes = [];
      S.noteCounts = {};
      S.notePaneNodeId = S.notePaneNodeId || null;
    }
    S.notesState = { docId: docId, loading: true, loaded: keep ? !!st.loaded : false, error: '' };
    if (S.rightMode === 'note') { renderNotePane(); }
    api('/kb/api/docs/' + encodeURIComponent(docId) + '/notes').then(function (data) {
      if (seq !== S.notesSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      S.notesState.loading = false;
      S.notesState.loaded = true;
      S.notesState.error = '';
      S.notes = (data && Array.isArray(data.notes)) ? data.notes : [];
      S.noteCounts = (data && data.counts) || {};
      if (S.rightMode === 'note') { renderNotePane(); }
      redrawNotesOnMap();
      if (S.notesIndex.open) { loadNotesIndex(); }
    }).catch(function (err) {
      if (seq !== S.notesSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      S.notesState.loading = false;
      S.notesState.error = errMsg(err);
      if (S.rightMode === 'note') { renderNotePane(); }
    });
  }

  function noteCardEl(noteId) {
    var body = $('kbNoteBody');
    if (!body) { return null; }
    var cards = body.querySelectorAll('.note-card');
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-note-id') === noteId) { return cards[i]; }
    }
    return null;
  }

  function setNoteSaveState(noteId, text, cls) {
    var card = noteCardEl(noteId);
    if (!card) { return; }
    var st = card.querySelector('.note-save-state');
    if (!st) { return; }
    st.textContent = text || '';
    st.className = 'note-save-state' + (cls ? ' ' + cls : '');
  }

  function updateNoteCardTime(noteId, updatedAt) {
    var card = noteCardEl(noteId);
    if (!card) { return; }
    var t = card.querySelector('.note-card-time');
    if (t) { t.textContent = '更新于 ' + fmtTime(updatedAt); }
  }

  function setNewNoteState(text, cls) {
    var st = $('kbNoteNewState');
    if (!st) { return; }
    st.textContent = text || '';
    st.className = 'note-compose-state' + (cls ? ' ' + cls : '');
  }

  function setNoteAddBusy(busy) {
    var btn = $('kbNoteAddBtn');
    if (!btn) { return; }
    btn.disabled = !!busy;
    btn.textContent = busy ? '保存中…' : '添加笔记';
  }

  function scheduleNoteSave(noteId) {
    if (S.noteDraftTimers[noteId]) { clearTimeout(S.noteDraftTimers[noteId]); }
    S.noteDraftTimers[noteId] = setTimeout(function () {
      delete S.noteDraftTimers[noteId];
      saveNoteDraftNow(noteId);
    }, 1000);
  }

  function onNoteCardInput(noteId, ta) {
    S.noteDrafts[noteId] = ta.value;
    setNoteSaveState(noteId, '未保存…', 'dirty');
    scheduleNoteSave(noteId);
  }

  function saveNoteDraftNow(noteId) {
    if (S.noteDeleting[noteId]) { return; }
    if (S.noteDraftTimers[noteId]) {
      clearTimeout(S.noteDraftTimers[noteId]);
      delete S.noteDraftTimers[noteId];
    }
    if (!hasNoteDraft(noteId)) { return; }
    var draft = S.noteDrafts[noteId];
    var note = findCurrentNote(noteId);
    if (!note) { delete S.noteDrafts[noteId]; return; }
    var body = noteNormalize(draft).trim();
    if (!body) {
      setNoteSaveState(noteId, '内容为空，未保存；不需要可删除', 'err');
      return;
    }
    if (body.length > NOTE_MAX) {
      setNoteSaveState(noteId, '笔记太长了，请控制在 ' + NOTE_MAX + ' 字以内', 'err');
      return;
    }
    if (body === noteNormalize(note.body || '').trim()) {
      delete S.noteDrafts[noteId];
      setNoteSaveState(noteId, '已保存', 'saved');
      return;
    }
    var docIdNow = S.doc && S.doc.id;
    delete S.noteDrafts[noteId];
    S.noteSaveSeq[noteId] = (S.noteSaveSeq[noteId] || 0) + 1;
    var seq = S.noteSaveSeq[noteId];
    setNoteSaveState(noteId, '保存中…', '');
    api('/kb/api/notes/' + encodeURIComponent(noteId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: body })
    }).then(function (data) {
      if (seq !== S.noteSaveSeq[noteId]) { return; }
      var saved = data && data.note;
      var cur = findCurrentNote(noteId);
      if (cur && saved) {
        cur.body = saved.body;
        cur.updatedAt = saved.updatedAt;
      }
      if (!hasNoteDraft(noteId)) {
        setNoteSaveState(noteId, '已保存 ' + fmtTime(saved && saved.updatedAt), 'saved');
        updateNoteCardTime(noteId, saved && saved.updatedAt);
      } else {
        setNoteSaveState(noteId, '未保存…', 'dirty');
      }
    }).catch(function (err) {
      if (seq !== S.noteSaveSeq[noteId]) { return; }
      if (S.doc && S.doc.id === docIdNow && findCurrentNote(noteId) && !hasNoteDraft(noteId)) {
        S.noteDrafts[noteId] = draft;
      }
      setNoteSaveState(noteId, '保存失败：' + errMsg(err), 'err');
    });
  }

  function flushAllNoteDrafts() {
    Object.keys(S.noteDrafts || {}).forEach(function (noteId) {
      saveNoteDraftNow(noteId);
    });
  }

  function submitNewNote(docId, nodeId, opts) {
    opts = opts || {};
    var key = noteKey(docId, nodeId);
    if (!Object.prototype.hasOwnProperty.call(S.noteNewDrafts, key)) { return; }
    var raw = S.noteNewDrafts[key];
    var body = noteNormalize(raw).trim();
    if (!body) {
      delete S.noteNewDrafts[key];
      return;
    }
    if (body.length > NOTE_MAX) {
      setNewNoteState('笔记太长了，请控制在 ' + NOTE_MAX + ' 字以内。', 'err');
      return;
    }
    if (S.noteNewBusy) {
      setTimeout(function () {
        if (S.doc && S.doc.id === docId && S.notePaneNodeId === nodeId) {
          submitNewNote(docId, nodeId, opts);
        } else {
          var pendingKey = noteKey(docId, nodeId);
          if (Object.prototype.hasOwnProperty.call(S.noteNewDrafts, pendingKey)) {
            var rawPending = S.noteNewDrafts[pendingKey];
            var pendingText = noteNormalize(rawPending).trim();
            if (pendingText) {
              postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/notes', {
                nodeId: nodeId, body: pendingText
              }).then(function () {
                if (S.noteNewDrafts[pendingKey] === rawPending) { delete S.noteNewDrafts[pendingKey]; }
              }).catch(function () { /* 保留草稿，稍后可重试 */ });
            }
          }
        }
      }, 350);
      return;
    }
    if (S.noteNewTimer) {
      clearTimeout(S.noteNewTimer);
      S.noteNewTimer = null;
    }
    S.noteNewPending = null;
    S.noteNewBusy = true;
    S.noteNewSeq += 1;
    var seq = S.noteNewSeq;
    setNoteAddBusy(true);
    setNewNoteState('保存中…', '');
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/notes', {
      nodeId: nodeId, body: body
    }).then(function (data) {
      S.noteNewBusy = false;
      setNoteAddBusy(false);
      if (seq !== S.noteNewSeq) { return; }
      var note = data && data.note;
      if (S.noteNewDrafts[key] === raw) { delete S.noteNewDrafts[key]; }
      var sameDoc = !!(S.doc && S.doc.id === docId);
      if (sameDoc && S.notesState.docId === docId) {
        if (S.notesState.loaded) {
          if (note) {
            var exists = false;
            (S.notes || []).forEach(function (n) { if (n && n.id === note.id) { exists = true; } });
            if (!exists) { S.notes.unshift(note); }
            recomputeNoteCounts();
            redrawNotesOnMap();
          }
        } else {
          ensureNotesLoaded(true);
        }
      }
      if (sameDoc && S.rightMode === 'note') {
        if (S.notePaneNodeId === nodeId) {
          renderNotePane();
          if (note && opts.focusNew) {
            var card = noteCardEl(note.id);
            if (card) {
              var ta = card.querySelector('.note-edit');
              if (ta) {
                try { ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; } catch (e) { /* 忽略 */ }
              }
            }
          }
        } else {
          renderNotePane();
          var curKey = noteKey(S.doc.id, S.notePaneNodeId);
          if (Object.prototype.hasOwnProperty.call(S.noteNewDrafts, curKey) &&
              noteNormalize(S.noteNewDrafts[curKey]).trim()) {
            setNewNoteState('未保存…', 'dirty');
          } else {
            setNewNoteState('', '');
          }
        }
      }
      if (S.notesIndex.open) { loadNotesIndex(); }
    }).catch(function (err) {
      S.noteNewBusy = false;
      setNoteAddBusy(false);
      if (S.doc && S.doc.id === docId && S.rightMode === 'note') {
        if (S.notePaneNodeId === nodeId) {
          setNewNoteState('保存失败：' + errMsg(err), 'err');
        } else {
          var errKey = noteKey(S.doc.id, S.notePaneNodeId);
          if (Object.prototype.hasOwnProperty.call(S.noteNewDrafts, errKey) &&
              noteNormalize(S.noteNewDrafts[errKey]).trim()) {
            setNewNoteState('未保存…', 'dirty');
          } else {
            setNewNoteState('', '');
          }
        }
      }
    });
  }

  function flushNewNoteDraft() {
    if (S.noteNewTimer) {
      clearTimeout(S.noteNewTimer);
      S.noteNewTimer = null;
    }
    var p = S.noteNewPending;
    S.noteNewPending = null;
    if (!p) { return; }
    var key = noteKey(p.docId, p.nodeId);
    if (!Object.prototype.hasOwnProperty.call(S.noteNewDrafts, key)) { return; }
    if (noteNormalize(S.noteNewDrafts[key]).trim()) {
      submitNewNote(p.docId, p.nodeId, { focusNew: false });
    } else {
      delete S.noteNewDrafts[key];
    }
  }

  function onNewNoteInput() {
    var ta = $('kbNoteNewInput');
    if (!ta || !S.doc || !S.notePaneNodeId) { return; }
    var key = noteKey(S.doc.id, S.notePaneNodeId);
    S.noteNewDrafts[key] = ta.value;
    if (!noteNormalize(ta.value).trim()) {
      if (S.noteNewTimer) {
        clearTimeout(S.noteNewTimer);
        S.noteNewTimer = null;
      }
      S.noteNewPending = null;
      setNewNoteState('', '');
      return;
    }
    setNewNoteState('未保存…', 'dirty');
    S.noteNewPending = { docId: S.doc.id, nodeId: S.notePaneNodeId };
    if (S.noteNewTimer) { clearTimeout(S.noteNewTimer); }
    S.noteNewTimer = setTimeout(function () {
      S.noteNewTimer = null;
      var p = S.noteNewPending;
      S.noteNewPending = null;
      if (!p) { return; }
      submitNewNote(p.docId, p.nodeId, { focusNew: true });
    }, 1000);
  }

  function addNewNoteNow() {
    if (!S.doc || !S.notePaneNodeId) { return; }
    var docId = S.doc.id;
    var nodeId = S.notePaneNodeId;
    var key = noteKey(docId, nodeId);
    var ta = $('kbNoteNewInput');
    if (!Object.prototype.hasOwnProperty.call(S.noteNewDrafts, key)) {
      S.noteNewDrafts[key] = ta ? ta.value : '';
    }
    if (!noteNormalize(S.noteNewDrafts[key]).trim()) {
      setNewNoteState('先写点内容再保存。', 'err');
      if (ta) { ta.focus(); }
      return;
    }
    if (S.noteNewTimer) {
      clearTimeout(S.noteNewTimer);
      S.noteNewTimer = null;
    }
    S.noteNewPending = null;
    submitNewNote(docId, nodeId, { focusNew: true });
  }

  function renderNoteCard(note) {
    var card = el('div', 'note-card');
    card.setAttribute('data-note-id', note.id);
    var head = el('div', 'note-card-head');
    head.appendChild(el('span', 'note-card-time', '更新于 ' + fmtTime(note.updatedAt)));
    var dirty = hasNoteDraft(note.id);
    head.appendChild(el('span', 'note-save-state' + (dirty ? ' dirty' : ' saved'),
      dirty ? '未保存…' : '已保存'));
    var saveBtn = el('button', 'link-btn', '保存');
    saveBtn.type = 'button';
    saveBtn.title = '立即保存（Ctrl+S / Ctrl+Enter）';
    saveBtn.addEventListener('click', function () { saveNoteDraftNow(note.id); });
    head.appendChild(saveBtn);
    var delBtn = el('button', 'link-btn', '删除');
    delBtn.type = 'button';
    delBtn.addEventListener('click', function () { deleteNote(note.id); });
    head.appendChild(delBtn);
    card.appendChild(head);

    var ta = document.createElement('textarea');
    ta.className = 'note-edit';
    ta.maxLength = NOTE_MAX;
    ta.placeholder = '写下对这个节点的笔记…';
    ta.setAttribute('aria-label', '编辑笔记');
    ta.value = hasNoteDraft(note.id) ? S.noteDrafts[note.id] : (note.body || '');
    ta.addEventListener('input', function () { onNoteCardInput(note.id, ta); });
    ta.addEventListener('blur', function () {
      if (hasNoteDraft(note.id)) { saveNoteDraftNow(note.id); }
    });
    ta.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S' || e.key === 'Enter')) {
        e.preventDefault();
        saveNoteDraftNow(note.id);
      }
    });
    card.appendChild(ta);
    return card;
  }

  function renderNotePane() {
    var meta = $('kbNoteMeta');
    var body = $('kbNoteBody');
    var input = $('kbNoteNewInput');
    var addBtn = $('kbNoteAddBtn');
    if (!meta || !body) { return; }
    meta.textContent = '';
    body.textContent = '';
    if (!S.doc) {
      meta.textContent = '还没有选中文档';
      body.appendChild(el('div', 'note-empty', '先在左侧选择或上传一份文档。'));
      if (input) { input.value = ''; input.disabled = true; }
      if (addBtn) { addBtn.disabled = true; }
      return;
    }
    var nodeId = S.notePaneNodeId;
    var node = (S.tree && nodeId) ? S.tree.byId[nodeId] : null;
    if (!nodeId || !node) {
      meta.textContent = (S.doc.title || '当前文档') + ' · 未选择节点';
      body.appendChild(el('div', 'note-empty', '右键导图节点（手机点工具栏「节点操作」）选择「记笔记 / 查看笔记」，即可在这里查看和编辑这个节点的笔记。'));
      if (input) { input.value = ''; input.disabled = true; }
      if (addBtn) { addBtn.disabled = true; }
      setNewNoteState('', '');
      return;
    }
    var full = nodePath(nodeId);
    var list = notesForNode(nodeId);
    meta.textContent = '路径：' + full.join(' › ') + ' · ' + (list.length ? list.length + ' 条笔记' : '还没有笔记');
    meta.title = full.join(' › ');
    if (input) {
      input.disabled = false;
      input.value = S.noteNewDrafts[noteKey(S.doc.id, nodeId)] || '';
    }
    if (addBtn) { addBtn.disabled = !!S.noteNewBusy; }
    setNoteAddBusy(!!S.noteNewBusy);

    var st = S.notesState || {};
    if (st.docId === S.doc.id && st.loading && !st.loaded) {
      var loading = el('div', 'note-state');
      loading.appendChild(el('span', 'np-spinner'));
      loading.appendChild(document.createTextNode('正在读取笔记…'));
      body.appendChild(loading);
      return;
    }
    if (st.docId === S.doc.id && st.error && !st.loaded) {
      var errBox = el('div', 'note-state note-error');
      errBox.appendChild(document.createTextNode('读取笔记失败：' + st.error + ' '));
      var retry = el('button', 'np-btn', '重试');
      retry.type = 'button';
      retry.addEventListener('click', function () { ensureNotesLoaded(true); });
      errBox.appendChild(retry);
      body.appendChild(errBox);
      return;
    }
    if (!list.length) {
      body.appendChild(el('div', 'note-empty',
        '这个节点还没有笔记。在下面写一条吧——一个节点可以记多条，纯文本，停止输入后自动保存。'));
    } else {
      list.forEach(function (note) { body.appendChild(renderNoteCard(note)); });
    }
    if (S.noteFocusId) {
      var target = noteCardEl(S.noteFocusId);
      S.noteFocusId = null;
      if (target) {
        try { target.scrollIntoView({ block: 'nearest' }); } catch (e) { /* 忽略 */ }
      }
    }
  }

  function openNotePane(nodeId) {
    if (!S.doc || !S.tree || !S.tree.byId[nodeId]) { return; }
    flushAllNoteDrafts();
    flushNewNoteDraft();
    if (isFull() && fullChatOff()) { setFullChat(false); }
    if (window.TBASR && window.TBASR.recording && window.TBASR.recording()) {
      try { window.TBASR.cancel(); } catch (e) { /* 忽略 */ }
    }
    S.notePaneNodeId = nodeId;
    if (!S.focus || S.focus.id !== nodeId) {
      try { setFocus(nodeId, { force: true, keepPanel: true }); } catch (e) { /* 忽略 */ }
    }
    setRightMode('note');
    if (!isFull() && window.matchMedia &&
        window.matchMedia('(max-width:1024px)').matches) {
      if (S.view !== 'chat') { switchView('chat'); }
    }
    ensureNotesLoaded(false);
    renderNotePane();
  }

  function deleteNote(noteId) {
    if (!noteId) { return; }
    if (!window.confirm('确定删除这条笔记吗？删除后无法恢复。')) { return; }
    S.noteDeleting[noteId] = true;
    if (S.noteDraftTimers[noteId]) {
      clearTimeout(S.noteDraftTimers[noteId]);
      delete S.noteDraftTimers[noteId];
    }
    delete S.noteDrafts[noteId];
    api('/kb/api/notes/' + encodeURIComponent(noteId), { method: 'DELETE' }).then(function () {
      delete S.noteDeleting[noteId];
      delete S.noteSaveSeq[noteId];
      S.notes = (S.notes || []).filter(function (n) { return n.id !== noteId; });
      recomputeNoteCounts();
      redrawNotesOnMap();
      if (S.rightMode === 'note') { renderNotePane(); }
      if (S.notesIndex.open) { loadNotesIndex(); }
      toast('笔记已删除');
    }).catch(function (err) {
      delete S.noteDeleting[noteId];
      toast('删除笔记失败：' + errMsg(err), true);
      if (S.rightMode === 'note') { renderNotePane(); }
    });
  }

  /* ---- 全局「我的笔记」 ---- */
  function renderNotesDocFilter() {
    var sel = $('kbNotesDocFilter');
    if (!sel) { return; }
    sel.textContent = '';
    var all = document.createElement('option');
    all.value = '';
    all.textContent = '全部文档';
    sel.appendChild(all);
    (S.docs || []).forEach(function (d) {
      var opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = d.title || d.filename || d.id;
      sel.appendChild(opt);
    });
    if (S.notesIndex.docId) { sel.value = S.notesIndex.docId; }
  }

  function openNotesModal() {
    var mask = $('kbNotesMask');
    if (!mask) { return; }
    flushAllNoteDrafts();
    flushNewNoteDraft();
    S.notesIndex.open = true;
    S.notesIndex.query = '';
    S.notesIndex.docId = '';
    S.notesIndex.notes = [];
    S.notesIndex.truncated = false;
    S.notesIndex.error = '';
    S.notesIndex.rebind = null;
    S.notesIndex.rebindError = '';
    S.notesIndex.rebindBusy = false;
    var input = $('kbNotesSearch');
    if (input) { input.value = ''; }
    renderNotesDocFilter();
    var sel = $('kbNotesDocFilter');
    if (sel) { sel.value = ''; }
    mask.classList.remove('hide');
    document.body.classList.add('kb-notes-open');
    loadNotesIndex();
    if (input) {
      try { input.focus(); } catch (e) { /* 忽略 */ }
    }
  }

  function closeNotesModal() {
    var mask = $('kbNotesMask');
    if (mask) { mask.classList.add('hide'); }
    S.notesIndex.open = false;
    S.notesIndex.rebind = null;
    S.notesIndex.rebindError = '';
    S.notesIndex.rebindBusy = false;
    S.notesIndex.seq += 1;
    S.notesIndex.loading = false;
    document.body.classList.remove('kb-notes-open');
    if (S.notesSearchTimer) {
      clearTimeout(S.notesSearchTimer);
      S.notesSearchTimer = null;
    }
  }

  function loadNotesIndex() {
    if (!S.notesIndex.open) { return; }
    S.notesIndex.seq += 1;
    var seq = S.notesIndex.seq;
    S.notesIndex.loading = true;
    S.notesIndex.error = '';
    renderNotesModal();
    var params = [];
    if (S.notesIndex.query) { params.push('q=' + encodeURIComponent(S.notesIndex.query)); }
    if (S.notesIndex.docId) { params.push('docId=' + encodeURIComponent(S.notesIndex.docId)); }
    api('/kb/api/notes' + (params.length ? '?' + params.join('&') : '')).then(function (data) {
      if (seq !== S.notesIndex.seq || !S.notesIndex.open) { return; }
      S.notesIndex.loading = false;
      S.notesIndex.error = '';
      S.notesIndex.notes = (data && Array.isArray(data.notes)) ? data.notes : [];
      S.notesIndex.truncated = !!(data && data.truncated);
      S.notesIndex.limit = (data && Number(data.limit)) || 300;
      renderNotesModal();
    }).catch(function (err) {
      if (seq !== S.notesIndex.seq || !S.notesIndex.open) { return; }
      S.notesIndex.loading = false;
      S.notesIndex.error = errMsg(err);
      renderNotesModal();
    });
  }

  function locateNote(note) {
    if (!note) { return; }
    if (note.status === 'orphan') {
      toast('这条笔记未归档，请先「重新绑定」到节点。', true);
      return;
    }
    closeNotesModal();
    if (S.doc && S.doc.id === note.docId) {
      focusNoteNode(note);
      return;
    }
    selectDoc(note.docId, {
      afterLoad: function () { focusNoteNode(note); }
    });
  }

  function focusNoteNode(note) {
    if (!S.doc || S.doc.id !== note.docId) { return; }
    if (!S.tree || !S.tree.byId[note.nodeId]) {
      toast('这条笔记对应的节点在当前导图中已不存在，可以在「我的笔记」里重新绑定。', true);
      return;
    }
    S.noteFocusId = note.id;
    openNotePane(note.nodeId);
  }

  function toggleRebind(note) {
    var rb = S.notesIndex.rebind;
    if (rb && rb.noteId === note.id) {
      S.notesIndex.rebind = null;
      S.notesIndex.rebindError = '';
      renderNotesModal();
      return;
    }
    S.notesIndex.rebind = { noteId: note.id, note: note };
    S.notesIndex.rebindError = '';
    delete S.notesIndex.rebindPick[note.id];
    renderNotesModal();
    loadDocNodesForRebind(note.docId);
  }

  function loadDocNodesForRebind(docId) {
    if (S.notesIndex.rebindNodes[docId]) {
      renderNotesModal();
      return;
    }
    S.notesIndex.rebindLoading = true;
    S.notesIndex.rebindError = '';
    renderNotesModal();
    api('/kb/api/docs/' + encodeURIComponent(docId)).then(function (data) {
      var nodes = (data && data.doc && data.doc.nodes) || [];
      var opts = [];
      function walk(list, prefix) {
        (Array.isArray(list) ? list : []).forEach(function (n) {
          if (!n || typeof n !== 'object') { return; }
          var id = n.id != null ? String(n.id) : '';
          var text = String(n.text || '').trim() || '（未命名节点）';
          var full = prefix.concat([text]);
          if (id) { opts.push({ id: id, label: full.join(' › ') }); }
          walk(n.children, full);
        });
      }
      walk(nodes, []);
      S.notesIndex.rebindNodes[docId] = opts;
      S.notesIndex.rebindLoading = false;
      renderNotesModal();
    }).catch(function (err) {
      S.notesIndex.rebindLoading = false;
      S.notesIndex.rebindError = errMsg(err);
      renderNotesModal();
    });
  }

  function confirmRebind(note) {
    if (S.notesIndex.rebindBusy) { return; }
    var pick = S.notesIndex.rebindPick[note.id] || '';
    if (!pick) {
      toast('先选择一个要绑定的节点。', true);
      return;
    }
    S.notesIndex.rebindBusy = true;
    renderNotesModal();
    postJson('/kb/api/notes/' + encodeURIComponent(note.id) + '/rebind', { nodeId: pick }).then(function (data) {
      S.notesIndex.rebindBusy = false;
      S.notesIndex.rebind = null;
      delete S.notesIndex.rebindPick[note.id];
      var updated = data && data.note;
      toast('笔记已重新绑定到节点：' + ((updated && updated.nodeText) || ''));
      loadNotesIndex();
      if (S.doc && S.doc.id === note.docId) { ensureNotesLoaded(true); }
    }).catch(function (err) {
      S.notesIndex.rebindBusy = false;
      renderNotesModal();
      toast('重新绑定失败：' + errMsg(err), true);
    });
  }

  function renderRebindBox(note) {
    var box = el('div', 'notes-rebind');
    if (S.notesIndex.rebindLoading) {
      box.appendChild(el('span', 'notes-rebind-hint', '正在读取文档节点…'));
      return box;
    }
    if (S.notesIndex.rebindError) {
      box.appendChild(el('span', 'notes-rebind-err', '读取节点失败：' + S.notesIndex.rebindError));
      var retryBtn = el('button', 'link-btn', '重试');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', function () { loadDocNodesForRebind(note.docId); });
      box.appendChild(retryBtn);
      return box;
    }
    var nodes = S.notesIndex.rebindNodes[note.docId] || [];
    if (!nodes.length) {
      box.appendChild(el('span', 'notes-rebind-hint',
        '这份文档还没有导图节点，无法重新绑定；可以重新生成导图后再试。'));
      return box;
    }
    var sel = document.createElement('select');
    sel.setAttribute('aria-label', '选择要绑定的节点');
    var ph = document.createElement('option');
    ph.value = '';
    ph.textContent = '选择当前导图里的节点…';
    sel.appendChild(ph);
    nodes.forEach(function (item) {
      var opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.label.length > 64 ? item.label.slice(0, 63) + '…' : item.label;
      sel.appendChild(opt);
    });
    sel.value = S.notesIndex.rebindPick[note.id] || '';
    sel.addEventListener('change', function () {
      S.notesIndex.rebindPick[note.id] = sel.value;
    });
    box.appendChild(sel);
    var okBtn = el('button', 'btn btn-main btn-sm', S.notesIndex.rebindBusy ? '绑定中…' : '确认绑定');
    okBtn.type = 'button';
    okBtn.disabled = !!S.notesIndex.rebindBusy;
    okBtn.addEventListener('click', function () { confirmRebind(note); });
    box.appendChild(okBtn);
    var cancelBtn = el('button', 'link-btn', '取消');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', function () {
      S.notesIndex.rebind = null;
      renderNotesModal();
    });
    box.appendChild(cancelBtn);
    return box;
  }

  function renderNotesItem(note) {
    var orphan = note.status === 'orphan';
    var item = el('div', 'notes-item' + (orphan ? ' orphan' : ''));
    var head = el('div', 'notes-item-head');
    var title = el('div', 'notes-item-title');
    title.appendChild(document.createTextNode(note.nodeText || '（未命名节点）'));
    if (orphan) { title.appendChild(badge('未归档', 'warn')); }
    head.appendChild(title);

    var acts = el('div', 'notes-item-acts');
    if (orphan) {
      var rbOpen = S.notesIndex.rebind && S.notesIndex.rebind.noteId === note.id;
      var rbBtn = el('button', 'link-btn', rbOpen ? '取消绑定' : '重新绑定');
      rbBtn.type = 'button';
      rbBtn.title = '把这条笔记绑定到这份文档当前导图里的一个节点';
      rbBtn.addEventListener('click', function () { toggleRebind(note); });
      acts.appendChild(rbBtn);
    } else {
      var locBtn = el('button', 'link-btn', '定位');
      locBtn.type = 'button';
      locBtn.title = '打开文档并定位到节点笔记';
      locBtn.addEventListener('click', function () { locateNote(note); });
      acts.appendChild(locBtn);
    }
    var delBtn = el('button', 'link-btn', '删除');
    delBtn.type = 'button';
    delBtn.addEventListener('click', function () { deleteNote(note.id); });
    acts.appendChild(delBtn);
    head.appendChild(acts);
    item.appendChild(head);

    var crumbs = (note.path || []).slice();
    if (crumbs.length && crumbs[crumbs.length - 1] === note.nodeText) { crumbs = crumbs.slice(0, -1); }
    var pathText = (note.docTitle || '未命名文档') + (crumbs.length ? ' · ' + crumbs.join(' › ') : '');
    item.appendChild(el('div', 'notes-item-path', pathText));
    item.appendChild(el('div', 'notes-item-body', note.body || ''));
    item.appendChild(el('div', 'notes-item-time', '更新于 ' + fmtTime(note.updatedAt)));

    if (orphan && S.notesIndex.rebind && S.notesIndex.rebind.noteId === note.id) {
      item.appendChild(renderRebindBox(note));
    }
    return item;
  }

  function renderNotesModal() {
    var list = $('kbNotesList');
    var count = $('kbNotesCount');
    if (!list) { return; }
    list.textContent = '';
    var idx = S.notesIndex;
    if (count) {
      if (idx.loading) {
        count.textContent = '正在读取…';
      } else {
        count.textContent = '共 ' + idx.notes.length + ' 条' +
          (idx.truncated ? '（仅显示前 ' + idx.limit + ' 条，可用搜索或筛选缩小范围）' : '');
      }
    }
    if (idx.loading && !idx.notes.length) {
      var loading = el('div', 'note-state');
      loading.appendChild(el('span', 'np-spinner'));
      loading.appendChild(document.createTextNode('正在读取笔记…'));
      list.appendChild(loading);
      return;
    }
    if (idx.error) {
      var errBox = el('div', 'note-state note-error');
      errBox.appendChild(document.createTextNode('读取笔记失败：' + idx.error + ' '));
      var retry = el('button', 'np-btn', '重试');
      retry.type = 'button';
      retry.addEventListener('click', function () { loadNotesIndex(); });
      errBox.appendChild(retry);
      list.appendChild(errBox);
      return;
    }
    if (!idx.notes.length) {
      var emptyText = (idx.query || idx.docId)
        ? '没有匹配的笔记。换个关键词或筛选条件试试。'
        : '还没有节点笔记。在导图里右键任意节点，选择「记笔记」开始记录吧。';
      list.appendChild(el('div', 'notes-empty', emptyText));
      return;
    }
    idx.notes.forEach(function (note) {
      if (note) { list.appendChild(renderNotesItem(note)); }
    });
  }

  /* ---------------- 文档视图 ---------------- */
  /* 有当前文档时「返回工具箱」放在文档头按钮旁；没有文档时回到顶栏上方，保证空库也能返回。 */
  function syncBackLink(hasDoc) {
    var topBack = $('kbBackTop');
    var docBack = $('kbDocBack');
    if (topBack) { topBack.classList.toggle('hide', !!hasDoc); }
    if (docBack) { docBack.classList.toggle('hide', !hasDoc); }
  }

  function renderDoc() {
    if (!S.doc) { clearDocView(); return; }
    $('kbEmpty').classList.add('hide');
    $('kbDocView').classList.remove('hide');
    var docHead = $('kbDocHead');
    if (docHead) { docHead.classList.remove('hide'); }
    syncBackLink(true);
    renderHeader();
    updateMasteryUI();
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
    ensureAnnotationsLoaded(false);
    if (S.rightMode === 'source' && (!S.source || S.source.docId !== S.doc.id)) {
      refreshSourcePane();
    }
    ensureNotesLoaded(false);
    if (S.rightMode === 'note') { renderNotePane(); }
    if (S.rightMode === 'ask' &&
        (S.askHelper.docId !== S.doc.id || !S.askHelper.loaded)) {
      ensureAskHelperLoaded(false);
    }
  }

  function clearDocView() {
    stopVoice();
    stopPoll();
    closeMapMore();
    if (isFull()) { setFull(false); }
    flushAllNoteDrafts();
    flushNewNoteDraft();
    flushAskDrafts();
    S.doc = null;
    S.messages = [];
    S.focus = null;
    S.tree = null;
    resetSourceState();
    setRightMode('chat');
    resetNotesState();
    resetAskHelperState();
    resetLearningState(null);
    disposeChart();
    resetGraphState(null);
    if (S.graphChart) {
      try { S.graphChart.dispose(); } catch (e) { /* 忽略 */ }
      S.graphChart = null;
    }
    $('kbDocView').classList.add('hide');
    var docHead = $('kbDocHead');
    if (docHead) { docHead.classList.add('hide'); }
    syncBackLink(false);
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
        var wasBuilding = S.doc.mapStatus === 'running' || S.doc.mapStatus === 'pending';
        S.doc = data.doc;
        S.tree = null;
        S.focus = null;
        resetLearningState(S.doc.mastery);
        if (S.doc.nodes && S.doc.nodes.length) { ensureTree(S.doc.nodes); }
        var mapSettled = wasBuilding && S.doc.mapStatus !== 'running' && S.doc.mapStatus !== 'pending';
        if (mapSettled) {
          resetNotesState();
          ensureNotesLoaded(true);
        }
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
    stopVoice();
    stopPoll();
    flushAllNoteDrafts();
    flushNewNoteDraft();
    flushAskDrafts();
    resetSourceState();
    resetNotesState();
    resetAskHelperState();
    resetGraphState(null);
    if (S.feyn && S.feyn.open) { closeFeynman({ force: true }); }
    if (S.anim && S.anim.open) { closeNodeAnim({ force: true }); }
    closeNodeMenu();
    hideSelMenu();
    S.focus = null;
    closeNodePanel();
    updateFocusUI();
    api('/kb/api/docs/' + encodeURIComponent(docId)).then(function (data) {
      if (token !== S.loadToken) { return null; }
      S.doc = data.doc;
      S.tree = null;
      S.messages = [];
      S.focus = null;
      resetLearningState(S.doc.mastery);
      ensureTree(S.doc.nodes || []);
      return api('/kb/api/docs/' + encodeURIComponent(docId) + '/messages').then(function (mdata) {
        if (token !== S.loadToken) { return; }
        S.messages = (mdata && mdata.messages) || [];
        renderDocs();
        renderDoc();
        if (typeof opts.afterLoad === 'function') {
          try { opts.afterLoad(); } catch (e) { /* 忽略定位回调异常 */ }
        }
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

  function setUrlBusy(busy) {
    var btn = $('kbUrlBtn');
    var input = $('kbUrlInput');
    var row = $('kbUrlImport');
    if (btn) { btn.disabled = !!busy; }
    if (input) { input.disabled = !!busy; }
    if (row) { row.classList.toggle('busy', !!busy); }
    var folderUploadBtn = $('kbFolderUploadBtn');
    if (folderUploadBtn) { folderUploadBtn.disabled = !!busy; }
  }

  function currentUploadFolderId() {
    var sel = $('kbFolderTarget');
    return sel ? String(sel.value || '') : '';
  }

  function uploadFile(file, folderIdOverride) {
    if (!file || S.uploading || S.importingUrl) { return; }
    var inModal = folderIdOverride != null;
    var folderId = inModal ? String(folderIdOverride || '') : currentUploadFolderId();
    var folder = folderId ? folderById(folderId) : null;
    function report(text, isErr) {
      showUploadMsg(text, isErr);
      if (inModal) { showFolderMsg(text, isErr); }
    }
    if (!folderId || !folder) {
      report(inModal
        ? '文件夹不存在或已删除，请重新打开文件夹。'
        : '请先在「文件列表」新建并选择一个文件夹，再上传文档。', true);
      return;
    }
    var name = String(file.name || '');
    var dot = name.lastIndexOf('.');
    var ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
    if (['.txt', '.md', '.markdown', '.html', '.htm', '.pdf', '.docx', '.xlsx', '.xls'].indexOf(ext) < 0) {
      report('暂不支持这种文件格式，请上传 txt / md / markdown / html / pdf / docx / xlsx。', true);
      return;
    }
    var maxMb = (S.status && S.status.uploadMb) || 30;
    if (file.size > maxMb * 1024 * 1024) {
      report('文件太大了，最多 ' + maxMb + ' MB。', true);
      return;
    }
    S.uploading = true;
    $('kbDrop').classList.add('busy');
    setUrlBusy(true);
    report(folder ? '正在上传到「' + folder.name + '」并建立索引…' : '正在解析、切分并建立索引…', false);
    var fd = new FormData();
    fd.append('file', file);
    if (folderId) { fd.append('folderId', folderId); }
    api('/kb/api/docs', { method: 'POST', body: fd }).then(function (data) {
      S.uploading = false;
      $('kbDrop').classList.remove('busy');
      setUrlBusy(false);
      var okText = folder
        ? '上传成功，已存入「' + folder.name + '」，正在生成导图…'
        : '上传成功，正在生成导图…';
      report(okText, false);
      var docId = data.doc.id;
      return refreshDocs(true).then(function () {
        if (inModal && S.folderModal.open) { closeFolderModal(); }
        selectDoc(docId, { autoMap: true });
        setTimeout(function () {
          var el = $('kbUploadMsg');
          if (el && el.textContent.indexOf('上传成功') === 0) { hideUploadMsg(); }
        }, 4000);
      });
    }).catch(function (err) {
      S.uploading = false;
      $('kbDrop').classList.remove('busy');
      setUrlBusy(false);
      report(errMsg(err), true);
    });
  }

  function importUrl() {
    if (S.importingUrl || S.uploading) { return; }
    var input = $('kbUrlInput');
    var url = input ? String(input.value || '').trim() : '';
    if (!url) {
      showUploadMsg('先粘贴一个网页链接，例如 https://example.com/article。', true);
      if (input) { input.focus(); }
      return;
    }
    if (url.length > 1000) {
      showUploadMsg('网址太长了。', true);
      return;
    }
    var folderId = currentUploadFolderId();
    var folder = folderId ? folderById(folderId) : null;
    if (!folderId || !folder) {
      showUploadMsg('请先在「文件列表」新建并选择一个文件夹，再导入网页。', true);
      return;
    }
    S.importingUrl = true;
    if ($('kbDrop')) { $('kbDrop').classList.add('busy'); }
    setUrlBusy(true);
    showUploadMsg('正在抓取网页并解析…', false);
    postJson('/kb/api/docs/from-url', { url: url, folderId: folderId }).then(function (data) {
      S.importingUrl = false;
      if ($('kbDrop')) { $('kbDrop').classList.remove('busy'); }
      setUrlBusy(false);
      if (input) { input.value = ''; }
      showUploadMsg(folder
        ? '网页已导入，已存入「' + folder.name + '」，正在生成导图…'
        : '网页已导入，正在生成导图…', false);
      var docId = data.doc.id;
      return refreshDocs(true).then(function () {
        selectDoc(docId, { autoMap: true });
        setTimeout(function () {
          var el = $('kbUploadMsg');
          if (el && el.textContent.indexOf('网页已导入') === 0) { hideUploadMsg(); }
        }, 4000);
      });
    }).catch(function (err) {
      S.importingUrl = false;
      if ($('kbDrop')) { $('kbDrop').classList.remove('busy'); }
      setUrlBusy(false);
      showUploadMsg(errMsg(err), true);
    });
  }

  /* ---------------- 导图生成 / 重建向量 / 保存 / 删除 / 清空 ---------------- */
  function generateMap() {
    if (!S.doc || S.mapping) { return; }
    var docId = S.doc.id;
    flushAllNoteDrafts();
    flushNewNoteDraft();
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
      S.doc.mastery = {};
      resetLearningState(null);
      ensureTree(S.doc.nodes);
      updateFocusUI();
      renderHeader();
      renderMap();
      resetNotesState();
      ensureNotesLoaded(true);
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

  function deleteDocById(doc) {
    if (!doc) { return; }
    var docId = doc.id;
    var title = doc.title || doc.filename || '这份文档';
    if (!window.confirm('确定删除《' + title + '》吗？文档、导图、对话记录、节点笔记和提问助手记录会一起删掉。')) { return; }
    var wasCurrent = !!(S.doc && S.doc.id === docId);
    api('/kb/api/docs/' + encodeURIComponent(docId), { method: 'DELETE' }).then(function () {
      toast('文档已删除');
      return refreshDocs(true).then(function () {
        if (S.notesIndex.open) {
          renderNotesDocFilter();
          loadNotesIndex();
        }
        if (wasCurrent) {
          if (S.folderModal.open) { closeFolderModal(); }
          if (S.docs.length) { selectDoc(S.docs[0].id); }
          else { clearDocView(); }
        }
      });
    }).catch(function (err) {
      toast('删除失败：' + errMsg(err), true);
    });
  }

  function deleteDoc() {
    if (!S.doc) { return; }
    deleteDocById(S.doc);
  }

  function clearChat() {
    if (!S.doc || !S.messages.length) { return; }
    if (!window.confirm('清空这份文档的全部对话？')) { return; }
    var docId = S.doc.id;
    api('/kb/api/docs/' + encodeURIComponent(docId) + '/messages', { method: 'DELETE' }).then(function () {
      if (!S.doc || S.doc.id !== docId) { return; }
      stopVoice();
      S.messages = [];
      renderMessages();
      updateDocButtons();
      toast('对话已清空');
    }).catch(function (err) {
      toast('清空失败：' + errMsg(err), true);
    });
  }

  /* ---------------- 提问 ---------------- */
  var ASK_MODE_KEY = 'tb_kb_ask_mode';

  function readAskMode() {
    try {
      return window.localStorage.getItem(ASK_MODE_KEY) === 'web' ? 'web' : 'doc';
    } catch (e) { return 'doc'; }
  }

  function syncAskModeUI() {
    var isWeb = S.askMode === 'web';
    var modeSel = $('kbAskMode');
    if (modeSel && modeSel.value !== (isWeb ? 'web' : 'doc')) {
      modeSel.value = isWeb ? 'web' : 'doc';
    }
    var input = $('kbAskInput');
    if (input) {
      input.placeholder = isWeb
        ? '自由发挥：联网搜索整个互联网回答，例如：这个知识点现实中怎么用？'
        : '就这份文档提问，例如：第二章的核心观点是什么？';
    }
  }

  function setAskMode(mode) {
    var next = mode === 'web' ? 'web' : 'doc';
    if (S.askMode === next) { return; }
    S.askMode = next;
    try { window.localStorage.setItem(ASK_MODE_KEY, next); } catch (e) { /* 忽略 */ }
    syncAskModeUI();
  }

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
    var askMode = S.askMode === 'web' ? 'web' : 'doc';
    var focusPayload = S.focus ? [{ text: S.focus.text, path: S.focus.path.slice() }] : [];
    var focusForUi = focusPayload.slice();

    S.asking = true;
    setAskBusy(true);
    input.value = '';
    autoGrow();

    S.messages.push({ role: 'user', content: question, focus: focusForUi, citations: [] });
    S.messages.push({
      role: 'assistant',
      content: askMode === 'web' ? '正在联网搜索并思考…' : '正在检索原文并思考…',
      citations: [], pending: true
    });
    renderMessages();
    updateDocButtons();

    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/ask',
      { question: question, focus: focusPayload, mode: askMode }).then(function (data) {
      if (!S.doc || S.doc.id !== docId) { return; }
      S.messages.pop();
      S.messages.pop();
      S.messages.push({ id: data.userMessageId, role: 'user', content: question,
        focus: focusForUi, citations: [] });
      S.messages.push({ id: data.assistantMessageId, role: 'assistant', content: data.answer,
        citations: data.sources || [], mode: data.mode, model: data.model });
      renderMessages();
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

  /* ---------------- 豆包聊天：内嵌实时语音通话 ---------------- */
  var DOUBAO_SCENE_KEY = 'tb_kb_doubao_scene';
  var DOUBAO_VOICE_KEY = 'tb_kb_doubao_voice';
  var DOUBAO_SUBS_KEY = 'tb_kb_doubao_subs';
  var DOUBAO_DEFAULT_SCENE = 'chill';

  function doubaoSceneName() {
    var sel = $('kbDoubaoScene');
    if (sel && sel.options.length && sel.selectedIndex >= 0) {
      return sel.options[sel.selectedIndex].textContent || '';
    }
    return '学习歇会';
  }

  function doubaoSyncSubs(on) {
    on = !!on;
    var box = $('kbDoubaoSubs');
    var btn = $('kbDoubaoSubsBtn');
    if (box) { box.classList.toggle('hide', !on); }
    if (btn) {
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    try { localStorage.setItem(DOUBAO_SUBS_KEY, on ? '1' : '0'); } catch (e) { /* 忽略 */ }
  }

  function doubaoShowBubble(boxId, textId, text) {
    var box = $(boxId), span = $(textId);
    if (!box || !span) { return; }
    if (!text) { box.hidden = true; return; }
    box.hidden = false;
    span.textContent = text;
    var wrap = $('kbDoubaoSubs');
    if (wrap) { wrap.scrollTop = wrap.scrollHeight; }
  }

  function doubaoResetBubbles() {
    var me = $('kbDoubaoMe'), ai = $('kbDoubaoAi');
    var meBox = $('kbDoubaoMeBox'), aiBox = $('kbDoubaoAiBox');
    if (me) { me.textContent = ''; }
    if (ai) { ai.textContent = ''; }
    if (meBox) { meBox.hidden = true; }
    if (aiBox) { aiBox.hidden = true; }
  }

  function doubaoTick() {
    if (!S.doubao.active) { return; }
    var sec = Math.max(0, Math.floor((Date.now() - S.doubao.startedAt) / 1000));
    var mm = Math.floor(sec / 60), ss = sec % 60;
    var text = (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss;
    var t = $('kbDoubaoTimer'), pt = $('kbDoubaoPillTimer');
    if (t) { t.textContent = text; }
    if (pt) { pt.textContent = text; }
  }

  function doubaoStartTimer() {
    S.doubao.startedAt = Date.now();
    doubaoTick();
    if (S.doubao.timer) { clearInterval(S.doubao.timer); }
    S.doubao.timer = setInterval(doubaoTick, 500);
  }

  function doubaoStopTimer() {
    if (S.doubao.timer) { clearInterval(S.doubao.timer); S.doubao.timer = null; }
    S.doubao.startedAt = 0;
    var t = $('kbDoubaoTimer'), pt = $('kbDoubaoPillTimer');
    if (t) { t.textContent = '00:00'; }
    if (pt) { pt.textContent = '00:00'; }
  }

  function doubaoOnState(state, text) {
    var orb = $('kbDoubaoOrb'), stateEl = $('kbDoubaoState'), orbTxt = $('kbDoubaoOrbTxt');
    var pillState = $('kbDoubaoPillState');
    if (orb) { orb.setAttribute('data-s', state || 'idle'); }
    if (stateEl) { stateEl.textContent = text || ''; }
    if (orbTxt) {
      if (S.doubao.active) {
        orbTxt.textContent = (state === 'idle') ? '连接中…' : '';
      } else {
        orbTxt.textContent = '点我开始';
      }
    }
    if (pillState) {
      pillState.textContent = state === 'speaking' ? '豆包在说'
        : (state === 'live' ? '正在听你说' : '连接中');
    }
    /* 收起成悬浮条时被服务端挂断/出错（空闲 30 秒、满 10 分钟、断线）：自动弹回弹窗显示原因 */
    if (state === 'idle' && !S.doubao.active && S.doubao.minimized) {
      doubaoRestore();
      if (text) { toast(text); }
    }
  }

  function doubaoOnActive(on) {
    on = !!on;
    S.doubao.active = on;
    var card = $('kbDoubaoCard');
    var startBtn = $('kbDoubaoStartBtn'), hangBtn = $('kbDoubaoHangBtn');
    var minBtn = $('kbDoubaoMinBtn'), timerEl = $('kbDoubaoTimer');
    var sceneSel = $('kbDoubaoScene'), voiceSel = $('kbDoubaoVoice');
    if (card) { card.classList.toggle('is-active', on); }
    if (startBtn) { startBtn.disabled = on; }
    if (hangBtn) { hangBtn.disabled = !on; }
    if (minBtn) { minBtn.classList.toggle('hide', !on); }
    if (sceneSel) { sceneSel.disabled = on; }
    if (voiceSel) { voiceSel.disabled = on; }
    if (timerEl) { timerEl.classList.toggle('hide', !on); }
    if (on) {
      doubaoStartTimer();
    } else {
      doubaoStopTimer();
      if (S.doubao.minimized) {
        /* 先保持最小化标记，等 onState('idle', 原因) 到了再弹回弹窗提示 */
        var pill = $('kbDoubaoPill');
        if (pill) { pill.classList.add('hide'); }
      }
    }
  }

  function doubaoFillOptions(sel, items, saved, fallback) {
    if (!sel) { return; }
    sel.textContent = '';
    items.forEach(function (item) {
      var o = document.createElement('option');
      o.value = item.key;
      o.textContent = item.name;
      sel.appendChild(o);
    });
    var pick = saved;
    if (!pick || !items.some(function (it) { return it.key === pick; })) { pick = fallback; }
    if (!pick || !items.some(function (it) { return it.key === pick; })) { pick = items[0].key; }
    sel.value = pick;
    if (sel.selectedIndex < 0) { sel.selectedIndex = 0; }
  }

  function loadDoubaoOptions() {
    if (S.doubao.loadedOptions || S.doubao.loadingOptions) { return; }
    S.doubao.loadingOptions = true;
    var sceneSel = $('kbDoubaoScene'), voiceSel = $('kbDoubaoVoice');
    var savedScene = '', savedVoice = '';
    try { savedScene = localStorage.getItem(DOUBAO_SCENE_KEY) || ''; } catch (e) { /* 忽略 */ }
    try { savedVoice = localStorage.getItem(DOUBAO_VOICE_KEY) || ''; } catch (e) { /* 忽略 */ }
    api('/voice-chat/api/scenes').then(function (d) {
      if (!d || !d.ok || !d.scenes || !d.scenes.length) { return; }
      S.doubao.scenes = d.scenes;
      var hasChill = d.scenes.some(function (s) { return s.key === DOUBAO_DEFAULT_SCENE; });
      var fallback = hasChill ? DOUBAO_DEFAULT_SCENE : (d.default || d.scenes[0].key);
      doubaoFillOptions(sceneSel, d.scenes, savedScene, fallback);
    }).catch(function () { /* 下拉加载失败不挡通话，仍用默认 chill */ });
    api('/voice-chat/api/voices').then(function (d) {
      if (!d || !d.ok || !d.voices || !d.voices.length) { return; }
      S.doubao.voices = d.voices;
      doubaoFillOptions(voiceSel, d.voices, savedVoice, d.default || d.voices[0].key);
    }).catch(function () { /* 忽略 */ }).then(function () {
      S.doubao.loadingOptions = false;
      if (S.doubao.scenes.length && S.doubao.voices.length) { S.doubao.loadedOptions = true; }
    });
  }

  function initDoubao() {
    if (S.doubao.ctl || !window.TBRealtime || !window.TBRealtime.create) { return; }
    S.doubao.ctl = window.TBRealtime.create({
      scene: function () {
        var sel = $('kbDoubaoScene');
        return sel && sel.value ? sel.value : DOUBAO_DEFAULT_SCENE;
      },
      voice: function () {
        var sel = $('kbDoubaoVoice');
        return sel ? sel.value : '';
      },
      sceneName: doubaoSceneName,
      mediaTitle: '豆包聊天',
      mediaArtist: '阅读助手',
      texts: {
        live: '在听你说…',
        speaking: '豆包正在说…',
        hungup: '已挂断',
        broken: '连接断了，点一下「开始聊天」重连',
        errorPrefix: '出错：',
        micTitle: '拿不到麦克风：'
      },
      onState: doubaoOnState,
      onActive: doubaoOnActive,
      onMe: function (text) { doubaoShowBubble('kbDoubaoMeBox', 'kbDoubaoMe', text); },
      onAi: function (text) { doubaoShowBubble('kbDoubaoAiBox', 'kbDoubaoAi', text); },
      onReset: doubaoResetBubbles
    });
  }

  function doubaoOpen() {
    initDoubao();
    loadDoubaoOptions();
    var mask = $('kbDoubaoMask'), pill = $('kbDoubaoPill');
    if (!mask) { return; }
    S.doubao.open = true;
    S.doubao.minimized = false;
    mask.classList.remove('hide');
    if (pill) { pill.classList.add('hide'); }
    document.body.classList.add('kb-doubao-open');
    if (!S.doubao.active) {
      var orbTxt = $('kbDoubaoOrbTxt');
      if (orbTxt) { orbTxt.textContent = '点我开始'; }
    }
  }

  function doubaoRestore() {
    var mask = $('kbDoubaoMask'), pill = $('kbDoubaoPill');
    S.doubao.open = true;
    S.doubao.minimized = false;
    if (mask) { mask.classList.remove('hide'); }
    if (pill) { pill.classList.add('hide'); }
    document.body.classList.add('kb-doubao-open');
  }

  function doubaoMinimize() {
    if (!S.doubao.ctl || !S.doubao.ctl.isActive()) { return; }
    var mask = $('kbDoubaoMask'), pill = $('kbDoubaoPill');
    S.doubao.open = false;
    S.doubao.minimized = true;
    if (mask) { mask.classList.add('hide'); }
    if (pill) { pill.classList.remove('hide'); }
    document.body.classList.remove('kb-doubao-open');
    doubaoTick();
  }

  function doubaoClose() {
    /* 先清掉最小化标记，避免挂断后的「已挂断」状态回调又把弹窗弹出来 */
    S.doubao.open = false;
    S.doubao.minimized = false;
    if (S.doubao.ctl && S.doubao.ctl.isActive()) {
      S.doubao.ctl.hangup(false);
    }
    var mask = $('kbDoubaoMask'), pill = $('kbDoubaoPill');
    if (mask) { mask.classList.add('hide'); }
    if (pill) { pill.classList.add('hide'); }
    document.body.classList.remove('kb-doubao-open');
  }

  function doubaoStart() {
    initDoubao();
    if (!S.doubao.ctl) {
      toast('实时语音组件还没加载好，请刷新页面重试', true);
      return;
    }
    if (S.doubao.ctl.isActive()) { return; }
    loadDoubaoOptions();
    var sceneSel = $('kbDoubaoScene'), voiceSel = $('kbDoubaoVoice');
    var sc = sceneSel && sceneSel.value ? sceneSel.value : DOUBAO_DEFAULT_SCENE;
    var vo = voiceSel ? voiceSel.value : '';
    S.doubao.ctl.start(sc, vo);
  }

  function bindDoubao() {
    initDoubao();
    var subOn = false;
    try { subOn = localStorage.getItem(DOUBAO_SUBS_KEY) === '1'; } catch (e) { /* 忽略 */ }
    doubaoSyncSubs(subOn);

    var openBtn = $('kbDoubaoBtn');
    if (openBtn) { openBtn.addEventListener('click', doubaoOpen); }
    var fullBtn = $('kbDoubaoFullBtn');
    if (fullBtn) { fullBtn.addEventListener('click', doubaoOpen); }
    var closeBtn = $('kbDoubaoClose');
    if (closeBtn) { closeBtn.addEventListener('click', doubaoClose); }
    var mask = $('kbDoubaoMask');
    if (mask) {
      mask.addEventListener('click', function (e) {
        if (e.target !== mask) { return; }
        /* 通话中点遮罩只收起，不直接挂断；空闲时点遮罩就是关闭 */
        if (S.doubao.ctl && S.doubao.ctl.isActive()) { doubaoMinimize(); }
        else { doubaoClose(); }
      });
    }
    var orb = $('kbDoubaoOrb');
    if (orb) { orb.addEventListener('click', doubaoStart); }
    var startBtn = $('kbDoubaoStartBtn');
    if (startBtn) { startBtn.addEventListener('click', doubaoStart); }
    var hangBtn = $('kbDoubaoHangBtn');
    if (hangBtn) {
      hangBtn.addEventListener('click', function () {
        if (S.doubao.ctl && S.doubao.ctl.isActive()) { S.doubao.ctl.hangup(false); }
      });
    }
    var minBtn = $('kbDoubaoMinBtn');
    if (minBtn) { minBtn.addEventListener('click', doubaoMinimize); }
    var pill = $('kbDoubaoPill');
    if (pill) { pill.addEventListener('click', doubaoRestore); }
    var subsBtn = $('kbDoubaoSubsBtn');
    if (subsBtn) {
      subsBtn.addEventListener('click', function () {
        var box = $('kbDoubaoSubs');
        var currentlyOn = box && !box.classList.contains('hide');
        doubaoSyncSubs(!currentlyOn);
      });
    }
    var sceneSel = $('kbDoubaoScene');
    if (sceneSel) {
      sceneSel.addEventListener('change', function () {
        try { localStorage.setItem(DOUBAO_SCENE_KEY, sceneSel.value); } catch (e) { /* 忽略 */ }
      });
    }
    var voiceSel = $('kbDoubaoVoice');
    if (voiceSel) {
      voiceSel.addEventListener('change', function () {
        try { localStorage.setItem(DOUBAO_VOICE_KEY, voiceSel.value); } catch (e) { /* 忽略 */ }
      });
    }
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

  function fullChatOff() {
    return document.body.classList.contains('kb-full-chat-off');
  }

  function resetSourceState() {
    S.source = null;
    S.sourceSeq += 1;
    S.sourceFocus = null;
    S.sourceRenderedDocId = '';
    resetAnnotationState();
  }

  function ensureSourceLoaded(force) {
    var d = S.doc;
    if (!d) { return; }
    if (!force && S.source && S.source.docId === d.id) {
      if (S.source.loading || S.source.data || S.source.error) { return; }
    }
    S.sourceSeq += 1;
    var seq = S.sourceSeq;
    var docId = d.id;
    S.source = { docId: docId, loading: true, error: '', data: null };
    if (S.rightMode === 'source') { renderSourcePane(); }
    api('/kb/api/docs/' + encodeURIComponent(docId) + '/source').then(function (data) {
      if (seq !== S.sourceSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      if (!S.source || S.source.docId !== docId) { return; }
      S.source.loading = false;
      S.source.error = '';
      S.source.data = (data && data.source) || null;
      if (S.rightMode === 'source') { renderSourcePane(); }
    }).catch(function (err) {
      if (seq !== S.sourceSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      if (!S.source || S.source.docId !== docId) { return; }
      S.source.loading = false;
      S.source.error = errMsg(err);
      if (S.rightMode === 'source') { renderSourcePane(); }
    });
  }

  function refreshSourcePane() {
    if (S.rightMode !== 'source') { return; }
    if (!S.doc) { renderSourcePane(); return; }
    var src = S.source;
    if (!src || src.docId !== S.doc.id) {
      ensureSourceLoaded();
      return;
    }
    renderSourcePane();
  }

  /* ---------------- 原文预览：把纯文本 / Markdown 整理成章节化排版 ---------------- */
  var SOURCE_INLINE_RE = /`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|!?\[[^\]\n]*\]\(https?:\/\/[^)\s]+\)|\*[^*\s\n][^*\n]*\*/g;

  function sourceLineList(text) {
    var lines = [];
    var pos = 0;
    var total = text.length;
    while (pos <= total) {
      var idx = text.indexOf('\n', pos);
      if (idx < 0) {
        lines.push({ start: pos, raw: text.slice(pos) });
        break;
      }
      lines.push({ start: pos, raw: text.slice(pos, idx) });
      pos = idx + 1;
    }
    return lines;
  }

  function sourceTrimRun(run) {
    var raw = run.raw || '';
    var s = 0;
    var e = raw.length;
    while (s < e && /\s/.test(raw.charAt(s))) { s++; }
    while (e > s && /\s/.test(raw.charAt(e - 1))) { e--; }
    return { start: run.start + s, text: raw.slice(s, e) };
  }

  function sourceIsCjk(ch) {
    return /[⺀-鿿豈-﫿　-〿＀-￯]/.test(ch);
  }

  function sourceJoinSpace(prev, next) {
    if (!prev || !next) { return false; }
    var a = prev.charAt(prev.length - 1);
    var b = next.charAt(0);
    if (/\s/.test(a) || /\s/.test(b)) { return false; }
    if (sourceIsCjk(a) || sourceIsCjk(b)) { return false; }
    return true;
  }

  function sourceInlineAppend(parent, content, rawStart, range, markState) {
    if (!content) { return; }
    if (!range) {
      parent.appendChild(document.createTextNode(content));
      return;
    }
    var end = rawStart + content.length;
    var a = Math.max(rawStart, range.start);
    var b = Math.min(end, range.end);
    if (b <= a) {
      parent.appendChild(document.createTextNode(content));
      return;
    }
    var s = a - rawStart;
    var e = b - rawStart;
    if (s > 0) { parent.appendChild(document.createTextNode(content.slice(0, s))); }
    var mark = document.createElement('mark');
    mark.className = 'source-mark';
    if (!markState.placed) {
      mark.id = 'kbSourceHit';
      markState.placed = true;
    }
    mark.textContent = content.slice(s, e);
    parent.appendChild(mark);
    if (e < content.length) {
      parent.appendChild(document.createTextNode(content.slice(e)));
    }
  }

  function sourceInline(parent, text, rawStart, range, markState) {
    if (!text) { return; }
    SOURCE_INLINE_RE.lastIndex = 0;
    var last = 0;
    var m;
    while ((m = SOURCE_INLINE_RE.exec(text)) !== null) {
      var token = m[0];
      if (!token) { SOURCE_INLINE_RE.lastIndex += 1; continue; }
      if (m.index > last) {
        sourceInlineAppend(parent, text.slice(last, m.index),
          rawStart + last, range, markState);
      }
      var node = null;
      var inner = null;
      var innerStart = rawStart + m.index;
      if (token.charAt(0) === '`') {
        node = document.createElement('code');
        inner = token.slice(1, -1);
        innerStart += 1;
      } else if (token.slice(0, 2) === '**' || token.slice(0, 2) === '__') {
        node = document.createElement('strong');
        inner = token.slice(2, -2);
        innerStart += 2;
      } else if (token.slice(0, 2) === '~~') {
        node = document.createElement('del');
        inner = token.slice(2, -2);
        innerStart += 2;
      } else if (token.slice(0, 2) === '![') {
        var im = /^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
        node = el('span', 'source-image-ref',
          (im && im[1]) ? ('[图片：' + im[1] + ']') : '[图片]');
      } else if (token.charAt(0) === '[') {
        var lm = /^\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
        if (lm) {
          node = document.createElement('a');
          node.href = lm[2];
          node.target = '_blank';
          node.rel = 'noopener noreferrer';
          inner = lm[1];
          innerStart += 1;
        }
      } else {
        node = document.createElement('em');
        inner = token.slice(1, -1);
        innerStart += 1;
      }
      if (node) {
        if (inner !== null && inner !== '') {
          sourceInlineAppend(node, inner, innerStart, range, markState);
        }
        parent.appendChild(node);
      } else {
        sourceInlineAppend(parent, token, rawStart + m.index, range, markState);
      }
      last = m.index + token.length;
    }
    if (last < text.length) {
      sourceInlineAppend(parent, text.slice(last), rawStart + last, range, markState);
    }
  }

  function sourceAppendRuns(parent, runs, range, markState) {
    for (var i = 0; i < runs.length; i++) {
      if (i > 0 && sourceJoinSpace(runs[i - 1].text, runs[i].text)) {
        parent.appendChild(document.createTextNode(' '));
      }
      sourceInline(parent, runs[i].text, runs[i].start, range, markState);
    }
  }

  function sourceHeadingOf(line) {
    var raw = line.raw;
    var mm = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (mm) {
      var mdText = mm[2].trim();
      if (!mdText) { return null; }
      var mdIdx = raw.indexOf(mdText);
      return {
        level: mm[1].length,
        text: mdText,
        start: line.start + (mdIdx >= 0 ? mdIdx : 0)
      };
    }
    var t = raw.trim();
    if (!t || t.length > 56) { return null; }
    var idx = raw.indexOf(t);
    var start = line.start + (idx >= 0 ? idx : 0);
    /* 英文 Chapter / Part 标题（可在内部带逗号）单独识别 */
    if (/^(chapter|part|book|section)\s+(?:[0-9]+|[ivxlcdm]+)\b/i.test(t) &&
        /^[A-Za-z0-9][A-Za-z0-9\s:.,'’()\-—–&]+$/.test(t)) {
      return { level: 2, text: t, start: start };
    }
    if (/[。！？；，、：!?;,:.]$/.test(t)) { return null; }
    /* 一行里带句读的多半是正文（PDF 按行折断的句子），不能当成章节标题 */
    if (/[。！？；，!?;,]/.test(t)) { return null; }
    var cm = /^第\s*[０-９0-9一二三四五六七八九十百千万零〇两]+\s*[章节篇部分回讲卷集]\s*(.*)$/.exec(t);
    if (cm) {
      var rest = cm[1] || '';
      /* 「第13章中我们将证明…」这类是正文引用，不是章节标题 */
      if (!rest || !/^[中里的了是将可要会能也就都则而并与和及或向对在把被所还又才它他她我你您这那其之]/.test(rest)) {
        return { level: 2, text: t, start: start };
      }
      return null;
    }
    if (/^[一二三四五六七八九十百]+[、.．]\s*.+$/.test(t)) {
      return { level: 3, text: t, start: start };
    }
    if (/^[（(][一二三四五六七八九十0-9０-９]+[）)]\s*.+$/.test(t) && t.length <= 34) {
      return { level: 4, text: t, start: start };
    }
    if (/^(序言|前言|序章|引言|导言|导论|绪论|结语|结论|尾声|后记|致谢|目录|参考文献|术语表|索引|附录(?:[一二三四五六七八九十0-9A-Za-z]+)?)$/.test(t)) {
      return { level: 2, text: t, start: start };
    }
    var nm = /^(\d+(?:\.\d+)+)(?:[.、．]|\s)\s*\S.*$/.exec(t);
    if (nm) {
      var dots = (nm[1].match(/\./g) || []).length;
      return { level: Math.min(5, Math.max(3, dots + 2)), text: t, start: start };
    }
    return null;
  }

  function sourceListOf(line) {
    var raw = line.raw;
    var um = /^(\s*)([-*+])\s+(.*)$/.exec(raw);
    if (um) {
      var prefix = raw.length - um[3].length;
      var urun = sourceTrimRun({ start: line.start + prefix, raw: um[3] });
      return {
        ordered: false, depth: Math.floor(um[1].length / 2),
        number: 0, start: urun.start, text: urun.text
      };
    }
    var om = /^(\s*)(\d+)[.、)]\s+(.*)$/.exec(raw);
    if (om) {
      var prefix2 = raw.length - om[3].length;
      var orun = sourceTrimRun({ start: line.start + prefix2, raw: om[3] });
      return {
        ordered: true, depth: Math.floor(om[1].length / 2),
        number: parseInt(om[2], 10) || 1, start: orun.start, text: orun.text
      };
    }
    return null;
  }

  function sourceIsHr(text) {
    return /^([-*_])(?:\s*\1){2,}$/.test(text);
  }

  function sourceIsTableLine(raw) {
    var t = raw.trim();
    if (!t || t.indexOf('|') < 0) { return false; }
    if (/^(#{1,6}\s|>\s?|[-*+]\s|\d+[.、)]\s)/.test(t)) { return false; }
    return true;
  }

  function sourceTableRow(line) {
    var raw = line.raw;
    var s = 0;
    var e = raw.length;
    while (s < e && /\s/.test(raw.charAt(s))) { s++; }
    while (e > s && /\s/.test(raw.charAt(e - 1))) { e--; }
    if (s < e && raw.charAt(s) === '|') { s++; }
    if (e > s && raw.charAt(e - 1) === '|') { e--; }
    var cells = [];
    var cellStart = s;
    for (var i = s; i <= e; i++) {
      if (i === e || raw.charAt(i) === '|') {
        var cs = cellStart;
        var ce = i;
        while (cs < ce && /\s/.test(raw.charAt(cs))) { cs++; }
        while (ce > cs && /\s/.test(raw.charAt(ce - 1))) { ce--; }
        cells.push({ start: line.start + cs, text: raw.slice(cs, ce) });
        cellStart = i + 1;
      }
    }
    return cells;
  }

  function sourceIsTableSep(cells) {
    if (!cells.length) { return false; }
    for (var i = 0; i < cells.length; i++) {
      if (!/^:?-{3,}:?$/.test(cells[i].text)) { return false; }
    }
    return true;
  }

  function sourceIsBlockStart(line) {
    var raw = line.raw;
    if (!raw.trim()) { return true; }
    if (/^\s*(`{3,}|~{3,})/.test(raw)) { return true; }
    if (sourceIsHr(raw.trim())) { return true; }
    if (sourceHeadingOf(line)) { return true; }
    if (/^\s*>/.test(raw)) { return true; }
    if (sourceListOf(line)) { return true; }
    if (sourceIsTableLine(raw)) { return true; }
    return false;
  }

  function sourceRenderContent(container, text, range) {
    var lines = sourceLineList(text);
    var markState = { placed: false };
    function appendBlock(node, start) {
      if (start !== undefined && start !== null) {
        node.setAttribute('data-src-start', String(start));
      }
      container.appendChild(node);
    }
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      var trimmed = line.raw.trim();
      if (!trimmed) { i++; continue; }

      var fm = /^\s*(`{3,}|~{3,})/.exec(line.raw);
      if (fm) {
        var fenceChar = fm[1].charAt(0);
        var fenceLen = fm[1].length;
        i++;
        var codeLines = [];
        while (i < lines.length) {
          var cm = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[i].raw);
          if (cm && cm[1].charAt(0) === fenceChar && cm[1].length >= fenceLen) {
            i++;
            break;
          }
          codeLines.push(lines[i]);
          i++;
        }
        var pre = el('pre', 'source-code');
        var code = document.createElement('code');
        for (var ci = 0; ci < codeLines.length; ci++) {
          if (ci > 0) { code.appendChild(document.createTextNode('\n')); }
          sourceInlineAppend(code, codeLines[ci].raw, codeLines[ci].start,
            range, markState);
        }
        pre.appendChild(code);
        appendBlock(pre, line.start);
        continue;
      }

      if (sourceIsHr(trimmed)) {
        appendBlock(el('hr', 'source-hr'), line.start);
        i++;
        continue;
      }

      var heading = sourceHeadingOf(line);
      if (heading) {
        var htag = 'h' + Math.min(6, Math.max(1, heading.level));
        var hEl = el(htag, 'source-heading');
        sourceInline(hEl, heading.text, heading.start, range, markState);
        appendBlock(hEl, line.start);
        i++;
        continue;
      }

      if (/^\s*>/.test(line.raw)) {
        var quoteStart = line.start;
        var quoteRuns = [];
        while (i < lines.length) {
          var qm = /^(\s*>)\s?(.*)$/.exec(lines[i].raw);
          if (!qm) { break; }
          var qprefix = lines[i].raw.length - qm[2].length;
          var qrun = sourceTrimRun({
            start: lines[i].start + qprefix, raw: qm[2]
          });
          if (qrun.text) { quoteRuns.push(qrun); }
          i++;
        }
        if (quoteRuns.length) {
          var bq = el('blockquote', 'source-quote');
          var qp = el('p', 'source-p');
          sourceAppendRuns(qp, quoteRuns, range, markState);
          bq.appendChild(qp);
          appendBlock(bq, quoteStart);
        }
        continue;
      }

      var listItem = sourceListOf(line);
      if (listItem) {
        var listStart = line.start;
        var ordered = listItem.ordered;
        var listEl = document.createElement(ordered ? 'ol' : 'ul');
        listEl.className = 'source-list';
        if (ordered && listItem.number > 1) {
          listEl.setAttribute('start', String(listItem.number));
        }
        while (i < lines.length) {
          if (!lines[i].raw.trim()) { break; }
          var item = sourceListOf(lines[i]);
          if (!item || item.ordered !== ordered) { break; }
          var li = el('li', 'source-li');
          if (item.depth > 0) {
            li.style.marginLeft = (Math.min(item.depth, 4) * 12) + 'px';
          }
          if (item.text) {
            sourceInline(li, item.text, item.start, range, markState);
          }
          listEl.appendChild(li);
          i++;
        }
        appendBlock(listEl, listStart);
        continue;
      }

      if (sourceIsTableLine(line.raw)) {
        var tableStart = line.start;
        var tableRows = [];
        while (i < lines.length && lines[i].raw.trim() &&
               sourceIsTableLine(lines[i].raw)) {
          var cells = sourceTableRow(lines[i]);
          if (!sourceIsTableSep(cells)) { tableRows.push(cells); }
          i++;
        }
        if (tableRows.length) {
          var twrap = el('div', 'source-table-wrap');
          var table = el('table', 'source-table');
          for (var ri = 0; ri < tableRows.length; ri++) {
            var tr = document.createElement('tr');
            var useHead = ri === 0 && tableRows.length > 1;
            for (var ti = 0; ti < tableRows[ri].length; ti++) {
              var cell = document.createElement(useHead ? 'th' : 'td');
              var cellText = tableRows[ri][ti].text;
              if (cellText) {
                sourceInline(cell, cellText, tableRows[ri][ti].start,
                  range, markState);
              }
              tr.appendChild(cell);
            }
            table.appendChild(tr);
          }
          twrap.appendChild(table);
          appendBlock(twrap, tableStart);
        }
        continue;
      }

      var runs = [];
      while (i < lines.length) {
        var cur = lines[i];
        if (!cur.raw.trim()) { break; }
        if (runs.length && sourceIsBlockStart(cur)) { break; }
        var run = sourceTrimRun(cur);
        if (run.text) { runs.push(run); }
        i++;
      }
      if (runs.length) {
        var p = el('p', 'source-p');
        sourceAppendRuns(p, runs, range, markState);
        appendBlock(p, runs[0].start);
      } else {
        i++;
      }
    }
  }

  /* 在原文预览里找节点来源段落的位置：优先原文整段匹配，其次缩短前缀 / 宽容空白，最后退回节点文字。 */
  function findSourceRange(text, items, nodeText) {
    if (!text) { return null; }
    function escapeRe(s) {
      return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    function literal(cand) {
      if (!cand) { return null; }
      var idx = text.indexOf(cand);
      if (idx < 0) { return null; }
      return { start: idx, end: idx + cand.length };
    }
    function flexible(cand) {
      if (!cand) { return null; }
      try {
        var parts = cand.split(/\s+/).map(escapeRe);
        if (!parts.length) { return null; }
        var m = new RegExp(parts.join('\\s+')).exec(text);
        if (!m) { return null; }
        return { start: m.index, end: m.index + m[0].length };
      } catch (e) {
        return null;
      }
    }
    var list = items || [];
    for (var i = 0; i < list.length; i++) {
      var body = String((list[i] && list[i].text) || '').trim();
      if (!body) { continue; }
      var prefix = body.length > 160 ? body.slice(0, 160).trim() : body;
      var hit = literal(body) || literal(prefix) || flexible(prefix);
      if (hit) { return hit; }
    }
    var fallback = String(nodeText || '').trim();
    if (fallback.length >= 2) { return literal(fallback); }
    return null;
  }

  function scrollSourceHit(body) {
    var hit = $('kbSourceHit');
    if (!hit || !body) { return; }
    var bodyRect = body.getBoundingClientRect();
    var hitRect = hit.getBoundingClientRect();
    var offset = body.scrollTop + (hitRect.top - bodyRect.top);
    var target = offset - Math.max(16, Math.floor(body.clientHeight * 0.22));
    body.scrollTop = Math.max(0, target);
  }

  /* 原文预览打开时，把右侧原文定位到当前聚焦节点的来源段落。 */
  function syncSourceFocus() {
    if (!S.doc || S.rightMode !== 'source') { return; }
    var id = S.focus && S.focus.id;
    if (!id || !S.tree || !S.tree.byId[id]) {
      S.sourceFocus = null;
      renderSourcePane();
      return;
    }
    S.sourceFocus = { docId: S.doc.id, nodeId: id };
    if (!S.sourceCache[id]) { fetchNodeSource(id); }
    renderSourcePane();
  }

  function renderSourcePane(opts) {
    renderSourcePaneBase(opts);
    if (S.sourceFull && S.sourceFull.open) {
      renderSourceFull({ keepScroll: true });
    }
  }

  function renderSourcePaneBase(opts) {
    var meta = $('kbSourceMeta');
    var body = $('kbSourceBody');
    if (!meta || !body) { return; }
    var keepScroll = !!(opts && opts.keepScroll);
    var prevTop = body.scrollTop;
    var prevDoc = S.sourceRenderedDocId || '';
    if (!S.doc || (prevDoc && prevDoc !== S.doc.id)) {
      clearSourceSelection();
    }
    meta.textContent = '';
    body.textContent = '';
    if (!S.doc) {
      S.sourceRenderedDocId = '';
      meta.textContent = '还没有选中文档';
      body.appendChild(el('div', 'source-state', '先在左侧选择或上传一份文档。'));
      return;
    }
    var src = S.source && S.source.docId === S.doc.id ? S.source : null;
    var data = src && src.data;
    var title = (data && data.title) || S.doc.title || '未命名文档';
    var filename = (data && data.filename) || S.doc.filename || '';
    var chars = data ? (Number(data.charCount) || 0) : (Number(S.doc.charCount) || 0);
    var truncated = data ? !!data.truncated : !!S.doc.truncated;
    meta.appendChild(document.createTextNode(title));
    if (filename && filename !== title) {
      meta.appendChild(document.createTextNode(' · ' + filename));
    }
    meta.appendChild(document.createTextNode(' · ' + chars + ' 字'));
    if (truncated) {
      meta.appendChild(el('span', 'source-trunc',
        ' · 原文档较长，仅保留前 ' + chars + ' 字'));
    }
    if (!src || src.loading) {
      S.sourceRenderedDocId = '';
      body.scrollTop = 0;
      var loading = el('div', 'source-state');
      loading.appendChild(el('span', 'np-spinner'));
      loading.appendChild(document.createTextNode('正在读取原文…'));
      body.appendChild(loading);
      return;
    }
    if (src.error) {
      S.sourceRenderedDocId = '';
      body.scrollTop = 0;
      var errBox = el('div', 'source-state source-error');
      errBox.appendChild(document.createTextNode('读取原文失败：' + src.error));
      var retry = el('button', 'np-btn', '重试');
      retry.type = 'button';
      retry.addEventListener('click', function () { ensureSourceLoaded(true); });
      errBox.appendChild(retry);
      body.appendChild(errBox);
      return;
    }
    var text = data && typeof data.text === 'string' ? data.text : '';
    if (!text.trim()) {
      S.sourceRenderedDocId = '';
      body.scrollTop = 0;
      body.appendChild(el('div', 'source-state', '（文档原文为空）'));
      return;
    }
    var range = null;
    if (S.sourceFocus && S.sourceFocus.docId === S.doc.id) {
      var focusId = S.sourceFocus.nodeId;
      var cached = S.sourceCache[focusId];
      if (cached && !cached.loading && !cached.error) {
        var node = S.tree && S.tree.byId ? S.tree.byId[focusId] : null;
        range = findSourceRange(text, cached.items, node ? node.text : '');
      }
    }
    var textEl = el('div', 'source-rendered');
    sourceRenderContent(textEl, text, range);
    applyAnnotations(textEl);
    body.appendChild(textEl);
    if (!keepScroll && range && $('kbSourceHit')) {
      scrollSourceHit(body);
    } else if (prevDoc === S.doc.id) {
      body.scrollTop = prevTop;
    } else {
      body.scrollTop = 0;
    }
    S.sourceRenderedDocId = S.doc.id;
    syncSourceMarkBar();
  }

  /* ---------------- 原文全屏阅读：左正文 + 右大纲 ---------------- */
  function sourceFullTocClick(item) {
    var main = $('kbSourceFullMain');
    if (!main || !item || !item.el) { return; }
    var top = main.scrollTop + (item.el.getBoundingClientRect().top - main.getBoundingClientRect().top) - 18;
    top = Math.max(0, top);
    S.sourceFull.spyLock = Date.now() + 700;
    S.sourceFull.activeId = item.id;
    syncSourceFullTocActive();
    if (main.scrollTo) {
      try {
        main.scrollTo({ top: top, behavior: 'smooth' });
        return;
      } catch (e) { /* 回退到直接赋值 */ }
    }
    main.scrollTop = top;
  }

  function syncSourceFullTocActive() {
    var nav = $('kbSourceFullToc');
    if (!nav) { return; }
    var activeId = S.sourceFull.activeId || '';
    var box = nav.parentNode;
    var items = nav.querySelectorAll('[data-toc-id]');
    for (var i = 0; i < items.length; i++) {
      var on = items[i].getAttribute('data-toc-id') === activeId;
      items[i].classList.toggle('on', on);
      if (on) {
        items[i].setAttribute('aria-current', 'location');
        if (box && box.scrollHeight > box.clientHeight) {
          var ir = items[i].getBoundingClientRect();
          var br = box.getBoundingClientRect();
          if (ir.top < br.top + 8) {
            box.scrollTop += ir.top - br.top - 8;
          } else if (ir.bottom > br.bottom - 8) {
            box.scrollTop += ir.bottom - br.bottom + 8;
          }
        }
      } else {
        items[i].removeAttribute('aria-current');
      }
    }
  }

  function syncSourceFullActive() {
    if (!S.sourceFull || !S.sourceFull.open) { return; }
    var toc = S.sourceFull.toc || [];
    if (!toc.length) { return; }
    if (S.sourceFull.spyLock && Date.now() < S.sourceFull.spyLock) { return; }
    var main = $('kbSourceFullMain');
    if (!main) { return; }
    var mainRect = main.getBoundingClientRect();
    var threshold = mainRect.top + 96;
    var current = toc[0];
    for (var i = 0; i < toc.length; i++) {
      var el = toc[i].el;
      if (!el || !el.getClientRects || !el.getClientRects().length) { continue; }
      var r = el.getBoundingClientRect();
      if (r.top <= threshold) { current = toc[i]; } else { break; }
    }
    if (main.scrollHeight - main.scrollTop - main.clientHeight <= 4) {
      current = toc[toc.length - 1];
    }
    if (current.id !== S.sourceFull.activeId) {
      S.sourceFull.activeId = current.id;
      syncSourceFullTocActive();
    }
  }

  /* 把按层级排列的大纲项组装成父子树，同一章节的根节点与子节点显示在一起。 */
  function buildSourceTocTree(list) {
    var roots = [];
    var stack = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var node = { item: item, children: [], collapsed: false };
      while (stack.length && stack[stack.length - 1].level >= item.level) {
        stack.pop();
      }
      if (stack.length) {
        stack[stack.length - 1].node.children.push(node);
      } else {
        roots.push(node);
      }
      stack.push({ level: item.level, node: node });
    }
    return roots;
  }

  function sourceFullTocNode(parent, node, depth) {
    var d = Math.max(0, Math.min(4, depth));
    var item = node.item;
    var hasKids = !!(node.children && node.children.length);
    var wrap = el('div', 'sourcefull-toc-node');
    var row = el('div', 'sourcefull-toc-row');
    row.style.paddingLeft = (d * 12) + 'px';
    var tog = null;
    if (hasKids) {
      tog = el('button', 'sourcefull-toc-toggle', '▾');
      tog.type = 'button';
      tog.title = '收起子章节';
      tog.setAttribute('aria-label', '收起子章节');
      tog.setAttribute('aria-expanded', 'true');
      row.appendChild(tog);
    } else {
      var pad = el('span', 'sourcefull-toc-dot');
      pad.setAttribute('aria-hidden', 'true');
      row.appendChild(pad);
    }
    var cls = 'sourcefull-toc-item';
    if (d === 0) { cls += ' lvl-top'; }
    else if (d === 1) { cls += ' lvl-sub'; }
    var btn = el('button', cls, item.text);
    btn.type = 'button';
    btn.title = item.text;
    btn.setAttribute('data-toc-id', item.id);
    btn.addEventListener('click', function () { sourceFullTocClick(item); });
    row.appendChild(btn);
    wrap.appendChild(row);
    if (hasKids) {
      var kids = el('div', 'sourcefull-toc-kids');
      for (var k = 0; k < node.children.length; k++) {
        sourceFullTocNode(kids, node.children[k], d + 1);
      }
      wrap.appendChild(kids);
      tog.addEventListener('click', function () {
        node.collapsed = !node.collapsed;
        if (node.collapsed) { kids.classList.add('hide'); }
        else { kids.classList.remove('hide'); }
        tog.textContent = node.collapsed ? '▸' : '▾';
        tog.title = node.collapsed ? '展开子章节' : '收起子章节';
        tog.setAttribute('aria-label', tog.title);
        tog.setAttribute('aria-expanded', node.collapsed ? 'false' : 'true');
      });
    }
    parent.appendChild(wrap);
  }

  function sourceBlockChars(node) {
    return String((node && node.textContent) || '').replace(/\s+/g, '').length;
  }

  function sourceTocSnippet(node) {
    var text = String((node && node.textContent) || '').replace(/\s+/g, ' ').trim();
    if (!text) { return ''; }
    return text.length > 26 ? text.slice(0, 26) + '…' : text;
  }

  /* 纯文本 / PDF 识别不到章节标题时，按内容长度把正文自动分成若干段，保证大纲完整可用。 */
  function buildAutoSourceToc(container) {
    var blocks = container.children || [];
    var lens = [];
    var total = 0;
    for (var i = 0; i < blocks.length; i++) {
      var n = sourceBlockChars(blocks[i]);
      lens.push(n);
      total += n;
    }
    if (!total) { return []; }
    var target = Math.max(2500, Math.min(12000, Math.ceil(total / 12)));
    var list = [];
    var acc = 0;
    for (var b = 0; b < blocks.length; b++) {
      var len = lens[b];
      if (!len) { continue; }
      var node = blocks[b];
      if (!list.length || acc >= target) {
        var label = sourceTocSnippet(node);
        if (!label) { continue; }
        var id = 'kbSourceAutoH' + list.length;
        node.id = id;
        node.setAttribute('data-source-toc', '1');
        list.push({ id: id, el: node, level: 2, text: label });
        acc = 0;
      }
      acc += len;
    }
    return list;
  }

  function findSourceBlockByOffset(container, offset) {
    var blocks = container.children || [];
    var found = null;
    for (var i = 0; i < blocks.length; i++) {
      var raw = blocks[i].getAttribute('data-src-start');
      var start = raw === null ? -1 : parseInt(raw, 10);
      if (isNaN(start)) { start = -1; }
      if (start >= 0 && start <= offset) {
        found = blocks[i];
      } else if (found && start > offset) {
        break;
      }
    }
    return found || (blocks.length ? blocks[0] : null);
  }

  /* 用导入时保存的 PDF 书签目录（title / level / offset）生成大纲，按正文位置排序。 */
  function buildStoredSourceToc(container, stored) {
    var list = [];
    if (!stored || !stored.length) { return list; }
    var rows = [];
    for (var i = 0; i < stored.length && rows.length < 400; i++) {
      var raw = stored[i];
      if (!raw) { continue; }
      var title = String(raw.title || '').replace(/\s+/g, ' ').trim();
      if (!title) { continue; }
      var level = parseInt(raw.level, 10);
      if (isNaN(level) || level < 1) { level = 1; }
      if (level > 6) { level = 6; }
      var offset = parseInt(raw.offset, 10);
      if (isNaN(offset) || offset < 0) { offset = 0; }
      rows.push({ level: level, text: title, offset: offset, idx: i });
    }
    rows.sort(function (a, b) {
      if (a.offset !== b.offset) { return a.offset - b.offset; }
      return a.idx - b.idx;
    });
    for (var r = 0; r < rows.length && list.length < 400; r++) {
      var row = rows[r];
      var block = findSourceBlockByOffset(container, row.offset);
      if (!block) { continue; }
      var id = 'kbSourceBookH' + list.length;
      if (!block.id) { block.id = id; }
      block.setAttribute('data-source-toc', '1');
      list.push({ id: id, el: block, level: row.level, text: row.text });
    }
    return list;
  }

  function buildSourceFullToc(container, nav, storedToc) {
    var headings = container.querySelectorAll('.source-heading');
    var list = [];
    var minLevel = 7;
    for (var i = 0; i < headings.length; i++) {
      var h = headings[i];
      var m = /^H([1-6])$/.exec(h.tagName || '');
      var level = m ? parseInt(m[1], 10) : 2;
      var text = String(h.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) { continue; }
      var id = 'kbSourceFullH' + list.length;
      h.id = id;
      h.setAttribute('data-source-toc', '1');
      list.push({ id: id, el: h, level: level, text: text });
      if (level < minLevel) { minLevel = level; }
    }
    var totalChars = sourceBlockChars(container);
    var book = false;
    var auto = false;
    if (storedToc && storedToc.length) {
      var bookList = buildStoredSourceToc(container, storedToc);
      if (bookList.length >= 2 || (bookList.length === 1 && totalChars <= 4000)) {
        list = bookList;
        book = true;
        minLevel = 7;
        for (var bi = 0; bi < list.length; bi++) {
          if (list[bi].level < minLevel) { minLevel = list[bi].level; }
        }
      }
    }
    if (!book && list.length < 3 && totalChars > 4000) {
      var autoList = buildAutoSourceToc(container);
      if (autoList.length) {
        list = autoList;
        minLevel = 2;
        auto = true;
      }
    }
    S.sourceFull.toc = list;
    nav.textContent = '';
    if (!list.length) {
      nav.appendChild(el('div', 'sourcefull-toc-empty',
        '这篇文档没有识别到章节标题，正文已按段落整理显示。'));
      return;
    }
    if (book) {
      nav.appendChild(el('div', 'sourcefull-toc-note', '来自 PDF 书签目录'));
    } else if (auto) {
      nav.appendChild(el('div', 'sourcefull-toc-note',
        '未识别到章节标题，已按内容自动分段导航'));
    }
    var roots = buildSourceTocTree(list);
    for (var j = 0; j < roots.length; j++) {
      sourceFullTocNode(nav, roots[j], 0);
    }
  }

  function renderSourceFull(opts) {
    if (!S.sourceFull || !S.sourceFull.open) { return; }
    var titleEl = $('kbSourceFullTitle');
    var metaEl = $('kbSourceFullMeta');
    var body = $('kbSourceFullBody');
    var tocNav = $('kbSourceFullToc');
    var main = $('kbSourceFullMain');
    if (!titleEl || !metaEl || !body || !tocNav || !main) { return; }
    var doc = S.doc;
    var curDocId = doc ? doc.id : '';
    var sameDoc = !!curDocId && S.sourceFull.renderedDocId === curDocId;
    var keepScroll = !!(opts && opts.keepScroll) && sameDoc;
    var prevTop = main.scrollTop;
    var prevActive = S.sourceFull.activeId;

    var src = doc && S.source && S.source.docId === curDocId ? S.source : null;
    var data = src && src.data;
    var title = (data && data.title) || (doc && doc.title) || '';
    var filename = (data && data.filename) || (doc && doc.filename) || '';
    var chars = data ? (Number(data.charCount) || 0)
      : (doc ? (Number(doc.charCount) || 0) : 0);
    var truncated = data ? !!data.truncated : !!(doc && doc.truncated);

    titleEl.textContent = doc ? (title || '未命名文档') : '原文阅读';
    metaEl.textContent = '';
    if (doc) {
      if (filename && filename !== title) {
        metaEl.appendChild(document.createTextNode(filename + ' · '));
      }
      metaEl.appendChild(document.createTextNode(chars + ' 字'));
      if (truncated) {
        metaEl.appendChild(el('span', 'source-trunc',
          ' · 原文档较长，仅保留前 ' + chars + ' 字'));
      }
    }

    body.textContent = '';
    tocNav.textContent = '';
    S.sourceFull.toc = [];
    S.sourceFull.activeId = '';
    S.sourceFull.spyLock = 0;

    if (!doc) {
      main.scrollTop = 0;
      body.appendChild(el('div', 'source-state', '先在左侧选择或上传一份文档。'));
      S.sourceFull.renderedDocId = '';
      return;
    }
    if (!src || src.loading) {
      main.scrollTop = 0;
      var loading = el('div', 'source-state');
      loading.appendChild(el('span', 'np-spinner'));
      loading.appendChild(document.createTextNode('正在读取原文…'));
      body.appendChild(loading);
      S.sourceFull.renderedDocId = '';
      return;
    }
    if (src.error) {
      main.scrollTop = 0;
      var errBox = el('div', 'source-state source-error');
      errBox.appendChild(document.createTextNode('读取原文失败：' + src.error));
      var retry = el('button', 'np-btn', '重试');
      retry.type = 'button';
      retry.addEventListener('click', function () { ensureSourceLoaded(true); });
      errBox.appendChild(retry);
      body.appendChild(errBox);
      S.sourceFull.renderedDocId = '';
      return;
    }
    var text = data && typeof data.text === 'string' ? data.text : '';
    if (!text.trim()) {
      main.scrollTop = 0;
      body.appendChild(el('div', 'source-state', '（文档原文为空）'));
      S.sourceFull.renderedDocId = curDocId;
      return;
    }
    sourceRenderContent(body, text, null);
    applyAnnotations(body);
    buildSourceFullToc(body, tocNav, (data && data.toc) || []);
    S.sourceFull.renderedDocId = curDocId;
    if (keepScroll) {
      main.scrollTop = prevTop;
      S.sourceFull.activeId = prevActive;
    } else {
      main.scrollTop = 0;
      if (S.sourceFull.toc.length) { S.sourceFull.activeId = S.sourceFull.toc[0].id; }
    }
    syncSourceFullTocActive();
  }

  function openSourceFull() {
    if (!S.sourceFull || S.sourceFull.open) { return; }
    S.sourceFull.open = true;
    S.sourceFull.renderedDocId = '';
    S.sourceFull.activeId = '';
    S.sourceFull.toc = [];
    document.body.classList.add('kb-sourcefull-open');
    var mask = $('kbSourceFullMask');
    if (mask) { mask.classList.remove('hide'); }
    var btn = $('kbSourceFullBtn');
    if (btn) { btn.setAttribute('aria-expanded', 'true'); }
    renderSourceFull();
    if (S.doc) { ensureSourceLoaded(); }
    var closeBtn = $('kbSourceFullClose');
    if (closeBtn && closeBtn.focus) {
      try { closeBtn.focus(); } catch (e) { /* 忽略 */ }
    }
  }

  function closeSourceFull() {
    if (!S.sourceFull || !S.sourceFull.open) { return; }
    S.sourceFull.open = false;
    document.body.classList.remove('kb-sourcefull-open');
    var mask = $('kbSourceFullMask');
    if (mask) { mask.classList.add('hide'); }
    var btn = $('kbSourceFullBtn');
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      if (btn.focus) {
        try { btn.focus(); } catch (e) { /* 忽略 */ }
      }
    }
    if (S.sourceFull.scrollTimer) {
      window.clearTimeout(S.sourceFull.scrollTimer);
      S.sourceFull.scrollTimer = 0;
    }
    S.sourceFull.toc = [];
    S.sourceFull.activeId = '';
    S.sourceFull.spyLock = 0;
    S.sourceFull.renderedDocId = '';
    var body = $('kbSourceFullBody');
    if (body) { body.textContent = ''; }
    var tocNav = $('kbSourceFullToc');
    if (tocNav) { tocNav.textContent = ''; }
  }

  /* ---------------- 提问助手：文档速览 / 分层问题 / 回答复盘 ---------------- */
  var ASK_CAT_LABEL = { core: '核心理解', argument: '关键论证', apply: '应用与反思', custom: '我的问题' };
  var ASK_CAT_ORDER = ['core', 'argument', 'apply', 'custom'];
  var ASK_STATUS_LABEL = { 'new': '未答', answered: '已答', review: '需复习', mastered: '已掌握' };
  var ASK_FILTER_LABEL = { all: '全部', 'new': '未答', review: '需复习', mastered: '已掌握' };
  var ASK_ANSWER_MAX = 4000;
  var ASK_QUESTION_MAX = 300;

  function askHasDraft(itemId) {
    return Object.prototype.hasOwnProperty.call(S.askHelper.drafts, itemId);
  }

  function askFindItem(itemId) {
    var pack = S.askHelper && S.askHelper.pack;
    var items = (pack && pack.items) || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].id === itemId) { return items[i]; }
    }
    return null;
  }

  function askClearTimers() {
    var ah = S.askHelper;
    Object.keys(ah.draftTimers || {}).forEach(function (id) {
      if (ah.draftTimers[id]) { clearTimeout(ah.draftTimers[id]); }
    });
    ah.draftTimers = {};
  }

  function resetAskHelperState() {
    var ah = S.askHelper;
    if (!ah) { return; }
    askClearTimers();
    ah.seq += 1;
    ah.genSeq += 1;
    ah.docId = '';
    ah.loading = false;
    ah.loaded = false;
    ah.error = '';
    ah.generating = false;
    ah.genError = '';
    ah.pack = null;
    ah.filter = 'all';
    ah.drafts = {};
    ah.saveSeq = {};
    ah.saving = {};
    ah.pending = {};
    ah.statusBusy = {};
    ah.deleting = {};
    ah.addOpen = false;
    ah.addDraft = '';
    ah.addBusy = false;
    ah.lastRandomId = '';
  }

  function flushAskDrafts() {
    Object.keys(S.askHelper.drafts || {}).forEach(function (id) {
      saveAskAnswerNow(id);
    });
  }

  function pruneAskDrafts() {
    var ah = S.askHelper;
    Object.keys(ah.drafts || {}).forEach(function (id) {
      if (!askFindItem(id)) {
        if (ah.draftTimers[id]) {
          clearTimeout(ah.draftTimers[id]);
          delete ah.draftTimers[id];
        }
        delete ah.drafts[id];
        delete ah.pending[id];
      }
    });
  }

  function askMatchesFilter(item) {
    var f = S.askHelper.filter || 'all';
    if (f === 'all') { return true; }
    return item && item.status === f;
  }

  function askFilteredItems() {
    var items = (S.askHelper.pack && S.askHelper.pack.items) || [];
    return items.filter(askMatchesFilter);
  }

  function askCounts() {
    var items = (S.askHelper.pack && S.askHelper.pack.items) || [];
    var c = { all: items.length, 'new': 0, answered: 0, review: 0, mastered: 0, done: 0 };
    items.forEach(function (it) {
      var st = (it && it.status) || 'new';
      if (st !== 'new') { c.done += 1; }
      if (c[st] !== undefined) { c[st] += 1; }
    });
    return c;
  }

  function askProgressText() {
    var c = askCounts();
    return '已答 ' + c.done + '/' + c.all + ' · 需复习 ' + c.review + ' · 已掌握 ' + c.mastered;
  }

  function askCardEl(itemId) {
    var body = $('kbAskBody');
    if (!body) { return null; }
    var cards = body.querySelectorAll('.ask-card');
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-ask-id') === itemId) { return cards[i]; }
    }
    return null;
  }

  function setAskSaveState(itemId, text, cls) {
    var card = askCardEl(itemId);
    if (!card) { return; }
    var st = card.querySelector('.ask-save-state');
    if (!st) { return; }
    st.textContent = text || '';
    st.className = 'ask-save-state' + (cls ? ' ' + cls : '');
  }

  function syncAskCardStatus(item) {
    if (!item) { return; }
    var card = askCardEl(item.id);
    if (!card) { return; }
    var pill = card.querySelector('.ask-status-pill');
    if (pill) {
      pill.textContent = ASK_STATUS_LABEL[item.status] || '未答';
      pill.className = 'ask-status-pill ask-st-' + (item.status || 'new');
    }
    var rev = card.querySelector('.ask-mark-review');
    if (rev) {
      var onR = item.status === 'review';
      rev.classList.toggle('on', onR);
      rev.setAttribute('aria-pressed', onR ? 'true' : 'false');
      rev.title = onR ? '取消需复习' : '标记为需复习';
    }
    var mast = card.querySelector('.ask-mark-mastered');
    if (mast) {
      var onM = item.status === 'mastered';
      mast.classList.toggle('on', onM);
      mast.setAttribute('aria-pressed', onM ? 'true' : 'false');
      mast.title = onM ? '取消已掌握' : '标记为已掌握';
    }
  }

  function askSetMarkBusy(itemId, busy) {
    var ah = S.askHelper;
    var card = askCardEl(itemId);
    if (!card) { return; }
    var btns = card.querySelectorAll('.ask-mark-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].disabled = !!busy || !!ah.generating || !!ah.deleting[itemId];
    }
    var del = card.querySelector('.ask-del');
    if (del) { del.disabled = !!busy || !!ah.generating || !!ah.deleting[itemId]; }
  }

  function updateAskMetaUI() {
    var prog = $('kbAskProgressText');
    if (prog) { prog.textContent = askProgressText(); }
    var body = $('kbAskBody');
    if (!body) { return; }
    var counts = askCounts();
    var chips = body.querySelectorAll('.ask-chip');
    for (var i = 0; i < chips.length; i++) {
      var key = chips[i].getAttribute('data-ask-filter');
      if (!key) { continue; }
      chips[i].textContent = (ASK_FILTER_LABEL[key] || key) + ' ' + (counts[key] || 0);
      var on = (S.askHelper.filter || 'all') === key;
      chips[i].classList.toggle('on', on);
      chips[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function askStateBox(cls, text, withSpinner) {
    var box = el('div', cls || 'ask-state');
    if (withSpinner) { box.appendChild(el('span', 'np-spinner')); }
    box.appendChild(document.createTextNode(text));
    return box;
  }

  function askSourcesDetails(sources) {
    if (!Array.isArray(sources) || !sources.length) { return null; }
    var d = document.createElement('details');
    d.className = 'ask-details ask-src-details';
    var s = document.createElement('summary');
    s.textContent = '看原文出处（' + sources.length + '）';
    d.appendChild(s);
    var wrap = el('div', 'ask-src-list');
    sources.forEach(function (src) {
      if (!src || typeof src !== 'object') { return; }
      var card = el('div', 'ask-src');
      var seq = Number(src.seq);
      var head = isFinite(seq) ? ('第 ' + (seq + 1) + ' 段') : '原文';
      if (src.heading) { head += ' · ' + src.heading; }
      if (src.n) { head += ' · 摘录 ' + src.n; }
      card.appendChild(el('div', 'ask-src-head', head));
      card.appendChild(el('div', 'ask-src-text', String(src.text || '')));
      wrap.appendChild(card);
    });
    d.appendChild(wrap);
    return d;
  }

  function askDetailBlock(title, innerNode) {
    var d = document.createElement('details');
    d.className = 'ask-details';
    var s = document.createElement('summary');
    s.textContent = title;
    d.appendChild(s);
    d.appendChild(innerNode);
    return d;
  }

  function askDetailText(text, cls) {
    var box = el('div', 'ask-details-body');
    box.appendChild(el('div', cls || 'ask-detail-text', text));
    return box;
  }

  function scheduleAskSave(itemId) {
    var ah = S.askHelper;
    if (ah.draftTimers[itemId]) { clearTimeout(ah.draftTimers[itemId]); }
    ah.draftTimers[itemId] = setTimeout(function () {
      delete ah.draftTimers[itemId];
      saveAskAnswerNow(itemId);
    }, 1000);
  }

  function onAskAnswerInput(itemId, ta) {
    S.askHelper.drafts[itemId] = ta.value;
    setAskSaveState(itemId, '未保存…', 'dirty');
    scheduleAskSave(itemId);
  }

  function saveAskAnswerNow(itemId) {
    var ah = S.askHelper;
    if (ah.deleting[itemId]) { return; }
    if (ah.draftTimers[itemId]) {
      clearTimeout(ah.draftTimers[itemId]);
      delete ah.draftTimers[itemId];
    }
    if (!askHasDraft(itemId)) { return; }
    if (ah.saving[itemId]) {
      ah.pending[itemId] = true;
      return;
    }
    var draft = ah.drafts[itemId];
    var item = askFindItem(itemId);
    if (!item) {
      delete ah.drafts[itemId];
      return;
    }
    var answer = String(draft || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (answer === String(item.answer || '').trim()) {
      delete ah.drafts[itemId];
      delete ah.pending[itemId];
      setAskSaveState(itemId, '已保存', 'saved');
      return;
    }
    if (answer.length > ASK_ANSWER_MAX) {
      setAskSaveState(itemId, '回答太长了，请控制在 ' + ASK_ANSWER_MAX + ' 字以内', 'err');
      return;
    }
    var docIdNow = S.doc && S.doc.id;
    delete ah.drafts[itemId];
    ah.saveSeq[itemId] = (ah.saveSeq[itemId] || 0) + 1;
    var seq = ah.saveSeq[itemId];
    ah.saving[itemId] = true;
    setAskSaveState(itemId, '保存中…', '');
    api('/kb/api/ask-helper/items/' + encodeURIComponent(itemId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answer: answer })
    }).then(function (data) {
      var ah2 = S.askHelper;
      delete ah2.saving[itemId];
      if (!S.doc || S.doc.id !== docIdNow) { return; }
      if (seq !== ah2.saveSeq[itemId]) { return; }
      var saved = data && data.item;
      var cur = askFindItem(itemId);
      if (cur && saved) {
        cur.answer = saved.answer;
        cur.status = saved.status;
        cur.updatedAt = saved.updatedAt;
      } else if (cur) {
        cur.answer = answer;
      }
      updateAskMetaUI();
      if (!askHasDraft(itemId)) {
        setAskSaveState(itemId,
          '已保存' + (saved && saved.updatedAt ? ' ' + fmtTime(saved.updatedAt) : ''), 'saved');
        if (cur) { syncAskCardStatus(cur); }
      } else {
        setAskSaveState(itemId, '未保存…', 'dirty');
      }
      if (ah2.pending[itemId]) {
        delete ah2.pending[itemId];
        setTimeout(function () {
          if (S.askHelper === ah2) { saveAskAnswerNow(itemId); }
        }, 0);
      }
    }).catch(function (err) {
      var ah2 = S.askHelper;
      delete ah2.saving[itemId];
      if (!S.doc || S.doc.id !== docIdNow) { return; }
      if (seq !== ah2.saveSeq[itemId]) { return; }
      if (askFindItem(itemId) && !askHasDraft(itemId)) {
        ah2.drafts[itemId] = draft;
      }
      setAskSaveState(itemId, '保存失败：' + errMsg(err), 'err');
      if (ah2.pending[itemId]) {
        delete ah2.pending[itemId];
        scheduleAskSave(itemId);
      }
    });
  }

  function toggleAskStatus(itemId, target) {
    var ah = S.askHelper;
    var item = askFindItem(itemId);
    if (!item || ah.generating || ah.deleting[itemId] || ah.statusBusy[itemId]) { return; }
    var draft = askHasDraft(itemId) ? ah.drafts[itemId] : (item.answer || '');
    var normal = String(draft || '').trim() ? 'answered' : 'new';
    var next = item.status === target ? normal : target;
    if (next === item.status) { return; }
    ah.statusBusy[itemId] = true;
    askSetMarkBusy(itemId, true);
    var docId = S.doc && S.doc.id;
    api('/kb/api/ask-helper/items/' + encodeURIComponent(itemId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: next })
    }).then(function (data) {
      var ah2 = S.askHelper;
      delete ah2.statusBusy[itemId];
      if (!S.doc || S.doc.id !== docId) { return; }
      var cur = askFindItem(itemId);
      var saved = data && data.item;
      if (cur && saved) {
        cur.status = saved.status;
        cur.updatedAt = saved.updatedAt;
      } else if (cur) {
        cur.status = next;
      }
      updateAskMetaUI();
      if (cur && ah2.filter !== 'all' && !askMatchesFilter(cur)) {
        renderAskPane();
        return;
      }
      if (cur) {
        syncAskCardStatus(cur);
        askSetMarkBusy(itemId, false);
      }
    }).catch(function (err) {
      delete S.askHelper.statusBusy[itemId];
      askSetMarkBusy(itemId, false);
      toast('保存状态失败：' + errMsg(err), true);
    });
  }

  function deleteAskItem(itemId) {
    var item = askFindItem(itemId);
    var ah = S.askHelper;
    if (!item || ah.generating || ah.deleting[itemId]) { return; }
    if (!window.confirm('确定删除这个问题吗？它的回答也会一起删掉。')) { return; }
    ah.deleting[itemId] = true;
    if (ah.draftTimers[itemId]) {
      clearTimeout(ah.draftTimers[itemId]);
      delete ah.draftTimers[itemId];
    }
    ah.saveSeq[itemId] = (ah.saveSeq[itemId] || 0) + 1;
    delete ah.drafts[itemId];
    delete ah.pending[itemId];
    askSetMarkBusy(itemId, true);
    var docId = S.doc && S.doc.id;
    api('/kb/api/ask-helper/items/' + encodeURIComponent(itemId), { method: 'DELETE' }).then(function () {
      var ah2 = S.askHelper;
      delete ah2.deleting[itemId];
      if (!S.doc || S.doc.id !== docId) { return; }
      if (ah2.pack && ah2.pack.items) {
        ah2.pack.items = ah2.pack.items.filter(function (it) {
          return it && it.id !== itemId;
        });
      }
      delete ah2.drafts[itemId];
      delete ah2.saving[itemId];
      delete ah2.pending[itemId];
      if (S.rightMode === 'ask') { renderAskPane(); }
      toast('问题已删除');
    }).catch(function (err) {
      delete S.askHelper.deleting[itemId];
      askSetMarkBusy(itemId, false);
      toast('删除失败：' + errMsg(err), true);
    });
  }

  function setAskAddBusyUI() {
    var ah = S.askHelper;
    var btn = $('kbAskAddSubmit');
    if (btn) {
      btn.disabled = !!ah.addBusy || !!ah.generating;
      btn.textContent = ah.addBusy ? '添加中…' : '添加问题';
    }
    var ta = $('kbAskNewInput');
    if (ta) { ta.disabled = !!ah.addBusy || !!ah.generating; }
  }

  function submitAskNewQuestion() {
    var ah = S.askHelper;
    if (ah.addBusy || ah.generating || !S.doc || !ah.pack) { return; }
    var input = $('kbAskNewInput');
    var raw = input ? input.value : ah.addDraft;
    var question = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!question) {
      toast('先写下你的问题。', true);
      if (input) { input.focus(); }
      return;
    }
    if (question.length > ASK_QUESTION_MAX) {
      toast('问题太长了，请控制在 ' + ASK_QUESTION_MAX + ' 字以内。', true);
      return;
    }
    var docId = S.doc.id;
    ah.addDraft = raw || '';
    ah.addBusy = true;
    setAskAddBusyUI();
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/ask-helper/items', {
      question: question
    }).then(function (data) {
      if (!S.doc || S.doc.id !== docId) { return; }
      var ah2 = S.askHelper;
      ah2.addBusy = false;
      var item = data && data.item;
      if (item && ah2.pack) {
        ah2.pack.items = ah2.pack.items || [];
        ah2.pack.items.push(item);
      }
      ah2.addDraft = '';
      ah2.addOpen = false;
      if (S.rightMode === 'ask') { renderAskPane(); }
      toast('已添加你的问题');
    }).catch(function (err) {
      if (!S.doc || S.doc.id !== docId) { return; }
      S.askHelper.addBusy = false;
      setAskAddBusyUI();
      toast('添加失败：' + errMsg(err), true);
    });
  }

  function randomAskQuestion() {
    var visible = askFilteredItems();
    if (!visible.length) {
      toast('当前筛选下没有题目。', true);
      return;
    }
    var pick = visible[Math.floor(Math.random() * visible.length)];
    var ah = S.askHelper;
    if (visible.length > 1 && pick.id === ah.lastRandomId) {
      pick = visible[(visible.indexOf(pick) + 1) % visible.length];
    }
    ah.lastRandomId = pick.id;
    var card = askCardEl(pick.id);
    if (!card) { return; }
    try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { /* 忽略 */ }
    card.classList.add('ask-flash');
    setTimeout(function () { card.classList.remove('ask-flash'); }, 1500);
  }

  function renderAskCard(item, ah) {
    var cat = item.category || 'core';
    if (item.origin === 'user') { cat = 'custom'; }
    var card = el('div', 'ask-card' + (cat === 'custom' ? ' ask-card-user' : ''));
    card.setAttribute('data-ask-id', item.id);

    var top = el('div', 'ask-card-top');
    top.appendChild(el('span', 'ask-cat ask-cat-' + cat, ASK_CAT_LABEL[cat] || ASK_CAT_LABEL.core));
    top.appendChild(el('span', 'ask-status-pill ask-st-' + (item.status || 'new'),
      ASK_STATUS_LABEL[item.status] || '未答'));
    if (item.origin === 'user') {
      var del = el('button', 'ask-link ask-del', '移除');
      del.type = 'button';
      del.title = '删除我的问题';
      del.disabled = !!ah.generating || !!ah.deleting[item.id];
      del.addEventListener('click', function () { deleteAskItem(item.id); });
      top.appendChild(del);
    }
    card.appendChild(top);
    card.appendChild(el('div', 'ask-q', item.question || ''));

    if (item.why) {
      var why = el('div', 'ask-why');
      why.appendChild(el('span', 'ask-why-k', '为什么值得想'));
      why.appendChild(el('span', 'ask-why-t', item.why));
      card.appendChild(why);
    }
    if (item.hint) {
      card.appendChild(askDetailBlock('思考方向', askDetailText(item.hint, 'ask-detail-text')));
    }
    if (Array.isArray(item.refPoints) && item.refPoints.length) {
      var refs = el('div', 'ask-details-body');
      refs.appendChild(el('div', 'ask-refs'));
      var refsWrap = refs.firstChild;
      item.refPoints.forEach(function (point, idx) {
        var row = el('div', 'ask-ref');
        row.appendChild(el('span', 'ask-ref-no', (idx + 1) + '.'));
        row.appendChild(el('span', 'ask-ref-text', String(point)));
        refsWrap.appendChild(row);
      });
      card.appendChild(askDetailBlock('对照参考要点（' + item.refPoints.length + '）', refs));
    }
    var srcDetails = askSourcesDetails(item.sources);
    if (srcDetails) { card.appendChild(srcDetails); }

    var ta = document.createElement('textarea');
    ta.className = 'ask-answer';
    ta.id = 'kbAskAns-' + item.id;
    ta.rows = 3;
    ta.maxLength = ASK_ANSWER_MAX;
    ta.placeholder = '先用自己的话回答，再展开参考要点对照（停止输入后自动保存）…';
    ta.setAttribute('aria-label', '我的回答');
    ta.value = askHasDraft(item.id) ? ah.drafts[item.id] : (item.answer || '');
    ta.disabled = !!ah.generating;
    ta.addEventListener('input', function () { onAskAnswerInput(item.id, ta); });
    ta.addEventListener('blur', function () {
      if (askHasDraft(item.id)) { saveAskAnswerNow(item.id); }
    });
    ta.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) &&
          (e.key === 's' || e.key === 'S' || e.key === 'Enter')) {
        e.preventDefault();
        if (!S.askHelper.generating) { saveAskAnswerNow(item.id); }
      }
    });
    var ansLabel = el('label', 'ask-ans-label', '我的回答');
    ansLabel.setAttribute('for', ta.id);
    card.appendChild(ansLabel);
    card.appendChild(ta);

    var hasDraft = askHasDraft(item.id);
    var foot = el('div', 'ask-card-foot');
    foot.appendChild(el('span', 'ask-save-state' + (hasDraft ? ' dirty' : ' saved'),
      hasDraft ? '未保存…' : (String(item.answer || '').trim() ? '已保存' : '')));
    var acts = el('div', 'ask-card-acts');
    var rev = el('button', 'ask-mini-btn ask-mark-btn ask-mark-review' +
      (item.status === 'review' ? ' on' : ''), '需复习');
    rev.type = 'button';
    rev.setAttribute('aria-pressed', item.status === 'review' ? 'true' : 'false');
    rev.title = item.status === 'review' ? '取消需复习' : '标记为需复习';
    rev.disabled = !!ah.generating || !!ah.statusBusy[item.id] || !!ah.deleting[item.id];
    rev.addEventListener('click', function () { toggleAskStatus(item.id, 'review'); });
    var mast = el('button', 'ask-mini-btn ask-mark-btn ask-mark-mastered' +
      (item.status === 'mastered' ? ' on' : ''), '已掌握');
    mast.type = 'button';
    mast.setAttribute('aria-pressed', item.status === 'mastered' ? 'true' : 'false');
    mast.title = item.status === 'mastered' ? '取消已掌握' : '标记为已掌握';
    mast.disabled = !!ah.generating || !!ah.statusBusy[item.id] || !!ah.deleting[item.id];
    mast.addEventListener('click', function () { toggleAskStatus(item.id, 'mastered'); });
    acts.appendChild(rev);
    acts.appendChild(mast);
    foot.appendChild(acts);
    card.appendChild(foot);
    return card;
  }

  function renderAskSummary(summary) {
    var box = el('section', 'ask-summary');
    box.appendChild(el('div', 'ask-kicker', '文档速览'));
    var one = summary && summary.oneLine ? String(summary.oneLine) : '';
    var points = (summary && Array.isArray(summary.points)) ? summary.points : [];
    if (one) { box.appendChild(el('div', 'ask-oneline', one)); }
    if (points.length) {
      var list = el('div', 'ask-points');
      points.forEach(function (point, idx) {
        if (!point || !point.text) { return; }
        var row = el('div', 'ask-point');
        row.appendChild(el('span', 'ask-point-no', String(idx + 1)));
        var main = el('div', 'ask-point-main');
        main.appendChild(el('div', 'ask-point-text', String(point.text)));
        var sd = askSourcesDetails(point.sources);
        if (sd) { main.appendChild(sd); }
        row.appendChild(main);
        list.appendChild(row);
      });
      box.appendChild(list);
    }
    if (!one && !points.length) {
      box.appendChild(el('div', 'ask-muted', '这份文档还没有速览，可以点「重新生成」再试一次。'));
    }
    return box;
  }

  function renderAskAddBox(ah) {
    var wrap = el('div', 'ask-add');
    if (!ah.addOpen) {
      var toggle = el('button', 'ask-add-toggle', '＋ 添加我的问题');
      toggle.type = 'button';
      toggle.disabled = !!ah.generating;
      toggle.addEventListener('click', function () {
        ah.addOpen = true;
        if (S.rightMode === 'ask') { renderAskPane(); }
        setTimeout(function () {
          var input = $('kbAskNewInput');
          if (input) { input.focus(); }
        }, 0);
      });
      wrap.appendChild(toggle);
      return wrap;
    }
    var box = el('div', 'ask-add-box');
    box.appendChild(el('div', 'ask-add-title', '添加我的问题'));
    var ta = document.createElement('textarea');
    ta.id = 'kbAskNewInput';
    ta.className = 'ask-add-input';
    ta.rows = 2;
    ta.maxLength = ASK_QUESTION_MAX;
    ta.placeholder = '写下你想问的问题，添加后会出现在「我的问题」里…';
    ta.setAttribute('aria-label', '我的问题');
    ta.value = ah.addDraft || '';
    ta.disabled = !!ah.addBusy || !!ah.generating;
    ta.addEventListener('input', function () { ah.addDraft = ta.value; });
    ta.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) &&
          (e.key === 'Enter' || e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        submitAskNewQuestion();
      }
    });
    box.appendChild(ta);
    var bar = el('div', 'ask-add-bar');
    bar.appendChild(el('span', 'ask-add-hint', 'Ctrl+Enter 快速添加'));
    var acts = el('div', 'ask-card-acts');
    var cancel = el('button', 'ask-mini-btn', '取消');
    cancel.type = 'button';
    cancel.disabled = !!ah.addBusy;
    cancel.addEventListener('click', function () {
      ah.addOpen = false;
      ah.addDraft = '';
      if (S.rightMode === 'ask') { renderAskPane(); }
    });
    var submit = el('button', 'btn btn-main btn-sm',
      ah.addBusy ? '添加中…' : '添加问题');
    submit.type = 'button';
    submit.id = 'kbAskAddSubmit';
    submit.disabled = !!ah.addBusy || !!ah.generating;
    submit.addEventListener('click', submitAskNewQuestion);
    acts.appendChild(cancel);
    acts.appendChild(submit);
    bar.appendChild(acts);
    box.appendChild(bar);
    wrap.appendChild(box);
    return wrap;
  }

  function renderAskPane() {
    var body = $('kbAskBody');
    if (!body) { return; }
    body.textContent = '';
    if (!S.doc) {
      body.appendChild(el('div', 'ask-empty', '先在左侧选择或上传一份文档。'));
      return;
    }
    var ah = S.askHelper;
    var docId = S.doc.id;
    var loaded = ah.loaded && ah.docId === docId;
    if (!loaded && ah.error) {
      var errBox = el('div', 'ask-state ask-error');
      errBox.appendChild(document.createTextNode('读取提问助手失败：' + ah.error + ' '));
      var retry = el('button', 'np-btn', '重试');
      retry.type = 'button';
      retry.addEventListener('click', function () { ensureAskHelperLoaded(true); });
      errBox.appendChild(retry);
      body.appendChild(errBox);
      return;
    }
    if (!loaded || (!ah.pack && (ah.loading || ah.generating))) {
      body.appendChild(askStateBox('ask-state',
        ah.generating ? '正在通读全文生成速览和问题…' : '正在读取提问助手…', true));
      return;
    }
    var pack = ah.pack;
    if (!pack) {
      var empty = el('div', 'ask-empty-card');
      empty.appendChild(el('div', 'ask-empty-title', '不知道从哪里问起？'));
      empty.appendChild(el('div', 'ask-empty-desc',
        '让 AI 先通读这份文档，提炼一句话主旨和 3~5 条核心要点，再按「核心理解 / 关键论证 / 应用与反思」生成约 8 个开放问题。你可以把回答写下来，边答边对照原文复盘。'));
      if (ah.genError) {
        var ge = el('div', 'ask-state ask-error');
        ge.appendChild(document.createTextNode('生成失败：' + ah.genError));
        empty.appendChild(ge);
      }
      var gen = el('button', 'btn btn-main ask-gen-btn', ah.generating ? '正在生成…' : '生成提问清单');
      gen.type = 'button';
      gen.disabled = !!ah.generating;
      gen.addEventListener('click', function () { generateAskHelper(true); });
      empty.appendChild(gen);
      empty.appendChild(el('div', 'ask-empty-hint',
        '不会新增依赖或密钥，直接复用阅读助手问答的大模型配置。'));
      body.appendChild(empty);
      return;
    }

    if (ah.generating) {
      var busy = el('div', 'ask-banner ask-banner-busy');
      busy.appendChild(el('span', 'np-spinner'));
      busy.appendChild(document.createTextNode('正在重新生成速览和 AI 问题…（你添加的问题会保留）'));
      body.appendChild(busy);
    }
    if (ah.genError) {
      var errBanner = el('div', 'ask-banner ask-banner-err');
      errBanner.appendChild(document.createTextNode('重新生成失败：' + ah.genError + ' '));
      var retryGen = el('button', 'np-btn', '重试');
      retryGen.type = 'button';
      retryGen.disabled = !!ah.generating;
      retryGen.addEventListener('click', function () { generateAskHelper(true); });
      errBanner.appendChild(retryGen);
      body.appendChild(errBanner);
    }
    body.appendChild(renderAskSummary(pack.summary || {}));

    var bar = el('div', 'ask-bar');
    var prog = el('div', 'ask-progress');
    prog.id = 'kbAskProgressText';
    prog.textContent = askProgressText();
    bar.appendChild(prog);
    var topActs = el('div', 'ask-bar-acts');
    var randBtn = el('button', 'ask-mini-btn', '随机一题');
    randBtn.type = 'button';
    randBtn.title = '从当前筛选的题目里随机抽一题';
    randBtn.disabled = !!ah.generating || !askFilteredItems().length;
    randBtn.addEventListener('click', randomAskQuestion);
    topActs.appendChild(randBtn);
    var regenBtn = el('button', 'ask-mini-btn', ah.generating ? '生成中…' : '重新生成');
    regenBtn.type = 'button';
    regenBtn.title = '重新生成文档速览和 AI 问题（保留你添加的问题）';
    regenBtn.disabled = !!ah.generating;
    regenBtn.addEventListener('click', function () { generateAskHelper(false); });
    topActs.appendChild(regenBtn);
    bar.appendChild(topActs);
    body.appendChild(bar);

    var filters = el('div', 'ask-filters');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', '筛选问题');
    var counts = askCounts();
    ['all', 'new', 'review', 'mastered'].forEach(function (key) {
      var chip = el('button', 'ask-chip' + (ah.filter === key ? ' on' : ''),
        ASK_FILTER_LABEL[key] + ' ' + (counts[key] || 0));
      chip.type = 'button';
      chip.setAttribute('data-ask-filter', key);
      chip.setAttribute('aria-pressed', ah.filter === key ? 'true' : 'false');
      chip.addEventListener('click', function () {
        if (S.askHelper.filter === key) { return; }
        S.askHelper.filter = key;
        renderAskPane();
      });
      filters.appendChild(chip);
    });
    body.appendChild(filters);

    var items = (pack.items || []).slice();
    var visible = items.filter(askMatchesFilter);
    if (!items.length) {
      body.appendChild(el('div', 'ask-empty-list',
        '问题清单还是空的，点「重新生成」生成问题，或在下面添加自己的问题。'));
    } else if (!visible.length) {
      body.appendChild(el('div', 'ask-empty-list',
        '当前筛选下没有题目。换个筛选看看，或继续答题、标记状态。'));
    } else {
      ASK_CAT_ORDER.forEach(function (cat) {
        var groupItems = visible.filter(function (it) {
          var c = (it && it.category) || 'core';
          if (it && it.origin === 'user') { c = 'custom'; }
          return c === cat;
        });
        if (!groupItems.length) { return; }
        var group = el('div', 'ask-group');
        var gh = el('div', 'ask-group-head');
        gh.appendChild(el('span', 'ask-group-title', ASK_CAT_LABEL[cat] || ASK_CAT_LABEL.core));
        gh.appendChild(el('span', 'ask-group-count', groupItems.length + ' 题'));
        group.appendChild(gh);
        groupItems.forEach(function (it) { group.appendChild(renderAskCard(it, ah)); });
        body.appendChild(group);
      });
    }
    body.appendChild(renderAskAddBox(ah));
  }

  function ensureAskHelperLoaded(force) {
    var d = S.doc;
    var ah = S.askHelper;
    if (!d) { renderAskPane(); return; }
    if (!force && ah.docId === d.id && (ah.loading || ah.loaded)) {
      if (S.rightMode === 'ask') { renderAskPane(); }
      return;
    }
    if (ah.docId !== d.id) {
      askClearTimers();
      ah.seq += 1;
      ah.genSeq += 1;
      ah.docId = d.id;
      ah.loaded = false;
      ah.error = '';
      ah.generating = false;
      ah.genError = '';
      ah.pack = null;
      ah.filter = 'all';
      ah.drafts = {};
      ah.saveSeq = {};
      ah.saving = {};
      ah.pending = {};
      ah.statusBusy = {};
      ah.deleting = {};
      ah.addOpen = false;
      ah.addDraft = '';
      ah.addBusy = false;
      ah.lastRandomId = '';
    }
    ah.seq += 1;
    var seq = ah.seq;
    var docId = d.id;
    ah.loading = true;
    ah.error = '';
    if (S.rightMode === 'ask') { renderAskPane(); }
    api('/kb/api/docs/' + encodeURIComponent(docId) + '/ask-helper').then(function (data) {
      if (seq !== S.askHelper.seq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      var ah2 = S.askHelper;
      ah2.loading = false;
      ah2.loaded = true;
      ah2.error = '';
      ah2.pack = (data && data.pack) || null;
      if (S.rightMode === 'ask') { renderAskPane(); }
    }).catch(function (err) {
      if (seq !== S.askHelper.seq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      var ah2 = S.askHelper;
      ah2.loading = false;
      ah2.loaded = false;
      ah2.error = errMsg(err);
      if (S.rightMode === 'ask') { renderAskPane(); }
    });
  }

  function generateAskHelper(skipConfirm) {
    var ah = S.askHelper;
    if (!S.doc || ah.generating || ah.loading) { return; }
    if (ah.pack && !skipConfirm) {
      var hasAi = false;
      (ah.pack.items || []).forEach(function (it) {
        if (it && it.origin !== 'user') { hasAi = true; }
      });
      var msg = hasAi
        ? '重新生成会替换 AI 出的问题和它们的回答；你自己添加的问题会保留。确定继续吗？'
        : '重新生成会更新文档速览和问题，确定继续吗？';
      if (!window.confirm(msg)) { return; }
    }
    flushAskDrafts();
    var docId = S.doc.id;
    ah.genSeq += 1;
    var seq = ah.genSeq;
    ah.generating = true;
    ah.genError = '';
    if (S.rightMode === 'ask') { renderAskPane(); }
    postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/ask-helper', {}).then(function (data) {
      if (seq !== S.askHelper.genSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      var ah2 = S.askHelper;
      ah2.generating = false;
      ah2.genError = '';
      ah2.pack = (data && data.pack) || null;
      ah2.loaded = true;
      ah2.loading = false;
      ah2.error = '';
      ah2.docId = docId;
      pruneAskDrafts();
      if (S.rightMode === 'ask') { renderAskPane(); }
      var n = ah2.pack && ah2.pack.items ? ah2.pack.items.length : 0;
      toast('已生成速览和 ' + n + ' 个问题');
    }).catch(function (err) {
      if (seq !== S.askHelper.genSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      S.askHelper.generating = false;
      S.askHelper.genError = errMsg(err);
      if (S.rightMode === 'ask') { renderAskPane(); }
      toast('生成失败：' + errMsg(err), true);
    });
  }

  function setRightMode(mode) {
    if (S.rightMode === 'note' && mode !== 'note') {
      flushAllNoteDrafts();
      flushNewNoteDraft();
    }
    if (S.rightMode === 'ask' && mode !== 'ask') { flushAskDrafts(); }
    var m = (mode === 'source' || mode === 'note' || mode === 'ask') ? mode : 'chat';
    S.rightMode = m;
    if (m !== 'source') { clearSourceSelection(); }
    var chat = $('kbChat');
    if (chat) {
      chat.classList.toggle('source-mode', m === 'source');
      chat.classList.toggle('note-mode', m === 'note');
      chat.classList.toggle('ask-mode', m === 'ask');
    }
    var pane = $('kbSourcePane');
    if (pane) { pane.classList.toggle('hide', m !== 'source'); }
    var notePane = $('kbNotePane');
    if (notePane) { notePane.classList.toggle('hide', m !== 'note'); }
    var askPane = $('kbAskPane');
    if (askPane) { askPane.classList.toggle('hide', m !== 'ask'); }
    var btn = $('kbSourceBtn');
    if (btn) {
      btn.classList.toggle('on', m === 'source');
      btn.setAttribute('aria-pressed', m === 'source' ? 'true' : 'false');
      btn.title = m === 'source' ? '收起原文预览，回到 AI 提问' : '在右侧预览文档原文';
    }
    var askBtn = $('kbAskHelperBtn');
    if (askBtn) {
      askBtn.classList.toggle('on', m === 'ask');
      askBtn.setAttribute('aria-pressed', m === 'ask' ? 'true' : 'false');
      askBtn.title = m === 'ask' ? '收起提问助手，回到 AI 提问' : '基于本文档生成速览和问题清单';
    }
    syncFullChatBtn();
    if (m === 'source') {
      if (S.doc) {
        ensureSourceLoaded();
        syncSourceFocus();
      } else {
        renderSourcePane();
      }
    }
    if (m === 'note') {
      ensureNotesLoaded(false);
      renderNotePane();
    }
    if (m === 'ask') {
      if (S.doc) { ensureAskHelperLoaded(false); }
      else { renderAskPane(); }
    }
  }

  function openAskHelper() {
    if (isFull() && fullChatOff()) { setFullChat(false); }
    if (window.TBASR && window.TBASR.recording && window.TBASR.recording()) {
      try { window.TBASR.cancel(); } catch (e) { /* 忽略 */ }
    }
    setRightMode('ask');
    if (!isFull() && window.matchMedia &&
        window.matchMedia('(max-width:1024px)').matches) {
      if (S.view !== 'chat') { switchView('chat'); }
    }
  }

  function openSourcePreview() {
    if (isFull() && fullChatOff()) { setFullChat(false); }
    if (window.TBASR && window.TBASR.recording && window.TBASR.recording()) {
      try { window.TBASR.cancel(); } catch (e) { /* 忽略 */ }
    }
    setRightMode('source');
    if (!isFull() && window.matchMedia &&
        window.matchMedia('(max-width:1024px)').matches) {
      if (S.view !== 'chat') { switchView('chat'); }
    }
  }

  function syncFullChatBtn() {
    var off = fullChatOff();
    var isSource = S.rightMode === 'source';
    var isNote = S.rightMode === 'note';
    var isAsk = S.rightMode === 'ask';
    var what = isSource ? '原文' : (isNote ? '笔记' : (isAsk ? '提问' : '对话'));
    var fullWhat = isSource ? '原文预览' : (isNote ? '节点笔记' : (isAsk ? '提问助手' : 'AI 对话'));
    var btn = $('kbFullChatBtn');
    if (btn) {
      btn.textContent = off ? ('显示' + what) : ('隐藏' + what);
      btn.title = off ? ('展开右侧' + fullWhat) : ('折叠右侧' + fullWhat);
      btn.setAttribute('aria-expanded', off ? 'false' : 'true');
      btn.classList.toggle('on', !off);
    }
    var closeBtn = $('kbFullChatCloseBtn');
    if (closeBtn) { closeBtn.title = '折叠右侧' + fullWhat; }
    var srcCloseBtn = $('kbFullSourceCloseBtn');
    if (srcCloseBtn) { srcCloseBtn.title = '折叠右侧' + fullWhat; }
    var noteCloseBtn = $('kbFullNoteCloseBtn');
    if (noteCloseBtn) { noteCloseBtn.title = '折叠右侧' + fullWhat; }
    var askCloseBtn = $('kbFullAskCloseBtn');
    if (askCloseBtn) { askCloseBtn.title = '折叠右侧' + fullWhat; }
    scheduleMapBar();
  }

  function setFullChat(off) {
    document.body.classList.toggle('kb-full-chat-off', !!off);
    syncFullChatBtn();
    resizeChartSoon();
  }

  function setFull(on) {
    document.body.classList.toggle('kb-full', !!on);
    /* 进入全屏默认收起右侧对话/原文/笔记面板，让导图独占整屏；点「显示对话」再展开。 */
    document.body.classList.toggle('kb-full-chat-off', !!on);
    var btn = $('kbMapFullBtn');
    if (btn) {
      btn.textContent = on ? '退出全屏' : '全屏';
      btn.classList.toggle('on', !!on);
    }
    syncFullChatBtn();
    if (on && window.scrollTo) {
      try { window.scrollTo(0, 0); } catch (e) { /* 忽略 */ }
    }
    resizeChartSoon();
  }

  function setSideOff(off) {
    off = !!off;
    var layout = $('kbLayout');
    if (layout) { layout.classList.toggle('side-off', off); }
    document.body.classList.toggle('kb-side-off', off);
    var showBtn = $('kbSideShow');
    if (showBtn) { showBtn.setAttribute('aria-expanded', off ? 'false' : 'true'); }
    var toggleBtn = $('kbSideToggle');
    if (toggleBtn) { toggleBtn.setAttribute('aria-expanded', off ? 'false' : 'true'); }
    resizeChartSoon();
    scheduleMapBar();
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

  function cancelFeynVoice() {
    if (!window.TBASR || !window.TBASR.recording) { return; }
    if (!S.feyn || S.feynVoiceSeq !== S.feyn.seq) { return; }
    if (window.TBASR.recording()) {
      try { window.TBASR.cancel(); } catch (e) { /* 忽略 */ }
    }
  }

  function appendFeynVoiceText(text) {
    var f = S.feyn;
    if (!f || !f.open || f.submitting || f.seq !== S.feynVoiceSeq) { return; }
    var ta = $('kbFeynInput');
    if (!ta || ta.disabled) { return; }
    var cur = ta.value || '';
    var sep = '';
    if (cur && !/[\s，。！？、,.!?；;：:]$/.test(cur)) { sep = '，'; }
    ta.value = cur + sep + text;
    try { ta.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { /* 忽略 */ }
    try { ta.focus(); } catch (e) { /* 忽略 */ }
    try { ta.selectionStart = ta.selectionEnd = ta.value.length; } catch (e) { /* 忽略 */ }
  }

  function bindFeynMic() {
    var btn = $('kbFeynMicBtn');
    var row = $('kbFeynVoiceRow');
    if (!btn) { return; }
    if (!window.TBASR) {
      if (row) { row.classList.add('hide'); }
      return;
    }
    window.TBASR.bind(btn, {
      onText: function (text) {
        appendFeynVoiceText(text);
      },
      onError: function (msg) {
        if (S.feyn && S.feyn.open) { toast(msg, true); }
      }
    });
    var orig = btn.onclick;
    btn.onclick = function (ev) {
      if (btn.disabled) { return; }
      if (window.TBASR.busy && window.TBASR.busy()) { return; }
      S.feynVoiceSeq = (S.feyn && S.feyn.open) ? S.feyn.seq : null;
      if (orig) { orig.call(btn, ev); }
    };
  }

  /* ---------------- 原文 / 节点原文标记：高亮颜色 + 加粗 + 下划线 ---------------- */
  var ANN_COLORS = ['yellow', 'green', 'blue', 'pink'];
  var ANN_CTX_MAX = 80;
  var ANN_QUOTE_MAX = 2000;
  var paneSelTimers = { node: null, source: null };

  function annCompact(text) {
    return String(text || '').replace(/\s+/g, '');
  }

  function resetAnnotationState() {
    S.annotations = [];
    S.annotationsDocId = '';
    S.annotationsLoading = '';
    S.annotationsSeq += 1;
    S.annotationBusy = false;
    S.selAnchor = null;
    S.nodeSelAnchor = null;
    S.nodeSelText = '';
    S.sourceSelAnchor = null;
    S.sourceSelText = '';
    for (var which in paneSelTimers) {
      if (Object.prototype.hasOwnProperty.call(paneSelTimers, which) && paneSelTimers[which]) {
        window.clearTimeout(paneSelTimers[which]);
        paneSelTimers[which] = null;
      }
    }
    syncNodeMarkBar();
    syncSourceMarkBar();
  }

  function renderAnnotatedViews() {
    if (!S.doc) { return; }
    if (S.rightMode === 'source' && S.sourceRenderedDocId === S.doc.id) {
      renderSourcePane({ keepScroll: true });
    }
    if (S.focus && S.nodePanelNodeId === S.focus.id) { renderNodePanel(); }
    syncNodeMarkBar();
    syncSourceMarkBar();
  }

  function ensureAnnotationsLoaded(force) {
    if (!S.doc || !S.doc.id) { return; }
    var docId = S.doc.id;
    if (!force && (S.annotationsDocId === docId || S.annotationsLoading === docId)) {
      return;
    }
    S.annotationsSeq += 1;
    var seq = S.annotationsSeq;
    S.annotations = [];
    S.annotationsDocId = '';
    S.annotationsLoading = docId;
    api('/kb/api/docs/' + encodeURIComponent(docId) + '/annotations').then(function (data) {
      if (seq !== S.annotationsSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      S.annotations = (data && data.annotations) || [];
      S.annotationsDocId = docId;
      S.annotationsLoading = '';
      renderAnnotatedViews();
    }).catch(function () {
      if (seq !== S.annotationsSeq) { return; }
      if (!S.doc || S.doc.id !== docId) { return; }
      S.annotationsLoading = '';
      S.annotationsDocId = docId;
    });
  }

  function annFlatten(root) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
    var nodes = [];
    var compact = '';
    var map = [];
    var node = walker.nextNode();
    while (node) {
      var data = node.nodeValue || '';
      var idx = nodes.length;
      var has = false;
      for (var i = 0; i < data.length; i++) {
        if (/\s/.test(data.charAt(i))) { continue; }
        compact += data.charAt(i);
        map.push({ nodeIndex: idx, offset: i });
        has = true;
      }
      if (has) { nodes.push(node); }
      node = walker.nextNode();
    }
    return { nodes: nodes, compact: compact, map: map };
  }

  function annFindRange(flat, quote, prefix, suffix) {
    var q = annCompact(quote);
    if (!q || !flat.compact) { return null; }
    var text = flat.compact;
    var pre = annCompact(prefix);
    var suf = annCompact(suffix);
    var best = -1;
    var bestScore = -1;
    var pos = text.indexOf(q);
    while (pos >= 0) {
      var score = 0;
      if (pre) {
        var before = text.slice(0, pos);
        var m = 0;
        var maxPre = Math.min(pre.length, before.length);
        while (m < maxPre &&
               pre.charAt(pre.length - 1 - m) === before.charAt(before.length - 1 - m)) {
          m += 1;
        }
        score += m;
      }
      if (suf) {
        var after = text.slice(pos + q.length);
        var n = 0;
        var maxSuf = Math.min(suf.length, after.length);
        while (n < maxSuf && suf.charAt(n) === after.charAt(n)) { n += 1; }
        score += n;
      }
      if (score > bestScore) {
        bestScore = score;
        best = pos;
      }
      pos = text.indexOf(q, pos + 1);
    }
    if (best < 0) { return null; }
    return { start: best, end: best + q.length };
  }

  function annWrapTextNode(textNode, segs) {
    var parent = textNode.parentNode;
    if (!parent) { return; }
    var data = textNode.nodeValue || '';
    var marks = [];
    for (var i = 0; i < segs.length; i++) {
      var s = Math.max(0, Math.min(data.length, segs[i].s));
      var e = Math.max(0, Math.min(data.length, segs[i].e));
      if (e > s) { marks.push({ s: s, e: e, ann: segs[i].ann }); }
    }
    if (!marks.length) { return; }
    var bounds = [0, data.length];
    for (var b = 0; b < marks.length; b++) {
      bounds.push(marks[b].s);
      bounds.push(marks[b].e);
    }
    bounds.sort(function (x, y) { return x - y; });
    var frag = document.createDocumentFragment();
    var last = 0;
    for (var j = 0; j < bounds.length; j++) {
      var pos = bounds[j];
      if (pos <= last) { continue; }
      var a = last;
      var z = pos;
      last = z;
      var cover = [];
      for (var m = 0; m < marks.length; m++) {
        if (marks[m].s <= a && marks[m].e >= z) { cover.push(marks[m].ann); }
      }
      if (!cover.length) {
        frag.appendChild(document.createTextNode(data.slice(a, z)));
        continue;
      }
      var color = '';
      var underline = false;
      var bold = false;
      var ids = [];
      for (var c = 0; c < cover.length; c++) {
        if (cover[c].color) { color = cover[c].color; }
        if (cover[c].underline) { underline = true; }
        if (cover[c].bold) { bold = true; }
        if (cover[c].id && ids.indexOf(cover[c].id) < 0) { ids.push(cover[c].id); }
      }
      var span = document.createElement('span');
      var cls = 'kb-ann';
      if (ANN_COLORS.indexOf(color) >= 0) { cls += ' ann-' + color; }
      if (underline) { cls += ' ann-underline'; }
      if (bold) { cls += ' ann-bold'; }
      span.className = cls;
      if (ids.length) { span.setAttribute('data-ann', ids.join(' ')); }
      span.textContent = data.slice(a, z);
      frag.appendChild(span);
    }
    parent.insertBefore(frag, textNode);
    parent.removeChild(textNode);
  }

  function applyAnnotations(root) {
    if (!root) { return; }
    var list = (S.annotations || []).filter(function (a) {
      return a && (a.color || a.underline || a.bold) && a.quote;
    });
    if (!list.length) { return; }
    var flat = annFlatten(root);
    if (!flat.compact) { return; }
    var nodeSegs = [];
    for (var ni = 0; ni < flat.nodes.length; ni++) { nodeSegs.push([]); }
    list.forEach(function (ann) {
      var range = annFindRange(flat, ann.quote, ann.prefix, ann.suffix);
      if (!range) { return; }
      var startEntry = flat.map[range.start];
      var endEntry = flat.map[range.end - 1];
      if (!startEntry || !endEntry) { return; }
      for (var k = startEntry.nodeIndex; k <= endEntry.nodeIndex; k++) {
        var node = flat.nodes[k];
        if (!node) { continue; }
        var sOff = (k === startEntry.nodeIndex) ? startEntry.offset : 0;
        var eOff = (k === endEntry.nodeIndex) ? (endEntry.offset + 1) : node.nodeValue.length;
        if (eOff > sOff) {
          nodeSegs[k].push({ s: sOff, e: eOff, ann: ann });
        }
      }
    });
    for (var n = 0; n < flat.nodes.length; n++) {
      if (nodeSegs[n].length) { annWrapTextNode(flat.nodes[n], nodeSegs[n]); }
    }
  }

  function annElementOf(node) {
    if (!node) { return null; }
    return node.nodeType === 1 ? node : (node.parentElement || null);
  }

  function annRootOfPoint(container, selector) {
    var box = annElementOf(container);
    if (!box || !box.closest) { return null; }
    return box.closest(selector);
  }

  function annContextForRange(root, range, isPrefix) {
    try {
      var r = document.createRange();
      r.selectNodeContents(root);
      if (isPrefix) {
        r.setEnd(range.startContainer, range.startOffset);
        return annCompact(r.toString()).slice(-ANN_CTX_MAX);
      }
      r.setStart(range.endContainer, range.endOffset);
      return annCompact(r.toString()).slice(0, ANN_CTX_MAX);
    } catch (e) {
      return '';
    }
  }

  function annCollectMarkIds(root, range) {
    var nodes = root.querySelectorAll('.kb-ann[data-ann]');
    var ids = [];
    for (var i = 0; i < nodes.length; i++) {
      var hit = false;
      try { hit = range.intersectsNode(nodes[i]); } catch (e) { hit = false; }
      if (!hit) { continue; }
      var parts = (nodes[i].getAttribute('data-ann') || '').split(/\s+/);
      for (var j = 0; j < parts.length; j++) {
        if (parts[j] && ids.indexOf(parts[j]) < 0) { ids.push(parts[j]); }
      }
    }
    return ids;
  }

  function annAnchorKey(quote, prefix, suffix) {
    return annCompact(quote) + '\n' + annCompact(prefix) + '\n' + annCompact(suffix);
  }

  function buildSelAnchor(range, text, scope) {
    if (!S.doc || !scope) { return null; }
    var kind = (scope.id === 'kbSourceBody' || scope.id === 'kbSourceFullBody') ? 'source'
      : (scope.id === 'kbNodeBody' ? 'node' : '');
    if (!kind) { return null; }
    var selector = kind === 'source' ? '.source-rendered' : '.np-src-body';
    var startRoot = annRootOfPoint(range.startContainer, selector);
    var endRoot = annRootOfPoint(range.endContainer, selector);
    if (!startRoot || startRoot !== endRoot) { return null; }
    if (!scope.contains(startRoot)) { return null; }
    var quote = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!quote) { return null; }
    return {
      kind: kind,
      docId: S.doc.id,
      quote: quote,
      prefix: annContextForRange(startRoot, range, true),
      suffix: annContextForRange(startRoot, range, false),
      markIds: annCollectMarkIds(startRoot, range)
    };
  }

  function findAnchorAnnotation(anchor) {
    if (!anchor || !S.doc || anchor.docId !== S.doc.id) { return null; }
    if (S.annotationsDocId !== S.doc.id) { return null; }
    var key = annAnchorKey(anchor.quote, anchor.prefix, anchor.suffix);
    var list = S.annotations || [];
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (!a) { continue; }
      if (annAnchorKey(a.quote, a.prefix, a.suffix) === key) { return a; }
    }
    return null;
  }

  function annUpsertLocal(ann) {
    if (!ann || !ann.id) { return; }
    var list = S.annotations || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === ann.id) {
        list[i] = ann;
        S.annotations = list;
        return;
      }
    }
    list.push(ann);
    S.annotations = list;
  }

  function annDropLocal(id) {
    if (!id) { return; }
    S.annotations = (S.annotations || []).filter(function (a) {
      return a && a.id !== id;
    });
  }

  function annDeleteRequest(id) {
    return api('/kb/api/annotations/' + encodeURIComponent(id), { method: 'DELETE' });
  }

  function finishAnnotationAction(keepPane) {
    S.selAnchor = null;
    hideSelMenu();
    if (keepPane !== 'node') {
      S.nodeSelAnchor = null;
      S.nodeSelText = '';
    }
    if (keepPane !== 'source') {
      S.sourceSelAnchor = null;
      S.sourceSelText = '';
    }
    try {
      var sel = window.getSelection ? window.getSelection() : null;
      if (sel && sel.removeAllRanges) { sel.removeAllRanges(); }
    } catch (e) { /* 忽略 */ }
    renderAnnotatedViews();
    syncNodeMarkBar();
    syncSourceMarkBar();
  }

  function annSaveStyle(anchor, existing, color, underline, bold, keepPane) {
    if (S.annotationBusy) { return; }
    var docId = anchor.docId;
    S.annotationBusy = true;
    var req;
    if (existing) {
      req = api('/kb/api/annotations/' + encodeURIComponent(existing.id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ color: color, underline: underline, bold: !!bold })
      });
    } else {
      req = postJson('/kb/api/docs/' + encodeURIComponent(docId) + '/annotations', {
        quote: anchor.quote,
        prefix: anchor.prefix,
        suffix: anchor.suffix,
        color: color,
        underline: underline,
        bold: !!bold
      });
    }
    req.then(function (data) {
      S.annotationBusy = false;
      if (!S.doc || S.doc.id !== docId) { return; }
      var ann = data && data.annotation;
      if (ann) { annUpsertLocal(ann); }
      finishAnnotationAction(keepPane);
    }).catch(function (err) {
      S.annotationBusy = false;
      if (!S.doc || S.doc.id !== docId) { return; }
      syncNodeMarkBar();
      syncSourceMarkBar();
      toast('保存标记失败：' + errMsg(err), true);
    });
  }

  function removeAnnotationById(id, okMsg, keepPane) {
    if (!id || S.annotationBusy) { return; }
    var docId = S.doc && S.doc.id;
    S.annotationBusy = true;
    annDeleteRequest(id).then(function () {
      S.annotationBusy = false;
      if (!S.doc || S.doc.id !== docId) { return; }
      annDropLocal(id);
      finishAnnotationAction(keepPane);
      if (okMsg) { toast(okMsg); }
    }).catch(function (err) {
      S.annotationBusy = false;
      if (!S.doc || S.doc.id !== docId) { return; }
      if (err && err.status === 404) {
        annDropLocal(id);
        finishAnnotationAction(keepPane);
        return;
      }
      syncNodeMarkBar();
      syncSourceMarkBar();
      toast('清除标记失败：' + errMsg(err), true);
    });
  }

  function annotationAnchorFor(explicitAnchor) {
    var anchor = explicitAnchor || S.selAnchor;
    if (!anchor || !S.doc || anchor.docId !== S.doc.id) { return null; }
    return anchor;
  }

  function paneSelKind(anchor) {
    if (!anchor) { return ''; }
    if (anchor === S.nodeSelAnchor) { return 'node'; }
    if (anchor === S.sourceSelAnchor) { return 'source'; }
    return '';
  }

  function applyAnnotationColor(color, explicitAnchor) {
    if (ANN_COLORS.indexOf(color) < 0) { return; }
    var anchor = annotationAnchorFor(explicitAnchor);
    if (!anchor) { return; }
    if (S.annotationsDocId !== S.doc.id) {
      toast('标记还在读取中，请稍等一下');
      return;
    }
    if (anchor.quote.length > ANN_QUOTE_MAX) {
      toast('选中的文字太长，最多标记 ' + ANN_QUOTE_MAX + ' 字', true);
      return;
    }
    if (S.annotationBusy) { return; }
    var existing = findAnchorAnnotation(anchor);
    var nextColor = (existing && existing.color === color) ? '' : color;
    var nextUnderline = !!(existing && existing.underline);
    var nextBold = !!(existing && existing.bold);
    if (!nextColor && !nextUnderline && !nextBold) {
      if (existing) { removeAnnotationById(existing.id, '已取消标记', paneSelKind(anchor)); }
      return;
    }
    annSaveStyle(anchor, existing, nextColor, nextUnderline, nextBold, paneSelKind(anchor));
  }

  function applyAnnotationUnderline(explicitAnchor) {
    var anchor = annotationAnchorFor(explicitAnchor);
    if (!anchor) { return; }
    if (S.annotationsDocId !== S.doc.id) {
      toast('标记还在读取中，请稍等一下');
      return;
    }
    if (anchor.quote.length > ANN_QUOTE_MAX) {
      toast('选中的文字太长，最多标记 ' + ANN_QUOTE_MAX + ' 字', true);
      return;
    }
    if (S.annotationBusy) { return; }
    var existing = findAnchorAnnotation(anchor);
    var nextUnderline = !(existing && existing.underline);
    var nextColor = existing ? existing.color : '';
    var nextBold = !!(existing && existing.bold);
    if (!nextColor && !nextUnderline && !nextBold) {
      if (existing) { removeAnnotationById(existing.id, '已取消标记', paneSelKind(anchor)); }
      return;
    }
    annSaveStyle(anchor, existing, nextColor, nextUnderline, nextBold, paneSelKind(anchor));
  }

  function applyAnnotationBold(explicitAnchor) {
    var anchor = annotationAnchorFor(explicitAnchor);
    if (!anchor) { return; }
    if (S.annotationsDocId !== S.doc.id) {
      toast('标记还在读取中，请稍等一下');
      return;
    }
    if (anchor.quote.length > ANN_QUOTE_MAX) {
      toast('选中的文字太长，最多标记 ' + ANN_QUOTE_MAX + ' 字', true);
      return;
    }
    if (S.annotationBusy) { return; }
    var existing = findAnchorAnnotation(anchor);
    var nextBold = !(existing && existing.bold);
    var nextColor = existing ? existing.color : '';
    var nextUnderline = !!(existing && existing.underline);
    if (!nextColor && !nextUnderline && !nextBold) {
      if (existing) { removeAnnotationById(existing.id, '已取消标记', paneSelKind(anchor)); }
      return;
    }
    annSaveStyle(anchor, existing, nextColor, nextUnderline, nextBold, paneSelKind(anchor));
  }

  function clearSelectionMarks(explicitAnchor) {
    var anchor = annotationAnchorFor(explicitAnchor);
    if (!anchor) { return; }
    if (S.annotationBusy) { return; }
    var keep = paneSelKind(anchor);
    var ids = (anchor.markIds || []).slice();
    var existing = findAnchorAnnotation(anchor);
    if (existing && ids.indexOf(existing.id) < 0) { ids.push(existing.id); }
    if (!ids.length) {
      toast('选中的文字上没有标记');
      if (keep === 'node') { syncNodeMarkBar(); }
      else if (keep === 'source') { syncSourceMarkBar(); }
      else { hideSelMenu(); }
      return;
    }
    var docId = S.doc.id;
    S.annotationBusy = true;
    var chain = Promise.resolve();
    var removed = 0;
    ids.forEach(function (id) {
      chain = chain.then(function () {
        return annDeleteRequest(id).then(function () {
          removed += 1;
        }, function (err) {
          if (err && err.status === 404) { removed += 1; return; }
          throw err;
        }).then(function () {
          annDropLocal(id);
        });
      });
    });
    chain.then(function () {
      S.annotationBusy = false;
      if (!S.doc || S.doc.id !== docId) { return; }
      if (keep === 'node' && S.nodeSelAnchor) { S.nodeSelAnchor.markIds = []; }
      if (keep === 'source' && S.sourceSelAnchor) { S.sourceSelAnchor.markIds = []; }
      finishAnnotationAction(keep);
      if (removed) { toast('已清除 ' + removed + ' 处标记'); }
    }).catch(function (err) {
      S.annotationBusy = false;
      if (!S.doc || S.doc.id !== docId) { return; }
      renderAnnotatedViews();
      syncNodeMarkBar();
      syncSourceMarkBar();
      toast('清除标记失败：' + errMsg(err), true);
    });
  }

  function syncSelMarkUI(anchor, existing) {
    var menu = $('kbSelMenu');
    if (!menu) { return; }
    var color = existing ? existing.color : '';
    var underline = !!(existing && existing.underline);
    var bold = !!(existing && existing.bold);
    var btns = menu.querySelectorAll('[data-ann-color]');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-ann-color') === color;
      btns[i].classList.toggle('on', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var bb = $('kbSelBold');
    if (bb) {
      bb.classList.toggle('on', bold);
      bb.setAttribute('aria-pressed', bold ? 'true' : 'false');
    }
    var ub = $('kbSelUnderline');
    if (ub) {
      ub.classList.toggle('on', underline);
      ub.setAttribute('aria-pressed', underline ? 'true' : 'false');
    }
  }

  /* ---------------- 面板顶部标记工具栏：选区捕获与状态（节点原文依据 / 右侧原文预览） ---------------- */
  var PANE_MARK = {
    node: {
      scopeId: 'kbNodeBody',
      kind: 'node',
      barId: 'kbNodeMarkBar',
      colorAttr: 'data-node-ann-color',
      boldId: 'kbNodeAnnBold',
      underlineId: 'kbNodeAnnUnderline',
      clearId: 'kbNodeAnnClear',
      anchorProp: 'nodeSelAnchor',
      textProp: 'nodeSelText',
      hint: '在下方原文依据中选中文字后，可在这里标记颜色、加粗或下划线'
    },
    source: {
      scopeId: 'kbSourceBody',
      kind: 'source',
      barId: 'kbSourceMarkBar',
      colorAttr: 'data-source-ann-color',
      boldId: 'kbSourceAnnBold',
      underlineId: 'kbSourceAnnUnderline',
      clearId: 'kbSourceAnnClear',
      anchorProp: 'sourceSelAnchor',
      textProp: 'sourceSelText',
      hint: '在原文中选中文字后，可在这里标记颜色、加粗或下划线'
    }
  };

  function clearPaneSelection(which) {
    var cfg = PANE_MARK[which];
    if (!cfg) { return; }
    S[cfg.anchorProp] = null;
    S[cfg.textProp] = '';
    if (paneSelTimers[which]) {
      window.clearTimeout(paneSelTimers[which]);
      paneSelTimers[which] = null;
    }
    syncMarkBar(which);
  }

  function clearNodeSelection() { clearPaneSelection('node'); }

  function clearSourceSelection() { clearPaneSelection('source'); }

  function capturePaneSelection(which, forceClear) {
    var cfg = PANE_MARK[which];
    if (!cfg) { return; }
    paneSelTimers[which] = null;
    var scopeEl = $(cfg.scopeId);
    if (!scopeEl || !S.doc) {
      if (forceClear) { clearPaneSelection(which); }
      return;
    }
    var sel = window.getSelection ? window.getSelection() : null;
    var range = null;
    var text = '';
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      var r = sel.getRangeAt(0);
      var raw = String(sel.toString() || '').replace(/\r\n/g, '\n').trim();
      var node = r.commonAncestorContainer;
      var elNode = node && node.nodeType === 1 ? node : (node && node.parentElement);
      if (raw && elNode && scopeEl.contains(elNode)) {
        range = r;
        text = raw;
      }
    }
    if (range && text) {
      var anchor = buildSelAnchor(range, text, scopeEl);
      if (anchor && anchor.kind === cfg.kind) {
        S[cfg.anchorProp] = anchor;
        S[cfg.textProp] = text;
        syncMarkBar(which);
        return;
      }
    }
    if (forceClear) { clearPaneSelection(which); }
  }

  function captureNodeSelection(forceClear) {
    capturePaneSelection('node', forceClear);
  }

  function schedulePaneSelCapture(which, forceClear) {
    if (!PANE_MARK[which]) { return; }
    if (paneSelTimers[which]) {
      window.clearTimeout(paneSelTimers[which]);
      paneSelTimers[which] = null;
    }
    if (forceClear) {
      capturePaneSelection(which, true);
      return;
    }
    paneSelTimers[which] = window.setTimeout(function () {
      paneSelTimers[which] = null;
      capturePaneSelection(which, false);
    }, 90);
  }

  function syncMarkBar(which) {
    var cfg = PANE_MARK[which];
    if (!cfg) { return; }
    var bar = $(cfg.barId);
    if (!bar) { return; }
    var anchor = S[cfg.anchorProp];
    var ready = !!(anchor && anchor.kind === cfg.kind && S.doc &&
      anchor.docId === S.doc.id && S.annotationsDocId === S.doc.id);
    var existing = ready ? findAnchorAnnotation(anchor) : null;
    var color = existing ? existing.color : '';
    var bold = !!(existing && existing.bold);
    var underline = !!(existing && existing.underline);
    var hasMarks = !!(existing || (anchor && anchor.markIds && anchor.markIds.length));
    var swatches = bar.querySelectorAll('[' + cfg.colorAttr + ']');
    for (var i = 0; i < swatches.length; i++) {
      var on = ready && swatches[i].getAttribute(cfg.colorAttr) === color;
      swatches[i].disabled = !ready;
      swatches[i].classList.toggle('on', on);
      swatches[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var bb = $(cfg.boldId);
    if (bb) {
      bb.disabled = !ready;
      bb.classList.toggle('on', ready && bold);
      bb.setAttribute('aria-pressed', (ready && bold) ? 'true' : 'false');
    }
    var ub = $(cfg.underlineId);
    if (ub) {
      ub.disabled = !ready;
      ub.classList.toggle('on', ready && underline);
      ub.setAttribute('aria-pressed', (ready && underline) ? 'true' : 'false');
    }
    var cb = $(cfg.clearId);
    if (cb) {
      cb.disabled = !(ready && hasMarks);
    }
    bar.classList.toggle('ready', ready);
    if (ready && anchor.quote) {
      var flat = anchor.quote.replace(/\s+/g, ' ').trim();
      bar.title = '已选中「' + flat.slice(0, 24) + (flat.length > 24 ? '…' : '') + '」';
    } else {
      bar.title = cfg.hint;
    }
  }

  function syncNodeMarkBar() { syncMarkBar('node'); }

  function syncSourceMarkBar() { syncMarkBar('source'); }

  function bindPaneMarkBar(which) {
    var cfg = PANE_MARK[which];
    if (!cfg) { return; }
    var bar = $(cfg.barId);
    if (!bar) { return; }
    var keepSel = function (e) { if (e && e.preventDefault) { e.preventDefault(); } };
    bar.addEventListener('pointerdown', keepSel);
    bar.addEventListener('mousedown', keepSel);
    var swatches = bar.querySelectorAll('[' + cfg.colorAttr + ']');
    for (var i = 0; i < swatches.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          var anchor = S[cfg.anchorProp];
          if (anchor) { applyAnnotationColor(btn.getAttribute(cfg.colorAttr), anchor); }
        });
      })(swatches[i]);
    }
    var bb = $(cfg.boldId);
    if (bb) {
      bb.addEventListener('click', function () {
        var anchor = S[cfg.anchorProp];
        if (anchor) { applyAnnotationBold(anchor); }
      });
    }
    var ub = $(cfg.underlineId);
    if (ub) {
      ub.addEventListener('click', function () {
        var anchor = S[cfg.anchorProp];
        if (anchor) { applyAnnotationUnderline(anchor); }
      });
    }
    var cb = $(cfg.clearId);
    if (cb) {
      cb.addEventListener('click', function () {
        var anchor = S[cfg.anchorProp];
        if (anchor) { clearSelectionMarks(anchor); }
      });
    }
    syncMarkBar(which);
  }

  function bindPaneSelEvents(which) {
    var cfg = PANE_MARK[which];
    if (!cfg) { return; }
    var scopeEl = $(cfg.scopeId);
    if (!scopeEl) { return; }
    scopeEl.addEventListener('pointerdown', function () { clearPaneSelection(which); });
    scopeEl.addEventListener('mouseup', function () { schedulePaneSelCapture(which, true); });
    scopeEl.addEventListener('keyup', function () { schedulePaneSelCapture(which, true); });
    scopeEl.addEventListener('touchend', function () { schedulePaneSelCapture(which, true); });
  }

  /* ---------------- 选中文字右键：加到每日笔记 ---------------- */
  var SEL_SCOPE_SEL = '#kbMsgs, #kbSourceBody, #kbSourceFullBody, #kbNodeBody';
  var DAILY_CONTENT_MAX = 10000;

  function todayDayStr() {
    var d = new Date();
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }

  function hideSelMenu() {
    var menu = $('kbSelMenu');
    if (menu) { menu.classList.add('hide'); }
    S.selText = '';
    S.selAnchor = null;
  }

  function showSelMenu(text, x, y, anchor) {
    var menu = $('kbSelMenu');
    if (!menu) { return; }
    S.selText = text;
    S.selAnchor = anchor || null;
    var canMark = !!(anchor && S.doc && anchor.docId === S.doc.id &&
      S.annotationsDocId === S.doc.id);
    var markRow = $('kbSelMarkRow');
    if (markRow) { markRow.classList.toggle('hide', !canMark); }
    syncSelMarkUI(anchor, canMark ? findAnchorAnnotation(anchor) : null);
    var preview = $('kbSelMenuText');
    if (preview) {
      var flat = text.replace(/\s+/g, ' ').trim();
      preview.textContent = '「' + flat.slice(0, 60) + (flat.length > 60 ? '…' : '') + '」';
      preview.title = text.slice(0, 300);
    }
    var sub = $('kbSelMenuSub');
    if (sub) { sub.textContent = '按当前时间加到 ' + todayDayStr() + ' 的每日记录'; }
    menu.classList.remove('hide');
    var vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    var vh = window.innerHeight || document.documentElement.clientHeight || 768;
    var w = menu.offsetWidth || 252;
    var h = menu.offsetHeight || 132;
    menu.style.left = Math.max(8, Math.min(x, vw - w - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, vh - h - 8)) + 'px';
  }

  function onSelContextMenu(e) {
    if (!e || !window.getSelection) { return; }
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) { return; }
    var text = String(sel.toString() || '').replace(/\r\n/g, '\n').trim();
    if (!text) { return; }
    var range = sel.getRangeAt(0);
    var node = range.commonAncestorContainer;
    var elNode = node && node.nodeType === 1 ? node : (node && node.parentElement);
    if (!elNode || !elNode.closest || !elNode.closest(SEL_SCOPE_SEL)) { return; }
    var scope = elNode.closest(SEL_SCOPE_SEL);
    if (e.preventDefault) { e.preventDefault(); }
    closeNodeMenu();
    var anchor = buildSelAnchor(range, text, scope);
    showSelMenu(text, e.clientX, e.clientY, anchor);
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    if (ok) {
      hideSelMenu();
      toast('已复制选中文字');
    } else {
      toast('复制失败，请手动复制', true);
    }
  }

  function copySelectedText() {
    var text = S.selText || '';
    if (!text) { return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        hideSelMenu();
        toast('已复制选中文字');
      }).catch(function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }

  function addSelectionToDaily() {
    var raw = String(S.selText || '').replace(/\r\n/g, '\n').trim();
    if (!raw) { hideSelMenu(); return; }
    var clipped = false;
    var text = raw;
    if (text.length > DAILY_CONTENT_MAX) {
      text = text.slice(0, DAILY_CONTENT_MAX);
      clipped = true;
    }
    var btn = $('kbSelAddDaily');
    if (btn && btn.disabled) { return; }
    if (btn) { btn.disabled = true; }
    var day = todayDayStr();
    var fd = new FormData();
    fd.append('content', text);
    fd.append('day', day);
    fd.append('tags', '[]');
    fd.append('importance', '0');
    api('/notes/api/notes', { method: 'POST', body: fd }).then(function () {
      hideSelMenu();
      try {
        var sel = window.getSelection ? window.getSelection() : null;
        if (sel && sel.removeAllRanges) { sel.removeAllRanges(); }
      } catch (e) { /* 忽略 */ }
      toast('已加到今天的每日笔记（' + day + (clipped ? '，超长已截断' : '') + '）');
    }).catch(function (err) {
      toast('加到每日笔记失败：' + errMsg(err), true);
    }).then(function () {
      if (btn) { btn.disabled = false; }
    });
  }

  /* ---------------- 提问三件套弹层 ---------------- */
  var ASK_HUB_TABS = {
    why: { frameId: 'kbAskHubFrameWhy', base: '/five-why' },
    soc: { frameId: 'kbAskHubFrameSoc', base: '/socratic' },
    fp: { frameId: 'kbAskHubFrameFp', base: '/first-principles' }
  };
  var ASK_HUB_ORDER = ['why', 'soc', 'fp'];

  function askHubNodePrefill() {
    if (!S.focus || !S.focus.text) { return ''; }
    var path = S.focus.path && S.focus.path.length ? S.focus.path.slice() : [];
    path.push(S.focus.text);
    return path.join(' > ');
  }

  function askHubUrl(key, params) {
    var meta = ASK_HUB_TABS[key] || ASK_HUB_TABS.why;
    var url = meta.base + '?embed=1&host=kb';
    if (params) {
      if (params.from) { url += '&from=' + encodeURIComponent(params.from); }
      if (params.src) { url += '&src=' + encodeURIComponent(params.src); }
      if (params.prefill) { url += '&prefill=' + encodeURIComponent(params.prefill); }
    }
    return url;
  }

  function syncAskHubTabs() {
    var mask = $('kbAskHubMask');
    if (!mask) { return; }
    var btns = mask.querySelectorAll('[data-askhub-tab]');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-askhub-tab') === S.askHub.tab;
      btns[i].classList.toggle('on', on);
      btns[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    for (var j = 0; j < ASK_HUB_ORDER.length; j++) {
      var k = ASK_HUB_ORDER[j];
      var frame = $(ASK_HUB_TABS[k].frameId);
      if (frame) { frame.hidden = k !== S.askHub.tab; }
    }
  }

  function postAskHubPrefill(key, text) {
    var meta = ASK_HUB_TABS[key];
    if (!meta || !text) { return; }
    var frame = $(meta.frameId);
    if (!frame || !S.askHub.loaded[key]) { return; }
    try {
      if (frame.contentWindow) {
        frame.contentWindow.postMessage(
          { type: 'kb-askhub-prefill', prefill: text, from: 'kb', src: '' },
          window.location.origin
        );
      }
    } catch (e) { /* 忽略 */ }
  }

  function showAskHubTab(key, opts) {
    var t = ASK_HUB_TABS[key] ? key : 'why';
    if (!S.askHub.loaded) { S.askHub.loaded = {}; }
    if (!S.askHub.injected) { S.askHub.injected = {}; }
    S.askHub.tab = t;
    syncAskHubTabs();
    var meta = ASK_HUB_TABS[t];
    var frame = $(meta.frameId);
    if (!frame) { return; }
    if (opts && opts.handoff) {
      var hp = { from: opts.from || '', src: opts.src || '', prefill: opts.prefill || '' };
      frame.setAttribute('src', askHubUrl(t, hp));
      S.askHub.loaded[t] = true;
      S.askHub.injected[t] = hp.prefill || '';
      return;
    }
    var pre = askHubNodePrefill();
    if (!S.askHub.loaded[t]) {
      var p = pre ? { from: 'kb', prefill: pre } : null;
      frame.setAttribute('src', askHubUrl(t, p));
      S.askHub.loaded[t] = true;
      S.askHub.injected[t] = pre;
      return;
    }
    if (pre && pre !== S.askHub.injected[t]) {
      S.askHub.injected[t] = pre;
      postAskHubPrefill(t, pre);
    }
  }

  function openAskHub() {
    var mask = $('kbAskHubMask');
    if (!mask || S.askHub.open) { return; }
    S.askHub.open = true;
    mask.classList.remove('hide');
    document.body.classList.add('kb-askhub-open');
    var btn = $('kbAskHubBtn');
    if (btn) { btn.setAttribute('aria-expanded', 'true'); }
    showAskHubTab(S.askHub.tab || 'why');
  }

  function closeAskHub() {
    var mask = $('kbAskHubMask');
    if (!mask) { return; }
    S.askHub.open = false;
    mask.classList.add('hide');
    document.body.classList.remove('kb-askhub-open');
    var btn = $('kbAskHubBtn');
    if (btn) { btn.setAttribute('aria-expanded', 'false'); }
  }

  function bindEvents() {
    var sideTabUpload = $('kbSideTabUpload');
    var sideTabFiles = $('kbSideTabFiles');
    if (sideTabUpload) {
      sideTabUpload.addEventListener('click', function () { setSideTab('upload'); });
      sideTabUpload.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          setSideTab('files');
          if (sideTabFiles) { sideTabFiles.focus(); }
        }
      });
    }
    if (sideTabFiles) {
      sideTabFiles.addEventListener('click', function () { setSideTab('files'); });
      sideTabFiles.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          setSideTab('upload');
          if (sideTabUpload) { sideTabUpload.focus(); }
        }
      });
    }

    var drop = $('kbDrop');
    var fileInput = $('kbFile');
    if (drop && fileInput) {
      drop.addEventListener('click', function () {
        if (!S.uploading && !S.importingUrl) { fileInput.click(); }
      });
      drop.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!S.uploading && !S.importingUrl) { fileInput.click(); }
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

    var urlBtn = $('kbUrlBtn');
    var urlInput = $('kbUrlInput');
    if (urlBtn) { urlBtn.addEventListener('click', importUrl); }
    if (urlInput) {
      urlInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          importUrl();
        }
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
    var askModeSel = $('kbAskMode');
    if (askModeSel) {
      askModeSel.addEventListener('change', function () {
        setAskMode(askModeSel.value === 'web' ? 'web' : 'doc');
      });
    }
    var focusMenuBtn = $('kbFocusMenuBtn');
    if (focusMenuBtn) {
      focusMenuBtn.addEventListener('click', function (e) {
        if (e && e.stopPropagation) { e.stopPropagation(); }
        if (!S.focus || !S.tree || !S.tree.byId[S.focus.id]) { return; }
        var rect = focusMenuBtn.getBoundingClientRect();
        showNodeMenu(S.focus.id, rect.left, rect.bottom + 6);
      });
    }
    var menuFeynman = $('kbMenuFeynman');
    if (menuFeynman) {
      menuFeynman.addEventListener('click', function () {
        var id = S.nodeMenu && S.nodeMenu.nodeId;
        closeNodeMenu();
        if (id) { openFeynman(id); }
      });
    }
    var menuAnim = $('kbMenuAnim');
    if (menuAnim) {
      menuAnim.addEventListener('click', function () {
        var id = S.nodeMenu && S.nodeMenu.nodeId;
        closeNodeMenu();
        if (id) { openNodeAnim(id); }
      });
    }
    var animClose = $('kbAnimClose');
    if (animClose) {
      animClose.addEventListener('click', function () { closeNodeAnim(); });
    }
    var animMask = $('kbAnimMask');
    if (animMask) {
      animMask.addEventListener('click', function (e) {
        if (e.target === animMask) { closeNodeAnim(); }
      });
    }
    var menuNote = $('kbMenuNote');
    if (menuNote) {
      menuNote.addEventListener('click', function () {
        var id = S.nodeMenu && S.nodeMenu.nodeId;
        closeNodeMenu();
        if (id) { openNotePane(id); }
      });
    }
    var notesBtn = $('kbNotesBtn');
    if (notesBtn) {
      notesBtn.addEventListener('click', openNotesModal);
    }
    var notesClose = $('kbNotesClose');
    if (notesClose) {
      notesClose.addEventListener('click', closeNotesModal);
    }
    var notesMask = $('kbNotesMask');
    if (notesMask) {
      notesMask.addEventListener('click', function (e) {
        if (e.target === notesMask) { closeNotesModal(); }
      });
    }
    var notesSearch = $('kbNotesSearch');
    if (notesSearch) {
      notesSearch.addEventListener('input', function () {
        S.notesIndex.query = String(notesSearch.value || '').trim();
        if (S.notesSearchTimer) { clearTimeout(S.notesSearchTimer); }
        S.notesSearchTimer = setTimeout(function () {
          S.notesSearchTimer = null;
          loadNotesIndex();
        }, 250);
      });
      notesSearch.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          if (S.notesSearchTimer) {
            clearTimeout(S.notesSearchTimer);
            S.notesSearchTimer = null;
          }
          S.notesIndex.query = String(notesSearch.value || '').trim();
          loadNotesIndex();
        }
      });
    }
    var notesFilter = $('kbNotesDocFilter');
    if (notesFilter) {
      notesFilter.addEventListener('change', function () {
        S.notesIndex.docId = notesFilter.value || '';
        S.notesIndex.rebind = null;
        S.notesIndex.rebindError = '';
        loadNotesIndex();
      });
    }

    var folderAddBtn = $('kbFolderAddBtn');
    if (folderAddBtn) {
      folderAddBtn.addEventListener('click', openNewFolder);
    }
    var folderNewSave = $('kbFolderNewSave');
    if (folderNewSave) {
      folderNewSave.addEventListener('click', submitNewFolder);
    }
    var folderNewCancel = $('kbFolderNewCancel');
    if (folderNewCancel) {
      folderNewCancel.addEventListener('click', closeNewFolder);
    }
    var folderNewInput = $('kbFolderNewInput');
    if (folderNewInput) {
      folderNewInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          submitNewFolder();
        } else if (e.key === 'Escape' || e.key === 'Esc') {
          e.preventDefault();
          e.stopPropagation();
          closeNewFolder();
        } else {
          e.stopPropagation();
        }
      });
    }
    var folderMask = $('kbFolderMask');
    if (folderMask) {
      folderMask.addEventListener('click', function (e) {
        if (e.target === folderMask) { closeFolderModal(); }
      });
      folderMask.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' || e.key === 'Esc') {
          e.preventDefault();
          if (S.folderModal.renaming) { closeFolderModalRename(); }
          else { closeFolderModal(); }
        }
      });
    }
    var folderClose = $('kbFolderClose');
    if (folderClose) {
      folderClose.addEventListener('click', closeFolderModal);
    }
    var folderSearch = $('kbFolderSearch');
    if (folderSearch) {
      folderSearch.addEventListener('input', function () {
        S.folderModal.query = String(folderSearch.value || '');
        renderFolderModal();
      });
      folderSearch.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); }
      });
    }
    var folderUploadBtn = $('kbFolderUploadBtn');
    var folderFileInput = $('kbFolderFile');
    if (folderUploadBtn && folderFileInput) {
      folderUploadBtn.addEventListener('click', function () {
        if (S.uploading || S.importingUrl || !S.folderModal.open) { return; }
        folderFileInput.click();
      });
      folderFileInput.addEventListener('change', function () {
        var f = folderFileInput.files && folderFileInput.files[0];
        if (f && S.folderModal.open) { uploadFile(f, S.folderModal.id); }
        folderFileInput.value = '';
      });
    }
    var folderRenameBtn = $('kbFolderRenameBtn');
    if (folderRenameBtn) {
      folderRenameBtn.addEventListener('click', beginFolderModalRename);
    }
    var folderRenameSave = $('kbFolderRenameSave');
    if (folderRenameSave) {
      folderRenameSave.addEventListener('click', saveFolderModalRename);
    }
    var folderRenameCancel = $('kbFolderRenameCancel');
    if (folderRenameCancel) {
      folderRenameCancel.addEventListener('click', closeFolderModalRename);
    }
    var folderRenameInput = $('kbFolderRenameInput');
    if (folderRenameInput) {
      folderRenameInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          saveFolderModalRename();
        } else if (e.key === 'Escape' || e.key === 'Esc') {
          e.preventDefault();
          e.stopPropagation();
          closeFolderModalRename();
        }
      });
    }
    var folderDeleteBtn = $('kbFolderDeleteBtn');
    if (folderDeleteBtn) {
      folderDeleteBtn.addEventListener('click', function () {
        var folder = folderById(S.folderModal.id);
        if (folder) { deleteFolder(folder); }
      });
    }
    var noteBackBtn = $('kbNoteBackBtn');
    if (noteBackBtn) {
      noteBackBtn.addEventListener('click', function () { setRightMode('chat'); });
    }
    var fullNoteCloseBtn = $('kbFullNoteCloseBtn');
    if (fullNoteCloseBtn) {
      fullNoteCloseBtn.addEventListener('click', function () { setFullChat(true); });
    }
    var noteAddBtn = $('kbNoteAddBtn');
    if (noteAddBtn) {
      noteAddBtn.addEventListener('click', addNewNoteNow);
    }
    var noteNewInput = $('kbNoteNewInput');
    if (noteNewInput) {
      noteNewInput.addEventListener('input', onNewNoteInput);
      noteNewInput.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) &&
            (e.key === 's' || e.key === 'S' || e.key === 'Enter')) {
          e.preventDefault();
          addNewNoteNow();
        }
      });
    }
    var menuStudy = $('kbMenuStudy');
    if (menuStudy) {
      menuStudy.addEventListener('click', function () {
        var id = S.nodeMenu && S.nodeMenu.nodeId;
        closeNodeMenu();
        if (id) { openNodePanel(id); }
      });
    }
    var menuBranch = $('kbMenuBranch');
    if (menuBranch) {
      menuBranch.addEventListener('click', function () {
        var id = S.nodeMenu && S.nodeMenu.nodeId;
        closeNodeMenu();
        if (!id || !S.tree || !S.tree.byId[id]) { return; }
        if (!S.focus || S.focus.id !== id) {
          setFocus(id, { force: true });
        }
        if (!S.focus || S.focus.id !== id) { return; }
        var node = S.tree.byId[id];
        if (!node || !node.children || !node.children.length) { return; }
        node.collapsed = !node.collapsed;
        updateFocusUI();
        drawChart();
      });
    }
    var feynClose = $('kbFeynClose');
    if (feynClose) {
      feynClose.addEventListener('click', function () { closeFeynman(); });
    }
    var feynMask = $('kbFeynMask');
    if (feynMask) {
      feynMask.addEventListener('click', function (e) {
        if (e.target === feynMask) { closeFeynman(); }
      });
    }
    var selMenuEl = $('kbSelMenu');
    if (selMenuEl) {
      document.addEventListener('contextmenu', onSelContextMenu);
      var selAddDaily = $('kbSelAddDaily');
      if (selAddDaily) { selAddDaily.addEventListener('click', addSelectionToDaily); }
      var selCopy = $('kbSelCopy');
      if (selCopy) { selCopy.addEventListener('click', copySelectedText); }
      var markRow = $('kbSelMarkRow');
      if (markRow) {
        var colorBtns = markRow.querySelectorAll('[data-ann-color]');
        for (var ci = 0; ci < colorBtns.length; ci++) {
          (function (btn) {
            btn.addEventListener('click', function () {
              applyAnnotationColor(btn.getAttribute('data-ann-color'));
            });
          })(colorBtns[ci]);
        }
        var boldBtn = $('kbSelBold');
        if (boldBtn) {
          boldBtn.addEventListener('click', function () { applyAnnotationBold(); });
        }
        var ubBtn = $('kbSelUnderline');
        if (ubBtn) {
          ubBtn.addEventListener('click', function () { applyAnnotationUnderline(); });
        }
        var clrBtn = $('kbSelClearMark');
        if (clrBtn) {
          clrBtn.addEventListener('click', function () { clearSelectionMarks(); });
        }
      }
    }
    bindPaneMarkBar('node');
    bindPaneMarkBar('source');
    bindPaneSelEvents('node');
    bindPaneSelEvents('source');
    document.addEventListener('selectionchange', function () {
      schedulePaneSelCapture('node', false);
      schedulePaneSelCapture('source', false);
    });
    document.addEventListener('pointerdown', function (e) {
      var nodePanelEl = $('kbNodePanel');
      if (!(nodePanelEl && e.target && nodePanelEl.contains(e.target))) {
        clearNodeSelection();
      }
      var sourcePaneEl = $('kbSourcePane');
      if (!(sourcePaneEl && e.target && sourcePaneEl.contains(e.target))) {
        clearSourceSelection();
      }
      if (mapMoreOpen) {
        var morePop = $('kbMapMore');
        var moreBtn = $('kbMapMoreBtn');
        if (!(morePop && e.target && morePop.contains(e.target)) &&
            !(moreBtn && e.target && moreBtn.contains(e.target))) {
          closeMapMore();
        }
      }
      var labelPop = $('kbLabelPop');
      if (labelPop && !labelPop.classList.contains('hide') &&
          !(e.target && labelPop.contains(e.target))) {
        closeLabelPop();
      }
      var menuEl = $('kbSelMenu');
      if (menuEl && !menuEl.classList.contains('hide') &&
          !(e.target && menuEl.contains(e.target))) {
        hideSelMenu();
      }
      if (!S.nodeMenu || !S.nodeMenu.open) { return; }
      var menu = $('kbNodeMenu');
      if (menu && e.target && menu.contains(e.target)) { return; }
      closeNodeMenu();
    });
    var onlyWeakBtn = $('kbOnlyWeakBtn');
    if (onlyWeakBtn) {
      onlyWeakBtn.addEventListener('click', function () {
        S.onlyWeak = !S.onlyWeak;
        buildFilterTree();
        if (S.onlyWeak && S.focus && S.filterTree && !S.filterTree.byId[S.focus.id]) {
          clearFocusState();
        }
        updateMasteryUI();
        refreshMapView();
        if (S.onlyWeak && !(S.filterTree && S.filterTree.roots.length)) {
          toast('还没有标记为「模糊」或「不会」的节点');
        }
      });
    }
    var recallBtn = $('kbRecallBtn');
    if (recallBtn) {
      recallBtn.addEventListener('click', function () {
        S.recallMode = !S.recallMode;
        S.revealed = {};
        if (S.recallMode) { clearFocusState(); }
        updateMasteryUI();
        refreshMapView();
      });
    }
    var recallResetBtn = $('kbRecallResetBtn');
    if (recallResetBtn) {
      recallResetBtn.addEventListener('click', function () {
        S.revealed = {};
        clearFocusState();
        refreshMapView();
        toast('已重新遮盖全部节点，单击节点可再次揭晓');
      });
    }
    var nodeClose = $('kbNodeClose');
    if (nodeClose) {
      nodeClose.addEventListener('click', function () {
        clearFocusState();
        refreshMapView();
      });
    }
    var nodeFontBtns = document.querySelectorAll('#kbNodePanel [data-node-font]');
    for (var fi = 0; fi < nodeFontBtns.length; fi++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          setNodeFont(btn.getAttribute('data-node-font'));
        });
      })(nodeFontBtns[fi]);
    }
    $('kbSideToggle').setAttribute('aria-expanded', 'true');
    $('kbSideToggle').addEventListener('click', function () { setSideOff(true); });
    $('kbSideShow').addEventListener('click', function () { setSideOff(false); });
    $('kbMapFitBtn').addEventListener('click', function () {
      if (S.view === 'graph') {
        if (S.graph && S.graph.graph) { drawGraph(); }
      } else if (S.tree && S.tree.roots.length) {
        drawChart();
      }
    });
    initMapBar();
    var mapMoreBtn = $('kbMapMoreBtn');
    if (mapMoreBtn) {
      mapMoreBtn.addEventListener('click', function (e) {
        if (e && e.stopPropagation) { e.stopPropagation(); }
        toggleMapMore();
      });
    }
    var mapMorePop = $('kbMapMore');
    if (mapMorePop) {
      mapMorePop.addEventListener('click', function (e) {
        var el = e.target;
        while (el && el !== mapMorePop) {
          var tag = el.tagName ? String(el.tagName).toLowerCase() : '';
          if (tag === 'button' || tag === 'a') {
            setTimeout(closeMapMore, 0);
            break;
          }
          el = el.parentNode;
        }
      }, true);
      mapMorePop.addEventListener('change', function (e) {
        var tag = e.target && e.target.tagName ? String(e.target.tagName).toLowerCase() : '';
        if (tag === 'select') { closeMapMore(); }
      });
    }
    scheduleMapBar();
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
    var branchOnlyBtn = $('kbBranchOnlyBtn');
    if (branchOnlyBtn) { branchOnlyBtn.addEventListener('click', toggleBranchOnly); }
    var collapseBtn = $('kbMapCollapseBtn');
    if (collapseBtn) { collapseBtn.addEventListener('click', collapseBranches); }
    $('kbMapFullBtn').addEventListener('click', function () { setFull(!isFull()); });
    var fullChatBtn = $('kbFullChatBtn');
    if (fullChatBtn) {
      fullChatBtn.addEventListener('click', function () { setFullChat(!fullChatOff()); });
    }
    var fullChatCloseBtn = $('kbFullChatCloseBtn');
    if (fullChatCloseBtn) {
      fullChatCloseBtn.addEventListener('click', function () { setFullChat(true); });
    }
    var sourceBtn = $('kbSourceBtn');
    if (sourceBtn) {
      sourceBtn.addEventListener('click', function () {
        if (isFull() && fullChatOff()) { openSourcePreview(); return; }
        if (S.rightMode === 'source') {
          var mobileMap = !isFull() && window.matchMedia &&
            window.matchMedia('(max-width:1024px)').matches && S.view !== 'chat';
          if (mobileMap) { openSourcePreview(); return; }
          setRightMode('chat');
        } else {
          openSourcePreview();
        }
      });
    }
    var sourceBackBtn = $('kbSourceBackBtn');
    if (sourceBackBtn) {
      sourceBackBtn.addEventListener('click', function () { setRightMode('chat'); });
    }
    var fullSourceCloseBtn = $('kbFullSourceCloseBtn');
    if (fullSourceCloseBtn) {
      fullSourceCloseBtn.addEventListener('click', function () { setFullChat(true); });
    }
    var sourceFullBtn = $('kbSourceFullBtn');
    if (sourceFullBtn) {
      sourceFullBtn.addEventListener('click', function () { openSourceFull(); });
    }
    var sourceFullClose = $('kbSourceFullClose');
    if (sourceFullClose) {
      sourceFullClose.addEventListener('click', function () { closeSourceFull(); });
    }
    var sourceFullMask = $('kbSourceFullMask');
    if (sourceFullMask) {
      sourceFullMask.addEventListener('click', function (e) {
        if (e && e.target === sourceFullMask) { closeSourceFull(); }
      });
    }
    var sourceFullMain = $('kbSourceFullMain');
    if (sourceFullMain) {
      sourceFullMain.addEventListener('scroll', function () {
        if (!S.sourceFull || !S.sourceFull.open) { return; }
        if (S.sourceFull.scrollTimer) { return; }
        S.sourceFull.scrollTimer = window.setTimeout(function () {
          S.sourceFull.scrollTimer = 0;
          syncSourceFullActive();
        }, 80);
      });
    }
    var askHelperBtn = $('kbAskHelperBtn');
    if (askHelperBtn) {
      askHelperBtn.addEventListener('click', function () {
        if (isFull() && fullChatOff()) { openAskHelper(); return; }
        if (S.rightMode === 'ask') {
          var mobileMapAsk = !isFull() && window.matchMedia &&
            window.matchMedia('(max-width:1024px)').matches && S.view !== 'chat';
          if (mobileMapAsk) { openAskHelper(); return; }
          setRightMode('chat');
        } else {
          openAskHelper();
        }
      });
    }
    var askBackBtn = $('kbAskBackBtn');
    if (askBackBtn) {
      askBackBtn.addEventListener('click', function () { setRightMode('chat'); });
    }
    var fullAskCloseBtn = $('kbFullAskCloseBtn');
    if (fullAskCloseBtn) {
      fullAskCloseBtn.addEventListener('click', function () { setFullChat(true); });
    }
    var askHubBtn = $('kbAskHubBtn');
    if (askHubBtn) {
      askHubBtn.addEventListener('click', function () { openAskHub(); });
    }
    var askHubClose = $('kbAskHubClose');
    if (askHubClose) {
      askHubClose.addEventListener('click', function () { closeAskHub(); });
    }
    var askHubMask = $('kbAskHubMask');
    if (askHubMask) {
      askHubMask.addEventListener('click', function (e) {
        if (e && e.target === askHubMask) { closeAskHub(); }
      });
      var askHubTabBtns = askHubMask.querySelectorAll('[data-askhub-tab]');
      for (var ahi = 0; ahi < askHubTabBtns.length; ahi++) {
        (function (btn) {
          btn.addEventListener('click', function () {
            showAskHubTab(btn.getAttribute('data-askhub-tab'));
          });
        })(askHubTabBtns[ahi]);
      }
    }
    window.addEventListener('message', function (e) {
      if (!e || e.origin !== window.location.origin) { return; }
      var data = e.data || {};
      if (data.type === 'kb-askhub-handoff') {
        if (!ASK_HUB_TABS[data.tab]) { return; }
        showAskHubTab(data.tab, {
          handoff: true,
          from: data.from || '',
          src: data.src || '',
          prefill: data.prefill || ''
        });
        return;
      }
      if (data.type === 'kb-askhub-close' && S.askHub && S.askHub.open) {
        closeAskHub();
      }
    });
    $('kbTabMap').addEventListener('click', function () { switchView('map'); });
    $('kbTabGraph').addEventListener('click', function () { switchView('graph'); });
    $('kbTabChat').addEventListener('click', function () { setRightMode('chat'); switchView('chat'); });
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
      if (e.key !== 'Escape') { return; }
      if (S.askHub && S.askHub.open) {
        e.preventDefault();
        closeAskHub();
        return;
      }
      if (S.sourceFull && S.sourceFull.open) {
        e.preventDefault();
        closeSourceFull();
        return;
      }
      if (mapMoreOpen) {
        e.preventDefault();
        closeMapMore();
        return;
      }
      if (S.doubao && S.doubao.open) {
        e.preventDefault();
        doubaoClose();
        return;
      }
      if (S.feyn && S.feyn.open) {
        e.preventDefault();
        closeFeynman();
        return;
      }
      if (S.anim && S.anim.open) {
        e.preventDefault();
        closeNodeAnim();
        return;
      }
      if (S.notesIndex && S.notesIndex.open) {
        e.preventDefault();
        closeNotesModal();
        return;
      }
      var selMenuEl = $('kbSelMenu');
      if (selMenuEl && !selMenuEl.classList.contains('hide')) {
        e.preventDefault();
        hideSelMenu();
        return;
      }
      if (S.nodeMenu && S.nodeMenu.open) {
        e.preventDefault();
        closeNodeMenu();
        return;
      }
      if (isFull()) { setFull(false); }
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
    bindFeynMic();
    bindDoubao();

    window.addEventListener('tbthemechange', function () {
      if (S.view === 'graph') {
        if (S.graph && S.graph.graph) { drawGraph(); }
      } else if (S.doc && S.doc.nodes && S.doc.nodes.length) {
        drawChart();
      }
    });
    window.addEventListener('resize', function () {
      if (S.nodeMenu && S.nodeMenu.open) { closeNodeMenu(); }
      hideSelMenu();
      resizeChartSoon();
      scheduleMapBar();
    });
    var mapEl = $('kbMap');
    if (mapEl) {
      mapEl.addEventListener('wheel', onChartWheel, { passive: false, capture: true });
      mapEl.addEventListener('wheel', function () {
        if (S.nodeMenu && S.nodeMenu.open) { closeNodeMenu(); }
      }, { passive: true });
      mapEl.addEventListener('contextmenu', function (e) {
        if (e && e.preventDefault) { e.preventDefault(); }
      });
    }
    if (window.ResizeObserver) {
      try {
        var ro = new ResizeObserver(function () {
          resizeChartSoon();
          scheduleMapBar();
        });
        var mapBoxEl = $('kbMapBox');
        if (mapBoxEl) { ro.observe(mapBoxEl); }
        var mapBarEl = $('kbMapBar');
        if (mapBarEl) { ro.observe(mapBarEl); }
      } catch (e) { /* 忽略 */ }
    }
  }

  /* 提问区模型切换：复用首页 /api/model/* 接口，切换全站文本模型 */
  function initKbModelSwitch() {
    var root = $('kbModelSwitch');
    if (!root) { return; }
    var btn = $('kbModelBtn');
    var pop = $('kbModelPop');
    var curEl = $('kbModelCur');
    var dotEl = $('kbModelDot');
    var listEl = $('kbModelList');
    var input = $('kbModelCustom');
    var apply = $('kbModelApply');
    var testBtn = $('kbModelTest');
    var msgEl = $('kbModelMsg');
    if (!btn || !pop || !curEl || !dotEl || !listEl || !input || !apply ||
        !testBtn || !msgEl) { return; }

    var state = null;
    var busy = false;
    var customTouched = false;

    function setMsg(text, kind) {
      msgEl.textContent = text || '';
      msgEl.className = 'model-msg' + (kind ? ' ' + kind : '');
    }

    function setBusy(on) {
      busy = !!on;
      btn.disabled = busy;
      apply.disabled = busy;
      testBtn.disabled = busy;
    }

    function isOpen() { return !pop.hasAttribute('hidden'); }

    function place() {
      // 弹层绝对定位在模型框正上方（锚定模型框），只做左右越界时的小幅修正
      pop.style.left = '0px';
      var rr = root.getBoundingClientRect();
      var vw = window.innerWidth || document.documentElement.clientWidth || 1024;
      var w = pop.offsetWidth || 320;
      var delta = 0;
      if (rr.left + w > vw - 12) { delta = (vw - 12) - (rr.left + w); }
      var minDelta = 12 - rr.left;
      if (delta < minDelta) { delta = minDelta; }
      if (delta < 0) { pop.style.left = delta + 'px'; }
    }

    function close() {
      pop.setAttribute('hidden', '');
      btn.setAttribute('aria-expanded', 'false');
    }

    function open() {
      if (isOpen()) { close(); return; }
      if (!customTouched) { input.value = ''; }
      pop.removeAttribute('hidden');
      btn.setAttribute('aria-expanded', 'true');
      place();
      if (!state) { load(); }
    }

    function request(method, url, body) {
      return fetch(url, {
        method: method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      }).then(function (resp) {
        return resp.json().catch(function () { return null; }).then(function (data) {
          if (!resp.ok || !data || data.ok === false) {
            throw new Error((data && (data.error || data.message || data.detail)) ||
              ('请求失败（' + resp.status + '）'));
          }
          return data;
        });
      }, function () {
        throw new Error('网络连接失败，请稍后再试');
      });
    }

    function paint() {
      if (!state) {
        curEl.textContent = '模型不可用';
        dotEl.classList.add('off');
        return;
      }
      curEl.textContent = state.model || '选择模型';
      if (state.ready) { dotEl.classList.remove('off'); }
      else { dotEl.classList.add('off'); }
      btn.title = '切换全站文本模型；当前：' + (state.provider_label || state.provider) +
        ' / ' + state.model;
    }

    function option(p, m) {
      var b = document.createElement('button');
      b.type = 'button';
      var on = p.id === state.provider && m.id === state.model;
      b.className = 'model-opt' + (on ? ' on' : '');
      b.disabled = !p.ready;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var main = document.createElement('span');
      main.className = 'mo-main';
      var name = document.createElement('span');
      name.className = 'mo-name';
      name.textContent = m.label || m.id;
      var id = document.createElement('span');
      id.className = 'mo-id';
      id.textContent = m.id;
      main.appendChild(name);
      main.appendChild(id);
      b.appendChild(main);
      if (m.note) {
        var tag = document.createElement('span');
        tag.className = 'mo-tag';
        tag.textContent = m.note;
        b.appendChild(tag);
      }
      b.addEventListener('click', function () { choose(p.id, m.id); });
      return b;
    }

    function render() {
      listEl.textContent = '';
      if (!state) { return; }
      (state.providers || []).forEach(function (p) {
        if (p.ready && !(p.models || []).length) { return; }
        var group = document.createElement('div');
        group.className = 'model-group';
        var head = document.createElement('div');
        head.className = 'model-group-name';
        var label = document.createElement('span');
        label.textContent = p.label;
        head.appendChild(label);
        if (!p.ready) {
          var tag = document.createElement('span');
          tag.className = 'mo-tag';
          tag.textContent = '未配置';
          head.appendChild(tag);
        }
        group.appendChild(head);
        (p.models || []).forEach(function (m) { group.appendChild(option(p, m)); });
        if (!p.ready) {
          var hint = document.createElement('div');
          hint.className = 'model-hint';
          hint.textContent = '去 .env 填 ' + p.hint;
          group.appendChild(hint);
        }
        listEl.appendChild(group);
      });
    }

    function load() {
      setBusy(true);
      setMsg('读取配置…');
      request('GET', '/api/model/state').then(function (d) {
        state = d;
        paint();
        render();
        setMsg('');
        if (isOpen()) { place(); }
      }).catch(function (e) {
        curEl.textContent = '模型读取失败';
        dotEl.classList.add('off');
        setMsg(e.message || '读取失败', 'err');
      }).then(function () { setBusy(false); });
    }

    function choose(provider, model) {
      if (busy) { return; }
      setBusy(true);
      setMsg('切换中…');
      request('POST', '/api/model/select', { provider: provider, model: model })
        .then(function (d) {
          state = d;
          paint();
          render();
          setMsg('');
          close();
        })
        .catch(function (e) { setMsg(e.message || '切换失败', 'err'); })
        .then(function () { setBusy(false); });
    }

    btn.addEventListener('click', open);
    apply.addEventListener('click', function () {
      var value = String(input.value || '').trim();
      if (!value) { setMsg('先填模型 ID', 'err'); return; }
      if (!state) { return; }
      choose(state.provider, value);
    });
    input.addEventListener('keydown', function (e) {
      customTouched = true;
      if (e.key === 'Enter') {
        e.preventDefault();
        apply.click();
      }
    });
    input.addEventListener('paste', function () { customTouched = true; });
    testBtn.addEventListener('click', function () {
      if (busy) { return; }
      setBusy(true);
      setMsg('测试中…');
      request('POST', '/api/model/test')
        .then(function (d) {
          setMsg('连接正常 · ' + d.ms + 'ms' + (d.reply ? ' · ' + d.reply : ''), 'ok');
        })
        .catch(function (e) { setMsg(e.message || '测试失败', 'err'); })
        .then(function () { setBusy(false); });
    });
    document.addEventListener('click', function (e) {
      if (isOpen() && !root.contains(e.target)) { close(); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && isOpen()) { close(); }
    });
    window.addEventListener('resize', function () {
      if (isOpen()) { place(); }
    });
    load();
  }

  function boot() {
    initVoice();
    initKbModelSwitch();
    S.askMode = readAskMode();
    syncAskModeUI();
    S.nodeFont = readNodeFont();
    var savedSideTab = readSideTab();
    S.sideTabPinned = !!savedSideTab;
    setSideTab(savedSideTab || 'upload', { skipSave: true });
    bindEvents();
    syncNodeFontUI();
    S.style = readMapStyle();
    syncStyleUI();
    S.view = 'map';
    applyPanel();
    scheduleMapBar();
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(function () { scheduleMapBar(); });
    }
    var mapBox = $('kbMapBox');
    if (mapBox) { mapBox.setAttribute('data-map-style', S.style); }
    Promise.all([api('/kb/api/status'), api('/kb/api/docs')]).then(function (res) {
      S.status = res[0] || {};
      S.docs = (res[1] && res[1].docs) || [];
      S.folders = (res[1] && res[1].folders) || [];
      if (res[1] && typeof res[1].folderMax === 'number') { S.folderMax = res[1].folderMax; }
      if (!S.sideTabPinned) {
        setSideTab((S.docs.length || S.folders.length) ? 'files' : 'upload', { skipSave: true });
      }
      renderStatus();
      renderFolders();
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
