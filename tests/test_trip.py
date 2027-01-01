# -*- coding: utf-8 -*-
# 出行攻略的单元测试：请求白名单、候选校验、服务端排程、演示模式和保存接口。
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

from app import storage  # noqa: E402
from app import trip  # noqa: E402

_AMAP_KEYS = ('AMAP_WEB_KEY', 'AMAP_JS_KEY', 'AMAP_SECURITY_CODE')


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-trip-')
        self.db = os.path.join(self.tmp, 'app.db')
        self.old_db = os.environ.get('TB_DB_PATH')
        self.old_amap = {key: os.environ.get(key) for key in _AMAP_KEYS}
        os.environ['TB_DB_PATH'] = self.db
        for key in _AMAP_KEYS:
            os.environ.pop(key, None)
        storage._ready = False
        conn = storage.connect()
        conn.close()
        trip._CACHE.clear()

    def tearDown(self):
        trip._CACHE.clear()
        storage._ready = False
        if self.old_db is None:
            os.environ.pop('TB_DB_PATH', None)
        else:
            os.environ['TB_DB_PATH'] = self.old_db
        for key, value in self.old_amap.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


class NormalizeTest(_EnvCase):
    def test_only_whitelisted_options_survive(self):
        req = trip._normalize_request({
            'origin': ' 家里 ', 'destination': ' 西湖 ',
            'date': '2026-11-07', 'start_time': '08:30',
            'mode': 'teleport', 'duration': 'forever',
            'prefs': ['自然', '自然', '乱写', '人文', '美食', '亲子', '紧凑'],
        })
        self.assertEqual(req['origin'], '家里')
        self.assertEqual(req['destination'], '西湖')
        self.assertEqual(req['mode'], 'driving')
        self.assertEqual(req['duration'], 'full')
        self.assertEqual(req['prefs'], ['自然', '人文', '美食'])

    def test_missing_origin_is_rejected(self):
        self.assertIsNone(trip._normalize_request({
            'origin': '', 'destination': '西湖'}))
        self.assertIsNone(trip._normalize_request({
            'origin': '家里', 'destination': ''}))

    def test_location_coordinates_can_replace_origin_text(self):
        req = trip._normalize_request({
            'origin': '', 'destination': '西湖',
            'origin_lng': 120.1, 'origin_lat': 30.2})
        self.assertIsNotNone(req)
        self.assertEqual(req['origin_lng'], 120.1)
        self.assertEqual(req['origin_lat'], 30.2)
        self.assertEqual(req['origin_coordsys'], 'gcj02')

    def test_gps_source_is_marked_for_conversion(self):
        req = trip._normalize_request({
            'origin': '我的位置', 'destination': '西湖',
            'origin_lng': 120.1, 'origin_lat': 30.2,
            'origin_coordsys': 'gps'})
        self.assertEqual(req['origin_coordsys'], 'gps')
        req = trip._normalize_request({
            'origin': '我的位置', 'destination': '西湖',
            'origin_lng': 120.1, 'origin_lat': 30.2,
            'origin_coordsys': 'wgs84'})
        self.assertEqual(req['origin_coordsys'], 'gcj02')


class NormalizeAiTest(_EnvCase):
    def _poi(self, pid, kind='sight'):
        return {
            'id': pid, 'name': pid, 'kind': kind, 'tag': '景点',
            'type': '风景名胜', 'address': '', 'location': '120,30',
            'lng': 120, 'lat': 30, 'distance_m': 100, 'rating': '4.5', 'cost': '',
        }

    def test_hallucinated_ids_and_duplicates_are_dropped(self):
        sights = [self._poi('s1'), self._poi('s2'), self._poi('s3')]
        foods = [self._poi('f1', 'food')]
        data = {
            'items': [
                {'id': 's1', 'stay_min': 90, 'why': '看湖', 'tip': ''},
                {'id': 'made-up', 'stay_min': 60, 'why': '编的', 'tip': ''},
                {'id': 's1', 'stay_min': 30, 'why': '重复', 'tip': ''},
                {'id': 'f1', 'stay_min': 999, 'why': '吃饭', 'tip': ''},
            ],
            'alternatives': [
                {'id': 's2', 'why': '备选'},
                {'id': 's1', 'why': '已经选过'},
                {'id': 'fake', 'why': '编的'},
            ],
            'warnings': ['风大'],
        }
        picked, alts, warnings = trip._normalize_ai(data, sights, foods)
        self.assertEqual([p['poi']['id'] for p in picked], ['s1', 'f1'])
        self.assertEqual(picked[1]['stay_min'], trip._MAX_STAY)
        self.assertEqual([a['poi']['id'] for a in alts], ['s2'])
        self.assertEqual(warnings, ['风大'])


