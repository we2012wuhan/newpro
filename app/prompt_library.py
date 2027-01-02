# -*- coding: utf-8 -*-
# 提示词库：页面在 /prompt-library
# ------------------------------------------------------------
# 平时用到、看到的好提示词收进来，先存后拆：
#   1) 贴正文就能存（零摩擦），标题 / 摘要 / 分类 / 技巧 / 模板由 AI 事后补，全部可改；
#   2) 「AI 拆解」让模型把这条拆成结构化卡片：解决什么、好在哪、什么时候别用、
#      用了什么手法（固定词表 + 自定义）、把写死的例子换成 {{槽位}} 的模板；
#   3) 「试跑」用全站当前文本模型当场跑一次（原文或填好槽位的模板）：结果只在页面显示、
#      不落库正文，只在 logs 里记一条（时间 / 模型 / 耗时 / 成败 / 好不好用）；
#   4) 复制原文 / 填空复制都算「用过」一次（used_n + 1、used_at 今天），可打 0-5 星、可置顶；
#   5) 「AI 拆解」「试跑」都要人点才调模型（按钮上写明），保存本身不把内容发给第三方。
#
# 数据存 SQLite（history 表，tool='prompt-library'），走 storage.py，按登录名隔离。
# 字段白名单在 FIELDS / CATS / TECHNIQUES，前端多传的键一律丢掉。
# 页面认 ?r=<记录 id> 深链（记录总览里的「直接打开这一条」能跳过来并展开）。
#
# 接口：
#   GET    /prompt-library                         页面
#   GET    /prompt-library/api/items               列表 + 分类 / 技巧词表 + 是否配了模型
#   POST   /prompt-library/api/items               新增（只必填正文）
#   GET    /prompt-library/api/items/{id}          取一条
#   PATCH  /prompt-library/api/items/{id}          修改（白名单；touch=用过一次；log_feel=给最近试跑打分）
#   DELETE /prompt-library/api/items/{id}          删除
#   POST   /prompt-library/api/items/{id}/analyze  AI 拆解（慢活儿，丢线程池；失败不阻塞保存）
#   POST   /prompt-library/api/items/{id}/run      试跑一次（慢活儿，丢线程池；记一条 log）
#
# 浏览器访问 http://127.0.0.1:8000/prompt-library 即可使用。
from __future__ import annotations

import json
import re
import time
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlsplit

import requests
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse
from starlette.concurrency import run_in_threadpool

from . import storage

try:
    from .model_config import llm_body, llm_endpoint, llm_key, llm_model, llm_missing_hint
except Exception:  # 单独拿这个文件跑时的兜底
    def llm_key():
        return ''

    def llm_model():
        return 'deepseek-chat'

    def llm_endpoint(base=''):
        return (base or 'https://api.deepseek.com').rstrip('/') + '/chat/completions'

    def llm_body(body, model=''):
        return body

    def llm_missing_hint():
        return '服务端没有配置模型 Key，AI 拆解和试跑用不了（收藏 / 搜索照常）'

router = APIRouter()

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'prompt-library.html'

TOOL = 'prompt-library'
LIST_MAX = 300          # 个人提示词库，一次全读回来，前端自己筛
LOGS_MAX = 20           # 每条最多留最近 20 次试跑记录
RUN_INPUT_MAX = 6000    # 试跑一次最多送多少字
RUN_TOKENS_MAX = 2000   # 试跑输出封顶多少 token
_AI_INPUT_MAX = 8000    # 拆解时最多送原文前多少字（长文截断，提示里会说明）

# 卡片字段：元组是 (键, 长度上限)。想加字段只改这里；多行字段在 _MULTI_KEYS 里登记。
FIELDS = (
    ('title', 60),          # 一句话它让模型干什么活，留空由 AI 起名
    ('body', 20000),        # 提示词原文，多行原样保留
    ('template', 20000),    # 槽位化模板（{{槽位}}），多行原样保留
    ('summary', 120),       # 它解决什么问题
    ('why', 120),           # 这写法好在哪
    ('avoid', 120),         # 什么时候别用 / 用之前要注意什么
    ('source', 300),        # 哪看到的 / 谁写的
    ('source_url', 500),    # 原帖链接（可选）
    ('note', 2000),         # 我的批注：使用心得、踩坑、什么场合用
)
_MULTI_KEYS = ('body', 'template', 'note')

