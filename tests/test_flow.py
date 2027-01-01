# -*- coding: utf-8 -*-
"""语音工作流：计划解析 / 页面 / 计划记录 CRUD / 入口。"""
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

from app import flow  # noqa: E402
from app import overview  # noqa: E402
from app import storage  # noqa: E402
from app import voice_nav  # noqa: E402


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-flow-')
        self.old = os.environ.get('TB_DB_PATH')
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        storage._ready = False
        storage.connect().close()

    def tearDown(self):
        storage._ready = False
        if self.old is None:
            os.environ.pop('TB_DB_PATH', None)
        else:
            os.environ['TB_DB_PATH'] = self.old
        shutil.rmtree(self.tmp, ignore_errors=True)


def _make_app(user_ref):
    app = FastAPI()
    app.include_router(flow.router)

    @app.middleware('http')
    async def _user(request, call_next):
        request.state.user = user_ref['name']
        return await call_next(request)

    return TestClient(app)


class PlanTest(unittest.TestCase):
    def test_research_scene_and_topic(self):
        data = flow.plan('帮我查一下最近 AI 编程工具的趋势，写一篇公众号文章')
        self.assertTrue(data['ok'])
        self.assertTrue(data['matched'])
        self.assertEqual(data['scene'], 'research_article')
        self.assertIn('AI 编程工具', data['slots']['topic'])
        self.assertTrue(data['steps'])
        self.assertEqual(data['artifact'], '研究记录 + 文章')

    def test_podcast_scene_extracts_text(self):
        data = flow.plan('把这段话做成三分钟的双人播客：先做五分钟，再决定要不要放弃')
        self.assertEqual(data['scene'], 'text_podcast')
        self.assertEqual(data['slots']['text'], '先做五分钟，再决定要不要放弃')
        self.assertFalse(data['questions'])

    def test_notes_scene_keeps_range(self):
        data = flow.plan('把最近一周的笔记整理成周报')
        self.assertEqual(data['scene'], 'notes_weekly')
        self.assertEqual(data['slots']['range'], '最近一周')

    def test_explicit_scene_wins(self):
        data = flow.plan('随便说一段话', 'text_podcast')
        self.assertEqual(data['scene'], 'text_podcast')
        self.assertEqual(data['slots']['text'], '随便说一段话')

    def test_unknown_text_gets_no_scene(self):
        data = flow.plan('今天天气还可以')
        self.assertEqual(data['scene'], '')
        self.assertFalse(data['matched'])
        self.assertEqual(data['steps'], [])

    def test_too_short_raises(self):
        with self.assertRaises(flow.FlowError):
            flow.plan('嗯')


class ApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        self.client = _make_app(self.user)

    def test_page_has_flow_ui(self):
        resp = self.client.get('/flow')
        self.assertEqual(resp.status_code, 200)
        for token in ('id="flowText"', 'id="micBtn"', 'id="sceneGrid"',
                      'id="planBody"', 'id="recordList"',
                      '/static/flow.js?v=1', '/static/asr.js?v=3'):
            self.assertIn(token, resp.text)

    def test_status_lists_scenes(self):
        data = self.client.get('/flow/api/status').json()
        self.assertTrue(data['ok'])
        keys = [scene['key'] for scene in data['scenes']]
        self.assertEqual(keys, ['research_article', 'text_podcast', 'notes_weekly'])
        self.assertEqual(data['caps']['textMax'], 600)
        self.assertIn('llm', data['ready'])

    def test_plan_api(self):
        resp = self.client.post('/flow/api/plan', json={
            'text': '帮我查一下 AI 编程工具的趋势，写一篇文章'})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['scene'], 'research_article')

    def test_record_create_list_delete(self):
        resp = self.client.post('/flow/api/records', json={
            'text': '把这段话做成三分钟的双人播客：先做五分钟',
            'scene': 'text_podcast'})
        self.assertEqual(resp.status_code, 200, resp.text)
        item = resp.json()['item']
        self.assertEqual(item['scene'], 'text_podcast')
        self.assertTrue(item['id'])

        listing = self.client.get('/flow/api/records').json()
        self.assertEqual(len(listing['items']), 1)
        self.assertEqual(listing['items'][0]['id'], item['id'])

        # 另一个账号看不到，也删不掉。
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/flow/api/records').json()['items'], [])
        self.assertEqual(
            self.client.delete('/flow/api/records/%s' % item['id']).status_code,
            404)
        self.user['name'] = 'u1'
        deleted = self.client.delete('/flow/api/records/%s' % item['id'])
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get('/flow/api/records').json()['items'], [])

    def test_record_requires_scene(self):
        resp = self.client.post('/flow/api/records', json={
            'text': '今天天气还可以'})
        self.assertEqual(resp.status_code, 400)


class EntryTest(unittest.TestCase):
    def test_home_card_and_voice_nav(self):
        with open(os.path.join(_BASE, 'templates', 'home.html'),
                  encoding='utf-8') as handle:
            home = handle.read()
        self.assertIn('href="/flow"', home)
        self.assertIn('语音工作流', home)

        matched = voice_nav.match('打开工作流')
        self.assertEqual(matched['action'], 'open')
        self.assertEqual(matched['path'], '/flow')
        self.assertEqual(overview.TOOL_META['flow']['name'], '语音工作流')


if __name__ == '__main__':
    unittest.main()
