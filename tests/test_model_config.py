# -*- coding: utf-8 -*-
# 全局文本模型切换的单元测试。用临时 LLM_CONFIG_PATH，不碰 data/llm.json。
import json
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

from app import model_config  # noqa: E402
from app import model_settings  # noqa: E402

_KEYS = (
    'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL', 'DEEPSEEK_MODELS',
    'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'OPENAI_MODELS',
    'LLM_CONFIG_PATH',
)


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-llm-')
        self.cfg = os.path.join(self.tmp, 'llm.json')
        self.old = {key: os.environ.get(key) for key in _KEYS}
        for key in _KEYS:
            os.environ.pop(key, None)
        os.environ['LLM_CONFIG_PATH'] = self.cfg
        os.environ['DEEPSEEK_API_KEY'] = 'sk-deep'
        os.environ['DEEPSEEK_BASE_URL'] = 'https://api.deepseek.com'

    def tearDown(self):
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _relay(self):
        os.environ['OPENAI_API_KEY'] = 'sk-relay'
        os.environ['OPENAI_BASE_URL'] = 'https://relay.example/v1'
        os.environ['OPENAI_MODEL'] = 'gpt-4o'


class ModelConfigTest(_EnvCase):
    def test_default_is_deepseek(self):
        self.assertEqual(model_config.llm_provider(), 'deepseek')
        self.assertEqual(model_config.llm_model(), 'deepseek-flash')
        self.assertEqual(model_config.llm_key(), 'sk-deep')
        self.assertEqual(model_config.llm_base(), 'https://api.deepseek.com')
        self.assertEqual(model_config.llm_endpoint(),
                         'https://api.deepseek.com/chat/completions')
        self.assertTrue(model_config.llm_ready())

    def test_switch_to_openai_relay(self):
        self._relay()
        data = model_config.set_llm_selection('openai', 'gpt-4o-mini')

        self.assertEqual(data['provider'], 'openai')
        self.assertEqual(data['model'], 'gpt-4o-mini')
        self.assertEqual(model_config.llm_key(), 'sk-relay')
        self.assertEqual(model_config.llm_base(), 'https://relay.example/v1')
        self.assertEqual(model_config.llm_model(), 'gpt-4o-mini')
        self.assertEqual(model_config.llm_endpoint(),
                         'https://relay.example/v1/chat/completions')

        with open(self.cfg, encoding='utf-8') as fh:
            saved = json.load(fh)
        self.assertEqual(saved, {'provider': 'openai', 'model': 'gpt-4o-mini'})

    def test_relay_without_key_is_rejected(self):
        with self.assertRaises(ValueError):
            model_config.set_llm_selection('openai', 'gpt-4o')
        self.assertEqual(model_config.llm_provider(), 'deepseek')

    def test_unknown_provider_is_rejected(self):
        with self.assertRaises(ValueError):
            model_config.set_llm_selection('somewhere-else', 'x')

    def test_bad_model_id_is_rejected(self):
        self._relay()
        with self.assertRaises(ValueError):
            model_config.set_llm_selection('openai', 'bad model id')

    def test_custom_model_id_is_kept(self):
        self._relay()
        model_config.set_llm_selection('openai', 'qwen/qwen-plus')
        self.assertEqual(model_config.llm_model(), 'qwen/qwen-plus')

    def test_selected_provider_without_key_falls_back(self):
        self._relay()
        model_config.set_llm_selection('openai', 'gpt-4o-mini')
        os.environ.pop('OPENAI_API_KEY', None)

        self.assertEqual(model_config.llm_provider(), 'deepseek')
        self.assertEqual(model_config.llm_model(), 'deepseek-flash')
        self.assertEqual(model_config.llm_key(), 'sk-deep')

    def test_relay_has_no_builtin_models(self):
        relay = [p for p in model_config.llm_state()['providers'] if p['id'] == 'openai'][0]
        self.assertEqual(relay['models'], [])

    def test_relay_env_model_appears(self):
        os.environ['OPENAI_API_KEY'] = 'sk-relay'
        os.environ['OPENAI_BASE_URL'] = 'https://relay.example/v1'
        os.environ['OPENAI_MODEL'] = 'gpt-6-luna'
        relay = [p for p in model_config.llm_state()['providers'] if p['id'] == 'openai'][0]
        self.assertEqual([m['id'] for m in relay['models']], ['gpt-6-luna'])

    def test_models_env_override(self):
        os.environ['OPENAI_MODELS'] = 'm1|One|备注, m2, m1'
        state = model_config.llm_state()
        openai = [p for p in state['providers'] if p['id'] == 'openai'][0]
        self.assertEqual([m['id'] for m in openai['models']], ['m1', 'm2'])

    def test_state_never_exposes_key(self):
        self._relay()
        text = json.dumps(model_config.llm_state(), ensure_ascii=False)
        self.assertNotIn('sk-deep', text)
        self.assertNotIn('sk-relay', text)


