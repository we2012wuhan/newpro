# -*- coding: utf-8 -*-
# 任务看板（页面在 /kanban）
# ------------------------------------------------------------
# 一张属于当前账号的轻量看板：待办 / 进行中 / 已完成三列。
# 每条任务有标题、备注、状态、优先级、难度、分类、任务日期、截止日期八个字段——
# 不做多项目、不做子任务、不做协作，目的就是一条任务能快速写进来、
# 一眼看到现在该做什么，做完拖到右边。
#
#   GET    /kanban                    页面
#   GET    /kanban/api/tasks          全部任务 + 状态 / 优先级键名
#   POST   /kanban/api/tasks          新建任务
#   PATCH  /kanban/api/tasks/{id}     修改任务（只认白名单字段）
#   DELETE /kanban/api/tasks/{id}     删除任务
#
# 数据存 SQLite（history 表，tool='kanban'），走 storage.py，按登录名隔离。
# 每条任务占一行；标题存在 history.title，其余字段在 payload。
# 一个账号最多 500 条，满了先删再建。
#
# 浏览器访问 http://127.0.0.1:8000/kanban 即可使用。
from __future__ import annotations

import sqlite3
import uuid
from datetime import date, timedelta
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse

from . import storage

router = APIRouter()

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'kanban.html'

TOOL = 'kanban'
LIST_MAX = 500          # 一个账号最多保留的任务数；到顶后拒绝新建
TITLE_MAX = 120
NOTE_MAX = 1000

STATUSES = (
    ('todo', '待办'),
    ('doing', '进行中'),
    ('done', '已完成'),
)
PRIORITIES = (
    ('p0', 'P0'),
    ('p1', 'P1'),
    ('p2', 'P2'),
    ('p3', 'P3'),
)
PRIORITY_NOTES = {'p0': '紧急', 'p1': '高', 'p2': '中', 'p3': '低'}
PRIORITY_ALIASES = {'high': 'p1', 'normal': 'p2', 'low': 'p3'}
DEFAULT_PRIORITY = 'p2'
DIFFICULTIES = (
    ('easy', '简单'),
    ('medium', '中等'),
    ('hard', '困难'),
)
DIFFICULTY_ALIASES = {'简单': 'easy', '中等': 'medium', '困难': 'hard'}
DEFAULT_DIFFICULTY = 'medium'
STATUS_KEYS = tuple(k for k, _ in STATUSES)
PRIORITY_KEYS = tuple(k for k, _ in PRIORITIES)
PRIORITY_RANK = {k: idx for idx, k in enumerate(PRIORITY_KEYS)}
DIFFICULTY_KEYS = tuple(k for k, _ in DIFFICULTIES)

# 分类：内置分类在代码里做默认值，kanban_cats 表只存用户改动（改名 / 换色 / 自建 / 删除墓碑）。
CAT_KEY_MAX = 40
CAT_NAME_MAX = 12
CAT_MAX = 20
CAT_COLORS = (
    ('blue', '蓝'),
    ('cyan', '青'),
    ('green', '绿'),
    ('yellow', '黄'),
    ('orange', '橙'),
    ('red', '红'),
    ('pink', '粉'),
    ('purple', '紫'),
    ('gray', '灰'),
)
CAT_COLOR_KEYS = tuple(k for k, _ in CAT_COLORS)
DEFAULT_CATS = (
    ('study', '学习', 'blue'),
    ('work', '工作', 'purple'),
    ('life', '生活', 'green'),
    ('health', '健康', 'orange'),
    ('other', '其他', 'gray'),
)

