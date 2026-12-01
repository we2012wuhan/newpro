// 3D 小作品实验室入口：把界面、3D 场景、2D 草图和保存记录接在一起。
//
// 模块划分：
//   core/geomath.js   纯几何计算（可单测）
//   core/geometry.js  模板和草图 -> Three.js 几何体
//   core/scene.js     相机、灯光、网格、模型显示
//   core/export.js    STL / 3MF 导出
//   core/document.js  v2 作品文档与旧记录兼容
//   core/sketch.js    2D 草图编辑器

import { TEMPLATES, cloneDefaults, buildSketchBody } from './core/geometry.js';
import { createViewer } from './core/scene.js';
import { exportBytes, downloadBytes } from './core/export.js';
import { createSketchEditor } from './core/sketch.js';
import { loadModelFile, shapeForPrint, formatBytes, MAX_FILE_BYTES } from './core/import.js';
import {
  createDefaultSketch,
  documentLabel,
  normalizeSketch,
  payloadToDocument,
  serializeDocument,
  sketchHasClosedOuter
} from './core/document.js';

const TEMPLATE_NAMES = Object.fromEntries(
  Object.entries(TEMPLATES).map(([key, template]) => [key, template.name])
);

const state = {
  key: 'tray',
  values: {
    tray: cloneDefaults('tray'),
    stand: cloneDefaults('stand'),
    hook: cloneDefaults('hook'),
    custom: cloneDefaults('custom')
  },
  sketch: createDefaultSketch(),
  color: '#55b8aa',
  geometry: null,
  stats: null,
  // AI 模式只保留在浏览器内存：{ geometry, fileName, fileSize, triangles, rotation, targetLongest }
  imported: null
};

const host = document.getElementById('canvasHost');
const fieldsEl = document.getElementById('fields');
const statusEl = document.getElementById('status');
const statsEl = document.getElementById('stats');
const loadingEl = document.getElementById('loading');
const colorEl = document.getElementById('modelColor');
const designNameEl = document.getElementById('designName');
const saveDesignBtn = document.getElementById('saveDesign');
const savedListEl = document.getElementById('savedList');
const savedCountEl = document.getElementById('savedCount');
const sketchLayer = document.getElementById('sketchLayer');
const sketchCanvas = document.getElementById('sketchCanvas');
const paneSketchBtn = document.getElementById('paneSketch');
const paneModelBtn = document.getElementById('paneModel');
const canvasBadge = document.getElementById('canvasBadge');
const viewToolsEl = document.querySelector('.view-tools');
const viewerTitleEl = document.querySelector('.viewer-title');
const downloadStlBtn = document.getElementById('downloadStl');
const download3mfBtn = document.getElementById('download3mf');
const panelEl = document.querySelector('.panel');
const saveBoxEl = document.querySelector('.save-box');
const resetParamsBtn = document.getElementById('resetParams');

let viewer = null;
let sketchEditor = null;
let buildTimer = 0;
let currentView = 'iso';
let currentPane = 'model';
let savedItems = [];

function setStatus(text, kind = 'info') {
  statusEl.textContent = text || '';
  statusEl.className = 'status' + (text ? ` show ${kind}` : '');
}

function setStatsText(text) {
  statsEl.textContent = text;
}

function fmtMm(value) {
  const number = Number(value) || 0;
  if (number >= 10) return number.toFixed(0);
  if (number >= 1) return number.toFixed(1).replace(/\.0$/, '');
  return number.toFixed(2);
}

function updateExportButtons() {
  const disabled = !state.geometry;
  const aiMode = state.key === 'ai';
  downloadStlBtn.disabled = disabled;
  download3mfBtn.disabled = disabled;
  saveDesignBtn.disabled = disabled || aiMode;
  // 导入模型不写入作品库，隐藏不适用的保存区，避免误解为可以云端恢复。
  if (saveBoxEl) saveBoxEl.hidden = aiMode;
  if (resetParamsBtn) resetParamsBtn.textContent = aiMode ? '恢复原始尺寸' : '恢复默认';
}

function updateTemplateButtons() {
  document.querySelectorAll('.tpl').forEach((button) => {
    button.classList.toggle('on', button.dataset.template === state.key);
  });
}

function updateViewButtons() {
  document.querySelectorAll('.vbtn').forEach((button) => {
    button.classList.toggle('on', button.dataset.view === currentView);
  });
}

