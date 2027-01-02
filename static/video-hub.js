/* 视频制作合并页：AI 文生视频（本页）/ 视频小工具 / 动画制作 三个页签。
   视频小工具、动画制作各自是完整页面，整页装在 iframe 里（?embed=1 时它们会藏掉自己的顶栏）。
   从阅读助手 / 出题小工具跳过来时带的 from=kb|quiz、auto=1 和记录 id r 要原样透传给动画页面。 */
(function () {
  'use strict';

  var TABS = ['vgen', 'tools', 'animation'];
  var FRAMES = {
    tools: { id: 'toolsFrame', stage: 'toolsStage', url: '/video-tools?embed=1' },
    animation: { id: 'animationFrame', stage: 'animationStage', url: '/animation?embed=1' }
  };
  var root = document.documentElement;
  var tabs = document.querySelectorAll('.hub-tab[data-tab]');

  function $(id) { return document.getElementById(id); }

  function param(name) {
    try { return new URLSearchParams(location.search).get(name) || ''; } catch (e) { return ''; }
  }

  function forwardQuery(key) {
    // 动画制作：from=kb|quiz + auto=1 是讲解稿交接（sessionStorage 同源共享），r 是回看某条作品
    var names = key === 'animation' ? ['r', 'from', 'auto'] : [];
    var search = '';
    names.forEach(function (name) {
      var value = param(name);
      if (value) { search += '&' + name + '=' + encodeURIComponent(value); }
    });
    return search;
  }

  function ensureFrame(key) {
    var conf = FRAMES[key];
    if (!conf) { return; }
    var frame = $(conf.id);
    if (!frame || frame.getAttribute('src')) { return; }
    frame.setAttribute('src', conf.url + forwardQuery(key));
  }

  function writeUrl(key, dropHandoff) {
    try {
      var url = new URL(location.href);
      if (key === 'vgen') { url.searchParams.delete('tab'); }
      else { url.searchParams.set('tab', key); }
      if (dropHandoff) {
        url.searchParams.delete('from');
        url.searchParams.delete('auto');
        if (key !== 'animation') { url.searchParams.delete('r'); }
      }
      history.replaceState(null, '', url.pathname +
        (url.search ? '?' + url.searchParams.toString() : '') + url.hash);
    } catch (e) { /* 忽略 */ }
  }

  function show(key, keepUrl) {
    if (TABS.indexOf(key) < 0) { key = 'vgen'; }
    root.setAttribute('data-tab', key);
    if (document.body) { document.body.setAttribute('data-tab', key); }
    Array.prototype.forEach.call(tabs, function (b) {
      var on = b.getAttribute('data-tab') === key;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    Object.keys(FRAMES).forEach(function (name) {
      var stage = $(FRAMES[name].stage);
      if (stage) { stage.hidden = name !== key; }
    });
    if (key !== 'vgen') { ensureFrame(key); }
    if (!keepUrl) { writeUrl(key, true); }
  }

  Array.prototype.forEach.call(tabs, function (b) {
    b.addEventListener('click', function () { show(b.getAttribute('data-tab')); });
  });

  var initial = param('tab');
  if (TABS.indexOf(initial) < 0) { initial = 'vgen'; }
  show(initial, true);
  // from / auto 是一次性交接参数：iframe 的 src 已经带上了，外壳地址里去掉，避免刷新重复触发；
  // r 留在地址里，刷新还能直接打开那条作品。
  if (initial !== 'vgen') { writeUrl(initial, true); }
})();
