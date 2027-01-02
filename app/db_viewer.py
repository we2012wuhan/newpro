# -*- coding: utf-8 -*-
# 数据浏览（页面在 /db）
# ------------------------------------------------------------
# 只读的 SQLite 查看器：翻表、跑 SQL、出图、导 CSV。
# 目的：SQLite 已经在用了，得有个地方能直观看到「到底存了什么」。
#
# 安全上做了三层（这是唯一一个能把整库摊开给人看的页面，必须防住）：
#   1. 连接用 mode=ro 打开，写操作由 SQLite 自己拒掉；
#   2. SQL 只放行 select / with / explain，且整句不许出现分号（禁多条语句）；
#   3. 表名、列名必须先在 sqlite_master / PRAGMA 里查到，才允许拼进 SQL。
# 接口全部要求登录（外层 LoginGate 把关）。
#
# 页面上的每个按钮对应一个接口：
#   GET  /db/api/overview                  库信息 + 表清单 + 每张表行数
#   GET  /db/api/table?name=&limit=&offset=  翻某张表的数据（含结构 / 索引）
#   GET  /db/api/vectors                   知识库向量库概览 + 向量块列表
#   GET  /db/api/vector?chunk_id=          单条向量的完整数值与统计
#   POST /db/api/query                     跑一条只读 SQL
#   GET  /db/api/export?name=              把某张表导成 CSV
#   POST /db/api/export                    把查询结果导成 CSV
#   GET  /db/api/download                  下载整库快照（.db，含所有账号数据）
from __future__ import annotations

import csv
import importlib.util
import io
import math
import os
import sqlite3
import tempfile
import time
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.background import BackgroundTask

from . import kb_vectors
from . import model_config
from . import storage

router = APIRouter()
_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE = _BASE_DIR / 'templates' / 'db-viewer.html'

MAX_ROWS = 500          # 单次最多返回 / 导出多少行
DEFAULT_LIMIT = 50      # 翻表默认一页多少行
MAX_SQL_LEN = 4000      # SQL 最长多少字
OK_HEADS = ('select', 'with', 'explain')   # 只放行这三类语句
_VEC_SORT = {           # 向量列表可排序字段 → 真实 SQL 表达式（白名单）
    'id': 'c.id',
    'doc': 'COALESCE(d.title, d.filename, c.doc_id)',
    'seq': 'c.seq',
    'model': 'c.emb_model',
    'dim': 'c.emb_dim',
    'chars': 'c.char_len',
    'bytes': 'length(c.embedding)',
}

_FALLBACK = (
    '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
    '<body style="background:#0a0f1e;color:#e8edf7;font-family:system-ui">'
    '<h2>数据浏览</h2><p>页面模板缺失：templates/db-viewer.html</p></body></html>')


def _err(message: str, status: int = 400) -> JSONResponse:
    return JSONResponse({'ok': False, 'error': message}, status_code=status)


def _ro_uri() -> str:
    """拼一条只读 URI。Windows 下 D:\\a\\b.db 要写成 file:/D:/a/b.db。"""
    raw = str(storage.db_path().resolve()).replace('\\', '/')
    if not raw.startswith('/'):
        raw = '/' + raw
    return 'file:' + quote(raw) + '?mode=ro'


def connect_ro() -> sqlite3.Connection:
    """只读连接：这个连接上任何写操作都会被 SQLite 拒绝。"""
    try:
        conn = sqlite3.connect(_ro_uri(), uri=True, timeout=5.0)
    except sqlite3.Error as exc:
        raise storage.StorageUnavailable('打不开数据库（只读）：%s' % exc) from exc
    conn.row_factory = sqlite3.Row
    return conn


def _db_error(exc: Exception) -> str:
    """库文件还不存在时给一句人话，而不是把 sqlite 的英文错抛给页面。"""
    text = str(exc)
    if 'unable to open database file' in text or 'does not exist' in text:
        return '数据库文件还不存在：先用任意一个工具存一条记录，它就会自动建出来。'
    return text

def _quote(name: str) -> str:
    """把标识符包成 "xxx"，内部的引号翻倍 —— 防注入的最后一道。"""
    return '"' + str(name).replace('"', '""') + '"'


def _tables(conn) -> list:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type IN ('table','view') "
        "AND name NOT LIKE 'sqlite_%' ORDER BY name")
    return [r['name'] for r in rows]


def _has_table(conn, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?",
        (name,)).fetchone()
    return row is not None


