# -*- coding: utf-8 -*-
"""动画制作：一段文字 -> 分镜 -> 配音时间轴 -> 浏览器动画预览/录制 -> MP4。

页面在 /animation。服务端做三件事：
  1. 用文本模型把一段话拆成分镜，模型不可用时用规则兜底；
  2. 用火山 TTS 逐镜配音，拼成一条音频并计算每镜的起止时间；
  3. 接收浏览器录好的 WebM/MP4，用 ffmpeg 转成 H.264/AAC 的 MP4。
项目存 history(tool='animation')，文件在 data/generated/animation/<user>/<job>/。
"""
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import time
import uuid
import wave
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import quote

import requests
from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse

from . import model_config
from . import storage
from . import video_tools as vt
from . import volc_tts

router = APIRouter()

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'animation.html'

TOOL = 'animation'
STYLES = {
    'kinetic': {'label': '动态文字', 'family': 'template'},
    'whiteboard': {'label': '白板讲解', 'family': 'template'},
    'icon': {'label': '图标解说', 'family': 'template'},
    'story': {'label': '场景故事', 'family': 'story'},
}
ASPECTS = {'16:9': (1920, 1080), '9:16': (1080, 1920)}

VOICE_FEMALE = 'zh_female_vv_uranus_bigtts'
VOICE_MALE = 'zh_male_liufei_uranus_bigtts'

TEXT_MIN = 10
TEXT_MAX = 3000
SCENES_MAX = 30
NARRATION_MAX = 240
CAPTION_MAX = 80
PROJECT_NARRATION_MAX = 3000
TTS_CHUNK = 380
SAMPLE_RATE = 24000
SCENE_GAP = 0.35
DURATION_DEFAULT = 30
DURATION_MIN = 15
DURATION_MAX = 180
DURATION_CHOICES = (30, 60, 90, 120)
CHARS_PER_SECOND = 4.2

ICONS = ('bulb', 'chart', 'rocket', 'target', 'clock', 'check', 'warn',
         'arrow', 'book', 'coin', 'chat', 'phone', 'laptop', 'coffee',
         'people', 'flag', 'gear', 'idea', 'key', 'gift', 'umbrella',
         'headphone', 'camera', 'plant', 'bag', 'trophy', 'heart', 'map')
KINDS = {
    'kinetic': ('title', 'point', 'quote', 'contrast', 'list', 'count',
                'timeline'),
    'whiteboard': ('title', 'draw', 'diagram', 'list', 'conclusion',
                   'compare'),
    'icon': ('title', 'icon', 'process', 'compare', 'stats'),
    'story': ('story',),
}
SETTINGS = ('room', 'office', 'street', 'park', 'cafe', 'school',
            'kitchen', 'library', 'restaurant', 'gym', 'subway', 'rooftop',
            'beach', 'stage', 'abstract')
OUTDOOR_SETTINGS = ('street', 'park', 'rooftop', 'beach', 'abstract')
CHARACTERS = ('hero', 'friend', 'mentor', 'child', 'elder', 'none')
COMPANIONS = ('none', 'friend', 'mentor', 'child', 'elder')
ACTIONS = ('idle', 'talk', 'point', 'think', 'walk', 'run', 'wave',
           'read', 'drink', 'shrug', 'present', 'celebrate')
MOODS = ('calm', 'happy', 'thoughtful', 'surprised', 'sad', 'excited',
         'worried', 'determined')
PROPS = ('none', 'phone', 'laptop', 'coffee', 'book', 'chart',
         'lightbulb', 'clock', 'key', 'gift', 'umbrella', 'headphone',
         'camera', 'plant', 'bag', 'trophy')
FRAMES = ('wide', 'medium', 'close')
LIGHTS = ('day', 'dusk', 'night')
WEATHERS = ('clear', 'rain', 'snow')
# 场景故事的人物立绘库（static/animation/avatars/<id>.png），前端人物选择用同一套 id。
DEFAULT_AVATAR = 'lin'
_AVATAR_RE = re.compile(r'^[a-z0-9_-]{1,24}$')

_EMPHASIS_WORDS = (
    '问题', '方法', '原因', '结果', '时间', '目标', '行动', '习惯',
    '情绪', '选择', '成本', '价值', '学习', '工作', '生活', '数据',
    '增长', '效率', '焦虑', '拖延', '手机', '专注', '计划', '恐惧',
    '反馈', '朋友', '家庭', '健康', '机会', '改变', '金钱', '关系',
)
_STORY_SETTING_WORDS = (
    ('office', ('办公室', '会议室', '老板', '职场', '加班')),
    ('room', ('房间', '卧室', '床', '家里', '屋子', '回家')),
    ('kitchen', ('厨房', '做饭', '早餐', '晚餐', '锅', '洗碗')),
    ('library', ('图书馆', '书架', '阅览', '自习')),
    ('restaurant', ('餐厅', '饭店', '面馆', '吃饭', '点菜', '餐桌')),
    ('gym', ('健身房', '运动', '跑步机', '哑铃', '锻炼')),
    ('subway', ('地铁', '车厢', '站台', '通勤')),
    ('rooftop', ('天台', '楼顶', '屋顶', '城市夜景')),
    ('beach', ('海边', '沙滩', '大海', '海浪')),
    ('stage', ('舞台', '演讲', '演出', '聚光灯', '话筒')),
    ('street', ('街道', '城市', '路上', '公交', '人群', '人群里')),
    ('park', ('公园', '树', '散步', '草地', '阳光')),
    ('cafe', ('咖啡', '咖啡店', '聊天', '朋友')),
    ('school', ('学校', '教室', '课', '老师', '同学', '考试')),
)
_STORY_PROP_WORDS = (
    ('phone', ('手机', '屏幕', '消息', '通知')),
    ('laptop', ('电脑', '键盘', '工作台')),
    ('coffee', ('咖啡', '杯子', '喝茶')),
    ('book', ('书', '阅读', '笔记')),
    ('chart', ('数据', '增长', '曲线', '报表')),
    ('lightbulb', ('想法', '创意', '灵感', '点子')),
    ('clock', ('时间', '时钟', '熬夜', '来不及')),
    ('key', ('钥匙', '门锁', '开门')),
    ('gift', ('礼物', '惊喜', '生日')),
    ('umbrella', ('雨伞', '撑伞', '下雨')),
    ('headphone', ('耳机', '音乐', '听歌')),
    ('camera', ('相机', '拍照', '照片')),
    ('plant', ('植物', '盆栽', '花')),
    ('bag', ('背包', '行李', '书包')),
    ('trophy', ('奖杯', '获奖', '冠军')),
)
_STORY_LIGHT_WORDS = (
    ('night', ('深夜', '夜里', '夜晚', '晚上', '凌晨', '睡觉', '熬夜')),
    ('dusk', ('黄昏', '傍晚', '日落', '夕阳', '天黑')),
)
_STORY_WEATHER_WORDS = (
    ('rain', ('下雨', '雨天', '淋雨', '雨里')),
    ('snow', ('下雪', '雪天', '雪花', '冬天')),
)
_STORY_COMPANION_WORDS = (
    ('child', ('孩子', '儿子', '女儿', '小朋友')),
    ('elder', ('老人', '爷爷', '奶奶', '父母', '爸爸', '妈妈')),
    ('mentor', ('老师', '导师', '教练', '前辈')),
    ('friend', ('朋友', '同事', '伙伴', '同学')),
)
_CTRL_RE = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]')
_JOB_RE = re.compile(r'^[0-9a-f]{32}$')
_LLM_SYSTEM = (
    '你是一位中文短视频分镜导演。你只输出一个 JSON 对象，不要 Markdown '
    '代码块，不要解释，不要前后缀。播报词会被直接送进语音合成，必须是'
    '自然口语；屏幕字幕要短。'
)


