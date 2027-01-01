# -*- coding: utf-8 -*-
# 页面设计助手：页面标记、参数校验、架构上下文、SSE 流式输出。
# 不调用真实模型，不写数据库。
import json
import os
import sys
import unittest
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import design_assistant  # noqa: E402


def _make_app():
    app = FastAPI()
    app.include_router(design_assistant.router)
    return TestClient(app)


def _events(chunks):
    out = []
    for raw in chunks:
        line = raw.strip()
        if line.startswith('data:'):
            out.append(json.loads(line[5:].strip()))
    return out


class _FakeResponse:
    def __init__(self, status_code=200, pieces=None, text=''):
        self.status_code = status_code
        self.pieces = list(pieces or [])
        self.text = text

    def iter_lines(self, decode_unicode=False):
        for piece in self.pieces:
            payload = {'choices': [{'delta': {'content': piece}}]}
            yield b'data: ' + json.dumps(payload, ensure_ascii=False).encode('utf-8')
        yield b'data: [DONE]'

    def close(self):
        pass


class _JsonResponse:
    def __init__(self, status_code=200, payload=None, text=''):
        self.status_code = status_code
        self.payload = payload
        self.text = text

    def json(self):
        if self.payload is None:
            raise ValueError('no json')
        return self.payload

    def close(self):
        pass


def _llm_reply(content):
    return _JsonResponse(payload={'choices': [{'message': {'content': content}}]})


class ContextTest(unittest.TestCase):
    def test_system_prompt_has_architect_constraints(self):
        prompt = design_assistant.SYSTEM_PROMPT
        for word in ('拖拽式产品设计工具架构师', '定位与场景', '功能架构',
                     '核心模块设计', '技术方案', '迭代路线', '不提供具体代码实现',
                     'MVP', 'DOM', 'Canvas'):
            self.assertIn(word, prompt)

    def test_context_includes_optional_fields(self):
        text = design_assistant._context({
            'brief': '做一个在线原型工具',
            'audience': '产品经理',
            'stage': 'MVP 验证',
            'scenarios': '评审前做原型',
            'constraints': '三个月上线',
        })
        self.assertIn('做一个在线原型工具', text)
        self.assertIn('产品经理', text)
        self.assertIn('MVP 验证', text)
        self.assertIn('评审前做原型', text)
        self.assertIn('三个月上线', text)
        prompt = design_assistant.SYSTEM_PROMPT
        self.assertIn('不提供具体代码', prompt)
        self.assertIn('MVP', prompt)
        self.assertIn('不要用 ``` 代码围栏包裹整篇', text)

    def test_clean_and_line_limits(self):
        self.assertEqual(design_assistant._clean('  a\r\nb  ', 20), 'a\nb')
        self.assertEqual(design_assistant._clean('x' * 30, 5), 'xxxxx')
        self.assertEqual(design_assistant._line('  a\n b  ', 20), 'a b')


class StreamTest(unittest.TestCase):
    def test_stream_collects_pieces(self):
        response = _FakeResponse(pieces=['# 方案\n', '## 功能架构\n', '内容'])
        with mock.patch.object(design_assistant, 'llm_key', return_value='k'), \
                mock.patch.object(design_assistant, 'requests') as fake_requests:
            fake_requests.post.return_value = response
            fake_requests.RequestException = Exception
            events = _events(list(design_assistant._stream_design('需求')))
        self.assertEqual(''.join(e.get('t', '') for e in events),
                         '# 方案\n## 功能架构\n内容')
        self.assertTrue(events[-1].get('done'))
        self.assertNotIn('error', ''.join(str(e) for e in events))

    def test_missing_key_returns_error_event(self):
        with mock.patch.object(design_assistant, 'llm_key', return_value=''):
            events = _events(list(design_assistant._stream_design('需求')))
        self.assertIn('error', events[0])

    def test_model_http_error_returns_error(self):
        response = _FakeResponse(status_code=401, text='bad key')
        with mock.patch.object(design_assistant, 'llm_key', return_value='k'), \
                mock.patch.object(design_assistant, 'requests') as fake_requests:
            fake_requests.post.return_value = response
            fake_requests.RequestException = Exception
            events = _events(list(design_assistant._stream_design('需求')))
        self.assertIn('401', events[0]['error'])

    def test_empty_model_output_returns_error(self):
        response = _FakeResponse(pieces=[])
        with mock.patch.object(design_assistant, 'llm_key', return_value='k'), \
                mock.patch.object(design_assistant, 'requests') as fake_requests:
            fake_requests.post.return_value = response
            fake_requests.RequestException = Exception
            events = _events(list(design_assistant._stream_design('需求')))
        self.assertIn('没有返回内容', events[0]['error'])

    def test_connection_error_returns_error_event(self):
        with mock.patch.object(design_assistant, 'llm_key', return_value='k'), \
                mock.patch.object(design_assistant.requests, 'post',
                                  side_effect=design_assistant.requests.RequestException('超时')):
            events = _events(list(design_assistant._stream_design('需求')))
        self.assertIn('模型连接中断', events[0]['error'])
        self.assertIn('超时', events[0]['error'])


