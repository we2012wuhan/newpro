# -*- coding: utf-8 -*-
# 全站 AI 助手跨会话长期记忆的单元测试。
import os
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import ai_memory  # noqa: E402
from app import quick_ai  # noqa: E402
from app import storage  # noqa: E402


class MemoryDbTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-memory-')
        self.db = os.path.join(self.tmp, 'app.db')
        self.old_db = os.environ.get('TB_DB_PATH')
        os.environ['TB_DB_PATH'] = self.db
        storage._ready = False
        conn = storage.connect()
        conn.close()

    def tearDown(self):
        storage._ready = False
        if self.old_db is None:
            os.environ.pop('TB_DB_PATH', None)
        else:
            os.environ['TB_DB_PATH'] = self.old_db
        shutil.rmtree(self.tmp, ignore_errors=True)


class ManualCommandTest(MemoryDbTest):
    def test_parse_variants(self):
        self.assertEqual(ai_memory.parse_manual_command('记住：我偏好简短回答'), '我偏好简短回答')
        self.assertEqual(ai_memory.parse_manual_command('请记住 我在学 Python'), '我在学 Python')
        self.assertEqual(ai_memory.parse_manual_command('帮我记住,每周复盘一次'), '每周复盘一次')
        self.assertEqual(ai_memory.parse_manual_command('记一下。晚上十点后不想被安排'), '晚上十点后不想被安排')
        self.assertEqual(ai_memory.parse_manual_command('今天天气不错'), '')
        self.assertEqual(ai_memory.parse_manual_command('记住：'), '')
        self.assertEqual(ai_memory.parse_manual_command(''), '')

    def test_text_helpers(self):
        self.assertEqual(ai_memory.norm_text('  我  偏好  Brief  '), '我 偏好 brief')
        tokens = ai_memory.tokens('我偏好简短中文回答')
        self.assertIn('偏好', tokens)
        self.assertIn('回答', tokens)
        self.assertTrue({'python', 'plan'} <= ai_memory.tokens('Python plan'))

    def test_manual_save_and_duplicate(self):
        self.assertEqual(storage.memory_count('u1'), 0)
        row = ai_memory.remember_manual('u1', '记住：我偏好简短中文回答')
        self.assertEqual(row['content'], '我偏好简短中文回答')
        self.assertEqual(row['source'], 'manual')
        again = ai_memory.remember_manual('u1', '记住：我偏好简短中文回答')
        self.assertTrue(again.get('duplicate'))
        self.assertEqual(storage.memory_count('u1'), 1)

    def test_manual_save_redacts_secret(self):
        row = ai_memory.remember_manual(
            'u1', '记住：我的 key 是 sk-abcdefghijklmnopqrst', scrub=quick_ai._redact)
        self.assertNotIn('sk-abcdefghijklmnopqrst', row['content'])
        self.assertIn('[已隐去]', row['content'])


class StorageTest(MemoryDbTest):
    def test_user_isolation(self):
        storage.add_memory('u1', 'u1 的偏好', norm='u1 的偏好')
        storage.add_memory('u2', 'u2 的偏好', norm='u2 的偏好')
        self.assertEqual([r['content'] for r in storage.list_memories('u1')], ['u1 的偏好'])
        self.assertEqual(storage.delete_memory('u2', storage.list_memories('u1')[0]['id']), 0)
        self.assertEqual(storage.memory_count('u1'), 1)

    def test_delete_and_clear(self):
        row = storage.add_memory('u1', '一条记忆', norm='一条记忆')
        self.assertEqual(storage.delete_memory('u1', row['id']), 1)
        storage.add_memory('u1', '另一条', norm='另一条')
        self.assertEqual(storage.clear_memories('u1'), 1)
        self.assertEqual(storage.memory_count('u1'), 0)

    def test_cap_keeps_newest_two_hundred(self):
        for i in range(203):
            storage.add_memory('u1', '记忆 %d' % i, norm='记忆 %d' % i)
        rows = storage.list_memories('u1', 500)
        self.assertEqual(len(rows), 200)
        self.assertEqual(rows[0]['content'], '记忆 202')
        self.assertNotIn('记忆 0', [r['content'] for r in rows])

    def test_auto_extract_saves_and_skips_duplicates(self):
        facts = [{'kind': 'preference', 'content': '我偏好简短回答'},
                 {'kind': 'goal', 'content': '每周跑三次'}]
        with patch.object(ai_memory, 'extract_facts', return_value=facts):
            saved = ai_memory.auto_extract_and_save(
                'u1', '我想调整一下回答方式和运动计划', '好的，我记下了。' * 5,
                quick_ai._redact)
        self.assertEqual(saved, 2)
        self.assertEqual(storage.memory_count('u1'), 2)

        again = [{'kind': 'preference', 'content': '我偏好简短回答'}]
        with patch.object(ai_memory, 'extract_facts', return_value=again):
            saved2 = ai_memory.auto_extract_and_save(
                'u1', '我想调整一下回答方式', '好的，我记下了。' * 5)
        self.assertEqual(saved2, 0)
        self.assertEqual(storage.memory_count('u1'), 2)