class AnimationError(RuntimeError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = str(message)
        self.status = int(status)


# ------------------------------------------------------------------
# 基础工具
# ------------------------------------------------------------------
def _user(request):
    return getattr(request.state, 'user', '') or ''


def _need_user(request):
    user = _user(request)
    if not user:
        raise AnimationError('请先登录', 401)
    return user


def _env_int(name, default, low, high):
    try:
        raw = (os.environ.get(name) or '').strip()
        value = int(raw) if raw else default
    except (TypeError, ValueError):
        value = default
    return max(low, min(high, value))


def _ttl_days():
    return _env_int('ANIMATION_TTL_DAYS', 14, 1, 365)


def _max_projects():
    return _env_int('ANIMATION_MAX_PROJECTS', 40, 1, 500)


def _max_bytes():
    return _env_int('ANIMATION_MAX_MB', 300, 10, 2000) * 1024 * 1024


def _duration_value(value):
    try:
        seconds = int(round(float(value)))
    except (TypeError, ValueError):
        return DURATION_DEFAULT
    return max(DURATION_MIN, min(DURATION_MAX, seconds))


def _duration_plan(seconds):
    """目标时长 -> 分镜数量区间与口播总字数预算。"""
    seconds = _duration_value(seconds)
    low = max(2, int(round(seconds / 7.0)))
    high = max(low + 2, min(SCENES_MAX, int(round(seconds / 4.2))))
    chars = int(round(seconds * CHARS_PER_SECOND))
    return low, high, chars


def _scene_cap(seconds):
    _, high, _ = _duration_plan(seconds)
    return min(SCENES_MAX, high + 3)


def _output_root():
    raw = (os.environ.get('ANIMATION_DIR') or '').strip()
    if raw:
        return Path(raw)
    return storage.db_path().parent / 'generated' / 'animation'


def _user_key(user):
    return hashlib.sha256((user or '').encode('utf-8')).hexdigest()[:16]


def _project_dir(user, job_id):
    if not _JOB_RE.match(str(job_id or '')):
        raise AnimationError('项目编号不合法', 404)
    return _output_root() / _user_key(user) / job_id


def _plain(value, limit):
    text = _CTRL_RE.sub('', str(value or ''))
    text = re.sub(r'```[a-zA-Z]*', '', text)
    text = text.replace('**', '').replace('__', '').replace('`', '')
    text = re.sub(r'(?m)^\s{0,3}#{1,6}\s*', '', text)
    text = re.sub(r'(?m)^\s*[-*+]\s+', '', text)
    text = re.sub(r'\s+', ' ', text).strip()
    return text[:limit]


def _source_text(value):
    text = _CTRL_RE.sub('', str(value or ''))
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    text = re.sub(r'[ \t]+', ' ', text)
    text = re.sub(r'\n{3,}', '\n\n', text).strip()
    return text[:TEXT_MAX + 200]


def _str_list(value, limit=6, each=40):
    if isinstance(value, str):
        value = re.split(r'[，,；;\n]', value)
    if not isinstance(value, (list, tuple)):
        return []
    out = []
    for item in value:
        text = _plain(item, each)
        if text and text not in out:
            out.append(text)
        if len(out) >= limit:
            break
    return out


def _pick(value, allowed, default):
    text = str(value or '').strip()
    return text if text in allowed else default


def _title_from_text(text):
    flat = _plain(text, 200)
    match = re.split(r'[。！？!?；;\n]', flat, 1)
    title = (match[0] if match else flat).strip(' ，,、：:')
    return title[:30] or '一段话动画'


def _clean_request(body):
    if not isinstance(body, dict):
        raise AnimationError('请求格式不正确')
    text = _source_text(body.get('text'))
    if len(_plain(text, TEXT_MAX + 1)) < TEXT_MIN:
        raise AnimationError('请至少输入 %d 个字' % TEXT_MIN)
    if len(text) > TEXT_MAX:
        raise AnimationError('文字最多 %d 个字，请精简后再试' % TEXT_MAX)
    style = str(body.get('style') or '').strip()
    if style not in STYLES:
        raise AnimationError('请选择一种动画风格')
    aspect = str(body.get('aspect') or '16:9').strip()
    if aspect not in ASPECTS:
        raise AnimationError('画幅只能是 16:9 或 9:16')
    voice = str(body.get('voice') or '').strip()
    if voice and voice not in _voice_keys():
        raise AnimationError('这个音色不可用')
    duration = _duration_value(body.get('duration'))
    avatar = str(body.get('avatar') or '').strip().lower()
    if not _AVATAR_RE.match(avatar):
        avatar = DEFAULT_AVATAR
    return {'text': text, 'style': style, 'aspect': aspect, 'voice': voice,
            'duration': duration, 'avatar': avatar}


def _voice_keys():
    keys = {VOICE_FEMALE, VOICE_MALE}
    default = (model_config.volc_tts_voice() or '').strip()
    if default:
        keys.add(default)
    return keys


# ------------------------------------------------------------------
# 分镜：清洗、规则兜底、模型生成
# ------------------------------------------------------------------
def _clean_visual(raw, style, index=0):
    visual = raw if isinstance(raw, dict) else {}

    def pick_list(name):
        return _str_list(visual.get(name), 6, 30)

    return {
        'kind': _pick(visual.get('kind'), KINDS.get(style, ('point',)),
                      KINDS.get(style, ('point',))[0]),
        'icon': _pick(visual.get('icon'), ICONS, ICONS[index % len(ICONS)]),
        'setting': _pick(visual.get('setting'), SETTINGS, 'abstract'),
        'character': _pick(visual.get('character'), CHARACTERS, 'hero'),
        'companion': _pick(visual.get('companion'), COMPANIONS, 'none'),
        'action': _pick(visual.get('action'), ACTIONS, 'talk'),
        'prop': _pick(visual.get('prop'), PROPS, 'none'),
        'mood': _pick(visual.get('mood'), MOODS, 'calm'),
        'frame': _pick(visual.get('frame'), FRAMES, 'wide'),
        'light': _pick(visual.get('light'), LIGHTS, 'day'),
        'weather': _pick(visual.get('weather'), WEATHERS, 'clear'),
        'bullets': pick_list('bullets'),
        'steps': pick_list('steps'),
        'compare': pick_list('compare'),
        'big': _plain(visual.get('big'), 24),
        'small': _plain(visual.get('small'), 60),
        'bubble': _plain(visual.get('bubble'), 60),
    }


def _clean_storyboard(raw, text, style, aspect, duration=None):
    if isinstance(raw, list):
        title, scenes_raw = '', raw
    elif isinstance(raw, dict):
        title = _plain(raw.get('title'), 40)
        scenes_raw = raw.get('scenes')
        if not isinstance(scenes_raw, list):
            scenes_raw = raw.get('storyboard')
        if not isinstance(scenes_raw, list):
            scenes_raw = []
    else:
        return None

    cap = _scene_cap(duration) if duration else SCENES_MAX
    scenes = []
    for item in scenes_raw:
        if not isinstance(item, dict):
            continue
        narration = _plain(
            item.get('narration') or item.get('text') or item.get('voiceover'),
            NARRATION_MAX)
        caption = _plain(
            item.get('caption') or item.get('subtitle') or '', CAPTION_MAX)
        if not narration and not caption:
            continue
        if not narration:
            narration = caption[:NARRATION_MAX]
        if not caption:
            caption = narration[:CAPTION_MAX]
        emphasis = _str_list(item.get('emphasis'), 6, 12)
        scenes.append({
            'narration': narration,
            'caption': caption,
            'emphasis': emphasis,
            'visual': _clean_visual(item.get('visual'), style, len(scenes)),
        })
        if len(scenes) >= cap:
            break

    if not scenes:
        return None
    out = {
        'title': title or _title_from_text(text),
        'style': style,
        'aspect': aspect,
        'scenes': scenes,
    }
    if duration:
        out['durationTarget'] = _duration_value(duration)
    return out


def _split_units(text, limit=180):
    pieces = re.split(r'(?<=[。！？!?；;])', text or '')
    out = []
    for piece in pieces:
        piece = (piece or '').strip()
        while piece:
            if len(piece) <= limit:
                out.append(piece)
                break
            cut = -1
            for mark in '，,、；;：: ':
                cut = max(cut, piece.rfind(mark, 0, limit))
            if cut < limit // 2:
                cut = limit - 1
            out.append(piece[:cut + 1].strip())
            piece = piece[cut + 1:].strip()
    return [item for item in out if item] or [_plain(text, limit)]


def _fallback_storyboard(text, style, aspect, duration=DURATION_DEFAULT):
    duration = _duration_value(duration)
    low, high, budget = _duration_plan(duration)
    usable = text or ''
    flat = _plain(usable, TEXT_MAX + 200)
    if len(flat) > int(budget * 1.5):
        usable = flat[:int(budget * 1.15)]
        cut = max(usable.rfind(mark) for mark in '。！？!?')
        if cut > len(usable) * 0.4:
            usable = usable[:cut + 1]
    units = _split_units(usable, 180)
    target = max(1, min(high, int(round(duration / 5.0))))
    target = min(target, max(1, len(units)))
    per = max(1, int(math.ceil(len(units) / float(target))))
    groups = [units[i:i + per] for i in range(0, len(units), per)]
    scenes = []
    for index, group in enumerate(groups):
        narration = _plain(''.join(group), NARRATION_MAX)
        if not narration:
            continue
        clause = re.split(r'[，,；;：:]', narration, 1)[0].strip(' 。！？!?')
        caption = (clause or narration)[:34]
        emphasis = [word for word in _EMPHASIS_WORDS if word in narration][:3]
        if not emphasis and len(caption) >= 4:
            emphasis = [caption[:4]]
        kind = KINDS.get(style, ('point',))[index % len(KINDS.get(style, ('point',)))]
        visual = {
            'kind': kind,
            'icon': ICONS[index % len(ICONS)],
            'setting': 'abstract',
            'character': 'hero',
            'companion': 'none',
            'action': ACTIONS[index % len(ACTIONS)],
            'prop': 'none',
            'mood': MOODS[index % len(MOODS)],
            'frame': FRAMES[index % len(FRAMES)],
            'light': 'day',
            'weather': 'clear',
            'bullets': _str_list(caption, 3, 30),
            'steps': [],
            'compare': [],
            'big': caption[:14],
            'small': narration[:40],
            'bubble': '',
        }
        if style == 'story':
            for setting, words in _STORY_SETTING_WORDS:
                if any(word in narration for word in words):
                    visual['setting'] = setting
                    break
            for prop, words in _STORY_PROP_WORDS:
                if any(word in narration for word in words):
                    visual['prop'] = prop
                    break
            for light, words in _STORY_LIGHT_WORDS:
                if any(word in narration for word in words):
                    visual['light'] = light
                    break
            for weather, words in _STORY_WEATHER_WORDS:
                if any(word in narration for word in words):
                    visual['weather'] = weather
                    break
            for mate, words in _STORY_COMPANION_WORDS:
                if any(word in narration for word in words):
                    visual['companion'] = mate
                    break
            visual['action'] = ACTIONS[(index + 1) % len(ACTIONS)]
            visual['mood'] = MOODS[(index + 2) % len(MOODS)]
            visual['bubble'] = caption[:24]
            visual['frame'] = ('close' if index == len(groups) - 1
                               else FRAMES[index % 2])
        scenes.append({
            'narration': narration,
            'caption': caption,
            'emphasis': emphasis,
            'visual': visual,
        })
        if len(scenes) >= SCENES_MAX:
            break
    if not scenes:
        scenes = [{
            'narration': _plain(text, NARRATION_MAX),
            'caption': _plain(text, 34),
            'emphasis': [],
            'visual': _clean_visual({}, style),
        }]
    return {
        'title': _title_from_text(text),
        'style': style,
        'aspect': aspect,
        'durationTarget': duration,
        'scenes': scenes,
    }


def _storyboard_prompt(text, style, aspect, duration=DURATION_DEFAULT):
    duration = _duration_value(duration)
    low, high, budget = _duration_plan(duration)
    family = STYLES[style]['family']
    if family == 'story':
        rules = (
            '把这段文字改写成 %d-%d 个连续的小场景，每镜讲一句口播。'
            '画风是扁平矢量插画，只描述能被简单几何图形画出来的场景、'
            '人物、动作和道具，不要描述写实镜头、镜头运动或 AI 图片。'
            'visual 必须包含 setting/character/companion/action/prop/mood/'
            'frame/light/weather，可选 bubble。'
            'setting 取 %s；'
            'character/companion 取 hero|friend|mentor|child|elder|none'
            '（companion 是画面右侧的第二个人，通常用 none）；'
            'action 取 %s；'
            'prop 取 %s；'
            'mood 取 %s；frame 取 wide|medium|close；'
            'light 取 day|dusk|night；weather 取 clear|rain|snow。'
            % (low, high, '|'.join(SETTINGS), '|'.join(ACTIONS),
               '|'.join(PROPS), '|'.join(MOODS))
        )
    else:
        rules = (
            '把这段文字拆成 %d-%d 个讲解镜头，每镜一句口播、一句更短的字幕。'
            'visual.kind 只能是 %s；'
            'bullets/steps 是最多 4 条的短语；emphasis 是最多 3 个要在字幕里'
            '强调的词；big/small 可选。icon 取 %s 之一。'
            % (low, high, '|'.join(KINDS[style]), '|'.join(ICONS))
        )
    schema = {
        'title': '不超过 20 字的标题',
        'scenes': [{
            'narration': '口播原文，自然口语，约 12-45 字，不要 Markdown/emoji',
            'caption': '屏幕字幕，不超过 24 字',
            'emphasis': ['关键词'],
            'visual': {'kind': '按风格规则', 'icon': 'bulb',
                       'setting': 'room', 'character': 'hero',
                       'companion': 'none', 'action': 'talk', 'prop': 'none',
                       'mood': 'calm', 'frame': 'wide', 'light': 'day',
                       'weather': 'clear',
                       'bullets': [], 'steps': [], 'compare': [],
                       'big': '', 'small': '', 'bubble': ''},
        }],
    }
    return (
        '画幅 %s，目标成片时长约 %d 秒。%s\n'
        '时长控制：全部口播合计约 %d 个汉字（正常中文语速），'
        '总镜数 %d-%d；文字太长就压缩合并，太短就补充解释、例子和过渡，'
        '但不要编造具体数据、人物或事实。\n'
        '要求：1) narration 是要朗读的中文，不要括号里的舞台提示；'
        '2) caption 必须短于 narration；'
        '3) 只输出下面的 JSON 结构，字段名不能改：\n%s\n'
        '待改写的文字：\n%s'
        % (aspect, duration, rules, budget, low, high,
           json.dumps(schema, ensure_ascii=False), text)
    )


def _extract_json(text):
    raw = re.sub(r'```[a-zA-Z]*', '', text or '')
    start, end = raw.find('{'), raw.rfind('}')
    if start < 0 or end <= start:
        return {}
    try:
        data = json.loads(raw[start:end + 1])
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _post_llm(system, user_text, max_tokens=3000):
    key = model_config.llm_key()
    if not key:
        return None, '服务端没有配置文本模型'
    body = {
        'model': model_config.llm_model(),
        'messages': [{'role': 'system', 'content': system},
                     {'role': 'user', 'content': user_text}],
        'temperature': 0.55,
        'max_tokens': max(3000, min(8000, int(max_tokens))),
        'stream': False,
    }
    try:
        resp = requests.post(
            model_config.llm_endpoint(), json=model_config.llm_body(body),
            timeout=(15, 120),
            headers={'Authorization': 'Bearer ' + key,
                     'Content-Type': 'application/json'})
    except requests.RequestException as exc:
        return None, '模型请求失败：' + str(exc)[:80]
    if resp.status_code >= 400:
        return None, '模型返回错误 %s' % resp.status_code
    try:
        return resp.json()['choices'][0]['message']['content'], ''
    except (ValueError, KeyError, IndexError, TypeError):
        return None, '模型返回格式异常'


def _fallback_note(text, duration):
    _low, _high, budget = _duration_plan(duration)
    if len(_plain(text, TEXT_MAX + 200)) > budget * 1.5:
        return '素材较长，规则分镜只采用了前约 %d 字。' % budget
    return ''


def _generate_storyboard(text, style, aspect, duration=DURATION_DEFAULT):
    duration = _duration_value(duration)
    if not model_config.llm_ready():
        warning = '服务端没有配置文本模型，已使用规则分镜。'
        return (_fallback_storyboard(text, style, aspect, duration), True,
                warning + _fallback_note(text, duration))
    content, err = _post_llm(
        _LLM_SYSTEM, _storyboard_prompt(text, style, aspect, duration),
        max_tokens=1400 + duration * 55)
    storyboard = _clean_storyboard(
        _extract_json(content or ''), text, style, aspect, duration)
    if storyboard:
        return storyboard, False, ''
    warning = ('文本模型这次没有给出可用分镜，已使用规则分镜。%s'
               % (err or ''))
    return (_fallback_storyboard(text, style, aspect, duration), True,
            warning + _fallback_note(text, duration))


# ------------------------------------------------------------------
# TTS 与时间轴
# ------------------------------------------------------------------
def _split_tts(text, limit=TTS_CHUNK):
    pieces = re.split(r'(?<=[。！？!?；;，,])', text or '')
    chunks, current = [], ''
    for piece in pieces:
        piece = piece or ''
        if not piece:
            continue
        if len(current) + len(piece) <= limit:
            current += piece
            continue
        if current:
            chunks.append(current)
        while len(piece) > limit:
            chunks.append(piece[:limit])
            piece = piece[limit:]
        current = piece
    if current:
        chunks.append(current)
    return [chunk.strip() for chunk in chunks if chunk.strip()]


def _ffmpeg():
    path = vt._ffmpeg_exe()
    if not path:
        raise AnimationError('服务器缺少 ffmpeg，无法合成或导出视频。', 503)
    return path


def _run_ffmpeg(cmd, timeout=300):
    try:
        proc = subprocess.run(cmd, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, timeout=timeout,
                              check=False)
    except subprocess.TimeoutExpired:
        raise AnimationError('ffmpeg 处理超时，请缩短动画后再试。', 503)
    except OSError as exc:
        raise AnimationError('无法启动 ffmpeg：%s' % str(exc)[:120], 503)
    if proc.returncode != 0:
        err = (proc.stderr or b'').decode('utf-8', 'replace').strip()
        raise AnimationError('ffmpeg 处理失败：' + (err[-300:] or '未知错误'),
                             503)


def _decode_audio(mp3_bytes, workdir):
    src = workdir / ('part-' + uuid.uuid4().hex + '.mp3')
    src.write_bytes(mp3_bytes)
    try:
        proc = subprocess.run(
            [_ffmpeg(), '-v', 'error', '-i', str(src), '-f', 's16le',
             '-acodec', 'pcm_s16le', '-ac', '1', '-ar', str(SAMPLE_RATE), '-'],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120,
            check=False)
    except (OSError, subprocess.SubprocessError) as exc:
        raise AnimationError('配音解码失败：%s' % str(exc)[:120], 503)
    finally:
        try:
            src.unlink()
        except OSError:
            pass
    if proc.returncode != 0 or not proc.stdout:
        err = (proc.stderr or b'').decode('utf-8', 'replace').strip()
        raise AnimationError('配音解码失败：' + (err[-200:] or '没有音频'),
                             503)
    return proc.stdout


def _scene_pcm(narration, voice, workdir):
    if not voice or not model_config.tts_ready():
        return b''
    chunks = _split_tts(narration)
    if not chunks:
        return b''
    silence = b'\x00\x00' * int(SAMPLE_RATE * 0.08)
    parts = []
    for index, chunk in enumerate(chunks):
        try:
            audio, _words = volc_tts.synthesize(
                chunk, voice=voice, speed=model_config.volc_tts_speed(),
                context=['短视频口播，自然清晰，句与句之间留一点停顿'])
        except ValueError as exc:
            raise AnimationError('配音失败：%s' % str(exc)[:160], 502)
        if index:
            parts.append(silence)
        parts.append(_decode_audio(audio, workdir))
        time.sleep(0.1)
    return b''.join(parts)


def _write_wav(path, pcm):
    with wave.open(str(path), 'wb') as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SAMPLE_RATE)
        handle.writeframes(pcm)


