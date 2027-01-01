# -*- coding: utf-8 -*-
# 思维导图助手「我的导图」：清洗、建 / 读 / 改 / 删、rev 冲突、账号隔离、上限、页面。
# 只跑本地临时 SQLite，不调任何外部服务。
import json
import os
import re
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

from app import storage  # noqa: E402
from app import study_assistant  # noqa: E402
from app import study_map  # noqa: E402

ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-study-map-')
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


def _make_app(*routers, user_ref=None):
    app = FastAPI()
    for router in routers:
        app.include_router(router)

    @app.middleware('http')
    async def _user(request, call_next):
        request.state.user = user_ref['name'] if user_ref else 'u1'
        return await call_next(request)

    return TestClient(app)


class _ApiCase(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        self.client = _make_app(study_map.router, user_ref=self.user)

    def _create(self, **payload):
        resp = self.client.post('/study-assistant/api/maps', json=payload)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['item']


class CleanTest(unittest.TestCase):
    def test_rebuilds_whitelist_and_ids(self):
        nodes = study_map._clean_nodes([
            {'id': 'ok_1', 'text': '  a\n\tb  ', 'collapsed': 'yes',
             'children': [{'id': 'bad id!!', 'text': 'x', 'junk': 1}]},
            {'id': 'ok_1', 'text': 'dup'},
            'not-a-node',
        ])
        self.assertEqual(len(nodes), 2)
        for node in nodes:
            self.assertEqual(set(node), {'id', 'text', 'collapsed', 'children'})
            self.assertTrue(ID_RE.match(node['id']))
        self.assertNotEqual(nodes[0]['id'], nodes[1]['id'])
        self.assertEqual(nodes[0]['text'], 'a b')
        self.assertTrue(nodes[0]['collapsed'])
        self.assertTrue(ID_RE.match(nodes[0]['children'][0]['id']))

    def test_text_is_truncated(self):
        nodes = study_map._clean_nodes([{'text': '字' * (study_map.TEXT_MAX + 30)}])
        self.assertEqual(len(nodes[0]['text']), study_map.TEXT_MAX)

    def test_empty_text_is_kept(self):
        nodes = study_map._clean_nodes([{'text': ''}])
        self.assertEqual(nodes[0]['text'], '')

    def test_empty_forest_gets_one_node(self):
        nodes = study_map._clean_nodes([])
        self.assertEqual(len(nodes), 1)
        self.assertEqual(nodes[0]['text'], '')

    def test_non_list_rejected_in_strict_mode(self):
        with self.assertRaises(study_map.MapError):
            study_map._clean_nodes('nope')
        self.assertEqual(len(study_map._clean_nodes('nope', strict=False)), 1)

    def test_too_deep_rejected(self):
        node = {'text': 'leaf'}
        for _ in range(study_map.DEPTH_MAX):
            node = {'text': 'n', 'children': [node]}
        with self.assertRaises(study_map.MapError):
            study_map._clean_nodes([node])

    def test_too_many_nodes_rejected(self):
        old = study_map.NODE_MAX
        study_map.NODE_MAX = 3
        try:
            with self.assertRaises(study_map.MapError):
                study_map._clean_nodes([{'text': 'a'}, {'text': 'b'},
                                        {'text': 'c'}, {'text': 'd'}])
        finally:
            study_map.NODE_MAX = old

    def test_shape_payload_tolerates_garbage(self):
        data = study_map._shape_payload('not json')
        self.assertEqual(data['version'], study_map.VERSION)
        self.assertEqual(data['rev'], 1)
        self.assertEqual(len(data['nodes']), 1)
        self.assertEqual(study_map._count_nodes(data), 1)

    def test_count_and_first_text(self):
        payload = {'nodes': [
            {'text': '', 'children': [{'text': ' 第一个 ', 'children': []}]},
            {'text': '第二个', 'children': []},
        ]}
        self.assertEqual(study_map._count_nodes(payload), 3)
        self.assertEqual(study_map._first_text(payload), '第一个')


class MapApiTest(_ApiCase):
    def test_create_defaults(self):
        item = self._create()
        self.assertEqual(item['title'], study_map.DEFAULT_TITLE)
        self.assertEqual(item['rev'], 1)
        self.assertEqual(item['version'], study_map.VERSION)
        self.assertEqual(item['nodeCount'], 1)
        self.assertEqual(len(item['nodes']), 1)
        self.assertIn('createdAt', item)
        self.assertTrue(item['updatedAt'])

    def test_create_custom_tree(self):
        nodes = [{'id': 'root', 'text': '根', 'children': [
            {'id': 'kid', 'text': '子', 'children': []},
        ]}]
        item = self._create(title='  我的   复习  ', nodes=nodes)
        self.assertEqual(item['title'], '我的 复习')
        self.assertEqual(item['nodeCount'], 2)
        self.assertEqual(item['nodes'][0]['id'], 'root')

    def test_create_title_too_long(self):
        resp = self.client.post('/study-assistant/api/maps',
                                json={'title': '字' * (study_map.TITLE_MAX + 1)})
        self.assertEqual(resp.status_code, 400, resp.text)

    def test_list_summaries(self):
        first = self._create(title='第一张')
        second = self._create(title='第二张')
        row = storage.get_record('u1', first['id'])
        payload = dict(row['payload'])
        payload['updatedAt'] = '2099-01-01 00:00:00'
        storage.update_record('u1', first['id'], payload=payload)
        resp = self.client.get('/study-assistant/api/maps')
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['count'], 2)
        self.assertEqual(data['limit'], study_map.LIST_MAX)
        self.assertEqual(data['items'][0]['id'], first['id'])
        self.assertEqual(data['items'][1]['id'], second['id'])
        for item in data['items']:
            self.assertEqual(set(item), {'id', 'title', 'nodeCount', 'updatedAt', 'createdAt'})
            self.assertNotIn('nodes', item)

    def test_get_one_and_account_isolation(self):
        item = self._create(title='自己看的')
        resp = self.client.get('/study-assistant/api/maps/%s' % item['id'])
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['item']['title'], '自己看的')

        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/study-assistant/api/maps/%s' % item['id']).status_code, 404)
        self.assertEqual(self.client.patch('/study-assistant/api/maps/%s' % item['id'],
                                           json={'patch': {'title': 'x'}}).status_code, 404)
        self.assertEqual(self.client.delete('/study-assistant/api/maps/%s' % item['id']).status_code, 404)
        self.assertEqual(self.client.get('/study-assistant/api/maps').json()['items'], [])

    def test_cross_tool_records_are_hidden(self):
        rec = storage.add_record('study-assistant', 'u1', '拆解', {'topic': 'x'})
        rid = rec['id']
        self.assertEqual(self.client.get('/study-assistant/api/maps/%s' % rid).status_code, 404)
        self.assertEqual(self.client.patch('/study-assistant/api/maps/%s' % rid,
                                           json={'patch': {'title': 'x'}}).status_code, 404)
        self.assertEqual(self.client.delete('/study-assistant/api/maps/%s' % rid).status_code, 404)

    def test_patch_title_and_nodes(self):
        item = self._create()
        nodes = [{'text': '根', 'children': [{'text': '子', 'children': []}]}]
        resp = self.client.patch('/study-assistant/api/maps/%s' % item['id'],
                                 json={'patch': {'title': '新标题', 'nodes': nodes, 'rev': 1}})
        self.assertEqual(resp.status_code, 200, resp.text)
        fresh = resp.json()['item']
        self.assertEqual(fresh['title'], '新标题')
        self.assertEqual(fresh['nodeCount'], 2)
        self.assertEqual(fresh['rev'], 2)
        self.assertTrue(fresh['updatedAt'])

        # 不带 rev 也能继续保存
        resp = self.client.patch('/study-assistant/api/maps/%s' % item['id'],
                                 json={'patch': {'nodes': [{'text': '只有根'}]}})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['item']['rev'], 3)
        self.assertEqual(resp.json()['item']['nodeCount'], 1)

    def test_rev_conflict_returns_current_item(self):
        item = self._create(title='冲突')
        self.client.patch('/study-assistant/api/maps/%s' % item['id'],
                          json={'patch': {'title': '一改', 'rev': 1}})
        resp = self.client.patch('/study-assistant/api/maps/%s' % item['id'],
                                 json={'patch': {'title': '旧页面写的', 'rev': 1}})
        self.assertEqual(resp.status_code, 409, resp.text)
        data = resp.json()
        self.assertFalse(data['ok'])
        self.assertTrue(data['conflict'])
        self.assertEqual(data['item']['title'], '一改')
        self.assertEqual(data['item']['rev'], 2)

    def test_patch_validation(self):
        item = self._create()
        url = '/study-assistant/api/maps/%s' % item['id']
        self.assertEqual(self.client.patch(url, json={}).status_code, 400)
        self.assertEqual(self.client.patch(url, json={'patch': {}}).status_code, 400)
        self.assertEqual(self.client.patch(url, json={'patch': {'nodes': 'x'}}).status_code, 400)
        self.assertEqual(self.client.patch(url, json={'patch': {'title': '   '}}).status_code, 400)
        self.assertEqual(self.client.patch(
            url, json={'patch': {'title': '字' * (study_map.TITLE_MAX + 1)}}).status_code, 400)

    def test_patch_unknown_keys_is_noop(self):
        item = self._create(title='不动')
        resp = self.client.patch('/study-assistant/api/maps/%s' % item['id'],
                                 json={'patch': {'wat': 1}})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['item']['title'], '不动')
        self.assertEqual(resp.json()['item']['rev'], 1)

    def test_delete(self):
        item = self._create()
        url = '/study-assistant/api/maps/%s' % item['id']
        self.assertEqual(self.client.delete(url).status_code, 200)
        self.assertEqual(self.client.delete(url).status_code, 404)
        self.assertEqual(self.client.get('/study-assistant/api/maps').json()['items'], [])

    def test_document_limit(self):
        old = study_map.LIST_MAX
        study_map.LIST_MAX = 2
        try:
            self._create(title='一')
            self._create(title='二')
            resp = self.client.post('/study-assistant/api/maps', json={'title': '三'})
            self.assertEqual(resp.status_code, 409, resp.text)
        finally:
            study_map.LIST_MAX = old

    def test_plans_api_rejects_map_rows(self):
        item = self._create()
        client = _make_app(study_assistant.router, study_map.router, user_ref=self.user)
        url = '/study-assistant/api/plans/%s' % item['id']
        self.assertEqual(client.patch(url, json={'patch': {'done': [True]}}).status_code, 404)
        self.assertEqual(client.delete(url).status_code, 404)
        # 地图本身还在
        self.assertEqual(self.client.get('/study-assistant/api/maps/%s' % item['id']).status_code, 200)


