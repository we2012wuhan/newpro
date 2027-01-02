# -*- coding: utf-8 -*-
# 笔记簿（页面在 /notebook）
# ------------------------------------------------------------
# 一款「纸张感」的个人笔记：左列文件夹 + 索引、右侧书写，标题 / 正文 / 标签 / 置顶，
# 边写边自动保存，支持全文搜索（标题 + 正文 + 标签，忽略空格差异）。
# 记录走 history 表：笔记 tool='notebook'，文件夹 tool='notebook-folder'，
# 都按登录账号隔离，换设备打开还在。
#
#   GET    /notebook                          页面
#   GET    /notebook/api/notes                列表（?q= 全文搜索）
#   GET    /notebook/api/notes/{id}           单条
#   POST   /notebook/api/notes                新建
#   PUT    /notebook/api/notes/{id}           保存
#   DELETE /notebook/api/notes/{id}           删除
#   GET    /notebook/api/folders              文件夹列表（带笔记计数）
#   POST   /notebook/api/folders              新建文件夹
#   PUT    /notebook/api/folders/{id}         重命名
#   DELETE /notebook/api/folders/{id}         删除（里面的笔记移到未分类）
#
# 刻意不做 Markdown 渲染、附件、协同和版本历史 —— 只解决「写得进去、找得回来」。
from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, Body, Request
from fastapi.responses import HTMLResponse, JSONResponse

from . import storage

router = APIRouter()

TOOL = 'notebook'
FOLDER_TOOL = 'notebook-folder'
TITLE_MAX = 120
BODY_MAX = 20000
TAGS_MAX = 8
TAG_MAX = 16
FOLDER_NAME_MAX = 24
FOLDERS_MAX = 50
LIST_LIMIT = 300          # list_records 最多回 500 条，个人笔记用 300 足够
_TEMPLATE_FILE = Path(__file__).resolve().parent.parent / 'templates' / 'notebook.html'
_BLANK_RE = re.compile(r'\s+')


class NotebookError(RuntimeError):
    """可以直接展示给用户的错误。"""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _user(request: Request) -> str:
    # LoginGate 中间件把登录用户名写在这里；没登录根本走不到路由
    return getattr(request.state, 'user', '') or ''


def _error(message: str, code: int = 400) -> JSONResponse:
    return JSONResponse({'ok': False, 'message': message}, status_code=code)


def _squeeze(text) -> str:
    """去掉所有空白再比较：搜「笔记簿」也能命中「笔记 簿」。"""
    return _BLANK_RE.sub('', str(text or '')).lower()


def _clean_title(value) -> str:
    text = ' '.join(str(value or '').replace('\r', '\n').split('\n'))
    text = ' '.join(text.split())
    if len(text) > TITLE_MAX:
        raise NotebookError('标题最多 %d 个字。' % TITLE_MAX)
    return text


def _clean_body(value) -> str:
    text = str(value or '').replace('\r\n', '\n').replace('\r', '\n')
    text = text.rstrip()
    if len(text) > BODY_MAX:
        raise NotebookError('正文最多 %d 个字，太长的内容适合拆成多篇。' % BODY_MAX)
    return text


def _clean_tags(raw) -> list:
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        values = list(raw)
    else:
        text = str(raw).strip()
        values = re.split(r'[,，、\s]+', text) if text else []
    clean, seen = [], set()
    for item in values:
        tag = ' '.join(str(item or '').split()).lstrip('#').strip()
        if not tag:
            continue
        if len(tag) > TAG_MAX:
            raise NotebookError('单个标签最多 %d 个字。' % TAG_MAX)
        key = tag.casefold()
        if key in seen:
            continue
        seen.add(key)
        clean.append(tag)
    if len(clean) > TAGS_MAX:
        raise NotebookError('最多加 %d 个标签。' % TAGS_MAX)
    return clean


def _clean_pinned(value) -> bool:
    if isinstance(value, bool):
        return value
    return str(value or '').strip().lower() in ('1', 'true', 'yes', 'on')


def _clean_folder_name(value) -> str:
    text = ' '.join(str(value or '').split())
    if not text:
        raise NotebookError('文件夹名不能为空。')
    if len(text) > FOLDER_NAME_MAX:
        raise NotebookError('文件夹名最多 %d 个字。' % FOLDER_NAME_MAX)
    return text


def _clean_folder_id(value) -> int:
    """0 表示未分类；其余必须是正整数。"""
    if value is None or value == '' or value is False:
        return 0
    try:
        folder_id = int(value)
    except (TypeError, ValueError):
        raise NotebookError('文件夹参数不对。')
    if folder_id < 0:
        raise NotebookError('文件夹参数不对。')
    return folder_id


def _folder_of(payload) -> int:
    """从 payload 里读 folderId，脏数据一律当未分类。"""
    try:
        return max(0, int((payload or {}).get('folderId') or 0))
    except (TypeError, ValueError):
        return 0


def _require_folder(user: str, folder_id: int) -> None:
    """笔记只能挂到真实存在的文件夹上（0 = 未分类，不用查）。"""
    if not folder_id:
        return
    row = storage.get_record(user, folder_id)
    if not row or row.get('tool') != FOLDER_TOOL:
        raise NotebookError('文件夹不存在，刷新一下再试。')


