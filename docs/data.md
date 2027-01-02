# 数据设计

## 1. 存储概览

系统使用单个 SQLite 数据库，默认路径：

```text
data/app.db
```

可通过环境变量 `TB_DB_PATH` 指向临时数据库或容器挂载卷。连接使用短连接、WAL 模式和 `busy_timeout`。

## 2. 数据表

| 表名 | 用途 | 隔离键 |
| --- | --- | --- |
| `notes` | 示例笔记，当前基本未用于业务 | `user` |
| `history` | 通用工具历史记录，payload 为 JSON | `tool + user` |
| `image_jobs` | 文生图任务状态、参数和图片文件名 | `user` |
| `image_usage` | 文生图每日额度账本；删除任务也不返还 | `user` |
| `video_gen_jobs` | 文生视频任务：提示词、模型、比例 / 分辨率 / 时长 / 声音 / 水印 / 种子、方舟远端任务 ID、状态 / 阶段 / 进度、成品文件名和大小、错误 | `user` |
| `video_gen_usage` | 文生视频每日额度账本，按秒累加；删除任务、TTL 清理都不返还 | `user` |
| `article_jobs` | 文章任务、可编辑大纲、逐节正文和图片文件名 | `user` |
| `article_usage` | 文章配图每日额度账本；删除任务也不返还 | `user` |
| `article_docs` | 智能写作的 Markdown 文档：标题、正文、乐观锁版本 `rev` 和创建 / 更新时间 | `user` |
| `video_uploads` | 视频小工具的源视频：原始名、落盘名、大小、时长 / 分辨率 / 帧率、编码、是否有音轨、探测结果 | `user` |
| `video_jobs` | 视频处理任务：类型、白名单参数、状态 / 阶段、产物列表和大小 | `user` |
| `video_usage` | 视频任务每日额度账本；删除任务或素材也不返还 | `user` |
| `quiz_wrong` | 出题小工具的错题库；每题一份题目快照和最近一次错答，答对后移除 | `user` |
| `quiz_fav` | 出题小工具的收藏；每题一份题目快照，原题删除后仍保留 | `user` |
| `daily_notes` | 每日笔记：日期、正文、标签 JSON、换行分隔的标签索引和重要程度（0 普通 / 1 重要 / 2 关键） | `user` |
| `daily_note_images` | 每日笔记的图片元数据：笔记 ID、落盘文件名、MIME、字节数；图片本体在 `data/notes/` | `user + note_id` |
| `note_analyses` | 日 / 周 / 月分析缓存：周期、起止日期、输入哈希、参与条数、模型名和结构化结果；同一周期每个账号一份 | `user + period + period_key` |
| `note_analysis_usage` | 笔记分析每日额度账本；删除缓存也不返还；月度复盘生成也按 `period='review'` 记入同一账本 | `user + day` |
| `note_review_cards` | 每日笔记月度复盘卡片：输入哈希、参与条数 / 是否截断、模型名、状态（`draft` / `confirmed`）、结构化卡片 JSON 和生成时的统计 / 覆盖快照；同一账号每月一份 | `user + month` |
| `media_state` | 影音库的收藏和断点续播位置：路径、收藏、播放秒数和时长；不存媒体文件 | `user + path` |
| `book_state` | 电子书阅读器的阅读进度与收藏：路径、标题、格式、收藏、百分比、`locator` 位置 JSON、PDF 当前页 / 总页数、最近阅读时间；不存书文件 | `user + path`（主键） |
| `book_highlights` | 电子书划线 / 摘录：路径、标题、格式、`locator` 位置 JSON、摘录原文、颜色（固定 `yellow`）、章节、进度百分比、时间；不存书文件 | `user + path` |
| `media_resource_saves` | 资源转存任务：分享链接 / ID / 密码、目标目录、临时挂载路径和 OpenList 存储 ID、任务 ID、状态 / 阶段 / 进度、错误信息 | `user` |
| `content_lab_calls` | 内容实验室 RedFox 调用账本：接口编号、用途、估算费用、成功 / 失败、错误摘要；缓存命中不写 | `user` |
| `content_lab_cache` | RedFox 查询缓存：`cache_key`、归一化前的原始 payload、过期时间；同一账号同一查询只留一份，写入时顺带清过期 | `user + cache_key` |
| `content_lab_items` | 内容实验室选题库：平台作品 ID、标题 / 链接 / 封面 / 作者 / 粉丝 / 互动数据、原始响应、AI 或规则版拆解、来源、状态、标签、备注 | `user + platform + item_id` |
| `content_lab_profile` | 内容罗盘：赛道、受众、主要平台、风格、禁忌、当前目标；每个账号一份 | `user` |
| `content_lab_searches` | 机会雷达搜索历史：平台、关键词、时间范围、数量、结果条数、是否缓存命中、估算费用、搜索时间；每次搜索（含缓存命中）记一条，可单条删除或清空 | `id`（按 `user` 查询） |
| `book_cache` | 读书工具书讯缓存 | `source + sid` |
| `tool_cats` | 首页分类改名、自建和隐藏状态 | `user + ckey` |
| `tool_cat_assign` | 工具卡片分类归属 | `user + href` |
| `usage_events` | 工具打开足迹 | `user` |
| `awareness_state` | 每日/每周觉察已读和免打扰 | `user` |
| `awareness_weekly` | 每周觉察规则缓存 | `user + week` |
| `mail_messages` | QQ 邮箱本地缓存：文件夹、IMAP UID、主题 / 发件人 / 收件人、时间、摘要、正文纯文本与清洗后的 HTML、正文加载状态与错误、大小、已读 / 星标 / 回复标记、附件元数据 JSON | `user + folder + uid`（唯一） |
| `mail_sync_state` | 每账号每文件夹的同步状态：`UIDVALIDITY`、`UIDNEXT`、邮件数、未读数、最近同步时间与错误 | `user + folder`（主键） |
| `music_auth` | 网易云音乐扫码登录凭证：网页端 cookie（含 `MUSIC_U`，只在服务端使用）、网易云 uid、昵称、头像、VIP 类型和更新时间；接口不回显 cookie | `user`（主键） |
| `podcast_sub` | 播客订阅：规范化 RSS 地址或网易云电台标记 `netease://radio/<radioId>`、标题 / 作者 / 封面 / 简介 / 站点、创建与更新时间；`feed_id = sha1(feed_url)[:16]` | `user + feed_id`（主键） |
| `podcast_progress` | 播客单集收听进度：播客 / 单集 ID、标题、位置、时长、是否听完、更新时间；按 `updated_at DESC` 建索引 | `user + feed_id + episode_id`（主键） |

