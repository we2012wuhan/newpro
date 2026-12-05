/*
 * 视频下载 · 独立小工具
 * =====================
 * 粘贴作品链接或完整分享文案 -> 前端先粗识别平台 -> POST /video-download/api/parse
 * -> 服务端复用内容实验室的 RedFox 下载核心 -> 返回 /video-download/api/file/<token>。
 *
 * 所有来自服务端的文字都走 textContent / createElement，不拼 innerHTML。
 */
(() => {
  'use strict';

  const state = { status: null, busy: false };

  const PLATFORMS = {
    xiaohongshu: { label: '小红书', pill: 'xhs' },
    douyin: { label: '抖音', pill: 'dy' },
    bilibili: { label: '哔哩哔哩', pill: 'bili' },
    kuaishou: { label: '快手', pill: 'ks' },
    shipinhao: { label: '视频号', pill: 'sph' },
    weibo: { label: '微博', pill: 'weibo' },
    jinritoutiao: { label: '今日头条', pill: 'toutiao' },
    tiktok: { label: 'TikTok', pill: 'tiktok' },
    youtube: { label: 'YouTube', pill: 'youtube' },
    instagram: { label: 'Instagram', pill: 'instagram' },
    x: { label: 'X（推特）', pill: 'x' },
    gongzhonghao: { label: '公众号', pill: 'gzh' },
    zhihu: { label: '知乎', pill: 'zhihu' },
    baijiahao: { label: '百家号', pill: 'baijiahao' },
  };

  // 顺序有意义：先匹配更具体的主机名（mp.weixin.qq.com 在 weixin.qq.com 前面）。
  const HOSTS = [
    ['mp.weixin.qq.com', 'gongzhonghao', false],
    ['weixin.qq.com', 'shipinhao', true],
    ['xiaohongshu.com', 'xiaohongshu', true],
    ['xhslink.com', 'xiaohongshu', true],
    ['xhslink.cn', 'xiaohongshu', true],
    ['douyin.com', 'douyin', true],
    ['iesdouyin.com', 'douyin', true],
    ['bilibili.com', 'bilibili', true],
    ['b23.tv', 'bilibili', true],
    ['kuaishou.com', 'kuaishou', true],
    ['weibo.com', 'weibo', true],
    ['weibo.cn', 'weibo', true],
    ['t.cn', 'weibo', true],
    ['toutiao.com', 'jinritoutiao', false],
    ['tiktok.com', 'tiktok', false],
    ['youtube.com', 'youtube', false],
    ['youtu.be', 'youtube', false],
    ['instagram.com', 'instagram', false],
    ['x.com', 'x', false],
    ['twitter.com', 'x', false],
    ['zhihu.com', 'zhihu', false],
    ['baijiahao.baidu.com', 'baijiahao', false],
  ];

  const SUPPORTED = ['douyin', 'bilibili', 'xiaohongshu', 'kuaishou', 'shipinhao', 'weibo'];

  const refs = {};
  let toastTimer = 0;

  function cacheRefs() {
    [
      'budgetPill', 'statusBanner', 'downloadForm', 'downloadUrl', 'downloadDetected',
      'downloadBtn', 'downloadCostHint', 'downloadEmpty', 'downloadResult',
      'dlBadges', 'dlTitle', 'dlMeta', 'dlPreview', 'dlActions', 'videoToast',
    ].forEach((id) => { refs[id] = document.getElementById(id); });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function toast(message, kind) {
    const node = refs.videoToast;
    if (!node) return;
    node.textContent = String(message || '');
    node.className = 'toast show' + (kind === 'err' ? ' err' : '');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      node.className = 'toast' + (kind === 'err' ? ' err' : '');
    }, 3000);
  }

  async function api(path, options = {}) {
    const opts = Object.assign({}, options);
    opts.headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    let resp;
    try {
      resp = await fetch(path, opts);
    } catch (error) {
      throw new Error('连不上服务端，请检查网络后重试');
    }
    let data = null;
    try {
      data = await resp.json();
    } catch (error) {
      data = null;
    }
    if (!resp.ok) {
      let message = (data && (data.detail || data.message)) || ('请求失败（' + resp.status + '）');
      if (typeof message !== 'string') message = JSON.stringify(message);
      throw new Error(message);
    }
    return data || {};
  }

  function busy(button, on, text) {
    if (!button) return;
    if (on) {
      if (!button.dataset.label) button.dataset.label = button.textContent;
      button.disabled = true;
      button.textContent = text || '处理中…';
    } else {
      button.disabled = false;
      if (button.dataset.label) {
        button.textContent = button.dataset.label;
        delete button.dataset.label;
      }
    }
  }

  function money(value) {
    const n = Number(value || 0);
    return Number.isFinite(n) ? n.toFixed(2) : '0.00';
  }

  function safeHref(value) {
    const text = String(value || '').trim();
    return /^https?:\/\//i.test(text) ? text : '';
  }

  function platformLabel(id, fallback) {
    const spec = PLATFORMS[id];
    return (spec && spec.label) || fallback || id || '视频';
  }

  function platformPill(id, label) {
    const spec = PLATFORMS[id] || {};
    return el('span', 'pill ' + (spec.pill || 'other'), label || spec.label || id || '视频');
  }

  function urlFromText(text) {
    const match = String(text || '').match(/https?:\/\/[^\s<>"'，。；：！？、（）【】《》]+/i);
    if (!match) return '';
    return match[0].replace(/[.,;:!?，。；：！？、)）\]】》>"']+$/, '');
  }

  function detectTarget(text) {
    const url = urlFromText(text);
    if (!url) return null;
    let host = '';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch (error) {
      return null;
    }
    const hit = HOSTS.find((row) => host === row[0] || host.endsWith('.' + row[0]));
    if (!hit) return { url, host, id: '', supported: false };
    return { url, host, id: hit[1], supported: hit[2] && SUPPORTED.indexOf(hit[1]) >= 0 };
  }

  function renderDetect() {
    clear(refs.downloadDetected);
    const target = detectTarget(refs.downloadUrl.value);
    if (!target) {
      refs.downloadDetected.append(el('span', 'chip', '等待粘贴链接'));
      return;
    }
    refs.downloadDetected.append(el('span', 'chip', '链接：' + target.host));
    if (!target.id) {
      refs.downloadDetected.append(el('span', 'chip amber',
        '没识别出平台，支持：抖音 / B站 / 小红书 / 快手 / 视频号 / 微博'));
      return;
    }
    if (target.supported) {
      refs.downloadDetected.append(el('span', 'chip hot',
        '已识别：' + platformLabel(target.id) + ' · 可下载'));
    } else {
      const reason = target.id === 'jinritoutiao' ? '（RedFox 没有下载接口）'
        : (['tiktok', 'youtube', 'instagram', 'x'].indexOf(target.id) >= 0
          ? '（海外平台需代理）' : '（暂未开放）');
      refs.downloadDetected.append(el('span', 'chip amber',
        platformLabel(target.id) + '暂未开放下载' + reason));
    }
  }

  function durationText(seconds) {
    const total = Math.max(0, Number(seconds || 0));
    if (!total) return '';
    const m = Math.floor(total / 60);
    const s = Math.round(total % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  function renderBudget() {
    const st = state.status || {};
    const budget = Number(st.budget || 0);
    const spent = Number(st.spentToday || 0);
    if (budget > 0) {
      refs.budgetPill.textContent = '今日 ¥' + money(spent) + ' / ¥' + money(budget);
    } else {
      refs.budgetPill.textContent = '今日 ¥' + money(spent) + ' · 不限';
    }
    if (refs.downloadCostHint) {
      const cost = Number(st.downloadCost || 0.06);
      const maxMb = Number(st.downloadMaxMb || 2048);
      refs.downloadCostHint.textContent = 'RedFox 下载解析约 ¥' + money(cost) +
        ' / 次，单条最大 ' + maxMb + ' MB。支持抖音、B站、小红书、快手、视频号、微博；' +
        '今日头条和海外平台暂未开放。小红书请粘贴 App 里「分享 → 复制链接」的完整文案。';
    }
  }

  function renderStatus() {
    const st = state.status || {};
    const banner = refs.statusBanner;
    if (!banner) return;
    if (st.ready === false) {
      banner.hidden = false;
      banner.className = 'banner';
      banner.textContent = st.missing
        ? st.missing + '。填好 REDFOX_API_KEY 并重启服务后才能解析。'
        : '服务端还没配置 RedFox API Key，暂时不能解析。';
      refs.downloadBtn.disabled = true;
    } else {
      banner.hidden = true;
      banner.textContent = '';
      if (!state.busy) refs.downloadBtn.disabled = false;
    }
    renderBudget();
  }

  function applyStatus(data) {
    if (!data) return;
    if (!state.status) state.status = {};
    ['ready', 'missing', 'budget', 'spentToday', 'callsToday', 'remaining',
      'cacheHours', 'downloadCost', 'downloadPlatforms', 'downloadMaxMb'].forEach((key) => {
      if (data[key] !== undefined) state.status[key] = data[key];
    });
    renderStatus();
  }

  async function loadStatus() {
    try {
      applyStatus(await api('/video-download/api/status'));
    } catch (error) {
      toast(error.message, 'err');
    }
  }

  function showEmpty(title, message) {
    refs.downloadResult.hidden = true;
    refs.downloadEmpty.hidden = false;
    clear(refs.downloadEmpty);
    refs.downloadEmpty.append(el('b', '', title || '把链接放进来'));
    if (message) refs.downloadEmpty.append(document.createTextNode(message));
  }

  function renderResult(data) {
    refs.downloadEmpty.hidden = true;
    refs.downloadResult.hidden = false;

    clear(refs.dlBadges);
    refs.dlBadges.append(platformPill(data.platform, data.platformLabel));
    refs.dlBadges.append(el('span', 'pill', 'RedFox 解析'));
    if (data.cost) refs.dlBadges.append(el('span', 'pill', '本次 ¥' + money(data.cost)));

    refs.dlTitle.textContent = data.title || '（无标题）';
    clear(refs.dlMeta);
    if (data.author) refs.dlMeta.append(el('span', '', data.author));
    const duration = durationText(data.duration);
    if (duration) refs.dlMeta.append(el('span', '', '时长 ' + duration));
    if (data.itemId) refs.dlMeta.append(el('span', '', '作品 ID ' + data.itemId));
    refs.dlMeta.append(el('span', '', '直链可能很快过期，失败时重新解析'));

    clear(refs.dlPreview);
    const cover = el('div', 'download-cover', '无封面');
    const coverSrc = safeHref(data.cover);
    if (coverSrc) {
      const img = document.createElement('img');
      img.src = coverSrc;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => {
        img.remove();
        cover.textContent = '无封面';
      });
      cover.textContent = '';
      cover.append(img);
    }
    refs.dlPreview.append(cover);

    const note = el('div', 'download-note');
    note.append(el('b', '', '已拿到无水印视频直链'));
    note.append(el('span', '', '点「保存视频」由本站转发下载；链接过期或失败时重新解析即可。'));
    refs.dlPreview.append(note);

    clear(refs.dlActions);
    const save = el('a', 'btn primary', '保存视频');
    save.href = data.downloadUrl;
    save.setAttribute('download', '');
    refs.dlActions.append(save);
    const source = safeHref(data.sourceUrl);
    if (source) {
      const open = el('a', 'btn ghost', '打开原作品');
      open.href = source;
      open.target = '_blank';
      open.rel = 'noopener';
      refs.dlActions.append(open);
    }
    const again = el('button', 'btn ghost', '重新解析');
    again.type = 'button';
    again.addEventListener('click', () => runDownload());
    refs.dlActions.append(again);
  }

  async function runDownload() {
    if (state.busy) return;
    const text = refs.downloadUrl.value.trim();
    if (!text) {
      toast('先粘贴视频链接或分享文案', 'err');
      refs.downloadUrl.focus();
      return;
    }
    const target = detectTarget(text);
    if (target && target.id && !target.supported) {
      toast(platformLabel(target.id) + '暂未开放视频下载', 'err');
      return;
    }
    if (state.status && state.status.ready === false) {
      toast('RedFox Key 还没配置，暂时不能解析', 'err');
      return;
    }

    state.busy = true;
    busy(refs.downloadBtn, true, '解析中…');
    showEmpty('正在识别平台并调用 RedFox…', '通常需要几秒；同一时间只处理一条。');
    try {
      const data = await api('/video-download/api/parse', {
        method: 'POST',
        body: { url: text },
      });
      applyStatus(data);
      renderResult(data);
      toast('解析完成，点「保存视频」下载');
    } catch (error) {
      showEmpty('解析失败', error.message);
      toast(error.message, 'err');
    } finally {
      state.busy = false;
      busy(refs.downloadBtn, false);
    }
  }

  function init() {
    cacheRefs();
    refs.downloadUrl.addEventListener('input', renderDetect);
    refs.downloadForm.addEventListener('submit', (event) => {
      event.preventDefault();
      runDownload();
    });
    renderDetect();
    loadStatus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