def _encode_mp3(wav_path, mp3_path):
    ffmpeg = _ffmpeg()
    base = [ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-nostdin',
            '-i', str(wav_path)]
    rich = base + ['-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '24000',
                   '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k',
                   str(mp3_path)]
    try:
        _run_ffmpeg(rich, timeout=180)
    except AnimationError:
        _run_ffmpeg(base + ['-ar', '24000', '-ac', '1', '-c:a', 'libmp3lame',
                            '-b:a', '96k', str(mp3_path)], timeout=180)
    if not mp3_path.is_file() or mp3_path.stat().st_size < 32:
        raise AnimationError('音频编码失败，没有生成有效文件。', 503)


def _estimate_duration(text):
    return max(2.0, min(16.0, 1.0 + len(_plain(text, 400)) / 4.2))


def _estimate_timeline(scenes, target=None):
    total = len(scenes)
    slot = (_duration_value(target) / float(total)) if target and total else 0
    cursor = 0.0
    for scene in scenes:
        base = _estimate_duration(
            scene.get('narration') or scene.get('caption'))
        duration = base
        if slot > 0:
            duration = max(base, min(16.0, slot - SCENE_GAP))
        scene['start'] = round(cursor, 3)
        scene['speechEnd'] = round(cursor + duration, 3)
        scene['end'] = round(cursor + duration + SCENE_GAP, 3)
        scene['duration'] = round(duration, 3)
        cursor = scene['end']
    return scenes


