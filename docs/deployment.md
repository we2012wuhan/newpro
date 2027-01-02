# 部署与运维

## 1. 本地运行

```powershell
.\.venv\Scripts\python.exe -m uvicorn main:app --reload --port 8000
```

默认访问：

```text
http://127.0.0.1:8000/
```

## 2. Docker 部署

生产服务器：

```text
root@123.57.222.118
```

主要容器：

| 容器 | 说明 |
| --- | --- |
| `toolbox` | 本仓库应用，容器端口 8000 |
| `romantic_easley` | DeepTutor 当前版本 |
| `romantic_easley_old` | 旧回滚点，保留 |

工具箱 compose 位于：

```text
/opt/toolbox/docker-compose.yml
```

持久化数据位于：

```text
/opt/toolbox/data
```

## 3. 反向代理

公网域名通过 Caddy 进入，工具箱只从 Caddy 接收请求。应用容器端口不应直接暴露为新的公网入口。

`/video-tools` 的单文件上传上限由应用侧 `VIDEO_MAX_MB`（默认 300 MB）控制，Caddy 默认不限制请求体。如果将来换成 nginx，需要额外配置 `client_max_body_size` 才能传大视频——那属于服务器变更，先说明再动。

## 4. 环境变量

敏感配置只放 `.env` 或服务器环境变量，不进入源码和前端：

- DeepSeek Key、Base URL、模型名；
- OCR.space Key；
- GitHub Token；
- 火山 TTS/ASR/实时语音凭据；
- 登录账号和签名相关配置。

视频小工具不需要新增 Key：它复用 `imageio-ffmpeg` 自带的 ffmpeg（镜像里已有），只有 `VIDEO_MAX_MB` / `VIDEO_DAILY_JOBS` / `VIDEO_TTL_DAYS` / `VIDEO_MAX_ACTIVE` / `VIDEO_MAX_UPLOADS` / `VIDEO_WAVE_MAX_SECONDS` / `VIDEO_DIR` / `VIDEO_FFMPEG` 这些可选限额和路径变量。音频配图的 AI 背景图复用现有 `/image-gen` 配置和额度，不额外加 Key。

每日笔记不需要新增 Key：图片相关只有 `NOTES_IMAGE_MB`（单张图片上限，默认 10 MB）、`NOTES_TOTAL_MB`（每账号图片总量，默认 2048 MB）和 `NOTES_DIR`（默认 `data/notes/`）三个可选变量；笔记 AI 分析与月度复盘卡片共用已有的文本模型 Key，并共用 `NOTES_ANALYSIS_DAILY`（每账号每天生成次数，默认 30）额度。图片走同一个表单上传接口，Caddy 默认不限制请求体；若换 nginx，同样需要 `client_max_body_size`。

内容实验室需要新增 `REDFOX_API_KEY`（RedFox 控制台按次计费，覆盖小红书 / 抖音 / 快手 / 视频号 / B站 / 公众号 / 今日头条 / 微博 / 知乎 / 百家号 / TikTok / YouTube / Instagram / X 共 14 个平台的搜索，单次约 ¥0.04–0.06；按链接拆解支持其中 10 个平台，单次约 ¥0.04–0.06），并可选配置 `REDFOX_BASE_URL`、`CONTENT_LAB_DAILY_BUDGET`（默认 3 元）、`CONTENT_LAB_CACHE_HOURS`（默认 6 小时）和 `CONTENT_LAB_DOWNLOAD_MAX_MB`（视频下载单文件上限，默认 2048 MB）。Key 只在服务端环境变量里，不进入页面、日志和构建产物；没有 Key 时页面提示未配置，选题库仍可用。预算和缓存只减少重复调用，实际账单以 RedFox 控制台为准。

联网搜索的 RedFox 通道复用同一个 `REDFOX_API_KEY`：「视频热点」用 `WS_` 账本前缀、「RedFox库」用 `RF:` 前缀，缓存和预算都与内容实验室分开；「RedFox库」只开放小红书 / 抖音 / B站 且每次只查选中的一个平台（单次约 ¥0.04–0.06）；可选 `WEB_SEARCH_VIDEO_BUDGET`（默认 1 元/天）、`WEB_SEARCH_VIDEO_CACHE_HOURS`（默认 6）、`WEB_SEARCH_REDFOX_BUDGET`（默认 3 元/天）、`WEB_SEARCH_REDFOX_CACHE_HOURS`（默认 6），预算 `0` 表示不设上限。没有 Key 时页面隐藏视频热点，平台下拉选平台会提示不可用并退回「选择平台」。

知识库 `/kb` 复用全站文本模型 Key 生成导图与回答，向量走 OpenAI 兼容 `/embeddings`：需要 `EMBED_API_KEY`（以及可选的 `EMBED_BASE_URL`、`EMBED_MODEL` 默认 SiliconFlow `BAAI/bge-m3`、`EMBED_DIM` 默认 1024）。可选变量：`KB_DIR`（默认 `data/kb/`）、`KB_UPLOAD_MB`（默认 30）、`KB_TEXT_MAX`（默认 500000）、`KB_EMBED_BATCH`（默认 16）、`KB_MAP_INPUT_CHARS`（默认 12000）、`KB_VECTOR_BACKEND`（`auto` / `milvus` / `sqlite`，默认 `auto`）。Linux 服务器上由 `pymilvus` 提供 Milvus Lite 索引，落在 `data/kb/kb_milvus.db`，它只是从 SQLite 回填的可重建索引，删掉后下次检索会自动重建；Windows 或无 `pymilvus` 时自动回退 SQLite 暴力检索，不影响功能。没有 `EMBED_API_KEY` 时退化为纯关键词检索。

