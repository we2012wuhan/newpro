# -*- coding: utf-8 -*-
# 内容实验室测试：归一化 / 机会分 / 链接解析 / 缓存与预算 / 拆解回落 / 选题库隔离。
# RedFox 和文本模型全部 mock，不产生真实调用。
import json
import os
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import content_lab  # noqa: E402
from app import storage  # noqa: E402
from app import web_search  # noqa: E402


def _xhs_search_payload():
    return {
        'articles': [{
            'id': '64abc123456789',
            'title': 'AI 副业第一个月，我踩过的 3 个坑',
            'desc': '实测 AI 副业流程，附步骤清单。',
            'shareInfoLink': 'https://www.xiaohongshu.com/explore/64abc123456789',
            'cover': 'https://img.example.com/a.jpg',
            'authorNickname': '小A',
            'authorFans': '1.2万',
            'likedCount': '2.3万',
            'collectedCount': '8000',
            'commentsCount': 320,
            'sharedCount': 90,
            'createTime': (datetime.now() - timedelta(days=1)).strftime('%Y-%m-%d 10:00:00'),
        }],
        'latestHotArticles': [],
        'hotTopics': [{'topic': 'AI副业', 'articleCount': 1200,
                       'totalInteractiveCount': 90000}],
        'tips': ['数据为公开样本。'],
    }


def _xhs_detail_payload():
    return {'work': {
        'workId': '64abc123456789',
        'workTitle': 'AI 副业第一个月，我踩过的 3 个坑',
        'workDesc': '实测 AI 副业流程，附步骤清单。',
        'workUrl': 'https://www.xiaohongshu.com/explore/64abc123456789',
        'accountNickname': '小A',
        'authorFans': 12000,
        'workLikedCount': 23000,
        'workCollectedCount': 8000,
        'workCommentsCount': 320,
        'workSharedCount': 90,
        'workPublishTime': (datetime.now() - timedelta(days=1)).strftime('%Y-%m-%d 10:00:00'),
    }}


def _kuaishou_search_payload():
    return {'list': [{
        'photoId': '588Now_-CrQMAr7XYuJKYpgPT_lC30h_5ysk8emS4ps',
        'caption': 'AI 副业第二个月，快手老铁实测复盘',
        'coverUrl': 'http://img.example.com/ks.jpg',
        'nickname': '小快',
        'authorFans': 12000,
        'likeCount': 23000,
        'collectCount': 8000,
        'commentCount': 320,
        'shareCount': 90,
        'viewCount': 300000,
        'publishTime': (datetime.now() - timedelta(days=1)).strftime('%Y-%m-%d 10:00:00'),
    }]}


def _watch_llm_json():
    return json.dumps({
        'verdict': 'skim',
        'summary': '方法可以快进看，证据还不够。',
        'scores': {'signal': 3, 'evidence': 2, 'logic': 3, 'action': 4},
        'scoreReasons': {
            'signal': '给了三步方法，但都是常见做法。',
            'evidence': '没有给出数据来源。',
            'logic': '步骤顺序说得通。',
            'action': '最小实验今天就能做。',
        },
        'strengths': ['步骤具体，能直接照着做'],
        'weaknesses': ['关键结论没有来源'],
        'techniques': [{'name': '步骤化', 'evidence': '先拆目标，再做实验'}],
        'takeaway': '先做一次最小实验，再决定要不要投入。',
        'verify': '核实这套方法的原始出处。',
        'nextQuestion': '它有可核实的证据吗？',
    }, ensure_ascii=False)


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-content-lab-')
        self.old = {key: os.environ.get(key) for key in (
            'TB_DB_PATH', 'REDFOX_API_KEY', 'CONTENT_LAB_DAILY_BUDGET',
            'CONTENT_LAB_CACHE_HOURS')}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        os.environ['REDFOX_API_KEY'] = 'ak_test'
        os.environ.pop('CONTENT_LAB_DAILY_BUDGET', None)
        os.environ.pop('CONTENT_LAB_CACHE_HOURS', None)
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


