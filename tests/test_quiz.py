# -*- coding: utf-8 -*-
# 出题小工具的测试：题目归一化、提示词、答案不下发、判分、账号隔离、历史。
# 所有模型调用都 mock 掉，不产生真实费用。
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import quiz  # noqa: E402
from app import storage  # noqa: E402

_SAMPLE = {
    'title': '光合作用小测',
    'questions': [
        {
            'type': 'single',
            'stem': '光合作用主要发生在细胞的哪个结构中？',
            'options': ['线粒体', '叶绿体', '细胞核', '液泡'],
            'answer': ['B'],
            'explanation': '叶绿体含有叶绿素，是光合作用的场所；线粒体负责呼吸作用。',
            'optionWhy': {'A': '线粒体主要进行有氧呼吸。', 'C': '细胞核储存遗传信息。',
                          'D': '液泡主要调节细胞渗透压。'},
            'point': '光合作用的场所',
            'source': '叶绿体含有叶绿素，是光合作用的场所。',
        },
        {
            'type': 'single',
            'stem': '光合作用释放的气体是？',
            'options': [{'key': 'A', 'text': '二氧化碳'}, {'key': 'B', 'text': '氧气'},
                        {'key': 'C', 'text': '氮气'}, {'key': 'D', 'text': '氢气'}],
            'answer': ['氧气'],
            'explanation': '光合作用吸收二氧化碳、释放氧气。',
            'point': '光合作用的气体变化',
        },
        {
            'type': 'multiple',
            'stem': '光合作用需要的条件包括哪些？',
            'options': ['光照', '叶绿素', '二氧化碳', '氮气'],
            'answer': ['A', 'B', 'C'],
            'explanation': '光照、叶绿素和二氧化碳都是光合作用的必要条件，氮气不是。',
            'optionWhy': {'D': '氮气不直接参与光合作用。'},
        },
        {
            'type': 'judge',
            'stem': '光合作用只在白天进行。',
            'answer': ['错误'],
            'explanation': '光合作用需要光，通常在有光时进行；没有光时停止，而不是只在白天。',
        },
        {
            'type': 'blank',
            'stem': '绿色植物进行光合作用的主要场所是',
            'answer': ['叶绿体', 'chloroplast'],
            'explanation': '叶绿体是光合作用的主要场所。',
            'point': '叶绿体',
        },
        # 下面两道应该被丢弃：答案字母不在选项里 / 题干重复
        {
            'type': 'single',
            'stem': '这道题的答案不合法。',
            'options': ['甲', '乙', '丙'],
            'answer': ['Z'],
            'explanation': '无效题。',
        },
        {
            'type': 'single',
            'stem': '光合作用主要发生在细胞的哪个结构中？',
            'options': ['线粒体', '叶绿体', '细胞核', '液泡'],
            'answer': ['B'],
            'explanation': '重复题干。',
        },
    ],
}
_SAMPLE_TEXT = json.dumps(_SAMPLE, ensure_ascii=False)


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-quiz-')
        self.old = {key: os.environ.get(key) for key in ('TB_DB_PATH',)}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        storage._ready = False
        storage.connect().close()
        quiz._LAST_GENERATE.clear()

    def tearDown(self):
        storage._ready = False
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


