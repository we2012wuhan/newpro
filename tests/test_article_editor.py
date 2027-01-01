# -*- coding: utf-8 -*-
# 智能写作：文档 CRUD、rev 冲突、账号隔离、上限、Markdown 保留的选区改写、页面标记。
# 只跑本地临时 SQLite；文本模型全部 mock，不产生真实费用。
import os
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

from app import article_editor  # noqa: E402
from app import article_writer  # noqa: E402
from app import storage  # noqa: E402


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-article-editor-')
        self.old = {key: os.environ.get(key) for key in ('TB_DB_PATH',)}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        storage._ready = False
        storage.connect().close()
        article_editor._REFINE_HITS.clear()

    def tearDown(self):
        storage._ready = False
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        article_editor._REFINE_HITS.clear()
        shutil.rmtree(self.tmp, ignore_errors=True)


def _make_app(user_ref):
    app = FastAPI()
    app.include_router(article_editor.router)
    app.include_router(article_writer.router)

    @app.middleware('http')
    async def _user(request, call_next):
        request.state.user = user_ref['name']
        return await call_next(request)

    return TestClient(app)


class _ApiCase(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        self.client = _make_app(self.user)

    def _create(self, title='第一篇', content='# 标题\n\n正文'):
        response = self.client.post('/article/api/docs',
                                    json={'title': title, 'content': content})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()['item']

    def _docs(self):
        response = self.client.get('/article/api/docs')
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()


class DocCrudTest(_ApiCase):
    def test_create_defaults_and_list_summary(self):
        item = self._create(title='  ', content='hello\nworld')
        self.assertEqual(item['title'], '未命名文档')
        self.assertEqual(item['rev'], 1)
        self.assertTrue(item['id'])
        data = self._docs()
        self.assertEqual(data['count'], 1)
        self.assertEqual(data['limit'], article_editor.MAX_DOCS)
        summary = data['items'][0]
        self.assertEqual(summary['id'], item['id'])
        self.assertEqual(summary['title'], '未命名文档')
        self.assertEqual(summary['chars'], len('hello\nworld'))
        self.assertNotIn('content', summary)

    def test_get_and_update_roundtrip(self):
        item = self._create()
        got = self.client.get('/article/api/docs/' + item['id'])
        self.assertEqual(got.status_code, 200, got.text)
        self.assertEqual(got.json()['item']['content'], '# 标题\n\n正文')

        updated = self.client.patch('/article/api/docs/' + item['id'], json={
            'title': '新标题', 'content': '# 新标题\n\n更长的正文', 'rev': 1})
        self.assertEqual(updated.status_code, 200, updated.text)
        fresh = updated.json()['item']
        self.assertEqual(fresh['rev'], 2)
        self.assertEqual(fresh['title'], '新标题')
        self.assertEqual(fresh['content'], '# 新标题\n\n更长的正文')

    def test_title_truncated_and_content_limit(self):
        item = self._create(title='字' * (article_editor.TITLE_MAX + 20))
        self.assertEqual(len(item['title']), article_editor.TITLE_MAX)
        response = self.client.post('/article/api/docs', json={
            'content': 'x' * (article_editor.CONTENT_MAX + 1)})
        self.assertEqual(response.status_code, 400)
        self.assertIn('太长', response.json()['message'])

    def test_patch_requires_rev_and_changes(self):
        item = self._create()
        missing = self.client.patch('/article/api/docs/' + item['id'],
                                    json={'title': 'x'})
        self.assertEqual(missing.status_code, 400)
        empty = self.client.patch('/article/api/docs/' + item['id'], json={'rev': 1})
        self.assertEqual(empty.status_code, 400)

    def test_rev_conflict_returns_current_item(self):
        item = self._create()
        first = self.client.patch('/article/api/docs/' + item['id'],
                                  json={'content': '一改', 'rev': 1})
        self.assertEqual(first.status_code, 200, first.text)
        second = self.client.patch('/article/api/docs/' + item['id'],
                                   json={'content': '二改', 'rev': 1})
        self.assertEqual(second.status_code, 409, second.text)
        data = second.json()
        self.assertFalse(data['ok'])
        self.assertTrue(data['conflict'])
        self.assertEqual(data['item']['rev'], 2)
        self.assertEqual(data['item']['content'], '一改')

    def test_delete_and_missing(self):
        item = self._create()
        deleted = self.client.delete('/article/api/docs/' + item['id'])
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(self.client.get('/article/api/docs/' + item['id']).status_code, 404)
        self.assertEqual(self.client.delete('/article/api/docs/' + item['id']).status_code, 404)

    def test_invalid_doc_id(self):
        self.assertEqual(self.client.get('/article/api/docs/not-an-id').status_code, 404)
        self.assertEqual(self.client.delete('/article/api/docs/not-an-id').status_code, 404)

    def test_cross_account_isolation(self):
        item = self._create()
        self.user['name'] = 'u2'
        self.assertEqual(self._docs()['count'], 0)
        self.assertEqual(self.client.get('/article/api/docs/' + item['id']).status_code, 404)
        self.assertEqual(self.client.delete('/article/api/docs/' + item['id']).status_code, 404)
        self.user['name'] = 'u1'
        self.assertEqual(self._docs()['count'], 1)

    def test_doc_quota(self):
        with mock.patch.object(article_editor, 'MAX_DOCS', 2):
            self._create()
            self._create()
            third = self.client.post('/article/api/docs', json={'title': '第三篇'})
        self.assertEqual(third.status_code, 409)
        self.assertIn('上限', third.json()['message'])

    def test_list_sorted_by_recent_update(self):
        times = iter(['2026-01-01 00:00:01', '2026-01-01 00:00:02',
                      '2026-01-01 00:00:03'])
        with mock.patch.object(storage, 'now_str', side_effect=lambda: next(times)):
            first = self._create(title='第一篇')
            self._create(title='第二篇')
            self.client.patch('/article/api/docs/' + first['id'],
                              json={'content': '刚刚更新', 'rev': 1})
        names = [item['title'] for item in self._docs()['items']]
        self.assertEqual(names[:2], ['第一篇', '第二篇'])


PNG_BYTES = (b'\x89PNG\r\n\x1a\n' + b'0' * 64)


class ImageTest(_ApiCase):
    def _upload(self, doc_id, data=PNG_BYTES, name='shot.png', mime='image/png'):
        return self.client.post('/article/api/docs/' + doc_id + '/images',
                                files={'file': (name, data, mime)})

    def test_upload_read_and_delete_cleanup(self):
        item = self._create()
        uploaded = self._upload(item['id'])
        self.assertEqual(uploaded.status_code, 200, uploaded.text)
        payload = uploaded.json()['item']
        self.assertTrue(payload['url'].startswith(
            '/article/api/docs/' + item['id'] + '/images/'))
        self.assertEqual(payload['markdown'], '![图片](%s)' % payload['url'])
        got = self.client.get(payload['url'])
        self.assertEqual(got.status_code, 200, got.text)
        self.assertEqual(got.content, PNG_BYTES)
        self.assertEqual(got.headers.get('content-type'), 'image/png')
        self.assertEqual(got.headers.get('x-content-type-options'), 'nosniff')

        folder = article_editor._doc_image_dir('u1', item['id'])
        self.assertTrue(folder.is_dir())
        deleted = self.client.delete('/article/api/docs/' + item['id'])
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertFalse(folder.exists())

    def test_cross_account_cannot_upload_or_read(self):
        item = self._create()
        uploaded = self._upload(item['id'])
        self.assertEqual(uploaded.status_code, 200, uploaded.text)
        url = uploaded.json()['item']['url']
        self.user['name'] = 'u2'
        self.assertEqual(self._upload(item['id']).status_code, 404)
        self.assertEqual(self.client.get(url).status_code, 404)

    def test_rejects_non_image_and_missing_doc(self):
        item = self._create()
        bad = self._upload(item['id'], data=b'not an image', name='a.txt',
                           mime='text/plain')
        self.assertEqual(bad.status_code, 400)
        self.assertIn('JPEG', bad.json()['message'])
        self.assertEqual(self._upload('0' * 32).status_code, 404)

    def test_image_size_and_count_limits(self):
        item = self._create()
        with mock.patch.object(article_editor, 'IMAGE_MAX_BYTES', 16):
            too_big = self._upload(item['id'])
        self.assertEqual(too_big.status_code, 413)
        with mock.patch.object(article_editor, 'IMAGE_DOC_MAX', 1):
            self.assertEqual(self._upload(item['id']).status_code, 200)
            blocked = self._upload(item['id'])
        self.assertEqual(blocked.status_code, 409)
        self.assertIn('上限', blocked.json()['message'])

    def test_list_reports_image_limits(self):
        data = self._docs()
        self.assertEqual(data['imageMaxBytes'], article_editor.IMAGE_MAX_BYTES)
        self.assertEqual(data['imageLimit'], article_editor.IMAGE_DOC_MAX)


class RefineTest(_ApiCase):
    def _refine(self, doc_id, **payload):
        body = {'action': 'polish', 'text': '原句'}
        body.update(payload)
        return self.client.post('/article/api/docs/' + doc_id + '/refine', json=body)

    def test_preserves_markdown_and_strips_fence(self):
        item = self._create()
        fake = mock.Mock(return_value='```markdown\n更顺的**句子**\n\n- 列表\n```')
        with mock.patch.object(article_editor.model_config, 'llm_ready', return_value=True), \
                mock.patch.object(article_editor, '_chat', fake):
            response = self._refine(item['id'], action='rewrite', text='原句')
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(data['text'], '更顺的**句子**\n\n- 列表')
        self.assertEqual(data['actionLabel'], '改写')
        self.assertFalse(data['truncated'])
        prompt = fake.call_args[0][0]
        self.assertIn('原句', prompt[1]['content'])
        self.assertIn('Markdown', prompt[0]['content'])

    def test_custom_requires_instruction_and_includes_context(self):
        item = self._create()
        missing = self._refine(item['id'], action='custom')
        self.assertEqual(missing.status_code, 400)
        fake = mock.Mock(return_value='口语一点')
        with mock.patch.object(article_editor.model_config, 'llm_ready', return_value=True), \
                mock.patch.object(article_editor, '_chat', fake):
            response = self._refine(item['id'], action='custom', text='选中',
                                    instruction='改得更口语化',
                                    before='前文', after='后文')
        self.assertEqual(response.status_code, 200, response.text)
        prompt = fake.call_args[0][0][1]['content']
        self.assertIn('改得更口语化', prompt)
        self.assertIn('前文', prompt)
        self.assertIn('后文', prompt)

    def test_validation_errors(self):
        item = self._create()
        self.assertEqual(self._refine(item['id'], text='   ').status_code, 400)
        too_long = self._refine(item['id'],
                                text='字' * (article_editor.SELECTION_MAX + 1))
        self.assertEqual(too_long.status_code, 400)
        self.assertIn('太长', too_long.json()['message'])
        bad_action = self._refine(item['id'], action='nope')
        self.assertEqual(bad_action.status_code, 400)

    def test_missing_doc_and_missing_model(self):
        with mock.patch.object(article_editor.model_config, 'llm_ready', return_value=True):
            missing = self._refine('0' * 32)
        self.assertEqual(missing.status_code, 404)
        item = self._create()
        with mock.patch.object(article_editor.model_config, 'llm_ready', return_value=False):
            response = self._refine(item['id'])
        self.assertEqual(response.status_code, 503)

    def test_rate_limit(self):
        item = self._create()
        with mock.patch.object(article_editor, 'REFINE_LIMIT', 2), \
                mock.patch.object(article_editor.model_config, 'llm_ready', return_value=True), \
                mock.patch.object(article_editor, '_chat', return_value='改好了'):
            self.assertEqual(self._refine(item['id']).status_code, 200)
            self.assertEqual(self._refine(item['id']).status_code, 200)
            blocked = self._refine(item['id'])
        self.assertEqual(blocked.status_code, 429)
        self.assertIn('频繁', blocked.json()['message'])

    def test_truncated_flag(self):
        item = self._create()
        with mock.patch.object(article_editor, 'REPLACEMENT_MAX', 5), \
                mock.patch.object(article_editor.model_config, 'llm_ready', return_value=True), \
                mock.patch.object(article_editor, '_chat', return_value='一二三四五六七八九'):
            response = self._refine(item['id'])
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertTrue(data['truncated'])
        self.assertEqual(data['text'], '一二三四五')

    def test_empty_model_output_is_error(self):
        item = self._create()
        with mock.patch.object(article_editor.model_config, 'llm_ready', return_value=True), \
                mock.patch.object(article_editor, '_chat', return_value='   '):
            response = self._refine(item['id'])
        self.assertEqual(response.status_code, 502)
        self.assertIn('没有返回', response.json()['message'])


class CleanTest(unittest.TestCase):
    def test_replacement_truncation(self):
        with mock.patch.object(article_editor, 'REPLACEMENT_MAX', 4):
            text, truncated = article_editor._clean_replacement('abcdef')
        self.assertEqual(text, 'abcd')
        self.assertTrue(truncated)

    def test_title_collapses_whitespace(self):
        self.assertEqual(article_editor._title('  标题\n\n第二行  '), '标题 第二行')
        self.assertEqual(article_editor._title(None), '')


class PageTest(_ApiCase):
    def test_article_page_has_two_tabs_without_smart(self):
        response = self.client.get('/article')
        self.assertEqual(response.status_code, 200)
        html = response.text
        self.assertIn('data-mode="ideas"', html)
        self.assertIn('data-mode="write"', html)
        self.assertNotIn('data-mode="smart"', html)
        self.assertNotIn('id="tabSmart"', html)
        self.assertNotIn('id="smartView"', html)
        self.assertNotIn('/static/article-smart.js', html)
        self.assertIn('/static/article.js', html)
        with open(os.path.join(_BASE, 'static', 'article.js'),
                  encoding='utf-8') as handle:
            js = handle.read()
        # 旧链接 /article?tab=smart 自动跳到新页面，d 参数原样带过去
        self.assertIn("location.replace('/smart-writing'", js)
        self.assertNotIn('TBSmartEditor', js)

    def test_smart_writing_is_standalone_page(self):
        response = self.client.get('/smart-writing')
        self.assertEqual(response.status_code, 200)
        html = response.text
        self.assertIn('<title>智能写作</title>', html)
        self.assertIn('href="/notes"', html)
        for part in ('/static/theme.css', '/static/theme.js', '/static/particles.js',
                     '/static/auth-guard.js'):
            self.assertIn(part, html, part)
        for el_id in ('smartView', 'smartEditor', 'smartSuggest', 'smartCollapse',
                      'smartHeadingPop', 'smartExport', 'smartMax', 'smartDivider',
                      'smartColorPop', 'smartImageInput', 'smartMapBtn', 'smartMap',
                      'smartMapGenerate', 'smartMapPreview', 'smartMapOutline',
                      'smartMapImage', 'smartMapSave', 'status'):
            self.assertIn('id="%s"' % el_id, html, el_id)
        self.assertIn('data-md="h5"', html)
        self.assertIn('/static/article-smart.js', html)
        self.assertNotIn('id="tabSmart"', html)
        # 入口挂在每日笔记的「笔记簿」按钮旁边
        with open(os.path.join(_BASE, 'templates', 'notes.html'),
                  encoding='utf-8') as handle:
            notes = handle.read()
        self.assertIn('id="notebookLink"', notes)
        self.assertIn('id="smartLink" href="/smart-writing"', notes)
        self.assertLess(notes.index('id="notebookLink"'), notes.index('id="smartLink"'))

    def test_smart_map_wiring(self):
        with open(os.path.join(_BASE, 'static', 'article-smart.js'),
                  encoding='utf-8') as handle:
            js = handle.read()
        for token in ('/study-assistant/api/maps/ai-generate',
                      '/study-assistant/api/maps',
                      'function generateMap', 'function nodesToMarkdown',
                      'function insertMapOutline', 'function insertMapImage',
                      'function saveMapToAssistant', 'getDataURL', 'smartMapChart'):
            self.assertIn(token, js)


if __name__ == '__main__':
    unittest.main()
