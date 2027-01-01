# -*- coding: utf-8 -*-
# 知识库 /kb：解析、切分、检索（BM25 / 向量 / 聚焦 / RRF）、导图、问答、存到我的导图。
# 全部跑在临时 SQLite 上，外部接口（LLM / embedding / Milvus）都用 mock，不发网络请求。
import io
import json
import os
import shutil
import socket
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock

import requests
from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import kb  # noqa: E402
from app import kb_vectors  # noqa: E402
from app import model_config  # noqa: E402
from app import storage  # noqa: E402
from app import study_map  # noqa: E402

_MAP_JSON = ('```json\n'
             '{"title":"测试导图","nodes":[{"text":"根节点","children":['
             '{"text":"分支一","children":[{"text":"细节点","children":[]}]},'
             '{"text":"分支二","children":[]}]}]}\n```')

_DEEP_MAP_JSON = ('{"title":"六层导图","nodes":[{"text":"根主题","children":['
                  '{"text":"第一层","children":['
                  '{"text":"第二层","children":['
                  '{"text":"第三层","children":['
                  '{"text":"第四层","children":['
                  '{"text":"第五层","children":[]}]}]}]}]}]}]}')

_ENV_KEYS = ('TB_DB_PATH', 'KB_DIR', 'KB_VECTOR_BACKEND', 'KB_EMBED_BATCH',
             'KB_UPLOAD_MB', 'KB_TEXT_MAX', 'KB_MAP_INPUT_CHARS',
             'EMBED_API_KEY', 'EMBED_BASE_URL', 'EMBED_MODEL', 'EMBED_DIM',
             'ALIYUN_IQS_API_KEY')


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-kb-')
        self.old = {key: os.environ.get(key) for key in _ENV_KEYS}
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        os.environ['KB_DIR'] = os.path.join(self.tmp, 'kb')
        os.environ['KB_VECTOR_BACKEND'] = 'sqlite'
        for key in ('EMBED_API_KEY', 'EMBED_MODEL', 'EMBED_DIM', 'KB_EMBED_BATCH',
                    'KB_UPLOAD_MB', 'KB_TEXT_MAX', 'KB_MAP_INPUT_CHARS',
                    'ALIYUN_IQS_API_KEY'):
            os.environ.pop(key, None)
        storage._ready = False
        storage.connect().close()
        kb_vectors._reset_milvus_state()

    def tearDown(self):
        storage._ready = False
        kb_vectors._reset_milvus_state()
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


def _make_app(*routers, user_ref=None):
    app = FastAPI()
    for router in routers:
        app.include_router(router)

    @app.middleware('http')
    async def _user(request, call_next):
        request.state.user = user_ref['name'] if user_ref else 'u1'
        return await call_next(request)

    return TestClient(app)


# =========================================================
# 解析 / 切分
# =========================================================
class ExtractTest(_EnvCase):
    def test_txt_encodings(self):
        self.assertEqual(kb.extract_text('a.txt', '你好世界'.encode('utf-8'))[0], '你好世界')
        self.assertEqual(kb.extract_text('a.txt', '中文内容'.encode('gb18030'))[0], '中文内容')
        utf16 = '带 BOM 的文本'.encode('utf-16')
        self.assertEqual(kb.extract_text('a.txt', utf16)[0], '带 BOM 的文本')

    def test_md_keeps_headings(self):
        text, truncated = kb.extract_text('a.md', '# 标题\n\n正文内容'.encode('utf-8'))
        self.assertIn('# 标题', text)
        self.assertFalse(truncated)

    def test_invalid_ext_and_empty(self):
        with self.assertRaises(kb.KbError):
            kb.extract_text('a.exe', b'hello world')
        with self.assertRaises(kb.KbError):
            kb.extract_text('a.txt', b'')
        with self.assertRaises(kb.KbError):
            kb.extract_text('a.txt', b'a')

    def test_truncation(self):
        with mock.patch.object(kb, 'kb_text_max', return_value=10):
            text, truncated = kb.extract_text('a.txt', ('字' * 50).encode('utf-8'))
        self.assertTrue(truncated)
        self.assertEqual(len(text), 10)

    def test_default_text_max(self):
        self.assertEqual(kb.kb_text_max(), 500000)
        text, truncated = kb.extract_text('a.txt', ('字' * 500001).encode('utf-8'))
        self.assertTrue(truncated)
        self.assertEqual(len(text), 500000)

    def test_pdf_blank_page_rejected(self):
        try:
            from pypdf import PdfWriter
        except ImportError:
            self.skipTest('pypdf 未安装')
        buf = io.BytesIO()
        writer = PdfWriter()
        writer.add_blank_page(width=200, height=200)
        writer.write(buf)
        with self.assertRaises(kb.KbError) as ctx:
            kb.extract_text('a.pdf', buf.getvalue())
        self.assertIn('扫描件', str(ctx.exception))
        with self.assertRaises(kb.KbError):
            kb.extract_text('a.pdf', b'not a pdf at all')

    def test_docx_headings_and_tables(self):
        try:
            from docx import Document
        except ImportError:
            self.skipTest('python-docx 未安装')
        doc = Document()
        doc.add_heading('标题一', level=1)
        doc.add_paragraph('正文段落')
        table = doc.add_table(rows=1, cols=2)
        table.cell(0, 0).text = '甲'
        table.cell(0, 1).text = '乙'
        buf = io.BytesIO()
        doc.save(buf)
        text, _ = kb.extract_text('a.docx', buf.getvalue())
        self.assertIn('# 标题一', text)
        self.assertIn('正文段落', text)
        self.assertIn('甲 | 乙', text)

    def test_markdown_ext(self):
        text, truncated = kb.extract_text('notes.markdown', '# 标题\n\n正文内容'.encode('utf-8'))
        self.assertIn('# 标题', text)
        self.assertIn('正文内容', text)
        self.assertFalse(truncated)

    def test_html_extracts_text_and_skips_script_style(self):
        html = ('<html><head><title>网页标题</title>'
                '<style>.x{color:red}</style>'
                '<script>alert("bad")</script></head><body>'
                '<article><h1>主标题</h1><p>第一段 &amp; 说明</p>'
                '<ul><li>条目一</li><li>条目二</li></ul>'
                '<table><tr><td>甲</td><td>乙</td></tr><tr><td>丙</td><td>丁</td></tr></table>'
                '</article><noscript>不要这个</noscript></body></html>')
        text, _ = kb.extract_text('page.html', html.encode('utf-8'))
        self.assertIn('# 网页标题', text)
        self.assertIn('# 主标题', text)
        self.assertIn('第一段 & 说明', text)
        self.assertIn('- 条目一', text)
        self.assertIn('甲 | 乙', text)
        self.assertIn('丙 | 丁', text)
        self.assertNotIn('alert', text)
        self.assertNotIn('color:red', text)
        self.assertNotIn('不要这个', text)

    def test_htm_ext_and_empty_html_rejected(self):
        text, _ = kb.extract_text('a.htm', '<p>甲 &amp; 乙</p>'.encode('utf-8'))
        self.assertIn('甲 & 乙', text)
        with self.assertRaises(kb.KbError):
            kb.extract_text('empty.html', b'<html><body><script>var a=1;</script></body></html>')

    def test_xlsx_sheets_and_cells(self):
        try:
            from openpyxl import Workbook
        except ImportError:
            self.skipTest('openpyxl 未安装')
        wb = Workbook()
        ws = wb.active
        ws.title = '销售'
        ws.append(['名称', '数量'])
        ws.append(['苹果', 3])
        ws.append([None, None])
        ws2 = wb.create_sheet('备注')
        ws2.append(['说明', None, '完成'])
        buf = io.BytesIO()
        wb.save(buf)
        text, truncated = kb.extract_text('报表.xlsx', buf.getvalue())
        self.assertIn('## 销售', text)
        self.assertIn('名称 | 数量', text)
        self.assertIn('苹果 | 3', text)
        self.assertIn('## 备注', text)
        self.assertIn('说明 | 完成', text)
        self.assertFalse(truncated)

    def test_xls_and_bad_xlsx_rejected(self):
        with self.assertRaises(kb.KbError) as ctx:
            kb.extract_text('old.xls', b'not an excel file')
        self.assertIn('.xlsx', str(ctx.exception))
        with self.assertRaises(kb.KbError):
            kb.extract_text('bad.xlsx', b'not an excel file')

    def test_doc_title(self):
        self.assertEqual(kb._doc_title('# 第一章 开始\n正文', 'x.md'), '第一章 开始')
        self.assertEqual(kb._doc_title('没有标题的正文', '我的笔记.txt'), '我的笔记')

    def test_pdf_toc_finalize_offsets(self):
        p1 = '目录\n第一章 开始\n第二章 继续'
        p2 = '第一章 开始\n正文内容'
        p3 = '第二章 继续\n更多内容'
        raw = '\n'.join([p1, p2, p3])
        starts = [0, len(p1) + 1, len(p1) + 1 + len(p2) + 1]
        toc = [
            {'level': 1, 'title': '第一章 开始', 'page': 2},
            {'level': 1, 'title': '第二章 继续', 'page': 3},
            {'level': 1, 'title': '不存在的章节', 'page': 10},
        ]
        out = kb._finalize_pdf_toc(raw, toc, 3, starts, len(raw))
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0]['offset'], raw.find('第一章 开始', 10))
        self.assertEqual(out[0]['page'], 2)
        self.assertEqual(out[1]['offset'], raw.find('第二章 继续', 17))
        self.assertEqual(out[1]['level'], 1)
        # 空白不敏感匹配：标题里有空格，正文没有
        text = '前言\n第一章开始\n内容'
        out2 = kb._finalize_pdf_toc(
            text, [{'level': 1, 'title': '第一章  开始', 'page': 1}], 1,
            [0], len(text))
        self.assertEqual(len(out2), 1)
        self.assertEqual(out2[0]['offset'], text.find('第一章开始'))

    def test_pdf_toc_load_cleans(self):
        self.assertEqual(kb._toc_load(''), [])
        self.assertEqual(kb._toc_load('not json'), [])
        self.assertEqual(kb._toc_load('{"a":1}'), [])
        raw = json.dumps([
            {'level': 9, 'title': '  第一章  开始 ', 'page': 2, 'offset': 30},
            {'level': 0, 'title': '第二章', 'page': -1, 'offset': -5},
            {'level': 1, 'title': '   ', 'page': 1, 'offset': 0},
            'bad',
            {'level': 'x', 'title': '坏', 'page': 1, 'offset': 0},
        ], ensure_ascii=False)
        out = kb._toc_load(raw)
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0], {'level': 6, 'title': '第一章 开始', 'page': 2, 'offset': 30})
        self.assertEqual(out[1], {'level': 1, 'title': '第二章', 'page': 0, 'offset': 0})

    def test_pdf_outline_items(self):
        class Dest:
            def __init__(self, title):
                self.title = title

        class FakeReader:
            def __init__(self, outline, pages):
                self.outline = outline
                self._pages = pages

            def get_destination_page_number(self, item):
                return self._pages.get(id(item), -1)

        d1, d2, d3, d4 = Dest(' 第一章 '), Dest('1.1 小节'), Dest('第一章'), Dest('无页码')
        reader = FakeReader([d1, [d2, d4], d3], {id(d1): 0, id(d2): 1, id(d3): 0})
        items = kb._pdf_outline_items(reader)
        self.assertEqual(items, [
            {'level': 1, 'title': '第一章', 'page': 1},
            {'level': 2, 'title': '1.1 小节', 'page': 2},
            {'level': 2, 'title': '无页码', 'page': 0},
        ])
        self.assertEqual(kb._pdf_outline_items(FakeReader(None, {})), [])

    def test_pdf_toc_sorted_by_offset_and_unknown_page(self):
        p1 = '第一章 开始\n正文一\n1.1 小节甲\n内容'
        p2 = '第二章 继续\n正文二\n2.1 小节乙\n内容'
        raw = p1 + '\n' + p2
        starts = [0, len(p1) + 1]
        # 书签顺序错乱：所有章节在前面，子章节堆在后面
        toc = [
            {'level': 1, 'title': '第一章 开始', 'page': 1},
            {'level': 1, 'title': '第二章 继续', 'page': 2},
            {'level': 2, 'title': '1.1 小节甲', 'page': 1},
            {'level': 2, 'title': '2.1 小节乙', 'page': 0},  # 页码未知，靠正文搜索
        ]
        out = kb._finalize_pdf_toc(raw, toc, 2, starts, len(raw))
        self.assertEqual([row['title'] for row in out],
                         ['第一章 开始', '1.1 小节甲', '第二章 继续', '2.1 小节乙'])
        self.assertEqual([row['offset'] for row in out],
                         sorted(row['offset'] for row in out))
        self.assertEqual(out[3]['page'], 0)
        self.assertEqual(out[3]['offset'], raw.find('2.1 小节乙'))


class _WebResp:
    def __init__(self, status_code=200, body=b'', headers=None, chunks=None):
        self.status_code = status_code
        self.headers = headers if headers is not None else {
            'Content-Type': 'text/html; charset=utf-8'}
        self._chunks = chunks if chunks is not None else [body]
        self.closed = False

    def iter_content(self, size):
        for chunk in self._chunks:
            yield chunk

    def close(self):
        self.closed = True


_PUBLIC_V4 = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('93.184.216.34', 0))]


class UrlExtractTest(_EnvCase):
    PAGE = ('<html><head><title>测试文章 - 站点</title><style>.x{color:red}</style>'
            '<script>var bad=1;</script></head><body>'
            '<nav>导航菜单</nav><form>登录表单</form>'
            '<article><h1>主标题</h1><p>第一段 &amp; 说明</p>'
            '<ul><li>条目一</li><li>条目二</li></ul>'
            '<table><tr><td>甲</td><td>乙</td></tr></table></article>'
            '<aside>侧栏推荐</aside><footer>页脚版权</footer>'
            '<noscript>不要这个</noscript></body></html>')

    def test_norm_url(self):
        self.assertEqual(kb._norm_kb_url(' example.com/a?b=1 '), 'https://example.com/a?b=1')
        self.assertEqual(kb._norm_kb_url('//example.com/x'), 'https://example.com/x')
        self.assertEqual(kb._norm_kb_url('https://example.com/x'), 'https://example.com/x')
        self.assertEqual(kb._norm_kb_url('http://example.com'), 'http://example.com')
        for bad in ('', 'not a url', 'file:///etc/passwd', 'javascript:alert(1)',
                    'ftp://example.com/a', 'https://', 'https://' + 'a' * 1200):
            self.assertEqual(kb._norm_kb_url(bad), '', bad)

    def test_ip_and_host_checks(self):
        self.assertTrue(kb._kb_ip_ok('93.184.216.34'))
        self.assertTrue(kb._kb_ip_ok('2606:2800:220:1:248:1893:25c8:1946'))
        for bad in ('127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1',
                    '169.254.1.1', '::1', 'fc00::1', '0.0.0.0'):
            self.assertFalse(kb._kb_ip_ok(bad), bad)
        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4):
            self.assertEqual(kb._kb_host_ok('example.com'), (True, ''))
        with mock.patch.object(kb.socket, 'getaddrinfo',
                               return_value=[(2, 1, 6, '', ('127.0.0.1', 0))]):
            ok, reason = kb._kb_host_ok('localhost')
        self.assertFalse(ok)
        self.assertIn('内网', reason)
        with mock.patch.object(kb.socket, 'getaddrinfo', side_effect=OSError('nope')):
            ok, reason = kb._kb_host_ok('nonexistent.invalid')
        self.assertFalse(ok)
        self.assertIn('解析', reason)

    def test_fetch_blocks_private_and_revalidates_redirects(self):
        with self.assertRaises(kb.KbError):
            kb._kb_fetch('file:///etc/passwd')
        with mock.patch.object(kb.socket, 'getaddrinfo',
                               return_value=[(2, 1, 6, '', ('127.0.0.1', 0))]), \
                mock.patch.object(kb.requests, 'get') as mget:
            with self.assertRaises(kb.KbError) as cm:
                kb._kb_fetch('http://localhost/')
        self.assertIn('内网', str(cm.exception))
        self.assertFalse(mget.called)

        calls = []

        def fake_dns(host, *args, **kwargs):
            if host == 'internal.test':
                return [(2, 1, 6, '', ('10.0.0.8', 0))]
            return _PUBLIC_V4

        def fake_get(url, **kwargs):
            calls.append(url)
            if len(calls) == 1:
                return _WebResp(302, b'', {'Location': 'http://internal.test/admin'})
            raise AssertionError('不应该继续抓内网跳转目标')

        with mock.patch.object(kb.socket, 'getaddrinfo', side_effect=fake_dns), \
                mock.patch.object(kb.requests, 'get', side_effect=fake_get):
            with self.assertRaises(kb.KbError) as cm:
                kb._kb_fetch('https://public.test/')
        self.assertIn('内网', str(cm.exception))
        self.assertEqual(calls, ['https://public.test/'])

        calls = []

        def fake_redirect(url, **kwargs):
            calls.append(url)
            if url.endswith('/old'):
                return _WebResp(301, b'', {'Location': '/new'})
            return _WebResp(200, b'<p>ok</p>')

        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                mock.patch.object(kb.requests, 'get', side_effect=fake_redirect):
            raw, ctype, final_url = kb._kb_fetch('https://example.com/old')
        self.assertEqual(raw, b'<p>ok</p>')
        self.assertIn('html', ctype)
        self.assertEqual(final_url, 'https://example.com/new')
        self.assertEqual(calls, ['https://example.com/old', 'https://example.com/new'])

    def test_page_extraction_title_noise_and_lists(self):
        text, title = kb._html_page_to_text(self.PAGE)
        self.assertEqual(title, '测试文章 - 站点')
        self.assertTrue(text.startswith('# 测试文章 - 站点'))
        self.assertIn('# 主标题', text)
        self.assertIn('第一段 & 说明', text)
        self.assertIn('- 条目一', text)
        self.assertIn('甲 | 乙', text)
        for noise in ('导航菜单', '登录表单', '侧栏推荐', '页脚版权', '不要这个',
                      'color:red', 'var bad'):
            self.assertNotIn(noise, text)

    def test_page_title_falls_back_to_h1(self):
        text, title = kb._html_page_to_text('<html><body><p>开头</p><h1>主标题</h1><p>正文内容</p></body></html>')
        self.assertEqual(title, '主标题')
        self.assertTrue(text.startswith('# 主标题'))

    def test_page_decode_meta_charset_gbk(self):
        raw = ('<html><head><meta charset="gbk"><title>中文标题</title></head>'
               '<body><p>中文正文内容</p></body></html>').encode('gbk')
        html_text = kb._kb_decode(raw, 'text/html')
        text, title = kb._html_page_to_text(html_text)
        self.assertEqual(title, '中文标题')
        self.assertIn('中文正文内容', text)
        self.assertIn('中文标题', kb._kb_decode(raw, 'text/html; charset=gbk'))


class ChunkTest(unittest.TestCase):
    def test_heading_path_and_seq(self):
        text = ('# 总标题\n## 第一节\n第一段内容。\n## 第二节\n第二段内容。\n')
        chunks = kb.chunk_document(text)
        self.assertEqual([c['seq'] for c in chunks], [0, 1])
        self.assertEqual(chunks[0]['heading'], '总标题 > 第一节')
        self.assertEqual(chunks[1]['heading'], '总标题 > 第二节')
        self.assertIn('第一段内容', chunks[0]['text'])

    def test_heading_heuristics(self):
        text = '第一章 绪论\n绪论正文。\n一、背景\n背景正文。\n（一）细节\n细节正文。\n1.2 小节\n小节正文。\n'
        chunks = kb.chunk_document(text)
        headings = [c['heading'] for c in chunks]
        self.assertIn('第一章 绪论', headings[0])
        self.assertTrue(any('一、背景' in h for h in headings))
        self.assertTrue(any('（一）细节' in h for h in headings))
        self.assertTrue(any('1.2 小节' in h for h in headings))

    def test_long_section_split_with_overlap(self):
        body = ''.join('这是第%03d句话。' % i for i in range(200))
        chunks = kb.chunk_document(body)
        self.assertGreater(len(chunks), 2)
        self.assertEqual([c['seq'] for c in chunks], list(range(len(chunks))))
        for chunk in chunks:
            self.assertLessEqual(len(chunk['text']), kb.CHUNK_SIZE)
            self.assertEqual(chunk['heading'], '')
        tail = chunks[0]['text'][-kb.CHUNK_OVERLAP:]
        self.assertTrue(chunks[1]['text'].startswith(tail))

    def test_empty_and_whitespace(self):
        self.assertEqual(kb.chunk_document(''), [])
        self.assertEqual(kb.chunk_document('   \n\n  '), [])

    def test_index_text(self):
        self.assertEqual(kb._index_text({'heading': '章', 'text': '正文'}), '章\n正文')
        self.assertEqual(kb._index_text({'heading': '', 'text': '正文'}), '正文')


# =========================================================
# 分词 / 检索打分
# =========================================================
class RankingTest(unittest.TestCase):
    def test_tokenize_mixed(self):
        tokens = kb.tokenize('Hello WORLD 中文测试 猫 ＡＢＣ')
        for tok in ('hello', 'world', '中文', '文测', '测试', '猫', 'abc'):
            self.assertIn(tok, tokens)

    def test_bm25_ranks_relevant_chunk_first(self):
        chunks = [
            {'id': 1, 'heading': '水果', 'text': '苹果香蕉橘子都是常见水果。'},
            {'id': 2, 'heading': '交通', 'text': '火车和飞机是长途出行的交通工具。'},
        ]
        hits = kb._bm25_ranking(chunks, kb.tokenize('火车飞机'))
        self.assertTrue(hits)
        self.assertEqual(hits[0][0], 2)
        self.assertEqual(kb._bm25_ranking(chunks, kb.tokenize('zzzz')), [])

    def test_focus_ranking_uses_text_and_path(self):
        chunks = [
            {'id': 1, 'heading': '第一章 > 背景', 'text': '行业背景介绍。'},
            {'id': 2, 'heading': '第二章', 'text': '完全无关的内容。'},
        ]
        focus = [{'text': '背景', 'path': ['第一章']}]
        hits = kb._focus_ranking(chunks, focus)
        self.assertEqual(hits[0][0], 1)
        self.assertEqual(kb._focus_ranking(chunks, []), [])

    def test_rrf_weights(self):
        a = [(1, 10.0), (2, 5.0)]
        b = [(2, 9.0), (3, 1.0)]
        ranked = kb._rrf([(a, 1.0), (b, 1.0)])
        self.assertEqual(ranked[0], 2)
        self.assertEqual(set(ranked), {1, 2, 3})
        ranked2 = kb._rrf([([(1, 10.0)], 5.0), ([(2, 9.0)], 1.0)])
        self.assertEqual(ranked2[0], 1)

    def test_clean_citations_and_cited_numbers(self):
        self.assertEqual(kb._clean_citations('结论[1][9]。', 1), '结论[1]。')
        self.assertEqual(kb._cited_numbers('a[1][9][1][2]', 2), [1, 2])
        self.assertEqual(kb._cited_numbers('无引用', 3), [])

    def test_sanitize_focus(self):
        raw = [
            '  纯文字  ', {'text': ' 节\n点 ', 'path': ['a', ' b ', '', None]},
            {'text': 'x' * 300, 'path': [str(i) for i in range(20)]}, {'nothing': 1}, 42,
        ]
        clean = kb._sanitize_focus(raw)
        self.assertEqual(clean[0], {'text': '纯文字', 'path': []})
        self.assertEqual(clean[1], {'text': '节 点', 'path': ['a', 'b']})
        self.assertEqual(len(clean[2]['text']), 200)
        self.assertEqual(len(clean[2]['path']), 8)
        self.assertEqual(len(clean), 3)
        self.assertEqual(kb._sanitize_focus('nope'), [])
        self.assertEqual(len(kb._sanitize_focus(['x'] * 20)), 8)


# =========================================================
# 向量层
# =========================================================
class _FakeResp:
    def __init__(self, status=200, payload=None, text=''):
        self.status_code = status
        self._payload = payload if payload is not None else {}
        self.text = text

    def json(self):
        if isinstance(self._payload, Exception):
            raise self._payload
        return self._payload


