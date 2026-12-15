/* 联网搜索：IQS 检索来源，DeepSeek 流式总结，SQLite 保存研究记录。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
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

  function modeLabel(mode) {
    return mode === 'deep' ? '深度' : '快速';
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

  // 剪贴板里可能是 files，也可能只在 items 里；两种都取一次。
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
    // 浏览器截图常叫 image.png / blob，改成带时间的名字，附件列表更好辨认。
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

  // 浏览器给的剪贴板文件常常没有扩展名（或 webp 等后端不认的格式）。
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

  function handlePaste(event) {
    var data = event.clipboardData;
    var files = clipboardImages(data);
    if (!files.length) { return; }
    var target = event.target;
    var editable = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    var text = '';
    try { text = data.getData('text/plain') || ''; } catch (e) {}
    // 输入框里粘贴“文字 + 图片”时，保留文字的正常粘贴；图片仍然会附加。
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

  var S = {
    mode: 'quick', knowledge: 'general', busy: false, ctrl: null,
    iqs: false, ai: false, videoReady: false, video: false,
    recordId: null, answer: '',
    sources: [], selected: {}, followups: [], pendingQuestion: '',
    attachments: [], uploading: false, hasRun: false, knowledgeLabel: '综合网络'
  };

  var queryEl = $('query');
  var startBtn = $('startBtn');
  var stopBtn = $('stopBtn');
  var statusEl = $('status');
  var answerEl = $('answer');
  var resultCard = $('resultCard');
  var sourcesCard = $('sourcesCard');
  var followCard = $('followCard');
  var queryCard = $('queryCard');
  var serviceSignal = $('serviceSignal');
  var serviceSignalText = $('serviceSignalText');
  var configTip = $('configTip');
  var copyBtn = $('copyBtn');
  var speakBtn = $('speakBtn');
  var exportBtn = $('exportBtn');
  var followInput = $('followInput');
  var followBtn = $('followBtn');
  var queryShell = document.querySelector('.query-shell');
  var voiceBtn = $('voiceBtn');
  var fileBtn = $('fileBtn');
  var fileInput = $('fileInput');
  var attachmentTray = $('attachmentTray');
  var uploadStatus = $('uploadStatus');
  var knowledgeScope = $('knowledgeScope');
  var videoToggle = $('videoToggle');
  var videoToggleWrap = $('videoToggleWrap');
  var videoPlatforms = $('videoPlatforms');
  var startLabel = startBtn.querySelector('span');

  function syncStick() {
    var bar = document.querySelector('.topbar');
    document.documentElement.style.setProperty('--stick', (bar ? bar.offsetHeight : 0) + 'px');
  }

  function setStatus(text) {
    statusEl.textContent = text || '';
  }

  function notice(text, isError) {
    configTip.textContent = text || '';
    configTip.classList.toggle('err', !!isError);
    configTip.hidden = !text;
  }

  function setSearching(on) {
    queryCard.classList.toggle('searching', !!on);
  }

  function setServiceState(state, text, title) {
    serviceSignal.setAttribute('data-state', state);
    serviceSignalText.textContent = text;
    serviceSignal.title = title || text;
  }

  function setBusy(on) {
    S.busy = !!on;
    startBtn.disabled = !!on || S.uploading;
    stopBtn.hidden = !on;
    followBtn.disabled = !!on;
    fileBtn.disabled = !!on || S.uploading;
    voiceBtn.disabled = !!on || S.uploading;
    knowledgeScope.disabled = !!on;
    Array.prototype.forEach.call(document.querySelectorAll('#modeSeg button'), function (b) {
      b.disabled = !!on;
    });
    syncVideoUI();
    syncActions();
  }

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
      Array.prototype.forEach.call(
        videoPlatforms.querySelectorAll('input'),
        function (box) { box.disabled = !!S.busy || !S.video; });
    }
  }

  function setUploading(on) {
    S.uploading = !!on;
    fileBtn.disabled = !!on || S.busy;
    voiceBtn.disabled = !!on || S.busy;
    startBtn.disabled = !!on || S.busy;
  }

  function uploadMessage(text, isError) {
    uploadStatus.textContent = text || '';
    uploadStatus.classList.toggle('err', !!isError);
  }

  function syncActions() {
    copyBtn.disabled = !S.answer || S.busy;
    speakBtn.disabled = !S.answer || S.busy;
    exportBtn.disabled = !S.answer || S.busy;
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
    S.knowledgeLabel = knowledgeScope.options[knowledgeScope.selectedIndex].textContent || '综合网络';
  }

  function paintStartLabel() {
    startLabel.textContent = S.hasRun ? '重新匹配' : '开始研究';
  }

  function resetResult(query) {
    S.recordId = null;
    S.answer = '';
    S.sources = [];
    S.selected = {};
    S.followups = [];
    S.pendingQuestion = '';
    answerEl.textContent = '';
    $('sources').innerHTML = '';
    $('thread').innerHTML = '';
    $('resultTitle').textContent = query || '研究结果';
    resultCard.hidden = false;
    sourcesCard.hidden = true;
    followCard.hidden = true;
    syncActions();
  }

  function fileSizeLabel(chars) {
    var n = Number(chars || 0);
    if (n >= 10000) { return (n / 10000).toFixed(1) + ' 万字'; }
    if (n >= 1000) { return (n / 1000).toFixed(1) + ' 千字'; }
    return n + ' 字';
  }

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
      };
    });
  }

  function uploadFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) { return; }
    if (S.busy) {
      uploadMessage('先等当前研究结束，再添加附件。', true);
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
        uploadMessage('已附加 ' + S.attachments.length + ' 个文件，会参与本次研究。' +
          (imageCount ? ' ' + imageCount + ' 张图片已通过 OCR.space 转成文字。' : ''), false);
      }
    });
  }

  function renderSources() {
    var box = $('sources');
    if (!S.sources.length) {
      sourcesCard.hidden = true;
      box.innerHTML = '';
      followCard.hidden = true;
      return;
    }
    sourcesCard.hidden = false;
    followCard.hidden = false;
    box.innerHTML = S.sources.map(function (item, i) {
      var rank = Number(item.rank || (i + 1));
      var checked = S.selected[rank] !== false;
      var meta = [item.host, item.domain && item.domain !== item.host ? item.domain : '',
        item.published_time].filter(Boolean).map(esc).join(' · ');
      var quality = item.quality
        ? '<span class="quality-tag">' + esc(item.quality) + '</span>'
        : '';
      var hot = '';
      if (item.kind === 'video' && item.metrics) {
        var bits = [];
        [['likes', '赞'], ['collects', '藏'], ['comments', '评'],
          ['shares', '转'], ['views', '播放']].forEach(function (pair) {
          var n = Number(item.metrics[pair[0]] || 0);
          if (n > 0) { bits.push(pair[1] + ' ' + countText(n)); }
        });
        if (bits.length) {
          hot = '<div class="source-hot">' + esc(bits.join(' · ')) + '</div>';
        }
      }
      var text = item.summary || item.snippet || item.main_text || '';
      var action = item.url
        ? '<a class="source-link" href="' + esc(item.url) + '" target="_blank" rel="noopener noreferrer">打开原文</a>'
        : '<span class="source-link source-local">已作为本次研究资料</span>';
      return '<article class="source' + (checked ? ' on' : '') + '">' +
        '<div class="source-top">' +
          '<input class="source-check" type="checkbox" data-rank="' + rank + '"' +
            (checked ? ' checked' : '') + ' aria-label="使用来源 ' + rank + '">' +
          '<div><div class="source-rank">[' + rank + ']</div>' +
            '<div class="source-title">' + esc(item.title || '未命名来源') + '</div>' +
            '<div class="source-meta">' + quality + (meta ? '<span>' + meta + '</span>' : '') + '</div></div>' +
        '</div>' +
        '<div class="source-text">' + esc(text) + '</div>' +
        hot +
        action +
      '</article>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('.source-check'), function (boxEl) {
      boxEl.onchange = function () {
        var rank = Number(boxEl.getAttribute('data-rank'));
        S.selected[rank] = boxEl.checked;
        var card = boxEl.closest('.source');
        if (card) { card.classList.toggle('on', boxEl.checked); }
      };
    });
  }

  function selectedRanks() {
    return S.sources.map(function (item, i) {
      return Number(item.rank || (i + 1));
    }).filter(function (rank) {
      return S.selected[rank] !== false;
    });
  }

  function renderThread() {
    var box = $('thread');
    box.innerHTML = S.followups.map(function (turn) {
      return '<div class="turn"><div class="turn-q">你：' + esc(turn.question || '') + '</div>' +
        '<div class="turn-a">' + esc(turn.answer || '') + '</div></div>';
    }).join('');
  }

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
            if (buffer.trim()) {
              parseSSE(buffer).forEach(onEvent);
            }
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

  function handleSearchEvent(event) {
    if (event.phase) {
      setStatus(event.msg || '正在研究…');
    }
    if (event.sources) {
      S.sources = event.sources;
      S.selected = {};
      S.sources.forEach(function (item, i) {
        S.selected[Number(item.rank || (i + 1))] = true;
      });
      renderSources();
      var scopeLabel = (event.meta && event.meta.knowledge_label) || S.knowledgeLabel;
      S.knowledgeLabel = scopeLabel;
      var videoCount = S.sources.filter(function (item) {
        return item.kind === 'video';
      }).length;
      setStatus('“' + scopeLabel + '”范围内找到 ' + S.sources.length + ' 个来源' +
        (videoCount ? '（含 ' + videoCount + ' 个视频热点）' : '') + '，正在整理答案…');
    }
    if (event.t) {
      S.answer += event.t;
      answerEl.textContent = S.answer;
      syncActions();
    }
    if (event.notice) {
      setStatus(event.notice);
    }
    if (event.err) {
      setStatus('');
      notice(event.err, true);
      setSearching(false);
      setBusy(false);
    }
    if (event.done) {
      if (event.record_id) { S.recordId = event.record_id; }
      setSearching(false);
      setBusy(false);
      if (S.answer) {
        setStatus('完成 · ' + S.knowledgeLabel + ' · ' + S.sources.length + ' 个来源');
        notice('', false);
      } else if (S.sources.length) {
        setStatus('已找到来源，但还没有生成总结。');
      }
      if (window.TBHistory) { window.TBHistory.reload({ reset: true }); }
    }
  }

  function runSearch() {
    var query = queryEl.value.trim();
    if (query.length < 2) {
      notice('先写下想研究的问题。', true);
      queryEl.focus();
      return;
    }
    if (!S.iqs && !S.attachments.length) {
      notice('服务器还没有配置 ALIYUN_IQS_API_KEY。', true);
      return;
    }
    resetResult(query);
    S.hasRun = true;
    paintStartLabel();
    notice('', false);
    setStatus('正在联网检索资料…');
    setSearching(true);
    setBusy(true);
    var videoPicked = S.video ? selectedVideoPlatforms() : [];
    streamPost('/web-search/api/search', {
      query: query,
      mode: S.mode,
      time_range: 'NoLimit',
      knowledge: S.knowledge,
      video: !!videoPicked.length,
      video_platforms: videoPicked,
      attachments: S.attachments.map(function (item) { return item.id; })
    }, handleSearchEvent).catch(function (err) {
      setSearching(false);
      if (err && err.name === 'AbortError') { setStatus('已停止'); return; }
      notice(err.message || '联网搜索失败', true);
      setStatus('');
      setBusy(false);
    });
  }

  function handleFollowEvent(event) {
    if (event.t) {
      S.answer = S.answer; /* 首轮回答保持不变 */
      if (!S._followAnswer) { S._followAnswer = ''; }
      S._followAnswer += event.t;
      renderThread();
      $('thread').insertAdjacentHTML('beforeend',
        '<div class="turn" id="liveFollow"><div class="turn-q">你：' + esc(S.pendingQuestion) +
        '</div><div class="turn-a">' + esc(S._followAnswer) + '</div></div>');
    }
    if (event.err) {
      notice(event.err, true);
      setBusy(false);
    }
    if (event.done) {
      if (S._followAnswer) {
        S.followups.push({ question: S.pendingQuestion, answer: S._followAnswer, selected: selectedRanks() });
      }
      S._followAnswer = '';
      S.pendingQuestion = '';
      setBusy(false);
      renderThread();
      followInput.value = '';
      if (window.TBHistory) { window.TBHistory.reload(); }
    }
  }

  function askFollowup() {
    var question = followInput.value.trim();
    if (question.length < 2) {
      followInput.focus();
      return;
    }
    if (!S.recordId) {
      notice('这次研究还没有保存成功，暂时不能连续追问。', true);
      return;
    }
    notice('', false);
    S.pendingQuestion = question;
    S._followAnswer = '';
    renderThread();
    $('thread').insertAdjacentHTML('beforeend',
      '<div class="turn" id="liveFollow"><div class="turn-q">你：' + esc(question) +
      '</div><div class="turn-a">正在回答…</div></div>');
    setBusy(true);
    streamPost('/web-search/api/followup', {
      id: S.recordId,
      question: question,
      selected: selectedRanks()
    }, handleFollowEvent).catch(function (err) {
      if (err && err.name === 'AbortError') { return; }
      notice(err.message || '追问失败', true);
      setBusy(false);
    });
  }

  function markdown() {
    var lines = ['# ' + (queryEl.value.trim() || '联网研究'), ''];
    if (S.answer) {
      lines.push('## 研究回答', '', S.answer, '');
    }
    if (S.sources.length) {
      lines.push('## 来源', '');
      S.sources.forEach(function (item, i) {
        var rank = Number(item.rank || (i + 1));
        lines.push(rank + '. ' + (item.url
          ? '[' + (item.title || '来源') + '](' + item.url + ')'
          : (item.title || '本地上传文件')));
        if (item.host) { lines.push('   - 站点：' + item.host); }
        if (item.published_time) { lines.push('   - 发布时间：' + item.published_time); }
      });
      lines.push('');
    }
    if (S.followups.length) {
      lines.push('## 继续追问', '');
      S.followups.forEach(function (turn) {
        lines.push('### ' + (turn.question || ''), '', turn.answer || '', '');
      });
    }
    return lines.join('\n').trim() + '\n';
  }

  function copyAnswer() {
    var text = S.answer || '';
    if (!text) { return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        copyBtn.textContent = '已复制';
        setTimeout(function () { copyBtn.textContent = '复制回答'; }, 1200);
      });
      return;
    }
    var area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(area);
  }

  function exportMarkdown() {
    var blob = new Blob([markdown()], { type: 'text/markdown;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '联网研究-' + new Date().toISOString().slice(0, 10) + '.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function openRecord(id) {
    getJSON('/web-search/api/records/' + encodeURIComponent(id)).then(function (data) {
      var item = data.item || {};
      queryEl.value = item.query || item.title || '';
      setMode(item.mode);
      setKnowledge(item.knowledge || 'general');
      resetResult(item.query || item.title || '研究结果');
      S.recordId = item.id;
      S.answer = item.answer || '';
      answerEl.textContent = S.answer;
      S.sources = item.sources || [];
      S.selected = {};
      S.sources.forEach(function (source, i) {
        S.selected[Number(source.rank || (i + 1))] = true;
      });
      S.followups = item.followups || [];
      S.hasRun = true;
      paintStartLabel();
      S.attachments = [];
      renderAttachments();
      uploadMessage('', false);
      renderSources();
      renderThread();
      syncActions();
      setStatus('已打开历史研究 · ' + shortTime(item.created_at));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function (err) {
      notice(err.message || '打开历史研究失败', true);
    });
  }

  function deleteRecord(id) {
    return fetch('/web-search/api/records/' + encodeURIComponent(id), { method: 'DELETE' })
      .then(function (resp) {
        return resp.json().catch(function () { return {}; }).then(function (data) {
          if (!resp.ok || !data.ok) { throw new Error(apiError(data, '删除失败')); }
          if (String(S.recordId) === String(id)) {
            S.recordId = null;
          }
          return data;
        });
      });
  }

  function bind() {
    Array.prototype.forEach.call(document.querySelectorAll('#modeSeg button'), function (button) {
      button.onclick = function () { setMode(button.getAttribute('data-mode')); };
    });
    knowledgeScope.onchange = function () {
      setKnowledge(knowledgeScope.value);
      if (S.hasRun && queryEl.value.trim()) {
        setStatus('资料范围已切换为“' + S.knowledgeLabel + '”，点击重新匹配生效。');
      }
    };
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
        if (S.video && !selectedVideoPlatforms().length) {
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
    if (queryShell) {
      ['dragenter', 'dragover'].forEach(function (name) {
        queryShell.addEventListener(name, function (event) {
          event.preventDefault();
          event.stopPropagation();
          if (!S.busy) { queryShell.classList.add('dragging'); }
        });
      });
      ['dragleave', 'drop'].forEach(function (name) {
        queryShell.addEventListener(name, function (event) {
          event.preventDefault();
          event.stopPropagation();
          queryShell.classList.remove('dragging');
        });
      });
      queryShell.addEventListener('drop', function (event) {
        uploadFiles(event.dataTransfer && event.dataTransfer.files);
      });
    }
    if (window.TBASR) {
      window.TBASR.bind(voiceBtn, {
        onText: function (text) {
          var current = queryEl.value.trim();
          queryEl.value = (current ? current + '\n' : '') + String(text || '').trim();
          queryEl.focus();
        },
        onError: function (msg) { notice(msg, true); },
        maxSeconds: 60
      });
    } else {
      voiceBtn.hidden = true;
    }
    startBtn.onclick = runSearch;
    stopBtn.onclick = function () {
      if (S.ctrl) { try { S.ctrl.abort(); } catch (e) {} }
      setSearching(false);
      setBusy(false);
      setStatus('已停止');
    };
    queryEl.onkeydown = function (event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Enter' || event.shiftKey) return;
      event.preventDefault();
      runSearch();
    };
    followBtn.onclick = askFollowup;
    followInput.onkeydown = function (event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Enter') return;
      event.preventDefault();
      askFollowup();
    };
    copyBtn.onclick = copyAnswer;
    exportBtn.onclick = exportMarkdown;
    if (window.TBVoice && window.TBVoice.attach) {
      window.TBVoice.attach(speakBtn, function () { return S.answer || ''; });
    } else {
      speakBtn.hidden = true;
    }
  }

  function initHistory() {
    if (!window.TBHistory) { return; }
    window.TBHistory.init({
      url: '/web-search/api/records',
      confirmDel: '删掉这条研究记录？',
      isActive: function (id) { return String(id) === String(S.recordId); },
      title: function (item) { return item.title || item.query || '未命名研究'; },
      meta: function (item) {
        return [
          item.knowledge_label || '综合网络',
          modeLabel(item.mode),
          item.source_count ? item.source_count + ' 个来源' : '',
          item.attachment_count ? item.attachment_count + ' 个附件' : '',
          item.followup_count ? item.followup_count + ' 次追问' : '',
          shortTime(item.created_at)
        ].filter(Boolean).join(' · ');
      },
      snippet: function (item, q) {
        return window.TBHistory.snippetFrom([item.query || '', item.answer_preview || ''], q);
      },
      empty: {
        none: '还没有研究记录。上面发起一次搜索，结果会保存在服务器。',
        noHit: '没有包含「{q}」的研究记录。'
      },
      open: openRecord,
      del: deleteRecord
    });
  }

  function init() {
    bind();
    syncStick();
    window.addEventListener('resize', syncStick);
    initHistory();
    var prefill = '';
    var recordId = 0;
    try {
      var params = new URLSearchParams(location.search);
      prefill = params.get('q') || '';
      recordId = Number(params.get('r') || 0);
    } catch (e) {}
    if (recordId > 0) {
      openRecord(recordId);
    } else if (prefill) {
      queryEl.value = prefill.slice(0, 500);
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
      if (!S.iqs) {
        if (S.videoReady) {
          setServiceState('ready', 'VIDEO ONLY', '网页检索未配置；视频热点可用');
          notice('网页检索还没配置 ALIYUN_IQS_API_KEY，这次只能查视频平台热点。', false);
        } else {
          setServiceState('missing', 'IQS SETUP', '联网搜索 Key 未配置');
          notice('联网搜索还没有配置 ALIYUN_IQS_API_KEY。填好配置并重启服务后即可使用。', true);
        }
      } else if (!S.ai) {
        setServiceState('ready', 'IQS READY', '联网搜索已连接；总结模型未配置');
        notice('可以搜索来源，但还没有配置 DEEPSEEK_API_KEY，暂时不会生成总结。', false);
      } else {
        setServiceState('ready', 'IQS READY', '联网搜索与总结模型均已配置');
      }
    }).catch(function (err) {
      setServiceState('missing', 'IQS OFFLINE', '无法读取联网搜索服务状态');
      notice(err.message || '读取服务状态失败', true);
    });
  }

  init();
})();