CATS = (
    ('writing', '写作'),
    ('learning', '学习'),
    ('work', '工作'),
    ('analysis', '分析'),
    ('code', '编程'),
    ('media', '图像视频'),
    ('life', '生活'),
    ('other', '其他'),
)

# 技巧词表固定（不然统计起来全是碎片）；最多再带 2 个自定义
TECHNIQUES = (
    ('role', '角色设定'),
    ('example', '少样本示例'),
    ('steps', '分步拆解'),
    ('format', '输出格式'),
    ('clarify', '先问后答'),
    ('check', '自检复核'),
    ('limit', '限制禁止'),
    ('frame', '结构框架'),
    ('context', '情境受众'),
    ('variant', '多版本对比'),
)

CAT_KEYS = tuple(k for k, _ in CATS)
TECH_KEYS = tuple(k for k, _ in TECHNIQUES)
TECH_NAMES = {n: k for k, n in TECHNIQUES}
_FEELS = ('up', 'down')
_TECH_MAX = 6
_TECH_CUSTOM_MAX = 2
_TAGS_MAX = 8
_RUN_SKIP_CAT = 'media'   # 图像 / 视频类提示词不给文本模型试跑


def _user(request: Request) -> str:
    """LoginGate 中间件把登录用户名写在这里；没登录根本走不到路由。"""
    return getattr(request.state, 'user', '') or ''


async def _body(request: Request) -> dict:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    return payload if isinstance(payload, dict) else {}


def _clean(value, limit: int) -> str:
    """单行文本：合并所有空白、截断。"""
    return ' '.join(str(value or '').split())[:limit]


def _multi(value, limit: int) -> str:
    """多行文本：保留换行，只收拾行尾空白和首尾空行，超出截断。"""
    text = str(value or '').replace('\r\n', '\n').replace('\r', '\n')
    text = '\n'.join(line.rstrip() for line in text.split('\n'))
    return text.strip()[:limit]


def _pick(value, keys, default: str) -> str:
    """枚举只认白名单里的键，传了别的就当没传。"""
    key = str(value or '').strip()
    return key if key in keys else default


def _count(value) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


def _today() -> str:
    return date.today().isoformat()


def _norm_url(value) -> str:
    """来源链接可选：只收 http/https，写得不完整当没填。"""
    url = re.sub(r'\s+', '', str(value or ''))[:500]
    if not url:
        return ''
    if url.startswith('//'):
        url = 'https:' + url
    if not re.match(r'^https?://', url, re.I):
        if re.match(r'^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}([/:?#]|$)', url, re.I):
            url = 'https://' + url
        else:
            return ''
    try:
        if not urlsplit(url).hostname:
            return ''
    except ValueError:
        return ''
    return url


def _fallback_title(body: str) -> str:
    """没起标题时拿正文第一行兜底（AI 拆解后会换成它起的名字）。"""
    for line in str(body or '').split('\n'):
        text = ' '.join(line.split())
        if text:
            return text[:60]
    return '未命名提示词'


def _norm_tags(raw) -> list:
    items = raw if isinstance(raw, list) else re.split(r'[,，、;；\s]+', str(raw or ''))
    out = []
    for item in items:
        tag = _clean(item, 16)
        if tag and tag not in out:
            out.append(tag)
    return out[:_TAGS_MAX]


def _norm_tech(raw) -> list:
    """技巧标签：键名和中文名都认；词表外的算自定义，最多 2 个，总共最多 6 个。"""
    items = raw if isinstance(raw, list) else re.split(r'[,，、;；\n]+', str(raw or ''))
    out, custom = [], 0
    for item in items:
        key = _clean(item, 16)
        if not key:
            continue
        if key in TECH_NAMES:
            key = TECH_NAMES[key]
        if key in out:
            continue
        if key not in TECH_KEYS:
            if custom >= _TECH_CUSTOM_MAX:
                continue
            custom += 1
        out.append(key)
    return out[:_TECH_MAX]


