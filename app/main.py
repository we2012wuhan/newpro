# -*- coding: utf-8 -*-
"""
FastAPI 入门 Demo —— 边写接口边学 Python
=========================================
这个文件既是一个可以运行的 FastAPI 应用，也是一份 Python 学习笔记。
每个接口都对应一个或几个 Python 核心知识点，注释里会明确标出。

启动方式（先在终端进入本目录）：
    uvicorn main:app --reload
    或直接运行  python main.py

启动后浏览器访问：
    http://127.0.0.1:8000/                  -> 根路径
    http://127.0.0.1:8000/hello/小明        -> 路径参数
    http://127.0.0.1:8000/items/42?q=abc    -> 路径参数 + 查询参数
    http://127.0.0.1:8000/docs             -> 自动生成的接口文档（Swagger）
    http://127.0.0.1:8000/python-demo      -> 用接口演示 Python 小技巧

知识点索引（对应代码中的注释）：
    1. import 导入机制
    2. 类的实例化（FastAPI(...)）
    3. 装饰器 @app.get
    4. 类型注解 Type Hints
    5. 路径参数与查询参数
    6. f-string 格式化字符串
    7. 类型转换与默认参数
    8. 异常处理 raise / HTTPException
    9. Pydantic 数据模型（对比 dataclass）
    10. async / await 异步编程
    11. 依赖注入 Depends（函数作为参数）
    12. 列表推导式 / 字典推导式 / enumerate / zip / lambda
    13. Annotated 参数元数据
    14. if __name__ == "__main__"
"""

# =========================================================
# 知识点 1：import 导入机制
# ---------------------------------------------------------
# 每个 .py 文件都是一个"模块"。import 可以把其他模块里的名字拿过来用。
# from xxx import yyy 表示只导入其中的一部分，更省内存、更清晰。
# =========================================================
import asyncio  # Python 标准库：异步编程支持
from typing import Annotated, Optional  # typing：类型注解工具

from fastapi import Depends, FastAPI, HTTPException, Path, Query, Request
from pydantic import BaseModel, Field  # pydantic：数据校验库
from fastapi.responses import FileResponse, HTMLResponse  # 用于返回主页 HTML / 静态文件

# =========================================================
# 知识点 2：类的实例化
# ---------------------------------------------------------
# FastAPI(...) 是"调用类创建对象"的过程（构造对象）。
# 括号里的参数叫"关键字参数"（参数名=值），和位置参数相比更不容易传错。
# =========================================================
app = FastAPI(
    title="我的第一个 FastAPI 应用",
    description="边写接口边学 Python 的演示项目",
    version="1.0.0",
)

# =========================================================
# 登录门禁：没登录的人只能停在 /login
# ---------------------------------------------------------
# LoginGate 是一个 ASGI 中间件，它在所有路由之前执行：
#   - 没登录访问页面 -> 303 跳 /login?next=原来想去的地址
#   - 没登录调用接口 -> 401 JSON，前端 static/auth-guard.js 会接管跳转
# 白名单只有登录页、登录相关接口和 /static 静态资源，其余一律要登录。
# 会话令牌是 HMAC 签名的，放在 HttpOnly Cookie 里，服务端不存 session。
# =========================================================
from .auth import LoginGate, router as auth_router  # noqa: E402
app.include_router(auth_router)
app.add_middleware(LoginGate)

# =========================================================
# 全站公共件：划词问 AI（所有工具页共用，SSE 流式）
# 页面只引 /static/quick-ai.js，接口统一走 /api/quick-ask
# =========================================================
from .quick_ai import router as quick_ai_router  # noqa: E402
app.include_router(quick_ai_router)

# 首页「全站文本模型」切换：选择写入 data/llm.json，模型调用方不用改
from .model_settings import router as model_settings_router  # noqa: E402
app.include_router(model_settings_router)

# 联网搜索：IQS 检索来源 -> DeepSeek 基于来源总结 -> SQLite 保存研究记录
from .web_search import router as web_search_router  # noqa: E402
app.include_router(web_search_router)
# 联网搜索「工作模式」：任务型 Agent 第一版，路由挂在 /web-search/api/work/*。
from .work_agent import router as work_agent_router  # noqa: E402
app.include_router(work_agent_router)

# 首页「说一句打开工具」：/api/voice-nav（纯规则匹配，不用模型）
from .voice_nav import router as voice_nav_router  # noqa: E402
app.include_router(voice_nav_router)

# 语音工作流：一句话 -> 场景 + 槽位 -> 可确认的计划，页面在 /flow。
# 当前先做计划层（规则匹配，不调模型、不花钱），执行器后续接入。
from .flow import router as flow_router  # noqa: E402
app.include_router(flow_router)

# 首页「觉察」：使用足迹 + 已读/免打扰状态（纯统计）
from .awareness import router as awareness_router  # noqa: E402
app.include_router(awareness_router)

# 页面设计助手：产品想法 -> 拖拽式设计工具的架构、模块、选型与迭代方案
# 流式输出 Markdown，不生成代码、不保存历史，页面在 /design-assistant。
# 同页「拖拽设计」页签是纯前端画布（design-canvas.js/css），草稿存浏览器本机。
from .design_assistant import router as design_assistant_router  # noqa: E402
app.include_router(design_assistant_router)

# 懂点设计：面向非设计师的学习诊断、可检索关键词与工具功能建议。
from .design_sense import router as design_sense_router  # noqa: E402
app.include_router(design_sense_router)

