# -*- coding: utf-8 -*-
# 学习导图：思维导图助手「我的导图」页签的后端。
# 用户自己建多份大纲式思维导图，一份导图 = history 表一行（tool = 'study-map'）。
# 节点用嵌套 children 存，服务端整棵森林白名单重建；前端自动保存整棵树。
import json
import re
import time
import uuid

import requests
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from .model_config import (MISSING_KEY_HINT, llm_body, llm_endpoint, llm_key,
                          llm_model)

from . import storage

router = APIRouter()

TOOL = 'study-map'
LIST_MAX = 100          # 每个账号最多多少张导图
NODE_MAX = 500          # 单张导图最多多少个节点
DEPTH_MAX = 10          # 最大层级（根节点算第 1 层）
TEXT_MAX = 200          # 单节点文字上限
TITLE_MAX = 80          # 导图标题上限
VERSION = 1
DEFAULT_TITLE = '未命名导图'
LIMIT_MSG = '最多保存 %d 张导图，先删掉一些再新建。' % LIST_MAX

# AI 生成：只接受白名单选项，前端传什么都在这里收口。
AI_DEPTHS = {'brief': (2, 3), 'standard': (3, 4), 'deep': (4, 5)}
AI_PURPOSES = {
    'learning': '学习路线：学习目标、核心概念、练习与验证、资源与顺序',
    'project': '项目拆解：目标与范围、里程碑、任务拆分、风险与交付',
    'writing': '写作大纲：中心论点、分论点、论据与案例、结构与收尾',
    'general': '通用结构：目标、关键要素、行动步骤、风险与检查',
}
AI_BREADTH = (3, 4, 5, 6)
AI_MAX_NODES = 120      # AI 生成结果超过这个数就直接报错，避免刷出一张读不完的图
AI_TOPIC_MAX = 800

_ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
_SPACE_RE = re.compile(r'\s+')


class MapError(ValueError):
    """清洗失败，接口层统一翻成 400。"""


def _user(request: Request) -> str:
    """LoginGate 中间件把登录用户名写在 request.state.user 上。"""
    return getattr(request.state, 'user', '') or ''


async def _body(request: Request) -> dict:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    return payload if isinstance(payload, dict) else {}


def _error(message: str, code: int = 400, **extra) -> JSONResponse:
    data = {'ok': False, 'message': message}
    data.update(extra)
    return JSONResponse(data, status_code=code)


def _text(value) -> str:
    """折叠空白、去首尾，并截到单节点上限；允许空串（新建的空行）。"""
    return _SPACE_RE.sub(' ', str(value or '')).strip()[:TEXT_MAX]


def _title_value(value) -> str:
    """标题不静默截断：超过上限直接报错，让用户自己改。"""
    text = _SPACE_RE.sub(' ', str(value or '')).strip()
    if len(text) > TITLE_MAX:
        raise MapError('标题最多 %d 个字。' % TITLE_MAX)
    return text


def _rev(value):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 1 else None


def _new_node(text: str = '') -> dict:
    return {'id': uuid.uuid4().hex, 'text': text, 'collapsed': False, 'children': []}


def _clean_node(raw, depth: int, used_ids: set, budget: list, strict: bool):
    """递归白名单重建一个节点。strict 下超限抛 MapError；宽容模式下丢弃。"""
    if not isinstance(raw, dict):
        return None
    if budget[0] >= NODE_MAX:
        if strict:
            raise MapError('这张导图的节点太多了，最多 %d 个。' % NODE_MAX)
        return None
    if depth > DEPTH_MAX:
        if strict:
            raise MapError('导图层级太深，最多 %d 层。' % DEPTH_MAX)
        return None
    budget[0] += 1

    node_id = str(raw.get('id') or '').strip()
    if not _ID_RE.match(node_id) or node_id in used_ids:
        node_id = uuid.uuid4().hex
        while node_id in used_ids:
            node_id = uuid.uuid4().hex
    used_ids.add(node_id)

    node = {
        'id': node_id,
        'text': _text(raw.get('text')),
        'collapsed': bool(raw.get('collapsed')),
        'children': [],
    }
    children = raw.get('children')
    if isinstance(children, list):
        for child in children:
            cleaned = _clean_node(child, depth + 1, used_ids, budget, strict)
            if cleaned:
                node['children'].append(cleaned)
    return node


