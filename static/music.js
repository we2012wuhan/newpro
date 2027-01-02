/* 网易云音乐 /music
   搜索 / 我的歌单 / 歌词 / 底部播放器。
   后端只负责签名调网易云网页端接口、返回 CDN 直链；音频由浏览器直连播放，不过服务器。
   所有动态 DOM 用 createElement / createElementNS + textContent 构建，不拼 HTML 字符串。 */
(function(){
'use strict';

var API = '/music/api';
var PREF_KEY = 'tb_music_prefs_v1';
var QR_LIB = '/static/vendor/qrcode/qrcode.js';
var LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
var MODES = [
  {key: 'list', icon: '🔁', label: '列表循环'},
  {key: 'one', icon: '🔂', label: '单曲循环'},
  {key: 'shuffle', icon: '🔀', label: '随机播放'}
];
var QUAL_NAMES = {standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损', hires: 'Hi-Res'};
var DEFAULTS = {
  quality: 'exhigh', volume: 0.8, mode: 'list', lyric: false,
  view: '', playlistId: 0, trackId: 0, time: 0, query: ''
};

var D = {};
var audio = null;

var S = {
  prefs: null,
  statusLoaded: false,
  loggedIn: false,
  profile: {uid: '', nickname: '', avatar: '', vipType: 0},
  playlists: [], playlistsLoaded: false, playlistsLoading: false, playlistsErr: '',
  view: '', playlist: null,
  items: [], total: 0, query: '', listLoading: false, listErr: '',
  listMore: false, listMoreLoading: false,
  current: null,
  playToken: 0, loadingUrl: false, retried: false,
  rowSongs: [],
  lyric: {id: 0, state: 'none', rows: [], pure: false, err: '', active: -1},
  lyricEls: [],
  lyricCache: {},
  restored: false,
  qr: {key: '', state: '', pollTimer: 0, libPromise: null},
  modalOpen: false, lastFocus: null,
  seeking: false, lastSave: 0
};

/* ---------------- 基础工具 ---------------- */
function $(id){ return document.getElementById(id); }
function el(tag, cls, text){
  var node = document.createElement(tag);
  if(cls){ node.className = cls; }
  if(text != null){ node.textContent = String(text); }
  return node;
}
function clear(node){ while(node && node.firstChild){ node.removeChild(node.firstChild); } }
function pad2(n){ n = Math.floor(n); return (n < 10 ? '0' : '') + n; }
function fmtTime(sec){
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  return pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60);
}
function fmtDur(ms){ return fmtTime((Number(ms) || 0) / 1000); }
function prefersReduced(){
  try{ return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  catch(e){ return false; }
}

function coverImg(url){
  var img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.src = url;
  img.addEventListener('error', function(){ img.style.display = 'none'; });
  return img;
}

var toastTimer = 0;
function toast(msg){
  if(!D.toast || !D.toastText){ return; }
  D.toastText.textContent = String(msg || '');
  D.toast.className = 'toast on';
  if(toastTimer){ clearTimeout(toastTimer); }
  toastTimer = setTimeout(function(){ D.toast.className = 'toast'; }, 2600);
}

function api(method, path, body){
  var opt = { method: method, credentials: 'same-origin', headers: {} };
  if(body !== undefined){
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  return fetch(API + path, opt).then(function(r){
    return r.json().catch(function(){ return {}; }).then(function(d){
      if(!r.ok || !d || d.ok === false){
        var err = new Error((d && (d.message || d.error)) || ('请求失败（' + r.status + '）'));
        err.status = r.status;
        err.data = d || {};
        throw err;
      }
      return d;
    });
  });
}

/* ---------------- 偏好（localStorage，设备级） ---------------- */
function loadPrefs(){
  var out = {};
  for(var k in DEFAULTS){ out[k] = DEFAULTS[k]; }
  try{
    var raw = localStorage.getItem(PREF_KEY);
    if(raw){
      var obj = JSON.parse(raw);
      if(obj && typeof obj === 'object'){
        if(typeof obj.quality === 'string' && LEVELS.indexOf(obj.quality) >= 0){ out.quality = obj.quality; }
        if(typeof obj.volume === 'number' && isFinite(obj.volume)){
          out.volume = Math.max(0, Math.min(1, obj.volume));
        }
        if(typeof obj.mode === 'string' && obj.mode !== ''){
          for(var i = 0; i < MODES.length; i++){
            if(MODES[i].key === obj.mode){ out.mode = obj.mode; }
          }
        }
        out.lyric = !!obj.lyric;
        if(obj.view === 'search' || obj.view === 'playlist'){ out.view = obj.view; }
        out.playlistId = Math.max(0, Math.floor(Number(obj.playlistId) || 0));
        out.trackId = Math.max(0, Math.floor(Number(obj.trackId) || 0));
        out.time = Math.max(0, Number(obj.time) || 0);
        if(typeof obj.query === 'string'){ out.query = obj.query.replace(/\s+/g, ' ').trim().slice(0, 60); }
      }
    }
  }catch(e){}
  return out;
}
function savePrefs(){
  try{ localStorage.setItem(PREF_KEY, JSON.stringify(S.prefs)); }catch(e){}
}

/* ---------------- 账号与歌单 ---------------- */
function applyProfile(data){
  if(!data){ return; }
  if(data.uid !== undefined){ S.profile.uid = data.uid || ''; }
  if(data.nickname !== undefined){ S.profile.nickname = data.nickname || ''; }
  if(data.avatar){ S.profile.avatar = data.avatar; }
  if(data.vipType !== undefined){ S.profile.vipType = Number(data.vipType) || 0; }
}

function renderAccount(){
  clear(D.acctMain);
  clear(D.acctAct);
  var row = el('div', 'acct-row');
  var av = el('div', 'acct-avatar');
  var info = el('div', 'acct-info');
  if(S.loggedIn){
    if(S.profile.avatar){ av.appendChild(coverImg(S.profile.avatar)); }
    else { av.textContent = (S.profile.nickname || '网').slice(0, 1); }
    var name = el('div', 'acct-name');
    name.appendChild(document.createTextNode(S.profile.nickname || '已登录'));
    if(Number(S.profile.vipType) > 0){ name.appendChild(el('span', 'vip-badge', 'VIP')); }
    info.appendChild(name);
    info.appendChild(el('div', 'acct-sub', S.profile.uid ? ('网易云 ID ' + S.profile.uid) : '已登录网易云'));
  } else {
    av.textContent = '?';
    info.appendChild(el('div', 'acct-name', '未登录网易云'));
    info.appendChild(el('div', 'acct-sub', '登录后可听 VIP 歌曲、读取我的歌单'));
  }
  row.appendChild(av);
  row.appendChild(info);
  D.acctMain.appendChild(row);
  if(S.loggedIn){
    var out = el('button', 'btn sm ghost', '退出登录');
    out.type = 'button';
    out.addEventListener('click', logout);
    D.acctAct.appendChild(out);
  } else {
    var login = el('button', 'btn primary', '扫码登录');
    login.type = 'button';
    login.addEventListener('click', openLogin);
    D.acctAct.appendChild(login);
  }
}

function renderPlaylists(){
  clear(D.plList);
  D.plCount.textContent = (S.loggedIn && S.playlists.length) ? (S.playlists.length + ' 个') : '';
  if(!S.loggedIn){
    D.plList.appendChild(el('div', 'empty', '登录后显示你的歌单\nVIP 歌曲需要登录会员账号才能播放'));
    return;
  }
  if(S.playlistsLoading && !S.playlists.length){
    D.plList.appendChild(el('div', 'empty', '正在读取歌单…'));
    return;
  }
  if(S.playlistsErr){
    var box = el('div', 'empty');
    box.appendChild(el('div', '', S.playlistsErr));
    var retry = el('button', 'btn sm', '重试');
    retry.type = 'button';
    retry.addEventListener('click', function(){ loadPlaylists(); });
    box.appendChild(retry);
    D.plList.appendChild(box);
    return;
  }
  if(!S.playlists.length){
    D.plList.appendChild(el('div', 'empty', '还没有歌单'));
    return;
  }
  S.playlists.forEach(function(p){
    var on = !!(S.view === 'playlist' && S.playlist && S.playlist.id === p.id);
    var btn = el('button', on ? 'pl-item on' : 'pl-item');
    btn.type = 'button';
    btn.title = p.name || '';
    var cover = el('span', 'pl-cover');
    if(p.cover){ cover.appendChild(coverImg(p.cover)); } else { cover.textContent = '♫'; }
    var info = el('span', 'pl-info');
    info.appendChild(el('span', 'pl-name', p.name || '未命名歌单'));
    var meta = [String(Number(p.trackCount) || 0) + ' 首'];
    if(Number(p.specialType) === 5){ meta.unshift('我喜欢的音乐'); }
    else if(p.subscribed && p.creator){ meta.push('来自 ' + p.creator); }
    info.appendChild(el('span', 'pl-sub', meta.join(' · ')));
    btn.appendChild(cover);
    btn.appendChild(info);
    btn.addEventListener('click', function(){ openPlaylist(p.id, {}); });
    D.plList.appendChild(btn);
  });
}

function loadStatus(){
  api('GET', '/status').then(function(d){
    S.statusLoaded = true;
    S.loggedIn = !!d.logged_in;
    if(S.loggedIn){ applyProfile(d); }
    renderAccount();
    if(S.loggedIn){
      loadPlaylists();
    } else {
      S.playlists = [];
      S.playlistsLoaded = true;
      S.playlistsErr = '';
      renderPlaylists();
    }
    maybeRestore();
  }).catch(function(err){
    S.statusLoaded = true;
    S.loggedIn = false;
    S.playlistsLoaded = true;
    renderAccount();
    renderPlaylists();
    toast(err.message || '读取登录状态失败');
    maybeRestore();
  });
}

function loadPlaylists(){
  if(!S.loggedIn){ renderPlaylists(); return; }
  S.playlistsLoading = true;
  S.playlistsErr = '';
  if(!S.playlists.length){ renderPlaylists(); }
  api('GET', '/playlists').then(function(d){
    S.playlistsLoading = false;
    S.playlistsLoaded = true;
    S.playlists = Array.isArray(d.items) ? d.items : [];
    applyProfile({uid: d.uid, nickname: d.nickname, vipType: d.vipType});
    renderAccount();
    renderPlaylists();
    maybeRestore();
  }).catch(function(err){
    S.playlistsLoading = false;
    S.playlistsLoaded = true;
    if(err.status === 401 && err.data && err.data.need_login){
      S.loggedIn = false;
      S.profile = {uid: '', nickname: '', avatar: '', vipType: 0};
      S.playlists = [];
      S.playlistsErr = '';
      if(S.view === 'playlist'){
        S.view = '';
        S.playlist = null;
        S.items = [];
        renderList();
      }
      renderAccount();
      renderPlaylists();
      toast(err.message || '网易云登录已失效，请重新扫码登录。');
    } else {
      S.playlistsErr = err.message || '读取歌单失败';
      renderPlaylists();
    }
    maybeRestore();
  });
}

function logout(){
  api('POST', '/logout').then(function(){
    S.loggedIn = false;
    S.profile = {uid: '', nickname: '', avatar: '', vipType: 0};
    S.playlists = [];
    S.playlistsLoaded = true;
    S.playlistsLoading = false;
    S.playlistsErr = '';
    renderAccount();
    renderPlaylists();
    toast('已退出网易云登录');
  }).catch(function(err){
    toast(err.message || '退出登录失败');
  });
}

/* ---------------- 列表：歌单 / 搜索 ---------------- */
function scrollMainIfNarrow(){
  if(window.innerWidth > 900){ return; }
  var node = document.querySelector('.mu-main');
  if(node && node.scrollIntoView){
    try{ node.scrollIntoView({behavior: prefersReduced() ? 'auto' : 'smooth', block: 'start'}); }
    catch(e){}
  }
}

function openPlaylist(id, opts){
  opts = opts || {};
  S.view = 'playlist';
  S.playlist = {id: id, name: '', cover: '', creator: '', trackCount: 0, truncated: false};
  S.items = [];
  S.total = 0;
  S.listErr = '';
  S.listLoading = true;
  S.listMore = false;
  S.listMoreLoading = false;
  S.prefs.view = 'playlist';
  S.prefs.playlistId = id;
  savePrefs();
  renderList();
  renderPlaylists();
  if(!opts.restore){ scrollMainIfNarrow(); }
  api('GET', '/playlist?id=' + encodeURIComponent(id)).then(function(d){
    S.listLoading = false;
    S.playlist = d.playlist || S.playlist;
    S.items = Array.isArray(d.items) ? d.items : [];
    S.total = S.items.length;
    renderList();
    renderPlaylists();
    if(opts.restore){ restoreTrack(); }
  }).catch(function(err){
    S.listLoading = false;
    S.listErr = err.message || '读取歌单失败';
    renderList();
  });
}

function doSearch(q, more, opts){
  opts = opts || {};
  q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if(!q){ toast('先输入想搜的歌名、歌手或专辑。'); return; }
  if(more && S.listMoreLoading){ return; }
  var offset = more ? S.items.length : 0;
  S.query = q;
  S.prefs.query = q;
  if(!more){
    S.view = 'search';
    S.playlist = null;
    S.items = [];
    S.total = 0;
    S.listErr = '';
    S.listLoading = true;
    S.listMore = false;
    S.listMoreLoading = false;
    S.prefs.view = 'search';
    S.prefs.playlistId = 0;
    savePrefs();
    renderList();
    renderPlaylists();
    if(!opts.restore){ scrollMainIfNarrow(); }
  } else {
    S.listMoreLoading = true;
    renderList();
  }
  api('GET', '/search?q=' + encodeURIComponent(q) + '&limit=20&offset=' + offset).then(function(d){
    S.listLoading = false;
    S.listMoreLoading = false;
    var items = Array.isArray(d.items) ? d.items : [];
    S.items = more ? S.items.concat(items) : items;
    S.total = Number(d.total) || S.items.length;
    S.listMore = items.length > 0 && S.items.length < S.total && S.items.length < 100;
    renderList();
    if(opts.restore){ restoreTrack(); }
  }).catch(function(err){
    S.listLoading = false;
    S.listMoreLoading = false;
    if(more){
      toast(err.message || '加载更多失败');
      renderList();
    } else {
      S.listErr = err.message || '搜索失败';
      renderList();
    }
  });
}

function feeBadge(fee){
  if(fee === 1){ return el('span', 'badge', 'VIP'); }
  if(fee === 4){ return el('span', 'badge paid', '付费'); }
  if(fee === 8){ return el('span', 'badge paid', '试听'); }
  return null;
}

function makeTrackRow(song, idx){
  var btn = el('button', 'trk');
  btn.type = 'button';
  btn.title = (song.name || '') + (song.artist ? ' - ' + song.artist : '');
  btn.appendChild(el('span', 'trk-idx', String(idx + 1)));
  var main = el('span', 'trk-main');
  var name = el('span', 'trk-name', song.name || '未知歌曲');
  var badge = feeBadge(Number(song.fee) || 0);
  if(badge){ name.appendChild(badge); }
  if(song.alias){ name.appendChild(el('span', 'trk-alias', '(' + song.alias + ')')); }
  main.appendChild(name);
  var sub = [song.artist || '未知歌手'];
  if(song.album){ sub.push(song.album); }
  main.appendChild(el('span', 'trk-sub', sub.join(' · ')));
  btn.appendChild(main);
  btn.appendChild(el('span', 'trk-dur', fmtDur(song.duration)));
  btn.addEventListener('click', function(){ onTrackClick(idx); });
  return btn;
}

function renderList(){
  clear(D.listHead);
  clear(D.trackList);
  clear(D.listFoot);
  S.rowSongs = [];
  if(!S.view){
    D.listHead.appendChild(el('h2', 'lh-title', '开始听歌'));
    D.trackList.appendChild(el('div', 'empty',
      '搜索一首歌，或在左边选一个歌单。\n登录网易云后可以听 VIP 歌曲和「我喜欢的音乐」。'));
    return;
  }
  if(S.view === 'playlist'){
    var p = S.playlist || {};
    var row = el('div', 'lh-row');
    var cover = el('div', 'lh-cover');
    if(p.cover){ cover.appendChild(coverImg(p.cover)); } else { cover.textContent = '♫'; }
    row.appendChild(cover);
    var info = el('div', 'lh-info');
    info.appendChild(el('h2', 'lh-title', p.name || (S.listLoading ? '正在读取歌单…' : '歌单')));
    if(!S.listLoading && !S.listErr){
      var sub = [];
      if(p.creator){ sub.push(p.creator); }
      sub.push('共 ' + (Number(p.trackCount) || S.items.length) + ' 首');
      if(p.truncated){ sub.push('只显示前 ' + S.items.length + ' 首'); }
      info.appendChild(el('p', 'lh-sub', sub.join(' · ')));
    }
    row.appendChild(info);
    D.listHead.appendChild(row);
  } else {
    var row2 = el('div', 'lh-row');
    var info2 = el('div', 'lh-info');
    info2.appendChild(el('h2', 'lh-title', '搜索结果'));
    var sub2 = '“' + S.query + '”';
    if(S.total){ sub2 += ' · 约 ' + S.total + ' 首'; }
    info2.appendChild(el('p', 'lh-sub', sub2));
    row2.appendChild(info2);
    D.listHead.appendChild(row2);
  }
  if(S.listLoading){
    D.trackList.appendChild(el('div', 'empty', '正在加载歌曲…'));
    return;
  }
  if(S.listErr){
    var box = el('div', 'empty');
    box.appendChild(el('div', '', S.listErr));
    var retry = el('button', 'btn sm', '重试');
    retry.type = 'button';
    retry.addEventListener('click', function(){
      if(S.view === 'playlist' && S.playlist && S.playlist.id){ openPlaylist(S.playlist.id, {}); }
      else if(S.view === 'search' && S.query){ doSearch(S.query, false, {}); }
    });
    box.appendChild(retry);
    D.trackList.appendChild(box);
    return;
  }
  if(!S.items.length){
    D.trackList.appendChild(el('div', 'empty',
      S.view === 'search' ? '没有找到相关歌曲，换个关键词试试。' : '这个歌单是空的。'));
    return;
  }
  S.items.forEach(function(song, idx){
    S.rowSongs[idx] = song;
    D.trackList.appendChild(makeTrackRow(song, idx));
  });
  updateActiveRow();
  if(S.view === 'search' && S.listMore){
    var moreBtn = el('button', 'btn sm', S.listMoreLoading ? '加载中…' : '加载更多');
    moreBtn.type = 'button';
    moreBtn.disabled = !!S.listMoreLoading;
    moreBtn.addEventListener('click', function(){ doSearch(S.query, true, {}); });
    D.listFoot.appendChild(moreBtn);
  } else if(S.view === 'search' && S.total > S.items.length){
    D.listFoot.appendChild(el('span', '', '已显示前 ' + S.items.length + ' 首'));
  }
}

function onTrackClick(idx){
  var song = S.rowSongs[idx];
  if(!song){ return; }
  playSong(song, S.items.slice(), idx, 0);
}

function updateActiveRow(){
  var cur = S.current ? S.current.song : null;
  var nodes = D.trackList.querySelectorAll('.trk');
  for(var i = 0; i < nodes.length; i++){
    var node = nodes[i];
    var song = S.rowSongs[i];
    var on = !!(cur && song && song.id === cur.id);
    node.className = on ? 'trk on' : 'trk';
    var idxNode = node.querySelector('.trk-idx');
    if(idxNode){ idxNode.textContent = on ? '♪' : String(i + 1); }
  }
}

/* ---------------- 播放器 ---------------- */
function currentMode(){
  for(var i = 0; i < MODES.length; i++){
    if(MODES[i].key === S.prefs.mode){ return MODES[i]; }
  }
  return MODES[0];
}

function renderMode(){
  var m = currentMode();
  D.modeBtn.textContent = m.icon;
  D.modeBtn.title = m.label;
  D.modeBtn.setAttribute('aria-label', '播放模式：' + m.label);
}

function cycleMode(){
  var i = 0;
  for(var j = 0; j < MODES.length; j++){
    if(MODES[j].key === S.prefs.mode){ i = j; }
  }
  S.prefs.mode = MODES[(i + 1) % MODES.length].key;
  savePrefs();
  renderMode();
  toast('播放模式：' + currentMode().label);
}

function syncMuteIcon(){
  if(!D.muteBtn || !audio){ return; }
  var muted = !!audio.muted || !(audio.volume > 0);
  D.muteBtn.textContent = muted ? '🔇' : '🔊';
  D.muteBtn.title = muted ? '取消静音' : '静音';
  D.muteBtn.setAttribute('aria-label', muted ? '取消静音' : '静音');
  D.muteBtn.className = muted ? 'pbtn on' : 'pbtn';
}

function setPlaying(on){
  if(!D.playBtn){ return; }
  D.playBtn.textContent = on ? '⏸' : '▶';
  D.playBtn.title = on ? '暂停' : '播放';
  D.playBtn.setAttribute('aria-label', on ? '暂停' : '播放');
  try{
    if('mediaSession' in navigator && navigator.mediaSession){
      navigator.mediaSession.playbackState = on ? 'playing' : (S.current ? 'paused' : 'none');
    }
  }catch(e){}
}

function setBusy(busy){
  S.loadingUrl = !!busy;
  if(!D.playBtn){ return; }
  if(busy){
    D.playBtn.disabled = true;
    D.playBtn.textContent = '…';
    D.playBtn.title = '正在获取播放地址';
  } else {
    D.playBtn.disabled = false;
    setPlaying(!!(S.current && audio && !audio.paused));
  }
}

function setMediaMeta(song){
  try{
    if(!('mediaSession' in navigator) || !navigator.mediaSession){ return; }
    if(typeof window.MediaMetadata === 'function'){
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: song.name || '',
        artist: song.artist || '',
        album: song.album || '',
        artwork: song.cover ? [{src: song.cover, sizes: '300x300', type: 'image/jpeg'}] : []
      });
    }
  }catch(e){}
}

function bindMediaSession(){
  try{
    if(!('mediaSession' in navigator) || !navigator.mediaSession){ return; }
    var ms = navigator.mediaSession;
    ms.setActionHandler('play', function(){ togglePlay(); });
    ms.setActionHandler('pause', function(){ if(audio){ audio.pause(); } });
    ms.setActionHandler('previoustrack', function(){ prevSong(); });
    ms.setActionHandler('nexttrack', function(){ nextSong(); });
  }catch(e){}
}

function updateNowPlaying(){
  clear(D.plCover);
  if(!S.current){
    D.plCover.appendChild(el('span', '', '♪'));
    D.plName.textContent = '还没有在播放';
    D.plArtist.textContent = '点歌单或搜索结果里的歌开始播放';
    document.title = '网易云音乐';
    return;
  }
  var song = S.current.song;
  if(song.cover){ D.plCover.appendChild(coverImg(song.cover)); }
  else { D.plCover.appendChild(el('span', '', '♪')); }
  D.plName.textContent = song.name || '未知歌曲';
  var sub = [song.artist || '未知歌手'];
  if(song.album){ sub.push(song.album); }
  D.plArtist.textContent = sub.join(' · ');
  document.title = (song.name || '播放中') + ' - 网易云音乐';
}

function playSong(song, queue, index, startAt, keepRetry){
  if(!song){ return; }
  queue = (queue && queue.length) ? queue : [song];
  index = (typeof index === 'number' && index >= 0) ? index : 0;
  if(!keepRetry){ S.retried = false; }
  S.current = {song: song, queue: queue, index: index};
  S.prefs.trackId = song.id;
  S.prefs.time = 0;
  savePrefs();
  updateNowPlaying();
  updateActiveRow();
  setMediaMeta(song);
  fetchLyric(song);
  try{
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }catch(e){}
  D.curTime.textContent = '00:00';
  D.durTime.textContent = '00:00';
  D.seekBar.value = '0';
  D.seekBar.max = '100';
  var token = ++S.playToken;
  setBusy(true);
  api('GET', '/song/url?id=' + encodeURIComponent(song.id) + '&level=' + encodeURIComponent(S.prefs.quality)).then(function(d){
    if(token !== S.playToken){ return; }
    setBusy(false);
    if(d.trial){ toast('这首歌当前只能播放试听片段'); }
    var target = Number(startAt) || 0;
    audio.src = d.url;
    if(target > 0.5){
      var onMeta = function(){
        audio.removeEventListener('loadedmetadata', onMeta);
        try{
          var dur = isFinite(audio.duration) ? audio.duration : 0;
          audio.currentTime = Math.max(0, Math.min(target, dur > 1 ? dur - 1 : target));
        }catch(e){}
      };
      audio.addEventListener('loadedmetadata', onMeta);
    }
    var p = audio.play();
    if(p && typeof p.catch === 'function'){
      p.catch(function(err){
        if(token !== S.playToken){ return; }
        setPlaying(false);
        if(err && err.name === 'NotAllowedError'){
          toast('浏览器拦住了自动播放，点一下播放键继续');
        } else {
          toast('播放失败，请重试或换一首歌');
        }
      });
    }
  }).catch(function(err){
    if(token !== S.playToken){ return; }
    setBusy(false);
    setPlaying(false);
    toast(err.message || '获取播放地址失败');
  });
}

function retryCurrent(){
  if(!S.current){ return; }
  if(S.retried){
    try{
      audio.removeAttribute('src');
      audio.load();
    }catch(e){}
    setPlaying(false);
    toast('播放失败，请换一首试试');
    return;
  }
  S.retried = true;
  var t = (audio && isFinite(audio.currentTime)) ? audio.currentTime : 0;
  playSong(S.current.song, S.current.queue, S.current.index, t, true);
}

function togglePlay(){
  if(!S.current){ toast('先从歌单或搜索结果里点一首歌'); return; }
  if(S.loadingUrl){ return; }
  if(!audio.getAttribute('src')){
    playSong(S.current.song, S.current.queue, S.current.index, 0);
    return;
  }
  if(audio.paused){
    var p = audio.play();
    if(p && typeof p.catch === 'function'){
      p.catch(function(err){
        if(err && err.name === 'NotAllowedError'){ setPlaying(false); }
        else { retryCurrent(); }
      });
    }
  } else {
    audio.pause();
  }
}

function nextIndex(queue, index, shuffle){
  var n = queue.length;
  if(n <= 1){ return 0; }
  if(shuffle){
    var r = Math.floor(Math.random() * (n - 1));
    return r >= index ? r + 1 : r;
  }
  return (index + 1) % n;
}

function nextSong(){
  if(!S.current || !S.current.queue.length){ return; }
  var q = S.current.queue;
  var ni = nextIndex(q, S.current.index, S.prefs.mode === 'shuffle');
  playSong(q[ni], q, ni, 0);
}

function prevSong(){
  if(!S.current || !S.current.queue.length){ return; }
  if(audio.getAttribute('src') && (audio.currentTime || 0) > 3){
    try{ audio.currentTime = 0; }catch(e){}
    return;
  }
  var q = S.current.queue;
  var ni;
  if(S.prefs.mode === 'shuffle' && q.length > 1){
    ni = nextIndex(q, S.current.index, true);
  } else {
    ni = (S.current.index - 1 + q.length) % q.length;
  }
  playSong(q[ni], q, ni, 0);
}

function onEnded(){
  if(!S.current){ setPlaying(false); return; }
  if(S.prefs.mode === 'one'){
    try{ audio.currentTime = 0; }catch(e){}
    var p = audio.play();
    if(p && typeof p.catch === 'function'){ p.catch(function(){ setPlaying(false); }); }
    return;
  }
  nextSong();
}

function onTimeUpdate(){
  var cur = audio.currentTime || 0;
  if(!S.seeking){
    D.curTime.textContent = fmtTime(cur);
    D.seekBar.value = String(Math.floor(cur));
  }
  syncLyric(cur);
  var now = Date.now();
  if(S.current && now - S.lastSave > 4000){
    S.lastSave = now;
    S.prefs.time = Math.floor(cur);
    savePrefs();
  }
}

function bindAudio(){
  audio.addEventListener('play', function(){ setPlaying(true); });
  audio.addEventListener('pause', function(){ setPlaying(false); });
  audio.addEventListener('ended', onEnded);
  audio.addEventListener('timeupdate', onTimeUpdate);
  audio.addEventListener('loadedmetadata', function(){
    var dur = (isFinite(audio.duration) && audio.duration > 0) ? Math.floor(audio.duration) : 0;
    D.durTime.textContent = fmtTime(dur);
    D.seekBar.max = dur > 0 ? String(dur) : '100';
    if(S.seeking && dur > 0){
      D.seekBar.value = String(Math.min(Number(D.seekBar.value) || 0, dur));
    }
  });
  audio.addEventListener('error', function(){
    if(!S.current || !audio.getAttribute('src')){ return; }
    retryCurrent();
  });
  audio.addEventListener('volumechange', syncMuteIcon);
}

/* ---------------- 歌词 ---------------- */
var LR_TIME = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
var LR_BRACKET = /\[[^\]]*\]/g;

function parseLrc(text){
  var rows = [];
  String(text || '').split(/\r?\n/).forEach(function(line){
    var times = [];
    var m;
    LR_TIME.lastIndex = 0;
    while((m = LR_TIME.exec(line))){
      var min = parseInt(m[1], 10) || 0;
      var sec = parseInt(m[2], 10) || 0;
      var frac = m[3] || '';
      var ms = frac ? parseInt((frac + '00').slice(0, 3), 10) : 0;
      times.push((min * 60 + sec) * 1000 + ms);
    }
    if(!times.length){ return; }
    var body = line.replace(LR_BRACKET, '').trim();
    for(var i = 0; i < times.length; i++){
      rows.push({t: times[i], text: body});
    }
  });
  rows.sort(function(a, b){ return a.t - b.t; });
  return rows;
}

function buildLyric(data){
  var rows = parseLrc(data.lyric || '').filter(function(r){ return r.text; });
  var trMap = {};
  parseLrc(data.translation || '').forEach(function(r){
    if(r.text && trMap[r.t] == null){ trMap[r.t] = r.text; }
  });
  rows.forEach(function(r){
    if(trMap[r.t] != null){ r.tr = trMap[r.t]; }
  });
  return rows;
}

function lyricVisible(){ return document.body.classList.contains('show-lyric'); }

function applyLyric(id, data){
  S.lyric = {
    id: id, state: data.state, rows: data.rows || [], pure: !!data.pure,
    err: data.err || '', active: -1
  };
  var name = '';
  if(S.current && S.current.song && S.current.song.id === id){ name = S.current.song.name || ''; }
  D.lyricTitle.textContent = name ? ('歌词 · ' + name) : '歌词';
  renderLyric();
  if(audio && S.current && S.current.song.id === id){
    syncLyric(audio.currentTime || 0, true);
  }
}

function fetchLyric(song){
  if(!song){ return; }
  var id = song.id;
  if(S.lyricCache[id]){
    applyLyric(id, S.lyricCache[id]);
    return;
  }
  applyLyric(id, {state: 'loading', rows: [], pure: false, err: ''});
  api('GET', '/lyric?id=' + encodeURIComponent(id)).then(function(d){
    var data = {state: 'ok', rows: buildLyric(d), pure: !!d.pure, err: ''};
    S.lyricCache[id] = data;
    if(S.current && S.current.song.id === id){ applyLyric(id, data); }
  }).catch(function(err){
    var data = {state: 'error', rows: [], pure: false, err: err.message || '歌词加载失败'};
    if(S.current && S.current.song.id === id){ applyLyric(id, data); }
  });
}

function renderLyric(){
  clear(D.lyricBox);
  S.lyricEls = [];
  if(!S.current){
    D.lyricBox.appendChild(el('div', 'ly-empty', '播放一首歌后这里会显示歌词。'));
    return;
  }
  if(S.lyric.state === 'loading'){
    D.lyricBox.appendChild(el('div', 'ly-empty', '正在加载歌词…'));
    return;
  }
  if(S.lyric.state === 'error'){
    D.lyricBox.appendChild(el('div', 'ly-empty', S.lyric.err || '歌词加载失败'));
    return;
  }
  if(S.lyric.state !== 'ok'){ return; }
  if(!S.lyric.rows.length){
    D.lyricBox.appendChild(el('div', 'ly-empty',
      S.lyric.pure ? '纯音乐，请欣赏。' : '这首歌暂时没有歌词。'));
    return;
  }
  S.lyric.rows.forEach(function(row, idx){
    var btn = el('button', 'ly-line');
    btn.type = 'button';
    btn.appendChild(el('span', 'ly-txt', row.text));
    if(row.tr){ btn.appendChild(el('span', 'ly-tr', row.tr)); }
    btn.addEventListener('click', function(){
      if(!audio.getAttribute('src')){ toast('先点播放，再点歌词跳转'); return; }
      try{ audio.currentTime = row.t / 1000; }catch(e){}
      if(audio.paused){
        var p = audio.play();
        if(p && typeof p.catch === 'function'){ p.catch(function(){}); }
      }
    });
    S.lyricEls[idx] = btn;
    D.lyricBox.appendChild(btn);
  });
  S.lyric.active = -1;
  syncLyric(audio ? (audio.currentTime || 0) : 0, true);
}

function syncLyric(t, force){
  if(!S.lyric.rows.length || !S.lyricEls.length){ return; }
  var ms = (Number(t) || 0) * 1000 + 150;
  var idx = -1;
  for(var i = 0; i < S.lyric.rows.length; i++){
    if(S.lyric.rows[i].t <= ms){ idx = i; } else { break; }
  }
  if(!force && idx === S.lyric.active){ return; }
  S.lyric.active = idx;
  for(var j = 0; j < S.lyricEls.length; j++){
    if(S.lyricEls[j]){ S.lyricEls[j].className = j === idx ? 'ly-line on' : 'ly-line'; }
  }
  if(idx >= 0 && S.lyricEls[idx] && lyricVisible()){
    var node = S.lyricEls[idx];
    var box = D.lyricBox;
    try{
      var top = Math.max(0, node.offsetTop - box.clientHeight / 2 + node.clientHeight / 2);
      box.scrollTo({top: top, behavior: prefersReduced() ? 'auto' : 'smooth'});
    }catch(e){
      try{ box.scrollTop = Math.max(0, node.offsetTop - box.clientHeight / 2); }catch(e2){}
    }
  }
}

function setLyricOpen(open){
  S.prefs.lyric = !!open;
  savePrefs();
  document.body.classList.toggle('show-lyric', !!open);
  if(D.lyricBtn){
    D.lyricBtn.className = open ? 'pbtn on' : 'pbtn';
    D.lyricBtn.title = open ? '收起歌词' : '显示歌词';
    D.lyricBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
    D.lyricBtn.setAttribute('aria-label', open ? '收起歌词' : '显示歌词');
  }
  renderLyric();
}

function toggleLyric(){ setLyricOpen(!lyricVisible()); }

/* ---------------- 扫码登录 ---------------- */
function setQrState(cls, text){
  if(!D.qrState){ return; }
  D.qrState.className = 'qr-state' + (cls ? ' ' + cls : '');
  D.qrState.textContent = String(text || '');
  if(cls === 'err' && D.qrBox){ D.qrBox.className = 'qr-box bad'; }
}

function loadQrLib(){
  if(window.qrcode){ return Promise.resolve(window.qrcode); }
  if(S.qr.libPromise){ return S.qr.libPromise; }
  S.qr.libPromise = new Promise(function(resolve, reject){
    var s = document.createElement('script');
    s.src = QR_LIB;
    s.async = true;
    s.onload = function(){
      if(window.qrcode){ resolve(window.qrcode); }
      else { S.qr.libPromise = null; reject(new Error('二维码组件加载失败')); }
    };
    s.onerror = function(){
      S.qr.libPromise = null;
      reject(new Error('二维码组件加载失败，请刷新页面重试'));
    };
    document.head.appendChild(s);
  });
  return S.qr.libPromise;
}

function drawQr(text){
  return loadQrLib().then(function(qrcode){
    if(!S.modalOpen || !S.qr.key){ return; }
    var qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    var n = qr.getModuleCount();
    var margin = 3;
    var size = n + margin * 2;
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '网易云音乐登录二维码');
    var bg = document.createElementNS(NS, 'rect');
    bg.setAttribute('x', '0');
    bg.setAttribute('y', '0');
    bg.setAttribute('width', String(size));
    bg.setAttribute('height', String(size));
    bg.setAttribute('fill', '#ffffff');
    svg.appendChild(bg);
    var d = [];
    for(var r = 0; r < n; r++){
      for(var c = 0; c < n; c++){
        if(qr.isDark(r, c)){
          d.push('M' + (c + margin) + ' ' + (r + margin) + 'h1v1h-1z');
        }
      }
    }
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d.join(''));
    path.setAttribute('fill', '#111111');
    path.setAttribute('shape-rendering', 'crispEdges');
    svg.appendChild(path);
    clear(D.qrBox);
    D.qrBox.className = 'qr-box';
    D.qrBox.appendChild(svg);
  }).catch(function(err){
    if(!S.modalOpen){ return; }
    S.qr.state = 'error';
    setQrState('err', (err && err.message) || '二维码生成失败');
  });
}

