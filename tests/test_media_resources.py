# -*- coding: utf-8 -*-
# 影音库资源搜索 / 转存测试：分享解析、路径边界、SQLite 记录、接口和 OpenList 转存状态机。
# 所有 OpenList / 阿里云盘请求都 mock 掉，不联网、不创建真实挂载。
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

from app import media_library as media  # noqa: E402
from app import storage  # noqa: E402

_KEYS = ('TB_DB_PATH', 'ALIST_URL', 'ALIST_USERNAME', 'ALIST_PASSWORD', 'ALIST_ROOT',
         'ALIST_SHARE_REFRESH_TOKEN', 'ALIST_RESOURCE_DIR')

_STORAGES = [{
    'id': 1,
    'mount_path': '/阿里云盘',
    'driver': 'Aliyundrive',
    'addition': '{}',
    'remark': '',
    'disabled': False,
    'status': 'work',
}]
_SHARE_STORAGES = [{
    'id': 2,
    'mount_path': '/别人的分享',
    'driver': 'AliyundriveShare',
    'addition': '{}',
    'remark': '',
    'disabled': False,
    'status': 'work',
}]


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-media-res-')
        self.old = {key: os.environ.get(key) for key in _KEYS}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        os.environ['ALIST_URL'] = 'http://127.0.0.1:5244'
        os.environ['ALIST_USERNAME'] = 'admin'
        os.environ['ALIST_PASSWORD'] = 'secret'
        os.environ['ALIST_ROOT'] = '/'
        for key in ('ALIST_SHARE_REFRESH_TOKEN', 'ALIST_RESOURCE_DIR'):
            os.environ.pop(key, None)
        storage._ready = False
        storage.connect().close()
        media._clear_token()
        media._clear_cache()
        media._invalidate_storages()
        media._WORKER_STARTED = False

    def tearDown(self):
        storage._ready = False
        media._clear_token()
        media._clear_cache()
        media._invalidate_storages()
        media._WORKER_STARTED = False
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


class ParseShareTest(_EnvCase):
    def test_standard_link(self):
        share_id, pwd, folder = media._parse_share('https://www.alipan.com/s/AbC123xyz')
        self.assertEqual(share_id, 'AbC123xyz')
        self.assertEqual(pwd, '')
        self.assertEqual(folder, '')

    def test_aliyundrive_folder_link(self):
        share_id, pwd, folder = media._parse_share(
            'https://www.aliyundrive.com/s/Share01/folder/folder_123')
        self.assertEqual(share_id, 'Share01')
        self.assertEqual(folder, 'folder_123')
        self.assertEqual(pwd, '')

    def test_password_in_query_and_text(self):
        self.assertEqual(
            media._parse_share('https://www.alipan.com/s/AbC123?pwd=ab12')[1], 'ab12')
        self.assertEqual(
            media._parse_share('链接 https://www.alipan.com/s/AbC123 提取码: zz99')[1], 'zz99')
        self.assertEqual(
            media._parse_share('https://www.alipan.com/s/AbC123', pwd='qwer')[1], 'qwer')

    def test_invalid_link_rejected(self):
        with self.assertRaises(media.MediaError):
            media._parse_share('https://example.com/s/abc')
        with self.assertRaises(media.MediaError):
            media._parse_share('不是链接')


class ResourceDestTest(_EnvCase):
    def test_default_dest(self):
        with patch.object(media, '_admin_storages', return_value=_STORAGES):
            self.assertEqual(media._resource_dest(''), '/资源搜索')
            self.assertEqual(media._resource_dest('/阿里云盘/电影'), '/阿里云盘/电影')

    def test_outside_root_rejected(self):
        os.environ['ALIST_ROOT'] = '/影音'
        with patch.object(media, '_admin_storages', return_value=_STORAGES):
            with self.assertRaises(media.MediaError):
                media._resource_dest('/别的地方')
            self.assertEqual(media._resource_dest(''), '/影音/资源搜索')

    def test_readonly_share_mount_rejected(self):
        with patch.object(media, '_admin_storages', return_value=_SHARE_STORAGES):
            with self.assertRaises(media.MediaError):
                media._resource_dest('/别人的分享/电影')

    def test_configured_default_dir(self):
        os.environ['ALIST_RESOURCE_DIR'] = '/阿里云盘/资源'
        with patch.object(media, '_admin_storages', return_value=_STORAGES):
            self.assertEqual(media._resource_dest(''), '/阿里云盘/资源')