def _columns(conn, table: str) -> list:
    """PRAGMA 不支持参数占位，所以表名必须先过 _tables 白名单再拼。"""
    out = []
    for r in conn.execute('PRAGMA table_info(%s)' % _quote(table)):
        out.append({
            'name': r['name'],
            'type': (r['type'] or '').upper() or '—',
            'pk': bool(r['pk']),
            'notnull': bool(r['notnull']),
            'default': r['dflt_value'],
        })
    return out


def _check_table(conn, name: str):
    """表名白名单校验，返回 (真实表名, 列清单)；不通过就抛 ValueError。"""
    name = (name or '').strip()
    if not name:
        raise ValueError('缺少表名')
    real = [t for t in _tables(conn) if t == name]
    if not real:
        raise ValueError('没有这张表：%s' % name)
    cols = _columns(conn, real[0])
    if not cols:
        raise ValueError('读不到 %s 的结构' % name)
    return real[0], cols


def _pick_column(cols: list, name: str, fallback: str = ''):
    """只在真实列里挑，挑不到就用 fallback —— 列名同样不允许凭空拼。"""
    wanted = (name or '').strip()
    if wanted:
        for c in cols:
            if c['name'] == wanted:
                return c['name']
    if fallback:
        for c in cols:
            if c['name'] == fallback:
                return c['name']
    return ''


def _search_cols(cols: list) -> list:
    """关键词搜索只扫文本类字段，数值列 LIKE 没意义还慢。"""
    out = []
    for c in cols:
        t = c['type']
        if not t or t == '—' or 'CHAR' in t or 'TEXT' in t or 'CLOB' in t or 'DATE' in t or 'TIME' in t:
            out.append(c['name'])
    return out[:8]


def _rows_to_lists(cursor, limit: int):
    """按位置取行：任意 SQL 出现重名列也不会取错，并报告有没有被截断。"""
    out, truncated = [], False
    for row in cursor.fetchmany(limit + 1):
        if len(out) >= limit:
            truncated = True
            break
        out.append(list(row))
    return out, truncated


def _cell(v):
    """二进制字段没法塞进 JSON，转成一句说明。"""
    if isinstance(v, (bytes, bytearray)):
        return '<BLOB %d 字节>' % len(v)
    return v


def _clean_rows(rows: list) -> list:
    return [[_cell(v) for v in row] for row in rows]


@router.get('/db', response_class=HTMLResponse)
def db_page() -> HTMLResponse:
    html = _TEMPLATE.read_text(encoding='utf-8') if _TEMPLATE.exists() else _FALLBACK
    return HTMLResponse(html)


@router.get('/db/api/overview')
def db_overview() -> JSONResponse:
    """库信息 + 表清单。库文件不存在不算错误，页面要能正常打开并给提示。"""
    path = storage.db_path()
    size = path.stat().st_size if path.exists() else 0
    mtime = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(path.stat().st_mtime)) if path.exists() else ''
    db = {'path': str(path), 'exists': path.exists(), 'bytes': size, 'modified': mtime,
          'sqlite': sqlite3.sqlite_version, 'writable': True}
    tables = []
    try:
        conn = connect_ro()
        try:
            for name in _tables(conn):
                cols = _columns(conn, name)
                n = conn.execute('SELECT COUNT(*) FROM %s' % _quote(name)).fetchone()[0]
                tables.append({'name': name, 'rows': n, 'cols': len(cols)})
        finally:
            conn.close()
    except (storage.StorageUnavailable, sqlite3.Error) as exc:
        db['error'] = _db_error(exc)
        return JSONResponse({'ok': True, 'db': db, 'tables': [], 'total_rows': 0})
    return JSONResponse({'ok': True, 'db': db, 'tables': tables,
                         'total_rows': sum(t['rows'] for t in tables)})