class VectorsTest(_EnvCase):
    def setUp(self):
        super().setUp()
        self.p_key = mock.patch.object(model_config, 'embed_key', return_value='test-key')
        self.p_model = mock.patch.object(model_config, 'embed_model', return_value='m')
        self.p_dim = mock.patch.object(model_config, 'embed_dim', return_value=2)
        self.p_ready = mock.patch.object(model_config, 'embed_ready', return_value=True)
        for patcher in (self.p_key, self.p_model, self.p_dim, self.p_ready):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_normalize_and_pack(self):
        self.assertEqual(kb_vectors.normalize([3, 4]), [0.6, 0.8])
        self.assertIsNone(kb_vectors.normalize([0, 0]))
        self.assertIsNone(kb_vectors.normalize([1, 'x']))
        self.assertIsNone(kb_vectors.normalize([float('nan'), 1]))
        self.assertIsNone(kb_vectors.normalize([]))
        blob = kb_vectors.pack_vector([0.5, -0.25])
        back = kb_vectors.unpack_vector(blob)
        self.assertAlmostEqual(back[0], 0.5, places=6)
        self.assertAlmostEqual(back[1], -0.25, places=6)
        self.assertEqual(kb_vectors.unpack_vector(None), [])
        self.assertEqual(kb_vectors.unpack_vector(b''), [])

    def test_embed_ok_batches_and_normalizes(self):
        os.environ['KB_EMBED_BATCH'] = '2'
        calls = []

        def fake_post(batch):
            calls.append(list(batch))
            return [[3.0, 4.0] for _ in batch]

        with mock.patch.object(kb_vectors, '_post_batch', side_effect=fake_post):
            res = kb_vectors.embed(['a', 'b', 'c'])
        self.assertEqual(res['status'], 'ok')
        self.assertEqual(res['error'], '')
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0], ['a', 'b'])
        self.assertEqual(calls[1], ['c'])
        self.assertAlmostEqual(res['vectors'][0][0], 0.6, places=6)
        self.assertAlmostEqual(res['vectors'][0][1], 0.8, places=6)

    def test_embed_partial(self):
        os.environ['KB_EMBED_BATCH'] = '2'

        def fake_post(batch):
            if len(batch) > 1:
                raise kb_vectors.EmbedError('整批失败')
            if batch == ['a']:
                return [[1.0, 0.0]]
            raise kb_vectors.EmbedError('坏样本')

        with mock.patch.object(kb_vectors, '_post_batch', side_effect=fake_post):
            res = kb_vectors.embed(['a', 'b', 'c'])
        self.assertEqual(res['status'], 'partial')
        self.assertIsNotNone(res['vectors'][0])
        self.assertIsNone(res['vectors'][1])
        self.assertIsNone(res['vectors'][2])
        self.assertIn('坏样本', res['error'])

    def test_embed_failed_and_dim_mismatch(self):
        with mock.patch.object(kb_vectors, '_post_batch', return_value=[[1.0, 0.0, 0.0]]):
            res = kb_vectors.embed(['a'])
        self.assertEqual(res['status'], 'failed')
        self.assertIn('不一致', res['error'])

        with mock.patch.object(kb_vectors, '_post_batch',
                               side_effect=kb_vectors.EmbedError('接口挂了')):
            res = kb_vectors.embed(['a'])
        self.assertEqual(res['status'], 'failed')
        self.assertEqual(res['error'], '接口挂了')

    def test_embed_skipped_without_key(self):
        with mock.patch.object(model_config, 'embed_ready', return_value=False), \
                mock.patch.object(model_config, 'embed_missing_hint', return_value='缺 EMBED_API_KEY'):
            res = kb_vectors.embed(['a'])
        self.assertEqual(res['status'], 'skipped')
        self.assertIn('EMBED_API_KEY', res['error'])
        self.assertIsNone(res['vectors'][0])

    def test_embed_empty_input(self):
        res = kb_vectors.embed([])
        self.assertEqual(res['status'], 'ok')
        self.assertEqual(res['vectors'], [])

    def test_post_batch_parses_index_and_retries(self):
        responses = [
            _FakeResp(500, text='busy'),
            _FakeResp(200, payload={'data': [
                {'index': 1, 'embedding': [0.0, 1.0]},
                {'index': 0, 'embedding': [1.0, 0.0]},
            ]}),
        ]
        with mock.patch.object(kb_vectors.requests, 'post', side_effect=responses) as post, \
                mock.patch.object(kb_vectors.time, 'sleep'):
            out = kb_vectors._post_batch(['x', 'y'])
        self.assertEqual(post.call_count, 2)
        self.assertEqual(out, [[1.0, 0.0], [0.0, 1.0]])
        call = post.call_args
        self.assertTrue(call.kwargs['headers']['Authorization'].startswith('Bearer '))
        self.assertEqual(call.kwargs['json']['input'], ['x', 'y'])

    def test_post_batch_400_no_retry(self):
        with mock.patch.object(kb_vectors.requests, 'post',
                               return_value=_FakeResp(400, text='bad request')) as post, \
                mock.patch.object(kb_vectors.time, 'sleep'):
            with self.assertRaises(kb_vectors.EmbedError) as ctx:
                kb_vectors._post_batch(['x'])
        self.assertEqual(post.call_count, 1)
        self.assertIn('400', str(ctx.exception))

    def test_post_batch_timeout_retries(self):
        tries = {'n': 0}

        def fake_post(*args, **kwargs):
            tries['n'] += 1
            raise kb_vectors.requests.exceptions.Timeout('slow')

        with mock.patch.object(kb_vectors.requests, 'post', side_effect=fake_post), \
                mock.patch.object(kb_vectors.time, 'sleep'):
            with self.assertRaises(kb_vectors.EmbedError) as ctx:
                kb_vectors._post_batch(['x'])
        self.assertEqual(tries['n'], kb_vectors.HTTP_RETRIES)
        self.assertIn('超时', str(ctx.exception))

    def test_post_batch_missing_key(self):
        with mock.patch.object(model_config, 'embed_key', return_value=''):
            with self.assertRaises(kb_vectors.EmbedError):
                kb_vectors._post_batch(['x'])

    def _seed_chunks(self):
        conn = storage.connect()
        now = storage.now_str()
        conn.execute(
            'INSERT INTO kb_docs(id,user,title,filename,ext,text,created_at,updated_at) '
            'VALUES (?,?,?,?,?,?,?,?)', ('d1', 'u1', 't', 'a.txt', '.txt', 'text', now, now))
        rows = [(0, [1.0, 0.0]), (1, [0.0, 1.0]), (2, [0.5, 0.5])]
        for seq, vec in rows:
            conn.execute(
                'INSERT INTO kb_chunks(doc_id,user,seq,heading,text,char_len,embedding,emb_dim,emb_model) '
                'VALUES (?,?,?,?,?,?,?,?,?)',
                ('d1', 'u1', seq, '', 't%d' % seq, 2, kb_vectors.pack_vector(vec), 2, 'm'))
        conn.commit()
        conn.close()

    def test_sqlite_search_top_k(self):
        self._seed_chunks()
        hits = kb_vectors._sqlite_search('d1', 'u1', [1.0, 0.0], 'm', 2, 2)
        self.assertEqual(len(hits), 2)
        self.assertAlmostEqual(hits[0][1], 1.0, places=5)
        self.assertEqual(hits[0][0], 1)
        self.assertEqual(kb_vectors._sqlite_search('d1', 'u1', [1.0, 0.0], 'other', 2, 2), [])

    def test_vector_search_falls_back_to_sqlite(self):
        os.environ['KB_VECTOR_BACKEND'] = 'auto'
        self._seed_chunks()
        with mock.patch.object(kb_vectors, '_milvus_search',
                               return_value=(None, 'Milvus 不可用，已改用 SQLite')):
            hits, backend, reason = kb_vectors.vector_search('d1', 'u1', [1.0, 0.0], 'm', 2, 5)
        self.assertEqual(backend, 'sqlite')
        self.assertIn('Milvus', reason)
        self.assertEqual(hits[0][0], 1)

    def test_vector_search_milvus_exception_falls_back(self):
        os.environ['KB_VECTOR_BACKEND'] = 'auto'
        self._seed_chunks()
        with mock.patch.object(kb_vectors, '_milvus_search', side_effect=RuntimeError('boom')):
            hits, backend, reason = kb_vectors.vector_search('d1', 'u1', [1.0, 0.0], 'm', 2, 5)
        self.assertEqual(backend, 'sqlite')
        self.assertIn('Milvus', reason)
        self.assertTrue(hits)

    def test_vector_search_prefers_milvus_hits(self):
        os.environ['KB_VECTOR_BACKEND'] = 'auto'
        with mock.patch.object(kb_vectors, '_milvus_search', return_value=([(7, 0.9)], '')):
            hits, backend, reason = kb_vectors.vector_search('d1', 'u1', [1.0, 0.0], 'm', 2, 5)
        self.assertEqual((hits, backend, reason), ([(7, 0.9)], 'milvus', ''))

    def test_sqlite_backend_never_touches_milvus(self):
        self._seed_chunks()
        with mock.patch.object(kb_vectors, '_milvus_search',
                               side_effect=AssertionError('不该调用')):
            hits, backend, reason = kb_vectors.vector_search('d1', 'u1', [1.0, 0.0], 'm', 2, 5)
        self.assertEqual(backend, 'sqlite')
        self.assertEqual(reason, '')
        self.assertTrue(hits)

    def test_milvus_import_failure_marks_unavailable(self):
        os.environ['KB_VECTOR_BACKEND'] = 'auto'
        kb_vectors._reset_milvus_state()
        with mock.patch.dict(sys.modules, {'pymilvus': None}):
            client, reason = kb_vectors._get_client()
        self.assertIsNone(client)
        self.assertIn('Milvus Lite 不可用', reason)
        # 第二次直接拿缓存的结论，不再尝试 import
        self.assertEqual(kb_vectors._get_client(), (None, reason))
        kb_vectors._reset_milvus_state()

    def test_index_chunks_noop_without_client(self):
        with mock.patch.object(kb_vectors, '_get_client', return_value=(None, 'no milvus')):
            kb_vectors.index_chunks([{'id': 1, 'embedding': kb_vectors.pack_vector([1.0]),
                                      'emb_dim': 1, 'emb_model': 'm'}])
            kb_vectors.delete_doc('d1')

    def test_rebuild_sqlite(self):
        os.environ['KB_VECTOR_BACKEND'] = 'sqlite'
        out = kb_vectors.rebuild(True)
        self.assertTrue(out['ok'])
        self.assertEqual(out['backend'], 'sqlite')

    def test_status(self):
        st = kb_vectors.status()
        self.assertTrue(st['embedReady'])
        self.assertEqual(st['embedModel'], 'm')
        self.assertEqual(st['embedDim'], 2)
        self.assertEqual(st['vectorBackendActive'], 'sqlite')
        self.assertEqual(st['vectorBackendRequested'], 'sqlite')


