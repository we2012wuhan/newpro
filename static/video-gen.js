/* AI 文生视频 /video-gen
 * 提示词导演台 + 规则体检 + 异步任务轮询。
 * 所有服务端文本都用 textContent / createElement 渲染，不拼 innerHTML。
 */
const $ = (id) => document.getElementById(id);

const state = {
  status: null,
  mode: 'structured',
  ratio: '16:9',
  resolution: '480p',
  duration: 5,
  model: '',
  activePreset: '',
  current: null,
  currentId: '',
  pollTimer: 0,
  pollFails: 0,
  submitting: false,
  history: [],
  statusLoaded: false,
};

const PRESETS = [
  {
    key: 'product', label: '产品广告', hint: '固定镜头 + 柔光，香水瓶缓慢旋转，最容易稳定出片。',
    fields: {
      subject: '一瓶白色磨砂玻璃香水瓶', action: '在浅色台面上缓慢旋转',
      scene: '极简摄影棚，米色背景', camera: '固定镜头', light: '柔光',
      style: '产品广告', avoid: '杂乱文字、多余道具',
    },
    ratio: '1:1', resolution: '720p', duration: 5,
  },
  {
    key: 'nature', label: '自然风景', hint: '缓慢推近 + 晨光，让水流成为画面里唯一的运动。',
    fields: {
      subject: '山谷里的一条溪流', action: '水流从石块间穿过',
      scene: '清晨的森林，薄雾', camera: '缓慢推近', light: '晨光',
      style: '写实电影感', avoid: '人物、建筑',
    },
    ratio: '16:9', resolution: '720p', duration: 8,
  },
  {
    key: 'person', label: '人物短片', hint: '5 秒只做一个回头动作；别让人物同时走、跑、挥手。',
    fields: {
      subject: '一位穿米色风衣的年轻女性', action: '回头看向镜头并轻轻微笑',
      scene: '傍晚的城市街道', camera: '镜头跟随', light: '黄昏光',
      style: '写实电影感', avoid: '其他行人、清晰可读的招牌文字',
    },
    ratio: '9:16', resolution: '720p', duration: 5,
  },
  {
    key: '3d', label: '3D 动画', hint: '圆润主体 + 简单动作，先用 480p 试动作节奏。',
    fields: {
      subject: '一只圆滚滚的小机器人', action: '在草地上挥手，向前走了两步',
      scene: '柔和色调的玩具世界', camera: '中景', light: '柔光',
      style: '3D动画', avoid: '复杂机械细节、文字',
    },
    ratio: '16:9', resolution: '480p', duration: 5,
  },
  {
    key: 'cyber', label: '赛博朋克城市', hint: '夜景 + 霓虹光，车辆疾驰，镜头跟随一个方向。',
    fields: {
      subject: '一辆银色未来跑车', action: '在雨夜街道上疾驰',
      scene: '赛博朋克城市，霓虹招牌倒映在积水里', camera: '镜头跟随',
      light: '霓虹光', style: '写实电影感', avoid: '清晰可读的文字、logo',
    },
    ratio: '21:9', resolution: '720p', duration: 8,
  },
  {
    key: 'food', label: '美食特写', hint: '特写 + 暖光，热气升起和夹起面条都是慢动作细节。',
    fields: {
      subject: '一碗刚出炉的番茄牛肉面', action: '热气缓缓升起，筷子夹起面条',
      scene: '木质桌面，厨房暖光', camera: '特写', light: '暖色灯光',
      style: '产品广告', avoid: '杂乱餐具、文字',
    },
    ratio: '9:16', resolution: '720p', duration: 5,
  },
];

const STAGE_LABELS = {
  queued: '排队中',
  claimed: '准备提交',
  creating: '正在提交到方舟',
  queued_remote: '方舟排队中',
  resuming: '继续查询原任务',
  generating: '生成画面中',
  downloading: '下载成片中',
  done: '完成',
  failed: '失败',
};

const STATUS_LABELS = {
  queued: '排队中',
  running: '生成中',
  succeeded: '已完成',
  failed: '失败',
};

const ACTION_WORDS = [
  '走', '跑', '跳', '转身', '挥手', '微笑', '拿起', '放下', '流动',
  '飘动', '升起', '落下', '打开', '推开', '拉动', '环绕', '旋转',
  '飞行', '倒下', '夹起', '回头', '伸手', '举起', '移动', '驶过',
  '疾驰', '奔跑', '说话', '唱歌', '穿过',
];