class AiGenerateTest(_ApiCase):
    """AI 生成接口：只测本地协议与清洗，requests.post 全部 mock，不访问外网。"""

    def _reply(self, content, status=200):
        resp = mock.Mock()
        resp.status_code = status
        resp.text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
        resp.json.return_value = {'choices': [{'message': {'content': resp.text}}]}
        return resp

    def _post_ai(self, payload, reply):
        with mock.patch.object(study_map, 'llm_key', return_value='test-key'), \
                mock.patch.object(study_map, 'llm_model', return_value='test-model'), \
                mock.patch.object(study_map, 'llm_endpoint', return_value='http://llm.local/v1'), \
                mock.patch.object(study_map, 'llm_body',
                                  side_effect=lambda body, model='': body), \
                mock.patch.object(study_map.requests, 'post', return_value=reply) as post:
            resp = self.client.post('/study-assistant/api/maps/ai-generate', json=payload)
        return resp, post

    def test_generate_returns_preview_nodes_without_saving(self):
        tree = {
            'title': '数据分析入门',
            'nodes': [{'text': '数据分析入门', 'children': [
                {'text': '明确业务目标', 'children': [
                    {'text': '找到真实问题', 'children': []},
                    {'text': '定义交付物', 'children': []},
                ]},
                {'text': '掌握核心概念', 'children': []},
                {'text': '做小练习验证', 'children': []},
            ]}],
        }
        content = '```json\n' + json.dumps(tree, ensure_ascii=False) + '\n```'
        resp, post = self._post_ai(
            {'topic': '三个月入门数据分析', 'purpose': 'learning',
             'depth': 'standard', 'breadth': 3},
            self._reply(content))
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['title'], '数据分析入门')
        self.assertEqual(data['nodeCount'], 6)
        self.assertEqual(data['model'], 'test-model')
        self.assertGreaterEqual(data['elapsed'], 0)
        self.assertEqual(len(data['nodes']), 1)
        stack = list(data['nodes'])
        seen = 0
        while stack:
            node = stack.pop()
            seen += 1
            self.assertEqual(set(node), {'id', 'text', 'collapsed', 'children'})
            self.assertTrue(ID_RE.match(node['id']))
            self.assertFalse(node['collapsed'])
            stack.extend(node['children'])
        self.assertEqual(seen, 6)
        # 只返回、不落库
        self.assertEqual(storage.count_records(study_map.TOOL, 'u1'), 0)
        # 请求体带上了主题与选项
        sent = post.call_args.kwargs['json']
        self.assertEqual(sent['model'], 'test-model')
        self.assertIn('三个月入门数据分析', sent['messages'][1]['content'])
        self.assertIn('3', sent['messages'][1]['content'])
        self.assertEqual(post.call_args.kwargs['timeout'], (10, 180))

        # 预览节点可以直接交给现有新建接口落库
        item = self._create(title=data['title'], nodes=data['nodes'])
        self.assertEqual(item['nodeCount'], 6)

    def test_generate_accepts_name_field_and_falls_back_to_topic_title(self):
        tree = {'nodes': [{'name': '根', 'children': [
            {'name': '分支甲'}, {'name': '分支乙'}, {'name': '分支丙'},
        ]}]}
        resp, _post = self._post_ai(
            {'topic': '测试主题'}, self._reply(json.dumps(tree, ensure_ascii=False)))
        data = resp.json()
        self.assertTrue(data['ok'], data)
        self.assertEqual(data['title'], '测试主题')
        self.assertEqual(data['nodes'][0]['text'], '根')

    def test_generate_rejects_empty_topic(self):
        resp = self.client.post('/study-assistant/api/maps/ai-generate', json={'topic': '   '})
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertFalse(resp.json()['ok'])

    def test_generate_reports_missing_key(self):
        with mock.patch.object(study_map, 'llm_key', return_value=''):
            resp = self.client.post('/study-assistant/api/maps/ai-generate',
                                    json={'topic': '想学的东西'})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertFalse(resp.json()['ok'])
        self.assertEqual(resp.json()['message'], study_map.MISSING_KEY_HINT)

    def test_generate_reports_unparseable_reply(self):
        resp, _post = self._post_ai({'topic': '想学的东西'},
                                    self._reply('这不是 JSON'))
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertFalse(data['ok'])
        self.assertIn('导图解析失败', data['message'])

    def test_generate_reports_upstream_error(self):
        resp, _post = self._post_ai({'topic': '想学的东西'},
                                    self._reply('upstream boom', status=500))
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertFalse(data['ok'])
        self.assertIn('500', data['message'])


