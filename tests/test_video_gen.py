# -*- coding: utf-8 -*-
# AI 文生视频的单元测试：配置回退、额度账本、参数校验、方舟调用、
# 下载安全、任务恢复和接口隔离。所有网络调用都用假的响应对象替换。
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import requests
from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import model_config  # noqa: E402
from app import storage  # noqa: E402
from app import video_gen as vg  # noqa: E402

_ENV_KEYS = (
    'TB_DB_PATH', 'VIDEO_GEN_DIR', 'ARK_API_KEY', 'ARK_BASE_URL',
    'ARK_IMAGE_MODEL', 'ARK_IMAGE_MODELS', 'ARK_VIDEO_API_KEY',
    'ARK_VIDEO_BASE_URL', 'ARK_VIDEO_MODEL', 'ARK_VIDEO_MODELS',
    'VIDEO_GEN_DAILY_SECONDS', 'VIDEO_GEN_TTL_DAYS', 'VIDEO_GEN_MAX_MB',
    'VIDEO_GEN_MAX_ACTIVE', 'VIDEO_GEN_POLL_TIMEOUT', 'VIDEO_GEN_POLL_INTERVAL',
    'VIDEO_GEN_DOWNLOAD_HOSTS',
)

_PROMPT = '一位面包师把刚出炉的牛角包放进藤篮，清晨面包店，固定镜头，暖色柔光，写实风格'
_MP4 = b'\x00\x00\x00\x18ftypisom' + b'\x00' * 64


class _Resp:
    def __init__(self, status=200, payload=None, text='', headers=None):
        self.status_code = status
        self._payload = payload
        self.text = text
        self.headers = headers or {}

    def json(self):
        if self._payload is None:
            raise ValueError('no json')
        return self._payload

    def close(self):
        pass


class _Stream:
    def __init__(self, status=200, chunks=(_MP4,), headers=None, location=''):
        self.status_code = status
        self._chunks = chunks
        self.headers = dict(headers or {})
        if location:
            self.headers['Location'] = location
        self.headers.setdefault('Content-Type', 'video/mp4')

    def iter_content(self, size):
        for chunk in self._chunks:
            yield chunk

    def close(self):
        pass


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-vgen-')
        self.old = {key: os.environ.get(key) for key in _ENV_KEYS}
        for key in _ENV_KEYS:
            os.environ.pop(key, None)
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        os.environ['VIDEO_GEN_DIR'] = os.path.join(self.tmp, 'video-gen')
        os.environ['ARK_API_KEY'] = 'sk-test-ark'
        storage._ready = False
        storage.connect().close()
        vg._worker_started = False
        vg._recovered = False

    def tearDown(self):
        storage._ready = False
        vg._worker_started = False
        vg._recovered = False
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


def _add(user='u1', seconds=5, limit=None, since='2000-01-01 00:00:00',
         resolution='480p', model=None):
    job, used = storage.video_gen_job_add(
        user, _PROMPT, model or model_config.ark_video_model(), '16:9',
        resolution, seconds, True, False, 0, limit, since)
    return job, used


class ModelConfigTest(_EnvCase):
    def test_default_model_and_key_fallback(self):
        self.assertEqual(model_config.ark_video_model(),
                         'doubao-seedance-2-5-flash-261115')
        self.assertEqual(model_config.ark_video_key(), 'sk-test-ark')
        self.assertEqual(model_config.ark_video_base(),
                         'https://ark.cn-beijing.volces.com/api/v3')
        self.assertTrue(model_config.video_gen_ready())
        self.assertIn('Seedance 2.5 Flash',
                      [m['label'] for m in model_config.ark_video_models()])

    def test_video_key_and_base_override(self):
        os.environ['ARK_VIDEO_API_KEY'] = 'sk-video'
        os.environ['ARK_VIDEO_BASE_URL'] = 'https://video.example/v3/'
        self.assertEqual(model_config.ark_video_key(), 'sk-video')
        self.assertEqual(model_config.ark_video_base(), 'https://video.example/v3')

    def test_model_env_and_allowed_list(self):
        os.environ['ARK_VIDEO_MODEL'] = 'doubao-seedance-x-1'
        os.environ['ARK_VIDEO_MODELS'] = (
            'doubao-seedance-y-1|Y|备注, doubao-seedance-x-1, doubao-seedance-y-1')
        self.assertEqual(model_config.ark_video_model(), 'doubao-seedance-x-1')
        ids = [m['id'] for m in model_config.ark_video_models()]
        self.assertEqual(ids, ['doubao-seedance-y-1', 'doubao-seedance-x-1'])
        # 默认模型不在清单里时自动补到第一项。
        os.environ['ARK_VIDEO_MODEL'] = 'doubao-seedance-z-1'
        self.assertEqual(model_config.ark_video_models()[0]['id'],
                         'doubao-seedance-z-1')
        self.assertTrue(model_config.ark_video_model_allowed('doubao-seedance-y-1'))
        self.assertFalse(model_config.ark_video_model_allowed('unknown'))

    def test_missing_hint_never_leaks_key(self):
        os.environ.pop('ARK_API_KEY', None)
        self.assertFalse(model_config.video_gen_ready())
        hint = model_config.video_gen_missing_hint()
        self.assertIn('ARK_VIDEO_API_KEY', hint)
        self.assertNotIn('sk-test-ark', hint)


