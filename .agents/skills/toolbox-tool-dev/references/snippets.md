# 可复制骨架

以工具 `weekly-review` 为例：文件 `app/weekly_review.py`，模板 `templates/weekly-review.html`，存储 tool 名 `weekly-review`。

## 1. 工具模块 `app/weekly_review.py`

```python
# -*- coding: utf-8 -*-
# <工具名>：<一句话说清它解决什么问题>
# 历史记录存 SQLite（history 表，tool = 'weekly-review'），走 storage.py
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse
from starlette.concurrency import run_in_threadpool

from . from . import storage

router = APIRouter()

TOOL = 'weekly-review'
LIST_MAX = 50

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'weekly-review.html'


def _user(request: Request) -> str:
    """LoginGate 中间件把登录用户写在 request.state.user 上。"""
    return getattr(request.state, 'user', '') or ''


async def _body(request: Request) -> dict:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    return payload if isinstance(payload, dict) else {}


def _clean(value, limit: int) -> str:
    return ' '.join(str(value or '').split())[:limit]


def _do_build(topic: str) -> dict:
    """真正干活的地方：调模型 / 抓网页 / 算东西都写在这。

    放进 async 路由时用 run_in_threadpool(_do_build, topic) 包一层，别卡住事件循环。
    """
    raise NotImplementedError('换成真实逻辑')


# ---------------- 页面 ----------------
@router.get('/weekly-review', response_class=HTMLResponse)
def weekly_review_page() -> HTMLResponse:
    if _TEMPLATE_FILE.exists():
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    else:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body style="font-family:system-ui"><h2>模板文件缺失</h2>'
                '<p>请确认 templates/weekly-review.html 存在。</p></body></html>')
    return HTMLResponse(html)


# ---------------- 业务接口 ----------------
@router.post('/weekly-review/api/build')
async def weekly_review_build(request: Request) -> JSONResponse:
    topic = _clean((await _body(request)).get('topic'), 200)
    if not topic:
        return JSONResponse({'ok': False, 'message': '先写点东西再提交。'}, status_code=400)
    # 慢活儿（请求模型、抓网页）用 run_in_threadpool 包一层，别卡住事件循环
    result = await run_in_threadpool(_do_build, topic)
    return JSONResponse({'ok': True, 'result': result})
```

## 2. 历史记录：五件套

```python
# ---------------- 历史记录 ----------------
@router.get('/weekly-review/api/records')
def weekly_review_list(request: Request) -> JSONResponse:
    try:
        rows = storage.list_records(TOOL, _user(request), LIST_MAX)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'items': [], 'message': str(exc)}, status_code=503)
    return JSONResponse({'ok': True, 'items': rows})


@router.post('/weekly-review/api/records')
async def weekly_review_save(request: Request) -> JSONResponse:
    payload = await _body(request)
    topic = _clean(payload.get('topic'), 200)
    if not topic:
        return JSONResponse({'ok': False, 'message': '这条记录不完整。'}, status_code=400)
    try:
        rec = storage.add_record(TOOL, _user(request), topic, {'topic': topic})
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=500)
    return JSONResponse({'ok': True, 'id': rec['id'], 'created_at': rec['created_at']})


@router.get('/weekly-review/api/records/{rid}')
def weekly_review_one(rid: int, request: Request) -> JSONResponse:
    try:
        row = storage.get_record(_user(request), rid)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=503)
    if not row:
        return JSONResponse({'ok': False, 'message': '找不到这条记录。'}, status_code=404)
    return JSONResponse({'ok': True, 'record': row})


@router.patch('/weekly-review/api/records/{rid}')
async def weekly_review_update(rid: int, request: Request) -> JSONResponse:
    """只认白名单字段，别让前端整包覆盖。"""
    patch = (await _body(request)).get('patch')
    if not isinstance(patch, dict):
        return JSONResponse({'ok': False, 'message': '没有要改的内容。'}, status_code=400)
    user = _user(request)
    try:
        row = storage.get_record(user, rid)
        if not row:
            return JSONResponse({'ok': False, 'message': '找不到这条记录。'}, status_code=404)
        data = row['payload'] if isinstance(row['payload'], dict) else {}
        if 'done' in patch:
            data['done'] = bool(patch['done'])
        changed = storage.update_record(user, rid, payload=data)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=500)
    if not changed:
        return JSONResponse({'ok': False, 'message': '这条记录不属于当前账号。'}, status_code=403)
    return JSONResponse({'ok': True})


@router.delete('/weekly-review/api/records/{rid}')
def weekly_review_delete(rid: int, request: Request) -> JSONResponse:
    try:
        changed = storage.delete_record(_user(request), rid)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=500)
    if not changed:
        return JSONResponse({'ok': False, 'message': '找不到这条记录。'}, status_code=404)
    return JSONResponse({'ok': True})
```

## 3. `app/main.py` 挂载

按文件末尾现有注释块的样式加，不要另起一套风格：