def _clean_nodes(raw, strict: bool = True) -> list:
    """清洗整棵森林。返回至少一个节点，避免前端编辑器完全空白。"""
    if not isinstance(raw, list):
        if strict:
            raise MapError('nodes 必须是数组。')
        return [_new_node()]
    used_ids = set()
    budget = [0]
    nodes = []
    for item in raw:
        cleaned = _clean_node(item, 1, used_ids, budget, strict)
        if cleaned:
            nodes.append(cleaned)
    if not nodes:
        nodes = [_new_node()]
    return nodes


# =========================================================
# AI 生成导图：主题 → 一棵可编辑的导图（只返回，不落库）
# ---------------------------------------------------------
# 落库仍走 POST /study-assistant/api/maps，生成结果由前端预览后再决定用不用。
# =========================================================

AI_SYSTEM_PROMPT = '''你是擅长把任意主题拆成结构清晰、可直接使用的思维导图的教练。
用户会给出一个主题，以及用途、深度、一级分支数要求。

输出要求：
1. 只输出一个 JSON 对象，不要输出 Markdown 代码块标记，也不要输出任何解释。
2. 结构必须是：
{"title":"不超过 20 字的标题","nodes":[{"text":"根节点文字","children":[{"text":"子节点文字","children":[]}]}]}
3. nodes 恰好包含 1 个根节点；根节点的 text 是用户主题的精简版（4~20 字），不要加“主题：”前缀。
4. 根节点下生成用户要求数量的一级分支；从根节点往下展开到用户要求的深度，同层节点逻辑并列。
5. 每个 text 用 4~18 字通顺中文，必须具体、贴合主题；禁止“分支一”“示例”“论点”“其他”等占位词。
6. 总节点数控制在 20~80 个；不要使用 emoji。
7. 用途侧重：
   - learning：学习目标、核心概念、练习与验证、资源与顺序；
   - project：目标与范围、里程碑、任务拆分、风险与交付；
   - writing：中心论点、分论点、论据与案例、结构与收尾；
   - general：目标、关键要素、行动步骤、风险与检查。
只输出 JSON。'''


def _ai_user_message(topic: str, purpose: str, depth: str, breadth: int) -> str:
    low, high = AI_DEPTHS[depth]
    return '\n'.join([
        '主题：' + topic,
        '用途：' + AI_PURPOSES[purpose],
        '深度：从根节点往下约 %d~%d 层' % (low, high),
        '一级分支数：%d' % breadth,
    ])


def _extract_ai_json(text: str) -> dict:
    """模型偶尔会包一层 Markdown 代码块，这里只抠出最外层 JSON 对象。"""
    text = re.sub(r'```[a-zA-Z]*', '', text or '')
    start = text.find('{')
    end = text.rfind('}')
    if start == -1 or end == -1 or end <= start:
        raise ValueError('返回内容里没有找到 JSON')
    data = json.loads(text[start:end + 1])
    if not isinstance(data, dict):
        raise ValueError('返回的 JSON 顶层不是对象')
    return data


def _ai_node(raw, depth: int, budget: list):
    """把模型返回的 text/name 节点转成导图节点；超深或超量的部分直接丢弃。"""
    if not isinstance(raw, dict) or depth > 12 or budget[0] >= NODE_MAX:
        return None
    budget[0] += 1
    text_raw = raw.get('text')
    if text_raw is None:
        text_raw = raw.get('name')
    children = []
    children_raw = raw.get('children')
    if isinstance(children_raw, list):
        for child in children_raw:
            cleaned = _ai_node(child, depth + 1, budget)
            if cleaned:
                children.append(cleaned)
    text = _text(text_raw)
    if not text and not children:
        return None
    return {'text': text, 'collapsed': False, 'children': children}