def _norm_logs(raw) -> list:
    """试跑日志：只留最近 LOGS_MAX 条，坏数据整条丢掉。"""
    out = []
    for item in (raw if isinstance(raw, list) else [])[-LOGS_MAX:]:
        if not isinstance(item, dict):
            continue
        out.append({
            'at': _clean(item.get('at'), 20),
            'model': _clean(item.get('model'), 60),
            'ms': min(_count(item.get('ms')), 600000),
            'ok': bool(item.get('ok')),
            'feel': _pick(item.get('feel'), _FEELS, ''),
        })
    return out


def _shape(payload: dict) -> dict:
    """把库里存的 payload 归一化成完整的一条：老记录缺字段也能补齐。"""
    payload = payload if isinstance(payload, dict) else {}
    data = {}
    for key, limit in FIELDS:
        if key == 'source_url':
            data[key] = _norm_url(payload.get(key))
        elif key in _MULTI_KEYS:
            data[key] = _multi(payload.get(key), limit)
        else:
            data[key] = _clean(payload.get(key), limit)
    data['cat'] = _pick(payload.get('cat'), CAT_KEYS, 'other')
    data['tags'] = _norm_tags(payload.get('tags'))
    data['techniques'] = _norm_tech(payload.get('techniques'))
    data['rating'] = min(5, _count(payload.get('rating')))
    data['used_n'] = _count(payload.get('used_n'))
    data['used_at'] = _clean(payload.get('used_at'), 10)
    data['pinned'] = bool(payload.get('pinned'))
    data['title_auto'] = bool(payload.get('title_auto'))
    data['ai_at'] = _clean(payload.get('ai_at'), 20)
    data['logs'] = _norm_logs(payload.get('logs'))
    return data


def _item(data: dict, rid, created_at: str = '') -> dict:
    """接口返回给前端的一条：payload + id + created_at。"""
    item = dict(data)
    item['id'] = rid
    item['created_at'] = str(created_at or '')
    if not item.get('title'):
        item['title'] = _fallback_title(item.get('body'))
    return item


def _out(row: dict) -> dict:
    """一行 history 变成前端要的字典。"""
    payload = row.get('payload') if isinstance(row.get('payload'), dict) else {}
    return _item(_shape(payload), row.get('id'), row.get('created_at') or '')


def _meta() -> dict:
    """分类 / 技巧词表的键名和中文名都由后端给，前端不另存一份。"""
    return {
        'cats': [{'k': k, 'n': n} for k, n in CATS],
        'techniques': [{'k': k, 'n': n} for k, n in TECHNIQUES],
    }


def _ai_ready() -> bool:
    return bool(llm_key())


def _ai_missing() -> str:
    try:
        hint = llm_missing_hint()
    except Exception:
        hint = ''
    return hint or '服务端没有配置模型 Key，AI 拆解和试跑用不了（收藏 / 搜索照常）'


def _state() -> dict:
    ready = _ai_ready()
    return {'ai': ready, 'model': llm_model() if ready else ''}


# ---------------------------------------------------------------
# 让模型拆一条提示词
# ---------------------------------------------------------------
def _extract_json(text: str) -> dict:
    raw = re.sub(r'```[a-zA-Z]*', '', text or '')
    start, end = raw.find('{'), raw.rfind('}')
    if start < 0 or end <= start:
        return {}
    try:
        data = json.loads(raw[start:end + 1])
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _http_error(status: int) -> str:
    if status in (401, 403):
        return '鉴权失败：模型 Key 不对或没有权限'
    if status == 429:
        return '被限流了或余额不足，等一会儿再试'
    if status == 400:
        return '模型说这个请求有问题（可能是内容太长）'
    if status == 404:
        return '模型名或接口地址不对'
    return '模型返回错误 %d' % status


def _chat(system: str, user: str, max_tokens: int = 3000, temperature: float = 0.2):
    key = llm_key()
    if not key:
        return None, _ai_missing()
    body = {
        'model': llm_model(),
        'messages': [{'role': 'system', 'content': system},
                     {'role': 'user', 'content': user}],
        'temperature': temperature,
        'max_tokens': max_tokens,
        'stream': False,
    }
    try:
        resp = requests.post(llm_endpoint(), json=llm_body(body), timeout=(10, 90),
                             headers={'Authorization': 'Bearer ' + key,
                                      'Content-Type': 'application/json'})
    except requests.RequestException as exc:
        return None, '模型请求失败：' + str(exc)[:80]
    if resp.status_code >= 400:
        return None, _http_error(resp.status_code)
    try:
        return resp.json()['choices'][0]['message']['content'], ''
    except (ValueError, KeyError, IndexError, TypeError):
        return None, '模型返回格式异常'


