# -*- coding: utf-8 -*-
"""
网易云音乐（/music）
====================
在工具箱里直接听歌：后端用现有的 Python 进程向 music.163.com 网页端接口
（weapi 签名，requests + cryptography）要搜索 / 歌单 / 歌词 / 播放直链；
浏览器直接播网易云 CDN 的 https 直链 —— 音频不过服务器、不加容器、不加端口。

    POST https://interface.music.163.com/api/login/qrcode/unikey + client/login
    扫码登录（桌面客户端裸表单接口，type=3）
    登录后的 cookie（含 MUSIC_U）只存 SQLite music_auth，按账号隔离；
    接口响应永远不返回 cookie，也不写日志。

接口一览：
  GET  /music                    页面
  GET  /music/api/status         是否已登录（无网络请求）
  POST /music/api/qr/start       生成扫码登录二维码（返回 key + 登录链接）
  GET  /music/api/qr/check       轮询扫码状态（800/801/802/803）
  POST /music/api/logout         退出网易云登录（清掉保存的 cookie）
  GET  /music/api/playlists      我的歌单（需登录）
  GET  /music/api/playlist       歌单详情 + 歌曲列表
  GET  /music/api/search         搜索单曲
  GET  /music/api/song/url       取播放直链（VIP 歌曲依赖登录 cookie）
  GET  /music/api/lyric          歌词（原文 + 翻译）

说明：网易云没有公开的官方开放 API，这里用的是网页端接口，属于非官方用法；
有风控、cookie 过期（重新扫码）、接口变动、版权灰歌与音质上限的风险。
"""
from __future__ import annotations

import base64
import binascii
import json
import random
import string
from pathlib import Path
from urllib.parse import quote

import requests
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse

from . import storage

router = APIRouter()
_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'music.html'

TOOL = 'music'
BASE = 'https://music.163.com'
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36')
# 扫码登录走新版桌面客户端协议：interface.music.163.com 的裸表单接口 + type=3 +
# NeteaseMusicDesktop UA。旧的 music.163.com 明文接口 + type=1 手机确认时会被
# 网易云风控拒绝（code 8821「请切换其他登录方式或升级新版本再试」）。
QR_BASE = 'https://interface.music.163.com'
QR_UA = ('Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) '
         'Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.0.18.203152')
QR_TYPE = 3
TIMEOUT = (5, 15)

SEARCH_MAX = 30
PLAYLIST_MAX = 500
DETAIL_CHUNK = 200
QR_KEY_MAX = 128
LYRIC_MAX = 200000
LEVELS = ('standard', 'higher', 'exhigh', 'lossless', 'hires')

# weapi 加密参数（网页端固定值，非密钥）；RSA 只用来加密随机生成的对称密钥。
_MODULUS_HEX = (
    '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725'
    '152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e03'
    '12ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b'
    '424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a'
    '22b8e7'
)
_MODULUS = int(_MODULUS_HEX, 16)
_EXPONENT = 0x010001
_NONCE = b'0CoJUm6Qyw8W8jud'
_IV = b'0102030405060708'
_SECRET_CHARS = string.ascii_letters + string.digits


class MusicError(RuntimeError):
    """调用网易云网页端接口失败（网络 / 风控 / 返回格式不对）。"""

    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.message = message
        self.status = status


# ---------------- 小工具 ----------------
def _user(request: Request) -> str:
    """LoginGate 中间件把登录用户写在 request.state.user 上。"""
    return getattr(request.state, 'user', '') or ''


def _error(message: str, status: int = 400, **extra) -> JSONResponse:
    body = {'ok': False, 'message': message}
    body.update(extra)
    return JSONResponse(body, status_code=status)


def _clean(value, limit: int) -> str:
    return ' '.join(str(value or '').split())[:limit]


def _to_int(value, default: int = 0) -> int:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return default


def _https(url) -> str:
    """网易云返回的直链 / 封面常是 http://，统一换成 https，避免 https 页面混合内容被拦。"""
    text = str(url or '').strip()
    if text.startswith('http://'):
        return 'https://' + text[len('http://'):]
    return text


# ---------------- weapi 签名与请求 ----------------
def _aes_b64(text: bytes, key: bytes) -> str:
    pad = 16 - len(text) % 16
    data = text + bytes([pad]) * pad
    encryptor = Cipher(algorithms.AES(key), modes.CBC(_IV)).encryptor()
    return base64.b64encode(encryptor.update(data) + encryptor.finalize()).decode('ascii')