class _ApiCase(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        app = FastAPI()
        app.include_router(content_lab.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)

    def _radar(self, **payload):
        body = {'keyword': 'AI副业', 'platform': 'xiaohongshu', 'days': 7, 'limit': 20}
        body.update(payload)
        return self.client.post('/content-lab/api/radar', json=body)

    def _breakdown(self, **payload):
        body = {'url': 'https://www.xiaohongshu.com/explore/64abc123456789'}
        body.update(payload)
        return self.client.post('/content-lab/api/breakdown', json=body)


class ParsingTest(unittest.TestCase):
    def test_number_and_human(self):
        self.assertEqual(content_lab._number('1.2万'), 12000)
        self.assertEqual(content_lab._number('3.4亿'), 340000000)
        self.assertEqual(content_lab._number('12,345'), 12345)
        self.assertEqual(content_lab._number('abc'), 0)
        self.assertEqual(content_lab._human(23000), '2.3万')

    def test_norm_and_score(self):
        item = content_lab._norm_xhs(_xhs_search_payload()['articles'][0], 'search')
        self.assertEqual(item['platform'], 'xiaohongshu')
        self.assertEqual(item['followers'], 12000)
        self.assertEqual(item['metrics']['likes'], 23000)
        content_lab._score_item(item, 'AI 副业')
        self.assertGreater(item['score'], 50)
        self.assertLessEqual(item['score'], 99)
        self.assertTrue(item['reasons'])
        self.assertEqual(item['level'], '强机会')

    def test_radar_items_sorted_and_deduped(self):
        data = _xhs_search_payload()
        data['latestHotArticles'] = [dict(data['articles'][0])]
        items = content_lab._radar_items(data, 'xiaohongshu', 'AI 副业', 20)
        self.assertEqual(len(items), 1)
        self.assertIn('AI 副业', items[0]['title'] + items[0]['desc'])

    def test_radar_ignores_platform_hot_fallbacks(self):
        data = _xhs_search_payload()
        hot = dict(data['articles'][0])
        hot['id'] = '64hot999'
        hot['title'] = '冻货解冻别用热水！加对东西口感翻倍'
        data['latestHotArticles'] = [hot]
        items = content_lab._radar_items(data, 'xiaohongshu', '居家技巧', 20)
        self.assertEqual([item['itemId'] for item in items], ['64abc123456789'])

    def test_work_ref_and_detail_body(self):
        ref = content_lab._work_ref(
            'https://www.xiaohongshu.com/explore/64abc123456789?xsec_token=abc')
        self.assertEqual(ref['platform'], 'xiaohongshu')
        self.assertEqual(ref['itemId'], '64abc123456789')
        self.assertEqual(content_lab._detail_body(ref), {'workId': '64abc123456789'})

        dy = content_lab._work_ref(
            'https://www.douyin.com/video/7351234567890123456')
        self.assertEqual(dy['platform'], 'douyin')
        self.assertEqual(content_lab._detail_body(dy),
                         {'videoId': '7351234567890123456'})

    def test_multi_platform_work_ref_and_body(self):
        cases = [
            ('https://www.bilibili.com/video/BV1ghJg6hEWV/?spm=1',
             'bilibili', 'BV1ghJg6hEWV'),
            ('https://youtu.be/sa8AzBK4dao', 'youtube', 'sa8AzBK4dao'),
            ('https://www.youtube.com/watch?v=sa8AzBK4dao', 'youtube', 'sa8AzBK4dao'),
            ('https://www.tiktok.com/@a/video/7350810998023949599',
             'tiktok', '7350810998023949599'),
            ('https://x.com/foo/status/2076962843841470561',
             'x', '2076962843841470561'),
            ('https://www.kuaishou.com/short-video/'
             '588Now_-CrQMAr7XYuJKYpgPT_lC30h_5ysk8emS4ps',
             'kuaishou', '588Now_-CrQMAr7XYuJKYpgPT_lC30h_5ysk8emS4ps'),
            ('https://weixin.qq.com/sph/A5SIRRYThj', 'shipinhao', ''),
            ('https://www.instagram.com/reel/DPi5REKCali/',
             'instagram', 'DPi5REKCali'),
        ]
        for url, platform, item_id in cases:
            ref = content_lab._work_ref(url)
            self.assertEqual(ref['platform'], platform, url)
            self.assertEqual(ref['itemId'], item_id, url)
            self.assertTrue(content_lab._detail_body(ref), url)
        ref = content_lab._work_ref('https://weixin.qq.com/sph/A5SIRRYThj')
        self.assertEqual(content_lab._detail_body(ref),
                         {'url': ref['finalUrl']})
        ref = content_lab._work_ref('https://www.instagram.com/reel/DPi5REKCali/')
        self.assertEqual(content_lab._detail_body(ref),
                         {'codeOrUrl': ref['finalUrl']})

    def test_unsupported_breakdown_platforms(self):
        for url in ('https://mp.weixin.qq.com/s/abc',
                    'https://weibo.com/u/123',
                    'https://zhuanlan.zhihu.com/p/123',
                    'https://baijiahao.baidu.com/s?id=123'):
            with self.assertRaises(content_lab.LabError, msg=url):
                content_lab._work_ref(url)

    def test_rejects_other_hosts(self):
        with self.assertRaises(content_lab.LabError):
            content_lab._work_ref('https://example.com/video/1')
        with self.assertRaises(content_lab.LabError):
            content_lab._work_ref('')

    def test_relative_dates(self):
        now = datetime.now()
        dt = content_lab._published_dt('昨天20:06')
        self.assertEqual(dt.date(), (now - timedelta(days=1)).date())
        dt = content_lab._published_dt('3天前')
        self.assertEqual((now.date() - dt.date()).days, 3)
        dt = content_lab._published_dt('2 weeks ago')
        self.assertIn((now.date() - dt.date()).days, (13, 14))
        dt = content_lab._published_dt('Tue Jul 14 09:31:44 +0000 2026')
        self.assertEqual(dt.year, 2026)
        self.assertEqual(dt.month, 7)
        dt = content_lab._published_dt('首播开始于 2022年1月29日')
        self.assertEqual((dt.year, dt.month, dt.day), (2022, 1, 29))

    def test_multi_platform_normalizers(self):
        detail_ref = {'platform': 'youtube', 'itemId': 'sa8AzBK4dao',
                      'url': 'https://www.youtube.com/watch?v=sa8AzBK4dao',
                      'finalUrl': 'https://www.youtube.com/watch?v=sa8AzBK4dao'}
        item = content_lab._detail_item({
            'videoId': 'sa8AzBK4dao',
            'title': '南浔古镇',
            'author': '旅行频道',
            'description': '江南水乡。',
            'viewCount': '9,228次观看',
            'likeCount': '68',
            'commentCount': '3',
            'thumbnails': [{'url': 'http://a/320.jpg', 'width': 320},
                           {'url': 'http://a/1280.jpg', 'width': 1280}],
            'date': '首播开始于 2022年1月29日',
        }, detail_ref)
        self.assertEqual(item['platform'], 'youtube')
        self.assertEqual(item['metrics']['views'], 9228)
        self.assertEqual(item['cover'], 'http://a/1280.jpg')
        self.assertTrue(item['publishedAt'].startswith('2022-01-29'))

        xhs_item = content_lab._norm_instagram({
            'code': 'DPi5REKCali',
            'captionText': 'NBA handles',
            'imageUrl': 'http://img',
            'likeCount': 185729,
            'commentCount': 2811,
            'playCount': 2696499,
            'user': {'username': 'nba', 'followerCount': 5000000},
        }, 'search')
        self.assertEqual(xhs_item['platform'], 'instagram')
        self.assertEqual(xhs_item['metrics']['views'], 2696499)
        self.assertEqual(xhs_item['followers'], 5000000)
        self.assertTrue(xhs_item['url'].endswith('/p/DPi5REKCali/'))

        tweet = content_lab._norm_x({
            'tweetId': '2076962843841470561',
            'text': 'hello world',
            'createdAt': 'Tue Jul 14 09:31:44 +0000 2026',
            'likeCount': 2277,
            'replyCount': 10,
            'retweetCount': 20,
            'quoteCount': 5,
            'viewCount': 177241,
            'user': {'username': 'foo', 'displayName': 'Foo', 'followers': 215283},
            'medias': [{'coverUrl': 'http://cover'}],
        }, 'search')
        self.assertEqual(tweet['metrics']['shares'], 25)
        self.assertEqual(tweet['metrics']['views'], 177241)
        self.assertEqual(tweet['cover'], 'http://cover')
        self.assertIn('/foo/status/', tweet['url'])

    def test_platforms_parse(self):
        self.assertEqual(content_lab._platforms({'platforms': ['douyin', 'douyin', 'kuaishou']}),
                         ['douyin', 'kuaishou'])
        self.assertEqual(content_lab._platforms({'platforms': 'douyin,kuaishou'}),
                         ['douyin', 'kuaishou'])
        self.assertEqual(content_lab._platforms({'platform': 'douyin'}), ['douyin'])
        self.assertEqual(content_lab._platforms({}), ['xiaohongshu'])
        with self.assertRaises(content_lab.LabError):
            content_lab._platforms({'platforms': ['douyin', 'nope']})

    def test_search_payloads(self):
        xhs = content_lab._radar_payload('xiaohongshu', 'AI', 7, 20,
                                         '2026-11-29', '2026-12-05')
        self.assertEqual(xhs['startDate'], '2026-11-29')
        ks = content_lab._radar_payload('kuaishou', 'AI', 7, 20,
                                        '2026-11-29', '2026-12-05')
        self.assertEqual(ks, {'keyword': 'AI', 'page': '1', 'size': 20,
                              'sort': '综合'})
        zhihu = content_lab._radar_payload('zhihu', 'AI', 3, 20,
                                           '2026-12-03', '2026-12-05')
        self.assertEqual(zhihu['timeInterval'], 'a_week')
        tiktok = content_lab._radar_payload('tiktok', 'AI', 30, 20,
                                            '2026-11-06', '2026-12-05')
        self.assertEqual(tiktok['publishTime'], 30)
        self.assertEqual(tiktok['count'], 20)

    def test_fallback_analysis_marks_limits(self):
        item = content_lab._norm_xhs(_xhs_search_payload()['articles'][0], 'search')
        content_lab._score_item(item, 'AI 副业')
        analysis = content_lab._analysis_fallback(item, {'audience': '上班族'})
        self.assertEqual(analysis['source'], 'rule')
        self.assertIn('上班族', analysis['audience'])
        self.assertTrue(analysis['structure'])
        self.assertTrue(analysis['angles'])
        self.assertIn('规则版', analysis['note'])


class RadarApiTest(_ApiCase):
    def setUp(self):
        super().setUp()
        self.ready = mock.patch.object(content_lab.redfox_client, 'ready', return_value=True)
        self.ready.start()
        self.addCleanup(self.ready.stop)

    def test_radar_success_and_cache(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_xhs_search_payload()) as post:
            first = self._radar()
            self.assertEqual(first.status_code, 200, first.text)
            body = first.json()
            self.assertTrue(body['ok'])
            self.assertFalse(body['cached'])
            self.assertEqual(body['cost'], 0.06)
            self.assertEqual(len(body['items']), 1)
            self.assertEqual(body['topics'][0]['name'], 'AI副业')
            self.assertEqual(post.call_count, 1)

            second = self._radar()
            self.assertEqual(second.status_code, 200, second.text)
            again = second.json()
            self.assertTrue(again['cached'])
            self.assertEqual(again['cost'], 0)
            self.assertEqual(post.call_count, 1)
        self.assertEqual(storage.content_lab_usage_today('u1')['calls'], 1)
        self.assertAlmostEqual(storage.content_lab_usage_today('u1')['cost'], 0.06)

    def test_radar_excludes_unrelated_hot_fallbacks(self):
        payload = _xhs_search_payload()
        payload['articles'][0]['title'] = '居家技巧：小户型收纳三步走'
        payload['articles'][0]['desc'] = '实测居家收纳。'
        hot = dict(payload['articles'][0])
        hot['id'] = '64hot999'
        hot['title'] = '冻货解冻别用热水！加对东西口感翻倍'
        payload['latestHotArticles'] = [hot]
        payload['tips'] = ['仅找到 1 条结果，以下内容可能对你有帮助']
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=payload):
            resp = self._radar(keyword='居家技巧')
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        titles = [item['title'] for item in body['items']]
        self.assertEqual(titles, ['居家技巧：小户型收纳三步走'])
        joined = '；'.join(body['tips'])
        self.assertNotIn('以下内容', joined)
        self.assertIn('1 条热门推荐', joined)
        self.assertIn('未混入结果', joined)

    def test_radar_empty_articles_explains_fallback(self):
        payload = _xhs_search_payload()
        payload['articles'] = []
        hot = dict(_xhs_search_payload()['articles'][0])
        hot['id'] = '64hot999'
        hot['title'] = '冻货解冻别用热水！加对东西口感翻倍'
        payload['latestHotArticles'] = [hot, dict(hot, id='64hot998')]
        payload['tips'] = ['未找到相关结果，为你推荐以下热门内容']
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=payload):
            resp = self._radar(keyword='居家技巧')
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertEqual(body['items'], [])
        joined = '；'.join(body['tips'])
        self.assertIn('没有找到', joined)
        self.assertIn('2 条热门推荐', joined)
        self.assertNotIn('为你推荐以下热门内容', joined)

    def test_radar_validation(self):
        self.assertEqual(self.client.post('/content-lab/api/radar', json={}).status_code, 400)
        bad = self._radar(platform='not-a-platform')
        self.assertEqual(bad.status_code, 400)

    def test_radar_kuaishou(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_kuaishou_search_payload()) as post:
            resp = self._radar(platform='kuaishou')
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertEqual(body['platformLabel'], '快手')
        self.assertEqual(body['cost'], 0.04)
        self.assertFalse(body['dateFiltered'])
        item = body['items'][0]
        self.assertEqual(item['metrics']['views'], 300000)
        self.assertIn('/short-video/', item['url'])
        self.assertEqual(post.call_args[0][1]['sort'], '综合')

    def test_radar_multi_platform_merges_and_records(self):
        def fake_post(path, body):
            return (_xhs_search_payload() if path.endswith('/search/search')
                    else _kuaishou_search_payload())

        with mock.patch.object(content_lab.redfox_client, 'post',
                               side_effect=fake_post) as post:
            resp = self.client.post('/content-lab/api/radar', json={
                'keyword': 'AI副业', 'platforms': ['xiaohongshu', 'kuaishou'],
                'days': 7, 'limit': 20})
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertEqual(body['platforms'], ['xiaohongshu', 'kuaishou'])
        self.assertEqual(body['platformLabel'], '小红书 + 快手')
        self.assertFalse(body['dateFiltered'])
        self.assertEqual(len(body['items']), 2)
        self.assertAlmostEqual(body['cost'], 0.10)
        self.assertEqual(post.call_count, 2)
        scores = [item['score'] for item in body['items']]
        self.assertEqual(scores, sorted(scores, reverse=True))

        history = self.client.get('/content-lab/api/history').json()['history'][0]
        self.assertEqual(history['platforms'], ['xiaohongshu', 'kuaishou'])
        self.assertEqual(history['platformLabel'], '小红书 + 快手')
        self.assertEqual(history['resultCount'], 2)

    def test_radar_multi_platform_partial_failure(self):
        def fake_post(path, body):
            if path.endswith('/search/search'):
                return _xhs_search_payload()
            raise content_lab.redfox_client.RedFoxError('上游超时', code='timeout')

        with mock.patch.object(content_lab.redfox_client, 'post', side_effect=fake_post):
            resp = self.client.post('/content-lab/api/radar', json={
                'keyword': 'AI副业', 'platforms': ['xiaohongshu', 'douyin'],
                'days': 7, 'limit': 20})
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertEqual(len(body['items']), 1)
        self.assertEqual(body['errors'][0]['platform'], 'douyin')
        self.assertFalse(body['cached'])

    def test_radar_budget_429(self):
        os.environ['CONTENT_LAB_DAILY_BUDGET'] = '0.05'
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_xhs_search_payload()) as post:
            resp = self._radar()
            self.assertEqual(resp.status_code, 429, resp.text)
            self.assertIn('预算', resp.json()['detail'])
            self.assertEqual(post.call_count, 0)

    def test_radar_missing_key_503(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               side_effect=content_lab.redfox_client.RedFoxError(
                                   '未配置', code='missing_key')):
            resp = self._radar()
            self.assertEqual(resp.status_code, 503, resp.text)

    def test_status_shape(self):
        data = self.client.get('/content-lab/api/status').json()
        self.assertTrue(data['ok'])
        self.assertTrue(data['ready'])
        self.assertEqual(data['budget'], 3.0)
        self.assertIn('idea', data['counts'])
        self.assertEqual(len(data['statuses']), 5)
        self.assertIn('xhs_search', data['costs'])
        self.assertEqual(len(data['platforms']), 14)
        by_id = {row['id']: row for row in data['platforms']}
        self.assertTrue(by_id['kuaishou']['breakdown'])
        self.assertFalse(by_id['gongzhonghao']['breakdown'])
        self.assertTrue(by_id['zhihu']['dateFiltered'])
        self.assertFalse(by_id['shipinhao']['dateFiltered'])
        self.assertEqual(by_id['youtube']['searchCost'], 0.06)
        self.assertEqual(data['downloadCost'], 0.06)
        self.assertEqual(data['downloadMaxMb'], 2048)
        self.assertEqual(
            {row['id'] for row in data['downloadPlatforms']},
            {'douyin', 'bilibili', 'xiaohongshu', 'kuaishou', 'shipinhao', 'weibo'})