ANALYZE_SYS = '\n'.join([
    '有人往自己的提示词库里收了一条提示词（写给大模型的指令）。你要把它拆开，',
    '让他以后一眼看出这条好在哪、怎么复用。',
    '',
    '【第一条】只根据他给的提示词原文判断。原文没写的用途、效果、出处，一律不许编；',
    '实在没有可说的地方就留空，不要凑一句放之四海而皆准的空话。',
    '',
    '【不许写的词】干货满满、非常实用、赋能、闭环、底层逻辑、高效、神器。',
    '这些话等于没说；要说具体：它让你先干什么、再干什么，哪一句在防模型犯什么错。',
    '',
    '【要给的】',
    '  title      —— 2 到 18 个字，说清它「让模型干什么活」；不要照抄原文第一句，不要带书名号；',
    '  summary    —— 40 字以内：它解决什么问题，给谁在什么场合用；',
    '  why        —— 60 字以内：这写法好在哪，具体到手法（例：先固定输出列，再要求每行必须有负责人）；',
    '  avoid      —— 60 字以内：什么情况下别用这条、用之前要注意什么；',
    '  cat        —— 从 writing（写作）/ learning（学习）/ work（工作）/ analysis（分析）',
    '                / code（编程）/ media（图像视频）/ life（生活）/ other（其他）里选一个键名；',
    '  tags       —— 2 到 4 个，每个 2~6 字，说的是主题（例：会议、周报、润色），不是手法；',
    '  techniques —— 0 到 4 个，只能从这些键名里选：',
    '                role 角色设定 / example 少样本示例 / steps 分步拆解 / format 输出格式',
    '                / clarify 先问后答 / check 自检复核 / limit 限制禁止 / frame 结构框架',
    '                / context 情境受众 / variant 多版本对比；',
    '  template   —— 把原文里写死的具体对象、主题、例子换成 {{槽位名}}（中文名，最多 8 个，',
    '                每个槽位名 2~8 个字）；只换槽位，不要改写、润色、增删原句；',
    '                原文本来就能直接复用（没有写死的具体对象）就原样抄回 template。',
    '',
    '只输出 JSON，不要 Markdown 代码块：',
    '{"title":"","summary":"","why":"","avoid":"","cat":"other","tags":[""],'
    '"techniques":[""],"template":""}',
])


def _material(body: str, title: str) -> str:
    lines = []
    if title:
        lines.append('我给它起的标题：' + title)
    lines.append('提示词原文：')
    lines.append(body[:_AI_INPUT_MAX])
    if len(body) > _AI_INPUT_MAX:
        lines.append('（原文太长，只给了前 %d 字）' % _AI_INPUT_MAX)
    return '\n'.join(lines)


def _norm_analysis(raw) -> dict:
    """把模型吐出来的拆解（或前端回传的）归一化成能写回卡片的字段。"""
    if not isinstance(raw, dict):
        return {}
    out = {
        'title': _clean(raw.get('title'), 60),
        'summary': _clean(raw.get('summary'), 120),
        'why': _clean(raw.get('why'), 120),
        'avoid': _clean(raw.get('avoid'), 120),
        'cat': _pick(raw.get('cat'), CAT_KEYS, ''),
        'tags': _norm_tags(raw.get('tags')),
        'techniques': _norm_tech(raw.get('techniques')),
        'template': _multi(raw.get('template'), 20000),
    }
    if not (out['title'] or out['summary'] or out['why'] or out['template']):
        return {}
    return out


def _do_analyze(body: str, title: str = '') -> dict:
    """让模型拆一条提示词。慢活儿，调用处用 run_in_threadpool 包一层。"""
    if not llm_key():
        return {'ok': False, 'message': _ai_missing()}
    content, err = _chat(ANALYZE_SYS, _material(body, title))
    if content is None:
        return {'ok': False, 'message': err or '模型这次没说话'}
    analysis = _norm_analysis(_extract_json(content))
    if not analysis:
        return {'ok': False, 'message': '模型返回的东西读不懂，再点一次试试'}
    return {'ok': True, 'analysis': analysis}