# 法定节假日（2025 年起共 13 天：元旦 1、春节 4〔除夕至初三〕、清明 1、劳动节 2、
# 端午 1、中秋 1、国庆 3），不含周末与调休。每年维护下面 4 个农历 / 节气日期，
# 其余固定公历日期在 _holidays() 里展开；2025–2040 之外的年份前端仍兜底元旦 /
# 劳动节 / 国庆。
HOLIDAY_YEARS = {
    2025: ('2025-01-29', '2025-04-04', '2025-05-31', '2025-10-06'),
    2026: ('2026-02-17', '2026-04-05', '2026-06-19', '2026-09-25'),
    2027: ('2027-02-06', '2027-04-05', '2027-06-09', '2027-09-15'),
    2028: ('2028-01-26', '2028-04-04', '2028-05-28', '2028-10-03'),
    2029: ('2029-02-13', '2029-04-04', '2029-06-16', '2029-09-22'),
    2030: ('2030-02-03', '2030-04-05', '2030-06-05', '2030-09-12'),
    2031: ('2031-01-23', '2031-04-05', '2031-06-24', '2031-10-01'),
    2032: ('2032-02-11', '2032-04-04', '2032-06-12', '2032-09-19'),
    2033: ('2033-01-31', '2033-04-04', '2033-06-01', '2033-09-08'),
    2034: ('2034-02-19', '2034-04-05', '2034-06-20', '2034-09-27'),
    2035: ('2035-02-08', '2035-04-05', '2035-06-10', '2035-09-16'),
    2036: ('2036-01-28', '2036-04-04', '2036-05-30', '2036-10-04'),
    2037: ('2037-02-15', '2037-04-04', '2037-06-18', '2037-09-24'),
    2038: ('2038-02-04', '2038-04-05', '2038-06-07', '2038-09-13'),
    2039: ('2039-01-24', '2039-04-05', '2039-05-27', '2039-10-02'),
    2040: ('2040-02-12', '2040-04-04', '2040-06-14', '2040-09-20'),
}
_HOLIDAY_CACHE = None


def priority_key(value) -> str:
    """认 P0~P3；老数据的高 / 中 / 低分别归到 P1 / P2 / P3。"""
    key = str(value or '').strip().lower()
    key = PRIORITY_ALIASES.get(key, key)
    return key if key in PRIORITY_RANK else ''


def difficulty_key(value) -> str:
    """认 easy / medium / hard，也接受中文 简单 / 中等 / 困难。"""
    raw = str(value or '').strip()
    key = DIFFICULTY_ALIASES.get(raw, raw.lower())
    return key if key in DIFFICULTY_KEYS else ''


def _user(request: Request) -> str:
    """LoginGate 中间件把登录用户名写在这里；没登录根本走不到路由。"""
    return getattr(request.state, 'user', '') or ''


async def _body(request: Request) -> dict:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    return payload if isinstance(payload, dict) else {}


def _title(value) -> str:
    """标题折成一行：换行和连续空白都并成一个空格。"""
    return ' '.join(str(value or '').split())


def _note(value) -> str:
    """备注保留换行，只去掉首尾空白；太长由调用处拒绝。"""
    text = str(value or '').replace('\r\n', '\n').replace('\r', '\n')
    return text.strip()


def _valid_date(text: str) -> bool:
    if not text:
        return True
    try:
        date.fromisoformat(text)
    except ValueError:
        return False
    return True


def _non_negative_int(value) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _cat_name(value) -> str:
    return ' '.join(str(value or '').split())[:CAT_NAME_MAX]


def _cat_color(value) -> str:
    color = str(value or '').strip().lower()
    return color if color in CAT_COLOR_KEYS else ''


def _cat_upsert(conn, user: str, key: str, name: str, color: str,
                custom: int, hidden: int) -> None:
    now = storage.now_str()
    cur = conn.execute(
        'UPDATE kanban_cats SET name = ?, color = ?, custom = ?, hidden = ?, updated_at = ? '
        'WHERE user = ? AND ckey = ?', (name, color, custom, hidden, now, user, key))
    if cur.rowcount == 0:
        conn.execute(
            'INSERT INTO kanban_cats(user, ckey, name, color, custom, hidden, created_at, updated_at) '
            'VALUES (?,?,?,?,?,?,?,?)', (user, key, name, color, custom, hidden, now, now))


def _cat_write(user: str, action):
    """分类写操作走一个短连接；只读 / 磁盘错误统一成 StorageUnavailable。"""
    conn = storage.connect()
    try:
        result = action(conn)
        conn.commit()
        return result
    except sqlite3.OperationalError as exc:
        raise storage.StorageUnavailable('写入失败（文件系统只读？）：%s' % exc) from exc
    finally:
        conn.close()


