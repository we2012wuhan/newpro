/* ============================================================
   asr.js —— 全站通用的「语音输入」
   ------------------------------------------------------------
   点一下麦克风开始录，再点一下结束；录到的声音转成文字，填进你正在打字的
   那个输入框里（不自动发送 —— 识别错一个字，改比删重打便宜）。

   live: true 的页面是「边说边出字」：不再等整段录完，而是在浏览器里用
   WebAudio 收 16k 前的原始波形，每说完一句（停顿约 0.8 秒）就切出这一小段
   送去识别，文字立刻填进输入框；一口气不停时最多 8 秒切一刀。结束按钮只
   负责把最后半句补上，不用再等整段转写。

   声音在两处加工，都不花钱：
     1. 浏览器录的是 webm/opus（体积小），用 WebAudio 解回原始波形，
        重采样成 16k 单声道，再自己编成 wav —— 语音识别就吃这个格式；
     2. 编好的 wav POST 给本站 /api/asr，由服务端去调火山引擎，Key 不进前端。

   ★ 前置条件：必须是 https 页面（或 127.0.0.1）。http 页面浏览器直接不给麦克风
     （navigator.mediaDevices 是 undefined），这时按钮照样在，点了会告诉你原因。

   用法（哪个工具想要语音输入就挂这个公共件 + 一行 bind）：

       var mic = TBASR.bind(document.getElementById('micBtn'), {
         input: document.getElementById('say'),   // 文字填这儿，也可以不给
         onError: function (msg) { toast(msg); },  // 出错时的唯一出口
         maxSeconds: 60,                           // 保险丝：录太久自动停
         live: true,                               // 边说边出字（不加就是录完再转）
         autoStop: true                            // live 模式下说完一句（停顿）就自动停
       });

   对外 API：

     TBASR.available()   这个环境能不能录（https + 支持 MediaRecorder）
     TBASR.reason()      不能录的原因（人话，可以直接弹给用户）
     TBASR.recording()   正在录吗
     TBASR.busy()        正在转文字吗
     TBASR.bind(btn, o)  把一个按钮变成录音开关，返回同一个小控制器
     TBASR.stop()        停掉并开始转文字（等同再点一下）
     TBASR.cancel()      丢弃这次录音，什么都不发

   按钮上的状态靠 class 表示，页面自己配样式即可：
     .rec  = 正在录（建议红色 + 呼吸动画）    .busy = 正在转文字
   ============================================================ */
