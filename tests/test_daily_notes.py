# -*- coding: utf-8 -*-
# 每日笔记测试：按天增删改查、搜索 / 标签、账号隔离、图片上传与额度、页面。
# 只跑本地临时 SQLite + 临时图片目录，不调外部服务。
import base64
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import daily_notes  # noqa: E402
from app import storage  # noqa: E402

_PNG = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl2kAAAAASUVORK5CYII='
)


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-notes-')
        self.old = {key: os.environ.get(key) for key in (
            'TB_DB_PATH', 'NOTES_DIR', 'NOTES_IMAGE_MB', 'NOTES_TOTAL_MB')}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        os.environ['NOTES_DIR'] = os.path.join(self.tmp, 'notes')
        os.environ.pop('NOTES_IMAGE_MB', None)
        os.environ.pop('NOTES_TOTAL_MB', None)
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
        app.include_router(daily_notes.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)

    def _create(self, **payload):
        body = {'content': '今天记一条', 'day': '2026-11-26', 'tags': '[]'}
        body.update(payload)
        resp = self.client.post('/notes/api/notes', data=body)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['item']

    def _create_image(self, name='a.png', data=None, mime='image/png', **payload):
        body = {'content': '', 'day': '2026-11-26', 'tags': '[]'}
        body.update(payload)
        resp = self.client.post('/notes/api/notes', data=body,
                                files=[('images', (name, data if data is not None else _PNG, mime))])
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['item']


class ShapeTest(unittest.TestCase):
    def test_tag_parsing_dedupes_case_and_json(self):
        self.assertEqual(daily_notes._parse_tags('["工作","Work","work"," #灵感 "]'),
                         ['工作', 'Work', '灵感'])
        self.assertEqual(daily_notes._parse_tags('工作，生活 工作'), ['工作', '生活'])

    def test_sniff_rejects_svg_and_text(self):
        self.assertIsNone(daily_notes._sniff_image(b'<svg xmlns="http://www.w3.org/2000/svg"></svg>'))
        self.assertIsNone(daily_notes._sniff_image(b'plain text'))
        self.assertEqual(daily_notes._sniff_image(_PNG)[1], 'image/png')


