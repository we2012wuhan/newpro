# -*- coding: utf-8 -*-
"""
电子书阅读器（/books）
======================
只读浏览阿里云盘（复用 /media 的 OpenList 网关）里的 PDF / EPUB / TXT / MD，
阅读进度 / 收藏存本地 SQLite（book_state），按登录账号隔离。

    浏览器 /books
      -> LoginGate 登录校验
      -> 本模块向 OpenList 要目录 / 文件信息 / 临时直链
      -> /books/stream 带 Range 转发，书文件不落盘
      -> 偏好（配色 / 字号 / 亮度）在浏览器 localStorage，进度在 SQLite

接口一览：
  GET  /books                      页面（书架 + 阅读视图）
  GET  /books/api/status           配置 / 连通性 / 实际生效根目录
  GET  /books/api/list             列目录（目录 + 支持的电子书 + 不支持的提示）
  GET  /books/api/progress         某本书的进度 / 收藏
  POST /books/api/progress         保存进度
  GET  /books/api/recent           最近在读
  GET  /books/api/favorites        收藏
  POST /books/api/favorite         收藏 / 取消收藏
  GET  /books/api/highlights       某本书的划线列表
  POST /books/api/highlights       新建一条划线（只支持 TXT / MD / EPUB，单色）
  DELETE /books/api/highlights/{id} 删除划线
  POST /books/api/highlights/note  把选中文字 / 划线保存到今天的每日记录
  GET  /books/stream               带 Range 的书文件字节流

硬边界：
  1. 只读：只调用 OpenList 的登录、/api/fs/list、/api/fs/get 和上游 GET；
  2. 路径必须落在 BOOKS_ROOT（缺省跟随 ALIST_ROOT）内，`..` 等片段直接丢弃；
  3. 阅读进度 / 收藏 / 划线只写本地 SQLite，按账号隔离；
  4. 流式响应 64 KB 一片，不把整本书读进内存；
  5. AList 密码只在服务端，页面和流地址都不暴露。
"""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

from fastapi import APIRouter, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response

from . import alist_gateway as alist
from . import daily_notes
from . import storage
from .alist_gateway import AlistError

router = APIRouter()
_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'books.html'

TOOL = 'books'
LIST_MAX = 500
LOCATOR_MAX = 4096
# 划线 / 摘录：PDF 暂不支持文字层，阶段一只做 TXT / MD / EPUB，单色
HIGHLIGHT_FORMATS = ('txt', 'md', 'epub')
HIGHLIGHT_COLORS = ('yellow',)
HIGHLIGHT_QUOTE_MAX = 4000
HIGHLIGHT_NOTE_QUOTE_MAX = 2000
HIGHLIGHT_MAX_PER_BOOK = 1000

# 能直接阅读的格式（全部小写扩展名）
BOOK_FORMATS = {'.pdf': 'pdf', '.epub': 'epub', '.txt': 'txt', '.md': 'md', '.markdown': 'md'}
# 已知是电子书、但 v1 不支持的格式：列出来置灰并提示
UNSUPPORTED_BOOK = {'.mobi', '.azw', '.azw3', '.kfx', '.fb2', '.chm', '.djvu', '.lit'}
HTML_EXT = {'.html', '.htm'}

BOOK_MIME = {
    '.pdf': 'application/pdf',
    '.epub': 'application/epub+zip',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.markdown': 'text/markdown; charset=utf-8',
}

# 网关薄包装：测试 patch 本模块的同名函数即可拦截
_list_dir = alist.list_dir
_file_info = alist.file_info
_resolve_stream_url = alist.resolve_stream_url
_open_upstream = alist.open_upstream
_proxy_response = alist.proxy_response
_request = alist.request


class BooksError(AlistError):
    """参数 / 路径沙箱错误（返回 400）。"""


class _Unauthorized(RuntimeError):
    pass


def _user(request: Request) -> str:
    return getattr(request.state, 'user', '') or ''


def _need_user(request: Request) -> str:
    user = _user(request)
    if not user:
        raise _Unauthorized()
    return user