def _weapi_form(payload: dict) -> dict:
    """标准 weapi 两步 AES-CBC + 反转密钥 RSA。"""
    text = json.dumps(payload).encode('utf-8')
    secret = ''.join(random.choice(_SECRET_CHARS) for _ in range(16)).encode('ascii')
    params = _aes_b64(_aes_b64(text, _NONCE).encode('ascii'), secret)
    enc = pow(int(binascii.hexlify(secret[::-1]), 16), _EXPONENT, _MODULUS)
    return {'params': params, 'encSecKey': format(enc, 'x').zfill(256)}


def _csrf_of(cookie: str) -> str:
    for part in (cookie or '').split(';'):
        part = part.strip()
        if part.startswith('__csrf='):
            return part[len('__csrf='):].strip()
    return ''


def _headers(cookie: str = '') -> dict:
    full = 'os=pc'
    if cookie:
        full = full + '; ' + cookie
    return {
        'User-Agent': UA,
        'Referer': BASE + '/',
        'Origin': BASE,
        'Cookie': full,
    }


def _plain_headers(cookie: str = '') -> dict:
    """扫码登录的裸表单接口用桌面客户端 UA；带 Origin 或 os=pc 会被风控 -462。"""
    out = {'User-Agent': QR_UA, 'Referer': BASE + '/',
           'Content-Type': 'application/x-www-form-urlencoded'}
    if cookie:
        out['Cookie'] = cookie
    return out


def _post(path: str, form: dict, cookie: str = '', headers: dict = None,
          base: str = BASE) -> requests.Response:
    """POST 表单到 music.163.com（扫码登录走 QR_BASE）；测试 patch 这个函数即可拦住所有网络请求。"""
    try:
        resp = requests.post(base + path, data=form, headers=headers or _headers(cookie),
                             timeout=TIMEOUT)
    except requests.RequestException as exc:
        raise MusicError('连接网易云失败，请检查网络后再试。') from exc
    if resp.status_code != 200:
        raise MusicError('网易云接口暂时不可用（HTTP %s）。' % resp.status_code)
    return resp


def _json_of(resp: requests.Response) -> dict:
    try:
        out = resp.json()
    except ValueError as exc:
        raise MusicError('网易云接口返回的内容看不懂，请稍后再试。') from exc
    if not isinstance(out, dict):
        raise MusicError('网易云接口返回的内容看不懂，请稍后再试。')
    return out


def _weapi(path: str, payload: dict, cookie: str = '') -> dict:
    data = dict(payload or {})
    csrf = _csrf_of(cookie)
    if csrf and 'csrf_token' not in data:
        data['csrf_token'] = csrf
    resp = _post(path, _weapi_form(data), cookie)
    return _json_of(resp)


def _plain_post(path: str, form: dict, cookie: str = '') -> tuple:
    """扫码登录的裸表单接口（interface.music.163.com，type=3；weapi 版会被风控 -462）。"""
    resp = _post(path, form, cookie, headers=_plain_headers(cookie), base=QR_BASE)
    return _json_of(resp), resp


# ---------------- 登录态存储 ----------------
def _stored(user: str) -> dict:
    if not user:
        return {'user': '', 'cookie': '', 'uid': '', 'nickname': '', 'avatar': '',
                'vip_type': 0, 'updated_at': ''}
    return storage.music_auth_get(user)


def _cookie_of(user: str) -> str:
    """取保存的 cookie；数据库不可用时公开接口退化到匿名（仍可搜歌、播免费歌）。"""
    try:
        return _stored(user).get('cookie') or ''
    except storage.StorageUnavailable:
        return ''


def _fetch_account(cookie: str) -> dict:
    """有 cookie 时返回账号信息，cookie 失效返回空 dict。"""
    data = _weapi('/weapi/w/nuser/account/get', {}, cookie)
    if _to_int(data.get('code'), 0) != 200:
        raise MusicError('网易云账号接口返回异常（code %s）。' % data.get('code'))
    account = data.get('account')
    if not isinstance(account, dict) or not account.get('id'):
        return {}
    profile = data.get('profile') if isinstance(data.get('profile'), dict) else {}
    return {
        'uid': str(profile.get('userId') or account.get('id') or ''),
        'nickname': str(profile.get('nickname') or ''),
        'avatar': _https(profile.get('avatarUrl') or ''),
        'vipType': _to_int(profile.get('vipType'), 0),
    }