class LlmBodyTest(_EnvCase):
    def _pick(self, model):
        self._relay()
        model_config.set_llm_selection('openai', model)

    def _body(self, **extra):
        body = {'model': model_config.llm_model(), 'messages': [],
                'max_tokens': 128, 'temperature': 0.3, 'top_p': 0.9}
        body.update(extra)
        return body

    def test_gpt6_uses_max_completion_tokens(self):
        self._pick('gpt-6-sol')
        out = model_config.llm_body(self._body())
        self.assertEqual(out['max_completion_tokens'], 128)
        self.assertNotIn('max_tokens', out)
        self.assertNotIn('temperature', out)
        self.assertNotIn('top_p', out)

    def test_gpt5_and_o_series_are_converted(self):
        for model in ('gpt-5.4', 'o3-mini', 'openai/gpt-6-luna'):
            with self.subTest(model=model):
                self._pick(model)
                out = model_config.llm_body(self._body())
                self.assertIn('max_completion_tokens', out)
                self.assertNotIn('max_tokens', out)

    def test_deepseek_body_is_untouched(self):
        body = self._body()   # 默认 deepseek-flash
        out = model_config.llm_body(body)
        self.assertEqual(out['max_tokens'], 128)
        self.assertEqual(out['temperature'], 0.3)
        self.assertEqual(out['top_p'], 0.9)
        self.assertNotIn('max_completion_tokens', out)

    def test_other_relay_models_are_untouched(self):
        for model in ('gpt-4o', 'qwen/qwen-plus'):
            with self.subTest(model=model):
                self._pick(model)
                out = model_config.llm_body(self._body())
                self.assertIn('max_tokens', out)
                self.assertIn('temperature', out)
                self.assertNotIn('max_completion_tokens', out)


_EMBED_KEYS = ('EMBED_API_KEY', 'EMBED_BASE_URL', 'EMBED_MODEL', 'EMBED_DIM')


