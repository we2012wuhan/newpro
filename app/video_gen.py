# -*- coding: utf-8 -*-
"""
AI 文生视频（火山方舟 / Seedance）
=================================
页面在 /video-gen，接口都在 /video-gen/api/*。

和「视频小工具」的分工
----------------------
视频小工具是本地 ffmpeg 处理，不联网。
文生视频要把提示词发给火山方舟，由远端模型生成，按秒计费；
产物生成后立即下载到本机，页面只访问本站的鉴权地址。

为什么是异步任务
----------------
一条 5 秒视频也要几十秒到几分钟。浏览器长时间等一个请求很容易
被代理或用户刷新打断，所以：
  POST /video-gen/api/jobs          -> 落 queued，返回 job_id
  GET  /video-gen/api/jobs/{id}     -> 轮询 queued / running / succeeded / failed
  GET  /video-gen/api/jobs/{id}/file -> 鉴权后播放或下载

额度按「秒」记在独立账本 video_gen_usage：
提交时就在同一事务里占用，失败、删除、TTL 清理都不返还，
防止反复失败或删任务绕过每日预算。

重启恢复
--------
running 且已经有 remote_task_id 的任务，只重新查询同一个远端任务，
绝不重新创建（否则会二次扣费）；没有远端 ID 的极小窗口直接失败，
并提示用户先去方舟控制台核对账单。
"""
from __future__ import annotations

import hashlib
import ipaddress
import os
import re
import shutil
import socket
import threading
import time
from pathlib import Path
from urllib.parse import quote, urljoin, urlparse

import requests
from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from starlette.concurrency import run_in_threadpool

from . import model_config
from . import storage

router = APIRouter()

TOOL = 'video-gen'
MAX_PROMPT = 2000
DEFAULT_DAILY_SECONDS = 60
DEFAULT_TTL_DAYS = 7
DEFAULT_MAX_MB = 400
DEFAULT_MAX_ACTIVE = 3
DEFAULT_POLL_TIMEOUT = 1500
DEFAULT_POLL_INTERVAL = 5
DEFAULT_PRICE_480 = 0.44
DEFAULT_PRICE_720 = 0.99

DURATIONS = (4, 5, 6, 8, 10, 15, 20, 30)
RESOLUTIONS = {
    '480p': {'label': '480p 草稿', 'hint': '便宜、出片快，适合试提示词'},
    '720p': {'label': '720p 成片', 'hint': '更清晰，价格约 480p 的 2.25 倍'},
}
RATIOS = {
    '16:9': {'label': '16:9 横屏', 'hint': 'B站、YouTube、电脑'},
    '9:16': {'label': '9:16 竖屏', 'hint': '抖音、小红书、视频号'},
    '1:1': {'label': '1:1 方形', 'hint': '朋友圈、信息流'},
    '4:3': {'label': '4:3 横屏', 'hint': '偏复古、纪录片'},
    '3:4': {'label': '3:4 竖屏', 'hint': '小红书封面感'},
    '21:9': {'label': '21:9 宽银幕', 'hint': '电影感横向构图'},
    'adaptive': {'label': '自适应', 'hint': '让模型按内容决定'},
}

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'video-gen.html'
_JOB_ID_RE = re.compile(r'^[0-9a-f]{32}$')
_REMOTE_ID_RE = re.compile(r'^[A-Za-z0-9._:-]{1,200}$')
_FILE_NAME = 'output.mp4'
_DEFAULT_DOWNLOAD_HOSTS = (
    'volces.com', 'volcengine.com', 'byteimg.com', 'bytecdn.cn',
    'ibytedtos.com', 'bytedance.com',
)


class VideoGenError(RuntimeError):
    """能直接展示给用户的一句话错误。"""


class _QueryRetry(RuntimeError):
    """查询接口的临时故障，继续轮询直到总超时。"""


class _DownloadRetry(RuntimeError):
    """下载的临时网络故障，有限次重试。"""


def _user(request: Request) -> str:
    return getattr(request.state, 'user', '') or ''


def _env_int(name: str, default: int, low: int, high: int) -> int:
    raw = (os.environ.get(name) or '').strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return min(high, max(low, value))


def _daily_limit() -> int:
    return _env_int('VIDEO_GEN_DAILY_SECONDS', DEFAULT_DAILY_SECONDS, 1, 3600)


def _ttl_days() -> int:
    return _env_int('VIDEO_GEN_TTL_DAYS', DEFAULT_TTL_DAYS, 1, 30)