function stopQr(){
  if(S.qr.pollTimer){ clearTimeout(S.qr.pollTimer); S.qr.pollTimer = 0; }
}

function schedulePoll(delay){
  stopQr();
  S.qr.pollTimer = setTimeout(pollQr, delay);
}

function startQr(){
  stopQr();
  S.qr.key = '';
  S.qr.state = 'starting';
  setQrState('', '正在生成二维码…');
  clear(D.qrBox);
  D.qrBox.className = 'qr-box';
  D.qrBox.appendChild(el('div', 'mini', '…'));
  api('POST', '/qr/start').then(function(d){
    if(!S.modalOpen){ return; }
    S.qr.key = d.key || '';
    S.qr.state = 'waiting';
    if(!S.qr.key){ throw new Error('没有拿到二维码内容'); }
    if(D.qrBox){ D.qrBox.className = 'qr-box'; }
    setQrState('', '请用网易云音乐 App 扫码登录');
    drawQr(d.url);
    schedulePoll(2000);
  }).catch(function(err){
    if(!S.modalOpen){ return; }
    S.qr.state = 'error';
    clear(D.qrBox);
    D.qrBox.className = 'qr-box bad';
    D.qrBox.appendChild(el('div', 'mini', '二维码生成失败'));
    setQrState('err', err.message || '生成二维码失败');
  });
}