const BUZZ_RE = /电影感|史诗|杰作|大师作品|4K|8K|超清|best quality|masterpiece|ultra detailed|震撼|壁纸级/gi;
const SUBJECT_RE = /一个|一位|一只|一辆|一碗|一瓶|一台|一名|画面中|镜头里|主角|少女|男子|女人|男人|孩子|猫|狗|机器人|汽车|产品|人物/;
const SCENE_RE = /街道|房间|森林|海边|海面|山谷|山|城市|桌面|厨房|雨中|夜晚|清晨|黄昏|摄影棚|草地|天空|室内|室外|巷子|车站|教室|办公室|沙漠|雪山|湖畔|台面/;
const CAMERA_RE = /固定镜头|推近|拉远|摇镜|跟随|环绕|俯拍|仰拍|特写|全景|中景|镜头/;
const LIGHT_RE = /逆光|柔光|霓虹|晨光|黄昏|棚拍|灯光|自然光|光线|光/;
const STYLE_RE = /写实|电影感|动画|插画|胶片|赛博朋克|产品广告|纪录片|3D/;
const SOUND_RE = /声|音|说|喊|唱|旁白|对白|音乐|风|雨|海浪|鸟|脚步|呼吸|笑|嘈杂|车流/;
const SPEECH_RE = /说话|对白|旁白|喊|唱歌|说：|说道/;

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status || 0;
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) { node.className = className; }
  if (text !== undefined && text !== null) { node.textContent = String(text); }
  return node;
}

function clearNode(node) {
  while (node && node.firstChild) { node.removeChild(node.firstChild); }
}

let toastTimer = 0;
function toast(message, isError) {
  const box = $('videoGenToast');
  if (!box) { return; }
  box.textContent = message;
  box.classList.toggle('err', !!isError);
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), 3600);
}

async function api(path, options) {
  const init = Object.assign({ headers: { 'Content-Type': 'application/json' } }, options || {});
  let resp;
  try {
    resp = await fetch(path, init);
  } catch (err) {
    throw new ApiError('网络连接失败，请检查后重试', 0);
  }
  let data = null;
  try { data = await resp.json(); } catch (err) { data = null; }
  if (!resp.ok || !data || data.ok === false) {
    const message = (data && data.message) || ('请求失败（HTTP ' + resp.status + '）');
    throw new ApiError(message, resp.status);
  }
  return data;
}

function setBanner(message, kind) {
  const box = $('statusBanner');
  if (!box) { return; }
  if (!message) {
    box.hidden = true;
    box.textContent = '';
    return;
  }
  box.hidden = false;
  box.className = 'banner' + (kind === 'info' ? ' info' : '');
  box.textContent = message;
}

function promptLength() {
  return currentPrompt().length;
}

function buildPrompt() {
  const parts = [];
  const subject = $('fSubject').value.trim();
  const action = $('fAction').value.trim();
  const scene = $('fScene').value.trim();
  const camera = $('fCamera').value;
  const light = $('fLight').value;
  const style = $('fStyle').value;
  const avoid = $('fAvoid').value.trim();
  [subject, action, scene, camera, light, style].forEach((item) => {
    if (item) { parts.push(item); }
  });
  let text = parts.join('，');
  if (avoid) { text += (text ? '；' : '') + '避免出现：' + avoid; }
  return text;
}

function currentPrompt() {
  if (state.mode === 'raw') { return $('promptRaw').value.trim(); }
  return buildPrompt();
}

function updatePreview() {
  const preview = $('promptPreview');
  if (!preview) { return; }
  if (state.mode !== 'structured') { return; }
  preview.value = buildPrompt();
}

function setMode(mode, force) {
  if (mode === state.mode) { return; }
  if (mode === 'structured' && !force) {
    const raw = $('promptRaw').value.trim();
    const built = buildPrompt().trim();
    if (raw && raw !== built) {
      if (!window.confirm('切回结构化会用上面的字段重新拼提示词，覆盖「直接写」的内容。继续？')) {
        return;
      }
    }
  }
  state.mode = mode;
  $('promptMode').dataset.mode = mode;
  const structured = $('structuredPanel');
  const raw = $('rawPanel');
  if (mode === 'structured') {
    structured.hidden = false;
    raw.hidden = true;
    $('promptPreview').value = buildPrompt();
  } else {
    structured.hidden = true;
    raw.hidden = false;
    const built = buildPrompt();
    if (built) { $('promptRaw').value = built; }
  }
  document.querySelectorAll('.mode-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.mode === mode);
  });
  updateAll();
}

function markCustom() {
  state.activePreset = '';
  document.querySelectorAll('.preset').forEach((btn) => btn.classList.remove('active'));
}

function renderPresets() {
  const grid = $('presetGrid');
  clearNode(grid);
  PRESETS.forEach((preset) => {
    const btn = el('button', 'preset', preset.label);
    btn.type = 'button';
    btn.dataset.key = preset.key;
    btn.title = preset.hint;
    btn.addEventListener('click', () => applyPreset(preset));
    grid.appendChild(btn);
  });
}

