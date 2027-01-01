# -*- coding: utf-8 -*-
# AI 文章写作的单元测试：大纲归一化、任务存储、接口隔离、生成流水线和导出。
# 所有文本模型和图片调用都 mock 掉，不产生真实费用。
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import article_writer as article  # noqa: E402
from app import image_gen  # noqa: E402
from app import storage  # noqa: E402
from app import writing_ideas  # noqa: E402

_KEYS = ('DEEPSEEK_API_KEY', 'ARK_API_KEY', 'ARTICLE_DAILY_IMAGES',
         'ARTICLE_TTL_DAYS', 'ARTICLE_DIR', 'ARK_IMAGE_MODEL', 'ARK_IMAGE_MODELS')


def _outline(sections=3, title='留白这件事'):
    return {
        'title': title,
        'summary': '忙不是问题，失去判断才是。',
        'sections': [
            {'heading': '第 %d 节' % (index + 1),
             'points': ['要点 A', '要点 B'],
             'imageIdea': '清晨的公交站，一个人抱着电脑等车'}
            for index in range(sections)
        ],
    }


def _section(job, section, index, previous_tail):
    return {
        'heading': section['heading'],
        'paragraphs': ['这是第 %d 节的第一段，用来测试正文写入。' % index,
                       '这是第二节的第二段，包含足够的内容。'],
        'imagePrompt': '一个人在窗边整理桌面，晨光',
    }


class ReviewPromptTest(unittest.TestCase):
    def test_review_genre_is_accepted(self):
        data = article._clean_options({'topic': '错题复盘', 'genre': 'review'})
        self.assertEqual(data['genre'], 'review')
        self.assertIn('复盘分析', article.GENRES['review'][0])

    def test_review_outline_prompt_has_data_guards(self):
        prompt = article._outline_prompt(
            '光合作用错题复盘', '错题摘要', 'review', 'calm', 'medium')
        self.assertIn('复盘分析写法', prompt)
        self.assertIn('不是历史错误率', prompt)
        self.assertIn('错题摘要', prompt)

    def test_review_section_prompt_keeps_longer_digest(self):
        job = {'genre': 'review', 'material': 'X' * 6500, 'length': 'medium',
               'tone': 'calm'}
        prompt = article._section_prompt(
            job, {'heading': '薄弱点', 'points': ['要点']}, 1, '')
        self.assertIn('复盘分析写法', prompt)
        self.assertIn('X' * 5900, prompt)


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-article-')
        self.db = os.path.join(self.tmp, 'app.db')
        self.old_db = os.environ.get('TB_DB_PATH')
        self.old = {key: os.environ.get(key) for key in _KEYS}
        os.environ['TB_DB_PATH'] = self.db
        os.environ['ARTICLE_DIR'] = os.path.join(self.tmp, 'article')
        for key in _KEYS:
            if key != 'ARTICLE_DIR':
                os.environ.pop(key, None)
        storage._ready = False
        storage.connect().close()
        article._outline_hits.clear()
        article._refine_hits.clear()

    def tearDown(self):
        storage._ready = False
        if self.old_db is None:
            os.environ.pop('TB_DB_PATH', None)
        else:
            os.environ['TB_DB_PATH'] = self.old_db
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


class OutlineTest(_EnvCase):
    def test_code_fence_and_html_are_cleaned(self):
        raw = json.dumps({
            'title': '<b>真正的标题</b>',
            'summary': '导语',
            'sections': [
                {'heading': '一', 'points': ['同样一条', '同样一条', '**重点**'],
                 'imageIdea': ''},
                {'heading': '二', 'points': ['要点'], 'imageIdea': '画面'},
                {'heading': '三', 'points': ['要点'], 'imageIdea': '画面'},
            ],
        }, ensure_ascii=False)
        outline = article._normalize_outline(
            article._extract_json('```json\n' + raw + '\n```'), '主题')
        self.assertEqual(outline['title'], '真正的标题')
        self.assertEqual(outline['sections'][0]['points'],
                         ['同样一条', '重点'])
        self.assertEqual(outline['sections'][0]['imageIdea'], '一')

    def test_sections_are_capped_at_six(self):
        outline = article._normalize_outline(_outline(8), '主题')
        self.assertEqual(len(outline['sections']), 6)

    def test_too_few_sections_is_rejected(self):
        with self.assertRaises(article.ArticleError):
            article._normalize_outline(_outline(2), '主题')

    def test_missing_points_fall_back_to_heading(self):
        data = _outline(3)
        for section in data['sections']:
            section.pop('points')
        outline = article._normalize_outline(data, '主题')
        self.assertEqual(outline['sections'][0]['points'], ['第 1 节'])


