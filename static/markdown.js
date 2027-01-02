/* 公共 Markdown 渲染器（window.TBMarkdown）：全部用 DOM API 生成，不拼 HTML 字符串。
   覆盖标题 / 加粗 / 斜体 / 删除线 / 行内代码 / 代码块 / 列表 / 引用 / 分隔线 /
   链接 / 表格 / 图片占位；options.cite(n) 返回节点时把 [n] 渲染成引用标记。 */
(function () {
  'use strict';

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (text != null) { node.textContent = text; }
    return node;
  }

  function safeUrl(url) {
    url = String(url || '').trim();
    return /^https?:\/\/[^\s)]+$/i.test(url) ? url : '';
  }

  /* ---------- 代码块：VS Code 深色风格 + 轻量语法高亮 ---------- */
  function wordSet(words) {
    var map = {};
    String(words || '').split(/\s+/).forEach(function (w) {
      if (w) { map[w] = 1; }
    });
    return map;
  }

  var LANG_ALIASES = {
    js: 'javascript', jsx: 'javascript', ts: 'javascript', tsx: 'javascript',
    javascript: 'javascript', typescript: 'javascript', node: 'javascript',
    py: 'python', python: 'python',
    java: 'java', kt: 'java', kotlin: 'java', scala: 'java', groovy: 'java',
    c: 'c', h: 'c', cpp: 'c', 'c++': 'c', cc: 'c', cxx: 'c', hpp: 'c',
    cs: 'csharp', csharp: 'csharp',
    go: 'go', golang: 'go', rust: 'rust', rs: 'rust', swift: 'java', php: 'php',
    sql: 'sql', mysql: 'sql', postgres: 'sql', postgresql: 'sql', sqlite: 'sql',
    sh: 'shell', bash: 'shell', shell: 'shell', zsh: 'shell',
    powershell: 'shell', ps1: 'shell',
    json: 'json', jsonc: 'json', yaml: 'yaml', yml: 'yaml',
    html: 'markup', htm: 'markup', xml: 'markup', svg: 'markup', vue: 'markup',
    css: 'css', scss: 'css', less: 'css',
    md: 'text', markdown: 'text', txt: 'text', text: 'text', plaintext: 'text'
  };

  var LANG_LABELS = {
    javascript: 'JavaScript', typescript: 'TypeScript', js: 'JavaScript', jsx: 'JSX',
    ts: 'TypeScript', tsx: 'TSX', node: 'Node.js',
    python: 'Python', py: 'Python', java: 'Java', kotlin: 'Kotlin', kt: 'Kotlin',
    scala: 'Scala', groovy: 'Groovy', c: 'C', cpp: 'C++', 'c++': 'C++', cc: 'C++',
    cs: 'C#', csharp: 'C#', go: 'Go', golang: 'Go', rust: 'Rust', rs: 'Rust',
    swift: 'Swift', php: 'PHP', sql: 'SQL', mysql: 'SQL', postgres: 'SQL',
    postgresql: 'SQL', sqlite: 'SQL',
    sh: 'Shell', bash: 'Shell', shell: 'Shell', zsh: 'Shell',
    powershell: 'PowerShell', ps1: 'PowerShell',
    json: 'JSON', jsonc: 'JSONC', yaml: 'YAML', yml: 'YAML',
    html: 'HTML', htm: 'HTML', xml: 'XML', svg: 'SVG', vue: 'Vue',
    css: 'CSS', scss: 'SCSS', less: 'Less',
    md: 'Markdown', markdown: 'Markdown', txt: '纯文本', text: '纯文本', plaintext: '纯文本'
  };

  var KEYWORDS = {
    java: wordSet('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits yield'),
    python: wordSet('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'),
    javascript: wordSet('as async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new null of return set static super switch this throw true try typeof undefined var void while with yield interface type enum implements namespace declare readonly public private protected'),
    c: wordSet('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while class public private protected virtual override final new delete using namespace template typename bool true false nullptr try catch throw constexpr'),
    csharp: wordSet('abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while yield'),
    go: wordSet('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil'),
    rust: wordSet('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'),
    sql: wordSet('add all alter and any as asc between by case check column constraint create database default delete desc distinct drop else end exists foreign from full group having in index inner insert into is join key left like limit not null on or order outer primary references right select set table then union unique update values view when where with'),
    shell: wordSet('if then else elif fi for while do done case esac function in select until return break continue local export readonly declare typeset unset shift trap source alias echo cd pwd exit true false'),
    php: wordSet('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield true false null'),
    yaml: wordSet('true false null yes no on off'),
    markup: {},
    css: wordSet('important media supports keyframes import from to and not only screen print'),
    json: {},
    text: {}
  };

  var CONTROLS = {
    java: wordSet('break case catch continue default do else finally for if new return switch throw throws try while'),
    python: wordSet('and assert break continue elif else except finally for from if import in is lambda not or pass raise return try while with yield match case'),
    javascript: wordSet('break case catch continue default do else finally for if return switch throw try while'),
    c: wordSet('break case continue default do else for goto if return switch while'),
    csharp: wordSet('break case catch continue default do else finally for foreach if return switch throw try while'),
    go: wordSet('break case continue default defer else fallthrough for go goto if range return select switch'),
    rust: wordSet('break continue else for if loop match return while'),
    sql: wordSet(''),
    shell: wordSet('if then else elif fi for while do done case esac until select'),
    php: wordSet('break case catch continue default do else elseif finally for foreach if return switch throw try while'),
    yaml: {}, markup: {}, css: {}, json: {}, text: {}
  };

  var LITERALS = {
    java: wordSet('true false null'),
    python: wordSet('true false none'),
    javascript: wordSet('true false null undefined nan'),
    c: wordSet('true false null nullptr'),
    csharp: wordSet('true false null'),
    go: wordSet('true false nil'),
    rust: wordSet('true false'),
    sql: wordSet('true false null'),
    shell: wordSet('true false'),
    php: wordSet('true false null'),
    yaml: wordSet('true false null yes no on off'),
    markup: {}, css: {}, json: wordSet('true false null'), text: {}
  };

  function tokenPatterns(family) {
    var comments = [];
    if (family === 'markup') {
      comments.push('<!--[\\s\\S]*?-->');
    } else if (family === 'python' || family === 'shell' || family === 'yaml') {
      comments.push('#[^\\n]*');
    } else if (family === 'sql') {
      comments.push('--[^\\n]*');
      comments.push('/\\*[\\s\\S]*?\\*/');
    } else if (family === 'css') {
      comments.push('/\\*[\\s\\S]*?\\*/');
    } else {
      comments.push('//[^\\n]*');
      comments.push('/\\*[\\s\\S]*?\\*/');
      if (family === 'php') { comments.push('#[^\\n]*'); }
    }
    if (family === 'markup') {
      comments.push('<\\/?[A-Za-z][\\w:-]*');
    }
    return comments;
  }

  function tokenClass(tok, family, code, nextIndex) {
    var first = tok.charAt(0);
    if (tok.indexOf('<!--') === 0 || tok.indexOf('/*') === 0 ||
        (tok.length > 1 && ((tok.charAt(0) === '/' && tok.charAt(1) === '/') ||
          (tok.charAt(0) === '-' && tok.charAt(1) === '-') ||
          (tok.charAt(0) === '#' && family !== 'css' && family !== 'markup')))) {
      return 'md-tok-comment';
    }
    if (first === '"' || first === "'" || first === '`') { return 'md-tok-string'; }
    if (first === '<') { return 'md-tok-keyword'; }
    if (/^\d/.test(tok)) { return 'md-tok-number'; }
    var lower = tok.toLowerCase();
    var kws = KEYWORDS[family] || {};
    if (kws[lower]) {
      var ctrl = CONTROLS[family] || {};
      return ctrl[lower] ? 'md-tok-control' : 'md-tok-keyword';
    }
    var lits = LITERALS[family] || {};
    if (lits[lower]) { return 'md-tok-literal'; }
    if (/^[A-Z][A-Za-z0-9_$]*$/.test(tok)) { return 'md-tok-type'; }
    if (/^\s*\(/.test(code.slice(nextIndex, nextIndex + 24))) { return 'md-tok-fn'; }
    return '';
  }

  function codeTokenRegex(family) {
    var patterns = tokenPatterns(family).concat([
      '"""[\\s\\S]*?"""',
      "'''[\\s\\S]*?'''",
      '"(?:\\\\.|[^"\\\\\\n])*"',
      "'(?:\\\\.|[^'\\\\\\n])*'",
      '`(?:\\\\.|[^`\\\\])*`',
      '\\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?)[fFdDlLuU]?\\b',
      '[A-Za-z_$][\\w$]*'
    ]);
    return new RegExp(patterns.join('|'), 'g');
  }

  function tokenizeCode(code, family) {
    if (family === 'text' || !family) {
      return [{ text: code, cls: '' }];
    }
    var re = codeTokenRegex(family);
    var tokens = [];
    var last = 0;
    var m;
    while ((m = re.exec(code))) {
      if (m.index > last) {
        tokens.push({ text: code.slice(last, m.index), cls: '' });
      }
      var tok = m[0];
      if (tok) {
        tokens.push({
          text: tok,
          cls: tokenClass(tok, family, code, re.lastIndex)
        });
      }
      last = re.lastIndex;
    }
    if (last < code.length) {
      tokens.push({ text: code.slice(last), cls: '' });
    }
    return tokens;
  }

  function appendHighlightedCode(codeEl, code, family) {
    var tokens = tokenizeCode(code, family);
    var line = el('span', 'md-code-line');
    function pushLine() {
      codeEl.appendChild(line);
      line = el('span', 'md-code-line');
    }
    tokens.forEach(function (tok) {
      var parts = tok.text.split('\n');
      for (var k = 0; k < parts.length; k++) {
        if (k > 0) { pushLine(); }
        if (!parts[k]) { continue; }
        if (tok.cls) {
          line.appendChild(el('span', tok.cls, parts[k]));
        } else {
          line.appendChild(document.createTextNode(parts[k]));
        }
      }
    });
    if (line.childNodes.length || !codeEl.childNodes.length) {
      codeEl.appendChild(line);
    }
  }

  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand && document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) {
      return false;
    }
  }

  function wireCopy(btn, text) {
    var timer = null;
    function mark(ok) {
      btn.textContent = ok ? '已复制' : '复制失败';
      btn.classList.toggle('copied', !!ok);
      if (timer) { clearTimeout(timer); }
      timer = setTimeout(function () {
        btn.textContent = '复制';
        btn.classList.remove('copied');
      }, 1600);
    }
    btn.addEventListener('click', function () {
      var p;
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        p = navigator.clipboard.writeText(text).then(function () { return true; },
          function () { return legacyCopy(text); });
      } else {
        p = Promise.resolve(legacyCopy(text));
      }
      p.then(mark, function () { mark(false); });
    });
  }

  function appendCodeBlock(container, code, info) {
    var raw = String(info || '').trim().split(/\s+/)[0] || '';
    var key = raw.toLowerCase();
    var family = LANG_ALIASES[key] || (key ? 'generic' : 'text');
    var label = LANG_LABELS[key] || (raw ? raw.slice(0, 24) : '纯文本');
    var box = el('div', 'md-codebox');
    box.setAttribute('data-lang', family);
    var bar = el('div', 'md-codebar');
    bar.appendChild(el('span', 'md-codelang', label));
    var copy = el('button', 'md-copy', '复制');
    copy.type = 'button';
    copy.setAttribute('aria-label', '复制代码');
    wireCopy(copy, code);
    bar.appendChild(copy);
    box.appendChild(bar);
    var pre = el('pre', 'md-pre');
    var codeEl = el('code', 'md-pre-code');
    appendHighlightedCode(codeEl, code, family);
    pre.appendChild(codeEl);
    box.appendChild(pre);
    container.appendChild(box);
  }

  /* 行内语法：加粗 / 斜体 / 删除线 / 行内代码 / 链接 / 图片占位 / [n] 引用。
     未闭合的标记按原文显示，不会吞字。 */
  function inline(parent, text, cite) {
    var i = 0;
    var len = text.length;
    var buf = '';
    function flush() {
      if (buf) {
        parent.appendChild(document.createTextNode(buf));
        buf = '';
      }
    }
    function findClose(from, marker) {
      var search = from;
      while (search < len) {
        var idx = text.indexOf(marker, search);
        if (idx < 0) { return -1; }
        var inner = text.slice(from, idx);
        if (inner && inner.indexOf('\n') < 0 &&
            !/\s/.test(inner.charAt(inner.length - 1)) &&
            (marker.length > 1 || (text.charAt(idx + 1) !== marker && text.charAt(idx - 1) !== marker))) {
          return idx;
        }
        search = idx + marker.length;
      }
      return -1;
    }
    while (i < len) {
      var ch = text.charAt(i);
      if (ch === '\n') {
        flush();
        parent.appendChild(document.createElement('br'));
        i += 1;
        continue;
      }
      if (ch === '\\' && i + 1 < len && /[\\`*_{}\[\]()#+\-.!~>|]/.test(text.charAt(i + 1))) {
        buf += text.charAt(i + 1);
        i += 2;
        continue;
      }
      if (ch === '`') {
        var codeEnd = text.indexOf('`', i + 1);
        if (codeEnd > i + 1 && text.slice(i + 1, codeEnd).indexOf('\n') < 0) {
          flush();
          parent.appendChild(el('code', 'md-code', text.slice(i + 1, codeEnd)));
          i = codeEnd + 1;
          continue;
        }
      }
      var two = text.substr(i, 2);
      if (two === '**' || two === '__' || two === '~~') {
        var strongEnd = -1;
        if (i + 2 < len && !/\s/.test(text.charAt(i + 2))) {
          strongEnd = findClose(i + 2, two);
        }
        if (strongEnd > i + 2) {
          flush();
          var strong = document.createElement(two === '~~' ? 'del' : 'strong');
          inline(strong, text.slice(i + 2, strongEnd), cite);
          parent.appendChild(strong);
          i = strongEnd + 2;
          continue;
        }
      }
      if (ch === '*' || ch === '_') {
        var nextCh = i + 1 < len ? text.charAt(i + 1) : '';
        var prevCh = i > 0 ? text.charAt(i - 1) : '';
        if (nextCh && !/\s/.test(nextCh) && two !== '**' && two !== '__' &&
            !(ch === '_' && /[A-Za-z0-9]/.test(prevCh))) {
          var emEnd = findClose(i + 1, ch);
          if (emEnd > i + 1) {
            flush();
            var em = document.createElement('em');
            inline(em, text.slice(i + 1, emEnd), cite);
            parent.appendChild(em);
            i = emEnd + 1;
            continue;
          }
        }
      }
      if (two === '![') {
        var imgM = /^!\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/.exec(text.slice(i));
        if (imgM) {
          flush();
          parent.appendChild(el('span', 'md-image-ref',
            '[图片' + (imgM[1] ? '：' + imgM[1] : '') + ']'));
          i += imgM[0].length;
          continue;
        }
      }
      if (ch === '[') {
        var linkM = /^\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/.exec(text.slice(i));
        if (linkM && safeUrl(linkM[2])) {
          flush();
          var a = document.createElement('a');
          a.className = 'md-link';
          a.href = linkM[2];
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          inline(a, linkM[1], cite);
          parent.appendChild(a);
          i += linkM[0].length;
          continue;
        }
        if (cite) {
          var citeM = /^\[(\d{1,3})\]/.exec(text.slice(i));
          if (citeM) {
            var node = cite(citeM[1]);
            if (node) {
              flush();
              parent.appendChild(node);
              i += citeM[0].length;
              continue;
            }
          }
        }
      }
      buf += ch;
      i += 1;
    }
    flush();
  }

  function isHr(line) {
    return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
  }

  function listMatch(line) {
    if (isHr(line)) { return null; }
    var m = /^(\s{0,4})([-*+])\s+(.*)$/.exec(line);
    if (m) { return { ordered: false, text: m[3] }; }
    m = /^(\s{0,4})(\d{1,3})[.)]\s+(.*)$/.exec(line);
    if (m) { return { ordered: true, text: m[3], num: parseInt(m[2], 10) }; }
    return null;
  }

  function blockStart(line) {
    if (!line.trim()) { return true; }
    if (isHr(line)) { return true; }
    if (/^\s{0,3}(```|~~~)/.test(line)) { return true; }
    if (/^\s{0,3}#{1,6}\s+/.test(line)) { return true; }
    if (/^\s{0,3}>\s?/.test(line)) { return true; }
    if (listMatch(line)) { return true; }
    return false;
  }

  function isTableRow(line) {
    return String(line || '').indexOf('|') >= 0;
  }

  function isTableSep(line) {
    var text = String(line || '').trim();
    if (text.indexOf('-') < 0 || text.indexOf('|') < 0) { return false; }
    return /^\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+\|?$/.test(text);
  }

  function splitRow(line) {
    var text = String(line || '').trim();
    if (text.charAt(0) === '|') { text = text.slice(1); }
    if (text.charAt(text.length - 1) === '|') { text = text.slice(0, -1); }
    return text.split('|').map(function (cell) { return cell.trim(); });
  }

  function appendTable(container, headLine, sepLine, rowLines, cite) {
    var headCells = splitRow(headLine);
    var aligns = splitRow(sepLine).map(function (cell) {
      var left = cell.charAt(0) === ':';
      var right = cell.charAt(cell.length - 1) === ':';
      return left && right ? 'center' : (right ? 'right' : (left ? 'left' : ''));
    });
    var wrap = el('div', 'md-table-wrap');
    var table = el('table', 'md-table');
    var thead = document.createElement('thead');
    var headRow = document.createElement('tr');
    headCells.forEach(function (cell, ci) {
      var th = document.createElement('th');
      if (aligns[ci]) { th.style.textAlign = aligns[ci]; }
      inline(th, cell, cite);
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);
    if (rowLines.length) {
      var tbody = document.createElement('tbody');
      rowLines.forEach(function (line) {
        var cells = splitRow(line);
        var tr = document.createElement('tr');
        for (var ci = 0; ci < headCells.length; ci++) {
          var td = document.createElement('td');
          if (aligns[ci]) { td.style.textAlign = aligns[ci]; }
          inline(td, cells[ci] || '', cite);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
    }
    wrap.appendChild(table);
    container.appendChild(wrap);
  }

  /* 块级语法：代码块 / 标题 / 分隔线 / 引用 / 表格 / 列表 / 段落。 */
  function blocks(container, text, cite) {
    var src = String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var lines = src.split('\n');
    var total = lines.length;
    var i = 0;
    while (i < total) {
      var line = lines[i];
      if (!line.trim()) { i += 1; continue; }
      var fence = /^\s{0,3}(```+|~~~+)\s*([^\n]*)$/.exec(line);
      if (fence) {
        var fch = fence[1].charAt(0);
        var closeRe = new RegExp('^\\s{0,3}' + (fch === '`' ? '`' : '~') + '{3,}\\s*$');
        var codeLines = [];
        i += 1;
        while (i < total) {
          if (closeRe.test(lines[i])) { i += 1; break; }
          codeLines.push(lines[i]);
          i += 1;
        }
        appendCodeBlock(container, codeLines.join('\n'), fence[2]);
        continue;
      }
      var hm = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (hm) {
        var lvl = Math.min(6, hm[1].length);
        var tag = lvl <= 2 ? 'h3' : (lvl === 3 ? 'h4' : 'h5');
        var h = el(tag, 'md-h md-h' + lvl);
        inline(h, hm[2], cite);
        container.appendChild(h);
        i += 1;
        continue;
      }
      if (isHr(line)) {
        container.appendChild(el('hr', 'md-hr'));
        i += 1;
        continue;
      }
      if (/^\s{0,3}>\s?/.test(line)) {
        var quoteLines = [];
        while (i < total && /^\s{0,3}>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
          i += 1;
        }
        var bq = el('blockquote', 'md-quote');
        blocks(bq, quoteLines.join('\n'), cite);
        container.appendChild(bq);
        continue;
      }
      if (i + 1 < total && isTableRow(line) && isTableSep(lines[i + 1])) {
        var headLine = line;
        var sepLine = lines[i + 1];
        var rowLines = [];
        i += 2;
        while (i < total && lines[i].trim() && isTableRow(lines[i])) {
          rowLines.push(lines[i]);
          i += 1;
        }
        appendTable(container, headLine, sepLine, rowLines, cite);
        continue;
      }
      var item0 = listMatch(line);
      if (item0) {
        var ordered = item0.ordered;
        var list = document.createElement(ordered ? 'ol' : 'ul');
        list.className = 'md-list' + (ordered ? ' md-ol' : ' md-ul');
        if (ordered && item0.num && item0.num !== 1) {
          list.setAttribute('start', String(item0.num));
        }
        while (i < total) {
          var item = listMatch(lines[i]);
          if (!item || item.ordered !== ordered) { break; }
          var itemText = item.text;
          i += 1;
          while (i < total && lines[i].trim() && /^\s{2,}/.test(lines[i]) && !listMatch(lines[i])) {
            itemText += '\n' + lines[i].trim();
            i += 1;
          }
          var li = document.createElement('li');
          inline(li, itemText, cite);
          list.appendChild(li);
        }
        container.appendChild(list);
        continue;
      }
      var paraLines = [line];
      i += 1;
      while (i < total && !blockStart(lines[i])) {
        if (i + 1 < total && isTableRow(lines[i]) && isTableSep(lines[i + 1])) { break; }
        paraLines.push(lines[i]);
        i += 1;
      }
      var p = el('p', 'md-p');
      inline(p, paraLines.join('\n'), cite);
      container.appendChild(p);
    }
  }

  /* 把 text 按 Markdown 渲染进 container（会先清空）。
     options.cite(n)：返回一个节点把 [n] 替换成引用标记；返回空值则按原文显示。 */
  function render(container, text, options) {
    if (!container) { return; }
    var opts = options || {};
    var cite = typeof opts.cite === 'function' ? opts.cite : null;
    container.textContent = '';
    var source = String(text == null ? '' : text);
    if (!source.trim()) { return; }
    blocks(container, source, cite);
  }

  window.TBMarkdown = { render: render };
})();
