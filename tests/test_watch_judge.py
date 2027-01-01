# -*- coding: utf-8 -*-
# 观看判断测试：模型缺失 / 材料校验 / 手动与链接两条路径 / 记录隔离 /
# 模型输出清洗与确定性对齐。RedFox 和文本模型全部 mock，不产生真实调用。
import json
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
from app import overview  # noqa: E402
from app import storage  # noqa: E402

TRANSCRIPT = (
    '作者说他去年开始做 AI 副业，每天下班写两个小时，第三个月月入过万。'
    '主要方法是用 AI 批量生成小红书图文，再开三个账号分发。'
    '视频里贴了几张后台收入截图，但没有展示账号，也没有说明退款和成本。'
    '最后推荐了一个 999 元的训练营，说自己也是在那里学会的。'
)

MODEL_REPLY = {
    'verdict': 'skim',
    'summary': '给了具体做法，但收入截图和课程推荐都缺少可核查的来源。',
    'scores': {'signal': 3, 'evidence': 1, 'logic': 2, 'action': 4},
    'scoreReasons': {
        'signal': '有具体工具和账号数量，算少量新信息。',
        'evidence': '收入截图没有账号和来源，无法核实。',
        'logic': '从一个人三个月的结果推不出普遍可行。',
        'action': '先低成本试一个账号是能做的。',
    },
    'strengths': ['写了每天投入的时间', '提到了三个账号分发'],
    'weaknesses': ['收入截图不可核查', '把个例说成普遍结果', '结尾导向付费训练营'],
    'techniques': [
        {'name': '收入暗示', 'evidence': '第三个月月入过万'},
        {'name': '权威借势', 'evidence': '推荐 999 元训练营'},
    ],
    'takeaway': '可以试方法，但不要把别人的三个月当成自己的预期。',
    'verify': '作者收入截图的账号和训练营资质。',
    'nextQuestion': '他是在给信息，还是在让我买课？',
}


def _xhs_detail_payload():
    return {'work': {
        'workId': '64abc123456789',
        'workTitle': 'AI 副业三个月月入过万',
        'workDesc': '批量生成图文，三个账号分发。',
        'workUrl': 'https://www.xiaohongshu.com/explore/64abc123456789',
        'accountNickname': '小A',
        'authorFans': 12000,
        'workLikedCount': 23000,
        'workCollectedCount': 8000,
        'workCommentsCount': 320,
        'workSharedCount': 90,
        'workPublishTime': '2026-12-03 10:00:00',
    }}


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-watch-judge-')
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


