# -*- coding: utf-8 -*-
# 动画制作：分镜清洗 / 规则兜底 / TTS 时间轴 / 项目 CRUD / 隔离 / 导出转码 / 页面。
# 全部使用临时 SQLite 和临时输出目录，不调外部模型、TTS 或 ffmpeg。
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import animation  # noqa: E402
from app import awareness  # noqa: E402
from app import overview  # noqa: E402
from app import storage  # noqa: E402
from app import voice_nav  # noqa: E402


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-animation-')
        self.old = {key: os.environ.get(key) for key in
                    ('TB_DB_PATH', 'ANIMATION_DIR')}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        os.environ['ANIMATION_DIR'] = os.path.join(self.tmp, 'generated')
        storage._ready = False
        storage.connect().close()

    def tearDown(self):
        storage._ready = False
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


def _make_app(user_ref):
    app = FastAPI()
    app.include_router(animation.router)

    @app.middleware('http')
    async def _user(request, call_next):
        request.state.user = user_ref['name']
        return await call_next(request)

    return TestClient(app)


def _fake_build(scenes, voice, workdir, project_dir):
    cursor = 0.0
    for scene in scenes:
        scene['start'] = round(cursor, 3)
        scene['speechEnd'] = round(cursor + 1.0, 3)
        scene['end'] = round(cursor + 1.35, 3)
        scene['duration'] = 1.0
        cursor = scene['end']
    (Path(project_dir) / 'audio.mp3').write_bytes(b'ID3' + b'0' * 200)
    return {'file': 'audio.mp3', 'bytes': 203, 'words': 12,
            'duration': round(cursor, 3)}