function pollQr(){
  S.qr.pollTimer = 0;
  if(!S.modalOpen || !S.qr.key){ return; }
  if(S.qr.state !== 'waiting' && S.qr.state !== 'scanned'){ return; }
  var key = S.qr.key;
  api('GET', '/qr/check?key=' + encodeURIComponent(key)).then(function(d){
    if(key !== S.qr.key || !S.modalOpen){ return; }
    var state = d.state || '';
    S.qr.state = state;
    if(state === 'waiting'){
      setQrState('', d.message || '请用网易云音乐 App 扫码登录');
      schedulePoll(2000);
    } else if(state === 'scanned'){
      setQrState('ok', d.message || '已扫码，请在手机上确认登录');
      schedulePoll(2000);
    } else if(state === 'expired'){
      stopQr();
      setQrState('err', d.message || '二维码已过期，请刷新二维码。');
    } else if(state === 'ok'){
      stopQr();
      S.loggedIn = true;
      S.profile = {
        uid: d.uid || '', nickname: d.nickname || '',
        avatar: d.avatar || '', vipType: Number(d.vipType) || 0
      };
      setQrState('ok', '登录成功');
      S.playlistsLoaded = false;
      closeLogin();
      renderAccount();
      toast('已登录网易云：' + (S.profile.nickname || '登录成功'));
      loadPlaylists();
    } else {
      stopQr();
      setQrState('err', d.message || '扫码登录失败，请刷新二维码');
    }
  }).catch(function(err){
    if(key !== S.qr.key || !S.modalOpen){ return; }
    if(err.status === 400){
      stopQr();
      S.qr.state = 'error';
      setQrState('err', err.message || '二维码参数不对');
      return;
    }
    setQrState('err', (err.message || '网络波动') + '，稍后重试…');
    schedulePoll(3000);
  });
}

