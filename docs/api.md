# 接口设计

## 1. 接口约定

- 同源请求，不开放跨域访问。
- 普通 JSON 结果统一包含 `ok`。
- 失败时返回可读的 `message`、`msg` 或 `detail`。
- 页面请求未登录时重定向到 `/login`。
- API 请求未登录时返回 `401 JSON`。
- 长耗时模型调用使用线程池、SSE 或后台处理，不能阻塞事件循环。

普通成功示例：

```json
{
  "ok": true,
  "result": {}
}
```

普通失败示例：

```json
{
  "ok": false,
  "message": "服务端没有配置模型 Key"
}
```

## 2. 认证接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/login` | 登录页 |
| GET | `/api/auth/status` | 是否已创建账号 |
| GET | `/api/auth/me` | 当前用户 |
| POST | `/api/auth/setup` | 首次创建账号 |
| POST | `/api/auth/login` | 登录 |
| POST | `/api/auth/logout` | 退出 |
| POST | `/api/auth/password` | 修改密码 |

## 3. 工具页面接口

> `/design-assistant?tab=design` 的拖拽画布是纯前端能力，不新增后端接口；草稿保存在浏览器 `localStorage`（`tb_da_canvas_v1`），导入 / 导出都是本机 JSON 文件。
>
> `/design-assistant?tab=sense` 的「懂点设计」页签复用既有 `POST /design-sense/api/generate`（SSE），不新增接口。

每个工具通常提供一个页面 GET：

```text
/ai-chart
/bill-analysis
/buy-helper
/design-assistant
/video-download
/goal-split
/focus
/reading-practice
/translator
/voice-chat
/image-studio
/image-gen
/video-gen
/article
/article?tab=ideas
/video-tools
/content-lab
/books
/music
/golden-circle
/quiz
/kanban
/notes
/notes/quick
/review-agent
/writing-ideas      # 302 -> /article?tab=ideas
```

以及一个或多个同名前缀 API：

```text
/<tool>/api/status
/<tool>/api/<action>
/<tool>/api/<resource>
/<tool>/api/<resource>/{id}
```