# 3D 小作品实验室：浏览器内参数化生成、预览并导出 STL / 3MF。
# 页面在 /3d-lab，模型只在浏览器计算，不上传服务器。
from .parametric_3d import router as parametric_3d_router  # noqa: E402
app.include_router(parametric_3d_router)

# 图片工坊：压缩到目标大小 / 裁剪 / 宫格切图。
# 图片只在浏览器里处理，不会上传；SQLite 只存「怎么处理」的参数方案。
from .image_studio import router as image_studio_router  # noqa: E402
app.include_router(image_studio_router)

# AI 文生图：提示词 -> 火山方舟 Seedream -> 图片落盘 -> 页面轮询取回。
# 页面在 /image-gen；Key 只在服务端，生成结果默认可保留 7 天。
from .image_gen import router as image_gen_router  # noqa: E402
app.include_router(image_gen_router)

# AI 文生视频：提示词导演台 -> 火山方舟 Seedance -> 视频落盘 -> 页面轮询播放。
# 页面在 /video-gen；按秒记每日额度，提交即占用，失败/删除不返还。
from .video_gen import router as video_gen_router  # noqa: E402
app.include_router(video_gen_router)

# AI 双人播客：主题 -> 文本模型写逐字稿 -> 双音色 TTS -> ffmpeg 拼成一条 MP3。
# 页面在 /podcast；Key 只在服务端，音频默认保留 7 天。
from .podcast import router as podcast_router  # noqa: E402
app.include_router(podcast_router)

# AI 文章写作：主题 -> 可编辑大纲 -> 逐节正文 + Seedream 配图 -> 网页/公众号/Markdown。
# 页面在 /article；公众号只提供复制正文和图片 ZIP，不接发布 API。
from .article_writer import router as article_writer_router  # noqa: E402
app.include_router(article_writer_router)

# 智能写作：/article 的第三个页签，服务端 Markdown 文档 + 选区 AI 改写。
# 与 article_writer 分开，避免整篇生成和文档自动保存互相耦合。
from .article_editor import router as article_editor_router  # noqa: E402
app.include_router(article_editor_router)

# 视频小工具：上传一段视频，复用 imageio-ffmpeg 已带的 ffmpeg 做截取 / GIF / 音频 /
# 抽帧 / 九宫格 / 压缩。不新增依赖；素材按账号隔离，任务走 SQLite 串行队列。
from .video_tools import router as video_tools_router  # noqa: E402
app.include_router(video_tools_router)

# 动画制作：一段文字 -> 大模型分镜 -> 火山 TTS 逐镜配音 -> 浏览器 Canvas 预览
# -> 浏览器录制后由 ffmpeg 转成 MP4。四种画风，横屏/竖屏任选；页面在 /animation。
from .animation import router as animation_router  # noqa: E402
app.include_router(animation_router)

# 内容实验室：RedFox 的 14 个内容平台公开数据 -> 机会雷达 / 爆款拆解 / 选题库，
# 可把拆解结果带去 /article。按次计费，带本地缓存和每日预算；页面在 /content-lab。
from .content_lab import router as content_lab_router  # noqa: E402
app.include_router(content_lab_router)

# 视频下载：粘贴链接或分享文案，调 RedFox 解析无水印直链，再由本站转发保存。
# 解析/计费/缓存/转发复用 content_lab，这里只是独立页面和 /video-download 前缀。
from .video_download import router as video_download_router  # noqa: E402
app.include_router(video_download_router)

# 出题小工具：给主题（可选贴资料），按单选 / 多选 / 判断 / 填空出一套题；
# 答案和解析生成时存 SQLite、不下发前端，提交后本地判分。页面在 /quiz。
from .quiz import router as quiz_router  # noqa: E402
app.include_router(quiz_router)

# 任务看板：待办 / 进行中 / 已完成三列，任务按账号存 SQLite（tool='kanban'）。
# 页面在 /kanban；不做多项目、子任务和协作，只解决「现在该做什么」。
from .kanban import router as kanban_router  # noqa: E402
app.include_router(kanban_router)

# 项目管理：PMBOK 第六版轻量工作台（项目章程 / WBS / 风险矩阵 / 问题变更 / 复盘），
# 独立表按账号隔离，页面在 /pm；第一期只做单机小工具，暂不关联看板和专注。
from .pm import router as pm_router  # noqa: E402
app.include_router(pm_router)

# 提问训练场：先自己提问、再围绕关键词扩展；训练 / 问题树 / 关键词按账号存独立表，
# AI 只给角度提示、看盲点、扩关键词，不替用户写问题。页面在 /question-gym。
from .question_gym import router as question_gym_router  # noqa: E402
app.include_router(question_gym_router)

# 每日笔记：按天记录文字 / 标签 / 图片，页面在 /notes。
# 图片本体落盘（data/notes/），SQLite 只存元数据；只有用户主动删除才会消失。
from .daily_notes import router as daily_notes_router  # noqa: E402
app.include_router(daily_notes_router)

# 每日回顾练习 Agent：只读查询每日笔记 / 任务看板 / 活动摘要，页面在 /review-agent。
# 第一个练手 Agent：自己写一个有限的工具调用循环，不引入 LangGraph；不提供任何写操作。
from .review_agent import router as review_agent_router  # noqa: E402
app.include_router(review_agent_router)

# QQ 邮箱：IMAP 只读同步到本地 SQLite 缓存，页面在 /mail 看信 / 搜信 / 下附件；
# 标记已读 / 星标 / 删除只有用户点击才改远端。账号授权码只在服务端 .env 里。
from .mail import router as mail_router  # noqa: E402
app.include_router(mail_router)