class WatchJudgeApiTest(_EnvCase):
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
        self.llm_ready = mock.patch.object(content_lab, 'llm_ready', return_value=True)
        self.llm_ready.start()
        self.addCleanup(self.llm_ready.stop)
        self.redfox_ready = mock.patch.object(
            content_lab.redfox_client, 'ready', return_value=True)
        self.redfox_ready.start()
        self.addCleanup(self.redfox_ready.stop)

    def _llm(self, payload=None, error=None):
        text = json.dumps(payload if payload is not None else MODEL_REPLY,
                          ensure_ascii=False)
        patcher = mock.patch.object(
            content_lab, '_post_llm', return_value=(text, error))
        patcher.start()
        self.addCleanup(patcher.stop)

    def _manual(self, **payload):
        body = {
            'title': 'AI 副业三个月月入过万',
            'content': TRANSCRIPT,
            'userVerdict': 'worth',
            'confidence': 70,
            'watched': 'done',
            'firstTake': '看完有点心动，觉得可以照着做。',
            'comments': '评论区很多人问训练营链接。',
        }
        body.update(payload)
        return self.client.post('/content-lab/api/watch-review', json=body)

    def test_requires_text_model_before_spending(self):
        with mock.patch.object(content_lab, 'llm_ready', return_value=False), \
                mock.patch.object(content_lab.redfox_client, 'post') as post:
            resp = self.client.post('/content-lab/api/watch-review', json={
                'url': 'https://www.xiaohongshu.com/explore/64abc123456789',
                'content': TRANSCRIPT,
            })
        self.assertEqual(resp.status_code, 503, resp.text)
        self.assertEqual(post.call_count, 0)

    def test_short_content_rejected(self):
        resp = self._manual(content='太短了')
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertIn('至少', resp.json()['detail'])

    def test_manual_success_saves_and_reloads(self):
        self._llm()
        resp = self._manual()
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertTrue(body['ok'])
        self.assertTrue(body['saved'])
        self.assertEqual(body['item']['platformLabel'], '手动输入')
        review = body['review']
        self.assertEqual(review['verdict'], 'skim')
        self.assertEqual(review['verdictLabel'], '快进看')
        self.assertEqual(review['alignment']['key'], 'partial')
        self.assertIn('只差一档', review['alignment']['note'])
        self.assertEqual([row['label'] for row in review['scores']],
                         ['信息增量', '证据与来源', '逻辑严谨', '行动价值'])
        self.assertEqual(review['techniques'][0]['name'], '收入暗示')
        self.assertIn('你的转述', review['basis'])
        self.assertIn('你提供的高赞评论', review['basis'])
        self.assertIn('你的第一判断', review['basis'])
        self.assertNotIn('公开互动数据', review['basis'])

        rid = body['recordId']
        listed = self.client.get('/content-lab/api/watch-reviews').json()
        self.assertEqual(listed['total'], 1)
        self.assertEqual(listed['items'][0]['id'], rid)
        self.assertEqual(listed['items'][0]['alignment']['key'], 'partial')

        detail = self.client.get('/content-lab/api/watch-reviews/%d' % rid)
        self.assertEqual(detail.status_code, 200, detail.text)
        full = detail.json()['item']
        self.assertEqual(full['title'], 'AI 副业三个月月入过万')
        self.assertEqual(full['firstTake'], '看完有点心动，觉得可以照着做。')
        self.assertEqual(len(full['scores']), 4)
        self.assertIn('材料未说明', full['caveat'])

    def test_prompt_forbids_watching_claims_and_user_flattery(self):
        self._llm()
        self._manual()
        args = content_lab._post_llm.call_args
        system, user_text = args[0]
        self.assertIn('不得声称看过视频画面', system)
        self.assertIn('不要迎合', system)
        self.assertIn('点赞、粉丝和播放量不能当质量证据', system)
        self.assertIn('用户第一判断：值得看完（把握 70%）', user_text)
        self.assertIn('评论区很多人问训练营链接', user_text)
        self.assertIn(TRANSCRIPT, user_text)

    def test_link_path_uses_redfox_and_caches_payload(self):
        self._llm()
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_xhs_detail_payload()) as post:
            resp = self.client.post('/content-lab/api/watch-review', json={
                'url': 'https://www.xiaohongshu.com/explore/64abc123456789',
                'content': TRANSCRIPT,
                'userVerdict': 'worth',
                'confidence': 70,
            })
            self.assertEqual(resp.status_code, 200, resp.text)
            body = resp.json()
            self.assertEqual(body['item']['platformLabel'], '小红书')
            self.assertIn('公开互动数据', body['review']['basis'])
            self.assertFalse(body['cached'])
            self.assertAlmostEqual(body['cost'], 0.04)
            self.assertEqual(post.call_count, 1)
            detail_call = post.call_args[0][1]
            self.assertEqual(detail_call['workId'], '64abc123456789')

            second = self.client.post('/content-lab/api/watch-review', json={
                'url': 'https://www.xiaohongshu.com/explore/64abc123456789',
                'content': TRANSCRIPT,
                'userVerdict': 'worth',
                'confidence': 70,
            })
            self.assertEqual(second.status_code, 200, second.text)
            self.assertTrue(second.json()['cached'])
            self.assertEqual(post.call_count, 1)

    def test_link_path_accepts_share_text(self):
        self._llm()
        share = ('复制打开小红书，看看【小A的作品】AI 副业复盘 '
                 'https://www.xiaohongshu.com/explore/64abc123456789'
                 '?xsec_token=abc，复制此链接')
        with mock.patch.object(content_lab.redfox_client, 'post',
                               return_value=_xhs_detail_payload()) as post:
            resp = self.client.post('/content-lab/api/watch-review', json={
                'url': share,
                'content': TRANSCRIPT,
                'userVerdict': 'worth',
                'confidence': 70,
            })
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['item']['platformLabel'], '小红书')
        self.assertEqual(post.call_count, 1)
        self.assertEqual(post.call_args[0][1]['workId'], '64abc123456789')

    def test_unrecognized_url_text_rejected(self):
        resp = self._manual(url='这段分享文案里没有作品链接')
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertIn('没找到', resp.json()['detail'])

    def test_score_clamping_and_defaults(self):
        reply = dict(MODEL_REPLY)
        reply['scores'] = {'signal': 9, 'evidence': -3, 'logic': 4, 'action': 3}
        reply['scoreReasons'] = {'signal': '很多', 'evidence': '很少',
                                 'logic': '还行', 'action': '可做'}
        reply['weaknesses'] = []
        self._llm(reply)
        body = self._manual().json()
        scores = {row['key']: row['score'] for row in body['review']['scores']}
        self.assertEqual(scores, {'signal': 5, 'evidence': 0,
                                  'logic': 4, 'action': 3})
        self.assertEqual(body['review']['weaknesses'], [])

    def test_malformed_model_output_502(self):
        self._llm('这不是 JSON')
        resp = self._manual()
        self.assertEqual(resp.status_code, 502, resp.text)

    def test_invalid_verdict_502(self):
        reply = dict(MODEL_REPLY)
        reply['verdict'] = 'maybe'
        self._llm(reply)
        self.assertEqual(self._manual().status_code, 502)

    def test_missing_score_502(self):
        reply = dict(MODEL_REPLY)
        reply['scores'] = {'signal': 3, 'evidence': 1, 'logic': 2}
        self._llm(reply)
        self.assertEqual(self._manual().status_code, 502)

    def test_records_are_per_account(self):
        self._llm()
        rid = self._manual().json()['recordId']
        self.user['name'] = 'u2'
        listed = self.client.get('/content-lab/api/watch-reviews')
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertEqual(listed.json()['total'], 0)
        detail = self.client.get('/content-lab/api/watch-reviews/%d' % rid)
        self.assertEqual(detail.status_code, 404)