function applyPreset(preset) {
  $('fSubject').value = preset.fields.subject || '';
  $('fAction').value = preset.fields.action || '';
  $('fScene').value = preset.fields.scene || '';
  $('fCamera').value = preset.fields.camera || '';
  $('fLight').value = preset.fields.light || '';
  $('fStyle').value = preset.fields.style || '';
  $('fAvoid').value = preset.fields.avoid || '';
  state.ratio = preset.ratio;
  state.resolution = preset.resolution;
  state.duration = preset.duration;
  state.activePreset = preset.key;
  document.querySelectorAll('.preset').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.key === preset.key);
  });
  $('presetHint').textContent = preset.hint;
  if (state.mode !== 'structured') {
    setMode('structured', true);
  }
  syncParamGroups();
  updateAll();
}

function shapeFor(key) {
  const sizes = {
    '16:9': [21, 12], '9:16': [12, 21], '1:1': [16, 16],
    '4:3': [20, 15], '3:4': [15, 20], '21:9': [23, 10], adaptive: [16, 16],
  };
  const size = sizes[key] || [16, 12];
  const shape = el('span', 'shape');
  shape.style.width = size[0] + 'px';
  shape.style.height = size[1] + 'px';
  if (key === 'adaptive') { shape.style.borderStyle = 'dashed'; }
  return shape;
}

function setActive(container, value) {
  container.querySelectorAll('button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.value === String(value));
  });
}

function renderRatioGroup() {
  const box = $('ratioGroup');
  clearNode(box);
  const items = (state.status && state.status.ratios) || [
    { key: '16:9', label: '16:9 横屏', hint: '' },
  ];
  items.forEach((item) => {
    const btn = el('button');
    btn.type = 'button';
    btn.dataset.value = item.key;
    btn.title = (item.label || item.key) + (item.hint ? ' · ' + item.hint : '');
    btn.appendChild(shapeFor(item.key));
    btn.appendChild(el('span', '', item.key));
    btn.addEventListener('click', () => {
      state.ratio = item.key;
      setActive(box, item.key);
      updateAll();
    });
    box.appendChild(btn);
  });
  setActive(box, state.ratio);
}

function renderResolutionGroup() {
  const box = $('resolutionGroup');
  clearNode(box);
  const items = (state.status && state.status.resolutions) || [
    { key: '480p', label: '480p 草稿', hint: '' },
    { key: '720p', label: '720p 成片', hint: '' },
  ];
  items.forEach((item) => {
    const btn = el('button');
    btn.type = 'button';
    btn.dataset.value = item.key;
    btn.title = (item.label || item.key) + (item.hint ? ' · ' + item.hint : '');
    const label = item.label || item.key;
    const bits = label.split(/\s+/);
    btn.appendChild(el('span', '', bits[0]));
    if (bits.length > 1) { btn.appendChild(el('span', 'sub2', bits.slice(1).join(' '))); }
    btn.addEventListener('click', () => {
      state.resolution = item.key;
      setActive(box, item.key);
      updateAll();
    });
    box.appendChild(btn);
  });
  setActive(box, state.resolution);
}

function renderDurationGroup() {
  const box = $('durationGroup');
  clearNode(box);
  const items = (state.status && state.status.durations) || [5];
  items.forEach((value) => {
    const btn = el('button', '', value + ' 秒');
    btn.type = 'button';
    btn.dataset.value = String(value);
    btn.addEventListener('click', () => {
      state.duration = Number(value);
      setActive(box, value);
      updateAll();
    });
    box.appendChild(btn);
  });
  setActive(box, state.duration);
}

function syncParamGroups() {
  if ($('ratioGroup').childElementCount) { setActive($('ratioGroup'), state.ratio); }
  if ($('resolutionGroup').childElementCount) { setActive($('resolutionGroup'), state.resolution); }
  if ($('durationGroup').childElementCount) { setActive($('durationGroup'), state.duration); }
}

function renderModelSelect() {
  const select = $('modelSelect');
  if (!select) { return; }
  const models = (state.status && state.status.models) || [];
  clearNode(select);
  models.forEach((model) => {
    const option = el('option', '', model.label + (model.note ? ' · ' + model.note : ''));
    option.value = model.id;
    select.appendChild(option);
  });
  if (models.length) {
    const wanted = state.model && models.some((m) => m.id === state.model)
      ? state.model : ((state.status && state.status.model) || models[0].id);
    select.value = wanted;
    state.model = wanted;
  }
}

function updateCost() {
  const prices = (state.status && state.status.prices) || { '480p': 0.44, '720p': 0.99 };
  const price = Number(prices[state.resolution] || (state.resolution === '720p' ? 0.99 : 0.44));
  const estimate = price * state.duration;
  $('costEstimate').textContent = '¥' + estimate.toFixed(2);
  $('costNote').textContent = state.resolution + ' 约 ¥' + price.toFixed(2)
    + '/秒 × ' + state.duration + ' 秒；这是估算，实际以方舟账单为准。';
}

