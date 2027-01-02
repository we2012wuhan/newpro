# -*- coding: utf-8 -*-
"""
智能写作（服务端 Markdown 文档 + 选区 AI 改写）
===============================================
页面是独立页 /smart-writing（入口在 /notes 的「智能写作」按钮），接口都在 /article/api/docs/*。

和「写作」页签的区别
--------------------
「写作」是主题 -> 大纲 -> 整篇生成；这里是用户自己维护的 Markdown 文档，
自动保存到服务端。AI 只做「选中一段 -> 给出替换建议 -> 用户确认才写回」，
不会在用户打字时偷偷改稿，避免误改和不可预期的费用。

边界
----
- 不改正文的版本号由客户端带上来（rev），服务端命中才写入；冲突返回 409。
- 模型输出只保留用户需要的替换文字；不去 Markdown 标记，也不渲染 HTML。
- 文档内容按账号隔离，单账号最多 MAX_DOCS 份；正文和选中文字会上传第三方。
"""
from __future__ import annotations

import hashlib
import re
import shutil
import threading
import time
import uuid
from collections import deque
from pathlib import Path

import requests
from fastapi import APIRouter, File, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from starlette.concurrency import run_in_threadpool

from . import model_config
from . import storage

router = APIRouter()

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'smart-writing.html'

MAX_DOCS = 100
TITLE_MAX = 120
CONTENT_MAX = 200_000
SELECTION_MAX = 1600
CONTEXT_MAX = 400
INSTRUCTION_MAX = 200
REPLACEMENT_MAX = 6000
REFINE_LIMIT = 12              # 每用户每分钟最多改写几次
LLM_TIMEOUT = (10, 180)
DOC_ID_RE = re.compile(r'^[0-9a-f]{32}$')
IMAGE_NAME_RE = re.compile(r'^[0-9a-f]{32}\.(?:jpg|png|gif|webp)$')
IMAGE_MAX_BYTES = 10 * 1024 * 1024
IMAGE_DOC_MAX = 100
IMAGE_DOC_TOTAL_BYTES = 200 * 1024 * 1024
IMAGE_CHUNK = 64 * 1024
IMAGE_MIME = {
    '.jpg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
}

ACTIONS = {
    'polish': ('润色', '保持原意、事实和 Markdown 结构不变，让表达更准确、顺畅、有节奏；'
                       '不添加新信息，长度和原文接近。'),
    'rewrite': ('改写', '换一种表达方式重写，保留原意、事实和 Markdown 结构；'
                        '语气自然，避免照抄原句。'),
    'expand': ('扩写', '在保持原意和 Markdown 结构的前提下写得更充分：'
                       '补充解释、具体场景或自然过渡，长度约为原文的 1.5～2 倍；'
                       '不编造无法核实的数字、人名、时间或研究结论。'),
    'shorten': ('缩写', '保留核心意思、事实和 Markdown 结构，删掉重复和枝节，'
                        '长度约为原文的 50%～70%。'),
    'custom': ('自定义', ''),
}

SYSTEM_PROMPT = (
    '你是一位严谨的中文写作编辑。你只输出改写后的正文，不要解释，不要加代码块围栏，'
    '不要重复原文。必须保留 Markdown 语法（标题、列表、引用、加粗、链接、代码等），'
    '不编造无法核实的事实、数字、人名、时间或研究结论。'
)

_REFINE_LOCK = threading.Lock()
_REFINE_HITS = {}


class EditorError(RuntimeError):
    """能直接展示给用户的一句话错误。"""


class UploadError(EditorError):
    """带 HTTP 状态码的图片上传错误。"""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _user(request: Request) -> str:
    return getattr(request.state, 'user', '') or ''


def _images_root() -> Path:
    return storage.db_path().parent / 'article_images'


def _user_key(user: str) -> str:
    return hashlib.sha256(('article-docs:' + str(user)).encode('utf-8')).hexdigest()[:20]


def _doc_image_dir(user: str, doc_id: str) -> Path:
    return _images_root() / _user_key(user) / doc_id


