# -*- coding: utf-8 -*-
# 黄金圈思维（Golden Circle）
# ------------------------------------------------------------------
# 个人方向 / 自我发现版：从真实经历里找出反复出现的主题，
# 写出自己的 Why，再落到 How（做法 / 原则）和 What（正在做的事）。
#
#   ① 收集故事 → ② 找主题 → ③ 写 Why Statement → ④ How → ⑤ What
#
# 阶段一是纯确定性工具，不调用任何大模型（AI 教练留给阶段二）。
# 页面在 /golden-circle，快照存 SQLite history 表（tool = 'golden_circle'），
# 一行 = 一份黄金圈；快照可以一键转存成当天的每日记录（同内容当天不重复）。
#
#   GET    /golden-circle                          页面
#   GET    /golden-circle/api/snapshots            历史快照（摘要）
#   POST   /golden-circle/api/snapshots            新建快照
#   GET    /golden-circle/api/snapshots/{sid}      读一份快照
#   PATCH  /golden-circle/api/snapshots/{sid}      整包更新一份快照
#   DELETE /golden-circle/api/snapshots/{sid}      删除一份快照
#   POST   /golden-circle/api/snapshots/{sid}/note 转存到今天的每日记录
import json
import re
from datetime import date
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse

from . import daily_notes, storage

router = APIRouter()
_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'golden-circle.html'

TOOL = 'golden_circle'
V = 1
LIST_MAX = 60
SUBJECT_MAX = 60
STORY_MAX = 12
STORY_TEXT_MAX = 600
STORY_KINDS = ('peak', 'dip', 'unfair', 'flow', 'not')
THEME_MAX = 10
THEME_NAME_MAX = 60
WHY_CAND_MAX = 6
WHY_TEXT_MAX = 160
HOW_MAX = 8
HOW_TEXT_MAX = 120
WHAT_MAX = 12
WHAT_TEXT_MAX = 120
PAYLOAD_MAX = 30000
ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,32}$')


# ---------------- 小工具 ----------------
def _user(request: Request) -> str:
    """LoginGate 中间件把登录用户写在 request.state.user 上。"""
    return getattr(request.state, 'user', '') or ''


async def _body(request: Request) -> dict:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    return payload if isinstance(payload, dict) else {}


def _clean(value, limit: int) -> str:
    return re.sub(r'\s+', ' ', str(value or '')).strip()[:limit]


def _story_text(value, limit: int) -> str:
    """经历文本保留换行，只收拾多余空白。"""
    text = str(value or '').replace('\r\n', '\n').replace('\r', '\n')
    text = re.sub(r'[ \t]+', ' ', text)
    text = re.sub(r'\n{3,}', '\n\n', text).strip()
    return text[:limit].strip()


def _error(message: str, status: int = 400) -> JSONResponse:
    return JSONResponse({'ok': False, 'message': message}, status_code=status)


class _IdGen:
    """空 / 非法 / 重复的 id 统一换成 prefix + 序号。"""

    def __init__(self, prefix: str):
        self.prefix = prefix
        self.n = 0

    def make(self, raw, used: set) -> str:
        text = str(raw or '').strip()
        if ID_RE.match(text) and text not in used:
            used.add(text)
            return text
        while True:
            self.n += 1
            text = '%s%d' % (self.prefix, self.n)
            if text not in used:
                used.add(text)
                return text


def _raw_items(value, limit: int) -> list:
    if not isinstance(value, list):
        return []
    return value[:limit]