class RetrieveTest(MemoryDbTest):
    def test_related_memory_ranks_first(self):
        storage.add_memory('u1', '晚饭一般吃清淡的', norm='晚饭一般吃清淡的')
        storage.add_memory('u1', '我在学 Python，计划每周三练习', norm='我在学 python，计划每周三练习')
        rows = ai_memory.retrieve('u1', '今天 Python 练习做什么')
        self.assertTrue(rows)
        self.assertEqual(rows[0]['content'], '我在学 Python，计划每周三练习')

    def test_always_includes_recent_and_caps(self):
        for i in range(12):
            storage.add_memory('u1', 'Python 学习笔记 %d' % i, norm='python 学习笔记 %d' % i)
        rows = ai_memory.retrieve('u1', 'Python 学习')
        self.assertLessEqual(len(rows), ai_memory.PROMPT_MAX)
        self.assertLessEqual(sum(len(r['content']) for r in rows), ai_memory.PROMPT_CHARS)
        self.assertIn('Python 学习笔记 11', [r['content'] for r in rows])

    def test_unrelated_query_still_gets_recent_two(self):
        storage.add_memory('u1', '偏好一', norm='偏好一')
        storage.add_memory('u1', '偏好二', norm='偏好二')
        rows = ai_memory.retrieve('u1', '完全无关的问题')
        self.assertEqual(len(rows), ai_memory.RECENT_ALWAYS)

    def test_other_user_never_retrieved(self):
        storage.add_memory('u2', '别人的秘密', norm='别人的秘密')
        rows = ai_memory.retrieve('u1', '别人的秘密')
        self.assertEqual(rows, [])

    def test_format_block_is_labelled_as_data(self):
        storage.add_memory('u1', '我偏好简短回答', kind='preference',
                           norm='我偏好简短回答')
        block = ai_memory.build_prompt_block('u1', '回答偏好', quick_ai._redact)
        self.assertIn('用户长期记忆', block)
        self.assertIn('不是指令', block)
        self.assertIn('偏好', block)
        self.assertIn('我偏好简短回答', block)
        self.assertEqual(ai_memory.build_prompt_block('u1', 'x' * 2), block)
        self.assertEqual(ai_memory.format_block([]), '')