def _error(message: str, code: int = 400) -> JSONResponse:
    return JSONResponse({'ok': False, 'error': message, 'message': message}, status_code=code)


async def _body(request: Request) -> dict:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    return payload if isinstance(payload, dict) else {}


def _clean(value, limit: int) -> str:
    return ' '.join(str(value or '').split())[:limit]


# ---------------------------------------------------------------
# 根目录与路径沙箱
# ---------------------------------------------------------------
def _books_root() -> str:
    """电子书自己的边界：BOOKS_ROOT 优先，缺省跟随 ALIST_ROOT（默认 /）。

    BOOKS_ROOT 独立于 ALIST_ROOT，方便以后 /media 只暴露影音目录、
    /books 指向 /阿里云盘/电子书；不在根内的路径一律拒绝。
    """
    return alist.norm_path(alist.env('BOOKS_ROOT') or alist.env('ALIST_ROOT', '/'))


def _safe_path(raw) -> str:
    text = str(raw or '/').replace('\\', '/')
    if '..' in text.split('/'):
        raise BooksError('路径不能包含 ..')
    path = alist.norm_path(text)
    root = _books_root()
    if root != '/':
        if path == '/':
            return root
        if path != root and not path.startswith(root + '/'):
            raise BooksError('这个路径不在电子书范围内')
    return path


# ---------------------------------------------------------------
# 格式与展示字段
# ---------------------------------------------------------------
def _format_of(name: str) -> str:
    return BOOK_FORMATS.get(alist.ext(name), '')


def _unsupported_of(name: str) -> str:
    ext = alist.ext(name)
    if ext in HTML_EXT:
        return 'HTML 电子书暂不支持，可以先转成 EPUB 或 TXT 再读'
    if ext in UNSUPPORTED_BOOK:
        return '%s 格式暂不支持，可以先转成 EPUB 或 PDF 再读' % ext.lstrip('.').upper()
    return ''


def _title_of(name: str) -> str:
    text = str(name or '').strip()
    ext = alist.ext(text)
    if ext and text.lower().endswith(ext) and len(text) > len(ext):
        return text[:-len(ext)]
    return text


def _crumbs(path: str) -> list:
    root = _books_root()
    if root == '/':
        rel = path.strip('/')
        label = '电子书'
    else:
        rel = path[len(root):].strip('/') if path != root else ''
        label = root.rstrip('/').rsplit('/', 1)[-1] or '电子书'
    out = [{'name': label, 'path': root}]
    if rel:
        acc = root.rstrip('/')
        for part in rel.split('/'):
            acc += '/' + part
            out.append({'name': part, 'path': acc})
    return out


def _state_item(row: dict) -> dict:
    path = str(row.get('path') or '')
    name = path.rstrip('/').rsplit('/', 1)[-1]
    fmt = row.get('format') or _format_of(name)
    return {
        'name': name,
        'title': row.get('title') or _title_of(name) or name,
        'path': path,
        'is_dir': False,
        'format': fmt,
        'size': 0,
        'modified': row.get('updated_at') or '',
        'supported': bool(fmt),
        'hint': '',
        'favorite': bool(row.get('favorite')),
        'percent': float(row.get('percent') or 0),
        'locator': row.get('locator') or '',
        'page': int(row.get('page') or 0),
        'total': int(row.get('total') or 0),
        'last_read_at': row.get('last_read_at') or '',
    }


def _dir_item(name: str, path: str, modified: str = '') -> dict:
    return {
        'name': name,
        'title': name,
        'path': path,
        'is_dir': True,
        'format': '',
        'size': 0,
        'modified': modified,
        'supported': True,
        'hint': '',
        'favorite': False,
        'percent': 0.0,
        'locator': '',
        'page': 0,
        'total': 0,
        'last_read_at': '',
    }


