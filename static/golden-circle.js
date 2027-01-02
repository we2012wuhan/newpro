/* 黄金圈思维 /golden-circle
   五步向导（故事 → 主题 → Why → How → What）+ SVG 同心圆画布 + 快照存取 + 导出。
   阶段一不调用 AI；所有动态 DOM 用 createElement / createElementNS + textContent 构建。 */
(function(){
'use strict';

var API = '/golden-circle/api';
var SUBJECT_MAX = 60, STORY_MAX = 12, STORY_TEXT_MAX = 600;
var THEME_MAX = 10, THEME_NAME_MAX = 60;
var WHY_CAND_MAX = 6, WHY_MAX = 160;
var HOW_MAX = 8, HOW_TEXT_MAX = 120;
var WHAT_MAX = 12, WHAT_TEXT_MAX = 120;

var STORY_KINDS = [
  {key:'peak', label:'高峰时刻', prompt:'最有成就感、最有意义的一次经历：当时发生了什么？你做了什么？为什么它对你重要？'},
  {key:'dip', label:'低谷时刻', prompt:'最难熬、最失落的一段：发生了什么？你是怎么撑过来的？'},
  {key:'unfair', label:'不平的事', prompt:'看到或遇到什么事，让你心里觉得「不该这样」？'},
  {key:'flow', label:'自发投入', prompt:'没人要求、也没什么回报，你却愿意一直做的事是什么？'},
  {key:'not', label:'决定不做', prompt:'你明确拒绝过的一个选择是什么？为什么拒绝？'}
];
var KIND_MAP = {};
STORY_KINDS.forEach(function(k){ KIND_MAP[k.key] = k; });

var NS = 'http://www.w3.org/2000/svg';
var CANVAS_SIZE = 640;
var CENTER = 320;
var R_WHY = 92, R_HOW = 172, R_WHAT = 250;
var R_MID = 132, R_OUT = 211;
var WHATS_ON_CANVAS = 10;
var WHY_BANNED = /(赚钱|挣大钱|利润|盈利|市场份额|流量|涨粉|变现|估值|融资|上市|第一名|拿第一|最牛|最强)/;

var S = {
  id: null, subject: '', stories: [], themes: [], whyCandidates: [], why: '',
  hows: [], whats: [], dirty: false, busy: false, history: [], histErr: ''
};

/* ---------------- 基础工具 ---------------- */
function $(id){ return document.getElementById(id); }
function el(tag, cls, text){
  var node = document.createElement(tag);
  if(cls){ node.className = cls; }
  if(text != null){ node.textContent = String(text); }
  return node;
}
function clear(node){ while(node.firstChild){ node.removeChild(node.firstChild); } }
function bind(id, fn){
  var node = $(id);
  if(node){ node.addEventListener('click', fn); }
}
function newId(prefix){
  return prefix + Date.now().toString(36) + Math.floor(Math.random() * 46656).toString(36);
}
function todayStr(){
  var d = new Date(), m = d.getMonth() + 1, day = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
}
function focusLast(selector){
  var nodes = document.querySelectorAll(selector);
  if(nodes.length){
    try{ nodes[nodes.length - 1].focus(); }catch(e){}
  }
}

var toastTimer = 0;
function toast(msg, href){
  var box = $('toast'), text = $('toastText'), link = $('toastLink');
  if(!box || !text || !link){ return; }
  text.textContent = msg;
  if(href){
    link.setAttribute('href', href);
    link.hidden = false;
  } else {
    link.hidden = true;
  }
  box.className = 'toast on';
  if(toastTimer){ clearTimeout(toastTimer); }
  toastTimer = setTimeout(function(){
    box.className = 'toast';
    link.hidden = true;
  }, href ? 5000 : 2400);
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
        var err = new Error((d && (d.message || d.msg)) || ('请求失败（' + r.status + '）'));
        err.status = r.status;
        throw err;
      }
      return d;
    });
  });
}

function nonEmpty(list){
  return (list || []).filter(function(x){ return x && String(x.text || '').trim(); });
}
function shortText(text, n){
  var t = String(text || '').replace(/\s+/g, ' ').trim();
  return t ? sliceChars(t, n) : '（未写）';
}

