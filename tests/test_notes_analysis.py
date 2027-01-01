# -*- coding: utf-8 -*-
# 每日笔记 AI 分析测试：周期换算、统计、缓存 / 失效、额度、账号隔离、降级。
# 全部使用临时 SQLite，模型调用一律 mock，不访问外部服务。
import json
import os
import shutil
import sys
import tempfile
import unittest
from datetime import date
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import daily_notes  # noqa: E402
from app import notes_analysis  # noqa: E402
from app import storage  # noqa: E402

_GOOD = {
    'headline': '这周推进了主要任务',
    'summary': '记录集中在工作，完成度不错，但还有一件事没有收尾。',
    'strengths': [
        {'title': '接口收尾及时', 'evidence': '11-24 记录写到了完成接口', 'day': '2026-11-24'},
        {'title': '', 'evidence': '', 'day': 'bad'},
    ],
    'gaps': [
        {'title': '测试环境不稳定', 'evidence': '连续两天提到', 'impact': '拖慢联调'},
        {'title': '', 'evidence': '', 'impact': '应丢掉'},
    ],
    'improvements': [
        {'action': '先搭稳定测试环境', 'how': '固定依赖版本并记录启动命令', 'why': '避免重复排查'},
        {'action': '', 'how': '空动作应丢掉'},
    ],
    'nextPlan': {
        'label': '明天',
        'focus': '先把阻塞联调的问题解决',
        'adjustments': ['上午先处理测试环境', '下午再推进新功能'],
        'actions': [
            {'action': '整理测试环境启动步骤', 'why': '周记里反复提到', 'when': '明天上午'},
            {'action': '', 'why': '空动作应丢掉'},
        ],
    },
    'connections': [
        {'currentDay': '2026-11-24', 'current': '完成接口',
         'pastDay': '2026-11-10', 'past': '开始设计接口',
         'relation': '同一件事的起点和收尾', 'suggestion': '回看当时的约束是否都满足'},
        {'currentDay': 'bad', 'current': '日期不合法也应保留摘要',
         'pastDay': 'bad', 'past': '过去摘要', 'relation': '模型给的日期不合法', 'suggestion': ''},
        {'past': '', 'relation': '', 'suggestion': '空关联应丢掉'},
    ],
    'highlights': [
        {'day': '2026-11-24', 'title': '完成接口', 'detail': '当天记录里写到了收尾。',
         'importance': 2},
        {'day': 'bad-day', 'title': '日期不合法也应保留标题'},
        {},
    ],
    'themes': [
        {'name': '工作', 'count': 5, 'note': '出现最多'},
        {'name': '', 'count': 9, 'note': '空名字应丢掉'},
    ],
    'blockers': ['测试环境不稳定'],
    'patterns': ['晚上更容易进入状态'],
    'suggestions': [
        {'action': '先把未收尾的事情拆小', 'why': '周记里连续两天提到', 'when': '明天'},
        {'action': '', 'why': '空动作应丢掉'},
    ],
    'questions': ['下周最重要的一件事是什么？'],
}


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-analysis-')
        self.old = {key: os.environ.get(key) for key in (
            'TB_DB_PATH', 'NOTES_DIR', 'NOTES_ANALYSIS_DAILY')}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        os.environ['NOTES_DIR'] = os.path.join(self.tmp, 'notes')
        os.environ.pop('NOTES_ANALYSIS_DAILY', None)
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

    def note(self, day='2026-11-24', content='今天推进了接口', tags=None,
             importance=0, user='u1'):
        return storage.daily_note_add(user, day, content, tags or [], importance)