class StorageTest(_EnvCase):
    def test_add_get_list_and_isolation(self):
        job, used = _add()
        self.assertEqual(used, 0)
        self.assertEqual(job['status'], 'queued')
        self.assertIsNone(storage.video_gen_job_get('u2', job['id']))
        self.assertEqual(storage.video_gen_job_get('u1', job['id'])['prompt'], _PROMPT)
        self.assertEqual([r['id'] for r in storage.video_gen_job_list('u1')], [job['id']])
        self.assertEqual(storage.video_gen_job_list('u2'), [])
        self.assertEqual(storage.video_gen_seconds_since(
            'u1', '2000-01-01 00:00:00'), 5)

    def test_daily_limit_is_atomic_and_never_refunds(self):
        first, used = _add(seconds=30, limit=60)
        self.assertIsNotNone(first)
        self.assertEqual(used, 0)
        second, used = _add(seconds=30, limit=60)
        self.assertIsNotNone(second)
        self.assertEqual(used, 30)
        third, used = _add(seconds=10, limit=60)
        self.assertIsNone(third)
        self.assertEqual(used, 60)
        self.assertEqual(storage.video_gen_seconds_since(
            'u1', '2000-01-01 00:00:00'), 60)
        # 删除任务不返还额度。
        storage.video_gen_job_update(first['id'], {'status': 'succeeded'})
        self.assertEqual(storage.video_gen_job_delete_finished('u1', first['id']), 1)
        self.assertEqual(storage.video_gen_seconds_since(
            'u1', '2000-01-01 00:00:00'), 60)

    def test_claim_update_counts_and_whitelist(self):
        job, _ = _add()
        self.assertEqual(storage.video_gen_job_active_count('u1'), 1)
        self.assertEqual(storage.video_gen_job_queued_count('u1'), 1)
        claimed = storage.video_gen_job_claim_next()
        self.assertEqual(claimed['id'], job['id'])
        self.assertEqual(claimed['status'], 'running')
        self.assertEqual(storage.video_gen_job_queued_count('u1'), 0)
        self.assertIsNone(storage.video_gen_job_claim_next())

        storage.video_gen_job_update(job['id'], {
            'remote_task_id': 'cgt-123', 'bogus': 'ignored',
        })
        stored = storage.video_gen_job_get('u1', job['id'])
        self.assertEqual(stored['remote_task_id'], 'cgt-123')
        self.assertNotIn('bogus', stored)

    def test_recover_running_reuses_remote_id(self):
        with_remote, _ = _add()
        without_remote, _ = _add()
        storage.video_gen_job_claim_next()
        storage.video_gen_job_update(with_remote['id'],
                                     {'remote_task_id': 'cgt-keep'})
        other = storage.video_gen_job_claim_next()
        self.assertEqual(other['id'], without_remote['id'])

        result = storage.video_gen_job_recover_running('重启中断')
        self.assertEqual(result, {'requeued': 1, 'failed': 1})
        kept = storage.video_gen_job_get('u1', with_remote['id'])
        self.assertEqual(kept['status'], 'queued')
        self.assertEqual(kept['stage'], 'resuming')
        self.assertEqual(kept['remote_task_id'], 'cgt-keep')
        lost = storage.video_gen_job_get('u1', without_remote['id'])
        self.assertEqual(lost['status'], 'failed')
        self.assertIn('重启中断', lost['error'])

        claimed = storage.video_gen_job_claim_next()
        self.assertEqual(claimed['remote_task_id'], 'cgt-keep')

    def test_running_cannot_be_deleted_and_expiry_only_terminal(self):
        job, _ = _add()
        storage.video_gen_job_claim_next()
        self.assertEqual(storage.video_gen_job_delete_finished('u1', job['id']), 0)

        queue_job, _ = _add()
        storage.video_gen_job_update(job['id'], {'status': 'succeeded'})
        conn = storage.connect()
        conn.execute('UPDATE video_gen_jobs SET created_at = ? WHERE id = ?',
                     ('2000-01-01 00:00:00', job['id']))
        conn.execute('UPDATE video_gen_jobs SET created_at = ? WHERE id = ?',
                     ('2000-01-01 00:00:00', queue_job['id']))
        conn.commit()
        conn.close()
        expired = storage.video_gen_job_expired('u1', '2001-01-01 00:00:00')
        self.assertEqual([r['id'] for r in expired], [job['id']])


