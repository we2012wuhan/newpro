/* static/books-engines.js — 电子书阅读引擎（TXT / MD、PDF、EPUB）
 * 统一契约：
 *   工厂.createXxxEngine().open({host, path, format, locator, prefs, callbacks}) -> Promise<handle>
 *   handle: {format, destroy, setPrefs, next, prev, goTo, getLocator, getToc, reset, setZoomMode?,
 *            setHighlights?, clearSelection?}
 *   callbacks: {onReady, onRelocated, onError, onTap, onSelect?, onHighlightClick?, onContextSave?}
 *   onRelocated({percent, page, total})：EPUB 后台计算进度期间 percent 为 null。
 *   onTap(zone)：'prev' | 'next' | 'toggle'（EPUB 在沙箱 iframe 内直接触发）。
 *   onSelect(info|null)：TXT/MD/EPUB 选中文字变化；info {text, locator, rect, chapter, tooLong}。
 *   onHighlightClick({id, rect})：点击已有划线；onContextSave(info)：选中文字后右键。
 * 所有动态 DOM 都用 TBBooksCore.el 创建，不使用 HTML 字符串。
 */
(function () {
  'use strict';

  var Core = window.TBBooksCore;
  var el = Core.el;
  var clamp = Core.clamp;
  var loadScript = Core.loadScript;

  function noop() {}

  function streamUrl(path) {
    return '/books/stream?path=' + encodeURIComponent(path);
  }

  function responseError(res, fallback) {
    return res.text().then(function (text) {
      var msg = String(text || '').trim();
      if (!msg || msg.charAt(0) === '<') msg = fallback;
      if (res.status === 401) msg = '登录已过期，请刷新页面重新登录。';
      var err = new Error(msg.slice(0, 200));
      err.status = res.status;
      throw err;
    });
  }

  /* 下载整本书的字节：先查浏览器本地 Cache Storage 缓存（再次打开秒开），
     未命中再带进度下载，并在后台写入缓存；缓存不可用时就是普通 fetch。 */
  function fetchBookBytes(path, meta, onProgress) {
    function report(ratio, loaded, total) {
      if (typeof onProgress !== 'function') return;
      try { onProgress({ ratio: ratio, loaded: loaded || 0, total: total || 0 }); } catch (e) {}
    }
    return Core.cacheGetBook(path, meta || null).then(function (hit) {
      if (hit && hit.byteLength) {
        report(1, hit.byteLength, hit.byteLength);
        return hit;
      }
      return fetch(streamUrl(path), { credentials: 'same-origin' }).then(function (res) {
        if (!res.ok) return responseError(res, '这本书读取失败。');
        var total = Number(res.headers.get('Content-Length')) || Number(meta && meta.size) || 0;
        if (!res.body || typeof res.body.getReader !== 'function') {
          return res.arrayBuffer();
        }
        var reader = res.body.getReader();
        var chunks = [];
        var received = 0;
        function pump() {
          return reader.read().then(function (step) {
            if (step.done) return null;
            var chunk = step.value;
            chunks.push(chunk);
            received += chunk.byteLength || chunk.length || 0;
            if (total > 0) report(Math.min(1, received / total), received, total);
            return pump();
          });
        }
        return pump().then(function () {
          var out = new Uint8Array(received);
          var off = 0;
          for (var i = 0; i < chunks.length; i += 1) {
            out.set(chunks[i], off);
            off += chunks[i].byteLength || chunks[i].length || 0;
          }
          return out.buffer;
        });
      }).then(function (buffer) {
        report(1, buffer.byteLength, buffer.byteLength);
        Core.cachePutBook(path, meta || null, buffer);
        return buffer;
      });
    });
  }

  /* ======================================================================
   * TXT / Markdown
   * ==================================================================== */
  var TEXT_MAX_BYTES = 30 * 1024 * 1024;
  var TEXT_MAX_CHARS = 3000000;
  var CHAPTER_RE = /^(?:第\s*[0-9０-９零一二三四五六七八九十百千万〇两]{1,12}\s*[章节回卷部篇]|序章|楔子|序言|前言|引子|后记|尾声|番外|chapter\s+[0-9ivxlcdm]+)/i;

  function decodeText(buffer) {
    var bytes = new Uint8Array(buffer);
    var text = null;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (e) {
      try {
        text = new TextDecoder('gb18030').decode(bytes);
      } catch (e2) {
        text = new TextDecoder('utf-8').decode(bytes);
      }
    }
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return text.replace(/\r\n?/g, '\n');
  }

  function openText(opts) {
    var onProgress = opts.callbacks && opts.callbacks.onProgress;
    return fetchBookBytes(opts.path, opts.meta || null, onProgress).then(function (buffer) {
      if (buffer.byteLength > TEXT_MAX_BYTES) {
        throw new Error('这本书太大了（超过 30MB），纯文本阅读器暂时打不开它。');
      }
      var text = decodeText(buffer);
      if (!text.trim()) throw new Error('这本书是空的。');
      if (text.length > TEXT_MAX_CHARS) {
        throw new Error('这本书太长了（超过 300 万字），暂时无法完整打开。');
      }
      return buildText(opts, text);
    });
  }

  function buildText(opts, text) {
    var host = opts.host;
    var format = opts.format === 'md' ? 'md' : 'txt';
    var prefs = Object.assign({}, opts.prefs);
    var callbacks = opts.callbacks || {};
    var onRelocated = callbacks.onRelocated || noop;
    var onReady = callbacks.onReady || noop;
    var onSelect = callbacks.onSelect || noop;
    var onHighlightClick = callbacks.onHighlightClick || noop;
    var onContextSave = callbacks.onContextSave || noop;
    var destroyed = false;

    var wrap = el('div', 'r-text');
    var article = el('article', 'r-article');
    wrap.appendChild(article);
    host.appendChild(wrap);

    var blocks = [];
    var charStarts = [];
    var blockChars = [];
    var toc = [];

    if (format === 'txt') {
      var lines = text.split('\n');
      var pos = 0;
      for (var i = 0; i < lines.length; i += 1) {
        var raw = lines[i];
        var lineStart = pos;
        pos += raw.length + 1;
        var trimmed = raw.trim();
        if (!trimmed) continue;
        var chapter = trimmed.length <= 60 && CHAPTER_RE.test(trimmed);
        var p = el('p', chapter ? 'r-chapter' : '', trimmed);
        article.appendChild(p);
        blocks.push(p);
        charStarts.push(lineStart);
        blockChars.push(trimmed.length);
        if (chapter && toc.length < 300) {
          toc.push({ kind: 'toc', block: blocks.length - 1, fraction: 0, title: trimmed.slice(0, 80), depth: 0 });
        }
      }
    } else {
      if (!window.TBMarkdown || typeof window.TBMarkdown.render !== 'function') {
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
        throw new Error('Markdown 渲染组件没有加载成功，请刷新重试。');
      }
      window.TBMarkdown.render(article, text);
      blocks = Array.prototype.slice.call(article.children);
      for (var j = 0; j < blocks.length; j += 1) {
        charStarts.push(0);
        blockChars.push(1);
      }
      var heads = article.querySelectorAll('.md-h1,.md-h2,.md-h3');
      for (var k = 0; k < heads.length && toc.length < 300; k += 1) {
        var h = heads[k];
        var bIdx = blocks.indexOf(h);
        if (bIdx < 0) continue;
        var depth = h.classList.contains('md-h1') ? 0 : (h.classList.contains('md-h2') ? 1 : 2);
        var title = String(h.textContent || '').trim().slice(0, 80) || '未命名章节';
        toc.push({ kind: 'toc', block: bIdx, fraction: 0, title: title, depth: depth });
      }
    }

    if (!blocks.length) {
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      throw new Error('这本书里没有可显示的文字。');
    }

    var paged = prefs.pageMode !== 'scroll';
    var curLoc = null;
    var rafId = 0;
    var resizeTimer = 0;
    var colsCount = 1;
    var multi = false;
    var curPage = 0;

    function contentWidth() {
      var cs = null;
      try { cs = getComputedStyle(wrap); } catch (e) {}
      var pl = cs ? (parseFloat(cs.paddingLeft) || 0) : 0;
      var pr = cs ? (parseFloat(cs.paddingRight) || 0) : 0;
      return Math.max(120, wrap.clientWidth - pl - pr);
    }

    function desiredCols() {
      var want = Math.round(clamp(prefs.columns || 1, 1, 3));
      if (!paged || want <= 1) return 1;
      var w = contentWidth();
      var cap = w >= 900 ? 3 : (w >= 600 ? 2 : 1);
      return Math.min(want, cap);
    }

    function syncClasses() {
      wrap.classList.toggle('paged', paged);
      article.classList.toggle('indent', format === 'txt' && !!prefs.txtIndent);
      var wantCols = desiredCols();
      multi = paged && wantCols > 1;
      colsCount = multi ? wantCols : 1;
      wrap.classList.toggle('multi', multi);
      if (multi) {
        wrap.scrollTop = 0;
        article.style.columnCount = String(colsCount);
      } else {
        article.style.columnCount = '';
        article.style.transform = '';
      }
      if (wrap.scrollLeft) wrap.scrollLeft = 0;
    }
    syncClasses();

    function colGeom() {
      var cw = article.clientWidth || contentWidth();
      var gap = 0;
      try { gap = parseFloat(getComputedStyle(article).columnGap) || 0; } catch (e) {}
      var colW = Math.max(1, (cw - gap * (colsCount - 1)) / colsCount);
      var h = Math.max(1, article.clientHeight || (wrap.clientHeight - 28));
      return { cw: cw, gap: gap, colW: colW, step: cw + gap, h: h };
    }

    function blockRects(node) {
      var rects = null;
      try { rects = node.getClientRects ? node.getClientRects() : null; } catch (e) { rects = null; }
      if (rects && rects.length) {
        for (var i = 0; i < rects.length; i += 1) {
          if (rects[i].width > 0 || rects[i].height > 0) return rects;
        }
      }
      return [node.getBoundingClientRect()];
    }

    function blockFlow(node, g) {
      var ar = article.getBoundingClientRect();
      var rects = blockRects(node);
      var first = rects[0];
      var last = rects[rects.length - 1];
      var unit = g.colW + g.gap;
      var col = Math.max(0, Math.round((first.left - ar.left) / unit));
      var y = clamp(first.top - ar.top, 0, Math.max(0, g.h - 1));
      var start = col * g.h + y;
      var endCol = Math.max(col, Math.round((last.left - ar.left) / unit));
      var endY = clamp(last.bottom - ar.top, 0, g.h);
      var end = Math.max(start + 1, endCol * g.h + endY);
      return { start: start, span: end - start };
    }

    function multiPages() {
      if (!multi || !blocks.length) return 1;
      var g = colGeom();
      if (g.cw < 40 || g.h < 40) return 1;
      var rects = blockRects(blocks[blocks.length - 1]);
      var last = rects[rects.length - 1];
      var ar = article.getBoundingClientRect();
      var col = Math.max(0, Math.round((last.left - ar.left) / (g.colW + g.gap)));
      var totalCols = col + 1;
      return Math.max(1, Math.ceil(totalCols / colsCount));
    }

    function applyMultiTranslate() {
      if (!multi) { article.style.transform = ''; return; }
      var g = colGeom();
      article.style.transform = 'translateX(' + (-curPage * g.step) + 'px)';
    }

    function maxTop() { return Math.max(0, wrap.scrollHeight - wrap.clientHeight); }
    function pageHeight() { return Math.max(1, wrap.clientHeight); }
    function clampScroll(v) { return clamp(v, 0, maxTop()); }
    function blockTop(node) {
      return node.getBoundingClientRect().top - article.getBoundingClientRect().top + wrap.scrollTop;
    }

    function pageCount() {
      var mt = maxTop();
      var ch = pageHeight();
      return Math.max(1, Math.ceil(mt / ch - 0.001) + 1);
    }
    function pagePos(i) { return Math.min(i * pageHeight(), maxTop()); }
    function curPageIndex() {
      var mt = maxTop();
      var ch = pageHeight();
      var s = wrap.scrollTop;
      var pages = pageCount();
      if (s >= mt - 1) return pages - 1;
      return clamp(Math.floor((s + ch * 0.5) / ch), 0, pages - 1);
    }

    function resolveLocator(loc) {
      if (!loc || typeof loc !== 'object') return null;
      var idx = -1;
      var frac = 0;
      if (typeof loc.block === 'number' && isFinite(loc.block)) {
        idx = Math.round(clamp(loc.block, 0, blocks.length - 1));
        frac = clamp(Number(loc.fraction) || 0, 0, 1);
      } else if (format === 'txt' && typeof loc.char === 'number' && isFinite(loc.char)) {
        var c = Math.max(0, Math.floor(loc.char));
        var lo = 0;
        var hi = blocks.length - 1;
        var found = 0;
        while (lo <= hi) {
          var mid = (lo + hi) >> 1;
          if (charStarts[mid] <= c) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
        }
        idx = found;
        frac = clamp((c - charStarts[idx]) / Math.max(1, blockChars[idx]), 0, 1);
      }
      if (idx < 0) return null;
      return { idx: idx, frac: frac };
    }

    function applyLocator(loc) {
      var res = resolveLocator(loc);
      if (!res) {
        if (multi) { curPage = 0; applyMultiTranslate(); } else { wrap.scrollTop = 0; }
        return;
      }
      var node = blocks[res.idx];
      if (multi) {
        var g = colGeom();
        var bf = blockFlow(node, g);
        var flow = bf.start + res.frac * bf.span;
        var pages = multiPages();
        curPage = clamp(Math.floor(flow / Math.max(1, colsCount * g.h)), 0, pages - 1);
        applyMultiTranslate();
      } else {
        var top = blockTop(node);
        var h = node.getBoundingClientRect().height || 1;
        wrap.scrollTop = clampScroll(top + res.frac * h);
      }
    }

    function computeLocator() {
      if (multi) {
        var g = colGeom();
        var pages = multiPages();
        curPage = clamp(curPage, 0, pages - 1);
        var reading = curPage * colsCount * g.h;
        var lo = 0;
        var hi = blocks.length - 1;
        var first = blocks.length - 1;
        while (lo <= hi) {
          var mid = (lo + hi) >> 1;
          if (blockFlow(blocks[mid], g).start >= reading - 2) { first = mid; hi = mid - 1; } else { lo = mid + 1; }
        }
        var idx = first;
        if (idx > 0) {
          var prevFlow = blockFlow(blocks[idx - 1], g);
          if (prevFlow.start + prevFlow.span > reading) idx = idx - 1;
        }
        var bf = blockFlow(blocks[idx], g);
        var frac = clamp((reading - bf.start) / bf.span, 0, 1);
        frac = Math.round(frac * 1000) / 1000;
        if (format === 'txt') {
          var ch = charStarts[idx] + Math.round(frac * blockChars[idx]);
          return { v: 1, char: ch, block: idx, fraction: frac };
        }
        return { v: 1, block: idx, fraction: frac };
      }
      var s = wrap.scrollTop;
      var lo2 = 0;
      var hi2 = blocks.length - 1;
      var idx2 = 0;
      while (lo2 <= hi2) {
        var mid2 = (lo2 + hi2) >> 1;
        if (blockTop(blocks[mid2]) <= s + 2) { idx2 = mid2; lo2 = mid2 + 1; } else { hi2 = mid2 - 1; }
      }
      var top = blockTop(blocks[idx2]);
      var h2 = blocks[idx2].getBoundingClientRect().height || 1;
      var frac2 = clamp((s - top) / h2, 0, 1);
      frac2 = Math.round(frac2 * 1000) / 1000;
      if (format === 'txt') {
        var ch2 = charStarts[idx2] + Math.round(frac2 * blockChars[idx2]);
        return { v: 1, char: ch2, block: idx2, fraction: frac2 };
      }
      return { v: 1, block: idx2, fraction: frac2 };
    }

    function emit() {
      if (destroyed) return;
      curLoc = computeLocator();
      if (multi) {
        var pages = multiPages();
        curPage = clamp(curPage, 0, pages - 1);
        var mpct = pages > 1 ? (curPage / (pages - 1)) * 100 : 0;
        onRelocated({
          percent: Math.round(clamp(mpct, 0, 100) * 100) / 100,
          page: curPage + 1,
          total: pages
        });
        return;
      }
      var mt = maxTop();
      var s = wrap.scrollTop;
      var pct = mt > 0 ? clamp(s / mt * 100, 0, 100) : 0;
      pct = Math.round(pct * 100) / 100;
      if (paged) {
        var idx = curPageIndex();
        onRelocated({ percent: pct, page: idx + 1, total: pageCount() });
      } else {
        onRelocated({ percent: pct, page: 0, total: 0 });
      }
    }

    function scheduleEmit() {
      if (destroyed || rafId) return;
      rafId = requestAnimationFrame(function () { rafId = 0; if (!multi) emit(); });
    }

    function next() {
      if (destroyed) return;
      if (multi) {
        var pages = multiPages();
        if (curPage < pages - 1) {
          curPage += 1;
          applyMultiTranslate();
          emit();
        }
        return;
      }
      if (paged) {
        var idx = curPageIndex();
        var total = pageCount();
        if (idx < total - 1) {
          wrap.scrollTop = pagePos(idx + 1);
          emit();
        }
      } else {
        wrap.scrollTop = clampScroll(wrap.scrollTop + pageHeight() * 0.9);
        emit();
      }
    }

    function prev() {
      if (destroyed) return;
      if (multi) {
        if (curPage > 0) {
          curPage -= 1;
          applyMultiTranslate();
          emit();
        }
        return;
      }
      if (paged) {
        var idx = curPageIndex();
        if (idx > 0) {
          wrap.scrollTop = pagePos(idx - 1);
          emit();
        } else if (wrap.scrollTop > 0) {
          wrap.scrollTop = 0;
          emit();
        }
      } else {
        wrap.scrollTop = clampScroll(wrap.scrollTop - pageHeight() * 0.9);
        emit();
      }
    }

    function goTo(target) {
      if (destroyed) return;
      if (typeof target === 'number' && isFinite(target)) {
        if (multi) {
          var pages = multiPages();
          curPage = clamp(Math.round(clamp(target, 0, 100) / 100 * (pages - 1)), 0, pages - 1);
          applyMultiTranslate();
          emit();
          return;
        }
        wrap.scrollTop = clampScroll(clamp(target, 0, 100) / 100 * maxTop());
        emit();
        return;
      }
      if (target && typeof target === 'object') {
        applyLocator(target);
        emit();
      }
    }

    function reset() {
      if (destroyed) return;
      if (multi) {
        curPage = 0;
        applyMultiTranslate();
        emit();
        return;
      }
      wrap.scrollTop = 0;
      emit();
    }

    function setPrefs(nextPrefs) {
      if (destroyed) return;
      var loc = computeLocator();
      prefs = Object.assign({}, nextPrefs);
      var nextPaged = prefs.pageMode !== 'scroll';
      if (nextPaged !== paged) paged = nextPaged;
      syncClasses();
      void wrap.offsetHeight;
      void article.offsetWidth;
      applyLocator(loc);
      emit();
    }

    function onResize() {
      if (destroyed) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        resizeTimer = 0;
        if (destroyed) return;
        var loc = curLoc || computeLocator();
        syncClasses();
        void wrap.offsetHeight;
        applyLocator(loc);
        emit();
      }, 120);
    }

    var wheelAt = 0;
    function onWheel(ev) {
      if (destroyed || !paged) return;
      if (ev.ctrlKey || ev.metaKey) return;
      var dy = Number(ev.deltaY) || 0;
      var dx = Number(ev.deltaX) || 0;
      if (Math.abs(dy) < 1 && Math.abs(dx) < 1) return;
      ev.preventDefault();
      var now = Date.now();
      if (now - wheelAt < 320) return;
      wheelAt = now;
      if (dy > 0 || (dy === 0 && dx > 0)) next();
      else prev();
    }

    var ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(onResize);
      ro.observe(wrap);
    }
    window.addEventListener('resize', onResize);
    wrap.addEventListener('scroll', scheduleEmit, { passive: true });
    wrap.addEventListener('wheel', onWheel, { passive: false });

    /* ---- 划线 / 选中文字（TXT / MD） ---- */
    var highlights = [];
    var selTimer = 0;
    var selActive = false;
    var SEL_MAX = 2000;

    function plainRect(r) {
      return {
        left: r.left, top: r.top, right: r.right, bottom: r.bottom,
        width: r.width, height: r.height
      };
    }

    function rectOfRange(range) {
      try {
        var rects = range.getClientRects ? range.getClientRects() : null;
        var r = (rects && rects.length) ? rects[rects.length - 1] : range.getBoundingClientRect();
        return plainRect(r);
      } catch (e) {
        return { left: 8, top: 80, right: 8, bottom: 100, width: 0, height: 20 };
      }
    }

    function blockIndexFor(node) {
      var n = node;
      while (n && n !== article) {
        if (n.parentNode === article) {
          var idx = blocks.indexOf(n);
          return idx >= 0 ? idx : -1;
        }
        n = n.parentNode;
      }
      return -1;
    }

    function boundaryBlock(node, offset) {
      if (node === article) {
        var n = blocks.length;
        if (offset < 0) return 0;
        if (offset >= n) return n - 1;
        return offset;
      }
      return blockIndexFor(node);
    }

    function offsetWithin(block, container, offset) {
      try {
        var r = document.createRange();
        r.setStart(block, 0);
        r.setEnd(container, offset);
        return Math.min(block.textContent.length, r.toString().length);
      } catch (e) {
        return 0;
      }
    }

    function chapterForBlock(idx) {
      var out = '';
      for (var i = 0; i < toc.length; i += 1) {
        var it = toc[i];
        if (it && typeof it.block === 'number' && it.block <= idx) out = it.title || '';
      }
      return out;
    }

    function locatorFromRange(range) {
      var first = boundaryBlock(range.startContainer, range.startOffset);
      var last = boundaryBlock(range.endContainer, range.endOffset);
      var startIdx = 0;
      var endIdx = blocks.length - 1;
      var scan = false;
      if (first >= 0 && last >= 0) {
        startIdx = Math.min(first, last);
        endIdx = Math.max(first, last);
      } else {
        scan = true;
        endIdx = Math.min(blocks.length - 1, 99);
      }
      var ranges = [];
      var parts = [];
      var total = 0;
      var tooLong = false;
      var i, b, len, s, e;
      function take(idx) {
        if (tooLong) return;
        b = blocks[idx];
        if (!b) return;
        len = b.textContent.length;
        s = 0;
        e = len;
        try {
          if (!range.intersectsNode || !range.intersectsNode(b)) return;
        } catch (err) { return; }
        if (b.contains(range.startContainer)) s = offsetWithin(b, range.startContainer, range.startOffset);
        if (b.contains(range.endContainer)) e = offsetWithin(b, range.endContainer, range.endOffset);
        s = Math.max(0, Math.min(len, s));
        e = Math.max(0, Math.min(len, e));
        if (e <= s) return;
        if (ranges.length >= 100) { tooLong = true; return; }
        ranges.push({ block: idx, start: s, end: e });
        var piece = b.textContent.slice(s, e);
        if (total + piece.length > SEL_MAX + 1) {
          tooLong = true;
          piece = piece.slice(0, Math.max(0, SEL_MAX + 1 - total));
        }
        parts.push(piece);
        total += piece.length;
      }
      if (scan) {
        for (i = 0; i <= endIdx; i += 1) take(i);
      } else {
        for (i = startIdx; i <= endIdx; i += 1) take(i);
      }
      if (!ranges.length) return null;
      var text = parts.join('\n').replace(/[ \t]+\n/g, '\n').trim();
      if (!text) return null;
      if (text.length > SEL_MAX) tooLong = true;
      return {
        locator: { v: 1, ranges: ranges },
        text: text,
        tooLong: tooLong,
        block: ranges[0].block
      };
    }

    function selectionInfo() {
      var sel = null;
      try { sel = window.getSelection ? window.getSelection() : null; } catch (e) { sel = null; }
      if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
      var range = null;
      try { range = sel.getRangeAt(0); } catch (e) { return null; }
      if (!range || range.collapsed) return null;
      if (!article.contains(range.commonAncestorContainer)) return null;
      var loc = locatorFromRange(range);
      if (!loc) return null;
      return {
        text: loc.tooLong ? loc.text.slice(0, SEL_MAX + 1) : loc.text,
        locator: loc.locator,
        rect: rectOfRange(range),
        chapter: chapterForBlock(loc.block),
        tooLong: loc.tooLong
      };
    }

    function reportSelection() {
      if (destroyed) return;
      var info = selectionInfo();
      if (info) {
        selActive = true;
        onSelect(info);
      } else if (selActive) {
        selActive = false;
        onSelect(null);
      }
    }

    function scheduleSelection() {
      if (destroyed) return;
      if (selTimer) clearTimeout(selTimer);
      selTimer = setTimeout(function () {
        selTimer = 0;
        reportSelection();
      }, 150);
    }

    function onTextMouseUp() {
      if (destroyed) return;
      if (selTimer) clearTimeout(selTimer);
      selTimer = setTimeout(function () {
        selTimer = 0;
        reportSelection();
      }, 0);
    }

    function onTextContextMenu(ev) {
      if (destroyed) return;
      var info = selectionInfo();
      if (!info || !info.text) return;
      ev.preventDefault();
      onContextSave(info);
    }

    function unwrapMarks() {
      var marks = article.querySelectorAll('mark.tb-hl-mark');
      for (var i = marks.length - 1; i >= 0; i -= 1) {
        var m = marks[i];
        var parent = m.parentNode;
        if (!parent) continue;
        while (m.firstChild) parent.insertBefore(m.firstChild, m);
        parent.removeChild(m);
      }
      try { article.normalize(); } catch (e) {}
    }

    function wrapTextSegment(block, start, end, id) {
      if (!block) return false;
      var total = block.textContent.length;
      start = Math.round(Number(start) || 0);
      end = Math.round(Number(end) || 0);
      if (start < 0) start = 0;
      if (end > total) end = total;
      if (end <= start) return false;
      var walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null, false);
      var nodes = [];
      var pos = 0;
      var n = walker.nextNode();
      while (n) {
        var len = n.nodeValue ? n.nodeValue.length : 0;
        var ns = pos;
        var ne = pos + len;
        if (ne > start && ns < end) {
          nodes.push({
            node: n,
            from: Math.max(start, ns) - ns,
            to: Math.min(end, ne) - ns
          });
        }
        pos = ne;
        n = walker.nextNode();
      }
      var any = false;
      for (var i = nodes.length - 1; i >= 0; i -= 1) {
        var item = nodes[i];
        var textNode = item.node;
        if (!textNode.parentNode) continue;
        var mid = textNode;
        if (item.from > 0) {
          try { mid = textNode.splitText(item.from); } catch (e) { continue; }
        }
        var takeLen = item.to - item.from;
        if (takeLen <= 0) continue;
        if (takeLen < (mid.nodeValue ? mid.nodeValue.length : 0)) {
          try { mid.splitText(takeLen); } catch (e) {}
        }
        var mark = el('mark', 'tb-hl-mark');
        mark.setAttribute('data-hl-id', String(id));
        if (!mid.parentNode) continue;
        mid.parentNode.insertBefore(mark, mid);
        mark.appendChild(mid);
        any = true;
      }
      return any;
    }

    function renderHighlights() {
      if (destroyed) return;
      unwrapMarks();
      var list = highlights.slice().sort(function (a, b) {
        return (Number(a.id) || 0) - (Number(b.id) || 0);
      });
      for (var i = 0; i < list.length; i += 1) {
        var h = list[i] || {};
        var loc = h.locator || {};
        var ranges = (loc.v === 1 && Array.isArray(loc.ranges)) ? loc.ranges : [];
        for (var j = 0; j < ranges.length; j += 1) {
          var r = ranges[j] || {};
          var b = Math.round(Number(r.block));
          if (!(b >= 0 && b < blocks.length)) continue;
          wrapTextSegment(blocks[b], Number(r.start) || 0, Number(r.end) || 0, h.id);
        }
      }
    }

    function setHighlights(list) {
      if (destroyed) return;
      highlights = Array.isArray(list) ? list.slice() : [];
      renderHighlights();
    }

    function clearSelection() {
      try {
        var sel = window.getSelection ? window.getSelection() : null;
        if (sel && sel.rangeCount) {
          var range = sel.getRangeAt(0);
          if (article.contains(range.commonAncestorContainer)) sel.removeAllRanges();
        }
      } catch (e) {}
      if (selTimer) { clearTimeout(selTimer); selTimer = 0; }
      if (selActive) { selActive = false; onSelect(null); }
    }

    function onArticleClick(ev) {
      if (destroyed) return;
      var target = ev.target;
      var mark = target && target.closest ? target.closest('mark.tb-hl-mark') : null;
      if (!mark) return;
      ev.preventDefault();
      ev.stopPropagation();
      var id = Number(mark.getAttribute('data-hl-id')) || 0;
      if (!id) return;
      var rect = null;
      try { rect = plainRect(mark.getBoundingClientRect()); } catch (e) {}
      onHighlightClick({ id: id, rect: rect });
    }

    document.addEventListener('selectionchange', scheduleSelection);
    wrap.addEventListener('mouseup', onTextMouseUp);
    wrap.addEventListener('contextmenu', onTextContextMenu);
    article.addEventListener('click', onArticleClick);

    function destroy() {
      destroyed = true;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = 0;
      if (selTimer) clearTimeout(selTimer);
      selTimer = 0;
      if (ro) { try { ro.disconnect(); } catch (e) {} ro = null; }
      window.removeEventListener('resize', onResize);
      document.removeEventListener('selectionchange', scheduleSelection);
      wrap.removeEventListener('scroll', scheduleEmit);
      wrap.removeEventListener('wheel', onWheel);
      wrap.removeEventListener('mouseup', onTextMouseUp);
      wrap.removeEventListener('contextmenu', onTextContextMenu);
      article.removeEventListener('click', onArticleClick);
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    }

    var handle = {
      format: format,
      destroy: destroy,
      setPrefs: setPrefs,
      next: next,
      prev: prev,
      goTo: goTo,
      reset: reset,
      getLocator: function () { return curLoc || computeLocator(); },
      getToc: function () { return toc.slice(); },
      setHighlights: setHighlights,
      clearSelection: clearSelection
    };

    applyLocator(opts.locator || null);
    emit();
    onReady();
    return handle;
  }

  /* ======================================================================
   * PDF（pdf.js 单页渲染器）
   * ==================================================================== */
  var PDF_LIB = '/static/vendor/pdfjs/pdf.min.js';
  var PDF_WORKER = '/static/vendor/pdfjs/pdf.worker.min.js';
  var PDF_CMAPS = '/static/vendor/pdfjs/cmaps/';
  var PDF_FONTS = '/static/vendor/pdfjs/standard_fonts/';

  function normalizePdfError(err) {
    var status = err && err.status;
    if (status === 401) return new Error('登录已过期，请刷新页面重新登录。');
    if (status === 404) return new Error('这本书不存在或已经不在云盘里了。');
    if (status === 400) return new Error((err && err.message) || '这个路径不在电子书范围内。');
    if (status === 502 || status === 503) return new Error((err && err.message) || '云盘暂时没有返回 PDF 数据。');
    var name = (err && err.name) || '';
    if (name === 'PasswordException') return new Error('这份 PDF 有密码保护，暂时打不开。');
    if (name === 'InvalidPDFException') return new Error('这份 PDF 可能已损坏，打不开。');
    return new Error((err && err.message) || 'PDF 打开失败。');
  }

  function openPdf(opts) {
    return loadScript(PDF_LIB).then(function () {
      var pdfjsLib = window.pdfjsLib;
      if (!pdfjsLib) throw new Error('PDF 组件没有加载成功，请刷新重试。');
      pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER;
      var task = pdfjsLib.getDocument({
        url: streamUrl(opts.path),
        rangeChunkSize: 65536,
        disableAutoFetch: true,
        withCredentials: true,
        cMapUrl: PDF_CMAPS,
        cMapPacked: true,
        standardFontDataUrl: PDF_FONTS
      });
      var onProgress = opts.callbacks && opts.callbacks.onProgress;
      if (typeof onProgress === 'function' && task && typeof task === 'object') {
        task.onProgress = function (p) {
          var loaded = Number(p && p.loaded) || 0;
          var total = Number(p && p.total) || 0;
          onProgress({ loaded: loaded, total: total, ratio: total > 0 ? Math.min(1, loaded / total) : -1 });
        };
      }
      return task.promise.then(function (doc) {
        return buildPdf(opts, doc);
      }, function (err) {
        throw normalizePdfError(err);
      });
    });
  }

  function buildPdf(opts, doc) {
    var host = opts.host;
    var callbacks = opts.callbacks || {};
    var onRelocated = callbacks.onRelocated || noop;
    var onError = callbacks.onError || noop;
    var onReady = callbacks.onReady || noop;
    var destroyed = false;
    var numPages = Math.max(1, doc.numPages || 1);
    var loc0 = (opts.locator && typeof opts.locator === 'object') ? opts.locator : null;
    var pageNum = 1;
    if (loc0 && typeof loc0.page === 'number' && isFinite(loc0.page)) {
      pageNum = Math.round(clamp(loc0.page, 1, numPages));
    }
    var zoomMode = (loc0 && loc0.zoom === 'page') ? 'page' : 'width';
    var renderSeq = 0;
    var renderTask = null;
    var curLoc = { v: 1, page: pageNum, zoom: zoomMode };
    var resizeTimer = 0;

    var wrap = el('div', 'pdf-wrap');
    var scroller = el('div', 'pdf-scroll');
    var pageBox = el('div', 'pdf-page');
    var canvas = el('canvas', 'pdf-canvas');
    pageBox.appendChild(canvas);
    scroller.appendChild(pageBox);
    wrap.appendChild(scroller);
    host.appendChild(wrap);

    function percentOf(n) {
      return numPages > 1 ? ((n - 1) / (numPages - 1)) * 100 : 0;
    }

    function emit() {
      if (destroyed) return;
      curLoc = { v: 1, page: pageNum, zoom: zoomMode };
      onRelocated({
        percent: Math.round(percentOf(pageNum) * 100) / 100,
        page: pageNum,
        total: numPages
      });
    }

    function availableSize() {
      return {
        w: Math.max(120, scroller.clientWidth - 6),
        h: Math.max(120, scroller.clientHeight - 6)
      };
    }

    function renderPage(resetScroll) {
      if (destroyed) return Promise.resolve();
      renderSeq += 1;
      var seq = renderSeq;
      if (renderTask) {
        try { renderTask.cancel(); } catch (e) {}
        renderTask = null;
      }
      return doc.getPage(pageNum).then(function (page) {
        if (destroyed || seq !== renderSeq) return null;
        var avail = availableSize();
        var base = page.getViewport({ scale: 1 });
        var scale;
        if (zoomMode === 'page') {
          scale = Math.min(avail.w / base.width, avail.h / base.height);
        } else {
          scale = avail.w / base.width;
        }
        if (!isFinite(scale) || scale <= 0) scale = 1;
        var ratio = Math.min(window.devicePixelRatio || 1, 2);
        var vpCss = page.getViewport({ scale: scale });
        var vp = page.getViewport({ scale: scale * ratio });
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        canvas.style.width = Math.max(1, Math.floor(vpCss.width)) + 'px';
        canvas.style.height = Math.max(1, Math.floor(vpCss.height)) + 'px';
        var ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return null;
        var task = page.render({ canvasContext: ctx, viewport: vp });
        renderTask = task;
        return task.promise.then(function () {
          if (renderTask === task) renderTask = null;
          if (destroyed || seq !== renderSeq) return;
          if (resetScroll) scroller.scrollTop = 0;
          emit();
        }, function (err) {
          if (renderTask === task) renderTask = null;
          if (destroyed || seq !== renderSeq) return;
          if (err && err.name === 'RenderingCancelledException') return;
          onError(err);
        });
      }, function (err) {
        if (destroyed || seq !== renderSeq) return null;
        throw err;
      });
    }

    function next() {
      if (destroyed || pageNum >= numPages) return Promise.resolve();
      pageNum += 1;
      return renderPage(true);
    }

    function prev() {
      if (destroyed || pageNum <= 1) return Promise.resolve();
      pageNum -= 1;
      return renderPage(true);
    }

    function goTo(target) {
      if (destroyed) return Promise.resolve();
      var nextPage = pageNum;
      if (typeof target === 'number' && isFinite(target)) {
        nextPage = 1 + Math.round(clamp(target, 0, 100) / 100 * (numPages - 1));
      } else if (target && typeof target === 'object') {
        if (typeof target.page === 'number' && isFinite(target.page)) {
          nextPage = Math.round(target.page);
        } else if (typeof target.percent === 'number' && isFinite(target.percent)) {
          nextPage = 1 + Math.round(clamp(target.percent, 0, 100) / 100 * (numPages - 1));
        }
      }
      nextPage = Math.round(clamp(nextPage, 1, numPages));
      if (nextPage === pageNum) {
        emit();
        return Promise.resolve();
      }
      pageNum = nextPage;
      return renderPage(true);
    }

    function reset() {
      if (destroyed) return Promise.resolve();
      pageNum = 1;
      return renderPage(true);
    }

    function setZoomMode(mode) {
      var m = mode === 'page' ? 'page' : 'width';
      if (destroyed || m === zoomMode) return Promise.resolve();
      zoomMode = m;
      return renderPage(false);
    }

    var tocCache = null;

    function destToPage(dest) {
      if (!dest) return Promise.resolve(0);
      if (typeof dest === 'string') {
        return doc.getDestination(dest).then(destToPage, function () { return 0; });
      }
      if (!Array.isArray(dest) || !dest.length) return Promise.resolve(0);
      var ref = dest[0];
      if (typeof ref === 'number' && isFinite(ref)) return Promise.resolve(Math.floor(ref) + 1);
      if (typeof ref === 'string') return destToPage(ref);
      if (ref && typeof ref === 'object') {
        try {
          return doc.getPageIndex(ref).then(function (idx) { return idx + 1; }, function () { return 0; });
        } catch (e) {
          return Promise.resolve(0);
        }
      }
      return Promise.resolve(0);
    }

    function flattenOutline(items, depth, out) {
      var list = items || [];
      var chain = Promise.resolve();
      list.forEach(function (item) {
        if (!item) return;
        chain = chain.then(function () {
          if (out.length >= 300) return null;
          return destToPage(item.dest).then(function (p) {
            out.push({
              kind: 'toc',
              title: String(item.title || '').trim().slice(0, 120) || '未命名章节',
              depth: depth,
              page: p > 0 ? Math.round(clamp(p, 1, numPages)) : 0
            });
          });
        }).then(function () {
          if (item.items && item.items.length && out.length < 300 && depth < 8) {
            return flattenOutline(item.items, depth + 1, out);
          }
          return null;
        });
      });
      return chain;
    }

    function getToc() {
      if (tocCache) return Promise.resolve(tocCache);
      return doc.getOutline().then(function (outline) {
        if (!outline || !outline.length) {
          tocCache = [];
          return tocCache;
        }
        var out = [];
        return flattenOutline(outline, 0, out).then(function () {
          tocCache = out;
          return out;
        });
      }, function () {
        tocCache = [];
        return tocCache;
      });
    }

    function onResize() {
      if (destroyed) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        resizeTimer = 0;
        if (destroyed) return;
        renderPage(false);
      }, 150);
    }

    var ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(onResize);
      ro.observe(scroller);
    }
    window.addEventListener('resize', onResize);

    function destroy() {
      destroyed = true;
      renderSeq += 1;
      if (renderTask) {
        try { renderTask.cancel(); } catch (e) {}
        renderTask = null;
      }
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = 0;
      if (ro) { try { ro.disconnect(); } catch (e) {} ro = null; }
      window.removeEventListener('resize', onResize);
      try { doc.destroy(); } catch (e) {}
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    }

    var handle = {
      format: 'pdf',
      destroy: destroy,
      setPrefs: function (nextPrefs) { opts.prefs = nextPrefs; },
      next: next,
      prev: prev,
      goTo: goTo,
      reset: reset,
      setZoomMode: setZoomMode,
      getLocator: function () { return curLoc; },
      getToc: getToc
    };

    return renderPage(true).then(function () {
      if (destroyed) return handle;
      onReady();
      return handle;
    });
  }

  /* ======================================================================
   * EPUB（epub.js + JSZip，禁用书内脚本）
   * ==================================================================== */
  var JSZIP_LIB = '/static/vendor/jszip/jszip.min.js';
  var EPUB_LIB = '/static/vendor/epubjs/epub.min.js';
  var EPUB_MAX_BYTES = 150 * 1024 * 1024;
  var EPUB_THEME = 'tb-reader';

  function openEpub(opts) {
    return loadScript(JSZIP_LIB).then(function () {
      return loadScript(EPUB_LIB);
    }).then(function () {
      if (typeof window.ePub !== 'function') throw new Error('EPUB 组件没有加载成功，请刷新重试。');
      var onProgress = opts.callbacks && opts.callbacks.onProgress;
      return fetchBookBytes(opts.path, opts.meta || null, onProgress);
    }).then(function (buffer) {
      if (buffer.byteLength > EPUB_MAX_BYTES) {
        throw new Error('这本书太大了（超过 150MB），暂时打不开。');
      }
      return buildEpub(opts, buffer);
    });
  }

  function buildEpub(opts, buffer) {
    var host = opts.host;
    var prefs = Object.assign({}, opts.prefs);
    var callbacks = opts.callbacks || {};
    var onRelocated = callbacks.onRelocated || noop;
    var onError = callbacks.onError || noop;
    var onReady = callbacks.onReady || noop;
    var onTap = callbacks.onTap || noop;
    var onKey = callbacks.onKey || noop;
    var onSelect = callbacks.onSelect || noop;
    var onHighlightClick = callbacks.onHighlightClick || noop;
    var onContextSave = callbacks.onContextSave || noop;
    var meta = opts.meta || null;
    var locFp = (buffer.byteLength || 0) + ':' + String((meta && meta.modified) || '');
    var destroyed = false;
    var book = null;
    var rendition = null;
    var locationsReady = false;
    var tocCache = null;
    var curLoc = { v: 1, cfi: '', href: '', spine: 0 };
    var startLoc = (opts.locator && typeof opts.locator === 'object') ? opts.locator : null;
    var highlights = [];
    var appliedHl = [];
    var selActive = false;
    var SEL_MAX = 2000;

    function frameOffset(contents) {
      try {
        var frame = contents && contents.window && contents.window.frameElement;
        if (!frame) return { left: 0, top: 0 };
        var r = frame.getBoundingClientRect();
        return { left: r.left, top: r.top };
      } catch (e) {
        return { left: 0, top: 0 };
      }
    }

    function elementRect(contents, node) {
      try {
        var r = node.getBoundingClientRect();
        var off = frameOffset(contents);
        return {
          left: off.left + r.left, top: off.top + r.top,
          right: off.left + r.right, bottom: off.top + r.bottom,
          width: r.width, height: r.height
        };
      } catch (e) {
        return { left: 8, top: 80, right: 8, bottom: 100, width: 0, height: 20 };
      }
    }

    function chapterForHref(href) {
      var h = String(href || '').split('#')[0];
      if (!h) return '';
      var list = tocCache || [];
      var base = h.split('/').pop() || h;
      var baseOut = '';
      for (var i = 0; i < list.length; i += 1) {
        var it = list[i] || {};
        var th = String(it.href || '').split('#')[0];
        if (!th) continue;
        if (th === h) return it.title || '';
        if ((th.split('/').pop() || th) === base) baseOut = it.title || baseOut;
      }
      return baseOut;
    }

    function epubSelection(contents, forcedCfi) {
      if (!contents || !contents.window) return null;
      var sel = null;
      var range = null;
      try {
        sel = contents.window.getSelection();
        if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
        range = sel.getRangeAt(0);
      } catch (e) {
        return null;
      }
      if (!range || range.collapsed) return null;
      var cfi = '';
      try {
        if (typeof contents.cfiFromRange === 'function') cfi = contents.cfiFromRange(range) || '';
      } catch (e) { cfi = ''; }
      if (!cfi) cfi = forcedCfi || '';
      if (!cfi) return null;
      var text = '';
      try { text = String(sel.toString() || '').replace(/\r\n?/g, '\n').trim(); } catch (e) { text = ''; }
      if (!text) return null;
      var tooLong = false;
      if (text.length > SEL_MAX) {
        tooLong = true;
        text = text.slice(0, SEL_MAX + 1);
      }
      var href = '';
      try { href = (contents.section && contents.section.href) || ''; } catch (e) {}
      return {
        text: text,
        tooLong: tooLong,
        locator: { v: 1, cfiRange: cfi },
        rect: elementRect(contents, range),
        chapter: chapterForHref(href)
      };
    }

    function reportEpubSelection(info) {
      if (destroyed) return;
      if (info) {
        selActive = true;
        onSelect(info);
      } else if (selActive) {
        selActive = false;
        onSelect(null);
      }
    }

    function clearRenditionHighlights() {
      var r = rendition;
      if (r && r.annotations) {
        for (var i = 0; i < appliedHl.length; i += 1) {
          try { r.annotations.remove(appliedHl[i], 'highlight'); } catch (e) {}
        }
      }
      appliedHl = [];
    }

    function renderHighlights() {
      if (destroyed || !rendition || !rendition.annotations) return;
      clearRenditionHighlights();
      var r = rendition;
      var list = highlights.slice().sort(function (a, b) {
        return (Number(a.id) || 0) - (Number(b.id) || 0);
      });
      for (var i = 0; i < list.length; i += 1) {
        var h = list[i] || {};
        var loc = h.locator || {};
        var cfi = (loc.v === 1 && typeof loc.cfiRange === 'string') ? loc.cfiRange : '';
        if (!cfi) continue;
        try {
          r.annotations.highlight(cfi, { id: h.id }, null, 'tb-hl-mark', {
            fill: '#ffd640',
            'fill-opacity': '0.36',
            'mix-blend-mode': 'multiply'
          });
          appliedHl.push(cfi);
        } catch (e) {}
      }
    }

    function setHighlights(list) {
      if (destroyed) return;
      highlights = Array.isArray(list) ? list.slice() : [];
      renderHighlights();
    }

    function clearSelection() {
      if (rendition) {
        try {
          var all = rendition.getContents();
          for (var i = 0; i < all.length; i += 1) {
            var c = all[i];
            try {
              var s = c.window && c.window.getSelection();
              if (s && s.rangeCount) s.removeAllRanges();
            } catch (e) {}
          }
        } catch (e) {}
      }
      if (selActive) {
        selActive = false;
        onSelect(null);
      }
    }

    function highlightIdFor(mark, cfiAttr) {
      var id = Number(mark && mark.getAttribute ? mark.getAttribute('data-id') : 0) || 0;
      if (id) return id;
      if (!cfiAttr) return 0;
      for (var i = 0; i < highlights.length; i += 1) {
        var h = highlights[i] || {};
        var loc = h.locator || {};
        if (loc.cfiRange === cfiAttr) return Number(h.id) || 0;
      }
      return 0;
    }

    var wrap = el('div', 'epub-wrap');
    var viewer = el('div', 'epub-view');
    wrap.appendChild(viewer);
    host.appendChild(wrap);

    try {
      book = window.ePub(buffer);
    } catch (e) {
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      return Promise.reject(new Error('这本 EPUB 可能已损坏，暂时打不开。'));
    }

    function flowOf(p) {
      return p.pageMode === 'scroll' ? 'scrolled-doc' : 'paginated';
    }

    function layoutColumns(p) {
      if (p.pageMode === 'scroll') return 1;
      return Math.round(clamp(Number(p.columns) || 1, 1, 3));
    }

    function patchViewExpand(manager) {
      var V = manager && manager.View;
      if (!V || !V.prototype || V.prototype.__tbExpandPatched) return;
      var orig = V.prototype.expand;
      V.prototype.expand = function () {
        var layout = this.layout;
        if (layout && layout.divisor === 3 && layout.name === 'reflowable' &&
            this.settings.axis === 'horizontal' && this.iframe && !this._expanding) {
          this._expanding = true;
          var w = this.lockedWidth;
          var h = this.lockedHeight;
          var tw = this.contents.textWidth();
          var d = layout.delta || layout.width;
          if (d > 0 && tw % d > 0) w = Math.ceil(tw / d) * d;
          else w = tw;
          if (this._needsReframe || w != this._width || h != this._height) this.reframe(w, h);
          this._expanding = false;
          return;
        }
        return orig.apply(this, arguments);
      };
      V.prototype.__tbExpandPatched = true;
    }

    function applyColumnLayout(r, cols) {
      var manager = r && r.manager;
      var layout = r && (r.layout || (manager && manager.layout));
      if (!manager || !layout) return;
      if (cols !== 3 || layout.name !== 'reflowable' || layout._flow !== 'paginated') return;
      if (layout.__tbCols !== 3) {
        layout.calculate = function (width, height, gap) {
          var a = 1, h = gap || 0, l = width, c = height, u = Math.floor(l / 12);
          a = this._spread && l >= this._minSpreadWidth ? 3 : 1;
          if (this.name === 'reflowable' && this._flow === 'paginated' && !(gap >= 0)) {
            h = u % 3 === 0 ? u : u - (u % 3);
          }
          if (this.name === 'pre-paginated') h = 0;
          var n, rr;
          if (a > 1) { n = l / a - h; rr = n + h; } else { n = l; rr = l; }
          if (this.name === 'pre-paginated' && a > 1) l = n;
          var s = n * a + h, o = l;
          this.width = l;
          this.height = c;
          this.spreadWidth = s;
          this.pageWidth = rr;
          this.delta = o;
          this.columnWidth = n;
          this.gap = h;
          this.divisor = a;
          this.__tbCols = 3;
          this.update({ width: l, height: c, spreadWidth: s, pageWidth: rr, delta: o, columnWidth: n, gap: h, divisor: a });
        };
      }
      if (manager.viewSettings) manager.viewSettings.forceEvenPages = false;
      try {
        var all = manager.views && manager.views.all ? manager.views.all() : [];
        for (var i = 0; i < all.length; i += 1) {
          if (all[i] && all[i].settings) all[i].settings.forceEvenPages = false;
        }
      } catch (e) {}
      patchViewExpand(manager);
      try {
        if (manager.stage) manager.updateLayout();
      } catch (e) {}
    }

    function applyTheme() {
      if (!rendition) return;
      var colors = Core.paletteColors(prefs.palette);
      var stack = Core.fontStack(prefs.fontFamily);
      var fsPx = Number(prefs.fontSize) || 20;
      var lh = String(Number(prefs.lineHeight) || 1.8);
      var themes = rendition.themes;
      if (prefs.epubKeepBookStyle) {
        themes.register('tb-keep', {
          'body': { 'font-size': fsPx + 'px', 'line-height': lh },
          'img': { 'max-width': '100%', 'height': 'auto' },
          '.tb-hl-mark, .tb-hl-mark *': { 'cursor': 'pointer' }
        });
        themes.select('tb-keep');
        themes.override('line-height', lh, true);
        themes.fontSize(fsPx);
      } else {
        themes.register(EPUB_THEME, {
          'html': { 'background': colors.bg + ' !important' },
          'body': {
            'color': colors.text + ' !important',
            'background': colors.bg + ' !important',
            'font-family': stack + ' !important',
            'font-size': fsPx + 'px !important',
            'line-height': lh + ' !important',
            'text-align': 'left !important',
            'padding': '0 !important',
            'margin': '0 !important',
            'max-width': 'none !important'
          },
          'p, div, span, li, td, th, dt, dd, blockquote, figcaption, section, article, h1, h2, h3, h4, h5, h6': {
            'color': colors.text + ' !important',
            'background-color': 'transparent !important',
            'font-family': stack + ' !important'
          },
          'a, a:visited': { 'color': colors.accent + ' !important' },
          'blockquote, hr': { 'border-color': colors.line + ' !important' },
          'img, svg, image': { 'max-width': '100% !important', 'height': 'auto !important' },
          '.tb-hl-mark, .tb-hl-mark *': { 'cursor': 'pointer' },
          '::selection': { 'background': 'rgba(138,106,63,.28) !important' }
        });
        themes.select(EPUB_THEME);
        themes.override('color', colors.text, true);
        themes.override('background', colors.bg, true);
        themes.override('font-family', stack, true);
        themes.override('line-height', lh, true);
        themes.fontSize(fsPx);
      }
      if (typeof themes.update === 'function') {
        try { themes.update(); } catch (e) {}
      }
    }

    function percentNow() {
      if (!locationsReady || !curLoc.cfi) return null;
      try {
        var val = book.locations.percentageFromCfi(curLoc.cfi);
        if (typeof val !== 'number' || !isFinite(val)) return null;
        return Math.round(clamp(val * 100, 0, 100) * 100) / 100;
      } catch (e) {
        return null;
      }
    }

    function emit() {
      if (destroyed) return;
      onRelocated({ percent: percentNow(), page: 0, total: 0 });
    }

    function readCurrentLocation() {
      try {
        var loc = rendition.currentLocation();
        if (loc && loc.start) {
          curLoc = {
            v: 1,
            cfi: loc.start.cfi || '',
            href: loc.start.href || '',
            spine: (typeof loc.start.index === 'number' && isFinite(loc.start.index)) ? loc.start.index : 0
          };
        }
      } catch (e) {}
    }

    function bindContent(contents) {
      var doc = contents && contents.document;
      var win = contents && contents.window;
      if (!doc || !win) return;
      var touch = null;
      var lastSwipeAt = 0;
      var selTimer = 0;

      doc.addEventListener('click', function (ev) {
        if (destroyed) return;
        var target = ev.target;
        var mark = (target && target.closest)
          ? target.closest('.tb-hl-mark, [ref="tb-hl-mark"]')
          : null;
        if (mark) {
          ev.preventDefault();
          ev.stopPropagation();
          var cfiAttr = mark.getAttribute('data-epubcfi') || '';
          var id = highlightIdFor(mark, cfiAttr);
          if (id) onHighlightClick({ id: id, rect: elementRect(contents, mark) });
          return;
        }
        if (Date.now() - lastSwipeAt < 400) return;
        try {
          if (win.getSelection && String(win.getSelection())) return;
        } catch (e) {}
        if (!target || !target.closest) return;
        var anchor = target.closest('a[href]');
        if (anchor) {
          var href = anchor.getAttribute('href') || '';
          if (/^(https?:|mailto:|tel:)/i.test(href)) {
            ev.preventDefault();
            ev.stopPropagation();
            try { window.open(href, '_blank', 'noopener,noreferrer'); } catch (e) {}
          }
          return;
        }
        if (target.closest('button,input,textarea,select,label')) return;
        var w = win.innerWidth || 1;
        var x = ev.clientX;
        if (x < w * 0.25) onTap('prev');
        else if (x > w * 0.75) onTap('next');
        else onTap('toggle');
      }, true);

      doc.addEventListener('selectionchange', function () {
        if (destroyed) return;
        if (selTimer) clearTimeout(selTimer);
        selTimer = setTimeout(function () {
          selTimer = 0;
          if (destroyed) return;
          var sel = null;
          try { sel = win.getSelection(); } catch (e) {}
          if (sel && sel.rangeCount && !sel.isCollapsed) return;
          reportEpubSelection(null);
        }, 160);
      });

      doc.addEventListener('contextmenu', function (ev) {
        if (destroyed) return;
        var info = epubSelection(contents);
        if (!info || !info.text) return;
        ev.preventDefault();
        onContextSave(info);
      });

      win.addEventListener('touchstart', function (ev) {
        if (!ev.touches || ev.touches.length !== 1) { touch = null; return; }
        var t = ev.touches[0];
        touch = { x: t.clientX, y: t.clientY };
      }, { passive: true });

      win.addEventListener('touchend', function (ev) {
        if (!touch || !ev.changedTouches || !ev.changedTouches.length) return;
        var t = ev.changedTouches[0];
        var dx = t.clientX - touch.x;
        var dy = t.clientY - touch.y;
        touch = null;
        if (!(Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4)) return;
        lastSwipeAt = Date.now();
        try {
          if (win.getSelection && String(win.getSelection())) return;
        } catch (e) {}
        onTap(dx < 0 ? 'next' : 'prev');
      }, { passive: true });

      doc.addEventListener('keydown', function (ev) {
        if (destroyed) return;
        var t = ev.target;
        var tag = (t && t.tagName) || '';
        var editable = false;
        try {
          editable = !!(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tag)));
        } catch (e) {}
        if (typeof onKey === 'function') onKey(ev, tag, editable);
      });

      var wheelAt = 0;
      win.addEventListener('wheel', function (ev) {
        if (destroyed || prefs.pageMode === 'scroll') return;
        if (ev.ctrlKey || ev.metaKey) return;
        var dy = Number(ev.deltaY) || 0;
        var dx = Number(ev.deltaX) || 0;
        if (Math.abs(dy) < 1 && Math.abs(dx) < 1) return;
        ev.preventDefault();
        var now = Date.now();
        if (now - wheelAt < 320) return;
        wheelAt = now;
        if (dy > 0 || (dy === 0 && dx > 0)) next();
        else prev();
      }, { passive: false });
    }

    function bindRenditionEvents(rend) {
      rend.on('relocated', function (location) {
        if (destroyed || rend !== rendition) return;
        var start = (location && location.start) || {};
        curLoc = {
          v: 1,
          cfi: start.cfi || '',
          href: start.href || '',
          spine: (typeof start.index === 'number' && isFinite(start.index)) ? start.index : 0
        };
        emit();
      });
      rend.hooks.content.register(function (contents) {
        if (destroyed || rend !== rendition) return;
        bindContent(contents);
      });
      rend.on('selected', function (cfiRange, contents) {
        if (destroyed || rend !== rendition) return;
        var info = epubSelection(contents, cfiRange);
        if (info) reportEpubSelection(info);
      });
    }

    function createRendition() {
      var cols = layoutColumns(prefs);
      var r = book.renderTo(viewer, {
        flow: flowOf(prefs),
        width: '100%',
        height: '100%',
        spread: cols >= 2 ? 'auto' : 'none',
        minSpreadWidth: 760,
        allowScriptedContent: false
      });
      rendition = r;
      appliedHl = [];
      applyTheme();
      bindRenditionEvents(r);
      renderHighlights();
      Promise.resolve(r.started).then(function () {
        if (destroyed || rendition !== r) return;
        applyColumnLayout(r, cols);
      }, function () {});
      return r;
    }

    function targetList(loc, fallbackToFirst) {
      var list = [];
      if (loc && typeof loc === 'object') {
        if (loc.cfi) list.push(loc.cfi);
        if (loc.href) list.push(loc.href);
        if (typeof loc.spine === 'number' && isFinite(loc.spine)) {
          try {
            var item = book.spine.get(Math.round(loc.spine));
            if (item && item.href) list.push(item.href);
          } catch (e) {}
        }
      }
      if (fallbackToFirst) list.push(null);
      return list;
    }

    function displayLoc(loc, fallbackToFirst) {
      var tries = targetList(loc, fallbackToFirst);
      if (!tries.length) return Promise.resolve();
      var i = 0;
      function attempt() {
        if (destroyed || !rendition) return Promise.resolve();
        if (i >= tries.length) return Promise.resolve();
        var target = tries[i];
        i += 1;
        var p;
        try {
          p = (target === null) ? rendition.display() : rendition.display(target);
        } catch (e) {
          return attempt();
        }
        return Promise.resolve(p).catch(function () { return attempt(); });
      }
      return attempt();
    }

    function startLocations() {
      var fp = locFp;
      Core.cacheGetLoc(opts.path, fp).then(function (json) {
        if (destroyed) return true;
        if (json) {
          try {
            book.locations.load(json);
            if (book.locations.length && book.locations.length() > 0) {
              locationsReady = true;
              emit();
              return true;
            }
          } catch (e) {}
        }
        return false;
      }).then(function (done) {
        if (destroyed || done) return;
        try {
          var gen = book.locations.generate(1600);
          Promise.resolve(gen).then(function () {
            if (destroyed) return;
            locationsReady = true;
            emit();
            try {
              Core.cachePutLoc(opts.path, fp, book.locations.save());
            } catch (e) {}
          }, function () {});
        } catch (e) {}
      });
    }

    function next() {
      if (destroyed || !rendition) return Promise.resolve();
      return Promise.resolve(rendition.next()).catch(function () {});
    }

    function prev() {
      if (destroyed || !rendition) return Promise.resolve();
      return Promise.resolve(rendition.prev()).catch(function () {});
    }

    function goTo(target) {
      if (destroyed || !rendition) return Promise.resolve();
      if (typeof target === 'number' && isFinite(target)) {
        if (!locationsReady) return Promise.resolve();
        var cfi = null;
        try { cfi = book.locations.cfiFromPercentage(clamp(target, 0, 100) / 100); } catch (e) { cfi = null; }
        if (!cfi) return Promise.resolve();
        return displayLoc({ cfi: cfi }, false);
      }
      if (target && typeof target === 'object') {
        if (target.kind === 'toc' && target.href) {
          return displayLoc({ href: target.href }, false);
        }
        if (target.cfi || target.href || typeof target.spine === 'number') {
          return displayLoc(target, false);
        }
      }
      return Promise.resolve();
    }

    function reset() {
      if (destroyed || !rendition) return Promise.resolve();
      return Promise.resolve(rendition.display()).catch(function () {});
    }

    function setPrefs(nextPrefs) {
      if (destroyed) return Promise.resolve();
      var np = Object.assign({}, nextPrefs);
      var flowChanged = (prefs.pageMode === 'scroll') !== (np.pageMode === 'scroll');
      var colsChanged = layoutColumns(prefs) !== layoutColumns(np);
      prefs = np;
      if (!rendition) return Promise.resolve();
      if (!flowChanged && !colsChanged) {
        applyTheme();
        return Promise.resolve();
      }
      var loc = Object.assign({}, curLoc);
      var old = rendition;
      rendition = null;
      try { old.destroy(); } catch (e) {}
      while (viewer.firstChild) viewer.removeChild(viewer.firstChild);
      createRendition();
      return displayLoc(loc, false).then(function () {
        if (destroyed) return;
        emit();
      });
    }

    function getToc() {
      if (tocCache) return Promise.resolve(tocCache);
      return book.loaded.navigation.then(function (nav) {
        var out = [];
        function walk(items, depth) {
          var list = items || [];
          for (var i = 0; i < list.length && out.length < 300; i += 1) {
            var it = list[i] || {};
            var title = String(it.label || '').trim().slice(0, 120) || '未命名章节';
            var href = String(it.href || '');
            if (href) out.push({ kind: 'toc', href: href, title: title, depth: depth });
            if (it.subitems && it.subitems.length && depth < 6) walk(it.subitems, depth + 1);
          }
        }
        walk(nav && nav.toc, 0);
        tocCache = out;
        return out;
      }, function () {
        tocCache = [];
        return tocCache;
      });
    }

    function destroy() {
      destroyed = true;
      var r = rendition;
      rendition = null;
      if (r) { try { r.destroy(); } catch (e) {} }
      if (book && typeof book.destroy === 'function') {
        try { book.destroy(); } catch (e) {}
      }
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    }

    var handle = {
      format: 'epub',
      destroy: destroy,
      setPrefs: setPrefs,
      next: next,
      prev: prev,
      goTo: goTo,
      reset: reset,
      getLocator: function () { return curLoc; },
      getToc: getToc,
      setHighlights: setHighlights,
      clearSelection: clearSelection
    };

    return book.ready.then(function () {
      if (destroyed) return null;
      createRendition();
      return displayLoc(startLoc, true);
    }, function () {
      throw new Error('这本 EPUB 可能已损坏或加密，暂时打不开。');
    }).then(function () {
      if (destroyed) return handle;
      if (!curLoc.cfi && !curLoc.href) readCurrentLocation();
      startLocations();
      getToc();
      emit();
      onReady();
      return handle;
    });
  }

  window.TBBookEngines = {
    createTextEngine: function () {
      return { open: function (opts) { return openText(opts); } };
    },
    createPdfEngine: function () {
      return { open: function (opts) { return openPdf(opts); } };
    },
    createEpubEngine: function () {
      return { open: function (opts) { return openEpub(opts); } };
    }
  };
})();
