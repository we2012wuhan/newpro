# -*- coding: utf-8 -*-
"""数据浏览：整库快照下载（WAL 模式下也要包含最新写入）。"""
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import db_viewer  # noqa: E402
from app import storage  # noqa: E402


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-db-')
        self.old = os.environ.get('TB_DB_PATH')
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        storage._ready = False
        storage.connect().close()
        app = FastAPI()
        app.include_router(db_viewer.router)
        self.client = TestClient(app)

    def tearDown(self):
        storage._ready = False
        if self.old is None:
            os.environ.pop('TB_DB_PATH', None)
        else:
            os.environ['TB_DB_PATH'] = self.old
        shutil.rmtree(self.tmp, ignore_errors=True)


class DownloadTest(_EnvCase):
    def test_download_snapshot_contains_latest_write(self):
        storage.add_record('db-test', 'u1', '下载测试', {'a': 1})
        resp = self.client.get('/db/api/download')
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertIn('sqlite', resp.headers.get('content-type', ''))
        disposition = resp.headers.get('content-disposition', '')
        self.assertIn('attachment', disposition)
        self.assertIn('.db', disposition)

        data = resp.content
        self.assertTrue(data.startswith(b'SQLite format 3\x00'))
        path = os.path.join(self.tmp, 'downloaded.db')
        with open(path, 'wb') as handle:
            handle.write(data)
        conn = sqlite3.connect(path)
        try:
            count = conn.execute(
                "SELECT COUNT(*) FROM history WHERE tool='db-test'").fetchone()[0]
        finally:
            conn.close()
        self.assertEqual(count, 1)

    def test_download_missing_db(self):
        os.remove(storage.db_path())
        resp = self.client.get('/db/api/download')
        self.assertEqual(resp.status_code, 404)
        self.assertFalse(resp.json()['ok'])

    def test_page_has_download_button(self):
        resp = self.client.get('/db')
        self.assertEqual(resp.status_code, 200)
        self.assertIn('id="btnDownload"', resp.text)
        self.assertIn('/db/api/download', resp.text)
        self.assertIn('data-tab="vectors"', resp.text)
        self.assertIn('id="paneVectors"', resp.text)
        self.assertIn('id="vecGrid"', resp.text)
        self.assertIn('/db/api/vectors', resp.text)
        self.assertIn('/db/api/vector?chunk_id=', resp.text)