function buildCurrent() {
  if (state.key === 'custom') {
    return buildSketchBody(state.sketch, state.values.custom.extrusion);
  }
  if (state.key === 'ai') return null;
  return TEMPLATES[state.key].build(state.values[state.key]);
}

function applyGeometry(built, { fit = true } = {}) {
  const importedMode = state.key === 'ai';
  const result = viewer.setGeometry(built.geometry, state.color, {
    edges: !importedMode,
    shadows: !importedMode
  });
  state.geometry = built.geometry;
  state.stats = result.stats;
  setStatsText(
    `${fmtMm(result.stats.width)} × ${fmtMm(result.stats.height)} × ` +
    `${fmtMm(result.stats.depth)} mm · ${result.stats.triangles.toLocaleString('zh-CN')} 面`
  );
  viewer.updateGrid(result.bounds);
  if (fit) viewer.fitView(currentView);
  updateExportButtons();
  if (built.warning) setStatus(built.warning, 'err');
  else if (!built.silent && currentPane === 'model') {
    setStatus('模型已更新，可以旋转检查或直接下载。', 'info');
  }
}

function clearModelState(label = '轮廓未闭合') {
  if (viewer) viewer.clearModel();
  state.geometry = null;
  state.stats = null;
  setStatsText(label);
  updateExportButtons();
}

function rebuild({ quiet = false } = {}) {
  if (!viewer || state.key === 'ai') return;
  if (state.key === 'custom' && !sketchHasClosedOuter(state.sketch)) {
    clearModelState('轮廓未闭合');
    if (currentPane === 'model') {
      setStatus('请先在 2D 草图里画出并闭合外轮廓。', 'info');
    } else if (quiet) {
      setStatus('先画出闭合外轮廓，3D 预览会自动出现。', 'info');
    }
    return;
  }
  try {
    const built = buildCurrent();
    applyGeometry(built, { fit: currentPane === 'model' });
  } catch (error) {
    clearModelState(state.key === 'custom' ? '轮廓未闭合' : '等待建模');
    setStatus(`生成失败：${error.message || error}`, 'err');
  }
}

function scheduleBuild() {
  window.clearTimeout(buildTimer);
  buildTimer = window.setTimeout(() => {
    if (sketchEditor) state.sketch = sketchEditor.getSketch();
    rebuild();
  }, 35);
}

function fieldMarkup(field, value) {
  return `
    <div class="field" data-key="${field.key}">
      <label for="range-${field.key}">${field.label}</label>
      <input id="number-${field.key}" type="number" value="${value}"
        min="${field.min}" max="${field.max}" step="${field.step}" inputmode="decimal">
      <input id="range-${field.key}" type="range" value="${value}"
        min="${field.min}" max="${field.max}" step="${field.step}">
      <output for="range-${field.key}">${value} ${field.unit}</output>
    </div>`;
}

function aiPanelMarkup() {
  return `
    <div class="ai-card">
      <div class="ai-head">AI 生模型 <span>可选</span></div>
      <p>不会建模也能做：在 Hi3D 用图片或文字生成模型，导出 <b>GLB</b> 或 <b>STL</b>，再拖回这里预览、缩放和导出打印文件。</p>
      <div class="ai-links">
        <a href="https://www.hi3d.cn/" target="_blank" rel="noopener noreferrer">打开 Hi3D 生成模型</a>
        <a href="https://www.hitem3d.ai/zh/3d-model-maker" target="_blank" rel="noopener noreferrer">英文站</a>
      </div>
      <div class="ai-drop" id="aiDrop" role="button" tabindex="0" aria-label="选择或拖入 GLB、STL 文件">
        <b>拖入 GLB / STL</b>
        <span>或点击选择文件，最大 ${formatBytes(MAX_FILE_BYTES)}</span>
      </div>
      <input id="aiFile" type="file" accept=".glb,.stl,model/gltf-binary,model/stl" hidden>
      <div class="ai-note">生成过程在第三方 Hi3D 网站完成。文件只在本机浏览器解析，不上传、不保存；刷新或切换模板后需要重新导入，请及时下载 STL / 3MF。STL 会按常见的 Z 轴朝上自动转正，方向不对时用「转 90° 调朝向」。</div>
      <div id="aiLoaded" hidden>
        <div class="ai-meta" id="aiMeta"></div>
        <label class="ai-label" for="aiScale">目标最长边（mm，留空保持原尺寸）</label>
        <div class="ai-row">
          <input id="aiScale" type="number" min="1" max="1000" step="1" inputmode="decimal" placeholder="例如 120">
          <button id="aiApplyScale" type="button">缩放</button>
        </div>
        <div class="ai-actions">
          <button id="aiRotate" type="button">转 90° 调朝向</button>
          <button id="aiClear" type="button">清除导入</button>
        </div>
      </div>
    </div>`;
}