def _max_bytes() -> int:
    return _env_int('VIDEO_GEN_MAX_MB', DEFAULT_MAX_MB, 50, 2048) * 1024 * 1024


def _max_active() -> int:
    return _env_int('VIDEO_GEN_MAX_ACTIVE', DEFAULT_MAX_ACTIVE, 1, 10)


def _poll_timeout() -> int:
    return _env_int('VIDEO_GEN_POLL_TIMEOUT', DEFAULT_POLL_TIMEOUT, 60, 3600)


def _poll_interval() -> int:
    return _env_int('VIDEO_GEN_POLL_INTERVAL', DEFAULT_POLL_INTERVAL, 3, 20)


def _today_start() -> str:
    return time.strftime('%Y-%m-%d 00:00:00')


def _cutoff(days: int) -> str:
    return time.strftime('%Y-%m-%d %H:%M:%S',
                         time.localtime(time.time() - days * 86400))


def _short(value, limit: int = 300) -> str:
    return re.sub(r'\s+', ' ', str(value or '')).strip()[:limit]


def _text(value, limit: int) -> str:
    text = str(value or '')
    text = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', text).strip()
    return text[:limit]


def _truthy(value, default: bool) -> bool:
    if value is None or value == '':
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    text = str(value).strip().lower()
    if text in ('1', 'true', 'yes', 'on', '开', '是'):
        return True
    if text in ('0', 'false', 'no', 'off', '关', '否'):
        return False
    raise ValueError('开关参数格式不正确')


def _video_root() -> Path:
    raw = (os.environ.get('VIDEO_GEN_DIR') or '').strip()
    if raw:
        return Path(raw).expanduser().resolve()
    return storage.db_path().resolve().parent / 'generated' / 'video-gen'


def _user_key(user: str) -> str:
    return hashlib.sha256(('video-gen:' + str(user)).encode('utf-8')).hexdigest()[:16]


def _job_dir(user: str, job_id: str):
    if not _JOB_ID_RE.match(str(job_id or '')):
        return None
    return _video_root() / _user_key(user) / str(job_id)


def _remove_dir(path) -> None:
    if path:
        shutil.rmtree(str(path), ignore_errors=True)


# ---------------------------------------------------------------
# 参数校验
# ---------------------------------------------------------------
def _clean_job_body(body) -> dict:
    if not isinstance(body, dict):
        raise ValueError('请求格式不正确')

    prompt = _text(body.get('prompt'), MAX_PROMPT)
    if len(prompt) < 3:
        raise ValueError('提示词太短了。至少写清「主体 + 一个动作 + 场景」，'
                         '5 秒建议 60–150 字。')
    if len(str(body.get('prompt') or '')) > MAX_PROMPT:
        raise ValueError('提示词最多 %d 字，请拆成更短的镜头再生成。' % MAX_PROMPT)

    ratio = str(body.get('ratio') or '16:9').strip()
    if ratio not in RATIOS:
        raise ValueError('不支持的比例')
    resolution = str(body.get('resolution') or '480p').strip().lower()
    if resolution not in RESOLUTIONS:
        raise ValueError('分辨率只支持 480p / 720p')

    raw_duration = body.get('duration', 5)
    try:
        duration = int(raw_duration)
    except (TypeError, ValueError):
        raise ValueError('时长必须是 4–30 之间的整数秒')
    if duration not in DURATIONS:
        raise ValueError('时长只能选 %s 秒'
                         % ' / '.join(str(item) for item in DURATIONS))

    model = str(body.get('model') or '').strip() or model_config.ark_video_model()
    if not model_config.ark_video_model_allowed(model):
        raise ValueError('不支持的视频模型')

    generate_audio = _truthy(body.get('generateAudio'), True)
    watermark = _truthy(body.get('watermark'), False)

    seed = 0
    raw_seed = body.get('seed')
    if raw_seed not in (None, '', 0, '0'):
        try:
            seed = int(raw_seed)
        except (TypeError, ValueError):
            raise ValueError('种子必须是 0–2147483647 之间的整数')
        if seed < 0 or seed > 2147483647:
            raise ValueError('种子必须是 0–2147483647 之间的整数')

    return {
        'prompt': prompt,
        'ratio': ratio,
        'resolution': resolution,
        'duration': duration,
        'generate_audio': generate_audio,
        'watermark': watermark,
        'seed': seed,
        'model': model,
    }


