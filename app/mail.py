# -*- coding: utf-8 -*-
"""QQ 邮箱页面与接口（/mail）
================================
后端能力在 qqmail.py（IMAP 只读同步 + SQLite 缓存 + 显式操作），
这里只做路由、参数校验、登录用户隔离和中文错误封装。

接口一览：
  GET    /mail                                     页面
  GET    /mail/api/status                          配置 / 统计 / 最近同步
  POST   /mail/api/sync                            增量同步 QQ 邮箱（只读）
  POST   /mail/api/send                            发邮件（multipart：to/cc/bcc/subject/body/attachments）
  GET    /mail/api/folders                         文件夹 + 未读数
  GET    /mail/api/messages                        列表（folder / q / filter / page / size）
  GET    /mail/api/messages/{id}                   详情（?images=1 才加载远程图片）
  POST   /mail/api/messages/{id}/read              标已读 / 未读（真实改 IMAP）
  POST   /mail/api/messages/{id}/flag              星标 / 取消星标
  DELETE /mail/api/messages/{id}                   删除（移到已删除 / 已删除里永久删）
  GET    /mail/api/messages/{id}/attachments/{i}   下载附件
"""
from __future__ import annotations

from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse, JSONResponse, Response

from . import qqmail, storage

router = APIRouter()

_TEMPLATE = Path(__file__).resolve().parent.parent / 'templates' / 'mail.html'


def _user(request: Request) -> str:
    return getattr(request.state, 'user', '') or ''


def _need_user(request: Request) -> str:
    user = _user(request)
    if not user:
        raise qqmail.MailError('未登录。', 401)
    return user


def _error(message: str, code: int = 400) -> JSONResponse:
    return JSONResponse({'ok': False, 'message': message}, status_code=code)


def _mail_error(exc: qqmail.MailError) -> JSONResponse:
    return _error(str(exc) or '邮箱操作失败', getattr(exc, 'code', 400) or 400)


def _status_payload(user: str) -> dict:
    folders = qqmail.folder_overview(user)
    total = sum(item['total'] for item in folders)
    unread = sum(item['unread'] for item in folders)
    configured = qqmail.configured()
    addr = ''
    if configured:
        addr, _code = qqmail.account()
    last_sync = ''
    for item in folders:
        if item['lastSyncAt'] > last_sync:
            last_sync = item['lastSyncAt']
    errors = []
    for item in folders:
        if item['lastError']:
            errors.append('%s：%s' % (item['name'], item['lastError']))
    return {
        'ok': True,
        'configured': configured,
        'address': qqmail.mask_addr(addr) if configured else '',
        'total': total,
        'unread': unread,
        'folders': folders,
        'lastSyncAt': last_sync,
        'errors': errors[:5],
        'hint': '' if configured else (
            '还没有配置 QQ 邮箱：在项目根目录 .env 填写 QQMAIL_ADDR 和 '
            'QQMAIL_AUTH_CODE（QQ 邮箱授权码，不是 QQ 密码），保存后重启服务。'),
    }


async def _json_body(request: Request) -> dict:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    return payload if isinstance(payload, dict) else {}


@router.get('/mail')
def mail_page():
    try:
        html = _TEMPLATE.read_text(encoding='utf-8')
    except OSError:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body><p>邮箱页面模板暂时读不出来。</p></body></html>')
    return HTMLResponse(html)


@router.get('/mail/api/status')
def mail_status(request: Request):
    try:
        user = _need_user(request)
        return _status_payload(user)
    except qqmail.MailError as exc:
        return _mail_error(exc)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)


@router.post('/mail/api/sync')
async def mail_sync(request: Request):
    try:
        user = _need_user(request)
    except qqmail.MailError as exc:
        return _mail_error(exc)
    try:
        result = await run_in_threadpool(qqmail.sync_mailbox, user)
        result['status'] = _status_payload(user)
        return result
    except qqmail.MailError as exc:
        return _mail_error(exc)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)