class PageTest(_EnvCase):
    def test_page_served_with_expected_ids(self):
        app = FastAPI()
        app.include_router(daily_notes.router)
        client = TestClient(app)
        resp = client.get('/notes')
        self.assertEqual(resp.status_code, 200)
        for part in ('<title>记录</title>', '<h1>记录', '/static/notes.js?v=14', '/static/theme.js', 'tb-mount',
                     'id="composer"', 'id="timeline"', 'id="editor"',
                     'id="lightbox"', 'id="searchInput"', 'id="heatmap"', 'id="recordDays"',
                     'hm-legend', 'id="viewSwitch"', 'id="analysisView"',
                     'id="analysisPeriods"', 'id="analysisGenerate"', 'id="analysisBody"',
                     'id="analysisToday"', 'id="composerFmt"', 'id="editorFmt"',
                     'id="promptPanel"', 'id="promptText"', 'id="promptNext"',
                     'id="throwbackPanel"', 'id="throwbackBody"', 'id="throwbackLabel"',
                     'id="todoChip"', 'id="todoPop"', 'aria-controls="todoPop"',
                     'data-fmt="bold"', 'id="noteMic"', '/static/asr.js',
                     '/static/notes-review.js?v=2', 'id="reviewLink"',
                     'id="reviewView"', 'id="reviewMonths"', 'id="reviewDashboard"',
                     'id="reviewPrevYear"', 'id="reviewNextYear"', 'id="reviewThisYear"',
                     'id="reviewMonthDialog"', 'id="rvMonthTitle"', 'id="rvMonthSub"',
                     'id="rvMonthBadges"', 'id="rvMonthBody"', 'id="rvMonthMsg"',
                     'id="rvMonthActions"', 'id="rvMonthClose"',
                     'id="reviewEditor"', 'id="rvEditForm"', 'id="rvEditSummary"',
                     'id="rvEditEvents"', 'id="rvEditQuotes"', 'id="rvEditMood"'):
            self.assertIn(part, resp.text, part)
        self.assertNotIn('data-view="review"', resp.text)

    def test_page_opens_url_day_or_today(self):
        path = os.path.join(_BASE, 'static', 'notes.js')
        with open(path, encoding='utf-8') as fh:
            js = fh.read()
        # 合法 ?day=YYYY-MM-DD 直接打开对应日期；没带或非法时才回到今天。
        self.assertIn('state.day = readURLDay() || todayStr();', js)
        self.assertIn('function readURLDay()', js)
        self.assertIn("return isDay(day) ? day : '';", js)

    def test_note_card_has_copy_button(self):
        path = os.path.join(_BASE, 'static', 'notes.js')
        with open(path, encoding='utf-8') as fh:
            js = fh.read()
        self.assertIn("el('button', 'act', '复制')", js)
        self.assertIn('function notePlainText(note)', js)
        self.assertIn("copyText(text, '笔记已复制。')", js)
        # 复制按钮排在编辑按钮前面。
        self.assertLess(js.index('actions.appendChild(copy)'), js.index('actions.appendChild(edit)'))

    def test_prompt_and_throwback_wiring(self):
        with open(os.path.join(_BASE, 'static', 'notes.js'), encoding='utf-8') as fh:
            js = fh.read()
        for marker in ('var PROMPTS = [', 'function usePrompt()', 'function nextPrompt()',
                       'function loadThrowback(day, wantRandom, skipId, showLoading)',
                       'function renderThrowback()', 'function jumpThrowback(day)',
                       "/notes/api/throwback?day=",
                       "$('promptText').addEventListener('click', usePrompt)",
                       "$('promptNext').addEventListener('click', nextPrompt)"):
            self.assertIn(marker, js, marker)
        with open(os.path.join(_BASE, 'templates', 'notes.html'), encoding='utf-8') as fh:
            page = fh.read()
        self.assertIn('class="prompt-text" id="promptText"', page)
        self.assertIn('class="panel-link" id="promptNext"', page)
        self.assertIn("el('button', 'throwback-note')", js)

    def test_todo_popover_reads_kanban_unfinished(self):
        with open(os.path.join(_BASE, 'static', 'notes.js'), encoding='utf-8') as fh:
            js = fh.read()
        for marker in (
            "api('/kanban/api/tasks')",
            "String(item.status || 'todo') !== 'done'",
            'function sortTodoItems(items)',
            'function todoDueLabel(task)',
            'function renderTodoChip()',
            'function renderTodos()',
            'function todoItemNode(task)',
            'function toggleTodoPop()',
            '/kanban?day=',
            "'&task=' + encodeURIComponent(task.id)",
            "'tb-kanban-changed'",
            "var KANBAN_SYNC_KEY = 'tb_kanban_sync_v1'",
            '当前看板 · 按优先级排序',
            '还有 ',
            'loadTodos(false)',
        ):
            self.assertIn(marker, js, marker)
        with open(os.path.join(_BASE, 'templates', 'notes.html'), encoding='utf-8') as fh:
            page = fh.read()
        for part in ('.todo-chip{', '.todo-pop{', '.tpop-item{', '.tpop-pri.p0{',
                     '.tpop-foot{', 'class="todo-wrap"'):
            self.assertIn(part, page, part)
        self.assertNotIn('.innerHTML', js)