# ---------------------------------------------------------------
# 划线 / 摘录 → 每日记录
# ---------------------------------------------------------------
def _highlight_path(raw):
    target = _safe_path(raw)
    fmt = _format_of(target)
    if not fmt:
        raise BooksError('只有支持的电子书文件能划线或摘录。')
    if fmt not in HIGHLIGHT_FORMATS:
        raise BooksError('PDF 暂不支持文字划线与摘录，目前支持 TXT / MD / EPUB。')
    return target, fmt


def _highlight_out(row: dict) -> dict:
    return {
        'id': int(row.get('id') or 0),
        'path': row.get('path') or '',
        'title': row.get('title') or '',
        'format': row.get('format') or '',
        'locator': row.get('locator') if isinstance(row.get('locator'), dict) else {},
        'quote': row.get('quote') or '',
        'color': row.get('color') or 'yellow',
        'chapter': row.get('chapter') or '',
        'percent': float(row.get('percent') or 0),
        'createdAt': row.get('created_at') or '',
        'updatedAt': row.get('updated_at') or '',
    }


def _clean_quote(raw, limit: int = HIGHLIGHT_QUOTE_MAX) -> str:
    quote = str(raw or '').replace('\r\n', '\n').replace('\r', '\n').strip()
    if not quote:
        raise BooksError('选中的文字是空的。')
    if len(quote) > limit:
        raise BooksError('选中的文字太长（最多 %d 字）。' % limit)
    return quote


def _parse_highlight_locator(raw) -> str:
    if not isinstance(raw, dict) or not raw:
        raise BooksError('划线位置格式不对。')
    try:
        locator = json.dumps(raw, ensure_ascii=False, separators=(',', ':'))
    except (TypeError, ValueError):
        raise BooksError('划线位置格式不对。') from None
    if len(locator) > LOCATOR_MAX:
        raise BooksError('划线位置太长，没有保存。')
    return locator


def _parse_percent(raw) -> float:
    try:
        value = float(raw or 0)
    except (TypeError, ValueError):
        raise BooksError('阅读进度格式不对。') from None
    if value != value:
        raise BooksError('阅读进度格式不对。')
    return round(min(100.0, max(0.0, value)), 2)


def _highlight_note_content(quote: str, title: str, chapter: str, percent: float) -> str:
    title = _clean(title, 200) or '未命名书籍'
    meta = []
    if chapter:
        meta.append(_clean(chapter, 120))
    if percent > 0:
        meta.append('%d%%' % int(round(percent)))
    suffix = '——《%s》' % title
    if meta:
        suffix += ' ' + ' · '.join(meta)
    return '「%s」\n\n%s' % (quote, suffix)


def _highlight_note_tags(title: str) -> list:
    tags = ['读书摘录']
    tag_title = _clean(title, 20)
    if tag_title and tag_title.casefold() != '读书摘录':
        tags.append(tag_title)
    return tags


def _note_item(note: dict) -> dict:
    return {
        'id': note.get('id'),
        'day': note.get('day') or '',
        'content': note.get('content') or '',
        'tags': list(note.get('tags') or []),
        'importance': int(note.get('importance') or 0),
        'createdAt': note.get('created_at') or '',
        'updatedAt': note.get('updated_at') or '',
    }


# ---------------------------------------------------------------
# 页面与接口
# ---------------------------------------------------------------
@router.get('/books', response_class=HTMLResponse)
def books_page(request: Request):
    try:
        storage.log_usage(_user(request), TOOL, 'open')
    except Exception:
        pass
    try:
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    except OSError:
        return HTMLResponse(
            '<!doctype html><meta charset="utf-8"><title>电子书</title>'
            '<p>缺少 templates/books.html 模板文件。</p>', status_code=500)
    return HTMLResponse(html)