/* ---------------- 文字度量与换行（近似，够画 SVG 用） ---------------- */
function charW(ch, size){
  var code = ch.codePointAt(0);
  if(code <= 0x7f){
    if(ch === ' '){ return size * 0.32; }
    if(/[iIl1.,:;!|'"`]/.test(ch)){ return size * 0.32; }
    if(/[A-Z@#%&mwMW]/.test(ch)){ return size * 0.68; }
    return size * 0.56;
  }
  return size;
}
function toChars(text){
  var s = String(text || '');
  return Array.from ? Array.from(s) : s.split('');
}
function measureStr(text, size){
  var chars = toChars(text), w = 0;
  for(var i = 0; i < chars.length; i++){ w += charW(chars[i], size); }
  return w;
}
function sliceChars(text, n){
  var chars = toChars(text);
  if(chars.length <= n){ return String(text || ''); }
  return chars.slice(0, Math.max(0, n - 1)).join('') + '…';
}
function wrapLines(text, maxWidth, fontSize, maxLines){
  var t = String(text || '').replace(/\s+/g, ' ').trim();
  var chars = toChars(t);
  var lines = [], cur = '', curW = 0, truncated = false;
  for(var i = 0; i < chars.length; i++){
    var ch = chars[i], w = charW(ch, fontSize);
    if(curW + w > maxWidth && cur){
      if(lines.length >= maxLines - 1){ truncated = true; break; }
      lines.push(cur);
      cur = ''; curW = 0;
    }
    cur += ch; curW += w;
  }
  if(truncated){
    var out = '', ow = 0, lc = toChars(cur);
    for(var j = 0; j < lc.length; j++){
      var w2 = charW(lc[j], fontSize);
      if(ow + w2 > maxWidth - fontSize * 0.9){ break; }
      out += lc[j]; ow += w2;
    }
    lines.push(out + '…');
  } else if(cur){
    lines.push(cur);
  }
  return lines;
}
function svgNode(tag, attrs, text){
  var node = document.createElementNS(NS, tag);
  if(attrs){
    Object.keys(attrs).forEach(function(k){ node.setAttribute(k, String(attrs[k])); });
  }
  if(text != null){ node.textContent = String(text); }
  return node;
}

/* ---------------- 画布 ---------------- */
function buildCanvasSvg(){
  var svg = svgNode('svg', {
    xmlns: NS, viewBox: '0 0 640 640', width: '640', height: '640',
    role: 'img', 'aria-label': '黄金圈同心圆画布：中心是 Why，中间圆环是 How，外圈是 What'
  });
  svg.appendChild(svgNode('rect', {x:0, y:0, width:640, height:640, rx:28, fill:'#FBF5E6'}));
  svg.appendChild(svgNode('circle', {cx:CENTER, cy:CENTER, r:R_WHAT, fill:'#F8E7B6', stroke:'#D9A93C', 'stroke-width':2}));
  svg.appendChild(svgNode('circle', {cx:CENTER, cy:CENTER, r:R_HOW, fill:'#FBEFC9', stroke:'#E2B04A', 'stroke-width':2}));
  svg.appendChild(svgNode('circle', {cx:CENTER, cy:CENTER, r:R_WHY, fill:'#E9A83A', stroke:'#C98A1E', 'stroke-width':2}));
  var font = "'PingFang SC','Microsoft YaHei',system-ui,sans-serif";

  var why = String(S.why || '').replace(/\s+/g, ' ').trim();
  var lines = why ? wrapLines(why, 148, 15.5, 4) : [];
  if(!lines.length){
    svg.appendChild(svgNode('text', {
      x:CENTER, y:312, 'text-anchor':'middle', 'font-size':11, 'letter-spacing':2,
      'font-family':font, 'font-weight':700, fill:'#FFFFFF', 'fill-opacity':0.85
    }, 'WHY'));
    svg.appendChild(svgNode('text', {
      x:CENTER, y:336, 'text-anchor':'middle', 'font-size':15,
      'font-family':font, fill:'#FFFFFF', 'fill-opacity':0.78
    }, '写下你的 Why'));
  } else {
    var totalH = (lines.length - 1) * 21 + 34;
    var startY = CENTER - totalH / 2 + 10;
    svg.appendChild(svgNode('text', {
      x:CENTER, y:startY, 'text-anchor':'middle', 'font-size':10.5, 'letter-spacing':2,
      'font-family':font, 'font-weight':700, fill:'#FFFFFF', 'fill-opacity':0.85
    }, 'WHY'));
    lines.forEach(function(line, idx){
      svg.appendChild(svgNode('text', {
        x:CENTER, y:startY + 19 + idx * 21, 'text-anchor':'middle', 'font-size':15.5,
        'font-family':font, 'font-weight':700, fill:'#FFFFFF'
      }, line));
    });
  }

  function ringItems(items, radius, fill, stroke, textFill, fontSize, maxChars, emptyHint){
    if(!items.length){
      svg.appendChild(svgNode('text', {
        x:CENTER, y:CENTER + radius + 4, 'text-anchor':'middle', 'font-size':11,
        'font-family':font, fill:'#9A7B3F'
      }, emptyHint));
      return;
    }
    var n = items.length;
    items.forEach(function(text, i){
      var ang = (-90 + i * 360 / n) * Math.PI / 180;
      var x = CENTER + radius * Math.cos(ang);
      var y = CENTER + radius * Math.sin(ang);
      var label = sliceChars(String(text || '').replace(/\s+/g, ' ').trim() || '（空）', maxChars);
      var w = Math.max(36, measureStr(label, fontSize) + 16);
      var h = 22;
      svg.appendChild(svgNode('rect', {
        x:x - w / 2, y:y - h / 2, width:w, height:h, rx:11,
        fill:fill, stroke:stroke, 'stroke-width':1
      }));
      svg.appendChild(svgNode('text', {
        x:x, y:y + fontSize * 0.36, 'text-anchor':'middle', 'font-size':fontSize,
        'font-family':font, fill:textFill
      }, label));
    });
  }

  ringItems(nonEmpty(S.hows).slice(0, HOW_MAX), R_MID, '#FFFDF5', '#E2B04A', '#8A6524', 10.5, 11, 'How：写 3–5 条做法');
  ringItems(nonEmpty(S.whats).slice(0, WHATS_ON_CANVAS), R_OUT, '#FFF9E8', '#D9A93C', '#7A5A1E', 10, 10, 'What：写正在做的事');
  return svg;
}

function onCanvasClick(ev){
  var svg = ev.currentTarget;
  var rect = svg.getBoundingClientRect();
  if(!rect.width || !rect.height){ return; }
  var x = (ev.clientX - rect.left) * CANVAS_SIZE / rect.width;
  var y = (ev.clientY - rect.top) * CANVAS_SIZE / rect.height;
  var d = Math.sqrt((x - CENTER) * (x - CENTER) + (y - CENTER) * (y - CENTER));
  var step = d <= R_WHY ? 3 : (d <= R_HOW ? 4 : (d <= R_WHAT ? 5 : 0));
  if(step){ scrollToStep(step); }
}
function scrollToStep(n){
  var node = document.querySelector('.step[data-step="' + n + '"]');
  if(!node){ return; }
  var reduce = false;
  try{ reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }catch(e){}
  try{
    node.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }catch(e2){
    try{ node.scrollIntoView(); }catch(e3){}
  }
}

var canvasTimer = 0;
function scheduleCanvas(){
  if(canvasTimer){ clearTimeout(canvasTimer); }
  canvasTimer = setTimeout(function(){ canvasTimer = 0; renderCanvas(); }, 160);
}

function renderCanvas(){
  var box = $('canvasBox');
  if(!box){ return; }
  clear(box);
  var svg = buildCanvasSvg();
  svg.addEventListener('click', onCanvasClick);
  box.appendChild(svg);
  var note = $('canvasNote');
  if(note){
    var total = nonEmpty(S.whats).length;
    var extra = total - WHATS_ON_CANVAS;
    note.textContent = extra > 0
      ? ('画布外圈最多显示 ' + WHATS_ON_CANVAS + ' 条 What，其余 ' + extra + ' 条在步骤 5 里。')
      : '';
  }
}

/* ---------------- 状态 ---------------- */
function resetState(){
  S.id = null; S.subject = ''; S.stories = []; S.themes = []; S.whyCandidates = [];
  S.why = ''; S.hows = []; S.whats = []; S.dirty = false;
}
function stateFromItem(item){
  item = item || {};
  S.id = item.id || null;
  S.subject = item.subject || '';
  S.stories = (item.stories || []).map(function(s){
    return { id: s.id, kind: KIND_MAP[s.kind] ? s.kind : 'peak', text: s.text || '' };
  });
  S.themes = (item.themes || []).map(function(t){
    return { id: t.id, name: t.name || '', evidence: (t.evidence || []).slice() };
  });
  S.whyCandidates = (item.whyCandidates || []).slice();
  S.why = item.why || '';
  S.hows = (item.hows || []).map(function(h){ return { id: h.id, text: h.text || '' }; });
  S.whats = (item.whats || []).map(function(w){
    return { id: w.id, text: w.text || '', howId: w.howId || '' };
  });
  S.dirty = false;
}
function setDirty(){
  S.dirty = true;
  updateSaveState();
}
function updateSaveState(){
  var node = $('saveState');
  var saveBtn = $('saveBtn'), saveAs = $('saveAsBtn'), del = $('delBtn');
  if(saveAs){ saveAs.disabled = !S.id || !!S.busy; }
  if(del){ del.disabled = !S.id || !!S.busy; }
  if(saveBtn){ saveBtn.disabled = !!S.busy; }
  if(!node){ return; }
  if(S.busy){
    node.textContent = '正在保存…';
    node.className = 'save-state';
  } else if(!S.id && !S.dirty){
    node.textContent = '新的一份（还没保存）';
    node.className = 'save-state';
  } else if(S.dirty){
    node.textContent = '有未保存的修改';
    node.className = 'save-state dirty';
  } else {
    node.textContent = '已保存';
    node.className = 'save-state ok';
  }
}
function payloadOf(){
  return {
    subject: S.subject || '',
    stories: S.stories.map(function(s){ return { id: s.id, kind: s.kind, text: s.text || '' }; }),
    themes: S.themes.map(function(t){
      return { id: t.id, name: t.name || '', evidence: (t.evidence || []).slice() };
    }),
    whyCandidates: S.whyCandidates.map(function(x){ return String(x || ''); }),
    why: String(S.why || ''),
    hows: S.hows.map(function(h){ return { id: h.id, text: h.text || '' }; }),
    whats: S.whats.map(function(w){ return { id: w.id, text: w.text || '', howId: w.howId || '' }; })
  };
}
function hasContent(p){
  return !!(
    String(p.why || '').trim() ||
    (p.whyCandidates || []).some(function(x){ return String(x || '').trim(); }) ||
    (p.stories || []).some(function(s){ return String(s.text || '').trim(); }) ||
    (p.themes || []).some(function(t){ return String(t.name || '').trim(); }) ||
    (p.hows || []).some(function(h){ return String(h.text || '').trim(); }) ||
    (p.whats || []).some(function(w){ return String(w.text || '').trim(); })
  );
}
function syncUrl(){
  try{
    var base = window.location.pathname;
    var next = S.id ? (base + '?r=' + encodeURIComponent(S.id)) : base;
    if(window.history && window.history.replaceState){
      window.history.replaceState(null, '', next);
    }
  }catch(e){}
}

/* ---------------- 步骤 1：故事 ---------------- */
function setMeta(id, text, on){
  var node = $(id);
  if(!node){ return; }
  node.textContent = text;
  node.className = 'step-meta' + (on ? ' on' : '');
}
function updateStepMeta(){
  var sn = nonEmpty(S.stories).length;
  setMeta('st1Meta', sn + ' 段经历', sn > 0);
  var tn = S.themes.filter(function(t){ return String(t.name || '').trim(); }).length;
  setMeta('st2Meta', tn + ' 个主题', tn > 0);
  var wl = String(S.why || '').trim().length;
  setMeta('st3Meta', wl ? ('已写 ' + wl + ' 字') : '还没写', wl > 0);
  var hn = nonEmpty(S.hows).length;
  setMeta('st4Meta', hn + ' 条 How' + (hn > 0 && hn < 3 ? '（建议 3–5 条）' : ''), hn > 0);
  var wn = nonEmpty(S.whats).length;
  setMeta('st5Meta', wn + ' 件正在做的事', wn > 0);
}

function renderStories(){
  var box = $('storyList');
  if(!box){ return; }
  clear(box);
  if(!S.stories.length){
    box.appendChild(el('div', 'empty', '还没有经历。点下面的「＋ 添加一段经历」，从真实发生过的事写起。'));
  }
  S.stories.forEach(function(st, idx){
    var row = el('div', 'item-row story-row');
    var top = el('div', 'item-top');
    var sel = document.createElement('select');
    sel.className = 'sel';
    sel.value = KIND_MAP[st.kind] ? st.kind : 'peak';
    sel.setAttribute('aria-label', '第 ' + (idx + 1) + ' 段经历的类型');
    STORY_KINDS.forEach(function(k){
      var opt = document.createElement('option');
      opt.value = k.key;
      opt.textContent = '经历 ' + (idx + 1) + ' · ' + k.label;
      sel.appendChild(opt);
    });
    sel.value = KIND_MAP[st.kind] ? st.kind : 'peak';
    var ta = document.createElement('textarea');
    ta.className = 'ta';
    ta.maxLength = STORY_TEXT_MAX;
    ta.rows = 3;
    ta.placeholder = (KIND_MAP[st.kind] || STORY_KINDS[0]).prompt;
    ta.value = st.text || '';
    ta.setAttribute('aria-label', '经历 ' + (idx + 1) + ' 的内容');
    sel.addEventListener('change', function(){
      st.kind = sel.value;
      ta.placeholder = (KIND_MAP[st.kind] || STORY_KINDS[0]).prompt;
      setDirty(); refreshEvidenceLabels(); scheduleCanvas();
    });
    ta.addEventListener('input', function(){
      st.text = ta.value;
      setDirty(); refreshEvidenceLabels(); updateStepMeta(); scheduleCanvas();
    });
    var del = el('button', 'btn sm ghost', '删除');
    del.type = 'button';
    del.setAttribute('aria-label', '删除经历 ' + (idx + 1));
    del.addEventListener('click', function(){ removeStory(st.id); });
    top.appendChild(sel);
    top.appendChild(del);
    row.appendChild(top);
    row.appendChild(ta);
    box.appendChild(row);
  });
  updateStepMeta();
}
function nextStoryKind(){
  for(var i = 0; i < STORY_KINDS.length; i++){
    var key = STORY_KINDS[i].key;
    if(!S.stories.some(function(s){ return s.kind === key; })){ return key; }
  }
  return 'peak';
}
function addStory(){
  if(S.stories.length >= STORY_MAX){ toast('最多写 ' + STORY_MAX + ' 段经历'); return; }
  S.stories.push({ id: newId('s'), kind: nextStoryKind(), text: '' });
  renderStories(); setDirty(); scheduleCanvas();
  focusLast('#storyList textarea');
}
function removeStory(id){
  S.stories = S.stories.filter(function(s){ return s.id !== id; });
  S.themes.forEach(function(t){
    t.evidence = (t.evidence || []).filter(function(sid){ return sid !== id; });
  });
  renderStories(); renderThemes(); setDirty(); scheduleCanvas();
}

/* ---------------- 步骤 2：主题 ---------------- */
function storySnippet(st){
  var k = KIND_MAP[st.kind] || STORY_KINDS[0];
  var t = String(st.text || '').replace(/\s+/g, ' ').trim();
  return k.label + (t ? '：' + sliceChars(t, 15) : '');
}
function refreshEvidenceLabels(){
  var chips = document.querySelectorAll('.ev-chip');
  for(var i = 0; i < chips.length; i++){
    var sid = chips[i].getAttribute('data-sid');
    for(var j = 0; j < S.stories.length; j++){
      if(S.stories[j].id === sid){
        var txt = chips[i].querySelector('.ev-txt');
        if(txt){ txt.textContent = storySnippet(S.stories[j]); }
        var num = chips[i].querySelector('.ev-idx');
        if(num){ num.textContent = String(j + 1); }
        break;
      }
    }
  }
}
function renderThemes(){
  var box = $('themeList');
  if(!box){ return; }
  clear(box);
  if(!S.themes.length){
    box.appendChild(el('div', 'empty', '还没有主题。回头看看写下的经历——哪些感受、哪类事反复出现？把它写成一个词或一句话。'));
  }
  S.themes.forEach(function(th, idx){
    var row = el('div', 'item-row theme-row');
    var top = el('div', 'item-top');
    var inp = document.createElement('input');
    inp.type = 'text'; inp.className = 'inp'; inp.maxLength = THEME_NAME_MAX;
    inp.placeholder = '主题，比如「把复杂变简单」';
    inp.value = th.name || '';
    inp.setAttribute('aria-label', '主题 ' + (idx + 1));
    inp.addEventListener('input', function(){
      th.name = inp.value; setDirty(); updateStepMeta(); scheduleCanvas();
    });
    top.appendChild(inp);
    if(idx > 0){
      var merge = el('button', 'btn sm ghost', '并入上一条');
      merge.type = 'button';
      merge.title = '把这个主题的证据合并到上一个主题';
      merge.addEventListener('click', function(){ mergeTheme(idx); });
      top.appendChild(merge);
    }
    var del = el('button', 'btn sm ghost', '删除');
    del.type = 'button';
    del.setAttribute('aria-label', '删除主题 ' + (idx + 1));
    del.addEventListener('click', function(){
      S.themes.splice(idx, 1);
      renderThemes(); setDirty(); scheduleCanvas();
    });
    top.appendChild(del);
    row.appendChild(top);
    if(S.stories.length){
      var evBox = el('div', 'ev-box');
      evBox.appendChild(el('span', 'ev-label', '支撑它的经历：'));
      S.stories.forEach(function(st, si){
        var on = (th.evidence || []).indexOf(st.id) >= 0;
        var chip = el('button', 'ev-chip' + (on ? ' on' : ''));
        chip.type = 'button';
        chip.setAttribute('data-sid', st.id);
        chip.setAttribute('aria-pressed', on ? 'true' : 'false');
        chip.appendChild(el('span', 'ev-idx', String(si + 1)));
        chip.appendChild(el('span', 'ev-txt', storySnippet(st)));
        chip.addEventListener('click', function(){
          var arr = th.evidence || (th.evidence = []);
          var at = arr.indexOf(st.id);
          if(at >= 0){ arr.splice(at, 1); } else { arr.push(st.id); }
          var nowOn = chip.classList.toggle('on');
          chip.setAttribute('aria-pressed', nowOn ? 'true' : 'false');
          setDirty(); scheduleCanvas();
        });
        evBox.appendChild(chip);
      });
      row.appendChild(evBox);
    } else {
      row.appendChild(el('div', 'mini', '先在上面写至少一段经历，才能把主题和经历连起来。'));
    }
    box.appendChild(row);
  });
  updateStepMeta();
}
function mergeTheme(idx){
  var cur = S.themes[idx], prev = S.themes[idx - 1];
  if(!cur || !prev){ return; }
  if(!String(prev.name || '').trim() && String(cur.name || '').trim()){ prev.name = cur.name; }
  var ev = prev.evidence || (prev.evidence = []);
  (cur.evidence || []).forEach(function(sid){ if(ev.indexOf(sid) < 0){ ev.push(sid); } });
  S.themes.splice(idx, 1);
  renderThemes(); setDirty(); scheduleCanvas();
  toast('已并入上一条');
}
function addTheme(){
  if(S.themes.length >= THEME_MAX){ toast('最多写 ' + THEME_MAX + ' 个主题'); return; }
  S.themes.push({ id: newId('t'), name: '', evidence: [] });
  renderThemes(); setDirty();
  focusLast('#themeList .inp');
}

/* ---------------- 步骤 3：Why ---------------- */
function syncWhyLint(){
  var box = $('whyLint');
  if(!box){ return; }
  clear(box);
  var w = String(S.why || '').trim();
  var notes = [];
  if(!w){
    notes.push(['info', '还没有 Why。可以先写下「为了 ___，从而 ___」。']);
  } else {
    if(w.length > 80){ notes.push(['warn', '越短越像信念：控制在 80 字以内更容易记住。']); }
    if(WHY_BANNED.test(w)){ notes.push(['warn', 'Why 是信念，不是目标或口号——试试写下你真正在意的东西。']); }
    if(w.indexOf('为了') < 0 && w.indexOf('从而') < 0 && !/^to\s/i.test(w)){
      notes.push(['tip', '可以套用句式「为了 ___，从而 ___」（英文：To ___ so that ___）。']);
    }
  }
  notes.forEach(function(pair){ box.appendChild(el('p', 'lint ' + pair[0], pair[1])); });
  updateStepMeta();
}
function renderWhyCands(){
  var box = $('whyCandList');
  if(!box){ return; }
  clear(box);
  if(!S.whyCandidates.length){
    box.appendChild(el('div', 'empty', '还没有候选句子。先按「为了 ___，从而 ___」写两三句，再挑最像你的那一句设成 Why。'));
  }
  S.whyCandidates.forEach(function(text, idx){
    var row = el('div', 'item-row cand-row');
    var top = el('div', 'item-top');
    var inp = document.createElement('input');
    inp.type = 'text'; inp.className = 'inp'; inp.maxLength = WHY_MAX;
    inp.placeholder = '为了 ___，从而 ___';
    inp.value = text || '';
    inp.setAttribute('aria-label', '候选 Why ' + (idx + 1));
    inp.addEventListener('input', function(){ S.whyCandidates[idx] = inp.value; setDirty(); });
    var use = el('button', 'btn sm', '用这句');
    use.type = 'button';
    use.addEventListener('click', function(){
      var val = String(inp.value || '').trim().slice(0, WHY_MAX);
      if(!val){ toast('这句还是空的'); return; }
      S.why = val;
      var main = $('whyMain');
      if(main){ main.value = val; }
      setDirty(); syncWhyLint(); scheduleCanvas();
      toast('已设为我的 Why');
    });
    var del = el('button', 'btn sm ghost', '删除');
    del.type = 'button';
    del.addEventListener('click', function(){
      S.whyCandidates.splice(idx, 1);
      renderWhyCands(); setDirty();
    });
    top.appendChild(inp); top.appendChild(use); top.appendChild(del);
    row.appendChild(top);
    box.appendChild(row);
  });
  updateStepMeta();
}
function addWhyCand(){
  if(S.whyCandidates.length >= WHY_CAND_MAX){ toast('候选句子最多 ' + WHY_CAND_MAX + ' 句，挑一句设成 Why 吧'); return; }
  S.whyCandidates.push('');
  renderWhyCands(); setDirty();
  focusLast('#whyCandList .inp');
}

/* ---------------- 步骤 4：How ---------------- */
function renderHows(){
  var box = $('howList');
  if(!box){ return; }
  clear(box);
  if(!S.hows.length){
    box.appendChild(el('div', 'empty', '还没有 How。写 3–5 条你实现 Why 的独特做法或原则——是你「怎么做」，不是待办清单。'));
  }
  S.hows.forEach(function(h, idx){
    var row = el('div', 'item-row how-row');
    var top = el('div', 'item-top');
    top.appendChild(el('span', 'idx', String(idx + 1)));
    var inp = document.createElement('input');
    inp.type = 'text'; inp.className = 'inp'; inp.maxLength = HOW_TEXT_MAX;
    inp.placeholder = '比如「先给结论，再给理由」';
    inp.value = h.text || '';
    inp.setAttribute('aria-label', 'How ' + (idx + 1));
    inp.addEventListener('input', function(){
      h.text = inp.value; setDirty(); refreshWhatOptions(); updateStepMeta(); scheduleCanvas();
    });
    var del = el('button', 'btn sm ghost', '删除');
    del.type = 'button';
    del.setAttribute('aria-label', '删除 How ' + (idx + 1));
    del.addEventListener('click', function(){ removeHow(h.id); });
    top.appendChild(inp);
    top.appendChild(del);
    row.appendChild(top);
    box.appendChild(row);
  });
  updateStepMeta();
}
function addHow(){
  if(S.hows.length >= HOW_MAX){ toast('How 最多 ' + HOW_MAX + ' 条'); return; }
  S.hows.push({ id: newId('h'), text: '' });
  renderHows(); setDirty();
  focusLast('#howList .inp');
}
function removeHow(id){
  S.hows = S.hows.filter(function(h){ return h.id !== id; });
  S.whats.forEach(function(w){ if(w.howId === id){ w.howId = ''; } });
  renderHows(); renderWhats(); setDirty(); scheduleCanvas();
}

/* ---------------- 步骤 5：What ---------------- */
function fillWhatSelect(sel, value){
  clear(sel);
  var o0 = document.createElement('option');
  o0.value = ''; o0.textContent = '未关联';
  sel.appendChild(o0);
  S.hows.forEach(function(h){
    var o = document.createElement('option');
    o.value = h.id;
    o.textContent = 'How：' + shortText(h.text, 18);
    sel.appendChild(o);
  });
  var ow = document.createElement('option');
  ow.value = 'why'; ow.textContent = '直接支撑 Why';
  sel.appendChild(ow);
  sel.value = value || '';
  if(sel.value !== (value || '')){ sel.value = ''; }
}
function refreshWhatOptions(){
  var sels = document.querySelectorAll('.what-link');
  for(var i = 0; i < sels.length; i++){
    fillWhatSelect(sels[i], sels[i].value);
  }
}
function renderWhats(){
  var box = $('whatList');
  if(!box){ return; }
  clear(box);
  if(!S.whats.length){
    box.appendChild(el('div', 'empty', '还没有 What。写你在做的具体事情（项目、学习、内容、习惯），再给它挑一条支撑的 How。'));
  }
  S.whats.forEach(function(w, idx){
    var row = el('div', 'item-row what-row');
    var top = el('div', 'item-top');
    top.appendChild(el('span', 'idx', String(idx + 1)));
    var inp = document.createElement('input');
    inp.type = 'text'; inp.className = 'inp'; inp.maxLength = WHAT_TEXT_MAX;
    inp.placeholder = '比如「每天写 300 字」';
    inp.value = w.text || '';
    inp.setAttribute('aria-label', 'What ' + (idx + 1));
    inp.addEventListener('input', function(){
      w.text = inp.value; setDirty(); updateStepMeta(); scheduleCanvas();
    });
    var del = el('button', 'btn sm ghost', '删除');
    del.type = 'button';
    del.setAttribute('aria-label', '删除 What ' + (idx + 1));
    del.addEventListener('click', function(){
      S.whats.splice(idx, 1);
      renderWhats(); setDirty(); scheduleCanvas();
    });
    top.appendChild(inp); top.appendChild(del);
    row.appendChild(top);

    var linkRow = el('div', 'what-link-row');
    linkRow.appendChild(el('span', 'ev-label', '它支撑：'));
    var sel = document.createElement('select');
    sel.className = 'sel what-link';
    sel.setAttribute('aria-label', 'What ' + (idx + 1) + ' 支撑的 How');
    fillWhatSelect(sel, w.howId || '');
    var hint = el('span', 'mini what-hint', '');
    function syncHint(){
      if(sel.value === 'why'){ hint.textContent = '直接支撑 Why'; }
      else if(sel.value){ hint.textContent = '支撑一条 How'; }
      else { hint.textContent = '还没关联'; }
    }
    syncHint();
    sel.addEventListener('change', function(){
      w.howId = sel.value; syncHint(); setDirty(); scheduleCanvas();
    });
    linkRow.appendChild(sel);
    linkRow.appendChild(hint);
    row.appendChild(linkRow);
    box.appendChild(row);
  });
  updateStepMeta();
}
function addWhat(){
  if(S.whats.length >= WHAT_MAX){ toast('What 最多 ' + WHAT_MAX + ' 条'); return; }
  S.whats.push({ id: newId('w'), text: '', howId: '' });
  renderWhats(); setDirty();
  focusLast('#whatList .inp');
}

/* ---------------- 总渲染 ---------------- */
function renderAll(){
  var subj = $('subjectInput');
  if(subj){ subj.value = S.subject || ''; }
  var whyMain = $('whyMain');
  if(whyMain){ whyMain.value = S.why || ''; }
  renderStories();
  renderThemes();
  renderWhyCands();
  renderHows();
  renderWhats();
  syncWhyLint();
  renderCanvas();
  updateSaveState();
}

/* ---------------- 保存 / 载入 / 删除 ---------------- */
function setBusy(on){
  S.busy = !!on;
  updateSaveState();
}
function saveSnapshot(forceNew){
  var p = payloadOf();
  if(!hasContent(p)){
    toast('先写下一点内容再保存');
    return Promise.reject(new Error('empty'));
  }
  if(S.busy){ return Promise.resolve(null); }
  var isNew = !!forceNew || !S.id;
  var method = isNew ? 'POST' : 'PATCH';
  var url = isNew ? '/snapshots' : ('/snapshots/' + encodeURIComponent(S.id));
  setBusy(true);
  return api(method, url, p).then(function(d){
    stateFromItem(d.item);
    setBusy(false);
    syncUrl();
    renderAll();
    refreshList();
    toast(forceNew ? '已另存为一份新的' : '已保存');
    return d.item;
  }).catch(function(e){
    setBusy(false);
    if(e && e.message !== 'empty'){
      e.handled = true;
      toast(e.message || '保存失败');
    }
    throw e;
  });
}
function saveToNote(){
  if(S.busy){ return; }
  var p = payloadOf();
  if(!hasContent(p)){ toast('先写下一点内容再存入每日记录'); return; }
  var chain = (S.id && !S.dirty) ? Promise.resolve() : saveSnapshot(false);
  chain.then(function(){
    if(!S.id){ return null; }
    return api('POST', '/snapshots/' + encodeURIComponent(S.id) + '/note', {});
  }).then(function(d){
    if(!d){ return; }
    var item = d.item || {};
    var href = '/notes?day=' + encodeURIComponent(item.day || todayStr());
    toast(d.duplicate ? '今天已经存过同样的内容了' : '已存入今日每日记录', href);
  }).catch(function(e){
    if(e && !e.handled && e.message !== 'empty'){ toast(e.message || '保存失败'); }
  });
}
function confirmDiscard(){
  if(!S.dirty){ return true; }
  try{ return window.confirm('当前修改还没保存，确定放弃吗？'); }catch(e){ return false; }
}
function newSnapshot(){
  if(!confirmDiscard()){ return; }
  resetState();
  syncUrl();
  renderAll();
  renderHist();
  toast('已新建一份空白黄金圈');
}
function openSnapshot(id){
  if(!confirmDiscard()){ return; }
  api('GET', '/snapshots/' + encodeURIComponent(id)).then(function(d){
    stateFromItem(d.item);
    syncUrl();
    renderAll();
    renderHist();
    try{ window.scrollTo(0, 0); }catch(e){}
    toast('已载入这份黄金圈');
  }).catch(function(e){ toast(e.message || '读取失败'); });
}
function deleteSnapshot(id, isCurrent){
  var ok = false;
  try{ ok = window.confirm('删除这份黄金圈快照？删除后不可恢复。'); }catch(e){}
  if(!ok){ return; }
  api('DELETE', '/snapshots/' + encodeURIComponent(id)).then(function(){
    if(isCurrent || String(S.id) === String(id)){
      resetState(); syncUrl(); renderAll();
    }
    toast('已删除');
    refreshList();
  }).catch(function(e){ toast(e.message || '删除失败'); });
}

/* ---------------- 历史列表 ---------------- */
function fmtWhen(s){
  s = String(s || '');
  if(s.length >= 16){ return s.slice(5, 16); }
  return s.slice(0, 10);
}
function refreshList(){
  return api('GET', '/snapshots').then(function(d){
    S.history = d.items || [];
    S.histErr = '';
    renderHist();
  }).catch(function(e){
    S.histErr = (e && e.message) || '读取历史失败';
    renderHist();
  });
}
function renderHist(){
  var box = $('histList');
  if(!box){ return; }
  clear(box);
  if(S.histErr){
    box.appendChild(el('div', 'empty', S.histErr));
    return;
  }
  if(!S.history.length){
    box.appendChild(el('div', 'empty', '还没有保存过快照。写好后点「保存」，就会出现在这里。'));
    return;
  }
  S.history.forEach(function(h){
    var item = el('div', 'hist-item' + (String(S.id) === String(h.id) ? ' on' : ''));
    var main = el('button', 'hist-main');
    main.type = 'button';
    main.appendChild(el('div', 'hist-t', h.title || '我的黄金圈'));
    main.appendChild(el('div', 'hist-p', h.why || '（还没写 Why）'));
    main.appendChild(el('div', 'hist-m', 'How ' + (h.howCount || 0) + ' · What ' + (h.whatCount || 0) + ' · ' + fmtWhen(h.updatedAt || h.createdAt)));
    main.addEventListener('click', function(){ openSnapshot(h.id); });
    var del = el('button', 'hist-del', '删除');
    del.type = 'button';
    del.setAttribute('aria-label', '删除' + (h.title || '这份黄金圈') + '快照');
    del.addEventListener('click', function(ev){
      if(ev && ev.stopPropagation){ ev.stopPropagation(); }
      deleteSnapshot(h.id, false);
    });
    item.appendChild(main);
    item.appendChild(del);
    box.appendChild(item);
  });
}

/* ---------------- 导出 ---------------- */
function svgString(){
  var svg = buildCanvasSvg();
  svg.setAttribute('xmlns', NS);
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(svg);
}
function fileBase(){
  var raw = String(S.subject || S.why || '黄金圈')
    .replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
  return '黄金圈-' + (raw || '我的');
}
function downloadBlob(blob, name){
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(function(){
    try{ URL.revokeObjectURL(url); }catch(e){}
    if(a.parentNode){ a.parentNode.removeChild(a); }
  }, 1200);
}
function exportSvg(){
  try{
    downloadBlob(new Blob([svgString()], { type: 'image/svg+xml;charset=utf-8' }), fileBase() + '.svg');
    toast('已导出 SVG');
  }catch(e){ toast('导出 SVG 失败'); }
}
function exportPng(){
  var str;
  try{ str = svgString(); }catch(e){ toast('导出 PNG 失败'); return; }
  var img = new Image();
  img.onload = function(){
    try{
      var c = document.createElement('canvas');
      c.width = 1280; c.height = 1280;
      var ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, 1280, 1280);
      if(c.toBlob){
        c.toBlob(function(blob){
          if(!blob){ toast('PNG 导出失败，可改用 SVG 导出'); return; }
          downloadBlob(blob, fileBase() + '.png');
          toast('已导出 PNG');
        }, 'image/png');
      } else {
        var a = document.createElement('a');
        a.href = c.toDataURL('image/png');
        a.download = fileBase() + '.png';
        document.body.appendChild(a);
        a.click();
        if(a.parentNode){ a.parentNode.removeChild(a); }
        toast('已导出 PNG');
      }
    }catch(e){ toast('PNG 导出失败，可改用 SVG 导出'); }
  };
  img.onerror = function(){ toast('PNG 导出失败，可改用 SVG 导出'); };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(str);
}
function buildMarkdown(){
  var title = S.subject || '我的黄金圈';
  var out = ['# 黄金圈思维：' + title, ''];
  out.push('## Why', '', String(S.why || '').trim() || '（还没写）', '');
  var hows = nonEmpty(S.hows);
  out.push('## How', '');
  if(hows.length){
    hows.forEach(function(h, i){
      out.push((i + 1) + '. ' + String(h.text).replace(/\s+/g, ' ').trim());
    });
  } else {
    out.push('（还没写）');
  }
  out.push('');
  var howMap = {};
  S.hows.forEach(function(h){ howMap[h.id] = String(h.text || '').replace(/\s+/g, ' ').trim(); });
  var whats = nonEmpty(S.whats);
  out.push('## What', '');
  if(whats.length){
    whats.forEach(function(w, i){
      var line = (i + 1) + '. ' + String(w.text).replace(/\s+/g, ' ').trim();
      if(w.howId === 'why'){ line += '（直接支撑 Why）'; }
      else if(w.howId && howMap[w.howId]){ line += '（支撑：' + howMap[w.howId] + '）'; }
      out.push(line);
    });
  } else {
    out.push('（还没写）');
  }
  var stories = nonEmpty(S.stories);
  if(stories.length){
    out.push('', '## 经历故事', '');
    stories.forEach(function(st){
      var k = KIND_MAP[st.kind] || STORY_KINDS[0];
      var text = String(st.text || '').replace(/\r\n/g, '\n').trim().replace(/\n/g, '\n  ');
      out.push('- **' + k.label + '**：' + text);
    });
  }
  var themes = S.themes.filter(function(t){ return String(t.name || '').trim(); });
  if(themes.length){
    out.push('', '## 主题', '');
    var storyNo = {};
    S.stories.forEach(function(st, i){ storyNo[st.id] = i + 1; });
    themes.forEach(function(th){
      var refs = (th.evidence || []).map(function(sid){ return storyNo[sid]; })
        .filter(function(n){ return n; });
      out.push('- ' + String(th.name).replace(/\s+/g, ' ').trim() +
        (refs.length ? '（支撑经历：' + refs.join('、') + '）' : ''));
    });
  }
  return out.join('\n') + '\n';
}
function exportMd(){
  try{
    downloadBlob(new Blob([buildMarkdown()], { type: 'text/markdown;charset=utf-8' }), fileBase() + '.md');
    toast('已导出 Markdown');
  }catch(e){ toast('导出 Markdown 失败'); }
}

/* ---------------- 启动 ---------------- */
function readDeepId(){
  try{
    var m = /[?&]r=([0-9]+)/.exec(window.location.search || '');
    return m ? m[1] : '';
  }catch(e){ return ''; }
}

function init(){
  var subj = $('subjectInput');
  if(subj){
    subj.addEventListener('input', function(){
      S.subject = subj.value.slice(0, SUBJECT_MAX);
      setDirty();
    });
  }
  var whyMain = $('whyMain');
  if(whyMain){
    whyMain.addEventListener('input', function(){
      S.why = whyMain.value.slice(0, WHY_MAX);
      setDirty(); syncWhyLint(); scheduleCanvas();
    });
  }
  bind('addStoryBtn', addStory);
  bind('addThemeBtn', addTheme);
  bind('addWhyBtn', addWhyCand);
  bind('addHowBtn', addHow);
  bind('addWhatBtn', addWhat);
  bind('saveBtn', function(){ saveSnapshot(false).catch(function(){}); });
  bind('saveAsBtn', function(){ saveSnapshot(true).catch(function(){}); });
  bind('noteBtn', saveToNote);
  bind('newBtn', newSnapshot);
  bind('svgBtn', exportSvg);
  bind('pngBtn', exportPng);
  bind('mdBtn', exportMd);
  bind('delBtn', function(){
    if(!S.id){ toast('还没保存过，没有可删除的快照'); return; }
    deleteSnapshot(S.id, true);
  });
  bind('histReload', function(){
    refreshList().then(function(){ toast('已刷新'); });
  });
  window.addEventListener('keydown', function(e){
    if((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')){
      e.preventDefault();
      saveSnapshot(false).catch(function(){});
    }
  });

  resetState();
  renderAll();
  refreshList();
  var deep = readDeepId();
  if(deep){
    api('GET', '/snapshots/' + encodeURIComponent(deep)).then(function(d){
      if(S.dirty){ return; }
      stateFromItem(d.item);
      syncUrl();
      renderAll();
      renderHist();
    }).catch(function(){ /* 记录不存在就保留空白页 */ });
  } else {
    syncUrl();
  }
}

if(document.readyState === 'loading'){
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
})();
