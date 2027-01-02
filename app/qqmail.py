# -*- coding: utf-8 -*-
"""QQ 邮箱接入（第一期）：IMAP 只读同步 + 本地缓存 + 少量显式操作
================================================================
配置（.env / 环境变量，只在服务端读取，绝不返回前端或写日志）：
  QQMAIL_ADDR       QQ 邮箱地址，例如 123456@qq.com
  QQMAIL_AUTH_CODE  QQ 邮箱 IMAP/SMTP 授权码（不是 QQ 登录密码）
  QQMAIL_IMAP_HOST  可选，默认 imap.qq.com
  QQMAIL_IMAP_PORT  可选，默认 993

设计：
  - 登录用 imaplib 自带 SSL；同步全程 read-only（EXAMINE + BODY.PEEK），
    不会把未读邮件改成已读；
  - 邮件头 / 正文 / 附件元数据缓存到 SQLite（mail_messages / mail_sync_state），
    按 user + folder + uid 隔离；
  - 正文按需加载（打开详情或 AI 工具取详情时），太大的邮件跳过正文；
  - 标记已读 / 星标 / 删除只有用户在本页点击时才真去改 IMAP（STORE / MOVE）；
  - HTML 正文先在服务端清洗（去脚本 / 内联事件 / 危险标签），默认不加载远程图片；
  - 发信走 QQ 邮箱 SMTP（smtp.qq.com:465 SSL），复用同一对地址 + 授权码；
    只有用户在页面主动点「发送」才会发，发件人固定为配置的 QQ 邮箱；
  - 所有给前端的中文错误都不包含账号授权码。
"""
from __future__ import annotations

import base64
import datetime
import email
import email.header
import email.policy
import email.utils
import html as html_lib
import imaplib
import json
import mimetypes
import os
import re
import smtplib
import ssl
import threading
from html.parser import HTMLParser

from . import storage

# ---------------- 常量 ----------------
IMAP_HOST = 'imap.qq.com'
IMAP_PORT = 993
SMTP_HOST = 'smtp.qq.com'
SMTP_PORT = 465
SMTP_TIMEOUT = 30
DELETED_FOLDER = 'Deleted Messages'
DEFAULT_FOLDERS = (
    'INBOX',
    'Sent Messages',
    'Drafts',
    'Deleted Messages',
    'Junk',
    '其他文件夹',
)
FOLDER_LABELS = {
    'INBOX': '收件箱',
    'Sent Messages': '已发送',
    'Drafts': '草稿箱',
    'Deleted Messages': '已删除',
    'Junk': '垃圾邮件',
    '其他文件夹': '其他文件夹',
}
FOLDER_ORDER = {name: idx for idx, name in enumerate(DEFAULT_FOLDERS)}
FILTERS = ('all', 'unread', 'flagged')
SYNC_FETCH_BATCH = 40
FLAGS_FETCH_BATCH = 200
SYNC_MAX_NEW = 500
BODY_MAX_BYTES = 5 * 1024 * 1024
RAW_MAX_BYTES = 8 * 1024 * 1024
BODY_TEXT_MAX = 200000
BODY_HTML_MAX = 500000
SNIPPET_MAX = 160
SUBJECT_MAX = 300
ADDR_MAX = 200
ATTACH_MAX = 60
IMAP_TIMEOUT = 20
SEND_RCPT_MAX = 20
SEND_SUBJECT_MAX = 300
SEND_BODY_MAX = 200000
SEND_ATTACH_MAX = 10
SEND_ATTACH_EACH = 10 * 1024 * 1024
SEND_ATTACH_TOTAL = 20 * 1024 * 1024

_CN_TZ = datetime.timezone(datetime.timedelta(hours=8))
_IMAP_LOCK = threading.Lock()

_NOT_CONFIGURED_MSG = (
    '还没有配置 QQ 邮箱：请在项目根目录 .env 里填写 QQMAIL_ADDR 和 '
    'QQMAIL_AUTH_CODE（QQ 邮箱授权码，不是 QQ 密码），保存后重启服务。'
)


class MailError(RuntimeError):
    """可直接展示给用户的中文错误，code 用于 HTTP 响应。"""

    def __init__(self, message: str, code: int = 400):
        super().__init__(message)
        self.code = int(code or 400)


# ---------------- 配置 ----------------
def _env(name: str, default: str = '') -> str:
    raw = (os.environ.get(name) or '').strip()
    return raw or default


def account() -> tuple:
    """返回 (邮箱地址, 授权码)。只给连接函数用，不对外输出。"""
    return _env('QQMAIL_ADDR'), _env('QQMAIL_AUTH_CODE')


def configured() -> bool:
    addr, code = account()
    return bool(addr and code)


def imap_host() -> str:
    return _env('QQMAIL_IMAP_HOST', IMAP_HOST)


def imap_port() -> int:
    raw = _env('QQMAIL_IMAP_PORT')
    if raw.isdigit():
        return max(1, min(65535, int(raw)))
    return IMAP_PORT


def smtp_host() -> str:
    return _env('QQMAIL_SMTP_HOST', SMTP_HOST)


def smtp_port() -> int:
    raw = _env('QQMAIL_SMTP_PORT')
    if raw.isdigit():
        return max(1, min(65535, int(raw)))
    return SMTP_PORT


def mask_addr(addr) -> str:
    """84***@qq.com 这种脱敏展示，避免在页面 / 日志里出现完整邮箱。"""
    text = str(addr or '').strip()
    if not text:
        return ''
    if '@' not in text:
        return text[:2] + '***'
    local, domain = text.split('@', 1)
    if len(local) <= 2:
        return '*' * max(1, len(local)) + '@' + domain
    return local[:2] + '***@' + domain


def require_configured() -> None:
    if not configured():
        raise MailError(_NOT_CONFIGURED_MSG, 400)


# ---------------- 文件夹名（IMAP modified UTF-7） ----------------
def decode_folder(raw) -> str:
    """把 IMAP modified UTF-7 文件夹名解成可读文字。"""
    text = str(raw or '')
    out = []
    i = 0
    while i < len(text):
        ch = text[i]
        if ch != '&':
            out.append(ch)
            i += 1
            continue
        j = text.find('-', i + 1)
        if j == -1:
            out.append(text[i:])
            break
        chunk = text[i + 1:j]
        if not chunk:
            out.append('&')
        else:
            try:
                b64 = chunk.replace(',', '/')
                b64 += '=' * (-len(b64) % 4)
                out.append(base64.b64decode(b64).decode('utf-16-be'))
            except Exception:
                out.append(text[i:j + 1])
        i = j + 1
    return ''.join(out)


def encode_folder(name) -> str:
    """把可读文件夹名编成 IMAP modified UTF-7。"""
    text = str(name or '')
    out = []
    buf = []

    def flush():
        if not buf:
            return
        chunk = ''.join(buf)
        buf.clear()
        b64 = base64.b64encode(chunk.encode('utf-16-be')).decode('ascii').rstrip('=')
        out.append('&' + b64.replace('/', ',') + '-')

    for ch in text:
        if 0x20 <= ord(ch) <= 0x7e:
            flush()
            out.append('&-' if ch == '&' else ch)
        else:
            buf.append(ch)
    flush()
    return ''.join(out)


def _quote_folder(folder: str) -> str:
    """IMAP 命令里的邮箱名要带引号（列表名可能含空格）。"""
    wire = encode_folder(folder).replace('\\', '\\\\').replace('"', '\\"')
    return '"' + wire + '"'


def folder_label(folder) -> str:
    key = str(folder or '')
    return FOLDER_LABELS.get(key, key or '邮箱')


def sort_folders(folders) -> list:
    def key(name):
        if name in FOLDER_ORDER:
            return (0, FOLDER_ORDER[name], '')
        return (1, 0, str(name))
    return sorted({str(f) for f in folders if str(f).strip()}, key=key)


def resolve_folder(value, user: str = '') -> str:
    """把 key 或中文显示名解析成文件夹 key；找不到返回空字符串。"""
    raw = str(value or '').strip()
    if not raw:
        return ''
    if raw in FOLDER_LABELS:
        return raw
    low = raw.lower()
    for key, label in FOLDER_LABELS.items():
        if raw == label or low == key.lower():
            return key
    if user:
        try:
            conn = storage.connect()
            try:
                row = conn.execute(
                    'SELECT folder FROM mail_sync_state WHERE user = ? AND folder = ?',
                    (user, raw)).fetchone()
            finally:
                conn.close()
            if row:
                return raw
        except storage.StorageUnavailable:
            pass
    return ''