class EmbedConfigTest(unittest.TestCase):
    def setUp(self):
        self.old = {key: os.environ.get(key) for key in _EMBED_KEYS}
        for key in _EMBED_KEYS:
            os.environ.pop(key, None)

    def tearDown(self):
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def test_missing_key_uses_defaults(self):
        self.assertFalse(model_config.embed_ready())
        self.assertIn('EMBED_API_KEY', model_config.embed_missing_hint())
        self.assertEqual(model_config.embed_base(),
                         'https://api.siliconflow.cn/v1')
        self.assertEqual(model_config.embed_endpoint(),
                         'https://api.siliconflow.cn/v1/embeddings')
        self.assertEqual(model_config.embed_model(), 'BAAI/bge-m3')
        self.assertEqual(model_config.embed_dim(), 1024)

    def test_override(self):
        os.environ['EMBED_API_KEY'] = 'sk-embed'
        os.environ['EMBED_BASE_URL'] = 'https://dashscope.aliyuncs.com/compatible-mode/v1/'
        os.environ['EMBED_MODEL'] = 'text-embedding-v3'
        os.environ['EMBED_DIM'] = '512'
        self.assertTrue(model_config.embed_ready())
        self.assertEqual(model_config.embed_base(),
                         'https://dashscope.aliyuncs.com/compatible-mode/v1')
        self.assertEqual(
            model_config.embed_endpoint(),
            'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings')
        self.assertEqual(model_config.embed_model(), 'text-embedding-v3')
        self.assertEqual(model_config.embed_dim(), 512)

    def test_full_endpoint_is_kept(self):
        os.environ['EMBED_BASE_URL'] = 'https://example.com/v1/embeddings'
        self.assertEqual(model_config.embed_endpoint(),
                         'https://example.com/v1/embeddings')

    def test_bad_dim_falls_back(self):
        for raw in ('abc', '0', '-5'):
            with self.subTest(raw=raw):
                os.environ['EMBED_DIM'] = raw
                self.assertEqual(model_config.embed_dim(), 1024)


class ModelApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        app = FastAPI()
        app.include_router(model_settings.router)
        self.client = TestClient(app)

    def test_state_has_scope_note(self):
        resp = self.client.get('/api/model/state')
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['provider'], 'deepseek')
        self.assertIn('文生图', data['scope'])
        self.assertEqual(len(data['providers']), 2)

    def test_select_and_reload(self):
        self._relay()
        resp = self.client.post('/api/model/select',
                                json={'provider': 'openai', 'model': 'gpt-4o-mini'})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()['model'], 'gpt-4o-mini')

        state = self.client.get('/api/model/state').json()
        self.assertEqual(state['provider'], 'openai')
        self.assertEqual(state['model'], 'gpt-4o-mini')

    def test_select_invalid_provider_returns_400(self):
        resp = self.client.post('/api/model/select',
                                json={'provider': 'nope', 'model': 'x'})
        self.assertEqual(resp.status_code, 400)
        self.assertFalse(resp.json()['ok'])

    def test_test_endpoint_uses_selected_provider(self):
        class FakeResp:
            status_code = 200
            text = ''

            def json(self):
                return {'choices': [{'message': {'content': '可用'}}]}

        with patch.object(model_settings.requests, 'post',
                          return_value=FakeResp()) as post:
            resp = self.client.post('/api/model/test')

        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.json()['ok'])
        self.assertEqual(resp.json()['reply'], '可用')
        called = post.call_args
        self.assertEqual(called.kwargs['headers']['Authorization'], 'Bearer sk-deep')
        self.assertEqual(called.args[0], 'https://api.deepseek.com/chat/completions')

    def test_test_endpoint_converts_body_for_gpt6(self):
        class FakeResp:
            status_code = 200
            text = ''

            def json(self):
                return {'choices': [{'message': {'content': '可用'}}]}

        self._relay()
        self.client.post('/api/model/select',
                         json={'provider': 'openai', 'model': 'gpt-6-sol'})
        with patch.object(model_settings.requests, 'post',
                          return_value=FakeResp()) as post:
            resp = self.client.post('/api/model/test')

        self.assertEqual(resp.status_code, 200)
        body = post.call_args.kwargs['json']
        self.assertEqual(body['max_completion_tokens'], 16)
        self.assertNotIn('max_tokens', body)

    def test_test_endpoint_reports_upstream_error(self):
        class BadResp:
            status_code = 401
            text = '{"error":"bad key"}'

            def json(self):
                return {}

        with patch.object(model_settings.requests, 'post', return_value=BadResp()):
            resp = self.client.post('/api/model/test')

        self.assertFalse(resp.json()['ok'])
        self.assertIn('401', resp.json()['error'])


if __name__ == '__main__':
    unittest.main()
