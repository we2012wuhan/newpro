(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var SCORE_LABELS = { mood: '心情', energy: '精力', progress: '推进感' };
  var SCORE_KEYS = ['mood', 'energy', 'progress'];
  var KIND_LABELS = {
    progress: '进展',
    decision: '决定',
    blocker: '卡点',
    moment: '时刻',
    other: '事件'
  };

  var state = {
    opened: false,
    year: 0,
    loadedYear: 0,
    loading: false,
    seq: 0,
    cards: [],
    cardsData: null,
    dash: null,
    busy: {},
    messages: {},
    editing: null,
    openMonth: '',
    toastTimer: 0
  };

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        node.setAttribute(key, String(attrs[key]));
      });
    }
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function toast(message, bad) {
    var box = $('toast');
    if (!box) return;
    box.hidden = false;
    box.textContent = String(message || '');
    box.classList.toggle('bad', !!bad);
    box.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      box.classList.remove('show');
      setTimeout(function () { box.hidden = true; }, 220);
    }, bad ? 4200 : 2600);
  }

  function request(method, url, body) {
    var opts = {
      method: method || 'GET',
      credentials: 'same-origin',
      headers: { 'Accept': 'application/json' }
    };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (resp) {
      if (resp.status === 401) {
        location.href = '/login';
        throw new Error('登录已失效，请重新登录。');
      }
      return resp.text().then(function (text) {
        var data = {};
        if (text) {
          try { data = JSON.parse(text); } catch (e) { data = {}; }
        }
        if (!resp.ok || !data.ok) {
          var err = new Error(data.message || data.msg || data.detail ||
            '请求失败（HTTP ' + resp.status + '）。');
          err.status = resp.status;
          throw err;
        }
        return data;
      });
    }).catch(function (err) {
      if (err && err.message) throw err;
      throw new Error('网络连接失败，请稍后再试。');
    });
  }

  function currentYear() {
    return new Date().getFullYear();
  }

  function setMessage(month, text, bad) {
    if (!text) {
      delete state.messages[month];
      return;
    }
    state.messages[month] = { text: text, bad: !!bad };
  }

  function formatNumber(value) {
    var num = Number(value || 0);
    if (num >= 10000) {
      return (Math.round(num / 100) / 100) + ' 万';
    }
    return String(num);
  }

  function monthShort(month) {
    var m = Number(String(month || '').slice(5, 7));
    return m ? m + '月' : String(month || '');
  }

  function jumpDay(day, noteId) {
    if (!day) return;
    closeMonthDialog();
    document.dispatchEvent(new CustomEvent('tb-notes-open-day', {
      detail: { day: day, noteId: Number(noteId || 0) }
    }));
  }

  function evidenceButton(parent, day, noteId) {
    if (!day) return;
    var btn = el('button', 'rv-evidence', '查看当天记录');
    btn.type = 'button';
    btn.title = day + ' 的记录';
    btn.addEventListener('click', function () { jumpDay(day, noteId); });
    parent.appendChild(btn);
  }

  // ---------------- 数据加载 ----------------
  function load() {
    var year = state.year;
    var seq = ++state.seq;
    state.loading = true;
    renderHead();
    if (state.loadedYear !== year) {
      clear($('reviewMonths'));
      $('reviewMonths').appendChild(el('div', 'rv-dash-empty', '正在读取月度记录……'));
      clear($('reviewDashboard'));
      $('reviewDashboard').appendChild(el('div', 'rv-dash-empty', '正在汇总这一年……'));
    }
    return Promise.all([
      request('GET', '/notes/api/review/cards?year=' + encodeURIComponent(year)),
      request('GET', '/notes/api/review/year?year=' + encodeURIComponent(year))
    ]).then(function (results) {
      if (seq !== state.seq) return;
      state.loading = false;
      state.loadedYear = year;
      state.cardsData = results[0];
      state.cards = results[0].months || [];
      state.dash = results[1];
      renderHead();
      renderDashboard();
      renderMonths();
      renderMonthDialog();
    }).catch(function (err) {
      if (seq !== state.seq) return;
      state.loading = false;
      renderError(err.message || '年度复盘加载失败。');
    });
  }

  function renderError(message) {
    if (state.openMonth) closeMonthDialog();
    renderHead();
    var months = $('reviewMonths');
    clear(months);
    var box = el('div', 'rv-dash-empty');
    box.appendChild(el('div', '', message));
    var retry = el('button', 'rv-mini', '重试');
    retry.type = 'button';
    retry.style.marginTop = '8px';
    retry.addEventListener('click', function () { load(); });
    box.appendChild(retry);
    months.appendChild(box);
    clear($('reviewDashboard'));
    $('reviewDashboard').appendChild(el('div', 'rv-dash-empty', '年度看板暂时读不出来。'));
  }

  function renderLoading() {
    renderHead();
  }

  function renderHead() {
    var yearEl = $('reviewYear');
    if (yearEl) yearEl.textContent = String(state.year);
    var prev = $('reviewPrevYear');
    var next = $('reviewNextYear');
    var thisYear = $('reviewThisYear');
    if (prev) prev.disabled = !!state.loading || state.year <= 1970;
    if (next) next.disabled = !!state.loading || state.year >= currentYear();
    if (thisYear) thisYear.disabled = !!state.loading || state.year === currentYear();
    var hint = $('reviewHeadHint');
    if (!hint) return;
    var overview = state.dash && state.dash.overview;
    if (state.loadedYear === state.year && overview) {
      hint.textContent = '这一年共 ' + overview.noteCount + ' 条记录 · 已生成 ' +
        overview.generatedMonths + ' / 12 张月度卡片' +
        (overview.generatedMonths < 12 ? ' · 生成月度卡片后年度看板会自动汇总' : '');
    } else if (!state.loading) {
      hint.textContent = '把每个月的记录整理成卡片，再看全年趋势。先生成月度卡片，年度看板会自动汇总。';
    }
  }

  function shiftYear(delta) {
    if (state.loading) return;
    var nextYear = state.year + delta;
    if (nextYear < 1970 || nextYear > currentYear()) return;
    if (nextYear === state.year) return;
    closeMonthDialog();
    state.year = nextYear;
    state.loadedYear = 0;
    state.cards = [];
    state.dash = null;
    state.messages = {};
    load();
  }

  function open() {
    if (!state.opened) {
      state.opened = true;
      state.year = currentYear();
      bind();
    }
    if (!state.loading) load();
    else renderHead();
  }

  // ---------------- 月度卡片 ----------------
  function badge(cls, text) {
    return el('span', 'rv-badge ' + cls, text);
  }

  function miniButton(text, cls) {
    var btn = el('button', 'rv-mini' + (cls ? ' ' + cls : ''), text);
    btn.type = 'button';
    return btn;
  }

  function scoreChip(key, value) {
    var score = Number(value || 0);
    var chip = el('span', 'rv-score ' + key);
    chip.appendChild(el('span', '', SCORE_LABELS[key]));
    for (var i = 1; i <= 5; i++) {
      chip.appendChild(el('i', i <= score ? 'on' : ''));
    }
    chip.appendChild(el('b', '', score > 0 ? String(score) : '—'));
    return chip;
  }

  function kindLabel(kind) {
    return KIND_LABELS[kind] || KIND_LABELS.other;
  }

  function collectCardItems(card) {
    var combined = [];
    var seen = {};
    function push(kind, day, title, detail, noteId) {
      var name = String(title || '').trim();
      var more = String(detail || '').trim();
      if (!name && !more) return;
      var key = [kind, day || '', name, more].join('|').toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      combined.push({
        kind: kind,
        day: day || '',
        title: name || more.slice(0, 40),
        detail: name ? more : '',
        noteId: Number(noteId || 0)
      });
    }
    (card.events || []).forEach(function (item) {
      if (!item) return;
      push(item.kind || 'other', item.day, item.title, item.detail, item.noteId);
    });
    (card.decisions || []).forEach(function (item) {
      if (!item) return;
      push('decision', item.day, item.text, '', item.noteId);
    });
    (card.blockers || []).forEach(function (item) {
      if (!item) return;
      push('blocker', item.day, item.text, '', item.noteId);
    });
    combined.sort(function (a, b) {
      if (a.day && b.day) {
        if (a.day < b.day) return -1;
        if (a.day > b.day) return 1;
        return 0;
      }
      if (a.day) return -1;
      if (b.day) return 1;
      return 0;
    });
    return combined;
  }

  function renderCardEvent(item) {
    var row = el('div', 'rv-event');
    row.appendChild(el('span', 'rv-kind ' + (item.kind || 'other'), kindLabel(item.kind)));
    var body = el('div', 'rv-event-body');
    body.appendChild(el('span', 'rv-event-title', item.title));
    if (item.detail) {
      body.appendChild(document.createTextNode(' '));
      body.appendChild(el('span', 'rv-event-detail', item.detail));
    }
    if (item.day) {
      body.appendChild(el('span', 'rv-event-day', item.day));
    }
    evidenceButton(body, item.day, item.noteId);
    row.appendChild(body);
    return row;
  }

  function renderQuote(item) {
    var quote = el('p', 'rv-quote');
    quote.appendChild(document.createTextNode(item.text || ''));
    var meta = el('span', 'rv-quote-meta');
    meta.appendChild(document.createTextNode(item.day || '原文摘录'));
    if (item.day) {
      var btn = el('button', 'rv-evidence', '查看当天记录');
      btn.type = 'button';
      btn.addEventListener('click', function () { jumpDay(item.day, item.noteId); });
      meta.appendChild(document.createTextNode(' · '));
      meta.appendChild(btn);
    }
    quote.appendChild(meta);
    return quote;
  }

  function renderCardBody(card) {
    var frag = document.createDocumentFragment();
    var summary = String(card.summary || '').trim();
    frag.appendChild(el('p', 'rv-summary' + (summary ? '' : ' rv-empty-line'),
      summary || '这张卡片还没有总结，可以点「编辑」补上。'));

    var scores = card.scores && typeof card.scores === 'object' ? card.scores : {};
    var scoreRow = el('div', 'rv-scores');
    SCORE_KEYS.forEach(function (key) {
      scoreRow.appendChild(scoreChip(key, scores[key]));
    });
    frag.appendChild(scoreRow);

    var keywords = Array.isArray(card.keywords) ? card.keywords : [];
    if (keywords.length) {
      var kwRow = el('div', 'rv-keywords');
      keywords.forEach(function (keyword) {
        if (!keyword || !keyword.name) return;
        var chip = el('span', 'rv-kw');
        chip.appendChild(document.createTextNode(keyword.name));
        var weight = Number(keyword.weight || 0);
        if (weight > 1) chip.appendChild(el('small', '', '×' + weight));
        if (keyword.note) chip.title = keyword.note;
        kwRow.appendChild(chip);
      });
      if (kwRow.childNodes.length) frag.appendChild(kwRow);
    }

    var items = collectCardItems(card);
    if (items.length) {
      var events = el('div', 'rv-events');
      items.forEach(function (item) { events.appendChild(renderCardEvent(item)); });
      frag.appendChild(events);
    }

    var quotes = Array.isArray(card.quotes) ? card.quotes : [];
    if (quotes.length) {
      var quoteBox = el('div', 'rv-quotes');
      quotes.forEach(function (item) {
        if (!item || !item.text) return;
        quoteBox.appendChild(renderQuote(item));
      });
      if (quoteBox.childNodes.length) frag.appendChild(quoteBox);
    }

    var nextFocus = String(card.nextFocus || '').trim();
    if (nextFocus) {
      var next = el('div', 'rv-next');
      next.appendChild(el('b', '', '下月重点'));
      next.appendChild(document.createTextNode(nextFocus));
      frag.appendChild(next);
    }
    return frag;
  }

  function monthByKey(month) {
    for (var i = 0; i < state.cards.length; i++) {
      if (state.cards[i] && state.cards[i].month === month) return state.cards[i];
    }
    return null;
  }

  function monthFoot(meta) {
    var foot = el('div', 'rv-month-foot');
    var footBits = [];
    if (meta.generatedAt) footBits.push('更新于 ' + String(meta.generatedAt).slice(0, 16));
    if (meta.model) footBits.push(meta.model);
    if (meta.truncated) footBits.push('部分记录未纳入');
    if (meta.stale) footBits.push('笔记有改动，可重新生成');
    if (footBits.length) foot.appendChild(el('span', 'rv-foot-meta', footBits.join(' · ')));
    return foot.childNodes.length ? foot : null;
  }

  function fillMonthActions(box, item) {
    var stats = item.stats || {};
    var busy = !!state.busy[item.month];
    var card = item.card;
    clear(box);
    if (card) {
      var edit = miniButton('编辑');
      edit.disabled = busy;
      edit.addEventListener('click', function () { openEditor(item); });
      box.appendChild(edit);
      if (item.status !== 'confirmed') {
        var confirmBtn = miniButton('确认', 'primary');
        confirmBtn.disabled = busy;
        confirmBtn.title = '确认这张卡片（之后仍可编辑或重新生成）';
        confirmBtn.addEventListener('click', function () { saveStatus(item, 'confirmed'); });
        box.appendChild(confirmBtn);
      }
      var regen = miniButton(busy ? '生成中…' : '重新生成');
      regen.disabled = busy;
      regen.addEventListener('click', function () {
        generateMonth(item, true);
      });
      box.appendChild(regen);
      var del = miniButton('删除');
      del.disabled = busy;
      del.addEventListener('click', function () { deleteMonth(item); });
      box.appendChild(del);
    } else {
      var hasText = Number(stats.textCount || 0) > 0;
      var gen = miniButton(busy ? '生成中…' : (hasText ? '生成复盘' : '没有文字记录'), 'primary');
      gen.disabled = busy || !hasText || item.aiReady === false;
      if (item.aiReady === false && item.missingHint) gen.title = item.missingHint;
      gen.addEventListener('click', function () { generateMonth(item, false); });
      box.appendChild(gen);
    }
  }

  function renderMonth(item) {
    var stats = item.stats || {};
    var meta = item.meta || {};
    var card = item.card;
    var busy = !!state.busy[item.month];
    var wrap = el('button', 'rv-month' + (card ? ' has-card' : '') +
      (meta.stale ? ' stale' : ''));
    wrap.type = 'button';
    wrap.setAttribute('data-month', item.month);
    wrap.title = '打开 ' + (item.monthShort || monthShort(item.month)) + ' 复盘卡片';
    wrap.addEventListener('click', function () { openMonthDialog(item.month); });

    var head = el('div', 'rv-month-head');
    head.appendChild(el('span', 'rv-month-title', item.monthShort || monthShort(item.month)));
    head.appendChild(el('span', 'rv-month-sub',
      (stats.noteCount || 0) + ' 条 · ' + (stats.activeDays || 0) + ' 天有记录'));
    if (card) {
      head.appendChild(item.status === 'confirmed'
        ? badge('confirmed', '已确认')
        : badge('draft', '草稿'));
      if (meta.stale) head.appendChild(badge('stale', '记录有更新'));
    } else if (item.status === 'empty') {
      head.appendChild(badge('', '未生成'));
    }
    wrap.appendChild(head);

    if (card) {
      var summary = String(card.summary || '').trim();
      wrap.appendChild(el('p', 'rv-month-peek', summary || '已生成卡片，点开查看完整内容。'));
      wrap.appendChild(el('span', 'rv-month-open', busy ? '正在生成…' : '点击查看完整卡片'));
    } else {
      var hasText = Number(stats.textCount || 0) > 0;
      var peekText = busy
        ? '正在生成月度复盘……'
        : (hasText ? '点击打开，生成这个月的复盘卡片。' : '这个月还没有文字记录。');
      wrap.appendChild(el('p', 'rv-month-peek empty', peekText));
      wrap.appendChild(el('span', 'rv-month-open', busy ? '生成中…' : '点击打开'));
    }
    return wrap;
  }

  function openMonthDialog(month) {
    if (!monthByKey(month)) return;
    state.openMonth = month;
    var dialog = $('reviewMonthDialog');
    if (!dialog) return;
    renderMonthDialog();
    if (!dialog.open) {
      if (dialog.showModal) dialog.showModal();
      else dialog.setAttribute('open', 'true');
    }
  }

  function closeMonthDialog() {
    var dialog = $('reviewMonthDialog');
    state.openMonth = '';
    if (!dialog) return;
    if (dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  function renderMonthDialog() {
    var month = state.openMonth;
    var dialog = $('reviewMonthDialog');
    if (!month || !dialog) return;
    var item = monthByKey(month);
    if (!item) {
      closeMonthDialog();
      return;
    }
    var stats = item.stats || {};
    var meta = item.meta || {};
    var card = item.card;
    $('rvMonthTitle').textContent = (item.monthShort || monthShort(item.month)) + ' · 月度复盘';
    $('rvMonthSub').textContent = (stats.noteCount || 0) + ' 条记录 · ' +
      (stats.activeDays || 0) + ' 天有记录 · ' + String(stats.totalChars || 0) + ' 字';

    var badgesBox = $('rvMonthBadges');
    clear(badgesBox);
    if (card) {
      badgesBox.appendChild(item.status === 'confirmed'
        ? badge('confirmed', '已确认')
        : badge('draft', '草稿'));
      if (meta.stale) badgesBox.appendChild(badge('stale', '记录有更新'));
    } else {
      badgesBox.appendChild(badge('', '未生成'));
    }

    var body = $('rvMonthBody');
    clear(body);
    if (card) {
      body.appendChild(renderCardBody(card));
      var foot = monthFoot(meta);
      if (foot) body.appendChild(foot);
    } else {
      var emptyText = Number(stats.textCount || 0) > 0
        ? '生成后会整理总结、关键词、关键事件、原文摘录和心情 / 精力 / 推进感评分。'
        : '这个月还没有文字记录，先写一点再来整理。';
      body.appendChild(el('p', 'rv-empty-line', emptyText));
      if (item.aiReady === false && item.missingHint) {
        body.appendChild(el('p', 'rv-month-msg bad', item.missingHint));
      }
    }

    var msg = $('rvMonthMsg');
    var message = state.messages[month];
    if (message && message.text) {
      msg.hidden = false;
      msg.textContent = message.text;
      msg.className = 'rv-month-msg' + (message.bad ? ' bad' : '');
    } else {
      msg.hidden = true;
      msg.textContent = '';
      msg.className = 'rv-month-msg';
    }

    fillMonthActions($('rvMonthActions'), item);
  }

  function renderMonths() {
    var box = $('reviewMonths');
    if (!box) return;
    clear(box);
    if (!state.cards.length) {
      box.appendChild(el('div', 'rv-dash-empty', '这一年还没有月度数据。'));
      return;
    }
    state.cards.forEach(function (item) {
      box.appendChild(renderMonth(item));
    });
  }

  function replaceCard(data) {
    if (!data || !data.month) return;
    var replaced = false;
    state.cards = state.cards.map(function (item) {
      if (item.month !== data.month) return item;
      replaced = true;
      var next = data;
      next.monthShort = item.monthShort || data.monthShort || monthShort(data.month);
      return next;
    });
    if (!replaced) state.cards.push(data);
    state.cards.sort(function (a, b) {
      return String(a.month) < String(b.month) ? -1 : String(a.month) > String(b.month) ? 1 : 0;
    });
  }

  function generateMonth(item, force) {
    if (state.busy[item.month]) return;
    if (force && item.card && !window.confirm('重新生成会覆盖当前卡片（包括你改过的内容），继续吗？')) {
      return;
    }
    state.busy[item.month] = true;
    setMessage(item.month, '正在整理 ' + (item.monthShort || monthShort(item.month)) + ' 的记录……', false);
    renderMonths();
    renderMonthDialog();
    request('POST', '/notes/api/review/cards/' + encodeURIComponent(item.month) +
      '/generate', { force: !!force })
      .then(function (data) {
        delete state.busy[item.month];
        setMessage(item.month, (data.meta && data.meta.message) || '复盘卡片已生成。', false);
        replaceCard(data);
        renderMonthDialog();
        toast('复盘卡片已生成。');
        return load();
      })
      .catch(function (err) {
        delete state.busy[item.month];
        setMessage(item.month, err.message || '生成失败，请稍后再试。', true);
        renderMonths();
        renderMonthDialog();
      });
  }

  function saveStatus(item, status) {
    if (!item.card || state.busy[item.month]) return;
    state.busy[item.month] = true;
    setMessage(item.month, '', false);
    renderMonths();
    renderMonthDialog();
    request('PUT', '/notes/api/review/cards/' + encodeURIComponent(item.month), {
      card: item.card,
      status: status
    }).then(function (data) {
      delete state.busy[item.month];
      setMessage(item.month, (data.meta && data.meta.message) || '已保存。', false);
      replaceCard(data);
      renderMonthDialog();
      toast(status === 'confirmed' ? '卡片已确认。' : '已保存。');
      return load();
    }).catch(function (err) {
      delete state.busy[item.month];
      setMessage(item.month, err.message || '保存失败。', true);
      renderMonths();
      renderMonthDialog();
    });
  }

  function deleteMonth(item) {
    if (state.busy[item.month]) return;
    if (!window.confirm('删除 ' + (item.monthShort || monthShort(item.month)) + ' 的复盘卡片？')) {
      return;
    }
    state.busy[item.month] = true;
    renderMonths();
    renderMonthDialog();
    request('DELETE', '/notes/api/review/cards/' + encodeURIComponent(item.month))
      .then(function () {
        delete state.busy[item.month];
        delete state.messages[item.month];
        if (state.openMonth === item.month) closeMonthDialog();
        toast('卡片已删除。');
        return load();
      })
      .catch(function (err) {
        delete state.busy[item.month];
        setMessage(item.month, err.message || '删除失败。', true);
        renderMonths();
        renderMonthDialog();
      });
  }

  // ---------------- 编辑弹窗 ----------------
  function formatEventLine(item) {
    var head = String(item.title || '').trim();
    var detail = String(item.detail || '').trim();
    var text = head + (detail ? '｜' + detail : '');
    return (item.day ? item.day + ' ' : '') + text;
  }

  function formatItemLine(item) {
    return (item.day ? item.day + ' ' : '') + String(item.text || '').trim();
  }

  function fillEditor(item) {
    var card = item.card || {};
    $('rvEditTitle').textContent = (item.monthShort || monthShort(item.month)) + ' · 编辑复盘卡片';
    $('rvEditSummary').value = card.summary || '';
    $('rvEditNext').value = card.nextFocus || '';
    $('rvEditKeywords').value = (card.keywords || []).map(function (kw) {
      return kw && kw.name ? kw.name : '';
    }).filter(Boolean).join('，');
    var scores = card.scores && typeof card.scores === 'object' ? card.scores : {};
    SCORE_KEYS.forEach(function (key) {
      var select = $('rvEdit' + key.charAt(0).toUpperCase() + key.slice(1));
      if (!select) return;
      var value = Number(scores[key] || 0);
      select.value = String(value >= 1 && value <= 5 ? value : 0);
    });
    $('rvEditEvents').value = (card.events || []).map(formatEventLine).join('\n');
    $('rvEditDecisions').value = (card.decisions || []).map(formatItemLine).join('\n');
    $('rvEditBlockers').value = (card.blockers || []).map(formatItemLine).join('\n');
    $('rvEditQuotes').value = (card.quotes || []).map(function (q) {
      return q && q.text ? q.text : '';
    }).filter(Boolean).join('\n');
    var err = $('rvEditErr');
    err.hidden = true;
    err.textContent = '';
  }

  function openEditor(item) {
    if (!item.card) return;
    state.editing = item;
    fillEditor(item);
    var dialog = $('reviewEditor');
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', 'true');
    $('rvEditSummary').focus();
  }

  function splitDayPrefix(line) {
    var text = String(line || '').trim();
    var match = /^(\d{4}-\d{2}-\d{2})(?:\s+(.*))?$/.exec(text);
    if (match) return { day: match[1], rest: (match[2] || '').trim() };
    return { day: '', rest: text };
  }

  function parseEventLine(line, originals) {
    var parsed = splitDayPrefix(line);
    if (!parsed.rest) return null;
    var parts = parsed.rest.split(/[｜|]/);
    var title = (parts.shift() || '').trim();
    var detail = parts.join('｜').trim();
    if (!title && !detail) return null;
    var original = null;
    (originals || []).some(function (item) {
      if (!item) return false;
      if (parsed.day && item.day && item.day !== parsed.day) return false;
      if (String(item.title || '').trim() === (title || detail.slice(0, 40))) {
        if (!detail || String(item.detail || '').trim() === detail) {
          original = item;
          return true;
        }
      }
      return false;
    });
    return {
      day: parsed.day,
      kind: original && original.kind ? original.kind : 'other',
      title: title || detail.slice(0, 40),
      detail: detail,
      noteId: original && original.noteId ? original.noteId : 0
    };
  }

  function parseItemLine(line, originals) {
    var parsed = splitDayPrefix(line);
    if (!parsed.rest) return null;
    var original = null;
    (originals || []).some(function (item) {
      if (!item) return false;
      if (String(item.text || '').trim() !== parsed.rest) return false;
      if (parsed.day && item.day && item.day !== parsed.day) return false;
      original = item;
      return true;
    });
    return {
      day: parsed.day || (original && original.day ? original.day : ''),
      text: parsed.rest,
      noteId: original && original.noteId ? original.noteId : 0
    };
  }

  function parseLines(text) {
    return String(text || '').split(/\r?\n/).map(function (line) {
      return line.trim();
    }).filter(Boolean);
  }

  function collectEditorCard(item) {
    var card = item.card || {};
    var originalKeywords = Array.isArray(card.keywords) ? card.keywords : [];
    var names = String($('rvEditKeywords').value || '').split(/[，,、;；\s]+/);
    var keywords = [];
    var seen = {};
    names.forEach(function (name) {
      name = name.trim();
      if (!name) return;
      var key = name.toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      var original = null;
      originalKeywords.some(function (kw) {
        if (kw && String(kw.name || '').toLowerCase() === key) {
          original = kw;
          return true;
        }
        return false;
      });
      keywords.push({
        name: name,
        weight: original && original.weight ? original.weight : 3,
        note: original && original.note ? original.note : ''
      });
    });
    var scores = {};
    SCORE_KEYS.forEach(function (key) {
      var select = $('rvEdit' + key.charAt(0).toUpperCase() + key.slice(1));
      var value = select ? Number(select.value || 0) : 0;
      scores[key] = value >= 1 && value <= 5 ? value : 0;
    });
    return {
      summary: String($('rvEditSummary').value || '').trim(),
      keywords: keywords,
      events: parseLines($('rvEditEvents').value).map(function (line) {
        return parseEventLine(line, card.events || []);
      }).filter(Boolean),
      decisions: parseLines($('rvEditDecisions').value).map(function (line) {
        return parseItemLine(line, card.decisions || []);
      }).filter(Boolean),
      blockers: parseLines($('rvEditBlockers').value).map(function (line) {
        return parseItemLine(line, card.blockers || []);
      }).filter(Boolean),
      scores: scores,
      quotes: parseLines($('rvEditQuotes').value).map(function (text) {
        return { text: text, day: '', noteId: 0 };
      }),
      nextFocus: String($('rvEditNext').value || '').trim()
    };
  }

  function submitEditor(event) {
    event.preventDefault();
    var item = state.editing;
    if (!item || !item.card || state.busy[item.month]) return;
    var err = $('rvEditErr');
    err.hidden = true;
    err.textContent = '';
    var card = collectEditorCard(item);
    var saveBtn = $('rvEditSave');
    saveBtn.disabled = true;
    state.busy[item.month] = true;
    request('PUT', '/notes/api/review/cards/' + encodeURIComponent(item.month), {
      card: card,
      status: item.status || 'draft'
    }).then(function (data) {
      saveBtn.disabled = false;
      delete state.busy[item.month];
      setMessage(item.month, (data.meta && data.meta.message) || '已保存卡片修改。', false);
      replaceCard(data);
      closeEditor();
      toast('已保存卡片修改。');
      return load();
    }).catch(function (failure) {
      saveBtn.disabled = false;
      delete state.busy[item.month];
      err.textContent = failure.message || '保存失败，请稍后再试。';
      err.hidden = false;
    });
  }

  function closeEditor() {
    var dialog = $('reviewEditor');
    state.editing = null;
    if (dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  // ---------------- 年度看板 ----------------
  function emptyChart(title, message) {
    var box = el('div', 'rv-chart');
    box.appendChild(el('h4', '', title));
    box.appendChild(el('p', 'rv-empty-line', message));
    return box;
  }

  function renderBars(monthlyCounts, total) {
    var box = el('div', 'rv-chart');
    box.appendChild(el('h4', '', '每月记录条数'));
    var counts = (monthlyCounts || []).slice(0, 12);
    while (counts.length < 12) counts.push(0);
    if (!total) {
      box.appendChild(el('p', 'rv-empty-line', '这一年还没有记录。'));
      return box;
    }
    var max = 1;
    counts.forEach(function (count) {
      if (count > max) max = count;
    });
    var bars = el('div', 'rv-bars');
    counts.forEach(function (count, index) {
      var col = el('div', 'rv-bar-col');
      col.title = (index + 1) + '月 · ' + count + ' 条记录';
      col.appendChild(el('span', 'rv-bar-val', count ? String(count) : ''));
      var bar = el('div', 'rv-bar' + (count ? '' : ' zero'));
      bar.style.height = count ? Math.max(3, Math.round(count / max * 100)) + '%' : '2px';
      col.appendChild(bar);
      bars.appendChild(col);
    });
    box.appendChild(bars);
    var labels = el('div', 'rv-bars-labels');
    for (var i = 1; i <= 12; i++) labels.appendChild(el('span', '', String(i)));
    box.appendChild(labels);
    return box;
  }

  function addSeries(svg, key, values, xOf, yOf, plot) {
    var segments = [];
    var current = [];
    for (var i = 0; i < 12; i++) {
      var value = Number(values[i] || 0);
      if (value >= 1 && value <= 5) {
        var point = { x: xOf(i), y: yOf(value), value: value, month: i + 1 };
        current.push(point);
      } else if (current.length) {
        segments.push(current);
        current = [];
      }
    }
    if (current.length) segments.push(current);
    segments.forEach(function (points) {
      if (points.length > 1) {
        var attr = points.map(function (pt) {
          return pt.x.toFixed(1) + ',' + pt.y.toFixed(1);
        }).join(' ');
        svg.appendChild(svgEl('polyline', {
          'class': 'rv-svg-line ' + key,
          'points': attr,
          'fill': 'none',
          'stroke-width': '2',
          'stroke-linejoin': 'round',
          'stroke-linecap': 'round'
        }));
      }
      points.forEach(function (pt) {
        var dot = svgEl('circle', {
          'class': 'rv-svg-dot ' + key,
          'cx': pt.x.toFixed(1),
          'cy': pt.y.toFixed(1),
          'r': '2.8'
        });
        var title = svgEl('title');
        title.textContent = pt.month + '月 ' + SCORE_LABELS[key] + '：' + pt.value;
        dot.appendChild(title);
        svg.appendChild(dot);
      });
    });
  }

  function renderScores(scores) {
    var box = el('div', 'rv-chart');
    box.appendChild(el('h4', '', '心情 / 精力 / 推进感趋势'));
    var data = scores || {};
    var hasValue = false;
    SCORE_KEYS.forEach(function (key) {
      (data[key] || []).forEach(function (value) {
        if (Number(value) >= 1 && Number(value) <= 5) hasValue = true;
      });
    });
    if (!hasValue) {
      box.appendChild(el('p', 'rv-empty-line', '生成月度卡片后会在这里显示三项评分趋势。'));
      return box;
    }
    var svg = svgEl('svg', { 'class': 'rv-svg', 'viewBox': '0 0 360 116',
      'role': 'img', 'aria-label': '心情、精力、推进感月度趋势' });
    var left = 20;
    var right = 350;
    var top = 10;
    var bottom = 96;
    var span = right - left;
    var xOf = function (index) { return left + (span * index / 11); };
    var yOf = function (score) { return top + (5 - score) * (bottom - top) / 4; };
    for (var score = 1; score <= 5; score++) {
      svg.appendChild(svgEl('line', {
        'class': 'rv-svg-grid',
        'x1': left, 'x2': right,
        'y1': yOf(score), 'y2': yOf(score)
      }));
      var tick = svgEl('text', { 'class': 'rv-svg-label', 'x': '4', 'y': yOf(score) + 2.5 });
      tick.textContent = String(score);
      svg.appendChild(tick);
    }
    for (var i = 0; i < 12; i++) {
      var label = svgEl('text', {
        'class': 'rv-svg-label',
        'x': xOf(i),
        'y': '111',
        'text-anchor': 'middle'
      });
      label.textContent = String(i + 1);
      svg.appendChild(label);
    }
    SCORE_KEYS.forEach(function (key) {
      addSeries(svg, key, data[key] || [], xOf, yOf, {});
    });
    box.appendChild(svg);
    var legend = el('div', 'rv-legend');
    SCORE_KEYS.forEach(function (key) {
      var item = el('span');
      item.appendChild(el('i', key));
      item.appendChild(document.createTextNode(SCORE_LABELS[key]));
      legend.appendChild(item);
    });
    box.appendChild(legend);
    return box;
  }

  function renderKeywords(keywords) {
    var box = el('div', 'rv-chart wide');
    box.appendChild(el('h4', '', '关键词变化（按月份）'));
    if (!keywords || !keywords.length) {
      box.appendChild(el('p', 'rv-empty-line',
        '生成月度卡片后会在这里显示主题词在各个月份的变化。'));
      return box;
    }
    var grid = el('div', 'rv-heat');
    grid.appendChild(el('div', ''));
    for (var m = 1; m <= 12; m++) {
      grid.appendChild(el('div', 'rv-heat-month', String(m)));
    }
    keywords.forEach(function (keyword) {
      var name = String(keyword.name || '');
      if (!name) return;
      var values = Array.isArray(keyword.values) ? keyword.values : [];
      var nameCell = el('div', 'rv-heat-name', name);
      nameCell.title = name + '（累计权重 ' + (keyword.total || 0) + '）';
      grid.appendChild(nameCell);
      for (var index = 0; index < 12; index++) {
        var value = Math.max(0, Math.min(5, Number(values[index] || 0)));
        var cell = el('div', 'rv-heat-cell' + (value ? ' lv' + value : ''));
        cell.title = (index + 1) + '月 · ' + (value ? '权重 ' + value : '未出现');
        grid.appendChild(cell);
      }
    });
    box.appendChild(grid);
    return box;
  }

  function renderTimeline(timeline, generatedMonths) {
    if (!timeline || !timeline.length) {
      if (!generatedMonths) return null;
      var empty = el('div', 'rv-chart wide');
      empty.appendChild(el('h4', '', '年度时间线'));
      empty.appendChild(el('p', 'rv-empty-line', '卡片里还没有关键事件。'));
      return empty;
    }
    var box = el('div', 'rv-chart wide');
    box.appendChild(el('h4', '', '年度时间线'));
    var list = el('div', 'rv-timeline');
    timeline.forEach(function (event) {
      var row = el('div', 'rv-tl');
      row.appendChild(el('div', 'rv-tl-day', event.day || (event.monthShort || '')));
      var body = el('div', 'rv-tl-body');
      body.appendChild(el('span', 'rv-kind ' + (event.kind || 'other'), kindLabel(event.kind)));
      body.appendChild(el('span', 'rv-event-title', event.title || ''));
      if (event.detail) {
        body.appendChild(document.createTextNode(' '));
        body.appendChild(el('span', 'rv-event-detail', event.detail));
      }
      evidenceButton(body, event.day, event.noteId);
      row.appendChild(body);
      list.appendChild(row);
    });
    box.appendChild(list);
    return box;
  }

  function renderQuoteCards(quotes) {
    if (!quotes || !quotes.length) return null;
    var box = el('div', 'rv-chart wide');
    box.appendChild(el('h4', '', '代表引文'));
    var grid = el('div', 'rv-quote-grid');
    quotes.slice(0, 12).forEach(function (quote) {
      if (!quote || !quote.text) return;
      var card = el('div', 'rv-quote-card');
      card.appendChild(document.createTextNode(quote.text));
      var meta = el('small');
      meta.appendChild(document.createTextNode(
        (quote.monthShort || monthShort(quote.month)) +
        (quote.day ? ' · ' + quote.day : '')));
      if (quote.day) {
        var btn = el('button', 'rv-evidence', '查看当天记录');
        btn.type = 'button';
        btn.addEventListener('click', function () { jumpDay(quote.day, quote.noteId); });
        meta.appendChild(document.createTextNode(' · '));
        meta.appendChild(btn);
      }
      card.appendChild(meta);
      grid.appendChild(card);
    });
    box.appendChild(grid);
    return box;
  }

  function renderDashboard() {
    var box = $('reviewDashboard');
    if (!box) return;
    clear(box);
    var dash = state.dash;
    if (!dash) {
      box.appendChild(el('div', 'rv-dash-empty', '正在汇总这一年……'));
      return;
    }
    var o = dash.overview || {};
    var hint = $('reviewDashHint');
    if (hint) {
      hint.textContent = o.generatedMonths
        ? '已生成 ' + o.generatedMonths + ' / 12 张月度卡片'
        : '还没有月度卡片，先生成月度卡片';
    }
    var grid = el('div', 'rv-dash-grid');
    [
      [String(o.noteCount || 0), '条记录'],
      [String(o.activeDays || 0), '天有记录'],
      [formatNumber(o.totalChars || 0), '字'],
      [String(o.generatedMonths || 0) + ' / 12', '月度卡片']
    ].forEach(function (pair) {
      var stat = el('div', 'rv-stat');
      stat.appendChild(el('b', '', pair[0]));
      stat.appendChild(el('span', '', pair[1]));
      grid.appendChild(stat);
    });
    box.appendChild(grid);

    var charts = el('div', 'rv-charts');
    charts.appendChild(renderBars(o.monthlyCounts || [], Number(o.noteCount || 0)));
    charts.appendChild(renderScores(dash.scores || {}));
    charts.appendChild(renderKeywords(dash.keywords || []));
    var timeline = renderTimeline(dash.timeline || [], Number(o.generatedMonths || 0));
    if (timeline) charts.appendChild(timeline);
    var quotes = renderQuoteCards(dash.quotes || []);
    if (quotes) charts.appendChild(quotes);
    if (!o.generatedMonths) {
      var empty = el('div', 'rv-chart wide');
      empty.appendChild(el('p', 'rv-empty-line',
        '先生成上面的月度卡片：生成后这里会出现事件时间线、引文卡片，以及心情 / 精力 / 推进感趋势和关键词变化。'));
      charts.appendChild(empty);
    }
    box.appendChild(charts);
  }

  // ---------------- 事件绑定 ----------------
  function bind() {
    var prev = $('reviewPrevYear');
    var next = $('reviewNextYear');
    var thisYear = $('reviewThisYear');
    if (prev) prev.addEventListener('click', function () { shiftYear(-1); });
    if (next) next.addEventListener('click', function () { shiftYear(1); });
    if (thisYear) {
      thisYear.addEventListener('click', function () {
        if (state.loading) return;
        var nowYear = currentYear();
        if (nowYear === state.year) return;
        closeMonthDialog();
        state.year = nowYear;
        state.loadedYear = 0;
        state.cards = [];
        state.dash = null;
        state.messages = {};
        load();
      });
    }
    var form = $('rvEditForm');
    if (form) form.addEventListener('submit', submitEditor);
    var cancel = $('rvEditCancel');
    if (cancel) cancel.addEventListener('click', closeEditor);
    var dialog = $('reviewEditor');
    if (dialog) {
      dialog.addEventListener('close', function () {
        if (!state.editing) return;
        state.editing = null;
      });
    }
    var monthDialog = $('reviewMonthDialog');
    if (monthDialog) {
      var monthClose = $('rvMonthClose');
      if (monthClose) monthClose.addEventListener('click', closeMonthDialog);
      monthDialog.addEventListener('close', function () {
        state.openMonth = '';
      });
    }
  }

  window.TBNotesReview = { open: open };
})();