function openLogin(){
  if(S.modalOpen){ return; }
  S.modalOpen = true;
  S.lastFocus = document.activeElement;
  D.loginModal.hidden = false;
  document.body.classList.add('modal-open');
  try{ D.loginClose.focus(); }catch(e){}
  startQr();
}

function closeLogin(){
  if(!S.modalOpen){ return; }
  stopQr();
  S.qr.key = '';
  S.qr.state = '';
  S.modalOpen = false;
  D.loginModal.hidden = true;
  document.body.classList.remove('modal-open');
  try{
    if(S.lastFocus && typeof S.lastFocus.focus === 'function'){ S.lastFocus.focus(); }
  }catch(e){}
  S.lastFocus = null;
}

/* ---------------- 恢复上次播放 ---------------- */
function maybeRestore(){
  if(S.restored || !S.statusLoaded){ return; }
  if(S.prefs.view === 'playlist' && S.prefs.playlistId && S.loggedIn){
    if(!S.playlistsLoaded){ return; }
    var found = S.playlists.some(function(p){ return p.id === S.prefs.playlistId; });
    if(found){
      S.restored = true;
      openPlaylist(S.prefs.playlistId, {restore: true});
      return;
    }
  }
  S.restored = true;
  if(S.prefs.query){
    D.searchInput.value = S.prefs.query;
    doSearch(S.prefs.query, false, {restore: true});
  } else {
    renderList();
  }
}

