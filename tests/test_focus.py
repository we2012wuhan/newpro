# -*- coding: utf-8 -*-
# 专注台的测试：来源列表（目标拆解 + 看板）、看板专注写回、完成策略、重复提交、跨用户。
# 只跑本地 SQLite，不调任何外部服务。
import os
import shutil
import sys
import tempfile
import unittest
from datetime import date, timedelta

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

import focus  # noqa: E402
import kanban  # noqa: E402
import storage  # noqa: E402


def _day(offset=0):
    return (date.today() + timedelta(days=offset)).isoformat()


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-focus-')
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
        app.include_router(focus.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)

    def _task(self, **payload):
        body = {'title': '写周报'}
        body.update(payload)
        resp = self.client.post('/kanban/api/tasks', json=body)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['item']

    def _task_row(self, rid):
        row = self.client.get('/kanban/api/tasks').json()['items']
        for item in row:
            if item['id'] == rid:
                return item
        return None

    def _save(self, source_id, **overrides):
        body = {
            'task': '写周报',
            'status': 'completed',
            'planned_min': 25,
            'actual_min': 25,
            'source_tool': 'kanban',
            'source_id': source_id,
            'source_action_id': '',
            'source_title': '写周报',
            'client_id': 'c-' + str(source_id),
        }
        body.update(overrides)
        resp = self.client.post('/focus/api/sessions', json=body)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()

    def _sources(self):
        resp = self.client.get('/focus/api/sources')
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['items']

    def _today_sources(self):
        resp = self.client.get('/focus/api/sources?kanban=today')
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['items']


class SourceTest(_ApiCase):
    def test_goal_and_kanban_items_carry_tool(self):
        storage.add_record('goal-split', 'u1', '季度复盘', {
            'statement': '季度复盘',
            'actions': [{'id': 'a1', 'text': '写提纲', 'on': _day(0), 'min': 30}],
        })
        task = self._task(title='把周报写完', note='补本周数据')

        items = self._sources()
        self.assertEqual([it['tool'] for it in items], ['goal-split', 'kanban'])

        goal = items[0]
        self.assertEqual(goal['rid'], 1)
        self.assertEqual(goal['aid'], 'a1')
        self.assertEqual(goal['min'], 30)
        self.assertEqual(goal['goal_title'], '季度复盘')

        board = items[1]
        self.assertEqual(board['id'], task['id'])
        self.assertEqual(board['task'], '把周报写完')
        self.assertEqual(board['note'], '补本周数据')
        self.assertEqual(board['min'], 0)
        self.assertEqual(board['status'], 'todo')
        self.assertEqual(board['status_label'], '待办')
        self.assertEqual(board['focus_min'], 0)
        self.assertEqual(board['focus_count'], 0)

    def test_filters_done_and_future_tasks(self):
        todo = self._task(title='今天待办', day=_day(0))
        self._task(title='已完成', day=_day(0), status='done')
        self._task(title='未来任务', day=_day(3))

        items = [it for it in self._sources() if it['tool'] == 'kanban']
        self.assertEqual([it['id'] for it in items], [todo['id']])

    def test_keeps_overdue_backlog_and_undated(self):
        past = self._task(title='顺延', day=_day(-1))
        overdue = self._task(title='逾期截止', day=_day(-2), due=_day(-2))
        no_day = storage.add_record('kanban', 'u1', '没写日期', {
            'status': 'todo', 'priority': 'normal', 'day': '', 'due': '',
        })

        items = [it for it in self._sources() if it['tool'] == 'kanban']
        self.assertEqual([it['id'] for it in items], [overdue['id'], past['id'], no_day['id']])
        self.assertEqual(items[0]['overdue'], 2)

    def test_sort_overdue_then_due_today_then_backlog_then_today(self):
        overdue = self._task(title='逾期', day=_day(-2), due=_day(-2), priority='low')
        due_today = self._task(title='今天截止', day=_day(0), due=_day(0), priority='normal')
        backlog = self._task(title='顺延', day=_day(-1), priority='low')
        high = self._task(title='今天高', day=_day(0), priority='high')
        low = self._task(title='今天低', day=_day(0), priority='low')

        items = [it for it in self._sources() if it['tool'] == 'kanban']
        self.assertEqual([it['id'] for it in items],
                         [overdue['id'], due_today['id'], backlog['id'], high['id'], low['id']])

    def test_today_scope_includes_all_statuses_and_strict_day(self):
        todo = self._task(title='今天待办', day=_day(0))
        doing = self._task(title='今天进行', day=_day(0))
        start = self.client.post('/kanban/api/tasks/%d/start' % doing['id'])
        self.assertEqual(start.status_code, 200, start.text)
        done = self._task(title='今天完成', day=_day(0), status='done')
        self._task(title='明天', day=_day(1))
        self._task(title='昨天', day=_day(-1))
        storage.add_record('kanban', 'u1', '没写日期', {
            'status': 'todo', 'priority': 'normal', 'day': '', 'due': _day(0),
        })
        storage.add_record('goal-split', 'u1', '季度复盘', {
            'statement': '季度复盘',
            'actions': [{'id': 'a1', 'text': '写提纲', 'on': _day(0), 'min': 30}],
        })

        items = self._today_sources()
        boards = [it for it in items if it['tool'] == 'kanban']
        # 只有 day == 今天的三条，进行中排最前，完成的排最后；目标和未写日期的不混进来
        self.assertEqual([it['id'] for it in boards], [doing['id'], todo['id'], done['id']])
        self.assertEqual([it['status'] for it in boards], ['doing', 'todo', 'done'])
        self.assertEqual([it['status_label'] for it in boards], ['进行中', '待办', '已完成'])
        self.assertEqual(boards[2]['task'], '今天完成')
        goals = [it for it in items if it['tool'] == 'goal-split']
        self.assertEqual(len(goals), 1)

    def test_today_scope_carries_focus_totals_for_done_tasks(self):
        task = self._task(title='今天完成', day=_day(0), status='done')
        self._save(task['id'], actual_min=30)
        board = [it for it in self._today_sources() if it['tool'] == 'kanban'][0]
        self.assertEqual(board['id'], task['id'])
        self.assertEqual(board['focus_min'], 30)
        self.assertEqual(board['focus_count'], 1)
        self.assertEqual(board['status'], 'done')