# ---------------- 发件人 / 日期 / 头部解析 ----------------
def _clean_header(value, limit: int = 500) -> str:
    """解码 RFC 2047 编码词并清理成单行。"""
    raw = value
    if isinstance(raw, bytes):
        try:
            raw = raw.decode('utf-8', 'replace')
        except Exception:
            raw = ''
    if raw is None:
        return ''
    if isinstance(raw, email.header.Header):
        try:
            raw = str(raw)
        except Exception:
            raw = ''
    text = str(raw)
    if '=?' in text:
        try:
            parts = email.header.decode_header(text)
            chunks = []
            for chunk, charset in parts:
                if isinstance(chunk, bytes):
                    enc = charset or 'utf-8'
                    dec = None
                    for cs in (enc, 'utf-8', 'gb18030'):
                        try:
                            dec = chunk.decode(cs)
                            break
                        except Exception:
                            dec = None
                    chunks.append(dec if dec is not None else chunk.decode('utf-8', 'replace'))
                else:
                    chunks.append(str(chunk))
            text = ''.join(chunks)
        except Exception:
            pass
    text = text.replace('\x00', '')
    text = ' '.join(text.split())
    return text[:limit]


def _hdr(msg, name: str, limit: int = 500) -> str:
    if msg is None:
        return ''
    try:
        value = msg.get(name)
    except Exception:
        return ''
    if value is None:
        return ''
    try:
        value = str(value)
    except Exception:
        return ''
    return _clean_header(value, limit)


def _addr_list(raw: str) -> list:
    """解析地址头为 [{name, addr}]。"""
    raw = str(raw or '').strip()
    if not raw:
        return []
    out = []
    try:
        pairs = email.utils.getaddresses([raw])
    except Exception:
        pairs = []
    for name, addr in pairs:
        name = _clean_header(name, 120)
        addr = str(addr or '').strip()[:ADDR_MAX]
        if not name and not addr:
            continue
        out.append({'name': name, 'addr': addr})
        if len(out) >= 30:
            break
    return out


def format_addr(item: dict) -> str:
    if not isinstance(item, dict):
        return ''
    name = str(item.get('name') or '').strip()
    addr = str(item.get('addr') or '').strip()
    if name and addr:
        return '%s <%s>' % (name, addr)
    return name or addr


def _parse_dt(value):
    text = str(value or '').strip()
    if not text:
        return None
    try:
        dt = email.utils.parsedate_to_datetime(text)
    except Exception:
        dt = None
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=_CN_TZ)
    try:
        return dt.astimezone(_CN_TZ)
    except Exception:
        return None


def _fmt_dt(dt) -> str:
    if dt is None:
        return ''
    try:
        return dt.astimezone(_CN_TZ).strftime('%Y-%m-%d %H:%M:%S')
    except Exception:
        return ''


def _sent_at(date_header, internaldate) -> str:
    dt = _parse_dt(date_header)
    if dt is None:
        dt = _parse_dt(internaldate)
    if dt is None:
        return storage.now_str()
    return _fmt_dt(dt)


def _message_from_bytes(raw: bytes):
    if not raw:
        return None
    try:
        return email.message_from_bytes(raw, policy=email.policy.default)
    except Exception:
        try:
            return email.parser.BytesParser(
                policy=email.policy.compat32).parsebytes(raw)
        except Exception:
            return None


def _as_bytes(value) -> bytes:
    if isinstance(value, bytes):
        return value
    if isinstance(value, bytearray):
        return bytes(value)
    return str(value or '').encode('utf-8', 'replace')


def _decode_payload(payload: bytes, charset) -> str:
    data = payload or b''
    encs = []
    cs = str(charset or '').strip().strip('"').lower()
    if cs:
        encs.append(cs)
    encs.extend(['utf-8', 'gb18030'])
    for enc in encs:
        try:
            return data.decode(enc).replace('\x00', '')
        except Exception:
            continue
    return data.decode('utf-8', 'replace').replace('\x00', '')


_HTML_DROP_RE = re.compile(
    r'(?is)<(script|style|head|title|noscript|template)\b[^>]*>.*?</\1\s*>')
_HTML_BREAK_RE = re.compile(r'(?i)<\s*(br|/p|/div|/tr|/li|/h[1-6])\b[^>]*>')
_HTML_TAG_RE = re.compile(r'(?s)<[^>]+>')


def html_to_text(raw: str) -> str:
    text = _HTML_DROP_RE.sub(' ', str(raw or ''))
    text = _HTML_BREAK_RE.sub('\n', text)
    text = _HTML_TAG_RE.sub(' ', text)
    text = html_lib.unescape(text).replace('\x00', '')
    lines = [' '.join(line.split()) for line in text.splitlines()]
    return '\n'.join(line for line in lines if line).strip()


def make_snippet(text: str) -> str:
    return ' '.join(str(text or '').split())[:SNIPPET_MAX]


def parse_message(raw: bytes) -> dict:
    """从完整邮件原文里抽正文、附件元数据。"""
    msg = _message_from_bytes(raw)
    if msg is None:
        raise MailError('邮件内容解析失败', 422)
    text_parts = []
    html_parts = []
    attachments = []
    try:
        parts = list(msg.walk())
    except Exception:
        parts = [msg]
    for idx, part in enumerate(parts):
        try:
            if part.is_multipart():
                continue
        except Exception:
            continue
        payload = b''
        try:
            payload = part.get_payload(decode=True) or b''
        except Exception:
            payload = b''
        try:
            ctype = str(part.get_content_type() or 'application/octet-stream').lower()
        except Exception:
            ctype = 'application/octet-stream'
        try:
            disp = str(part.get_content_disposition() or '').lower()
        except Exception:
            disp = ''
        filename = ''
        try:
            filename = _clean_header(part.get_filename(), 200)
        except Exception:
            filename = ''
        if filename or disp == 'attachment':
            attachments.append({
                'index': idx,
                'name': filename or '未命名附件',
                'size': len(payload),
                'mime': ctype[:120],
            })
            if len(attachments) >= ATTACH_MAX:
                break
            continue
        if ctype == 'text/plain':
            try:
                charset = part.get_content_charset()
            except Exception:
                charset = ''
            piece = _decode_payload(payload, charset).strip()
            if piece:
                text_parts.append(piece)
        elif ctype == 'text/html':
            try:
                charset = part.get_content_charset()
            except Exception:
                charset = ''
            piece = _decode_payload(payload, charset).strip()
            if piece:
                html_parts.append(piece)
    text = '\n'.join(text_parts).strip()
    html_body = '\n'.join(html_parts).strip()
    if not text and html_body:
        text = html_to_text(html_body)
    return {
        'text': text[:BODY_TEXT_MAX],
        'html': html_body[:BODY_HTML_MAX],
        'attachments': attachments,
        'snippet': make_snippet(text),
    }


def _header_fields(header_bytes: bytes) -> dict:
    msg = _message_from_bytes(header_bytes)
    subject = _hdr(msg, 'subject', SUBJECT_MAX) or '（无主题）'
    from_list = _addr_list(_hdr(msg, 'from', 1000))
    from_name = from_list[0]['name'] if from_list else ''
    from_addr = from_list[0]['addr'] if from_list else ''
    if not from_name and not from_addr:
        from_addr = _hdr(msg, 'from', 200)
    to_list = [format_addr(a) for a in _addr_list(_hdr(msg, 'to', 2000))][:30]
    cc_list = [format_addr(a) for a in _addr_list(_hdr(msg, 'cc', 2000))][:30]
    message_id = _hdr(msg, 'message-id', 400)
    return {
        'message_id': message_id,
        'subject': subject,
        'from_name': from_name[:120],
        'from_addr': from_addr[:ADDR_MAX],
        'to_addrs': to_list,
        'cc_addrs': cc_list,
        'date': _hdr(msg, 'date', 200),
    }