class StorageTest(_EnvCase):
    def _add(self, user='u1', total_images=3):
        return storage.article_job_add(
            user, '主题', '资料', 'insight', 'warm', 'medium',
            total_images, 'illustration', 'flash', 'text-model',
            _outline(3), total_images)

    def test_add_claims_and_updates(self):
        job = self._add()
        self.assertEqual(job['status'], 'queued')
        self.assertEqual(job['total_sections'], 3)
        self.assertEqual(storage.article_job_images_since(
            'u1', '2000-01-01 00:00:00'), 3)

        claimed = storage.article_job_claim_next()
        self.assertEqual(claimed['id'], job['id'])
        self.assertEqual(claimed['status'], 'running')
        self.assertEqual(claimed['stage'], 'writing')

        storage.article_job_update(job['id'], {
            'sections': [_section(job, {'heading': '一'}, 1, '')],
            'images': [{'index': 1, 'role': 'cover', 'name': 'cover.png'}],
            'progress': 70,
        })
        row = storage.article_job_get('u1', job['id'])
        self.assertEqual(row['progress'], 70)
        self.assertEqual(row['images'][0]['name'], 'cover.png')
        self.assertEqual(row['sections'][0]['heading'], '一')

    def test_finished_delete_and_cross_user(self):
        job = self._add()
        self.assertIsNone(storage.article_job_get('u2', job['id']))
        self.assertEqual(storage.article_job_delete_finished('u1', job['id']), 0)
        storage.article_job_update(job['id'], {
            'status': 'failed', 'finished_at': storage.now_str(),
        })
        self.assertEqual(storage.article_job_delete_finished('u1', job['id']), 1)
        self.assertIsNone(storage.article_job_get('u1', job['id']))
        # 删除任务不返还当天额度。
        self.assertEqual(storage.article_job_images_since(
            'u1', '2000-01-01 00:00:00'), 3)

    def test_recover_running_marks_failed(self):
        job = self._add()
        storage.article_job_claim_next()
        self.assertEqual(storage.article_job_recover_running('重启中断'), 1)
        row = storage.article_job_get('u1', job['id'])
        self.assertEqual(row['status'], 'failed')
        self.assertIn('重启中断', row['error'])

    def test_expired_job_and_images_are_cleaned_usage_kept(self):
        job = self._add()
        storage.article_job_update(job['id'], {
            'status': 'failed', 'finished_at': storage.now_str(),
        })
        directory = article._job_dir('u1', job['id'])
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'cover.png').write_bytes(b'PNGDATA')
        conn = storage.connect()
        conn.execute('UPDATE article_jobs SET created_at = ? WHERE id = ?',
                     ('2000-01-01 00:00:00', job['id']))
        conn.commit()
        conn.close()

        os.environ['ARTICLE_TTL_DAYS'] = '1'
        article._cleanup_user('u1')
        self.assertIsNone(storage.article_job_get('u1', job['id']))
        self.assertFalse(directory.exists())
        self.assertEqual(storage.article_job_images_since(
            'u1', '2000-01-01 00:00:00'), 3)


class ApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        app = FastAPI()
        app.include_router(article.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)
        self.ready = patch.object(article, '_ready_info', return_value={
            'ready': True, 'llmReady': True, 'imageReady': True, 'missing': '',
        })
        self.ready.start()
        self.addCleanup(self.ready.stop)
        self.worker = patch.object(article, '_ensure_worker', lambda: None)
        self.worker.start()
        self.addCleanup(self.worker.stop)

    def _create(self, **overrides):
        body = {
            'topic': '为什么越忙的人越需要留白',
            'material': '一段参考资料',
            'genre': 'insight', 'tone': 'warm', 'length': 'medium',
            'imageCount': 2, 'imageStyle': 'illustration',
            'outline': _outline(3),
        }
        body.update(overrides)
        return self.client.post('/article/api/jobs', json=body)

    def test_page_served(self):
        response = self.client.get('/article')
        self.assertEqual(response.status_code, 200)
        self.assertIn('AI 文章写作', response.text)
        self.assertIn('/static/article.js', response.text)
        # 选题已并入同一页：两个页签 + 选题工作区。
        self.assertIn('data-mode="ideas"', response.text)
        self.assertIn('data-mode="write"', response.text)
        self.assertIn('id="ideasView"', response.text)
        self.assertIn('/static/article-ideas.js', response.text)

    def test_status_never_leaks_keys(self):
        os.environ['DEEPSEEK_API_KEY'] = 'sk-secret-text'
        os.environ['ARK_API_KEY'] = 'ark-secret-image'
        data = self.client.get('/article/api/status').json()
        self.assertTrue(data['ok'])
        self.assertNotIn('sk-secret-text', str(data))
        self.assertNotIn('ark-secret-image', str(data))
        self.assertEqual(len(data['genres']), 6)
        self.assertIn('review', [item['key'] for item in data['genres']])
        self.assertEqual(data['maxImageCount'], 6)
        self.assertEqual(data['refineLimit'], article.REFINE_LIMIT)
        self.assertEqual(data['maxSelection'], article.MAX_SELECTION)
        styles = {item['key'] for item in data['imageStyles']}
        self.assertTrue({'notion', 'comic'}.issubset(styles))

    def test_create_keeps_source_idea(self):
        response = self._create(sourceIdea='公众号长文选题原标题')
        self.assertEqual(response.status_code, 202)
        job = response.json()['job']
        self.assertEqual(job['sourceIdea'], '公众号长文选题原标题')
        fetched = self.client.get('/article/api/jobs/' + job['id']).json()['job']
        self.assertEqual(fetched['sourceIdea'], '公众号长文选题原标题')
        self.assertEqual(fetched['outline']['sourceIdea'], '公众号长文选题原标题')

    def test_create_accepts_infographic_styles(self):
        for style in ('notion', 'comic'):
            response = self._create(imageStyle=style)
            self.assertEqual(response.status_code, 202)
            self.assertEqual(response.json()['job']['imageStyle'], style)
        self.assertEqual(self._create(imageStyle='unknown').status_code, 400)

    def test_create_list_get_and_delete(self):
        created = self._create()
        self.assertEqual(created.status_code, 202)
        job = created.json()['job']
        self.assertEqual(job['status'], 'queued')
        self.assertEqual(job['totalImages'], 2)
        self.assertEqual(job['totalSections'], 3)

        listed = self.client.get('/article/api/jobs').json()
        self.assertEqual(len(listed['items']), 1)
        self.assertNotIn('sections', listed['items'][0])

        one = self.client.get('/article/api/jobs/' + job['id']).json()
        self.assertEqual(one['job']['topic'], '为什么越忙的人越需要留白')
        self.assertEqual(one['job']['sections'], [])

        self.assertEqual(
            self.client.delete('/article/api/jobs/' + job['id']).status_code, 409)
        storage.article_job_update(job['id'], {
            'status': 'failed', 'error': '测试结束', 'finished_at': storage.now_str(),
        })
        self.assertEqual(
            self.client.delete('/article/api/jobs/' + job['id']).status_code, 200)
        self.assertEqual(
            self.client.get('/article/api/jobs/' + job['id']).status_code, 404)

    def test_bad_input_and_missing_models(self):
        self.assertEqual(self._create(topic='').status_code, 400)
        self.assertEqual(self._create(genre='unknown').status_code, 400)
        self.assertEqual(self._create(imageCount=7).status_code, 400)
        self.assertEqual(self._create(imageCount=0).status_code, 400)
        self.assertEqual(self._create(outline=None).status_code, 400)

        with patch.object(article, '_ready_info', return_value={
                'ready': False, 'llmReady': True, 'imageReady': False,
                'missing': '缺图片 Key'}):
            response = self._create()
        self.assertEqual(response.status_code, 503)
        self.assertIn('缺图片 Key', response.json()['message'])

    def test_daily_limit(self):
        os.environ['ARTICLE_DAILY_IMAGES'] = '3'
        self.assertEqual(self._create().status_code, 202)
        second = self._create()
        self.assertEqual(second.status_code, 429)
        self.assertIn('额度', second.json()['message'])

    def test_outline_rate_limit(self):
        with patch.object(article.model_config, 'llm_ready', return_value=True), \
                patch.object(article, '_llm_outline', return_value=_outline(3)):
            codes = [self.client.post('/article/api/outline', json={
                'topic': '主题', 'genre': 'insight', 'tone': 'warm',
                'length': 'medium'}).status_code for _ in range(7)]
        self.assertEqual(codes[:6], [200] * 6)
        self.assertEqual(codes[6], 429)

    def test_outline_requires_llm(self):
        with patch.object(article.model_config, 'llm_ready', return_value=False), \
                patch.object(article.model_config, 'llm_missing_hint',
                             return_value='缺文本 Key'):
            response = self.client.post('/article/api/outline', json={
                'topic': '主题', 'genre': 'insight', 'tone': 'warm',
                'length': 'medium'})
        self.assertEqual(response.status_code, 503)
        self.assertIn('缺文本 Key', response.json()['message'])

    def test_cross_user_isolation(self):
        job = self._create().json()['job']
        self.user['name'] = 'u2'
        self.assertEqual(
            self.client.get('/article/api/jobs/' + job['id']).status_code, 404)
        self.assertEqual(self.client.get('/article/api/jobs').json()['items'], [])
        self.assertEqual(
            self.client.get('/article/api/jobs/' + job['id'] + '/export/md').status_code,
            404)

    def test_export_headers_and_images(self):
        job = self._create().json()['job']
        sections = [_section(job, section, index + 1, '')
                    for index, section in enumerate(_outline(3)['sections'])]
        images = [
            {'index': 1, 'role': 'cover', 'sectionIndex': None, 'name': 'cover.png'},
            {'index': 2, 'role': 'inline', 'sectionIndex': 0, 'name': 'section-01.png'},
        ]
        storage.article_job_update(job['id'], {
            'status': 'succeeded', 'stage': 'done', 'progress': 100,
            'sections': sections, 'images': images,
            'body_chars': 120, 'finished_at': storage.now_str(),
        })
        directory = article._job_dir('u1', job['id'])
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'cover.png').write_bytes(b'PNGDATA')
        (directory / 'section-01.png').write_bytes(b'PNGDATA')

        html = self.client.get('/article/api/jobs/%s/export/html?images=url' % job['id'])
        self.assertEqual(html.status_code, 200)
        self.assertIn('/article/api/jobs/%s/images/1' % job['id'], html.text)

        md = self.client.get('/article/api/jobs/%s/export/md' % job['id'])
        self.assertEqual(md.status_code, 200)
        self.assertIn('images/cover.png', md.text)
        self.assertIn('.md', md.headers['content-disposition'])

        zipped = self.client.get('/article/api/jobs/%s/export/zip' % job['id'])
        self.assertEqual(zipped.status_code, 200)
        self.assertEqual(zipped.headers['content-type'], 'application/zip')
        names = zipfile.ZipFile(io.BytesIO(zipped.content)).namelist()
        self.assertIn('README.txt', names)
        self.assertIn('images/cover.png', names)

        image = self.client.get('/article/api/jobs/%s/images/1' % job['id'])
        self.assertEqual(image.status_code, 200)
        self.assertEqual(image.content, b'PNGDATA')

    def test_export_requires_body(self):
        job = self._create().json()['job']
        response = self.client.get('/article/api/jobs/%s/export/md' % job['id'])
        self.assertEqual(response.status_code, 409)

    def _finished(self):
        job = self._create().json()['job']
        sections = [_section(job, section, index + 1, '')
                    for index, section in enumerate(_outline(3)['sections'])]
        body_chars = sum(len(paragraph) for section in sections
                         for paragraph in section['paragraphs'])
        storage.article_job_update(job['id'], {
            'status': 'succeeded', 'stage': 'done', 'progress': 100,
            'sections': sections, 'body_chars': body_chars,
            'finished_at': storage.now_str(),
        })
        return job, sections, body_chars

    def test_refine_selection_and_apply_paragraph(self):
        job, sections, body_chars = self._finished()
        paragraph = sections[0]['paragraphs'][0]
        selected = paragraph[3:8]
        record_id = storage.add_record(article.TOOL, 'u1', '留白这件事', {
            'jobId': job['id'], 'bodyChars': body_chars, 'sections': 3,
        })['id']

        payload = {'sectionIndex': 0, 'paragraphIndex': 0,
                   'start': 3, 'end': 8, 'action': 'polish'}
        with patch.object(article.model_config, 'llm_ready', return_value=True), \
                patch.object(article, '_llm_refine', return_value='更顺畅的表达') as mocked:
            response = self.client.post(
                '/article/api/jobs/%s/refine' % job['id'], json=payload)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['selection'], selected)
        self.assertEqual(data['text'], '更顺畅的表达')
        self.assertEqual(data['replacement'],
                         paragraph[:3] + '更顺畅的表达' + paragraph[8:])
        self.assertEqual(mocked.call_args[0][4], 'polish')

        applied = self.client.post(
            '/article/api/jobs/%s/paragraph' % job['id'], json={
                'sectionIndex': 0, 'paragraphIndex': 0,
                'text': data['replacement'],
            })
        self.assertEqual(applied.status_code, 200)
        updated = applied.json()['job']
        self.assertEqual(updated['sections'][0]['paragraphs'][0],
                         paragraph[:3] + '更顺畅的表达' + paragraph[8:])
        expected_chars = body_chars - len(paragraph) + len(data['replacement'])
        self.assertEqual(updated['bodyChars'], expected_chars)

        md = self.client.get('/article/api/jobs/%s/export/md' % job['id'])
        self.assertIn('更顺畅的表达', md.text)
        record = storage.list_records(article.TOOL, 'u1', 10)[0]
        self.assertEqual(record['id'], record_id)
        self.assertEqual(record['payload']['bodyChars'], expected_chars)

    def test_refine_validates_selection_and_running_job(self):
        job, sections, _body_chars = self._finished()
        paragraph = sections[0]['paragraphs'][0]
        base = {'sectionIndex': 0, 'paragraphIndex': 0,
                'start': 0, 'end': 3, 'action': 'expand'}
        with patch.object(article.model_config, 'llm_ready', return_value=True), \
                patch.object(article, '_llm_refine', return_value='扩展结果'):
            bad_action = dict(base, action='rewrite')
            self.assertEqual(self.client.post(
                '/article/api/jobs/%s/refine' % job['id'],
                json=bad_action).status_code, 400)
            past_end = dict(base, end=len(paragraph) + 5)
            self.assertEqual(self.client.post(
                '/article/api/jobs/%s/refine' % job['id'],
                json=past_end).status_code, 400)
            empty_range = dict(base, start=3, end=3)
            self.assertEqual(self.client.post(
                '/article/api/jobs/%s/refine' % job['id'],
                json=empty_range).status_code, 400)
            blank = dict(base, start=3, end=4)      # 段落里的空格
            self.assertEqual(self.client.post(
                '/article/api/jobs/%s/refine' % job['id'],
                json=blank).status_code, 400)
            bad_section = dict(base, sectionIndex=9)
            self.assertEqual(self.client.post(
                '/article/api/jobs/%s/refine' % job['id'],
                json=bad_section).status_code, 400)

            running = self._create().json()['job']
            busy = self.client.post(
                '/article/api/jobs/%s/refine' % running['id'], json=base)
            self.assertEqual(busy.status_code, 409)

    def test_refine_requires_llm_and_rate_limits(self):
        job, _sections, _chars = self._finished()
        payload = {'sectionIndex': 0, 'paragraphIndex': 0,
                   'start': 0, 'end': 3, 'action': 'polish'}
        with patch.object(article.model_config, 'llm_ready', return_value=False), \
                patch.object(article.model_config, 'llm_missing_hint',
                             return_value='缺文本 Key'):
            missing = self.client.post(
                '/article/api/jobs/%s/refine' % job['id'], json=payload)
        self.assertEqual(missing.status_code, 503)
        self.assertIn('缺文本 Key', missing.json()['message'])

        with patch.object(article.model_config, 'llm_ready', return_value=True), \
                patch.object(article, '_llm_refine', return_value='新文字'):
            codes = [self.client.post(
                '/article/api/jobs/%s/refine' % job['id'], json=payload).status_code
                for _ in range(article.REFINE_LIMIT + 1)]
        self.assertEqual(codes[:article.REFINE_LIMIT],
                         [200] * article.REFINE_LIMIT)
        self.assertEqual(codes[-1], 429)

    def test_save_paragraph_validation_and_isolation(self):
        job, _sections, _chars = self._finished()
        endpoint = '/article/api/jobs/%s/paragraph' % job['id']
        self.assertEqual(self.client.post(endpoint, json={
            'sectionIndex': 0, 'paragraphIndex': 0, 'text': ''}).status_code, 400)
        self.assertEqual(self.client.post(endpoint, json={
            'sectionIndex': 9, 'paragraphIndex': 0, 'text': '正文'}).status_code, 400)
        self.assertEqual(self.client.post(endpoint, json={
            'sectionIndex': 0, 'paragraphIndex': 0,
            'text': '长' * (article.MAX_EDIT_PARAGRAPH + 1)}).status_code, 400)

        self.user['name'] = 'u2'
        self.assertEqual(self.client.post(endpoint, json={
            'sectionIndex': 0, 'paragraphIndex': 0,
            'text': '别人的文章'}).status_code, 404)


