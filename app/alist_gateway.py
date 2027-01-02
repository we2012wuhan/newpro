# -*- coding: utf-8 -*-
"""
共享 OpenList / AList 内网网关
==============================
影音库 /media 与电子书 /books 共用的传输层：登录换 token（401 重登一次）、
列目录（12 秒缓存）、取文件信息、修正直链，以及带 Range 的流式代理。

只发只读文件接口：/api/auth/login、/api/fs/list、/api/fs/get 和上游 GET；
不含任何写入 / 删除 / 挂载接口。路径沙箱由调用方各自负责。

配置（.env）：
    ALIST_URL=http://alist:5244
    ALIST_USERNAME=admin
    ALIST_PASSWORD=...
"""
from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from urllib.parse import urlparse

import requests
from fastapi.responses import Response, StreamingResponse
from starlette.background import BackgroundTask


class AlistError(RuntimeError):
    """可以直接显示给用户的一句话错误。"""


_TOKEN_LOCK = threading.Lock()
_TOKEN = {'key': None, 'value': ''}
_LIST_CACHE = {}
_LIST_LOCK = threading.Lock()
_LIST_TTL = 12          # AList 自己也有缓存，这里只挡页面反复请求
_LIST_CACHE_MAX = 80

PROXY_PASSTHROUGH = ('Content-Length', 'Content-Range', 'Accept-Ranges', 'Last-Modified', 'ETag')
PROXY_CHUNK = 64 * 1024


def env(name: str, default: str = '') -> str:
    return (os.environ.get(name) or '').strip() or default


def alist_url() -> str:
    raw = env('ALIST_URL', 'http://127.0.0.1:5244').rstrip('/')
    if not raw.startswith(('http://', 'https://')):
        raw = 'http://' + raw
    return raw


def norm_path(raw) -> str:
    """把路径规整成 AList 的绝对虚拟路径。

    只保留正常片段，`..` 和 `.` 直接丢掉 —— 与其尝试解析，不如让越界路径
    根本构造不出来。文件名里真带点号（如 a..b.mp3）不受影响。
    """
    text = str(raw or '/').replace('\\', '/')
    parts = [part for part in text.split('/') if part and part not in ('.', '..')]
    return '/' + '/'.join(parts)


def join_path(parent: str, name: str) -> str:
    parent = norm_path(parent)
    name = str(name or '').replace('/', '').strip()
    if not name:
        return parent
    return parent + '/' + name if parent != '/' else '/' + name


def ext(name: str) -> str:
    return Path(str(name or '')).suffix.lower()


# ---------------------------------------------------------------
# AList 客户端：登录一次，缓存 token；401 时强制重登一次
# ---------------------------------------------------------------
def _credentials():
    return (alist_url(), env('ALIST_USERNAME', 'admin'), env('ALIST_PASSWORD'))


def clear_token():
    with _TOKEN_LOCK:
        _TOKEN['key'] = None
        _TOKEN['value'] = ''


def token(force: bool = False) -> str:
    base, username, password = _credentials()
    if not password:
        raise AlistError('还没有配置 ALIST_PASSWORD，无法登录 AList。')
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
            raise AlistError('连不上 AList，请检查 ALIST_URL 和容器状态。') from None
        try:
            data = resp.json()
        except ValueError:
            raise AlistError('AList 登录接口返回了非 JSON 内容。') from None
        if not isinstance(data, dict):
            raise AlistError('AList 登录接口返回格式不对。')
        if resp.status_code >= 400 or data.get('code') != 200:
            msg = str(data.get('message') or data.get('msg') or '账号或密码不正确')[:120]
            raise AlistError('AList 登录失败：%s' % msg)
        payload = data.get('data') if isinstance(data.get('data'), dict) else {}
        found = str(payload.get('token') or '')
        if not found:
            raise AlistError('AList 登录成功，但没有返回 token。')
        _TOKEN['key'] = key
        _TOKEN['value'] = found
        return found


def request_data(method: str, path: str, payload: dict | None = None,
                 params: dict | None = None, timeout: int = 20):
    """调用 AList/OpenList 接口，返回 data 字段（可能是 dict、list 或 None）。

    失败时把 body 里的 data 挂到异常上：创建存储初始化失败时 OpenList 会
    返回 500，但 data.id 已经写进数据库，调用方需要拿到 id 去清理。
    """
    base = alist_url()
    last_msg = ''
    for attempt in range(2):
        found = token(force=attempt > 0)
        headers = {'Authorization': found}
        if payload is not None:
            headers['Content-Type'] = 'application/json'
        try:
            resp = requests.request(
                method, base + path, headers=headers,
                json=payload if payload is not None else None,
                params=params, timeout=timeout)
        except requests.RequestException:
            raise AlistError('连不上 AList，请检查 ALIST_URL 和容器状态。') from None
        try:
            body = resp.json()
        except ValueError:
            raise AlistError('AList 返回了非 JSON 内容，请检查 ALIST_URL 是否指向 AList。') from None
        if not isinstance(body, dict):
            raise AlistError('AList 返回格式不对。')
        code = body.get('code')
        if (resp.status_code in (401, 403) or code == 401) and attempt == 0:
            clear_token()
            continue
        if resp.status_code >= 400 or code not in (200, None):
            last_msg = str(body.get('message') or body.get('msg') or '')[:200]
            error = AlistError(last_msg or 'AList 请求失败（HTTP %s）' % resp.status_code)
            try:
                error.data = body.get('data')
            except Exception:
                pass
            raise error
        return body.get('data')
    raise AlistError(last_msg or 'AList 登录已失效，请重试。')