def _cookie_from_login(data: dict, resp: requests.Response) -> str:
    """从 803 响应的 cookie 字段（兜底 Set-Cookie）拼出完整 cookie；拿不到 MUSIC_U 返回空串。"""
    jar = {}
    try:
        for c in resp.cookies:
            if c.name and c.value:
                jar[c.name] = c.value
    except Exception:
        jar = {}
    raw = str(data.get('cookie') or '')
    for part in raw.split(';'):
        part = part.strip()
        if '=' not in part:
            continue
        name, value = part.split('=', 1)
        name = name.strip()
        if name:
            jar[name] = value.strip()
    if not jar.get('MUSIC_U'):
        return ''
    return '; '.join('%s=%s' % (name, value) for name, value in jar.items())


# ---------------- 输出形状 ----------------
def _song_item(raw: dict) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    ar = raw.get('ar') if isinstance(raw.get('ar'), list) else raw.get('artists')
    if not isinstance(ar, list):
        ar = []
    al = raw.get('al') if isinstance(raw.get('al'), dict) else raw.get('album')
    if not isinstance(al, dict):
        al = {}
    alias = raw.get('alia') if isinstance(raw.get('alia'), list) else raw.get('alias')
    if not isinstance(alias, list):
        alias = []
    artists = []
    for a in ar:
        if isinstance(a, dict) and a.get('name'):
            artists.append(str(a.get('name')))
    duration = raw.get('dt') if raw.get('dt') is not None else raw.get('duration')
    return {
        'id': _to_int(raw.get('id'), 0),
        'name': str(raw.get('name') or ''),
        'artists': artists,
        'artist': ' / '.join(artists),
        'album': str(al.get('name') or ''),
        'cover': _https(al.get('picUrl') or ''),
        'duration': _to_int(duration, 0),
        'fee': _to_int(raw.get('fee'), 0),
        'alias': str(alias[0]) if alias else '',
    }


def _playlist_item(raw: dict) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    creator = raw.get('creator') if isinstance(raw.get('creator'), dict) else {}
    return {
        'id': _to_int(raw.get('id'), 0),
        'name': str(raw.get('name') or ''),
        'cover': _https(raw.get('coverImgUrl') or ''),
        'trackCount': _to_int(raw.get('trackCount'), 0),
        'specialType': _to_int(raw.get('specialType'), 0),
        'subscribed': bool(raw.get('subscribed')),
        'creator': str(creator.get('nickname') or ''),
    }


def _playlist_tracks(playlist: dict, cookie: str) -> list:
    """按 trackIds 顺序取歌；歌单详情里没附带的歌曲分批调 /weapi/v3/song/detail 补齐。"""
    raw_tracks = [t for t in (playlist.get('tracks') or []) if isinstance(t, dict)]
    by_id = {}
    for t in raw_tracks:
        tid = _to_int(t.get('id'), 0)
        if tid:
            by_id[tid] = t
    ids, seen = [], set()
    for ref in playlist.get('trackIds') or []:
        if not isinstance(ref, dict):
            continue
        tid = _to_int(ref.get('id'), 0)
        if tid and tid not in seen:
            seen.add(tid)
            ids.append(tid)
        if len(ids) >= PLAYLIST_MAX:
            break
    if not ids:
        for t in raw_tracks[:PLAYLIST_MAX]:
            tid = _to_int(t.get('id'), 0)
            if tid and tid not in seen:
                seen.add(tid)
                ids.append(tid)
    missing = [tid for tid in ids if tid not in by_id]
    for i in range(0, len(missing), DETAIL_CHUNK):
        chunk = missing[i:i + DETAIL_CHUNK]
        data = _weapi('/weapi/v3/song/detail',
                      {'c': json.dumps([{'id': tid} for tid in chunk]),
                       'ids': json.dumps(chunk)}, cookie)
        if _to_int(data.get('code'), 0) != 200:
            raise MusicError('获取歌曲详情失败（code %s）。' % data.get('code'))
        for song in data.get('songs') or []:
            if isinstance(song, dict):
                sid = _to_int(song.get('id'), 0)
                if sid:
                    by_id[sid] = song
    return [_song_item(by_id[tid]) for tid in ids if tid in by_id]