# =========================================================
# 接口
# =========================================================
class _ApiCase(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        self.client = _make_app(kb.router, user_ref=self.user)
        self.embed_calls = []
        self.embed_result_fn = lambda texts: {
            'vectors': [None] * len(texts), 'model': '', 'dim': 1024,
            'status': 'skipped', 'error': '未配置向量模型',
        }
        self.embed_patch = mock.patch.object(kb_vectors, 'embed', side_effect=self._fake_embed)
        self.embed_patch.start()
        self.addCleanup(self.embed_patch.stop)

    def _fake_embed(self, texts):
        texts = list(texts)
        self.embed_calls.append(texts)
        return self.embed_result_fn(texts)

    def _upload(self, content, name='笔记.md', expect=201, folder_id=None):
        kwargs = {'files': {'file': (name, content)}}
        if folder_id is not None:
            kwargs['data'] = {'folderId': folder_id}
        resp = self.client.post('/kb/api/docs', **kwargs)
        self.assertEqual(resp.status_code, expect, resp.text)
        return resp.json()

    def _doc(self, doc_id):
        resp = self.client.get('/kb/api/docs/%s' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['doc']

    def _update_doc(self, doc_id, fields):
        conn = storage.connect()
        try:
            cols = ', '.join('%s=?' % k for k in fields)
            conn.execute('UPDATE kb_docs SET ' + cols + ' WHERE id=?',
                         list(fields.values()) + [doc_id])
            conn.commit()
        finally:
            conn.close()

    def _count(self, table, doc_id):
        conn = storage.connect()
        try:
            row = conn.execute('SELECT COUNT(*) AS n FROM %s WHERE doc_id=?' % table,
                               (doc_id,)).fetchone()
            return int(row['n'])
        finally:
            conn.close()


class UrlImportApiTest(_ApiCase):
    PAGE = UrlExtractTest.PAGE

    def _post_url(self, payload):
        return self.client.post('/kb/api/docs/from-url', json=payload)

    def _mock_page(self, body=None, **resp_kwargs):
        body = self.PAGE.encode('utf-8') if body is None else body
        return mock.patch.object(kb.requests, 'get', return_value=_WebResp(200, body, **resp_kwargs))

    def test_import_url_success_creates_doc(self):
        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                self._mock_page() as mget:
            resp = self._post_url({'url': 'example.com/post'})
        self.assertEqual(resp.status_code, 201, resp.text)
        doc = resp.json()['doc']
        self.assertEqual(doc['title'], '测试文章 - 站点')
        self.assertEqual(doc['sourceUrl'], 'https://example.com/post')
        self.assertEqual(doc['ext'], '.html')
        self.assertEqual(doc['filename'], '测试文章 - 站点.html')
        self.assertEqual(doc['mapStatus'], 'pending')
        self.assertGreaterEqual(doc['chunkCount'], 1)
        self.assertIn('说明', doc['preview'])
        self.assertNotIn('导航菜单', doc['preview'])
        self.assertEqual(mget.call_args[0][0], 'https://example.com/post')
        self.assertEqual(self._count('kb_chunks', doc['id']), doc['chunkCount'])

        listing = self.client.get('/kb/api/docs').json()['docs']
        self.assertEqual(len(listing), 1)
        self.assertEqual(listing[0]['sourceUrl'], 'https://example.com/post')
        detail = self._doc(doc['id'])
        self.assertEqual(detail['sourceUrl'], 'https://example.com/post')

    def test_import_url_follows_public_redirect(self):
        calls = []

        def fake_get(url, **kwargs):
            calls.append(url)
            if url.endswith('/go'):
                return _WebResp(302, b'', {'Location': 'https://example.com/final'})
            return _WebResp(200, '<html><head><title>落地页</title></head><body><p>最终页面内容</p></body></html>'.encode('utf-8'))

        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                mock.patch.object(kb.requests, 'get', side_effect=fake_get):
            resp = self._post_url({'url': 'https://example.com/go'})
        self.assertEqual(resp.status_code, 201, resp.text)
        doc = resp.json()['doc']
        self.assertEqual(doc['title'], '落地页')
        self.assertEqual(doc['sourceUrl'], 'https://example.com/final')
        self.assertEqual(calls, ['https://example.com/go', 'https://example.com/final'])

    def test_import_url_gbk_page_and_truncation(self):
        raw = ('<html><head><meta charset="gbk"><title>中文网页</title></head>'
               '<body><p>机器学习是人工智能的一个分支，深度学习使用多层神经网络。</p></body></html>').encode('gbk')
        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                self._mock_page(raw), \
                mock.patch.object(kb, 'kb_text_max', return_value=24):
            resp = self._post_url({'url': 'https://example.com/gbk'})
        self.assertEqual(resp.status_code, 201, resp.text)
        doc = resp.json()['doc']
        self.assertEqual(doc['title'], '中文网页')
        self.assertTrue(doc['truncated'])
        self.assertLessEqual(doc['charCount'], 24)
        self.assertIn('机器学习', doc['preview'])

    def test_import_url_invalid_and_private_rejected(self):
        for bad in ('', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url'):
            resp = self._post_url({'url': bad})
            self.assertEqual(resp.status_code, 400, bad)
            self.assertFalse(resp.json()['ok'])
            self.assertIn('网址', resp.json()['message'])
        with mock.patch.object(kb.socket, 'getaddrinfo',
                               return_value=[(2, 1, 6, '', ('127.0.0.1', 0))]), \
                mock.patch.object(kb.requests, 'get') as mget:
            resp = self._post_url({'url': 'http://localhost:8000/admin'})
        self.assertEqual(resp.status_code, 400)
        self.assertIn('内网', resp.json()['message'])
        self.assertFalse(mget.called)

    def test_import_url_rejects_non_webpage_and_remote_errors(self):
        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                self._mock_page(b'%PDF-1.4', headers={'Content-Type': 'application/pdf'}) as mget:
            resp = self._post_url({'url': 'https://example.com/a.pdf'})
        self.assertEqual(resp.status_code, 400)
        self.assertIn('不是网页', resp.json()['message'])
        self.assertTrue(mget.return_value.closed)

        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                mock.patch.object(kb.requests, 'get', return_value=_WebResp(404, b'')):
            resp = self._post_url({'url': 'https://example.com/missing'})
        self.assertEqual(resp.status_code, 502)
        self.assertIn('404', resp.json()['message'])

        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                mock.patch.object(kb.requests, 'get', side_effect=requests.exceptions.Timeout('slow')):
            resp = self._post_url({'url': 'https://example.com/slow'})
        self.assertEqual(resp.status_code, 502)
        self.assertIn('超时', resp.json()['message'])

    def test_import_url_empty_and_too_large(self):
        empty = b'<html><head><style>.x{}</style></head><body><script>var a=1;</script></body></html>'
        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                self._mock_page(empty):
            resp = self._post_url({'url': 'https://example.com/js-only'})
        self.assertEqual(resp.status_code, 400)
        self.assertIn('没有提取到可用的文字', resp.json()['message'])

        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                mock.patch.object(kb, 'URL_FETCH_MAX_BYTES', 100), \
                self._mock_page(b'<p>' + b'a' * 300 + b'</p>'):
            resp = self._post_url({'url': 'https://example.com/big'})
        self.assertEqual(resp.status_code, 413)

    def test_import_url_doc_limit(self):
        self._upload('# 已有文档\n\n正文内容。'.encode('utf-8'), 'a.md')
        with mock.patch.object(kb, 'DOC_MAX', 1), \
                mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                mock.patch.object(kb.requests, 'get') as mget:
            resp = self._post_url({'url': 'https://example.com/post'})
        self.assertEqual(resp.status_code, 409)
        self.assertFalse(mget.called)


class DocsApiTest(_ApiCase):
    SAMPLE = ('# 我的文档\n\n## 第一章\n机器学习是人工智能的一个分支。\n\n'
              '## 第二章\n深度学习使用多层神经网络。\n').encode('utf-8')

    def test_upload_list_detail(self):
        data = self._upload(self.SAMPLE, 'doc.md')
        doc = data['doc']
        self.assertEqual(doc['title'], '我的文档')
        self.assertEqual(doc['ext'], '.md')
        self.assertEqual(doc['chunkCount'], 2)
        self.assertFalse(doc['hasMap'])
        self.assertEqual(doc['mapStatus'], 'pending')
        self.assertEqual(doc['embedStatus'], 'skipped')
        self.assertNotIn('text', doc)

        listing = self.client.get('/kb/api/docs').json()
        self.assertTrue(listing['ok'])
        self.assertEqual(len(listing['docs']), 1)
        item = listing['docs'][0]
        self.assertNotIn('text', item)
        self.assertNotIn('preview', item)
        self.assertEqual(item['id'], doc['id'])

        detail = self._doc(doc['id'])
        self.assertIn('机器学习', detail['preview'])
        self.assertIsNone(detail['nodes'])

    def test_source_endpoint(self):
        doc = self._upload(self.SAMPLE, 'doc.md')['doc']
        resp = self.client.get('/kb/api/docs/%s/source' % doc['id'])
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        src = data['source']
        self.assertEqual(src['id'], doc['id'])
        self.assertEqual(src['title'], '我的文档')
        self.assertEqual(src['filename'], 'doc.md')
        self.assertEqual(src['charCount'], doc['charCount'])
        self.assertFalse(src['truncated'])
        self.assertEqual(src['toc'], [])
        self.assertIn('机器学习是人工智能的一个分支。', src['text'])
        self.assertIn('深度学习使用多层神经网络。', src['text'])

    def test_upload_stores_pdf_toc(self):
        toc = [
            {'level': 1, 'title': '第一章 开始', 'page': 1, 'offset': 0},
            {'level': 2, 'title': '1.1 小节', 'page': 1, 'offset': 5},
        ]
        with mock.patch.object(kb, 'extract_text_ex',
                               return_value=('# 第一章 开始\n正文内容', False, toc)):
            doc = self._upload(b'%PDF-fake', 'book.pdf')['doc']
        self.assertEqual(doc['ext'], '.pdf')
        src = self.client.get('/kb/api/docs/%s/source' % doc['id']).json()['source']
        self.assertEqual(src['toc'], toc)
        conn = storage.connect()
        try:
            row = conn.execute('SELECT toc_json FROM kb_docs WHERE id=?',
                               (doc['id'],)).fetchone()
        finally:
            conn.close()
        self.assertEqual(json.loads(row['toc_json']), toc)

    def test_rename_document(self):
        doc = self._upload(self.SAMPLE, 'doc.md')['doc']
        resp = self.client.patch('/kb/api/docs/%s' % doc['id'],
                                 json={'title': '  新 文档名  '})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['doc']['title'], '新 文档名')
        self.assertEqual(data['doc']['filename'], 'doc.md')
        self.assertEqual(self._doc(doc['id'])['title'], '新 文档名')
        listing = self.client.get('/kb/api/docs').json()
        self.assertEqual(listing['docs'][0]['title'], '新 文档名')
        src = self.client.get('/kb/api/docs/%s/source' % doc['id']).json()['source']
        self.assertEqual(src['title'], '新 文档名')
        self.assertEqual(src['filename'], 'doc.md')

        for bad in ({'title': '   '}, {'title': '字' * 121}, {'title': 123}, {}):
            resp = self.client.patch('/kb/api/docs/%s' % doc['id'], json=bad)
            self.assertEqual(resp.status_code, 400, resp.text)
            self.assertFalse(resp.json()['ok'])
        self.assertEqual(self._doc(doc['id'])['title'], '新 文档名')

    def test_upload_errors(self):
        self._upload(b'hello', 'bad.exe', expect=400)
        self._upload(b'a', 'a.txt', expect=400)
        with mock.patch.object(kb, 'kb_upload_mb', return_value=0):
            resp = self.client.post('/kb/api/docs', files={'file': ('a.txt', b'hello world')})
        self.assertEqual(resp.status_code, 413)
        self.assertFalse(resp.json()['ok'])

    def test_upload_truncated_flag(self):
        with mock.patch.object(kb, 'kb_text_max', return_value=20):
            doc = self._upload(('字' * 80).encode('utf-8'), 'long.txt')['doc']
        self.assertTrue(doc['truncated'])
        self.assertEqual(doc['charCount'], 20)

    def test_doc_limit(self):
        self._upload(self.SAMPLE)
        with mock.patch.object(kb, 'DOC_MAX', 1):
            resp = self.client.post('/kb/api/docs',
                                    files={'file': ('b.md', self.SAMPLE)})
        self.assertEqual(resp.status_code, 409)

    def test_ownership_404(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/kb/api/docs/%s' % doc_id).status_code, 404)
        self.assertEqual(self.client.patch('/kb/api/docs/%s' % doc_id,
                                          json={'title': 'x'}).status_code, 404)
        self.assertEqual(self.client.get('/kb/api/docs/%s/source' % doc_id).status_code, 404)
        self.assertEqual(self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                          json={'question': 'hi'}).status_code, 404)
        self.assertEqual(self.client.post('/kb/api/docs/%s/map' % doc_id).status_code, 404)
        self.assertEqual(self.client.post('/kb/api/docs/%s/save-to-maps' % doc_id).status_code, 404)
        self.assertEqual(self.client.delete('/kb/api/docs/%s' % doc_id).status_code, 404)
        self.assertEqual(self.client.get('/kb/api/docs/%s/messages' % doc_id).status_code, 404)
        self.assertEqual(self.client.delete('/kb/api/docs/%s/messages' % doc_id).status_code, 404)
        listing = self.client.get('/kb/api/docs').json()
        self.assertEqual(listing['docs'], [])

    def test_cascade_delete(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value=_MAP_JSON):
            self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(self._count('kb_chunks', doc_id), 2)
        self._update_doc(doc_id, {'map_saved_record': 0})
        resp = self.client.delete('/kb/api/docs/%s' % doc_id)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(self._count('kb_chunks', doc_id), 0)
        self.assertEqual(self._count('kb_messages', doc_id), 0)
        self.assertEqual(self.client.get('/kb/api/docs/%s' % doc_id).status_code, 404)

    def test_reindex(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        self.embed_result_fn = lambda texts: {
            'vectors': [[1.0, 0.0] for _ in texts], 'model': 'm', 'dim': 2,
            'status': 'ok', 'error': '',
        }
        resp = self.client.post('/kb/api/docs/%s/reindex' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['embedStatus'], 'ok')
        self.assertEqual(data['embedded'], 2)
        self.assertEqual(data['total'], 2)
        detail = self._doc(doc_id)
        self.assertEqual(detail['embedStatus'], 'ok')
        self.assertEqual(detail['embedModel'], 'm')
        self.assertEqual(detail['embedDim'], 2)

    def test_status_and_page(self):
        status = self.client.get('/kb/api/status').json()
        self.assertTrue(status['ok'])
        self.assertFalse(status['embedReady'])
        self.assertIn('EMBED_API_KEY', status['embedMissingHint'])
        self.assertEqual(status['vectorBackendActive'], 'sqlite')
        self.assertEqual(status['uploadMb'], 30)
        self.assertEqual(status['docCount'], 0)
        page = self.client.get('/kb')
        self.assertEqual(page.status_code, 200)
        html = page.text
        self.assertNotIn('<h3>基于导图提问</h3>', html)
        for needle in ('echarts.min.js', 'auth-guard.js', 'kb.css', 'kb.js',
                       'kb.css?v=57', 'kb.js?v=62', 'voice.js?v=2',
                       'focus-widget.js?v=11', 'id="kbFocusDock"',
                       '/static/realtime-call.js?v=1',
                       'id="kbSideTop"', 'id="kbSideTabUpload"', 'id="kbSideTabFiles"',
                       'id="kbSidePaneUpload"', 'id="kbSidePaneFiles"',
                       'id="kbDocsTitle"', 'id="kbDocsLabel"',
                       'data-side-tab="upload"', 'data-side-tab="files"',
                       'id="kbFolderTarget"', 'id="kbFolderAddBtn"', 'id="kbFolderCount"',
                       'id="kbFolderNewRow"', 'id="kbFolderNewInput"',
                       'id="kbFolderNewSave"', 'id="kbFolderNewCancel"',
                       'id="kbFolders"', 'id="kbFolderMask"', 'id="kbFolderClose"',
                       'id="kbFolderTitle"', 'id="kbFolderMeta"',
                       'id="kbFolderRenameRow"', 'id="kbFolderRenameInput"',
                       'id="kbFolderRenameSave"', 'id="kbFolderRenameCancel"',
                       'id="kbFolderSearch"', 'id="kbFolderUploadBtn"',
                       'id="kbFolderRenameBtn"', 'id="kbFolderDeleteBtn"',
                       'id="kbFolderFile"', 'id="kbFolderMsg"', 'id="kbFolderList"',
                       'id="kbDoubaoBtn"', 'id="kbDoubaoFullBtn"',
                       'id="kbDoubaoMask"', 'id="kbDoubaoCard"', 'id="kbDoubaoClose"',
                       'id="kbDoubaoOrb"', 'id="kbDoubaoOrbTxt"', 'id="kbDoubaoState"',
                       'id="kbDoubaoTimer"', 'id="kbDoubaoSubs"', 'id="kbDoubaoSubsBtn"',
                       'id="kbDoubaoMeBox"', 'id="kbDoubaoAiBox"',
                       'id="kbDoubaoMinBtn"', 'id="kbDoubaoPill"', 'id="kbDoubaoPillTimer"',
                       'id="kbDoubaoScene"', 'id="kbDoubaoVoice"',
                       'id="kbDoubaoStartBtn"', 'id="kbDoubaoHangBtn"',
                       'id="kbDocHead"', 'id="kbDocTitle"', 'id="kbDocExt"',
                       'id="kbDocMeta"', 'id="kbDocBadges"',
                       'id="kbBackTop"', 'id="kbDocBack"',
                       'id="kbLabelPop"',
                       'id="kbSideShow"', 'id="kbReindexBtn"',
                       'id="kbRegenBtn"', 'id="kbDeleteBtn"',
                       'id="kbDrop"', 'id="kbUrlInput"', 'id="kbUrlBtn"',
                       'id="kbMap"', 'id="kbAskInput"',
                       'id="kbAskMode"', '<select id="kbAskMode"',
                       '<option value="doc">当前材料</option>',
                       '<option value="web">联网搜索</option>',
                       'id="kbAskBtn"', 'class="btn btn-main ask-send-btn"',
                       'id="kbModelSwitch"', 'id="kbModelBtn"', 'id="kbModelDot"',
                       'id="kbModelCur"', 'id="kbModelPop"', 'id="kbModelTest"',
                       'id="kbModelList"', 'id="kbModelCustom"', 'id="kbModelApply"',
                       'id="kbModelMsg"',
                       'id="kbSaveMapBtn"', 'id="kbMicBtn"',
                       'id="kbFocusMenuBtn"', 'id="kbNodeMenu"', 'id="kbNodeMenuTitle"',
                       'id="kbSelMenu"', 'id="kbSelMenuText"', 'id="kbSelMenuSub"',
                       'id="kbSelAddDaily"', 'id="kbSelCopy"',
                       'id="kbSelMarkRow"', 'data-ann-color="yellow"',
                       'data-ann-color="green"', 'data-ann-color="blue"',
                       'data-ann-color="pink"',
                       'id="kbSelUnderline"', 'id="kbSelClearMark"', 'id="kbSelBold"',
                       'id="kbNodeMenuPath"', 'id="kbMenuFeynman"', 'id="kbMenuAnim"',
                       'id="kbAnimMask"', 'id="kbAnimClose"', 'id="kbAnimTitle"',
                       'id="kbAnimPath"', 'id="kbAnimBody"', 'id="kbMenuNote"',
                       'id="kbMenuNoteLabel"', 'id="kbMenuNoteSub"', 'id="kbMenuStudy"',
                       'id="kbMenuBranch"', 'id="kbFeynMask"', 'id="kbFeynBody"',
                       'id="kbFeynClose"', 'id="kbFeynTitle"', 'id="kbFeynPath"',
                       'id="kbFeynStep1"', 'id="kbFeynStep2"', 'id="kbFeynStep3"',
                       'id="kbFullChatBtn"', 'id="kbFullChatCloseBtn"',
                       'id="kbSourceBtn"', 'id="kbSourcePane"',
                       'id="kbSourceMeta"', 'id="kbSourceBody"',
                       'id="kbSourceBackBtn"', 'id="kbFullSourceCloseBtn"',
                       'id="kbSourceFullBtn"', 'id="kbSourceFullMask"',
                       'id="kbSourceFullCard"', 'id="kbSourceFullTitle"',
                       'id="kbSourceFullMeta"', 'id="kbSourceFullMain"',
                       'id="kbSourceFullBody"', 'id="kbSourceFullToc"',
                       'id="kbSourceFullClose"',
                       'id="kbAskHelperBtn"', 'id="kbAskPane"', 'id="kbAskBody"',
                       'id="kbAskBackBtn"', 'id="kbFullAskCloseBtn"',
                       'id="kbAskHubBtn"', 'id="kbAskHubMask"', 'id="kbAskHubCard"',
                       'id="kbAskHubClose"', 'data-askhub-tab="why"',
                       'data-askhub-tab="soc"', 'data-askhub-tab="fp"',
                       'id="kbAskHubFrameWhy"', 'id="kbAskHubFrameSoc"',
                       'id="kbAskHubFrameFp"', 'allow="microphone"',
                       'id="kbNotesBtn"', 'id="kbNotePane"', 'id="kbNoteMeta"',
                       'id="kbNoteBody"', 'id="kbNoteNewInput"', 'id="kbNoteNewState"',
                       'id="kbNoteAddBtn"', 'id="kbNoteBackBtn"', 'id="kbFullNoteCloseBtn"',
                       'id="kbNotesMask"', 'id="kbNotesClose"', 'id="kbNotesSearch"',
                       'id="kbNotesDocFilter"', 'id="kbNotesCount"', 'id="kbNotesList"',
                       'id="kbFeynMicBtn"', 'id="kbFeynVoiceRow"',
                       'id="kbSegMap"', 'id="kbSegGraph"', 'id="kbGraphTools"',
                       'id="kbGraph"', 'id="kbGraphSearch"', 'id="kbGraphLegend"',
                       'id="kbGraphScopeBtn"', 'id="kbGraphBackBtn"',
                       'id="kbEntityCard"', 'id="kbTabGraph"',
                       'id="kbMasteryCount"', 'id="kbOnlyWeakBtn"',
                       'id="kbBranchOnlyBtn"', 'aria-pressed="false">单分支</button>',
                       'class="tool-btn map-only hide" id="kbMapCollapseBtn"',
                       'id="kbRecallBtn"', 'id="kbRecallResetBtn"',
                       'id="kbNodePanel"', 'id="kbNodeBody"', 'id="kbNodeClose"',
                       'id="kbNodeFontBar"', 'data-node-font="normal"',
                       'data-node-font="large"', 'data-node-font="xlarge"',
                       'class="np-topbar"', 'id="kbNodeMarkBar"',
                       'data-node-ann-color="yellow"', 'data-node-ann-color="green"',
                       'data-node-ann-color="blue"', 'data-node-ann-color="pink"',
                       'id="kbNodeAnnBold"', 'id="kbNodeAnnUnderline"',
                       'id="kbNodeAnnClear"',
                       'id="kbSourceMarkBar"', 'data-source-ann-color="yellow"',
                       'data-source-ann-color="green"', 'data-source-ann-color="blue"',
                       'data-source-ann-color="pink"',
                       'id="kbSourceAnnBold"', 'id="kbSourceAnnUnderline"',
                       'id="kbSourceAnnClear"',
                       'id="kbMapBox"', 'id="kbMapScroll"',
                       'id="kbMapBar"', 'id="kbMapBarLeft"', 'id="kbMapBarTools"',
                       'id="kbMapMoreBtn"', 'id="kbMapMore"',
                       'accept=".txt,.md,.markdown,.html,.htm,.pdf,.docx,.xlsx,.xls"',
                       'quick-ai.js?v=3'):
            self.assertIn(needle, html)
        self.assertNotIn('logo-sub', html)
        self.assertNotIn('side-head-title', html)
        self.assertNotIn('id="kbStatus"', html)
        self.assertNotIn('id="kbFocusChip"', html)
        self.assertNotIn('kbToggleBranchBtn', html)
        self.assertNotIn('kbFocusClear', html)
        self.assertNotIn('上传文档 → 自动生成导图 → 点节点聚焦提问', html)
        # 当前文档信息在顶栏里，不再单独占一行文档头卡片
        self.assertLess(html.index('id="kbDocHead"'), html.index('id="kbLayout"'))
        self.assertGreater(html.index('id="kbDocHead"'), html.index('<header class="top">'))
        # 展开文档栏按钮放在顶栏独立位置，不跟着文档头一起隐藏（空文档 / 全屏退出后也能恢复）
        self.assertIn('aria-controls="kbSide"', html)
        self.assertGreater(html.index('id="kbSideShow"'), html.index('<header class="top">'))
        self.assertLess(html.index('id="kbSideShow"'), html.index('id="kbDocHead"'))
        # 导图工具栏：全屏按钮常显在左侧（原「存到我的导图」位置），
        # 「存到我的导图」放到工具栏末尾，空间不足时优先收进「⋯」下拉
        self.assertLess(html.index('id="kbAskHelperBtn"'), html.index('id="kbAskHubBtn"'))
        # 原文全屏阅读：大纲在左侧，正文在右侧
        self.assertLess(html.index('id="kbSourceFullToc"'), html.index('id="kbSourceFullMain"'))
        self.assertLess(html.index('id="kbSourceFullBtn"'), html.index('id="kbSourceMarkBar"'))
        self.assertLess(html.index('id="kbAskHubBtn"'), html.index('id="kbMapFullBtn"'))
        self.assertLess(html.index('id="kbMapFullBtn"'), html.index('id="kbMapBarTools"'))
        self.assertLess(html.index('id="kbFullChatBtn"'), html.index('id="kbSaveMapBtn"'))
        self.assertLess(html.index('id="kbSaveMapBtn"'), html.index('id="kbSavedLink"'))
        self.assertLess(html.index('id="kbSavedLink"'), html.index('id="kbMapMoreBtn"'))
        # 文档头里的「返回工具箱」紧挨着重建向量 / 重新生成导图 / 删除文档按钮
        self.assertGreater(html.index('id="kbDocBack"'), html.index('id="kbDocBadges"'))
        self.assertLess(html.index('id="kbDocBack"'), html.index('id="kbReindexBtn"'))
        self.assertLess(html.index('id="kbReindexBtn"'), html.index('id="kbRegenBtn"'))
        self.assertLess(html.index('id="kbRegenBtn"'), html.index('id="kbDeleteBtn"'))
        # 左栏两个页签：上传面板只放上传 / 导入，文件面板放文件夹与未分类文档
        self.assertLess(html.index('id="kbSideTabUpload"'), html.index('id="kbSideTabFiles"'))
        self.assertLess(html.index('id="kbSideTabFiles"'), html.index('id="kbSideToggle"'))
        self.assertLess(html.index('id="kbSideTop"'), html.index('id="kbSideTabUpload"'))
        self.assertLess(html.index('id="kbSidePaneUpload"'), html.index('id="kbDrop"'))
        self.assertLess(html.index('id="kbDrop"'), html.index('id="kbSidePaneFiles"'))
        self.assertLess(html.index('id="kbSidePaneFiles"'), html.index('id="kbFolders"'))
        self.assertLess(html.index('id="kbSidePaneFiles"'), html.index('id="kbDocs"'))
        self.assertLess(html.index('id="kbSidePaneFiles"'), html.index('id="kbNotesBtn"'))
        # asr.js / voice.js 必须排在 kb.js 前面，kb.js 启动时才能绑定语音按钮
        self.assertLess(html.index('/static/asr.js'), html.index('/static/kb.js'))
        self.assertLess(html.index('/static/voice.js'), html.index('/static/kb.js'))
        self.assertLess(html.index('/static/realtime-call.js'), html.index('/static/kb.js'))

    def test_fullscreen_chat_and_feyn_voice_assets(self):
        with open(os.path.join(_BASE, 'static', 'kb.js'), encoding='utf-8') as f:
            js = f.read()
        self.assertIn('kb-full-chat-off', js)
        self.assertIn('function setFullChat', js)
        self.assertIn('function bindFeynMic', js)
        self.assertIn('kbFeynMicBtn', js)
        self.assertIn('onText', js)
        self.assertIn('function setRightMode', js)
        self.assertIn('function ensureSourceLoaded', js)
        self.assertIn('function syncSourceFocus', js)
        self.assertIn('function findSourceRange', js)
        self.assertIn('function scrollSourceHit', js)
        self.assertIn('function sourceRenderContent', js)
        self.assertIn('function sourceHeadingOf', js)
        self.assertIn('function sourceInline', js)
        self.assertIn('source-table', js)
        self.assertIn('source-mark', js)
        self.assertIn('kbSourceHit', js)
        self.assertIn('function addSelectionToDaily', js)
        self.assertIn('function showSelMenu', js)
        self.assertIn('function onSelContextMenu', js)
        self.assertIn('function todayDayStr', js)
        self.assertIn('function copySelectedText', js)
        self.assertIn('/notes/api/notes', js)
        self.assertIn('FormData', js)
        self.assertIn('kbSelAddDaily', js)
        self.assertIn('SEL_SCOPE_SEL', js)
        self.assertIn('function ensureAnnotationsLoaded', js)
        self.assertIn('function applyAnnotations', js)
        self.assertIn('function buildSelAnchor', js)
        self.assertIn('function applyAnnotationColor', js)
        self.assertIn('function applyAnnotationUnderline', js)
        self.assertIn('function applyAnnotationBold', js)
        self.assertIn('function clearSelectionMarks', js)
        self.assertIn('function captureNodeSelection', js)
        self.assertIn('function syncNodeMarkBar', js)
        self.assertIn('function clearNodeSelection', js)
        self.assertIn('function syncSourceMarkBar', js)
        self.assertIn('function clearSourceSelection', js)
        self.assertIn('function capturePaneSelection', js)
        self.assertIn('function bindPaneMarkBar', js)
        self.assertIn('function bindPaneSelEvents', js)
        self.assertIn('sourceSelAnchor', js)
        self.assertIn('kbSourceMarkBar', js)
        self.assertIn('kbSourceAnnBold', js)
        self.assertIn('kbSourceAnnUnderline', js)
        self.assertIn('kbSourceAnnClear', js)
        self.assertIn('data-source-ann-color', js)
        self.assertIn('nodeSelAnchor', js)
        self.assertIn('kbNodeMarkBar', js)
        self.assertIn('kbNodeAnnBold', js)
        self.assertIn('kbNodeAnnUnderline', js)
        self.assertIn('kbNodeAnnClear', js)
        self.assertIn('data-node-ann-color', js)
        self.assertIn('kbSelBold', js)
        self.assertIn('ann-bold', js)
        self.assertIn('kb-ann', js)
        self.assertIn('data-ann', js)
        self.assertIn('/annotations', js)
        self.assertIn('np-src-body source-rendered', js)
        self.assertIn('function syncAskModeUI', js)
        self.assertIn('function setAskMode', js)
        self.assertIn('ASK_MODE_KEY', js)
        self.assertIn('function setSideOff', js)
        self.assertIn('kb-side-off', js)
        self.assertIn('function startRenameDoc', js)
        self.assertIn('function renderFolders', js)
        self.assertIn('function renderFolderTarget', js)
        self.assertIn('function openFolderModal', js)
        self.assertIn('function closeFolderModal', js)
        self.assertIn('function renderFolderModal', js)
        self.assertIn('function submitNewFolder', js)
        self.assertIn('function startRenameFolder', js)
        self.assertIn('function deleteFolder', js)
        self.assertIn('function moveDocToFolder', js)
        self.assertIn('function deleteDocById', js)
        self.assertIn('folderId', js)
        self.assertIn('kbFolderTarget', js)
        self.assertIn('kbFolderMask', js)
        self.assertIn('kbFolderUploadBtn', js)
        self.assertIn('function setSideTab', js)
        self.assertIn('function syncSideTab', js)
        self.assertIn('function readSideTab', js)
        self.assertIn("SIDE_TAB_KEY = 'tb_kb_side_tab'", js)
        self.assertIn('kbSideTabUpload', js)
        self.assertIn('kbSideTabFiles', js)
        self.assertIn('kbSidePaneUpload', js)
        self.assertIn('kbSidePaneFiles', js)
        self.assertIn('doc-move-row', js)
        self.assertIn('doc-move-select', js)
        self.assertIn('function folderIcon', js)
        self.assertIn('folder-ico-svg', js)
        self.assertIn('kbDocsTitle', js)
        self.assertIn('kbDocsLabel', js)
        self.assertIn('请先在「文件列表」新建文件夹', js)
        self.assertNotIn('📁', js)
        self.assertIn("method: 'PATCH'", js)
        self.assertIn('doc-item-edit', js)
        self.assertIn('doc-item-input', js)
        self.assertNotIn('positionNodePanel', js)
        self.assertNotIn('nodePanelAnchor', js)
        self.assertNotIn('chartNodeScreenY', js)
        self.assertIn('function applyChartWidth', js)
        self.assertIn('CHART_MIN_GAP', js)
        self.assertIn('function wrapLabelText', js)
        self.assertIn('if (text.length <= LABEL_FULL_MAX) { return text; }', js)
        self.assertIn('function chartMaxLabelLines', js)
        self.assertIn('function chartLabelMetrics', js)
        self.assertIn('function chartGapNeed', js)
        self.assertIn('function chartForkPos', js)
        self.assertIn('FORK_POS_MAX', js)
        self.assertIn('function showLabelPop', js)
        self.assertIn('function closeLabelPop', js)
        self.assertIn('chartTrunc', js)
        self.assertIn('function syncBackLink', js)
        self.assertIn('kbDocBack', js)
        self.assertIn('chartWide', js)
        self.assertNotIn('meta.push(d.filename)', js)
        self.assertIn('function initMapBar', js)
        self.assertIn('function refreshMapBar', js)
        self.assertIn('function scheduleMapBar', js)
        self.assertIn('function toggleMapMore', js)
        self.assertIn('function closeMapMore', js)
        self.assertIn('map-bar-empty', js)
        self.assertIn('kbMapMoreBtn', js)
        self.assertIn('kbMapMore', js)
        self.assertIn('function readNodeFont', js)
        self.assertIn('function syncNodeFontUI', js)
        self.assertIn('function setNodeFont', js)
        self.assertIn('tb_kb_node_font', js)
        self.assertIn('data-node-font', js)
        self.assertIn('联网搜索', js)
        self.assertIn('正在联网搜索并思考', js)
        self.assertIn('打开原网页', js)
        self.assertIn('/source', js)
        self.assertIn('kbSourcePane', js)
        self.assertIn('function ensureNotesLoaded', js)
        self.assertIn('function renderNotePane', js)
        self.assertIn('function openNotesModal', js)
        self.assertIn('function loadNotesIndex', js)
        self.assertIn('function confirmRebind', js)
        self.assertIn('function submitNewNote', js)
        self.assertIn('/notes', js)
        self.assertIn('kbNotePane', js)
        self.assertIn('kbNotesMask', js)
        self.assertIn('function ensureAskHelperLoaded', js)
        self.assertIn('function generateAskHelper', js)
        self.assertIn('function renderAskPane', js)
        self.assertIn('function renderAskCard', js)
        self.assertIn('function saveAskAnswerNow', js)
        self.assertIn('function toggleAskStatus', js)
        self.assertIn('function submitAskNewQuestion', js)
        self.assertIn('function randomAskQuestion', js)
        self.assertIn('function openAskHelper', js)
        self.assertIn('function openNodeAnim', js)
        self.assertIn('function renderNodeAnim', js)
        self.assertIn('function launchNodeAnim', js)
        self.assertIn('function fetchNodeAnimScript', js)
        self.assertIn('tb_kb_animation_brief', js)
        self.assertIn('/node-animation', js)
        self.assertIn('/video-gen?tab=animation&from=kb&auto=1', js)
        self.assertIn('kbAnimMask', js)
        self.assertIn('kbAnimScriptInput', js)
        self.assertIn('/ask-helper', js)
        self.assertIn('kbAskPane', js)
        self.assertIn('kbAskBody', js)
        self.assertIn('kbAskHelperBtn', js)
        self.assertIn('function askHubNodePrefill', js)
        self.assertIn('function askHubUrl', js)
        self.assertIn('function showAskHubTab', js)
        self.assertIn('function openAskHub', js)
        self.assertIn('function closeAskHub', js)
        self.assertIn('kbAskHubBtn', js)
        self.assertIn('kbAskHubMask', js)
        self.assertIn('function renderSourceFull', js)
        self.assertIn('function openSourceFull', js)
        self.assertIn('function closeSourceFull', js)
        self.assertIn('function buildSourceFullToc', js)
        self.assertIn('function syncSourceFullActive', js)
        self.assertIn('function sourceFullTocClick', js)
        self.assertIn('kbSourceFullBtn', js)
        self.assertIn('kbSourceFullMask', js)
        self.assertIn('kbSourceFullBody', js)
        self.assertIn('kbSourceFullMain', js)
        self.assertIn('kbSourceFullToc', js)
        self.assertIn('sourcefull-toc-item', js)
        self.assertIn('kbSourceFullH', js)
        self.assertIn('function buildAutoSourceToc', js)
        self.assertIn('function sourceTocSnippet', js)
        self.assertIn('kbSourceAutoH', js)
        self.assertIn('sourcefull-toc-note', js)
        self.assertIn('function buildStoredSourceToc', js)
        self.assertIn('function findSourceBlockByOffset', js)
        self.assertIn('function buildSourceTocTree', js)
        self.assertIn('function sourceFullTocNode', js)
        self.assertIn('sourcefull-toc-toggle', js)
        self.assertIn('sourcefull-toc-kids', js)
        self.assertIn('function initKbModelSwitch', js)
        self.assertIn('function mdBlocks(container, text, known)', js)
        self.assertIn('function mdInline(parent, text, known)', js)
        self.assertIn('function renderAnswer(container, text, citations)', js)
        self.assertIn("mdCitationBtn(citeM[1])", js)
        self.assertIn('md-pre-code', js)
        self.assertIn('function syncChartFocus(id)', js)
        self.assertIn("if (opts.redraw || needRedraw) { drawChart(); } else { syncChartFocus(id); }", js)
        self.assertIn('function chartLayoutSig()', js)
        self.assertIn('var keepView = null;', js)
        self.assertIn('restoreScroll();', js)
        self.assertIn("setFocus(id, { force: true, redraw: true })", js)
        self.assertIn('function toggleBranchOnly()', js)
        self.assertIn('function inBranchOnly(id)', js)
        self.assertIn('function updateBranchOnlyUI()', js)
        self.assertIn('function expandBranchSubtree(id)', js)
        self.assertIn("S.branchOnlyId = id;", js)
        self.assertIn("if (S.onlyWeak || S.branchOnlyId) { return (S.filterTree && S.filterTree.roots) || []; }", js)
        self.assertIn("branchOnlyBtn.addEventListener('click', toggleBranchOnly)", js)
        with open(os.path.join(_BASE, 'static', 'kb.css'), encoding='utf-8') as f:
            kbcss = f.read()
        self.assertIn('.msg.bot .bubble .md-list{', kbcss)
        self.assertIn('.chat-head-acts{display:flex;align-items:center;gap:4px;flex-wrap:wrap;justify-content:flex-end;margin-left:auto}', kbcss)
        self.assertIn('.msg.bot .bubble .md-code{', kbcss)
        with open(os.path.join(_BASE, 'static', 'focus-widget.js'), encoding='utf-8') as f:
            fw = f.read()
        self.assertNotIn('var HIDDEN = true', fw)
        self.assertIn("document.getElementById('kbFocusDock')", fw)
        self.assertIn('.fw-wrap.embed{position:relative;width:56px;height:56px;display:block;line-height:0}', fw)
        self.assertIn('.fw-wrap.embed .knob{position:absolute;inset:0;width:56px;height:56px;cursor:grab;touch-action:none;', fw)
        self.assertIn('radial-gradient(circle at 32% 25%,#ff8f80 0%,#f25448 45%,#d6382c 100%)', fw)
        self.assertIn('function onDockDown(e)', fw)
        self.assertIn('function onDockMove(e)', fw)
        self.assertIn("var KB_POS_KEY = 'tb_kb_focus_pos_v1'", fw)
        self.assertIn("el.knob.addEventListener('pointerdown', onDockDown)", fw)
        self.assertIn('function placeEmbedPanel()', fw)
        self.assertIn("wrap.classList.add('align-right')", fw)
        self.assertIn("host.id = EMBED ? 'kb-focus-widget' : 'tb-focus-widget'", fw)
        self.assertIn('/api/model/state', js)
        self.assertIn('/api/model/select', js)
        self.assertIn('/api/model/test', js)
        self.assertIn('data-src-start', js)
        self.assertIn('data.toc', js)
        self.assertIn('来自 PDF 书签目录', js)
        self.assertIn('chapter|part|book|section', js)
        self.assertIn('kbAskHubFrameWhy', js)
        self.assertIn('kbAskHubFrameSoc', js)
        self.assertIn('kbAskHubFrameFp', js)
        self.assertIn('kb-askhub-handoff', js)
        self.assertIn('kb-askhub-prefill', js)
        self.assertIn('kb-askhub-close', js)
        self.assertIn('embed=1&host=kb', js)
        self.assertIn("from: 'kb'", js)
        self.assertIn('function initDoubao', js)
        self.assertIn('function bindDoubao', js)
        self.assertIn('function doubaoMinimize', js)
        self.assertIn('function doubaoOnState', js)
        self.assertIn('/voice-chat/api/scenes', js)
        self.assertIn('/voice-chat/api/voices', js)
        self.assertIn('TBRealtime.create', js)
        self.assertIn('kbDoubaoMask', js)
        self.assertIn('kbDoubaoPill', js)
        self.assertNotIn('innerHTML', js)
        with open(os.path.join(_BASE, 'static', 'kb.css'), encoding='utf-8') as f:
            css = f.read()
        self.assertIn('body.kb-full .work{grid-template-columns:minmax(0,1fr) clamp(300px,27vw,380px)', css)
        self.assertIn('body.kb-full.kb-full-chat-off .chat-card{display:none!important}', css)
        self.assertIn('.feyn-voice{', css)
        self.assertIn('.kb-anim-meta{', css)
        self.assertIn('.kb-anim-warn{', css)
        self.assertIn('.kb-anim-textarea{', css)
        self.assertIn('.ask-mode-select select{', css)
        self.assertIn('.map-card{position:relative;padding:10px 12px 9px;', css)
        self.assertIn('.kb-focus-dock{position:absolute;left:12px;bottom:12px;z-index:8;line-height:0}', css)
        self.assertIn('position:absolute;left:0;right:auto;bottom:calc(100% + 8px);top:auto;z-index:150;', css)
        self.assertIn('.composer-bar{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:nowrap}', css)
        self.assertIn('.kb-sel-menu{', css)
        self.assertIn('.cite-link{', css)
        self.assertIn('body.kb-side-off #kbSideShow{display:inline-flex}', css)
        self.assertIn('body.kb-side-off #kbSideShow,#kbSideShow{display:none}', css)
        self.assertIn('.doc-item-edit{', css)
        self.assertIn('.doc-item-input{', css)
        self.assertIn('.doc-head-main{min-width:0;flex:1 1 260px;display:flex;align-items:center;gap:8px}', css)
        self.assertIn('.top .doc-meta{margin-top:0}', css)
        self.assertIn('height:36px;padding:0 12px', css)
        self.assertIn('.top .doc-head{flex-basis:100%;order:3;height:auto;padding:8px 12px}', css)
        self.assertIn('.map-scroll{', css)
        self.assertIn('.map-bar{', css)
        self.assertIn('flex-wrap:nowrap', css)
        self.assertIn('.map-more-pop{', css)
        self.assertIn('.map-more-btn{', css)
        self.assertIn('.map-bar-empty', css)
        self.assertIn('.mastery-count:empty{display:none}', css)
        self.assertIn('.map-box.graph-mode .map-scroll{display:none}', css)
        self.assertIn('.node-panel{', css)
        self.assertIn('position:absolute;z-index:4;top:0;right:10px;bottom:10px;', css)
        self.assertIn('.node-panel{top:auto!important;bottom:8px!important;', css)
        self.assertIn('.np-fontbar{', css)
        self.assertIn('.np-font-btn{', css)
        self.assertIn('--np-scale:1', css)
        self.assertIn('.node-panel[data-font="large"]{--np-scale:1.16}', css)
        self.assertIn('.node-panel[data-font="xlarge"]{--np-scale:1.34}', css)
        self.assertIn('calc(12px * var(--np-scale))', css)
        self.assertIn('.source-pane{', css)
        self.assertIn('.source-rendered{', css)
        self.assertIn('.source-rendered h1{', css)
        self.assertIn('.source-rendered .source-table{', css)
        self.assertIn('.source-mark{', css)
        self.assertIn('.kb-ann{', css)
        self.assertIn('.kb-ann.ann-yellow{', css)
        self.assertIn('.kb-ann.ann-underline{', css)
        self.assertIn('.kb-ann.ann-bold{', css)
        self.assertIn('.np-topbar{', css)
        self.assertIn('.np-markbar{', css)
        self.assertIn('.np-swatch{', css)
        self.assertIn('.np-mark-btn{', css)
        self.assertIn('.source-pane > .chat-head{', css)
        self.assertIn('.source-markbar{', css)
        self.assertIn('.askhub-mask{', css)
        self.assertIn('.askhub-modal{', css)
        self.assertIn('.askhub-tabs{', css)
        self.assertIn('.askhub-tab{', css)
        self.assertIn('.askhub-frame{', css)
        self.assertIn('.source-full-btn{', css)
        self.assertIn('.sourcefull-mask{', css)
        self.assertIn('.sourcefull-modal{', css)
        self.assertIn('.sourcefull-body{', css)
        self.assertIn('.sourcefull-toc{', css)
        self.assertIn('grid-template-columns:260px minmax(0,1fr)', css)
        self.assertIn('.sourcefull-toc-note{', css)
        self.assertIn('.sourcefull-toc-toggle{', css)
        self.assertIn('.sourcefull-toc-kids{', css)
        self.assertIn('.kb-model-switch .model-btn{', css)
        self.assertIn('.kb-model-switch .model-pop{', css)
        self.assertIn('.ask-send-btn{', css)
        self.assertIn('.sourcefull-toc-item{', css)
        self.assertIn('.source-rendered.sourcefull-content{', css)
        self.assertIn('.nm-mark{', css)
        self.assertIn('.nm-swatch{', css)
        self.assertIn('.nm-mark-btn{', css)
        self.assertIn('.np-src-body.source-rendered{', css)
        self.assertIn('.chat-card.source-mode > .chat-head', css)
        self.assertIn('.note-pane{', css)
        self.assertIn('.note-card{', css)
        self.assertIn('.chat-card.note-mode > .chat-head', css)
        self.assertIn('.notes-entry{', css)
        self.assertIn('.notes-modal{', css)
        self.assertIn('.notes-item.orphan', css)
        self.assertIn('.ask-pane{', css)
        self.assertIn('.chat-card.ask-mode > .chat-head', css)
        self.assertIn('.ask-summary{', css)
        self.assertIn('.ask-card{', css)
        self.assertIn('.ask-answer{', css)
        self.assertIn('.ask-chip{', css)
        self.assertIn('.ask-add-box{', css)
        self.assertIn('body.kb-full .ask-body{max-height:none}', css)
        self.assertIn('.focus-menu-mobile{display:none}', css)
        self.assertIn('.doubao-top-btn{', css)
        self.assertIn('.doubao-card{', css)
        self.assertIn('.doubao-orb{', css)
        self.assertIn('.doubao-pill{', css)
        self.assertIn('body.kb-full .doubao-full-btn', css)
        self.assertIn('body.kb-doubao-open{overflow:hidden}', css)
        self.assertIn('.upload-target{', css)
        self.assertIn('.folders{', css)
        self.assertIn('.folder-item{', css)
        self.assertIn('.folder-act{', css)
        self.assertIn('.folder-modal{', css)
        self.assertIn('body.kb-folder-open{overflow:hidden}', css)
        self.assertIn('.folder-doc{', css)
        self.assertIn('.folder-doc-move{', css)
        self.assertIn('.folder-ico{', css)
        self.assertIn('.folder-ico-svg{', css)
        self.assertIn('.side-tabs{', css)
        self.assertIn('.side-tab{', css)
        self.assertIn('.side-tab.on{', css)
        self.assertIn('.side-pane{', css)
        self.assertIn('.side-pane-upload{', css)
        self.assertIn('.side-pane-files{', css)
        self.assertIn('.doc-move-row{', css)
        self.assertIn('.doc-move-select{', css)

    def test_vectors_rebuild_endpoint(self):
        resp = self.client.post('/kb/api/vectors/rebuild')
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['backend'], 'sqlite')

    def test_clear_messages(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        self.assertEqual(self.client.get('/kb/api/docs/%s/messages' % doc_id).json()['messages'], [])
        self.assertEqual(self.client.delete('/kb/api/docs/%s/messages' % doc_id).status_code, 200)

    def test_old_kb_db_migrates_folder_column(self):
        path = os.path.join(self.tmp, 'old.db')
        old = sqlite3.connect(path)
        old.execute(
            "CREATE TABLE kb_docs(id TEXT PRIMARY KEY, user TEXT NOT NULL, title TEXT NOT NULL, "
            "filename TEXT NOT NULL, ext TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, "
            "text TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0, "
            "char_count INTEGER NOT NULL DEFAULT 0, chunk_count INTEGER NOT NULL DEFAULT 0, "
            "source_url TEXT NOT NULL DEFAULT '', "
            "embed_status TEXT NOT NULL DEFAULT 'skipped', embed_error TEXT NOT NULL DEFAULT '', "
            "embed_model TEXT NOT NULL DEFAULT '', embed_dim INTEGER NOT NULL DEFAULT 0, "
            "map_title TEXT NOT NULL DEFAULT '', map_json TEXT NOT NULL DEFAULT '', "
            "map_nodes INTEGER NOT NULL DEFAULT 0, map_status TEXT NOT NULL DEFAULT 'pending', "
            "map_error TEXT NOT NULL DEFAULT '', map_model TEXT NOT NULL DEFAULT '', "
            "map_updated_at TEXT NOT NULL DEFAULT '', map_saved_record INTEGER NOT NULL DEFAULT 0, "
            "created_at TEXT NOT NULL, updated_at TEXT NOT NULL)")
        old.commit()
        old.close()
        old_path = os.environ['TB_DB_PATH']
        os.environ['TB_DB_PATH'] = path
        storage._ready = False
        try:
            conn = storage.connect()
            try:
                cols = {row[1] for row in conn.execute('PRAGMA table_info(kb_docs)')}
                self.assertIn('folder_id', cols)
                self.assertIsNotNone(conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_folders'").fetchone())
                self.assertIsNotNone(conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='index' "
                    "AND name='idx_kb_docs_folder'").fetchone())
            finally:
                conn.close()
        finally:
            storage._ready = False
            os.environ['TB_DB_PATH'] = old_path


class FolderApiTest(_ApiCase):
    SAMPLE = DocsApiTest.SAMPLE

    def _create_folder(self, name='算法'):
        resp = self.client.post('/kb/api/folders', json={'name': name})
        self.assertEqual(resp.status_code, 201, resp.text)
        return resp.json()['folder']

    def _folders(self):
        resp = self.client.get('/kb/api/folders')
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()

    def test_folder_crud_listing_and_validation(self):
        data = self._folders()
        self.assertTrue(data['ok'])
        self.assertEqual(data['folders'], [])
        self.assertEqual(data['folderMax'], 50)
        f1 = self._create_folder('  算法   笔记  ')
        self.assertEqual(f1['name'], '算法 笔记')
        self.assertEqual(f1['docCount'], 0)
        self.assertTrue(f1['id'])
        f2 = self._create_folder('第二')
        listing = self._folders()
        self.assertEqual([x['id'] for x in listing['folders']], [f1['id'], f2['id']])
        self.assertEqual(listing['folders'][0]['docCount'], 0)
        self.assertIn('createdAt', f1)
        self.assertIn('updatedAt', f1)

        resp = self.client.patch('/kb/api/folders/%s' % f1['id'], json={'name': ' 新 名字 '})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['folder']['name'], '新 名字')

        dup = self.client.post('/kb/api/folders', json={'name': '新 名字'})
        self.assertEqual(dup.status_code, 409)
        self.assertFalse(dup.json()['ok'])
        dup2 = self.client.patch('/kb/api/folders/%s' % f2['id'], json={'name': '新 名字'})
        self.assertEqual(dup2.status_code, 409)
        same = self.client.patch('/kb/api/folders/%s' % f1['id'], json={'name': '新 名字'})
        self.assertEqual(same.status_code, 200, same.text)

        for bad in ({'name': '   '}, {'name': '字' * 41}, {'name': 123}, {}):
            self.assertEqual(self.client.post('/kb/api/folders', json=bad).status_code, 400, bad)
            self.assertEqual(
                self.client.patch('/kb/api/folders/%s' % f1['id'], json=bad).status_code, 400, bad)

        self.assertEqual(
            self.client.patch('/kb/api/folders/nope', json={'name': 'x'}).status_code, 404)
        self.assertEqual(self.client.delete('/kb/api/folders/nope').status_code, 404)

        resp = self.client.delete('/kb/api/folders/%s' % f2['id'])
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['moved'], 0)
        self.assertEqual([x['id'] for x in self._folders()['folders']], [f1['id']])

    def test_folder_limit(self):
        self._create_folder('一')
        with mock.patch.object(kb, 'FOLDER_MAX', 2):
            self._create_folder('二')
            resp = self.client.post('/kb/api/folders', json={'name': '三'})
        self.assertEqual(resp.status_code, 409)
        self.assertIn('最多创建', resp.json()['message'])

    def test_upload_import_and_move_documents(self):
        f1 = self._create_folder('资料')
        f2 = self._create_folder('归档')
        d1 = self._upload(self.SAMPLE, 'a.md', folder_id=f1['id'])['doc']
        self.assertEqual(d1['folderId'], f1['id'])
        d2 = self._upload(self.SAMPLE, 'b.md')['doc']
        self.assertEqual(d2['folderId'], '')
        listing = self.client.get('/kb/api/docs').json()
        self.assertEqual({x['id']: x['docCount'] for x in listing['folders']},
                         {f1['id']: 1, f2['id']: 0})

        bad = self.client.post('/kb/api/docs', files={'file': ('c.md', self.SAMPLE)},
                               data={'folderId': 'nope'})
        self.assertEqual(bad.status_code, 404)
        self.assertEqual(len(self.client.get('/kb/api/docs').json()['docs']), 2)

        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                mock.patch.object(kb.requests, 'get',
                                  return_value=_WebResp(200, UrlImportApiTest.PAGE.encode('utf-8'))):
            resp = self.client.post('/kb/api/docs/from-url',
                                    json={'url': 'https://example.com/a', 'folderId': f1['id']})
        self.assertEqual(resp.status_code, 201, resp.text)
        d3 = resp.json()['doc']
        self.assertEqual(d3['folderId'], f1['id'])

        with mock.patch.object(kb.socket, 'getaddrinfo', return_value=_PUBLIC_V4), \
                mock.patch.object(kb.requests, 'get') as mget:
            resp = self.client.post('/kb/api/docs/from-url',
                                    json={'url': 'https://example.com/b', 'folderId': 'nope'})
        self.assertEqual(resp.status_code, 404)
        self.assertFalse(mget.called)

        resp = self.client.patch('/kb/api/docs/%s' % d2['id'], json={'folderId': f1['id']})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['doc']['folderId'], f1['id'])

        resp = self.client.patch('/kb/api/docs/%s' % d2['id'], json={'title': '改名'})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['doc']['title'], '改名')
        self.assertEqual(resp.json()['doc']['folderId'], f1['id'])

        resp = self.client.patch('/kb/api/docs/%s' % d2['id'],
                                 json={'title': '又改名', 'folderId': f2['id']})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['doc']['title'], '又改名')
        self.assertEqual(resp.json()['doc']['folderId'], f2['id'])

        resp = self.client.patch('/kb/api/docs/%s' % d2['id'], json={'folderId': ''})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['doc']['folderId'], '')
        counts = {x['id']: x['docCount'] for x in self._folders()['folders']}
        self.assertEqual(counts[f1['id']], 2)
        self.assertEqual(counts[f2['id']], 0)

        resp = self.client.patch('/kb/api/docs/%s' % d1['id'], json={'folderId': 123})
        self.assertEqual(resp.status_code, 400)
        resp = self.client.patch('/kb/api/docs/%s' % d1['id'], json={'folderId': 'nope'})
        self.assertEqual(resp.status_code, 404)
        resp = self.client.patch('/kb/api/docs/%s' % d1['id'], json={})
        self.assertEqual(resp.status_code, 400)

    def test_delete_folder_moves_docs_to_uncategorized(self):
        f = self._create_folder('待删')
        d1 = self._upload(self.SAMPLE, 'a.md', folder_id=f['id'])['doc']
        d2 = self._upload(self.SAMPLE, 'b.md', folder_id=f['id'])['doc']
        d3 = self._upload(self.SAMPLE, 'c.md')['doc']
        self.assertEqual(self._count('kb_chunks', d1['id']), d1['chunkCount'])

        resp = self.client.delete('/kb/api/folders/%s' % f['id'])
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['moved'], 2)

        listing = self.client.get('/kb/api/docs').json()
        self.assertEqual(listing['folders'], [])
        self.assertEqual(len(listing['docs']), 3)
        by_id = {d['id']: d for d in listing['docs']}
        for doc_id in (d1['id'], d2['id'], d3['id']):
            self.assertEqual(by_id[doc_id]['folderId'], '')
        for doc_id in (d1['id'], d2['id']):
            detail = self._doc(doc_id)
            self.assertEqual(detail['folderId'], '')
            self.assertIn('机器学习', detail['preview'])
            self.assertEqual(self._count('kb_chunks', doc_id), 2)
            self.assertEqual(self.client.get('/kb/api/docs/%s/source' % doc_id).status_code, 200)

        f2 = self._create_folder('空')
        d4 = self._upload(self.SAMPLE, 'd.md', folder_id=f2['id'])['doc']
        self.assertEqual(self.client.delete('/kb/api/docs/%s' % d4['id']).status_code, 200)
        folders = self._folders()['folders']
        self.assertEqual(len(folders), 1)
        self.assertEqual(folders[0]['id'], f2['id'])
        self.assertEqual(folders[0]['docCount'], 0)

    def test_folder_ownership(self):
        f = self._create_folder('私密')
        d = self._upload(self.SAMPLE, folder_id=f['id'])['doc']
        self.user['name'] = 'u2'
        self.assertEqual(self._folders()['folders'], [])
        self.assertEqual(self.client.get('/kb/api/docs').json()['docs'], [])
        self.assertEqual(
            self.client.patch('/kb/api/folders/%s' % f['id'], json={'name': 'x'}).status_code, 404)
        self.assertEqual(self.client.delete('/kb/api/folders/%s' % f['id']).status_code, 404)
        bad = self.client.post('/kb/api/docs', files={'file': ('a.md', self.SAMPLE)},
                               data={'folderId': f['id']})
        self.assertEqual(bad.status_code, 404)
        own = self.client.post('/kb/api/docs',
                               files={'file': ('b.md', self.SAMPLE)}).json()['doc']
        self.assertEqual(
            self.client.patch('/kb/api/docs/%s' % own['id'], json={'title': 'x'}).status_code, 200)
        self.assertEqual(
            self.client.patch('/kb/api/docs/%s' % own['id'],
                              json={'folderId': f['id']}).status_code, 404)
        self.assertEqual(
            self.client.patch('/kb/api/docs/%s' % d['id'],
                              json={'folderId': f['id']}).status_code, 404)
        self.user['name'] = 'u1'
        folders = self._folders()['folders']
        self.assertEqual(len(folders), 1)
        self.assertEqual(folders[0]['docCount'], 1)
        self.assertEqual(self._doc(d['id'])['folderId'], f['id'])


