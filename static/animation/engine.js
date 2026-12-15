/* 动画制作：画布公共工具（缓动、换行、字幕、图标、色板）。 */
(function () {
  'use strict';
  var E = {};

  E.clamp = function (v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  };
  E.lerp = function (a, b, t) {
    return a + (b - a) * t;
  };
  E.easeOutCubic = function (t) {
    t = E.clamp(t, 0, 1);
    return 1 - Math.pow(1 - t, 3);
  };
  E.easeInOutCubic = function (t) {
    t = E.clamp(t, 0, 1);
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  };
  E.easeOutBack = function (t) {
    t = E.clamp(t, 0, 1);
    var c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  };
  E.easeOutQuart = function (t) {
    t = E.clamp(t, 0, 1);
    return 1 - Math.pow(1 - t, 4);
  };
  E.progress = function (local, start, dur) {
    if (dur <= 0) return local >= start ? 1 : 0;
    return E.clamp((local - start) / dur, 0, 1);
  };
  E.fmtTime = function (seconds) {
    var s = Math.max(0, Number(seconds) || 0);
    var whole = Math.floor(s);
    var tenth = Math.floor((s - whole) * 10);
    return whole + '.' + tenth + 's';
  };
  E.font = function (size, weight) {
    return (weight || 700) + ' ' + Math.round(size) + 'px "PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif';
  };
  E.hashString = function (text) {
    var h = 2166136261;
    var s = String(text || '');
    for (var i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  };
  E.rng = function (seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a += 0x6D2B79F5;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  E.rgba = function (hex, alpha) {
    var s = String(hex || '#000').replace('#', '');
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    var n = parseInt(s, 16);
    if (isNaN(n)) return 'rgba(0,0,0,' + (alpha == null ? 1 : alpha) + ')';
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return 'rgba(' + r + ',' + g + ',' + b + ',' + (alpha == null ? 1 : alpha) + ')';
  };
  E.mix = function (a, b, t) {
    t = E.clamp(t, 0, 1);
    function parse(hex) {
      var s = String(hex || '#000').replace('#', '');
      if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
      var n = parseInt(s, 16) || 0;
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    var pa = parse(a), pb = parse(b);
    return 'rgb(' + Math.round(E.lerp(pa[0], pb[0], t)) + ',' +
      Math.round(E.lerp(pa[1], pb[1], t)) + ',' +
      Math.round(E.lerp(pa[2], pb[2], t)) + ')';
  };
  E.roundRect = function (ctx, x, y, w, h, r) {
    var rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  };
  E.fillRoundRect = function (ctx, x, y, w, h, r, fill) {
    E.roundRect(ctx, x, y, w, h, r);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  E.strokeRoundRect = function (ctx, x, y, w, h, r, stroke, width) {
    E.roundRect(ctx, x, y, w, h, r);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width || 2;
    ctx.stroke();
  };

  var NO_LINE_START = /[，。！？、；：,.!?;:）)】》」』%]/;

  E.wrapText = function (ctx, text, maxWidth, maxLines) {
    var lines = [];
    var line = '';
    var chars = String(text || '').replace(/\s+/g, ' ').trim();
    for (var i = 0; i < chars.length; i += 1) {
      var ch = chars[i];
      if (line && ctx.measureText(line + ch).width > maxWidth &&
          !NO_LINE_START.test(ch)) {
        lines.push(line);
        line = ch;
        if (maxLines && lines.length >= maxLines) {
          var last = lines[maxLines - 1];
          if (last.length > 2) lines[maxLines - 1] = last.slice(0, -1) + '…';
          return lines.slice(0, maxLines);
        }
      } else if (!line && /[，。！？、；：,.!?;:]/.test(ch)) {
        continue;
      } else {
        line += ch;
      }
    }
    if (line) lines.push(line);
    if (maxLines && lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      lines[maxLines - 1] = lines[maxLines - 1].slice(0, -1) + '…';
    }
    return lines;
  };

  E.drawLines = function (ctx, lines, x, y, lineHeight, opts) {
    opts = opts || {};
    ctx.save();
    ctx.font = opts.font || E.font(42, 700);
    ctx.fillStyle = opts.color || '#fff';
    ctx.textAlign = opts.align || 'left';
    ctx.textBaseline = 'top';
    for (var i = 0; i < lines.length; i += 1) {
      ctx.fillText(lines[i], x, y + i * lineHeight);
    }
    ctx.restore();
  };

  function markEmphasis(text, emphasis) {
    var marks = new Array(text.length);
    var words = Array.isArray(emphasis) ? emphasis : [];
    words.forEach(function (word) {
      if (!word) return;
      var start = 0;
      while (start < text.length && text.length) {
        var idx = text.indexOf(word, start);
        if (idx < 0) break;
        for (var i = idx; i < idx + word.length; i += 1) marks[i] = true;
        start = idx + Math.max(1, word.length);
      }
    });
    return marks;
  }

  function richLines(ctx, text, emphasis, maxWidth, maxLines) {
    var marks = markEmphasis(text, emphasis);
    var lines = [];
    var line = { text: '', marks: [], width: 0 };
    var chars = String(text || '').replace(/\s+/g, ' ').trim();
    for (var i = 0; i < chars.length; i += 1) {
      var ch = chars[i];
      var w = ctx.measureText(ch).width;
      if (line.text && line.width + w > maxWidth && !NO_LINE_START.test(ch)) {
        lines.push(line);
        line = { text: '', marks: [], width: 0 };
        if (maxLines && lines.length >= maxLines) {
          lines[maxLines - 1].text =
            lines[maxLines - 1].text.slice(0, -1) + '…';
          return lines.slice(0, maxLines);
        }
      }
      if (!line.text && /[，。！？、；：,.!?;:]/.test(ch)) continue;
      line.text += ch;
      line.marks.push(!!marks[i]);
      line.width += w;
    }
    if (line.text) lines.push(line);
    if (maxLines && lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      lines[maxLines - 1].text =
        lines[maxLines - 1].text.slice(0, -1) + '…';
    }
    return lines;
  }

  E.drawCaption = function (ctx, text, emphasis, box, alpha, palette) {
    var content = String(text || '').trim();
    if (!content || alpha <= 0.01) return;
    var p = palette || {};
    var font = E.font(box.font || 46, 700);
    ctx.save();
    ctx.font = font;
    var lines = richLines(ctx, content, emphasis, box.w - 40, 3);
    var lineHeight = (box.font || 46) * 1.38;
    var totalH = lines.length * lineHeight;
    var bgH = Math.max(box.font || 46, totalH) + 30;
    var bgY = box.y + (box.h - bgH) / 2;
    ctx.globalAlpha = alpha;
    E.fillRoundRect(ctx, box.x, bgY, box.w, bgH, 16,
      p.captionBg || 'rgba(6,8,20,.66)');
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    var startY = bgY + bgH / 2 - totalH / 2 + lineHeight / 2;
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i];
      var x = box.x + (box.w - line.width) / 2;
      for (var j = 0; j < line.text.length; j += 1) {
        var ch = line.text[j];
        ctx.fillStyle = line.marks[j]
          ? (p.captionHi || '#ffd166')
          : (p.captionInk || '#ffffff');
        ctx.fillText(ch, x, startY + i * lineHeight);
        x += ctx.measureText(ch).width;
      }
    }
    ctx.restore();
  };

  E.drawPill = function (ctx, text, x, y, opts) {
    opts = opts || {};
    ctx.save();
    ctx.font = E.font(opts.font || 26, opts.weight || 600);
    var w = ctx.measureText(text).width + 34;
    var h = (opts.font || 26) + 22;
    E.fillRoundRect(ctx, x, y, w, h, h / 2,
      opts.bg || 'rgba(255,255,255,.14)');
    ctx.fillStyle = opts.color || '#fff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text, x + 17, y + h / 2 + 1);
    ctx.restore();
    return w;
  };

  /* ---------------- 图标（全部内联矢量） ---------------- */
  E.drawIcon = function (ctx, name, cx, cy, size, color, progress) {
    var p = E.clamp(progress == null ? 1 : progress, 0, 1);
    if (p <= 0.01) return;
    var s = size;
    var stroke = color || '#fff';
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(0.92 + 0.08 * E.easeOutCubic(p), 0.92 + 0.08 * E.easeOutCubic(p));
    ctx.globalAlpha = p;
    ctx.strokeStyle = stroke;
    ctx.fillStyle = stroke;
    ctx.lineWidth = Math.max(2, s * 0.075);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    function circle(r) { ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); }
    switch (name) {
      case 'chart':
        [-0.28, 0, 0.28].forEach(function (x, i) {
          var h = s * (0.22 + i * 0.16);
          E.fillRoundRect(ctx, x * s - s * 0.07, s * 0.3 - h,
            s * 0.14, h, s * 0.04, stroke);
        });
        ctx.beginPath();
        ctx.moveTo(-s * 0.38, s * 0.34);
        ctx.lineTo(s * 0.38, s * 0.34);
        ctx.stroke();
        break;
      case 'rocket':
        ctx.beginPath();
        ctx.moveTo(0, -s * 0.4);
        ctx.quadraticCurveTo(s * 0.22, -s * 0.14, s * 0.18, s * 0.12);
        ctx.lineTo(-s * 0.18, s * 0.12);
        ctx.quadraticCurveTo(-s * 0.22, -s * 0.14, 0, -s * 0.4);
        ctx.stroke();
        circle(s * 0.06);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.18, s * 0.02);
        ctx.lineTo(-s * 0.33, s * 0.24);
        ctx.moveTo(s * 0.18, s * 0.02);
        ctx.lineTo(s * 0.33, s * 0.24);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.08, s * 0.2);
        ctx.quadraticCurveTo(0, s * 0.42, s * 0.08, s * 0.2);
        ctx.stroke();
        break;
      case 'target':
        circle(s * 0.36); ctx.stroke();
        circle(s * 0.2); ctx.stroke();
        circle(s * 0.05); ctx.fill();
        break;
      case 'clock':
        circle(s * 0.36); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, 0); ctx.lineTo(0, -s * 0.22);
        ctx.moveTo(0, 0); ctx.lineTo(s * 0.16, s * 0.08);
        ctx.stroke();
        break;
      case 'check':
        circle(s * 0.38); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.18, 0);
        ctx.lineTo(-s * 0.03, s * 0.15);
        ctx.lineTo(s * 0.22, -s * 0.16);
        ctx.stroke();
        break;
      case 'warn':
        ctx.beginPath();
        ctx.moveTo(0, -s * 0.38);
        ctx.lineTo(s * 0.4, s * 0.32);
        ctx.lineTo(-s * 0.4, s * 0.32);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, -s * 0.1); ctx.lineTo(0, s * 0.1);
        ctx.stroke();
        circle(s * 0.035);
        ctx.fill();
        break;
      case 'arrow':
        ctx.beginPath();
        ctx.moveTo(-s * 0.38, 0); ctx.lineTo(s * 0.32, 0);
        ctx.moveTo(s * 0.12, -s * 0.2); ctx.lineTo(s * 0.32, 0);
        ctx.lineTo(s * 0.12, s * 0.2);
        ctx.stroke();
        break;
      case 'book':
        ctx.strokeRect(-s * 0.34, -s * 0.28, s * 0.3, s * 0.56);
        ctx.strokeRect(s * 0.04, -s * 0.28, s * 0.3, s * 0.56);
        break;
      case 'coin':
        circle(s * 0.36); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, -s * 0.18); ctx.lineTo(0, s * 0.18);
        ctx.moveTo(-s * 0.14, -s * 0.08); ctx.lineTo(s * 0.14, -s * 0.08);
        ctx.moveTo(-s * 0.14, s * 0.1); ctx.lineTo(s * 0.14, s * 0.1);
        ctx.stroke();
        break;
      case 'chat':
        E.strokeRoundRect(ctx, -s * 0.38, -s * 0.3, s * 0.76, s * 0.5,
          s * 0.12, stroke, ctx.lineWidth);
        ctx.beginPath();
        ctx.moveTo(-s * 0.08, s * 0.2);
        ctx.lineTo(-s * 0.16, s * 0.36);
        ctx.lineTo(s * 0.06, s * 0.2);
        ctx.stroke();
        break;
      case 'phone':
        E.strokeRoundRect(ctx, -s * 0.2, -s * 0.4, s * 0.4, s * 0.8,
          s * 0.08, stroke, ctx.lineWidth);
        ctx.beginPath();
        ctx.moveTo(-s * 0.06, s * 0.29); ctx.lineTo(s * 0.06, s * 0.29);
        ctx.stroke();
        break;
      case 'laptop':
        E.strokeRoundRect(ctx, -s * 0.32, -s * 0.28, s * 0.64, s * 0.42,
          s * 0.05, stroke, ctx.lineWidth);
        ctx.beginPath();
        ctx.moveTo(-s * 0.42, s * 0.2);
        ctx.lineTo(s * 0.42, s * 0.2);
        ctx.lineTo(s * 0.34, s * 0.3);
        ctx.lineTo(-s * 0.34, s * 0.3);
        ctx.closePath();
        ctx.stroke();
        break;
      case 'coffee':
        ctx.beginPath();
        ctx.moveTo(-s * 0.3, -s * 0.12);
        ctx.lineTo(-s * 0.24, s * 0.3);
        ctx.lineTo(s * 0.18, s * 0.3);
        ctx.lineTo(s * 0.24, -s * 0.12);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(s * 0.3, s * 0.06, s * 0.12, -Math.PI / 2, Math.PI / 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.1, -s * 0.24);
        ctx.quadraticCurveTo(-s * 0.02, -s * 0.34, -s * 0.1, -s * 0.42);
        ctx.stroke();
        break;
      case 'people':
        circle(s * 0.12); ctx.fill();
        ctx.beginPath();
        ctx.arc(0, s * 0.28, s * 0.24, Math.PI, 0);
        ctx.stroke();
        circle2(-s * 0.28, -s * 0.02, s * 0.09);
        break;
      case 'flag':
        ctx.beginPath();
        ctx.moveTo(-s * 0.3, -s * 0.38);
        ctx.lineTo(-s * 0.3, s * 0.36);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.3, -s * 0.34);
        ctx.lineTo(s * 0.32, -s * 0.2);
        ctx.lineTo(-s * 0.3, -s * 0.02);
        ctx.closePath();
        ctx.stroke();
        break;
      case 'gear':
        circle(s * 0.18); ctx.stroke();
        for (var k = 0; k < 8; k += 1) {
          var a = k * Math.PI / 4;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * s * 0.26, Math.sin(a) * s * 0.26);
          ctx.lineTo(Math.cos(a) * s * 0.36, Math.sin(a) * s * 0.36);
          ctx.stroke();
        }
        break;
      case 'key':
        circle(-s * 0.18, -s * 0.02, s * 0.13);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.05, s * 0.02);
        ctx.lineTo(s * 0.34, s * 0.28);
        ctx.moveTo(s * 0.2, s * 0.17);
        ctx.lineTo(s * 0.24, s * 0.04);
        ctx.moveTo(s * 0.29, s * 0.23);
        ctx.lineTo(s * 0.34, s * 0.13);
        ctx.stroke();
        break;
      case 'gift':
        E.strokeRoundRect(ctx, -s * 0.32, -s * 0.16, s * 0.64, s * 0.46,
          s * 0.05, stroke, ctx.lineWidth);
        ctx.beginPath();
        ctx.moveTo(0, -s * 0.16); ctx.lineTo(0, s * 0.3);
        ctx.moveTo(-s * 0.32, s * 0.02); ctx.lineTo(s * 0.32, s * 0.02);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.08, -s * 0.16);
        ctx.quadraticCurveTo(-s * 0.32, -s * 0.3, -s * 0.26, -s * 0.12);
        ctx.moveTo(s * 0.08, -s * 0.16);
        ctx.quadraticCurveTo(s * 0.32, -s * 0.3, s * 0.26, -s * 0.12);
        ctx.stroke();
        break;
      case 'umbrella':
        ctx.beginPath();
        ctx.arc(0, -s * 0.04, s * 0.36, Math.PI, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.36, -s * 0.04);
        for (var ui = 1; ui <= 3; ui += 1) {
          ctx.quadraticCurveTo(-s * 0.36 + s * 0.24 * ui - s * 0.12,
            s * 0.12, -s * 0.36 + s * 0.24 * ui, -s * 0.04);
        }
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, -s * 0.04);
        ctx.lineTo(0, s * 0.22);
        ctx.quadraticCurveTo(s * 0.02, s * 0.34, s * 0.16, s * 0.3);
        ctx.stroke();
        break;
      case 'headphone':
        ctx.beginPath();
        ctx.arc(0, 0, s * 0.33, Math.PI, Math.PI * 2);
        ctx.stroke();
        E.fillRoundRect(ctx, -s * 0.4, -s * 0.06, s * 0.14,
          s * 0.32, s * 0.06, stroke);
        E.fillRoundRect(ctx, s * 0.26, -s * 0.06, s * 0.14,
          s * 0.32, s * 0.06, stroke);
        break;
      case 'camera':
        E.strokeRoundRect(ctx, -s * 0.36, -s * 0.2, s * 0.72, s * 0.48,
          s * 0.07, stroke, ctx.lineWidth);
        ctx.beginPath();
        ctx.moveTo(-s * 0.14, -s * 0.2); ctx.lineTo(-s * 0.06, -s * 0.32);
        ctx.lineTo(s * 0.12, -s * 0.32); ctx.lineTo(s * 0.2, -s * 0.2);
        ctx.stroke();
        circle(s * 0.14); ctx.stroke();
        circle(s * 0.08); ctx.fill();
        break;
      case 'plant':
        ctx.beginPath();
        ctx.moveTo(-s * 0.24, s * 0.08);
        ctx.lineTo(-s * 0.18, s * 0.34);
        ctx.lineTo(s * 0.18, s * 0.34);
        ctx.lineTo(s * 0.24, s * 0.08);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, s * 0.08);
        ctx.quadraticCurveTo(-s * 0.02, -s * 0.3, 0, -s * 0.38);
        ctx.moveTo(0, -s * 0.05);
        ctx.quadraticCurveTo(-s * 0.3, -s * 0.18, -s * 0.22, -s * 0.34);
        ctx.moveTo(0, s * 0.02);
        ctx.quadraticCurveTo(s * 0.28, -s * 0.1, s * 0.2, -s * 0.3);
        ctx.stroke();
        break;
      case 'bag':
        E.strokeRoundRect(ctx, -s * 0.3, -s * 0.12, s * 0.6, s * 0.46,
          s * 0.1, stroke, ctx.lineWidth);
        ctx.beginPath();
        ctx.arc(0, -s * 0.12, s * 0.16, Math.PI, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.3, s * 0.08); ctx.lineTo(s * 0.3, s * 0.08);
        ctx.stroke();
        break;
      case 'trophy':
        ctx.beginPath();
        ctx.moveTo(-s * 0.24, -s * 0.3);
        ctx.lineTo(s * 0.24, -s * 0.3);
        ctx.lineTo(s * 0.18, s * 0.02);
        ctx.quadraticCurveTo(0, s * 0.2, -s * 0.18, s * 0.02);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(-s * 0.29, -s * 0.16, s * 0.12, Math.PI * 0.4, Math.PI * 1.5);
        ctx.arc(s * 0.29, -s * 0.16, s * 0.12, Math.PI * 1.5, Math.PI * 0.6);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, s * 0.08); ctx.lineTo(0, s * 0.24);
        ctx.moveTo(-s * 0.18, s * 0.3); ctx.lineTo(s * 0.18, s * 0.3);
        ctx.stroke();
        break;
      case 'heart':
        ctx.beginPath();
        ctx.moveTo(0, s * 0.34);
        ctx.bezierCurveTo(-s * 0.52, 0, -s * 0.34, -s * 0.38, 0, -s * 0.12);
        ctx.bezierCurveTo(s * 0.34, -s * 0.38, s * 0.52, 0, 0, s * 0.34);
        ctx.stroke();
        break;
      case 'map':
        ctx.beginPath();
        ctx.moveTo(-s * 0.36, -s * 0.26);
        ctx.lineTo(-s * 0.12, -s * 0.34);
        ctx.lineTo(s * 0.12, -s * 0.26);
        ctx.lineTo(s * 0.36, -s * 0.34);
        ctx.lineTo(s * 0.36, s * 0.26);
        ctx.lineTo(s * 0.12, s * 0.34);
        ctx.lineTo(-s * 0.12, s * 0.26);
        ctx.lineTo(-s * 0.36, s * 0.34);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.12, -s * 0.34); ctx.lineTo(-s * 0.12, s * 0.26);
        ctx.moveTo(s * 0.12, -s * 0.26); ctx.lineTo(s * 0.12, s * 0.34);
        ctx.stroke();
        break;
      default: /* bulb / idea / 其它 */
        ctx.beginPath();
        ctx.arc(0, -s * 0.08, s * 0.25, Math.PI * 0.15, Math.PI * 0.85,
          true);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.11, s * 0.2);
        ctx.lineTo(-s * 0.08, s * 0.34);
        ctx.lineTo(s * 0.08, s * 0.34);
        ctx.lineTo(s * 0.11, s * 0.2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-s * 0.12, s * 0.22); ctx.lineTo(s * 0.12, s * 0.22);
        ctx.moveTo(-s * 0.1, s * 0.28); ctx.lineTo(s * 0.1, s * 0.28);
        ctx.stroke();
        break;
    }
    function circle2(x, y, r) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  window.TBAnimEngine = E;
})();