function updateAiSummary() {
  const loadedEl = document.getElementById('aiLoaded');
  const metaEl = document.getElementById('aiMeta');
  const scaleEl = document.getElementById('aiScale');
  if (!loadedEl || !metaEl) return;
  const item = state.imported;
  loadedEl.hidden = !item;
  if (!item) {
    metaEl.textContent = '';
    return;
  }
  const stats = state.stats;
  const dims = stats
    ? `${fmtMm(stats.width)} × ${fmtMm(stats.height)} × ${fmtMm(stats.depth)} mm · ` +
      `${stats.triangles.toLocaleString('zh-CN')} 面`
    : '正在准备预览';
  metaEl.textContent = `${item.fileName} · ${formatBytes(item.fileSize)}\n${dims}`;
  if (scaleEl && document.activeElement !== scaleEl) {
    scaleEl.value = item.targetLongest ? String(item.targetLongest) : '';
  }
}

function clearAiImport(notify = true) {
  if (state.imported && state.imported.geometry) state.imported.geometry.dispose();
  state.imported = null;
  if (state.key === 'ai') {
    clearModelState('等待导入模型');
    updateAiSummary();
    if (notify) setStatus('已清除导入模型；需要时可以重新拖入文件。', 'info');
  }
}

function applyImportTransform({ fit = true, message = '' } = {}) {
  const item = state.imported;
  if (!item || !viewer) return;
  try {
    const geometry = shapeForPrint(item.geometry, {
      quarterTurns: item.rotation,
      targetLongest: item.targetLongest
    });
    applyGeometry({ geometry, silent: true }, { fit });
    if (message) {
      setStatus(message, 'info');
    } else {
      const sizeNote = item.targetLongest
        ? `，已把最长边缩放到 ${fmtMm(item.targetLongest)} mm`
        : '，保留原始尺寸';
      setStatus(`模型已居中落在打印平台上${sizeNote}；可旋转检查后导出。`, 'info');
    }
    updateAiSummary();
  } catch (error) {
    setStatus(`处理模型失败：${error.message || error}`, 'err');
    updateAiSummary();
  }
}

async function handleAiFile(file) {
  if (!file || state.key !== 'ai') return;
  const drop = document.getElementById('aiDrop');
  if (drop) drop.classList.add('busy');
  setStatus(`正在本机解析 ${file.name}…`, 'info');
  // 让状态文字先画出来，再开始可能比较久的解析。
  await new Promise((resolve) => window.setTimeout(resolve, 30));
  if (state.key !== 'ai') return;
  try {
    const loaded = await loadModelFile(file);
    if (state.key !== 'ai') {
      loaded.geometry.dispose();
      return;
    }
    clearAiImport(false);
    state.imported = { ...loaded, rotation: 0, targetLongest: 0 };
    designNameEl.value = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
    applyImportTransform({ fit: true, message: `已导入「${file.name}」，文件没有离开这台设备。` });
  } catch (error) {
    setStatus(`导入失败：${error.message || error}`, 'err');
    if (!state.geometry) setStatsText('等待导入模型');
    updateAiSummary();
  } finally {
    if (drop) drop.classList.remove('busy');
  }
}

function renderAiPanel() {
  fieldsEl.innerHTML = aiPanelMarkup();
  document.getElementById('modelName').textContent = 'AI 生模型';
  document.getElementById('modelDesc').textContent =
    '把 Hi3D 生成的 GLB / STL 拖进来，预览、缩放后导出 STL 或 3MF。';
  paneSketchBtn.disabled = true;
  updateExportButtons();

  const drop = document.getElementById('aiDrop');
  const input = document.getElementById('aiFile');
  const scale = document.getElementById('aiScale');

  const openPicker = (event) => {
    if (event) event.preventDefault();
    input.click();
  };
  drop.addEventListener('click', openPicker);
  drop.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') openPicker(event);
  });
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    input.value = '';
    if (file) handleAiFile(file);
  });
  drop.addEventListener('dragover', (event) => {
    event.preventDefault();
    drop.classList.add('drag');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('drag');
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) handleAiFile(file);
  });

  const applyScale = () => {
    if (!state.imported) return;
    const raw = Number(scale.value);
    if (!Number.isFinite(raw) || raw <= 0) {
      state.imported.targetLongest = 0;
      applyImportTransform({ fit: true, message: '已恢复导入模型的原始尺寸。' });
      return;
    }
    if (raw < 1 || raw > 1000) {
      setStatus('目标最长边请填 1–1000 mm；留空表示保持原尺寸。', 'err');
      return;
    }
    state.imported.targetLongest = raw;
    applyImportTransform({ fit: true });
  };
  document.getElementById('aiApplyScale').addEventListener('click', applyScale);
  scale.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') applyScale();
  });

  document.getElementById('aiRotate').addEventListener('click', () => {
    if (!state.imported) return;
    state.imported.rotation = (state.imported.rotation + 1) % 4;
    applyImportTransform({ fit: true, message: '已绕 X 轴旋转 90°，换一个方向看看是否适合打印。' });
  });

  document.getElementById('aiClear').addEventListener('click', () => {
    if (!state.imported) return;
    if (!window.confirm('清除当前导入的模型？文件不会被删除，需要时可以重新拖入。')) return;
    clearAiImport(true);
  });

  updateAiSummary();
}