class AnnotationsApiTest(_ApiCase):
    SAMPLE = ('# 文档\n\n## 甲\n关于甲的内容。\n\n## 乙\n关于乙的内容。\n').encode('utf-8')

    def _add(self, doc_id, **payload):
        body = {'quote': '关于甲的内容', 'prefix': '前文', 'suffix': '后文',
                'color': 'yellow', 'underline': False, 'bold': False}
        body.update(payload)
        return self.client.post('/kb/api/docs/%s/annotations' % doc_id, json=body)

    def _list(self, doc_id):
        resp = self.client.get('/kb/api/docs/%s/annotations' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()['annotations']

    def test_create_list_patch_delete(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        resp = self._add(doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        ann = resp.json()['annotation']
        self.assertEqual(ann['docId'], doc_id)
        self.assertEqual(ann['quote'], '关于甲的内容')
        self.assertEqual(ann['prefix'], '前文')
        self.assertEqual(ann['suffix'], '后文')
        self.assertEqual(ann['color'], 'yellow')
        self.assertFalse(ann['underline'])
        self.assertFalse(ann['bold'])
        self.assertTrue(ann['id'])
        listed = self._list(doc_id)
        self.assertEqual([a['id'] for a in listed], [ann['id']])

        # 同一位置再次提交：复用并更新样式，不新增记录
        resp = self._add(doc_id, color='green', underline=True)
        self.assertEqual(resp.status_code, 200, resp.text)
        again = resp.json()['annotation']
        self.assertEqual(again['id'], ann['id'])
        self.assertEqual(again['color'], 'green')
        self.assertTrue(again['underline'])
        self.assertEqual(len(self._list(doc_id)), 1)

        # PATCH：只加粗时保留颜色与下划线；只改下划线时保留颜色与加粗
        resp = self.client.patch('/kb/api/annotations/%s' % ann['id'],
                                 json={'bold': True})
        self.assertEqual(resp.status_code, 200, resp.text)
        patched = resp.json()['annotation']
        self.assertEqual(patched['color'], 'green')
        self.assertTrue(patched['underline'])
        self.assertTrue(patched['bold'])
        resp = self.client.patch('/kb/api/annotations/%s' % ann['id'],
                                 json={'underline': False})
        self.assertEqual(resp.status_code, 200, resp.text)
        patched = resp.json()['annotation']
        self.assertEqual(patched['color'], 'green')
        self.assertFalse(patched['underline'])
        self.assertTrue(patched['bold'])
        resp = self.client.patch('/kb/api/annotations/%s' % ann['id'],
                                 json={'color': '', 'underline': True})
        self.assertEqual(resp.status_code, 200, resp.text)
        patched = resp.json()['annotation']
        self.assertEqual(patched['color'], '')
        self.assertTrue(patched['underline'])
        self.assertTrue(patched['bold'])
        # 颜色、下划线、加粗全空 -> 400
        resp = self.client.patch('/kb/api/annotations/%s' % ann['id'],
                                 json={'color': '', 'underline': False, 'bold': False})
        self.assertEqual(resp.status_code, 400, resp.text)

        resp = self.client.delete('/kb/api/annotations/%s' % ann['id'])
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(self._list(doc_id), [])
        self.assertEqual(self.client.delete('/kb/api/annotations/%s' % ann['id']).status_code, 404)
        self.assertEqual(self.client.patch('/kb/api/annotations/%s' % ann['id'],
                                           json={'color': 'blue'}).status_code, 404)

    def test_underline_only_and_context_truncate(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        long_ctx = '甲' * 120
        resp = self._add(doc_id, quote='关于甲的内容', prefix=long_ctx,
                         suffix=long_ctx, color='', underline=True)
        self.assertEqual(resp.status_code, 200, resp.text)
        ann = resp.json()['annotation']
        self.assertEqual(ann['color'], '')
        self.assertTrue(ann['underline'])
        self.assertEqual(len(ann['prefix']), kb.ANNOTATION_CONTEXT_MAX)
        self.assertEqual(len(ann['suffix']), kb.ANNOTATION_CONTEXT_MAX)

    def test_bold_only(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        resp = self._add(doc_id, color='', underline=False, bold=True)
        self.assertEqual(resp.status_code, 200, resp.text)
        ann = resp.json()['annotation']
        self.assertEqual(ann['color'], '')
        self.assertFalse(ann['underline'])
        self.assertTrue(ann['bold'])
        self.assertEqual(len(self._list(doc_id)), 1)

    def test_validation(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        self.assertEqual(self._add(doc_id, quote='   ').status_code, 400)
        self.assertEqual(self._add(doc_id, quote='甲' * (kb.ANNOTATION_QUOTE_MAX + 1)).status_code, 400)
        self.assertEqual(self._add(doc_id, color='red').status_code, 400)
        self.assertEqual(self._add(doc_id, color='', underline=False).status_code, 400)
        # 同一段文字、不同上下文视作不同位置的标记
        a = self._add(doc_id, prefix='A', suffix='B').json()['annotation']
        b = self._add(doc_id, prefix='C', suffix='D').json()['annotation']
        self.assertNotEqual(a['id'], b['id'])
        self.assertEqual(len(self._list(doc_id)), 2)

    def test_ownership_and_cascade(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        ann_id = self._add(doc_id).json()['annotation']['id']
        self.user['name'] = 'u2'
        try:
            self.assertEqual(self.client.get('/kb/api/docs/%s/annotations' % doc_id).status_code, 404)
            self.assertEqual(self._add(doc_id).status_code, 404)
            self.assertEqual(self.client.patch('/kb/api/annotations/%s' % ann_id,
                                               json={'color': 'blue'}).status_code, 404)
            self.assertEqual(self.client.delete('/kb/api/annotations/%s' % ann_id).status_code, 404)
        finally:
            self.user['name'] = 'u1'
        self.assertEqual(len(self._list(doc_id)), 1)
        self.assertEqual(self.client.delete('/kb/api/docs/%s' % doc_id).status_code, 200)
        self.assertEqual(self._count('kb_annotations', doc_id), 0)

    def test_per_doc_limit(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, 'ANNOTATION_MAX_PER_DOC', 1):
            self.assertEqual(self._add(doc_id, quote='第一处').status_code, 200)
            resp = self._add(doc_id, quote='第二处')
            self.assertEqual(resp.status_code, 400, resp.text)
            self.assertIn('最多保留', resp.json()['message'])


class MapApiTest(_ApiCase):
    SAMPLE = ('# 文档\n\n## 甲\n关于甲的内容。\n\n## 乙\n关于乙的内容。\n').encode('utf-8')

    def test_generate_map_success(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value=_MAP_JSON) as chat:
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['title'], '测试导图')
        self.assertGreaterEqual(data['nodeCount'], 3)
        self.assertTrue(data['nodes'])
        self.assertEqual(chat.call_count, 1)
        doc = self._doc(doc_id)
        self.assertTrue(doc['hasMap'])
        self.assertEqual(doc['mapStatus'], 'ok')
        self.assertEqual(doc['mapTitle'], '测试导图')
        self.assertEqual(doc['mapError'], '')
        self.assertEqual(len(doc['nodes']), 1)
        self.assertEqual(doc['nodes'][0]['text'], '根节点')

    def test_map_prompt_and_six_levels_preserved(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value=_DEEP_MAP_JSON) as chat:
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        prompt = chat.call_args[0][0][0]['content']
        self.assertIn('层级完全由文档实际内容决定', prompt)
        self.assertIn('不要固定压成三层', prompt)
        self.assertIn('尽量不超过 6 层', prompt)
        self.assertNotIn('每个一级分支可再展开 2~5 个子节点', prompt)
        data = resp.json()
        self.assertEqual(data['nodeCount'], 6)
        node = data['nodes'][0]
        levels = [node['text']]
        while node.get('children'):
            node = node['children'][0]
            levels.append(node['text'])
        self.assertEqual(levels, ['根主题', '第一层', '第二层', '第三层', '第四层', '第五层'])
        doc = self._doc(doc_id)
        self.assertEqual(doc['mapNodes'], 6)

    def test_map_kb_node_limit_has_headroom(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        nodes = [{'text': '根主题', 'children': [
            {'text': '分支%03d' % i, 'children': []} for i in range(124)]}]
        reply = json.dumps({'title': '大图', 'nodes': nodes}, ensure_ascii=False)
        with mock.patch.object(kb, '_chat', return_value=reply):
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['nodeCount'], 125)

    def test_bad_reply_marks_failed_and_keeps_old_map(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value=_MAP_JSON):
            self.client.post('/kb/api/docs/%s/map' % doc_id)
        with mock.patch.object(kb, '_chat', return_value='完全不是 JSON'):
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 502)
        self.assertFalse(resp.json()['ok'])
        doc = self._doc(doc_id)
        self.assertEqual(doc['mapStatus'], 'failed')
        self.assertIn('导图解析失败', doc['mapError'])
        self.assertTrue(doc['hasMap'])
        self.assertIsNotNone(doc['nodes'])

    def test_missing_llm_key(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(model_config, 'llm_key', return_value=''):
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 502)
        self.assertIn('Key', resp.json()['message'])
        doc = self._doc(doc_id)
        self.assertEqual(doc['mapStatus'], 'failed')

    def test_running_409_and_stale_normalized(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        self._update_doc(doc_id, {'map_status': 'running',
                                  'updated_at': storage.now_str()})
        resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 409)
        self._update_doc(doc_id, {'map_status': 'running',
                                  'updated_at': '2000-01-01 00:00:00',
                                  'map_error': ''})
        doc = self._doc(doc_id)
        self.assertEqual(doc['mapStatus'], 'failed')
        self.assertIn('中断', doc['mapError'])

    def test_long_doc_uses_extractive_outline(self):
        text = ('# 总\n\n' + ''.join(
            '## 第%d节\n%s\n\n' % (i, ('内容%d。' % i) * 4) for i in range(1, 5)))
        doc_id = self._upload(text.encode('utf-8'), 'long.md')['doc']['id']
        with mock.patch.object(kb, 'kb_map_input_chars', return_value=60), \
                mock.patch.object(kb, '_chat', return_value=_MAP_JSON) as chat:
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(chat.call_count, 1)
        prompt = chat.call_args[0][0][1]['content']
        self.assertIn('总 > 第1节', prompt)
        self.assertIn('总 > 第4节', prompt)

    def test_long_doc_without_headings_condenses(self):
        text = '\n'.join(('第%d段%s。' % (i, '内容说明' * 6)) for i in range(1, 12))
        doc_id = self._upload(text.encode('utf-8'), 'plain.txt')['doc']['id']
        calls = {'n': 0}

        def fake_chat(messages, **kwargs):
            calls['n'] += 1
            if '文档提炼助手' in messages[0]['content']:
                return '要点：第一段到第十一段。'
            return _MAP_JSON

        with mock.patch.object(kb, 'kb_map_input_chars', return_value=60), \
                mock.patch.object(kb, '_chat', side_effect=fake_chat):
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertGreaterEqual(calls['n'], 2)
        final_prompt = None
        self.assertEqual(self._doc(doc_id)['mapStatus'], 'ok')

    def test_save_to_maps_idempotent_and_limit(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        resp = self.client.post('/kb/api/docs/%s/save-to-maps' % doc_id)
        self.assertEqual(resp.status_code, 400)
        with mock.patch.object(kb, '_chat', return_value=_MAP_JSON):
            self.client.post('/kb/api/docs/%s/map' % doc_id)
        first = self.client.post('/kb/api/docs/%s/save-to-maps' % doc_id)
        self.assertEqual(first.status_code, 200, first.text)
        data = first.json()
        self.assertTrue(data['recordId'])
        self.assertFalse(data['already'])
        records = storage.list_records('study-map', 'u1')
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]['title'], '测试导图')
        self.assertEqual(self._doc(doc_id)['mapSavedRecord'], data['recordId'])

        second = self.client.post('/kb/api/docs/%s/save-to-maps' % doc_id).json()
        self.assertTrue(second['already'])
        self.assertEqual(second['recordId'], data['recordId'])
        self.assertEqual(len(storage.list_records('study-map', 'u1')), 1)

        with mock.patch.object(kb, '_chat', return_value=_MAP_JSON):
            self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(self._doc(doc_id)['mapSavedRecord'], 0)

        with mock.patch.object(study_map, 'LIST_MAX', 1):
            resp2 = self.client.post('/kb/api/docs/%s/save-to-maps' % doc_id)
        self.assertEqual(resp2.status_code, 409)
        self.assertEqual(len(storage.list_records('study-map', 'u1')), 1)


_QUIZ_JSON = ('```json\n' + json.dumps({'questions': [
    {'stem': '第%d题' % i, 'options': ['选项A', '选项B', '选项C', '选项D'],
     'answer': i % 4, 'explanation': '解析%d' % i, 'point': '考点%d' % i}
    for i in range(1, 7)
]}, ensure_ascii=False) + '\n```')


class LearningHelperTest(unittest.TestCase):
    def test_map_node_index_ids_and_fallback(self):
        nodes = [{'text': '根', 'children': [
            {'text': '子 A', 'children': []},
            {'text': '子 B', 'children': [{'text': '孙', 'children': []}]},
        ]}]
        idx = kb._map_node_index(nodes)
        self.assertEqual(set(idx), {'n1', 'n2', 'n3', 'n4'})
        self.assertEqual(idx['n3']['path'], ['根'])
        self.assertEqual(idx['n4']['path'], ['根', '子 B'])
        by_id = kb._map_node_index([{'id': 'root-uuid', 'text': '根', 'children': [
            {'id': 'child-uuid', 'text': '子', 'children': []}]}])
        self.assertEqual(by_id['child-uuid']['path'], ['根'])
        self.assertEqual(by_id['root-uuid']['text'], '根')

    def test_normalize_branch_quiz(self):
        raw = json.dumps({'questions': [
            {'stem': 'S1', 'options': ['a', 'b', 'c', 'd'], 'answer': 'B',
             'explanation': 'E1', 'point': 'P1'},
            {'stem': 'S2', 'options': ['a', 'b', 'c', 'd'], 'answer': '2'},
            {'stem': '', 'options': ['a', 'b'], 'answer': 0},
            {'stem': 'S3', 'options': ['a', 'a'], 'answer': 0},
            {'stem': 'S4', 'options': ['a', 'b'], 'answer': True},
            {'stem': 'S5', 'options': ['a', 'b'], 'answer': 5},
        ]}, ensure_ascii=False)
        qs = kb._normalize_branch_quiz(raw)
        self.assertEqual([q['stem'] for q in qs], ['S1', 'S2'])
        self.assertEqual(qs[0]['answer'], 1)
        self.assertEqual(qs[0]['explanation'], 'E1')
        self.assertEqual(qs[0]['point'], 'P1')
        self.assertEqual(qs[1]['answer'], 2)
        many = {'questions': [{'stem': 'q%d' % i, 'options': ['a', 'b'], 'answer': 0}
                              for i in range(8)]}
        self.assertEqual(len(kb._normalize_branch_quiz(json.dumps(many))), 5)
        with self.assertRaises(ValueError):
            kb._normalize_branch_quiz('{}')
        with self.assertRaises(ValueError):
            kb._normalize_branch_quiz('{"questions":[]}')

    def test_normalize_feynman_feedback(self):
        raw = '```json\n' + json.dumps({
            'passed': '是',
            'verdict': '基本讲清，但漏了边界 [1][9]',
            'covered': ['定义讲清了 [1]', {'text': '作用也讲了'}, 'x', 'y', 'z', 'w'],
            'gaps': [
                {'point': '边界不清 [2]', 'question': '它什么时候不适用？'},
                {'gap': '没举例子', 'follow_up': '能举个生活中的例子吗？'},
                '第三个漏洞',
                '第四条应被丢弃',
            ],
            'jargon': ['梯度下降', {'term': '反向传播'}, '梯度下降', 'a', 'b', 'c', 'd'],
            'misconceptions': [
                {'claim': '误以为越快越好 [9]', 'correction': '要看准确率 [1]'},
                '第二条偏差',
                '第三条偏差',
                '第四条应被丢弃',
            ],
        }, ensure_ascii=False) + '\n```'
        fb = kb._normalize_feynman_feedback(raw, 2)
        self.assertTrue(fb['passed'])
        self.assertIn('[1]', fb['verdict'])
        self.assertNotIn('[9]', fb['verdict'])
        self.assertEqual(fb['verdict'], '基本讲清，但漏了边界 [1]')
        self.assertEqual(fb['covered'],
                         ['定义讲清了 [1]', '作用也讲了', 'x', 'y', 'z'])
        self.assertEqual(len(fb['gaps']), 3)
        self.assertEqual(fb['gaps'][0], {'point': '边界不清 [2]', 'question': '它什么时候不适用？'})
        self.assertEqual(fb['gaps'][1], {'point': '没举例子', 'question': '能举个生活中的例子吗？'})
        self.assertEqual(fb['gaps'][2], {'point': '第三个漏洞', 'question': ''})
        self.assertEqual(fb['jargon'], ['梯度下降', '反向传播', 'a', 'b', 'c'])
        self.assertEqual(len(fb['misconceptions']), 3)
        self.assertIn('正确理解：', fb['misconceptions'][0])
        self.assertIn('[1]', fb['misconceptions'][0])
        self.assertNotIn('[9]', fb['misconceptions'][0])

        fallback = kb._normalize_feynman_feedback(
            json.dumps({'passed': False, 'covered': ['讲对了一半']}, ensure_ascii=False), 1)
        self.assertFalse(fallback['passed'])
        self.assertTrue(fallback['verdict'])
        with self.assertRaises(ValueError):
            kb._normalize_feynman_feedback('{}', 1)

    def test_graph_context_for_feynman(self):
        entry = {'text': '机器学习', 'path': ['人工智能'], 'node': {}}
        payload = {
            'entities': [
                {'id': 'e1', 'name': '机器学习', 'aliases': ['ML'], 'desc': '让机器从数据中学习'},
                {'id': 'e2', 'name': '人工智能', 'aliases': ['AI'], 'desc': '研究智能的学科'},
            ],
            'relations': [
                {'source': 'e1', 'target': 'e2', 'label': '属于', 'evidence': '机器学习是人工智能的分支'},
            ],
        }
        with mock.patch.object(kb, '_graph_get',
                               return_value={'graph_json': json.dumps(payload, ensure_ascii=False)}):
            ctx = kb._graph_context_for_node('u1', 'd1', entry)
        self.assertIn('概念：机器学习', ctx)
        self.assertIn('关系：机器学习 -[属于]-> 人工智能', ctx)
        self.assertIn('机器学习是人工智能的分支', ctx)
        with mock.patch.object(kb, '_graph_get', return_value={'graph_json': '{bad'}):
            self.assertEqual(kb._graph_context_for_node('u1', 'd1', entry), '')
        with mock.patch.object(kb, '_graph_get', side_effect=RuntimeError('boom')):
            self.assertEqual(kb._graph_context_for_node('u1', 'd1', entry), '')

    def test_normalize_feynman_card(self):
        raw = '```json\n' + json.dumps({
            'summary': '一句话本质',
            'plain': '用大白话解释这个节点。',
            'analogy': '像做菜先备料。',
            'boundary': '只在有标注数据时适用。',
            'pitfalls': ['p1', 'p2', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
            'selfCheck': '如果数据没标注还能用吗？',
        }, ensure_ascii=False) + '\n```'
        card = kb._normalize_feynman_card(raw)
        self.assertEqual(card['summary'], '一句话本质')
        self.assertEqual(card['plain'], '用大白话解释这个节点。')
        self.assertEqual(card['analogy'], '像做菜先备料。')
        self.assertEqual(card['boundary'], '只在有标注数据时适用。')
        self.assertEqual(card['selfCheck'], '如果数据没标注还能用吗？')
        self.assertEqual(len(card['pitfalls']), 6)
        self.assertEqual(card['pitfalls'][0], 'p1')

        alias = kb._normalize_feynman_card(
            json.dumps({'summary': '只有摘要', 'explanation': '正文回退字段'}, ensure_ascii=False))
        self.assertEqual(alias['plain'], '正文回退字段')
        with self.assertRaises(ValueError):
            kb._normalize_feynman_card('{}')


class LearningApiTest(_ApiCase):
    SAMPLE = ('# 学习文档\n\n## 甲\n分支一包含细节点的说明。\n\n## 乙\n分支二讲另一个主题。\n').encode('utf-8')

    def _make_map(self, doc_id):
        with mock.patch.object(kb, '_chat', return_value=_MAP_JSON):
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        return self._doc(doc_id)['nodes'][0]

    def _tree_parts(self, root):
        branch1 = root['children'][0]
        detail = branch1['children'][0]
        branch2 = root['children'][1]
        return branch1, detail, branch2

    def test_node_source_returns_matching_chunks(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        _branch1, detail, branch2 = self._tree_parts(root)

        resp = self.client.post('/kb/api/docs/%s/node-source' % doc_id,
                                json={'nodeId': detail['id']})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['nodeId'], detail['id'])
        self.assertEqual(data['text'], '细节点')
        self.assertEqual(data['path'], ['根节点', '分支一'])
        self.assertTrue(data['sources'])
        top = data['sources'][0]
        self.assertEqual(set(top), {'seq', 'heading', 'text'})
        self.assertIn('细节点', top['text'])

        resp2 = self.client.post('/kb/api/docs/%s/node-source' % doc_id,
                                 json={'nodeId': branch2['id']})
        self.assertEqual(resp2.status_code, 200, resp2.text)
        self.assertIn('分支二', resp2.json()['sources'][0]['text'])

        missing_id = self.client.post('/kb/api/docs/%s/node-source' % doc_id,
                                      json={'nodeId': ''})
        self.assertEqual(missing_id.status_code, 400)
        unknown = self.client.post('/kb/api/docs/%s/node-source' % doc_id,
                                   json={'nodeId': 'no-such-node'})
        self.assertEqual(unknown.status_code, 400)
        self.assertIn('节点不存在', unknown.json()['message'])

        no_map_id = self._upload(b'# \xe7\xa9\xba\xe7\x99\xbd\n\xe5\x8f\xaa\xe6\x9c\x89\xe4\xb8\x80\xe7\x82\xb9\xe5\x86\x85\xe5\xae\xb9\xe3\x80\x82',
                                 'b.md')['doc']['id']
        no_map = self.client.post('/kb/api/docs/%s/node-source' % no_map_id,
                                  json={'nodeId': 'n1'})
        self.assertEqual(no_map.status_code, 400)
        self.assertIn('还没有导图', no_map.json()['message'])

        self.user['name'] = 'u2'
        try:
            other = self.client.post('/kb/api/docs/%s/node-source' % doc_id,
                                     json={'nodeId': detail['id']})
        finally:
            self.user['name'] = 'u1'
        self.assertEqual(other.status_code, 404)

    def test_mastery_mark_clear_and_persist(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        self.assertEqual(self._doc(doc_id)['mastery'], {})
        root = self._make_map(doc_id)
        branch1, detail, _branch2 = self._tree_parts(root)

        resp = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                                json={'nodeId': detail['id'], 'level': 'known'})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['level'], 'known')
        self.assertEqual(data['mastery'], {detail['id']: 'known'})
        self.assertEqual(self._doc(doc_id)['mastery'], {detail['id']: 'known'})

        resp = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                                json={'nodeId': detail['id'], 'level': 'fuzzy'})
        self.assertEqual(resp.json()['mastery'], {detail['id']: 'fuzzy'})

        resp = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                                json={'nodeId': branch1['id'], 'level': 'UNKNOWN'})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()['level'], 'unknown')
        self.assertEqual(self._doc(doc_id)['mastery'][branch1['id']], 'unknown')

        bad = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                               json={'nodeId': detail['id'], 'level': 'mastered'})
        self.assertEqual(bad.status_code, 400)
        self.assertIn('掌握度标记无效', bad.json()['message'])
        self.assertEqual(self._doc(doc_id)['mastery'][detail['id']], 'fuzzy')

        unknown = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                                   json={'nodeId': 'no-such-node', 'level': 'known'})
        self.assertEqual(unknown.status_code, 400)
        missing = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                                   json={'nodeId': '', 'level': 'known'})
        self.assertEqual(missing.status_code, 400)

        self.user['name'] = 'u2'
        try:
            other = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                                     json={'nodeId': detail['id'], 'level': 'known'})
        finally:
            self.user['name'] = 'u1'
        self.assertEqual(other.status_code, 404)
        self.assertEqual(self._doc(doc_id)['mastery'],
                         {detail['id']: 'fuzzy', branch1['id']: 'unknown'})

        cleared = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                                   json={'nodeId': detail['id'], 'level': ''})
        self.assertEqual(cleared.status_code, 200, cleared.text)
        self.assertNotIn(detail['id'], cleared.json()['mastery'])
        self.assertNotIn(detail['id'], self._doc(doc_id)['mastery'])

        no_map_id = self._upload(b'# \xe7\xa9\xba\xe7\x99\xbd\n\xe5\x8f\xaa\xe6\x9c\x89\xe4\xb8\x80\xe7\x82\xb9\xe5\x86\x85\xe5\xae\xb9\xe3\x80\x82',
                                 'c.md')['doc']['id']
        no_map = self.client.post('/kb/api/docs/%s/mastery' % no_map_id,
                                  json={'nodeId': 'n1', 'level': 'known'})
        self.assertEqual(no_map.status_code, 400)
        self.assertIn('还没有导图', no_map.json()['message'])

    def test_mastery_cleared_on_regen_and_doc_delete(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        branch_id = root['children'][0]['id']
        resp = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                                json={'nodeId': branch_id, 'level': 'unknown'})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(self._count('kb_mastery', doc_id), 1)

        self._make_map(doc_id)
        self.assertEqual(self._doc(doc_id)['mastery'], {})
        self.assertEqual(self._count('kb_mastery', doc_id), 0)

        new_root = self._doc(doc_id)['nodes'][0]
        resp = self.client.post('/kb/api/docs/%s/mastery' % doc_id,
                                json={'nodeId': new_root['id'], 'level': 'fuzzy'})
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(self._count('kb_mastery', doc_id), 1)
        deleted = self.client.delete('/kb/api/docs/%s' % doc_id)
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(self._count('kb_mastery', doc_id), 0)

    def test_branch_quiz_success(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        branch1, detail, _branch2 = self._tree_parts(root)
        with mock.patch.object(kb, '_chat', return_value=_QUIZ_JSON) as chat:
            resp = self.client.post('/kb/api/docs/%s/quiz' % doc_id,
                                    json={'nodeId': branch1['id']})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['branch']['id'], branch1['id'])
        self.assertEqual(data['branch']['text'], '分支一')
        self.assertEqual(data['branch']['path'], ['根节点'])
        self.assertEqual(len(data['questions']), 5)
        self.assertEqual(data['questions'][0]['stem'], '第1题')
        self.assertEqual(data['questions'][0]['answer'], 1)
        self.assertEqual(data['questions'][0]['options'], ['选项A', '选项B', '选项C', '选项D'])
        self.assertTrue(data['questions'][0]['explanation'])
        self.assertTrue(data['questions'][0]['point'])
        self.assertEqual(chat.call_count, 1)
        messages = chat.call_args[0][0]
        self.assertIn('单选题', messages[0]['content'])
        prompt = messages[1]['content']
        self.assertIn('分支一', prompt)
        self.assertIn('细节点', prompt)
        self.assertIn('【分支大纲】', prompt)
        self.assertIn('【原文摘录】', prompt)
        self.assertIn('分支一包含细节点的说明', prompt)

    def test_branch_quiz_errors(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        branch1, _detail, _branch2 = self._tree_parts(root)

        with mock.patch.object(kb, '_chat', return_value='完全不是 JSON'):
            resp = self.client.post('/kb/api/docs/%s/quiz' % doc_id,
                                    json={'nodeId': branch1['id']})
        self.assertEqual(resp.status_code, 502)
        self.assertFalse(resp.json()['ok'])
        self.assertIn('出题结果解析失败', resp.json()['message'])

        unknown = self.client.post('/kb/api/docs/%s/quiz' % doc_id,
                                   json={'nodeId': 'no-such-node'})
        self.assertEqual(unknown.status_code, 400)
        self.assertIn('节点不存在', unknown.json()['message'])
        missing = self.client.post('/kb/api/docs/%s/quiz' % doc_id, json={})
        self.assertEqual(missing.status_code, 400)

        self.user['name'] = 'u2'
        try:
            with mock.patch.object(kb, '_chat', return_value=_QUIZ_JSON) as chat:
                other = self.client.post('/kb/api/docs/%s/quiz' % doc_id,
                                         json={'nodeId': branch1['id']})
            self.assertEqual(chat.call_count, 0)
        finally:
            self.user['name'] = 'u1'
        self.assertEqual(other.status_code, 404)

        no_map_id = self._upload(b'# \xe7\xa9\xba\xe7\x99\xbd\n\xe5\x8f\xaa\xe6\x9c\x89\xe4\xb8\x80\xe7\x82\xb9\xe5\x86\x85\xe5\xae\xb9\xe3\x80\x82',
                                 'd.md')['doc']['id']
        no_map = self.client.post('/kb/api/docs/%s/quiz' % no_map_id,
                                  json={'nodeId': 'n1'})
        self.assertEqual(no_map.status_code, 400)
        self.assertIn('还没有导图', no_map.json()['message'])


_FEYN_FAIL_JSON = json.dumps({
    'passed': False,
    'verdict': '大意讲对了 [1]，但边界没说清 [9]',
    'covered': ['分支一包含细节点的说明 [1]'],
    'gaps': [{'point': '漏了细节点的作用', 'question': '细节点在分支一里起什么作用？'}],
    'jargon': ['细节点'],
    'misconceptions': [{'claim': '以为细节点不重要', 'correction': '原文说它包含说明 [1]'}],
}, ensure_ascii=False)

_FEYN_PASS_JSON = json.dumps({
    'passed': True,
    'verdict': '核心意思清楚，能讲给外行听 [1]',
    'covered': ['分支一包含细节点的说明 [1]'],
    'gaps': [],
    'jargon': [],
    'misconceptions': [],
}, ensure_ascii=False)

_FEYN_CARD_JSON = json.dumps({
    'summary': '分支一用细节点说明问题',
    'plain': '分支一里最关键的是细节点，它给出了具体说明。',
    'analogy': '像目录里标了重点的小标题。',
    'boundary': '只适用于这份文档的分支一。',
    'pitfalls': ['把细节点当成可有可无的装饰'],
    'selfCheck': '细节点为什么重要？',
}, ensure_ascii=False)


class FeynmanApiTest(_ApiCase):
    SAMPLE = LearningApiTest.SAMPLE

    def _make_map(self, doc_id):
        with mock.patch.object(kb, '_chat', return_value=_MAP_JSON):
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        return self._doc(doc_id)['nodes'][0]

    def _tree_parts(self, root):
        branch1 = root['children'][0]
        detail = branch1['children'][0]
        branch2 = root['children'][1]
        return branch1, detail, branch2

    def _get_feyn(self, doc_id, node_id):
        return self.client.get('/kb/api/docs/%s/feynman' % doc_id,
                               params={'nodeId': node_id})

    def _submit_round(self, doc_id, node_id, explanation='分支一包含细节点。',
                      audience='', chat_return=_FEYN_FAIL_JSON):
        with mock.patch.object(kb, '_chat', return_value=chat_return) as chat:
            resp = self.client.post('/kb/api/docs/%s/feynman' % doc_id,
                                    json={'nodeId': node_id,
                                          'explanation': explanation,
                                          'audience': audience})
        return resp, chat

    def _submit_card(self, doc_id, node_id, chat_return=_FEYN_CARD_JSON):
        with mock.patch.object(kb, '_chat', return_value=chat_return) as chat:
            resp = self.client.post('/kb/api/docs/%s/feynman/card' % doc_id,
                                    json={'nodeId': node_id})
        return resp, chat

    def test_feynman_get_empty_state_and_validation(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        branch1, detail, _branch2 = self._tree_parts(root)

        resp = self._get_feyn(doc_id, branch1['id'])
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['node']['id'], branch1['id'])
        self.assertEqual(data['node']['text'], '分支一')
        self.assertEqual(data['node']['path'], ['根节点'])
        self.assertIn('分支一', data['outline'])
        self.assertIn('细节点', data['outline'])
        self.assertTrue(data['sources'])
        for src in data['sources']:
            self.assertEqual(set(src), {'n', 'seq', 'heading', 'text'})
            self.assertIsInstance(src['n'], int)
        self.assertEqual(data['sources'][0]['n'], 1)
        self.assertIn('分支一', data['sources'][0]['text'])
        self.assertEqual(data['rounds'], [])
        self.assertIsNone(data['card'])

        self.assertEqual(self._get_feyn(doc_id, '').status_code, 400)
        self.assertEqual(self._get_feyn(doc_id, 'no-such-node').status_code, 400)
        too_long = self._get_feyn(doc_id, 'x' * 81)
        self.assertEqual(too_long.status_code, 400)

        no_map_id = self._upload(
            b'# \xe7\xa9\xba\xe7\x99\xbd\n\xe5\x8f\xaa\xe6\x9c\x89\xe4\xb8\x80\xe7\x82\xb9\xe5\x86\x85\xe5\xae\xb9\xe3\x80\x82',
            'e.md')['doc']['id']
        no_map = self._get_feyn(no_map_id, detail['id'])
        self.assertEqual(no_map.status_code, 400)
        self.assertIn('还没有导图', no_map.json()['message'])

        self.user['name'] = 'u2'
        try:
            other = self._get_feyn(doc_id, branch1['id'])
        finally:
            self.user['name'] = 'u1'
        self.assertEqual(other.status_code, 404)

    def test_feynman_round_submit_feedback_history_and_prompt(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        branch1, detail, branch2 = self._tree_parts(root)
        explanation = '  分支一包含细节点。\n它用来补充说明。  '

        resp, chat = self._submit_round(doc_id, branch1['id'], explanation,
                                        audience='  非技术   同事  ')
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        rnd = data['round']
        self.assertEqual(rnd['version'], 1)
        self.assertFalse(rnd['passed'])
        self.assertEqual(rnd['explanation'], '分支一包含细节点。\n它用来补充说明。')
        self.assertEqual(rnd['audience'], '非技术 同事')
        self.assertTrue(rnd['createdAt'])
        fb = rnd['feedback']
        self.assertFalse(fb['passed'])
        self.assertIn('[1]', fb['verdict'])
        self.assertNotIn('[9]', fb['verdict'])
        self.assertEqual(fb['gaps'], [{'point': '漏了细节点的作用',
                                       'question': '细节点在分支一里起什么作用？'}])
        self.assertEqual(fb['jargon'], ['细节点'])
        self.assertEqual(len(fb['misconceptions']), 1)
        self.assertIn('正确理解：', fb['misconceptions'][0])
        self.assertNotIn('[9]', fb['misconceptions'][0])

        self.assertEqual(chat.call_count, 1)
        messages = chat.call_args[0][0]
        self.assertEqual(messages[0]['role'], 'system')
        self.assertIn('费曼学习法', messages[0]['content'])
        prompt = messages[1]['content']
        self.assertIn('文档：', prompt)
        self.assertIn('节点：分支一', prompt)
        self.assertIn('路径：根节点 > 分支一', prompt)
        self.assertIn('期望讲给谁听：非技术 同事', prompt)
        self.assertIn('【分支大纲】', prompt)
        self.assertIn('细节点', prompt)
        self.assertIn('【原文摘录】', prompt)
        self.assertIn('[1]（', prompt)
        self.assertIn('分支一包含细节点的说明', prompt)
        self.assertIn('【用户本轮讲解】', prompt)
        self.assertIn('分支一包含细节点。\n它用来补充说明。', prompt)

        resp2, chat2 = self._submit_round(doc_id, branch1['id'],
                                          '分支一用细节点说明问题。', chat_return=_FEYN_PASS_JSON)
        self.assertEqual(resp2.status_code, 200, resp2.text)
        rnd2 = resp2.json()['round']
        self.assertEqual(rnd2['version'], 2)
        self.assertTrue(rnd2['passed'])
        self.assertEqual(rnd2['audience'], '')
        prompt2 = chat2.call_args[0][0][1]['content']
        self.assertIn('【上一轮反馈', prompt2)
        self.assertIn('第 1 轮：', prompt2)

        got = self._get_feyn(doc_id, branch1['id']).json()
        self.assertEqual(len(got['rounds']), 2)
        self.assertEqual(got['rounds'][0]['version'], 2)
        self.assertTrue(got['rounds'][0]['passed'])
        self.assertEqual(got['rounds'][1]['version'], 1)
        self.assertEqual(got['rounds'][1]['explanation'],
                         '分支一包含细节点。\n它用来补充说明。')
        self.assertIsNone(got['card'])

        other = self._get_feyn(doc_id, branch2['id']).json()
        self.assertEqual(other['rounds'], [])

    def test_feynman_round_validation_errors_and_cross_user(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        branch1, _detail, _branch2 = self._tree_parts(root)

        with mock.patch.object(kb, '_chat', return_value=_FEYN_PASS_JSON) as chat:
            empty = self.client.post('/kb/api/docs/%s/feynman' % doc_id,
                                     json={'nodeId': branch1['id'], 'explanation': '   '})
            long_one = self.client.post('/kb/api/docs/%s/feynman' % doc_id,
                                        json={'nodeId': branch1['id'],
                                              'explanation': 'x' * 4001})
            missing_node = self.client.post('/kb/api/docs/%s/feynman' % doc_id,
                                            json={'explanation': '有内容'})
            unknown = self.client.post('/kb/api/docs/%s/feynman' % doc_id,
                                       json={'nodeId': 'no-such-node', 'explanation': '有内容'})
            self.user['name'] = 'u2'
            try:
                other = self.client.post('/kb/api/docs/%s/feynman' % doc_id,
                                         json={'nodeId': branch1['id'],
                                               'explanation': '有内容'})
            finally:
                self.user['name'] = 'u1'
            self.assertEqual(chat.call_count, 0)
        self.assertEqual(empty.status_code, 400)
        self.assertIn('先写下你的讲解', empty.json()['message'])
        self.assertEqual(long_one.status_code, 400)
        self.assertIn('4000', long_one.json()['message'])
        self.assertEqual(missing_node.status_code, 400)
        self.assertEqual(unknown.status_code, 400)
        self.assertIn('节点不存在', unknown.json()['message'])
        self.assertEqual(other.status_code, 404)

        bad, chat_bad = self._submit_round(doc_id, branch1['id'], '讲了一点',
                                           chat_return='完全不是 JSON')
        self.assertEqual(bad.status_code, 502)
        self.assertFalse(bad.json()['ok'])
        self.assertIn('AI 反馈解析失败', bad.json()['message'])
        self.assertEqual(chat_bad.call_count, 1)
        got = self._get_feyn(doc_id, branch1['id']).json()
        self.assertEqual(got['rounds'], [])

        no_map_id = self._upload(
            b'# \xe7\xa9\xba\xe7\x99\xbd\n\xe5\x8f\xaa\xe6\x9c\x89\xe4\xb8\x80\xe7\x82\xb9\xe5\x86\x85\xe5\xae\xb9\xe3\x80\x82',
            'f.md')['doc']['id']
        with mock.patch.object(kb, '_chat', return_value=_FEYN_PASS_JSON) as chat_nomap:
            no_map = self.client.post('/kb/api/docs/%s/feynman' % no_map_id,
                                      json={'nodeId': 'n1', 'explanation': '有内容'})
        self.assertEqual(no_map.status_code, 400)
        self.assertIn('还没有导图', no_map.json()['message'])
        self.assertEqual(chat_nomap.call_count, 0)

    def test_feynman_card_requires_pass_and_persists(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        branch1, _detail, _branch2 = self._tree_parts(root)

        no_round, chat0 = self._submit_card(doc_id, branch1['id'])
        self.assertEqual(no_round.status_code, 400)
        self.assertIn('先完成一轮讲解并通过', no_round.json()['message'])
        self.assertEqual(chat0.call_count, 0)

        fail_resp, _ = self._submit_round(doc_id, branch1['id'])
        self.assertEqual(fail_resp.status_code, 200, fail_resp.text)
        not_passed, chat1 = self._submit_card(doc_id, branch1['id'])
        self.assertEqual(not_passed.status_code, 400)
        self.assertIn('最近一轮讲解还没有通过', not_passed.json()['message'])
        self.assertEqual(chat1.call_count, 0)

        pass_resp, _ = self._submit_round(doc_id, branch1['id'],
                                          '分支一包含细节点。', audience='面试官',
                                          chat_return=_FEYN_PASS_JSON)
        self.assertEqual(pass_resp.status_code, 200, pass_resp.text)
        card_resp, card_chat = self._submit_card(doc_id, branch1['id'])
        self.assertEqual(card_resp.status_code, 200, card_resp.text)
        data = card_resp.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['nodeId'], branch1['id'])
        card = data['card']
        self.assertEqual(card['summary'], '分支一用细节点说明问题')
        self.assertEqual(card['plain'], '分支一里最关键的是细节点，它给出了具体说明。')
        self.assertEqual(card['analogy'], '像目录里标了重点的小标题。')
        self.assertEqual(card['boundary'], '只适用于这份文档的分支一。')
        self.assertEqual(card['pitfalls'], ['把细节点当成可有可无的装饰'])
        self.assertEqual(card['selfCheck'], '细节点为什么重要？')
        self.assertEqual(card['audience'], '面试官')
        self.assertTrue(card['updatedAt'])
        self.assertEqual(card_chat.call_count, 1)
        cmessages = card_chat.call_args[0][0]
        self.assertIn('费曼卡片', cmessages[0]['content'])
        cprompt = cmessages[1]['content']
        self.assertIn('期望讲给谁听：面试官', cprompt)
        self.assertIn('【用户讲解】', cprompt)
        self.assertIn('分支一包含细节点。', cprompt)
        self.assertIn('【导师反馈】', cprompt)
        self.assertIn('【分支大纲】', cprompt)
        self.assertIn('【原文摘录】', cprompt)

        got = self._get_feyn(doc_id, branch1['id']).json()
        self.assertEqual(got['card']['summary'], card['summary'])
        self.assertEqual(got['card']['audience'], '面试官')
        self.assertTrue(got['card']['updatedAt'])
        self.assertEqual(len(got['rounds']), 2)

        bad_regen, _ = self._submit_card(doc_id, branch1['id'], chat_return='not json')
        self.assertEqual(bad_regen.status_code, 502)
        self.assertIn('费曼卡片解析失败', bad_regen.json()['message'])
        got2 = self._get_feyn(doc_id, branch1['id']).json()
        self.assertEqual(got2['card']['summary'], card['summary'])

        self.user['name'] = 'u2'
        try:
            other = self._submit_card(doc_id, branch1['id'])
        finally:
            self.user['name'] = 'u1'
        self.assertEqual(other[0].status_code, 404)
        self.assertEqual(other[1].call_count, 0)

    def test_feynman_cleared_on_regen_and_doc_delete(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        branch1, _detail, _branch2 = self._tree_parts(root)
        resp, _ = self._submit_round(doc_id, branch1['id'], chat_return=_FEYN_PASS_JSON)
        self.assertEqual(resp.status_code, 200, resp.text)
        card_resp, _ = self._submit_card(doc_id, branch1['id'])
        self.assertEqual(card_resp.status_code, 200, card_resp.text)
        self.assertEqual(self._count('kb_feynman_rounds', doc_id), 1)
        self.assertEqual(self._count('kb_feynman_cards', doc_id), 1)

        new_root = self._make_map(doc_id)
        self.assertEqual(self._count('kb_feynman_rounds', doc_id), 0)
        self.assertEqual(self._count('kb_feynman_cards', doc_id), 0)
        new_branch = new_root['children'][0]
        got = self._get_feyn(doc_id, new_branch['id']).json()
        self.assertEqual(got['rounds'], [])
        self.assertIsNone(got['card'])

        resp2, _ = self._submit_round(doc_id, new_branch['id'], chat_return=_FEYN_PASS_JSON)
        self.assertEqual(resp2.status_code, 200, resp2.text)
        card2, _ = self._submit_card(doc_id, new_branch['id'])
        self.assertEqual(card2.status_code, 200, card2.text)
        self.assertEqual(self._count('kb_feynman_rounds', doc_id), 1)
        self.assertEqual(self._count('kb_feynman_cards', doc_id), 1)

        deleted = self.client.delete('/kb/api/docs/%s' % doc_id)
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(self._count('kb_feynman_rounds', doc_id), 0)
        self.assertEqual(self._count('kb_feynman_cards', doc_id), 0)


class NodeAnimationApiTest(_ApiCase):
    SAMPLE = LearningApiTest.SAMPLE

    def _make_map(self, doc_id, map_json=_MAP_JSON):
        with mock.patch.object(kb, '_chat', return_value=map_json):
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        return self._doc(doc_id)['nodes'][0]

    def _post(self, doc_id, payload, chat_return=None):
        if chat_return is None:
            if isinstance(payload, dict) and 'nodeId' in payload:
                chat_return = json.dumps({
                    'title': '分支一讲解',
                    'script': '今天我们来理解分支一。先看核心意思：它包含细节点，'
                              '细节点负责补充说明。打个比方，就像树干和树枝的关系。'
                              '在导图里，它位于根节点下面。最后记住这一句话，'
                              '再想一想：如果没有细节点，分支一会缺少什么？',
                }, ensure_ascii=False)
            else:
                chat_return = json.dumps({
                    'title': '节点讲解',
                    'script': '这是一段用于测试的节点讲解口播稿，'
                              '介绍一个没有匹配到原文段落的概念，最后留一个自测问题。',
                }, ensure_ascii=False)
        with mock.patch.object(kb, '_chat', return_value=chat_return) as chat:
            resp = self.client.post('/kb/api/docs/%s/node-animation' % doc_id,
                                    json=payload)
        return resp, chat

    def test_script_prompt_notes_sources_and_validation(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        branch1 = root['children'][0]
        detail = branch1['children'][0]
        branch2 = root['children'][1]

        add = self.client.post('/kb/api/docs/%s/notes' % doc_id,
                               json={'nodeId': branch1['id'],
                                     'body': '我自己的理解：细节点像注释一样补充说明'})
        self.assertEqual(add.status_code, 201, add.text)
        add_other = self.client.post('/kb/api/docs/%s/notes' % doc_id,
                                     json={'nodeId': branch2['id'],
                                           'body': '另一个分支的私人笔记'})
        self.assertEqual(add_other.status_code, 201, add_other.text)

        resp, chat = self._post(doc_id, {'nodeId': branch1['id']})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        self.assertEqual(data['node']['id'], branch1['id'])
        self.assertEqual(data['node']['text'], '分支一')
        self.assertEqual(data['node']['path'], ['根节点'])
        self.assertEqual(data['title'], '分支一讲解')
        self.assertIn('分支一', data['script'])
        self.assertEqual(data['style'], 'whiteboard')
        self.assertEqual(data['aspect'], '16:9')
        self.assertEqual(data['duration'], 60)
        self.assertTrue(data['grounded'])
        self.assertTrue(data['sources'])
        for src in data['sources']:
            self.assertEqual(set(src), {'n', 'seq', 'heading', 'text'})
            self.assertIsInstance(src['n'], int)
        self.assertEqual(data['sources'][0]['n'], 1)

        self.assertEqual(chat.call_count, 1)
        messages = chat.call_args[0][0]
        self.assertEqual(messages[0]['role'], 'system')
        self.assertIn('口播稿', messages[0]['content'])
        self.assertIn('白板讲解', messages[0]['content'])
        self.assertIn('只输出 JSON', messages[0]['content'])
        user_msg = messages[1]['content']
        self.assertIn('学习文档', user_msg)
        self.assertIn('节点：分支一', user_msg)
        self.assertIn('路径：根节点 > 分支一', user_msg)
        self.assertIn('细节点', user_msg)
        self.assertIn('我自己的理解：细节点像注释一样补充说明', user_msg)
        self.assertNotIn('另一个分支的私人笔记', user_msg)
        self.assertIn('[1]', user_msg)
        self.assertIn('细节点', user_msg)

        # 输入校验 / 跨账号 / 无导图
        self.assertEqual(self._post(doc_id, {'nodeId': ''})[0].status_code, 400)
        self.assertEqual(self._post(doc_id, {'nodeId': 'no-such'})[0].status_code, 400)
        self.assertEqual(self._post(doc_id, {'nodeId': 'x' * 81})[0].status_code, 400)
        self.user['name'] = 'u2'
        try:
            other = self._post(doc_id, {'nodeId': branch1['id']})[0]
        finally:
            self.user['name'] = 'u1'
        self.assertEqual(other.status_code, 404)
        no_map_id = self._upload(
            b'# \xe7\xa9\xba\xe7\x99\xbd\n\xe5\x8f\xaa\xe6\x9c\x89\xe4\xb8\x80\xe7\x82\xb9\xe5\x86\x85\xe5\xae\xb9\xe3\x80\x82',
            'e.md')['doc']['id']
        no_map = self._post(no_map_id, {'nodeId': detail['id']})[0]
        self.assertEqual(no_map.status_code, 400)
        self.assertIn('还没有导图', no_map.json()['message'])

        bad = self._post(doc_id, {'nodeId': branch1['id']},
                         chat_return='完全不是 JSON')[0]
        self.assertEqual(bad.status_code, 502)
        self.assertIn('讲解稿解析失败', bad.json()['message'])
        short = json.dumps({'title': '太短', 'script': '太短了'})
        short_resp = self._post(doc_id, {'nodeId': branch1['id']},
                                chat_return=short)[0]
        self.assertEqual(short_resp.status_code, 502)

    def test_ungrounded_node_and_normalize(self):
        map_json = ('```json\n' + json.dumps({
            'title': '孤立导图',
            'nodes': [{'text': '孤立概念研究', 'children': [
                {'text': '星球运行规律', 'children': []},
                {'text': '潮汐形成原理', 'children': []},
            ]}],
        }, ensure_ascii=False) + '\n```')
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id, map_json=map_json)
        resp, _chat = self._post(doc_id, {'nodeId': root['id']})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['sources'], [])
        self.assertFalse(data['grounded'])

        entry = {'text': '节点'}
        raw_script = ('这是讲解稿的第一段内容，用来说明核心意思。\r\n\r\n\r\n'
                      '这是第二段内容，用来补充一个例子并做总结。')
        norm = kb._normalize_node_anim(
            json.dumps({'title': '  标题  ', 'script': '  ' + raw_script + '  '},
                       ensure_ascii=False), entry)
        self.assertEqual(norm['title'], '标题')
        self.assertEqual(
            norm['script'],
            '这是讲解稿的第一段内容，用来说明核心意思。\n\n'
            '这是第二段内容，用来补充一个例子并做总结。')

        long_script = '这是一个完整句子。' * 400
        norm_long = kb._normalize_node_anim(
            json.dumps({'title': '', 'script': long_script}, ensure_ascii=False),
            entry)
        self.assertLessEqual(len(norm_long['script']), kb.NODE_ANIM_SCRIPT_MAX)
        self.assertTrue(norm_long['script'].endswith('。'))
        self.assertEqual(norm_long['title'], '节点')

        with self.assertRaises(ValueError):
            kb._normalize_node_anim('not json', entry)
        with self.assertRaises(ValueError):
            kb._normalize_node_anim(json.dumps({'script': '太短'}), entry)


class NotesApiTest(_ApiCase):
    SAMPLE = ('# 学习文档\n\n## 甲\n分支一包含细节点的说明。\n\n## 乙\n分支二讲另一个主题。\n').encode('utf-8')

    def _make_map(self, doc_id, map_json=_MAP_JSON):
        with mock.patch.object(kb, '_chat', return_value=map_json):
            resp = self.client.post('/kb/api/docs/%s/map' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        return self._doc(doc_id)['nodes'][0]

    def _add_note(self, doc_id, node_id, body, expect=201):
        resp = self.client.post('/kb/api/docs/%s/notes' % doc_id,
                                json={'nodeId': node_id, 'body': body})
        self.assertEqual(resp.status_code, expect, resp.text)
        return resp.json()

    def _notes(self, doc_id, expect=200):
        resp = self.client.get('/kb/api/docs/%s/notes' % doc_id)
        self.assertEqual(resp.status_code, expect, resp.text)
        return resp.json()

    def test_notes_crud_validation_and_isolation(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root = self._make_map(doc_id)
        detail = root['children'][0]['children'][0]
        branch2 = root['children'][1]

        empty = self._notes(doc_id)
        self.assertEqual(empty['notes'], [])
        self.assertEqual(empty['counts'], {})

        first = self._add_note(doc_id, detail['id'], '  第一条\n第二行  ')['note']
        self.assertTrue(first['id'])
        self.assertEqual(first['docId'], doc_id)
        self.assertIn('学习文档', first['docTitle'])
        self.assertEqual(first['nodeId'], detail['id'])
        self.assertEqual(first['nodeText'], '细节点')
        self.assertEqual(first['path'], ['根节点', '分支一', '细节点'])
        self.assertEqual(first['body'], '第一条\n第二行')
        self.assertEqual(first['status'], 'linked')
        self.assertTrue(first['createdAt'])
        self.assertTrue(first['updatedAt'])

        second = self._add_note(doc_id, detail['id'], '第二条')['note']
        third = self._add_note(doc_id, branch2['id'], '另一个分支的笔记')['note']
        site = self._notes(doc_id)
        self.assertEqual(len(site['notes']), 3)
        self.assertEqual(site['counts'], {detail['id']: 2, branch2['id']: 1})
        self.assertEqual({n['id'] for n in site['notes']},
                         {first['id'], second['id'], third['id']})

        resp = self.client.patch('/kb/api/notes/%s' % first['id'],
                                 json={'body': ' 更新后\n内容 '})
        self.assertEqual(resp.status_code, 200, resp.text)
        patched = resp.json()['note']
        self.assertEqual(patched['body'], '更新后\n内容')
        self.assertEqual(patched['nodeId'], detail['id'])
        self.assertEqual(patched['path'], ['根节点', '分支一', '细节点'])
        self.assertEqual(patched['status'], 'linked')

        # 校验错误
        bad = [
            ('/kb/api/docs/%s/notes' % doc_id, {'body': '缺少节点'}),
            ('/kb/api/docs/%s/notes' % doc_id, {'nodeId': 'no-such-node', 'body': '内容'}),
            ('/kb/api/docs/%s/notes' % doc_id, {'nodeId': detail['id'], 'body': '   '}),
            ('/kb/api/docs/%s/notes' % doc_id,
             {'nodeId': detail['id'], 'body': 'x' * (kb.NOTE_BODY_MAX + 1)}),
        ]
        for url, payload in bad:
            r = self.client.post(url, json=payload)
            self.assertEqual(r.status_code, 400, r.text)
        self.assertIn('节点不存在', self.client.post(
            '/kb/api/docs/%s/notes' % doc_id,
            json={'nodeId': 'no-such-node', 'body': '内容'}).json()['message'])
        self.assertEqual(self.client.patch(
            '/kb/api/notes/%s' % first['id'], json={'body': '   '}).status_code, 400)
        self.assertEqual(self.client.patch(
            '/kb/api/notes/%s' % first['id'],
            json={'body': 'x' * (kb.NOTE_BODY_MAX + 1)}).status_code, 400)
        self.assertEqual(self.client.patch(
            '/kb/api/notes/no-such-note', json={'body': '内容'}).status_code, 404)
        self.assertEqual(self.client.delete('/kb/api/notes/no-such-note').status_code, 404)
        self._notes('no-such-doc', expect=404)
        r = self.client.post('/kb/api/docs/no-such-doc/notes',
                             json={'nodeId': 'n1', 'body': '内容'})
        self.assertEqual(r.status_code, 404)

        no_map_id = self._upload(b'# \xe7\xa9\xba\xe7\x99\xbd\n\xe5\x8f\xaa\xe6\x9c\x89\xe5\x86\x85\xe5\xae\xb9\xe3\x80\x82',
                                 'b.md')['doc']['id']
        r = self.client.post('/kb/api/docs/%s/notes' % no_map_id,
                             json={'nodeId': 'n1', 'body': '内容'})
        self.assertEqual(r.status_code, 400)
        self.assertIn('还没有导图', r.json()['message'])

        # 跨用户不可见、不可改
        self.user['name'] = 'u2'
        try:
            self._notes(doc_id, expect=404)
            self.assertEqual(self.client.post(
                '/kb/api/docs/%s/notes' % doc_id,
                json={'nodeId': detail['id'], 'body': '偷写'}).status_code, 404)
            self.assertEqual(self.client.patch(
                '/kb/api/notes/%s' % first['id'],
                json={'body': '偷改'}).status_code, 404)
            self.assertEqual(self.client.delete(
                '/kb/api/notes/%s' % first['id']).status_code, 404)
            self.assertEqual(self.client.post(
                '/kb/api/notes/%s/rebind' % first['id'],
                json={'nodeId': detail['id']}).status_code, 404)
            other_index = self.client.get('/kb/api/notes')
            self.assertEqual(other_index.status_code, 200, other_index.text)
            self.assertEqual(other_index.json()['notes'], [])
        finally:
            self.user['name'] = 'u1'

        deleted = self.client.delete('/kb/api/notes/%s' % third['id'])
        self.assertEqual(deleted.status_code, 200, deleted.text)
        site = self._notes(doc_id)
        self.assertEqual(len(site['notes']), 2)
        self.assertEqual(site['counts'], {detail['id']: 2})
        self.assertEqual(self._count('kb_node_notes', doc_id), 2)

    def test_notes_index_search_and_filter(self):
        doc1 = self._upload(self.SAMPLE)['doc']['id']
        root1 = self._make_map(doc1)
        detail = root1['children'][0]['children'][0]
        branch2 = root1['children'][1]
        n1 = self._add_note(doc1, detail['id'], '重点：梯度下降 50% 进度')['note']
        n2 = self._add_note(doc1, branch2['id'], '对照实验记录')['note']

        sample2 = ('# 第二篇\n\n## 丙\n另一份文档的内容。\n').encode('utf-8')
        doc2 = self._upload(sample2, '二.md')['doc']['id']
        root2 = self._make_map(doc2)
        n3 = self._add_note(doc2, root2['id'], '梯度下降 补充')['note']

        all_resp = self.client.get('/kb/api/notes')
        self.assertEqual(all_resp.status_code, 200, all_resp.text)
        data = all_resp.json()
        self.assertTrue(data['ok'])
        self.assertEqual(len(data['notes']), 3)
        self.assertFalse(data['truncated'])
        self.assertEqual(data['limit'], kb.NOTE_INDEX_LIMIT)
        self.assertEqual({n['id'] for n in data['notes']}, {n1['id'], n2['id'], n3['id']})

        def search(q=None, doc=None):
            params = {}
            if q is not None:
                params['q'] = q
            if doc is not None:
                params['docId'] = doc
            r = self.client.get('/kb/api/notes', params=params)
            self.assertEqual(r.status_code, 200, r.text)
            return {n['id'] for n in r.json()['notes']}

        # 正文 / 节点文字 / 路径 / 文档标题
        self.assertEqual(search('梯度下降'), {n1['id'], n3['id']})
        self.assertEqual(search('细节点'), {n1['id']})
        self.assertEqual(search('分支一'), {n1['id']})
        self.assertEqual(search('第二篇'), {n3['id']})
        self.assertEqual(search('50%'), {n1['id']})
        self.assertEqual(search('50_'), set())
        self.assertEqual(search('不存在的关键词'), set())
        self.assertEqual(search(doc=doc1), {n1['id'], n2['id']})
        self.assertEqual(search(q='梯度下降', doc=doc2), {n3['id']})
        self.assertEqual(search(doc='no-such-doc'), set())

        self.user['name'] = 'u2'
        try:
            r = self.client.get('/kb/api/notes', params={'q': '梯度下降'})
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(r.json()['notes'], [])
        finally:
            self.user['name'] = 'u1'

    def test_notes_relink_orphan_rebind_and_cascade(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        root1 = self._make_map(doc_id)
        detail1 = root1['children'][0]['children'][0]
        branch2_1 = root1['children'][1]
        note_detail = self._add_note(doc_id, detail1['id'], '跟着节点走')['note']
        note_branch = self._add_note(doc_id, branch2_1['id'], '分支二的笔记')['note']

        # 1) 同结构重新生成：节点 ID 全变了，按完整路径重新绑定
        root2 = self._make_map(doc_id)
        detail2 = root2['children'][0]['children'][0]
        branch2_2 = root2['children'][1]
        self.assertNotEqual(detail2['id'], detail1['id'])
        site = self._notes(doc_id)
        by_id = {n['id']: n for n in site['notes']}
        self.assertEqual(by_id[note_detail['id']]['nodeId'], detail2['id'])
        self.assertEqual(by_id[note_detail['id']]['status'], 'linked')
        self.assertEqual(by_id[note_detail['id']]['path'], ['根节点', '分支一', '细节点'])
        self.assertEqual(by_id[note_branch['id']]['nodeId'], branch2_2['id'])
        self.assertEqual(site['counts'], {detail2['id']: 1, branch2_2['id']: 1})

        # 2) 路径变了但节点文字还在：按节点文字重新绑定并更新路径
        alt_map = ('```json\n{"title":"重组导图","nodes":[{"text":"新根","children":['
                   '{"text":"新分支","children":[{"text":"细节点","children":[]}]},'
                   '{"text":"分支二","children":[]}]}]}\n```')
        root3 = self._make_map(doc_id, alt_map)
        detail3 = root3['children'][0]['children'][0]
        branch2_3 = root3['children'][1]
        site = self._notes(doc_id)
        by_id = {n['id']: n for n in site['notes']}
        self.assertEqual(by_id[note_detail['id']]['nodeId'], detail3['id'])
        self.assertEqual(by_id[note_detail['id']]['status'], 'linked')
        self.assertEqual(by_id[note_detail['id']]['path'], ['新根', '新分支', '细节点'])
        self.assertEqual(by_id[note_branch['id']]['nodeId'], branch2_3['id'])
        self.assertEqual(by_id[note_branch['id']]['path'], ['新根', '分支二'])

        # 3) 节点被删掉：笔记保留为未归档，不跟着导图丢
        drop_map = ('```json\n{"title":"删减导图","nodes":[{"text":"新根","children":['
                    '{"text":"分支二","children":[]},'
                    '{"text":"额外分支","children":[]}]}]}\n```')
        root4 = self._make_map(doc_id, drop_map)
        branch2_4 = root4['children'][0]
        site = self._notes(doc_id)
        self.assertEqual(len(site['notes']), 2)
        by_id = {n['id']: n for n in site['notes']}
        orphan = by_id[note_detail['id']]
        self.assertEqual(orphan['status'], 'orphan')
        self.assertEqual(orphan['nodeId'], detail3['id'])
        self.assertEqual(orphan['nodeText'], '细节点')
        self.assertEqual(orphan['path'], ['新根', '新分支', '细节点'])
        self.assertEqual(site['counts'], {branch2_4['id']: 1})
        self.assertEqual(by_id[note_branch['id']]['status'], 'linked')
        self.assertEqual(by_id[note_branch['id']]['nodeId'], branch2_4['id'])

        index = self.client.get('/kb/api/notes').json()['notes']
        idx_by_id = {n['id']: n for n in index}
        self.assertEqual(idx_by_id[note_detail['id']]['status'], 'orphan')

        # 4) 手动重新绑定到当前导图里的节点
        r = self.client.post('/kb/api/notes/%s/rebind' % note_detail['id'],
                             json={'nodeId': branch2_4['id']})
        self.assertEqual(r.status_code, 200, r.text)
        rebound = r.json()['note']
        self.assertEqual(rebound['status'], 'linked')
        self.assertEqual(rebound['nodeId'], branch2_4['id'])
        self.assertEqual(rebound['nodeText'], '分支二')
        self.assertEqual(rebound['path'], ['新根', '分支二'])
        site = self._notes(doc_id)
        self.assertEqual(site['counts'], {branch2_4['id']: 2})

        # 重新绑定校验
        self.assertEqual(self.client.post(
            '/kb/api/notes/%s/rebind' % note_detail['id'],
            json={'nodeId': ''}).status_code, 400)
        self.assertEqual(self.client.post(
            '/kb/api/notes/%s/rebind' % note_detail['id'],
            json={'nodeId': 'no-such-node'}).status_code, 400)
        self.assertEqual(self.client.post(
            '/kb/api/notes/no-such-note/rebind',
            json={'nodeId': branch2_4['id']}).status_code, 404)

        # 5) 删除文档级联删除笔记
        self.assertEqual(self._count('kb_node_notes', doc_id), 2)
        deleted = self.client.delete('/kb/api/docs/%s' % doc_id)
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(self._count('kb_node_notes', doc_id), 0)
        self.assertEqual(self.client.get('/kb/api/notes').json()['notes'], [])


_GRAPH_JSON = json.dumps({
    'entities': [
        {'name': '机器学习', 'type': '方法', 'aliases': ['ML'], 'desc': '让计算机从数据中学习', 'importance': 4},
        {'name': '人工智能', 'type': '概念', 'aliases': ['AI'], 'desc': '研究智能的学科', 'importance': 5},
        {'name': '火车', 'type': '其他', 'aliases': [], 'desc': '交通工具', 'importance': 2},
    ],
    'relations': [
        {'source': '机器学习', 'target': '人工智能', 'label': '属于',
         'evidence': '机器学习是人工智能的一个分支', 'chunks': [1]},
        {'source': '火车', 'target': '人工智能', 'label': '相关',
         'evidence': '文档里根本不存在这句话', 'chunks': [1]},
    ],
}, ensure_ascii=False)


class GraphNormalizeTest(_EnvCase):
    CHUNKS = [
        {'seq': 0, 'heading': '人工智能', 'text': '机器学习是人工智能的一个分支，用于模式识别。'},
        {'seq': 1, 'heading': '交通', 'text': '火车和飞机是常见的长途交通方式。'},
    ]

    def test_merge_aliases_validate_evidence_and_dedupe(self):
        raw = [
            {'entities': [
                {'name': '机器学习', 'type': '技术', 'aliases': ['ML'], 'desc': '短说明', 'importance': 9},
                {'name': '人工智能', 'type': '概念', 'aliases': ['AI'], 'desc': '研究智能的学科', 'importance': 4},
                {'name': 'ML', 'type': '概念', 'aliases': [], 'desc': '更长一些的实体说明', 'importance': 2},
                {'name': '火车', 'type': '事件', 'aliases': [], 'desc': '', 'importance': 1},
                {'name': 'x', 'type': '概念', 'aliases': [], 'desc': '', 'importance': 3},
            ], 'relations': [
                {'source': '机器学习', 'target': '人工智能', 'label': '属于',
                 'evidence': '机器学习是 人工智能的一个分支', 'chunks': [1]},
                {'source': 'ML', 'target': '人工智能', 'label': '属于',
                 'evidence': '用于模式识别', 'chunks': [9]},
                {'source': '机器学习', 'target': '机器学习', 'label': '自指',
                 'evidence': '机器学习是人工智能的一个分支', 'chunks': [1]},
                {'source': '火车', 'target': '人工智能', 'label': '相关',
                 'evidence': '这句话不在原文里', 'chunks': [1]},
            ]},
        ]
        payload = kb._normalize_graph(raw, self.CHUNKS)
        entities = payload['entities']
        names = [e['name'] for e in entities]
        self.assertEqual(names, ['机器学习', '人工智能'])
        self.assertIn('ML', entities[0]['aliases'])
        self.assertEqual(entities[0]['importance'], 5)
        self.assertEqual(entities[0]['type'], '方法')
        self.assertEqual(entities[0]['degree'], 1)
        self.assertEqual(entities[0]['chunks'], [0])
        self.assertEqual(len(payload['relations']), 1)
        rel = payload['relations'][0]
        self.assertEqual(rel['label'], '属于')
        self.assertEqual(rel['weight'], 2)
        self.assertEqual(rel['chunks'], [0])
        self.assertEqual(rel['evidence'], '机器学习是 人工智能的一个分支')
        self.assertEqual(payload['version'], 1)
        self.assertEqual(payload['stats'], {
            'entityCount': 2, 'relationCount': 1, 'truncated': False, 'sourceChunks': 2,
        })
        self.assertEqual([c['seq'] for c in payload['chunks']], [0])

    def test_no_relations_keeps_top_entities(self):
        raw = [{'entities': [
            {'name': '实体%d' % i, 'type': '概念', 'importance': i % 5 + 1} for i in range(30)
        ], 'relations': []}]
        payload = kb._normalize_graph(raw, self.CHUNKS)
        self.assertEqual(len(payload['entities']), 20)
        self.assertEqual(payload['relations'], [])
        self.assertTrue(any(e['degree'] == 0 for e in payload['entities']))

    def test_caps_and_truncated_flag(self):
        ents = [{'name': '实体%d' % i, 'type': '概念', 'importance': 3} for i in range(6)]
        rels = []
        for i in range(5):
            rels.append({'source': '实体0', 'target': '实体%d' % (i + 1),
                         'label': '连接', 'evidence': '机器学习是人工智能的一个分支', 'chunks': [1]})
        raw = [{'entities': ents, 'relations': rels}]
        with mock.patch.object(kb, 'GRAPH_MAX_ENTITIES', 3), \
                mock.patch.object(kb, 'GRAPH_MAX_RELATIONS', 2):
            payload = kb._normalize_graph(raw, self.CHUNKS)
        self.assertTrue(payload['stats']['truncated'])
        self.assertLessEqual(len(payload['entities']), 3)
        self.assertEqual(len(payload['relations']), 2)

    def test_batches_labels_and_sampling(self):
        chunks = [{'seq': i, 'heading': '节%d' % i, 'text': '内容%d' % i} for i in range(10)]
        batches, sampled = kb._graph_batches(chunks)
        self.assertFalse(sampled)
        self.assertEqual(len(batches), 3)  # 每批 4 段
        self.assertIn('[1] 第1段（节0）', batches[0])
        self.assertIn('[4] 第4段（节3）', batches[0])
        self.assertIn('[10] 第10段（节9）', batches[2])
        with mock.patch.object(kb, 'GRAPH_MAX_BATCHES', 2):
            batches2, sampled2 = kb._graph_batches(chunks)
        self.assertTrue(sampled2)
        self.assertEqual(len(batches2), 2)
        msg = kb._graph_user_message('标题', 1, 2, batches[0])
        self.assertIn('文档片段 1/2', msg)
        self.assertIn('文档标题：标题', msg)

    def test_extract_json_object(self):
        self.assertEqual(kb._extract_json_object('```json\n{"a":1}\n```'), {'a': 1})
        self.assertEqual(kb._extract_json_object('前言 {"a": {"b": 2}} 后记'), {'a': {'b': 2}})
        with self.assertRaises(ValueError):
            kb._extract_json_object('不是 JSON')
        self.assertEqual(kb._graph_type('技术方法'), '方法')
        self.assertEqual(kb._graph_type(''), '概念')
        self.assertEqual(kb._graph_type('天马行空'), '其他')


class GraphApiTest(_ApiCase):
    SAMPLE = ('# 文档\n\n## 人工智能\n机器学习是人工智能的一个分支，用于模式识别。\n\n'
              '## 交通\n火车和飞机是常见的长途交通方式。\n').encode('utf-8')

    def _set_graph_row(self, doc_id, fields):
        conn = storage.connect()
        try:
            cols = ', '.join('%s=?' % k for k in fields)
            conn.execute('UPDATE kb_graphs SET ' + cols + ' WHERE doc_id=?',
                         list(fields.values()) + [doc_id])
            conn.commit()
        finally:
            conn.close()

    def test_generate_and_get_graph(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        doc = self._doc(doc_id)
        self.assertEqual(doc['graphStatus'], 'none')
        self.assertFalse(doc['hasGraph'])
        empty = self.client.get('/kb/api/docs/%s/graph' % doc_id)
        self.assertEqual(empty.status_code, 200)
        self.assertIsNone(empty.json()['graph'])
        self.assertEqual(empty.json()['graphStatus'], 'none')

        with mock.patch.object(kb, '_chat', return_value=_GRAPH_JSON) as chat:
            resp = self.client.post('/kb/api/docs/%s/graph' % doc_id)
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertTrue(data['ok'])
        payload = data['graph']
        self.assertEqual(payload['version'], 1)
        self.assertEqual([e['name'] for e in payload['entities']], ['人工智能', '机器学习'])
        self.assertEqual(len(payload['relations']), 1)
        self.assertEqual(data['stats']['entityCount'], 2)
        self.assertEqual(data['graphStatus'], 'ok')
        self.assertTrue(data['hasGraph'])
        self.assertEqual(chat.call_count, 1)
        prompt = chat.call_args[0][0][1]['content']
        self.assertIn('[1] 第1段', prompt)

        got = self.client.get('/kb/api/docs/%s/graph' % doc_id).json()
        self.assertEqual(got['graph']['stats']['entityCount'], 2)
        self.assertEqual(got['graphStatus'], 'ok')

        listing = self.client.get('/kb/api/docs').json()['docs'][0]
        self.assertTrue(listing['hasGraph'])
        self.assertEqual(listing['graphStatus'], 'ok')
        self.assertEqual(listing['graphStats']['entityCount'], 2)
        self.assertEqual(listing['graphStats']['relationCount'], 1)
        detail = self._doc(doc_id)
        self.assertTrue(detail['hasGraph'])
        self.assertEqual(detail['graphStats']['entityCount'], 2)
        self.assertTrue(detail['graphUpdatedAt'])
        # 图谱与导图互不影响
        self.assertFalse(detail['hasMap'])

    def test_bad_reply_failed_and_keeps_old_graph(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value=_GRAPH_JSON):
            self.client.post('/kb/api/docs/%s/graph' % doc_id)
        with mock.patch.object(kb, '_chat', return_value='完全不是 JSON'):
            resp = self.client.post('/kb/api/docs/%s/graph' % doc_id)
        self.assertEqual(resp.status_code, 502)
        self.assertFalse(resp.json()['ok'])
        got = self.client.get('/kb/api/docs/%s/graph' % doc_id).json()
        self.assertEqual(got['graphStatus'], 'failed')
        self.assertIn('图谱抽取失败', got['graphError'])
        self.assertTrue(got['hasGraph'])
        self.assertIsNotNone(got['graph'])
        self.assertEqual(len(got['graph']['entities']), 2)

    def test_no_usable_entities_failed(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value='{"entities":[],"relations":[]}'):
            resp = self.client.post('/kb/api/docs/%s/graph' % doc_id)
        self.assertEqual(resp.status_code, 502)
        self.assertIn('没有从文档里抽取出', resp.json()['message'])
        self.assertEqual(self._doc(doc_id)['graphStatus'], 'failed')

    def test_running_409_and_stale_normalized(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value=_GRAPH_JSON):
            self.client.post('/kb/api/docs/%s/graph' % doc_id)
        self._set_graph_row(doc_id, {'status': 'running',
                                     'updated_at': storage.now_str()})
        resp = self.client.post('/kb/api/docs/%s/graph' % doc_id)
        self.assertEqual(resp.status_code, 409)
        got = self.client.get('/kb/api/docs/%s/graph' % doc_id).json()
        self.assertEqual(got['graphStatus'], 'running')

        self._set_graph_row(doc_id, {'status': 'running',
                                     'updated_at': '2000-01-01 00:00:00',
                                     'error': ''})
        got = self.client.get('/kb/api/docs/%s/graph' % doc_id).json()
        self.assertEqual(got['graphStatus'], 'failed')
        self.assertIn('中断', got['graphError'])
        self.assertIsNotNone(got['graph'])  # 旧图谱仍在
        detail = self._doc(doc_id)
        self.assertEqual(detail['graphStatus'], 'failed')
        self.assertIn('中断', detail['graphError'])

    def test_ownership_404_and_cascade(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value=_GRAPH_JSON):
            self.client.post('/kb/api/docs/%s/graph' % doc_id)
        self.assertEqual(self._count('kb_graphs', doc_id), 1)
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/kb/api/docs/%s/graph' % doc_id).status_code, 404)
        self.assertEqual(self.client.post('/kb/api/docs/%s/graph' % doc_id).status_code, 404)
        self.user['name'] = 'u1'
        resp = self.client.delete('/kb/api/docs/%s' % doc_id)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(self._count('kb_graphs', doc_id), 0)


class AskApiTest(_ApiCase):
    SAMPLE = ('# 文档\n\n## 人工智能\n机器学习是人工智能的一个分支，用于模式识别。\n\n'
              '## 交通\n火车和飞机是常见的长途交通方式。\n').encode('utf-8')

    def _make_hybrid_doc(self):
        os.environ['EMBED_API_KEY'] = 'test-key'
        os.environ['EMBED_MODEL'] = 'm'
        os.environ['EMBED_DIM'] = '2'
        self.embed_result_fn = lambda texts: {
            'vectors': [[1.0, 0.0] if ('人工智能' in t or '机器学习' in t) else [0.0, 1.0]
                        for t in texts],
            'model': 'm', 'dim': 2, 'status': 'ok', 'error': '',
        }
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value=_MAP_JSON):
            self.client.post('/kb/api/docs/%s/map' % doc_id)
        return doc_id

    def test_hybrid_ask_focus_citations_and_persistence(self):
        doc_id = self._make_hybrid_doc()
        captured = {}

        def fake_chat(messages, **kwargs):
            captured['messages'] = messages
            return '人工智能包含机器学习[1]，火车是交通[9]。'

        with mock.patch.object(kb, '_chat', side_effect=fake_chat):
            resp = self.client.post('/kb/api/docs/%s/ask' % doc_id, json={
                'question': '人工智能是什么',
                'focus': [{'text': '分支一', 'path': ['根节点']}],
            })
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['mode'], 'hybrid')
        self.assertEqual(data['degraded'], '')
        self.assertTrue(data['grounded'])
        self.assertNotIn('[9]', data['answer'])
        self.assertIn('[1]', data['answer'])
        self.assertTrue(data['sources'])
        self.assertEqual(data['sources'][0]['n'], 1)
        self.assertTrue(data['userMessageId'])
        self.assertTrue(data['assistantMessageId'])

        prompt = captured['messages'][-1]['content']
        self.assertIn('【文档摘录】', prompt)
        self.assertIn('当前聚焦路径：根节点 > 分支一', prompt)
        self.assertIn('（当前聚焦）', prompt)
        self.assertIn('人工智能', prompt)

        msgs = self.client.get('/kb/api/docs/%s/messages' % doc_id).json()['messages']
        self.assertEqual([m['role'] for m in msgs], ['user', 'assistant'])
        self.assertEqual(msgs[0]['content'], '人工智能是什么')
        self.assertEqual(msgs[1]['mode'], 'hybrid')
        self.assertTrue(msgs[1]['citations'])

        cleared = self.client.delete('/kb/api/docs/%s/messages' % doc_id)
        self.assertEqual(cleared.status_code, 200)
        self.assertEqual(self.client.get('/kb/api/docs/%s/messages' % doc_id).json()['messages'], [])

    def test_ungrounded_answer(self):
        doc_id = self._make_hybrid_doc()
        with mock.patch.object(kb, '_chat', return_value='没有标注来源的回答。'):
            data = self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                    json={'question': '人工智能是什么'}).json()
        self.assertFalse(data['grounded'])
        self.assertEqual(data['sources'], [])

    def test_bm25_degraded_without_key(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        with mock.patch.object(kb, '_chat', return_value='机器学习是分支[1]。') as chat:
            data = self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                    json={'question': '机器学习是什么'}).json()
        self.assertEqual(data['mode'], 'bm25')
        self.assertIn('EMBED_API_KEY', data['degraded'])
        self.assertTrue(data['grounded'])
        prompt = chat.call_args[0][0][-1]['content']
        self.assertIn('机器学习', prompt)

    def test_bm25_degraded_stale_model(self):
        doc_id = self._make_hybrid_doc()
        os.environ['EMBED_MODEL'] = 'new-model'
        with mock.patch.object(kb, '_chat', return_value='答案[1]'):
            data = self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                    json={'question': '人工智能'}).json()
        self.assertEqual(data['mode'], 'bm25')
        self.assertIn('重建向量', data['degraded'])

    def test_bm25_degraded_when_query_embed_fails(self):
        doc_id = self._make_hybrid_doc()
        self.embed_result_fn = lambda texts: {
            'vectors': [None], 'model': 'm', 'dim': 2,
            'status': 'failed', 'error': '查询向量化失败啦',
        }
        with mock.patch.object(kb, '_chat', return_value='答案[1]'):
            data = self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                    json={'question': '人工智能'}).json()
        self.assertEqual(data['mode'], 'bm25')
        self.assertIn('查询向量化失败', data['degraded'])

    def test_ask_validation(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        self.assertEqual(self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                          json={'question': '  '}).status_code, 400)
        long_q = 'x' * (kb.QUESTION_MAX + 1)
        self.assertEqual(self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                          json={'question': long_q}).status_code, 400)
        self.assertEqual(self.client.post('/kb/api/docs/missing/ask',
                                          json={'question': 'hi'}).status_code, 404)

    def test_llm_failure_does_not_persist(self):
        doc_id = self._make_hybrid_doc()
        with mock.patch.object(kb, '_chat',
                               side_effect=kb.KbError('模型超时了', 502)):
            resp = self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                    json={'question': '人工智能是什么'})
        self.assertEqual(resp.status_code, 502)
        self.assertEqual(self.client.get('/kb/api/docs/%s/messages' % doc_id).json()['messages'], [])

    def test_history_included_in_prompt(self):
        doc_id = self._make_hybrid_doc()
        captured = []

        def fake_chat(messages, **kwargs):
            captured.append(messages)
            return '第一次回答[1]'

        with mock.patch.object(kb, '_chat', side_effect=fake_chat):
            self.client.post('/kb/api/docs/%s/ask' % doc_id,
                             json={'question': '第一问人工智能'})
        with mock.patch.object(kb, '_chat', side_effect=fake_chat):
            self.client.post('/kb/api/docs/%s/ask' % doc_id,
                             json={'question': '第二问'})
        second = captured[-1]
        contents = [m['content'] for m in second if m['role'] != 'system']
        self.assertTrue(any('第一问人工智能' in c for c in contents))
        self.assertTrue(any('第一次回答[1]' in c for c in contents))