def _build_audio(scenes, voice, workdir, project_dir):
    gap = b'\x00\x00' * int(SAMPLE_RATE * SCENE_GAP)
    pieces = []
    cursor = 0.0
    words = 0
    for index, scene in enumerate(scenes):
        pcm = _scene_pcm(scene.get('narration') or '', voice, workdir)
        duration = len(pcm) / 2.0 / SAMPLE_RATE
        if duration < 0.15:
            raise AnimationError('第 %d 镜没有生成有效配音。'
                                 % (index + 1), 502)
        scene['start'] = round(cursor, 3)
        scene['speechEnd'] = round(cursor + duration, 3)
        scene['end'] = round(cursor + duration + SCENE_GAP, 3)
        scene['duration'] = round(duration, 3)
        cursor = scene['end']
        pieces.append(pcm)
        pieces.append(gap)
        words += len(re.findall(r'[一-鿿]', scene.get('narration') or ''))
    wav_path = workdir / 'master.wav'
    mp3_path = project_dir / 'audio.mp3'
    _write_wav(wav_path, b''.join(pieces))
    _encode_mp3(wav_path, mp3_path)
    return {
        'file': 'audio.mp3',
        'bytes': mp3_path.stat().st_size,
        'words': words,
        'duration': round(cursor, 3),
    }