QQ 邮箱 `/mail` 需要 `QQMAIL_ADDR`（QQ 邮箱地址）和 `QQMAIL_AUTH_CODE`（QQ 邮箱授权码，不是 QQ 密码；同一授权码同时用于 IMAP 收信和 SMTP 发信），可选 `QQMAIL_IMAP_HOST` / `QQMAIL_IMAP_PORT`（默认 `imap.qq.com` / `993`，SSL）和 `QQMAIL_SMTP_HOST` / `QQMAIL_SMTP_PORT`（默认 `smtp.qq.com` / `465`，SSL）。授权码只在服务端环境变量（`/opt/toolbox/.env`）和容器环境里，页面、接口、日志和数据库都不保存或返回；发信的收件人 / 附件大小上限在 `app/qqmail.py` 里固定。修改 `.env` 后需要重新发布 / 重建容器才会生效。

MinerU 文档解析 `/mineru` 的「轻量解析」不需要 Key（按 IP 限流）；「精准解析」需要单独配置 `MINERU_API_KEY`（MinerU 控制台申请的 Token，只在服务端环境变量里，页面、前端和日志都不会拿到），可选 `MINERU_BASE_URL`（默认 `https://mineru.net`）、`MINERU_MAX_MB`（精准解析单文件上限，默认 200，范围 1–200）、`MINERU_ZIP_MAX_MB`（服务端拉取结果 ZIP 的内存上限，默认 200，范围 1–500）。上传的文档会经服务端转发给 MinerU 第三方解析，本机不保存原文；不配 Key 时页面只开放轻量解析并提示原因。

电子书阅读器 `/books` 不新增任何 Python 依赖，也不新增 Key：与影音库共用同一个 OpenList（`ALIST_USERNAME` / `ALIST_PASSWORD` / `ALIST_URL` / `ALIST_ROOT`），只读列目录和代理字节流。可选 `BOOKS_ROOT`（OpenList 绝对路径，如 `/阿里云盘/电子书`）是电子书自己的独立根目录，不填时跟随 `ALIST_ROOT`；它只影响 `/books`，之后可以把 `/media` 收窄到影音目录、`/books` 单独指向电子书目录，设错不会放宽权限（越界路径一律拒绝）。前端库 pdf.js 3.11.174（含 `cmaps/` 与 `standard_fonts/`）、epub.js 0.3.93、JSZip 3.10.1 已自托管在 `static/vendor/`（版本 / 来源 / 许可证 / SHA-256 见 `static/vendor/README.md`），打包时随仓库一起上传，无需 npm / 构建步骤，也不请求 CDN；书架首屏不加载它们，打开 PDF / EPUB 时才按需注入。`/books/stream` 与 `/media/stream` 一样，书文件字节流经过服务器公网带宽、不落本地磁盘，服务器上不做转码或 OCR；修改 `.env` 后需要重新发布 / 重建容器才会生效。数据库新增 `book_state` 与 `book_highlights`（划线 / 摘录）表，首次启动自动建表，不影响旧数据。书文件字节与 EPUB 进度索引的缓存只在用户浏览器 Cache Storage（按路径 + 大小 + 修改时间失效，上限 8 本 / 320MB），不需要服务器磁盘、新增环境变量或改动 `/books/stream` 响应头。

具体变量名以 `.env.example` 为准。本文档不记录任何真实 Key。

## 5. 发布流程

本地发布入口：

```powershell
.\deploy\deploy.ps1
```

发布链路：

```text
本地打包
  -> 上传服务器
  -> Docker Compose 重建/启动
  -> 健康检查
```

发布前必须确认：

- 本地测试通过；
- 没有把 `.env`、`data`、下载文件打进源码包；
- 需要数据库变更时已有备份；
- 用户已明确同意服务器变更；
- 已说明回滚方式。

## 6. 服务器安全规则

可直接执行的只读操作：

- `docker ps/inspect/logs/images/port`；
- `df`、`du`、`ls`、`cat`；
- `systemctl status`；
- 只读 SQLite 查询；
- GET/HEAD 探活。

必须先征得同意：

- 容器启动、停止、重启、删除和重命名；
- 镜像拉取、打标签和删除；
- 数据卷创建、修改和删除；
- 上传或覆盖脚本、配置和 `.env`；
- Compose 重建；
- 防火墙、安全组、系统服务和 crontab 变更。

## 7. 备份

需要备份：

```text
/opt/toolbox/data
/opt/toolbox/.env
```

DeepTutor 备份位于 `/root/dt-backup/`，不能清理。

## 8. 回滚

- 应用代码回滚不自动删除业务数据。
- 镜像或容器回滚前保留旧镜像与 Compose 配置。
- 数据库结构变更前创建备份。
- 第三方服务变更保留旧 Key 的过渡期，确认新 Key 可用后再禁用旧 Key。
