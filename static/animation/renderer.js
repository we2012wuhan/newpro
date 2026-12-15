/* 动画制作：画布渲染器（逻辑尺寸 1920×1080 / 1080×1920，render 为纯函数）。 */
(function () {
  'use strict';
  var E = window.TBAnimEngine;
  var S = window.TBAnimStyles;

  var ACCENTS = {
    kinetic: { accent: '#8b8bff', accentHi: '#ffd166' },
    whiteboard: { accent: '#b93b32', accentHi: '#b93b32' },
    icon: { accent: '#22d3ee', accentHi: '#a78bfa' },
    story: { accent: '#f59e0b', accentHi: '#ffd166' }
  };

  function estimate(text) {
    var n = String(text || '').replace(/\s+/g, '').length;
    return Math.max(2.2, Math.min(9.5, 1.2 + n / 4.2));
  }

  function normalize(project) {
    var source = (project && project.scenes && project.scenes.length)
      ? project.scenes
      : (project && project.storyboard && project.storyboard.scenes) || [];
    var cursor = 0;
    var scenes = source.map(function (scene) {
      var dur = Number(scene.duration);
      if (!(dur > 0)) dur = estimate(scene.narration);
      var start = Number(scene.start);
      if (!(start >= 0)) start = cursor;
      var speechEnd = Number(scene.speechEnd);
      if (!(speechEnd > start)) speechEnd = start + dur;
      var end = Number(scene.end);
      if (!(end > speechEnd)) end = speechEnd + 0.35;
      cursor = Math.max(cursor, end);
      return {
        narration: scene.narration || '',
        caption: scene.caption || scene.narration || '',
        emphasis: scene.emphasis || [],
        visual: scene.visual || {},
        start: start,
        speechEnd: speechEnd,
        end: end,
        duration: speechEnd - start
      };
    });
    if (!scenes.length) {
      scenes = [{
        narration: '', caption: '', emphasis: [], visual: {},
        start: 0, speechEnd: 2.4, end: 2.75, duration: 2.4
      }];
    }
    var duration = Number(project && project.duration);
    if (!(duration > 0)) duration = scenes[scenes.length - 1].end;
    return { scenes: scenes, duration: Math.max(0.5, duration) };
  }

  function sceneAt(scenes, t) {
    for (var i = 0; i < scenes.length; i += 1) {
      if (t < scenes[i].end) return i;
    }
    return scenes.length - 1;
  }

  function create(canvas, project) {
    var aspect = (project && project.aspect) || '16:9';
    var portrait = aspect === '9:16';
    var W = portrait ? 1080 : 1920;
    var H = portrait ? 1920 : 1080;
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');
    var norm = normalize(project);
    var styleName = (project && project.style) || 'kinetic';
    var style = S[styleName] || S.kinetic;
    var accents = ACCENTS[styleName] || ACCENTS.kinetic;
    var title = (project && project.storyboard && project.storyboard.title) || '';
    var silent = !!(project && project.silent);
    var u = Math.min(W, H);
    var m = u * 0.06;

    function renderAt(rawT) {
      var t = Math.max(0, Math.min(Number(rawT) || 0, norm.duration - 0.001));
      var index = sceneAt(norm.scenes, t);
      var scene = norm.scenes[index];
      var local = Math.max(0, t - scene.start);
      var fadeIn = E.clamp(local / 0.3, 0, 1);
      var fadeOut = E.clamp((scene.end - t) / 0.34, 0, 1);
      var alpha = Math.min(E.easeOutCubic(fadeIn), E.easeOutCubic(fadeOut));
      var speechDur = Math.max(0, scene.speechEnd - scene.start);
      var speaking = !silent && local <= speechDur + 0.08;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#05060c';
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      style.draw(ctx, {
        W: W,
        H: H,
        t: t,
        local: local,
        scene: scene,
        index: index,
        count: norm.scenes.length,
        alpha: 1,
        portrait: portrait,
        duration: scene.end - scene.start,
        speaking: speaking,
        title: title,
        avatar: (project && project.avatar) || 'lin',
        seed: E.hashString((scene.narration || '') + ':' + index + ':' + (project.jobId || '')),
        accent: accents.accent,
        accentHi: accents.accentHi
      });
      ctx.restore();

      if (styleName === 'story' && scene.caption) {
        var font = Math.round(E.clamp(u * 0.045, 30, 52));
        var boxH = font * 1.38 * 3 + 30;
        E.drawCaption(ctx, scene.caption, scene.emphasis, {
          x: m,
          y: H - m - boxH,
          w: W - m * 2,
          h: boxH,
          font: font
        }, 1, {
          captionBg: 'rgba(6,8,20,.6)',
          captionInk: '#ffffff',
          captionHi: accents.accentHi
        });
      }

      if (alpha < 0.999) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.fillStyle = 'rgba(4,6,14,' + (1 - alpha).toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
      }
    }

    function poster() {
      var first = norm.scenes[0];
      renderAt(Math.min(first.start + Math.max(0.6, first.duration * 0.35),
        norm.duration - 0.05));
    }

    return {
      renderAt: renderAt,
      poster: poster,
      duration: norm.duration,
      scenes: norm.scenes,
      width: W,
      height: H,
      portrait: portrait,
      style: styleName
    };
  }

  window.TBAnimRenderer = {
    create: create,
    normalize: normalize,
    durationOf: function (project) { return normalize(project).duration; }
  };
})();