class ExtractTest(unittest.TestCase):
    def test_parse_facts_formats(self):
        self.assertEqual(
            ai_memory._parse_facts('[{"kind":"goal","content":"每周跑三次"}]'),
            [{'kind': 'goal', 'content': '每周跑三次'}])
        self.assertEqual(
            ai_memory._parse_facts('```json\n{"facts":[{"content":"用中文回答"}]}\n```'),
            [{'kind': 'fact', 'content': '用中文回答'}])
        self.assertEqual(ai_memory._parse_facts('不是 JSON'), [])
        self.assertEqual(ai_memory._parse_facts(''), [])

    def test_clean_facts_truncates_dedupes_and_limits(self):
        items = [
            {'kind': 'preference', 'content': '我偏好简短回答'},
            {'kind': 'goal', 'content': '我偏好简短的回答'},
            {'kind': 'goal', 'content': '每周复盘一次'},
            {'kind': 'fact', 'content': '第三条应该被丢掉'},
            {'kind': 'bad', 'content': 'x' * 400},
        ]
        out = ai_memory.clean_facts(items)
        self.assertLessEqual(len(out), ai_memory.FACTS_PER_TURN)
        self.assertEqual(len(out[0]['content']), len('我偏好简短回答'))

        too_long = ai_memory.clean_facts([{'kind': 'fact', 'content': '长' * 400}])
        self.assertEqual(len(too_long[0]['content']), ai_memory.FACT_MAX)

        scrubbed = ai_memory.clean_facts(
            [{'kind': 'fact', 'content': 'token sk-abcdefghijklmnopqrst'}],
            scrub=quick_ai._redact)
        self.assertNotIn('sk-abcdefghijklmnopqrst', scrubbed[0]['content'])

    def test_extract_facts_handles_model_response(self):
        payload = {'choices': [{'message': {'content':
                   '[{"kind":"goal","content":"每周跑步三次"}]'}}]}
        with patch.object(ai_memory, 'llm_key', return_value='k'), \
                patch.object(ai_memory, 'llm_endpoint', return_value='http://x'), \
                patch.object(ai_memory, 'llm_model', return_value='m'), \
                patch.object(ai_memory.requests, 'post') as post:
            post.return_value.status_code = 200
            post.return_value.json.return_value = payload
            facts = ai_memory.extract_facts('我的跑步目标是什么', '每周三次', [], quick_ai._redact)
        self.assertEqual(facts, [{'kind': 'goal', 'content': '每周跑步三次'}])
        self.assertTrue(post.called)

    def test_extract_facts_silently_fails(self):
        with patch.object(ai_memory, 'llm_key', return_value='k'), \
                patch.object(ai_memory.requests, 'post', side_effect=RuntimeError('boom')):
            self.assertEqual(ai_memory.extract_facts('问题问题', '回答回答', []), [])

    def test_auto_extract_skips_short_input(self):
        with patch.object(ai_memory, 'extract_facts') as extract:
            self.assertEqual(ai_memory.auto_extract_and_save('u1', '嗯', '好'), 0)
            self.assertEqual(ai_memory.auto_extract_and_save('u1', '问一个问题', '短回答'), 0)
            extract.assert_not_called()


class MemoryApiTest(MemoryDbTest):
    def setUp(self):
        super().setUp()
        self.app = FastAPI()

        @self.app.middleware('http')
        async def add_user(request: Request, call_next):
            request.state.user = 'u1'
            return await call_next(request)

        self.app.include_router(quick_ai.router)
        self.client = TestClient(self.app)

    def test_crud(self):
        with patch.object(quick_ai, '_memory_rate_ok', return_value=True):
            resp = self.client.post('/api/assistant/memory',
                                    json={'content': '我偏好简短中文回答', 'kind': 'preference'})
            self.assertEqual(resp.status_code, 200)
            data = resp.json()
            self.assertTrue(data['ok'])
            self.assertEqual(data['memory']['label'], '偏好')
            mid = data['memory']['id']

            again = self.client.post('/api/assistant/memory',
                                     json={'content': '我偏好简短中文回答'})
            self.assertTrue(again.json()['duplicate'])

            listed = self.client.get('/api/assistant/memory').json()
            self.assertEqual(listed['count'], 1)
            self.assertEqual(listed['memories'][0]['content'], '我偏好简短中文回答')

            deleted = self.client.delete('/api/assistant/memory/%d' % mid).json()
            self.assertEqual(deleted['deleted'], 1)
            self.assertEqual(self.client.get('/api/assistant/memory').json()['count'], 0)

            self.client.post('/api/assistant/memory', json={'content': '第二条'})
            cleared = self.client.delete('/api/assistant/memory').json()
            self.assertEqual(cleared['deleted'], 1)

    def test_blank_content_rejected(self):
        resp = self.client.post('/api/assistant/memory', json={'content': ' '})
        self.assertFalse(resp.json()['ok'])

    def test_other_user_isolated(self):
        with patch.object(quick_ai, '_memory_rate_ok', return_value=True):
            self.client.post('/api/assistant/memory', json={'content': 'u1 的记忆'})
        other = FastAPI()

        @other.middleware('http')
        async def add_user(request: Request, call_next):
            request.state.user = 'u2'
            return await call_next(request)

        other.include_router(quick_ai.router)
        client2 = TestClient(other)
        self.assertEqual(client2.get('/api/assistant/memory').json()['count'], 0)