# ---------------- HTML 清洗（服务端） ----------------
_ALLOWED_TAGS = frozenset((
    'a', 'b', 'blockquote', 'br', 'caption', 'center', 'code', 'col',
    'colgroup', 'dd', 'div', 'dl', 'dt', 'em', 'font', 'h1', 'h2', 'h3',
    'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p', 'pre', 's',
    'small', 'span', 'strike', 'strong', 'sub', 'sup', 'table', 'tbody',
    'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
))
_VOID_TAGS = frozenset(('br', 'hr', 'img', 'col'))
_DROP_CONTENT_TAGS = frozenset((
    'script', 'style', 'head', 'title', 'noscript', 'template', 'iframe',
    'object', 'embed', 'svg', 'math', 'video', 'audio', 'canvas',
    'frameset', 'frame', 'applet',
))
_UNSAFE_VOID = frozenset(('input', 'link', 'meta', 'base', 'embed', 'frame', 'source', 'track'))
_ALLOWED_ATTRS = frozenset((
    'href', 'src', 'alt', 'title', 'width', 'height', 'colspan', 'rowspan',
    'align', 'valign', 'border', 'cellpadding', 'cellspacing', 'bgcolor',
    'color', 'face', 'size', 'style', 'class', 'dir', 'lang',
))
_SAFE_URL_RE = re.compile(r'^\s*(https?://|mailto:)', re.I)


def _safe_href(value: str) -> bool:
    text = str(value or '').strip()
    if not text:
        return False
    low = re.sub(r'[\s\x00-\x1f]+', '', text).lower()
    if low.startswith('javascript:') or low.startswith('data:') or low.startswith('vbscript:'):
        return False
    return bool(_SAFE_URL_RE.match(text))


def _safe_img_src(value: str) -> bool:
    text = str(value or '').strip()
    if not text:
        return False
    low = re.sub(r'[\s\x00-\x1f]+', '', text).lower()
    if low.startswith('javascript:') or low.startswith('vbscript:'):
        return False
    if low.startswith('data:image/'):
        return True
    return low.startswith('http://') or low.startswith('https://')


class _Sanitizer(HTMLParser):
    def __init__(self, allow_images: bool = False):
        super().__init__(convert_charrefs=True)
        self.allow_images = bool(allow_images)
        self.out = []
        self.drop_stack = []
        self.images_blocked = 0

    def _dropping(self) -> bool:
        return bool(self.drop_stack)

    def _clean_attrs(self, tag: str, attrs) -> str:
        kept = []
        for key, value in attrs or []:
            key = str(key or '').lower()
            if not key or key.startswith('on') or key not in _ALLOWED_ATTRS:
                continue
            val = '' if value is None else str(value)
            val = val.replace('\x00', '')[:4000]
            if key == 'src':
                if tag != 'img' or not self.allow_images:
                    continue
                if not _safe_img_src(val):
                    continue
            elif key == 'href':
                if tag != 'a' or not _safe_href(val):
                    continue
            elif key == 'style':
                low = val.lower()
                if ('expression' in low or 'javascript' in low
                        or 'behavior' in low or '@import' in low):
                    continue
                if not self.allow_images and 'url(' in low:
                    continue
            kept.append((key, val))
        if tag == 'a' and any(k == 'href' for k, _ in kept):
            kept = [(k, v) for k, v in kept if k != 'target' and k != 'rel']
            kept.append(('target', '_blank'))
            kept.append(('rel', 'noopener noreferrer nofollow'))
        if tag == 'img' and self.allow_images:
            kept.append(('loading', 'lazy'))
            kept.append(('referrerpolicy', 'no-referrer'))
        if not kept:
            return ''
        return ' ' + ' '.join('%s="%s"' % (k, html_lib.escape(v, quote=True))
                              for k, v in kept)

    def handle_starttag(self, tag, attrs):
        tag = str(tag or '').lower()
        if self._dropping():
            if tag not in _VOID_TAGS and tag not in _UNSAFE_VOID:
                self.drop_stack.append(tag)
            return
        if tag in _DROP_CONTENT_TAGS:
            if tag not in _VOID_TAGS and tag not in _UNSAFE_VOID:
                self.drop_stack.append(tag)
            return
        if tag == 'img' and not self.allow_images:
            self.images_blocked += 1
            self.out.append('<span class="mail-img-blocked">[图片]</span>')
            return
        if tag not in _ALLOWED_TAGS or tag in _UNSAFE_VOID:
            return
        self.out.append('<%s%s>' % (tag, self._clean_attrs(tag, attrs)))

    def handle_startendtag(self, tag, attrs):
        tag = str(tag or '').lower()
        if self._dropping():
            return
        if tag in _DROP_CONTENT_TAGS or tag in _UNSAFE_VOID:
            return
        if tag == 'img' and not self.allow_images:
            self.images_blocked += 1
            self.out.append('<span class="mail-img-blocked">[图片]</span>')
            return
        if tag not in _ALLOWED_TAGS:
            return
        self.out.append('<%s%s>' % (tag, self._clean_attrs(tag, attrs)))

    def handle_endtag(self, tag):
        tag = str(tag or '').lower()
        if self._dropping():
            if tag in self.drop_stack:
                while self.drop_stack:
                    popped = self.drop_stack.pop()
                    if popped == tag:
                        break
            return
        if tag not in _ALLOWED_TAGS or tag in _VOID_TAGS:
            return
        self.out.append('</%s>' % tag)

    def handle_data(self, data):
        if self._dropping():
            return
        text = str(data or '').replace('\x00', '')
        if text:
            self.out.append(html_lib.escape(text, quote=False))

    def result(self) -> str:
        return ''.join(self.out)


def sanitize_html(raw, allow_images: bool = False) -> tuple:
    """清洗 HTML 正文，返回 (清洗后的 html, 被拦截的图片数)。"""
    parser = _Sanitizer(allow_images=allow_images)
    try:
        parser.feed(str(raw or ''))
        parser.close()
    except Exception:
        pass
    return parser.result(), parser.images_blocked


# ---------------- IMAP 底层 ----------------
def _connect():
    addr, code = account()
    if not addr or not code:
        raise MailError(_NOT_CONFIGURED_MSG, 400)
    host = imap_host()
    port = imap_port()
    try:
        imap = imaplib.IMAP4_SSL(host, port, timeout=IMAP_TIMEOUT)
    except Exception as exc:
        raise MailError('连不上 QQ 邮箱服务器（%s:%s），请稍后再试。' % (host, port), 502) from exc
    try:
        typ, _dat = imap.login(addr, code)
        if typ != 'OK':
            raise MailError('QQ 邮箱登录失败，请检查 QQMAIL_AUTH_CODE 是否正确。', 502)
    except MailError:
        _close(imap)
        raise
    except imaplib.IMAP4.error as exc:
        _close(imap)
        raise MailError(
            'QQ 邮箱登录失败，请检查 QQMAIL_AUTH_CODE 是否正确（授权码不是 QQ 密码）。',
            502) from exc
    except Exception as exc:
        _close(imap)
        raise MailError('QQ 邮箱登录失败，请稍后再试。', 502) from exc
    return imap


def _close(imap) -> None:
    if imap is None:
        return
    try:
        imap.logout()
        return
    except Exception:
        pass
    try:
        imap.close()
    except Exception:
        pass


def _to_text(value) -> str:
    if isinstance(value, bytes):
        return value.decode('utf-8', 'replace')
    return str(value or '')


def _parse_list_line(line) -> str:
    text = _to_text(line).strip()
    if not text:
        return ''
    m = re.search(r'"((?:[^"\\]|\\.)*)"\s*$', text)
    if m:
        raw = m.group(1).replace('\\"', '"').replace('\\\\', '\\')
    else:
        raw = text.rsplit(' ', 1)[-1].strip().strip('"')
    return decode_folder(raw)


def _list_folders(imap) -> list:
    try:
        typ, dat = imap.list()
    except Exception as exc:
        raise MailError('读取 QQ 邮箱文件夹失败，请稍后再试。', 502) from exc
    if typ != 'OK':
        raise MailError('读取 QQ 邮箱文件夹失败，请稍后再试。', 502)
    found = []
    for line in dat or []:
        name = _parse_list_line(line)
        if name:
            found.append(name)
    return sort_folders(found)


def _resp_int(imap, name: str) -> int:
    try:
        typ, dat = imap.response(name)
    except Exception:
        return 0
    items = dat if isinstance(dat, (list, tuple)) else [dat]
    for item in items:
        text = _to_text(item)
        m = re.search(r'(\d+)', text)
        if m:
            return int(m.group(1))
    return 0