class HistoryApiTest(_ApiCase):
    def setUp(self):
        super().setUp()
        self.ready = mock.patch.object(content_lab.redfox_client, 'ready', return_value=True)
        self.ready.start()
        self.addCleanup(self.ready.stop)
        self.post = mock.patch.object(content_lab.redfox_client, 'post',
                                     return_value=_xhs_search_payload())
        self.post.start()
        self.addCleanup(self.post.stop)

    def _history(self):
        return self.client.get('/content-lab/api/history').json()

    def test_radar_records_history(self):
        self.assertEqual(self._radar().status_code, 200)
        self.assertEqual(self._radar().status_code, 200)  # 第二次命中缓存也照样记录
        data = self._history()
        self.assertTrue(data['ok'])
        self.assertEqual(data['total'], 2)
        self.assertEqual(len(data['history']), 2)
        newest, oldest = data['history']
        self.assertEqual(newest['keyword'], 'AI副业')
        self.assertEqual(newest['platformLabel'], '小红书')
        self.assertEqual(newest['days'], 7)
        self.assertEqual(newest['limit'], 20)
        self.assertEqual(newest['resultCount'], 1)
        self.assertTrue(newest['cached'])
        self.assertEqual(newest['cost'], 0)
        self.assertFalse(oldest['cached'])
        self.assertAlmostEqual(oldest['cost'], 0.06)
        self.assertIn('createdAt', newest)
        status = self.client.get('/content-lab/api/status').json()
        self.assertEqual(status['historyCount'], 2)

    def test_history_delete_clear_and_isolation(self):
        self._radar(keyword='AI副业')
        self._radar(keyword='通勤穿搭', platform='douyin')
        rows = self._history()['history']
        self.assertEqual(len(rows), 2)

        self.user['name'] = 'u2'
        self.assertEqual(self._history()['total'], 0)
        other = self.client.delete('/content-lab/api/history/' + str(rows[0]['id']))
        self.assertEqual(other.status_code, 404)
        self.user['name'] = 'u1'

        deleted = self.client.delete('/content-lab/api/history/' + str(rows[0]['id']))
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(deleted.json()['total'], 1)
        self.assertEqual(self._history()['total'], 1)

        cleared = self.client.delete('/content-lab/api/history')
        self.assertEqual(cleared.status_code, 200, cleared.text)
        self.assertEqual(cleared.json()['deleted'], 1)
        self.assertEqual(self._history()['total'], 0)