class VectorBrowserTest(_EnvCase):
    def _seed(self):
        from app import kb_vectors
        conn = storage.connect()
        try:
            conn.execute(
                'INSERT INTO kb_docs(id,user,title,filename,ext,text,embed_status,'
                'embed_model,embed_dim,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                ('d1', 'u1', '文档一', 'doc1.md', '.md', '正文一', 'ok', 'test-model', 3,
                 '2026-01-01 00:00:00', '2026-01-01 00:00:00'))
            conn.execute(
                'INSERT INTO kb_docs(id,user,title,filename,ext,text,embed_status,'
                'embed_model,embed_dim,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                ('d2', 'u2', '文档二', 'doc2.txt', '.txt', '正文二', 'ok', 'test-model', 3,
                 '2026-01-02 00:00:00', '2026-01-02 00:00:00'))
            rows = [
                ('d1', 'u1', 0, '第一章', '第一段内容 apple', 12,
                 kb_vectors.pack_vector(kb_vectors.normalize([3.0, 4.0, 0.0])), 3, 'test-model'),
                ('d1', 'u1', 1, '未向量化段落', '没有向量的文本', 8, None, 0, ''),
                ('d2', 'u2', 0, '第二章', '另一份文档 banana', 9,
                 kb_vectors.pack_vector(kb_vectors.normalize([0.0, 1.0, 0.0])), 3, 'test-model'),
            ]
            conn.executemany(
                'INSERT INTO kb_chunks(doc_id,user,seq,heading,text,char_len,'
                'embedding,emb_dim,emb_model) VALUES (?,?,?,?,?,?,?,?,?)', rows)
            conn.commit()
        finally:
            conn.close()

    def test_vectors_list_and_stats(self):
        self._seed()
        resp = self.client.get('/db/api/vectors')
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertTrue(d['ok'])
        self.assertTrue(d['tableExists'])
        st = d['stats']
        self.assertEqual(st['chunks'], 3)
        self.assertEqual(st['vectors'], 2)
        self.assertEqual(st['missing'], 1)
        self.assertEqual(st['docs'], 2)
        self.assertEqual(st['docsWithVectors'], 2)
        self.assertEqual(st['storageBytes'], 24)
        self.assertEqual(len(st['groups']), 1)
        self.assertEqual(st['groups'][0]['model'], 'test-model')
        self.assertEqual(st['groups'][0]['dim'], 3)
        self.assertEqual(st['groups'][0]['count'], 2)
        self.assertEqual(st['groups'][0]['bytes'], 24)
        store = st['store']
        self.assertIn('requested', store)
        self.assertIn('pymilvusInstalled', store)
        self.assertTrue(store['milvusPath'].endswith('kb_milvus.db'))
        self.assertIn('current', store)
        self.assertIn('embedReady', store['current'])
        self.assertEqual(len(d['documents']), 2)
        by_id = {x['id']: x for x in d['documents']}
        self.assertEqual(by_id['d1']['chunks'], 2)
        self.assertEqual(by_id['d1']['vectors'], 1)
        self.assertEqual(by_id['d2']['chunks'], 1)
        self.assertEqual(by_id['d2']['vectors'], 1)
        self.assertEqual(d['total'], 3)
        self.assertEqual(len(d['rows']), 3)
        first = d['rows'][0]
        self.assertEqual(first['id'], 1)
        self.assertEqual(first['docId'], 'd1')
        self.assertEqual(first['docTitle'], '文档一')
        self.assertEqual(first['docFilename'], 'doc1.md')
        self.assertEqual(first['seq'], 0)
        self.assertEqual(first['heading'], '第一章')
        self.assertEqual(first['text'], '第一段内容 apple')
        self.assertEqual(first['model'], 'test-model')
        self.assertEqual(first['dim'], 3)
        self.assertTrue(first['hasVector'])
        self.assertEqual(first['vectorLen'], 3)
        self.assertEqual(first['vectorBytes'], 12)
        self.assertEqual(first['preview'], [0.6, 0.8, 0.0])
        second = d['rows'][1]
        self.assertFalse(second['hasVector'])
        self.assertEqual(second['vectorLen'], 0)
        self.assertEqual(second['vectorBytes'], 0)
        self.assertEqual(second['preview'], [])

    def test_vectors_filter_search_sort_page(self):
        self._seed()
        d = self.client.get('/db/api/vectors', params={'doc_id': 'd1'}).json()
        self.assertEqual(d['total'], 2)
        self.assertTrue(all(r['docId'] == 'd1' for r in d['rows']))

        d = self.client.get('/db/api/vectors', params={'q': 'banana'}).json()
        self.assertEqual(d['total'], 1)
        self.assertEqual(d['rows'][0]['docId'], 'd2')

        d = self.client.get('/db/api/vectors', params={'q': '第一章'}).json()
        self.assertEqual(d['total'], 1)
        self.assertEqual(d['rows'][0]['heading'], '第一章')

        d = self.client.get('/db/api/vectors', params={'q': '文档二'}).json()
        self.assertEqual(d['total'], 1)
        self.assertEqual(d['rows'][0]['docId'], 'd2')

        d = self.client.get('/db/api/vectors', params={'q': '不存在的词'}).json()
        self.assertEqual(d['total'], 0)
        self.assertEqual(d['rows'], [])

        d = self.client.get('/db/api/vectors', params={'q': "%' OR 1=1 --"}).json()
        self.assertTrue(d['ok'])
        self.assertEqual(d['total'], 0)

        d = self.client.get('/db/api/vectors',
                            params={'limit': 1, 'offset': 1, 'order': 'dim', 'dir': 'desc'}).json()
        self.assertEqual(d['total'], 3)
        self.assertEqual(len(d['rows']), 1)
        self.assertEqual(d['limit'], 1)
        self.assertEqual(d['offset'], 1)
        self.assertEqual(d['order'], 'dim')

        d = self.client.get('/db/api/vectors', params={'order': 'evil; DROP TABLE x'}).json()
        self.assertTrue(d['ok'])
        self.assertEqual(d['order'], 'id')

        d = self.client.get('/db/api/vectors', params={'order': 'doc', 'dir': 'asc'}).json()
        self.assertTrue(d['ok'])
        self.assertEqual(d['order'], 'doc')
        self.assertEqual(len(d['rows']), 3)

    def test_vector_detail(self):
        self._seed()
        resp = self.client.get('/db/api/vector', params={'chunk_id': '1'})
        self.assertEqual(resp.status_code, 200, resp.text)
        d = resp.json()
        self.assertTrue(d['ok'])
        chunk = d['chunk']
        self.assertEqual(chunk['id'], 1)
        self.assertEqual(chunk['docTitle'], '文档一')
        self.assertEqual(chunk['text'], '第一段内容 apple')
        self.assertTrue(chunk['hasVector'])
        vec = d['vector']
        self.assertIsNotNone(vec)
        self.assertEqual(len(vec['values']), 3)
        self.assertAlmostEqual(vec['values'][0], 0.6, places=6)
        self.assertAlmostEqual(vec['values'][1], 0.8, places=6)
        self.assertAlmostEqual(vec['values'][2], 0.0, places=6)
        st = vec['stats']
        self.assertEqual(st['dim'], 3)
        self.assertEqual(st['bytes'], 12)
        self.assertAlmostEqual(st['norm'], 1.0, places=5)
        self.assertTrue(st['normalized'])
        self.assertAlmostEqual(st['min'], 0.0, places=6)
        self.assertAlmostEqual(st['max'], 0.8, places=6)
        self.assertAlmostEqual(st['mean'], 0.466667, places=5)

        d = self.client.get('/db/api/vector', params={'chunk_id': '2'}).json()
        self.assertTrue(d['ok'])
        self.assertFalse(d['chunk']['hasVector'])
        self.assertIsNone(d['vector'])

        for bad in ('abc', '', '0', '-3'):
            resp = self.client.get('/db/api/vector', params={'chunk_id': bad})
            self.assertEqual(resp.status_code, 400, bad)
            self.assertFalse(resp.json()['ok'])
        resp = self.client.get('/db/api/vector', params={'chunk_id': '999'})
        self.assertEqual(resp.status_code, 404)
        self.assertFalse(resp.json()['ok'])

    def test_vectors_empty_and_missing_table(self):
        d = self.client.get('/db/api/vectors').json()
        self.assertTrue(d['ok'])
        self.assertTrue(d['tableExists'])
        self.assertEqual(d['stats']['vectors'], 0)
        self.assertEqual(d['stats']['chunks'], 0)
        self.assertEqual(d['stats']['groups'], [])
        self.assertEqual(d['documents'], [])
        self.assertEqual(d['rows'], [])
        self.assertEqual(d['total'], 0)

        conn = storage.connect()
        try:
            conn.execute('DROP TABLE kb_chunks')
            conn.commit()
        finally:
            conn.close()
        d = self.client.get('/db/api/vectors').json()
        self.assertTrue(d['ok'])
        self.assertFalse(d['tableExists'])
        self.assertEqual(d['stats']['vectors'], 0)
        self.assertEqual(d['rows'], [])
        resp = self.client.get('/db/api/vector', params={'chunk_id': '1'})
        self.assertEqual(resp.status_code, 404)
        self.assertFalse(resp.json()['ok'])


if __name__ == '__main__':
    unittest.main()