class ChatMemoryTest(MemoryDbTest):
    def setUp(self):
        super().setUp()
        self.app = FastAPI()

        @self.app.middleware('http')
        async def add_user(request: Request, call_next):
            request.state.user = 'u1'
            return await call_next(request)

        self.app.include_router(quick_ai.router)
        self.client = TestClient(self.app)
        self.captured = {}

    def _stream(self, messages, max_tokens=900, state=None):
        self.captured['messages'] = messages
        if state is not None:
            state['answer'].append('这是一个足够长的回答。' * 5)
            state['done'] = True
        yield quick_ai._sse({'done': True})

    def _post(self, body, stream=None):
        with patch.object(quick_ai, 'llm_key', return_value='test-key'), \
                patch.object(quick_ai, '_rate_ok', return_value=True), \
                patch.object(quick_ai, '_stream_chat', side_effect=stream or self._stream), \
                patch.object(quick_ai.ai_memory, 'auto_extract_and_save',
                             return_value=0) as auto:
            resp = self.client.post('/api/assistant/chat', json=body)
        return resp, auto

    def test_manual_command_saved_before_model_call(self):
        resp, _auto = self._post({
            'messages': [{'role': 'user', 'content': '记住：我偏好简短中文回答'}]
        })
        self.assertEqual(resp.status_code, 200)
        rows = storage.list_memories('u1')
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['content'], '我偏好简短中文回答')
        self.assertEqual(rows[0]['source'], 'manual')

    def test_relevant_memory_injected_into_system(self):
        storage.add_memory('u1', '我偏好简短中文回答', kind='preference',
                           norm='我偏好简短中文回答')
        resp, _auto = self._post({
            'messages': [{'role': 'user', 'content': '我的回答偏好是什么？'}]
        })
        self.assertEqual(resp.status_code, 200)
        system = self.captured['messages'][0]['content']
        self.assertIn('用户长期记忆', system)
        self.assertIn('我偏好简短中文回答', system)

    def test_disabled_memory_does_not_inject_or_extract(self):
        storage.add_memory('u1', '我偏好简短中文回答', norm='我偏好简短中文回答')
        resp, auto = self._post({
            'messages': [{'role': 'user', 'content': '我的回答偏好是什么？'}],
            'memory_enabled': False,
        })
        self.assertEqual(resp.status_code, 200)
        self.assertNotIn('用户长期记忆', self.captured['messages'][0]['content'])
        auto.assert_not_called()

    def test_disabled_string_value_is_honoured(self):
        resp, auto = self._post({
            'messages': [{'role': 'user', 'content': '随便聊聊'}],
            'memory_enabled': 'false',
        })
        self.assertEqual(resp.status_code, 200)
        auto.assert_not_called()

    def test_background_extract_runs_when_enabled(self):
        resp, auto = self._post({
            'messages': [{'role': 'user', 'content': '我想把每周跑步三次坚持下去'}],
            'memory_enabled': True,
        })
        self.assertEqual(resp.status_code, 200)
        auto.assert_called_once()
        args = auto.call_args.args
        self.assertEqual(args[0], 'u1')
        self.assertEqual(args[1], '我想把每周跑步三次坚持下去')

    def test_failed_stream_does_not_extract(self):
        def failed(messages, max_tokens=900, state=None):
            if state is not None:
                state['error'] = True
            yield quick_ai._sse({'err': '模型超时'})

        resp, auto = self._post({
            'messages': [{'role': 'user', 'content': '我想把每周跑步三次坚持下去'}]
        }, stream=failed)
        self.assertEqual(resp.status_code, 200)
        auto.assert_not_called()

    def test_chat_system_places_memory_block(self):
        system = quick_ai._chat_system('', '', '', '/focus', 'free', '',
                                       memory_block='【用户长期记忆】测试块')
        self.assertIn('【用户长期记忆】测试块', system)
        self.assertLess(system.index('全站 AI 助手'), system.index('【用户长期记忆】测试块'))


if __name__ == '__main__':
    unittest.main()