class BreakdownApiTest(_ApiCase):
    def setUp(self):
        super().setUp()
        self.ready = mock.patch.object(content_lab.redfox_client, 'ready', return_value=True)
        self.ready.start()
        self.addCleanup(self.ready.stop)
        self.llm = mock.patch.object(content_lab, 'llm_ready', return_value=False)
        self.llm.start()
        self.addCleanup(self.llm.stop)

    def test_breakdown_saves_and_reuses(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_xhs_detail_payload()) as post:
            resp = self._breakdown()
            self.assertEqual(resp.status_code, 200, resp.text)
            body = resp.json()
            self.assertTrue(body['saved'])
            self.assertFalse(body['reused'])
            self.assertFalse(body['llmUsed'])
            self.assertEqual(body['analysis']['source'], 'rule')
            self.assertEqual(body['item']['status'], 'idea')
            self.assertTrue(body['item']['id'])
            self.assertEqual(post.call_count, 1)
            item_id = body['item']['id']

            again = self._breakdown()
            self.assertEqual(again.status_code, 200, again.text)
            reused = again.json()
            self.assertTrue(reused['reused'])
            self.assertEqual(reused['cost'], 0)
            self.assertEqual(reused['item']['id'], item_id)
            self.assertEqual(post.call_count, 1)

            forced = self._breakdown(force=True)
            self.assertEqual(forced.status_code, 200, forced.text)
            self.assertFalse(forced.json()['reused'])
            # force 只强制重跑拆解，详情仍读 6 小时缓存，不重复扣 RedFox 的费用。
            self.assertTrue(forced.json()['cached'])
            self.assertEqual(post.call_count, 1)

        records = storage.list_records('content-lab', 'u1', 10)
        self.assertGreaterEqual(len(records), 2)

    def test_breakdown_bad_link(self):
        resp = self._breakdown(url='https://example.com/whatever')
        self.assertEqual(resp.status_code, 400, resp.text)

    def test_breakdown_accepts_share_text(self):
        share = ('小红书分享：AI 副业复盘 '
                 'https://www.xiaohongshu.com/explore/64abc123456789?xsec_token=abc '
                 '复制链接打开')
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_xhs_detail_payload()) as post:
            resp = self._breakdown(url=share)
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(post.call_count, 1)
        self.assertEqual(post.call_args[0][1]['workId'], '64abc123456789')

    def test_item_patch_status_tags_and_isolation(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_xhs_detail_payload()):
            item = self._breakdown().json()['item']
        rid = item['id']
        patch = self.client.patch('/content-lab/api/items/%d' % rid, json={
            'status': 'writing', 'tags': ['AI副业', '低粉爆款'], 'note': '先写步骤版'})
        self.assertEqual(patch.status_code, 200, patch.text)
        updated = patch.json()['item']
        self.assertEqual(updated['status'], 'writing')
        self.assertEqual(updated['tags'], ['AI副业', '低粉爆款'])
        self.assertEqual(updated['note'], '先写步骤版')
        self.assertEqual(patch.json()['counts']['writing'], 1)

        bad = self.client.patch('/content-lab/api/items/%d' % rid,
                                json={'status': 'nope'})
        self.assertEqual(bad.status_code, 400)

        self.user['name'] = 'u2'
        self.assertEqual(self.client.get(
            '/content-lab/api/items/%d' % rid).status_code, 404)
        self.assertEqual(self.client.patch(
            '/content-lab/api/items/%d' % rid, json={'note': 'x'}).status_code, 404)
        self.assertEqual(self.client.delete(
            '/content-lab/api/items/%d' % rid).status_code, 404)
        self.assertEqual(self.client.get('/content-lab/api/items').json()['items'], [])

        self.user['name'] = 'u1'
        listing = self.client.get('/content-lab/api/items?status=writing').json()
        self.assertEqual(len(listing['items']), 1)
        self.assertEqual(listing['items'][0]['id'], rid)

    def test_manual_radar_item_save_is_idempotent(self):
        body = {
            'platform': 'xiaohongshu',
            'itemId': '64abc123456789',
            'title': '候选选题',
            'url': 'https://www.xiaohongshu.com/explore/64abc123456789',
            'author': '小A',
            'followers': 12000,
            'metrics': {'likes': 23000, 'collects': 8000},
        }
        first = self.client.post('/content-lab/api/items', json=body)
        self.assertEqual(first.status_code, 201, first.text)
        rid = first.json()['item']['id']
        patch = self.client.patch('/content-lab/api/items/%d' % rid,
                                  json={'status': 'researching', 'note': '保留备注'})
        self.assertEqual(patch.status_code, 200, patch.text)

        second = self.client.post('/content-lab/api/items', json=body)
        self.assertEqual(second.status_code, 201, second.text)
        item = second.json()['item']
        self.assertEqual(item['id'], rid)
        self.assertEqual(item['status'], 'researching')
        self.assertEqual(item['note'], '保留备注')

    def test_delete(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_xhs_detail_payload()):
            rid = self._breakdown().json()['item']['id']
        resp = self.client.delete('/content-lab/api/items/%d' % rid)
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['counts']['all'], 0)
        self.assertEqual(self.client.get(
            '/content-lab/api/items/%d' % rid).status_code, 404)

    def test_profile(self):
        resp = self.client.put('/content-lab/api/profile', json={
            'niche': 'AI 工具测评', 'audience': '上班族',
            'platforms': ['xiaohongshu', 'douyin'], 'style': '口语化',
            'taboo': '不夸大收益', 'goal': '千赞笔记'})
        self.assertEqual(resp.status_code, 200, resp.text)
        profile = resp.json()['profile']
        self.assertEqual(profile['niche'], 'AI 工具测评')
        self.assertEqual(profile['platforms'], ['xiaohongshu', 'douyin'])
        got = self.client.get('/content-lab/api/profile').json()['profile']
        self.assertEqual(got['goal'], '千赞笔记')

        bad = self.client.put('/content-lab/api/profile',
                              json={'platforms': 'xiaohongshu'})
        self.assertEqual(bad.status_code, 400)