# 笔记簿：个人笔记（标题 / 正文 / 标签 / 置顶 + 全文搜索 + 自动保存），页面在 /notebook。
# 记录走 history 表（tool='notebook'），按账号隔离；不做 Markdown 渲染和附件。
from .notebook import router as notebook_router  # noqa: E402
app.include_router(notebook_router)

# 影音库：播放阿里云盘里的音乐 / 视频，并支持把资源站的分享转存到云盘。
# AList/OpenList 作为内网文件网关，浏览器只见 /media/stream 代理；收藏和续播写 SQLite。
# 页面在 /media，未配置 ALIST_PASSWORD 时页面会给出配置提示。
from .media_library import router as media_library_router  # noqa: E402
app.include_router(media_library_router)

# 电子书阅读器：只读浏览阿里云盘里的 PDF / EPUB / TXT / MD，护眼配色 + 自动续读。
# 复用 /media 的 OpenList 网关（alist_gateway.py），/books/stream 带 Range 代理；
# 阅读进度 / 收藏写 SQLite（book_state），阅读偏好存浏览器 localStorage。
from .books import router as books_router  # noqa: E402
app.include_router(books_router)

# 原创横版清版格斗小游戏《夜巷清场》。
from .beat_em_up import router as beat_em_up_router  # noqa: E402
app.include_router(beat_em_up_router)

# 附加功能：AI 数据图表分析（输入主题 -> 调用大模型 -> ECharts 图表 + Excel 导出）
# 浏览器访问 http://127.0.0.1:8000/ai-chart 即可使用。
from pathlib import Path  # noqa: E402
from html import escape  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
_static_dir = Path(__file__).resolve().parent.parent / 'static'
class _NoCacheStatic(StaticFiles):  # noqa: E402
    # 知识点 9（继承与方法重写）：直接拿 StaticFiles 来用，只改一个地方 ——
    # 回包时加上 Cache-Control: no-cache。不设它的话，浏览器会按启发式规则
    # 自己决定缓存多久，改了前端 JS / CSS 用户那边可能还在跑旧文件（踩过）。
    # no-cache 不是「不缓存」，是「每次回来问一句」，没变就还是 304，很便宜。
    def file_response(self, *args, **kwargs):
        resp = super().file_response(*args, **kwargs)
        resp.headers['Cache-Control'] = 'no-cache'
        return resp


app.mount('/static', _NoCacheStatic(directory=str(_static_dir), check_dir=False), name='static')  # noqa: E402
# 安卓 TWA（手机 App 外壳）要在这个固定路径上拿到 assetlinks.json，用来跟包名+签名指纹对账；
# 它必须是公开可访问的（auth.py 的 PUBLIC_PREFIXES 里放了 /.well-known/）。
app.mount('/.well-known', _NoCacheStatic(directory=str(_static_dir / 'wellknown'), check_dir=False),
          name='wellknown')  # noqa: E402

# 第三方静态作品：千人小镇（Three.js + p5.js，CC BY 4.0）。
# 刻意放在 /static 之外，这样 LoginGate 仍会拦住未登录访问；html=True 让
# /thousand-town/ 直接返回目录里的 index.html，相对路径资源也能正常加载。
# 署名与改动说明见 third_party/thousand-town/ATTRIBUTION.md。
_town_dir = Path(__file__).resolve().parent.parent / 'third_party' / 'thousand-town'
app.mount('/thousand-town', _NoCacheStatic(directory=str(_town_dir), html=True),
          name='thousand-town')  # noqa: E402


@app.get('/sw.js', include_in_schema=False)  # noqa: E301,E302
def service_worker():  # noqa: E305
    """Service Worker 必须挂在站点根路径下：SW 的作用域默认只到它自己的目录，
    放在 /static/ 下就只能管 /static/，管不到页面导航。断网时的离线提示页靠它。"""
    resp = FileResponse(_static_dir / 'sw.js', media_type='application/javascript')
    resp.headers['Cache-Control'] = 'no-cache'      # 每次都回源校验，改了立刻生效
    return resp


from .ai_chart import router as ai_chart_router  # noqa: E402
app.include_router(ai_chart_router)

# 实时语音对话：页面上是 /voice-chat，音频走 WebSocket /ws/voice（转发到豆包端到端实时语音）
from .realtime_voice import router as realtime_voice_router  # noqa: E402
app.include_router(realtime_voice_router)

# 附加功能：购物比价助手（输入商品与需求 -> 淘宝 / 京东 按销量价格对比 + 建议 + 购买链接）
# 浏览器访问 http://127.0.0.1:8000/buy-helper 即可使用。
from .buy_helper import router as buy_helper_router  # noqa: E402
app.include_router(buy_helper_router)

# 附加功能：账单分析（上传 Excel/CSV -> DeepSeek 消费分类 -> 图表汇总 + 省钱建议）
# 浏览器访问 http://127.0.0.1:8000/bill-analysis 即可使用。
from .bill_analysis import router as bill_router  # noqa: E402
app.include_router(bill_router)

# 附加功能：思维导图助手（提出想学的内容 -> 第一性原理 / 金字塔原理 / 贝叶斯定理 三视角拆解 -> 思维导图展示）
# 浏览器访问 http://127.0.0.1:8000/study-assistant 即可使用。
from .study_assistant import router as study_router  # noqa: E402
app.include_router(study_router)