class QuickNotePageTest(_EnvCase):
    def test_home_page_has_quick_note_button(self):
        path = os.path.join(_BASE, 'templates', 'home.html')
        with open(path, encoding='utf-8') as fh:
            page = fh.read()
        for part in ('id="quickNoteBtn"', 'href="/notes/quick"', '语音速记',
                     '.abtn.quick-link{'):
            self.assertIn(part, page, part)
        self.assertLess(page.index('id="quickNoteBtn"'), page.index('class="tb-mount"'))

    def test_quick_page_served_with_expected_ids(self):
        app = FastAPI()
        app.include_router(daily_notes.router)
        client = TestClient(app)
        resp = client.get('/notes/quick')
        self.assertEqual(resp.status_code, 200)
        for part in ('<title>语音速记</title>', '<h1>语音速记',
                     '/static/quick-note.js?v=3', '/static/asr.js?v=3',
                     '/static/theme.js', '/static/auth-guard.js',
                     '/static/quick-ai.js?v=3', '/static/fish-mascot.js?v=4',
                     '/static/focus-widget.js?v=11', '/static/voice-nav.js?v=1',
                     'rel="manifest"', 'tb-mount',
                     'id="qnDay"', 'id="qnMic"', 'id="qnStatus"', 'id="qnError"',
                     'id="qnDraftWrap"', 'id="qnDraft"',
                     'id="qnResult"', 'id="qnResultText"', 'id="qnResultMeta"',
                     'id="qnAgain"', 'id="qnEditBtn"', 'id="qnUndoBtn"',
                     'id="qnEdit"', 'id="qnEditText"', 'id="qnCancelBtn"', 'id="qnSaveBtn"'):
            self.assertIn(part, resp.text, part)
        self.assertIn('readonly', resp.text)
        self.assertIn('[hidden]{display:none !important}', resp.text)
        self.assertNotIn('qnCancelRec', resp.text)
        self.assertNotIn('自动开始听', resp.text)

    def test_quick_js_stream_draft_manual_stop_save_edit_undo(self):
        path = os.path.join(_BASE, 'static', 'quick-note.js')
        with open(path, encoding='utf-8') as fh:
            js = fh.read()
        for marker in ('live: true', 'autoStop: false', 'maxSeconds: 300',
                       'onText: onAsrText', 'onState: onAsrState',
                       'appendDraft(', 'setDraft(', 'recActive',
                       '/notes/api/notes',
                       "method: 'POST'", "method: 'PUT'", "method: 'DELETE'",
                       'saveNew(', 'openEditor(', 'onUndo(',
                       'todayStr()'):
            self.assertIn(marker, js, marker)
        self.assertNotIn('autoStop: true', js)
        self.assertNotIn('autoStart(', js)
        self.assertNotIn('onCancelRec(', js)
        self.assertNotIn('qnCancelRec', js)
        self.assertNotIn('innerHTML', js)

    def test_asr_supports_auto_stop_after_silence(self):
        path = os.path.join(_BASE, 'static', 'asr.js')
        with open(path, encoding='utf-8') as fh:
            js = fh.read()
        self.assertIn('autoStop: true', js)
        self.assertIn('if (done && opts.autoStop) { stop(); return; }', js)

    def test_pwa_manifest_has_quick_note_shortcut(self):
        import json
        path = os.path.join(_BASE, 'static', 'pwa', 'manifest.webmanifest')
        with open(path, encoding='utf-8') as fh:
            data = json.load(fh)
        shortcuts = data.get('shortcuts') or []
        self.assertTrue(shortcuts)
        hit = [s for s in shortcuts if s.get('url') == '/notes/quick']
        self.assertEqual(len(hit), 1)
        self.assertEqual(hit[0].get('name'), '语音速记')
        self.assertTrue(hit[0].get('icons'))