class CleanTest(unittest.TestCase):
    def test_scene_limits_and_enums(self):
        raw = {'title': '# 标题 **加粗**', 'scenes': []}
        for i in range(15):
            raw['scenes'].append({
                'narration': '旁白%d' % i + '字' * 400,
                'caption': '字幕' + '长' * 200,
                'emphasis': ['关' * 20] * 9,
                'visual': {
                    'kind': 'nonsense', 'icon': 'dragon', 'setting': 'moon',
                    'character': 'robot', 'action': 'fly', 'prop': 'gun',
                    'mood': 'angry', 'bullets': ['a'] * 9,
                    'steps': ['步' * 50] * 9, 'compare': ['x'] * 9,
                    'big': 'B' * 50, 'small': 'S' * 90,
                    'bubble': '说' * 90,
                },
            })
        board = animation._clean_storyboard(raw, '原始文本', 'icon', '9:16')
        self.assertEqual(board['style'], 'icon')
        self.assertEqual(board['aspect'], '9:16')
        self.assertEqual(board['title'], '标题 加粗')
        self.assertEqual(len(board['scenes']), 15)
        scene = board['scenes'][0]
        self.assertEqual(len(scene['narration']), animation.NARRATION_MAX)
        self.assertEqual(len(scene['caption']), animation.CAPTION_MAX)
        self.assertLessEqual(len(scene['emphasis']), 6)
        self.assertLessEqual(len(scene['emphasis'][0]), 12)
        visual = scene['visual']
        self.assertIn(visual['kind'], animation.KINDS['icon'])
        self.assertEqual(visual['icon'], 'bulb')
        self.assertEqual(visual['setting'], 'abstract')
        self.assertEqual(visual['character'], 'hero')
        self.assertEqual(visual['action'], 'talk')
        self.assertEqual(visual['prop'], 'none')
        self.assertEqual(visual['mood'], 'calm')
        self.assertEqual(visual['companion'], 'none')
        self.assertEqual(visual['frame'], 'wide')
        self.assertEqual(visual['light'], 'day')
        self.assertEqual(visual['weather'], 'clear')
        self.assertLessEqual(len(visual['bullets']), 6)
        self.assertLessEqual(len(visual['steps']), 6)
        self.assertLessEqual(len(visual['compare']), 6)
        self.assertLessEqual(len(visual['big']), 24)
        self.assertLessEqual(len(visual['small']), 60)
        self.assertLessEqual(len(visual['bubble']), 60)

    def test_duration_plan_and_scene_cap(self):
        self.assertEqual(animation._duration_value(None),
                         animation.DURATION_DEFAULT)
        self.assertEqual(animation._duration_value(1), animation.DURATION_MIN)
        self.assertEqual(animation._duration_value(999),
                         animation.DURATION_MAX)
        self.assertEqual(animation._duration_value('60'), 60)
        low, high, budget = animation._duration_plan(120)
        self.assertLess(low, high)
        self.assertLessEqual(high, animation.SCENES_MAX)
        self.assertEqual(budget, int(round(120 * animation.CHARS_PER_SECOND)))
        raw = {'scenes': [{'narration': '第%d句。' % i} for i in range(40)]}
        board = animation._clean_storyboard(
            raw, '文本', 'kinetic', '16:9', 60)
        self.assertEqual(len(board['scenes']), animation._scene_cap(60))
        self.assertEqual(board['durationTarget'], 60)
        long_board = animation._clean_storyboard(
            raw, '文本', 'kinetic', '16:9', 120)
        self.assertEqual(len(long_board['scenes']), animation.SCENES_MAX)

    def test_markdown_control_and_empty(self):
        board = animation._clean_storyboard(
            {'scenes': [{'narration': '```js\n**你好**\x00世界\x07',
                         'caption': '# 标题\x01', 'visual': None}]},
            '正文', 'kinetic', '16:9')
        scene = board['scenes'][0]
        self.assertEqual(scene['narration'], '你好世界')
        self.assertEqual(scene['caption'], '标题')
        self.assertIsNone(animation._clean_storyboard('not json', 'x',
                                                       'kinetic', '16:9'))
        self.assertIsNone(animation._clean_storyboard({'scenes': []}, 'x',
                                                       'kinetic', '16:9'))

    def test_fallback_is_deterministic_and_story_aware(self):
        text = ('晚上回到家，他躺在床上刷手机。手机屏幕一直亮，'
                '注意力被切成了碎片。最后他决定把手机放到客厅。')
        first = animation._fallback_storyboard(text, 'story', '9:16')
        second = animation._fallback_storyboard(text, 'story', '9:16')
        self.assertEqual(first, second)
        self.assertEqual(first['style'], 'story')
        self.assertEqual(first['aspect'], '9:16')
        self.assertEqual(first['durationTarget'], animation.DURATION_DEFAULT)
        self.assertTrue(first['scenes'])
        settings = [s['visual']['setting'] for s in first['scenes']]
        self.assertIn('room', settings)
        props = [s['visual']['prop'] for s in first['scenes']]
        self.assertIn('phone', props)
        for scene in first['scenes']:
            visual = scene['visual']
            self.assertIn(visual['kind'], animation.KINDS['story'])
            self.assertIn(visual['companion'], animation.COMPANIONS)
            self.assertIn(visual['frame'], animation.FRAMES)
            self.assertIn(visual['light'], animation.LIGHTS)
            self.assertIn(visual['weather'], animation.WEATHERS)
            self.assertTrue(scene['narration'])
            self.assertTrue(scene['caption'])

    def test_fallback_scales_with_target_duration(self):
        text = ('第一句讲背景。第二句讲问题。第三句讲方法。'
                '第四句讲例子。第五句讲总结。') * 6
        short = animation._fallback_storyboard(text, 'story', '16:9', 30)
        long = animation._fallback_storyboard(text, 'story', '16:9', 120)
        self.assertEqual(short['durationTarget'], 30)
        self.assertEqual(long['durationTarget'], 120)
        self.assertGreater(len(long['scenes']), len(short['scenes']))
        self.assertLessEqual(len(long['scenes']), animation.SCENES_MAX)

    def test_bad_llm_json_falls_back_with_warning(self):
        text = '第一句。第二句。第三句。第四句。'
        with mock.patch.object(animation.model_config, 'llm_ready',
                               return_value=True), \
                mock.patch.object(animation, '_post_llm',
                                  return_value=('这不是 JSON', '')):
            board, fallback, warning = animation._generate_storyboard(
                text, 'kinetic', '16:9')
        self.assertTrue(fallback)
        self.assertIn('规则分镜', warning)
        self.assertTrue(board['scenes'])