def _merge_analysis(data: dict, analysis: dict) -> dict:
    """拆解结果写回卡片：除标题（只在没手改过时覆盖）外，AI 字段整体替换。"""
    if analysis.get('title') and data.get('title_auto'):
        data['title'] = analysis['title']
    for key in ('summary', 'why', 'avoid', 'template'):
        if analysis.get(key):
            data[key] = analysis[key]
    if analysis.get('cat'):
        data['cat'] = analysis['cat']
    if analysis.get('tags'):
        data['tags'] = analysis['tags']
    if analysis.get('techniques'):
        data['techniques'] = analysis['techniques']
    data['ai_at'] = _today()
    return data


# ---------------------------------------------------------------
# 试跑：把成品原样发给当前文本模型一次
# ---------------------------------------------------------------
def _do_run(text: str) -> dict:
    """慢活儿，调用处用 run_in_threadpool 包一层。结果只回给页面，不落库正文。"""
    key = llm_key()
    if not key:
        return {'ok': False, 'output': '', 'error': _ai_missing(), 'model': '', 'ms': 0}
    model = llm_model()
    body = {
        'model': model,
        'messages': [{'role': 'user', 'content': text}],
        'max_tokens': RUN_TOKENS_MAX,
        'stream': False,
    }
    started = time.monotonic()
    try:
        resp = requests.post(llm_endpoint(), json=llm_body(body), timeout=(10, 60),
                             headers={'Authorization': 'Bearer ' + key,
                                      'Content-Type': 'application/json'})
    except requests.Timeout:
        return {'ok': False, 'output': '', 'error': '等了 60 秒还没回，模型超时了，再试一次或换条短点的',
                'model': model, 'ms': int((time.monotonic() - started) * 1000)}
    except requests.RequestException as exc:
        return {'ok': False, 'output': '', 'error': '模型请求失败：' + str(exc)[:80],
                'model': model, 'ms': int((time.monotonic() - started) * 1000)}
    ms = int((time.monotonic() - started) * 1000)
    if resp.status_code >= 400:
        return {'ok': False, 'output': '', 'error': _http_error(resp.status_code),
                'model': model, 'ms': ms}
    try:
        content = resp.json()['choices'][0]['message']['content']
    except (ValueError, KeyError, IndexError, TypeError):
        return {'ok': False, 'output': '', 'error': '模型返回格式异常', 'model': model, 'ms': ms}
    output = str(content or '').strip()
    if not output:
        return {'ok': False, 'output': '', 'error': '模型这次一个字都没回，再试一次',
                'model': model, 'ms': ms}
    return {'ok': True, 'output': output, 'error': '', 'model': model, 'ms': ms}


def _append_log(logs: list, model: str, ms: int, ok: bool) -> list:
    entry = {
        'at': datetime.now().strftime('%Y-%m-%d %H:%M'),
        'model': _clean(model, 60),
        'ms': min(_count(ms), 600000),
        'ok': bool(ok),
        'feel': '',
    }
    return (list(logs or []) + [entry])[-LOGS_MAX:]


# ---------------- 页面 ----------------
@router.get('/prompt-library', response_class=HTMLResponse)
def prompt_library_page() -> HTMLResponse:
    if _TEMPLATE_FILE.exists():
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    else:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body style="font-family:system-ui"><h2>模板文件缺失</h2>'
                '<p>请确认 templates/prompt-library.html 存在。</p></body></html>')
    return HTMLResponse(html)


# ---------------- 记录：五件套 ----------------
@router.get('/prompt-library/api/items')
def prompt_library_list(request: Request) -> JSONResponse:
    try:
        rows = storage.list_records(TOOL, _user(request), LIST_MAX)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'items': [], 'message': str(exc)}, status_code=503)
    data = _meta()
    data.update(_state())
    data['ok'] = True
    data['items'] = [_out(row) for row in rows]
    return JSONResponse(data)