class DownloadHelperTest(_EnvCase):
    def test_url_from_text(self):
        share = ('7.43 复制打开抖音，看看【小A的作品】AI 副业复盘 '
                 'https://www.douyin.com/video/7351234567890123456，复制此链接')
        self.assertEqual(content_lab._url_from_text(share),
                         'https://www.douyin.com/video/7351234567890123456')
        self.assertEqual(
            content_lab._url_from_text('www.bilibili.com/video/BV1xx411c7mD'),
            'https://www.bilibili.com/video/BV1xx411c7mD')
        with self.assertRaises(content_lab.LabError):
            content_lab._url_from_text('这段文案里没有链接')

    def test_work_ref_from_share_text(self):
        share = ('7.43 复制打开抖音，看看【小A的作品】AI 副业复盘 '
                 'https://www.douyin.com/video/7351234567890123456，复制此链接')
        ref = content_lab._work_ref(share)
        self.assertEqual(ref['platform'], 'douyin')
        self.assertEqual(ref['itemId'], '7351234567890123456')
        self.assertEqual(content_lab._detail_body(ref),
                         {'videoId': '7351234567890123456'})

        xhs = ('小红书分享 https://www.xiaohongshu.com/explore/64abc123456789'
               '?xsec_token=abc，复制后打开')
        ref = content_lab._work_ref(xhs)
        self.assertEqual(ref['platform'], 'xiaohongshu')
        self.assertEqual(ref['itemId'], '64abc123456789')

    def test_download_ref_supported(self):
        douyin = content_lab._download_ref(
            'https://www.douyin.com/video/7351234567890123456')
        self.assertEqual(douyin['platform'], 'douyin')
        self.assertEqual(douyin['itemId'], '7351234567890123456')
        self.assertEqual(douyin['interface'], 'dy_download')

        bili = content_lab._download_ref(
            'https://www.bilibili.com/video/BV1xx411c7mD')
        self.assertEqual(bili['platform'], 'bilibili')
        self.assertEqual(bili['itemId'], 'BV1xx411c7mD')
        self.assertEqual(bili['interface'], 'bili_download')

        xhs = content_lab._download_ref(
            'https://www.xiaohongshu.com/explore/64abc123456789?xsec_token=x')
        self.assertEqual(xhs['platform'], 'xiaohongshu')
        self.assertEqual(xhs['itemId'], '64abc123456789')

        sph = content_lab._download_ref('https://weixin.qq.com/sph/abc123')
        self.assertEqual(sph['platform'], 'shipinhao')
        self.assertEqual(sph['interface'], 'sph_download')

        weibo = content_lab._download_ref(
            'https://weibo.com/1234567890/NabcdEFG')
        self.assertEqual(weibo['platform'], 'weibo')
        self.assertEqual(weibo['itemId'], '1234567890')
        self.assertEqual(weibo['interface'], 'weibo_video_detail')

    def test_download_ref_xhs_short_cn_and_fallback(self):
        short = 'https://xhslink.cn/a/AbCd1234'
        # 短链域名就要能识别成小红书，不需要等展开。
        self.assertEqual(content_lab._detect_platform(short), 'xiaohongshu')
        with mock.patch.object(content_lab, '_expand_short', return_value=short):
            ref = content_lab._download_ref(short)
        self.assertEqual(ref['platform'], 'xiaohongshu')
        self.assertEqual(ref['itemId'], '')
        self.assertEqual(ref['payloadUrl'], short)

        # 展开落到首页：作品路径和 xsec_token 都丢了，应回退用原始短链。
        with mock.patch.object(content_lab, '_expand_short',
                               return_value='https://www.xiaohongshu.com'):
            ref = content_lab._download_ref(short)
        self.assertEqual(ref['finalUrl'], 'https://www.xiaohongshu.com')
        self.assertEqual(ref['payloadUrl'], short)

        # 正常展开到笔记页时保留带 token 的最终链接。
        note = 'https://www.xiaohongshu.com/explore/64abc123456789?xsec_token=abc'
        with mock.patch.object(content_lab, '_expand_short', return_value=note):
            ref = content_lab._download_ref(short)
        self.assertEqual(ref['itemId'], '64abc123456789')
        self.assertEqual(ref['payloadUrl'], note)

        # 展开后的笔记页没有 token，但原始短链带：把 token 补回最终链接。
        short_token = ('https://xhslink.com/a/AbCd1234'
                       '?xsec_token=tk&xsec_source=app_share')
        bare_note = 'https://www.xiaohongshu.com/explore/64abc123456789'
        with mock.patch.object(content_lab, '_expand_short',
                               return_value=bare_note):
            ref = content_lab._download_ref(short_token)
        self.assertEqual(ref['payloadUrl'],
                         bare_note + '?xsec_token=tk&xsec_source=app_share')

    def test_download_ref_unsupported(self):
        toutiao = 'https://www.toutiao.com/video/7351234567890123456/'
        with self.assertRaises(content_lab.LabError) as ctx:
            content_lab._download_ref(toutiao)
        self.assertEqual(ctx.exception.status, 400)
        self.assertIn('暂未提供', ctx.exception.message)

        with self.assertRaises(content_lab.LabError) as ctx:
            content_lab._download_ref('https://www.youtube.com/watch?v=abc123def45')
        self.assertIn('海外平台', ctx.exception.message)
        self.assertIn('代理', ctx.exception.message)

    def test_download_media(self):
        ref = {'platform': 'douyin', 'finalUrl': 'https://www.douyin.com/video/1',
               'itemId': '1'}
        media = content_lab._download_media(ref, {
            'videoUrl': 'https://cdn.example.com/v.mp4?sig=1',
            'cover': 'https://cdn.example.com/a.jpg',
            'title': '测试视频',
            'author': '小A',
            'durationSeconds': '12.9',
        })
        self.assertEqual(media['url'], 'https://cdn.example.com/v.mp4?sig=1')
        self.assertEqual(media['title'], '测试视频')
        self.assertEqual(media['author'], '小A')
        self.assertEqual(media['duration'], 12)
        self.assertEqual(media['cover'], 'https://cdn.example.com/a.jpg')
        self.assertEqual(media['itemId'], '1')

        by_resources = content_lab._download_media(ref, {
            'title': '资源列表',
            'resources': [
                {'type': 'image', 'downloadUrl': 'https://cdn.example.com/x.jpg'},
                {'type': 'video', 'downloadUrl': 'https://cdn.example.com/r.mp4'},
            ],
        })
        self.assertEqual(by_resources['url'], 'https://cdn.example.com/r.mp4')

        bad_cover = content_lab._download_media(ref, {
            'videoUrl': 'https://cdn.example.com/v.mp4',
            'cover': 'http://127.0.0.1/secret.jpg',
        })
        self.assertEqual(bad_cover['cover'], '')

    def test_download_media_rejects(self):
        ref = {'platform': 'xiaohongshu',
               'finalUrl': 'https://www.xiaohongshu.com/explore/64abc123456789',
               'itemId': '64abc123456789'}
        with self.assertRaises(content_lab.LabError) as ctx:
            content_lab._download_media(ref, {'title': '图文笔记'})
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(ctx.exception.code, 'no_video')
        self.assertIn('图文', ctx.exception.message)

        with self.assertRaises(content_lab.LabError) as ctx:
            content_lab._download_media(ref, {'videoUrl': 'http://10.0.0.8/a.mp4'})
        self.assertEqual(ctx.exception.status, 502)
        self.assertEqual(ctx.exception.code, 'bad_media')

    def test_media_url_ok(self):
        ok = content_lab._media_url_ok
        self.assertTrue(ok('https://cdn.example.com/a.mp4'))
        self.assertFalse(ok('file:///etc/passwd'))
        self.assertFalse(ok('https://user:pass@cdn.example.com/a.mp4'))
        self.assertFalse(ok('http://localhost/a.mp4'))
        self.assertFalse(ok('http://a.local/a.mp4'))
        self.assertFalse(ok('http://127.0.0.1/a.mp4'))
        self.assertFalse(ok('http://10.0.0.8/a.mp4'))
        self.assertFalse(ok('http://192.168.1.2/a.mp4'))
        self.assertFalse(ok('http://172.16.0.1/a.mp4'))
        self.assertFalse(ok('http://172.31.255.255/a.mp4'))
        self.assertTrue(ok('http://172.32.0.1/a.mp4'))
        self.assertFalse(ok('http://169.254.0.1/a.mp4'))
        self.assertFalse(ok('http://[::1]/a.mp4'))
        self.assertFalse(ok(''))

    def test_safe_filename(self):
        self.assertEqual(content_lab._safe_filename('  ab:c/d*e?  ', 'x'),
                         'ab c d e')
        self.assertEqual(content_lab._safe_filename('///', 'fallback'), 'fallback')
        self.assertEqual(content_lab._download_ext(
            'https://cdn.example.com/a.MP4?sig=1'), 'mp4')
        self.assertEqual(content_lab._download_ext(
            'https://cdn.example.com/a.webm'), 'webm')
        self.assertEqual(content_lab._download_ext(
            'https://cdn.example.com/a.exe'), 'mp4')