@router.get('/db/api/download')
def db_download():
    """下载一份一致的整库快照。

    库是 WAL 模式，直接拷 app.db 可能丢掉还在 -wal 里的最新写入，
    所以用 SQLite 的 backup API 先备到临时文件，再把这个快照发给浏览器。
    注意：里面包含所有账号的数据，只用于自己备份，不要公开分享。
    """
    src = storage.db_path()
    if not src.exists():
        return _err('数据库文件还不存在：先用任意一个工具存一条记录，它就会自动建出来。', 404)
    fd, tmp_name = tempfile.mkstemp(prefix='toolbox-db-', suffix='.db')
    tmp_path = Path(tmp_name)
    try:
        os.close(fd)
        source = sqlite3.connect(str(src), timeout=10.0)
        try:
            dest = sqlite3.connect(str(tmp_path))
            try:
                source.backup(dest)
            finally:
                dest.close()
        finally:
            source.close()
    except (sqlite3.Error, OSError) as exc:
        try:
            tmp_path.unlink()
        except OSError:
            pass
        return _err('导出数据库失败：%s' % exc, 500)
    name = 'toolbox-%s.db' % time.strftime('%Y%m%d-%H%M%S')
    return FileResponse(
        str(tmp_path),
        media_type='application/vnd.sqlite3',
        filename=name,
        background=BackgroundTask(lambda: tmp_path.unlink(missing_ok=True)),
    )


@router.get('/db/api/table')
def db_table(name: str = '', limit: int = DEFAULT_LIMIT, offset: int = 0,
             order: str = '', dir: str = 'desc', q: str = '') -> JSONResponse:
    """翻一张表：返回结构 + 一页数据 + 总行数。"""
    limit = max(1, min(int(limit or DEFAULT_LIMIT), MAX_ROWS))
    offset = max(0, int(offset or 0))
    direction = 'ASC' if str(dir).lower() == 'asc' else 'DESC'
    try:
        conn = connect_ro()
    except storage.StorageUnavailable as exc:
        return _err(_db_error(exc), 500)
    started = time.perf_counter()
    try:
        try:
            table, cols = _check_table(conn, name)
        except ValueError as exc:
            return _err(str(exc))
        names = [c['name'] for c in cols]
        where, args = '', []
        keyword = (q or '').strip()
        if keyword:
            scols = _search_cols(cols)
            if scols:
                where = ' WHERE (' + ' OR '.join('%s LIKE ?' % _quote(c) for c in scols) + ')'
                args = ['%' + keyword + '%'] * len(scols)
            else:
                where = ''
        total = conn.execute('SELECT COUNT(*) FROM %s%s' % (_quote(table), where), args).fetchone()[0]
        order_col = _pick_column(cols, order, 'id')
        sql = 'SELECT * FROM %s%s' % (_quote(table), where)
        if order_col:
            sql += ' ORDER BY %s %s' % (_quote(order_col), direction)
        sql += ' LIMIT ? OFFSET ?'
        cursor = conn.execute(sql, args + [limit, offset])
        raw = cursor.fetchall()
        rows = [[_cell(r[c]) for c in names] for r in raw]
        indexes = [r['name'] for r in conn.execute('PRAGMA index_list(%s)' % _quote(table))]
        ddl = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type IN ('table','view') AND name = ?",
            (table,)).fetchone()
    except sqlite3.Error as exc:
        return _err('查询失败：%s' % exc, 500)
    finally:
        conn.close()
    return JSONResponse({
        'ok': True, 'table': table, 'columns': cols, 'rows': rows,
        'total': total, 'limit': limit, 'offset': offset,
        'order': order_col, 'dir': direction.lower(), 'search': keyword,
        'indexes': indexes, 'ddl': (ddl['sql'] if ddl else '') or '',
        'ms': round((time.perf_counter() - started) * 1000, 1),
    })

# ---------------- 向量库浏览（知识库 kb_chunks.embedding） ----------------
def _vec_preview(blob, count: int = 8) -> list:
    """只取前几个浮点数做预览，别把 1024 维全塞进列表 JSON。"""
    if not blob:
        return []
    vals = kb_vectors.unpack_vector(bytes(blob[:count * 4]))
    return [round(v, 5) for v in vals]


def _vec_store_info() -> dict:
    """只读描述向量存储位置，不主动连接 Milvus（避免浏览页面产生副作用）。"""
    try:
        pymilvus = importlib.util.find_spec('pymilvus') is not None
    except Exception:
        pymilvus = False
    milvus_path = kb_vectors.kb_dir() / 'kb_milvus.db'
    exists = milvus_path.exists()
    size, mtime = 0, ''
    if exists:
        try:
            st = milvus_path.stat()
            size = st.st_size
            mtime = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(st.st_mtime))
        except OSError:
            exists = False
    embed_ready = bool(model_config.embed_ready())
    return {
        'requested': kb_vectors.backend_requested(),
        'pymilvusInstalled': pymilvus,
        'milvusPath': str(milvus_path),
        'milvusExists': exists,
        'milvusBytes': size,
        'milvusModified': mtime,
        'current': {
            'embedReady': embed_ready,
            'embedModel': model_config.embed_model(),
            'embedDim': model_config.embed_dim(),
            'embedMissingHint': '' if embed_ready else model_config.embed_missing_hint(),
        },
    }