class _ApiCase(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        app = FastAPI()
        app.include_router(daily_notes.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)

    def _post(self, period='day', date='2026-11-24', force=False):
        return self.client.post('/notes/api/analysis',
                                json={'period': period, 'date': date, 'force': force})


class PeriodRangeTest(_EnvCase):
    def test_day_week_month(self):
        day = notes_analysis.period_range('day', '2026-11-27')
        self.assertEqual((day['start'], day['end'], day['key']),
                         ('2026-11-27', '2026-11-27', '2026-11-27'))

        week = notes_analysis.period_range('week', '2026-11-27')
        self.assertEqual((week['start'], week['end'], week['key']),
                         ('2026-11-23', '2026-11-29', '2026-W48'))
        # 周日也归到同一周。
        self.assertEqual(notes_analysis.period_range('week', '2026-11-29')['key'],
                         '2026-W48')

        month = notes_analysis.period_range('month', '2026-11-27')
        self.assertEqual((month['start'], month['end'], month['key']),
                         ('2026-11-01', '2026-11-30', '2026-11'))
        # 闰年二月。
        leap = notes_analysis.period_range('month', '2028-02-10')
        self.assertEqual((leap['start'], leap['end']), ('2028-02-01', '2028-02-29'))

    def test_invalid_period_and_date(self):
        # period_range 接受大小写并统一成小写；空值默认按日处理。
        self.assertEqual(notes_analysis.period_range('DAY', '2026-11-27')['period'], 'day')
        self.assertEqual(notes_analysis.period_range('', '2026-11-27')['period'], 'day')
        for period in ('year', 'weeks'):
            with self.assertRaises(notes_analysis.AnalysisError):
                notes_analysis.period_range(period, '2026-11-27')
        for bad in ('2026-02-30', '2026/11/27', 'abc'):
            with self.assertRaises(notes_analysis.AnalysisError):
                notes_analysis.period_range('day', bad)


class StatsTest(_EnvCase):
    def test_stats_and_hash(self):
        a = self.note(day='2026-11-24', content='第一条记录', tags=['工作'], importance=2)
        late = self.note(day='2026-11-24', content='同一天第二条', tags=['工作', '灵感'])
        self.note(day='2026-11-26', content='', tags=['生活'])
        info = notes_analysis.period_range('week', '2026-11-24')
        rows = storage.daily_note_range('u1', info['start'], info['end'])
        image = storage.daily_note_image_period_total('u1', info['start'], info['end'])
        stats = notes_analysis._stats(rows, image, info)
        self.assertEqual(stats['noteCount'], 3)
        self.assertEqual(stats['textCount'], 2)
        self.assertEqual(stats['activeDays'], 2)
        self.assertEqual(stats['periodDays'], 7)
        self.assertEqual(stats['importanceCounts'], [2, 0, 1])
        self.assertEqual(stats['tags'][0], {'name': '工作', 'count': 2})
        self.assertEqual(len(stats['daily']), 7)
        self.assertEqual(stats['daily'][0], {'day': '2026-11-23', 'count': 0})

        before = notes_analysis._input_hash(info, rows, image)
        self.assertNotEqual(before, notes_analysis._input_hash(
            info, [dict(row, tags=['工作', '新标签']) for row in rows], image))
        self.assertNotEqual(before, notes_analysis._input_hash(
            info, [dict(row, content=row['content'] + '加') for row in rows], image))
        self.assertEqual(a['id'], rows[0]['id'])
        self.assertEqual(late['id'], rows[1]['id'])

    def test_markup_is_stripped_before_analysis(self):
        self.assertEqual(
            notes_analysis._plain_text('**重点**和==高亮==以及==red|红色=='),
            '重点和高亮以及红色')
        self.note(day='2026-11-24', content='**接口**联调==green|完成==', tags=['工作'])
        # 只有标记、没有正文的笔记不应算作文字记录。
        self.note(day='2026-11-24', content='**==', tags=['工作'])
        info = notes_analysis.period_range('day', '2026-11-24')
        rows = storage.daily_note_range('u1', info['start'], info['end'])
        stats = notes_analysis._stats(rows, {}, info)
        self.assertEqual(stats['noteCount'], 2)
        self.assertEqual(stats['textCount'], 1)
        self.assertEqual(stats['totalChars'], len('接口联调完成'))
        text, coverage = notes_analysis._compose_input(rows, info)
        self.assertIn('接口联调完成', text)
        self.assertNotIn('**', text)
        self.assertNotIn('==', text)
        self.assertEqual(coverage['total'], 1)

    def test_redacts_obvious_secrets_before_prompt(self):
        line = notes_analysis._note_line({
            'day': '2026-11-24',
            'content': ('正常推进项目。password=abcdef123 手机 13800138000 '
                        '邮箱 me@example.com 证件 11010519491231002X '
                        'token abcdefghijklmnopqrstuvwxyz0123456789'),
            'tags': ['工作'],
            'created_at': '2026-11-24T09:30:00',
        })
        self.assertIn('正常推进项目', line)
        for hidden in ('abcdef123', '13800138000', 'me@example.com',
                       '11010519491231002X', 'abcdefghijklmnopqrstuvwxyz0123456789'):
            self.assertNotIn(hidden, line)
        self.assertIn('[手机号已隐藏]', line)
        self.assertIn('[邮箱已隐藏]', line)

    def test_history_candidates_find_related_records(self):
        current = self.note(day='2026-11-24', content='接口联调完成，开始补测试',
                            tags=['工作'], importance=1)
        related = self.note(day='2026-11-10', content='接口设计和约束讨论',
                            tags=['工作'])
        self.note(day='2026-11-11', content='买菜和做饭', tags=['生活'])
        self.note(day='2026-11-12', content='', tags=['工作'])
        info = notes_analysis.period_range('day', '2026-11-24')
        rows = storage.daily_note_range('u1', info['start'], info['end'])
        history = notes_analysis._history_rows('u1', info)
        selected = notes_analysis._pick_history(history, rows, 'day')
        self.assertIn(related['id'], [row['id'] for row in selected])
        text, meta = notes_analysis._compose_history(history, selected, info)
        self.assertIn('接口设计和约束讨论', text)
        self.assertIn('#%d' % related['id'], text)
        self.assertNotIn('买菜和做饭', text)
        # 空白笔记不算可用候选，所以只有 2 条文字记录。
        self.assertEqual(meta['available'], 2)
        self.assertEqual(meta['included'], 1)

        # 当前周期没有任何可匹配信号时，兜底取最近几条，交给模型判断。
        empty_current = []
        fallback = notes_analysis._pick_history(history, empty_current, 'day')
        self.assertTrue(fallback)
        self.assertLessEqual(len(fallback), 4)
        self.assertEqual(current['id'], rows[0]['id'])

    def test_history_hash_and_partial_day_prompt(self):
        current = self.note(day='2026-11-24', content='接口联调', tags=['工作'])
        past = self.note(day='2026-11-10', content='接口设计', tags=['工作'])
        info = notes_analysis.period_range('day', '2026-11-24')
        rows = storage.daily_note_range('u1', info['start'], info['end'])
        history = notes_analysis._history_rows('u1', info)
        before = notes_analysis._input_hash(info, rows, {}, history)
        self.assertNotEqual(before, notes_analysis._input_hash(
            info, rows, {}, [dict(row, content=row['content'] + '补充') for row in history]))

        today = notes_analysis.period_range('day', date.today().isoformat())
        self.assertTrue(today['partial'])
        self.assertTrue(today['as_of'])
        self.assertIn('截至', notes_analysis._messages(
            today, {'noteCount': 1}, {}, '一条记录')[1]['content'])
        self.assertEqual(current['day'], '2026-11-24')
        self.assertEqual(past['day'], '2026-11-10')

    def test_month_uses_weekly_rollups(self):
        self.note(day='2026-11-02', content='第一周记录', tags=['工作'])
        self.note(day='2026-11-03', content='第一周第二条', tags=['工作'])
        self.note(day='2026-11-10', content='第二周记录', tags=['生活'], importance=1)
        info = notes_analysis.period_range('month', '2026-11-15')
        rows = storage.daily_note_range('u1', info['start'], info['end'])
        text, coverage = notes_analysis._compose_input(rows, info)
        self.assertEqual(coverage['mode'], 'weeks')
        self.assertEqual(coverage['total'], 3)
        self.assertIn('第 1 周', text)
        self.assertIn('第 2 周', text)
        self.assertIn('代表记录', text)
        self.assertIn('标签：工作(2)', text)


class AnalysisApiTest(_ApiCase):
    def test_view_has_stats_without_calling_model(self):
        self.note(day='2026-11-24', content='今天推进了接口', tags=['工作'], importance=1)
        with mock.patch.object(notes_analysis, '_chat') as chat, \
                mock.patch.object(notes_analysis, 'llm_ready', return_value=True):
            data = self.client.get('/notes/api/analysis?period=day&date=2026-11-24').json()
        chat.assert_not_called()
        self.assertTrue(data['ok'])
        self.assertEqual(data['periodKey'], '2026-11-24')
        self.assertEqual(data['stats']['noteCount'], 1)
        self.assertIsNone(data['analysis'])
        self.assertTrue(data['aiReady'])
        self.assertEqual(data['quota']['remaining'], notes_analysis.daily_limit())

    def test_generate_cache_and_force(self):
        self.note(day='2026-11-24', content='今天推进了接口', tags=['工作'], importance=2)
        with mock.patch.object(notes_analysis, '_chat',
                               return_value=json.dumps(_GOOD, ensure_ascii=False)) as chat, \
                mock.patch.object(notes_analysis, 'llm_ready', return_value=True):
            first = self._post()
            self.assertEqual(first.status_code, 200, first.text)
            data = first.json()
            self.assertTrue(data['meta']['generated'])
            self.assertEqual(data['analysis']['headline'], '这周推进了主要任务')
            self.assertEqual(len(data['analysis']['strengths']), 1)
            self.assertEqual(data['analysis']['strengths'][0]['day'], '2026-11-24')
            self.assertEqual(len(data['analysis']['gaps']), 1)
            self.assertEqual(len(data['analysis']['improvements']), 1)
            self.assertEqual(data['analysis']['nextPlan']['label'], '明天')
            self.assertEqual(len(data['analysis']['nextPlan']['actions']), 1)
            self.assertEqual(len(data['analysis']['connections']), 2)
            self.assertEqual(data['analysis']['connections'][1]['pastDay'], '')
            self.assertEqual(len(data['analysis']['highlights']), 2)
            self.assertEqual(data['analysis']['highlights'][1]['day'], '')
            self.assertEqual([item['name'] for item in data['analysis']['themes']], ['工作'])
            self.assertEqual(len(data['analysis']['suggestions']), 1)
            self.assertFalse(data['analysis']['degraded'])
            self.assertEqual(chat.call_count, 1)
            self.assertIn('分析周期', chat.call_args[0][1][1]['content'])

            again = self._post()
            self.assertEqual(again.status_code, 200, again.text)
            self.assertFalse(again.json()['meta']['generated'])
            self.assertEqual(again.json()['meta']['message'], '已读取上次的分析。')
            self.assertEqual(chat.call_count, 1)

            forced = self._post(force=True)
            self.assertEqual(forced.status_code, 200, forced.text)
            self.assertTrue(forced.json()['meta']['generated'])
            self.assertEqual(chat.call_count, 2)
            self.assertEqual(forced.json()['quota']['used'], 2)

    def test_stale_cache_and_regenerate(self):
        item = self.note(day='2026-11-24', content='短内容')
        with mock.patch.object(notes_analysis, '_chat',
                               return_value=json.dumps(_GOOD, ensure_ascii=False)) as chat, \
                mock.patch.object(notes_analysis, 'llm_ready', return_value=True):
            self.assertEqual(self._post().status_code, 200)
            storage.daily_note_update('u1', item['id'], '2026-11-24', '内容改长了一些', [], 0)
            view = self.client.get('/notes/api/analysis?period=day&date=2026-11-24').json()
            self.assertTrue(view['meta']['stale'])
            # 笔记变了：即使不传 force，也应该重新生成。
            refreshed = self._post()
            self.assertEqual(refreshed.status_code, 200, refreshed.text)
            self.assertTrue(refreshed.json()['meta']['generated'])
            self.assertFalse(refreshed.json()['meta']['stale'])
            self.assertEqual(chat.call_count, 2)

    def test_empty_text_and_missing_model(self):
        resp = self._post()
        self.assertEqual(resp.status_code, 400, resp.text)

        self.note(day='2026-11-24', content='有文字')
        with mock.patch.object(notes_analysis, 'llm_ready', return_value=False):
            resp = self._post()
        self.assertEqual(resp.status_code, 503, resp.text)
        self.assertIn('模型', resp.json()['message'])

        # 只有图片 / 空文字，也不能生成。
        storage.daily_note_add('u1', '2026-11-25', '', ['图片'], 0)
        with mock.patch.object(notes_analysis, 'llm_ready', return_value=True):
            resp = self._post(date='2026-11-25')
        self.assertEqual(resp.status_code, 400, resp.text)

    def test_degraded_fallback(self):
        self.note(day='2026-11-24', content='有文字')
        with mock.patch.object(notes_analysis, '_chat',
                               return_value='模型直接说了一段话，不是 JSON。') as chat, \
                mock.patch.object(notes_analysis, 'llm_ready', return_value=True):
            resp = self._post()
        self.assertEqual(resp.status_code, 200, resp.text)
        analysis = resp.json()['analysis']
        self.assertTrue(analysis['degraded'])
        self.assertIn('不是 JSON', analysis['summary'])
        self.assertEqual(chat.call_count, 1)

    def test_quota_and_isolation_and_delete(self):
        os.environ['NOTES_ANALYSIS_DAILY'] = '1'
        self.note(day='2026-11-24', content='有文字')
        with mock.patch.object(notes_analysis, '_chat',
                               return_value=json.dumps(_GOOD, ensure_ascii=False)), \
                mock.patch.object(notes_analysis, 'llm_ready', return_value=True):
            self.assertEqual(self._post().status_code, 200)
            over = self._post(force=True)
            self.assertEqual(over.status_code, 429, over.text)
            self.assertIn('次数', over.json()['message'])

            view = self.client.get('/notes/api/analysis?period=day&date=2026-11-24').json()
            self.assertIsNotNone(view['analysis'])
            self.assertEqual(view['quota']['remaining'], 0)

            # 另一个账号看不到这份缓存，也没有用它扣额度。
            self.user['name'] = 'u2'
            other = self.client.get('/notes/api/analysis?period=day&date=2026-11-24').json()
            self.assertIsNone(other['analysis'])
            self.assertEqual(other['stats']['noteCount'], 0)
            self.assertEqual(other['quota']['used'], 0)
            self.assertEqual(self._post().status_code, 400)

            self.user['name'] = 'u1'
            removed = self.client.delete(
                '/notes/api/analysis?period=day&date=2026-11-24')
            self.assertEqual(removed.status_code, 200, removed.text)
            self.assertEqual(removed.json()['removed'], 1)
            after = self.client.get('/notes/api/analysis?period=day&date=2026-11-24').json()
            self.assertIsNone(after['analysis'])
            self.assertEqual(after['stats']['noteCount'], 1)

    def test_invalid_params(self):
        self.assertEqual(self.client.get('/notes/api/analysis?period=year').status_code, 400)
        self.assertEqual(self.client.get('/notes/api/analysis?date=bad').status_code, 400)
        self.assertEqual(self._post(period='year').status_code, 400)
        self.assertEqual(self._post(date='2026-02-30').status_code, 400)


class _FakeResponse:
    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def json(self):
        return self._payload


def _reply(content='', finish='stop', reasoning='', model='deepseek-chat'):
    message = {'content': content}
    if reasoning:
        message['reasoning_content'] = reasoning
    return {'model': model,
            'choices': [{'finish_reason': finish, 'message': message}]}


class NotesChatTest(unittest.TestCase):
    """模型响应处理：空正文自动重试、推理内容兜底、错误信息可诊断。"""

    def _chat(self, side_effect, period='day'):
        with mock.patch.object(notes_analysis, 'llm_key', return_value='k'), \
                mock.patch.object(notes_analysis, 'llm_model',
                                  return_value='deepseek-chat'), \
                mock.patch.object(notes_analysis, 'llm_endpoint',
                                  return_value='https://example.invalid/chat/completions'), \
                mock.patch.object(notes_analysis.requests, 'post',
                                  side_effect=side_effect) as post:
            try:
                text = notes_analysis._chat(
                    period, [{'role': 'user', 'content': '记了几条笔记'}])
                return text, post
            except notes_analysis.AnalysisError as exc:
                return exc, post

    def test_retries_empty_content_with_larger_budget(self):
        calls = []

        def fake_post(url, **kwargs):
            calls.append(kwargs['json'])
            if len(calls) == 1:
                return _FakeResponse(_reply('', finish='length'))
            return _FakeResponse(_reply('{"headline": "完成", "summary": "有内容"}'))

        text, post = self._chat(fake_post)
        self.assertIn('"headline"', text)
        self.assertEqual(post.call_count, 2)
        self.assertGreater(calls[1]['max_tokens'], calls[0]['max_tokens'])
        self.assertLessEqual(calls[1]['max_tokens'],
                             notes_analysis.CHAT_RETRY_MAX_TOKENS)

    def test_retries_truncated_json(self):
        calls = []

        def fake_post(url, **kwargs):
            calls.append(kwargs['json'])
            if len(calls) == 1:
                return _FakeResponse(_reply(
                    '{"headline": "写到一半", "summary": "被截断', finish='length'))
            return _FakeResponse(_reply('{"headline": "完整", "summary": "补齐了"}'))

        text, post = self._chat(fake_post)
        self.assertIn('"headline": "完整"', text)
        self.assertEqual(post.call_count, 2)
        self.assertGreater(len(calls[1]['messages']), len(calls[0]['messages']))

    def test_uses_reasoning_content_when_content_empty(self):
        reasoning = ('先整理记录。\n{"headline": "推进", "summary": "完成两件事", '
                     '"strengths": [], "gaps": [], "improvements": [], '
                     '"nextPlan": {}, "connections": []}')
        text, post = self._chat(
            lambda url, **kwargs: _FakeResponse(
                _reply('', reasoning=reasoning)))
        self.assertIn('"headline"', text)
        self.assertEqual(post.call_count, 1)
        self.assertTrue(notes_analysis._extract_json(text))

    def test_empty_twice_reports_finish_reason_and_model(self):
        exc, post = self._chat(
            lambda url, **kwargs: _FakeResponse(
                _reply('', finish='length', model='some-reasoner')))
        self.assertIsInstance(exc, notes_analysis.AnalysisError)
        self.assertEqual(exc.status, 502)
        self.assertIn('输出达到上限', str(exc))
        self.assertIn('some-reasoner', str(exc))
        self.assertEqual(post.call_count, 2)

    def test_accepts_content_parts(self):
        payload = {'model': 'relay',
                   'choices': [{'finish_reason': 'stop', 'message': {
                       'content': [{'type': 'text', 'text': '{"headline": "分片"}'}]}}]}
        text, post = self._chat(lambda url, **kwargs: _FakeResponse(payload))
        self.assertEqual(text, '{"headline": "分片"}')
        self.assertEqual(post.call_count, 1)


if __name__ == '__main__':
    unittest.main()
