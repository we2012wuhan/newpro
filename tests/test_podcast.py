# -*- coding: utf-8 -*-
# AI 双人播客的单元测试：脚本整理、任务接口、权限隔离、过期清理和音频拼接。
import json
import os
import shutil
import sys
import tempfile
import unittest
import wave
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import podcast  # noqa: E402
from app import storage  # noqa: E402

_KEYS = ('DEEPSEEK_API_KEY', 'VOLC_TTS_API_KEY', 'PODCAST_DAILY_LIMIT',
         'PODCAST_TTL_DAYS', 'PODCAST_DIR', 'PODCAST_FFMPEG')


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-podcast-')
        self.db = os.path.join(self.tmp, 'app.db')
        self.old_db = os.environ.get('TB_DB_PATH')
        self.old = {key: os.environ.get(key) for key in _KEYS}
        os.environ['TB_DB_PATH'] = self.db
        for key in _KEYS:
            os.environ.pop(key, None)
        storage._ready = False
        storage.connect().close()

    def tearDown(self):
        storage._ready = False
        if self.old_db is None:
            os.environ.pop('TB_DB_PATH', None)
        else:
            os.environ['TB_DB_PATH'] = self.old_db
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


def _turns(count=8, text='这是一段测试对白，用来验证脚本整理。'):
    return [{'speaker': 'A' if index % 2 == 0 else 'B',
             'text': text, 'pause': 0.35} for index in range(count)]


class ScriptTest(_EnvCase):
    def test_extract_json_from_code_fence(self):
        raw = '```json\n{"title":"测试","turns":[]}\n```'
        self.assertEqual(podcast._extract_json(raw)['title'], '测试')

    def test_normalize_clamps_pause_and_cleans_text(self):
        payload = {
            'title': '  测试节目  ',
            'summary': '一句话',
            'turns': _turns(8),
        }
        payload['turns'][0]['text'] = '主持人：第一句**重点**。（笑）'
        payload['turns'][0]['pause'] = 9
        payload['turns'][1]['pause'] = 0
        script = podcast._normalize_script(payload, '主题')
        self.assertEqual(script['title'], '测试节目')
        self.assertEqual(script['turns'][0]['text'], '第一句重点。')
        self.assertEqual(script['turns'][0]['pause'], 1.2)
        self.assertEqual(script['turns'][1]['pause'], 0.08)

    def test_single_char_backchannels_are_kept(self):
        turns = [
            {'speaker': 'A', 'text': '嗯'},
            {'speaker': 'B', 'text': '对'},
            {'speaker': 'A', 'text': '这个观点挺有意思。'},
            {'speaker': 'B', 'text': '。'},
            {'speaker': 'A', 'text': '真的假的？'},
            {'speaker': 'B', 'text': '哈哈'},
        ]
        script = podcast._normalize_script({'turns': turns}, '主题')
        texts = [turn['text'] for turn in script['turns']]
        self.assertIn('嗯', texts)
        self.assertIn('对', texts)
        self.assertIn('哈哈', texts)
        self.assertNotIn('。', texts)

    def test_emotion_and_intensity_are_normalized(self):
        turns = _turns(4)
        turns[0]['emotion'] = '开心'
        turns[0]['intensity'] = 9
        turns[1]['emotion'] = 'neutral'
        turns[2]['emotion'] = '不存在的情绪'
        script = podcast._normalize_script({'turns': turns}, '主题')
        self.assertEqual(script['turns'][0]['emotion'], 'happy')
        self.assertEqual(script['turns'][0]['intensity'], 5)
        self.assertEqual(script['turns'][1]['emotion'], '')
        self.assertEqual(script['turns'][2]['emotion'], '')

    def test_missing_speaker_alternates(self):
        turns = [{'text': '第一句。'}, {'text': '第二句。'},
                 {'text': '第三句。'}, {'text': '第四句。'}]
        script = podcast._normalize_script({'turns': turns}, '主题')
        self.assertEqual([item['speaker'] for item in script['turns']],
                         ['A', 'B', 'A', 'B'])

    def test_too_few_turns_is_rejected(self):
        with self.assertRaises(podcast.PodcastError):
            podcast._normalize_script({'turns': _turns(2)}, '主题')

    def test_long_text_is_split(self):
        text = '这是一个很长的句子。' * 40
        chunks = podcast._split_text(text, 120)
        self.assertTrue(chunks)
        self.assertTrue(all(len(chunk) <= 120 for chunk in chunks))
        self.assertEqual(''.join(chunks), text)

    def test_code_fence_and_bare_json(self):
        self.assertEqual(podcast._extract_json('{"a": 1}')['a'], 1)
        self.assertEqual(podcast._extract_json('说明\n{"a": 2}\n结束')['a'], 2)


class ApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        app = FastAPI()
        app.include_router(podcast.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = 'u1'
            return await call_next(request)

        self.client = TestClient(app)
        self.ready = patch.object(podcast, '_ready_info', return_value={
            'ready': True, 'llmReady': True, 'ttsReady': True,
            'ffmpegReady': True, 'missing': '',
        })
        self.ready.start()
        self.addCleanup(self.ready.stop)
        self.worker = patch.object(podcast, '_ensure_worker', lambda: None)
        self.worker.start()
        self.addCleanup(self.worker.stop)

    def _create(self, **overrides):
        body = {'topic': '为什么越忙越需要留白', 'material': '', 'tone': 'casual',
                'minutes': 3}
        body.update(overrides)
        return self.client.post('/podcast/api/jobs', json=body)

    def test_page_served(self):
        response = self.client.get('/podcast')
        self.assertEqual(response.status_code, 200)
        self.assertIn('topic', response.text)

    def test_status_never_leaks_keys(self):
        os.environ['DEEPSEEK_API_KEY'] = 'sk-secret-text'
        os.environ['VOLC_TTS_API_KEY'] = 'tts-secret'
        data = self.client.get('/podcast/api/status').json()
        self.assertTrue(data['ok'])
        self.assertNotIn('sk-secret-text', str(data))
        self.assertNotIn('tts-secret', str(data))
        self.assertEqual(len(data['durations']), 3)

    def test_create_list_get_delete(self):
        created = self._create()
        self.assertEqual(created.status_code, 202)
        job = created.json()['job']
        self.assertEqual(job['status'], 'queued')
        self.assertEqual(job['minutes'], 3)

        listed = self.client.get('/podcast/api/jobs').json()
        self.assertEqual(len(listed['items']), 1)
        self.assertEqual(listed['items'][0]['id'], job['id'])
        self.assertNotIn('transcript', listed['items'][0])

        one = self.client.get('/podcast/api/jobs/' + job['id']).json()
        self.assertEqual(one['job']['topic'], '为什么越忙越需要留白')
        self.assertEqual(one['job']['transcript'], [])

        # 排队中的任务不能删；结束之后才允许清理。
        self.assertEqual(
            self.client.delete('/podcast/api/jobs/' + job['id']).status_code, 409)
        storage.podcast_job_update(job['id'], {
            'status': 'failed', 'error': '测试结束', 'finished_at': storage.now_str(),
        })
        deleted = self.client.delete('/podcast/api/jobs/' + job['id'])
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get('/podcast/api/jobs/' + job['id']).status_code, 404)

    def test_create_rejects_bad_input(self):
        self.assertEqual(self._create(topic='').status_code, 400)
        self.assertEqual(self._create(minutes=7).status_code, 400)
        self.assertEqual(self._create(tone='unknown').status_code, 400)

    def test_daily_limit(self):
        os.environ['PODCAST_DAILY_LIMIT'] = '3'
        self.assertEqual(self._create(minutes=3).status_code, 202)
        second = self._create(minutes=3)
        self.assertEqual(second.status_code, 429)
        self.assertIn('额度', second.json()['message'])

    def test_running_job_cannot_be_deleted(self):
        job = self._create().json()['job']
        claimed = storage.podcast_job_claim_next()
        self.assertEqual(claimed['id'], job['id'])
        response = self.client.delete('/podcast/api/jobs/' + job['id'])
        self.assertEqual(response.status_code, 409)

    def test_other_user_cannot_read_job(self):
        job = self._create().json()['job']
        self.assertEqual(storage.podcast_job_get('u2', job['id']), None)

    def test_transcript_and_audio(self):
        job = self._create().json()['job']
        turns = _turns(4)
        storage.podcast_job_update(job['id'], {
            'status': 'succeeded', 'stage': 'done', 'progress': 100,
            'title': '留白测试', 'script': turns, 'audio': 'podcast.mp3',
            'duration_seconds': 61, 'tts_words': 120,
            'finished_at': storage.now_str(),
        })
        directory = podcast._job_dir('u1', job['id'])
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'podcast.mp3').write_bytes(b'ID3' + b'0' * 2000)

        detail = self.client.get('/podcast/api/jobs/' + job['id']).json()['job']
        self.assertEqual(detail['title'], '留白测试')
        self.assertEqual(len(detail['transcript']), 4)
        self.assertTrue(detail['audioUrl'].endswith('/audio'))

        audio = self.client.get('/podcast/api/jobs/' + job['id'] + '/audio')
        self.assertEqual(audio.status_code, 200)
        self.assertEqual(audio.headers['content-type'], 'audio/mpeg')

        text = self.client.get('/podcast/api/jobs/' + job['id'] + '/transcript')
        self.assertEqual(text.status_code, 200)
        self.assertIn('［小唯］', text.text)
        self.assertIn('［刘飞］', text.text)

    def test_expired_jobs_are_cleaned(self):
        job = self._create().json()['job']
        os.environ['PODCAST_TTL_DAYS'] = '1'
        storage.podcast_job_update(job['id'], {
            'status': 'failed', 'error': 'old', 'finished_at': storage.now_str(),
        })
        conn = storage.connect()
        conn.execute('UPDATE podcast_jobs SET created_at = ? WHERE id = ?',
                     ('2000-01-01 00:00:00', job['id']))
        conn.commit()
        conn.close()
        podcast._cleanup_user('u1')
        self.assertIsNone(storage.podcast_job_get('u1', job['id']))