## 3. history 通用记录

历史记录表是大多数工具的核心存储：

```sql
CREATE TABLE history(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tool TEXT NOT NULL,
    user TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    payload TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
```

典型 payload 使用结构化 JSON，而不是直接保存 HTML：

```json
{
  "version": 1,
  "status": "completed",
  "input": {},
  "messages": [],
  "result": {},
  "started_at": "",
  "updated_at": ""
}
```

具体工具负责：

- 定义 payload 字段白名单；
- 对用户输入和模型输出截断；
- 在更新前确认记录属于当前用户；
- 将不可序列化对象转换为普通 dict/list/string/number。

例外：出题小工具（`tool='quiz'`）在 `history` 里存的不是摘要，而是一整套题：`topic / title / level / questions / attempts`。`questions` 保存题干、选项、答案、可接受写法、解析、错项原因和考点；`attempts` 只保存每次作答、分数和时间（最多 20 次）。接口下发给页面时会裁掉答案、解析和错项原因，提交后才返回判分结果。

错题库和收藏不依赖原题记录：`quiz_wrong` / `quiz_fav` 以 `(user, quiz_id, q_index)` 唯一，`data` 里存题目快照（题干、选项、答案、解析等），原题删除后仍能复习。`quiz_wrong.given` 存最近一次错答（客观题是选项字母数组，填空题是归一化文字）；答对会删除对应错题，未作答不会收录。每类每个账号保留最近 300 条。

复盘分析不新建表：`POST /quiz/api/analysis-brief` 在读取时合并 `quiz_wrong` 和 `quiz_fav`，按 `(quiz_id, q_index)` 去重，用 `quiz_wrong.updated_at` / `quiz_fav.created_at` 做时间筛选，现算题型、考点、试卷分布和代表题目，生成不超过 6000 字的摘要。摘要只进入 `/article` 的表单和写作提示词，不落库；错题库是当前遗留状态，统计不能当作历史错误率。

任务看板（`tool='kanban'`）也复用 `history`：每条任务占一行，`history.title` 是任务标题，`payload` 存 `note / status / priority / difficulty / cat / day / due / focusMin / focusCount / focusAt / updatedAt / doneAt`；`priority` 存 `p0` / `p1` / `p2` / `p3`（P0 紧急 … P3 低，默认 `p2`；历史数据里的 `high / normal / low` 读取时分别归一成 `p1 / p2 / p3`），`difficulty` 存 `easy` / `medium` / `hard`（对应简单 / 中等 / 困难，新建任务默认 `medium`；老任务没有该字段时接口返回空字符串，页面展示按无难度处理、编辑保存时默认写回 `medium`），`cat` 是分类 key（对应 `kanban_cats` 里的 `ckey`，空字符串表示未分类；老任务没有这个字段时按空处理），`day` 是任务日期（不传时默认创建当天），`due` 是截止日期，`focusMin / focusCount / focusAt` 是专注台回写的累计分钟、段数和最近一次时间。换状态、改字段直接更新这一行的 `payload`，不保留历史版本；删除任务即删除该行。一个账号最多 500 条。月视图与日视图共用同一批记录、不在库里另存视图状态：任务按 `day` 归到日期格，月视图里拖动改日期就是 PATCH `day`。