def _cats(user: str) -> list:
    """内置分类打底，叠加用户的改名 / 换色 / 删除，再接上自建分类。"""
    conn = storage.connect()
    try:
        rows = conn.execute(
            'SELECT ckey, name, color, custom, hidden FROM kanban_cats '
            'WHERE user = ? ORDER BY id ASC', (user,)).fetchall()
    except sqlite3.OperationalError as exc:
        raise storage.StorageUnavailable('读取分类失败：%s' % exc) from exc
    finally:
        conn.close()

    overrides = {}
    customs = []
    for row in rows:
        key = str(row['ckey'] or '')
        if not key:
            continue
        if row['custom']:
            if row['hidden']:
                continue
            name = _cat_name(row['name'])
            color = _cat_color(row['color']) or 'gray'
            if name:
                customs.append({'k': key, 'n': name, 'c': color})
            continue
        if row['hidden']:
            overrides[key] = None
            continue
        overrides[key] = (str(row['name'] or ''), str(row['color'] or ''))

    out = []
    for key, name, color in DEFAULT_CATS:
        if key in overrides:
            if overrides[key] is None:
                continue
            raw_name, raw_color = overrides[key]
            if raw_name:
                name = raw_name
            if _cat_color(raw_color):
                color = _cat_color(raw_color)
        out.append({'k': key, 'n': name, 'c': color})
    out.extend(customs)
    return out


def _cat_keys(user: str) -> set:
    return {c['k'] for c in _cats(user)}


def _cat_name_taken(cats: list, name: str, exclude: str = '') -> bool:
    low = name.casefold()
    return any(c['k'] != exclude and c['n'].casefold() == low for c in cats)


def _shape(payload) -> dict:
    """把库里存的 payload 归一化成完整字段：老记录或脏数据也能安全显示。"""
    payload = payload if isinstance(payload, dict) else {}
    status = str(payload.get('status') or '').strip()
    priority = priority_key(payload.get('priority'))
    difficulty = difficulty_key(payload.get('difficulty'))
    day = str(payload.get('day') or '').strip()
    due = str(payload.get('due') or '').strip()
    if day and not _valid_date(day):
        day = ''
    if due and not _valid_date(due):
        due = ''
    return {
        'note': _note(payload.get('note'))[:NOTE_MAX],
        'status': status if status in STATUS_KEYS else 'todo',
        'priority': priority or DEFAULT_PRIORITY,
        'difficulty': difficulty,
        'cat': str(payload.get('cat') or '').strip()[:CAT_KEY_MAX],
        'day': day,
        'due': due,
        'focusMin': _non_negative_int(payload.get('focusMin')),
        'focusCount': _non_negative_int(payload.get('focusCount')),
        'focusAt': str(payload.get('focusAt') or '')[:19],
        'updatedAt': str(payload.get('updatedAt') or '')[:19],
        'doneAt': str(payload.get('doneAt') or '')[:19],
    }


def _out(row: dict) -> dict:
    """一行 history 变成前端要的任务字典。"""
    item = _shape(row.get('payload'))
    item['id'] = row.get('id')
    item['title'] = str(row.get('title') or '')
    item['createdAt'] = str(row.get('created_at') or '')
    return item


def _put_holiday(out: dict, day: str, name: str) -> None:
    old = out.get(day)
    if old and old != name:
        if name not in old.split('·'):
            out[day] = old + '·' + name
    else:
        out[day] = name


def _holidays() -> dict:
    """展开成 {YYYY-MM-DD: 节日名}；同一天重合的节日用「·」连起来。"""
    global _HOLIDAY_CACHE
    if _HOLIDAY_CACHE is None:
        data = {}
        for year, (cny, qingming, duanwu, zhongqiu) in HOLIDAY_YEARS.items():
            _put_holiday(data, '%d-01-01' % year, '元旦')
            cny_day = date.fromisoformat(cny)
            for offset in (-1, 0, 1, 2):
                _put_holiday(data, (cny_day + timedelta(days=offset)).isoformat(), '春节')
            _put_holiday(data, qingming, '清明')
            _put_holiday(data, '%d-05-01' % year, '劳动节')
            _put_holiday(data, '%d-05-02' % year, '劳动节')
            _put_holiday(data, duanwu, '端午')
            for day in (1, 2, 3):
                _put_holiday(data, '%d-10-0%d' % (year, day), '国庆')
            _put_holiday(data, zhongqiu, '中秋')
        _HOLIDAY_CACHE = data
    return dict(_HOLIDAY_CACHE)


