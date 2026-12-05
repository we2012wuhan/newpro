/* ============================================================
   voice-nav.js —— 全站语音切换工具
   ------------------------------------------------------------
   首页搜索框旁的那个 🎤 现在抽成了公共件：任何工具页都会在顶部
   长出一个同样的按钮。点一下说「打开翻译」「记一笔」「出题」，
   识别后直接跳到对应工具，不用先回首页。

   实现方式：
     · 首页已经有 #toolVoice，直接复用它；
     · 其它页面优先进 .top-actions / .head .sp / .topbar-in 等
       顶部容器，找不到就固定在右上角；
     · 语音识别复用 /static/asr.js 的 TBASR；
     · 工具匹配仍然走 /api/voice-nav，前端不维护第二份工具表。

   对外 API：
     window.TBVoiceNav.handle('打开翻译')   走一遍识别结果
     window.TBVoiceNav.open()               打开结果面板
     window.TBVoiceNav.close()              关闭结果面板
   ============================================================ */
(function (global) {
  'use strict';

  var NAV_URL = '/api/voice-nav';
  var STYLE_ID = 'tbVoiceNavStyle';
  var BTN_ID = 'tbVoiceBtn';
  var NAV_ID = 'voiceNav';
  var HINT_ID = 'tbVoiceHint';
  var STYLE_VERSION = '1';

  var btn = null;
  var hint = null;
  var nav = null;
  var vnText = null;
  var vnMain = null;
  var vnCands = null;
  var vnMsg = null;
  var goTimer = 0;
  var hintTimer = 0;

  var CSS = [
    '.tb-vn-btn{display:inline-flex;align-items:center;justify-content:center;',
    'flex:0 0 auto;width:40px;height:40px;padding:0;margin:0;align-self:center;',
    'border:1px solid var(--tb-line,rgba(120,130,155,.28));border-radius:12px;',
    'background:var(--tb-card,#fff);color:var(--tb-muted,#667085);cursor:pointer;',
    'transition:border-color .2s,background .2s,color .2s}',
    '.tb-vn-btn svg{width:20px;height:20px;display:block;stroke:currentColor;stroke-width:1.7;',
    'fill:none;stroke-linecap:round;stroke-linejoin:round;transition:transform .15s}',
    '.tb-vn-btn:hover{border-color:rgba(109,124,255,.62);color:#6d7cff}',
    '.tb-vn-btn:hover svg{transform:scale(1.06)}',
    '.tb-vn-btn:active svg{transform:scale(.94)}',
    '.tb-vn-btn.rec{border-color:#e0575f;background:rgba(224,87,95,.14);color:#e0575f;',
    'animation:tbVoicePulse 1.2s ease-in-out infinite}',
    '.tb-vn-btn.rec svg{stroke-width:2}',
    '.tb-vn-btn.busy{opacity:.55;cursor:default}',
    '.tb-vn-btn.fixed{position:fixed;z-index:2147481800;width:44px;height:44px;',
    'top:calc(14px + env(safe-area-inset-top,0px));right:14px;',
    'box-shadow:0 10px 28px -14px rgba(15,23,42,.5)}',
    '@keyframes tbVoicePulse{0%,100%{box-shadow:0 0 0 0 rgba(224,87,95,.35)}',
    '50%{box-shadow:0 0 0 8px rgba(224,87,95,0)}}',
    '.tb-vn-hint{position:fixed;z-index:2147481900;right:14px;',
    'top:calc(64px + env(safe-area-inset-top,0px));max-width:min(340px,calc(100vw - 28px));',
    'padding:7px 11px;border:1px solid var(--tb-line,rgba(120,130,155,.28));border-radius:10px;',
    'background:var(--tb-card,#fff);color:var(--tb-muted,#667085);font-size:12px;line-height:1.5;',
    'box-shadow:0 12px 30px -18px rgba(15,23,42,.55);word-break:break-word;display:none}',
    '.tb-vn-hint.show{display:block}',
    '.vnav{position:fixed;inset:0;z-index:2147482000;background:rgba(6,9,20,.55);display:flex;',
    'align-items:flex-start;justify-content:center;padding:14vh 16px 16px}',
    '.vnav[hidden]{display:none}',
    '.vnav-card{width:min(520px,100%);border-radius:16px;border:1px solid var(--tb-line);',
    'background:var(--tb-card);padding:14px;display:flex;flex-direction:column;gap:10px;',
    'box-shadow:0 24px 60px -20px rgba(0,0,0,.6)}',
    '.vnav-top{display:flex;align-items:center;gap:8px}',
    '.vnav-kicker{flex:1 1 auto;font-size:12px;color:var(--tb-muted);letter-spacing:.04em}',
    '.vnav-x{min-height:32px;padding:0 12px;border-radius:999px;border:1px solid var(--tb-line);',
    'background:transparent;color:var(--tb-muted);font:inherit;cursor:pointer}',
    '.vnav-text{font-size:13px;color:var(--tb-muted);word-break:break-word}',
    '.vnav-main{font-size:15px;font-weight:600;color:var(--tb-ink)}',
    '.vnav-cands{display:flex;flex-direction:column;gap:8px}',
    '.vnav-cand{min-height:44px;padding:0 12px;border-radius:10px;border:1px solid var(--tb-line);',
    'background:transparent;color:var(--tb-ink);font:inherit;text-align:left;cursor:pointer;',
    'display:flex;align-items:center;justify-content:space-between;gap:10px}',
    '.vnav-cand:hover{border-color:rgba(109,124,255,.6)}',
    '.vnav-cand .p{color:var(--tb-muted);font-size:12px}',
    '.vnav-msg{font-size:12px;color:var(--tb-muted);min-height:1em}',
    '.vnav-open{min-height:44px;padding:0 16px;border-radius:10px;border:1px solid rgba(45,212,191,.55);',
    'background:rgba(45,212,191,.16);color:#b8f2e6;font:inherit;cursor:pointer;align-self:flex-start}',
    '.vnav-x:focus-visible,.vnav-cand:focus-visible,.vnav-open:focus-visible{',
    'outline:2px solid var(--tb-acc1,#6d7cff);outline-offset:2px}',
    '@media(prefers-reduced-motion:reduce){.tb-vn-btn.rec{animation:none}}',
    '@media(max-width:760px){.tb-vn-btn{width:36px;height:36px;border-radius:10px}',
    '.tb-vn-btn svg{width:18px;height:18px}',
    '.tb-vn-btn.fixed{width:44px;height:44px;top:calc(10px + env(safe-area-inset-top,0px));right:10px}',
    '.tb-vn-hint{top:calc(58px + env(safe-area-inset-top,0px));right:10px}',
    '.vnav{padding:10vh 12px 12px}}'
  ].join('');

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) { return; }
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.setAttribute('data-vn-version', STYLE_VERSION);
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function svgMarkup() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      '<path d="M12 2.5a2.7 2.7 0 0 0-2.7 2.7v6.6a2.7 2.7 0 1 0 5.4 0V5.2A2.7 2.7 0 0 0 12 2.5z"/>' +
      '<path d="M18.2 10.6v1.2a6.2 6.2 0 0 1-12.4 0v-1.2"/>' +
      '<path d="M12 18v3"/><path d="M9 21h6"/></svg>';
  }

  function makeButton() {
    var b = document.createElement('button');
    b.type = 'button';
    b.id = BTN_ID;
    b.className = 'tb-vn-btn';
    b.setAttribute('aria-label', '语音打开工具');
    b.setAttribute('title', '点一下说话，例如：打开翻译');
    b.innerHTML = svgMarkup();
    return b;
  }

  function mountButton() {
    var existing = document.getElementById('toolVoice');
    if (existing) { return existing; }
    var old = document.getElementById(BTN_ID);
    if (old) { return old; }

    var b = makeButton();
    var host = document.querySelector('.top-actions') ||
      document.querySelector('.head .sp') ||
      document.querySelector('.topbar-in') ||
      document.querySelector('.masthead .wrap') ||
      document.querySelector('header.top') ||
      document.querySelector('header.head') ||
      document.querySelector('.top') ||
      document.querySelector('header.topbar') ||
      document.querySelector('.topbar');

    if (host) {
      host.appendChild(b);
    } else {
      b.classList.add('fixed');
      document.body.appendChild(b);
    }
    return b;
  }

  function ensureHint() {
    hint = document.getElementById('voiceHint');
    if (hint) { return; }
    hint = document.getElementById(HINT_ID);
    if (hint) { return; }
    hint = document.createElement('div');
    hint.id = HINT_ID;
    hint.className = 'tb-vn-hint';
    hint.setAttribute('role', 'status');
    hint.setAttribute('aria-live', 'polite');
    document.body.appendChild(hint);
  }

  function paintHint(text) {
    if (!hint) { return; }
    hint.textContent = text || '';
    if (hint.classList.contains('tb-vn-hint')) {
      hint.classList.toggle('show', !!text);
    }
  }

  function showHint(text) {
    paintHint(text);
    clearTimeout(hintTimer);
    if (text) {
      hintTimer = setTimeout(function () {
        if (btn && btn.classList.contains('rec')) { return; }
        paintHint('');
      }, 8000);
    }
  }

  function ensureNav() {
    nav = document.getElementById(NAV_ID);
    if (!nav) {
      nav = document.createElement('div');
      nav.className = 'vnav';
      nav.id = NAV_ID;
      nav.hidden = true;
      nav.innerHTML = '<div class="vnav-card" role="dialog" aria-label="语音打开工具">' +
        '<div class="vnav-top"><span class="vnav-kicker">语音打开</span>' +
        '<button class="vnav-x" type="button" data-vn="cancel">取消</button></div>' +
        '<div class="vnav-text" data-vn="text"></div>' +
        '<div class="vnav-main" data-vn="main"></div>' +
        '<div class="vnav-cands" data-vn="cands"></div>' +
        '<div class="vnav-msg" data-vn="msg"></div></div>';
      document.body.appendChild(nav);
    }
    vnText = nav.querySelector('#vnText') || nav.querySelector('[data-vn="text"]');
    vnMain = nav.querySelector('#vnMain') || nav.querySelector('[data-vn="main"]');
    vnCands = nav.querySelector('#vnCands') || nav.querySelector('[data-vn="cands"]');
    vnMsg = nav.querySelector('#vnMsg') || nav.querySelector('[data-vn="msg"]');
    var cancel = nav.querySelector('#vnCancel') || nav.querySelector('[data-vn="cancel"]');
    if (cancel) { cancel.onclick = closeNav; }
    nav.onclick = function (event) {
      if (event.target === nav) { closeNav(); }
    };
  }

  function openNav() {
    if (!nav) { ensureNav(); }
    nav.hidden = false;
  }

  function closeNav() {
    if (nav) { nav.hidden = true; }
    clearTimeout(goTimer);
    if (vnCands) { vnCands.innerHTML = ''; }
  }

  function go(path, external) {
    closeNav();
    if (external) {
      window.open(path, '_blank', 'noopener');
    } else {
      location.href = path;
    }
  }

  function showOpen(text, name, path, external) {
    openNav();
    vnText.textContent = '听到：' + text;
    vnMain.textContent = '打开「' + name + '」';
    vnCands.innerHTML = '';
    if (external) {
      vnMsg.textContent = '外部工具，会在浏览器新标签打开';
      var b = document.createElement('button');
      b.className = 'vnav-open';
      b.type = 'button';
      b.textContent = '在浏览器打开';
      b.onclick = function () { go(path, true); };
      vnCands.appendChild(b);
    } else {
      vnMsg.textContent = '1.2 秒后自动打开…（点取消可停下）';
      goTimer = setTimeout(function () { go(path, false); }, 1200);
    }
  }

  function showCandidates(text, cands) {
    openNav();
    vnText.textContent = '听到：' + text;
    vnMain.textContent = '你是指哪个？';
    vnCands.innerHTML = '';
    vnMsg.textContent = '点一个打开';
    (cands || []).forEach(function (c) {
      var b = document.createElement('button');
      b.className = 'vnav-cand';
      b.type = 'button';
      var name = document.createElement('span');
      name.textContent = c.name || '';
      var where = document.createElement('span');
      where.className = 'p';
      where.textContent = c.external ? '外部' : c.path;
      b.appendChild(name);
      b.appendChild(where);
      b.onclick = function () { go(c.path, c.external); };
      vnCands.appendChild(b);
    });
  }

  function showFallback(text, data) {
    openNav();
    vnText.textContent = '听到：' + text;
    vnMain.textContent = '没找到对应工具';
    vnCands.innerHTML = '';
    vnMsg.textContent = '试试说「打开翻译」「打开笔记」或「打开出题」。';
    if (data && data.normalized) {
      vnText.textContent += '（识别为：' + data.normalized + '）';
    }
  }

  function handle(text) {
    var t = String(text || '').trim();
    if (!t) { return; }
    showHint('识别到：' + t);
    fetch(NAV_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: t })
    }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.ok) {
        showHint((d && d.msg) || '没听清，再说一次');
        return;
      }
      if (d.action === 'open') {
        showOpen(d.text || t, d.name, d.path, !!d.external);
      } else if (d.action === 'choose') {
        showCandidates(d.text || t, d.candidates);
      } else {
        var search = document.getElementById('toolSearch');
        if (search) {
          search.value = d.normalized || d.text || t;
          search.dispatchEvent(new Event('input', { bubbles: true }));
          showHint('没找到对应工具，已把「' + (d.normalized || d.text || t) + '」填进搜索框');
        } else {
          showFallback(d.text || t, d);
        }
      }
    }).catch(function () {
      showHint('网络不通，稍后再试');
    });
  }

  function bindMic() {
    if (!btn) { return; }
    if (!global.TBASR) {
      var tries = 0;
      var timer = setInterval(function () {
        if (global.TBASR) {
          clearInterval(timer);
          bindMic();
        } else if (++tries >= 20) {
          clearInterval(timer);
          btn.addEventListener('click', function () {
            if (!global.TBASR) { showHint('语音组件还没加载好，刷新一下试试。'); }
          });
        }
      }, 100);
      return;
    }
    if (btn.getAttribute('data-vn-bound') === '1') { return; }
    btn.setAttribute('data-vn-bound', '1');
    global.TBASR.bind(btn, {
      onText: handle,
      onError: function (msg) { showHint(msg); },
      onState: function (st) {
        btn.classList.toggle('rec', st === 'rec');
        btn.classList.toggle('busy', st === 'busy');
        if (st === 'rec') {
          showHint('在听… 说「打开翻译」试试');
        } else if (st === 'busy') {
          showHint('识别中…');
        } else {
          var current = hint ? hint.textContent : '';
          if (current.indexOf('在听') === 0 || current.indexOf('识别中') === 0) {
            showHint('');
          }
        }
      },
      maxSeconds: 8
    });
  }

  function init() {
    injectStyle();
    btn = mountButton();
    ensureHint();
    ensureNav();
    bindMic();
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && nav && !nav.hidden) { closeNav(); }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  global.TBVoiceNav = {
    handle: handle,
    open: openNav,
    close: closeNav,
    button: function () { return btn; }
  };
})(window);