# ---------------------------------------------------------------
# 火山方舟：创建 / 查询
# ---------------------------------------------------------------
def _provider_message(resp) -> str:
    try:
        payload = resp.json()
    except ValueError:
        payload = None
    message = ''
    if isinstance(payload, dict):
        error = payload.get('error')
        if isinstance(error, dict):
            message = error.get('message') or error.get('code') or ''
        elif error:
            message = str(error)
        if not message:
            message = payload.get('message') or payload.get('msg') or ''
    if not message:
        message = getattr(resp, 'text', '') or ''
    return _short(message) or '服务商没有返回具体原因'


def _provider_failure(resp, action: str = '请求') -> VideoGenError:
    status = getattr(resp, 'status_code', 0)
    detail = _provider_message(resp)
    if status in (401, 403):
        return VideoGenError(
            '火山方舟鉴权失败（HTTP %d）：检查 ARK_API_KEY / ARK_VIDEO_API_KEY '
            '是否有效、视频模型是否已开通。%s' % (status, detail))
    if status == 429:
        return VideoGenError('火山方舟限流或额度不足（HTTP 429）：%s' % detail)
    if status == 400:
        return VideoGenError('火山方舟拒绝了这次%s（HTTP 400）：%s' % (action, detail))
    return VideoGenError('火山方舟返回异常（HTTP %d）：%s' % (status, detail))


def _create_headers() -> dict:
    key = model_config.ark_video_key()
    if not key:
        raise VideoGenError(model_config.video_gen_missing_hint())
    return {'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'}


def _ark_create(job: dict) -> str:
    """提交视频任务，返回方舟的任务编号。超时不自动重试，避免重复计费。"""
    endpoint = model_config.ark_video_base() + '/contents/generations/tasks'
    body = {
        'model': job.get('model') or model_config.ark_video_model(),
        'content': [{'type': 'text', 'text': job['prompt']}],
        'resolution': job.get('resolution') or '480p',
        'ratio': job.get('ratio') or '16:9',
        'duration': int(job.get('duration') or 5),
        'generate_audio': bool(job.get('generate_audio')),
        'watermark': bool(job.get('watermark')),
        'output_format': 'mp4',
    }
    seed = int(job.get('seed') or 0)
    if seed:
        body['seed'] = seed
    try:
        resp = requests.post(endpoint, json=body, headers=_create_headers(),
                             timeout=(10, 60))
    except requests.Timeout as exc:
        raise VideoGenError('向火山方舟提交任务超时；可能已经产生费用，'
                            '请先到方舟控制台核对，再决定是否重新生成。') from exc
    except requests.RequestException as exc:
        raise VideoGenError('连不上火山方舟接口：%s' % _short(exc)) from exc

    if not 200 <= resp.status_code < 300:
        raise _provider_failure(resp, '提交')

    try:
        payload = resp.json()
    except ValueError as exc:
        raise VideoGenError('火山方舟返回的不是 JSON，请稍后重试') from exc
    if not isinstance(payload, dict):
        raise VideoGenError('火山方舟返回格式不正确')
    if payload.get('error'):
        raise VideoGenError('火山方舟返回错误：%s' % _provider_message(resp))

    task_id = payload.get('id') or payload.get('task_id')
    if not task_id:
        data = payload.get('data')
        if isinstance(data, dict):
            task_id = data.get('id') or data.get('task_id')
    task_id = str(task_id or '').strip()
    if not _REMOTE_ID_RE.match(task_id):
        raise VideoGenError('火山方舟没有返回可识别的任务编号')
    return task_id


def _ark_query(remote_id: str) -> dict:
    endpoint = (model_config.ark_video_base()
                + '/contents/generations/tasks/' + quote(remote_id, safe=''))
    try:
        resp = requests.get(endpoint, headers=_create_headers(), timeout=(10, 30))
    except (requests.Timeout, requests.ConnectionError) as exc:
        raise _QueryRetry('查询方舟任务超时：%s' % _short(exc)) from exc
    except requests.RequestException as exc:
        raise _QueryRetry('查询方舟任务失败：%s' % _short(exc)) from exc

    status = int(getattr(resp, 'status_code', 0) or 0)
    if status >= 500 or status == 429:
        raise _QueryRetry('方舟查询暂时不可用（HTTP %d）' % status)
    if status == 404:
        raise VideoGenError('方舟查不到这个任务（HTTP 404），可能已经过期，请重新生成。')
    if not 200 <= status < 300:
        raise _provider_failure(resp, '查询')

    try:
        payload = resp.json()
    except ValueError as exc:
        raise _QueryRetry('方舟返回了无法解析的 JSON') from exc
    if not isinstance(payload, dict):
        raise _QueryRetry('方舟返回格式不正确')
    if payload.get('error'):
        raise VideoGenError('方舟查询返回错误：%s' % _provider_message(resp))
    return payload