class AskWebModeTest(_ApiCase):
    SAMPLE = AskApiTest.SAMPLE
    WEB_SOURCES = [
        {
            'rank': 1, 'title': '机器学习入门', 'url': 'https://example.com/ml',
            'host': 'example.com', 'domain': 'example.com',
            'snippet': '摘要', 'summary': '',
            'main_text': '机器学习是人工智能的一个分支，用于模式识别与预测。' * 8,
            'published_time': '2026-01-02', 'relevance': None,
            'kind': 'web', 'quality': '综合网络',
        },
        {
            'rank': 2, 'title': '重复链接', 'url': 'https://example.com/ml',
            'host': 'example.com', 'main_text': '重复内容', 'kind': 'web',
            'quality': '综合网络',
        },
    ]

    def _doc(self):
        return self._upload(self.SAMPLE)['doc']['id']

    def test_web_mode_searches_internet_and_cites_sources(self):
        doc_id = self._doc()
        os.environ['ALIYUN_IQS_API_KEY'] = 'test-key'
        captured = {}

        def fake_iqs(query, mode, time_range, knowledge='general'):
            captured['query'] = query
            captured['mode'] = mode
            captured['time_range'] = time_range
            return self.WEB_SOURCES, {'engine': 'CNLiteBasic', 'search_ms': 10}

        def fake_chat(messages, **kwargs):
            captured['messages'] = messages
            return '机器学习也能用于预测[1]，越界引用[7]会被清理。'

        with mock.patch.object(kb.web_search, 'iqs_search', side_effect=fake_iqs), \
                mock.patch.object(kb, '_chat', side_effect=fake_chat):
            resp = self.client.post('/kb/api/docs/%s/ask' % doc_id, json={
                'question': '机器学习还能怎么发散？',
                'focus': [{'text': '机器学习', 'path': ['人工智能']}],
                'mode': 'web',
            })
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['mode'], 'web')
        self.assertTrue(data['grounded'])
        self.assertEqual(data['answer'].count('[1]'), 1)
        self.assertNotIn('[7]', data['answer'])
        self.assertEqual(len(data['sources']), 1)
        src = data['sources'][0]
        self.assertEqual(src['n'], 1)
        self.assertEqual(src['title'], '机器学习入门')
        self.assertEqual(src['url'], 'https://example.com/ml')
        self.assertEqual(src['host'], 'example.com')
        self.assertEqual(src['publishedTime'], '2026-01-02')
        self.assertIn('机器学习', src['text'])
        self.assertIn('机器学习', captured['query'])
        self.assertIn('人工智能', captured['query'])
        self.assertEqual(captured['mode'], 'quick')
        self.assertEqual(captured['time_range'], 'NoLimit')
        prompt = captured['messages'][-1]['content']
        self.assertIn('【网络资料】', prompt)
        self.assertIn('https://example.com/ml', prompt)
        self.assertIn('当前聚焦路径：人工智能 > 机器学习', prompt)
        self.assertNotIn('【文档摘录】', prompt)
        msgs = self.client.get('/kb/api/docs/%s/messages' % doc_id).json()['messages']
        self.assertEqual([m['mode'] for m in msgs], ['web', 'web'])
        self.assertEqual(msgs[1]['citations'][0]['url'], 'https://example.com/ml')

    def test_web_mode_without_search_key(self):
        doc_id = self._doc()
        os.environ.pop('ALIYUN_IQS_API_KEY', None)
        resp = self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                json={'question': '随便问问', 'mode': 'web'})
        self.assertEqual(resp.status_code, 503)
        self.assertIn('ALIYUN_IQS_API_KEY', resp.json()['message'])
        self.assertEqual(self.client.get('/kb/api/docs/%s/messages' % doc_id).json()['messages'], [])

    def test_web_mode_search_error_and_empty_results(self):
        doc_id = self._doc()
        os.environ['ALIYUN_IQS_API_KEY'] = 'test-key'

        def boom(*args, **kwargs):
            raise kb.web_search.IQSError('联网搜索超时，稍后再试。')

        with mock.patch.object(kb.web_search, 'iqs_search', side_effect=boom):
            resp = self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                    json={'question': '问问', 'mode': 'web'})
        self.assertEqual(resp.status_code, 502)
        self.assertIn('超时', resp.json()['message'])
        self.assertEqual(self.client.get('/kb/api/docs/%s/messages' % doc_id).json()['messages'], [])

        with mock.patch.object(kb.web_search, 'iqs_search', return_value=([], {})), \
                mock.patch.object(kb, '_chat') as chat:
            resp = self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                    json={'question': '问问', 'mode': 'web'})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()
        self.assertEqual(data['mode'], 'web')
        self.assertFalse(data['grounded'])
        self.assertEqual(data['sources'], [])
        chat.assert_not_called()

    def test_unknown_ask_mode_rejected(self):
        doc_id = self._doc()
        resp = self.client.post('/kb/api/docs/%s/ask' % doc_id,
                                json={'question': '问问', 'mode': 'bad'})
        self.assertEqual(resp.status_code, 400)