# ------------------------------------------------------------------
# 项目存储
# ------------------------------------------------------------------
def _payload(row):
    payload = row.get('payload') if isinstance(row, dict) else None
    return payload if isinstance(payload, dict) else {}


def _record(user, rid):
    try:
        row = storage.get_record(user, int(rid))
    except (TypeError, ValueError):
        row = None
    if not row or row.get('tool') != TOOL:
        raise AnimationError('没有找到这个动画项目', 404)
    return row


def _job_id(payload):
    job_id = str(payload.get('jobId') or '')
    if not _JOB_RE.match(job_id):
        raise AnimationError('项目文件不存在', 404)
    return job_id


def _file_for(row, key):
    payload = _payload(row)
    info = payload.get(key)
    if not isinstance(info, dict) or not info.get('file'):
        raise AnimationError('还没有生成这个文件', 404)
    path = _project_dir(row.get('user') or '', _job_id(payload)) / info['file']
    if not path.is_file():
        raise AnimationError('项目文件已被清理', 404)
    return path


def _version(payload):
    raw = re.sub(r'\D', '', str(payload.get('updatedAt')
                                or payload.get('createdAt') or ''))
    return raw[:14] or '1'


def _project_out(row):
    payload = _payload(row)
    rid = row.get('id')
    out = dict(payload)
    out['id'] = rid
    out['title'] = row.get('title') or payload.get('title') or '未命名动画'
    out['createdAt'] = row.get('created_at') or payload.get('createdAt') or ''
    out['updatedAt'] = payload.get('updatedAt') or out['createdAt']
    out['audioUrl'] = ('/animation/api/projects/%s/audio?v=%s'
                       % (rid, _version(payload))) if payload.get('audio') else ''
    out['videoUrl'] = ('/animation/api/projects/%s/video?v=%s'
                       % (rid, _version(payload))) if payload.get('export') else ''
    return out