# ---------------- 归一化 ----------------
def _snapshot(raw) -> dict:
    """把前端 / 库里的东西洗成一份干净的快照；空条目直接丢掉。"""
    raw = raw if isinstance(raw, dict) else {}
    subject = _clean(raw.get('subject'), SUBJECT_MAX)

    used, gen = set(), _IdGen('s')
    stories = []
    for item in _raw_items(raw.get('stories'), STORY_MAX):
        if not isinstance(item, dict):
            continue
        text = _story_text(item.get('text'), STORY_TEXT_MAX)
        if not text:
            continue
        kind = item.get('kind') if item.get('kind') in STORY_KINDS else 'peak'
        stories.append({'id': gen.make(item.get('id'), used), 'kind': kind, 'text': text})

    used, gen = set(), _IdGen('t')
    themes = []
    for item in _raw_items(raw.get('themes'), THEME_MAX):
        if not isinstance(item, dict):
            continue
        name = _clean(item.get('name'), THEME_NAME_MAX)
        if not name:
            continue
        evidence = []
        raw_ev = item.get('evidence')
        if isinstance(raw_ev, list):
            for sid in raw_ev:
                sid = str(sid or '')
                if sid and sid not in evidence:
                    evidence.append(sid)
        themes.append({'id': gen.make(item.get('id'), used), 'name': name, 'evidence': evidence})

    used, gen = set(), _IdGen('h')
    hows = []
    for item in _raw_items(raw.get('hows'), HOW_MAX):
        if not isinstance(item, dict):
            continue
        text = _clean(item.get('text'), HOW_TEXT_MAX)
        if not text:
            continue
        hows.append({'id': gen.make(item.get('id'), used), 'text': text})

    story_ids = {s['id'] for s in stories}
    for theme in themes:
        theme['evidence'] = [sid for sid in theme['evidence'] if sid in story_ids]

    how_ids = {h['id'] for h in hows}
    used, gen = set(), _IdGen('w')
    whats = []
    for item in _raw_items(raw.get('whats'), WHAT_MAX):
        if not isinstance(item, dict):
            continue
        text = _clean(item.get('text'), WHAT_TEXT_MAX)
        if not text:
            continue
        link = str(item.get('howId') or '').strip()
        if link != 'why' and link not in how_ids:
            link = ''
        whats.append({'id': gen.make(item.get('id'), used), 'text': text, 'howId': link})

    candidates = []
    raw_cands = raw.get('whyCandidates')
    if isinstance(raw_cands, list):
        for item in raw_cands:
            if not isinstance(item, str):
                continue
            text = _clean(item, WHY_TEXT_MAX)
            if text and len(candidates) < WHY_CAND_MAX:
                candidates.append(text)

    return {
        'v': V,
        'subject': subject,
        'stories': stories,
        'themes': themes,
        'whyCandidates': candidates,
        'why': _clean(raw.get('why'), WHY_TEXT_MAX),
        'hows': hows,
        'whats': whats,
    }


def _has_content(data: dict) -> bool:
    return bool(data.get('why') or data.get('whyCandidates') or data.get('stories')
                or data.get('themes') or data.get('hows') or data.get('whats'))


def _title_of(data: dict) -> str:
    return data.get('subject') or (data.get('why') or '')[:30] or '我的黄金圈'


def _too_long(data: dict) -> bool:
    return len(json.dumps(data, ensure_ascii=False)) > PAYLOAD_MAX


# ---------------- 输出形状 ----------------
def _out(row: dict) -> dict:
    raw = row.get('payload') if isinstance(row.get('payload'), dict) else {}
    data = _snapshot(raw)
    updated = _clean(raw.get('updatedAt'), 24) or (row.get('created_at') or '')
    item = dict(data)
    item['id'] = row.get('id')
    item['title'] = row.get('title') or _title_of(data)
    item['createdAt'] = row.get('created_at') or ''
    item['updatedAt'] = updated
    return item


def _summary(row: dict) -> dict:
    item = _out(row)
    return {
        'id': item['id'],
        'title': item['title'],
        'subject': item['subject'],
        'why': item['why'],
        'storyCount': len(item['stories']),
        'themeCount': len(item['themes']),
        'howCount': len(item['hows']),
        'whatCount': len(item['whats']),
        'createdAt': item['createdAt'],
        'updatedAt': item['updatedAt'],
    }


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


def _note_content(data: dict) -> str:
    title = data.get('subject') or '我的黄金圈'
    hows = data.get('hows') or []
    how_map = {h['id']: h['text'] for h in hows}
    lines = ['【黄金圈思维】' + title, '', 'Why：' + (data.get('why') or '（还没写）'), '']
    if hows:
        lines.append('How：')
        for i, h in enumerate(hows, 1):
            lines.append('%d. %s' % (i, h['text']))
    else:
        lines.append('How：（还没写）')
    lines.append('')
    whats = data.get('whats') or []
    if whats:
        lines.append('What：')
        for i, w in enumerate(whats, 1):
            link = ''
            if w.get('howId') == 'why':
                link = '（直接支撑 Why）'
            elif w.get('howId') in how_map:
                link = '（支撑：%s）' % how_map[w['howId']]
            lines.append('%d. %s%s' % (i, w['text'], link))
    else:
        lines.append('What：（还没写）')
    return '\n'.join(lines)