# 思维导图助手「我的导图」页签：用户自己建大纲式思维导图（存 history，tool='study-map'）
from .study_map import router as study_map_router  # noqa: E402
app.include_router(study_map_router)

# 知识库：上传文档 -> 自动生成思维导图 -> 点导图节点聚焦 + 原文混合检索带引用问答
from .kb import router as kb_router  # noqa: E402
app.include_router(kb_router)

# 附加功能：翻译助手（输入中文 -> 免费公共接口 MyMemory 返回英文 -> 小写/大写/驼峰等格式一键复制，无需密钥）
# 浏览器访问 http://127.0.0.1:8000/translator 即可使用。
from .translator import router as translator_router  # noqa: E402
app.include_router(translator_router)

# 附加功能：OCR图片识别（粘贴截图 / 上传图片 -> 免费云端接口 OCR.space 识别成可编辑文字，无需本地模型）
# 浏览器访问 http://127.0.0.1:8000/ocr 即可使用。
from .ocr import router as ocr_router  # noqa: E402
app.include_router(ocr_router)

# 附加功能：判断力小工具（在流水账里认出判断点 -> 拆解决策 -> 记录决策账本 -> 回看校准，纯前端）
# 浏览器访问 http://127.0.0.1:8000/judgement-trainer 即可使用。
from .judgement_trainer import router as judgement_trainer_router  # noqa: E402
app.include_router(judgement_trainer_router)

# 附加功能：SDD 需求拆解器（七段式逼问痛点 / 目标 / 用户 / 功能 / 交互 / 技术 / 验收，
# 实时编译成提示词，纯前端，数据存浏览器 localStorage）
# 浏览器访问 http://127.0.0.1:8000/sdd-decomposer 即可使用。
from .sdd_decomposer import router as sdd_decomposer_router  # noqa: E402
app.include_router(sdd_decomposer_router)

# 附加功能：JSON 小工具（解析 / 格式化 / 着色 / 折叠视图 / 压缩转义 / Unicode 互转 /
# JSON↔XML / 生成实体 / JSON 对比，纯前端本地处理，草稿记在浏览器 localStorage）
# 浏览器访问 http://127.0.0.1:8000/json-tool 即可使用。
from .json_tool import router as json_tool_router  # noqa: E402
app.include_router(json_tool_router)

# 附加功能：MinerU 文档解析（上传 PDF / 扫描件 / Office / 图片 -> 服务端代理调用 MinerU API
# 解析成 Markdown；支持免 Token 轻量解析和需 Token 的精准解析，Token 只在服务端环境变量里）
# 浏览器访问 http://127.0.0.1:8000/mineru 即可使用。
from .mineru_tool import router as mineru_tool_router  # noqa: E402
app.include_router(mineru_tool_router)

# 附加功能：苏格拉底提问（写下一句结论 -> 六类问题追问到底 -> 汇成一份复盘，
# 出题优先走大模型，没配 Key 时自动用内置题库）
# 浏览器访问 http://127.0.0.1:8000/socratic 即可使用。
from .socratic import router as socratic_router  # noqa: E402
app.include_router(socratic_router)

# 附加功能：写作选题（给一点线索 -> 大模型出一批选题 -> 挑一个深挖成写作启动包，
# 没配 Key 时用内置「角度 x 素材」配方兜底）
# 页面已并入 /article 的「选题」页签；旧地址 /writing-ideas 会 302 过去。
from .writing_ideas import router as writing_ideas_router  # noqa: E402
app.include_router(writing_ideas_router)

# 附加功能：贝叶斯日记（写下你在赌什么 -> 每来一条新消息让大模型判断它值几个点 ->
# Python 做贝叶斯更新 -> 结算后看自己准不准；数字全由后端算，数据存浏览器）
# 浏览器访问 http://127.0.0.1:8000/predict-diary 即可使用。
from .predict_diary import router as predict_diary_router  # noqa: E402
app.include_router(predict_diary_router)

# 附加功能：OPC 资讯（一人公司 / 独立开发：按主题搜 GitHub 上值得看的项目，AI 翻成人话；
# GitHub Token 与模型 Key 都从环境变量取，页面上不用填）
# 浏览器访问 http://127.0.0.1:8000/opc 即可使用。
from .opc_news import router as opc_news_router  # noqa: E402
app.include_router(opc_news_router)

# 附加功能：读书落地（输入书名 + 作者：大模型不给读书笔记，只给今天能照着做的动作；
# 拆出来的实践卡可以勾步骤、7 天后回访，卡只存浏览器，服务端不存）
# 浏览器访问 http://127.0.0.1:8000/reading-practice 即可使用。
from .reading_practice import router as reading_practice_router  # noqa: E402
app.include_router(reading_practice_router)

# 附加功能：数据浏览（页面在 /db）
# 只读的 SQLite 查看器：翻表、跑 SQL、出图、导 CSV，直观看到「库里到底存了什么」。
# 连接用 mode=ro 打开，并且只放行 select / with / explain，写操作进不来。
# 浏览器访问 http://127.0.0.1:8000/db 即可使用。
from .db_viewer import router as db_viewer_router  # noqa: E402
app.include_router(db_viewer_router)

# 附加功能：记录总览（页面在 /overview）
# 各工具的历史记录本来就都落在 history 表（用 tool 字段区分），但散在各自的页面里；
# 这一页跨工具汇总，能按工具筛、搜关键词、只看没收尾的。
# 定位是只读汇总 —— 不新增记录入口，写数据仍然是各工具自己的事。
# 浏览器访问 http://127.0.0.1:8000/overview 即可使用。
from .overview import router as overview_router  # noqa: E402
app.include_router(overview_router)

