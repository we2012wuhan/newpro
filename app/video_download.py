# -*- coding: utf-8 -*-
"""
独立视频下载工具
================

从内容实验室的「视频下载」页签拆出来的单页工具：粘贴作品链接或完整分享文案，
后端调用 RedFox 解析无水印直链，再由本站转发保存。

解析、计费、缓存、并发锁和文件转发全部复用 content_lab.py 的下载核心，
这里只补一层独立页面和 /video-download 前缀的接口，避免复制第二份安全逻辑。
"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse
from starlette.concurrency import run_in_threadpool

from . import content_lab
from . import storage

router = APIRouter()
TOOL = 'video-download'

_TEMPLATE_FILE = Path(__file__).resolve().parent.parent / 'templates' / 'video-download.html'


@router.get('/video-download', response_class=HTMLResponse)
def video_download_page(request: Request):
    try:
        storage.log_usage(content_lab._user(request), TOOL, 'open')
    except Exception:
        pass
    try:
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    except OSError:
        return HTMLResponse(
            '<!doctype html><meta charset="utf-8"><title>视频下载</title>'
            '<p>缺少 templates/video-download.html 模板文件。</p>', status_code=500)
    return HTMLResponse(html)


@router.get('/video-download/api/status')
def video_download_status(request: Request):
    try:
        user = content_lab._need_user(request)
        return {'ok': True, **content_lab.download_state(user)}
    except content_lab.LabError as exc:
        raise HTTPException(exc.status, exc.message)
    except storage.StorageUnavailable as exc:
        raise HTTPException(503, str(exc))


@router.post('/video-download/api/parse')
async def video_download_parse(request: Request):
    try:
        user = content_lab._need_user(request)
        body = await content_lab._body(request)
        try:
            storage.log_usage(user, TOOL, 'parse')
        except storage.StorageUnavailable:
            pass
        return await run_in_threadpool(
            content_lab.download_parse, user,
            body.get('url') or body.get('link') or body.get('text'),
            '/video-download/api/file/{token}')
    except content_lab.LabError as exc:
        raise HTTPException(exc.status, exc.message)
    except storage.StorageUnavailable as exc:
        raise HTTPException(503, str(exc))


@router.get('/video-download/api/file/{token}')
def video_download_file(token: str, request: Request):
    # 直接复用内容实验室的转发实现：鉴权、归属校验、Range、大小上限都在里面。
    return content_lab.content_lab_download_file(token, request)