任务看板的分类配置存独立表 `kanban_cats`：`ckey` 是分类 key（内置 `study / work / life / health / other`，自定义为 `c_` + 8 位随机串），`name / color` 存用户改过的名称和色板 key（`blue / cyan / green / yellow / orange / red / pink / purple / gray`），`custom` 区分自建分类（删除时真删行）与内置分类，`hidden` 是删内置分类的墓碑（避免删了又重新长出来）；`GET /kanban/api/cats`、`POST /kanban/api/cats`、`PATCH/DELETE /kanban/api/cats/{key}` 维护，按账号隔离，分类最多 20 个、名称 ≤12 字且不允许重名；删除分类会把引用它的任务 `cat` 清空为未分类。

任务看板的法定节假日表不落库：`app/kanban.py` 的 `HOLIDAY_YEARS` 按年维护春节初一 / 清明 / 端午 / 中秋 4 个日期，`_holidays()` 展开成 2025–2040 每年 13 个法定节假日（元旦 1、春节除夕至初三 4、清明 1、劳动节 5/1–5/2 共 2、端午 1、中秋 1、国庆 10/1–10/3 共 3），同一天重合的节日以「·」合并；随 `GET /kanban/api/tasks` 的 `holidays` 字段下发，供月视图标记。

联网搜索的聊天页不写 `history`，用两张独立表：`ws_sessions` 存对话（`user / title / created_at / updated_at`，自动标题取首条用户消息前 30 字）；`ws_messages` 存消息（`role` 为 `user` / `assistant`，`content` 是原文或回答，`meta` 是 JSON：`useChat / useSearch / sources / attachments / search{knowledge, knowledge_label, mode, videoPlatforms} / recordId`）。删对话时连带删除消息；每账号最多 100 个对话、单个对话最多 400 条消息、单条消息 ≤2000 字。只搜索（`useSearch=true, useChat=false`）的那一轮还会往 `history` 写一条 `tool='web-search'` 的旧搜索记录（`payload` 结构同前：`query / answer / sources / followups / mode / knowledge …`），`meta.recordId` 记下这条记录的 id；边聊边搜和纯聊天不写 `history`。旧搜索记录在侧栏「搜索记录」里只读回看，`?r=<记录 id>` 直达；对话用 `?s=<对话 id>` 直达。

联网搜索的工作模式不写旧搜索记录，但每次任务跑完（有步骤或有成果，含出错 / 停止）会往 `history` 写一条摘要：`tool='web-search-work'`，`title` 是任务描述，`payload` 存 `version / kind='work' / query / mode='work' / answer / sources / steps[{name,label,status,summary}]`（最多保留前 12 步）/ `status`（`done / error / stopped`）/ `model / step_count / source_count`；规划阶段即失败、既没步骤也没成果的不写。记录总览里 `web-search` 显示「联网搜索 · 聊天模式」、`web-search-work` 显示「联网搜索 · 工作模式」，两边互相区分；工作模式记录不提供「直接打开这一条」深链。

黄金圈思维（`tool='golden_circle'`）一份快照占 `history` 一行：`history.title` 取 `subject`（题目），没有则取 `why` 前 30 字，再没有是「我的黄金圈」；`payload` 存 `{v:1, subject, stories, themes, whyCandidates, why, hows, whats, updatedAt}`。`stories` 每项 `{id, kind, text}`（`kind` 取 `peak / dip / unfair / flow / not`，非法回落 `peak`，文本保留换行、最多 600 字）；`themes` 每项 `{id, name, evidence[]}`，`evidence` 只保留确实存在的故事 id；`hows` 每项 `{id, text}`；`whats` 每项 `{id, text, howId}`，`howId` 只能是存在的 How id 或 `'why'`（直接支撑 Why），否则置空为未关联；`whyCandidates` 只收字符串。服务端归一化（`_snapshot`）时丢掉空条目、把非法或重复的 id 重新生成为 `s1 / t1 / h1 / w1 …`；上限：`subject` 60 字、故事 12 段、主题 10 个（名称 60 字）、Why 候选 6 条、`why` 160 字、How 8 条（每条 120 字）、What 12 条（每条 120 字），整包 JSON 不超过 30000 字符；列表接口每账号最多返回最近 60 份。快照「存入每日记录」调用 `daily_notes.create_note_for_user` 写当天的 `daily_notes`：正文固定为 `【黄金圈思维】<标题>` 开头，依次 Why / How 编号列表 / What 编号列表（`howId='why'` 标「（直接支撑 Why）」，关联某条 How 标「（支撑：<How 文本>）」，未关联不加后缀，空段写「（还没写）」），标签为 `黄金圈` 加 `subject`（≤20 字、与「黄金圈」不同时），`importance=0`；同一账号当天已有完全相同内容的笔记时不重复写入并返回已有条目（`duplicate: true`）。阶段一不调用任何大模型。