def _sniff_image(head: bytes):
    if head.startswith(b'\xff\xd8\xff'):
        return '.jpg'
    if head.startswith(b'\x89PNG\r\n\x1a\n'):
        return '.png'
    if head.startswith(b'GIF87a') or head.startswith(b'GIF89a'):
        return '.gif'
    if len(head) >= 12 and head[:4] == b'RIFF' and head[8:12] == b'WEBP':
        return '.webp'
    return None


def _image_usage(folder: Path) -> tuple:
    count = total = 0
    if folder.is_dir():
        for entry in folder.iterdir():
            if not entry.is_file() or entry.name.endswith('.part'):
                continue
            try:
                total += entry.stat().st_size
            except OSError:
                continue
            count += 1
    return count, total


def _remove_doc_images(user: str, doc_id: str) -> None:
    shutil.rmtree(_doc_image_dir(user, doc_id), ignore_errors=True)


def _control_free(value) -> str:
    return re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', str(value or ''))


def _title(value) -> str:
    return re.sub(r'\s+', ' ', _control_free(value)).strip()[:TITLE_MAX]


def _content(value) -> str:
    text = _control_free(value).replace('\r\n', '\n').replace('\r', '\n')
    if len(text) > CONTENT_MAX:
        raise ValueError('文档太长了（最多 %d 字），请拆成几篇。' % CONTENT_MAX)
    return text


def _doc_out(row: dict) -> dict:
    return {
        'id': row.get('id', ''),
        'title': row.get('title', ''),
        'content': row.get('content', ''),
        'rev': int(row.get('rev') or 1),
        'created_at': row.get('created_at', ''),
        'updated_at': row.get('updated_at', ''),
    }


async def _json_body(request: Request) -> dict:
    try:
        body = await request.json()
    except Exception:
        return {}
    return body if isinstance(body, dict) else {}


def _error(message: str, status: int = 400, **extra) -> JSONResponse:
    data = {'ok': False, 'message': message}
    data.update(extra)
    return JSONResponse(data, status_code=status)


def _refine_allowed(user: str) -> bool:
    now = time.time()
    with _REFINE_LOCK:
        hits = _REFINE_HITS.setdefault(user, deque())
        while hits and now - hits[0] > 60:
            hits.popleft()
        if len(hits) >= REFINE_LIMIT:
            return False
        hits.append(now)
        return True


def _provider_error(resp) -> EditorError:
    status = getattr(resp, 'status_code', 0)
    detail = ''
    try:
        payload = resp.json()
    except ValueError:
        payload = {}
    if isinstance(payload, dict):
        error = payload.get('error')
        if isinstance(error, dict):
            detail = error.get('message') or error.get('code') or ''
        elif error:
            detail = str(error)
        detail = detail or payload.get('message') or payload.get('msg') or ''
    detail = re.sub(r'\s+', ' ', detail or getattr(resp, 'text', '') or
                    '服务商没有返回具体原因').strip()[:300]
    if status in (401, 403):
        return EditorError('文本模型鉴权失败（HTTP %d），检查服务端的模型 Key。%s'
                           % (status, detail))
    if status == 429:
        return EditorError('文本模型限流或额度不足（HTTP 429）：%s' % detail)
    return EditorError('文本模型返回异常（HTTP %d）：%s' % (status, detail))


def _chat(messages: list, temperature: float, max_tokens: int) -> str:
    key = model_config.llm_key()
    if not key:
        raise EditorError(model_config.llm_missing_hint())
    body = {
        'model': model_config.llm_model(),
        'messages': messages,
        'temperature': temperature,
        'max_tokens': max_tokens,
    }
    if model_config.llm_provider() == 'deepseek':
        body['thinking'] = {'type': 'disabled'}
    try:
        resp = requests.post(
            model_config.llm_endpoint(),
            json=model_config.llm_body(body),
            headers={'Authorization': 'Bearer ' + key,
                     'Content-Type': 'application/json'},
            timeout=LLM_TIMEOUT,
        )
    except requests.exceptions.Timeout as exc:
        raise EditorError('改写超时，请稍后重试') from exc
    except requests.exceptions.RequestException as exc:
        raise EditorError('连不上文本模型：%s' % re.sub(r'\s+', ' ', str(exc))[:200]) from exc
    if resp.status_code >= 400:
        raise _provider_error(resp)
    try:
        payload = resp.json()
    except ValueError as exc:
        raise EditorError('文本模型返回的不是 JSON，请重试') from exc
    try:
        content = payload['choices'][0]['message']['content']
    except (KeyError, IndexError, TypeError):
        content = ''
    if isinstance(content, list):
        content = ''.join(
            str(part.get('text') or '') if isinstance(part, dict) else str(part)
            for part in content)
    return str(content or '')