def request(path: str, payload: dict | None = None, timeout: int = 20) -> dict:
    """调用 AList 的 POST JSON 接口，返回 data 字段（非 dict 时退化为空）。"""
    data = request_data('POST', path, payload=payload or {}, timeout=timeout)
    return data if isinstance(data, dict) else {}


def list_dir(path: str, refresh: bool = False) -> list:
    """取目录内容（AList 原始条目），带 12 秒缓存。"""
    key = (alist_url(), path)
    now = time.time()
    if not refresh:
        with _LIST_LOCK:
            hit = _LIST_CACHE.get(key)
        if hit and now - hit[0] < _LIST_TTL:
            return hit[1]
    data = request('/api/fs/list', {
        'path': path, 'password': '', 'page': 1, 'per_page': 0, 'refresh': bool(refresh),
    })
    content = data.get('content')
    if content is None:
        content = []
    if not isinstance(content, list):
        raise AlistError('AList 返回的目录格式不对。')
    with _LIST_LOCK:
        if len(_LIST_CACHE) >= _LIST_CACHE_MAX:
            oldest = min(_LIST_CACHE.items(), key=lambda pair: pair[1][0])[0]
            _LIST_CACHE.pop(oldest, None)
        _LIST_CACHE[key] = (now, content)
    return content


def clear_cache():
    with _LIST_LOCK:
        _LIST_CACHE.clear()


def file_info(path: str) -> dict:
    data = request('/api/fs/get', {'path': path, 'password': ''})
    if not data:
        raise AlistError('AList 没有返回这个文件的信息，可能已被移动或删除。')
    if data.get('is_dir'):
        raise AlistError('这是一个文件夹，不能直接打开。')
    return data


def resolve_stream_url(raw: str) -> tuple[str, bool]:
    """把 AList 的 raw_url 修成容器里能访问的地址。

    返回 (url, 是否 AList 自身地址)。AList 在 Docker 里可能把 raw_url 写成
    http://127.0.0.1:5244/p/...，对 app 容器来说那是它自己，必须换回服务名。
    """
    raw = str(raw or '').strip()
    if not raw:
        raise AlistError('AList 没有返回播放地址，请检查存储是否开启 Web 代理。')
    base = alist_url()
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
# 带 Range 的流式代理
# ---------------------------------------------------------------
def open_upstream(request, stream_url: str, is_alist: bool):
    """按客户端请求头发上游 GET；连接失败抛 AlistError。"""
    headers = {'Accept-Encoding': 'identity'}
    range_header = request.headers.get('range')
    if range_header:
        headers['Range'] = range_header
    if_range = request.headers.get('if-range')
    if if_range:
        headers['If-Range'] = if_range
    if is_alist:
        headers['Authorization'] = token()
    try:
        return requests.get(
            stream_url, headers=headers, stream=True, timeout=(10, 90), allow_redirects=True)
    except requests.RequestException:
        raise AlistError('连接云盘失败') from None


def proxy_response(upstream, content_type: str = '', fallback_type: str = '',
                   cache_control: str = 'private, max-age=60',
                   bad_status_message: str = '云盘没有返回可播放的数据'):
    """把上游响应转成 200/206/416 流式响应；其它状态返回 502。

    64KB 分块转发，透传 Range 相关头，结束或出错时关闭上游连接。
    `content_type` 非空时强制使用（例如电子书按扩展名给准确 MIME）；
    否则沿用上游 Content-Type，缺失时用 `fallback_type`。
    """
    if upstream.status_code not in (200, 206, 416):
        upstream.close()
        return Response(bad_status_message, status_code=502,
                        media_type='text/plain; charset=utf-8')

    out_headers = {}
    for key in PROXY_PASSTHROUGH:
        value = upstream.headers.get(key)
        if value:
            out_headers[key] = value
    ctype = content_type or upstream.headers.get('Content-Type') or fallback_type
    if ctype:
        out_headers['Content-Type'] = ctype
    out_headers['Cache-Control'] = cache_control
    out_headers['X-Content-Type-Options'] = 'nosniff'

    if upstream.status_code == 416:
        upstream.close()
        return Response(status_code=416, headers=out_headers)

    return StreamingResponse(
        upstream.iter_content(chunk_size=PROXY_CHUNK),
        status_code=upstream.status_code,
        headers=out_headers,
        background=BackgroundTask(upstream.close),
    )