class TimelineTest(_EnvCase):
    def test_build_audio_timing_and_gap(self):
        scenes = [{'narration': '第一镜'}, {'narration': '第二镜'}]
        workdir = Path(self.tmp) / 'work'
        project_dir = Path(self.tmp) / 'project'
        workdir.mkdir()
        project_dir.mkdir()
        pcm = b'\x00\x00' * animation.SAMPLE_RATE  # 1.0 秒
        with mock.patch.object(animation, '_scene_pcm', return_value=pcm), \
                mock.patch.object(animation, '_encode_mp3',
                                  side_effect=lambda wav, mp3: Path(mp3)
                                  .write_bytes(b'ID3' + b'0' * 80)):
            audio = animation._build_audio(
                scenes, animation.VOICE_FEMALE, workdir, project_dir)
        self.assertEqual(scenes[0]['start'], 0.0)
        self.assertEqual(scenes[0]['speechEnd'], 1.0)
        self.assertEqual(scenes[0]['end'], 1.35)
        self.assertEqual(scenes[1]['start'], 1.35)
        self.assertEqual(scenes[1]['end'], 2.7)
        self.assertAlmostEqual(audio['duration'], 2.7, places=3)
        self.assertTrue((project_dir / 'audio.mp3').is_file())
        self.assertEqual(audio['words'], 6)

    def test_estimate_timeline_is_monotonic(self):
        scenes = [{'narration': '短'}, {'narration': '长' * 100}]
        animation._estimate_timeline(scenes)
        self.assertEqual(scenes[0]['start'], 0.0)
        self.assertLess(scenes[0]['end'], scenes[1]['start'] + 0.001)
        self.assertGreater(scenes[1]['duration'], scenes[0]['duration'])

    def test_split_tts_respects_limit(self):
        text = '一句。' * 400
        chunks = animation._split_tts(text)
        self.assertTrue(chunks)
        for chunk in chunks:
            self.assertLessEqual(len(chunk), animation.TTS_CHUNK)


class ApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        self.client = _make_app(self.user)

    def _create(self, voice=animation.VOICE_FEMALE, avatar=None):
        payload = {
            'text': '为什么我们总在拖延？不是意志力差，而是手机把注意力切成了碎片。'
                    '每次想开始，屏幕先亮起来。把手机放到另一个房间，只做五分钟。'
                    '你会发现，问题其实已经开始了。真正的难点不是坚持，'
                    '而是让开始变得足够容易。',
            'style': 'story',
            'aspect': '16:9',
            'voice': voice,
            'duration': 30,
        }
        if avatar:
            payload['avatar'] = avatar
        with mock.patch.object(animation.model_config, 'llm_ready',
                               return_value=False), \
                mock.patch.object(animation.model_config, 'tts_ready',
                                  return_value=bool(voice)), \
                mock.patch.object(animation, '_build_audio',
                                  side_effect=_fake_build):
            resp = self.client.post('/animation/api/projects', json=payload)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['project']

    def test_status_shape_has_no_secrets(self):
        with mock.patch.object(animation.vt, '_ffmpeg_exe',
                               return_value='ffmpeg'), \
                mock.patch.object(animation.vt, '_encoders',
                                  return_value={'libx264', 'aac'}), \
                mock.patch.object(animation.model_config, 'llm_ready',
                                  return_value=True), \
                mock.patch.object(animation.model_config, 'tts_ready',
                                  return_value=True):
            resp = self.client.get('/animation/api/status')
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        for key in ('llmReady', 'ttsReady', 'ffmpegReady', 'styles',
                    'aspects', 'durations', 'voices', 'caps'):
            self.assertIn(key, data)
        self.assertEqual(len(data['styles']), 4)
        self.assertEqual([item['seconds'] for item in data['durations']],
                         list(animation.DURATION_CHOICES))
        self.assertEqual(data['caps']['durationDefault'],
                         animation.DURATION_DEFAULT)
        self.assertIn('rooftop', data['caps']['settings'])
        self.assertIn('gift', data['caps']['props'])
        self.assertTrue(data['ffmpegReady'])
        text = resp.text
        self.assertNotIn('sk-', text)
        self.assertNotIn(str(Path(self.tmp)), text)

    def test_storyboard_falls_back(self):
        with mock.patch.object(animation.model_config, 'llm_ready',
                               return_value=False):
            resp = self.client.post('/animation/api/storyboard', json={
                'text': '第一句。第二句。第三句。',
                'style': 'kinetic', 'aspect': '16:9', 'duration': 60})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['fallback'])
        self.assertEqual(data['durationTarget'], 60)
        self.assertEqual(data['storyboard']['durationTarget'], 60)
        self.assertTrue(data['storyboard']['scenes'])

    def test_create_read_list_delete(self):
        project = self._create()
        self.assertFalse(project['silent'])
        self.assertTrue(project['audioUrl'])
        self.assertEqual(project['style'], 'story')
        self.assertEqual(project['durationTarget'], 30)
        job_id = project['jobId']
        project_dir = animation._project_dir('u1', job_id)
        self.assertTrue(project_dir.is_dir())
        self.assertTrue((project_dir / 'audio.mp3').is_file())
        self.assertEqual(project['scenes'][0]['start'], 0.0)
        self.assertAlmostEqual(project['scenes'][1]['start'], 1.35)

        rid = project['id']
        listing = self.client.get('/animation/api/projects').json()
        self.assertEqual(listing['items'][0]['id'], rid)
        self.assertTrue(listing['items'][0]['hasVideo'] is False)
        self.assertTrue(listing['items'][0]['videoUrl'] == '')

        got = self.client.get('/animation/api/projects/%s' % rid)
        self.assertEqual(got.status_code, 200, got.text)
        self.assertEqual(got.json()['project']['jobId'], job_id)
        audio = self.client.get('/animation/api/projects/%s/audio' % rid)
        self.assertEqual(audio.status_code, 200)
        self.assertEqual(audio.headers['content-type'], 'audio/mpeg')

        deleted = self.client.delete('/animation/api/projects/%s' % rid)
        self.assertEqual(deleted.status_code, 200)
        self.assertFalse(project_dir.exists())
        self.assertEqual(
            self.client.get('/animation/api/projects/%s' % rid).status_code,
            404)

    def test_isolation_between_users(self):
        project = self._create()
        rid = project['id']
        self.user['name'] = 'u2'
        listing = self.client.get('/animation/api/projects').json()
        self.assertEqual(listing['items'], [])
        for path in ('/animation/api/projects/%s' % rid,
                     '/animation/api/projects/%s/audio' % rid,
                     '/animation/api/projects/%s/video' % rid):
            self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(
            self.client.delete('/animation/api/projects/%s' % rid).status_code,
            404)
        self.user['name'] = 'u1'
        self.assertEqual(
            self.client.get('/animation/api/projects/%s' % rid).status_code,
            200)

    def test_tts_failure_degrades_to_silent(self):
        payload = {
            'text': '第一句话写在这里，第二句话也写在这里。第三句话结束。',
            'style': 'kinetic', 'aspect': '9:16',
            'voice': animation.VOICE_FEMALE,
        }
        with mock.patch.object(animation.model_config, 'llm_ready',
                               return_value=False), \
                mock.patch.object(animation.model_config, 'tts_ready',
                                  return_value=True), \
                mock.patch.object(animation, '_build_audio',
                                  side_effect=animation.AnimationError(
                                      'TTS 挂了', 502)):
            resp = self.client.post('/animation/api/projects', json=payload)
        self.assertEqual(resp.status_code, 200, resp.text)
        project = resp.json()['project']
        self.assertTrue(project['silent'])
        self.assertIn('静音', project['warning'])
        self.assertEqual(project['audioUrl'], '')
        self.assertGreater(project['duration'], 0)
        self.assertTrue(project['scenes'][0]['start'] == 0.0)
        self.assertFalse((animation._project_dir(
            'u1', project['jobId']) / 'audio.mp3').is_file())

    def test_export_transcodes_and_rejects_bad_upload(self):
        project = self._create()
        rid = project['id']

        def fake_run(cmd, timeout=300):
            Path(cmd[-1]).write_bytes(b'\x00\x00\x00\x18ftypmp42' + b'0' * 4096)

        webm = b'\x1a\x45\xdf\xa3' + b'\x00' * 400
        with mock.patch.object(animation, '_ffmpeg', return_value='ffmpeg'), \
                mock.patch.object(animation.vt, '_encoders',
                                  return_value={'libx264', 'aac'}), \
                mock.patch.object(animation, '_probe_text',
                                  return_value='Stream #0:0: Video: vp9'), \
                mock.patch.object(animation, '_has_audio_stream',
                                  return_value=True), \
                mock.patch.object(animation, '_run_ffmpeg',
                                  side_effect=fake_run):
            resp = self.client.post(
                '/animation/api/projects/%s/export' % rid,
                files={'file': ('clip.webm', webm, 'video/webm')})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertTrue(resp.json()['videoUrl'])
        video = self.client.get('/animation/api/projects/%s/video' % rid)
        self.assertEqual(video.status_code, 200)
        self.assertEqual(video.headers['content-type'], 'video/mp4')
        listing = self.client.get('/animation/api/projects').json()
        self.assertTrue(listing['items'][0]['hasVideo'])

        bad = self.client.post(
            '/animation/api/projects/%s/export' % rid,
            files={'file': ('x.webm', b'not-a-video' + b'0' * 200,
                            'video/webm')})
        self.assertEqual(bad.status_code, 400)

        with mock.patch.object(animation, '_max_bytes', return_value=1024):
            too_big = self.client.post(
                '/animation/api/projects/%s/export' % rid,
                files={'file': ('big.webm', webm + b'0' * 4096,
                                'video/webm')})
        self.assertEqual(too_big.status_code, 413)

    def test_avatar_saved_and_validated(self):
        project = self._create()
        self.assertEqual(project['avatar'], animation.DEFAULT_AVATAR)

        picked = self._create(avatar='keke')
        self.assertEqual(picked['avatar'], 'keke')
        got = self.client.get(
            '/animation/api/projects/%s' % picked['id']).json()
        self.assertEqual(got['project']['avatar'], 'keke')

        # 非法 id 回退到默认形象，不会写入奇怪的值。
        bad = self._create(avatar='../evil')
        self.assertEqual(bad['avatar'], animation.DEFAULT_AVATAR)

    def test_page_has_animation_ui(self):
        page = self.client.get('/animation')
        self.assertEqual(page.status_code, 200)
        html = page.text
        for token in ('id="animCanvas"', 'data-style="kinetic"',
                      'data-style="whiteboard"', 'data-style="icon"',
                      'data-style="story"', 'data-aspect="9:16"',
                      'data-duration="30"', 'id="avatarPicker"',
                      '/static/animation/characters.js?v=2',
                      'id="durationSeg"', 'data-duration="60"',
                      'data-duration="120"',
                      'id="voiceSel"', 'id="exportBtn"', 'id="quizHint"',
                      '/static/animation/app.js', '/static/animation/renderer.js',
                      '/static/theme.js', 'tb-mount',
                      '/static/voice-nav.js?v=1', '/static/asr.js',
                      'data-embed', 'TB_NO_FX', '?embed=1'):
            self.assertIn(token, html)

    def test_quiz_handoff_wiring(self):
        app_js = (Path(_BASE) / 'static' / 'animation' / 'app.js').read_text(
            encoding='utf-8')
        self.assertIn('tb_quiz_animation_brief', app_js)
        self.assertIn('tb_kb_animation_brief', app_js)
        self.assertIn("params.get('from') === 'quiz'", app_js)
        self.assertIn("params.get('from') === 'kb'", app_js)
        self.assertIn("params.get('auto') === '1'", app_js)
        self.assertIn('autoBuildQuizAnimation', app_js)
        self.assertIn("searchParams.delete('from')", app_js)


class RegistryTest(unittest.TestCase):
    def test_registries_and_home_card(self):
        self.assertEqual(overview.TOOL_META['animation']['name'], '动画制作')
        self.assertTrue(overview.TOOL_META['animation']['deep'])
        self.assertEqual(overview.TOOL_META['animation']['href'], '/video-gen?tab=animation')
        self.assertEqual(awareness.HISTORY_NAMES['animation'], '动画制作')
        paths = [tool['path'] for tool in voice_nav.TOOLS]
        self.assertIn('/video-gen?tab=animation', paths)
        self.assertIn('/video-gen?tab=tools', paths)
        self.assertIn('/video-gen', paths)
        home = (Path(_BASE) / 'templates' / 'home.html').read_text(
            encoding='utf-8')
        self.assertIn('href="/video-gen"', home)
        self.assertIn('视频制作', home)
        self.assertIn('动画制作', home)
        self.assertNotIn('href="/animation"', home)
        self.assertNotIn('href="/video-tools"', home)


if __name__ == '__main__':
    unittest.main()
