/* 网易云音乐 /music
   听歌：搜索 / 我的歌单 / 歌词；播客：公开 RSS 播客库（iTunes 搜索 + RSS 订阅 + 单集播放）。
   音频（网易云 CDN / 播客自己的 CDN）都由浏览器直连播放，不过服务器。
   所有动态 DOM 用 createElement / createElementNS + textContent 构建，不拼 HTML 字符串。 */
(function(){
'use strict';

var API = '/music/api';
var PREF_KEY = 'tb_music_prefs_v1';
var QR_LIB = '/static/vendor/qrcode/qrcode.js';
var LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
var RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
var MODES = [
  {key: 'list', icon: '🔁', label: '列表循环'},
  {key: 'one', icon: '🔂', label: '单曲循环'},
  {key: 'shuffle', icon: '🔀', label: '随机播放'}
];
var QUAL_NAMES = {standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损', hires: 'Hi-Res'};
var DEFAULTS = {
  quality: 'exhigh', volume: 0.8, mode: 'list', lyric: false,
  view: '', playlistId: 0, trackId: 0, time: 0, query: '',
  tab: 'music', podRate: 1, podFeedId: '', podEpisodeId: '', podTime: 0, podQuery: ''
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
  seeking: false, lastSave: 0,
  /* 播客（公开 RSS 播客库） */
  tab: 'music',
  podcasts: [], podcastsLoaded: false, podcastsLoading: false, podcastsErr: '',
  podSearch: {q: '', items: [], loading: false, err: ''},
  podView: '', podcast: null,
  podItems: [], podTotal: 0, podLoading: false, podErr: '', podTruncated: false,
  podProgress: {}, podRecent: [], podBusyId: '',
  podRowItems: [], podRestored: false, lastPodSave: 0, podPrepared: false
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
        if(obj.tab === 'podcast' || obj.tab === 'music'){ out.tab = obj.tab; }
        if(typeof obj.podRate === 'number' && RATES.indexOf(obj.podRate) >= 0){ out.podRate = obj.podRate; }
        if(typeof obj.podFeedId === 'string' && /^[a-f0-9]{16}$/.test(obj.podFeedId)){ out.podFeedId = obj.podFeedId; }
        if(typeof obj.podEpisodeId === 'string' && /^[a-f0-9]{8,64}$/.test(obj.podEpisodeId)){ out.podEpisodeId = obj.podEpisodeId; }
        out.podTime = Math.max(0, Number(obj.podTime) || 0);
        if(typeof obj.podQuery === 'string'){ out.podQuery = obj.podQuery.replace(/\s+/g, ' ').trim().slice(0, 60); }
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
  if(S.tab === 'podcast'){ renderSubscriptions(); return; }
  if(D.sideTitle){ D.sideTitle.textContent = '我的歌单'; }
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
  S.podRowItems = [];
  if(S.tab === 'podcast'){ renderPodcastList(); return; }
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
  if(S.tab === 'podcast' && S.podView !== 'podcast'){
    for(var k = 0; k < nodes.length; k++){ nodes[k].className = 'trk'; }
    return;
  }
  if(S.tab === 'podcast' && S.podView === 'podcast'){
    var feedId = S.podcast ? S.podcast.feedId : '';
    for(var i = 0; i < nodes.length; i++){
      var ep = S.podRowItems[i];
      var podOn = !!(cur && ep && isPodTrack(cur) && cur.feedId === feedId && cur.episodeId === ep.id);
      nodes[i].className = podOn ? 'trk on' : 'trk';
      var pIdx = nodes[i].querySelector('.trk-idx');
      if(pIdx){ pIdx.textContent = podOn ? '♪' : String(i + 1); }
      var slot = nodes[i].querySelector('.trk-badge');
      if(slot){ fillPodBadge(slot, feedId, ep ? ep.id : ''); }
    }
    return;
  }
  for(var j = 0; j < nodes.length; j++){
    var node = nodes[j];
    var song = S.rowSongs[j];
    var on = !!(cur && song && !isPodTrack(cur) && song.id === cur.id);
    node.className = on ? 'trk on' : 'trk';
    var idxNode = node.querySelector('.trk-idx');
    if(idxNode){ idxNode.textContent = on ? '♪' : String(j + 1); }
  }
}

/* ---------------- 播客（公开 RSS 播客库） ---------------- */
function isPodTrack(track){ return !!(track && track.kind === 'podcast'); }

function sameTrack(a, b){
  if(!a || !b){ return false; }
  if(isPodTrack(a) || isPodTrack(b)){
    return isPodTrack(a) && isPodTrack(b) && a.feedId === b.feedId && a.episodeId === b.episodeId;
  }
  return a.id === b.id;
}

function progressKey(feedId, episodeId){
  return String(feedId || '') + '|' + String(episodeId || '');
}

function savedProgressOf(feedId, episodeId){
  var hit = S.podProgress[progressKey(feedId, episodeId)];
  if(hit){ return hit; }
  for(var i = 0; i < S.podRecent.length; i++){
    var p = S.podRecent[i];
    if(p.feedId === feedId && p.episodeId === episodeId){ return p; }
  }
  return null;
}

function episodeToTrack(ep, feed){
  feed = feed || {};
  var src = ep.source || 'rss';
  return {
    kind: 'podcast',
    id: 0,
    feedId: feed.feedId || '',
    episodeId: ep.id || '',
    name: ep.title || '未命名单集',
    artist: feed.title || '播客',
    album: ep.publishedAt || '',
    cover: ep.cover || feed.image || '',
    duration: (Number(ep.duration) || 0) * 1000,
    audioUrl: ep.audioUrl || '',
    source: src,
    needsUrl: src === 'netease',
    summary: ep.summary || '',
    link: ep.link || '',
    author: feed.author || '',
    podcastDesc: feed.description || ''
  };
}

function fetchPodUrl(track){
  return api('GET', '/podcast/url?feedId=' + encodeURIComponent((track && track.feedId) || '') +
    '&episodeId=' + encodeURIComponent((track && track.episodeId) || ''));
}

function subOfFeed(feedId){
  if(!feedId){ return null; }
  for(var i = 0; i < S.podcasts.length; i++){
    if(S.podcasts[i].feedId === feedId){ return S.podcasts[i]; }
  }
  return null;
}

function upsertPodcast(sub){
  if(!sub || !sub.feedId){ return; }
  var out = [sub];
  for(var i = 0; i < S.podcasts.length; i++){
    if(S.podcasts[i].feedId !== sub.feedId){ out.push(S.podcasts[i]); }
  }
  S.podcasts = out;
  S.podcastsLoaded = true;
}

function renderSubscriptions(){
  if(D.sideTitle){ D.sideTitle.textContent = '我的播客'; }
  clear(D.plList);
  D.plCount.textContent = S.podcasts.length ? (S.podcasts.length + ' 个') : '';
  if(S.podcastsLoading && !S.podcasts.length){
    D.plList.appendChild(el('div', 'empty', '正在读取订阅…'));
    return;
  }
  if(S.podcastsErr){
    var errBox = el('div', 'empty');
    errBox.appendChild(el('div', '', S.podcastsErr));
    var retry = el('button', 'btn sm', '重试');
    retry.type = 'button';
    retry.addEventListener('click', function(){ loadPodcasts(); });
    errBox.appendChild(retry);
    D.plList.appendChild(errBox);
    return;
  }
  if(!S.podcasts.length){
    D.plList.appendChild(el('div', 'empty', '还没有订阅播客\n在中间搜一个播客，或粘贴 RSS 地址添加'));
    return;
  }
  S.podcasts.forEach(function(p){
    var on = !!(S.podView === 'podcast' && S.podcast && S.podcast.feedId === p.feedId);
    var row = el('div', on ? 'pl-item pod on' : 'pl-item pod');
    var open = el('button', 'pl-open');
    open.type = 'button';
    open.title = p.title || '';
    var cover = el('span', 'pl-cover');
    if(p.image){ cover.appendChild(coverImg(p.image)); } else { cover.textContent = '🎙'; }
    var info = el('span', 'pl-info');
    info.appendChild(el('span', 'pl-name', p.title || '未命名播客'));
    info.appendChild(el('span', 'pl-sub', p.author || '播客'));
    open.appendChild(cover);
    open.appendChild(info);
    open.addEventListener('click', function(){ openPodcast(p.feedId, {}); });
    var del = el('button', 'pl-del', '✕');
    del.type = 'button';
    del.title = '取消订阅';
    del.setAttribute('aria-label', '取消订阅 ' + (p.title || ''));
    del.addEventListener('click', function(ev){
      if(ev && ev.stopPropagation){ ev.stopPropagation(); }
      unsubscribe(p);
    });
    row.appendChild(open);
    row.appendChild(del);
    D.plList.appendChild(row);
  });
}

function loadPodcasts(){
  if(S.podcastsLoading){ return; }
  S.podcastsLoading = true;
  S.podcastsErr = '';
  if(S.tab === 'podcast'){ renderSubscriptions(); }
  api('GET', '/podcast/subscriptions').then(function(d){
    S.podcastsLoading = false;
    S.podcastsLoaded = true;
    S.podcasts = Array.isArray(d.items) ? d.items : [];
    renderPlaylists();
    maybeRestorePodcast();
  }).catch(function(err){
    S.podcastsLoading = false;
    S.podcastsLoaded = true;
    S.podcastsErr = err.message || '读取订阅失败';
    renderPlaylists();
    maybeRestorePodcast();
  });
}

function loadPodRecent(){
  api('GET', '/podcast/progress?limit=30').then(function(d){
    var items = Array.isArray(d.items) ? d.items : [];
    S.podRecent = items;
    items.forEach(function(p){
      S.podProgress[progressKey(p.feedId, p.episodeId)] = p;
    });
    if(S.tab === 'podcast'){ renderList(); }
    if(S.tab === 'podcast' && S.podView === 'podcast'){ updateActiveRow(); }
  }).catch(function(){});
}

function loadPodProgress(feedId, done){
  if(!feedId){ if(done){ done(); } return; }
  api('GET', '/podcast/progress?limit=200&feedId=' + encodeURIComponent(feedId)).then(function(d){
    var items = Array.isArray(d.items) ? d.items : [];
    items.forEach(function(p){
      S.podProgress[progressKey(p.feedId, p.episodeId)] = p;
    });
    if(done){ done(); }
  }).catch(function(){ if(done){ done(); } });
}

function doPodSearch(q, opts){
  opts = opts || {};
  q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if(!q){ toast('先输入想搜的播客名称、主播或关键词。'); return; }
  S.podView = 'search';
  S.podcast = null;
  S.podItems = [];
  S.podSearch = {q: q, items: [], loading: true, err: '', notice: ''};
  S.prefs.podQuery = q;
  savePrefs();
  renderPlaylists();
  renderList();
  if(!opts.restore){ scrollMainIfNarrow(); }
  api('GET', '/podcast/search?q=' + encodeURIComponent(q) + '&limit=12&source=all').then(function(d){
    if(S.tab !== 'podcast' || S.podView !== 'search' || S.podSearch.q !== q){ return; }
    S.podSearch.loading = false;
    S.podSearch.items = Array.isArray(d.items) ? d.items : [];
    S.podSearch.err = '';
    S.podSearch.notice = d.notice || '';
    renderList();
  }).catch(function(err){
    if(S.tab !== 'podcast' || S.podView !== 'search' || S.podSearch.q !== q){ return; }
    S.podSearch.loading = false;
    S.podSearch.err = err.message || '搜索播客失败';
    S.podSearch.notice = '';
    renderList();
  });
}

function subscribe(item){
  if(!item || S.podBusyId){ return; }
  var body = item.source === 'netease'
    ? {source: 'netease', radioId: item.radioId}
    : (item.collectionId ? {collectionId: item.collectionId} : {feedUrl: item.feedUrl});
  var key = item.feedId || ('c' + item.collectionId);
  S.podBusyId = key;
  renderList();
  api('POST', '/podcast/subscribe', body).then(function(d){
    S.podBusyId = '';
    if(d.item){ upsertPodcast(d.item); }
    toast(d.existed ? '已经在订阅列表里了' : ('已订阅：' + ((d.item && d.item.title) || item.name || '播客')));
    renderPlaylists();
    renderList();
  }).catch(function(err){
    S.podBusyId = '';
    toast(err.message || '订阅失败');
    renderList();
  });
}

function addRssFeed(){
  var url = String((D.rssInput && D.rssInput.value) || '').replace(/\s+/g, '');
  if(!url){ toast('先粘贴播客的 RSS 地址'); return; }
  if(!/^https?:\/\//i.test(url)){ toast('RSS 地址要以 http:// 或 https:// 开头'); return; }
  if(S.podBusyId){ return; }
  S.podBusyId = 'rss';
  if(D.rssBtn){ D.rssBtn.disabled = true; D.rssBtn.textContent = '添加中…'; }
  api('POST', '/podcast/subscribe', {feedUrl: url}).then(function(d){
    S.podBusyId = '';
    if(D.rssBtn){ D.rssBtn.disabled = false; D.rssBtn.textContent = '添加 RSS'; }
    if(D.rssInput){ D.rssInput.value = ''; }
    if(d.item){ upsertPodcast(d.item); }
    renderPlaylists();
    renderList();
    toast(d.existed ? '已经在订阅列表里了' : ('已订阅：' + ((d.item && d.item.title) || '播客')));
    if(d.item){ openPodcast(d.item.feedId, {}); }
  }).catch(function(err){
    S.podBusyId = '';
    if(D.rssBtn){ D.rssBtn.disabled = false; D.rssBtn.textContent = '添加 RSS'; }
    toast(err.message || '添加 RSS 失败');
  });
}

function unsubscribe(sub){
  if(!sub || !sub.feedId){ return; }
  if(!window.confirm('取消订阅「' + (sub.title || '这个播客') + '」？\n已保存的收听进度会保留。')){ return; }
  api('POST', '/podcast/unsubscribe', {feedId: sub.feedId}).then(function(){
    S.podcasts = S.podcasts.filter(function(p){ return p.feedId !== sub.feedId; });
    if(S.podcast && S.podcast.feedId === sub.feedId){
      S.podcast = null;
      S.podItems = [];
      S.podView = '';
      S.prefs.podFeedId = '';
      S.prefs.podEpisodeId = '';
      savePrefs();
      renderList();
    }
    renderPlaylists();
    toast('已取消订阅');
  }).catch(function(err){
    toast(err.message || '取消订阅失败');
  });
}

function openPodcast(feedId, opts){
  opts = opts || {};
  if(!feedId){ return; }
  var known = subOfFeed(feedId);
  S.podView = 'podcast';
  S.podcast = known || {feedId: feedId, feedUrl: '', title: '', author: '', image: '', description: ''};
  S.podItems = [];
  S.podTotal = 0;
  S.podErr = '';
  S.podLoading = true;
  S.podTruncated = false;
  S.prefs.podFeedId = feedId;
  savePrefs();
  renderPlaylists();
  renderList();
  if(!opts.restore && !opts.episodeId){ scrollMainIfNarrow(); }
  loadPodProgress(feedId, function(){
    if(S.tab === 'podcast' && S.podView === 'podcast' && S.podcast && S.podcast.feedId === feedId){
      updateActiveRow();
    }
  });
  loadPodcastFeed(feedId, !!opts.refresh, function(){
    if(opts.episodeId){ openEpisodeById(opts.episodeId); }
    else if(opts.restore){ maybeRestorePodTrack(feedId); }
  });
}

function loadPodcastFeed(feedId, refresh, done){
  api('GET', '/podcast/feed?feedId=' + encodeURIComponent(feedId) + (refresh ? '&refresh=1' : '')).then(function(d){
    var same = (S.podView === 'podcast' && S.podcast && S.podcast.feedId === feedId);
    if(!same){
      if(refresh){ toast('单集已刷新'); }
      return;
    }
    S.podLoading = false;
    S.podcast = d.podcast || S.podcast;
    S.podItems = Array.isArray(d.items) ? d.items : [];
    S.podTotal = Number(d.total) || S.podItems.length;
    S.podTruncated = !!d.truncated;
    S.podErr = '';
    renderPlaylists();
    renderList();
    if(done){ done(d); }
  }).catch(function(err){
    var same = (S.podView === 'podcast' && S.podcast && S.podcast.feedId === feedId);
    if(!same){ return; }
    S.podLoading = false;
    S.podErr = err.message || '读取单集失败';
    renderList();
  });
}

function openEpisodeById(episodeId){
  if(!S.podcast || !episodeId){ return; }
  for(var i = 0; i < S.podItems.length; i++){
    if(S.podItems[i].id === episodeId){
      onEpisodeClick(i);
      return;
    }
  }
  toast('这一集不在最近的单集列表里');
}

function fillPodBadge(slot, feedId, episodeId){
  clear(slot);
  if(!feedId || !episodeId){ return; }
  var p = savedProgressOf(feedId, episodeId);
  if(!p){ return; }
  if(p.finished){
    slot.appendChild(el('span', 'badge', '已听完'));
  } else if(Number(p.position) > 15){
    var pct = Number(p.duration) > 0
      ? Math.min(99, Math.round(Number(p.position) / Number(p.duration) * 100)) : 0;
    slot.appendChild(el('span', 'badge paid', pct > 0 ? ('已听 ' + pct + '%') : ('听到 ' + fmtTime(p.position))));
  }
}

function makePodResultRow(item){
  var row = el('div', 'pod-row');
  var cover = el('div', 'pod-cover');
  if(item.cover){ cover.appendChild(coverImg(item.cover)); } else { cover.textContent = '🎙'; }
  row.appendChild(cover);
  var info = el('div', 'pod-info');
  info.appendChild(el('div', 'pod-name', item.name || '未命名播客'));
  var sub = [item.source === 'netease' ? '网易云音乐' : 'Apple 播客目录'];
  if(item.artist){ sub.push(item.artist); }
  if(item.genre){ sub.push(item.genre); }
  if(Number(item.episodeCount) > 0){ sub.push(item.episodeCount + ' 集'); }
  info.appendChild(el('div', 'pod-sub', sub.join(' · ')));
  row.appendChild(info);
  var act = el('div', 'pod-act');
  var subbed = item.feedId ? subOfFeed(item.feedId) : null;
  var key = item.feedId || ('c' + item.collectionId);
  var busy = S.podBusyId === key;
  var btn = el('button', subbed ? 'btn sm' : 'btn sm primary',
    busy ? '处理中…' : (subbed ? '打开' : '订阅'));
  btn.type = 'button';
  btn.disabled = !!busy || (!subbed && !item.collectionId && !item.feedUrl && !item.radioId);
  if(subbed){
    btn.addEventListener('click', function(){ openPodcast(subbed.feedId, {}); });
  } else {
    btn.addEventListener('click', function(){ subscribe(item); });
  }
  act.appendChild(btn);
  row.appendChild(act);
  return row;
}

function makeEpisodeRow(ep, idx){
  var btn = el('button', 'trk');
  btn.type = 'button';
  btn.title = ep.title || '';
  btn.appendChild(el('span', 'trk-idx', String(idx + 1)));
  var main = el('span', 'trk-main');
  var name = el('span', 'trk-name', ep.title || '未命名单集');
  var slot = el('span', 'trk-badge');
  fillPodBadge(slot, S.podcast ? S.podcast.feedId : '', ep.id);
  name.appendChild(slot);
  main.appendChild(name);
  main.appendChild(el('span', 'trk-sub', ep.publishedAt || '播客单集'));
  btn.appendChild(main);
  btn.appendChild(el('span', 'trk-dur', Number(ep.duration) > 0 ? fmtTime(ep.duration) : ''));
  btn.addEventListener('click', function(){ onEpisodeClick(idx); });
  return btn;
}

function makeRecentRow(p){
  var btn = el('button', 'trk');
  btn.type = 'button';
  btn.title = (p.episodeTitle || '') + (p.feedTitle ? ' - ' + p.feedTitle : '');
  btn.appendChild(el('span', 'trk-idx', p.finished ? '✓' : '▶'));
  var main = el('span', 'trk-main');
  main.appendChild(el('span', 'trk-name', p.episodeTitle || '未命名单集'));
  var sub = [p.feedTitle || '播客'];
  if(Number(p.duration) > 0){
    sub.push(Math.round(Math.min(100, Number(p.position) / Number(p.duration) * 100)) + '%');
  }
  if(p.finished){ sub.push('已听完'); }
  main.appendChild(el('span', 'trk-sub', sub.join(' · ')));
  btn.appendChild(main);
  btn.appendChild(el('span', 'trk-dur', Number(p.duration) > 0 ? fmtTime(p.duration) : ''));
  btn.addEventListener('click', function(){
    openPodcast(p.feedId, {episodeId: p.episodeId});
  });
  return btn;
}

function renderPodcastList(){
  if(S.podView === 'podcast'){
    var p = S.podcast || {};
    var row = el('div', 'lh-row');
    var cover = el('div', 'lh-cover');
    if(p.image){ cover.appendChild(coverImg(p.image)); } else { cover.textContent = '🎙'; }
    row.appendChild(cover);
    var info = el('div', 'lh-info');
    info.appendChild(el('h2', 'lh-title', p.title || (S.podLoading ? '正在读取播客…' : '播客')));
    if(!S.podLoading && !S.podErr){
      var sub = [];
      if(p.source === 'netease'){ sub.push('网易云音乐'); }
      if(p.author){ sub.push(p.author); }
      if(S.podTotal){ sub.push('共 ' + S.podTotal + ' 集'); }
      if(S.podTruncated){ sub.push('只显示最近 ' + S.podItems.length + ' 集'); }
      if(sub.length){ info.appendChild(el('p', 'lh-sub', sub.join(' · '))); }
      if(p.description){ info.appendChild(el('p', 'lh-desc', p.description)); }
    }
    row.appendChild(info);
    D.listHead.appendChild(podHomeBar());
    D.listHead.appendChild(row);
    if(S.podLoading){
      D.trackList.appendChild(el('div', 'empty', '正在加载单集…'));
      return;
    }
    if(S.podErr){
      var errBox = el('div', 'empty');
      errBox.appendChild(el('div', '', S.podErr));
      var retry = el('button', 'btn sm', '重试');
      retry.type = 'button';
      retry.addEventListener('click', function(){ openPodcast(p.feedId, {}); });
      errBox.appendChild(retry);
      D.trackList.appendChild(errBox);
      return;
    }
    if(!S.podItems.length){
      D.trackList.appendChild(el('div', 'empty', '这个播客的 RSS 里没有找到可播放的单集。'));
      return;
    }
    S.podItems.forEach(function(ep, idx){
      S.podRowItems[idx] = ep;
      D.trackList.appendChild(makeEpisodeRow(ep, idx));
    });
    updateActiveRow();
    var refreshBtn = el('button', 'btn sm', '刷新单集');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', function(){
      if(S.podLoading){ return; }
      S.podLoading = true;
      S.podErr = '';
      renderList();
      loadPodcastFeed(p.feedId, true, function(){ toast('单集已刷新'); });
    });
    D.listFoot.appendChild(refreshBtn);
    return;
  }
  if(S.podView === 'search'){
    var row2 = el('div', 'lh-row');
    var info2 = el('div', 'lh-info');
    info2.appendChild(el('h2', 'lh-title', '搜索播客'));
    info2.appendChild(el('p', 'lh-sub', '“' + S.podSearch.q + '” · 搜索网易云音乐 + Apple 播客目录（免费公开接口）'));
    if(S.podSearch.notice){ info2.appendChild(el('p', 'lh-sub', S.podSearch.notice)); }
    row2.appendChild(info2);
    D.listHead.appendChild(podHomeBar());
    D.listHead.appendChild(row2);
    if(S.podSearch.loading){
      D.trackList.appendChild(el('div', 'empty', '正在搜索播客…'));
      return;
    }
    if(S.podSearch.err){
      var errBox2 = el('div', 'empty');
      errBox2.appendChild(el('div', '', S.podSearch.err));
      var retry2 = el('button', 'btn sm', '重试');
      retry2.type = 'button';
      retry2.addEventListener('click', function(){ doPodSearch(S.podSearch.q, {}); });
      errBox2.appendChild(retry2);
      D.trackList.appendChild(errBox2);
      return;
    }
    if(!S.podSearch.items.length){
      D.trackList.appendChild(el('div', 'empty', '没有找到相关播客，换个关键词试试，或直接粘贴 RSS 地址添加。'));
      return;
    }
    S.podSearch.items.forEach(function(item){
      D.trackList.appendChild(makePodResultRow(item));
    });
    return;
  }
  var row3 = el('div', 'lh-row');
  var info3 = el('div', 'lh-info');
  info3.appendChild(el('h2', 'lh-title', '播客'));
  info3.appendChild(el('p', 'lh-sub', '订阅公开 RSS 播客：搜索或粘贴 RSS 地址，点开节目选单集播放，进度按账号保存'));
  row3.appendChild(info3);
  D.listHead.appendChild(row3);
  var recent = (S.podRecent || []).filter(function(p){ return Number(p.position) > 15 || p.finished; }).slice(0, 20);
  if(recent.length){
    D.trackList.appendChild(el('div', 'pod-sec', '继续收听'));
    recent.forEach(function(p){ D.trackList.appendChild(makeRecentRow(p)); });
  } else {
    D.trackList.appendChild(el('div', 'empty',
      '还没有收听记录。\n在顶部搜一个播客并点「订阅」，或粘贴播客的 RSS 地址添加；订阅后点开节目就能看到单集，点一集开始播放。'));
  }
}

function onEpisodeClick(idx){
  if(!S.podcast){ return; }
  var ep = S.podRowItems[idx] || S.podItems[idx];
  if(!ep){ return; }
  var feed = S.podcast;
  var queue = S.podItems.map(function(e){ return episodeToTrack(e, feed); });
  var index = idx;
  if(!queue[index] || queue[index].episodeId !== ep.id){
    queue = S.podRowItems.map(function(e){ return episodeToTrack(e, feed); });
  }
  var track = queue[index] || episodeToTrack(ep, feed);
  var saved = savedProgressOf(feed.feedId, ep.id);
  var startAt = 0;
  if(saved && !saved.finished && Number(saved.position) > 10){
    var dur = Number(saved.duration) || Number(ep.duration) || 0;
    if(!dur || Number(saved.position) < dur - 10){ startAt = Number(saved.position); }
  }
  playSong(track, queue, index, startAt);
}

function maybeRestorePodcast(){
  if(S.podRestored || S.tab !== 'podcast'){ return; }
  if(S.podView !== ''){ S.podRestored = true; return; }
  if(S.prefs.podFeedId){
    if(!S.podcastsLoaded){ return; }
    if(subOfFeed(S.prefs.podFeedId)){
      S.podRestored = true;
      openPodcast(S.prefs.podFeedId, {restore: true});
      return;
    }
  }
  S.podRestored = true;
  if(S.prefs.podQuery){
    if(D.podInput){ D.podInput.value = S.prefs.podQuery; }
    doPodSearch(S.prefs.podQuery, {restore: true});
  } else {
    renderList();
  }
}

function maybeRestorePodTrack(feedId){
  if(S.tab !== 'podcast' || !S.prefs.podEpisodeId){ return; }
  if(!S.podcast || S.podcast.feedId !== feedId){ return; }
  var idx = -1;
  for(var i = 0; i < S.podItems.length; i++){
    if(S.podItems[i].id === S.prefs.podEpisodeId){ idx = i; break; }
  }
  if(idx < 0){ return; }
  var queue = S.podItems.map(function(ep){ return episodeToTrack(ep, S.podcast); });
  preparePodTrack(queue[idx], queue, idx);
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

function syncMediaSessionSkip(){
  try{
    if(!('mediaSession' in navigator) || !navigator.mediaSession){ return; }
    var ms = navigator.mediaSession;
    var pod = !!(S.current && isPodTrack(S.current.song));
    ms.setActionHandler('seekbackward', pod ? function(){ skipBy(-15); } : null);
    ms.setActionHandler('seekforward', pod ? function(){ skipBy(15); } : null);
    ms.setActionHandler('seekto', pod ? function(details){
      if(!details || !isFinite(details.seekTime)){ return; }
      if(audio && audio.getAttribute('src')){
        try{ audio.currentTime = Math.max(0, Number(details.seekTime)); }catch(e){}
      }
    } : null);
  }catch(e){}
}

function updateNowPlaying(){
  clear(D.plCover);
  if(!S.current){
    D.plCover.appendChild(el('span', '', '♪'));
    D.plName.textContent = '还没有在播放';
    D.plArtist.textContent = '点歌单、搜索结果或播客单集开始播放';
    document.title = '网易云音乐';
    return;
  }
  var song = S.current.song;
  if(song.cover){ D.plCover.appendChild(coverImg(song.cover)); }
  else { D.plCover.appendChild(el('span', '', '♪')); }
  var pod = isPodTrack(song);
  D.plName.textContent = song.name || (pod ? '播客单集' : '未知歌曲');
  var sub = pod ? [song.artist || '播客'] : [song.artist || '未知歌手'];
  if(song.album){ sub.push(song.album); }
  D.plArtist.textContent = sub.join(' · ');
  document.title = (song.name || '播放中') + ' - 网易云音乐';
}

function audioMatchesTrack(track){
  if(!track || !audio || !isPodTrack(track)){ return false; }
  var attr = audio.getAttribute('src') || '';
  if(!attr){ return false; }
  if(attr === track.audioUrl){ return true; }
  try{
    return new URL(attr, location.href).href === new URL(track.audioUrl, location.href).href;
  }catch(e){
    return audio.src === track.audioUrl;
  }
}

function applyRate(){
  var pod = !!(S.current && isPodTrack(S.current.song));
  var rate = pod ? (Number(S.prefs.podRate) || 1) : 1;
  try{
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  }catch(e){}
  if(D.rateSel){
    var label = (Math.round(rate * 100) / 100) + '×';
    if(String(D.rateSel.value) !== String(rate)){ D.rateSel.value = String(rate); }
    D.rateSel.title = '播放速度：' + label;
    D.rateSel.setAttribute('aria-label', '播放速度：' + label);
  }
}

function setRate(value){
  var rate = Number(value);
  if(RATES.indexOf(rate) < 0){ rate = 1; }
  S.prefs.podRate = rate;
  savePrefs();
  applyRate();
  toast('播放速度：' + rate + '×');
}

function skipBy(delta){
  if(!S.current || !audio || !isPodTrack(S.current.song)){ return; }
  if(!audio.getAttribute('src') || S.loadingUrl){ return; }
  var track = S.current.song;
  var dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (Number(track.duration) / 1000 || 0);
  var t = (audio.currentTime || 0) + delta;
  if(t < 0){ t = 0; }
  if(dur > 0 && t > dur){ t = dur; }
  try{ audio.currentTime = t; }catch(e){}
  D.curTime.textContent = fmtTime(t);
  D.seekBar.value = String(Math.floor(t));
  savePodProgress(track, t, dur, dur > 0 && t >= dur - 3, false);
  S.prefs.podTime = Math.floor(t);
  savePrefs();
  toast(delta < 0 ? '后退 15 秒' : '前进 15 秒');
}

function savePodProgress(track, position, duration, finished, keepalive){
  if(!isPodTrack(track) || !track.feedId || !track.episodeId){ return; }
  var pos = Math.max(0, Number(position) || 0);
  var dur = Math.max(0, Number(duration) || 0);
  if(dur > 0 && pos > dur){ pos = dur; }
  var fin = !!finished || (dur > 0 && pos >= dur - 3);
  var item = {
    feedId: track.feedId, episodeId: track.episodeId,
    feedTitle: track.artist || '', episodeTitle: track.name || '',
    position: pos, duration: dur, finished: fin,
    updatedAt: new Date().toISOString()
  };
  S.podProgress[progressKey(track.feedId, track.episodeId)] = item;
  S.podRecent = [item].concat(S.podRecent.filter(function(p){
    return !(p.feedId === item.feedId && p.episodeId === item.episodeId);
  })).slice(0, 30);
  var payload = {
    feedId: track.feedId, episodeId: track.episodeId,
    position: pos, duration: dur, finished: fin,
    episodeTitle: track.name || '', feedTitle: track.artist || ''
  };
  try{
    if(keepalive){
      fetch(API + '/podcast/progress', {
        method: 'POST', credentials: 'same-origin', keepalive: true,
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload)
      }).catch(function(){});
    } else {
      api('POST', '/podcast/progress', payload).catch(function(){});
    }
  }catch(e){}
}

function flushCurrentPod(keepalive){
  if(!S.current || !audio){ return; }
  var track = S.current.song;
  if(!isPodTrack(track)){ return; }
  if(!audioMatchesTrack(track)){ return; }
  var pos = Number(audio.currentTime);
  if(!isFinite(pos) || pos <= 0.5){ return; }
  var dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (Number(track.duration) / 1000 || 0);
  if(dur > 0 && pos > dur){ pos = dur; }
  savePodProgress(track, pos, dur, dur > 0 && pos >= dur - 3, !!keepalive);
  S.prefs.podTime = Math.floor(pos);
  savePrefs();
  if(S.tab === 'podcast' && S.podView === 'podcast'){ updateActiveRow(); }
}

function updatePlayerUi(){
  var pod = !!(S.current && isPodTrack(S.current.song));
  if(D.qualitySel){ D.qualitySel.hidden = pod; }
  if(D.back15Btn){ D.back15Btn.hidden = !pod; }
  if(D.fwd15Btn){ D.fwd15Btn.hidden = !pod; }
  if(D.rateSel){ D.rateSel.hidden = !pod; }
  applyRate();
  syncMediaSessionSkip();
  setLyricOpenLabels();
}

function startAudio(track, url, target, token){
  if(!url){
    setBusy(false);
    setPlaying(false);
    toast('没有可播放的音频地址');
    return;
  }
  try{
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }catch(e){}
  D.curTime.textContent = target > 0.5 ? fmtTime(target) : '00:00';
  D.durTime.textContent = '00:00';
  D.seekBar.value = String(Math.floor(target > 0.5 ? target : 0));
  D.seekBar.max = '100';
  audio.src = url;
  applyRate();
  if(target > 0.5){
    var onMeta = function(){
      audio.removeEventListener('loadedmetadata', onMeta);
      if(token !== S.playToken || !S.current || !sameTrack(S.current.song, track)){ return; }
      try{
        var dur = isFinite(audio.duration) ? audio.duration : 0;
        audio.currentTime = Math.max(0, Math.min(target, dur > 1 ? dur - 1 : target));
      }catch(e){}
    };
    audio.addEventListener('loadedmetadata', onMeta);
  }
  setBusy(false);
  var p = audio.play();
  if(p && typeof p.catch === 'function'){
    p.catch(function(err){
      if(token !== S.playToken){ return; }
      setPlaying(false);
      if(err && err.name === 'NotAllowedError'){
        toast('浏览器拦住了自动播放，点一下播放键继续');
      } else if(isPodTrack(track)){
        toast('播客音频加载失败，可能音频源不允许跨站播放或已失效');
      } else {
        toast('播放失败，请重试或换一首歌');
      }
    });
  }
}

function playSong(song, queue, index, startAt, keepRetry){
  if(!song){ return; }
  queue = (queue && queue.length) ? queue : [song];
  index = (typeof index === 'number' && index >= 0) ? index : 0;
  if(!keepRetry){ S.retried = false; }
  S.podPrepared = false;
  var prev = S.current ? S.current.song : null;
  if(prev && isPodTrack(prev) && !sameTrack(prev, song)){
    flushCurrentPod(false);
  }
  S.current = {song: song, queue: queue, index: index};
  var pod = isPodTrack(song);
  if(pod){
    S.prefs.podFeedId = song.feedId || '';
    S.prefs.podEpisodeId = song.episodeId || '';
    S.prefs.podTime = 0;
    S.prefs.trackId = 0;
    S.prefs.time = 0;
  } else {
    S.prefs.trackId = song.id;
    S.prefs.time = 0;
  }
  savePrefs();
  updateNowPlaying();
  updateActiveRow();
  updatePlayerUi();
  setMediaMeta(song);
  fetchLyric(song);
  var token = ++S.playToken;
  var target = Number(startAt) || 0;
  if(pod){
    if(song.needsUrl){
      // 网易云源：直链约 20 分钟过期，每次播放都按需解析（重试 / 自动下一集也走这里）
      setBusy(true);
      fetchPodUrl(song).then(function(d){
        if(token !== S.playToken || !S.current || !sameTrack(S.current.song, song)){ return; }
        if(!d || !d.url){ setBusy(false); setPlaying(false); toast('这一集暂时拿不到播放地址'); return; }
        song.audioUrl = d.url;
        startAudio(song, d.url, target, token);
      }).catch(function(err){
        if(token !== S.playToken){ return; }
        setBusy(false);
        setPlaying(false);
        toast((err && err.message) || '获取播放地址失败');
      });
      return;
    }
    if(!song.audioUrl){ setPlaying(false); toast('这一集没有可播放的音频地址'); return; }
    startAudio(song, song.audioUrl, target, token);
    return;
  }
  try{
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }catch(e){}
  D.curTime.textContent = '00:00';
  D.durTime.textContent = '00:00';
  D.seekBar.value = '0';
  D.seekBar.max = '100';
  setBusy(true);
  api('GET', '/song/url?id=' + encodeURIComponent(song.id) + '&level=' + encodeURIComponent(S.prefs.quality)).then(function(d){
    if(token !== S.playToken){ return; }
    setBusy(false);
    if(d.trial){ toast('这首歌当前只能播放试听片段'); }
    startAudio(song, d.url, target, token);
  }).catch(function(err){
    if(token !== S.playToken){ return; }
    setBusy(false);
    setPlaying(false);
    toast(err.message || '获取播放地址失败');
  });
}

function retryCurrent(){
  if(!S.current){ return; }
  var pod = isPodTrack(S.current.song);
  if(S.retried){
    try{
      audio.removeAttribute('src');
      audio.load();
    }catch(e){}
    setPlaying(false);
    toast(pod ? '播客音频加载失败，可能音频源访问受限或已失效' : '播放失败，请换一首试试');
    return;
  }
  S.retried = true;
  var t = (audio && isFinite(audio.currentTime)) ? audio.currentTime : 0;
  playSong(S.current.song, S.current.queue, S.current.index, t, true);
}

function togglePlay(){
  if(!S.current){ toast('先从歌单、搜索结果或播客里点一首开始播放'); return; }
  if(S.loadingUrl){ return; }
  if(!audio.getAttribute('src')){
    playSong(S.current.song, S.current.queue, S.current.index, 0);
    return;
  }
  if(audio.paused){
    S.podPrepared = false;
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
  var song = S.current.song;
  if(isPodTrack(song)){
    var pdur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (Number(song.duration) / 1000 || 0);
    savePodProgress(song, pdur, pdur, true, false);
    S.prefs.podTime = 0;
    savePrefs();
    if(S.tab === 'podcast' && S.podView === 'podcast'){ updateActiveRow(); }
    if(S.prefs.mode === 'one'){
      try{ audio.currentTime = 0; }catch(e){}
      var pp = audio.play();
      if(pp && typeof pp.catch === 'function'){ pp.catch(function(){ setPlaying(false); }); }
      return;
    }
    var q = S.current.queue;
    var idx = S.current.index;
    if(S.prefs.mode === 'shuffle' && q.length > 1){
      var ns = nextIndex(q, idx, true);
      playSong(q[ns], q, ns, 0);
      return;
    }
    if(idx + 1 < q.length){
      playSong(q[idx + 1], q, idx + 1, 0);
      return;
    }
    setPlaying(false);
    toast('这个播客的单集都播完了');
    return;
  }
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
  var song = S.current ? S.current.song : null;
  var now = Date.now();
  if(song && isPodTrack(song)){
    if(now - S.lastPodSave > 8000){
      S.lastPodSave = now;
      if(cur > 0.5){
        var dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (Number(song.duration) / 1000 || 0);
        savePodProgress(song, cur, dur, false, false);
      }
    }
    if(now - S.lastSave > 4000){
      S.lastSave = now;
      S.prefs.podTime = Math.floor(cur);
      savePrefs();
    }
    return;
  }
  syncLyric(cur);
  if(song && now - S.lastSave > 4000){
    S.lastSave = now;
    S.prefs.time = Math.floor(cur);
    savePrefs();
  }
}

function bindAudio(){
  audio.addEventListener('play', function(){ setPlaying(true); });
  audio.addEventListener('pause', function(){
    setPlaying(false);
    if(S.current && isPodTrack(S.current.song) && audioMatchesTrack(S.current.song)){
      flushCurrentPod(true);
    }
  });
  audio.addEventListener('ended', onEnded);
  audio.addEventListener('timeupdate', onTimeUpdate);
  audio.addEventListener('loadedmetadata', function(){
    var dur = (isFinite(audio.duration) && audio.duration > 0) ? Math.floor(audio.duration) : 0;
    D.durTime.textContent = fmtTime(dur);
    D.seekBar.max = dur > 0 ? String(dur) : '100';
    if(S.seeking && dur > 0){
      D.seekBar.value = String(Math.min(Number(D.seekBar.value) || 0, dur));
    }
    if(S.current && isPodTrack(S.current.song)){ applyRate(); }
  });
  audio.addEventListener('error', function(){
    if(!S.current || !audio.getAttribute('src')){ return; }
    if(S.podPrepared){ setPlaying(false); return; }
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
    err: data.err || '', active: -1, kind: 'music'
  };
  setLyricOpenLabels();
  renderLyric();
  if(audio && S.current && !isPodTrack(S.current.song) && S.current.song.id === id){
    syncLyric(audio.currentTime || 0, true);
  }
}

function applyPodcastSummary(track){
  if(!track || !isPodTrack(track)){ return; }
  S.lyric = {
    id: track.episodeId || '', state: 'podcast', rows: [], pure: false, err: '', active: -1,
    kind: 'podcast', summary: track.summary || '', podcastDesc: track.podcastDesc || '',
    meta: {
      podcast: track.artist || '',
      date: track.album || '',
      duration: Number(track.duration) ? fmtDur(track.duration) : '',
      author: track.author || ''
    }
  };
  setLyricOpenLabels();
  renderLyric();
}

function fetchLyric(song){
  if(!song){ return; }
  if(isPodTrack(song)){
    applyPodcastSummary(song);
    return;
  }
  var id = song.id;
  if(S.lyricCache[id]){
    applyLyric(id, S.lyricCache[id]);
    return;
  }
  applyLyric(id, {state: 'loading', rows: [], pure: false, err: ''});
  api('GET', '/lyric?id=' + encodeURIComponent(id)).then(function(d){
    var data = {state: 'ok', rows: buildLyric(d), pure: !!d.pure, err: ''};
    S.lyricCache[id] = data;
    if(S.current && !isPodTrack(S.current.song) && S.current.song.id === id){ applyLyric(id, data); }
  }).catch(function(err){
    var data = {state: 'error', rows: [], pure: false, err: err.message || '歌词加载失败'};
    if(S.current && !isPodTrack(S.current.song) && S.current.song.id === id){ applyLyric(id, data); }
  });
}

function renderPodcastSummary(){
  var meta = S.lyric.meta || {};
  var box = el('div', 'ep-meta');
  if(meta.podcast){ box.appendChild(el('div', 'ep-pod', meta.podcast)); }
  var sub = [];
  if(meta.date){ sub.push(meta.date); }
  if(meta.duration){ sub.push(meta.duration); }
  if(meta.author){ sub.push(meta.author); }
  if(sub.length){ box.appendChild(el('div', 'mini', sub.join(' · '))); }
  D.lyricBox.appendChild(box);
  D.lyricBox.appendChild(el('p', 'ep-desc', S.lyric.summary || '这一集没有提供简介。'));
  if(S.lyric.podcastDesc){
    D.lyricBox.appendChild(el('p', 'ep-desc ep-pod-desc', '播客介绍：' + S.lyric.podcastDesc));
  }
}

function renderLyric(){
  clear(D.lyricBox);
  S.lyricEls = [];
  if(!S.current){
    D.lyricBox.appendChild(el('div', 'ly-empty', '播放歌曲后这里会显示歌词，播放播客单集后这里会显示节目简介。'));
    return;
  }
  if(S.lyric.kind === 'podcast'){
    renderPodcastSummary();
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

function setLyricOpenLabels(){
  var pod = !!(S.current && isPodTrack(S.current.song));
  var open = lyricVisible();
  var base = pod ? '节目简介' : '歌词';
  if(D.lyricBtn){
    D.lyricBtn.textContent = pod ? '介' : '词';
    D.lyricBtn.title = (open ? '收起' : '显示') + base;
    D.lyricBtn.setAttribute('aria-label', (open ? '收起' : '显示') + base);
  }
  if(D.lyricTitle){
    var name = S.current && S.current.song ? (S.current.song.name || '') : '';
    D.lyricTitle.textContent = name ? (base + ' · ' + name) : base;
  }
}

function setLyricOpen(open){
  S.prefs.lyric = !!open;
  savePrefs();
  document.body.classList.toggle('show-lyric', !!open);
  if(D.lyricBtn){
    D.lyricBtn.className = open ? 'pbtn on' : 'pbtn';
    D.lyricBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
  }
  setLyricOpenLabels();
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

/* ---------------- 页签：听歌 / 播客 ---------------- */
function applyTabUi(){
  var pod = S.tab === 'podcast';
  document.body.classList.toggle('tab-podcast', pod);
  if(D.tabMusic){
    D.tabMusic.className = pod ? 'mu-tab' : 'mu-tab on';
    D.tabMusic.setAttribute('aria-selected', pod ? 'false' : 'true');
  }
  if(D.tabPodcast){
    D.tabPodcast.className = pod ? 'mu-tab on' : 'mu-tab';
    D.tabPodcast.setAttribute('aria-selected', pod ? 'true' : 'false');
  }
  if(D.searchForm){ D.searchForm.hidden = pod; }
  if(D.podPanel){ D.podPanel.hidden = !pod; }
}

function setTab(tab){
  tab = (tab === 'podcast') ? 'podcast' : 'music';
  if(S.tab === tab){ return; }
  S.tab = tab;
  S.prefs.tab = tab;
  savePrefs();
  applyTabUi();
  if(tab === 'podcast'){
    if(!S.podcastsLoaded){ loadPodcasts(); } else { renderPlaylists(); maybeRestorePodcast(); }
    loadPodRecent();
    renderList();
  } else {
    renderPlaylists();
    renderList();
  }
  updateActiveRow();
}

function podHomeBar(){
  var bar = el('div', 'pod-bar');
  var back = el('button', 'btn sm ghost', '← 播客首页');
  back.type = 'button';
  back.addEventListener('click', goPodHome);
  bar.appendChild(back);
  return bar;
}

function goPodHome(){
  S.podView = '';
  S.podcast = null;
  S.podItems = [];
  S.podTotal = 0;
  S.podErr = '';
  S.podLoading = false;
  S.podTruncated = false;
  S.prefs.podQuery = '';
  savePrefs();
  renderPlaylists();
  renderList();
  loadPodRecent();
  scrollMainIfNarrow();
}

/* ---------------- 恢复上次播放 ---------------- */
function preparePodTrack(track, queue, index){
  if(!track || (!track.audioUrl && !track.needsUrl)){ return; }
  S.current = {song: track, queue: (queue && queue.length) ? queue : [track], index: index || 0};
  S.retried = false;
  var saved = savedProgressOf(track.feedId, track.episodeId);
  var startAt = 0;
  if(saved){
    if(!saved.finished && Number(saved.position) > 10){
      var sdur = Number(saved.duration) || (Number(track.duration) / 1000) || 0;
      if(!sdur || Number(saved.position) < sdur - 10){ startAt = Number(saved.position); }
    }
  } else if(Number(S.prefs.podTime) > 10){
    startAt = Number(S.prefs.podTime);
  }
  S.prefs.podFeedId = track.feedId || '';
  S.prefs.podEpisodeId = track.episodeId || '';
  S.prefs.podTime = Math.floor(startAt);
  S.prefs.trackId = 0;
  S.prefs.time = 0;
  savePrefs();
  updateNowPlaying();
  updatePlayerUi();
  updateActiveRow();
  setMediaMeta(track);
  fetchLyric(track);
  var totalSec = Math.floor(Number(track.duration) / 1000) || 0;
  D.curTime.textContent = fmtTime(startAt);
  D.durTime.textContent = totalSec > 0 ? fmtTime(totalSec) : '00:00';
  D.seekBar.value = String(Math.floor(startAt));
  D.seekBar.max = String(totalSec > 0 ? totalSec : 100);
  var token = ++S.playToken;
  try{
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }catch(e){}
  S.podPrepared = true;
  applyRate();
  var attach = function(url){
    try{
      audio.src = url;
      audio.load();
    }catch(e){}
    applyRate();
    if(startAt > 0.5){
      var onMeta = function(){
        audio.removeEventListener('loadedmetadata', onMeta);
        if(token !== S.playToken || !S.current || !sameTrack(S.current.song, track)){ return; }
        try{
          var dur = isFinite(audio.duration) ? audio.duration : 0;
          if(audioMatchesTrack(track)){
            audio.currentTime = Math.max(0, Math.min(startAt, dur > 1 ? dur - 1 : startAt));
          }
        }catch(e){}
      };
      audio.addEventListener('loadedmetadata', onMeta);
    }
  };
  if(track.needsUrl){
    // 网易云源：先按需解析直链再挂到 audio 上（保持暂停，等用户点播放）
    fetchPodUrl(track).then(function(d){
      if(token !== S.playToken || !S.current || !sameTrack(S.current.song, track)){ return; }
      if(!d || !d.url){ return; }
      track.audioUrl = d.url;
      attach(d.url);
      setPlaying(false);
    }).catch(function(){});
  } else {
    attach(track.audioUrl);
  }
  setPlaying(false);
  try{
    if('mediaSession' in navigator && navigator.mediaSession){ navigator.mediaSession.playbackState = 'paused'; }
  }catch(e){}
}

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
  if(S.tab === 'podcast'){ return; }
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
  if(D.back15Btn){ D.back15Btn.addEventListener('click', function(){ skipBy(-15); }); }
  if(D.fwd15Btn){ D.fwd15Btn.addEventListener('click', function(){ skipBy(15); }); }
  if(D.rateSel){ D.rateSel.addEventListener('change', function(){ setRate(D.rateSel.value); }); }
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
    if(S.current && isPodTrack(S.current.song) && audioMatchesTrack(S.current.song)){
      var dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (Number(S.current.song.duration) / 1000 || 0);
      savePodProgress(S.current.song, v, dur, dur > 0 && v >= dur - 3, false);
      S.prefs.podTime = Math.floor(v);
      savePrefs();
    }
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
    if(S.current && !isPodTrack(S.current.song) && audio.getAttribute('src') && !audio.paused){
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
    plList: $('plList'), plCount: $('plCount'), sideTitle: $('sideTitle'),
    tabMusic: $('tabMusic'), tabPodcast: $('tabPodcast'),
    podPanel: $('podPanel'), podForm: $('podForm'), podInput: $('podInput'), podBtn: $('podBtn'),
    rssForm: $('rssForm'), rssInput: $('rssInput'), rssBtn: $('rssBtn'),
    searchForm: $('searchForm'), searchInput: $('searchInput'), searchBtn: $('searchBtn'),
    listHead: $('listHead'), trackList: $('trackList'), listFoot: $('listFoot'),
    lyricCard: $('lyricCard'), lyricTitle: $('lyricTitle'), lyricBox: $('lyricBox'), lyricClose: $('lyricClose'),
    plCover: $('plCover'), plName: $('plName'), plArtist: $('plArtist'),
    modeBtn: $('modeBtn'), prevBtn: $('prevBtn'), playBtn: $('playBtn'), nextBtn: $('nextBtn'),
    back15Btn: $('back15Btn'), fwd15Btn: $('fwd15Btn'), rateSel: $('rateSel'),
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
  S.tab = S.prefs.tab === 'podcast' ? 'podcast' : 'music';
  D.qualitySel.value = S.prefs.quality;
  if(D.rateSel){ D.rateSel.value = String(Number(S.prefs.podRate) || 1); }
  D.volBar.value = String(Math.round(S.prefs.volume * 100));
  try{ audio.volume = S.prefs.volume; }catch(e){}
  renderMode();
  renderAccount();
  applyTabUi();
  renderPlaylists();
  renderList();
  updateNowPlaying();
  updatePlayerUi();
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
  if(D.tabMusic){ D.tabMusic.addEventListener('click', function(){ setTab('music'); }); }
  if(D.tabPodcast){ D.tabPodcast.addEventListener('click', function(){ setTab('podcast'); }); }
  if(D.podForm){
    D.podForm.addEventListener('submit', function(ev){
      ev.preventDefault();
      doPodSearch(D.podInput.value, {});
    });
  }
  if(D.rssForm){
    D.rssForm.addEventListener('submit', function(ev){
      ev.preventDefault();
      addRssFeed();
    });
  }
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
    if(!S.current || !audio){ return; }
    if(isPodTrack(S.current.song)){
      flushCurrentPod(true);
    } else if(audio.currentTime > 0){
      S.prefs.time = Math.floor(audio.currentTime);
      savePrefs();
    }
  });
  document.addEventListener('visibilitychange', function(){
    if(document.visibilityState === 'hidden'){ flushCurrentPod(true); }
  });
  if(S.tab === 'podcast'){
    if(D.podInput && S.prefs.podQuery){ D.podInput.value = S.prefs.podQuery; }
    loadPodcasts();
    loadPodRecent();
  }
  loadStatus();
}

if(document.readyState === 'loading'){
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
})();
