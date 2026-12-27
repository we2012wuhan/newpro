/* 项目管理工作台前端逻辑。所有动态文本都用 textContent / DOM API 写入，不拼 innerHTML。 */
(function () {
  'use strict';

  var LAST_KEY = 'tb_pm_last_v1';
  var META = null;
  var S = {
    projects: [],
    pid: null,
    detail: null,
    tab: 'overview',
    collapsed: {},
    riskCell: null,
    riskStatus: 'all',
    issueKind: 'all',
    issueHideClosed: false
  };
  var editing = {};
  var confirmResolve = null;
  var toastTimer = null;
  var PROB_OPTS = [
    { k: '1', n: '1 · 极低' },
    { k: '2', n: '2 · 较低' },
    { k: '3', n: '3 · 中等' },
    { k: '4', n: '4 · 较高' },
    { k: '5', n: '5 · 极高' }
  ];

  // ---------------- 基础工具 ----------------
  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function btn(text, cls, onClick, title) {
    var b = el('button', cls, text);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function clampPct(n) {
    n = Number(n || 0);
    if (!isFinite(n)) n = 0;
    return Math.max(0, Math.min(100, Math.round(n)));
  }

  function fmtHours(n) {
    n = Number(n || 0);
    if (!isFinite(n)) n = 0;
    return String(Math.round(n * 100) / 100);
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function api(url, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(url, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || !data.ok) {
          var err = new Error(data.message || ('请求失败（' + res.status + '）'));
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  function toast(msg, bad) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.toggle('bad', !!bad);
    t.hidden = false;
    requestAnimationFrame(function () { t.classList.add('show'); });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      t.classList.remove('show');
      setTimeout(function () { t.hidden = true; }, 200);
    }, 2400);
  }

  function showErr(id, msg) {
    var node = $(id);
    node.textContent = msg;
    node.hidden = false;
  }

  function hideErr(id) {
    var node = $(id);
    node.textContent = '';
    node.hidden = true;
  }

  function openDlg(id) {
    var d = $(id);
    if (d.showModal) { if (!d.open) d.showModal(); }
    else d.setAttribute('open', '');
  }

  function closeDlg(id) {
    var d = $(id);
    if (d.close) { if (d.open) d.close(); }
    else d.removeAttribute('open');
  }

  function askConfirm(title, msg, okText) {
    return new Promise(function (resolve) {
      if (confirmResolve) {
        var prev = confirmResolve;
        confirmResolve = null;
        closeDlg('confirmDlg');
        prev(false);
      }
      confirmResolve = resolve;
      $('confirmTitle').textContent = title;
      $('confirmMsg').textContent = msg;
      var ok = $('confirmOkBtn');
      ok.textContent = okText || '确定';
      ok.className = 'btn danger';
      openDlg('confirmDlg');
    });
  }

  function settleConfirm(value) {
    var r = confirmResolve;
    confirmResolve = null;
    closeDlg('confirmDlg');
    if (r) r(value);
  }

  // ---------------- 枚举与选项 ----------------
  function metaOpts(key) { return (META && META[key]) || []; }

  function labelOf(key, k) {
    var list = metaOpts(key);
    for (var i = 0; i < list.length; i++) {
      if (list[i].k === k) return list[i].n;
    }
    return k || '';
  }

  function fillSelect(sel, opts, value) {
    sel.textContent = '';
    opts.forEach(function (it) {
      var o = el('option', '', it.n);
      o.value = it.k;
      sel.appendChild(o);
    });
    sel.value = value;
    if (sel.selectedIndex < 0 && sel.options.length) sel.selectedIndex = 0;
  }

  function levelOf(score) {
    if (score >= 15) return 'high';
    if (score >= 8) return 'medium';
    return 'low';
  }

  function levelName(level) {
    return level === 'high' ? '高' : (level === 'medium' ? '中' : '低');
  }

  // ---------------- 数据加载 ----------------
  function loadMeta() {
    return api('/pm/api/meta').then(function (d) { META = d; });
  }

  function loadProjects() {
    return api('/pm/api/projects').then(function (d) {
      S.projects = d.items || [];
      renderSidebar();
    });
  }

  function loadDetail(pid, noRender) {
    return api('/pm/api/projects/' + encodeURIComponent(pid)).then(function (d) {
      if (S.pid !== pid) return d;
      S.detail = d;
      if (!noRender) renderWork();
      return d;
    });
  }

  function pickProject(pid) {
    S.pid = pid;
    S.tab = 'overview';
    S.riskCell = null;
    S.riskStatus = 'all';
    S.issueKind = 'all';
    S.issueHideClosed = false;
    S.collapsed = {};
    try { localStorage.setItem(LAST_KEY, String(pid)); } catch (e) {}
  }

  function refreshAll() {
    return loadProjects().then(function () {
      if (!S.pid) { S.detail = null; renderWork(); return null; }
      return loadDetail(S.pid, true).catch(function (e) {
        if (e.status === 404) {
          if (S.projects.length) {
            pickProject(S.projects[0].id);
            return loadDetail(S.pid, true);
          }
          S.pid = null;
          S.detail = null;
        } else {
          throw e;
        }
        return null;
      });
    }).then(function () {
      renderSidebar();
      renderWork();
    }).catch(function (e) {
      toast(e.message, true);
    });
  }

  // ---------------- 左侧项目列表 ----------------
  function renderSidebar() {
    var list = $('plist');
    list.textContent = '';
    $('projCount').textContent = S.projects.length ? (S.projects.length + ' 个') : '';
    if (!S.projects.length) {
      list.appendChild(el('div', 'side-empty', '还没有项目。点上面「新建项目」，把一件正在推进的事当项目管起来。'));
      return;
    }
    S.projects.forEach(function (p) {
      var item = el('button', 'pitem' + (p.id === S.pid ? ' is-on' : '') + (p.status === 'done' ? ' is-done' : ''));
      item.type = 'button';
      item.setAttribute('aria-pressed', p.id === S.pid ? 'true' : 'false');
      var top = el('div', 'pitem-top');
      top.appendChild(el('span', 'pitem-title', p.title));
      top.appendChild(el('span', 'badge st-' + p.status, labelOf('projectStatuses', p.status)));
      item.appendChild(top);
      var sm = p.summary || {};
      var meta = el('div', 'pitem-meta');
      meta.appendChild(el('span', '', '进度 ' + clampPct(sm.progress) + '%'));
      meta.appendChild(el('span', '', '工时 ' + fmtHours(sm.hours) + 'h'));
      if (sm.risksOpen) {
        meta.appendChild(el('span', '', '风险 ' + sm.risksOpen + (sm.risksHigh ? '（高 ' + sm.risksHigh + '）' : '')));
      }
      if (sm.issuesOpen) meta.appendChild(el('span', '', '问题 ' + sm.issuesOpen));
      item.appendChild(meta);
      var bar = el('div', 'pitem-bar');
      var fill = el('i');
      fill.style.width = clampPct(sm.progress) + '%';
      bar.appendChild(fill);
      item.appendChild(bar);
      item.addEventListener('click', function () { selectProject(p.id); });
      list.appendChild(item);
    });
  }

  function selectProject(pid) {
    if (S.pid === pid && S.detail) return;
    pickProject(pid);
    S.detail = null;
    renderSidebar();
    var work = $('work');
    work.textContent = '';
    work.appendChild(el('div', 'loading', '加载项目……'));
    loadDetail(pid).catch(function (e) {
      toast(e.message, true);
      renderWork();
    });
  }

  // ---------------- 工作区骨架 ----------------
  function renderWork() {
    var work = $('work');
    work.textContent = '';
    if (!S.detail) { renderEmpty(work); return; }
    var d = S.detail;
    var p = d.project;
    var s = d.summary || {};

    var head = el('section', 'phead');
    var top = el('div', 'phead-top');
    var titleWrap = el('div', 'phead-title');
    titleWrap.appendChild(el('h2', '', p.title));
    titleWrap.appendChild(el('span', 'badge st-' + p.status, labelOf('projectStatuses', p.status)));
    top.appendChild(titleWrap);
    var acts = el('div', 'phead-acts');
    acts.appendChild(btn('编辑项目', 'btn ghost sm', function () { openProjectDialog(p); }));
    acts.appendChild(btn('删除项目', 'btn danger sm', function () { deleteProject(p); }));
    top.appendChild(acts);
    head.appendChild(top);

    var meta = el('div', 'phead-meta');
    meta.appendChild(el('span', '', '负责人：' + (p.owner || '未填')));
    meta.appendChild(el('span', '', '开始：' + (p.startDate || '未填')));
    meta.appendChild(el('span', '', '目标：' + (p.targetDate || '未填')));
    if (p.updatedAt) meta.appendChild(el('span', '', '更新：' + p.updatedAt.slice(0, 16)));
    head.appendChild(meta);

    var prog = el('div', 'phead-prog');
    prog.appendChild(el('span', 'lbl', 'WBS 总进度'));
    var bar = el('div', 'bar');
    var fill = el('i');
    fill.style.width = clampPct(s.progress) + '%';
    bar.appendChild(fill);
    prog.appendChild(bar);
    prog.appendChild(el('span', 'pct', clampPct(s.progress) + '%'));
    prog.appendChild(el('span', 'lbl', fmtHours(s.hours) + 'h · 已完成 ' + (s.wbsDone || 0) + '/' + (s.wbsLeaves || 0) + ' 工作包'));
    head.appendChild(prog);
    work.appendChild(head);

    work.appendChild(renderTabs(d));

    var panel;
    if (S.tab === 'charter') panel = renderCharterTab(d);
    else if (S.tab === 'wbs') panel = renderWbsTab(d);
    else if (S.tab === 'risks') panel = renderRisksTab(d);
    else if (S.tab === 'issues') panel = renderIssuesTab(d);
    else if (S.tab === 'lessons') panel = renderLessonsTab(d);
    else panel = renderOverviewTab(d);
    work.appendChild(panel);
  }

  function renderEmpty(work) {
    var box = el('section', 'empty');
    box.appendChild(el('h2', '', '还没有选中的项目'));
    box.appendChild(el('p', '', '项目管理把 PMBOK 第六版里个人最常用、最不容易走偏的几件工具放在一起。先建一个项目，后面想到什么再慢慢补。'));
    var ul = el('ul');
    [
      ['项目章程', '一页纸写清目标、背景、范围、交付物、成功标准与约束'],
      ['WBS 范围分解', '把项目拆成可交付的工作包，父节点自动汇总进度和工时'],
      ['风险登记册 + 概率影响矩阵', '给风险打分、排优先级、定应对策略、触发条件和负责人'],
      ['问题 / 变更日志', '把卡住的事和想改的范围记下来，跟进到关闭'],
      ['经验教训 / 复盘', '做得好、踩坑、下次改进，沉淀成自己的方法']
    ].forEach(function (it) {
      var li = el('li');
      li.appendChild(el('b', '', it[0] + '：'));
      li.appendChild(document.createTextNode(it[1]));
      ul.appendChild(li);
    });
    box.appendChild(ul);
    box.appendChild(btn('＋ 新建第一个项目', 'btn primary', function () { openProjectDialog(null); }));
    work.appendChild(box);
  }

  function renderTabs(d) {
    var nav = el('nav', 'tabs');
    nav.setAttribute('role', 'tablist');
    nav.setAttribute('aria-label', '项目模块');
    var s = d.summary || {};
    var defs = [
      ['overview', '概览', ''],
      ['charter', '项目章程', ''],
      ['wbs', 'WBS', s.wbsTotal ? String(s.wbsTotal) : ''],
      ['risks', '风险', s.risksOpen ? String(s.risksOpen) : ''],
      ['issues', '问题·变更', s.issuesOpen ? String(s.issuesOpen) : ''],
      ['lessons', '复盘', s.lessons ? String(s.lessons) : '']
    ];
    defs.forEach(function (def) {
      var active = S.tab === def[0];
      var b = el('button', 'tab' + (active ? ' is-on' : ''));
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', active ? 'true' : 'false');
      b.appendChild(document.createTextNode(def[1]));
      if (def[2]) b.appendChild(el('span', 'n', def[2]));
      b.addEventListener('click', function () {
        if (S.tab === def[0]) return;
        S.tab = def[0];
        renderWork();
      });
      nav.appendChild(b);
    });
    return nav;
  }

  // ---------------- 概览 ----------------
  function renderOverviewTab(d) {
    var panel = el('section', 'panel');
    var s = d.summary || {};

    function metric(k, v, small, sub, cls, barPct) {
      var m = el('div', 'metric' + (cls ? ' ' + cls : ''));
      m.appendChild(el('div', 'k', k));
      var val = el('div', 'v', v);
      if (small) val.appendChild(el('small', '', small));
      m.appendChild(val);
      if (barPct !== undefined && barPct !== null) {
        var b = el('div', 'mini-bar');
        var i = el('i');
        i.style.width = clampPct(barPct) + '%';
        b.appendChild(i);
        m.appendChild(b);
      }
      if (sub) m.appendChild(el('div', 's', sub));
      return m;
    }

    var grid = el('div', 'metrics');
    grid.appendChild(metric('WBS 总进度', clampPct(s.progress) + '%', null,
      '已完成 ' + (s.wbsDone || 0) + ' / ' + (s.wbsLeaves || 0) + ' 个工作包', 'ok', s.progress));
    grid.appendChild(metric('计划工时', fmtHours(s.hours), 'h',
      '共 ' + (s.wbsTotal || 0) + ' 个 WBS 节点'));
    grid.appendChild(metric('开放风险', s.risksOpen || 0, '条',
      '高 ' + (s.risksHigh || 0) + ' · 中 ' + (s.risksMedium || 0) + ' · 累计 ' + (s.risksTotal || 0) + ' 条',
      s.risksHigh ? 'bad' : (s.risksOpen ? 'warn' : '')));
    grid.appendChild(metric('未关闭问题', s.issuesOpen || 0, '条',
      '其中未关闭变更 ' + (s.changesOpen || 0) + ' · 累计 ' + (s.issuesTotal || 0) + ' 条',
      s.issuesOpen ? 'warn' : ''));
    grid.appendChild(metric('复盘记录', s.lessons || 0, '条', '做得好 / 踩坑 / 下次改进'));
    panel.appendChild(grid);

    var og = el('div', 'overview-grid');

    var mcard = el('div', 'subcard');
    var mh = el('h4');
    mh.appendChild(document.createTextNode('风险矩阵'));
    mh.appendChild(el('span', 'hint', '未关闭风险按概率 × 影响分布，点格子去风险页签筛选'));
    mcard.appendChild(mh);
    mcard.appendChild(buildMatrix(d.risks || [], {
      clickable: true,
      selected: null,
      onPick: function (cell) {
        S.tab = 'risks';
        S.riskCell = cell;
        S.riskStatus = 'all';
        renderWork();
      }
    }));
    og.appendChild(mcard);

    var rcol = el('div', 'subcard');
    var rh = el('h4');
    rh.appendChild(document.createTextNode('需要关注'));
    rh.appendChild(el('span', 'hint', '未关闭的高 / 中风险'));
    rcol.appendChild(rh);
    var openRisks = (d.risks || []).filter(function (r) {
      return r.status !== 'closed' && (r.level === 'high' || r.level === 'medium');
    }).sort(function (a, b) { return b.score - a.score || b.id - a.id; });
    if (!openRisks.length) {
      rcol.appendChild(el('div', 'att-empty', '目前没有高 / 中风险。有新担心的事，去风险页签登记一条。'));
    } else {
      var list = el('div', 'attention');
      openRisks.slice(0, 6).forEach(function (r) {
        var row = el('div', 'att-item');
        row.appendChild(el('span', 'badge lv-' + r.level, levelName(r.level) + ' ' + r.score));
        row.appendChild(el('span', 'att-title', r.title));
        list.appendChild(row);
      });
      rcol.appendChild(list);
    }
    var q = el('div', 'quick-links');
    if (!(d.wbs || []).length) {
      q.appendChild(btn('去拆 WBS →', 'btn sm', function () { S.tab = 'wbs'; renderWork(); }));
    }
    if (!String(d.project.objective || '').trim()) {
      q.appendChild(btn('去写项目章程 →', 'btn sm', function () { S.tab = 'charter'; renderWork(); }));
    }
    q.appendChild(btn('＋ 新增风险', 'btn sm', function () { openRiskDialog(null); }));
    q.appendChild(btn('＋ 记一条问题 / 变更', 'btn sm', function () { openIssueDialog(null); }));
    rcol.appendChild(q);
    og.appendChild(rcol);
    panel.appendChild(og);
    return panel;
  }

  // ---------------- 风险矩阵 ----------------
  function buildMatrix(risks, opts) {
    opts = opts || {};
    var active = risks.filter(function (r) { return r.status !== 'closed'; });
    var counts = {};
    var titles = {};
    active.forEach(function (r) {
      var key = r.probability + '-' + r.impact;
      counts[key] = (counts[key] || 0) + 1;
      (titles[key] = titles[key] || []).push(r.title);
    });
    var wrap = el('div', 'matrix-wrap');

    var headRow = el('div', 'matrix-top');
    var corner = el('div', 'corner', '概率\\影响');
    headRow.appendChild(corner);
    for (var col = 1; col <= 5; col++) {
      headRow.appendChild(el('div', 'axis', '影响 ' + col));
    }
    wrap.appendChild(headRow);

    for (var p = 5; p >= 1; p--) {
      var row = el('div', 'matrix-row');
      var plab = el('div', 'plab', String(p));
      plab.title = '发生概率 ' + p;
      row.appendChild(plab);
      for (var im = 1; im <= 5; im++) {
        var score = p * im;
        var level = levelOf(score);
        var key = p + '-' + im;
        var count = counts[key] || 0;
        var selected = opts.selected && opts.selected.p === p && opts.selected.i === im;
        var cell = el(opts.clickable ? 'button' : 'div',
          'mcell lv-' + level + (count ? '' : ' empty') + (selected ? ' is-sel' : ''), count ? String(count) : '');
        if (opts.clickable) cell.type = 'button';
        cell.title = '概率 ' + p + ' × 影响 ' + im + ' = ' + score + '（' + levelName(level) + '风险）'
          + (count ? '：' + titles[key].join('、') : '：暂无未关闭风险');
        if (selected) cell.setAttribute('aria-pressed', 'true');
        if (opts.clickable) {
          (function (pp, ii) {
            cell.addEventListener('click', function () { opts.onPick({ p: pp, i: ii }); });
          })(p, im);
        }
        row.appendChild(cell);
      }
      wrap.appendChild(row);
    }

    var note = el('div', 'matrix-note', '每格数字 = 落在该格子的未关闭风险数；颜色按分值分级。');
    wrap.appendChild(note);
    var legend = el('div', 'matrix-legend');
    [['lv-low', '低风险（≤7 分）'], ['lv-medium', '中风险（8–14 分）'], ['lv-high', '高风险（≥15 分）']].forEach(function (it) {
      var sp = el('span');
      sp.appendChild(el('i', it[0]));
      sp.appendChild(document.createTextNode(it[1]));
      legend.appendChild(sp);
    });
    wrap.appendChild(legend);
    return wrap;
  }

  // ---------------- 项目章程 ----------------
  function charterField(key, label, hint, multiline, maxLen, value, placeholder) {
    var fld = el('label', 'fld');
    var lb = el('span', 'lb', label);
    if (hint) lb.appendChild(el('small', '', hint));
    fld.appendChild(lb);
    var input = el(multiline ? 'textarea' : 'input');
    if (!multiline) input.type = 'text';
    input.id = 'ch_' + key;
    input.name = key;
    if (maxLen) input.maxLength = maxLen;
    if (placeholder) input.placeholder = placeholder;
    input.value = value || '';
    fld.appendChild(input);
    return fld;
  }

  function renderCharterTab(d) {
    var p = d.project;
    var panel = el('section', 'panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', '项目章程'));
    titles.appendChild(el('p', 'desc', '一页纸把项目说清楚：为什么做、做到哪、交付什么、怎样算成功、有什么约束。不用一次写完，随时补。'));
    head.appendChild(titles);
    panel.appendChild(head);

    var form = el('form', 'charter-form');
    form.id = 'charterForm';
    form.noValidate = true;

    var f1 = charterField('objective', '项目目标', '一两句话说明要达成什么结果', true, 1000, p.objective,
      '比如：把个人工具箱升级成可以在手机上用的版本，日常小工具都能随手打开。');
    f1.classList.add('full');
    form.appendChild(f1);

    var grid1 = el('div', 'form-grid');
    var bg = charterField('background', '背景与理由', '为什么现在要做', true, 2000, p.background,
      '遇到的痛点、机会、不做会怎样……');
    bg.classList.add('full');
    grid1.appendChild(bg);
    form.appendChild(grid1);

    var grid2 = el('div', 'form-grid');
    grid2.appendChild(charterField('scope', '范围内（要做什么）', '', true, 2000, p.scope,
      '这次明确要做的几件事……'));
    grid2.appendChild(charterField('scope_out', '范围外（不做什么）', '', true, 2000, p.scope_out,
      '这次明确不碰的部分，防止范围蔓延……'));
    form.appendChild(grid2);

    var dlv = charterField('deliverables', '主要交付物', '做完能拿到什么', true, 2000, p.deliverables,
      '每条一行：线上页面、可执行文件、文档……');
    dlv.classList.add('full');
    form.appendChild(dlv);

    var grid3 = el('div', 'form-grid');
    grid3.appendChild(charterField('success', '成功标准', '怎么判断做成了', true, 1000, p.success,
      '可验证的标准，比如：常用工具在手机上都能正常用。'));
    grid3.appendChild(charterField('constraints', '约束与假设', '时间 / 预算 / 技术限制', true, 2000, p.constraints,
      '比如：只有周末时间、不新增服务器费用……'));
    form.appendChild(grid3);

    var grid4 = el('div', 'form-grid three');
    var ownerFld = charterField('owner', '项目负责人', '', false, 60, p.owner, '可留空');
    grid4.appendChild(ownerFld);
    var startFld = el('label', 'fld');
    startFld.appendChild(el('span', 'lb', '开始日期'));
    var startIn = el('input');
    startIn.type = 'date';
    startIn.id = 'ch_startDate';
    startIn.value = p.startDate || '';
    startFld.appendChild(startIn);
    grid4.appendChild(startFld);
    var targetFld = el('label', 'fld');
    targetFld.appendChild(el('span', 'lb', '目标完成日期'));
    var targetIn = el('input');
    targetIn.type = 'date';
    targetIn.id = 'ch_targetDate';
    targetIn.value = p.targetDate || '';
    targetFld.appendChild(targetIn);
    grid4.appendChild(targetFld);
    form.appendChild(grid4);

    var err = el('p', 'err-text', '');
    err.id = 'charterErr';
    err.hidden = true;
    form.appendChild(err);

    var foot = el('div', 'charter-foot');
    var saveBtn = btn('保存章程', 'btn primary', null);
    saveBtn.type = 'submit';
    saveBtn.id = 'charterSaveBtn';
    foot.appendChild(saveBtn);
    foot.appendChild(el('span', 'tip', '只保存在这个账号的项目档案里。'));
    form.appendChild(foot);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      hideErr('charterErr');
      var patch = {
        objective: $('ch_objective').value,
        background: $('ch_background').value,
        scope: $('ch_scope').value,
        scope_out: $('ch_scope_out').value,
        deliverables: $('ch_deliverables').value,
        success: $('ch_success').value,
        constraints: $('ch_constraints').value,
        owner: $('ch_owner').value,
        startDate: $('ch_startDate').value,
        targetDate: $('ch_targetDate').value
      };
      saveBtn.disabled = true;
      api('/pm/api/projects/' + encodeURIComponent(S.pid), { method: 'PATCH', body: { patch: patch } })
        .then(function () {
          toast('章程已保存');
          return loadProjects();
        })
        .then(function () { return loadDetail(S.pid, true); })
        .then(function () { renderSidebar(); renderWork(); })
        .catch(function (err2) { showErr('charterErr', err2.message); })
        .then(function () { saveBtn.disabled = false; });
    });

    panel.appendChild(form);
    return panel;
  }

  // ---------------- WBS ----------------
  function wbsVisibleNodes() {
    var list = (S.detail && S.detail.wbs) || [];
    var byId = {};
    list.forEach(function (n) { byId[n.id] = n; });
    var out = [];
    list.forEach(function (n) {
      var p = n.parentId;
      var hidden = false;
      var guard = 0;
      while (p && byId[p] && guard++ < 200) {
        if (S.collapsed[p]) { hidden = true; break; }
        p = byId[p].parentId;
      }
      if (!hidden) out.push(n);
    });
    return out;
  }

  function renderWbsTab(d) {
    var panel = el('section', 'panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', 'WBS 范围分解'));
    titles.appendChild(el('p', 'desc', '按交付物逐层拆到工作包（叶子节点）。父节点的进度按子节点工时加权汇总、工时自动累加；粗估不出工时时按子节点平均进度汇总。'));
    head.appendChild(titles);
    var acts = el('div', 'panel-acts');
    if (Object.keys(S.collapsed).length) {
      acts.appendChild(btn('全部展开', 'btn ghost sm', function () { S.collapsed = {}; renderWork(); }));
    }
    acts.appendChild(btn('＋ 顶层节点', 'btn primary sm', function () { openWbsDialog(null, 0); }));
    head.appendChild(acts);
    panel.appendChild(head);

    var wbs = d.wbs || [];
    if (!wbs.length) {
      var hint = el('div', 'empty-hint');
      hint.appendChild(document.createTextNode('WBS 还是空的。先写出项目的几个主要交付物（顶层节点），再往下拆成一周内能完成的工作包。'));
      hint.appendChild(el('br'));
      hint.appendChild(document.createTextNode('小提示：同一层节点最好互不重叠，合起来正好是整个项目（100% 规则）。'));
      panel.appendChild(hint);
      return panel;
    }

    var list = el('div', 'wbs-list');
    wbsVisibleNodes().forEach(function (n) {
      var collapsed = !!S.collapsed[n.id];
      var row = el('div', 'wbs-row ' + (n.hasChildren ? 'is-parent' : 'is-leaf') + ' depth-' + n.depth);
      row.style.paddingLeft = (10 + n.depth * 20) + 'px';

      if (n.hasChildren) {
        var tg = btn(collapsed ? '▸' : '▾', 'wbs-toggle', function () {
          if (S.collapsed[n.id]) delete S.collapsed[n.id];
          else S.collapsed[n.id] = true;
          renderWork();
        }, collapsed ? '展开子节点' : '收起子节点');
        tg.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        row.appendChild(tg);
      } else {
        row.appendChild(el('span', 'wbs-toggle-ph', '·'));
      }

      var main = el('div', 'wbs-main');
      main.appendChild(el('div', 'wbs-name', n.title));
      var tags = el('div', 'wbs-tags');
      if (n.hasChildren) tags.appendChild(el('span', 'chip acc', '汇总 · ' + n.leafCount + ' 个工作包'));
      else tags.appendChild(el('span', 'chip', '工作包'));
      if (n.owner) tags.appendChild(el('span', 'chip', '负责人 ' + n.owner));
      tags.appendChild(el('span', 'chip', fmtHours(n.rolledHours) + 'h' + (n.hasChildren ? ' 汇总' : ' 计划')));
      main.appendChild(tags);
      if (n.note) main.appendChild(el('div', 'wbs-note', n.note));
      row.appendChild(main);

      var prog = el('div', 'wbs-prog');
      var bar = el('div', 'bar' + (n.rolledProgress >= 100 ? ' full' : ''));
      var fill = el('i');
      fill.style.width = clampPct(n.rolledProgress) + '%';
      bar.appendChild(fill);
      prog.appendChild(bar);
      prog.appendChild(el('span', 'pct', clampPct(n.rolledProgress) + '%'));
      row.appendChild(prog);

      var wacts = el('div', 'wbs-acts');
      wacts.appendChild(btn('＋', 'btn xs', function () { openWbsDialog(null, n.id); }, '添加子节点'));
      wacts.appendChild(btn('编辑', 'btn xs', function () { openWbsDialog(n, n.parentId); }));
      wacts.appendChild(btn('删除', 'btn xs', function () { deleteWbs(n); }));
      row.appendChild(wacts);

      list.appendChild(row);
    });
    panel.appendChild(list);
    return panel;
  }

  function openWbsDialog(node, parentId) {
    editing.wbsId = node ? node.id : null;
    $('wbsDlgTitle').textContent = node ? '编辑 WBS 节点' : (parentId ? '添加子节点' : '新增顶层节点');
    $('fWTitle').value = node ? node.title : '';
    $('fWOwner').value = node ? (node.owner || '') : '';
    $('fWHours').value = node ? String(node.plannedHours || 0) : '';
    $('fWProgress').value = node ? String(node.progress || 0) : '';
    $('fWNote').value = node ? (node.note || '') : '';

    var sel = $('fWParent');
    sel.textContent = '';
    var topOpt = el('option', '', '顶级节点（不挂在任何节点下）');
    topOpt.value = '0';
    sel.appendChild(topOpt);
    var wbs = (S.detail && S.detail.wbs) || [];
    var blocked = {};
    if (node) {
      blocked[node.id] = true;
      var stack = [];
      wbs.forEach(function (n) { if (n.parentId === node.id) stack.push(n.id); });
      while (stack.length) {
        var cid = stack.pop();
        if (blocked[cid]) continue;
        blocked[cid] = true;
        wbs.forEach(function (n) { if (n.parentId === cid) stack.push(n.id); });
      }
    }
    wbs.forEach(function (n) {
      if (blocked[n.id]) return;
      var indent = new Array((n.depth || 0) + 1).join('　');
      var o = el('option', '', indent + (n.depth ? '└ ' : '') + n.title);
      o.value = String(n.id);
      sel.appendChild(o);
    });
    var preset = node ? node.parentId : (parentId || 0);
    sel.value = String(preset);
    if (sel.selectedIndex < 0) sel.value = '0';

    hideErr('wbsErr');
    openDlg('wbsDlg');
    setTimeout(function () { $('fWTitle').focus(); }, 30);
  }

  // ---------------- 风险页签 ----------------
  function renderRisksTab(d) {
    var panel = el('section', 'panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', '风险登记册'));
    titles.appendChild(el('p', 'desc', '登记可能影响项目的事，按「概率 × 影响」自动分级：≥15 高，8–14 中，≤7 低。点矩阵格子筛选，再逐条定策略、触发条件和负责人。'));
    head.appendChild(titles);
    var acts = el('div', 'panel-acts');
    acts.appendChild(btn('＋ 新增风险', 'btn primary sm', function () { openRiskDialog(null); }));
    head.appendChild(acts);
    panel.appendChild(head);

    var mcard = el('div', 'subcard');
    mcard.appendChild(buildMatrix(d.risks || [], {
      clickable: true,
      selected: S.riskCell,
      onPick: function (cell) {
        if (S.riskCell && S.riskCell.p === cell.p && S.riskCell.i === cell.i) S.riskCell = null;
        else S.riskCell = cell;
        renderWork();
      }
    }));
    panel.appendChild(mcard);

    var filters = el('div', 'filters');
    filters.style.marginTop = '12px';
    var sel = el('select', 'inline-sel');
    sel.setAttribute('aria-label', '按状态筛选风险');
    var oAll = el('option', '', '全部状态');
    oAll.value = 'all';
    sel.appendChild(oAll);
    metaOpts('riskStatuses').forEach(function (it) {
      var o = el('option', '', it.n);
      o.value = it.k;
      sel.appendChild(o);
    });
    sel.value = S.riskStatus;
    sel.addEventListener('change', function () { S.riskStatus = sel.value; renderWork(); });
    filters.appendChild(sel);

    if (S.riskCell) {
      var fc = el('span', 'filter-chip');
      fc.appendChild(document.createTextNode('矩阵筛选：概率 ' + S.riskCell.p + ' × 影响 ' + S.riskCell.i));
      fc.appendChild(btn('✕', '', function () { S.riskCell = null; renderWork(); }, '清除矩阵筛选'));
      filters.appendChild(fc);
    }
    if (S.riskCell || S.riskStatus !== 'all') {
      filters.appendChild(btn('清除筛选', 'btn ghost sm', function () {
        S.riskCell = null;
        S.riskStatus = 'all';
        renderWork();
      }));
    }
    panel.appendChild(filters);

    var risks = (d.risks || []).slice();
    if (S.riskStatus !== 'all') {
      risks = risks.filter(function (r) { return r.status === S.riskStatus; });
    } else if (S.riskCell) {
      risks = risks.filter(function (r) { return r.status !== 'closed'; });
    }
    if (S.riskCell) {
      risks = risks.filter(function (r) {
        return r.probability === S.riskCell.p && r.impact === S.riskCell.i;
      });
    }
    risks.sort(function (a, b) {
      var ac = a.status === 'closed' ? 1 : 0;
      var bc = b.status === 'closed' ? 1 : 0;
      return ac - bc || b.score - a.score || b.id - a.id;
    });

    if (!risks.length) {
      var hint = el('div', 'empty-hint');
      if ((d.risks || []).length) hint.textContent = '当前筛选条件下没有风险，换个状态或清掉矩阵筛选看看。';
      else hint.textContent = '还没有登记风险。想想：进度会不会拖？关键东西会不会做不出来？谁会掉链子？先记下来再评估。';
      panel.appendChild(hint);
      return panel;
    }

    var listEl = el('div', 'card-list');
    risks.forEach(function (r) { listEl.appendChild(riskCard(r)); });
    panel.appendChild(listEl);
    return panel;
  }

  function riskCard(r) {
    var closed = r.status === 'closed';
    var card = el('article', 'item lv-' + r.level + (closed ? ' closed' : ''));
    var top = el('div', 'item-top');
    var badges = el('div', 'item-badges');
    badges.appendChild(el('span', 'badge lv-' + r.level, levelName(r.level) + ' ' + r.score));
    badges.appendChild(el('span', 'chip', labelOf('riskCategories', r.category)));
    top.appendChild(badges);
    top.appendChild(el('h3', 'item-title', r.title));
    card.appendChild(top);

    var meta = el('div', 'item-meta');
    meta.appendChild(el('span', '', '概率 ' + r.probability + ' × 影响 ' + r.impact));
    meta.appendChild(el('span', '', '策略：' + labelOf('riskStrategies', r.strategy)));
    if (r.owner) meta.appendChild(el('span', '', '负责人：' + r.owner));
    var sel = el('select', 'inline-sel');
    sel.setAttribute('aria-label', '风险状态');
    metaOpts('riskStatuses').forEach(function (it) {
      var o = el('option', '', it.n);
      o.value = it.k;
      sel.appendChild(o);
    });
    sel.value = r.status;
    sel.addEventListener('change', function () {
      var next = sel.value;
      api('/pm/api/risks/' + r.id, { method: 'PATCH', body: { patch: { status: next } } })
        .then(function () { toast('风险状态已更新'); return refreshAll(); })
        .catch(function (e) { toast(e.message, true); return refreshAll(); });
    });
    meta.appendChild(sel);
    card.appendChild(meta);

    if (r.response) card.appendChild(el('p', 'item-body', r.response));
    if (r.trigger) {
      var p = el('p', 'item-sub');
      p.appendChild(el('b', '', '触发条件：'));
      p.appendChild(document.createTextNode(r.trigger));
      card.appendChild(p);
    }
    var acts = el('div', 'item-acts');
    acts.appendChild(btn('编辑', 'btn sm', function () { openRiskDialog(r); }));
    acts.appendChild(btn('删除', 'btn ghost sm', function () { deleteRisk(r); }));
    card.appendChild(acts);
    return card;
  }

  function openRiskDialog(r) {
    editing.riskId = r ? r.id : null;
    $('riskDlgTitle').textContent = r ? '编辑风险' : '新增风险';
    $('fRTitle').value = r ? r.title : '';
    fillSelect($('fRCategory'), metaOpts('riskCategories'), r ? r.category : 'other');
    fillSelect($('fRProb'), PROB_OPTS, r ? String(r.probability) : '3');
    fillSelect($('fRImpact'), PROB_OPTS, r ? String(r.impact) : '3');
    fillSelect($('fRStrategy'), metaOpts('riskStrategies'), r ? r.strategy : 'mitigate');
    fillSelect($('fRStatus'), metaOpts('riskStatuses'), r ? r.status : 'open');
    $('fROwner').value = r ? (r.owner || '') : '';
    $('fRTrigger').value = r ? (r.trigger || '') : '';
    $('fRResponse').value = r ? (r.response || '') : '';
    updateScorePreview();
    hideErr('riskErr');
    openDlg('riskDlg');
    setTimeout(function () { $('fRTitle').focus(); }, 30);
  }

  function updateScorePreview() {
    var prob = Number($('fRProb').value || 3);
    var impact = Number($('fRImpact').value || 3);
    var score = prob * impact;
    var level = levelOf(score);
    var box = $('rScorePreview');
    box.className = 'score-preview lv-' + level;
    $('rScoreVal').textContent = String(score);
    $('rScoreLvl').textContent = level === 'high' ? '高风险' : (level === 'medium' ? '中风险' : '低风险');
  }

  // ---------------- 问题 / 变更页签 ----------------
  function renderIssuesTab(d) {
    var panel = el('section', 'panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', '问题 / 变更日志'));
    titles.appendChild(el('p', 'desc', '「问题」是会卡住当前工作的事，记下负责人和截止日期跟进到关闭；「变更」是想改范围 / 进度 / 交付物的诉求，先评估影响再决定做不做。'));
    head.appendChild(titles);
    var acts = el('div', 'panel-acts');
    acts.appendChild(btn('＋ 新增问题 / 变更', 'btn primary sm', function () { openIssueDialog(null); }));
    head.appendChild(acts);
    panel.appendChild(head);

    var filters = el('div', 'filters');
    var seg = el('div', 'seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', '按类型筛选');
    [['all', '全部'], ['issue', '问题'], ['change', '变更']].forEach(function (def) {
      var b = el('button', S.issueKind === def[0] ? 'on' : '', def[1]);
      b.type = 'button';
      b.setAttribute('aria-pressed', S.issueKind === def[0] ? 'true' : 'false');
      b.addEventListener('click', function () { S.issueKind = def[0]; renderWork(); });
      seg.appendChild(b);
    });
    filters.appendChild(seg);
    var hideBtn = btn(S.issueHideClosed ? '显示已关闭' : '隐藏已关闭', 'toggle-btn', function () {
      S.issueHideClosed = !S.issueHideClosed;
      renderWork();
    });
    hideBtn.setAttribute('aria-pressed', S.issueHideClosed ? 'true' : 'false');
    filters.appendChild(hideBtn);
    panel.appendChild(filters);

    var issues = (d.issues || []).slice();
    if (S.issueKind !== 'all') issues = issues.filter(function (i) { return i.kind === S.issueKind; });
    if (S.issueHideClosed) issues = issues.filter(function (i) { return i.status !== 'closed'; });
    var rank = { open: 0, doing: 1, closed: 2 };
    issues.sort(function (a, b) {
      return (rank[a.status] || 0) - (rank[b.status] || 0) || b.id - a.id;
    });

    if (!issues.length) {
      var hint = el('div', 'empty-hint');
      if ((d.issues || []).length) hint.textContent = '当前筛选条件下没有问题或变更。';
      else hint.textContent = '还没有记录。遇到卡住的事或想改的需求，随手记一条，别只放在脑子里。';
      panel.appendChild(hint);
      return panel;
    }

    var listEl = el('div', 'card-list');
    issues.forEach(function (it) { listEl.appendChild(issueCard(it)); });
    panel.appendChild(listEl);
    return panel;
  }

  function issueCard(it) {
    var closed = it.status === 'closed';
    var card = el('article', 'item kind-' + it.kind + (closed ? ' closed' : ''));
    var top = el('div', 'item-top');
    var badges = el('div', 'item-badges');
    badges.appendChild(el('span', 'badge kind-' + it.kind, labelOf('issueKinds', it.kind)));
    var late = it.due && !closed && it.due < todayStr();
    if (it.due) {
      badges.appendChild(el('span', 'chip' + (late ? ' late' : ''), (late ? '已逾期 · ' : '截止 ') + it.due));
    }
    top.appendChild(badges);
    top.appendChild(el('h3', 'item-title', it.title));
    card.appendChild(top);

    var meta = el('div', 'item-meta');
    if (it.owner) meta.appendChild(el('span', '', '负责人：' + it.owner));
    var sel = el('select', 'inline-sel');
    sel.setAttribute('aria-label', '处理状态');
    metaOpts('issueStatuses').forEach(function (opt) {
      var o = el('option', '', opt.n);
      o.value = opt.k;
      sel.appendChild(o);
    });
    sel.value = it.status;
    sel.addEventListener('change', function () {
      var next = sel.value;
      api('/pm/api/issues/' + it.id, { method: 'PATCH', body: { patch: { status: next } } })
        .then(function () { toast('状态已更新'); return refreshAll(); })
        .catch(function (e) { toast(e.message, true); return refreshAll(); });
    });
    meta.appendChild(sel);
    card.appendChild(meta);

    if (it.impact) {
      var p1 = el('p', 'item-sub');
      p1.appendChild(el('b', '', '影响：'));
      p1.appendChild(document.createTextNode(it.impact));
      card.appendChild(p1);
    }
    if (it.detail) card.appendChild(el('p', 'item-body', it.detail));
    var acts = el('div', 'item-acts');
    acts.appendChild(btn('编辑', 'btn sm', function () { openIssueDialog(it); }));
    acts.appendChild(btn('删除', 'btn ghost sm', function () { deleteIssue(it); }));
    card.appendChild(acts);
    return card;
  }

  function openIssueDialog(it) {
    editing.issueId = it ? it.id : null;
    $('issueDlgTitle').textContent = it ? '编辑问题 / 变更' : '新增问题 / 变更';
    fillSelect($('fIKind'), metaOpts('issueKinds'), it ? it.kind : 'issue');
    fillSelect($('fIStatus'), metaOpts('issueStatuses'), it ? it.status : 'open');
    $('fIDue').value = it ? (it.due || '') : '';
    $('fITitle').value = it ? it.title : '';
    $('fIOwner').value = it ? (it.owner || '') : '';
    $('fIImpact').value = it ? (it.impact || '') : '';
    $('fIDetail').value = it ? (it.detail || '') : '';
    hideErr('issueErr');
    openDlg('issueDlg');
    setTimeout(function () { $('fITitle').focus(); }, 30);
  }

  // ---------------- 复盘页签 ----------------
  function renderLessonsTab(d) {
    var panel = el('section', 'panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', '经验教训 / 复盘'));
    titles.appendChild(el('p', 'desc', '项目做到一半或结束都可以记：哪件事做得好、哪里踩了坑、下次具体怎么改。写「下次怎么做」比只吐槽有用得多。'));
    head.appendChild(titles);
    var acts = el('div', 'panel-acts');
    acts.appendChild(btn('＋ 新增复盘', 'btn primary sm', function () { openLessonDialog(null); }));
    head.appendChild(acts);
    panel.appendChild(head);

    var lessons = (d.lessons || []).slice().sort(function (a, b) { return b.id - a.id; });
    if (!lessons.length) {
      panel.appendChild(el('div', 'empty-hint', '还没有复盘记录。可以趁现在项目状态还清楚，先写一条：到目前为止，哪一步比预想的顺、哪一步比预想的难？'));
      return panel;
    }

    var listEl = el('div', 'card-list');
    lessons.forEach(function (l) {
      var card = el('article', 'item');
      var top = el('div', 'item-top');
      var badges = el('div', 'item-badges');
      badges.appendChild(el('span', 'badge cat-' + l.category, labelOf('lessonCategories', l.category)));
      top.appendChild(badges);
      top.appendChild(el('h3', 'item-title', l.title));
      card.appendChild(top);
      var meta = el('div', 'item-meta');
      if (l.updatedAt) meta.appendChild(el('span', '', '记录于 ' + l.updatedAt.slice(0, 10)));
      card.appendChild(meta);
      if (l.content) card.appendChild(el('p', 'item-body', l.content));
      if (l.action) {
        var p = el('p', 'item-sub');
        p.appendChild(el('b', '', '下次怎么做：'));
        p.appendChild(document.createTextNode(l.action));
        card.appendChild(p);
      }
      var acts = el('div', 'item-acts');
      acts.appendChild(btn('编辑', 'btn sm', function () { openLessonDialog(l); }));
      acts.appendChild(btn('删除', 'btn ghost sm', function () { deleteLesson(l); }));
      card.appendChild(acts);
      listEl.appendChild(card);
    });
    panel.appendChild(listEl);
    return panel;
  }

  function openLessonDialog(l) {
    editing.lessonId = l ? l.id : null;
    $('lessonDlgTitle').textContent = l ? '编辑复盘' : '新增复盘';
    fillSelect($('fLCategory'), metaOpts('lessonCategories'), l ? l.category : 'improve');
    $('fLTitle').value = l ? l.title : '';
    $('fLContent').value = l ? (l.content || '') : '';
    $('fLAction').value = l ? (l.action || '') : '';
    hideErr('lessonErr');
    openDlg('lessonDlg');
    setTimeout(function () { $('fLTitle').focus(); }, 30);
  }

  // ---------------- 项目弹窗 ----------------
  function openProjectDialog(p) {
    editing.projectId = p ? p.id : null;
    $('projectDlgTitle').textContent = p ? '编辑项目' : '新建项目';
    fillSelect($('fPStatus'), metaOpts('projectStatuses'), p ? p.status : 'active');
    $('fPTitle').value = p ? p.title : '';
    $('fPOwner').value = p ? (p.owner || '') : '';
    $('fPStart').value = p ? (p.startDate || '') : '';
    $('fPTarget').value = p ? (p.targetDate || '') : '';
    hideErr('projectErr');
    openDlg('projectDlg');
    setTimeout(function () { $('fPTitle').focus(); }, 30);
  }

  // ---------------- 删除操作 ----------------
  function deleteProject(p) {
    askConfirm('删除项目',
      '确定删除项目「' + p.title + '」吗？\n它的 WBS、风险、问题 / 变更和复盘记录会一起删除，删除后不能恢复。',
      '删除项目').then(function (ok) {
      if (!ok) return;
      api('/pm/api/projects/' + p.id, { method: 'DELETE' }).then(function () {
        toast('项目已删除');
        if (S.pid === p.id) {
          S.pid = null;
          S.detail = null;
          S.riskCell = null;
          S.collapsed = {};
        }
        return loadProjects().then(function () {
          if (!S.pid && S.projects.length) {
            pickProject(S.projects[0].id);
            return loadDetail(S.pid, true).then(function () {
              renderSidebar();
              renderWork();
            });
          }
          renderSidebar();
          renderWork();
        });
      }).catch(function (e) { toast(e.message, true); });
    });
  }

  function deleteWbs(n) {
    var msg = '确定删除 WBS 节点「' + n.title + '」吗？';
    if (n.hasChildren) msg += '\n它下面的所有子节点会一起删除，删除后不能恢复。';
    else msg += '\n删除后不能恢复。';
    askConfirm('删除 WBS 节点', msg, '删除节点').then(function (ok) {
      if (!ok) return;
      api('/pm/api/wbs/' + n.id, { method: 'DELETE' })
        .then(function () { toast('节点已删除'); return refreshAll(); })
        .catch(function (e) { toast(e.message, true); });
    });
  }

  function deleteRisk(r) {
    askConfirm('删除风险', '确定删除风险「' + r.title + '」吗？删除后不能恢复。', '删除风险').then(function (ok) {
      if (!ok) return;
      api('/pm/api/risks/' + r.id, { method: 'DELETE' })
        .then(function () { toast('风险已删除'); return refreshAll(); })
        .catch(function (e) { toast(e.message, true); });
    });
  }

  function deleteIssue(it) {
    var name = labelOf('issueKinds', it.kind);
    askConfirm('删除' + name, '确定删除' + name + '「' + it.title + '」吗？删除后不能恢复。', '删除').then(function (ok) {
      if (!ok) return;
      api('/pm/api/issues/' + it.id, { method: 'DELETE' })
        .then(function () { toast(name + '已删除'); return refreshAll(); })
        .catch(function (e) { toast(e.message, true); });
    });
  }

  function deleteLesson(l) {
    askConfirm('删除复盘', '确定删除复盘「' + l.title + '」吗？删除后不能恢复。', '删除复盘').then(function (ok) {
      if (!ok) return;
      api('/pm/api/lessons/' + l.id, { method: 'DELETE' })
        .then(function () { toast('复盘已删除'); return refreshAll(); })
        .catch(function (e) { toast(e.message, true); });
    });
  }

  // ---------------- 表单提交 ----------------
  function bindForms() {
    $('projectForm').addEventListener('submit', function (e) {
      e.preventDefault();
      hideErr('projectErr');
      var isEdit = !!editing.projectId;
      var data = {
        title: $('fPTitle').value,
        status: $('fPStatus').value,
        owner: $('fPOwner').value,
        startDate: $('fPStart').value,
        targetDate: $('fPTarget').value
      };
      var url = isEdit ? '/pm/api/projects/' + editing.projectId : '/pm/api/projects';
      var saveBtn = $('projectSaveBtn');
      saveBtn.disabled = true;
      api(url, { method: isEdit ? 'PATCH' : 'POST', body: isEdit ? { patch: data } : data })
        .then(function (res) {
          closeDlg('projectDlg');
          toast(isEdit ? '项目已更新' : '项目已创建');
          var pid = isEdit ? editing.projectId : res.item.id;
          if (!isEdit) {
            if (S.pid !== pid) pickProject(pid);
            else S.tab = 'overview';
            S.detail = null;
          }
          return loadProjects()
            .then(function () { return loadDetail(pid, true); })
            .then(function () { renderSidebar(); renderWork(); });
        })
        .catch(function (err) { showErr('projectErr', err.message); })
        .then(function () { saveBtn.disabled = false; });
    });

    $('wbsForm').addEventListener('submit', function (e) {
      e.preventDefault();
      hideErr('wbsErr');
      var hoursRaw = $('fWHours').value;
      var progRaw = $('fWProgress').value;
      var data = {
        parentId: parseInt($('fWParent').value, 10) || 0,
        title: $('fWTitle').value,
        owner: $('fWOwner').value,
        plannedHours: hoursRaw === '' ? 0 : Number(hoursRaw),
        progress: progRaw === '' ? 0 : Number(progRaw),
        note: $('fWNote').value
      };
      var isEdit = !!editing.wbsId;
      var url = isEdit ? '/pm/api/wbs/' + editing.wbsId : '/pm/api/projects/' + S.pid + '/wbs';
      var saveBtn = $('wbsSaveBtn');
      saveBtn.disabled = true;
      api(url, { method: isEdit ? 'PATCH' : 'POST', body: isEdit ? { patch: data } : data })
        .then(function () {
          closeDlg('wbsDlg');
          toast(isEdit ? '节点已更新' : '节点已添加');
          return refreshAll();
        })
        .catch(function (err) { showErr('wbsErr', err.message); })
        .then(function () { saveBtn.disabled = false; });
    });

    $('riskForm').addEventListener('submit', function (e) {
      e.preventDefault();
      hideErr('riskErr');
      var data = {
        title: $('fRTitle').value,
        category: $('fRCategory').value,
        probability: Number($('fRProb').value),
        impact: Number($('fRImpact').value),
        strategy: $('fRStrategy').value,
        response: $('fRResponse').value,
        owner: $('fROwner').value,
        trigger: $('fRTrigger').value,
        status: $('fRStatus').value
      };
      var isEdit = !!editing.riskId;
      var url = isEdit ? '/pm/api/risks/' + editing.riskId : '/pm/api/projects/' + S.pid + '/risks';
      var saveBtn = $('riskSaveBtn');
      saveBtn.disabled = true;
      api(url, { method: isEdit ? 'PATCH' : 'POST', body: isEdit ? { patch: data } : data })
        .then(function () {
          closeDlg('riskDlg');
          toast(isEdit ? '风险已更新' : '风险已登记');
          return refreshAll();
        })
        .catch(function (err) { showErr('riskErr', err.message); })
        .then(function () { saveBtn.disabled = false; });
    });

    $('issueForm').addEventListener('submit', function (e) {
      e.preventDefault();
      hideErr('issueErr');
      var data = {
        kind: $('fIKind').value,
        title: $('fITitle').value,
        detail: $('fIDetail').value,
        impact: $('fIImpact').value,
        owner: $('fIOwner').value,
        status: $('fIStatus').value,
        due: $('fIDue').value
      };
      var isEdit = !!editing.issueId;
      var url = isEdit ? '/pm/api/issues/' + editing.issueId : '/pm/api/projects/' + S.pid + '/issues';
      var saveBtn = $('issueSaveBtn');
      saveBtn.disabled = true;
      api(url, { method: isEdit ? 'PATCH' : 'POST', body: isEdit ? { patch: data } : data })
        .then(function () {
          closeDlg('issueDlg');
          toast(isEdit ? '已更新' : '已记录');
          return refreshAll();
        })
        .catch(function (err) { showErr('issueErr', err.message); })
        .then(function () { saveBtn.disabled = false; });
    });

    $('lessonForm').addEventListener('submit', function (e) {
      e.preventDefault();
      hideErr('lessonErr');
      var data = {
        category: $('fLCategory').value,
        title: $('fLTitle').value,
        content: $('fLContent').value,
        action: $('fLAction').value
      };
      var isEdit = !!editing.lessonId;
      var url = isEdit ? '/pm/api/lessons/' + editing.lessonId : '/pm/api/projects/' + S.pid + '/lessons';
      var saveBtn = $('lessonSaveBtn');
      saveBtn.disabled = true;
      api(url, { method: isEdit ? 'PATCH' : 'POST', body: isEdit ? { patch: data } : data })
        .then(function () {
          closeDlg('lessonDlg');
          toast(isEdit ? '复盘已更新' : '复盘已记录');
          return refreshAll();
        })
        .catch(function (err) { showErr('lessonErr', err.message); })
        .then(function () { saveBtn.disabled = false; });
    });
  }

  function bindEvents() {
    $('newProjectBtn').addEventListener('click', function () { openProjectDialog(null); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (b) {
      b.addEventListener('click', function () { closeDlg(b.getAttribute('data-close')); });
    });
    $('confirmCancelBtn').addEventListener('click', function () { settleConfirm(false); });
    $('confirmOkBtn').addEventListener('click', function () { settleConfirm(true); });
    $('confirmDlg').addEventListener('cancel', function (e) {
      e.preventDefault();
      settleConfirm(false);
    });
    $('confirmDlg').addEventListener('close', function () {
      if (confirmResolve) {
        var r = confirmResolve;
        confirmResolve = null;
        r(false);
      }
    });
    $('fRProb').addEventListener('change', updateScorePreview);
    $('fRImpact').addEventListener('change', updateScorePreview);
    bindForms();
  }

  // ---------------- 启动 ----------------
  function boot() {
    bindEvents();
    loadMeta()
      .then(loadProjects)
      .then(function () {
        var last = null;
        try { last = parseInt(localStorage.getItem(LAST_KEY) || '', 10); } catch (e) {}
        var found = S.projects.some(function (p) { return p.id === last; });
        if (!found) last = S.projects.length ? S.projects[0].id : null;
        if (last) {
          pickProject(last);
          S.detail = null;
          return loadDetail(last).then(function () { renderSidebar(); });
        }
        renderSidebar();
        renderWork();
      })
      .catch(function (e) {
        var plist = $('plist');
        plist.textContent = '';
        plist.appendChild(el('div', 'side-empty', '项目列表加载失败：' + e.message));
        var work = $('work');
        work.textContent = '';
        var box = el('div', 'error-box');
        box.appendChild(el('div', '', '加载失败：' + e.message));
        box.appendChild(btn('重试', 'btn sm', function () { window.location.reload(); }));
        work.appendChild(box);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