# 首页「工具分类」：新增 / 删除 / 改名 / 卡片归属
# 以前这些存在浏览器 localStorage 里，换设备就没了；
# 现在落 SQLite（storage.py 的 tool_cats / tool_cat_assign），接口在 home_cats.py。
from .home_cats import router as home_cats_router  # noqa: E402
app.include_router(home_cats_router)

# 5Why 根因分析（对话版）：页面在 /five-why
# 输入一个问题，AI 一层层问「为什么」，每层给几个不同角度的候选答案（挑一个 / 改一个 / 自己写）；
# 每答完一层它做两件事：顺读 + 逆读检查（这层能不能真推出上一层），以及判断「该停还是该继续」；
# 只有落到能被直接改变的机制/条件，才让做根因验证，再挂对策（谁 / 何时 / 怎么做 / 怎么验）。
# 进度由服务端定，报告由 Python 拼；每个会话存 SQLite（tool='five_why'，payload 带 v=2）。
# 浏览器访问 http://127.0.0.1:8000/five-why 即可使用。
from .five_why import router as five_why_router  # noqa: E402
app.include_router(five_why_router)

# 附加功能：5Why 分析 + 苏格拉底提问（把上面这两个「只会提问」的工具合成一页，
# 顶上用 tab 切换；两个工具自己的接口和页面都还在，这里只是一层壳，用 iframe 装）
# 浏览器访问 http://127.0.0.1:8000/ask-hub 即可使用。
from .ask_hub import router as ask_hub_router  # noqa: E402
app.include_router(ask_hub_router)

# 第一性原理：页面在 /first-principles（也作为 /ask-hub 的第三个 tab）。
# 和隔壁两个工具的区别不在提示词里，在产物上：5Why 的产物是「根因 + 对策」，
# 苏格拉底的产物是「你自己说出来的结论」，这个工具的产物是「零件表 + 下限」——
# 把「我认为只能这么做」拆到不可再分的硬约束，把混在事实里的价格 / 惯例 /
# 他人期待 / 自己的假设剥出来，再从剩下的约束重算一遍。
# 五步由服务端定（摆目标 → 拆零件 → 逐条拷问 → 从零重算 → 收尾），
# 拷问只问被标成「事实」的那些；一条都没被推翻时，它敢直接说「没有可拆解的空间」。
# 每个会话存 SQLite（tool='first_principles'），回复走 SSE 流式，页面认 ?r=<记录 id> 深链。
# 浏览器访问 http://127.0.0.1:8000/first-principles 即可使用。
from .first_principles import router as first_principles_router  # noqa: E402
app.include_router(first_principles_router)

# 库博学习圈：页面在 /kolb
# 把一件真实发生过的事走完一圈 —— 具体经验 → 反思观察 → 抽象概念化 → 主动实验。
# AI 每段只追问一个问题，逼你写具体、写边界；第三段能把你写过的话收成一句经验原则；
# 第四段的「下次实验」能一键送进判断力教练，到期对完答案回显「已验证 / 被推翻」。
# 每个圈存 SQLite（tool='kolb'）。
# 浏览器访问 http://127.0.0.1:8000/kolb 即可使用。
from .kolb import router as kolb_router  # noqa: E402
app.include_router(kolb_router)

# 黄金圈思维：页面在 /golden-circle
# 个人方向 / 自我发现版：① 收集故事 → ② 找主题 → ③ 写 Why Statement → ④ How → ⑤ What。
# 五步手册 + SVG 同心圆画布（点圆环跳步骤）；快照存 SQLite（tool='golden_circle'），
# 支持另存为、删除、导出 SVG / PNG / Markdown、一键转存当天每日记录。
# 阶段一是纯确定性工具，不调用大模型（AI 教练留给阶段二）；页面认 ?r=<记录 id> 深链。
# 浏览器访问 http://127.0.0.1:8000/golden-circle 即可使用。
from .golden_circle import router as golden_circle_router  # noqa: E402
app.include_router(golden_circle_router)

# 脚本库：页面在 /script-library
# 把散在本机各处的小脚本登记成卡片 —— 干什么、怎么跑、依赖什么、放在哪。
# 解决的是「想不起来」，不是「没有脚本」：三个月后翻回来，一眼就知道有这么个东西、怎么把它跑起来。
# 每张卡存 SQLite（tool='script-library'），按登录名隔离；页面认 ?r=<记录 id> 深链。
# 浏览器访问 http://127.0.0.1:8000/script-library 即可使用。
from .script_library import router as script_library_router  # noqa: E402
app.include_router(script_library_router)


# 目标拆解器：页面在 /goal-split
# 针对「心里有个目标，但从没拆过」这个毛病。工具不给建议，只做三件事：
#   ① 逼你拆：五步一层层追问（说清目标 → 为什么是它 → 倒推里程碑 → 拆到本周 → 体检+预案），
#      AI 每一步只问一个问题，绝不替你写答案；
#   ② 验算你的拆解：可验证性、时间账、粒度、顺序、可控性、失败预案六条规则全部由 Python 算，
#      模型只负责把结论讲成人话；
#   ③ 按日期盯你：今天该做什么、动作勾没勾、里程碑到没到、这周实际投入跟计划差多少，
#      偏离数据会回填进下一次体检的时间账。
# 每条目标存 SQLite（tool='goal-split'），页面认 ?r=<记录 id> 深链。
# 浏览器访问 http://127.0.0.1:8000/goal-split 即可使用。
from .goal_split import router as goal_split_router  # noqa: E402
app.include_router(goal_split_router)