def _select(imap, folder: str, readonly: bool = True) -> tuple:
    try:
        if readonly:
            typ, dat = imap.select(_quote_folder(folder), readonly=True)
        else:
            typ, dat = imap.select(_quote_folder(folder), readonly=False)
    except Exception as exc:
        raise MailError('打开邮箱文件夹「%s」失败，请稍后再试。' % folder_label(folder), 502) from exc
    if typ != 'OK':
        raise MailError('打开邮箱文件夹「%s」失败，请稍后再试。' % folder_label(folder), 502)
    count = 0
    try:
        first = dat[0] if isinstance(dat, (list, tuple)) and dat else dat
        m = re.search(r'(\d+)', _to_text(first))
        if m:
            count = int(m.group(1))
    except Exception:
        count = 0
    uidvalidity = _resp_int(imap, 'UIDVALIDITY')
    uidnext = _resp_int(imap, 'UIDNEXT')
    return count, uidvalidity, uidnext


def _search_all_uids(imap) -> list:
    try:
        typ, dat = imap.uid('SEARCH', None, 'ALL')
    except Exception as exc:
        raise MailError('读取邮件列表失败，请稍后再试。', 502) from exc
    if typ != 'OK':
        raise MailError('读取邮件列表失败，请稍后再试。', 502)
    uids = []
    for entry in dat or []:
        for token in _to_text(entry).split():
            if token.isdigit():
                uids.append(int(token))
    return sorted(set(uids))


def _flags_from_text(text: str) -> dict:
    tokens = str(text or '').replace('\\', ' ').lower().split()
    names = set(tokens)
    return {
        'seen': 'seen' in names,
        'flagged': 'flagged' in names,
        'answered': 'answered' in names,
    }


def _parse_fetch_meta(meta: str) -> dict:
    out = {}
    m = re.search(r'\bUID\s+(\d+)', meta)
    if m:
        out['uid'] = int(m.group(1))
    m = re.search(r'\bFLAGS\s+\(([^)]*)\)', meta)
    if m:
        out['flags'] = _flags_from_text(m.group(1))
    m = re.search(r'\bINTERNALDATE\s+"([^"]*)"', meta)
    if m:
        out['internaldate'] = m.group(1)
    m = re.search(r'\bRFC822\.SIZE\s+(\d+)', meta)
    if m:
        out['size'] = int(m.group(1))
    return out


def _fetch_headers(imap, uids: list) -> list:
    """批量取邮件头 + 标志 + 日期（BODY.PEEK 不改已读状态）。"""
    out = []
    seen = set()
    for i in range(0, len(uids), SYNC_FETCH_BATCH):
        chunk = [str(u) for u in uids[i:i + SYNC_FETCH_BATCH]]
        try:
            typ, dat = imap.uid(
                'FETCH', ','.join(chunk),
                '(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER])')
        except Exception as exc:
            raise MailError('读取邮件头失败，请稍后再试。', 502) from exc
        if typ != 'OK':
            raise MailError('读取邮件头失败，请稍后再试。', 502)
        for entry in dat or []:
            if isinstance(entry, tuple) and len(entry) >= 2:
                meta = _parse_fetch_meta(_to_text(entry[0]))
                literal = _as_bytes(entry[1])
                info = dict(meta)
                info['header'] = literal
            else:
                info = _parse_fetch_meta(_to_text(entry))
                info.setdefault('header', b'')
            uid = info.get('uid')
            if not uid or uid in seen:
                continue
            if not info.get('header'):
                continue
            if 'flags' not in info:
                info['flags'] = {'seen': False, 'flagged': False, 'answered': False}
            seen.add(uid)
            out.append(info)
    return out


def _fetch_flags(imap, uids: list) -> dict:
    """批量刷新已有邮件的标志（已读 / 星标）。"""
    out = {}
    if not uids:
        return out
    for i in range(0, len(uids), FLAGS_FETCH_BATCH):
        chunk = [str(u) for u in uids[i:i + FLAGS_FETCH_BATCH]]
        try:
            typ, dat = imap.uid('FETCH', ','.join(chunk), '(UID FLAGS)')
        except Exception as exc:
            raise MailError('刷新邮件状态失败，请稍后再试。', 502) from exc
        if typ != 'OK':
            continue
        for entry in dat or []:
            text = _to_text(entry[0] if isinstance(entry, tuple) else entry)
            for m in re.finditer(r'UID\s+(\d+)\s+FLAGS\s+\(([^)]*)\)', text):
                out[int(m.group(1))] = _flags_from_text(m.group(2))
            for m in re.finditer(r'FLAGS\s+\(([^)]*)\)[^(]*?UID\s+(\d+)', text):
                out.setdefault(int(m.group(2)), _flags_from_text(m.group(1)))
    return out


def _fetch_raw(imap, uid: int) -> bytes:
    try:
        typ, dat = imap.uid('FETCH', str(uid), '(BODY.PEEK[])')
    except Exception as exc:
        raise MailError('读取邮件正文失败，请稍后再试。', 502) from exc
    if typ != 'OK':
        raise MailError('读取邮件正文失败，请稍后再试。', 502)
    for entry in dat or []:
        if isinstance(entry, tuple) and len(entry) >= 2:
            raw = _as_bytes(entry[1])
            if raw:
                return raw
    raise MailError('这封邮件没有可读取的正文内容。', 422)


# ---------------- 同步 ----------------
def _parse_header_info(info: dict) -> dict:
    fields = _header_fields(info.get('header') or b'')
    flags = info.get('flags') or {}
    return {
        'uid': int(info.get('uid') or 0),
        'message_id': fields['message_id'],
        'subject': fields['subject'],
        'from_name': fields['from_name'],
        'from_addr': fields['from_addr'],
        'to_addrs': json.dumps(fields['to_addrs'], ensure_ascii=False),
        'cc_addrs': json.dumps(fields['cc_addrs'], ensure_ascii=False),
        'sent_at': _sent_at(fields['date'], info.get('internaldate') or ''),
        'size': int(info.get('size') or 0),
        'seen': 1 if flags.get('seen') else 0,
        'flagged': 1 if flags.get('flagged') else 0,
        'answered': 1 if flags.get('answered') else 0,
    }


def _upsert_state(conn, user: str, folder: str, uidvalidity: int,
                  uidnext: int, last_error: str = '') -> tuple:
    total = conn.execute(
        'SELECT COUNT(*) FROM mail_messages WHERE user = ? AND folder = ?',
        (user, folder)).fetchone()[0]
    unread = conn.execute(
        'SELECT COUNT(*) FROM mail_messages WHERE user = ? AND folder = ? AND seen = 0',
        (user, folder)).fetchone()[0]
    conn.execute(
        'INSERT INTO mail_sync_state(user, folder, uidvalidity, uidnext, '
        'message_count, unread_count, last_sync_at, last_error) '
        'VALUES(?, ?, ?, ?, ?, ?, ?, ?) '
        'ON CONFLICT(user, folder) DO UPDATE SET '
        'uidvalidity = excluded.uidvalidity, uidnext = excluded.uidnext, '
        'message_count = excluded.message_count, unread_count = excluded.unread_count, '
        'last_sync_at = excluded.last_sync_at, last_error = excluded.last_error',
        (user, folder, int(uidvalidity or 0), int(uidnext or 0),
         int(total or 0), int(unread or 0), storage.now_str(), last_error[:300]))
    return int(total or 0), int(unread or 0)