def _clean_replacement(raw: str) -> tuple:
    """保留 Markdown；只去掉模型偶尔包在外面的代码围栏。"""
    text = _control_free(raw).replace('\r\n', '\n').replace('\r', '\n').strip()
    fence = re.match(r'^```[a-zA-Z0-9_-]*\s*\n?(.*?)\n?```\s*$', text, re.S)
    if fence:
        text = fence.group(1).strip()
    if not text:
        raise EditorError('模型没有返回内容，请重试')
    truncated = len(text) > REPLACEMENT_MAX
    if truncated:
        text = text[:REPLACEMENT_MAX].rstrip()
    return text, truncated


def _refine_messages(action: str, selected: str, instruction: str,
                     before: str, after: str) -> list:
    label, hint = ACTIONS[action]
    blocks = []
    if before.strip():
        blocks.append('【前文，仅供理解，不要改写】\n' + before)
    blocks.append('【选中文字，需要改写】\n' + selected)
    if after.strip():
        blocks.append('【后文，仅供理解，不要改写】\n' + after)
    if action == 'custom':
        blocks.append('【改写要求】\n' + instruction)
    else:
        blocks.append('【改写要求】\n%s：%s' % (label, hint))
    blocks.append('输出要求：只输出替换「选中文字」的完整内容；保持原有 Markdown 结构和'
                  '事实；不要添加解释、标题或前后缀。')
    return [
        {'role': 'system', 'content': SYSTEM_PROMPT},
        {'role': 'user', 'content': '\n\n'.join(blocks)},
    ]


def _max_tokens(action: str, selected: str) -> int:
    factor = 2 if action in ('polish', 'rewrite', 'shorten') else 3
    return min(REPLACEMENT_MAX, max(600, len(selected) * factor + 600))


def _llm_refine(action: str, selected: str, instruction: str,
                before: str, after: str) -> tuple:
    messages = _refine_messages(action, selected, instruction, before, after)
    raw = _chat(messages, temperature=0.35,
                max_tokens=_max_tokens(action, selected))
    return _clean_replacement(raw)


# ---------------- 页面 ----------------
@router.get('/smart-writing', response_class=HTMLResponse)
def smart_writing_page() -> HTMLResponse:
    """智能写作独立页；模板丢了也不白屏，给一句人话。"""
    if _TEMPLATE_FILE.exists():
        return HTMLResponse(_TEMPLATE_FILE.read_text(encoding='utf-8'))
    return HTMLResponse(
        '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
        '<body style="font-family:system-ui;padding:24px">'
        '<h2>模板文件缺失</h2><p>请确认 templates/smart-writing.html 存在。</p>'
        '</body></html>')


# ---------------------------------------------------------------
# 接口
# ---------------------------------------------------------------
@router.get('/article/api/docs')
async def list_docs(request: Request):
    user = _user(request)
    if not user:
        return _error('请先登录', 401)
    try:
        items, count = await run_in_threadpool(
            lambda: (storage.article_doc_list(user, MAX_DOCS),
                     storage.article_doc_count(user)))
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'items': items, 'count': count,
                         'limit': MAX_DOCS, 'imageMaxBytes': IMAGE_MAX_BYTES,
                         'imageLimit': IMAGE_DOC_MAX})


