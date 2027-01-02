# -*- coding: utf-8 -*-
# 记录总览（页面在 /overview）
# ------------------------------------------------------------
# 各工具的历史记录本来就都落在 history 表里，用 tool 字段区分，
# 但分散在各自的页面右侧，跨工具看不见。这一页把它们汇到一处：
# 按时间倒序摊开、能按工具筛、能搜关键词、能只看「还没收尾」的。
#
# 定位是「只读汇总」——不新增任何记录入口，写数据仍然是各工具自己的事。
# 也正因为如此，这一页不会变成第二个记录坟场：它不鼓励你多写，只帮你回看。
#
#   GET /overview            页面
#   GET /overview/api/items  汇总数据（每条带状态和展开细节）
from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse

from . import storage

router = APIRouter()
_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE = _BASE_DIR / 'templates' / 'overview.html'

ITEM_MAX = 300          # 一次最多汇总多少条

# 表里出现的 tool 值必须在这里，不在的直接跳过（宁可少显示，也不要显示成空白卡片）。
# 注意几个工具的历史命名不统一：five_why / socratic 是下划线，其余是短横线。
# deep=True 表示这个工具的页面认 `?r=<记录 id>`，能从这一页直接跳到那一条。
# 将来哪个工具真的没有可回看的记录，把它标成 False，就不要「直接打开这一条」了，免得点了没反应。
TOOL_META = {
    'judgement-trainer': {'name': '判断力教练', 'ico': '🎯', 'href': '/question-gym?tab=judge', 'deep': True},
    # five_why 和 socratic 已经并到一页了（/ask-hub），但库里始终是两个 tool 名，各存各的。
    # 所以这里保持两条、分开筛；href 指到合并页并把 tab 带上，点进去正好落在那一页。
    'five_why': {'name': '5Why 分析法', 'ico': '🔎', 'href': '/ask-hub?tab=why', 'deep': True},
    'socratic': {'name': '苏格拉底提问', 'ico': '💬', 'href': '/ask-hub?tab=soc', 'deep': True},
    'study-assistant': {'name': '思维导图助手', 'ico': '🧠', 'href': '/study-assistant', 'deep': True},
    'study-map': {'name': '学习导图', 'ico': '🧭', 'href': '/study-assistant?tab=maps', 'deep': True},
    'reading-practice': {'name': '读书落地', 'ico': '📖', 'href': '/reading-practice', 'deep': True},
    'kolb': {'name': '库博学习圈', 'ico': '🔄', 'href': '/kolb', 'deep': True},
    'ai-chart': {'name': 'AI 生成图表', 'ico': '📊', 'href': '/ai-chart', 'deep': True},
    'script-library': {'name': '脚本库', 'ico': '📜', 'href': '/script-library', 'deep': True},
    'goal-split': {'name': '目标拆解器', 'ico': '🎯', 'href': '/goal-split', 'deep': True},
    'focus': {'name': '专注台', 'ico': '🍅', 'href': '/focus', 'deep': False},
    'site-collect': {'name': '网站收集', 'ico': '🔖', 'href': '/site-collect', 'deep': True},
    'prompt-library': {'name': '提示词库', 'ico': '📝', 'href': '/prompt-library', 'deep': True},
    'substack-post': {'name': 'Substack 订阅', 'ico': '📰', 'href': '/substack', 'deep': True},
    'first_principles': {'name': '第一性原理', 'ico': '🧩', 'href': '/ask-hub?tab=fp', 'deep': True},
    'web-search': {'name': '联网搜索 · 聊天模式', 'ico': '🌐', 'href': '/web-search', 'deep': True},
    'web-search-work': {'name': '联网搜索 · 工作模式', 'ico': '🧭', 'href': '/web-search', 'deep': False},
    'flow': {'name': '语音工作流', 'ico': '🪄', 'href': '/flow', 'deep': False},
    'image-gen': {'name': 'AI 文生图', 'ico': '🎨', 'href': '/image-gen', 'deep': False},
    'video-gen': {'name': '视频制作', 'ico': '🎥', 'href': '/video-gen', 'deep': False},
    # /trip 现在只展示我的地点，旧行程记录仍可汇总，但没有可回看的单条页面。
    'trip': {'name': '出行攻略（旧）', 'ico': '🗺️', 'href': '/trip', 'deep': False},
    '3d-lab': {'name': '3D 小作品实验室', 'ico': '🧊', 'href': '/3d-lab', 'deep': False},
    'article': {'name': 'AI 文章写作', 'ico': '📝', 'href': '/article', 'deep': False},
    'video-tools': {'name': '视频小工具', 'ico': '🎬', 'href': '/video-gen?tab=tools', 'deep': False},
    'content-lab': {'name': '内容实验室', 'ico': '🧭', 'href': '/content-lab', 'deep': False},
    'animation': {'name': '动画制作', 'ico': '🎞️', 'href': '/video-gen?tab=animation', 'deep': True},
    'watch-judge': {'name': '观看判断', 'ico': '🧐', 'href': '/content-lab?tab=watch', 'deep': True},
    'video-download': {'name': '视频下载', 'ico': '⬇️', 'href': '/video-download', 'deep': False},
    'quiz': {'name': '出题小工具', 'ico': '📋', 'href': '/quiz', 'deep': False},
    'kanban': {'name': '任务看板', 'ico': '📌', 'href': '/kanban', 'deep': False},
    'writing-ideas': {'name': '写作选题', 'ico': '💡', 'href': '/article?tab=ideas', 'deep': False},
    'golden_circle': {'name': '黄金圈思维', 'ico': '🟡', 'href': '/golden-circle', 'deep': True},
}