def _sync_folder(conn, user: str, imap, folder: str) -> dict:
    count, uidvalidity, uidnext = _select(imap, folder, readonly=True)
    state = conn.execute(
        'SELECT uidvalidity FROM mail_sync_state WHERE user = ? AND folder = ?',
        (user, folder)).fetchone()
    rows = conn.execute(
        'SELECT uid, seen, flagged, answered FROM mail_messages '
        'WHERE user = ? AND folder = ?', (user, folder)).fetchall()
    existing = {int(r['uid']): dict(r) for r in rows}
    reset = False
    if (state is not None and uidvalidity
            and int(state['uidvalidity'] or 0)
            and int(state['uidvalidity']) != int(uidvalidity)):
        # UIDVALIDITY 变了：旧 UID 全部失效，清空后重建
        conn.execute('DELETE FROM mail_messages WHERE user = ? AND folder = ?',
                     (user, folder))
        existing = {}
        reset = True

    all_uids = _search_all_uids(imap)
    uid_set = set(all_uids)
    removed = [uid for uid in existing if uid not in uid_set]
    if removed:
        conn.executemany(
            'DELETE FROM mail_messages WHERE user = ? AND folder = ? AND uid = ?',
            [(user, folder, uid) for uid in removed])

    new_uids = [uid for uid in all_uids if uid not in existing]
    if len(new_uids) > SYNC_MAX_NEW:
        new_uids = new_uids[-SYNC_MAX_NEW:]
    new_count = 0
    if new_uids:
        infos = _fetch_headers(imap, new_uids)
        now = storage.now_str()
        for info in infos:
            row = _parse_header_info(info)
            if not row['uid']:
                continue
            conn.execute(
                'INSERT OR IGNORE INTO mail_messages('
                'user, folder, uid, message_id, subject, from_name, from_addr, '
                'to_addrs, cc_addrs, sent_at, size, seen, flagged, answered, synced_at'
                ') VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                (user, folder, row['uid'], row['message_id'], row['subject'],
                 row['from_name'], row['from_addr'], row['to_addrs'],
                 row['cc_addrs'], row['sent_at'], row['size'], row['seen'],
                 row['flagged'], row['answered'], now))
            new_count += 1

    updated = 0
    kept_uids = [uid for uid in existing if uid in uid_set]
    if kept_uids:
        flags_map = _fetch_flags(imap, kept_uids)
        for uid, fl in flags_map.items():
            old = existing.get(uid)
            if not old:
                continue
            seen = 1 if fl.get('seen') else 0
            flagged = 1 if fl.get('flagged') else 0
            answered = 1 if fl.get('answered') else 0
            if (seen != int(old.get('seen') or 0)
                    or flagged != int(old.get('flagged') or 0)
                    or answered != int(old.get('answered') or 0)):
                conn.execute(
                    'UPDATE mail_messages SET seen = ?, flagged = ?, answered = ? '
                    'WHERE user = ? AND folder = ? AND uid = ?',
                    (seen, flagged, answered, user, folder, uid))
                updated += 1

    total, unread = _upsert_state(conn, user, folder, uidvalidity, uidnext, '')
    return {
        'folder': folder,
        'name': folder_label(folder),
        'total': total,
        'unread': unread,
        'new': new_count,
        'removed': len(removed),
        'updated': updated,
        'reset': reset,
        'remoteCount': int(count or 0),
    }


def _record_sync_error(conn, user: str, folder: str, message: str) -> None:
    try:
        state = conn.execute(
            'SELECT uidvalidity, uidnext, message_count, unread_count, last_sync_at '
            'FROM mail_sync_state WHERE user = ? AND folder = ?',
            (user, folder)).fetchone()
        total = conn.execute(
            'SELECT COUNT(*) FROM mail_messages WHERE user = ? AND folder = ?',
            (user, folder)).fetchone()[0]
        unread = conn.execute(
            'SELECT COUNT(*) FROM mail_messages WHERE user = ? AND folder = ? AND seen = 0',
            (user, folder)).fetchone()[0]
        conn.execute(
            'INSERT INTO mail_sync_state(user, folder, uidvalidity, uidnext, '
            'message_count, unread_count, last_sync_at, last_error) '
            'VALUES(?, ?, ?, ?, ?, ?, ?, ?) '
            'ON CONFLICT(user, folder) DO UPDATE SET '
            'message_count = excluded.message_count, '
            'unread_count = excluded.unread_count, '
            'last_error = excluded.last_error',
            (user, folder,
             int(state['uidvalidity']) if state else 0,
             int(state['uidnext']) if state else 0,
             int(total or 0), int(unread or 0),
             str(state['last_sync_at']) if state else '',
             str(message or '')[:300]))
        conn.commit()
    except Exception:
        pass


def sync_mailbox(user: str) -> dict:
    """连 IMAP 增量同步所有文件夹，只读（EXAMINE + PEEK），结果落 SQLite。"""
    require_configured()
    if not str(user or '').strip():
        raise MailError('未登录，不能同步邮箱。', 401)
    with _IMAP_LOCK:
        imap = _connect()
        errors = []
        try:
            folders = _list_folders(imap)
            if not folders:
                folders = list(DEFAULT_FOLDERS)
            # 标准文件夹始终参与同步，避免服务器 LIST 漏掉某个默认文件夹
            folders = sort_folders(list(folders) + list(DEFAULT_FOLDERS))
            conn = storage.connect()
            try:
                changed = 0
                for folder in folders:
                    try:
                        res = _sync_folder(conn, user, imap, folder)
                        conn.commit()
                        changed += res['new'] + res['removed'] + res['updated']
                    except MailError as exc:
                        try:
                            conn.rollback()
                        except Exception:
                            pass
                        _record_sync_error(conn, user, folder, str(exc))
                        errors.append('%s：%s' % (folder_label(folder), str(exc)))
                if len(errors) >= len(folders):
                    first = errors[0] if errors else '未知错误'
                    raise MailError('同步失败：' + first, 502)
            finally:
                conn.close()
        finally:
            _close(imap)
    summary = folder_overview(user)
    total = sum(item['total'] for item in summary)
    unread = sum(item['unread'] for item in summary)
    return {
        'ok': True,
        'folders': summary,
        'total': total,
        'unread': unread,
        'changed': changed,
        'errors': errors,
        'syncedAt': storage.now_str(),
        'message': '同步完成：共同步 %d 封邮件，%d 封未读。' % (total, unread)
                   + ('（部分文件夹失败：%s）' % '；'.join(errors[:2]) if errors else ''),
    }


# ---------------- 本地查询 ----------------
def _parse_json_list(raw) -> list:
    try:
        data = json.loads(raw or '[]')
    except (ValueError, TypeError):
        data = []
    return data if isinstance(data, list) else []


def folder_overview(user: str) -> list:
    conn = storage.connect()
    try:
        states = [dict(r) for r in conn.execute(
            'SELECT folder, message_count, unread_count, last_sync_at, last_error '
            'FROM mail_sync_state WHERE user = ?', (user,)).fetchall()]
        counts = {r['folder']: dict(r) for r in conn.execute(
            'SELECT folder, COUNT(*) AS total, '
            'SUM(CASE WHEN seen = 0 THEN 1 ELSE 0 END) AS unread '
            'FROM mail_messages WHERE user = ? GROUP BY folder', (user,)).fetchall()}
    finally:
        conn.close()
    state_map = {row['folder']: row for row in states}
    keys = set(FOLDER_LABELS) | set(state_map) | set(counts)
    folders = []
    for key in sort_folders(keys):
        st = state_map.get(key) or {}
        cnt = counts.get(key) or {}
        folders.append({
            'key': key,
            'name': folder_label(key),
            'total': int(cnt.get('total') or 0),
            'unread': int(cnt.get('unread') or 0),
            'lastSyncAt': str(st.get('last_sync_at') or ''),
            'lastError': str(st.get('last_error') or ''),
        })
    return folders


def _resolve_existing_folder(user: str, value) -> str:
    raw = str(value or '').strip() or 'INBOX'
    key = resolve_folder(raw, user)
    if not key:
        raise MailError('不认识的邮箱文件夹：%s' % raw[:40], 400)
    return key


def _brief_row(row: dict) -> dict:
    folder = row.get('folder') or ''
    return {
        'id': int(row.get('id') or 0),
        'folder': folder,
        'folderName': folder_label(folder),
        'subject': row.get('subject') or '（无主题）',
        'fromName': row.get('from_name') or '',
        'fromAddr': row.get('from_addr') or '',
        'from': row.get('from_name') or row.get('from_addr') or '未知发件人',
        'snippet': row.get('snippet') or '',
        'sentAt': row.get('sent_at') or '',
        'seen': bool(row.get('seen')),
        'flagged': bool(row.get('flagged')),
        'answered': bool(row.get('answered')),
        'hasAttachments': bool(row.get('has_attachments')),
        'size': int(row.get('size') or 0),
        'bodyLoaded': row.get('body_status') == 'ok',
    }