学习导图（`tool='study-map'`）同样一份一行：`history.title` 是导图标题，`payload` 存 `version / rev / nodes / updatedAt`。`nodes` 是嵌套森林，每个节点为 `{id,text,collapsed,children}`；`rev` 用于多标签页冲突检测，每次成功保存加一，`updatedAt` 是服务端时间。节点 `id` 只接受 `^[A-Za-z0-9_-]{1,64}$`，非法或重复由服务端重新生成。一个账号最多 100 张，单张最多 500 个节点、10 层、单节点 200 字、标题 80 字；这些行与思维导图助手的 `study-assistant` 行共用 `history` 表，但两边的接口都校验 `tool`，不会互相误改误删。

专注记录（`tool='focus'`）的 `source_tool` 可以是 `goal-split`、`reading-practice` 或 `kanban`。只有 `goal-split` 使用 `source_action_id`；`kanban` 用 `source_id` 指向看板任务的行 id。保存后看板任务的专注累计在 `kanban.apply_focus` 里累加，任务被删或跨账号时只返回 `ok:false`，不影响专注记录本身。

每日笔记不写 `history`，用独立表：`daily_notes` 存 `day / content / tags / tags_text / importance`，`tags` 是给接口用的 JSON，`tags_text` 是首尾带换行的标签索引，搜索和精确筛标签都查它，`importance` 为 0 普通 / 1 重要 / 2 关键，老库启动时会自动补这一列；`daily_note_images` 存图片元数据，图片本体在 `data/notes/<用户哈希>/<笔记 ID>/`。删除笔记时两表对应行和文件一起删；没有自动过期。

笔记分析缓存 `note_analyses` 按 `(user, period, period_key)` 唯一，`result` 是 JSON（含模型返回的 strengths / gaps / improvements / nextPlan / connections 等分析字段和输入覆盖情况）；当天未结束时会带 `partial=true` 和 `as_of` 时间。`input_hash` 由周期、当前笔记 ID / 更新时间 / 长度 / 标签 / 图片数量，以及参与关联的早期候选记录共同算出。页面只读缓存时不会调用模型；当前周期或历史候选变了以后 `input_hash` 对不上，会提示「上次的分析」并允许重新生成。`note_analysis_usage` 每次成功生成记一行，用于 `NOTES_ANALYSIS_DAILY` 限额；删除缓存或笔记都不返还额度。

月度复盘卡片 `note_review_cards` 按 `(user, month)` 唯一：`card` 是清洗后的固定结构 JSON（summary / keywords / events / decisions / blockers / scores / quotes / nextFocus），`stats` 保存生成时的确定性统计和覆盖情况，`status` 为用户是否已确认；`input_hash` 只由当月记录（ID / 更新时间 / 日期 / 重要程度 / 正文哈希 / 标签）和图片数量算出，和卡片一起用于判断是否过期。用户编辑保存走 `card` / `status` 更新，模型重新生成会覆盖为 `draft`；生成失败不写库。月度复盘生成与 AI 分析共用文本模型和 `note_analysis_usage` 每日额度（`period='review'`）。年度看板不落库，实时聚合 12 个月统计和卡片得出，不额外调用模型；引文必须能在当月笔记纯文本里找到（允许省略号分段），伪造的 `noteId` 和引文会被丢弃。

内容实验室的五张表：`content_lab_calls` 记录 RedFox 成功调用和失败尝试，成功行带估算费用，`content_lab_usage_today` 按 `created_at LIKE 'YYYY-MM-DD %'` 汇总当天次数和花费，缓存命中不写账本。`content_lab_cache` 的 `cache_key` 由接口类型和归一化请求体哈希得到，`payload` 保留 RedFox 原始返回（可能很大），过期后下次访问清理；相同查询在缓存期内不重复扣费。`content_lab_items` 以 `(user, platform, item_id)` 唯一，雷达入库只覆盖作品元数据，保留已有 `status / tags / note`；拆解时会写入 `analysis` JSON（规则版或 AI 版）、`raw` 原始详情和 `source`。`content_lab_profile` 每个账号一行，`platforms` 是 JSON 数组。`content_lab_searches` 按账号记录每次雷达搜索的参数和结果概况，搜索结果本身仍以 `content_lab_cache` 为准，历史列表只用于回看和「再次搜索」，不额外保存完整作品列表。内容实验室的雷达入库和爆款拆解还会往 `history` 写一条摘要（`tool='content-lab'`），供「记录总览」回看。