@router.post('/article/api/docs')
async def create_doc(request: Request):
    user = _user(request)
    if not user:
        return _error('请先登录', 401)
    body = await _json_body(request)
    try:
        title = _title(body.get('title')) or '未命名文档'
        content = _content(body.get('content'))
    except ValueError as exc:
        return _error(str(exc), 400)
    try:
        if await run_in_threadpool(storage.article_doc_count, user) >= MAX_DOCS:
            return _error('文档数量到上限了（最多 %d 份），先删掉一些再新建。' % MAX_DOCS,
                          409)
        row = await run_in_threadpool(storage.article_doc_add, user, title, content)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': _doc_out(row)})


@router.get('/article/api/docs/{doc_id}')
async def get_doc(doc_id: str, request: Request):
    user = _user(request)
    if not user:
        return _error('请先登录', 401)
    if not DOC_ID_RE.match(str(doc_id or '')):
        return _error('文档不存在或已删除', 404)
    try:
        row = await run_in_threadpool(storage.article_doc_get, user, doc_id)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not row:
        return _error('文档不存在或已删除', 404)
    return JSONResponse({'ok': True, 'item': _doc_out(row)})


@router.patch('/article/api/docs/{doc_id}')
async def update_doc(doc_id: str, request: Request):
    user = _user(request)
    if not user:
        return _error('请先登录', 401)
    if not DOC_ID_RE.match(str(doc_id or '')):
        return _error('文档不存在或已删除', 404)
    body = await _json_body(request)
    rev = body.get('rev')
    if isinstance(rev, bool) or not isinstance(rev, int) or rev < 1:
        return _error('缺少版本号，请刷新页面后再保存', 400)
    changes = {}
    try:
        if 'title' in body:
            changes['title'] = _title(body.get('title'))
        if 'content' in body:
            changes['content'] = _content(body.get('content'))
    except ValueError as exc:
        return _error(str(exc), 400)
    if not changes:
        return _error('没有需要保存的内容', 400)
    try:
        row = await run_in_threadpool(
            storage.article_doc_update, user, doc_id, changes, rev)
        if row is None:
            current = await run_in_threadpool(storage.article_doc_get, user, doc_id)
            if not current:
                return _error('文档不存在或已删除', 404)
            return _error('这份文档在别处被修改过，请选择覆盖或加载最新版', 409,
                          conflict=True, item=_doc_out(current))
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': _doc_out(row)})


@router.delete('/article/api/docs/{doc_id}')
async def delete_doc(doc_id: str, request: Request):
    user = _user(request)
    if not user:
        return _error('请先登录', 401)
    if not DOC_ID_RE.match(str(doc_id or '')):
        return _error('文档不存在或已删除', 404)
    try:
        removed = await run_in_threadpool(storage.article_doc_delete, user, doc_id)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not removed:
        return _error('文档不存在或已删除', 404)
    try:
        await run_in_threadpool(_remove_doc_images, user, doc_id)
    except OSError:
        pass
    return JSONResponse({'ok': True})


