/* QQ 邮箱页面交互：文件夹 / 邮件列表 / 详情 / 同步 / 标记 / 附件 / 写邮件 / 回复 / 转发。
 * 所有动态内容只用 textContent / DOM API 插入，页面里不出现 innerHTML 拼接。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  function node(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) { el.className = cls; }
    if (text !== undefined && text !== null) { el.textContent = String(text); }
    return el;
  }

  function clear(el) {
    if (!el) { return; }
    while (el.firstChild) { el.removeChild(el.firstChild); }
  }

  var S = {
    folder: 'INBOX',
    filter: 'all',
    query: '',
    page: 1,
    size: 30,
    total: 0,
    pages: 1,
    items: [],
    lastData: null,
    selectedId: 0,
    detail: null,
    allowImages: false,
    status: null,
    folders: [],
    syncing: false,
    sending: false,
    toastTimer: 0
  };

  var els = {
    app: $('app'),
    accountLine: $('accountLine'),
    syncInfo: $('syncInfo'),
    syncBtn: $('syncBtn'),
    banner: $('banner'),
    hintBar: $('hintBar'),
    folderList: $('folderList'),
    searchInput: $('searchInput'),
    searchBtn: $('searchBtn'),
    filterChips: $('filterChips'),
    listMeta: $('listMeta'),
    msgList: $('msgList'),
    pager: $('pager'),
    prevBtn: $('prevBtn'),
    nextBtn: $('nextBtn'),
    pageInfo: $('pageInfo'),
    detailEmpty: $('detailEmpty'),
    detailView: $('detailView'),
    detailBack: $('detailBack'),
    dSubject: $('dSubject'),
    dMeta: $('dMeta'),
    toggleReadBtn: $('toggleReadBtn'),
    toggleFlagBtn: $('toggleFlagBtn'),
    deleteBtn: $('deleteBtn'),
    imagesBtn: $('imagesBtn'),
    dNote: $('dNote'),
    dAttach: $('dAttach'),
    dLoading: $('dLoading'),
    dFrame: $('dFrame'),
    dText: $('dText'),
    composeBtn: $('composeBtn'),
    replyBtn: $('replyBtn'),
    forwardBtn: $('forwardBtn'),
    composeMask: $('composeMask'),
    composeTitle: $('composeTitle'),
    composeClose: $('composeClose'),
    composeCancel: $('composeCancel'),
    composeSend: $('composeSend'),
    cTo: $('cTo'),
    cCc: $('cCc'),
    cBcc: $('cBcc'),
    cSubject: $('cSubject'),
    cBody: $('cBody'),
    cFiles: $('cFiles'),
    cFilesInfo: $('cFilesInfo'),
    composeMsg: $('composeMsg'),
    toast: $('toast')
  };

  function api(url, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opts.body !== undefined) {
      if (typeof FormData !== 'undefined' && opts.body instanceof FormData) {
        init.body = opts.body;
      } else {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(opts.body);
      }
    }
    return fetch(url, init).then(function (resp) {
      return resp.json().catch(function () {
        return { ok: false, message: '服务器返回格式不对（' + resp.status + '）' };
      }).then(function (data) {
        if (!data || typeof data !== 'object') {
          data = { ok: false, message: '服务器返回格式不对' };
        }
        if (!resp.ok) {
          data.ok = false;
          if (!data.message) { data.message = '请求失败（' + resp.status + '）'; }
        }
        return data;
      });
    });
  }

  function toast(text) {
    if (!text) { return; }
    els.toast.textContent = text;
    els.toast.classList.add('on');
    if (S.toastTimer) { clearTimeout(S.toastTimer); }
    S.toastTimer = setTimeout(function () {
      els.toast.classList.remove('on');
      S.toastTimer = 0;
    }, 2600);
  }

  function showBanner(text) {
    if (!text) {
      els.banner.hidden = true;
      els.banner.textContent = '';
      return;
    }
    els.banner.textContent = text;
    els.banner.hidden = false;
  }

  function setHint(text) {
    if (!text) {
      els.hintBar.hidden = true;
      els.hintBar.textContent = '';
      return;
    }
    els.hintBar.textContent = text;
    els.hintBar.hidden = false;
  }

  function formatTime(value) {
    var s = String(value || '');
    if (s.length >= 16) { return s.slice(5, 16); }
    return s;
  }

  function formatSize(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) { return n + ' B'; }
    if (n < 1024 * 1024) { return (n / 1024).toFixed(1) + ' KB'; }
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  function updateHint(status) {
    if (!status) { return; }
    var hints = [];
    if (status.hint) { hints.push(status.hint); }
    (status.errors || []).forEach(function (item) { hints.push('同步问题：' + item); });
    setHint(hints.join('；'));
  }

  function renderAccount(status) {
    if (status.configured) {
      els.accountLine.textContent = '已连接 ' + status.address + ' · 共 ' + status.total +
        ' 封 · ' + status.unread + ' 封未读';
    } else {
      els.accountLine.textContent = '未配置 · 需要在 .env 填写 QQMAIL_ADDR 和 QQMAIL_AUTH_CODE';
    }
    els.syncInfo.textContent = status.lastSyncAt
      ? ('上次同步 ' + String(status.lastSyncAt).slice(5, 16))
      : '还没有同步过';
    els.syncBtn.disabled = !status.configured || S.syncing;
  }

  function renderFolders(folders) {
    S.folders = folders || [];
    clear(els.folderList);
    S.folders.forEach(function (f) {
      var btn = node('button', 'folder' + (f.key === S.folder ? ' on' : ''));
      btn.type = 'button';
      btn.title = f.lastError ? (f.name + '：' + f.lastError)
        : (f.name + ' · 共 ' + f.total + ' 封 · 未读 ' + f.unread);
      btn.appendChild(node('span', 'f-name', f.name));
      if (f.unread > 0) {
        btn.appendChild(node('span', 'f-n unread', String(f.unread)));
      } else if (f.total > 0) {
        btn.appendChild(node('span', 'f-n', String(f.total)));
      }
      if (f.lastError) { btn.appendChild(node('span', 'f-err')); }
      btn.onclick = function () { selectFolder(f.key); };
      els.folderList.appendChild(btn);
    });
  }

  function loadStatus() {
    return api('/mail/api/status').then(function (d) {
      if (!d.ok) {
        showBanner(d.message || '读取邮箱状态失败');
        return;
      }
      S.status = d;
      renderAccount(d);
      renderFolders(d.folders || []);
      updateHint(d);
    }).catch(function () {
      showBanner('读取邮箱状态失败：网络出错');
    });
  }

  function selectFolder(key) {
    if (S.folder === key && !S.query) {
      loadMessages();
      return;
    }
    S.folder = key;
    S.query = '';
    S.page = 1;
    els.searchInput.value = '';
    S.selectedId = 0;
    S.detail = null;
    S.allowImages = false;
    els.app.classList.remove('show-detail');
    resetDetail();
    renderFolders(S.folders);
    loadMessages();
  }

  function emptyText() {
    if (S.status && !S.status.configured) {
      return ['还没有配置 QQ 邮箱',
        '在项目根目录 .env 填写 QQMAIL_ADDR 和 QQMAIL_AUTH_CODE（QQ 邮箱授权码）后重启服务。'];
    }
    if (S.query) {
      return ['没有匹配的邮件', '换个关键词或清空搜索试试。'];
    }
    if (S.filter === 'unread') {
      return ['没有未读邮件', '这个文件夹里的邮件都看过了。'];
    }
    if (S.filter === 'flagged') {
      return ['没有星标邮件', '给重要邮件点个「加星标」，以后会出现在这里。'];
    }
    if (!S.status || S.status.total === 0) {
      return ['邮箱里还没有缓存邮件',
        '点右上角「刷新」从 QQ 邮箱同步（只读，不会把邮件标成已读）。'];
    }
    return ['这个文件夹是空的', '换个文件夹看看。'];
  }

  function renderMsgItem(it) {
    var btn = node('button', 'msg' + (it.seen ? '' : ' unread') +
      (it.id === S.selectedId ? ' on' : ''));
    btn.type = 'button';
    btn.setAttribute('data-id', String(it.id));
    var top = node('div', 'msg-top');
    top.appendChild(node('span', 'msg-dot'));
    top.appendChild(node('span', 'msg-from', it.from || '未知发件人'));
    top.appendChild(node('span', 'msg-time', formatTime(it.sentAt)));
    btn.appendChild(top);
    btn.appendChild(node('div', 'msg-subject', it.subject || '（无主题）'));
    if (it.snippet) {
      btn.appendChild(node('div', 'msg-snip', it.snippet));
    }
    var tags = node('div', 'msg-tags');
    if (it.flagged) { tags.appendChild(node('span', 'tag star', '★ 星标')); }
    if (it.hasAttachments) { tags.appendChild(node('span', 'tag', '📎 附件')); }
    if (tags.firstChild) { btn.appendChild(tags); }
    btn.onclick = function () { selectMessage(it.id); };
    return btn;
  }

  function renderPager(data) {
    els.pageInfo.textContent = '第 ' + data.page + ' / ' + data.pages + ' 页 · 共 ' + data.total + ' 封';
    els.prevBtn.disabled = data.page <= 1;
    els.nextBtn.disabled = data.page >= data.pages;
    els.pager.hidden = !(data.pages > 1);
  }

  function renderMessages(data) {
    S.lastData = data;
    S.items = data.items || [];
    S.total = data.total;
    S.pages = data.pages;
    S.page = data.page;
    var parts = [data.folderName];
    if (data.query) { parts.push('搜索「' + data.query + '」'); }
    if (data.filter === 'unread') { parts.push('只看未读'); }
    if (data.filter === 'flagged') { parts.push('只看星标'); }
    parts.push('共 ' + data.total + ' 封');
    els.listMeta.textContent = parts.join(' · ');

    clear(els.msgList);
    if (!S.items.length) {
      var texts = emptyText();
      var box = node('div', 'empty');
      box.appendChild(node('b', null, texts[0]));
      box.appendChild(node('div', null, texts[1]));
      els.msgList.appendChild(box);
    } else {
      S.items.forEach(function (it) {
        els.msgList.appendChild(renderMsgItem(it));
      });
    }
    renderPager(data);
  }

  function loadMessages() {
    var params = 'folder=' + encodeURIComponent(S.folder) +
      '&q=' + encodeURIComponent(S.query) +
      '&filter=' + encodeURIComponent(S.filter) +
      '&page=' + S.page + '&size=' + S.size;
    els.listMeta.textContent = '加载中…';
    return api('/mail/api/messages?' + params).then(function (d) {
      if (!d.ok) {
        showBanner(d.message || '读取邮件列表失败');
        clear(els.msgList);
        var box = node('div', 'empty');
        box.appendChild(node('b', null, '加载失败'));
        box.appendChild(node('div', null, d.message || '请稍后再试'));
        els.msgList.appendChild(box);
        els.pager.hidden = true;
        return;
      }
      showBanner('');
      renderMessages(d);
    }).catch(function () {
      showBanner('读取邮件列表失败：网络出错');
    });
  }

  function doSearch() {
    S.query = String(els.searchInput.value || '').trim();
    S.page = 1;
    loadMessages();
  }

  function setFilter(value) {
    if (S.filter === value) { return; }
    S.filter = value;
    S.page = 1;
    var chips = els.filterChips.querySelectorAll('.chip');
    for (var i = 0; i < chips.length; i++) {
      var on = chips[i].getAttribute('data-filter') === value;
      chips[i].classList.toggle('on', on);
    }
    loadMessages();
  }

  function updateSelectedClass() {
    var nodes = els.msgList.querySelectorAll('.msg');
    for (var i = 0; i < nodes.length; i++) {
      var id = Number(nodes[i].getAttribute('data-id') || 0);
      nodes[i].classList.toggle('on', id === S.selectedId);
    }
  }

  function resetDetail() {
    els.detailView.hidden = true;
    els.detailEmpty.hidden = false;
    els.dFrame.hidden = true;
    els.dFrame.removeAttribute('srcdoc');
    els.dText.hidden = true;
    els.dText.textContent = '';
    els.dLoading.hidden = true;
    els.dNote.hidden = true;
    els.dNote.textContent = '';
    clear(els.dAttach);
    els.dAttach.hidden = true;
  }

  function buildSrcdoc(html, allowImages) {
    var imgSrc = allowImages ? 'data: https: http:' : 'data:';
    var csp = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; " +
      'img-src ' + imgSrc + "; media-src 'none'; frame-src 'none'; " +
      "form-action 'none'; base-uri 'none'";
    var css = 'html,body{margin:0;padding:14px 16px;background:#fff;color:#1f2937;' +
      "font-family:-apple-system,'PingFang SC','Microsoft YaHei',system-ui,sans-serif;" +
      'font-size:14px;line-height:1.7;word-break:break-word}' +
      'img{max-width:100%;height:auto}a{color:#0f766e}table{max-width:100%}' +
      'pre{white-space:pre-wrap}' +
      '.mail-img-blocked{display:inline-block;padding:1px 6px;border:1px dashed #cbd5e1;' +
      'border-radius:4px;color:#64748b;font-size:12px}';
    return '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' +
      '<base target="_blank"><style>' + css + '</style></head><body>' +
      String(html || '') + '</body></html>';
  }

  function metaLine(label, value) {
    var row = node('div');
    row.appendChild(node('b', null, label + '：'));
    row.appendChild(document.createTextNode(String(value || '')));
    return row;
  }

  function fromText(msg) {
    var name = msg.fromName || '';
    var addr = msg.fromAddr || '';
    if (name && addr && name !== addr) { return name + ' <' + addr + '>'; }
    return name || addr || msg.from || '未知发件人';
  }

  function updateDetailActions(msg) {
    els.toggleReadBtn.textContent = msg.seen ? '标为未读' : '标为已读';
    els.toggleFlagBtn.textContent = msg.flagged ? '取消星标' : '加星标';
    var showImages = msg.hasHtml && (msg.imagesBlocked > 0 || msg.imagesAllowed);
    els.imagesBtn.hidden = !showImages;
    if (showImages) {
      els.imagesBtn.textContent = msg.imagesAllowed
        ? '隐藏远程图片'
        : ('显示远程图片（' + msg.imagesBlocked + '）');
      els.imagesBtn.title = '加载外部图片可能让发件人知道你看过这封邮件';
    }
  }

  function renderAttachments(msg) {
    clear(els.dAttach);
    var list = msg.attachments || [];
    if (!list.length) {
      els.dAttach.hidden = true;
      return;
    }
    els.dAttach.hidden = false;
    els.dAttach.appendChild(node('div', 'att-title', '附件（' + list.length + '）'));
    list.forEach(function (att) {
      var a = document.createElement('a');
      a.className = 'att';
      a.href = '/mail/api/messages/' + encodeURIComponent(msg.id) +
        '/attachments/' + encodeURIComponent(att.index);
      a.download = att.name || 'attachment';
      a.appendChild(node('span', 'att-name', '⬇ ' + (att.name || '未命名附件')));
      a.appendChild(node('span', 'att-size', formatSize(att.size)));
      els.dAttach.appendChild(a);
    });
  }

  function renderDetail(msg) {
    S.detail = msg;
    els.detailEmpty.hidden = true;
    els.detailView.hidden = false;
    els.dSubject.textContent = msg.subject || '（无主题）';

    clear(els.dMeta);
    els.dMeta.appendChild(metaLine('发件人', fromText(msg)));
    if (msg.to && msg.to.length) {
      els.dMeta.appendChild(metaLine('收件人', msg.to.join('，')));
    }
    if (msg.cc && msg.cc.length) {
      els.dMeta.appendChild(metaLine('抄送', msg.cc.join('，')));
    }
    els.dMeta.appendChild(metaLine('时间', msg.sentAt || ''));
    els.dMeta.appendChild(metaLine('位置', (msg.folderName || '') +
      (msg.size ? ' · ' + formatSize(msg.size) : '')));

    updateDetailActions(msg);

    if (msg.bodyError) {
      els.dNote.textContent = msg.bodyError;
      els.dNote.hidden = false;
    } else {
      els.dNote.hidden = true;
      els.dNote.textContent = '';
    }
    renderAttachments(msg);

    els.dLoading.hidden = true;
    if (msg.hasHtml && msg.html) {
      els.dText.hidden = true;
      els.dFrame.hidden = false;
      els.dFrame.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
      els.dFrame.srcdoc = buildSrcdoc(msg.html, !!msg.imagesAllowed);
    } else {
      els.dFrame.hidden = true;
      els.dFrame.removeAttribute('srcdoc');
      els.dText.hidden = false;
      var text = msg.text || '';
      if (!text && msg.bodyStatus === 'ok') { text = '（这封邮件没有文字正文）'; }
      if (!text && msg.bodyStatus !== 'ok') { text = '（正文暂未加载）'; }
      els.dText.textContent = text;
    }
  }

  function loadDetail(id) {
    var images = S.allowImages ? '?images=1' : '';
    els.detailEmpty.hidden = true;
    els.detailView.hidden = false;
    els.dLoading.hidden = false;
    els.dFrame.hidden = true;
    els.dText.hidden = true;
    els.dNote.hidden = true;
    return api('/mail/api/messages/' + encodeURIComponent(id) + images).then(function (d) {
      if (Number(id) !== Number(S.selectedId)) { return; }
      els.dLoading.hidden = true;
      if (!d.ok) {
        showBanner(d.message || '打开邮件失败');
        resetDetail();
        toast(d.message || '打开邮件失败');
        return;
      }
      showBanner('');
      var msg = d.message;
      if (msg.imagesAllowed !== undefined) { S.allowImages = !!msg.imagesAllowed; }
      renderDetail(msg);
      if (!msg.seen) { markRead(msg.id, true, true); }
    }).catch(function () {
      if (Number(id) !== Number(S.selectedId)) { return; }
      els.dLoading.hidden = true;
      resetDetail();
      toast('打开邮件失败：网络出错');
    });
  }

  function selectMessage(id) {
    S.selectedId = Number(id);
    S.detail = null;
    S.allowImages = false;
    updateSelectedClass();
    els.app.classList.add('show-detail');
    loadDetail(S.selectedId);
  }

  function markRead(id, read, quiet) {
    return api('/mail/api/messages/' + encodeURIComponent(id) + '/read', {
      method: 'POST',
      body: { read: !!read }
    }).then(function (d) {
      if (!d.ok) {
        toast(d.message || '标记已读失败');
        return;
      }
      var seen = !!d.seen;
      if (S.detail && Number(S.detail.id) === Number(id)) {
        S.detail.seen = seen;
        updateDetailActions(S.detail);
      }
      S.items.forEach(function (it) { if (Number(it.id) === Number(id)) { it.seen = seen; } });
      updateSelectedClass();
      if (!quiet) { toast(seen ? '已标为已读' : '已标为未读'); }
      if (S.filter !== 'all') { loadMessages(); }
      loadStatus();
    });
  }

  function setFlag(id, flagged) {
    return api('/mail/api/messages/' + encodeURIComponent(id) + '/flag', {
      method: 'POST',
      body: { flagged: !!flagged }
    }).then(function (d) {
      if (!d.ok) {
        toast(d.message || '星标操作失败');
        return;
      }
      var flaggedNow = !!d.flagged;
      if (S.detail && Number(S.detail.id) === Number(id)) {
        S.detail.flagged = flaggedNow;
        updateDetailActions(S.detail);
      }
      S.items.forEach(function (it) {
        if (Number(it.id) === Number(id)) { it.flagged = flaggedNow; }
      });
      toast(flaggedNow ? '已加星标' : '已取消星标');
      if (S.filter === 'flagged') { loadMessages(); }
      else if (S.lastData) { renderMessages(S.lastData); }
    });
  }

  function deleteCurrent() {
    if (!S.detail) { return; }
    var msg = S.detail;
    var tip = msg.folder === 'Deleted Messages'
      ? '这封邮件已经在「已删除」里，删除后无法恢复，确定吗？'
      : '确定删除这封邮件吗？会移动到「已删除」。';
    if (!window.confirm(tip)) { return; }
    api('/mail/api/messages/' + encodeURIComponent(msg.id), { method: 'DELETE' }).then(function (d) {
      if (!d.ok) {
        toast(d.message || '删除失败');
        return;
      }
      toast(d.message || '已删除');
      S.selectedId = 0;
      S.detail = null;
      S.allowImages = false;
      els.app.classList.remove('show-detail');
      resetDetail();
      loadMessages();
      loadStatus();
    }).catch(function () { toast('删除失败：网络出错'); });
  }

  function toggleImages() {
    if (!S.detail) { return; }
    var next = !S.detail.imagesAllowed;
    if (next && !window.confirm('加载远程图片可能让发件人知道你看过这封邮件，确定加载吗？')) {
      return;
    }
    S.allowImages = next;
    loadDetail(S.detail.id);
  }

  function doSync() {
    if (S.syncing) { return; }
    if (S.status && !S.status.configured) {
      toast('还没有配置 QQ 邮箱，先填写 .env 里的 QQMAIL_ADDR 和 QQMAIL_AUTH_CODE');
      return;
    }
    S.syncing = true;
    els.syncBtn.disabled = true;
    els.syncBtn.textContent = '同步中…';
    api('/mail/api/sync', { method: 'POST' }).then(function (d) {
      S.syncing = false;
      els.syncBtn.textContent = '刷新';
      if (!d.ok) {
        showBanner(d.message || '同步失败');
        toast(d.message || '同步失败');
        loadStatus();
        return;
      }
      if (d.status) {
        S.status = d.status;
        renderAccount(d.status);
        renderFolders(d.status.folders || []);
        updateHint(d.status);
      }
      showBanner('');
      toast(d.message || '同步完成');
      loadMessages();
    }).catch(function () {
      S.syncing = false;
      els.syncBtn.textContent = '刷新';
      toast('同步失败：网络出错');
      loadStatus();
    });
  }

  function setComposeMsg(text) {
    if (!text) {
      els.composeMsg.hidden = true;
      els.composeMsg.textContent = '';
      return;
    }
    els.composeMsg.textContent = text;
    els.composeMsg.hidden = false;
  }

  function resetFilesInfo() {
    els.cFilesInfo.textContent = '最多 10 个，单个 ≤ 10 MB，合计 ≤ 20 MB';
  }

  function updateFilesInfo() {
    var files = els.cFiles.files || [];
    if (!files.length) { resetFilesInfo(); return; }
    var total = 0;
    var parts = [];
    for (var i = 0; i < files.length; i++) {
      total += files[i].size || 0;
      if (i < 3) { parts.push(files[i].name + '（' + formatSize(files[i].size) + '）'); }
    }
    var text = '已选 ' + files.length + ' 个附件，共 ' + formatSize(total) + '：' +
      parts.join('，') + (files.length > 3 ? ' 等' : '');
    els.cFilesInfo.textContent = text;
  }

  function openCompose(opts) {
    opts = opts || {};
    if (!S.status || !S.status.configured) {
      toast('还没有配置 QQ 邮箱，先填写 .env 里的 QQMAIL_ADDR 和 QQMAIL_AUTH_CODE');
      return;
    }
    if (S.sending) { return; }
    els.composeTitle.textContent = opts.title || '写邮件';
    els.cTo.value = opts.to || '';
    els.cCc.value = '';
    els.cBcc.value = '';
    els.cSubject.value = opts.subject || '';
    els.cBody.value = opts.body || '';
    els.cFiles.value = '';
    resetFilesInfo();
    setComposeMsg('');
    els.composeMask.hidden = false;
    if (opts.focus === 'body') {
      els.cBody.focus();
      els.cBody.setSelectionRange(0, 0);
    } else {
      els.cTo.focus();
    }
  }

  function closeCompose() {
    if (S.sending) { return; }
    els.composeMask.hidden = true;
    setComposeMsg('');
  }

  function quoteBody(msg) {
    var lines = ['', '', '------------------ 原始邮件 ------------------'];
    lines.push('发件人：' + fromText(msg));
    lines.push('时间：' + (msg.sentAt || ''));
    lines.push('主题：' + (msg.subject || ''));
    if (msg.to && msg.to.length) { lines.push('收件人：' + msg.to.join('，')); }
    var atts = msg.attachments || [];
    if (atts.length) {
      lines.push('附件：' + atts.map(function (a) {
        return (a.name || '未命名附件') + '（' + formatSize(a.size) + '）';
      }).join('；'));
    }
    lines.push('');
    lines.push(msg.text || '');
    return lines.join('\n');
  }

  function prefixedSubject(subject, prefix, re) {
    var s = String(subject || '').trim();
    if (s === '（无主题）') { s = ''; }
    if (re.test(s)) { return s; }
    return (prefix + ' ' + s).trim();
  }

  function replyCurrent() {
    if (!S.detail) { return; }
    var msg = S.detail;
    openCompose({
      title: '回复邮件',
      to: msg.fromAddr || '',
      subject: prefixedSubject(msg.subject, 'Re:', /^(re|回复)\s*[:：]/i),
      body: quoteBody(msg),
      focus: 'body'
    });
  }

  function forwardCurrent() {
    if (!S.detail) { return; }
    var msg = S.detail;
    openCompose({
      title: '转发邮件',
      subject: prefixedSubject(msg.subject, 'Fwd:', /^(fwd?|转发)\s*[:：]/i),
      body: quoteBody(msg)
    });
  }

  function refreshAfterSend() {
    setTimeout(function () {
      api('/mail/api/sync', { method: 'POST' }).then(function (d) {
        if (d && d.ok && d.status) {
          S.status = d.status;
          renderAccount(d.status);
          renderFolders(d.status.folders || []);
          updateHint(d.status);
        }
        loadMessages();
      }).catch(function () { loadMessages(); });
    }, 1200);
  }

  function sendCompose() {
    if (S.sending) { return; }
    var to = String(els.cTo.value || '').trim();
    var cc = String(els.cCc.value || '').trim();
    var bcc = String(els.cBcc.value || '').trim();
    var subject = String(els.cSubject.value || '').trim();
    var body = String(els.cBody.value || '');
    if (!to && !cc && !bcc) {
      setComposeMsg('至少填写一个收件人。');
      els.cTo.focus();
      return;
    }
    var files = els.cFiles.files || [];
    var fd = new FormData();
    fd.append('to', to);
    fd.append('cc', cc);
    fd.append('bcc', bcc);
    fd.append('subject', subject);
    fd.append('body', body);
    for (var i = 0; i < files.length; i++) {
      fd.append('attachments', files[i], files[i].name);
    }
    S.sending = true;
    els.composeSend.disabled = true;
    els.composeSend.textContent = '发送中…';
    setComposeMsg('');
    api('/mail/api/send', { method: 'POST', body: fd }).then(function (d) {
      S.sending = false;
      els.composeSend.disabled = false;
      els.composeSend.textContent = '发送';
      if (!d.ok) {
        var msg = d.message || '发送失败';
        setComposeMsg(msg);
        toast(msg);
        return;
      }
      els.composeMask.hidden = true;
      setComposeMsg('');
      toast(d.message || '邮件已发送');
      refreshAfterSend();
    }).catch(function () {
      S.sending = false;
      els.composeSend.disabled = false;
      els.composeSend.textContent = '发送';
      var msg = '发送失败：网络出错';
      setComposeMsg(msg);
      toast(msg);
    });
  }

  function bind() {
    els.syncBtn.addEventListener('click', doSync);
    els.composeBtn.addEventListener('click', function () { openCompose({ title: '写邮件' }); });
    els.composeClose.addEventListener('click', closeCompose);
    els.composeCancel.addEventListener('click', closeCompose);
    els.composeSend.addEventListener('click', sendCompose);
    els.replyBtn.addEventListener('click', replyCurrent);
    els.forwardBtn.addEventListener('click', forwardCurrent);
    els.cFiles.addEventListener('change', updateFilesInfo);
    els.composeMask.addEventListener('click', function (e) {
      if (e.target === els.composeMask) { closeCompose(); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !els.composeMask.hidden) { closeCompose(); }
    });
    els.searchBtn.addEventListener('click', doSearch);
    els.searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        doSearch();
      }
    });
    els.filterChips.addEventListener('click', function (e) {
      var target = e.target;
      if (!target || !target.getAttribute) { return; }
      var value = target.getAttribute('data-filter');
      if (value) { setFilter(value); }
    });
    els.prevBtn.addEventListener('click', function () {
      if (S.page > 1) { S.page -= 1; loadMessages(); }
    });
    els.nextBtn.addEventListener('click', function () {
      if (S.page < S.pages) { S.page += 1; loadMessages(); }
    });
    els.toggleReadBtn.addEventListener('click', function () {
      if (!S.detail) { return; }
      markRead(S.detail.id, !S.detail.seen, false);
    });
    els.toggleFlagBtn.addEventListener('click', function () {
      if (!S.detail) { return; }
      setFlag(S.detail.id, !S.detail.flagged);
    });
    els.deleteBtn.addEventListener('click', deleteCurrent);
    els.imagesBtn.addEventListener('click', toggleImages);
    els.detailBack.addEventListener('click', function () {
      els.app.classList.remove('show-detail');
    });
  }

  function init() {
    bind();
    loadStatus().then(function () {
      loadMessages();
      if (S.status && S.status.configured && S.status.total === 0) {
        doSync();
      }
    });
  }

  init();
})();