class SaveTest(_ApiCase):
    def test_accumulates_minutes_and_keeps_status(self):
        task = self._task(title='写周报')
        first = self._save(task['id'], actual_min=25)
        self.assertTrue(first['ok'])
        self.assertTrue(first['writeback']['ok'])
        self.assertEqual(first['writeback']['focus_min'], 25)
        self.assertEqual(first['writeback']['focus_count'], 1)
        self.assertEqual(first['writeback']['status'], 'todo')

        second = self._save(task['id'], actual_min=15, client_id='c2')
        self.assertEqual(second['writeback']['focus_min'], 40)
        self.assertEqual(second['writeback']['focus_count'], 2)

        row = self._task_row(task['id'])
        self.assertEqual(row['focusMin'], 40)
        self.assertEqual(row['focusCount'], 2)
        self.assertEqual(row['status'], 'todo')

        sessions = self.client.get('/focus/api/sessions').json()['items']
        self.assertEqual(len(sessions), 2)
        self.assertEqual(sessions[0]['source_tool'], 'kanban')
        self.assertEqual(sessions[0]['source_id'], task['id'])
        self.assertEqual(sessions[0]['source_action_id'], '')

    def test_completed_with_checkbox_marks_done(self):
        task = self._task(title='写周报')
        data = self._save(task['id'], mark_done=True, actual_min=25)
        self.assertTrue(data['writeback']['done'])
        row = self._task_row(task['id'])
        self.assertEqual(row['status'], 'done')
        self.assertTrue(row['doneAt'])

    def test_abandoned_never_marks_done_but_records_minutes(self):
        task = self._task(title='写周报')
        data = self._save(task['id'], status='abandoned', actual_min=5,
                          mark_done=True, client_id='c-abandon')
        self.assertTrue(data['writeback']['ok'])
        self.assertFalse(data['writeback']['done'])
        row = self._task_row(task['id'])
        self.assertEqual(row['status'], 'todo')
        self.assertEqual(row['focusMin'], 5)
        self.assertEqual(row['focusCount'], 1)

    def test_duplicate_client_id_is_not_counted_twice(self):
        task = self._task(title='写周报')
        first = self._save(task['id'], actual_min=25, client_id='same')
        second = self._save(task['id'], actual_min=25, client_id='same')
        self.assertTrue(second['duplicate'])

        self.assertEqual(self._task_row(task['id'])['focusMin'], 25)
        self.assertEqual(len(self.client.get('/focus/api/sessions').json()['items']), 1)
        self.assertTrue(first['ok'])

    def test_deleted_task_does_not_block_session(self):
        task = self._task(title='写周报')
        self.assertEqual(self.client.delete('/kanban/api/tasks/%d' % task['id']).status_code, 200)

        data = self._save(task['id'], actual_min=25)
        self.assertTrue(data['ok'])
        self.assertFalse(data['writeback']['ok'])
        self.assertEqual(len(self.client.get('/focus/api/sessions').json()['items']), 1)

    def test_cross_user_writeback_fails_but_session_is_kept(self):
        task = self._task(title='u1 的任务')
        self.user['name'] = 'u2'
        data = self._save(task['id'], actual_min=25)
        self.assertTrue(data['ok'])
        self.assertFalse(data['writeback']['ok'])
        self.assertEqual(len(self.client.get('/focus/api/sessions').json()['items']), 1)

        self.user['name'] = 'u1'
        row = self._task_row(task['id'])
        self.assertEqual(row['focusMin'], 0)


class NormSessionTest(unittest.TestCase):
    def test_kanban_keeps_source_without_action_id(self):
        data = focus._norm_session({
            'task': '写周报',
            'source_tool': 'kanban',
            'source_id': 7,
            'source_action_id': 'should-be-dropped',
            'source_title': '写周报',
        })
        self.assertEqual(data['source_tool'], 'kanban')
        self.assertEqual(data['source_id'], 7)
        self.assertEqual(data['source_action_id'], '')
        self.assertEqual(data['source_title'], '写周报')

    def test_goal_split_keeps_action_id(self):
        data = focus._norm_session({
            'task': '写提纲',
            'source_tool': 'goal-split',
            'source_id': 3,
            'source_action_id': 'a1',
        })
        self.assertEqual(data['source_action_id'], 'a1')


if __name__ == '__main__':
    unittest.main()
