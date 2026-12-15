(function () {
  'use strict';

  var API = '/design-assistant/api/generate';
  var STATUS_API = '/design-assistant/api/status';
  var STAGES = ['定位与场景', '功能架构', '核心模块', '技术方案', '迭代路线'];
  var EXAMPLES = {
    prototype: {
      brief: '做一个面向产品经理的在线原型设计工具。支持从组件库拖入按钮、输入框、卡片、表格，拖拽调整位置和尺寸，设置页面跳转，最后导出一个可以在浏览器里点击演示的原型。先服务 5 人以内的小团队，暂时不做多人实时协作。',
      audience: '产品经理、交互设计师、创业团队',
      stage: '从 0 到 1',
      scenarios: '需求评审前快速搭出可点击原型；把页面流程发给开发和业务确认；沉淀团队常用页面模板。',
      constraints: '桌面浏览器为主；三个月内出 MVP；团队前端熟悉 Vue，但方案不用绑定具体框架。'
    },
    collab: {
      brief: '做一个支持多人实时协作的在线设计画布，类似简化版 Figma。支持拖拽画布、组件库、图层树、评论和版本历史，小团队可以在同一个文件里同时编辑。',
      audience: '5–20 人的小型设计团队',
      stage: 'MVP 验证',
      scenarios: '设计评审时多人同时标注；设计师交接前统一更新组件；按版本回看改动。',
      constraints: '需要明确的冲突处理和权限模型；先做 Web 端；暂不兼容第三方设计文件格式。'
    },
    lowcode: {
      brief: '做一个低代码活动页搭建工具。运营同学从组件库拖拽轮播图、商品卡、优惠券、倒计时等模块，调整样式和顺序，实时预览并发布成移动端 H5 页面。',
      audience: '运营、市场同学和前端支持人员',
      stage: '已有工具升级',
      scenarios: '大促前快速搭建活动页；复用往期页面模板；发布后能回滚到上一个版本。',
      constraints: '需要组件级权限和审核；页面必须适配 375–430px 手机宽度；活动流量峰值较高。'
    },
    courseware: {
      brief: '做一个面向教师的课件拖拽编辑器。老师可以从素材库拖入文字、图片、视频、选择题和互动卡片，自由排版成课件，导出后能在课堂大屏上播放。',
      audience: '中小学教师、教研员',
      stage: '内部效率工具',
      scenarios: '备课时快速拼课件；把题目块插入讲解页；课后导出链接给学生复习。',
      constraints: '老师电脑操作水平差异大，交互要简单；需要离线可用的降级方案；暂不做学生端。'
    }
  };

  var S = {
    ai: null,
    model: '',
    busy: false,
    finished: false,
    stopRequested: false,
    controller: null,
    fullText: '',
    payload: null,
    title: '',
    stage: 0,
    autoStage: 0,
    stageTimer: 0,
    renderTimer: 0,
    lastRendered: '',
    lastTitle: '',
    lastMeta: ''
  };

  function $(id) { return document.getElementById(id); }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function inlineMarkdown(value) {
    var codes = [];
    var text = String(value == null ? '' : value).replace(/`([^`]+)`/g, function (_, code) {
      codes.push(code);
      return '' + (codes.length - 1) + '';
    });
    var out = escapeHtml(text);
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    out = out.replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=$|[\s).,，。；;:])/g, '$1<em>$2</em>');
    out = out.replace(/(\d+)/g, function (_, index) {
      return '<code>' + escapeHtml(codes[Number(index)] || '') + '</code>';
    });
    return out;
  }

  function splitRow(line) {
    return String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '')
      .split('|').map(function (cell) { return cell.trim(); });
  }

  function isTableSeparator(line) {
    return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(String(line || ''));
  }

  function renderMarkdown(markdown) {
    var source = String(markdown || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    source = source.replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, '');
    var lines = source.split('\n');
    var out = [];
    var paragraph = [];
    var lists = [];

    function flushParagraph() {
      if (paragraph.length) {
        out.push('<p>' + inlineMarkdown(paragraph.join(' ')) + '</p>');
        paragraph = [];
      }
    }

    function closeLists() {
      while (lists.length) {
        out.push('</li></' + lists.pop().tag + '>');
      }
    }

    function flushBlock() {
      flushParagraph();
      closeLists();
    }

    function listItem(tag, indent, content) {
      flushParagraph();
      while (lists.length && lists[lists.length - 1].indent > indent) {
        out.push('</li></' + lists.pop().tag + '>');
      }
      if (!lists.length || indent > lists[lists.length - 1].indent) {
        lists.push({ tag: tag, indent: indent });
        out.push('<' + tag + '><li>' + inlineMarkdown(content));
        return;
      }
      var top = lists[lists.length - 1];
      if (top.tag !== tag) {
        out.push('</li></' + top.tag + '>');
        lists.pop();
        lists.push({ tag: tag, indent: indent });
        out.push('<' + tag + '><li>' + inlineMarkdown(content));
        return;
      }
      out.push('</li><li>' + inlineMarkdown(content));
    }

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i].replace(/\s+$/, '');
      var trimmed = raw.trim();
      if (!trimmed) {
        flushBlock();
        continue;
      }

      if (/^```/.test(trimmed)) {
        flushBlock();
        var code = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i].trim())) {
          code.push(lines[i]);
          i++;
        }
        out.push('<pre><code>' + escapeHtml(code.join('\n')) + '</code></pre>');
        continue;
      }

      if (trimmed.indexOf('|') >= 0 && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        flushBlock();
        var headers = splitRow(trimmed);
        i += 2;
        var rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        i--;
        var table = '<table><thead><tr>' + headers.map(function (cell) {
          return '<th>' + inlineMarkdown(cell) + '</th>';
        }).join('') + '</tr></thead><tbody>';
        if (rows.length) {
          table += rows.map(function (row) {
            return '<tr>' + headers.map(function (_, col) {
              return '<td>' + inlineMarkdown(row[col] || '') + '</td>';
            }).join('') + '</tr>';
          }).join('');
        } else {
          table += '<tr>' + headers.map(function () { return '<td></td>'; }).join('') + '</tr>';
        }
        out.push(table + '</tbody></table>');
        continue;
      }

      var heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed);
      if (heading) {
        flushBlock();
        var level = heading[1].length;
        out.push('<h' + level + '>' + inlineMarkdown(heading[2]) + '</h' + level + '>');
        continue;
      }

      if (/^([-*_])(?:\s*\1){2,}$/.test(trimmed)) {
        flushBlock();
        out.push('<hr>');
        continue;
      }

      if (/^>\s?/.test(trimmed)) {
        flushBlock();
        var quotes = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quotes.push(lines[i].replace(/^\s*>\s?/, '').trim());
          i++;
        }
        i--;
        out.push('<blockquote>' + quotes.map(function (q) {
          return '<p>' + inlineMarkdown(q) + '</p>';
        }).join('') + '</blockquote>');
        continue;
      }

      var item = /^(\s*)([-*+]|\d+[.)])\s+(.+)$/.exec(raw);
      if (item) {
        var indent = Math.floor(item[1].replace(/\t/g, '  ').length / 2);
        var tag = /\d/.test(item[2]) ? 'ol' : 'ul';
        listItem(tag, indent, item[3]);
        continue;
      }

      closeLists();
      paragraph.push(trimmed);
    }
    flushBlock();
    return out.join('');
  }

  function normalizeDoc(text) {
    return String(text || '')
      .replace(/^\s*```(?:markdown|md)?[ \t]*\n?/i, '')
      .replace(/\n?```\s*$/, '')
      .trim();
  }

  function stripInline(text) {
    return String(text || '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .trim();
  }

  function detectStage(text) {
    var found = 0;
    var headings = String(text || '').split('\n');
    headings.forEach(function (line) {
      if (!/^#{1,3}\s+/.test(line)) { return; }
      if (/迭代路线|发布节奏|路线图/.test(line)) { found = Math.max(found, 4); }
      else if (/技术方案|技术选型|数据结构|渲染/.test(line)) { found = Math.max(found, 3); }
      else if (/核心模块|拖拽引擎|组件体系|属性面板/.test(line)) { found = Math.max(found, 2); }
      else if (/功能架构|模块划分|MVP/.test(line)) { found = Math.max(found, 1); }
    });
    return found;
  }

  function toast(text) {
    var el = $('daToast');
    if (!el) { return; }
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  function setStartError(text) {
    var el = $('daError');
    el.textContent = text || '';
    el.hidden = !text;
  }

  function setResultError(text) {
    var el = $('daResultError');
    el.textContent = text || '';
    el.hidden = !text;
  }

  function setState(text, kind) {
    var el = $('daState');
    el.textContent = text;
    el.className = 'da-state' + (kind ? ' ' + kind : '');
  }

  function setView(view) {
    var start = view === 'start';
    $('daStart').hidden = !start;
    $('daResult').hidden = start;
    updateResume();
    window.scrollTo(0, 0);
  }

  function updateResume() {
    var has = !!S.fullText.trim();
    var onStart = !$('daStart').hidden;
    $('daResume').hidden = !(has && onStart);
  }

  function syncCount() {
    var len = $('daBrief').value.length;
    $('daCount').textContent = len + ' / 4000';
  }

  function collectPayload() {
    return {
      brief: $('daBrief').value.trim(),
      audience: $('daAudience').value.trim(),
      stage: $('daStage').value,
      scenarios: $('daScenarios').value.trim(),
      constraints: $('daConstraints').value.trim()
    };
  }

  function renderProgress(active, streaming, finished) {
    $('daProgress').innerHTML = STAGES.map(function (label, index) {
      var done = finished || index < active;
      var on = !finished && streaming && index === active;
      return '<span class="da-step ' + (done ? 'done' : (on ? 'on' : '')) + '">' +
        '<i>' + (done ? '✓' : (index + 1)) + '</i>' + escapeHtml(label) + '</span>';
    }).join('');
  }

  function updateStage() {
    if (S.finished) { return; }
    var detected = detectStage(S.fullText);
    S.stage = Math.max(S.autoStage, detected);
    renderProgress(S.stage, true, false);
  }

  function extractTitle(text) {
    var match = /^#\s+(.+)$/m.exec(String(text || ''));
    return match ? stripInline(match[1]) : '';
  }

  function updateMeta() {
    var chars = S.fullText.replace(/\s+/g, '').length;
    var sections = (S.fullText.match(/^##\s+/gm) || []).length;
    var bits = [];
    if (chars) { bits.push(chars + ' 字'); }
    if (sections) { bits.push(sections + ' 个章节'); }
    if (S.model) { bits.push(S.model); }
    var meta = bits.join(' · ') || '架构师正在阅读你的需求';
    if (meta !== S.lastMeta) {
      $('daMeta').textContent = meta;
      S.lastMeta = meta;
    }
  }

  function buildToc() {
    var toc = $('daToc');
    var heads = $('daDoc').querySelectorAll('h2,h3');
    toc.innerHTML = '';
    if (!heads.length) {
      var empty = document.createElement('span');
      empty.className = 'empty';
      empty.textContent = '生成后自动出现章节导航';
      toc.appendChild(empty);
      return;
    }
    Array.prototype.forEach.call(heads, function (head, index) {
      if (!head.id) { head.id = 'da-sec-' + index; }
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = head.textContent.trim();
      if (head.tagName === 'H3') { button.className = 'lv3'; }
      button.addEventListener('click', function () {
        head.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      toc.appendChild(button);
    });
  }

  function renderNow(force) {
    var text = S.fullText;
    if (!force && text === S.lastRendered) { return; }
    S.lastRendered = text;
    var doc = $('daDoc');
    if (!text.trim()) {
      doc.innerHTML = '<div class="placeholder"><span class="pulse"></span>' +
        '正在拆解产品定位与功能边界…</div>';
      return;
    }
    doc.innerHTML = renderMarkdown(text);
    var title = extractTitle(text) || '拖拽式产品设计工具设计方案';
    if (title !== S.lastTitle) {
      S.lastTitle = title;
      S.title = title;
      $('daTitle').textContent = title;
    }
    updateMeta();
    buildToc();
  }

  function scheduleRender() {
    clearTimeout(S.renderTimer);
    S.renderTimer = setTimeout(function () {
      updateStage();
      renderNow(false);
    }, 80);
  }

  function startStageTimer() {
    clearInterval(S.stageTimer);
    S.stageTimer = setInterval(function () {
      if (!S.busy) { return; }
      S.autoStage = Math.min(3, S.autoStage + 1);
      updateStage();
    }, 3800);
  }

  function stopStageTimer() {
    clearInterval(S.stageTimer);
    S.stageTimer = 0;
  }

  function setBusyUi(busy) {
    $('daGo').disabled = busy || S.ai === false;
    $('daStop').hidden = !busy;
    $('daStop').disabled = false;
    $('daStop').textContent = '停止';
    if (busy) {
      $('daCopy').disabled = true;
      $('daDownload').disabled = true;
    } else {
      $('daCopy').disabled = !S.fullText.trim();
      $('daDownload').disabled = !S.fullText.trim();
    }
  }

  function begin() {
    S.busy = true;
    S.finished = false;
    S.stopRequested = false;
    S.fullText = '';
    S.title = '';
    S.lastRendered = '';
    S.lastTitle = '';
    S.lastMeta = '';
    S.stage = 0;
    S.autoStage = 0;
    setStartError('');
    setResultError('');
    setState('生成中');
    $('daTitle').textContent = '正在生成设计方案…';
    $('daMeta').textContent = '架构师正在拆解产品定位与核心任务';
    $('daDoc').className = 'da-doc is-streaming';
    $('daDoc').innerHTML = '<div class="placeholder"><span class="pulse"></span>' +
      '正在拆解产品定位与功能边界…</div>';
    $('daToc').innerHTML = '<span class="empty">生成后自动出现章节导航</span>';
    renderProgress(0, true, false);
    setView('result');
    setBusyUi(true);
    startStageTimer();
  }

  function finalize(mode) {
    if (S.finished) { return; }
    clearTimeout(S.renderTimer);
    S.renderTimer = 0;
    S.finished = true;
    S.fullText = normalizeDoc(S.fullText);
    S.lastRendered = '';
    renderNow(true);
    $('daDoc').className = 'da-doc';
    stopStageTimer();
    $('daStop').hidden = true;
    $('daStop').disabled = false;
    $('daCopy').disabled = !S.fullText.trim();
    $('daDownload').disabled = !S.fullText.trim();
    if (mode === 'stopped') {
      setState('已停止', S.fullText.trim() ? 'ok' : 'err');
      renderProgress(S.stage, false, false);
    } else if (mode === 'error') {
      setState('生成出错', 'err');
      renderProgress(S.stage, false, false);
    } else {
      setState('已完成', 'ok');
      renderProgress(STAGES.length - 1, false, true);
    }
  }

  function fail(message) {
    setResultError(message || '生成失败，请稍后再试。');
    if (S.fullText.trim()) {
      finalize('error');
    } else {
      clearTimeout(S.renderTimer);
      S.renderTimer = 0;
      S.finished = true;
      stopStageTimer();
      $('daDoc').className = 'da-doc';
      $('daDoc').innerHTML = '<div class="placeholder">这次没有生成出完整方案。' +
        '可以点右上角「调整需求」补充信息后再试。</div>';
      $('daState').textContent = '生成失败';
      $('daState').className = 'da-state err';
      $('daStop').hidden = true;
      $('daCopy').disabled = true;
      $('daDownload').disabled = true;
      renderProgress(S.stage, false, false);
    }
  }

  function generate() {
    if (S.busy) { return; }
    var payload = collectPayload();
    if (payload.brief.length < 6) {
      setView('start');
      setStartError('请把产品想法写具体一点，至少 6 个字。');
      $('daBrief').focus();
      return;
    }
    if (S.ai === false) {
      setView('start');
      setStartError('服务端没有配置可用的文本模型，暂时不能生成方案。');
      return;
    }
    S.payload = payload;
    begin();
    var controller = new AbortController();
    S.controller = controller;

    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
      body: JSON.stringify(payload),
      signal: controller.signal
    }).then(function (response) {
      if (!response.ok) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          throw new Error(data.message || ('服务返回 ' + response.status));
        });
      }
      if (!response.body) {
        throw new Error('当前浏览器不支持流式读取，请换新版 Chrome / Edge。');
      }
      var reader = response.body.getReader();
      var decoder = new TextDecoder('utf-8');
      var buffer = '';
      function pump() {
        return reader.read().then(function (part) {
          if (part.done) {
            if (buffer.trim()) { consumeBlock(buffer); }
            return;
          }
          buffer += decoder.decode(part.value, { stream: true });
          var boundary;
          while ((boundary = buffer.indexOf('\n\n')) >= 0) {
            var block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            consumeBlock(block);
          }
          return pump();
        });
      }
      function consumeBlock(block) {
        var dataLine = block.split(/\n/).filter(function (line) {
          return line.indexOf('data:') === 0;
        })[0];
        if (!dataLine) { return; }
        var event;
        try {
          event = JSON.parse(dataLine.slice(5).trim());
        } catch (error) {
          return;
        }
        if (event.error) { throw new Error(event.error); }
        if (event.t) {
          S.fullText += event.t;
          scheduleRender();
        }
      }
      return pump();
    }).then(function () {
      if (!S.fullText.trim()) {
        throw new Error('模型没有返回内容，请重新生成。');
      }
      finalize('completed');
    }).catch(function (error) {
      if (S.stopRequested || error.name === 'AbortError') {
        if (S.fullText.trim()) {
          finalize('stopped');
        } else {
          fail('已停止生成，没有产生内容。');
        }
        return;
      }
      fail(error.message || '网络中断，请稍后再试。');
    }).finally(function () {
      S.busy = false;
      S.controller = null;
      stopStageTimer();
      setBusyUi(false);
      updateResume();
    });
  }

  function stop() {
    if (!S.busy || !S.controller) { return; }
    S.stopRequested = true;
    $('daStop').disabled = true;
    $('daStop').textContent = '停止中…';
    S.controller.abort();
  }

  function backToStart() {
    if (S.busy) {
      S.stopRequested = true;
      if (S.controller) { S.controller.abort(); }
    }
    setView('start');
    updateResume();
    syncCount();
  }

  function copyDoc() {
    if (!S.fullText.trim()) { return; }
    var text = S.fullText;
    function done(ok) { toast(ok ? '已复制完整方案' : '复制失败，请手动选择'); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () {
        fallbackCopy(text, done);
      });
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    var area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (error) { ok = false; }
    area.remove();
    done(ok);
  }

  function fileStem() {
    var name = (S.title || extractTitle(S.fullText) || '拖拽式产品设计工具设计方案')
      .replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
    return (name || '拖拽式产品设计工具设计方案').slice(0, 60);
  }

  function downloadDoc() {
    if (!S.fullText.trim()) { return; }
    var blob = new Blob([S.fullText + '\n'], { type: 'text/markdown;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = fileStem() + '.md';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    toast('Markdown 已开始下载');
  }

  function fillExample(key) {
    var data = EXAMPLES[key];
    if (!data) { return; }
    $('daBrief').value = data.brief;
    $('daAudience').value = data.audience;
    $('daStage').value = data.stage;
    $('daScenarios').value = data.scenarios;
    $('daConstraints').value = data.constraints;
    syncCount();
    setStartError('');
    $('daBrief').focus();
    toast('示例已填入，可以直接生成或先改一改');
  }

  function loadStatus() {
    fetch(STATUS_API, { headers: { 'Accept': 'application/json' } })
      .then(function (response) { return response.json(); })
      .then(function (data) {
        S.ai = !!(data && data.ai);
        S.model = (data && data.model) || '';
        if (!S.ai) {
          setStartError('服务端没有配置文本模型 Key，暂时不能生成方案。');
          $('daGo').disabled = true;
        }
      })
      .catch(function () {
        S.ai = true;
      });
  }

  function bind() {
    $('daForm').addEventListener('submit', function (event) {
      event.preventDefault();
      generate();
    });
    $('daBrief').addEventListener('input', syncCount);
    $('daBrief').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
        event.preventDefault();
        generate();
      }
    });
    document.querySelectorAll('[data-example]').forEach(function (button) {
      button.addEventListener('click', function () {
        fillExample(button.getAttribute('data-example'));
      });
    });
    $('daStop').addEventListener('click', stop);
    $('daCopy').addEventListener('click', copyDoc);
    $('daDownload').addEventListener('click', downloadDoc);
    $('daBack').addEventListener('click', backToStart);
    $('daResumeBtn').addEventListener('click', function () {
      setView('result');
      if (S.fullText.trim() && !S.busy) {
        renderNow(true);
      }
    });
  }

  function init() {
    bind();
    syncCount();
    setBusyUi(false);
    renderProgress(0, false, false);
    loadStatus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
