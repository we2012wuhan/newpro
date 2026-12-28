# -*- coding: utf-8 -*-
# 任务看板的测试：建 / 改 / 删、字段校验、完成时间、账号隔离、任务上限、页面。
# 只跑本地 SQLite，不调任何外部服务。
import os
import shutil
import sys
import tempfile
import unittest
from datetime import date

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

import kanban  # noqa: E402
import storage  # noqa: E402


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-kanban-')
        self.old = {key: os.environ.get(key) for key in ('TB_DB_PATH',)}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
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
        app.include_router(kanban.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)

    def _create(self, **payload):
        body = {'title': '写周报'}
        body.update(payload)
        resp = self.client.post('/kanban/api/tasks', json=body)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['item']


class ShapeTest(unittest.TestCase):
    def test_unknown_fields_fall_back(self):
        data = kanban._shape({'status': 'weird', 'priority': 'x', 'day': '2026-13-01',
                              'due': '2026-13-01', 'updatedAt': '2026-11-26T10:00:00'})
        self.assertEqual(data['status'], 'todo')
        self.assertEqual(data['priority'], 'p2')
        self.assertEqual(data['day'], '')
        self.assertEqual(data['due'], '')
        self.assertEqual(data['updatedAt'], '2026-11-26T10:00:00')

    def test_priority_p0_to_p3_and_legacy_aliases(self):
        self.assertEqual(kanban._shape({})['priority'], 'p2')
        for raw, want in (
            ('P0', 'p0'), ('p1', 'p1'), ('P2', 'p2'), ('p3', 'p3'),
            ('high', 'p1'), ('normal', 'p2'), ('low', 'p3'),
        ):
            self.assertEqual(kanban._shape({'priority': raw})['priority'], want, raw)
        self.assertEqual(kanban._shape({'priority': 'urgent'})['priority'], 'p2')

    def test_keeps_day_when_valid(self):
        data = kanban._shape({'day': '2026-11-26'})
        self.assertEqual(data['day'], '2026-11-26')


class PageTest(_EnvCase):
    def test_page_served(self):
        app = FastAPI()
        app.include_router(kanban.router)
        client = TestClient(app)
        resp = client.get('/kanban')
        self.assertEqual(resp.status_code, 200)
        for part in ('任务看板', '/static/kanban.js', '/static/theme.js', 'tb-mount',
                     'id="board"', 'id="editor"', 'id="newBtn"', 'id="dayPick"',
                     'id="dayPrev"', 'id="dayNext"', 'id="fDue"',
                     '--doing:', '--done:', '--p0:', '--p1:', '--p2:', '--p3:'):
            self.assertIn(part, resp.text)

    def test_priority_badges_and_sorting_script(self):
        app = FastAPI()
        app.include_router(kanban.router)
        client = TestClient(app)
        html = client.get('/kanban').text
        for part in ('.task.p-p0', '.task.p-p3', '.chip.pri-p0', '.chip.pri-p3',
                     '/static/kanban.js?v=4', 'P0 → P3'):
            self.assertIn(part, html, part)
        with open(os.path.join(_BASE, 'static', 'kanban.js'), encoding='utf-8') as fh:
            js = fh.read()
        for marker in (
            'function priorityDesc(key)',
            'function priorityRank()',
            "var pa = rank[a.priority] == null ? 99 : rank[a.priority];",
            "var pchip = metaChip(pl, 'pri-' + task.priority);",
            "opt.textContent = item.d ? item.n + ' · ' + item.d : item.n;",
            "fPriority.value = task ? task.priority : (meta.defaultPriority || 'p2');",
        ):
            self.assertIn(marker, js, marker)


class ApplyFocusTest(_EnvCase):
    def _task(self, user='u1'):
        rec = storage.add_record('kanban', user, '写周报', {
            'status': 'todo', 'priority': 'normal', 'day': date.today().isoformat(),
        })
        return rec['id']

    def test_accumulates_and_marks_done(self):
        rid = self._task()
        first = kanban.apply_focus('u1', rid, 25, at='2026-12-05 10:00:00')
        self.assertTrue(first['ok'])
        self.assertEqual((first['focus_min'], first['focus_count']), (25, 1))
        self.assertFalse(first['done'])

        second = kanban.apply_focus('u1', rid, 15, mark_done=True, at='2026-12-05 11:00:00')
        self.assertTrue(second['ok'])
        self.assertEqual((second['focus_min'], second['focus_count']), (40, 2))
        self.assertTrue(second['done'])

        row = storage.get_record('u1', rid)
        self.assertEqual(row['payload']['status'], 'done')
        self.assertTrue(row['payload']['doneAt'])
        self.assertEqual(row['payload']['focusAt'], '2026-12-05 11:00:00')

    def test_missing_and_other_user(self):
        self.assertFalse(kanban.apply_focus('u1', 99999, 10)['ok'])
        rid = self._task('u1')
        result = kanban.apply_focus('u2', rid, 10)
        self.assertFalse(result['ok'])
        self.assertEqual(storage.get_record('u1', rid)['payload'].get('focusMin', 0), 0)


