# -*- coding: utf-8 -*-
"""
影音库（AList / OpenList 播放网关 + 资源转存）
==============================================
把阿里云盘里的音乐和视频放到工具箱里播放；「资源搜索」页签还可以把
阿里云盘公开分享转存到当前账号的云盘目录里。

    浏览器 /media
      -> LoginGate 登录校验
      -> 本模块向内部 AList/OpenList 要目录和临时直链
      -> /media/stream 带 Range 转发，视频才能拖动进度条
      -> 收藏 / 断点续播只写本地 SQLite（media_state）
      -> 资源转存：临时挂载分享 -> OpenList 流式复制 -> 删除临时挂载

为什么用 AList/OpenList 而不是直接调阿里云盘 Open API：
阿里云盘的 refresh_token 获取和续期对个人用户不稳定，AList/OpenList 已经
把这些脏活封装好了；我们只把它当成一个内网文件网关，不开放公网端口。

配置（.env）：
    ALIST_URL=http://alist:5244     Docker 里用服务名；本地调试可用 127.0.0.1:5244
    ALIST_USERNAME=admin
    ALIST_PASSWORD=...              资源转存需要管理员账号
    ALIST_ROOT=/                    只暴露这个虚拟目录及其子目录
    ALIST_SHARE_REFRESH_TOKEN=...   阿里云盘旧版 refresh_token，用于临时挂载分享
    ALIST_RESOURCE_DIR=             资源默认保存目录（默认 ALIST_ROOT/资源搜索）

硬边界：
    1. 播放链路只发 /api/auth/login、/api/fs/list、/api/fs/get 和流式 GET；
    2. 资源转存只在用户主动提交后调用管理员接口：建一个临时 AliyundriveShare
       挂载、复制到 ALIST_ROOT 内的目录、复制结束立刻删掉临时挂载；
    3. 路径必须落在 ALIST_ROOT 下，`..` 等片段直接丢弃；
    4. 流式响应 64 KB 一片，不把整个视频读进内存；
    5. AList 密码 / refresh_token 只在服务端，页面和流地址都不暴露。
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import requests
from fastapi import APIRouter, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from starlette.background import BackgroundTask

from . import storage

router = APIRouter()
_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'media.html'

TOOL = 'media'
LIST_MAX = 500

# 能出现在影音库里的扩展名（全部小写）
AUDIO_EXT = {
    '.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.oga', '.opus', '.wma', '.ape', '.alac',
}
VIDEO_EXT = {
    '.mp4', '.m4v', '.webm', '.ogv', '.mov', '.mkv', '.avi', '.wmv', '.flv', '.ts',
    '.mts', '.m2ts', '.mpg', '.mpeg', '.rm', '.rmvb', '.3gp',
}
# 浏览器通常能直接解码的格式；其余的仍然列出来，但提示「浏览器可能不支持」
AUDIO_PLAYABLE = {'.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.oga', '.opus', '.webm'}
VIDEO_PLAYABLE = {'.mp4', '.m4v', '.webm', '.ogv', '.mov'}

MIME_FALLBACK = {
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
    '.flac': 'audio/flac', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.wma': 'audio/x-ms-wma',
    '.ape': 'audio/ape', '.alac': 'audio/mp4',
    '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm',
    '.ogv': 'video/ogg', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo', '.wmv': 'video/x-ms-wmv', '.flv': 'video/x-flv',
    '.ts': 'video/mp2t', '.mts': 'video/mp2t', '.m2ts': 'video/mp2t',
    '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg', '.3gp': 'video/3gpp',
}

_TOKEN_LOCK = threading.Lock()
_TOKEN = {'key': None, 'value': ''}
_LIST_CACHE = {}
_LIST_LOCK = threading.Lock()
_LIST_TTL = 12          # AList 自己也有缓存，这里只挡页面反复请求
_LIST_CACHE_MAX = 80

# 资源搜索 / 转存
RESOURCE_MAX_ACTIVE = 2
RESOURCE_TASK_LIMIT = 200
RESOURCE_STORAGE_PREFIX = '/_tb_res_'
RESOURCE_REMARK_PREFIX = 'tb-resource-save:'
RESOURCE_SITES = (
    {
        'id': 'alipansou',
        'name': '猫狸盘搜',
        'url': 'https://www.alipansou.com/',
        'search': '',
        'note': '阿里云盘资源搜索；打开后粘贴关键词',
    },
    {
        'id': 'pandashi',
        'name': '盘大师',
        'url': 'https://www.pandashi8.com/',
        'search': '',
        'note': '聚合搜索，支持阿里云盘；免费使用，打开后粘贴关键词',
    },
    {
        'id': 'pansou',
        'name': 'PanSou 盘搜',
        'url': 'https://so.252035.xyz/',
        'search': '',
        'note': '开源 PanSou 公共实例，聚合阿里云盘、夸克、百度等；打开后粘贴关键词',
    },
    {
        'id': 'pikasoo',
        'name': '皮卡搜索',
        'url': 'https://www.pikasoo.top/',
        'search': 'https://www.pikasoo.top/search/?pan=aliyundrive&q={kw}',
        'note': '聚合搜索，可限定阿里云盘；有广告，支持带关键词直接打开',
    },
    {
        'id': 'panhub',
        'name': 'PanHub',
        'url': 'https://panhub.shenzjd.com/',
        'search': 'https://panhub.shenzjd.com/?kw={kw}',
        'note': '多网盘聚合搜索，支持带关键词直接打开',
    },
    {
        'id': 'jujuso',
        'name': '优聚搜',
        'url': 'https://v4.jujuso.com/',
        'search': '',
        'note': '聚合搜索；打开后粘贴关键词',
    },
)
_STORAGES_LOCK = threading.Lock()
_STORAGES_CACHE = {'at': 0.0, 'items': []}
_STORAGES_TTL = 60
_WORKER_LOCK = threading.Lock()
_WORKER_STARTED = False


class MediaError(RuntimeError):
    """可以直接显示给用户的一句话错误。"""


def _env(name: str, default: str = '') -> str:
    return (os.environ.get(name) or '').strip() or default


def _alist_url() -> str:
    raw = _env('ALIST_URL', 'http://127.0.0.1:5244').rstrip('/')
    if not raw.startswith(('http://', 'https://')):
        raw = 'http://' + raw
    return raw


def _root() -> str:
    return _norm_path(_env('ALIST_ROOT', '/'))


def _norm_path(raw) -> str:
    """把路径规整成 AList 的绝对虚拟路径。

    只保留正常片段，`..` 和 `.` 直接丢掉 —— 与其尝试解析，不如让越界路径
    根本构造不出来。文件名里真带点号（如 a..b.mp3）不受影响。
    """
    text = str(raw or '/').replace('\\', '/')
    parts = [part for part in text.split('/') if part and part not in ('.', '..')]
    return '/' + '/'.join(parts)


def _safe_path(raw) -> str:
    path = _norm_path(raw)
    root = _root()
    if root != '/' and path != root and not path.startswith(root + '/'):
        raise MediaError('这个路径不在影音库范围内')
    return path


def _join(parent: str, name: str) -> str:
    parent = _norm_path(parent)
    name = str(name or '').replace('/', '').strip()
    if not name:
        return parent
    return parent + '/' + name if parent != '/' else '/' + name


def _ext(name: str) -> str:
    return Path(str(name or '')).suffix.lower()


def _kind_of(name: str) -> str:
    ext = _ext(name)
    if ext in AUDIO_EXT:
        return 'audio'
    if ext in VIDEO_EXT:
        return 'video'
    return ''


def _playable(name: str) -> bool:
    ext = _ext(name)
    return ext in AUDIO_PLAYABLE or ext in VIDEO_PLAYABLE


def _user(request: Request) -> str:
    return getattr(request.state, 'user', '') or ''


async def _body(request: Request) -> dict:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    return payload if isinstance(payload, dict) else {}


def _clean(value, limit: int) -> str:
    return ' '.join(str(value or '').split())[:limit]


# ---------------------------------------------------------------
# AList 客户端：登录一次，缓存 token；401 时强制重登一次
# ---------------------------------------------------------------
def _credentials():
    return (_alist_url(), _env('ALIST_USERNAME', 'admin'), _env('ALIST_PASSWORD'))


def _clear_token():
    with _TOKEN_LOCK:
        _TOKEN['key'] = None
        _TOKEN['value'] = ''


def _token(force: bool = False) -> str:
    base, username, password = _credentials()
    if not password:
        raise MediaError('还没有配置 ALIST_PASSWORD，影音库无法登录 AList。')
    key = (base, username, password)
    with _TOKEN_LOCK:
        if not force and _TOKEN['key'] == key and _TOKEN['value']:
            return _TOKEN['value']
        try:
            resp = requests.post(
                base + '/api/auth/login',
                json={'username': username, 'password': password},
                timeout=10,
            )
        except requests.RequestException:
            raise MediaError('连不上 AList，请检查 ALIST_URL 和容器状态。') from None
        try:
            data = resp.json()
        except ValueError:
            raise MediaError('AList 登录接口返回了非 JSON 内容。') from None
        if not isinstance(data, dict):
            raise MediaError('AList 登录接口返回格式不对。')
        if resp.status_code >= 400 or data.get('code') != 200:
            msg = str(data.get('message') or data.get('msg') or '账号或密码不正确')[:120]
            raise MediaError('AList 登录失败：%s' % msg)
        payload = data.get('data') if isinstance(data.get('data'), dict) else {}
        token = str(payload.get('token') or '')
        if not token:
            raise MediaError('AList 登录成功，但没有返回 token。')
        _TOKEN['key'] = key
        _TOKEN['value'] = token
        return token


def _request_data(method: str, path: str, payload: dict | None = None,
                  params: dict | None = None, timeout: int = 20):
    """调用 AList/OpenList 接口，返回 data 字段（可能是 dict、list 或 None）。

    失败时把 body 里的 data 挂到异常上：创建存储初始化失败时 OpenList 会
    返回 500，但 data.id 已经写进数据库，调用方需要拿到 id 去清理。
    """
    base = _alist_url()
    last_msg = ''
    for attempt in range(2):
        token = _token(force=attempt > 0)
        headers = {'Authorization': token}
        if payload is not None:
            headers['Content-Type'] = 'application/json'
        try:
            resp = requests.request(
                method, base + path, headers=headers,
                json=payload if payload is not None else None,
                params=params, timeout=timeout)
        except requests.RequestException:
            raise MediaError('连不上 AList，请检查 ALIST_URL 和容器状态。') from None
        try:
            body = resp.json()
        except ValueError:
            raise MediaError('AList 返回了非 JSON 内容，请检查 ALIST_URL 是否指向 AList。') from None
        if not isinstance(body, dict):
            raise MediaError('AList 返回格式不对。')
        code = body.get('code')
        if (resp.status_code in (401, 403) or code == 401) and attempt == 0:
            _clear_token()
            continue
        if resp.status_code >= 400 or code not in (200, None):
            last_msg = str(body.get('message') or body.get('msg') or '')[:200]
            error = MediaError(last_msg or 'AList 请求失败（HTTP %s）' % resp.status_code)
            try:
                error.data = body.get('data')
            except Exception:
                pass
            raise error
        return body.get('data')
    raise MediaError(last_msg or 'AList 登录已失效，请重试。')


def _request(path: str, payload: dict | None = None, timeout: int = 20) -> dict:
    """调用 AList 的 POST JSON 接口，返回 data 字段（非 dict 时退化为空）。"""
    data = _request_data('POST', path, payload=payload or {}, timeout=timeout)
    return data if isinstance(data, dict) else {}


def _list_dir(path: str, refresh: bool = False) -> list:
    """取目录内容（AList 原始条目），带 12 秒缓存。"""
    key = (_alist_url(), path)
    now = time.time()
    if not refresh:
        with _LIST_LOCK:
            hit = _LIST_CACHE.get(key)
        if hit and now - hit[0] < _LIST_TTL:
            return hit[1]
    data = _request('/api/fs/list', {
        'path': path, 'password': '', 'page': 1, 'per_page': 0, 'refresh': bool(refresh),
    })
    content = data.get('content')
    if content is None:
        content = []
    if not isinstance(content, list):
        raise MediaError('AList 返回的目录格式不对。')
    with _LIST_LOCK:
        if len(_LIST_CACHE) >= _LIST_CACHE_MAX:
            oldest = min(_LIST_CACHE.items(), key=lambda pair: pair[1][0])[0]
            _LIST_CACHE.pop(oldest, None)
        _LIST_CACHE[key] = (now, content)
    return content


def _clear_cache():
    with _LIST_LOCK:
        _LIST_CACHE.clear()


def _file_info(path: str) -> dict:
    data = _request('/api/fs/get', {'path': path, 'password': ''})
    if not data:
        raise MediaError('AList 没有返回这个文件的信息，可能已被移动或删除。')
    if data.get('is_dir'):
        raise MediaError('这是一个文件夹，不能直接播放。')
    return data


def _resolve_stream_url(raw: str) -> tuple[str, bool]:
    """把 AList 的 raw_url 修成容器里能访问的地址。

    返回 (url, 是否 AList 自身地址)。AList 在 Docker 里可能把 raw_url 写成
    http://127.0.0.1:5244/p/...，对 app 容器来说那是它自己，必须换回服务名。
    """
    raw = str(raw or '').strip()
    if not raw:
        raise MediaError('AList 没有返回播放地址，请检查存储是否开启 Web 代理。')
    base = _alist_url()
    parsed = urlparse(raw)
    if not parsed.scheme:
        if raw.startswith('/'):
            return base + raw, True
        return base + '/' + raw.lstrip('/'), True
    if parsed.path.startswith(('/p/', '/d/')):
        query = ('?' + parsed.query) if parsed.query else ''
        return base + parsed.path + query, True
    same_host = parsed.netloc == urlparse(base).netloc
    return raw, same_host


# ---------------------------------------------------------------
# 资源搜索 · OpenList 管理员接口
# ---------------------------------------------------------------
def _is_readonly_storage(row: dict) -> bool:
    driver = str(row.get('driver') or '')
    return 'share' in driver.lower() or driver in ('AliyundriveShare',)


def _normalize_storage(row: dict) -> dict:
    return {
        'id': int(row.get('id') or 0),
        'mount_path': _norm_path(row.get('mount_path')),
        'driver': str(row.get('driver') or ''),
        'addition': str(row.get('addition') or ''),
        'remark': str(row.get('remark') or ''),
        'disabled': bool(row.get('disabled')),
        'status': str(row.get('status') or ''),
    }


def _invalidate_storages():
    with _STORAGES_LOCK:
        _STORAGES_CACHE['at'] = 0.0
        _STORAGES_CACHE['items'] = []


def _admin_storages(force: bool = False) -> list:
    """读 OpenList 的存储列表，缓存 60 秒。

    /api/admin/storage/list 会顺带查询磁盘详情，响应可能慢到 3 秒，
    页面状态接口不能每次都等它；转存真正开始前会 force 刷新一次。
    """
    now = time.time()
    if not force:
        with _STORAGES_LOCK:
            if now - _STORAGES_CACHE['at'] < _STORAGES_TTL:
                return list(_STORAGES_CACHE['items'])
    items = []
    page = 1
    while page <= 20:
        data = _request_data(
            'GET', '/api/admin/storage/list',
            params={'page': page, 'per_page': 100}, timeout=25)
        if not isinstance(data, dict):
            break
        content = data.get('content')
        if not isinstance(content, list):
            content = []
        for row in content:
            if isinstance(row, dict):
                items.append(_normalize_storage(row))
        total = int(data.get('total') or 0)
        if not content or len(content) < 100 or (total and len(items) >= total):
            break
        page += 1
    with _STORAGES_LOCK:
        _STORAGES_CACHE['at'] = now
        _STORAGES_CACHE['items'] = list(items)
    return items


def _share_token_info() -> tuple[str, str, str]:
    """找转存用的阿里云盘旧版 refresh_token。

    优先 .env 的 ALIST_SHARE_REFRESH_TOKEN；没有再复用 OpenList 里已有的
    AliyundriveShare / 旧版 Aliyundrive 存储。返回 (token, 来源, 说明)。
    """
    env_token = _env('ALIST_SHARE_REFRESH_TOKEN')
    if env_token:
        return env_token, 'env', ''
    try:
        storages = _admin_storages()
    except MediaError as exc:
        return '', '', str(exc)
    for row in storages:
        if row.get('disabled'):
            continue
        if row.get('driver') not in ('AliyundriveShare', 'Aliyundrive'):
            continue
        try:
            addition = json.loads(row.get('addition') or '{}')
        except (TypeError, ValueError):
            continue
        token = str((addition or {}).get('refresh_token') or '').strip()
        if token:
            return token, 'openlist', row.get('mount_path') or ''
    return '', '', ''


def _parse_share(raw, pwd: str = '') -> tuple[str, str, str]:
    """从分享链接里解析 (share_id, 提取码, 子目录 folder_id)。"""
    text = str(raw or '').strip()
    if not text:
        raise MediaError('请先粘贴阿里云盘分享链接。')
    match = re.search(
        r'https?://(?:www\.)?(?:alipan|aliyundrive)\.com/s/([A-Za-z0-9]+)'
        r'(?:/folder/([A-Za-z0-9_-]+))?', text, re.I)
    if not match:
        match = re.search(
            r'(?<![\w/])/s/([A-Za-z0-9]+)(?:/folder/([A-Za-z0-9_-]+))?', text)
    if not match:
        raise MediaError('没有识别出阿里云盘分享链接，请粘贴 https://www.alipan.com/s/xxxx 这种地址。')
    share_id = match.group(1)[:64]
    folder_id = (match.group(2) or '')[:128]
    code = str(pwd or '').strip()
    if not code:
        try:
            query = parse_qs(urlparse(text if '://' in text else 'https://x' + text).query)
            code = str((query.get('pwd') or query.get('password') or [''])[0]).strip()
        except Exception:
            code = ''
    if not code:
        found = re.search(
            r'(?:提取码|访问码|密码|pwd|code)\s*[:：=]?\s*([A-Za-z0-9]{1,16})',
            text, re.I)
        if found:
            code = found.group(1)
    if code and not re.fullmatch(r'[A-Za-z0-9]{1,16}', code):
        raise MediaError('提取码格式不对，只支持字母和数字。')
    return share_id, code, folder_id


def _mount_for(path: str, storages: list) -> dict | None:
    best = None
    for row in storages:
        mount = row.get('mount_path') or '/'
        if mount != '/' and path != mount and not path.startswith(mount + '/'):
            continue
        if best is None or len(mount) > len(best.get('mount_path') or ''):
            best = row
    return best


def _resource_dest(raw) -> str:
    fallback = _env('ALIST_RESOURCE_DIR') or _join(_root(), '资源搜索')
    dest = _safe_path(str(raw or '').strip() or fallback)
    if dest == _root():
        raise MediaError('保存目录不能是影音库根目录，请指定一个子文件夹。')
    try:
        storages = _admin_storages()
    except MediaError:
        storages = []
    mount = _mount_for(dest, storages)
    if mount and _is_readonly_storage(mount):
        raise MediaError('「%s」是只读分享挂载，不能作为保存目录。' % (mount.get('mount_path') or dest))
    return dest


def _fs_stat(path: str) -> dict | None:
    try:
        data = _request('/api/fs/get', {'path': path, 'password': ''})
    except MediaError:
        return None
    return data or None


def _ensure_dir(path: str) -> None:
    target = _norm_path(path)
    if target == '/':
        return
    cur = ''
    for part in target.strip('/').split('/'):
        cur += '/' + part
        stat = _fs_stat(cur)
        if stat is not None:
            if not stat.get('is_dir'):
                raise MediaError('保存路径里的「%s」是一个文件，不能作为目录。' % part)
            continue
        try:
            _request('/api/fs/mkdir', {'path': cur})
        except MediaError as exc:
            stat = _fs_stat(cur)
            if stat and stat.get('is_dir'):
                continue
            raise MediaError('创建保存目录失败：%s' % exc) from None


def _temp_mount(save_id: int) -> str:
    return RESOURCE_STORAGE_PREFIX + str(int(save_id))


def _storage_create(mount_path: str, addition: dict, remark: str) -> int:
    body = {
        'mount_path': mount_path,
        'driver': 'AliyundriveShare',
        'addition': json.dumps(addition, ensure_ascii=False),
        'order': 0,
        'cache_expiration': 0,
        'remark': remark,
        'web_proxy': False,
        'webdav_policy': 'native_proxy',
        'order_by': 'name',
        'order_direction': 'ASC',
        'extract_folder': '',
    }
    try:
        data = _request_data(
            'POST', '/api/admin/storage/create', payload=body, timeout=40)
    except MediaError as exc:
        payload = getattr(exc, 'data', None)
        storage_id = 0
        if isinstance(payload, dict):
            try:
                storage_id = int(payload.get('id') or 0)
            except (TypeError, ValueError):
                storage_id = 0
        if storage_id:
            try:
                exc.storage_id = storage_id
            except Exception:
                pass
        _invalidate_storages()
        raise
    _invalidate_storages()
    if isinstance(data, dict):
        try:
            return int(data.get('id') or 0)
        except (TypeError, ValueError):
            return 0
    return 0


def _storage_delete(storage_id: int) -> bool:
    if not storage_id:
        return True
    try:
        _request_data(
            'POST', '/api/admin/storage/delete?id=%d' % int(storage_id),
            payload={}, timeout=25)
        _invalidate_storages()
        return True
    except MediaError as exc:
        _invalidate_storages()
        message = str(exc).lower()
        return ('not found' in message or 'record not found' in message
                or '不存在' in message)


def _remove_temp_mount(mount_path: str) -> None:
    try:
        storages = _admin_storages(force=True)
    except MediaError:
        return
    for row in storages:
        if row.get('mount_path') != mount_path:
            continue
        if not str(row.get('remark') or '').startswith(RESOURCE_REMARK_PREFIX):
            raise MediaError('临时挂载路径被其他存储占用：%s' % mount_path)
        if not _storage_delete(row.get('id') or 0):
            raise MediaError('上一次的临时分享挂载还没清理掉，请稍后重试。')


def _task_list(path: str) -> list:
    data = _request_data('GET', path, timeout=15)
    if isinstance(data, list):
        return [row for row in data if isinstance(row, dict)]
    if isinstance(data, dict) and isinstance(data.get('content'), list):
        return [row for row in data['content'] if isinstance(row, dict)]
    return []


def _matching_tasks(tasks: list, save: dict) -> list:
    mount = str(save.get('mount_path') or '')
    ids = set(save.get('task_ids') or [])
    needle = '[%s]' % mount if mount else ''
    out = []
    for task in tasks:
        name = str(task.get('name') or '')
        if (needle and needle in name) or str(task.get('id') or '') in ids:
            out.append(task)
    return out


def _task_progress(task: dict) -> float:
    try:
        value = float(task.get('progress') or 0)
    except (TypeError, ValueError):
        value = 0.0
    return max(0.0, min(100.0, value))


def _save_age(save: dict) -> float:
    try:
        stamp = time.mktime(time.strptime(str(save.get('updated_at') or ''),
                                          '%Y-%m-%d %H:%M:%S'))
    except (TypeError, ValueError):
        return 0.0
    return max(0.0, time.time() - stamp)


def _finish_save(save: dict, status: str, error: str = '') -> None:
    stage = {'done': '已完成', 'failed': '转存失败', 'canceled': '已取消'}.get(status, status)
    progress = 100 if status == 'done' else max(0.0, min(99.0, float(save.get('progress') or 0)))
    storage.media_resource_save_update(
        save.get('id'), status=status, stage=stage,
        error=str(error or '')[:500], progress=progress)


def _start_save(save: dict) -> None:
    token, _source, detail = _share_token_info()
    if not token:
        message = '还没有可用的阿里云盘转存令牌。'
        if detail:
            message += '（%s）' % detail
        message += '请在 .env 配置 ALIST_SHARE_REFRESH_TOKEN，或在 OpenList 里保留一个阿里云盘分享存储。'
        raise MediaError(message)

    save_id = int(save.get('id') or 0)
    mount_path = _temp_mount(save_id)
    _remove_temp_mount(mount_path)
    addition = {
        'refresh_token': token,
        'share_id': save.get('share_id') or '',
        'share_pwd': save.get('share_pwd') or '',
        'root_folder_id': save.get('folder_id') or 'root',
        'order_by': 'name',
        'order_direction': 'ASC',
    }
    storage_id = 0
    try:
        try:
            storage_id = _storage_create(
                mount_path, addition, RESOURCE_REMARK_PREFIX + str(save_id))
        except MediaError as exc:
            # 初始化失败时 OpenList 仍然会把存储写进数据库，data.id 可以拿来清理。
            orphan = int(getattr(exc, 'storage_id', 0) or 0)
            if orphan:
                _storage_delete(orphan)
            raise MediaError('创建临时分享挂载失败：%s' % exc) from None
        if not storage_id:
            raise MediaError('OpenList 没有返回临时挂载的 ID。')
        storage.media_resource_save_update(
            save_id, storage_id=storage_id, mount_path=mount_path,
            stage='读取分享目录')
        entries = _list_dir(mount_path, refresh=True)
        names = []
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            name = str(entry.get('name') or '')
            if not name or '/' in name or name in ('.', '..'):
                continue
            names.append(name)
        if not names:
            raise MediaError('分享根目录是空的，或者分享链接 / 提取码已经失效。')
        truncated = len(names) > RESOURCE_TASK_LIMIT
        if truncated:
            names = names[:RESOURCE_TASK_LIMIT]

        dest = _resource_dest(save.get('dest'))
        _ensure_dir(dest)
        data = _request('/api/fs/copy', {
            'src_dir': mount_path,
            'dst_dir': dest,
            'names': names,
            'overwrite': False,
            'skip_existing': True,
            'merge': False,
            'follow_seed': False,
        }, timeout=60)
        tasks = data.get('tasks') if isinstance(data, dict) else None
        task_ids = []
        if isinstance(tasks, list):
            for task in tasks:
                if isinstance(task, dict) and task.get('id'):
                    task_ids.append(str(task.get('id')))
        note = '已跳过同名文件' if not task_ids else ''
        if truncated:
            note = (note + '；' if note else '') + '分享项目较多，本次只转存前 %d 项' % RESOURCE_TASK_LIMIT
        storage.media_resource_save_update(
            save_id, dest=dest, names=names, task_ids=task_ids,
            status='copying' if task_ids else 'done',
            stage='正在转存' if task_ids else '已完成',
            progress=1 if task_ids else 100,
            error=note if not task_ids else '')
    except Exception:
        if storage_id and _storage_delete(storage_id):
            try:
                storage.media_resource_save_update(save_id, storage_id=0)
            except Exception:
                pass
        raise


def _poll_save(save: dict) -> None:
    mount_path = str(save.get('mount_path') or '')
    try:
        undone = _matching_tasks(_task_list('/api/task/copy/undone'), save)
        done = _matching_tasks(_task_list('/api/task/copy/done'), save)
    except MediaError as exc:
        storage.media_resource_save_update(
            save.get('id'), stage='查询 OpenList 任务失败，稍后重试：%s' % str(exc)[:120])
        return

    if not undone and not done:
        if _save_age(save) < 180 and save.get('task_ids'):
            storage.media_resource_save_update(
                save.get('id'), stage='等待 OpenList 开始复制…')
            return
        _finish_save(
            save, 'failed',
            'OpenList 任务列表里找不到这次转存任务，无法确认结果，请到目标目录检查。')
        return

    failed = [task for task in done if int(task.get('state') or 0) == 7]
    canceled = [task for task in done if int(task.get('state') or 0) == 4]
    if failed:
        message = ''
        for task in failed:
            message = str(task.get('error') or task.get('status') or '').strip()
            if message:
                break
        _finish_save(save, 'failed', message or 'OpenList 复制任务失败。')
        return
    if canceled and save.get('status') == 'canceling':
        _finish_save(save, 'canceled', '已取消；目标目录里可能留下未完成的部分文件。')
        return

    succeeded = [task for task in done if int(task.get('state') or 0) == 2]
    if not undone:
        if len(succeeded) == len(done) and done:
            _finish_save(save, 'done', '')
            return
        if _save_age(save) > 180:
            _finish_save(save, 'failed', '转存任务已结束，但没有全部成功，请到目标目录检查。')
        return

    done_count = len(succeeded)
    total = done_count + len(undone)
    active_progress = sum(_task_progress(task) for task in undone) / max(1, len(undone))
    progress = (done_count + active_progress / 100.0) / max(1, total) * 100.0
    storage.media_resource_save_update(
        save.get('id'), progress=min(99.0, progress),
        stage='正在转存 · 已完成 %d · 进行中 %d' % (done_count, len(undone)))


def _cancel_save(save: dict) -> None:
    try:
        undone = _matching_tasks(_task_list('/api/task/copy/undone'), save)
    except MediaError:
        storage.media_resource_save_update(
            save.get('id'), stage='正在取消，等待 OpenList 响应…')
        return
    if not undone:
        _finish_save(save, 'canceled', '已取消；目标目录里可能留下未完成的部分文件。')
        return
    for task in undone:
        tid = str(task.get('id') or '')
        if not tid:
            continue
        try:
            _request('/api/task/copy/cancel?tid=%s' % tid, {})
        except MediaError:
            pass
    storage.media_resource_save_update(
        save.get('id'), stage='正在取消 %d 个复制任务…' % len(undone))


def _cleanup_finished() -> None:
    for row in storage.media_resource_save_cleanup_rows(5):
        if _storage_delete(row.get('storage_id') or 0):
            try:
                storage.media_resource_save_update(row.get('id'), storage_id=0)
            except Exception:
                pass


def _sweep_orphan_mounts() -> None:
    """清理上次进程崩在“建好临时挂载、还没写回记录”之间留下的挂载。"""
    try:
        storages = _admin_storages(force=True)
    except MediaError:
        return
    for row in storages:
        remark = str(row.get('remark') or '')
        mount = str(row.get('mount_path') or '')
        if not remark.startswith(RESOURCE_REMARK_PREFIX) or not mount.startswith(RESOURCE_STORAGE_PREFIX):
            continue
        try:
            save_id = int(remark.split(':', 1)[1])
        except (IndexError, ValueError):
            continue
        save = storage.media_resource_save_get(save_id)
        if not save or save.get('storage_id') != row.get('id'):
            _storage_delete(row.get('id') or 0)


def _advance_save(save: dict) -> None:
    status = save.get('status')
    if status == 'pending':
        if not storage.media_resource_save_claim(save.get('id'), 'pending', 'submitting'):
            return
        fresh = storage.media_resource_save_get(save.get('id')) or save
        try:
            _start_save(fresh)
        except MediaError as exc:
            _finish_save(fresh, 'failed', str(exc))
        except Exception:
            _finish_save(fresh, 'failed', '转存准备阶段出错，请重新提交。')
        return
    if status == 'submitting':
        if _save_age(save) > 180:
            if save.get('storage_id'):
                _storage_delete(save.get('storage_id') or 0)
                storage.media_resource_save_update(save.get('id'), storage_id=0)
            _finish_save(save, 'failed', '上一次转存准备中断了，请重新提交。')
        return
    if status == 'copying':
        _poll_save(save)
        return
    if status == 'canceling':
        _cancel_save(save)


def _worker_loop() -> None:
    _sweep_orphan_mounts()
    while True:
        try:
            for row in storage.media_resource_save_active(20):
                try:
                    _advance_save(row)
                except storage.StorageUnavailable:
                    break
                except Exception:
                    continue
            _cleanup_finished()
        except storage.StorageUnavailable:
            time.sleep(5)
            continue
        except Exception:
            pass
        time.sleep(2)


def _ensure_worker() -> None:
    global _WORKER_STARTED
    with _WORKER_LOCK:
        if _WORKER_STARTED:
            return
        _WORKER_STARTED = True
    thread = threading.Thread(
        target=_worker_loop, name='media-resource-worker', daemon=True)
    thread.start()


def _save_public(row: dict) -> dict:
    name = str(row.get('title') or '') or ('资源转存 #%s' % row.get('id'))
    return {
        'id': row.get('id'),
        'share_url': row.get('share_url') or '',
        'share_id': row.get('share_id') or '',
        'title': name,
        'dest': row.get('dest') or '',
        'status': row.get('status') or '',
        'stage': row.get('stage') or '',
        'progress': float(row.get('progress') or 0),
        'error': row.get('error') or '',
        'names_count': len(row.get('names') or []),
        'created_at': row.get('created_at') or '',
        'updated_at': row.get('updated_at') or '',
    }


# ---------------------------------------------------------------
# 页面与接口
# ---------------------------------------------------------------
@router.get('/media', response_class=HTMLResponse)
def media_page(request: Request):
    try:
        storage.log_usage(_user(request), TOOL, 'open')
    except Exception:
        pass
    try:
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    except OSError:
        return HTMLResponse(
            '<!doctype html><meta charset="utf-8"><title>影音库</title>'
            '<p>缺少 templates/media.html 模板文件。</p>', status_code=500)
    return HTMLResponse(html)


@router.get('/media/api/status')
def media_status():
    configured = bool(_env('ALIST_PASSWORD'))
    root = _root()
    out = {
        'ok': configured, 'configured': configured, 'connected': False,
        'root': root, 'error': '',
    }
    if not configured:
        out['error'] = '还没有配置 ALIST_PASSWORD。'
        return JSONResponse(out)
    try:
        _request('/api/fs/list', {
            'path': root, 'password': '', 'page': 1, 'per_page': 1, 'refresh': False,
        }, timeout=12)
        out['connected'] = True
        out['ok'] = True
    except MediaError as exc:
        out['error'] = str(exc)
    except Exception:
        out['error'] = '影音库暂时连不上 AList。'
    return JSONResponse(out)


@router.get('/media/api/list')
def media_list(request: Request, path: str = Query('/'), kind: str = Query('all'),
               refresh: int = Query(0)):
    kind = kind if kind in ('music', 'video', 'all') else 'all'
    try:
        target = _safe_path(path)
        raw_items = _list_dir(target, refresh=bool(refresh))
        states = {row['path']: row for row in storage.media_state_rows(_user(request))}
        items = []
        for entry in raw_items:
            if not isinstance(entry, dict):
                continue
            name = str(entry.get('name') or '')
            if not name:
                continue
            is_dir = bool(entry.get('is_dir'))
            entry_kind = 'dir' if is_dir else _kind_of(name)
            if not is_dir and not entry_kind:
                continue
            if kind == 'music' and entry_kind == 'video':
                continue
            if kind == 'video' and entry_kind == 'audio':
                continue
            item_path = _join(target, name)
            state = states.get(item_path) or {}
            items.append({
                'name': name,
                'path': item_path,
                'is_dir': is_dir,
                'kind': entry_kind,
                'size': int(entry.get('size') or 0),
                'modified': str(entry.get('modified') or ''),
                'created': str(entry.get('created') or ''),
                'playable': is_dir or _playable(name),
                'ext': _ext(name),
                'favorite': bool(state.get('favorite')),
                'position': float(state.get('position') or 0),
                'duration': float(state.get('duration') or 0),
            })
        items.sort(key=lambda row: (not row['is_dir'], row['name'].lower()))
        truncated = len(items) > LIST_MAX
        items = items[:LIST_MAX]
        return JSONResponse({
            'ok': True, 'path': target, 'kind': kind,
            'items': items, 'crumbs': _crumbs(target), 'root': _root(),
            'truncated': truncated,
        })
    except MediaError as exc:
        return JSONResponse({'ok': False, 'error': str(exc)}, status_code=400)
    except storage.StorageUnavailable:
        return JSONResponse({'ok': False, 'error': '本地数据库暂时不可用。'}, status_code=503)
    except Exception:
        return JSONResponse({'ok': False, 'error': '读取影音目录失败。'}, status_code=502)


def _crumbs(path: str) -> list:
    root = _root()
    if root == '/':
        rel = path.strip('/')
        label = '影音库'
    else:
        rel = path[len(root):].strip('/') if path != root else ''
        label = root.rstrip('/').rsplit('/', 1)[-1] or '影音库'
    out = [{'name': label, 'path': root}]
    if rel:
        acc = root.rstrip('/')
        for part in rel.split('/'):
            acc += '/' + part
            out.append({'name': part, 'path': acc})
    return out


@router.get('/media/api/favorites')
def media_favorites(request: Request):
    try:
        rows = [row for row in storage.media_state_rows(_user(request)) if row.get('favorite')]
        return JSONResponse({'ok': True, 'items': [_state_item(row) for row in rows]})
    except storage.StorageUnavailable:
        return JSONResponse({'ok': False, 'error': '本地数据库暂时不可用。'}, status_code=503)


@router.get('/media/api/recent')
def media_recent(request: Request):
    try:
        rows = [
            row for row in storage.media_state_rows(_user(request))
            if not row.get('favorite') and float(row.get('position') or 0) > 1
        ]
        rows.sort(key=lambda row: row.get('updated_at') or '', reverse=True)
        return JSONResponse({'ok': True, 'items': [_state_item(row) for row in rows[:40]]})
    except storage.StorageUnavailable:
        return JSONResponse({'ok': False, 'error': '本地数据库暂时不可用。'}, status_code=503)


def _state_item(row: dict) -> dict:
    path = str(row.get('path') or '')
    name = path.rstrip('/').rsplit('/', 1)[-1]
    entry_kind = row.get('kind') if row.get('kind') in ('audio', 'video') else _kind_of(name)
    return {
        'name': name,
        'title': row.get('title') or name,
        'path': path,
        'is_dir': False,
        'kind': entry_kind,
        'size': 0,
        'modified': row.get('updated_at') or '',
        'created': '',
        'playable': _playable(name),
        'ext': _ext(name),
        'favorite': bool(row.get('favorite')),
        'position': float(row.get('position') or 0),
        'duration': float(row.get('duration') or 0),
    }


@router.get('/media/api/resources')
def media_resources(request: Request):
    """资源搜索页的状态：站点、转存是否可用、目标盘、最近记录。"""
    try:
        if storage.media_resource_save_active(1):
            _ensure_worker()
    except storage.StorageUnavailable:
        pass
    configured = bool(_env('ALIST_PASSWORD'))
    token, source, detail = '', '', ''
    storages = []
    admin_error = ''
    if configured:
        token, source, detail = _share_token_info()
        try:
            storages = _admin_storages()
        except MediaError as exc:
            admin_error = str(exc)
        except Exception:
            admin_error = '读取 OpenList 存储列表失败。'

    mounts = []
    for row in storages:
        mount = row.get('mount_path') or '/'
        if row.get('disabled') or mount.startswith(RESOURCE_STORAGE_PREFIX):
            continue
        readonly = _is_readonly_storage(row)
        mounts.append({
            'path': mount,
            'driver': row.get('driver') or '',
            'readonly': readonly,
            'label': mount + ('（只读分享）' if readonly else ''),
        })
    mounts.sort(key=lambda item: (not item['readonly'], item['path']))

    fallback = _join(_root(), '资源搜索')
    default_dest = _env('ALIST_RESOURCE_DIR') or fallback
    try:
        default_dest = _safe_path(default_dest)
        if default_dest == _root():
            default_dest = fallback
    except MediaError:
        default_dest = fallback

    token_ready = bool(token)
    token_label = ''
    if source == 'env':
        token_label = '已配置 ALIST_SHARE_REFRESH_TOKEN'
    elif source == 'openlist':
        token_label = '复用 OpenList 的阿里云盘分享存储' + (
            '：%s' % detail if detail else '')

    try:
        saves = [_save_public(row) for row in storage.media_resource_save_list(_user(request), 20)]
        active = storage.media_resource_save_active_count(_user(request))
    except storage.StorageUnavailable:
        saves = []
        active = 0

    ready = configured and token_ready and not admin_error
    error = admin_error
    if not configured:
        error = '还没有配置 ALIST_PASSWORD。'
    elif not token_ready:
        error = ('还没有可用的阿里云盘转存令牌。请在 .env 配置 ALIST_SHARE_REFRESH_TOKEN，'
                 '或在 OpenList 里保留一个阿里云盘分享存储。')
        if detail:
            error += '（%s）' % detail

    return JSONResponse({
        'ok': True,
        'configured': configured,
        'ready': ready,
        'tokenReady': token_ready,
        'tokenLabel': token_label,
        'error': error,
        'root': _root(),
        'dest': default_dest,
        'sites': list(RESOURCE_SITES),
        'mounts': mounts,
        'saves': saves,
        'active': active,
        'maxActive': RESOURCE_MAX_ACTIVE,
    })


@router.get('/media/api/resources/saves')
def media_resource_saves(request: Request):
    try:
        rows = storage.media_resource_save_list(_user(request), 20)
        return JSONResponse({
            'ok': True,
            'items': [_save_public(row) for row in rows],
            'active': storage.media_resource_save_active_count(_user(request)),
            'maxActive': RESOURCE_MAX_ACTIVE,
        })
    except storage.StorageUnavailable:
        return JSONResponse({'ok': False, 'error': '本地数据库暂时不可用。'}, status_code=503)


@router.get('/media/api/resources/save/{save_id}')
def media_resource_save_get(request: Request, save_id: int):
    try:
        row = storage.media_resource_save_get(save_id, _user(request))
        if not row:
            return JSONResponse({'ok': False, 'error': '没有找到这条转存记录。'}, status_code=404)
        return JSONResponse({'ok': True, 'item': _save_public(row)})
    except storage.StorageUnavailable:
        return JSONResponse({'ok': False, 'error': '本地数据库暂时不可用。'}, status_code=503)


@router.post('/media/api/resources/save')
async def media_resource_save_add(request: Request):
    body = await _body(request)
    user = _user(request)
    try:
        if not _env('ALIST_PASSWORD'):
            raise MediaError('还没有配置 ALIST_PASSWORD，影音库无法连接 OpenList。')
        share_id, share_pwd, folder_id = _parse_share(
            body.get('share_url'), body.get('share_pwd'))
        dest = _resource_dest(body.get('dest'))
        token, _source, detail = _share_token_info()
        if not token:
            message = '还没有可用的阿里云盘转存令牌。'
            if detail:
                message += '（%s）' % detail
            message += '请在 .env 配置 ALIST_SHARE_REFRESH_TOKEN，或在 OpenList 里保留一个阿里云盘分享存储。'
            raise MediaError(message)
        if storage.media_resource_save_active_count(user) >= RESOURCE_MAX_ACTIVE:
            return JSONResponse({
                'ok': False,
                'error': '同时最多只能有 %d 个转存任务，等前面的完成后再提交。' % RESOURCE_MAX_ACTIVE,
            }, status_code=429)
        existing = storage.media_resource_save_find_active(user, share_id, dest)
        if existing:
            return JSONResponse({
                'ok': True, 'existing': True, 'item': _save_public(existing),
            }, status_code=200)
        title = _clean(body.get('title'), 120) or ('资源转存 %s' % share_id)
        row = storage.media_resource_save_add(
            user, str(body.get('share_url') or '').strip()[:2048],
            share_id, share_pwd=share_pwd, folder_id=folder_id,
            title=title, dest=dest)
        _ensure_worker()
        return JSONResponse({
            'ok': True, 'existing': False, 'item': _save_public(row),
        }, status_code=202)
    except MediaError as exc:
        return JSONResponse({'ok': False, 'error': str(exc)}, status_code=400)
    except storage.StorageUnavailable:
        return JSONResponse({'ok': False, 'error': '本地数据库暂时不可用。'}, status_code=503)
    except Exception:
        return JSONResponse({'ok': False, 'error': '提交转存任务失败。'}, status_code=500)


@router.delete('/media/api/resources/save/{save_id}')
def media_resource_save_delete(request: Request, save_id: int):
    user = _user(request)
    try:
        row = storage.media_resource_save_get(save_id, user)
        if not row:
            return JSONResponse({'ok': False, 'error': '没有找到这条转存记录。'}, status_code=404)
        if row.get('status') in storage.RESOURCE_SAVE_ACTIVE:
            storage.media_resource_save_update(
                save_id, status='canceling', stage='正在取消…')
            _ensure_worker()
            return JSONResponse({
                'ok': True, 'canceled': True,
                'item': _save_public(storage.media_resource_save_get(save_id, user) or row),
            }, status_code=202)
        storage.media_resource_save_delete(save_id, user)
        return JSONResponse({'ok': True, 'deleted': True})
    except storage.StorageUnavailable:
        return JSONResponse({'ok': False, 'error': '本地数据库暂时不可用。'}, status_code=503)
    except Exception:
        return JSONResponse({'ok': False, 'error': '删除转存记录失败。'}, status_code=500)


@router.post('/media/api/favorite')
async def media_favorite(request: Request):
    body = await _body(request)
    try:
        path = _safe_path(body.get('path'))
        if not _kind_of(path):
            raise MediaError('只有音乐或视频文件可以收藏。')
        favorite = bool(body.get('favorite'))
        title = _clean(body.get('title'), 240) or path.rstrip('/').rsplit('/', 1)[-1]
        kind = _kind_of(path)
        row = storage.media_state_set(
            _user(request), path, title=title, kind=kind, favorite=favorite)
        return JSONResponse({'ok': True, 'item': _state_item(row)})
    except MediaError as exc:
        return JSONResponse({'ok': False, 'error': str(exc)}, status_code=400)
    except storage.StorageUnavailable:
        return JSONResponse({'ok': False, 'error': '本地数据库暂时不可用。'}, status_code=503)
    except Exception:
        return JSONResponse({'ok': False, 'error': '收藏没有保存成功。'}, status_code=500)


@router.post('/media/api/progress')
async def media_progress(request: Request):
    body = await _body(request)
    try:
        path = _safe_path(body.get('path'))
        if not _kind_of(path):
            raise MediaError('只有音乐或视频文件能记录进度。')
        try:
            position = max(0.0, float(body.get('position') or 0))
            duration = max(0.0, float(body.get('duration') or 0))
        except (TypeError, ValueError):
            raise MediaError('播放进度格式不对。')
        if duration > 24 * 3600 or position > 24 * 3600 + 60:
            raise MediaError('播放进度超出范围。')
        if duration and position > duration + 5:
            position = duration
        if duration and position > max(0.0, duration - 3):
            position = 0.0   # 已经播完，下次从头开始
        title = _clean(body.get('title'), 240) or path.rstrip('/').rsplit('/', 1)[-1]
        row = storage.media_state_set(
            _user(request), path, title=title, kind=_kind_of(path),
            position=round(position, 2), duration=round(duration, 2))
        return JSONResponse({'ok': True, 'item': _state_item(row)})
    except MediaError as exc:
        return JSONResponse({'ok': False, 'error': str(exc)}, status_code=400)
    except storage.StorageUnavailable:
        return JSONResponse({'ok': False, 'error': '本地数据库暂时不可用。'}, status_code=503)
    except Exception:
        return JSONResponse({'ok': False, 'error': '播放进度没有保存成功。'}, status_code=500)


@router.get('/media/stream')
def media_stream(request: Request, path: str = Query('')):
    try:
        target = _safe_path(path)
        if not _kind_of(target):
            return Response('只支持音频或视频文件', status_code=404, media_type='text/plain; charset=utf-8')
        info = _file_info(target)
        stream_url, is_alist = _resolve_stream_url(info.get('raw_url'))
    except MediaError as exc:
        return Response(str(exc), status_code=502, media_type='text/plain; charset=utf-8')
    except Exception:
        return Response('读取播放地址失败', status_code=502, media_type='text/plain; charset=utf-8')

    headers = {'Accept-Encoding': 'identity'}
    range_header = request.headers.get('range')
    if range_header:
        headers['Range'] = range_header
    if_range = request.headers.get('if-range')
    if if_range:
        headers['If-Range'] = if_range
    if is_alist:
        try:
            headers['Authorization'] = _token()
        except MediaError as exc:
            return Response(str(exc), status_code=502, media_type='text/plain; charset=utf-8')

    try:
        upstream = requests.get(
            stream_url, headers=headers, stream=True, timeout=(10, 90), allow_redirects=True)
    except requests.RequestException:
        return Response('连接云盘失败', status_code=502, media_type='text/plain; charset=utf-8')

    if upstream.status_code not in (200, 206, 416):
        upstream.close()
        return Response('云盘没有返回可播放的数据', status_code=502,
                        media_type='text/plain; charset=utf-8')

    passthrough = ('Content-Length', 'Content-Range', 'Accept-Ranges', 'Last-Modified', 'ETag')
    out_headers = {}
    for key in passthrough:
        value = upstream.headers.get(key)
        if value:
            out_headers[key] = value
    ctype = upstream.headers.get('Content-Type') or MIME_FALLBACK.get(_ext(target))
    if ctype:
        out_headers['Content-Type'] = ctype
    out_headers['Cache-Control'] = 'private, max-age=60'
    out_headers['X-Content-Type-Options'] = 'nosniff'

    if upstream.status_code == 416:
        upstream.close()
        return Response(status_code=416, headers=out_headers)

    return StreamingResponse(
        upstream.iter_content(chunk_size=64 * 1024),
        status_code=upstream.status_code,
        headers=out_headers,
        background=BackgroundTask(upstream.close),
    )
