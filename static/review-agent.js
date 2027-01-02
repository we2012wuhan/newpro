/* 每日回顾助手 /review-agent 前端
   - POST /review-agent/api/chat，读取 SSE（phase / tool / tool_done / t / err / done）
   - 全部动态内容用 DOM API 插入，不拼 innerHTML
   - 每条助手消息带可折叠的执行过程；支持停止、新对话、复制和重试 */
(function () {
  'use strict';

  var HISTORY_LIMIT = 6;
  var INPUT_MAX = 2000;

  var messagesEl = null;
  var emptyEl = null;
  var inputEl = null;
  var sendBtn = null;
  var newChatBtn = null;
  var statusEl = null;
  var quickPrompts = null;

  var history = [];
  var running = false;
  var controller = null;
  var sessionId = 0;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function toolLabel(name) {
    if (name === 'search_notes') return '搜索每日笔记';
    if (name === 'search_tasks') return '搜索任务看板';
    if (name === 'get_activity_summary') return '查看活动摘要';
    return '调用工具';
  }

  function renderMarkdown(container, text) {
    var md = window.TBMarkdown;
    if (md && typeof md.render === 'function') {
      md.render(container, text || '');
      return;
    }
    container.textContent = text || '';
  }

  function scrollBottom() {
    if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function autoGrow() {
    if (!inputEl) return;
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 160) + 'px';
  }

  function setRunning(value) {
    running = !!value;
    if (!sendBtn) return;
    sendBtn.textContent = running ? '停止' : '发送';
    if (running) sendBtn.classList.add('is-stop');
    else sendBtn.classList.remove('is-stop');
    sendBtn.disabled = false;
  }

  function disableRetries() {
    if (!messagesEl) return;
    var btns = messagesEl.querySelectorAll('.ra-retry-btn');
    for (var i = 0; i < btns.length; i++) btns[i].disabled = true;
  }

  function setPhase(msg, text) {
    if (!text) {
      msg.phase.hidden = true;
      msg.phase.textContent = '';
      return;
    }
    msg.phase.hidden = false;
    msg.phase.textContent = String(text);
  }

  function addUserMessage(text) {
    emptyEl.hidden = true;
    var row = el('div', 'ra-msg ra-msg-user');
    row.appendChild(el('div', 'ra-bubble', text));
    messagesEl.appendChild(row);
    scrollBottom();
  }

  function addAssistantMessage(question, priorHistory) {
    emptyEl.hidden = true;
    var row = el('div', 'ra-msg ra-msg-ai');
    row.appendChild(el('div', 'ra-avatar', '✦'));
    var body = el('div', 'ra-ai-body');

    var trace = el('details', 'ra-trace');
    trace.hidden = true;
    var traceSummary = el('summary', 'ra-trace-summary');
    traceSummary.appendChild(el('span', '', '执行过程'));
    var traceCount = el('span', 'ra-trace-count', '');
    traceSummary.appendChild(traceCount);
    var traceList = el('ol', 'ra-trace-list');
    trace.appendChild(traceSummary);
    trace.appendChild(traceList);

    var phase = el('div', 'ra-phase', '');
    phase.hidden = true;
    var content = el('div', 'ra-answer', '');
    var pending = el('div', 'ra-pending', '正在思考');
    var actions = el('div', 'ra-actions', '');

    body.appendChild(trace);
    body.appendChild(phase);
    body.appendChild(content);
    body.appendChild(pending);
    body.appendChild(actions);
    row.appendChild(body);
    messagesEl.appendChild(row);

    var msg = {
      row: row,
      body: body,
      phase: phase,
      trace: trace,
      traceSummary: traceSummary,
      traceCount: traceCount,
      traceList: traceList,
      traceRows: {},
      traceTotal: 0,
      content: content,
      pending: pending,
      actions: actions,
      text: '',
      error: '',
      errorEl: null,
      noteEl: null,
      doneHandled: false,
      copyAdded: false,
      historyPushed: false,
      question: question,
      priorHistory: priorHistory || [],
      controller: null
    };
    scrollBottom();
    return msg;
  }

  function createTraceRow(msg, data) {
    var index = Number(data.index) || (msg.traceTotal + 1);
    if (msg.traceRows[index]) return msg.traceRows[index];
    var li = el('li', 'ra-step is-running');
    var head = el('div', 'ra-step-head');
    head.appendChild(el('span', 'ra-step-no', '#' + index));
    var name = String(data.name || 'unknown');
    head.appendChild(el('span', 'ra-step-name', toolLabel(name) + ' · ' + name));
    var state = el('span', 'ra-step-state', '查询中…');
    head.appendChild(state);
    var args = el('code', 'ra-step-args', String(data.args || '{}'));
    var summary = el('div', 'ra-step-summary', '');
    li.appendChild(head);
    li.appendChild(args);
    li.appendChild(summary);
    msg.traceList.appendChild(li);
    var row = { li: li, state: state, summary: summary, args: args };
    msg.traceRows[index] = row;
    msg.traceTotal += 1;
    msg.traceCount.textContent = '(' + msg.traceTotal + ')';
    msg.trace.hidden = false;
    msg.trace.open = true;
    scrollBottom();
    return row;
  }

  function traceTool(msg, data) {
    if (!data || typeof data !== 'object') return;
    createTraceRow(msg, data);
    if (data.msg) setPhase(msg, String(data.msg));
  }

  function traceDone(msg, data) {
    if (!data || typeof data !== 'object') return;
    var row = msg.traceRows[Number(data.index)] || createTraceRow(msg, data);
    row.li.classList.remove('is-running');
    var ok = !!data.ok;
    row.li.classList.add(ok ? 'is-ok' : 'is-error');
    row.state.textContent = ok ? '完成' : '失败';
    row.summary.textContent = String(data.summary || data.error || '');
    if (data.args != null) row.args.textContent = String(data.args);
    scrollBottom();
  }

  function resetAssistantMessage(msg) {
    msg.text = '';
    msg.error = '';
    msg.doneHandled = false;
    msg.copyAdded = false;
    if (msg.errorEl && msg.errorEl.parentNode) msg.errorEl.parentNode.removeChild(msg.errorEl);
    msg.errorEl = null;
    if (msg.noteEl && msg.noteEl.parentNode) msg.noteEl.parentNode.removeChild(msg.noteEl);
    msg.noteEl = null;
    msg.content.textContent = '';
    msg.actions.textContent = '';
    msg.traceList.textContent = '';
    msg.traceRows = {};
    msg.traceTotal = 0;
    msg.traceCount.textContent = '';
    msg.trace.hidden = true;
    msg.trace.open = false;
    msg.pending.textContent = '正在思考';
    msg.pending.hidden = false;
    setPhase(msg, '正在理解问题…');
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  function copyText(text, btn) {
    function done(ok) {
      var old = btn.textContent;
      btn.textContent = ok ? '已复制' : '复制失败';
      window.setTimeout(function () { btn.textContent = old; }, 1500);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () {
        done(fallbackCopy(text));
      });
    } else {
      done(fallbackCopy(text));
    }
  }

  function addCopyAction(msg) {
    if (msg.copyAdded) return;
    msg.copyAdded = true;
    var btn = el('button', 'ra-link-btn', '复制回答');
    btn.type = 'button';
    btn.addEventListener('click', function () { copyText(msg.text, btn); });
    msg.actions.appendChild(btn);
  }

  function retryMessage(msg) {
    if (running || !msg || !msg.row.isConnected || !msg.question) return;
    resetAssistantMessage(msg);
    runRequest(msg, msg.question, msg.priorHistory || [], sessionId);
  }

  function finishDone(msg) {
    if (msg.doneHandled) return;
    if (!msg.text.trim()) {
      finishError(msg, '模型没有返回回答，请稍后再试。');
      return;
    }
    msg.doneHandled = true;
    msg.pending.hidden = true;
    setPhase(msg, '');
    if (!msg.historyPushed) {
      msg.historyPushed = true;
      history.push({ role: 'user', content: msg.question });
      history.push({ role: 'assistant', content: msg.text });
      if (history.length > HISTORY_LIMIT * 2) {
        history = history.slice(-HISTORY_LIMIT * 2);
      }
    }
    addCopyAction(msg);
    scrollBottom();
  }

  function finishError(msg, errorOverride) {
    if (msg.doneHandled) return;
    msg.doneHandled = true;
    msg.pending.hidden = true;
    setPhase(msg, '');
    var errText = String(errorOverride || msg.error || '这次没有完成，请稍后再试。');
    msg.error = errText;
    if (msg.text.trim()) addCopyAction(msg);
    var box = el('div', 'ra-error');
    box.appendChild(el('span', '', errText));
    var retry = el('button', 'ra-link-btn ra-retry-btn', '重试');
    retry.type = 'button';
    retry.addEventListener('click', function () { retryMessage(msg); });
    box.appendChild(retry);
    msg.body.insertBefore(box, msg.actions);
    msg.errorEl = box;
    scrollBottom();
  }

  function finishStopped(msg) {
    if (msg.doneHandled) return;
    msg.doneHandled = true;
    msg.pending.hidden = true;
    setPhase(msg, '');
    if (msg.text.trim()) addCopyAction(msg);
    var note = el('div', 'ra-stopped');
    note.appendChild(el('span', '', '已停止生成'));
    var retry = el('button', 'ra-link-btn ra-retry-btn', '重新生成');
    retry.type = 'button';
    retry.addEventListener('click', function () { retryMessage(msg); });
    note.appendChild(retry);
    msg.body.insertBefore(note, msg.actions);
    msg.noteEl = note;
    scrollBottom();
  }

  function parseEventBlock(block, onEvent) {
    var lines = String(block || '').split(/\r?\n/);
    var dataLines = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.indexOf('data:') === 0) {
        var value = line.slice(5);
        if (value.charAt(0) === ' ') value = value.slice(1);
        dataLines.push(value);
      }
    }
    if (!dataLines.length) return;
    var obj;
    try {
      obj = JSON.parse(dataLines.join('\n'));
    } catch (e) {
      return;
    }
    onEvent(obj);
  }

  function parseSSEText(text, onEvent) {
    var blocks = String(text || '').split(/\r?\n\r?\n/);
    for (var i = 0; i < blocks.length; i++) parseEventBlock(blocks[i], onEvent);
  }

  function readSSE(body, onEvent) {
    var reader = body.getReader();
    var decoder = new TextDecoder('utf-8');
    var buf = '';
    function pump() {
      return reader.read().then(function (res) {
        if (res.done) {
          buf += decoder.decode();
          if (buf.trim()) parseEventBlock(buf, onEvent);
          return;
        }
        buf += decoder.decode(res.value, { stream: true });
        var idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          var block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          parseEventBlock(block, onEvent);
        }
        return pump();
      });
    }
    return pump();
  }

  function handleEvent(msg, evt) {
    if (!evt || typeof evt !== 'object') return;
    if (typeof evt.phase === 'string' && evt.phase) {
      setPhase(msg, evt.msg ? (evt.phase + ' · ' + evt.msg) : evt.phase);
    } else if (evt.msg) {
      setPhase(msg, String(evt.msg));
    }
    if (evt.tool) traceTool(msg, evt.tool);
    if (evt.tool_done) traceDone(msg, evt.tool_done);
    if (typeof evt.t === 'string' && evt.t) {
      msg.pending.hidden = true;
      msg.text += evt.t;
      renderMarkdown(msg.content, msg.text);
      scrollBottom();
    }
    if (typeof evt.err === 'string' && evt.err) {
      msg.error = evt.err;
    }
    if (evt.done) finishDone(msg);
  }

  function runRequest(msg, question, priorHistory, session) {
    if (session !== sessionId) return;
    disableRetries();
    setRunning(true);
    msg.priorHistory = priorHistory || [];
    var ctrl = new AbortController();
    controller = ctrl;
    msg.controller = ctrl;

    fetch('/review-agent/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: question, history: priorHistory || [] }),
      signal: ctrl.signal
    }).then(function (resp) {
      if (session !== sessionId) return;
      if (!resp.ok) {
        return resp.json().catch(function () { return {}; }).then(function (data) {
          var detail = (data && data.message) || ('请求失败（' + resp.status + '）');
          throw new Error(detail);
        });
      }
      if (!resp.body || typeof resp.body.getReader !== 'function') {
        return resp.text().then(function (text) {
          if (session !== sessionId) return;
          parseSSEText(text, function (evt) { handleEvent(msg, evt); });
        });
      }
      return readSSE(resp.body, function (evt) {
        if (session === sessionId) handleEvent(msg, evt);
      });
    }).then(function () {
      if (session !== sessionId) return;
      if (!msg.doneHandled) {
        if (msg.error) finishError(msg);
        else finishDone(msg);
      }
    }).catch(function (err) {
      if (session !== sessionId) return;
      if (err && err.name === 'AbortError') {
        finishStopped(msg);
        return;
      }
      finishError(msg, (err && err.message) || '请求失败，请稍后再试。');
    }).then(function () {
      if (session !== sessionId) return;
      if (controller === ctrl) controller = null;
      setRunning(false);
    });
  }

  function submit(text) {
    if (running) return;
    var question = String(text || '').trim();
    if (!question) {
      inputEl.focus();
      return;
    }
    if (question.length > INPUT_MAX) {
      statusEl.className = 'ra-status is-warn';
      statusEl.textContent = '消息太长了，控制在 ' + INPUT_MAX + ' 个字以内。';
      return;
    }
    var priorHistory = history.slice(-HISTORY_LIMIT);
    var session = sessionId;
    inputEl.value = '';
    autoGrow();
    addUserMessage(question);
    var msg = addAssistantMessage(question, priorHistory);
    setPhase(msg, '正在理解问题…');
    runRequest(msg, question, priorHistory, session);
  }

  function stopGeneration() {
    var ctrl = controller;
    if (!ctrl) return;
    sendBtn.disabled = true;
    try { ctrl.abort(); } catch (e) { /* ignore */ }
  }

  function newChat() {
    sessionId += 1;
    var ctrl = controller;
    controller = null;
    running = false;
    if (ctrl) {
      try { ctrl.abort(); } catch (e) { /* ignore */ }
    }
    history = [];
    var nodes = messagesEl.querySelectorAll('.ra-msg');
    for (var i = 0; i < nodes.length; i++) nodes[i].remove();
    emptyEl.hidden = false;
    inputEl.value = '';
    autoGrow();
    setRunning(false);
    inputEl.focus();
  }

  function loadStatus() {
    fetch('/review-agent/api/status').then(function (resp) {
      return resp.json();
    }).then(function (data) {
      if (!data || !data.ok) {
        statusEl.className = 'ra-status is-warn';
        statusEl.textContent = '暂时获取不到助手状态，仍然可以尝试发送消息。';
        return;
      }
      if (data.ai) {
        statusEl.className = 'ra-status is-ok';
        var count = data.tools && data.tools.length ? data.tools.length : 0;
        statusEl.textContent = '已就绪 · 模型：' + (data.model || '默认') + ' · 只读工具 ' + count + ' 个';
      } else {
        statusEl.className = 'ra-status is-warn';
        statusEl.textContent = data.hint || '还没有配置模型 Key，暂时不能提问。';
      }
    }).catch(function () {
      statusEl.className = 'ra-status is-warn';
      statusEl.textContent = '暂时获取不到助手状态，仍然可以尝试发送消息。';
    });
  }

  function init() {
    messagesEl = document.getElementById('messages');
    emptyEl = document.getElementById('emptyState');
    inputEl = document.getElementById('input');
    sendBtn = document.getElementById('sendBtn');
    newChatBtn = document.getElementById('newChatBtn');
    statusEl = document.getElementById('aiStatus');
    quickPrompts = document.getElementById('quickPrompts');
    if (!messagesEl || !emptyEl || !inputEl || !sendBtn || !statusEl) return;

    sendBtn.addEventListener('click', function () {
      if (running) stopGeneration();
      else submit(inputEl.value);
    });
    if (newChatBtn) newChatBtn.addEventListener('click', newChat);
    inputEl.addEventListener('input', autoGrow);
    inputEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (!running) submit(inputEl.value);
      }
    });
    if (quickPrompts) {
      quickPrompts.addEventListener('click', function (e) {
        var target = e.target && e.target.closest ? e.target.closest('button[data-prompt]') : null;
        if (!target || running) return;
        submit(target.getAttribute('data-prompt'));
      });
    }
    autoGrow();
    loadStatus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