@router.get('/books/api/status')
def books_status(request: Request):
    try:
        _need_user(request)
    except _Unauthorized:
        return _error('未登录。', 401)
    configured = bool(alist.env('ALIST_PASSWORD'))
    out = {
        'ok': configured, 'configured': configured, 'connected': False,
        'root': _books_root(), 'error': '',
    }
    if not configured:
        out['error'] = '还没有配置 ALIST_PASSWORD，电子书暂时无法读取阿里云盘。'
        return JSONResponse(out)
    try:
        _request('/api/fs/list', {
            'path': out['root'], 'password': '', 'page': 1, 'per_page': 1, 'refresh': False,
        }, timeout=12)
        out['connected'] = True
        out['ok'] = True
    except AlistError as exc:
        out['error'] = str(exc)
    except Exception:
        out['error'] = '电子书暂时连不上云盘。'
    return JSONResponse(out)


@router.get('/books/api/list')
def books_list(request: Request, path: str = Query(''), refresh: int = Query(0)):
    try:
        user = _need_user(request)
        target = _safe_path(path or _books_root())
        raw_items = _list_dir(target, refresh=bool(refresh))
        states = {row['path']: row for row in storage.book_state_rows(user)}
        items = []
        for entry in raw_items:
            if not isinstance(entry, dict):
                continue
            name = str(entry.get('name') or '')
            if not name:
                continue
            item_path = alist.join_path(target, name)
            if entry.get('is_dir'):
                items.append(_dir_item(name, item_path, str(entry.get('modified') or '')))
                continue
            fmt = _format_of(name)
            hint = '' if fmt else _unsupported_of(name)
            if not fmt and not hint:
                continue
            state = states.get(item_path) or {}
            items.append({
                'name': name,
                'title': state.get('title') or _title_of(name),
                'path': item_path,
                'is_dir': False,
                'format': fmt,
                'size': int(entry.get('size') or 0),
                'modified': str(entry.get('modified') or ''),
                'supported': bool(fmt),
                'hint': hint,
                'favorite': bool(state.get('favorite')),
                'percent': float(state.get('percent') or 0),
                'locator': state.get('locator') or '',
                'page': int(state.get('page') or 0),
                'total': int(state.get('total') or 0),
                'last_read_at': state.get('last_read_at') or '',
            })
        items.sort(key=lambda row: (not row['is_dir'], row['name'].lower()))
        truncated = len(items) > LIST_MAX
        items = items[:LIST_MAX]
        return JSONResponse({
            'ok': True, 'path': target, 'root': _books_root(),
            'crumbs': _crumbs(target), 'items': items, 'truncated': truncated,
        })
    except _Unauthorized:
        return _error('未登录。', 401)
    except AlistError as exc:
        return _error(str(exc), 400)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    except Exception:
        return _error('读取电子书目录失败。', 502)


@router.get('/books/api/progress')
def books_progress(request: Request, path: str = Query('')):
    try:
        user = _need_user(request)
        target = _safe_path(path)
        if not _format_of(target):
            raise BooksError('只有支持的电子书文件能记录进度。')
        row = storage.book_state_get(user, target)
        data = dict(row)
        data['path'] = target
        return JSONResponse({'ok': True, 'item': _state_item(data)})
    except _Unauthorized:
        return _error('未登录。', 401)
    except AlistError as exc:
        return _error(str(exc), 400)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)


@router.post('/books/api/progress')
async def books_progress_save(request: Request):
    try:
        user = _need_user(request)
        body = await _body(request)
        target = _safe_path(body.get('path'))
        fmt = _format_of(target)
        if not fmt:
            raise BooksError('只有支持的电子书文件能记录进度。')
        try:
            percent = min(100.0, max(0.0, float(body.get('percent') or 0)))
        except (TypeError, ValueError):
            raise BooksError('阅读进度格式不对。') from None
        raw_locator = body.get('locator')
        if raw_locator in (None, ''):
            locator = ''
        elif isinstance(raw_locator, dict):
            try:
                locator = json.dumps(raw_locator, ensure_ascii=False, separators=(',', ':'))
            except (TypeError, ValueError):
                raise BooksError('阅读位置格式不对。') from None
            if len(locator) > LOCATOR_MAX:
                raise BooksError('阅读位置太长，没有保存。')
        else:
            raise BooksError('阅读位置格式不对。')
        try:
            page = max(0, int(body.get('page') or 0))
            total = max(0, int(body.get('total') or 0))
        except (TypeError, ValueError):
            raise BooksError('页码格式不对。') from None
        if total > 0 and page > total:
            page = total
        # title 留空时由存储层保留旧标题，展示时再回退到文件名
        title = _clean(body.get('title'), 240)
        row = storage.book_state_set(
            user, target, title=title, format=fmt,
            percent=round(percent, 2), locator=locator, page=page, total=total)
        return JSONResponse({'ok': True, 'item': _state_item(row)})
    except _Unauthorized:
        return _error('未登录。', 401)
    except AlistError as exc:
        return _error(str(exc), 400)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    except Exception:
        return _error('阅读进度没有保存成功。', 500)