@router.post('/prompt-library/api/items')
async def prompt_library_create(request: Request) -> JSONResponse:
    payload = await _body(request)
    data = _shape(payload)
    if not data['body']:
        return JSONResponse({'ok': False, 'message': '先把提示词正文贴进来。'}, status_code=400)
    given_title = bool(data['title'])
    data['title_auto'] = not given_title
    if not given_title:
        data['title'] = _fallback_title(data['body'])
    data['rating'] = 0
    data['used_n'] = 0
    data['used_at'] = ''
    data['logs'] = []
    data['ai_at'] = ''
    try:
        rec = storage.add_record(TOOL, _user(request), data['title'], data)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=500)
    return JSONResponse({'ok': True, 'item': _item(data, rec['id'], rec['created_at'])})


@router.get('/prompt-library/api/items/{rid}')
def prompt_library_one(rid: int, request: Request) -> JSONResponse:
    try:
        row = storage.get_record(_user(request), rid)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    if not row or row.get('tool') != TOOL:
        return JSONResponse({'ok': False, 'message': '找不到这条提示词。'}, status_code=404)
    return JSONResponse({'ok': True, 'item': _out(row)})


@router.patch('/prompt-library/api/items/{rid}')
async def prompt_library_update(rid: int, request: Request) -> JSONResponse:
    """只认白名单字段；patch 里带 touch=True 表示「用过了」，次数 +1。"""
    patch = (await _body(request)).get('patch')
    if not isinstance(patch, dict):
        return JSONResponse({'ok': False, 'message': '没有要改的内容。'}, status_code=400)
    user = _user(request)
    try:
        row = storage.get_record(user, rid)
        if not row or row.get('tool') != TOOL:
            return JSONResponse({'ok': False, 'message': '找不到这条提示词。'}, status_code=404)
        payload = row['payload'] if isinstance(row.get('payload'), dict) else {}
        data = _shape(payload)
        changed = False

        for key, limit in FIELDS:
            if key not in patch:
                continue
            if key == 'title':
                value = _clean(patch.get('title'), limit)
                if value:
                    if data['title'] != value or data['title_auto']:
                        data['title'] = value
                        data['title_auto'] = False
                        changed = True
                else:
                    auto = _fallback_title(data['body'])
                    if data['title'] != auto or not data['title_auto']:
                        data['title'] = auto
                        data['title_auto'] = True
                        changed = True
                continue
            if key == 'source_url':
                value = _norm_url(patch.get('source_url'))
            elif key in _MULTI_KEYS:
                value = _multi(patch.get(key), limit)
            else:
                value = _clean(patch.get(key), limit)
            if data[key] != value:
                data[key] = value
                changed = True

        if 'cat' in patch:
            value = _pick(patch.get('cat'), CAT_KEYS, data['cat'])
            if value != data['cat']:
                data['cat'] = value
                changed = True

        if 'tags' in patch:
            value = _norm_tags(patch.get('tags'))
            if value != data['tags']:
                data['tags'] = value
                changed = True

        if 'techniques' in patch:
            value = _norm_tech(patch.get('techniques'))
            if value != data['techniques']:
                data['techniques'] = value
                changed = True

        if 'rating' in patch:
            value = min(5, _count(patch.get('rating')))
            if value != data['rating']:
                data['rating'] = value
                changed = True

        if 'pinned' in patch:
            value = bool(patch.get('pinned'))
            if value != data['pinned']:
                data['pinned'] = value
                changed = True

        if 'log_feel' in patch:
            value = _pick(patch.get('log_feel'), _FEELS, '')
            if data['logs'] and data['logs'][-1].get('feel', '') != value:
                data['logs'][-1]['feel'] = value
                changed = True

        if patch.get('touch'):
            data['used_n'] = data['used_n'] + 1
            data['used_at'] = _today()
            changed = True

        if not changed:
            return JSONResponse({'ok': True, 'item': _out(row)})
        if not data['body']:
            return JSONResponse({'ok': False, 'message': '正文不能空着。'}, status_code=400)
        if not data['title']:
            data['title'] = _fallback_title(data['body'])
            data['title_auto'] = True

        affected = storage.update_record(user, rid, payload=data, title=data['title'])
        if not affected:
            return JSONResponse({'ok': False, 'message': '这条不属于当前账号。'}, status_code=403)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=500)
    return JSONResponse({'ok': True, 'item': _item(data, rid, row.get('created_at') or '')})


