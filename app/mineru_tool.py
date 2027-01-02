# -*- coding: utf-8 -*-
# MinerU 文档解析：上传文档 -> 服务端代理调用 MinerU API（轻量 Agent API / 精准解析 v4 API）
# -> 轮询任务状态 -> 取回 Markdown 结果。
# Token 只放在服务端环境变量 MINERU_API_KEY 里，不下发浏览器；页面不写 SQLite。
import os
import re
import tempfile
import zipfile
from pathlib import Path

import requests
from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse

router = APIRouter()

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'mineru-tool.html'

ENV_KEY = 'MINERU_API_KEY'
ENV_BASE = 'MINERU_BASE_URL'
DEFAULT_BASE = 'https://mineru.net'

AGENT_MAX_MB = 10
AGENT_MAX_PAGES = 20
STANDARD_MAX_MB = 200
STANDARD_MAX_PAGES = 200
MD_MAX_BYTES = 30 * 1024 * 1024

_AGENT_EXTS = ('.pdf', '.png', '.jpg', '.jpeg', '.jp2', '.webp', '.gif', '.bmp',
               '.docx', '.pptx', '.xlsx')
_STANDARD_EXTS = ('.pdf', '.png', '.jpg', '.jpeg', '.jp2', '.webp', '.gif', '.bmp',
                  '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.html', '.htm')

LANGUAGES = [
    {'value': 'ch', 'label': '中英文（默认）'},
    {'value': 'ch_server', 'label': '中英文 + 日文'},
    {'value': 'en', 'label': '英文'},
    {'value': 'japan', 'label': '日文'},
    {'value': 'korean', 'label': '韩文'},
    {'value': 'chinese_cht', 'label': '繁体中文'},
    {'value': 'latin', 'label': '拉丁文'},
    {'value': 'arabic', 'label': '阿拉伯文'},
    {'value': 'cyrillic', 'label': '西里尔文'},
    {'value': 'east_slavic', 'label': '东斯拉夫文'},
    {'value': 'devanagari', 'label': '天城文（印地语等）'},
    {'value': 'th', 'label': '泰文'},
    {'value': 'el', 'label': '希腊文'},
    {'value': 'ta', 'label': '泰米尔文'},
    {'value': 'te', 'label': '泰卢固文'},
    {'value': 'ka', 'label': '卡纳达文'},
]
_LANG_VALUES = {item['value'] for item in LANGUAGES}

MODELS = [
    {'value': 'vlm', 'label': 'vlm（推荐，精度更高）'},
    {'value': 'pipeline', 'label': 'pipeline（通用，速度快）'},
]
_MODEL_VALUES = {'pipeline', 'vlm', 'MinerU-HTML'}

_STATE_LABELS = {
    'waiting-file': '等待文件上传',
    'uploading': '文件上传中',
    'pending': '排队中',
    'running': '解析中',
    'converting': '格式转换中',
    'done': '解析完成',
    'failed': '解析失败',
}

_CODE_HINTS = {
    'A0202': 'MinerU Token 无效，请检查服务端 MINERU_API_KEY',
    'A0211': 'MinerU Token 已过期，请到 MinerU API 管理页重新生成并更新 MINERU_API_KEY',
    '-500': '请求参数有误，请检查提交的参数',
    '-10001': 'MinerU 服务异常，请稍后再试',
    '-10002': '请求参数有误，请检查提交的参数',
    '-60001': '生成上传地址失败，请稍后再试',
    '-60002': '文件格式不支持，请检查文件后缀名',
    '-60003': '文件读取失败，请检查文件是否损坏',
    '-60004': '文件是空的，请换一个有效文件',
    '-60005': '文件大小超出限制（最大 200 MB）',
    '-60006': '文件页数超出限制（最大 200 页），请拆分后重试',
    '-60007': 'MinerU 模型服务暂时不可用，请稍后再试',
    '-60008': '读取文件超时，请稍后再试',
    '-60009': '任务提交队列已满，请稍后再试',
    '-60010': '解析失败，请稍后再试',
    '-60011': '没有找到已上传的文件，请重新提交',
    '-60012': '找不到这个解析任务',
    '-60013': '没有权限访问这个解析任务',
    '-60014': '运行中的任务不能删除',
    '-60015': '文件转换失败，请稍后再试',
    '-60016': '文件转换失败，请稍后再试',
    '-60017': '重试次数达到上限，请稍后再试',
    '-60018': '今日解析任务数量已达 MinerU 账号上限，请明天再试',
    '-60019': 'HTML 文件解析额度不足',
    '-60020': '文件拆分失败，请检查文件后重试',
    '-60021': '读取文件页数失败，请检查文件后重试',
    '-60022': '网页读取失败，请检查链接',
    '-30001': '文件超过轻量接口 10 MB 限制，请压缩文件或改用精准解析',
    '-30002': '文件类型不支持，请换一种格式',
    '-30003': '文件页数超过轻量接口限制（最多 20 页），请拆分或改用精准解析',
    '-30004': '请求参数有误，请检查后重试',
}