(function (global) {
  'use strict';

  var POST_URL = '/api/asr';
  var TARGET_RATE = 16000;          // 语音识别要 16k 单声道
  var MAX_SECONDS = 60;             // 默认保险丝
  var MIN_BYTES = 800;              // 比这还短的录音，基本是没说话
  var MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

  /* 边说边出字的切句参数（秒 / 音量阈值）：
     frame 每 20ms 算一次音量；speechOn 超过它算开口；
     silence 连续安静这么久就认为一句说完；pre/tail 切句时前后各留一点，
     免得把句首句尾的半个字切掉；maxSeg 一口气不停时最长的分段。 */
  var LIVE = {
    tick: 150, frame: 0.02, speechOn: 0.015,
    silence: 0.8, pre: 0.3, tail: 0.2, maxSeg: 8, minSeg: 0.35
  };

  var micBtn = null;
  var stream = null;
  var recorder = null;
  var chunks = [];
  var opts = {};
  var state = 'idle';               // idle | rec | busy
  var timer = 0;
  var startedAt = 0;
  var cancelled = false;            // 这次是被用户取消的，别弹「没录到声音」

  /* 边说边出字（live）用的状态 */
  var liveCtx = null, liveSource = null, liveProc = null, liveSink = null;
  var liveRate = 0;                 // 录音采样率（通常是 44.1k / 48k）
  var liveBuf = null, liveLen = 0;  // 整段原始波形 + 已有采样数
  var liveScan = 0, liveSegStart = -1, liveLastSpeech = 0, liveFloor = 0;
  var liveTimer = 0, liveQueue = [], livePumping = false, liveStopping = false;
  var liveSeq = 0;                  // 每次开录 +1，取消后旧请求的结果直接丢掉
  var liveText = false, liveErrors = 0, liveLastError = '', liveTried = 0;
  var liveWarned = false;           // 识别失败已经在现场提示过，结束时别再弹一遍

  function $el(x) { return typeof x === 'function' ? x() : x; }

  function available() {
    var md = global.navigator && global.navigator.mediaDevices && global.navigator.mediaDevices.getUserMedia;
    var Ctx = global.AudioContext || global.webkitAudioContext;
    return !!(md && global.MediaRecorder && Ctx);
  }

  function reason() {
    if (!global.isSecureContext) {
      return '这个页面不是 https，浏览器不给用麦克风（换成 https 地址，或者本地用 127.0.0.1）';
    }
    if (!global.navigator || !global.navigator.mediaDevices) {
      return '这台设备 / 这个浏览器不支持录音';
    }
    if (!global.MediaRecorder) { return '这个浏览器不支持录音（MediaRecorder）'; }
    if (!(global.AudioContext || global.webkitAudioContext)) { return '这个浏览器不支持音频解码'; }
    return '';
  }

  function pickMime() {
    if (!global.MediaRecorder || !global.MediaRecorder.isTypeSupported) { return ''; }
    for (var i = 0; i < MIMES.length; i++) {
      try { if (global.MediaRecorder.isTypeSupported(MIMES[i])) { return MIMES[i]; } } catch (e) {}
    }
    return '';
  }

  function fire(msg) {
    if (typeof opts.onError === 'function') { opts.onError(msg); }
    else if (global.console && global.console.warn) { try { global.console.warn('[TBASR] ' + msg); } catch (e) {} }
  }

  function paint() {
    if (!micBtn) { return; }
    micBtn.classList.toggle('rec', state === 'rec');
    micBtn.classList.toggle('busy', state === 'busy');
    micBtn.setAttribute('aria-pressed', state === 'rec' ? 'true' : 'false');
    var idleHint = opts.live ? '语音输入（点一下开始，边说边出字）'
      : '语音输入（点一下开始，再点一下结束）';
    micBtn.title = state === 'rec'
      ? (opts.live ? '正在录…说完一句就出字，点一下结束' : '正在录…点一下结束')
      : (state === 'busy' ? '正在转成文字…' : idleHint);
    if (typeof opts.onState === 'function') {
      try { opts.onState(state); } catch (e) {}
    }
  }

  function setState(s) { state = s; paint(); }

  /* ---------- 录音 ---------- */
  function start() {
    var why = reason();
    if (why) { fire(why); return; }
    if (state !== 'idle') { return; }
    if (opts.live) { startLive(); return; }
    global.navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
    }).then(function (s) {
      stream = s;
      chunks = [];
      var mime = pickMime();
      try {
        recorder = mime ? new global.MediaRecorder(s, { mimeType: mime }) : new global.MediaRecorder(s);
      } catch (e) {
        recorder = new global.MediaRecorder(s);
      }
      recorder.ondataavailable = function (e) { if (e.data && e.data.size) { chunks.push(e.data); } };
      recorder.onstop = function () { finish(); };
      recorder.start();
      startedAt = Date.now();
      setState('rec');
      var limit = opts.maxSeconds || MAX_SECONDS;
      timer = global.setInterval(function () {
        if ((Date.now() - startedAt) / 1000 >= limit) { fire('录满 ' + limit + ' 秒了，自动停'); stop(); }
      }, 500);
    })['catch'](function (err) {
      var name = (err && err.name) || '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        fire('麦克风权限被拒绝了：点浏览器地址栏左边那个图标，把麦克风改成「允许」再试');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        fire('没找到麦克风设备，插一个或者检查一下系统设置');
      } else if (name === 'NotReadableError') {
        fire('麦克风被别的程序占着，关掉（会议 / 录音软件）再试');
      } else {
        fire('打不开麦克风：' + (err && err.message ? err.message : name));
      }
      cleanup();
    });
  }

  function cleanup() {
    if (timer) { global.clearInterval(timer); timer = 0; }
    teardownLive();
    if (stream) {
      try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      stream = null;
    }
    recorder = null;
    setState('idle');
  }

  /* 停止录音并开始转文字 */
  function stop() {
    if (state !== 'rec') { return; }
    if (opts.live) { stopLive(); return; }
    if (!recorder) { return; }
    if (timer) { global.clearInterval(timer); timer = 0; }
    try { recorder.stop(); } catch (e) { cleanup(); }
  }

  /* 丢弃这次录音：不算错误，什么提示都不弹 */
  function cancel() {
    if (state !== 'rec') { return; }
    cancelled = true;
    if (opts.live) { cancelLive(); return; }
    try { recorder.stop(); } catch (e) { cleanup(); }
  }

  /* ---------- 边说边出字（live） ---------- */
  function micErrorText(err) {
    var name = (err && err.name) || '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return '麦克风权限被拒绝了：点浏览器地址栏左边那个图标，把麦克风改成「允许」再试';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return '没找到麦克风设备，插一个或者检查一下系统设置';
    }
    if (name === 'NotReadableError') {
      return '麦克风被别的程序占着，关掉（会议 / 录音软件）再试';
    }
    return '打不开麦克风：' + (err && err.message ? err.message : name);
  }

  function resetLive() {
    liveBuffers();
    liveText = false;
    liveErrors = 0;
    liveLastError = '';
    liveTried = 0;
    liveWarned = false;
  }

  function liveBuffers() {
    liveRate = 0;
    liveBuf = null;
    liveLen = liveScan = 0;
    liveSegStart = -1;
    liveLastSpeech = 0;
    liveFloor = 0;
    liveQueue = [];
    livePumping = false;
    liveStopping = false;
  }

  /* 关掉采集链路（波形、麦克风、音频上下文），但不碰待识别队列 */
  function teardownLive() {
    if (liveTimer) { global.clearInterval(liveTimer); liveTimer = 0; }
    if (liveProc) {
      try { liveProc.onaudioprocess = null; liveProc.disconnect(); } catch (e) {}
      liveProc = null;
    }
    if (liveSource) { try { liveSource.disconnect(); } catch (e) {} liveSource = null; }
    if (liveSink) { try { liveSink.disconnect(); } catch (e) {} liveSink = null; }
    if (liveCtx) { try { liveCtx.close(); } catch (e) {} liveCtx = null; }
    if (stream) {
      try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      stream = null;
    }
    liveRate = 0;
    liveBuf = null;
    liveLen = liveScan = 0;
    liveSegStart = -1;
    liveLastSpeech = 0;
    liveFloor = 0;
  }

  function startLive() {
    var Ctx = global.AudioContext || global.webkitAudioContext;
    if (!Ctx) { fire('这个浏览器不支持音频处理，换个浏览器试试'); return; }
    var ctx;
    try { ctx = new Ctx(); } catch (e) {
      fire('打不开音频处理：' + (e && e.message ? e.message : e));
      return;
    }
    try { if (ctx.resume) { ctx.resume(); } } catch (e) {}
    var token = ++liveSeq;
    cancelled = false;
    resetLive();
    global.navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
    }).then(function (s) {
      if (token !== liveSeq) {
        try { s.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
        try { ctx.close(); } catch (e) {}
        return;
      }
      stream = s;
      liveCtx = ctx;
      liveRate = ctx.sampleRate || 48000;
      liveBuf = new Float32Array(Math.round(liveRate * 10));
      liveSource = ctx.createMediaStreamSource(s);
      liveProc = ctx.createScriptProcessor(4096, 1, 1);
      liveProc.onaudioprocess = function (ev) {
        liveAppend(new Float32Array(ev.inputBuffer.getChannelData(0)));
      };
      liveSink = ctx.createGain();
      liveSink.gain.value = 0;                    // 只借它让处理节点跑起来，别把麦克风放出来
      liveSource.connect(liveProc);
      liveProc.connect(liveSink);
      liveSink.connect(ctx.destination);
      liveTimer = global.setInterval(liveTick, LIVE.tick);
      startedAt = Date.now();
      setState('rec');
      var limit = opts.maxSeconds || MAX_SECONDS;
      timer = global.setInterval(function () {
        if ((Date.now() - startedAt) / 1000 >= limit) {
          fire('录满 ' + limit + ' 秒了，自动停');
          stop();
        }
      }, 500);
    })['catch'](function (err) {
      if (token !== liveSeq) { return; }
      try { ctx.close(); } catch (e) {}
      fire(micErrorText(err));
      cleanup();
    });
  }

  function liveAppend(data) {
    if (!liveBuf) { return; }
    var need = liveLen + data.length;
    if (need > liveBuf.length) {
      var next = new Float32Array(Math.max(liveBuf.length * 2, need));
      next.set(liveBuf.subarray(0, liveLen));
      liveBuf = next;
    }
    liveBuf.set(data, liveLen);
    liveLen = need;
  }

  function liveRms(from, to) {
    var sum = 0;
    for (var i = from; i < to; i++) {
      var v = liveBuf[i];
      sum += v * v;
    }
    return Math.sqrt(sum / Math.max(1, to - from));
  }

  /* 每 150ms 扫一遍新进来的波形：开口就记下起点，静下来就切一句出去 */
  function liveTick() {
    if (!liveRate || !liveBuf) { return; }
    var step = Math.max(1, Math.round(liveRate * LIVE.frame));
    var pre = Math.round(liveRate * LIVE.pre);
    var tail = Math.round(liveRate * LIVE.tail);
    var quiet = Math.round(liveRate * LIVE.silence);
    var cap = Math.round(liveRate * LIVE.maxSeg);
    while (liveLen - liveScan >= step) {
      var start = liveScan;
      var end = start + step;
      liveScan = end;
      if (liveRms(start, end) >= LIVE.speechOn) {
        if (liveSegStart < 0) {
          liveSegStart = Math.max(liveFloor, Math.max(0, start - pre));
        }
        liveLastSpeech = end;
      } else if (liveSegStart >= 0 && end - liveLastSpeech >= quiet) {
        var done = liveCut(liveSegStart, Math.min(liveLen, liveLastSpeech + tail));
        liveSegStart = -1;
        if (done && opts.autoStop) { stop(); return; }
      }
      if (liveSegStart >= 0 && liveScan - liveSegStart >= cap) {
        // 一口气说太久，在最近 1.5 秒里找最安静的一点切，少把一个词切两半；
        // 切完把扫描指针退回切口，后半句下一轮继续收。
        var cut = liveQuietCut(liveSegStart + Math.round(cap * 0.5), liveScan);
        liveCut(liveSegStart, cut);
        liveSegStart = -1;
        liveScan = Math.max(liveFloor, cut);
        break;
      }
    }
  }

  function liveQuietCut(from, to) {
    var step = Math.max(1, Math.round(liveRate * LIVE.frame));
    var start = Math.max(from, to - Math.round(liveRate * 1.5));
    var best = to, bestRms = Infinity;
    for (var i = start; i + step <= to; i += step) {
      var r = liveRms(i, i + step);
      if (r < bestRms) { bestRms = r; best = i + step; }
    }
    return best;
  }

  function liveCut(from, to) {
    if (!liveRate || to <= from) { return false; }
    if (to - from < liveRate * LIVE.minSeg) {
      if (to > liveFloor) { liveFloor = to; }
      return false;
    }
    var seg = new Float32Array(to - from);
    seg.set(liveBuf.subarray(from, to));
    liveFloor = to;
    liveTried += 1;
    liveQueue.push(resampleLive(seg, liveRate));
    pumpLive();
    return true;
  }

  /* OfflineAudioContext 不可用时的兜底：线性插值重采样到 16k（识别接口按 16k 收） */
  function resampleLinear(samples, rate) {
    if (!rate || Math.abs(rate - TARGET_RATE) < 1) { return samples; }
    var n = Math.max(1, Math.round(samples.length * TARGET_RATE / rate));
    var out = new Float32Array(n);
    var ratio = rate / TARGET_RATE;
    for (var i = 0; i < n; i++) {
      var pos = i * ratio;
      var i0 = Math.floor(pos);
      var frac = pos - i0;
      var a = samples[i0] || 0;
      var b = samples[Math.min(samples.length - 1, i0 + 1)] || 0;
      out[i] = a + (b - a) * frac;
    }
    return out;
  }

  function resampleLive(samples, rate) {
    var Off = global.OfflineAudioContext || global.webkitOfflineAudioContext;
    if (!Off) { return Promise.resolve(encodeWav(resampleLinear(samples, rate), TARGET_RATE)); }
    var frames = Math.max(1, Math.ceil(samples.length * TARGET_RATE / rate));
    var off;
    try { off = new Off(1, frames, TARGET_RATE); } catch (e) {
      return Promise.resolve(encodeWav(resampleLinear(samples, rate), TARGET_RATE));
    }
    var buf = off.createBuffer(1, samples.length, rate);
    try { buf.copyToChannel(samples, 0); } catch (e) { buf.getChannelData(0).set(samples); }
    var src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start(0);
    return new Promise(function (resolve, reject) {
      off.oncomplete = function (ev) {
        try { resolve(encodeWav(ev.renderedBuffer.getChannelData(0), TARGET_RATE)); }
        catch (err) { reject(err); }
      };
      try { off.startRendering(); } catch (err) { reject(err); }
    });
  }

  /* 一句一句按顺序识别，识别完立刻填字，不打断正在录的采集 */
  function pumpLive() {
    if (livePumping) { return; }
    if (!liveQueue.length) { maybeLiveDone(); return; }
    var token = liveSeq;
    livePumping = true;
    Promise.resolve(liveQueue.shift()).then(function (wav) {
      return send(wav);
    }).then(function (info) {
      if (token !== liveSeq) { return; }
      livePumping = false;
      var text = (info && info.text ? String(info.text) : '').trim();
      if (text) {
        liveText = true;
        if (typeof opts.onText === 'function') {
          try { opts.onText(text, info); } catch (e) {}
        } else {
          insert(text);
        }
      }
      pumpLive();
    })['catch'](function (err) {
      if (token !== liveSeq) { return; }
      livePumping = false;
      liveErrors += 1;
      liveLastError = (err && err.message) ? err.message : '语音识别失败了';
      if (!liveWarned) {                           // 边说边录时也要让人知道没认出字
        liveWarned = true;
        fire(liveLastError);
      }
      pumpLive();                                  // 这一句失败，下一句照样认
    });
  }

  function maybeLiveDone() {
    if (!liveStopping || livePumping || liveQueue.length) { return; }
    var got = liveText, errors = liveErrors, lastError = liveLastError;
    var tried = liveTried, warned = liveWarned;
    teardownLive();
    resetLive();
    setState('idle');
    if (got) { return; }
    if (errors) {
      if (!warned) { fire(lastError || '语音识别失败了'); }
      return;
    }
    if (!tried) { fire('没录到声音，凑近一点再说一遍'); return; }
    fire('这段没听出字来，再说一遍试试');
  }

  function stopLive() {
    if (state !== 'rec' || !liveCtx) { return; }
    if (timer) { global.clearInterval(timer); timer = 0; }
    if (liveTimer) { global.clearInterval(liveTimer); liveTimer = 0; }
    if (liveSegStart >= 0) {                       // 把最后没等到停顿的半句补上
      liveCut(liveSegStart, liveLen);
      liveSegStart = -1;
    } else if (!liveTried && liveLen >= liveRate * LIVE.minSeg) {
      liveCut(0, liveLen);                         // 太短、还没切成句：整段送一次
    }
    teardownLive();                                // 采集先停，队列继续认
    setState('busy');
    liveStopping = true;
    pumpLive();
  }

  function cancelLive() {
    liveSeq += 1;                                  // 旧请求回来的结果全部丢掉
    teardownLive();
    resetLive();
    setState('idle');
  }

  function finish() {
    if (cancelled) {                  // 用户取消了，静悄悄收场
      cancelled = false;
      chunks = [];
      cleanup();
      return;
    }
    var blob = new Blob(chunks, { type: (chunks[0] && chunks[0].type) || 'audio/webm' });
    chunks = [];
    if (stream) { try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} stream = null; }
    recorder = null;
    if (timer) { global.clearInterval(timer); timer = 0; }

    if (!blob.size || blob.size < MIN_BYTES) {
      setState('idle');
      fire('没录到声音，凑近一点再说一遍');
      return;
    }
    setState('busy');
    toWav(blob).then(function (wav) {
      return send(wav);
    }).then(function (info) {
      setState('idle');
      var text = (info && info.text ? String(info.text) : '').trim();
      if (!text) { fire('这段没听出字来，再说一遍试试'); return; }
      if (typeof opts.onText === 'function') { opts.onText(text, info); return; }
      insert(text);
    })['catch'](function (err) {
      setState('idle');
      fire((err && err.message) ? err.message : '语音输入失败了');
    });
  }

  /* ---------- webm/opus -> 16k 单声道 wav ---------- */
  function toWav(blob) {
    var Ctx = global.AudioContext || global.webkitAudioContext;
    return blob.arrayBuffer().then(function (buf) {
      var ctx = new Ctx();
      return new Promise(function (resolve, reject) {
        ctx.decodeAudioData(buf, function (decoded) { resolve(decoded); },
                            function () { reject(new Error('这段录音解不开，再说一遍试试')); });
      }).then(function (decoded) {
        var frames = Math.max(1, Math.ceil(decoded.duration * TARGET_RATE));
        var Off = global.OfflineAudioContext || global.webkitOfflineAudioContext;
        if (!Off) { return encodeWav(mixdown(decoded), decoded.sampleRate); }
        var off = new Off(1, frames, TARGET_RATE);
        var src = off.createBufferSource();
        src.buffer = decoded;
        src.connect(off.destination);
        src.start(0);
        return new Promise(function (resolve, reject) {
          off.oncomplete = function (e) { resolve(e.renderedBuffer); };
          try { off.startRendering(); } catch (err) { reject(err); }
        }).then(function (rendered) {
          return encodeWav(rendered.getChannelData(0), TARGET_RATE);
        });
      }).then(function (wav) {
        try { ctx.close(); } catch (e) {}
        return wav;
      });
    });
  }

  function mixdown(audio) {
    var n = audio.length;
    var out = new Float32Array(n);
    for (var c = 0; c < audio.numberOfChannels; c++) {
      var data = audio.getChannelData(c);
      for (var i = 0; i < n; i++) { out[i] += data[i] / audio.numberOfChannels; }
    }
    return out;
  }

  function encodeWav(samples, rate) {
    var bytes = samples.length * 2;
    var buf = new ArrayBuffer(44 + bytes);
    var v = new DataView(buf);
    function str(off, s) { for (var i = 0; i < s.length; i++) { v.setUint8(off + i, s.charCodeAt(i)); } }
    str(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);                 // PCM
    v.setUint16(22, 1, true);                 // 单声道
    v.setUint32(24, rate, true);
    v.setUint32(28, rate * 2, true);          // 每秒字节数
    v.setUint16(32, 2, true);                 // 每个采样 2 字节
    v.setUint16(34, 16, true);                // 位深
    str(36, 'data'); v.setUint32(40, bytes, true);
    var o = 44;
    for (var i = 0; i < samples.length; i++) {
      var s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      o += 2;
    }
    return new Blob([v], { type: 'audio/wav' });
  }

  /* ---------- 发给服务端 ---------- */
  function send(wav) {
    return global.fetch(POST_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav' },
      credentials: 'same-origin',
      body: wav
    }).then(function (r) {
      return r.json()['catch'](function () { return {}; }).then(function (d) {
        if (!r.ok) { throw new Error((d && d.message) || ('语音识别接口返回 ' + r.status)); }
        if (!d || d.ok === false) { throw new Error((d && d.message) || '语音识别失败了'); }
        return d;
      });
    }, function () {
      throw new Error('传不上去，检查一下网络');
    });
  }

  /* ---------- 把文字填进输入框 ---------- */
  function insert(text) {
    var el = $el(opts.input);
    if (!el) { return; }
    var cur = el.value || '';
    var sep = '';
    if (cur && !/[\s，。！？、,.!?；;：:]$/.test(cur)) { sep = '，'; }
    el.value = cur + sep + text;
    try { el.dispatchEvent(new global.Event('input', { bubbles: true })); } catch (e) {}
    try { el.focus(); } catch (e) {}
    try { el.selectionStart = el.selectionEnd = el.value.length; } catch (e) {}
  }

  /* ---------- 对外 ---------- */
  function bind(btn, o) {
    if (!btn) { return null; }
    micBtn = btn;
    opts = o || {};
    // 一个页面可能挂多个麦克风（比如全站语音切换 + 页面自己的输入框）。
    // 点哪个就把 opts 切到哪个，别让后绑定的按钮改掉前一个按钮的回调。
    btn._tbAsrOpts = o || {};
    btn.onclick = function () {
      micBtn = btn;
      opts = btn._tbAsrOpts || {};
      paint();
      if (state === 'rec') { stop(); return; }
      if (state === 'idle') { start(); }
    };
    btn.onkeydown = function (e) {
      if (e.key === 'Escape' && state === 'rec') { e.preventDefault(); cancel(); }
    };
    paint();
    return { stop: stop, cancel: cancel, recording: recording, busy: busy };
  }

  function recording() { return state === 'rec'; }
  function busy() { return state === 'busy'; }

  global.TBASR = {
    available: available,
    reason: reason,
    recording: recording,
    busy: busy,
    bind: bind,
    stop: stop,
    cancel: cancel
  };
})(window);