例如：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| POST | `/translator/api/translate` | 中英双向翻译 |
| POST | `/buy-helper/api/analyze` | 比价分析 |
| GET | `/design-assistant/api/status` | 读取应用状态和当前文本模型 |
| POST | `/design-assistant/api/generate` | 流式生成拖拽式设计工具架构方案（SSE） |
| POST | `/design-sense/api/generate` | 流式生成设计学习诊断 |
| GET | `/3d-lab/api/designs` | 读取参数化 3D 方案 |
| POST | `/3d-lab/api/designs` | 保存参数化 3D 方案 |
| DELETE | `/3d-lab/api/designs/{id}` | 删除参数化 3D 方案 |
| GET | `/image-studio/api/presets` | 读取图片处理方案（只含参数） |
| GET | `/image-studio/api/presets/{id}` | 读取单条图片处理方案，供 `?r=<id>` 深链 |
| POST | `/image-studio/api/presets` | 保存图片处理方案 |
| DELETE | `/image-studio/api/presets/{id}` | 删除图片处理方案 |
| GET | `/image-gen/api/status` | 文生图是否就绪、可选模型清单、今日额度、风格 / 比例 / 清晰度 |
| GET | `/image-gen/api/jobs` | 最近 20 个生成任务 |
| POST | `/image-gen/api/jobs` | 创建异步生成任务，返回 `202`；缺 Key 为 `503`，额度不足为 `429` |
| GET | `/image-gen/api/jobs/{id}` | 查询任务进度（`queued` / `running` / `succeeded` / `failed`） |
| DELETE | `/image-gen/api/jobs/{id}` | 删除已结束任务和图片；生成中的任务返回 `409` |
| GET | `/image-gen/api/jobs/{id}/files/{n}` | 登录后读取第 n 张生成图 |
| GET | `/video-gen/api/status` | 文生视频是否就绪、可选模型、比例 / 分辨率 / 时长选项、默认值、每日秒数 / 今日已用 / 剩余、活动任务上限、保留天数、参考价格；不返回 Key 和远端任务 ID |
| GET | `/video-gen/api/jobs` | 最近 20 个文生视频任务（不含 `remote_task_id`） |
| POST | `/video-gen/api/jobs` | `{prompt, ratio, resolution, duration, generateAudio, watermark, seed, model}` 创建异步任务，返回 `202`；参数非法 `400`，缺 Key `503`，活动任务已满 `409`，今日额度不足 `429` |
| GET | `/video-gen/api/jobs/{id}` | 查询任务进度（`queued` / `running` / `succeeded` / `failed` / `cancelled` / `expired`）、阶段、错误和成品信息；跨账号 `404` |
| DELETE | `/video-gen/api/jobs/{id}` | 删除已结束任务和视频文件；排队 / 生成中返回 `409`；不退还已占用的每日秒数 |
| GET | `/video-gen/api/jobs/{id}/file` | 登录后读取自己的成品 MP4，`inline` 播放，附 UTF-8 文件名；跨账号或文件不存在 `404` |
| GET | `/article/api/status` | 文章写作就绪状态、可选模型 / 类型 / 语气 / 配图风格（含 Notion、漫画信息图）、今日额度和保留天数 |
| POST | `/article/api/outline` | 只生成结构化大纲，不落库、不出图；每用户每分钟最多 6 次 |
| GET | `/article/api/jobs` | 最近 20 个文章任务（不含完整正文） |
| POST | `/article/api/jobs` | 用确认过的大纲创建异步任务，返回 `202`；可选 `sourceIdea` 记录选题来源；缺模型为 `503`，额度不足为 `429` |
| GET | `/article/api/jobs/{id}` | 查询任务，含大纲、逐节正文、图片 URL 和导出地址 |
| POST | `/article/api/jobs/{id}/refine` | 对正文里选中的文字做 `polish` / `expand`，返回预览结果但不落库；每用户每分钟最多 12 次 |
| POST | `/article/api/jobs/{id}/paragraph` | 保存编辑后的整段正文，重算字数并同步历史摘要；生成中的任务返回 `409` |
| DELETE | `/article/api/jobs/{id}` | 删除已结束任务、正文和配图；生成中的任务返回 `409` |
| GET | `/article/api/jobs/{id}/images/{n}` | 登录后读取第 n 张配图 |
| GET | `/article/api/jobs/{id}/export/html` | 网页版 HTML，`images=url\|relative\|placeholder` |
| GET | `/article/api/jobs/{id}/export/wechat` | 公众号内联样式 HTML；`fragment=1` 返回可复制片段 |
| GET | `/article/api/jobs/{id}/export/md` | Markdown 附件 |
| GET | `/article/api/jobs/{id}/export/zip` | 网页版、公众号版、Markdown、图片和 README 的 ZIP |
| GET | `/article/api/docs` | 当前账号的智能写作文档摘要（`id / title / rev / chars / created_at / updated_at`），按最近更新倒序；返回 `count`、`limit`，以及图片上限 `imageMaxBytes`（默认 10 MB）和 `imageLimit`（每篇 100 张） |
| POST | `/article/api/docs` | `{title?, content?}` 新建文档；标题空为「未命名文档」，正文上限 20 万字；超过每账号 100 篇 `409` |
| GET | `/article/api/docs/{doc_id}` | 读取完整文档（含 `content`）；不存在 / 非法 id / 跨账号 `404` |
| PATCH | `/article/api/docs/{doc_id}` | `{title?, content?, rev}` 保存标题或正文；缺 `rev` 或没有可改字段 `400`；`rev` 过期 `409` 且带 `conflict:true` 和当前 `item` |
| DELETE | `/article/api/docs/{doc_id}` | 删除文档及其图片目录；不存在 / 跨账号 `404` |
| POST | `/article/api/docs/{doc_id}/images` | multipart `file` 上传图片并返回 `item.url / item.markdown / mime / bytes`；只接受按文件头识别为 JPEG / PNG / GIF / WebP 的图片，单张 ≤10 MB、每篇最多 100 张、每篇合计 ≤200 MB；非图片或内容不符 `400`，超大小 `413`，超数量 / 总量 `409`，文档不存在或跨账号 `404` |
| GET | `/article/api/docs/{doc_id}/images/{name}` | 登录后读取本文档自己的图片，`private` 缓存 + `nosniff`；文件名只接受 32 位十六进制 + 图片后缀，跨账号或非法名 `404` |
| POST | `/article/api/docs/{doc_id}/refine` | `{action: polish\|rewrite\|expand\|shorten\|custom, text, instruction?, before?, after?}` 对选中文字做 AI 改写，返回建议文本但不落库；`text` 上限 1600 字，`custom` 必须带 200 字以内的 `instruction`，前后文各最多 400 字；缺模型 `503`，模型失败 `502`，每用户每分钟最多 12 次 `429`；返回 `actionLabel / selection / text / truncated / limit` |
| GET | `/video-tools/api/status` | 视频工具就绪状态（ffmpeg / 编码器）、上传上限、今日额度、保留天数、可用操作；另含音频配图上限 `waveMaxSeconds` 和画幅 / 渐变预设 |
| POST | `/video-tools/api/uploads` | multipart 流式保存并探测视频或音频，成功后 `201`；格式不对 `400`，超过上限 `413`，素材数已满 `409` |
| GET | `/video-tools/api/uploads` | 当前账号最近的素材（含 `media` 类型、时长、分辨率、编码、是否有音轨） |
| POST | `/video-tools/api/backgrounds` | multipart 保存音频配图的背景图（JPG / PNG / WebP，≤12 MB），返回随机文件名；格式或内容不对 `400`，超过上限 `413` |
| DELETE | `/video-tools/api/uploads/{id}` | 删除素材及其任务行和文件；还有排队 / 运行中任务时 `409` |
| POST | `/video-tools/api/jobs` | `{uploadId, kind, params}` 创建任务，返回 `202`；`kind` 为 `clip / gif / audio / frames / contact / compress / wave`；参数越界或音频 / 视频类型不匹配 `400`，背景图不存在 `400`，缺 ffmpeg 或存储不可用 `503`，活动任务满 `409`，额度用完 `429` |
| GET | `/video-tools/api/jobs` | 最近 20 个任务；`?kind=wave` 只回音频配图任务（先取更多再筛，最多 20 条） |
| GET | `/video-tools/api/jobs/{id}` | 查询任务进度、说明和产物列表 |
| DELETE | `/video-tools/api/jobs/{id}` | 删除已结束任务和产物；运行中 `409`，跨账号 `404` |
| GET | `/video-tools/api/jobs/{id}/files/{index}` | 按产物白名单下载；只认已登录账号自己的任务 |
| GET | `/content-lab/api/status` | 内容实验室状态：RedFox 是否配置、文本模型是否可用、今日预算 / 已花 / 调用次数、缓存时长、选题库计数、内容罗盘、14 个平台的 `id / label / breakdown / dateFiltered / 搜索价 / 详情价`、视频下载平台 / 单次费用 / 大小上限和各接口估算费用；只返回布尔值，不暴露 Key |
| POST | `/content-lab/api/radar` | `{keyword, platform, days, limit}`；`platform` 为 14 个平台之一（`xiaohongshu / douyin / kuaishou / shipinhao / bilibili / gongzhonghao / jinritoutiao / weibo / zhihu / baijiahao / tiktok / youtube / instagram / x`），`days` 1–30（仅部分平台生效，响应带 `dateFiltered`），`limit` 5–50。返回归一化作品、机会分（含 `reasons`）、热话题、平台提示、缓存 / 费用和预算状态；小红书只取 `articles` 里的关键词命中结果，平台附带的 `latestHotArticles` 热门兜底不会混入列表，只在 `tips` 里说明；参数非法 `400`，额度不足 `429`，RedFox Key 缺失 `503`，上游失败 `502` |
| GET | `/content-lab/api/history?limit=100` | 机会雷达搜索历史（默认 100，最大 500），按时间倒序；每条含 `platform / platformLabel / keyword / days / limit / resultCount / cached / cost / createdAt`，返回 `history` 和 `total`；缓存命中也会记录 |
| DELETE | `/content-lab/api/history/{id}` | 删除一条搜索历史；跨账号或不存在 `404` |
| DELETE | `/content-lab/api/history` | 清空当前账号的全部搜索历史，返回删除条数 |
| POST | `/content-lab/api/breakdown` | `{url, force}` 拆解作品：`url` 可以是作品链接，也可以是带文字和口号的整段分享文案，服务端自动取其中第一个链接。先按作品 ID 查库，已有拆解且 `force=false` 直接返回（`reused=true`、费用 0）；否则拉 RedFox 详情、调用文本模型并自动入库。支持小红书 / 抖音 / 快手 / 视频号 / B站 / 今日头条 / TikTok / YouTube / Instagram / X；公众号 / 微博 / 知乎 / 百家号只支持雷达搜索和收藏。返回 `item / analysis / llmUsed / llmError / saved / cached / cost`；链接不属于支持平台 `400`，取不到详情 `404`，Key / 模型 / 上游问题分别按状态码返回 |
| POST | `/content-lab/api/watch-review` | 观众视角观看判断：`{url?, title?, content, comments?, firstTake?, userVerdict, confidence, watched}`。`url` 可以是作品链接或整段分享文案，服务端自动提取第一个链接；`content` 是视频转述 / 字幕 / 摘要，必填 20–6000 字；`userVerdict` 为 `worth / skim / skip`（可空，但前端要求先选），`confidence` 0–100，`watched` 为 `not-yet / partial / done`。有链接时先拉 RedFox 详情（约 ¥0.04–0.06，缓存命中不计费），再调用文本模型按信息增量 / 证据与来源 / 逻辑严谨 / 行动价值四项打分并给优缺点、说服手法、带走结论和该核实的事；服务端会确定性计算「你与 AI」的一致度，并写入 `history`（`tool='watch-judge'`）。返回 `item / review / recordId / saved / cached / cost`；材料太短或链接栏找不到链接 `400`，模型未配置 `503`（不会先扣 RedFox），模型输出无法解析 `502` |
| GET | `/content-lab/api/watch-reviews?limit=20` | 当前账号的观看判断记录（默认 20，最大 100），按时间倒序；返回 `items` 摘要（标题 / 平台 / 双方结论 / 一致度 / 摘要 / 时间）和 `total` |
| GET | `/content-lab/api/watch-reviews/{id}` | 读取一条完整观看判断（含四维评分、优缺点、手法、依据和注意）；跨账号、非本工具或不存在 `404` |
| POST | `/content-lab/api/download` | `{url}` 或 `{text}`（可粘贴整段分享文案）：自动提取第一个链接并识别平台。抖音 / B站 / 小红书 / 快手 / 视频号走 RedFox 专用下载解析接口，微博走实时作品详情取 `videoUrl`；今日头条无下载接口、海外平台需代理，均返回 `400` 并说明原因。返回标题 / 作者 / 时长 / 封面 / 来源链接、短期 `token`、`downloadUrl`、`expiresIn`（2 小时）和本次费用（0.06）。解析结果不写 6 小时缓存，避免签名直链过期；同一账号同时只允许一条解析（`429`），额度不足 `429`，Key 缺失 `503` |
| GET | `/content-lab/api/download/{token}/file` | 按 token 代理转发视频并作为附件下载；只允许 token 归属账号访问，支持 `Range`，校验上游地址必须是公网 http(s)，默认上限 2048 MB（`CONTENT_LAB_DOWNLOAD_MAX_MB`）；token 过期或跨账号 `404`，上游错误 `502`，超过上限 `413` |
| GET | `/video-download/api/status` | 独立视频下载工具的状态：RedFox 是否可用、今日预算、下载单价、支持的平台和单条大小上限 |
| POST | `/video-download/api/parse` | `{url}` 或 `{text}`，参数和错误码与 `/content-lab/api/download` 一致；复用同一套解析核心，返回的 `downloadUrl` 指向 `/video-download/api/file/{token}` |
| GET | `/video-download/api/file/{token}` | 独立工具的附件转发入口；鉴权、归属校验、`Range` 和大小上限与 `/content-lab/api/download/{token}/file` 完全相同 |
| GET | `/content-lab/api/items?status=&limit=` | 当前账号选题库（默认最多 100，最大 300），带各状态计数；未知状态 `400` |
| POST | `/content-lab/api/items` | 手动把雷达候选存入选题库；按 `(platform, itemId)` 去重，已有选题的状态 / 标签 / 备注不会被覆盖；成功 `201` |
| GET / PATCH / DELETE | `/content-lab/api/items/{id}` | 读取、更新或删除选题；PATCH 只接受 `title / status / tags / note`，`status` 限五种状态，`tags` 必须是数组；跨账号 `404` |
| GET / PUT | `/content-lab/api/profile` | 读取或保存内容罗盘（`niche / audience / platforms / style / taboo / goal`），只在拆解时作为提示参考 |
| GET | `/quiz/api/status` | 出题就绪状态、可用题型 / 题量 / 难度和字数上限；只返回布尔值，不暴露 Key |
| POST | `/quiz/api/generate` | `{topic, material, types, count, level}` 出题；成功返回不含答案的 `quiz`；参数不合法 `400`，缺模型 Key `503`，4 秒内重复请求 `429`，模型返回不可用题目 `502` |
| GET | `/quiz/api/quizzes?page=1&pageSize=10` | 分页返回当前账号的出题记录摘要（题量、题型、作答次数和最近分数）；`pageSize` 取值 1–50，响应带 `page / pageSize / pages / total / hasPrev / hasNext`，越界页码夹回有效范围 |
| GET | `/quiz/api/quizzes/{id}` | 一套题的题干和选项、已收藏的题目下标、作答次数；已有作答时附带最后一次判分结果；跨账号 `404` |
| POST | `/quiz/api/quizzes/{id}/submit` | `{answers:{题目下标: 选项字母或填空文字}}`，服务端本地判分，返回总分、逐题对错、正确答案、解析、错项原因和考点；答错且作答过的题自动进错题库，答对自动移出；不存在的题 `404` |
| DELETE | `/quiz/api/quizzes/{id}` | 删除当前账号的一套题；错题和收藏的快照保留；跨账号 `404` |
| GET | `/quiz/api/wrong` | 当前账号的错题库，按最近更新排序；含题干、选项、你的答案、正确答案、解析、是否已收藏，以及来源试卷标题和题号 |
| DELETE | `/quiz/api/wrong/{id}` | 从错题库移除一条；跨账号 `404` |
| GET | `/quiz/api/fav` | 当前账号的收藏，按最近收藏排序 |
| POST | `/quiz/api/fav/toggle` | `{quizId, index}` 切换收藏状态，返回 `{fav:true\|false}`；原题删除后可从错题快照继续切换；找不到题 `404` |
| DELETE | `/quiz/api/fav/{id}` | 取消一条收藏；跨账号 `404` |
| POST | `/quiz/api/analysis-brief` | `{sources: both\|wrong\|fav, days: 0\|30\|90, keyword?, purpose: review\|knowledge\|plan}`，合并当前账号的错题和收藏并按 `(quizId, index)` 去重，做时间 / 关键词筛选后返回确定性统计（来源数、重叠数、题型、考点、试卷分布、时间跨度）、代表题目和不超过 6000 字的 `digest`；`digest` 明确标注「当前遗留错题不是历史错误率」，可直接作为 `/article` 的参考资料；参数范围不合法 `400`，存储不可用 `503` |
| GET | `/kanban/api/tasks` | 当前账号的全部任务，附带状态 / 优先级键名（优先级键 `p0`~`p3`，对应 P0 紧急 / P1 高 / P2 中 / P3 低，并带默认值 `defaultPriority=p2`）、难度键名（`difficulties: [{k,n}]`，`easy` 简单 / `medium` 中等 / `hard` 困难，默认 `defaultDifficulty=medium`）、标题 / 备注长度上限和 500 条上限；还返回 `categories`（内置 + 自定义分类 `[{k,n,c}]`，`c` 是色板 key）、`catColors`（可选色板）、`catNameMax=12`、`catMax=20`；另带 `holidays`（`{YYYY-MM-DD: 节日名}`，2025–2040 年法定节假日，春节含除夕至初三 4 天、劳动节 5/1–5/2、国庆 10/1–10/3，重合日以「·」连接如 `国庆·中秋`），供月视图标节假日；日视图按 `day` 过滤成当天看板，月视图在前端按 `day` 前缀（`YYYY-MM`）分月铺成月历，不另设接口 |
| POST | `/kanban/api/tasks` | `{title, note, status, priority, difficulty, cat, day, due}` 新建任务；页面会带上当前选中日期，不传时默认今天；优先级不传默认 `p2`，代码不区分大小写，旧的 `high / normal / low` 分别归一为 `p1 / p2 / p3`；`difficulty` 存 `easy / medium / hard`，也接受中文 `简单 / 中等 / 困难`（不区分大小写），不传默认 `medium`，其他值 `400`；`cat` 不传或空字符串为未分类（页面新建任务时默认带第一个分类的 key，没有分类时才传空），非空必须是当前账号已有分类 key；标题必填且 ≤120 字，备注 ≤1000 字，状态 / 优先级 / 难度 / 分类 / 日期不合法 `400`，任务已满 `409` |
| PATCH | `/kanban/api/tasks/{id}` | `{patch:{title?, note?, status?, priority?, difficulty?, cat?, day?, due?}}` 只更新白名单字段；切到已完成时记完成时间，移出时清掉；优先级同样接受 `p0`~`p3`（及旧别名）；`difficulty` 只接受 `easy / medium / hard` 或中文 `简单 / 中等 / 困难`，其他值（含空字符串）`400`；`cat` 清空字符串表示取消分类，未知分类 `400`；跨账号 `404` |
| DELETE | `/kanban/api/tasks/{id}` | 删除一条任务；跨账号 `404` |
| POST | `/kanban/api/tasks/{id}/start` | 专注台开始计时时调用：待办 → 进行中；已是进行中返回 `changed:false`；已完成返回 `ok:false` 且状态不变；跨账号 `404` |
| GET | `/kanban/api/cats` | 当前账号的可见分类列表（内置分类打底，叠加改名 / 换色 / 删除墓碑，再接自建分类）和可用色板 `blue / cyan / green / yellow / orange / red / pink / purple / gray` |
| POST | `/kanban/api/cats` | `{name, color}` 新建自定义分类（key 为 `c_` + 8 位十六进制）；名称去重、≤12 字、色板内颜色，重名 `409`、空名 / 坏颜色 `400`、超过 20 个 `400`；返回 `{item, categories}` |
| PATCH | `/kanban/api/cats/{key}` | `{name?, color?}` 改分类名 / 颜色，内置分类改名或换色会记覆盖行；重名 `409`，空名 / 坏颜色 `400`，找不到或已删除 `404`；返回 `{item, categories}` |
| DELETE | `/kanban/api/cats/{key}` | 删分类：自建分类删行，内置分类写删除墓碑；同时把引用该分类的任务 `cat` 清空为未分类；返回 `{categories, cleared}` |
| GET | `/study-assistant/api/maps` | 当前账号的导图摘要列表（`id / title / nodeCount / updatedAt / createdAt`），按最近修改倒序，最多 100 张；存储不可用 `503` |
| POST | `/study-assistant/api/maps` | `{title?, nodes?}` 新建；标题缺省「未命名导图」，`nodes` 缺省一个空节点；标题超过 80 字或结构超限 `400`，满 100 张 `409` |
| POST | `/study-assistant/api/maps/ai-generate` | `{topic, purpose?, depth?, breadth?}`，让大模型按主题生成一棵导图；`purpose` 取 `learning / project / writing / general`，`depth` 取 `brief / standard / deep`，`breadth` 取 3~6，非法值回落到默认；返回 `{ok, title, nodes, nodeCount, model, elapsed}`，**不落库**；空主题 / 超长主题 `400`，模型未配置 Key、超时、解析失败返回 `{ok:false, message}` |
| GET | `/study-assistant/api/maps/{id}` | 单张完整导图（含嵌套 `nodes` 与 `rev`）；不存在 / 跨账号 / 非 `study-map` 记录一律 `404` |
| PATCH | `/study-assistant/api/maps/{id}` | `{patch:{title?, nodes?, rev?}}`，`nodes` 为整棵森林替换；`rev` 过期 `409` 且带 `conflict:true` 与最新 `item`；成功保存 `rev+1`；空 patch / 非法结构 / 空标题 `400` |
| DELETE | `/study-assistant/api/maps/{id}` | 删除一张导图；不存在 / 跨账号 / 非本工具 `404` |
| GET | `/notes/quick` | 快捷语音速记页（登录后）：由 `TBASR`（`live: true`、`autoStop: false`、`maxSeconds: 300`）点一下麦克风开始实时转写，文字逐段显示在下方草稿框（停顿只切分识别片段，不结束录音）；再点一下麦克风结束，等识别队列排空后调用 `POST /notes/api/notes` 存成今天的笔记；支持 `PUT /notes/api/notes/{id}` 编辑和 `DELETE /notes/api/notes/{id}` 撤销 |
| GET | `/notes/api/status` | 笔记上限、日期列表、标签、总条数、图片已用空间和连续记录天数；可选 `today=YYYY-MM-DD` 指定浏览器本地日期，返回 `streak.current` / `longest` / `last` |
| GET | `/notes/api/month` | 某个月每天的记录条数，给左侧月历热力图用：`month=YYYY-MM`，不传默认本月；格式不对或年份超出 1970–2100 `400` |
| GET | `/notes/api/throwback` | 左栏「往年今日 / 随机旧笔记」：`day=YYYY-MM-DD`（默认今天）先找更早年份的同月同日记录，返回最近一年的一条代表笔记和当天条数 `sameDay`；没有时退回随机旧笔记（排除 `day` 当天），`random=1` 强制随机并可用 `skip=<note_id>` 避开当前显示的笔记；返回 `{kind: same_day\|random\|empty, anchor, note, sameDay}`；`day` 格式不对 `400`，非法 `skip` 忽略 |
| GET | `/notes/api/notes` | 按 `day` 取当天条目；`q` 搜文字 / 标签、`tag` 精确筛标签、`level` 按重要程度筛选（0 普通 / 1 重要 / 2 关键，可与搜索叠加）；结果按天和时间倒序，最多 300 条 |
| GET | `/notes/api/notes/{id}` | 单条笔记和图片列表；跨账号 `404` |
| POST | `/notes/api/notes` | multipart：`content`、`day`、`tags`（JSON 数组或空格分隔）、`importance`（0 普通 / 1 重要 / 2 关键，默认 0）、`images`（最多 9 张）；文字和图片至少有一个；重要程度不合法 `400`；图片类型、单张大小、账号总量超限分别 `400` / `413`；`content` 原样保存，可含 `**加粗**`、`==高亮==`、`==red\|彩色==` 标记，AI 分析和字数统计会先去掉标记 |
| PUT | `/notes/api/notes/{id}` | multipart：`content`、`day`、`tags`、`importance`（不传保持原值）、`removeImages`（要删的图片 ID JSON 数组）、`images`（新图）；只更新当前账号自己的笔记；`content` 的标记规则同上 |
| DELETE | `/notes/api/notes/{id}` | 删除笔记、图片元数据和图片文件；跨账号 `404` |
| GET | `/notes/api/images/{image_id}` | 登录后读取自己笔记的图片；`private` 缓存 + `nosniff`，不返回其他账号的文件 |
| GET | `/notes/api/analysis` | 日 / 周 / 月分析视图：`period=day\|week\|month`、`date=YYYY-MM-DD`；返回服务端统计、覆盖情况（含历史候选数量）、已有的分析缓存和当日剩余次数，不调用模型；当天未结束时 `meta.partial=true` 并带 `meta.asOf` |
| POST | `/notes/api/analysis` | `{period, date, force}` 生成分析；返回 strengths / gaps / improvements / nextPlan / connections 等字段；同一周期（含历史候选）没变时直接读缓存，`force=true` 强制重算；没有文字记录 `400`、模型未配置 `503`、当天次数用完 `429` |
| DELETE | `/notes/api/analysis` | 删除某个周期的分析缓存；笔记本身不动 |
| GET | `/notes/api/review/cards` | 某年 12 个月的复盘卡片和确定性统计：`year=YYYY`（省略为今年）；每月返回 `stats`、`card`（无则 `null`）、`status`（`empty\|draft\|confirmed`）、`meta`（是否缓存 / 过期 / 阶段性 / 生成时间等）和剩余额度；不调用模型 |
| POST | `/notes/api/review/cards/{month}/generate` | `{force}` 生成 / 重新生成某月复盘卡片（`month=YYYY-MM`）；同一输入（`input_hash` 相同）且未 `force` 时直接读缓存；卡片字段做清洗和证据校验（`noteId` 必须属于当月，`quotes` 必须能在原文找到，评分限制 1–5）；没有文字记录 `400`、模型未配置 `503`、当天次数用完 `429`（与笔记分析共用额度）、模型返回异常 `502` 且保留旧卡片 |
| PUT | `/notes/api/review/cards/{month}` | `{card, status}` 保存用户修改或确认卡片（`status` 为 `draft` / `confirmed`）；没有卡片 `404`；保存时同样做字段和证据校验；跨账号 `404` |
| DELETE | `/notes/api/review/cards/{month}` | 删除某月复盘卡片；返回 `{ok, removed}` |
| GET | `/notes/api/review/year` | 年度复盘看板：`year=YYYY`（省略为今年）；聚合 12 个月的记录统计与卡片，返回 `overview`（总量、月度条数、标签、重要程度、已生成月份数）、`scores`（三项 12 个月序列，无评分月份为 `null`）、`keywords`（关键词 12 个月热力数据）、`timeline`、`quotes` 和每月摘要；不调用模型 |
| GET | `/media/api/status` | 影音库是否已配置 OpenList、根目录、最近播放 / 收藏；只返回状态，不返回云盘凭据 |
| GET | `/media/api/list?path=` | 列出 OpenList 目录；路径越界 `400`，未配置或连不上 OpenList `503`，单个目录最多 500 项 |
| GET | `/media/stream?path=` | 经服务端代理媒体流并转发浏览器 `Range`；文件不落本地盘，仅支持 `ALIST_ROOT` 之内的路径 |
| GET | `/media/api/favorites` / `/media/api/recent` | 当前账号的收藏和最近播放 |
| POST | `/media/api/favorite` / `/media/api/progress` | 切换收藏、保存播放位置；按登录账号隔离 |
| GET | `/media/api/resources` | 资源搜索页状态：内置 / 自定义站点、转存是否就绪、令牌来源、默认保存目录、可写挂载、最近转存记录和活动任务数 |
| GET | `/media/api/resources/saves` | 当前账号最近 20 条转存记录和活动任务数 |
| GET | `/media/api/resources/save/{id}` | 单条转存记录；跨账号 `404` |
| POST | `/media/api/resources/save` | `{share_url, share_pwd?, dest?, title?}` 提交转存，返回 `202`；同一分享 + 目标已有活动任务时直接返回已有记录（`200`，`existing=true`）；链接无效 / 目录越界 / 目标为只读 / 缺转存令牌 `400`，活动任务满 2 个 `429`，存储不可用 `503`。任务由后台 worker 依次创建临时分享挂载、复制到目标目录、轮询 OpenList 任务并清理挂载 |
| DELETE | `/media/api/resources/save/{id}` | 活动任务改为取消并返回 `202`；已结束的记录直接删除；跨账号 `404` |
| GET | `/books` | 电子书页面（HTML 模板 `templates/books.html`，书架 + 阅读视图同页）；未登录重定向 `/login` |
| GET | `/books/api/status` | 电子书状态：`{ok, configured, connected, root, error}`；`configured` 表示已配 OpenList 凭据，`connected` 表示能登录并列出根目录，`root` 为实际生效的电子书根目录（`BOOKS_ROOT`，未设则 `ALIST_ROOT`，默认 `/`）；只返回状态，不暴露云盘凭据；未登录 `401` |
| GET | `/books/api/list?path=/&refresh=0` | 列出 OpenList 目录：返回 `{ok, path, root, crumbs:[{name,path}], items, truncated}`。`crumbs` 从根目录到当前目录；`items` 每项为 `{name, title, path, is_dir, format, size, modified, supported, hint, favorite, percent, locator, page, total, last_read_at}`，目录在前、按名称排序，支持的书籍 `format` 为 `pdf / epub / txt / md`，已知不支持的电子书（MOBI / AZW3 / KFX / FB2 / CHM / DJVU / LIT）与 HTML 保留但 `supported:false` 并带一行 `hint`，其它文件忽略；合并当前账号 `book_state` 的收藏与进度；单个目录超过 500 项截断并置 `truncated:true`；`refresh=1` 跳过 12 秒目录缓存。路径越界 `400`，OpenList 出错 `502`，存储不可用 `503` |
| GET | `/books/api/progress?path=` | 当前账号某本书的进度与收藏：`{ok, item}`，无记录时给默认值（`favorite:0 / percent:0 / locator:'' / page:0 / total:0 / last_read_at:''`）；路径越界或非支持书籍 `400` |
| POST | `/books/api/progress` | `{path, percent, locator, page?, total?, title?}` 保存阅读位置：`percent` 夹在 0–100，`page / total` 非负整数且 `total>0` 时 `page<=total`，`locator` 必须是对象且 JSON 序列化后 ≤4096 字符（各引擎约定见 `docs/data.md`；传 `locator:''` 或 `percent:0` 可显式复位），同时刷新 `last_read_at` 与 `title / format`；不改收藏；返回 `{ok, item}`；参数不合法或路径越界 `400`，存储不可用 `503` |
| GET | `/books/api/recent?limit=30` | 当前账号最近在读（`last_read_at` 非空，按最近阅读倒序；`limit` 1–100，默认 30）；返回 `{ok, items}`，项形状同列表项 |
| GET | `/books/api/favorites` | 当前账号收藏的电子书（按最近收藏倒序）；返回 `{ok, items}` |
| POST | `/books/api/favorite` | `{path, favorite, title?}` 切换收藏；只改 `favorite` 与 `updated_at`，不动阅读进度和 `last_read_at`；路径越界或非支持书籍 `400`；返回 `{ok, item}` |
| GET | `/books/api/highlights?path=` | 当前账号某本书的划线列表（按新建倒序，最多 2000 条）：返回 `{ok, items}`，每项 `{id, path, title, format, locator, quote, color, chapter, percent, createdAt, updatedAt}`，`locator` 为对象（TXT / MD `{v:1, ranges:[{block,start,end}]}`，EPUB `{v:1, cfiRange}`），`color` 固定 `yellow`；只支持 TXT / MD / EPUB，PDF 或非书籍路径 `400`（提示 PDF 暂不支持），路径越界 `400`，存储不可用 `503` |
| POST | `/books/api/highlights` | `{path, quote, locator, percent?, title?, chapter?, color?}` 新建划线：`quote` 去空白后不能为空且 ≤4000 字，`locator` 必须是 JSON 对象且序列化后 ≤4096 字符，`color` 只接受 `yellow`（缺省即 `yellow`），`percent` 夹在 0–100，`title` ≤240 / `chapter` ≤120（缺省标题取文件名）；每本书最多 1000 条（超出 `400`）；返回 `{ok, item}`；参数不合法 / 路径越界 / PDF `400`，存储不可用 `503` |
| DELETE | `/books/api/highlights/{id}` | 删除当前账号自己的一条划线；返回 `{ok, id}`；不存在或属于其他账号 `404`（「找不到这条划线」），存储不可用 `503` |
| POST | `/books/api/highlights/note` | 把选中文字或已有划线保存到**今天**的每日记录。传 `{id}` 时读取该划线（跨账号/不存在 `400`），传 `{path, quote, title?, chapter?, percent?}` 时直接保存（`quote` ≤2000 字，否则 `400`）；内容为 `「摘录」\n\n——《书名》 章节 · NN%`（无章节 / 进度为 0 时省略），标签为 `读书摘录` + 书名前 20 字；同一账号当天已有完全相同内容的笔记时不重复写入，返回 `{ok, duplicate:true, item}`，新写入返回 `{ok, duplicate:false, item}`（`item` 含 `id / day / content / tags / importance / createdAt / updatedAt`）；PDF `400`，存储不可用 `503` |
| GET | `/books/stream?path=` | 经服务端代理电子书字节流（`/books/stream`）：先校验路径在电子书根目录内且为支持格式，再经 OpenList 取临时直链并转发；透传 `Range` / `If-Range` 与上游 `200 / 206 / 416`、`Content-Length`、`Content-Range`、`Accept-Ranges`、`Last-Modified`、`ETag`，64 KB 分块，不落本地盘；`Content-Type` 按扩展名（PDF / EPUB / TXT / Markdown，上游常见 `application/octet-stream` 会被覆盖），加 `X-Content-Type-Options: nosniff` 与 `Cache-Control: private, max-age=60`；错误返回纯文本：越界或非支持格式 `404`，未登录 `401`，请求非法 `400`，OpenList / 上游失败 `502`，未配置 `503` |
| GET | `/music` | 网易云音乐页面（HTML 模板 `templates/music.html`，搜索 / 歌单 / 歌词 / 底部播放器；顶部「听歌 / 播客」页签，播客页签走 `/music/api/podcast/*`（网易云音乐电台 + 公开 RSS 播客库 + 按需解析地址），与听歌共用播放条）；未登录工具箱重定向 `/login` |
| GET | `/music/api/status` | 网易云登录状态：`{ok, logged_in, uid, nickname, avatar, vipType}`；cookie 只存在服务端，**不回显**；未登录工具箱 `401`，存储不可用 `503` |
| POST | `/music/api/qr/start` | 向网易云申请扫码登录二维码（`interface.music.163.com` 桌面客户端裸表单接口，`type=3`）：返回 `{ok, key, url}`，`url` 为 `https://music.163.com/login?codekey=<key>`（页面用自托管 qrcode-generator 画码）；无需已登录网易云；未登录工具箱 `401`，网易云请求失败 `502`（含风控 `-462` 与通用失败提示） |
| GET | `/music/api/qr/check?key=` | 轮询扫码状态：`{ok, state, message}`，`state` 为 `waiting`（未扫）/ `scanned`（已扫待手机确认）/ `expired`（已过期）/ `error`（含风控 `8821`、`-462`，提示稍后刷新二维码重试）；网易云返回 803 时在服务端取出 cookie（含 `MUSIC_U`，无则视为失败）写入 / 覆盖当前账号的 `music_auth`，返回 `{ok, state:'ok', message, logged_in:true, uid, nickname, avatar, vipType}`，**永不返回 cookie**；`key` 缺失或超过 128 字符 `400`，未登录工具箱 `401`，存储不可用 `503`，网易云请求失败 `502` |
| POST | `/music/api/logout` | 删除当前登录账号保存的网易云 cookie：`{ok, logged_in:false}`；未登录工具箱 `401`，存储不可用 `503` |
| GET | `/music/api/playlists` | 当前账号的网易云歌单（含「我喜欢的音乐」）：`{ok, items, uid, nickname, vipType}`，`items` 每项 `{id, name, cover, trackCount, specialType, subscribed, creator}`；没有保存 cookie 或网易云登录已失效（`need_login: true`）返回 `401`，网易云请求失败 `502`，存储不可用 `503` |
| GET | `/music/api/playlist?id=` | 歌单详情：`{ok, playlist:{id, name, cover, trackCount, creator, specialType, truncated}, items}`，`items` 每项 `{id, name, artists, artist, album, cover, duration, fee, alias}`；按 `trackIds` 顺序最多取前 500 首，缺详情的每 200 首一批调歌曲详情补齐，`truncated` 表示超过 500 首被截断；`id` 非法 `400`，歌单不存在或不可见 `404`，网易云请求失败 `502` |
| GET | `/music/api/search?q=&limit=20&offset=0` | 搜歌曲（歌名 / 歌手 / 专辑）：`q` 为空 `400`，`limit` 1–30（默认 20），`offset` 0–1000；返回 `{ok, items, total, limit, offset, q}`，项形状同歌单详情；网易云请求失败 `502` |
| GET | `/music/api/song/url?id=&level=exhigh` | 取播放直链：`level` 为 `standard / higher / exhigh / lossless / hires`（非法回退 `exhigh`），所选音质拿不到地址或网易云返回非 200 时自动回退 `standard` 重试一次；成功返回 `{ok, id, url, br, size, type, level, trial, expire}`，`http://` 直链统一换成 `https://`，`trial` 非空表示只能播试听片段；拿不到地址按情况返回中文 `400`（未登录「需要登录网易云账号」、已登录「暂时没有播放权限（可能需要 VIP 或已下架）」、歌曲不存在 / 拿不到播放地址）；`id` 非法 `400`，网易云请求失败 `502` |
| GET | `/music/api/lyric?id=` | 歌词：`{ok, id, lyric, translation, pure}`，`lyric` / `translation` 为 LRC 原文（超过 200000 字符截断），`pure` 表示纯音乐或无歌词；`id` 非法 `400`，网易云请求失败 `502` |
| GET | `/music/api/podcast/search?q=&limit=12&source=all` | 搜播客（两个源：网易云音乐 DJ 电台在前、Apple iTunes Search 在后，结果内存缓存 10 分钟，键带 source）：`q` 为空 `400`，`limit` 1–25（默认 12），`source` 为 `all`（默认）/ `itunes` / `netease`（未知值按 `all`）；返回 `{ok, q, limit, source, items, notice}`。`items` 每项多带 `source`：`itunes` 项 `{source:'itunes', collectionId, name, artist, cover, genre, episodeCount, feedUrl, feedId, country}`（`feedUrl` 只保留通过公开地址校验并规范化后的地址，否则为空）；`netease` 项 `{source:'netease', radioId, name, artist, cover, genre, episodeCount, feedUrl:'', feedId, collectionId:0, country:''}`（`feedId = sha1('netease://radio/<radioId>')[:16]`，已订阅可直接显示「打开」）。`all` 模式下单个源失败仍返回另一个源的结果，`notice` 给出失败源提示；两个源都失败才 `502`（以网易云音乐的错误为准）。无需登录工具箱 |
| GET | `/music/api/podcast/subscriptions` | 当前账号的播客订阅：`{ok, items}`，每项 `{feedId, feedUrl, source, title, author, image, description, siteUrl, createdAt, updatedAt}`（`source` 为 `netease` 或 `rss`，网易云源的 `feedUrl` 形如 `netease://radio/<radioId>`）；未登录工具箱 `401`，存储不可用 `503` |
| POST | `/music/api/podcast/subscribe` | 订阅播客，三种入参：`{collectionId}`（先 iTunes Lookup 取 feedUrl）、`{feedUrl}`（也接受 `url`；喜马拉雅专辑页链接 `ximalaya.com/album/<id>` / `/<分类>/<id>/` 会先转成 `https://www.ximalaya.com/album/<id>.xml`；只接受公开的 `http/https` 地址，本机 / 内网 / 单段内部主机名 / 带账号密码 / 数字主机 `400`）、`{source:'netease', radioId}`（网易云音乐 DJ 电台，`radioId` 须为正整数，否则 `400`「播客参数不对。」；订阅前调 `/weapi/djradio/get` + 单集列表验证，失败 `404`/`502`）。RSS 订阅前先抓取并解析一次验证（空内容 / 不是 RSS / 超过 12 MB / 含 `<!ENTITY` 声明 `400`；抓到小宇宙 `feed.xyzfm.space` 拦截网页时给出专用中文提示，其它网页提示「返回的是网页而不是 RSS」）；每账号最多 200 个订阅（超出 `400`）；返回 `{ok, item, existed, episodeCount, total}`；未登录工具箱 `401`，目录里没找到 `404`，节目没有公开 RSS 源 `400`，上游抓取失败 `502`，存储不可用 `503` |
| POST | `/music/api/podcast/unsubscribe` | 取消订阅：`{feedId}`；返回 `{ok, feedId, removed}`；`feedId` 非法 `400`，未登录工具箱 `401`，存储不可用 `503` |
| GET | `/music/api/podcast/feed?feedId=&refresh=0` | 已订阅播客的单集列表：RSS 源服务端抓取 RSS / Atom 并解析（逐跳校验重定向、最多 4 跳、12 MB 上限；30 分钟进程内缓存，`refresh=1` 带 ETag / If-Modified-Since 条件刷新，304 复用旧数据），顺便把订阅的标题 / 作者 / 封面 / 简介 / 站点更新到最新；网易云源走 `/weapi/djradio/get` + `/weapi/dj/program/byradio`（每页 100 条、最多 120 条，同样 30 分钟缓存，`refresh=1` 强制重取）。返回 `{ok, podcast, items, total, truncated, cached}`，`podcast` 为订阅项（带 `source`），`items` 每项 `{id, title, publishedAt, duration, audioUrl, summary, cover, link}`（按发布日期倒序，最多 120 条，`truncated` 表示超过 120 条被截断；网易云单集额外带 `songId`、`source:'netease'`，`audioUrl` 为空串，`id = sha1('netease:program:<programId>')[:24]`，播放地址不缓存进 feed）；`feedId` 非法或未传 `400`，没有订阅这个播客 `404`，上游抓取 / 解析失败 `502` 或 `400`，未登录工具箱 `401`，存储不可用 `503` |
| GET | `/music/api/podcast/url?feedId=&episodeId=` | 网易云源单集按需解析播放直链（网易云地址约 20 分钟过期）：需登录工具箱；`feedId` / `episodeId` 非法 `400`（「播客参数不对。」/「单集参数不对。」）；未订阅 `404`；订阅的不是网易云源 `400`（「不需要单独解析」）；`episodeId` 不在最近单集列表 `404`；从订阅的 `netease://radio/<id>` 找到该集 `songId`，用该账号保存的网易云 cookie（匿名也可）调 `/weapi/song/enhance/player/url/v1`（`level=standard`、`mp3`），成功返回 `{ok, feedId, episodeId, url, type, size, expire}`（`url` 统一 https，`expire` 为网易云 `expi`，缺省 1200 秒）；拿不到地址按情况 `400`（未登录且 code -110 提示需要登录、404 提示已下架、其它带网易云 code），网易云请求失败 `502`，存储不可用 `503` |
| GET | `/music/api/podcast/progress?feedId=&limit=60` | 收听进度：不带 `feedId` 返回最近收听（`limit` 1–200，默认 60），带 `feedId` 只看该播客；返回 `{ok, items}`，每项 `{feedId, episodeId, feedTitle, episodeTitle, position, duration, finished, updatedAt}`；`feedId` 非法 `400`，未登录工具箱 `401`，存储不可用 `503` |
| POST | `/music/api/podcast/progress` | 保存单集收听进度：`{feedId, episodeId, position, duration, finished?, episodeTitle?, feedTitle?}`，`feedId` 须为 16 位小写 hex、`episodeId` 须为 8–64 位小写 hex（否则 `400`「播客参数不对。」/「单集参数不对。」），`position` / `duration` 夹到非负且最长 7 天、`position` 不超过 `duration`，不传 `finished` 时位置在末尾 5 秒内视为已听完；返回 `{ok, item}`；未登录工具箱 `401`，存储不可用 `503` |
| POST | `/writing-ideas/api/ideas` | 生成一批选题；成功后自动写一条 `history`（`tool='writing-ideas'`），返回 `historyId`；输入草稿和手动收藏仍存浏览器 |
| POST | `/writing-ideas/api/develop` | 把一条选题深挖成写作启动包（标题 / 结构 / 证据 / 反驳） |
| GET | `/writing-ideas/api/history` | 当前账号最近 30 批选题摘要（不含完整选题） |
| GET | `/writing-ideas/api/history/{id}` | 某一批的完整内容，用于恢复到页面；跨账号和跨工具一律 `404` |
| DELETE | `/writing-ideas/api/history/{id}` | 删除当前账号的某一批选题；不存在的记录返回 `404` |
| GET | `/beat-em-up` | 夜巷清场游戏页面 |
| POST | `/goal-split/api/goals` | 保存目标 |
| GET | `/focus/api/status` | 今日 / 近七天 / 连续天数统计与最近专注（原有字段与含义不变） |
| GET | `/focus/api/weekly?week=YYYY-MM-DD` | 按自然周（周一 → 周日）统计专注，`week` 可传该周任意一天，不传默认本周；返回 `week`：`start / end / today / is_current / prev_week / next_week`、`total_minutes / completed / abandoned / sessions / active_days`、`days`（7 天，每天带分钟 / 完成 / 中断 / 任务明细）、`best_day`、`tasks`（按任务汇总的时间去向，带来源与最近日期）、`prev`（上一周对比）；格式不对 `400`，存储不可用 `503`；跨账号自然隔离 |
| GET | `/focus/api/sources` | 今天能开始的来源：目标拆解器今天到期、未完成的动作 + 看板里未完成且不是未来日期的任务；每条带 `tool`（`goal-split` / `kanban`） |
| GET | `/focus/api/sessions` | 最近 60 条专注记录 |
| POST | `/focus/api/sessions` | 保存一段专注；同一 `client_id` 去重；`source_tool=goal-split` 回写动作实际分钟，`source_tool=kanban` 累计任务专注分钟并可按 `mark_done` 标完成 |
| POST | `/reading-practice/api/analyze` | 生成读书行动卡 |
| GET | `/animation/api/status` | 动画制作就绪状态：文本模型 / 火山 TTS / ffmpeg 是否可用、四种画风、两种画幅、目标时长选项（`30 / 60 / 90 / 120` 秒）、可用音色（含 key 为空的「无配音」）和文本 / 分镜 / 场景字段上限；只返回布尔值和提示，不暴露 Key 或落盘路径 |
| POST | `/animation/api/storyboard` | `{text, style, aspect, duration}`：10–3000 字，`style` 为 `kinetic / whiteboard / icon / story`，`aspect` 为 `16:9 / 9:16`，`duration` 默认 30、限定 15–180 秒。大模型按目标时长调整旁白总字数与镜头数后拆镜，服务端白名单清洗，最多 30 镜（60 秒最多 17 镜、120 秒最多 30 镜）；模型不可用或返回坏 JSON 时返回 `fallback=true` 与规则分镜，响应含 `durationTarget`，不阻断后续合成 |
| POST | `/animation/api/projects` | `{text, style, aspect, duration, voice, storyboard}`：逐镜调用火山 TTS、按真实语音时长生成 `start / speechEnd / end`，镜间 0.35 秒，合成 `audio.mp3` 并写一条 `history`（`tool='animation'`）。`voice=''` 表示主动静音；静音模式按目标时长铺满时间轴；TTS 整体失败时自动降级为静音 + 估算时长，返回 `silent=true` 和 `warning`，仍可预览 / 导出；实际时长与目标差异过大时追加提示。文本过短 / 过长 `400`，存储不可用 `503` |
| GET | `/animation/api/projects` | 当前账号的动画项目摘要：标题、风格、画幅、实际时长、目标时长 `durationTarget`、是否静音、是否有成片、`videoUrl`、创建时间；创建或列表时顺带清理过期 / 超量项目 |
| GET | `/animation/api/projects/{id}` | 单个完整项目：`storyboard`、逐镜时间轴、`audioUrl`、`videoUrl`、`warning`；跨账号、非本工具或不存在 `404` |
| DELETE | `/animation/api/projects/{id}` | 删除记录并递归删除该项目的音频 / 成片目录；跨账号 `404` |
| GET | `/animation/api/projects/{id}/audio` | 返回本人项目的 `audio.mp3`；没有配音或文件已清理 `404` |
| GET | `/animation/api/projects/{id}/video` | 返回本人项目的 MP4，默认 inline；`?download=1` 作为附件下载；没有成片 `404` |
| POST | `/animation/api/projects/{id}/export` | multipart 上传浏览器录制的 WebM / MP4（`file`），校验 WebM 魔数 `1A 45 DF A3` 或 MP4 `ftyp`，大小上限 `ANIMATION_MAX_MB`（默认 300 MB），调用 ffmpeg 转成 H.264/AAC MP4 并更新记录。坏文件 `400`、超限 `413`、缺 ffmpeg / 编码器 `503`、转码失败 `502` |
| POST | `/web-search/api/chat` | 聊天 / 搜索 / 知识库 / RedFox库统一 SSE 入口：`{session_id?, message, use_chat, use_search, use_kb, use_redfox, redfox_platform?, mode?, time_range?, knowledge?, video?, video_platforms?, attachments?}`；`use_chat` / `use_search` / `use_kb` / `use_redfox` 至少一个为真（网页上四个模式单选，只会传其中一个为真；接口仍兼容组合），`use_redfox` 为真时互斥地把另外三个置假，`redfox_platform` 只接受 `xiaohongshu / douyin / bilibili`（缺省为 `xiaohongshu`，其它值返回 `400`），每次只查选中的一个平台、最多调用一次接口，提取关键词匹配后最多取 30 条来源（`kind=redfox`，`phase=redfox`）再用引用提示词回答，不使用附件、不写旧搜索记录；未配置 `REDFOX_API_KEY` 时 `use_redfox` 返回 `503`；`use_chat` 与 `use_search` 都为真时先联网检索再带着聊天历史 + 来源回答，只搜索不带历史并写一条旧搜索记录（`done.record_id`）；事件含 `session` / `phase` / `sources` / `t` / `notice` / `err` / `done`；消息 1–2000 字，未配置 `DEEPSEEK_API_KEY` `503`，新对话达到 100 个 `409`，会话不存在或跨账号 `404`，每分钟最多 12 次 `429` |
| GET | `/web-search/api/sessions` | 当前账号的对话列表（`q` 可搜标题和消息内容，`page` / `size` 分页），返回 `{items:[{id, title, createdAt, updatedAt, messageCount}], page, pages, total}` |
| GET | `/web-search/api/sessions/{id}` | 单个对话和全部消息（`role / content / meta`，`meta` 含 `useChat / useSearch / useKb / useRedfox / sources / recordId`，RedFox 库轮次另有用户消息的 `redfoxPlatform / redfoxPlatformLabel` 和助手消息的 `redfox:{keyword, platform, platformLabel, platforms, total}`）；跨账号 `404` |
| PATCH | `/web-search/api/sessions/{id}` | `{title}` 改对话名（≤60 字）；空名 `400`，跨账号 `404` |
| DELETE | `/web-search/api/sessions/{id}` | 删对话并连带删除消息；跨账号 `404` |
| GET | `/web-search/api/records` / `/api/records/{id}` / `DELETE /api/records/{id}` | 旧「搜索记录」列表 / 详情 / 删除（`?r=<id>` 在页面只读回看）；只搜索的轮次会写入这里 |
| POST | `/web-search/api/search` / `/web-search/api/followup` | 旧的单轮研究接口（保留兼容，新页面不再调用） |
| POST | `/web-search/api/upload` | 上传附件（文档解析 / 图片 OCR，最多 3 个，临时存内存 30 分钟）；聊天和搜索共用 |
| POST | `/web-search/api/work/chat` | 联网搜索「工作模式」第一版 SSE 入口：`{message}`（1–2000 字）。流程：规划（非流式函数调用，只暴露只读工具 `web_search` 以及个人数据只读查询 `search_notes` / `search_tasks` / `get_activity_summary` / `search_mail` / `get_mail_detail`，写入类工具不暴露且会被白名单拒绝）→ 最多 `MAX_STEPS=6` 轮决策、`MAX_TOOL_CALLS=6` 次工具调用（联网搜索复用 `iqs_search`，来源按 URL 去重、最多 10 条并重排 `rank`；个人数据走 `voice_data.execute_tool`，结果脱敏并限制长度）→ 切换成果撰写提示词流式输出 Markdown；事件含 `task` `{id,title}`、`phase`、`tool`、`tool_done` `{index,name,label,ok,summary,error}`、`sources`、`t`、`artifact` `{title,chars,source_count}`、`err`、`done` `{task_id,status}`（出错时也会发 `done`，客户端停止记为 `stopped`）；未登录 `401`，缺模型 Key `503`，已有 50 个任务 `409`，每分钟超过 12 次 `429`；任务与步骤写入 `work_tasks` 表；每次跑完（有步骤或有成果，含出错 / 停止）还往 `history` 写一条 `tool='web-search-work'` 记录（`payload` 含 `kind='work' / query / answer / sources / steps[] / status / model / step_count / source_count`），记录总览显示「联网搜索 · 工作模式」，规划阶段即失败且无步骤无成果时不写 |
| GET | `/web-search/api/work/tasks` | 当前账号的工作任务列表（`limit` 1–100，默认 30，新→旧），返回 `{items:[{id, title, status, promptPreview, resultPreview, stepCount, sourceCount, createdAt, updatedAt}]}`；状态 `running / done / error / stopped` |
| GET | `/web-search/api/work/tasks/{id}` | 单个工作任务详情（`prompt / result / steps / sources / status / model` 等）；跨账号或不存在 `404` |
| DELETE | `/web-search/api/work/tasks/{id}` | 删除当前账号的工作任务；跨账号或不存在 `404` |
| GET | `/mail` | QQ 邮箱页面（HTML 模板 `templates/mail.html`）；未配置时页面显示配置提示，不暴露授权码 |
| GET | `/mail/api/status` | 邮箱状态：是否已配置、打码后的邮箱地址（如 `84***@qq.com`）、缓存总数 / 未读数、各文件夹概览（总数 / 未读 / 最近同步 / 错误）、最近同步时间、配置提示；未登录 `401`，存储不可用 `503` |
| POST | `/mail/api/sync` | 增量同步 QQ 邮箱（只读 IMAP 命令 `EXAMINE` / `BODY.PEEK[HEADER]`）：按 `UIDVALIDITY` 重置、UID 差异新增、按批刷新 flags、删除本地已不存在的邮件；返回 `{ok, folders, total, unread, changed, errors, syncedAt, message, status}`（`status` 同 `/mail/api/status`）；未配置 `400`，IMAP 登录 / 连接失败返回中文错误；同一时间只允许一个同步 |
| POST | `/mail/api/send` | 发邮件（`multipart/form-data`：`to` / `cc` / `bcc` / `subject` / `body`，可重复的 `attachments` 文件字段）：多个地址用逗号或分号分隔；收件人（含抄送 / 密送去重）最多 20 个，主题 ≤ 300 字，正文 ≤ 20 万字，附件 ≤ 10 个、单个 ≤ 10 MB、合计 ≤ 20 MB；发件人固定为配置的 QQ 邮箱，密送只进 SMTP 信封不进邮件头；走 `smtp.qq.com:465` SSL 登录发送；返回 `{ok, message, subject, to, cc, bcc, refused}`（有部分收件人被拒时 `refused` 列出地址并在 `message` 说明）；未登录 `401`，未配置或参数校验失败 `400`，附件超限 `413`，SMTP 连接 / 登录 / 发送失败 `502`（错误信息不包含授权码） |
| GET | `/mail/api/folders` | 当前账号的文件夹列表与未读数：`{ok, folders, configured}` |
| GET | `/mail/api/messages` | 邮件列表：`folder`（默认 `INBOX`）、`q`（主题 / 发件人 / 摘要 / 正文关键词）、`filter`（`all` / `unread` / `flagged`）、`page`、`size`（1–50，默认 30）；返回 `{ok, folder, folderName, query, filter, page, pages, total, size, items}`，列表项带 `id / folder / folderName / subject / from / fromName / fromAddr / sentAt / seen / flagged / hasAttachments / snippet` |
| GET | `/mail/api/messages/{id}` | 邮件详情：正文未缓存且邮箱已配置时只读按需从 IMAP 拉取；`?images=1` 才重新清洗并允许远程图片（默认拦截并返回 `imagesBlocked` 计数）；返回 `{ok, message}`，含 `subject / from / to / cc / sentAt / folder / folderName / seen / flagged / hasAttachments / attachments[{index,name,size,mime}] / html`（已清洗）/ `text / bodyStatus / bodyError / imagesBlocked / imagesAllowed / size`；跨账号或不存在 `404` |
| POST | `/mail/api/messages/{id}/read` | 标已读 / 未读：`{read}`（默认 `true`，字符串 `0 / false / no / 未读` 视为未读）；改 IMAP `\Seen` 并更新本地缓存；返回 `{ok, id, seen}` |
| POST | `/mail/api/messages/{id}/flag` | 星标 / 取消星标：`{flagged}`（默认 `true`）；改 IMAP `\Flagged` 并更新本地缓存；返回 `{ok, id, flagged}` |
| DELETE | `/mail/api/messages/{id}` | 删除邮件：在「已删除」里用 `\Deleted` + `UID EXPUNGE` 永久删除，其他文件夹 `UID MOVE` 到「已删除」；同步更新本地缓存；返回 `{ok, id, movedToDeleted, message}`；跨账号 `404` |
| GET | `/mail/api/messages/{id}/attachments/{index}` | 下载附件：按需重新拉取整封邮件，按 MIME 遍历序号取对应附件，返回二进制并带 `Content-Disposition: attachment`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-store`；找不到 `404` |
| GET | `/golden-circle` | 黄金圈思维页面（HTML 模板 `templates/golden-circle.html`）：五步向导 + SVG 同心圆画布；阶段一纯确定性，不调用大模型 |
| GET | `/golden-circle/api/snapshots` | 当前账号的快照摘要列表（`id / title / subject / why / storyCount / themeCount / howCount / whatCount / createdAt / updatedAt`），按创建时间倒序，最多 60 份；跨账号隔离，存储不可用 `503` |
| POST | `/golden-circle/api/snapshots` | 新建一份快照：整包提交 `{subject, stories, themes, whyCandidates, why, hows, whats}`，服务端归一化（丢空条目、非法 / 重复 id 重生成、`evidence` 只留存在的故事 id、`howId` 只留存在的 How id 或 `'why'`、按上限截断）后写入 `history`（`tool='golden_circle'`，`title` 取 `subject` 或 Why 前 30 字或「我的黄金圈」，`payload` 带 `v:1` 和 `updatedAt`）；空内容 `400`「先写下一点内容再保存。」，JSON 序列化后超过 30000 字符 `400`「内容太长了，删掉一些再试。」；返回 `{ok, item}` |
| GET | `/golden-circle/api/snapshots/{sid}` | 读取一份完整快照（`item` 含 `v / subject / stories / themes / whyCandidates / why / hows / whats / id / title / createdAt / updatedAt`）；不存在、跨账号或非本工具 `404`「找不到这份黄金圈。」 |
| PATCH | `/golden-circle/api/snapshots/{sid}` | 整包覆盖更新（body 同 POST，全量替换），保留 `createdAt`、刷新 `updatedAt` 和标题；空内容同样 `400`；`404` 同上 |
| DELETE | `/golden-circle/api/snapshots/{sid}` | 删除一份快照；`404` 同上 |
| POST | `/golden-circle/api/snapshots/{sid}/note` | 把快照转存为**今天**的每日记录（`daily_notes.create_note_for_user`）：正文以 `【黄金圈思维】<标题>` 开头，依次 Why / How 编号列表 / What 编号列表（`howId='why'` 标「（直接支撑 Why）」，关联 How 标「（支撑：<How 文本>）」，未关联不加后缀，空段写「（还没写）」）；标签 `黄金圈`，`subject`（≤20 字、与「黄金圈」不同时）追加为第二个标签；同一账号当天已有完全相同内容的笔记时不重复写入，返回已有条目且 `duplicate: true`，否则新建并 `duplicate: false`；空快照 `400`「这份黄金圈还是空的。」，跨账号 `404`，数据库不可用 `503`，写入失败 `500` |

## 4. 历史记录接口

大多数工具有一组类似接口：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/<tool>/records` | 列表、搜索和分页 |
| POST | `/api/<tool>/records` | 新增 |
| GET | `/api/<tool>/records/{id}` | 打开 |
| PATCH | `/api/<tool>/records/{id}` | 更新 |
| DELETE | `/api/<tool>/records/{id}` | 删除 |