def _payload_status(payload: dict) -> str:
    status = payload.get('status')
    if not status:
        data = payload.get('data')
        if isinstance(data, dict):
            status = data.get('status')
    return str(status or '').strip().lower()


def _video_url_from(payload: dict) -> str:
    """视频地址防御式读取：content 可能是对象或数组，兜底几个常见位置。"""
    content = payload.get('content')
    if isinstance(content, dict):
        url = content.get('video_url') or content.get('url')
        if url:
            return str(url)
    elif isinstance(content, list):
        for item in content:
            if isinstance(item, dict):
                url = item.get('video_url') or item.get('url')
                if url:
                    return str(url)
    for key in ('video_url', 'url'):
        if payload.get(key):
            return str(payload[key])
    for key in ('data', 'output'):
        item = payload.get(key)
        if isinstance(item, dict):
            url = item.get('video_url') or item.get('url')
            if url:
                return str(url)
    return ''


def _failure_detail(payload: dict) -> str:
    error = payload.get('error')
    if isinstance(error, dict):
        text = ' '.join(str(error.get(key) or '')
                        for key in ('code', 'message'))
    elif error:
        text = str(error)
    else:
        text = str(payload.get('message') or payload.get('msg') or '')
    return _short(text) or '方舟没有返回失败原因'


def _failure_text(detail: str) -> str:
    low = detail.lower()
    if 'sensitive' in low or 'content' in low or 'risk' in low:
        return '内容可能没有通过方舟审核，请减少敏感主体或改写描述后重试。'
    if 'quota' in low or 'insufficient' in low or 'balance' in low:
        return '方舟账户额度或余额不足，请先到控制台充值。'
    return '方舟生成失败：' + detail