class StorageTest(_EnvCase):
    def _add(self, **kwargs):
        body = {
            'user': 'u1', 'share_url': 'https://www.alipan.com/s/AbC',
            'share_id': 'AbC', 'share_pwd': 'pw', 'folder_id': '',
            'title': '测试资源', 'dest': '/资源搜索',
        }
        body.update(kwargs)
        return storage.media_resource_save_add(**body)

    def test_add_get_and_json_fields(self):
        row = self._add()
        self.assertEqual(row['status'], 'pending')
        self.assertEqual(row['task_ids'], [])
        got = storage.media_resource_save_get(row['id'], 'u1')
        self.assertEqual(got['share_id'], 'AbC')
        self.assertIsNone(storage.media_resource_save_get(row['id'], 'u2'))

    def test_update_claim_and_delete(self):
        row = self._add()
        updated = storage.media_resource_save_update(
            row['id'], task_ids=['t1', 't2'], progress=33, stage='正在转存')
        self.assertEqual(updated['task_ids'], ['t1', 't2'])
        self.assertEqual(updated['progress'], 33)
        self.assertTrue(storage.media_resource_save_claim(row['id']))
        self.assertFalse(storage.media_resource_save_claim(row['id']))
        self.assertEqual(storage.media_resource_save_get(row['id'])['status'], 'submitting')
        self.assertEqual(storage.media_resource_save_active_count('u1'), 1)
        self.assertTrue(storage.media_resource_save_delete(row['id'], 'u2') is False)
        self.assertTrue(storage.media_resource_save_delete(row['id'], 'u1'))
        self.assertIsNone(storage.media_resource_save_get(row['id']))

    def test_find_active_and_cleanup_rows(self):
        row = self._add()
        found = storage.media_resource_save_find_active('u1', 'AbC', '/资源搜索')
        self.assertEqual(found['id'], row['id'])
        storage.media_resource_save_update(row['id'], storage_id=9, status='done')
        rows = storage.media_resource_save_cleanup_rows()
        self.assertEqual([item['id'] for item in rows], [row['id']])
        storage.media_resource_save_update(row['id'], storage_id=0)
        self.assertEqual(storage.media_resource_save_cleanup_rows(), [])

    def test_unknown_update_field_rejected(self):
        row = self._add()
        with self.assertRaises(ValueError):
            storage.media_resource_save_update(row['id'], share_id='hack')


