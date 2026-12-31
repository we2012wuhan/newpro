/* 联网搜索：DeepSeek 式聊天页 —— 「聊天」「搜索」两个开关可单开或同时开，
   会话与消息存 SQLite（ws_sessions / ws_messages），旧的搜索记录从侧栏回看。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (text != null) { node.textContent = text; }
    return node;
  }

  function countText(value) {
    var n = Number(value || 0);
    if (n >= 100000000) { return (n / 100000000).toFixed(1) + '亿'; }
    if (n >= 10000) { return (n / 10000).toFixed(1) + '万'; }
    return String(n);
  }

  function apiError(data, fallback) {
    return (data && (data.message || data.msg || data.error)) || fallback || '请求失败';
  }

  function getJSON(url) {
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (data) {
        if (!resp.ok || !data || data.ok === false) {
          throw new Error(apiError(data, '请求失败（HTTP ' + resp.status + '）'));
        }
        return data;
      });
    });
  }

  function shortTime(value) {
    var text = String(value || '');
    if (!text) { return ''; }
    return text.length > 16 ? text.slice(0, 16).replace('T', ' ') : text;
  }

  var IMAGE_EXT = /\.(png|jpe?g|gif|bmp|tiff?)$/i;
  var IMAGE_MAX_BYTES = 1024 * 1024;
  var IMAGE_TYPE_EXT = {
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg',
    'image/gif': '.gif', 'image/bmp': '.bmp',
    'image/tiff': '.tif', 'image/x-tiff': '.tif'
  };

  function isImage(name) {
    return IMAGE_EXT.test(String(name || ''));
  }

  function fileSizeLabel(chars) {
    var n = Number(chars || 0);
    if (n >= 10000) { return (n / 10000).toFixed(1) + ' 万字'; }
    if (n >= 1000) { return (n / 1000).toFixed(1) + ' 千字'; }
    return n + ' 字';
  }

  /* ---------------- 剪贴板图片 / 上传（和旧版一致） ---------------- */
  function clipboardImages(data) {
    var out = [];
    if (!data) { return out; }
    Array.prototype.forEach.call(data.files || [], function (file) {
      if (file && (isImage(file.name) || /^image\//i.test(file.type || ''))) { out.push(file); }
    });
    if (out.length) { return out; }
    Array.prototype.forEach.call(data.items || [], function (item) {
      if (!item || item.kind !== 'file' || !/^image\//i.test(item.type || '')) { return; }
      var file = item.getAsFile();
      if (file) { out.push(file); }
    });
    return out;
  }

  function clipboardStamp() {
    var d = new Date();
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
      pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }

  function clipboardImageName(file, index) {
    var name = String(file.name || '').trim();
    var generic = /^(image|blob|untitled|clipboard)(\.[a-z0-9]+)?$/i;
    if (isImage(name) && !generic.test(name)) { return name; }
    var ext = IMAGE_TYPE_EXT[String(file.type || '').toLowerCase()] || '.png';
    return '剪贴板图片-' + clipboardStamp() + (index ? '-' + (index + 1) : '') + ext;
  }

  function imageToPng(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width;
          canvas.height = img.naturalHeight || img.height;
          canvas.getContext('2d').drawImage(img, 0, 0);
          canvas.toBlob(function (blob) {
            URL.revokeObjectURL(url);
            if (blob) { resolve(blob); } else { reject(new Error('图片转换失败')); }
          }, 'image/png');
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('无法读取剪贴板图片'));
      };
      img.src = url;
    });
  }

  function normalizeClipboardImage(file, index) {
    var type = String(file.type || '').toLowerCase();
    var name = clipboardImageName(file, index);
    var supported = !!IMAGE_TYPE_EXT[type] || (!type && isImage(name));
    if (supported) {
      if (name === file.name) { return Promise.resolve(file); }
      try {
        return Promise.resolve(new File([file], name, { type: file.type || 'image/png' }));
      } catch (e) {
        return Promise.resolve(file);
      }
    }
    return imageToPng(file).then(function (blob) {
      return new File([blob], name, { type: 'image/png' });
    });
  }

  /* ---------------- 状态与元素 ---------------- */
  var S = {
    mode: 'quick', knowledge: 'general', knowledgeLabel: '综合网络',
    iqs: false, ai: false, videoReady: false, video: false,
    chatOn: true, searchOn: false,
    busy: false, ctrl: null,
    sessionId: null, legacyId: 0, legacyAt: '',
    messages: [], sessions: [],
    attachments: [], uploading: false,
    _liveMsg: null, _liveRow: null, _liveTimer: 0
  };

  var app = $('app');
  var sideMask = $('sideMask');
  var sideToggle = $('sideToggle');
  var sideClose = $('sideClose');
  var newChatBtn = $('newChatBtn');
  var sessionList = $('sessionList');
  var sessionEmpty = $('sessionEmpty');
  var chatScroll = $('chatScroll');
  var hero = $('hero');
  var msgsEl = $('msgs');
  var queryEl = $('query');
  var sendBtn = $('sendBtn');
  var stopBtn = $('stopBtn');
  var chatChip = $('chatChip');
  var searchChip = $('searchChip');
  var searchOpts = $('searchOpts');
  var voiceBtn = $('voiceBtn');
  var fileBtn = $('fileBtn');
  var fileInput = $('fileInput');
  var attachmentTray = $('attachmentTray');
  var uploadStatus = $('uploadStatus');
  var knowledgeScope = $('knowledgeScope');
  var videoToggle = $('videoToggle');
  var videoToggleWrap = $('videoToggleWrap');
  var videoPlatforms = $('videoPlatforms');
  var configTip = $('configTip');
  var toastEl = $('toast');
  var serviceSignal = $('serviceSignal');
  var serviceSignalText = $('serviceSignalText');

  var toastTimer = 0;
  function toast(message, bad) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastEl.classList.toggle('bad', !!bad);
    window.requestAnimationFrame(function () { toastEl.classList.add('show'); });
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toastEl.classList.remove('show');
      window.setTimeout(function () { toastEl.hidden = true; }, 220);
    }, 2200);
  }

  function notice(text, isError) {
    configTip.textContent = text || '';
    configTip.classList.toggle('err', !!isError);
    configTip.hidden = !text;
  }

  function uploadMessage(text, isError) {
    uploadStatus.textContent = text || '';
    uploadStatus.classList.toggle('err', !!isError);
  }

  function setServiceState(state, text, title) {
    serviceSignal.setAttribute('data-state', state);
    serviceSignalText.textContent = text;
    serviceSignal.title = title || text;
  }

  /* ---------------- 侧栏开合 ---------------- */
  function isMobile() {
    try { return window.matchMedia('(max-width: 900px)').matches; } catch (e) { return false; }
  }
  function closeSideOnMobile() {
    if (!isMobile()) { return; }
    app.classList.remove('side-open');
    sideMask.hidden = true;
  }
  function toggleSide() {
    if (isMobile()) {
      if (app.classList.contains('side-open')) { closeSideOnMobile(); }
      else { app.classList.add('side-open'); sideMask.hidden = false; }
      return;
    }
    app.classList.toggle('side-off');
  }
  sideToggle.onclick = toggleSide;
  sideClose.onclick = closeSideOnMobile;
  sideMask.onclick = closeSideOnMobile;

  /* ---------------- 模式开关：聊天 / 搜索，可同时开 ---------------- */
  function syncModes() {
    chatChip.classList.toggle('on', S.chatOn);
    chatChip.setAttribute('aria-pressed', S.chatOn ? 'true' : 'false');
    searchChip.classList.toggle('on', S.searchOn);
    searchChip.setAttribute('aria-pressed', S.searchOn ? 'true' : 'false');
    searchOpts.hidden = !S.searchOn;
    if (S.chatOn && S.searchOn) {
      queryEl.placeholder = '边聊天边搜资料…（Enter 发送，Shift + Enter 换行）';
    } else if (S.searchOn) {
      queryEl.placeholder = '想搜什么？先联网找资料再回答（Enter 发送）';
    } else {
      queryEl.placeholder = '发消息…（Enter 发送，Shift + Enter 换行）';
    }
    syncVideoUI();
  }

  chatChip.onclick = function () {
    if (S.chatOn && !S.searchOn) {
      toast('至少保留「聊天」或「搜索」中的一种', true);
      return;
    }
    S.chatOn = !S.chatOn;
    syncModes();
  };
  searchChip.onclick = function () {
    if (S.searchOn && !S.chatOn) {
      toast('至少保留「聊天」或「搜索」中的一种', true);
      return;
    }
    S.searchOn = !S.searchOn;
    syncModes();
  };

  function selectedVideoPlatforms() {
    if (!videoPlatforms) { return []; }
    return Array.prototype.map.call(
      videoPlatforms.querySelectorAll('input[type="checkbox"]'),
      function (box) { return box.checked ? box.value : ''; }
    ).filter(Boolean);
  }

  function syncVideoUI() {
    if (!videoToggle) { return; }
    S.video = !!videoToggle.checked && S.videoReady;
    if (videoPlatforms) { videoPlatforms.hidden = !S.video || S.busy; }
    videoToggle.disabled = !!S.busy || !S.videoReady;
    if (videoPlatforms) {
      Array.prototype.forEach.call(videoPlatforms.querySelectorAll('input'), function (box) {
        box.disabled = !!S.busy || !S.video;
      });
    }
  }

  function setMode(mode) {
    S.mode = mode === 'deep' ? 'deep' : 'quick';
    Array.prototype.forEach.call(document.querySelectorAll('#modeSeg button'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-mode') === S.mode);
    });
  }

  function setKnowledge(value) {
    S.knowledge = value || 'general';
    knowledgeScope.value = S.knowledge;
    var opt = knowledgeScope.options[knowledgeScope.selectedIndex];
    S.knowledgeLabel = (opt && opt.textContent) || '综合网络';
  }

  /* ---------------- 输入区 / 发送按钮状态 ---------------- */
  function autoGrow() {
    queryEl.style.height = 'auto';
    queryEl.style.height = Math.min(170, Math.max(46, queryEl.scrollHeight)) + 'px';
  }

  function syncSendState() {
    sendBtn.disabled = S.busy || S.uploading || !queryEl.value.trim();
  }

  function setUploading(on) {
    S.uploading = !!on;
    fileBtn.disabled = !!on || S.busy;
    voiceBtn.disabled = !!on || S.busy;
    syncSendState();
  }

  function setBusy(on) {
    S.busy = !!on;
    sendBtn.hidden = !!on;
    stopBtn.hidden = !on;
    fileBtn.disabled = !!on || S.uploading;
    voiceBtn.disabled = !!on || S.uploading;
    knowledgeScope.disabled = !!on;
    Array.prototype.forEach.call(document.querySelectorAll('#modeSeg button'), function (b) {
      b.disabled = !!on;
    });
    syncVideoUI();
    syncSendState();
  }

  /* ---------------- 侧栏：对话列表 ---------------- */
  function loadSessions(activeId) {
    return getJSON('/web-search/api/sessions?size=40').then(function (data) {
      S.sessions = Array.isArray(data.items) ? data.items : [];
      renderSessions(activeId !== undefined && activeId !== null ? activeId : S.sessionId);
    }).catch(function () { /* 列表失败不打扰当前对话 */ });
  }

  function renderSessions(activeId) {
    sessionList.textContent = '';
    sessionEmpty.hidden = S.sessions.length > 0;
    S.sessions.forEach(function (item) {
      var row = el('div', 'sess-item' + (String(item.id) === String(activeId) ? ' on' : ''));
      var open = el('button', 'sess-open');
      open.type = 'button';
      open.title = item.title || '新对话';
      open.appendChild(el('span', 'sess-t', item.title || '新对话'));
      var count = Number(item.messageCount || 0);
      var meta = (count ? count + ' 条消息 · ' : '') + shortTime(item.updatedAt || item.createdAt || '');
      open.appendChild(el('span', 'sess-m', meta || '刚刚'));
      open.addEventListener('click', function () { openSession(item.id); });
      row.appendChild(open);
      var del = el('button', 'sess-del', '×');
      del.type = 'button';
      del.title = '删除这个对话';
      del.setAttribute('aria-label', '删除对话：' + (item.title || '新对话'));
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        askDeleteSession(item);
      });
      row.appendChild(del);
      sessionList.appendChild(row);
    });
  }

  function openSession(id) {
    if (S.busy) { toast('等这段回答结束再切换吧', true); return; }
    getJSON('/web-search/api/sessions/' + encodeURIComponent(id)).then(function (data) {
      S.sessionId = data.session ? data.session.id : id;
      S.legacyId = 0;
      S.legacyAt = '';
      S.messages = (data.messages || []).map(function (m) {
        m.meta = m.meta || {};
        return m;
      });
      S.attachments = [];
      renderAttachments();
      uploadMessage('', false);
      notice('', false);
      renderSessions(S.sessionId);
      renderMessages();
      closeSideOnMobile();
      syncUrl();
    }).catch(function (err) {
      toast(err.message || '打开对话失败', true);
    });
  }

  function askDeleteSession(item) {
    if (S.busy) { toast('等这段回答结束再删吧', true); return; }
    if (!window.confirm('删掉这个对话？删了就找不回来了。')) { return; }
    fetch('/web-search/api/sessions/' + encodeURIComponent(item.id), { method: 'DELETE' })
      .then(function (resp) {
        return resp.json().catch(function () { return {}; }).then(function (data) {
          if (!resp.ok || !data.ok) { throw new Error(apiError(data, '删除失败')); }
          toast('已删除对话');
          if (String(S.sessionId) === String(item.id)) { newChat(); }
          else { loadSessions(); }
        });
      })
      .catch(function (err) { toast(err.message || '删除失败', true); });
  }

  function newChat() {
    if (S.busy) { toast('等这段回答结束再新建吧', true); return; }
    S.sessionId = null;
    S.legacyId = 0;
    S.legacyAt = '';
    S.messages = [];
    S.attachments = [];
    renderAttachments();
    uploadMessage('', false);
    notice('', false);
    renderSessions(null);
    renderMessages();
    syncUrl();
    closeSideOnMobile();
    queryEl.focus();
  }
  newChatBtn.onclick = newChat;

  function syncUrl() {
    try {
      var url = new URL(window.location.href);
      url.searchParams.delete('s');
      url.searchParams.delete('r');
      if (S.sessionId) { url.searchParams.set('s', String(S.sessionId)); }
      if (S.legacyId) { url.searchParams.set('r', String(S.legacyId)); }
      window.history.replaceState(null, '', url.toString());
    } catch (e) {}
  }

  /* ---------------- Markdown / 引用 / 来源卡片 ---------------- */
  function findSource(sources, rank) {
    var want = String(rank);
    for (var i = 0; i < (sources || []).length; i++) {
      var item = sources[i];
      if (String(Number(item.rank || (i + 1))) === want) { return item; }
    }
    return null;
  }

  function jumpToSource(btn, rank) {
    var scope = btn.closest ? btn.closest('.msg') : null;
    if (!scope) { scope = document; }
    var card = scope.querySelector('.msg-sources .source[data-rank="' + String(rank) + '"]');
    if (!card) { return; }
    if (typeof card.scrollIntoView === 'function') {
      try { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      catch (e) { card.scrollIntoView(); }
    }
    card.classList.add('flash');
    window.setTimeout(function () { card.classList.remove('flash'); }, 1600);
  }

  function makeCiteNode(sources) {
    return function (rank) {
      if (!findSource(sources, rank)) { return null; }
      var btn = el('button', 'md-cite', '[' + rank + ']');
      btn.type = 'button';
      btn.setAttribute('data-rank', String(rank));
      btn.title = '查看来源 [' + rank + ']';
      btn.addEventListener('click', function () { jumpToSource(btn, rank); });
      return btn;
    };
  }

  function renderMarkdownInto(container, text, sources) {
    var md = window.TBMarkdown;
    if (md && typeof md.render === 'function') {
      md.render(container, text || '', { cite: makeCiteNode(sources || []) });
      return;
    }
    container.textContent = text || '';
  }

  function fillSources(container, sources) {
    container.textContent = '';
    if (!sources || !sources.length) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    var head = el('div', 'msg-src-head',
      '来源 · ' + sources.length + ' 条（点回答里的 [n] 可定位）');
    container.appendChild(head);
    var grid = el('div', 'msg-src-grid');
    sources.forEach(function (item, i) {
      var rank = Number(item.rank || (i + 1));
      var card = el('article', 'source');
      card.setAttribute('data-rank', String(rank));
      var top = el('div', 'source-top');
      top.appendChild(el('span', 'source-rank', '[' + rank + ']'));
      top.appendChild(el('span', '', item.title || '未命名来源'));
      card.appendChild(top);
      var metaBits = [];
      if (item.host) { metaBits.push(item.host); }
      if (item.published_time) { metaBits.push(item.published_time); }
      if (item.quality) { metaBits.push(item.quality); }
      if (metaBits.length) { card.appendChild(el('div', 'source-meta', metaBits.join(' · '))); }
      var text = item.snippet || item.summary || item.main_text || '';
      if (text) { card.appendChild(el('div', 'source-text', text)); }
      if (item.kind === 'video' && item.metrics) {
        var bits = [];
        [['likes', '赞'], ['collects', '藏'], ['comments', '评'],
          ['shares', '转'], ['views', '播放']].forEach(function (pair) {
          var n = Number(item.metrics[pair[0]] || 0);
          if (n > 0) { bits.push(pair[1] + ' ' + countText(n)); }
        });
        if (bits.length) { card.appendChild(el('div', 'source-hot', bits.join(' · '))); }
      }
      if (item.url) {
        var link = el('a', 'source-link', '打开原文');
        link.href = String(item.url);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        card.appendChild(link);
      } else {
        card.appendChild(el('span', 'source-link source-local', '已作为本次资料'));
      }
      grid.appendChild(card);
    });
    container.appendChild(grid);
  }

  /* ---------------- 复制 / 朗读 ---------------- */
  function fallbackCopy(text, done) {
    var area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(area);
    if (done) { done(); }
  }

  function copyText(text, btn) {
    if (!text) { return; }
    function done() {
      if (!btn) { return; }
      var old = btn.textContent;
      btn.textContent = '已复制';
      window.setTimeout(function () { btn.textContent = old; }, 1200);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text, done); });
      return;
    }
    fallbackCopy(text, done);
  }

  if (window.TBVoice && typeof window.TBVoice.on === 'function') {
    window.TBVoice.on(function (st) {
      Array.prototype.forEach.call(document.querySelectorAll('.msg-act[data-speak]'), function (btn) {
        var on = !!(st && st.speaking && btn._speakText === st.text);
        btn.classList.toggle('on', on);
      });
    });
  }

  /* ---------------- 消息渲染 ---------------- */
  function fillAssistant(row, msg) {
    var md = row.querySelector('.md-body');
    var phase = row.querySelector('.phase');
    var sourcesEl = row.querySelector('.msg-sources');
    row.classList.toggle('err', !!msg._error);
    if (msg._phase) {
      phase.hidden = false;
      phase.textContent = msg._phase;
    } else {
      phase.hidden = true;
    }
    renderMarkdownInto(md, msg.content || '', msg.meta && msg.meta.sources);
    fillSources(sourcesEl, (msg.meta && msg.meta.sources) || []);
  }

  function buildMessage(msg) {
    var isUser = msg.role === 'user';
    var row = el('div', 'msg ' + (isUser ? 'user' : 'bot'));

    if (isUser) {
      row.appendChild(el('div', 'bubble', msg.content || ''));
      var atts = (msg.meta && msg.meta.attachments) || [];
      if (atts.length) {
        var chips = el('div', 'msg-chips');
        atts.forEach(function (a) {
          chips.appendChild(el('span', 'msg-chip', '📎 ' + (a.name || '附件')));
        });
        row.appendChild(chips);
      }
      return row;
    }

    var bubble = el('div', 'bubble');
    var phase = el('div', 'phase');
    phase.hidden = true;
    bubble.appendChild(phase);
    bubble.appendChild(el('div', 'md-body'));
    var sourcesEl = el('div', 'msg-sources');
    sourcesEl.hidden = true;
    bubble.appendChild(sourcesEl);
    row.appendChild(bubble);

    var acts = el('div', 'msg-acts');
    var copyBtn = el('button', 'msg-act', '复制');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', function () { copyText(msg.content || '', copyBtn); });
    acts.appendChild(copyBtn);
    var speakBtn = el('button', 'msg-act', '朗读');
    speakBtn.type = 'button';
    speakBtn.setAttribute('data-speak', '1');
    speakBtn.addEventListener('click', function () {
      var text = msg.content || '';
      if (!text) { return; }
      if (window.TBVoice && typeof window.TBVoice.toggle === 'function') {
        speakBtn._speakText = text;
        window.TBVoice.toggle(text);
      } else {
        toast('朗读不可用', true);
      }
    });
    acts.appendChild(speakBtn);
    var useSearchTag = !!(msg.meta && msg.meta.useSearch);
    var useChatTag = msg.meta ? msg.meta.useChat !== false : true;
    acts.appendChild(el('span', 'msg-tag',
      useSearchTag ? (useChatTag ? '聊天 + 搜索' : '搜索') : '聊天'));
    row.appendChild(acts);
    fillAssistant(row, msg);
    return row;
  }

  function renderMessages() {
    msgsEl.textContent = '';
    var hasContent = S.messages.length > 0 || !!S.legacyId;
    hero.hidden = hasContent;
    if (S.legacyId) {
      msgsEl.appendChild(el('div', 'legacy-note',
        '历史搜索记录' + (S.legacyAt ? ' · ' + S.legacyAt : '') +
        ' · 在这里可以回看；发新消息会开启一个新对话。'));
    }
    S.messages.forEach(function (msg) {
      msgsEl.appendChild(buildMessage(msg));
    });
  }

  function nearBottom() {
    return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 140;
  }

  function scrollBottom() {
    chatScroll.scrollTop = chatScroll.scrollHeight;
  }

  function scrollFollow() {
    if (nearBottom()) { scrollBottom(); }
  }

  /* ---------------- 旧搜索记录（TBHistory 侧栏列表） ---------------- */
  function legacyMessages(item) {
    var out = [];
    var sources = item.sources || [];
    out.push({ id: 0, role: 'user', content: item.query || item.title || '',
      meta: { useChat: true, useSearch: true }, createdAt: item.created_at || '' });
    out.push({ id: 0, role: 'assistant', content: item.answer || '',
      meta: { useChat: false, useSearch: true, sources: sources, legacy: true },
      createdAt: item.created_at || '' });
    (item.followups || []).forEach(function (turn) {
      out.push({ id: 0, role: 'user', content: turn.question || '',
        meta: { useChat: true, useSearch: true }, createdAt: turn.created_at || '' });
      out.push({ id: 0, role: 'assistant', content: turn.answer || '',
        meta: { useChat: false, useSearch: true, sources: sources, legacy: true },
        createdAt: turn.created_at || '' });
    });
    return out;
  }

  function openLegacy(id) {
    if (S.busy) { toast('等这段回答结束再切换吧', true); return; }
    getJSON('/web-search/api/records/' + encodeURIComponent(id)).then(function (data) {
      var item = data.item || {};
      S.sessionId = null;
      S.legacyId = item.id || id;
      S.legacyAt = shortTime(item.created_at);
      S.messages = legacyMessages(item);
      S.attachments = [];
      renderAttachments();
      uploadMessage('', false);
      notice('', false);
      renderSessions(null);
      renderMessages();
      closeSideOnMobile();
      syncUrl();
      if (window.TBHistory) { window.TBHistory.reload(); }
    }).catch(function (err) {
      notice(err.message || '打开搜索记录失败', true);
    });
  }

  function deleteRecord(id) {
    return fetch('/web-search/api/records/' + encodeURIComponent(id), { method: 'DELETE' })
      .then(function (resp) {
        return resp.json().catch(function () { return {}; }).then(function (data) {
          if (!resp.ok || !data.ok) { throw new Error(apiError(data, '删除失败')); }
          if (String(S.legacyId) === String(id)) {
            S.legacyId = 0;
            S.legacyAt = '';
            S.messages = [];
            renderMessages();
            syncUrl();
          }
          return data;
        });
      });
  }

  function initHistory() {
    if (!window.TBHistory) { return; }
    window.TBHistory.init({
      url: '/web-search/api/records',
      confirmDel: '删掉这条搜索记录？',
      isActive: function (id) { return String(id) === String(S.legacyId); },
      title: function (item) { return item.title || item.query || '未命名研究'; },
      meta: function (item) {
        return [
          item.knowledge_label || '综合网络',
          item.mode === 'deep' ? '深度' : '快速',
          item.source_count ? item.source_count + ' 个来源' : '',
          item.followup_count ? item.followup_count + ' 次追问' : '',
          shortTime(item.created_at)
        ].filter(Boolean).join(' · ');
      },
      snippet: function (item, q) {
        return window.TBHistory.snippetFrom([item.query || '', item.answer_preview || ''], q);
      },
      empty: {
        none: '还没有搜索记录。打开「搜索」问一次就会记下来。',
        noHit: '没有包含「{q}」的搜索记录。'
      },
      open: openLegacy,
      del: deleteRecord
    });
  }

  /* ---------------- 附件上传 ---------------- */
  function renderAttachments() {
    attachmentTray.hidden = !S.attachments.length;
    attachmentTray.innerHTML = S.attachments.map(function (item, i) {
      return '<span class="file-chip">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><path d="M14 2v6h6"></path></svg>' +
        '<span class="file-name" title="' + esc(item.name || '') + '">' + esc(item.name || '附件') + '</span>' +
        '<span class="file-chars"' + (isImage(item.name) ? ' title="图片已通过 OCR.space 识别为文字"' : '') + '>' +
          (isImage(item.name) ? 'OCR · ' : '') + esc(fileSizeLabel(item.chars)) + '</span>' +
        '<button class="file-x" type="button" data-file="' + i + '" aria-label="移除附件">×</button>' +
      '</span>';
    }).join('');
    Array.prototype.forEach.call(attachmentTray.querySelectorAll('[data-file]'), function (button) {
      button.onclick = function () {
        S.attachments.splice(Number(button.getAttribute('data-file')), 1);
        renderAttachments();
        syncSendState();
      };
    });
  }

  function uploadFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) { return; }
    if (S.busy) {
      uploadMessage('先等当前回答结束，再添加附件。', true);
      return;
    }
    var room = 3 - S.attachments.length;
    if (room <= 0) {
      uploadMessage('最多同时附加 3 个文件。', true);
      return;
    }
    files = files.slice(0, room);
    setUploading(true);
    uploadMessage('正在上传并解析 ' + files.length + ' 个文件…（图片 OCR 可能需要几十秒）', false);
    var chain = Promise.resolve();
    var okCount = 0;
    var imageCount = 0;
    files.forEach(function (file) {
      chain = chain.then(function () {
        if (isImage(file.name) && file.size > IMAGE_MAX_BYTES) {
          uploadMessage(file.name + '：图片超过 OCR 免费接口 1 MB，请先压缩再上传。', true);
          return;
        }
        if (file.size > 10 * 1024 * 1024) {
          uploadMessage(file.name + ' 超过 10 MB，已跳过。', true);
          return;
        }
        var body = new FormData();
        body.append('file', file, file.name);
        return fetch('/web-search/api/upload', { method: 'POST', body: body })
          .then(function (resp) {
            return resp.json().catch(function () { return {}; }).then(function (data) {
              if (!resp.ok || !data.ok) { throw new Error(apiError(data, '上传失败')); }
              S.attachments.push(data.item);
              okCount++;
              if (isImage(data.item.name)) { imageCount++; }
              renderAttachments();
            });
          })
          .catch(function (err) {
            uploadMessage(file.name + '：' + (err.message || '上传失败'), true);
          });
      });
    });
    chain.then(function () {
      setUploading(false);
      if (okCount) {
        uploadMessage('已附加 ' + S.attachments.length + ' 个文件，会随这条消息一起发送。' +
          (imageCount ? ' ' + imageCount + ' 张图片已通过 OCR.space 转成文字。' : ''), false);
      }
    });
  }

  function handlePaste(event) {
    var data = event.clipboardData;
    var files = clipboardImages(data);
    if (!files.length) { return; }
    var target = event.target;
    var editable = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    var text = '';
    try { text = data.getData('text/plain') || ''; } catch (e) {}
    if (!(editable && text)) { event.preventDefault(); }
    Promise.all(files.slice(0, 3).map(function (file, index) {
      return normalizeClipboardImage(file, index).catch(function (err) {
        uploadMessage('“' + (file.name || '剪贴板图片') + '”读取失败：' + (err.message || '未知错误'), true);
        return null;
      });
    })).then(function (items) {
      items = items.filter(Boolean);
      if (items.length) { uploadFiles(items); }
    });
  }

  /* ---------------- SSE ---------------- */
  function parseSSE(text) {
    var events = [];
    text.split('\n\n').forEach(function (block) {
      block.split('\n').forEach(function (line) {
        if (line.indexOf('data:') !== 0) { return; }
        try { events.push(JSON.parse(line.slice(5).trim())); } catch (e) {}
      });
    });
    return events;
  }

  function streamPost(url, body, onEvent) {
    if (S.ctrl) { try { S.ctrl.abort(); } catch (e) {} }
    S.ctrl = ('AbortController' in window) ? new AbortController() : null;
    var init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    };
    if (S.ctrl) { init.signal = S.ctrl.signal; }
    return fetch(url, init).then(function (resp) {
      var type = resp.headers.get('content-type') || '';
      if (type.indexOf('application/json') >= 0) {
        return resp.json().catch(function () { return {}; }).then(function (data) {
          throw new Error(apiError(data, '请求失败（HTTP ' + resp.status + '）'));
        });
      }
      if (!resp.ok || !resp.body) {
        throw new Error('请求失败（HTTP ' + resp.status + '）');
      }
      var reader = resp.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';
      function pump() {
        return reader.read().then(function (packet) {
          if (packet.done) {
            if (buffer.trim()) { parseSSE(buffer).forEach(onEvent); }
            return;
          }
          buffer += decoder.decode(packet.value, { stream: true });
          var parts = buffer.split('\n\n');
          buffer = parts.pop();
          parts.forEach(function (part) {
            parseSSE(part + '\n\n').forEach(onEvent);
          });
          return pump();
        });
      }
      return pump();
    });
  }

  /* ---------------- 流式渲染控制 ---------------- */
  function paintLive(force) {
    var msg = S._liveMsg;
    var row = S._liveRow;
    if (!msg || !row) { return; }
    if (force) {
      window.clearTimeout(S._liveTimer);
      S._liveTimer = 0;
      fillAssistant(row, msg);
      return;
    }
    if (S._liveTimer) { return; }
    S._liveTimer = window.setTimeout(function () {
      S._liveTimer = 0;
      if (S._liveMsg && S._liveRow) { fillAssistant(S._liveRow, S._liveMsg); }
    }, 70);
  }

  function finishStreaming(msg, row) {
    window.clearTimeout(S._liveTimer);
    S._liveTimer = 0;
    msg._phase = '';
    if (S._liveMsg === msg) {
      S._liveMsg = null;
      S._liveRow = null;
    }
    if (row && row.parentNode) { fillAssistant(row, msg); }
    setBusy(false);
  }

  function handleChatEvent(event, userMsg, botMsg, botRow) {
    if (event.session && event.session.id) {
      S.sessionId = event.session.id;
      syncUrl();
    }
    if (event.user_message && event.user_message.id) {
      userMsg.id = event.user_message.id;
    }
    if (event.phase) {
      botMsg._phase = event.msg || '正在处理…';
      paintLive(true);
      scrollFollow();
    }
    if (event.sources) {
      botMsg.meta.sources = Array.isArray(event.sources) ? event.sources : [];
      paintLive(true);
      scrollFollow();
    }
    if (event.t) {
      botMsg._phase = '';
      botMsg.content += event.t;
      paintLive(false);
      scrollFollow();
    }
    if (event.notice) { notice(event.notice, false); }
    if (event.err) {
      botMsg._error = true;
      botMsg._phase = '';
      if (!botMsg.content) { botMsg.content = event.err; }
      paintLive(true);
      notice(event.err, true);
    }
    if (event.done) {
      if (event.assistant_message_id) { botMsg.id = event.assistant_message_id; }
      finishStreaming(botMsg, botRow);
      scrollFollow();
      if (event.record_id && window.TBHistory) {
        window.TBHistory.reload({ reset: true });
      }
      loadSessions(S.sessionId);
    }
  }

  /* ---------------- 发送 ---------------- */
  function sendMessage() {
    if (S.busy) { return; }
    var text = queryEl.value.trim();
    if (!text) {
      notice('先写点什么再发送。', true);
      queryEl.focus();
      return;
    }
    if (text.length > 2000) {
      notice('消息太长了，控制在 2000 个字以内。', true);
      return;
    }
    if (!S.chatOn && !S.searchOn) {
      notice('至少选择「聊天」或「搜索」中的一种。', true);
      return;
    }
    notice('', false);
    uploadMessage('', false);

    var useChat = S.chatOn;
    var useSearch = S.searchOn;
    var attached = S.attachments.slice();
    var platforms = useSearch ? selectedVideoPlatforms() : [];
    var payload = {
      session_id: S.sessionId || 0,
      message: text,
      use_chat: useChat,
      use_search: useSearch,
      mode: S.mode,
      time_range: 'NoLimit',
      knowledge: S.knowledge,
      video: !!(useSearch && S.video && platforms.length),
      video_platforms: platforms,
      attachments: attached.map(function (item) { return item.id; })
    };

    if (S.legacyId) {
      S.legacyId = 0;
      S.legacyAt = '';
      S.messages = [];
      msgsEl.textContent = '';
    }
    var userMsg = {
      id: 0, role: 'user', content: text,
      meta: {
        useChat: useChat, useSearch: useSearch,
        attachments: attached.map(function (a) { return { name: a.name || '附件' }; })
      },
      createdAt: ''
    };
    var botMsg = {
      id: 0, role: 'assistant', content: '',
      meta: { useChat: useChat, useSearch: useSearch, sources: [] },
      _phase: useSearch ? '正在联网检索资料…' : '正在思考…',
      createdAt: ''
    };
    S.messages.push(userMsg);
    S.messages.push(botMsg);
    hero.hidden = true;
    msgsEl.appendChild(buildMessage(userMsg));
    var botRow = buildMessage(botMsg);
    msgsEl.appendChild(botRow);
    S._liveMsg = botMsg;
    S._liveRow = botRow;
    scrollBottom();

    queryEl.value = '';
    autoGrow();
    S.attachments = [];
    renderAttachments();
    setBusy(true);

    streamPost('/web-search/api/chat', payload, function (event) {
      handleChatEvent(event, userMsg, botMsg, botRow);
    }).catch(function (err) {
      if (err && err.name === 'AbortError') {
        if (!botMsg.content) { botMsg.content = '（已停止）'; }
        finishStreaming(botMsg, botRow);
        return;
      }
      botMsg._error = true;
      botMsg._phase = '';
      if (!botMsg.content) { botMsg.content = err.message || '发送失败'; }
      finishStreaming(botMsg, botRow);
      notice(err.message || '发送失败', true);
    });
  }

  /* ---------------- 绑定 ---------------- */
  function bind() {
    Array.prototype.forEach.call(document.querySelectorAll('#modeSeg button'), function (button) {
      button.onclick = function () { setMode(button.getAttribute('data-mode')); };
    });
    knowledgeScope.onchange = function () { setKnowledge(knowledgeScope.value); };
    if (videoToggle) {
      videoToggle.onchange = function () {
        try {
          localStorage.setItem('tb_ws_video', videoToggle.checked ? '1' : '0');
        } catch (e) { /* 忽略 */ }
        syncVideoUI();
      };
    }
    if (videoPlatforms) {
      videoPlatforms.addEventListener('change', function () {
        if (S.searchOn && S.video && !selectedVideoPlatforms().length) {
          notice('至少留一个视频平台，或关掉「视频热点」。', true);
        } else {
          notice('', false);
        }
      });
    }
    fileBtn.onclick = function () { fileInput.click(); };
    fileInput.onchange = function () {
      uploadFiles(fileInput.files);
      fileInput.value = '';
    };
    document.addEventListener('paste', handlePaste);

    if (window.TBASR) {
      window.TBASR.bind(voiceBtn, {
        onText: function (text) {
          var current = queryEl.value.trim();
          queryEl.value = (current ? current + '\n' : '') + String(text || '').trim();
          autoGrow();
          syncSendState();
          queryEl.focus();
        },
        onError: function (msg) { notice(msg, true); },
        maxSeconds: 60
      });
    } else {
      voiceBtn.hidden = true;
    }

    sendBtn.onclick = sendMessage;
    stopBtn.onclick = function () {
      if (S.ctrl) { try { S.ctrl.abort(); } catch (e) {} }
    };
    queryEl.oninput = function () { autoGrow(); syncSendState(); };
    queryEl.onkeydown = function (event) {
      if (event.isComposing || event.keyCode === 229) { return; }
      if (event.key !== 'Enter' || event.shiftKey) { return; }
      event.preventDefault();
      sendMessage();
    };
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    bind();
    setMode('quick');
    setKnowledge('general');
    syncModes();
    syncSendState();
    autoGrow();
    initHistory();

    var params = null;
    try { params = new URLSearchParams(window.location.search); } catch (e) {}
    var sid = Number((params && params.get('s')) || 0);
    var rid = Number((params && params.get('r')) || 0);
    var prefill = (params && params.get('q')) || '';

    if (sid > 0) {
      openSession(sid);
    } else if (rid > 0) {
      openLegacy(rid);
    } else {
      renderMessages();
    }
    loadSessions();
    if (prefill) {
      queryEl.value = prefill.slice(0, 2000);
      autoGrow();
      syncSendState();
      queryEl.focus();
    }

    getJSON('/web-search/api/status').then(function (data) {
      S.iqs = !!data.iqs;
      S.ai = !!data.ai;
      S.videoReady = !!(data.video && data.video.ready);
      if (videoToggleWrap) { videoToggleWrap.hidden = !S.videoReady; }
      if (videoToggle && S.videoReady) {
        try {
          if (localStorage.getItem('tb_ws_video') === '1') { videoToggle.checked = true; }
        } catch (e) { /* 忽略 */ }
      }
      syncVideoUI();
      if (!S.ai) {
        if (S.iqs) {
          setServiceState('ready', 'IQS READY', '可以搜索，但总结模型未配置');
          notice('可以搜索，但还没有配置 DEEPSEEK_API_KEY，暂时不会生成回答。', false);
        } else {
          setServiceState('missing', 'SETUP', '联网搜索和总结模型都未配置');
          notice('还没有配置 DEEPSEEK_API_KEY 和 ALIYUN_IQS_API_KEY，聊天和搜索都还不能用。', true);
        }
      } else if (!S.iqs) {
        setServiceState('ready', 'CHAT ONLY', '总结模型可用；网页检索未配置');
        notice('联网搜索还没有配置 ALIYUN_IQS_API_KEY，聊天正常可用，打开「搜索」会用不了。', false);
      } else {
        setServiceState('ready', 'IQS READY', '联网搜索与总结模型均已配置');
      }
    }).catch(function (err) {
      setServiceState('missing', 'OFFLINE', '无法读取联网搜索服务状态');
      notice(err.message || '读取服务状态失败', true);
    });
  }

  init();
})();