# 专注台 / 番茄钟：页面在 /focus
# 它不是单纯数 25 分钟，而是补上「想清楚 → 拆到动作 → 真坐下来做完」的最后一段：
#   ① 目标拆解器里今天该做的动作旁边有「专注」，深链把任务、产出、预估分钟带进来；
#   ② 计时按时间戳算，切标签页、刷新、暂停都不会少走，完成/中断/打断都有显式状态；
#   ③ 保存后把实际分钟写回目标动作的 actual，可选标成完成，并留一条记录。
# 完成的专注存 SQLite（tool='focus'），进行中的只存浏览器 localStorage。
# 浏览器访问 http://127.0.0.1:8000/focus 即可使用。
from .focus import router as focus_router  # noqa: E402
app.include_router(focus_router)


# 网站收集：页面在 /site-collect
# 平时刷到有用的网址，随手记下来的地方。它要解决的不是「存不下」，
# 而是「存了却不知道当初为什么要存」—— 所以每条都必填「收集理由」，空着不让存。
# 「AI 看看值不值得收」会先由服务端真去抓这个页面（标题 / 描述 / 正文前若干字，
# 带 SSRF 防护、只放行公网 http/https），再让模型评一句：值得留 / 看情况 / 别收了，
# 连同「值在哪、什么场合用、可能变成再也不打开的坑、判断依据」一起给出来，
# 分析结果连依据一起存进这条记录，下次打开还在。
# 每条收藏存 SQLite（tool='site-collect'），按登录名隔离；页面认 ?r=<记录 id> 深链。
# 浏览器访问 http://127.0.0.1:8000/site-collect 即可使用。
from .site_collect import router as site_collect_router  # noqa: E402
app.include_router(site_collect_router)


# 提示词库：页面在 /prompt-library
# 平时用到、看到的好提示词收进来 —— 「先存后拆」：贴正文就能存，AI 再把它拆成
# 「解决什么 / 好在哪 / 什么时候别用 / 用了什么手法 / 槽位化模板」，全部可改；
# 用的时候模板填槽位就能复制（自动记用过次数），还能用当前文本模型当场试跑看效果
# （试跑结果不落库正文，只在 logs 里记一条；拆解 / 试跑都要点了才调模型）。
# 每条提示词存 SQLite（tool='prompt-library'），按登录名隔离；页面认 ?r=<记录 id> 深链。
# 浏览器访问 http://127.0.0.1:8000/prompt-library 即可使用。
from .prompt_library import router as prompt_library_router  # noqa: E402
app.include_router(prompt_library_router)


# Substack 订阅：页面在 /substack
# 订阅几个 Substack 专栏（xxx.substack.com 或绑了自定义域名的专栏），手动刷新时间线；
# 免费文章站内读全文（body_html 粗转 Markdown 存 content_md），付费文章只留预览 + 原文链接，
# 不存也不展示付费正文；AI 总结走全站当前文本模型（付费文章只总结预览）；
# 免费文章可一键存进知识库（kb.import_text_doc，存过记 kb_doc_id 不重复存）。
# 记录存 SQLite（tool='substack-pub' / 'substack-post'），按登录名隔离；页面认 ?r=<记录 id> 深链。
# 浏览器访问 http://127.0.0.1:8000/substack 即可使用。
from .substack import router as substack_router  # noqa: E402
app.include_router(substack_router)


# 我的地点：页面在 /trip
# 选起点、目的地、日期、时长和交通方式，高德查真实路线 / 天气 / 周边地点，
# 模型只从候选里挑点、排序、写理由。所有到达时间和停留时长由服务端重算，
# 模型不许编坐标、耗时、票价和营业时间；没配高德 Key 时只给明确标注的演示行程。
# 记录存 SQLite（tool='trip'），按登录名隔离；页面认 ?r=<记录 id> 深链。
# 浏览器访问 http://127.0.0.1:8000/trip 即可使用。
from .trip import router as trip_router  # noqa: E402
app.include_router(trip_router)

# 个人地图：常用地点（/trip#places）
# 地址解析和 POI 搜索都走服务端高德 Web Key，结果进 SQLite 缓存；
# POI 搜索默认 80 次/天软上限，避免个人免费额度被误触打满。
from .map_places import router as map_places_router  # noqa: E402
app.include_router(map_places_router)


# 朗读：语音合成（火山引擎 / 豆包）
# 页面上的「🔊 自动朗读」和每条回复下面的小喇叭，声音都从这儿来。
# 为什么绕一层服务端而不是浏览器直连火山：Key 写进前端 JS 就等于公开，
# 而且服务端能顺手缓存 —— 同一句话读第二遍直接返回音频，不重复计费。
# 没配 VOLC_TTS_API_KEY、或者火山那边报错，接口返回 ok:false 带一句人话，
# /static/voice.js 直接把它弹给用户，绝不换成浏览器自带语音顶上去。
from .volc_tts import router as volc_tts_router  # noqa: E402
app.include_router(volc_tts_router)


# 语音输入：语音识别（火山引擎 / 豆包）
# 页面输入框旁边那个麦克风图标就是它：录一段 -> 传上来转文字 -> 填回输入框。
# 和朗读一样绕一层服务端（Key 不进前端），失败时返回 ok:false 带一句人话，前端照弹。
# 想用必须先满足两个条件：页面是 https（浏览器才给用麦克风）、
# 火山控制台里开通「大模型语音识别」。两条缺哪条都会在页面上写清楚缺哪条。
from .volc_asr import router as volc_asr_router  # noqa: E402
app.include_router(volc_asr_router)