function renderFields() {
  if (state.key === 'ai') {
    renderAiPanel();
    return;
  }
  const template = TEMPLATES[state.key];
  const values = state.values[state.key];
  fieldsEl.innerHTML = template.fields
    .map((field) => fieldMarkup(field, values[field.key]))
    .join('');
  document.getElementById('modelName').textContent = template.name;
  document.getElementById('modelDesc').textContent = template.desc;
  paneSketchBtn.disabled = state.key !== 'custom';
  updateExportButtons();

  template.fields.forEach((field) => {
    const range = document.getElementById(`range-${field.key}`);
    const number = document.getElementById(`number-${field.key}`);
    const output = range.closest('.field').querySelector('output');
    const update = (raw) => {
      const value = Math.min(field.max, Math.max(field.min, Number(raw) || field.min));
      values[field.key] = value;
      range.value = String(value);
      number.value = String(value);
      output.textContent = `${value} ${field.unit}`;
      scheduleBuild();
    };
    range.addEventListener('input', () => update(range.value));
    number.addEventListener('change', () => update(number.value));
    number.addEventListener('blur', () => update(number.value));
  });
}

function setPane(pane) {
  if (pane === 'sketch' && state.key !== 'custom') return;
  currentPane = pane;
  const showingSketch = pane === 'sketch';
  host.hidden = showingSketch;
  sketchLayer.hidden = !showingSketch;
  canvasBadge.hidden = showingSketch;
  viewToolsEl.hidden = showingSketch;
  paneSketchBtn.classList.toggle('on', showingSketch);
  paneModelBtn.classList.toggle('on', !showingSketch);
  viewerTitleEl.textContent = showingSketch ? '2D 轮廓草图' : '实时预览';

  if (showingSketch) {
    if (sketchEditor) {
      sketchEditor.resize();
      sketchEditor.draw();
    }
  } else if (viewer) {
    viewer.resize();
    viewer.fitView(currentView);
  }
}

function selectTemplate(key) {
  if (key !== 'ai' && !TEMPLATES[key]) return;
  if (state.key === 'ai' && key !== 'ai') clearAiImport(false);
  state.key = key;
  designNameEl.value = '';
  currentView = 'iso';
  updateTemplateButtons();
  updateViewButtons();
  renderFields();

  if (key === 'ai') {
    setPane('model');
    if (state.imported) {
      applyImportTransform({ fit: true, message: '已回到 AI 导入模式。' });
    } else {
      clearModelState('等待导入模型');
      setStatus('在 Hi3D 生成并下载 GLB / STL 后，拖到左侧导入；文件只在本机解析，不上传。', 'info');
    }
  } else if (key === 'custom') {
    setPane('sketch');
    rebuild({ quiet: true });
  } else {
    setPane('model');
    rebuild();
  }
  updateExportButtons();
}

function resetParams() {
  if (state.key === 'ai') {
    if (!state.imported) {
      setStatus('还没有导入模型，先拖入 GLB / STL 文件。', 'info');
      return;
    }
    state.imported.rotation = 0;
    state.imported.targetLongest = 0;
    currentView = 'iso';
    updateViewButtons();
    applyImportTransform({ fit: true, message: '已恢复导入模型的原始朝向和尺寸。' });
    return;
  }
  if (state.key === 'custom') {
    if (!window.confirm('恢复默认会替换当前草图，继续？')) return;
    state.values.custom = cloneDefaults('custom');
    state.sketch = createDefaultSketch();
    if (sketchEditor) sketchEditor.setSketch(state.sketch);
    renderFields();
    setPane('sketch');
    rebuild({ quiet: true });
  } else {
    state.values[state.key] = cloneDefaults(state.key);
    currentView = 'iso';
    updateViewButtons();
    renderFields();
    setPane('model');
    rebuild();
  }
  setStatus('已恢复默认参数。', 'info');
}