class ScheduleTest(_EnvCase):
    def _poi(self, pid, lng, lat):
        return {
            'id': pid, 'name': pid, 'kind': 'sight', 'tag': '景点',
            'type': '风景名胜', 'address': '', 'location': '%s,%s' % (lng, lat),
            'lng': lng, 'lat': lat, 'distance_m': 100, 'rating': '4.5', 'cost': '',
        }

    def test_times_are_recomputed_by_server(self):
        req = {
            'origin': 'a', 'destination': 'b', 'date': '2026-11-07',
            'start_time': '08:30', 'mode': 'driving', 'duration': 'half',
            'prefs': [], 'origin_lng': None, 'origin_lat': None,
        }
        dest = {'name': '目的地', 'lng': 120.15, 'lat': 30.25}
        route = {'duration_min': 30, 'summary': '驾车', 'estimated': False}
        picked = [
            {'poi': self._poi('p1', 120.151, 30.251), 'stay_min': 60,
             'why': '一', 'tip': ''},
            {'poi': self._poi('p2', 120.16, 30.26), 'stay_min': 60,
             'why': '二', 'tip': ''},
        ]
        items, skipped = trip._build_schedule(picked, req, dest, route)
        self.assertEqual(len(items), 2)
        self.assertEqual(skipped, [])
        expected_start = trip._fmt_min(
            8 * 60 + 30 + route['duration_min'] + 10 + items[0]['travel_min'])
        self.assertEqual(items[0]['start'], expected_start)
        self.assertEqual(items[0]['end'], trip._fmt_min(
            8 * 60 + 30 + route['duration_min'] + 10 +
            items[0]['travel_min'] + items[0]['stay_min']))
        self.assertGreater(items[1]['travel_min'], 0)
        self.assertEqual(items[1]['from_prev'], 'p1')

    def test_items_over_budget_are_skipped_not_forced(self):
        req = {
            'origin': 'a', 'destination': 'b', 'date': '2026-11-07',
            'start_time': '11:30', 'mode': 'walking', 'duration': 'half',
            'prefs': [], 'origin_lng': None, 'origin_lat': None,
        }
        dest = {'name': '目的地', 'lng': 120.15, 'lat': 30.25}
        route = {'duration_min': 20, 'summary': '步行', 'estimated': False}
        picked = [
            {'poi': self._poi('p1', 120.151, 30.251), 'stay_min': 180,
             'why': '', 'tip': ''},
            {'poi': self._poi('p2', 120.16, 30.26), 'stay_min': 180,
             'why': '', 'tip': ''},
        ]
        items, skipped = trip._build_schedule(picked, req, dest, route)
        self.assertEqual(len(items), 1)
        self.assertEqual(len(skipped), 1)


class PolylineTest(_EnvCase):
    def test_collect_polyline_dedupes_and_skips_invalid_points(self):
        steps = [
            {'polyline': '120.15,30.25;120.151,30.251'},
            {'polyline': '120.151,30.251;bad;200,30;120.152,30.252'},
        ]
        points = trip._collect_polyline(steps)
        self.assertEqual(points, [
            [120.15, 30.25], [120.151, 30.251], [120.152, 30.252],
        ])

    def test_limit_polyline_keeps_last_point(self):
        points = [[float(i), 30.0] for i in range(10001)]
        limited = trip._limit_polyline(points)
        self.assertLessEqual(len(limited), trip._MAX_POLYLINE_POINTS + 1)
        self.assertEqual(limited[-1], points[-1])

    def test_route_extracts_polyline_from_steps(self):
        fake = {
            'route': {'paths': [{
                'distance': '2000',
                'duration': '900',
                'steps': [
                    {'instruction': '向东走', 'distance': '1200',
                     'polyline': '120.150000,30.250000;120.151000,30.251000'},
                    {'instruction': '向北走', 'distance': '800',
                     'polyline': '120.151000,30.251000;120.152000,30.252000'},
                ],
            }]},
        }
        origin = {
            'lng': 120.15, 'lat': 30.25,
            'location': '120.150000,30.250000',
        }
        dest = {
            'lng': 120.152, 'lat': 30.252,
            'location': '120.152000,30.252000',
        }
        with patch.object(trip, '_amap', return_value=(fake, '')):
            route, err = trip._route('walking', origin, dest)
        self.assertEqual(err, '')
        self.assertFalse(route['estimated'])
        self.assertEqual(route['distance_text'], '2.0 公里')
        self.assertEqual(route['duration_min'], 15)
        self.assertEqual(route['steps'][0]['text'], '向东走')
        self.assertEqual(route['polyline'], [
            [120.15, 30.25], [120.151, 30.251], [120.152, 30.252],
        ])


class DemoPlanTest(_EnvCase):
    def test_demo_plan_is_marked_and_usable(self):
        plan, err = trip._generate({
            'origin': '家里', 'destination': '西湖', 'date': '2026-11-07',
            'start_time': '08:30', 'mode': 'driving', 'duration': 'half',
            'prefs': ['自然'],
        })
        self.assertEqual(err, '')
        self.assertTrue(plan['demo'])
        self.assertGreaterEqual(len(plan['items']), 2)
        self.assertTrue(plan['summary'].startswith('演示行程'))
        self.assertIn('AMAP_WEB_KEY', plan['warnings'][0])

    def test_too_late_start_is_rejected(self):
        plan, err = trip._generate({
            'origin': '家里', 'destination': '西湖', 'date': '2026-11-07',
            'start_time': '22:30', 'mode': 'driving', 'duration': 'full',
        })
        self.assertIsNone(plan)
        self.assertIn('跨到第二天', err)


class ApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        app = FastAPI()
        app.include_router(trip.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = 'u1'
            return await call_next(request)

        self.client = TestClient(app)

    def test_status_never_leaks_web_service_key(self):
        os.environ['AMAP_WEB_KEY'] = 'secret-web-key'
        os.environ['AMAP_JS_KEY'] = 'js-key'
        os.environ['AMAP_SECURITY_CODE'] = 'security-code'
        data = self.client.get('/trip/api/status').json()
        self.assertTrue(data['amap_ready'])
        self.assertTrue(data['map_ready'])
        self.assertEqual(data['js_key'], 'js-key')
        self.assertNotIn('secret-web-key', str(data))

    def test_demo_plan_save_list_get_delete(self):
        resp = self.client.post('/trip/api/plan', json={
            'origin': '家里', 'destination': '西湖', 'date': '2026-11-07',
            'start_time': '08:30', 'mode': 'driving', 'duration': 'half',
            'prefs': ['自然'],
        })
        self.assertEqual(resp.status_code, 200)
        plan = resp.json()['plan']
        self.assertTrue(plan['demo'])

        saved = self.client.post('/trip/api/plans', json={'plan': plan})
        self.assertEqual(saved.status_code, 200)
        rid = saved.json()['id']

        listed = self.client.get('/trip/api/plans').json()
        self.assertEqual(len(listed['items']), 1)
        self.assertEqual(listed['items'][0]['id'], rid)
        self.assertIn('西湖', listed['items'][0]['title'])

        one = self.client.get('/trip/api/plans/%s' % rid).json()
        self.assertEqual(one['id'], rid)
        self.assertTrue(one['plan']['demo'])
        self.assertEqual(one['request']['destination'], '西湖')

        deleted = self.client.delete('/trip/api/plans/%s' % rid)
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get('/trip/api/plans').json()['items'], [])

    def test_plan_rejects_missing_destination(self):
        resp = self.client.post('/trip/api/plan', json={'origin': '家里'})
        self.assertEqual(resp.status_code, 400)
        self.assertFalse(resp.json()['ok'])

    def test_route_endpoint_returns_route_and_passes_gcj02_points(self):
        route = {
            'mode': 'walking', 'label': '步行', 'distance_m': 1500,
            'distance_text': '1.5 公里', 'duration_min': 20, 'summary': '步行',
            'steps': [], 'polyline': [[120.15, 30.25], [120.16, 30.26]],
            'estimated': False, 'cost': '',
        }
        with patch.object(trip, '_route', return_value=(route, '')) as planner:
            resp = self.client.post('/trip/api/route', json={
                'mode': 'walking',
                'origin': {'lng': 120.15, 'lat': 30.25, 'name': '起点'},
                'destination': {'lng': 120.16, 'lat': 30.26, 'name': '终点'},
            })
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()['route']['polyline'][-1], [120.16, 30.26])
        args = planner.call_args[0]
        self.assertEqual(args[0], 'walking')
        self.assertEqual(args[1]['location'], '120.150000,30.250000')
        self.assertEqual(args[2]['location'], '120.160000,30.260000')

    def test_route_endpoint_rejects_bad_input(self):
        origin = {'lng': 120.15, 'lat': 30.25}
        dest = {'lng': 120.16, 'lat': 30.26}
        with patch.object(trip, '_route', return_value=({}, '')) as planner:
            invalid_mode = self.client.post('/trip/api/route', json={
                'mode': 'teleport', 'origin': origin, 'destination': dest,
            })
            missing = self.client.post('/trip/api/route', json={
                'mode': 'driving', 'origin': origin,
            })
            same = self.client.post('/trip/api/route', json={
                'mode': 'driving', 'origin': origin, 'destination': dict(origin),
            })
        self.assertEqual(invalid_mode.status_code, 400)
        self.assertIn('出行方式', invalid_mode.json()['message'])
        self.assertEqual(missing.status_code, 400)
        self.assertIn('坐标', missing.json()['message'])
        self.assertEqual(same.status_code, 400)
        self.assertIn('同一个位置', same.json()['message'])
        self.assertFalse(planner.called)

    def test_route_endpoint_surfaces_planner_error(self):
        with patch.object(trip, '_route', return_value=(None, '高德暂时不可用')):
            resp = self.client.post('/trip/api/route', json={
                'mode': 'driving',
                'origin': {'lng': 120.15, 'lat': 30.25},
                'destination': {'lng': 120.16, 'lat': 30.26},
            })
        self.assertEqual(resp.status_code, 400)
        self.assertIn('高德暂时不可用', resp.json()['message'])


if __name__ == '__main__':
    unittest.main()