class MineruError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.message = message
        self.status = status


def _err(exc):
    return JSONResponse(status_code=exc.status,
                        content={'ok': False, 'message': exc.message})


def mineru_key():
    return os.environ.get(ENV_KEY, '').strip()


def mineru_base():
    return (os.environ.get(ENV_BASE, '').strip() or DEFAULT_BASE).rstrip('/')


def _max_standard_mb():
    raw = os.environ.get('MINERU_MAX_MB', '').strip()
    try:
        value = int(float(raw)) if raw else STANDARD_MAX_MB
    except ValueError:
        value = STANDARD_MAX_MB
    return max(1, min(value, 200))


def _zip_max_mb():
    raw = os.environ.get('MINERU_ZIP_MAX_MB', '').strip()
    try:
        value = int(float(raw)) if raw else 200
    except ValueError:
        value = 200
    return max(1, min(value, 500))


def _describe_code(code, msg=''):
    key = '' if code is None else str(code).strip()
    msg = str(msg or '').strip()
    hint = _CODE_HINTS.get(key) or msg or 'MinerU 接口返回错误'
    if msg and msg != hint:
        text = '%s（%s' % (hint, msg[:160])
        if key:
            text += '，错误码 %s' % key
        return text + '）'
    if key and key not in ('0', '200'):
        return '%s（错误码 %s）' % (hint, key)
    return hint


def _json_or_error(resp, context):
    status = getattr(resp, 'status_code', 0)
    if status == 429:
        raise MineruError('请求太频繁：MinerU 轻量接口按 IP 限频，请稍等一会儿再试（HTTP 429）', 429)
    try:
        data = resp.json()
    except ValueError:
        raise MineruError('%s失败（HTTP %s）' % (context, status), 502)
    if not isinstance(data, dict):
        raise MineruError('%s返回格式异常（HTTP %s）' % (context, status), 502)
    code = data.get('code')
    ok_code = code in (None, '', 0, '0', 200, '200')
    if status >= 400 or not ok_code:
        msg = data.get('msg') or data.get('message') or data.get('err_msg') or ''
        err_code = code if code not in (None, '') else status
        if status == 429:
            raise MineruError('请求太频繁，请稍后再试（HTTP 429）', 429)
        raise MineruError(_describe_code(err_code, msg), 502)
    return data


def _api(method, path, token_required, json_body=None, timeout=(10, 30), context='请求 MinerU 接口'):
    url = mineru_base() + path
    headers = {'Accept': 'application/json'}
    if token_required:
        key = mineru_key()
        if not key:
            raise MineruError('服务端没有配置 MINERU_API_KEY，精准解析暂不可用；'
                              '请在 .env 里填写后重启服务', 503)
        headers['Authorization'] = 'Bearer ' + key
    try:
        if method == 'POST':
            resp = requests.post(url, headers=headers, json=json_body, timeout=timeout)
        else:
            resp = requests.get(url, headers=headers, timeout=timeout)
    except requests.exceptions.Timeout:
        raise MineruError('连接 MinerU 超时，请稍后再试', 504)
    except requests.exceptions.RequestException:
        raise MineruError('连接 MinerU 失败，请检查服务器网络后重试', 502)
    return _json_or_error(resp, context)


def _put_upload(file_url, stream, size):
    if not file_url:
        raise MineruError('MinerU 没有返回文件上传地址', 502)
    # 签名上传地址要求 PUT 时不要带 Content-Type，否则 OSS 会报签名不匹配。
    headers = {'Content-Length': str(size)}
    try:
        stream.seek(0)
    except Exception:
        pass
    try:
        resp = requests.put(file_url, data=stream, headers=headers, timeout=(10, 300))
    except requests.exceptions.Timeout:
        raise MineruError('上传文件到 MinerU 超时，请稍后重试', 504)
    except requests.exceptions.RequestException:
        raise MineruError('上传文件到 MinerU 失败，请检查服务器网络后重试', 502)
    if resp.status_code not in (200, 201, 204):
        raise MineruError('上传文件到 MinerU 失败（HTTP %s）' % resp.status_code, 502)