function restoreTrack(){
  if(!S.prefs.trackId || !S.items.length){ return; }
  var idx = -1;
  for(var i = 0; i < S.items.length; i++){
    if(S.items[i].id === S.prefs.trackId){ idx = i; break; }
  }
  if(idx < 0){ return; }
  var song = S.items[idx];
  var queue = S.items.slice();
  S.current = {song: song, queue: queue, index: idx};
  S.retried = false;
  updateNowPlaying();
  updateActiveRow();
  setMediaMeta(song);
  fetchLyric(song);
  var token = ++S.playToken;
  api('GET', '/song/url?id=' + encodeURIComponent(song.id) + '&level=' + encodeURIComponent(S.prefs.quality)).then(function(d){
    if(token !== S.playToken || !S.current || S.current.song.id !== song.id){ return; }
    audio.src = d.url;
    setPlaying(false);
    var t = Number(S.prefs.time) || 0;
    if(t > 0.5){
      var onMeta = function(){
        audio.removeEventListener('loadedmetadata', onMeta);
        try{
          var dur = isFinite(audio.duration) ? audio.duration : 0;
          audio.currentTime = Math.max(0, Math.min(t, dur > 1 ? dur - 1 : t));
        }catch(e){}
      };
      audio.addEventListener('loadedmetadata', onMeta);
    }
  }).catch(function(){
    // 登录失效或拿不到直链：保持未播放状态，等用户手动操作
  });
}