# =========================================================
# study_map 公开函数回归
# =========================================================
class StudyMapHelperTest(_EnvCase):
    def test_parse_ai_map(self):
        parsed = study_map.parse_ai_map(_MAP_JSON, '兜底标题')
        self.assertEqual(parsed['title'], '测试导图')
        self.assertEqual(len(parsed['nodes']), 1)
        self.assertEqual(parsed['nodes'][0]['text'], '根节点')
        self.assertGreaterEqual(parsed['nodeCount'], 4)
        with self.assertRaises(ValueError):
            study_map.parse_ai_map('not json at all', 'x')

    def test_parse_ai_map_keeps_deep_levels_and_accepts_max_nodes(self):
        parsed = study_map.parse_ai_map(_DEEP_MAP_JSON, '兜底')
        self.assertEqual(parsed['nodeCount'], 6)
        node = parsed['nodes'][0]
        depth = 1
        while node.get('children'):
            node = node['children'][0]
            depth += 1
        self.assertEqual(depth, 6)
        big = {'title': '大图', 'nodes': [{'text': '根主题', 'children': [
            {'text': '分支%03d' % i, 'children': []} for i in range(124)]}]}
        raw = json.dumps(big, ensure_ascii=False)
        with self.assertRaises(ValueError):
            study_map.parse_ai_map(raw, '兜底')
        parsed = study_map.parse_ai_map(raw, '兜底', max_nodes=160)
        self.assertEqual(parsed['nodeCount'], 125)

    def test_save_map_copy(self):
        nodes = [{'text': '根', 'children': [{'text': '子'}]}]
        out = study_map.save_map_copy('u1', ' 我的导图 ', nodes)
        self.assertTrue(out['recordId'])
        self.assertEqual(out['title'], '我的导图')
        records = storage.list_records('study-map', 'u1')
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]['id'], out['recordId'])
        payload = records[0]['payload']
        if isinstance(payload, str):
            payload = json.loads(payload)
        self.assertEqual(payload['nodes'][0]['text'], '根')
        self.assertEqual(len(payload['nodes'][0]['children']), 1)
        with mock.patch.object(study_map, 'LIST_MAX', 1):
            with self.assertRaises(study_map.MapError):
                study_map.save_map_copy('u1', '第二张', nodes)