function addIssue(issues, level, text, penalty) {
  issues.push({ level: level, text: text });
  return Number(penalty) || 0;
}

function checkPrompt(text, duration, audioOn, structuredSubject) {
  const clean = String(text || '').trim();
  const issues = [];
  if (!clean) {
    return {
      score: 0, grade: '先写描述', tone: 'bad',
      issues: [{ level: 'bad', text: '还没有提示词：先写主体、一个动作和场景。' }],
    };
  }

  let score = 100;
  const subjectOk = Boolean(structuredSubject) || SUBJECT_RE.test(clean);
  if (!subjectOk) {
    score -= addIssue(issues, 'bad', '没有明确主体：写清画面里最主要的人或物。', 24);
  }

  const actions = ACTION_WORDS.filter((word) => clean.includes(word));
  if (!actions.length) {
    score -= addIssue(issues, 'bad', '没有能看见的动作：加一个具体动作，例如「缓慢旋转」「回头微笑」。', 20);
  }

  if (!SCENE_RE.test(clean)) {
    score -= addIssue(issues, 'bad', '缺少场景：说明在哪里、周围有什么。', 14);
  }
  if (!CAMERA_RE.test(clean)) {
    score -= addIssue(issues, 'warn', '没有镜头：加一个景别或运镜，例如「特写」「固定镜头」。', 6);
  }
  if (!LIGHT_RE.test(clean)) {
    score -= addIssue(issues, 'warn', '没有光线：加「柔光」「黄昏光」或「霓虹光」。', 6);
  }
  if (!STYLE_RE.test(clean)) {
    score -= addIssue(issues, 'warn', '没有风格：加「写实电影感」「3D动画」或「产品广告」。', 4);
  }

  const buzzy = clean.match(BUZZ_RE) || [];
  if (buzzy.length >= 2) {
    score -= addIssue(issues, 'bad',
      '空泛堆词太多（' + buzzy.slice(0, 3).join('、') + '）：换成具体的画面细节更有效。', 12);
  }

  const fixedCamera = /固定镜头|画面不动|固定机位|静止画面/.test(clean);
  const movingCameras = ['推近', '拉远', '摇镜', '跟随', '环绕', '平移', '移动镜头', '旋转镜头']
    .filter((word) => clean.includes(word));
  if (fixedCamera && movingCameras.length) {
    score -= addIssue(issues, 'bad', '镜头冲突：同时写了固定镜头和运动镜头，只保留一种。', 18);
  } else if (movingCameras.length >= 2) {
    score -= addIssue(issues, 'warn', '一次用了多个运动镜头，镜头容易乱；一条视频只选一种。', 8);
  }

  const day = /白天|日间|阳光明媚|正午/.test(clean);
  const night = /夜晚|夜色|深夜|晚上/.test(clean);
  const indoor = /室内|房间里|厨房|教室|办公室/.test(clean);
  const outdoor = /室外|户外|街道|森林|海滩|山谷/.test(clean);
  if (day && night) {
    score -= addIssue(issues, 'warn', '环境冲突：同时写了白天和夜晚，模型会随机选一个。', 8);
  }
  if (indoor && outdoor) {
    score -= addIssue(issues, 'warn', '环境冲突：同时写了室内和室外，先说清镜头在哪儿。', 8);
  }
  if (/特写/.test(clean) && /全景/.test(clean)) {
    score -= addIssue(issues, 'warn', '景别冲突：特写和全景同时出现，选一个更贴近内容的。', 8);
  }

  const length = clean.length;
  const guide = duration <= 5 ? [60, 150] : (duration <= 10 ? [80, 220] : [120, 400]);
  if (length < 20) {
    score -= addIssue(issues, 'warn', '提示词太短：' + duration + ' 秒建议 ' + guide[0] + '–'
      + guide[1] + ' 字，把主体、动作、场景写清楚。', 6);
  } else if (length < 40) {
    score -= addIssue(issues, 'warn', '还可以再具体一点：' + duration + ' 秒建议 '
      + guide[0] + '–' + guide[1] + ' 字。', 4);
  } else if (duration <= 10 && length > 300) {
    score -= addIssue(issues, 'warn', '10 秒以内写到 300 字以上容易顾此失彼，建议拆成两条短镜头。', 8);
  } else if (length > 400) {
    score -= addIssue(issues, 'warn', '提示词偏长，删掉不影响画面的形容词，或拆成多条。', 8);
  }

  const avoidText = /避免出现[^。；]*?(文字|字幕|logo|LOGO|标志)/i.test(clean);
  if (!avoidText && /中文文字|字幕|清晰文字|logo|LOGO|标志/.test(clean)) {
    score -= addIssue(issues, 'warn', '模型写中文和 logo 容易乱码，尽量只在「避免出现」里写。', 6);
  }

  if (duration <= 5 && actions.length >= 3) {
    score -= addIssue(issues, 'bad', '动作过载：5 秒里出现了 ' + actions.length
      + ' 个动作，只保留一个主要动作。', 16);
  } else if (duration <= 10 && actions.length >= 5) {
    score -= addIssue(issues, 'warn', '动作有点多：10 秒内建议不超过 2–3 个连续动作。', 8);
  }

  if (audioOn && !SOUND_RE.test(clean)) {
    addIssue(issues, 'warn',
      '打开了音频，但没写声音；可以补「雨声」「脚步」「她说：慢一点」，不扣分。', 0);
  }
  if (!audioOn && SPEECH_RE.test(clean)) {
    addIssue(issues, 'warn',
      '音频已关闭，但提示词里有说话/对白；要么打开音频，要么删掉对白。', 0);
  }

  score = Math.max(0, Math.min(100, score));
  const order = { bad: 0, warn: 1, good: 2 };
  issues.sort((a, b) => order[a.level] - order[b.level]);

  let grade;
  let tone;
  if (score >= 85) {
    grade = '可以直接生成';
    tone = 'ok';
    if (!issues.some((item) => item.level === 'bad')) {
      issues.unshift({ level: 'good', text: '结构完整：主体、动作、场景都写清楚了。' });
    }
  } else if (score >= 65) {
    grade = '再补 1–2 项';
    tone = 'warn';
  } else {
    grade = '先补齐主体、动作、场景';
    tone = 'bad';
  }
  return { score: score, grade: grade, tone: tone, issues: issues };
}

