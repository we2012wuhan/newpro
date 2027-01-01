# -*- coding: utf-8 -*-
# 「写作选题」自动历史：出题后落库、列表摘要、详情回看、按账号隔离和删除。
# 大模型调用全部 mock，不产生真实费用。
import os
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import storage  # noqa: E402
from app import writing_ideas  # noqa: E402


def _ideas(n=3):
    return [
        {
            'title': '选题 %d' % (index + 1),
            'claim': '观点 %d' % (index + 1),
            'why_now': '为什么现在值得写',
            'angle': '怎么切',
            'form': '公众号长文',
            'flavor': '反常识',
            'level': '好写',
            'outline': ['一', '二', '三'],
            'hook': '开头第一句',
            'material': '要补的素材',
            'tag': '反常识',
        }
        for index in range(n)
    ]


class IdeasHistoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-ideas-history-')
        self.old_db = os.environ.get('TB_DB_PATH')
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        storage._ready = False
        storage.connect().close()

        self.user = {'name': 'u1'}
        app = FastAPI()
        app.include_router(writing_ideas.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)
        self.llm = patch.object(writing_ideas, '_ask_ideas_llm',
                                return_value=(_ideas(), ''))
        self.llm.start()
        self.addCleanup(self.llm.stop)

    def tearDown(self):
        storage._ready = False
        if self.old_db is None:
            os.environ.pop('TB_DB_PATH', None)
        else:
            os.environ['TB_DB_PATH'] = self.old_db
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _make(self, **extra):
        body = {
            'seed': '在做一个内部工具，天天被同事问同样的问题',
            'audience': '刚入行的产品经理',
            'trigger': '会上提的方案被否了',
            'forms': ['wechat'],
            'flavors': ['contrarian'],
            'n': 8,
        }
        body.update(extra)
        response = self.client.post('/writing-ideas/api/ideas', json=body)
        self.assertEqual(response.status_code, 200)
        return response.json()

    def test_successful_batch_is_saved_and_can_be_reopened(self):
        data = self._make()
        self.assertEqual(data['source'], 'llm')
        self.assertTrue(data.get('historyId'))

        items = self.client.get('/writing-ideas/api/history').json()['items']
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(item['id'], data['historyId'])
        self.assertEqual(item['title'], '选题 1')
        self.assertEqual(item['count'], 3)
        self.assertEqual(item['source'], 'llm')
        self.assertEqual(item['seed'], '在做一个内部工具，天天被同事问同样的问题')

        detail = self.client.get('/writing-ideas/api/history/%d' % item['id']).json()
        self.assertEqual(detail['id'], item['id'])
        self.assertEqual([x['title'] for x in detail['payload']['ideas']],
                         ['选题 1', '选题 2', '选题 3'])
        self.assertEqual(detail['payload']['forms'], ['wechat'])
        self.assertEqual(detail['payload']['flavors'], ['contrarian'])
        self.assertEqual(detail['payload']['n'], 8)

    def test_recipe_fallback_is_also_recorded(self):
        with patch.object(writing_ideas, '_ask_ideas_llm',
                          return_value=(None, '模型不可用')):
            data = self._make()
        self.assertEqual(data['source'], 'recipe')
        self.assertTrue(data.get('historyId'))
        item = self.client.get('/writing-ideas/api/history').json()['items'][0]
        self.assertEqual(item['source'], 'recipe')
        self.assertEqual(item['count'], len(data['ideas']))

    def test_history_write_failure_does_not_break_generation(self):
        with patch.object(storage, 'add_record',
                          side_effect=storage.StorageUnavailable('db down')):
            data = self._make()
        self.assertTrue(data['ok'])
        self.assertEqual(len(data['ideas']), 3)
        self.assertNotIn('historyId', data)
        self.assertEqual(self.client.get('/writing-ideas/api/history').json()['items'], [])

    def test_history_is_isolated_by_user(self):
        data = self._make()
        rid = data['historyId']

        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/writing-ideas/api/history').json()['items'], [])
        self.assertEqual(self.client.get('/writing-ideas/api/history/%d' % rid).status_code,
                         404)
        self.assertEqual(self.client.delete('/writing-ideas/api/history/%d' % rid).status_code,
                         404)
        self.assertIsNotNone(storage.get_record('u1', rid))

        self.user['name'] = 'u1'
        deleted = self.client.delete('/writing-ideas/api/history/%d' % rid)
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json()['deleted'], 1)
        self.assertEqual(self.client.get('/writing-ideas/api/history').json()['items'], [])

    def test_delete_does_not_touch_another_tools_record(self):
        other = storage.add_record('article', 'u1', '别处来的记录', {'jobId': 'x'})
        response = self.client.delete('/writing-ideas/api/history/%d' % other['id'])
        self.assertEqual(response.status_code, 404)
        self.assertIsNotNone(storage.get_record('u1', other['id']))

    def test_empty_user_cannot_read_or_write_history(self):
        self.user['name'] = ''
        data = self._make()
        self.assertNotIn('historyId', data)
        self.assertEqual(self.client.get('/writing-ideas/api/history').status_code, 401)


if __name__ == '__main__':
    unittest.main()