@router.post('/mail/api/send')
async def mail_send(request: Request):
    try:
        user = _need_user(request)
        qqmail.require_configured()
    except qqmail.MailError as exc:
        return _mail_error(exc)
    try:
        form = await request.form()
    except Exception:
        return _error('请求格式不对。', 400)

    def _field(name: str) -> str:
        value = form.get(name)
        return value if isinstance(value, str) else ''

    to = _field('to')
    cc = _field('cc')
    bcc = _field('bcc')
    subject = _field('subject')
    body = _field('body')
    attachments = []
    total = 0
    for item in form.getlist('attachments'):
        if isinstance(item, str):
            continue
        name = str(getattr(item, 'filename', '') or '')
        if not name:
            continue
        if len(attachments) >= qqmail.SEND_ATTACH_MAX:
            return _error('附件太多了（最多 %d 个）。' % qqmail.SEND_ATTACH_MAX, 400)
        data = await item.read(qqmail.SEND_ATTACH_EACH + 1)
        if len(data) > qqmail.SEND_ATTACH_EACH:
            return _error(
                '附件「%s」太大了（单个最多 %d MB）。'
                % (qqmail._attach_name(name), qqmail.SEND_ATTACH_EACH // 1048576), 413)
        total += len(data)
        if total > qqmail.SEND_ATTACH_TOTAL:
            return _error('附件总大小超过 %d MB 上限。'
                          % (qqmail.SEND_ATTACH_TOTAL // 1048576), 413)
        attachments.append({
            'name': name,
            'data': data,
            'mime': str(getattr(item, 'content_type', '') or ''),
        })
    try:
        result = await run_in_threadpool(
            lambda: qqmail.send_message(
                user, to=to, cc=cc, bcc=bcc, subject=subject,
                body=body, attachments=attachments))
        return result
    except qqmail.MailError as exc:
        return _mail_error(exc)


@router.get('/mail/api/folders')
def mail_folders(request: Request):
    try:
        user = _need_user(request)
        return {'ok': True, 'folders': qqmail.folder_overview(user),
                'configured': qqmail.configured()}
    except qqmail.MailError as exc:
        return _mail_error(exc)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)


@router.get('/mail/api/messages')
def mail_messages(request: Request, folder: str = 'INBOX', q: str = '',
                  flt: str = Query('all', alias='filter'), page: int = 1,
                  size: int = 30):
    try:
        user = _need_user(request)
        return qqmail.list_messages(user, folder=folder, query=q, flt=flt,
                                    page=page, size=size)
    except qqmail.MailError as exc:
        return _mail_error(exc)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)


@router.get('/mail/api/messages/{msg_id}')
def mail_message_detail(msg_id: int, request: Request, images: int = 0):
    try:
        user = _need_user(request)
        detail = qqmail.message_detail(user, msg_id, allow_images=bool(images))
        return {'ok': True, 'message': detail}
    except qqmail.MailError as exc:
        return _mail_error(exc)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)


@router.post('/mail/api/messages/{msg_id}/read')
async def mail_message_read(msg_id: int, request: Request):
    try:
        user = _need_user(request)
        payload = await _json_body(request)
        want = payload.get('read', True)
        if isinstance(want, str):
            want = want.strip().lower() not in ('0', 'false', 'no', '未读')
        result = await run_in_threadpool(qqmail.set_read, user, msg_id, bool(want))
        return result
    except qqmail.MailError as exc:
        return _mail_error(exc)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)


@router.post('/mail/api/messages/{msg_id}/flag')
async def mail_message_flag(msg_id: int, request: Request):
    try:
        user = _need_user(request)
        payload = await _json_body(request)
        want = payload.get('flagged', True)
        if isinstance(want, str):
            want = want.strip().lower() not in ('0', 'false', 'no', '取消')
        result = await run_in_threadpool(qqmail.set_flag, user, msg_id, bool(want))
        return result
    except qqmail.MailError as exc:
        return _mail_error(exc)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)


@router.delete('/mail/api/messages/{msg_id}')
async def mail_message_delete(msg_id: int, request: Request):
    try:
        user = _need_user(request)
        result = await run_in_threadpool(qqmail.delete_message, user, msg_id)
        return result
    except qqmail.MailError as exc:
        return _mail_error(exc)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)


@router.get('/mail/api/messages/{msg_id}/attachments/{index}')
def mail_attachment(msg_id: int, index: str, request: Request):
    try:
        user = _need_user(request)
        name, mime, data = qqmail.get_attachment(user, msg_id, index)
    except qqmail.MailError as exc:
        return _mail_error(exc)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    safe_ascii = ''.join(ch if 32 <= ord(ch) < 127 and ch not in '"\\/' else '_'
                         for ch in name)[:120] or 'attachment'
    disposition = "attachment; filename=\"%s\"; filename*=UTF-8''%s" % (
        safe_ascii, quote(name, safe=''))
    resp = Response(content=data, media_type=mime or 'application/octet-stream')
    resp.headers['Content-Disposition'] = disposition
    resp.headers['X-Content-Type-Options'] = 'nosniff'
    resp.headers['Cache-Control'] = 'no-store'
    return resp