function renderHealth() {
  const text = currentPrompt();
  const subject = state.mode === 'structured' ? $('fSubject').value.trim() : '';
  const audioOn = $('audioToggle').checked;
  const result = checkPrompt(text, state.duration, audioOn, subject);

  $('healthScore').textContent = String(result.score);
  const grade = $('healthGrade');
  grade.textContent = result.grade;
  grade.className = 'health-grade ' + (result.tone === 'ok' ? 'ok' : result.tone === 'bad' ? 'bad' : 'warn');

  const fill = $('healthFill');
  fill.style.width = result.score + '%';
  fill.style.background = result.score >= 85 ? 'var(--ok)'
    : result.score >= 65 ? 'var(--gold)' : 'var(--err)';

  const list = $('healthList');
  clearNode(list);
  result.issues.slice(0, 8).forEach((issue) => {
    const li = el('li', issue.level, issue.text);
    list.appendChild(li);
  });
  $('promptCount').textContent = text.length + ' / 2000';
}

function updateQuotaLine() {
  const status = state.status;
  const line = $('quotaLine');
  const pill = $('quotaPill');
  if (!status) {
    pill.textContent = '今日 -- / -- 秒';
    line.textContent = '每日额度加载中…';
    return;
  }
  const used = Number(status.usedToday || 0);
  const limit = Number(status.dailyLimit || 0);
  const remaining = Math.max(0, Number(status.remainingSeconds || 0));
  pill.textContent = '今日 ' + used + ' / ' + limit + ' 秒';
  const bits = ['今日已用 ' + used + ' / ' + limit + ' 秒', '剩余 ' + remaining + ' 秒'];
  if (status.queued) { bits.push('队列 ' + status.queued + ' 条'); }
  if (!status.ready) { bits.push('服务端未配置方舟 Key'); }
  line.textContent = bits.join(' · ');
}

function updateGenerateState() {
  const btn = $('generateBtn');
  const status = state.status;
  const prompt = currentPrompt();
  let text = '生成视频';
  let disabled = state.submitting;

  if (state.submitting) {
    text = '提交中…';
  } else if (!status) {
    text = '正在读取配置…';
    disabled = true;
  } else if (!status.ready) {
    text = '暂不可用（缺方舟 Key）';
    disabled = true;
  } else if (prompt.length < 3) {
    text = '先写提示词';
    disabled = true;
  } else if (state.duration > Number(status.remainingSeconds || 0)) {
    text = '今日额度不足';
    disabled = true;
  }

  btn.disabled = disabled;
  btn.textContent = text;
  if (status && status.ready && state.duration > Number(status.remainingSeconds || 0)) {
    btn.title = '今日还剩 ' + status.remainingSeconds + ' 秒，本次需要 ' + state.duration + ' 秒';
  } else {
    btn.title = '';
  }
}

function updateAll() {
  updatePreview();
  renderHealth();
  updateCost();
  updateQuotaLine();
  updateGenerateState();
}