def _vec_stats(conn) -> dict:
    stats = {'chunks': 0, 'vectors': 0, 'missing': 0, 'docs': 0, 'docsWithVectors': 0,
             'storageBytes': 0, 'groups': []}
    if not _has_table(conn, 'kb_chunks'):
        return stats
    row = conn.execute(
        "SELECT COUNT(*) AS chunks, "
        "COALESCE(SUM(CASE WHEN embedding IS NOT NULL AND length(embedding) >= 4 "
        "THEN 1 ELSE 0 END), 0) AS vectors, "
        "COALESCE(SUM(CASE WHEN embedding IS NOT NULL THEN length(embedding) ELSE 0 END), 0) "
        "AS bytes FROM kb_chunks").fetchone()
    chunks = int(row['chunks'] or 0)
    vectors = int(row['vectors'] or 0)
    stats.update({
        'chunks': chunks,
        'vectors': vectors,
        'missing': max(0, chunks - vectors),
        'storageBytes': int(row['bytes'] or 0),
    })
    if _has_table(conn, 'kb_docs'):
        stats['docs'] = int(conn.execute('SELECT COUNT(*) FROM kb_docs').fetchone()[0] or 0)
    stats['docsWithVectors'] = int(conn.execute(
        'SELECT COUNT(DISTINCT doc_id) FROM kb_chunks '
        'WHERE embedding IS NOT NULL AND length(embedding) >= 4').fetchone()[0] or 0)
    groups = []
    for g in conn.execute(
            'SELECT emb_model AS model, emb_dim AS dim, COUNT(*) AS count, '
            'COALESCE(SUM(length(embedding)), 0) AS bytes FROM kb_chunks '
            'WHERE embedding IS NOT NULL AND length(embedding) >= 4 '
            'GROUP BY emb_model, emb_dim ORDER BY count DESC, dim DESC'):
        groups.append({
            'model': str(g['model'] or ''),
            'dim': int(g['dim'] or 0),
            'count': int(g['count'] or 0),
            'bytes': int(g['bytes'] or 0),
        })
    stats['groups'] = groups
    return stats


def _vec_documents(conn) -> list:
    if not _has_table(conn, 'kb_docs'):
        return []
    join_sql = ('LEFT JOIN kb_chunks c ON c.doc_id = d.id'
                if _has_table(conn, 'kb_chunks') else
                'LEFT JOIN (SELECT NULL AS doc_id) c ON 1 = 0')
    out = []
    for r in conn.execute(
            "SELECT d.id, d.title, d.filename, d.ext, d.user, d.embed_status, "
            "d.embed_model, d.embed_dim, d.created_at, COUNT(c.id) AS chunks, "
            "COALESCE(SUM(CASE WHEN c.embedding IS NOT NULL AND length(c.embedding) >= 4 "
            "THEN 1 ELSE 0 END), 0) AS vectors "
            "FROM kb_docs d %s GROUP BY d.id ORDER BY d.created_at DESC, d.id DESC" % join_sql):
        out.append({
            'id': r['id'],
            'title': r['title'] or '',
            'filename': r['filename'] or '',
            'ext': r['ext'] or '',
            'user': r['user'] or '',
            'embedStatus': r['embed_status'] or '',
            'embedModel': r['embed_model'] or '',
            'embedDim': int(r['embed_dim'] or 0),
            'createdAt': r['created_at'] or '',
            'chunks': int(r['chunks'] or 0),
            'vectors': int(r['vectors'] or 0),
        })
    return out


