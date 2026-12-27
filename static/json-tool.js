/* JSON 小工具：解析 / 格式化 / 着色 / 折叠视图 / 压缩转义 / Unicode 互转 /
 * JSON↔XML / 生成实体 / JSON 对比。全部在浏览器本地完成，不上传、不落库。
 * 纯逻辑部分挂在 window.TBJsonCore 上（Node 下也可以用 require 拿到）方便测试。
 */
(function (global) {
  'use strict';

  /* ======================================================================
   * 一、核心逻辑（无 DOM 依赖）
   * ==================================================================== */

  function posToLineCol(text, pos) {
    var s = String(text || '');
    if (typeof pos !== 'number' || pos < 0) { pos = 0; }
    if (pos > s.length) { pos = s.length; }
    var line = 1;
    var last = 0;
    for (var i = 0; i < pos; i++) {
      if (s.charCodeAt(i) === 10) { line++; last = i + 1; }
    }
    return { line: line, col: pos - last + 1 };
  }

  function _lthrow(pos, message) {
    throw { __json: true, pos: pos, message: message };
  }

  // 手写一个宽松的 JSON 扫描器，只在 JSON.parse 失败后调用，用来给出中文原因 + 行列号
  function locateError(text) {
    var s = String(text == null ? '' : text);
    var n = s.length;
    var i = 0;

    function eof() { return i >= n; }
    function ws() {
      while (i < n) {
        var c = s.charCodeAt(i);
        if (c === 32 || c === 9 || c === 10 || c === 13) { i++; } else { break; }
      }
    }
    function str() {
      var start = i;
      i++;
      while (i < n) {
        var c = s.charAt(i);
        if (c === '"') { i++; return; }
        if (c === '\\') {
          if (i + 1 >= n) { _lthrow(i, '字符串里的转义没有写完'); }
          var e = s.charAt(i + 1);
          if (e === 'u') {
            var hex = s.substr(i + 2, 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) { _lthrow(i, '\\u 后面需要 4 位十六进制数字'); }
            i += 6;
          } else if ('"\\/bfnrt'.indexOf(e) >= 0) {
            i += 2;
          } else {
            _lthrow(i, '无效的转义：\\' + e);
          }
          continue;
        }
        var code = s.charCodeAt(i);
        if (code === 10 || code === 13) { _lthrow(i, '字符串里不能直接换行，需要写成 \\n'); }
        if (code < 0x20) { _lthrow(i, '字符串里有未转义的控制字符，需要写成 \\u 形式'); }
        i++;
      }
      _lthrow(start, '字符串缺少结束的双引号');
    }
    function num() {
      var start = i;
      if (s.charAt(i) === '-') { i++; }
      if (i >= n) { _lthrow(start, '数字不完整'); }
      var c = s.charAt(i);
      if (c === '0') {
        i++;
        var d = s.charAt(i);
        if (d >= '0' && d <= '9') { _lthrow(start, '数字不能以 0 开头（如 012）'); }
      } else if (c >= '1' && c <= '9') {
        while (i < n && s.charAt(i) >= '0' && s.charAt(i) <= '9') { i++; }
      } else {
        _lthrow(start, '无效的数字');
      }
      if (s.charAt(i) === '.') {
        i++;
        if (!(s.charAt(i) >= '0' && s.charAt(i) <= '9')) { _lthrow(i, '小数点后面缺少数字'); }
        while (i < n && s.charAt(i) >= '0' && s.charAt(i) <= '9') { i++; }
      }
      if (s.charAt(i) === 'e' || s.charAt(i) === 'E') {
        i++;
        if (s.charAt(i) === '+' || s.charAt(i) === '-') { i++; }
        if (!(s.charAt(i) >= '0' && s.charAt(i) <= '9')) { _lthrow(i, '指数部分缺少数字'); }
        while (i < n && s.charAt(i) >= '0' && s.charAt(i) <= '9') { i++; }
      }
      var nx = s.charAt(i);
      if (nx && /[A-Za-z_]/.test(nx)) { _lthrow(i, '无效的数字：后面多了字符 ' + JSON.stringify(nx)); }
    }
    function obj() {
      i++;
      ws();
      if (s.charAt(i) === '}') { i++; return; }
      while (true) {
        ws();
        if (eof()) { _lthrow(i, '对象没有结束：缺少 }'); }
        var c = s.charAt(i);
        if (c === '}') { _lthrow(i, '对象末尾多了一个逗号'); }
        if (c === ']') { _lthrow(i, '对象里出现了错误的 ]，应该是 }'); }
        if (c !== '"') {
          if (c === "'") { _lthrow(i, '键名要用双引号，不能用单引号'); }
          _lthrow(i, '对象的键名必须用双引号，例如 "name": 值');
        }
        str();
        ws();
        if (s.charAt(i) !== ':') { _lthrow(i, '键名后面缺少冒号 :'); }
        i++;
        val();
        ws();
        c = s.charAt(i);
        if (c === ',') {
          i++;
          ws();
          if (s.charAt(i) === '}') { _lthrow(i, '对象末尾多了一个逗号'); }
          continue;
        }
        if (c === '}') { i++; return; }
        if (eof()) { _lthrow(i, '对象没有结束：缺少 }'); }
        _lthrow(i, '这里缺少逗号或右花括号 }');
      }
    }
    function arr() {
      i++;
      ws();
      if (s.charAt(i) === ']') { i++; return; }
      while (true) {
        ws();
        if (eof()) { _lthrow(i, '数组没有结束：缺少 ]'); }
        var c = s.charAt(i);
        if (c === ']') { _lthrow(i, '数组末尾多了一个逗号'); }
        if (c === '}') { _lthrow(i, '数组里出现了错误的 }，应该是 ]'); }
        val();
        ws();
        c = s.charAt(i);
        if (c === ',') {
          i++;
          ws();
          if (s.charAt(i) === ']') { _lthrow(i, '数组末尾多了一个逗号'); }
          continue;
        }
        if (c === ']') { i++; return; }
        if (eof()) { _lthrow(i, '数组没有结束：缺少 ]'); }
        _lthrow(i, '这里缺少逗号或右方括号 ]');
      }
    }
    function val() {
      ws();
      if (eof()) { _lthrow(i, '意外的结束：这里还需要一个值'); }
      var c = s.charAt(i);
      if (c === '{') { obj(); return; }
      if (c === '[') { arr(); return; }
      if (c === '"') { str(); return; }
      if (c === "'") { _lthrow(i, 'JSON 的字符串要用双引号，不能用单引号'); }
      if (c === '-' || (c >= '0' && c <= '9')) { num(); return; }
      if (s.substr(i, 4) === 'true') { i += 4; return; }
      if (s.substr(i, 5) === 'false') { i += 5; return; }
      if (s.substr(i, 4) === 'null') { i += 4; return; }
      if (s.substr(i, 9) === 'undefined') { _lthrow(i, 'JSON 不支持 undefined，请改用 null'); }
      if (s.substr(i, 3) === 'NaN' || s.substr(i, 8) === 'Infinity' || s.substr(i, 9) === '-Infinity') {
        _lthrow(i, 'JSON 不支持 NaN / Infinity');
      }
      if (s.substr(i, 2) === '/*' || s.substr(i, 2) === '//') { _lthrow(i, 'JSON 不支持注释'); }
      if (c === '/') { _lthrow(i, 'JSON 不支持注释或正则，字符串要用双引号'); }
      _lthrow(i, '这里应该是一个值（对象、数组、字符串、数字、true/false/null），却遇到了 ' + JSON.stringify(c));
    }

    try {
      ws();
      if (eof()) { _lthrow(0, '内容为空，请先粘贴 JSON'); }
      val();
      ws();
      if (!eof()) {
        var c2 = s.charAt(i);
        if (c2 === ',' || c2 === '}' || c2 === ']') {
          _lthrow(i, 'JSON 值已经结束，后面多了 ' + c2);
        }
        _lthrow(i, 'JSON 值已经结束，后面还有多余内容');
      }
      return null;
    } catch (err) {
      if (err && err.__json) {
        var lc = posToLineCol(s, err.pos);
        return { line: lc.line, col: lc.col, pos: err.pos, message: err.message };
      }
      return null;
    }
  }

  function parseDetailed(raw) {
    var orig = String(raw == null ? '' : raw);
    var bom = 0;
    if (orig.charCodeAt(0) === 0xFEFF) { bom = 1; }
    var text = bom ? orig.slice(1) : orig;
    if (!text.trim()) {
      return { ok: false, error: { line: 1, col: 1, pos: bom, message: '内容为空，请先粘贴 JSON' } };
    }
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch (e) {
      var found = locateError(text);
      if (!found) {
        var msg = String((e && e.message) || 'JSON 语法错误');
        var mPos = /position (\d+)/i.exec(msg);
        var pos = mPos ? Math.min(parseInt(mPos[1], 10), text.length) : 0;
        var mLine = /line (\d+) column (\d+)/i.exec(msg);
        var lc = posToLineCol(text, pos);
        found = {
          line: mLine ? parseInt(mLine[1], 10) : lc.line,
          col: mLine ? parseInt(mLine[2], 10) : lc.col,
          pos: pos,
          message: msg
        };
      }
      found.pos += bom;
      return { ok: false, error: found };
    }
  }

  function normalizeIndent(indent) {
    if (indent === 'tab' || indent === '\t') { return '\t'; }
    var n = parseInt(indent, 10);
    if (!isFinite(n)) { n = 2; }
    n = Math.max(1, Math.min(10, n));
    return n;
  }

  function formatJson(value, indent) {
    return JSON.stringify(value, null, normalizeIndent(indent));
  }

  function minify(value) {
    return JSON.stringify(value);
  }

  function jsonStats(value) {
    var stats = { keys: 0, arrays: 0, leaves: 0, depth: 0 };
    function walk(v, depth) {
      if (depth > stats.depth) { stats.depth = depth; }
      if (v === null) { stats.leaves++; return; }
      if (Array.isArray(v)) {
        stats.arrays++;
        if (!v.length) { stats.leaves++; }
        for (var i = 0; i < v.length; i++) { walk(v[i], depth + 1); }
        return;
      }
      if (typeof v === 'object') {
        var ks = Object.keys(v);
        stats.keys += ks.length;
        if (!ks.length) { stats.leaves++; }
        for (var j = 0; j < ks.length; j++) { walk(v[ks[j]], depth + 1); }
        return;
      }
      stats.leaves++;
    }
    walk(value, 1);
    return stats;
  }

  function highlightTokens(text) {
    var s = String(text == null ? '' : text);
    var out = [];
    var i = 0;
    var n = s.length;
    var buf = '';
    function flushBuf() {
      if (buf) { out.push({ type: 'ws', text: buf }); buf = ''; }
    }
    function push(type, t) { flushBuf(); out.push({ type: type, text: t }); }
    while (i < n) {
      var c = s.charAt(i);
      if (c === '"') {
        var start = i;
        i++;
        while (i < n) {
          var ch = s.charAt(i);
          if (ch === '\\') { i += 2; continue; }
          if (ch === '"') { i++; break; }
          i++;
        }
        var lit = s.slice(start, i);
        var j = i;
        while (j < n && /[ \t\r\n]/.test(s.charAt(j))) { j++; }
        if (s.charAt(j) === ':') { push('key', lit); } else { push('str', lit); }
        continue;
      }
      if ((c >= '0' && c <= '9') || (c === '-' && /[0-9]/.test(s.charAt(i + 1) || ''))) {
        var st = i;
        i++;
        while (i < n && /[0-9eE+\-.]/.test(s.charAt(i))) { i++; }
        push('num', s.slice(st, i));
        continue;
      }
      if (s.substr(i, 4) === 'true' || s.substr(i, 5) === 'false') {
        var lt = s.substr(i, 4) === 'true' ? 'true' : 'false';
        push('bool', lt);
        i += lt.length;
        continue;
      }
      if (s.substr(i, 4) === 'null') { push('null', 'null'); i += 4; continue; }
      if (c === '{' || c === '}' || c === '[' || c === ']' || c === ':' || c === ',') {
        push('punc', c);
        i++;
        continue;
      }
      buf += c;
      i++;
    }
    flushBuf();
    return out;
  }

  function escapeText(text) {
    return String(text == null ? '' : text)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\t/g, '\\t');
  }

  function unescapeText(text) {
    var s = String(text == null ? '' : text);
    var t = s.trim();
    if (t.length >= 2 && t.charAt(0) === '"' && t.charAt(t.length - 1) === '"') {
      try {
        var v = JSON.parse(t);
        if (typeof v === 'string') { return v; }
      } catch (e) { /* 不是合法 JSON 字符串，走逐段替换 */ }
    }
    return s.replace(/\\(u[0-9a-fA-F]{4}|["\\\/bfnrt])/g, function (m, g) {
      if (g.charAt(0) === 'u') { return String.fromCharCode(parseInt(g.slice(1), 16)); }
      switch (g) {
        case '"': return '"';
        case '\\': return '\\';
        case '/': return '/';
        case 'b': return '\b';
        case 'f': return '\f';
        case 'n': return '\n';
        case 'r': return '\r';
        case 't': return '\t';
        default: return m;
      }
    });
  }

  function zhToUnicode(text) {
    var s = String(text == null ? '' : text);
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code > 127) {
        var h = code.toString(16);
        while (h.length < 4) { h = '0' + h; }
        out += '\\u' + h;
      } else {
        out += s.charAt(i);
      }
    }
    return out;
  }

  function unicodeToZh(text) {
    return String(text == null ? '' : text).replace(/\\u([0-9a-fA-F]{4})/g, function (m, g) {
      return String.fromCharCode(parseInt(g, 16));
    });
  }

  /* ---------------------------- XML ---------------------------- */

  function escapeXml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function unescapeXml(text) {
    return String(text == null ? '' : text).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, function (m, g) {
      if (g === 'amp') { return '&'; }
      if (g === 'lt') { return '<'; }
      if (g === 'gt') { return '>'; }
      if (g === 'quot') { return '"'; }
      if (g === 'apos') { return "'"; }
      if (g.charAt(0) === '#') {
        var code = (g.charAt(1) === 'x' || g.charAt(1) === 'X')
          ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
        if (isFinite(code) && code >= 0 && code <= 0x10FFFF) {
          try {
            if (typeof String.fromCodePoint === 'function' && String.fromCodePoint) {
              return String.fromCodePoint(code);
            }
            return String.fromCharCode(code);
          } catch (e) { return m; }
        }
      }
      return m;
    });
  }

  // 把任意键名转成安全的 XML 标签名（不合法的字符换成下划线）
  function xmlName(key) {
    var s = String(key == null ? '' : key);
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      var code = s.charCodeAt(i);
      var ok = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) ||
        ch === '_' || ch === '-' || ch === '.' || code >= 0xC0;
      out += ok ? ch : '_';
    }
    if (!out) { out = 'item'; }
    var fc = out.charCodeAt(0);
    var startOk = (fc >= 65 && fc <= 90) || (fc >= 97 && fc <= 122) || out.charAt(0) === '_' || fc >= 0xC0;
    if (!startOk) { out = '_' + out; }
    return out;
  }

  function jsonToXml(value, rootName) {
    var renamed = 0;
    var rawRoot = String(rootName == null ? '' : rootName).trim();
    if (!rawRoot) { rawRoot = 'root'; }
    var root = xmlName(rawRoot);
    var lines = ['<?xml version="1.0" encoding="UTF-8"?>'];

    function pad(d) {
      var p = '';
      for (var i = 0; i < d; i++) { p += '  '; }
      return p;
    }
    function nameOf(key) {
      var k = String(key);
      var safe = xmlName(k);
      if (safe !== k) { renamed++; }
      return safe;
    }
    function emit(name, val, depth) {
      var ind = pad(depth);
      if (val === null || val === undefined) {
        lines.push(ind + '<' + name + '/>');
        return;
      }
      if (Array.isArray(val)) {
        if (!val.length) { lines.push(ind + '<' + name + '/>'); return; }
        for (var i = 0; i < val.length; i++) { emit(name, val[i], depth); }
        return;
      }
      if (typeof val === 'object') {
        var ks = Object.keys(val);
        if (!ks.length) { lines.push(ind + '<' + name + '/>'); return; }
        lines.push(ind + '<' + name + '>');
        for (var j = 0; j < ks.length; j++) { emit(nameOf(ks[j]), val[ks[j]], depth + 1); }
        lines.push(ind + '</' + name + '>');
        return;
      }
      var text = typeof val === 'string' ? val : String(val);
      if (text === '') { lines.push(ind + '<' + name + '/>'); return; }
      lines.push(ind + '<' + name + '>' + escapeXml(text) + '</' + name + '>');
    }

    if (Array.isArray(value)) {
      if (!value.length) {
        lines.push('<' + root + '/>');
      } else {
        lines.push('<' + root + '>');
        for (var a = 0; a < value.length; a++) { emit('item', value[a], 1); }
        lines.push('</' + root + '>');
      }
    } else {
      // 对象 / 原始值都按根节点输出
      emit(root, value, 0);
    }
    return { ok: true, xml: lines.join('\n'), renamed: renamed, root: root };
  }

  function setKey(obj, key, val) {
    if (key === '__proto__') {
      Object.defineProperty(obj, key, { value: val, enumerable: true, writable: true, configurable: true });
    } else {
      obj[key] = val;
    }
  }

  function xmlToJson(raw) {
    var orig = String(raw == null ? '' : raw);
    var bom = 0;
    var s = orig;
    if (s.charCodeAt(0) === 0xFEFF) { bom = 1; s = s.slice(1); }
    var n = s.length;
    var i = 0;

    function xerr(pos, message) { throw { __xml: true, pos: pos, message: message }; }
    function skipWs() { while (i < n && /\s/.test(s.charAt(i))) { i++; } }
    function startsWith(t) { return s.substr(i, t.length) === t; }
    function readName() {
      var st = i;
      while (i < n) {
        var ch = s.charAt(i);
        if (/\s/.test(ch) || ch === '/' || ch === '>' || ch === '=' || ch === '<') { break; }
        if (ch === '?' && i === st) { break; }
        i++;
      }
      return s.slice(st, i);
    }

    try {
      if (!s.replace(/^\s+|\s+$/g, '')) {
        return { ok: false, error: { line: 1, col: 1, pos: bom, message: '内容为空，请先粘贴 XML' } };
      }
      var stack = [];
      var rootNode = null;
      var rootClosed = false;
      function top() { return stack[stack.length - 1]; }

      while (i < n) {
        if (s.charAt(i) === '<') {
          if (startsWith('<!--')) {
            var endC = s.indexOf('-->', i + 4);
            if (endC < 0) { xerr(i, 'XML 注释没有结束（缺少 -->）'); }
            i = endC + 3;
          } else if (startsWith('<![CDATA[')) {
            var endD = s.indexOf(']]>', i + 9);
            if (endD < 0) { xerr(i, 'CDATA 段没有结束（缺少 ]]>）'); }
            if (!top()) { xerr(i, 'CDATA 不能出现在根元素之外'); }
            top().text += s.slice(i + 9, endD);
            i = endD + 3;
          } else if (startsWith('<?')) {
            var endP = s.indexOf('?>', i + 2);
            if (endP < 0) { xerr(i, '处理指令没有结束（缺少 ?>）'); }
            i = endP + 2;
          } else if (startsWith('<!DOCTYPE') || startsWith('<!doctype')) {
            var j = i + 9;
            var depthB = 0;
            while (j < n) {
              var cj = s.charAt(j);
              if (cj === '[') { depthB++; } else if (cj === ']') { if (depthB > 0) { depthB--; } } else if (cj === '>' && depthB === 0) { break; }
              j++;
            }
            if (j >= n) { xerr(i, 'DOCTYPE 声明没有结束'); }
            i = j + 1;
          } else if (startsWith('</')) {
            var closeStart = i;
            i += 2;
            var cn = readName();
            if (!cn) { xerr(closeStart, '结束标签缺少名字'); }
            skipWs();
            if (s.charAt(i) !== '>') { xerr(i, '结束标签 ' + cn + ' 缺少 >'); }
            i++;
            if (!top()) { xerr(closeStart, '多余的结束标签 </' + cn + '>'); }
            if (top().name !== cn) {
              xerr(closeStart, '结束标签 </' + cn + '> 与开始标签 <' + top().name + '> 不匹配');
            }
            var done = stack.pop();
            if (!stack.length) { rootClosed = true; rootNode = done; } else { top().children.push(done); }
          } else {
            var tagStart = i;
            if (rootClosed) { xerr(i, '根元素已经结束，不能再有第二个根元素'); }
            i++;
            var name = readName();
            if (!name) { xerr(tagStart, '标签缺少名字'); }
            var node = { name: name, attrs: {}, children: [], text: '' };
            var selfClose = false;
            while (true) {
              skipWs();
              if (i >= n) { xerr(tagStart, '标签 <' + name + '> 没有结束（缺少 >）'); }
              var cc = s.charAt(i);
              if (cc === '>') { i++; break; }
              if (cc === '/') {
                if (s.charAt(i + 1) === '>') { i += 2; selfClose = true; break; }
                xerr(i, '标签里出现了多余的 /');
              }
              var aStart = i;
              var an = readName();
              if (!an) { xerr(i, '属性名无效'); }
              skipWs();
              if (s.charAt(i) !== '=') { xerr(i, '属性 ' + an + ' 后面缺少 ='); }
              i++;
              skipWs();
              var q = s.charAt(i);
              if (q !== '"' && q !== "'") { xerr(i, '属性 ' + an + ' 的值需要用引号包起来'); }
              i++;
              var vEnd = s.indexOf(q, i);
              if (vEnd < 0) { xerr(i - 1, '属性 ' + an + ' 的值缺少结束引号'); }
              var aval = s.slice(i, vEnd);
              i = vEnd + 1;
              if (Object.prototype.hasOwnProperty.call(node.attrs, an)) { xerr(aStart, '属性 ' + an + ' 重复出现'); }
              node.attrs[an] = unescapeXml(aval);
            }
            if (selfClose) {
              if (!stack.length) { rootNode = node; rootClosed = true; } else { top().children.push(node); }
            } else {
              stack.push(node);
            }
          }
        } else {
          var nextLt = s.indexOf('<', i);
          if (nextLt < 0) { nextLt = n; }
          var txt = s.slice(i, nextLt);
          if (top()) {
            top().text += unescapeXml(txt);
          } else if (!/^\s*$/.test(txt)) {
            xerr(i, '根元素之外不能有文本内容');
          }
          i = nextLt;
        }
      }
      if (stack.length) { xerr(n, '元素 <' + top().name + '> 没有闭合'); }
      if (!rootNode) {
        return { ok: false, error: { line: 1, col: 1, pos: 0, message: '内容里没有找到 XML 元素' } };
      }

      function nodeValue(node) {
        var attrKeys = Object.keys(node.attrs);
        var text = node.text.trim();
        if (!node.children.length) {
          if (!attrKeys.length) { return text === '' ? null : text; }
          var leafObj = {};
          for (var a = 0; a < attrKeys.length; a++) { setKey(leafObj, '@' + attrKeys[a], node.attrs[attrKeys[a]]); }
          if (text !== '') { setKey(leafObj, '#text', text); }
          return leafObj;
        }
        var out = {};
        for (var k = 0; k < attrKeys.length; k++) { setKey(out, '@' + attrKeys[k], node.attrs[attrKeys[k]]); }
        if (text !== '') { setKey(out, '#text', text); }
        for (var c = 0; c < node.children.length; c++) {
          var ch = node.children[c];
          var cv = nodeValue(ch);
          if (Object.prototype.hasOwnProperty.call(out, ch.name)) {
            if (Array.isArray(out[ch.name])) { out[ch.name].push(cv); } else { out[ch.name] = [out[ch.name], cv]; }
          } else {
            setKey(out, ch.name, cv);
          }
        }
        return out;
      }

      var wrapper = {};
      setKey(wrapper, rootNode.name, nodeValue(rootNode));
      return { ok: true, value: wrapper };
    } catch (e) {
      if (e && e.__xml) {
        var lc = posToLineCol(s, e.pos);
        return { ok: false, error: { line: lc.line, col: lc.col, pos: e.pos + bom, message: e.message } };
      }
      return { ok: false, error: { line: 1, col: 1, pos: 0, message: 'XML 解析失败：' + String((e && e.message) || e) } };
    }
  }

  /* ------------------------- 生成实体类 ------------------------- */

  var MAX_ENTITY_CLASSES = 200;
  var JAVA_KEYWORDS = {
    'abstract': 1, 'assert': 1, 'boolean': 1, 'break': 1, 'byte': 1, 'case': 1, 'catch': 1, 'char': 1,
    'class': 1, 'const': 1, 'continue': 1, 'default': 1, 'do': 1, 'double': 1, 'else': 1, 'enum': 1,
    'extends': 1, 'final': 1, 'finally': 1, 'float': 1, 'for': 1, 'goto': 1, 'if': 1, 'implements': 1,
    'import': 1, 'instanceof': 1, 'int': 1, 'interface': 1, 'long': 1, 'native': 1, 'new': 1, 'package': 1,
    'private': 1, 'protected': 1, 'public': 1, 'return': 1, 'short': 1, 'static': 1, 'strictfp': 1,
    'super': 1, 'switch': 1, 'synchronized': 1, 'this': 1, 'throw': 1, 'throws': 1, 'transient': 1,
    'try': 1, 'void': 1, 'volatile': 1, 'while': 1, 'true': 1, 'false': 1, 'null': 1
  };
  var PY_KEYWORDS = {
    'False': 1, 'None': 1, 'True': 1, 'and': 1, 'as': 1, 'assert': 1, 'async': 1, 'await': 1, 'break': 1,
    'class': 1, 'continue': 1, 'def': 1, 'del': 1, 'elif': 1, 'else': 1, 'except': 1, 'finally': 1,
    'for': 1, 'from': 1, 'global': 1, 'if': 1, 'import': 1, 'in': 1, 'is': 1, 'lambda': 1, 'nonlocal': 1,
    'not': 1, 'or': 1, 'pass': 1, 'raise': 1, 'return': 1, 'try': 1, 'while': 1, 'with': 1, 'yield': 1
  };

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function splitWords(name) {
    return String(name == null ? '' : name).split(/[^0-9A-Za-z\u00C0-\uFFFF]+/);
  }

  function toPascal(name) {
    var parts = splitWords(name);
    var out = '';
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p) { continue; }
      out += p.charAt(0).toUpperCase() + p.slice(1);
    }
    if (!out) { out = 'Item'; }
    if (/^[0-9]/.test(out)) { out = '_' + out; }
    return out;
  }

  function toCamel(name) {
    var parts = splitWords(name);
    var out = '';
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p) { continue; }
      if (!out) {
        if (p.length > 1 && /^[A-Z0-9]+$/.test(p)) { out = p.toLowerCase(); } else { out = p.charAt(0).toLowerCase() + p.slice(1); }
      } else {
        out += p.charAt(0).toUpperCase() + p.slice(1);
      }
    }
    if (!out) { out = 'field'; }
    if (/^[0-9]/.test(out)) { out = '_' + out; }
    return out;
  }

  var IRREGULAR_PLURALS = {
    children: 'child', people: 'person', men: 'man', women: 'woman', mice: 'mouse',
    geese: 'goose', feet: 'foot', teeth: 'tooth', oxen: 'ox', indices: 'index',
    matrices: 'matrix', analyses: 'analysis', vertices: 'vertex'
  };

  function singularize(word) {
    var w = String(word || '');
    var low = w.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(IRREGULAR_PLURALS, low)) {
      var rep = IRREGULAR_PLURALS[low];
      return (w.charAt(0) === w.charAt(0).toUpperCase()) ? rep.charAt(0).toUpperCase() + rep.slice(1) : rep;
    }
    if (w.length > 3 && /ies$/i.test(w)) { return w.slice(0, -3) + 'y'; }
    if (w.length > 3 && /(ses|xes|zes|ches|shes)$/i.test(w)) { return w.slice(0, -2); }
    if (w.length > 2 && /[^s]s$/i.test(w) && !/(ss|us|is)$/i.test(w)) { return w.slice(0, -1); }
    return w;
  }

  function inferSchema(rootName, rootValue) {
    var classes = [];
    var usedClassNames = {};
    var limited = false;

    function allocClass(hint) {
      if (classes.length >= MAX_ENTITY_CLASSES) { limited = true; return null; }
      var base = toPascal(hint || 'Item');
      var name = base;
      var k = 2;
      while (usedClassNames[name.toLowerCase()]) { name = base + k; k++; }
      usedClassNames[name.toLowerCase()] = true;
      var cls = { name: name, fields: [] };
      classes.push(cls);
      return cls;
    }

    function inferClass(samples, hint) {
      var cls = allocClass(hint);
      if (!cls) { return null; }
      var order = [];
      var seen = {};
      var fieldSamples = {};
      for (var i = 0; i < samples.length; i++) {
        var obj = samples[i];
        var ks = Object.keys(obj);
        for (var j = 0; j < ks.length; j++) {
          var k = ks[j];
          if (!Object.prototype.hasOwnProperty.call(seen, k)) {
            seen[k] = true;
            order.push(k);
            fieldSamples[k] = [];
          }
          fieldSamples[k].push(obj[k]);
        }
      }
      var fields = [];
      for (var m = 0; m < order.length; m++) {
        var key = order[m];
        var list = fieldSamples[key];
        var t = infer(list, toPascal(key));
        fields.push({
          key: key,
          type: t,
          optional: list.length < samples.length,
          nullable: !!t.nullable
        });
      }
      cls.fields = fields;
      return cls.name;
    }

    function infer(samples, hint) {
      var nonNull = [];
      var sawNull = false;
      for (var i = 0; i < samples.length; i++) {
        if (samples[i] === null || samples[i] === undefined) { sawNull = true; } else { nonNull.push(samples[i]); }
      }
      if (!nonNull.length) { return { kind: 'any', nullable: true }; }
      var kinds = {};
      var intOnly = true;
      for (var j = 0; j < nonNull.length; j++) {
        var v = nonNull[j];
        var t = typeof v;
        if (t === 'number') {
          kinds.number = true;
          if (!(isFinite(v) && Math.floor(v) === v && Math.abs(v) <= 9007199254740991)) { intOnly = false; }
        } else if (t === 'string') {
          kinds.string = true;
        } else if (t === 'boolean') {
          kinds.boolean = true;
        } else if (Array.isArray(v)) {
          kinds.array = true;
        } else {
          kinds.object = true;
        }
      }
      var kindList = Object.keys(kinds);
      if (kindList.length > 1) { return { kind: 'any', nullable: sawNull }; }
      var kind = kindList[0];
      if (kind === 'number') { return { kind: intOnly ? 'int' : 'float', nullable: sawNull }; }
      if (kind === 'string') { return { kind: 'string', nullable: sawNull }; }
      if (kind === 'boolean') { return { kind: 'bool', nullable: sawNull }; }
      if (kind === 'array') {
        var elems = [];
        for (var a = 0; a < nonNull.length; a++) {
          var arr = nonNull[a];
          for (var b = 0; b < arr.length; b++) { elems.push(arr[b]); }
        }
        if (!elems.length) { return { kind: 'array', item: { kind: 'any', nullable: false }, nullable: sawNull }; }
        var itemHint = singularize(toPascal(hint || 'Item'));
        return { kind: 'array', item: infer(elems, itemHint), nullable: sawNull };
      }
      var className = inferClass(nonNull, hint);
      if (!className) { return { kind: 'any', nullable: sawNull }; }
      return { kind: 'class', className: className, nullable: sawNull };
    }

    var rootHint = toPascal(rootName || 'Root');
    var rootType;
    if (Array.isArray(rootValue)) {
      var nonNull = [];
      for (var r = 0; r < rootValue.length; r++) {
        if (rootValue[r] !== null && rootValue[r] !== undefined) { nonNull.push(rootValue[r]); }
      }
      if (!nonNull.length) {
        return { ok: false, error: '根数组是空的（或只有 null），无法推断实体结构' };
      }
      for (var r2 = 0; r2 < nonNull.length; r2++) {
        if (!isPlainObject(nonNull[r2])) {
          return { ok: false, error: '根 JSON 需要是对象，或由对象组成的数组，才能生成实体类' };
        }
      }
      rootType = infer(nonNull, rootHint);
    } else if (isPlainObject(rootValue)) {
      rootType = infer([rootValue], rootHint);
    } else {
      return { ok: false, error: '根 JSON 需要是对象，或由对象组成的数组，才能生成实体类' };
    }
    if (!classes.length) {
      return { ok: false, error: '没有可生成的实体结构' };
    }
    return { ok: true, classes: classes, rootType: rootType, rootName: classes[0].name, limited: limited };
  }

  function javaType(t, boxed) {
    if (!t || t.kind === 'any') { return 'Object'; }
    if (t.kind === 'string') { return 'String'; }
    if (t.kind === 'bool') { return (boxed || t.nullable) ? 'Boolean' : 'boolean'; }
    if (t.kind === 'int') { return (boxed || t.nullable) ? 'Integer' : 'int'; }
    if (t.kind === 'float') { return (boxed || t.nullable) ? 'Double' : 'double'; }
    if (t.kind === 'class') { return t.className || 'Object'; }
    if (t.kind === 'array') { return 'List<' + javaType(t.item, true) + '>'; }
    return 'Object';
  }

  function genJava(schema) {
    var classBlocks = [];
    var hasList = false;
    var hasJsonProp = false;
    for (var ci = 0; ci < schema.classes.length; ci++) {
      var cls = schema.classes[ci];
      var used = {};
      var fields = [];
      var acc = [];
      for (var fi = 0; fi < cls.fields.length; fi++) {
        var f = cls.fields[fi];
        var base = toCamel(f.key);
        var name = JAVA_KEYWORDS[base] ? base + '_' : base;
        var nm = name;
        var k = 2;
        while (used[nm]) { nm = name + '_' + k; k++; }
        name = nm;
        used[name] = true;
        if (name !== f.key) { hasJsonProp = true; }
        var jt = javaType(f.type, !!(f.optional || f.nullable));
        if (jt.indexOf('List<') >= 0) { hasList = true; }
        if (name !== f.key) { fields.push('    @JsonProperty(' + JSON.stringify(f.key) + ')'); }
        fields.push('    private ' + jt + ' ' + name + ';');
        var cap = name.charAt(0).toUpperCase() + name.slice(1);
        acc.push('    public ' + jt + ' get' + cap + '() { return this.' + name + '; }');
        acc.push('');
        acc.push('    public void set' + cap + '(' + jt + ' ' + name + ') { this.' + name + ' = ' + name + '; }');
        if (fi < cls.fields.length - 1) { acc.push(''); }
      }
      var bl = [];
      bl.push('public class ' + cls.name + ' {');
      if (fields.length) {
        bl.push(fields.join('\n'));
        bl.push('');
        bl.push(acc.join('\n'));
      }
      bl.push('}');
      classBlocks.push(bl.join('\n'));
    }
    var imports = [];
    if (hasJsonProp) { imports.push('import com.fasterxml.jackson.annotation.JsonProperty;'); }
    if (hasList) { imports.push('import java.util.List;'); }
    var head = imports.length ? imports.join('\n') + '\n\n' : '';
    return head + classBlocks.join('\n\n') + '\n';
  }

  function pyIdent(key) {
    var s = String(key == null ? '' : key);
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      out += /[A-Za-z0-9_\u00C0-\uFFFF]/.test(ch) ? ch : '_';
    }
    if (/^_+/.test(out)) { out = out.replace(/^_+/, '_'); }
    if (!out || out === '_') { out = 'field'; }
    if (/^[0-9]/.test(out)) { out = '_' + out; }
    if (PY_KEYWORDS[out]) { out += '_'; }
    return out;
  }

  function pyType(t, wrapNullable) {
    if (!t || t.kind === 'any') { return 'Any'; }
    var base;
    if (t.kind === 'string') { base = 'str'; } else if (t.kind === 'bool') { base = 'bool'; } else if (t.kind === 'int') { base = 'int'; } else if (t.kind === 'float') { base = 'float'; } else if (t.kind === 'class') { base = t.className || 'Any'; } else if (t.kind === 'array') { base = 'List[' + pyType(t.item, true) + ']'; } else { base = 'Any'; }
    if (t.nullable && wrapNullable !== false) { return 'Optional[' + base + ']'; }
    return base;
  }

  function genPython(schema) {
    var lines = [];
    lines.push('from __future__ import annotations');
    lines.push('');
    lines.push('from dataclasses import dataclass');
    lines.push('from typing import Any, List, Optional');
    for (var ci = 0; ci < schema.classes.length; ci++) {
      var cls = schema.classes[ci];
      lines.push('');
      lines.push('');
      lines.push('@dataclass');
      lines.push('class ' + cls.name + ':');
      var used = {};
      var req = [];
      var opt = [];
      for (var fi = 0; fi < cls.fields.length; fi++) {
        var f = cls.fields[fi];
        var base = pyIdent(f.key);
        var name = base;
        var k = 2;
        while (used[name]) { name = base + '_' + k; k++; }
        used[name] = true;
        var t = pyType(f.type, true);
        if (f.optional && t.indexOf('Optional[') !== 0) { t = 'Optional[' + t + ']'; }
        var item = { name: name, type: t, key: f.key, optional: f.optional };
        if (f.optional) { opt.push(item); } else { req.push(item); }
      }
      var all = req.concat(opt);
      if (!all.length) {
        lines.push('    pass');
      } else {
        for (var ai = 0; ai < all.length; ai++) {
          var it = all[ai];
          if (it.name !== it.key) {
            lines.push('    # 原字段: ' + String(it.key).replace(/[\r\n]+/g, ' '));
          }
          lines.push('    ' + it.name + ': ' + it.type + (it.optional ? ' = None' : ''));
        }
      }
    }
    return lines.join('\n') + '\n';
  }

  function tsType(t) {
    if (!t || t.kind === 'any') { return 'any'; }
    var base;
    if (t.kind === 'string') { base = 'string'; } else if (t.kind === 'bool') { base = 'boolean'; } else if (t.kind === 'int' || t.kind === 'float') { base = 'number'; } else if (t.kind === 'class') { base = t.className || 'any'; } else if (t.kind === 'array') { base = 'Array<' + tsType(t.item) + '>'; } else { base = 'any'; }
    return t.nullable ? base + ' | null' : base;
  }

  function tsProp(key) {
    var s = String(key == null ? '' : key);
    if (/^[A-Za-z_$\u00C0-\uFFFF][A-Za-z0-9_$\u00C0-\uFFFF]*$/.test(s)) { return s; }
    return JSON.stringify(s);
  }

  function genTs(schema) {
    var blocks = [];
    for (var ci = 0; ci < schema.classes.length; ci++) {
      var cls = schema.classes[ci];
      var lines = [];
      lines.push('export interface ' + cls.name + ' {');
      for (var fi = 0; fi < cls.fields.length; fi++) {
        var f = cls.fields[fi];
        lines.push('  ' + tsProp(f.key) + (f.optional ? '?' : '') + ': ' + tsType(f.type) + ';');
      }
      lines.push('}');
      blocks.push(lines.join('\n'));
    }
    return blocks.join('\n\n') + '\n';
  }

  function goFieldName(key) {
    var p = toPascal(key);
    if (/^[0-9_]/.test(p)) { p = 'F' + p; }
    return p;
  }

  function goType(t) {
    if (!t || t.kind === 'any') { return 'interface{}'; }
    if (t.kind === 'string') { return t.nullable ? '*string' : 'string'; }
    if (t.kind === 'bool') { return t.nullable ? '*bool' : 'bool'; }
    if (t.kind === 'int') { return t.nullable ? '*int' : 'int'; }
    if (t.kind === 'float') { return t.nullable ? '*float64' : 'float64'; }
    if (t.kind === 'class') { return (t.nullable ? '*' : '') + (t.className || 'interface{}'); }
    if (t.kind === 'array') { return '[]' + goType(t.item); }
    return 'interface{}';
  }

  function goTag(key, omit) {
    var k = String(key == null ? '' : key);
    k = k.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/`/g, '\\u0060');
    return '`json:"' + k + (omit ? ',omitempty' : '') + '"`';
  }

  function genGo(schema) {
    var lines = [];
    lines.push('package main');
    for (var ci = 0; ci < schema.classes.length; ci++) {
      var cls = schema.classes[ci];
      lines.push('');
      lines.push('type ' + cls.name + ' struct {');
      var used = {};
      for (var fi = 0; fi < cls.fields.length; fi++) {
        var f = cls.fields[fi];
        var base = goFieldName(f.key);
        var nm = base;
        var k = 2;
        while (used[nm]) { nm = base + k; k++; }
        used[nm] = true;
        lines.push('\t' + nm + ' ' + goType(f.type) + ' ' + goTag(f.key, f.optional));
      }
      lines.push('}');
    }
    return lines.join('\n') + '\n';
  }

  function csType(t) {
    if (!t || t.kind === 'any') { return 'object'; }
    var base;
    var isValue = false;
    if (t.kind === 'string') { base = 'string'; } else if (t.kind === 'bool') { base = 'bool'; isValue = true; } else if (t.kind === 'int') { base = 'int'; isValue = true; } else if (t.kind === 'float') { base = 'double'; isValue = true; } else if (t.kind === 'class') { base = t.className || 'object'; } else if (t.kind === 'array') { base = 'List<' + csType(t.item) + '>'; } else { base = 'object'; }
    if (t.nullable && isValue) { return base + '?'; }
    return base;
  }

  function genCSharp(schema) {
    var blocks = [];
    for (var ci = 0; ci < schema.classes.length; ci++) {
      var cls = schema.classes[ci];
      var bl = [];
      bl.push('public class ' + cls.name);
      bl.push('{');
      var used = {};
      for (var fi = 0; fi < cls.fields.length; fi++) {
        var f = cls.fields[fi];
        var base = toPascal(f.key);
        var name = base;
        var k = 2;
        while (used[name] || name === cls.name) { name = base + k; k++; }
        used[name] = true;
        if (name.toLowerCase() !== String(f.key).toLowerCase()) {
          bl.push('    [JsonProperty(' + JSON.stringify(f.key) + ')]');
        }
        bl.push('    public ' + csType(f.type) + ' ' + name + ' { get; set; }');
        if (fi < cls.fields.length - 1) { bl.push(''); }
      }
      bl.push('}');
      blocks.push(bl.join('\n'));
    }
    return 'using System.Collections.Generic;\nusing Newtonsoft.Json;\n\n' + blocks.join('\n\n') + '\n';
  }

  function generateEntity(value, lang, rootName) {
    var schema = inferSchema(rootName || 'Root', value);
    if (!schema.ok) { return { ok: false, error: schema.error }; }
    var rootCls = schema.classes[0];
    var code;
    var ext;
    var label;
    var fileName;
    if (lang === 'java') {
      code = genJava(schema); ext = 'java'; label = 'Java'; fileName = rootCls.name + '.java';
    } else if (lang === 'python') {
      code = genPython(schema); ext = 'py'; label = 'Python'; fileName = 'model.py';
    } else if (lang === 'ts') {
      code = genTs(schema); ext = 'ts'; label = 'TypeScript'; fileName = 'model.ts';
    } else if (lang === 'go') {
      code = genGo(schema); ext = 'go'; label = 'Go'; fileName = 'model.go';
    } else if (lang === 'csharp') {
      code = genCSharp(schema); ext = 'cs'; label = 'C#'; fileName = 'Model.cs';
    } else {
      return { ok: false, error: '不支持的语言：' + lang };
    }
    return {
      ok: true,
      code: code,
      ext: ext,
      langLabel: label,
      className: rootCls.name,
      classCount: schema.classes.length,
      fileName: fileName,
      limited: !!schema.limited
    };
  }

  /* --------------------------- JSON 对比 --------------------------- */

  var MAX_DIFF_ROWS = 2000;

  function joinPath(base, key) {
    var k = String(key);
    if (/^[A-Za-z_$\u00C0-\uFFFF][A-Za-z0-9_$\u00C0-\uFFFF]*$/.test(k)) { return base + '.' + k; }
    return base + '[' + JSON.stringify(k) + ']';
  }

  function previewValue(v, max) {
    if (typeof max !== 'number') { max = 100; }
    if (v === undefined) { return '(缺失)'; }
    var s;
    try { s = JSON.stringify(v); } catch (e) { s = String(v); }
    if (s === undefined) { s = String(v); }
    if (s.length > max) { s = s.slice(0, max) + '…'; }
    return s;
  }

  function valueKind(v) {
    if (v === null) { return 'null'; }
    if (Array.isArray(v)) { return 'array'; }
    return typeof v;
  }

  function diffJson(a, b) {
    var rows = [];
    var stats = { added: 0, removed: 0, changed: 0, same: 0 };
    var truncated = false;
    function addRow(type, path, av, bv) {
      if (rows.length >= MAX_DIFF_ROWS) { truncated = true; return; }
      rows.push({ type: type, path: path, a: av, b: bv });
    }
    function walk(av, bv, path) {
      var ka = valueKind(av);
      var kb = valueKind(bv);
      if (ka === 'object' || kb === 'object') {
        if (ka !== 'object' || kb !== 'object') {
          stats.changed++;
          addRow('changed', path, av, bv);
          return;
        }
        var keysA = Object.keys(av);
        var keysB = Object.keys(bv);
        var seen = Object.create(null);
        for (var i = 0; i < keysA.length; i++) {
          var k = keysA[i];
          seen[k] = true;
          if (Object.prototype.hasOwnProperty.call(bv, k)) {
            walk(av[k], bv[k], joinPath(path, k));
          } else {
            stats.removed++;
            addRow('removed', joinPath(path, k), av[k], undefined);
          }
        }
        for (var j = 0; j < keysB.length; j++) {
          var k2 = keysB[j];
          if (seen[k2]) { continue; }
          stats.added++;
          addRow('added', joinPath(path, k2), undefined, bv[k2]);
        }
        return;
      }
      if (ka === 'array' || kb === 'array') {
        if (ka !== 'array' || kb !== 'array') {
          stats.changed++;
          addRow('changed', path, av, bv);
          return;
        }
        var maxLen = Math.max(av.length, bv.length);
        for (var m = 0; m < maxLen; m++) {
          var p = path + '[' + m + ']';
          if (m >= av.length) {
            stats.added++;
            addRow('added', p, undefined, bv[m]);
          } else if (m >= bv.length) {
            stats.removed++;
            addRow('removed', p, av[m], undefined);
          } else {
            walk(av[m], bv[m], p);
          }
        }
        return;
      }
      if (av === bv) { stats.same++; return; }
      stats.changed++;
      addRow('changed', path, av, bv);
    }
    walk(a, b, '$');
    return { rows: rows, stats: stats, truncated: truncated };
  }

  function diffText(result) {
    var rows = (result && result.rows) || [];
    if (!rows.length) { return '两个 JSON 完全一致'; }
    var lines = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r.type === 'added') {
        lines.push('+ ' + r.path + ' = ' + previewValue(r.b, 200));
      } else if (r.type === 'removed') {
        lines.push('- ' + r.path + ' = ' + previewValue(r.a, 200));
      } else {
        lines.push('~ ' + r.path + ': ' + previewValue(r.a, 120) + ' -> ' + previewValue(r.b, 120));
      }
    }
    if (result.truncated) { lines.push('… 差异超过 ' + rows.length + ' 条，已截断'); }
    return lines.join('\n');
  }

  // 把带高亮的代码切成一行一行的 token，并标出可以折叠的多行块（{ ... } / [ ... ]）
  // 返回 { lines: [[token, ...], ...], folds: [{open, close, kind, items, comma}, ...] }
  function buildCodeLines(text) {
    return linePlanFromTokens(highlightTokens(String(text == null ? '' : text)));
  }

  function linePlanFromTokens(toks) {
    var lines = [[]];
    var lineNo = 0;
    var stack = [];
    var folds = [];
    for (var i = 0; i < toks.length; i++) {
      var tok = toks[i];
      if (tok.type === 'ws' && tok.text.indexOf('\n') >= 0) {
        var parts = tok.text.split('\n');
        for (var p = 0; p < parts.length; p++) {
          var part = parts[p];
          if (part) { lines[lineNo].push({ type: 'ws', text: part }); }
          if (p < parts.length - 1) { lines.push([]); lineNo++; }
        }
        continue;
      }
      lines[lineNo].push(tok);
      if (tok.type !== 'punc') {
        if (stack.length) { stack[stack.length - 1].content = true; }
        continue;
      }
      var t = tok.text;
      if (t === '{' || t === '[') {
        if (stack.length) { stack[stack.length - 1].content = true; }
        stack.push({ line: lineNo, kind: t, commas: 0, content: false });
      } else if (t === '}' || t === ']') {
        var f = stack.pop();
        if (f && stack.length) { stack[stack.length - 1].content = true; }
        if (f && f.line < lineNo) {
          folds.push({ open: f.line, close: lineNo, kind: f.kind, items: f.content ? f.commas + 1 : 0, comma: false });
        }
      } else if (t === ',') {
        if (stack.length) { stack[stack.length - 1].commas++; }
      } else if (stack.length) {
        stack[stack.length - 1].content = true;
      }
    }
    for (var fi = 0; fi < folds.length; fi++) {
      var closeToks = lines[folds[fi].close] || [];
      for (var k = closeToks.length - 1; k >= 0; k--) {
        if (closeToks[k].type === 'ws') { continue; }
        folds[fi].comma = closeToks[k].type === 'punc' && closeToks[k].text === ',';
        break;
      }
    }
    folds.sort(function (a, b) { return a.open - b.open || b.close - a.close; });
    return { lines: lines, folds: folds };
  }

  var Core = {
    posToLineCol: posToLineCol,
    locateError: locateError,
    parseDetailed: parseDetailed,
    normalizeIndent: normalizeIndent,
    formatJson: formatJson,
    minify: minify,
    jsonStats: jsonStats,
    highlightTokens: highlightTokens,
    buildCodeLines: buildCodeLines,
    escapeText: escapeText,
    unescapeText: unescapeText,
    zhToUnicode: zhToUnicode,
    unicodeToZh: unicodeToZh,
    escapeXml: escapeXml,
    unescapeXml: unescapeXml,
    xmlName: xmlName,
    jsonToXml: jsonToXml,
    xmlToJson: xmlToJson,
    generateEntity: generateEntity,
    diffJson: diffJson,
    diffText: diffText,
    previewValue: previewValue,
    MAX_DIFF_ROWS: MAX_DIFF_ROWS,
    MAX_ENTITY_CLASSES: MAX_ENTITY_CLASSES
  };

  if (typeof module !== 'undefined' && module.exports) { module.exports = Core; }
  if (global) { global.TBJsonCore = Core; }
  if (typeof document === 'undefined' || !global || !global.document) { return; }

  /* ======================================================================
   * 二、页面交互（只在浏览器里跑）
   * ==================================================================== */

  var MAX_HIGHLIGHT_CHARS = 300000;
  var MAX_TREE_NODES = 2000;
  var MAX_GUTTER_LINES = 20000;
  var MAX_FOLD_LINES = 20000;
  var K = {
    input: 'tb_json_input',
    inputB: 'tb_json_input_b',
    mode: 'tb_json_mode',
    editorH: 'tb_json_editor_h',
    indent: 'tb_json_indent',
    entityLang: 'tb_json_entity_lang',
    xmlDir: 'tb_json_xml_dir'
  };
  var MODES = {
    parse: { title: 'JSON解析', desc: '粘贴 JSON，点「校验 / 格式化」检查语法并按层缩进、着色显示；出错会定位到行列；结果里 { 和 [ 前有三角，可以折叠 / 展开。', primary: '校验 / 格式化' },
    view: { title: 'JSON视图', desc: '把 JSON 生成可折叠的树形视图，点前面的三角展开或收起，方便一层层看结构。', primary: '生成视图' },
    color: { title: 'JSON着色', desc: '只给 JSON 做语法着色（键、字符串、数字、布尔分色），保留你原来的排版不重排。', primary: '着色' },
    compress: { title: 'JSON压缩转义', desc: '先校验再把 JSON 压成一行并做字符串转义，适合塞进配置、SQL 或代码里。', primary: '压缩并转义' },
    xml: { title: 'JSON / XML 互转', desc: '方向可切换：JSON 转 XML 时数组展开成同名标签；XML 转 JSON 时属性用 @ 前缀、文本都保留为字符串。', primary: 'JSON 转 XML' },
    entity: { title: 'JSON生成实体', desc: '根据 JSON 结构生成实体类，支持 Java / Python / TypeScript / Go / C#；数组里多个对象会合并字段。', primary: '生成实体' },
    compare: { title: 'JSON对比', desc: '把两份 JSON 逐路径比较，列出新增、删除和修改的字段；下方第二个输入框填 JSON B。', primary: '开始对比' }
  };

  var state = {
    mode: 'parse',
    outText: '',
    outExt: 'json',
    outName: '',
    outKind: '',
    xmlDir: 'j2x',
    treeAllOpen: false,
    treeToggles: [],
    foldAllOpen: true,
    foldToggles: []
  };
  var UI = null;
  var draftTimer = null;
  var toastTimer = null;

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) { e.className = cls; }
    if (text !== undefined && text !== null) { e.textContent = text; }
    return e;
  }

  function lsGet(k) { try { return global.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { global.localStorage.setItem(k, v); } catch (e) { /* 忽略隐私模式 / 配额 */ } }
  function lsDel(k) { try { global.localStorage.removeItem(k); } catch (e) { /* 忽略 */ } }

  function toast(msg) {
    var t = $('toast');
    if (!t) {
      t = el('div', 'toast');
      t.id = 'toast';
      t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    if (toastTimer) { clearTimeout(toastTimer); }
    toastTimer = setTimeout(function () { t.classList.remove('show'); toastTimer = null; }, 1800);
  }

  function setStatus(kind, text) {
    if (!UI) { return; }
    UI.status.className = 'status' + (kind ? ' ' + kind : '');
    UI.status.textContent = text || '';
  }

  /* ----------------------- 输入框行号 + 草稿 ----------------------- */

  function updateGutter() {
    if (!UI) { return; }
    var v = UI.input.value;
    var count = 1;
    for (var i = 0; i < v.length; i++) { if (v.charCodeAt(i) === 10) { count++; } }
    var max = Math.min(count, MAX_GUTTER_LINES);
    var out = '';
    for (var j = 1; j <= max; j++) { out += j + '\n'; }
    if (count > MAX_GUTTER_LINES) { out += '…'; }
    UI.gutter.textContent = out;
    UI.gutter.scrollTop = UI.input.scrollTop;
  }

  function saveDraftNow() {
    if (!UI) { return; }
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
    lsSet(K.input, UI.input.value);
    lsSet(K.inputB, UI.inputB.value);
  }

  function saveDraftSoon() {
    if (draftTimer) { clearTimeout(draftTimer); }
    draftTimer = setTimeout(function () { draftTimer = null; saveDraftNow(); }, 400);
  }

  function insertAtCursor(ta, text) {
    var start = ta.selectionStart;
    var end = ta.selectionEnd;
    if (typeof start !== 'number' || typeof end !== 'number') { return; }
    if (ta.setRangeText) {
      ta.setRangeText(text, start, end, 'end');
    } else {
      ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
      ta.selectionStart = ta.selectionEnd = start + text.length;
    }
    if (UI && ta === UI.input) { updateGutter(); }
    saveDraftSoon();
  }

  /* ------------------------- 拖动改高度 ------------------------- */

  function getClientY(ev) {
    if (!ev) { return null; }
    if (ev.touches && ev.touches.length) { return ev.touches[0].clientY; }
    if (ev.changedTouches && ev.changedTouches.length) { return ev.changedTouches[0].clientY; }
    if (typeof ev.clientY === 'number') { return ev.clientY; }
    return null;
  }

  function initResizer() {
    var box = $('inBox');
    var r = $('resizer');
    if (!box || !r) { return; }
    var saved = parseInt(lsGet(K.editorH), 10);
    function maxHeight() {
      var vh = global.innerHeight || 800;
      return Math.max(140, Math.round(vh * 0.85));
    }
    function applyHeight(h) {
      h = Math.max(140, Math.min(maxHeight(), Math.round(h)));
      box.style.height = h + 'px';
      return h;
    }
    if (isFinite(saved) && saved >= 140) { applyHeight(saved); }

    var dragging = false;
    var startY = 0;
    var startH = 0;

    function onMove(ev) {
      if (!dragging) { return; }
      var y = getClientY(ev);
      if (y === null) { return; }
      applyHeight(startH + (y - startY));
      if (ev.cancelable) { ev.preventDefault(); }
    }
    function onUp() {
      if (!dragging) { return; }
      dragging = false;
      r.classList.remove('dragging');
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onUp);
      document.removeEventListener('touchcancel', onUp);
      var h = parseInt(box.style.height, 10);
      if (isFinite(h) && h > 0) { lsSet(K.editorH, String(h)); }
      updateGutter();
    }
    function onDown(ev) {
      if (ev.type === 'mousedown' && ev.button !== 0) { return; }
      var y = getClientY(ev);
      if (y === null) { return; }
      dragging = true;
      startY = y;
      startH = box.getBoundingClientRect().height || 280;
      r.classList.add('dragging');
      if (ev.cancelable) { ev.preventDefault(); }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      document.addEventListener('touchmove', onMove, { passive: false });
      document.addEventListener('touchend', onUp);
      document.addEventListener('touchcancel', onUp);
    }
    r.addEventListener('mousedown', onDown);
    r.addEventListener('touchstart', onDown, { passive: false });
  }

  /* ------------------------- 结果区 ------------------------- */

  function clearResult() {
    if (!UI) { return; }
    state.outText = '';
    state.outExt = 'json';
    state.outName = '';
    state.outKind = '';
    state.treeAllOpen = false;
    state.treeToggles = [];
    state.foldAllOpen = true;
    state.foldToggles = [];
    UI.resultBox.hidden = true;
    UI.resultBody.className = 'result-body out-code';
    UI.resultBody.textContent = '';
    UI.resultMeta.textContent = '';
    UI.resultTools.textContent = '';
  }

  function updateResultTools() {
    var tools = UI.resultTools;
    tools.textContent = '';
    if (!state.outText && state.outKind !== 'tree' && state.outKind !== 'diff') { return; }
    var fillBtn = el('button', 'mini-btn', '填入输入框');
    fillBtn.type = 'button';
    fillBtn.addEventListener('click', function () {
      if (!state.outText) { return; }
      UI.input.value = state.outText;
      UI.input.scrollTop = 0;
      updateGutter();
      saveDraftNow();
      setStatus('ok', '已把结果填回输入框');
    });
    tools.appendChild(fillBtn);

    if (state.outKind === 'tree') {
      var allBtn = el('button', 'mini-btn', state.treeAllOpen ? '收起全部' : '展开全部');
      allBtn.type = 'button';
      allBtn.addEventListener('click', function () {
        state.treeAllOpen = !state.treeAllOpen;
        setAllTree(state.treeAllOpen);
        allBtn.textContent = state.treeAllOpen ? '收起全部' : '展开全部';
      });
      tools.appendChild(allBtn);
    }
    if (state.outKind === 'code' && state.foldToggles && state.foldToggles.length) {
      var foldBtn = el('button', 'mini-btn', state.foldAllOpen ? '收起全部' : '展开全部');
      foldBtn.type = 'button';
      foldBtn.addEventListener('click', function () {
        setAllFold(!state.foldAllOpen);
        foldBtn.textContent = state.foldAllOpen ? '收起全部' : '展开全部';
      });
      tools.appendChild(foldBtn);
    }
    var copyBtn = el('button', 'mini-btn', '复制');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', function () { copyResult(); });
    tools.appendChild(copyBtn);
  }

  function setAllFold(open) {
    var list = state.foldToggles || [];
    for (var i = 0; i < list.length; i++) { list[i].apply(!open); }
    state.foldAllOpen = !!open;
  }

  // 带折叠三角的着色代码：每个多行 { } / [ ] 块的起始行前面放一个 ▾，点一下收起成 {…} / […]，
  // 再点（或点 {…}）展开。对齐方式：每行左边留 16px 放三角，缩进用 padding-left 按字符数计算。
  function renderFoldableCode(plan) {
    var body = UI.resultBody;
    body.className = 'result-body out-code out-code-fold';
    body.textContent = '';
    state.foldAllOpen = true;
    state.foldToggles = [];
    var foldByOpen = {};
    for (var fi0 = 0; fi0 < plan.folds.length; fi0++) {
      foldByOpen[plan.folds[fi0].open] = plan.folds[fi0];
    }
    var lineEls = [];
    var metaByLine = {};
    for (var li = 0; li < plan.lines.length; li++) {
      var lineToks = plan.lines[li];
      var div = el('div', 'jc-line');
      var start = 0;
      var cols = 0;
      while (start < lineToks.length && lineToks[start].type === 'ws') {
        var t = lineToks[start].text;
        for (var ci = 0; ci < t.length; ci++) {
          var ch = t.charAt(ci);
          if (ch === '\t') { cols += 2; } else if (ch !== '\r') { cols += 1; }
        }
        start++;
      }
      div.style.paddingLeft = 'calc(' + cols + 'ch + 16px)';
      lineEls.push(div);
      var fold = foldByOpen[li] || null;
      var meta = null;
      if (fold) {
        var btn = el('button', 'jc-tog', '▾');
        btn.type = 'button';
        btn.setAttribute('aria-label', '折叠或展开');
        btn.setAttribute('aria-expanded', 'true');
        btn.title = fold.kind === '{' ? ('折叠 / 展开（' + fold.items + ' 个键）') : ('折叠 / 展开（' + fold.items + ' 项）');
        div.appendChild(btn);
        meta = { btn: btn, summary: null };
        metaByLine[li] = meta;
      }
      for (var k = start; k < lineToks.length; k++) {
        var tok = lineToks[k];
        if (tok.type === 'ws') {
          var wt = tok.text.replace(/\r/g, '');
          if (wt) { div.appendChild(document.createTextNode(wt)); }
        } else {
          div.appendChild(el('span', 'jt jt-' + tok.type, tok.text));
        }
      }
      if (fold) {
        var sum = el('span', 'jc-sum', fold.kind + '…' + (fold.kind === '{' ? '}' : ']') + (fold.comma ? ',' : ''));
        sum.hidden = true;
        sum.title = '点击展开';
        div.appendChild(sum);
        meta.summary = sum;
      }
      body.appendChild(div);
    }
    var items = [];
    for (var fi = 0; fi < plan.folds.length; fi++) {
      (function (f) {
        var hidden = [];
        for (var x = f.open + 1; x <= f.close; x++) { hidden.push(lineEls[x]); }
        var m = metaByLine[f.open];
        var rec = { btn: m.btn, summary: m.summary, lines: hidden, collapsed: false };
        rec.apply = function (collapsed) {
          rec.collapsed = collapsed;
          for (var h = 0; h < hidden.length; h++) { hidden[h].hidden = collapsed; }
          m.summary.hidden = !collapsed;
          m.btn.textContent = collapsed ? '▸' : '▾';
          m.btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        };
        m.btn.addEventListener('click', function () { rec.apply(!rec.collapsed); });
        m.summary.addEventListener('click', function () { rec.apply(false); });
        items.push(rec);
      })(plan.folds[fi]);
    }
    state.foldToggles = items;
  }

  function showCode(text, meta, opts) {
    opts = opts || {};
    text = text == null ? '' : String(text);
    UI.resultBox.hidden = false;
    UI.resultBody.className = 'result-body out-code';
    UI.resultBody.textContent = '';
    state.outText = text;
    state.outKind = 'code';
    state.outExt = opts.ext || 'json';
    state.outName = opts.name || '';
    state.treeAllOpen = false;
    state.treeToggles = [];
    state.foldAllOpen = true;
    state.foldToggles = [];
    UI.resultMeta.textContent = meta || '';
    if (opts.highlight && text.length <= MAX_HIGHLIGHT_CHARS) {
      var toks = highlightTokens(text);
      var plan = linePlanFromTokens(toks);
      if (plan.folds.length && plan.lines.length <= MAX_FOLD_LINES) {
        renderFoldableCode(plan);
      } else {
        var frag = document.createDocumentFragment();
        for (var i = 0; i < toks.length; i++) {
          var t = toks[i];
          if (t.type === 'ws') {
            frag.appendChild(document.createTextNode(t.text));
          } else {
            frag.appendChild(el('span', 'jt jt-' + t.type, t.text));
          }
        }
        UI.resultBody.appendChild(frag);
      }
    } else {
      UI.resultBody.textContent = text;
    }
    updateResultTools();
  }

  function primInfo(v) {
    if (v === null) { return { cls: 'jt-null', text: 'null' }; }
    var t = typeof v;
    if (t === 'string') { return { cls: 'jt-str', text: JSON.stringify(v) }; }
    if (t === 'number') { return { cls: 'jt-num', text: String(v) }; }
    if (t === 'boolean') { return { cls: 'jt-bool', text: v ? 'true' : 'false' }; }
    return { cls: '', text: String(v) };
  }

  function toggleKids(btn, kids) {
    kids.hidden = !kids.hidden;
    btn.textContent = kids.hidden ? '▸' : '▾';
  }

  function setAllTree(open) {
    var list = state.treeToggles || [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item.root) {
        item.kids.hidden = false;
        item.btn.textContent = '▾';
        continue;
      }
      item.kids.hidden = !open;
      item.btn.textContent = open ? '▾' : '▸';
    }
  }

  function renderTree(value) {
    var body = UI.resultBody;
    body.className = 'result-body out-tree';
    body.textContent = '';
    state.outKind = 'tree';
    state.treeAllOpen = false;
    state.treeToggles = [];
    var count = 0;
    var limited = false;

    function makeNode(name, val, depth, isRoot) {
      if (count >= MAX_TREE_NODES) { limited = true; return null; }
      count++;
      var row = el('div', 'tn-row');
      row.style.paddingLeft = (depth * 16 + 4) + 'px';
      var kind = valueKind(val);
      var isBranch = kind === 'object' || kind === 'array';
      var tog = el('button', 'tn-tog' + (isBranch ? '' : ' tn-leaf'), isBranch ? '▾' : '·');
      tog.type = 'button';
      if (isBranch) { tog.setAttribute('aria-label', '展开或收起'); }
      row.appendChild(tog);

      if (name !== null) {
        row.appendChild(el('span', isRoot ? 'tn-root' : 'tn-key', name));
        row.appendChild(el('span', 'tn-type', ':'));
      } else if (isBranch) {
        row.appendChild(el('span', 'tn-root', '根'));
      }

      if (!isBranch) {
        var pi = primInfo(val);
        row.appendChild(el('span', 'tn-val ' + pi.cls, pi.text));
        return row;
      }

      var keys = kind === 'array' ? null : Object.keys(val);
      var size = kind === 'array' ? val.length : keys.length;
      row.appendChild(el('span', 'tn-type', kind === 'array' ? '[ ' + size + ' 项 ]' : '{ ' + size + ' 个键 }'));

      var kids = el('div', 'tn-kids');
      if (size > 0) {
        if (kind === 'array') {
          for (var i = 0; i < val.length; i++) {
            if (count >= MAX_TREE_NODES) { limited = true; break; }
            var kid = makeNode('[' + i + ']', val[i], depth + 1, false);
            if (kid) { kids.appendChild(kid); }
          }
        } else {
          for (var j = 0; j < keys.length; j++) {
            if (count >= MAX_TREE_NODES) { limited = true; break; }
            var kid2 = makeNode(keys[j], val[keys[j]], depth + 1, false);
            if (kid2) { kids.appendChild(kid2); }
          }
        }
      }
      if (size > 0) {
        tog.addEventListener('click', function () { toggleKids(tog, kids); });
        state.treeToggles.push({ btn: tog, kids: kids, root: !!isRoot });
      } else {
        tog.classList.add('tn-leaf');
        tog.disabled = true;
      }
      if (depth >= 2) {
        kids.hidden = true;
        tog.textContent = '▸';
      }
      var wrap = document.createDocumentFragment();
      wrap.appendChild(row);
      wrap.appendChild(kids);
      return wrap;
    }

    var frag = document.createDocumentFragment();
    var rootNode = makeNode(null, value, 0, true);
    if (rootNode) { frag.appendChild(rootNode); }
    body.appendChild(frag);
    if (limited) {
      body.appendChild(el('div', 'tree-note', '数据较大，只显示了前 ' + MAX_TREE_NODES + ' 个节点；可以切到「JSON解析」查看完整的格式化结果。'));
    }
  }

  function renderDiff(result) {
    var body = UI.resultBody;
    body.className = 'result-body out-diff';
    body.textContent = '';
    state.outKind = 'diff';
    var summary = el('div', 'diff-summary');
    summary.appendChild(el('span', 'diff-chip add', '新增 ' + result.stats.added));
    summary.appendChild(el('span', 'diff-chip del', '删除 ' + result.stats.removed));
    summary.appendChild(el('span', 'diff-chip chg', '修改 ' + result.stats.changed));
    summary.appendChild(el('span', 'diff-chip same', '相同 ' + result.stats.same));
    if (result.truncated) {
      summary.appendChild(el('span', 'diff-chip warn', '差异过多，仅显示前 ' + result.rows.length + ' 条'));
    }
    body.appendChild(summary);
    if (!result.rows.length) {
      body.appendChild(el('div', 'diff-empty', '✓ 两个 JSON 完全一致'));
      return;
    }
    var list = el('div', 'diff-list');
    for (var i = 0; i < result.rows.length; i++) {
      var r = result.rows[i];
      var row = el('div', 'diff-row diff-' + r.type);
      var badge = r.type === 'added' ? '新增' : (r.type === 'removed' ? '删除' : '修改');
      row.appendChild(el('span', 'diff-badge', badge));
      row.appendChild(el('span', 'diff-path', r.path));
      var valText;
      if (r.type === 'added') { valText = '+ ' + previewValue(r.b, 160); } else if (r.type === 'removed') { valText = '- ' + previewValue(r.a, 160); } else { valText = previewValue(r.a, 160) + ' → ' + previewValue(r.b, 160); }
      row.appendChild(el('span', 'diff-val', valText));
      list.appendChild(row);
    }
    body.appendChild(list);
  }

  /* ------------------------- 各功能动作 ------------------------- */

  function showParseError(err, ta, label) {
    clearResult();
    setStatus('err', '✗ ' + (label ? label + ' ' : '') + '解析失败（第 ' + err.line + ' 行，第 ' + err.col + ' 列）：' + err.message);
    if (ta) {
      ta.focus();
      try { ta.setSelectionRange(err.pos, err.pos); } catch (e) { /* 忽略 */ }
      var before = ta.value.slice(0, err.pos);
      var lineIdx = before.split('\n').length - 1;
      var target = lineIdx * 22 - ta.clientHeight / 2 + 22;
      ta.scrollTop = target > 0 ? target : 0;
    }
  }

  function requireInput() {
    if (!UI.input.value.trim()) {
      setStatus('warn', '请先在上方输入框粘贴内容');
      UI.input.focus();
      return false;
    }
    return true;
  }

  function doFormat() {
    if (!requireInput()) { return; }
    var res = parseDetailed(UI.input.value);
    if (!res.ok) { showParseError(res.error, UI.input, ''); return; }
    var pretty = formatJson(res.value, UI.indentSel.value);
    var st = jsonStats(res.value);
    clearResult();
    showCode(pretty, pretty.length + ' 字符', { highlight: true, ext: 'json' });
    setStatus('ok', '✓ JSON 语法正确 · ' + st.keys + ' 个键 · ' + st.arrays + ' 个数组 · 最大深度 ' + st.depth);
  }

  function doView() {
    if (!requireInput()) { return; }
    var res = parseDetailed(UI.input.value);
    if (!res.ok) { showParseError(res.error, UI.input, ''); return; }
    var pretty = formatJson(res.value, UI.indentSel.value);
    var st = jsonStats(res.value);
    clearResult();
    state.outText = pretty;
    state.outExt = 'json';
    UI.resultBox.hidden = false;
    UI.resultMeta.textContent = st.keys + ' 个键 · ' + st.arrays + ' 个数组 · 最大深度 ' + st.depth;
    renderTree(res.value);
    updateResultTools();
    setStatus('ok', '✓ 已生成折叠视图 · 点节点前的三角可以展开 / 收起');
  }

  function doColor() {
    if (!requireInput()) { return; }
    var res = parseDetailed(UI.input.value);
    if (!res.ok) { showParseError(res.error, UI.input, ''); return; }
    var src = UI.input.value;
    clearResult();
    showCode(src, '语法正确 · 已着色', { highlight: true, ext: 'json' });
    setStatus('ok', '✓ JSON 语法正确，已按原文排版着色');
  }

  function doCompressEscape() {
    if (!requireInput()) { return; }
    var res = parseDetailed(UI.input.value);
    if (!res.ok) { showParseError(res.error, UI.input, ''); return; }
    var mini = minify(res.value);
    var esc = escapeText(mini);
    clearResult();
    showCode(esc, '压缩并转义 · ' + esc.length + ' 字符', { ext: 'txt' });
    setStatus('ok', '✓ 已压缩为一行并转义（' + mini.length + ' → ' + esc.length + ' 字符）');
  }

  function opMinify() {
    if (!requireInput()) { return; }
    var res = parseDetailed(UI.input.value);
    if (!res.ok) { showParseError(res.error, UI.input, ''); return; }
    var mini = minify(res.value);
    clearResult();
    showCode(mini, mini.length + ' 字符', { highlight: true, ext: 'json' });
    setStatus('ok', '✓ 已压缩为一行，共 ' + mini.length + ' 字符');
  }

  function opEscape() {
    if (!requireInput()) { return; }
    var src = UI.input.value;
    var esc = escapeText(src);
    clearResult();
    showCode(esc, '转义 · ' + esc.length + ' 字符', { ext: 'txt' });
    setStatus('ok', '✓ 已转义（' + src.length + ' → ' + esc.length + ' 字符），可点「复制结果」');
  }

  function opUnescape() {
    if (!requireInput()) { return; }
    var src = UI.input.value;
    var un = unescapeText(src);
    if (un === src) {
      clearResult();
      setStatus('info', '内容里没有需要去转义的字符');
      return;
    }
    var looksJson = parseDetailed(un).ok;
    clearResult();
    showCode(un, (looksJson ? '去转义 · JSON 语法正确 · ' : '去转义 · ') + un.length + ' 字符', {
      highlight: looksJson, ext: looksJson ? 'json' : 'txt'
    });
    if (looksJson) { state.outExt = 'json'; }
    setStatus('ok', looksJson ? '✓ 已去转义，结果是合法 JSON，可以再点「校验 / 格式化」' : '✓ 已去转义，共 ' + un.length + ' 字符');
  }

  function opZhToUnicode() {
    if (!requireInput()) { return; }
    var src = UI.input.value;
    var out = zhToUnicode(src);
    if (out === src) {
      clearResult();
      setStatus('info', '内容里没有中文或其他非 ASCII 字符，无需转换');
      return;
    }
    var okJson = parseDetailed(out).ok;
    clearResult();
    showCode(out, '中文转 Unicode' + (okJson ? ' · JSON 语法正确' : '') + ' · ' + out.length + ' 字符', {
      highlight: okJson, ext: okJson ? 'json' : 'txt'
    });
    setStatus('ok', '✓ 已把非 ASCII 字符转成 \\uXXXX' + (okJson ? '，仍是合法 JSON' : ''));
  }

  function opUnicodeToZh() {
    if (!requireInput()) { return; }
    var src = UI.input.value;
    var out = unicodeToZh(src);
    if (out === src) {
      clearResult();
      setStatus('info', '内容里没有 \\uXXXX 形式的 Unicode 转义');
      return;
    }
    var okJson = parseDetailed(out).ok;
    clearResult();
    showCode(out, 'Unicode 转中文' + (okJson ? ' · JSON 语法正确' : '') + ' · ' + out.length + ' 字符', {
      highlight: okJson, ext: okJson ? 'json' : 'txt'
    });
    setStatus('ok', '✓ 已把 \\uXXXX 还原成中文' + (okJson ? '，仍是合法 JSON' : ''));
  }

  function doXml() {
    if (!requireInput()) { return; }
    if (state.xmlDir === 'x2j') {
      var xres = xmlToJson(UI.input.value);
      if (!xres.ok) {
        var err = xres.error;
        clearResult();
        setStatus('err', '✗ XML 解析失败（第 ' + err.line + ' 行，第 ' + err.col + ' 列）：' + err.message);
        UI.input.focus();
        try { UI.input.setSelectionRange(err.pos, err.pos); } catch (e) { /* 忽略 */ }
        return;
      }
      var pretty = formatJson(xres.value, UI.indentSel.value);
      clearResult();
      showCode(pretty, '已转为 JSON', { highlight: true, ext: 'json' });
      setStatus('ok', '✓ XML 已转换为 JSON，文本值都保留为字符串；可以再点「校验 / 格式化」');
      return;
    }
    var res = parseDetailed(UI.input.value);
    if (!res.ok) { showParseError(res.error, UI.input, ''); return; }
    var rootName = (UI.xmlRoot.value || '').trim() || 'root';
    var out = jsonToXml(res.value, rootName);
    clearResult();
    showCode(out.xml, 'XML · 根节点 <' + out.root + '>', { ext: 'xml' });
    if (out.renamed > 0) {
      setStatus('warn', '✓ 已转为 XML（有 ' + out.renamed + ' 个不合法的标签名已替换为下划线），根节点 <' + out.root + '>');
    } else {
      setStatus('ok', '✓ 已转为 XML，根节点 <' + out.root + '>');
    }
  }

  function doEntity() {
    if (!requireInput()) { return; }
    var res = parseDetailed(UI.input.value);
    if (!res.ok) { showParseError(res.error, UI.input, ''); return; }
    var lang = UI.entityLang.value;
    var root = (UI.entityRoot.value || '').trim() || 'Root';
    var gen = generateEntity(res.value, lang, root);
    if (!gen.ok) {
      clearResult();
      setStatus('err', '✗ ' + gen.error);
      return;
    }
    clearResult();
    showCode(gen.code, gen.langLabel + ' · ' + gen.className + ' · 共 ' + gen.classCount + ' 个类', { ext: gen.ext, name: gen.fileName });
    state.outName = gen.fileName || '';
    if (gen.limited) {
      setStatus('warn', '✓ 已生成 ' + gen.langLabel + ' 实体（类超过 ' + MAX_ENTITY_CLASSES + ' 个上限，后面的结构用 any / Object 代替）');
    } else {
      setStatus('ok', '✓ 已生成 ' + gen.langLabel + ' 实体，共 ' + gen.classCount + ' 个类');
    }
  }

  function doCompare() {
    if (!requireInput()) { return; }
    if (!UI.inputB.value.trim()) {
      setStatus('warn', '请在下方的「对比 JSON B」输入框粘贴第二个 JSON');
      UI.inputB.focus();
      return;
    }
    var a = parseDetailed(UI.input.value);
    if (!a.ok) { showParseError(a.error, UI.input, 'JSON A'); return; }
    var b = parseDetailed(UI.inputB.value);
    if (!b.ok) { showParseError(b.error, UI.inputB, 'JSON B'); return; }
    var result = diffJson(a.value, b.value);
    var txt = diffText(result);
    clearResult();
    state.outText = txt;
    state.outExt = 'txt';
    state.outName = '';
    UI.resultBox.hidden = false;
    var diffCount = result.stats.added + result.stats.removed + result.stats.changed;
    UI.resultMeta.textContent = diffCount ? '共 ' + diffCount + ' 处差异' : '完全一致';
    renderDiff(result);
    state.outExt = 'txt';
    updateResultTools();
    if (!diffCount) {
      setStatus('ok', '✓ 两个 JSON 完全一致 · 共 ' + result.stats.same + ' 个相同的值');
    } else {
      setStatus('ok', '✓ 对比完成：新增 ' + result.stats.added + ' · 删除 ' + result.stats.removed + ' · 修改 ' + result.stats.changed + ' · 相同 ' + result.stats.same);
    }
  }

  function runPrimary() {
    if (state.mode === 'parse') { doFormat(); } else if (state.mode === 'view') { doView(); } else if (state.mode === 'color') { doColor(); } else if (state.mode === 'compress') { doCompressEscape(); } else if (state.mode === 'xml') { doXml(); } else if (state.mode === 'entity') { doEntity(); } else if (state.mode === 'compare') { doCompare(); }
  }

  /* ------------------------- 复制 / 保存 / 清空 ------------------------- */

  function copyFallback(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  function copyText(text, done) {
    try {
      if (global.navigator && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(copyFallback(text)); });
        return;
      }
    } catch (e) { /* 走兜底 */ }
    done(copyFallback(text));
  }

  function copyResult() {
    if (!state.outText) {
      setStatus('warn', '还没有结果可复制，请先点上面的功能按钮');
      return;
    }
    var text = state.outText;
    copyText(text, function (ok) {
      if (ok) {
        toast('已复制到剪贴板');
        setStatus('ok', '✓ 已复制 ' + text.length + ' 个字符到剪贴板');
      } else {
        setStatus('err', '✗ 复制失败，请手动选中结果复制');
      }
    });
  }

  function clearAll() {
    UI.input.value = '';
    UI.inputB.value = '';
    clearResult();
    updateGutter();
    lsDel(K.input);
    lsDel(K.inputB);
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
    setStatus('info', '已清空输入和结果');
    UI.input.focus();
  }

  var EXT_NAMES = { json: 'data.json', xml: 'data.xml', txt: 'result.txt', java: 'Root.java', py: 'model.py', ts: 'model.ts', go: 'model.go', cs: 'Model.cs' };

  function saveLocal() {
    var text = state.outText;
    if (!text) {
      text = UI.input.value;
      if (!text.trim()) {
        setStatus('warn', '没有可保存的内容，请先输入或生成结果');
        return;
      }
    }
    var name = state.outName || EXT_NAMES[state.outExt] || 'data.json';
    name = String(name).replace(/[\\/:*?"<>|\r\n]+/g, '_');
    if (!name) { name = 'data.json'; }
    try {
      var URL_ = global.URL || global.webkitURL;
      var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      var url = URL_.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { try { URL_.revokeObjectURL(url); } catch (e) { /* 忽略 */ } }, 1000);
      toast('已保存为 ' + name);
      setStatus('ok', '✓ 已保存到本地下载：' + name);
    } catch (e) {
      setStatus('err', '✗ 保存失败：' + String((e && e.message) || e));
    }
  }

  /* ------------------------- 示例数据 ------------------------- */

  function sampleA() {
    return {
      name: '阅读助手', version: 2, active: true,
      tags: ['学习', '知识库', 'JSON'],
      owner: { id: 1001, nickname: '小明', email: 'xiaoming@example.com' },
      items: [
        { id: 1, title: '如何阅读一本书', done: false, score: 4.5 },
        { id: 2, title: '思考，快与慢', done: true, score: 4.8 }
      ],
      meta: null
    };
  }
  function sampleB() {
    return {
      name: '阅读助手', version: 3,
      tags: ['学习', '知识库', 'JSON'],
      owner: { id: 1001, nickname: '小明', email: 'xiaoming@example.com' },
      items: [
        { id: 1, title: '如何阅读一本书', done: false, score: 4.5 },
        { id: 2, title: '思考，快与慢', done: false, score: 4.9 },
        { id: 3, title: '模型思维', done: false, score: 4.6 }
      ],
      meta: null,
      updated: '2026-12-27'
    };
  }
  var SAMPLE_XML = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<root>\n' +
    '  <name>阅读助手</name>\n' +
    '  <version>2</version>\n' +
    '  <active>true</active>\n' +
    '  <tags>学习</tags>\n' +
    '  <tags>知识库</tags>\n' +
    '  <owner id="1001">\n' +
    '    <nickname>小明</nickname>\n' +
    '    <email>xiaoming@example.com</email>\n' +
    '  </owner>\n' +
    '</root>';

  function fillSample() {
    if (state.mode === 'xml' && state.xmlDir === 'x2j') {
      UI.input.value = SAMPLE_XML;
      UI.inputB.value = '';
      updateGutter();
      saveDraftNow();
      clearResult();
      setStatus('info', '已填入示例 XML，点「XML 转 JSON」试试');
      UI.input.scrollTop = 0;
      return;
    }
    UI.input.value = JSON.stringify(sampleA(), null, 2);
    if (state.mode === 'compare') {
      UI.inputB.value = JSON.stringify(sampleB(), null, 2);
    }
    updateGutter();
    saveDraftNow();
    clearResult();
    setStatus('info', state.mode === 'compare' ? '已填入两份示例 JSON，点「开始对比」试试' : '已填入示例，点上方主按钮运行');
    UI.input.scrollTop = 0;
  }

  /* ------------------------- 模式 / 选项 ------------------------- */

  function syncXmlDir() {
    var btns = UI.xmlDir ? UI.xmlDir.querySelectorAll('button[data-dir]') : [];
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].getAttribute('data-dir') === state.xmlDir) { btns[i].classList.add('on'); } else { btns[i].classList.remove('on'); }
    }
  }

  function updatePrimaryLabel() {
    var btn = $('btnFormat');
    if (!btn) { return; }
    if (state.mode === 'xml') {
      btn.textContent = state.xmlDir === 'x2j' ? 'XML 转 JSON' : 'JSON 转 XML';
    } else {
      btn.textContent = MODES[state.mode].primary;
    }
    var ph = '在这里粘贴 JSON…';
    if (state.mode === 'xml' && state.xmlDir === 'x2j') { ph = '在这里粘贴 XML…'; } else if (state.mode === 'compare') { ph = '在这里粘贴 JSON A…'; }
    UI.input.setAttribute('placeholder', ph);
  }

  function setMode(mode) {
    if (!MODES[mode]) { mode = 'parse'; }
    state.mode = mode;
    var tabs = document.querySelectorAll('#tabs .tab');
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute('data-mode') === mode;
      if (on) { tabs[i].classList.add('is-on'); } else { tabs[i].classList.remove('is-on'); }
      tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    var m = MODES[mode];
    $('modeTitle').textContent = m.title;
    $('modeDesc').textContent = m.desc;
    $('optIndent').hidden = !(mode === 'parse' || mode === 'view' || mode === 'xml');
    $('optXml').hidden = mode !== 'xml';
    $('optEntity').hidden = mode !== 'entity';
    $('compareBox').hidden = mode !== 'compare';
    updatePrimaryLabel();
    clearResult();
    setStatus('', '');
    lsSet(K.mode, mode);
  }

  function bindTabs() {
    var tabs = document.querySelectorAll('#tabs .tab');
    for (var i = 0; i < tabs.length; i++) {
      (function (tab) {
        tab.addEventListener('click', function () { setMode(tab.getAttribute('data-mode')); });
      })(tabs[i]);
    }
  }

  function bindToolbar() {
    function on(id, fn) {
      var b = $(id);
      if (b) { b.addEventListener('click', fn); }
    }
    on('btnFormat', runPrimary);
    on('btnMinify', opMinify);
    on('btnEscape', opEscape);
    on('btnUnescape', opUnescape);
    on('btnUnicode', opZhToUnicode);
    on('btnZh', opUnicodeToZh);
    on('btnCopy', copyResult);
    on('btnClear', clearAll);
    on('btnSave', saveLocal);
    var sample = $('sampleBtn');
    if (sample) { sample.addEventListener('click', fillSample); }
  }

  function bindOptions() {
    UI.indentSel.addEventListener('change', function () {
      lsSet(K.indent, UI.indentSel.value);
    });
    UI.entityLang.addEventListener('change', function () {
      lsSet(K.entityLang, UI.entityLang.value);
    });
    if (UI.xmlDir) {
      var btns = UI.xmlDir.querySelectorAll('button[data-dir]');
      for (var i = 0; i < btns.length; i++) {
        (function (b) {
          b.addEventListener('click', function () {
            var d = b.getAttribute('data-dir');
            if (d !== 'j2x' && d !== 'x2j') { return; }
            state.xmlDir = d;
            syncXmlDir();
            lsSet(K.xmlDir, d);
            updatePrimaryLabel();
            clearResult();
            setStatus('', '');
          });
        })(btns[i]);
      }
    }
  }

  function init() {
    UI = {
      input: $('input'),
      inputB: $('inputB'),
      gutter: $('gutter'),
      status: $('status'),
      resultBox: $('resultBox'),
      resultBody: $('resultBody'),
      resultMeta: $('resultMeta'),
      resultTools: $('resultTools'),
      indentSel: $('indentSel'),
      xmlRoot: $('xmlRoot'),
      entityLang: $('entityLang'),
      entityRoot: $('entityRoot'),
      xmlDir: $('xmlDir')
    };
    if (!UI.input || !UI.resultBox || !UI.indentSel || !UI.entityLang || !UI.inputB) { return; }

    // 恢复草稿和上次的设置
    var draft = lsGet(K.input);
    if (draft) { UI.input.value = draft; }
    var draftB = lsGet(K.inputB);
    if (draftB) { UI.inputB.value = draftB; }
    var savedIndent = lsGet(K.indent);
    if (savedIndent) {
      for (var i = 0; i < UI.indentSel.options.length; i++) {
        if (UI.indentSel.options[i].value === savedIndent) { UI.indentSel.value = savedIndent; break; }
      }
    }
    var savedLang = lsGet(K.entityLang);
    if (savedLang) {
      for (var j = 0; j < UI.entityLang.options.length; j++) {
        if (UI.entityLang.options[j].value === savedLang) { UI.entityLang.value = savedLang; break; }
      }
    }
    var savedDir = lsGet(K.xmlDir);
    if (savedDir === 'j2x' || savedDir === 'x2j') { state.xmlDir = savedDir; }
    syncXmlDir();

    bindTabs();
    bindToolbar();
    bindOptions();

    UI.input.addEventListener('input', function () { updateGutter(); saveDraftSoon(); });
    UI.input.addEventListener('scroll', function () { UI.gutter.scrollTop = UI.input.scrollTop; });
    UI.input.addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        runPrimary();
        return;
      }
      if (ev.key === 'Tab' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault();
        insertAtCursor(UI.input, '  ');
      }
    });
    UI.inputB.addEventListener('input', function () { saveDraftSoon(); });
    UI.inputB.addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        runPrimary();
      }
    });

    updateGutter();
    initResizer();

    var savedMode = lsGet(K.mode);
    setMode(savedMode && MODES[savedMode] ? savedMode : 'parse');
    if (!draft) {
      setStatus('info', '在上方粘贴 JSON，选好顶部功能后点主按钮；也可以点「填入示例」先试试');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