class _FakeUpstream:
    def __init__(self, url='https://cdn.example.com/video.mp4', body=b'abc',
                 status=200, headers=None):
        self.url = url
        self.status_code = status
        self._body = body
        self.headers = headers or {
            'content-type': 'video/mp4',
            'content-length': str(len(body)),
        }
        self.closed = False

    def iter_content(self, chunk_size=0):
        yield self._body

    def close(self):
        self.closed = True


class DownloadApiTest(_ApiCase):
    SHARE_URL = 'https://www.douyin.com/video/7351234567890123456'

    def setUp(self):
        super().setUp()
        content_lab._DOWNLOAD_JOBS.clear()
        content_lab._DOWNLOAD_BUSY.clear()

    def tearDown(self):
        content_lab._DOWNLOAD_JOBS.clear()
        content_lab._DOWNLOAD_BUSY.clear()
        super().tearDown()

    def _parse(self, **kwargs):
        body = {'url': self.SHARE_URL}
        body.update(kwargs)
        return self.client.post('/content-lab/api/download', json=body)

    def test_download_parse_and_file(self):
        payload = {
            'videoUrl': 'https://cdn.example.com/v.mp4?sig=1',
            'cover': 'https://cdn.example.com/a.jpg',
            'title': '测试视频',
            'durationSeconds': 12,
        }
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=payload) as post:
            resp = self._parse()
            self.assertEqual(resp.status_code, 200, resp.text)
            body = resp.json()
            again = self._parse()
        self.assertTrue(body['ok'])
        self.assertEqual(body['platform'], 'douyin')
        self.assertEqual(body['title'], '测试视频')
        self.assertEqual(body['cost'], 0.06)
        self.assertFalse(body['cached'])
        self.assertTrue(body['downloadUrl'].startswith(
            '/content-lab/api/download/'))
        self.assertEqual(post.call_count, 2)
        self.assertEqual(post.call_args[0][0],
                         '/story/api/parseWork/videoDownload/douyin')
        self.assertEqual(post.call_args[0][1], {'url': self.SHARE_URL})
        self.assertEqual(again.json()['cost'], 0.06)
        self.assertAlmostEqual(
            storage.content_lab_usage_today('u1')['cost'], 0.12)

        upstream = _FakeUpstream()
        with mock.patch.object(content_lab.requests, 'get',
                               return_value=upstream) as get:
            file_resp = self.client.get(body['downloadUrl'])
        self.assertEqual(file_resp.status_code, 200, file_resp.text)
        self.assertEqual(file_resp.content, b'abc')
        self.assertEqual(file_resp.headers['content-type'], 'video/mp4')
        self.assertIn('attachment', file_resp.headers['content-disposition'])
        self.assertIn("filename*=UTF-8''", file_resp.headers['content-disposition'])
        self.assertEqual(file_resp.headers['accept-ranges'], 'bytes')
        self.assertEqual(get.call_args[0][0], 'https://cdn.example.com/v.mp4?sig=1')
        self.assertEqual(get.call_args[1]['headers']['Referer'],
                         'https://www.douyin.com/')
        self.assertTrue(upstream.closed)

    def test_download_file_range_and_owner(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value={'videoUrl':
                                             'https://cdn.example.com/v.mp4'}):
            body = self._parse().json()
        headers = {
            'content-type': 'video/mp4',
            'content-length': '2',
            'content-range': 'bytes 0-1/3',
        }
        upstream = _FakeUpstream(body=b'ab', status=206, headers=headers)
        with mock.patch.object(content_lab.requests, 'get',
                               return_value=upstream) as get:
            resp = self.client.get(body['downloadUrl'],
                                   headers={'Range': 'bytes=0-1'})
        self.assertEqual(resp.status_code, 206)
        self.assertEqual(resp.headers['content-range'], 'bytes 0-1/3')
        self.assertEqual(get.call_args[1]['headers']['Range'], 'bytes=0-1')

        self.user['name'] = 'u2'
        with mock.patch.object(content_lab.requests, 'get') as get:
            other = self.client.get(body['downloadUrl'])
        self.assertEqual(other.status_code, 404)
        self.assertEqual(get.call_count, 0)

    def test_download_weibo_uses_opus_id(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value={'videoUrl':
                                             'https://cdn.example.com/wb.mp4'}) as post:
            resp = self.client.post('/content-lab/api/download', json={
                'text': '看这个 https://weibo.com/1234567890/NabcdEFG'})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(post.call_args[0][0],
                         '/story/api/weibo/ability/opusDetail')
        self.assertEqual(post.call_args[0][1], {'opusId': '1234567890'})

    def test_download_unsupported_and_no_video(self):
        with mock.patch.object(content_lab.redfox_client, 'post') as post:
            resp = self.client.post('/content-lab/api/download', json={
                'url': 'https://www.toutiao.com/video/7351234567890123456/'})
        self.assertEqual(resp.status_code, 400)
        self.assertIn('暂未提供', resp.json()['detail'])
        self.assertEqual(post.call_count, 0)

        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value={'title': '图文'}):
            resp = self._parse()
        self.assertEqual(resp.status_code, 400)
        self.assertIn('图文', resp.json()['detail'])

    def test_download_budget_and_missing_key(self):
        os.environ['CONTENT_LAB_DAILY_BUDGET'] = '0.05'
        with mock.patch.object(content_lab.redfox_client, 'post') as post:
            resp = self._parse()
        self.assertEqual(resp.status_code, 429)
        self.assertEqual(post.call_count, 0)

        os.environ.pop('CONTENT_LAB_DAILY_BUDGET', None)
        with mock.patch.object(content_lab.redfox_client, 'post',
                               side_effect=content_lab.redfox_client.RedFoxError(
                                   '未配置', code='missing_key')):
            resp = self._parse()
        self.assertEqual(resp.status_code, 503)

    def test_download_xhs_missing_token_hint(self):
        xhs = 'https://www.xiaohongshu.com/explore/64abc123456789'
        with mock.patch.object(content_lab.redfox_client, 'post',
                               side_effect=content_lab.redfox_client.RedFoxError(
                                   '链接格式错误', code=400, status=400)):
            resp = self._parse(url=xhs)
        self.assertEqual(resp.status_code, 502, resp.text)
        detail = resp.json()['detail']
        self.assertIn('xsec_token', detail)
        self.assertIn('重新点「分享', detail)

    def test_download_busy_and_auth(self):
        content_lab._DOWNLOAD_BUSY.add('u1')
        with mock.patch.object(content_lab.redfox_client, 'post') as post:
            resp = self._parse()
        self.assertEqual(resp.status_code, 429)
        self.assertEqual(post.call_count, 0)
        content_lab._DOWNLOAD_BUSY.discard('u1')

        app = FastAPI()
        app.include_router(content_lab.router)
        anon = TestClient(app)
        resp = anon.post('/content-lab/api/download',
                         json={'url': self.SHARE_URL})
        self.assertEqual(resp.status_code, 401)


