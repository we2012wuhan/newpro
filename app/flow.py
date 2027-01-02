# -*- coding: utf-8 -*-
"""语音工作流：一句话 -> 场景 + 槽位 -> 可确认的计划。

页面在 /flow。当前版本先做「计划层」：
  · 规则匹配场景（不调模型、不花钱），把一句话拆成场景和槽位；
  · 返回步骤、预计耗时、产物类型，让人先看清要做什么；
  · 计划可以存进 history(tool='flow')，后续执行器直接读这些计划。
执行引擎（真正去调联网搜索 / 播客 / 笔记）是下一步的事，这里不做。
"""
from __future__ import annotations

import re

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse
from pathlib import Path

from . import model_config
from . import redfox_client
from . import storage

router = APIRouter()

TOOL = 'flow'
TEXT_MIN = 4
TEXT_MAX = 600
LIST_LIMIT = 30

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'flow.html'
_CTRL_RE = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]')
_SPACE_RE = re.compile(r'\s+')

SCENES = [
    {
        'key': 'research_article',
        'name': '研究成文',
        'icon': '📝',
        'desc': '先联网查资料，再整理成一篇带配图的文章。',
        'example': '帮我查一下最近 AI 编程工具的趋势，写一篇公众号文章',
        'keywords': ['查一下', '查一查', '搜索', '搜一下', '研究', '资料', '趋势',
                     '文章', '公众号', '写一篇', '写篇', '调研'],
        'slots': [{'key': 'topic', 'label': '研究主题',
                   'placeholder': '比如：AI 编程工具的趋势'}],
        'steps': [
            {'name': '联网检索来源', 'tools': '联网搜索（可叠加视频热点）',
             'estimate': '10–20 秒', 'cost': '按次计费'},
            {'name': '生成可编辑大纲', 'tools': 'AI 文章写作',
             'estimate': '约 10 秒', 'cost': '按模型用量'},
            {'name': '确认大纲后写正文并配图', 'tools': 'AI 文章写作 + Seedream',
             'estimate': '1–2 分钟', 'cost': '按配图张数'},
        ],
        'artifact': '研究记录 + 文章',
    },
    {
        'key': 'text_podcast',
        'name': '文字成播客',
        'icon': '🎙️',
        'desc': '把一段文字变成双人播客脚本和 MP3。',
        'example': '把这段话做成三分钟的双人播客：为什么我们总在拖延',
        'keywords': ['播客', '双人', '做成音频', '生成音频', 'mp3',
                     '三分钟', '五分钟', '电台', '对谈'],
        'slots': [{'key': 'text', 'label': '要讲的内容',
                   'placeholder': '粘贴一段文字，也可以直接语音说'}],
        'steps': [
            {'name': '生成双人播客脚本', 'tools': 'AI 双人播客',
             'estimate': '约 20 秒', 'cost': '按模型用量'},
            {'name': '双音色配音并合成 MP3', 'tools': '火山 TTS + ffmpeg',
             'estimate': '约 30–60 秒', 'cost': '按字符计费'},
        ],
        'artifact': 'MP3 + 逐字稿',
    },
    {
        'key': 'notes_weekly',
        'name': '笔记成周报',
        'icon': '🗒️',
        'desc': '读最近几天的每日笔记，整理成一份周报。',
        'example': '把最近一周的笔记整理成周报',
        'keywords': ['笔记', '周报', '日报', '整理一下', '整理成', '复盘', '总结这一周'],
        'slots': [{'key': 'range', 'label': '时间范围',
                   'placeholder': '默认最近 7 天'}],
        'steps': [
            {'name': '读取每日笔记', 'tools': '每日笔记', 'estimate': '即时',
             'cost': '免费'},
            {'name': '生成周报正文', 'tools': '文本模型', 'estimate': '约 10 秒',
             'cost': '按模型用量'},
            {'name': '存回笔记 / 文章', 'tools': '每日笔记', 'estimate': '即时',
             'cost': '免费'},
        ],
        'artifact': '周报正文 + 笔记记录',
    },
]
SCENE_MAP = {scene['key']: scene for scene in SCENES}

_FILLERS = (
    '帮我', '请你', '请', '麻烦', '能不能', '可不可以', '可以', '我想要', '我想',
    '我要', '先', '然后', '一下', '一句话',
)