class PipelineTest(_EnvCase):
    def _job(self, image_count=3, total_images=3, style='illustration',
             source_idea=''):
        outline = _outline(3)
        if source_idea:
            outline['sourceIdea'] = source_idea
        return storage.article_job_add(
            'u1', '主题', '', 'insight', 'warm', 'medium',
            image_count, style, '', 'text-model', outline, total_images)

    def test_pipeline_writes_sections_and_images(self):
        job = self._job()
        with patch.object(article, '_llm_section', side_effect=_section), \
                patch.object(article.image_gen, 'generate_image_bytes',
                             return_value=(b'PNGDATA', 'png')) as image:
            article._process_job(job)

        row = storage.article_job_get('u1', job['id'])
        self.assertEqual(row['status'], 'succeeded')
        self.assertEqual(row['progress'], 100)
        self.assertEqual(row['done_sections'], 3)
        self.assertEqual(len(row['sections']), 3)
        self.assertEqual(len(row['images']), 3)
        self.assertEqual(row['warning'], '')
        self.assertEqual(image.call_count, 3)
        directory = article._job_dir('u1', job['id'])
        self.assertTrue((directory / 'cover.png').is_file())
        self.assertTrue((directory / 'section-01.png').is_file())
        history = storage.list_records('article', 'u1')
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]['payload']['images'], 3)

    def test_source_idea_is_recorded_in_history(self):
        job = self._job(source_idea='从写作选题带过来的标题')
        with patch.object(article, '_llm_section', side_effect=_section), \
                patch.object(article.image_gen, 'generate_image_bytes',
                             return_value=(b'PNGDATA', 'png')):
            article._process_job(job)

        row = storage.article_job_get('u1', job['id'])
        self.assertEqual(row['status'], 'succeeded')
        self.assertEqual(row['outline']['sourceIdea'], '从写作选题带过来的标题')
        history = storage.list_records('article', 'u1')
        self.assertEqual(history[0]['payload']['sourceIdea'],
                         '从写作选题带过来的标题')

    def test_one_selected_image_generates_only_cover(self):
        job = self._job(image_count=1, total_images=1)
        with patch.object(article, '_llm_section', side_effect=_section), \
                patch.object(article.image_gen, 'generate_image_bytes',
                             return_value=(b'PNGDATA', 'png')) as image:
            article._process_job(job)

        row = storage.article_job_get('u1', job['id'])
        self.assertEqual(row['status'], 'succeeded')
        self.assertEqual(len(row['images']), 1)
        self.assertEqual(row['images'][0]['role'], 'cover')
        self.assertEqual(image.call_count, 1)

    def test_one_image_failure_keeps_body(self):
        job = self._job()
        calls = {'n': 0}

        def flaky(*args, **kwargs):
            calls['n'] += 1
            if calls['n'] == 1:
                raise image_gen.ImageGenError('测试出图失败')
            return b'PNGDATA', 'png'

        with patch.object(article, '_llm_section', side_effect=_section), \
                patch.object(article.image_gen, 'generate_image_bytes', side_effect=flaky):
            article._process_job(job)

        row = storage.article_job_get('u1', job['id'])
        self.assertEqual(row['status'], 'succeeded')
        self.assertEqual(len(row['sections']), 3)
        self.assertEqual(len(row['images']), 2)
        self.assertIn('部分配图没有生成成功', row['warning'])
        self.assertIn('封面', row['warning'])

    def _image_job(self, style, count=3):
        job = self._job(image_count=count, total_images=count, style=style)
        sections = [{'heading': '第 %d 节' % (index + 1),
                     'paragraphs': ['正文'],
                     'imagePrompt': '画面 %d' % (index + 1)}
                    for index in range(3)]
        storage.article_job_update(job['id'], {'sections': sections})
        return storage.article_job_get('u1', job['id'])

    def test_infographic_styles_force_ratio_and_allow_text(self):
        notion = article._image_tasks(self._image_job('notion'))
        self.assertEqual([task['ratio'] for task in notion], ['16:9'] * 3)
        self.assertEqual({task['resolution'] for task in notion}, {'2K'})
        for task in notion:
            self.assertIn('信息图', task['prompt'])
            self.assertIn('中文', task['prompt'])
            self.assertNotIn('不要出现文字', task['prompt'])

        comic = article._image_tasks(self._image_job('comic'))
        self.assertEqual([task['ratio'] for task in comic], ['3:4'] * 3)
        self.assertEqual({task['resolution'] for task in comic}, {'2K'})
        for task in comic:
            self.assertIn('信息图', task['prompt'])
            self.assertIn('中文', task['prompt'])
            self.assertNotIn('不要出现文字', task['prompt'])

        ordinary = article._image_tasks(self._image_job('illustration'))
        self.assertEqual(ordinary[0]['ratio'], '16:9')
        self.assertEqual(ordinary[0]['resolution'], '2K')
        self.assertEqual(ordinary[1]['ratio'], '4:3')
        self.assertEqual(ordinary[1]['resolution'], '1K')
        self.assertIn('不要出现文字', ordinary[1]['prompt'])

    def test_infographic_pipeline_passes_style_and_negative(self):
        job = self._job(image_count=2, total_images=2, style='comic')
        with patch.object(article, '_llm_section', side_effect=_section), \
                patch.object(article.image_gen, 'generate_image_bytes',
                             return_value=(b'PNGDATA', 'png')) as image:
            article._process_job(job)

        row = storage.article_job_get('u1', job['id'])
        self.assertEqual(row['status'], 'succeeded')
        self.assertEqual(image.call_count, 2)
        for call in image.call_args_list:
            self.assertEqual(call.kwargs['style'], 'comic')
            self.assertEqual(call.kwargs['negative'],
                             article.STYLE_NEGATIVES['comic'])
            self.assertEqual(call.kwargs['ratio'], '3:4')


