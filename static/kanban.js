/* 任务看板：三列展示、拖拽 / 按钮换状态、弹窗新建编辑、两步删除。
   所有用户内容都用 textContent 写入，不拼 innerHTML。 */
(function () {
  'use strict';

  var board = document.getElementById('board');
  var newBtn = document.getElementById('newBtn');
  var statEl = document.getElementById('stat');
  var editor = document.getElementById('editor');
  var form = document.getElementById('form');
  var editorTitle = document.getElementById('editorTitle');
  var fTitle = document.getElementById('fTitle');
  var fTitleMic = document.getElementById('fTitleMic');
  var fNote = document.getElementById('fNote');
  var fStatus = document.getElementById('fStatus');
  var fPriority = document.getElementById('fPriority');
  var fDifficulty = document.getElementById('fDifficulty');
  var fDue = document.getElementById('fDue');
  var fErr = document.getElementById('fErr');
  var editorDay = document.getElementById('editorDay');
  var dayPick = document.getElementById('dayPick');
  var dayPrev = document.getElementById('dayPrev');
  var dayNext = document.getElementById('dayNext');
  var dayToday = document.getElementById('dayToday');
  var dayHint = document.getElementById('dayHint');
  var viewDayBtn = document.getElementById('viewDay');
  var viewMonthBtn = document.getElementById('viewMonth');
  var dayNav = document.getElementById('dayNav');
  var monthNav = document.getElementById('monthNav');
  var monthPick = document.getElementById('monthPick');
  var monthPrev = document.getElementById('monthPrev');
  var monthNext = document.getElementById('monthNext');
  var monthToday = document.getElementById('monthToday');
  var monthHint = document.getElementById('monthHint');
  var monthViewEl = document.getElementById('monthView');
  var monthGrid = document.getElementById('monthGrid');
  var monthLegend = document.getElementById('monthLegend');
  var fCatPicker = document.getElementById('fCatPicker');
  var catMgrBtn = document.getElementById('catMgrBtn');
  var catDialog = document.getElementById('catDialog');
  var catList = document.getElementById('catList');
  var catNewName = document.getElementById('catNewName');
  var catNewColor = document.getElementById('catNewColor');
  var catAddBtn = document.getElementById('catAddBtn');
  var catErr = document.getElementById('catErr');
  var catCloseBtn = document.getElementById('catCloseBtn');
  var saveBtn = document.getElementById('saveBtn');
  var cancelBtn = document.getElementById('cancelBtn');
  var toastEl = document.getElementById('toast');

  var FALLBACK_CAT_COLORS = [
    { k: 'blue', n: '蓝' }, { k: 'cyan', n: '青' }, { k: 'green', n: '绿' },
    { k: 'yellow', n: '黄' }, { k: 'orange', n: '橙' }, { k: 'red', n: '红' },
    { k: 'pink', n: '粉' }, { k: 'purple', n: '紫' }, { k: 'gray', n: '灰' }
  ];
  var meta = {
    statuses: [], priorities: [], defaultPriority: 'p2',
    difficulties: [], defaultDifficulty: 'medium',
    titleMax: 120, noteMax: 1000, limit: 500,
    categories: [], catColors: [], catNameMax: 12, catMax: 20,
    holidays: {}
  };
  var tasks = [];
  var dayTasks = [];
  var order = [];
  var editing = null;
  var editCat = '';
  var busy = {};
  var toastTimer = null;
  var titleMicState = 'idle';
  var selectedDay = initialDay();
  var viewMode = initialView();
  var viewMonth = initialMonth();
  var createDay = selectedDay;
  var loaded = false;
  var KANBAN_SYNC_KEY = 'tb_kanban_sync_v1';
  var refreshTimer = null;
  var refreshing = false;
  var highlightTaskId = initialTaskId();

  function notifyKanban(reason) {
    var detail = { origin: 'kanban', reason: reason || '', at: Date.now() };
    try {
      localStorage.setItem(KANBAN_SYNC_KEY, JSON.stringify({
        origin: detail.origin, reason: detail.reason, at: detail.at, nonce: Math.random()
      }));
    } catch (e) { /* 隐私模式忽略 */ }
    try { document.dispatchEvent(new CustomEvent('tb-kanban-changed', { detail: detail })); }
    catch (e) { /* 老浏览器 */ }
  }

  newBtn.disabled = true;
  bindTitleMic();
  syncDayUI();

  function api(path, options) {
    var opts = options || {};
    var headers = { Accept: 'application/json' };
    if (opts.body) { headers['Content-Type'] = 'application/json'; }
    return fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body || null,
      credentials: 'same-origin'
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : {}; } catch (e) { data = null; }
        if (!res.ok || !data || data.ok === false) {
          var msg = data && data.message
            ? data.message
            : (res.status === 401 || res.status === 403
              ? '登录已失效，请刷新页面后重试。'
              : '请求失败（' + res.status + '）');
          throw new Error(msg);
        }
        return data;
      });
    });
  }

  function toast(message, bad) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastEl.classList.toggle('bad', !!bad);
    window.requestAnimationFrame(function () { toastEl.classList.add('show'); });
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toastEl.classList.remove('show');
      window.setTimeout(function () { toastEl.hidden = true; }, 200);
    }, 2400);
  }

  function bindTitleMic() {
    if (!fTitleMic) { return; }
    if (!window.TBASR) {
      fTitleMic.hidden = true;
      return;
    }
    window.TBASR.bind(fTitleMic, {
      input: fTitle,
      maxSeconds: 30,
      onError: function (message) { toast(message || '语音输入失败，请再试一次。', true); },
      onState: function (state) { titleMicState = state; }
    });
  }

  function labelOf(key) {
    for (var i = 0; i < meta.statuses.length; i++) {
      if (meta.statuses[i].k === key) { return meta.statuses[i].n; }
    }
    return key;
  }

  function priorityLabel(key) {
    for (var i = 0; i < meta.priorities.length; i++) {
      if (meta.priorities[i].k === key) { return meta.priorities[i].n; }
    }
    return key;
  }

  function priorityDesc(key) {
    for (var i = 0; i < meta.priorities.length; i++) {
      if (meta.priorities[i].k === key) { return meta.priorities[i].d || ''; }
    }
    return '';
  }

  function priorityRank() {
    var list = meta.priorities.length ? meta.priorities : [
      { k: 'p0' }, { k: 'p1' }, { k: 'p2' }, { k: 'p3' }
    ];
    var rank = {};
    for (var i = 0; i < list.length; i++) { rank[list[i].k] = i; }
    return rank;
  }

  function difficultyLabel(key) {
    for (var i = 0; i < meta.difficulties.length; i++) {
      if (meta.difficulties[i].k === key) { return meta.difficulties[i].n; }
    }
    return '';
  }

  function catColors() {
    return meta.catColors.length ? meta.catColors : FALLBACK_CAT_COLORS;
  }

  function catByKey(key) {
    if (!key) { return null; }
    for (var i = 0; i < meta.categories.length; i++) {
      if (meta.categories[i].k === key) { return meta.categories[i]; }
    }
    return null;
  }

  function fmtDay(d) {
    var m = String(d.getMonth() + 1);
    var day = String(d.getDate());
    if (m.length < 2) { m = '0' + m; }
    if (day.length < 2) { day = '0' + day; }
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function todayStr() { return fmtDay(new Date()); }

  function validDay(text) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) { return false; }
    var d = new Date(text + 'T00:00:00');
    return !isNaN(d.getTime()) && fmtDay(d) === text;
  }

  function initialDay() {
    var fromUrl = '';
    try { fromUrl = new URLSearchParams(window.location.search).get('day') || ''; } catch (e) {}
    return validDay(fromUrl) ? fromUrl : todayStr();
  }

  function validMonth(text) {
    if (!/^\d{4}-\d{2}$/.test(text)) { return false; }
    var y = parseInt(text.slice(0, 4), 10);
    var m = parseInt(text.slice(5, 7), 10);
    return y >= 1900 && y <= 2200 && m >= 1 && m <= 12;
  }

  // 只有显式带 ?view=month 才进月视图；从专注旋钮跳 /kanban 默认仍是日视图
  function initialView() {
    try {
      return new URLSearchParams(window.location.search).get('view') === 'month'
        ? 'month' : 'day';
    } catch (e) { return 'day'; }
  }

  function initialMonth() {
    var fromUrl = '';
    try { fromUrl = new URLSearchParams(window.location.search).get('month') || ''; } catch (e) {}
    if (validMonth(fromUrl)) { return fromUrl; }
    return validDay(selectedDay) ? selectedDay.slice(0, 7) : todayStr().slice(0, 7);
  }

  function initialTaskId() {
    try {
      var id = parseInt(new URLSearchParams(window.location.search).get('task') || '', 10);
      return id > 0 ? id : 0;
    } catch (e) { return 0; }
  }

  function monthDays(month) {
    var y = parseInt(month.slice(0, 4), 10);
    var m = parseInt(month.slice(5, 7), 10);
    var first = new Date(y, m - 1, 1);
    var offset = (first.getDay() + 6) % 7; // 周一是一周第一天
    var days = new Date(y, m, 0).getDate();
    return { y: y, m: m, offset: offset, days: days };
  }

  function dayFromParts(y, m, d) {
    var mm = m < 10 ? '0' + m : String(m);
    var dd = d < 10 ? '0' + d : String(d);
    return y + '-' + mm + '-' + dd;
  }

  function shiftMonth(month, delta) {
    var y = parseInt(month.slice(0, 4), 10);
    var m = parseInt(month.slice(5, 7), 10);
    var d = new Date(y, m - 1 + delta, 1);
    return d.getFullYear() + '-' + (d.getMonth() + 1 < 10 ? '0' : '') + (d.getMonth() + 1);
  }

  function defaultCreateDay() {
    if (viewMode !== 'month') { return selectedDay; }
    var today = todayStr();
    return today.slice(0, 7) === viewMonth ? today : viewMonth + '-01';
  }

  function shiftDay(day, delta) {
    var d = new Date(day + 'T00:00:00');
    if (isNaN(d.getTime())) { d = new Date(); }
    d.setDate(d.getDate() + delta);
    return fmtDay(d);
  }

  function relativeDay(day) {
    var today = todayStr();
    if (day === today) { return '今天'; }
    if (day === shiftDay(today, -1)) { return '昨天'; }
    if (day === shiftDay(today, 1)) { return '明天'; }
    return '';
  }

  function weekdayOf(day) {
    var names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    var d = new Date(day + 'T00:00:00');
    return isNaN(d.getTime()) ? '' : names[d.getDay()];
  }

  function taskDay(task) {
    return task.day || (task.createdAt || '').slice(0, 10);
  }

  function syncViewUI() {
    var isMonth = viewMode === 'month';
    viewDayBtn.classList.toggle('active', !isMonth);
    viewMonthBtn.classList.toggle('active', isMonth);
    viewDayBtn.setAttribute('aria-selected', String(!isMonth));
    viewMonthBtn.setAttribute('aria-selected', String(isMonth));
    dayNav.hidden = isMonth;
    monthNav.hidden = !isMonth;
    var showMonth = loaded && isMonth;
    board.hidden = showMonth;
    monthViewEl.hidden = !showMonth;
    monthLegend.hidden = !showMonth;
  }

  function syncMonthUI() {
    monthPick.value = viewMonth;
    monthToday.disabled = viewMonth === todayStr().slice(0, 7);
    monthHint.textContent = parseInt(viewMonth.slice(0, 4), 10) + ' 年 ' +
      parseInt(viewMonth.slice(5, 7), 10) + ' 月';
  }

  function syncDayUI() {
    dayPick.value = selectedDay;
    dayToday.disabled = selectedDay === todayStr();
    var rel = relativeDay(selectedDay);
    var week = weekdayOf(selectedDay);
    dayHint.textContent = rel ? (week ? rel + ' · ' + week : rel) : week;
    syncMonthUI();
    syncViewUI();
    try {
      var url = new URL(window.location.href);
      url.searchParams.set('day', selectedDay);
      url.searchParams.delete('task');
      if (viewMode === 'month') {
        url.searchParams.set('view', 'month');
        url.searchParams.set('month', viewMonth);
      } else {
        url.searchParams.delete('view');
        url.searchParams.delete('month');
      }
      window.history.replaceState(null, '', url.toString());
    } catch (e) {}
  }

  function setDay(day) {
    selectedDay = validDay(day) ? day : todayStr();
    syncDayUI();
    render();
  }

  function setView(mode) {
    viewMode = mode === 'month' ? 'month' : 'day';
    if (viewMode === 'month') { viewMonth = selectedDay.slice(0, 7); }
    syncDayUI();
    render();
  }

  function setMonth(month) {
    viewMonth = validMonth(month) ? month : todayStr().slice(0, 7);
    syncDayUI();
    render();
  }

  function openDay(day) {
    if (!validDay(day)) { return; }
    selectedDay = day;
    viewMode = 'day';
    syncDayUI();
    render();
  }

  function sortTasks(list, status) {
    var rank = priorityRank();
    return list.slice().sort(function (a, b) {
      var pa = rank[a.priority] == null ? 99 : rank[a.priority];
      var pb = rank[b.priority] == null ? 99 : rank[b.priority];
      if (pa !== pb) { return pa - pb; }
      if (status === 'done') {
        var ta = a.doneAt || a.updatedAt || a.createdAt || '';
        var tb = b.doneAt || b.updatedAt || b.createdAt || '';
        if (ta !== tb) { return ta < tb ? 1 : -1; }
        return (b.id || 0) - (a.id || 0);
      }
      var da = a.due || '9999-99-99';
      var db = b.due || '9999-99-99';
      if (da !== db) { return da < db ? -1 : 1; }
      var ua = a.updatedAt || a.createdAt || '';
      var ub = b.updatedAt || b.createdAt || '';
      if (ua !== ub) { return ua < ub ? 1 : -1; }
      return (b.id || 0) - (a.id || 0);
    });
  }

  function monthTasks() {
    return tasks.filter(function (t) { return taskDay(t).slice(0, 7) === viewMonth; });
  }

  function setStat() {
    var list = viewMode === 'month' ? monthTasks() : dayTasks;
    if (!list.length) {
      statEl.textContent = viewMode === 'month' ? '这个月还没有任务' : '这一天还没有任务';
      return;
    }
    var done = 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i].status === 'done') { done += 1; }
    }
    statEl.textContent = '共 ' + list.length + ' 项 · 已完成 ' + done + ' 项';
  }

  function metaChip(text, cls) {
    var el = document.createElement('span');
    el.className = 'chip' + (cls ? ' ' + cls : '');
    el.textContent = text;
    return el;
  }

  function makeCard(task) {
    var cat = catByKey(task.cat);
    var card = document.createElement('article');
    card.className = 'task p-' + task.priority +
      (cat ? ' has-cat cat-' + cat.c : '') +
      (task.status === 'done' ? ' is-done' : '');
    card.draggable = true;
    card.tabIndex = 0;
    card.dataset.id = String(task.id);
    card.setAttribute('aria-label', task.title + '，' + labelOf(task.status));

    var title = document.createElement('h3');
    title.textContent = task.title;
    card.appendChild(title);

    if (task.note) {
      var note = document.createElement('p');
      note.className = 'note';
      note.textContent = task.note;
      card.appendChild(note);
    }

    var metaRow = document.createElement('div');
    metaRow.className = 'meta';
    if (cat) {
      var catChip = metaChip(cat.n, 'cat-chip cat-' + cat.c);
      catChip.title = '分类：' + cat.n;
      metaRow.appendChild(catChip);
    }
    if (task.priority) {
      var pl = priorityLabel(task.priority);
      var pd = priorityDesc(task.priority);
      var pchip = metaChip(pl, 'pri-' + task.priority);
      pchip.title = '优先级：' + pl + (pd ? '（' + pd + '）' : '');
      metaRow.appendChild(pchip);
    }
    if (task.difficulty) {
      var dl = difficultyLabel(task.difficulty);
      if (dl) {
        var dchip = metaChip('难度 ' + dl, 'diff-' + task.difficulty);
        dchip.title = '难度：' + dl;
        metaRow.appendChild(dchip);
      }
    }
    if (task.due) {
      var late = task.status !== 'done' && task.due < todayStr();
      var chip = document.createElement('span');
      chip.className = 'chip due' + (late ? ' late' : '');
      var sameYear = task.due.slice(0, 4) === todayStr().slice(0, 4);
      chip.textContent = (late ? '已逾期 ' : '截止 ') + (sameYear ? task.due.slice(5) : task.due);
      chip.title = (late ? '已逾期：' : '截止日期：') + task.due;
      metaRow.appendChild(chip);
    }
    var focusMin = +task.focusMin || 0;
    var focusCount = +task.focusCount || 0;
    if (focusCount > 0) {
      var focusChip = metaChip(focusMin > 0
        ? '专注 ' + focusMin + ' 分钟 · ' + focusCount + ' 段'
        : '专注 ' + focusCount + ' 段', 'focus-stat');
      focusChip.title = '累计专注 ' + focusMin + ' 分钟，共 ' + focusCount + ' 段';
      metaRow.appendChild(focusChip);
    }
    if (metaRow.childNodes.length) { card.appendChild(metaRow); }

    var acts = document.createElement('div');
    acts.className = 'acts';

    if (task.status !== 'done') {
      var focusLink = document.createElement('a');
      focusLink.className = 'icon-btn focus-link';
      focusLink.textContent = '开始专注';
      focusLink.title = '立刻开始一段专注（用上次的时长），任务自动移到「进行中」；按住 Ctrl 点开完整专注台';
      focusLink.href = '/focus?k=' + encodeURIComponent(task.id) +
        '&task=' + encodeURIComponent(task.title) +
        '&day=' + encodeURIComponent(taskDay(task));
      focusLink.addEventListener('click', function (e) {
        // Ctrl / Cmd / Shift 点击保留原生链接行为，去完整专注台
        if (e && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) { return; }
        var w = window.TBFocusWidget;
        if (!w || typeof w.startKanban !== 'function') { return; }
        if (e) { e.preventDefault(); }
        w.startKanban({
          id: task.id,
          task: task.title,
          day: taskDay(task),
          due: task.due || '',
          status: task.status,
          statusLabel: labelOf(task.status),
          note: task.note || '',
          focusMin: task.focusMin || 0,
          focusCount: task.focusCount || 0
        });
      });
      acts.appendChild(focusLink);
    }

    var idx = order.indexOf(task.status);
    var left = document.createElement('button');
    left.type = 'button';
    left.className = 'icon-btn';
    left.textContent = '←';
    left.title = '移到上一列';
    left.setAttribute('aria-label', '把「' + task.title + '」移到上一列');
    left.disabled = idx <= 0;
    left.addEventListener('click', function () {
      if (idx > 0) { moveTask(task, order[idx - 1]); }
    });
    acts.appendChild(left);

    var right = document.createElement('button');
    right.type = 'button';
    right.className = 'icon-btn';
    right.textContent = '→';
    right.title = '移到下一列';
    right.setAttribute('aria-label', '把「' + task.title + '」移到下一列');
    right.disabled = idx < 0 || idx >= order.length - 1;
    right.addEventListener('click', function () {
      if (idx >= 0 && idx < order.length - 1) { moveTask(task, order[idx + 1]); }
    });
    acts.appendChild(right);

    var edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'icon-btn';
    edit.textContent = '✎';
    edit.title = '编辑';
    edit.setAttribute('aria-label', '编辑「' + task.title + '」');
    edit.addEventListener('click', function () { openEditor(task); });
    acts.appendChild(edit);

    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn';
    del.textContent = '×';
    del.title = '删除';
    del.setAttribute('aria-label', '删除「' + task.title + '」');
    del.addEventListener('click', function () { askDelete(del, task); });
    acts.appendChild(del);

    card.appendChild(acts);

    card.addEventListener('dragstart', function (e) {
      if (!e.dataTransfer) { return; }
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(task.id));
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', function () {
      card.classList.remove('dragging');
    });
    card.addEventListener('keydown', function (e) {
      if (e.target === card && e.key === 'Enter') {
        e.preventDefault();
        openEditor(task);
      }
    });

    return card;
  }

  function makeColumn(def) {
    var col = document.createElement('section');
    col.className = 'col status-' + def.k;

    var head = document.createElement('div');
    head.className = 'col-head';

    var dot = document.createElement('span');
    dot.className = 'dot';
    dot.setAttribute('aria-hidden', 'true');
    head.appendChild(dot);

    var name = document.createElement('span');
    name.className = 'col-title';
    name.textContent = def.n;
    head.appendChild(name);

    var list = sortTasks(dayTasks.filter(function (t) { return t.status === def.k; }), def.k);

    var count = document.createElement('span');
    count.className = 'count';
    count.textContent = String(list.length);
    head.appendChild(count);

    var add = document.createElement('button');
    add.type = 'button';
    add.className = 'col-add';
    add.textContent = '＋';
    add.title = '在「' + def.n + '」新建任务';
    add.setAttribute('aria-label', '在「' + def.n + '」新建任务');
    add.addEventListener('click', function () { openEditor(null, def.k); });
    head.appendChild(add);

    col.appendChild(head);

    var body = document.createElement('div');
    body.className = 'col-body';
    body.dataset.status = def.k;

    if (list.length) {
      for (var i = 0; i < list.length; i++) {
        body.appendChild(makeCard(list[i]));
      }
    } else {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '暂无任务';
      body.appendChild(empty);
    }

    body.addEventListener('dragover', function (e) {
      e.preventDefault();
      if (e.dataTransfer) { e.dataTransfer.dropEffect = 'move'; }
      body.classList.add('dragover');
    });
    body.addEventListener('dragleave', function (e) {
      if (!body.contains(e.relatedTarget)) { body.classList.remove('dragover'); }
    });
    body.addEventListener('drop', function (e) {
      e.preventDefault();
      body.classList.remove('dragover');
      var id = parseInt(e.dataTransfer ? e.dataTransfer.getData('text/plain') : '', 10);
      if (!id) { return; }
      var task = null;
      for (var j = 0; j < tasks.length; j++) {
        if (tasks[j].id === id) { task = tasks[j]; break; }
      }
      if (task && task.status !== def.k) { moveTask(task, def.k); }
    });

    col.appendChild(body);
    return col;
  }

  function heatLevel(count) {
    if (!count) { return 0; }
    if (count <= 2) { return 1; }
    if (count <= 4) { return 2; }
    if (count <= 7) { return 3; }
    return 4;
  }

  function makeMonthTask(task) {
    var cat = catByKey(task.cat);
    var row = document.createElement('button');
    row.type = 'button';
    row.className = 'mtask p-' + (task.priority || 'p2') +
      (cat ? ' has-cat cat-' + cat.c : '') +
      (task.status === 'done' ? ' is-done' : '');
    row.draggable = true;
    row.dataset.id = String(task.id);
    row.title = task.title + ' · ' + labelOf(task.status) + ' · ' +
      priorityLabel(task.priority) +
      (task.difficulty && difficultyLabel(task.difficulty)
        ? ' · 难度：' + difficultyLabel(task.difficulty) : '') +
      (cat ? ' · 分类：' + cat.n : '') +
      (task.due ? ' · 截止 ' + task.due : '');
    row.setAttribute('aria-label', '编辑任务：' + task.title);

    var tag = document.createElement('span');
    tag.className = 'mtag';
    tag.textContent = priorityLabel(task.priority);
    row.appendChild(tag);

    var title = document.createElement('span');
    title.className = 'mtitle';
    title.textContent = task.title;
    row.appendChild(title);

    row.addEventListener('click', function (e) {
      e.stopPropagation();
      openEditor(task);
    });
    row.addEventListener('dragstart', function (e) {
      if (!e.dataTransfer) { return; }
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(task.id));
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', function () {
      row.classList.remove('dragging');
    });
    return row;
  }

  function cellCategoryColors(list) {
    var counts = {};
    var order = [];
    for (var i = 0; i < list.length; i++) {
      var cat = catByKey(list[i].cat);
      if (!cat || !cat.c) { continue; }
      if (!counts[cat.c]) { counts[cat.c] = 0; order.push(cat.c); }
      counts[cat.c] += 1;
    }
    order.sort(function (a, b) { return counts[b] - counts[a]; });
    return order;
  }

  function holidayName(day) {
    if (meta.holidays && meta.holidays[day]) { return meta.holidays[day]; }
    var md = day.slice(5);
    if (md === '01-01') { return '元旦'; }
    if (md === '05-01' || md === '05-02') { return '劳动节'; }
    if (md === '10-01' || md === '10-02' || md === '10-03') { return '国庆'; }
    return '';
  }

  function makeMonthCell(day, isOut, byDay, dueByDay) {
    var cell = document.createElement('div');
    cell.className = 'mcell' + (isOut ? ' is-out' : '');
    cell.dataset.day = day;
    if (day === todayStr()) { cell.classList.add('is-today'); }
    var holiday = isOut ? '' : holidayName(day);
    if (holiday) { cell.classList.add('is-holiday'); }

    var list = isOut ? [] : (byDay[day] || []);
    if (!isOut) {
      var colors = cellCategoryColors(list);
      if (colors.length === 1) {
        cell.style.setProperty('--cell-bg',
          'linear-gradient(var(--kc-' + colors[0] + '-bg),var(--kc-' + colors[0] + '-bg)),var(--card)');
      } else if (colors.length > 1) {
        var stops = [];
        for (var ci = 0; ci < colors.length; ci++) {
          stops.push('var(--kc-' + colors[ci] + '-bg) ' +
            Math.round(ci * 100 / (colors.length - 1)) + '%');
        }
        cell.style.setProperty('--cell-bg',
          'linear-gradient(135deg,' + stops.join(',') + '),var(--card)');
      } else {
        var level = heatLevel(list.length);
        if (level) { cell.classList.add('heat-' + level); }
      }
    }

    var head = document.createElement('div');
    head.className = 'mhead';
    var num = document.createElement('span');
    num.className = 'mnum';
    num.textContent = String(parseInt(day.slice(8, 10), 10));
    head.appendChild(num);
    if (holiday) {
      var hb = document.createElement('span');
      hb.className = 'mholiday';
      hb.textContent = holiday;
      hb.title = '法定节假日：' + holiday;
      head.appendChild(hb);
    }
    if (!isOut) {
      var dueCount = (dueByDay[day] || []).length;
      if (dueCount) {
        var due = document.createElement('span');
        due.className = 'mdue';
        due.textContent = '截止 ' + dueCount;
        due.title = '有 ' + dueCount + ' 项任务在这一天截止';
        head.appendChild(due);
      }
    }
    cell.appendChild(head);

    if (!isOut && list.length) {
      var sorted = sortTasks(list, '');
      var box = document.createElement('div');
      box.className = 'mtasks';
      var maxRows = 4;
      for (var i = 0; i < sorted.length && i < maxRows; i++) {
        box.appendChild(makeMonthTask(sorted[i]));
      }
      cell.appendChild(box);
      if (sorted.length > maxRows) {
        var more = document.createElement('span');
        more.className = 'mmore';
        more.textContent = '+' + (sorted.length - maxRows) + ' 项';
        cell.appendChild(more);
      }
    }

    cell.addEventListener('click', function () { openDay(day); });
    cell.addEventListener('dragover', function (e) {
      if (isOut) { return; }
      e.preventDefault();
      if (e.dataTransfer) { e.dataTransfer.dropEffect = 'move'; }
      cell.classList.add('is-drop');
    });
    cell.addEventListener('dragleave', function (e) {
      if (!cell.contains(e.relatedTarget)) { cell.classList.remove('is-drop'); }
    });
    cell.addEventListener('drop', function (e) {
      e.preventDefault();
      cell.classList.remove('is-drop');
      if (isOut) { return; }
      var id = parseInt(e.dataTransfer ? e.dataTransfer.getData('text/plain') : '', 10);
      if (!id) { return; }
      var task = null;
      for (var j = 0; j < tasks.length; j++) {
        if (tasks[j].id === id) { task = tasks[j]; break; }
      }
      if (task) { moveTaskDay(task, day); }
    });
    return cell;
  }

  function renderMonth() {
    var info = monthDays(viewMonth);
    var byDay = {};
    var dueByDay = {};
    for (var i = 0; i < tasks.length; i++) {
      var t = tasks[i];
      var d = taskDay(t);
      if (d.slice(0, 7) === viewMonth) {
        if (!byDay[d]) { byDay[d] = []; }
        byDay[d].push(t);
      }
      if (t.due && t.due.slice(0, 7) === viewMonth) {
        if (!dueByDay[t.due]) { dueByDay[t.due] = []; }
        dueByDay[t.due].push(t);
      }
    }

    monthGrid.textContent = '';
    var weekNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    for (var w = 0; w < 7; w++) {
      var wh = document.createElement('div');
      wh.className = 'mweek' + (w >= 5 ? ' weekend' : '');
      wh.textContent = weekNames[w];
      monthGrid.appendChild(wh);
    }

    var prev = monthDays(shiftMonth(viewMonth, -1));
    for (var p = 0; p < info.offset; p++) {
      var pday = dayFromParts(prev.y, prev.m, prev.days - info.offset + p + 1);
      monthGrid.appendChild(makeMonthCell(pday, true, byDay, dueByDay));
    }
    for (var cur = 1; cur <= info.days; cur++) {
      var cday = dayFromParts(info.y, info.m, cur);
      monthGrid.appendChild(makeMonthCell(cday, false, byDay, dueByDay));
    }
    var totalCells = Math.ceil((info.offset + info.days) / 7) * 7;
    var next = monthDays(shiftMonth(viewMonth, 1));
    var trailing = totalCells - info.offset - info.days;
    for (var n = 1; n <= trailing; n++) {
      var nday = dayFromParts(next.y, next.m, n);
      monthGrid.appendChild(makeMonthCell(nday, true, byDay, dueByDay));
    }
  }

  function renderLegend() {
    monthLegend.textContent = '';
    meta.categories.forEach(function (cat) {
      var item = document.createElement('span');
      item.className = 'legend-item';
      var dot = document.createElement('span');
      dot.className = 'cat-dot cat-' + cat.c;
      var name = document.createElement('span');
      name.textContent = cat.n;
      item.appendChild(dot);
      item.appendChild(name);
      monthLegend.appendChild(item);
    });
    if (!meta.categories.length) {
      var empty = document.createElement('span');
      empty.className = 'day-hint';
      empty.textContent = '还没有分类';
      monthLegend.appendChild(empty);
    }
    var monthList = monthTasks();
    var doneCount = 0;
    for (var mi = 0; mi < monthList.length; mi++) {
      if (monthList[mi].status === 'done') { doneCount += 1; }
    }
    var stats = document.createElement('span');
    stats.className = 'legend-stats';
    stats.title = '当前查看月份的任务完成情况';
    var doneStat = document.createElement('span');
    doneStat.className = 'legend-stat done';
    doneStat.textContent = '已完成 ' + doneCount;
    var todoStat = document.createElement('span');
    todoStat.className = 'legend-stat todo';
    todoStat.textContent = '未完成 ' + (monthList.length - doneCount);
    stats.appendChild(doneStat);
    stats.appendChild(todoStat);
    monthLegend.appendChild(stats);
    var mgr = document.createElement('button');
    mgr.type = 'button';
    mgr.className = 'legend-mgr';
    mgr.textContent = meta.categories.length ? '管理分类' : '＋ 添加分类';
    mgr.addEventListener('click', function () { openCatMgr(); });
    monthLegend.appendChild(mgr);
  }

  function render() {
    if (viewMode === 'month') {
      renderLegend();
      renderMonth();
    } else {
      dayTasks = tasks.filter(function (t) { return taskDay(t) === selectedDay; });
      board.textContent = '';
      for (var i = 0; i < meta.statuses.length; i++) {
        board.appendChild(makeColumn(meta.statuses[i]));
      }
    }
    setStat();
    syncViewUI();
  }

  function moveTaskDay(task, day) {
    if (!task || busy[task.id] || !validDay(day) || taskDay(task) === day) { return; }
    var prevRaw = task.day;
    busy[task.id] = true;
    task.day = day;
    render();
    api('/kanban/api/tasks/' + task.id, {
      method: 'PATCH',
      body: JSON.stringify({ patch: { day: day } })
    }).then(function (data) {
      delete busy[task.id];
      replaceTask(data.item);
      render();
      notifyKanban('move-day');
      toast('已移到 ' + day);
    }).catch(function (err) {
      delete busy[task.id];
      task.day = prevRaw;
      render();
      toast(err.message, true);
    });
  }

  function replaceTask(item) {
    for (var i = 0; i < tasks.length; i++) {
      if (tasks[i].id === item.id) {
        tasks[i] = item;
        return;
      }
    }
  }

  function moveTask(task, status) {
    if (!task || busy[task.id] || !status || task.status === status) { return; }
    var prev = task.status;
    busy[task.id] = true;
    task.status = status;
    render();
    api('/kanban/api/tasks/' + task.id, {
      method: 'PATCH',
      body: JSON.stringify({ patch: { status: status } })
    }).then(function (data) {
      delete busy[task.id];
      replaceTask(data.item);
      render();
      notifyKanban('move');
      toast('已移到「' + labelOf(status) + '」');
    }).catch(function (err) {
      delete busy[task.id];
      task.status = prev;
      render();
      toast(err.message, true);
    });
  }

  function showFormError(message) {
    fErr.textContent = message;
    fErr.hidden = false;
  }

  function fillSelects() {
    fStatus.textContent = '';
    meta.statuses.forEach(function (item) {
      var opt = document.createElement('option');
      opt.value = item.k;
      opt.textContent = item.n;
      fStatus.appendChild(opt);
    });
    fPriority.textContent = '';
    meta.priorities.forEach(function (item) {
      var opt = document.createElement('option');
      opt.value = item.k;
      opt.textContent = item.d ? item.n + ' · ' + item.d : item.n;
      fPriority.appendChild(opt);
    });
    fDifficulty.textContent = '';
    meta.difficulties.forEach(function (item) {
      var opt = document.createElement('option');
      opt.value = item.k;
      opt.textContent = item.n;
      fDifficulty.appendChild(opt);
    });
  }

  function makeCatOption(key, name, color, on) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cat-opt cat-' + color + (on ? ' on' : '');
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    btn.dataset.cat = key;
    var dot = document.createElement('span');
    dot.className = 'cat-dot';
    btn.appendChild(dot);
    var text = document.createElement('span');
    text.textContent = name;
    btn.appendChild(text);
    btn.addEventListener('click', function () {
      editCat = key;
      renderCatPicker();
    });
    return btn;
  }

  function renderCatPicker() {
    if (!fCatPicker) { return; }
    if (editCat && !catByKey(editCat)) { editCat = ''; }
    var isNew = !editing;
    // 新建任务默认选中第一个分类，不提供「未分类」；编辑已有任务仍可保留 / 切回未分类
    if (isNew && !editCat && meta.categories.length) {
      editCat = meta.categories[0].k;
    }
    fCatPicker.textContent = '';
    if (!isNew || !meta.categories.length) {
      fCatPicker.appendChild(makeCatOption('', '未分类', 'gray', editCat === ''));
    }
    meta.categories.forEach(function (cat) {
      fCatPicker.appendChild(makeCatOption(cat.k, cat.n, cat.c, editCat === cat.k));
    });
  }

  function showCatErr(message) {
    catErr.textContent = message || '';
    catErr.hidden = !message;
  }

  function fillColorSelect(sel, selected) {
    if (!sel) { return; }
    sel.textContent = '';
    var list = catColors();
    var found = false;
    list.forEach(function (col) {
      var opt = document.createElement('option');
      opt.value = col.k;
      opt.textContent = col.n;
      if (col.k === selected) { found = true; }
      sel.appendChild(opt);
    });
    sel.value = found ? selected : (list[0] ? list[0].k : 'blue');
  }

  function renderCatMgr() {
    if (!catList) { return; }
    catList.textContent = '';
    if (!meta.categories.length) {
      var empty = document.createElement('div');
      empty.className = 'cat-mgr-empty';
      empty.textContent = '还没有分类，在下面新建一个。';
      catList.appendChild(empty);
    }
    meta.categories.forEach(function (cat) {
      var row = document.createElement('div');
      row.className = 'cat-mgr-item';
      var dot = document.createElement('span');
      dot.className = 'cat-dot cat-' + cat.c;
      row.appendChild(dot);

      var nameIn = document.createElement('input');
      nameIn.type = 'text';
      nameIn.className = 'cat-name';
      nameIn.maxLength = meta.catNameMax || 12;
      nameIn.value = cat.n;
      nameIn.setAttribute('aria-label', '分类名称');
      nameIn.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); nameIn.blur(); }
      });
      nameIn.addEventListener('change', function () {
        var value = nameIn.value.trim();
        if (!value) { showCatErr('分类名字不能空着。'); renderCatMgr(); return; }
        if (value === cat.n) { showCatErr(''); return; }
        patchCategory(cat.k, { name: value });
      });
      row.appendChild(nameIn);

      var colorSel = document.createElement('select');
      colorSel.className = 'cat-color-sel';
      colorSel.setAttribute('aria-label', '分类颜色');
      fillColorSelect(colorSel, cat.c);
      colorSel.addEventListener('change', function () {
        patchCategory(cat.k, { color: colorSel.value });
      });
      row.appendChild(colorSel);

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'cat-del';
      del.textContent = '删除';
      del.title = '删除这个分类，里面的任务会变回未分类';
      del.addEventListener('click', function () { askDeleteCat(del, cat); });
      row.appendChild(del);
      catList.appendChild(row);
    });
  }

  function openCatMgr() {
    showCatErr('');
    catNewName.value = '';
    catNewName.maxLength = meta.catNameMax || 12;
    fillColorSelect(catNewColor, 'blue');
    renderCatMgr();
    if (!catDialog.open) { catDialog.showModal(); }
    window.setTimeout(function () { try { catNewName.focus(); } catch (e) {} }, 30);
  }

  function applyCats(list, deletedKey) {
    meta.categories = Array.isArray(list) ? list : [];
    if (deletedKey) {
      tasks.forEach(function (t) { if (t.cat === deletedKey) { t.cat = ''; } });
      if (editCat === deletedKey) { editCat = ''; }
    }
    if (editCat && !catByKey(editCat)) { editCat = ''; }
    renderCatPicker();
    if (catDialog.open) { renderCatMgr(); }
    renderLegend();
    if (loaded) { render(); }
  }

  function patchCategory(key, patch) {
    showCatErr('');
    api('/kanban/api/cats/' + encodeURIComponent(key), {
      method: 'PATCH',
      body: JSON.stringify(patch)
    }).then(function (data) {
      applyCats(data.categories);
      notifyKanban('cats');
    }).catch(function (err) {
      showCatErr(err.message);
      renderCatMgr();
    });
  }

  function addCategory() {
    var name = catNewName.value.trim();
    if (!name) {
      showCatErr('给分类起个名字。');
      catNewName.focus();
      return;
    }
    showCatErr('');
    catAddBtn.disabled = true;
    api('/kanban/api/cats', {
      method: 'POST',
      body: JSON.stringify({ name: name, color: catNewColor.value || 'blue' })
    }).then(function (data) {
      catAddBtn.disabled = false;
      catNewName.value = '';
      applyCats(data.categories);
      notifyKanban('cats');
      toast('已新建分类「' + (data.item ? data.item.n : name) + '」');
      try { catNewName.focus(); } catch (e) {}
    }).catch(function (err) {
      catAddBtn.disabled = false;
      showCatErr(err.message);
    });
  }

  function askDeleteCat(btn, cat) {
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.classList.add('confirm');
      btn.textContent = '确认删除';
      btn.title = '再点一次删除，里面的任务会变回未分类';
      window.clearTimeout(btn._t);
      btn._t = window.setTimeout(function () {
        if (!btn.isConnected) { return; }
        btn.dataset.armed = '';
        btn.classList.remove('confirm');
        btn.textContent = '删除';
      }, 3000);
      return;
    }
    window.clearTimeout(btn._t);
    btn.disabled = true;
    api('/kanban/api/cats/' + encodeURIComponent(cat.k), { method: 'DELETE' }).then(function (data) {
      applyCats(data.categories, cat.k);
      notifyKanban('cats');
      toast('已删除分类「' + cat.n + '」');
    }).catch(function (err) {
      btn.disabled = false;
      showCatErr(err.message);
    });
  }

  function openEditor(task, presetStatus, presetDay) {
    if (!meta.statuses.length) {
      toast('还在加载，稍等一下。', true);
      return;
    }
    editing = task || null;
    createDay = task ? selectedDay : (presetDay || defaultCreateDay());
    editorTitle.textContent = task ? '编辑任务' : '新建任务';
    fTitle.value = task ? task.title : '';
    fNote.value = task ? (task.note || '') : '';
    fStatus.value = task ? task.status : (presetStatus || 'todo');
    fPriority.value = task ? task.priority : (meta.defaultPriority || 'p2');
    fDifficulty.value = task
      ? (task.difficulty || meta.defaultDifficulty || 'medium')
      : (meta.defaultDifficulty || 'medium');
    fDue.value = task ? (task.due || '') : '';
    editCat = task ? (task.cat || '') : '';
    renderCatPicker();
    editorDay.hidden = !!task;
    editorDay.textContent = task ? '' : '任务会记在 ' + createDay + '。';
    fErr.hidden = true;
    fErr.textContent = '';
    saveBtn.disabled = false;
    saveBtn.textContent = '保存';
    if (!editor.open) { editor.showModal(); }
    window.setTimeout(function () { fTitle.focus(); fTitle.select(); }, 30);
  }

  function askDelete(btn, task) {
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.classList.add('confirm');
      btn.textContent = '确认删除';
      btn.title = '再点一次删除';
      window.clearTimeout(btn._t);
      btn._t = window.setTimeout(function () {
        if (!btn.isConnected) { return; }
        btn.dataset.armed = '';
        btn.classList.remove('confirm');
        btn.textContent = '×';
        btn.title = '删除';
      }, 3000);
      return;
    }
    window.clearTimeout(btn._t);
    btn.disabled = true;
    api('/kanban/api/tasks/' + task.id, { method: 'DELETE' }).then(function () {
      tasks = tasks.filter(function (t) { return t.id !== task.id; });
      render();
      notifyKanban('delete');
      toast('已删除');
    }).catch(function (err) {
      btn.disabled = false;
      toast(err.message, true);
    });
  }

  function showBoardError(message) {
    board.textContent = '';
    var box = document.createElement('div');
    box.className = 'board-error';
    var text = document.createElement('div');
    text.textContent = message || '加载失败。';
    box.appendChild(text);
    var retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn sm';
    retry.style.marginTop = '10px';
    retry.textContent = '重试';
    retry.addEventListener('click', function () { load(); });
    box.appendChild(retry);
    board.appendChild(box);
  }

  function applyData(data) {
    meta.statuses = Array.isArray(data.statuses) ? data.statuses : [];
    meta.priorities = Array.isArray(data.priorities) ? data.priorities : [];
    meta.defaultPriority = data.defaultPriority || 'p2';
    meta.difficulties = Array.isArray(data.difficulties) ? data.difficulties : [];
    meta.defaultDifficulty = data.defaultDifficulty || 'medium';
    meta.titleMax = data.titleMax || 120;
    meta.noteMax = data.noteMax || 1000;
    meta.limit = data.limit || 500;
    meta.categories = Array.isArray(data.categories) ? data.categories : [];
    meta.catColors = Array.isArray(data.catColors) && data.catColors.length
      ? data.catColors : FALLBACK_CAT_COLORS.slice();
    meta.catNameMax = data.catNameMax || 12;
    meta.catMax = data.catMax || 20;
    meta.holidays = data.holidays && typeof data.holidays === 'object'
      ? data.holidays : {};
    tasks = Array.isArray(data.items) ? data.items : [];
    order = meta.statuses.map(function (s) { return s.k; });
    fTitle.maxLength = meta.titleMax;
    fNote.maxLength = meta.noteMax;
    fillSelects();
    renderCatPicker();
    newBtn.disabled = false;
    loaded = true;
    if (highlightTaskId && viewMode === 'day') {
      for (var hi = 0; hi < tasks.length; hi++) {
        if (tasks[hi].id === highlightTaskId) {
          selectedDay = taskDay(tasks[hi]);
          break;
        }
      }
    }
    syncDayUI();
    render();
    flashTask();
  }

  // 从每日笔记等页面 ?task=ID 跳过来：切到任务那天，滚动到卡片并闪一下高亮。
  function flashTask() {
    var id = highlightTaskId;
    if (!id) { return; }
    var exists = false;
    for (var i = 0; i < tasks.length; i++) {
      if (tasks[i].id === id) { exists = true; break; }
    }
    if (!exists) { highlightTaskId = 0; return; }
    highlightTaskId = 0;
    if (viewMode !== 'day') { return; }
    var card = board.querySelector('.task[data-id="' + id + '"]');
    if (!card) { return; }
    if (card.scrollIntoView) {
      try { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      catch (e) { card.scrollIntoView(); }
    }
    card.classList.add('is-flash');
    window.setTimeout(function () { card.classList.remove('is-flash'); }, 3600);
  }

  function load() {
    board.textContent = '';
    var loading = document.createElement('div');
    loading.className = 'loading';
    loading.textContent = '加载中……';
    board.appendChild(loading);
    api('/kanban/api/tasks').then(function (data) {
      applyData(data);
    }).catch(function (err) {
      showBoardError(err.message);
    });
  }

  // 本页 / 专注面板 / 其他标签页改过任务后，静默重拉，不打断当前选中的日期
  function refresh() {
    if (refreshing) { return; }
    refreshing = true;
    api('/kanban/api/tasks').then(function (data) {
      refreshing = false;
      applyData(data);
    }).catch(function () {
      refreshing = false;
    });
  }

  function scheduleRefresh() {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(refresh, 250);
  }

  newBtn.addEventListener('click', function () { openEditor(null, 'todo'); });
  viewDayBtn.addEventListener('click', function () { if (viewMode !== 'day') { setView('day'); } });
  viewMonthBtn.addEventListener('click', function () { if (viewMode !== 'month') { setView('month'); } });
  dayPick.addEventListener('change', function () { setDay(dayPick.value); });
  dayPrev.addEventListener('click', function () { setDay(shiftDay(selectedDay, -1)); });
  dayNext.addEventListener('click', function () { setDay(shiftDay(selectedDay, 1)); });
  dayToday.addEventListener('click', function () { setDay(todayStr()); });
  monthPrev.addEventListener('click', function () { setMonth(shiftMonth(viewMonth, -1)); });
  monthNext.addEventListener('click', function () { setMonth(shiftMonth(viewMonth, 1)); });
  monthToday.addEventListener('click', function () { setMonth(todayStr().slice(0, 7)); });
  monthPick.addEventListener('change', function () {
    if (validMonth(monthPick.value)) { setMonth(monthPick.value); } else { syncMonthUI(); }
  });
  cancelBtn.addEventListener('click', function () { editor.close(); });
  editor.addEventListener('close', function () {
    editing = null;
    if (titleMicState === 'rec' && window.TBASR && window.TBASR.recording()) {
      try { window.TBASR.cancel(); } catch (e) { /* 忽略 */ }
    }
    titleMicState = 'idle';
  });
  editor.addEventListener('click', function (e) {
    if (e.target === editor) { editor.close(); }
  });
  catMgrBtn.addEventListener('click', function () { openCatMgr(); });
  catAddBtn.addEventListener('click', function () { addCategory(); });
  catNewName.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); addCategory(); }
  });
  catCloseBtn.addEventListener('click', function () { catDialog.close(); });
  catDialog.addEventListener('click', function (e) {
    if (e.target === catDialog) { catDialog.close(); }
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var title = fTitle.value.trim();
    if (!title) {
      showFormError('给任务起个名字。');
      fTitle.focus();
      return;
    }
    if (title.length > meta.titleMax) {
      showFormError('标题太长了，控制在 ' + meta.titleMax + ' 个字以内。');
      fTitle.focus();
      return;
    }
    if (fNote.value.length > meta.noteMax) {
      showFormError('备注太长了，控制在 ' + meta.noteMax + ' 个字以内。');
      fNote.focus();
      return;
    }
    var payload = {
      title: title,
      note: fNote.value,
      status: fStatus.value,
      priority: fPriority.value,
      difficulty: fDifficulty.value,
      cat: editCat,
      due: fDue.value || ''
    };
    var wasEditing = !!editing;
    if (!wasEditing) { payload.day = createDay || selectedDay; }
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
    fErr.hidden = true;

    var request = editing
      ? api('/kanban/api/tasks/' + editing.id, {
        method: 'PATCH',
        body: JSON.stringify({ patch: payload })
      })
      : api('/kanban/api/tasks', {
        method: 'POST',
        body: JSON.stringify(payload)
      });

    request.then(function (data) {
      if (wasEditing) { replaceTask(data.item); }
      else { tasks.unshift(data.item); }
      editor.close();
      render();
      notifyKanban(wasEditing ? 'edit' : 'create');
      toast(wasEditing ? '已保存' : '已新建');
    }).catch(function (err) {
      saveBtn.disabled = false;
      saveBtn.textContent = '保存';
      showFormError(err.message);
    });
  });

  document.addEventListener('tb-kanban-changed', function (e) {
    if (e && e.detail && e.detail.origin === 'kanban') { return; }
    scheduleRefresh();
  });
  window.addEventListener('storage', function (e) {
    if (e.key === KANBAN_SYNC_KEY) { scheduleRefresh(); }
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { scheduleRefresh(); }
  });
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) { scheduleRefresh(); }
  });

  load();
})();
