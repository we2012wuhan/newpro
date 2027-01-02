# -*- coding: utf-8 -*-
# 实时语音「数据助手」角色的数据库工具
# ------------------------------------------------------------
# 查询当前账号的个人 SQLite 数据，给豆包实时语音做函数调用：
#   search_notes          每日笔记（daily_notes）
#   search_tasks          任务看板（history tool='kanban'）
#   search_records        跨工具历史记录（history）
#   get_memories          AI 长期记忆（ai_memories）
#   search_kb             知识库文档 / 段落（kb_docs / kb_chunks，BM25）
#   get_activity_summary  最近活动摘要（复用 activity_digest）
#   search_mail           本地缓存的 QQ 邮箱邮件头（mail_messages，只读）
#   get_mail_detail       单封邮件详情 / 正文（只读，不改变已读/星标/删除）
#
# 写入（两阶段确认：先挂起，确认后才写库）：
#   create_task           准备新建任务看板任务
#   add_note              准备新建纯文字每日笔记
#   confirm_action        确认并执行待确认操作（需要同一语音会话里用户的新一轮确认）
#   cancel_action         取消待确认操作（action_id 可省略，默认最近一个待确认操作）
#
# 约束：
#   - 所有查询和写入都带 user = 当前登录账号，不跨账号；
#   - 只有任务和纯文字笔记两类新增；删除、修改、批量写入都不提供；
#   - 待确认操作只保存在当前 WebSocket 会话内存里，有 TTL、数量上限和写入次数上限；
#   - 输出先脱敏再按长度上限裁切，避免把密钥 / 超长内容塞回语音模型；
#   - 返回 JSON 字符串，交给豆包实时语音的 conversation.item.create。
from __future__ import annotations

import copy
import datetime
import json
import re
import secrets
import sqlite3
import threading
import time

from . import storage

RESULT_MAX = 3500       # 单次工具结果最多回传给模型的字符数
ITEMS_MAX = 10          # 单次最多返回的记录条数
NOTE_TEXT_MAX = 380
TASK_NOTE_MAX = 160
RECORD_TEXT_MAX = 200
KB_TEXT_MAX = 460
MAIL_BODY_MAX = 1800
CHUNK_LOAD_MAX = 20000
PENDING_TTL = 90        # 待确认操作有效期（秒）
PENDING_MAX = 4         # 单个语音会话最多同时挂起的待确认操作
WRITE_MAX = 10          # 单个语音会话最多成功写入次数

_IMPORTANCE_LEVELS = ('普通', '重要', '关键')
_PRIORITY_PARAM = {
    '': '', 'p0': 'p0', 'p1': 'p1', 'p2': 'p2', 'p3': 'p3',
    '紧急': 'p0', '高': 'p1', '中': 'p2', '低': 'p3',
    'high': 'p1', 'normal': 'p2', 'low': 'p3',
}
_IMPORTANCE_PARAM = {
    '': 0, '0': 0, '1': 1, '2': 2,
    '普通': 0, '重要': 1, '关键': 2,
    'normal': 0, 'important': 1, 'key': 2, 'critical': 2,
}
_WRITE_TOOLS = frozenset(('create_task', 'add_note',
                          'confirm_action', 'cancel_action'))
_MEMORY_KINDS = {
    'preference': '偏好',
    'goal': '目标',
    'fact': '事实',
    'conclusion': '结论',
    'note': '备注',
}

_SECRET_RES = (
    re.compile(r'\b(?:sk|ark)-[A-Za-z0-9_-]{12,}'),
    re.compile(r'(?i)\bbearer\s+[A-Za-z0-9._-]{12,}'),
    re.compile(r'(?i)\b(?:api[_-]?key|access[_-]?token|token|secret|password)\b'
               r'\s*[:=]\s*["\']?[A-Za-z0-9_.-]{6,}'),
)