def _excerpt(body: str, limit: int = 120) -> str:
    text = ' '.join(str(body or '').split())
    return text[:limit]


def _item(row: dict) -> dict:
    payload = row.get('payload') or {}
    body = str(payload.get('body') or '')
    tags = [str(tag) for tag in (payload.get('tags') or []) if str(tag).strip()]
    return {
        'id': row.get('id'),
        'title': str(row.get('title') or ''),
        'body': body,
        'tags': tags,
        'pinned': bool(payload.get('pinned')),
        'folderId': _folder_of(payload),
        'createdAt': row.get('created_at') or '',
        'updatedAt': payload.get('updatedAt') or row.get('created_at') or '',
    }


def _brief(item: dict) -> dict:
    """列表用的精简结构：不带正文全文，只给摘要和字数。"""
    return {
        'id': item['id'],
        'title': item['title'],
        'tags': item['tags'],
        'pinned': item['pinned'],
        'folderId': item['folderId'],
        'createdAt': item['createdAt'],
        'updatedAt': item['updatedAt'],
        'excerpt': _excerpt(item['body']),
        'chars': len(item['body']),
    }


def _load(user: str) -> list:
    rows = storage.list_records(TOOL, user, LIST_LIMIT)
    return [_item(row) for row in rows]


def _folder_rows(user: str) -> list:
    """文件夹按创建顺序排（list_records 是新的在前，这里翻回来）。"""
    return list(reversed(storage.list_records(FOLDER_TOOL, user, FOLDERS_MAX)))


# ---------------- 页面 ----------------
@router.get('/notebook', response_class=HTMLResponse)
def notebook_page() -> HTMLResponse:
    if _TEMPLATE_FILE.exists():
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    else:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body style="font-family:system-ui"><h2>模板文件缺失</h2>'
                '<p>请确认 templates/notebook.html 存在。</p></body></html>')
    return HTMLResponse(html)


# ---------------- 列表 / 单条 ----------------
@router.get('/notebook/api/notes')
def notes_list(request: Request, q: str = '') -> JSONResponse:
    user = _user(request)
    try:
        items = _load(user)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    query = _squeeze(q)
    if query:
        picked = []
        for item in items:
            hay = _squeeze(item['title'] + '\n' + item['body'] + '\n' + ' '.join(item['tags']))
            if query in hay:
                picked.append(item)
        items = picked
    # 置顶优先，其余按最近改动；updatedAt 是同格式的时间串，可直接比较
    items.sort(key=lambda it: it['updatedAt'] or it['createdAt'], reverse=True)
    items.sort(key=lambda it: 0 if it['pinned'] else 1)
    briefs = [_brief(item) for item in items]
    return JSONResponse({'ok': True, 'items': briefs, 'count': len(briefs)})


@router.get('/notebook/api/notes/{note_id}')
def notes_get(note_id: int, request: Request) -> JSONResponse:
    try:
        row = storage.get_record(_user(request), note_id)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not row or row.get('tool') != TOOL:
        return _error('找不到这条笔记。', 404)
    return JSONResponse({'ok': True, 'item': _item(row)})


# ---------------- 新建 / 保存 / 删除 ----------------
@router.post('/notebook/api/notes')
def notes_create(request: Request, payload: dict | None = Body(default=None)) -> JSONResponse:
    payload = payload or {}
    user = _user(request)
    try:
        title = _clean_title(payload.get('title'))
        body = _clean_body(payload.get('body'))
        tags = _clean_tags(payload.get('tags'))
        if not title and not body and not tags:
            raise NotebookError('先写点什么再保存。')
        pinned = _clean_pinned(payload.get('pinned'))
        folder_id = _clean_folder_id(payload.get('folderId'))
        _require_folder(user, folder_id)
        now = storage.now_str()
        row = storage.add_record(TOOL, user, title, {
            'body': body,
            'tags': tags,
            'pinned': pinned,
            'folderId': folder_id,
            'updatedAt': now,
        })
        item = {
            'id': row.get('id'),
            'title': title,
            'body': body,
            'tags': tags,
            'pinned': pinned,
            'folderId': folder_id,
            'createdAt': row.get('created_at') or now,
            'updatedAt': now,
        }
    except NotebookError as exc:
        return _error(str(exc), exc.status)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': item})