class AskHelperUnitTest(_EnvCase):
    def test_source_numbers_category_and_ref_points(self):
        self.assertEqual(kb._ask_category('核心理解'), 'core')
        self.assertEqual(kb._ask_category('argument'), 'argument')
        self.assertEqual(kb._ask_category('反思'), 'apply')
        self.assertEqual(kb._ask_category(''), 'core')
        self.assertEqual(kb._ask_category('something-else'), 'core')
        self.assertEqual(kb._ask_source_numbers([1, '2', 99, 1, {'n': 3}, True], 5), [1, 2, 3])
        self.assertEqual(kb._ask_source_numbers('1, 2；2', 2), [1, 2])
        self.assertEqual(kb._ask_source_numbers([4, 5, 6, 7], 10), [4, 5, 6])
        self.assertEqual(kb._ask_source_numbers(None, 5), [])
        refs = kb._ask_ref_points('要点一\n要点二；要点一\n\n- 要点三')
        self.assertEqual(refs, ['要点一', '要点二', '要点三'])
        self.assertEqual(kb._ask_ref_points([{'text': '甲'}, '乙', '乙', 'x' * 300]),
                         ['甲', '乙', 'x' * 240])
        self.assertEqual(len(kb._ask_ref_points([str(i) for i in range(20)])), 5)

    def test_pick_even_and_context_long_doc(self):
        items = list(range(10))
        picked = kb._ask_pick_even(items, 3)
        self.assertEqual(len(picked), 3)
        self.assertEqual(picked[0], 0)
        self.assertEqual(picked[-1], 9)
        self.assertEqual(len(set(picked)), 3)
        self.assertEqual(kb._ask_pick_even(items, 3), kb._ask_pick_even(items, 3))
        self.assertEqual(kb._ask_pick_even(items, 20), items)
        with self.assertRaises(kb.KbError):
            kb._ask_helper_context([{'text': '   ', 'seq': 0}], 1000)
        chunks = [
            {'id': i + 1, 'seq': i, 'heading': '第%d节' % i,
             'text': ('第%d段内容' % i) + '甲' * 600}
            for i in range(40)
        ]
        context, sources = kb._ask_helper_context(chunks, 12000)
        self.assertLessEqual(len(context), 12000)
        self.assertEqual(len(sources), kb.ASK_HELPER_CONTEXT_CHUNKS)
        self.assertEqual(sources[0]['seq'], 0)
        self.assertEqual(sources[-1]['seq'], 39)
        self.assertEqual(sources[0]['chunkId'], 1)
        self.assertTrue(sources[0]['text'].startswith('第0段内容'))
        self.assertIn('[1]', context)
        self.assertIn('[%d]' % len(sources), context)
        self.assertIn('第 1 段', context)
        self.assertIn('第 40 段', context)
        # 每段摘录按预算截断，不把全文都塞进去
        self.assertLess(len(sources[0]['text']), 700)

    def test_normalize_validates_sources_dedupes_and_caps(self):
        sources = [
            {'n': 1, 'chunkId': 11, 'seq': 0, 'heading': '甲', 'text': '原文一'},
            {'n': 2, 'chunkId': 12, 'seq': 1, 'heading': '乙', 'text': '原文二'},
            {'n': 3, 'chunkId': 13, 'seq': 2, 'heading': '', 'text': '原文三'},
        ]
        questions = []
        for i in range(14):
            q = {
                'category': ['核心理解', 'argument', 'apply'][i % 3],
                'question': '问题%d？' % i,
                'why': '原因%d' % i,
                'hint': '提示%d' % i,
                'refPoints': ['参考%d-a' % i, '参考%d-b' % i],
                'sources': [0, 2, 4, '3', 2],
            }
            if i == 1:
                q['question'] = '问题0？'  # 重复题去重
            questions.append(q)
        points = [{'text': '要点%d' % i, 'sources': [1, 99]} for i in range(8)]
        raw = '```json\n' + json.dumps({
            'summary': {'oneLine': ' 一句话\t主旨 ', 'points': points},
            'questions': questions,
        }, ensure_ascii=False) + '\n```'
        out = kb._normalize_ask_helper(raw, sources)
        self.assertEqual(out['summary']['oneLine'], '一句话 主旨')
        self.assertEqual(len(out['summary']['points']), 5)
        self.assertEqual([p['sources'][0]['n'] for p in out['summary']['points']], [1] * 5)
        self.assertEqual(len(out['items']), kb.ASK_HELPER_MAX_ITEMS)
        first = out['items'][0]
        self.assertEqual(first['category'], 'core')
        self.assertEqual([s['n'] for s in first['sources']], [2, 3])
        self.assertEqual(first['sources'][0]['text'], '原文二')
        self.assertEqual(first['refPoints'], ['参考0-a', '参考0-b'])
        self.assertEqual(len(first['sources']), 2)
        self.assertEqual(out['items'][1]['category'], 'apply')
        self.assertEqual(out['items'][3]['category'], 'argument')
        for item in out['items']:
            self.assertIn(item['category'], kb.ASK_HELPER_CATEGORIES)
        with self.assertRaises(ValueError):
            kb._normalize_ask_helper('不是 JSON', sources)
        with self.assertRaises(ValueError):
            kb._normalize_ask_helper('{"summary":{},"questions":[]}', sources)
        truncated = kb._normalize_ask_helper(json.dumps({
            'summary': {}, 'questions': [{'question': '问' * 500, 'sources': []}],
        }), sources)
        self.assertEqual(len(truncated['items'][0]['question']), kb.ASK_HELPER_QUESTION_MAX)


