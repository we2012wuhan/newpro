/* 提问训练场前端逻辑。所有动态文本都用 textContent / DOM API 写入，不拼 HTML 字符串。 */
(function () {
  'use strict';

  var LAST_KEY = 'tb_qg_last_v1';
  var META = null;
  var ANGLE_LABEL = {};
  var ANGLE_ORDER = [];
  var STATUS_LABEL = {};
  var MODE_LABEL = {};
  var RELATION_LABEL = {};
  var RELATION_ORDER = [];

  // 本地角度提示：没配模型或不想调 AI 时也能练，每个角度几条轮换用
  var ANGLE_HINTS = {
    clarify: ['它具体指什么，分清楚再问', '你说的这个词，边界划在哪', '把这个说法换成更具体的对象'],
    cause: ['为什么会这样，还有别的原因吗', '是什么让它开始、什么让它持续', '换个条件，它还会发生吗'],
    evidence: ['凭什么说它成立，证据是什么', '有没有反例，你怎么解释', '这件事能被怎么验证或衡量'],
    assumption: ['你默认了什么前提，它一定成立吗', '这句话背后藏了哪个没说的假设', '如果前提不成立会怎样'],
    counter: ['如果反过来做，会怎样', '如果完全不做，最坏会怎样', '把结论颠倒过来，还说得通吗'],
    cost: ['为了它你放弃了什么', '这件事的代价由谁来付', '短期收益和长期代价各是什么'],
    actor: ['还有谁会受影响，他们怎么想', '谁最关心这件事，谁在反对', '换个角色来看，他会问什么'],
    time: ['一周后、一年后分别怎么看', '短期怎样，长期会变吗', '什么时候做最合适，什么时候会失效'],
    boundary: ['什么情况下它不成立', '适用边界到哪为止', '极端值或最小情况会怎样'],
    action: ['明天能试的最小一步是什么', '如果只改一个动作，改哪个', '怎么判断做了有效果']
  };

  var S = {
    sessions: [],
    sid: null,
    detail: null,
    collapsed: {},
    hintBatch: 0,
    addText: '',
    addAngle: '',
    addErr: '',
    addSpin: false,
    pickedHint: '',
    seedAngles: null,
    seedAnglesSpin: false,
    seedAnglesErr: '',
    rowAngles: null,
    review: null,
    reviewSpin: false,
    reviewErr: '',
    reviewStale: false,
    expandWord: '',
    expandSpin: false,
    expandErr: '',
    expandResult: null,
    manualWord: '',
    manualRel: 'related',
    focusId: null,
    focusScroll: false
  };

  var sessionEditing = { mode: 'create' };
  var qEditing = { mode: 'create', qid: null, parentId: 0, angle: '', hint: '' };
  var confirmResolve = null;
  var toastTimer = null;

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

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function truncate(text, n) {
    var s = String(text || '');
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function fmtTime(s) {
    var t = String(s || '');
    return t.length >= 16 ? t.slice(5, 16) : t;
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

  function fillSelect(sel, items) {
    clear(sel);
    items.forEach(function (it) {
      var o = document.createElement('option');
      o.value = String(it.v);
      o.textContent = it.n;
      sel.appendChild(o);
    });
  }

  function optsFrom(list, first) {
    var out = [];
    if (first) out.push(first);
    (list || []).forEach(function (it) { out.push({ v: it.k, n: it.n }); });
    return out;
  }

  function buildMaps() {
    ANGLE_ORDER = [];
    (META.angles || []).forEach(function (a) {
      ANGLE_LABEL[a.k] = a.n;
      ANGLE_ORDER.push(a.k);
    });
    STATUS_LABEL = {};
    (META.statuses || []).forEach(function (s) { STATUS_LABEL[s.k] = s.n; });
    MODE_LABEL = {};
    (META.modes || []).forEach(function (m) { MODE_LABEL[m.k] = m.n; });
    RELATION_LABEL = {};
    RELATION_ORDER = [];
    (META.relations || []).forEach(function (r) {
      RELATION_LABEL[r.k] = r.n;
      RELATION_ORDER.push(r.k);
    });
  }

  function localHint(angle, variant) {
    var arr = ANGLE_HINTS[angle] || [];
    if (!arr.length) return '';
    var idx = Math.abs(Number(variant) || 0) % arr.length;
    return arr[idx];
  }

  function localMode() { return !S.review; }

  function coveredKeys() {
    if (S.review) return S.review.coverage || [];
    return (S.detail && S.detail.summary && S.detail.summary.covered) || [];
  }

  function markReviewStale() {
    if (S.review) S.reviewStale = true;
  }

  function resetSessionState() {
    S.collapsed = {};
    S.hintBatch = 0;
    S.addText = '';
    S.addAngle = '';
    S.addErr = '';
    S.addSpin = false;
    S.pickedHint = '';
    S.seedAngles = null;
    S.seedAnglesSpin = false;
    S.seedAnglesErr = '';
    S.rowAngles = null;
    S.review = null;
    S.reviewSpin = false;
    S.reviewErr = '';
    S.reviewStale = false;
    S.expandWord = '';
    S.expandSpin = false;
    S.expandErr = '';
    S.expandResult = null;
    S.manualWord = '';
    S.manualRel = 'related';
    S.focusId = null;
    S.focusScroll = false;
  }

  // ---------------- 数据加载 ----------------
  function loadMeta() {
    return api('/question-gym/api/meta').then(function (data) {
      META = data;
      buildMaps();
    });
  }

  function loadSessions() {
    return api('/question-gym/api/sessions').then(function (data) {
      S.sessions = data.items || [];
      renderSidebar();
    });
  }

  function loadDetail(sid) {
    return api('/question-gym/api/sessions/' + sid).then(function (data) {
      S.detail = data;
    });
  }

  function initFormSelects() {
    fillSelect($('fSMode'), optsFrom(META.modes));
    fillSelect($('fQAngle'), optsFrom(META.angles, { v: '', n: '不标角度' }));
    fillSelect($('fQStatus'), optsFrom(META.statuses));
    fillSelect($('fQParent'), [{ v: '0', n: '顶层（直接挂在种子下）' }]);
  }

  function selectSession(sid) {
    S.sid = sid;
    S.detail = null;
    resetSessionState();
    renderSidebar();
    renderWorkLoading();
    return loadDetail(sid).then(function () {
      var seed = S.detail.session.seed;
      var lim = (META.limits && META.limits.keyword) || 24;
      S.expandWord = seed.length <= lim ? seed : '';
      try { localStorage.setItem(LAST_KEY, String(sid)); } catch (e) {}
      renderSidebar();
      renderWork();
    }).catch(function (e) {
      S.sid = null;
      S.detail = null;
      resetSessionState();
      toast(e.message, true);
      if (e.status === 404) {
        return loadSessions().then(function () {
          if (S.sessions.length) return selectSession(S.sessions[0].id);
          renderSidebar();
          renderWork();
        });
      }
      renderSidebar();
      renderWorkError(e.message);
    });
  }

  function refreshAll() {
    return loadSessions().then(function () {
      if (!S.sid) return null;
      return loadDetail(S.sid).then(function () {
        renderSidebar();
        renderWork();
      });
    });
  }

  // ---------------- 侧栏 ----------------
  function renderSidebar() {
    $('sessionCount').textContent = S.sessions.length ? S.sessions.length + ' 条' : '';
    var box = $('slist');
    clear(box);
    if (!S.sessions.length) {
      box.appendChild(el('div', 'side-empty', '还没有训练。点上面的「新建训练」，从一个种子开始。'));
      return;
    }
    S.sessions.forEach(function (sess) {
      var sum = sess.summary || {};
      var it = el('button', 'sitem' + (sess.id === S.sid ? ' is-on' : ''));
      it.type = 'button';
      var top = el('div', 'sitem-top');
      top.appendChild(el('span', 'sitem-title', sess.seed));
      top.appendChild(el('span', 'badge mode', MODE_LABEL[sess.mode] || '训练'));
      it.appendChild(top);
      var meta = el('div', 'sitem-meta');
      meta.appendChild(el('span', '', (sum.questions || 0) + ' 问'));
      if (sum.deep) meta.appendChild(el('span', 'deep', (sum.deep || 0) + ' 精选'));
      if (sum.keywords) meta.appendChild(el('span', '', (sum.keywords || 0) + ' 词'));
      meta.appendChild(el('span', '', fmtTime(sess.updatedAt)));
      it.appendChild(meta);
      it.addEventListener('click', function () {
        if (S.sid === sess.id) return;
        selectSession(sess.id);
      });
      box.appendChild(it);
    });
  }

  // ---------------- 渲染工作区 ----------------
  function renderWorkLoading() {
    var work = $('work');
    clear(work);
    work.appendChild(el('div', 'loading', '加载中……'));
  }

  function renderWorkError(msg) {
    var work = $('work');
    clear(work);
    var box = el('div', 'error-box');
    box.appendChild(el('div', '', '加载失败：' + msg));
    box.appendChild(btn('重试', 'btn sm', function () { window.location.reload(); }));
    work.appendChild(box);
  }

  function renderWelcome(work) {
    var box = el('div', 'empty');
    box.appendChild(el('h2', '', '开始第一次提问训练'));
    var p = el('p', '', '这里练两件事：自己给自己多提问，围绕关键词不断往外扩展。AI 只给角度、找盲点、扩关键词，不替你写问题，也不回答问题。');
    box.appendChild(p);
    var ul = el('ul');
    [
      '① 写下种子：一个关键词、一句话，或今天遇到的一件小事；',
      '② 先自己写问题，可以选一个角度卡当提示，也可以不选；',
      '③ 在右侧围绕关键词扩展，点头候选才会加入；',
      '④ 让 AI 帮你看盲点，把值得继续的标成「精选」。'
    ].forEach(function (t) { ul.appendChild(el('li', '', t)); });
    box.appendChild(ul);
    box.appendChild(btn('＋ 新建第一次训练', 'btn primary', function () { openSessionDialog('create'); }));
    work.appendChild(box);
  }

  function renderWork() {
    var work = $('work');
    clear(work);
    if (!S.sid || !S.detail) {
      renderWelcome(work);
      return;
    }
    var sess = S.detail.session;
    var sum = S.detail.summary || {};

    var head = el('section', 'phead');
    var top = el('div', 'phead-top');
    var titleWrap = el('div', 'phead-title');
    titleWrap.appendChild(el('h2', '', sess.seed));
    titleWrap.appendChild(el('span', 'badge mode', MODE_LABEL[sess.mode] || sess.mode));
    top.appendChild(titleWrap);
    var headActs = el('div', 'phead-acts');
    headActs.appendChild(btn('编辑种子', 'btn sm', function () { openSessionDialog('edit'); }));
    headActs.appendChild(btn('删除训练', 'btn sm danger', deleteSession));
    top.appendChild(headActs);
    head.appendChild(top);

    var meta = el('div', 'phead-meta');
    meta.appendChild(el('span', '', '创建于 ' + fmtTime(sess.createdAt)));
    meta.appendChild(el('span', '', '更新于 ' + fmtTime(sess.updatedAt)));
    meta.appendChild(el('span', '', '问题 ' + (sum.questions || 0)));
    meta.appendChild(el('span', '', '精选 ' + (sum.deep || 0)));
    meta.appendChild(el('span', '', '关键词 ' + (sum.keywords || 0)));
    head.appendChild(meta);
    work.appendChild(head);

    var grid = el('div', 'workspace');
    var mainCol = el('div', 'col');
    mainCol.appendChild(anglePanel(sess));
    mainCol.appendChild(questionPanel(sum));
    mainCol.appendChild(reviewPanel(sum));
    var rightCol = el('div', 'col');
    rightCol.appendChild(keywordPanel(sess));
    rightCol.appendChild(summaryPanel(sum));
    grid.appendChild(mainCol);
    grid.appendChild(rightCol);
    work.appendChild(grid);

    if (S.focusId) {
      var target = $(S.focusId);
      var shouldScroll = S.focusScroll;
      S.focusId = null;
      S.focusScroll = false;
      if (target) {
        try { target.focus(); } catch (e) {}
        if (target.setSelectionRange && typeof target.value === 'string') {
          try { target.setSelectionRange(target.value.length, target.value.length); } catch (e) {}
        }
        if (shouldScroll && target.scrollIntoView) {
          try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
          catch (e) { target.scrollIntoView(); }
        }
      }
    }
  }

  // ---------------- 角度卡 ----------------
  function pickAngleForAdd(angle, hint, scroll) {
    if (angle && ANGLE_LABEL[angle]) S.addAngle = angle;
    S.pickedHint = hint || '';
    S.addErr = '';
    S.focusId = 'addText';
    S.focusScroll = !!scroll;
    renderWork();
  }

  function addHintText() {
    if (!S.addAngle || !ANGLE_LABEL[S.addAngle]) {
      return '可以标一个提问角度，也可以不标。Ctrl+Enter 快速添加。';
    }
    var hint = S.pickedHint || localHint(S.addAngle, 0);
    return '角度：' + ANGLE_LABEL[S.addAngle] + (hint ? ' · 提示：' + hint : '') + '（用你自己的话写）';
  }

  function updateAddHint() {
    var node = $('addHint');
    if (node) node.textContent = addHintText();
  }

  function cycleHints() {
    S.seedAngles = null;
    S.seedAnglesErr = '';
    S.hintBatch += 1;
    renderWork();
  }

  function runSeedAngles() {
    if (!META.ai.ready || S.seedAnglesSpin) return;
    S.seedAnglesSpin = true;
    S.seedAnglesErr = '';
    renderWork();
    api('/question-gym/api/ai/angles', { method: 'POST', body: { sid: S.sid } })
      .then(function (data) {
        S.seedAnglesSpin = false;
        S.seedAngles = data.angles || [];
        renderWork();
      })
      .catch(function (err) {
        S.seedAnglesSpin = false;
        S.seedAnglesErr = err.message;
        renderWork();
      });
  }

  function angleCard(angle, hint, source, onPick) {
    var card = el('button', 'angle-card' + (S.addAngle === angle ? ' is-on' : ''));
    card.type = 'button';
    card.appendChild(el('span', 'ang', ANGLE_LABEL[angle] || angle));
    card.appendChild(el('span', 'hint', hint || ''));
    card.appendChild(el('span', 'src', source || '点一下选中这个角度'));
    card.addEventListener('click', onPick);
    return card;
  }

  function anglePanel(sess) {
    var panel = el('section', 'panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', '提问角度卡'));
    titles.appendChild(el('p', 'desc', '先选一个视角，再用自己的话把问题写出来。点卡片只会选中角度，不会替你写问题。'));
    head.appendChild(titles);
    var acts = el('div', 'panel-acts');
    acts.appendChild(btn(S.seedAngles ? '换一组本地角度' : '换一组', 'btn sm ghost', cycleHints));
    var aiBtn = btn(S.seedAnglesSpin ? 'AI 正在想角度…' :
      (S.seedAngles ? 'AI 重新给角度' : 'AI 给角度'), 'btn sm', runSeedAngles,
      META.ai.ready ? '让 AI 给 2–3 个提问视角提示' : '未配置模型 Key，先用本地角度卡');
    aiBtn.disabled = S.seedAnglesSpin || !META.ai.ready;
    acts.appendChild(aiBtn);
    head.appendChild(acts);
    panel.appendChild(head);

    var cards = el('div', 'angle-cards');
    if (S.seedAngles && S.seedAngles.length) {
      S.seedAngles.forEach(function (a) {
        if (!ANGLE_LABEL[a.angle]) return;
        cards.appendChild(angleCard(a.angle, a.hint, 'AI 参考视角 · 点一下选中', function () {
          pickAngleForAdd(a.angle, a.hint, true);
        }));
      });
    } else {
      var n = ANGLE_ORDER.length || 1;
      var start = S.hintBatch % n;
      for (var j = 0; j < Math.min(4, n); j++) {
        var idx = (start + j) % n;
        var key = ANGLE_ORDER[idx];
        var hint = localHint(key, S.hintBatch + j);
        (function (angle, hintText) {
          cards.appendChild(angleCard(angle, hintText, '本地角度卡 · 点一下选中', function () {
            pickAngleForAdd(angle, hintText, true);
          }));
        })(key, hint);
      }
    }
    panel.appendChild(cards);
    if (S.seedAnglesErr) panel.appendChild(el('p', 'ai-err', S.seedAnglesErr));
    panel.appendChild(el('p', 'ai-note', META.ai.ready
      ? 'AI 只给视角提示，不写完整问题，也不回答问题；点卡片只会选中角度。'
      : '未配置模型 Key：AI 给角度不可用，先用上面的本地角度卡；AI 体检和扩词也一样。'));
    return panel;
  }

  // ---------------- 问题树 ----------------
  function questionById(id) {
    if (!S.detail) return null;
    var list = S.detail.questions || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function descendantIds(rootId) {
    var out = {};
    if (!S.detail) return out;
    out[rootId] = true;
    var changed = true;
    while (changed) {
      changed = false;
      (S.detail.questions || []).forEach(function (q) {
        if (out[q.parentId] && !out[q.id]) {
          out[q.id] = true;
          changed = true;
        }
      });
    }
    return out;
  }

  function visibleQuestions() {
    var out = [];
    var hideDepth = null;
    (S.detail.questions || []).forEach(function (q) {
      if (hideDepth !== null) {
        if (q.depth > hideDepth) return;
        hideDepth = null;
      }
      out.push(q);
      if (q.hasChildren && S.collapsed[q.id]) hideDepth = q.depth;
    });
    return out;
  }

  function statusButton(q, key, label, cls) {
    var b = btn(label, 'btn xs ' + cls + (q.status === key ? ' is-on' : ''),
      function () { toggleQuestionStatus(q, key); });
    b.title = q.status === key ? '再点一次恢复为待定' : ('标为' + label);
    return b;
  }

  function toggleQuestionStatus(q, key) {
    var next = q.status === key ? 'open' : key;
    api('/question-gym/api/questions/' + q.id, { method: 'PATCH', body: { patch: { status: next } } })
      .then(function () { return refreshAll(); })
      .catch(function (err) { toast(err.message, true); });
  }

  function askRowAngles(qid) {
    if (!META.ai.ready) return;
    if (S.rowAngles && S.rowAngles.spin) return;
    S.rowAngles = { qid: qid, items: [], spin: true, err: '' };
    renderWork();
    api('/question-gym/api/ai/angles', { method: 'POST', body: { sid: S.sid, questionId: qid } })
      .then(function (data) {
        if (S.rowAngles && S.rowAngles.qid === qid) {
          S.rowAngles.spin = false;
          S.rowAngles.items = data.angles || [];
        }
        renderWork();
      })
      .catch(function (err) {
        if (S.rowAngles && S.rowAngles.qid === qid) {
          S.rowAngles.spin = false;
          S.rowAngles.err = err.message;
        }
        renderWork();
      });
  }

  function rowAnglesBlock(q) {
    var box = el('div', 'qangles');
    box.appendChild(el('div', 'qangles-title', 'AI 追问方向 · 点一个视角，把子问题用自己的话写下来'));
    if (S.rowAngles.spin) {
      box.appendChild(el('div', 'ai-note', 'AI 正在想追问方向……'));
    } else if (S.rowAngles.err) {
      box.appendChild(el('p', 'ai-err', S.rowAngles.err));
    } else if (S.rowAngles.items && S.rowAngles.items.length) {
      var cards = el('div', 'angle-cards');
      S.rowAngles.items.forEach(function (a) {
        if (!ANGLE_LABEL[a.angle]) return;
        cards.appendChild(angleCard(a.angle, a.hint, '点一下给这个问题加子问题', function () {
          openQuestionDialog({
            mode: 'create', parentId: q.id, angle: a.angle, hint: a.hint
          });
        }));
      });
      box.appendChild(cards);
    }
    return box;
  }

  function questionRow(q) {
    var row = el('div', 'qrow st-' + q.status);
    row.style.paddingLeft = (10 + Math.min(q.depth || 0, 6) * 20) + 'px';
    var top = el('div', 'qrow-top');
    if (q.hasChildren) {
      var tg = btn(S.collapsed[q.id] ? '▸' : '▾', 'qtoggle', function () {
        S.collapsed[q.id] = !S.collapsed[q.id];
        renderWork();
      });
      tg.title = S.collapsed[q.id] ? '展开子问题' : '收起子问题';
      top.appendChild(tg);
    } else {
      top.appendChild(el('span', 'qtoggle-ph', '·'));
    }
    top.appendChild(el('span', 'qid', '#' + q.id));
    top.appendChild(el('div', 'qtext', q.text));
    var badges = el('div', 'qbadges');
    if (q.angle && ANGLE_LABEL[q.angle]) {
      badges.appendChild(el('span', 'badge angle', ANGLE_LABEL[q.angle]));
    }
    if (q.status !== 'open' && STATUS_LABEL[q.status]) {
      badges.appendChild(el('span', 'badge st-' + q.status, STATUS_LABEL[q.status]));
    }
    if (badges.childNodes.length) top.appendChild(badges);
    row.appendChild(top);

    if (q.insight) {
      var ins = el('div', 'qinsight');
      ins.appendChild(el('b', '', '后续想法：'));
      ins.appendChild(document.createTextNode(q.insight));
      row.appendChild(ins);
    }

    var acts = el('div', 'qacts');
    acts.appendChild(statusButton(q, 'keep', '保留', 'act-keep'));
    acts.appendChild(statusButton(q, 'deep', '精选', 'act-deep'));
    acts.appendChild(statusButton(q, 'drop', '舍弃', 'act-drop'));
    acts.appendChild(el('span', 'spacer'));
    acts.appendChild(btn('＋子问题', 'btn xs', function () {
      openQuestionDialog({ mode: 'create', parentId: q.id });
    }));
    var aiBtn = btn(
      (S.rowAngles && S.rowAngles.qid === q.id && S.rowAngles.spin) ? 'AI 正在想…' : '追问方向',
      'btn xs', function () { askRowAngles(q.id); },
      META.ai.ready ? '让 AI 给 2–3 个追问视角提示' : '未配置模型 Key');
    aiBtn.disabled = !META.ai.ready || (S.rowAngles && S.rowAngles.qid === q.id && S.rowAngles.spin);
    acts.appendChild(aiBtn);
    acts.appendChild(btn('编辑', 'btn xs', function () { openQuestionDialog({ mode: 'edit', qid: q.id }); }));
    acts.appendChild(btn('删除', 'btn xs danger', function () { deleteQuestion(q); }));
    row.appendChild(acts);

    if (S.rowAngles && S.rowAngles.qid === q.id) {
      row.appendChild(rowAnglesBlock(q));
    }
    return row;
  }

  function addRootQuestion() {
    if (S.addSpin) return;
    var text = (S.addText || '').trim();
    if (!text) {
      S.addErr = '请先写下你的问题。';
      S.focusId = 'addText';
      renderWork();
      return;
    }
    S.addSpin = true;
    S.addErr = '';
    renderWork();
    api('/question-gym/api/sessions/' + S.sid + '/questions', {
      method: 'POST',
      body: { text: text, angle: S.addAngle, parentId: 0 }
    }).then(function () {
      S.addSpin = false;
      S.addText = '';
      S.addErr = '';
      S.addAngle = '';
      S.pickedHint = '';
      markReviewStale();
      S.focusId = 'addText';
      return refreshAll();
    }).catch(function (err) {
      S.addSpin = false;
      S.addErr = err.message;
      renderWork();
    });
  }

  function questionPanel(sum) {
    var panel = el('section', 'panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', '我的问题'));
    titles.appendChild(el('p', 'desc', '先自己写，再慢慢往下追问。点「＋子问题」可以把追问挂到某一条下面；每点一次「追问方向」就多长一层。'));
    head.appendChild(titles);
    var acts = el('div', 'panel-acts');
    acts.appendChild(el('span', 'chip', '共 ' + (sum.questions || 0) + ' 条'));
    if (sum.tagged) acts.appendChild(el('span', 'chip acc', '已标角度 ' + sum.tagged));
    head.appendChild(acts);
    panel.appendChild(head);

    var add = el('div', 'qadd');
    var ta = document.createElement('textarea');
    ta.id = 'addText';
    ta.maxLength = 300;
    ta.rows = 2;
    ta.placeholder = '写下你自己想问的问题……比如：为什么我一坐下来就想先整理桌面？';
    ta.value = S.addText;
    ta.addEventListener('input', function () { S.addText = ta.value; });
    ta.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        addRootQuestion();
      }
    });
    add.appendChild(ta);

    var foot = el('div', 'qadd-foot');
    var fld = el('label', 'inline-fld');
    fld.appendChild(el('span', '', '角度'));
    var sel = document.createElement('select');
    sel.id = 'addAngle';
    sel.setAttribute('aria-label', '提问角度');
    fillSelect(sel, optsFrom(META.angles, { v: '', n: '不标角度' }));
    sel.value = S.addAngle || '';
    sel.addEventListener('change', function () {
      S.addAngle = sel.value;
      S.pickedHint = '';
      updateAddHint();
    });
    fld.appendChild(sel);
    foot.appendChild(fld);
    var hint = el('span', 'qadd-hint', addHintText());
    hint.id = 'addHint';
    foot.appendChild(hint);
    var addBtn = btn(S.addSpin ? '添加中…' : '添加问题', 'btn primary sm', addRootQuestion);
    addBtn.disabled = S.addSpin;
    foot.appendChild(addBtn);
    add.appendChild(foot);
    if (S.addErr) add.appendChild(el('p', 'err-text', S.addErr));
    panel.appendChild(add);

    var tree = el('div', 'qtree');
    var list = visibleQuestions();
    if (!list.length) {
      tree.appendChild(el('div', 'empty-hint',
        '还没有问题。先在上面写下第一个你自己想问的问题——哪怕不完整也行。'));
    } else {
      list.forEach(function (q) { tree.appendChild(questionRow(q)); });
    }
    panel.appendChild(tree);
    return panel;
  }

  // ---------------- AI 体检 ----------------
  function runReview() {
    if (!META.ai.ready || S.reviewSpin) return;
    if (!S.detail || !(S.detail.summary && S.detail.summary.questions)) return;
    S.reviewSpin = true;
    S.reviewErr = '';
    renderWork();
    api('/question-gym/api/ai/review', { method: 'POST', body: { sid: S.sid } })
      .then(function (data) {
        S.reviewSpin = false;
        S.review = data.review || {};
        S.reviewStale = false;
        renderWork();
      })
      .catch(function (err) {
        S.reviewSpin = false;
        S.reviewErr = err.message;
        renderWork();
      });
  }

  function reviewPanel(sum) {
    var panel = el('section', 'panel review-panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', 'AI 自问体检'));
    titles.appendChild(el('p', 'desc', '只看你的「怎么问」：覆盖了哪些角度、漏了什么、有没有重复。不回答问题，也不改你的问题。'));
    head.appendChild(titles);
    var acts = el('div', 'panel-acts');
    var reviewBtn = btn(
      S.reviewSpin ? 'AI 正在看……' : (S.review ? '重新体检' : 'AI 帮我看看'),
      'btn sm', runReview,
      !META.ai.ready ? '未配置模型 Key' :
        (!sum.questions ? '先写几个问题' : '让 AI 看看你的提问盲点'));
    reviewBtn.disabled = !META.ai.ready || S.reviewSpin || !sum.questions;
    acts.appendChild(reviewBtn);
    head.appendChild(acts);
    panel.appendChild(head);

    var cov = coveredKeys();
    var note;
    if (localMode()) {
      note = META.ai.ready
        ? '本地统计：按你自选的角度标签，已覆盖 ' + cov.length + '/' + (ANGLE_ORDER.length || 10) +
          '；未标角度的问题不计入。点右上角让 AI 按问题实际意图再看一遍。'
        : '未配置模型 Key：下面是按你自选角度标签的本地统计；AI 体检不可用，未标角度的问题不计入。';
    } else {
      note = 'AI 按问题实际意图判断的覆盖：' + cov.length + '/' + (ANGLE_ORDER.length || 10) + ' 个角度。';
    }
    panel.appendChild(el('p', 'review-local', note));
    var covBox = el('div', 'cov');
    ANGLE_ORDER.forEach(function (k) {
      covBox.appendChild(el('span', 'cov-chip' + (cov.indexOf(k) >= 0 ? ' on' : ''), ANGLE_LABEL[k] || k));
    });
    panel.appendChild(covBox);

    if (S.reviewStale) {
      panel.appendChild(el('div', 'stale', '问题有改动，这份体检可能已经过期，可以重新点「重新体检」。'));
    }
    if (S.reviewErr) panel.appendChild(el('p', 'ai-err', S.reviewErr));

    var rv = S.review;
    if (rv) {
      if (rv.comment) {
        var b1 = el('div', 'review-block');
        b1.appendChild(el('h4', '', '总评'));
        b1.appendChild(el('p', 'review-comment', rv.comment));
        panel.appendChild(b1);
      }
      if (rv.blindSpots && rv.blindSpots.length) {
        var b2 = el('div', 'review-block');
        b2.appendChild(el('h4', '', '盲点与提醒'));
        var ul = el('ul', 'review-list');
        rv.blindSpots.forEach(function (t) { ul.appendChild(el('li', '', t)); });
        b2.appendChild(ul);
        panel.appendChild(b2);
      }
      if (rv.nextAngles && rv.nextAngles.length) {
        var b3 = el('div', 'review-block');
        b3.appendChild(el('h4', '', '下一步可以试的角度'));
        var cards = el('div', 'angle-cards');
        rv.nextAngles.forEach(function (a) {
          if (!ANGLE_LABEL[a.angle]) return;
          cards.appendChild(angleCard(a.angle, a.hint, 'AI 建议 · 点一下选中这个角度', function () {
            pickAngleForAdd(a.angle, a.hint, true);
          }));
        });
        b3.appendChild(cards);
        panel.appendChild(b3);
      }
      if (rv.duplicates && rv.duplicates.length) {
        var b4 = el('div', 'review-block');
        b4.appendChild(el('h4', '', '可能重复的问题'));
        rv.duplicates.forEach(function (d) {
          var qa = questionById(d.a);
          var qb = questionById(d.b);
          var line = el('div', 'dup-item');
          line.appendChild(el('b', '', '#' + d.a + ' ↔ #' + d.b));
          line.appendChild(document.createTextNode('：' + (d.reason || '两条问题很接近')));
          if (qa && qb) line.title = '#' + d.a + ' ' + qa.text + '\n#' + d.b + ' ' + qb.text;
          b4.appendChild(line);
        });
        panel.appendChild(b4);
      }
    }
    return panel;
  }

  // ---------------- 关键词 ----------------
  function existingWordsLower() {
    var out = {};
    (S.detail.keywords || []).forEach(function (k) {
      out[String(k.word || '').trim().toLowerCase()] = true;
    });
    return out;
  }

  function isExistingWord(word) {
    return !!existingWordsLower()[String(word || '').trim().toLowerCase()];
  }

  function runExpand() {
    var word = (S.expandWord || '').trim();
    if (!word) {
      S.expandErr = '先填一个要扩展的词。';
      renderWork();
      return;
    }
    if (!META.ai.ready || S.expandSpin) return;
    S.expandSpin = true;
    S.expandErr = '';
    renderWork();
    api('/question-gym/api/ai/expand', { method: 'POST', body: { sid: S.sid, keyword: word } })
      .then(function (data) {
        S.expandSpin = false;
        S.expandResult = { keyword: data.keyword || word, groups: data.groups || [] };
        S.expandWord = data.keyword || word;
        renderWork();
      })
      .catch(function (err) {
        S.expandSpin = false;
        S.expandErr = err.message;
        renderWork();
      });
  }

  function addKeywordCandidate(rel, word, origin) {
    if (!word) return;
    api('/question-gym/api/sessions/' + S.sid + '/keywords', {
      method: 'POST',
      body: { word: word, relation: rel, source: 'ai', origin: origin || '' }
    }).then(function () {
      toast('已加入关键词：' + word);
      return refreshAfterKeywordChange();
    }).catch(function (err) { toast(err.message, true); });
  }

  // 关键词增删后刷新详情和列表，但保留扩展候选（方便连续点选）
  function refreshAfterKeywordChange() {
    return loadSessions().then(function () {
      if (!S.sid) return null;
      return loadDetail(S.sid).then(function () {
        renderSidebar();
        renderWork();
      });
    });
  }

  function addManualKeyword() {
    var word = (S.manualWord || '').trim();
    if (!word) { toast('先填一个关键词', true); return; }
    api('/question-gym/api/sessions/' + S.sid + '/keywords', {
      method: 'POST',
      body: { word: word, relation: S.manualRel || 'related', source: 'self', origin: '' }
    }).then(function () {
      S.manualWord = '';
      toast('已加入关键词：' + word);
      return refreshAfterKeywordChange();
    }).catch(function (err) { toast(err.message, true); });
  }

  function deleteKeyword(k) {
    askConfirm('删除关键词', '删除「' + k.word + '」？不会删掉问题。', '删除').then(function (yes) {
      if (!yes) return;
      api('/question-gym/api/keywords/' + k.id, { method: 'DELETE' }).then(function () {
        toast('关键词已删除');
        if (S.expandWord === k.word) S.expandWord = '';
        return refreshAfterKeywordChange();
      }).catch(function (err) { toast(err.message, true); });
    });
  }

  function keywordPanel(sess) {
    var panel = el('section', 'panel kw-panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', '关键词扩展'));
    titles.appendChild(el('p', 'desc', '围绕一个词往外想：选一个要扩展的词，AI 给候选方向；候选点了才会加入。也可以自己加。'));
    head.appendChild(titles);
    panel.appendChild(head);

    var dl = document.createElement('datalist');
    dl.id = 'kwWordList';
    var seen = {};
    var lim = (META.limits && META.limits.keyword) || 24;
    if (sess.seed.length <= lim) {
      var o0 = document.createElement('option');
      o0.value = sess.seed;
      dl.appendChild(o0);
      seen[sess.seed.toLowerCase()] = true;
    }
    (S.detail.keywords || []).forEach(function (k) {
      var low = k.word.toLowerCase();
      if (seen[low]) return;
      seen[low] = true;
      var o = document.createElement('option');
      o.value = k.word;
      dl.appendChild(o);
    });
    panel.appendChild(dl);

    var kwRow = el('div', 'kw-row');
    var inp = document.createElement('input');
    inp.type = 'text';
    inp.id = 'kwSourceInput';
    inp.maxLength = lim;
    inp.autocomplete = 'off';
    inp.placeholder = '要扩展的词（种子或已有关键词）';
    inp.value = S.expandWord;
    inp.setAttribute('list', 'kwWordList');
    inp.addEventListener('input', function () {
      S.expandWord = inp.value;
      var b = $('kwAiBtn');
      if (b) b.disabled = S.expandSpin || !META.ai.ready || !S.expandWord.trim();
    });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        runExpand();
      }
    });
    kwRow.appendChild(inp);
    var aiBtn = btn(S.expandSpin ? 'AI 正在扩展…' : 'AI 扩展', 'btn sm', runExpand,
      META.ai.ready ? '让 AI 围绕这个词给候选扩展词' : '未配置模型 Key');
    aiBtn.id = 'kwAiBtn';
    aiBtn.disabled = S.expandSpin || !META.ai.ready || !(S.expandWord || '').trim();
    kwRow.appendChild(aiBtn);
    panel.appendChild(kwRow);
    if (S.expandErr) panel.appendChild(el('p', 'ai-err', S.expandErr));

    if (!META.ai.ready) {
      panel.appendChild(el('div', 'kw-cues',
        '没有模型时也能自己按这些关系想：反向 / 反例、原因、影响、对象（谁受影响）、场景、' +
        '指标（怎么衡量）、类比（别的领域像什么）、约束（什么条件下不成立）。把想到的词填到下面手动加入。'));
    } else if (!S.expandResult) {
      panel.appendChild(el('p', 'ai-note',
        'AI 只给候选词和一句为什么相关，不会自己写进你的词库；点候选或手动添加才会加入。'));
    }

    if (S.expandResult && S.expandResult.groups && S.expandResult.groups.length) {
      var wrap = el('div', 'cand-wrap');
      wrap.appendChild(el('p', 'cand-head', '围绕「' + S.expandResult.keyword +
        '」的候选 — 点一个加入关键词，不会自动写进问题。'));
      S.expandResult.groups.forEach(function (g) {
        var box = el('div', 'cand-group');
        box.appendChild(el('div', 'cand-title', g.label || RELATION_LABEL[g.relation] || g.relation));
        var list = el('div', 'cand-list');
        (g.items || []).forEach(function (it) {
          var added = isExistingWord(it.word);
          var c = el('button', 'cand');
          c.type = 'button';
          c.disabled = added;
          c.appendChild(el('b', '', it.word));
          c.appendChild(el('span', 'why', it.why || ''));
          c.appendChild(el('span', 'plus', added ? '已加入' : '＋'));
          c.addEventListener('click', function () {
            if (isExistingWord(it.word)) return;
            addKeywordCandidate(g.relation, it.word, S.expandResult.keyword);
          });
          list.appendChild(c);
        });
        box.appendChild(list);
        wrap.appendChild(box);
      });
      panel.appendChild(wrap);
    }

    var manual = el('div', 'kw-manual');
    var mi = document.createElement('input');
    mi.type = 'text';
    mi.id = 'kwManualWord';
    mi.maxLength = lim;
    mi.autocomplete = 'off';
    mi.placeholder = '自己加一个关键词';
    mi.value = S.manualWord;
    mi.addEventListener('input', function () { S.manualWord = mi.value; });
    mi.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        addManualKeyword();
      }
    });
    manual.appendChild(mi);
    var ms = document.createElement('select');
    ms.id = 'kwManualRel';
    ms.setAttribute('aria-label', '关键词关系');
    fillSelect(ms, optsFrom(META.relations));
    ms.value = S.manualRel || 'related';
    ms.addEventListener('change', function () { S.manualRel = ms.value; });
    manual.appendChild(ms);
    manual.appendChild(btn('＋ 加入', 'btn sm', addManualKeyword));
    panel.appendChild(manual);

    var kws = S.detail.keywords || [];
    if (!kws.length) {
      panel.appendChild(el('div', 'empty-hint',
        '还没有关键词。选一个词点「AI 扩展」，或手动加一个。'));
      return panel;
    }
    var groups = el('div', 'kw-groups');
    RELATION_ORDER.forEach(function (rel) {
      var items = kws.filter(function (k) { return k.relation === rel; });
      if (!items.length) return;
      var g = el('div', 'kw-group');
      g.appendChild(el('h5', '', (RELATION_LABEL[rel] || rel) + ' · ' + items.length));
      var chips = el('div', 'kw-chips');
      items.forEach(function (k) {
        var chip = el('span', 'kw-chip' + (k.source === 'ai' ? ' ai' : ''));
        if (k.origin) chip.title = '扩展自：' + k.origin;
        chip.appendChild(el('span', '', k.word));
        if (k.origin) chip.appendChild(el('span', 'origin', '← ' + k.origin));
        if (k.source === 'ai') chip.appendChild(el('span', 'src', 'AI'));
        var del = btn('×', '', function () { deleteKeyword(k); }, '删除这个关键词');
        del.setAttribute('aria-label', '删除关键词 ' + k.word);
        chip.appendChild(del);
        chips.appendChild(chip);
      });
      g.appendChild(chips);
      groups.appendChild(g);
    });
    panel.appendChild(groups);
    return panel;
  }

  // ---------------- 小结 ----------------
  function summaryPanel(sum) {
    var panel = el('section', 'panel summary-panel');
    var head = el('div', 'panel-head');
    var titles = el('div', 'titles');
    titles.appendChild(el('h3', '', '本轮小结'));
    titles.appendChild(el('p', 'desc', '问题数量不是重点，能留下值得继续追的问题才是。'));
    head.appendChild(titles);
    panel.appendChild(head);

    var covCount = coveredKeys().length;
    var grid = el('div', 'summary-metrics');
    [
      ['问题', sum.questions || 0],
      ['精选', sum.deep || 0],
      ['已覆盖角度', covCount + '/' + (ANGLE_ORDER.length || 10)],
      ['关键词', sum.keywords || 0]
    ].forEach(function (pair) {
      var m = el('div', 'smetric');
      m.appendChild(el('div', 'v', pair[1]));
      m.appendChild(el('div', 'k', pair[0]));
      grid.appendChild(m);
    });
    panel.appendChild(grid);

    var deeps = (S.detail.questions || []).filter(function (q) { return q.status === 'deep'; });
    var blk = el('div', 'sum-block');
    blk.appendChild(el('h4', '', '精选问题'));
    if (!deeps.length) {
      blk.appendChild(el('p', 'ai-note', '还没有精选。在问题行上点「精选」，把最值得继续追的标出来。'));
    } else {
      var list = el('div', 'deep-list');
      deeps.forEach(function (q) {
        var it = el('div', 'deep-item');
        it.appendChild(el('span', 'qid', '#' + q.id));
        it.appendChild(document.createTextNode(q.text));
        list.appendChild(it);
      });
      blk.appendChild(list);
    }
    panel.appendChild(blk);

    if (sum.open || sum.keep || sum.drop) {
      var stats = el('div', 'phead-meta');
      if (sum.open) stats.appendChild(el('span', 'chip', '待定 ' + sum.open));
      if (sum.keep) stats.appendChild(el('span', 'chip', '保留 ' + sum.keep));
      if (sum.drop) stats.appendChild(el('span', 'chip', '舍弃 ' + sum.drop));
      panel.appendChild(stats);
    }
    return panel;
  }

  // ---------------- 弹窗与操作 ----------------
  function openSessionDialog(mode) {
    sessionEditing = { mode: mode };
    hideErr('sessionErr');
    $('sessionDlgTitle').textContent = mode === 'edit' ? '编辑训练' : '新建训练';
    if (mode === 'edit' && S.detail) {
      $('fSSeed').value = S.detail.session.seed;
      $('fSMode').value = S.detail.session.mode;
    } else {
      $('fSSeed').value = '';
      $('fSMode').value = 'expand';
    }
    openDlg('sessionDlg');
    setTimeout(function () { try { $('fSSeed').focus(); } catch (e) {} }, 30);
  }

  function deleteSession() {
    if (!S.detail) return;
    var sess = S.detail.session;
    var sum = S.detail.summary || {};
    askConfirm('删除训练',
      '删除「' + sess.seed + '」和它下面的 ' + (sum.questions || 0) + ' 个问题、' +
      (sum.keywords || 0) + ' 个关键词？删除后不能恢复。', '删除')
      .then(function (yes) {
        if (!yes) return;
        api('/question-gym/api/sessions/' + S.sid, { method: 'DELETE' }).then(function () {
          toast('训练已删除');
          S.sid = null;
          S.detail = null;
          resetSessionState();
          return loadSessions().then(function () {
            if (S.sessions.length) return selectSession(S.sessions[0].id);
            renderSidebar();
            renderWork();
          });
        }).catch(function (err) { toast(err.message, true); });
      });
  }

  function fillParentSelect(currentId, parentId) {
    var exclude = currentId ? descendantIds(currentId) : {};
    var list = [{ v: '0', n: '顶层（直接挂在种子下）' }];
    (S.detail.questions || []).forEach(function (q) {
      if (exclude[q.id]) return;
      var indent = new Array(Math.min(q.depth || 0, 4) + 1).join('　');
      list.push({ v: q.id, n: indent + '#' + q.id + ' ' + truncate(q.text, 26) });
    });
    var sel = $('fQParent');
    fillSelect(sel, list);
    sel.value = String(parentId || 0);
  }

  function openQuestionDialog(opts) {
    opts = opts || {};
    var mode = opts.mode === 'edit' ? 'edit' : 'create';
    qEditing = {
      mode: mode,
      qid: opts.qid || null,
      parentId: opts.parentId || 0,
      angle: opts.angle || '',
      hint: opts.hint || ''
    };
    hideErr('questionErr');
    $('questionSaveBtn').disabled = false;
    var hintEl = $('qHint');

    if (mode === 'edit') {
      var q = questionById(qEditing.qid);
      if (!q) return;
      $('qDlgTitle').textContent = '编辑问题 #' + q.id;
      $('fQText').value = q.text;
      $('fQAngle').value = q.angle || '';
      $('fQStatus').value = q.status || 'open';
      fillParentSelect(q.id, q.parentId || 0);
      $('fQInsight').value = q.insight || '';
      hintEl.hidden = true;
      hintEl.textContent = '';
    } else {
      var parent = qEditing.parentId ? questionById(qEditing.parentId) : null;
      $('qDlgTitle').textContent = parent ? ('给 #' + parent.id + ' 添加子问题') : '新建问题';
      $('fQText').value = '';
      $('fQAngle').value = qEditing.angle && ANGLE_LABEL[qEditing.angle] ? qEditing.angle : '';
      $('fQStatus').value = 'open';
      fillParentSelect(null, qEditing.parentId || 0);
      $('fQInsight').value = '';
      if (qEditing.hint && qEditing.angle && ANGLE_LABEL[qEditing.angle]) {
        hintEl.textContent = '参考角度：' + ANGLE_LABEL[qEditing.angle] + ' · ' +
          qEditing.hint + '（只是提示，用你自己的话写）';
        hintEl.hidden = false;
      } else {
        hintEl.hidden = true;
        hintEl.textContent = '';
      }
    }
    openDlg('questionDlg');
    setTimeout(function () { try { $('fQText').focus(); } catch (e) {} }, 30);
  }

  function deleteQuestion(q) {
    var count = Object.keys(descendantIds(q.id)).length;
    var msg = count > 1
      ? '删除 #' + q.id + ' 会连同它下面的子问题一起删掉（共 ' + count + ' 条），不能恢复。'
      : '删除问题 #' + q.id + '？删除后不能恢复。';
    askConfirm('删除问题', msg, '删除').then(function (yes) {
      if (!yes) return;
      api('/question-gym/api/questions/' + q.id, { method: 'DELETE' }).then(function (data) {
        if (S.rowAngles) S.rowAngles = null;
        Object.keys(S.collapsed).forEach(function (k) {
          if (descendantIds(q.id)[k]) delete S.collapsed[k];
        });
        markReviewStale();
        toast('已删除 ' + ((data && data.removed) || count) + ' 条问题');
        return refreshAll();
      }).catch(function (err) { toast(err.message, true); });
    });
  }

  // ---------------- 表单 ----------------
  function bindForms() {
    $('sessionForm').addEventListener('submit', function (e) {
      e.preventDefault();
      hideErr('sessionErr');
      var seed = $('fSSeed').value.trim();
      var mode = $('fSMode').value || 'expand';
      if (!seed) { showErr('sessionErr', '请先填写种子。'); return; }
      var isEdit = sessionEditing.mode === 'edit';
      var saveBtn = $('sessionSaveBtn');
      saveBtn.disabled = true;
      var url = isEdit ? '/question-gym/api/sessions/' + S.sid : '/question-gym/api/sessions';
      api(url, {
        method: isEdit ? 'PATCH' : 'POST',
        body: isEdit ? { patch: { seed: seed, mode: mode } } : { seed: seed, mode: mode }
      }).then(function (data) {
        saveBtn.disabled = false;
        closeDlg('sessionDlg');
        if (isEdit) {
          toast('已保存');
          return refreshAll();
        }
        toast('训练已创建');
        var id = data.item && data.item.id;
        return loadSessions().then(function () {
          if (id) return selectSession(id);
        });
      }).catch(function (err) {
        saveBtn.disabled = false;
        showErr('sessionErr', err.message);
      });
    });

    $('questionForm').addEventListener('submit', function (e) {
      e.preventDefault();
      hideErr('questionErr');
      var text = $('fQText').value.trim();
      if (!text) { showErr('questionErr', '请先写下你的问题。'); return; }
      var data = {
        text: text,
        angle: $('fQAngle').value || '',
        status: $('fQStatus').value || 'open',
        parentId: parseInt($('fQParent').value, 10) || 0,
        insight: $('fQInsight').value || ''
      };
      var isEdit = qEditing.mode === 'edit';
      var saveBtn = $('questionSaveBtn');
      saveBtn.disabled = true;
      var url = isEdit ? '/question-gym/api/questions/' + qEditing.qid :
        '/question-gym/api/sessions/' + S.sid + '/questions';
      api(url, {
        method: isEdit ? 'PATCH' : 'POST',
        body: isEdit ? { patch: data } : data
      }).then(function () {
        saveBtn.disabled = false;
        closeDlg('questionDlg');
        toast(isEdit ? '问题已更新' : '问题已添加');
        if (S.rowAngles) S.rowAngles = null;
        markReviewStale();
        return refreshAll();
      }).catch(function (err) {
        saveBtn.disabled = false;
        showErr('questionErr', err.message);
      });
    });
  }

  function bindStaticEvents() {
    $('newSessionBtn').addEventListener('click', function () { openSessionDialog('create'); });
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
    bindForms();
  }

  // ---------------- 启动 ----------------
  function boot() {
    bindStaticEvents();
    loadMeta()
      .then(function () {
        initFormSelects();
        return loadSessions();
      })
      .then(function () {
        var last = null;
        try { last = parseInt(localStorage.getItem(LAST_KEY) || '', 10); } catch (e) {}
        var found = S.sessions.some(function (x) { return x.id === last; });
        if (!found) last = S.sessions.length ? S.sessions[0].id : null;
        if (last) return selectSession(last);
        renderSidebar();
        renderWork();
      })
      .catch(function (e) {
        var slist = $('slist');
        clear(slist);
        slist.appendChild(el('div', 'side-empty', '训练列表加载失败：' + e.message));
        renderWorkError(e.message);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