@router.put('/notebook/api/notes/{note_id}')
def notes_update(note_id: int, request: Request,
                 payload: dict | None = Body(default=None)) -> JSONResponse:
    payload = payload or {}
    user = _user(request)
    try:
        row = storage.get_record(user, note_id)
        if not row or row.get('tool') != TOOL:
            return _error('找不到这条笔记。', 404)
        old = row.get('payload') or {}
        title = _clean_title(payload.get('title')) if 'title' in payload else str(row.get('title') or '')
        body = _clean_body(payload.get('body')) if 'body' in payload else str(old.get('body') or '')
        tags = _clean_tags(payload.get('tags')) if 'tags' in payload else list(old.get('tags') or [])
        pinned = _clean_pinned(payload.get('pinned')) if 'pinned' in payload else bool(old.get('pinned'))
        folder_id = _clean_folder_id(payload.get('folderId')) if 'folderId' in payload else _folder_of(old)
        _require_folder(user, folder_id)
        now = storage.now_str()
        affected = storage.update_record(user, note_id, payload={
            'body': body,
            'tags': tags,
            'pinned': pinned,
            'folderId': folder_id,
            'updatedAt': now,
        }, title=title)
        if not affected:
            # update_record 返回 0 说明这条记录不属于当前账号
            return _error('找不到这条笔记。', 404)
        item = {
            'id': note_id,
            'title': title,
            'body': body,
            'tags': tags,
            'pinned': pinned,
            'folderId': folder_id,
            'createdAt': row.get('created_at') or '',
            'updatedAt': now,
        }
    except NotebookError as exc:
        return _error(str(exc), exc.status)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': item})


@router.delete('/notebook/api/notes/{note_id}')
def notes_delete(note_id: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        row = storage.get_record(user, note_id)
        if not row or row.get('tool') != TOOL:
            return _error('找不到这条笔记。', 404)
        removed = storage.delete_record(user, note_id)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not removed:
        return _error('找不到这条笔记。', 404)
    return JSONResponse({'ok': True})


# ---------------- 文件夹 ----------------
@router.get('/notebook/api/folders')
def folders_list(request: Request) -> JSONResponse:
    """文件夹列表 + 每个文件夹的笔记数；计数是现算的，改名 / 移动后不用额外维护。"""
    user = _user(request)
    try:
        notes = _load(user)
        rows = _folder_rows(user)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    valid = {row.get('id') for row in rows}
    counts = {}
    for item in notes:
        folder_id = item['folderId'] if item['folderId'] in valid else 0
        counts[folder_id] = counts.get(folder_id, 0) + 1
    folders = [{
        'id': row.get('id'),
        'name': str(row.get('title') or '未命名文件夹'),
        'count': counts.get(row.get('id'), 0),
    } for row in rows]
    return JSONResponse({
        'ok': True,
        'folders': folders,
        'total': len(notes),
        'unclassified': counts.get(0, 0),
    })


@router.post('/notebook/api/folders')
def folder_create(request: Request, payload: dict | None = Body(default=None)) -> JSONResponse:
    payload = payload or {}
    user = _user(request)
    try:
        name = _clean_folder_name(payload.get('name'))
        rows = _folder_rows(user)
        if len(rows) >= FOLDERS_MAX:
            raise NotebookError('最多建 %d 个文件夹。' % FOLDERS_MAX)
        key = name.casefold()
        if any(str(row.get('title') or '').strip().casefold() == key for row in rows):
            raise NotebookError('已经有同名文件夹了。')
        row = storage.add_record(FOLDER_TOOL, user, name, {'updatedAt': storage.now_str()})
    except NotebookError as exc:
        return _error(str(exc), exc.status)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'folder': {
        'id': row.get('id'), 'name': name, 'count': 0}})


@router.put('/notebook/api/folders/{folder_id}')
def folder_rename(folder_id: int, request: Request,
                  payload: dict | None = Body(default=None)) -> JSONResponse:
    payload = payload or {}
    user = _user(request)
    try:
        row = storage.get_record(user, folder_id)
        if not row or row.get('tool') != FOLDER_TOOL:
            return _error('找不到这个文件夹。', 404)
        name = _clean_folder_name(payload.get('name'))
        key = name.casefold()
        for other in _folder_rows(user):
            if other.get('id') != folder_id and \
                    str(other.get('title') or '').strip().casefold() == key:
                raise NotebookError('已经有同名文件夹了。')
        affected = storage.update_record(user, folder_id,
                                         payload=row.get('payload') or {}, title=name)
        if not affected:
            return _error('找不到这个文件夹。', 404)
    except NotebookError as exc:
        return _error(str(exc), exc.status)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'folder': {'id': folder_id, 'name': name}})


@router.delete('/notebook/api/folders/{folder_id}')
def folder_delete(folder_id: int, request: Request) -> JSONResponse:
    """删文件夹不删笔记：里面的笔记全部移到「未分类」，保留原改动时间。"""
    user = _user(request)
    try:
        row = storage.get_record(user, folder_id)
        if not row or row.get('tool') != FOLDER_TOOL:
            return _error('找不到这个文件夹。', 404)
        moved = 0
        for item in _load(user):
            if item['folderId'] != folder_id:
                continue
            storage.update_record(user, item['id'], payload={
                'body': item['body'],
                'tags': item['tags'],
                'pinned': item['pinned'],
                'folderId': 0,
                'updatedAt': item['updatedAt'],
            }, title=item['title'])
            moved += 1
        removed = storage.delete_record(user, folder_id)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not removed:
        return _error('找不到这个文件夹。', 404)
    return JSONResponse({'ok': True, 'moved': moved})


if __name__ == '__main__':
    import uvicorn
    from fastapi import FastAPI
    _app = FastAPI(title='笔记簿', version='1.0.0')
    _app.include_router(router)
    uvicorn.run(_app, host='127.0.0.1', port=8035)
