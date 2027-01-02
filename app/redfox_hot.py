# -*- coding: utf-8 -*-
"""RedFox 视频平台热点通道：给联网搜索提供“平台热帖”来源。

复用 content_lab 里现成的平台映射、payload 生成、归一化和机会打分，
但缓存、预算、账本和内容实验室分开：
  - 缓存写 content_lab_cache，key 前缀 ws-video:，默认 6 小时；
  - 预算读 WEB_SEARCH_VIDEO_BUDGET（元/天，0 表示不设上限）；
  - 账本写 content_lab_calls，interface 用 WS_ 前缀，方便单独统计。
所谓“热点” = 关键词 + 近 N 天 + 按互动/新鲜度排序，不是平台官方热榜。
"""
from __future__ import annotations

import hashlib
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import date, timedelta

from . import content_lab as lab
from . import redfox_client
from . import storage

VIDEO_PLATFORMS = {
    'xiaohongshu': '小红书',
    'douyin': '抖音',
    'bilibili': 'B站',
    'weibo': '微博',
    'kuaishou': '快手',
    'shipinhao': '视频号',
}
DEFAULT_PLATFORMS = ('xiaohongshu', 'douyin', 'bilibili')
PLATFORM_MAX = 3
LIMIT_DEFAULT = 8
DAYS_DEFAULT = 7
CACHE_HOURS_DEFAULT = 6
BUDGET_DEFAULT = 1.0
_TOTAL_TIMEOUT = 18.0
_PER_TIMEOUT = 15.0


class VideoHotError(RuntimeError):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.message = str(message)
        self.status = int(status)


def _env_float(name, default):
    try:
        return float((os.environ.get(name) or '').strip() or default)
    except ValueError:
        return default


def budget() -> float:
    return max(0.0, min(_env_float('WEB_SEARCH_VIDEO_BUDGET', BUDGET_DEFAULT), 100.0))


def cache_hours() -> int:
    try:
        value = int(float((os.environ.get('WEB_SEARCH_VIDEO_CACHE_HOURS') or '').strip()
                          or CACHE_HOURS_DEFAULT))
    except ValueError:
        value = CACHE_HOURS_DEFAULT
    return max(1, min(value, 72))


def ready() -> bool:
    return redfox_client.ready()


def clean_platforms(values) -> list:
    out = []
    for value in values or []:
        key = str(value or '').strip().lower()
        if key in VIDEO_PLATFORMS and key not in out:
            out.append(key)
    if not out:
        out = list(DEFAULT_PLATFORMS)
    return out[:PLATFORM_MAX]


def estimate_cost(platforms=None) -> float:
    total = 0.0
    for key in clean_platforms(platforms):
        spec = lab.PLATFORM_SPECS.get(key) or {}
        info = lab.INTERFACES.get(spec.get('search') or '')
        if info:
            total += float(info[2])
    return round(total, 4)


def _cache_key(platform, keyword, days, limit):
    raw = json.dumps({'k': keyword, 'd': days, 'n': limit},
                     ensure_ascii=False, sort_keys=True)
    digest = hashlib.sha256(raw.encode('utf-8')).hexdigest()[:32]
    return 'ws-video:%s:%s' % (platform, digest)


def _expires_at():
    return time.strftime('%Y-%m-%d %H:%M:%S',
                         time.localtime(time.time() + cache_hours() * 3600))


def _budget_guard(user, cost):
    limit = budget()
    if limit <= 0:
        return
    try:
        spent = storage.web_video_usage_today(user)['cost']
    except storage.StorageUnavailable:
        return
    if spent + cost > limit + 1e-6:
        raise VideoHotError(
            '今天联网搜索的视频热点预算已用完（约 ¥%.2f / ¥%.2f），'
            '这次先只查网页资料。明天再试，或调整 WEB_SEARCH_VIDEO_BUDGET。'
            % (spent, limit), 429)


def _slim(item):
    """只留联网搜索用得到的字段，缓存体积小、下游好映射。"""
    return {
        'platform': item.get('platform') or '',
        'platformLabel': item.get('platformLabel') or '',
        'itemId': item.get('itemId') or '',
        'title': item.get('title') or '',
        'desc': (item.get('desc') or '')[:900],
        'url': item.get('url') or '',
        'author': item.get('author') or '',
        'followers': int(item.get('followers') or 0),
        'metrics': item.get('metrics') or {},
        'publishedAt': item.get('publishedAt') or '',
        'score': item.get('score') or 0,
        'reasons': item.get('reasons') or [],
    }


