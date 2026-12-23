# -*- coding: utf-8 -*-
# 睡前打烊：页面不再内置噪音，只播放用户上传的音频。
import os
import shutil
import sys
import tempfile
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

import overview  # noqa: E402
import sleep_tool  # noqa: E402
import storage  # noqa: E402


class SleepTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-sleep-')
        self.db = os.path.join(self.tmp, 'app.db')
        self.old_db = os.environ.get('TB_DB_PATH')
        os.environ['TB_DB_PATH'] = self.db
        storage._ready = False
        storage.connect().close()

        app = FastAPI()
        app.include_router(sleep_tool.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = 'u1'
            return await call_next(request)

        self.client = TestClient(app)

    def tearDown(self):
        storage._ready = False
        if self.old_db is None:
            os.environ.pop('TB_DB_PATH', None)
        else:
            os.environ['TB_DB_PATH'] = self.old_db
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _upload(self):
        response = self.client.post(
            '/sleep/api/audio',
            files={'file': ('睡前音频.mp3', b'ID3' + b'\x00' * 200, 'audio/mpeg')},
            data={'title': '睡前音频'},
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()['item']

    def test_page_only_has_uploaded_audio(self):
        page = self.client.get('/sleep')
        self.assertEqual(page.status_code, 200)
        self.assertIn('上传音频', page.text)
        self.assertIn('今晚听什么', page.text)
        self.assertIn('我的音频', page.text)
        for noise in ('白噪音', '粉红噪音', '棕噪音', '溪流', '细雨', '风扇', '海浪'):
            self.assertNotIn(noise, page.text)

    def test_preset_is_always_library(self):
        audio = self._upload()
        response = self.client.post('/sleep/api/presets', json={
            'name': '睡前 30 分钟',
            'base_type': 'white',
            'base_level': 80,
            'ambience_type': 'stream',
            'ambience_level': 58,
            'audio_id': audio['id'],
            'audio_title': audio['title'],
            'duration': 30,
            'fade': 10,
            'volume': 65,
        })
        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()['item']['payload']
        self.assertEqual(payload['ambience_type'], 'library')
        self.assertEqual(payload['audio_id'], audio['id'])
        self.assertEqual(payload['audio_title'], '睡前音频')
        self.assertNotIn('base_type', payload)
        self.assertNotIn('base_level', payload)
        self.assertNotIn('ambience_level', payload)

    def test_preset_requires_uploaded_audio(self):
        response = self.client.post('/sleep/api/presets', json={
            'name': '没有音频', 'audio_id': 0,
        })
        self.assertEqual(response.status_code, 409)
        self.assertIn('音频', response.json()['message'])

    def test_preset_without_audio_title_uses_upload_title(self):
        audio = self._upload()
        response = self.client.post('/sleep/api/presets', json={
            'name': '自动补标题', 'audio_id': audio['id'],
        })
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['item']['payload']['audio_title'], '睡前音频')

    def test_overview_only_shows_audio(self):
        payload = {'audio_title': '睡前音频', 'duration': 30, 'fade': 10, 'volume': 65}
        self.assertEqual(overview._excerpt('sleep', payload), '睡前音频 · 30 分钟')
        fields = overview._detail('sleep', payload)
        labels = [item.split('：', 1)[0] for item in fields]
        self.assertIn('音频', labels)
        self.assertNotIn('底噪', labels)
        self.assertNotIn('环境声', labels)


if __name__ == '__main__':
    unittest.main()