class NoteApiTest(_ApiCase):
    def test_create_list_and_status(self):
        item = self._create(tags='["工作","灵感"]')
        self.assertEqual(item['content'], '今天记一条')
        self.assertEqual(item['tags'], ['工作', '灵感'])
        self.assertEqual(item['importance'], 0)
        self.assertTrue(item['createdAt'])
        self.assertEqual(item['images'], [])

        data = self.client.get('/notes/api/notes?day=2026-11-26').json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['count'], 1)
        self.assertEqual(data['items'][0]['id'], item['id'])

        status = self.client.get('/notes/api/status').json()
        self.assertEqual(status['total'], 1)
        self.assertEqual(status['days'], [{'day': '2026-11-26', 'count': 1}])
        self.assertEqual(status['tags'], [{'name': '工作', 'count': 1}, {'name': '灵感', 'count': 1}])
        self.assertEqual(status['imagesPerNote'], 9)

    def test_day_filter_and_order(self):
        self._create(content='第一天', day='2026-11-24')
        late = self._create(content='第二天', day='2026-11-25')
        early = self._create(content='同一天早一点', day='2026-11-25')
        rows = self.client.get('/notes/api/notes?day=2026-11-25').json()['items']
        self.assertEqual([row['content'] for row in rows], ['同一天早一点', '第二天'])
        self.assertEqual(rows[0]['id'], early['id'])
        self.assertEqual(rows[1]['id'], late['id'])

    def test_search_and_tag_filter_are_exact(self):
        self._create(content='今天做了周报', tags='["工作"]')
        self._create(content='想到一个点子', tags='["工作台","灵感"]')
        self._create(content='生活记录', tags='["生活"]')

        hits = self.client.get('/notes/api/notes?q=周报').json()
        self.assertEqual(hits['count'], 1)
        self.assertEqual(hits['items'][0]['content'], '今天做了周报')

        tag_hits = self.client.get('/notes/api/notes?tag=工作').json()
        self.assertEqual(tag_hits['count'], 1)
        self.assertEqual(tag_hits['items'][0]['content'], '今天做了周报')

        tag_hits = self.client.get('/notes/api/notes?tag=工作台').json()
        self.assertEqual(tag_hits['count'], 1)
        self.assertEqual(tag_hits['items'][0]['content'], '想到一个点子')

        search_tag = self.client.get('/notes/api/notes?q=灵感').json()
        self.assertEqual(search_tag['count'], 1)

    def test_update_fields_and_partial_update(self):
        item = self._create(content='旧内容', tags='["工作"]')
        resp = self.client.put('/notes/api/notes/%d' % item['id'],
                               data={'content': '新内容', 'day': '2026-11-20',
                                     'tags': '["生活","灵感"]'})
        self.assertEqual(resp.status_code, 200, resp.text)
        updated = resp.json()['item']
        self.assertEqual(updated['content'], '新内容')
        self.assertEqual(updated['day'], '2026-11-20')
        self.assertEqual(updated['tags'], ['生活', '灵感'])

        resp = self.client.put('/notes/api/notes/%d' % item['id'], data={'content': '只改文字'})
        self.assertEqual(resp.status_code, 200, resp.text)
        again = resp.json()['item']
        self.assertEqual(again['content'], '只改文字')
        self.assertEqual(again['day'], '2026-11-20')
        self.assertEqual(again['tags'], ['生活', '灵感'])

    def test_delete_and_days(self):
        item = self._create()
        self.assertEqual(self.client.delete('/notes/api/notes/%d' % item['id']).status_code, 200)
        self.assertEqual(self.client.delete('/notes/api/notes/%d' % item['id']).status_code, 404)
        self.assertEqual(self.client.get('/notes/api/status').json()['total'], 0)
        self.assertEqual(self.client.get('/notes/api/notes?day=2026-11-26').json()['count'], 0)

    def test_account_isolation(self):
        mine = self._create(content='我的笔记')
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/notes/api/notes?day=2026-11-26').json()['count'], 0)
        self.assertEqual(self.client.get('/notes/api/notes/%d' % mine['id']).status_code, 404)
        self.assertEqual(self.client.put('/notes/api/notes/%d' % mine['id'],
                                         data={'content': '偷看'}).status_code, 404)
        self.assertEqual(self.client.delete('/notes/api/notes/%d' % mine['id']).status_code, 404)
        self.user['name'] = 'u1'
        self.assertEqual(self.client.get('/notes/api/notes/%d' % mine['id']).json()['item']['content'],
                         '我的笔记')

    def test_validation(self):
        cases = [
            ({'content': '', 'day': '2026-11-26'}, 400),
            ({'content': 'x' * (daily_notes.CONTENT_MAX + 1), 'day': '2026-11-26'}, 400),
            ({'content': 'x', 'day': '2026/11/26'}, 400),
            ({'content': 'x', 'day': '2026-02-30'}, 400),
            ({'content': 'x', 'day': '2026-11-26', 'tags': '["%s"]' % ('x' * (daily_notes.TAG_MAX + 1))}, 400),
            ({'content': 'x', 'day': '2026-11-26',
              'tags': '["%s"]' % '","'.join('t%d' % i for i in range(daily_notes.TAGS_MAX + 1))}, 400),
        ]
        for body, code in cases:
            resp = self.client.post('/notes/api/notes', data=body)
            self.assertEqual(resp.status_code, code, (body, resp.text))

    def test_status_record_days(self):
        for day in ('2026-11-20', '2026-11-21', '2026-11-22',
                    '2026-11-24', '2026-11-25', '2026-11-26'):
            self._create(day=day)
        data = self.client.get('/notes/api/status?today=2026-11-26').json()
        # 六天有记录；11-23 空着，不算。
        self.assertEqual(data['recordDays'], {'total': 6, 'first': '2026-11-20'})

        # 今天还没记，历史记录照样算。
        data = self.client.get('/notes/api/status?today=2026-11-27').json()
        self.assertEqual(data['recordDays']['total'], 6)
        self.assertEqual(data['recordDays']['first'], '2026-11-20')

        # 未来日期的记录不参与统计。
        self._create(day='2026-11-30')
        data = self.client.get('/notes/api/status?today=2026-11-27').json()
        self.assertEqual(data['recordDays']['total'], 6)

        # 同一天多条只算一天；中间空着不影响后续天数。
        self._create(day='2026-11-20')
        self._create(day='2026-11-28')
        data = self.client.get('/notes/api/status?today=2026-11-29').json()
        self.assertEqual(data['recordDays']['total'], 7)
        self.assertEqual(data['recordDays']['first'], '2026-11-20')

        self.assertEqual(self.client.get('/notes/api/status?today=bad').status_code, 400)

    def test_status_record_days_empty(self):
        data = self.client.get('/notes/api/status?today=2026-11-26').json()
        self.assertEqual(data['recordDays'], {'total': 0, 'first': ''})

    def test_bad_list_day(self):
        self.assertEqual(self.client.get('/notes/api/notes?day=bad').status_code, 400)
        self.assertEqual(self.client.get('/notes/api/notes?day=2026-02-30').status_code, 400)

    def test_month_days_filtered_and_counted(self):
        self._create(day='2026-10-31')
        self._create(day='2026-11-01')
        self._create(day='2026-11-26')
        self._create(day='2026-11-26')
        self._create(day='2026-11-30')
        self._create(day='2026-12-01')
        data = self.client.get('/notes/api/month?month=2026-11').json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['month'], '2026-11')
        self.assertEqual(data['days'], [
            {'day': '2026-11-01', 'count': 1},
            {'day': '2026-11-26', 'count': 2},
            {'day': '2026-11-30', 'count': 1},
        ])

        # 十二月要跨到次年一月查询。
        data = self.client.get('/notes/api/month?month=2026-12').json()
        self.assertEqual(data['days'], [{'day': '2026-12-01', 'count': 1}])
        self.assertEqual(self.client.get('/notes/api/month?month=2027-01').json()['days'], [])

    def test_month_default_and_invalid(self):
        data = self.client.get('/notes/api/month').json()
        self.assertTrue(data['ok'])
        self.assertRegex(data['month'], r'^\d{4}-\d{2}$')
        self.assertEqual(data['days'], [])
        for bad in ('2026-13', '2026-00', 'abc', '2026-1', '2026-11-01'):
            resp = self.client.get('/notes/api/month?month=%s' % bad)
            self.assertEqual(resp.status_code, 400, (bad, resp.text))

    def test_month_account_isolation(self):
        self._create(day='2026-11-26')
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/notes/api/month?month=2026-11').json()['days'], [])

    def test_importance_create_filter_and_update(self):
        normal = self._create(content='普通记录')
        important = self._create(content='重要记录', importance='1')
        critical = self._create(content='关键记录', importance='2')
        self.assertEqual(normal['importance'], 0)
        self.assertEqual(important['importance'], 1)
        self.assertEqual(critical['importance'], 2)

        self.assertEqual(self.client.get('/notes/api/notes?day=2026-11-26').json()['count'], 3)
        only_one = self.client.get('/notes/api/notes?day=2026-11-26&level=1').json()
        self.assertEqual([row['content'] for row in only_one['items']], ['重要记录'])
        self.assertEqual(self.client.get('/notes/api/notes?day=2026-11-26&level=0').json()['count'], 1)

        hits = self.client.get('/notes/api/notes?q=记录&level=2').json()
        self.assertEqual([row['content'] for row in hits['items']], ['关键记录'])

        resp = self.client.put('/notes/api/notes/%d' % normal['id'], data={'importance': '2'})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['item']['importance'], 2)
        self.assertEqual(resp.json()['item']['content'], '普通记录')

        # 不传 importance 时保持原值。
        resp = self.client.put('/notes/api/notes/%d' % normal['id'], data={'content': '改个文字'})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['item']['importance'], 2)

        self.assertEqual(self.client.get('/notes/api/status').json()['importanceLevels'],
                         ['普通', '重要', '关键'])

    def test_importance_validation(self):
        for value in ('-1', '3', 'abc', '1.5'):
            resp = self.client.post('/notes/api/notes',
                                    data={'content': 'x', 'day': '2026-11-26', 'tags': '[]',
                                          'importance': value})
            self.assertEqual(resp.status_code, 400, (value, resp.text))
        item = self._create()
        for value in ('-1', '3', 'abc'):
            resp = self.client.put('/notes/api/notes/%d' % item['id'], data={'importance': value})
            self.assertEqual(resp.status_code, 400, (value, resp.text))
            self.assertEqual(self.client.get('/notes/api/notes?level=' + value).status_code, 400)