function renderStatus() {
  const status = state.status;
  if (!status) { return; }
  if (!state.statusLoaded) {
    state.statusLoaded = true;
    state.ratio = status.defaults && status.defaults.ratio ? status.defaults.ratio : state.ratio;
    state.resolution = status.defaults && status.defaults.resolution
      ? status.defaults.resolution : state.resolution;
    state.duration = status.defaults && status.defaults.duration
      ? Number(status.defaults.duration) : state.duration;
    $('audioToggle').checked = !status.defaults || status.defaults.generateAudio !== false;
    $('watermarkToggle').checked = !!(status.defaults && status.defaults.watermark);
  }

  renderRatioGroup();
  renderResolutionGroup();
  renderDurationGroup();
  renderModelSelect();
  updateAll();

  if (!status.ready) {
    setBanner(status.missing || '服务端没有配置火山方舟 Key。', 'info');
  } else if (status.storageError) {
    setBanner('数据库暂时不可用：' + status.storageError + '，请稍后刷新。', 'error');
  } else {
    setBanner('', '');
  }
}

async function loadStatus() {
  try {
    state.status = await api('/video-gen/api/status');
    renderStatus();
  } catch (err) {
    setBanner('读取工具状态失败：' + err.message, 'error');
    updateGenerateState();
  }
}

function statusPillClass(status) {
  if (status === 'succeeded') { return 'pill ok'; }
  if (status === 'failed') { return 'pill bad'; }
  return 'pill run';
}

function buildProgress(job) {
  const wrap = el('div', 'progress-wrap');
  const track = el('div', 'progress-track');
  const bar = el('div', 'progress-bar');
  const progress = Math.max(0, Math.min(100, Number(job.progress || 0)));
  bar.style.width = progress + '%';
  track.appendChild(bar);
  wrap.appendChild(track);
  const row = el('div', 'progress-text');
  row.appendChild(el('span', '', STAGE_LABELS[job.stage] || STATUS_LABELS[job.status] || '处理中'));
  row.appendChild(el('span', '', progress + '%'));
  wrap.appendChild(row);
  return wrap;
}

function actionButton(label, className, handler) {
  const btn = el('button', 'btn ' + (className || ''), label);
  btn.type = 'button';
  btn.addEventListener('click', handler);
  return btn;
}

function copyText(text, successMessage) {
  const value = String(text || '');
  if (!value) { toast('没有可复制的内容', true); return; }
  const done = () => toast(successMessage || '已复制');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(value).then(done).catch(() => fallbackCopy(value, done));
  } else {
    fallbackCopy(value, done);
  }
}

function fallbackCopy(value, done) {
  const area = el('textarea');
  area.value = value;
  area.style.position = 'fixed';
  area.style.left = '-9999px';
  document.body.appendChild(area);
  area.select();
  try {
    if (document.execCommand('copy')) { done(); } else { toast('复制失败，请手动选中文本', true); }
  } catch (err) {
    toast('复制失败，请手动选中文本', true);
  }
  document.body.removeChild(area);
}

