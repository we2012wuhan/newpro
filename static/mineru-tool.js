/* MinerU 文档解析页面脚本：上传 -> 服务端代理调用 MinerU API -> 轮询 -> Markdown 预览/复制/下载。
 * 所有动态文本只用 DOM API / textContent 插入，不拼 HTML 字符串。
 * 纯函数核心（校验 / 状态文案 / Markdown 解析）导出为 window.TBMineruCore，便于 Node 测试。 */
(function () {
  'use strict';

  var DEFAULT_LIMITS = { agentMb: 10, agentPages: 20, standardMb: 200, standardPages: 200 };
  var DEFAULT_MODELS = [
    { value: 'vlm', label: 'vlm（推荐，精度更高）' },
    { value: 'pipeline', label: 'pipeline（通用，速度快）' }
  ];
  var DEFAULT_LANGS = [
    { value: 'ch', label: '中英文（默认）' },
    { value: 'en', label: '英文' },
    { value: 'japan', label: '日文' },
    { value: 'korean', label: '韩文' }
  ];
  var DEFAULT_EXTS = {
    agent: ['.pdf', '.png', '.jpg', '.jpeg', '.jp2', '.webp', '.gif', '.bmp', '.docx', '.pptx', '.xlsx'],
    standard: ['.pdf', '.png', '.jpg', '.jpeg', '.jp2', '.webp', '.gif', '.bmp',
               '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.html', '.htm']
  };
  var STATE_LABELS = {
    'waiting-file': '等待文件上传',
    'uploading': '文件上传中',
    'pending': '排队中',
    'running': '解析中',
    'converting': '格式转换中',
    'done': '解析完成',
    'failed': '解析失败'
  };
  var OPTS_KEY = 'tb_mineru_opts_v1';
  var JOB_KEY = 'tb_mineru_job_v1';
  var MAX_PREVIEW_CHARS = 300000;
  var POLL_MS = 3000;

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) { return n + ' B'; }
    if (n < 1024 * 1024) { return (n / 1024).toFixed(1).replace(/\.0$/, '') + ' KB'; }
    if (n < 1024 * 1024 * 1024) { return (n / 1048576).toFixed(1).replace(/\.0$/, '') + ' MB'; }
    return (n / 1073741824).toFixed(2).replace(/\.?0+$/, '') + ' GB';
  }

  function getExt(name) {
    var s = String(name || '');
    var i = s.lastIndexOf('.');
    if (i < 0) { return ''; }
    return s.slice(i).toLowerCase();
  }

  function validateFile(name, size, mode, opts) {
    opts = opts || {};
    var limits = opts.limits || DEFAULT_LIMITS;
    var exts = opts.extensions || DEFAULT_EXTS;
    var allowed = mode === 'standard' ? exts.standard : exts.agent;
    var label = mode === 'standard' ? '精准解析' : '轻量解析';
    var ext = getExt(name);
    if (!ext) {
      return { ok: false, message: '文件没有后缀名，无法判断类型，请改成带正确后缀的文件名。' };
    }
    if (allowed.indexOf(ext) < 0) {
      return {
        ok: false,
        message: label + '不支持 ' + ext + ' 文件；支持：' + allowed.join('、')
      };
    }
    size = Number(size) || 0;
    if (size <= 0) {
      return { ok: false, message: '文件是空的，请换一个有效文件。' };
    }
    var maxMb = mode === 'standard' ? Number(limits.standardMb) || 200 : Number(limits.agentMb) || 10;
    if (size > maxMb * 1024 * 1024) {
      return {
        ok: false,
        message: label + '单个文件不能超过 ' + maxMb + ' MB，当前文件约 ' + formatBytes(size) + '。'
      };
    }
    return { ok: true, message: '' };
  }

  function validatePageRange(mode, raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) { return { ok: true, message: '' }; }
    if (s.length > 80) {
      return { ok: false, message: '页码范围太长（最多 80 个字符）。' };
    }
    if (mode !== 'standard') {
      if (!/^\d{1,4}(?:-\d{1,4})?$/.test(s)) {
        return {
          ok: false,
          message: '轻量解析的页码范围只支持「起始页-结束页」或单个页码，例如 1-10 或 5（不支持逗号分隔）。'
        };
      }
      return { ok: true, message: '' };
    }
    if (!/^\d{1,4}(?:--?\d{1,4})?(?:,\d{1,4}(?:--?\d{1,4})?)*$/.test(s) || s.split(',').length > 50) {
      return { ok: false, message: '页码范围格式不对，例如 1-20、2,4-6、2--2（留空表示全部）。' };
    }
    return { ok: true, message: '' };
  }

  function stateLabel(state) {
    return STATE_LABELS[String(state || '')] || '';
  }

  function safeUrl(url) {
    var s = String(url || '').trim();
    if (!s) { return ''; }
    if (/^https?:\/\/[^\s<>"']+$/i.test(s)) { return s; }
    if (/^mailto:[^\s<>"']+$/i.test(s)) { return s; }
    return '';
  }

  function formatElapsed(ms) {
    var sec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (sec < 60) { return sec + ' 秒'; }
    var min = Math.floor(sec / 60);
    var rest = sec % 60;
    if (min < 60) { return min + ' 分 ' + rest + ' 秒'; }
    return Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分';
  }

  // ---------------- 极简 Markdown 解析（纯函数，便于测试） ----------------
  function parseInline(text) {
    var s = String(text == null ? '' : text);
    var out = [];
    var i = 0;
    function pushText(t) { if (t) { out.push({ type: 'text', text: t }); } }
    while (i < s.length) {
      var ch = s.charAt(i);
      if (ch === '\\' && i + 1 < s.length && '\\`*_{}[]()#+-.!~|'.indexOf(s.charAt(i + 1)) >= 0) {
        pushText(s.charAt(i + 1));
        i += 2;
        continue;
      }
      if (ch === '`') {
        var cm = /^(`+)([\s\S]*?)\1/.exec(s.slice(i));
        if (cm) {
          var code = cm[2];
          if (code.length > 2 && code.charAt(0) === ' ' && code.charAt(code.length - 1) === ' ') {
            code = code.slice(1, -1);
          }
          out.push({ type: 'code', text: code });
          i += cm[0].length;
          continue;
        }
      }
      if (ch === '!' && s.charAt(i + 1) === '[') {
        var im = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(s.slice(i));
        if (im) {
          out.push({ type: 'image', alt: im[1], src: im[2] });
          i += im[0].length;
          continue;
        }
      }
      if (ch === '[') {
        var lm = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(s.slice(i));
        if (lm) {
          out.push({ type: 'link', text: lm[1], url: lm[2] });
          i += lm[0].length;
          continue;
        }
      }
      if (ch === '*' && s.charAt(i + 1) === '*') {
        var sm = /^\*\*([\s\S]+?)\*\*/.exec(s.slice(i));
        if (sm) {
          out.push({ type: 'strong', text: sm[1] });
          i += sm[0].length;
          continue;
        }
      }
      if (ch === '_' && s.charAt(i + 1) === '_') {
        var um = /^__([\s\S]+?)__/.exec(s.slice(i));
        if (um) {
          out.push({ type: 'strong', text: um[1] });
          i += um[0].length;
          continue;
        }
      }
      if (ch === '~' && s.charAt(i + 1) === '~') {
        var dm = /^~~([\s\S]+?)~~/.exec(s.slice(i));
        if (dm) {
          out.push({ type: 'del', text: dm[1] });
          i += dm[0].length;
          continue;
        }
      }
      if (ch === '*') {
        var em = /^\*([^*\n]+?)\*/.exec(s.slice(i));
        if (em) {
          out.push({ type: 'em', text: em[1] });
          i += em[0].length;
          continue;
        }
      }
      if (ch === '_') {
        var em2 = /^_([^_\n]+?)_/.exec(s.slice(i));
        if (em2) {
          out.push({ type: 'em', text: em2[1] });
          i += em2[0].length;
          continue;
        }
      }
      var j = i + 1;
      while (j < s.length && '\\`![*_~'.indexOf(s.charAt(j)) < 0) { j++; }
      pushText(s.slice(i, j));
      i = j;
    }
    return out;
  }

  function splitTableRow(line) {
    var s = String(line || '').trim();
    if (s.charAt(0) === '|') { s = s.slice(1); }
    if (s.charAt(s.length - 1) === '|') { s = s.slice(0, -1); }
    return s.split('|').map(function (cell) { return cell.trim(); });
  }

  function isTableSep(line) {
    var s = String(line || '').trim();
    if (s.indexOf('|') < 0) { return false; }
    return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(s);
  }

  function isListLine(line) {
    return /^(\s*)([-*+]|\d+[.)])\s+/.test(line);
  }

  function parseBlocks(md) {
    var text = String(md == null ? '' : md).replace(/\r\n?/g, '\n').replace(/^﻿/, '');
    var lines = text.split('\n');
    var blocks = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }

      var fence = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)/.exec(line);
      if (fence) {
        var mark = fence[1];
        var closeRe = new RegExp('^\\s*' + mark.charAt(0) + '{' + mark.length + ',}\\s*$');
        var codeLines = [];
        i++;
        while (i < lines.length && !closeRe.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) { i++; }
        blocks.push({ type: 'code', lang: fence[2] || '', text: codeLines.join('\n') });
        continue;
      }

      var hm = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (hm) {
        blocks.push({ type: 'heading', level: hm[1].length, text: hm[2].trim() });
        i++;
        continue;
      }

      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        blocks.push({ type: 'hr' });
        i++;
        continue;
      }

      if (/^\s*>/.test(line)) {
        var qLines = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          qLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        blocks.push({ type: 'quote', text: qLines.join('\n') });
        continue;
      }

      if (line.indexOf('|') >= 0 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        var header = splitTableRow(line);
        var rows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0 &&
               !/^\s*(`{3,}|~{3,})/.test(lines[i])) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        blocks.push({ type: 'table', header: header, rows: rows });
        continue;
      }

      var lm = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (lm) {
        var ordered = /\d/.test(lm[2]);
        var items = [];
        while (i < lines.length) {
          var m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
          if (m && (/\d/.test(m[2])) === ordered) {
            items.push(m[3]);
            i++;
            continue;
          }
          if (items.length && lines[i].trim() && /^\s+/.test(lines[i]) && !m) {
            items[items.length - 1] += '\n' + lines[i].trim();
            i++;
            continue;
          }
          break;
        }
        blocks.push({ type: ordered ? 'ol' : 'ul', items: items });
        continue;
      }

      var pLines = [line];
      i++;
      while (i < lines.length && lines[i].trim()) {
        var nl = lines[i];
        if (/^(#{1,6})\s+/.test(nl) || /^\s*(`{3,}|~{3,})/.test(nl) ||
            /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(nl) || /^\s*>/.test(nl) || isListLine(nl)) {
          break;
        }
        if (nl.indexOf('|') >= 0 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
          break;
        }
        pLines.push(nl);
        i++;
      }
      blocks.push({ type: 'para', text: pLines.join('\n') });
    }
    return blocks;
  }

  var Core = {
    formatBytes: formatBytes,
    getExt: getExt,
    validateFile: validateFile,
    validatePageRange: validatePageRange,
    stateLabel: stateLabel,
    safeUrl: safeUrl,
    formatElapsed: formatElapsed,
    parseInline: parseInline,
    parseBlocks: parseBlocks
  };
  if (typeof window !== 'undefined') { window.TBMineruCore = Core; }
  if (typeof module !== 'undefined' && module.exports) { module.exports = Core; }

  // ---------------- 渲染（只用 DOM API / textContent） ----------------
  function clearNode(node) {
    while (node.firstChild) { node.removeChild(node.firstChild); }
  }

  function appendInlineTokens(doc, parent, tokens, depth) {
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (t.type === 'code') {
        var code = doc.createElement('code');
        code.textContent = t.text;
        parent.appendChild(code);
      } else if (t.type === 'strong' || t.type === 'em' || t.type === 'del') {
        var tag = t.type === 'strong' ? 'strong' : (t.type === 'em' ? 'em' : 'del');
        var node = doc.createElement(tag);
        if (depth < 4) {
          appendInlineTokens(doc, node, parseInline(t.text), depth + 1);
        } else {
          node.textContent = t.text;
        }
        parent.appendChild(node);
      } else if (t.type === 'link') {
        var url = safeUrl(t.url);
        if (url) {
          var a = doc.createElement('a');
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = t.text;
          parent.appendChild(a);
        } else {
          parent.appendChild(doc.createTextNode(t.text));
        }
      } else if (t.type === 'image') {
        var chip = doc.createElement('span');
        chip.className = 'md-img';
        chip.title = t.src;
        var base = String(t.src || '').split('/').pop();
        chip.textContent = '🖼 ' + (t.alt || base || '图片');
        parent.appendChild(chip);
      } else {
        parent.appendChild(doc.createTextNode(t.text));
      }
    }
  }

  function fillInline(doc, parent, text) {
    appendInlineTokens(doc, parent, parseInline(text), 0);
  }

  function renderBlocks(container, md) {
    var doc = container.ownerDocument || document;
    clearNode(container);
    var blocks = parseBlocks(md);
    if (!blocks.length) {
      var empty = doc.createElement('p');
      empty.className = 'md-empty';
      empty.textContent = '解析结果为空。';
      container.appendChild(empty);
      return;
    }
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.type === 'heading') {
        var h = doc.createElement('h' + b.level);
        fillInline(doc, h, b.text);
        container.appendChild(h);
      } else if (b.type === 'code') {
        var pre = doc.createElement('pre');
        var code = doc.createElement('code');
        if (b.lang) { code.setAttribute('data-lang', b.lang); }
        code.textContent = b.text;
        pre.appendChild(code);
        container.appendChild(pre);
      } else if (b.type === 'ul' || b.type === 'ol') {
        var list = doc.createElement(b.type);
        for (var j = 0; j < b.items.length; j++) {
          var li = doc.createElement('li');
          fillInline(doc, li, b.items[j]);
          list.appendChild(li);
        }
        container.appendChild(list);
      } else if (b.type === 'table') {
        var wrap = doc.createElement('div');
        wrap.className = 'md-table-wrap';
        var table = doc.createElement('table');
        var thead = doc.createElement('thead');
        var tr = doc.createElement('tr');
        for (var k = 0; k < b.header.length; k++) {
          var th = doc.createElement('th');
          fillInline(doc, th, b.header[k]);
          tr.appendChild(th);
        }
        thead.appendChild(tr);
        table.appendChild(thead);
        var tbody = doc.createElement('tbody');
        for (var r = 0; r < b.rows.length; r++) {
          var row = doc.createElement('tr');
          for (var c = 0; c < b.header.length; c++) {
            var td = doc.createElement('td');
            fillInline(doc, td, b.rows[r][c] || '');
            row.appendChild(td);
          }
          tbody.appendChild(row);
        }
        table.appendChild(tbody);
        wrap.appendChild(table);
        container.appendChild(wrap);
      } else if (b.type === 'quote') {
        var quote = doc.createElement('blockquote');
        fillInline(doc, quote, b.text);
        container.appendChild(quote);
      } else if (b.type === 'hr') {
        container.appendChild(doc.createElement('hr'));
      } else {
        var p = doc.createElement('p');
        fillInline(doc, p, b.text);
        container.appendChild(p);
      }
    }
  }

  // ---------------- 页面交互 ----------------
  Core.renderBlocks = renderBlocks;
  if (typeof document === 'undefined' || !document.getElementById('modeTabs')) { return; }

  function initPage() {
    function $(id) { return document.getElementById(id); }

    var el = {
      tabs: $('modeTabs'),
      tabBtns: Array.prototype.slice.call(document.querySelectorAll('#modeTabs .tab')),
      svc: $('svcStatus'),
      title: $('modeTitle'),
      desc: $('modeDesc'),
      tokenWarn: $('tokenWarn'),
      dropZone: $('dropZone'),
      dropMain: $('dropMain'),
      dropSub: $('dropSub'),
      fileInput: $('fileInput'),
      fileInfo: $('fileInfo'),
      fileName: $('fileName'),
      fileMeta: $('fileMeta'),
      btnPickFile: $('btnPickFile'),
      btnClearFile: $('btnClearFile'),
      optModel: $('optModel'),
      modelSel: $('modelSel'),
      langSel: $('langSel'),
      pageRange: $('pageRange'),
      optOcr: $('optOcr'),
      optFormula: $('optFormula'),
      optTable: $('optTable'),
      btnParse: $('btnParse'),
      btnStopWait: $('btnStopWait'),
      status: $('status'),
      errBox: $('errBox'),
      errText: $('errText'),
      btnRetryResult: $('btnRetryResult'),
      progressBox: $('progressBox'),
      progText: $('progText'),
      progTime: $('progTime'),
      progBar: $('progBar'),
      progFill: $('progFill'),
      progDetail: $('progDetail'),
      resultBox: $('resultBox'),
      resultMeta: $('resultMeta'),
      viewSeg: $('viewSeg'),
      mdPreview: $('mdPreview'),
      mdRaw: $('mdRaw'),
      btnCopy: $('btnCopy'),
      btnDownload: $('btnDownload'),
      btnZip: $('btnZip'),
      btnNew: $('btnNew')
    };

    var state = {
      mode: 'agent',
      model: 'vlm',
      language: 'ch',
      savedLanguage: '',
      ocr: false,
      formula: true,
      table: true,
      limits: Object.assign({}, DEFAULT_LIMITS),
      extensions: {
        agent: DEFAULT_EXTS.agent.slice(),
        standard: DEFAULT_EXTS.standard.slice()
      },
      languages: DEFAULT_LANGS.slice(),
      models: DEFAULT_MODELS.slice(),
      token: false,
      statusLoaded: false,
      statusFailed: false,
      file: null,
      submitting: false,
      polling: false,
      fetchingResult: false,
      job: null,
      result: { markdown: '', zipUrl: '', fileName: '' },
      resultView: 'preview',
      pollFailures: 0,
      startedAt: 0,
      timer: 0,
      pollTimer: 0,
      resultTimer: 0,
      abort: null
    };

    function isActive() {
      return state.submitting || state.polling || state.fetchingResult;
    }

    function setStatus(msg) {
      el.status.textContent = msg || '';
    }

    function errShow(msg, retryResult) {
      el.errText.textContent = msg || '出错了';
      el.btnRetryResult.hidden = !retryResult;
      el.errBox.hidden = false;
    }

    function errHide() {
      el.errText.textContent = '';
      el.btnRetryResult.hidden = true;
      el.errBox.hidden = true;
    }

    function showProgress() { el.progressBox.hidden = false; }

    function hideProgress() { el.progressBox.hidden = true; }

    function setProgress(mainText, percent, detail) {
      el.progText.textContent = mainText || '';
      var indet = !(percent >= 0);
      el.progBar.classList.toggle('is-indet', indet);
      el.progFill.style.width = indet ? '' : Math.min(100, Math.max(0, percent)) + '%';
      el.progDetail.textContent = detail || '';
    }

    function updateElapsed() {
      if (state.startedAt) {
        el.progTime.textContent = '已等待 ' + formatElapsed(Date.now() - state.startedAt);
      } else {
        el.progTime.textContent = '';
      }
    }

    function startTimer() {
      stopTimer();
      updateElapsed();
      state.timer = setInterval(updateElapsed, 1000);
    }

    function stopTimer() {
      if (state.timer) { clearInterval(state.timer); state.timer = 0; }
      el.progTime.textContent = '';
    }

    function stopPollTimer() {
      if (state.pollTimer) { clearTimeout(state.pollTimer); state.pollTimer = 0; }
    }

    function clearResultTimer() {
      if (state.resultTimer) { clearTimeout(state.resultTimer); state.resultTimer = 0; }
    }

    function saveOpts() {
      try {
        localStorage.setItem(OPTS_KEY, JSON.stringify({
          mode: state.mode,
          model: state.model,
          language: state.language,
          ocr: state.ocr,
          formula: state.formula,
          table: state.table
        }));
      } catch (e) {}
    }

    function loadOpts() {
      try {
        var raw = localStorage.getItem(OPTS_KEY);
        if (!raw) { return; }
        var o = JSON.parse(raw);
        if (!o || typeof o !== 'object') { return; }
        if (o.mode === 'agent' || o.mode === 'standard') { state.mode = o.mode; }
        if (typeof o.model === 'string' && o.model) { state.model = o.model; }
        if (typeof o.language === 'string' && o.language) {
          state.language = o.language;
          state.savedLanguage = o.language;
        }
        if (typeof o.ocr === 'boolean') { state.ocr = o.ocr; }
        if (typeof o.formula === 'boolean') { state.formula = o.formula; }
        if (typeof o.table === 'boolean') { state.table = o.table; }
      } catch (e) {}
    }

    function saveJob(job) {
      try { localStorage.setItem(JOB_KEY, JSON.stringify(job)); } catch (e) {}
    }

    function clearSavedJob() {
      try { localStorage.removeItem(JOB_KEY); } catch (e) {}
    }

    function loadSavedJob() {
      try {
        var raw = localStorage.getItem(JOB_KEY);
        if (!raw) { return null; }
        var j = JSON.parse(raw);
        if (!j || (j.kind !== 'agent' && j.kind !== 'batch') ||
            !/^[A-Za-z0-9_-]{4,80}$/.test(String(j.id || ''))) {
          localStorage.removeItem(JOB_KEY);
          return null;
        }
        if (j.submittedAt && Date.now() - j.submittedAt > 24 * 3600 * 1000) {
          localStorage.removeItem(JOB_KEY);
          return null;
        }
        return j;
      } catch (e) { return null; }
    }

    function populateSelect(sel, items, value) {
      clearNode(sel);
      for (var i = 0; i < items.length; i++) {
        var opt = document.createElement('option');
        opt.value = items[i].value;
        opt.textContent = items[i].label;
        sel.appendChild(opt);
      }
      var exists = items.some(function (it) { return it.value === value; });
      sel.value = exists ? value : (items[0] ? items[0].value : '');
      return sel.value;
    }

    function applyStatusToUI() {
      if (state.statusLoaded) {
        if (state.token) {
          el.svc.textContent = '精准解析：Token 已配置';
          el.svc.className = 'svc ok';
        } else {
          el.svc.textContent = '精准解析：未配置 Token（仅轻量解析可用）';
          el.svc.className = 'svc warn';
        }
      } else if (state.statusFailed) {
        el.svc.textContent = '读取服务配置失败，使用默认限制';
        el.svc.className = 'svc warn';
      }
      state.model = populateSelect(el.modelSel, state.models, state.model);
      var wantLang = state.savedLanguage || state.language;
      state.language = populateSelect(el.langSel, state.languages, wantLang);
      state.savedLanguage = '';
      el.optOcr.checked = state.ocr;
      el.optFormula.checked = state.formula;
      el.optTable.checked = state.table;
      applyModeUI();
    }

    function extsLabel(list) {
      return list.map(function (e) { return e.replace(/^\./, '').toUpperCase(); }).join('、');
    }

    function applyModeUI() {
      for (var i = 0; i < el.tabBtns.length; i++) {
        var on = el.tabBtns[i].getAttribute('data-mode') === state.mode;
        el.tabBtns[i].classList.toggle('is-on', on);
        el.tabBtns[i].setAttribute('aria-selected', on ? 'true' : 'false');
      }
      var lim = state.limits;
      if (state.mode === 'standard') {
        el.title.textContent = '精准解析（需 Token）';
        var tokenText = state.statusLoaded ? (state.token ? '当前服务端已配置' : '当前服务端尚未配置') : '服务端配置状态未知';
        el.desc.textContent = '走 MinerU 精准解析 API（' + tokenText + ' MINERU_API_KEY）。' +
          '单个文件不超过 ' + lim.standardMb + ' MB、最多 ' + lim.standardPages + ' 页，' +
          '可选 vlm / pipeline 模型；结果可下载完整 ZIP（含图片与结构化 JSON）。';
        el.dropSub.textContent = '支持 ' + extsLabel(state.extensions.standard) +
          '；单个文件不超过 ' + lim.standardMb + ' MB、最多 ' + lim.standardPages + ' 页';
        el.pageRange.placeholder = '如 1-20、2,4-6（留空=全部）';
        el.optModel.hidden = false;
      } else {
        el.title.textContent = '轻量解析（免 Token）';
        el.desc.textContent = '上传一个文件，由 MinerU 云端接口解析成 Markdown。轻量解析无需 Token、按 IP 限频，' +
          '单个文件不超过 ' + lim.agentMb + ' MB、最多 ' + lim.agentPages + ' 页，只输出 Markdown。';
        el.dropSub.textContent = '支持 ' + extsLabel(state.extensions.agent) +
          '；单个文件不超过 ' + lim.agentMb + ' MB、最多 ' + lim.agentPages + ' 页';
        el.pageRange.placeholder = '如 1-10 或 5（留空=全部）';
        el.optModel.hidden = true;
      }
      el.fileInput.accept = state.extensions[state.mode].join(',');
      el.tokenWarn.hidden = !(state.mode === 'standard' && state.statusLoaded && !state.token);
      updateActiveUI();
    }

    function updateActiveUI() {
      var active = isActive();
      for (var i = 0; i < el.tabBtns.length; i++) { el.tabBtns[i].disabled = active; }
      el.modelSel.disabled = active;
      el.langSel.disabled = active;
      el.pageRange.disabled = active;
      el.optOcr.disabled = active;
      el.optFormula.disabled = active;
      el.optTable.disabled = active;
      el.btnPickFile.disabled = active;
      el.btnClearFile.disabled = active;
      el.btnParse.disabled = active || !state.file;
      if (state.submitting) {
        el.btnParse.textContent = '正在上传…';
      } else if (state.polling || state.fetchingResult) {
        el.btnParse.textContent = '解析中…';
      } else {
        el.btnParse.textContent = '开始解析';
      }
      el.btnStopWait.hidden = !active;
      el.dropZone.classList.toggle('is-disabled', active);
      el.dropZone.setAttribute('aria-disabled', active ? 'true' : 'false');
    }

    function showFileCard() {
      if (!state.file) {
        el.dropZone.hidden = false;
        el.fileInfo.hidden = true;
        el.fileName.textContent = '';
        el.fileMeta.textContent = '';
        return;
      }
      el.dropZone.hidden = true;
      el.fileInfo.hidden = false;
      el.fileName.textContent = state.file.name;
      el.fileMeta.textContent = formatBytes(state.file.size) + ' · ' +
        (getExt(state.file.name) ? getExt(state.file.name).slice(1).toUpperCase() : '未知类型');
    }

    function clearFile() {
      state.file = null;
      try { el.fileInput.value = ''; } catch (e) {}
      showFileCard();
      updateActiveUI();
    }

    function pickFile(file) {
      if (!file || isActive()) { return; }
      var v = validateFile(file.name, file.size, state.mode, {
        limits: state.limits, extensions: state.extensions
      });
      if (!v.ok) {
        errShow(v.message);
        return;
      }
      errHide();
      setStatus('');
      state.file = file;
      showFileCard();
      updateActiveUI();
    }

    function setMode(mode) {
      if (isActive() || (mode !== 'agent' && mode !== 'standard')) { return; }
      if (state.mode === mode) { return; }
      state.mode = mode;
      saveOpts();
      if (state.file) {
        var v = validateFile(state.file.name, state.file.size, state.mode, {
          limits: state.limits, extensions: state.extensions
        });
        if (!v.ok) {
          var oldName = state.file.name;
          clearFile();
          setStatus('当前文件 ' + oldName + ' 不适用于该模式，已移除：' + v.message);
        }
      }
      errHide();
      setStatus('');
      applyModeUI();
    }

    function hideResult() {
      el.resultBox.hidden = true;
      state.result = { markdown: '', zipUrl: '', fileName: '' };
      el.mdRaw.textContent = '';
      clearNode(el.mdPreview);
      el.btnZip.hidden = true;
      el.btnZip.removeAttribute('href');
    }

    function setResultView(view) {
      state.resultView = view === 'raw' ? 'raw' : 'preview';
      var btns = el.viewSeg.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle('on', btns[i].getAttribute('data-view') === state.resultView);
      }
      el.mdPreview.hidden = state.resultView !== 'preview';
      el.mdRaw.hidden = state.resultView !== 'raw';
    }

    function renderResult() {
      var md = state.result.markdown || '';
      var meta = state.result.fileName || '';
      meta += ' · ' + md.length + ' 字符';
      if (state.result.zipUrl) { meta += ' · 含完整 ZIP'; }
      el.resultMeta.textContent = meta;
      el.mdRaw.textContent = md;
      clearNode(el.mdPreview);
      if (md.length > MAX_PREVIEW_CHARS) {
        var p = document.createElement('p');
        p.className = 'md-empty';
        p.textContent = '内容较长（' + md.length + ' 字符），图形预览已省略；请切到「Markdown」查看全文，或直接复制 / 下载。';
        el.mdPreview.appendChild(p);
        setResultView('raw');
      } else {
        renderBlocks(el.mdPreview, md);
        setResultView('preview');
      }
      if (state.result.zipUrl && /^https?:\/\//i.test(state.result.zipUrl)) {
        el.btnZip.href = state.result.zipUrl;
        el.btnZip.hidden = false;
      } else {
        el.btnZip.hidden = true;
        el.btnZip.removeAttribute('href');
      }
      el.resultBox.hidden = false;
    }

    function parseResponse(resp) {
      return resp.text().then(function (txt) {
        var body = null;
        try { body = JSON.parse(txt); } catch (e) {}
        return { status: resp.status, body: body };
      });
    }

    function finishWithError(msg, retryResult) {
      stopPollTimer();
      clearResultTimer();
      stopTimer();
      if (state.abort) {
        var ctrl = state.abort;
        state.abort = null;
        try { ctrl.abort(); } catch (e) {}
      }
      state.submitting = false;
      state.polling = false;
      state.fetchingResult = false;
      hideProgress();
      var keepJob = !!(retryResult && state.job);
      if (!keepJob) {
        clearSavedJob();
        state.job = null;
        state.startedAt = 0;
      }
      errShow(msg, keepJob);
      updateActiveUI();
    }

    function schedulePoll(delay) {
      stopPollTimer();
      state.pollTimer = setTimeout(pollOnce, delay);
    }

    function pollFailed(msg) {
      state.pollFailures += 1;
      if (state.pollFailures >= 5) {
        finishWithError('查询解析进度失败：' + msg);
        return;
      }
      setProgress('查询状态失败，稍后自动重试…', -1,
        msg + '（第 ' + state.pollFailures + ' 次失败，任务仍可能在云端继续）');
      schedulePoll(4000);
    }

    function pollOnce() {
      var job = state.job;
      if (!job || !state.polling) { return; }
      fetch('/mineru/api/tasks/' + job.kind + '/' + encodeURIComponent(job.id), { cache: 'no-store' })
        .then(parseResponse)
        .then(function (res) {
          if (!state.job || state.job.id !== job.id || !state.polling) { return; }
          var body = res.body;
          if (res.status === 200 && body && body.ok) {
            state.pollFailures = 0;
            if (body.state === 'failed') {
              finishWithError(body.error || 'MinerU 解析失败');
              return;
            }
            if (body.state === 'done') {
              stopPollTimer();
              setProgress('解析完成，正在获取结果…', -1, '');
              fetchResult(job, 0);
              return;
            }
            var label = body.label || stateLabel(body.state) || '处理中';
            var pct = -1;
            var detail = '';
            if (body.progress && body.progress.total > 0) {
              pct = Math.max(0, Math.min(100,
                Math.round(body.progress.extracted / body.progress.total * 100)));
              detail = '已解析 ' + body.progress.extracted + ' / ' + body.progress.total + ' 页';
            } else if (body.state === 'pending') {
              detail = 'MinerU 云端排队中，通常几秒到几分钟，请稍候。';
            } else if (body.state === 'waiting-file' || body.state === 'uploading') {
              detail = '正在等待 MinerU 接收文件…';
            } else {
              detail = '解析在 MinerU 云端进行，可以离开页面，稍后回到本页会自动继续查看。';
            }
            setProgress(label + '…', pct, detail);
            schedulePoll(POLL_MS);
            return;
          }
          var msg = (body && body.message) || ('服务返回 HTTP ' + res.status);
          if (res.status === 400 || res.status === 401 || res.status === 404 ||
              res.status === 409 || res.status === 413) {
            finishWithError(msg);
            return;
          }
          pollFailed(msg);
        })
        .catch(function () {
          if (!state.job || state.job.id !== job.id || !state.polling) { return; }
          pollFailed('无法连接工具箱服务');
        });
    }

    function beginPoll() {
      if (!state.job) { return; }
      state.polling = true;
      state.pollFailures = 0;
      updateActiveUI();
      schedulePoll(POLL_MS);
    }

    function scheduleResultRetry(job, attempt, msg) {
      clearResultTimer();
      setProgress('获取结果失败，正在重试…', -1, msg);
      state.resultTimer = setTimeout(function () {
        state.resultTimer = 0;
        if (!state.job || state.job.id !== job.id || !state.fetchingResult) { return; }
        fetchResult(job, attempt + 1);
      }, 2200);
    }

    function fetchResult(job, attempt) {
      if (!job || !state.job || state.job.id !== job.id) { return; }
      attempt = attempt || 0;
      state.polling = false;
      state.fetchingResult = true;
      stopPollTimer();
      updateActiveUI();
      setProgress('正在获取解析结果…', -1,
        job.kind === 'batch' ? '正在从结果压缩包中提取 full.md…' : '正在下载 Markdown 文件…');
      fetch('/mineru/api/tasks/' + job.kind + '/' + encodeURIComponent(job.id) + '/result',
        { method: 'POST' })
        .then(parseResponse)
        .then(function (res) {
          if (!state.job || state.job.id !== job.id || !state.fetchingResult) { return; }
          var body = res.body;
          if (!(res.status === 200 && body && body.ok)) {
            var msg = (body && body.message) || ('获取结果失败（HTTP ' + res.status + '）');
            if (attempt < 2) {
              scheduleResultRetry(job, attempt, msg);
              return;
            }
            finishWithError('获取解析结果失败：' + msg, true);
            return;
          }
          state.fetchingResult = false;
          state.result = {
            markdown: String(body.markdown || ''),
            zipUrl: String(body.zipUrl || ''),
            fileName: job.fileName || '解析结果'
          };
          clearSavedJob();
          state.job = null;
          state.startedAt = 0;
          stopTimer();
          hideProgress();
          errHide();
          updateActiveUI();
          renderResult();
          setStatus('解析完成：' + (state.result.fileName || '文件') + '，共 ' +
            state.result.markdown.length + ' 个字符。');
        })
        .catch(function () {
          if (!state.job || state.job.id !== job.id || !state.fetchingResult) { return; }
          if (attempt < 2) {
            scheduleResultRetry(job, attempt, '无法连接工具箱服务');
            return;
          }
          finishWithError('获取解析结果失败：无法连接工具箱服务', true);
        });
    }

    function startParse() {
      if (isActive()) { return; }
      if (!state.file) {
        errShow('先选择要解析的文件。');
        return;
      }
      var v = validateFile(state.file.name, state.file.size, state.mode, {
        limits: state.limits, extensions: state.extensions
      });
      if (!v.ok) { errShow(v.message); return; }
      var pv = validatePageRange(state.mode, el.pageRange.value);
      if (!pv.ok) { errShow(pv.message); return; }
      if (state.mode === 'standard' && state.statusLoaded && !state.token) {
        errShow('服务端还没有配置 MINERU_API_KEY，精准解析暂不可用；请先在 .env 里填写后重启服务。');
        return;
      }
      saveOpts();
      errHide();
      hideResult();
      setStatus('');
      state.submitting = true;
      state.pollFailures = 0;
      state.startedAt = Date.now();
      startTimer();
      setProgress('正在上传文件到 MinerU…', -1,
        state.file.name + '（' + formatBytes(state.file.size) + '）');
      showProgress();
      updateActiveUI();

      var fd = new FormData();
      fd.append('mode', state.mode);
      fd.append('model_version', state.model);
      fd.append('language', state.language);
      fd.append('is_ocr', state.ocr ? 'true' : 'false');
      fd.append('enable_formula', state.formula ? 'true' : 'false');
      fd.append('enable_table', state.table ? 'true' : 'false');
      fd.append('page_range', el.pageRange.value.trim());
      fd.append('file', state.file, state.file.name);

      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      state.abort = ctrl;
      fetch('/mineru/api/tasks', {
        method: 'POST',
        body: fd,
        signal: ctrl ? ctrl.signal : undefined
      })
        .then(parseResponse)
        .then(function (res) {
          if (state.abort !== ctrl) { return; }
          state.abort = null;
          if (!(res.status === 200 && res.body && res.body.ok)) {
            var msg = (res.body && res.body.message) || ('提交失败（HTTP ' + res.status + '）');
            if (res.status === 401) { msg = '登录已失效，请刷新页面重新登录。'; }
            finishWithError(msg);
            return;
          }
          var job = res.body.job || {};
          job.submittedAt = Date.now();
          saveJob(job);
          state.job = job;
          state.submitting = false;
          state.polling = true;
          state.pollFailures = 0;
          updateActiveUI();
          setProgress('已提交，等待 MinerU 处理…', -1, '任务已创建，正在查询进度…');
          schedulePoll(POLL_MS);
        })
        .catch(function (errObj) {
          if (errObj && errObj.name === 'AbortError') { return; }
          if (state.abort !== ctrl) { return; }
          state.abort = null;
          finishWithError('提交解析任务失败：无法连接工具箱服务，请检查网络后重试。');
        });
    }

    function stopWaiting() {
      if (!isActive()) { return; }
      var wasSubmitting = state.submitting;
      if (state.abort) {
        var ctrl = state.abort;
        state.abort = null;
        try { ctrl.abort(); } catch (e) {}
      }
      stopPollTimer();
      clearResultTimer();
      stopTimer();
      state.submitting = false;
      state.polling = false;
      state.fetchingResult = false;
      clearSavedJob();
      state.job = null;
      state.startedAt = 0;
      hideProgress();
      errHide();
      updateActiveUI();
      if (wasSubmitting) {
        setStatus('已取消上传 / 提交。');
      } else {
        setStatus('已停止等待本次任务（MinerU 云端任务仍会继续，结果不会再自动获取）。');
      }
    }

    function copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text);
      }
      return new Promise(function (resolve, reject) {
        try {
          var ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.left = '-9999px';
          document.body.appendChild(ta);
          ta.select();
          var ok = document.execCommand('copy');
          document.body.removeChild(ta);
          if (ok) { resolve(); } else { reject(new Error('copy failed')); }
        } catch (e) { reject(e); }
      });
    }

    function downloadMarkdown() {
      var md = state.result.markdown || '';
      var base = String(state.result.fileName || 'mineru-result').replace(/\.[^.\\/]+$/, '');
      var name = (base || 'mineru-result') + '.md';
      var blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      setStatus('已开始下载 ' + name);
    }

    // ---------------- 事件绑定 ----------------
    loadOpts();
    populateSelect(el.modelSel, state.models, state.model);
    populateSelect(el.langSel, state.languages, state.language);
    el.optOcr.checked = state.ocr;
    el.optFormula.checked = state.formula;
    el.optTable.checked = state.table;
    applyModeUI();

    for (var t = 0; t < el.tabBtns.length; t++) {
      el.tabBtns[t].addEventListener('click', function () {
        setMode(this.getAttribute('data-mode'));
      });
    }

    el.modelSel.addEventListener('change', function () {
      state.model = el.modelSel.value;
      saveOpts();
    });
    el.langSel.addEventListener('change', function () {
      state.language = el.langSel.value;
      saveOpts();
    });
    el.optOcr.addEventListener('change', function () {
      state.ocr = el.optOcr.checked;
      saveOpts();
    });
    el.optFormula.addEventListener('change', function () {
      state.formula = el.optFormula.checked;
      saveOpts();
    });
    el.optTable.addEventListener('change', function () {
      state.table = el.optTable.checked;
      saveOpts();
    });

    el.dropZone.addEventListener('click', function () {
      if (isActive()) { return; }
      el.fileInput.click();
    });
    el.dropZone.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        if (!isActive()) { el.fileInput.click(); }
      }
    });
    ['dragenter', 'dragover'].forEach(function (name) {
      el.dropZone.addEventListener(name, function (ev) {
        ev.preventDefault();
        if (!isActive()) { el.dropZone.classList.add('is-over'); }
      });
    });
    ['dragleave', 'dragend'].forEach(function (name) {
      el.dropZone.addEventListener(name, function () {
        el.dropZone.classList.remove('is-over');
      });
    });
    el.dropZone.addEventListener('drop', function (ev) {
      ev.preventDefault();
      el.dropZone.classList.remove('is-over');
      if (isActive()) { return; }
      var files = ev.dataTransfer && ev.dataTransfer.files;
      if (files && files.length) { pickFile(files[0]); }
    });
    el.fileInput.addEventListener('change', function () {
      if (el.fileInput.files && el.fileInput.files.length) {
        pickFile(el.fileInput.files[0]);
      }
    });
    el.btnPickFile.addEventListener('click', function () {
      if (!isActive()) { el.fileInput.click(); }
    });
    el.btnClearFile.addEventListener('click', function () {
      if (isActive()) { return; }
      clearFile();
      errHide();
      setStatus('');
    });
    el.btnParse.addEventListener('click', startParse);
    el.btnStopWait.addEventListener('click', stopWaiting);
    el.btnRetryResult.addEventListener('click', function () {
      if (!state.job) { return; }
      errHide();
      if (!state.startedAt) { state.startedAt = Date.now(); }
      startTimer();
      setProgress('正在重新获取解析结果…', -1, '');
      showProgress();
      fetchResult(state.job, 0);
    });
    el.btnNew.addEventListener('click', function () {
      if (isActive()) { return; }
      clearFile();
      hideResult();
      hideProgress();
      errHide();
      setStatus('');
      setResultView('preview');
      el.dropZone.focus();
    });
    el.btnCopy.addEventListener('click', function () {
      if (!state.result.markdown) { return; }
      copyText(state.result.markdown).then(function () {
        setStatus('已复制 Markdown（' + state.result.markdown.length + ' 字符）。');
      }).catch(function () {
        errShow('复制失败，请切到「Markdown」手动全选复制。');
      });
    });
    el.btnDownload.addEventListener('click', function () {
      if (!state.result.markdown) { return; }
      downloadMarkdown();
    });
    el.viewSeg.addEventListener('click', function (ev) {
      var target = ev.target;
      while (target && target !== el.viewSeg && !target.getAttribute('data-view')) {
        target = target.parentNode;
      }
      if (target && target !== el.viewSeg) {
        setResultView(target.getAttribute('data-view'));
      }
    });

    // 读取服务端配置（Token 是否已配、限额、语言 / 模型选项）
    fetch('/mineru/api/status', { cache: 'no-store' })
      .then(parseResponse)
      .then(function (res) {
        var body = res.body;
        if (!(res.status === 200 && body && body.ok)) { throw new Error('bad status'); }
        state.token = !!body.tokenConfigured;
        if (body.limits && typeof body.limits === 'object') {
          state.limits = Object.assign({}, DEFAULT_LIMITS, body.limits);
        }
        if (body.extensions && typeof body.extensions === 'object') {
          if (Array.isArray(body.extensions.agent) && body.extensions.agent.length) {
            state.extensions.agent = body.extensions.agent.slice();
          }
          if (Array.isArray(body.extensions.standard) && body.extensions.standard.length) {
            state.extensions.standard = body.extensions.standard.slice();
          }
        }
        if (Array.isArray(body.languages) && body.languages.length) {
          state.languages = body.languages;
        }
        if (Array.isArray(body.models) && body.models.length) {
          state.models = body.models;
        }
        state.statusLoaded = true;
        state.statusFailed = false;
        applyStatusToUI();
      })
      .catch(function () {
        state.statusFailed = true;
        applyStatusToUI();
      });

    // 刷新 / 重新打开页面时恢复 24 小时内未完成的任务
    var saved = loadSavedJob();
    if (saved) {
      state.mode = saved.mode === 'standard' ? 'standard' : 'agent';
      state.job = saved;
      state.polling = true;
      state.startedAt = saved.submittedAt || Date.now();
      applyModeUI();
      errHide();
      setProgress('正在恢复上次任务（' + (saved.fileName || '文件') + '）…', -1, '正在查询 MinerU 进度…');
      showProgress();
      startTimer();
      setStatus('已恢复上次未完成的任务：' + (saved.fileName || '文件') + '。点「停止等待」可放弃自动获取结果。');
      updateActiveUI();
      schedulePoll(0);
    }
  }

  initPage();
})();