class CanvasContextTest(unittest.TestCase):
    def test_system_prompt_lists_canvas_types_and_json_format(self):
        prompt = design_assistant.CANVAS_SYSTEM_PROMPT
        self.assertIn('画布设计搭档', prompt)
        for type_name in design_assistant.CANVAS_TYPES:
            self.assertIn(type_name, prompt)
        self.assertIn('只输出一个 JSON 对象', prompt)
        self.assertIn('"reply"', prompt)
        self.assertIn('"items"', prompt)

    def test_context_includes_page_mode_items_and_history(self):
        payload = {
            'mode': 'append',
            'page': {'width': 390, 'height': 760, 'name': '手机首页'},
            'items': [{'type': 'heading', 'name': '主标题', 'text': '旧标题',
                       'x': 12, 'y': 20, 'w': 200, 'h': 40},
                      {'type': 'unknown', 'text': '忽略'}],
            'history': [{'role': 'user', 'content': '先画一个登录页'},
                        {'role': 'assistant', 'content': '好的，已经画好'}],
        }
        text = design_assistant._canvas_context(
            payload, '再加一个注册按钮', 390, 760, '手机首页', 'append')
        self.assertIn('手机首页 · 390 × 760', text)
        self.assertIn('追加到当前页', text)
        self.assertIn('再加一个注册按钮', text)
        self.assertIn('[标题] 主标题：旧标题', text)
        self.assertNotIn('忽略', text)
        self.assertIn('用户：先画一个登录页', text)
        self.assertIn('AI：好的，已经画好', text)
        replace_text = design_assistant._canvas_context(
            payload, '重新设计整页', 390, 760, '手机首页', 'replace')
        self.assertIn('替换当前页', replace_text)

    def test_context_empty_page(self):
        text = design_assistant._canvas_context({}, '画个登录页', 1200, 820, '页面 1', 'replace')
        self.assertIn('当前页面还是空的', text)
        self.assertIn('1200 × 820', text)

    def test_clean_items_clamps_geometry_and_filters_types_and_styles(self):
        items = design_assistant._clean_canvas_items([
            {'type': 'heading', 'text': 'x' * 600, 'x': -20, 'y': 900,
             'w': 5000, 'h': 10,
             'style': {'color': '#112233', 'background': 'red;position:fixed',
                       'fontSize': 200, 'fontWeight': 737, 'align': 'justify',
                       'borderStyle': 'dotted', 'radius': -5, 'opacity': 2,
                       'unknown': 1}},
            {'type': 'image'},
            {'type': 'evil', 'text': 'x'},
            'not-an-object',
        ], 1200, 820)
        self.assertEqual(len(items), 2)
        heading = items[0]
        self.assertEqual(heading['type'], 'heading')
        self.assertEqual(len(heading['text']), design_assistant.MAX_CANVAS_TEXT)
        self.assertEqual((heading['x'], heading['y'], heading['w'], heading['h']),
                         (0, 800, 1200, 20))
        self.assertEqual(heading['style']['color'], '#112233')
        self.assertNotIn('background', heading['style'])
        self.assertEqual(heading['style']['fontSize'], 96)
        self.assertEqual(heading['style']['fontWeight'], 750)
        self.assertEqual(heading['style']['radius'], 0)
        self.assertEqual(heading['style']['opacity'], 1)
        self.assertNotIn('align', heading['style'])
        self.assertNotIn('borderStyle', heading['style'])
        self.assertNotIn('unknown', heading['style'])
        image = items[1]
        self.assertEqual(image['type'], 'image')
        self.assertEqual(image['name'], '图片')
        self.assertEqual((image['w'], image['h']), (280, 160))

    def test_parse_result_fenced_and_prose_wrapped(self):
        fenced = ('```json\n{"reply":"画好了","items":[{"type":"button",'
                  '"text":"登录","x":10,"y":20,"w":100,"h":40}]}\n```')
        reply, items = design_assistant._parse_canvas_result(fenced, 1200, 820)
        self.assertEqual(reply, '画好了')
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['type'], 'button')
        self.assertEqual(items[0]['name'], '按钮')

        prose = '这是结果：\n{"reply":"ok","items":[]}\n希望你喜欢'
        reply, items = design_assistant._parse_canvas_result(prose, 1200, 820)
        self.assertEqual(reply, 'ok')
        self.assertEqual(items, [])

    def test_parse_result_list_and_reply_only(self):
        reply, items = design_assistant._parse_canvas_result(
            '[{"type":"text","text":"正文"}]', 1200, 820)
        self.assertIn('已生成 1 个图层', reply)
        self.assertEqual(len(items), 1)
        reply, items = design_assistant._parse_canvas_result('{"reply":"没有问题"}', 1200, 820)
        self.assertEqual(reply, '没有问题')
        self.assertEqual(items, [])

    def test_parse_result_errors(self):
        with self.assertRaises(design_assistant.CanvasError) as ctx:
            design_assistant._parse_canvas_result('', 1200, 820)
        self.assertEqual(ctx.exception.status, 502)
        with self.assertRaises(design_assistant.CanvasError):
            design_assistant._parse_canvas_result('完全不是 JSON', 1200, 820)
        with self.assertRaises(design_assistant.CanvasError):
            design_assistant._parse_canvas_result(
                '{"reply":"x","items":[{"type":"unknown"}]}', 1200, 820)
        with self.assertRaises(design_assistant.CanvasError):
            design_assistant._parse_canvas_result(
                '{"reply":"x","items":"nope"}', 1200, 820)