class StartSaveTest(_EnvCase):
    def _row(self, **kwargs):
        body = {
            'user': 'u1', 'share_url': 'https://www.alipan.com/s/AbC',
            'share_id': 'AbC', 'share_pwd': 'pw', 'folder_id': '',
            'title': '测试资源', 'dest': '/资源搜索',
        }
        body.update(kwargs)
        return storage.media_resource_save_add(**body)

    def _patches(self, copy_data, entries=None):
        entries = entries or [
            {'name': '电影', 'is_dir': True},
            {'name': '说明.txt', 'is_dir': False},
        ]
        return [
            patch.object(media, '_share_token_info', return_value=('tok', 'env', '')),
            patch.object(media, '_remove_temp_mount', return_value=None),
            patch.object(media, '_storage_create', return_value=77),
            patch.object(media, '_list_dir', return_value=entries),
            patch.object(media, '_resource_dest', return_value='/资源搜索'),
            patch.object(media, '_ensure_dir', return_value=None),
            patch.object(media, '_request', return_value=copy_data),
        ]

    def test_creates_temp_mount_and_copy_tasks(self):
        row = self._row()
        patches = self._patches({'tasks': [{'id': 'task-1'}, {'id': 'task-2'}]})
        for item in patches:
            item.start()
            self.addCleanup(item.stop)
        media._start_save(row)
        fresh = storage.media_resource_save_get(row['id'])
        self.assertEqual(fresh['status'], 'copying')
        self.assertEqual(fresh['storage_id'], 77)
        self.assertEqual(fresh['mount_path'], '/_tb_res_%d' % row['id'])
        self.assertEqual(fresh['task_ids'], ['task-1', 'task-2'])
        self.assertEqual(fresh['names'], ['电影', '说明.txt'])

    def test_all_existing_files_finishes_with_note(self):
        row = self._row()
        patches = self._patches({'message': 'Copy operations completed immediately'})
        for item in patches:
            item.start()
            self.addCleanup(item.stop)
        media._start_save(row)
        fresh = storage.media_resource_save_get(row['id'])
        self.assertEqual(fresh['status'], 'done')
        self.assertEqual(fresh['progress'], 100)
        self.assertIn('同名', fresh['error'])

    def test_missing_token_fails(self):
        row = self._row()
        with patch.object(media, '_share_token_info', return_value=('', '', 'not configured')):
            with self.assertRaises(media.MediaError):
                media._start_save(row)
        self.assertEqual(storage.media_resource_save_get(row['id'])['status'], 'pending')


class PollSaveTest(_EnvCase):
    def _copying(self):
        row = storage.media_resource_save_add(
            'u1', 'https://www.alipan.com/s/AbC', 'AbC', title='测试', dest='/资源搜索')
        storage.media_resource_save_update(
            row['id'], status='copying', storage_id=5,
            mount_path='/_tb_res_%d' % row['id'], task_ids=['t1'], names=['电影'])
        return storage.media_resource_save_get(row['id'])

    def _tasks(self, undone, done):
        def side_effect(path):
            return done if path.endswith('/done') else undone
        return side_effect

    def test_succeeded_tasks_finish(self):
        row = self._copying()
        name = 'copy [%s](/电影) to [/资源搜索](/资源搜索)' % row['mount_path']
        with patch.object(media, '_task_list', side_effect=self._tasks(
                [], [{'id': 't1', 'name': name, 'state': 2, 'progress': 100}])):
            media._poll_save(row)
        self.assertEqual(storage.media_resource_save_get(row['id'])['status'], 'done')

    def test_child_tasks_keep_job_running(self):
        row = self._copying()
        name = 'copy [%s](/电影) to [/资源搜索](/资源搜索)' % row['mount_path']
        undone = [{'id': 't2', 'name': name, 'state': 1, 'progress': 50}]
        done = [{'id': 't1', 'name': name, 'state': 2, 'progress': 100}]
        with patch.object(media, '_task_list', side_effect=self._tasks(undone, done)):
            media._poll_save(row)
        fresh = storage.media_resource_save_get(row['id'])
        self.assertEqual(fresh['status'], 'copying')
        self.assertGreater(fresh['progress'], 0)
        self.assertLess(fresh['progress'], 100)

    def test_failed_task_marks_failed(self):
        row = self._copying()
        name = 'copy [%s](/电影) to [/资源搜索](/资源搜索)' % row['mount_path']
        with patch.object(media, '_task_list', side_effect=self._tasks(
                [], [{'id': 't1', 'name': name, 'state': 7, 'error': 'quota exceeded'}])):
            media._poll_save(row)
        fresh = storage.media_resource_save_get(row['id'])
        self.assertEqual(fresh['status'], 'failed')
        self.assertIn('quota', fresh['error'])

    def test_no_tasks_after_grace_marks_failed(self):
        row = self._copying()
        row['updated_at'] = '2000-01-01 00:00:00'
        with patch.object(media, '_task_list', return_value=[]):
            media._poll_save(row)
        self.assertEqual(storage.media_resource_save_get(row['id'])['status'], 'failed')


