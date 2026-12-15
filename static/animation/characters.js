/* 动画制作：扁平矢量人物（表情 / 动作 / 眨眼 / 说话嘴型）。 */
(function () {
  'use strict';
  var E = window.TBAnimEngine;
  var C = {};

  var LOOKS = {
    hero: { shirt: '#3b82f6', shirt2: '#2563eb', hair: '#2b2b33', skin: '#f4c7a3', pants: '#334155' },
    friend: { shirt: '#f59e0b', shirt2: '#d97706', hair: '#4a2f22', skin: '#f0b98f', pants: '#475569' },
    mentor: { shirt: '#7c3aed', shirt2: '#6d28d9', hair: '#c7cbd6', skin: '#e8b48d', pants: '#3f3f52' },
    child: { shirt: '#ec4899', shirt2: '#db2777', hair: '#3a2418', skin: '#f6cba7', pants: '#4f6b8f' },
    elder: { shirt: '#0d9488', shirt2: '#0f766e', hair: '#d7dbe2', skin: '#e7b58d', pants: '#3f4b5e' },
    none: { shirt: '#64748b', shirt2: '#475569', hair: '#475569', skin: '#cbd5e1', pants: '#334155' }
  };

  /* 人物库：静态扁平插画立绘（static/animation/avatars 下的透明 PNG）。 */
  var AVATARS = [
    { id: 'lin', name: '林一', src: '/static/animation/avatars/lin.png' },
    { id: 'xiaoman', name: '小满', src: '/static/animation/avatars/xiaoman.png' },
    { id: 'zhe', name: '阿哲', src: '/static/animation/avatars/zhe.png' },
    { id: 'keke', name: '可可', src: '/static/animation/avatars/keke.png' },
    { id: 'zhou', name: '老周', src: '/static/animation/avatars/zhou.png' },
    { id: 'man', name: '曼姨', src: '/static/animation/avatars/man.png' }
  ];
  var DEFAULT_AVATAR = 'lin';
  var avatarCache = {};
  var avatarAll = null;

  C.avatars = AVATARS;
  C.defaultAvatar = DEFAULT_AVATAR;

  C.avatarInfo = function (id) {
    for (var i = 0; i < AVATARS.length; i += 1) {
      if (AVATARS[i].id === id) return AVATARS[i];
    }
    return null;
  };

  function avatarRecord(id) {
    var info = C.avatarInfo(id) || C.avatarInfo(DEFAULT_AVATAR);
    if (!info) return null;
    var rec = avatarCache[info.id];
    if (!rec) {
      var img = new Image();
      rec = avatarCache[info.id] = { img: img, ready: false, failed: false };
      img.onload = function () { rec.ready = true; };
      img.onerror = function () { rec.failed = true; };
      img.src = info.src;
    }
    return rec;
  }

  C.companionAvatar = function (id) {
    // 同伴自动取库里下一位，保证双人构图风格统一。
    var key = C.avatarInfo(id) ? id : DEFAULT_AVATAR;
    var index = 0;
    for (var i = 0; i < AVATARS.length; i += 1) {
      if (AVATARS[i].id === key) { index = i; break; }
    }
    return AVATARS[(index + 1) % AVATARS.length].id;
  };

  C.preloadAvatars = function () {
    if (!avatarAll) {
      avatarAll = Promise.all(AVATARS.map(function (item) {
        avatarRecord(item.id);
        return new Promise(function (resolve) {
          var img = new Image();
          img.onload = img.onerror = function () { resolve(); };
          img.src = item.src;
        });
      }));
    }
    return avatarAll;
  };

  /* 画人物立绘：底部对齐 groundY，按高度等比缩放，facing=-1 时水平镜像。 */
  C.drawAvatar = function (ctx, opts) {
    opts = opts || {};
    var rec = avatarRecord(opts.avatar || '');
    if (!rec || !rec.ready || !rec.img.naturalWidth) return false;
    var H = opts.height || 380;
    var x = opts.x || 0;
    var groundY = opts.groundY || 0;
    var t = opts.t || 0;
    var facing = opts.facing === -1 ? -1 : 1;
    var alpha = opts.alpha == null ? 1 : opts.alpha;
    var img = rec.img;
    var w = H * img.naturalWidth / img.naturalHeight;
    var breath = Math.sin(t * 1.5) * H * 0.004;
    var nod = opts.speaking ? Math.sin(t * 6.2) * H * 0.005 : 0;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(x, groundY);
    ctx.beginPath();
    ctx.ellipse(0, 0, H * 0.2, H * 0.028, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,.16)';
    ctx.fill();
    ctx.scale(facing, 1);
    ctx.drawImage(img, -w / 2, -H + breath + nod, w, H);
    ctx.restore();
    return true;
  };

  C.palette = function (character, seed) {
    var base = LOOKS[character] || LOOKS.hero;
    var out = {
      shirt: base.shirt, shirt2: base.shirt2, hair: base.hair,
      skin: base.skin, pants: base.pants
    };
    if (seed != null) {
      var r = E.rng((seed >>> 0) + 17);
      out.shirt = E.mix(base.shirt, '#ffffff', r() * 0.12);
    }
    return out;
  };

  function capsule(ctx, x1, y1, x2, y2, width, color) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  function curvedArm(ctx, sx, sy, hx, hy, bend, width, color) {
    var mx = (sx + hx) / 2 + bend;
    var my = (sy + hy) / 2;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo(mx, my, hx, hy);
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  function eye(ctx, x, y, open, look) {
    if (open < 0.18) {
      ctx.beginPath();
      ctx.moveTo(x - 4, y);
      ctx.quadraticCurveTo(x, y + 3, x + 4, y);
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = '#2b2b33';
      ctx.stroke();
      return;
    }
    ctx.beginPath();
    ctx.ellipse(x, y, 3.4, 4.6 * open, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#2b2b33';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x + (look || 0), y - 1.6 * open, 1.1, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,.9)';
    ctx.fill();
  }

  function mouth(ctx, x, y, mood, speaking, t) {
    var open = 0;
    if (speaking) {
      open = Math.max(0, Math.sin(t * 9.5)) * 0.9 + 0.25;
    }
    ctx.lineCap = 'round';
    if (mood === 'surprised') {
      ctx.beginPath();
      ctx.ellipse(x, y + 2, 3.4 + open * 2, 5 + open * 5, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#7a3b3b';
      ctx.fill();
      return;
    }
    if (open > 0.15) {
      ctx.beginPath();
      ctx.ellipse(x, y + 2, 5, 2.4 + open * 6, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#7a3b3b';
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(x, y + 2 + open * 3, 3.2, 1.2 + open * 2, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#f3a3a3';
      ctx.fill();
      return;
    }
    ctx.beginPath();
    if (mood === 'happy' || mood === 'excited') {
      ctx.arc(x, y, 6.5, 0.15 * Math.PI, 0.85 * Math.PI);
    } else if (mood === 'sad' || mood === 'worried') {
      ctx.arc(x, y + 8, 6, 1.15 * Math.PI, 1.85 * Math.PI);
    } else if (mood === 'thoughtful') {
      ctx.moveTo(x - 4, y + 1.5);
      ctx.lineTo(x + 3, y + 0.5);
    } else if (mood === 'determined') {
      ctx.moveTo(x - 4.5, y + 1);
      ctx.lineTo(x + 4.5, y + 1);
    } else {
      ctx.arc(x, y, 5, 0.22 * Math.PI, 0.78 * Math.PI);
    }
    ctx.lineWidth = 2.3;
    ctx.strokeStyle = '#5a3a36';
    ctx.stroke();
  }

  function hair(ctx, cx, cy, r, style, color) {
    ctx.fillStyle = color;
    if (style === 'bun') {
      ctx.beginPath();
      ctx.arc(cx, cy - r * 0.98, r * 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy - r * 0.18, r * 1.02, Math.PI * 1.02, Math.PI * 2.02);
      ctx.lineTo(cx + r * 0.95, cy - r * 0.1);
      ctx.quadraticCurveTo(cx + r * 0.4, cy - r * 0.55, cx - r * 0.9, cy - r * 0.28);
      ctx.closePath();
      ctx.fill();
    } else if (style === 'short') {
      ctx.beginPath();
      ctx.arc(cx, cy - r * 0.12, r * 1.0, Math.PI * 0.98, Math.PI * 2.04);
      ctx.quadraticCurveTo(cx + r * 0.9, cy - r * 0.35, cx + r * 0.55, cy - r * 0.42);
      ctx.quadraticCurveTo(cx + r * 0.2, cy - r * 0.9, cx - r * 0.55, cy - r * 0.5);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy - r * 0.15, r * 1.0, Math.PI * 0.96, Math.PI * 2.04);
      ctx.lineTo(cx + r * 0.78, cy + r * 0.1);
      ctx.quadraticCurveTo(cx + r * 0.5, cy - r * 0.55, cx - r * 0.72, cy - r * 0.2);
      ctx.closePath();
      ctx.fill();
    }
  }

  var HAND_DOWN = { x: 0.19, y: -0.38 };

  function handTarget(action, facing, t, side) {
    var sway = Math.sin(t * 1.7 + (side > 0 ? 0 : 1.3)) * 0.008;
    switch (action) {
      case 'talk':
        if (side > 0) {
          return { x: facing * (0.2 + Math.sin(t * 2.2) * 0.02), y: -0.64 + Math.sin(t * 3.1) * 0.02 };
        }
        return { x: side * 0.2, y: -0.37 + sway };
      case 'point':
        if (side === facing) return { x: facing * 0.4, y: -0.64 };
        return { x: side * 0.18, y: -0.37 };
      case 'think':
        if (side > 0) return { x: 0.1, y: -0.79 };
        return { x: -0.19, y: -0.36 };
      case 'walk':
        return { x: side * 0.15 + Math.sin(t * 5 + (side > 0 ? 0 : Math.PI)) * 0.08, y: -0.36 };
      case 'run':
        return { x: side * 0.18 + Math.sin(t * 9 + (side > 0 ? 0 : Math.PI)) * 0.13, y: -0.5 };
      case 'wave':
        if (side > 0) return { x: facing * 0.32, y: -0.96 + Math.sin(t * 7) * 0.09 };
        return { x: -0.19, y: -0.36 };
      case 'read':
        return { x: side * 0.13, y: -0.53 };
      case 'drink':
        if (side > 0) return { x: 0.06, y: -0.82 };
        return { x: -0.19, y: -0.36 };
      case 'shrug':
        return { x: side * 0.3, y: -0.72 + Math.sin(t * 1.8) * 0.012 };
      case 'handshake':
        if (side > 0) return { x: facing * 0.36, y: -0.58 };
        return { x: -0.19, y: -0.36 };
      case 'work':
        return { x: side * 0.12, y: -0.5 + Math.sin(t * 8 + side) * 0.018 };
      case 'present':
        return { x: side * 0.34, y: -0.57 };
      case 'celebrate':
        return { x: side * 0.22, y: -0.98 + Math.sin(t * 4 + side) * 0.02 };
      default:
        return { x: side * HAND_DOWN.x, y: HAND_DOWN.y + sway };
    }
  }

  function legTargets(action, t) {
    if (action === 'walk' || action === 'run') {
      var speed = action === 'run' ? 9 : 5;
      var reach = action === 'run' ? 0.14 : 0.1;
      var lift = action === 'run' ? 0.07 : 0.04;
      var a = Math.sin(t * speed);
      return [
        { x: 0.09 + a * reach, y: Math.max(0, -a) * lift },
        { x: -0.09 - a * reach, y: Math.max(0, a) * lift }
      ];
    }
    return [{ x: 0.085, y: 0 }, { x: -0.085, y: 0 }];
  }

  C.draw = function (ctx, opts) {
    opts = opts || {};
    var H = opts.height || 380;
    var x = opts.x || 0;
    var groundY = opts.groundY || 0;
    var t = opts.t || 0;
    var action = opts.action || 'idle';
    var mood = opts.mood || 'calm';
    var facing = opts.facing === -1 ? -1 : 1;
    var speaking = !!opts.speaking;
    var seed = opts.seed || E.hashString(action + mood);
    var pal = Object.assign(C.palette(opts.character, seed), opts.palette || {});
    var charId = opts.character || 'hero';

    var r = H * 0.112;
    var headY = -H * 0.82;
    var breath = Math.sin(t * 1.6) * H * 0.004;
    var hipY = -H * 0.38 + breath;
    var shoulderY = -H * 0.7 + breath;
    var shirtW = H * 0.075;
    var armW = H * 0.062;
    var legW = H * 0.082;

    ctx.save();
    ctx.translate(x, groundY);

    /* 地面投影 */
    ctx.beginPath();
    ctx.ellipse(0, 0, H * 0.2, H * 0.028, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,.16)';
    ctx.fill();

    /* 腿 */
    var legs = legTargets(action, t);
    ctx.save();
    ctx.lineCap = 'round';
    for (var li = 0; li < 2; li += 1) {
      var lx = legs[li].x * H;
      var ly = legs[li].y * H;
      ctx.strokeStyle = pal.pants;
      ctx.lineWidth = legW;
      ctx.beginPath();
      ctx.moveTo(li === 0 ? -H * 0.055 : H * 0.055, hipY);
      ctx.lineTo(lx, -H * 0.02 - ly);
      ctx.stroke();
      ctx.strokeStyle = '#1f2937';
      ctx.lineWidth = legW * 0.92;
      ctx.beginPath();
      ctx.moveTo(lx, -H * 0.02 - ly);
      ctx.lineTo(lx + facing * H * 0.035, -ly);
      ctx.stroke();
    }
    ctx.restore();

    /* 后侧手臂 */
    var bHand = handTarget(action, facing, t, -1);
    curvedArm(ctx, -H * 0.13, shoulderY + H * 0.02,
      bHand.x * H, bHand.y * H + breath, -H * 0.05, armW,
      E.mix(pal.shirt2, '#000000', 0.12));
    ctx.beginPath();
    ctx.arc(bHand.x * H, bHand.y * H + breath, armW * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = E.mix(pal.skin, '#000000', 0.1);
    ctx.fill();

    /* 身体 */
    ctx.beginPath();
    ctx.moveTo(-H * 0.155, shoulderY);
    ctx.quadraticCurveTo(-H * 0.19, hipY, -H * 0.1, hipY + H * 0.02);
    ctx.lineTo(H * 0.1, hipY + H * 0.02);
    ctx.quadraticCurveTo(H * 0.19, hipY, H * 0.155, shoulderY);
    ctx.quadraticCurveTo(0, shoulderY - H * 0.045, -H * 0.155, shoulderY);
    ctx.closePath();
    var grad = ctx.createLinearGradient(0, shoulderY, 0, hipY);
    grad.addColorStop(0, pal.shirt);
    grad.addColorStop(1, pal.shirt2);
    ctx.fillStyle = grad;
    ctx.fill();

    /* 衣领 / 装饰 */
    ctx.beginPath();
    ctx.moveTo(-H * 0.045, shoulderY - H * 0.012);
    ctx.lineTo(0, shoulderY + H * 0.07);
    ctx.lineTo(H * 0.045, shoulderY - H * 0.012);
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.lineWidth = Math.max(2, H * 0.008);
    ctx.stroke();

    /* 脖子 */
    ctx.fillStyle = E.mix(pal.skin, '#000000', 0.08);
    ctx.fillRect(-H * 0.032, shoulderY - H * 0.055, H * 0.064, H * 0.07);

    /* 头 */
    ctx.beginPath();
    ctx.arc(0, headY, r, 0, Math.PI * 2);
    ctx.fillStyle = pal.skin;
    ctx.fill();

    /* 耳朵 */
    ctx.beginPath();
    ctx.arc(facing * r * 0.92, headY + r * 0.1, r * 0.2, 0, Math.PI * 2);
    ctx.fillStyle = E.mix(pal.skin, '#000000', 0.07);
    ctx.fill();

    /* 头发 */
    hair(ctx, 0, headY, r,
      charId === 'friend' ? 'bun' : charId === 'mentor' ? 'wave' : 'short',
      pal.hair);

    /* 五官 */
    var blinkPhase = ((t + (seed % 100) / 23) % 3.7);
    var eyeOpen = blinkPhase < 0.13 ? 0.05 : 1;
    var look = mood === 'thoughtful' ? facing * 1.4 : 0;
    var eyeY = headY + r * 0.08;
    eye(ctx, -r * 0.34, eyeY, eyeOpen, look);
    eye(ctx, r * 0.34, eyeY, eyeOpen, look);

    /* 眉毛 */
    ctx.strokeStyle = E.mix(pal.hair, '#000000', 0.15);
    ctx.lineWidth = Math.max(1.6, r * 0.055);
    ctx.lineCap = 'round';
    var browY = headY - r * 0.22;
    var browTilt = mood === 'sad' || mood === 'worried' ? -0.12
      : mood === 'surprised' ? -0.22
        : mood === 'determined' ? 0.16 : 0.05;
    ctx.beginPath();
    ctx.moveTo(-r * 0.52, browY + (mood === 'sad' || mood === 'worried' ? r * 0.06 : 0));
    ctx.lineTo(-r * 0.16, browY - r * browTilt);
    ctx.moveTo(r * 0.52, browY + (mood === 'sad' || mood === 'worried' ? r * 0.06 : 0));
    ctx.lineTo(r * 0.16, browY - r * browTilt);
    ctx.stroke();

    mouth(ctx, facing * r * 0.06, headY + r * 0.46, mood, speaking, t);

    /* 腮红 */
    if (mood === 'happy' || mood === 'excited') {
      ctx.beginPath();
      ctx.arc(-r * 0.6, headY + r * 0.35, r * 0.12, 0, Math.PI * 2);
      ctx.arc(r * 0.6, headY + r * 0.35, r * 0.12, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(244,114,114,.35)';
      ctx.fill();
    }

    /* 导师 / 长辈眼镜 */
    if (charId === 'mentor' || charId === 'elder') {
      ctx.strokeStyle = 'rgba(35,40,60,.75)';
      ctx.lineWidth = Math.max(1.6, r * 0.055);
      ctx.beginPath();
      ctx.arc(-r * 0.34, eyeY, r * 0.22, 0, Math.PI * 2);
      ctx.arc(r * 0.34, eyeY, r * 0.22, 0, Math.PI * 2);
      ctx.moveTo(-r * 0.12, eyeY);
      ctx.lineTo(r * 0.12, eyeY);
      ctx.stroke();
    }

    /* 前侧手臂 */
    var fHand = handTarget(action, facing, t, 1);
    curvedArm(ctx, H * 0.13, shoulderY + H * 0.02,
      fHand.x * H, fHand.y * H + breath, H * 0.05, armW, pal.shirt);
    ctx.beginPath();
    ctx.arc(fHand.x * H, fHand.y * H + breath, armW * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = pal.skin;
    ctx.fill();

    ctx.restore();
  };

  /* 对话气泡（文字用 fillText，不拼 HTML） */
  C.bubble = function (ctx, text, x, y, w, opts) {
    opts = opts || {};
    if (!text) return;
    var alpha = opts.alpha == null ? 1 : opts.alpha;
    if (alpha <= 0.01) return;
    var size = opts.font || Math.max(18, (opts.height || 380) * 0.06);
    var tail = opts.tail === false ? 0 : 18;
    ctx.save();
    ctx.font = E.font(size, 600);
    var lines = E.wrapText(ctx, text, w - 36, 3);
    var lineH = size * 1.45;
    var h = lines.length * lineH + 26;
    var bx = x - w / 2;
    var by = y - h - tail;
    ctx.globalAlpha = alpha;
    ctx.shadowColor = 'rgba(0,0,0,.18)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 5;
    E.fillRoundRect(ctx, bx, by, w, h, Math.min(18, h / 3),
      opts.bg || 'rgba(255,255,255,.97)');
    ctx.shadowColor = 'transparent';
    if (tail) {
      ctx.beginPath();
      ctx.moveTo(x - tail * 0.55, by + h - 1);
      ctx.lineTo(x + (opts.tailLeft ? -tail * 0.2 : tail * 0.2), by + h + tail);
      ctx.lineTo(x + tail * 0.55, by + h - 1);
      ctx.closePath();
      ctx.fillStyle = opts.bg || 'rgba(255,255,255,.97)';
      ctx.fill();
    }
    ctx.fillStyle = opts.color || '#1d2333';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (var i = 0; i < lines.length; i += 1) {
      ctx.fillText(lines[i], bx + 18, by + 13 + i * lineH);
    }
    ctx.restore();
  };

  window.TBAnimChars = C;
})();