动画制作也直接写 `history`（`tool='animation'`）：`history.title` 是分镜标题，`payload` 存 `v / jobId / style / aspect / voice / durationTarget / sourceText / sourceChars / storyboard / scenes / duration / silent / warning / audio / export / createdAt / updatedAt`。`durationTarget` 是用户选择的目标时长（15–180 秒，默认 30）；`duration` 是配音完成后的实际时长。`storyboard.scenes[].visual` 在原有 `kind / icon / setting / character / action / prop / mood / bubbles` 基础上增加 `companion / frame / light / weather`。`scenes` 是逐镜时间轴，每镜带 `start / speechEnd / end / duration`（服务端按真实配音时长排，镜间 0.35 秒；静音模式按字数估算并尽量铺满目标时长）；`audio` 为 `{file, bytes, words, duration}`，`export` 为 `{file, bytes, at}`。文件只从 `payload.jobId`（32 位十六进制）推导，目录为 `<ANIMATION_DIR 或数据卷 generated/animation>/<sha256(用户)[:16]>/<jobId>/`，保存 `audio.mp3` 和 `video.mp4`；创建 / 列表时按 `ANIMATION_TTL_DAYS`（默认 14 天）和 `ANIMATION_MAX_PROJECTS`（默认 40）清理，删除记录时递归删目录。源文字、标题和分镜里可能含用户输入，前端只通过 `textContent` / Canvas `fillText` 渲染，不拼 HTML。

观看判断不新建表，直接写 `history`：`tool='watch-judge'`，`history.title` 是视频标题，`payload` 存 `version / title / url / platform / platformLabel / userVerdict / userVerdictLabel / confidence / watched / watchedLabel / verdict / verdictLabel / summary / scores / strengths / weaknesses / techniques / takeaway / verify / nextQuestion / alignment / basis / caveat / firstTake / contentChars / commentsChars / cost / cached`。`scores` 固定四项（`signal / evidence / logic / action`，0–5），`alignment.key` 由服务端按 `worth → skim → skip` 的顺序确定性计算（`agree / partial / disagree`），不采信模型自报的「是否同意用户」。这份记录不写选题库，列表按 `history.id` 倒序读取最近 20 条。

智能写作不写 `history` 和 `article_jobs`，用独立表 `article_docs` 直接存 Markdown：`id` 是 32 位十六进制随机串，`user` 隔离，`title` 默认「未命名文档」、最长 120 字，`content` 上限 20 万字，`rev` 从 1 开始、每次成功保存加一，`created_at / updated_at` 是服务端时间。列表只读摘要并用 `length(content)` 算字符数；保存必须带客户端读到的 `rev`，不匹配时返回当前文档供前端选择覆盖或加载最新。每账号最多 100 篇；AI 选区改写不落库，只在确认后由前端发起一次带新 `rev` 的 PATCH。文档里的图片不单独建表，正文用 `![图片](/article/api/docs/<doc-id>/images/<文件名>)` 引用；图片文件按账号哈希和文档 ID 存放在 `data/article_images/<用户哈希>/<文档 ID>/`，单张 ≤10 MB、每篇最多 100 张、合计 ≤200 MB，删除文档时整个目录一起清理。

文生视频用两张表分开「任务」和「额度」：`video_gen_jobs` 保存提示词、参数、方舟远端任务 ID、状态 / 阶段 / 进度和成品文件；`remote_task_id` 只留在服务端，接口下发的公共任务结构会剔除它。`video_gen_usage` 在创建任务的同一个事务里按所选时长写一行，额度校验也读这张表；删除任务、TTL 过期清理只删任务行和视频文件，**不会删 usage**，所以额度不会回血。启动恢复时，带 `remote_task_id` 的 `running` 任务会重新排队并只查询同一个方舟任务；没有远端 ID 的会标成失败并提示核对账单，避免重复创建和重复计费。成功任务还会往 `history` 写一条摘要（`tool='video-gen'`），供「记录总览」回看；失败任务只留在 `video_gen_jobs`。

电子书阅读器用独立表 `book_state`（不写 `history`，不存书文件）：

```sql
CREATE TABLE book_state(
    user         TEXT NOT NULL,
    path         TEXT NOT NULL,
    title        TEXT NOT NULL DEFAULT '',
    format       TEXT NOT NULL DEFAULT '',
    favorite     INTEGER NOT NULL DEFAULT 0,
    percent      REAL NOT NULL DEFAULT 0,      -- 0..100，列表展示用
    locator      TEXT NOT NULL DEFAULT '',     -- 引擎 JSON，恢复位置的权威来源
    page         INTEGER NOT NULL DEFAULT 0,   -- PDF 当前页（从 1 开始）
    total        INTEGER NOT NULL DEFAULT 0,   -- PDF 总页数
    last_read_at TEXT NOT NULL DEFAULT '',     -- 仅进度写入时更新
    updated_at   TEXT NOT NULL,
    PRIMARY KEY(user, path)
);
CREATE INDEX IF NOT EXISTS idx_book_state_recent ON book_state(user, last_read_at DESC);
CREATE INDEX IF NOT EXISTS idx_book_state_fav ON book_state(user, favorite, updated_at DESC);
```