def _ai_forest(data: dict, topic: str, max_nodes: int = None) -> list:
    """宽容读取模型给的树，再用导图白名单清洗一遍并补节点 id。"""
    limit = AI_MAX_NODES if max_nodes is None else max(1, int(max_nodes))
    raw_nodes = data.get('nodes')
    if not isinstance(raw_nodes, list):
        root = data.get('root')
        raw_nodes = [root] if isinstance(root, dict) else []
    converted = []
    budget = [0]
    for item in raw_nodes:
        node = _ai_node(item, 1, budget)
        if node:
            converted.append(node)
    if not converted:
        raise ValueError('返回内容里没有可用的节点')
    if not converted[0].get('text'):
        converted[0]['text'] = topic[:TEXT_MAX]
    nodes = _clean_nodes(converted, strict=False)
    total = _count_nodes({'nodes': nodes})
    if total < 3:
        raise ValueError('生成的内容太少，请换个说法重试')
    if total > limit:
        raise ValueError('生成的内容太多，请减少分支数后重试')
    return nodes


def parse_ai_map(raw_text: str, fallback_title: str = '',
                 max_nodes: int = None) -> dict:
    """把模型的文本回复解析成导图 {title, nodes, nodeCount}。

    知识库（kb.py）也用同一个入口生成文档导图；max_nodes 不传时沿用
    AI_MAX_NODES，知识库传入自己的上限以容纳按内容自然展开的多层导图。
    解析失败抛 ValueError（消息可直接给用户看）。
    """
    data = _extract_ai_json(raw_text)
    nodes = _ai_forest(data, fallback_title, max_nodes)
    title = _SPACE_RE.sub(' ', str(data.get('title') or '')).strip()
    title = (title or fallback_title)[:TITLE_MAX]
    return {'title': title, 'nodes': nodes,
            'nodeCount': _count_nodes({'nodes': nodes})}


def save_map_copy(user: str, title: str, nodes) -> dict:
    """把一张导图复制成「我的导图」的一条记录（tool='study-map'）。

    知识库的「存到我的导图」按钮走这里；节点先清洗、再检查上限。
    结果返回 {recordId, title, nodeCount}。
    """
    clean_title = _SPACE_RE.sub(' ', str(title or '')).strip()[:TITLE_MAX] or DEFAULT_TITLE
    cleaned = _clean_nodes(nodes)
    if storage.count_records(TOOL, user) >= LIST_MAX:
        raise MapError(LIMIT_MSG)
    payload = {
        'version': VERSION,
        'rev': 1,
        'nodes': cleaned,
        'updatedAt': storage.now_str(),
    }
    rec = storage.add_record(TOOL, user, clean_title, payload)
    return {'recordId': rec['id'], 'title': clean_title,
            'nodeCount': _count_nodes({'nodes': cleaned})}


def _do_ai_generate(topic: str, purpose: str, depth: str, breadth: int):
    model = llm_model()
    key = llm_key()
    if not key:
        return JSONResponse({'ok': False, 'message': MISSING_KEY_HINT})

    started = time.time()
    headers = {'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'}
    body = {
        'model': model,
        'messages': [
            {'role': 'system', 'content': AI_SYSTEM_PROMPT},
            {'role': 'user', 'content': _ai_user_message(topic, purpose, depth, breadth)},
        ],
        'temperature': 0.4,
        'max_tokens': 4000,
        'stream': False,
    }
    try:
        resp = requests.post(llm_endpoint(), json=llm_body(body),
                             headers=headers, timeout=(10, 180))
    except requests.exceptions.Timeout:
        return JSONResponse({'ok': False, 'message': '生成超时了，请稍后重试'})
    except requests.exceptions.RequestException as exc:
        return JSONResponse({'ok': False, 'message': '无法连接大模型接口：' + str(exc)})
    if resp.status_code >= 400:
        detail = re.sub('\x1b\\[[0-9;]*m', '', resp.text)
        return JSONResponse({'ok': False, 'message': '大模型接口返回错误 '
                             + str(resp.status_code) + '：' + detail[:300]})
    try:
        raw = resp.json()['choices'][0]['message']['content']
    except Exception as exc:
        return JSONResponse({'ok': False, 'message': '大模型返回格式异常：' + str(exc)})

    try:
        parsed = parse_ai_map(raw, topic)
    except Exception as exc:
        snippet = re.sub(r'\s+', ' ', str(raw))[:180]
        return JSONResponse({'ok': False, 'message': '导图解析失败：' + str(exc)
                             + '。返回内容预览：' + snippet})

    return JSONResponse({
        'ok': True,
        'title': parsed['title'],
        'nodes': parsed['nodes'],
        'nodeCount': parsed['nodeCount'],
        'model': model,
        'elapsed': round(time.time() - started, 1),
    })


