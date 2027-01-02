# -*- coding: utf-8 -*-
"""
RedFox 新媒体数据客户端
=======================

只做三件事：读服务端配置、发一次请求、把统一响应解包成 `data`。
Key 永远不进入页面、日志和异常文案。

文档里的约定：
- 鉴权请求头名就是 `REDFOX_API_KEY`；
- 成功通常返回 `{"code": 2000, "data": ...}`，但部分示例只给裸数据，
  所以这里两种形状都兼容；
- 按次计费，缓存和预算控制放在 content_lab.py，不在这里做。
"""
from __future__ import annotations

import os

import requests

API_KEY_ENV = 'REDFOX_API_KEY'
BASE_ENV = 'REDFOX_BASE_URL'
DEFAULT_BASE = 'https://redfox.hk'

# 文档里会遇到的业务错误码
_ERROR_HINTS = {
    3201: 'RedFox 额度不足（3201），请到控制台充值后重试',
    3203: '这条数据不在 RedFox 的精品库（3203），换个关键词或作品试试',
    4004: 'RedFox 请求太频繁（4004），稍等一会儿再试',
}


class RedFoxError(RuntimeError):
    def __init__(self, message: str, code=None, status=None):
        super().__init__(message)
        self.code = code
        self.status = status


def api_key() -> str:
    return os.environ.get(API_KEY_ENV, '').strip()


def base_url() -> str:
    return (os.environ.get(BASE_ENV, '').strip() or DEFAULT_BASE).rstrip('/')


def ready() -> bool:
    return bool(api_key())


def missing_hint() -> str:
    return '服务端没有配置 RedFox API Key（%s）' % API_KEY_ENV


def _url(path: str) -> str:
    path = str(path or '').strip()
    if path.startswith('http://') or path.startswith('https://'):
        return path
    return base_url() + '/' + path.lstrip('/')


def _error_message(payload, status):
    if isinstance(payload, dict):
        code = payload.get('code')
        msg = str(payload.get('message') or payload.get('msg') or '').strip()
        try:
            code_int = int(code)
        except (TypeError, ValueError):
            code_int = None
        if code_int in _ERROR_HINTS:
            return _ERROR_HINTS[code_int], code_int
        if msg:
            return 'RedFox 返回错误：' + msg[:200], code_int or code
    if status == 401:
        return 'RedFox API Key 无效或已过期（401）', 401
    if status == 403:
        return 'RedFox 拒绝访问（403），请检查 Key 权限', 403
    if status == 429:
        return 'RedFox 请求太频繁（429），稍等一会儿再试', 429
    return 'RedFox 返回 HTTP %s，请稍后重试' % status, status


def _unwrap(payload):
    if isinstance(payload, dict) and 'code' in payload:
        try:
            code = int(payload.get('code'))
        except (TypeError, ValueError):
            code = None
        if code not in (0, 200, 2000):
            message, code = _error_message(payload, 200)
            raise RedFoxError(message, code=code)
        data = payload.get('data')
        return {} if data is None else data
    return {} if payload is None else payload


def request(method: str, path: str, *, params=None, json_body=None,
            timeout=(10, 50)):
    """发一次 RedFox 请求，返回统一响应里的 data。

    网络错误、HTTP 错误、业务错误都转成 RedFoxError，调用方只需要展示
    `str(exc)`；Key 不会出现在异常信息里。
    """
    key = api_key()
    if not key:
        raise RedFoxError(missing_hint(), code='missing_key')
    headers = {'Accept': 'application/json', API_KEY_ENV: key}
    if json_body is not None:
        headers['Content-Type'] = 'application/json'
    try:
        resp = requests.request(
            str(method or 'GET').upper(), _url(path), params=params,
            json=json_body, headers=headers, timeout=timeout)
    except requests.Timeout as exc:
        raise RedFoxError('RedFox 请求超时，请稍后重试') from exc
    except requests.RequestException as exc:
        raise RedFoxError('连不上 RedFox：%s' % str(exc)[:120]) from exc

    try:
        payload = resp.json()
    except ValueError:
        if resp.status_code >= 400:
            message, code = _error_message({}, resp.status_code)
            raise RedFoxError(message, code=code, status=resp.status_code)
        raise RedFoxError('RedFox 返回的不是 JSON，请稍后重试')

    if resp.status_code >= 400:
        message, code = _error_message(payload, resp.status_code)
        raise RedFoxError(message, code=code, status=resp.status_code)
    return _unwrap(payload)


def post(path: str, body: dict, **kwargs):
    return request('POST', path, json_body=body, **kwargs)


def get(path: str, params: dict | None = None, **kwargs):
    return request('GET', path, params=params, **kwargs)
