/* 思维导图助手 ·「思维导图」页签
   幕布式大纲编辑：Enter 同级 / Shift+Enter 子级 / Tab 缩进 / Shift+Tab 提升 /
   Alt+↑↓ 移动 / 空行 Backspace 删除；导图视图可直接点选、改字、加节点、删节点。
   独立 IIFE，不碰页面里已有的「学习拆解」逻辑。 */
(function(){
'use strict';

var API = '/study-assistant/api/maps';
var NODE_MAX = 500;
var DEPTH_MAX = 10;
var TEXT_MAX = 200;
var LABEL_FULL_MAX = 10;
/* 导图纵向放不下时叶子会叠在一起：按可见叶子数自动拉高画布，
   每片叶子预留约 40px，超过上限才停（页面 / 全屏容器负责滚动）。 */
var CHART_ROW = 40;
var CHART_PAD = 60;
var CHART_MAX = 12000;
var TITLE_MAX = 80;
var DEFAULT_TITLE = '未命名导图';
var SAVE_DELAY = 800;
var DRAFT_PREFIX = 'tb_study_map_draft_';
var STYLE_KEY = 'tb_study_map_style';
var STYLE_NAMES = ['candy', 'minimal', 'blueprint', 'neon'];
var BRANCH_HUES = [262, 338, 24, 172, 210, 286, 8, 150];
var BP_COLORS = ['#67e8f9', '#7dd3fc', '#a5b4fc', '#5eead4',
                 '#93c5fd', '#c4b5fd', '#f0abfc', '#fda4af'];
var NEON_COLORS = ['#22d3ee', '#a78bfa', '#f472b6', '#fbbf24',
                   '#34d399', '#60a5fa', '#fb7185', '#c084fc'];

var S = {
  tab: 'assistant',
  mapsLoaded: false,
  mapsLoading: null,
  maps: [],
  current: null,
  index: {},
  view: 'chart',
  chart: null,
  chartTall: false,
  depthLimit: 0,
  style: 'candy',
  selId: '',
  selHighlight: -1,
  lastClick: null,
  undo: null,
  draft: null,
  dirty: false,
  saving: false,
  savePromise: null,
  editSeq: 0,
  openSeq: 0,
  saveTimer: 0,
  toastTimer: 0
};

function $(id){ return document.getElementById(id); }

function toast(msg){
  var el = $('toast');
  if(!el){ return; }
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(S.toastTimer);
  S.toastTimer = setTimeout(function(){ el.classList.remove('on'); }, 2400);
}

function tb(name, fallback){
  try{
    var value = window.TBc ? window.TBc(name) : '';
    return value || fallback;
  }catch(e){ return fallback; }
}

function shortTime(value){
  value = String(value || '');
  return value.length >= 16 ? value.slice(5, 16) : (value || '刚刚');
}

/* 统一把 HTTP / 网络错误翻成 {ok:false,message,_status}，调用处不抛异常。 */
function api(method, path, body){
  var opt = { method:method, headers:{ 'Accept':'application/json' }, credentials:'same-origin' };
  if(body !== undefined){
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  return fetch(path, opt).then(function(resp){
    return resp.text().then(function(text){
      var data = null;
      try{ data = text ? JSON.parse(text) : {}; }catch(e){ data = null; }
      if(!data || typeof data !== 'object'){
        data = { ok:false, message:'服务返回了看不懂的内容（HTTP ' + resp.status + '）' };
      }
      data._status = resp.status;
      return data;
    });
  }).catch(function(){
    return { ok:false, message:'请求失败，检查下服务还在不在', _status:0 };
  });
}

function uid(){
  var out = 'n';
  for(var i = 0; i < 16; i++){ out += Math.floor(Math.random() * 16).toString(16); }
  return out;
}

function newNode(){
  return { id:uid(), text:'', collapsed:false, children:[] };
}

/* ---------------- 索引 / 统计 ---------------- */

function rebuildIndex(){
  S.index = {};
  function walk(list, parent, depth, ancestors){
    for(var i = 0; i < list.length; i++){
      var node = list[i];
      if(!node || typeof node !== 'object'){ continue; }
      if(!Array.isArray(node.children)){ node.children = []; }
      S.index[node.id] = {
        node: node, list: list, index: i, parent: parent,
        depth: depth, ancestors: ancestors
      };
      if(node.children.length){
        walk(node.children, node, depth + 1, ancestors.concat([node]));
      }
    }
  }
  if(S.current && Array.isArray(S.current.nodes)){ walk(S.current.nodes, null, 0, []); }
}

function locate(id){ return S.index[id] || null; }

function flattenVisible(){
  var out = [];
  function walk(list, parent, depth, ancestors){
    (list || []).forEach(function(node, index){
      out.push({ node:node, list:list, index:index, parent:parent,
                 depth:depth, ancestors:ancestors });
      if(!node.collapsed){ walk(node.children, node, depth + 1, ancestors.concat([node])); }
    });
  }
  if(S.current){ walk(S.current.nodes, null, 0, []); }
  return out;
}

function countNodes(nodes){
  var total = 0;
  (function walk(list){
    (list || []).forEach(function(node){ total++; walk(node.children); });
  })(nodes);
  return total;
}

function maxDepth(nodes){
  var best = 0;
  (function walk(list, depth){
    (list || []).forEach(function(node){
      if(depth + 1 > best){ best = depth + 1; }
      walk(node.children, depth + 1);
    });
  })(nodes, 0);
  return best;
}

function subtreeHeight(node){
  var height = 1;
  (node.children || []).forEach(function(child){
    var value = 1 + subtreeHeight(child);
    if(value > height){ height = value; }
  });
  return height;
}

function updateStat(){
  var el = $('mapStat');
  if(!el || !S.current){ return; }
  el.textContent = '共 ' + countNodes(S.current.nodes) + ' 个节点 · 最深 '
    + maxDepth(S.current.nodes) + ' 层';
}

/* ---------------- 草稿 ---------------- */

function draftKey(id){ return DRAFT_PREFIX + id; }

function saveDraft(){
  if(!S.current || !S.dirty){ return; }
  try{
    localStorage.setItem(draftKey(S.current.id), JSON.stringify({
      rev: S.current.rev,
      title: S.current.title,
      nodes: S.current.nodes,
      at: Date.now()
    }));
  }catch(e){}
}

function readDraft(id){
  try{
    var raw = localStorage.getItem(draftKey(id));
    if(!raw){ return null; }
    var data = JSON.parse(raw);
    if(!data || typeof data !== 'object' || !Array.isArray(data.nodes)){ return null; }
    return data;
  }catch(e){ return null; }
}

function clearDraft(id){
  try{ if(id){ localStorage.removeItem(draftKey(id)); } }catch(e){}
}

/* ---------------- 保存状态 / 自动保存 ---------------- */

function setSaveState(kind, text){
  var el = $('mapSaveState');
  if(el){
    el.className = 'map-save' + (kind ? ' ' + kind : '');
    el.textContent = text || '';
  }
  var retry = $('mapRetryBtn');
  if(retry){ retry.hidden = kind !== 'err'; }
}

function markDirty(keepUndo){
  if(!S.current){ return; }
  /* 删除后保留一次撤销；之后任何其他编辑都让撤销快照失效，避免回退误伤。 */
  if(!keepUndo && S.undo){
    S.undo = null;
    syncUndoBtn();
  }
  S.dirty = true;
  S.editSeq++;
  setSaveState('', '未保存');
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(function(){ saveNow(); }, SAVE_DELAY);
}

function scheduleSave(){
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(function(){ saveNow(); }, SAVE_DELAY);
}

/* 单飞保存：同一时刻只有一个 PATCH；成功后只回写 rev / updatedAt / nodeCount，
   不整体替换本地 nodes，避免打断正在输入的光标。返回 Promise<boolean>。 */
function saveNow(){
  if(!S.current){ return Promise.resolve(true); }
  if(S.saving){ return S.savePromise || Promise.resolve(true); }
  if(!S.dirty){ return Promise.resolve(true); }

  clearTimeout(S.saveTimer);
  var map = S.current;
  var id = map.id;
  var seq = S.editSeq;
  var title = String(map.title || '').replace(/\s+/g, ' ').trim() || DEFAULT_TITLE;
  var nodes = JSON.parse(JSON.stringify(map.nodes));
  var patch = { title:title, nodes:nodes };
  if(map.rev){ patch.rev = map.rev; }

  S.saving = true;
  setSaveState('', '保存中…');
  var promise = api('PATCH', API + '/' + encodeURIComponent(id), { patch:patch })
    .then(function(data){
      S.saving = false;
      S.savePromise = null;

      if(!S.current || String(S.current.id) !== String(id)){
        /* 文档已经切走：这次保存本身成功即可，不动新文档的界面。 */
        return !!data.ok;
      }

      if(data.ok && data.item){
        S.current.rev = data.item.rev;
        S.current.updatedAt = data.item.updatedAt;
        S.current.nodeCount = data.item.nodeCount;
        var titleInput = $('mapTitle');
        if(titleInput && document.activeElement !== titleInput){
          S.current.title = data.item.title;
          titleInput.value = data.item.title;
        }
        updateSummary(data.item);
        if(S.editSeq === seq){
          S.dirty = false;
          clearDraft(id);
          setSaveState('ok', '已保存 · ' + shortTime(data.item.updatedAt));
        }else{
          setSaveState('', '未保存');
          scheduleSave();
        }
        /* 保存成功只更新 rev / 时间；本地内容已经是最新的，再重绘一次会让
           正在播放的结构动画被打断，反而可能留下旧连线。 */
        return true;
      }

      if(data.conflict && data.item){
        saveDraft();
        setSaveState('err', '有冲突');
        var take = false;
        try{
          take = window.confirm('这份导图在别处被修改过。\n\n确定 = 用你当前的版本覆盖服务端；\n取消 = 丢弃当前改动，加载最新版。');
        }catch(e){ take = false; }
        if(take){
          S.current.rev = data.item.rev;
          S.dirty = true;
          S.editSeq++;
          return saveNow();
        }
        adoptItem(data.item);
        clearDraft(id);
        toast('已加载服务端的最新版本');
        return true;
      }

      S.dirty = true;
      saveDraft();
      setSaveState('err', '保存失败');
      toast(data.message || '保存失败，稍后重试');
      return false;
    });
  S.savePromise = promise;
  return promise;
}

/* 切文档 / 切页签前把未保存内容写完；保存失败就不硬循环。 */
function flushSave(){
  var tries = 0;
  function step(){
    if(!S.current){ return Promise.resolve(true); }
    if(S.saving){
      return (S.savePromise || Promise.resolve(true)).then(function(){ return step(); });
    }
    if(!S.dirty){ return Promise.resolve(true); }
    if(++tries > 2){ return Promise.resolve(false); }
    var doc = S.current;
    return saveNow().then(function(ok){
      if(S.current !== doc){ return true; }
      if(!ok){ return false; }
      return step();
    });
  }
  return step();
}

/* ---------------- 文档列表 ---------------- */

function cmpSummary(a, b){
  var x = String(a.updatedAt || '');
  var y = String(b.updatedAt || '');
  if(x !== y){ return x < y ? 1 : -1; }
  if(String(a.id) === String(b.id)){ return 0; }
  return String(a.id) < String(b.id) ? 1 : -1;
}

function updateSummary(item){
  if(!item){ return; }
  var summary = {
    id:item.id, title:item.title, nodeCount:item.nodeCount,
    updatedAt:item.updatedAt, createdAt:item.createdAt
  };
  var found = false;
  for(var i = 0; i < S.maps.length; i++){
    if(String(S.maps[i].id) === String(item.id)){ S.maps[i] = summary; found = true; break; }
  }
  if(!found){ S.maps.push(summary); }
  S.maps.sort(cmpSummary);
  renderMapList();
  renderPicker();
}

function renderMapList(){
  var host = $('mapList');
  if(!host){ return; }
  host.textContent = '';
  S.maps.forEach(function(item){
    var row = document.createElement('div');
    row.className = 'maps-item'
      + (S.current && String(S.current.id) === String(item.id) ? ' is-on' : '');

    var open = document.createElement('button');
    open.type = 'button';
    open.className = 'maps-open';

    var title = document.createElement('span');
    title.className = 'maps-item-t';
    title.textContent = item.title || DEFAULT_TITLE;

    var meta = document.createElement('span');
    meta.className = 'maps-item-m';
    meta.textContent = (item.nodeCount || 0) + ' 个节点 · ' + shortTime(item.updatedAt);

    open.appendChild(title);
    open.appendChild(meta);
    open.addEventListener('click', function(){ openMap(item.id); });

    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'maps-del';
    del.textContent = '×';
    del.title = '删除这张导图';
    del.setAttribute('aria-label', '删除 ' + (item.title || DEFAULT_TITLE));
    del.addEventListener('click', function(e){
      e.stopPropagation();
      deleteMap(item.id);
    });

    row.appendChild(open);
    row.appendChild(del);
    host.appendChild(row);
  });
}

function renderPicker(){
  var select = $('mapPicker');
  if(!select){ return; }
  select.textContent = '';
  if(!S.maps.length){
    var blank = document.createElement('option');
    blank.value = '';
    blank.textContent = '还没有导图';
    select.appendChild(blank);
    select.disabled = true;
    return;
  }
  select.disabled = false;
  S.maps.forEach(function(item){
    var option = document.createElement('option');
    option.value = String(item.id);
    option.textContent = item.title || DEFAULT_TITLE;
    if(S.current && String(S.current.id) === String(item.id)){ option.selected = true; }
    select.appendChild(option);
  });
}

function loadMaps(){
  if(S.mapsLoading){ return S.mapsLoading; }
  var errBox = $('mapListErr');
  if(errBox){ errBox.hidden = true; }
  S.mapsLoading = api('GET', API).then(function(data){
    S.mapsLoading = null;
    if(!data.ok){
      if(errBox){
        errBox.hidden = false;
        var msg = $('mapListErrMsg');
        if(msg){ msg.textContent = data.message || '列表加载失败'; }
      }
      toast(data.message || '导图列表加载失败');
      return false;
    }
    S.maps = Array.isArray(data.items) ? data.items : [];
    S.maps.sort(cmpSummary);
    S.mapsLoaded = true;
    renderMapList();
    renderPicker();
    return true;
  });
  return S.mapsLoading;
}

function showEmpty(){
  closeChartMenu();
  closeExportMenu();
  clearTempDraft();
  S.current = null;
  S.dirty = false;
  S.selId = '';
  S.undo = null;
  S.lastClick = null;
  S.selHighlight = -1;
  syncNodeBar();
  if(S.chart){ S.chart.dispose(); S.chart = null; }
  var toolbar = $('mapToolbar');
  if(toolbar){ toolbar.hidden = true; }
  var editor = $('mapEditor');
  if(editor){ editor.hidden = true; }
  var empty = $('mapEmpty');
  if(empty){ empty.hidden = false; }
  var stat = $('mapStat');
  if(stat){ stat.textContent = ''; }
  setSaveState('', '');
  renderMapList();
  renderPicker();
  syncUrl('');
}

function showEditor(){
  var toolbar = $('mapToolbar');
  if(toolbar){ toolbar.hidden = false; }
  var empty = $('mapEmpty');
  if(empty){ empty.hidden = true; }
  var editor = $('mapEditor');
  if(editor){ editor.hidden = false; }
}

function adoptItem(item){
  if(!item){ return; }
  closeInlineEditor();
  closeChartMenu();
  closeExportMenu();
  clearTempDraft();
  if(S.chart){ S.chart.dispose(); S.chart = null; }
  var nodes = Array.isArray(item.nodes) && item.nodes.length ? item.nodes : [newNode()];
  S.current = {
    id:item.id,
    title:item.title || DEFAULT_TITLE,
    nodes:nodes,
    rev:item.rev || 1,
    updatedAt:item.updatedAt || '',
    createdAt:item.createdAt || '',
    nodeCount:item.nodeCount || 0
  };
  S.dirty = false;
  S.editSeq = 0;
  S.selId = '';
  S.undo = null;
  S.lastClick = null;
  var titleInput = $('mapTitle');
  if(titleInput){ titleInput.value = S.current.title; }
  showEditor();
  setSaveState('ok', '已保存 · ' + shortTime(S.current.updatedAt));
  rebuildIndex();
  renderOutline();
  setView(S.view === 'chart' ? 'chart' : 'outline');
  renderMapList();
  renderPicker();
  syncUrl(S.current.id);
}

function createMap(seed){
  /* seed 由 AI 生成流程传入；有 title / nodes 才当作预填内容，普通点击仍然新建空白导图。 */
  var preset = null;
  if(seed && typeof seed === 'object' && (seed.title || seed.nodes)){
    preset = { title: seed.title || '', nodes: seed.nodes };
  }
  return flushSave().then(function(){
    return api('POST', API, preset || {});
  }).then(function(data){
    if(!data.ok){
      toast(data.message || (preset ? 'AI 导图保存失败' : '新建失败'));
      return false;
    }
    var item = data.item;
    S.maps.push({
      id:item.id, title:item.title, nodeCount:item.nodeCount,
      updatedAt:item.updatedAt, createdAt:item.createdAt
    });
    S.maps.sort(cmpSummary);
    adoptItem(item);
    toast(preset ? 'AI 导图已生成，可以继续编辑了' : '新建了一张导图，先写个标题吧');
    if(!preset){
      setTimeout(function(){
        var input = $('mapTitle');
        if(input){ input.focus(); input.select(); }
      }, 60);
    }
    return true;
  });
}

function openMap(id, opts){
  opts = opts || {};
  id = String(id || '');
  if(!id){ return Promise.resolve(); }
  if(S.current && String(S.current.id) === id && !opts.force){
    renderMapList();
    renderPicker();
    syncUrl(id);
    return Promise.resolve();
  }
  var seq = ++S.openSeq;
  return flushSave().then(function(){
    return api('GET', API + '/' + encodeURIComponent(id));
  }).then(function(data){
    if(seq !== S.openSeq){ return; }
    if(!data.ok){
      if(data._status === 404){
        toast('这张导图不存在或已被删除');
        clearDraft(id);
        S.maps = S.maps.filter(function(m){ return String(m.id) !== id; });
        var wasCurrent = S.current && String(S.current.id) === id;
        if(wasCurrent){ S.current = null; S.dirty = false; }
        renderMapList();
        renderPicker();
        if(!S.current && S.maps.length){
          openMap(S.maps[0].id, { force:true });
        }else if(!S.current){
          showEmpty();
        }
      }else{
        toast(data.message || '打开导图失败');
      }
      return;
    }
    var item = data.item;
    if(S.current && String(S.current.id) === String(item.id) && S.dirty && !opts.force){
      return;
    }
    adoptItem(item);

    var draft = readDraft(item.id);
    if(draft){
      var restore = false;
      try{
        restore = window.confirm('这张导图有上次没保存完的草稿，恢复吗？');
      }catch(e){ restore = false; }
      if(restore){
        if(draft.title){
          S.current.title = String(draft.title).replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX)
            || DEFAULT_TITLE;
        }
        if(draft.nodes.length){ S.current.nodes = draft.nodes; }
        var titleInput = $('mapTitle');
        if(titleInput){ titleInput.value = S.current.title; }
        S.dirty = true;
        S.editSeq = 1;
        S.selId = '';
        rebuildIndex();
        renderOutline();
        setView(S.view === 'chart' ? 'chart' : 'outline');
        setSaveState('', '未保存（草稿）');
        scheduleSave();
      }else{
        clearDraft(item.id);
      }
    }
  });
}

function deleteMap(id){
  var target = null;
  for(var i = 0; i < S.maps.length; i++){
    if(String(S.maps[i].id) === String(id)){ target = S.maps[i]; break; }
  }
  var name = target ? (target.title || DEFAULT_TITLE) : '这张导图';
  var yes = false;
  try{ yes = window.confirm('删除「' + name + '」？删了就找不回来了。'); }catch(e){ yes = false; }
  if(!yes){ return; }

  api('DELETE', API + '/' + encodeURIComponent(id)).then(function(data){
    if(!data.ok && data._status !== 404){ toast(data.message || '删除失败'); return; }
    clearDraft(id);
    if(S.current && String(S.current.id) === String(id)){
      clearTempDraft();
      S.current = null;
      S.dirty = false;
      if(S.chart){ S.chart.dispose(); S.chart = null; }
    }
    S.maps = S.maps.filter(function(m){ return String(m.id) !== String(id); });
    renderMapList();
    renderPicker();
    if(S.maps.length){
      openMap(S.maps[0].id, { force:true });
    }else{
      showEmpty();
    }
    toast('已删除');
  });
}

function ensureMaps(mapId){
  var ready = S.mapsLoaded ? Promise.resolve(true) : loadMaps();
  return ready.then(function(){
    if(mapId){ return openMap(mapId, { force:true }); }
    if(!S.current && S.maps.length){ return openMap(S.maps[0].id, { force:true }); }
    if(!S.current){ showEmpty(); }
  });
}

/* ---------------- 大纲 ---------------- */

function autoGrow(el){
  el.style.height = 'auto';
  el.style.height = Math.max(31, el.scrollHeight || 31) + 'px';
}

function growAll(){
  var host = $('mapOutline');
  if(!host){ return; }
  Array.prototype.forEach.call(host.querySelectorAll('textarea'), autoGrow);
}

function focusNode(id){
  var el = $('map-node-' + id);
  if(!el){ return false; }
  el.focus();
  try{
    var end = el.value.length;
    el.setSelectionRange(end, end);
  }catch(e){}
  autoGrow(el);
  if(el.parentNode){ el.parentNode.classList.add('is-focus'); }
  return true;
}

function makeBtn(label, title, cls){
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'outline-btn' + (cls ? ' ' + cls : '');
  btn.textContent = label;
  btn.title = title;
  return btn;
}

function makeRow(info){
  var row = document.createElement('div');
  row.className = 'outline-row';
  row.style.setProperty('--depth', String(info.depth));
  row.setAttribute('data-id', info.node.id);

  var indent = document.createElement('span');
  indent.className = 'outline-indent';
  row.appendChild(indent);

  var hasKids = !!(info.node.children && info.node.children.length);
  var caret = document.createElement('button');
  caret.type = 'button';
  caret.className = 'outline-caret' + (hasKids ? '' : ' leaf');
  caret.textContent = info.node.collapsed ? '▸' : '▾';
  caret.title = hasKids ? (info.node.collapsed ? '展开子节点' : '折叠子节点') : '';
  if(!hasKids){ caret.tabIndex = -1; caret.setAttribute('aria-hidden', 'true'); }
  caret.addEventListener('click', function(e){
    e.preventDefault();
    toggleCollapse(info.node.id);
  });
  row.appendChild(caret);

  var grip = document.createElement('span');
  grip.className = 'outline-grip';
  grip.textContent = '⠿';
  grip.title = '拖动调整位置';
  grip.setAttribute('draggable', 'true');
  row.appendChild(grip);

  var bullet = document.createElement('span');
  bullet.className = 'outline-bullet';
  row.appendChild(bullet);

  var input = document.createElement('textarea');
  input.className = 'outline-text';
  input.rows = 1;
  input.id = 'map-node-' + info.node.id;
  input.value = info.node.text || '';
  input.maxLength = TEXT_MAX;
  input.placeholder = '写点什么…';
  input.setAttribute('aria-label', '节点内容');
  input.addEventListener('input', function(){
    var cur = locate(info.node.id);
    if(!cur){ return; }
    cur.node.text = input.value;
    autoGrow(input);
    markDirty();
  });
  input.addEventListener('focus', function(){ row.classList.add('is-focus'); });
  input.addEventListener('blur', function(){ row.classList.remove('is-focus'); });
  input.addEventListener('keydown', function(e){ onNodeKey(e, info.node.id); });
  row.appendChild(input);

  var acts = document.createElement('span');
  acts.className = 'outline-acts';

  var up = makeBtn('↑', '上移同级（Alt+↑）');
  up.disabled = info.index === 0;
  up.addEventListener('click', function(){ moveSibling(info.node.id, -1); });

  var down = makeBtn('↓', '下移同级（Alt+↓）');
  down.disabled = info.index >= info.list.length - 1;
  down.addEventListener('click', function(){ moveSibling(info.node.id, 1); });

  var indentBtn = makeBtn('→', '缩进（Tab）');
  indentBtn.disabled = info.index === 0;
  indentBtn.addEventListener('click', function(){ indentNode(info.node.id); });

  var outdentBtn = makeBtn('←', '提升（Shift+Tab）');
  outdentBtn.disabled = !info.parent;
  outdentBtn.addEventListener('click', function(){ outdentNode(info.node.id); });

  var addSibBtn = makeBtn('＋', '添加同级节点（Enter）');
  addSibBtn.addEventListener('click', function(){ addSibling(info.node.id); });

  var addBtn = makeBtn('↳', '添加子节点（Shift+Enter）');
  addBtn.addEventListener('click', function(){ addChild(info.node.id); });

  var delBtn = makeBtn('×', '删除这个节点（空行按 Backspace）', 'danger');
  delBtn.addEventListener('click', function(){ deleteNode(info.node.id); });

  [up, down, indentBtn, outdentBtn, addSibBtn, addBtn, delBtn].forEach(function(btn){
    acts.appendChild(btn);
  });
  row.appendChild(acts);

  attachDrag(row, grip, info.node.id);
  return row;
}

function renderOutline(){
  var host = $('mapOutline');
  if(!host || !S.current){ return; }
  host.textContent = '';
  rebuildIndex();
  flattenVisible().forEach(function(info){ host.appendChild(makeRow(info)); });
  Array.prototype.forEach.call(host.querySelectorAll('textarea'), autoGrow);
  updateStat();
}

function toggleCollapse(id){
  var info = locate(id);
  if(!info || !info.node.children || !info.node.children.length){ return; }
  info.node.collapsed = !info.node.collapsed;
  if(info.node.collapsed && S.selId && String(S.selId) !== String(id)){
    /* 折叠后被选中的子孙看不见了，选中状态挪到折叠节点本身。 */
    var sel = locate(S.selId);
    var hidden = sel && sel.ancestors.some(function(anc){ return String(anc.id) === String(id); });
    if(hidden){ S.selId = id; }
  }
  markDirty();
  if(S.view === 'chart'){
    renderChart(true);
    syncNodeBar();
  }else{
    renderOutline();
  }
}

function canAdd(){
  return S.current && countNodes(S.current.nodes) < NODE_MAX;
}

/* 结构改动后统一刷新：大纲模式聚焦文本框；导图模式重绘并选中目标节点。 */
function refreshAfterEdit(focusId){
  renderOutline();
  if(!S.current){ return; }
  /* 「只看两层」时新增的深层节点会落在隐藏层，自动回到全部展开，
     避免出现「加了节点却看不见」。这只改视图，不写库。 */
  if(focusId && S.depthLimit){
    var focusInfo = locate(focusId);
    if(focusInfo && focusInfo.depth >= S.depthLimit){
      S.depthLimit = 0;
      syncDepthUI();
    }
  }
  if(S.view === 'chart'){
    var target = focusId || '';
    if(!target){
      var first = flattenVisible()[0];
      target = first ? first.node.id : '';
    }
    S.selId = target;
    /* 增删 / 移动 / 折叠后整张图重画，清掉可能残留的旧连线。 */
    renderChart(true);
    syncNodeBar();
    if(target){
      setTimeout(function(){ chartSelect(target); }, 60);
    }
  }else if(focusId){
    focusNode(focusId);
  }
}

function addSibling(id){
  var info = locate(id);
  if(!info){ return; }
  if(!canAdd()){ toast('节点太多了，最多 ' + NODE_MAX + ' 个'); return; }
  var node = newNode();
  info.list.splice(info.index + 1, 0, node);
  markDirty();
  refreshAfterEdit(node.id);
}

function addChild(id){
  var info = locate(id);
  if(!info){ return; }
  if(info.depth + 1 > DEPTH_MAX - 1){ toast('最多 ' + DEPTH_MAX + ' 层，不能再往下加了'); return; }
  if(!canAdd()){ toast('节点太多了，最多 ' + NODE_MAX + ' 个'); return; }
  var node = newNode();
  info.node.children.push(node);
  info.node.collapsed = false;
  markDirty();
  refreshAfterEdit(node.id);
}

function indentNode(id){
  var info = locate(id);
  if(!info || info.index === 0){ return; }
  if(info.depth + subtreeHeight(info.node) + 1 > DEPTH_MAX){
    toast('层级太深了，最多 ' + DEPTH_MAX + ' 层');
    return;
  }
  var prev = info.list[info.index - 1];
  if(!Array.isArray(prev.children)){ prev.children = []; }
  info.list.splice(info.index, 1);
  prev.children.push(info.node);
  prev.collapsed = false;
  markDirty();
  refreshAfterEdit(id);
}

function outdentNode(id){
  var info = locate(id);
  if(!info || !info.parent){ return; }
  var parentInfo = locate(info.parent.id);
  if(!parentInfo){ return; }
  info.list.splice(info.index, 1);
  parentInfo.list.splice(parentInfo.index + 1, 0, info.node);
  markDirty();
  refreshAfterEdit(id);
}

function moveSibling(id, delta){
  var info = locate(id);
  if(!info){ return; }
  var to = info.index + delta;
  if(to < 0 || to >= info.list.length){ return; }
  var node = info.list.splice(info.index, 1)[0];
  info.list.splice(to, 0, node);
  markDirty();
  refreshAfterEdit(id);
}

/* 返回是否真的删掉了节点：唯一一条空根节点会保留，便于右键后不误报提示。 */
function deleteNode(id){
  var info = locate(id);
  if(!info){ return false; }
  var flat = flattenVisible();
  var pos = -1;
  for(var i = 0; i < flat.length; i++){
    if(flat[i].node.id === id){ pos = i; break; }
  }
  var fallback = '';
  if(pos > 0){ fallback = flat[pos - 1].node.id; }
  else if(pos >= 0 && pos + 1 < flat.length){ fallback = flat[pos + 1].node.id; }

  var kids = info.node.children || [];
  if(info.list === S.current.nodes && S.current.nodes.length === 1 && !kids.length
      && !info.node.text){
    /* 唯一一条空根节点：删了还得补一条空的，干脆不动。 */
    refreshAfterEdit(id);
    return false;
  }
  /* 删除前留一份整棵树的快照，供「撤销」恢复。 */
  try{ S.undo = { nodes: JSON.parse(JSON.stringify(S.current.nodes)), selId: id }; }catch(e){ S.undo = null; }
  var rest = info.list.slice(info.index + 1);
  info.list.length = info.index;
  kids.forEach(function(kid){ info.list.push(kid); });
  rest.forEach(function(kid){ info.list.push(kid); });
  if(!S.current.nodes.length){ S.current.nodes.push(newNode()); }

  markDirty(true);
  refreshAfterEdit(fallback);
  syncUndoBtn();
  return true;
}

/* 撤销上一次删除：恢复删除前的整棵树，并重新选中被删节点。 */
function undoDelete(){
  if(!S.current || !S.undo){ return false; }
  var snap = S.undo;
  S.undo = null;
  closeInlineEditor();
  closeChartMenu();
  S.current.nodes = snap.nodes;
  rebuildIndex();
  var target = locate(snap.selId) ? snap.selId : '';
  S.selId = target;
  markDirty();
  renderOutline();
  if(S.view === 'chart'){
    renderChart(true);
    syncNodeBar();
    if(target){ setTimeout(function(){ chartSelect(target); }, 60); }
  }else if(target){
    setTimeout(function(){ focusNode(target); }, 20);
  }
  syncUndoBtn();
  toast('已撤销删除');
  return true;
}

function syncUndoBtn(){
  var btn = $('mapUndoBtn');
  if(!btn){ return; }
  btn.disabled = !(S.current && S.undo);
}

function moveNode(dragId, targetId, zone){
  var from = locate(dragId);
  var to = locate(targetId);
  if(!from || !to || String(dragId) === String(targetId)){ return; }
  var insideSelf = to.ancestors.some(function(anc){ return anc.id === dragId; });
  if(insideSelf){ toast('不能把节点拖进它自己的子节点里'); return; }

  var newDepth = zone === 'inside' ? to.depth + 1 : to.depth;
  if(newDepth + subtreeHeight(from.node) > DEPTH_MAX){
    toast('层级太深了，最多 ' + DEPTH_MAX + ' 层');
    return;
  }

  var sourceList = from.list;
  var sourceIndex = from.index;
  var moving = from.node;
  sourceList.splice(sourceIndex, 1);

  rebuildIndex();
  var target = locate(targetId);
  if(!target){
    sourceList.splice(sourceIndex, 0, moving);
    renderOutline();
    return;
  }
  if(zone === 'inside'){
    target.node.children.push(moving);
    target.node.collapsed = false;
  }else{
    var at = zone === 'before' ? target.index : target.index + 1;
    target.list.splice(at, 0, moving);
  }
  markDirty();
  refreshAfterEdit(dragId);
}

function onNodeKey(e, id){
  if(e.isComposing || e.keyCode === 229){ return; }
  var key = e.key;
  if(key === 'Enter'){
    e.preventDefault();
    if(e.shiftKey){ addChild(id); }else{ addSibling(id); }
    return;
  }
  if(key === 'Tab'){
    e.preventDefault();
    if(e.shiftKey){ outdentNode(id); }else{ indentNode(id); }
    return;
  }
  if(e.altKey && (key === 'ArrowUp' || key === 'ArrowDown')){
    e.preventDefault();
    moveSibling(id, key === 'ArrowUp' ? -1 : 1);
    return;
  }
  if(key === 'Backspace'){
    var info = locate(id);
    if(!info || info.node.text !== ''){ return; }
    var el = $('map-node-' + id);
    if(el && el.selectionStart === 0 && el.selectionEnd === 0 && !e.ctrlKey && !e.metaKey){
      e.preventDefault();
      deleteNode(id);
    }
  }
}

function addRoot(){
  if(!S.current){ return; }
  if(!canAdd()){ toast('节点太多了，最多 ' + NODE_MAX + ' 个'); return; }
  var node = newNode();
  S.current.nodes.push(node);
  markDirty();
  refreshAfterEdit(node.id);
}

/* ---------------- 拖拽 ---------------- */

function dropZone(e, row){
  var rect = row.getBoundingClientRect();
  var ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
  if(ratio < 0.28){ return 'before'; }
  if(ratio > 0.72){ return 'after'; }
  return 'inside';
}

function clearDropMarks(){
  var host = $('mapOutline');
  if(!host){ return; }
  Array.prototype.forEach.call(host.querySelectorAll('.outline-row'), function(row){
    row.classList.remove('drop-before', 'drop-after', 'drop-inside');
  });
}

function attachDrag(row, grip, id){
  grip.addEventListener('dragstart', function(e){
    if(!e.dataTransfer){ return; }
    S.drag = { id:id, zone:'', target:'' };
    try{
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', id);
    }catch(err){}
    row.classList.add('is-dragging');
  });

  grip.addEventListener('dragend', function(){
    S.drag = null;
    clearDropMarks();
    row.classList.remove('is-dragging');
  });

  row.addEventListener('dragover', function(e){
    if(!S.drag || String(S.drag.id) === String(id)){ return; }
    e.preventDefault();
    if(e.dataTransfer){ e.dataTransfer.dropEffect = 'move'; }
    var zone = dropZone(e, row);
    if(S.drag.zone !== zone || String(S.drag.target) !== String(id)){
      S.drag.zone = zone;
      S.drag.target = id;
      clearDropMarks();
      row.classList.add('drop-' + zone);
    }
  });

  row.addEventListener('dragleave', function(e){
    if(e.relatedTarget && row.contains(e.relatedTarget)){ return; }
    row.classList.remove('drop-before', 'drop-after', 'drop-inside');
  });

  row.addEventListener('drop', function(e){
    if(!S.drag){ return; }
    e.preventDefault();
    var dragId = S.drag.id;
    var zone = dropZone(e, row);
    S.drag = null;
    clearDropMarks();
    var host = $('mapOutline');
    if(host){
      Array.prototype.forEach.call(host.querySelectorAll('.outline-row'), function(r){
        r.classList.remove('is-dragging');
      });
    }
    if(dragId && String(dragId) !== String(id)){ moveNode(dragId, id, zone); }
  });
}

/* ---------------- 导图视图 ---------------- */

function isDarkTheme(){
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function hsl(h, s, l, a){
  return 'hsla(' + h + ',' + s + '%,' + l + '%,' + (a == null ? 1 : a) + ')';
}

function readMapStyle(){
  try{
    var value = localStorage.getItem(STYLE_KEY);
    return STYLE_NAMES.indexOf(value) >= 0 ? value : 'candy';
  }catch(e){ return 'candy'; }
}

function saveMapStyle(name){
  try{ localStorage.setItem(STYLE_KEY, name); }catch(e){}
}

function assign(target){
  for(var i = 1; i < arguments.length; i++){
    var src = arguments[i];
    if(!src){ continue; }
    for(var key in src){
      if(Object.prototype.hasOwnProperty.call(src, key)){ target[key] = src[key]; }
    }
  }
  return target;
}

/* 四套样式只影响导图视图；节点颜色按第一层分支分组，子孙继承同一条分支色。 */
function styleConfig(){
  var dark = isDarkTheme();
  var ink = tb('--tb-ink', '#e8edf7');
  var muted = tb('--tb-muted', '#94a3b8');
  var field = tb('--tb-field', '#111827');
  var tipBg = tb('--tb-tip-bg', '#1e293b');
  var tipLine = tb('--tb-tip-line', '#334155');
  var family = '"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif';

  if(S.style === 'minimal'){
    var lineColor = dark ? 'rgba(148,163,184,.5)' : 'rgba(120,132,178,.5)';
    var dotColor = dark ? '#94a3b8' : '#64748b';
    return {
      family: family, curveness: .3,
      tooltipBg: tipBg, tooltipLine: tipLine, tooltipInk: ink,
      emphasisInk: dark ? '#f1f5ff' : '#0f172a',
      selectColor: dark ? '#cbd5e1' : '#475569',
      branch: function(){ return dotColor; },
      labelColor: function(depth){ return depth <= 1 ? ink : muted; },
      edge: function(){
        return { color: lineColor, width: 1.2, opacity: 1, curveness: 0 };
      },
      label: function(depth, isLeaf, color){
        return { position: 'right', align: 'left',
                 verticalAlign: 'middle', distance: 0,
                 fontSize: depth <= 1 ? 13.5 : 12.3,
                 fontWeight: depth <= 1 ? 600 : 400,
                 backgroundColor: dark ? '#0a0f1e' : field, borderColor: color, borderWidth: 1,
                 borderRadius: 6, padding: [4, 9] };
      }
    };
  }

  if(S.style === 'blueprint'){
    var bp = function(i){ return BP_COLORS[i % BP_COLORS.length]; };
    return {
      family: 'Consolas,"Courier New",monospace',
      curveness: .2,
      tooltipBg: '#07172c', tooltipLine: 'rgba(103,232,249,.35)', tooltipInk: '#dbeafe',
      emphasisInk: '#f0fdff',
      selectColor: '#67e8f9',
      branch: bp,
      labelColor: function(depth, i){
        return depth <= 1 ? bp(i) : '#9cc7e8';
      },
      edge: function(color, depth){
        return { color: color || '#67e8f9', width: depth <= 1 ? 1.5 : 1.1,
                 opacity: .55, type: 'dashed', curveness: .2 };
      },
      label: function(depth, isLeaf, color){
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

  if(S.style === 'neon'){
    var neon = function(i){ return NEON_COLORS[i % NEON_COLORS.length]; };
    return {
      family: family, curveness: .38,
      tooltipBg: '#080d19', tooltipLine: 'rgba(34,211,238,.4)', tooltipInk: '#dbeafe',
      emphasisInk: '#f0fdff',
      selectColor: '#22d3ee',
      branch: neon,
      labelColor: function(depth, i){ return depth <= 1 ? neon(i) : '#cbd5e1'; },
      edge: function(color, depth){
        return { color: color, width: depth <= 1 ? 2 : 1.5, opacity: .9,
                 curveness: .38, shadowBlur: 6, shadowColor: color };
      },
      label: function(depth, isLeaf, color){
        var out = { position: 'right', align: 'left',
                    verticalAlign: 'middle', distance: 0,
                    fontSize: depth <= 1 ? 14 : 12.2,
                    fontWeight: depth <= 1 ? 700 : 400,
                    backgroundColor: '#070b16', borderColor: color, borderWidth: 1,
                    borderRadius: 7, padding: [4, 10] };
        if(depth <= 1){ out.textShadowColor = 'rgba(34,211,238,.45)'; out.textShadowBlur = 10; }
        return out;
      }
    };
  }

  /* candy：默认，按分支给 8 种糖果色；连线统一成淡蓝灰直角折线，像幕布。 */
  var candyDot = function(i){ return hsl(BRANCH_HUES[i % 8], dark ? 78 : 70, dark ? 66 : 56); };
  var candyText = function(i){ return hsl(BRANCH_HUES[i % 8], dark ? 82 : 64, dark ? 80 : 36); };
  var candyLine = dark ? 'rgba(148,163,184,.5)' : 'rgba(122,136,180,.55)';
  return {
    family: family, curveness: 0,
    tooltipBg: tipBg, tooltipLine: tipLine, tooltipInk: ink,
    emphasisInk: dark ? '#f1f5ff' : '#0f172a',
    selectColor: dark ? '#fde68a' : '#7c3aed',
    branch: candyDot,
    labelColor: function(depth, i){
      return depth <= 1 ? candyText(i) : (depth === 2 ? ink : muted);
    },
    edge: function(){
      return { color: candyLine, width: 1.3, opacity: 1, curveness: 0 };
    },
    label: function(depth, isLeaf, color){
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

/* 胶囊不设固定宽度，直接随文字伸缩；只有超出所在列宽时才截断加省略号，
   这样短词是小格子、长词自动变宽，文字左右留白一致，看起来居中。 */
function fitLabelText(text, max){
  text = String(text || '');
  if(!text){ return ' '; }
  var budget = Math.max(24, max || 200);
  var i, ch, cw, width = 0;
  for(i = 0; i < text.length; i++){
    width += /[⺀-￿]/.test(text.charAt(i)) ? 13.8 : 7.6;
  }
  if(width <= budget){ return text; }
  var out = '';
  width = 0;
  for(i = 0; i < text.length; i++){
    ch = text.charAt(i);
    cw = /[⺀-￿]/.test(ch) ? 13.8 : 7.6;
    if(width + cw > budget - 9){ break; }
    out += ch;
    width += cw;
  }
  return (out || '') + '…';
}

/* 画图时真正会展开的孩子：折叠节点不展开；「只看两层」把更深的一层当叶子。 */
function visibleChildren(node, level, limit){
  if(!node || node.collapsed){ return []; }
  var kids = node.children;
  if(!kids || !kids.length){ return []; }
  if(limit && level + 1 >= limit){ return []; }
  return kids;
}

function chartItem(node, depth, level, branchIndex, cfg, childMode, maxLabel, leafMax, maxDepth, limit){
  var children = visibleChildren(node, level, limit);
  var isLeaf = !children.length;
  var color = cfg.branch(branchIndex);
  var text = node.text || '';
  /* 只有最深一列的叶子可以放宽到右留白；中间列的叶子若也放宽，
     会伸进下一列，和那边的节点框叠在一起。 */
  var labelLimit = (isLeaf && depth >= maxDepth ? (leafMax || maxLabel) : maxLabel) || 200;
  /* 10 个字以内完整显示；更长的仍按当前列宽截断，超出部分用省略号。 */
  var shown = !text ? ' ' : (text.length <= LABEL_FULL_MAX ? text : fitLabelText(text, labelLimit));
  var label = cfg.label(depth, isLeaf, color);
  label.formatter = function(){ return shown; };
  var item = {
    name: text,
    rawId: node.id,
    label: assign(label, {
      color: cfg.labelColor(depth, branchIndex)
    }),
    lineStyle: cfg.edge(color, depth)
  };
  if(children.length){
    item.children = children.map(function(child, index){
      return chartItem(child, depth + 1, level + 1,
                       childMode === 'bySibling' ? index : branchIndex, cfg, null,
                       maxLabel, leafMax, maxDepth, limit);
    });
  }
  return item;
}

function buildChartRoot(cfg, maxLabel, leafMax, maxDepth, limit){
  var roots = S.current.nodes || [];
  if(roots.length === 1){
    /* 只有一个根时直接把它当导图根：落在最左边，文字向右展开；
       这样新建导图时第一个节点不会空出最左一列。 */
    return chartItem(roots[0], 0, 0, 0, cfg, 'bySibling', maxLabel, leafMax, maxDepth, limit);
  }
  /* 多根时用虚拟根挂第一层节点；虚拟根不画，出线也整组藏掉。 */
  return {
    name: String(S.current.title || DEFAULT_TITLE),
    symbol: 'none',
    label: { show: false },
    lineStyle: { opacity: 0 },
    children: roots.map(function(node, index){
      return chartItem(node, 1, 0, index, cfg, null, maxLabel, leafMax, maxDepth, limit);
    })
  };
}

/* 可见树的最大深度，用来限制浅树的横向间距，避免新加一个节点拖出很长的线。 */
function forestChartDepth(limit){
  function walk(node, level){
    var kids = visibleChildren(node, level, limit);
    if(!kids.length){ return 0; }
    var max = 0;
    for(var i = 0; i < kids.length; i++){ max = Math.max(max, walk(kids[i], level + 1)); }
    return max + 1;
  }
  var roots = (S.current && S.current.nodes) || [];
  var max = 0;
  for(var i = 0; i < roots.length; i++){ max = Math.max(max, walk(roots[i], 0)); }
  if(!roots.length){ return 0; }
  return roots.length === 1 ? max : max + 1;
}

/* 当前视图里真正落到最右边的叶子数，决定纵向需要多少高度。 */
function visibleLeafCount(limit){
  var leaves = 0;
  function walk(list, level){
    for(var i = 0; i < list.length; i++){
      var node = list[i];
      if(!node || typeof node !== 'object'){ continue; }
      var kids = visibleChildren(node, level, limit);
      if(kids.length){ walk(kids, level + 1); }else{ leaves++; }
    }
  }
  walk((S.current && S.current.nodes) || [], 0);
  return Math.max(1, leaves);
}

function chartBaseHeight(){
  if(isFullscreen()){
    var wrap = $('mapChart') ? $('mapChart').parentNode : null;
    var avail = wrap ? wrap.clientHeight : 0;
    return Math.max(420, avail || (window.innerHeight - 190));
  }
  var ratio = window.innerWidth <= 900 ? 0.56 : 0.58;
  return Math.max(340, Math.min(window.innerHeight * ratio, 640));
}

/* 把画布拉高到叶子不重叠；返回是否超过了基准高度（用于滚轮让路）。 */
function applyChartHeight(leaves){
  var box = $('mapChart');
  if(!box){ return false; }
  var base = chartBaseHeight();
  var need = CHART_PAD + (Math.max(1, leaves) - 1) * CHART_ROW;
  var height = Math.max(base, Math.min(CHART_MAX, Math.round(need)));
  S.chartTall = height > base + 1;
  box.style.height = height + 'px';
  return S.chartTall;
}

function chartGeometry(width, depth){
  var w = Math.max(360, width || 900);
  /* 列间距在放得下时优先给「10 个字」的胶囊留出约 156px，避免短文字
     完整显示后压到下一列；窄屏放不下时再按可用宽度均分。 */
  var left = Math.max(24, Math.round(w * 0.03));
  var rightFloor = Math.max(60, Math.round(w * 0.17));
  var room = Math.max(0, w - left - rightFloor);
  var shortRoom = depth > 0 ? Math.min(156, room / depth) : 156;
  var spacing = Math.round(Math.min(168, Math.max(w * 0.2, shortRoom)));
  var right = Math.max(rightFloor, w - left - depth * spacing - 24);
  var gap = depth > 0 ? (w - left - right) / depth : 0;
  var maxLabel = labelMaxForGap(gap);
  if(depth > 0){
    /* 文字在圆点右边，最右一列也要给标签留出位置，别被画布裁掉。 */
    var need = maxLabel + 34;
    if(need > right){
      right = need;
      gap = (w - left - right) / depth;
      maxLabel = labelMaxForGap(gap);
    }
  }
  /* 叶子节点没有出线，盒子可以放宽，但仍以右侧留白为上限。 */
  var leafMax = Math.max(34, Math.min(200, Math.round(right) - 34));
  return { width: w, left: left, right: right, gap: gap,
           maxLabel: maxLabel, leafMax: leafMax };
}

/* 内部节点的标签胶囊最长不超过分叉点，避免框压在折线上。 */
function labelMaxForGap(gap){
  if(!gap){ return 200; }
  return Math.max(48, Math.min(200, Math.round(gap * 0.88) - 50));
}

function treeOption(root, cfg, geo){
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
      formatter: function(p){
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
      /* 圆点去掉后没地方画选中框，选中反馈交给 DOM 光晕 + 文字加粗。 */
      selectedMode: false,
      /* 幕布式直角折线：先出横线，再竖线分叉，最后横线接到子节点。 */
      edgeShape: 'polyline',
      edgeForkPosition: '88%',
      /* 连线上的圆点去掉：连线直接接到文字胶囊，节点靠胶囊描边区分。 */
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
        /* 不要 descendant focus：选中/悬停一个节点时，其他节点会整体变灰。
           选中只加粗文字，描边 / 光晕交给 DOM 层，避免出现第二个框。 */
        focus: 'none',
        label: { color: cfg.emphasisInk, fontWeight: 700 }
      },
      animationDuration: 500,
      /* 结构变化统一 clear 后重画；更新动画会留下旧折线，直接关掉。 */
      animationDurationUpdate: 0,
      animationEasingUpdate: 'cubicOut'
    }]
  };
}

function chartDataIndex(id){
  var chart = S.chart;
  if(!chart){ return -1; }
  try{
    var model = chart.getModel();
    var series = model && model.getSeriesByIndex(0);
    var data = series && series.getData();
    if(!data){ return -1; }
    for(var i = 0; i < data.count(); i++){
      var raw = data.getRawDataItem(i);
      if(raw && raw.rawId && String(raw.rawId) === String(id)){ return i; }
    }
  }catch(e){}
  return -1;
}

/* 选中反馈只让文字加粗，不在节点上叠加任何圆圈 / 描边。 */
function chartClearSelect(){
  var chart = S.chart;
  if(!chart || S.selHighlight < 0){ return; }
  try{ chart.dispatchAction({ type:'downplay', seriesIndex:0, dataIndex:S.selHighlight }); }catch(e){}
  S.selHighlight = -1;
}

function chartSelect(id){
  var chart = S.chart;
  if(!chart || !id){ return; }
  var idx = chartDataIndex(id);
  if(idx < 0){ return; }
  if(S.selHighlight >= 0 && S.selHighlight !== idx){ chartClearSelect(); }
  try{ chart.dispatchAction({ type:'highlight', seriesIndex:0, dataIndex:idx }); }catch(e){}
  S.selHighlight = idx;
}

function selectedInfo(){
  return S.selId ? locate(S.selId) : null;
}

/* 导图视图的选中节点操作条：加同级 / 子节点、删除、回大纲。 */
function syncNodeBar(){
  var info = selectedInfo();
  if(!info){
    if(S.selId){ chartClearSelect(); }
    S.selId = '';
  }
  var disabled = !info;
  ['mapNodeLocateBtn', 'mapAddSiblingBtn', 'mapAddChildBtn', 'mapNodeDelBtn'].forEach(function(id){
    var btn = $(id);
    if(btn){ btn.disabled = disabled; }
  });
  syncUndoBtn();
}

function selectMapNode(id){
  var info = locate(id);
  if(!info){ return; }
  S.selId = info.node.id;
  syncNodeBar();
  chartSelect(S.selId);
}

var inlineEditor = null;

function closeInlineEditor(){
  if(inlineEditor && inlineEditor.parentNode){
    inlineEditor.parentNode.removeChild(inlineEditor);
  }
  inlineEditor = null;
}

function commitNodeText(id, text){
  var info = locate(id);
  if(!info){ return; }
  text = String(text || '').slice(0, TEXT_MAX);
  if(info.node.text === text){ return; }
  info.node.text = text;
  var area = $('map-node-' + id);
  if(area){ area.value = text; autoGrow(area); }
  markDirty();
  renderChart();
}

/* 双击节点：在点击位置弹一个小输入框，回车 / 点别处保存，Esc 取消。 */
function beginInlineEdit(id, p){
  var info = locate(id);
  var box = $('mapChart');
  if(!info || !box){ return; }
  selectMapNode(id);
  closeInlineEditor();
  var input = document.createElement('input');
  input.className = 'map-inline-edit';
  input.maxLength = TEXT_MAX;
  input.value = info.node.text || '';
  input.setAttribute('aria-label', '编辑节点文字');
  var boxW = box.clientWidth || 320;
  var boxH = box.clientHeight || 240;
  var width = Math.min(220, Math.max(120, boxW - 24));
  var x = p && p.event && typeof p.event.offsetX === 'number' ? p.event.offsetX : boxW / 2;
  var y = p && p.event && typeof p.event.offsetY === 'number' ? p.event.offsetY : boxH / 2;
  input.style.width = width + 'px';
  input.style.left = Math.max(8, Math.min(boxW - width - 8, Math.round(x - width / 2))) + 'px';
  input.style.top = Math.max(8, Math.min(boxH - 42, Math.round(y - 17))) + 'px';
  box.appendChild(input);
  inlineEditor = input;
  var done = false;
  function finish(save){
    if(done){ return; }
    done = true;
    var value = input.value;
    if(inlineEditor === input){ closeInlineEditor(); }
    if(save){ commitNodeText(id, value); }
  }
  input.addEventListener('keydown', function(e){
    if(e.isComposing || e.keyCode === 229){ return; }
    if(e.key === 'Enter'){ e.preventDefault(); finish(true); }
    else if(e.key === 'Escape'){ e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', function(){ finish(true); });
  setTimeout(function(){ input.focus(); try{ input.select(); }catch(e){} }, 0);
}

var chartMenu = null;

function closeChartMenu(){
  if(chartMenu && chartMenu.parentNode){ chartMenu.parentNode.removeChild(chartMenu); }
  chartMenu = null;
}

/* 右键节点只弹菜单，点「删除节点」才真正删，避免误触；
   有子节点的非叶子节点先给一条「折叠 / 展开子节点」。 */
function openChartMenu(id, p){
  var info = locate(id);
  var box = $('mapChart');
  if(!info || !box){ return; }
  closeInlineEditor();
  closeChartMenu();
  selectMapNode(id);
  var menu = document.createElement('div');
  menu.className = 'map-node-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', '节点操作');
  if(info.node.children && info.node.children.length){
    var fold = document.createElement('button');
    fold.type = 'button';
    fold.className = 'map-node-menu-toggle';
    fold.setAttribute('role', 'menuitem');
    fold.textContent = info.node.collapsed ? '展开子节点' : '折叠子节点';
    fold.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      closeChartMenu();
      toggleCollapse(id);
    });
    menu.appendChild(fold);
  }
  var del = document.createElement('button');
  del.type = 'button';
  del.className = 'map-node-menu-del';
  del.setAttribute('role', 'menuitem');
  del.textContent = '删除节点';
  del.addEventListener('click', function(e){
    e.preventDefault();
    e.stopPropagation();
    closeChartMenu();
    if(deleteNode(id)){ toast('已删除节点'); }
  });
  menu.appendChild(del);
  box.appendChild(menu);
  var boxW = box.clientWidth || 320;
  var boxH = box.clientHeight || 240;
  var menuW = menu.offsetWidth || 120;
  var menuH = menu.offsetHeight || 40;
  var wrap = p && p.event;
  var dom = wrap && wrap.event;
  var x = wrap && typeof wrap.offsetX === 'number' ? wrap.offsetX
        : (dom && typeof dom.offsetX === 'number' ? dom.offsetX : boxW / 2);
  var y = wrap && typeof wrap.offsetY === 'number' ? wrap.offsetY
        : (dom && typeof dom.offsetY === 'number' ? dom.offsetY : boxH / 2);
  menu.style.left = Math.max(8, Math.min(boxW - menuW - 8, Math.round(x))) + 'px';
  menu.style.top = Math.max(8, Math.min(boxH - menuH - 8, Math.round(y))) + 'px';
  chartMenu = menu;
  var first = menu.querySelector('button');
  if(first){
    try{ first.focus({ preventScroll:true }); }catch(e){ first.focus(); }
  }
}

/* ---------------- 临时节点框（导图空白处双击生成） ----------------
   双击空白生成本地临时框，不进树、不触发保存；按住框拖到某个节点旁边时
   高亮提示，松手就把它挂成那个节点的最后一条子节点。挂在空白处则留在
   画布上可以继续拖，× 或 Esc 取消。 */

function estimateTextWidth(text){
  text = String(text || '');
  var width = 0;
  for(var i = 0; i < text.length; i++){
    width += /[⺀-￿]/.test(text.charAt(i)) ? 13.8 : 7.6;
  }
  return width;
}

function clearTempDraft(){
  var st = S.draft;
  if(!st){ return; }
  S.draft = null;
  st.drag = null;
  if(st.el && st.el.parentNode){ st.el.parentNode.removeChild(st.el); }
  if(st.hint && st.hint.parentNode){ st.hint.parentNode.removeChild(st.hint); }
  if(st.targetEl && st.targetEl.parentNode){ st.targetEl.parentNode.removeChild(st.targetEl); }
  if(st.hlIndex >= 0 && S.chart){
    try{ S.chart.dispatchAction({type:'downplay', seriesIndex:0, dataIndex:st.hlIndex}); }catch(e){}
  }
  document.removeEventListener('pointermove', onDraftMove, true);
  document.removeEventListener('pointerup', onDraftUp, true);
  document.removeEventListener('pointercancel', onDraftCancel, true);
}

/* 全屏 / 拉宽窗口后，已经放在画布上的临时框别跑出可视区。 */
function clampTempDraft(){
  var st = S.draft;
  var box = $('mapChart');
  if(!st || st.drag || !box){ return; }
  var w = st.el.offsetWidth || 140;
  var h = st.el.offsetHeight || 36;
  st.el.style.left = Math.max(6, Math.min(box.clientWidth - w - 6, st.el.offsetLeft)) + 'px';
  st.el.style.top = Math.max(6, Math.min(box.clientHeight - h - 6, st.el.offsetTop)) + 'px';
}

function hideDraftHint(){
  if(S.draft && S.draft.hint){ S.draft.hint.hidden = true; }
}

function showDraftHint(text){
  var st = S.draft;
  if(!st){ return; }
  if(!text){ hideDraftHint(); return; }
  if(!st.hint){
    var hint = document.createElement('div');
    hint.className = 'map-drop-hint';
    hint.setAttribute('aria-live', 'polite');
    $('mapChart').appendChild(hint);
    st.hint = hint;
  }
  st.hint.textContent = text;
  st.hint.hidden = false;
}

/* 目标节点上盖一层明亮的高亮框，让「会放到谁下面」一眼可见。 */
function positionDraftTarget(box){
  var st = S.draft;
  if(!st){ return; }
  var el = st.targetEl;
  if(!el){
    if(!box){ return; }
    el = document.createElement('div');
    el.className = 'map-drop-target';
    el.setAttribute('aria-hidden', 'true');
    el.hidden = true;
    $('mapChart').appendChild(el);
    st.targetEl = el;
  }
  if(!box){ el.hidden = true; return; }
  var pad = 5;
  el.style.left = (box.x0 - pad) + 'px';
  el.style.top = (box.y0 - pad) + 'px';
  el.style.width = Math.max(34, box.x1 - box.x0 + pad * 2) + 'px';
  el.style.height = Math.max(30, box.y1 - box.y0 + pad * 2) + 'px';
  el.hidden = false;
}

function resetDraftTarget(){
  var st = S.draft;
  if(!st){ return; }
  if(st.hlIndex >= 0 && S.chart){
    try{ S.chart.dispatchAction({type:'downplay', seriesIndex:0, dataIndex:st.hlIndex}); }catch(e){}
  }
  st.hlIndex = -1;
  st.target = '';
  positionDraftTarget(null);
  hideDraftHint();
}

/* 文字胶囊从节点位置向右展开；圆点去掉后，左侧只留一点拖拽余量。
   坐标随 roam 平移 / 缩放一起变。 */
function chartNodeBoxes(){
  var out = [];
  var chart = S.chart;
  if(!chart){ return out; }
  var data = null;
  try{ data = chart.getModel().getSeriesByIndex(0).getData(); }catch(e){ return out; }
  if(!data){ return out; }
  for(var i = 0; i < data.count(); i++){
    var raw = data.getRawDataItem(i);
    if(!raw || !raw.rawId){ continue; }
    var info = locate(raw.rawId);
    if(!info){ continue; }
    var nodeEl = data.getItemGraphicEl(i);
    if(!nodeEl){ continue; }
    var pt;
    try{ pt = nodeEl.transformCoordToGlobal(0, 0); }catch(e){ continue; }
    var text = String(raw.name || info.node.text || '');
    var labelW = Math.max(30, Math.min(260, estimateTextWidth(text) + 20));
    out.push({
      id:String(raw.rawId), index:i, text:text,
      x0:pt[0] - 8, y0:pt[1] - 16,
      x1:pt[0] + labelW + 8, y1:pt[1] + 16
    });
  }
  return out;
}

function nodeAtPoint(x, y){
  var boxes = chartNodeBoxes();
  for(var i = 0; i < boxes.length; i++){
    var r = boxes[i];
    if(x >= r.x0 - 4 && x <= r.x1 + 4 && y >= r.y0 - 4 && y <= r.y1 + 4){
      return r.id;
    }
  }
  return '';
}

/* 临时框和节点框做矩形距离比较，这样「移到框旁边」不要求精确压中圆点。 */
function draftTargetAt(){
  var st = S.draft;
  if(!st){ return null; }
  var a = {
    x0:st.el.offsetLeft, y0:st.el.offsetTop,
    x1:st.el.offsetLeft + st.el.offsetWidth,
    y1:st.el.offsetTop + st.el.offsetHeight
  };
  var boxes = chartNodeBoxes();
  var best = null;
  for(var i = 0; i < boxes.length; i++){
    var box = boxes[i];
    var info = locate(box.id);
    if(!info || info.depth > DEPTH_MAX - 2){ continue; }
    var dx = Math.max(box.x0 - a.x1, a.x0 - box.x1, 0);
    var dy = Math.max(box.y0 - a.y1, a.y0 - box.y1, 0);
    var dist = Math.sqrt(dx * dx + dy * dy);
    if(dist > 28){ continue; }
    var midDiff = Math.abs((box.y0 + box.y1) / 2 - (a.y0 + a.y1) / 2);
    var score = dist + midDiff * 0.02;
    if(!best || score < best.score){
      best = {
        id:box.id, index:box.index, score:score,
        text:box.text.trim() || '这个节点',
        box:{ x0:box.x0, y0:box.y0, x1:box.x1, y1:box.y1 }
      };
    }
  }
  return best;
}

function updateDraftTarget(){
  var st = S.draft;
  if(!st || !st.drag){ return; }
  var best = draftTargetAt();
  if(best && String(st.target) === String(best.id)){
    positionDraftTarget(best.box);
    return;
  }
  if(!best && !st.target){ return; }
  if(st.hlIndex >= 0 && S.chart){
    try{ S.chart.dispatchAction({type:'downplay', seriesIndex:0, dataIndex:st.hlIndex}); }catch(e){}
  }
  st.hlIndex = -1;
  st.target = '';
  if(!best){ positionDraftTarget(null); hideDraftHint(); return; }
  st.target = best.id;
  st.hlIndex = best.index;
  if(S.chart){
    try{ S.chart.dispatchAction({type:'highlight', seriesIndex:0, dataIndex:best.index}); }catch(e){}
  }
  positionDraftTarget(best.box);
  showDraftHint('松手，放到「' + best.text + '」的下级');
}

function onDraftMove(e){
  var st = S.draft;
  var box = $('mapChart');
  if(!st || !st.drag || !box){ return; }
  var rect = box.getBoundingClientRect();
  var w = st.el.offsetWidth || 140;
  var h = st.el.offsetHeight || 36;
  var left = e.clientX - rect.left - st.drag.dx;
  var top = e.clientY - rect.top - st.drag.dy;
  left = Math.max(6, Math.min(box.clientWidth - w - 6, left));
  top = Math.max(6, Math.min(box.clientHeight - h - 6, top));
  st.el.style.left = Math.round(left) + 'px';
  st.el.style.top = Math.round(top) + 'px';
  st.moved = true;
  updateDraftTarget();
}

function attachTempDraft(targetId){
  var st = S.draft;
  var info = locate(targetId);
  if(!st || !info){ return false; }
  if(!canAdd()){ toast('节点太多了，最多 ' + NODE_MAX + ' 个'); resetDraftTarget(); return false; }
  if(info.depth + 1 > DEPTH_MAX - 1){
    toast('最多 ' + DEPTH_MAX + ' 层，不能再往下挂了');
    resetDraftTarget();
    return false;
  }
  var node = st.node;
  node.text = String(st.input.value || '').slice(0, TEXT_MAX);
  var targetName = String(info.node.text || '').trim() || '这个节点';
  S.draft = null;
  if(st.hint && st.hint.parentNode){ st.hint.parentNode.removeChild(st.hint); }
  if(st.el && st.el.parentNode){ st.el.parentNode.removeChild(st.el); }
  if(st.targetEl && st.targetEl.parentNode){ st.targetEl.parentNode.removeChild(st.targetEl); }
  if(st.hlIndex >= 0 && S.chart){
    try{ S.chart.dispatchAction({type:'downplay', seriesIndex:0, dataIndex:st.hlIndex}); }catch(e){}
  }
  info.node.children.push(node);
  info.node.collapsed = false;
  markDirty();
  refreshAfterEdit(node.id);
  syncNodeBar();
  toast('已放到「' + targetName + '」的下级');
  return true;
}

function endDraftDrag(drop){
  var st = S.draft;
  if(!st || !st.drag){ return; }
  st.drag = null;
  st.el.classList.remove('is-dragging');
  st.el.style.pointerEvents = '';
  document.removeEventListener('pointermove', onDraftMove, true);
  document.removeEventListener('pointerup', onDraftUp, true);
  document.removeEventListener('pointercancel', onDraftCancel, true);
  if(drop && st.target && st.moved){ attachTempDraft(st.target); }
  else{ resetDraftTarget(); }
}

function onDraftUp(){ endDraftDrag(true); }
function onDraftCancel(){ endDraftDrag(false); }

function onDraftPointerDown(e){
  var st = S.draft;
  if(!st || st.drag){ return; }
  if(e.button != null && e.button !== 0){ return; }
  var target = e.target;
  if(target === st.input
      || (target && target.classList && target.classList.contains('map-draft-del'))){
    return;
  }
  e.preventDefault();
  var rect = st.el.getBoundingClientRect();
  st.drag = { dx:e.clientX - rect.left, dy:e.clientY - rect.top };
  st.moved = false;
  st.el.classList.add('is-dragging');
  /* 拖动时让指针事件落到画布上，方便下面用坐标算目标节点。 */
  st.el.style.pointerEvents = 'none';
  document.addEventListener('pointermove', onDraftMove, true);
  document.addEventListener('pointerup', onDraftUp, true);
  document.addEventListener('pointercancel', onDraftCancel, true);
}

/* 用容器上的原生 dblclick 判断「空白处」：ECharts 的元素级 dblclick
   在空白画布上不一定派发，而原生事件稳定。双击节点本身时由下面的
   nodeAtPoint 命中并放行给改字逻辑。 */
function onChartDblclick(e){
  if(S.tab !== 'maps' || S.view !== 'chart' || !S.current){ return; }
  if(inlineEditor){ return; }
  var target = e.target;
  if(target && target.closest
      && target.closest('.map-node-menu,.map-draft,.map-inline-edit,.map-drop-hint')){
    return;
  }
  var box = $('mapChart');
  if(!box){ return; }
  var rect = box.getBoundingClientRect();
  var x = e.clientX - rect.left;
  var y = e.clientY - rect.top;
  if(x < 0 || y < 0 || x > rect.width || y > rect.height){ return; }
  /* 双击落在已有节点（圆点或文字胶囊）上时是改字，不生成临时框。 */
  if(nodeAtPoint(x, y)){ return; }
  e.preventDefault();
  createTempDraft({ x:x, y:y });
}

function createTempDraft(point){
  if(!S.current){ return; }
  closeInlineEditor();
  closeChartMenu();
  if(S.draft){
    try{ S.draft.input.focus(); S.draft.input.select(); }catch(e){}
    return;
  }
  if(!canAdd()){ toast('节点太多了，最多 ' + NODE_MAX + ' 个'); return; }
  var box = $('mapChart');
  if(!box){ return; }

  var node = newNode();
  var el = document.createElement('div');
  el.className = 'map-draft';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', '临时节点');
  var grip = document.createElement('span');
  grip.className = 'map-draft-grip';
  grip.textContent = '⠿';
  grip.title = '按住这里拖动';
  grip.setAttribute('aria-hidden', 'true');
  var input = document.createElement('input');
  input.className = 'map-draft-input';
  input.maxLength = TEXT_MAX;
  input.placeholder = '新节点';
  input.setAttribute('aria-label', '临时节点文字');
  var del = document.createElement('button');
  del.type = 'button';
  del.className = 'map-draft-del';
  del.textContent = '×';
  del.title = '取消这个临时节点';
  del.setAttribute('aria-label', '取消临时节点');
  el.appendChild(grip);
  el.appendChild(input);
  el.appendChild(del);
  el.style.left = '0px';
  el.style.top = '0px';
  box.appendChild(el);

  point = point || { x:box.clientWidth / 2, y:box.clientHeight / 2 };
  var w = el.offsetWidth || 150;
  var h = el.offsetHeight || 36;
  el.style.left = Math.max(6, Math.min(box.clientWidth - w - 6,
    Math.round(point.x - w / 2))) + 'px';
  el.style.top = Math.max(6, Math.min(box.clientHeight - h - 6,
    Math.round(point.y - h / 2))) + 'px';

  S.draft = {
    node:node, el:el, input:input, hint:null, target:'', hlIndex:-1,
    drag:null, moved:false
  };
  input.addEventListener('input', function(){ node.text = input.value; });
  input.addEventListener('keydown', function(e){
    if(e.isComposing || e.keyCode === 229){ return; }
    if(e.key === 'Enter'){ e.preventDefault(); input.blur(); }
    else if(e.key === 'Escape'){
      e.preventDefault();
      e.stopPropagation();
      clearTempDraft();
    }
  });
  del.addEventListener('click', function(e){
    e.preventDefault();
    e.stopPropagation();
    clearTempDraft();
  });
  el.addEventListener('pointerdown', onDraftPointerDown);
  setTimeout(function(){
    if(S.draft && S.draft.input){ S.draft.input.focus(); }
  }, 30);
  toast('已生成临时节点：按住左侧 ⠿ 拖到别的节点旁边，松手就挂成下级');
}

function initNodeBar(){
  [['mapAddSiblingBtn', addSibling], ['mapAddChildBtn', addChild],
   ['mapNodeDelBtn', deleteNode], ['mapNodeLocateBtn', revealNode]].forEach(function(pair){
    var btn = $(pair[0]);
    if(!btn){ return; }
    btn.addEventListener('click', function(){
      if(S.selId){ pair[1](S.selId); }
    });
  });
  var undoBtn = $('mapUndoBtn');
  if(undoBtn){ undoBtn.addEventListener('click', undoDelete); }
  syncNodeBar();
  syncUndoBtn();
}

/* ECharts 树默认只允许在树的包围盒内拖拽漫游；去掉节点圆点后包围盒很窄，
   画布大片空白处左键拖不动。把漫游的命中检查放宽到整张画布。 */
function widenChartRoam(chart){
  if(!chart){ return; }
  try{
    var model = chart.getModel().getSeriesByIndex(0);
    var view = model && chart.getViewOfSeriesModel(model);
    var ctrl = view && view._controller;
    if(ctrl && ctrl.setPointerChecker){
      ctrl.setPointerChecker(function(){ return true; });
    }
  }catch(e){}
}

/* clean=true 时先清空整张图再重画。增删 / 折叠 / 移动节点后必须这样做：
   在旧图上直接 setOption 时，ECharts 的更新动画可能把被删节点的折线留在画布上。 */
function renderChart(clean){
  if(!S.current || !window.echarts){ return; }
  var box = $('mapChart');
  if(!box || box.hidden || !box.clientWidth){ return; }
  var chart = S.chart;
  if(!chart){
    chart = window.echarts.init(box);
    S.chart = chart;
    chart.on('click', function(p){
      var id = p && p.data && p.data.rawId;
      if(!id){
        if(p && p.componentType === 'series'){
          S.selId = '';
          chartClearSelect();
          syncNodeBar();
        }
        return;
      }
      selectMapNode(id);
      var now = Date.now();
      if(S.lastClick && S.lastClick.id === String(id) && now - S.lastClick.at < 400){
        S.lastClick = null;
        beginInlineEdit(id, p);
      }else{
        S.lastClick = { id:String(id), at:now };
      }
    });
    chart.on('contextmenu', function(p){
      var id = p && p.data && p.data.rawId;
      if(!id){ closeChartMenu(); return; }
      var ev = p.event && p.event.event;
      if(ev && ev.preventDefault){ ev.preventDefault(); }
      if(ev && ev.stopPropagation){ ev.stopPropagation(); }
      openChartMenu(id, p);
    });
  }
  /* 选中节点被「只看两层」或折叠藏起来后，操作条不应该还对着看不见的节点。 */
  if(S.selId && !nodeVisibleForChart(S.selId)){
    S.selId = '';
    chartClearSelect();
    syncNodeBar();
  }
  var cfg = styleConfig();
  var limit = S.depthLimit;
  var depth = forestChartDepth(limit);
  applyChartHeight(visibleLeafCount(limit));
  var geo = chartGeometry(box.clientWidth, depth);
  if(clean){
    try{ chart.clear(); }catch(e){}
    S.selHighlight = -1;
  }
  chart.setOption(treeOption(buildChartRoot(cfg, geo.maxLabel, geo.leafMax, depth, limit), cfg, geo), true);
  S.selHighlight = -1;
  widenChartRoam(chart);
  chart.resize();
  /* resize 后 ECharts 可能重建漫游控制器，需要再放宽一次。 */
  widenChartRoam(chart);
  clampTempDraft();
  if(S.selId){
    var sid = S.selId;
    setTimeout(function(){ if(S.chart){ chartSelect(sid); } }, 20);
  }
}

/* 节点在当前视图里是否可见：层级限制和折叠祖先都会藏掉它。 */
function nodeVisibleForChart(id){
  var info = locate(id);
  if(!info){ return false; }
  if(S.depthLimit && info.depth >= S.depthLimit){ return false; }
  return !info.ancestors.some(function(anc){ return anc.collapsed; });
}

/* 视图层级的「全部展开 / 只看两层」开关：只影响画图，不改节点折叠状态。 */
function syncDepthUI(){
  Array.prototype.forEach.call(document.querySelectorAll('.map-depth-seg [data-depth]'), function(btn){
    var want = btn.getAttribute('data-depth') === '2' ? 2 : 0;
    var on = want === S.depthLimit;
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', String(on));
  });
}

function setDepthLimit(limit){
  limit = limit === 2 ? 2 : 0;
  if(S.depthLimit === limit){ return; }
  S.depthLimit = limit;
  syncDepthUI();
  if(S.depthLimit && S.selId && !nodeVisibleForChart(S.selId)){
    S.selId = '';
    chartClearSelect();
    syncNodeBar();
  }
  if(S.current && S.tab === 'maps' && S.view === 'chart'){ renderChart(true); }
}

function initDepthToggle(){
  Array.prototype.forEach.call(document.querySelectorAll('.map-depth-seg [data-depth]'), function(btn){
    btn.addEventListener('click', function(){
      setDepthLimit(btn.getAttribute('data-depth') === '2' ? 2 : 0);
    });
  });
  syncDepthUI();
}

/* 画布被自动拉高后，ECharts 原本会用滚轮缩放，页面反而滚不动。
   这种状态下把普通滚轮让给页面 / 全屏容器，Ctrl+滚轮仍交给 ECharts 缩放。 */
function onChartWheel(e){
  if(!S.chartTall || e.ctrlKey || e.metaKey){ return; }
  var box = $('mapChart');
  if(!box){ return; }
  e.preventDefault();
  e.stopPropagation();
  var delta = e.deltaY || 0;
  if(!delta){ return; }
  var wrap = box.parentNode;
  if(wrap && wrap.scrollHeight > wrap.clientHeight + 2){
    wrap.scrollTop += delta;
  }else{
    window.scrollBy(0, delta);
  }
}

function revealNode(id){
  var info = locate(id);
  if(!info){ return; }
  var changed = false;
  info.ancestors.forEach(function(anc){
    if(anc.collapsed){ anc.collapsed = false; changed = true; }
  });
  if(changed){ markDirty(); }
  setView('outline');
  renderOutline();
  setTimeout(function(){ focusNode(id); }, 20);
}

function setView(name){
  if(name !== 'chart'){
    closeInlineEditor();
    closeChartMenu();
    closeExportMenu();
    clearTempDraft();
  }
  S.view = name === 'chart' ? 'chart' : 'outline';
  var segs = document.querySelectorAll('.seg-btn[data-view]');
  Array.prototype.forEach.call(segs, function(btn){
    var on = btn.getAttribute('data-view') === S.view;
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  var outlineView = $('mapViewOutline');
  var chartView = $('mapViewChart');
  if(outlineView){ outlineView.hidden = S.view !== 'outline'; }
  if(chartView){ chartView.hidden = S.view !== 'chart'; }
  if(S.view === 'chart'){
    syncNodeBar();
    /* 在大纲里改过结构再切回来时，旧图上的折线也要一起清掉。 */
    setTimeout(function(){ renderChart(true); }, 30);
  }else{
    growAll();
  }
}

/* ---------------- 页签 / 深链 ---------------- */

function parseDeepLink(){
  /* 默认进入「思维导图」；?tab=assistant 或没有 m、只有 r 的旧拆解记录深链回「学习拆解」。 */
  var out = { tab:'maps', mapId:'' };
  try{
    var query = new URLSearchParams(window.location.search || '');
    var tab = query.get('tab') || '';
    var raw = query.get('m') || query.get('r') || '';
    if(tab === 'assistant' || (!tab && !query.get('m') && query.get('r'))){
      out.tab = 'assistant';
    }else{
      out.tab = 'maps';
      out.mapId = /^[0-9]+$/.test(raw) ? raw : '';
    }
  }catch(e){}
  return out;
}

function syncUrl(mapId){
  try{
    var url = window.location.pathname;
    if(S.tab === 'maps'){
      url += '?tab=maps' + (mapId ? '&m=' + encodeURIComponent(mapId) : '');
    }else{
      url += '?tab=assistant';
    }
    window.history.replaceState(null, '', url + (window.location.hash || ''));
  }catch(e){}
}

function setTab(name, opts){
  opts = opts || {};
  var maps = name === 'maps';
  S.tab = maps ? 'maps' : 'assistant';

  var assistantPanel = $('tabAssistant');
  var mapsPanel = $('tabMaps');
  if(assistantPanel){ assistantPanel.hidden = maps; }
  if(mapsPanel){ mapsPanel.hidden = !maps; }

  var assistantBtn = $('tabBtnAssistant');
  var mapsBtn = $('tabBtnMaps');
  if(assistantBtn){
    assistantBtn.classList.toggle('is-on', !maps);
    assistantBtn.setAttribute('aria-selected', String(!maps));
  }
  if(mapsBtn){
    mapsBtn.classList.toggle('is-on', maps);
    mapsBtn.setAttribute('aria-selected', String(maps));
  }

  if(maps){
    saveDraft();
    ensureMaps(opts.mapId || '');
    if(!opts.fromUrl && S.current){ syncUrl(S.current.id); }
    if(S.view === 'chart'){ setTimeout(function(){ renderChart(true); }, 80); }
  }else{
    closeInlineEditor();
    closeChartMenu();
    closeExportMenu();
    clearTempDraft();
    saveDraft();
    saveNow();
    if(!opts.fromUrl){ syncUrl(''); }
    /* 唤醒隐藏期间没算对尺寸的「学习拆解」图表 */
    setTimeout(function(){
      try{ window.dispatchEvent(new Event('resize')); }catch(e){}
    }, 60);
  }
}

/* ---------------- 初始化 ---------------- */

function initTitle(){
  var input = $('mapTitle');
  if(!input){ return; }
  input.addEventListener('input', function(){
    if(!S.current){ return; }
    S.current.title = input.value;
    markDirty();
  });
  input.addEventListener('blur', function(){
    if(!S.current){ return; }
    var title = String(input.value || '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX)
      || DEFAULT_TITLE;
    input.value = title;
    if(title !== S.current.title){
      S.current.title = title;
      markDirty();
    }
  });
  input.addEventListener('keydown', function(e){
    if(e.key === 'Enter'){ e.preventDefault(); input.blur(); }
  });
}

function applyStyleUI(){
  var pick = $('mapStylePick');
  if(pick && pick.value !== S.style){ pick.value = S.style; }
  var panel = $('mapViewChart');
  if(panel){ panel.setAttribute('data-map-style', S.style); }
}

function initStylePicker(){
  var pick = $('mapStylePick');
  if(!pick){ return; }
  pick.addEventListener('change', function(){
    var name = pick.value;
    if(STYLE_NAMES.indexOf(name) < 0){
      pick.value = S.style;
      return;
    }
    if(name === S.style){ return; }
    S.style = name;
    saveMapStyle(name);
    applyStyleUI();
    if(S.view === 'chart'){ renderChart(); }
  });
  applyStyleUI();
}

/* ---------------- 导出当前导图（PNG / SVG） ----------------
   导出的是「此刻看到的」结构：折叠、只看两层、当前样式都会生效。
   另外开一张离屏图表重画，不把画布上的缩放 / 拖动位置带进文件。 */

function exportMenuOpen(){
  var menu = $('mapExportMenu');
  return !!(menu && !menu.hidden);
}

function closeExportMenu(refocus){
  var menu = $('mapExportMenu');
  var btn = $('mapExportBtn');
  if(menu){ menu.hidden = true; }
  if(btn){
    btn.setAttribute('aria-expanded', 'false');
    if(refocus){
      try{ btn.focus({ preventScroll:true }); }catch(e){ btn.focus(); }
    }
  }
}

function positionExportMenu(){
  var menu = $('mapExportMenu');
  var btn = $('mapExportBtn');
  var panel = $('mapViewChart');
  if(!menu || !btn || !panel || menu.hidden){ return; }
  var br = btn.getBoundingClientRect();
  var pr = panel.getBoundingClientRect();
  var menuW = menu.offsetWidth || 154;
  var menuH = menu.offsetHeight || 80;
  var left = Math.round(br.left - pr.left);
  left = Math.max(8, Math.min(panel.clientWidth - menuW - 8, left));
  var top = Math.round(br.bottom - pr.top + 6);
  if(top + menuH > panel.clientHeight - 8){
    var above = Math.round(br.top - pr.top - menuH - 6);
    top = above >= 8 ? above : Math.max(8, panel.clientHeight - menuH - 8);
  }
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
}

function toggleExportMenu(){
  var menu = $('mapExportMenu');
  var btn = $('mapExportBtn');
  if(!menu || !btn){ return; }
  if(!S.current){ toast('先打开一张导图'); return; }
  if(!menu.hidden){ closeExportMenu(); return; }
  menu.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  positionExportMenu();
  var first = menu.querySelector('[data-export]');
  if(first){
    try{ first.focus({ preventScroll:true }); }catch(e){ first.focus(); }
  }
}

function exportBackground(){
  var box = $('mapChart');
  var bg = '';
  try{ bg = getComputedStyle(box).backgroundColor; }catch(e){}
  if(!bg || bg === 'transparent' || bg.replace(/\s+/g, '') === 'rgba(0,0,0,0)'){
    bg = tb('--tb-field', isDarkTheme() ? '#111827' : '#ffffff');
  }
  if(S.style === 'blueprint'){ bg = '#07172c'; }
  if(S.style === 'neon'){ bg = '#070b16'; }
  return bg || '#ffffff';
}

function exportFileName(ext){
  var title = String((S.current && S.current.title) || DEFAULT_TITLE)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40) || '思维导图';
  var d = new Date();
  function pad(n){ return (n < 10 ? '0' : '') + n; }
  var stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
            + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  return title + '-' + stamp + '.' + ext;
}

function downloadFromUrl(url, name){
  var a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(function(){ if(a.parentNode){ a.parentNode.removeChild(a); } }, 500);
}

function downloadText(text, mime, name){
  var blob = new Blob([text], { type: mime });
  var url = URL.createObjectURL(blob);
  downloadFromUrl(url, name);
  setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
}

function exportChart(format){
  if(!S.current){ toast('先打开一张导图'); return; }
  var box = $('mapChart');
  if(!box || !box.clientWidth || !box.clientHeight){
    toast('导图画布还没准备好');
    return;
  }
  var width = Math.max(360, Math.round(box.clientWidth));
  var leaves = visibleLeafCount(S.depthLimit);
  var need = CHART_PAD + (Math.max(1, leaves) - 1) * CHART_ROW;
  var height = Math.max(320, Math.round(box.clientHeight),
                       Math.min(CHART_MAX, Math.round(need)));
  var cfg = styleConfig();
  var limit = S.depthLimit;
  var depth = forestChartDepth(limit);
  var geo = chartGeometry(width, depth);
  var bg = exportBackground();
  var host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-100000px;top:0;pointer-events:none;';
  host.style.width = width + 'px';
  host.style.height = height + 'px';
  document.body.appendChild(host);
  var chart = null;
  try{
    chart = window.echarts.init(host, null, {
      renderer: format === 'svg' ? 'svg' : 'canvas',
      width: width,
      height: height
    });
    var opt = treeOption(buildChartRoot(cfg, geo.maxLabel, geo.leafMax, depth, limit), cfg, geo);
    opt.backgroundColor = bg;
    opt.animation = false;
    opt.animationDuration = 0;
    opt.tooltip = { show: false };
    var series = opt.series[0];
    series.roam = false;
    series.animation = false;
    series.animationDuration = 0;
    chart.setOption(opt, true);
    if(format === 'svg'){
      var svgEl = host.querySelector('svg');
      if(!svgEl){ throw new Error('没有生成 SVG'); }
      svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      var svg = '<?xml version="1.0" encoding="UTF-8"?>\n'
              + new XMLSerializer().serializeToString(svgEl);
      downloadText(svg, 'image/svg+xml;charset=utf-8', exportFileName('svg'));
      toast('已导出 SVG 矢量图');
    }else{
      /* 很长的导图降低倍率，避免浏览器画布太大导出失败。 */
      var ratio = height > 6000 ? 1 : 2;
      var dataUrl = chart.getDataURL({ type:'png', pixelRatio:ratio, backgroundColor:bg });
      if(!dataUrl || dataUrl.indexOf('data:image/png') !== 0){
        throw new Error('没有生成 PNG');
      }
      downloadFromUrl(dataUrl, exportFileName('png'));
      toast('已导出 PNG 图片');
    }
  }catch(err){
    if(window.console && console.error){ console.error('导出思维导图失败：', err); }
    toast('导出失败，请重试');
  }finally{
    if(chart){ try{ chart.dispose(); }catch(e){} }
    if(host.parentNode){ host.parentNode.removeChild(host); }
  }
}

function initExport(){
  var btn = $('mapExportBtn');
  var menu = $('mapExportMenu');
  if(!btn || !menu){ return; }
  btn.addEventListener('click', function(e){
    e.preventDefault();
    e.stopPropagation();
    toggleExportMenu();
  });
  Array.prototype.forEach.call(menu.querySelectorAll('[data-export]'), function(item){
    item.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      var format = item.getAttribute('data-export');
      closeExportMenu(true);
      if(format === 'png' || format === 'svg'){ exportChart(format); }
    });
  });
  menu.addEventListener('keydown', function(e){
    if(e.key !== 'ArrowDown' && e.key !== 'ArrowUp'){ return; }
    e.preventDefault();
    var items = Array.prototype.slice.call(menu.querySelectorAll('[data-export]'));
    var idx = items.indexOf(document.activeElement);
    if(idx < 0){ idx = 0; }
    idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    try{ items[idx].focus({ preventScroll:true }); }catch(err){ items[idx].focus(); }
  });
}

function isFullscreen(){
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}

function syncFullscreenBtn(){
  var btn = $('mapFullscreenBtn');
  if(btn){
    btn.textContent = isFullscreen() ? '⛶ 退出全屏' : '⛶ 全屏';
    btn.setAttribute('aria-pressed', String(isFullscreen()));
  }
}

var chartRenderTimer = 0;

/* 全屏 / 拉宽窗口后必须按新宽度重算列距；只 resize 的话，
   之前按窄屏算好的左右留白会把树拉开铺满整个画布。 */
function scheduleChartRender(delay){
  clearTimeout(chartRenderTimer);
  chartRenderTimer = setTimeout(function(){
    chartRenderTimer = 0;
    if(S.tab === 'maps' && S.view === 'chart'){ renderChart(); }
  }, delay || 120);
}

function afterFullscreenChange(){
  syncFullscreenBtn();
  closeExportMenu();
  setTimeout(function(){
    if(S.view === 'chart' && S.chart){ S.chart.resize(); }
  }, 90);
  scheduleChartRender(160);
  setTimeout(function(){ scheduleChartRender(120); }, 420);
}

function initFullscreen(){
  var btn = $('mapFullscreenBtn');
  var panel = $('mapViewChart');
  if(!btn || !panel){ return; }
  btn.addEventListener('click', function(){
    try{
      if(isFullscreen()){
        var exit = document.exitFullscreen || document.webkitExitFullscreen;
        if(exit){
          var quit = exit.call(document);
          if(quit && quit.catch){ quit.catch(function(){}); }
        }
        return;
      }
      var enter = panel.requestFullscreen || panel.webkitRequestFullscreen;
      if(!enter){ toast('这个浏览器不支持全屏，可以按 F11'); return; }
      var opened = enter.call(panel);
      if(opened && opened.catch){
        opened.catch(function(){ toast('没能进入全屏，检查一下浏览器权限'); });
      }
    }catch(e){ toast('没能进入全屏，检查一下浏览器权限'); }
  });
  document.addEventListener('fullscreenchange', afterFullscreenChange);
  document.addEventListener('webkitfullscreenchange', afterFullscreenChange);
  syncFullscreenBtn();
}

/* ---------------- AI 生成导图 ---------------- */

var aiState = {
  open: false,
  busy: false,
  seq: 0,
  nodes: null,
  title: '',
  chart: null,
  lastFocus: null
};

function aiOpen(){
  var modal = $('mapAiModal');
  if(!modal){ return; }
  aiState.open = true;
  aiState.seq++;
  aiState.lastFocus = document.activeElement;
  aiState.nodes = null;
  aiState.title = '';
  disposeAiPreview();
  var preview = $('mapAiPreview');
  if(preview){ preview.hidden = true; }
  var err = $('mapAiErr');
  if(err){ err.hidden = true; err.textContent = ''; }
  var regen = $('mapAiRegen');
  if(regen){ regen.hidden = true; regen.disabled = false; }
  var accept = $('mapAiAccept');
  if(accept){ accept.hidden = true; accept.disabled = false; accept.textContent = '用这张生成导图'; }
  var run = $('mapAiRun');
  if(run){ run.hidden = false; }
  setAiBusy(false);
  modal.hidden = false;
  document.body.classList.add('ai-open');
  var topic = $('mapAiTopic');
  setTimeout(function(){ if(topic){ topic.focus(); topic.select(); } }, 30);
}

function aiClose(){
  var modal = $('mapAiModal');
  if(!modal || !aiState.open){ return; }
  aiState.open = false;
  aiState.seq++;
  setAiBusy(false);
  modal.hidden = true;
  document.body.classList.remove('ai-open');
  disposeAiPreview();
  var accept = $('mapAiAccept');
  if(accept){ accept.disabled = false; accept.textContent = '用这张生成导图'; }
  var focus = aiState.lastFocus;
  aiState.lastFocus = null;
  if(focus && focus.focus){ try{ focus.focus(); }catch(e){} }
}

function setAiBusy(on){
  aiState.busy = !!on;
  var run = $('mapAiRun');
  var spin = $('mapAiSpin');
  var txt = $('mapAiRunTxt');
  if(run){ run.disabled = !!on; }
  if(spin){ spin.className = on ? 'spinner on' : 'spinner'; }
  if(txt){ txt.textContent = on ? '生成中…' : '生成'; }
  ['mapAiTopic', 'mapAiPurpose', 'mapAiDepth', 'mapAiBreadth'].forEach(function(id){
    var el = $(id);
    if(el){ el.disabled = !!on; }
  });
  var regen = $('mapAiRegen');
  if(regen){ regen.disabled = !!on; }
  var accept = $('mapAiAccept');
  if(accept && !accept.hidden){ accept.disabled = !!on; }
}

function showAiError(message){
  var err = $('mapAiErr');
  if(!err){ return; }
  err.textContent = message || '生成失败了，请重试';
  err.hidden = false;
}

function disposeAiPreview(){
  if(aiState.chart){
    try{ aiState.chart.dispose(); }catch(e){}
    aiState.chart = null;
  }
}

function resetAiPreview(){
  aiState.nodes = null;
  aiState.title = '';
  disposeAiPreview();
  var preview = $('mapAiPreview');
  if(preview){ preview.hidden = true; }
  var regen = $('mapAiRegen');
  if(regen){ regen.hidden = true; }
  var accept = $('mapAiAccept');
  if(accept){ accept.hidden = true; }
  var run = $('mapAiRun');
  if(run){ run.hidden = false; }
}

/* 预览树的层数算法和主图一致：单根直接算，多根多垫一层虚拟根。 */
function aiForestDepth(roots){
  function walk(node){
    var kids = node && node.children;
    if(!kids || !kids.length){ return 0; }
    var max = 0;
    for(var i = 0; i < kids.length; i++){ max = Math.max(max, walk(kids[i])); }
    return max + 1;
  }
  var max = 0;
  for(var i = 0; i < roots.length; i++){ max = Math.max(max, walk(roots[i])); }
  if(!roots.length){ return 0; }
  return roots.length === 1 ? max : max + 1;
}

function renderAiPreview(nodes){
  var box = $('mapAiChart');
  if(!box || !window.echarts || !nodes || !nodes.length){ return; }
  var cfg = styleConfig();
  var depth = aiForestDepth(nodes);
  var geo = chartGeometry(box.clientWidth || 720, depth);
  var root;
  if(nodes.length === 1){
    root = chartItem(nodes[0], 0, 0, 0, cfg, 'bySibling',
                     geo.maxLabel, geo.leafMax, depth, 0);
  }else{
    root = {
      name: '预览', symbol: 'none', label: { show: false },
      lineStyle: { opacity: 0 },
      children: nodes.map(function(node, index){
        return chartItem(node, 1, 0, index, cfg, null,
                         geo.maxLabel, geo.leafMax, depth, 0);
      })
    };
  }
  var opt = treeOption(root, cfg, geo);
  /* 预览不漫游，避免把弹窗里的图拖丢。 */
  opt.series[0].roam = false;
  opt.series[0].animationDuration = 300;
  disposeAiPreview();
  aiState.chart = window.echarts.init(box);
  aiState.chart.setOption(opt, true);
  setTimeout(function(){
    if(aiState.chart){ aiState.chart.resize(); }
  }, 30);
}

function aiRun(){
  if(aiState.busy){ return; }
  var topicEl = $('mapAiTopic');
  var topic = topicEl ? String(topicEl.value || '').trim() : '';
  if(!topic){
    showAiError('先写一个想生成导图的主题。');
    if(topicEl){ topicEl.focus(); }
    return;
  }
  var err = $('mapAiErr');
  if(err){ err.hidden = true; err.textContent = ''; }
  resetAiPreview();
  setAiBusy(true);
  var seq = ++aiState.seq;
  var purposeEl = $('mapAiPurpose');
  var depthEl = $('mapAiDepth');
  var breadthEl = $('mapAiBreadth');
  var payload = {
    topic: topic,
    purpose: purposeEl ? purposeEl.value : 'learning',
    depth: depthEl ? depthEl.value : 'standard',
    breadth: breadthEl ? (parseInt(breadthEl.value, 10) || 4) : 4
  };
  api('POST', API + '/ai-generate', payload).then(function(data){
    if(seq !== aiState.seq || !aiState.open){ return; }
    setAiBusy(false);
    if(!data.ok){
      showAiError(data.message || '生成失败了，请重试');
      return;
    }
    var nodes = Array.isArray(data.nodes) ? data.nodes : [];
    if(!nodes.length){
      showAiError('模型没有返回节点，请换一个说法重试。');
      return;
    }
    aiState.nodes = nodes;
    aiState.title = String(data.title || topic).slice(0, TITLE_MAX);
    var titleEl = $('mapAiPreviewTitle');
    if(titleEl){ titleEl.textContent = aiState.title; }
    var meta = [];
    if(data.nodeCount){ meta.push(data.nodeCount + ' 个节点'); }
    if(data.elapsed){ meta.push('用时 ' + data.elapsed + ' 秒'); }
    var metaEl = $('mapAiMeta');
    if(metaEl){ metaEl.textContent = meta.join(' · '); }
    var preview = $('mapAiPreview');
    if(preview){ preview.hidden = false; }
    var run = $('mapAiRun');
    if(run){ run.hidden = true; }
    var regen = $('mapAiRegen');
    if(regen){ regen.hidden = false; }
    var accept = $('mapAiAccept');
    if(accept){ accept.hidden = false; }
    renderAiPreview(nodes);
  });
}

function aiAccept(){
  if(!aiState.nodes || !aiState.nodes.length){ return; }
  var seed = { title: aiState.title, nodes: aiState.nodes };
  var accept = $('mapAiAccept');
  if(accept){ accept.disabled = true; accept.textContent = '保存中…'; }
  S.view = 'chart';
  createMap(seed).then(function(ok){
    if(accept && aiState.open){
      accept.disabled = false;
      accept.textContent = '用这张生成导图';
    }
    if(ok){ aiClose(); }
  });
}

function initEvents(){
  var newBtn = $('mapNewBtn');
  if(newBtn){ newBtn.addEventListener('click', function(){ createMap(); }); }
  var emptyNew = $('mapEmptyNew');
  if(emptyNew){ emptyNew.addEventListener('click', function(){ createMap(); }); }
  var aiBtn = $('mapAiBtn');
  if(aiBtn){ aiBtn.addEventListener('click', aiOpen); }
  var aiCloseBtn = $('mapAiClose');
  if(aiCloseBtn){ aiCloseBtn.addEventListener('click', aiClose); }
  var aiCancel = $('mapAiCancel');
  if(aiCancel){ aiCancel.addEventListener('click', aiClose); }
  var aiBackdrop = $('mapAiBackdrop');
  if(aiBackdrop){ aiBackdrop.addEventListener('click', aiClose); }
  var aiRunBtn = $('mapAiRun');
  if(aiRunBtn){ aiRunBtn.addEventListener('click', aiRun); }
  var aiRegenBtn = $('mapAiRegen');
  if(aiRegenBtn){ aiRegenBtn.addEventListener('click', aiRun); }
  var aiAcceptBtn = $('mapAiAccept');
  if(aiAcceptBtn){ aiAcceptBtn.addEventListener('click', aiAccept); }
  var aiTopic = $('mapAiTopic');
  if(aiTopic){
    aiTopic.addEventListener('keydown', function(e){
      if((e.ctrlKey || e.metaKey) && e.key === 'Enter'){
        e.preventDefault();
        aiRun();
      }
    });
  }
  var addRootBtn = $('mapAddRoot');
  if(addRootBtn){ addRootBtn.addEventListener('click', addRoot); }
  var retryBtn = $('mapRetryBtn');
  if(retryBtn){
    retryBtn.addEventListener('click', function(){
      if(S.dirty){ saveNow(); }
    });
  }
  var listRetry = $('mapListRetry');
  if(listRetry){
    listRetry.addEventListener('click', function(){
      S.mapsLoaded = false;
      loadMaps().then(function(ok){
        if(ok && !S.current && S.maps.length){ openMap(S.maps[0].id, { force:true }); }
      });
    });
  }
  var picker = $('mapPicker');
  if(picker){
    picker.addEventListener('change', function(){
      if(picker.value){ openMap(picker.value); }
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll('.seg-btn[data-view]'), function(btn){
    btn.addEventListener('click', function(){ setView(btn.getAttribute('data-view')); });
  });

  initTitle();
  initNodeBar();
  initStylePicker();
  initDepthToggle();
  initFullscreen();
  initExport();

  var chartBox = $('mapChart');
  if(chartBox){
    chartBox.addEventListener('dblclick', onChartDblclick);
    chartBox.addEventListener('wheel', onChartWheel, { passive:false, capture:true });
  }

  window.addEventListener('resize', function(){
    growAll();
    closeExportMenu();
    if(S.tab === 'maps' && S.view === 'chart'){ scheduleChartRender(180); }
    if(aiState.open && aiState.chart){ aiState.chart.resize(); }
  });
  document.addEventListener('visibilitychange', function(){
    if(document.hidden){ saveDraft(); saveNow(); }
  });
  window.addEventListener('pagehide', function(){
    if(S.current){ saveDraft(); saveNow(); }
  });
  window.addEventListener('beforeunload', function(e){
    if(S.dirty){ e.preventDefault(); e.returnValue = ''; }
  });
  window.addEventListener('tbthemechange', function(){
    if(S.view === 'chart'){ renderChart(); }
    if(aiState.open && aiState.nodes){ renderAiPreview(aiState.nodes); }
  });

  document.addEventListener('mousedown', function(e){
    if(chartMenu && !chartMenu.contains(e.target)){ closeChartMenu(); }
    var exportMenu = $('mapExportMenu');
    var exportBtn = $('mapExportBtn');
    if(exportMenu && !exportMenu.hidden
        && !exportMenu.contains(e.target)
        && !(exportBtn && (e.target === exportBtn || exportBtn.contains(e.target)))){
      closeExportMenu();
    }
  });
  document.addEventListener('keydown', function(e){
    if(e.isComposing || e.keyCode === 229){ return; }
    if(e.key === 'Escape'){
      if(exportMenuOpen()){ closeExportMenu(true); return; }
      if(aiState.open){ aiClose(); return; }
      if(chartMenu){ closeChartMenu(); }
      if(S.draft){ clearTempDraft(); }
      return;
    }
    var t = e.target;
    var tag = t && t.tagName ? String(t.tagName).toLowerCase() : '';
    var typing = tag === 'input' || tag === 'textarea' || tag === 'select' ||
                 (t && t.isContentEditable);
    if((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
        && (e.key === 'z' || e.key === 'Z')){
      if(!typing && S.tab === 'maps' && S.undo){
        e.preventDefault();
        undoDelete();
      }
      return;
    }
    if(S.tab !== 'maps' || S.view !== 'chart'){ return; }
    if(e.defaultPrevented || e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey){ return; }
    if(typing || tag === 'button' || tag === 'a'){ return; }
    e.preventDefault();
    closeChartMenu();
    if(S.selId){ addChild(S.selId); }
    else{ toast('先点选一个节点，再按 Tab 加子节点'); }
  });
}

function initTabs(){
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function(btn){
    btn.addEventListener('click', function(){
      setTab(btn.getAttribute('data-tab'), {});
    });
  });
  var deep = parseDeepLink();
  if(deep.tab === 'maps'){
    setTab('maps', { mapId:deep.mapId, fromUrl:true });
  }else{
    setTab('assistant', { fromUrl:true });
  }
}

function init(){
  if(!$('tabMaps')){ return; }
  S.style = readMapStyle();
  initEvents();
  initTabs();
}

init();
})();