class ExpandTest(_EnvCase):
    class _Resp:
        status_code = 200

        def __init__(self, content):
            self.content = content

        def json(self):
            return {'choices': [{'message': {'content': self.content}}]}

    def test_short_script_is_expanded_once(self):
        script = podcast._normalize_script(
            {'turns': _turns(8, '短句。')}, '主题')
        payload = {'title': '扩写', 'summary': '一句话',
                   'turns': _turns(40, '这是一段扩写后的长解释，包含具体例子和细节。')}
        response = self._Resp(json.dumps(payload, ensure_ascii=False))
        with patch.object(podcast.model_config, 'llm_key', return_value='k'), \
                patch.object(podcast.model_config, 'llm_endpoint',
                             return_value='http://example.invalid'), \
                patch.object(podcast.model_config, 'llm_body',
                             side_effect=lambda body: body), \
                patch.object(podcast.model_config, 'llm_provider',
                             return_value='deepseek'), \
                patch.object(podcast.requests, 'post',
                             return_value=response) as post:
            expanded = podcast._maybe_expand(script, '主题', 'casual', 3, 'model')

        self.assertGreater(expanded['chars'], script['chars'])
        self.assertEqual(post.call_count, 1)

    def test_long_script_skips_expansion(self):
        script = {'title': '够长', 'summary': '', 'chars': 1000,
                  'turns': _turns(40, '这是一段足够长的文字。')}
        with patch.object(podcast.requests, 'post') as post:
            result = podcast._maybe_expand(script, '主题', 'casual', 3, 'model')

        self.assertIs(result, script)
        post.assert_not_called()


class PipelineTest(_EnvCase):
    @unittest.skipUnless(podcast._ffmpeg_exe(), '当前环境没有 ffmpeg')
    def test_synthesis_concatenates_and_encodes(self):
        job_id = 'a' * 32
        job = {'id': job_id, 'user': 'u1', 'topic': '测试', 'tone': 'casual',
               'minutes': 3}

        def fake_to_wav(ffmpeg, src, dest):
            # 每段固定 0.1 秒静音，验证 WAV 拼接和最终 MP3 编码。
            with wave.open(str(dest), 'wb') as writer:
                writer.setnchannels(1)
                writer.setsampwidth(2)
                writer.setframerate(podcast.SAMPLE_RATE)
                writer.writeframes(b'\x00\x00' * 2400)

        script = {'turns': _turns(4)}
        script['turns'][0]['emotion'] = 'happy'
        script['turns'][0]['intensity'] = 4
        with patch.object(podcast, '_to_wav', side_effect=fake_to_wav), \
                patch.object(podcast.volc_tts, 'synthesize',
                             return_value=(b'ID3fake', 10)) as synth:
            output, duration, words = podcast._synthesize_script(job, script)

        self.assertTrue(output.is_file())
        self.assertGreater(output.stat().st_size, 1000)
        self.assertGreater(duration, 0)
        self.assertEqual(words, 40)
        self.assertEqual(synth.call_count, 4)
        first = synth.call_args_list[0].kwargs
        self.assertEqual(first['emotion'], 'happy')
        self.assertEqual(first['intensity'], 4)
        self.assertEqual(first['speed'], 1.03)
        self.assertEqual(first['context'], [podcast.HOSTS['A']['context']])
        self.assertEqual(synth.call_args_list[1].kwargs['speed'], 0.98)
        self.assertFalse((output.parent / 'work').exists())
        shutil.rmtree(podcast._job_dir('u1', job_id), ignore_errors=True)


class StorageTest(_EnvCase):
    def test_recover_running_marks_failed(self):
        job = storage.podcast_job_add('u1', '主题', '', 'casual', 3,
                                      '小唯', '刘飞', 'v1', 'v2', 'm')
        claimed = storage.podcast_job_claim_next()
        self.assertEqual(claimed['id'], job['id'])
        self.assertEqual(storage.podcast_job_recover_running('重启中断'), 1)
        row = storage.podcast_job_get('u1', job['id'])
        self.assertEqual(row['status'], 'failed')
        self.assertEqual(row['stage'], 'failed')
        self.assertIn('重启中断', row['error'])


if __name__ == '__main__':
    unittest.main()
