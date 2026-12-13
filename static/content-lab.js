/* 内容实验室前端：机会雷达 / 爆款拆解 / 选题库。所有动态文字走 textContent。 */
(() => {
  'use strict';

  const state = {
    status: null,
    profile: {},
    radar: null,
    breakdown: null,
    items: [],
    counts: {},
    history: [],
    watchReviews: [],
    watchReview: null,
    libFilter: '',
    statuses: [
      { id: 'idea', label: '灵感' },
      { id: 'researching', label: '调研中' },
      { id: 'writing', label: '写作中' },
      { id: 'published', label: '已发布' },
      { id: 'archived', label: '已归档' },
    ],
    busy: false,
  };

  const PLATFORM_FALLBACK = [
    { id: 'xiaohongshu', label: '小红书', pill: 'xhs', breakdown: true, dateFiltered: true, searchCost: 0.06 },
    { id: 'douyin', label: '抖音', pill: 'dy', breakdown: true, dateFiltered: true, searchCost: 0.04 },
    { id: 'kuaishou', label: '快手', pill: 'ks', breakdown: true, dateFiltered: false, searchCost: 0.04 },
    { id: 'shipinhao', label: '视频号', pill: 'sph', breakdown: true, dateFiltered: false, searchCost: 0.04 },
    { id: 'bilibili', label: '哔哩哔哩', pill: 'bili', breakdown: true, dateFiltered: false, searchCost: 0.04 },
    { id: 'gongzhonghao', label: '公众号', pill: 'gzh', breakdown: false, dateFiltered: false, searchCost: 0.04 },
    { id: 'jinritoutiao', label: '今日头条', pill: 'toutiao', breakdown: true, dateFiltered: false, searchCost: 0.06 },
    { id: 'weibo', label: '微博', pill: 'weibo', breakdown: false, dateFiltered: false, searchCost: 0.04 },
    { id: 'zhihu', label: '知乎', pill: 'zhihu', breakdown: false, dateFiltered: true, searchCost: 0.06 },
    { id: 'baijiahao', label: '百家号', pill: 'baijiahao', breakdown: false, dateFiltered: false, searchCost: 0.06 },
    { id: 'tiktok', label: 'TikTok', pill: 'tiktok', breakdown: true, dateFiltered: true, searchCost: 0.06 },
    { id: 'youtube', label: 'YouTube', pill: 'youtube', breakdown: true, dateFiltered: false, searchCost: 0.06 },
    { id: 'instagram', label: 'Instagram', pill: 'instagram', breakdown: true, dateFiltered: false, searchCost: 0.06 },
    { id: 'x', label: 'X（推特）', pill: 'x', breakdown: true, dateFiltered: false, searchCost: 0.06 },
  ];
  const OVERSEAS = new Set(['tiktok', 'youtube', 'instagram', 'x']);
  const DOWNLOAD_HOSTS = [
    ['xiaohongshu.com', 'xiaohongshu', '小红书', true],
    ['xhslink.com', 'xiaohongshu', '小红书', true],
    ['xhslink.cn', 'xiaohongshu', '小红书', true],
    ['douyin.com', 'douyin', '抖音', true],
    ['iesdouyin.com', 'douyin', '抖音', true],
    ['bilibili.com', 'bilibili', '哔哩哔哩', true],
    ['b23.tv', 'bilibili', '哔哩哔哩', true],
    ['kuaishou.com', 'kuaishou', '快手', true],
    ['weixin.qq.com', 'shipinhao', '视频号', true],
    ['weibo.com', 'weibo', '微博', true],
    ['weibo.cn', 'weibo', '微博', true],
    ['t.cn', 'weibo', '微博', true],
    ['toutiao.com', 'jinritoutiao', '今日头条', false],
    ['tiktok.com', 'tiktok', 'TikTok', false],
    ['youtube.com', 'youtube', 'YouTube', false],
    ['youtu.be', 'youtube', 'YouTube', false],
    ['instagram.com', 'instagram', 'Instagram', false],
    ['x.com', 'x', 'X（推特）', false],
    ['twitter.com', 'x', 'X（推特）', false],
  ];

  const $ = (id) => document.getElementById(id);
  const refs = {};
  let toastTimer = 0;

  function cacheRefs() {
    [
      'labBanner', 'profileOpen', 'profileDialog', 'profileForm', 'profileClose',
      'profileCancel', 'pfNiche', 'pfAudience', 'pfStyle', 'pfTaboo', 'pfGoal',
      'pfPlatforms',
      'radarForm', 'radarKeyword', 'radarPlatforms', 'radarPlatformAll',
      'radarPlatformClear', 'radarDays', 'radarLimit',
      'radarBtn', 'radarPlatformHint', 'radarTitle', 'radarMeta', 'radarTopics',
      'radarEmpty', 'radarList', 'breakdownForm', 'breakdownUrl', 'breakdownBtn',
      'breakdownStatus', 'breakdownResult', 'bdBadges', 'bdTitle', 'bdMeta',
      'bdOpen', 'bdWrite', 'bdForce', 'bdAnalysis', 'bdStatus', 'bdTags', 'bdNote',
      'bdSave', 'libFilters', 'libRefresh', 'libEmpty', 'libList', 'libCount',
      'watchForm', 'watchUrl', 'watchPaste', 'watchTitle', 'watchVerdictPicks', 'watchConfidence',
      'watchConfidenceVal', 'watchWatched', 'watchFirstTake', 'watchContent',
      'watchContentCount', 'watchComments', 'watchBtn', 'watchEmpty', 'watchStatus',
      'watchResult', 'watchBadges', 'watchTitleText', 'watchMeta', 'watchOpen',
      'watchAnalysis', 'watchHistoryMeta', 'watchRefresh', 'watchHistoryEmpty',
      'watchHistoryList',
      'histMeta', 'histRefresh', 'histClear', 'histEmpty', 'histList', 'histCount',
      'downloadForm', 'downloadUrl', 'downloadBtn', 'downloadDetected',
      'downloadEmpty', 'downloadResult', 'dlBadges',
      'dlTitle', 'dlMeta', 'dlPreview', 'dlActions',
      'labToast',
    ].forEach((id) => { refs[id] = $(id); });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function toast(message, kind) {
    const node = refs.labToast;
    node.textContent = String(message || '');
    node.className = 'toast show' + (kind === 'err' ? ' err' : '');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      node.className = 'toast' + (kind === 'err' ? ' err' : '');
    }, 2800);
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

  function num(value) {
    const n = Number(value || 0);
    if (!Number.isFinite(n)) return '0';
    if (Math.abs(n) >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
    if (Math.abs(n) >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return String(Math.round(n));
  }

  function money(value) {
    const n = Number(value || 0);
    return Number.isFinite(n) ? n.toFixed(2) : '0.00';
  }

  function safeHref(value) {
    const text = String(value || '').trim();
    return /^https?:\/\//i.test(text) ? text : '';
  }

  function metricLine(metrics) {
    const m = metrics || {};
    const wrap = el('div', 'metric-line');
    const pairs = [
      ['赞', m.likes], ['藏', m.collects], ['评', m.comments], ['转', m.shares],
      ['播/阅', m.views],
    ];
    pairs.forEach(([label, value]) => {
      if (value === undefined || value === null || Number(value) === 0) return;
      const span = el('span');
      span.append(label + ' ');
      span.append(el('b', '', num(value)));
      wrap.append(span);
    });
    if (!wrap.childNodes.length) {
      wrap.append(el('span', '', '公开互动数据较少'));
    }
    return wrap;
  }

  function platformOptions() {
    const list = state.status && Array.isArray(state.status.platforms) &&
      state.status.platforms.length ? state.status.platforms : PLATFORM_FALLBACK;
    return list;
  }

  function platformSpec(platform) {
    return platformOptions().find((item) => item.id === platform) || {};
  }

  function canBreakdown(platform) {
    const spec = platformSpec(platform);
    return spec.breakdown !== false;
  }

  function platformPill(platform, label) {
    const spec = platformSpec(platform);
    return el('span', 'pill ' + (spec.pill || 'other'),
      label || spec.label || platform);
  }

  function applyStatus(data) {
    if (!state.status) state.status = {};
    ['ready', 'missing', 'llmReady', 'budget', 'spentToday', 'remaining',
      'callsToday', 'cacheHours', 'counts', 'historyCount', 'profile', 'statuses',
      'costs', 'platforms'].forEach((key) => {
      if (data[key] !== undefined) state.status[key] = data[key];
    });
    if (data.profile) state.profile = data.profile;
    renderStatus();
  }

  function applyBudget(data) {
    applyStatus(data);
    renderPlatformHint();
  }

  const RADAR_PLATFORM_KEY = 'tb_content_lab_platforms';
  const RADAR_PLATFORM_DEFAULT = ['xiaohongshu'];

  function syncPlatformChip(input) {
    const label = input.closest ? input.closest('label') : null;
    if (label) label.classList.toggle('on', input.checked);
  }

  function selectedPlatforms() {
    if (!refs.radarPlatforms) return [];
    return Array.from(refs.radarPlatforms.querySelectorAll('input[type="checkbox"]'))
      .filter((input) => input.checked)
      .map((input) => input.value);
  }

  function selectedSpecs() {
    return selectedPlatforms().map((id) => platformSpec(id))
      .filter((spec) => spec.id);
  }

  /* 多选清单只建一次；之后只切 checked，历史回放和「记住上次选择」都走这里。 */
  function setPlatformSelection(list) {
    if (!refs.radarPlatforms) return;
    const want = new Set((Array.isArray(list) ? list : [])
      .filter((id) => platformSpec(id).id));
    refs.radarPlatforms.querySelectorAll('input[type="checkbox"]').forEach((input) => {
      input.checked = want.has(input.value);
      syncPlatformChip(input);
    });
  }

  function readPlatformPref() {
    try {
      const raw = JSON.parse(window.localStorage.getItem(RADAR_PLATFORM_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (error) {
      return [];
    }
  }

  function savePlatformPref() {
    try {
      window.localStorage.setItem(RADAR_PLATFORM_KEY, JSON.stringify(selectedPlatforms()));
    } catch (error) { /* 隐身模式下存不了选择，忽略 */ }
  }

  function onPlatformChange() {
    savePlatformPref();
    syncDaysState();
    renderPlatformHint();
  }

  function renderPlatformSelect() {
    const host = refs.radarPlatforms;
    if (!host || host.childNodes.length) return;
    [
      ['国内平台', platformOptions().filter((item) => !OVERSEAS.has(item.id))],
      ['海外平台', platformOptions().filter((item) => OVERSEAS.has(item.id))],
    ].forEach(([label, rows]) => {
      if (!rows.length) return;
      host.append(el('span', 'pf-group', label));
      rows.forEach((spec) => {
        const chip = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = spec.id;
        input.addEventListener('change', () => {
          syncPlatformChip(input);
          onPlatformChange();
        });
        chip.append(input, document.createTextNode(spec.label));
        host.append(chip);
      });
    });
    const saved = readPlatformPref().filter((id) => platformSpec(id).id);
    setPlatformSelection(saved.length ? saved : RADAR_PLATFORM_DEFAULT);
    syncDaysState();
  }

  function syncDaysState() {
    const specs = selectedSpecs();
    // 只要有平台认时间范围就留着可选；全都不认时才置灰。
    const on = specs.some((spec) => spec.dateFiltered !== false);
    refs.radarDays.disabled = !on;
    refs.radarDays.title = on ? '' : '所选平台都不按时间范围筛选，会返回平台默认结果';
  }

  function renderPlatformHint() {
    const specs = selectedSpecs();
    if (!refs.radarPlatformHint) return;
    if (!specs.length) {
      refs.radarPlatformHint.textContent = '至少选一个平台才能扫描。';
      return;
    }
    const bits = [];
    const manual = specs.filter((spec) => spec.dateFiltered === false)
      .map((spec) => spec.label);
    bits.push(manual.length
      ? manual.join('、') + '不按时间范围筛选，返回平台默认结果'
      : '时间范围会生效');
    const noBreak = specs.filter((spec) => spec.breakdown === false)
      .map((spec) => spec.label);
    if (noBreak.length) bits.push(noBreak.join('、') + '暂不支持按链接拆解，可直接存入选题库');
    refs.radarPlatformHint.textContent = bits.join('；') + '。';
  }

  function renderPlatformPicks() {
    if (!refs.pfPlatforms || refs.pfPlatforms.childNodes.length) return;
    platformOptions().forEach((spec) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'pfPlatform';
      input.value = spec.id;
      label.append(input, document.createTextNode(' ' + spec.label));
      refs.pfPlatforms.append(label);
    });
  }

  function renderStatus() {
    const st = state.status || {};

    if (refs.labBanner) {
      if (st.ready === false) {
        refs.labBanner.hidden = false;
        refs.labBanner.className = 'banner';
        refs.labBanner.textContent = '服务端还没配置 RedFox API Key（REDFOX_API_KEY）。' +
          '把 Key 填进 .env 并重启服务后，机会雷达和爆款拆解才能用；选题库不受影响。';
      } else {
        refs.labBanner.hidden = true;
        refs.labBanner.textContent = '';
      }
    }
    const count = Number((st.counts && st.counts.all) || 0);
    refs.libCount.textContent = String(count);
    if (refs.histCount) refs.histCount.textContent = String(Number(st.historyCount || 0));
    renderProfileMini();
    renderStatusOptions();
    renderPlatformSelect();
    renderPlatformHint();
    renderPlatformPicks();
  }

  function renderProfileMini() {
    if (!refs.profileMini) return;
    const p = state.profile || {};
    const bits = [];
    if (p.niche) bits.push(String(p.niche).slice(0, 36));
    if (p.audience) bits.push('→ ' + String(p.audience).slice(0, 30));
    refs.profileMini.textContent = bits.length ? bits.join(' ') : '内容罗盘还没填';
  }

  function statusOptions() {
    return (state.status && Array.isArray(state.status.statuses) && state.status.statuses.length)
      ? state.status.statuses
      : state.statuses;
  }

  function renderStatusOptions() {
    if (!refs.bdStatus) return;
    const current = refs.bdStatus.value;
    clear(refs.bdStatus);
    statusOptions().forEach((item) => {
      const option = el('option', '', item.label);
      option.value = item.id;
      refs.bdStatus.append(option);
    });
    if (current) refs.bdStatus.value = current;
  }

  async function loadStatus() {
    try {
      const data = await api('/content-lab/api/status');
      applyStatus(data);
      if (data.profile) fillProfileForm(data.profile);
    } catch (error) {
      refs.labBanner.hidden = false;
      refs.labBanner.className = 'banner';
      refs.labBanner.textContent = '读取状态失败：' + error.message;
    }
  }

  // ---------------- 页签 ----------------
  function switchTab(tab, updateUrl = true) {
    const valid = ['radar', 'breakdown', 'watch', 'library', 'history', 'download'];
    const next = valid.includes(tab) ? tab : 'radar';
    document.querySelectorAll('.lab-tab').forEach((button) => {
      const on = button.dataset.tab === next;
      button.classList.toggle('on', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    ['radar', 'breakdown', 'watch', 'library', 'history', 'download'].forEach((key) => {
      $('panel-' + key).hidden = key !== next;
    });
    if (updateUrl) {
      const url = new URL(window.location.href);
      if (next === 'radar') url.searchParams.delete('tab');
      else url.searchParams.set('tab', next);
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
    if (next === 'watch') loadWatchReviews();
    if (next === 'library') loadLibrary();
    if (next === 'history') loadHistory();
    if (next === 'download') renderDownloadDetect();
  }

  // ---------------- 机会雷达 ----------------
  async function runRadar() {
    const keyword = refs.radarKeyword.value.trim();
    if (!keyword) {
      toast('先输入一个关键词', 'err');
      refs.radarKeyword.focus();
      return;
    }
    if (state.status && state.status.ready === false) {
      toast('RedFox Key 还没配置，暂时不能扫描', 'err');
      return;
    }
    const platforms = selectedPlatforms();
    if (!platforms.length) {
      toast('先在平台里选一个', 'err');
      return;
    }
    busy(refs.radarBtn, true, '扫描中…');
    refs.radarTitle.textContent = '正在扫描…';
    refs.radarMeta.textContent = platforms.length > 1
      ? '正在同时查 ' + platforms.length + ' 个平台，等最慢的那个返回。'
      : '正在调用 RedFox，首次查询可能需要几秒。';
    try {
      const data = await api('/content-lab/api/radar', {
        method: 'POST',
        body: {
          keyword,
          platforms,
          days: Number(refs.radarDays.value),
          limit: Number(refs.radarLimit.value),
        },
      });
      state.radar = data;
      applyBudget(data);
      renderRadar(data);
      toast(data.cached ? '读取了缓存结果，本次不计费' : '扫描完成，已按机会分排序');
    } catch (error) {
      refs.radarTitle.textContent = '扫描失败';
      refs.radarMeta.textContent = error.message;
      toast(error.message, 'err');
    } finally {
      busy(refs.radarBtn, false);
    }
  }

  function renderRadar(data) {
    const items = Array.isArray(data.items) ? data.items : [];
    const platformCount = Array.isArray(data.platforms) ? data.platforms.length : 1;
    refs.radarTitle.textContent = (data.platformLabel || '') + ' · 「' + data.keyword + '」' +
      (data.dateFiltered === false
        ? ' · 平台默认时间'
        : ' · 近 ' + Number(data.days || 7) + ' 天');
    refs.radarMeta.textContent = items.length + ' 条' +
      (platformCount > 1 ? '（' + platformCount + ' 个平台）' : '') + ' · ' +
      (data.cached ? '缓存命中，本次 ¥0.00' : '本次约 ¥' + money(data.cost)) +
      ' · ' + (data.expiresAt ? '缓存到 ' + data.expiresAt : '');
    clear(refs.radarTopics);
    (data.topics || []).slice(0, 8).forEach((topic) => {
      const chip = el('button', 'chip hot', '#' + topic.name);
      chip.type = 'button';
      chip.title = '点击填入关键词';
      chip.addEventListener('click', () => {
        refs.radarKeyword.value = topic.name;
        refs.radarKeyword.focus();
      });
      refs.radarTopics.append(chip);
    });
    clear(refs.radarList);
    if (!items.length) {
      refs.radarEmpty.hidden = false;
      clear(refs.radarEmpty);
      refs.radarEmpty.append(el('b', '', '这次没有搜到作品'));
      refs.radarEmpty.append(el('span', '',
        '换个更宽泛的关键词或把时间范围拉到 14 / 30 天再试。'));
    } else {
      refs.radarEmpty.hidden = true;
      items.forEach((item, index) => refs.radarList.append(radarCard(item, index)));
    }
    const tips = Array.isArray(data.tips) ? data.tips : [];
    if (tips.length) {
      const tip = el('div', 'card-foot', '平台提示：' + tips.join('；'));
      refs.radarList.prepend(tip);
    }
    const errors = Array.isArray(data.errors) ? data.errors : [];
    if (errors.length) {
      const fail = el('div', 'card-foot', '没搜到的平台：' + errors
        .map((row) => (row.label || row.platform) + '（' + row.message + '）').join('；'));
      refs.radarList.prepend(fail);
    }
  }

  function radarCard(item, index) {
    const card = el('article', 'idea-card');
    const cover = el('div', 'idea-cover', '无封面');
    const coverSrc = safeHref(item.cover);
    if (coverSrc) {
      const img = document.createElement('img');
      img.src = coverSrc;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => { img.remove(); cover.textContent = '无封面'; });
      cover.textContent = '';
      cover.append(img);
    }
    card.append(cover);

    const body = el('div', 'idea-body');
    const top = el('div', 'idea-top');
    top.append(platformPill(item.platform, item.platformLabel));
    top.append(el('span', 'score', String(item.score || 0)));
    top.append(el('small', '', item.level || ''));
    if (item.source === 'hot') top.append(el('span', 'pill', '平台热榜补充'));
    body.append(top);

    const href = safeHref(item.url);
    const title = el('h3', 'idea-title');
    if (href) {
      const link = el('a', '', item.title || '（无标题）');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener';
      title.append(link);
    } else {
      title.textContent = item.title || '（无标题）';
    }
    body.append(title);

    const meta = el('div', 'idea-meta');
    meta.append(el('span', '', item.author || '未知作者'));
    if (item.followers) meta.append(el('span', '', '粉丝 ' + num(item.followers)));
    if (item.publishedAt) meta.append(el('span', '', item.publishedAt));
    body.append(meta);
    body.append(metricLine(item.metrics));

    const reasons = el('div', 'reasons');
    (item.reasons || []).forEach((reason) => reasons.append(el('span', 'reason', reason)));
    body.append(reasons);

    const actions = el('div', 'idea-actions');
    const save = el('button', 'btn small primary', '存入选题库');
    save.type = 'button';
    save.addEventListener('click', () => saveRadarItem(item, save));
    actions.append(save);
    const breakBtn = el('button', 'btn small', '拆解');
    breakBtn.type = 'button';
    breakBtn.disabled = !href || !canBreakdown(item.platform);
    breakBtn.title = canBreakdown(item.platform) ? '' : '这个平台暂不支持按链接拆解';
    breakBtn.addEventListener('click', () => handOffBreakdown(href));
    actions.append(breakBtn);
    if (href) {
      const open = el('a', 'btn small ghost', '打开原作品');
      open.href = href;
      open.target = '_blank';
      open.rel = 'noopener';
      actions.append(open);
    }
    body.append(actions);
    card.append(body);
    return card;
  }

  async function saveRadarItem(item, button) {
    if (!item.itemId) {
      toast('这条作品缺少 ID，不能存入选题库', 'err');
      return;
    }
    busy(button, true, '保存中…');
    try {
      const data = await api('/content-lab/api/items', {
        method: 'POST',
        body: {
          platform: item.platform,
          itemId: item.itemId,
          title: item.title,
          url: safeHref(item.url),
          cover: item.cover,
          author: item.author,
          followers: item.followers,
          metrics: item.metrics,
          raw: item,
        },
      });
      if (data.counts) {
        state.counts = data.counts;
        if (state.status) state.status.counts = data.counts;
        refs.libCount.textContent = String(data.counts.all || 0);
      }
      busy(button, false);
      button.textContent = '已存入';
      button.disabled = true;
      toast('已存入选题库');
      if (!$('panel-library').hidden) loadLibrary();
    } catch (error) {
      busy(button, false);
      toast(error.message, 'err');
    }
  }

  function handOffBreakdown(url) {
    if (!url) {
      toast('这条作品没有可打开的链接', 'err');
      return;
    }
    switchTab('breakdown');
    refs.breakdownUrl.value = url;
    refs.breakdownUrl.focus();
    refs.breakdownUrl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('链接已带入，点「开始拆解」继续');
  }

  // ---------------- 爆款拆解 ----------------
  async function runBreakdown(force = false) {
    const url = refs.breakdownUrl.value.trim();
    if (!url) {
      toast('先粘贴一条作品链接', 'err');
      refs.breakdownUrl.focus();
      return;
    }
    busy(refs.breakdownBtn, true, '拆解中…');
    refs.breakdownStatus.hidden = false;
    clear(refs.breakdownStatus);
    refs.breakdownStatus.append(el('b', '', force ? '正在重新拆解…' : '正在读取作品详情…'));
    refs.breakdownStatus.append(el('span', '',
      '会调用 RedFox 详情和文本模型；同一作品优先读库。通常需要几秒到半分钟。'));
    try {
      const data = await api('/content-lab/api/breakdown', {
        method: 'POST',
        body: { url, force },
      });
      state.breakdown = data;
      applyBudget(data);
      renderBreakdown(data);
      refs.breakdownStatus.hidden = true;
      toast(data.reused ? '这条作品之前拆过，已直接读库' :
        (data.cached ? '详情读自缓存，本次不计费' : '拆解完成，已存入选题库'));
      if (!$('panel-library').hidden) loadLibrary();
      else refreshCounts();
    } catch (error) {
      refs.breakdownStatus.hidden = false;
      clear(refs.breakdownStatus);
      refs.breakdownStatus.append(el('b', '', '拆解失败'));
      refs.breakdownStatus.append(el('span', '', error.message));
      toast(error.message, 'err');
    } finally {
      busy(refs.breakdownBtn, false);
    }
  }

  function renderBreakdown(data) {
    const item = data.item || {};
    const analysis = data.analysis || {};
    refs.breakdownResult.hidden = false;
    clear(refs.bdBadges);
    refs.bdBadges.append(platformPill(item.platform, item.platformLabel));
    refs.bdBadges.append(el('span', 'pill',
      analysis.source === 'ai' ? 'AI 拆解' : '规则版拆解'));
    if (data.cached) refs.bdBadges.append(el('span', 'pill', '缓存'));
    if (data.reused) refs.bdBadges.append(el('span', 'pill', '来自选题库'));

    refs.bdTitle.textContent = item.title || '（无标题）';
    clear(refs.bdMeta);
    if (item.author) refs.bdMeta.append(el('span', '', item.author));
    if (item.followers) refs.bdMeta.append(el('span', '', '粉丝 ' + num(item.followers)));
    const metrics = item.metrics || {};
    if (metrics.likes) refs.bdMeta.append(el('span', '', '赞 ' + num(metrics.likes)));
    if (metrics.collects) refs.bdMeta.append(el('span', '', '藏 ' + num(metrics.collects)));
    if (metrics.comments) refs.bdMeta.append(el('span', '', '评 ' + num(metrics.comments)));
    if (metrics.shares) refs.bdMeta.append(el('span', '', '转 ' + num(metrics.shares)));
    if (metrics.views) refs.bdMeta.append(el('span', '', '播/阅 ' + num(metrics.views)));
    if (data.cost) refs.bdMeta.append(el('span', '', '本次 ¥' + money(data.cost)));

    const sourceHref = safeHref(item.url);
    refs.bdOpen.href = sourceHref || '#';
    refs.bdOpen.hidden = !sourceHref;
    clear(refs.bdAnalysis);
    renderAnalysis(refs.bdAnalysis, analysis);

    refs.bdStatus.value = item.status || 'idea';
    refs.bdTags.value = Array.isArray(item.tags) ? item.tags.join(', ') : '';
    refs.bdNote.value = item.note || '';
  }

  function section(icon, title) {
    const box = el('div', 'sec');
    const head = el('h3');
    head.append(el('span', 'ico', icon));
    head.append(el('span', '', title));
    box.append(head);
    return box;
  }

  function textList(items) {
    const list = el('ul');
    (items || []).forEach((text) => list.append(el('li', '', text)));
    return list;
  }

  function copyList(items, prefix) {
    const wrap = el('div');
    (items || []).forEach((text) => {
      const line = el('div', 'copy-line');
      line.append(el('span', 'txt', (prefix || '') + text));
      const btn = el('button', 'copy-btn', '复制');
      btn.type = 'button';
      btn.addEventListener('click', () => copyText(text));
      line.append(btn);
      wrap.append(line);
    });
    return wrap;
  }

  function renderAnalysis(root, a) {
    if (a.verdict) root.append(el('div', 'verdict', a.verdict));

    if (a.hook) {
      const box = section('🪝', '开头钩子');
      box.append(el('p', '', a.hook));
      root.append(box);
    }
    if (Array.isArray(a.structure) && a.structure.length) {
      const box = section('🧱', '内容结构');
      const list = el('div', 'structure');
      a.structure.forEach((part) => {
        const row = el('div', 'structure-item');
        row.append(el('span', 'name', part.name || '环节'));
        row.append(el('span', 'text', part.text || ''));
        list.append(row);
      });
      box.append(list);
      root.append(box);
    }
    if (Array.isArray(a.emotion) && a.emotion.length) {
      const box = section('💗', '情绪 / 触发点');
      const chips = el('div', 'chips');
      a.emotion.forEach((tag) => chips.append(el('span', 'chip amber', tag)));
      box.append(chips);
      root.append(box);
    }
    if (a.audience) {
      const box = section('🎯', '谁会被打动');
      box.append(el('p', '', a.audience));
      root.append(box);
    }

    const grid = el('div', 'list-grid');
    if (Array.isArray(a.demand) && a.demand.length) {
      const box = section('🙋', '受众需求');
      box.append(textList(a.demand));
      grid.append(box);
    }
    if (Array.isArray(a.reusable) && a.reusable.length) {
      const box = section('♻️', '可复用动作');
      box.append(textList(a.reusable));
      grid.append(box);
    }
    if (grid.childNodes.length) root.append(grid);

    if (Array.isArray(a.angles) && a.angles.length) {
      const box = section('🧭', '你自己的改写角度');
      box.append(copyList(a.angles, '· '));
      root.append(box);
    }
    if (Array.isArray(a.titles) && a.titles.length) {
      const box = section('✍️', '可直接改写的标题');
      box.append(copyList(a.titles, '· '));
      root.append(box);
    }
    if (a.cover) {
      const box = section('🖼️', '封面建议');
      box.append(el('p', '', a.cover));
      root.append(box);
    }
    if (Array.isArray(a.risk) && a.risk.length) {
      const box = section('⚠️', '风险 / 复核提醒');
      box.append(textList(a.risk));
      root.append(box);
    }
    if (a.note) {
      const note = el('p', 'analysis-note', a.note);
      if (a.source) note.append(el('span', 'source-badge',
        a.source === 'ai' ? 'AI' : '规则'));
      root.append(note);
    }
  }

  async function saveBreakdownMeta() {
    const data = state.breakdown;
    if (!data || !data.item || !data.item.id) {
      toast('先完成一次拆解', 'err');
      return;
    }
    busy(refs.bdSave, true, '保存中…');
    const tags = refs.bdTags.value.split(/[,，;；]+/).map((x) => x.trim()).filter(Boolean);
    try {
      const result = await api('/content-lab/api/items/' + Number(data.item.id), {
        method: 'PATCH',
        body: {
          status: refs.bdStatus.value,
          tags,
          note: refs.bdNote.value,
        },
      });
      state.breakdown.item = result.item;
      if (result.counts) {
        state.counts = result.counts;
        if (state.status) state.status.counts = result.counts;
        refs.libCount.textContent = String(result.counts.all || 0);
      }
      toast('选题已更新');
      if (!$('panel-library').hidden) loadLibrary();
    } catch (error) {
      toast(error.message, 'err');
    } finally {
      busy(refs.bdSave, false);
    }
  }

  function sendToArticle(item, analysis) {
    if (!item) {
      toast('先完成一次拆解', 'err');
      return;
    }
    const outline = (analysis.structure || [])
      .map((part) => (part.name ? part.name + '：' : '') + (part.text || ''))
      .filter(Boolean);
    const material = ['来源：' + (item.platformLabel || '') + ' ' + (item.url || '')];
    if (analysis.audience) material.push('受众：' + analysis.audience);
    if (Array.isArray(analysis.reusable) && analysis.reusable.length) {
      material.push('可复用：' + analysis.reusable.join('；'));
    }
    if (item.note) material.push('备注：' + item.note);
    const idea = {
      title: item.title || (analysis.titles && analysis.titles[0]) || '未命名选题',
      genre: '',
      claim: analysis.verdict || '',
      angle: (analysis.angles && analysis.angles[0]) || '',
      hook: analysis.hook || '',
      outline,
      material: material.join('\n'),
    };
    try {
      window.sessionStorage.setItem('tb_article_idea', JSON.stringify(idea));
    } catch (error) {
      toast('浏览器本地存储不可用，无法带入写作', 'err');
      return;
    }
    window.location.href = '/article?from=idea';
  }

  // ---------------- 观看判断 ----------------
  function syncWatchVerdict() {
    if (!refs.watchVerdictPicks) return;
    refs.watchVerdictPicks.querySelectorAll('label').forEach((label) => {
      const input = label.querySelector('input');
      label.classList.toggle('on', !!(input && input.checked));
    });
  }

  function syncWatchCount() {
    if (!refs.watchContentCount) return;
    refs.watchContentCount.textContent = refs.watchContent.value.length + ' / 6000';
  }

  function watchAlignPill(alignment) {
    const align = alignment || {};
    if (!align.key) return el('span', 'watch-align-pill', '未记录第一判断');
    return el('span', 'watch-align-pill ' + align.key, align.label || '');
  }

  function watchScoreClass(score) {
    if (score >= 4) return 'good';
    if (score >= 3) return 'mid';
    return 'low';
  }

  function renderWatchResult(data) {
    const item = data.item || {};
    const review = data.review || {};
    refs.watchEmpty.hidden = true;
    refs.watchStatus.hidden = true;
    refs.watchResult.hidden = false;

    clear(refs.watchBadges);
    if (item.platform) refs.watchBadges.append(platformPill(item.platform, item.platformLabel));
    else refs.watchBadges.append(el('span', 'pill', item.platformLabel || '手动输入'));
    refs.watchBadges.append(el('span', 'pill', 'AI 校验'));
    if (data.cached) refs.watchBadges.append(el('span', 'pill', '详情缓存'));
    if (Number(data.cost || 0) > 0) {
      refs.watchBadges.append(el('span', 'pill', '本次 ¥' + money(data.cost)));
    }

    refs.watchTitleText.textContent = item.title || '（无标题）';
    clear(refs.watchMeta);
    if (review.userVerdictLabel) {
      refs.watchMeta.append(el('span', '',
        '你的判断：' + review.userVerdictLabel + ' · 把握 ' + Number(review.confidence || 0) + '%'));
    }
    if (review.verdictLabel) refs.watchMeta.append(el('span', '', 'AI：' + review.verdictLabel));
    if (review.watchedLabel) refs.watchMeta.append(el('span', '', '看到：' + review.watchedLabel));

    const href = safeHref(item.url);
    refs.watchOpen.href = href || '#';
    refs.watchOpen.hidden = !href;

    clear(refs.watchAnalysis);
    if (review.verdictLabel || review.summary) {
      const hero = el('div', 'watch-hero');
      if (review.verdictLabel) {
        hero.append(el('span', 'watch-verdict-pill', review.verdictLabel));
      }
      hero.append(el('p', '', review.summary || '材料不足，先不下结论。'));
      refs.watchAnalysis.append(hero);
    }

    const linkRead = data.linkRead || {};
    if (linkRead.status === 'failed') {
      const supplement = linkRead.supplement || {};
      const box = el('div', 'watch-warning');
      box.append(el('b', '', '链接没读到，判断已降级'));
      let note = linkRead.reason || 'RedFox 没有取到作品详情';
      if (supplement.status === 'ok') {
        note += supplement.kind === 'subtitle'
          ? '；已改用平台公开字幕，字幕可能不完整或有识别错误。'
          : '；已用联网检索到的公开资料补充 ' +
            Number(supplement.count || 0) + ' 条，它们不是视频原文。';
      } else {
        note += '；本次只依据标题和你的转述判断。';
      }
      box.append(el('span', '', note));
      refs.watchAnalysis.append(box);
    }

    const align = review.alignment || {};
    if (align.key) {
      const box = el('div', 'watch-align ' + align.key);
      box.append(el('b', '', '你和 AI：' + (align.label || '')));
      box.append(el('span', '', align.note || ''));
      refs.watchAnalysis.append(box);
    }

    if (Array.isArray(review.scores) && review.scores.length) {
      const box = section('📊', '四个维度');
      const list = el('div', 'watch-scores');
      review.scores.forEach((row) => {
        const score = Math.max(0, Math.min(5, Number(row.score || 0)));
        const wrap = el('div');
        const top = el('div', 'watch-score-top');
        top.append(el('b', '', row.label || row.key || '维度'));
        top.append(el('span', '', score + ' / 5'));
        wrap.append(top);
        const bar = el('div', 'watch-bar');
        const fill = el('i', watchScoreClass(score));
        fill.style.width = (score / 5 * 100).toFixed(1) + '%';
        bar.append(fill);
        wrap.append(bar);
        wrap.append(el('p', 'watch-score-reason', row.reason || '材料未说明'));
        list.append(wrap);
      });
      box.append(list);
      refs.watchAnalysis.append(box);
    }

    const grid = el('div', 'list-grid');
    if (Array.isArray(review.strengths) && review.strengths.length) {
      const box = section('✅', '站得住的地方');
      box.append(textList(review.strengths));
      grid.append(box);
    }
    if (Array.isArray(review.weaknesses) && review.weaknesses.length) {
      const box = section('⚠️', '站不住 / 要小心');
      box.append(textList(review.weaknesses));
      grid.append(box);
    }
    if (grid.childNodes.length) refs.watchAnalysis.append(grid);

    if (Array.isArray(review.techniques) && review.techniques.length) {
      const box = section('🎣', '它用了哪些说服手法');
      review.techniques.forEach((row) => {
        const line = el('div', 'watch-technique');
        line.append(el('span', 'name', row.name || '手法'));
        line.append(el('span', 'why', row.evidence || '材料里没有给出具体原话'));
        box.append(line);
      });
      refs.watchAnalysis.append(box);
    }

    if (review.takeaway || review.verify) {
      const tail = el('div', 'list-grid');
      if (review.takeaway) {
        const box = section('🧺', '看完能带走什么');
        box.append(el('p', '', review.takeaway));
        tail.append(box);
      }
      if (review.verify) {
        const box = section('🔍', '最该核实的一件事');
        box.append(el('p', '', review.verify));
        tail.append(box);
      }
      refs.watchAnalysis.append(tail);
    }
    if (review.nextQuestion) {
      const box = section('❓', '下次遇到同类内容，先问自己');
      box.append(el('p', '', review.nextQuestion));
      refs.watchAnalysis.append(box);
    }

    if (review.basis) {
      refs.watchAnalysis.append(el('p', 'analysis-note', '判断依据：' + review.basis));
    }
    if (review.caveat) {
      refs.watchAnalysis.append(el('p', 'analysis-note', '注意：' + review.caveat));
    }
  }

  async function readWatchClipboard() {
    const field = refs.watchUrl;
    if (!field) return;
    if (!window.isSecureContext || !navigator.clipboard ||
        typeof navigator.clipboard.readText !== 'function') {
      toast('当前页面不能读剪贴板，请长按链接栏手动粘贴', 'err');
      field.focus();
      return;
    }
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch (error) {
      toast('没拿到剪贴板权限，请长按链接栏手动粘贴', 'err');
      field.focus();
      return;
    }
    text = String(text || '').trim();
    if (!text) {
      toast('剪贴板是空的', 'err');
      field.focus();
      return;
    }
    field.value = text.slice(0, 2000);
    field.focus();
    try { field.setSelectionRange(field.value.length, field.value.length); } catch (error) { /* 忽略 */ }
    toast('已读取剪贴板，可继续补视频转述');
  }

  async function runWatchReview() {
    const picked = refs.watchVerdictPicks.querySelector(
      'input[name="watchVerdict"]:checked');
    if (!picked) {
      toast('先选你的第一判断，再让 AI 校验', 'err');
      return;
    }
    const content = refs.watchContent.value.trim();
    if (content.length < 20) {
      toast('把视频说了什么写下来（至少 20 字）', 'err');
      refs.watchContent.focus();
      return;
    }
    if (state.status && state.status.llmReady === false) {
      toast('服务端还没有配置文本模型，观看判断暂时用不了', 'err');
      return;
    }
    const body = {
      url: refs.watchUrl.value.trim(),
      title: refs.watchTitle.value.trim(),
      content,
      comments: refs.watchComments.value.trim(),
      firstTake: refs.watchFirstTake.value.trim(),
      userVerdict: picked.value,
      confidence: Number(refs.watchConfidence.value),
      watched: refs.watchWatched.value,
    };
    busy(refs.watchBtn, true, '判断中…');
    refs.watchStatus.hidden = false;
    refs.watchEmpty.hidden = true;
    refs.watchResult.hidden = true;
    clear(refs.watchStatus);
    refs.watchStatus.append(el('b', '', body.url ? '正在读取作品，再做判断…' : '正在读你的转述…'));
    refs.watchStatus.append(el('span', '',
      '文本模型会按四个维度挑毛病；链接读不到时会自动改用公开字幕、联网资料或你的转述，不会卡住。通常需要几秒到半分钟。'));
    try {
      const data = await api('/content-lab/api/watch-review', {
        method: 'POST',
        body,
      });
      state.watchReview = data;
      renderWatchResult(data);
      syncWatchVerdict();
      const linkFailed = data.linkRead && data.linkRead.status === 'failed';
      toast(linkFailed
        ? '判断完成；链接没读到，已用转述/公开资料继续'
        : (data.cached ? '判断完成；详情读自缓存，本次不计费' : '判断完成，已存进观看记录'));
      loadWatchReviews();
      loadStatus();
    } catch (error) {
      refs.watchResult.hidden = true;
      refs.watchStatus.hidden = false;
      clear(refs.watchStatus);
      refs.watchStatus.append(el('b', '', '判断失败'));
      refs.watchStatus.append(el('span', '', error.message));
      toast(error.message, 'err');
    } finally {
      busy(refs.watchBtn, false);
    }
  }

  async function loadWatchReviews() {
    if (!refs.watchHistoryList) return;
    try {
      const data = await api('/content-lab/api/watch-reviews?limit=20');
      state.watchReviews = Array.isArray(data.items) ? data.items : [];
      const total = Number(data.total || 0);
      refs.watchHistoryMeta.textContent = total
        ? '共 ' + total + ' 条' +
          (total > state.watchReviews.length
            ? '（显示最近 ' + state.watchReviews.length + ' 条）' : '') +
          ' · 点「查看这条」回看当时的判断'
        : '还没有记录。';
      renderWatchReviews();
    } catch (error) {
      refs.watchHistoryMeta.textContent = '读取失败：' + error.message;
    }
  }

  function renderWatchReviews() {
    clear(refs.watchHistoryList);
    if (!state.watchReviews.length) {
      refs.watchHistoryEmpty.hidden = false;
      return;
    }
    refs.watchHistoryEmpty.hidden = true;
    state.watchReviews.forEach((row) => refs.watchHistoryList.append(watchRecentCard(row)));
  }

  function watchRecentCard(row) {
    const card = el('article', 'watch-item');
    const top = el('div', 'lib-top');
    const main = el('div');
    const href = safeHref(row.url);
    const title = el('h3', 'lib-title');
    if (href) {
      const link = el('a', '', row.title || '（无标题）');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener';
      title.append(link);
    } else {
      title.textContent = row.title || '（无标题）';
    }
    main.append(title);

    const meta = el('div', 'lib-meta');
    if (row.platform) meta.append(platformPill(row.platform, row.platformLabel));
    else meta.append(el('span', 'pill', row.platformLabel || '手动输入'));
    meta.append(el('span', '', '你：' + (row.userVerdictLabel || '未判断')));
    meta.append(el('span', '', 'AI：' + (row.verdictLabel || '—')));
    meta.append(watchAlignPill(row.alignment));
    if (row.createdAt) meta.append(el('span', '', row.createdAt.slice(0, 16)));
    main.append(meta);
    top.append(main);
    card.append(top);

    if (row.summary) card.append(el('p', 'tagline', row.summary));

    const actions = el('div', 'lib-actions');
    const open = el('button', 'btn small', '查看这条');
    open.type = 'button';
    open.addEventListener('click', () => openWatchRecord(row.id, open));
    actions.append(open);
    card.append(actions);
    return card;
  }

  function watchDetailToView(full) {
    return {
      item: {
        platform: full.platform || '',
        platformLabel: full.platformLabel || '',
        title: full.title || '',
        url: full.url || '',
      },
      review: {
        verdict: full.verdict,
        verdictLabel: full.verdictLabel,
        summary: full.summary,
        scores: full.scores,
        strengths: full.strengths,
        weaknesses: full.weaknesses,
        techniques: full.techniques,
        takeaway: full.takeaway,
        verify: full.verify,
        nextQuestion: full.nextQuestion,
        alignment: full.alignment,
        basis: full.basis,
        caveat: full.caveat,
        userVerdictLabel: full.userVerdictLabel,
        confidence: Number(full.confidence || 0),
        watchedLabel: full.watchedLabel,
      },
      linkRead: full.linkRead || {},
      externalSources: Array.isArray(full.externalSources) ? full.externalSources : [],
      cached: !!full.cached,
      cost: Number(full.cost || 0),
    };
  }

  async function openWatchRecord(recordId, button) {
    const id = Number(recordId || 0);
    if (!id) return;
    if (button) busy(button, true, '读取中…');
    try {
      const data = await api('/content-lab/api/watch-reviews/' + id);
      renderWatchResult(watchDetailToView(data.item || {}));
      refs.watchResult.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      toast(error.message, 'err');
    } finally {
      if (button) busy(button, false);
    }
  }

  // ---------------- 选题库 ----------------
  async function loadLibrary() {
    try {
      const query = state.libFilter ? ('?status=' + encodeURIComponent(state.libFilter)) : '';
      const data = await api('/content-lab/api/items' + query);
      state.items = Array.isArray(data.items) ? data.items : [];
      state.counts = data.counts || {};
      if (data.statuses) state.statuses = data.statuses;
      if (state.status) state.status.counts = state.counts;
      refs.libCount.textContent = String(state.counts.all || 0);
      renderFilters();
      renderLibrary();
    } catch (error) {
      toast(error.message, 'err');
    }
  }

  async function refreshCounts() {
    try {
      const data = await api('/content-lab/api/items?limit=1');
      state.counts = data.counts || {};
      if (state.status) state.status.counts = state.counts;
      refs.libCount.textContent = String(state.counts.all || 0);
      renderFilters();
    } catch (error) {
      /* 计数失败不值得打断当前操作 */
    }
  }

  function renderFilters() {
    clear(refs.libFilters);
    const make = (id, label, count) => {
      const btn = el('button', 'filter' + (state.libFilter === id ? ' on' : ''),
        label + ' ' + Number(count || 0));
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.libFilter = id;
        loadLibrary();
      });
      return btn;
    };
    refs.libFilters.append(make('', '全部', state.counts.all));
    statusOptions().forEach((item) => {
      refs.libFilters.append(make(item.id, item.label, state.counts[item.id]));
    });
  }

  function renderLibrary() {
    clear(refs.libList);
    if (!state.items.length) {
      refs.libEmpty.hidden = false;
      return;
    }
    refs.libEmpty.hidden = true;
    state.items.forEach((item) => refs.libList.append(libraryCard(item)));
  }

  function libraryCard(item) {
    const card = el('article', 'lib-card');
    const top = el('div', 'lib-top');
    const main = el('div');
    const href = safeHref(item.url);
    const title = el('h3', 'lib-title');
    if (href) {
      const link = el('a', '', item.title || '（无标题）');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener';
      title.append(link);
    } else {
      title.textContent = item.title || '（无标题）';
    }
    main.append(title);
    const meta = el('div', 'lib-meta');
    meta.append(platformPill(item.platform, item.platformLabel));
    if (item.author) meta.append(el('span', '', item.author));
    if (item.followers) meta.append(el('span', '', '粉丝 ' + num(item.followers)));
    if (item.analysisSource) {
      meta.append(el('span', 'pill', item.analysisSource === 'ai' ? 'AI 拆解' : '规则拆解'));
    }
    if (item.updatedAt) meta.append(el('span', '', '更新 ' + item.updatedAt.slice(0, 16)));
    main.append(meta);
    main.append(metricLine(item.metrics));
    top.append(main);

    const statusWrap = el('div', 'lib-status');
    const select = document.createElement('select');
    select.setAttribute('aria-label', '选题状态');
    statusOptions().forEach((status) => {
      const option = el('option', '', status.label);
      option.value = status.id;
      select.append(option);
    });
    select.value = item.status || 'idea';
    select.addEventListener('change', () => patchLibraryItem(item, { status: select.value }));
    statusWrap.append(select);
    top.append(statusWrap);
    card.append(top);

    if (item.analysis && item.analysis.verdict) {
      card.append(el('p', 'tagline', item.analysis.verdict));
    }

    const edit = el('div', 'lib-edit');
    const tags = document.createElement('input');
    tags.maxLength = 300;
    tags.placeholder = '标签，用逗号分隔';
    tags.value = Array.isArray(item.tags) ? item.tags.join(', ') : '';
    tags.setAttribute('aria-label', '选题标签');
    edit.append(tags);
    const note = document.createElement('textarea');
    note.maxLength = 4000;
    note.placeholder = '备注：准备怎么写、还缺什么素材';
    note.value = item.note || '';
    note.setAttribute('aria-label', '选题备注');
    edit.append(note);
    card.append(edit);

    const actions = el('div', 'lib-actions');
    const save = el('button', 'btn small primary', '保存标签 / 备注');
    save.type = 'button';
    save.addEventListener('click', () => {
      const list = tags.value.split(/[,，;；]+/).map((x) => x.trim()).filter(Boolean);
      patchLibraryItem(item, { tags: list, note: note.value }, save);
    });
    actions.append(save);

    const copy = el('button', 'btn small', '复制标题');
    copy.type = 'button';
    copy.addEventListener('click', () => copyText(item.title || ''));
    actions.append(copy);

    if (item.analysis && Object.keys(item.analysis).length) {
      const write = el('button', 'btn small', '带去写作');
      write.type = 'button';
      write.addEventListener('click', () => sendToArticle(item, item.analysis));
      actions.append(write);
    } else if (href && canBreakdown(item.platform)) {
      const breakdown = el('button', 'btn small', '拆解');
      breakdown.type = 'button';
      breakdown.addEventListener('click', () => handOffBreakdown(href));
      actions.append(breakdown);
    }
    if (href) {
      const open = el('a', 'btn small ghost', '打开原作品');
      open.href = href;
      open.target = '_blank';
      open.rel = 'noopener';
      actions.append(open);
    }
    const del = el('button', 'btn small danger', '删除');
    del.type = 'button';
    del.addEventListener('click', () => deleteLibraryItem(item, del));
    actions.append(del);
    card.append(actions);
    return card;
  }

  async function patchLibraryItem(item, fields, button) {
    if (button) busy(button, true, '保存中…');
    try {
      const data = await api('/content-lab/api/items/' + Number(item.id), {
        method: 'PATCH',
        body: fields,
      });
      Object.assign(item, data.item || {});
      if (data.counts) {
        state.counts = data.counts;
        if (state.status) state.status.counts = data.counts;
        refs.libCount.textContent = String(data.counts.all || 0);
        renderFilters();
      }
      if (fields.status) toast('状态已更新');
      else toast('已保存');
    } catch (error) {
      toast(error.message, 'err');
    } finally {
      if (button) busy(button, false);
    }
  }

  async function deleteLibraryItem(item, button) {
    if (button.dataset.armed !== '1') {
      button.dataset.armed = '1';
      button.textContent = '再点一次确认';
      window.setTimeout(() => {
        button.dataset.armed = '';
        button.textContent = '删除';
      }, 3000);
      return;
    }
    busy(button, true, '删除中…');
    try {
      const data = await api('/content-lab/api/items/' + Number(item.id), { method: 'DELETE' });
      state.items = state.items.filter((row) => row.id !== item.id);
      state.counts = data.counts || {};
      if (state.status) state.status.counts = state.counts;
      refs.libCount.textContent = String(state.counts.all || 0);
      renderLibrary();
      renderFilters();
      toast('已删除');
    } catch (error) {
      busy(button, false);
      toast(error.message, 'err');
    }
  }

  // ---------------- 搜索历史 ----------------
  async function loadHistory() {
    try {
      const data = await api('/content-lab/api/history?limit=200');
      state.history = Array.isArray(data.history) ? data.history : [];
      const total = Number(data.total || 0);
      if (state.status) state.status.historyCount = total;
      refs.histCount.textContent = String(total);
      refs.histMeta.textContent = total
        ? '共 ' + total + ' 条搜索记录' +
          (total > state.history.length ? '（显示最近 ' + state.history.length + ' 条）' : '') +
          ' · 点「再次搜索」可重新扫描'
        : '每次机会雷达搜索都会记录在这里。';
      renderHistory();
    } catch (error) {
      toast(error.message, 'err');
    }
  }

  function renderHistory() {
    clear(refs.histList);
    if (!state.history.length) {
      refs.histEmpty.hidden = false;
      return;
    }
    refs.histEmpty.hidden = true;
    state.history.forEach((entry) => refs.histList.append(historyCard(entry)));
  }

  function historyCard(entry) {
    const card = el('article', 'lib-card');
    const top = el('div', 'lib-top');
    const main = el('div');
    main.append(el('h3', 'lib-title', '「' + (entry.keyword || '') + '」'));

    const ids = Array.isArray(entry.platforms) && entry.platforms.length
      ? entry.platforms : [entry.platform];
    const specs = ids.map((id) => platformSpec(id));
    const meta = el('div', 'lib-meta');
    ids.forEach((id) => {
      meta.append(platformPill(id, ids.length === 1 ? entry.platformLabel : ''));
    });
    meta.append(el('span', '',
      specs.some((spec) => spec.dateFiltered !== false)
        ? '近 ' + Number(entry.days || 7) + ' 天'
        : '平台默认时间'));
    meta.append(el('span', '', Number(entry.resultCount || 0) + ' 条结果'));
    meta.append(el('span', '',
      entry.cached ? '缓存命中 ¥0.00' : '约 ¥' + money(entry.cost)));
    if (entry.createdAt) meta.append(el('span', '', entry.createdAt.slice(0, 16)));
    main.append(meta);
    top.append(main);
    card.append(top);

    const actions = el('div', 'lib-actions');
    const again = el('button', 'btn small primary', '再次搜索');
    again.type = 'button';
    again.addEventListener('click', () => replayHistory(entry));
    actions.append(again);
    const del = el('button', 'btn small danger', '删除');
    del.type = 'button';
    del.addEventListener('click', () => deleteHistoryEntry(entry, del));
    actions.append(del);
    card.append(actions);
    return card;
  }

  function replayHistory(entry) {
    refs.radarKeyword.value = entry.keyword || '';
    const ids = Array.isArray(entry.platforms) && entry.platforms.length
      ? entry.platforms : [entry.platform];
    setPlatformSelection(ids);
    savePlatformPref();
    const days = String(entry.days || 7);
    if (Array.from(refs.radarDays.options).some((o) => o.value === days)) {
      refs.radarDays.value = days;
    }
    const limit = String(entry.limit || 20);
    if (Array.from(refs.radarLimit.options).some((o) => o.value === limit)) {
      refs.radarLimit.value = limit;
    }
    syncDaysState();
    renderPlatformHint();
    switchTab('radar');
    runRadar();
  }

  async function deleteHistoryEntry(entry, button) {
    if (button.dataset.armed !== '1') {
      button.dataset.armed = '1';
      button.textContent = '再点一次确认';
      window.setTimeout(() => {
        button.dataset.armed = '';
        button.textContent = '删除';
      }, 3000);
      return;
    }
    busy(button, true, '删除中…');
    try {
      const data = await api('/content-lab/api/history/' + Number(entry.id),
        { method: 'DELETE' });
      state.history = state.history.filter((row) => row.id !== entry.id);
      const total = Number(data.total || 0);
      if (state.status) state.status.historyCount = total;
      refs.histCount.textContent = String(total);
      refs.histMeta.textContent = total ? '共 ' + total + ' 条搜索记录' : '每次机会雷达搜索都会记录在这里。';
      renderHistory();
      toast('已删除');
    } catch (error) {
      busy(button, false);
      toast(error.message, 'err');
    }
  }

  async function clearHistory(button) {
    if (button.dataset.armed !== '1') {
      button.dataset.armed = '1';
      button.textContent = '再点一次清空';
      window.setTimeout(() => {
        button.dataset.armed = '';
        button.textContent = '清空历史';
      }, 3000);
      return;
    }
    busy(button, true, '清空中…');
    try {
      await api('/content-lab/api/history', { method: 'DELETE' });
      state.history = [];
      if (state.status) state.status.historyCount = 0;
      refs.histCount.textContent = '0';
      refs.histMeta.textContent = '每次机会雷达搜索都会记录在这里。';
      renderHistory();
      toast('搜索历史已清空');
    } catch (error) {
      toast(error.message, 'err');
    } finally {
      button.dataset.armed = '';
      busy(button, false);
      button.textContent = '清空历史';
    }
  }

  // ---------------- 视频下载 ----------------
  function downloadUrlFromText(text) {
    const match = String(text || '').match(/https?:\/\/[^\s<>"'，。；：！？、（）【】《》]+/i);
    if (!match) return '';
    return match[0].replace(/[.,;:!?，。；：！？、)）\]】》>"']+$/, '');
  }

  function detectDownloadTarget(text) {
    const url = downloadUrlFromText(text);
    if (!url) return null;
    let host = '';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch (error) {
      return null;
    }
    const hit = DOWNLOAD_HOSTS.find((row) => host === row[0] || host.endsWith('.' + row[0]));
    if (!hit) return { url, host, id: '', label: '未识别平台', supported: false };
    return { url, host, id: hit[1], label: hit[2], supported: hit[3] };
  }

  function renderDownloadDetect() {
    if (!refs.downloadDetected) return;
    clear(refs.downloadDetected);
    const target = detectDownloadTarget(refs.downloadUrl.value);
    if (!target) {
      refs.downloadDetected.append(el('span', 'chip', '等待粘贴链接'));
      return;
    }
    const spec = platformSpec(target.id);
    if (target.id) refs.downloadDetected.append(platformPill(target.id, target.label));
    if (target.supported) {
      refs.downloadDetected.append(el('span', 'chip hot', '已识别：' + target.label + ' · 可下载'));
    } else if (target.id) {
      refs.downloadDetected.append(el('span', 'chip amber',
        target.label + '暂未开放下载' + (target.id === 'jinritoutiao' ? '（RedFox 没有下载接口）' : '（先做国内平台）')));
    } else {
      refs.downloadDetected.append(el('span', 'chip amber', '没识别出平台，支持：抖音 / B站 / 小红书 / 快手 / 视频号 / 微博'));
    }
    if (spec && spec.label && target.id) {
      refs.downloadDetected.append(el('span', 'chip', '链接：' + target.host));
    }
  }

  function durationText(seconds) {
    const total = Math.max(0, Number(seconds || 0));
    if (!total) return '';
    const m = Math.floor(total / 60);
    const s = Math.round(total % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  function renderDownload(data) {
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
    note.append(el('b', '', '已拿到无水印视频直链。'));
    note.append(el('span', '', '点「保存视频」由本站转发下载；链接过期后重新解析即可。'));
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
    const text = refs.downloadUrl.value.trim();
    if (!text) {
      toast('先粘贴视频链接或分享文案', 'err');
      refs.downloadUrl.focus();
      return;
    }
    const target = detectDownloadTarget(text);
    if (target && target.id && !target.supported) {
      toast(target.label + '暂未开放视频下载', 'err');
      return;
    }
    if (state.status && state.status.ready === false) {
      toast('RedFox Key 还没配置，暂时不能解析', 'err');
      return;
    }
    busy(refs.downloadBtn, true, '解析中…');
    refs.downloadEmpty.hidden = false;
    clear(refs.downloadEmpty);
    refs.downloadEmpty.append(el('b', '', '正在识别平台并调用 RedFox…'));
    refs.downloadEmpty.append(el('span', '', '通常需要几秒；同一时间只处理一条。'));
    refs.downloadResult.hidden = true;
    try {
      const data = await api('/content-lab/api/download', {
        method: 'POST',
        body: { url: text },
      });
      applyBudget(data);
      renderDownload(data);
      toast('解析完成，点「保存视频」下载');
    } catch (error) {
      refs.downloadResult.hidden = true;
      refs.downloadEmpty.hidden = false;
      clear(refs.downloadEmpty);
      refs.downloadEmpty.append(el('b', '', '解析失败'));
      refs.downloadEmpty.append(el('span', '', error.message));
      toast(error.message, 'err');
    } finally {
      busy(refs.downloadBtn, false);
    }
  }

  // ---------------- 内容罗盘 ----------------
  function fillProfileForm(profile) {
    const p = profile || {};
    refs.pfNiche.value = p.niche || '';
    refs.pfAudience.value = p.audience || '';
    refs.pfStyle.value = p.style || '';
    refs.pfTaboo.value = p.taboo || '';
    refs.pfGoal.value = p.goal || '';
    const picked = new Set(Array.isArray(p.platforms) ? p.platforms : []);
    document.querySelectorAll('.pfPlatform').forEach((input) => {
      input.checked = picked.has(input.value);
    });
  }

  function openProfile() {
    fillProfileForm(state.profile);
    if (typeof refs.profileDialog.showModal === 'function') refs.profileDialog.showModal();
    else refs.profileDialog.setAttribute('open', '');
  }

  function closeProfile() {
    if (typeof refs.profileDialog.close === 'function') refs.profileDialog.close();
    else refs.profileDialog.removeAttribute('open');
  }

  async function saveProfile(event) {
    event.preventDefault();
    const platforms = Array.from(document.querySelectorAll('.pfPlatform'))
      .filter((input) => input.checked).map((input) => input.value);
    const body = {
      niche: refs.pfNiche.value.trim(),
      audience: refs.pfAudience.value.trim(),
      platforms,
      style: refs.pfStyle.value.trim(),
      taboo: refs.pfTaboo.value.trim(),
      goal: refs.pfGoal.value.trim(),
    };
    const button = refs.profileForm.querySelector('button[type="submit"]');
    busy(button, true, '保存中…');
    try {
      const data = await api('/content-lab/api/profile', { method: 'PUT', body });
      state.profile = data.profile || body;
      if (state.status) state.status.profile = state.profile;
      renderProfileMini();
      closeProfile();
      toast('内容罗盘已保存；下次拆解会参考它');
    } catch (error) {
      toast(error.message, 'err');
    } finally {
      busy(button, false);
    }
  }

  // ---------------- 小工具 ----------------
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(String(text || ''));
      toast('已复制');
    } catch (error) {
      const field = document.createElement('textarea');
      field.value = String(text || '');
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.append(field);
      field.select();
      try {
        document.execCommand('copy');
        toast('已复制');
      } catch (err) {
        toast('复制失败，请手动选择', 'err');
      }
      field.remove();
    }
  }

  function wire() {
    refs.radarForm.addEventListener('submit', (event) => {
      event.preventDefault();
      runRadar();
    });
    refs.breakdownForm.addEventListener('submit', (event) => {
      event.preventDefault();
      runBreakdown(false);
    });
    refs.downloadForm.addEventListener('submit', (event) => {
      event.preventDefault();
      runDownload();
    });
    refs.downloadUrl.addEventListener('input', renderDownloadDetect);
    refs.watchForm.addEventListener('submit', (event) => {
      event.preventDefault();
      runWatchReview();
    });
    if (refs.watchPaste) {
      refs.watchPaste.addEventListener('click', readWatchClipboard);
    }
    refs.watchVerdictPicks.querySelectorAll('input').forEach((input) => {
      input.addEventListener('change', syncWatchVerdict);
    });
    refs.watchConfidence.addEventListener('input', () => {
      refs.watchConfidenceVal.textContent = refs.watchConfidence.value + '%';
    });
    refs.watchContent.addEventListener('input', syncWatchCount);
    refs.watchRefresh.addEventListener('click', loadWatchReviews);
    refs.bdForce.addEventListener('click', () => runBreakdown(true));
    refs.bdSave.addEventListener('click', saveBreakdownMeta);
    refs.bdWrite.addEventListener('click', () => {
      if (!state.breakdown) return;
      sendToArticle(state.breakdown.item, state.breakdown.analysis);
    });
    refs.libRefresh.addEventListener('click', () => loadLibrary());
    refs.histRefresh.addEventListener('click', () => loadHistory());
    refs.histClear.addEventListener('click', () => clearHistory(refs.histClear));
    refs.profileOpen.addEventListener('click', openProfile);
    refs.profileClose.addEventListener('click', closeProfile);
    refs.profileCancel.addEventListener('click', closeProfile);
    refs.profileForm.addEventListener('submit', saveProfile);
    document.querySelectorAll('.lab-tab').forEach((button) => {
      button.addEventListener('click', () => switchTab(button.dataset.tab));
    });
    if (refs.radarPlatformAll) {
      refs.radarPlatformAll.addEventListener('click', () => {
        setPlatformSelection(platformOptions().map((spec) => spec.id));
        onPlatformChange();
      });
    }
    if (refs.radarPlatformClear) {
      refs.radarPlatformClear.addEventListener('click', () => {
        setPlatformSelection([]);
        onPlatformChange();
      });
    }
    renderStatusOptions();
  }

  async function init() {
    cacheRefs();
    wire();
    syncWatchCount();
    renderPlatformPicks();
    // 先用回退清单把平台多选画出来，/status 回来后再校正成本提示。
    renderPlatformSelect();
    renderPlatformHint();
    const params = new URLSearchParams(window.location.search);
    // ?share= 用于手机分享后直接落到观看判断：整段分享文案都塞在这里，
    // 服务端提交时会自动取第一个链接。为了少一次点页签，带 share 就直接切到观看判断。
    const shared = [params.get('share'), params.get('text'), params.get('url')]
      .map((value) => String(value || '').trim())
      .filter(Boolean)
      .join('\n');
    const initialTab = shared ? 'watch' : (params.get('tab') || 'radar');
    switchTab(initialTab, false);
    await loadStatus();
    loadLibrary();
    const recordId = Number(params.get('r') || 0);
    if (initialTab === 'watch' && recordId) {
      openWatchRecord(recordId);
    } else if (initialTab === 'watch' && shared) {
      refs.watchUrl.value = shared.slice(0, 2000);
      const sharedTitle = (params.get('title') || '').trim();
      if (sharedTitle && !refs.watchTitle.value.trim()) {
        refs.watchTitle.value = sharedTitle.slice(0, 200);
      }
      // 分享文案已经放进输入框，别继续挂在地址栏里：刷新或再切页签时
      // 不会重复带入，也不会把整段口令留在浏览器历史里。
      try {
        const clean = new URL(window.location.href);
        ['share', 'text', 'url', 'title'].forEach((key) => clean.searchParams.delete(key));
        clean.searchParams.set('tab', 'watch');
        window.history.replaceState({}, '', clean.pathname + clean.search + clean.hash);
      } catch (error) { /* 老浏览器不支持就留着，不影响已填入的内容 */ }
      toast('已从分享链接带入，补上视频转述就能判断');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