_FALLBACK = (
    '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
    '<body style="background:#0a0f1e;color:#e8edf7;font-family:system-ui">'
    '<h2>记录总览</h2><p>页面模板缺失：templates/overview.html</p></body></html>')


def _user(request: Request) -> str:
    """LoginGate 中间件把登录用户名写在这里；没登录根本走不到路由。"""
    return getattr(request.state, 'user', '') or ''


def _text(value, limit: int = 160) -> str:
    return re.sub(r'\s+', ' ', str(value or '')).strip()[:limit]


def _count(value) -> int:
    return len(value) if isinstance(value, list) else 0


def _tree_walk(nodes):
    """按文档顺序遍历 study-map 的嵌套节点，容忍脏数据。"""
    if not isinstance(nodes, list):
        return
    for item in nodes:
        if not isinstance(item, dict):
            continue
        yield item
        for child in _tree_walk(item.get('children')):
            yield child


def _tree_count(nodes) -> int:
    return sum(1 for _ in _tree_walk(nodes))


def _tree_first_text(nodes) -> str:
    for item in _tree_walk(nodes):
        text = _text(item.get('text'), 160)
        if text:
            return text
    return ''


def _excerpt(tool: str, payload: dict) -> str:
    """每个工具「当时记的那句核心内容」存在不同字段里，这里统一取出来。"""
    if tool == 'judgement-trainer':
        return _text(payload.get('text'))
    if tool == 'five_why':
        return _text(payload.get('problem'))
    if tool == 'socratic':
        return _text(payload.get('ask'))
    if tool == 'study-assistant':
        return _text(payload.get('summary')) or _text(payload.get('topic'))
    if tool == 'study-map':
        return _tree_first_text(payload.get('nodes'))
    if tool == 'reading-practice':
        book = _text(payload.get('book'), 40)
        point = _text(payload.get('point'), 120)
        if book and point:
            return book + '：' + point
        return point or book
    if tool == 'kolb':
        answer = payload.get('a') if isinstance(payload.get('a'), dict) else {}
        return _text(answer.get('ac')) or _text(answer.get('ce')) or _text(payload.get('title'))
    if tool == 'ai-chart':
        return _text(payload.get('prompt'))
    if tool == 'script-library':
        return _text(payload.get('desc')) or _text(payload.get('cmd'))
    if tool == 'goal-split':
        return _text(payload.get('statement')) or _text(payload.get('raw'))
    if tool == 'focus':
        return _text(payload.get('task')) or _text(payload.get('intent'))
    if tool == 'site-collect':
        return _text(payload.get('why')) or _text(payload.get('url'))
    if tool == 'prompt-library':
        return _text(payload.get('summary')) or _text(payload.get('body'))
    if tool == 'substack-post':
        return _text(payload.get('subtitle')) or _text(payload.get('preview')) or _text(payload.get('pub_name'))
    if tool == 'trip':
        req = payload.get('request') if isinstance(payload.get('request'), dict) else {}
        if req.get('origin') or req.get('destination'):
            return _text('%s → %s' % (req.get('origin') or '起点',
                                      req.get('destination') or '目的地'))
        digest = payload.get('digest') if isinstance(payload.get('digest'), dict) else {}
        return _text(digest.get('summary'))
    if tool == 'first_principles':
        return _text(payload.get('goal'))
    if tool in ('web-search', 'web-search-work'):
        return _text(payload.get('query')) or _text(payload.get('answer'))
    if tool == 'flow':
        return _text(payload.get('text')) or _text(payload.get('sceneName'))
    if tool == 'image-gen':
        return _text(payload.get('prompt'))
    if tool == 'video-gen':
        return _text(payload.get('prompt'))
    if tool == '3d-lab':
        model = {'tray': '桌面收纳盒', 'stand': '手机支架', 'hook': '洞洞板挂钩',
                 'custom': '自由绘制'}.get(
            payload.get('model'), '3D 参数方案')
        params = payload.get('params') if isinstance(payload.get('params'), dict) else {}
        if payload.get('model') == 'custom':
            return model + '：%s 个轮廓点，%s 个圆孔' % (
                len(params.get('outline') or []), len(params.get('holes') or []))
        size = ' × '.join(str(params.get(k)) for k in ('width', 'depth', 'height') if params.get(k))
        return model + (('：' + size + ' mm') if size else '')
    if tool == 'article':
        return _text(payload.get('title')) or _text(payload.get('summary')) \
            or _text(payload.get('topic'))
    if tool == 'writing-ideas':
        return _text(payload.get('seed')) or _text(payload.get('trigger')) \
            or _text(payload.get('audience'))
    if tool == 'video-tools':
        return ((_text(payload.get('uploadName'), 60) or '视频') + ' · ' +
                (_text(payload.get('kindLabel'), 20) or '视频处理'))
    if tool == 'watch-judge':
        return _text(payload.get('summary')) or _text(payload.get('verdictLabel'))
    if tool == 'content-lab':
        return _text(payload.get('title')) or _text(payload.get('verdict'))
    if tool == 'quiz':
        return _text(payload.get('topic')) or _text(payload.get('title'))
    if tool == 'kanban':
        return _text(payload.get('note')) or {
            'todo': '待办', 'doing': '进行中', 'done': '已完成',
        }.get(payload.get('status'), '任务')
    if tool == 'golden_circle':
        return _text(payload.get('why')) or _text(payload.get('subject'))
    return ''