def _vec_row(row) -> dict:
    blob = row['embedding']
    has = bool(blob) and len(blob) >= 4
    return {
        'id': int(row['id']),
        'docId': row['doc_id'] or '',
        'docTitle': row['doc_title'] or row['doc_filename'] or row['doc_id'] or '',
        'docFilename': row['doc_filename'] or '',
        'user': row['user'] or '',
        'seq': int(row['seq'] or 0),
        'heading': row['heading'] or '',
        'text': row['text'] or '',
        'charLen': int(row['char_len'] or 0),
        'model': row['emb_model'] or '',
        'dim': int(row['emb_dim'] or 0),
        'hasVector': has,
        'vectorLen': (len(blob) // 4) if has else 0,
        'vectorBytes': len(blob) if blob else 0,
        'preview': _vec_preview(blob) if has else [],
    }


@router.get('/db/api/vectors')
def db_vectors(doc_id: str = '', limit: int = DEFAULT_LIMIT, offset: int = 0,
               order: str = 'id', dir: str = 'asc', q: str = '') -> JSONResponse:
    """知识库向量库：SQLite 事实源概览 + 向量块翻页，全程只读连接。"""
    limit = max(1, min(int(limit or DEFAULT_LIMIT), MAX_ROWS))
    offset = max(0, int(offset or 0))
    order_key = str(order or 'id').strip().lower()
    if order_key not in _VEC_SORT:
        order_key = 'id'
    direction = 'ASC' if str(dir).lower() == 'asc' else 'DESC'
    keyword = (q or '').strip()
    doc_filter = (doc_id or '').strip()
    try:
        conn = connect_ro()
    except storage.StorageUnavailable as exc:
        return _err(_db_error(exc), 500)
    started = time.perf_counter()
    try:
        if not _has_table(conn, 'kb_chunks'):
            stats = _vec_stats(conn)
            stats['store'] = _vec_store_info()
            return JSONResponse({
                'ok': True, 'table': 'kb_chunks', 'tableExists': False,
                'stats': stats, 'documents': [], 'rows': [],
                'total': 0, 'limit': limit, 'offset': offset,
                'order': order_key, 'dir': direction.lower(),
                'search': keyword, 'docId': doc_filter,
                'ms': round((time.perf_counter() - started) * 1000, 1),
            })
        stats = _vec_stats(conn)
        stats['store'] = _vec_store_info()
        documents = _vec_documents(conn)
        has_docs = _has_table(conn, 'kb_docs')
        where, args = [], []
        if doc_filter:
            where.append('c.doc_id = ?')
            args.append(doc_filter)
        if keyword:
            like = '%' + keyword + '%'
            if has_docs:
                where.append(
                    "(c.text LIKE ? OR c.heading LIKE ? OR c.emb_model LIKE ? OR "
                    "c.doc_id LIKE ? OR COALESCE(d.title, '') LIKE ? OR "
                    "COALESCE(d.filename, '') LIKE ?)")
                args.extend([like] * 6)
            else:
                where.append('(c.text LIKE ? OR c.heading LIKE ? OR c.emb_model LIKE ? OR '
                             'c.doc_id LIKE ?)')
                args.extend([like] * 4)
        where_sql = (' WHERE ' + ' AND '.join(where)) if where else ''
        base_from = ('FROM kb_chunks c LEFT JOIN kb_docs d ON d.id = c.doc_id'
                     if has_docs else 'FROM kb_chunks c')
        total = int(conn.execute(
            'SELECT COUNT(*) ' + base_from + where_sql, args).fetchone()[0] or 0)
        select_doc = (", d.title AS doc_title, d.filename AS doc_filename"
                      if has_docs else
                      ", '' AS doc_title, '' AS doc_filename")
        sort_expr = _VEC_SORT[order_key]
        if not has_docs and order_key == 'doc':
            sort_expr = 'c.doc_id'
        sql = (
            'SELECT c.id, c.doc_id, c.user, c.seq, c.heading, c.text, c.char_len, '
            'c.embedding, c.emb_dim, c.emb_model' + select_doc + ' ' +
            base_from + where_sql +
            ' ORDER BY %s %s, c.id ASC LIMIT ? OFFSET ?' % (sort_expr, direction))
        raw = conn.execute(sql, args + [limit, offset]).fetchall()
        rows = [_vec_row(r) for r in raw]
    except sqlite3.Error as exc:
        return _err('查询向量库失败：%s' % exc, 500)
    finally:
        conn.close()
    return JSONResponse({
        'ok': True, 'table': 'kb_chunks', 'tableExists': True,
        'stats': stats, 'documents': documents, 'rows': rows,
        'total': total, 'limit': limit, 'offset': offset,
        'order': order_key, 'dir': direction.lower(),
        'search': keyword, 'docId': doc_filter,
        'ms': round((time.perf_counter() - started) * 1000, 1),
    })


@router.get('/db/api/vector')
def db_vector_detail(chunk_id: str = '') -> JSONResponse:
    """单条向量详情：完整浮点数值 + 范数 / 最值等统计。"""
    try:
        cid = int(str(chunk_id or '').strip())
    except (TypeError, ValueError):
        return _err('chunk_id 必须是数字')
    if cid <= 0:
        return _err('chunk_id 必须是正整数')
    try:
        conn = connect_ro()
    except storage.StorageUnavailable as exc:
        return _err(_db_error(exc), 500)
    try:
        if not _has_table(conn, 'kb_chunks'):
            return _err('还没有 kb_chunks 表：先在知识库里上传一份文档。', 404)
        join = ' LEFT JOIN kb_docs d ON d.id = c.doc_id' if _has_table(conn, 'kb_docs') else ''
        doc_cols = (', d.title AS doc_title, d.filename AS doc_filename' if join else
                    ", '' AS doc_title, '' AS doc_filename")
        row = conn.execute(
            'SELECT c.id, c.doc_id, c.user, c.seq, c.heading, c.text, c.char_len, '
            'c.embedding, c.emb_dim, c.emb_model' + doc_cols +
            ' FROM kb_chunks c' + join + ' WHERE c.id = ?', (cid,)).fetchone()
        if row is None:
            return _err('没有编号为 %d 的向量记录' % cid, 404)
        chunk = _vec_row(row)
        vector = None
        if chunk['hasVector']:
            vals = kb_vectors.unpack_vector(row['embedding'])
            if vals:
                norm = math.sqrt(sum(v * v for v in vals))
                vector = {
                    'values': [round(v, 7) for v in vals],
                    'stats': {
                        'dim': len(vals),
                        'bytes': chunk['vectorBytes'],
                        'norm': round(norm, 6),
                        'min': round(min(vals), 6),
                        'max': round(max(vals), 6),
                        'mean': round(sum(vals) / len(vals), 6),
                        'normalized': abs(norm - 1.0) <= 1e-3,
                    },
                }
    except sqlite3.Error as exc:
        return _err('读取向量失败：%s' % exc, 500)
    finally:
        conn.close()
    return JSONResponse({'ok': True, 'chunk': chunk, 'vector': vector})


def _clean_sql(sql: str) -> str:
    """只读校验：空白 / 超长 / 多条语句 / 非查询语句，全部拦在这里。"""
    s = (sql or '').strip()
    if not s:
        raise ValueError('SQL 不能为空')
    if len(s) > MAX_SQL_LEN:
        raise ValueError('SQL 太长（最多 %d 字）' % MAX_SQL_LEN)
    body = s.rstrip().rstrip(';').strip()
    if not body:
        raise ValueError('SQL 不能为空')
    if ';' in body:
        raise ValueError('一次只能跑一条语句（检测到分号）')
    head = body.split(None, 1)[0].lower()
    if head not in OK_HEADS:
        raise ValueError('这个页面是只读的，只允许 %s 开头的语句，收到的是「%s」'
                         % (' / '.join(OK_HEADS), head[:20]))
    return body


@router.post('/db/api/query')
async def db_query(request: Request) -> JSONResponse:
    """跑一条只读 SQL，把结果集原样返回。"""
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    try:
        sql = _clean_sql(str(payload.get('sql') or ''))
    except ValueError as exc:
        return _err(str(exc))
    try:
        limit = int(payload.get('limit') or MAX_ROWS)
    except (TypeError, ValueError):
        limit = MAX_ROWS
    limit = max(1, min(limit, MAX_ROWS))

    try:
        conn = connect_ro()
    except storage.StorageUnavailable as exc:
        return _err(_db_error(exc), 500)
    started = time.perf_counter()
    try:
        cursor = conn.execute(sql)
        columns = [d[0] for d in (cursor.description or [])]
        if not columns:
            return _err('这条语句没有返回结果集。这个页面只读，写操作不会被执行。')
        rows, truncated = _rows_to_lists(cursor, limit)
    except sqlite3.Error as exc:
        return _err('SQL 报错：%s' % exc)
    finally:
        conn.close()
    return JSONResponse({
        'ok': True, 'columns': columns, 'rows': _clean_rows(rows),
        'shown': len(rows), 'truncated': truncated, 'limit': limit,
        'ms': round((time.perf_counter() - started) * 1000, 1),
    })


if __name__ == '__main__':
    import uvicorn
    from fastapi import FastAPI
    _alone = FastAPI(title='数据浏览', version='1.0.0')
    _alone.include_router(router)
    uvicorn.run(_alone, host='127.0.0.1', port=8014)