# -*- coding: utf-8 -*-
"""3D 小实验室：v2 文档校验和保存接口的回归测试。"""
import math
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import parametric_3d  # noqa: E402
from app import storage  # noqa: E402


def line_segments(count):
    return [{'type': 'line'} for _ in range(count)]


def template_body():
    return {
        'id': 'body-1',
        'kind': 'template',
        'color': '#112233',
        'template': 'stand',
        'params': {
            'width': 90, 'depth': 110, 'height': 105,
            'angle': 16, 'lip': 14, 'cable': 28, 'thickness': 3,
        },
    }


def sketch_body():
    return {
        'id': 'body-1',
        'kind': 'sketch',
        'color': '#ABCDEF',
        'extrusion': 6,
        'sketch': {
            'outlines': [
                {
                    'id': 'o1',
                    'role': 'outer',
                    'closed': True,
                    'vertices': [[-20, -20], [20, -20], [20, 20], [-20, 20]],
                    'segments': line_segments(3) + [{
                        'type': 'arc', 'cx': 20, 'cy': 0, 'r': 20,
                        'clockwise': False,
                    }],
                },
                {
                    'id': 'h1',
                    'role': 'hole',
                    'closed': True,
                    'vertices': [[-5, -5], [5, -5], [5, 5], [-5, 5]],
                },
            ],
            'circles': [{'id': 'c1', 'x': 0, 'y': 10, 'r': 3}],
        },
    }


def v2_payload(body):
    return {'version': 2, 'name': '测试作品', 'bodies': [body]}


def v1_tray_payload():
    return {
        'name': '旧收纳盒',
        'model': 'tray',
        'params': {
            'width': 180, 'depth': 130, 'height': 70,
            'wall': 2.4, 'cols': 2, 'rows': 1,
        },
        'color': '#123456',
    }


class CleanDesignTests(unittest.TestCase):
    def test_v2_template_design(self):
        data, title = parametric_3d._clean_design(v2_payload(template_body()))
        self.assertEqual(title, '测试作品')
        self.assertEqual(data['version'], 2)
        body = data['bodies'][0]
        self.assertEqual(body['kind'], 'template')
        self.assertEqual(body['template'], 'stand')
        self.assertEqual(body['color'], '#112233')
        self.assertEqual(body['params']['width'], 90)

    def test_v2_sketch_design(self):
        data, title = parametric_3d._clean_design(v2_payload(sketch_body()))
        self.assertIsNotNone(data, title)
        body = data['bodies'][0]
        self.assertEqual(body['kind'], 'sketch')
        self.assertEqual(body['extrusion'], 6)
        self.assertEqual(body['color'], '#abcdef')

        outlines = body['sketch']['outlines']
        self.assertEqual(len(outlines), 2)
        self.assertTrue(outlines[0]['closed'])
        self.assertEqual(len(outlines[0]['segments']), 4)
        arc = outlines[0]['segments'][3]
        self.assertEqual(arc['type'], 'arc')
        self.assertEqual([arc['cx'], arc['cy'], arc['r']], [20, 0, 20])
        self.assertEqual([item['type'] for item in outlines[1]['segments']],
                         ['line'] * 4)
        self.assertEqual(body['sketch']['circles'][0]['r'], 3)

    def test_v1_payload_still_supported(self):
        data, title = parametric_3d._clean_design(v1_tray_payload())
        self.assertEqual(title, '旧收纳盒')
        self.assertNotIn('version', data)
        self.assertEqual(data['model'], 'tray')
        self.assertEqual(data['color'], '#123456')
        self.assertEqual(data['params']['cols'], 2)

    def test_rejects_sketch_without_closed_outer(self):
        body = sketch_body()
        body['sketch']['outlines'][0]['closed'] = False
        data, error = parametric_3d._clean_design(v2_payload(body))
        self.assertIsNone(data)
        self.assertIn('闭合外轮廓', error)

    def test_rejects_too_many_outlines(self):
        body = sketch_body()
        body['sketch']['outlines'] *= 11  # 22 个
        data, error = parametric_3d._clean_design(v2_payload(body))
        self.assertIsNone(data)
        self.assertIn('轮廓最多', error)

    def test_rejects_too_many_vertices(self):
        body = sketch_body()
        body['sketch']['outlines'][0]['vertices'] = [[i, 0] for i in range(401)]
        data, error = parametric_3d._clean_design(v2_payload(body))
        self.assertIsNone(data)
        self.assertIn('最多 400', error)

    def test_clamps_extrusion_arc_and_colors(self):
        body = sketch_body()
        body['extrusion'] = 100
        body['color'] = '红色'
        body['sketch']['outlines'][0]['segments'][0] = {
            'type': 'arc', 'cx': 99999, 'cy': -99999, 'r': 0.0001,
        }
        body['sketch']['outlines'][0]['vertices'][0] = [99999, -99999]
        data, title = parametric_3d._clean_design(v2_payload(body))
        self.assertIsNotNone(data, title)
        body = data['bodies'][0]
        self.assertEqual(body['extrusion'], 40)
        self.assertEqual(body['color'], parametric_3d.DEFAULT_COLOR)
        outline = body['sketch']['outlines'][0]
        self.assertEqual(outline['vertices'][0], [500, -500])
        arc = outline['segments'][0]
        self.assertEqual([arc['cx'], arc['cy'], arc['r']], [2000, -2000, 0.01])

    def test_rejects_arc_without_numeric_center(self):
        body = sketch_body()
        body['sketch']['outlines'][0]['segments'][0] = {'type': 'arc', 'cy': 0, 'r': 1}
        data, error = parametric_3d._clean_design(v2_payload(body))
        self.assertIsNone(data)
        self.assertIn('圆弧圆心 X', error)

    def test_rejects_non_finite_coordinates(self):
        body = sketch_body()
        body['sketch']['outlines'][0]['vertices'][0] = [math.nan, 0]
        data, error = parametric_3d._clean_design(v2_payload(body))
        self.assertIsNone(data)
        self.assertIn('有限数字', error)

    def test_rejects_unknown_body_kind(self):
        body = template_body()
        body['kind'] = 'mesh'
        data, error = parametric_3d._clean_design(v2_payload(body))
        self.assertIsNone(data)
        self.assertIn('不支持的模型类型', error)

    def test_rejects_body_count_out_of_range(self):
        payload = {'version': 2, 'bodies': [template_body() for _ in range(7)]}
        data, error = parametric_3d._clean_design(payload)
        self.assertIsNone(data)
        self.assertIn('1 到 6', error)

    def test_duplicate_ids_are_made_unique(self):
        body = sketch_body()
        body['sketch']['outlines'][0]['id'] = 'same'
        body['sketch']['outlines'][1]['id'] = 'same'
        body['sketch']['circles'][0]['id'] = 'same'
        data, title = parametric_3d._clean_design(v2_payload(body))
        self.assertIsNotNone(data, title)
        sketch = data['bodies'][0]['sketch']
        ids = [item['id'] for item in sketch['outlines'] + sketch['circles']]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(data['bodies'][0]['id'], 'body-1')


class ThreeDLabEndpointTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app = FastAPI()
        app.include_router(parametric_3d.router)
        cls.client = TestClient(app)

    def test_page_served(self):
        response = self.client.get('/3d-lab')
        self.assertEqual(response.status_code, 200)
        self.assertIn('sketchCanvas', response.text)
        self.assertIn('data-template="ai"', response.text)
        self.assertIn('AI 生模型', response.text)

    def test_ai_import_assets_exist(self):
        base = Path(__file__).resolve().parent.parent / 'static' / '3d'
        for relative in (
            'core/import.js',
            'vendor/addons/loaders/GLTFLoader.js',
            'vendor/addons/loaders/STLLoader.js',
            'vendor/addons/utils/BufferGeometryUtils.js',
            'vendor/addons/utils/SkeletonUtils.js',
        ):
            self.assertTrue((base / relative).is_file(), relative)

    def test_payload_too_large_returns_413(self):
        response = self.client.post(
            '/3d-lab/api/designs',
            content=b'x' * (parametric_3d.MAX_PAYLOAD_BYTES + 1),
            headers={'Content-Type': 'application/json'},
        )
        self.assertEqual(response.status_code, 413)
        self.assertFalse(response.json()['ok'])

    def test_invalid_v2_returns_400(self):
        response = self.client.post(
            '/3d-lab/api/designs', json={'version': 2, 'bodies': []})
        self.assertEqual(response.status_code, 400)
        self.assertFalse(response.json()['ok'])

    def test_valid_v2_is_saved(self):
        row = {'id': 7, 'title': '测试作品', 'payload': {}, 'created_at': 'now'}
        with mock.patch.object(
            parametric_3d.storage, 'add_record', return_value=row
        ) as add:
            response = self.client.post(
                '/3d-lab/api/designs', json=v2_payload(template_body()))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['item']['id'], 7)
        add.assert_called_once()
        args = add.call_args.args
        self.assertEqual(args[0], '3d-lab')
        self.assertEqual(args[2], '测试作品')
        self.assertEqual(args[3]['version'], 2)
        self.assertEqual(args[3]['bodies'][0]['kind'], 'template')

    def test_v1_payload_is_saved(self):
        row = {'id': 8, 'title': '旧收纳盒', 'payload': {}, 'created_at': 'now'}
        with mock.patch.object(
            parametric_3d.storage, 'add_record', return_value=row
        ) as add:
            response = self.client.post(
                '/3d-lab/api/designs', json=v1_tray_payload())
        self.assertEqual(response.status_code, 200)
        data = add.call_args.args[3]
        self.assertEqual(data['model'], 'tray')
        self.assertEqual(data['params']['width'], 180)

    def test_storage_unavailable_returns_503(self):
        with mock.patch.object(
            parametric_3d.storage, 'add_record',
            side_effect=storage.StorageUnavailable('数据库只读'),
        ):
            response = self.client.post(
                '/3d-lab/api/designs', json=v2_payload(sketch_body()))
        self.assertEqual(response.status_code, 503)
        self.assertIn('数据库只读', response.json()['message'])

    def test_list_designs(self):
        with mock.patch.object(
            parametric_3d.storage, 'list_records', return_value=[]
        ) as listing:
            response = self.client.get('/3d-lab/api/designs')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['items'], [])
        listing.assert_called_once()
        self.assertEqual(listing.call_args.args[0], '3d-lab')


if __name__ == '__main__':
    unittest.main()