def _shape_payload(payload) -> dict:
    """读库里的 payload 时做宽容归一化，绝不抛异常。"""
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except Exception:
            payload = {}
    if not isinstance(payload, dict):
        payload = {}
    raw_nodes = payload.get('nodes')
    nodes = _clean_nodes(raw_nodes, strict=False) if raw_nodes is not None else [_new_node()]
    return {
        'version': VERSION,
        'rev': _rev(payload.get('rev')) or 1,
        'nodes': nodes,
        'updatedAt': str(payload.get('updatedAt') or '')[:19],
    }


def _count_nodes(payload) -> int:
    """宽容统计节点数，最多数到 NODE_MAX + 1，损坏数据也不会卡死。"""
    nodes = payload.get('nodes') if isinstance(payload, dict) else None
    stack = list(nodes) if isinstance(nodes, list) else []
    total = 0
    while stack and total <= NODE_MAX:
        item = stack.pop()
        if not isinstance(item, dict):
            continue
        total += 1
        children = item.get('children')
        if isinstance(children, list):
            stack.extend(children)
    return total


def _first_text(payload) -> str:
    """按文档顺序取第一个非空节点文字，给记录总览当摘要。"""
    def walk(nodes):
        if not isinstance(nodes, list):
            return ''
        for item in nodes:
            if not isinstance(item, dict):
                continue
            text = str(item.get('text') or '').strip()
            if text:
                return text
            found = walk(item.get('children'))
            if found:
                return found
        return ''
    return walk(payload.get('nodes') if isinstance(payload, dict) else None)


def _out(row: dict) -> dict:
    data = _shape_payload(row.get('payload'))
    return {
        'id': row['id'],
        'title': str(row.get('title') or DEFAULT_TITLE),
        'nodes': data['nodes'],
        'version': data['version'],
        'rev': data['rev'],
        'updatedAt': data['updatedAt'],
        'createdAt': row.get('created_at', ''),
        'nodeCount': _count_nodes(data),
    }


def _summary(row: dict) -> dict:
    data = _shape_payload(row.get('payload'))
    return {
        'id': row['id'],
        'title': str(row.get('title') or DEFAULT_TITLE),
        'nodeCount': _count_nodes(data),
        'updatedAt': data['updatedAt'],
        'createdAt': row.get('created_at', ''),
    }


# ---------------- 导图：五件套 ----------------
@router.get('/study-assistant/api/maps')
def study_map_list(request: Request) -> JSONResponse:
    try:
        rows = storage.list_records(TOOL, _user(request), LIST_MAX)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'items': [], 'message': str(exc)}, status_code=503)
    items = [_summary(row) for row in rows]
    items.sort(key=lambda it: (it.get('updatedAt') or '', it['id']), reverse=True)
    return JSONResponse({'ok': True, 'items': items, 'count': len(items), 'limit': LIST_MAX})