class OverviewWatchTest(unittest.TestCase):
    def test_record_overview_entry_links_back(self):
        row = {
            'id': 7,
            'tool': 'watch-judge',
            'title': 'AI 副业三个月月入过万',
            'created_at': '2026-12-06 10:00:00',
            'payload': {
                'title': 'AI 副业三个月月入过万',
                'platformLabel': '小红书',
                'url': 'https://www.xiaohongshu.com/explore/64abc123456789',
                'userVerdictLabel': '值得看完',
                'verdictLabel': '快进看',
                'confidence': 70,
                'summary': '有具体做法，但证据不可核查。',
                'alignment': {'key': 'partial', 'label': '部分一致', 'note': ''},
                'scores': [
                    {'label': '信息增量', 'score': 3},
                    {'label': '证据与来源', 'score': 1},
                    {'label': '逻辑严谨', 'score': 2},
                    {'label': '行动价值', 'score': 4},
                ],
                'takeaway': '先低成本试一个账号。',
                'verify': '收入截图和课程资质。',
            },
        }
        item = overview._item(row)
        self.assertIsNotNone(item)
        self.assertEqual(item['name'], '观看判断')
        self.assertEqual(item['href'], '/content-lab?tab=watch')
        self.assertTrue(item['deep'])
        self.assertEqual(item['status'], '部分一致')
        self.assertIn('证据不可核查', item['excerpt'])
        detail = '\n'.join(item['detail'])
        self.assertIn('你的判断：值得看完（把握 70%）', detail)
        self.assertIn('信息增量 3/5', detail)
        self.assertIn('该核实：收入截图和课程资质。', detail)


class WatchAlignmentTest(unittest.TestCase):
    def test_agree_partial_disagree(self):
        scores = [
            {'key': 'signal', 'label': '信息增量', 'score': 1, 'reason': '没数据'},
            {'key': 'evidence', 'label': '证据与来源', 'score': 2, 'reason': '缺来源'},
            {'key': 'logic', 'label': '逻辑严谨', 'score': 2, 'reason': '以偏概全'},
            {'key': 'action', 'label': '行动价值', 'score': 3, 'reason': '可试'},
        ]
        agree = content_lab._watch_alignment('skim', 'skim', scores)
        self.assertEqual(agree['key'], 'agree')
        partial = content_lab._watch_alignment('worth', 'skim', scores)
        self.assertEqual(partial['key'], 'partial')
        disagree = content_lab._watch_alignment('worth', 'skip', scores)
        self.assertEqual(disagree['key'], 'disagree')
        self.assertIn('信息增量', disagree['note'])
        none = content_lab._watch_alignment('', 'skim', scores)
        self.assertEqual(none['key'], '')

    def test_verdict_order_not_lexical(self):
        # worth → skim 只差一档，skim → skip 也只差一档。
        scores = [{'key': 'signal', 'label': '信息增量', 'score': 3, 'reason': ''}]
        self.assertEqual(
            content_lab._watch_alignment('skim', 'worth', scores)['key'], 'partial')
        self.assertEqual(
            content_lab._watch_alignment('skip', 'skip', scores)['key'], 'agree')
        self.assertEqual(
            content_lab._watch_alignment('skip', 'worth', scores)['key'], 'disagree')


if __name__ == '__main__':
    unittest.main()