会话型工具可能使用 `sessions` 命名，但行为一致。

## 5. SSE 流式接口

流式回复使用：

```text
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache
X-Accel-Buffering: no
```

每个事件是一个 JSON 行：

```text
data: {"t":"增量文字"}

data: {"done":1}

data: {"err":"可读错误"}
```

前端不能假设一次网络响应包含完整答案，必须累积文本并在结束时重新读取权威会话状态。

每日回顾助手 `/review-agent` 的 SSE 额外事件：

```text
data: {"phase":"思考","msg":"正在理解问题…"}
data: {"phase":"工具","msg":"正在调用 search_notes…","tool":{"index":1,"name":"search_notes","args":"{}","status":"running"}}
data: {"tool_done":{"index":1,"name":"search_notes","ok":true,"summary":"找到 2 条笔记","error":""}}
data: {"phase":"回答","msg":"正在整理回答…"}
data: {"t":"回答片段"}
data: {"done":true,"run_id":1,"status":"done"}
data: {"err":"可读错误"}
```

相关接口：`GET /review-agent/api/status`（模型配置、只读工具）、`POST /review-agent/api/chat`（body `{message, history}`，SSE）、`GET /review-agent/api/runs?limit=10`（当前账号最近运行记录）。

## 6. WebSocket