def _summary(row):
    payload = _payload(row)
    return {
        'id': row.get('id'),
        'title': row.get('title') or payload.get('title') or '未命名动画',
        'style': payload.get('style') or '',
        'aspect': payload.get('aspect') or '16:9',
        'duration': payload.get('duration') or 0,
        'durationTarget': payload.get('durationTarget') or 0,
        'silent': bool(payload.get('silent')),
        'hasVideo': bool(payload.get('export')),
        'videoUrl': ('/animation/api/projects/%s/video?v=%s'
                     % (row.get('id'), _version(payload)))
        if payload.get('export') else '',
        'createdAt': row.get('created_at') or '',
        'warning': payload.get('warning') or '',
    }


def _remove_project(row):
    payload = _payload(row)
    job_id = str(payload.get('jobId') or '')
    if not _JOB_RE.match(job_id):
        return
    shutil.rmtree(_project_dir(row.get('user') or '', job_id),
                  ignore_errors=True)


def _cleanup_user(user):
    try:
        rows = storage.list_records(TOOL, user, _max_projects() + 50)
    except storage.StorageUnavailable:
        return
    cutoff = (datetime.now() - timedelta(days=_ttl_days())).strftime(
        '%Y-%m-%d %H:%M:%S')
    for index, row in enumerate(rows):
        created = row.get('created_at') or ''
        if index >= _max_projects() or (created and created < cutoff):
            _remove_project(row)
            try:
                storage.delete_record(user, row.get('id'))
            except storage.StorageUnavailable:
                pass


