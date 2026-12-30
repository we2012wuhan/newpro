/* 提问训练场（逻辑训练）：关键词 → AI 给方向 → 你写想法 → AI 点评 → 思维树 / 复盘。
   所有用户和 AI 文本都用 textContent 写入，不拼 HTML 字符串。 */
(function () {
  'use strict';

  var S = {
    meta: null,
    sessions: [],
    detail: null,
    currentId: 0,
    focusNodeId: 0,
    picked: {},
    draft: '',
    busy: '',
    aiErr: '',
    nodeBusy: false,
    editingId: 0,
    confirmResolve: null
  };
  var toastTimer = null;

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (text != null) { node.textContent = text; }
    return node;
  }

  function btn(text, cls, onClick, title) {
    var b = el('button', cls == null ? 'btn' : cls, text);
    b.type = 'button';
    if (title) { b.title = title; }
    if (onClick) { b.addEventListener('click', onClick); }
    return b;
  }

  function clear(node) { while (node && node.firstChild) { node.removeChild(node.firstChild); } }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function fmtTime(s) {
    s = String(s || '');
    if (s.length >= 16) { return s.slice(5, 16); }
    if (s.length >= 10) { return s.slice(5, 10); }
    return s;
  }

  function api(url, opts) {
    var init = opts || {};
    var headers = { Accept: 'application/json' };
    if (init.body) { headers['Content-Type'] = 'application/json'; }
    return fetch(url, {
      method: init.method || 'GET',
      headers: headers,
      body: init.body || null,
      credentials: 'same-origin'
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : {}; } catch (e) { data = null; }
        if (!res.ok || !data || data.ok === false) {
          var msg = (data && data.message) ? data.message
            : (res.status === 401 || res.status === 403
              ? '登录已失效，请刷新页面后重试。'
              : '请求失败（' + res.status + '）');
          throw new Error(msg);
        }
        return data;
      });
    });
  }

  function toast(msg, bad) {
    var t = $('toast');
    if (!t) { return; }
    t.textContent = msg || '';
    t.hidden = false;
    t.classList.toggle('bad', !!bad);
    window.requestAnimationFrame(function () { t.classList.add('show'); });
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      t.classList.remove('show');
      window.setTimeout(function () { t.hidden = true; }, 200);
    }, 2600);
  }

  function showErr(id, msg) {
    var box = $(id);
    if (!box) { return; }
    box.textContent = msg || '';
    box.hidden = !msg;
  }

  function hideErr(id) { showErr(id, ''); }
  function openDlg(id) { var d = $(id); if (d && !d.open) { d.showModal(); } }
  function closeDlg(id) { var d = $(id); if (d && d.open) { d.close(); } }

  function settleConfirm(value) {
    var fn = S.confirmResolve;
    S.confirmResolve = null;
    closeDlg('confirmDlg');
    if (fn) { fn(!!value); }
  }

  function askConfirm(title, msg, okText) {
    return new Promise(function (resolve) {
      if ($('confirmTitle')) { $('confirmTitle').textContent = title || '确认操作'; }
      if ($('confirmMsg')) { $('confirmMsg').textContent = msg || ''; }
      if ($('confirmOkBtn')) { $('confirmOkBtn').textContent = okText || '确定'; }
      S.confirmResolve = resolve;
      openDlg('confirmDlg');
    });
  }

  function aiReady() { return !!(S.meta && S.meta.ai && S.meta.ai.ready); }

  function kindLabel(k) {
    var list = (S.meta && S.meta.kinds) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].k === k) { return list[i].n; }
    }
    return k || '观点';
  }

  function limits() {
    return (S.meta && S.meta.limits) || {
      sessions: 100, rounds: 60, nodes: 200, seed: 120, goal: 400,
      userInput: 2000, nodeText: 120, nodeNote: 600
    };
  }

  function sessionOf() { return S.detail ? S.detail.session : null; }
  function roundsOf() { return (S.detail && S.detail.rounds) || []; }
  function nodesOf() { return (S.detail && S.detail.nodes) || []; }

  function nodeById(id) {
    var list = nodesOf();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { return list[i]; }
    }
    return null;
  }

  function pendingRound() {
    var rs = roundsOf();
    if (!rs.length) { return null; }
    var last = rs[rs.length - 1];
    return last.userInput ? null : last;
  }

  function currentFocusLabel() {
    var s = sessionOf();
    if (!s) { return ''; }
    var node = S.focusNodeId ? nodeById(S.focusNodeId) : null;
    return node ? node.text : s.seed;
  }

  function hasNodeText(text) {
    var low = String(text || '').trim().toLowerCase();
    var list = nodesOf();
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].text || '').trim().toLowerCase() === low) { return true; }
    }
    return false;
  }

  function replaceRound(item) {
    var rs = roundsOf();
    for (var i = 0; i < rs.length; i++) {
      if (rs[i].id === item.id) { rs[i] = item; return; }
    }
    rs.push(item);
    if (S.detail && S.detail.session) { S.detail.session.rounds = rs.length; }
  }

  function pushNode(item) {
    if (!S.detail || !item) { return; }
    var list = S.detail.nodes || (S.detail.nodes = []);
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === item.id) { list[i] = item; return; }
    }
    list.push(item);
    if (S.detail.session) { S.detail.session.nodes = list.length; }
  }

  function urlSessionId() {
    try {
      var v = parseInt(new URLSearchParams(window.location.search).get('s') || '', 10);
      return v > 0 ? v : 0;
    } catch (e) { return 0; }
  }

  function setUrlSession(id) {
    try {
      var url = new URL(window.location.href);
      if (id) { url.searchParams.set('s', String(id)); }
      else { url.searchParams.delete('s'); }
      window.history.replaceState(null, '', url.toString());
    } catch (e) { /* 忽略 */ }
  }

  /* ---------------- 左侧训练列表 ---------------- */
  function renderSidebar() {
    var count = $('sessionCount');
    if (count) { count.textContent = S.sessions.length ? S.sessions.length + ' 条' : ''; }
    var box = $('slist');
    if (!box) { return; }
    clear(box);
    if (!S.sessions.length) {
      box.appendChild(el('div', 'side-empty', '还没有训练。点上面的按钮，输入一个关键词开始。'));
      return;
    }
    S.sessions.forEach(function (item) {
      var b = el('button', 'sitem' + (item.id === S.currentId ? ' is-on' : ''));
      b.type = 'button';
      b.appendChild(el('div', 'sitem-title', item.seed));
      var meta = el('div', 'sitem-meta');
      meta.appendChild(el('span', '', (item.rounds || 0) + ' 轮'));
      meta.appendChild(el('span', '', (item.nodes || 0) + ' 节点'));
      if (item.hasSummary) { meta.appendChild(el('span', 'acc', '已复盘')); }
      meta.appendChild(el('span', '', fmtTime(item.updatedAt)));
      b.appendChild(meta);
      b.addEventListener('click', function () {
        if (item.id === S.currentId) { return; }
        loadSession(item.id);
      });
      box.appendChild(b);
    });
  }

  function refreshSessionsList() {
    return api('/question-gym/api/sessions').then(function (data) {
      S.sessions = Array.isArray(data.items) ? data.items : [];
      renderSidebar();
    }).catch(function () {});
  }

  function loadSessions() {
    return api('/question-gym/api/sessions').then(function (data) {
      S.sessions = Array.isArray(data.items) ? data.items : [];
      renderSidebar();
      var want = S.currentId || urlSessionId();
      if (!want && S.sessions.length) { want = S.sessions[0].id; }
      var exists = false;
      for (var i = 0; i < S.sessions.length; i++) {
        if (S.sessions[i].id === want) { exists = true; break; }
      }
      if (exists) { loadSession(want); return; }
      if (!S.sessions.length) {
        S.currentId = 0;
        S.detail = null;
        renderEmptyWork();
        return;
      }
      loadSession(S.sessions[0].id);
    }).catch(function (err) {
      var work = $('work');
      if (!work) { return; }
      clear(work);
      var box = el('div', 'error-box');
      box.appendChild(el('div', '', err.message || '加载训练失败。'));
      box.appendChild(btn('重试', 'btn sm', function () { loadSessions(); }));
      work.appendChild(box);
    });
  }

  function loadSession(id) {
    return api('/question-gym/api/sessions/' + id).then(function (data) {
      S.detail = {
        session: data.session,
        rounds: Array.isArray(data.rounds) ? data.rounds : [],
        nodes: Array.isArray(data.nodes) ? data.nodes : [],
        summary: data.summary || null
      };
      S.currentId = id;
      S.picked = {};
      S.draft = '';
      S.busy = '';
      S.aiErr = '';
      S.nodeBusy = false;
      var pending = pendingRound();
      S.focusNodeId = pending ? (pending.focusNodeId || 0) : 0;
      renderSidebar();
      setUrlSession(id);
      renderWork();
    }).catch(function (err) {
      toast(err.message, true);
    });
  }

  /* ---------------- 工作区 ---------------- */
  function renderEmptyWork() {
    var work = $('work');
    if (!work) { return; }
    clear(work);
    var box = el('div', 'empty');
    box.appendChild(el('h2', '', '从一个关键词开始，一轮轮往下想'));
    box.appendChild(el('p', '', 'AI 不再只给空泛的提示：它会先给 4 个具体方向，再对你的想法做逻辑点评，把每一轮的节点长成一棵思维树。'));
    var steps = el('div', 'empty-steps');
    [
      ['1', '新建训练', '写一个你想弄明白的关键词，可补一句现在的理解或想解决的问题。'],
      ['2', 'AI 给方向 → 你写想法', '每轮 AI 给 4 个具体方向；选一个或直接写自己的判断，交给 AI 点评。'],
      ['3', '沉淀思维树 + 生成复盘', 'AI 指出亮点、逻辑漏洞和建议，节点放进右侧思维树；几轮后生成一页复盘。']
    ].forEach(function (it) {
      var step = el('div', 'empty-step');
      step.appendChild(el('b', '', it[0] + '. ' + it[1] + '：'));
      step.appendChild(document.createTextNode(it[2]));
      steps.appendChild(step);
    });
    box.appendChild(steps);
    box.appendChild(btn('＋ 新建训练', 'btn primary', function () { openSessionDlg(null); }));
    work.appendChild(box);
  }

  function renderWork() {
    var work = $('work');
    if (!work) { return; }
    if (!S.detail) { renderEmptyWork(); return; }
    var s = sessionOf();
    clear(work);

    var head = el('section', 'panel');
    var trainHead = el('div', 'train-head');
    var titleBox = el('div', 'train-title');
    titleBox.appendChild(el('h2', '', s.seed));
    if (s.goal) { titleBox.appendChild(el('p', 'train-goal', s.goal)); }
    var meta = el('div', 'train-meta');
    meta.appendChild(el('span', '', '创建于 ' + fmtTime(s.createdAt)));
    meta.appendChild(el('span', '', '更新于 ' + fmtTime(s.updatedAt)));
    meta.appendChild(el('span', '', roundsOf().length + ' 轮'));
    meta.appendChild(el('span', '', nodesOf().length + ' 个节点'));
    trainHead.appendChild(titleBox);
    var acts = el('div', 'train-acts');
    acts.appendChild(btn('编辑', 'btn sm', function () { openSessionDlg(s); }));
    var sumLabel = S.busy === 'summary' ? '生成中…'
      : (S.detail.summary ? '看复盘' : '生成复盘');
    var sumBtn = btn(sumLabel, 'btn sm primary', function () {
      if (S.detail.summary) { openSummaryDialog(); } else { generateSummary(false); }
    });
    sumBtn.disabled = S.busy === 'summary' || (!S.detail.summary && !aiReady());
    acts.appendChild(sumBtn);
    acts.appendChild(btn('删除训练', 'btn sm danger', function () { deleteSession(s); }));
    trainHead.appendChild(acts);
    head.appendChild(trainHead);
    if (!aiReady()) {
      head.appendChild(el('p', 'notice', '服务端还没配文本模型 Key（DEEPSEEK_API_KEY）：AI 方向、点评和复盘暂不可用；新建训练和手动记思维树节点照常能用。'));
    }
    work.appendChild(head);

    var ws = el('div', 'workspace');
    var stream = el('section', 'panel stream');
    stream.appendChild(renderFocusBar());
    var roundsBox = el('div', 'rounds');
    roundsOf().forEach(function (round) {
      roundsBox.appendChild(renderRoundCard(round));
    });
    stream.appendChild(roundsBox);
    var composer = el('div', '');
    composer.id = 'composerBox';
    stream.appendChild(composer);
    ws.appendChild(stream);
    ws.appendChild(renderTreePanel());
    work.appendChild(ws);
    renderTree();
    renderComposer();
  }

  function renderFocusBar() {
    var bar = el('div', 'focus-bar');
    var pending = pendingRound();
    bar.appendChild(el('span', 'focus-label', pending ? '本轮焦点' : '当前焦点'));
    bar.appendChild(el('span', 'focus-chip', pending ? (pending.focusLabel || sessionOf().seed) : currentFocusLabel()));
    bar.appendChild(el('span', 'focus-tip', pending ? '写完这一轮后再换焦点' : '点右侧思维树节点可换焦点'));
    return bar;
  }

  function pickedIndexOf(round) {
    if (round.userInput) { return round.pickedIndex >= 0 ? round.pickedIndex : -1; }
    var p = S.picked[round.id];
    return (p == null) ? -1 : p;
  }

  function renderIdeaCard(round, idea, idx, selectable) {
    var picked = pickedIndexOf(round) === idx;
    var tag = selectable ? 'button' : 'div';
    var card = el(tag, 'idea-card' + (picked ? ' is-picked' : ''));
    card.dataset.idx = String(idx);
    if (selectable) {
      card.type = 'button';
      card.addEventListener('click', function () { onPickIdea(round.id, idx); });
    }
    var top = el('div', 'idea-top');
    top.appendChild(el('span', 'idea-type t-' + (idea.type || 'view'),
      idea.label || kindLabel(idea.type)));
    if (selectable) {
      top.appendChild(el('span', 'idea-pick-tip', picked ? '已选' : ''));
    } else if (picked) {
      top.appendChild(el('span', 'idea-pick-tip', '本轮切入点'));
    }
    card.appendChild(top);
    card.appendChild(el('div', 'idea-title', idea.title || ''));
    if (idea.detail) { card.appendChild(el('div', 'idea-detail', idea.detail)); }
    return card;
  }

  function renderRoundCard(round) {
    var active = !round.userInput;
    var card = el('div', 'round-card' + (active ? ' is-active' : ''));
    card.dataset.roundId = String(round.id);
    var head = el('div', 'round-head');
    head.appendChild(el('span', 'round-seq', '第 ' + round.seq + ' 轮'));
    head.appendChild(el('span', 'round-focus', '焦点：' + (round.focusLabel || '')));
    head.appendChild(el('span', 'round-time', fmtTime(round.createdAt)));
    card.appendChild(head);

    var ideas = round.ideas || [];
    if (ideas.length) {
      card.appendChild(el('div', 'sec-title', 'AI 给了 4 个方向'));
      var grid = el('div', 'ideas-grid');
      ideas.forEach(function (idea, idx) {
        grid.appendChild(renderIdeaCard(round, idea, idx, active));
      });
      card.appendChild(grid);
    } else {
      card.appendChild(el('div', 'empty-hint', '这一轮没有 AI 方向。'));
    }

    if (round.userInput) {
      var mine = el('div', 'my-idea');
      if (round.pickedIndex >= 0 && ideas[round.pickedIndex]) {
        var idea = ideas[round.pickedIndex];
        mine.appendChild(el('span', 'idea-picked-note',
          '切入点：' + (idea.label || kindLabel(idea.type)) + ' · ' + idea.title));
      }
      mine.appendChild(document.createTextNode(round.userInput));
      card.appendChild(mine);
    }

    if (round.feedback) {
      card.appendChild(renderFeedback(round, round.feedback));
    }
    return card;
  }

  function fbList(title, items, cls) {
    if (!items || !items.length) { return null; }
    var sec = el('div', 'fb-sec');
    sec.appendChild(el('div', 'fb-label ' + cls, title));
    var ul = el('ul', 'fb-list');
    items.forEach(function (text) { ul.appendChild(el('li', '', text)); });
    sec.appendChild(ul);
    return sec;
  }

  function renderFeedback(round, fb) {
    var box = el('div', 'fb-block');
    box.appendChild(el('div', 'fb-head', 'AI 点评'));
    var a = fbList('亮点', fb.highlights, 'hl');
    if (a) { box.appendChild(a); }
    var b = fbList('逻辑漏洞 / 可以追问的地方', fb.gaps, 'gap');
    if (b) { box.appendChild(b); }
    var c = fbList('具体建议', fb.suggestions, 'sug');
    if (c) { box.appendChild(c); }
    if (fb.followUp) {
      var fsec = el('div', 'fb-sec');
      fsec.appendChild(el('div', 'fb-label fu', '下一步追问'));
      fsec.appendChild(el('div', 'fb-follow', fb.followUp));
      box.appendChild(fsec);
    }
    var suggestNodes = fb.nodes || [];
    if (suggestNodes.length) {
      var nsec = el('div', 'fb-sec');
      nsec.appendChild(el('div', 'fb-label sug', '可以放进思维树的节点'));
      var wrap = el('div', 'fb-nodes');
      suggestNodes.forEach(function (n) {
        var pill = el('span', 'fb-node');
        pill.dataset.text = n.text;
        pill.appendChild(el('span', 'kind', n.label || kindLabel(n.kind)));
        pill.appendChild(el('span', 'txt', n.text));
        var exists = hasNodeText(n.text);
        var add = btn(exists ? '已在树里' : '＋ 加入', '', function () {
          addFeedbackNode(round, n, add);
        });
        add.disabled = exists;
        pill.appendChild(add);
        wrap.appendChild(pill);
      });
      nsec.appendChild(wrap);
      box.appendChild(nsec);
    }
    return box;
  }

  function onPickIdea(roundId, idx) {
    if (S.busy) { return; }
    var round = null;
    roundsOf().forEach(function (r) { if (r.id === roundId) { round = r; } });
    if (!round || round.userInput) { return; }
    var cur = S.picked[roundId];
    var next = (cur === idx) ? -1 : idx;
    S.picked[roundId] = next;
    var card = document.querySelector('.round-card[data-round-id="' + roundId + '"]');
    if (card) {
      var cards = card.querySelectorAll('.idea-card');
      Array.prototype.forEach.call(cards, function (node) {
        var on = next >= 0 && parseInt(node.dataset.idx, 10) === next;
        node.classList.toggle('is-picked', on);
        var tip = node.querySelector('.idea-pick-tip');
        if (tip) { tip.textContent = on ? '已选' : ''; }
      });
    }
    renderComposer();
  }

  /* ---------------- 底部输入区 ---------------- */
  function renderComposer() {
    var box = $('composerBox');
    if (!box) { return; }
    clear(box);
    var wrap = el('div', 'composer');
    var pending = pendingRound();
    var s = sessionOf();

    if (pending) {
      var focus = el('div', 'focus-line');
      focus.appendChild(el('span', '', '第 ' + pending.seq + ' 轮 · 围绕'));
      focus.appendChild(el('b', '', pending.focusLabel || s.seed));
      wrap.appendChild(focus);

      var pickedIdx = pickedIndexOf(pending);
      var ideas = pending.ideas || [];
      if (pickedIdx >= 0 && ideas[pickedIdx]) {
        var line = el('div', 'picked-line');
        line.appendChild(document.createTextNode('切入点：'));
        line.appendChild(el('b', '', (ideas[pickedIdx].label || kindLabel(ideas[pickedIdx].type)) +
          ' · ' + ideas[pickedIdx].title));
        line.appendChild(btn('取消选择', 'lnk', function () {
          S.picked[pending.id] = -1;
          renderWork();
        }));
        wrap.appendChild(line);
      }

      var busyRespond = S.busy === 'respond';
      var busyRefresh = S.busy === 'refresh';
      var submit = null;
      var ta = document.createElement('textarea');
      ta.maxLength = limits().userInput || 2000;
      ta.placeholder = '顺着一个方向写写你的想法，或者直接写自己的观点、例子、疑问……AI 会引用你的话来点评。';
      ta.value = S.draft || '';
      ta.addEventListener('input', function () {
        S.draft = ta.value;
        if (submit) {
          submit.disabled = busyRespond || busyRefresh || !aiReady() || !String(S.draft || '').trim();
        }
      });
      wrap.appendChild(ta);

      var acts = el('div', 'composer-acts');
      submit = btn(busyRespond ? 'AI 正在点评…' : '交给 AI 点评', 'btn primary',
        function () { submitRespond(pending); });
      submit.disabled = busyRespond || busyRefresh || !aiReady() || !String(S.draft || '').trim();
      acts.appendChild(submit);
      var again = btn(busyRefresh ? '换方向中…' : '换一组方向', 'btn sm',
        function () { refreshIdeas(pending); });
      again.disabled = busyRespond || busyRefresh || !aiReady();
      acts.appendChild(again);
      acts.appendChild(el('span', 'hint', aiReady()
        ? 'AI 会指出亮点、逻辑漏洞和具体建议；写完点左边提交。'
        : '服务端没配文本模型 Key，AI 点评暂不可用。'));
      wrap.appendChild(acts);
      if (S.aiErr) { wrap.appendChild(el('p', 'ai-err', S.aiErr)); }
      box.appendChild(wrap);
      return;
    }

    var cta = el('div', 'cta-box');
    var line2 = el('div', 'focus-line');
    line2.appendChild(el('span', '', '下一轮从'));
    line2.appendChild(el('b', '', currentFocusLabel()));
    line2.appendChild(el('span', '', '展开'));
    if (S.focusNodeId) {
      line2.appendChild(btn('回到根关键词', 'lnk', function () { selectFocus(0); }));
    }
    cta.appendChild(line2);
    var busyIdeas = S.busy === 'ideas';
    var rs = roundsOf();
    cta.appendChild(el('p', '', rs.length
      ? 'AI 会围绕当前焦点给 4 个新的具体方向，不重复已有节点；也可以在右侧点别的节点换焦点。'
      : '让 AI 先从这个关键词展开 4 个具体方向，你挑一个或直接写下自己的想法。'));
    var ctaActs = el('div', 'cta-acts');
    var go = btn(busyIdeas ? 'AI 正在想方向…' : (rs.length ? '继续下一轮' : '让 AI 展开 4 个方向'),
      'btn primary', function () { createRound(); });
    go.disabled = busyIdeas || !aiReady();
    ctaActs.appendChild(go);
    if (!aiReady()) {
      ctaActs.appendChild(el('span', 'hint', '服务端没配模型 Key，AI 方向暂不可用。'));
    } else if (rs.length) {
      ctaActs.appendChild(el('span', 'hint', '第 ' + (rs.length + 1) + ' 轮'));
    }
    cta.appendChild(ctaActs);
    if (S.aiErr) { cta.appendChild(el('p', 'ai-err', S.aiErr)); }
    wrap.appendChild(cta);
    box.appendChild(wrap);
  }

  /* ---------------- 思维树 ---------------- */
  function renderTreePanel() {
    var pane = el('aside', 'panel tree-pane');
    pane.id = 'treePane';
    var head = el('div', 'tree-head');
    head.appendChild(el('b', '', '思维树'));
    head.appendChild(el('span', 'mini', nodesOf().length + ' 个节点'));
    var toggle = btn('收起', 'lnk', function () {
      pane.classList.toggle('tree-collapsed');
      toggle.textContent = pane.classList.contains('tree-collapsed') ? '展开' : '收起';
    });
    head.appendChild(toggle);
    pane.appendChild(head);
    var body = el('div', 'tree-body');
    body.id = 'treeBody';
    var root = el('button', 'tree-root');
    root.id = 'treeRoot';
    root.type = 'button';
    root.addEventListener('click', function () { selectFocus(0); });
    body.appendChild(root);
    var list = el('div', 'tree-list');
    list.id = 'treeList';
    body.appendChild(list);
    var add = el('div', 'tree-add');
    var row = el('div', 'tree-add-row');
    var sel = document.createElement('select');
    sel.id = 'treeKind';
    ((S.meta && S.meta.kinds) || []).forEach(function (k) {
      var opt = document.createElement('option');
      opt.value = k.k;
      opt.textContent = k.n;
      sel.appendChild(opt);
    });
    var inp = document.createElement('input');
    inp.type = 'text';
    inp.id = 'treeInput';
    inp.maxLength = limits().nodeText || 120;
    inp.placeholder = '自己记一个节点…';
    var addBtn = btn('加入', 'btn xs', addManualNode);
    row.appendChild(sel);
    row.appendChild(inp);
    row.appendChild(addBtn);
    add.appendChild(row);
    add.appendChild(el('div', 'tree-hint', '新节点会挂在当前焦点下；点节点可切换下一次扩展的焦点。'));
    body.appendChild(add);
    pane.appendChild(body);
    renderTree();
    return pane;
  }

  function renderTree() {
    var root = $('treeRoot');
    var list = $('treeList');
    if (!root || !list) { return; }
    var s = sessionOf();
    clear(root);
    root.className = 'tree-root' + (S.focusNodeId === 0 ? ' is-on' : '');
    root.appendChild(el('span', 'kind', '根'));
    root.appendChild(el('span', '', s ? s.seed : ''));
    clear(list);

    var nodes = nodesOf();
    if (!nodes.length) {
      list.appendChild(el('div', 'tree-empty empty-hint',
        '还没有节点：选一轮 AI 的方向，或把点评里的建议加进来。'));
      return;
    }
    var ids = {};
    nodes.forEach(function (n) { ids[n.id] = true; });
    var children = {};
    nodes.forEach(function (n) {
      var p = (n.parentId && ids[n.parentId]) ? n.parentId : 0;
      if (!children[p]) { children[p] = []; }
      children[p].push(n);
    });
    var seen = {};
    var ordered = [];
    (function walk(pid, depth) {
      (children[pid] || []).forEach(function (n) {
        if (seen[n.id] || depth > 10) { return; }
        seen[n.id] = true;
        ordered.push({ node: n, depth: depth });
        walk(n.id, depth + 1);
      });
    })(0, 1);

    ordered.forEach(function (entry) {
      var n = entry.node;
      var item = el('div', 'tree-item' + (S.focusNodeId === n.id ? ' is-on' : ''));
      item.dataset.nodeId = String(n.id);
      item.style.marginLeft = String(Math.min(entry.depth, 5) * 10) + 'px';
      var main = document.createElement('button');
      main.type = 'button';
      main.className = 'tree-main';
      main.title = n.note || n.text;
      main.addEventListener('click', function () { selectFocus(n.id); });
      var top = el('span', 'tree-top');
      top.appendChild(el('span', 'tree-kind k-' + n.kind, n.kindLabel || kindLabel(n.kind)));
      top.appendChild(el('span', 'tree-src', n.source === 'ai' ? 'AI' : '我'));
      main.appendChild(top);
      main.appendChild(el('span', 'tree-text', n.text));
      if (n.note) { main.appendChild(el('span', 'tree-note', n.note)); }
      item.appendChild(main);
      item.appendChild(btn('×', 'tree-del', function () { deleteNode(n); }, '删除这个节点及其子节点'));
      list.appendChild(item);
    });
  }

  function selectFocus(nodeId) {
    if (S.busy) { return; }
    if (pendingRound()) {
      toast('先把这一轮写完交给 AI 点评，再换焦点。');
      return;
    }
    if (nodeId && !nodeById(nodeId)) { nodeId = 0; }
    S.focusNodeId = nodeId;
    var root = $('treeRoot');
    if (root) { root.classList.toggle('is-on', nodeId === 0); }
    var items = document.querySelectorAll('.tree-item');
    Array.prototype.forEach.call(items, function (item) {
      item.classList.toggle('is-on', parseInt(item.dataset.nodeId, 10) === nodeId);
    });
    renderFocusBarRefresh();
    renderComposer();
  }

  function renderFocusBarRefresh() {
    var bar = document.querySelector('.focus-bar');
    if (!bar) { return; }
    var chip = bar.querySelector('.focus-chip');
    if (chip) { chip.textContent = currentFocusLabel(); }
  }

  function syncFbNodeButtons() {
    var pills = document.querySelectorAll('.fb-node');
    Array.prototype.forEach.call(pills, function (pill) {
      var add = pill.querySelector('button');
      if (!add) { return; }
      if (hasNodeText(pill.dataset.text)) {
        add.disabled = true;
        add.textContent = '已在树里';
      }
    });
  }

  function addFeedbackNode(round, n, button) {
    if (S.nodeBusy) { return; }
    var parentId = round.nodeId || round.focusNodeId || 0;
    if (parentId && !nodeById(parentId)) { parentId = 0; }
    S.nodeBusy = true;
    button.disabled = true;
    button.textContent = '加入中…';
    api('/question-gym/api/sessions/' + S.currentId + '/nodes', {
      method: 'POST',
      body: JSON.stringify({
        parentId: parentId, kind: n.kind || 'insight', text: n.text,
        note: '', source: 'ai'
      })
    }).then(function (data) {
      S.nodeBusy = false;
      pushNode(data.item);
      renderTree();
      syncFbNodeButtons();
      toast('已放进思维树');
      refreshSessionsList();
    }).catch(function (err) {
      S.nodeBusy = false;
      button.disabled = false;
      button.textContent = '＋ 加入';
      toast(err.message, true);
    });
  }

  function addManualNode() {
    if (S.nodeBusy) { return; }
    var sel = $('treeKind');
    var inp = $('treeInput');
    var text = inp ? inp.value.trim() : '';
    if (!text) { toast('先写一个节点内容。', true); if (inp) { inp.focus(); } return; }
    var parentId = S.focusNodeId || 0;
    S.nodeBusy = true;
    api('/question-gym/api/sessions/' + S.currentId + '/nodes', {
      method: 'POST',
      body: JSON.stringify({
        parentId: parentId, kind: (sel && sel.value) || 'view', text: text,
        note: '', source: 'user'
      })
    }).then(function (data) {
      S.nodeBusy = false;
      pushNode(data.item);
      if (inp) { inp.value = ''; }
      renderTree();
      syncFbNodeButtons();
      toast('已加入思维树');
      refreshSessionsList();
    }).catch(function (err) {
      S.nodeBusy = false;
      toast(err.message, true);
    });
  }

  function deleteNode(node) {
    askConfirm('删除节点', '删除「' + node.text + '」以及它下面的子节点？', '删除').then(function (ok) {
      if (!ok) { return; }
      api('/question-gym/api/nodes/' + node.id, { method: 'DELETE' }).then(function () {
        var nodes = nodesOf();
        var remove = {};
        remove[node.id] = true;
        var changed = true;
        while (changed) {
          changed = false;
          nodes.forEach(function (n) {
            if (!remove[n.id] && remove[n.parentId]) {
              remove[n.id] = true;
              changed = true;
            }
          });
        }
        S.detail.nodes = nodes.filter(function (n) { return !remove[n.id]; });
        S.detail.session.nodes = S.detail.nodes.length;
        if (remove[S.focusNodeId]) { S.focusNodeId = 0; }
        var pending = pendingRound();
        if (pending && remove[pending.focusNodeId]) { pending.focusNodeId = 0; }
        renderWork();
        toast('已删除节点');
        refreshSessionsList();
      }).catch(function (err) { toast(err.message, true); });
    });
  }

  /* ---------------- 回合与 AI 动作 ---------------- */
  function scrollToLastRound() {
    var cards = document.querySelectorAll('.round-card');
    if (!cards.length) { return; }
    var last = cards[cards.length - 1];
    try { if (last.scrollIntoView) { last.scrollIntoView({ block: 'nearest' }); } } catch (e) {}
  }

  function createRound() {
    if (S.busy || !aiReady()) { return; }
    if (pendingRound()) { toast('先把上一轮的想法交给 AI 点评。', true); return; }
    S.busy = 'ideas';
    S.aiErr = '';
    renderComposer();
    api('/question-gym/api/sessions/' + S.currentId + '/rounds', {
      method: 'POST',
      body: JSON.stringify({ focusNodeId: S.focusNodeId || 0 })
    }).then(function (data) {
      S.busy = '';
      replaceRound(data.round);
      S.focusNodeId = data.round.focusNodeId || 0;
      S.draft = '';
      S.picked[data.round.id] = -1;
      renderWork();
      scrollToLastRound();
      refreshSessionsList();
    }).catch(function (err) {
      S.busy = '';
      S.aiErr = err.message;
      renderComposer();
      toast(err.message, true);
    });
  }

  function refreshIdeas(round) {
    if (S.busy || !aiReady()) { return; }
    S.busy = 'refresh';
    S.aiErr = '';
    renderComposer();
    api('/question-gym/api/rounds/' + round.id + '/refresh', { method: 'POST' }).then(function (data) {
      S.busy = '';
      replaceRound(data.round);
      S.picked[round.id] = -1;
      renderWork();
      toast('换了一组新方向');
    }).catch(function (err) {
      S.busy = '';
      S.aiErr = err.message;
      renderComposer();
      toast(err.message, true);
    });
  }

  function submitRespond(round) {
    if (S.busy || !aiReady()) { return; }
    var text = String(S.draft || '').trim();
    if (!text) { toast('先写几句你的想法，再交给 AI 点评。', true); return; }
    var picked = S.picked[round.id];
    var pickedIndex = (picked == null) ? -1 : picked;
    if (pickedIndex >= (round.ideas || []).length) { pickedIndex = -1; }
    S.busy = 'respond';
    S.aiErr = '';
    renderComposer();
    api('/question-gym/api/rounds/' + round.id + '/respond', {
      method: 'POST',
      body: JSON.stringify({ userInput: text, pickedIndex: pickedIndex })
    }).then(function (data) {
      S.busy = '';
      replaceRound(data.round);
      if (data.node) { pushNode(data.node); }
      S.draft = '';
      S.picked[round.id] = -1;
      renderWork();
      scrollToLastRound();
      toast('AI 点评好了');
      refreshSessionsList();
    }).catch(function (err) {
      S.busy = '';
      S.aiErr = err.message;
      renderComposer();
      toast(err.message, true);
    });
  }

  /* ---------------- 复盘 ---------------- */
  function summarySection(title, items) {
    if (!items || !items.length) { return null; }
    var sec = el('div', 'summary-sec');
    sec.appendChild(el('h3', '', title));
    var ul = el('ul', '');
    items.forEach(function (t) { ul.appendChild(el('li', '', t)); });
    sec.appendChild(ul);
    return sec;
  }

  function renderSummaryBody(summary) {
    var body = $('summaryBody');
    if (!body) { return; }
    body.className = 'summary-body';
    clear(body);
    if (!summary) {
      body.appendChild(el('p', 'empty-hint', '还没有复盘。点「生成复盘」让 AI 把这次训练整理成一页。'));
      return;
    }
    if (summary.overview) {
      body.appendChild(el('p', 'summary-overview', summary.overview));
    }
    [
      ['已经展开的主线', summary.branches],
      ['最值得保留的想法', summary.bestIdeas],
      ['还没验证的问题', summary.openQuestions],
      ['下一步建议', summary.nextSteps]
    ].forEach(function (pair) {
      var sec = summarySection(pair[0], pair[1]);
      if (sec) { body.appendChild(sec); }
    });
    if (!body.children.length) {
      body.appendChild(el('p', 'empty-hint', '这次复盘没有可显示的内容。'));
    }
  }

  function syncSummaryButtons() {
    var regen = $('summaryRegenBtn');
    if (regen) {
      var busy = S.busy === 'summary';
      regen.disabled = busy || !aiReady();
      regen.textContent = busy ? '生成中…' : '重新生成复盘';
    }
  }

  function openSummaryDialog() {
    var summary = S.detail && S.detail.summary;
    renderSummaryBody(summary);
    syncSummaryButtons();
    openDlg('summaryDlg');
  }

  function generateSummary(fromDialog) {
    if (S.busy || !aiReady()) { return; }
    S.busy = 'summary';
    S.aiErr = '';
    if (fromDialog) {
      var body = $('summaryBody');
      if (body) {
        body.className = 'summary-body';
        clear(body);
        var loading = el('p', 'empty-hint');
        loading.appendChild(el('span', 'spin-dot'));
        loading.appendChild(document.createTextNode('AI 正在整理这次训练…'));
        body.appendChild(loading);
      }
      syncSummaryButtons();
    } else {
      renderWork();
    }
    api('/question-gym/api/sessions/' + S.currentId + '/summary', { method: 'POST' }).then(function (data) {
      S.busy = '';
      if (S.detail) {
        S.detail.summary = data.summary;
        if (data.item) { S.detail.session = Object.assign({}, S.detail.session, data.item); }
      }
      if (fromDialog) {
        renderSummaryBody(data.summary);
        syncSummaryButtons();
        toast('复盘已更新');
      } else {
        renderWork();
        openSummaryDialog();
        toast('复盘生成好了');
      }
      refreshSessionsList();
    }).catch(function (err) {
      S.busy = '';
      if (fromDialog) {
        renderSummaryBody(S.detail ? S.detail.summary : null);
        syncSummaryButtons();
      } else {
        renderWork();
      }
      toast(err.message, true);
    });
  }

  /* ---------------- 训练增删改 ---------------- */
  function openSessionDlg(session) {
    S.editingId = session ? session.id : 0;
    var dlg = $('sessionDlg');
    if ($('sessionDlgTitle')) { $('sessionDlgTitle').textContent = session ? '编辑训练' : '新建训练'; }
    $('fSSeed').value = session ? session.seed : '';
    $('fSGoal').value = session ? (session.goal || '') : '';
    $('fSSeed').maxLength = limits().seed || 120;
    $('fSGoal').maxLength = limits().goal || 400;
    hideErr('sessionErr');
    var save = $('sessionSaveBtn');
    save.disabled = false;
    save.textContent = session ? '保存' : '开始训练';
    openDlg('sessionDlg');
    window.setTimeout(function () { try { $('fSSeed').focus(); } catch (e) {} }, 30);
  }

  function submitSessionForm(e) {
    if (e) { e.preventDefault(); }
    var seed = String($('fSSeed').value || '').trim();
    var goal = String($('fSGoal').value || '').trim();
    if (!seed) { showErr('sessionErr', '给训练起个关键词。'); $('fSSeed').focus(); return; }
    if (seed.length > (limits().seed || 120)) {
      showErr('sessionErr', '关键词太长了。'); $('fSSeed').focus(); return;
    }
    if (goal.length > (limits().goal || 400)) {
      showErr('sessionErr', '这段说明太长了。'); $('fSGoal').focus(); return;
    }
    var save = $('sessionSaveBtn');
    save.disabled = true;
    save.textContent = '保存中…';
    hideErr('sessionErr');
    var editing = S.editingId;
    var req = editing
      ? api('/question-gym/api/sessions/' + editing, {
        method: 'PATCH', body: JSON.stringify({ seed: seed, goal: goal })
      })
      : api('/question-gym/api/sessions', {
        method: 'POST', body: JSON.stringify({ seed: seed, goal: goal })
      });
    req.then(function (data) {
      closeDlg('sessionDlg');
      if (editing) {
        toast('已保存');
        loadSession(editing);
      } else {
        toast('训练建好了，可以让 AI 展开了');
        S.currentId = data.item.id;
        return refreshSessionsList().then(function () { loadSession(data.item.id); });
      }
    }).catch(function (err) {
      save.disabled = false;
      save.textContent = editing ? '保存' : '开始训练';
      showErr('sessionErr', err.message);
    });
  }

  function deleteSession(session) {
    askConfirm('删除训练', '删除「' + session.seed + '」以及它的所有回合和思维树节点？', '删除').then(function (ok) {
      if (!ok) { return; }
      api('/question-gym/api/sessions/' + session.id, { method: 'DELETE' }).then(function () {
        S.currentId = 0;
        S.detail = null;
        setUrlSession(0);
        toast('已删除训练');
        loadSessions();
      }).catch(function (err) { toast(err.message, true); });
    });
  }

  /* ---------------- 顶部切换：提问训练场 / 判断力教练 ----------------
   * 判断力教练是另一个完整页面，装在 iframe 里（它有自己的配色和 DOM id，硬拼进同一个文件会互相污染）。
   * 切 tab 只是显示 / 隐藏，iframe 第一次要显示时才设 src，切回来不重新加载。 */
  var HUB_COPY = {
    qg: {
      title: '提问训练场',
      stat: '关键词扩展 · 逻辑训练',
      sub: '给一个关键词，AI 先展开 4 个具体方向；你写下自己的想法，它再帮你找亮点、挑逻辑漏洞、给建议和下一步追问，每一轮都长进右手边的思维树里。',
      doc: '提问训练场 · 逻辑训练'
    },
    judge: {
      title: '判断力教练',
      stat: '先押注 · 再看牌 · 到期对答案',
      sub: '写下正在犹豫的真事、你的打算和几成把握；AI 摊开事实、猜测和你在赌什么，到日子回来对答案。',
      doc: '判断力教练'
    }
  };

  function initHubTabs() {
    var tabs = document.querySelectorAll('.hub-tab[data-tab]');
    var stage = $('judgeStage');
    var frame = $('judgeFrame');
    if (!tabs.length || !stage || !frame) { return; }
    var lastScroll = 0;

    function recParam() {
      var m = /[?&]r=([0-9]+)/.exec(location.search || '');
      return m ? m[1] : '';
    }

    function show(key, keepScroll) {
      key = key === 'judge' ? 'judge' : 'qg';
      var wasJudge = document.documentElement.getAttribute('data-tab') === 'judge';
      if (key === 'judge' && !wasJudge) { lastScroll = window.scrollY || 0; }
      document.body.classList.toggle('tab-judge', key === 'judge');
      document.documentElement.setAttribute('data-tab', key);
      Array.prototype.forEach.call(tabs, function (b) {
        var on = b.getAttribute('data-tab') === key;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      stage.hidden = key !== 'judge';
      if (key === 'judge' && !frame.getAttribute('src')) {
        var r = recParam();
        frame.setAttribute('src', '/judgement-trainer?embed=1' +
          (r ? '&r=' + encodeURIComponent(r) : ''));
      }
      var copy = HUB_COPY[key];
      if ($('brandTitle')) { $('brandTitle').textContent = copy.title; }
      if ($('brandStat')) { $('brandStat').textContent = copy.stat; }
      if ($('brandSub')) { $('brandSub').textContent = copy.sub; }
      document.title = copy.doc;
      try {
        var url = new URL(location.href);
        if (key === 'judge') { url.searchParams.set('tab', 'judge'); }
        else { url.searchParams.delete('tab'); }
        history.replaceState(null, '', url.pathname +
          (url.search ? '?' + url.searchParams.toString() : ''));
      } catch (e) {}
      if (key === 'qg' && !keepScroll) {
        var y = lastScroll || 0;
        if (y) { window.requestAnimationFrame(function () { window.scrollTo(0, y); }); }
      }
    }

    Array.prototype.forEach.call(tabs, function (b) {
      b.addEventListener('click', function () { show(b.getAttribute('data-tab')); });
    });
    var m = /[?&]tab=(judge|qg)/.exec(location.search || '');
    show(m ? m[1] : 'qg', true);
  }

  /* ---------------- 初始化与全局事件 ---------------- */
  function bind() {
    $('newSessionBtn').addEventListener('click', function () { openSessionDlg(null); });
    $('sessionForm').addEventListener('submit', submitSessionForm);
    Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (b) {
      b.addEventListener('click', function () { closeDlg(b.dataset.close); });
    });
    $('sessionDlg').addEventListener('click', function (e) {
      if (e.target === $('sessionDlg')) { closeDlg('sessionDlg'); }
    });
    $('confirmOkBtn').addEventListener('click', function () { settleConfirm(true); });
    $('confirmCancelBtn').addEventListener('click', function () { settleConfirm(false); });
    $('confirmDlg').addEventListener('click', function (e) {
      if (e.target === $('confirmDlg')) { settleConfirm(false); }
    });
    $('confirmDlg').addEventListener('close', function () {
      if (S.confirmResolve) { settleConfirm(false); }
    });
    $('summaryCloseBtn').addEventListener('click', function () { closeDlg('summaryDlg'); });
    $('summaryCloseBtn2').addEventListener('click', function () { closeDlg('summaryDlg'); });
    $('summaryDlg').addEventListener('click', function (e) {
      if (e.target === $('summaryDlg')) { closeDlg('summaryDlg'); }
    });
    $('summaryRegenBtn').addEventListener('click', function () { generateSummary(true); });
  }

  function init() {
    initHubTabs();
    bind();
    api('/question-gym/api/meta').then(function (data) {
      S.meta = data;
      return loadSessions();
    }).catch(function (err) {
      var work = $('work');
      if (!work) { return; }
      clear(work);
      var box = el('div', 'error-box');
      box.appendChild(el('div', '', err.message || '初始化失败。'));
      box.appendChild(btn('重试', 'btn sm', function () { window.location.reload(); }));
      work.appendChild(box);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