class _ApiCase(_EnvCase):
    def setUp(self):
        super().setUp()
        os.environ['ALIST_SHARE_REFRESH_TOKEN'] = 'test-token'
        self.user = {'name': 'u1'}
        app = FastAPI()
        app.include_router(media.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)

    def _post(self, **payload):
        body = {
            'share_url': 'https://www.alipan.com/s/AbC123',
            'share_pwd': '',
            'dest': '/资源搜索',
            'title': '测试',
        }
        body.update(payload)
        return self.client.post('/media/api/resources/save', json=body)

    def test_status_ready_and_sites(self):
        with patch.object(media, '_admin_storages', return_value=_STORAGES):
            resp = self.client.get('/media/api/resources')
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ready'])
        self.assertTrue(data['tokenReady'])
        self.assertEqual(data['dest'], '/资源搜索')
        self.assertGreaterEqual(len(data['sites']), 6)
        ids = {row['id'] for row in data['sites']}
        self.assertNotIn('upyunso', ids)
        self.assertTrue({'pandashi', 'pansou', 'pikasoo'} <= ids)
        self.assertEqual(data['mounts'][0]['path'], '/阿里云盘')

    def test_status_without_token(self):
        os.environ.pop('ALIST_SHARE_REFRESH_TOKEN', None)
        with patch.object(media, '_admin_storages', return_value=_STORAGES):
            resp = self.client.get('/media/api/resources')
        data = resp.json()
        self.assertFalse(data['ready'])
        self.assertIn('令牌', data['error'])

    def test_create_dedupe_and_cancel(self):
        with patch.object(media, '_admin_storages', return_value=_STORAGES), \
                patch.object(media, '_ensure_worker', return_value=None):
            first = self._post()
            self.assertEqual(first.status_code, 202, first.text)
            save_id = first.json()['item']['id']
            again = self._post()
            self.assertEqual(again.status_code, 200, again.text)
            self.assertTrue(again.json()['existing'])
            listing = self.client.get('/media/api/resources/saves')
            self.assertEqual(len(listing.json()['items']), 1)
            one = self.client.get('/media/api/resources/save/%d' % save_id)
            self.assertEqual(one.status_code, 200)
            cancel = self.client.delete('/media/api/resources/save/%d' % save_id)
            self.assertEqual(cancel.status_code, 202, cancel.text)
            self.assertEqual(cancel.json()['item']['status'], 'canceling')

    def test_active_limit(self):
        with patch.object(media, '_admin_storages', return_value=_STORAGES), \
                patch.object(media, '_ensure_worker', return_value=None):
            self.assertEqual(self._post(share_url='https://www.alipan.com/s/One1').status_code, 202)
            self.assertEqual(self._post(share_url='https://www.alipan.com/s/Two2').status_code, 202)
            third = self._post(share_url='https://www.alipan.com/s/Three3')
            self.assertEqual(third.status_code, 429, third.text)

    def test_bad_link_and_cross_user(self):
        with patch.object(media, '_admin_storages', return_value=_STORAGES), \
                patch.object(media, '_ensure_worker', return_value=None):
            bad = self._post(share_url='https://example.com/s/abc')
            self.assertEqual(bad.status_code, 400, bad.text)
            first = self._post()
            save_id = first.json()['item']['id']
            self.user['name'] = 'u2'
            self.assertEqual(self.client.get('/media/api/resources/save/%d' % save_id).status_code, 404)
            self.assertEqual(self.client.delete('/media/api/resources/save/%d' % save_id).status_code, 404)


if __name__ == '__main__':
    unittest.main()
