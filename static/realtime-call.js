/* 实时语音通话内核：/voice-chat 整页与知识库「豆包聊天」弹窗共用。
   负责：麦克风 16k 采集 → /ws/voice、24k PCM 排队播放、字幕文本回调、锁屏媒体卡片、
   切后台恢复麦克风、离开页面自动挂断。界面相关（圆球、字幕框、按钮）由调用方维护。
   用法：var ctl = window.TBRealtime.create({ scene, voice, sceneName, texts, onState, onActive, onMe, onAi, onReset });
        ctl.start(); ctl.hangup(); ctl.interrupt(); ctl.isActive(); */
(function () {
  'use strict';
  if (window.TBRealtime && window.TBRealtime.create) { return; }

  /* 模型说话时是否允许「开口就打断」。默认关掉：手机扬声器的声音会被麦克风收回来，
     单帧过阈值就 response.cancel，会把回话切一半。要恢复打断改成 true（会要求连续 3 帧）。 */
  var BARGE_IN = false;

  /* ---------- 上行：麦克风 → 16k 单声道 PCM，40ms 一包 ---------- */
  var WORKLET = [
    'class Cap extends AudioWorkletProcessor {',
    '  constructor(){ super(); this.ratio=sampleRate/16000; this.pos=0; this.out=[]; }',
    '  process(inputs){',
    '    const ch = inputs[0] && inputs[0][0];',
    '    if(!ch) return true;',
    '    for(let i=0;i<ch.length;i++){ this.pos += 1; if(this.pos >= this.ratio){ this.pos -= this.ratio;',
    '      let v = ch[i]; v = Math.max(-1, Math.min(1, v)); this.out.push(v); } }',
    '    while(this.out.length >= 640){',
    '      const chunk = this.out.splice(0, 640); const buf = new Int16Array(640);',
    '      for(let i=0;i<640;i++){ buf[i] = chunk[i] < 0 ? chunk[i]*0x8000 : chunk[i]*0x7FFF; }',
    '      this.port.postMessage(buf.buffer, [buf.buffer]);',
    '    }',
    '    return true;',
    '  }',
    '}',
    'registerProcessor("cap", Cap);'
  ].join('\n');

  var DEFAULTS = {
    connecting: '正在连…',
    live: '在听你说…',
    speaking: '它正在说…',
    hungup: '已挂断',
    broken: '连接断了，点一下重连',
    connErr: '连接出错',
    errorPrefix: '出错：',
    micTitle: '拿不到麦克风：',
    noMic: '这个浏览器不给麦克风（必须 https 打开）',
    rearmTitle: '回来后拿不到麦克风（',
    rearmTail: '），点「挂断」重开',
    mediaTitle: '实时语音对话',
    mediaArtist: '我的工具箱'
  };

  function pickText(data) {
    if (!data) { return ''; }
    var s = String(data);
    try {
      var o = JSON.parse(s);
      return String(o.text || o.content || o.message || (o.data && o.data.text) || '');
    } catch (e) { return s.length > 400 ? s.slice(0, 400) + '…' : s; }
  }

  function create(opts) {
    opts = opts || {};
    var T = {};
    var k;
    for (k in DEFAULTS) { if (DEFAULTS.hasOwnProperty(k)) { T[k] = DEFAULTS[k]; } }
    if (opts.texts) {
      for (k in opts.texts) {
        if (opts.texts.hasOwnProperty(k) && opts.texts[k] != null) { T[k] = opts.texts[k]; }
      }
    }
    var mediaTitle = opts.mediaTitle || T.mediaTitle;
    var mediaArtist = opts.mediaArtist || T.mediaArtist;

    var ws = null, mic = null, capCtx = null, worklet = null, srcNode = null;
    var playCtx = null, playAt = 0, live = false, hungUp = false;
    var lastMe = '', lastAi = '', lastCut = 0, lastLoud = 0;
    var loudHits = 0, speakSince = 0;
    /* active 从用户点「开始」那一刻就是 true（含正在拿麦克风/连接中），挂断或异常后回 false。 */
    var active = false;
    /* seq 用来作废挂断后仍在等待的异步启动流程（getUserMedia / addModule）。 */
    var seq = 0;

    function emitState(s, text) {
      if (opts.onState) { opts.onState(s, text || ''); }
    }
    function emitActive(on) {
      if (opts.onActive) { opts.onActive(!!on); }
    }
    function optionVal(v) {
      if (typeof v === 'function') {
        try { return String(v() || ''); } catch (e) { return ''; }
      }
      return v == null ? '' : String(v);
    }
    function talking() { return !!playCtx && playAt > playCtx.currentTime + 0.05; }

    async function startMic(mySeq) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error(T.noMic);
      }
      var stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
      });
      mic = stream;
      if (mySeq !== seq) { stopMic(); return false; }
      var ctx;
      try {
        ctx = new (window.AudioContext || window.webkitAudioContext)();
      } catch (e) {
        stopMic();
        throw e;
      }
      capCtx = ctx;
      var url = '';
      try {
        url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        url = '';
        if (mySeq !== seq) { stopMic(); return false; }
        srcNode = ctx.createMediaStreamSource(stream);
        worklet = new AudioWorkletNode(ctx, 'cap');
        worklet.port.onmessage = function (ev) {
          /* 顺手量这包的能量：用来驱动圆球动画，也为将来恢复「开口打断」留钩子 */
          var b = new Int16Array(ev.data), peak = 0;
          for (var i = 0; i < b.length; i += 4) {
            var v = b[i] < 0 ? -b[i] : b[i];
            if (v > peak) { peak = v; }
          }
          if (peak > 1400) { lastLoud = Date.now(); }
          document.body.classList.toggle('mic-loud', Date.now() - lastLoud < 320);
          if (BARGE_IN && peak > 2400 && talking() && Date.now() - speakSince > 300) {
            loudHits += 1;
            if (loudHits >= 3) {
              loudHits = 0;
              var now = Date.now();
              if (now - lastCut > 900) { lastCut = now; interrupt(); }
            }
          } else if (Date.now() - lastLoud > 200) {
            loudHits = 0;
          }
          if (live && ws && ws.readyState === 1) { ws.send(ev.data); }
        };
        srcNode.connect(worklet);
        return true;
      } catch (e) {
        if (url) { try { URL.revokeObjectURL(url); } catch (e2) { /* 忽略 */ } }
        stopMic();
        throw e;
      }
    }

    function stopMic() {
      if (worklet) {
        try { worklet.port.onmessage = null; } catch (e) { /* 忽略 */ }
        try { worklet.disconnect(); } catch (e) { /* 忽略 */ }
        worklet = null;
      }
      if (srcNode) { try { srcNode.disconnect(); } catch (e) { /* 忽略 */ } srcNode = null; }
      if (capCtx) { try { capCtx.close(); } catch (e) { /* 忽略 */ } capCtx = null; }
      if (mic) {
        try { mic.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* 忽略 */ }
        mic = null;
      }
      document.body.classList.remove('mic-loud');
    }

    /* ---------- 下行：PCM(24k) → 排队播放；能被打断 ---------- */
    function play(pcm) {
      if (!playCtx) {
        try {
          playCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
        } catch (e) {
          playCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
      }
      var i16 = new Int16Array(pcm), f32 = new Float32Array(i16.length);
      for (var i = 0; i < i16.length; i++) { f32[i] = i16[i] / 0x8000; }
      var buf = playCtx.createBuffer(1, f32.length, 24000);
      buf.copyToChannel(f32, 0);
      var node = playCtx.createBufferSource();
      var owner = playCtx;
      node.buffer = buf; node.connect(playCtx.destination);
      var now = playCtx.currentTime;
      if (playAt < now) { playAt = now; }
      node.start(playAt);
      playAt += buf.duration;
      emitState('speaking', T.speaking);
      node.onended = function () {
        if (playCtx === owner && playCtx.currentTime >= playAt - 0.05) {
          emitState('live', T.live);
        }
      };
    }
    function stopPlayback() {
      playAt = 0;
      if (playCtx) { try { playCtx.close(); } catch (e) { /* 忽略 */ } playCtx = null; }
    }

    /* ---------- 事件 ---------- */
    function onEvent(m) {
      if (!m || typeof m !== 'object') { return; }
      if (m.type === 'error') {
        var emsg = m.message || '';
        hangup(true);
        emitState('idle', T.errorPrefix + emsg);
        return;
      }
      if (m.type === 'closed') {
        var cmsg = m.message || T.hungup;
        hangup(true);
        emitState('idle', cmsg);
        return;
      }
      var name = m.name, text = pickText(m.data);
      if (name === 'asr_text' && text) {
        lastMe = text;
        if (opts.onMe) { opts.onMe(text); }
      } else if (name === 'asr_ended' && lastMe) {
        if (opts.onMe) { opts.onMe(lastMe); }
      } else if (name === 'chat_text' && text) {
        lastAi = text;
        if (opts.onAi) { opts.onAi(text); }
      } else if (name === 'tts_started') {
        speakSince = Date.now();
        emitState('speaking', T.speaking);
      } else if (name === 'tts_ended' || name === 'response_done') {
        emitState('live', T.live);
      } else if (name === 'session_started') {
        emitState('live', T.live);
      }
    }

    function teardown() {
      live = false;
      hungUp = false;
      mediaOn(false);
      /* 挂断后把上一轮的字幕清干净，不然下一轮会混在一起 */
      lastMe = ''; lastAi = '';
      lastLoud = 0; loudHits = 0; speakSince = 0; lastCut = 0;
      if (opts.onReset) { opts.onReset(); }
      stopMic();
      stopPlayback();
      document.body.classList.remove('mic-loud');
    }

    function finish() {
      teardown();
      if (active) {
        active = false;
        emitActive(false);
      }
    }

    /* ---------- 连接 / 打断 / 挂断 ---------- */
    function start(sceneOverride, voiceOverride) {
      if (active) { return false; }
      seq += 1;
      var mySeq = seq;
      active = true;
      hungUp = false;
      emitActive(true);
      emitState('idle', T.connecting);
      var scenario = sceneOverride != null ? sceneOverride : optionVal(opts.scene);
      var voice = voiceOverride != null ? voiceOverride : optionVal(opts.voice);

      (async function () {
        try { await startMic(mySeq); }
        catch (e) {
          if (mySeq !== seq) { return; }
          finish();
          emitState('idle', T.micTitle + (e && e.message ? e.message : e));
          return;
        }
        if (mySeq !== seq) { return; }
        var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
        var sock;
        try {
          sock = new WebSocket(proto + location.host + '/ws/voice');
        } catch (e) {
          if (mySeq !== seq) { return; }
          finish();
          emitState('idle', T.connErr);
          return;
        }
        ws = sock;
        sock.binaryType = 'arraybuffer';
        sock.onopen = function () {
          if (ws !== sock) { return; }
          try {
            sock.send(JSON.stringify({ cmd: 'start', scenario: scenario, voice: voice }));
          } catch (e) { /* 忽略 */ }
          live = true;
          mediaOn(true);
        };
        sock.onmessage = function (ev) {
          if (ws !== sock) { return; }
          if (typeof ev.data === 'string') {
            try { onEvent(JSON.parse(ev.data)); } catch (e) { /* 忽略 */ }
          } else {
            try { play(ev.data); } catch (e) { /* 忽略 */ }
          }
        };
        sock.onclose = function () {
          if (ws !== sock) { return; }
          ws = null;
          if (!hungUp) { emitState('idle', T.broken); }
          finish();
        };
        sock.onerror = function () {
          if (ws !== sock) { return; }
          emitState('idle', T.connErr);
        };
      })();
      return true;
    }

    function hangup(remote) {
      if (!active && !ws) { return; }
      seq += 1;
      var sock = ws;
      ws = null;
      hungUp = true;
      try {
        if (sock && sock.readyState === 1) { sock.send(JSON.stringify({ cmd: 'hangup' })); }
      } catch (e) { /* 忽略 */ }
      try { if (sock) { sock.close(); } } catch (e) { /* 忽略 */ }
      finish();
      if (!remote) { emitState('idle', T.hungup); }
    }

    function interrupt() {
      if (!active) { return; }
      stopPlayback();
      try {
        if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ cmd: 'interrupt' })); }
      } catch (e) { /* 忽略 */ }
      emitState('live', T.live);
    }

    /* 锁屏 / 后台：给系统挂一张媒体卡片，音频还在放就不容易被系统冻住 */
    function mediaOn(on) {
      if (!navigator.mediaSession) { return; }
      try {
        if (!on) {
          navigator.mediaSession.playbackState = 'none';
          navigator.mediaSession.metadata = null;
          navigator.mediaSession.setActionHandler('play', null);
          navigator.mediaSession.setActionHandler('pause', null);
          navigator.mediaSession.setActionHandler('stop', null);
          return;
        }
        var album = '';
        if (opts.sceneName) {
          try { album = String(opts.sceneName() || ''); } catch (e) { album = ''; }
        }
        if (window.MediaMetadata) {
          navigator.mediaSession.metadata = new window.MediaMetadata({
            title: mediaTitle, artist: mediaArtist, album: album || '语音'
          });
        }
        navigator.mediaSession.playbackState = 'playing';
        navigator.mediaSession.setActionHandler('play', null);
        navigator.mediaSession.setActionHandler('pause', function () { hangup(false); });
        navigator.mediaSession.setActionHandler('stop', function () { hangup(false); });
      } catch (e) { /* 忽略 */ }
    }

    /* 切后台再回来：安卓可能把麦克风掐了，静默接一条新的采集链，会话本身不重开 */
    async function rearmMic() {
      if (!active || !ws || ws.readyState !== 1) { return; }
      var tracks = mic ? mic.getAudioTracks() : [], alive = false;
      for (var i = 0; i < tracks.length; i++) {
        if (tracks[i].readyState === 'live') { alive = true; }
      }
      if (alive) { return; }
      var mySeq = seq;
      stopMic();
      try {
        await startMic(mySeq);
        if (mySeq === seq) { emitState('live', T.live); }
      } catch (e) {
        if (mySeq === seq) {
          emitState('idle', T.rearmTitle + (e && e.message ? e.message : e) + T.rearmTail);
        }
      }
    }

    function onVisibility() {
      if (document.hidden) { return; }
      try { if (capCtx && capCtx.state === 'suspended') { capCtx.resume(); } } catch (e) { /* 忽略 */ }
      try { if (playCtx && playCtx.state === 'suspended') { playCtx.resume(); } } catch (e) { /* 忽略 */ }
      rearmMic();
    }
    function onPageHide(e) {
      /* 进 bfcache（切后台被缓存）不算离开；真关页面、真跳走才挂断，别白扣钱 */
      if (e && e.persisted) { return; }
      if (active || ws) { hangup(false); }
    }
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);

    return {
      start: start,
      hangup: function (remote) { hangup(!!remote); },
      interrupt: interrupt,
      isActive: function () { return active; }
    };
  }

  window.TBRealtime = { create: create };
})();