def _status(tool: str, payload: dict) -> dict:
    """这个工具自己认不认「收尾」这件事，只有认的工具才参与「没收尾」筛选。

    tracked=False 表示该工具没有闭环概念（比如 AI 图表出了图就算完），
    这类记录不会污染「没收尾」这个数字。
    """
    if tool == 'judgement-trainer':
        if payload.get('outcome'):
            return {'tracked': True, 'open': False, 'label': '已对答案'}
        due = _text(payload.get('due'), 20)
        return {'tracked': True, 'open': True,
                'label': ('等 ' + due + ' 对答案') if due else '还没对答案'}
    if tool == 'five_why':
        if payload.get('finished'):
            return {'tracked': True, 'open': False, 'label': '已出报告'}
        level = payload.get('level')
        return {'tracked': True, 'open': True,
                'label': ('问到第 %s 层' % level) if level else '还没问完'}
    if tool == 'socratic':
        if payload.get('finished'):
            return {'tracked': True, 'open': False, 'label': '已收尾'}
        step = payload.get('step')
        return {'tracked': True, 'open': True,
                'label': ('走到第 %s 步' % step) if step else '还没走完'}
    if tool == 'kolb':
        if payload.get('finished'):
            return {'tracked': True, 'open': False, 'label': '已走完一圈'}
        return {'tracked': True, 'open': True,
                'label': '走到第 %s 段' % (payload.get('stage') or 1)}
    if tool == 'goal-split':
        acts = payload.get('actions') if isinstance(payload.get('actions'), list) else []
        done = len([x for x in acts if isinstance(x, dict) and x.get('done')])
        if acts and done >= len(acts):
            return {'tracked': True, 'open': False, 'label': '动作已全部勾完'}
        if acts:
            return {'tracked': True, 'open': True, 'label': '还差 %s/%s 个动作' % (len(acts) - done, len(acts))}
        return {'tracked': True, 'open': True, 'label': '还没拆出动作'}
    if tool == 'first_principles':
        # 第 5 步就算收尾了；前四步都算还没走完
        step = payload.get('step') or 1
        try:
            step = int(step)
        except (TypeError, ValueError):
            step = 1
        if step >= 5:
            return {'tracked': True, 'open': False, 'label': '已收尾'}
        names = {2: '零件待拷问', 3: '拷问中', 4: '从零重算中'}
        return {'tracked': True, 'open': True,
                'label': names.get(step, '还没拆零件')}
    if tool == 'site-collect':
        # 收藏没有「收尾」这一说，不参与「没收尾」筛选，但状态标签照样显示
        label = {'new': '待看', 'using': '常用', 'archived': '归档'}.get(payload.get('state'), '')
        return {'tracked': False, 'open': False, 'label': label}
    if tool == 'prompt-library':
        # 提示词收藏没有「收尾」这一说，不参与「没收尾」筛选
        bits = []
        if payload.get('used_n'):
            bits.append('用过 %s 次' % payload.get('used_n'))
        if payload.get('rating'):
            bits.append('★ %s' % payload.get('rating'))
        return {'tracked': False, 'open': False, 'label': ' · '.join(bits) or '还没用过'}
    if tool == 'substack-post':
        # 订阅文章也没有「收尾」这一说，不参与「没收尾」筛选
        bits = ['已读' if payload.get('read') else '未读']
        if payload.get('starred'):
            bits.append('★')
        if payload.get('paid'):
            bits.append('付费')
        elif payload.get('kb_doc_id'):
            bits.append('已存知识库')
        return {'tracked': False, 'open': False, 'label': ' · '.join(bits)}
    if tool == 'web-search':
        return {'tracked': False, 'open': False,
                'label': '%s 个来源' % _count(payload.get('sources'))}
    if tool == 'web-search-work':
        names = {'done': '已完成', 'error': '出错', 'stopped': '已停止'}
        label = names.get(str(payload.get('status') or ''), '工作模式')
        steps = payload.get('steps') if isinstance(payload.get('steps'), list) else []
        bits = [label]
        if steps:
            bits.append('%d 步' % len(steps))
        bits.append('%d 个来源' % _count(payload.get('sources')))
        return {'tracked': False, 'open': False, 'label': ' · '.join(bits)}
    if tool == 'image-gen':
        files = payload.get('files') if isinstance(payload.get('files'), list) else []
        label = '%s 张图' % len(files)
        if payload.get('error'):
            label += ' · 有失败'
        return {'tracked': False, 'open': False, 'label': label}
    if tool == 'video-gen':
        label = '%s · %s 秒' % (payload.get('resolution') or '480p',
                                payload.get('duration') or 0)
        try:
            size = int(payload.get('fileSize') or 0)
        except (TypeError, ValueError):
            size = 0
        if size > 0:
            label += ' · %.1f MB' % (size / 1048576.0)
        return {'tracked': False, 'open': False, 'label': label}
    if tool == 'focus':
        minutes = payload.get('actual_min') if payload.get('actual_min') not in (None, '') else 0
        if payload.get('status') == 'abandoned':
            return {'tracked': False, 'open': False, 'label': '中断 · %s 分钟' % minutes}
        return {'tracked': False, 'open': False, 'label': '完成 · %s 分钟' % minutes}
    if tool == 'article':
        label = '%s 字 · %s 张图' % (payload.get('bodyChars') or 0,
                                     payload.get('images') or 0)
        if payload.get('warning'):
            label += ' · 配图有缺失'
        return {'tracked': False, 'open': False, 'label': label}
    if tool == 'writing-ideas':
        count = payload.get('count')
        if not count:
            count = _count(payload.get('ideas'))
        return {'tracked': False, 'open': False, 'label': '%s 个选题' % count}
    if tool == 'video-tools':
        outputs = payload.get('outputs') if isinstance(payload.get('outputs'), list) else []
        label = '%s 个产物' % len(outputs)
        try:
            size = int(payload.get('outputSize') or 0)
        except (TypeError, ValueError):
            size = 0
        if size > 0:
            label += ' · %.1f MB' % (size / 1048576.0)
        return {'tracked': False, 'open': False, 'label': label}
    if tool == 'watch-judge':
        align = payload.get('alignment') if isinstance(payload.get('alignment'), dict) else {}
        label = _text(align.get('label'), 20) or (
            '%s → %s' % (payload.get('userVerdictLabel') or '未判断',
                         payload.get('verdictLabel') or '—'))
        return {'tracked': False, 'open': False, 'label': label}
    if tool == 'content-lab':
        status = payload.get('status') or 'idea'
        label = {'idea': '灵感', 'researching': '调研中', 'writing': '写作中',
                 'published': '已发布', 'archived': '已归档'}.get(status, '灵感')
        return {'tracked': status not in ('published', 'archived'),
                'open': status not in ('published', 'archived'), 'label': label}
    if tool == 'quiz':
        questions = payload.get('questions') if isinstance(payload.get('questions'), list) else []
        attempts = payload.get('attempts') if isinstance(payload.get('attempts'), list) else []
        label = '%s 题' % len(questions)
        last = attempts[-1] if attempts else {}
        score = last.get('score') if isinstance(last, dict) else {}
        if isinstance(score, dict) and score.get('total'):
            label += ' · 最近 %s/%s' % (score.get('correct'), score.get('total'))
        else:
            label += ' · 还没作答'
        return {'tracked': False, 'open': False, 'label': label}
    if tool == 'kanban':
        status = payload.get('status')
        return {'tracked': True, 'open': status != 'done',
                'label': {'todo': '待办', 'doing': '进行中', 'done': '已完成'}.get(status, '待办')}
    if tool == 'study-map':
        return {'tracked': False, 'open': False,
                'label': '%s 个节点' % _tree_count(payload.get('nodes'))}
    if tool == 'golden_circle':
        hows = payload.get('hows') if isinstance(payload.get('hows'), list) else []
        whats = payload.get('whats') if isinstance(payload.get('whats'), list) else []
        if hows or whats:
            return {'tracked': False, 'open': False,
                    'label': '%d 条 How · %d 条 What' % (len(hows), len(whats))}
        if _text(payload.get('why')):
            return {'tracked': False, 'open': False, 'label': 'Why 已写'}
        return {'tracked': False, 'open': False, 'label': '还没写 Why'}
    return {'tracked': False, 'open': False, 'label': ''}