- 进度写入（`POST /books/api/progress`）刷新 `last_read_at`、`title`、`format`，不改 `favorite`；收藏（`POST /books/api/favorite`）只改 `favorite` 和 `updated_at`，不动进度和 `last_read_at`；`percent=0` / `locator=''` / `page=0` 是显式复位。
- 校验上限：`path` ≤2048、`title` ≤240、`locator`（JSON 序列化后）≤4096 字符且必须是 JSON 对象；`percent` 夹在 0–100；`page / total` 非负整数，`total>0` 时 `page<=total`。只接受落在电子书根目录内且为支持格式（`.pdf / .epub / .txt / .md / .markdown`）的路径。
- **locator 约定**（JSON，带 `v: 1`）：PDF `{v:1, page, zoom}`（`zoom` 为 `'width'` / `'page'`）；EPUB `{v:1, cfi, href, spine}`（恢复依次尝试 CFI → href → spine）；TXT `{v:1, char, block, fraction}`（字符偏移 + 块序号 + 块内比例，字体 / 窗口变化后仍能回到原处）；MD `{v:1, block, fraction}`。`locator` 是恢复位置的权威来源，`percent` / `page` / `total` 只用于书架展示和最近在读排序。
- 阅读偏好（配色、亮度、暖光、字号行距版心、字体、翻页方式、分栏 `columns` 1–3 等）不写数据库，存浏览器 `localStorage['tb_reader_prefs_v1']`，属于设备级设置；进度与收藏按登录账号跨设备同步。书文件字节与 EPUB 进度索引的缓存也在浏览器 Cache Storage（`tb-books-data-v1` / `tb-books-loc-v1`），不写 SQLite、不落服务器磁盘。

电子书划线 / 摘录用独立表 `book_highlights`（不写 `history`，不存书文件）：

```sql
CREATE TABLE book_highlights(
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user       TEXT NOT NULL,
    path       TEXT NOT NULL,
    title      TEXT NOT NULL DEFAULT '',
    format     TEXT NOT NULL DEFAULT '',
    locator    TEXT NOT NULL DEFAULT '',     -- 划线位置 JSON（对象）
    quote      TEXT NOT NULL,                -- 摘录原文
    color      TEXT NOT NULL DEFAULT 'yellow',
    chapter    TEXT NOT NULL DEFAULT '',     -- 章节名（可空）
    percent    REAL NOT NULL DEFAULT 0,      -- 0..100，保存时的阅读进度
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_book_highlights_user_path ON book_highlights(user, path, id DESC);
```

- 只支持 TXT / MD / EPUB，PDF 明确拒绝（`400`，提示暂不支持）。`color` 目前只有 `yellow`，其它值或非字符串均 `400`。
- 校验上限：`quote` 去空白后非空且 ≤4000 字；`locator` 必须是 JSON 对象且序列化后 ≤4096 字符；`percent` 夹在 0–100；`title` ≤240（缺省取文件名）、`chapter` ≤120；每本书最多 1000 条，超出返回 `400`。
- 划线 `locator` 约定（JSON，带 `v: 1`）：TXT / MD `{v:1, ranges:[{block,start,end}]}`（段落序号 + 段内字符偏移，相对该块 `textContent`，区间最多 100 段、选区文字最多 2000 字）；EPUB `{v:1, cfiRange}`（epub.js CFI 范围）。PDF 不支持文字划线与摘录。
- **转存每日记录**（`POST /books/api/highlights/note`）：按 `「摘录」\n\n——《书名》 章节 · NN%` 生成一条**当天**的 `daily_notes`（走 `daily_notes.create_note_for_user`，无章节 / 进度为 0 时省略对应部分），标签固定含 `读书摘录`，书名（≤20 字、与标签不同时）追加为第二个标签；直接传正文时摘录 >2000 字返回 `400`，按划线 `id` 转存时 >2000 字自动截断并加 `…`。同一账号当天已有完全相同内容的笔记时不重复写入，返回已有条目并带 `duplicate: true`。划线本身不因转存而改变或删除。

网易云音乐登录凭证用独立表 `music_auth`（不写 `history`，不存播放记录，按登录账号隔离）：

```sql
CREATE TABLE music_auth(
    user       TEXT PRIMARY KEY,
    cookie     TEXT NOT NULL DEFAULT '',      -- 网易云网页端 cookie（含 MUSIC_U），只在服务端使用
    uid        TEXT NOT NULL DEFAULT '',
    nickname   TEXT NOT NULL DEFAULT '',
    avatar     TEXT NOT NULL DEFAULT '',
    vip_type   INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT ''
);
```