class AskHelperApiTest(_ApiCase):
    SAMPLE = ('# 学习文档\n\n## 甲\n机器学习是人工智能的一个分支，用于模式识别。\n\n'
              '## 乙\n火车和飞机是常见的长途交通方式。\n').encode('utf-8')

    def _reply(self, questions=None, one_line='本文介绍人工智能与交通。'):
        if questions is None:
            questions = [
                {'category': '核心理解', 'question': '机器学习与人工智能是什么关系？',
                 'why': '考察核心概念', 'hint': '回看第一段',
                 'refPoints': '机器学习是人工智能的分支\n用于模式识别', 'sources': [1, 99]},
                {'category': 'argument', 'question': '作者如何说明交通方式？',
                 'why': '考查论证', 'hint': '列举例子',
                 'refPoints': ['火车和飞机'], 'sources': ['2']},
                {'category': 'apply', 'question': '你会如何应用机器学习？',
                 'why': '迁移应用', 'hint': '举一个场景',
                 'refPoints': ['结合模式识别'], 'sources': [1]},
            ]
        return '```json\n' + json.dumps({
            'summary': {
                'oneLine': one_line,
                'points': [
                    {'text': '机器学习是人工智能的分支', 'sources': [1, 99]},
                    {'text': '火车飞机是长途交通', 'sources': ['2']},
                ],
            },
            'questions': questions,
        }, ensure_ascii=False) + '\n```'

    def _gen(self, doc_id, reply=None, expect=200):
        if reply is None:
            reply = self._reply()
        with mock.patch.object(kb, '_chat', return_value=reply) as chat:
            resp = self.client.post('/kb/api/docs/%s/ask-helper' % doc_id)
        self.assertEqual(resp.status_code, expect, resp.text)
        return resp, chat

    def _get_pack(self, doc_id, expect=200):
        resp = self.client.get('/kb/api/docs/%s/ask-helper' % doc_id)
        self.assertEqual(resp.status_code, expect, resp.text)
        return resp.json().get('pack')

    def test_generate_get_and_map_outline(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        self.assertIsNone(self._get_pack(doc_id))
        with mock.patch.object(kb, '_chat', return_value=_MAP_JSON):
            self.client.post('/kb/api/docs/%s/map' % doc_id)
        resp, chat = self._gen(doc_id)
        data = resp.json()
        self.assertTrue(data['ok'])
        pack = data['pack']
        self.assertEqual(pack['docId'], doc_id)
        self.assertEqual(pack['summary']['oneLine'], '本文介绍人工智能与交通。')
        self.assertEqual(len(pack['summary']['points']), 2)
        self.assertEqual([s['n'] for s in pack['summary']['points'][0]['sources']], [1])
        self.assertEqual(len(pack['items']), 3)
        q1, q2, q3 = pack['items']
        self.assertEqual(q1['origin'], 'ai')
        self.assertEqual(q1['status'], 'new')
        self.assertEqual(q1['category'], 'core')
        self.assertEqual([s['n'] for s in q1['sources']], [1])
        src = q1['sources'][0]
        for key in ('n', 'chunkId', 'seq', 'heading', 'text'):
            self.assertIn(key, src)
        self.assertIn('机器学习', src['text'])
        self.assertEqual(q1['refPoints'], ['机器学习是人工智能的分支', '用于模式识别'])
        self.assertTrue(q1['why'])
        self.assertTrue(q1['hint'])
        self.assertEqual(q2['category'], 'argument')
        self.assertEqual([s['n'] for s in q2['sources']], [2])
        self.assertEqual(q3['category'], 'apply')
        self.assertEqual([it['seq'] for it in pack['items']], [1, 2, 3])

        messages = chat.call_args[0][0]
        self.assertEqual(messages[0]['content'], kb.ASK_HELPER_SYSTEM_PROMPT)
        user_msg = messages[1]['content']
        self.assertIn('文档标题：学习文档', user_msg)
        self.assertIn('【文档结构', user_msg)
        self.assertIn('根节点', user_msg)
        self.assertIn('【文档摘录】', user_msg)
        self.assertIn('[1]（第 1 段 · 学习文档 > 甲）', user_msg)
        kwargs = chat.call_args[1]
        self.assertEqual(kwargs['max_tokens'], 4000)
        self.assertEqual(kwargs['temperature'], 0.4)

        again = self._get_pack(doc_id)
        self.assertEqual([it['id'] for it in again['items']],
                         [it['id'] for it in pack['items']])
        self.assertEqual(again['summary']['oneLine'], '本文介绍人工智能与交通。')
        self.assertTrue(again['model'] is not None)

    def test_bad_reply_keeps_old_pack_and_missing_chunks(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        resp0, _ = self._gen(doc_id)
        old_ids = [it['id'] for it in resp0.json()['pack']['items']]
        resp, _ = self._gen(doc_id, reply='完全不是 JSON', expect=502)
        self.assertIn('提问助手结果解析失败', resp.json()['message'])
        self.assertEqual([it['id'] for it in self._get_pack(doc_id)['items']], old_ids)

        with mock.patch.object(kb, '_chat', side_effect=kb.KbError('大模型接口返回错误 500', 502)):
            resp = self.client.post('/kb/api/docs/%s/ask-helper' % doc_id)
        self.assertEqual(resp.status_code, 502)
        self.assertIn('大模型接口返回错误', resp.json()['message'])
        self.assertEqual([it['id'] for it in self._get_pack(doc_id)['items']], old_ids)

        with mock.patch.object(kb, '_chunks_load', return_value=[]):
            resp = self.client.post('/kb/api/docs/%s/ask-helper' % doc_id)
        self.assertEqual(resp.status_code, 400)
        self.assertIn('还没有切分', resp.json()['message'])

    def test_regenerate_replaces_ai_and_keeps_user_questions(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        resp0, _ = self._gen(doc_id)
        first_items = resp0.json()['pack']['items']
        old_ai_id = first_items[0]['id']
        add = self.client.post('/kb/api/docs/%s/ask-helper/items' % doc_id,
                               json={'question': '  我自己   想问的问题？ '})
        self.assertEqual(add.status_code, 201, add.text)
        custom = add.json()['item']
        self.assertEqual(custom['origin'], 'user')
        self.assertEqual(custom['category'], 'custom')
        self.assertEqual(custom['question'], '我自己 想问的问题？')
        self.assertEqual(custom['seq'], 4)
        ans = self.client.patch('/kb/api/ask-helper/items/%s' % custom['id'],
                                json={'answer': '我的回答'})
        self.assertEqual(ans.status_code, 200, ans.text)
        self.assertEqual(ans.json()['item']['status'], 'answered')

        new_reply = self._reply(questions=[
            {'category': 'core', 'question': '新问题一？', 'sources': [1]},
            {'category': 'apply', 'question': '新问题二？', 'sources': [2]},
        ], one_line='新的主旨。')
        resp, _ = self._gen(doc_id, reply=new_reply)
        pack = resp.json()['pack']
        self.assertEqual(pack['summary']['oneLine'], '新的主旨。')
        self.assertEqual(len(pack['items']), 3)
        ai_items = [it for it in pack['items'] if it['origin'] == 'ai']
        user_items = [it for it in pack['items'] if it['origin'] == 'user']
        self.assertEqual([it['question'] for it in ai_items],
                         ['新问题一？', '新问题二？'])
        self.assertNotIn(old_ai_id, [it['id'] for it in ai_items])
        self.assertEqual(len(user_items), 1)
        kept = user_items[0]
        self.assertEqual(kept['id'], custom['id'])
        self.assertEqual(kept['answer'], '我的回答')
        self.assertEqual(kept['status'], 'answered')
        self.assertEqual(pack['items'][-1]['id'], custom['id'])
        self.assertEqual([it['seq'] for it in pack['items']], [1, 2, 3])

    def test_item_add_patch_delete_and_validation(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        before = self.client.post('/kb/api/docs/%s/ask-helper/items' % doc_id,
                                 json={'question': '还没生成时添加'})
        self.assertEqual(before.status_code, 400)
        self.assertIn('先生成提问清单', before.json()['message'])

        pack = self._gen(doc_id)[0].json()['pack']
        item_id = pack['items'][0]['id']
        add = self.client.post('/kb/api/docs/%s/ask-helper/items' % doc_id,
                               json={'question': '自定义问题？'})
        self.assertEqual(add.status_code, 201)
        custom_id = add.json()['item']['id']
        for bad in ({'question': '   '}, {'question': 'x' * (kb.ASK_HELPER_QUESTION_MAX + 1)}):
            r = self.client.post('/kb/api/docs/%s/ask-helper/items' % doc_id, json=bad)
            self.assertEqual(r.status_code, 400, r.text)
        self.assertEqual(self.client.post('/kb/api/docs/no-such-doc/ask-helper/items',
                                          json={'question': '问'}).status_code, 404)

        url = '/kb/api/ask-helper/items/%s' % item_id
        r = self.client.patch(url, json={'answer': '  第一行\r\n第二行  '})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()['item']['answer'], '第一行\n第二行')
        self.assertEqual(r.json()['item']['status'], 'answered')
        self.assertEqual(self.client.patch(url, json={'answer': ''}).json()['item']['status'],
                         'new')
        self.assertEqual(self.client.patch(url, json={'status': 'review'})
                         .json()['item']['status'], 'review')
        r = self.client.patch(url, json={'answer': '复盘补充'})
        self.assertEqual(r.json()['item']['status'], 'review')
        self.assertEqual(r.json()['item']['answer'], '复盘补充')
        r = self.client.patch(url, json={'answer': '掌握', 'status': 'mastered'})
        self.assertEqual(r.json()['item']['status'], 'mastered')
        self.assertEqual(self.client.patch(url, json={'answer': ''})
                         .json()['item']['status'], 'mastered')
        for bad in ({'status': 'bogus'}, {'answer': 123},
                    {'answer': 'x' * (kb.ASK_HELPER_ANSWER_MAX + 1)},
                    {'answer': ['列表']}, {}):
            r = self.client.patch(url, json=bad)
            self.assertEqual(r.status_code, 400, r.text)
        self.assertEqual(self.client.patch('/kb/api/ask-helper/items/no-such',
                                           json={'answer': 'x'}).status_code, 404)

        self.assertEqual(self.client.delete('/kb/api/ask-helper/items/no-such').status_code, 404)
        self.assertEqual(self.client.delete('/kb/api/ask-helper/items/%s' % custom_id).status_code,
                         200)
        pack2 = self._get_pack(doc_id)
        self.assertNotIn(custom_id, [it['id'] for it in pack2['items']])
        self.assertEqual(len(pack2['items']), len(pack['items']))

    def test_cross_user_isolation_and_doc_delete_cascade(self):
        doc_id = self._upload(self.SAMPLE)['doc']['id']
        pack = self._gen(doc_id)[0].json()['pack']
        item_id = pack['items'][0]['id']
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get('/kb/api/docs/%s/ask-helper' % doc_id).status_code, 404)
        self.assertEqual(self.client.post('/kb/api/docs/%s/ask-helper' % doc_id).status_code, 404)
        self.assertEqual(self.client.post('/kb/api/docs/%s/ask-helper/items' % doc_id,
                                          json={'question': '问'}).status_code, 404)
        self.assertEqual(self.client.patch('/kb/api/ask-helper/items/%s' % item_id,
                                           json={'answer': '越权'}).status_code, 404)
        self.assertEqual(self.client.delete('/kb/api/ask-helper/items/%s' % item_id).status_code,
                         404)
        self.assertEqual(self.client.delete('/kb/api/docs/%s' % doc_id).status_code, 404)
        self.user['name'] = 'u1'
        self.assertEqual(self.client.get('/kb/api/docs/%s/ask-helper' % doc_id).status_code, 200)
        delete = self.client.delete('/kb/api/docs/%s' % doc_id)
        self.assertEqual(delete.status_code, 200, delete.text)
        self.assertEqual(self._count('kb_ask_items', doc_id), 0)
        self.assertEqual(self._count('kb_ask_packs', doc_id), 0)


class AskHubEmbedTest(unittest.TestCase):
    def test_children_support_kb_host_bridge(self):
        cases = {
            'five-why.html': ["host: qs('host')", "PRE.host === 'kb'", 'kb-askhub-handoff',
                              'kb-askhub-prefill', 'kb-askhub-close', 'bindHostBridge()',
                              "fromName = PRE.from === 'kb'", "hubHandoff('fp', 'five_why'"],
            'socratic.html': ["host: qs('host')", "PRE.host === 'kb'", 'kb-askhub-handoff',
                              'kb-askhub-prefill', 'kb-askhub-close', 'bindHostBridge()',
                              "fromName = PRE.from === 'kb'", "hubHandoff('fp', 'socratic'"],
            'first-principles.html': ["host: qParam('host')", "PRE.host === 'kb'",
                                      'kb-askhub-handoff', 'kb-askhub-prefill',
                                      'kb-askhub-close', 'bindHostBridge()',
                                      "fromName = PRE.from === 'kb'",
                                      "hubHandoff(which === 'why' ? 'why' : 'soc'"],
        }
        for name, needles in cases.items():
            with open(os.path.join(_BASE, 'templates', name), encoding='utf-8') as f:
                page = f.read()
            for needle in needles:
                self.assertIn(needle, page, '%s missing %s' % (name, needle))
            self.assertIn("window.open('/ask-hub?tab=", page, name)
            self.assertIn("if(PRE.prefill)", page, name)
            self.assertIn('kbInjected', page, name)


class RealtimeChatAssetsTest(unittest.TestCase):
    def test_chill_scene_and_shared_client(self):
        from app import realtime_voice
        self.assertIn('chill', realtime_voice.SCENES)
        self.assertEqual(realtime_voice.SCENES['chill']['name'], '学习歇会')
        self.assertTrue(realtime_voice.SCENES['chill']['prompt'])
        self.assertEqual(realtime_voice._DEFAULT_SCENE, 'free')
        with open(os.path.join(_BASE, 'static', 'realtime-call.js'), encoding='utf-8') as f:
            js = f.read()
        for needle in ('TBRealtime', 'function create(opts)', '/ws/voice', 'audioWorklet',
                       'mediaSession', 'pagehide', 'visibilitychange',
                       "cmd: 'start'", "cmd: 'hangup'", "cmd: 'interrupt'"):
            self.assertIn(needle, js)
        self.assertNotIn('innerHTML', js)
        with open(os.path.join(_BASE, 'templates', 'voice-chat.html'), encoding='utf-8') as f:
            page = f.read()
        self.assertIn('/static/realtime-call.js', page)
        self.assertIn('TBRealtime.create', page)
        self.assertNotIn('AudioWorkletProcessor', page)
        self.assertNotIn('innerHTML', page)


if __name__ == '__main__':
    unittest.main()