def _note_tags(data: dict) -> list:
    tags = ['黄金圈']
    title = _clean(data.get('subject'), 20)
    if title and title not in tags:
        tags.append(title)
    return tags


# ---------------- 页面 ----------------
@router.get('/golden-circle', response_class=HTMLResponse)
def golden_circle_page() -> HTMLResponse:
    if _TEMPLATE_FILE.exists():
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    else:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body style="font-family:system-ui"><h2>模板文件缺失</h2>'
                '<p>请确认 templates/golden-circle.html 存在。</p></body></html>')
    return HTMLResponse(html)


# ---------------- 快照：增删改查 ----------------
@router.get('/golden-circle/api/snapshots')
def golden_circle_list(request: Request) -> JSONResponse:
    try:
        rows = storage.list_records(TOOL, _user(request), LIST_MAX)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    return JSONResponse({'ok': True, 'items': [_summary(row) for row in rows]})


@router.post('/golden-circle/api/snapshots')
async def golden_circle_create(request: Request) -> JSONResponse:
    data = _snapshot(await _body(request))
    if not _has_content(data):
        return _error('先写下一点内容再保存。', 400)
    if _too_long(data):
        return _error('内容太长了，删掉一些再试。', 400)
    data['updatedAt'] = storage.now_str()
    try:
        row = storage.add_record(TOOL, _user(request), _title_of(data), data)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    return JSONResponse({'ok': True, 'item': _out(row)})


@router.get('/golden-circle/api/snapshots/{sid}')
def golden_circle_one(sid: int, request: Request) -> JSONResponse:
    try:
        row = storage.get_record(_user(request), sid)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    if not row or row.get('tool') != TOOL:
        return _error('找不到这份黄金圈。', 404)
    return JSONResponse({'ok': True, 'item': _out(row)})


@router.patch('/golden-circle/api/snapshots/{sid}')
async def golden_circle_update(sid: int, request: Request) -> JSONResponse:
    user = _user(request)
    data = _snapshot(await _body(request))
    if not _has_content(data):
        return _error('先写下一点内容再保存。', 400)
    if _too_long(data):
        return _error('内容太长了，删掉一些再试。', 400)
    data['updatedAt'] = storage.now_str()
    try:
        row = storage.get_record(user, sid)
        if not row or row.get('tool') != TOOL:
            return _error('找不到这份黄金圈。', 404)
        affected = storage.update_record(user, sid, payload=data, title=_title_of(data))
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    if not affected:
        return _error('找不到这份黄金圈。', 404)
    row['payload'] = data
    row['title'] = _title_of(data)
    return JSONResponse({'ok': True, 'item': _out(row)})


@router.delete('/golden-circle/api/snapshots/{sid}')
def golden_circle_delete(sid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        row = storage.get_record(user, sid)
        if not row or row.get('tool') != TOOL:
            return _error('找不到这份黄金圈。', 404)
        affected = storage.delete_record(user, sid)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    if not affected:
        return _error('找不到这份黄金圈。', 404)
    return JSONResponse({'ok': True})


# ---------------- 转存每日记录 ----------------
@router.post('/golden-circle/api/snapshots/{sid}/note')
def golden_circle_to_note(sid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        row = storage.get_record(user, sid)
        if not row or row.get('tool') != TOOL:
            return _error('找不到这份黄金圈。', 404)
        raw = row.get('payload') if isinstance(row.get('payload'), dict) else {}
        data = _snapshot(raw)
        if not _has_content(data):
            return _error('这份黄金圈还是空的。', 400)
        content = _note_content(data)
        tags = _note_tags(data)
        today = date.today().isoformat()
        for note in storage.daily_note_list(user, day=today, limit=500):
            if (note.get('content') or '') == content:
                return JSONResponse({'ok': True, 'duplicate': True, 'item': _note_item(note)})
        item = daily_notes.create_note_for_user(
            user, content=content, day=today, tags=tags, importance='0')
        return JSONResponse({'ok': True, 'duplicate': False, 'item': _note_item(item)})
    except daily_notes.NoteError as exc:
        return _error(str(exc), exc.status)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    except Exception:
        return _error('保存到每日记录失败。', 500)