@router.post('/study-assistant/api/maps')
async def study_map_create(request: Request) -> JSONResponse:
    body = await _body(request)
    try:
        title = _title_value(body.get('title')) or DEFAULT_TITLE
        nodes = _clean_nodes(body.get('nodes')) if 'nodes' in body else [_new_node()]
    except MapError as exc:
        return _error(str(exc))
    user = _user(request)
    try:
        if storage.count_records(TOOL, user) >= LIST_MAX:
            return _error(LIMIT_MSG, 409)
        payload = {
            'version': VERSION,
            'rev': 1,
            'nodes': nodes,
            'updatedAt': storage.now_str(),
        }
        rec = storage.add_record(TOOL, user, title, payload)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)
    return JSONResponse({'ok': True, 'item': _out(rec)})


@router.post('/study-assistant/api/maps/ai-generate')
async def study_map_ai_generate(request: Request) -> JSONResponse:
    body = await _body(request)
    topic = _SPACE_RE.sub(' ', str(body.get('topic') or '')).strip()
    if not topic:
        return _error('先写一个想生成导图的主题。')
    if len(topic) > AI_TOPIC_MAX:
        return _error('主题太长了，请控制在 %d 字以内。' % AI_TOPIC_MAX)
    purpose = str(body.get('purpose') or '').strip()
    if purpose not in AI_PURPOSES:
        purpose = 'general'
    depth = str(body.get('depth') or '').strip()
    if depth not in AI_DEPTHS:
        depth = 'standard'
    try:
        breadth = int(body.get('breadth'))
    except (TypeError, ValueError):
        breadth = 4
    if breadth not in AI_BREADTH:
        breadth = 4
    return await run_in_threadpool(_do_ai_generate, topic, purpose, depth, breadth)


@router.get('/study-assistant/api/maps/{rid}')
def study_map_one(rid: int, request: Request) -> JSONResponse:
    try:
        row = storage.get_record(_user(request), rid)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not row or row.get('tool') != TOOL:
        return _error('找不到这张导图。', 404)
    return JSONResponse({'ok': True, 'item': _out(row)})


@router.patch('/study-assistant/api/maps/{rid}')
async def study_map_update(rid: int, request: Request) -> JSONResponse:
    body = await _body(request)
    patch = body.get('patch')
    if not isinstance(patch, dict) or not patch:
        return _error('没有要改的内容。')
    user = _user(request)
    try:
        row = storage.get_record(user, rid)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not row or row.get('tool') != TOOL:
        return _error('找不到这张导图。', 404)

    data = _shape_payload(row.get('payload'))
    base_rev = _rev(patch.get('rev'))
    if base_rev is not None and base_rev != data['rev']:
        return JSONResponse({
            'ok': False,
            'conflict': True,
            'message': '这份导图在别处被修改过。',
            'item': _out(row),
        }, status_code=409)

    title = str(row.get('title') or DEFAULT_TITLE)
    changed = False
    if 'title' in patch:
        try:
            title = _title_value(patch.get('title'))
        except MapError as exc:
            return _error(str(exc))
        if not title:
            return _error('标题不能为空。')
        changed = True
    if 'nodes' in patch:
        try:
            data['nodes'] = _clean_nodes(patch.get('nodes'), strict=True)
        except MapError as exc:
            return _error(str(exc))
        changed = True
    if not changed:
        return JSONResponse({'ok': True, 'item': _out(row)})

    data['version'] = VERSION
    data['rev'] = data['rev'] + 1
    data['updatedAt'] = storage.now_str()
    try:
        affected = storage.update_record(user, rid, payload=data, title=title)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)
    if not affected:
        return _error('这张导图不属于当前账号。', 403)
    fresh = {
        'id': rid,
        'title': title,
        'payload': data,
        'created_at': row.get('created_at', ''),
    }
    return JSONResponse({'ok': True, 'item': _out(fresh)})


@router.delete('/study-assistant/api/maps/{rid}')
def study_map_delete(rid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        row = storage.get_record(user, rid)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not row or row.get('tool') != TOOL:
        return _error('找不到这张导图。', 404)
    try:
        affected = storage.delete_record(user, rid)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)
    if not affected:
        return _error('找不到这张导图。', 403)
    return JSONResponse({'ok': True})
