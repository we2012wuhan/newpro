/* ============================================================
   quick-note.js —— 快捷语音速记页（/notes/quick）
   ------------------------------------------------------------
   点一下麦克风开始听，识别结果实时追加到下方草稿框；停顿只用于
   切分识别片段，不会自动结束。说完再点一下麦克风结束，等最后一段
   识别完自动存成今天的一条每日笔记；保存后可编辑或撤销。
   语音识别复用 /static/asr.js 的 TBASR，保存走 /notes/api/notes。
   ============================================================ */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  var els = {};
  var draftText = '';        // 下方草稿框里实时累积的文字
  var current = null;        // 当前保存成功的那条笔记
  var editorMode = '';       // 'edit' 修改已有 | 'new' 补存失败的新速记
  var saving = false;
  var stopping = false;      // 用户点了结束，正在等最后一段识别完
  var recActive = false;     // 本次录音是否已经初始化过（防止重复回调清空草稿）

  function api(url, options) {
    var opts = options || {};
    opts.credentials = 'same-origin';
    return fetch(url, opts).then(function (res) {
      return res.json()['catch'](function () { return {}; }).then(function (data) {
        if (!res.ok || !data || data.ok === false) {
          throw new Error((data && data.message) || ('请求失败（' + res.status + '）'));
        }
        return data;
      });
    }, function () {
      throw new Error('传不上去，检查一下网络');
    });
  }

  function setStatus(text) { els.status.textContent = text; }
  function setHint(text) { els.hint.textContent = text; }
  function showError(message) {
    els.error.textContent = message || '出了点问题，再试一次。';
    els.error.hidden = false;
  }
  function clearError() {
    els.error.textContent = '';
    els.error.hidden = true;
  }

  function setDraft(text) {
    draftText = text || '';
    if (!els.draft) { return; }
    els.draft.value = draftText;
    if (draftText) {
      try { els.draft.scrollTop = els.draft.scrollHeight; } catch (e) {}
    }
  }

  function appendDraft(text) {
    draftText += text || '';
    if (!els.draft) { return; }
    els.draft.value = draftText;
    try { els.draft.scrollTop = els.draft.scrollHeight; } catch (e) {}
  }

  function idleMicLabel() {
    if (!els.mic) { return; }
    els.mic.title = '点一下开始语音速记';
    els.mic.setAttribute('aria-label', '开始语音速记');
  }

  function showIdleReady() {
    setStatus('点麦克风开始说');
    setHint('说话内容会实时出现在下面，说完再点一下麦克风保存到今天的每日笔记。');
  }

  function timeOf(item) {
    var ts = (item && (item.updatedAt || item.createdAt)) || '';
    var hm = ts.length >= 16 ? ts.slice(11, 16) : '';
    if (!hm) {
      var d = new Date();
      hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }
    return '今天 ' + hm + ' · 每日笔记';
  }

  function renderSaved(item) {
    current = item || current;
    if (!current) { return; }
    if (els.draftWrap) { els.draftWrap.hidden = true; }
    els.resultText.textContent = current.content || '';
    els.resultMeta.textContent = timeOf(current);
    els.result.hidden = false;
    els.edit.hidden = true;
  }

  function openEditor(kind, text) {
    editorMode = kind;
    els.editLabel.textContent = kind === 'edit' ? '修改后保存' : '保存到今日笔记';
    els.editText.value = text || '';
    els.cancelBtn.hidden = false;
    els.result.hidden = true;
    if (els.draftWrap) { els.draftWrap.hidden = true; }
    els.edit.hidden = false;
    try {
      els.editText.focus();
      els.editText.selectionStart = els.editText.selectionEnd = els.editText.value.length;
    } catch (e) {}
  }

  function saveNew(text) {
    if (saving) { return; }
    saving = true;
    if (els.mic) { els.mic.disabled = true; }
    clearError();
    setStatus('正在保存…');
    setHint('稍等，正在写入今天的每日笔记。');
    var form = new FormData();
    form.append('content', text);
    form.append('day', todayStr());
    api('/notes/api/notes', { method: 'POST', body: form }).then(function (data) {
      saving = false;
      if (els.mic) { els.mic.disabled = false; }
      var item = data.item || {};
      if (!item.content) { item.content = text; }
      setDraft('');
      renderSaved(item);
      setStatus('已保存到今日笔记');
      setHint('已经记下来了。点麦克风可以再说一句。');
    })['catch'](function (err) {
      saving = false;
      if (els.mic) { els.mic.disabled = false; }
      setStatus('保存失败');
      showError((err && err.message) || '保存失败，请检查网络。');
      setHint('内容没丢，改一下再点「保存」。');
      setDraft('');
      openEditor('new', text);
    });
  }

  function onAsrText(text) {
    clearError();
    appendDraft(text);
    if (TBASR.busy() || saving || stopping) {
      setStatus('正在识别并保存…');
      setHint('稍等，最后一句识别完就自动保存。');
      return;
    }
    setStatus('正在听，请说话…');
    setHint('说完再点一下麦克风，识别完会自动保存。');
  }

  function onAsrError(message) {
    showError(message);
    if (!TBASR.recording() && !TBASR.busy() && !saving) {
      if (current && !draftText.trim()) { renderSaved(current); }
      setStatus('点麦克风再试一次');
      setHint('说完再点一下麦克风，识别完会自动保存到今天的每日笔记。');
    }
  }

  function onAsrState(state) {
    if (state === 'rec') {
      // TBASR 每次点击都会重发当前状态，只在本轮第一次进入录音时清空草稿
      if (recActive) { return; }
      recActive = true;
      stopping = false;
      clearError();
      setDraft('');
      els.result.hidden = true;
      els.edit.hidden = true;
      if (els.draftWrap) { els.draftWrap.hidden = false; }
      els.mic.title = '正在听…再点一下结束并自动保存';
      els.mic.setAttribute('aria-label', '结束并保存');
      setStatus('正在听，请说话…');
      setHint('说完再点一下麦克风，识别完会自动保存。');
      return;
    }
    if (state === 'busy') {
      recActive = false;
      stopping = true;
      els.mic.title = '正在识别并保存…';
      els.mic.setAttribute('aria-label', '正在识别');
      setStatus('正在识别并保存…');
      setHint('稍等，最后一句识别完就自动保存。');
      return;
    }
    if (state !== 'idle') { return; }
    recActive = false;
    idleMicLabel();
    if (saving) { return; }
    var text = draftText.trim();
    if (stopping) {
      stopping = false;
      if (text) { saveNew(text); return; }
      if (current) {
        renderSaved(current);
        setStatus('已保存到今日笔记');
        setHint('已经记下来了。点麦克风可以再说一句。');
      } else {
        showIdleReady();
      }
      return;
    }
  }

  function startListening() {
    if (!window.TBASR) {
      showError('语音组件没加载出来，刷新一下再试。');
      setStatus('无法开始');
      return;
    }
    if (saving) { return; }
    if (els.edit && !els.edit.hidden) {
      if (editorMode === 'edit') {
        // 正在改文字时先不改录音，等用户保存或取消
        return;
      }
      setStatus('还有内容没保存');
      setHint('先把草稿保存或取消，再开始新的速记。');
      return;
    }
    var why = TBASR.reason();
    if (why) {
      showError(why);
      setStatus('麦克风不可用');
      return;
    }
    clearError();
    if (!TBASR.recording() && !TBASR.busy()) { els.mic.click(); }
  }

  function onEditSubmit(e) {
    e.preventDefault();
    if (saving) { return; }
    var text = els.editText.value.trim();
    if (!text) {
      showError('内容不能为空。');
      return;
    }
    clearError();
    if (editorMode === 'edit' && current && current.id != null) {
      saving = true;
      els.saveBtn.disabled = true;
      setStatus('正在保存修改…');
      var form = new FormData();
      form.append('content', text);
      api('/notes/api/notes/' + encodeURIComponent(current.id), {
        method: 'PUT', body: form
      }).then(function (data) {
        saving = false;
        els.saveBtn.disabled = false;
        var item = data.item || current;
        if (!item.content) { item.content = text; }
        renderSaved(item);
        setStatus('修改已保存');
        setHint('已经更新这条笔记。');
      })['catch'](function (err) {
        saving = false;
        els.saveBtn.disabled = false;
        setStatus('保存失败');
        showError((err && err.message) || '保存失败，请检查网络。');
      });
      return;
    }
    els.edit.hidden = true;
    editorMode = '';
    saveNew(text);
  }

  function onCancelEdit() {
    if (saving) { return; }
    if (editorMode === 'new' && !current) {
      setStatus('内容还没保存');
      setHint('点「保存」重试，内容不会丢。');
      return;
    }
    clearError();
    els.edit.hidden = true;
    editorMode = '';
    if (current) {
      renderSaved(current);
      setStatus('已保存到今日笔记');
      setHint('已经记下来了。点麦克风可以再说一句。');
    } else {
      setDraft('');
      if (els.draftWrap) { els.draftWrap.hidden = false; }
      showIdleReady();
    }
  }

  function onUndo() {
    if (!current || saving) { return; }
    if (!window.confirm('撤销刚保存的这条速记？')) { return; }
    saving = true;
    els.undoBtn.disabled = true;
    setStatus('正在撤销…');
    api('/notes/api/notes/' + encodeURIComponent(current.id), { method: 'DELETE' })
      .then(function () {
        saving = false;
        els.undoBtn.disabled = false;
        current = null;
        setDraft('');
        els.result.hidden = true;
        els.edit.hidden = true;
        if (els.draftWrap) { els.draftWrap.hidden = false; }
        editorMode = '';
        clearError();
        setStatus('已撤销');
        setHint('点上面的大麦克风再说一句。');
      })['catch'](function (err) {
        saving = false;
        els.undoBtn.disabled = false;
        setStatus('撤销失败');
        showError((err && err.message) || '撤销失败，请检查网络。');
      });
  }

  function init() {
    els = {
      day: $('qnDay'),
      mic: $('qnMic'),
      status: $('qnStatus'),
      hint: $('qnHint'),
      error: $('qnError'),
      draftWrap: $('qnDraftWrap'),
      draft: $('qnDraft'),
      result: $('qnResult'),
      resultText: $('qnResultText'),
      resultMeta: $('qnResultMeta'),
      again: $('qnAgain'),
      editBtn: $('qnEditBtn'),
      undoBtn: $('qnUndoBtn'),
      edit: $('qnEdit'),
      editLabel: $('qnEditLabel'),
      editText: $('qnEditText'),
      cancelBtn: $('qnCancelBtn'),
      saveBtn: $('qnSaveBtn')
    };
    if (!els.mic || !window.TBASR) {
      if (els.status) { setStatus('页面加载不完整，刷新再试。'); }
      return;
    }
    els.day.textContent = todayStr() + ' · 今天的每日笔记';

    window.TBASR.bind(els.mic, {
      live: true,
      autoStop: false,
      maxSeconds: 300,
      onText: onAsrText,
      onError: onAsrError,
      onState: onAsrState
    });
    var asrClick = els.mic.onclick;
    els.mic.onclick = function () {
      if (saving) { return; }
      if (els.edit && !els.edit.hidden) {
        if (editorMode === 'new') {
          setStatus('还有内容没保存');
          setHint('先把草稿保存或取消，再开始新的速记。');
        }
        return;
      }
      if (typeof asrClick === 'function') { asrClick(); }
    };

    els.again.addEventListener('click', startListening);
    els.editBtn.addEventListener('click', function () {
      if (!current) { return; }
      clearError();
      openEditor('edit', current.content || '');
    });
    els.undoBtn.addEventListener('click', onUndo);
    els.cancelBtn.addEventListener('click', onCancelEdit);
    els.edit.addEventListener('submit', onEditSubmit);

    showIdleReady();
    setDraft('');
    if (els.draftWrap) { els.draftWrap.hidden = false; }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