实时语音接口：

```text
GET /ws/voice
```

WebSocket 不经过 HTTP 登录中间件，因此服务端单独验证 Cookie。

浏览器上行：

- PCM16 音频二进制；
- `start` 场景和音色参数；
- `commit` 提交音频（可选；当前实时语音页发送连续音频流，默认由豆包 VAD 自动提交）；
- `interrupt` 打断；
- `hangup` 结束会话。

服务端下行：

- PCM 音频二进制；
- ASR 文字事件；
- AI 回复文字事件；
- 状态和错误事件。

场景列表接口 `GET /voice-chat/api/scenes` 返回 `free` / `data` / `chill` / `en` / `yue` 及名称（默认 `free`，`data` 显示为「数据助手」）。选择 `data`（数据助手）且已登录时，`session.create` 的 `session.tools` 会带上 `app/voice_data.py` 的 12 个函数声明。

查询工具（8 个）：

- `search_notes`：每日笔记（关键词、单日、日期范围、条数）
- `search_tasks`：任务看板（状态、日期、关键词、条数）
- `search_records`：跨工具历史记录（工具键或中文名、关键词、日期范围、条数）
- `get_memories`：AI 长期记忆（关键词、类别、条数）
- `search_kb`：知识库文档列表 / BM25 段落检索（关键词、条数）
- `get_activity_summary`：最近 7 / 14 / 30 天活动摘要
- `search_mail`：本地缓存的 QQ 邮箱邮件头（关键词、发件人、只看未读、文件夹、条数；只读，不改变已读 / 星标 / 删除）
- `get_mail_detail`：单封已缓存邮件详情与正文（`id`；只读，正文未缓存且已配置邮箱时只读按需拉取）