def _clean_filename(name):
    base = str(name or '').replace('\\', '/').split('/')[-1].strip()
    base = re.sub(r'[\x00-\x1f/\\]', '', base)
    if len(base) > 180:
        suffix = Path(base).suffix[:16]
        base = base[:180 - len(suffix)] + suffix
    return base


def _parse_page_range(mode, raw):
    text = str(raw or '').strip()
    if not text:
        return ''
    if len(text) > 80:
        raise MineruError('页码范围太长（最多 80 个字符）', 400)
    if mode == 'agent':
        if not re.match(r'^\d{1,4}(?:-\d{1,4})?$', text):
            raise MineruError('轻量解析的页码范围只支持「起始页-结束页」或单个页码，'
                              '例如 1-10 或 5（不支持逗号分隔）', 400)
        return text
    token = r'\d{1,4}(?:--?\d{1,4})?'
    if not re.match(r'^%s(?:,%s)*$' % (token, token), text) or text.count(',') > 49:
        raise MineruError('页码范围格式不对，例如 1-20、2,4-6、2--2（留空表示全部）', 400)
    return text


def _job_id_ok(job_id):
    return bool(re.match(r'^[A-Za-z0-9_-]{4,80}$', str(job_id or '')))


def _normalize_state(state):
    return str(state or '').strip().lower() or 'pending'


def _query_job(kind, job_id):
    if kind == 'agent':
        data = _api('GET', '/api/v1/agent/parse/' + job_id, False, context='查询解析进度')
        d = data.get('data') or {}
        state = _normalize_state(d.get('state'))
        err = ''
        if state == 'failed':
            err = _describe_code(d.get('err_code', ''), d.get('err_msg') or '')
        return {
            'state': state,
            'label': _STATE_LABELS.get(state, state or '处理中'),
            'progress': None,
            'error': err,
            'markdownUrl': str(d.get('markdown_url') or '').strip(),
            'zipUrl': '',
        }
    if kind == 'batch':
        data = _api('GET', '/api/v4/extract-results/batch/' + job_id, True,
                    context='查询解析进度')
        d = data.get('data') or {}
        items = d.get('extract_result') or []
        item = items[0] if items and isinstance(items[0], dict) else {}
        state = _normalize_state(item.get('state'))
        prog = item.get('extract_progress') or {}
        progress = None
        if isinstance(prog, dict) and prog.get('total_pages'):
            try:
                progress = {
                    'extracted': int(prog.get('extracted_pages') or 0),
                    'total': int(prog.get('total_pages') or 0),
                }
            except (TypeError, ValueError):
                progress = None
        err = ''
        if state == 'failed':
            err = str(item.get('err_msg') or '').strip() or '解析失败'
        return {
            'state': state,
            'label': _STATE_LABELS.get(state, state or '处理中'),
            'progress': progress,
            'error': err,
            'markdownUrl': '',
            'zipUrl': str(item.get('full_zip_url') or '').strip(),
        }
    raise MineruError('任务类型不正确', 400)


