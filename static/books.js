/* static/books.js — 电子书书架 + 阅读器控制器
 * 书架：全部 / 最近在读 / 收藏，面包屑下钻，URL ?path= & ?book= 状态。
 * 阅读器：三种引擎统一调度、工具栏/抽屉/设置、续读提示、1.5s 防抖保存进度。
 * 所有动态 DOM 都用 TBBooksCore.el 创建，不使用 HTML 字符串。
 */
(function () {
  'use strict';

  var Core = window.TBBooksCore;
  var el = Core.el;
  var clamp = Core.clamp;

  var $ = function (id) { return document.getElementById(id); };

  var libView, libSub, libBanner, libBannerText, libRetry, crumbsRow, crumbs, refreshBtn;
  var listTitle, listHint, bookList, libEmpty, toastEl, toastText, toastLink;
  var readerView, rStage, rHost, rTop, rBack, rTitle, rFav, rTocBtn, rSetBtn, rHlBtn, rBottom;
  var rPrev, rSlider, rNext, rProgress, rMask, tocDrawer, tocClose, tocList;
  var hlDrawer, hlClose, hlList, rSelBar, selHl, selNote, selCopy, rHlPop, hlNote, hlDel;
  var rSidePrev, rSideNext;
  var setDrawer, setClose, palRow, brightRange, brightVal, warmRange, warmVal;
  var fontRange, fontVal, fontMinus, fontPlus, lineRange, lineVal, charsRange, charsVal;
  var fontRow, modeRow, pdfSec, pdfZoomRow, pdfInvert, txtSec, txtIndent, epubSec, epubKeep;
  var colSec, colRow, colVal, colNote;
  var rResume, rResumeText, rRestart, rResumeOk, rLoading, rError, rErrorText, rErrorClose;

  var state = {
    tab: 'all',
    path: '',
    root: '/',
    crumbs: [],
    prefs: Core.loadPrefs(),
    toc: null,
    // 阅读器
    open: false,
    book: null,
    engine: null,
    engineFormat: '',
    zoomMode: 'width',
    ready: false,
    progress: null,
    saved: null,
    token: 0,
    chromeHidden: false,
    drawer: '',
    draggingSlider: false,
    lastSwipeAt: 0,
    lastSavedKey: '',
    savePending: false,
    tocSeq: 0,
    highlights: [],
    hlLoaded: false,
    hlSeq: 0,
    selInfo: null,
    hlTarget: null
  };

  var listSeq = 0;
  var toastTimer = 0;
  var saveTimer = 0;
  var resumeTimer = 0;
  var touchStart = null;

  /* ------------------------------------------------------------ 小工具 */
  function toast(msg, linkHref) {
    if (!toastEl) return;
    if (toastText) toastText.textContent = msg;
    else toastEl.textContent = msg;
    if (toastLink) {
      if (linkHref) {
        toastLink.setAttribute('href', linkHref);
        toastLink.hidden = false;
        toastEl.classList.add('with-link');
      } else {
        toastLink.hidden = true;
        toastEl.classList.remove('with-link');
      }
    }
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = 0;
      toastEl.classList.remove('show');
    }, linkHref ? 4200 : 2400);
  }

  function truncate(text, n) {
    var s = String(text || '');
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  function formatFromPath(p) {
    var m = /\.([a-z0-9]+)$/i.exec(String(p || ''));
    if (!m) return '';
    var ext = m[1].toLowerCase();
    if (ext === 'pdf') return 'pdf';
    if (ext === 'epub') return 'epub';
    if (ext === 'txt') return 'txt';
    if (ext === 'md' || ext === 'markdown') return 'md';
    return '';
  }

  function titleFromPath(p) {
    var name = String(p || '').replace(/\/+$/, '').split('/').pop() || '';
    return name.replace(/\.[a-z0-9]+$/i, '') || name || '电子书';
  }

  function postJson(url, payload) {
    return Core.fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  /* ------------------------------------------------------------ 书架：提示 */
  function showBanner(msg) {
    libBannerText.textContent = msg || '';
    libBanner.hidden = false;
  }
  function hideBanner() {
    libBanner.hidden = true;
  }
  function showLoading(msg) {
    rLoading.firstChild.textContent = msg || '正在加载…';
    rLoading.hidden = false;
  }
  function hideLoading() {
    rLoading.hidden = true;
  }
  function hideError() {
    rError.hidden = true;
  }
  function hideResume() {
    rResume.hidden = true;
    if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = 0; }
  }

  function renderEmpty(title, text) {
    while (bookList.firstChild) bookList.removeChild(bookList.firstChild);
    bookList.hidden = true;
    while (libEmpty.firstChild) libEmpty.removeChild(libEmpty.firstChild);
    libEmpty.appendChild(el('b', '', title));
    libEmpty.appendChild(document.createTextNode(text || ''));
    libEmpty.hidden = false;
  }

  /* ------------------------------------------------------------ 书架：加载 */
  function loadStatus() {
    return Core.fetchJson('/books/api/status').then(function (data) {
      if (data.root) state.root = data.root;
      if (!data.configured) {
        showBanner(data.error || '还没有配置 ALIST_PASSWORD，电子书暂时无法读取阿里云盘。');
      } else if (!data.connected) {
        showBanner(data.error || '电子书暂时连不上云盘。');
      } else {
        hideBanner();
        var root = data.root || '/';
        libSub.textContent = '阿里云盘 · ' + (root === '/' ? '整个云盘' : root) + ' · 只读阅读 · 护眼排版';
      }
      return data;
    }).catch(function (err) {
      showBanner((err && err.message) || '电子书状态检查失败。');
      return null;
    });
  }

  function renderCrumbs() {
    while (crumbs.firstChild) crumbs.removeChild(crumbs.firstChild);
    var list = state.crumbs || [];
    list.forEach(function (c, i) {
      if (i > 0) crumbs.appendChild(el('span', 'crumb-sep', '/'));
      var last = i === list.length - 1;
      var btn = el('button', 'crumb' + (last ? ' on' : ''), c.name);
      btn.type = 'button';
      btn.title = c.path;
      if (last) {
        btn.disabled = true;
      } else {
        btn.addEventListener('click', function () { navigate(i === 0 ? '' : c.path); });
      }
      crumbs.appendChild(btn);
    });
  }

  function loadList(refresh) {
    listSeq += 1;
    var seq = listSeq;
    renderCrumbs();
    return Core.fetchJson('/books/api/list?path=' + encodeURIComponent(state.path) + '&refresh=' + (refresh ? 1 : 0))
      .then(function (data) {
        if (seq !== listSeq) return;
        hideBanner();
        if (data.root) state.root = data.root;
        state.crumbs = data.crumbs || [];
        renderCrumbs();
        renderList(data.items || [], !!data.truncated);
      }).catch(function (err) {
        if (seq !== listSeq) return;
        var msg = (err && err.message) || '读取电子书目录失败。';
        if (state.path && msg.indexOf('不在电子书范围') >= 0) {
          state.path = '';
          try { history.replaceState({ path: '' }, '', '/books'); } catch (e) {}
          toast('原来的目录不在当前电子书库里，已回到电子书根目录。');
          loadList(refresh);
          return;
        }
        showBanner(msg);
        renderEmpty('目录读取失败', '请检查云盘连接后点「重试」。');
      });
  }

  function renderList(items, truncated) {
    while (bookList.firstChild) bookList.removeChild(bookList.firstChild);
    if (!items.length) {
      renderEmpty('这个文件夹里还没有电子书',
        '支持 PDF / EPUB / TXT / MD；其他电子书格式会列出并提示，但暂时不能直接打开。');
      return;
    }
    libEmpty.hidden = true;
    bookList.hidden = false;
    var hint = '共 ' + items.length + ' 项';
    if (truncated) hint += '（只显示前 500 项）';
    hint += ' · 点击目录进入，点击书籍开始阅读';
    listHint.textContent = hint;
    items.forEach(function (item) {
      bookList.appendChild(buildItem(item));
    });
  }

  function renderStateList(items) {
    while (bookList.firstChild) bookList.removeChild(bookList.firstChild);
    if (!items.length) {
      if (state.tab === 'recent') {
        renderEmpty('还没有阅读记录', '打开任意一本书，读上几页后就会出现在这里。');
      } else {
        renderEmpty('还没有收藏的电子书', '在书架或阅读时点击 ☆ 即可收藏。');
      }
      return;
    }
    libEmpty.hidden = true;
    bookList.hidden = false;
    listHint.textContent = state.tab === 'recent' ? '按最近阅读时间排序 · 点击继续阅读' : '点击继续阅读';
    items.forEach(function (item) {
      if (!item.format) {
        item.format = formatFromPath(item.path);
        item.supported = !!item.format;
      }
      item.is_dir = false;
      bookList.appendChild(buildItem(item));
    });
  }

  function buildItem(item) {
    var isDir = !!item.is_dir;
    var card = el('div', 'item' + (item.supported ? '' : ' unsupported'));
    var main = el('button', 'item-main');
    main.type = 'button';
    var cover = el('div', 'cover');
    if (isDir) {
      cover.classList.add('dir');
      cover.textContent = '📁';
    } else if (item.supported && item.format) {
      cover.classList.add('fmt-' + item.format);
      cover.textContent = String(item.format).toUpperCase();
    } else {
      cover.classList.add('unsupported');
      cover.textContent = '—';
    }
    var info = el('div', 'item-info');
    info.appendChild(el('b', '', item.title || item.name || '未命名'));
    var meta = [];
    if (isDir) {
      meta.push('文件夹');
    } else {
      if (item.size) meta.push(Core.formatSize(item.size));
      if (item.last_read_at) {
        meta.push('上次阅读 ' + Core.formatWhen(item.last_read_at));
      } else if (item.modified) {
        meta.push(Core.formatWhen(item.modified));
      }
      if (item.supported && item.percent > 0.5) {
        meta.push('已读 ' + Math.round(item.percent) + '%');
      }
      if (!item.supported && item.hint) meta.push(item.hint);
    }
    info.appendChild(el('small', '', meta.join(' · ')));
    if (!isDir && item.supported && item.percent > 0.5) {
      var bar = el('span', 'mini-bar');
      bar.setAttribute('aria-hidden', 'true');
      var fill = el('i');
      fill.style.width = clamp(item.percent, 2, 100) + '%';
      bar.appendChild(fill);
      info.appendChild(bar);
    }
    main.appendChild(cover);
    main.appendChild(info);
    main.addEventListener('click', function () {
      if (isDir) {
        navigate(item.path);
      } else if (!item.supported) {
        toast(item.hint || '这个格式暂不支持。');
      } else {
        openBook(item);
      }
    });
    card.appendChild(main);
    if (isDir) {
      var go = el('span', 'item-go', '›');
      go.setAttribute('aria-hidden', 'true');
      card.appendChild(go);
    } else if (item.supported) {
      var star = el('button', 'star' + (item.favorite ? ' on' : ''), item.favorite ? '★' : '☆');
      star.type = 'button';
      syncStar(star, !!item.favorite);
      star.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleFavorite(item, star);
      });
      card.appendChild(star);
    }
    return card;
  }

  function syncStar(star, fav) {
    star.textContent = fav ? '★' : '☆';
    star.classList.toggle('on', fav);
    star.setAttribute('aria-pressed', fav ? 'true' : 'false');
    star.setAttribute('aria-label', fav ? '取消收藏' : '收藏');
    star.title = fav ? '取消收藏' : '收藏';
  }

  function toggleFavorite(item, star) {
    var next = !item.favorite;
    postJson('/books/api/favorite', {
      path: item.path,
      favorite: next,
      title: item.title || ''
    }).then(function (data) {
      item.favorite = !!(data.item && data.item.favorite);
      if (star) syncStar(star, item.favorite);
      toast(item.favorite ? '已收藏' : '已取消收藏');
      if (state.tab === 'favorites' && !item.favorite) loadTab();
    }).catch(function (err) {
      toast((err && err.message) || '收藏没有保存成功。');
    });
  }

  function navigate(path) {
    state.path = path || '';
    var params = new URLSearchParams();
    if (state.path) params.set('path', state.path);
    var qs = params.toString();
    try {
      history.pushState({ path: state.path }, '', '/books' + (qs ? '?' + qs : ''));
    } catch (e) {}
    loadList(false);
  }

  function loadTab() {
    if (state.tab === 'all') return loadList(false);
    var url = state.tab === 'recent' ? '/books/api/recent?limit=50' : '/books/api/favorites';
    listSeq += 1;
    var seq = listSeq;
    return Core.fetchJson(url).then(function (data) {
      if (seq !== listSeq) return;
      hideBanner();
      renderStateList(data.items || []);
    }).catch(function (err) {
      if (seq !== listSeq) return;
      showBanner((err && err.message) || '读取书架失败。');
      renderEmpty('书架读取失败', '请稍后重试。');
    });
  }

  function setTab(tab) {
    if (tab !== 'recent' && tab !== 'favorites') tab = 'all';
    state.tab = tab;
    var tabs = document.querySelectorAll('.lib-tab');
    Array.prototype.forEach.call(tabs, function (b) {
      var on = b.getAttribute('data-tab') === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    crumbsRow.hidden = tab !== 'all';
    if (tab === 'all') {
      listTitle.textContent = '全部书籍';
      loadList(false);
    } else {
      listTitle.textContent = tab === 'recent' ? '最近在读' : '收藏';
      loadTab();
    }
  }

  function refreshLibraryAfterRead() {
    if (libView.hidden) return;
    if (state.tab === 'all') loadList(false);
    else loadTab();
  }

  /* ------------------------------------------------------------ 阅读器：偏好/界面 */
  function syncHostClasses() {
    var invert = state.engineFormat === 'pdf' && !!state.prefs.pdfInvertNight && state.prefs.palette === 'dark';
    rHost.classList.toggle('pdf-invert', invert);
  }

  function applyReaderPrefs() {
    Core.applyPrefs(readerView, state.prefs);
    syncHostClasses();
  }

  function syncPdfZoomButtons() {
    if (!pdfZoomRow) return;
    var btns = pdfZoomRow.querySelectorAll('.seg');
    Array.prototype.forEach.call(btns, function (b) {
      var on = b.getAttribute('data-zoom') === state.zoomMode;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function syncSettingsUi() {
    var p = state.prefs;
    if (palRow) {
      var palBtns = palRow.querySelectorAll('.pal-btn');
      Array.prototype.forEach.call(palBtns, function (b) {
        var on = b.getAttribute('data-palette') === p.palette;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    if (brightRange) brightRange.value = String(p.brightness);
    if (brightVal) brightVal.textContent = p.brightness + '%';
    if (warmRange) warmRange.value = String(p.warmth);
    if (warmVal) warmVal.textContent = p.warmth + '%';
    if (fontRange) fontRange.value = String(p.fontSize);
    if (fontVal) fontVal.textContent = String(p.fontSize);
    if (lineRange) lineRange.value = String(p.lineHeight);
    if (lineVal) lineVal.textContent = String(p.lineHeight);
    if (charsRange) charsRange.value = String(p.chars);
    if (charsVal) charsVal.textContent = p.chars + ' 字/行';
    if (fontRow) {
      var fontBtns = fontRow.querySelectorAll('.seg');
      Array.prototype.forEach.call(fontBtns, function (b) {
        var on = b.getAttribute('data-font') === p.fontFamily;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    if (modeRow) {
      var modeBtns = modeRow.querySelectorAll('.seg');
      Array.prototype.forEach.call(modeBtns, function (b) {
        var on = b.getAttribute('data-mode') === p.pageMode;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    if (pdfInvert) pdfInvert.checked = !!p.pdfInvertNight;
    if (txtIndent) txtIndent.checked = !!p.txtIndent;
    if (epubKeep) epubKeep.checked = !!p.epubKeepBookStyle;
    syncPdfZoomButtons();
    syncColumnsUi();
  }

  function syncColumnsUi() {
    if (!colRow) return;
    var p = state.prefs;
    var fmt = state.engineFormat;
    var scroll = p.pageMode === 'scroll';
    var want = Math.round(clamp(p.columns || 1, 1, 3));
    if (colSec) colSec.hidden = fmt === 'pdf';
    var shown = scroll ? 1 : want;
    var btns = colRow.querySelectorAll('.seg');
    Array.prototype.forEach.call(btns, function (b) {
      var n = Number(b.getAttribute('data-cols')) || 1;
      b.setAttribute('aria-pressed', n === shown ? 'true' : 'false');
      b.disabled = false;
    });
    if (colVal) {
      colVal.textContent = scroll ? '单栏（上下滚动）'
        : (want === 1 ? '单栏' : (want === 2 ? '双栏' : '三栏'));
    }
    var note = '';
    if (scroll) {
      note = '上下滚动保持单栏；点击任意分栏会自动切回「左右翻页」并生效。';
    } else if (fmt === 'epub') {
      if (want >= 2) note = 'EPUB 支持最多三栏，窗口宽度约 760px 以上生效；窄屏会自动回到单栏。';
      else note = 'EPUB 支持最多三栏，窗口宽度约 760px 以上生效；PDF 暂不支持分栏。';
    } else if (fmt === 'txt' || fmt === 'md') {
      if (want >= 2) note = '窗口足够宽时才显示多栏（约 600px 起双栏、900px 起三栏），窄屏会自动减少栏数。';
      else note = 'TXT / MD 最多三栏：窗口约 600px 起双栏、900px 起三栏；PDF 暂不支持分栏。';
    }
    if (colNote) {
      colNote.textContent = note;
      colNote.hidden = !note;
    }
  }

  function updatePrefs(patch) {
    state.prefs = Core.sanitizePrefs(Object.assign({}, state.prefs, patch));
    Core.savePrefs(state.prefs);
    applyReaderPrefs();
    syncSettingsUi();
    var eng = state.engine;
    if (eng && eng.setPrefs) {
      try {
        Promise.resolve(eng.setPrefs(state.prefs)).catch(function () {});
      } catch (e) {}
    }
  }

  function buildPaletteRow() {
    Core.PALETTES.forEach(function (pal) {
      var btn = el('button', 'pal-btn');
      btn.type = 'button';
      btn.setAttribute('data-palette', pal.id);
      btn.setAttribute('role', 'radio');
      var dot = el('span', 'pal-dot');
      dot.style.background = 'linear-gradient(135deg,' + pal.swatch[0] + ' 0 50%,' + pal.swatch[1] + ' 50% 100%)';
      btn.appendChild(dot);
      btn.appendChild(el('span', '', pal.name));
      btn.addEventListener('click', function () { updatePrefs({ palette: pal.id }); });
      palRow.appendChild(btn);
    });
  }

  function buildFontRow() {
    Core.FONTS.forEach(function (f) {
      var btn = el('button', 'seg', f.name);
      btn.type = 'button';
      btn.setAttribute('data-font', f.id);
      btn.setAttribute('role', 'radio');
      btn.addEventListener('click', function () { updatePrefs({ fontFamily: f.id }); });
      fontRow.appendChild(btn);
    });
  }

  function setPdfZoom(mode) {
    state.zoomMode = mode === 'page' ? 'page' : 'width';
    syncPdfZoomButtons();
    var eng = state.engine;
    if (eng && eng.setZoomMode) {
      try {
        Promise.resolve(eng.setZoomMode(state.zoomMode)).catch(function () {});
      } catch (e) {}
    }
  }

  function applyFormatUi(fmt) {
    pdfSec.hidden = fmt !== 'pdf';
    txtSec.hidden = fmt !== 'txt';
    epubSec.hidden = fmt !== 'epub';
    if (rHlBtn) rHlBtn.hidden = fmt === 'pdf';
    syncPdfZoomButtons();
    syncColumnsUi();
  }

  /* ------------------------------------------------------------ 阅读器：进度显示/保存 */
  function renderProgress(info) {
    if (!info) return;
    if (info.percent === null || info.percent === undefined) {
      rSlider.disabled = true;
      rProgress.textContent = '正在计算进度…';
      return;
    }
    var pct = clamp(Number(info.percent) || 0, 0, 100);
    if (!state.draggingSlider) rSlider.value = String(Math.round(pct * 10));
    rSlider.disabled = false;
    if (info.total > 0 && info.page > 0) {
      rProgress.textContent = '第 ' + info.page + ' / ' + info.total + ' 页 · ' + Math.round(pct) + '%';
    } else {
      rProgress.textContent = Math.round(pct) + '%';
    }
  }

  function saveKey() {
    var p = state.progress || {};
    return [
      state.book ? state.book.path : '',
      Math.round((Number(p.percent) || 0) * 100),
      p.page || 0,
      p.total || 0,
      state.book ? (state.book.title || '') : ''
    ].join('|');
  }

  function scheduleSave() {
    if (!state.ready || !state.book) return;
    state.savePending = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = 0;
      flushSave();
    }, 1500);
  }

  function buildSavePayload() {
    if (!state.book) return null;
    var p = state.progress || {};
    var loc = null;
    if (state.engine && state.engine.getLocator) {
      try { loc = state.engine.getLocator(); } catch (e) { loc = null; }
    }
    return {
      path: state.book.path,
      title: state.book.title || '',
      percent: Math.round(clamp(Number(p.percent) || 0, 0, 100) * 100) / 100,
      locator: loc || null,
      page: Math.max(0, Math.round(Number(p.page) || 0)),
      total: Math.max(0, Math.round(Number(p.total) || 0))
    };
  }

  function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
    if (!state.savePending || !state.book || !state.ready) return;
    var p = state.progress;
    if (!p || p.percent === null || p.percent === undefined) return;
    var payload = buildSavePayload();
    if (!payload) return;
    var key = saveKey();
    if (key === state.lastSavedKey) {
      state.savePending = false;
      return;
    }
    state.savePending = false;
    state.lastSavedKey = key;
    var body = JSON.stringify(payload);
    try {
      fetch('/books/api/progress', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: body
      }).then(function (res) {
        if (!res.ok) state.lastSavedKey = '';
      }).catch(function () {
        state.lastSavedKey = '';
      });
    } catch (e) {
      state.lastSavedKey = '';
    }
  }

  /* ------------------------------------------------------------ 阅读器：抽屉 */
  function drawerOf(which) {
    if (which === 'toc') return tocDrawer;
    if (which === 'highlights') return hlDrawer;
    return setDrawer;
  }
  function drawerCloseOf(which) {
    if (which === 'toc') return tocClose;
    if (which === 'highlights') return hlClose;
    return setClose;
  }
  function drawerReturnOf(which) {
    if (which === 'toc') return rTocBtn;
    if (which === 'highlights') return rHlBtn;
    return rSetBtn;
  }

  function openDrawer(which) {
    if (state.drawer === which) {
      closeDrawer();
      return;
    }
    if (state.chromeHidden) {
      state.chromeHidden = false;
      readerView.classList.remove('chrome-hidden');
    }
    closeDrawer(true);
    if (rSelBar) rSelBar.hidden = true;
    hideHlPop();
    state.drawer = which;
    var box = drawerOf(which);
    if (!box) return;
    if (which === 'settings') {
      syncSettingsUi();
      syncHostClasses();
    } else if (which === 'highlights') {
      renderHighlightsList();
    }
    box.classList.add('open');
    box.setAttribute('aria-hidden', 'false');
    rMask.classList.add('open');
    var focusEl = drawerCloseOf(which);
    try { focusEl.focus({ preventScroll: true }); } catch (e) {}
  }

  function closeDrawer(silent) {
    if (!state.drawer) return;
    var which = state.drawer;
    state.drawer = '';
    var box = drawerOf(which);
    if (box) {
      box.classList.remove('open');
      box.setAttribute('aria-hidden', 'true');
    }
    rMask.classList.remove('open');
    if (!silent) {
      var back = drawerReturnOf(which);
      try { back.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  function renderToc() {
    while (tocList.firstChild) tocList.removeChild(tocList.firstChild);
    if (state.toc === null) {
      tocList.appendChild(el('div', 'toc-empty', '正在读取目录…'));
      return;
    }
    var items = state.toc || [];
    if (!items.length) {
      tocList.appendChild(el('div', 'toc-empty', '这本书没有可用的目录'));
      return;
    }
    items.forEach(function (item) {
      var btn = el('button', 'toc-item', item.title || '未命名章节');
      btn.type = 'button';
      btn.style.paddingLeft = (10 + Math.min(item.depth || 0, 6) * 14) + 'px';
      var noTarget = item.kind === 'toc' && state.engineFormat === 'pdf' && !item.page;
      if (noTarget) {
        btn.disabled = true;
        btn.title = '这一项目录没有可跳转的页码';
      } else {
        btn.addEventListener('click', function () {
          closeDrawer();
          var eng = state.engine;
          if (eng && eng.goTo) {
            try {
              Promise.resolve(eng.goTo(item)).catch(function () {});
            } catch (e) {}
          }
        });
      }
      tocList.appendChild(btn);
    });
  }

  function loadTocFor(token) {
    state.toc = null;
    state.tocSeq += 1;
    var seq = state.tocSeq;
    setTimeout(function () {
      if (token !== state.token || !state.open) return;
      var eng = state.engine;
      if (!eng || !eng.getToc) {
        state.toc = [];
        renderToc();
        return;
      }
      Promise.resolve().then(function () {
        return eng.getToc();
      }).then(function (items) {
        if (seq !== state.tocSeq || token !== state.token) return;
        state.toc = items || [];
        renderToc();
      }).catch(function () {
        if (seq !== state.tocSeq || token !== state.token) return;
        state.toc = [];
        renderToc();
      });
    }, 0);
    renderToc();
  }

  /* ------------------------------------------------------------ 阅读器：翻页/滑块 */
  function engineNext() {
    var eng = state.engine;
    if (!state.ready || !eng || !eng.next) return;
    clearEngineSelection();
    try {
      Promise.resolve(eng.next()).catch(function () {});
    } catch (e) {}
  }

  function enginePrev() {
    var eng = state.engine;
    if (!state.ready || !eng || !eng.prev) return;
    clearEngineSelection();
    try {
      Promise.resolve(eng.prev()).catch(function () {});
    } catch (e) {}
  }

  function toggleChrome() {
    if (state.drawer) return;
    state.chromeHidden = !state.chromeHidden;
    readerView.classList.toggle('chrome-hidden', state.chromeHidden);
  }

  function maybeShowResume(saved) {
    if (!saved) return;
    var percent = Number(saved.percent) || 0;
    var hasLoc = !!(saved.locator || (saved.page && saved.page > 1));
    if (percent <= 0.5 || !hasLoc) return;
    var text = '已回到上次阅读的位置（' + Math.round(percent) + '%';
    if (saved.page > 0 && saved.total > 0) {
      text += ' · 第 ' + saved.page + ' / ' + saved.total + ' 页';
    }
    text += '）';
    rResumeText.textContent = text;
    rResume.hidden = false;
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(function () {
      resumeTimer = 0;
      rResume.hidden = true;
    }, 9000);
  }

  /* ------------------------------------------------------------ 阅读器：划线 / 选中文字 */
  function hideSelBar() {
    if (rSelBar) rSelBar.hidden = true;
  }

  function hideHlPop() {
    if (rHlPop) rHlPop.hidden = true;
    state.hlTarget = null;
  }

  function clearEngineSelection() {
    var eng = state.engine;
    if (eng && eng.clearSelection) {
      try { eng.clearSelection(); } catch (e) {}
    }
    state.selInfo = null;
    hideSelBar();
    hideHlPop();
  }

  function currentPercent() {
    var p = state.progress || {};
    var v = Number(p.percent);
    if (!isFinite(v)) return 0;
    return Math.round(clamp(v, 0, 100) * 100) / 100;
  }

  function placeFloating(node, rect, gap) {
    if (!node) return;
    var w = node.offsetWidth || 0;
    var h = node.offsetHeight || 0;
    var vw = window.innerWidth || 360;
    var vh = window.innerHeight || 640;
    var r = rect || { left: 8, top: 80, right: 8, bottom: 100, width: 0, height: 20 };
    var left = clamp((Number(r.left) || 0) + ((Number(r.right) || 0) - (Number(r.left) || 0)) / 2 - w / 2,
      8, Math.max(8, vw - w - 8));
    var top = (Number(r.top) || 0) - h - gap;
    if (top < 8) top = (Number(r.bottom) || 100) + gap;
    if (top > vh - h - 8) top = Math.max(8, vh - h - 8);
    node.style.left = Math.round(left) + 'px';
    node.style.top = Math.round(top) + 'px';
  }

  function handleSelect(info) {
    if (!state.open) return;
    if (!info) {
      state.selInfo = null;
      hideSelBar();
      return;
    }
    if (state.engineFormat === 'pdf' || !rSelBar) return;
    state.selInfo = info;
    hideHlPop();
    if (selHl) {
      selHl.disabled = !!info.tooLong;
      selHl.title = info.tooLong ? '选中的文字太长（最多 2000 字）' : '给选中文字划线';
    }
    rSelBar.hidden = false;
    placeFloating(rSelBar, info.rect, 10);
  }

  function handleHighlightClick(info) {
    if (!state.open || !info) return;
    var id = Number(info.id) || 0;
    var found = null;
    for (var i = 0; i < state.highlights.length; i += 1) {
      if (Number(state.highlights[i].id) === id) { found = state.highlights[i]; break; }
    }
    if (!found || !rHlPop) return;
    hideSelBar();
    state.selInfo = null;
    state.hlTarget = found;
    rHlPop.hidden = false;
    placeFloating(rHlPop, info.rect, 10);
  }

  function noteLinkFor(day) {
    return day ? '/notes?day=' + encodeURIComponent(day) : '/notes';
  }

  function applyHighlights() {
    var eng = state.engine;
    if (!eng || !eng.setHighlights) return;
    try { eng.setHighlights(state.highlights.slice()); } catch (e) {}
  }

  function handleContextSave(info) {
    if (!info || !info.text) return;
    saveQuoteToNote(info);
  }

  function saveQuoteToNote(info, highlightId) {
    if (!state.book) return;
    var payload;
    if (highlightId) {
      payload = { id: Number(highlightId) || 0 };
    } else {
      if (!info || !info.text) return;
      var quote = String(info.text);
      if (quote.length > 2000) quote = quote.slice(0, 2000).replace(/\s+$/, '') + '…';
      payload = {
        path: state.book.path,
        quote: quote,
        locator: info.locator || null,
        title: state.book.title || '',
        chapter: info.chapter || '',
        percent: currentPercent()
      };
    }
    clearEngineSelection();
    postJson('/books/api/highlights/note', payload).then(function (data) {
      var item = (data && data.item) || {};
      if (data && data.duplicate) {
        toast('今天已经保存过这段摘录了', noteLinkFor(item.day));
      } else {
        toast('已保存到今日每日记录', noteLinkFor(item.day));
      }
    }).catch(function (err) {
      toast((err && err.message) || '保存到每日记录失败。');
    });
  }

  function addHighlight() {
    var info = state.selInfo;
    if (!state.book || !info || !info.text) return;
    if (state.engineFormat === 'pdf') return;
    if (info.tooLong) {
      toast('选中的文字太长了，最多 2000 字。');
      return;
    }
    postJson('/books/api/highlights', {
      path: state.book.path,
      quote: info.text,
      locator: info.locator,
      title: state.book.title || '',
      chapter: info.chapter || '',
      percent: currentPercent()
    }).then(function (data) {
      var item = data && data.item;
      if (!item) {
        toast('划线没有保存成功。');
        return;
      }
      state.highlights = [item].concat(state.highlights.filter(function (h) {
        return Number(h.id) !== Number(item.id);
      }));
      clearEngineSelection();
      applyHighlights();
      renderHighlightsList();
      toast('已划线');
    }).catch(function (err) {
      toast((err && err.message) || '划线没有保存成功。');
    });
  }

  function deleteHighlight(id) {
    var hid = Number(id) || 0;
    if (!hid) return;
    Core.fetchJson('/books/api/highlights/' + hid, { method: 'DELETE' }).then(function () {
      state.highlights = state.highlights.filter(function (h) {
        return Number(h.id) !== hid;
      });
      applyHighlights();
      renderHighlightsList();
      hideHlPop();
      toast('已删除划线');
    }).catch(function (err) {
      toast((err && err.message) || '删除划线失败。');
    });
  }

  function copySelection() {
    var info = state.selInfo;
    if (!info || !info.text) return;
    var text = info.text;
    var done = function () {
      clearEngineSelection();
      toast('已复制选中文字');
    };
    var fail = function () { toast('复制失败，请手动复制。'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fail);
        return;
      }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) done();
      else fail();
    } catch (e2) {
      fail();
    }
  }

  function loadHighlights(token) {
    if (!state.book) return;
    state.hlSeq += 1;
    var seq = state.hlSeq;
    renderHighlightsList();
    Core.fetchJson('/books/api/highlights?path=' + encodeURIComponent(state.book.path)).then(function (data) {
      if (token !== state.token || seq !== state.hlSeq) return;
      state.highlights = (data && data.items) || [];
      state.hlLoaded = true;
      applyHighlights();
      renderHighlightsList();
    }).catch(function () {
      if (token !== state.token || seq !== state.hlSeq) return;
      state.hlLoaded = true;
      renderHighlightsList();
    });
  }

  function renderHighlightsList() {
    if (!hlList) return;
    while (hlList.firstChild) hlList.removeChild(hlList.firstChild);
    if (!state.hlLoaded) {
      hlList.appendChild(el('div', 'toc-empty', '正在读取划线…'));
      return;
    }
    var items = state.highlights || [];
    if (!items.length) {
      hlList.appendChild(el('div', 'toc-empty',
        '还没有划线。选中文字后可以点「划线」，或者右键直接存入每日记录。'));
      return;
    }
    items.forEach(function (h) {
      var row = el('div', 'hl-item');
      var quoteBtn = el('button', 'hl-quote', truncate(h.quote || '', 200));
      quoteBtn.type = 'button';
      quoteBtn.title = '跳到这条划线';
      quoteBtn.addEventListener('click', function () { jumpToHighlight(h); });
      row.appendChild(quoteBtn);
      var meta = [];
      if (h.chapter) meta.push(h.chapter);
      if (Number(h.percent) > 0) meta.push(Math.round(Number(h.percent)) + '%');
      if (h.createdAt) {
        var when = Core.formatWhen(h.createdAt);
        if (when) meta.push(when);
      }
      if (meta.length) row.appendChild(el('div', 'hl-meta', meta.join(' · ')));
      var acts = el('div', 'hl-acts');
      var noteBtn = el('button', 'hl-btn', '存入每日记录');
      noteBtn.type = 'button';
      noteBtn.addEventListener('click', function () { saveQuoteToNote(null, h.id); });
      var delBtn = el('button', 'hl-btn danger', '删除');
      delBtn.type = 'button';
      delBtn.addEventListener('click', function () { deleteHighlight(h.id); });
      acts.appendChild(noteBtn);
      acts.appendChild(delBtn);
      row.appendChild(acts);
      hlList.appendChild(row);
    });
  }

  function jumpToHighlight(h) {
    if (!h) return;
    closeDrawer();
    clearEngineSelection();
    var eng = state.engine;
    if (!eng || !eng.goTo) return;
    var loc = h.locator || {};
    var target = null;
    if (state.engineFormat === 'epub') {
      if (loc.cfiRange) target = { cfi: loc.cfiRange };
    } else if (Array.isArray(loc.ranges) && loc.ranges.length) {
      var r0 = loc.ranges[0] || {};
      var b = Math.round(Number(r0.block));
      if (b >= 0) target = { block: b, fraction: 0 };
    }
    if (!target) {
      toast('这条划线没有可跳转的位置。');
      return;
    }
    try {
      Promise.resolve(eng.goTo(target)).catch(function () {});
    } catch (e) {}
  }

  /* ------------------------------------------------------------ 阅读器：开关 */
  function syncFavButton() {
    var fav = !!(state.book && state.book.favorite);
    rFav.textContent = fav ? '★' : '☆';
    rFav.classList.toggle('on', fav);
    rFav.setAttribute('aria-pressed', fav ? 'true' : 'false');
    rFav.setAttribute('aria-label', fav ? '取消收藏' : '收藏');
    rFav.title = fav ? '取消收藏' : '收藏';
  }

  function destroyEngine() {
    var eng = state.engine;
    state.engine = null;
    if (eng && eng.destroy) {
      try { eng.destroy(); } catch (e) {}
    }
    while (rHost.firstChild) rHost.removeChild(rHost.firstChild);
  }

  function showOpenError(err) {
    hideLoading();
    rErrorText.textContent = (err && err.message) || '这本书打开失败。';
    rError.hidden = false;
  }

  function pushBookUrl(path, skipPush) {
    if (skipPush) return;
    var params = new URLSearchParams();
    params.set('book', path);
    if (state.path) params.set('path', state.path);
    try {
      history.pushState({ book: path, path: state.path }, '', '/books?' + params.toString());
    } catch (e) {}
  }

  function startEngine(locator, saved) {
    var book = state.book;
    var token = state.token;
    var fmt = book.format;
    if (!book || !window.TBBookEngines) {
      showOpenError(new Error('阅读组件没有加载成功，请刷新重试。'));
      return null;
    }
    var engine;
    if (fmt === 'pdf') engine = window.TBBookEngines.createPdfEngine();
    else if (fmt === 'epub') engine = window.TBBookEngines.createEpubEngine();
    else engine = window.TBBookEngines.createTextEngine();

    state.engineFormat = fmt;
    state.zoomMode = (locator && locator.zoom === 'page') ? 'page' : 'width';
    state.toc = null;
    syncHostClasses();
    syncPdfZoomButtons();
    renderToc();

    var callbacks = {
      onRelocated: function (info) {
        if (token !== state.token) return;
        state.progress = info;
        renderProgress(info);
        if (state.ready) scheduleSave();
      },
      onProgress: function (info) {
        if (token !== state.token || state.ready) return;
        var title = truncate((state.book && state.book.title) || '', 24);
        var ratio = info && typeof info.ratio === 'number' ? info.ratio : -1;
        if (ratio >= 0 && ratio < 1) {
          showLoading('正在加载《' + title + '》… ' + Math.min(99, Math.round(ratio * 100)) + '%');
        } else if (ratio >= 1) {
          showLoading('正在打开《' + title + '》…');
        } else {
          showLoading('正在加载《' + title + '》…');
        }
      },
      onReady: function () {
        if (token !== state.token) return;
        state.ready = true;
        hideLoading();
        maybeShowResume(saved);
        loadTocFor(token);
        applyHighlights();
        scheduleSave();
      },
      onError: function (err) {
        if (token !== state.token) return;
        toast((err && err.message) || '渲染出错，请重试。');
      },
      onTap: function (zone) {
        if (token !== state.token) return;
        if (zone === 'toggle') toggleChrome();
        else if (zone === 'prev') enginePrev();
        else if (zone === 'next') engineNext();
      },
      onKey: function (ev, tag, editable) {
        if (token !== state.token) return;
        handleKeyEvent(ev, tag, editable);
      },
      onSelect: function (info) {
        if (token !== state.token) return;
        handleSelect(info);
      },
      onHighlightClick: function (info) {
        if (token !== state.token) return;
        handleHighlightClick(info);
      },
      onContextSave: function (info) {
        if (token !== state.token) return;
        handleContextSave(info);
      }
    };

    var opened;
    try {
      opened = engine.open({
        host: rHost,
        path: book.path,
        format: fmt,
        locator: locator || null,
        prefs: state.prefs,
        meta: (Number(book.size) > 0) ? { size: Number(book.size), modified: String(book.modified || '') } : null,
        callbacks: callbacks
      });
    } catch (err) {
      showOpenError(err);
      return null;
    }

    state.engine = engine;
    Promise.resolve(opened).then(function (handle) {
      if (token !== state.token) {
        if (handle && handle.destroy) {
          try { handle.destroy(); } catch (e) {}
        }
        return;
      }
      state.engine = handle;
      applyHighlights();
    }).catch(function (err) {
      if (token !== state.token) return;
      state.engine = null;
      showOpenError(err);
    });
    return null;
  }

  function openBook(item, skipPush) {
    if (!item || !item.path) return;
    var fmt = item.format || formatFromPath(item.path);
    if (!fmt) {
      toast('这个格式暂不支持。');
      return;
    }
    flushSave();
    state.token += 1;
    var token = state.token;
    destroyEngine();
    closeDrawer(true);
    state.open = true;
    state.ready = false;
    state.progress = null;
    state.saved = null;
    state.chromeHidden = false;
    state.lastSavedKey = '';
    state.savePending = false;
    state.zoomMode = 'width';
    state.highlights = [];
    state.hlLoaded = false;
    state.hlSeq += 1;
    state.selInfo = null;
    state.hlTarget = null;
    hideSelBar();
    hideHlPop();
    state.book = {
      path: item.path,
      title: item.title || titleFromPath(item.path),
      format: fmt,
      favorite: !!item.favorite,
      size: Number(item.size) || 0,
      modified: Number(item.size) > 0 ? String(item.modified || '') : ''
    };
    state.engineFormat = fmt;
    readerView.classList.remove('chrome-hidden');
    readerView.hidden = false;
    libView.hidden = true;
    document.body.classList.add('reading');
    document.title = state.book.title + ' · 电子书';
    rTitle.textContent = state.book.title;
    syncFavButton();
    rSlider.value = '0';
    rSlider.disabled = true;
    rProgress.textContent = '正在加载…';
    hideResume();
    hideError();
    showLoading('正在打开《' + truncate(state.book.title, 24) + '》…');
    applyFormatUi(fmt);
    applyReaderPrefs();
    renderHighlightsList();

    pushBookUrl(state.book.path, skipPush);
    if (fmt !== 'pdf') loadHighlights(token);

    Core.fetchJson('/books/api/progress?path=' + encodeURIComponent(state.book.path)).then(function (data) {
      if (token !== state.token) return null;
      var saved = (data && data.item) || null;
      state.saved = saved;
      if (saved) {
        if (typeof saved.favorite === 'boolean') state.book.favorite = saved.favorite;
        if (saved.title) {
          state.book.title = saved.title;
          rTitle.textContent = state.book.title;
          document.title = saved.title + ' · 电子书';
        }
        syncFavButton();
      }
      var locator = null;
      if (saved && saved.locator) {
        try { locator = JSON.parse(saved.locator); } catch (e) { locator = null; }
      }
      startEngine(locator, saved);
      return null;
    }).catch(function () {
      if (token !== state.token) return null;
      startEngine(null, null);
      return null;
    });
  }

  function closeReader(silent) {
    if (!state.open && readerView.hidden) return;
    flushSave();
    state.token += 1;
    destroyEngine();
    hideResume();
    hideError();
    hideLoading();
    closeDrawer(true);
    state.open = false;
    state.ready = false;
    state.book = null;
    state.progress = null;
    state.saved = null;
    state.toc = null;
    state.chromeHidden = false;
    state.engineFormat = '';
    state.highlights = [];
    state.hlLoaded = false;
    state.hlSeq += 1;
    state.selInfo = null;
    state.hlTarget = null;
    hideSelBar();
    hideHlPop();
    readerView.hidden = true;
    readerView.classList.remove('chrome-hidden');
    libView.hidden = false;
    document.body.classList.remove('reading');
    document.title = '电子书';
    if (!silent) {
      var params = new URLSearchParams();
      if (state.path) params.set('path', state.path);
      var qs = params.toString();
      try {
        history.replaceState({ path: state.path }, '', '/books' + (qs ? '?' + qs : ''));
      } catch (e) {}
    }
    refreshLibraryAfterRead();
  }

  function goBackToList() {
    if (history.state && history.state.book) {
      try {
        history.back();
        return;
      } catch (e) {}
    }
    closeReader(false);
  }

  /* ------------------------------------------------------------ 阅读器：事件绑定 */
  function onStageClick(ev) {
    if (!state.ready || !state.book) return;
    var target = ev.target;
    if (target && target.closest && target.closest('.tb-hl-mark')) return;
    if (Date.now() - state.lastSwipeAt < 400) return;
    try {
      if (String(window.getSelection())) return;
    } catch (e) {}
    var anchor = target && target.closest ? target.closest('a[href]') : null;
    if (anchor) {
      ev.preventDefault();
      var href = anchor.getAttribute('href') || '';
      if (/^(https?:|mailto:|tel:)/i.test(href)) {
        try { window.open(href, '_blank', 'noopener,noreferrer'); } catch (e) {}
      }
      return;
    }
    if (target && target.closest && target.closest('button,input,textarea,select,label')) return;
    // 点击正文不翻页：翻页只走左右侧箭头、底栏箭头、键盘、滚轮和横滑；点中间只切换工具栏。
    var rect = rStage.getBoundingClientRect();
    var w = rect.width || 1;
    var x = ev.clientX - rect.left;
    if (x >= w * 0.25 && x <= w * 0.75) toggleChrome();
  }

  function onStageTouchStart(ev) {
    var target = ev.target;
    if (target && target.closest && target.closest('.tb-hl-mark')) { touchStart = null; return; }
    if (!ev.touches || ev.touches.length !== 1) { touchStart = null; return; }
    var t = ev.touches[0];
    touchStart = { x: t.clientX, y: t.clientY };
  }

  function onStageTouchEnd(ev) {
    if (!touchStart || !ev.changedTouches || !ev.changedTouches.length) return;
    var target = ev.target;
    if (target && target.closest && target.closest('.tb-hl-mark')) { touchStart = null; return; }
    var t = ev.changedTouches[0];
    var dx = t.clientX - touchStart.x;
    var dy = t.clientY - touchStart.y;
    touchStart = null;
    if (!(Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4)) return;
    state.lastSwipeAt = Date.now();
    try {
      if (String(window.getSelection())) return;
    } catch (e) {}
    if (state.engineFormat === 'epub') return;
    if (dx < 0) engineNext();
    else enginePrev();
  }

  function handleKeyEvent(ev, tag, editable) {
    if (!state.open || readerView.hidden) return;
    if (ev.defaultPrevented) return;
    var key = ev.key;
    if (key === 'Escape' || key === 'Esc') {
      if (state.drawer) {
        ev.preventDefault();
        closeDrawer();
        return;
      }
      if ((rSelBar && !rSelBar.hidden) || (rHlPop && !rHlPop.hidden)) {
        ev.preventDefault();
        clearEngineSelection();
      }
      return;
    }
    if (state.drawer) return;
    if (editable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((key === ' ' || key === 'Spacebar') && (tag === 'BUTTON' || tag === 'A')) return;
    if (key === 'ArrowLeft' || key === 'PageUp') {
      ev.preventDefault();
      enginePrev();
    } else if (key === 'ArrowRight' || key === 'PageDown' || key === ' ' || key === 'Spacebar') {
      ev.preventDefault();
      engineNext();
    } else if (key === 'Home' || key === 'End') {
      ev.preventDefault();
      var eng = state.engine;
      if (state.ready && eng && eng.goTo) {
        try {
          Promise.resolve(eng.goTo(key === 'Home' ? 0 : 100)).catch(function () {});
        } catch (e) {}
      }
    }
  }

  function onKeyDown(ev) {
    var t = ev.target;
    var tag = t && t.tagName ? t.tagName : '';
    var editable = !!(t && t.isContentEditable);
    handleKeyEvent(ev, tag, editable);
  }

  function bindEvents() {
    // 书架
    Array.prototype.forEach.call(document.querySelectorAll('.lib-tab'), function (btn) {
      btn.addEventListener('click', function () {
        setTab(btn.getAttribute('data-tab'));
      });
    });
    refreshBtn.addEventListener('click', function () {
      if (state.tab === 'all') loadList(true);
      else loadTab();
    });
    libRetry.addEventListener('click', function () {
      loadStatus().then(function () {
        if (state.tab === 'all') loadList(true);
        else loadTab();
      });
    });

    // 阅读器顶/底栏
    rBack.addEventListener('click', goBackToList);
    rErrorClose.addEventListener('click', goBackToList);
    rFav.addEventListener('click', function () {
      if (!state.book) return;
      var next = !state.book.favorite;
      postJson('/books/api/favorite', {
        path: state.book.path,
        favorite: next,
        title: state.book.title || ''
      }).then(function (data) {
        if (!state.book) return;
        state.book.favorite = !!(data.item && data.item.favorite);
        syncFavButton();
        toast(state.book.favorite ? '已收藏' : '已取消收藏');
      }).catch(function (err) {
        toast((err && err.message) || '收藏没有保存成功。');
      });
    });
    rTocBtn.addEventListener('click', function () { openDrawer('toc'); });
    if (rHlBtn) rHlBtn.addEventListener('click', function () { openDrawer('highlights'); });
    rSetBtn.addEventListener('click', function () { openDrawer('settings'); });
    if (hlClose) hlClose.addEventListener('click', function () { closeDrawer(); });

    // 选中文字工具条 / 划线气泡
    if (rSelBar) {
      rSelBar.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
      selHl.addEventListener('click', addHighlight);
      selNote.addEventListener('click', function () { saveQuoteToNote(state.selInfo); });
      selCopy.addEventListener('click', copySelection);
    }
    if (rHlPop) {
      rHlPop.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
      hlNote.addEventListener('click', function () {
        if (state.hlTarget) saveQuoteToNote(null, state.hlTarget.id);
      });
      hlDel.addEventListener('click', function () {
        if (state.hlTarget) deleteHighlight(state.hlTarget.id);
      });
    }
    rPrev.addEventListener('click', enginePrev);
    rNext.addEventListener('click', engineNext);
    if (rSidePrev) rSidePrev.addEventListener('click', enginePrev);
    if (rSideNext) rSideNext.addEventListener('click', engineNext);

    // 进度滑条：拖动中只改显示，松手才跳转
    rSlider.addEventListener('input', function () {
      state.draggingSlider = true;
      var pct = Number(rSlider.value) / 10;
      rProgress.textContent = Math.round(pct) + '%';
    });
    rSlider.addEventListener('change', function () {
      var target = Number(rSlider.value) / 10;
      state.draggingSlider = false;
      var eng = state.engine;
      if (state.ready && eng && eng.goTo) {
        try {
          Promise.resolve(eng.goTo(target)).catch(function () {});
        } catch (e) {}
      }
    });
    rSlider.addEventListener('blur', function () { state.draggingSlider = false; });

    // 舞台：链接/划线点击 + 中间点击切换工具栏（点击正文不翻页）+ 横向滑动
    rStage.addEventListener('click', onStageClick);
    rStage.addEventListener('touchstart', onStageTouchStart, { passive: true });
    rStage.addEventListener('touchend', onStageTouchEnd, { passive: true });

    // 抽屉
    tocClose.addEventListener('click', function () { closeDrawer(); });
    setClose.addEventListener('click', function () { closeDrawer(); });
    rMask.addEventListener('click', function () { closeDrawer(); });

    // 续读提示
    rRestart.addEventListener('click', function () {
      hideResume();
      var eng = state.engine;
      if (eng && eng.reset) {
        try { Promise.resolve(eng.reset()).catch(function () {}); } catch (e) {}
      }
      var book = state.book;
      if (!book) return;
      state.savePending = false;
      state.lastSavedKey = '';
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
      postJson('/books/api/progress', {
        path: book.path,
        title: book.title || '',
        percent: 0,
        locator: '',
        page: 0,
        total: 0
      }).catch(function () {});
      toast('已回到开头');
    });
    rResumeOk.addEventListener('click', hideResume);

    // 设置抽屉：配色/字体按钮
    if (palRow) {
      Array.prototype.forEach.call(palRow.querySelectorAll('.pal-btn'), function (b) {
        b.addEventListener('click', function () { updatePrefs({ palette: b.getAttribute('data-palette') }); });
      });
    }
    if (fontRow) {
      Array.prototype.forEach.call(fontRow.querySelectorAll('.seg'), function (b) {
        b.addEventListener('click', function () { updatePrefs({ fontFamily: b.getAttribute('data-font') }); });
      });
    }
    if (modeRow) {
      Array.prototype.forEach.call(modeRow.querySelectorAll('.seg'), function (b) {
        b.addEventListener('click', function () { updatePrefs({ pageMode: b.getAttribute('data-mode') }); });
      });
    }
    if (colRow) {
      Array.prototype.forEach.call(colRow.querySelectorAll('.seg'), function (b) {
        b.addEventListener('click', function () {
          var n = clamp(Number(b.getAttribute('data-cols')) || 1, 1, 3);
          var patch = { columns: n };
          if (state.prefs.pageMode === 'scroll') patch.pageMode = 'paginated';
          updatePrefs(patch);
        });
      });
    }
    if (pdfZoomRow) {
      Array.prototype.forEach.call(pdfZoomRow.querySelectorAll('.seg'), function (b) {
        b.addEventListener('click', function () { setPdfZoom(b.getAttribute('data-zoom')); });
      });
    }
    brightRange.addEventListener('input', function () { updatePrefs({ brightness: Number(brightRange.value) }); });
    warmRange.addEventListener('input', function () { updatePrefs({ warmth: Number(warmRange.value) }); });
    fontRange.addEventListener('input', function () { updatePrefs({ fontSize: Number(fontRange.value) }); });
    lineRange.addEventListener('input', function () { updatePrefs({ lineHeight: Number(lineRange.value) }); });
    charsRange.addEventListener('input', function () { updatePrefs({ chars: Number(charsRange.value) }); });
    fontMinus.addEventListener('click', function () {
      updatePrefs({ fontSize: clamp(state.prefs.fontSize - 1, 16, 32) });
    });
    fontPlus.addEventListener('click', function () {
      updatePrefs({ fontSize: clamp(state.prefs.fontSize + 1, 16, 32) });
    });
    pdfInvert.addEventListener('change', function () { updatePrefs({ pdfInvertNight: pdfInvert.checked }); });
    txtIndent.addEventListener('change', function () { updatePrefs({ txtIndent: txtIndent.checked }); });
    epubKeep.addEventListener('change', function () { updatePrefs({ epubKeepBookStyle: epubKeep.checked }); });

    // 键盘、离开页面冲刷
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', function () {
      if (!state.open) return;
      if ((rSelBar && !rSelBar.hidden) || (rHlPop && !rHlPop.hidden)) clearEngineSelection();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flushSave();
    });
    window.addEventListener('pagehide', function () { flushSave(); });

    // 全站主题变化：site 配色跟随
    window.addEventListener('tbthemechange', function () {
      if (state.prefs.palette !== 'site') return;
      applyReaderPrefs();
      var eng = state.engine;
      if (eng && eng.setPrefs && state.book) {
        try { Promise.resolve(eng.setPrefs(state.prefs)).catch(function () {}); } catch (e) {}
      }
    });

    // 浏览器前进/后退
    window.addEventListener('popstate', function () {
      var params = new URLSearchParams(location.search);
      var bookPath = params.get('book') || '';
      state.path = params.get('path') || '';
      if (bookPath) {
        if (!state.book || state.book.path !== bookPath) {
          var fmt = formatFromPath(bookPath);
          if (fmt) {
            closeReader(true);
            openBook({ path: bookPath, title: titleFromPath(bookPath), format: fmt }, true);
          }
        }
        return;
      }
      if (state.open) closeReader(true);
      if (state.tab === 'all') loadList(false);
    });
  }

  /* ------------------------------------------------------------ 启动 */
  function init() {
    libView = $('libView'); libSub = $('libSub'); libBanner = $('libBanner');
    libBannerText = $('libBannerText'); libRetry = $('libRetry');
    crumbsRow = $('crumbsRow'); crumbs = $('crumbs'); refreshBtn = $('refreshBtn');
    listTitle = $('listTitle'); listHint = $('listHint'); bookList = $('bookList');
    libEmpty = $('libEmpty'); toastEl = $('toast');
    toastText = $('toastText'); toastLink = $('toastLink');
    readerView = $('readerView'); rStage = $('rStage'); rHost = $('rHost');
    rSidePrev = $('rSidePrev'); rSideNext = $('rSideNext');
    rTop = $('rTop'); rBack = $('rBack'); rTitle = $('rTitle'); rFav = $('rFav');
    rTocBtn = $('rTocBtn'); rHlBtn = $('rHlBtn'); rSetBtn = $('rSetBtn'); rBottom = $('rBottom');
    hlDrawer = $('hlDrawer'); hlClose = $('hlClose'); hlList = $('hlList');
    rSelBar = $('rSelBar'); selHl = $('selHl'); selNote = $('selNote'); selCopy = $('selCopy');
    rHlPop = $('rHlPop'); hlNote = $('hlNote'); hlDel = $('hlDel');
    rPrev = $('rPrev'); rSlider = $('rSlider'); rNext = $('rNext'); rProgress = $('rProgress');
    rMask = $('rMask'); tocDrawer = $('tocDrawer'); tocClose = $('tocClose'); tocList = $('tocList');
    setDrawer = $('setDrawer'); setClose = $('setClose'); palRow = $('palRow');
    brightRange = $('brightRange'); brightVal = $('brightVal');
    warmRange = $('warmRange'); warmVal = $('warmVal');
    fontRange = $('fontRange'); fontVal = $('fontVal');
    fontMinus = $('fontMinus'); fontPlus = $('fontPlus');
    lineRange = $('lineRange'); lineVal = $('lineVal');
    charsRange = $('charsRange'); charsVal = $('charsVal');
    fontRow = $('fontRow'); modeRow = $('modeRow');
    colSec = $('colSec'); colRow = $('colRow'); colVal = $('colVal'); colNote = $('colNote');
    pdfSec = $('pdfSec'); pdfZoomRow = $('pdfZoomRow'); pdfInvert = $('pdfInvert');
    txtSec = $('txtSec'); txtIndent = $('txtIndent');
    epubSec = $('epubSec'); epubKeep = $('epubKeep');
    rResume = $('rResume'); rResumeText = $('rResumeText');
    rRestart = $('rRestart'); rResumeOk = $('rResumeOk');
    rLoading = $('rLoading'); rError = $('rError'); rErrorText = $('rErrorText');
    rErrorClose = $('rErrorClose');

    buildPaletteRow();
    buildFontRow();
    applyReaderPrefs();
    syncSettingsUi();
    bindEvents();

    var params = new URLSearchParams(location.search);
    state.path = params.get('path') || '';
    var bookPath = params.get('book') || '';

    loadStatus().then(function () {
      if (state.tab === 'all') loadList(false);
    });

    if (bookPath) {
      var fmt = formatFromPath(bookPath);
      if (fmt) {
        openBook({ path: bookPath, title: titleFromPath(bookPath), format: fmt, favorite: false }, true);
      } else {
        toast('这个链接里的书籍格式暂不支持。');
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