@router.get('/books/api/recent')
def books_recent(request: Request, limit: int = Query(30)):
    try:
        user = _need_user(request)
        rows = storage.book_state_recent(user, limit)
        return JSONResponse({'ok': True, 'items': [_state_item(row) for row in rows]})
    except _Unauthorized:
        return _error('未登录。', 401)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)


@router.get('/books/api/favorites')
def books_favorites(request: Request):
    try:
        user = _need_user(request)
        rows = storage.book_state_favorites(user)
        return JSONResponse({'ok': True, 'items': [_state_item(row) for row in rows]})
    except _Unauthorized:
        return _error('未登录。', 401)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)


@router.post('/books/api/favorite')
async def books_favorite(request: Request):
    try:
        user = _need_user(request)
        body = await _body(request)
        target = _safe_path(body.get('path'))
        fmt = _format_of(target)
        if not fmt:
            raise BooksError('只有支持的电子书文件能收藏。')
        title = _clean(body.get('title'), 240)
        row = storage.book_state_set(
            user, target, title=title, format=fmt, favorite=bool(body.get('favorite')))
        return JSONResponse({'ok': True, 'item': _state_item(row)})
    except _Unauthorized:
        return _error('未登录。', 401)
    except AlistError as exc:
        return _error(str(exc), 400)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    except Exception:
        return _error('收藏没有保存成功。', 500)


@router.get('/books/api/highlights')
def books_highlights(request: Request, path: str = Query('')):
    try:
        user = _need_user(request)
        target, _fmt = _highlight_path(path)
        rows = storage.book_highlight_list(user, target)
        return JSONResponse({'ok': True, 'items': [_highlight_out(row) for row in rows]})
    except _Unauthorized:
        return _error('未登录。', 401)
    except AlistError as exc:
        return _error(str(exc), 400)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    except Exception:
        return _error('读取划线失败。', 500)


@router.post('/books/api/highlights')
async def books_highlight_add(request: Request):
    try:
        user = _need_user(request)
        body = await _body(request)
        target, fmt = _highlight_path(body.get('path'))
        quote = _clean_quote(body.get('quote'), HIGHLIGHT_QUOTE_MAX)
        locator = _parse_highlight_locator(body.get('locator'))
        raw_color = body.get('color')
        color = str(raw_color or 'yellow').strip() or 'yellow'
        if color not in HIGHLIGHT_COLORS:
            raise BooksError('目前只支持一种划线颜色。')
        percent = _parse_percent(body.get('percent'))
        title = _clean(body.get('title'), 240) or _title_of(target)
        chapter = _clean(body.get('chapter'), 120)
        if storage.book_highlight_count(user, target) >= HIGHLIGHT_MAX_PER_BOOK:
            raise BooksError('这本书的划线太多了，请先删除一些。')
        row = storage.book_highlight_add(
            user, target, title=title, format=fmt, locator=locator, quote=quote,
            color=color, chapter=chapter, percent=percent)
        return JSONResponse({'ok': True, 'item': _highlight_out(row)})
    except _Unauthorized:
        return _error('未登录。', 401)
    except AlistError as exc:
        return _error(str(exc), 400)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    except Exception:
        return _error('划线没有保存成功。', 500)