class ExportTest(_EnvCase):
    def _job(self, unsafe=False):
        job = storage.article_job_add(
            'u1', '主题', '', 'insight', 'warm', 'medium',
            3, 'illustration', 'flash', 'text-model', _outline(3), 3)
        paragraphs = ['正常段落。', '<script>alert(1)</script> 和 <b>标签</b>']
        if not unsafe:
            paragraphs = ['正常段落。', '第二段正文。']
        sections = [
            {'heading': '第一节', 'paragraphs': paragraphs,
             'imagePrompt': '画面一'},
            {'heading': '第二节', 'paragraphs': ['第三节正文。'],
             'imagePrompt': '画面二'},
            {'heading': '第三节', 'paragraphs': ['第三节正文。'],
             'imagePrompt': '画面三'},
        ]
        images = [
            {'index': 1, 'role': 'cover', 'sectionIndex': None, 'name': 'cover.png'},
            {'index': 2, 'role': 'inline', 'sectionIndex': 0, 'name': 'section-01.png'},
            {'index': 3, 'role': 'inline', 'sectionIndex': 1, 'name': 'section-02.png'},
        ]
        storage.article_job_update(job['id'], {
            'status': 'succeeded', 'sections': sections, 'images': images,
        })
        row = storage.article_job_get('u1', job['id'])
        directory = article._job_dir('u1', job['id'])
        directory.mkdir(parents=True, exist_ok=True)
        for image in images:
            (directory / image['name']).write_bytes(b'PNGDATA')
        return row

    def test_web_and_wechat_escape_model_text(self):
        job = self._job(unsafe=True)
        web = article._web_document(job, 'url')
        self.assertIn('&lt;script&gt;', web)
        self.assertNotIn('<script>', web)
        self.assertIn('&lt;b&gt;', web)

        wechat = article._wechat_document(job, 'url')
        self.assertIn('style=', wechat)
        self.assertNotIn('<script', wechat)
        self.assertNotIn('<link', wechat)
        self.assertNotIn('<style', wechat)

        markdown = article._markdown(job)
        self.assertIn('&lt;script&gt;', markdown)
        self.assertNotIn('<script>', markdown)

    def test_wechat_placeholder_and_fragment(self):
        job = self._job()
        fragment = article._wechat_document(job, 'placeholder', fragment=True)
        self.assertIn('图片占位', fragment)
        self.assertIn('cover.png', fragment)
        self.assertNotIn('<html', fragment)

    def test_markdown_and_zip(self):
        job = self._job()
        markdown = article._markdown(job)
        self.assertIn('images/cover.png', markdown)
        self.assertIn('images/section-01.png', markdown)

        archive = zipfile.ZipFile(io.BytesIO(article._zip_bytes(job)))
        names = set(archive.namelist())
        self.assertTrue({'article.html', 'wechat.html', 'article.md',
                         'README.txt', 'images/cover.png',
                         'images/section-01.png', 'images/section-02.png'} <= names)
        readme = archive.read('README.txt').decode('utf-8')
        self.assertIn('手动上传', readme)
        self.assertIn('不会自动发布', readme)


class IdeasPageTest(unittest.TestCase):
    """旧选题页入口保留重定向，避免书签和旧链接失效。"""

    def setUp(self):
        app = FastAPI()
        app.include_router(writing_ideas.router)
        self.client = TestClient(app, follow_redirects=False)

    def test_old_page_redirects_to_merged_tab(self):
        response = self.client.get('/writing-ideas')
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response.headers['location'], '/article?tab=ideas')


class ImageHelperTest(_EnvCase):
    def test_size_is_mapped_and_bytes_returned(self):
        with (patch.object(image_gen, '_compose_prompt', return_value='画面'),
              patch.object(image_gen, '_ark_generate', return_value=b'PNGDATA') as gen,
              patch.object(image_gen, '_image_ext', return_value='png')):
            data, ext = image_gen.generate_image_bytes(
                '画面', ratio='4:3', resolution='1K', model='flash')
        self.assertEqual(data, b'PNGDATA')
        self.assertEqual(ext, 'png')
        self.assertEqual(gen.call_args[0][1], '1152x864')


if __name__ == '__main__':
    unittest.main()