# 网易云音乐：在当前 Python 进程里直接调 music.163.com 网页端接口（weapi），
# 浏览器播网易云 CDN 直链，音频不过服务器、不加容器 / 端口。
# 扫码登录后的 cookie（含 MUSIC_U）只存 SQLite music_auth，接口不回显、不打印。
from .music import router as music_router  # noqa: E402
app.include_router(music_router)

# 公开 RSS 播客库：并入 /music 页面的「播客」页签（/music/api/podcast/*）。
# 搜播客走 Apple iTunes 公开搜索接口（免 Key），订阅后服务端抓取 RSS 解析单集、
# 逐跳校验公开地址；音频由浏览器直连播客 CDN，订阅与进度只写 SQLite。
# Podcast Index 需要注册换 Key，暂未接入。
from .podcast_lib import router as podcast_lib_router  # noqa: E402
app.include_router(podcast_lib_router)



# =========================================================
# 附加功能：工具箱主页（根路径 "/"）
# ---------------------------------------------------------
# 根路径不再返回 Hello World，而是返回一个"工具箱"导航页，
# 把各个小工具的入口集中在一起，方便查找。
# 知识点 4（类型注解）：函数签名 -> str 表示返回字符串（HTML）。
# =========================================================
_HOME_TEMPLATE = Path(__file__).resolve().parent.parent / 'templates' / 'home.html'

_HOME_FALLBACK = (
    '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
    '<body style="background:#0a0f1e;color:#e8edf7;font-family:system-ui">'
    '<h2>Toolbox</h2>'
    '<p><a href="/ai-chart">AI Chart</a></p>'
    '<p><a href="/video-download">视频下载</a></p>'
    '</body></html>'
)


def _user_chip(username: str) -> str:
    # 右上角的登录身份。username 来自中间件验签后的会话，不会是用户直接传进来的值；
    # 仍然做一次转义，是因为用户名本身可以带特殊字符。
    name = str(username or '').strip()
    if not name:
        return ''
    initial = escape(name[:1].upper())
    return ('<span class="who"><span class="avatar">%s</span>%s</span>' % (initial, escape(name)))


def _home_html(username: str = '') -> str:
    # 工具与本主页部署在同一个 FastAPI 应用里，链接统一用相对路径：
    # 本地运行是 http://127.0.0.1:8000/...，部署到 Vercel / 其它域名后会自动跟随当前域名，
    # 不再写死 127.0.0.1，因此换环境也不需要改代码。
    if _HOME_TEMPLATE.exists():
        html = _HOME_TEMPLATE.read_text(encoding='utf-8')
        return html.replace('<!--USER_CHIP-->', _user_chip(username))
    return _HOME_FALLBACK


@app.get("/", response_class=HTMLResponse)
def home(request: Request) -> str:
    # 返回工具箱主页 HTML（页面里的工具卡片地址由浏览器按当前域名动态补全）
    # request.state.user 由 LoginGate 中间件写入，能走到这里说明一定已经登录了
    return _home_html(getattr(request.state, "user", ""))


# =========================================================
# 知识点 5：路径参数
# ---------------------------------------------------------
# URL 里的 {name} 是占位符，函数参数 name 会自动接收它。
# 注解 str 告诉 FastAPI 期望字符串，同时驱动类型转换和接口文档生成。
# =========================================================
@app.get("/hello/{name}")
def hello_name(name: str) -> dict:
    # 知识点 6：f-string 格式化字符串
    # f 前缀表示字符串里用 {变量} 直接插值，是 Python 3.6+ 最常用的写法。
    # 比老式 "你好，{}！".format(name) 更直观，还支持 {表达式}。
    return {"message": f"你好，{name}！"}


# =========================================================
# 知识点 7：类型转换 + 默认参数
# ---------------------------------------------------------
# item_id: int 声明为整数，浏览器传 42 会被自动转成 int；
# 传 abc 则校验失败，返回 422 状态码。
# q: str | None = None 表示：q 可以是字符串，也可以不传（取默认值 None）。
# "str | None" 是 Python 3.10+ 写法，等价于 Optional[str]。
# =========================================================
@app.get("/items/{item_id}")
def get_item(item_id: int, q: str | None = None) -> dict:
    return {
        "item_id": item_id,
        "item_id_type": type(item_id).__name__,  # 用 type() 查看实际类型
        "q": q,
    }


# =========================================================
# 知识点 7（续）：查询参数
# ---------------------------------------------------------
# URL 里 ?text=xxx 的部分会按参数名自动传给函数。
# 参数带默认值时可以不传；没有默认值的参数是必填的。
# =========================================================
@app.get("/echo")
def echo(text: str = "默认值") -> dict:
    # len() 内置函数：返回字符串/列表/字典等容器的长度
    return {"echo": text, "长度": len(text)}


# =========================================================
# 知识点 8：异常处理 raise
# ---------------------------------------------------------
# raise 用于主动抛出一个异常；HTTPException 是 FastAPI 提供的
# HTTP 异常类，抛出去后接口会返回对应的状态码和错误信息。
# =========================================================
@app.get("/calc")
def calc(a: int, b: int, op: str = "add") -> dict:
    if op == "add":
        result = a + b
    elif op == "sub":
        result = a - b
    elif op == "mul":
        result = a * b
    elif op == "div":
        if b == 0:  # 除数为 0 时主动报错，而不是让程序崩溃
            raise HTTPException(status_code=400, detail="除数不能为 0")
        result = a / b
    else:
        raise HTTPException(status_code=400, detail=f"不支持的运算符: {op}")

    return {"op": op, "result": result}