class CanvasApiTest(unittest.TestCase):
    def setUp(self):
        self.client = _make_app()

    def test_canvas_design_requires_description(self):
        response = self.client.post('/design-assistant/api/canvas-design',
                                    json={'request': ' '})
        self.assertEqual(response.status_code, 400)
        response = self.client.post('/design-assistant/api/canvas-design',
                                    json={'request': '画'})
        self.assertEqual(response.status_code, 400)
        self.assertIn('至少 2 个字', response.json()['message'])

    def test_canvas_design_without_key_is_503(self):
        with mock.patch.object(design_assistant, 'llm_key', return_value=''):
            response = self.client.post('/design-assistant/api/canvas-design',
                                        json={'request': '画一个登录页'})
        self.assertEqual(response.status_code, 503)
        self.assertFalse(response.json()['ok'])

    def test_canvas_design_returns_sanitized_items(self):
        content = json.dumps({
            'reply': '已画好登录页',
            'items': [
                {'type': 'heading', 'name': '标题', 'text': '欢迎登录',
                 'x': -10, 'y': 30, 'w': 300, 'h': 50},
                {'type': 'button', 'text': '登录', 'x': 40, 'y': 120,
                 'w': 160, 'h': 44, 'style': {'background': '#5B6CFF',
                                               'color': '#FFFFFF'}},
            ],
        }, ensure_ascii=False)
        response = _llm_reply(content)
        with mock.patch.object(design_assistant, 'llm_key', return_value='k'), \
                mock.patch.object(design_assistant, 'requests') as fake_requests:
            fake_requests.post.return_value = response
            fake_requests.RequestException = Exception
            result = self.client.post('/design-assistant/api/canvas-design', json={
                'request': '画一个登录页', 'mode': 'append',
                'page': {'width': 390, 'height': 760, 'name': '手机页'},
                'items': [{'type': 'card', 'text': '旧卡片',
                           'x': 16, 'y': 400, 'w': 358, 'h': 160}],
                'history': [{'role': 'user', 'content': '之前画过卡片'}],
            })
        self.assertEqual(result.status_code, 200)
        data = result.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['reply'], '已画好登录页')
        self.assertEqual(data['mode'], 'append')
        self.assertEqual(len(data['items']), 2)
        self.assertEqual(data['items'][0]['x'], 0)
        self.assertEqual(data['items'][0]['type'], 'heading')
        self.assertEqual(data['items'][1]['style']['background'], '#5B6CFF')
        self.assertTrue(fake_requests.post.called)
        sent = fake_requests.post.call_args[1]['json']
        user_content = sent['messages'][1]['content']
        self.assertIn('画一个登录页', user_content)
        self.assertIn('390 × 760', user_content)
        self.assertIn('追加到当前页', user_content)
        self.assertIn('[卡片] 卡片：旧卡片', user_content)
        self.assertIn('之前画过卡片', user_content)
        response.close()

    def test_canvas_design_http_error_and_bad_json(self):
        response = _JsonResponse(status_code=500, text='boom')
        with mock.patch.object(design_assistant, 'llm_key', return_value='k'), \
                mock.patch.object(design_assistant, 'requests') as fake_requests:
            fake_requests.post.return_value = response
            fake_requests.RequestException = Exception
            result = self.client.post('/design-assistant/api/canvas-design',
                                      json={'request': '画一个登录页'})
        self.assertEqual(result.status_code, 502)
        self.assertIn('500', result.json()['message'])

        with mock.patch.object(design_assistant, 'llm_key', return_value='k'), \
                mock.patch.object(design_assistant, 'requests') as fake_requests:
            fake_requests.post.return_value = _llm_reply('不是 JSON')
            fake_requests.RequestException = Exception
            result = self.client.post('/design-assistant/api/canvas-design',
                                      json={'request': '画一个登录页'})
        self.assertEqual(result.status_code, 502)
        self.assertIn('JSON', result.json()['message'])

        with mock.patch.object(design_assistant, 'llm_key', return_value='k'), \
                mock.patch.object(design_assistant.requests, 'post',
                                  side_effect=design_assistant.requests.RequestException('超时')):
            result = self.client.post('/design-assistant/api/canvas-design',
                                      json={'request': '画一个登录页'})
        self.assertEqual(result.status_code, 502)
        self.assertIn('超时', result.json()['message'])


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.client = _make_app()

    def test_page_markup(self):
        response = self.client.get('/design-assistant')
        self.assertEqual(response.status_code, 200)
        html = response.text
        for marker in ('id="daBrief"', 'id="daAudience"', 'id="daScenarios"',
                       'id="daConstraints"', 'id="daGo"', 'id="daDoc"',
                       'id="daToc"', 'id="daStop"', 'id="daCopy"',
                       'id="daDownload"', 'id="daBack"', 'data-example="prototype"',
                       'id="daTabDoc"', 'id="daTabDesign"', 'id="daTabSense"',
                       'id="daPanelDoc"', 'id="daPanelDesign"', 'id="daPanelSense"',
                       'data-tab="design"', 'data-tab="sense"',
                       'id="pageType"', 'id="level"', 'id="concern"',
                       'id="btnGenerate"', 'id="markdown"', 'id="reportState"',
                       'id="dcPaletteList"',
                       'id="dcPages"', 'id="dcArtboard"', 'id="dcInspector"',
                       'id="dcLayers"', 'id="dcPreview"', 'id="dcFullscreen"',
                       'id="dcSideFold"', 'id="dcSideOpen"',
                       'id="dcExport"', 'id="dcImportFile"',
                       'id="dcAi"', 'id="dcAiToggle"', 'id="dcAiPanel"',
                       'id="dcAiMsgs"', 'id="dcAiInput"', 'id="dcAiSend"',
                       'id="dcAiStop"', 'data-ai-mode="replace"',
                       'data-ai-mode="append"',
                       '/static/design-assistant.css', '/static/design-assistant.js',
                       '/static/design-canvas.css', '/static/design-canvas.js',
                       '/static/design-sense.css', '/static/design-sense.js'):
            self.assertIn(marker, html)
        self.assertNotIn('protoFrame', html)
        self.assertNotIn('导出 JSON', html)

    def test_status_does_not_expose_key(self):
        with mock.patch.object(design_assistant, 'llm_key', return_value='secret'):
            response = self.client.get('/design-assistant/api/status')
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data, {'ok': True, 'ai': True,
                                'model': design_assistant.llm_model()})
        self.assertNotIn('secret', response.text)

    def test_generate_rejects_short_brief(self):
        response = self.client.post('/design-assistant/api/generate',
                                    json={'brief': '短'})
        self.assertEqual(response.status_code, 400)
        self.assertIn('至少 6 个字', response.json()['message'])

    def test_generate_without_key_is_503(self):
        with mock.patch.object(design_assistant, 'llm_key', return_value=''):
            response = self.client.post('/design-assistant/api/generate',
                                        json={'brief': '做一个拖拽设计工具'})
        self.assertEqual(response.status_code, 503)
        self.assertFalse(response.json()['ok'])

    def test_generate_streams_sse(self):
        response = _FakeResponse(pieces=['# 方案\n', '## 定位与场景\n正文'])
        with mock.patch.object(design_assistant, 'llm_key', return_value='k'), \
                mock.patch.object(design_assistant, 'requests') as fake_requests:
            fake_requests.post.return_value = response
            fake_requests.RequestException = Exception
            result = self.client.post('/design-assistant/api/generate',
                                      json={'brief': '做一个拖拽设计工具'})
        self.assertEqual(result.status_code, 200)
        self.assertIn('text/event-stream', result.headers.get('content-type'))
        events = _events(result.text.split('\n\n'))
        self.assertEqual(''.join(e.get('t', '') for e in events),
                         '# 方案\n## 定位与场景\n正文')
        self.assertTrue(events[-1].get('done'))


if __name__ == '__main__':
    unittest.main()