@router.delete('/prompt-library/api/items/{rid}')
def prompt_library_delete(rid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        row = storage.get_record(user, rid)
        if not row or row.get('tool') != TOOL:
            return JSONResponse({'ok': False, 'message': '找不到这条提示词。'}, status_code=404)
        affected = storage.delete_record(user, rid)
        if not affected:
            return JSONResponse({'ok': False, 'message': '这条不属于当前账号。'}, status_code=403)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=500)
    return JSONResponse({'ok': True})


# ---------------- AI 拆解 / 试跑 ----------------
@router.post('/prompt-library/api/items/{rid}/analyze')
async def prompt_library_analyze(rid: int, request: Request) -> JSONResponse:
    """让模型拆当前这一条；慢活儿丢线程池。失败只返回一句话，记录原样不动。"""
    user = _user(request)
    try:
        row = storage.get_record(user, rid)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    if not row or row.get('tool') != TOOL:
        return JSONResponse({'ok': False, 'message': '找不到这条提示词。'}, status_code=404)
    payload = row['payload'] if isinstance(row.get('payload'), dict) else {}
    data = _shape(payload)
    if not data['body']:
        return JSONResponse({'ok': False, 'message': '这条没有正文，拆不了。'}, status_code=400)
    if not _ai_ready():
        return JSONResponse({'ok': False, 'message': _ai_missing()})
    result = await run_in_threadpool(_do_analyze, data['body'], data['title'])
    if not result.get('ok'):
        return JSONResponse({'ok': False, 'message': result.get('message') or '没拆出来'})
    data = _merge_analysis(data, result['analysis'])
    try:
        affected = storage.update_record(user, rid, payload=data, title=data['title'])
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=500)
    if not affected:
        return JSONResponse({'ok': False, 'message': '这条不属于当前账号。'}, status_code=403)
    return JSONResponse({'ok': True, 'item': _item(data, rid, row.get('created_at') or '')})


@router.post('/prompt-library/api/items/{rid}/run')
async def prompt_library_run(rid: int, request: Request) -> JSONResponse:
    """试跑：把成品原样发给当前文本模型，结果只回给页面、不落库正文；logs 里记一条。"""
    payload = await _body(request)
    text = _multi(payload.get('text'), RUN_INPUT_MAX + 1)
    if not text:
        return JSONResponse({'ok': False, 'message': '先填好变量 / 有内容才能试跑。'}, status_code=400)
    if len(text) > RUN_INPUT_MAX:
        return JSONResponse({'ok': False, 'message': '试跑内容最多 %d 字，这条太长了，先精简一下。'
                                                      % RUN_INPUT_MAX}, status_code=400)
    user = _user(request)
    try:
        row = storage.get_record(user, rid)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    if not row or row.get('tool') != TOOL:
        return JSONResponse({'ok': False, 'message': '找不到这条提示词。'}, status_code=404)
    data = _shape(row['payload'] if isinstance(row.get('payload'), dict) else {})
    if data['cat'] == _RUN_SKIP_CAT:
        return JSONResponse({'ok': False, 'message': '图像 / 视频类提示词是给生成模型用的，文本模型试跑没有参考意义。'},
                            status_code=400)
    if not _ai_ready():
        return JSONResponse({'ok': False, 'message': _ai_missing()})
    result = await run_in_threadpool(_do_run, text)
    data['logs'] = _append_log(data['logs'], result.get('model') or '',
                               result.get('ms') or 0, bool(result.get('ok')))
    try:
        affected = storage.update_record(user, rid, payload=data, title=data['title'])
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=500)
    if not affected:
        return JSONResponse({'ok': False, 'message': '这条不属于当前账号。'}, status_code=403)
    item = _item(data, rid, row.get('created_at') or '')
    if not result.get('ok'):
        return JSONResponse({'ok': False, 'message': result.get('error') or '试跑没出结果', 'item': item})
    return JSONResponse({'ok': True, 'output': result['output'], 'model': result.get('model') or '',
                         'ms': result.get('ms') or 0, 'item': item})


if __name__ == '__main__':
    import uvicorn
    from fastapi import FastAPI
    _app = FastAPI(title='提示词库', version='1.0.0')
    _app.include_router(router)
    uvicorn.run(_app, host='127.0.0.1', port=8032)