@router.delete('/books/api/highlights/{highlight_id}')
def books_highlight_delete(request: Request, highlight_id: int):
    try:
        user = _need_user(request)
        if highlight_id <= 0:
            return _error('找不到这条划线。', 404)
        removed = storage.book_highlight_delete(user, highlight_id)
        if not removed:
            return _error('找不到这条划线。', 404)
        return JSONResponse({'ok': True, 'id': highlight_id})
    except _Unauthorized:
        return _error('未登录。', 401)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    except Exception:
        return _error('删除划线失败。', 500)


@router.post('/books/api/highlights/note')
async def books_highlight_to_note(request: Request):
    try:
        user = _need_user(request)
        body = await _body(request)
        hid = body.get('id')
        if hid not in (None, ''):
            try:
                hid_int = int(hid)
            except (TypeError, ValueError):
                raise BooksError('划线编号不对。') from None
            row = storage.book_highlight_get(user, hid_int)
            if not row:
                raise BooksError('找不到这条划线。')
            target = _safe_path(row.get('path'))
            fmt = _format_of(target)
            if fmt not in HIGHLIGHT_FORMATS:
                raise BooksError('这类书籍暂不支持摘录。')
            title = _clean(row.get('title'), 240) or _title_of(target)
            chapter = _clean(row.get('chapter'), 120)
            percent = _parse_percent(row.get('percent'))
            raw_quote = str(row.get('quote') or '').strip()
            if len(raw_quote) > HIGHLIGHT_NOTE_QUOTE_MAX:
                quote = raw_quote[:HIGHLIGHT_NOTE_QUOTE_MAX].rstrip() + '…'
            else:
                quote = raw_quote
            if not quote:
                raise BooksError('这条划线是空的。')
        else:
            target, _fmt = _highlight_path(body.get('path'))
            quote = _clean_quote(body.get('quote'), HIGHLIGHT_NOTE_QUOTE_MAX)
            title = _clean(body.get('title'), 240) or _title_of(target)
            chapter = _clean(body.get('chapter'), 120)
            percent = _parse_percent(body.get('percent'))
        content = _highlight_note_content(quote, title, chapter, percent)
        tags = _highlight_note_tags(title)
        today = date.today().isoformat()
        for note in storage.daily_note_list(user, day=today, limit=500):
            if (note.get('content') or '') == content:
                return JSONResponse({'ok': True, 'duplicate': True, 'item': _note_item(note)})
        item = daily_notes.create_note_for_user(
            user, content=content, day=today, tags=tags, importance='0')
        return JSONResponse({'ok': True, 'duplicate': False, 'item': item})
    except _Unauthorized:
        return _error('未登录。', 401)
    except daily_notes.NoteError as exc:
        return _error(str(exc), exc.status)
    except AlistError as exc:
        return _error(str(exc), 400)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    except Exception:
        return _error('保存到每日记录失败。', 500)


@router.get('/books/stream')
def books_stream(request: Request, path: str = Query('')):
    try:
        _need_user(request)
    except _Unauthorized:
        return Response('未登录。', status_code=401, media_type='text/plain; charset=utf-8')
    try:
        target = _safe_path(path)
    except AlistError as exc:
        return Response(str(exc), status_code=400, media_type='text/plain; charset=utf-8')
    if not _format_of(target):
        return Response('只支持 PDF / EPUB / TXT / MD 电子书', status_code=404,
                        media_type='text/plain; charset=utf-8')
    try:
        info = _file_info(target)
        stream_url, is_alist = _resolve_stream_url(info.get('raw_url'))
    except AlistError as exc:
        return Response(str(exc), status_code=502, media_type='text/plain; charset=utf-8')
    except Exception:
        return Response('读取书籍地址失败', status_code=502, media_type='text/plain; charset=utf-8')

    try:
        upstream = _open_upstream(request, stream_url, is_alist)
    except AlistError as exc:
        return Response(str(exc), status_code=502, media_type='text/plain; charset=utf-8')

    return _proxy_response(
        upstream, content_type=BOOK_MIME.get(alist.ext(target), ''),
        bad_status_message='云盘没有返回电子书数据')
