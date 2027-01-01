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

from app import focus  # noqa: E402
from app import kanban  # noqa: E402
from app import storage  # noqa: E402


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


class WeeklyTest(_ApiCase):
    def _free(self, started, minutes=25, task='写周报', status='completed'):
        body = {
            'task': task,
            'status': status,
            'planned_min': 25,
            'actual_min': minutes,
            'started_at': started + ' 09:00:00',
            'ended_at': started + ' 09:25:00',
        }
        resp = self.client.post('/focus/api/sessions', json=body)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()

    def _kanban_session(self, task_id, started, minutes=25, task='写周报'):
        body = {
            'task': task,
            'status': 'completed',
            'planned_min': 25,
            'actual_min': minutes,
            'source_tool': 'kanban',
            'source_id': task_id,
            'source_title': task,
            'started_at': started + ' 08:00:00',
            'ended_at': started + ' 08:25:00',
        }
        resp = self.client.post('/focus/api/sessions', json=body)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()

    def test_week_summary_days_tasks_and_prev(self):
        today = date.today()
        cur0 = today - timedelta(days=today.weekday())
        week0 = cur0 - timedelta(days=21)
        prev0 = week0 - timedelta(days=7)
        mon = week0.isoformat()
        wed = (week0 + timedelta(days=2)).isoformat()
        task = self._task(title='写周报')
        self._kanban_session(task['id'], mon, 25, '写周报')
        self._free(mon, 15, '读书', 'abandoned')
        self._free(wed, 40, '读书')
        tue_prev = prev0 + timedelta(days=1)
        self._save(task['id'], actual_min=30, status='completed',
                   started_at=tue_prev.isoformat() + ' 10:00:00',
                   ended_at=tue_prev.isoformat() + ' 10:30:00',
                   client_id='prev-week')
        self._free((week0 - timedelta(days=14)).isoformat(), 60, '更早的任务')

        resp = self.client.get('/focus/api/weekly?week=' + mon)
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()['week']
        self.assertEqual(data['start'], mon)
        self.assertEqual(data['end'], (week0 + timedelta(days=6)).isoformat())
        self.assertFalse(data['is_current'])
        self.assertEqual(data['prev_week'], prev0.isoformat())
        self.assertEqual(data['next_week'], (week0 + timedelta(days=7)).isoformat())
        self.assertEqual(data['total_minutes'], 80)
        self.assertEqual((data['completed'], data['abandoned'], data['sessions']), (2, 1, 3))
        self.assertEqual(data['active_days'], 2)
        self.assertEqual(data['best_day'], {'date': mon, 'label': '周一', 'minutes': 40})
        self.assertEqual(len(data['days']), 7)
        self.assertEqual([d['label'] for d in data['days']],
                         ['周一', '周二', '周三', '周四', '周五', '周六', '周日'])
        self.assertEqual(data['days'][0]['minutes'], 40)
        self.assertEqual(data['days'][0]['completed'], 1)
        self.assertEqual(data['days'][0]['abandoned'], 1)
        self.assertEqual(data['days'][0]['tasks'][0]['task'], '写周报')
        self.assertEqual(data['days'][2]['minutes'], 40)
        self.assertEqual(data['tasks'][0]['task'], '读书')
        self.assertEqual(data['tasks'][0]['minutes'], 55)
        paper = [t for t in data['tasks'] if t['task'] == '写周报'][0]
        self.assertEqual(paper['source_tool'], 'kanban')
        self.assertEqual(paper['source_id'], task['id'])
        self.assertEqual(paper['day'], mon)
        self.assertEqual(data['prev']['total_minutes'], 30)
        self.assertEqual(data['prev']['completed'], 1)
        self.assertEqual(data['prev']['active_days'], 1)

    def test_default_and_invalid_week(self):
        today = date.today()
        monday = today - timedelta(days=today.weekday())
        data = self.client.get('/focus/api/weekly').json()['week']
        self.assertEqual(data['start'], monday.isoformat())
        self.assertTrue(data['is_current'])
        self.assertEqual(data['next_week'], '')
        self.assertEqual(data['total_minutes'], 0)
        self.assertIsNone(data['best_day'])
        wed = monday + timedelta(days=2)
        same = self.client.get('/focus/api/weekly?week=' + wed.isoformat()).json()['week']
        self.assertEqual(same['start'], monday.isoformat())
        bad = self.client.get('/focus/api/weekly?week=2026/01/01')
        self.assertEqual(bad.status_code, 400)
        self.assertFalse(bad.json()['ok'])

    def test_week_isolation_between_accounts(self):
        today = date.today()
        monday = today - timedelta(days=today.weekday())
        self._free(monday.isoformat(), 25)
        self.assertEqual(
            self.client.get('/focus/api/weekly').json()['week']['total_minutes'], 25)
        self.user['name'] = 'u2'
        data = self.client.get('/focus/api/weekly').json()['week']
        self.assertEqual(data['total_minutes'], 0)
        self.assertEqual(data['tasks'], [])