def list_messages(user: str, folder: str = 'INBOX', query: str = '',
                  flt: str = 'all', page: int = 1, size: int = 30) -> dict:
    folder_key = _resolve_existing_folder(user, folder)
    flt = str(flt or 'all').strip().lower()
    if flt not in FILTERS:
        flt = 'all'
    query = ' '.join(str(query or '').split())[:100]
    try:
        page = max(1, int(page))
    except (TypeError, ValueError):
        page = 1
    try:
        size = max(1, min(60, int(size)))
    except (TypeError, ValueError):
        size = 30
    where = ['user = ?', 'folder = ?']
    params = [user, folder_key]
    if flt == 'unread':
        where.append('seen = 0')
    elif flt == 'flagged':
        where.append('flagged = 1')
    if query:
        like = '%' + query + '%'
        where.append('(subject LIKE ? OR from_name LIKE ? OR from_addr LIKE ? '
                     'OR snippet LIKE ? OR body_text LIKE ?)')
        params.extend([like, like, like, like, like])
    clause = ' AND '.join(where)
    conn = storage.connect()
    try:
        total = conn.execute(
            'SELECT COUNT(*) FROM mail_messages WHERE ' + clause, params).fetchone()[0]
        rows = [dict(r) for r in conn.execute(
            'SELECT id, folder, subject, from_name, from_addr, snippet, sent_at, '
            'seen, flagged, answered, has_attachments, size, body_status '
            'FROM mail_messages WHERE ' + clause + ' '
            'ORDER BY sent_at DESC, uid DESC, id DESC LIMIT ? OFFSET ?',
            params + [size, (page - 1) * size]).fetchall()]
    finally:
        conn.close()
    return {
        'ok': True,
        'folder': folder_key,
        'folderName': folder_label(folder_key),
        'filter': flt,
        'query': query,
        'page': page,
        'size': size,
        'total': int(total or 0),
        'pages': max(1, (int(total or 0) + size - 1) // size),
        'items': [_brief_row(row) for row in rows],
    }


def get_message_row(user: str, msg_id) -> dict | None:
    try:
        mid = int(msg_id)
    except (TypeError, ValueError):
        return None
    if mid <= 0:
        return None
    conn = storage.connect()
    try:
        row = conn.execute(
            'SELECT * FROM mail_messages WHERE id = ? AND user = ?',
            (mid, user)).fetchone()
    finally:
        conn.close()
    return dict(row) if row else None


def _fetch_raw_for_row(row: dict) -> bytes:
    with _IMAP_LOCK:
        imap = _connect()
        try:
            _select(imap, row['folder'], readonly=True)
            return _fetch_raw(imap, int(row['uid']))
        finally:
            _close(imap)


def fetch_body_for(user: str, msg_id, force: bool = False) -> dict:
    """按需从 IMAP 拉整封邮件，解析正文 / 附件后写回缓存；返回最新行。"""
    row = get_message_row(user, msg_id)
    if not row:
        raise MailError('找不到这封邮件。', 404)
    if not force and row['body_status'] == 'ok':
        return row
    size = int(row['size'] or 0)
    if size > BODY_MAX_BYTES:
        _update_body(msg_id, user, status='skipped', error=(
            '邮件太大（约 %.1f MB），没有加载正文；可以下载附件或去 QQ 邮箱查看。'
            % (size / 1024.0 / 1024.0)))
        return get_message_row(user, msg_id) or row
    try:
        raw = _fetch_raw_for_row(row)
    except MailError as exc:
        _update_body(msg_id, user, status='error', error=str(exc))
        raise
    if len(raw) > RAW_MAX_BYTES:
        _update_body(msg_id, user, status='skipped', error='邮件太大，没有加载正文。')
        return get_message_row(user, msg_id) or row
    parsed = parse_message(raw)
    _update_body(
        msg_id, user, status='ok', error='', text=parsed['text'],
        html=parsed['html'], snippet=parsed['snippet'],
        attachments=parsed['attachments'], size=len(raw))
    return get_message_row(user, msg_id) or row


def _update_body(msg_id, user: str, status: str, error: str = '',
                 text: str | None = None, html: str | None = None,
                 snippet: str | None = None, attachments=None,
                 size: int | None = None) -> None:
    sets = ['body_status = ?', 'body_error = ?']
    params = [status, str(error or '')[:300]]
    if text is not None:
        sets.append('body_text = ?')
        params.append(text)
    if html is not None:
        sets.append('body_html = ?')
        params.append(html)
    if snippet is not None:
        sets.append('snippet = ?')
        params.append(snippet)
    if attachments is not None:
        items = attachments if isinstance(attachments, list) else []
        sets.append('attachments_json = ?')
        params.append(json.dumps(items, ensure_ascii=False))
        sets.append('has_attachments = ?')
        params.append(1 if items else 0)
    if size is not None:
        sets.append('size = ?')
        params.append(int(size))
    params.extend([int(msg_id), user])
    conn = storage.connect()
    try:
        conn.execute('UPDATE mail_messages SET ' + ', '.join(sets) +
                     ' WHERE id = ? AND user = ?', params)
        conn.commit()
    finally:
        conn.close()


def message_detail(user: str, msg_id, allow_images: bool = False,
                   fetch_body: bool = True) -> dict:
    row = get_message_row(user, msg_id)
    if not row:
        raise MailError('找不到这封邮件。', 404)
    body_note = ''
    if fetch_body and row['body_status'] in ('none', 'error'):
        if configured():
            try:
                row = fetch_body_for(user, msg_id) or row
            except MailError as exc:
                row = get_message_row(user, msg_id) or row
                body_note = str(exc)
        else:
            body_note = _NOT_CONFIGURED_MSG
    elif row['body_status'] == 'skipped':
        body_note = row['body_error'] or '邮件太大，没有加载正文。'
    sanitized = ''
    blocked = 0
    if row['body_html']:
        sanitized, blocked = sanitize_html(row['body_html'], allow_images=allow_images)
    attachments = _parse_json_list(row['attachments_json'])
    att_out = []
    for item in attachments:
        if not isinstance(item, dict):
            continue
        att_out.append({
            'index': int(item.get('index') or 0),
            'name': str(item.get('name') or '未命名附件'),
            'size': int(item.get('size') or 0),
            'mime': str(item.get('mime') or 'application/octet-stream'),
        })
    body_text = str(row['body_text'] or '')
    return {
        'id': int(row['id']),
        'folder': row['folder'],
        'folderName': folder_label(row['folder']),
        'subject': row['subject'] or '（无主题）',
        'fromName': row['from_name'] or '',
        'fromAddr': row['from_addr'] or '',
        'from': row['from_name'] or row['from_addr'] or '未知发件人',
        'to': _parse_json_list(row['to_addrs']),
        'cc': _parse_json_list(row['cc_addrs']),
        'sentAt': row['sent_at'] or '',
        'seen': bool(row['seen']),
        'flagged': bool(row['flagged']),
        'answered': bool(row['answered']),
        'size': int(row['size'] or 0),
        'bodyStatus': row['body_status'],
        'bodyError': body_note or row['body_error'] or '',
        'text': body_text,
        'html': sanitized,
        'hasHtml': bool(row['body_html']),
        'imagesBlocked': blocked,
        'imagesAllowed': bool(allow_images),
        'attachments': att_out,
    }


# ---------------- 显式操作（用户点击才改 IMAP） ----------------
def _update_flag_local(msg_id, user: str, column: str, value: int) -> None:
    if column not in ('seen', 'flagged', 'answered'):
        return
    conn = storage.connect()
    try:
        conn.execute(
            'UPDATE mail_messages SET %s = ? WHERE id = ? AND user = ?' % column,
            (1 if value else 0, int(msg_id), user))
        conn.commit()
    finally:
        conn.close()


def _uid_store(imap, folder: str, uid: int, flag: str, add: bool) -> None:
    _select(imap, folder, readonly=False)
    try:
        typ, _dat = imap.uid('STORE', str(uid), '+FLAGS' if add else '-FLAGS',
                             '(%s)' % flag)
    except Exception as exc:
        raise MailError('操作 QQ 邮箱失败，请稍后再试。', 502) from exc
    if typ != 'OK':
        raise MailError('操作 QQ 邮箱失败，请稍后再试。', 502)


def set_read(user: str, msg_id, read: bool) -> dict:
    row = get_message_row(user, msg_id)
    if not row:
        raise MailError('找不到这封邮件。', 404)
    want = bool(read)
    if bool(row['seen']) == want:
        return {'ok': True, 'id': int(row['id']), 'seen': want}
    require_configured()
    with _IMAP_LOCK:
        imap = _connect()
        try:
            _uid_store(imap, row['folder'], int(row['uid']), '\\Seen', want)
        finally:
            _close(imap)
    _update_flag_local(row['id'], user, 'seen', 1 if want else 0)
    return {'ok': True, 'id': int(row['id']), 'seen': want}


def set_flag(user: str, msg_id, flagged: bool) -> dict:
    row = get_message_row(user, msg_id)
    if not row:
        raise MailError('找不到这封邮件。', 404)
    want = bool(flagged)
    if bool(row['flagged']) == want:
        return {'ok': True, 'id': int(row['id']), 'flagged': want}
    require_configured()
    with _IMAP_LOCK:
        imap = _connect()
        try:
            _uid_store(imap, row['folder'], int(row['uid']), '\\Flagged', want)
        finally:
            _close(imap)
    _update_flag_local(row['id'], user, 'flagged', 1 if want else 0)
    return {'ok': True, 'id': int(row['id']), 'flagged': want}


def _delete_local(user: str, msg_id) -> None:
    conn = storage.connect()
    try:
        conn.execute('DELETE FROM mail_messages WHERE id = ? AND user = ?',
                     (int(msg_id), user))
        conn.commit()
    finally:
        conn.close()


def delete_message(user: str, msg_id) -> dict:
    """普通文件夹：移动到「已删除」；已在「已删除」：加 \\Deleted 后 UID EXPUNGE。"""
    row = get_message_row(user, msg_id)
    if not row:
        raise MailError('找不到这封邮件。', 404)
    require_configured()
    with _IMAP_LOCK:
        imap = _connect()
        try:
            if row['folder'] == DELETED_FOLDER:
                _select(imap, DELETED_FOLDER, readonly=False)
                try:
                    typ, _dat = imap.uid('STORE', str(row['uid']), '+FLAGS', '(\\Deleted)')
                except Exception as exc:
                    raise MailError('删除邮件失败，请稍后再试。', 502) from exc
                if typ != 'OK':
                    raise MailError('删除邮件失败，请稍后再试。', 502)
                try:
                    imap.uid('EXPUNGE', str(row['uid']))
                except Exception:
                    try:
                        imap.expunge()
                    except Exception as exc:
                        raise MailError('删除邮件失败，请稍后再试。', 502) from exc
                moved = False
            else:
                _select(imap, row['folder'], readonly=False)
                try:
                    typ, _dat = imap.uid('MOVE', str(row['uid']),
                                         _quote_folder(DELETED_FOLDER))
                except Exception as exc:
                    raise MailError('删除邮件失败，请稍后再试。', 502) from exc
                if typ != 'OK':
                    raise MailError('删除邮件失败，请稍后再试。', 502)
                moved = True
        finally:
            _close(imap)
    _delete_local(user, row['id'])
    return {
        'ok': True,
        'id': int(row['id']),
        'movedToDeleted': moved,
        'message': '已移到「已删除」' if moved else '已永久删除',
    }


def get_attachment(user: str, msg_id, index) -> tuple:
    """按需重新拉整封邮件，取指定 MIME 部件的附件内容。返回 (文件名, mime, bytes)。"""
    row = get_message_row(user, msg_id)
    if not row:
        raise MailError('找不到这封邮件。', 404)
    try:
        idx = int(index)
    except (TypeError, ValueError):
        raise MailError('附件序号不对。', 400)
    if idx < 0:
        raise MailError('附件序号不对。', 400)
    require_configured()
    raw = _fetch_raw_for_row(row)
    if len(raw) > RAW_MAX_BYTES * 2:
        raise MailError('邮件太大，暂不支持在这里下载附件。', 413)
    msg = _message_from_bytes(raw)
    if msg is None:
        raise MailError('邮件内容解析失败。', 422)
    try:
        parts = list(msg.walk())
    except Exception:
        parts = [msg]
    if idx >= len(parts):
        raise MailError('找不到这个附件。', 404)
    part = parts[idx]
    try:
        filename = _clean_header(part.get_filename(), 200) or 'attachment'
    except Exception:
        filename = 'attachment'
    try:
        payload = part.get_payload(decode=True) or b''
    except Exception:
        payload = b''
    if not filename:
        filename = 'attachment'
    try:
        mime = str(part.get_content_type() or 'application/octet-stream')
    except Exception:
        mime = 'application/octet-stream'
    return filename, mime, payload


# ---------------- 发信（SMTP） ----------------
_SMTP_LOCK = threading.Lock()
_ADDR_RE = re.compile(
    r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@"
    r"[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$")


def _clean_subject(value) -> str:
    text = str(value or '').replace('\r', ' ').replace('\n', ' ').strip()
    if len(text) > SEND_SUBJECT_MAX:
        raise MailError('邮件主题太长（最多 %d 字）。' % SEND_SUBJECT_MAX, 400)
    return text


def _split_addrs(value, label: str) -> list:
    """把「张三 <a@x.com>, b@y.com」拆成 [(展示地址, 小写地址)]。"""
    raw_items = ([str(v or '') for v in value]
                 if isinstance(value, (list, tuple)) else [str(value or '')])
    out = []
    for raw in raw_items:
        for item in re.split(r'[,;，；]+', raw):
            item = item.strip()
            if not item:
                continue
            if len(item) > ADDR_MAX * 2:
                raise MailError('%s地址太长。' % label, 400)
            name, addr = email.utils.parseaddr(item)
            addr = addr.strip().lower()
            if (not addr or not _ADDR_RE.match(addr)
                    or '\r' in item or '\n' in item):
                raise MailError('%s里有无效的邮箱地址：%s' % (label, item[:80]), 400)
            formatted = email.utils.formataddr((name, addr)) if name else addr
            out.append((formatted, addr))
    return out


def _dedupe_addrs(items) -> list:
    seen = set()
    out = []
    for item in items:
        if item[1] in seen:
            continue
        seen.add(item[1])
        out.append(item)
    return out


def _attach_name(raw) -> str:
    text = re.split(r'[\\/]+', str(raw or ''))[-1]
    text = re.sub(r'[\x00-\x1f\x7f"]', '', text).strip()
    if not text or text in ('.', '..'):
        text = 'attachment'
    return text[:200]


def build_outgoing(addr: str, to_list, cc_list, subject: str,
                   body: str, attachments) -> object:
    """组一封 UTF-8 纯文本邮件（附件按需加上），密送地址只进信封不进头部。"""
    msg = email.message.EmailMessage()
    msg['From'] = addr
    if to_list:
        msg['To'] = ', '.join(item[0] for item in to_list)
    if cc_list:
        msg['Cc'] = ', '.join(item[0] for item in cc_list)
    msg['Subject'] = subject
    msg['Date'] = email.utils.formatdate(localtime=True)
    domain = addr.split('@', 1)[1] if '@' in addr else None
    msg['Message-ID'] = email.utils.make_msgid(domain=domain)
    msg.set_content(body or '', subtype='plain', charset='utf-8')
    for name, data, mime in attachments:
        safe = _attach_name(name)
        ctype = str(mime or '').strip().lower()
        if ctype.count('/') != 1:
            ctype = mimetypes.guess_type(safe)[0] or 'application/octet-stream'
        maintype, subtype = ctype.split('/', 1)
        maintype = maintype.strip() or 'application'
        subtype = subtype.strip() or 'octet-stream'
        msg.add_attachment(data, maintype=maintype, subtype=subtype,
                           filename=safe)
    return msg


def _smtp_connect():
    try:
        return smtplib.SMTP_SSL(smtp_host(), smtp_port(),
                                timeout=SMTP_TIMEOUT,
                                context=ssl.create_default_context())
    except (OSError, smtplib.SMTPException) as exc:
        raise MailError('连接 QQ 邮箱 SMTP 服务失败，请检查网络后再试。', 502) from exc


def send_message(user: str, to='', cc='', bcc='', subject='', body='',
                 attachments=None) -> dict:
    """发一封邮件；发件人固定为 .env 里配置的 QQ 邮箱。"""
    require_configured()
    if not str(user or '').strip():
        raise MailError('未登录。', 401)
    addr, code = account()
    to_list = _dedupe_addrs(_split_addrs(to, '收件人'))
    cc_list = _dedupe_addrs(_split_addrs(cc, '抄送'))
    bcc_list = _dedupe_addrs(_split_addrs(bcc, '密送'))
    recipients = _dedupe_addrs(to_list + cc_list + bcc_list)
    if not recipients:
        raise MailError('至少填写一个收件人。', 400)
    if len(recipients) > SEND_RCPT_MAX:
        raise MailError('收件人太多了（最多 %d 个）。' % SEND_RCPT_MAX, 400)
    clean_subject = _clean_subject(subject)
    text = str(body or '')
    if len(text) > SEND_BODY_MAX:
        raise MailError('邮件正文太长（最多 %d 字）。' % SEND_BODY_MAX, 400)
    atts = list(attachments or [])
    if len(atts) > SEND_ATTACH_MAX:
        raise MailError('附件太多了（最多 %d 个）。' % SEND_ATTACH_MAX, 400)
    cleaned = []
    total = 0
    for item in atts:
        if not isinstance(item, dict):
            raise MailError('附件数据格式不对。', 400)
        raw_name = item.get('name') or 'attachment'
        data = item.get('data')
        if not isinstance(data, (bytes, bytearray)):
            raise MailError('附件数据格式不对。', 400)
        data = bytes(data)
        if len(data) > SEND_ATTACH_EACH:
            raise MailError('附件「%s」太大了（单个最多 %d MB）。'
                            % (_attach_name(raw_name),
                               SEND_ATTACH_EACH // 1048576), 413)
        total += len(data)
        if total > SEND_ATTACH_TOTAL:
            raise MailError('附件总大小超过 %d MB 上限。'
                            % (SEND_ATTACH_TOTAL // 1048576), 413)
        cleaned.append((raw_name, data, item.get('mime') or ''))
    msg = build_outgoing(addr, to_list, cc_list, clean_subject, text, cleaned)
    envelope = [item[1] for item in recipients]
    refused = {}
    with _SMTP_LOCK:
        server = None
        try:
            server = _smtp_connect()
            try:
                server.login(addr, code)
            except smtplib.SMTPAuthenticationError as exc:
                raise MailError(
                    'QQ 邮箱登录失败，请检查 QQMAIL_AUTH_CODE 是否为有效的授权码。',
                    502) from exc
            refused = server.send_message(
                msg, from_addr=addr, to_addrs=envelope) or {}
        except MailError:
            raise
        except smtplib.SMTPRecipientsRefused as exc:
            raise MailError('收件人被 QQ 邮箱拒绝，请检查地址后重试。', 502) from exc
        except smtplib.SMTPException as exc:
            raise MailError('发送邮件失败，请稍后重试。', 502) from exc
        except OSError as exc:
            raise MailError('发送邮件失败：连接 QQ 邮箱 SMTP 中断。', 502) from exc
        finally:
            if server is not None:
                try:
                    server.quit()
                except Exception:
                    pass
    refused_addrs = sorted(str(k) for k in refused.keys()) if refused else []
    result = {
        'ok': True,
        'message': '邮件已发送',
        'subject': clean_subject,
        'to': len(to_list),
        'cc': len(cc_list),
        'bcc': len(bcc_list),
        'refused': refused_addrs,
    }
    if refused_addrs:
        result['message'] = ('邮件已发送，但有收件人被拒绝：'
                             + '，'.join(refused_addrs[:5]))
    return result


# ---------------- 给 AI 工具用的只读入口 ----------------
def mailbox_counts(user: str) -> tuple:
    conn = storage.connect()
    try:
        total = conn.execute(
            'SELECT COUNT(*) FROM mail_messages WHERE user = ?', (user,)).fetchone()[0]
        unread = conn.execute(
            'SELECT COUNT(*) FROM mail_messages WHERE user = ? AND seen = 0',
            (user,)).fetchone()[0]
    finally:
        conn.close()
    return int(total or 0), int(unread or 0)


def empty_hint(user: str) -> str:
    """邮箱为空时给 AI 的一句人话提示。"""
    if not configured():
        return ('QQ 邮箱还没有配置（在项目根目录 .env 填写 QQMAIL_ADDR 和 '
                'QQMAIL_AUTH_CODE 后重启服务）。')
    try:
        total, _unread = mailbox_counts(user)
    except storage.StorageUnavailable as exc:
        return '读取邮箱缓存失败：' + str(exc)[:100]
    if total == 0:
        return '邮箱还没有同步，请先打开 /mail 页面点「刷新」同步本地缓存后再查询。'
    return ''


def search_cached(user: str, query: str = '', sender: str = '',
                  unread_only: bool = False, folder: str = '',
                  limit: int = 5) -> dict:
    """查本地缓存的邮件（不连网），按时间倒序。"""
    where = ['user = ?']
    params = [user]
    folder_key = ''
    if folder:
        folder_key = resolve_folder(folder, user)
        if not folder_key:
            raise MailError('不认识的邮箱文件夹：%s' % str(folder)[:40], 400)
        where.append('folder = ?')
        params.append(folder_key)
    if unread_only:
        where.append('seen = 0')
    if sender:
        like = '%' + sender + '%'
        where.append('(from_name LIKE ? OR from_addr LIKE ?)')
        params.extend([like, like])
    if query:
        like = '%' + query + '%'
        where.append('(subject LIKE ? OR snippet LIKE ? OR body_text LIKE ? '
                     'OR from_name LIKE ? OR from_addr LIKE ?)')
        params.extend([like, like, like, like, like])
    clause = ' AND '.join(where)
    try:
        limit = max(1, min(10, int(limit)))
    except (TypeError, ValueError):
        limit = 5
    conn = storage.connect()
    try:
        total = conn.execute(
            'SELECT COUNT(*) FROM mail_messages WHERE ' + clause, params).fetchone()[0]
        rows = [dict(r) for r in conn.execute(
            'SELECT id, folder, subject, from_name, from_addr, snippet, sent_at, '
            'seen, flagged, has_attachments FROM mail_messages WHERE ' + clause +
            ' ORDER BY sent_at DESC, uid DESC, id DESC LIMIT ?',
            params + [limit]).fetchall()]
    finally:
        conn.close()
    items = []
    for row in rows:
        brief = _brief_row(row)
        items.append({
            'id': brief['id'],
            'folder': brief['folderName'],
            'subject': brief['subject'],
            'from': brief['from'],
            'sentAt': brief['sentAt'],
            'seen': brief['seen'],
            'flagged': brief['flagged'],
            'hasAttachments': brief['hasAttachments'],
            'snippet': brief['snippet'],
        })
    return {'total': int(total or 0), 'items': items, 'folder': folder_label(folder_key) if folder_key else ''}


def get_cached_detail(user: str, msg_id) -> dict | None:
    """AI 工具取详情：优先用缓存；正文没加载过且邮箱已配置时尝试按需拉取。"""
    row = get_message_row(user, msg_id)
    if not row:
        return None
    note = ''
    if row['body_status'] == 'none':
        if configured():
            try:
                row = fetch_body_for(user, msg_id) or row
            except MailError as exc:
                row = get_message_row(user, msg_id) or row
                note = '正文暂时没拉下来：' + str(exc)[:120]
        else:
            note = _NOT_CONFIGURED_MSG
    elif row['body_status'] in ('error', 'skipped'):
        note = row['body_error'] or '正文没有加载成功。'
    body = str(row['body_text'] or '')
    if not body and row['body_html']:
        body = html_to_text(row['body_html'])
    attachments = []
    for item in _parse_json_list(row['attachments_json']):
        if isinstance(item, dict):
            attachments.append({
                'index': int(item.get('index') or 0),
                'name': str(item.get('name') or '未命名附件'),
                'size': int(item.get('size') or 0),
            })
    return {
        'id': int(row['id']),
        'folder': folder_label(row['folder']),
        'subject': row['subject'] or '（无主题）',
        'fromName': row['from_name'] or '',
        'fromAddr': row['from_addr'] or '',
        'from': row['from_name'] or row['from_addr'] or '未知发件人',
        'to': _parse_json_list(row['to_addrs']),
        'cc': _parse_json_list(row['cc_addrs']),
        'sentAt': row['sent_at'] or '',
        'seen': bool(row['seen']),
        'flagged': bool(row['flagged']),
        'hasAttachments': bool(row['has_attachments']),
        'attachments': attachments,
        'text': body,
        'snippet': row['snippet'] or '',
        'bodyStatus': row['body_status'],
        'note': note,
    }