class PageTest(_EnvCase):
    def test_page_has_maps_tab(self):
        client = _make_app(study_assistant.router)
        resp = client.get('/study-assistant')
        self.assertEqual(resp.status_code, 200)
        for part in ('<title>思维导图助手</title>', '<h1>思维导图助手</h1>',
                     '思维导图', '学习拆解', '我的导图',
                     '>思维导图</button>', 'data-tab="maps" aria-selected="true"',
                     'id="tabAssistant"', 'id="tabMaps"',
                     'id="tabBtnAssistant"', 'id="tabBtnMaps"', 'id="mapOutline"',
                     'id="mapChart"', 'id="mapFullscreenBtn"', 'id="mapTitle"', 'id="mapNodeBar"',
                     'id="mapAddSiblingBtn"', 'id="mapAddChildBtn"',
                     'id="mapUndoBtn"', 'id="mapNodeDelBtn"', 'id="mapStylePick"',
                     'id="mapExportBtn"', 'id="mapExportMenu"',
                     'data-export="png"', 'data-export="svg"',
                     'PNG 图片', 'SVG 矢量图',
                     'id="mapAiBtn"', 'id="mapAiModal"', 'id="mapAiTopic"',
                     'id="mapAiPurpose"', 'id="mapAiDepth"', 'id="mapAiBreadth"',
                     'id="mapAiRun"', '用这张生成导图',
                     '<option value="candy" selected>糖果</option>',
                     '<option value="minimal">极简</option>',
                     '<option value="blueprint">蓝图</option>', '<option value="neon">霓虹</option>',
                     'id="mapRetryBtn" type="button" hidden>保存</button>',
                     'id="mapNodeLocateBtn" type="button" disabled>大纲定位</button>',
                     'id="mapFullscreenBtn" type="button">⛶ 全屏</button>',
                     'id="mapChart"', 'data-depth="2"', '只看两层', '全部展开',
                     '/static/study-map.css', '/static/study-map.js'):
            self.assertIn(part, resp.text)
        # 「思维导图」排在「学习拆解」前面，并默认选中。
        self.assertLess(resp.text.index('id="tabBtnMaps"'),
                        resp.text.index('id="tabBtnAssistant"'))
        # 导出按钮紧跟在样式下拉框后面。
        self.assertLess(resp.text.index('<option value="neon">霓虹</option>'),
                        resp.text.index('id="mapExportBtn"'))