function fileSlug(name, fallback = 'ai-model') {
  const base = String(name || '').replace(/\.[^.]+$/, '');
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

function download(format) {
  if (!state.geometry) {
    setStatus(state.key === 'ai' ? '请先导入 GLB / STL 模型。' : '模型还没有准备好。', 'err');
    return;
  }
  try {
    const isAi = state.key === 'ai';
    let title;
    let slug;
    if (isAi) {
      if (!state.imported) {
        setStatus('请先导入 GLB / STL 模型。', 'err');
        return;
      }
      const original = state.imported.fileName.replace(/\.[^.]+$/, '');
      title = designNameEl.value.trim() || original || 'AI 模型';
      slug = fileSlug(state.imported.fileName);
      if (format === '3mf' && state.stats && state.stats.triangles > 600000) {
        const ok = window.confirm(
          `这个模型有 ${state.stats.triangles.toLocaleString('zh-CN')} 个面，` +
          '生成 3MF 会占用较多内存，可能卡住几十秒。继续？'
        );
        if (!ok) return;
      }
    } else {
      const template = TEMPLATES[state.key];
      title = designNameEl.value.trim() || template.name;
      slug = template.slug;
    }

    const bytes = exportBytes(state.geometry, format, title);
    const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    downloadBytes(
      bytes,
      `${slug}-${stamp}.${format}`,
      format === '3mf' ? 'model/3mf' : 'model/stl'
    );
    setStatus(`${format.toUpperCase()} 已生成，正在下载。`, 'info');
  } catch (error) {
    setStatus(`导出失败：${error.message || error}`, 'err');
  }
}

function templateLabel(payload) {
  return documentLabel(payload, TEMPLATE_NAMES);
}

function restoreDesign(item) {
  const doc = payloadToDocument(item?.payload);
  if (!doc || !doc.bodies.length) {
    setStatus('这条作品记录已经无法恢复。', 'err');
    return;
  }
  const body = doc.bodies[0];
  const isTemplate = body.kind === 'template' && TEMPLATES[body.template];
  const isSketch = body.kind === 'sketch';
  if (!isTemplate && !isSketch) {
    setStatus('这条作品记录已经无法恢复。', 'err');
    return;
  }

  if (state.key === 'ai') clearAiImport(false);

  if (isTemplate) {
    state.key = body.template;
    state.values[body.template] = { ...cloneDefaults(body.template), ...body.params };
  } else {
    state.key = 'custom';
    state.values.custom = { extrusion: body.extrusion };
    state.sketch = normalizeSketch(body.sketch);
    if (sketchEditor) sketchEditor.setSketch(state.sketch);
  }

  state.color = /^#[0-9a-f]{6}$/i.test(String(body.color || '')) ? body.color : '#55b8aa';
  colorEl.value = state.color;
  designNameEl.value = item.title || '';
  currentView = 'iso';
  updateTemplateButtons();
  updateViewButtons();
  renderFields();

  if (state.key === 'custom') {
    setPane('sketch');
    rebuild({ quiet: true });
  } else {
    setPane('model');
    rebuild();
  }
  if (viewer) viewer.setColor(state.color);
  setStatus(`已恢复「${item.title || '未命名作品'}」。`, 'info');
  panelEl.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderSaved() {
  savedListEl.innerHTML = '';
  savedCountEl.textContent = savedItems.length ? `${savedItems.length} 条` : '';
  if (!savedItems.length) {
    const empty = document.createElement('div');
    empty.className = 'saved-empty';
    empty.textContent = '还没有保存的作品。调整好以后点上面的「保存」。';
    savedListEl.appendChild(empty);
    return;
  }

  savedItems.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'saved-item';

    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'saved-restore';
    const title = document.createElement('b');
    title.textContent = item.title || '未命名作品';
    const meta = document.createElement('span');
    meta.textContent = `${templateLabel(item.payload)} · ${String(item.created_at || '').slice(5, 16)}`;
    restore.appendChild(title);
    restore.appendChild(meta);
    restore.addEventListener('click', () => restoreDesign(item));

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'saved-del';
    remove.textContent = '×';
    remove.title = '删除这个作品';
    remove.setAttribute('aria-label', `删除 ${item.title || '未命名作品'}`);
    remove.addEventListener('click', async () => {
      if (!window.confirm(`删除「${item.title || '未命名作品'}」？`)) return;
      try {
        const response = await fetch(`/3d-lab/api/designs/${item.id}`, { method: 'DELETE' });
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.message || '删除失败');
        savedItems = savedItems.filter((saved) => saved.id !== item.id);
        renderSaved();
        setStatus('作品记录已删除。', 'info');
      } catch (error) {
        setStatus(`删除失败：${error.message || error}`, 'err');
      }
    });

    row.append(restore, remove);
    savedListEl.appendChild(row);
  });
}