def _poll_remote(job: dict, remote_id: str) -> str:
    """轮询同一个远端任务，返回视频地址。临时错误继续等，直到总超时。"""
    deadline = time.monotonic() + _poll_timeout()
    interval = _poll_interval()
    wait_seconds = max(30, int(job.get('duration') or 5) * 6)
    while True:
        if time.monotonic() > deadline:
            raise VideoGenError(
                '等待方舟生成超时（约 %d 分钟）。任务可能仍停在方舟侧，'
                '请先到控制台核对，不要立刻重复提交，避免重复扣费。'
                % max(1, _poll_timeout() // 60))
        try:
            payload = _ark_query(remote_id)
        except _QueryRetry:
            time.sleep(interval)
            continue

        status = _payload_status(payload)
        if status == 'succeeded':
            url = _video_url_from(payload)
            if not url:
                raise VideoGenError('方舟显示任务成功，但没有返回视频地址。')
            return url
        if status in ('failed', 'cancelled', 'expired'):
            if status == 'cancelled':
                raise VideoGenError('方舟任务已取消。')
            if status == 'expired':
                raise VideoGenError('方舟任务已过期，请重新生成。')
            raise VideoGenError(_failure_text(_failure_detail(payload)))

        elapsed = time.monotonic() - (deadline - _poll_timeout())
        if status == 'queued':
            storage.video_gen_job_update(job['id'], {
                'stage': 'queued_remote', 'progress': 15,
            })
        else:
            progress = min(85, 35 + int(elapsed / wait_seconds * 50))
            storage.video_gen_job_update(job['id'], {
                'stage': 'generating', 'progress': max(35, progress),
            })
        time.sleep(interval)


# ---------------------------------------------------------------
# 下载：只允许 https + 公开 CDN 域名 + 公网 IP
# ---------------------------------------------------------------
def _download_hosts() -> tuple:
    raw = (os.environ.get('VIDEO_GEN_DOWNLOAD_HOSTS') or '').strip()
    hosts = list(_DEFAULT_DOWNLOAD_HOSTS)
    if raw:
        hosts.extend(part.strip().lower().lstrip('.') for part in
                     re.split(r'[,;，；\s]+', raw) if part.strip())
    seen = []
    for host in hosts:
        if host and host not in seen:
            seen.append(host)
    return tuple(seen)


def _assert_public_host(host: str) -> None:
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise VideoGenError('视频下载域名解析失败：%s' % _short(exc)) from exc
    if not infos:
        raise VideoGenError('视频下载域名没有可用地址。')
    for info in infos:
        addr = info[4][0]
        try:
            ip = ipaddress.ip_address(addr)
        except ValueError:
            continue
        if (ip.is_private or ip.is_loopback or ip.is_link_local
                or ip.is_multicast or ip.is_reserved or ip.is_unspecified):
            raise VideoGenError('视频下载地址指向了内网，已拒绝。')


def _assert_download_url(url: str) -> str:
    parsed = urlparse(str(url or ''))
    if parsed.scheme.lower() != 'https':
        raise VideoGenError('视频下载地址不是 HTTPS，已拒绝。')
    if parsed.username or parsed.password:
        raise VideoGenError('视频下载地址包含账号信息，已拒绝。')
    host = (parsed.hostname or '').lower().rstrip('.')
    if not host:
        raise VideoGenError('视频下载地址缺少域名。')
    allowed = any(host == item or host.endswith('.' + item)
                  for item in _download_hosts())
    if not allowed:
        raise VideoGenError('视频下载域名不在白名单内：%s' % host[:120])
    _assert_public_host(host)
    return url


def _download_once(url: str, part: Path, cap: int) -> int:
    current = url
    resp = None
    for _hop in range(4):
        _assert_download_url(current)
        try:
            resp = requests.get(current, stream=True, timeout=(10, 120),
                                allow_redirects=False)
        except (requests.Timeout, requests.ConnectionError) as exc:
            raise _DownloadRetry('下载视频超时：%s' % _short(exc)) from exc
        except requests.RequestException as exc:
            raise _DownloadRetry('下载视频失败：%s' % _short(exc)) from exc

        status = int(resp.status_code or 0)
        if status in (301, 302, 303, 307, 308):
            location = resp.headers.get('Location') or ''
            resp.close()
            if not location:
                raise VideoGenError('视频下载重定向缺少地址。')
            current = urljoin(current, location)
            continue
        if status >= 500 or status == 429:
            resp.close()
            raise _DownloadRetry('视频下载暂时不可用（HTTP %d）' % status)
        if status != 200:
            resp.close()
            raise VideoGenError('视频下载失败（HTTP %d）' % status)
        break
    else:
        raise VideoGenError('视频下载重定向次数过多。')

    try:
        raw_length = resp.headers.get('Content-Length') or '0'
        try:
            declared = int(raw_length)
        except ValueError:
            declared = 0
        if declared > cap:
            raise VideoGenError('生成视频超过 %d MB 上限，已放弃保存。'
                                % (cap // 1048576))

        ctype = (resp.headers.get('Content-Type') or '').split(';', 1)[0].strip().lower()
        if ctype and not (ctype.startswith('video/')
                          or ctype == 'application/octet-stream'):
            raise VideoGenError('视频地址返回了非视频内容（%s）。' % ctype[:60])

        size = 0
        with part.open('wb') as output:
            for chunk in resp.iter_content(1024 * 1024):
                if not chunk:
                    continue
                size += len(chunk)
                if size > cap:
                    raise VideoGenError('生成视频超过 %d MB 上限，已放弃保存。'
                                        % (cap // 1048576))
                output.write(chunk)
        if size <= 0:
            raise VideoGenError('方舟返回了空视频。')
        return size
    except requests.RequestException as exc:
        raise _DownloadRetry('下载视频中断：%s' % _short(exc)) from exc
    finally:
        resp.close()


def _download_video(url: str, dest: Path) -> int:
    cap = _max_bytes()
    part = dest.with_name(dest.name + '.part')
    last = '下载视频失败'
    for attempt in range(3):
        part.unlink(missing_ok=True)
        try:
            size = _download_once(url, part, cap)
            os.replace(part, dest)
            return size
        except _DownloadRetry as exc:
            part.unlink(missing_ok=True)
            last = str(exc)
            if attempt < 2:
                time.sleep(2 * (attempt + 1))
        except VideoGenError:
            part.unlink(missing_ok=True)
            raise
        except OSError as exc:
            part.unlink(missing_ok=True)
            raise VideoGenError('保存视频失败：%s' % _short(exc)) from exc
    raise VideoGenError('%s（已重试 3 次）。生成链接约 24 小时有效，'
                        '可以稍后重新查询任务。' % last)


# ---------------------------------------------------------------
# 后台任务
# ---------------------------------------------------------------
def _remember_history(job: dict, size: int) -> None:
    payload = {
        'jobId': job['id'],
        'prompt': job.get('prompt') or '',
        'ratio': job.get('ratio') or '16:9',
        'resolution': job.get('resolution') or '480p',
        'duration': int(job.get('duration') or 0),
        'generateAudio': bool(job.get('generate_audio')),
        'watermark': bool(job.get('watermark')),
        'seed': int(job.get('seed') or 0),
        'model': job.get('model') or '',
        'fileName': _FILE_NAME,
        'fileSize': int(size or 0),
    }
    try:
        storage.add_record(TOOL, job['user'], (job.get('prompt') or '')[:80], payload)
    except storage.StorageUnavailable:
        # 任务已经成功，历史写不进去不影响成品播放。
        pass


def _process_job(job: dict) -> None:
    user = job['user']
    job_id = job['id']
    folder = _job_dir(user, job_id)
    if not folder:
        raise VideoGenError('任务编号异常。')
    folder.mkdir(parents=True, exist_ok=True)

    try:
        free = shutil.disk_usage(str(folder)).free
    except OSError:
        free = 0
    if free and free < _max_bytes() + 64 * 1024 * 1024:
        raise VideoGenError('服务器磁盘空间不足，请先清理旧视频。')

    remote_id = str(job.get('remote_task_id') or '').strip()
    if remote_id:
        storage.video_gen_job_update(job_id, {
            'stage': 'resuming', 'progress': 12,
        })
    else:
        storage.video_gen_job_update(job_id, {
            'stage': 'creating', 'progress': 12,
        })
        remote_id = _ark_create(job)
        storage.video_gen_job_update(job_id, {
            'remote_task_id': remote_id,
            'stage': 'queued_remote', 'progress': 15,
        })
        job['remote_task_id'] = remote_id

    url = _poll_remote(job, remote_id)
    storage.video_gen_job_update(job_id, {
        'stage': 'downloading', 'progress': 90,
    })
    target = folder / _FILE_NAME
    size = _download_video(url, target)
    if not target.is_file() or not target.resolve().is_relative_to(folder.resolve()):
        raise VideoGenError('生成的视频文件异常。')

    storage.video_gen_job_update(job_id, {
        'status': 'succeeded',
        'stage': 'done',
        'progress': 100,
        'file_name': _FILE_NAME,
        'file_size': int(size),
        'error': '',
        'finished_at': storage.now_str(),
    })
    job['file_size'] = size
    _remember_history(job, size)


_worker_lock = threading.Lock()
_worker_started = False
_recover_lock = threading.Lock()
_recovered = False


def _recover_once() -> None:
    global _recovered
    if _recovered:
        return
    with _recover_lock:
        if _recovered:
            return
        try:
            storage.video_gen_job_recover_running(
                '提交到方舟之前服务重启了；请先到方舟控制台核对账单，'
                '确认没有产生费用后再重新生成。')
        except storage.StorageUnavailable:
            return
        _recovered = True


def _worker_loop() -> None:
    while not _recovered:
        _recover_once()
        if not _recovered:
            time.sleep(2)

    while True:
        try:
            job = storage.video_gen_job_claim_next()
        except storage.StorageUnavailable:
            time.sleep(5)
            continue
        except Exception:
            time.sleep(2)
            continue
        if not job:
            time.sleep(1.2)
            continue
        try:
            _process_job(job)
        except VideoGenError as exc:
            _remove_dir(_job_dir(job['user'], job['id']))
            try:
                storage.video_gen_job_update(job['id'], {
                    'status': 'failed',
                    'stage': 'failed',
                    'error': _short(exc, 500),
                    'finished_at': storage.now_str(),
                })
            except Exception:
                pass
        except Exception as exc:                       # 兜底：别让线程静默死掉
            _remove_dir(_job_dir(job['user'], job['id']))
            try:
                storage.video_gen_job_update(job['id'], {
                    'status': 'failed',
                    'stage': 'failed',
                    'error': '生成失败：' + _short(exc, 400),
                    'finished_at': storage.now_str(),
                })
            except Exception:
                pass


def _ensure_worker() -> None:
    global _worker_started
    with _worker_lock:
        if _worker_started:
            return
        thread = threading.Thread(target=_worker_loop, name='video-gen-worker',
                                  daemon=True)
        thread.start()
        _worker_started = True


# ---------------------------------------------------------------
# 清理
# ---------------------------------------------------------------
def _cleanup_user(user: str) -> None:
    cutoff = _cutoff(_ttl_days())
    try:
        rows = storage.video_gen_job_expired(user, cutoff)
    except storage.StorageUnavailable:
        return
    for row in rows:
        if row.get('status') in ('queued', 'running'):
            continue
        try:
            if storage.video_gen_job_delete_finished(user, row['id']):
                _remove_dir(_job_dir(user, row['id']))
        except storage.StorageUnavailable:
            return


# ---------------------------------------------------------------
# 对外 JSON
# ---------------------------------------------------------------
def _public_file(job: dict) -> dict:
    if job.get('status') != 'succeeded' or not job.get('file_name'):
        return {}
    return {
        'url': '/video-gen/api/jobs/%s/file' % job['id'],
        'name': 'video-gen-%s.mp4' % str(job['id'])[:8],
        'size': int(job.get('file_size') or 0),
    }


def _public_job(job: dict) -> dict:
    return {
        'id': job['id'],
        'prompt': job.get('prompt') or '',
        'status': job.get('status') or 'queued',
        'stage': job.get('stage') or '',
        'progress': int(job.get('progress') or 0),
        'model': job.get('model') or '',
        'ratio': job.get('ratio') or '16:9',
        'resolution': job.get('resolution') or '480p',
        'duration': int(job.get('duration') or 0),
        'generateAudio': bool(job.get('generate_audio')),
        'watermark': bool(job.get('watermark')),
        'seed': int(job.get('seed') or 0),
        'error': job.get('error') or '',
        'file': _public_file(job),
        'createdAt': job.get('created_at') or '',
        'startedAt': job.get('started_at') or '',
        'finishedAt': job.get('finished_at') or '',
    }


# ---------------------------------------------------------------
# 页面与接口
# ---------------------------------------------------------------
@router.get('/video-gen', response_class=HTMLResponse)
def video_gen_page():
    if _TEMPLATE_FILE.exists():
        return HTMLResponse(_TEMPLATE_FILE.read_text(encoding='utf-8'))
    return HTMLResponse(
        '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
        '<body style="background:#0a0f1e;color:#e8edf7;font-family:system-ui">'
        '<h2>模板文件缺失</h2>'
        '<p>请确认 templates/video-gen.html 存在。</p>'
        '</body></html>'
    )


@router.get('/video-gen/api/status')
async def video_gen_status(request: Request):
    user = _user(request)
    _ensure_worker()
    ready = model_config.video_gen_ready()
    used = 0
    queued = 0
    storage_error = ''
    try:
        await run_in_threadpool(_cleanup_user, user)
        used = await run_in_threadpool(storage.video_gen_seconds_since, user, _today_start())
        queued = await run_in_threadpool(storage.video_gen_job_queued_count, user)
    except storage.StorageUnavailable as exc:
        storage_error = str(exc)
    return JSONResponse({
        'ok': True,
        'ready': ready,
        'missing': '' if ready else model_config.video_gen_missing_hint(),
        'model': model_config.ark_video_model(),
        'models': model_config.ark_video_models(),
        'dailyLimit': _daily_limit(),
        'usedToday': used,
        'remainingSeconds': max(0, _daily_limit() - used),
        'queued': queued,
        'ttlDays': _ttl_days(),
        'maxActive': _max_active(),
        'maxMb': _max_bytes() // 1048576,
        'durations': list(DURATIONS),
        'ratios': [{'key': key, 'label': item['label'], 'hint': item['hint']}
                   for key, item in RATIOS.items()],
        'resolutions': [{'key': key, 'label': item['label'], 'hint': item['hint']}
                        for key, item in RESOLUTIONS.items()],
        'prices': {'480p': DEFAULT_PRICE_480, '720p': DEFAULT_PRICE_720},
        'defaults': {
            'ratio': '16:9', 'resolution': '480p', 'duration': 5,
            'generateAudio': True, 'watermark': False,
        },
        'storageError': storage_error,
    })


@router.post('/video-gen/api/jobs')
async def create_job(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    try:
        data = _clean_job_body(body)
    except ValueError as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=400)

    if not model_config.video_gen_ready():
        return JSONResponse({'ok': False, 'message': model_config.video_gen_missing_hint()},
                            status_code=503)

    user = _user(request)
    try:
        await run_in_threadpool(_cleanup_user, user)
        active = await run_in_threadpool(storage.video_gen_job_active_count, user)
        if active >= _max_active():
            return JSONResponse({
                'ok': False,
                'message': '前面还有 %d 个任务在处理，等它结束再提交。' % active,
            }, status_code=409)

        job, used = await run_in_threadpool(
            storage.video_gen_job_add,
            user, data['prompt'], data['model'], data['ratio'],
            data['resolution'], data['duration'], data['generate_audio'],
            data['watermark'], data['seed'], _daily_limit(), _today_start(),
        )
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)

    if job is None:
        remaining = max(0, _daily_limit() - int(used))
        return JSONResponse({
            'ok': False,
            'message': '今天的视频额度不够了（已用 %d / %d 秒，剩余 %d 秒，'
                       '本次需要 %d 秒），明天再来或调整 VIDEO_GEN_DAILY_SECONDS。'
                       % (used, _daily_limit(), remaining, data['duration']),
        }, status_code=429)

    _ensure_worker()
    return JSONResponse({'ok': True, 'job': _public_job(job)}, status_code=202)


@router.get('/video-gen/api/jobs')
async def list_jobs(request: Request):
    user = _user(request)
    _ensure_worker()
    try:
        await run_in_threadpool(_cleanup_user, user)
        rows = await run_in_threadpool(storage.video_gen_job_list, user, 20)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    return JSONResponse({'ok': True, 'items': [_public_job(row) for row in rows]})


@router.get('/video-gen/api/jobs/{job_id}')
async def get_job(job_id: str, request: Request):
    user = _user(request)
    _ensure_worker()
    if not _JOB_ID_RE.match(str(job_id or '')):
        return JSONResponse({'ok': False, 'message': '任务不存在或已过期。'},
                            status_code=404)
    try:
        row = await run_in_threadpool(storage.video_gen_job_get, user, job_id)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    if not row:
        return JSONResponse({'ok': False, 'message': '任务不存在或已过期。'},
                            status_code=404)
    return JSONResponse({'ok': True, 'job': _public_job(row)})


@router.delete('/video-gen/api/jobs/{job_id}')
async def delete_job(job_id: str, request: Request):
    user = _user(request)
    if not _JOB_ID_RE.match(str(job_id or '')):
        return JSONResponse({'ok': False, 'message': '任务不存在或已过期。'},
                            status_code=404)
    try:
        row = await run_in_threadpool(storage.video_gen_job_get, user, job_id)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    if not row:
        return JSONResponse({'ok': False, 'message': '任务不存在或已过期。'},
                            status_code=404)
    if row.get('status') in ('queued', 'running'):
        return JSONResponse({'ok': False, 'message': '任务还在生成，等它结束再删。'},
                            status_code=409)
    try:
        changed = await run_in_threadpool(
            storage.video_gen_job_delete_finished, user, job_id)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    if not changed:
        return JSONResponse({'ok': False, 'message': '任务不存在或已过期。'},
                            status_code=404)
    _remove_dir(_job_dir(user, job_id))
    return JSONResponse({'ok': True})


@router.get('/video-gen/api/jobs/{job_id}/file')
async def get_job_file(job_id: str, request: Request):
    user = _user(request)
    if not _JOB_ID_RE.match(str(job_id or '')):
        return JSONResponse({'ok': False, 'message': '视频不存在。'}, status_code=404)
    try:
        row = await run_in_threadpool(storage.video_gen_job_get, user, job_id)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    if not row or row.get('status') != 'succeeded':
        return JSONResponse({'ok': False, 'message': '视频不存在或未生成完成。'},
                            status_code=404)
    if row.get('file_name') != _FILE_NAME:
        return JSONResponse({'ok': False, 'message': '视频文件异常。'}, status_code=404)
    folder = _job_dir(user, job_id)
    if not folder:
        return JSONResponse({'ok': False, 'message': '视频不存在。'}, status_code=404)
    target = (folder / _FILE_NAME).resolve()
    if not target.is_file() or not target.is_relative_to(folder.resolve()):
        return JSONResponse({'ok': False, 'message': '视频文件已丢失。'}, status_code=404)
    name = 'video-gen-%s.mp4' % str(job_id)[:8]
    return FileResponse(
        target,
        media_type='video/mp4',
        headers={
            'Content-Disposition': "inline; filename*=UTF-8''" + quote(name),
            'Cache-Control': 'private, max-age=3600',
        },
    )