@router.post('/article/api/docs/{doc_id}/images')
async def upload_doc_image(doc_id: str, request: Request, file: UploadFile = File(...)):
    user = _user(request)
    if not user:
        return _error('请先登录', 401)
    if not DOC_ID_RE.match(str(doc_id or '')):
        return _error('文档不存在或已删除', 404)
    try:
        doc = await run_in_threadpool(storage.article_doc_get, user, doc_id)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not doc:
        return _error('文档不存在或已删除', 404)

    folder = _doc_image_dir(user, doc_id)
    try:
        head = await file.read(32)
        if not head:
            raise UploadError('图片是空文件')
        extension = _sniff_image(head)
        if not extension:
            raise UploadError('只支持 JPEG / PNG / WebP / GIF 图片')
        await file.seek(0)
        folder.mkdir(parents=True, exist_ok=True)
        existing, used = await run_in_threadpool(_image_usage, folder)
        if existing >= IMAGE_DOC_MAX:
            raise UploadError('这篇文档的图片到上限了（最多 %d 张）' % IMAGE_DOC_MAX, 409)
        name = uuid.uuid4().hex + extension
        target = folder / name
        part = folder / (name + '.part')
        size = 0
        try:
            with part.open('wb') as output:
                while True:
                    chunk = await file.read(IMAGE_CHUNK)
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > IMAGE_MAX_BYTES:
                        raise UploadError(
                            '单张图片不能超过 %dMB'
                            % (IMAGE_MAX_BYTES // (1024 * 1024)), 413)
                    if used + size > IMAGE_DOC_TOTAL_BYTES:
                        raise UploadError('这篇文档的图片空间不够了', 413)
                    await run_in_threadpool(output.write, chunk)
            if size <= 0:
                raise UploadError('图片是空文件')
            part.replace(target)
        except Exception:
            part.unlink(missing_ok=True)
            target.unlink(missing_ok=True)
            raise
    except UploadError as exc:
        return _error(str(exc), exc.status)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    finally:
        try:
            await file.close()
        except Exception:
            pass

    url = '/article/api/docs/%s/images/%s' % (doc_id, name)
    return JSONResponse({'ok': True, 'item': {
        'url': url,
        'markdown': '![图片](%s)' % url,
        'mime': IMAGE_MIME[extension],
        'bytes': size,
    }})


@router.get('/article/api/docs/{doc_id}/images/{name}')
async def get_doc_image(doc_id: str, name: str, request: Request):
    user = _user(request)
    if not user:
        return _error('请先登录', 401)
    if not DOC_ID_RE.match(str(doc_id or '')) or not IMAGE_NAME_RE.match(str(name or '')):
        return _error('图片不存在', 404)
    try:
        doc = await run_in_threadpool(storage.article_doc_get, user, doc_id)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not doc:
        return _error('图片不存在', 404)
    path = _doc_image_dir(user, doc_id) / name
    if not path.is_file():
        return _error('图片不存在', 404)
    extension = Path(name).suffix.lower()
    return FileResponse(
        path, media_type=IMAGE_MIME.get(extension, 'application/octet-stream'),
        headers={'Cache-Control': 'private, max-age=3600',
                 'X-Content-Type-Options': 'nosniff'})


@router.post('/article/api/docs/{doc_id}/refine')
async def refine_doc(doc_id: str, request: Request):
    user = _user(request)
    if not user:
        return _error('请先登录', 401)
    if not DOC_ID_RE.match(str(doc_id or '')):
        return _error('文档不存在或已删除', 404)
    body = await _json_body(request)
    action = str(body.get('action') or '').strip()
    if action not in ACTIONS:
        return _error('不支持的改写方式', 400)
    selected = _control_free(body.get('text'))
    if not selected.strip():
        return _error('请先选中一段有内容的文字', 400)
    if len(selected) > SELECTION_MAX:
        return _error('选中的文字太长（最多 %d 字），请缩小范围' % SELECTION_MAX, 400)
    instruction = _control_free(body.get('instruction')).strip()
    if action == 'custom':
        if not instruction:
            return _error('请写一句改写要求', 400)
        instruction = instruction[:INSTRUCTION_MAX]
    before = _control_free(body.get('before'))[-CONTEXT_MAX:]
    after = _control_free(body.get('after'))[:CONTEXT_MAX]
    if not model_config.llm_ready():
        return _error(model_config.llm_missing_hint(), 503)
    try:
        doc = await run_in_threadpool(storage.article_doc_get, user, doc_id)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    if not doc:
        return _error('文档不存在或已删除', 404)
    if not _refine_allowed(user):
        return _error('AI 改写有点频繁，等一分钟再试（每分钟最多 %d 次）' % REFINE_LIMIT,
                      429)
    try:
        text, truncated = await run_in_threadpool(
            _llm_refine, action, selected, instruction, before, after)
    except EditorError as exc:
        return _error(str(exc), 502)
    return JSONResponse({
        'ok': True,
        'action': action,
        'actionLabel': ACTIONS[action][0],
        'selection': selected,
        'text': text,
        'truncated': truncated,
        'limit': REPLACEMENT_MAX,
    })