- 只有扫码登录成功（`state=ok` 且拿到 `MUSIC_U`）才写入 / 覆盖；退出登录（`POST /music/api/logout`）直接删行。`storage.music_auth_set` 校验 `user` / `cookie` 非空并把 cookie 截断到 8192 字符。
- 接口（状态、歌单、登录轮询）只返回 `uid / nickname / avatar / vipType`，**任何接口都不回显 cookie**，也不写日志；cookie 只在本进程调 `music.163.com` 时放进请求头。
- 播放偏好（音质 / 音量 / 播放模式 / 歌词开关 / 上次歌单与曲目进度）和设备级偏好存浏览器 `localStorage['tb_music_prefs_v1']`，不写数据库。

播客库（`/music` 的「播客」页签，网易云音乐 DJ 电台 + 公开 RSS 两个源）用独立表 `podcast_sub` / `podcast_progress`（不写 `history`，按登录账号隔离）：

```sql
CREATE TABLE podcast_sub(
    user        TEXT NOT NULL,
    feed_id     TEXT NOT NULL,                -- sha1(规范化 feed_url)[:16]
    feed_url    TEXT NOT NULL,                -- 通过公开地址校验并规范化后的 RSS / Atom 地址，或网易云电台 netease://radio/<radioId>
    title       TEXT NOT NULL DEFAULT '',
    author      TEXT NOT NULL DEFAULT '',
    image       TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    site_url    TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(user, feed_id)
);
CREATE TABLE podcast_progress(
    user          TEXT NOT NULL,
    feed_id       TEXT NOT NULL,
    episode_id    TEXT NOT NULL,              -- RSS: sha1(guid 或音频地址)[:24]；网易云: sha1('netease:program:<programId>')[:24]
    feed_title    TEXT NOT NULL DEFAULT '',
    episode_title TEXT NOT NULL DEFAULT '',
    position      REAL NOT NULL DEFAULT 0,    -- 秒
    duration      REAL NOT NULL DEFAULT 0,    -- 秒
    finished      INTEGER NOT NULL DEFAULT 0,
    updated_at    TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(user, feed_id, episode_id)
);
CREATE INDEX idx_podcast_progress_recent ON podcast_progress(user, updated_at DESC);
```

- `storage.podcast_sub_set` 校验 `user` / `feed_id` / `feed_url` 非空（否则 `ValueError`），同一 `(user, feed_id)` 重复写入是更新（保留 `created_at`）；`podcast_sub_get` 查不到时按 storage 惯例返回字段全空的 dict，调用方用 `feed_id` 是否为空判断存在。每账号最多 200 个订阅（`SUB_MAX`，接口层检查）。
- `storage.podcast_progress_set` 校验 `user` / `feed_id` / `episode_id` 非空，`position` / `duration` 夹到 `0..7 天`，`duration > 0` 时 `position` 不超过 `duration`；同一 `(user, feed_id, episode_id)` 重复写入是更新。`GET /music/api/podcast/progress` 不带 `feedId` 按 `updated_at DESC, feed_id, episode_id` 返回最近收听（最多 200 条）。
- 网易云源沿用同一张表、不改表结构：`feed_url = 'netease://radio/<radioId>'`，输出时 `source` 为 `netease`（否则 `rss`）；单集带 `songId`、`source:'netease'`、`audioUrl:''`，播放直链由 `/music/api/podcast/url` 按需调网易云接口现解析（URL 约 20 分钟过期，**不落库、不进缓存**）；接口不返回也不记录网易云 cookie。
- RSS 抓取内容、网易云电台 / 单集列表、iTunes 与网易云搜索结果只在进程内存里缓存（feed 30 分钟 / 最多 64 条，搜索 10 分钟 / 最多 128 条，缓存键带 source），不落库；订阅时只保存解析出的播客元数据，单集列表每次打开按需重新拉取并解析。
- 播客偏好（当前页签 `tab`、上次打开的播客 `podFeedId` / 单集 `podEpisodeId` / 秒数 `podTime`、上次搜索词 `podQuery`）和设备级偏好一起存浏览器 `localStorage['tb_music_prefs_v1']`，不写数据库。

## 4. 登录数据

账号文件和签名密钥位于：

```text
data/auth.json
data/secret.key
```

也可以通过环境变量提供账号。密码只保存加盐哈希，不保存明文；会话 Cookie 使用服务端密钥签名。

## 5. 文件数据

