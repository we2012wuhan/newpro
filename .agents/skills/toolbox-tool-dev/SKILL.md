---
name: toolbox-tool-dev
description: 在「我的工具箱」（D:\pythonproject\newpro）这个仓库里新增或改造小工具时使用。覆盖必须同步改动的五处（app/ 工具模块 router / templates 模板 / app/main.py 挂载 / home.html 卡片 / README 与分类）、业务数据一律落 SQLite 的 storage.py 约定、模板 head 四件套与深色主题适配规则、Windows+PowerShell 下的文件写入与编码硬约束（禁用 apply_patch、保 LF、.ps1 带 BOM）、用临时库真跑测试的方法，以及 deploy\deploy.ps1 发布与「服务器改动先问」的规则。当用户要求新增小工具、重构某个工具、给工具接数据库存历史记录、调整首页卡片或分类、修前端主题或布局问题、或把改动发布到服务器时使用。
---

# 工具箱小工具开发

## 先读什么

1. 仓库根 `AGENTS.md` —— 服务器操作规则，优先级最高
2. 本次要动的工具模块和它的模板（改之前先读，别凭印象）
3. 参照同类工具：`app/translator.py`（无数据库，最简）、`app/reading_practice.py`（有数据库 + 完整 CRUD 五件套）

## 硬约束：文件写入

- **不要用 `apply_patch`** —— 本环境报 unsupported。改用临时 `.py` 脚本，或 `[System.IO.File]::WriteAllText` / `AppendAllText`
- **长文件分块写**，每块 ≤ 6KB，后面用 `AppendAllText` 追加
- **写文件必须保 LF**：`$c = $c -replace "`r`n", "`n"`
- **编码**：`.py` `.md` `.sh` `.html` `.css` `.js` 用**无 BOM 的 UTF-8**；`.ps1` 必须 **UTF-8 带 BOM**（PowerShell 5.1 否则按 GBK 读会乱码）
- 写中文内容用 PowerShell **单引号** here-string（`@'...'@`），`$` 不会被展开
- **中文别走管道**：`... | python -`、`... | node` 会把中文丢成 `?`（上一版就这样写坏过文件）；控制台打印中文也会 GBK 乱码。解法：用 PowerShell here-string 直接 `WriteAllText` 写文件，或先写 `_out.txt` 再 `Get-Content -Encoding UTF8` 读
- `rg` 的 pattern 含引号时用 PowerShell 单引号包住，否则 `\"` 会解析炸掉
- **临时文件每轮清干净**：`_*.py` `_*.js` `_*.txt` `_*.log` `_*.db` 以及 `__pycache__\_*.pyc`，删除用 `[System.IO.File]::Delete($p)`

## 硬约束：数据

- **业务记录一律进 SQLite**，走 `app/storage.py`（包内模块用 `from . import storage`）。不要把历史记录写 localStorage —— 用户明确要求过，换设备或清缓存就没了
- localStorage 只允许放纯外观偏好（现存的只有 `tb_theme` 这一个）
- **必须把 `TB_DB_PATH` 指到临时库**做测试，绝不碰 `data/app.db`

## 新增一个工具：五处改动

| # | 位置 | 做什么 |
| --- | --- | --- |
| 1 | `app/weekly_review.py` | 新建工具模块，`router = APIRouter()`（包内模块之间用相对导入，如 `from . import storage`） |
| 2 | `templates/weekly-review.html` | 新建单文件页面（原生 JS，无构建步骤） |
| 3 | `app/main.py` | `from .xxx import router as xxx_router` + `app.include_router(xxx_router)`，挨着现有注释块排 |
| 4 | `templates/home.html` | `<div class="grid">` 里加一张 `<a class="tool" data-cat="..." href="/xxx">` 卡片 |
| 5 | `README.md` | 加一行 `http://127.0.0.1:8000/xxx` + 一句话说明 |

可复制骨架全部在 `references/snippets.md`。

## 模板必须带的四件套

缺任何一个都会出问题：

```html
<link rel="stylesheet" href="/static/theme.css">
<script src="/static/theme.js"></script>
<script src="/static/particles.js"></script>
<script src="/static/auth-guard.js"></script>
```

- `theme.css` + `theme.js` → 深色主题跟随全站（首页切一次，所有工具跟着变）
- `particles.js` → 动态粒子背景
- `auth-guard.js` → 会话过期时任何接口返回 401 自动跳回登录页
- 另外要在 `theme.css` **之前**放这一行，否则深色下会闪一下白：
  `<script>try{if(localStorage.getItem('tb_theme')==='dark'){document.documentElement.setAttribute('data-theme','dark')}}catch(e){}</script>`
- `<meta name="theme-color">` 改成这个工具的主色
## 可选公共件（放 `static/`，各工具按需引）

| 文件 | 全局变量 | 干什么 | 现在的例子 |
| --- | --- | --- | --- |
| `voice.js` | `window.TBVoice` | 朗读。用浏览器自带语音，不联网、不花钱、不用后端 | `templates/socratic.html` |
| `export-md.js` | `window.TBExport` | 拼 Markdown / 生成干净文件名 / 下载 .md / 复制 | `templates/socratic.html` |

都做成「没引到就整块消失」，页面里先这样拿，拿不到就不画按钮：