def _meta() -> dict:
    """状态 / 优先级的键名和中文名都由后端给，前端不另存一份。"""
    return {
        'statuses': [{'k': k, 'n': n} for k, n in STATUSES],
        'priorities': [
            {'k': k, 'n': n, 'd': PRIORITY_NOTES.get(k, '')} for k, n in PRIORITIES
        ],
        'defaultPriority': DEFAULT_PRIORITY,
        'difficulties': [{'k': k, 'n': n} for k, n in DIFFICULTIES],
        'defaultDifficulty': DEFAULT_DIFFICULTY,
        'titleMax': TITLE_MAX,
        'noteMax': NOTE_MAX,
        'limit': LIST_MAX,
        'catNameMax': CAT_NAME_MAX,
        'catMax': CAT_MAX,
        'holidays': _holidays(),
    }


def _error(message: str, code: int = 400) -> JSONResponse:
    return JSONResponse({'ok': False, 'message': message}, status_code=code)


# ---------------- 页面 ----------------
@router.get('/kanban', response_class=HTMLResponse)
def kanban_page() -> HTMLResponse:
    if _TEMPLATE_FILE.exists():
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    else:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body style="font-family:system-ui"><h2>模板文件缺失</h2>'
                '<p>请确认 templates/kanban.html 存在。</p></body></html>')
    return HTMLResponse(html)


# ---------------- 任务：四件套 ----------------
@router.get('/kanban/api/tasks')
def kanban_list(request: Request) -> JSONResponse:
    user = _user(request)
    try:
        rows = storage.list_records(TOOL, user, LIST_MAX)
        cats = _cats(user)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'items': [], 'message': str(exc)}, status_code=503)
    data = _meta()
    data['ok'] = True
    data['items'] = [_out(row) for row in rows]
    data['count'] = len(data['items'])
    data['categories'] = cats
    data['catColors'] = [{'k': k, 'n': n} for k, n in CAT_COLORS]
    return JSONResponse(data)


class TaskCreateError(RuntimeError):
    """任务创建校验或存储失败；路由和语音工具共用。"""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def prepare_task_for_user(user: str, payload) -> dict:
    """校验并归一化一条待创建任务；不写数据库。"""
    payload = payload if isinstance(payload, dict) else {}
    title = _title(payload.get('title'))
    if not title:
        raise TaskCreateError('给任务起个名字。')
    if len(title) > TITLE_MAX:
        raise TaskCreateError('标题太长了，控制在 %d 个字以内。' % TITLE_MAX)
    note = _note(payload.get('note'))
    if len(note) > NOTE_MAX:
        raise TaskCreateError('备注太长了，控制在 %d 个字以内。' % NOTE_MAX)

    status = str(payload.get('status') or 'todo').strip()
    if status not in STATUS_KEYS:
        raise TaskCreateError('状态只能是待办、进行中或已完成。')
    raw_priority = str(payload.get('priority') or '').strip()
    priority = priority_key(raw_priority) if raw_priority else DEFAULT_PRIORITY
    if not priority:
        raise TaskCreateError('优先级只能是 P0、P1、P2 或 P3。')
    raw_difficulty = str(payload.get('difficulty') or '').strip()
    difficulty = difficulty_key(raw_difficulty) if raw_difficulty else DEFAULT_DIFFICULTY
    if not difficulty:
        raise TaskCreateError('难度只能是简单、中等或困难。')
    day = str(payload.get('day') or '').strip() or date.today().isoformat()
    if not _valid_date(day):
        raise TaskCreateError('任务日期格式不对，用 YYYY-MM-DD。')
    due = str(payload.get('due') or '').strip()
    if not _valid_date(due):
        raise TaskCreateError('截止日期格式不对，用 YYYY-MM-DD。')

    raw_cat = str(payload.get('cat') or '').strip()[:CAT_KEY_MAX]
    try:
        if raw_cat and raw_cat not in _cat_keys(user):
            raise TaskCreateError('分类不存在。')
        if len(storage.list_records(TOOL, user, LIST_MAX)) >= LIST_MAX:
            raise TaskCreateError('任务已经有 %d 条，先删掉一些再新建。' % LIST_MAX, 409)
    except storage.StorageUnavailable as exc:
        raise TaskCreateError(str(exc), 500)
    now = storage.now_str()
    data = {
        'note': note,
        'status': status,
        'priority': priority,
        'difficulty': difficulty,
        'cat': raw_cat,
        'day': day,
        'due': due,
        'updatedAt': now,
        'doneAt': now if status == 'done' else '',
    }
    return {'title': title, 'data': data}