# =========================================================
# 知识点 9：Pydantic 数据模型（数据校验）
# ---------------------------------------------------------
# BaseModel 相当于 Python 自带 dataclass 的"增强版"：
#   1) 声明字段的同时声明类型；
#   2) 收到数据时自动校验类型和 Field 约束，不合法就返回 422；
#   3) 自带 .model_dump() 等方法方便序列化。
# 通常用它定义 POST 请求的"请求体"（Body）。
# =========================================================
class Item(BaseModel):
    # Field(..., 规则)：... 表示"必填"，后面可加约束和说明
    name: str = Field(..., min_length=1, max_length=20, description="商品名称")
    price: float = Field(..., gt=0, description="价格，必须大于 0")
    is_offer: bool = Field(default=False, description="是否促销")
    tags: list[str] = []  # Python 3.9+ 可以直接用 list[str] 声明元素类型


# POST 接口：FastAPI 看到参数是 Item 类型，就知道要去解析请求体并校验
@app.post("/items")
def create_item(item: Item) -> dict:
    # model_dump() 是 Pydantic v2 的方法：把模型对象转回普通字典
    return {"received": item.model_dump()}


# =========================================================
# 知识点 10：async / await 异步编程
# ---------------------------------------------------------
# async def 定义"协程函数"，函数体内可以用 await 等待耗时操作
# （查数据库、调外部 API、读写文件等 IO 操作）。
# 异步接口在等待期间不占着线程，可以同时处理大量请求，提升并发能力。
# =========================================================
@app.get("/async-hello")
async def async_hello() -> dict:
    # asyncio.sleep 模拟耗时 0.1 秒的 IO 操作；
    # await 表示"在这里挂起等待，但不阻塞整个服务器"
    await asyncio.sleep(0.1)
    return {"message": "这是 async 接口，等待期间不阻塞其他请求"}


# =========================================================
# 知识点 11：依赖注入 Depends（函数作为参数传递）
# ---------------------------------------------------------
# Python 里"函数也是对象"，可以像变量一样传来传去。
# Depends(get_db) 告诉 FastAPI：调用 get_user 之前，先调用 get_db
# 把结果作为 db 参数传进来。适合复用"连接数据库/校验登录"等公共逻辑。
# =========================================================
def get_db():
    # 真实项目里这里通常是"建立数据库连接"；用完记得关闭
    print("==> 打开数据库连接（模拟）")
    return {"db": "mysql", "status": "ok"}


@app.get("/users/{user_id}")
def get_user(user_id: int, db=Depends(get_db)) -> dict:
    return {"user_id": user_id, "db": db}


# =========================================================
# 知识点 12：Python 高频小技巧（用接口演示）
# ---------------------------------------------------------
# 列表推导式 / 字典推导式 / enumerate / zip / lambda
# 这些都是写 Python 时最常用的"一行式"写法，能大幅减少代码量。
# =========================================================
@app.get("/python-demo")
def python_demo() -> dict:
    numbers = [1, 2, 3, 4, 5, 6]

    # 列表推导式：等价于 "for 循环 + append" 的一行写法
    squares = [n * n for n in numbers]            # [1, 4, 9, 16, 25, 36]
    evens = [n for n in numbers if n % 2 == 0]    # 带 if 条件过滤

    # 字典推导式：快速构造 {键: 值} 映射
    square_map = {n: n * n for n in numbers}      # {1: 1, 2: 4, ...}

    # enumerate：同时拿到"下标"和"值"
    indexed = [(i, n) for i, n in enumerate(numbers)]

    # zip：把多个列表按位置"拉链"式配对
    names = ["张三", "李四", "王五"]
    scores = [88, 95, 72]
    zipped = list(zip(names, scores))             # [("张三", 88), ...]

    # lambda：匿名函数，常配合 sorted 做自定义排序
    people = [{"name": "张三", "age": 30}, {"name": "李四", "age": 25}]
    sorted_by_age = sorted(people, key=lambda p: p["age"])

    return {
        "squares": squares,
        "evens": evens,
        "square_map": square_map,
        "indexed": indexed,
        "zipped": zipped,
        "sorted_by_age": sorted_by_age,
    }


# =========================================================
# 知识点 13：Annotated（参数元数据，推荐写法）
# ---------------------------------------------------------
# Annotated[X, 元数据] 把"类型"和"附加规则"写在一起，让代码更集中。
# 下面的写法等价于旧写法：name: str = Path(min_length=2, max_length=10)
# =========================================================
@app.get("/fruits/{name}")
def get_fruit(
    name: Annotated[str, Path(min_length=2, max_length=10, description="水果名称")],
    ripe: Annotated[bool, Query(description="是否成熟")] = True,
) -> dict:
    return {"fruit": name, "ripe": ripe}


@app.get("/test1")
def getParam(name:str) :
    person=[2,3,5,6]
    var = person[2]
    return var


# =========================================================
# 知识点 14：if __name__ == "__main__"
# ---------------------------------------------------------
# 直接运行本文件时，Python 会把它的模块名设为 __main__；
# 被其他文件 import 时，模块名则是文件名（这里是 main）。
# 因此这行代码可以让"直接运行"和"被导入"两种场景互不干扰。
# =========================================================
if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000, reload=True)