def _create_project(user, data):
    text = data['text']
    style = data['style']
    aspect = data['aspect']
    voice = data['voice']
    target = _duration_value(data.get('duration'))
    storyboard = _clean_storyboard(
        data.get('storyboard'), text, style, aspect, target)
    fallback_warning = ''
    if not storyboard:
        storyboard, _fallback, fallback_warning = _generate_storyboard(
            text, style, aspect, target)
    total_narration = sum(len(scene['narration'])
                          for scene in storyboard['scenes'])
    if total_narration > PROJECT_NARRATION_MAX:
        raise AnimationError('分镜口播总字数太长，请精简文字后再试。')

    _cleanup_user(user)
    job_id = uuid.uuid4().hex
    project_dir = _project_dir(user, job_id)
    workdir = project_dir / 'work'
    workdir.mkdir(parents=True, exist_ok=True)

    scenes = []
    for scene in storyboard['scenes']:
        item = dict(scene)
        item['visual'] = dict(scene.get('visual') or {})
        scenes.append(item)

    silent = False
    warning = fallback_warning
    audio = None
    try:
        if voice and model_config.tts_ready():
            try:
                audio = _build_audio(scenes, voice, workdir, project_dir)
            except AnimationError as exc:
                silent = True
                warning = '配音没有成功，已自动改为静音动画。%s' % exc.message
            except Exception as exc:  # noqa: BLE001 - 兜底保证能预览
                silent = True
                warning = '配音没有成功，已自动改为静音动画。%s' % str(exc)[:160]
        elif voice:
            silent = True
            warning = '服务端没有配置语音合成，已生成静音动画。'
        else:
            silent = True

        if silent:
            _estimate_timeline(scenes, target)
            try:
                (project_dir / 'audio.mp3').unlink()
            except OSError:
                pass
            audio = None
        duration = round(scenes[-1]['end'], 3) if scenes else 0.0
        if target and abs(duration - target) > max(6.0, target * 0.22):
            note = ('实际时长 %.1f 秒，与目标 %d 秒有差异；'
                    '可增减文字或重新生成分镜。'
                    % (duration, target))
            warning = (warning + ' ' + note).strip()

        now = storage.now_str()
        payload = {
            'v': 1,
            'jobId': job_id,
            'style': style,
            'aspect': aspect,
            'voice': voice,
            'avatar': data.get('avatar') or DEFAULT_AVATAR,
            'durationTarget': target,
            'sourceText': text,
            'sourceChars': len(_plain(text, TEXT_MAX)),
            'storyboard': storyboard,
            'scenes': scenes,
            'duration': duration,
            'silent': silent,
            'warning': warning,
            'audio': audio,
            'export': None,
            'createdAt': now,
            'updatedAt': now,
        }
        title = (storyboard.get('title') or _title_from_text(text))[:40]
        row = storage.add_record(TOOL, user, title, payload)
    except Exception:
        shutil.rmtree(project_dir, ignore_errors=True)
        raise
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    return _project_out(row)


# ------------------------------------------------------------------
# 导出转码
# ------------------------------------------------------------------
def _probe_text(path):
    proc = subprocess.run(
        [_ffmpeg(), '-hide_banner', '-i', str(path)],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60,
        check=False)
    return (proc.stderr or b'').decode('utf-8', 'replace')


def _has_audio_stream(path):
    return 'Audio:' in _probe_text(path)


def _transcode_export(src, dest, width, height):
    have = vt._encoders()
    missing = [name for name in ('libx264', 'aac') if name not in have]
    if missing:
        raise AnimationError(
            '这台服务器的 ffmpeg 缺少编码器：%s，暂时不能导出 MP4。'
            % '、'.join(missing), 503)
    probe = _probe_text(src)
    if 'Video:' not in probe:
        raise AnimationError('上传的文件里没有视频画面。')
    ffmpeg = _ffmpeg()
    cmd = [ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-nostdin',
           '-i', str(src)]
    if _has_audio_stream(src):
        maps = ['-map', '0:v:0', '-map', '0:a:0?']
    else:
        cmd += ['-f', 'lavfi', '-i',
                'anullsrc=channel_layout=stereo:sample_rate=48000']
        maps = ['-map', '0:v:0', '-map', '1:a:0']
    vf = ('scale=%d:%d:force_original_aspect_ratio=decrease,'
          'pad=%d:%d:(ow-iw)/2:(oh-ih)/2,setsar=1'
          % (width, height, width, height))
    cmd += maps + [
        '-vf', vf, '-r', '30',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
        '-movflags', '+faststart', '-shortest', str(dest),
    ]
    _run_ffmpeg(cmd, timeout=300)
    if not dest.is_file() or dest.stat().st_size < 1024:
        raise AnimationError('导出失败，没有生成有效的 MP4 文件。', 503)
    return dest.stat().st_size