class ValidationTest(_EnvCase):
    def test_defaults(self):
        data = vg._clean_job_body({'prompt': _PROMPT})
        self.assertEqual(data['ratio'], '16:9')
        self.assertEqual(data['resolution'], '480p')
        self.assertEqual(data['duration'], 5)
        self.assertTrue(data['generate_audio'])
        self.assertFalse(data['watermark'])
        self.assertEqual(data['seed'], 0)
        self.assertEqual(data['model'], model_config.ark_video_model())

    def test_bools_and_seed(self):
        data = vg._clean_job_body({
            'prompt': _PROMPT, 'generateAudio': 'false', 'watermark': '1',
            'seed': '42', 'resolution': '720P', 'duration': '10',
        })
        self.assertFalse(data['generate_audio'])
        self.assertTrue(data['watermark'])
        self.assertEqual(data['seed'], 42)
        self.assertEqual(data['resolution'], '720p')
        self.assertEqual(data['duration'], 10)

    def test_rejections(self):
        bad = [
            {}, {'prompt': '太短'},
            {'prompt': 'x' * (vg.MAX_PROMPT + 1)},
            {'prompt': _PROMPT, 'ratio': '2:1'},
            {'prompt': _PROMPT, 'resolution': '1080p'},
            {'prompt': _PROMPT, 'duration': 7},
            {'prompt': _PROMPT, 'duration': 'abc'},
            {'prompt': _PROMPT, 'model': 'not-allowed'},
            {'prompt': _PROMPT, 'seed': -1},
            {'prompt': _PROMPT, 'seed': 2147483648},
            {'prompt': _PROMPT, 'generateAudio': 'maybe'},
        ]
        for body in bad:
            with self.subTest(body=body):
                with self.assertRaises(ValueError):
                    vg._clean_job_body(body)
        with self.assertRaises(ValueError):
            vg._clean_job_body([])