class TaskApiTest(_ApiCase):
    def test_create_defaults(self):
        item = self._create()
        self.assertEqual(item['title'], '写周报')
        self.assertEqual(item['status'], 'todo')
        self.assertEqual(item['priority'], 'p2')
        self.assertEqual(item['day'], date.today().isoformat())
        self.assertEqual(item['due'], '')
        self.assertEqual(item['note'], '')
        self.assertEqual(item['focusMin'], 0)
        self.assertEqual(item['focusCount'], 0)
        self.assertEqual(item['focusAt'], '')
        self.assertTrue(item['updatedAt'])
        self.assertEqual(item['doneAt'], '')
        self.assertTrue(item['createdAt'])

    def test_create_with_day(self):
        item = self._create(day='2026-12-24')
        self.assertEqual(item['day'], '2026-12-24')

    def test_title_whitespace_normalized_and_note_kept(self):
        item = self._create(title='  写   周报\n下一行  ', note='第一行\n第二行')
        self.assertEqual(item['title'], '写 周报 下一行')
        self.assertEqual(item['note'], '第一行\n第二行')

    def test_create_with_done_sets_done_at(self):
        item = self._create(title='已经做完', status='done')
        self.assertEqual(item['status'], 'done')
        self.assertTrue(item['doneAt'])

    def test_list_shape(self):
        first = self._create(title='A')
        second = self._create(title='B', priority='high', due='2026-12-01')
        self.assertEqual(first['priority'], 'p2')
        self.assertEqual(second['priority'], 'p1')
        data = self.client.get('/kanban/api/tasks').json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['count'], 2)
        self.assertEqual([s['k'] for s in data['statuses']], ['todo', 'doing', 'done'])
        self.assertEqual([p['k'] for p in data['priorities']], ['p0', 'p1', 'p2', 'p3'])
        self.assertEqual([p['n'] for p in data['priorities']], ['P0', 'P1', 'P2', 'P3'])
        self.assertEqual([p['d'] for p in data['priorities']], ['紧急', '高', '中', '低'])
        self.assertEqual(data['defaultPriority'], 'p2')
        self.assertEqual(data['limit'], 500)

    def test_create_and_patch_priority_levels(self):
        p0 = self._create(title='最急', priority='P0')
        self.assertEqual(p0['priority'], 'p0')
        legacy = self._create(title='旧优先级', priority='low')
        self.assertEqual(legacy['priority'], 'p3')
        rid = p0['id']
        patched = self.client.patch('/kanban/api/tasks/%d' % rid,
                                    json={'patch': {'priority': 'p3'}}).json()['item']
        self.assertEqual(patched['priority'], 'p3')
        back = self.client.patch('/kanban/api/tasks/%d' % rid,
                                 json={'patch': {'priority': 'high'}}).json()['item']
        self.assertEqual(back['priority'], 'p1')
        for bad in ('', 'p4', 'urgent'):
            resp = self.client.patch('/kanban/api/tasks/%d' % rid,
                                     json={'patch': {'priority': bad}})
            self.assertEqual(resp.status_code, 400, bad)

    def test_patch_fields_and_done_at(self):
        item = self._create(title='旧标题')
        rid = item['id']
        resp = self.client.patch('/kanban/api/tasks/%d' % rid, json={'patch': {
            'title': '新标题',
            'note': '补充说明',
            'status': 'done',
            'priority': 'p1',
            'day': '2026-12-24',
            'due': '2026-12-31',
        }})
        self.assertEqual(resp.status_code, 200, resp.text)
        updated = resp.json()['item']
        self.assertEqual(updated['title'], '新标题')
        self.assertEqual(updated['note'], '补充说明')
        self.assertEqual(updated['status'], 'done')
        self.assertEqual(updated['priority'], 'p1')
        self.assertEqual(updated['day'], '2026-12-24')
        self.assertEqual(updated['due'], '2026-12-31')
        self.assertTrue(updated['doneAt'])

        again = self.client.patch('/kanban/api/tasks/%d' % rid,
                                  json={'patch': {'status': 'doing'}}).json()['item']
        self.assertEqual(again['status'], 'doing')
        self.assertEqual(again['doneAt'], '')

    def test_patch_unknown_key_is_noop(self):
        item = self._create(title='保持原样')
        resp = self.client.patch('/kanban/api/tasks/%d' % item['id'],
                                 json={'patch': {'status': 'whatever', 'foo': 'bar'}})
        self.assertEqual(resp.status_code, 400)
        # 只传未支持的键时原样返回，不改数据
        resp = self.client.patch('/kanban/api/tasks/%d' % item['id'],
                                 json={'patch': {'foo': 'bar'}})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()['item']['title'], '保持原样')

    def test_delete(self):
        item = self._create()
        rid = item['id']
        self.assertEqual(self.client.delete('/kanban/api/tasks/%d' % rid).status_code, 200)
        self.assertEqual(self.client.delete('/kanban/api/tasks/%d' % rid).status_code, 404)
        self.assertEqual(self.client.get('/kanban/api/tasks').json()['count'], 0)

    def test_account_isolation(self):
        mine = self._create(title='我的任务')
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/kanban/api/tasks').json()['count'], 0)
        self.assertEqual(self.client.patch('/kanban/api/tasks/%d' % mine['id'],
                                           json={'patch': {'title': 'x'}}).status_code, 404)
        self.assertEqual(self.client.delete('/kanban/api/tasks/%d' % mine['id']).status_code, 404)

    def test_validation(self):
        cases = [
            ({'title': ''}, 400),
            ({'title': 'x' * (kanban.TITLE_MAX + 1)}, 400),
            ({'title': '长备注', 'note': 'x' * (kanban.NOTE_MAX + 1)}, 400),
            ({'title': '坏状态', 'status': 'paused'}, 400),
            ({'title': '坏优先级', 'priority': 'urgent'}, 400),
            ({'title': '坏优先级', 'priority': 'p4'}, 400),
            ({'title': '坏任务日期', 'day': '2026/12/01'}, 400),
            ({'title': '坏截止日期', 'due': '2026/12/01'}, 400),
        ]
        for payload, code in cases:
            resp = self.client.post('/kanban/api/tasks', json=payload)
            self.assertEqual(resp.status_code, code, payload)

    def test_patch_validation(self):
        item = self._create()
        rid = item['id']
        for patch in ({'title': ''}, {'title': 'x' * (kanban.TITLE_MAX + 1)},
                      {'note': 'x' * (kanban.NOTE_MAX + 1)}, {'status': 'paused'},
                      {'priority': 'urgent'}, {'priority': 'p4'}, {'day': '2026/12/01'},
                      {'due': '2026/12/01'}):
            resp = self.client.patch('/kanban/api/tasks/%d' % rid, json={'patch': patch})
            self.assertEqual(resp.status_code, 400, patch)
        # 不存在的记录
        self.assertEqual(self.client.patch('/kanban/api/tasks/99999',
                                           json={'patch': {'title': 'x'}}).status_code, 404)

    def test_focus_totals_survive_patch(self):
        item = self._create(title='写周报')
        result = kanban.apply_focus('u1', item['id'], 25, at='2026-12-05 10:00:00')
        self.assertTrue(result['ok'])
        self.assertEqual(result['focus_min'], 25)
        self.assertEqual(result['focus_count'], 1)

        updated = self.client.patch('/kanban/api/tasks/%d' % item['id'],
                                    json={'patch': {'title': '新标题'}}).json()['item']
        self.assertEqual(updated['title'], '新标题')
        self.assertEqual(updated['focusMin'], 25)
        self.assertEqual(updated['focusCount'], 1)
        self.assertEqual(updated['focusAt'], '2026-12-05 10:00:00')

        listed = self.client.get('/kanban/api/tasks').json()['items'][0]
        self.assertEqual(listed['focusMin'], 25)

    def test_start_moves_todo_to_doing(self):
        item = self._create()
        resp = self.client.post('/kanban/api/tasks/%d/start' % item['id'])
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        self.assertTrue(data['changed'])
        self.assertEqual(data['item']['status'], 'doing')

        again = self.client.post('/kanban/api/tasks/%d/start' % item['id']).json()
        self.assertTrue(again['ok'])
        self.assertFalse(again['changed'])
        self.assertEqual(again['item']['status'], 'doing')

    def test_start_never_reopens_done(self):
        item = self._create(status='done')
        resp = self.client.post('/kanban/api/tasks/%d/start' % item['id'])
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertFalse(data['ok'])
        self.assertEqual(data['status'], 'done')
        self.assertEqual(self.client.get('/kanban/api/tasks').json()['items'][0]['status'], 'done')

    def test_start_missing_or_other_user(self):
        self.assertEqual(self.client.post('/kanban/api/tasks/99999/start').status_code, 404)
        mine = self._create(title='我的任务')
        self.user['name'] = 'u2'
        self.assertEqual(self.client.post('/kanban/api/tasks/%d/start' % mine['id']).status_code, 404)

    def test_limit(self):
        old = kanban.LIST_MAX
        kanban.LIST_MAX = 2
        try:
            self._create(title='一')
            self._create(title='二')
            resp = self.client.post('/kanban/api/tasks', json={'title': '三'})
            self.assertEqual(resp.status_code, 409, resp.text)
            self.assertIn('先删掉', resp.json()['message'])
        finally:
            kanban.LIST_MAX = old


if __name__ == '__main__':
    unittest.main()