class FlowError(RuntimeError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = str(message)
        self.status = int(status)


def _user(request: Request) -> str:
    return getattr(request.state, 'user', '') or ''


def _clean(value, limit=TEXT_MAX) -> str:
    text = _CTRL_RE.sub('', str(value or ''))
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    return _SPACE_RE.sub(' ', text).strip()[:limit]


def _scene_out(scene: dict) -> dict:
    return {
        'key': scene['key'],
        'name': scene['name'],
        'icon': scene['icon'],
        'desc': scene['desc'],
        'example': scene['example'],
        'slots': scene['slots'],
        'steps': scene['steps'],
        'artifact': scene['artifact'],
    }


def _match(text: str) -> tuple[str, list]:
    """规则打分选场景；分不清就返回候选，不硬猜。"""
    low = text.lower()
    scored = []
    for scene in SCENES:
        score = 0
        if scene['name'] in text:
            score += 3
        for word in scene['keywords']:
            if word in low:
                score += 2
        if score:
            scored.append((score, scene))
    scored.sort(key=lambda row: row[0], reverse=True)
    if not scored:
        return '', []
    best_score, best = scored[0]
    second = scored[1] if len(scored) > 1 else None
    if best_score >= 4 or (best_score >= 2 and (not second or best_score - second[0] >= 2)):
        return best['key'], []
    return '', [scene['key'] for _score, scene in scored[:3]]


def _strip_command(text: str) -> str:
    out = text
    for word in _FILLERS:
        out = out.replace(word, '')
    out = re.sub(r'^(查一下|查一查|搜索|搜一下|研究一下|调研一下)\s*', '', out)
    out = re.sub(r'(写一篇|写篇|生成一篇|生成).{0,6}(文章|公众号文章)?$', '', out)
    out = out.strip(' ，,。！？!?：:')
    return out or text


def _podcast_text(text: str) -> str:
    for mark in ('：', ':'):
        if mark in text:
            body = text.split(mark, 1)[1].strip()
            if body:
                return body
    body = text
    for word in ('把这段话做成', '把这段文字做成', '做成', '生成', '双人播客', '播客'):
        body = body.replace(word, '')
    body = body.strip(' ，,。！？!?')
    return body or text


def _range_text(text: str) -> str:
    for word in ('今天', '昨天', '最近三天', '最近一周', '这周', '本周', '上周',
                 '这个月', '本月', '最近一个月', '最近 7 天', '最近7天'):
        if word in text:
            return word
    return '最近 7 天'


def _slots_for(scene_key: str, text: str) -> dict:
    if scene_key == 'research_article':
        return {'topic': _strip_command(text)[:120]}
    if scene_key == 'text_podcast':
        return {'text': _podcast_text(text)[:500]}
    if scene_key == 'notes_weekly':
        return {'range': _range_text(text)}
    return {}


def _questions_for(scene_key: str, slots: dict) -> list:
    out = []
    for slot in SCENE_MAP[scene_key]['slots']:
        if not str(slots.get(slot['key']) or '').strip():
            out.append(slot['label'])
    return out


def plan(text: str, scene_key: str = '') -> dict:
    """把一句话解析成计划；不调用模型，不产生费用。"""
    text = _clean(text)
    if len(text) < TEXT_MIN:
        raise FlowError('至少要说 %d 个字，我才能判断你想做什么。' % TEXT_MIN)
    scene_key = str(scene_key or '').strip()
    candidates = []
    matched = True
    if scene_key not in SCENE_MAP:
        scene_key, candidates = _match(text)
        if not scene_key:
            return {
                'ok': True,
                'matched': False,
                'text': text,
                'scene': '',
                'sceneName': '',
                'sceneIcon': '',
                'slots': {},
                'questions': [],
                'steps': [],
                'artifact': '',
                'candidates': [_scene_out(SCENE_MAP[key]) for key in candidates],
                'hint': '还没听出要用哪套流程，选一个场景，或者说得更具体一点。',
            }
    scene = SCENE_MAP[scene_key]
    slots = _slots_for(scene_key, text)
    questions = _questions_for(scene_key, slots)
    return {
        'ok': True,
        'matched': matched and not candidates,
        'text': text,
        'scene': scene_key,
        'sceneName': scene['name'],
        'sceneIcon': scene['icon'],
        'desc': scene['desc'],
        'slots': slots,
        'questions': questions,
        'steps': scene['steps'],
        'artifact': scene['artifact'],
        'candidates': [_scene_out(SCENE_MAP[key]) for key in candidates],
        'hint': ('还差：' + '、'.join(questions)) if questions else '',
    }


def _record_item(row: dict) -> dict:
    payload = row.get('payload') or {}
    return {
        'id': row.get('id'),
        'title': row.get('title') or payload.get('text') or '未命名计划',
        'scene': payload.get('scene') or '',
        'sceneName': payload.get('sceneName') or '',
        'text': payload.get('text') or '',
        'slots': payload.get('slots') or {},
        'status': payload.get('status') or 'planned',
        'createdAt': row.get('created_at') or payload.get('createdAt') or '',
    }


def _save_record(user: str, data: dict) -> dict:
    text = _clean(data.get('text'))
    if len(text) < TEXT_MIN:
        raise FlowError('计划内容太短，保存不了。')
    plan_data = plan(text, str(data.get('scene') or '').strip())
    if not plan_data.get('scene'):
        raise FlowError('还没有匹配到场景，先选一个再保存。')
    payload = {
        'v': 1,
        'text': text,
        'scene': plan_data['scene'],
        'sceneName': plan_data['sceneName'],
        'slots': plan_data['slots'],
        'steps': plan_data['steps'],
        'artifact': plan_data['artifact'],
        'status': 'planned',
        'createdAt': storage.now_str(),
    }
    title = text[:40]
    try:
        row = storage.add_record(TOOL, user, title, payload)
    except storage.StorageUnavailable as exc:
        raise FlowError(str(exc), 503) from exc
    return _record_item(row)


def _status_payload() -> dict:
    return {
        'ok': True,
        'scenes': [_scene_out(scene) for scene in SCENES],
        'caps': {'textMin': TEXT_MIN, 'textMax': TEXT_MAX},
        'ready': {
            'llm': bool(model_config.llm_ready()),
            'tts': bool(model_config.tts_ready()),
            'iqs': bool(model_config.iqs_api_key()),
            'redfox': bool(redfox_client.ready()),
        },
    }


@router.get('/flow', response_class=HTMLResponse)
def flow_page() -> HTMLResponse:
    if _TEMPLATE_FILE.exists():
        return HTMLResponse(_TEMPLATE_FILE.read_text(encoding='utf-8'))
    return HTMLResponse(
        '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
        '<body style="font-family:system-ui"><h2>工作流页面缺失</h2>'
        '<p>请确认 templates/flow.html 存在。</p></body></html>',
        status_code=500)


@router.get('/flow/api/status')
def flow_status() -> JSONResponse:
    return JSONResponse(_status_payload())


@router.post('/flow/api/plan')
async def flow_plan(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    try:
        data = plan(str(body.get('text') or ''), str(body.get('scene') or ''))
    except FlowError as exc:
        return JSONResponse({'ok': False, 'message': exc.message},
                            status_code=exc.status)
    return JSONResponse(data)


@router.get('/flow/api/records')
def flow_records(request: Request):
    try:
        rows = storage.list_records(TOOL, _user(request), LIST_LIMIT)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    return JSONResponse({'ok': True,
                         'items': [_record_item(row) for row in rows]})


@router.post('/flow/api/records')
async def flow_record_create(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    try:
        item = _save_record(_user(request), body)
    except FlowError as exc:
        return JSONResponse({'ok': False, 'message': exc.message},
                            status_code=exc.status)
    return JSONResponse({'ok': True, 'item': item})


@router.delete('/flow/api/records/{rid}')
def flow_record_delete(rid: int, request: Request):
    try:
        row = storage.get_record(_user(request), rid)
        if not row or row.get('tool') != TOOL:
            return JSONResponse({'ok': False, 'message': '这条计划不存在。'},
                                status_code=404)
        changed = storage.delete_record(_user(request), rid)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    return JSONResponse({'ok': bool(changed)})


if __name__ == '__main__':
    import uvicorn
    from fastapi import FastAPI

    _standalone = FastAPI(title='语音工作流', version='0.1.0')
    _standalone.include_router(router)
    uvicorn.run(_standalone, host='127.0.0.1', port=8013)