def _fetch_one(user, platform, keyword, days, limit, refresh):
    spec = lab.PLATFORM_SPECS[platform]
    interface, path, cost = lab.INTERFACES[spec['search']]
    key = _cache_key(platform, keyword, days, limit)
    if not refresh:
        try:
            hit = storage.content_lab_cache_get(user, key)
        except storage.StorageUnavailable:
            hit = None
        if hit and isinstance(hit.get('payload'), dict):
            payload = hit['payload']
            return ({
                'platform': platform,
                'label': VIDEO_PLATFORMS[platform],
                'items': payload.get('items') or [],
                'cached': True,
                'cost': 0.0,
            }, '')
    today = date.today()
    start = (today - timedelta(days=max(1, days) - 1)).isoformat()
    body = lab._radar_payload(platform, keyword, days, limit, start, today.isoformat())
    try:
        data = redfox_client.post(path, body, timeout=(8, _PER_TIMEOUT))
    except redfox_client.RedFoxError as exc:
        try:
            storage.content_lab_call_add(user, 'WS_' + interface,
                                         '联网搜索·%s热点' % VIDEO_PLATFORMS[platform],
                                         0, 'error', str(exc))
        except Exception:
            pass
        return (None, str(exc)[:160])
    items = [_slim(item) for item in lab._radar_items(data, platform, keyword, limit)]
    try:
        storage.content_lab_call_add(user, 'WS_' + interface,
                                     '联网搜索·%s热点' % VIDEO_PLATFORMS[platform], cost)
        storage.content_lab_cache_put(
            user, key,
            {'items': items, 'platform': platform, 'keyword': keyword, 'days': days},
            _expires_at())
    except storage.StorageUnavailable:
        pass
    return ({
        'platform': platform,
        'label': VIDEO_PLATFORMS[platform],
        'items': items,
        'cached': False,
        'cost': cost,
    }, '')


def search(user, keyword, platforms=None, days=DAYS_DEFAULT,
           limit=LIMIT_DEFAULT, refresh=False):
    """并行抓几个平台近 N 天的热帖；单平台失败不影响其它平台。"""
    keyword = str(keyword or '').strip()[:120]
    if not keyword:
        return [], {'platforms': [], 'cost': 0.0, 'cached': [], 'errors': []}
    try:
        days = max(1, min(int(days or DAYS_DEFAULT), 30))
        limit = max(1, min(int(limit or LIMIT_DEFAULT), 20))
    except (TypeError, ValueError):
        days, limit = DAYS_DEFAULT, LIMIT_DEFAULT
    keys = clean_platforms(platforms)
    if not keys:
        return [], {'platforms': [], 'cost': 0.0, 'cached': [], 'errors': []}

    # 先按“最坏情况”整体查一次预算，避免三个平台并发各自都通过。
    _budget_guard(user, estimate_cost(keys))

    pool = ThreadPoolExecutor(max_workers=len(keys))
    futures = {pool.submit(_fetch_one, user, key, keyword, days, limit, refresh): key
               for key in keys}
    results = []
    errors = []
    done, pending = wait(futures, timeout=_TOTAL_TIMEOUT)
    for future in pending:
        errors.append('%s：请求超时' % VIDEO_PLATFORMS[futures[future]])
    for future in done:
        label = VIDEO_PLATFORMS[futures[future]]
        try:
            result, error = future.result()
        except VideoHotError as exc:
            errors.append('%s：%s' % (label, exc.message))
            continue
        except Exception as exc:  # noqa: BLE001 - 单平台失败不拖垮整体
            errors.append('%s：%s' % (label, str(exc)[:120]))
            continue
        if error:
            errors.append('%s：%s' % (label, error))
        elif result:
            results.append(result)
    pool.shutdown(wait=False)

    merged = []
    seen = set()
    for result in results:
        for item in result['items']:
            item_id = item.get('itemId') or item.get('url')
            if not item_id or item_id in seen:
                continue
            seen.add(item_id)
            merged.append(item)
    merged.sort(key=lambda row: -float(row.get('score') or 0))
    meta = {
        'platforms': [VIDEO_PLATFORMS[r['platform']] for r in results],
        'cost': round(sum(float(r.get('cost') or 0) for r in results), 4),
        'cached': [VIDEO_PLATFORMS[r['platform']] for r in results if r.get('cached')],
        'errors': errors,
    }
    return merged, meta
