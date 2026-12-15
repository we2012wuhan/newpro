/* 动画制作：浏览器端录制（Canvas + WebAudio）并上传转码。 */
(function () {
  'use strict';

  var MIMES = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4'
  ];

  function pickMime() {
    if (typeof window.MediaRecorder === 'undefined') return '';
    for (var i = 0; i < MIMES.length; i += 1) {
      try {
        if (MediaRecorder.isTypeSupported(MIMES[i])) return MIMES[i];
      } catch (e) { /* 忽略 */ }
    }
    return '';
  }

  function extFor(mime) {
    return String(mime || '').indexOf('mp4') >= 0 ? 'mp4' : 'webm';
  }

  function supported(canvas) {
    return !!(window.MediaRecorder && canvas &&
      typeof canvas.captureStream === 'function' && pickMime());
  }

  function decodeAudio(ctx, arrayBuffer) {
    return new Promise(function (resolve, reject) {
      var maybe = ctx.decodeAudioData(arrayBuffer, resolve, reject);
      if (maybe && typeof maybe.then === 'function') {
        maybe.then(resolve).catch(reject);
      }
    });
  }

  function stopTracks(stream) {
    if (!stream) return;
    try {
      stream.getTracks().forEach(function (track) { track.stop(); });
    } catch (e) { /* 忽略 */ }
  }

  function record(opts) {
    // 导出前先把人物立绘加载完，避免录到空白人物。
    var preload = (window.TBAnimChars && window.TBAnimChars.preloadAvatars)
      ? window.TBAnimChars.preloadAvatars() : null;
    if (preload) return preload.then(function () { return recordNow(opts); });
    return recordNow(opts);
  }

  function recordNow(opts) {
    var canvas = opts.canvas;
    var renderer = opts.renderer;
    var duration = Math.max(0.5, Number(opts.duration) || renderer.duration || 3);
    var audioUrl = opts.audioUrl || '';
    var signal = opts.signal;
    var onProgress = opts.onProgress || function () {};

    if (!supported(canvas)) {
      return Promise.reject(new Error(
        '当前浏览器不支持画布录制，请用 Chrome / Edge 或 Safari 16.4 以上。'));
    }

    return new Promise(function (resolve, reject) {
      var mime = pickMime();
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      var ac = null;
      var source = null;
      var stream = null;
      var recorder = null;
      var chunks = [];
      var raf = 0;
      var finished = false;
      var aborted = false;

      function cleanup() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        try { if (source) source.stop(); } catch (e) { /* 已结束 */ }
        source = null;
        try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch (e) { /* 忽略 */ }
        stopTracks(stream);
        stream = null;
        if (ac && ac.state !== 'closed') {
          try { ac.close(); } catch (e) { /* 忽略 */ }
        }
        ac = null;
        document.removeEventListener('visibilitychange', onVisibility);
        if (signal) signal.removeEventListener('abort', onAbort);
      }

      function fail(err) {
        if (finished) return;
        finished = true;
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      }

      function onAbort() {
        aborted = true;
        fail(new Error('已取消导出。'));
      }

      function onVisibility() {
        if (document.visibilityState === 'hidden') {
          fail(new Error('页面切到了后台，录制已停止。请回到前台重新导出。'));
        }
      }

      if (signal) {
        if (signal.aborted) { fail(new Error('已取消导出。')); return; }
        signal.addEventListener('abort', onAbort);
      }
      document.addEventListener('visibilitychange', onVisibility);

      try {
        var videoStream = canvas.captureStream(30);
        var tracks = videoStream.getVideoTracks();
        var audioTracks = [];

        function startRecorder(withAudio) {
          if (withAudio && ac) {
            var dest = ac.createMediaStreamDestination();
            if (opts.audioBuffer) {
              source = ac.createBufferSource();
              source.buffer = opts.audioBuffer;
              source.connect(dest);
            }
            audioTracks = dest.stream.getAudioTracks();
            stream = new MediaStream(tracks.concat(audioTracks));
          } else {
            stream = new MediaStream(tracks);
          }
          var options = {
            videoBitsPerSecond: opts.videoBitsPerSecond || 6000000
          };
          if (mime) options.mimeType = mime;
          if (audioTracks.length) options.audioBitsPerSecond = 128000;
          recorder = new MediaRecorder(stream, options);
          recorder.ondataavailable = function (event) {
            if (event.data && event.data.size > 0) chunks.push(event.data);
          };
          recorder.onerror = function (event) {
            fail((event && event.error) || new Error('浏览器录制失败。'));
          };
          recorder.onstop = function () {
            if (finished) return;
            finished = true;
            var blob = new Blob(chunks, { type: mime || 'video/webm' });
            cleanup();
            if (!blob.size) {
              reject(new Error('录制结果是空的，请重试。'));
              return;
            }
            resolve({
              blob: blob,
              mime: mime || 'video/webm',
              ext: extFor(mime),
              audioError: opts.audioError || ''
            });
          };
          recorder.start(400);

          var startAt;
          if (source && ac) {
            startAt = ac.currentTime + 0.28;
            source.start(startAt);
          } else {
            startAt = null;
          }
          var wall0 = performance.now();
          renderer.renderAt(0);

          function tick() {
            if (finished) return;
            if (aborted) return;
            var t;
            if (ac && startAt != null) {
              t = ac.currentTime - startAt;
            } else {
              t = (performance.now() - wall0) / 1000;
            }
            if (t < 0) t = 0;
            if (t >= duration + 0.16) {
              renderer.renderAt(duration);
              onProgress(1, duration);
              try { recorder.stop(); } catch (e) { fail(e); }
              return;
            }
            renderer.renderAt(Math.min(t, duration));
            onProgress(Math.min(1, t / duration), t);
            raf = requestAnimationFrame(tick);
          }
          raf = requestAnimationFrame(tick);
        }

        if (audioUrl) {
          if (!AudioCtx) {
            startRecorder(false);
            return;
          }
          try { ac = new AudioCtx({ latencyHint: 'interactive' }); }
          catch (e) { ac = new AudioCtx(); }
          var ready = ac.resume ? ac.resume() : Promise.resolve();
          Promise.resolve(ready).catch(function () { /* 忽略 */ }).then(function () {
            return fetch(audioUrl, { credentials: 'same-origin' });
          }).then(function (resp) {
            if (!resp.ok) throw new Error('读取配音失败。');
            return resp.arrayBuffer();
          }).then(function (buf) {
            return decodeAudio(ac, buf);
          }).then(function (buffer) {
            if (finished) return;
            opts.audioBuffer = buffer;
            startRecorder(true);
          }).catch(function (err) {
            if (finished) return;
            /* 音频失败时退化为无声录制，不阻断成片 */
            opts.audioError = err && err.message ? err.message : String(err);
            startRecorder(false);
          });
        } else {
          startRecorder(false);
        }
      } catch (err) {
        fail(err);
      }
    });
  }

  function upload(rid, blob, ext, onProgress, signal) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var done = false;
      function finish(err, data) {
        if (done) return;
        done = true;
        if (signal) signal.removeEventListener('abort', abort);
        if (err) reject(err);
        else resolve(data);
      }
      function abort() {
        try { xhr.abort(); } catch (e) { /* 忽略 */ }
        finish(new Error('已取消上传。'));
      }
      xhr.open('POST', '/animation/api/projects/' + encodeURIComponent(rid) + '/export');
      xhr.responseType = 'json';
      xhr.upload.onprogress = function (event) {
        if (event.lengthComputable && onProgress) {
          onProgress(event.loaded / Math.max(1, event.total));
        }
      };
      xhr.onload = function () {
        var data = xhr.response;
        if (typeof data === 'string') {
          try { data = JSON.parse(data); } catch (e) { data = null; }
        }
        if (xhr.status >= 200 && xhr.status < 300 && data) {
          finish(null, data);
          return;
        }
        var detail = data && data.detail;
        if (Array.isArray(detail)) detail = detail[0] && detail[0].msg;
        finish(new Error(detail || ('转码失败（HTTP ' + xhr.status + '）')));
      };
      xhr.onerror = function () { finish(new Error('上传失败，请检查网络。')); };
      xhr.onabort = function () { finish(new Error('已取消上传。')); };
      if (signal) {
        if (signal.aborted) { abort(); return; }
        signal.addEventListener('abort', abort);
      }
      var fd = new FormData();
      fd.append('file', blob, 'animation.' + (ext || 'webm'));
      xhr.send(fd);
    });
  }

  function exportProject(opts) {
    var onPhase = opts.onPhase || function () {};
    var onProgress = opts.onProgress || function () {};
    return record({
      canvas: opts.canvas,
      renderer: opts.renderer,
      audioUrl: opts.audioUrl,
      duration: opts.duration,
      signal: opts.signal,
      onProgress: function (ratio, t) { onProgress('record', ratio, t); }
    }).then(function (out) {
      onPhase('上传并转码为 MP4…');
      return upload(opts.projectId, out.blob, out.ext, function (ratio) {
        onProgress('upload', ratio);
      }, opts.signal).then(function (result) {
        result.audioError = out.audioError || '';
        return result;
      });
    });
  }

  window.TBAnimExporter = {
    supported: supported,
    pickMime: pickMime,
    record: record,
    upload: upload,
    exportProject: exportProject
  };
})();