async function loadDesigns() {
  try {
    const response = await fetch('/3d-lab/api/designs');
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.message || '读取失败');
    savedItems = result.items || [];
    renderSaved();
  } catch (error) {
    savedItems = [];
    renderSaved();
    setStatus(`读取作品记录失败：${error.message || error}`, 'err');
  }
}

async function saveDesign() {
  if (state.key === 'ai') {
    setStatus('导入的 AI 模型只在本机预览，不写入作品库；请直接下载 STL / 3MF。', 'info');
    return;
  }
  if (!state.geometry) {
    setStatus('请先完成并闭合 3D 轮廓再保存。', 'err');
    return;
  }
  if (state.key === 'custom' && sketchEditor) {
    state.sketch = sketchEditor.getSketch();
  }
  saveDesignBtn.disabled = true;
  try {
    const documentPayload = serializeDocument(state);
    const response = await fetch('/3d-lab/api/designs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: designNameEl.value.trim(),
        ...documentPayload
      })
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.message || '保存失败');
    await loadDesigns();
    setStatus('作品已保存到作品库，换设备登录也能恢复。', 'info');
  } catch (error) {
    setStatus(`保存失败：${error.message || error}`, 'err');
  } finally {
    updateExportButtons();
  }
}

function bindUI() {
  document.querySelectorAll('.tpl').forEach((button) => {
    button.addEventListener('click', () => selectTemplate(button.dataset.template));
  });

  document.querySelectorAll('.vbtn').forEach((button) => {
    button.addEventListener('click', () => {
      currentView = button.dataset.view;
      updateViewButtons();
      if (viewer) viewer.fitView(currentView);
    });
  });

  paneSketchBtn.addEventListener('click', () => setPane('sketch'));
  paneModelBtn.addEventListener('click', () => setPane('model'));

  colorEl.addEventListener('input', () => {
    state.color = colorEl.value;
    if (viewer) viewer.setColor(state.color);
    if (sketchEditor) sketchEditor.draw();
  });

  downloadStlBtn.addEventListener('click', () => download('stl'));
  download3mfBtn.addEventListener('click', () => download('3mf'));
  saveDesignBtn.addEventListener('click', saveDesign);
  document.getElementById('resetParams').addEventListener('click', resetParams);

  // AI 模式里把文件拖到页面任意位置都不要让浏览器直接打开文件。
  window.addEventListener('dragover', (event) => {
    if (state.key === 'ai') event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    if (state.key === 'ai') event.preventDefault();
  });

  new MutationObserver(() => {
    if (viewer) viewer.refreshTheme();
    if (currentPane === 'sketch' && sketchEditor) sketchEditor.draw();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

async function init() {
  try {
    viewer = createViewer(host);
    sketchEditor = createSketchEditor({
      layer: sketchLayer,
      canvas: sketchCanvas,
      getColor: () => state.color,
      onCommit: () => {
        state.sketch = sketchEditor.getSketch();
        scheduleBuild();
      },
      onStatus: (text, kind) => setStatus(text, kind)
    });
    sketchEditor.setSketch(state.sketch);
    bindUI();
    renderFields();
    rebuild({ quiet: true });
    loadingEl.hidden = true;
    loadDesigns();

    window.TB3D = {
      templates: Object.keys(TEMPLATES),
      state,
      viewer,
      sketch: sketchEditor,
      rebuild: () => rebuild(),
      setTemplate: selectTemplate,
      setPane,
      exportBytes: (format) => exportBytes(state.geometry, format, '3D 作品')
    };
  } catch (error) {
    loadingEl.innerHTML = `<div>3D 场景启动失败<br><small>${error.message || error}</small></div>`;
    setStatus(`3D 场景启动失败：${error.message || error}`, 'err');
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