```python
# 附加功能：周复盘（写下这周的事 -> 拆出下周能改的三件事）
# 浏览器访问 http://127.0.0.1:8000/weekly-review 即可使用。
from .weekly_review import router as weekly_review_router  # noqa: E402
app.include_router(weekly_review_router)
```
## 4. 模板 `templates/weekly-review.html`

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#4B5FCC">
<title>周复盘</title>
<link rel="icon" type="image/svg+xml" href="/static/favicon.svg">
<script>try{if(localStorage.getItem('tb_theme')==='dark'){document.documentElement.setAttribute('data-theme','dark')}}catch(e){}</script>
<link rel="stylesheet" href="/static/theme.css">
<script src="/static/theme.js"></script>
<script src="/static/particles.js"></script>
<script src="/static/auth-guard.js"></script>
<style>
/* 局部变量只是别名：底色 / 文字 / 描边一律跟着全站主题走 */
:root{
  --acc:#4B5FCC; --acc-d:#3A4CAF;
  --acc-l:rgba(75,95,204,.12); --acc-line:rgba(75,95,204,.3);
  --bg:var(--tb-bg); --card:var(--tb-card); --line:var(--tb-line);
  --ink:var(--tb-ink); --text:var(--tb-text); --muted:var(--tb-muted);
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);
  font-family:-apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  font-size:15px;line-height:1.7}
.wrap{max-width:760px;margin:0 auto;padding:18px 16px 40px;position:relative;z-index:1}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:14px}
h1{font-size:19px;color:var(--ink);margin:0 0 4px}
textarea{width:100%;min-height:96px;padding:11px 12px;border-radius:12px;
  border:1px solid var(--tb-line-2);background:var(--tb-field);color:var(--text);resize:vertical}
.btn{min-height:44px;padding:0 18px;border-radius:12px;border:1px solid var(--line);
  background:var(--card);color:var(--text);cursor:pointer}
.btn.primary{background:var(--acc);border-color:var(--acc);color:var(--tb-acc-on)}
.hint{color:var(--muted);font-size:13px}
.item{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:9px}
</style>
</head>
<body>
<div class="wrap">
  <h1>周复盘</h1>
  <p class="hint">写下这周最耗你的一件事，拆出下周能改的三件事。</p>
  <div class="card">
    <textarea id="topic" placeholder="这周最耗我的一件事是……"></textarea>
    <button class="btn primary" id="go">开始拆</button>
  </div>
  <div id="list"></div>
</div>
<script>
(function(){
  'use strict';
  var API = '/weekly-review/api';
  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }

  function load(){
    fetch(API + '/records').then(function(r){ return r.json(); }).then(function(d){
      var box = document.getElementById('list');
      if(!d.ok){ box.innerHTML = '<p class="hint">' + esc(d.message || '读不出历史记录') + '</p>'; return; }
      if(!d.items.length){ box.innerHTML = '<p class="hint">还没有记录。</p>'; return; }
      box.innerHTML = d.items.map(function(it){
        return '<div class="item">' + esc(it.title) +
               '<div class="hint">' + esc(it.created_at) + '</div></div>';
      }).join('');
    }).catch(function(){ /* 401 交给 auth-guard.js 跳登录 */ });
  }

  document.getElementById('go').addEventListener('click', function(){
    var topic = document.getElementById('topic').value.trim();
    if(topic.length < 4){ alert('多写几个字'); return; }
    fetch(API + '/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: topic })
    }).then(function(r){ return r.json(); }).then(function(d){
      if(!d.ok){ alert(d.message || '没存上'); return; }
      document.getElementById('topic').value = '';
      load();
    });
  });

  load();
})();
</script>
</body>
</html>
```

## 5. 首页卡片（`templates/home.html`）

找到 `<div class="grid">`，插在同类工具旁边。**顺序就是首页显示顺序**，用户可以自己拖，别乱塞：

```html
    <a class="tool" data-cat="think" href="/weekly-review">
      <div class="t-icon">🗓️</div>
      <div class="t-info">
        <h3>周复盘</h3>
        <p class="desc">写下这周最耗你的一件事，拆出下周能改的三件事。</p>
        <span class="go">立即打开</span>
      </div>
    </a>
```

`data-cat` 用首页现有分类 key：`ai` / `think` / `learn` / `content` / `ext`。
这只是**默认**归属，用户在首页拖过之后以数据库里的为准。

## 6. README 加一行

跟在同类工具的 URL 列表里：

```
- `http://127.0.0.1:8000/weekly-review` **周复盘**：写下这周最耗你的一件事，拆出下周能改的三件事
```

## 7. 验收自检

改完对着过一遍：

- [ ] 页面未登录访问会自动跳 `/login`
- [ ] 深浅主题各看一眼：底、卡片、文字、输入框都跟着变，没有白底黑字残留
- [ ] 写一条 → 刷新 → 还在（说明真进库了），并在 `/db` 里能看到
- [ ] 换个账号看不见别人的记录
- [ ] 手机宽度（375px）下按钮够大、不横向滚动
- [ ] 首页卡片文案 ≤ 60 字，点进去能打开