def _detail(tool: str, payload: dict) -> list:
    """展开时显示的几行关键信息 —— 不用点回原工具就能想起当时记了什么。"""
    out = []

    def add(label, value, limit=200):
        text = _text(value, limit)
        if text:
            out.append(label + '：' + text)

    if tool == 'judgement-trainer':
        add('当时的打算', payload.get('lean'))
        if payload.get('conf') not in (None, ''):
            add('把握', '%s%%' % payload.get('conf'))
        add('到期', payload.get('due'), 20)
        if payload.get('outcome'):
            add('结果', '发生了' if payload.get('outcome') == 'yes' else '没发生')
        add('回访备注', payload.get('note'))
    elif tool == 'five_why':
        add('阶段', payload.get('stage'), 20)
        add('已问层数', payload.get('level'), 8)
        roots = [n for n in (payload.get('chain') or [])
                 if isinstance(n, dict) and n.get('root')]
        if roots:
            add('根因', roots[0].get('text') or roots[0].get('name'))
            add('根因个数', len(roots), 8)
        add('是否出报告', '是' if payload.get('finished') else '否', 8)
    elif tool == 'socratic':
        add('已走步数', payload.get('step'), 8)
        add('对话轮数', _count(payload.get('turns')), 8)
        add('是否收尾', '是' if payload.get('finished') else '否', 8)
    elif tool == 'golden_circle':
        themes = [t for t in (payload.get('themes') or [])
                  if isinstance(t, dict) and _text(t.get('name'))]
        if themes:
            add('主题', '、'.join(_text(t.get('name'), 30) for t in themes), 160)
        hows = [h for h in (payload.get('hows') or [])
                if isinstance(h, dict) and _text(h.get('text'))]
        if hows:
            add('How', ' / '.join(_text(h.get('text'), 40) for h in hows), 200)
        whats = [w for w in (payload.get('whats') or [])
                 if isinstance(w, dict) and _text(w.get('text'))]
        if whats:
            add('What', ' / '.join(_text(w.get('text'), 40) for w in whats), 200)
        stories = [s for s in (payload.get('stories') or [])
                   if isinstance(s, dict) and _text(s.get('text'))]
        if stories:
            add('经历故事', '%d 段' % len(stories), 8)
    elif tool == 'goal-split':
        add('目标', payload.get('statement') or payload.get('raw'))
        add('截止', payload.get('deadline'), 20)
        ms = payload.get('milestones') if isinstance(payload.get('milestones'), list) else []
        acts = payload.get('actions') if isinstance(payload.get('actions'), list) else []
        if ms:
            add('里程碑', '%s 站' % len(ms), 8)
        if acts:
            done = len([x for x in acts if isinstance(x, dict) and x.get('done')])
            add('动作进度', '%s/%s' % (done, len(acts)), 8)
    elif tool == 'trip':
        req = payload.get('request') if isinstance(payload.get('request'), dict) else {}
        add('路线', '%s → %s' % (req.get('origin') or '起点',
                                  req.get('destination') or '目的地'))
        add('日期', req.get('date'), 20)
        if req.get('start_time'):
            add('出发', '%s · %s' % (req.get('start_time'),
                                     '一天' if req.get('duration') == 'full' else '半天'), 30)
        plan = payload.get('plan') if isinstance(payload.get('plan'), dict) else {}
        items = plan.get('items') if isinstance(plan.get('items'), list) else []
        if items:
            add('站点', '、'.join(
                _text((item.get('poi') or {}).get('name'), 24)
                for item in items[:6] if isinstance(item, dict)), 160)
        add('安排', plan.get('summary'))
    elif tool == 'site-collect':
        add('网址', payload.get('url'), 120)
        add('分类', {'tool': '工具', 'learn': '学习·教程', 'doc': '文档', 'design': '设计·灵感', 'ai': 'AI', 'data': '数据', 'media': '影音', 'other': '其他'}.get(payload.get('cat')), 20)
        add('为什么收', payload.get('why'))
        analysis = payload.get('analysis') if isinstance(payload.get('analysis'), dict) else {}
        if analysis:
            add('AI 结论', analysis.get('summary'))
            if analysis.get('score') not in (None, ''):
                add('AI 分数', analysis.get('score'), 8)
            add('AI 依据', analysis.get('basis'), 60)
        add('备注', payload.get('note'))
    elif tool == 'prompt-library':
        add('分类', {'writing': '写作', 'learning': '学习', 'work': '工作', 'analysis': '分析',
                     'code': '编程', 'media': '图像视频', 'life': '生活', 'other': '其他'}.get(payload.get('cat')), 20)
        add('一句话总结', payload.get('summary'))
        add('好在哪', payload.get('why'))
        add('正文', payload.get('body'))
        add('我的批注', payload.get('note'))
    elif tool == 'substack-post':
        add('专栏', payload.get('pub_name'), 60)
        add('作者', payload.get('author'), 60)
        add('日期', payload.get('date'), 20)
        add('标题', payload.get('title'), 120)
        add('摘要', payload.get('subtitle') or payload.get('preview'))
        ai = payload.get('ai') if isinstance(payload.get('ai'), dict) else {}
        if ai.get('one_line'):
            add('AI 一句话', ai.get('one_line'))
        add('原文', payload.get('url'), 160)
    elif tool == 'study-assistant':
        add('主题', payload.get('topic'))
        add('现在会的', payload.get('level'))
        add('卡在', payload.get('blocker'))
        maps = _count(payload.get('maps'))
        if maps:
            add('思维导图', '%s 张' % maps, 8)
        steps = payload.get('checklist') or []
        if steps:
            done = payload.get('done') or []
            finished = len([x for x in done if x])
            add('清单', '共 %s 步，已完成 %s 步' % (len(steps), finished))
    elif tool == 'study-map':
        add('节点数', '%s 个' % _tree_count(payload.get('nodes')), 8)
        add('最近修改', payload.get('updatedAt'), 20)
        add('第一个节点', _tree_first_text(payload.get('nodes')))
    elif tool == 'reading-practice':
        add('书', payload.get('book'), 60)
        add('作者', payload.get('author'), 40)
        add('任务', payload.get('point'))
        add('适用场合', payload.get('scene'))
        steps = payload.get('steps') or []
        if steps:
            add('三步', ' / '.join(_text(x, 60) for x in steps if _text(x, 60)))
        add('算做到的标准', payload.get('done'))
    elif tool == 'kolb':
        answer = payload.get('a') if isinstance(payload.get('a'), dict) else {}
        add('场景', {'work': '工作决策', 'life': '人际', 'learn': '学习'}.get(payload.get('domain')), 20)
        add('具体经验', answer.get('ce'))
        add('经验原则', answer.get('ac'))
        add('什么时候不成立', answer.get('ac_edge'))
        add('下次实验', answer.get('ae_trigger'), 120)
        add('要做的事', answer.get('ae_action'), 120)
        add('验证日期', answer.get('ae_due'), 20)
    elif tool == 'first_principles':
        items = payload.get('items') if isinstance(payload.get('items'), list) else []
        add('到第几步', payload.get('step'), 8)
        if items:
            add('零件数', '%s 条' % len(items), 8)
            hard = [x for x in items if isinstance(x, dict) and x.get('kind') in ('fact', 'price')]
            add('其中硬约束', '%s 条' % len(hard), 8)
        add('从零重算下限', payload.get('floor'), 60)
        if payload.get('diff'):
            add('差额', payload.get('diff'), 60)
    elif tool == 'ai-chart':
        add('提示词', payload.get('prompt'))
        data = payload.get('data')
        if isinstance(data, dict):
            add('图表标题', data.get('title'), 60)
            rows = data.get('rows')
            add('数据行数', _count(rows) or None, 8)
    elif tool == '3d-lab':
        names = {'tray': '桌面收纳盒', 'stand': '手机支架', 'hook': '洞洞板挂钩', 'custom': '自由绘制'}
        add('模板', names.get(payload.get('model'), payload.get('model')), 30)
        params = payload.get('params') if isinstance(payload.get('params'), dict) else {}
        for key, label in (
            ('width', '宽度'), ('depth', '深度'), ('height', '高度'),
            ('wall', '壁厚'), ('cols', '列数'), ('rows', '行数'),
            ('angle', '后仰角'), ('reach', '伸出'), ('plateHeight', '底板高度'),
        ):
            if params.get(key) is not None:
                add(label, params.get(key), 20)
    elif tool == 'web-search':
        add('问题', payload.get('query'))
        add('模式', '聊天模式 · ' + ('深度' if payload.get('mode') == 'deep' else '快速'), 16)
        add('资料范围', payload.get('knowledge_label') or '综合网络', 20)
        add('来源', _count(payload.get('sources')), 8)
        add('附件', _count(payload.get('attachments')), 8)
        add('继续追问', _count(payload.get('followups')), 8)
    elif tool == 'web-search-work':
        add('问题', payload.get('query'))
        add('模式', '工作模式', 8)
        names = {'done': '已完成', 'error': '出错', 'stopped': '已停止'}
        add('状态', names.get(str(payload.get('status') or ''), payload.get('status')), 12)
        steps = payload.get('steps') if isinstance(payload.get('steps'), list) else []
        if steps:
            parts = []
            for step in steps[:12]:
                if not isinstance(step, dict):
                    continue
                lab = _text(step.get('label') or step.get('name'), 20)
                sm = _text(step.get('summary'), 40)
                parts.append(lab + ('：' + sm if sm else ''))
            add('执行步骤', ' / '.join(parts), 400)
        add('来源', _count(payload.get('sources')), 8)
        add('回答', payload.get('answer'))
        add('回答', payload.get('answer'))
    elif tool == 'focus':
        add('任务', payload.get('task'))
        add('要拿到的产出', payload.get('intent'))
        add('状态', '中断' if payload.get('status') == 'abandoned' else '完成', 8)
        add('计划 / 实际', '%s / %s 分钟' % (
            payload.get('planned_min') or 0, payload.get('actual_min') or 0), 20)
        add('来源目标', payload.get('source_title'), 80)
        interruptions = payload.get('interruptions') if isinstance(payload.get('interruptions'), list) else []
        if interruptions:
            add('打断', '%s 次：%s' % (len(interruptions), ' / '.join(
                _text(x.get('text'), 30) for x in interruptions[:4] if isinstance(x, dict))), 160)
        add('实际发生了什么', payload.get('note'))
        add('下一段第一件事', payload.get('next_step'))
        add('开始', payload.get('started_at'), 20)
        add('结束', payload.get('ended_at'), 20)
    elif tool == 'image-gen':
        add('提示词', payload.get('prompt'))
        add('不想出现', payload.get('negativePrompt'), 120)
        add('风格', payload.get('style'), 20)
        add('比例 / 清晰度', '%s / %s' % (
            payload.get('ratio') or '1:1',
            payload.get('resolution') or '2K'), 30)
        add('生成数量', _count(payload.get('files')), 8)
        add('模型', payload.get('model'), 60)
        add('部分失败', payload.get('error'), 120)
    elif tool == 'video-gen':
        add('提示词', payload.get('prompt'))
        add('比例 / 清晰度', '%s / %s' % (
            payload.get('ratio') or '16:9',
            payload.get('resolution') or '480p'), 30)
        add('时长', '%s 秒' % (payload.get('duration') or 0), 10)
        add('声音', '开' if payload.get('generateAudio') else '关', 6)
        add('水印', '开' if payload.get('watermark') else '关', 6)
        if payload.get('seed'):
            add('种子', payload.get('seed'), 20)
        add('模型', payload.get('model'), 60)
        add('文件大小', payload.get('fileSize'), 12)
    elif tool == 'article':
        add('标题', payload.get('title'), 80)
        add('题材', {'insight': '观点', 'tutorial': '教程', 'story': '故事',
                     'news': '资讯', 'science': '科普'}.get(payload.get('genre')),
            20)
        add('字数', payload.get('bodyChars'), 8)
        add('章节', payload.get('sections'), 8)
        add('配图', payload.get('images'), 8)
        add('提醒', payload.get('warning'), 160)
    elif tool == 'writing-ideas':
        add('线索', payload.get('seed'))
        add('写给谁', payload.get('audience'), 80)
        add('触发', payload.get('trigger'))
        add('出题方式', '内置配方' if payload.get('source') == 'recipe' else '模型')
        add('选题数', payload.get('count'), 8)
    elif tool == 'quiz':
        add('主题', payload.get('topic'))
        add('难度', {'basic': '基础', 'advanced': '进阶'}.get(payload.get('level')), 10)
        questions = payload.get('questions') if isinstance(payload.get('questions'), list) else []
        counts = {}
        for question in questions:
            if isinstance(question, dict):
                key = question.get('type')
                counts[key] = counts.get(key, 0) + 1
        labels = {'single': '单选', 'multiple': '多选', 'judge': '判断', 'blank': '填空'}
        add('题型', '、'.join('%s %s' % (labels.get(key, key), n)
                             for key, n in counts.items()), 60)
        add('题量', len(questions), 8)
        attempts = payload.get('attempts') if isinstance(payload.get('attempts'), list) else []
        if attempts:
            last = attempts[-1] if isinstance(attempts[-1], dict) else {}
            score = last.get('score') if isinstance(last.get('score'), dict) else {}
            if score.get('total'):
                add('最近成绩', '%s/%s（%s%%）' % (
                    score.get('correct'), score.get('total'), score.get('percent')), 20)
            add('作答次数', len(attempts), 8)
            add('最近作答', last.get('at'), 20)
        else:
            add('状态', '还没作答', 20)
    elif tool == 'kanban':
        add('状态', {'todo': '待办', 'doing': '进行中', 'done': '已完成'}.get(
            payload.get('status')), 8)
        add('优先级', {
            'p0': 'P0（紧急）', 'p1': 'P1（高）', 'p2': 'P2（中）', 'p3': 'P3（低）',
            'high': 'P1（高）', 'normal': 'P2（中）', 'low': 'P3（低）',
        }.get(payload.get('priority')), 8)
        add('难度', {
            'easy': '简单', 'medium': '中等', 'hard': '困难',
            '简单': '简单', '中等': '中等', '困难': '困难',
        }.get(payload.get('difficulty')), 8)
        add('截止', payload.get('due'), 20)
        add('备注', payload.get('note'))
        add('更新时间', payload.get('updatedAt'), 20)
    elif tool == 'video-tools':
        add('素材', payload.get('uploadName'), 60)
        add('操作', payload.get('kindLabel'), 20)
        params = payload.get('params') if isinstance(payload.get('params'), dict) else {}
        kind = payload.get('kind')
        if kind == 'clip':
            add('起止', '%s – %s 秒' % (params.get('start'), params.get('end')), 30)
            add('方式', '快速复制' if params.get('mode') == 'fast' else '精确重编码', 20)
        elif kind == 'gif':
            add('起点 / 时长', '%s / %s 秒' % (
                params.get('start'), params.get('duration')), 30)
            add('宽度 / 帧率', '%s px / %s fps' % (
                params.get('width'), params.get('fps')), 30)
        elif kind == 'audio':
            add('格式', str(params.get('format') or '').upper(), 10)
        elif kind == 'frames':
            times = params.get('times') if isinstance(params.get('times'), list) else []
            add('时间点', ', '.join(str(t) for t in times), 100)
        elif kind == 'contact':
            add('规模', params.get('grid'), 10)
        elif kind == 'compress':
            add('画质', {'small': '更小', 'balanced': '均衡',
                         'clear': '更清晰'}.get(params.get('quality')), 10)
            add('分辨率上限', '%sp' % params.get('cap'), 10)
        add('大小', payload.get('size'), 8)
        outputs = payload.get('outputs') if isinstance(payload.get('outputs'), list) else []
        add('产物', '、'.join(_text(x.get('name'), 40) for x in outputs
                              if isinstance(x, dict)), 200)
    elif tool == 'watch-judge':
        add('平台', payload.get('platformLabel'), 20)
        add('你的判断', '%s（把握 %s%%）' % (
            payload.get('userVerdictLabel') or '未判断',
            payload.get('confidence') or 0), 60)
        add('AI 判断', payload.get('verdictLabel'), 20)
        align = payload.get('alignment') if isinstance(payload.get('alignment'), dict) else {}
        add('一致度', align.get('label'), 20)
        add('摘要', payload.get('summary'), 300)
        scores = payload.get('scores') if isinstance(payload.get('scores'), list) else []
        add('四个维度', ' / '.join(
            '%s %s/5' % (_text(row.get('label'), 20), row.get('score'))
            for row in scores if isinstance(row, dict)), 200)
        add('看完带走', payload.get('takeaway'), 200)
        add('该核实', payload.get('verify'), 200)
        add('链接', payload.get('url'), 300)
    elif tool == 'content-lab':
        add('平台', payload.get('platformLabel'), 20)
        add('状态', {'idea': '灵感', 'researching': '调研中', 'writing': '写作中',
                     'published': '已发布', 'archived': '已归档'}.get(
            payload.get('status')), 10)
        add('拆解结论', payload.get('verdict'), 300)
        add('链接', payload.get('url'), 300)
        tags = payload.get('tags') if isinstance(payload.get('tags'), list) else []
        add('标签', '、'.join(str(tag) for tag in tags), 200)
    return out