def _fetch_text(url, label):
    try:
        resp = requests.get(url, timeout=(10, 120), stream=True)
    except requests.exceptions.Timeout:
        raise MineruError('下载%s超时，请稍后重试' % label, 504)
    except requests.exceptions.RequestException:
        raise MineruError('下载%s失败，请检查服务器网络后重试' % label, 502)
    try:
        if resp.status_code != 200:
            raise MineruError('下载%s失败（HTTP %s）' % (label, resp.status_code), 502)
        buf = bytearray()
        for chunk in resp.iter_content(65536):
            if not chunk:
                continue
            buf.extend(chunk)
            if len(buf) > MD_MAX_BYTES:
                raise MineruError('%s文件过大（超过 %d MB），无法在页面预览'
                                  % (label, MD_MAX_BYTES // (1024 * 1024)), 413)
        return bytes(buf).decode('utf-8-sig', errors='replace')
    finally:
        try:
            resp.close()
        except Exception:
            pass


class _SeekableReader:
    """给 zipfile 用的最小读取适配器（部分 Python 版本的 SpooledTemporaryFile 没有 seekable 方法）。"""

    def __init__(self, fp):
        self._fp = fp

    def read(self, n=-1):
        return self._fp.read(n)

    def seek(self, offset, whence=0):
        return self._fp.seek(offset, whence)

    def tell(self):
        return self._fp.tell()

    def seekable(self):
        return True


def _fetch_zip_markdown(url):
    cap = _zip_max_mb() * 1024 * 1024
    tmp = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    try:
        try:
            resp = requests.get(url, timeout=(10, 180), stream=True)
        except requests.exceptions.Timeout:
            raise MineruError('下载解析结果超时，请稍后重试', 504)
        except requests.exceptions.RequestException:
            raise MineruError('下载解析结果失败，请检查服务器网络后重试', 502)
        try:
            if resp.status_code != 200:
                raise MineruError('下载解析结果失败（HTTP %s）' % resp.status_code, 502)
            total = 0
            for chunk in resp.iter_content(65536):
                if not chunk:
                    continue
                total += len(chunk)
                if total > cap:
                    raise MineruError('解析结果压缩包超过 %d MB 上限，无法在线解压预览'
                                      % _zip_max_mb(), 413)
                tmp.write(chunk)
        finally:
            try:
                resp.close()
            except Exception:
                pass
        tmp.seek(0)
        try:
            with zipfile.ZipFile(_SeekableReader(tmp)) as zf:
                names = [n for n in zf.namelist()
                         if not n.endswith('/') and n.rsplit('/', 1)[-1].lower() == 'full.md']
                if not names:
                    raise MineruError('解析结果压缩包里没有找到 full.md', 502)
                names.sort(key=lambda n: (n.count('/'), len(n)))
                info_item = zf.getinfo(names[0])
                if info_item.file_size > MD_MAX_BYTES:
                    raise MineruError('full.md 文件过大（超过 %d MB），无法在页面预览'
                                      % (MD_MAX_BYTES // (1024 * 1024)), 413)
                with zf.open(names[0]) as fh:
                    raw = fh.read(MD_MAX_BYTES + 1)
                if len(raw) > MD_MAX_BYTES:
                    raise MineruError('full.md 文件过大，无法在页面预览', 413)
                return raw.decode('utf-8-sig', errors='replace')
        except zipfile.BadZipFile:
            raise MineruError('解析结果压缩包损坏，无法读取', 502)
    finally:
        try:
            tmp.close()
        except Exception:
            pass


@router.get('/mineru', response_class=HTMLResponse)
def mineru_page():
    if _TEMPLATE_FILE.exists():
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    else:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body style="background:#0f172a;color:#fff;font-family:system-ui">'
                '<h2>模板文件缺失</h2>'
                '<p>请确认 templates/mineru-tool.html 存在。</p></body></html>')
    return HTMLResponse(html)


@router.get('/mineru/api/status')
def mineru_status():
    return {
        'ok': True,
        'tokenConfigured': bool(mineru_key()),
        'keyEnv': ENV_KEY,
        'baseUrl': mineru_base(),
        'limits': {
            'agentMb': AGENT_MAX_MB,
            'agentPages': AGENT_MAX_PAGES,
            'standardMb': _max_standard_mb(),
            'standardPages': STANDARD_MAX_PAGES,
        },
        'languages': LANGUAGES,
        'models': MODELS,
        'extensions': {
            'agent': list(_AGENT_EXTS),
            'standard': list(_STANDARD_EXTS),
        },
    }


@router.post('/mineru/api/tasks')
def create_task(
    mode: str = Form('agent'),
    file: UploadFile = File(...),
    model_version: str = Form('vlm'),
    language: str = Form('ch'),
    is_ocr: bool = Form(False),
    enable_formula: bool = Form(True),
    enable_table: bool = Form(True),
    page_range: str = Form(''),
):
    try:
        mode = str(mode or '').strip().lower()
        if mode not in ('agent', 'standard'):
            raise MineruError('解析模式不正确', 400)
        if mode == 'standard' and not mineru_key():
            raise MineruError('服务端没有配置 MINERU_API_KEY，精准解析暂不可用；'
                              '请在 .env 里填写后重启服务', 503)
        name = _clean_filename(file.filename)
        if not name:
            raise MineruError('没有收到文件名', 400)
        ext = Path(name).suffix.lower()
        allowed = _AGENT_EXTS if mode == 'agent' else _STANDARD_EXTS
        if ext not in allowed:
            raise MineruError('%s不支持这种文件类型（%s）；支持：%s'
                              % ('轻量解析' if mode == 'agent' else '精准解析',
                                 ext or '无后缀', '、'.join(allowed)), 400)
        lang = str(language or 'ch').strip()
        if lang not in _LANG_VALUES:
            raise MineruError('不支持的解析语言', 400)

        stream = file.file
        try:
            stream.seek(0, os.SEEK_END)
            size = stream.tell()
            stream.seek(0)
        except Exception:
            import io
            raw = stream.read()
            size = len(raw)
            stream = io.BytesIO(raw)
        if size <= 0:
            raise MineruError('文件是空的，请换一个有效文件', 400)
        limit_mb = AGENT_MAX_MB if mode == 'agent' else _max_standard_mb()
        if size > limit_mb * 1024 * 1024:
            raise MineruError('%s单个文件不能超过 %d MB（当前约 %.1f MB）'
                              % ('轻量解析' if mode == 'agent' else '精准解析',
                                 limit_mb, size / 1048576.0), 413)
        page_ranges = _parse_page_range(mode, page_range)

        if mode == 'agent':
            payload = {
                'file_name': name,
                'language': lang,
                'enable_table': bool(enable_table),
                'is_ocr': bool(is_ocr),
                'enable_formula': bool(enable_formula),
            }
            if page_ranges:
                payload['page_range'] = page_ranges
            data = _api('POST', '/api/v1/agent/parse/file', False, json_body=payload,
                        context='提交轻量解析任务')
            d = data.get('data') or {}
            task_id = str(d.get('task_id') or '').strip()
            file_url = str(d.get('file_url') or '').strip()
            if not task_id or not file_url:
                raise MineruError('MinerU 没有返回任务 ID 或上传地址', 502)
            _put_upload(file_url, stream, size)
            return {'ok': True, 'job': {
                'kind': 'agent', 'id': task_id, 'mode': 'agent',
                'fileName': name, 'model': 'agent', 'language': lang,
            }}

        model = str(model_version or 'vlm').strip()
        if model not in _MODEL_VALUES:
            raise MineruError('解析模型不正确', 400)
        if ext in ('.html', '.htm'):
            model = 'MinerU-HTML'
        elif model == 'MinerU-HTML':
            model = 'vlm'
        file_item = {'name': name, 'is_ocr': bool(is_ocr)}
        if page_ranges:
            file_item['page_ranges'] = page_ranges
        payload = {
            'files': [file_item],
            'model_version': model,
            'language': lang,
            'enable_formula': bool(enable_formula),
            'enable_table': bool(enable_table),
        }
        data = _api('POST', '/api/v4/file-urls/batch', True, json_body=payload,
                    context='提交精准解析任务')
        d = data.get('data') or {}
        batch_id = str(d.get('batch_id') or '').strip()
        urls = d.get('file_urls') or []
        file_url = str(urls[0] if urls else '').strip()
        if not batch_id or not file_url:
            raise MineruError('MinerU 没有返回批次 ID 或上传地址', 502)
        _put_upload(file_url, stream, size)
        return {'ok': True, 'job': {
            'kind': 'batch', 'id': batch_id, 'mode': 'standard',
            'fileName': name, 'model': model, 'language': lang,
        }}
    except MineruError as exc:
        return _err(exc)
    finally:
        try:
            file.file.close()
        except Exception:
            pass


@router.get('/mineru/api/tasks/{kind}/{job_id}')
def task_status(kind: str, job_id: str):
    try:
        if kind not in ('agent', 'batch'):
            raise MineruError('任务类型不正确', 400)
        if not _job_id_ok(job_id):
            raise MineruError('任务 ID 格式不正确', 400)
        info = _query_job(kind, job_id)
        return {
            'ok': True,
            'state': info['state'],
            'label': info['label'],
            'progress': info['progress'],
            'error': info['error'],
            'hasResult': info['state'] == 'done',
        }
    except MineruError as exc:
        return _err(exc)


@router.post('/mineru/api/tasks/{kind}/{job_id}/result')
def task_result(kind: str, job_id: str):
    try:
        if kind not in ('agent', 'batch'):
            raise MineruError('任务类型不正确', 400)
        if not _job_id_ok(job_id):
            raise MineruError('任务 ID 格式不正确', 400)
        info = _query_job(kind, job_id)
        if info['state'] != 'done':
            return JSONResponse(status_code=409, content={
                'ok': False,
                'message': '解析还没完成（当前：%s）' % info['label'],
            })
        if kind == 'agent':
            url = info['markdownUrl']
            if not url:
                raise MineruError('MinerU 没有返回 Markdown 下载地址', 502)
            markdown = _fetch_text(url, 'Markdown 结果')
            return {'ok': True, 'markdown': markdown, 'zipUrl': '', 'sourceUrl': url}
        url = info['zipUrl']
        if not url:
            raise MineruError('MinerU 没有返回结果压缩包地址', 502)
        markdown = _fetch_zip_markdown(url)
        return {'ok': True, 'markdown': markdown, 'zipUrl': url, 'sourceUrl': url}
    except MineruError as exc:
        return _err(exc)


if __name__ == '__main__':
    import uvicorn
    from fastapi import FastAPI
    _standalone = FastAPI(title='MinerU 文档解析',
                          description='上传文档，调用 MinerU API 解析成 Markdown',
                          version='1.0.0')
    _standalone.include_router(router)
    uvicorn.run(_standalone, host='127.0.0.1', port=8006)
