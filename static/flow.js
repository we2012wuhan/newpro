/* 语音工作流：语音输入 -> 计划解析 -> 计划展示 / 保存 / 回看。 */
(function () {
  'use strict';

  var TEXT_MIN = 4;
  var TEXT_MAX = 600;

  var state = {
    scenes: [],
    sceneMap: {},
    scene: '',
    plan: null,
    records: [],
    busy: false,
    planSeq: 0
  };

  var el = {};
  var planTimer = 0;
  var charCount = null;

  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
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
      return resp.json().catch(function () { return {}; }).then(function (data) {
        if (!resp.ok || !data || data.ok === false) {
          throw new Error((data && (data.message || data.msg)) ||
            ('请求失败（HTTP ' + resp.status + '）'));
        }
        return data;
      });
    });
  }

  function toast(text, isErr) {
    if (!el.toast) { return; }
    el.toast.textContent = text || '';
    el.toast.className = 'toast show' + (isErr ? ' bad' : '');
    clearTimeout(el.toast._timer);
    el.toast._timer = setTimeout(function () {
      el.toast.className = 'toast';
    }, 3200);
  }

  function setBusy(on) {
    state.busy = !!on;
    if (el.planBtn) {
      el.planBtn.disabled = state.busy;
      el.planBtn.textContent = state.busy ? '正在解析…' : '生成计划';
    }
    if (el.savePlanBtn) { el.savePlanBtn.disabled = state.busy || !state.plan || !state.plan.scene; }
  }

  function syncCount() {
    var n = (el.flowText.value || '').length;
    if (charCount) { charCount.textContent = n + ' / ' + TEXT_MAX; }
  }

  /* ---------------- 场景 ---------------- */

  function renderScenes() {
    var box = el.sceneGrid;
    if (!box) { return; }
    box.textContent = '';
    state.scenes.forEach(function (scene) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'scene' + (scene.key === state.scene ? ' on' : '');
      btn.setAttribute('data-scene', scene.key);
      btn.innerHTML = '<span class="ico">' + esc(scene.icon) + '</span>' +
        '<b>' + esc(scene.name) + '</b>' +
        '<span>' + esc(scene.desc) + '</span>' +
        '<span class="pick">用这个场景</span>';
      btn.addEventListener('click', function () {
        pickScene(scene.key);
      });
      box.appendChild(btn);
    });
  }

  function pickScene(key) {
    var scene = state.sceneMap[key];
    if (!scene) { return; }
    state.scene = key;
    renderScenes();
    if (!el.flowText.value.trim()) {
      el.flowText.value = scene.example;
    }
    syncCount();
    runPlan(true);
  }

  function paintSceneState() {
    if (!el.sceneGrid) { return; }
    Array.prototype.forEach.call(el.sceneGrid.querySelectorAll('button[data-scene]'),
      function (btn) {
        btn.classList.toggle('on', btn.getAttribute('data-scene') === state.scene);
      });
  }

  /* ---------------- 计划 ---------------- */

  function clearPlan() {
    state.plan = null;
    if (el.planBody) { el.planBody.hidden = true; }
    if (el.planEmpty) { el.planEmpty.hidden = false; }
  }

  function renderPlan(data) {
    state.plan = data;
    if (el.planEmpty) { el.planEmpty.hidden = true; }
    if (el.planBody) { el.planBody.hidden = false; }
    if (el.planIcon) { el.planIcon.textContent = data.sceneIcon || '🪄'; }
    if (el.planName) { el.planName.textContent = data.sceneName || '还没听出场景'; }
    if (el.planDesc) {
      el.planDesc.textContent = data.scene ? (data.desc || '') : '选一个场景，或者把话说得更具体一点。';
    }
    if (el.planBadge) {
      el.planBadge.textContent = !data.scene ? '待选场景'
        : (data.questions && data.questions.length ? '还差信息' : '已匹配');
    }
    if (el.planNotice) {
      var notice = '';
      if (!data.scene && data.candidates && data.candidates.length) {
        notice = '可能想做：' + data.candidates.map(function (item) {
          return item.name;
        }).join(' / ') + '。点左边卡片选一个。';
      } else if (data.questions && data.questions.length) {
        notice = '还差：' + data.questions.join('、') + '。补在左边的输入框里再生成一次。';
      }
      el.planNotice.textContent = notice;
      el.planNotice.hidden = !notice;
    }

    var slots = data.slots || {};
    var defs = (data.scene && state.sceneMap[data.scene] && state.sceneMap[data.scene].slots) || [];
    if (el.planSlots) {
      el.planSlots.innerHTML = defs.map(function (def) {
        var value = slots[def.key];
        var empty = !String(value || '').trim();
        return '<div class="slot' + (empty ? ' empty' : '') + '">' +
          '<b>' + esc(def.label) + '</b><code>' +
          esc(empty ? '待补充' : value) + '</code></div>';
      }).join('');
    }

    if (el.planSteps) {
      el.planSteps.innerHTML = (data.steps || []).map(function (step, index) {
        return '<div class="step">' +
          '<div class="step-n">' + (index + 1) + '</div>' +
          '<div class="step-body"><b>' + esc(step.name) + '</b>' +
            '<span>' + esc(step.tools || '') + '</span></div>' +
          '<div class="step-meta">' + esc(step.estimate || '') +
            '<em>' + esc(step.cost || '') + '</em></div>' +
        '</div>';
      }).join('');
    }

    if (el.planArtifact) { el.planArtifact.textContent = data.artifact || '—'; }
    if (el.planHint) {
      el.planHint.textContent = data.scene
        ? '保存后按账号存进 SQLite；执行器接入后可以直接从这里继续。'
        : '选一个场景后再保存。';
    }
    if (el.savePlanBtn) { el.savePlanBtn.disabled = state.busy || !data.scene; }
  }

  function runPlan(auto) {
    if (state.busy) { return; }
    var text = (el.flowText.value || '').trim();
    if (text.length < TEXT_MIN) {
      if (!auto) { toast('至少说 ' + TEXT_MIN + ' 个字，我才能判断要做什么。', true); }
      return;
    }
    var seq = ++state.planSeq;
    setBusy(true);
    api('/flow/api/plan', {
      method: 'POST',
      body: JSON.stringify({ text: text, scene: state.scene })
    }).then(function (data) {
      if (seq !== state.planSeq) { return; }
      if (data.scene && data.scene !== state.scene) {
        state.scene = data.scene;
        paintSceneState();
      }
      renderPlan(data);
    }).catch(function (err) {
      if (seq !== state.planSeq) { return; }
      toast(err.message || '解析失败。', true);
    }).finally(function () {
      if (seq === state.planSeq) { setBusy(false); }
    });
  }

  function savePlan() {
    if (!state.plan || !state.plan.scene) {
      toast('先选一个场景。', true);
      return;
    }
    var text = (el.flowText.value || '').trim();
    if (text.length < TEXT_MIN) {
      toast('内容太短，保存不了。', true);
      return;
    }
    setBusy(true);
    api('/flow/api/records', {
      method: 'POST',
      body: JSON.stringify({ text: text, scene: state.plan.scene })
    }).then(function (data) {
      toast('计划已保存。');
      loadRecords();
      if (data.item && data.item.id) {
        state.scene = data.item.scene || state.scene;
        paintSceneState();
      }
    }).catch(function (err) {
      toast(err.message || '保存失败。', true);
    }).finally(function () {
      setBusy(false);
    });
  }

  /* ---------------- 历史 ---------------- */

  function loadRecords() {
    return api('/flow/api/records').then(function (data) {
      state.records = data.items || [];
      renderRecords();
    }).catch(function () {
      if (el.recordList) {
        el.recordList.innerHTML = '<div class="history-empty">计划加载失败，刷新页面再试。</div>';
      }
    });
  }

  function renderRecords() {
    if (!el.recordList) { return; }
    if (el.recordCount) { el.recordCount.textContent = state.records.length; }
    if (!state.records.length) {
      el.recordList.innerHTML = '<div class="history-empty">还没有保存过计划。</div>';
      return;
    }
    el.recordList.innerHTML = state.records.map(function (item) {
      var scene = state.sceneMap[item.scene] || {};
      return '<div class="record" data-id="' + item.id + '">' +
        '<span class="r-ico">' + esc(scene.icon || '🪄') + '</span>' +
        '<div class="r-main"><b>' + esc(item.title || '未命名计划') + '</b>' +
          '<span>' + esc(item.sceneName || '未匹配场景') + ' · ' +
          esc(item.createdAt || '') + '</span></div>' +
        '<div class="r-acts">' +
          '<button type="button" data-act="open">打开</button>' +
          '<button type="button" class="del" data-act="del">删除</button>' +
        '</div>' +
      '</div>';
    }).join('');
    Array.prototype.forEach.call(el.recordList.querySelectorAll('.record'), function (row) {
      var id = Number(row.getAttribute('data-id'));
      var item = state.records.filter(function (x) { return Number(x.id) === id; })[0];
      if (!item) { return; }
      row.querySelector('[data-act="open"]').onclick = function () {
        el.flowText.value = item.text || '';
        state.scene = item.scene || '';
        syncCount();
        paintSceneState();
        runPlan(false);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
      row.querySelector('[data-act="del"]').onclick = function () {
        if (!window.confirm('删掉这条计划？')) { return; }
        api('/flow/api/records/' + id, { method: 'DELETE' }).then(function () {
          toast('已删除。');
          loadRecords();
        }).catch(function (err) {
          toast(err.message || '删除失败。', true);
        });
      };
    });
  }

  /* ---------------- 语音 ---------------- */

  var voiceText = {
    idle: ['按一下，说出你想干的事', '例如：把最近一周的笔记整理成周报'],
    rec: ['正在听…', '说完停一下就会出字；再点一下结束'],
    busy: ['正在转成文字…', '认错了可以直接改，改完自动重新生成计划']
  };

  function paintVoice(mode) {
    var copy = voiceText[mode] || voiceText.idle;
    if (el.voiceTitle) { el.voiceTitle.textContent = copy[0]; }
    if (el.voiceHint) { el.voiceHint.textContent = copy[1]; }
  }

  function bindVoice() {
    if (!window.TBASR) {
      if (el.micBtn) { el.micBtn.disabled = true; }
      paintVoice('idle');
      if (el.voiceHint) { el.voiceHint.textContent = '语音组件没加载出来，可以先打字。'; }
      return;
    }
    if (!window.TBASR.available || !window.TBASR.available()) {
      if (el.micBtn) { el.micBtn.disabled = true; }
      if (el.voiceHint) { el.voiceHint.textContent = window.TBASR.reason() || '当前环境不能录音，可以先打字。'; }
      return;
    }
    window.TBASR.bind(el.micBtn, {
      input: el.flowText,
      live: true,
      maxSeconds: 60,
      onError: function (msg) { toast(msg, true); },
      onState: function (st) { paintVoice(st === 'rec' ? 'rec' : (st === 'busy' ? 'busy' : 'idle')); }
    });
  }

  /* ---------------- 初始化 ---------------- */

  function loadStatus() {
    return api('/flow/api/status').then(function (data) {
      state.scenes = data.scenes || [];
      state.sceneMap = {};
      state.scenes.forEach(function (scene) { state.sceneMap[scene.key] = scene; });
      if (data.caps && data.caps.textMax) {
        el.flowText.maxLength = data.caps.textMax;
      }
      renderScenes();
      var ready = data.ready || {};
      var missing = [];
      if (!ready.llm) { missing.push('文本模型'); }
      if (!ready.tts) { missing.push('语音合成'); }
      if (!ready.iqs) { missing.push('联网搜索'); }
      if (el.stat) {
        el.stat.textContent = missing.length
          ? '尚未配置：' + missing.join(' / ') + '（计划仍可生成）'
          : '能力已就绪：可以解析计划';
      }
    }).catch(function (err) {
      toast(err.message || '读取场景失败。', true);
    });
  }

  function bind() {
    if (el.flowText) {
      el.flowText.addEventListener('input', function () {
        syncCount();
        clearTimeout(planTimer);
        planTimer = setTimeout(function () {
          if ((el.flowText.value || '').trim().length >= TEXT_MIN) { runPlan(true); }
        }, 800);
      });
    }
    if (el.planBtn) {
      el.planBtn.addEventListener('click', function () { runPlan(false); });
    }
    if (el.savePlanBtn) { el.savePlanBtn.addEventListener('click', savePlan); }
    if (el.clearPlanBtn) {
      el.clearPlanBtn.addEventListener('click', function () {
        clearPlan();
        toast('已清空当前计划。');
      });
    }
    if (el.demoBtn) {
      el.demoBtn.addEventListener('click', function () {
        var scene = state.scenes[0];
        if (!scene) { return; }
        pickScene(scene.key);
      });
    }
    if (el.exampleBtn) {
      el.exampleBtn.addEventListener('click', function () {
        var scene = state.scenes[0];
        if (!scene) { return; }
        pickScene(scene.key);
      });
    }
  }

  function init() {
    el = {
      flowText: $('flowText'),
      charCount: $('charCount'),
      micBtn: $('micBtn'),
      voiceTitle: $('voiceTitle'),
      voiceHint: $('voiceHint'),
      sceneGrid: $('sceneGrid'),
      planBtn: $('planBtn'),
      planEmpty: $('planEmpty'),
      planBody: $('planBody'),
      planIcon: $('planIcon'),
      planName: $('planName'),
      planDesc: $('planDesc'),
      planBadge: $('planBadge'),
      planNotice: $('planNotice'),
      planSlots: $('planSlots'),
      planSteps: $('planSteps'),
      planArtifact: $('planArtifact'),
      planHint: $('planHint'),
      savePlanBtn: $('savePlanBtn'),
      clearPlanBtn: $('clearPlanBtn'),
      demoBtn: $('demoBtn'),
      exampleBtn: $('exampleBtn'),
      recordList: $('recordList'),
      recordCount: $('recordCount'),
      stat: $('stat'),
      toast: $('toast')
    };
    charCount = el.charCount;
    if (el.flowText) { el.flowText.maxLength = TEXT_MAX; }
    syncCount();
    bind();
    bindVoice();
    loadStatus().then(function () {
      loadRecords();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
