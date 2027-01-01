# -*- coding: utf-8 -*-
# 个人地图：地点存储、地点 API、缓存和配额保护的测试。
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

from app import map_common  # noqa: E402
from app import map_places  # noqa: E402
from app import storage  # noqa: E402

_AMAP_KEYS = ('AMAP_WEB_KEY', 'AMAP_JS_KEY', 'AMAP_SECURITY_CODE',
              'MAP_POI_DAILY_CAP', 'MAP_QUOTA_GUARD')


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-map-')
        self.db = os.path.join(self.tmp, 'app.db')
        self.old_db = os.environ.get('TB_DB_PATH')
        self.old_env = {key: os.environ.get(key) for key in _AMAP_KEYS}
        os.environ['TB_DB_PATH'] = self.db
        for key in _AMAP_KEYS:
            os.environ.pop(key, None)
        storage._ready = False
        conn = storage.connect()
        conn.close()

    def tearDown(self):
        storage._ready = False
        if self.old_db is None:
            os.environ.pop('TB_DB_PATH', None)
        else:
            os.environ['TB_DB_PATH'] = self.old_db
        for key, value in self.old_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _geo(self, address='杭州市西湖区'):
        return {
            'name': address,
            'address': address,
            'lng': 120.15,
            'lat': 30.25,
            'city': '杭州市',
            'district': '西湖区',
            'adcode': '330106',
            'source': 'geocode',
        }

    def _regeo(self):
        return {
            'name': '浙江省杭州市西湖区北山街',
            'address': '浙江省杭州市西湖区北山街',
            'lng': 120.15,
            'lat': 30.25,
            'city': '杭州市',
            'district': '西湖区',
            'adcode': '330106',
            'source': 'regeo',
        }


class StorageTest(_EnvCase):
    def test_places_are_user_scoped(self):
        row = storage.map_place_add('u1', '家', 120.15, 30.25, category='home',
                                    tags=['常去'], note='北门')
        self.assertEqual(row['name'], '家')
        self.assertEqual(row['tags'], ['常去'])
        self.assertEqual(len(storage.map_place_list('u1')), 1)
        self.assertEqual(storage.map_place_list('u2'), [])
        self.assertIsNone(storage.map_place_get('u2', row['id']))
        self.assertEqual(storage.map_place_delete('u2', row['id']), 0)
        self.assertIsNone(storage.map_place_update('u2', row['id'], {'name': '改'}))
        self.assertEqual(storage.map_place_delete('u1', row['id']), 1)

    def test_cache_expires_and_quota_accumulates(self):
        storage.map_cache_put('k1', {'hello': 'world'})
        self.assertEqual(storage.map_cache_get('k1', 60), {'hello': 'world'})
        storage.map_cache_put('k2', {'old': True})
        conn = storage.connect()
        try:
            conn.execute('UPDATE map_cache SET fetched_at = fetched_at - 1000 WHERE cache_key = ?',
                         ('k2',))
            conn.commit()
        finally:
            conn.close()
        self.assertIsNone(storage.map_cache_get('k2', 10))

        day = '2026-11-07'
        self.assertEqual(storage.map_quota_get(day, 'poi'), 0)
        self.assertEqual(storage.map_quota_bump(day, 'poi'), 1)
        self.assertEqual(storage.map_quota_bump(day, 'poi', 2), 3)
        self.assertEqual(storage.map_quota_get(day, 'poi'), 3)


class ApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = 'u1'
        app = FastAPI()
        app.include_router(map_places.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user
            return await call_next(request)

        self.client = TestClient(app)

    def test_add_with_coordinates_then_update_and_delete(self):
        with patch.object(map_common, 'regeo', return_value=(self._regeo(), '')):
            resp = self.client.post('/trip/api/places', json={
                'name': '家', 'lng': 120.15, 'lat': 30.25,
                'category': 'home', 'tags': '常去，停车方便', 'note': '北门',
            })
        self.assertEqual(resp.status_code, 200)
        place = resp.json()['place']
        self.assertEqual(place['category_name'], '家')
        self.assertEqual(place['tags'], ['常去', '停车方便'])
        self.assertIn('北山街', place['address'])

        listed = self.client.get('/trip/api/places').json()
        self.assertEqual(len(listed['items']), 1)
        filtered = self.client.get('/trip/api/places?category=food').json()
        self.assertEqual(filtered['items'], [])
        searched = self.client.get('/trip/api/places?q=北门').json()
        self.assertEqual(len(searched['items']), 1)

        updated = self.client.patch('/trip/api/places/%s' % place['id'],
                                    json={'name': '家（北门）', 'note': '换到南门'})
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()['place']['name'], '家（北门）')

        deleted = self.client.delete('/trip/api/places/%s' % place['id'])
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get('/trip/api/places').json()['items'], [])

    def test_add_with_address_uses_geocode(self):
        with patch.object(map_common, 'geocode', return_value=(self._geo(), '')):
            resp = self.client.post('/trip/api/places', json={
                'address': '西湖', 'category': 'scenic',
            })
        self.assertEqual(resp.status_code, 200)
        place = resp.json()['place']
        self.assertEqual(place['name'], '杭州市西湖区')
        self.assertEqual(place['lng'], 120.15)

    def test_invalid_coordinates_are_rejected(self):
        resp = self.client.post('/trip/api/places', json={
            'name': '错坐标', 'lng': 200, 'lat': 30,
        })
        self.assertEqual(resp.status_code, 400)
        self.assertIn('坐标', resp.json()['message'])

    def test_search_returns_poi_candidates(self):
        items = [{
            'id': 'p1', 'name': '断桥残雪', 'address': '北山街',
            'lng': 120.15, 'lat': 30.26, 'city': '杭州市',
            'district': '西湖区', 'adcode': '330106', 'type': '风景名胜',
        }]
        with patch.object(map_common, 'poi_search', return_value=(items, '')):
            resp = self.client.get('/trip/api/places/search?q=断桥')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()['source'], 'poi')
        self.assertEqual(resp.json()['items'][0]['name'], '断桥残雪')

    def test_regeo_returns_place_and_rejects_bad_coordinates(self):
        with patch.object(map_common, 'regeo', return_value=(self._regeo(), '')) as regeo:
            resp = self.client.get('/trip/api/places/regeo?lng=120.15&lat=30.25')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()['place']['district'], '西湖区')
        regeo.assert_called_once_with(120.15, 30.25)

        bad = self.client.get('/trip/api/places/regeo?lng=200&lat=30')
        self.assertEqual(bad.status_code, 400)
        self.assertIn('坐标', bad.json()['message'])

        with patch.object(map_common, 'regeo', return_value=(None, '配额用完了')):
            failed = self.client.get('/trip/api/places/regeo?lng=120.15&lat=30.25')
        self.assertEqual(failed.status_code, 400)
        self.assertIn('配额', failed.json()['message'])

    def test_users_cannot_see_each_other(self):
        with patch.object(map_common, 'regeo', return_value=(self._regeo(), '')):
            self.client.post('/trip/api/places', json={
                'name': '家', 'lng': 120.15, 'lat': 30.25,
            })
        self.user = 'u2'
        self.assertEqual(self.client.get('/trip/api/places').json()['items'], [])

    def test_map_status_never_leaks_web_key(self):
        os.environ['AMAP_WEB_KEY'] = 'secret-web-key'
        os.environ['AMAP_JS_KEY'] = 'js-key'
        os.environ['AMAP_SECURITY_CODE'] = 'security-code'
        resp = self.client.get('/trip/api/map/status')
        self.assertEqual(resp.status_code, 200)
        text = resp.text
        self.assertNotIn('secret-web-key', text)
        self.assertTrue(resp.json()['map_ready'])


class _FakeResponse:
    status_code = 200

    def __init__(self, data):
        self._data = data

    def json(self):
        return self._data


class QuotaAndCacheTest(_EnvCase):
    def test_quota_cap_blocks_upstream_call(self):
        os.environ['AMAP_WEB_KEY'] = 'web-key'
        os.environ['MAP_POI_DAILY_CAP'] = '1'
        day = map_common._today()
        storage.map_quota_bump(day, 'poi', 1)
        with patch.object(map_common.requests, 'get') as get:
            data, err = map_common.amap('/v3/place/text', {'keywords': '西湖'},
                                        service='poi', ttl=86400)
        self.assertIsNone(data)
        self.assertIn('上限', err)
        self.assertFalse(get.called)

    def test_convert_gps_returns_amap_coordinates(self):
        os.environ['AMAP_WEB_KEY'] = 'web-key'
        storage.map_cache_clear()
        fake = _FakeResponse({
            'status': '1', 'info': 'OK',
            'locations': '120.153576,30.287459',
        })
        with patch.object(map_common.requests, 'get', return_value=fake) as get:
            coords, err = map_common.convert_gps(120.15, 30.28)
        self.assertEqual(err, '')
        self.assertEqual(coords, (120.153576, 30.287459))
        self.assertEqual(get.call_count, 1)
        self.assertEqual(
            map_common.service_for_path('/v3/assistant/coordinate/convert'), 'convert')
        self.assertIn('CONVERT', map_common._CAP_ENV['convert'])

    def test_cache_reuses_upstream_result(self):
        os.environ['AMAP_WEB_KEY'] = 'web-key'
        storage.map_cache_clear()
        fake = _FakeResponse({
            'status': '1', 'info': 'OK',
            'geocodes': [{'formatted_address': '杭州市西湖区', 'location': '120.15,30.25',
                          'city': '杭州市', 'district': '西湖区', 'adcode': '330106'}],
        })
        with patch.object(map_common.requests, 'get', return_value=fake) as get:
            first, err1 = map_common.amap('/v3/geocode/geo', {'address': '西湖'},
                                          service='geocode', ttl=86400)
            second, err2 = map_common.amap('/v3/geocode/geo', {'address': '西湖'},
                                           service='geocode', ttl=86400)
        self.assertEqual(err1, '')
        self.assertEqual(err2, '')
        self.assertEqual(first, second)
        self.assertEqual(get.call_count, 1)


if __name__ == '__main__':
    unittest.main()