class StorageImportanceTest(_EnvCase):
    def test_old_database_gets_importance_column(self):
        path = os.path.join(self.tmp, 'old.db')
        conn = sqlite3.connect(path)
        conn.execute(
            'CREATE TABLE daily_notes('
            'id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, day TEXT NOT NULL, '
            "content TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]', "
            "tags_text TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, "
            'updated_at TEXT NOT NULL)')
        conn.commit()
        conn.close()

        old_path = os.environ['TB_DB_PATH']
        os.environ['TB_DB_PATH'] = path
        storage._ready = False
        try:
            note = storage.daily_note_add('u1', '2026-11-26', '老库记录', [])
            self.assertEqual(note['importance'], 0)
            self.assertEqual(storage.daily_note_get('u1', note['id'])['importance'], 0)
            self.assertEqual(storage.daily_note_list('u1', level=0)[0]['importance'], 0)
        finally:
            os.environ['TB_DB_PATH'] = old_path
            storage._ready = False


class ImageApiTest(_ApiCase):
    def test_upload_serve_and_remove(self):
        item = self._create_image(content='带图')
        self.assertEqual(len(item['images']), 1)
        image = item['images'][0]
        self.assertEqual(image['mime'], 'image/png')
        self.assertEqual(image['bytes'], len(_PNG))

        resp = self.client.get(image['url'])
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.content, _PNG)
        self.assertEqual(resp.headers.get('content-type'), 'image/png')
        self.assertEqual(resp.headers.get('x-content-type-options'), 'nosniff')
        self.assertIn('private', resp.headers.get('cache-control', ''))

        resp = self.client.put('/notes/api/notes/%d' % item['id'],
                               data={'content': '换成新图', 'day': '2026-11-26', 'tags': '[]',
                                     'removeImages': '[%d]' % image['id']},
                               files=[('images', ('b.png', _PNG, 'image/png'))])
        self.assertEqual(resp.status_code, 200, resp.text)
        updated = resp.json()['item']
        self.assertEqual(len(updated['images']), 1)
        self.assertNotEqual(updated['images'][0]['id'], image['id'])
        self.assertEqual(self.client.get(image['url']).status_code, 404)
        self.assertEqual(self.client.get(updated['images'][0]['url']).status_code, 200)

    def test_image_account_isolation(self):
        item = self._create_image()
        url = item['images'][0]['url']
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(self.client.put('/notes/api/notes/%d' % item['id'],
                                         data={'content': 'x',
                                               'removeImages': '[%d]' % item['images'][0]['id']}).status_code,
                         404)
        self.user['name'] = 'u1'
        self.assertEqual(self.client.get(url).status_code, 200)

    def test_reject_bad_type_and_empty(self):
        resp = self.client.post('/notes/api/notes',
                                data={'content': 'x', 'day': '2026-11-26', 'tags': '[]'},
                                files=[('images', ('x.svg', b'<svg></svg>', 'image/svg+xml'))])
        self.assertEqual(resp.status_code, 400, resp.text)
        resp = self.client.post('/notes/api/notes',
                                data={'content': 'x', 'day': '2026-11-26', 'tags': '[]'},
                                files=[('images', ('empty.png', b'', 'image/png'))])
        self.assertEqual(resp.status_code, 400, resp.text)

    def test_too_many_images(self):
        files = [('images', ('x%d.png' % i, _PNG, 'image/png'))
                 for i in range(daily_notes.IMAGES_PER_NOTE + 1)]
        resp = self.client.post('/notes/api/notes',
                                data={'content': 'x', 'day': '2026-11-26', 'tags': '[]'},
                                files=files)
        self.assertEqual(resp.status_code, 400, resp.text)

    def test_remove_image_must_belong_to_note(self):
        first = self._create_image()
        second = self._create_image()
        resp = self.client.put('/notes/api/notes/%d' % first['id'],
                               data={'content': 'x', 'day': '2026-11-26', 'tags': '[]',
                                     'removeImages': '[%d]' % second['images'][0]['id']})
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertEqual(self.client.get(second['images'][0]['url']).status_code, 200)

    def test_single_image_quota(self):
        old = daily_notes._image_max_bytes
        daily_notes._image_max_bytes = lambda: 40
        try:
            resp = self.client.post('/notes/api/notes',
                                    data={'content': 'x', 'day': '2026-11-26', 'tags': '[]'},
                                    files=[('images', ('big.png', _PNG, 'image/png'))])
            self.assertEqual(resp.status_code, 413, resp.text)
        finally:
            daily_notes._image_max_bytes = old
        self.assertEqual(self.client.get('/notes/api/status').json()['usedBytes'], 0)
        self.assertEqual(self.client.get('/notes/api/status').json()['total'], 0)

    def test_total_image_quota(self):
        old = daily_notes._total_max_bytes
        daily_notes._total_max_bytes = lambda: 100
        try:
            first = self._create_image()
            self.assertEqual(first['images'][0]['bytes'], len(_PNG))
            resp = self.client.post('/notes/api/notes',
                                    data={'content': 'x', 'day': '2026-11-26', 'tags': '[]'},
                                    files=[('images', ('b.png', _PNG, 'image/png'))])
            self.assertEqual(resp.status_code, 413, resp.text)
        finally:
            daily_notes._total_max_bytes = old
        self.assertEqual(self.client.get('/notes/api/status').json()['usedBytes'], len(_PNG))


