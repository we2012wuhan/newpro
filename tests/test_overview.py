# -*- coding: utf-8 -*-
# 记录总览：单条记录转成卡片时的容错。
# 历史数据里旧工具的 payload 形状不统一，这里用真实出现过的 ai-chart 形状锁住回归。
import os
import sys
import unittest

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import overview  # noqa: E402


class AiChartItemTest(unittest.TestCase):
    def setUp(self):
        self.row = {
            'id': 1,
            'tool': 'ai-chart',
            'title': '2025年国庆假期国内主要航线机票价格变化（估算）',
            'created_at': '2026-10-01 16:48:58',
            'payload': {
                'prompt': '2025年国庆机票的价格变化分析',
                'data': {
                    'title': '2025年国庆假期国内主要航线机票价格变化（估算）',
                    'columns': [
                        {'key': 'date', 'label': '日期'},
                        {'key': 'avg_price', 'label': '国内航线平均票价'},
                    ],
                    'rows': [
                        {'date': '9月28日', 'avg_price': 920},
                        {'date': '9月29日', 'avg_price': 1080},
                    ],
                },
            },
        }

    def test_detail_does_not_reference_undefined_spec(self):
        detail = overview._detail('ai-chart', self.row['payload'])
        self.assertIn('提示词：2025年国庆机票的价格变化分析', detail)
        self.assertIn('图表标题：2025年国庆假期国内主要航线机票价格变化（估算）', detail)
        self.assertIn('数据行数：2', detail)

    def test_item_survives_ai_chart_history(self):
        item = overview._item(self.row)
        self.assertIsNotNone(item)
        self.assertEqual(item['tool'], 'ai-chart')
        self.assertEqual(item['name'], 'AI 生成图表')
        self.assertIn('数据行数：2', '\n'.join(item['detail']))


class WebSearchModeItemTest(unittest.TestCase):
    def _row(self, tool, payload):
        return {'id': 7, 'tool': tool, 'title': '查一下最近的 AI 新闻',
                'created_at': '2027-01-02 10:00:00', 'payload': payload}

    def test_chat_and_work_are_distinguished(self):
        chat = overview._item(self._row('web-search', {
            'query': '查一下最近的 AI 新闻', 'mode': 'deep',
            'knowledge_label': '综合网络', 'sources': [{}, {}],
        }))
        work = overview._item(self._row('web-search-work', {
            'kind': 'work', 'mode': 'work', 'query': '查一下最近的 AI 新闻',
            'status': 'done', 'answer': '一份成果。',
            'sources': [{'url': 'https://example.com/1'}],
            'steps': [
                {'name': 'web_search', 'label': '联网搜索', 'status': 'ok', 'summary': '找到 1 条网页来源'},
                {'name': 'search_notes', 'label': '搜索笔记', 'status': 'ok', 'summary': '找到 2 条笔记'},
            ],
        }))
        self.assertIsNotNone(chat)
        self.assertIsNotNone(work)
        self.assertEqual(chat['name'], '联网搜索 · 聊天模式')
        self.assertEqual(work['name'], '联网搜索 · 工作模式')
        self.assertTrue(chat['deep'])
        self.assertFalse(work['deep'])
        self.assertEqual(chat['status'], '2 个来源')
        self.assertEqual(work['status'], '已完成 · 2 步 · 1 个来源')
        self.assertEqual(work['excerpt'], '查一下最近的 AI 新闻')
        work_detail = '\n'.join(work['detail'])
        self.assertIn('模式：工作模式', work_detail)
        self.assertIn('状态：已完成', work_detail)
        self.assertIn('执行步骤：联网搜索：找到 1 条网页来源 / 搜索笔记：找到 2 条笔记', work_detail)
        self.assertIn('回答：一份成果。', work_detail)
        chat_detail = '\n'.join(chat['detail'])
        self.assertIn('模式：聊天模式 · 深度', chat_detail)

    def test_work_status_variants(self):
        for status, label in (('error', '出错'), ('stopped', '已停止')):
            item = overview._item(self._row('web-search-work', {
                'query': '任务', 'status': status, 'sources': [], 'steps': [],
            }))
            self.assertIsNotNone(item)
            self.assertEqual(item['status'], label + ' · 0 个来源')


if __name__ == '__main__':
    unittest.main()