TOOL_DEFS = [
    {
        'type': 'function',
        'name': 'search_notes',
        'description': (
            '查询用户的每日笔记（/notes）。用户问自己写过什么、某天或某段时间的笔记、'
            '带某个关键词或标签的记录时调用。不传 query 时按日期取最新笔记。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [],
            'properties': {
                'query': {'type': 'string', 'description': '关键词或短语，可留空'},
                'day': {'type': 'string', 'description': '单日日期 YYYY-MM-DD，可留空'},
                'start_day': {'type': 'string', 'description': '起始日期 YYYY-MM-DD，可留空'},
                'end_day': {'type': 'string', 'description': '结束日期 YYYY-MM-DD，可留空'},
                'limit': {'type': 'integer', 'minimum': 1, 'maximum': 8,
                          'description': '返回条数，默认 5'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'search_tasks',
        'description': (
            '查询用户的任务看板（/kanban）任务。用户问今天或某天要做什么、有哪些待办 / '
            '进行中 / 已完成任务、某件事有没有记在看板里时调用。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [],
            'properties': {
                'status': {'type': 'string',
                           'description': '状态过滤：todo 待办 / doing 进行中 / done 已完成；留空表示全部'},
                'day': {'type': 'string', 'description': '任务日期 YYYY-MM-DD，可留空'},
                'query': {'type': 'string', 'description': '标题或备注关键词，可留空'},
                'limit': {'type': 'integer', 'minimum': 1, 'maximum': 15,
                          'description': '返回条数，默认 8'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'search_records',
        'description': (
            '查询用户在各工具里留下的历史记录（history）。例如专注记录 focus、5Why 分析 five_why、'
            '苏格拉底提问 socratic、目标拆解 goal-split、学习导图 study-map、读书落地 '
            'reading-practice、出题小工具 quiz、联网搜索 web-search 等。'
            '用户问以前做过什么、某个工具里记过什么时调用。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [],
            'properties': {
                'query': {'type': 'string', 'description': '标题或内容关键词，可留空'},
                'tool': {'type': 'string',
                         'description': '工具键过滤，如 focus / five_why / goal-split / study-map；可留空'},
                'start_day': {'type': 'string', 'description': '起始日期 YYYY-MM-DD，可留空'},
                'end_day': {'type': 'string', 'description': '结束日期 YYYY-MM-DD，可留空'},
                'limit': {'type': 'integer', 'minimum': 1, 'maximum': 10,
                          'description': '返回条数，默认 6'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'get_memories',
        'description': (
            '查询全站 AI 助手记住的用户长期记忆（偏好、目标、事实、结论等）。'
            '用户问「你记得我的什么」「我的偏好 / 目标是什么」时调用。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [],
            'properties': {
                'query': {'type': 'string', 'description': '关键词，可留空'},
                'kind': {'type': 'string',
                         'description': '类别过滤：preference / goal / fact / conclusion / note；可留空'},
                'limit': {'type': 'integer', 'minimum': 1, 'maximum': 20,
                          'description': '返回条数，默认 10'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'search_kb',
        'description': (
            '检索用户知识库（/kb）里的文档和段落。用户问知识库里某份文档或某个主题讲了什么时调用；'
            '不传 query 时返回知识库文档列表。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [],
            'properties': {
                'query': {'type': 'string', 'description': '检索关键词或问题，可留空'},
                'limit': {'type': 'integer', 'minimum': 1, 'maximum': 6,
                          'description': '返回段落条数，默认 4'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'get_activity_summary',
        'description': (
            '汇总用户最近 7 / 14 / 30 天的活动和历史记录摘要。'
            '用户问最近在做什么、这周过得怎么样、复盘一下最近时调用。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [],
            'properties': {
                'days': {'type': 'string', 'enum': ['7', '14', '30'],
                         'description': '统计天数：7、14 或 30，默认 7'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'search_mail',
        'description': (
            '只读查询用户 QQ 邮箱（/mail）里已经同步到本地的邮件，返回主题、发件人、时间、'
            '摘要和未读/星标/附件标记。用户问最近收到什么邮件、谁发过邮件、有没有未读邮件、'
            '找某封邮件时调用。不会标记已读、加星标或删除邮件；结果里的 id 可用于 get_mail_detail。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [],
            'properties': {
                'query': {'type': 'string',
                          'description': '主题、发件人或正文关键词，可留空'},
                'sender': {'type': 'string', 'description': '发件人名称或邮箱关键词，可留空'},
                'unread_only': {'type': 'boolean',
                                'description': '只看未读邮件，默认 false'},
                'folder': {'type': 'string',
                           'description': '文件夹：收件箱 / 已发送 / 草稿箱 / 已删除 / 垃圾邮件 / 其他文件夹，可留空表示全部'},
                'limit': {'type': 'integer', 'minimum': 1, 'maximum': 10,
                          'description': '返回条数，默认 5'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'get_mail_detail',
        'description': (
            '只读读取一封已缓存邮件的详情和正文（只读，不会改变已读状态、星标或删除邮件）。'
            '用户问某封邮件具体写了什么、要看正文内容或附件列表时，先 search_mail 拿到 id 再调用。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': ['id'],
            'properties': {
                'id': {'type': 'integer', 'minimum': 1,
                       'description': 'search_mail 结果里的邮件 id'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'create_task',
        'description': (
            '准备在任务看板（/kanban）新建一条任务。只有用户明确要求创建任务时调用。'
            '这个工具只生成待确认操作，不会写数据库；调用后必须把返回的 summary 念给用户听，'
            '等用户明确确认后再用返回的 action_id 调用 confirm_action，用户取消则调用 cancel_action。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': ['title'],
            'properties': {
                'title': {'type': 'string', 'description': '任务标题，必填，120 字以内'},
                'note': {'type': 'string', 'description': '任务备注，可留空，1000 字以内'},
                'day': {'type': 'string', 'description': '任务日期 YYYY-MM-DD，可留空表示今天'},
                'due': {'type': 'string', 'description': '截止日期 YYYY-MM-DD，可留空'},
                'priority': {'type': 'string', 'enum': ['p0', 'p1', 'p2', 'p3'],
                             'description': '优先级：p0 紧急 / p1 高 / p2 中 / p3 低；不传默认 p2'},
                'difficulty': {'type': 'string', 'enum': ['easy', 'medium', 'hard'],
                               'description': '难度：easy 简单 / medium 中等 / hard 困难；不传默认 medium'},
                'category': {'type': 'string',
                             'description': '任务分类名称或 key，如 学习 / 工作 / 生活 / 健康 / 其他；留空表示未分类'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'add_note',
        'description': (
            '准备在每日笔记（/notes）写一条纯文字笔记（不能带图片）。只有用户明确要求记笔记或写笔记时调用。'
            '这个工具只生成待确认操作，不会写数据库；调用后必须把返回的 summary 念给用户听，'
            '等用户明确确认后再用返回的 action_id 调用 confirm_action，用户取消则调用 cancel_action。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': ['content'],
            'properties': {
                'content': {'type': 'string', 'description': '笔记正文，必填，10000 字以内'},
                'day': {'type': 'string', 'description': '日期 YYYY-MM-DD，可留空表示今天'},
                'tags': {'type': 'string', 'description': '标签，多个用逗号或空格分隔，可留空'},
                'importance': {'type': 'string', 'enum': ['0', '1', '2'],
                               'description': '重要程度：0 普通 / 1 重要 / 2 关键；不传默认 0'},
            },
        },
    },
    {
        'type': 'function',
        'name': 'confirm_action',
        'description': (
            '用户明确确认后，执行之前 create_task 或 add_note 返回的待确认操作。'
            '用户确认一次后立刻调用，不要再问第二遍；action_id 可以带上之前返回的 action_id，'
            '记不清就留空，工具会处理最近一个待确认操作。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [],
            'properties': {
                'action_id': {
                    'type': 'string',
                    'description': '待确认结果里的 action_id，可留空；留空则操作最近一个待确认操作',
                },
            },
        },
    },
    {
        'type': 'function',
        'name': 'cancel_action',
        'description': (
            '用户取消、否定或改主意时，取消之前 create_task 或 add_note 返回的待确认操作，'
            '不写入任何数据。action_id 可留空，留空则取消最近一个待确认操作。'),
        'parameters': {
            'type': 'object',
            'additionalProperties': False,
            'required': [],
            'properties': {
                'action_id': {
                    'type': 'string',
                    'description': '待确认结果里的 action_id，可留空；留空则操作最近一个待确认操作',
                },
            },
        },
    },
]

_TOOL_NAMES = tuple(item['name'] for item in TOOL_DEFS)


class ToolError(ValueError):
    """工具参数、查询条件或写入确认不对（中文原因会作为工具结果回给模型）。"""


class ToolContext:
    """一次实时语音连接里的临时状态：用户轮次 + 待确认写入动作。"""

    def __init__(self, session_id: str = '', clock=None):
        self.session_id = str(session_id or '')[:128]
        self.turn = 0
        self.writes = 0
        self.pending = {}
        self.lock = threading.Lock()
        self._clock = clock if clock is not None else time.time

    def now(self) -> float:
        try:
            return float(self._clock())
        except Exception:
            return time.time()

    def note_user_turn(self) -> int:
        """检测到用户新一轮说话时调用，用来阻止同一轮里模型自问自答直接确认。"""
        with self.lock:
            self.turn += 1
            return self.turn

    def reset(self) -> None:
        with self.lock:
            self.turn = 0
            self.writes = 0
            self.pending.clear()


def tool_schemas() -> list:
    """返回 tools 声明的深拷贝，避免会话之间互相改到。"""
    return copy.deepcopy(TOOL_DEFS)


def tool_names() -> tuple:
    return _TOOL_NAMES


def redact_text(text) -> str:
    value = str(text or '')
    for pattern in _SECRET_RES:
        value = pattern.sub('[已隐去]', value)
    return value


def _clip(value, limit: int) -> str:
    text = redact_text(value).replace('\r\n', '\n').replace('\r', '\n').strip()
    if len(text) > limit:
        return text[:max(1, limit - 1)].rstrip() + '…'
    return text


def _query_text(value, limit: int = 80) -> str:
    return ' '.join(str(value or '').split())[:limit]


def _day(value, field: str = 'day') -> str:
    raw = str(value or '').strip()
    if not raw:
        return ''
    raw = raw.replace('/', '-').replace('.', '-')
    parts = raw.split('-')
    if len(parts) == 3 and all(part.isdigit() for part in parts):
        raw = '%04d-%02d-%02d' % tuple(int(part) for part in parts)
    try:
        return datetime.date.fromisoformat(raw).isoformat()
    except ValueError:
        raise ToolError('%s 日期格式不对，应为 YYYY-MM-DD：%s' % (field, raw[:20]))


def _limit(value, default: int, high: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        number = default
    return max(1, min(high, number))


def _json_text(data: dict) -> str:
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':'))
    if len(raw) <= RESULT_MAX:
        return raw
    items = data.get('items') if isinstance(data, dict) else None
    if isinstance(items, list) and len(items) > 1:
        for keep in range(len(items) - 1, 0, -1):
            trial = dict(data)
            trial['items'] = items[:keep]
            trial['truncated'] = True
            text = json.dumps(trial, ensure_ascii=False, separators=(',', ':'))
            if len(text) <= RESULT_MAX:
                return text
    keep = max(1, RESULT_MAX - 110)
    while True:
        fallback = {'ok': True, 'truncated': True, 'text': raw[:keep]}
        text = json.dumps(fallback, ensure_ascii=False, separators=(',', ':'))
        if len(text) <= RESULT_MAX or keep <= 1:
            return text
        keep = max(1, keep - max(1, len(text) - RESULT_MAX))


# ---------------- 每日笔记 ----------------
def _search_notes(user: str, args: dict) -> dict:
    query = _query_text(args.get('query'))
    day = _day(args.get('day'), 'day')
    start_day = _day(args.get('start_day'), 'start_day')
    end_day = _day(args.get('end_day'), 'end_day')
    if day and (start_day or end_day):
        raise ToolError('day 和日期范围不能同时使用')
    if start_day and end_day and start_day > end_day:
        raise ToolError('start_day 不能晚于 end_day')
    limit = _limit(args.get('limit'), 5, 8)

    where = ['user = ?']
    params = [user]
    if day:
        where.append('day = ?')
        params.append(day)
    if start_day:
        where.append('day >= ?')
        params.append(start_day)
    if end_day:
        where.append('day <= ?')
        params.append(end_day)
    if query:
        like = '%' + query + '%'
        where.append('(content LIKE ? OR tags_text LIKE ?)')
        params.extend([like, like])
    clause = ' AND '.join(where)

    conn = storage.connect()
    try:
        total = conn.execute(
            'SELECT COUNT(*) FROM daily_notes WHERE ' + clause, params).fetchone()[0]
        rows = conn.execute(
            'SELECT day, content, tags, importance, created_at FROM daily_notes '
            'WHERE ' + clause + ' ORDER BY day DESC, created_at DESC, id DESC LIMIT ?',
            params + [limit]).fetchall()
    finally:
        conn.close()

    items = []
    for row in rows:
        try:
            tags = json.loads(row['tags'] or '[]')
        except ValueError:
            tags = []
        if not isinstance(tags, list):
            tags = []
        importance = max(0, min(2, int(row['importance'] or 0)))
        items.append({
            'day': row['day'],
            'content': _clip(row['content'], NOTE_TEXT_MAX),
            'tags': [str(tag) for tag in tags if str(tag).strip()][:8],
            'importance': _IMPORTANCE_LEVELS[importance],
            'created_at': row['created_at'],
        })
    return {'ok': True, 'total': int(total or 0), 'items': items}


# ---------------- 任务看板 ----------------
def _search_tasks(user: str, args: dict) -> dict:
    from . import kanban

    raw_status = str(args.get('status') or '').strip().lower()
    status_names = {key: name for key, name in kanban.STATUSES}
    status_lookup = {'': ''}
    for key, name in kanban.STATUSES:
        status_lookup[key] = key
        status_lookup[name] = key
    status = status_lookup.get(raw_status, None)
    if status is None:
        raise ToolError('status 只能是 todo / doing / done 或留空')
    day = _day(args.get('day'), 'day')
    query = _query_text(args.get('query')).lower()
    limit = _limit(args.get('limit'), 8, 15)

    rows = storage.list_records(kanban.TOOL, user, kanban.LIST_MAX)
    cats = {item['k']: item['n'] for item in kanban._cats(user)}
    priority_names = {key: name for key, name in kanban.PRIORITIES}
    difficulty_names = {key: name for key, name in kanban.DIFFICULTIES}
    matched = []
    for row in rows:
        item = kanban._out(row)
        if status and item['status'] != status:
            continue
        if day and item['day'] != day:
            continue
        if query and query not in (item['title'] + ' ' + item['note']).lower():
            continue
        matched.append({
            'title': _clip(item['title'], 120),
            'status': status_names.get(item['status'], item['status']),
            'priority': priority_names.get(item['priority'], item['priority']),
            'difficulty': difficulty_names.get(item['difficulty'], item['difficulty']) or '未设置',
            'category': cats.get(item['cat'], '未分类'),
            'day': item['day'],
            'due': item['due'],
            'note': _clip(item['note'], TASK_NOTE_MAX),
            'created_at': item['createdAt'],
        })
    return {'ok': True, 'total': len(matched), 'items': matched[:limit]}


# ---------------- 跨工具历史记录 ----------------
def _tool_key(value: str) -> str:
    raw = str(value or '').strip()
    if not raw:
        return ''
    try:
        from . import awareness
        from . import overview
    except Exception:
        awareness = overview = None
    lookup = {}
    if overview is not None:
        for key, meta in overview.TOOL_META.items():
            lookup[key.lower()] = key
            lookup[str(meta.get('name') or '').lower()] = key
    if awareness is not None:
        for key, name in awareness.HISTORY_NAMES.items():
            lookup.setdefault(key.lower(), key)
            lookup.setdefault(str(name).lower(), key)
    lookup.update({
        '语音对话': 'voice-chat', '实时语音': 'voice-chat',
        '人设': 'voice-profile', '阅读助手': 'kb', '知识库': 'kb',
    })
    found = lookup.get(raw.lower())
    if found:
        return found
    if re.fullmatch(r'[A-Za-z0-9_-]{1,40}', raw):
        return raw
    raise ToolError('不认识的工具筛选：%s（可以留空）' % raw[:40])


def _record_item(row: dict) -> dict:
    tool = str(row.get('tool') or '')
    payload = row.get('payload') if isinstance(row.get('payload'), dict) else {}
    try:
        from . import overview
        item = overview._item(row)
    except Exception:
        item = None
    if item:
        out = {
            'tool': item.get('name') or tool,
            'title': _clip(item.get('title'), 100),
            'excerpt': _clip(item.get('excerpt'), RECORD_TEXT_MAX),
            'created_at': item.get('created_at') or row.get('created_at') or '',
        }
        if item.get('status'):
            out['status'] = _clip(item.get('status'), 20)
        detail = item.get('detail') if isinstance(item.get('detail'), list) else []
        if detail:
            out['detail'] = [_clip(line, 120) for line in detail[:3]]
        return out
    payload_text = json.dumps(payload, ensure_ascii=False) if payload else ''
    return {
        'tool': tool or '未知工具',
        'title': _clip(row.get('title'), 100),
        'payload': _clip(payload_text, RECORD_TEXT_MAX),
        'created_at': row.get('created_at') or '',
    }


def _search_records(user: str, args: dict) -> dict:
    query = _query_text(args.get('query'))
    tool = _tool_key(args.get('tool'))
    start_day = _day(args.get('start_day'), 'start_day')
    end_day = _day(args.get('end_day'), 'end_day')
    if start_day and end_day and start_day > end_day:
        raise ToolError('start_day 不能晚于 end_day')
    limit = _limit(args.get('limit'), 6, 10)

    where = ['user = ?']
    params = [user]
    if tool:
        where.append('tool = ?')
        params.append(tool)
    if query:
        like = '%' + query + '%'
        where.append('(title LIKE ? OR payload LIKE ?)')
        params.extend([like, like])
    if start_day:
        where.append('substr(created_at, 1, 10) >= ?')
        params.append(start_day)
    if end_day:
        where.append('substr(created_at, 1, 10) <= ?')
        params.append(end_day)
    clause = ' AND '.join(where)

    conn = storage.connect()
    try:
        total = conn.execute(
            'SELECT COUNT(*) FROM history WHERE ' + clause, params).fetchone()[0]
        rows = conn.execute(
            'SELECT id, tool, user, title, payload, created_at FROM history '
            'WHERE ' + clause + ' ORDER BY id DESC LIMIT ?', params + [limit]).fetchall()
    finally:
        conn.close()
    items = []
    for raw in rows:
        row = dict(raw)
        try:
            row['payload'] = json.loads(row.get('payload') or '{}')
        except ValueError:
            row['payload'] = {}
        items.append(_record_item(row))
    return {'ok': True, 'total': int(total or 0), 'items': items}


# ---------------- AI 长期记忆 ----------------
def _memory_kind(value: str) -> str:
    raw = str(value or '').strip().lower()
    if not raw:
        return ''
    if raw in _MEMORY_KINDS:
        return raw
    for key, label in _MEMORY_KINDS.items():
        if raw == label:
            return key
    raise ToolError('kind 只能是 preference / goal / fact / conclusion / note 或留空')


def _get_memories(user: str, args: dict) -> dict:
    query = _query_text(args.get('query')).lower()
    kind = _memory_kind(args.get('kind'))
    limit = _limit(args.get('limit'), 10, 20)
    rows = storage.list_memories(user, storage.MEMORY_MAX)
    matched = []
    for row in rows:
        if kind and str(row.get('kind') or '') != kind:
            continue
        if query and query not in str(row.get('content') or '').lower():
            continue
        matched.append({
            'kind': _MEMORY_KINDS.get(str(row.get('kind') or 'fact'), '记忆'),
            'content': _clip(row.get('content'), 220),
            'updated_at': row.get('updated_at') or row.get('created_at') or '',
        })
    return {'ok': True, 'total': len(matched), 'items': matched[:limit]}


# ---------------- 知识库 ----------------
def _search_kb(user: str, args: dict) -> dict:
    query = _query_text(args.get('query'), 120)
    limit = _limit(args.get('limit'), 4, 6)
    conn = storage.connect()
    try:
        docs = conn.execute(
            'SELECT id, title, filename, char_count, chunk_count, updated_at '
            'FROM kb_docs WHERE user = ? ORDER BY updated_at DESC, created_at DESC LIMIT 100',
            (user,)).fetchall()
    finally:
        conn.close()
    if not docs:
        return {'ok': True, 'docCount': 0, 'items': [],
                'note': '知识库里还没有文档'}
    if not query:
        items = [{
            'title': _clip(doc['title'], 100),
            'filename': _clip(doc['filename'], 100),
            'char_count': int(doc['char_count'] or 0),
            'chunk_count': int(doc['chunk_count'] or 0),
            'updated_at': doc['updated_at'],
        } for doc in docs[:ITEMS_MAX]]
        return {'ok': True, 'docCount': len(docs), 'items': items}

    conn = storage.connect()
    try:
        total_chunks = conn.execute(
            'SELECT COUNT(*) FROM kb_chunks WHERE user = ?', (user,)).fetchone()[0]
        rows = conn.execute(
            'SELECT c.id, c.doc_id, c.seq, c.heading, c.text, d.title '
            'FROM kb_chunks c JOIN kb_docs d ON d.id = c.doc_id '
            'WHERE c.user = ? AND d.user = ? '
            'ORDER BY c.doc_id, c.seq, c.id LIMIT ?',
            (user, user, CHUNK_LOAD_MAX)).fetchall()
    finally:
        conn.close()
    chunks = [dict(row) for row in rows]
    if not chunks:
        return {'ok': True, 'docCount': len(docs), 'items': [],
                'note': '知识库文档还没有可检索的正文'}

    from . import kb
    hits = kb._bm25_ranking(chunks, kb.tokenize(query), top_k=max(limit * 3, 12))
    by_id = {chunk['id']: chunk for chunk in chunks}
    picked = []
    seen_docs = {}
    for chunk_id, _score in hits:
        chunk = by_id.get(chunk_id)
        if not chunk:
            continue
        # 同一份文档最多取两段，让回答能覆盖更多来源
        seen_docs[chunk['doc_id']] = seen_docs.get(chunk['doc_id'], 0) + 1
        if seen_docs[chunk['doc_id']] > 2:
            continue
        picked.append(chunk)
        if len(picked) >= limit:
            break
    if not picked:
        qlow = query.lower()
        matched_docs = [doc for doc in docs
                        if qlow in (str(doc['title'] or '') + ' '
                                    + str(doc['filename'] or '')).lower()]
        doc_ids = {doc['id'] for doc in matched_docs}
        for chunk in chunks:
            if chunk['doc_id'] in doc_ids:
                picked.append(chunk)
                if len(picked) >= limit:
                    break
        if not picked:
            for chunk in chunks:
                if qlow in (str(chunk.get('heading') or '') + ' '
                            + str(chunk.get('text') or '')).lower():
                    picked.append(chunk)
                    if len(picked) >= limit:
                        break
    items = [{
        'doc': _clip(chunk['title'], 100),
        'heading': _clip(chunk['heading'] or '正文', 80),
        'text': _clip(chunk['text'], KB_TEXT_MAX),
    } for chunk in picked]
    result = {
        'ok': True, 'docCount': len(docs), 'chunkCount': int(total_chunks or 0),
        'items': items,
    }
    if int(total_chunks or 0) > len(chunks):
        result['truncatedSearchInput'] = True
    return result


# ---------------- QQ 邮箱（只读） ----------------
def _mail_unread_flag(value) -> bool:
    if isinstance(value, str):
        return value.strip().lower() in ('1', 'true', 'yes', 'y', '是', '未读', '只看未读')
    return bool(value)


def _search_mail(user: str, args: dict) -> dict:
    from . import qqmail

    query = _query_text(args.get('query'), 100)
    sender = _query_text(args.get('sender'), 80)
    folder = _query_text(args.get('folder'), 40)
    unread_only = _mail_unread_flag(args.get('unread_only'))
    limit = _limit(args.get('limit'), 5, 10)
    try:
        result = qqmail.search_cached(
            user, query=query, sender=sender, unread_only=unread_only,
            folder=folder, limit=limit)
    except qqmail.MailError as exc:
        raise ToolError(str(exc)[:200])
    items = []
    for raw in result.get('items') or []:
        if not isinstance(raw, dict):
            continue
        items.append({
            'id': int(raw.get('id') or 0),
            'folder': _clip(raw.get('folder') or '', 20),
            'subject': _clip(raw.get('subject') or '（无主题）', 120),
            'from': _clip(raw.get('from') or '未知发件人', 100),
            'sentAt': str(raw.get('sentAt') or ''),
            'seen': bool(raw.get('seen')),
            'flagged': bool(raw.get('flagged')),
            'hasAttachments': bool(raw.get('hasAttachments')),
            'snippet': _clip(raw.get('snippet') or '', 160),
        })
    out = {
        'ok': True,
        'total': int(result.get('total') or 0),
        'items': items,
    }
    if result.get('folder'):
        out['folder'] = _clip(result['folder'], 20)
    if not items:
        hint = qqmail.empty_hint(user)
        out['note'] = hint or '没有匹配的邮件'
    return out


def _get_mail_detail(user: str, args: dict) -> dict:
    from . import qqmail

    try:
        msg_id = int(args.get('id'))
    except (TypeError, ValueError):
        raise ToolError('id 必须是数字邮件 id（先调用 search_mail 获取）')
    if msg_id <= 0:
        raise ToolError('id 必须是正整数')
    try:
        detail = qqmail.get_cached_detail(user, msg_id)
    except qqmail.MailError as exc:
        raise ToolError(str(exc)[:200])
    if not detail:
        raise ToolError('没有找到这封邮件（id=%s），可能还没同步到本地或已被删除。'
                        % msg_id)
    to_list = detail.get('to') or []
    cc_list = detail.get('cc') or []
    attachments = []
    for item in detail.get('attachments') or []:
        if not isinstance(item, dict):
            continue
        attachments.append({
            'name': _clip(item.get('name') or '未命名附件', 100),
            'size': int(item.get('size') or 0),
        })
    out = {
        'ok': True,
        'id': int(detail.get('id') or msg_id),
        'folder': _clip(detail.get('folder') or '', 20),
        'subject': _clip(detail.get('subject') or '（无主题）', 160),
        'from': _clip(detail.get('from') or '未知发件人', 100),
        'fromAddr': _clip(detail.get('fromAddr') or '', 100),
        'to': [_clip(addr, 100) for addr in to_list[:10]],
        'sentAt': str(detail.get('sentAt') or ''),
        'seen': bool(detail.get('seen')),
        'flagged': bool(detail.get('flagged')),
        'hasAttachments': bool(detail.get('hasAttachments')),
        'attachments': attachments[:10],
        'text': _clip(detail.get('text') or '', MAIL_BODY_MAX),
    }
    if cc_list:
        out['cc'] = [_clip(addr, 100) for addr in cc_list[:10]]
    if detail.get('note'):
        out['note'] = _clip(detail.get('note'), 200)
    if not out['text'] and not detail.get('note'):
        out['note'] = '这封邮件没有可读取的文字正文，可能有附件或只有 HTML 内容。'
    return out


# ---------------- 最近活动摘要 ----------------
def _activity_summary(user: str, args: dict) -> dict:
    raw = args.get('days')
    try:
        days = int(raw) if raw not in (None, '') else 7
    except (TypeError, ValueError):
        days = 7
    if days not in (7, 14, 30):
        if days <= 7:
            days = 7
        elif days <= 14:
            days = 14
        else:
            days = 30
    from . import activity_digest
    digest = activity_digest.build_digest(user, days, scrub=redact_text)
    text = _clip(digest, RESULT_MAX - 120)
    return {'ok': True, 'days': days, 'digest': text}


# ---------------- 写入：两阶段确认（任务 / 每日笔记） ----------------
def _preview(value, limit: int) -> str:
    """把一段内容压成单行预览，用于让用户听清将要写入的关键信息。"""
    return _clip(' '.join(str(value or '').split()), limit)


def _require_ctx(ctx) -> ToolContext:
    if not isinstance(ctx, ToolContext):
        raise ToolError('写入操作只能在实时语音会话中使用')
    if not ctx.session_id:
        raise ToolError('缺少语音会话标识，不能执行写入操作')
    return ctx


def _prune_locked(ctx: ToolContext, now: float) -> None:
    expired = [key for key, item in ctx.pending.items()
               if not isinstance(item, dict)
               or now - float(item.get('created') or 0) > PENDING_TTL]
    for key in expired:
        ctx.pending.pop(key, None)


def _action_id(value) -> str:
    raw = str(value or '').strip()
    if not raw or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', raw):
        raise ToolError('缺少或无法识别 action_id')
    return raw


def _pending_for(ctx: ToolContext, user: str, action_id, now: float):
    """按 action_id 找待确认操作；留空/记不清时兜底到当前会话最近一个。"""
    raw = str(action_id or '').strip()
    _prune_locked(ctx, now)
    mine = {aid: item for aid, item in ctx.pending.items()
            if isinstance(item, dict) and item.get('user') == user
            and item.get('session') == ctx.session_id}
    if raw:
        try:
            aid = _action_id(raw)
        except ToolError:
            if len(mine) == 1:
                return next(iter(mine.items()))
            raise
        item = mine.get(aid)
        if item is None and len(mine) == 1:
            return next(iter(mine.items()))
        if item is None:
            raise ToolError('这个待确认操作不存在、已过期或已处理，请重新发起。')
        return aid, item
    if not mine:
        raise ToolError('这个待确认操作不存在、已过期或已处理，请重新发起。')
    aid = next(reversed(mine))
    return aid, mine[aid]


def _queue_action(ctx: ToolContext, user: str, action: str,
                  payload: dict, summary: str) -> dict:
    now = ctx.now()
    with ctx.lock:
        _prune_locked(ctx, now)
        if len(ctx.pending) >= PENDING_MAX:
            raise ToolError('待确认操作已经有 %d 个，请先确认或取消其中一个。' % PENDING_MAX)
        aid = 'act_' + secrets.token_hex(4)
        while aid in ctx.pending:
            aid = 'act_' + secrets.token_hex(4)
        ctx.pending[aid] = {
            'user': user,
            'session': ctx.session_id,
            'action': action,
            'payload': payload,
            'summary': summary,
            'created': now,
            'created_turn': ctx.turn,
        }
    return {
        'ok': True,
        'status': 'pending',
        'action': action,
        'action_id': aid,
        'summary': summary,
        'message': (
            '还没有写入数据库。请把 summary 念给用户听，只问一次是否确认；'
            '用户明确确认后立刻调用 confirm_action（action_id 可留空），'
            '用户取消或改主意就调用 cancel_action。'),
    }


def _task_category(user: str, value) -> str:
    raw = str(value or '').strip()
    if not raw or raw.lower() in ('未分类', '无', 'none', 'uncategorized'):
        return ''
    from . import kanban
    cats = kanban._cats(user)
    for cat in cats:
        key = str(cat.get('k') or '')
        name = str(cat.get('n') or '')
        if raw.lower() in (key.lower(), name.lower()):
            return key
    names = '、'.join(str(cat.get('n') or '') for cat in cats)[:100]
    raise ToolError('没有任务分类「%s」。现有分类：%s；也可以留空表示未分类。'
                    % (raw[:20], names or '无'))


def _priority_param(value) -> str:
    raw = str(value or '').strip()
    if not raw:
        return ''
    return _PRIORITY_PARAM.get(raw.lower(), raw)


def _note_importance(value) -> int:
    raw = str(value if value is not None else '').strip()
    if raw.lower() not in _IMPORTANCE_PARAM:
        raise ToolError('重要程度只能是 普通 / 重要 / 关键（0 / 1 / 2）。')
    return _IMPORTANCE_PARAM[raw.lower()]


def _create_task(user: str, args: dict, ctx) -> dict:
    ctx = _require_ctx(ctx)
    from . import kanban

    day = _day(args.get('day'), 'day')
    due = _day(args.get('due'), 'due')
    try:
        cat = _task_category(user, args.get('category'))
    except storage.StorageUnavailable as exc:
        raise ToolError('读取任务分类失败：' + str(exc)[:120])
    payload = {
        'title': args.get('title'),
        'note': args.get('note'),
        'status': 'todo',
        'priority': _priority_param(args.get('priority')),
        'difficulty': args.get('difficulty') or '',
        'cat': cat,
        'day': day,
        'due': due,
    }
    try:
        prepared = kanban.prepare_task_for_user(user, payload)
    except kanban.TaskCreateError as exc:
        raise ToolError(exc.message)
    data = prepared['data']
    cats = {item['k']: item['n'] for item in kanban._cats(user)}
    priority_names = {key: name for key, name in kanban.PRIORITIES}
    difficulty_names = {key: name for key, name in kanban.DIFFICULTIES}
    parts = [
        '创建任务「%s」' % _preview(prepared['title'], 80),
        '日期 %s' % data['day'],
        '分类 %s' % cats.get(data['cat'], '未分类'),
        '优先级 %s' % priority_names.get(data['priority'], data['priority']),
        '难度 %s' % difficulty_names.get(data['difficulty'], data['difficulty']),
    ]
    if data['due']:
        parts.append('截止 %s' % data['due'])
    if data['note']:
        parts.append('备注：%s' % _preview(data['note'], 80))
    summary = '，'.join(parts)
    stored = {
        'title': prepared['title'], 'note': data['note'], 'status': data['status'],
        'priority': data['priority'], 'difficulty': data['difficulty'],
        'cat': data['cat'], 'day': data['day'], 'due': data['due'],
    }
    return _queue_action(ctx, user, 'create_task', stored, summary)


def _add_note(user: str, args: dict, ctx) -> dict:
    ctx = _require_ctx(ctx)
    from . import daily_notes

    day = _day(args.get('day'), 'day')
    level = _note_importance(args.get('importance'))
    raw_tags = args.get('tags')
    tags = raw_tags if isinstance(raw_tags, (list, tuple)) else str(raw_tags or '')
    try:
        prepared = daily_notes.prepare_note(
            args.get('content', ''), day, tags, str(level))
    except daily_notes.NoteError as exc:
        raise ToolError(str(exc))
    tags_text = '、'.join(prepared['tags']) if prepared['tags'] else '无'
    preview = _preview(prepared['content'], 80)
    if len(prepared['content']) > 80:
        preview += '（共 %d 字）' % len(prepared['content'])
    summary = ('新建一条每日笔记：日期 %s，重要程度 %s，标签 %s，内容：%s'
               % (prepared['day'], _IMPORTANCE_LEVELS[prepared['importance']],
                  tags_text, preview))
    return _queue_action(ctx, user, 'add_note', prepared, summary)


def _confirm_action(user: str, args: dict, ctx) -> dict:
    ctx = _require_ctx(ctx)
    now = ctx.now()
    with ctx.lock:
        aid, item = _pending_for(ctx, user, args.get('action_id'), now)
        if ctx.turn <= int(item.get('created_turn') or 0):
            raise ToolError(
                '还没有收到用户新一轮的明确确认。请先把内容念给用户听，'
                '等用户明确说确认后再调用 confirm_action。')
        if ctx.writes >= WRITE_MAX:
            ctx.pending.pop(aid, None)
            raise ToolError('本次语音会话最多写入 %d 次，已达上限，请重新开启一次对话。'
                            % WRITE_MAX)
        ctx.pending.pop(aid, None)
        action = item.get('action')
        payload = item.get('payload') if isinstance(item.get('payload'), dict) else {}
        try:
            if action == 'create_task':
                from . import kanban
                try:
                    out = kanban.create_task_for_user(user, payload)
                except kanban.TaskCreateError as exc:
                    raise ToolError(exc.message)
                result = {'id': out.get('id'), 'title': out.get('title'),
                          'day': out.get('day')}
            elif action == 'add_note':
                from . import daily_notes
                try:
                    out = daily_notes.create_note_for_user(
                        user, content=payload.get('content', ''),
                        day=payload.get('day', ''), tags=payload.get('tags', []),
                        importance=payload.get('importance', 0))
                except daily_notes.NoteError as exc:
                    raise ToolError(str(exc))
                level = max(0, min(2, int(out.get('importance') or 0)))
                result = {'id': out.get('id'), 'day': out.get('day'),
                          'content': _preview(out.get('content'), 80),
                          'tags': list(out.get('tags') or []),
                          'importance': _IMPORTANCE_LEVELS[level]}
            else:
                raise ToolError('未知的待确认操作')
            ctx.writes += 1
        except ToolError:
            raise
        except storage.StorageUnavailable as exc:
            raise ToolError('写入数据库失败：' + str(exc)[:120])
        except sqlite3.Error as exc:
            raise ToolError('写入数据库失败：' + str(exc)[:120])
        except Exception as exc:
            raise ToolError('写入失败：' + str(exc)[:120])
    return {
        'ok': True,
        'status': 'done',
        'action': action,
        'action_id': aid,
        'summary': item.get('summary') or '',
        'message': '已' + str(item.get('summary') or '完成操作'),
        'item': result,
    }


def _cancel_action(user: str, args: dict, ctx) -> dict:
    ctx = _require_ctx(ctx)
    now = ctx.now()
    with ctx.lock:
        aid, _item = _pending_for(ctx, user, args.get('action_id'), now)
        ctx.pending.pop(aid, None)
    return {
        'ok': True,
        'status': 'cancelled',
        'action_id': aid,
        'message': '已取消，没有写入任何数据库内容。',
    }


_HANDLERS = {
    'search_notes': _search_notes,
    'search_tasks': _search_tasks,
    'search_records': _search_records,
    'get_memories': _get_memories,
    'search_kb': _search_kb,
    'get_activity_summary': _activity_summary,
    'search_mail': _search_mail,
    'get_mail_detail': _get_mail_detail,
    'create_task': _create_task,
    'add_note': _add_note,
    'confirm_action': _confirm_action,
    'cancel_action': _cancel_action,
}


def execute_tool(user: str, name: str, raw_args=None, ctx=None) -> dict:
    """执行一个数据工具，返回可 JSON 序列化的字典（失败也带中文 error）。"""
    user_key = str(user or '').strip()
    if not user_key:
        return {'ok': False, 'error': '未登录，不能使用个人数据工具'}
    tool_name = str(name or '').strip()
    handler = _HANDLERS.get(tool_name)
    if not handler:
        return {'ok': False, 'error': '不支持的工具：%s' % tool_name[:40]}
    if isinstance(raw_args, dict):
        args = raw_args
    elif isinstance(raw_args, (str, bytes)):
        text = raw_args.decode('utf-8', 'replace') if isinstance(raw_args, bytes) else raw_args
        text = text.strip()
        if not text:
            args = {}
        else:
            try:
                args = json.loads(text)
            except ValueError:
                return {'ok': False, 'error': '工具参数不是合法的 JSON'}
    elif raw_args is None:
        args = {}
    else:
        return {'ok': False, 'error': '工具参数格式不对'}
    if not isinstance(args, dict):
        return {'ok': False, 'error': '工具参数必须是 JSON 对象'}
    try:
        if tool_name in _WRITE_TOOLS:
            data = handler(user_key, args, ctx)
        else:
            data = handler(user_key, args)
    except ToolError as exc:
        return {'ok': False, 'error': str(exc)[:200]}
    except storage.StorageUnavailable as exc:
        return {'ok': False, 'error': '读取数据库失败：' + str(exc)[:120]}
    except sqlite3.Error as exc:
        return {'ok': False, 'error': '数据库操作失败：' + str(exc)[:120]}
    except Exception as exc:
        return {'ok': False, 'error': '工具执行失败：' + str(exc)[:120]}
    if not isinstance(data, dict):
        data = {'result': data}
    data.setdefault('ok', True)
    return data


def run_tool(user: str, name: str, raw_args=None, ctx=None) -> str:
    """实时语音工具入口：返回一段 JSON 文本，直接作为 tool 结果回传。"""
    return _json_text(execute_tool(user, name, raw_args, ctx))
