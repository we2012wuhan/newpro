/* static/books-core.js — 电子书阅读器公共工具与阅读偏好（不改动 DOM 结构，只做安全创建与本地存储） */
(function () {
  'use strict';

  var PREFS_KEY = 'tb_reader_prefs_v1';

  var DEFAULTS = {
    palette: 'paper',
    brightness: 100,
    warmth: 20,
    fontSize: 20,
    lineHeight: 1.8,
    chars: 34,
    fontFamily: 'system',
    pageMode: 'paginated',
    columns: 1,
    epubKeepBookStyle: false,
    pdfInvertNight: false,
    txtIndent: true
  };

  var PALETTES = [
    { id: 'site', name: '跟随主题', swatch: ['var(--tb-bg)', 'var(--tb-ink)'] },
    { id: 'paper', name: '暖纸', swatch: ['#f4ecd8', '#3b3328'] },
    { id: 'green', name: '护眼绿', swatch: ['#dcecdf', '#22382b'] },
    { id: 'sepia', name: '深纸', swatch: ['#ead8b7', '#4a3622'] },
    { id: 'dark', name: '夜间', swatch: ['#14171a', '#c9c5bb'] }
  ];

  var PALETTE_COLORS = {
    paper: { bg: '#f4ecd8', surface: '#ece0c6', text: '#3b3328', muted: '#7c6e5a', accent: '#8a6a3f', line: 'rgba(59,51,40,.15)' },
    green: { bg: '#dcecdf', surface: '#cfe3d3', text: '#22382b', muted: '#5e7667', accent: '#3f7a5a', line: 'rgba(34,56,43,.15)' },
    sepia: { bg: '#ead8b7', surface: '#e0cba5', text: '#4a3622', muted: '#806b52', accent: '#8a5a2b', line: 'rgba(74,54,34,.16)' },
    dark: { bg: '#14171a', surface: '#1e2328', text: '#c9c5bb', muted: '#8d897f', accent: '#c7a26b', line: 'rgba(201,197,187,.15)' }
  };

  var FONTS = [
    { id: 'system', name: '系统默认', stack: '-apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif' },
    { id: 'serif', name: '衬线', stack: '"Songti SC","Noto Serif SC","Source Han Serif SC",STSong,SimSun,serif' },
    { id: 'sans', name: '黑体', stack: '"PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif' }
  ];

  var SCRIPT_CACHE = {};

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clamp(n, lo, hi) {
    n = Number(n);
    if (!isFinite(n)) n = lo;
    return n < lo ? lo : (n > hi ? hi : n);
  }

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function fontStack(id) {
    for (var i = 0; i < FONTS.length; i += 1) {
      if (FONTS[i].id === id) return FONTS[i].stack;
    }
    return FONTS[0].stack;
  }

  function paletteInfo(id) {
    for (var i = 0; i < PALETTES.length; i += 1) {
      if (PALETTES[i].id === id) return PALETTES[i];
    }
    return PALETTES[1];
  }

  function debounce(fn, wait) {
    var timer = null;
    var lastArgs = null;
    function invoke() {
      timer = null;
      var args = lastArgs;
      lastArgs = null;
      fn.apply(null, args || []);
    }
    function wrapped() {
      lastArgs = Array.prototype.slice.call(arguments);
      if (timer) clearTimeout(timer);
      timer = setTimeout(invoke, wait);
    }
    wrapped.flush = function () {
      if (timer) {
        clearTimeout(timer);
        invoke();
      }
    };
    wrapped.cancel = function () {
      if (timer) clearTimeout(timer);
      timer = null;
      lastArgs = null;
    };
    return wrapped;
  }

  function fetchJson(url, opts) {
    var options = Object.assign({ credentials: 'same-origin', headers: { 'Accept': 'application/json' } }, opts || {});
    return fetch(url, options).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (e) {
          data = null;
        }
        if (!res.ok) {
          var msg = (data && (data.error || data.message)) || ('请求失败（HTTP ' + res.status + '）');
          var err = new Error(msg);
          err.status = res.status;
          throw err;
        }
        if (data && data.ok === false) {
          var e2 = new Error(data.error || data.message || '请求失败');
          e2.status = res.status;
          throw e2;
        }
        return data || {};
      });
    });
  }

  function loadScript(src) {
    if (SCRIPT_CACHE[src]) return SCRIPT_CACHE[src];
    SCRIPT_CACHE[src] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.async = false;
      s.onload = function () { resolve(src); };
      s.onerror = function () {
        delete SCRIPT_CACHE[src];
        reject(new Error('组件加载失败：' + src));
      };
      document.head.appendChild(s);
    });
    return SCRIPT_CACHE[src];
  }

  function formatSize(bytes) {
    var n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatWhen(value) {
    if (!value) return '';
    var d = new Date(value);
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    var diff = now.getTime() - d.getTime();
    if (diff >= 0 && diff < 60 * 1000) return '刚刚';
    if (diff >= 0 && diff < 60 * 60 * 1000) return Math.max(1, Math.floor(diff / 60000)) + ' 分钟前';
    if (diff >= 0 && diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + ' 小时前';
    if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function defaults() {
    return Object.assign({}, DEFAULTS);
  }

  function sanitizePrefs(raw) {
    var src = (raw && typeof raw === 'object') ? raw : {};
    var out = defaults();
    var pal = paletteInfo(src.palette);
    out.palette = pal.id;
    if (isNum(src.brightness)) out.brightness = Math.round(clamp(src.brightness, 40, 100));
    if (isNum(src.warmth)) out.warmth = Math.round(clamp(src.warmth, 0, 100));
    if (isNum(src.fontSize)) out.fontSize = Math.round(clamp(src.fontSize, 16, 32));
    if (isNum(src.lineHeight)) out.lineHeight = Math.round(clamp(src.lineHeight, 1.5, 2.2) * 100) / 100;
    if (isNum(src.chars)) out.chars = Math.round(clamp(src.chars, 28, 40));
    for (var i = 0; i < FONTS.length; i += 1) {
      if (FONTS[i].id === src.fontFamily) out.fontFamily = src.fontFamily;
    }
    if (src.pageMode === 'paginated' || src.pageMode === 'scroll') out.pageMode = src.pageMode;
    if (isNum(src.columns)) out.columns = Math.round(clamp(src.columns, 1, 3));
    if (typeof src.epubKeepBookStyle === 'boolean') out.epubKeepBookStyle = src.epubKeepBookStyle;
    if (typeof src.pdfInvertNight === 'boolean') out.pdfInvertNight = src.pdfInvertNight;
    if (typeof src.txtIndent === 'boolean') out.txtIndent = src.txtIndent;
    return out;
  }

  function loadPrefs() {
    try {
      var raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return defaults();
      return sanitizePrefs(JSON.parse(raw));
    } catch (e) {
      return defaults();
    }
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(sanitizePrefs(prefs)));
    } catch (e) {
      /* 隐私模式 / 配额用尽：静默，本次会话内存里的偏好仍然生效 */
    }
  }

  function readCssVar(name, fallback) {
    try {
      var v = getComputedStyle(document.documentElement).getPropertyValue(name);
      v = String(v || '').trim();
      return v || fallback;
    } catch (e) {
      return fallback;
    }
  }

  function paletteColors(palette) {
    if (palette === 'site') {
      return {
        bg: readCssVar('--tb-bg', '#eef2f9'),
        surface: readCssVar('--tb-bg-2', '#e8edf7'),
        text: readCssVar('--tb-ink', '#1f2a44'),
        muted: readCssVar('--tb-muted', '#6b7690'),
        accent: readCssVar('--tb-acc1', '#4c5aa8'),
        line: readCssVar('--tb-line', 'rgba(31,42,68,.15)')
      };
    }
    return Object.assign({}, PALETTE_COLORS[palette] || PALETTE_COLORS.paper);
  }

  function applyPrefs(root, prefs) {
    if (!root) return;
    var p = sanitizePrefs(prefs);
    root.setAttribute('data-palette', p.palette);
    root.classList.toggle('r-dark', p.palette === 'dark');
    root.style.setProperty('--r-font-size', p.fontSize + 'px');
    root.style.setProperty('--r-line-height', String(p.lineHeight));
    root.style.setProperty('--r-chars', String(p.chars));
    root.style.setProperty('--r-font-family', fontStack(p.fontFamily));
    var dim = root.querySelector('#rDim');
    if (dim) dim.style.opacity = String((100 - p.brightness) / 100);
    var warm = root.querySelector('#rWarm');
    if (warm) warm.style.opacity = String((p.warmth / 100) * 0.28);
  }

  /* ---------------------------------------------------- 本地书本缓存（Cache Storage）
   * 重新打开同一本书时直接用本地缓存的字节和 EPUB 进度索引，不再每次都从云盘经
   * 服务器重新下载 / 重新计算；按 路径 + 大小 + 修改时间 判断缓存是否失效。
   * Cache Storage 不可用（隐私模式 / 非安全上下文）时静默退回普通网络加载。 */
  var BOOK_CACHE = 'tb-books-data-v1';
  var LOC_CACHE = 'tb-books-loc-v1';
  var BOOK_CACHE_MAX_COUNT = 8;
  var BOOK_CACHE_MAX_BYTES = 320 * 1024 * 1024;
  var BOOK_CACHE_MAX_FILE = 120 * 1024 * 1024;
  var BOOK_CACHE_TTL = 30 * 24 * 60 * 60 * 1000;

  function cacheUsable() {
    try {
      return typeof caches !== 'undefined' && !!caches && typeof caches.open === 'function' &&
        typeof Response === 'function' && location.protocol !== 'file:';
    } catch (e) {
      return false;
    }
  }

  function cacheUrl(kind, query) {
    return location.origin + '/__tb_books_cache__/' + kind + '?' + query;
  }

  function bookCacheKey(path) {
    return cacheUrl('book', 'path=' + encodeURIComponent(path));
  }

  function locCacheKey(path, fp) {
    return cacheUrl('loc', 'path=' + encodeURIComponent(path) + '&fp=' + encodeURIComponent(fp || ''));
  }

  function cacheGetBook(path, meta) {
    if (!cacheUsable() || !path) return Promise.resolve(null);
    var key = bookCacheKey(path);
    return caches.open(BOOK_CACHE).then(function (cache) {
      return cache.match(key);
    }).then(function (res) {
      if (!res) return null;
      var size = Number(res.headers.get('X-TB-Size') || 0);
      var modified = res.headers.get('X-TB-Modified') || '';
      var saved = Number(res.headers.get('X-TB-Saved') || 0);
      if (meta) {
        if (meta.modified && modified && meta.modified !== modified) return null;
        if (meta.size && size && Number(meta.size) !== size) return null;
      }
      var verified = !!(meta && meta.modified && modified && meta.modified === modified);
      if (!verified && saved && Date.now() - saved > BOOK_CACHE_TTL) return null;
      return res.arrayBuffer();
    }).catch(function () { return null; });
  }

  function cachePutBook(path, meta, buffer) {
    if (!cacheUsable() || !path || !buffer) return Promise.resolve();
    var size = buffer.byteLength || 0;
    if (size <= 0 || size > BOOK_CACHE_MAX_FILE) return Promise.resolve();
    var key = bookCacheKey(path);
    var headers = {
      'X-TB-Size': String(size),
      'X-TB-Modified': String((meta && meta.modified) || ''),
      'X-TB-Saved': String(Date.now())
    };
    return caches.open(BOOK_CACHE).then(function (cache) {
      return cache.keys().then(function (reqs) {
        var entries = [];
        var chain = Promise.resolve();
        reqs.forEach(function (req) {
          if (req.url === key) return;
          chain = chain.then(function () {
            return cache.match(req).then(function (r) {
              if (!r) return null;
              entries.push({
                req: req,
                size: Number(r.headers.get('X-TB-Size') || 0),
                saved: Number(r.headers.get('X-TB-Saved') || 0)
              });
              return null;
            }, function () { return null; });
          });
        });
        return chain.then(function () {
          entries.sort(function (a, b) { return a.saved - b.saved; });
          var count = entries.length + 1;
          var total = size;
          entries.forEach(function (e) { total += e.size; });
          var drop = Promise.resolve();
          entries.forEach(function (e) {
            if (count > BOOK_CACHE_MAX_COUNT || total > BOOK_CACHE_MAX_BYTES) {
              count -= 1;
              total -= e.size;
              drop = drop.then(function () { return cache.delete(e.req); }).catch(function () {});
            }
          });
          return drop;
        });
      }).then(function () {
        return cache.put(key, new Response(buffer, { headers: headers }));
      }).catch(function () {
        return cache.delete(key).catch(function () {});
      });
    }).catch(function () {});
  }

  function cacheGetLoc(path, fp) {
    if (!cacheUsable() || !path) return Promise.resolve(null);
    return caches.open(LOC_CACHE).then(function (cache) {
      return cache.match(locCacheKey(path, fp));
    }).then(function (res) {
      if (!res) return null;
      return res.text().then(function (text) {
        try { return JSON.parse(text); } catch (e) { return null; }
      });
    }).catch(function () { return null; });
  }

  function cachePutLoc(path, fp, value) {
    if (!cacheUsable() || !path || value === null || value === undefined) return Promise.resolve();
    var key = locCacheKey(path, fp);
    return caches.open(LOC_CACHE).then(function (cache) {
      return cache.keys().then(function (reqs) {
        var extra = reqs.length - 39;
        if (extra <= 0) return null;
        // 只保留最近 40 本的 locations
        return Promise.all(reqs.slice(0, extra).map(function (req) {
          return cache.delete(req).catch(function () {});
        }));
      }).then(function () {
        return cache.put(key, new Response(JSON.stringify(value), {
          headers: { 'Content-Type': 'application/json' }
        }));
      }).catch(function () {});
    }).catch(function () {});
  }

  window.TBBooksCore = {
    PREFS_KEY: PREFS_KEY,
    DEFAULTS: DEFAULTS,
    PALETTES: PALETTES,
    FONTS: FONTS,
    el: el,
    clamp: clamp,
    debounce: debounce,
    fetchJson: fetchJson,
    loadScript: loadScript,
    formatSize: formatSize,
    formatWhen: formatWhen,
    prefersReducedMotion: prefersReducedMotion,
    defaults: defaults,
    sanitizePrefs: sanitizePrefs,
    loadPrefs: loadPrefs,
    savePrefs: savePrefs,
    paletteInfo: paletteInfo,
    paletteColors: paletteColors,
    fontStack: fontStack,
    applyPrefs: applyPrefs,
    cacheGetBook: cacheGetBook,
    cachePutBook: cachePutBook,
    cacheGetLoc: cacheGetLoc,
    cachePutLoc: cachePutLoc
  };
})();
