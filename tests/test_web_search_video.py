# -*- coding: utf-8 -*-
"""联网搜索的视频热点通道：来源合并、失败降级、来源映射。"""
import json
import unittest
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import web_search

VIDEO_ITEM = {
    'platform': 'xiaohongshu',
    'platformLabel': '小红书',
    'itemId': 'note-1',
    'title': '为什么我们总在拖延',
    'desc': '把手机放到另一个房间，先做五分钟。',
    'url': 'https://www.xiaohongshu.com/explore/note-1',
    'author': '小林',
    'followers': 23000,
    'metrics': {'likes': 12000, 'comments': 340, 'collects': 800, 'shares': 90},
    'publishedAt': '2026-12-10 20:00',
    'score': 78.5,
    'reasons': ['公开互动约 1.2万'],
}


def _make_client(user_ref):
    app = FastAPI()
    app.include_router(web_search.router)

    @app.middleware('http')
    async def _user(request, call_next):
        request.state.user = user_ref['name']
        return await call_next(request)

    return TestClient(app)


def _events(resp):
    out = []
    for block in resp.text.split('\n\n'):
        for line in block.split('\n'):
            if line.startswith('data:'):
                try:
                    out.append(json.loads(line[5:].strip()))
                except ValueError:
                    pass
    return out


class VideoChannelTest(unittest.TestCase):
    def setUp(self):
        web_search._RATE.clear()
        self.user = {'name': 'u1'}
        self.client = _make_client(self.user)

    def _post(self, video=True):
        with mock.patch.object(web_search, 'iqs_api_key', return_value='k'), \
                mock.patch.object(web_search, 'iqs_search', return_value=([{
                    'rank': 1, 'title': '网页来源', 'url': 'https://example.com/a',
                    'host': 'example.com', 'kind': 'web', 'quality': '综合网络',
                    'snippet': '网页摘要', 'main_text': '网页正文',
                }], {'engine': 'x', 'knowledge_label': '综合网络'})), \
                mock.patch.object(web_search.redfox_hot, 'ready', return_value=True), \
                mock.patch.object(web_search.redfox_hot, 'search',
                                  return_value=([VIDEO_ITEM], {
                                      'platforms': ['小红书'], 'cost': 0.06,
                                      'cached': [], 'errors': [],
                                  })), \
                mock.patch.object(web_search, '_stream_llm',
                                  return_value=iter([{'t': '总结'}])), \
                mock.patch.object(web_search, '_save_record', return_value=9):
            return self.client.post('/web-search/api/search', json={
                'query': '怎么解决拖延', 'mode': 'quick', 'time_range': 'NoLimit',
                'knowledge': 'general', 'video': video,
                'video_platforms': ['xiaohongshu'],
            })

    def test_merges_video_sources(self):
        resp = self._post()
        self.assertEqual(resp.status_code, 200, resp.text)
        events = _events(resp)
        sources = next(e['sources'] for e in events if 'sources' in e)
        meta = next(e['meta'] for e in events if 'meta' in e)
        self.assertEqual([s['kind'] for s in sources], ['web', 'video'])
        self.assertEqual(sources[1]['rank'], 2)
        self.assertEqual(sources[1]['quality'], '小红书热点')
        self.assertEqual(sources[1]['host'], '小红书')
        self.assertIn('热度', sources[1]['main_text'])
        self.assertEqual(meta['video_cost'], 0.06)
        self.assertEqual(meta['video_platforms'], ['小红书'])
        done = next(e for e in events if e.get('done'))
        self.assertEqual(done['record_id'], 9)

    def test_video_failure_degrades(self):
        with mock.patch.object(web_search, 'iqs_api_key', return_value='k'), \
                mock.patch.object(web_search, 'iqs_search', return_value=([{
                    'rank': 1, 'title': '网页来源', 'url': 'https://example.com/a',
                    'host': 'example.com', 'kind': 'web', 'quality': '综合网络',
                    'snippet': '摘要', 'main_text': '正文',
                }], {'knowledge_label': '综合网络'})), \
                mock.patch.object(web_search.redfox_hot, 'ready', return_value=True), \
                mock.patch.object(
                    web_search.redfox_hot, 'search',
                    side_effect=web_search.redfox_hot.VideoHotError('预算超了', 429)), \
                mock.patch.object(web_search, '_stream_llm', return_value=iter([])), \
                mock.patch.object(web_search, '_save_record', return_value=None):
            resp = self.client.post('/web-search/api/search', json={
                'query': '怎么解决拖延', 'mode': 'quick', 'knowledge': 'general',
                'video': True, 'video_platforms': ['xiaohongshu'],
            })
        self.assertEqual(resp.status_code, 200, resp.text)
        events = _events(resp)
        sources = next(e['sources'] for e in events if 'sources' in e)
        self.assertEqual([s['kind'] for s in sources], ['web'])
        meta = next(e['meta'] for e in events if 'meta' in e)
        self.assertTrue(meta['video_errors'])
        self.assertIn('预算', ' '.join(meta['video_errors']))

    def test_normalize_video_source(self):
        source = web_search._normalize_video_source(VIDEO_ITEM, 3)
        self.assertEqual(source['rank'], 3)
        self.assertEqual(source['kind'], 'video')
        self.assertEqual(source['quality'], '小红书热点')
        self.assertIn('赞 1.2万', source['main_text'])
        self.assertIn('作者：小林', source['main_text'])


if __name__ == '__main__':
    unittest.main()