写入工具（两阶段确认，4 个）：

- `create_task`：校验并挂起一条待创建任务（标题、备注、日期、截止日期、优先级 p0~p3、难度 easy/medium/hard、分类名称或 key），返回 `status: "pending"`、`action_id` 与中文 `summary`，**不写数据库**；
- `add_note`：校验并挂起一条纯文字每日笔记（正文、日期、标签、重要程度 0/1/2），返回 `status: "pending"`、`action_id` 与中文 `summary`，**不写数据库**；
- `confirm_action`：执行待确认操作；`action_id` 可省略（留空或记不清时默认当前会话最近一个待确认操作，只有一个待确认操作时错误 id 也会兜底到它）；必须是同一登录账号、同一语音会话、90 秒内、且用户已在新一轮说话（豆包下行 `input_audio_buffer.committed` / `input_audio_buffer.speech_started` / `conversation.item.input_audio_transcription.started` / `conversation.item.input_audio_transcription.completed` 或客户端 `commit` 推进轮次；模型正在发声时的输入事件不计入，避免回声误触），同一轮里模型自行确认会被拒绝；成功后返回 `status: "done"` 与写入结果；
- `cancel_action`：取消待确认操作，`action_id` 同样可省略，返回 `status: "cancelled"`，不写数据库。

