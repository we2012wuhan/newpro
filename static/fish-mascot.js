/* 全站大肥鱼精灵
 * ------------------------------------------------------------
 * 右下角常驻的一只胖鱼：呼吸、摆尾、眨眼、吐气泡，眼神会跟着鼠标走。
 * 点一下弹出一排小动作：吐泡泡、贴贴、转圈圈、睡觉觉、喷水。
 * 它和 AI 助手入口并排停靠，AI 面板打开时自动让位。
 * 可以按住拖到任意位置，位置记在 localStorage；双击回到 AI 入口旁边。
 *
 * 隐藏：目前全站暂停显示（HIDDEN_EVERYWHERE = true），所有页面只引入脚本、不渲染大肥鱼；
 *       改回 false 即可恢复。页面仍可用右键「隐藏大肥鱼」、window.TB_NO_FISH = true
 *       或 <body data-fish-mascot="off"> 关闭。
 * 手动喊话：window.TBFishMascot.say('今天也慢慢来～')
 * 做动作：window.TBFishMascot.play('bubbles')
 * 开关动作面板：window.TBFishMascot.menu()
 * 复位位置：window.TBFishMascot.reset()
 */
(function () {
  'use strict';

  var W = window;
  if (W.TBFishMascot) { return; }
  // 全站暂时隐藏大肥鱼：页面仍按约定引入本脚本，改回 false 即可在所有页面恢复显示。
  var HIDDEN_EVERYWHERE = true;
  if (HIDDEN_EVERYWHERE) { return; }
  if (location.pathname === '/login') { return; }
  try { if (W.self !== W.top) { return; } } catch (e) { return; }
  try {
    if (new URLSearchParams(location.search).get('embed') === '1') { return; }
  } catch (e) { /* 老浏览器：继续 */ }

  var NOTES = [
    '嗨，我是大肥鱼，今天也慢慢来～',
    '慢慢来，会比较快。',
    '记得喝口水，再继续。',
    '需要帮忙，就点右边的 ✦。',
    '摸到我了，那就再坚持一下。'
  ];

  var ACTIONS = [
    { key: 'bubbles', icon: '◌', label: '吐泡泡', phrase: '啵啵啵～' },
    { key: 'hearts', icon: '💖', label: '贴贴', phrase: '贴贴！' },
    { key: 'spin', icon: '🌀', label: '转圈圈', phrase: '转圈圈～' },
    { key: 'sleep', icon: '💤', label: '睡觉觉', phrase: '呼…呼…' },
    { key: 'water', icon: '💦', label: '喷水', phrase: '噗——' }
  ];

  // 视图状态用于拖动和休息动作；角色使用 PNG 三视图素材。
  var VIEWS = { front: '/static/fish-mascot/front.png', side: '/static/fish-mascot/side.png', back: '/static/fish-mascot/back.png' };
  var PET_HTML = '<span class="fx-layer" aria-hidden="true"></span>' +
    '<span class="pet"><img class="pet-img" src="' + VIEWS.front + '" alt="大肥鱼" draggable="false"></span>';

  function actionsMarkup() {
    var buttons = ACTIONS.map(function (action) {
      return '<button class="act" type="button" role="menuitem" data-action="' + action.key + '">' +
        '<span class="act-ico" aria-hidden="true">' + action.icon + '</span>' + action.label + '</button>';
    }).join('');
    return '<div class="actions" id="tb-fish-actions" role="menu" aria-label="大肥鱼动作" hidden>' +
      '<div class="actions-head">想看我做什么？</div>' +
      '<div class="actions-row">' + buttons + '</div></div>';
  }

  function ctxMarkup() {
    return '<div class="ctx" id="tb-fish-ctx" role="menu" aria-label="大肥鱼右键菜单" hidden>' +
      '<div class="ctx-head">大肥鱼</div>' +
      '<button class="ctx-item" type="button" role="menuitem" data-ctx-action="hide">' +
      '<span class="ctx-ico" aria-hidden="true">🙈</span><span>隐藏大肥鱼</span></button>' +
      '<div class="ctx-tip">刷新页面后会重新出现</div></div>';
  }

  var CSS = [
    ':host{all:initial;position:fixed;right:24px;bottom:20px;z-index:2147482000;',
    'width:112px;height:150px;display:block;pointer-events:none;opacity:0;',
    'transition:opacity .45s ease,right .18s ease,bottom .18s ease,left .18s ease,top .18s ease;',
    'font-family:-apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif}',
    ':host([data-ready]){opacity:1}',
    ':host(.dragging){transition:none}',
    ':host(.is-covered){opacity:0;pointer-events:none}',
    ':host(.is-covered) .fish{pointer-events:none}',
    '.fish{display:block;width:100%;height:100%;padding:0;border:0;background:none;overflow:visible;',
    'pointer-events:auto;cursor:grab;position:relative;border-radius:26px;touch-action:none;',
    'user-select:none;-webkit-user-select:none;-webkit-user-drag:none;',
    '-webkit-tap-highlight-color:transparent}',
    '.dragging .fish{cursor:grabbing}',
    '.pet{position:absolute;inset:0;z-index:1;display:flex;align-items:flex-end;justify-content:center;animation:fmFloat 5.6s ease-in-out infinite;',
    'transform:translate(var(--look-x,0px),var(--look-y,0px)) rotate(var(--tilt,0deg));',
    'transform-origin:50% 90%;transition:filter .2s ease}',
    '.pet-img{display:block;width:100%;height:100%;object-fit:contain;pointer-events:none;',
    'user-select:none;-webkit-user-drag:none;filter:drop-shadow(0 10px 16px rgba(38,54,120,.34))}',
    '.fish[data-view="side"] .pet{transform:translate(var(--look-x,0px),var(--look-y,0px)) rotate(var(--tilt,0deg))}',
    '.fish[data-view="back"] .pet{opacity:.86}',
    '.dragging .pet{filter:drop-shadow(0 18px 24px rgba(38,54,120,.46));animation-play-state:paused}',
    '.poke .pet{animation:fmPoke .9s cubic-bezier(.2,.8,.3,1)}',
    '.fish:focus-visible{outline:2px solid #6d7cff;outline-offset:5px}',
    '.bubble{position:absolute;z-index:5;right:6px;bottom:calc(100% + 2px);max-width:190px;width:max-content;',
    'padding:8px 11px;border-radius:13px;background:var(--tb-menu-bg,#ffffff);color:var(--tb-ink,#152033);',
    'border:1px solid var(--tb-line,#e4e9f1);box-shadow:0 12px 28px -14px rgba(16,24,40,.45);',
    'font-size:12px;line-height:1.55;letter-spacing:.2px;pointer-events:none;opacity:0;',
    'transform:translateY(6px) scale(.96);transform-origin:bottom right;transition:opacity .2s ease,transform .24s ease}',
    '.bubble::after{content:"";position:absolute;right:22px;bottom:-6px;width:11px;height:11px;',
    'background:inherit;border-right:1px solid var(--tb-line,#e4e9f1);border-bottom:1px solid var(--tb-line,#e4e9f1);',
    'transform:rotate(45deg);border-bottom-right-radius:2px}',
    '.bubble.left{left:6px;right:auto;transform-origin:bottom left}',
    '.bubble.left::after{right:auto;left:22px}',
    '.bubble.below{top:calc(100% + 4px);bottom:auto;transform-origin:top right}',
    '.bubble.below.left{transform-origin:top left}',
    '.bubble.below::after{top:-6px;bottom:auto;border-right:0;border-bottom:0;',
    'border-left:1px solid var(--tb-line,#e4e9f1);border-top:1px solid var(--tb-line,#e4e9f1);',
    'transform:rotate(45deg);border-bottom-right-radius:0;border-top-left-radius:2px}',
    '.bubble.show{opacity:1;transform:translateY(0) scale(1)}',
    '.fx-layer{position:absolute;inset:0;z-index:3;pointer-events:none;overflow:visible}',
    '.fx{position:absolute;pointer-events:none;opacity:0;will-change:transform,opacity;',
    'animation-duration:var(--fx-dur,1.2s);animation-delay:var(--fx-delay,0s);',
    'animation-timing-function:cubic-bezier(.2,.7,.3,1);animation-fill-mode:both}',
    '.fx-bubble{border-radius:50%;border:1.4px solid rgba(155,225,255,.92);',
    'background:radial-gradient(circle at 34% 28%,rgba(255,255,255,.98),rgba(177,235,255,.42) 42%,rgba(118,205,255,.10) 72%);',
    'box-shadow:0 0 9px rgba(125,215,255,.55),inset 0 0 4px rgba(255,255,255,.8);animation-name:fmBubbleUp}',
    '.fx-heart{color:#ff78a8;font-family:Georgia,"Times New Roman",serif;line-height:1;',
    'text-shadow:0 2px 7px rgba(255,90,150,.35);animation-name:fmHeartUp}',
    '.fx-drop{width:9px;height:12px;border:1px solid rgba(255,255,255,.9);',
    'background:radial-gradient(circle at 35% 28%,#ffffff,#9beeff 42%,#43b5ff 100%);',
    'border-radius:50% 50% 50% 0;box-shadow:0 0 7px rgba(84,185,255,.85);animation-name:fmDrop}',
    '.fx-zzz{color:#8e9cff;font-weight:800;font-size:14px;line-height:1;',
    'text-shadow:0 2px 6px rgba(90,110,255,.3);animation-name:fmZzz}',
    '.fx-spark{color:#ffd36e;font-size:13px;line-height:1;',
    'text-shadow:0 0 8px rgba(255,200,80,.75);animation-name:fmSpark}',
    '.fx-cheek{width:13px;height:7px;border-radius:50%;',
    'background:radial-gradient(ellipse,rgba(255,120,160,.82),rgba(255,120,160,0) 72%);',
    'filter:blur(.3px);animation-name:fmCheek}',
    '.pet-img.fx-spin{animation:fmSpin .95s cubic-bezier(.2,.8,.3,1)}',
    '.pet-img.fx-sleepy{animation:fmSleepy 2.6s ease-in-out}',
    '.actions{position:absolute;right:0;bottom:calc(100% + 12px);z-index:6;width:236px;padding:10px 10px 9px;',
    'border-radius:16px;background:var(--tb-menu-bg,#ffffff);color:var(--tb-text,#42506a);',
    'border:1px solid var(--tb-line,#e4e9f1);box-shadow:0 16px 34px -18px rgba(16,24,40,.5);',
    'pointer-events:auto;transform-origin:bottom right;animation:fmMenuIn .18s ease-out}',
    '.actions[hidden]{display:none!important}',
    '.actions.left{left:0;right:auto;transform-origin:bottom left}',
    '.actions.below{top:calc(100% + 12px);bottom:auto;transform-origin:top right}',
    '.actions.below.left{transform-origin:top left}',
    '.actions::after{content:"";position:absolute;right:22px;bottom:-6px;width:11px;height:11px;',
    'background:inherit;border-right:1px solid var(--tb-line,#e4e9f1);border-bottom:1px solid var(--tb-line,#e4e9f1);',
    'transform:rotate(45deg);border-bottom-right-radius:2px}',
    '.actions.left::after{right:auto;left:22px}',
    '.actions.below::after{top:-6px;bottom:auto;border-right:0;border-bottom:0;',
    'border-left:1px solid var(--tb-line,#e4e9f1);border-top:1px solid var(--tb-line,#e4e9f1);',
    'border-bottom-right-radius:0;border-top-left-radius:2px}',
    '.actions-head{font-size:11px;color:var(--tb-muted,#7e8ca3);letter-spacing:.3px;margin:0 4px 7px}',
    '.actions-row{display:flex;flex-wrap:wrap;gap:6px}',
    '.act{appearance:none;border:1px solid var(--tb-line,#e4e9f1);background:var(--tb-card-2,#fafbfe);',
    'color:var(--tb-ink,#152033);font:inherit;font-size:12px;line-height:1;padding:8px 9px;',
    'border-radius:11px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;',
    'transition:transform .15s ease,background .15s ease,border-color .15s ease}',
    '.act:hover{background:var(--tb-hover,rgba(21,32,51,.05));border-color:var(--tb-line-2,#d3dae7);',
    'transform:translateY(-1px)}',
    '.act:active{transform:scale(.96)}',
    '.act:focus-visible{outline:2px solid #6d7cff;outline-offset:2px}',
    '.act-ico{font-size:13px;line-height:1}',
    '.sleeping *{animation-play-state:paused!important}',
    '@keyframes fmFloat{0%,100%{transform:translate(var(--look-x,0px),var(--look-y,0px)) rotate(var(--tilt,0deg))}50%{transform:translate(var(--look-x,0px),calc(var(--look-y,0px) - 5px)) rotate(calc(var(--tilt,0deg) + .7deg))}}',
    '@keyframes fmPoke{0%{transform:translate(var(--look-x,0px),var(--look-y,0px)) rotate(var(--tilt,0deg))}',
    '25%{transform:translate(var(--look-x,0px),calc(var(--look-y,0px) - 13px)) rotate(-6deg) scale(1.04)}',
    '55%{transform:translate(var(--look-x,0px),calc(var(--look-y,0px) + 2px)) rotate(3deg) scale(.99)}',
    '78%{transform:translate(var(--look-x,0px),calc(var(--look-y,0px) - 4px)) rotate(-2deg)}',
    '100%{transform:translate(var(--look-x,0px),var(--look-y,0px)) rotate(var(--tilt,0deg))}}',
    '@keyframes fmBubbleUp{0%{opacity:0;transform:translate(0,0) scale(.35)}12%{opacity:.95}',
    '70%{opacity:.72}100%{opacity:0;transform:translate(var(--fx-dx,8px),var(--fx-dy,-92px)) scale(1.14)}}',
    '@keyframes fmHeartUp{0%{opacity:0;transform:translate(0,0) scale(.35) rotate(-14deg)}',
    '14%{opacity:1}100%{opacity:0;transform:translate(var(--fx-dx,0px),var(--fx-dy,-88px)) scale(1.18) rotate(18deg)}}',
    '@keyframes fmDrop{0%{opacity:0;transform:translate(0,0) scale(.35) rotate(-45deg)}',
    '14%{opacity:1}100%{opacity:0;transform:translate(var(--fx-dx,28px),var(--fx-dy,38px)) scale(.85) rotate(-45deg)}}',
    '@keyframes fmZzz{0%{opacity:0;transform:translate(0,0) scale(.45)}',
    '18%{opacity:.9}100%{opacity:0;transform:translate(var(--fx-dx,18px),var(--fx-dy,-48px)) scale(1.15) rotate(8deg)}}',
    '@keyframes fmSpark{0%{opacity:0;transform:scale(.25) rotate(0)}25%{opacity:1}',
    '100%{opacity:0;transform:scale(1.45) rotate(90deg)}}',
    '@keyframes fmCheek{0%,100%{opacity:0;transform:scale(.55)}25%,72%{opacity:.9;transform:scale(1)}}',
    '@keyframes fmSpin{0%{transform:rotate(0) scale(1)}32%{transform:rotate(150deg) scale(1.08)}',
    '66%{transform:rotate(285deg) scale(1.04)}100%{transform:rotate(360deg) scale(1)}}',
    '@keyframes fmSleepy{0%,100%{transform:scale(1)}24%,74%{transform:scaleY(.93) translateY(3px)}}',
    '@keyframes fmMenuIn{from{opacity:0;transform:translateY(6px) scale(.96)}to{opacity:1;transform:none}}',
    '.ctx{position:absolute;right:0;bottom:calc(100% + 12px);z-index:7;width:172px;padding:7px;',
    'border-radius:14px;background:var(--tb-menu-bg,#ffffff);color:var(--tb-text,#42506a);',
    'border:1px solid var(--tb-line,#e4e9f1);box-shadow:0 16px 34px -18px rgba(16,24,40,.5);',
    'pointer-events:auto;transform-origin:bottom right;animation:fmMenuIn .18s ease-out;text-align:left}',
    '.ctx[hidden]{display:none!important}',
    '.ctx.left{left:0;right:auto;transform-origin:bottom left}',
    '.ctx.below{top:calc(100% + 12px);bottom:auto;transform-origin:top right}',
    '.ctx.below.left{transform-origin:top left}',
    '.ctx-head{font-size:11px;color:var(--tb-muted,#7e8ca3);letter-spacing:.3px;margin:2px 6px 5px}',
    '.ctx-item{appearance:none;border:0;background:transparent;width:100%;display:flex;align-items:center;gap:7px;',
    'padding:8px 9px;border-radius:10px;color:var(--tb-ink,#152033);font:inherit;font-size:12.5px;line-height:1.2;',
    'cursor:pointer;text-align:left;transition:background .15s ease}',
    '.ctx-item:hover,.ctx-item:focus-visible{background:var(--tb-hover,rgba(21,32,51,.06));outline:none}',
    '.ctx-ico{font-size:14px;line-height:1}',
    '.ctx-tip{font-size:10.5px;line-height:1.4;color:var(--tb-muted,#7e8ca3);margin:5px 6px 1px}',
    '@media(max-width:700px){:host{width:82px;height:110px}.bubble{max-width:158px;font-size:11px;padding:7px 9px}',
    '.actions{width:222px;padding:8px 8px 7px}.actions-row{gap:5px}.act{font-size:11px;padding:7px 8px}}',
    '@media(prefers-reduced-motion:reduce){.pet{animation:none!important}.fx{display:none!important}',
    '.pet-img.fx-spin,.pet-img.fx-sleepy{animation:none!important}.actions{animation:none!important}}',
    '@media print{:host{display:none!important}}'
  ].join('');

  var POS_KEY = 'tb_fish_pos_v1';
  var IDLE_TURN_MS = 90000;
  var host = null, root = null, fish = null, bubble = null;
  var actionsEl = null, ctxEl = null, fxLayer = null;
  var noteTimer = 0, pokeTimer = 0, idleTimer = 0, fxClassTimer = 0;
  var view = 'front';
  var actionOpen = false;
  var ctxOpen = false;
  var petImage = null;
  var reduced = false;
  var lastPoint = 0;
  var customPos = null;
  var drag = null;
  var clickTimer = 0, suppressTimer = 0, suppressClick = false;

  function build() {
    if (document.getElementById('tb-fish-mascot')) { return false; }
    host = document.createElement('div');
    host.id = 'tb-fish-mascot';
    host.setAttribute('aria-live', 'polite');
    (document.body || document.documentElement).appendChild(host);
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style>' +
      '<button class="fish" type="button" draggable="false" aria-haspopup="menu" aria-expanded="false" ' +
      'aria-label="点我选个小动作；拖动可以换位置，双击回到 AI 助手旁边；右键可以隐藏">' +
      '<span class="bubble"></span>' + PET_HTML + '</button>' + actionsMarkup() + ctxMarkup();
    fish = root.querySelector('.fish');
    bubble = root.querySelector('.bubble');
    petImage = root.querySelector('.pet-img');
    actionsEl = root.querySelector('.actions');
    ctxEl = root.querySelector('.ctx');
    fxLayer = root.querySelector('.fx-layer');
    return true;
  }

  // 拖动时换侧面图，长时间无操作时换背面图。
  function setView(name) {
    if (!fish || !VIEWS[name] || view === name) { return; }
    view = name;
    fish.setAttribute('data-view', name);
    if (petImage) { petImage.src = VIEWS[name]; }
  }

  // 长时间没互动就转身；鼠标一动、点一下或开拖都会转回来并重新计时。
  function wake() {
    if (view === 'back') { setView('front'); }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      if (!drag) { setView('back'); }
    }, IDLE_TURN_MS);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  // 气泡靠近窗口顶部时翻到鱼下面，靠近左侧时改为左对齐，避免拖到边上后被裁掉。
  function placeBubble() {
    if (!host || !bubble) { return; }
    var r = host.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var bw = bubble.offsetWidth || (vw <= 700 ? 158 : 190);
    var bh = bubble.offsetHeight || 44;
    var rightFits = r.right - 6 - bw >= 6;
    if (rightFits) {
      bubble.classList.remove('left');
    } else {
      var leftFits = r.left + 6 + bw <= vw - 6;
      bubble.classList.toggle('left', leftFits || r.left + r.width / 2 < vw / 2);
    }
    bubble.classList.toggle('below', r.top - 6 - bh < 6);
  }

  function say(text, ms) {
    if (!bubble) { return; }
    bubble.textContent = text || NOTES[Math.floor(Math.random() * NOTES.length)];
    placeBubble();
    bubble.classList.add('show');
    clearTimeout(noteTimer);
    noteTimer = setTimeout(function () { bubble.classList.remove('show'); }, ms || 2800);
  }

  function bounce() {
    if (!fish) { return; }
    fish.classList.add('poke');
    clearTimeout(pokeTimer);
    pokeTimer = setTimeout(function () { fish.classList.remove('poke'); }, 920);
  }

  function poke() {
    bounce();
    say();
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function clearFx() {
    if (fxClassTimer) { clearTimeout(fxClassTimer); fxClassTimer = 0; }
    if (petImage) { petImage.classList.remove('fx-spin', 'fx-sleepy'); }
    if (fxLayer) {
      while (fxLayer.firstChild) { fxLayer.removeChild(fxLayer.firstChild); }
    }
  }

  // 粒子都用绝对定位的小 span，动画结束自动移除；数量有上限，连点也不会堆满页面。
  function addFx(cls, text, styles, life) {
    if (!fxLayer || reduced) { return null; }
    if (fxLayer.childElementCount > 46) { return null; }
    var node = document.createElement('span');
    node.className = 'fx ' + cls;
    if (text) { node.textContent = text; }
    Object.keys(styles).forEach(function (key) { node.style.setProperty(key, styles[key]); });
    fxLayer.appendChild(node);
    setTimeout(function () {
      if (node.parentNode) { node.parentNode.removeChild(node); }
    }, life || 2000);
    return node;
  }

  function fxBubbles() {
    for (var i = 0; i < 14; i++) {
      var size = rand(6, 15);
      addFx('fx-bubble', '', {
        left: (46 + rand(-2, 8)).toFixed(1) + '%',
        top: (45 + rand(-2, 4)).toFixed(1) + '%',
        width: size.toFixed(1) + 'px',
        height: size.toFixed(1) + 'px',
        '--fx-dx': rand(-38, 38).toFixed(1) + 'px',
        '--fx-dy': (-rand(58, 122)).toFixed(1) + 'px',
        '--fx-dur': rand(0.9, 1.7).toFixed(2) + 's',
        '--fx-delay': (i * 0.04).toFixed(2) + 's'
      }, 2600);
    }
  }

  function fxHearts() {
    // 左右分开冒，别全挤在中间的对话气泡后面。
    for (var i = 0; i < 8; i++) {
      var side = i % 2 ? -1 : 1;
      addFx('fx-heart', '♥', {
        left: (50 + side * rand(10, 28)).toFixed(1) + '%',
        top: rand(40, 62).toFixed(1) + '%',
        fontSize: rand(13, 22).toFixed(1) + 'px',
        '--fx-dx': (side * rand(6, 20)).toFixed(1) + 'px',
        '--fx-dy': (-rand(58, 96)).toFixed(1) + 'px',
        '--fx-dur': rand(1.0, 1.6).toFixed(2) + 's',
        '--fx-delay': (i * 0.06).toFixed(2) + 's'
      }, 2500);
    }
    addFx('fx-cheek', '', { left: '30%', top: '47%', '--fx-dur': '1.9s' }, 2300);
    addFx('fx-cheek', '', { right: '30%', top: '47%', '--fx-dur': '1.9s' }, 2300);
  }

  function fxSpin() {
    if (petImage) {
      petImage.classList.add('fx-spin');
      if (fxClassTimer) { clearTimeout(fxClassTimer); }
      fxClassTimer = setTimeout(function () {
        if (petImage) { petImage.classList.remove('fx-spin'); }
        fxClassTimer = 0;
      }, 980);
    }
    for (var i = 0; i < 8; i++) {
      addFx('fx-spark', '✦', {
        left: rand(8, 86).toFixed(1) + '%',
        top: rand(16, 68).toFixed(1) + '%',
        fontSize: rand(12, 20).toFixed(1) + 'px',
        '--fx-dur': rand(0.8, 1.1).toFixed(2) + 's',
        '--fx-delay': (i * 0.04).toFixed(2) + 's'
      }, 1300);
    }
  }

  function fxSleep() {
    if (petImage) {
      petImage.classList.add('fx-sleepy');
      if (fxClassTimer) { clearTimeout(fxClassTimer); }
      fxClassTimer = setTimeout(function () {
        if (petImage) { petImage.classList.remove('fx-sleepy'); }
        fxClassTimer = 0;
      }, 2600);
    }
    for (var i = 0; i < 4; i++) {
      addFx('fx-zzz', 'Z', {
        left: (60 + i * 5).toFixed(1) + '%',
        top: (42 - i * 4).toFixed(1) + '%',
        fontSize: (12 + i * 4).toFixed(1) + 'px',
        '--fx-dx': rand(12, 28).toFixed(1) + 'px',
        '--fx-dy': (-48 - i * 12).toFixed(1) + 'px',
        '--fx-delay': (i * 0.35).toFixed(2) + 's',
        '--fx-dur': '2s'
      }, 3400);
    }
  }

  function fxWater() {
    for (var i = 0; i < 12; i++) {
      var side = i % 2 ? -1 : 1;
      addFx('fx-drop', '', {
        left: (52 + rand(-3, 4)).toFixed(1) + '%',
        top: (45 + rand(-2, 5)).toFixed(1) + '%',
        width: rand(7, 12).toFixed(1) + 'px',
        height: rand(9, 15).toFixed(1) + 'px',
        '--fx-dx': (side * rand(18, 64)).toFixed(1) + 'px',
        '--fx-dy': rand(30, 74).toFixed(1) + 'px',
        '--fx-dur': rand(0.55, 0.95).toFixed(2) + 's',
        '--fx-delay': (i * 0.03).toFixed(2) + 's'
      }, 1600);
    }
  }

  function actionByKey(key) {
    for (var i = 0; i < ACTIONS.length; i++) {
      if (ACTIONS[i].key === key) { return ACTIONS[i]; }
    }
    return null;
  }

  // 动作面板是鱼按钮的兄弟节点，不能把 <button> 套进 <button> 里。
  function placeActions() {
    if (!actionsEl || !host || !actionOpen) { return; }
    var r = host.getBoundingClientRect();
    var vh = W.innerHeight || document.documentElement.clientHeight;
    var vw = W.innerWidth || document.documentElement.clientWidth;
    var aw = actionsEl.offsetWidth || 220;
    var ah = actionsEl.offsetHeight || 92;
    var spaceAbove = r.top - 8;
    var spaceBelow = vh - r.bottom - 8;
    var useBelow = spaceAbove < ah && spaceBelow > spaceAbove;
    actionsEl.classList.toggle('below', useBelow);
    var spaceLeft = r.right - 6;
    var spaceRight = vw - r.left - 6;
    actionsEl.classList.toggle('left', spaceLeft < aw && spaceRight > spaceLeft);
  }

  function syncMenuState() {
    if (fish) {
      fish.setAttribute('aria-expanded', (actionOpen || ctxOpen) ? 'true' : 'false');
    }
  }

  function placeCtx() {
    if (!ctxEl || !host || !ctxOpen) { return; }
    var r = host.getBoundingClientRect();
    var vh = W.innerHeight || document.documentElement.clientHeight;
    var vw = W.innerWidth || document.documentElement.clientWidth;
    var cw = ctxEl.offsetWidth || 172;
    var ch = ctxEl.offsetHeight || 92;
    var spaceAbove = r.top - 8;
    var spaceBelow = vh - r.bottom - 8;
    var useBelow = spaceAbove < ch && spaceBelow > spaceAbove;
    ctxEl.classList.toggle('below', useBelow);
    var spaceLeft = r.right - 6;
    var spaceRight = vw - r.left - 6;
    ctxEl.classList.toggle('left', spaceLeft < cw && spaceRight > spaceLeft);
  }

  function openCtx() {
    if (!ctxEl) { return; }
    wake();
    setView('front');
    clearTimeout(clickTimer);
    clearTimeout(noteTimer);
    closeActions();
    if (bubble) { bubble.classList.remove('show'); }
    ctxOpen = true;
    ctxEl.hidden = false;
    syncMenuState();
    placeCtx();
  }

  function closeCtx() {
    if (!ctxEl || !ctxOpen) { return; }
    ctxOpen = false;
    ctxEl.hidden = true;
    syncMenuState();
  }

  function openActions() {
    if (!actionsEl) { return; }
    wake();
    setView('front');
    clearTimeout(noteTimer);
    closeCtx();
    if (bubble) { bubble.classList.remove('show'); }
    actionOpen = true;
    actionsEl.hidden = false;
    syncMenuState();
    placeActions();
    bounce();
  }

  function closeActions() {
    if (!actionsEl || !actionOpen) { return; }
    actionOpen = false;
    actionsEl.hidden = true;
    syncMenuState();
  }

  function toggleActions() {
    if (actionOpen) { closeActions(); } else { openActions(); }
  }

  function hideFish() {
    closeCtx();
    closeActions();
    clearTimeout(clickTimer);
    clearTimeout(noteTimer);
    if (bubble) { bubble.classList.remove('show'); }
    if (host) { host.style.display = 'none'; }
  }

  function showFish() {
    if (host) { host.style.display = 'block'; layout(); }
  }

  function runAction(key) {
    var action = actionByKey(key);
    if (!action) { return; }
    closeActions();
    // 键盘选完动作后，焦点别掉在已隐藏的按钮上。
    if (fish) {
      try { fish.focus({ preventScroll: true }); } catch (err) { fish.focus(); }
    }
    wake();
    setView('front');
    clearFx();
    if (reduced) {
      bounce();
      say(action.phrase, 2600);
      return;
    }
    if (key === 'bubbles') { fxBubbles(); }
    else if (key === 'hearts') { fxHearts(); }
    else if (key === 'spin') { fxSpin(); }
    else if (key === 'sleep') { fxSleep(); }
    else if (key === 'water') { fxWater(); }
    if (key !== 'sleep' && key !== 'spin') { bounce(); }
    say(action.phrase, key === 'sleep' ? 3200 : 2400);
  }

  function readStoredPos() {
    try {
      var raw = W.localStorage.getItem(POS_KEY);
      if (!raw) { return null; }
      var p = JSON.parse(raw);
      var x = Number(p && p.x);
      var y = Number(p && p.y);
      if (!isFinite(x) || !isFinite(y)) { return null; }
      return { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
    } catch (e) { return null; }
  }

  function savePos(x, y) {
    customPos = { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
    try { W.localStorage.setItem(POS_KEY, JSON.stringify(customPos)); } catch (e) { /* 隐身模式 */ }
  }

  // 鱼在 AI 入口下面一层；贴上去会被挡住抓不回来。落点如果和入口重叠，往左挪开。
  function avoidOrb(left, top, w, h, vw, vh, margin) {
    var orb = assistantOrb();
    if (!orb) { return { left: left, top: top }; }
    var pad = 8;
    var hit = left < orb.right + pad && left + w > orb.left - pad &&
              top < orb.bottom + pad && top + h > orb.top - pad;
    if (!hit) { return { left: left, top: top }; }
    var beside = orb.left - pad - w;
    if (beside >= margin) { return { left: beside, top: top }; }
    var above = orb.top - pad - h;
    if (above >= margin) { return { left: left, top: above }; }
    var rightSide = orb.right + pad;
    if (rightSide + w <= vw - margin) { return { left: rightSide, top: top }; }
    return { left: left, top: top };
  }

  // 记住的是鱼中心在视口中的比例，换尺寸 / 转屏后仍落在相近位置。
  function applyPos() {
    if (!host || !customPos) { return false; }
    var w = host.offsetWidth || 112;
    var h = host.offsetHeight || 150;
    var vw = W.innerWidth || document.documentElement.clientWidth;
    var vh = W.innerHeight || document.documentElement.clientHeight;
    var margin = 2;
    var left = clamp(customPos.x * vw - w / 2, margin, Math.max(margin, vw - w - margin));
    var top = clamp(customPos.y * vh - h / 2, margin, Math.max(margin, vh - h - margin));
    var fixed = avoidOrb(left, top, w, h, vw, vh, margin);
    left = fixed.left;
    top = fixed.top;
    host.style.left = Math.round(left) + 'px';
    host.style.top = Math.round(top) + 'px';
    host.style.right = 'auto';
    host.style.bottom = 'auto';
    host.setAttribute('data-custom', '');
    host.setAttribute('data-ready', '');
    if (actionOpen) { placeActions(); }
    return true;
  }

  function resetPos(silent, text) {
    clearTimeout(clickTimer);
    closeActions();
    closeCtx();
    customPos = null;
    try { W.localStorage.removeItem(POS_KEY); } catch (e) { /* 忽略 */ }
    if (host) {
      host.style.left = '';
      host.style.top = '';
      host.removeAttribute('data-custom');
    }
    layout();
    if (!silent) {
      bounce();
      say(text || '回到 AI 助手旁边啦。');
    }
  }

  function onDragStart(e) {
    if (!host || !fish || drag) { return; }
    if (e.pointerType === 'mouse' && e.button !== 0) { return; }
    if (host.classList.contains('is-covered')) { return; }
    var r = host.getBoundingClientRect();
    if (!r.width || !r.height) { return; }
    drag = {
      id: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      left: r.left,
      top: r.top,
      moved: false
    };
    clearTimeout(clickTimer);
    clearTimeout(suppressTimer);
    suppressClick = false;
    closeCtx();
    if (bubble) { bubble.classList.remove('show'); }
    try { fish.setPointerCapture(e.pointerId); } catch (err) { /* 老浏览器 */ }
  }

  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.id) { return; }
    var dx = e.clientX - drag.sx;
    var dy = e.clientY - drag.sy;
    if (!drag.moved) {
      if (dx * dx + dy * dy < 16) { return; }
      drag.moved = true;
      closeActions();
      host.classList.add('dragging');
      setView('side');
    }
    if (e.cancelable) { e.preventDefault(); }
    var w = host.offsetWidth || 112;
    var h = host.offsetHeight || 150;
    var vw = W.innerWidth || document.documentElement.clientWidth;
    var vh = W.innerHeight || document.documentElement.clientHeight;
    var margin = 2;
    var left = clamp(drag.left + dx, margin, Math.max(margin, vw - w - margin));
    var top = clamp(drag.top + dy, margin, Math.max(margin, vh - h - margin));
    host.style.left = Math.round(left) + 'px';
    host.style.top = Math.round(top) + 'px';
    host.style.right = 'auto';
    host.style.bottom = 'auto';
    host.setAttribute('data-custom', '');
  }

  function onDragEnd(e) {
    if (!drag || (e && e.pointerId !== drag.id)) { return; }
    var moved = drag.moved;
    var id = drag.id;
    drag = null;
    try { fish.releasePointerCapture(id); } catch (err) { /* 已释放 */ }
    if (!host) { return; }
    if (!moved) {
      host.classList.remove('dragging');
      wake();
      return;
    }
    var vw = W.innerWidth || document.documentElement.clientWidth;
    var vh = W.innerHeight || document.documentElement.clientHeight;
    var r = host.getBoundingClientRect();
    var fixed = avoidOrb(r.left, r.top, r.width, r.height, vw, vh, 2);
    if (Math.abs(fixed.left - r.left) > 0.5 || Math.abs(fixed.top - r.top) > 0.5) {
      host.style.left = Math.round(fixed.left) + 'px';
      host.style.top = Math.round(fixed.top) + 'px';
      r = host.getBoundingClientRect();
    }
    host.classList.remove('dragging');
    setView('front');
    wake();
    savePos((r.left + r.width / 2) / Math.max(1, vw), (r.top + r.height / 2) / Math.max(1, vh));
    // 拖完松手时浏览器仍可能补一个 click，别让它误触“摸鱼”。
    suppressClick = true;
    clearTimeout(suppressTimer);
    // mouseup 后浏览器会立刻补一个 click；只挡这一下，别把用户紧接着的点击吃掉。
    suppressTimer = setTimeout(function () { suppressClick = false; }, 120);
  }

  function assistantOrb() {
    var h = document.getElementById('tbqa-host');
    if (!h || !h.shadowRoot) { return null; }
    var orb = h.shadowRoot.getElementById('orb');
    if (!orb) { return null; }
    var st = window.getComputedStyle(orb);
    if (st.display === 'none' || st.visibility === 'hidden') { return null; }
    var r = orb.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) { return null; }
    return r;
  }

  function layout() {
    if (!host) { return; }
    if (applyPos()) { return; }
    var narrow = window.innerWidth <= 700;
    var orb = assistantOrb();
    if (orb) {
      // 贴在 AI 入口左侧，底部对齐
      host.style.right = Math.max(6, Math.round(window.innerWidth - orb.left + (narrow ? 8 : 12))) + 'px';
      host.style.bottom = Math.max(6, Math.round(window.innerHeight - orb.bottom - (narrow ? 0 : 2))) + 'px';
    } else {
      host.style.right = (narrow ? 16 : 24) + 'px';
      host.style.bottom = (narrow ? 14 : 20) + 'px';
    }
    host.setAttribute('data-ready', '');
    if (actionOpen) { placeActions(); }
    if (ctxOpen) { placeCtx(); }
  }

  function cover(open) {
    if (open) { closeActions(); closeCtx(); }
    if (host) { host.classList.toggle('is-covered', !!open); }
  }

  function bind() {
    fish.addEventListener('dragstart', function (e) { e.preventDefault(); });
    // 拖着鱼经过链接 / 图片时，浏览器仍可能起原生拖拽并打断 pointer capture。
    document.addEventListener('dragstart', function (e) {
      if (drag) { e.preventDefault(); }
    }, true);
    fish.addEventListener('pointerdown', onDragStart);
    document.addEventListener('pointermove', onDragMove, { passive: false });
    document.addEventListener('pointerup', onDragEnd);
    document.addEventListener('pointercancel', onDragEnd);

    fish.addEventListener('click', function (e) {
      wake();
      if (suppressClick) {
        suppressClick = false;
        clearTimeout(suppressTimer);
        return;
      }
      // 等一小会儿，确认不是双击；双击用来回到默认停靠位置。
      if (e.detail > 1) { return; }
      clearTimeout(clickTimer);
      clickTimer = setTimeout(toggleActions, 220);
    });

    actionsEl.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
      if (!btn) { return; }
      e.preventDefault();
      e.stopPropagation();
      runAction(btn.getAttribute('data-action'));
    });
    actionsEl.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' && e.key !== 'Esc') { return; }
      closeActions();
      if (fish) { fish.focus(); }
    });

    fish.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      openCtx();
    });
    ctxEl.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-ctx-action]') : null;
      if (!btn) { return; }
      e.preventDefault();
      e.stopPropagation();
      if (btn.getAttribute('data-ctx-action') === 'hide') { hideFish(); }
    });
    ctxEl.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' && e.key !== 'Esc') { return; }
      closeCtx();
      if (fish) { fish.focus(); }
    });

    // 点面板外面或按 Esc 收起；事件从 shadow DOM 里冒出来时用 composedPath 判断。
    document.addEventListener('pointerdown', function (e) {
      if (!actionOpen && !ctxOpen) { return; }
      var path = e.composedPath ? e.composedPath() : [];
      var inside = path.length ? path.indexOf(host) !== -1 : e.target === host;
      if (!inside) { closeActions(); closeCtx(); }
    }, true);
    document.addEventListener('keydown', function (e) {
      if (!actionOpen && !ctxOpen) { return; }
      if (e.key !== 'Escape' && e.key !== 'Esc') { return; }
      closeActions();
      closeCtx();
      if (fish) { fish.focus(); }
    });

    fish.addEventListener('dblclick', function (e) {
      e.preventDefault();
      wake();
      clearTimeout(clickTimer);
      var wasCustom = !!customPos;
      resetPos(true);
      bounce();
      say(wasCustom ? '回到老位置啦。' : '我一直住在这里呀。');
    });

    // 转身后，鼠标随便动一下就转回来；一秒最多判断一次，避免高频定时器。
    var lastWake = 0;
    document.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch' || Date.now() - lastWake < 1000) { return; }
      lastWake = Date.now();
      wake();
    }, { passive: true });

    document.addEventListener('pointermove', function (e) {
      if (drag || reduced || e.pointerType === 'touch' || Date.now() - lastPoint < 55) { return; }
      lastPoint = Date.now();
      var r = fish.getBoundingClientRect();
      if (!r.width) { return; }
      var dx = e.clientX - (r.left + r.width * 0.46);
      var dy = e.clientY - (r.top + r.height * 0.5);
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      var reach = Math.min(1, len / 260);
      var lx = dx / len * 3.2 * reach;
      var ly = dy / len * 2.4 * reach;
      fish.style.setProperty('--look-x', lx.toFixed(2) + 'px');
      fish.style.setProperty('--look-y', ly.toFixed(2) + 'px');
      fish.style.setProperty('--tilt', (dx / 900).toFixed(2) + 'deg');
    }, { passive: true });

    document.addEventListener('mouseleave', function () {
      if (!fish) { return; }
      fish.style.setProperty('--look-x', '0px');
      fish.style.setProperty('--look-y', '0px');
      fish.style.setProperty('--tilt', '0deg');
    });

    document.addEventListener('tb-assistant-panel', function (e) {
      var open = !!(e && e.detail && e.detail.open);
      cover(open);
      if (bubble) { bubble.classList.remove('show'); }
      if (!open) { wake(); layout(); }
    });
    document.addEventListener('tb-focus-panel', function (e) {
      cover(e && e.detail && e.detail.open);
    });

    window.addEventListener('resize', layout);
    window.addEventListener('orientationchange', layout);
    document.addEventListener('visibilitychange', function () {
      if (host) { host.classList.toggle('sleeping', document.hidden); }
      if (document.hidden) { closeActions(); closeCtx(); }
    });

    // AI 入口会延迟两次重新定位，鱼跟着对齐
    setTimeout(layout, 700);
    setTimeout(layout, 1800);
  }

  function init() {
    if (W.TB_NO_FISH) { return; }
    if (document.body && document.body.getAttribute('data-fish-mascot') === 'off') { return; }
    reduced = !!(W.matchMedia && W.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (!build()) { return; }
    customPos = readStoredPos();
    layout();
    bind();
    wake();

    W.TBFishMascot = {
      say: say,
      poke: poke,
      play: runAction,
      menu: toggleActions,
      reset: function () { resetPos(false); },
      hide: hideFish,
      show: showFish
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
