/* 动画制作：页面状态、接口调用、预览播放、场景条、历史与导出。 */
(function () {
  'use strict';

  var DEMO = '为什么我们总在拖延？不是意志力差，而是手机把注意力切成了碎片。每次想开始，屏幕先亮了起来。把手机放到另一个房间，先做五分钟，你会发现，问题已经开始了。';

  var $ = function (id) { return document.getElementById(id); };
  var state = {
    status: null,
    style: 'kinetic',
    aspect: '16:9',
    targetSec: 30,
    voice: '',
    avatar: (window.TBAnimChars && window.TBAnimChars.defaultAvatar) || 'lin',
    storyboard: null,
    project: null,
    renderer: null,
    canExport: false,
    busy: '',
    playing: false,
    time: 0,
    raf: 0,
    silentBase: 0,
    silentWall: 0,
    exportAbort: null,
    toastTimer: 0,
    syncing: false
  };

  var el = {};

  function cache() {
    ['animText', 'charCount', 'demoBtn', 'quizHint', 'styleGrid', 'aspectSeg',
      'durationSeg', 'durationHint', 'voiceSel', 'storyBtn', 'storyList', 'buildBtn',
      'statusLine', 'stage', 'animCanvas',
      'emptyState', 'banner', 'playBtn', 'timeLabel', 'seek', 'audioBtn',
      'exportBtn', 'progress', 'sceneStrip', 'exportStatus', 'historyList',
      'toast', 'animAudio', 'avatarField', 'avatarPicker'].forEach(function (id) { el[id] = $(id); });
  }

  function api(url, options) {
    var opts = options || {};
    var headers = opts.body ? { 'Content-Type': 'application/json' } : {};
    return fetch(url, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body || null,
      credentials: 'same-origin'
    }).then(function (resp) {
      return resp.json().catch(function () { return null; }).then(function (data) {
        if (!resp.ok) {
          var detail = data && data.detail;
          if (Array.isArray(detail)) detail = detail[0] && detail[0].msg;
          throw new Error(detail || ('请求失败（HTTP ' + resp.status + '）'));
        }
        return data;
      });
    });
  }

  function toast(text, isErr) {
    if (!el.toast) return;
    el.toast.textContent = text;
    el.toast.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      el.toast.className = 'toast';
    }, 3200);
  }

  function banner(text, isErr) {
    if (!el.banner) return;
    if (!text) {
      el.banner.className = 'banner';
      el.banner.textContent = '';
      return;
    }
    el.banner.textContent = text;
    el.banner.className = 'banner show' + (isErr ? ' err' : '');
  }

  function setStatus(text) {
    if (el.statusLine) el.statusLine.textContent = text;
  }

  function fmt(sec) {
    var s = Math.max(0, Number(sec) || 0);
    return s.toFixed(1) + 's';
  }

  function styleLabel(key) {
    var list = (state.status && state.status.styles) || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].key === key) return list[i].label;
    }
    return key || '动画';
  }

  function hasAudio() {
    return !!(state.project && state.project.audioUrl);
  }

  function duration() {
    return state.renderer ? state.renderer.duration : 0;
  }

  /* ---------------- 状态同步 ---------------- */

  function syncText() {
    var n = el.animText.value.length;
    el.charCount.textContent = n + ' / ' + ((state.status && state.status.caps.textMax) || 3000);
  }

  function syncButtons() {
    var busy = !!state.busy;
    var hasProject = !!state.project;
    if (el.storyBtn) {
      el.storyBtn.disabled = busy;
      el.storyBtn.textContent = state.busy === 'story' ? '正在拆分镜…' : '生成分镜';
    }
    if (el.buildBtn) {
      el.buildBtn.hidden = !state.storyboard;
      el.buildBtn.disabled = busy || !state.storyboard;
      el.buildBtn.textContent = state.busy === 'build'
        ? '正在合成配音，请稍候…'
        : '合成配音并生成动画（' + ((state.storyboard && state.storyboard.scenes.length) || 0) + ' 镜）';
    }
    if (el.playBtn) {
      el.playBtn.disabled = !hasProject || state.busy === 'story' || state.busy === 'build' || state.busy === 'export';
      el.playBtn.textContent = state.playing ? '❚❚' : '▶';
    }
    if (el.seek) el.seek.disabled = !hasProject || state.busy === 'export';
    if (el.audioBtn) el.audioBtn.disabled = !hasProject || !hasAudio() || busy;
    if (el.exportBtn) {
      el.exportBtn.disabled = !hasProject || !state.canExport ||
        state.busy === 'story' || state.busy === 'build';
      el.exportBtn.textContent = state.busy === 'export' ? '取消导出' : '导出 MP4';
    }
  }

  function syncAspect() {
    var portrait = state.aspect === '9:16';
    if (el.stage) el.stage.classList.toggle('portrait', portrait);
    Array.prototype.forEach.call(el.aspectSeg.querySelectorAll('button'), function (btn) {
      btn.classList.toggle('on', btn.getAttribute('data-aspect') === state.aspect);
    });
  }

  function syncStyle() {
    Array.prototype.forEach.call(el.styleGrid.querySelectorAll('button'), function (btn) {
      btn.classList.toggle('on', btn.getAttribute('data-style') === state.style);
    });
    syncAvatar();
  }

  /* ---------------- 人物库 ---------------- */

  function avatarList() {
    return (window.TBAnimChars && window.TBAnimChars.avatars) || [];
  }

  function avatarName(id) {
    var list = avatarList();
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === id) return list[i].name;
    }
    return '';
  }

  function renderAvatarPicker() {
    var box = el.avatarPicker;
    var list = avatarList();
    if (!box || !list.length) return;
    box.textContent = '';
    list.forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'avatar' + (item.id === state.avatar ? ' on' : '');
      btn.setAttribute('data-avatar', item.id);
      btn.setAttribute('aria-pressed', item.id === state.avatar ? 'true' : 'false');
      var img = document.createElement('img');
      img.src = item.src;
      img.alt = item.name;
      img.loading = 'lazy';
      var name = document.createElement('span');
      name.textContent = item.name;
      btn.appendChild(img);
      btn.appendChild(name);
      box.appendChild(btn);
    });
  }

  function syncAvatar() {
    if (el.avatarField) el.avatarField.hidden = state.style !== 'story';
    if (!el.avatarPicker) return;
    Array.prototype.forEach.call(
      el.avatarPicker.querySelectorAll('button[data-avatar]'),
      function (btn) {
        var on = btn.getAttribute('data-avatar') === state.avatar;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
  }

  function setAvatar(id) {
    if (!id || id === state.avatar) return;
    state.avatar = id;
    syncAvatar();
    if (!state.project) return;
    // 已经生成过：直接把当前预览换成新人物，导出也会用这个形象。
    state.project.avatar = id;
    stopPlayback();
    state.renderer = window.TBAnimRenderer.create(el.animCanvas, state.project);
    state.renderer.poster();
    updateTimeUI(0);
    syncButtons();
    setStatus('人物已换成「' + avatarName(id) +
      '」。预览已更新，重新合成或导出会用这个形象。');
  }

  function durationLabel(sec) {
    var list = (state.status && state.status.durations) || [];
    for (var i = 0; i < list.length; i += 1) {
      if (Number(list[i].seconds) === Number(sec)) return list[i].label;
    }
    return sec < 60 ? sec + ' 秒' : (sec / 60) + ' 分钟';
  }

  function syncDuration() {
    if (!el.durationSeg) return;
    Array.prototype.forEach.call(
      el.durationSeg.querySelectorAll('button[data-duration]'),
      function (btn) {
        btn.classList.toggle('on',
          Number(btn.getAttribute('data-duration')) === state.targetSec);
      });
    if (el.durationHint) {
      el.durationHint.textContent = state.targetSec >= 60
        ? '目标 ' + durationLabel(state.targetSec) +
          '，会扩充旁白和镜头数；合成时间也更长，请耐心等待。'
        : '按目标时长扩充或压缩旁白，实际以配音为准。';
    }
  }

  function updateTimeUI(t) {
    var d = duration();
    state.time = Math.max(0, Math.min(t, d || 0));
    if (el.timeLabel) el.timeLabel.textContent = fmt(state.time) + ' / ' + fmt(d);
    if (el.seek && d > 0) el.seek.value = Math.round((state.time / d) * 1000);
    var chips = el.sceneStrip ? el.sceneStrip.querySelectorAll('.scene-chip') : [];
    if (state.renderer) {
      for (var i = 0; i < state.renderer.scenes.length; i += 1) {
        var s = state.renderer.scenes[i];
        if (chips[i]) {
          chips[i].classList.toggle('on', state.time >= s.start && state.time < s.end);
        }
      }
    }
  }

  /* ---------------- 分镜列表 ---------------- */

  function clearStoryboard(hint) {
    state.storyboard = null;
    if (el.storyList) el.storyList.textContent = '';
    if (hint) setStatus(hint);
    syncButtons();
  }

  function invalidateForSettings() {
    if (state.syncing) return;
    var had = !!state.storyboard || !!state.project;
    clearStoryboard('');
    resetPreview();
    if (had) setStatus('风格、画幅或时长已切换，请重新生成分镜。');
  }

  /* ---------------- 错题交接 ---------------- */

  var QUIZ_HANDOFF_KEY = 'tb_quiz_animation_brief';
  var KB_HANDOFF_KEY = 'tb_kb_animation_brief';

  function readQuizHandoff() {
    var params = new URLSearchParams(window.location.search);
    var fromQuiz = params.get('from') === 'quiz';
    var fromKb = params.get('from') === 'kb';
    var auto = params.get('auto') === '1';
    var brief = null;
    if (fromQuiz || fromKb) {
      var handoffKey = fromKb ? KB_HANDOFF_KEY : QUIZ_HANDOFF_KEY;
      try {
        var raw = sessionStorage.getItem(handoffKey);
        if (raw) brief = JSON.parse(raw);
      } catch (e) {
        brief = null;
      }
      try { sessionStorage.removeItem(handoffKey); } catch (e) { /* 忽略 */ }
      // 交接只用一次，去掉参数，刷新时不会重复自动生成。
      if (window.history && history.replaceState) {
        var url = new URL(window.location.href);
        url.searchParams.delete('from');
        url.searchParams.delete('auto');
        history.replaceState(null, '', url.toString());
      }
    }
    return { brief: brief, auto: auto && !!brief };
  }

  function applyQuizBrief(brief) {
    if (!brief || typeof brief !== 'object') return false;
    var max = (state.status && state.status.caps && state.status.caps.textMax) || 3000;
    var text = String(brief.text || '').trim();
    if (text.length < 10) return false;
    if (text.length > max) text = text.slice(0, max);

    state.syncing = true;
    state.style = brief.style || 'whiteboard';
    state.aspect = brief.aspect || '16:9';
    state.targetSec = Number(brief.duration) || 60;
    el.animText.value = text;
    syncText();
    syncStyle();
    syncAspect();
    syncDuration();
    state.syncing = false;

    if (el.quizHint) {
      if (brief.source === 'kb') {
        var docTitle = brief.docTitle || '';
        var nodeTitle = brief.nodeTitle || brief.title || '节点';
        el.quizHint.textContent = '已从知识库' +
          (docTitle ? '「' + docTitle + '」' : '') + '节点「' + nodeTitle +
          '」带入讲解稿，默认白板讲解 · 1 分钟。' +
          '可以直接生成，也可以改完再生成。';
      } else {
        el.quizHint.textContent = '已从「' + (brief.title || '错题') + '」第 ' +
          (brief.number || 1) + ' 题带入讲解稿，默认白板讲解 · 1 分钟。' +
          '可以直接生成，也可以改完再生成。';
      }
      el.quizHint.hidden = false;
    }
    setStatus('已带入讲解稿，正在自动生成分镜…');
    return true;
  }

  function autoBuildQuizAnimation() {
    generateStoryboard().then(function (ok) {
      if (!ok) {
        setStatus('分镜没有生成成功，可以点「生成分镜」重试。');
        return false;
      }
      return buildProject().then(function (built) {
        if (built && window.innerWidth <= 980 && el.stage) {
          try {
            el.stage.scrollIntoView({ behavior: 'smooth', block: 'center' });
          } catch (e) { /* 旧浏览器忽略 */ }
        }
        return built;
      });
    });
  }

  function renderStoryboard(board) {
    var list = el.storyList;
    list.textContent = '';
    var scenes = (board && board.scenes) || [];
    scenes.forEach(function (scene, index) {
      var item = document.createElement('div');
      item.className = 'story-item';
      var head = document.createElement('b');
      var title = document.createElement('span');
      title.textContent = '第 ' + (index + 1) + ' 镜 · ' + (scene.caption || '（无字幕）');
      var em = document.createElement('em');
      var tags = [];
      var v = scene.visual || {};
      if (v.kind) tags.push(v.kind);
      if (v.icon) tags.push(v.icon);
      if (v.setting) tags.push(v.setting);
      if (v.character && v.character !== 'none') tags.push(v.character);
      em.textContent = tags.slice(0, 3).join(' · ');
      head.appendChild(title);
      head.appendChild(em);
      var p = document.createElement('p');
      p.textContent = scene.narration || '';
      item.appendChild(head);
      item.appendChild(p);
      if (v.bubble) {
        var small = document.createElement('small');
        small.textContent = '💬 ' + v.bubble;
        item.appendChild(small);
      }
      list.appendChild(item);
    });
  }

  /* ---------------- 预览 ---------------- */

  function clearCanvas() {
    var canvas = el.animCanvas;
    var ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#05060c';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  function resetPreview() {
    stopPlayback();
    state.project = null;
    state.renderer = null;
    state.time = 0;
    state.canExport = !!(state.status && state.status.ffmpegReady) &&
      window.TBAnimExporter.supported(el.animCanvas);
    if (el.animAudio) {
      el.animAudio.pause();
      el.animAudio.removeAttribute('src');
      try { el.animAudio.load(); } catch (e) { /* 忽略 */ }
    }
    if (el.emptyState) el.emptyState.style.display = '';
    clearCanvas();
    if (el.sceneStrip) el.sceneStrip.textContent = '';
    if (el.timeLabel) el.timeLabel.textContent = '0.0s / 0.0s';
    if (el.seek) el.seek.value = 0;
    if (el.exportStatus) el.exportStatus.textContent = '导出会在浏览器里实时录制，期间请保持本页在前台。';
    syncButtons();
  }

  function loadProject(project) {
    state.syncing = true;
    state.project = project;
    state.storyboard = project.storyboard || null;
    state.style = project.style || state.style;
    state.aspect = project.aspect || state.aspect;
    state.avatar = project.avatar || state.avatar;
    if (project.durationTarget) state.targetSec = Number(project.durationTarget);
    syncStyle();
    syncAspect();
    syncDuration();
    if (project.sourceText && el.animText) {
      el.animText.value = project.sourceText;
      syncText();
    }
    if (project.voice != null) {
      state.voice = project.voice;
      var found = false;
      Array.prototype.forEach.call(el.voiceSel.options, function (opt) {
        if (opt.value === project.voice) found = true;
      });
      if (!found) {
        var option = document.createElement('option');
        option.value = project.voice;
        option.textContent = '自定义音色';
        el.voiceSel.appendChild(option);
      }
      el.voiceSel.value = project.voice;
    }
    state.syncing = false;

    state.renderer = window.TBAnimRenderer.create(el.animCanvas, project);
    state.time = 0;
    state.canExport = !!(state.status && state.status.ffmpegReady) &&
      window.TBAnimExporter.supported(el.animCanvas);
    if (el.emptyState) el.emptyState.style.display = 'none';

    if (el.animAudio) {
      if (project.audioUrl) {
        el.animAudio.src = project.audioUrl;
        el.animAudio.currentTime = 0;
      } else {
        el.animAudio.removeAttribute('src');
        try { el.animAudio.load(); } catch (e) { /* 忽略 */ }
      }
    }

    if (el.sceneStrip) {
      el.sceneStrip.textContent = '';
      state.renderer.scenes.forEach(function (scene, i) {
        var chip = document.createElement('button');
        chip.className = 'scene-chip';
        chip.type = 'button';
        var label = (scene.caption || scene.narration || ('第 ' + (i + 1) + ' 镜')).slice(0, 14);
        chip.textContent = (i + 1) + ' · ' + label;
        chip.addEventListener('click', function () { setTime(scene.start + 0.02); });
        el.sceneStrip.appendChild(chip);
      });
    }

    state.renderer.poster();
    var shown = state.renderer;
    if (window.TBAnimChars && window.TBAnimChars.preloadAvatars) {
      window.TBAnimChars.preloadAvatars().then(function () {
        // 立绘加载完再画一次，刚打开页面时第一张海报不会缺人物。
        if (state.renderer === shown) shown.poster();
      });
    }
    updateTimeUI(0);
    renderStoryboard(project.storyboard || project);
    if (project.warning) banner(project.warning + '（仍可预览和导出）');
    else banner('');
    setStatus((project.title || '动画') + ' · ' + styleLabel(project.style) + ' · ' +
      project.aspect + ' · ' + fmt(state.renderer.duration) +
      (project.silent ? ' · 静音' : ''));
    if (state.canExport) {
      el.exportStatus.textContent = '导出会在浏览器里实时录制，期间请保持本页在前台。';
    } else {
      el.exportStatus.textContent = (state.status && state.status.ffmpegHint) ||
        '当前浏览器不支持录制导出，请用 Chrome / Edge 或 Safari 16.4 以上。';
    }
    if (project.videoUrl) showVideoLink(project.videoUrl);
    syncButtons();
  }

  function showVideoLink(url) {
    if (!el.exportStatus) return;
    el.exportStatus.textContent = '已导出：';
    var a = document.createElement('a');
    a.href = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'download=1';
    a.textContent = '下载 MP4';
    el.exportStatus.appendChild(a);
  }

  function stopPlayback() {
    state.playing = false;
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
    if (el.animAudio) el.animAudio.pause();
    if (el.playBtn) el.playBtn.textContent = '▶';
  }

  function tick() {
    if (!state.playing) return;
    var t;
    if (hasAudio() && state.project.audioUrl) {
      t = el.animAudio.currentTime;
    } else {
      t = state.silentBase + (performance.now() - state.silentWall) / 1000;
    }
    var d = duration();
    if (t >= d) {
      if (state.renderer) state.renderer.renderAt(d);
      updateTimeUI(d);
      stopPlayback();
      return;
    }
    state.time = t;
    if (state.renderer) state.renderer.renderAt(t);
    updateTimeUI(t);
    state.raf = requestAnimationFrame(tick);
  }

  function play() {
    if (!state.renderer || state.busy === 'export') return;
    if (state.time >= duration() - 0.03) setTime(0);
    state.playing = true;
    if (el.playBtn) el.playBtn.textContent = '❚❚';
    if (state.project && state.project.audioUrl) {
      try { el.animAudio.currentTime = state.time; } catch (e) { /* 忽略 */ }
      var playPromise = el.animAudio.play();
      if (playPromise && playPromise.catch) {
        playPromise.catch(function () {
          stopPlayback();
          toast('浏览器阻止了自动播放，请再点一次播放。', true);
        });
      }
    } else {
      state.silentBase = state.time;
      state.silentWall = performance.now();
    }
    state.raf = requestAnimationFrame(tick);
    syncButtons();
  }

  function pause() {
    stopPlayback();
    syncButtons();
  }

  function setTime(t) {
    if (!state.renderer) return;
    var d = duration();
    var target = Math.max(0, Math.min(t, d));
    state.time = target;
    if (state.project && state.project.audioUrl) {
      try { el.animAudio.currentTime = target; } catch (e) { /* 忽略 */ }
      if (state.playing && el.animAudio.paused) {
        var p = el.animAudio.play();
        if (p && p.catch) p.catch(function () {});
      }
    } else if (state.playing) {
      state.silentBase = target;
      state.silentWall = performance.now();
    }
    state.renderer.renderAt(target);
    updateTimeUI(target);
  }

  /* ---------------- 动作 ---------------- */

  function generateStoryboard() {
    if (state.busy) return Promise.resolve(false);
    var text = el.animText.value.trim();
    if (text.length < 10) {
      toast('请至少输入 10 个字。', true);
      el.animText.focus();
      return Promise.resolve(false);
    }
    state.busy = 'story';
    banner('');
    setStatus('正在把文字拆成分镜…');
    syncButtons();
    return api('/animation/api/storyboard', {
      method: 'POST',
      body: JSON.stringify({
        text: text, style: state.style, aspect: state.aspect,
        duration: state.targetSec, avatar: state.avatar
      })
    }).then(function (data) {
      state.storyboard = data.storyboard;
      renderStoryboard(data.storyboard);
      if (data.warning) banner(data.warning);
      var count = (data.storyboard.scenes || []).length;
      setStatus('已生成 ' + count + ' 个分镜。确认后合成配音并生成动画。');
      toast(data.fallback ? '已用规则生成分镜，可直接合成。' : '分镜生成完成。');
      return true;
    }).catch(function (err) {
      banner(err.message, true);
      setStatus('分镜生成失败，可以重试或换一段文字。');
      return false;
    }).finally(function () {
      state.busy = '';
      syncButtons();
    });
  }

  function buildProject() {
    if (state.busy || !state.storyboard) return Promise.resolve(false);
    var text = el.animText.value.trim();
    state.busy = 'build';
    banner('');
    setStatus(state.targetSec >= 60
      ? '正在逐镜配音并合成时间轴，较长视频可能需要 1–2 分钟…'
      : '正在逐镜配音并合成时间轴，最多需要半分钟…');
    syncButtons();
    return api('/animation/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        text: text,
        style: state.style,
        aspect: state.aspect,
        duration: state.targetSec,
        voice: state.voice,
        avatar: state.avatar,
        storyboard: state.storyboard
      })
    }).then(function (data) {
      loadProject(data.project);
      if (data.warning) toast(data.warning, true);
      else toast('动画生成完成，可以预览了。');
      refreshHistory();
      return true;
    }).catch(function (err) {
      banner(err.message, true);
      setStatus('生成失败，分镜还在，可以直接重试。');
      return false;
    }).finally(function () {
      state.busy = '';
      syncButtons();
    });
  }

  function exportVideo() {
    if (state.busy === 'export') {
      if (state.exportAbort) state.exportAbort.abort();
      return;
    }
    if (!state.project || !state.renderer) return;
    if (!state.canExport) {
      toast('当前环境不支持导出。', true);
      return;
    }
    stopPlayback();
    setTime(0);
    var controller = new AbortController();
    state.exportAbort = controller;
    state.busy = 'export';
    el.progress.classList.add('show');
    el.progress.querySelector('i').style.width = '0%';
    el.exportStatus.textContent = '正在实时录制画面与配音，请保持本页在前台…';
    syncButtons();

    function onProgress(phase, ratio, t) {
      var pct = Math.round((ratio || 0) * 100);
      el.progress.querySelector('i').style.width = pct + '%';
      if (phase === 'record') {
        el.exportStatus.textContent = '录制中 ' + pct + '%（' + fmt(t || 0) + ' / ' +
          fmt(duration()) + '），请保持本页在前台。';
      } else {
        el.exportStatus.textContent = '上传并转码为 MP4… ' + pct + '%';
      }
    }

    window.TBAnimExporter.exportProject({
      canvas: el.animCanvas,
      renderer: state.renderer,
      audioUrl: state.project.audioUrl || '',
      duration: duration(),
      projectId: state.project.id,
      signal: controller.signal,
      onProgress: onProgress,
      onPhase: function (text) {
        el.exportStatus.textContent = text;
      }
    }).then(function (result) {
      state.project.videoUrl = result.videoUrl;
      el.progress.querySelector('i').style.width = '100%';
      showVideoLink(result.videoUrl);
      if (result.audioError) toast('配音读取失败，已导出无声版。', true);
      else toast('MP4 导出完成。');
      refreshHistory();
    }).catch(function (err) {
      if (controller.signal.aborted) {
        el.exportStatus.textContent = '已取消导出。';
        toast('已取消导出。');
      } else {
        el.exportStatus.textContent = '导出失败：' + err.message;
        toast(err.message || '导出失败。', true);
      }
    }).finally(function () {
      state.busy = '';
      state.exportAbort = null;
      syncButtons();
      setTimeout(function () {
        if (state.busy !== 'export') el.progress.classList.remove('show');
      }, 1400);
    });
  }

  /* ---------------- 历史 ---------------- */

  function refreshHistory() {
    api('/animation/api/projects').then(function (data) {
      renderHistory(data.items || []);
    }).catch(function () {
      if (el.historyList) {
        el.historyList.textContent = '';
        var empty = document.createElement('div');
        empty.className = 'history-empty';
        empty.textContent = '历史加载失败，请刷新页面重试。';
        el.historyList.appendChild(empty);
      }
    });
  }

  function renderHistory(items) {
    var list = el.historyList;
    if (!list) return;
    list.textContent = '';
    if (!items.length) {
      var empty = document.createElement('div');
      empty.className = 'history-empty';
      empty.textContent = '还没有作品。生成第一条动画后会出现在这里。';
      list.appendChild(empty);
      return;
    }
    items.forEach(function (item) {
      var card = document.createElement('div');
      card.className = 'hitem';
      var b = document.createElement('b');
      b.textContent = item.title || '未命名动画';
      var meta = document.createElement('small');
      meta.textContent = styleLabel(item.style) + ' · ' + (item.aspect || '16:9') +
        ' · ' + fmt(item.duration) + (item.silent ? ' · 静音' : '');
      var time = document.createElement('small');
      time.textContent = item.createdAt || '';
      var acts = document.createElement('div');
      acts.className = 'acts';

      var open = document.createElement('button');
      open.type = 'button';
      open.textContent = '打开';
      open.addEventListener('click', function () { openProject(item.id); });

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.textContent = '删除';
      del.addEventListener('click', function () { deleteProject(item); });

      acts.appendChild(open);
      if (item.videoUrl) {
        var dl = document.createElement('button');
        dl.type = 'button';
        dl.textContent = '下载';
        dl.addEventListener('click', function () {
          var a = document.createElement('a');
          a.href = item.videoUrl + (item.videoUrl.indexOf('?') >= 0 ? '&' : '?') + 'download=1';
          a.download = (item.title || '动画') + '.mp4';
          document.body.appendChild(a);
          a.click();
          a.remove();
        });
        acts.appendChild(dl);
      }
      acts.appendChild(del);
      card.appendChild(b);
      card.appendChild(meta);
      card.appendChild(time);
      card.appendChild(acts);
      list.appendChild(card);
    });
  }

  function openProject(id) {
    api('/animation/api/projects/' + encodeURIComponent(id)).then(function (data) {
      loadProject(data.project);
      if (window.history && history.replaceState) {
        var url = new URL(window.location.href);
        url.searchParams.set('r', String(id));
        history.replaceState(null, '', url.toString());
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function (err) {
      toast(err.message || '打开失败。', true);
    });
  }

  function deleteProject(item) {
    if (state.busy === 'export') {
      toast('导出进行中，暂时不能删除。', true);
      return;
    }
    if (!window.confirm('删除「' + (item.title || '这条动画') + '」？文件和记录都会移除。')) {
      return;
    }
    api('/animation/api/projects/' + encodeURIComponent(item.id), { method: 'DELETE' })
      .then(function () {
        if (state.project && state.project.id === item.id) {
          resetPreview();
          clearStoryboard('');
          setStatus('作品已删除，可以继续创作新的动画。');
        }
        toast('已删除。');
        refreshHistory();
      }).catch(function (err) {
        toast(err.message || '删除失败。', true);
      });
  }

  /* ---------------- 初始化 ---------------- */

  function bind() {
    el.animText.addEventListener('input', function () {
      syncText();
      if (el.quizHint) el.quizHint.hidden = true;
      if (state.storyboard) clearStoryboard('文字已修改，请重新生成分镜。');
    });
    el.animText.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        generateStoryboard();
      }
    });
    el.demoBtn.addEventListener('click', function () {
      el.animText.value = DEMO;
      syncText();
      if (el.quizHint) el.quizHint.hidden = true;
      if (state.storyboard) clearStoryboard('已填入示例，请重新生成分镜。');
      el.animText.focus();
    });
    el.styleGrid.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-style]');
      if (!btn || state.busy) return;
      var next = btn.getAttribute('data-style');
      if (!next || next === state.style) return;
      state.style = next;
      syncStyle();
      invalidateForSettings();
    });
    if (el.avatarPicker) {
      el.avatarPicker.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-avatar]');
        if (!btn || state.busy === 'export') return;
        setAvatar(btn.getAttribute('data-avatar'));
      });
    }
    el.aspectSeg.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-aspect]');
      if (!btn || state.busy) return;
      var next = btn.getAttribute('data-aspect');
      if (!next || next === state.aspect) return;
      state.aspect = next;
      syncAspect();
      invalidateForSettings();
    });
    el.durationSeg.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-duration]');
      if (!btn || state.busy) return;
      var next = Number(btn.getAttribute('data-duration'));
      if (!next || next === state.targetSec) return;
      state.targetSec = next;
      syncDuration();
      invalidateForSettings();
      toast('目标时长：' + durationLabel(next) + '，请重新生成分镜。');
    });
    el.voiceSel.addEventListener('change', function () {
      state.voice = el.voiceSel.value || '';
    });
    el.storyBtn.addEventListener('click', generateStoryboard);
    el.buildBtn.addEventListener('click', buildProject);
    el.playBtn.addEventListener('click', function () {
      if (state.playing) pause();
      else play();
    });
    el.seek.addEventListener('input', function () {
      var d = duration();
      if (!d) return;
      setTime((Number(el.seek.value) || 0) / 1000 * d);
    });
    el.audioBtn.addEventListener('click', function () {
      if (!state.project || !state.project.audioUrl) return;
      var a = document.createElement('a');
      a.href = state.project.audioUrl;
      a.download = (state.project.title || '配音') + '.mp3';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
    el.exportBtn.addEventListener('click', exportVideo);
    el.animAudio.addEventListener('ended', function () {
      stopPlayback();
      updateTimeUI(0);
      if (state.renderer) state.renderer.renderAt(duration());
      updateTimeUI(duration());
      syncButtons();
    });
    el.animAudio.addEventListener('loadedmetadata', function () {
      if (state.renderer) state.renderer.renderAt(state.time);
    });
    window.addEventListener('beforeunload', function (e) {
      if (state.busy === 'export') {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  function loadStatus() {
    return api('/animation/api/status').then(function (data) {
      state.status = data;
      var voices = data.voices || [];
      el.voiceSel.textContent = '';
      voices.forEach(function (voice) {
        var opt = document.createElement('option');
        opt.value = voice.key;
        opt.textContent = voice.label + (voice.key && !data.ttsReady ? '（未配置）' : '');
        if (voice.key && !data.ttsReady) opt.disabled = true;
        el.voiceSel.appendChild(opt);
      });
      if (data.ttsReady) {
        var firstVoice = voices.filter(function (v) { return !!v.key; })[0];
        state.voice = firstVoice ? firstVoice.key : '';
      } else {
        state.voice = '';
      }
      el.voiceSel.value = state.voice;
      if (data.caps && data.caps.textMax) el.animText.maxLength = data.caps.textMax;
      syncText();
      state.canExport = !!data.ffmpegReady && window.TBAnimExporter.supported(el.animCanvas);
      if (!data.llmReady) {
        banner(data.llmHint || '大模型未配置，将使用规则分镜。');
      }
      if (!data.ttsReady) {
        setStatus(data.ttsHint || '语音合成未配置，将生成静音动画。');
      }
      if (!data.ffmpegReady) {
        el.exportStatus.textContent = data.ffmpegHint || '服务器缺少 ffmpeg，暂时不能导出 MP4。';
      }
      syncDuration();
      syncButtons();
    }).catch(function (err) {
      state.status = null;
      state.canExport = window.TBAnimExporter.supported(el.animCanvas);
      banner('状态读取失败：' + err.message, true);
      syncButtons();
    });
  }

  function init() {
    cache();
    bind();
    renderAvatarPicker();
    if (window.TBAnimChars && window.TBAnimChars.preloadAvatars) {
      window.TBAnimChars.preloadAvatars();
    }
    syncText();
    syncStyle();
    syncAspect();
    syncDuration();
    syncButtons();
    clearCanvas();
    var handoff = readQuizHandoff();
    loadStatus().then(function () {
      refreshHistory();
      var rid = new URLSearchParams(window.location.search).get('r');
      if (rid) {
        api('/animation/api/projects/' + encodeURIComponent(rid)).then(function (data) {
          loadProject(data.project);
        }).catch(function (err) {
          toast(err.message || '作品不存在或已过期。', true);
        });
        return;
      }
      if (handoff.brief && applyQuizBrief(handoff.brief) && handoff.auto) {
        autoBuildQuizAnimation();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