class ArkCallTest(_EnvCase):
    def test_create_body_and_task_id(self):
        with patch.object(vg.requests, 'post',
                          return_value=_Resp(payload={'id': 'cgt-1'})) as post:
            task_id = vg._ark_create({
                'prompt': _PROMPT, 'model': model_config.ark_video_model(),
                'resolution': '720p', 'ratio': '9:16', 'duration': 10,
                'generate_audio': True, 'watermark': False, 'seed': 7,
            })
        self.assertEqual(task_id, 'cgt-1')
        body = post.call_args.kwargs['json']
        self.assertEqual(body['content'][0]['text'], _PROMPT)
        self.assertEqual(body['resolution'], '720p')
        self.assertEqual(body['duration'], 10)
        self.assertEqual(body['seed'], 7)
        self.assertEqual(body['output_format'], 'mp4')
        self.assertEqual(post.call_args.kwargs['headers']['Authorization'],
                         'Bearer sk-test-ark')

    def test_create_omits_zero_seed_and_accepts_nested_id(self):
        with patch.object(vg.requests, 'post',
                          return_value=_Resp(payload={'data': {'task_id': 't-2'}})) as post:
            self.assertEqual(vg._ark_create({'prompt': _PROMPT, 'seed': 0}), 't-2')
        self.assertNotIn('seed', post.call_args.kwargs['json'])

    def test_create_errors(self):
        with patch.object(vg.requests, 'post',
                          return_value=_Resp(401, {'error': {'message': 'bad key'}})):
            with self.assertRaises(vg.VideoGenError) as ctx:
                vg._ark_create({'prompt': _PROMPT})
        self.assertIn('鉴权失败', str(ctx.exception))

        with patch.object(vg.requests, 'post', side_effect=requests.Timeout('slow')):
            with self.assertRaises(vg.VideoGenError) as ctx:
                vg._ark_create({'prompt': _PROMPT})
        self.assertIn('核对', str(ctx.exception))

        with patch.object(vg.requests, 'post',
                          return_value=_Resp(payload={'id': 'bad id!'})):
            with self.assertRaises(vg.VideoGenError):
                vg._ark_create({'prompt': _PROMPT})

    def test_query_retry_and_fatal(self):
        with patch.object(vg.requests, 'get', return_value=_Resp(503, {})):
            with self.assertRaises(vg._QueryRetry):
                vg._ark_query('cgt-1')
        with patch.object(vg.requests, 'get', return_value=_Resp(404, {})):
            with self.assertRaises(vg.VideoGenError):
                vg._ark_query('cgt-1')
        with patch.object(vg.requests, 'get',
                          return_value=_Resp(payload={'status': 'running'})):
            self.assertEqual(vg._ark_query('cgt-1')['status'], 'running')

    def test_video_url_variants(self):
        self.assertEqual(vg._video_url_from(
            {'content': {'video_url': 'a'}}), 'a')
        self.assertEqual(vg._video_url_from(
            {'content': [{'url': 'b'}]}), 'b')
        self.assertEqual(vg._video_url_from({'data': {'video_url': 'c'}}), 'c')
        self.assertEqual(vg._video_url_from({'output': {'url': 'd'}}), 'd')
        self.assertEqual(vg._video_url_from({'status': 'succeeded'}), '')

    def test_failure_text(self):
        self.assertIn('审核', vg._failure_text('Sensitive content detected'))
        self.assertIn('余额', vg._failure_text('Insufficient balance'))
        self.assertIn('方舟生成失败', vg._failure_text('something else'))

    def test_poll_success_retry_and_failure(self):
        job, _ = _add()
        with patch.object(vg, '_ark_query',
                          return_value={'status': 'succeeded',
                                        'content': {'video_url': 'https://x'}}):
            self.assertEqual(vg._poll_remote(job, 'cgt-1'), 'https://x')

        with patch.object(vg, '_ark_query', side_effect=[
                vg._QueryRetry('temporary'),
                {'status': 'succeeded', 'content': {'video_url': 'https://y'}}]):
            with patch.object(vg.time, 'sleep', lambda _s: None):
                self.assertEqual(vg._poll_remote(job, 'cgt-1'), 'https://y')

        with patch.object(vg, '_ark_query', return_value={
                'status': 'failed', 'error': {'code': 'SensitiveContent'}}):
            with self.assertRaises(vg.VideoGenError) as ctx:
                vg._poll_remote(job, 'cgt-1')
        self.assertIn('审核', str(ctx.exception))

        with patch.object(vg, '_poll_timeout', return_value=0):
            with patch.object(vg, '_ark_query', return_value={'status': 'running'}):
                with self.assertRaises(vg.VideoGenError) as ctx:
                    vg._poll_remote(job, 'cgt-1')
        self.assertIn('超时', str(ctx.exception))