def _save_upload(upload, path, cap):
    size = 0
    try:
        upload.file.seek(0)
        with open(path, 'wb') as out:
            while True:
                chunk = upload.file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > cap:
                    raise AnimationError(
                        '上传的视频超过 %d MB 上限。' % (cap // 1024 // 1024),
                        413)
                out.write(chunk)
    except AnimationError:
        try:
            path.unlink()
        except OSError:
            pass
        raise
    if size < 128:
        try:
            path.unlink()
        except OSError:
            pass
        raise AnimationError('上传的视频是空的。')
    return size


def _is_media(path):
    with open(path, 'rb') as handle:
        head = handle.read(16)
    return head[:4] == b'\x1aE\xdf\xa3' or head[4:8] == b'ftyp'


# ------------------------------------------------------------------
# 路由
# ------------------------------------------------------------------
def _error(exc):
    raise HTTPException(exc.status, exc.message)


@router.get('/animation', response_class=HTMLResponse)
def animation_page():
    if not _TEMPLATE_FILE.is_file():
        return HTMLResponse('<h1>动画制作页面缺失</h1>', status_code=500)
    return HTMLResponse(_TEMPLATE_FILE.read_text(encoding='utf-8'))


@router.get('/animation/api/status')
def animation_status():
    ffmpeg = vt._ffmpeg_exe()
    encoders = sorted(vt._encoders()) if ffmpeg else []
    missing = [name for name in ('libx264', 'aac') if name not in encoders]
    default_voice = (model_config.volc_tts_voice() or '').strip()
    voices = []
    if default_voice:
        voices.append({'key': default_voice, 'label': '默认音色'})
    for key, label in ((VOICE_FEMALE, '小唯 · 女声'),
                       (VOICE_MALE, '刘飞 · 男声')):
        if key != default_voice:
            voices.append({'key': key, 'label': label})
    voices.append({'key': '', 'label': '无配音'})
    return {
        'ok': True,
        'llmReady': model_config.llm_ready(),
        'llmHint': '' if model_config.llm_ready()
        else model_config.llm_missing_hint(),
        'ttsReady': model_config.tts_ready(),
        'ttsHint': '' if model_config.tts_ready()
        else '没有配置火山语音合成，生成时会改为静音动画。',
        'ffmpegReady': bool(ffmpeg) and not missing,
        'ffmpegHint': ('' if ffmpeg and not missing else
                       ('服务器缺少 ffmpeg。' if not ffmpeg else
                        'ffmpeg 缺少编码器：%s。' % '、'.join(missing))),
        'model': model_config.llm_model(),
        'styles': [{'key': key, 'label': value['label'],
                    'family': value['family']}
                   for key, value in STYLES.items()],
        'aspects': [{'key': key, 'width': size[0], 'height': size[1]}
                    for key, size in ASPECTS.items()],
        'durations': [{'seconds': seconds,
                       'label': ('%d 秒' % seconds if seconds < 60
                                 else ('%g 分钟' % (seconds / 60.0)))}
                      for seconds in DURATION_CHOICES],
        'voices': voices,
        'caps': {'textMin': TEXT_MIN, 'textMax': TEXT_MAX,
                 'scenesMax': SCENES_MAX, 'durationMin': DURATION_MIN,
                 'durationMax': DURATION_MAX,
                 'durationDefault': DURATION_DEFAULT,
                 'settings': list(SETTINGS), 'props': list(PROPS),
                 'actions': list(ACTIONS),
                 'uploadMb': _max_bytes() // 1024 // 1024},
    }


@router.post('/animation/api/storyboard')
def animation_storyboard(request: Request, body: dict):
    try:
        _need_user(request)
        data = _clean_request(body)
        storyboard, fallback, warning = _generate_storyboard(
            data['text'], data['style'], data['aspect'], data['duration'])
        return {'ok': True, 'storyboard': storyboard,
                'fallback': fallback, 'warning': warning,
                'durationTarget': data['duration']}
    except AnimationError as exc:
        _error(exc)
    except storage.StorageUnavailable as exc:
        raise HTTPException(503, str(exc))


@router.post('/animation/api/projects')
def animation_create(request: Request, body: dict):
    try:
        user = _need_user(request)
        data = _clean_request(body)
        project = _create_project(user, data)
        return {'ok': True, 'project': project,
                'warning': project.get('warning') or ''}
    except AnimationError as exc:
        _error(exc)
    except storage.StorageUnavailable as exc:
        raise HTTPException(503, str(exc))


@router.get('/animation/api/projects')
def animation_projects(request: Request):
    try:
        user = _need_user(request)
        _cleanup_user(user)
        rows = storage.list_records(TOOL, user, _max_projects())
        return {'ok': True, 'items': [_summary(row) for row in rows]}
    except AnimationError as exc:
        _error(exc)
    except storage.StorageUnavailable as exc:
        raise HTTPException(503, str(exc))


@router.get('/animation/api/projects/{rid}')
def animation_project(request: Request, rid: int):
    try:
        user = _need_user(request)
        return {'ok': True, 'project': _project_out(_record(user, rid))}
    except AnimationError as exc:
        _error(exc)
    except storage.StorageUnavailable as exc:
        raise HTTPException(503, str(exc))


@router.delete('/animation/api/projects/{rid}')
def animation_delete(request: Request, rid: int):
    try:
        user = _need_user(request)
        row = _record(user, rid)
        _remove_project(row)
        try:
            removed = storage.delete_record(user, rid)
        except storage.StorageUnavailable as exc:
            raise HTTPException(503, str(exc))
        if not removed:
            raise AnimationError('没有找到这个动画项目', 404)
        return {'ok': True}
    except AnimationError as exc:
        _error(exc)


@router.get('/animation/api/projects/{rid}/audio')
def animation_audio(request: Request, rid: int):
    try:
        user = _need_user(request)
        path = _file_for(_record(user, rid), 'audio')
        return FileResponse(str(path), media_type='audio/mpeg',
                            headers={'Cache-Control': 'private, max-age=3600'})
    except AnimationError as exc:
        _error(exc)
    except storage.StorageUnavailable as exc:
        raise HTTPException(503, str(exc))


@router.get('/animation/api/projects/{rid}/video')
def animation_video(request: Request, rid: int, download: int = 0):
    try:
        user = _need_user(request)
        row = _record(user, rid)
        path = _file_for(row, 'export')
        headers = {'Cache-Control': 'private, max-age=3600'}
        if download:
            name = re.sub(r'[\\/:*?"<>|\s]+', '-', row.get('title') or '动画')
            headers['Content-Disposition'] = (
                "attachment; filename*=UTF-8''%s.mp4" % quote(name, safe=''))
        return FileResponse(str(path), media_type='video/mp4',
                            headers=headers)
    except AnimationError as exc:
        _error(exc)
    except storage.StorageUnavailable as exc:
        raise HTTPException(503, str(exc))


@router.post('/animation/api/projects/{rid}/export')
def animation_export(request: Request, rid: int,
                     file: UploadFile = File(...)):
    try:
        user = _need_user(request)
        row = _record(user, rid)
        payload = _payload(row)
        project_dir = _project_dir(user, _job_id(payload))
        project_dir.mkdir(parents=True, exist_ok=True)
        tmp = project_dir / ('upload-' + uuid.uuid4().hex)
        _save_upload(file, tmp, _max_bytes())
        if not _is_media(tmp):
            try:
                tmp.unlink()
            except OSError:
                pass
            raise AnimationError('上传的不是有效的视频文件。')
        width, height = ASPECTS.get(payload.get('aspect'), ASPECTS['16:9'])
        dest = project_dir / 'video.mp4'
        try:
            size = _transcode_export(tmp, dest, width, height)
        finally:
            try:
                tmp.unlink()
            except OSError:
                pass
        now = storage.now_str()
        payload['export'] = {'file': 'video.mp4', 'bytes': size, 'at': now}
        payload['updatedAt'] = now
        try:
            storage.update_record(user, rid, payload=payload)
        except storage.StorageUnavailable as exc:
            raise HTTPException(503, str(exc))
        return {'ok': True, 'bytes': size,
                'videoUrl': '/animation/api/projects/%s/video?v=%s'
                            % (rid, _version(payload))}
    except AnimationError as exc:
        _error(exc)
    except storage.StorageUnavailable as exc:
        raise HTTPException(503, str(exc))
