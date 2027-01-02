# -*- coding: utf-8 -*-
"""RedFox 库检索通道：给联网搜索「RedFox库」模式按选中的单个平台匹配内容。

只开放小红书 / 抖音 / B站 三个平台，每次提问只查选中的那一个平台（只调用一次
接口，约 ¥0.04–0.06），避免整库并行调用十几次产生高额费用。
复用 content_lab 里现成的平台映射、payload 生成、归一化和机会打分，
但缓存、预算、账本都和内容实验室 / 视频热点分开：
  - 缓存写 content_lab_cache，key 前缀 ws-redfox:，默认 6 小时；
  - 预算读 WEB_SEARCH_REDFOX_BUDGET（元/天，0 表示不设上限）；
  - 账本写 content_lab_calls，interface 用 RF: 前缀，方便单独统计。
所谓“匹配” = 关键词在该平台公开内容里的搜索结果，只代表传播热度，不是权威事实来源。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
from datetime import date, timedelta

from . import content_lab as lab
from . import redfox_client
from . import storage

PLATFORMS = {
    'xiaohongshu': '小红书',
    'douyin': '抖音',
    'bilibili': 'B站',
}
DEFAULT_PLATFORM = 'xiaohongshu'
LIMIT_DEFAULT = 10
DAYS_DEFAULT = 30
CACHE_HOURS_DEFAULT = 6
BUDGET_DEFAULT = 3.0
_PER_TIMEOUT = 20.0

_PREFIX_TOKENS = (
    '请帮我', '请帮忙', '麻烦你', '帮我', '帮忙', '麻烦', '请', '我想知道', '想知道',
    '我想找', '我想', '我要', '关于', '最近', '近期', '最新', '目前', '现在', '今天',
    '有哪些', '有什么', '是什么', '搜索一下', '搜索', '搜一下', '搜下', '搜搜',
    '查一下', '查下', '查找', '查询', '找一下', '找找', '看看', '看一下', '看下',
    '匹配一下',
    '小红书上', '抖音上', '快手上', '视频号上', 'B站上', 'b站上', '哔哩哔哩上',
    '公众号上', '今日头条上', '微博上', '知乎上', '百家号上', 'TikTok上', 'YouTube上',
    'Instagram上', 'X上',
)
_SUFFIX_TOKENS = (
    '相关的资料', '相关内容', '相关的内容', '相关的帖子', '相关的视频', '相关的文章',
    '相关的结果', '相关的信息', '的资料', '的内容', '的帖子', '的图片', '的结果',
    '的文章', '的视频', '的信息', '有哪些', '有什么', '是什么', '怎么样', '怎么办',
    '怎么', '如何', '吗', '呢',
)
_EDGE_CHARS = ' \t\r\n，,。.；;：:、！!？?"\'“”‘’「」『』【】()（）《》'
_KEYWORD_MAX = 60


class RedFoxLibraryError(RuntimeError):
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
    return max(0.0, min(_env_float('WEB_SEARCH_REDFOX_BUDGET', BUDGET_DEFAULT), 100.0))


def cache_hours() -> int:
    try:
        value = int(float((os.environ.get('WEB_SEARCH_REDFOX_CACHE_HOURS') or '').strip()
                          or CACHE_HOURS_DEFAULT))
    except ValueError:
        value = CACHE_HOURS_DEFAULT
    return max(1, min(value, 72))


def ready() -> bool:
    return redfox_client.ready()


def missing_hint() -> str:
    return redfox_client.missing_hint()


def clean_platform(value) -> str:
    """只允许小红书 / 抖音 / B站；未传或非法值退回默认的小红书。"""
    key = str(value or '').strip().lower()
    return key if key in PLATFORMS else DEFAULT_PLATFORM


def platform_costs() -> dict:
    costs = {}
    for key in PLATFORMS:
        spec = lab.PLATFORM_SPECS.get(key) or {}
        info = lab.INTERFACES.get(spec.get('search') or '')
        costs[key] = round(float(info[2]), 4) if info else 0.0
    return costs


def estimate_cost(platform=None) -> float:
    return float(platform_costs().get(clean_platform(platform), 0.0))


def extract_keyword(message, limit: int = _KEYWORD_MAX) -> str:
    """把用户的提问句削成适合平台搜索的关键词；削完为空就退回原文。"""
    raw = str(message or '')
    text = re.sub(r'https?://\S+', ' ', raw)
    text = re.sub(r'\s+', ' ', text).strip(_EDGE_CHARS)
    changed = True
    while changed and text:
        changed = False
        for token in _PREFIX_TOKENS:
            if text.startswith(token) and len(text) > len(token):
                text = text[len(token):].lstrip(_EDGE_CHARS)
                changed = True
                break
        if changed:
            continue
        for token in _SUFFIX_TOKENS:
            if text.endswith(token) and len(text) > len(token):
                text = text[:-len(token)].rstrip(_EDGE_CHARS)
                changed = True
                break
    text = re.sub(r'\s+', ' ', text).strip(_EDGE_CHARS)
    if not text:
        text = re.sub(r'\s+', ' ', raw).strip()
    return text[:max(1, int(limit or _KEYWORD_MAX))]


def _cache_key(platform, keyword, days, limit):
    raw = json.dumps({'k': keyword, 'd': days, 'n': limit},
                     ensure_ascii=False, sort_keys=True)
    digest = hashlib.sha256(raw.encode('utf-8')).hexdigest()[:32]
    return 'ws-redfox:%s:%s' % (platform, digest)


def _expires_at():
    return time.strftime('%Y-%m-%d %H:%M:%S',
                         time.localtime(time.time() + cache_hours() * 3600))


def _slim(item):
    """只留联网搜索用得到的字段，缓存体积小、下游好映射。"""
    reasons = []
    for reason in (item.get('reasons') or [])[:5]:
        text = str(reason or '').strip()[:120]
        if text:
            reasons.append(text)
    metrics = item.get('metrics') if isinstance(item.get('metrics'), dict) else {}
    return {
        'platform': item.get('platform') or '',
        'platformLabel': PLATFORMS.get(item.get('platform') or '',
                                       item.get('platformLabel') or ''),
        'itemId': item.get('itemId') or '',
        'title': item.get('title') or '',
        'desc': (item.get('desc') or '')[:1500],
        'url': item.get('url') or '',
        'author': item.get('author') or '',
        'followers': int(item.get('followers') or 0),
        'metrics': metrics,
        'publishedAt': item.get('publishedAt') or '',
        'score': item.get('score') or 0,
        'engagement': item.get('engagement') or 0,
        'reasons': reasons,
    }


def _cache_get(user, platform, keyword, days, limit):
    try:
        hit = storage.content_lab_cache_get(
            user, _cache_key(platform, keyword, days, limit))
    except storage.StorageUnavailable:
        return None
    if hit and isinstance(hit.get('payload'), dict):
        items = hit['payload'].get('items')
        if isinstance(items, list):
            return items
    return None


def _fetch_one(user, platform, keyword, days, limit, use_cache=True):
    label = PLATFORMS[platform]
    spec = lab.PLATFORM_SPECS[platform]
    interface, path, cost = lab.INTERFACES[spec['search']]
    key = _cache_key(platform, keyword, days, limit)
    if use_cache:
        items = _cache_get(user, platform, keyword, days, limit)
        if items is not None:
            return ({
                'platform': platform,
                'label': label,
                'items': items,
                'cached': True,
                'cost': 0.0,
            }, '')
    today = date.today()
    start = (today - timedelta(days=max(1, days) - 1)).isoformat()
    try:
        body = lab._radar_payload(platform, keyword, days, limit, start, today.isoformat())
        data = redfox_client.post(path, body, timeout=(8, _PER_TIMEOUT))
    except redfox_client.RedFoxError as exc:
        try:
            storage.content_lab_call_add(user, 'RF:' + interface,
                                         '联网搜索·RedFox库·' + label,
                                         0, 'error', str(exc))
        except Exception:
            pass
        return (None, str(exc)[:160])
    except Exception as exc:  # noqa: BLE001 - 请求失败直接反馈
        return (None, (str(exc)[:160] or '请求失败'))
    try:
        items = [_slim(item) for item in lab._radar_items(data, platform, keyword, limit)]
    except Exception as exc:  # noqa: BLE001 - 平台返回结构异常
        return (None, '返回数据解析失败：' + (str(exc)[:120] or '未知错误'))
    try:
        storage.content_lab_call_add(user, 'RF:' + interface,
                                     '联网搜索·RedFox库·' + label, cost)
        storage.content_lab_cache_put(
            user, key,
            {'items': items, 'platform': platform, 'keyword': keyword, 'days': days},
            _expires_at())
    except storage.StorageUnavailable:
        pass
    return ({
        'platform': platform,
        'label': label,
        'items': items,
        'cached': False,
        'cost': cost,
    }, '')


def _merge_items(items, keyword, platform):
    merged = []
    seen = set()
    for item in items or []:
        item_id = item.get('itemId') or item.get('url')
        if not item_id:
            continue
        key = (item.get('platform') or platform, item_id)
        if key in seen:
            continue
        seen.add(key)
        merged.append(item)
    needle = str(keyword or '').lower()

    def _rank(row):
        body = (str(row.get('title') or '') + ' ' + str(row.get('desc') or '')).lower()
        hit = 1 if needle and needle in body else 0
        return (-hit, -float(row.get('score') or 0), -float(row.get('engagement') or 0))

    merged.sort(key=_rank)
    return merged


def search(user, keyword, platform=None, days=DAYS_DEFAULT,
           limit=LIMIT_DEFAULT, refresh=False):
    """只查选中的那一个平台（小红书 / 抖音 / B站），最多调用一次接口。"""
    keyword = str(keyword or '').strip()[:120]
    key = clean_platform(platform)
    label = PLATFORMS[key]
    if not keyword:
        return [], {'platform': key, 'platformLabel': label, 'platforms': [],
                    'cost': 0.0, 'cached': [], 'errors': [], 'keyword': '',
                    'days': days, 'total': 0, 'queried': 0}
    try:
        days = max(1, min(int(days or DAYS_DEFAULT), 90))
        limit = max(1, min(int(limit or LIMIT_DEFAULT), 20))
    except (TypeError, ValueError):
        days, limit = DAYS_DEFAULT, LIMIT_DEFAULT

    if not refresh:
        cached = _cache_get(user, key, keyword, days, limit)
        if cached is not None:
            merged = _merge_items(cached, keyword, key)
            return merged, {
                'platform': key,
                'platformLabel': label,
                'platforms': [label],
                'cost': 0.0,
                'cached': [label],
                'errors': [],
                'keyword': keyword,
                'days': days,
                'total': len(merged),
                'queried': 1,
            }

    need = estimate_cost(key)
    cap = budget()
    if cap > 0:
        try:
            spent = storage.web_redfox_usage_today(user)['cost']
        except storage.StorageUnavailable:
            spent = 0.0
        if spent + need > cap + 1e-6:
            raise RedFoxLibraryError(
                '今天 RedFox 库预算不够（已用约 ¥%.2f，这次还要 ¥%.2f，上限 ¥%.2f）。'
                '明天再试，或调整 WEB_SEARCH_REDFOX_BUDGET。' % (spent, need, cap),
                429)

    result, error = _fetch_one(user, key, keyword, days, limit, False)
    errors = []
    if error:
        errors.append('%s：%s' % (label, error))
    items = result['items'] if result else []
    merged = _merge_items(items, keyword, key)
    meta = {
        'platform': key,
        'platformLabel': label,
        'platforms': [label] if result else [],
        'cost': round(float(result.get('cost') or 0.0) if result else 0.0, 4),
        'cached': [],
        'errors': errors,
        'keyword': keyword,
        'days': days,
        'total': len(merged),
        'queried': 1,
    }
    return merged, meta
