# -*- coding: utf-8 -*-
# 语音导航：把「打开翻译」这类一句话，匹配成工具箱里的页面。
# ------------------------------------------------------------
# 设计：不做大模型。工具名/别名/关键词都在下面这张表里，规则打分：
#   别名精确 100 / 名称包含 85 / 名称被包含 75 / 关键词 60 / 模糊匹配按比例
# 分数接近就返回候选，低分不自动跳——防止听错一个字就打开错页面。
import difflib
import re

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

router = APIRouter()

# path / 名称 / 别名 / 关键词；external=True 表示会跳出工具箱（新窗口/浏览器）
TOOLS = [
    {'name': 'AI 生成图表', 'path': '/ai-chart',
     'aliases': ['图表', '生成图表', 'ai图表', '画图表', '数据图', '可视化'],
     'keywords': ['excel', '柱状图', '折线图']},
    {'name': '页面设计助手', 'path': '/design-assistant',
     'aliases': ['设计助手', '页面设计', '页面设计助手', '拖拽设计工具',
                 '产品设计工具', '设计工具架构', '拖拽画布', '画布设计'],
     'keywords': ['设计', '拖拽', '组件', '画布', '架构']},
    {'name': '懂点设计', 'path': '/design-sense',
     'aliases': ['懂点设计', '设计学习', '设计导师', '设计关键词', '学习设计'],
     'keywords': ['版式', '色彩', '字体', '间距', '灵感']},
    {'name': '联网搜索', 'path': '/web-search',
     'aliases': ['联网搜索', '网上搜索', '查资料', 'iqs', 'cleversee'],
     'keywords': ['网页', '来源', '研究']},
    {'name': '语音工作流', 'path': '/flow',
     'aliases': ['工作流', '语音工作流', '编排', '串起来', '一句话干活', '自动化流程'],
     'keywords': ['流程', '工作流', '编排', '自动']},
    {'name': '3D 小作品实验室', 'path': '/3d-lab',
     'aliases': ['3d', '3D实验室', '三维实验室', '3d建模', '参数化建模', '自由绘制',
                 'ai建模', 'ai模型', '导入模型', 'hi3d', 'hitem3d', 'glb'],
     'keywords': ['stl', '3mf', '模型', '导入', '收纳盒', '手机支架', '挂钩', '轮廓', '圆孔']},
    {'name': '夜巷清场', 'path': '/beat-em-up',
     'aliases': ['夜巷清场', '双截龙', '格斗游戏', '横版格斗', '小游戏'],
     'keywords': ['出拳', '敌人', 'boss', '街机']},
    {'name': '千人小镇', 'path': '/thousand-town/',
     'aliases': ['千人小镇', '千城小镇', '小镇', '小镇漫游', '社区模拟'],
     'keywords': ['居民', '社区', '三维小镇', '城市模拟']},
    {'name': '视频下载', 'path': '/video-download',
     'aliases': ['视频下载', '下载视频', '无水印视频', '抖音下载', '下载抖音',
                 '小红书下载', 'b站下载', '微博视频下载'],
     'keywords': ['视频', '下载', '抖音', '小红书', 'b站', '快手', '视频号', '微博']},
    {'name': '网易云音乐', 'path': '/music',
     'aliases': ['网易云', '网易云音乐', '在线音乐', '听歌', '放歌', '点歌', '歌单', '我的歌单'],
     'keywords': ['网易云', '听歌', '放歌', '歌词', '歌单', '歌曲']},
    {'name': '影音库', 'path': '/media',
     'aliases': ['影音库', '音乐库', '视频库', '我的音乐', '听音乐', '看视频',
                 '阿里云盘', '云盘音乐', '云盘视频'],
     'keywords': ['音乐', '视频', '播放', '收藏', '续播']},
    {'name': '电子书', 'path': '/books',
     'aliases': ['电子书', '电子书阅读器', '阅读器', '看书', '读书', '书库', '小说'],
     'keywords': ['书', '阅读', 'pdf', 'epub', 'txt', '护眼']},
    {'name': '视频小工具', 'path': '/video-gen?tab=tools',
     'aliases': ['视频小工具', '剪视频', '视频剪辑', '截取视频', '视频转gif', '转gif',
                 '提取音频', '视频抽帧', '视频压缩', '压缩视频'],
     'keywords': ['视频', 'gif', '抽帧', '九宫格', 'ffmpeg']},
    {'name': '动画制作', 'path': '/video-gen?tab=animation',
     'aliases': ['动画制作', '做动画', '动画', '文字动画', '观点动画', '分镜动画',
                 '白板动画', '场景故事', '生成动画', '动画短片'],
     'keywords': ['分镜', '配音', '白板', '动态文字', 'mp4', '动画']},
    {'name': '内容实验室', 'path': '/content-lab',
     'aliases': ['内容实验室', '爆款雷达', '爆款拆解', '内容雷达', '选题库',
                 '小红书数据', '抖音数据', '快手数据', 'b站数据', 'youtube数据', '找爆款'],
     'keywords': ['爆款', '拆解', '选题', '机会', '小红书', '抖音', '快手', '视频号',
                  'b站', '哔哩哔哩', '公众号', '头条', '微博', '知乎', '百家号',
                  'tiktok', 'youtube', 'instagram', '推特', 'redfox']},
    {'name': 'NEXT DRAW IO', 'path': 'https://draw.jiangxinyu1688.com/zh', 'external': True,
     'aliases': ['drawio', 'draw io', '流程图', '架构图', '画图'],
     'keywords': ['图表', '示意图']},
    {'name': '购物比价助手', 'path': '/buy-helper',
     'aliases': ['比价', '购物', '买东西', '商品比价'],
     'keywords': ['淘宝', '京东', '价格']},
    {'name': '账单分析', 'path': '/bill-analysis',
     'aliases': ['账单', '记账', '消费分析', '省钱'],
     'keywords': ['支付宝', '微信账单', '支出']},
    {'name': '思维导图助手', 'path': '/study-assistant',
     'aliases': ['思维导图助手', '导图助手', '学习模型助手', '学习助手', '学习模型', '学习方法', '思维导图'],
     'keywords': ['费曼', '学习', '导图']},
    {'name': '阅读助手', 'path': '/kb',
     'aliases': ['阅读助手', '知识库', '文档问答', '文档导图', '上传文档', '文档提问'],
     'keywords': ['文档', '引用', '原文', '知识']},
    {'name': '出题小工具', 'path': '/quiz',
     'aliases': ['出题', '出题小工具', '出题工具', '做练习', '练习题', '刷题',
                 '小测', '测验', '出卷子', '出题测验'],
     'keywords': ['题目', '单选', '多选', '填空', '判断', '知识点', '考试']},
    {'name': '任务看板', 'path': '/kanban',
     'aliases': ['任务看板', '看板', '任务板', '待办清单', '任务清单', '任务', 'todo'],
     'keywords': ['待办', '进行中', '已完成', '优先级', '截止', 'kanban']},
    {'name': '项目管理', 'path': '/pm',
     'aliases': ['项目管理', '项目工作台', '项目章程', 'WBS', '风险登记册', '风险矩阵', '项目管理工具'],
     'keywords': ['项目', '章程', 'wbs', '风险', '问题', '变更', '复盘', '经验教训', 'pmbok']},
    {'name': '提问训练场', 'path': '/question-gym',
     'aliases': ['提问训练场', '提问训练', '提问健身房', '问题树', '关键词扩展', '追问训练场',
                 '逻辑训练', '思维训练', '关键词训练', '逻辑训练场'],
     'keywords': ['提问', '问题', '追问', '思维', '关键词', '扩展', '训练', '逻辑']},
    {'name': '每日回顾助手', 'path': '/review-agent',
     'aliases': ['每日回顾助手', '每日回顾', '回顾助手', '回顾小助手', '每日回顾小助手'],
     'keywords': ['回顾', '笔记', '任务', '活动摘要', 'agent']},
    {'name': '每日笔记', 'path': '/notes',
     'aliases': ['每日笔记', '笔记', '日记', '记一笔', '每日记录', '随手记', '笔记分析', '笔记复盘'],
     'keywords': ['记录', '灵感', '图片', '标签', '分析', '复盘', 'notes']},
    {'name': 'QQ 邮箱', 'path': '/mail',
     'aliases': ['qq邮箱', 'qq 邮箱', '邮箱', '收邮件', '看邮件', '查邮件', '邮件', '收信'],
     'keywords': ['收件箱', '附件', '邮件', 'imap']},
    {'name': 'DeepTutor', 'path': 'https://tutor.jiangxinyu1688.com/chat', 'external': True,
     'aliases': ['deeptutor', '导师', '家教', '老师'],
     'keywords': ['答疑', '辅导']},
    {'name': '翻译助手', 'path': '/translator',
     'aliases': ['翻译', '中译英', '英译中', '英文', '英语翻译'],
     'keywords': ['英语', '单词']},
    {'name': 'OpenMic', 'path': 'https://openmic.jiangxinyu1688.com/', 'external': True,
     'aliases': ['openmic', '麦克风', '唱歌'],
     'keywords': ['音乐']},
    {'name': 'OCR 图片识别', 'path': '/ocr',
     'aliases': ['ocr', '图片识别', '识别文字', '提取文字', '识字'],
     'keywords': ['扫描', '截图']},
    {'name': '图片工坊', 'path': '/image-studio',
     'aliases': ['图片工坊', '压缩图片', '图片压缩', '裁剪图片', '九宫格切图', '切图',
                 '拼图', '九张拼图', '照片拼图', '九宫格拼图'],
     'keywords': ['kb', '压缩', '裁剪', '旋转', '切图', 'zip', '尺寸', '拼图', '照片']},
    {'name': 'AI 文生图', 'path': '/image-gen',
     'aliases': ['文生图', 'ai画图', 'ai绘图', '生成图片', '画一张图', '豆包生图',
                 'seedream', '即梦生图', '信息图', 'notion信息图', 'notion风格',
                 '漫画信息图', '手绘漫画', '漫画风'],
     'keywords': ['提示词', '出图', '绘图', '生成图', '信息图', 'notion', '漫画']},
    {'name': '视频制作', 'path': '/video-gen',
     'aliases': ['视频制作', '文生视频', 'ai视频', '生成视频', '做视频', 'seedance', '即梦视频',
                 '视频生成', '提示词导演台'],
     'keywords': ['视频', '提示词', '镜头', '时长', '480p', '720p', '画面比例']},
    {'name': '判断力教练', 'path': '/question-gym?tab=judge',
     'aliases': ['判断力', '判断', '教练'],
     'keywords': ['决策', '判断']},
    {'name': '贝叶斯日记', 'path': '/predict-diary',
     'aliases': ['贝叶斯', '日记', '预测日记'],
     'keywords': ['概率', '预测']},
    {'name': 'SDD 需求拆解器', 'path': '/sdd-decomposer',
     'aliases': ['sdd', '需求拆解', '需求拆解器'],
     'keywords': ['需求', '规格']},
    {'name': 'JSON 小工具', 'path': '/json-tool',
     'aliases': ['json', 'json工具', 'json小工具', 'json解析', 'json格式化', '格式化json',
                 'json压缩', 'json转义', 'json对比', '生成实体', 'json转xml', 'xml转json'],
     'keywords': ['json', '格式化', '压缩', '转义', 'unicode', 'xml', '实体', '对比']},
    {'name': 'MinerU 文档解析', 'path': '/mineru',
     'aliases': ['mineru', 'mineru文档解析', '文档解析', 'pdf解析', 'pdf转markdown',
                 '文档转markdown', '解析文档', '解析pdf'],
     'keywords': ['pdf', 'markdown', 'ocr', '扫描件', '公式', '表格', '文档']},
    {'name': '五问分析', 'path': '/five-why',
     'aliases': ['五问', '5why', '五个为什么', '根因', '五问分析法'],
     'keywords': ['为什么', '分析']},
    {'name': '苏格拉底提问', 'path': '/socratic',
     'aliases': ['苏格拉底', '苏格拉底提问', '反问'],
     'keywords': ['提问', '追问']},
    {'name': '第一性原理', 'path': '/first-principles',
     'aliases': ['第一性', '第一性原理', '拆零件', '从零算'],
     'keywords': ['原理', '拆解']},
    {'name': '提问三件套', 'path': '/ask-hub',
     'aliases': ['提问三件套', '三件套', '提问工具'],
     'keywords': ['五问', '苏格拉底', '第一性']},
    {'name': '写作选题', 'path': '/article?tab=ideas',
     'aliases': ['写作选题', '选题', '灵感'],
     'keywords': ['文章', '标题']},
    {'name': 'AI 文章写作', 'path': '/article',
     'aliases': ['文章写作', '写作', 'ai文章', '写文章', '生成文章', '带配图的文章', '公众号文章'],
     'keywords': ['大纲', '正文', '配图', '公众号', 'markdown', '排版']},
    {'name': '实时语音对话', 'path': '/voice-chat',
     'aliases': ['实时语音', '语音对话', '语音', '豆包', '打电话'],
     'keywords': ['说话', '对话']},
    {'name': 'OPC 资讯', 'path': '/opc',
     'aliases': ['opc', '开源', 'github', '趋势', '资讯'],
     'keywords': ['项目', '开源项目']},
    {'name': '读书落地', 'path': '/reading-practice',
     'aliases': ['读书', '阅读', '看书', '读书落地'],
     'keywords': ['书', '拆书']},
    {'name': '库博学习圈', 'path': '/kolb',
     'aliases': ['库博', '学习圈', 'kolb', '库博学习圈'],
     'keywords': ['经验', '反思']},
    {'name': '黄金圈思维', 'path': '/golden-circle',
     'aliases': ['黄金圈', '黄金圈思维', '黄金圈法则', '我的why', '我的为什么', '为什么怎么做做什么'],
     'keywords': ['why', 'how', 'what', '信念', '使命', '个人方向']},
    {'name': '目标拆解器', 'path': '/goal-split',
     'aliases': ['目标拆解', '目标', '拆目标', '目标拆解器'],
     'keywords': ['计划', '里程碑']},
    {'name': '专注台', 'path': '/focus',
     'aliases': ['专注台', '专注', '番茄钟', '番茄', '计时器', '学习计时', '25分钟'],
     'keywords': ['番茄', '专注', '计时', '打断']},
    {'name': '记录总览', 'path': '/overview',
     'aliases': ['总览', '记录总览', '历史记录', '记录'],
     'keywords': ['汇总']},
    {'name': '数据浏览', 'path': '/db',
     'aliases': ['数据浏览', '数据库', 'db', '数据'],
     'keywords': ['表', 'sqlite']},
    {'name': '脚本库', 'path': '/script-library',
     'aliases': ['脚本库', '脚本'],
     'keywords': ['代码']},
    {'name': '网站收集', 'path': '/site-collect',
     'aliases': ['网站收集', '网站', '收藏网站'],
     'keywords': ['书签', '网址']},
    {'name': '提示词库', 'path': '/prompt-library',
     'aliases': ['提示词库', '提示词', '提示词收藏', 'prompt库', 'prompt'],
     'keywords': ['模板', '槽位', '试跑', '拆解']},
    {'name': 'Substack 订阅', 'path': '/substack',
     'aliases': ['substack', 'substack订阅', 'substack阅读', '订阅专栏', '专栏订阅'],
     'keywords': ['专栏', 'newsletter', '订阅', '英文文章']},
    {'name': '我的地点', 'path': '/trip',
     'aliases': ['我的地点', '常用地点', '地点收藏', '收藏地点', '地图'],
     'keywords': ['地点', '地址', '家', '公司', '地图', '高德']},
    {'name': '工具箱首页', 'path': '/',
     'aliases': ['首页', '主页', '工具箱', '返回首页', '回首页'],
     'keywords': ['home']},
]