def create_task_for_user(user: str, payload) -> dict:
    """按页面新建任务同一套规则写入一条任务，返回前端任务字典。"""
    prepared = prepare_task_for_user(user, payload)
    title = prepared['title']
    data = prepared['data']
    try:
        rec = storage.add_record(TOOL, user, title, data)
    except storage.StorageUnavailable as exc:
        raise TaskCreateError(str(exc), 500)
    item = _shape(data)
    item['id'] = rec['id']
    item['title'] = title
    item['createdAt'] = rec['created_at']
    return item


@router.post('/kanban/api/tasks')
async def kanban_create(request: Request) -> JSONResponse:
    payload = await _body(request)
    try:
        item = create_task_for_user(_user(request), payload)
    except TaskCreateError as exc:
        return _error(exc.message, exc.status)
    return JSONResponse({'ok': True, 'item': item})


@router.patch('/kanban/api/tasks/{rid}')
async def kanban_update(rid: int, request: Request) -> JSONResponse:
    """只认标题 / 备注 / 状态 / 优先级 / 分类 / 任务日期 / 截止日期，别让前端整包覆盖。"""
    patch = (await _body(request)).get('patch')
    if not isinstance(patch, dict):
        return _error('没有要改的内容。')

    user = _user(request)
    try:
        row = storage.get_record(user, rid)
        if not row or row.get('tool') != TOOL:
            return _error('找不到这条任务。', 404)

        data = _shape(row.get('payload'))
        title = str(row.get('title') or '')
        changed = False

        if 'title' in patch:
            value = _title(patch.get('title'))
            if not value:
                return _error('标题不能空着。')
            if len(value) > TITLE_MAX:
                return _error('标题太长了，控制在 %d 个字以内。' % TITLE_MAX)
            if value != title:
                title = value
                changed = True

        if 'note' in patch:
            value = _note(patch.get('note'))
            if len(value) > NOTE_MAX:
                return _error('备注太长了，控制在 %d 个字以内。' % NOTE_MAX)
            if value != data['note']:
                data['note'] = value
                changed = True

        if 'status' in patch:
            value = str(patch.get('status') or '').strip()
            if value not in STATUS_KEYS:
                return _error('状态只能是待办、进行中或已完成。')
            if value != data['status']:
                data['status'] = value
                data['doneAt'] = storage.now_str() if value == 'done' else ''
                changed = True

        if 'priority' in patch:
            value = priority_key(patch.get('priority'))
            if not value:
                return _error('优先级只能是 P0、P1、P2 或 P3。')
            if value != data['priority']:
                data['priority'] = value
                changed = True

        if 'difficulty' in patch:
            value = difficulty_key(patch.get('difficulty'))
            if not value:
                return _error('难度只能是简单、中等或困难。')
            if value != data['difficulty']:
                data['difficulty'] = value
                changed = True

        if 'cat' in patch:
            value = str(patch.get('cat') or '').strip()[:CAT_KEY_MAX]
            if value and value not in _cat_keys(user):
                return _error('分类不存在。')
            if value != data['cat']:
                data['cat'] = value
                changed = True

        if 'day' in patch:
            value = str(patch.get('day') or '').strip()
            if not _valid_date(value):
                return _error('任务日期格式不对，用 YYYY-MM-DD。')
            if value != data['day']:
                data['day'] = value
                changed = True

        if 'due' in patch:
            value = str(patch.get('due') or '').strip()
            if not _valid_date(value):
                return _error('截止日期格式不对，用 YYYY-MM-DD。')
            if value != data['due']:
                data['due'] = value
                changed = True

        if not changed:
            return JSONResponse({'ok': True, 'item': _out(row)})

        data['updatedAt'] = storage.now_str()
        affected = storage.update_record(user, rid, payload=data, title=title)
        if not affected:
            return _error('这条任务不属于当前账号。', 403)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)

    item = dict(data)
    item['id'] = rid
    item['title'] = title
    item['createdAt'] = str(row.get('created_at') or '')
    return JSONResponse({'ok': True, 'item': item})