def _item(row: dict):
    tool = str(row.get('tool') or '')
    meta = TOOL_META.get(tool)
    if not meta:
        return None
    payload = row.get('payload') if isinstance(row.get('payload'), dict) else {}
    excerpt = _excerpt(tool, payload)
    title = _text(row.get('title'), 80) or excerpt[:40] or '（没写标题）'
    status = _status(tool, payload)
    return {
        'id': row.get('id'),
        'tool': tool,
        'name': meta['name'],
        'ico': meta['ico'],
        'href': meta['href'],
        'deep': bool(meta.get('deep')),
        'title': title,
        'excerpt': excerpt,
        'created_at': str(row.get('created_at') or ''),
        'status': status['label'],
        'open': status['open'],
        'tracked': status['tracked'],
        'detail': _detail(tool, payload),
    }


@router.get('/overview/api/items')
def overview_items(request: Request) -> JSONResponse:
    try:
        rows = storage.list_records_all(_user(request), ITEM_MAX)
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'items': [], 'message': str(exc)}, status_code=503)
    items = [it for it in (_item(r) for r in rows) if it]
    counts = {}
    tracked = 0
    opened = 0
    for it in items:
        counts[it['tool']] = counts.get(it['tool'], 0) + 1
        if it['tracked']:
            tracked += 1
            if it['open']:
                opened += 1
    tools = [{'key': k, 'name': TOOL_META[k]['name'], 'ico': TOOL_META[k]['ico'], 'n': counts[k]}
             for k in TOOL_META if counts.get(k)]
    return JSONResponse({'ok': True, 'items': items, 'tools': tools, 'limit': ITEM_MAX,
                         'total': len(items), 'tracked': tracked, 'open': opened})


@router.get('/overview', response_class=HTMLResponse)
def overview_page() -> HTMLResponse:
    if _TEMPLATE.exists():
        html = _TEMPLATE.read_text(encoding='utf-8')
    else:
        html = _FALLBACK
    return HTMLResponse(html)