FILLERS = ['请帮我', '帮我', '麻烦', '请', '跳转到', '跳到', '打开', '进入', '我要', '我想',
           '看一下', '看看', '一下', '那个', '这个']
_PUNCT = re.compile(r'[\s，。！？、,.!?;；:："“”‘’（）()【】\[\]《》<>]+')


def _norm(text: str) -> str:
    s = _PUNCT.sub('', str(text or '').strip().lower())
    for f in FILLERS:
        s = s.replace(f, '')
    return s.strip()


def _score(text: str, tool: dict) -> int:
    if not text:
        return 0
    best = 0
    for alias in [tool['name']] + list(tool.get('aliases') or []):
        a = _norm(alias)
        if not a:
            continue
        if text == a:
            return 100
        if a in text:
            best = max(best, 85)
        elif text in a and len(text) >= 2:
            best = max(best, 75)
        else:
            best = max(best, int(difflib.SequenceMatcher(None, text, a).ratio() * 70))
    for kw in tool.get('keywords') or []:
        k = _norm(kw)
        if k and k in text:
            best = max(best, 60)
    return best


def match(text: str) -> dict:
    raw = str(text or '').strip()
    t = _norm(raw)
    if not t:
        return {'ok': False, 'msg': '没听清，再说一次？'}
    scored = []
    for tool in TOOLS:
        s = _score(t, tool)
        if s > 0:
            scored.append({'name': tool['name'], 'path': tool['path'],
                           'score': s, 'external': bool(tool.get('external'))})
    scored.sort(key=lambda x: x['score'], reverse=True)
    best = scored[0] if scored else None
    second = scored[1] if len(scored) > 1 else None
    if not best or best['score'] < 50:
        return {'ok': True, 'text': raw, 'normalized': t, 'action': 'none',
                'candidates': [], 'msg': '没找到对应的工具'}
    # 高分，或明显领先第二名 -> 直接打开；否则让用户选
    if best['score'] >= 80 or (best['score'] >= 60 and second and best['score'] - second['score'] >= 15):
        return {'ok': True, 'text': raw, 'normalized': t, 'action': 'open',
                'name': best['name'], 'path': best['path'], 'external': best['external'],
                'score': best['score'], 'candidates': []}
    cands = [x for x in scored if x['score'] >= 45][:3]
    return {'ok': True, 'text': raw, 'normalized': t, 'action': 'choose',
            'candidates': cands or scored[:1], 'msg': '你是指哪个？'}


@router.post('/api/voice-nav')
async def voice_nav(request: Request):
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    text = payload.get('text') if isinstance(payload, dict) else ''
    return JSONResponse(match(str(text or '')[:200]))