/* ---------------- 绑定与初始化 ---------------- */
function bindPlayer(){
  D.playBtn.addEventListener('click', togglePlay);
  D.prevBtn.addEventListener('click', prevSong);
  D.nextBtn.addEventListener('click', nextSong);
  D.modeBtn.addEventListener('click', cycleMode);
  D.lyricBtn.addEventListener('click', toggleLyric);
  D.muteBtn.addEventListener('click', function(){
    audio.muted = !audio.muted;
    syncMuteIcon();
  });
  D.seekBar.addEventListener('input', function(){
    S.seeking = true;
    D.curTime.textContent = fmtTime(D.seekBar.value);
  });
  D.seekBar.addEventListener('change', function(){
    var v = Number(D.seekBar.value) || 0;
    S.seeking = false;
    if(audio.getAttribute('src') && isFinite(audio.duration) && audio.duration > 0){
      try{ audio.currentTime = Math.min(v, audio.duration); }catch(e){}
    }
    D.curTime.textContent = fmtTime(v);
  });
  D.volBar.addEventListener('input', function(){
    var v = Math.max(0, Math.min(100, Number(D.volBar.value) || 0));
    try{ audio.volume = v / 100; }catch(e){}
    S.prefs.volume = v / 100;
    if(audio.muted && v > 0){
      audio.muted = false;
      syncMuteIcon();
    }
    savePrefs();
  });
  D.qualitySel.addEventListener('change', function(){
    var lv = D.qualitySel.value;
    if(LEVELS.indexOf(lv) < 0){ lv = 'exhigh'; }
    S.prefs.quality = lv;
    savePrefs();
    var name = QUAL_NAMES[lv] || lv;
    if(S.current && audio.getAttribute('src') && !audio.paused){
      playSong(S.current.song, S.current.queue, S.current.index, audio.currentTime || 0);
      toast('音质已切换：' + name);
    } else {
      toast('音质已切换：' + name + '（下一首生效）');
    }
  });
}

