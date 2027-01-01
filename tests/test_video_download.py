# -*- coding: utf-8 -*-
# 独立视频下载工具测试：页面、状态、解析、转发、鉴权和小红书短链回退。
# RedFox 与视频上游全部 mock，不联网、不产生真实费用。
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import content_lab  # noqa: E402
from app import storage  # noqa: E402
from app import video_download  # noqa: E402

_KEYS = ('TB_DB_PATH', 'REDFOX_API_KEY', 'CONTENT_LAB_DAILY_BUDGET')


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-video-download-')
        self.old = {key: os.environ.get(key) for key in _KEYS}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        os.environ['REDFOX_API_KEY'] = 'test-key'
        os.environ.pop('CONTENT_LAB_DAILY_BUDGET', None)
        storage._ready = False
        storage.connect().close()
        content_lab._DOWNLOAD_JOBS.clear()
        content_lab._DOWNLOAD_BUSY.clear()

    def tearDown(self):
        content_lab._DOWNLOAD_JOBS.clear()
        content_lab._DOWNLOAD_BUSY.clear()
        storage._ready = False
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


class _FakeUpstream:
    def __init__(self, url='https://cdn.example.com/video.mp4', body=b'abc'):
        self.url = url
        self.status_code = 200
        self._body = body
        self.headers = {
            'content-type': 'video/mp4',
            'content-length': str(len(body)),
        }
        self.closed = False

    def iter_content(self, chunk_size=0):
        yield self._body

    def close(self):
        self.closed = True


class _ApiCase(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        app = FastAPI()
        app.include_router(video_download.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)


class PageTest(_EnvCase):
    def test_page_served(self):
        app = FastAPI()
        app.include_router(video_download.router)
        client = TestClient(app)
        resp = client.get('/video-download')
        self.assertEqual(resp.status_code, 200)
        for part in ('视频下载', '/static/video-download.js', '/static/theme.js',
                     'tb-mount', 'id="downloadForm"', 'id="downloadUrl"',
                     'id="downloadResult"', 'id="statusBanner"'):
            self.assertIn(part, resp.text)
        for gone in ('今日 ¥', 'budgetPill', 'downloadCostHint', '粘贴作品链接或完整分享文案',
                     '可以直接粘贴分享文案', 'RedFox 下载解析约', '识别出平台后调用 RedFox',
                     '只解析公开作品'):
            self.assertNotIn(gone, resp.text)


class StatusTest(_ApiCase):
    def test_status_shape(self):
        resp = self.client.get('/video-download/api/status')
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ready'])
        self.assertEqual(data['downloadCost'], 0.06)
        self.assertEqual(data['downloadMaxMb'], 2048)
        self.assertEqual({row['id'] for row in data['downloadPlatforms']},
                         {'douyin', 'bilibili', 'xiaohongshu', 'kuaishou',
                          'shipinhao', 'weibo'})
        self.assertIn('budget', data)

    def test_status_without_key(self):
        os.environ.pop('REDFOX_API_KEY', None)
        data = self.client.get('/video-download/api/status').json()
        self.assertFalse(data['ready'])
        self.assertIn('RedFox', data['missing'])


class ParseTest(_ApiCase):
    SHARE_URL = 'https://www.douyin.com/video/7351234567890123456'

    def test_parse_and_download(self):
        payload = {
            'videoUrl': 'https://cdn.example.com/v.mp4?sig=1',
            'cover': 'https://cdn.example.com/a.jpg',
            'title': '测试视频',
            'durationSeconds': 12,
        }
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=payload) as post:
            resp = self.client.post('/video-download/api/parse',
                                    json={'url': self.SHARE_URL})
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertEqual(body['platform'], 'douyin')
        self.assertEqual(body['cost'], 0.06)
        self.assertTrue(body['downloadUrl'].startswith('/video-download/api/file/'))
        self.assertEqual(post.call_args[0][1], {'url': self.SHARE_URL})

        upstream = _FakeUpstream()
        with mock.patch.object(content_lab.requests, 'get',
                               return_value=upstream) as get:
            file_resp = self.client.get(body['downloadUrl'])
        self.assertEqual(file_resp.status_code, 200, file_resp.text)
        self.assertEqual(file_resp.content, b'abc')
        self.assertEqual(file_resp.headers['accept-ranges'], 'bytes')
        self.assertEqual(get.call_args[0][0], 'https://cdn.example.com/v.mp4?sig=1')

    def test_xhs_short_link_falls_back_to_original(self):
        short = 'https://xhslink.cn/a/AbCd1234'
        with mock.patch.object(content_lab, '_expand_short',
                               return_value='https://www.xiaohongshu.com'), \
                mock.patch.object(content_lab.redfox_client, 'post',
                                  return_value={'videoUrl':
                                                'https://cdn.example.com/x.mp4'}) as post:
            resp = self.client.post('/video-download/api/parse',
                                    json={'text': '小红书分享 ' + short + '，复制打开'})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['platform'], 'xiaohongshu')
        self.assertEqual(post.call_args[0][0],
                         '/story/api/parseWork/videoDownload/xhs')
        # 展开落到首页时，不能把首页链接交给 RedFox。
        self.assertEqual(post.call_args[0][1], {'url': short})

    def test_parse_errors_and_auth(self):
        with mock.patch.object(content_lab.redfox_client, 'post') as post:
            resp = self.client.post('/video-download/api/parse', json={
                'url': 'https://www.youtube.com/watch?v=abc123def45'})
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(post.call_count, 0)

        self.user['name'] = 'u2'
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value={'videoUrl':
                                             'https://cdn.example.com/v.mp4'}):
            body = self.client.post('/video-download/api/parse',
                                    json={'url': self.SHARE_URL}).json()
        self.user['name'] = 'u1'
        self.assertEqual(self.client.get(body['downloadUrl']).status_code, 404)

        app = FastAPI()
        app.include_router(video_download.router)
        anon = TestClient(app)
        self.assertEqual(anon.get('/video-download/api/status').status_code, 401)
        self.assertEqual(anon.post('/video-download/api/parse',
                                   json={'url': self.SHARE_URL}).status_code, 401)


if __name__ == '__main__':
    unittest.main()