待确认操作只保存在当前 WebSocket 的内存 `ToolContext` 里：单会话最多同时挂起 4 个、最多成功写入 10 次、每个操作 90 秒过期；会话断开或重新 `start` 即清空。写入校验复用 `kanban.prepare_task_for_user` / `create_task_for_user` 与 `daily_notes.prepare_note` / `create_note_for_user`，不提供删除、修改、图片或批量写入。

服务端收到豆包下行的 `response.function_call_arguments.done`（兼容 `items[]` 和扁平字段两种格式）后，在服务端线程池执行对应工具，再上行：

```json
{"type":"conversation.item.create","items":[{"call_id":"...","role":"tool","content":[{"type":"input_text","text":"{\"ok\":true,...}"}]}]}
```

工具结果由服务端脱敏并限制为最多 3500 字符；一次最多执行 8 个调用，多出的调用收到错误结果；工具参数原文上限 24000 字符；不发送 `response.create`。非登录用户或非 `data` 场景不会下发 tools，收到函数调用事件时回传错误结果而不执行工具。

## 7. 公共接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| POST | `/api/quick-ask` | 划词问 AI |
| POST | `/api/voice-nav` | 语音导航 |
| POST | `/api/usage/hit` | 使用足迹 |
| GET | `/api/awareness` | 通知与觉察 |
| POST | `/api/awareness/seen` | 标记觉察已读 |
| POST | `/api/awareness/mute` | 本周免打扰 |
| POST | `/api/tts` | 文本转语音 |
| POST | `/api/asr` | 语音转文字 |
| GET | `/overview` | 跨工具历史总览 |
| GET | `/db` | SQLite 只读浏览 |
| GET | `/db/api/vectors` | 知识库向量库概览与向量块列表（筛选 / 排序 / 分页） |
| GET | `/db/api/vector?chunk_id=` | 单条向量完整数值与统计 |
## 8. 兼容性

- 旧页面 URL 不应因新工具合并而失效。
- `/ask-hub` 中的独立工具仍保留原入口。
- 新增可选参数时，不带参数的旧调用必须保持原行为。
- 兼容旧 payload 时在读取入口做归一化，不能要求用户手动迁移历史。