class WeeklyPageTest(unittest.TestCase):
    def test_page_has_weekly_card_and_script(self):
        app = FastAPI()
        app.include_router(focus.router)
        client = TestClient(app)
        html = client.get('/focus').text
        for part in ('id="weeklyDialog"', 'id="weeklyBtn"', 'id="weekClose"',
                     'id="weekKpis"', 'id="weekBarsFull"',
                     'id="weekTasks"', 'id="weekDayDetail"', 'id="weekPrev"',
                     'id="weekNext"', 'id="weekToday"',
                     'id="dailyDialog"', 'id="dailyBtn"', 'id="dailyClose"',
                     '/static/focus.js?v=6'):
            self.assertIn(part, html)
        self.assertNotIn('先坐完这一段', html)
        self.assertNotIn('专注 · 执行层', html)
        self.assertNotIn('id="weeklyCard"', html)
        with open(os.path.join(_BASE, 'static', 'focus.js'), encoding='utf-8') as fh:
            js = fh.read()
        for marker in ('/focus/api/weekly', 'function renderWeekly()',
                       'function selectWeekDay(date)', 'function renderWeekDayDetail()',
                       'function loadWeekly(weekDate)', 'function openWeekly()',
                       "$('weeklyBtn').addEventListener('click', openWeekly)",
                       "$('dailyBtn').addEventListener('click', openDaily)",
                       "loadWeekly(S.week ? S.week.start : '')"):
            self.assertIn(marker, js)

    def test_stats_buttons_in_stage_head_and_daily_dialog(self):
        app = FastAPI()
        app.include_router(focus.router)
        client = TestClient(app)
        html = client.get('/focus').text
        aside = html[html.index('<aside class="side">'):html.index('</aside>')]
        stage = html[html.index('<section class="card stage">'):html.index('<aside class="side">')]
        weekly = html[html.index('id="weeklyDialog"'):html.index('id="dailyDialog"')]
        daily_start = html.index('id="dailyDialog"')
        daily = html[daily_start:html.index('</dialog>', daily_start)]
        # 「它和别的工具怎么接」在右栏最上面
        self.assertLess(aside.index('guide-card'), aside.index('id="nextCard"'))
        self.assertLess(aside.index('guide-card'), aside.index('id="recentList"'))
        # 日报 / 周报两个统计按钮放在「准备开始」的位置，原来的文字去掉
        self.assertIn('id="dailyBtn"', stage)
        self.assertIn('id="weeklyBtn"', stage)
        self.assertNotIn('id="weeklyBtn"', aside)
        for gone in ('准备开始', '坐下就是赢一半', 'phaseLabel', 'phaseSub'):
            self.assertNotIn(gone, html, gone)
        # 每日统计在日报弹窗里，周报弹窗只剩周报内容
        for part in ('week-today', 'id="todayLabel"', 'id="todayMin"', 'id="todayCount"',
                     'id="todayAbandon"', 'id="weekMin"', 'id="weekCount"',
                     'id="streak"', 'id="weekBars"'):
            self.assertIn(part, daily, part)
            self.assertNotIn(part, weekly, part)
            self.assertNotIn(part, aside, part)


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