def _song_url_item(sid: int, level: str, cookie: str) -> dict:
    data = _weapi('/weapi/song/enhance/player/url/v1',
                  {'ids': json.dumps([sid]), 'level': level, 'encodeType': 'mp3'}, cookie)
    if _to_int(data.get('code'), 0) != 200:
        raise MusicError('获取播放地址失败（code %s）。' % data.get('code'))
    rows = data.get('data') if isinstance(data.get('data'), list) else []
    for row in rows:
        if isinstance(row, dict) and _to_int(row.get('id'), 0) == sid:
            return row
    return rows[0] if rows and isinstance(rows[0], dict) else {}


def _url_message(item: dict, logged_in: bool) -> str:
    code = _to_int(item.get('code'), 0)
    if code == -110:
        if not logged_in:
            return '这首歌需要登录网易云账号才能播放（VIP 歌曲需会员）。'
        return '这首歌暂时没有播放权限（可能需要网易云 VIP 会员，或歌曲已下架）。'
    if code == 404:
        return '歌曲不存在或已下架。'
    if not code:
        return '这首歌暂时拿不到播放地址。'
    return '这首歌暂时无法播放（网易云返回 %s）。' % code


# ---------------- 页面 ----------------
@router.get('/music', response_class=HTMLResponse)
def music_page(request: Request) -> HTMLResponse:
    try:
        storage.log_usage(_user(request), TOOL, 'open')
    except Exception:
        pass
    if _TEMPLATE_FILE.exists():
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    else:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body style="font-family:system-ui"><h2>模板文件缺失</h2>'
                '<p>请确认 templates/music.html 存在。</p></body></html>')
    return HTMLResponse(html)


# ---------------- 登录 ----------------
@router.get('/music/api/status')
def music_status(request: Request) -> JSONResponse:
    user = _user(request)
    try:
        row = _stored(user)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    logged = bool(row.get('cookie'))
    return JSONResponse({
        'ok': True,
        'logged_in': logged,
        'uid': row.get('uid', '') if logged else '',
        'nickname': row.get('nickname', '') if logged else '',
        'avatar': row.get('avatar', '') if logged else '',
        'vipType': _to_int(row.get('vip_type'), 0) if logged else 0,
    })


@router.post('/music/api/qr/start')
def music_qr_start() -> JSONResponse:
    try:
        data, _resp = _plain_post('/api/login/qrcode/unikey', {'type': QR_TYPE})
    except MusicError as exc:
        return _error(exc.message, exc.status)
    key = str(data.get('unikey') or '').strip()
    code = _to_int(data.get('code'), 0)
    if code == -462:
        return _error('网易云风控拦截了登录请求（-462），请稍后再试。', 502)
    if code != 200 or not key or len(key) > QR_KEY_MAX:
        return _error('生成登录二维码失败（code %s）。' % data.get('code'), 502)
    return JSONResponse({
        'ok': True,
        'key': key,
        'url': 'https://music.163.com/login?codekey=' + quote(key, safe=''),
    })


@router.get('/music/api/qr/check')
def music_qr_check(request: Request, key: str = '') -> JSONResponse:
    user = _user(request)
    if not user:
        return _error('请先登录工具箱。', 401)
    key = (key or '').strip()
    if not key or len(key) > QR_KEY_MAX:
        return _error('二维码参数不对。', 400)
    try:
        data, resp = _plain_post('/api/login/qrcode/client/login', {'key': key, 'type': QR_TYPE})
    except MusicError as exc:
        return _error(exc.message, exc.status)
    code = _to_int(data.get('code'), 0)
    states = {
        800: ('expired', '二维码已过期，请刷新二维码。'),
        801: ('waiting', '请用网易云音乐 App 扫码登录'),
        802: ('scanned', '已扫码，请在手机上确认登录'),
    }
    if code in states:
        state, message = states[code]
        return JSONResponse({'ok': True, 'state': state, 'message': message})
    if code in (8821, -462):
        return JSONResponse({'ok': True, 'state': 'error',
                             'message': '网易云风控拦截了这次扫码登录（code %s），请稍后点「刷新二维码」重试。' % code})
    if code != 803:
        return JSONResponse({'ok': True, 'state': 'error',
                             'message': '扫码登录失败（code %s）。' % code})
    cookie = _cookie_from_login(data, resp)
    if not cookie:
        return _error('登录成功但没拿到登录凭证，请重新扫码。', 502)
    profile = {}
    try:
        profile = _fetch_account(cookie)
    except MusicError:
        profile = {}
    try:
        storage.music_auth_set(user, cookie,
                               uid=profile.get('uid', ''),
                               nickname=profile.get('nickname', ''),
                               avatar=profile.get('avatar', ''),
                               vip_type=profile.get('vipType', 0))
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用，登录没保存下来。', 503)
    return JSONResponse({
        'ok': True,
        'state': 'ok',
        'message': '登录成功',
        'logged_in': True,
        'uid': profile.get('uid', ''),
        'nickname': profile.get('nickname', ''),
        'avatar': profile.get('avatar', ''),
        'vipType': profile.get('vipType', 0),
    })


