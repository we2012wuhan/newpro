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


if __name__ == '__main__':
    unittest.main()