class NormalizeTest(unittest.TestCase):
    def test_quiz_drops_invalid_and_duplicate(self):
        data = quiz._normalize_quiz(_SAMPLE, ['single', 'multiple', 'judge', 'blank'], 5)
        self.assertEqual(len(data['questions']), 5)
        types = [question['type'] for question in data['questions']]
        self.assertEqual(types, ['single', 'single', 'multiple', 'judge', 'blank'])
        self.assertEqual(data['questions'][1]['answer'], ['B'])
        self.assertEqual(data['questions'][3]['answer'], ['B'])
        self.assertEqual(data['questions'][4]['accept'], ['叶绿体', 'chloroplast'])
        self.assertIn('____', data['questions'][4]['stem'])
        self.assertEqual(data['questions'][0]['source'],
                         '叶绿体含有叶绿素，是光合作用的场所。')

    def test_source_kept_and_capped(self):
        question = quiz._normalize_question({
            'type': 'judge', 'stem': '光合作用需要光照。', 'answer': ['对'],
            'point': '光合作用的条件', 'source': '叶绿体里有叶绿素。',
        }, {'judge'})
        self.assertEqual(question['source'], '叶绿体里有叶绿素。')
        long_source = quiz._normalize_question({
            'type': 'judge', 'stem': '光合作用需要光照。', 'answer': ['对'],
            'source': '资' * 200,
        }, {'judge'})
        self.assertEqual(len(long_source['source']), quiz.SOURCE_MAX)

    def test_quiz_rejects_too_few_valid(self):
        data = {'questions': _SAMPLE['questions'][:1]}
        with self.assertRaises(quiz.QuizError):
            quiz._normalize_quiz(data, ['single'], 5)

    def test_multiple_cannot_be_all_correct(self):
        raw = {
            'type': 'multiple', 'stem': '四个选项全对吗？',
            'options': ['甲', '乙', '丙'], 'answer': ['A', 'B', 'C'],
            'explanation': '全选。',
        }
        self.assertIsNone(quiz._normalize_question(raw, {'multiple'}))

    def test_single_rejects_two_answers(self):
        raw = {
            'type': 'single', 'stem': '只能有一个正确项。',
            'options': ['甲', '乙', '丙'], 'answer': ['A', 'B'],
        }
        self.assertIsNone(quiz._normalize_question(raw, {'single'}))

    def test_judge_truth_words_map_to_keys(self):
        for value, key in (('正确', 'A'), ('对', 'A'), ('错误', 'B'), ('错', 'B'),
                           ('true', 'A'), ('false', 'B')):
            question = quiz._normalize_question({
                'type': 'judge', 'stem': '判断题干。', 'answer': [value],
            }, {'judge'})
            self.assertIsNotNone(question, value)
            self.assertEqual(question['answer'], [key], value)

    def test_blank_appends_placeholder(self):
        question = quiz._normalize_question({
            'type': 'blank', 'stem': '水的化学式是', 'answer': ['H2O'],
        }, {'blank'})
        self.assertTrue(question['stem'].endswith('____'))
        self.assertEqual(question['accept'], ['H2O'])

    def test_unknown_type_is_dropped(self):
        raw = {'type': 'essay', 'stem': '写一段话。', 'answer': ['x']}
        self.assertIsNone(quiz._normalize_question(raw, {'single', 'blank'}))

    def test_fill_normalization(self):
        self.assertEqual(quiz._norm_text('　ＡＢＣ． '), 'abc')
        self.assertEqual(quiz._norm_text('北京。'), '北京')
        self.assertEqual(quiz._norm_text('Chloroplast'), 'chloroplast')

    def test_type_plan_distribution(self):
        plan = quiz._type_plan(['single', 'blank'], 5)
        self.assertEqual(plan, ['single', 'blank', 'single', 'blank', 'single'])

    def test_prompt_contains_material_and_counts(self):
        prompt = quiz._build_prompt('光合作用', '叶绿体里有叶绿素。',
                                    ['single', 'single', 'blank'], 'advanced')
        self.assertIn('光合作用', prompt)
        self.assertIn('叶绿体里有叶绿素。', prompt)
        self.assertIn('单选题 2 道', prompt)
        self.assertIn('填空题 1 道', prompt)
        self.assertIn('进阶', prompt)

    def test_extract_json_with_code_fence(self):
        text = '```json\n{"title":"x","questions":[]}\n```'
        self.assertEqual(quiz._extract_json(text)['title'], 'x')

    def test_validate_request_clamps_count(self):
        topic, material, types, count, level = quiz._validate_request({
            'topic': '测试主题', 'types': ['single', 'bad'], 'count': 99,
            'level': 'advanced',
        })
        self.assertEqual(topic, '测试主题')
        self.assertEqual(types, ['single'])
        self.assertEqual(count, 10)
        self.assertEqual(level, 'advanced')
        with self.assertRaises(quiz.QuizError):
            quiz._validate_request({'topic': '', 'types': ['single']})
        with self.assertRaises(quiz.QuizError):
            quiz._validate_request({'topic': '主题', 'types': []})

    def test_grading_answers(self):
        data = quiz._normalize_quiz(_SAMPLE, ['single', 'multiple', 'judge', 'blank'], 5)
        right = quiz._grade_payload(data, {
            '0': 'B', '1': 'B', '2': ['A', 'B', 'C'], '3': 'B', '4': ' Chloroplast ',
        })
        self.assertEqual(right['score'], {'correct': 5, 'total': 5, 'percent': 100})
        wrong = quiz._grade_payload(data, {
            '0': 'A', '1': 'B', '2': ['A', 'B'], '3': 'A', '4': '线粒体',
        })
        self.assertEqual(wrong['score'], {'correct': 1, 'total': 5, 'percent': 20})
        self.assertEqual(wrong['items'][2]['given'], ['A', 'B'])
        self.assertEqual(wrong['items'][4]['answerText'], '叶绿体 / chloroplast')
        empty = quiz._grade_payload(data, {})
        self.assertEqual(empty['score']['correct'], 0)


class GeneratedApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        app = FastAPI()
        app.include_router(quiz.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)
        self.ready = patch.object(quiz, 'llm_ready', return_value=True)
        self.ready.start()
        self.addCleanup(self.ready.stop)
        self.hint = patch.object(quiz, 'llm_missing_hint', return_value='缺少模型 Key')
        self.hint.start()
        self.addCleanup(self.hint.stop)
        self.chat = patch.object(quiz, '_chat', return_value=_SAMPLE_TEXT)
        self.chat_mock = self.chat.start()
        self.addCleanup(self.chat.stop)

    def _generate(self, **overrides):
        payload = {
            'topic': '光合作用', 'material': '叶绿体里有叶绿素。',
            'types': ['single', 'multiple', 'judge', 'blank'],
            'count': 5, 'level': 'basic',
        }
        payload.update(overrides)
        return self.client.post('/quiz/api/generate', json=payload)

    def _create(self):
        response = self._generate()
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()['quiz']

    def test_page_served(self):
        response = self.client.get('/quiz')
        self.assertEqual(response.status_code, 200)
        self.assertIn('出题小工具', response.text)
        self.assertIn('/static/quiz.js', response.text)
        self.assertIn('/static/theme.js', response.text)
        self.assertIn('tb-mount', response.text)
        self.assertIn('[data-theme="dark"]', response.text)
        for tab in ('tabBtnGenerate', 'tabBtnWrong', 'tabBtnFav', 'tabGenerate', 'wrongList',
                    'favList', 'wrongFilter', 'favFilter', 'wrongSummary', 'favSummary'):
            self.assertIn(tab, response.text)
        for part in ('genLayout', 'gen-main', 'historyPanel', 'foldHistory', 'historyRail',
                     'historyPager'):
            self.assertIn(part, response.text)
        for part in ('analysisMask', 'analysisSources', 'analysisDays', 'analysisKeyword',
                     'analysisPurpose', 'analysisPreviewBtn', 'analysisResult',
                     'analysisDigest', 'analysisWriteBtn'):
            self.assertIn(part, response.text)
        self.assertEqual(response.text.count('analysis-open'), 2)

    def test_wrong_page_hands_off_to_animation(self):
        page = self.client.get('/quiz')
        self.assertEqual(page.status_code, 200)
        self.assertIn('collect-anim',
                      (Path(_BASE) / 'templates' / 'quiz.html').read_text(encoding='utf-8'))
        script = (Path(_BASE) / 'static' / 'quiz.js').read_text(encoding='utf-8')
        self.assertIn('tb_quiz_animation_brief', script)
        self.assertIn('/video-gen?tab=animation&from=quiz&auto=1', script)
        self.assertIn('makeWrongAnimation', script)
        self.assertIn('quizAnimationText', script)
        self.assertIn("style: 'whiteboard'", script)

    def test_status(self):
        response = self.client.get('/quiz/api/status')
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data['ok'])
        self.assertTrue(data['ai'])
        self.assertEqual([item['key'] for item in data['types']],
                         ['single', 'multiple', 'judge', 'blank'])
        self.assertIn(5, data['counts'])
        self.assertNotIn('sk-', response.text.lower())

    def test_status_without_model(self):
        self.ready.stop()
        with patch.object(quiz, 'llm_ready', return_value=False):
            data = self.client.get('/quiz/api/status').json()
            self.assertFalse(data['ai'])
            self.assertTrue(data['hint'])

    def test_generate_hides_answers(self):
        quiz_data = self._create()
        self.assertEqual(quiz_data['count'], 5)
        self.assertEqual(quiz_data['title'], '光合作用小测')
        for question in quiz_data['questions']:
            for hidden in ('answer', 'accept', 'explanation', 'optionWhy', 'point',
                           'source'):
                self.assertNotIn(hidden, question)
        prompt = self.chat_mock.call_args[0][1]
        self.assertIn('光合作用', prompt)
        self.assertIn('叶绿素', prompt)

    def test_generate_without_material_marks_source(self):
        data = self._generate(material='').json()['quiz']
        for question in data['questions']:
            self.assertNotIn('source', question)
        row = storage.get_record('u1', data['id'])
        stored = row['payload']['questions']
        self.assertTrue(stored)
        self.assertTrue(all(item['source'] == '通用知识（未提供资料）'
                            for item in stored))

    def test_answers_are_stored_server_side(self):
        quiz_data = self._create()
        row = storage.get_record('u1', quiz_data['id'])
        self.assertEqual(row['tool'], 'quiz')
        stored = row['payload']['questions']
        self.assertEqual(stored[0]['answer'], ['B'])
        self.assertEqual(stored[4]['accept'], ['叶绿体', 'chloroplast'])

    def test_generate_validation(self):
        self.assertEqual(self._generate(topic='').status_code, 400)
        self.assertEqual(self._generate(topic='主题', types=[]).status_code, 400)
        self.assertEqual(self._generate(material='x' * 6001).status_code, 400)

    def test_generate_without_key(self):
        self.ready.stop()
        with patch.object(quiz, 'llm_ready', return_value=False):
            response = self._generate()
        self.assertEqual(response.status_code, 503)
        self.assertIn('Key', response.json()['msg'])

    def test_generate_bad_model_json(self):
        self.chat_mock.return_value = '这不是 JSON'
        response = self._generate()
        self.assertEqual(response.status_code, 502)
        self.assertFalse(response.json()['ok'])

    def test_generate_cooldown(self):
        self.assertEqual(self._generate().status_code, 200)
        second = self._generate()
        self.assertEqual(second.status_code, 429)

    def test_submit_grades_and_stores_attempt(self):
        quiz_data = self._create()
        rid = quiz_data['id']
        response = self.client.post('/quiz/api/quizzes/%d/submit' % rid, json={
            'answers': {'0': 'B', '1': 'B', '2': ['A', 'B', 'C'], '3': 'B',
                        '4': ' chloroplast '},
        })
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()['result']
        self.assertEqual(result['score'], {'correct': 5, 'total': 5, 'percent': 100})
        self.assertEqual(result['attemptNo'], 1)
        self.assertTrue(result['items'][0]['correct'])
        self.assertTrue(result['items'][0]['explanation'])
        self.assertEqual(result['items'][0]['source'],
                         '叶绿体含有叶绿素，是光合作用的场所。')
        self.assertTrue(result['items'][4]['correct'])

        detail = self.client.get('/quiz/api/quizzes/%d' % rid).json()
        self.assertEqual(len(detail['attempts']), 1)
        self.assertEqual(detail['lastResult']['score']['correct'], 5)

        wrong = self.client.post('/quiz/api/quizzes/%d/submit' % rid, json={
            'answers': {'0': 'A', '2': ['A', 'B']},
        }).json()['result']
        self.assertEqual(wrong['score'], {'correct': 0, 'total': 5, 'percent': 0})
        self.assertEqual(wrong['attemptNo'], 2)
        self.assertEqual(wrong['items'][3]['given'], [])

    def test_submit_partial_blank_alias(self):
        quiz_data = self._create()
        result = self.client.post('/quiz/api/quizzes/%d/submit' % quiz_data['id'],
                                  json={'answers': {'4': 'CHLOROPLAST'}}).json()['result']
        self.assertTrue(result['items'][4]['correct'])
        self.assertEqual(result['score']['correct'], 1)

    def test_wrong_collected_and_cleared_when_correct(self):
        quiz_data = self._create()
        rid = quiz_data['id']
        self.client.post('/quiz/api/quizzes/%d/submit' % rid, json={
            'answers': {'0': 'A', '1': 'B', '2': ['A', 'B'], '3': 'B', '4': '线粒体'},
        })
        items = self.client.get('/quiz/api/wrong').json()['items']
        self.assertEqual(sorted(item['index'] for item in items), [0, 2, 4])
        by_index = {item['index']: item for item in items}
        self.assertEqual(by_index[0]['given'], ['A'])
        self.assertEqual(by_index[0]['givenText'], 'A. 线粒体')
        self.assertEqual(by_index[0]['answerText'], 'B. 叶绿体')
        self.assertEqual(by_index[4]['givenText'], '线粒体')
        self.assertEqual(by_index[4]['answerText'], '叶绿体 / chloroplast')
        self.assertTrue(by_index[0]['explanation'])
        self.assertFalse(by_index[0]['fav'])
        self.assertEqual(by_index[0]['quizId'], rid)
        self.assertEqual(by_index[0]['title'], '光合作用小测')
        self.assertEqual(by_index[0]['source'],
                         '叶绿体含有叶绿素，是光合作用的场所。')

        # 答对后自动移出错题库；答错的判断题补进来
        self.client.post('/quiz/api/quizzes/%d/submit' % rid, json={
            'answers': {'0': 'B', '1': 'B', '2': ['A', 'B', 'C'], '3': 'A', '4': '叶绿体'},
        })
        items = self.client.get('/quiz/api/wrong').json()['items']
        self.assertEqual([item['index'] for item in items], [3])

    def test_wrong_repeat_does_not_duplicate(self):
        quiz_data = self._create()
        rid = quiz_data['id']
        for _ in range(2):
            self.client.post('/quiz/api/quizzes/%d/submit' % rid,
                             json={'answers': {'0': 'A'}})
        items = self.client.get('/quiz/api/wrong').json()['items']
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['index'], 0)
        self.assertEqual(items[0]['given'], ['A'])

    def test_wrong_skips_unanswered(self):
        quiz_data = self._create()
        rid = quiz_data['id']
        self.client.post('/quiz/api/quizzes/%d/submit' % rid, json={'answers': {'0': 'A'}})
        items = self.client.get('/quiz/api/wrong').json()['items']
        self.assertEqual([item['index'] for item in items], [0])
        self.client.post('/quiz/api/quizzes/%d/submit' % rid, json={'answers': {}})
        self.assertEqual(len(self.client.get('/quiz/api/wrong').json()['items']), 1)
        self.assertEqual(self.client.delete('/quiz/api/wrong/%d' % items[0]['id']).status_code, 200)
        self.assertEqual(self.client.get('/quiz/api/wrong').json()['items'], [])

    def test_fav_toggle_and_detail(self):
        quiz_data = self._create()
        rid = quiz_data['id']
        first = self.client.post('/quiz/api/fav/toggle',
                                 json={'quizId': rid, 'index': 1}).json()
        self.assertTrue(first['fav'])
        detail = self.client.get('/quiz/api/quizzes/%d' % rid).json()
        self.assertEqual(detail['quiz']['favorites'], [1])
        items = self.client.get('/quiz/api/fav').json()['items']
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['index'], 1)
        self.assertTrue(items[0]['answerText'])
        self.assertNotIn('given', items[0])

        second = self.client.post('/quiz/api/fav/toggle',
                                  json={'quizId': rid, 'index': 1}).json()
        self.assertFalse(second['fav'])
        self.assertEqual(self.client.get('/quiz/api/fav').json()['items'], [])
        self.assertEqual(
            self.client.get('/quiz/api/quizzes/%d' % rid).json()['quiz']['favorites'], [])

        self.client.post('/quiz/api/fav/toggle', json={'quizId': rid, 'index': 1})
        fid = self.client.get('/quiz/api/fav').json()['items'][0]['id']
        self.assertEqual(self.client.delete('/quiz/api/fav/%d' % fid).status_code, 200)
        self.assertEqual(self.client.get('/quiz/api/fav').json()['items'], [])

    def test_fav_toggle_bad_input(self):
        self.assertEqual(self.client.post('/quiz/api/fav/toggle', json={}).status_code, 400)
        self.assertEqual(self.client.post('/quiz/api/fav/toggle',
                                          json={'quizId': 999, 'index': 0}).status_code, 404)
        self.assertEqual(self.client.delete('/quiz/api/fav/999').status_code, 404)
        self.assertEqual(self.client.delete('/quiz/api/wrong/999').status_code, 404)

    def test_collections_survive_quiz_delete(self):
        quiz_data = self._create()
        rid = quiz_data['id']
        self.client.post('/quiz/api/quizzes/%d/submit' % rid, json={'answers': {'0': 'A'}})
        wrong = self.client.get('/quiz/api/wrong').json()['items'][0]
        self.client.post('/quiz/api/fav/toggle', json={'quizId': rid, 'index': 0})
        self.assertEqual(self.client.delete('/quiz/api/quizzes/%d' % rid).status_code, 200)

        favs = self.client.get('/quiz/api/fav').json()['items']
        self.assertEqual(len(favs), 1)
        self.assertEqual(favs[0]['stem'], wrong['stem'])
        self.assertEqual(len(self.client.get('/quiz/api/wrong').json()['items']), 1)

        # 原题已删，收藏切换仍能靠错题快照工作
        again = self.client.post('/quiz/api/fav/toggle',
                                 json={'quizId': rid, 'index': 0}).json()
        self.assertFalse(again['fav'])
        self.client.post('/quiz/api/fav/toggle', json={'quizId': rid, 'index': 0})
        self.assertEqual(len(self.client.get('/quiz/api/fav').json()['items']), 1)

    def test_wrong_entry_marks_fav(self):
        quiz_data = self._create()
        rid = quiz_data['id']
        self.client.post('/quiz/api/quizzes/%d/submit' % rid, json={'answers': {'0': 'A'}})
        self.client.post('/quiz/api/fav/toggle', json={'quizId': rid, 'index': 0})
        item = self.client.get('/quiz/api/wrong').json()['items'][0]
        self.assertTrue(item['fav'])

    def test_analysis_brief_empty(self):
        data = self.client.post('/quiz/api/analysis-brief', json={}).json()
        self.assertTrue(data['ok'])
        brief = data['brief']
        self.assertTrue(brief['empty'])
        self.assertEqual(brief['stats']['unique'], 0)
        self.assertEqual(brief['genre'], 'review')
        self.assertIn('数据口径', brief['digest'])
        self.assertTrue(brief['warnings'])

    def test_analysis_brief_aggregates_and_dedupes(self):
        rid = self._create()['id']
        # 第 0、1 题答错；第 0、2 题收藏。第 0 题既错又收藏。
        self.client.post('/quiz/api/quizzes/%d/submit' % rid,
                         json={'answers': {'0': 'A', '1': 'A'}})
        self.client.post('/quiz/api/fav/toggle', json={'quizId': rid, 'index': 0})
        self.client.post('/quiz/api/fav/toggle', json={'quizId': rid, 'index': 2})

        data = self.client.post('/quiz/api/analysis-brief', json={
            'sources': 'both', 'days': 0, 'keyword': '',
            'purpose': 'review',
        }).json()
        self.assertTrue(data['ok'])
        brief = data['brief']
        self.assertFalse(brief['empty'])
        stats = brief['stats']
        self.assertEqual(stats['unique'], 3)
        self.assertEqual(stats['wrong'], 2)
        self.assertEqual(stats['fav'], 2)
        self.assertEqual(stats['overlap'], 1)
        self.assertEqual(stats['quizCount'], 1)
        self.assertEqual(stats['quizzes'][0]['title'], '光合作用小测')
        self.assertTrue(any(item['key'] == 'single' for item in stats['typeCounts']))
        self.assertIn('数据口径', brief['digest'])
        self.assertIn('光合作用主要发生在', brief['digest'])
        self.assertIn('材料来源：叶绿体含有叶绿素', brief['digest'])
        self.assertLessEqual(brief['materialLen'], quiz.ANALYSIS_DIGEST_MAX)
        self.assertEqual(len(brief['samples']['wrong']), 2)
        self.assertEqual(len(brief['samples']['fav']), 1)
        self.assertIn('wrong', brief['samples']['wrong'][0]['sources'])
        self.assertTrue(brief['title'].startswith('《光合作用小测》'))

        only_wrong = self.client.post('/quiz/api/analysis-brief', json={
            'sources': 'wrong'}).json()['brief']
        self.assertEqual(only_wrong['stats']['unique'], 2)
        self.assertEqual(only_wrong['stats']['fav'], 0)
        only_fav = self.client.post('/quiz/api/analysis-brief', json={
            'sources': 'fav'}).json()['brief']
        self.assertEqual(only_fav['stats']['unique'], 2)
        self.assertEqual(only_fav['stats']['wrong'], 0)

        keyword = self.client.post('/quiz/api/analysis-brief', json={
            'sources': 'both', 'keyword': '气体'}).json()['brief']
        self.assertEqual(keyword['stats']['unique'], 1)
        self.assertIn('气体', keyword['digest'])
        missing = self.client.post('/quiz/api/analysis-brief', json={
            'sources': 'both', 'keyword': '不存在的关键词'}).json()['brief']
        self.assertTrue(missing['empty'])

    def test_analysis_brief_time_filter_and_validation(self):
        rid = self._create()['id']
        self.client.post('/quiz/api/quizzes/%d/submit' % rid,
                         json={'answers': {'0': 'A'}})
        self.client.post('/quiz/api/fav/toggle', json={'quizId': rid, 'index': 2})

        conn = storage.connect()
        conn.execute("UPDATE quiz_wrong SET updated_at='2020-01-01 00:00:00'")
        conn.execute("UPDATE quiz_fav SET created_at='2020-01-01 00:00:00'")
        conn.commit()
        conn.close()

        recent = self.client.post('/quiz/api/analysis-brief', json={
            'days': 30}).json()['brief']
        self.assertTrue(recent['empty'])
        everything = self.client.post('/quiz/api/analysis-brief', json={
            'days': 0}).json()['brief']
        self.assertEqual(everything['stats']['unique'], 2)

        bad = self.client.post('/quiz/api/analysis-brief', json={
            'sources': 'nope'})
        self.assertEqual(bad.status_code, 400)
        # 非法 purpose 退回复盘；超范围 days 夹到 365。
        fallback = self.client.post('/quiz/api/analysis-brief', json={
            'purpose': 'nope', 'days': 9999}).json()['brief']
        self.assertEqual(fallback['purpose'], 'review')
        self.assertEqual(fallback['days'], 365)

    def test_analysis_brief_cross_account(self):
        rid = self._create()['id']
        self.client.post('/quiz/api/quizzes/%d/submit' % rid,
                         json={'answers': {'0': 'A'}})
        self.user['name'] = 'u2'
        data = self.client.post('/quiz/api/analysis-brief', json={}).json()
        self.assertTrue(data['brief']['empty'])
        self.assertEqual(data['brief']['stats']['unique'], 0)
        self.assertNotIn('光合作用', json.dumps(data, ensure_ascii=False))

    def test_cross_account_isolation(self):
        quiz_data = self._create()
        rid = quiz_data['id']
        self.client.post('/quiz/api/quizzes/%d/submit' % rid,
                         json={'answers': {'0': 'A'}})
        self.client.post('/quiz/api/fav/toggle', json={'quizId': rid, 'index': 1})
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/quiz/api/quizzes').json()['items'], [])
        self.assertEqual(self.client.get('/quiz/api/quizzes/%d' % rid).status_code, 404)
        self.assertEqual(self.client.post(
            '/quiz/api/quizzes/%d/submit' % rid, json={'answers': {}}).status_code, 404)
        self.assertEqual(self.client.delete('/quiz/api/quizzes/%d' % rid).status_code, 404)
        self.assertEqual(self.client.get('/quiz/api/wrong').json()['items'], [])
        self.assertEqual(self.client.get('/quiz/api/fav').json()['items'], [])
        self.assertEqual(self.client.post(
            '/quiz/api/fav/toggle', json={'quizId': rid, 'index': 1}).status_code, 404)
        self.user['name'] = 'u1'
        self.assertEqual(self.client.get('/quiz/api/quizzes/%d' % rid).status_code, 200)
        self.assertEqual(len(self.client.get('/quiz/api/wrong').json()['items']), 1)
        self.assertEqual(len(self.client.get('/quiz/api/fav').json()['items']), 1)

    def test_history_and_delete(self):
        quiz_data = self._create()
        rid = quiz_data['id']
        self.client.post('/quiz/api/quizzes/%d/submit' % rid,
                         json={'answers': {'0': 'B'}})
        items = self.client.get('/quiz/api/quizzes').json()['items']
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['id'], rid)
        self.assertEqual(items[0]['count'], 5)
        self.assertEqual(items[0]['attempts'], 1)
        self.assertEqual(items[0]['lastScore']['total'], 5)

        self.assertEqual(self.client.delete('/quiz/api/quizzes/%d' % rid).status_code, 200)
        self.assertEqual(self.client.get('/quiz/api/quizzes').json()['items'], [])
        self.assertEqual(self.client.get('/quiz/api/quizzes/%d' % rid).status_code, 404)

    def test_history_pagination(self):
        ids = []
        for _ in range(3):
            quiz._LAST_GENERATE.clear()
            ids.append(self._create()['id'])

        data = self.client.get('/quiz/api/quizzes?page=1&pageSize=2').json()
        self.assertEqual(data['total'], 3)
        self.assertEqual(data['pages'], 2)
        self.assertEqual(data['page'], 1)
        self.assertEqual(data['pageSize'], 2)
        self.assertFalse(data['hasPrev'])
        self.assertTrue(data['hasNext'])
        self.assertEqual([item['id'] for item in data['items']], [ids[2], ids[1]])

        data = self.client.get('/quiz/api/quizzes?page=2&pageSize=2').json()
        self.assertEqual([item['id'] for item in data['items']], [ids[0]])
        self.assertTrue(data['hasPrev'])
        self.assertFalse(data['hasNext'])

        # 越界页会夹回最后一页；页大小有上限。
        data = self.client.get('/quiz/api/quizzes?page=99&pageSize=2').json()
        self.assertEqual(data['page'], 2)
        data = self.client.get('/quiz/api/quizzes?pageSize=999').json()
        self.assertEqual(data['pageSize'], quiz.HISTORY_PAGE_MAX)

    def test_detail_before_attempt_has_no_result(self):
        quiz_data = self._create()
        detail = self.client.get('/quiz/api/quizzes/%d' % quiz_data['id']).json()
        self.assertEqual(detail['attempts'], [])
        self.assertNotIn('lastResult', detail)


if __name__ == '__main__':
    unittest.main()