| 目录 | 用途 |
| --- | --- |
| `data/` | 正式 SQLite、认证和签名文件 |
| `data/notes/` | 每日笔记图片，按用户哈希和笔记 ID 分目录；用户主动删除才清理 |
| `data/article_images/` | 智能写作图片，按用户哈希和文档 ID 分目录；删除文档时一起清理 |
| `data/generated/` | AI 文生图结果，按用户哈希和任务 ID 分目录，默认保留 7 天 |
| `data/generated/article/` | AI 文章写作配图，按用户哈希和任务 ID 分目录，默认保留 7 天；ZIP 在请求时临时打包 |
| `data/generated/video-gen/` | AI 文生视频成品：按用户哈希和任务 ID 分目录，固定 `output.mp4`，默认保留 7 天；方舟原始地址约 24 小时失效，所以成功后立即下载落盘 |
| `data/generated/video/` | 视频小工具的源视频和产物：`<用户哈希>/uploads/<素材 ID>/` 与 `<用户哈希>/jobs/<任务 ID>/`，默认保留 2 天；上传中的 `.tmp-*` 暂存超过 6 小时自动清理 |
| `downloads/` | 本地下载视频、文案和导出文件 |
| `static/` | 公共 CSS、JavaScript、图片和 PWA 资源 |
| `templates/` | 页面模板 |

`downloads/` 不属于数据库，换设备不会自动同步。需要长期保留时应单独备份。

## 6. 备份与回滚

数据库备份应至少包含：

```text
data/app.db
data/auth.json
data/secret.key
data/notes/          # 每日笔记图片；只备份数据库会丢图
```

SQLite 使用 WAL 模式时，在线复制前最好执行 checkpoint，或在应用停止后复制数据库和 WAL 文件。

回滚原则：

- 代码回滚不删除数据库；
- 删除数据库前必须单独确认并准备备份；
- 结构变更优先使用新增表或新增字段，不做不可逆清理；
- 测试库和生产库必须分离。

## 7. 隐私边界

- API Key 不进入页面、不写 Cookie、不返回前端。
- 记录只按登录账号查询。
- AI 文生图的提示词和参数会发送到火山方舟，生成图也会落盘；这和图片工坊的「纯本地处理」不同，页面上必须写清楚。
- AI 文章写作的主题、参考资料、正文和润色 / 扩展选中的文字会发送到文本模型，配图提示词会发送到火山方舟；正文和配图会落盘。公众号导出只提供复制正文和 ZIP，不会自动上传图片或发布。
- SQLite 备份包含个人内容，不能公开上传。
- 实时语音「数据助手」场景查询当前账号的笔记、任务、历史记录、记忆、知识库、本地缓存的 QQ 邮件和活动摘要，查询结果会经服务端脱敏（明显密钥 / Bearer / password 等）并限制长度后回传给豆包实时语音模型；不跨账号，也不使用 embedding 外部接口。
- QQ 邮箱的账号地址和授权码（`QQMAIL_ADDR` / `QQMAIL_AUTH_CODE`）只从服务端环境变量读取，不写数据库、不写日志、不返回前端；页面只显示打码地址。IMAP 同步与正文 / 附件拉取走只读命令（`EXAMINE` / `BODY.PEEK`），只有用户在页面点击标记已读 / 未读、星标、删除时才改远端状态；用户在页面写邮件 / 回复 / 转发时经 `smtp.qq.com:465` SSL 用同一授权码发信，只提交到 QQ SMTP，不写入本地数据库、不保存已发送副本（服务器「已发送」以 QQ 邮箱自身保存结果为准）；AI 工具只读查本地缓存（正文未缓存时按需只读拉取），不能标记、删除或发信。邮件正文视为不可信内容：HTML 经服务端白名单清洗、远程图片默认拦截；附件下载按需重新拉取整封邮件，不长期落盘原始邮件。
- 网易云音乐扫码登录得到的 cookie（含 `MUSIC_U`）是本账号的登录凭证：只写 SQLite `music_auth` 并在服务端调 `music.163.com` 时放进请求头，不返回前端、不写日志、不在页面显示；页面只拿到昵称 / 头像 / VIP 状态。歌曲播放地址是网易云 CDN 直链，由浏览器直连获取，音频字节不经过服务器；搜索词和歌曲 ID 会发给网易云网页端接口（非官方开放 API）。同页「播客」页签的搜索词会发给 Apple iTunes 公开搜索接口（免 Key）；订阅的 RSS / Atom 地址由服务器直接抓取（只允许公开的 http/https 地址并逐跳校验重定向），单集音频由浏览器直连播客 CDN；订阅与收听进度存 `podcast_sub` / `podcast_progress`，只按登录账号可见。
- 「数据助手」的写入只支持在用户明确确认后新建一条任务看板任务或纯文字每日笔记：`create_task` / `add_note` 只返回待确认内容，不写库；待确认操作只存在当前语音 WebSocket 内存里（90 秒过期、最多挂起 4 个、单会话最多成功写入 10 次），会话断开即丢弃；必须同一账号、同一会话、且用户新一轮明确确认后才由服务端执行写入；不支持删除、修改、图片或批量写入，待确认内容不会写入日志。
- 删除记录是物理删除，执行前需要确认。