class ThrowbackApiTest(_ApiCase):
    def _get(self, query=''):
        resp = self.client.get('/notes/api/throwback' + query)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()

    def test_same_day_prefers_latest_earlier_year(self):
        old = self._create(content='前年今天', day='2024-12-29')
        self._create(content='去年普通', day='2025-12-29', importance='0')
        key = self._create(content='去年关键', day='2025-12-29', importance='2', tags='["工作"]')
        self._create(content='今天', day='2026-12-29')
        self._create(content='昨天不是', day='2025-12-28')
        data = self._get('?day=2026-12-29')
        self.assertEqual(data['kind'], 'same_day')
        self.assertEqual(data['anchor'], '2026-12-29')
        self.assertEqual(data['sameDay'], {'day': '2025-12-29', 'count': 2})
        self.assertEqual(data['note']['day'], '2025-12-29')
        self.assertEqual(data['note']['content'], '去年关键')
        self.assertEqual(data['note']['tags'], ['工作'])
        self.assertEqual(data['note']['imageCount'], 0)
        self.assertNotEqual(data['note']['id'], old['id'])

    def test_same_day_uses_only_earlier_days(self):
        self._create(content='更早', day='2024-12-29')
        data = self._get('?day=2025-12-29')
        self.assertEqual(data['kind'], 'same_day')
        self.assertEqual(data['sameDay']['day'], '2024-12-29')
        self.assertEqual(data['note']['content'], '更早')

    def test_image_count_and_random_fallback(self):
        img = self._create_image(content='带图的旧记录', day='2025-06-01')
        data = self._get('?day=2026-06-01')
        self.assertEqual(data['kind'], 'same_day')
        self.assertEqual(data['note']['imageCount'], 1)
        self.assertEqual(data['note']['id'], img['id'])

        # 没有同月同日的往年记录 → 随机旧笔记
        other = self._create(content='另一条旧记录', day='2025-03-03')
        data = self._get('?day=2026-12-29')
        self.assertEqual(data['kind'], 'random')
        self.assertIsNone(data['sameDay'])
        self.assertIn(data['note']['day'], ('2025-06-01', '2025-03-03'))
        # skip 指定一条时能换到另一条
        data2 = self._get('?day=2026-12-29&random=1&skip=%d' % data['note']['id'])
        self.assertEqual(data2['kind'], 'random')
        self.assertNotEqual(data2['note']['id'], data['note']['id'])
        self.assertIn(data2['note']['id'], (img['id'], other['id']))

    def test_random_includes_same_day_info(self):
        self._create(content='去年今天', day='2025-12-29')
        self._create(content='更早的一条', day='2024-01-01')
        data = self._get('?day=2026-12-29&random=1')
        self.assertEqual(data['kind'], 'random')
        self.assertEqual(data['sameDay'], {'day': '2025-12-29', 'count': 1})
        self.assertIn(data['note']['day'], ('2025-12-29', '2024-01-01'))

    def test_empty_when_only_anchor_day_notes_and_validation(self):
        self._create(content='只有今天', day='2026-12-29')
        data = self._get('?day=2026-12-29')
        # 只有 anchor 当天的记录：同月同日往年没有，随机又排除当天 → empty
        self.assertEqual(data['kind'], 'empty')
        self.assertIsNone(data['note'])
        self.assertIsNone(data['sameDay'])
        resp = self.client.get('/notes/api/throwback?day=bad')
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(self.client.get('/notes/api/throwback?skip=oops').status_code, 200)

    def test_throwback_account_isolation(self):
        self._create(content='我的旧记', day='2025-12-29')
        self.user['name'] = 'u2'
        data = self._get('?day=2026-12-29')
        self.assertEqual(data['kind'], 'empty')
        self.assertIsNone(data['note'])


if __name__ == '__main__':
    unittest.main()