function init(){
  D = {
    acctMain: $('acctMain'), acctAct: $('acctAct'),
    plList: $('plList'), plCount: $('plCount'),
    searchForm: $('searchForm'), searchInput: $('searchInput'), searchBtn: $('searchBtn'),
    listHead: $('listHead'), trackList: $('trackList'), listFoot: $('listFoot'),
    lyricCard: $('lyricCard'), lyricTitle: $('lyricTitle'), lyricBox: $('lyricBox'), lyricClose: $('lyricClose'),
    plCover: $('plCover'), plName: $('plName'), plArtist: $('plArtist'),
    modeBtn: $('modeBtn'), prevBtn: $('prevBtn'), playBtn: $('playBtn'), nextBtn: $('nextBtn'),
    lyricBtn: $('lyricBtn'),
    seekBar: $('seekBar'), curTime: $('curTime'), durTime: $('durTime'),
    qualitySel: $('qualitySel'), muteBtn: $('muteBtn'), volBar: $('volBar'),
    loginModal: $('loginModal'), loginMask: $('loginMask'), loginClose: $('loginClose'),
    qrBox: $('qrBox'), qrState: $('qrState'), qrRefresh: $('qrRefresh'),
    toast: $('toast'), toastText: $('toastText'),
    layout: $('layout')
  };
  audio = $('audio');
  if(!audio || !D.playBtn || !D.searchForm){ return; }
  S.prefs = loadPrefs();
  D.qualitySel.value = S.prefs.quality;
  D.volBar.value = String(Math.round(S.prefs.volume * 100));
  try{ audio.volume = S.prefs.volume; }catch(e){}
  renderMode();
  renderAccount();
  renderPlaylists();
  renderList();
  updateNowPlaying();
  setPlaying(false);
  syncMuteIcon();
  setLyricOpen(!!S.prefs.lyric);
  bindAudio();
  bindPlayer();
  bindMediaSession();
  D.searchForm.addEventListener('submit', function(ev){
    ev.preventDefault();
    doSearch(D.searchInput.value, false, {});
  });
  D.lyricClose.addEventListener('click', function(){ setLyricOpen(false); });
  D.loginMask.addEventListener('click', closeLogin);
  D.loginClose.addEventListener('click', closeLogin);
  D.qrRefresh.addEventListener('click', startQr);
  document.addEventListener('keydown', function(ev){
    if(ev.key !== 'Escape'){ return; }
    if(S.modalOpen){ closeLogin(); }
    else if(lyricVisible()){ setLyricOpen(false); }
  });
  window.addEventListener('pagehide', function(){
    if(S.current && audio && audio.currentTime > 0){
      S.prefs.time = Math.floor(audio.currentTime);
      savePrefs();
    }
  });
  loadStatus();
}

if(document.readyState === 'loading'){
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
})();