@router.post('/music/api/logout')
def music_logout(request: Request) -> JSONResponse:
    user = _user(request)
    if not user:
        return _error('请先登录工具箱。', 401)
    try:
        storage.music_auth_clear(user)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    return JSONResponse({'ok': True, 'logged_in': False})


# ---------------- 歌单 / 搜索 / 歌词 / 播放地址 ----------------
@router.get('/music/api/playlists')
def music_playlists(request: Request) -> JSONResponse:
    user = _user(request)
    if not user:
        return _error('请先登录工具箱。', 401)
    try:
        row = storage.music_auth_get(user)
    except storage.StorageUnavailable:
        return _error('本地数据库暂时不可用。', 503)
    cookie = row.get('cookie') or ''
    if not cookie:
        return _error('还没有登录网易云，请先扫码登录。', 401, need_login=True)
    try:
        account = _fetch_account(cookie)
        if not account or not account.get('uid'):
            return _error('网易云登录已失效，请重新扫码登录。', 401, need_login=True)
        uid = account['uid']
        payload_uid = int(uid) if uid.isdigit() else uid
        data = _weapi('/weapi/user/playlist',
                      {'uid': payload_uid, 'limit': 100, 'offset': 0, 'includeVideo': False},
                      cookie)
        if _to_int(data.get('code'), 0) != 200:
            raise MusicError('获取歌单失败（code %s）。' % data.get('code'))
        items = [_playlist_item(p) for p in (data.get('playlist') or []) if isinstance(p, dict)]
    except MusicError as exc:
        return _error(exc.message, exc.status)
    changed = (account.get('uid') != (row.get('uid') or '')
               or account.get('nickname') != (row.get('nickname') or '')
               or account.get('avatar') != (row.get('avatar') or '')
               or account.get('vipType') != _to_int(row.get('vip_type'), 0))
    if changed:
        try:
            storage.music_auth_set(user, cookie, uid=account.get('uid', ''),
                                   nickname=account.get('nickname', ''),
                                   avatar=account.get('avatar', ''),
                                   vip_type=account.get('vipType', 0))
        except storage.StorageUnavailable:
            pass
    return JSONResponse({
        'ok': True,
        'items': items,
        'uid': account.get('uid', ''),
        'nickname': account.get('nickname', ''),
        'vipType': account.get('vipType', 0),
    })


@router.get('/music/api/playlist')
def music_playlist(request: Request, id: str = '') -> JSONResponse:
    pid = _to_int(id, 0)
    if pid <= 0:
        return _error('歌单参数不对。', 400)
    cookie = _cookie_of(_user(request))
    try:
        data = _weapi('/weapi/v6/playlist/detail', {'id': pid, 'n': PLAYLIST_MAX, 's': 8}, cookie)
        if _to_int(data.get('code'), 0) != 200:
            raise MusicError('获取歌单失败（code %s）。' % data.get('code'))
        playlist = data.get('playlist')
        if not isinstance(playlist, dict):
            return _error('歌单不存在或不可见。', 404)
        items = _playlist_tracks(playlist, cookie)
    except MusicError as exc:
        return _error(exc.message, exc.status)
    creator = playlist.get('creator') if isinstance(playlist.get('creator'), dict) else {}
    total = _to_int(playlist.get('trackCount'), len(items))
    info = {
        'id': _to_int(playlist.get('id'), pid),
        'name': str(playlist.get('name') or ''),
        'cover': _https(playlist.get('coverImgUrl') or ''),
        'trackCount': total,
        'creator': str(creator.get('nickname') or ''),
        'specialType': _to_int(playlist.get('specialType'), 0),
        'truncated': total > len(items),
    }
    return JSONResponse({'ok': True, 'playlist': info, 'items': items})