class WatchApiTest(_ApiCase):
    URL = 'https://www.xiaohongshu.com/explore/64abc123456789'

    def setUp(self):
        super().setUp()
        self.ready = mock.patch.object(content_lab, 'llm_ready', return_value=True)
        self.ready.start()
        self.addCleanup(self.ready.stop)
        self.llm = mock.patch.object(content_lab, '_post_llm',
                                     return_value=(_watch_llm_json(), ''))
        self.llm.start()
        self.addCleanup(self.llm.stop)

    def _watch(self, **payload):
        body = {
            'url': self.URL,
            'title': 'AI 副业三步法',
            'content': '视频讲了三个方法：先拆目标，再做最小实验，最后复盘偏差。',
            'comments': '评论里有人说自己试过。',
            'firstTake': '听起来太简单。',
            'userVerdict': 'skim',
            'confidence': 60,
            'watched': 'partial',
        }
        body.update(payload)
        return self.client.post('/content-lab/api/watch-review', json=body)

    def test_link_failure_falls_back_to_search(self):
        source = {
            'rank': 1,
            'title': 'AI 副业三步法 视频文字稿',
            'url': self.URL,
            'host': 'xiaohongshu.com',
            'main_text': '视频里说：先拆目标，再做最小实验，最后复盘偏差。',
            'snippet': '三步法。',
        }
        with mock.patch.object(content_lab.redfox_client, 'post',
                               side_effect=content_lab.redfox_client.RedFoxError(
                                   '这条数据不在 RedFox 的精品库', code=3203)), \
             mock.patch.object(web_search, 'iqs_search',
                               return_value=([source], {})) as search:
            resp = self._watch()
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['linkRead']['status'], 'failed')
        self.assertEqual(data['linkRead']['supplement']['status'], 'ok')
        self.assertEqual(data['linkRead']['supplement']['kind'], 'web')
        self.assertEqual(data['item']['url'], self.URL)
        self.assertEqual(data['item']['platformLabel'], '小红书')
        self.assertIn('联网检索资料', data['review']['basis'])
        self.assertIn('联网检索', data['review']['caveat'])
        self.assertTrue(data['externalSources'])
        self.assertEqual(search.call_count, 1)
        rows = storage.list_records('watch-judge', 'u1', 1)
        self.assertEqual(rows[0]['payload']['linkRead']['status'], 'failed')
        self.assertEqual(rows[0]['payload']['externalKind'], 'web')

    def test_link_failure_without_search_keeps_transcript(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               side_effect=content_lab.redfox_client.RedFoxError(
                                   '链接格式错误', code=400)), \
             mock.patch.object(web_search, 'iqs_search', return_value=([], {})):
            resp = self._watch()
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['linkRead']['supplement']['status'], 'empty')
        self.assertEqual(data['externalSources'], [])
        self.assertNotIn('联网检索资料', data['review']['basis'])
        self.assertNotIn('联网检索', data['review']['caveat'])

    def test_bilibili_public_subtitle_is_used(self):
        url = 'https://www.bilibili.com/video/BV1ghJg6hEWV/'
        public = {
            'title': 'B站公开标题',
            'desc': 'B站公开简介',
            'author': 'UP主',
            'metrics': {'views': 100},
            'transcript': '字幕第一句\n字幕第二句',
        }
        with mock.patch.object(content_lab.redfox_client, 'post',
                               side_effect=content_lab.redfox_client.RedFoxError(
                                   '这条数据不在 RedFox 的精品库', code=3203)), \
             mock.patch.object(content_lab, '_watch_bili_public',
                               return_value=public), \
             mock.patch.object(web_search, 'iqs_search') as search:
            resp = self._watch(url=url, title='')
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['linkRead']['supplement']['kind'], 'subtitle')
        self.assertEqual(data['item']['title'], 'B站公开标题')
        self.assertIn('B站公开字幕', data['review']['basis'])
        self.assertIn('字幕', data['review']['caveat'])
        self.assertEqual(search.call_count, 0)

    def test_link_success_skips_fallbacks(self):
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_xhs_detail_payload()), \
             mock.patch.object(web_search, 'iqs_search') as search:
            resp = self._watch()
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['linkRead']['status'], 'ok')
        self.assertEqual(data['externalSources'], [])
        self.assertEqual(data['item']['platformLabel'], '小红书')
        self.assertEqual(search.call_count, 0)


class PageTest(_EnvCase):
    def test_page_served(self):
        app = FastAPI()
        app.include_router(content_lab.router)
        client = TestClient(app)
        resp = client.get('/content-lab')
        self.assertEqual(resp.status_code, 200)
        for part in ('内容实验室', '/static/content-lab.js', '/static/theme.js',
                     'tb-mount', 'id="radarForm"', 'id="breakdownForm"',
                     'id="panel-library"', 'id="profileDialog"', 'id="labBanner"',
                     'id="panel-download"', 'data-tab="download"',
                     'id="downloadForm"', 'data-tab="watch"', 'id="panel-watch"',
                     'id="watchForm"', 'id="watchContent"', 'id="watchResult"',
                     'id="watchPaste"', '读取剪贴板',
                     'id="watchHistoryList"', '/static/content-lab.js?v=7'):
            self.assertIn(part, resp.text)


if __name__ == '__main__':
    unittest.main()