class ScriptTest(unittest.TestCase):
    def test_chart_script_has_collapse_menu_and_clean_redraw(self):
        path = os.path.join(_BASE, 'static', 'study-map.js')
        with open(path, encoding='utf-8') as fh:
            script = fh.read()
        for part in ('折叠子节点', '展开子节点', "symbol: 'none'",
                     'animationDurationUpdate: 0', "renderChart(true)",
                     'function aiRun', 'renderAiPreview', '/ai-generate',
                     '用这张生成导图', 'LABEL_FULL_MAX = 10',
                     'text.length <= LABEL_FULL_MAX',
                     'function visibleLeafCount', 'function applyChartHeight',
                     'depthLimit', 'function onChartWheel',
                     "'.seg-btn[data-view]'", 'function initStylePicker',
                     "$('mapStylePick')", "pick.addEventListener('change'",
                     'function exportChart',
                     'function exportFileName', 'function initExport',
                     'function downloadText', 'getDataURL',
                     "renderer: format === 'svg' ? 'svg' : 'canvas'",
                     "dataUrl.indexOf('data:image/png')",
                     'XMLSerializer', "exportFileName('svg')",
                     "exportFileName('png')", "CHART_ROW",
                     'opt.backgroundColor = bg;'):
            self.assertIn(part, script)


class RegistryTest(unittest.TestCase):
    def test_overview_and_awareness_register_map(self):
        from app import awareness
        from app import overview
        meta = overview.TOOL_META.get('study-map')
        self.assertIsNotNone(meta)
        self.assertEqual(meta['href'], '/study-assistant?tab=maps')
        self.assertTrue(meta['deep'])
        self.assertEqual(awareness.HISTORY_NAMES.get('study-map'), '学习导图')

        item = overview._item({
            'id': 9, 'tool': 'study-map', 'title': '学习计划',
            'created_at': '2026-12-05 09:00:00',
            'payload': {'updatedAt': '2026-12-05 10:00:00', 'nodes': [
                {'text': '', 'children': [
                    {'text': '根', 'children': [{'text': '子'}]},
                ]},
            ]},
        })
        self.assertEqual(item['name'], '学习导图')
        self.assertEqual(item['excerpt'], '根')
        self.assertEqual(item['status'], '3 个节点')
        self.assertFalse(item['tracked'])