function applyJobParams(job) {
  if (job.prompt) {
    $('promptRaw').value = job.prompt;
    state.mode = 'raw';
    $('promptMode').dataset.mode = 'raw';
    $('structuredPanel').hidden = true;
    $('rawPanel').hidden = false;
    document.querySelectorAll('.mode-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.mode === 'raw');
    });
  }
  state.ratio = job.ratio || state.ratio;
  state.resolution = job.resolution || state.resolution;
  state.duration = Number(job.duration || state.duration);
  $('audioToggle').checked = !!job.generateAudio;
  $('watermarkToggle').checked = !!job.watermark;
  $('seedInput').value = job.seed ? String(job.seed) : '';
  if (job.model && $('modelSelect')) {
    const exists = Array.from($('modelSelect').options).some((opt) => opt.value === job.model);
    if (exists) {
      $('modelSelect').value = job.model;
      state.model = job.model;
    }
  }
  syncParamGroups();
  updateAll();
  toast('已回填提示词和参数，确认后再点生成');
  $('fSubject').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function deleteJob(jobId) {
  if (!jobId) { return; }
  if (!window.confirm('删除这条任务和视频？每日已占用的额度不会返还。')) { return; }
  try {
    await api('/video-gen/api/jobs/' + encodeURIComponent(jobId), { method: 'DELETE' });
    if (state.currentId === jobId) {
      state.currentId = '';
      state.current = null;
      stopPoll();
      renderJob(null);
    }
    toast('已删除');
    loadStatus();
    loadHistory();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderJob(job) {
  const empty = $('resultEmpty');
  const body = $('resultBody');
  const title = $('viewerTitle');
  const pill = $('statusPill');
  const meta = $('jobMeta');

  if (!job) {
    state.current = null;
    state.currentId = '';
    empty.hidden = false;
    body.hidden = true;
    clearNode(body);
    clearNode(meta);
    title.textContent = '还没有生成';
    pill.hidden = true;
    stopPoll();
    return;
  }

  state.current = job;
  state.currentId = job.id;
  empty.hidden = true;
  body.hidden = false;

  title.textContent = job.status === 'succeeded'
    ? '成片已就绪'
    : (job.status === 'failed' ? '这次没有生成成功' : '正在生成视频');
  pill.hidden = false;
  pill.className = statusPillClass(job.status);
  pill.textContent = STATUS_LABELS[job.status] || job.status;

  clearNode(meta);
  [job.resolution, job.ratio, job.duration + ' 秒',
    job.generateAudio ? '有声音' : '无声音', job.model]
    .forEach((item) => { if (item) { meta.appendChild(el('span', '', item)); } });

  clearNode(body);
  const videoBox = el('div', 'video-box');

  if (job.status === 'queued' || job.status === 'running') {
    videoBox.appendChild(el('div', 'placeholder',
      '视频还在生成。可以先去做别的，页面会自动刷新进度；刷新页面后任务也不会丢。'));
    body.appendChild(videoBox);
    body.appendChild(buildProgress(job));
  } else if (job.status === 'failed') {
    videoBox.appendChild(el('div', 'placeholder', '这次没有生成成功，可以按失败原因调整后再试。'));
    body.appendChild(videoBox);
    if (job.error) { body.appendChild(el('div', 'job-error', job.error)); }
  } else {
    const file = job.file || {};
    if (file.url) {
      const video = el('video');
      video.controls = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.src = file.url;
      videoBox.appendChild(video);
    } else {
      videoBox.appendChild(el('div', 'placeholder', '视频文件已被清理，请重新生成。'));
    }
    body.appendChild(videoBox);
  }

  if (job.prompt) {
    body.appendChild(el('div', 'prompt-preview', job.prompt));
  }

  const actions = el('div', 'actions');
  if (job.status === 'succeeded' && job.file && job.file.url) {
    const link = el('a', 'btn', '保存视频');
    link.href = job.file.url;
    link.download = job.file.name || 'video.mp4';
    actions.appendChild(link);
  }
  actions.appendChild(actionButton('复制提示词', 'ghost', () => copyText(job.prompt, '提示词已复制')));
  actions.appendChild(actionButton('再次生成', 'ghost', () => applyJobParams(job)));
  if (job.status === 'queued' || job.status === 'running') {
    actions.appendChild(actionButton('刷新进度', 'ghost', refreshCurrent));
  }
  if (job.status !== 'queued' && job.status !== 'running') {
    actions.appendChild(actionButton('删除任务', 'danger', () => deleteJob(job.id)));
  }
  body.appendChild(actions);

  if (job.status === 'queued' || job.status === 'running') {
    body.appendChild(el('div', 'job-note',
      '提交即占用每日秒数；失败或删除都不返还。生成完成会自动下载到本站。'));
  }
}

function selectJob(job) {
  if (!job) { return; }
  renderJob(job);
  renderHistory();
  if (job.status === 'queued' || job.status === 'running') {
    startPoll(job.id);
  } else {
    stopPoll();
  }
  if (window.innerWidth < 861) {
    $('viewerTitle').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function stopPoll() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = 0;
  }
}

function startPoll(jobId) {
  stopPoll();
  state.pollFails = 0;
  const tick = async () => {
    if (state.currentId !== jobId) { return; }
    try {
      const data = await api('/video-gen/api/jobs/' + encodeURIComponent(jobId));
      if (state.currentId !== jobId) { return; }
      state.pollFails = 0;
      renderJob(data.job);
      if (data.job.status !== 'queued' && data.job.status !== 'running') {
        stopPoll();
        loadStatus();
        loadHistory();
      }
    } catch (err) {
      if (err.status === 404) {
        stopPoll();
        toast('任务不存在或已过期', true);
        loadHistory();
        return;
      }
      state.pollFails += 1;
      if (state.pollFails >= 3) {
        stopPoll();
        toast('进度刷新中断，点「刷新进度」或重新加载页面继续', true);
      }
    }
  };
  tick();
  state.pollTimer = setInterval(tick, 2500);
}

async function refreshCurrent() {
  if (!state.currentId) {
    loadHistory();
    return;
  }
  try {
    const data = await api('/video-gen/api/jobs/' + encodeURIComponent(state.currentId));
    renderJob(data.job);
    if (data.job.status === 'queued' || data.job.status === 'running') {
      startPoll(data.job.id);
    }
  } catch (err) {
    toast(err.message, true);
  }
}

function renderHistory() {
  const list = $('historyList');
  const empty = $('historyEmpty');
  const count = $('historyCount');
  clearNode(list);
  count.textContent = state.history.length + ' 条';
  empty.hidden = state.history.length > 0;
  state.history.forEach((job) => {
    const card = el('div', 'h-card');
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.classList.toggle('active', job.id === state.currentId);

    const top = el('div', 'h-top');
    const pill = el('span', statusPillClass(job.status), STATUS_LABELS[job.status] || job.status);
    top.appendChild(pill);
    top.appendChild(el('span', 'pill', job.resolution + ' · ' + job.duration + ' 秒'));
    card.appendChild(top);

    card.appendChild(el('div', 'h-prompt', job.prompt || '（无提示词）'));
    const when = (job.createdAt || '').slice(5, 16);
    card.appendChild(el('div', 'h-meta', when + ' · ' + job.ratio
      + (job.generateAudio ? ' · 有声' : ' · 无声')));
    if (job.status === 'failed' && job.error) {
      card.appendChild(el('div', 'h-err', job.error));
    }

    card.addEventListener('click', () => selectJob(job));
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectJob(job);
      }
    });
    if (job.status !== 'queued' && job.status !== 'running') {
      const del = el('button', 'h-del', '×');
      del.type = 'button';
      del.title = '删除任务';
      del.setAttribute('aria-label', '删除任务');
      del.addEventListener('click', (event) => {
        event.stopPropagation();
        deleteJob(job.id);
      });
      card.appendChild(del);
    }
    list.appendChild(card);
  });
}