class DownloadTest(_EnvCase):
    def test_url_rules(self):
        for url in ('http://volces.com/a.mp4',
                    'https://user:pass@volces.com/a.mp4',
                    'https://evil.example/a.mp4'):
            with self.subTest(url=url):
                with self.assertRaises(vg.VideoGenError):
                    vg._assert_download_url(url)
        with self.assertRaises(vg.VideoGenError):
            vg._assert_public_host('localhost')

    def test_download_success_and_cleanup(self):
        dest = Path(self.tmp) / 'out.mp4'
        with patch.object(vg, '_assert_public_host', lambda _h: None):
            with patch.object(vg.requests, 'get', return_value=_Stream()):
                size = vg._download_video('https://volces.com/a.mp4', dest)
        self.assertEqual(size, len(_MP4))
        self.assertEqual(dest.read_bytes(), _MP4)
        self.assertFalse(dest.with_name('out.mp4.part').exists())

    def test_download_rejects_bad_type_and_size(self):
        dest = Path(self.tmp) / 'out.mp4'
        with patch.object(vg, '_assert_public_host', lambda _h: None):
            with patch.object(vg.requests, 'get', return_value=_Stream(
                    headers={'Content-Type': 'text/html'})):
                with self.assertRaises(vg.VideoGenError) as ctx:
                    vg._download_video('https://volces.com/a.mp4', dest)
        self.assertIn('非视频', str(ctx.exception))

        os.environ['VIDEO_GEN_MAX_MB'] = '50'
        with patch.object(vg, '_assert_public_host', lambda _h: None):
            with patch.object(vg, '_max_bytes', return_value=10):
                with patch.object(vg.requests, 'get', return_value=_Stream(
                        headers={'Content-Type': 'video/mp4',
                                 'Content-Length': '100'})):
                    with self.assertRaises(vg.VideoGenError) as ctx:
                        vg._download_video('https://volces.com/a.mp4', dest)
        self.assertIn('上限', str(ctx.exception))
        self.assertFalse(dest.exists())


class WorkerTest(_EnvCase):
    def test_process_job_success_writes_file_and_history(self):
        job, _ = _add(seconds=5)
        job = storage.video_gen_job_claim_next()

        def fake_download(_url, dest):
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(_MP4)
            return len(_MP4)

        with patch.object(vg, '_ark_create', return_value='cgt-new'), \
                patch.object(vg, '_poll_remote', return_value='https://volces.com/v.mp4'), \
                patch.object(vg, '_download_video', side_effect=fake_download):
            vg._process_job(job)

        stored = storage.video_gen_job_get('u1', job['id'])
        self.assertEqual(stored['status'], 'succeeded')
        self.assertEqual(stored['remote_task_id'], 'cgt-new')
        self.assertEqual(stored['file_size'], len(_MP4))
        self.assertTrue((vg._job_dir('u1', job['id']) / 'output.mp4').is_file())
        conn = storage.connect()
        row = conn.execute("SELECT title FROM history WHERE tool = 'video-gen' "
                           'AND user = ?', ('u1',)).fetchone()
        conn.close()
        self.assertIsNotNone(row)
        self.assertEqual(row['title'], _PROMPT[:80])

    def test_resume_only_queries_never_recreates(self):
        job, _ = _add()
        job = storage.video_gen_job_claim_next()
        storage.video_gen_job_update(job['id'], {'remote_task_id': 'cgt-old'})
        job['remote_task_id'] = 'cgt-old'

        def fake_download(_url, dest):
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(_MP4)
            return len(_MP4)

        with patch.object(vg, '_ark_create') as create, \
                patch.object(vg, '_poll_remote',
                             return_value='https://volces.com/v.mp4') as poll, \
                patch.object(vg, '_download_video', side_effect=fake_download):
            vg._process_job(job)
        create.assert_not_called()
        self.assertEqual(poll.call_args.args[1], 'cgt-old')


class ApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        app = FastAPI()
        app.include_router(vg.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)
        for target, value in (
                ('_ensure_worker', lambda: None),
                ('_cleanup_user', lambda _user: None)):
            patcher = patch.object(vg, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.ready = patch.object(vg.model_config, 'video_gen_ready',
                                  return_value=True)
        self.ready.start()
        self.addCleanup(self.ready.stop)

    def _create(self, **extra):
        body = {'prompt': _PROMPT}
        body.update(extra)
        return self.client.post('/video-gen/api/jobs', json=body)

    def test_page_and_status(self):
        page = self.client.get('/video-gen')
        self.assertEqual(page.status_code, 200)
        for key in ('fSubject', 'fAction', 'healthScore', 'ratioGroup',
                    'durationGroup', 'historyList'):
            self.assertIn('id="%s"' % key, page.text)
        self.assertIn('/static/video-gen.js', page.text)

        status = self.client.get('/video-gen/api/status')
        self.assertEqual(status.status_code, 200)
        data = status.json()
        self.assertTrue(data['ready'])
        self.assertEqual(data['dailyLimit'], 60)
        self.assertEqual(data['remainingSeconds'], 60)
        self.assertEqual(data['durations'], list(vg.DURATIONS))
        self.assertEqual([r['key'] for r in data['resolutions']], ['480p', '720p'])
        self.assertNotIn('sk-test-ark', status.text)

    def test_not_ready_returns_503(self):
        with patch.object(vg.model_config, 'video_gen_ready', return_value=False):
            resp = self._create()
        self.assertEqual(resp.status_code, 503)
        self.assertIn('ARK_VIDEO_API_KEY', resp.json()['message'])

    def test_create_202_hides_remote_id(self):
        resp = self._create(resolution='720p', duration=10, seed=3)
        self.assertEqual(resp.status_code, 202)
        job = resp.json()['job']
        self.assertEqual(job['status'], 'queued')
        self.assertEqual(job['resolution'], '720p')
        self.assertEqual(job['duration'], 10)
        self.assertEqual(job['seed'], 3)
        self.assertEqual(job['file'], {})
        self.assertNotIn('remote_task_id', job)
        self.assertNotIn('remote_task_id', resp.text)
        self.assertEqual(storage.video_gen_seconds_since(
            'u1', '2000-01-01 00:00:00'), 10)

    def test_invalid_returns_400(self):
        resp = self._create(duration=7)
        self.assertEqual(resp.status_code, 400)
        self.assertFalse(resp.json()['ok'])

    def test_quota_429_and_delete_does_not_refund(self):
        os.environ['VIDEO_GEN_DAILY_SECONDS'] = '5'
        first = self._create(duration=5)
        self.assertEqual(first.status_code, 202)
        second = self._create(duration=5)
        self.assertEqual(second.status_code, 429)
        self.assertIn('额度不够', second.json()['message'])

        job_id = first.json()['job']['id']
        self.assertEqual(self.client.delete('/video-gen/api/jobs/' + job_id).status_code,
                         409)
        storage.video_gen_job_update(job_id, {'status': 'succeeded'})
        self.assertEqual(self.client.delete('/video-gen/api/jobs/' + job_id).status_code,
                         200)
        status = self.client.get('/video-gen/api/status').json()
        self.assertEqual(status['usedToday'], 5)
        self.assertEqual(status['remainingSeconds'], 0)

    def test_active_limit_409(self):
        os.environ['VIDEO_GEN_MAX_ACTIVE'] = '1'
        self.assertEqual(self._create().status_code, 202)
        self.assertEqual(self._create().status_code, 409)

    def test_isolation_list_get_and_file(self):
        created = self._create().json()['job']
        job_id = created['id']
        storage.video_gen_job_update(job_id, {
            'status': 'succeeded', 'file_name': 'output.mp4', 'file_size': len(_MP4),
        })
        folder = vg._job_dir('u1', job_id)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / 'output.mp4').write_bytes(_MP4)

        listing = self.client.get('/video-gen/api/jobs').json()
        self.assertEqual([row['id'] for row in listing['items']], [job_id])
        self.assertEqual(listing['items'][0]['file']['name'],
                         'video-gen-%s.mp4' % job_id[:8])

        file_resp = self.client.get('/video-gen/api/jobs/%s/file' % job_id)
        self.assertEqual(file_resp.status_code, 200)
        self.assertEqual(file_resp.content, _MP4)
        self.assertEqual(file_resp.headers['content-type'], 'video/mp4')
        self.assertIn('inline', file_resp.headers['content-disposition'])

        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/video-gen/api/jobs').json()['items'], [])
        self.assertEqual(self.client.get(
            '/video-gen/api/jobs/' + job_id).status_code, 404)
        self.assertEqual(self.client.get(
            '/video-gen/api/jobs/%s/file' % job_id).status_code, 404)
        self.assertEqual(self.client.delete(
            '/video-gen/api/jobs/' + job_id).status_code, 404)

    def test_bad_job_id_and_missing_file(self):
        self.assertEqual(self.client.get(
            '/video-gen/api/jobs/../../etc/passwd').status_code, 404)
        self.assertEqual(self.client.get(
            '/video-gen/api/jobs/%s/file' % ('a' * 32)).status_code, 404)
        created = self._create().json()['job']
        self.assertEqual(self.client.get(
            '/video-gen/api/jobs/%s/file' % created['id']).status_code, 404)


if __name__ == '__main__':
    unittest.main()