@router.get('/music/api/search')
def music_search(request: Request, q: str = '', limit: str = '20', offset: str = '0') -> JSONResponse:
    text = _clean(q, 80)
    if not text:
        return _error('先输入想搜的歌名、歌手或专辑。', 400)
    lim = max(1, min(_to_int(limit, 20), SEARCH_MAX))
    off = max(0, min(_to_int(offset, 0), 1000))
    cookie = _cookie_of(_user(request))
    try:
        data = _weapi('/weapi/search/get', {'s': text, 'type': 1, 'limit': lim, 'offset': off}, cookie)
        if _to_int(data.get('code'), 0) != 200:
            raise MusicError('搜索失败（code %s）。' % data.get('code'))
        result = data.get('result') if isinstance(data.get('result'), dict) else {}
        songs = [s for s in (result.get('songs') or []) if isinstance(s, dict)]
    except MusicError as exc:
        return _error(exc.message, exc.status)
    items = [_song_item(s) for s in songs[:lim]]
    return JSONResponse({
        'ok': True,
        'items': items,
        'total': _to_int(result.get('songCount'), len(items)),
        'limit': lim,
        'offset': off,
        'q': text,
    })


@router.get('/music/api/song/url')
def music_song_url(request: Request, id: str = '', level: str = 'exhigh') -> JSONResponse:
    sid = _to_int(id, 0)
    if sid <= 0:
        return _error('歌曲参数不对。', 400)
    lv = (level or '').strip().lower()
    if lv not in LEVELS:
        lv = 'exhigh'
    cookie = _cookie_of(_user(request))
    try:
        item = _song_url_item(sid, lv, cookie)
        ok = bool(item.get('url')) and _to_int(item.get('code'), 0) == 200
        if not ok and lv != 'standard':
            # 高档位拿不到时退回标准音质再试一次（免费歌 / 非会员常这样降级）
            fallback = _song_url_item(sid, 'standard', cookie)
            if fallback.get('url') and _to_int(fallback.get('code'), 0) == 200:
                item = fallback
    except MusicError as exc:
        return _error(exc.message, exc.status)
    url = _https(item.get('url') or '')
    if not url or _to_int(item.get('code'), 0) != 200:
        return _error(_url_message(item, bool(cookie)), 400)
    return JSONResponse({
        'ok': True,
        'id': sid,
        'url': url,
        'br': _to_int(item.get('br'), 0),
        'size': _to_int(item.get('size'), 0),
        'type': str(item.get('type') or ''),
        'level': str(item.get('level') or lv),
        'trial': bool(item.get('freeTrialInfo')),
        'expire': _to_int(item.get('expi'), 1200),
    })


@router.get('/music/api/lyric')
def music_lyric(request: Request, id: str = '') -> JSONResponse:
    sid = _to_int(id, 0)
    if sid <= 0:
        return _error('歌曲参数不对。', 400)
    cookie = _cookie_of(_user(request))
    try:
        data = _weapi('/weapi/song/lyric', {'id': sid, 'lv': -1, 'kv': -1, 'tv': -1}, cookie)
        if _to_int(data.get('code'), 0) != 200:
            raise MusicError('获取歌词失败（code %s）。' % data.get('code'))
    except MusicError as exc:
        return _error(exc.message, exc.status)
    lrc = data.get('lrc') if isinstance(data.get('lrc'), dict) else {}
    tlyric = data.get('tlyric') if isinstance(data.get('tlyric'), dict) else {}
    pure = bool(data.get('nolyric') or data.get('pureMusic') or data.get('uncollected'))
    return JSONResponse({
        'ok': True,
        'id': sid,
        'lyric': str(lrc.get('lyric') or '')[:LYRIC_MAX],
        'translation': str(tlyric.get('lyric') or '')[:LYRIC_MAX],
        'pure': pure,
    })