async function loadHistory() {
  try {
    const data = await api('/video-gen/api/jobs');
    state.history = data.items || [];
    renderHistory();
    if (!state.currentId) {
      const active = state.history.find((job) => job.status === 'queued' || job.status === 'running');
      if (active) {
        renderJob(active);
        startPoll(active.id);
      } else if (state.history.length) {
        renderJob(state.history[0]);
      }
    }
  } catch (err) {
    $('historyEmpty').hidden = false;
    $('historyEmpty').textContent = '历史读取失败：' + err.message;
  }
}

async function generate() {
  if (state.submitting) { return; }
  const prompt = currentPrompt();
  if (prompt.length < 3) {
    toast('先写一句画面描述', true);
    return;
  }
  const status = state.status;
  if (status && state.duration > Number(status.remainingSeconds || 0)) {
    toast('今日额度不足：还剩 ' + status.remainingSeconds + ' 秒，本次需要 ' + state.duration + ' 秒', true);
    return;
  }

  const rawSeed = $('seedInput').value.trim();
  let seed = 0;
  if (rawSeed) {
    seed = Number(rawSeed);
    if (!Number.isInteger(seed) || seed < 0 || seed > 2147483647) {
      toast('种子必须是 0–2147483647 之间的整数', true);
      return;
    }
  }

  state.submitting = true;
  updateGenerateState();
  try {
    const data = await api('/video-gen/api/jobs', {
      method: 'POST',
      body: JSON.stringify({
        prompt: prompt,
        ratio: state.ratio,
        resolution: state.resolution,
        duration: state.duration,
        generateAudio: $('audioToggle').checked,
        watermark: $('watermarkToggle').checked,
        seed: seed,
        model: $('modelSelect').value || state.model,
      }),
    });
    renderJob(data.job);
    startPoll(data.job.id);
    toast('已提交，正在排队生成');
    loadStatus();
    loadHistory();
    if (window.innerWidth < 861) {
      $('viewerTitle').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (err) {
    toast(err.message, true);
    if (err.status === 409 || err.status === 429 || err.status === 503) {
      loadStatus();
    }
  } finally {
    state.submitting = false;
    updateGenerateState();
  }
}

function bindEvents() {
  const structuredInputs = ['fSubject', 'fAction', 'fScene', 'fCamera', 'fLight', 'fStyle', 'fAvoid'];
  structuredInputs.forEach((id) => {
    const node = $(id);
    const eventName = node.tagName === 'SELECT' ? 'change' : 'input';
    node.addEventListener(eventName, () => {
      markCustom();
      updateAll();
    });
  });
  $('promptRaw').addEventListener('input', updateAll);
  $('audioToggle').addEventListener('change', updateAll);
  $('modelSelect').addEventListener('change', () => {
    state.model = $('modelSelect').value;
  });
  document.querySelectorAll('.mode-tab').forEach((tab) => {
    tab.addEventListener('click', () => setMode(tab.dataset.mode));
  });
  $('generateBtn').addEventListener('click', generate);
  $('historyJump').addEventListener('click', () => {
    $('historySection').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function init() {
  renderPresets();
  bindEvents();
  updateAll();
  loadStatus();
  loadHistory();
}

init();