@router.delete('/kanban/api/tasks/{rid}')
def kanban_delete(rid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        row = storage.get_record(user, rid)
        if not row or row.get('tool') != TOOL:
            return _error('找不到这条任务。', 404)
        affected = storage.delete_record(user, rid)
        if not affected:
            return _error('这条任务不属于当前账号。', 403)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)
    return JSONResponse({'ok': True})


# ---------------- 分类：内置 + 自定义 ----------------
@router.get('/kanban/api/cats')
def kanban_cats(request: Request) -> JSONResponse:
    try:
        cats = _cats(_user(request))
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'categories': [], 'message': str(exc)}, status_code=503)
    return JSONResponse({'ok': True, 'categories': cats,
                         'colors': [{'k': k, 'n': n} for k, n in CAT_COLORS]})


@router.post('/kanban/api/cats')
async def kanban_cat_create(request: Request) -> JSONResponse:
    payload = await _body(request)
    name = _cat_name(payload.get('name'))
    if not name:
        return _error('给分类起个名字。')
    raw_color = str(payload.get('color') or '').strip().lower()
    color = raw_color or 'blue'
    if color not in CAT_COLOR_KEYS:
        return _error('颜色不在可选色板里。')
    user = _user(request)
    try:
        cats = _cats(user)
        if _cat_name_taken(cats, name):
            return _error('已经有同名分类了。', 409)
        if len(cats) >= CAT_MAX:
            return _error('分类最多 %d 个，先删掉不用的。' % CAT_MAX)
        key = 'c_' + uuid.uuid4().hex[:8]
        _cat_write(user, lambda conn: _cat_upsert(conn, user, key, name, color, 1, 0))
        cats2 = _cats(user)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)
    item = next((c for c in cats2 if c['k'] == key), {'k': key, 'n': name, 'c': color})
    return JSONResponse({'ok': True, 'item': item, 'categories': cats2})


@router.patch('/kanban/api/cats/{ckey}')
async def kanban_cat_update(ckey: str, request: Request) -> JSONResponse:
    patch = await _body(request)
    key = str(ckey or '').strip()[:CAT_KEY_MAX]
    user = _user(request)
    try:
        cats = _cats(user)
        cur = next((c for c in cats if c['k'] == key), None)
        if not cur:
            return _error('找不到这个分类。', 404)
        name, color = cur['n'], cur['c']
        changed = False
        if 'name' in patch:
            value = _cat_name(patch.get('name'))
            if not value:
                return _error('分类名字不能空着。')
            if _cat_name_taken(cats, value, exclude=key):
                return _error('已经有同名分类了。', 409)
            if value != name:
                name = value
                changed = True
        if 'color' in patch:
            value = str(patch.get('color') or '').strip().lower()
            if value not in CAT_COLOR_KEYS:
                return _error('颜色不在可选色板里。')
            if value != color:
                color = value
                changed = True
        if changed:
            custom = 1 if key.startswith('c_') else 0
            _cat_write(user, lambda conn: _cat_upsert(conn, user, key, name, color, custom, 0))
        cats2 = _cats(user)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)
    item = next((c for c in cats2 if c['k'] == key), {'k': key, 'n': name, 'c': color})
    return JSONResponse({'ok': True, 'item': item, 'categories': cats2})


