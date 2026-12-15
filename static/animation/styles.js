/* 动画制作：四种画风（动态文字 / 白板讲解 / 图标解说 / 场景故事）。 */
(function () {
  'use strict';
  var E = window.TBAnimEngine;
  var C = window.TBAnimChars;
  var S = {};

  function unit(W, H) { return Math.min(W, H); }
  function margin(W, H) { return Math.min(W, H) * 0.06; }
  function handFont(size, weight) {
    return (weight || 600) + ' ' + Math.round(size) +
      'px "Kaiti SC","STKaiti","KaiTi","PingFang SC",sans-serif';
  }
  function line(ctx, x1, y1, x2, y2, color, w) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  /* 逐字排布：返回按行组织的字符与宽度 */
  function charLayout(ctx, text, font, maxWidth, maxLines) {
    ctx.save();
    ctx.font = font;
    var content = String(text || '').replace(/\s+/g, ' ').trim();
    var lines = [];
    var cur = { chars: [], width: 0, text: '' };
    var noStart = /[，。！？、；：,.!?;:）)】》」』%]/;
    for (var i = 0; i < content.length; i += 1) {
      var ch = content[i];
      var w = ctx.measureText(ch).width;
      if (cur.chars.length && cur.width + w > maxWidth && !noStart.test(ch)) {
        lines.push(cur);
        cur = { chars: [], width: 0, text: '' };
        if (maxLines && lines.length >= maxLines) break;
      }
      if (!cur.chars.length && /[，。！？、；：,.!?;:]/.test(ch)) continue;
      cur.chars.push({ ch: ch, w: w, src: i });
      cur.text += ch;
      cur.width += w;
    }
    if (cur.chars.length && (!maxLines || lines.length < maxLines)) {
      lines.push(cur);
    }
    if (maxLines && lines.length >= maxLines && cur.chars.length) {
      var last = lines[maxLines - 1];
      if (last && last.chars.length > 1) {
        var removed = last.chars.pop();
        last.width -= removed.w;
        last.text = last.text.slice(0, -1) + '…';
        var ew = ctx.measureText('…').width;
        last.chars.push({ ch: '…', w: ew });
        last.width += ew;
      }
    }
    ctx.restore();
    return { lines: lines, total: lines.reduce(function (n, l) { return n + l.chars.length; }, 0) };
  }

  function markChars(text, emphasis) {
    var marks = {};
    var source = String(text || '');
    (emphasis || []).forEach(function (word) {
      if (!word) return;
      var start = 0;
      while (start < source.length) {
        var idx = source.indexOf(word, start);
        if (idx < 0) break;
        for (var i = idx; i < idx + word.length; i += 1) marks[i] = true;
        start = idx + word.length;
      }
    });
    return marks;
  }

  function accentRuns(lineObj, startIndex, marks) {
    var runs = [];
    var run = null;
    var x = 0;
    for (var i = 0; i < lineObj.chars.length; i += 1) {
      var marked = !!marks[lineObj.chars[i].src];
      if (marked) {
        if (!run) run = { x1: x, x2: x };
        run.x2 = x + lineObj.chars[i].w;
      } else if (run) {
        runs.push(run);
        run = null;
      }
      x += lineObj.chars[i].w;
    }
    if (run) runs.push(run);
    return runs;
  }

  /* 动态逐字入场（kinetic） */
  function drawStaggerChars(ctx, layout, centerX, topY, opts) {
    var lineH = opts.lineH;
    var marks = opts.marks;
    var idx = 0;
    ctx.save();
    ctx.font = opts.font;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    layout.lines.forEach(function (lineObj, li) {
      var startX = centerX - lineObj.width / 2;
      var x = startX;
      var y = topY + li * lineH;
      var runs = accentRuns(lineObj, idx, marks);
      for (var i = 0; i < lineObj.chars.length; i += 1) {
        var ch = lineObj.chars[i];
        var p = E.clamp((opts.time - idx * (opts.stagger || 0.028) - 0.12) / 0.34, 0, 1);
        var marked = !!marks[ch.src];
        if (p > 0.01) {
          var e = E.easeOutCubic(p);
          var sc = 0.72 + 0.28 * E.easeOutBack(p);
          ctx.save();
          ctx.globalAlpha = e * opts.alpha;
          ctx.translate(x + ch.w / 2, y + lineH / 2 + (1 - e) * lineH * 0.35);
          ctx.scale(sc, sc);
          ctx.fillStyle = marked ? opts.hi : opts.color;
          if (marked && opts.glow) {
            ctx.shadowColor = E.rgba(opts.hi, 0.55);
            ctx.shadowBlur = 26;
          }
          ctx.fillText(ch.ch, -ch.w / 2, -lineH * 0.4);
          if (marked && opts.scaleMark && p > 0.6) {
            ctx.shadowColor = 'transparent';
          }
          ctx.restore();
        }
        x += ch.w;
        idx += 1;
      }
      if (opts.underline) {
        ctx.save();
        ctx.globalAlpha = opts.alpha * 0.9;
        runs.forEach(function (r) {
          var bx = startX + r.x1;
          var bw = Math.max(8, r.x2 - r.x1);
          var by = y + lineH * 0.92;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          var steps = Math.max(4, Math.round(bw / 18));
          for (var k = 1; k <= steps; k += 1) {
            ctx.lineTo(bx + (bw * k) / steps,
              by + Math.sin(k * 1.6 + li) * 3.2);
          }
          ctx.strokeStyle = opts.hi;
          ctx.lineWidth = Math.max(3, opts.lineH * 0.045);
          ctx.lineCap = 'round';
          ctx.stroke();
        });
        ctx.restore();
      }
    });
    ctx.restore();
  }

  /* 白板逐字“写出来” */
  function drawRevealChars(ctx, layout, x, topY, opts) {
    var marks = opts.marks;
    var idx = 0;
    var shown = opts.reveal * layout.total;
    ctx.save();
    ctx.font = opts.font;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    layout.lines.forEach(function (lineObj, li) {
      var cx = opts.align === 'center' ? x - lineObj.width / 2 : x;
      var y = topY + li * opts.lineH;
      var runs = accentRuns(lineObj, idx, marks);
      for (var i = 0; i < lineObj.chars.length; i += 1) {
        var ch = lineObj.chars[i];
        var p = E.clamp((shown - idx) / 2.5, 0, 1);
        if (p > 0.02) {
          ctx.globalAlpha = p * opts.alpha;
          ctx.fillStyle = marks[ch.src] ? opts.hi : opts.color;
          ctx.fillText(ch.ch, cx, y);
        }
        cx += ch.w;
        idx += 1;
      }
      if (opts.underline && shown > idx) {
        runs.forEach(function (r) {
          var bx = (opts.align === 'center' ? x - lineObj.width / 2 : x) + r.x1;
          var by = y + opts.lineH * 0.86;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          for (var k = 0; k <= 8; k += 1) {
            ctx.lineTo(bx + (r.x2 - r.x1) * k / 8,
              by + Math.sin(k * 1.9 + li) * 3);
          }
          ctx.strokeStyle = opts.hi;
          ctx.lineWidth = 3.2;
          ctx.stroke();
        });
      }
    });
    ctx.restore();
  }

  /* ================= 动态文字 ================= */
  function kineticBackground(ctx, W, H, t, seed) {
    var g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#0a0f24');
    g.addColorStop(0.55, '#151238');
    g.addColorStop(1, '#1f1236');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    var u = unit(W, H);
    var blobs = [
      { x: 0.2, y: 0.28, r: 0.55, c: 'rgba(91,91,214,', s: 1.0 },
      { x: 0.82, y: 0.2, r: 0.42, c: 'rgba(14,165,233,', s: 1.3 },
      { x: 0.7, y: 0.84, r: 0.5, c: 'rgba(236,72,153,', s: 0.8 }
    ];
    blobs.forEach(function (b, i) {
      var x = W * b.x + Math.sin(t * 0.22 * b.s + i * 2.1) * u * 0.05;
      var y = H * b.y + Math.cos(t * 0.18 * b.s + i * 1.3) * u * 0.04;
      var rg = ctx.createRadialGradient(x, y, 0, x, y, u * b.r);
      rg.addColorStop(0, b.c + '0.32)');
      rg.addColorStop(1, b.c + '0)');
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, H);
    });

    var rnd = E.rng(seed);
    for (var i = 0; i < 30; i += 1) {
      var px = rnd() * W;
      var py = rnd() * H;
      var rr = 1.5 + rnd() * 3.5;
      var drift = Math.sin(t * (0.25 + rnd() * 0.3) + i) * u * 0.018;
      ctx.beginPath();
      ctx.arc(px, py + drift, rr, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(180,200,255,' + (0.08 + rnd() * 0.2) + ')';
      ctx.fill();
    }

    var vg = ctx.createRadialGradient(W / 2, H / 2, u * 0.2, W / 2, H / 2, u * 0.85);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,.42)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  }

  S.kinetic = {
    draw: function (ctx, info) {
      var W = info.W, H = info.H, sc = info.scene, v = sc.visual || {};
      var u = unit(W, H);
      var t = info.t;
      kineticBackground(ctx, W, H, t, info.seed || 1);

      var m = margin(W, H);
      var isCount = v.kind === 'count' && v.big;
      var display = (v.big || sc.caption || sc.narration || '').trim();
      if (isCount) display = (sc.caption || sc.narration || '').trim();

      var chars = display.length;
      var size;
      if (chars <= 8) size = u * 0.17;
      else if (chars <= 16) size = u * 0.135;
      else if (chars <= 28) size = u * 0.105;
      else if (chars <= 46) size = u * 0.083;
      else size = u * 0.068;
      var maxW = W * (info.portrait ? 0.84 : 0.78);
      var font = E.font(size, 800);
      var layout = charLayout(ctx, display, font, maxW, 4);
      var lineH = size * 1.26;
      var blockH = layout.lines.length * lineH;
      var baseY = H * 0.5 - blockH * 0.5 - u * 0.01;
      var marks = markChars(display, sc.emphasis);

      /* 顶部小标题 */
      ctx.save();
      ctx.globalAlpha = 0.75 * info.alpha;
      ctx.font = E.font(u * 0.028, 600);
      ctx.fillStyle = 'rgba(190,200,240,.8)';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      var topText = info.title ? String(info.title).slice(0, 25) : '';
      if (topText) ctx.fillText(topText, m, m);
      ctx.fillStyle = info.accent;
      ctx.fillRect(m, m + u * 0.052, u * 0.032, u * 0.0045);
      ctx.restore();

      if (v.kind === 'quote') {
        ctx.save();
        ctx.globalAlpha = 0.16 * info.alpha;
        ctx.font = E.font(u * 0.46, 900);
        ctx.fillStyle = '#9fb2ff';
        ctx.textAlign = 'left';
        ctx.fillText('“', m, baseY - u * 0.1);
        ctx.textAlign = 'right';
        ctx.fillText('”', W - m, baseY + blockH - u * 0.05);
        ctx.restore();
      }

      if (isCount) {
        var numSize = Math.min(u * (info.portrait ? 0.32 : 0.36), W * 0.3);
        var numFont = E.font(numSize, 900);
        var cy = H * (info.portrait ? 0.31 : 0.34);
        ctx.save();
        ctx.globalAlpha = info.alpha;
        ctx.textBaseline = 'middle';
        ctx.font = numFont;
        var numW = ctx.measureText(v.big).width;
        var smallFont = E.font(u * 0.068, 700);
        var smallW = v.small ? ctx.measureText(v.small).width : 0;
        var gap = v.small ? u * 0.022 : 0;
        var startX = W / 2 - (numW + gap + smallW) / 2;
        var ng = ctx.createLinearGradient(startX, 0, startX + numW, 0);
        ng.addColorStop(0, '#8b8bff');
        ng.addColorStop(1, '#38bdf8');
        ctx.fillStyle = ng;
        ctx.textAlign = 'left';
        ctx.shadowColor = 'rgba(99,102,241,.5)';
        ctx.shadowBlur = 40;
        ctx.fillText(v.big, startX, cy);
        if (v.small) {
          ctx.shadowColor = 'transparent';
          ctx.font = smallFont;
          ctx.fillStyle = 'rgba(235,240,255,.88)';
          ctx.fillText(v.small, startX + numW + gap, cy + numSize * 0.22);
        }
        ctx.restore();
        var captionSize = size * 0.6;
        font = E.font(captionSize, 700);
        layout = charLayout(ctx, display, font, maxW, 3);
        lineH = captionSize * 1.32;
        baseY = H * (info.portrait ? 0.55 : 0.58);
        marks = markChars(display, sc.emphasis);
      }

      drawStaggerChars(ctx, layout, W / 2, baseY, {
        time: info.local, stagger: 0.026, lineH: lineH, font: font,
        alpha: info.alpha, color: '#ffffff', hi: info.accentHi || '#ffd166',
        marks: marks, underline: true, glow: true
      });

      /* 列表 / 对比的辅助条目 */
      var bullets = v.bullets && v.bullets.length ? v.bullets.slice(0, 3) : [];
      if (!bullets.length && v.steps && v.steps.length) bullets = v.steps.slice(0, 3);
      if (bullets.length && (v.kind === 'list' || v.kind === 'contrast' || v.kind === 'point')) {
        ctx.save();
        ctx.globalAlpha = info.alpha;
        ctx.font = E.font(u * 0.036, 600);
        ctx.textBaseline = 'middle';
        var by = H * 0.79;
        var totalW = 0;
        var widths = bullets.map(function (b) {
          var w = ctx.measureText(b).width + u * 0.07;
          totalW += w + u * 0.025;
          return w;
        });
        var bx = W / 2 - totalW / 2;
        bullets.forEach(function (b, i) {
          var p = E.progress(info.local, 0.6 + i * 0.18, 0.4);
          if (p <= 0) return;
          ctx.globalAlpha = info.alpha * p;
          E.fillRoundRect(ctx, bx, by - u * 0.035, widths[i], u * 0.07,
            u * 0.035, 'rgba(255,255,255,.12)');
          ctx.fillStyle = 'rgba(235,240,255,.94)';
          ctx.textAlign = 'center';
          ctx.fillText(b, bx + widths[i] / 2, by + 1);
          bx += widths[i] + u * 0.025;
        });
        ctx.restore();
      }

      /* 横向时间轴 */
      if (v.kind === 'timeline') {
        var steps = (v.steps && v.steps.length ? v.steps : v.bullets) || [];
        steps = steps.slice(0, 4);
        if (steps.length) {
          var lineY = H * (info.portrait ? 0.8 : 0.78);
          var leftX = W * 0.16;
          var rightX = W * 0.84;
          var lineP = E.progress(info.local, 0.35, 0.55);
          ctx.save();
          ctx.globalAlpha = info.alpha * lineP;
          ctx.strokeStyle = 'rgba(200,215,255,.45)';
          ctx.lineWidth = Math.max(2, u * 0.006);
          ctx.beginPath();
          ctx.moveTo(leftX, lineY);
          ctx.lineTo(leftX + (rightX - leftX) * lineP, lineY);
          ctx.stroke();
          ctx.restore();
          ctx.save();
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          var stepGap = steps.length > 1
            ? (rightX - leftX) / (steps.length - 1) : 0;
          steps.forEach(function (step, si) {
            var p = E.progress(info.local, 0.55 + si * 0.2, 0.4);
            if (p <= 0) return;
            var sx = steps.length > 1 ? leftX + stepGap * si : W / 2;
            ctx.globalAlpha = info.alpha * p;
            ctx.beginPath();
            ctx.arc(sx, lineY, u * 0.014, 0, Math.PI * 2);
            ctx.fillStyle = si % 2 ? (info.accentHi || '#ffd166') : '#ffffff';
            ctx.fill();
            ctx.font = E.font(u * 0.034, 700);
            ctx.fillStyle = 'rgba(238,242,255,.95)';
            var lines = E.wrapText(ctx, String(step), W * 0.18, 2);
            lines.forEach(function (line, li) {
              ctx.fillText(line, sx, lineY + u * 0.035 + li * u * 0.048);
            });
            ctx.font = E.font(u * 0.024, 600);
            ctx.fillStyle = 'rgba(180,195,235,.8)';
            ctx.fillText(String(si + 1).padStart(2, '0'), sx,
              lineY - u * 0.07);
          });
          ctx.restore();
        }
      }
    }
  };

  /* ================= 白板讲解 ================= */
  function paperBackground(ctx, W, H, t, seed) {
    ctx.fillStyle = '#f8f2e4';
    ctx.fillRect(0, 0, W, H);
    var u = unit(W, H);
    ctx.save();
    ctx.fillStyle = 'rgba(80,75,65,.085)';
    var gap = u * 0.038;
    for (var x = gap; x < W; x += gap) {
      for (var y = gap; y < H; y += gap) {
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.8, u * 0.0017), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    var vg = ctx.createRadialGradient(W / 2, H / 2, u * 0.25, W / 2, H / 2, u * 0.85);
    vg.addColorStop(0, 'rgba(255,255,255,0)');
    vg.addColorStop(1, 'rgba(120,105,80,.12)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
    /* 胶带 */
    ctx.save();
    ctx.translate(W / 2, u * 0.035);
    ctx.rotate(-0.02);
    ctx.fillStyle = 'rgba(255,255,255,.5)';
    ctx.fillRect(-u * 0.1, 0, u * 0.2, u * 0.045);
    ctx.restore();
  }

  function sketchFrame(ctx, W, H, seed) {
    var m = margin(W, H);
    var u = unit(W, H);
    var rnd = E.rng(seed);
    for (var pass = 0; pass < 2; pass += 1) {
      ctx.beginPath();
      var x = m + (rnd() - 0.5) * 6;
      var y = m + (rnd() - 0.5) * 6;
      var w = W - m * 2 + (rnd() - 0.5) * 8;
      var h = H - m * 2 + (rnd() - 0.5) * 8;
      E.roundRect(ctx, x, y, w, h, u * 0.02);
      ctx.strokeStyle = pass === 0 ? 'rgba(58,56,52,.55)' : 'rgba(58,56,52,.25)';
      ctx.lineWidth = pass === 0 ? 3.4 : 1.6;
      ctx.stroke();
    }
  }

  function checkMark(ctx, x, y, s, color, p) {
    if (p <= 0) return;
    ctx.save();
    ctx.globalAlpha *= p;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + s * 0.32 * p, y + s * 0.34 * p);
    if (p > 0.7) {
      ctx.lineTo(x + s * 0.9, y - s * 0.26);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.5, s * 0.13);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  S.whiteboard = {
    draw: function (ctx, info) {
      var W = info.W, H = info.H, sc = info.scene, v = sc.visual || {};
      var u = unit(W, H);
      var m = margin(W, H);
      paperBackground(ctx, W, H, info.t, info.seed || 1);
      sketchFrame(ctx, W, H, info.seed || 1);

      var ink = '#2c2a33';
      var accent = '#b93b32';
      var heading = (v.big || v.small || sc.caption || sc.narration || '').trim();
      var portrait = info.portrait;
      var textW = portrait ? W - m * 2 : W * 0.54;
      var size = portrait ? u * 0.075 : u * 0.078;
      var font = handFont(size, 700);
      var layout = charLayout(ctx, heading, font, textW, 4);
      var lineH = size * 1.52;
      var topY = portrait ? m * 2.0 : H * 0.22;
      var marks = markChars(heading, sc.emphasis);

      var iconX = portrait ? W * 0.5 : W * 0.79;
      var iconY = portrait ? H * 0.48 : H * 0.44;
      var iconSize = u * (portrait ? 0.2 : 0.17);

      /* 图标（先画，文字盖在上面也无妨） */
      var iconP = E.progress(info.local, 0.12, 0.65);
      if (v.icon) {
        ctx.save();
        ctx.globalAlpha = info.alpha * (portrait ? 0.9 : 1);
        /* 手绘圈 */
        if (iconP > 0.2) {
          ctx.beginPath();
          var rnd = E.rng(info.seed + 7);
          var rad = iconSize * (0.82 + rnd() * 0.08);
          var start = -Math.PI * 0.62;
          var sweep = Math.PI * 1.9 * E.easeOutCubic((iconP - 0.2) / 0.8);
          ctx.arc(iconX, iconY, rad, start, start + sweep);
          ctx.strokeStyle = 'rgba(185,59,50,.72)';
          ctx.lineWidth = 4;
          ctx.stroke();
        }
        E.drawIcon(ctx, v.icon, iconX, iconY, iconSize, ink, iconP);
        ctx.restore();
      }

      drawRevealChars(ctx, layout, portrait ? W / 2 : m * 1.15, topY, {
        reveal: E.progress(info.local, 0.05, Math.max(1.4, info.duration * 0.4)),
        lineH: lineH, font: font, alpha: info.alpha, color: ink, hi: accent,
        marks: marks, underline: true, align: portrait ? 'center' : 'left'
      });

      /* 辅助条目 */
      var items = (v.bullets && v.bullets.length) ? v.bullets.slice(0, 4)
        : (v.steps && v.steps.length) ? v.steps.slice(0, 4) : [];
      if (v.kind === 'compare' && v.compare && v.compare.length) {
        var half = Math.ceil(v.compare.length / 2);
        var cols = [v.compare.slice(0, half), v.compare.slice(half)];
        var colW = portrait ? W * 0.38 : W * 0.24;
        var colY = portrait ? H * 0.7 : H * 0.66;
        cols.forEach(function (col, ci) {
          if (!col.length) return;
          var cp = E.progress(info.local, 0.55 + ci * 0.22, 0.4);
          if (cp <= 0) return;
          var cx = portrait ? (ci === 0 ? W * 0.27 : W * 0.73)
            : W * (0.3 + ci * 0.4);
          ctx.save();
          ctx.globalAlpha = info.alpha * cp;
          ctx.strokeStyle = ci === 0 ? '#2f7d5b' : '#b93b32';
          ctx.lineWidth = 3;
          E.roundRect(ctx, cx - colW / 2, colY - u * 0.13,
            colW, u * 0.3, u * 0.02);
          ctx.stroke();
          ctx.font = handFont(u * 0.034, 600);
          ctx.fillStyle = ink;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(ci === 0 ? 'A' : 'B', cx, colY - u * 0.085);
          col.slice(0, 3).forEach(function (item, ii) {
            ctx.fillText(String(item).slice(0, 12), cx,
              colY - u * 0.03 + ii * u * 0.062);
          });
          ctx.restore();
        });
      } else if (items.length) {
        var itemFont = handFont(u * 0.042, 600);
        ctx.save();
        ctx.font = itemFont;
        ctx.textBaseline = 'middle';
        var startY = portrait ? H * 0.68 : H * 0.67;
        var gapY = u * 0.085;
        var left = m * 1.25;
        items.forEach(function (item, i) {
          var p = E.progress(info.local, 0.9 + i * 0.28, 0.45);
          if (p <= 0) return;
          ctx.globalAlpha = info.alpha * Math.min(1, p * 1.4);
          checkMark(ctx, left, startY + i * gapY - u * 0.012, u * 0.045,
            '#2f7d5b', p);
          ctx.fillStyle = ink;
          var text = String(item).slice(0, 26);
          ctx.fillText(text, left + u * 0.068, startY + i * gapY);
        });
        ctx.restore();
      }
    }
  };

  /* ================= 图标解说 ================= */
  function iconBackground(ctx, W, H, t, seed) {
    var g = ctx.createLinearGradient(0, 0, W * 0.3, H);
    g.addColorStop(0, '#0a101f');
    g.addColorStop(0.6, '#0d1729');
    g.addColorStop(1, '#0b1220');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    var u = unit(W, H);
    ctx.save();
    ctx.strokeStyle = 'rgba(120,160,255,.07)';
    ctx.lineWidth = 1;
    var gap = u * 0.075;
    for (var x = 0; x < W; x += gap) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (var y = 0; y < H; y += gap) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    ctx.restore();
    var rg = ctx.createRadialGradient(W * 0.22, H * 0.3, 0, W * 0.22, H * 0.3, u * 0.7);
    rg.addColorStop(0, 'rgba(34,211,238,.16)');
    rg.addColorStop(1, 'rgba(34,211,238,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, W, H);
    var rg2 = ctx.createRadialGradient(W * 0.85, H * 0.8, 0, W * 0.85, H * 0.8, u * 0.6);
    rg2.addColorStop(0, 'rgba(139,92,246,.18)');
    rg2.addColorStop(1, 'rgba(139,92,246,0)');
    ctx.fillStyle = rg2;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.font = E.font(u * 0.024, 500);
    ctx.fillStyle = 'rgba(150,180,230,.6)';
    ctx.textAlign = 'right';
    ctx.fillText('ICON EXPLAINER', W - margin(W, H), margin(W, H) * 0.9);
    ctx.restore();
  }

  function iconCard(ctx, cx, cy, size, accent, accent2, p, icon, alpha) {
    var half = size / 2;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowColor = E.rgba(accent, 0.32);
    ctx.shadowBlur = size * 0.22;
    ctx.beginPath();
    E.roundRect(ctx, cx - half, cy - half, size, size, size * 0.18);
    var g = ctx.createLinearGradient(cx - half, cy - half, cx + half, cy + half);
    g.addColorStop(0, 'rgba(255,255,255,.075)');
    g.addColorStop(1, 'rgba(255,255,255,.02)');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = E.rgba(accent, 0.5);
    ctx.lineWidth = Math.max(3, size * 0.012);
    ctx.stroke();
    /* 进度弧 */
    if (p > 0.001) {
      ctx.beginPath();
      ctx.arc(cx, cy, half * 1.18, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, p));
      var ag = ctx.createLinearGradient(cx - half, cy, cx + half, cy);
      ag.addColorStop(0, accent);
      ag.addColorStop(1, accent2);
      ctx.strokeStyle = ag;
      ctx.lineWidth = Math.max(4, size * 0.016);
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    E.drawIcon(ctx, icon, cx, cy, size * 0.56, accent2, E.clamp(p * 3, 0, 1));
    ctx.restore();
  }

  S.icon = {
    draw: function (ctx, info) {
      var W = info.W, H = info.H, sc = info.scene, v = sc.visual || {};
      var u = unit(W, H);
      var m = margin(W, H);
      var portrait = info.portrait;
      iconBackground(ctx, W, H, info.t, info.seed || 1);
      var accent = '#22d3ee';
      var accent2 = '#a78bfa';
      var titleFont = E.font(portrait ? u * 0.078 : u * 0.07, 800);
      var title = (sc.caption || sc.narration || '').trim();
      var textW = portrait ? W - m * 2 : W * 0.48;
      var layout = charLayout(ctx, title, titleFont, textW, 4);
      var lineH = (portrait ? u * 0.078 : u * 0.07) * 1.36;
      var marks = markChars(title, sc.emphasis);

      var cardSize = u * (portrait ? 0.34 : 0.3);
      var cardX = portrait ? W / 2 : W * 0.72;
      var cardY = portrait ? H * 0.31 : H * 0.42;
      var p = E.progress(info.local, 0.08, Math.max(1.2, info.duration * 0.42));

      /* 标题 */
      var textX = portrait ? W / 2 : m * 1.2;
      var textY = portrait ? H * 0.52 : H * 0.3;
      var shown = E.progress(info.local, 0.1, Math.max(1.1, info.duration * 0.35));
      ctx.save();
      ctx.globalAlpha = info.alpha;
      ctx.font = titleFont;
      ctx.textBaseline = 'top';
      layout.lines.forEach(function (lineObj, li) {
        var chars = Math.floor(shown * lineObj.chars.length);
        var x = portrait ? W / 2 - lineObj.width / 2 : textX;
        for (var i = 0; i < lineObj.chars.length; i += 1) {
          var ch = lineObj.chars[i];
          ctx.globalAlpha = info.alpha * (i < chars ? 1 : 0.18);
          ctx.fillStyle = marks[ch.src] ? accent2 : '#f2f5ff';
          ctx.fillText(ch.ch, x, textY + li * lineH);
          x += ch.w;
        }
      });
      ctx.restore();

      var listY = textY + layout.lines.length * lineH + u * 0.05;
      var items = (v.bullets && v.bullets.length) ? v.bullets.slice(0, 4)
        : (v.steps && v.steps.length) ? v.steps.slice(0, 4) : [];

      if (v.kind === 'compare' && v.compare && v.compare.length) {
        var half = Math.ceil(v.compare.length / 2);
        var cols = [v.compare.slice(0, half), v.compare.slice(half)];
        var colW = portrait ? W * 0.4 : W * 0.2;
        cols.forEach(function (col, ci) {
          if (!col.length) return;
          var cx = portrait ? (ci === 0 ? W * 0.28 : W * 0.72) : W * 0.3 + ci * W * 0.36;
          var cy = portrait ? H * 0.78 : H * 0.72;
          var cp = E.progress(info.local, 0.5 + ci * 0.2, 0.4);
          if (cp <= 0) return;
          ctx.save();
          ctx.globalAlpha = info.alpha * cp;
          E.fillRoundRect(ctx, cx - colW / 2, cy - u * 0.19, colW, u * 0.38,
            u * 0.03, ci === 0 ? 'rgba(34,211,238,.1)' : 'rgba(167,139,250,.1)');
          ctx.strokeStyle = ci === 0 ? 'rgba(34,211,238,.45)' : 'rgba(167,139,250,.45)';
          ctx.lineWidth = 2;
          E.roundRect(ctx, cx - colW / 2, cy - u * 0.19, colW, u * 0.38, u * 0.03);
          ctx.stroke();
          ctx.font = E.font(u * 0.032, 600);
          ctx.fillStyle = '#eaf0ff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          col.slice(0, 3).forEach(function (item, i) {
            ctx.fillText(String(item).slice(0, 14), cx,
              cy - u * 0.1 + i * u * 0.095);
          });
          ctx.restore();
        });
      } else if (v.kind === 'process' && items.length) {
        var n = Math.min(3, items.length);
        var chipW = Math.min(W * 0.24, u * 0.36);
        var startX = portrait ? W / 2 - chipW / 2 : textX + chipW / 2;
        var baseY = portrait ? H * 0.6 : listY + u * 0.04;
        for (var i = 0; i < n; i += 1) {
          var sp = E.progress(info.local, 0.55 + i * 0.24, 0.4);
          if (sp <= 0) continue;
          var cy2 = portrait ? baseY + i * u * 0.15 : baseY + i * u * 0.13;
          ctx.save();
          ctx.globalAlpha = info.alpha * sp;
          E.fillRoundRect(ctx, startX - chipW / 2, cy2 - u * 0.045,
            chipW, u * 0.09, u * 0.045, 'rgba(255,255,255,.06)');
          ctx.strokeStyle = 'rgba(34,211,238,.35)';
          ctx.lineWidth = 1.6;
          E.roundRect(ctx, startX - chipW / 2, cy2 - u * 0.045,
            chipW, u * 0.09, u * 0.045);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(startX - chipW / 2 + u * 0.055, cy2, u * 0.026, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(34,211,238,.2)';
          ctx.fill();
          ctx.font = E.font(u * 0.026, 700);
          ctx.fillStyle = accent;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(i + 1), startX - chipW / 2 + u * 0.055, cy2 + 1);
          ctx.font = E.font(u * 0.03, 600);
          ctx.fillStyle = '#eaf0ff';
          ctx.textAlign = 'left';
          ctx.fillText(String(items[i]).slice(0, 16), startX - chipW / 2 + u * 0.095, cy2 + 1);
          ctx.restore();
          if (i < n - 1 && !portrait) {
            ctx.save();
            ctx.globalAlpha = info.alpha * sp * 0.6;
            E.drawIcon(ctx, 'arrow', startX, cy2 + u * 0.115, u * 0.035, '#4b6a92', 1);
            ctx.restore();
          }
        }
      } else if (v.kind === 'stats') {
        var big = v.big || (v.small || '').slice(0, 8) || '';
        if (big) {
          ctx.save();
          ctx.globalAlpha = info.alpha * E.progress(info.local, 0.35, 0.5);
          var bigFont = E.font(portrait ? u * 0.16 : u * 0.14, 900);
          ctx.font = bigFont;
          var bg = ctx.createLinearGradient(textX, 0, textX + u * 0.4, 0);
          bg.addColorStop(0, accent);
          bg.addColorStop(1, accent2);
          ctx.fillStyle = bg;
          ctx.textAlign = portrait ? 'center' : 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(big, portrait ? W / 2 : textX, listY);
          ctx.restore();
        }
      } else if (items.length) {
        ctx.save();
        ctx.font = E.font(portrait ? u * 0.038 : u * 0.034, 500);
        ctx.textBaseline = 'middle';
        var ly = listY;
        for (var j = 0; j < items.length; j += 1) {
          var ip = E.progress(info.local, 0.55 + j * 0.2, 0.4);
          if (ip <= 0) continue;
          ctx.globalAlpha = info.alpha * ip;
          var iy = ly + j * u * 0.085;
          ctx.beginPath();
          ctx.arc(portrait ? m * 1.3 : textX + u * 0.014, iy, u * 0.009, 0, Math.PI * 2);
          ctx.fillStyle = accent;
          ctx.fill();
          ctx.fillStyle = 'rgba(226,235,255,.9)';
          ctx.textAlign = 'left';
          ctx.fillText(String(items[j]).slice(0, 22),
            (portrait ? m * 1.3 : textX + u * 0.014) + u * 0.032, iy);
        }
        ctx.restore();
      }

      iconCard(ctx, cardX, cardY, cardSize, accent, accent2, p,
        v.icon || 'bulb', info.alpha);
    }
  };

  /* ================= 场景故事 ================= */
  function sky(ctx, W, H, top, bottom) {
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, top);
    g.addColorStop(1, bottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  function cloud(ctx, x, y, s, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y, s * 0.6, 0, Math.PI * 2);
    ctx.arc(x + s * 0.6, y - s * 0.18, s * 0.45, 0, Math.PI * 2);
    ctx.arc(x + s * 1.1, y, s * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function tree(ctx, x, groundY, s, t) {
    var sway = Math.sin(t * 0.7 + x * 0.01) * s * 0.02;
    ctx.save();
    ctx.translate(x, groundY);
    ctx.fillStyle = '#8d6e52';
    E.fillRoundRect(ctx, -s * 0.045, -s * 0.55, s * 0.09, s * 0.55, s * 0.02, '#8d6e52');
    ctx.fillStyle = '#4e9a6a';
    ctx.beginPath();
    ctx.arc(sway, -s * 0.68, s * 0.26, 0, Math.PI * 2);
    ctx.arc(-s * 0.18 + sway, -s * 0.55, s * 0.2, 0, Math.PI * 2);
    ctx.arc(s * 0.2 + sway, -s * 0.56, s * 0.21, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#3f8257';
    ctx.beginPath();
    ctx.arc(-s * 0.04 + sway, -s * 0.78, s * 0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawKitchen(ctx, W, H, groundY, u) {
    ctx.fillStyle = '#f6ecdc';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#d8b98f';
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = 'rgba(120,80,40,.08)';
    ctx.fillRect(0, groundY, W, u * 0.018);
    /* 窗户 */
    var wx = W * 0.08, wy = H * 0.15, ww = u * 0.24, wh = u * 0.21;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(wx - 7, wy - 7, ww + 14, wh + 14);
    var wg = ctx.createLinearGradient(wx, wy, wx, wy + wh);
    wg.addColorStop(0, '#c8e9ff');
    wg.addColorStop(1, '#eefaff');
    ctx.fillStyle = wg;
    ctx.fillRect(wx, wy, ww, wh);
    ctx.fillStyle = 'rgba(255,255,255,.9)';
    ctx.fillRect(wx + ww / 2 - 3, wy, 6, wh);
    ctx.fillRect(wx, wy + wh / 2 - 3, ww, 6);
    cloud(ctx, wx + ww * 0.2, wy + wh * 0.28, u * 0.03, 0.8);
    /* 吊柜 */
    for (var ci = 0; ci < 3; ci += 1) {
      var cx = W * (0.42 + ci * 0.17);
      E.fillRoundRect(ctx, cx, H * 0.12, u * 0.15, u * 0.15,
        u * 0.012, ci % 2 ? '#e9d4b7' : '#efdcc2');
      ctx.strokeStyle = 'rgba(150,112,74,.4)';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx + u * 0.006, H * 0.126, u * 0.138, u * 0.138);
      ctx.fillStyle = 'rgba(150,112,74,.5)';
      ctx.fillRect(cx + u * 0.02, H * 0.12 + u * 0.075, u * 0.11, 2);
      ctx.fillStyle = 'rgba(120,90,60,.55)';
      ctx.fillRect(cx + u * 0.07, H * 0.175, u * 0.012, u * 0.026);
    }
    /* 台面与灶台 */
    var dx = W * 0.38, dy = groundY - u * 0.15;
    E.fillRoundRect(ctx, dx, dy, u * 0.42, u * 0.028, 6, '#c9a071');
    ctx.fillStyle = '#a98561';
    ctx.fillRect(dx + u * 0.01, dy + u * 0.028, u * 0.4, u * 0.122);
    ctx.fillStyle = 'rgba(255,255,255,.18)';
    ctx.fillRect(dx + u * 0.02, dy + u * 0.04, u * 0.38, u * 0.008);
    ctx.beginPath();
    ctx.arc(dx + u * 0.13, dy + u * 0.002, u * 0.055, 0, Math.PI * 2);
    ctx.fillStyle = '#4a4a52';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(dx + u * 0.13, dy - u * 0.015, u * 0.042, 0, Math.PI * 2);
    ctx.fillStyle = '#6c6c76';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(dx + u * 0.13, dy - u * 0.035, u * 0.032, 0, Math.PI);
    ctx.fillStyle = 'rgba(255,255,255,.5)';
    ctx.fill();
    /* 水槽 */
    E.fillRoundRect(ctx, dx + u * 0.29, dy - u * 0.012, u * 0.1,
      u * 0.02, 4, '#9aa3ad');
    ctx.fillStyle = '#7b858f';
    ctx.fillRect(dx + u * 0.332, dy - u * 0.055, u * 0.008, u * 0.045);
    /* 餐桌 */
    E.fillRoundRect(ctx, W * 0.08, groundY - u * 0.12, u * 0.18,
      u * 0.02, 4, '#b9895c');
    ctx.fillStyle = '#8f6742';
    ctx.fillRect(W * 0.095, groundY - u * 0.1, u * 0.012, u * 0.1);
    ctx.fillRect(W * 0.225, groundY - u * 0.1, u * 0.012, u * 0.1);
    E.drawIcon(ctx, 'coffee', W * 0.17, groundY - u * 0.15, u * 0.045,
      '#5a3a28', 1);
  }

  function drawLibrary(ctx, W, H, groundY, u, t) {
    ctx.fillStyle = '#eadfca';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#b58a5e';
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = 'rgba(90,60,35,.08)';
    ctx.fillRect(0, groundY, W, u * 0.02);
    var rnd = E.rng(19);
    for (var side = 0; side < 2; side += 1) {
      var sx = side ? W * 0.8 : W * 0.03;
      ctx.fillStyle = '#9a724c';
      ctx.fillRect(sx, H * 0.1, u * 0.17, groundY - H * 0.1);
      for (var row = 0; row < 4; row += 1) {
        var ry = H * 0.14 + row * u * 0.14;
        ctx.fillStyle = '#7d5a3b';
        ctx.fillRect(sx + u * 0.008, ry + u * 0.105, u * 0.154, u * 0.012);
        var bx = sx + u * 0.014;
        var colors = ['#c96b5a', '#5b8fb9', '#d3a44e', '#6a9a72', '#9a7cc0'];
        for (var bi = 0; bi < 5; bi += 1) {
          var bw = u * (0.018 + rnd() * 0.012);
          var bh = u * (0.065 + rnd() * 0.03);
          ctx.fillStyle = colors[(row + bi) % colors.length];
          ctx.fillRect(bx, ry + u * 0.105 - bh, bw, bh);
          bx += bw + u * 0.004;
        }
      }
    }
    /* 阅读桌 */
    var dx = W * 0.6, dy = groundY - u * 0.13;
    E.fillRoundRect(ctx, dx, dy, u * 0.28, u * 0.024, 5, '#a97a4f');
    ctx.fillStyle = '#855d39';
    ctx.fillRect(dx + u * 0.012, dy + u * 0.024, u * 0.014, u * 0.11);
    ctx.fillRect(dx + u * 0.254, dy + u * 0.024, u * 0.014, u * 0.11);
    E.drawIcon(ctx, 'book', dx + u * 0.08, dy - u * 0.045, u * 0.07,
      '#41506b', 1);
    /* 台灯 */
    ctx.fillStyle = '#3f4a5a';
    ctx.fillRect(dx + u * 0.2, dy - u * 0.1, u * 0.008, u * 0.1);
    ctx.beginPath();
    ctx.moveTo(dx + u * 0.175, dy - u * 0.1);
    ctx.lineTo(dx + u * 0.225, dy - u * 0.1);
    ctx.lineTo(dx + u * 0.212, dy - u * 0.14);
    ctx.lineTo(dx + u * 0.188, dy - u * 0.14);
    ctx.closePath();
    ctx.fillStyle = '#e3b45f';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(dx + u * 0.2, dy - u * 0.09, u * 0.035 * (1 + Math.sin(t) * 0.03),
      0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,215,120,.16)';
    ctx.fill();
    /* 吊灯 */
    ctx.strokeStyle = '#8a6a4a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(W * 0.5, 0);
    ctx.lineTo(W * 0.5, H * 0.13);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.13, u * 0.055, 0, Math.PI);
    ctx.fillStyle = '#e8b04d';
    ctx.fill();
  }

  function drawRestaurant(ctx, W, H, groundY, u) {
    ctx.fillStyle = '#f3ddc0';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#c09168';
    ctx.fillRect(0, groundY, W, H - groundY);
    /* 吊灯 */
    for (var li = 0; li < 3; li += 1) {
      var lx = W * (0.22 + li * 0.28);
      ctx.strokeStyle = '#7f5a3d';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(lx, 0);
      ctx.lineTo(lx, H * 0.11);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(lx - u * 0.035, H * 0.11);
      ctx.lineTo(lx + u * 0.035, H * 0.11);
      ctx.lineTo(lx + u * 0.022, H * 0.155);
      ctx.lineTo(lx - u * 0.022, H * 0.155);
      ctx.closePath();
      ctx.fillStyle = '#e8b04d';
      ctx.fill();
    }
    /* 窗户 */
    var wx = W * 0.05, wy = H * 0.16, ww = u * 0.26, wh = u * 0.22;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(wx - 7, wy - 7, ww + 14, wh + 14);
    var wg = ctx.createLinearGradient(wx, wy, wx, wy + wh);
    wg.addColorStop(0, '#cbdcf3');
    wg.addColorStop(1, '#eef4ff');
    ctx.fillStyle = wg;
    ctx.fillRect(wx, wy, ww, wh);
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(wx + ww / 2 - 3, wy, 6, wh);
    /* 桌子与椅子 */
    for (var ti = 0; ti < 2; ti += 1) {
      var tx = W * (0.61 + ti * 0.19);
      var ty = groundY - u * 0.11;
      E.fillRoundRect(ctx, tx, ty, u * 0.15, u * 0.02, 5, '#a97a4f');
      ctx.fillStyle = '#7f5a3d';
      ctx.fillRect(tx + u * 0.012, ty + u * 0.02, u * 0.012, u * 0.095);
      ctx.fillRect(tx + u * 0.125, ty + u * 0.02, u * 0.012, u * 0.095);
      E.fillRoundRect(ctx, tx - u * 0.035, ty - u * 0.075, u * 0.03,
        u * 0.1, 4, '#8a5f3d');
      E.fillRoundRect(ctx, tx + u * 0.155, ty - u * 0.075, u * 0.03,
        u * 0.1, 4, '#8a5f3d');
      E.drawIcon(ctx, 'coffee', tx + u * 0.075, ty - u * 0.032,
        u * 0.035, '#5a3a28', 1);
    }
    /* 菜单板 */
    E.fillRoundRect(ctx, W * 0.4, H * 0.18, u * 0.15, u * 0.19,
      u * 0.012, '#4a3b2d');
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.lineWidth = 2;
    for (var mi = 0; mi < 3; mi += 1) {
      ctx.beginPath();
      ctx.moveTo(W * 0.42, H * 0.23 + mi * u * 0.045);
      ctx.lineTo(W * 0.53, H * 0.23 + mi * u * 0.045);
      ctx.stroke();
    }
  }

  function drawGym(ctx, W, H, groundY, u, t) {
    ctx.fillStyle = '#dfe7f0';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#8e9aab';
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = 'rgba(255,255,255,.07)';
    ctx.fillRect(0, groundY, W, u * 0.02);
    /* 镜子 */
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(W * 0.62 - 6, H * 0.12 - 6, u * 0.34 + 12, u * 0.42 + 12);
    var mg = ctx.createLinearGradient(W * 0.62, H * 0.12, W * 0.96, H * 0.54);
    mg.addColorStop(0, '#cfe3ee');
    mg.addColorStop(0.5, '#eef7fb');
    mg.addColorStop(1, '#c4d6e4');
    ctx.fillStyle = mg;
    ctx.fillRect(W * 0.62, H * 0.12, u * 0.34, u * 0.42);
    ctx.save();
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(W * 0.64, H * 0.15);
    ctx.lineTo(W * 0.75, H * 0.15);
    ctx.lineTo(W * 0.66, H * 0.5);
    ctx.lineTo(W * 0.64, H * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    /* 哑铃架 */
    var rx = W * 0.08, ry = groundY - u * 0.23;
    ctx.fillStyle = '#55606f';
    ctx.fillRect(rx, ry + u * 0.11, u * 0.19, u * 0.018);
    ctx.fillRect(rx + u * 0.012, ry + u * 0.02, u * 0.012, u * 0.2);
    ctx.fillRect(rx + u * 0.166, ry + u * 0.02, u * 0.012, u * 0.2);
    for (var di = 0; di < 3; di += 1) {
      var dx = rx + u * (0.02 + di * 0.055);
      ctx.strokeStyle = '#3d4652';
      ctx.lineWidth = u * 0.01;
      ctx.beginPath();
      ctx.moveTo(dx, ry + u * 0.09);
      ctx.lineTo(dx + u * 0.045, ry + u * 0.09);
      ctx.stroke();
      ctx.fillStyle = '#3d4652';
      ctx.beginPath();
      ctx.arc(dx, ry + u * 0.09, u * 0.017, 0, Math.PI * 2);
      ctx.arc(dx + u * 0.045, ry + u * 0.09, u * 0.017, 0, Math.PI * 2);
      ctx.fill();
    }
    /* 长凳 */
    E.fillRoundRect(ctx, W * 0.28, groundY - u * 0.1, u * 0.17,
      u * 0.022, 5, '#3f4a57');
    ctx.fillStyle = '#2f3842';
    ctx.fillRect(W * 0.3, groundY - u * 0.078, u * 0.012, u * 0.078);
    ctx.fillRect(W * 0.42, groundY - u * 0.078, u * 0.012, u * 0.078);
    /* 墙钟 */
    var ck = { x: W * 0.55, y: H * 0.17 };
    ctx.beginPath();
    ctx.arc(ck.x, ck.y, u * 0.04, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#55606f';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(ck.x, ck.y);
    ctx.lineTo(ck.x + u * 0.018 * Math.cos(t * 0.4), ck.y + u * 0.018 * Math.sin(t * 0.4));
    ctx.stroke();
  }

  function drawSubway(ctx, W, H, groundY, u, t) {
    ctx.fillStyle = '#c9d4df';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#6c7785';
    ctx.fillRect(0, groundY, W, H - groundY);
    /* 天花板 */
    ctx.fillStyle = '#aebac6';
    ctx.fillRect(0, 0, W, u * 0.07);
    /* 车窗 */
    var wy = H * 0.16, wh = u * 0.24;
    ctx.fillStyle = '#33445a';
    ctx.fillRect(0, wy, W, wh);
    var rnd = E.rng(23);
    for (var li = 0; li < 14; li += 1) {
      var lx = ((rnd() * W + t * u * 0.16) % (W + u * 0.2)) - u * 0.1;
      ctx.fillStyle = 'rgba(255,220,140,' + (0.2 + rnd() * 0.4) + ')';
      ctx.fillRect(lx, wy + u * (0.03 + rnd() * 0.15), u * 0.06, u * 0.008);
    }
    ctx.fillStyle = 'rgba(255,255,255,.12)';
    ctx.fillRect(0, wy + wh * 0.55, W, wh * 0.06);
    /* 窗框 */
    ctx.fillStyle = '#8d99a6';
    for (var wi = 1; wi < 4; wi += 1) {
      ctx.fillRect(W * wi / 4 - u * 0.006, wy, u * 0.012, wh);
    }
    /* 座椅 */
    for (var si = 0; si < 2; si += 1) {
      var sx = si ? W * 0.62 : W * 0.06;
      E.fillRoundRect(ctx, sx, groundY - u * 0.15, u * 0.3, u * 0.05,
        u * 0.02, '#3c6a8f');
      E.fillRoundRect(ctx, sx - u * 0.01, groundY - u * 0.13, u * 0.03,
        u * 0.13, u * 0.012, '#315a7a');
    }
    /* 扶手 */
    ctx.strokeStyle = '#d5dde5';
    ctx.lineWidth = u * 0.014;
    ctx.lineCap = 'round';
    [0.2, 0.5, 0.8].forEach(function (px) {
      ctx.beginPath();
      ctx.moveTo(W * px, u * 0.08);
      ctx.lineTo(W * px, groundY - u * 0.02);
      ctx.stroke();
    });
    ctx.beginPath();
    ctx.moveTo(W * 0.08, u * 0.11);
    ctx.lineTo(W * 0.92, u * 0.11);
    ctx.stroke();
    /* 地板线 */
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, groundY + u * 0.02);
    ctx.lineTo(W, groundY + u * 0.02);
    ctx.stroke();
  }

  function drawRooftop(ctx, W, H, groundY, u, t) {
    sky(ctx, W, H, '#7fb6e6', '#e7f2ff');
    var rnd = E.rng(31);
    for (var i = 0; i < 8; i += 1) {
      var bw = u * (0.09 + rnd() * 0.07);
      var bh = u * (0.16 + rnd() * 0.24);
      var bx = W * (0.02 + i * 0.125);
      var hz = groundY - u * 0.12;
      ctx.fillStyle = ['#8fa4bb', '#a1b5ca', '#7f95ad', '#b0c0d2'][i % 4];
      ctx.fillRect(bx, hz - bh, bw, bh);
      ctx.fillStyle = 'rgba(255,255,255,.35)';
      for (var wy = 0; wy < 3; wy += 1) {
        for (var wx = 0; wx < 2; wx += 1) {
          ctx.fillRect(bx + bw * 0.18 + wx * bw * 0.42,
            hz - bh + bh * 0.12 + wy * bh * 0.24, bw * 0.2, bh * 0.08);
        }
      }
    }
    /* 屋顶地面 */
    ctx.fillStyle = '#8c8b8f';
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = '#76757a';
    ctx.fillRect(0, groundY, W, u * 0.02);
    /* 围栏 */
    ctx.strokeStyle = '#5b5c63';
    ctx.lineWidth = u * 0.008;
    ctx.beginPath();
    ctx.moveTo(0, groundY - u * 0.1);
    ctx.lineTo(W, groundY - u * 0.1);
    ctx.moveTo(0, groundY - u * 0.055);
    ctx.lineTo(W, groundY - u * 0.055);
    ctx.stroke();
    for (var px = 0; px < 9; px += 1) {
      ctx.beginPath();
      ctx.moveTo(W * px / 8, groundY - u * 0.12);
      ctx.lineTo(W * px / 8, groundY);
      ctx.stroke();
    }
    /* 水塔 */
    var tx = W * 0.82;
    E.fillRoundRect(ctx, tx, groundY - u * 0.24, u * 0.12, u * 0.11,
      u * 0.02, '#9ba5ad');
    ctx.fillStyle = '#7b858d';
    ctx.fillRect(tx + u * 0.02, groundY - u * 0.13, u * 0.012, u * 0.13);
    ctx.fillRect(tx + u * 0.088, groundY - u * 0.13, u * 0.012, u * 0.13);
    /* 串灯 */
    ctx.strokeStyle = 'rgba(70,70,80,.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, H * 0.1);
    ctx.quadraticCurveTo(W * 0.5, H * 0.18, W, H * 0.08);
    ctx.stroke();
    for (var bi = 1; bi < 9; bi += 1) {
      var bx2 = W * bi / 9;
      var by2 = H * 0.1 + Math.sin(bi * 0.7) * u * 0.018 + Math.sin(t * 2 + bi) * 2;
      ctx.beginPath();
      ctx.arc(bx2, by2 + u * 0.02, u * 0.008, 0, Math.PI * 2);
      ctx.fillStyle = bi % 2 ? '#ffd166' : '#ff9f7a';
      ctx.fill();
    }
  }

  function drawBeach(ctx, W, H, groundY, u, t) {
    sky(ctx, W, H, '#a8dcff', '#f4fbff');
    ctx.beginPath();
    ctx.arc(W * 0.8, H * 0.16, u * 0.07, 0, Math.PI * 2);
    ctx.fillStyle = '#ffdf8a';
    ctx.fill();
    var seaY = groundY - u * 0.16;
    var sg = ctx.createLinearGradient(0, seaY, 0, groundY);
    sg.addColorStop(0, '#4aa9d8');
    sg.addColorStop(1, '#7fd0e8');
    ctx.fillStyle = sg;
    ctx.fillRect(0, seaY, W, groundY - seaY);
    ctx.strokeStyle = 'rgba(255,255,255,.5)';
    ctx.lineWidth = 2;
    for (var wi = 0; wi < 3; wi += 1) {
      var wy = seaY + u * (0.04 + wi * 0.035);
      ctx.beginPath();
      for (var xx = 0; xx <= W; xx += u * 0.04) {
        ctx.lineTo(xx, wy + Math.sin(xx * 0.02 + t * 1.4 + wi) * u * 0.006);
      }
      ctx.stroke();
    }
    ctx.fillStyle = '#f2d7a4';
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = 'rgba(220,180,120,.35)';
    ctx.beginPath();
    ctx.ellipse(W * 0.5, groundY + u * 0.03, W * 0.6, u * 0.05, 0, Math.PI, 0);
    ctx.fill();
    /* 遮阳伞 */
    var ux = W * 0.82, uy = groundY - u * 0.24;
    ctx.strokeStyle = '#8a6a4a';
    ctx.lineWidth = u * 0.01;
    ctx.beginPath();
    ctx.moveTo(ux, uy);
    ctx.lineTo(ux, groundY);
    ctx.stroke();
    for (var si = 0; si < 4; si += 1) {
      ctx.beginPath();
      ctx.moveTo(ux, uy);
      ctx.quadraticCurveTo(ux + u * 0.11 * Math.cos(Math.PI + si * 0.25),
        uy - u * 0.02, ux + u * 0.16 * Math.cos(Math.PI + (si + 1) * 0.25),
        uy + u * 0.03);
      ctx.fillStyle = si % 2 ? '#ef6a6a' : '#f7f2e8';
      ctx.fill();
    }
    /* 沙滩巾 */
    E.fillRoundRect(ctx, W * 0.12, groundY + u * 0.015, u * 0.18,
      u * 0.04, u * 0.008, '#5fa8c7');
    ctx.fillStyle = 'rgba(255,255,255,.55)';
    for (var ti = 0; ti < 4; ti += 1) {
      ctx.fillRect(W * 0.13 + ti * u * 0.045, groundY + u * 0.02,
        u * 0.008, u * 0.03);
    }
  }

  function drawStage(ctx, W, H, groundY, u, t) {
    ctx.fillStyle = '#1a172b';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#33263c';
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = '#241b2f';
    ctx.fillRect(0, groundY, W, u * 0.02);
    /* 幕布 */
    for (var side = 0; side < 2; side += 1) {
      var cx0 = side ? W * 0.86 : 0;
      var cw = W * 0.14;
      var cg = ctx.createLinearGradient(cx0, 0, cx0 + cw, 0);
      cg.addColorStop(0, '#5a1f32');
      cg.addColorStop(0.5, '#8e2d49');
      cg.addColorStop(1, '#4c192a');
      ctx.fillStyle = cg;
      ctx.fillRect(cx0, 0, cw, H * 0.86);
      ctx.strokeStyle = 'rgba(0,0,0,.2)';
      ctx.lineWidth = 3;
      for (var fi = 1; fi < 4; fi += 1) {
        ctx.beginPath();
        ctx.moveTo(cx0 + cw * fi / 4, 0);
        ctx.lineTo(cx0 + cw * fi / 4, H * 0.86);
        ctx.stroke();
      }
    }
    /* 聚光灯 */
    for (var li = 0; li < 2; li += 1) {
      var lx = W * (0.35 + li * 0.3);
      var sway = Math.sin(t * 0.5 + li) * u * 0.012;
      var lg = ctx.createLinearGradient(lx, 0, lx, groundY);
      lg.addColorStop(0, 'rgba(255,240,180,.32)');
      lg.addColorStop(1, 'rgba(255,240,180,0)');
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.moveTo(lx - u * 0.035, 0);
      ctx.lineTo(lx + u * 0.035, 0);
      ctx.lineTo(lx + u * 0.2 + sway, groundY);
      ctx.lineTo(lx - u * 0.2 + sway, groundY);
      ctx.closePath();
      ctx.fill();
    }
    /* 灯架 */
    ctx.fillStyle = '#3a3550';
    ctx.fillRect(0, 0, W, u * 0.035);
    for (var bi = 0; bi < 5; bi += 1) {
      ctx.beginPath();
      ctx.arc(W * (0.16 + bi * 0.17), u * 0.045, u * 0.018, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd88a';
      ctx.fill();
    }
    /* 麦克风 */
    var mx = W * 0.76;
    ctx.strokeStyle = '#8b93a5';
    ctx.lineWidth = u * 0.008;
    ctx.beginPath();
    ctx.moveTo(mx, groundY);
    ctx.lineTo(mx, groundY - u * 0.3);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(mx, groundY - u * 0.32, u * 0.02, u * 0.03, 0.3, 0, Math.PI * 2);
    ctx.fillStyle = '#cfd6e4';
    ctx.fill();
    /* 音箱 */
    for (var si = 0; si < 2; si += 1) {
      var sx = si ? W * 0.9 : W * 0.04;
      E.fillRoundRect(ctx, sx, groundY - u * 0.16, u * 0.06, u * 0.16,
        4, '#2b2738');
      ctx.beginPath();
      ctx.arc(sx + u * 0.03, groundY - u * 0.11, u * 0.016, 0, Math.PI * 2);
      ctx.arc(sx + u * 0.03, groundY - u * 0.045, u * 0.022, 0, Math.PI * 2);
      ctx.fillStyle = '#4a4558';
      ctx.fill();
    }
  }

  function drawAtmosphere(ctx, info, groundY) {
    var W = info.W, H = info.H;
    var u = unit(W, H);
    var setting = info.setting || 'abstract';
    var outdoor = ['street', 'park', 'rooftop', 'beach', 'abstract']
      .indexOf(setting) >= 0;
    var light = info.light || 'day';
    var weather = info.weather || 'clear';
    var t = info.t || 0;
    if (light === 'dusk') {
      var dg = ctx.createLinearGradient(0, 0, 0, H);
      dg.addColorStop(0, 'rgba(255,120,58,.3)');
      dg.addColorStop(0.55, 'rgba(160,55,115,.18)');
      dg.addColorStop(1, 'rgba(48,28,96,.24)');
      ctx.fillStyle = dg;
      ctx.fillRect(0, 0, W, H);
    } else if (light === 'night') {
      ctx.fillStyle = outdoor ? 'rgba(7,12,38,.4)' : 'rgba(10,16,40,.3)';
      ctx.fillRect(0, 0, W, H);
      if (outdoor) {
        var rnd = E.rng((info.seed || 1) + 91);
        for (var si = 0; si < 26; si += 1) {
          var sx = rnd() * W;
          var sy = rnd() * H * 0.55;
          var tw = 0.35 + 0.65 * Math.abs(Math.sin(t * 1.4 + si));
          ctx.beginPath();
          ctx.arc(sx, sy, Math.max(1, u * 0.0016), 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(235,242,255,' + (0.5 * tw).toFixed(2) + ')';
          ctx.fill();
        }
      }
    }
    if (!outdoor) return;
    if (weather === 'rain') {
      ctx.save();
      ctx.strokeStyle = 'rgba(92,132,178,.55)';
      ctx.lineWidth = Math.max(1.5, u * 0.0018);
      var rr = E.rng((info.seed || 1) + 17);
      for (var ri = 0; ri < 50; ri += 1) {
        var rx = (rr() * W + t * u * 0.06) % W;
        var ry = (rr() * H + t * u * 0.6) % H;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - u * 0.008, ry + u * 0.045);
        ctx.stroke();
      }
      ctx.restore();
    } else if (weather === 'snow') {
      var sr = E.rng((info.seed || 1) + 29);
      ctx.save();
      ctx.shadowColor = 'rgba(80,120,175,.55)';
      ctx.shadowBlur = Math.max(2, u * 0.006);
      for (var ni = 0; ni < 42; ni += 1) {
        var nx = (sr() * W + Math.sin(t * 0.7 + ni) * u * 0.02) % W;
        var ny = (sr() * H + t * u * 0.03 + ni * u * 0.021) % H;
        ctx.beginPath();
        ctx.arc(nx, ny, u * (0.0025 + sr() * 0.0035), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,' + (0.7 + sr() * 0.3).toFixed(2) + ')';
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawSetting(ctx, info, groundY) {
    var W = info.W, H = info.H, t = info.t, u = unit(W, H);
    var setting = info.setting || 'abstract';
    var m = margin(W, H);
    if (setting === 'room') {
      ctx.fillStyle = '#f0e2cd';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#d9b98c';
      ctx.fillRect(0, groundY, W, H - groundY);
      ctx.fillStyle = 'rgba(120,80,40,.08)';
      ctx.fillRect(0, groundY, W, u * 0.02);
      /* 窗 */
      var wx = W * 0.63, wy = H * 0.16, ww = u * 0.32, wh = u * 0.24;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(wx - 8, wy - 8, ww + 16, wh + 16);
      var wg = ctx.createLinearGradient(wx, wy, wx, wy + wh);
      wg.addColorStop(0, '#bfe6ff');
      wg.addColorStop(1, '#e8f7ff');
      ctx.fillStyle = wg;
      ctx.fillRect(wx, wy, ww, wh);
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.fillRect(wx + ww / 2 - 3, wy, 6, wh);
      ctx.fillRect(wx, wy + wh / 2 - 3, ww, 6);
      cloud(ctx, wx + ww * 0.2, wy + wh * 0.3, u * 0.035, 0.85);
      /* 地毯 */
      ctx.beginPath();
      ctx.ellipse(W * 0.48, groundY + u * 0.02, u * 0.34, u * 0.05, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(180,120,90,.35)';
      ctx.fill();
      /* 台灯 */
      ctx.fillStyle = '#c98b5c';
      ctx.fillRect(W * 0.88, groundY - u * 0.2, u * 0.012, u * 0.2);
      ctx.beginPath();
      ctx.moveTo(W * 0.88 - u * 0.05, groundY - u * 0.2);
      ctx.lineTo(W * 0.88 + u * 0.062, groundY - u * 0.2);
      ctx.lineTo(W * 0.88 + u * 0.03, groundY - u * 0.27);
      ctx.lineTo(W * 0.88 - u * 0.02, groundY - u * 0.27);
      ctx.closePath();
      ctx.fillStyle = '#f2c46d';
      ctx.fill();
    } else if (setting === 'office') {
      ctx.fillStyle = '#e8eef7';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#c9d4e4';
      ctx.fillRect(0, groundY, W, H - groundY);
      var bx = W * 0.66, by = H * 0.14, bw = u * 0.34, bh = u * 0.25;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(bx - 7, by - 7, bw + 14, bh + 14);
      var bg = ctx.createLinearGradient(bx, by, bx, by + bh);
      bg.addColorStop(0, '#cfe8ff');
      bg.addColorStop(1, '#f0f8ff');
      ctx.fillStyle = bg;
      ctx.fillRect(bx, by, bw, bh);
      cloud(ctx, bx + bw * 0.25, by + bh * 0.32, u * 0.03, 0.9);
      /* 办公桌 */
      var dx = W * 0.7, dy = groundY - u * 0.16;
      E.fillRoundRect(ctx, dx, dy, u * 0.28, u * 0.022, 6, '#a8845f');
      ctx.fillStyle = '#8a6a4a';
      ctx.fillRect(dx + u * 0.02, dy + u * 0.022, u * 0.016, u * 0.16);
      ctx.fillRect(dx + u * 0.24, dy + u * 0.022, u * 0.016, u * 0.16);
      E.drawIcon(ctx, 'laptop', dx + u * 0.14, dy - u * 0.045, u * 0.075, '#41506b', 1);
      /* 绿植 */
      ctx.beginPath();
      ctx.arc(W * 0.93, groundY - u * 0.16, u * 0.05, 0, Math.PI * 2);
      ctx.fillStyle = '#5aa77a';
      ctx.fill();
      E.fillRoundRect(ctx, W * 0.93 - u * 0.035, groundY - u * 0.12, u * 0.07, u * 0.12, 6, '#b5794f');
    } else if (setting === 'street') {
      sky(ctx, W, H, '#a9dbff', '#e9f6ff');
      var hz = groundY - u * 0.16;
      var rnd = E.rng(info.seed || 3);
      for (var i = 0; i < 6; i += 1) {
        var bw2 = u * (0.09 + rnd() * 0.08);
        var bh2 = u * (0.16 + rnd() * 0.22);
        var bxx = W * (0.04 + i * 0.16);
        ctx.fillStyle = ['#b7c9dc', '#a8bdd3', '#c3d3e4', '#9fb6cf'][i % 4];
        ctx.fillRect(bxx, hz - bh2, bw2, bh2);
        ctx.fillStyle = 'rgba(255,255,255,.45)';
        for (var wy2 = 0; wy2 < 3; wy2 += 1) {
          for (var wx2 = 0; wx2 < 2; wx2 += 1) {
            ctx.fillRect(bxx + bw2 * 0.18 + wx2 * bw2 * 0.42,
              hz - bh2 + bh2 * 0.12 + wy2 * bh2 * 0.24,
              bw2 * 0.2, bh2 * 0.09);
          }
        }
      }
      ctx.fillStyle = '#8e97a6';
      ctx.fillRect(0, hz, W, groundY - hz);
      ctx.fillStyle = '#59616e';
      ctx.fillRect(0, groundY, W, H - groundY);
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,.8)';
      ctx.lineWidth = u * 0.01;
      ctx.setLineDash([u * 0.05, u * 0.04]);
      ctx.beginPath();
      ctx.moveTo(0, (groundY + H) / 2);
      ctx.lineTo(W, (groundY + H) / 2);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#3f4754';
      ctx.fillRect(W * 0.08, groundY - u * 0.34, u * 0.012, u * 0.34);
      ctx.beginPath();
      ctx.arc(W * 0.08 + u * 0.006, groundY - u * 0.35, u * 0.022, 0, Math.PI * 2);
      ctx.fillStyle = '#f2d16b';
      ctx.fill();
    } else if (setting === 'park') {
      sky(ctx, W, H, '#bde5ff', '#eaf8ff');
      ctx.beginPath();
      ctx.arc(W * 0.82, H * 0.16, u * 0.07, 0, Math.PI * 2);
      ctx.fillStyle = '#ffe08a';
      ctx.fill();
      ctx.fillStyle = '#7fc79b';
      ctx.beginPath();
      ctx.ellipse(W * 0.25, groundY, u * 0.4, u * 0.12, 0, Math.PI, 0);
      ctx.fill();
      ctx.fillStyle = '#94d3ac';
      ctx.beginPath();
      ctx.ellipse(W * 0.75, groundY, u * 0.45, u * 0.1, 0, Math.PI, 0);
      ctx.fill();
      ctx.fillStyle = '#9ed3a6';
      ctx.fillRect(0, groundY, W, H - groundY);
      ctx.fillStyle = '#8cc394';
      ctx.beginPath();
      ctx.ellipse(W * 0.5, groundY + u * 0.02, W, u * 0.1, 0, Math.PI, 0);
      ctx.fill();
      tree(ctx, W * 0.14, groundY + u * 0.01, u * 0.5, t);
      tree(ctx, W * 0.88, groundY + u * 0.01, u * 0.42, t + 1.4);
      cloud(ctx, W * 0.3, H * 0.16, u * 0.05, 0.9);
      /* 长椅 */
      var bx3 = W * 0.72, by3 = groundY - u * 0.1;
      E.fillRoundRect(ctx, bx3, by3, u * 0.2, u * 0.02, 4, '#b98a5e');
      E.fillRoundRect(ctx, bx3, by3 - u * 0.07, u * 0.2, u * 0.02, 4, '#b98a5e');
      ctx.fillStyle = '#8f6a46';
      ctx.fillRect(bx3 + u * 0.018, by3 + u * 0.02, u * 0.012, u * 0.08);
      ctx.fillRect(bx3 + u * 0.17, by3 + u * 0.02, u * 0.012, u * 0.08);
    } else if (setting === 'cafe') {
      ctx.fillStyle = '#f4e0c8';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#c9a077';
      ctx.fillRect(0, groundY, W, H - groundY);
      /* 吊灯 */
      for (var li = 0; li < 3; li += 1) {
        var lx = W * (0.2 + li * 0.3);
        ctx.strokeStyle = '#8a6a4a';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(lx, 0);
        ctx.lineTo(lx, H * 0.12);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(lx - u * 0.04, H * 0.12);
        ctx.lineTo(lx + u * 0.04, H * 0.12);
        ctx.lineTo(lx + u * 0.025, H * 0.17);
        ctx.lineTo(lx - u * 0.025, H * 0.17);
        ctx.closePath();
        ctx.fillStyle = '#e8b04d';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(lx, H * 0.12, u * 0.06, 0, Math.PI, true);
        ctx.fillStyle = 'rgba(255,220,130,.18)';
        ctx.fill();
      }
      /* 吧台 */
      E.fillRoundRect(ctx, W * 0.6, groundY - u * 0.14, u * 0.34, u * 0.03, 6, '#9a6f4d');
      ctx.fillStyle = '#7f5a3d';
      ctx.fillRect(W * 0.62, groundY - u * 0.11, u * 0.3, u * 0.11);
      E.drawIcon(ctx, 'coffee', W * 0.77, groundY - u * 0.17, u * 0.06, '#5a3a28', 1);
      /* 窗 */
      var cwx = W * 0.08, cwy = H * 0.16, cww = u * 0.24, cwh = u * 0.22;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cwx - 7, cwy - 7, cww + 14, cwh + 14);
      ctx.fillStyle = '#d8edff';
      ctx.fillRect(cwx, cwy, cww, cwh);
      ctx.fillStyle = 'rgba(255,255,255,.8)';
      ctx.fillRect(cwx + cww / 2 - 3, cwy, 6, cwh);
    } else if (setting === 'school') {
      ctx.fillStyle = '#e7efe8';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#b9c6b9';
      ctx.fillRect(0, groundY, W, H - groundY);
      var bbx = W * 0.55, bby = H * 0.14, bbw = u * 0.38, bbh = u * 0.26;
      ctx.fillStyle = '#7b5b3a';
      ctx.fillRect(bbx - 10, bby - 10, bbw + 20, bbh + 20);
      ctx.fillStyle = '#2f5d4a';
      ctx.fillRect(bbx, bby, bbw, bbh);
      ctx.save();
      ctx.strokeStyle = 'rgba(240,255,245,.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(bbx + bbw * 0.1, bby + bbh * 0.3);
      ctx.lineTo(bbx + bbw * 0.4, bby + bbh * 0.3);
      ctx.moveTo(bbx + bbw * 0.1, bby + bbh * 0.5);
      ctx.lineTo(bbx + bbw * 0.55, bby + bbh * 0.5);
      ctx.moveTo(bbx + bbw * 0.1, bby + bbh * 0.7);
      ctx.lineTo(bbx + bbw * 0.32, bby + bbh * 0.7);
      ctx.stroke();
      ctx.restore();
      /* 课桌 */
      E.fillRoundRect(ctx, W * 0.08, groundY - u * 0.12, u * 0.22, u * 0.022, 4, '#c49a6c');
      ctx.fillStyle = '#9a754e';
      ctx.fillRect(W * 0.1, groundY - u * 0.1, u * 0.012, u * 0.1);
      ctx.fillRect(W * 0.26, groundY - u * 0.1, u * 0.012, u * 0.1);
      E.drawIcon(ctx, 'book', W * 0.19, groundY - u * 0.145, u * 0.055, '#5b6e8c', 1);
    } else if (setting === 'kitchen') {
      drawKitchen(ctx, W, H, groundY, u);
    } else if (setting === 'library') {
      drawLibrary(ctx, W, H, groundY, u, t);
    } else if (setting === 'restaurant') {
      drawRestaurant(ctx, W, H, groundY, u);
    } else if (setting === 'gym') {
      drawGym(ctx, W, H, groundY, u, t);
    } else if (setting === 'subway') {
      drawSubway(ctx, W, H, groundY, u, t);
    } else if (setting === 'rooftop') {
      drawRooftop(ctx, W, H, groundY, u, t);
    } else if (setting === 'beach') {
      drawBeach(ctx, W, H, groundY, u, t);
    } else if (setting === 'stage') {
      drawStage(ctx, W, H, groundY, u, t);
    } else {
      var g2 = ctx.createLinearGradient(0, 0, W, H);
      g2.addColorStop(0, '#111a33');
      g2.addColorStop(0.55, '#241a44');
      g2.addColorStop(1, '#0f1a30');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, W, H);
      var rnd2 = E.rng(info.seed || 5);
      for (var ci = 0; ci < 7; ci += 1) {
        var cx2 = rnd2() * W;
        var cy2 = rnd2() * H;
        var cr = u * (0.06 + rnd2() * 0.16);
        ctx.beginPath();
        ctx.arc(cx2, cy2, cr, 0, Math.PI * 2);
        ctx.fillStyle = ci % 2 ? 'rgba(99,102,241,.12)' : 'rgba(34,211,238,.1)';
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(10,14,26,.5)';
      ctx.fillRect(0, groundY, W, H - groundY);
      ctx.save();
      ctx.strokeStyle = 'rgba(130,160,255,.14)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, groundY);
      ctx.lineTo(W, groundY);
      ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.04)';
    ctx.fillRect(0, groundY, W, Math.max(1, u * 0.004));
    ctx.restore();
  }

  function drawProp(ctx, prop, x, groundY, u, alpha, t) {
    if (!prop || prop === 'none') return;
    var map = {
      phone: 'phone', laptop: 'laptop', coffee: 'coffee', book: 'book',
      chart: 'chart', lightbulb: 'bulb', clock: 'clock',
      key: 'key', gift: 'gift', umbrella: 'umbrella',
      headphone: 'headphone', camera: 'camera', plant: 'plant',
      bag: 'bag', trophy: 'trophy'
    };
    var icon = map[prop] || 'bulb';
    var bob = Math.sin(t * 1.4) * u * 0.006;
    ctx.save();
    ctx.globalAlpha = alpha;
    /* 小边桌 */
    E.fillRoundRect(ctx, x - u * 0.085, groundY - u * 0.11, u * 0.17,
      u * 0.018, 4, '#a98460');
    ctx.fillStyle = '#836448';
    ctx.fillRect(x - u * 0.07, groundY - u * 0.092, u * 0.012, u * 0.092);
    ctx.fillRect(x + u * 0.058, groundY - u * 0.092, u * 0.012, u * 0.092);
    E.drawIcon(ctx, icon, x, groundY - u * 0.15 + bob, u * 0.075,
      '#4a3a2c', 1);
    ctx.restore();
  }

  function charSize(name) {
    if (name === 'child') return 0.76;
    if (name === 'elder') return 0.95;
    return 1;
  }

  S.story = {
    draw: function (ctx, info) {
      var W = info.W, H = info.H, sc = info.scene, v = sc.visual || {};
      var u = unit(W, H);
      var portrait = info.portrait;
      var groundY = H * (portrait ? 0.8 : 0.84);
      ctx.save();
      drawSetting(ctx, {
        W: W, H: H, t: info.t, seed: info.seed,
        setting: v.setting || 'abstract'
      }, groundY);
      drawAtmosphere(ctx, {
        W: W, H: H, t: info.t, seed: info.seed,
        setting: v.setting || 'abstract', light: v.light || 'day',
        weather: v.weather || 'clear'
      }, groundY);
      ctx.restore();

      var frame = v.frame === 'close' ? 1.3 : (v.frame === 'medium' ? 1.12 : 1);
      var hero = v.character || 'hero';
      var companion = v.companion || 'none';
      var hasCompanion = companion !== 'none' && companion !== hero;
      var baseH = Math.min(portrait ? H * 0.3 : H * 0.44, W * 0.62);
      var charH = baseH * frame * (hasCompanion && portrait ? 0.82 : 1);
      var charX = portrait ? (hasCompanion ? W * 0.36 : W * 0.5)
        : W * (hasCompanion ? 0.28 : 0.31);
      if (!portrait && frame > 1) charX += W * 0.04;
      var companionX = portrait ? W * 0.71 : W * 0.71;
      var speaking = !!info.speaking;
      var charSeed = E.hashString(sc.narration || '') + info.seed;

      /* 道具 */
      var propX = portrait ? (hasCompanion ? W * 0.9 : W * 0.82)
        : (hasCompanion ? W * 0.47 : W * 0.62);
      drawProp(ctx, v.prop, propX, groundY, u,
        info.alpha * (frame > 1 ? 0.72 : 1), info.t);

      /* 同伴 */
      var avatar = info.avatar || '';
      if (hasCompanion) {
        ctx.save();
        ctx.globalAlpha = info.alpha * 0.97;
        var companionDrawn = avatar && C.drawAvatar(ctx, {
          avatar: C.companionAvatar(avatar), x: companionX, groundY: groundY,
          height: charH * 0.84, t: info.t + 0.7, facing: -1, alpha: 1,
          speaking: false
        });
        if (!companionDrawn) {
          C.draw(ctx, {
            character: companion, x: companionX, groundY: groundY,
            height: charH * 0.84 * charSize(companion),
            t: info.t + 0.7, action: 'idle', mood: v.mood || 'calm',
            facing: -1, speaking: false,
            seed: charSeed + 31
          });
        }
        ctx.restore();
      }

      /* 人物 */
      ctx.save();
      ctx.globalAlpha = info.alpha;
      var heroDrawn = avatar && C.drawAvatar(ctx, {
        avatar: avatar, x: charX, groundY: groundY, height: charH,
        t: info.t, facing: 1, alpha: 1, speaking: speaking
      });
      if (!heroDrawn) {
        C.draw(ctx, {
          character: hero, x: charX, groundY: groundY,
          height: charH * charSize(hero), t: info.t,
          action: v.action || 'talk', mood: v.mood || 'calm',
          facing: 1, speaking: speaking, seed: charSeed
        });
      }
      ctx.restore();

      /* 对话气泡 */
      var bubbleText = v.bubble || '';
      if (bubbleText) {
        var bw = Math.min(W * (portrait ? 0.78 : 0.46), u * 0.78);
        var bx = portrait ? W * (hasCompanion ? 0.5 : 0.5) : W * 0.53;
        var by = portrait ? groundY - charH * 1.06
          : groundY - charH * 0.94;
        var bp = E.progress(info.local, 0.15, 0.4) * info.alpha;
        ctx.save();
        C.bubble(ctx, bubbleText, bx, by, bw, {
          alpha: bp, font: Math.round(u * (portrait ? 0.042 : 0.038)),
          tailLeft: charX < bx
        });
        ctx.restore();
      }
    }
  };

  S.drawShadowFloor = function () {};

  window.TBAnimStyles = S;
})();