```js
var EX = (window.TBExport && typeof window.TBExport.chat === 'function') ? window.TBExport : null;
```

`TBExport` 常用：

- 拼：`h(级别, 文字)` / `para` / `quote` / `bullets` / `numbered` / `kv([[k,v]])` / `table(表头, 行)` / `fence(代码, 语言)` / `hr`
- 组：`chat({title, meta, turns:[{name, note, text}]})`、`doc({title, meta, body:[块]})`
- 出：`filename(名字)`（洗非法字符 + 补日期）、`download(md, 文件名)`、`copy(md)`、`run(build, {done})`、`attach(按钮, build, {mode})`
- `build` 可以是字符串、`{md, filename}`、函数，或返回它们的 Promise —— 需要先拉接口再导出的场景用得上

两个约定：下载默认带 UTF-8 BOM（Windows 记事本打开中文不乱码），复制会自动从 `navigator.clipboard` 退回 `execCommand`（线上是 http，拿不到剪贴板 API）。

坑：这类公共件自己的注释里**别写裸的 `</script>`**，谁要把它内联进 HTML 会提前闭合标签。

## 颜色：一律用变量，不要硬编码

- 底色 / 文字 / 描边 / 卡片用 `var(--tb-bg)` `var(--tb-text)` `var(--tb-line)` `var(--tb-card)` `var(--tb-ink)` `var(--tb-muted)` `var(--tb-field)` `var(--tb-line-2)`
- 需要「深色底上好看的那个彩色」时，写 `var(--c-7dd3fc)` 这种形式 —— `theme.css` 会自动给浅色模式换成深一档的版本。**直接写 `#7dd3fc` 在浅色模式下会看不清**
- 工具自己的强调色用 `--acc` / `--acc-d` / `--acc-l` / `--acc-line`，别去占用 `--tb-*`
- 参照写法见 `templates/translator.html` 和 `templates/ai_chart.html`

## 交互约定

- 触控目标 ≥ 44px；`<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">`
- 原生 JS，`fetch` 走同源相对路径，**不要引 CDN**（线上被墙或断网就废）
- 首页卡片介绍文案：一句话，**60 字以内**（用户要求过精简，别写成功能清单）
- 长列表 / 聊天类页面注意滚动位置，用户踩过「新回复在下面看不见，还得往下拉」这个坑

## 数据库：storage.py 用法

```python
from . import storage

TOOL = 'weekly-review'

def _user(request: Request) -> str:
    # LoginGate 中间件把登录用户名写在这里；没登录根本走不到路由
    return getattr(request.state, 'user', '') or ''
```

| 函数 | 说明 |
| --- | --- |
| `storage.add_record(tool, user, title, payload)` | 写一条，返回含 `id` / `created_at` |
| `storage.list_records(tool, user, limit)` | 最近 N 条，`payload` 已还原成 dict |
| `storage.get_record(user, rid)` | 取一条，不存在返回 `None` |
| `storage.update_record(user, rid, payload=..., title=...)` | 改一条，返回受影响行数 |
| `storage.delete_record(user, rid)` | 删一条，返回受影响行数 |

规则：

- 写操作一律 `try / except storage.StorageUnavailable`，返回 `{'ok': False, 'message': str(exc)}`
- **`update` / `delete` 返回 0 说明这条记录不属于当前账号** —— 要给 403 或 404，不能当成功
- 前端传上来的 payload 先做白名单归一化 + 长度截断，别整包往库里塞
- 接口统一 JSON：`{'ok': True, ...}` / `{'ok': False, 'message': '...'}`
- 慢活儿（请求大模型、抓网页、读文件）用 `run_in_threadpool` 包一层，别卡住事件循环
- 首页分类是另一套：`storage.cats_state / cat_add / cat_rename / cat_delete / assign_apply`，每次改动后把**完整状态**返回给前端整块重画

## 测试：必须真跑，不许只写不跑

- Python 用 `.venv\Scripts\python.exe`
- **先把 `TB_DB_PATH` 指到临时库**，绝不碰 `data/app.db`：
  ```powershell
  $env:TB_DB_PATH = "$env:TEMP\tb-test-xxx.db"
  ```
- 起真服务用随机端口（`uvicorn main:app --port 8321`），用 `Invoke-WebRequest` 打真接口
- 改过 JS 要 `node --check <file>`；如果是内联在 HTML 里的，抠出来再 check
- 前端交互用 jsdom：模块在 `$env:TEMP\tbjsdom\node_modules`，用 `$env:NODE_PATH` 指过去
- 测完删临时库和临时文件

## 发布

```powershell
.\deploy\deploy.ps1
```

本地打包 → scp → 服务器重建镜像 → 健康检查。只改代码是秒级；改了 `requirements.txt` 才会重新装依赖。

**服务器 `root@123.57.222.118` 上任何会改变状态的操作，动手前必须先问用户同意。** 只读命令（`docker ps` / `docker logs` / `ls` / `cat` / 只读 sqlite 查询）可以直接跑。完整清单见 `AGENTS.md`。

## 交付时怎么说

- 改了哪些文件（写路径，让用户能点开）
- 影响范围：哪些页面、哪些数据会动，哪些不动
- 怎么验证的：**实际跑了什么命令、结果是什么**。没跑过的不要写成跑过了
- 用中文，简洁，不要套话