@router.delete('/kanban/api/cats/{ckey}')
def kanban_cat_delete(ckey: str, request: Request) -> JSONResponse:
    key = str(ckey or '').strip()[:CAT_KEY_MAX]
    user = _user(request)
    try:
        cats = _cats(user)
        if not any(c['k'] == key for c in cats):
            return _error('找不到这个分类。', 404)
        if key.startswith('c_'):
            _cat_write(user, lambda conn: conn.execute(
                'DELETE FROM kanban_cats WHERE user = ? AND ckey = ?', (user, key)))
        else:
            def mark_hidden(conn):
                cur = conn.execute(
                    'UPDATE kanban_cats SET hidden = 1, updated_at = ? WHERE user = ? AND ckey = ?',
                    (storage.now_str(), user, key))
                if cur.rowcount == 0:
                    now = storage.now_str()
                    conn.execute(
                        'INSERT INTO kanban_cats(user, ckey, name, color, custom, hidden, created_at, updated_at) '
                        "VALUES (?,?,'','',0,1,?,?)", (user, key, now, now))
            _cat_write(user, mark_hidden)
        cleared = 0
        for row in storage.list_records(TOOL, user, LIST_MAX):
            data = _shape(row.get('payload'))
            if data.get('cat') != key:
                continue
            data['cat'] = ''
            if storage.update_record(user, row['id'], payload=data):
                cleared += 1
        cats2 = _cats(user)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)
    return JSONResponse({'ok': True, 'categories': cats2, 'cleared': cleared})


# ---------------- 与专注台对接 ----------------
@router.post('/kanban/api/tasks/{rid}/start')
def kanban_start(rid: int, request: Request) -> JSONResponse:
    """开始专注时把任务从待办挪到进行中；已完成的任务绝不回退。"""
    user = _user(request)
    try:
        row = storage.get_record(user, rid)
        if not row or row.get('tool') != TOOL:
            return _error('找不到这条任务。', 404)

        data = _shape(row.get('payload'))
        if data['status'] == 'done':
            return JSONResponse({'ok': False, 'status': 'done', 'changed': False,
                                 'message': '这条任务已经完成了。', 'item': _out(row)})
        if data['status'] == 'doing':
            return JSONResponse({'ok': True, 'changed': False, 'item': _out(row)})

        data['status'] = 'doing'
        data['doneAt'] = ''
        data['updatedAt'] = storage.now_str()
        affected = storage.update_record(user, rid, payload=data)
        if not affected:
            return _error('这条任务不属于当前账号。', 403)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)

    item = _out({'id': rid, 'title': row.get('title'), 'payload': data,
                 'created_at': row.get('created_at')})
    return JSONResponse({'ok': True, 'changed': True, 'item': item})


def apply_focus(user: str, task_id: int, minutes: int, mark_done: bool = False,
                note: str = '', at: str = '') -> dict:
    """专注台保存后回写：累计实际分钟/段数，按需标完成。

    由 focus.py 延迟导入调用；任何失败都只返回 ok=False，不影响专注记录落库。
    note 只是与 goal_split.apply_focus 的参数对齐，不写进任务备注。
    """
    try:
        task_id = int(task_id)
    except (TypeError, ValueError):
        return {'ok': False, 'message': '任务编号不对。'}
    try:
        minutes = max(0, min(1440, int(minutes or 0)))
    except (TypeError, ValueError):
        minutes = 0

    try:
        row = storage.get_record(user, task_id)
    except storage.StorageUnavailable as exc:
        return {'ok': False, 'message': str(exc)[:120]}
    if not row or row.get('tool') != TOOL:
        return {'ok': False, 'message': '这条任务已经不在了。'}

    data = _shape(row.get('payload'))
    now = storage.now_str()
    data['focusMin'] += minutes
    data['focusCount'] += 1
    data['focusAt'] = str(at or '')[:19] or now
    data['updatedAt'] = now
    if mark_done and data['status'] != 'done':
        data['status'] = 'done'
        data['doneAt'] = now

    try:
        affected = storage.update_record(user, task_id, payload=data)
    except storage.StorageUnavailable as exc:
        return {'ok': False, 'message': str(exc)[:120]}
    if not affected:
        return {'ok': False, 'message': '这条任务已经不在了。'}

    return {
        'ok': True,
        'focus_min': data['focusMin'],
        'focus_count': data['focusCount'],
        'status': data['status'],
        'done': data['status'] == 'done',
    }


if __name__ == '__main__':
    import uvicorn
    from fastapi import FastAPI
    _app = FastAPI(title='任务看板', version='1.0.0')
    _app.include_router(router)
    uvicorn.run(_app, host='127.0.0.1', port=8032)
