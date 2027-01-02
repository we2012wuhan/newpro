# -*- coding: utf-8 -*-
# 知识库向量层：调用 OpenAI 兼容 /embeddings 接口 + 向量检索（Milvus Lite / SQLite 回退）。
# ------------------------------------------------------------
# SQLite 的 kb_chunks.embedding 是唯一事实源；Milvus Lite 只是可重建的索引：
#   - 服务器（Linux）装了 pymilvus 时优先用 Milvus Lite（嵌入库，单进程，文件在 KB_DIR）；
#   - 开发机（Windows）没装或连不上时自动退回 SQLite 暴力点积；
#   - pymilvus 只在函数内部 import，未安装不影响任何功能。
# 存进库和拿去检索的向量都先做 L2 归一化，余弦相似度 = 点积。
from __future__ import annotations

import math
import os
import re
import sqlite3
import struct
import threading
import time
from pathlib import Path

import requests

from . import model_config
from . import storage

EMBED_TIMEOUT = (10, 60)
HTTP_RETRIES = 3
_UPSERT_BATCH = 100
_MILVUS_PREFIX = 'kb_chunks_'
_ANSI_RE = re.compile(r'\x1b\[[0-9;]*m')

_milvus_lock = threading.RLock()
_milvus_client = None
_milvus_checked = False
_milvus_error = ''
_milvus_synced = set()      # 本进程已经回填过的维度


class EmbedError(RuntimeError):
    """embedding 接口调用失败（可直接展示给用户）。"""


def _env_int(name: str, default: int) -> int:
    raw = (os.environ.get(name) or '').strip()
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    return value


def kb_dir() -> Path:
    raw = (os.environ.get('KB_DIR') or '').strip()
    if raw:
        return Path(raw).expanduser()
    return storage.db_path().parent / 'kb'


def backend_requested() -> str:
    value = (os.environ.get('KB_VECTOR_BACKEND') or '').strip().lower()
    return value if value in ('auto', 'milvus', 'sqlite') else 'auto'


def embed_batch_size() -> int:
    return max(1, _env_int('KB_EMBED_BATCH', 16))


# ---------------- 向量打包 / 归一化 ----------------
def normalize(vec):
    """L2 归一化；零向量或非法值返回 None。"""
    if not isinstance(vec, (list, tuple)) or not vec:
        return None
    out = []
    total = 0.0
    for item in vec:
        try:
            value = float(item)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(value):
            return None
        out.append(value)
        total += value * value
    if total <= 0:
        return None
    norm = math.sqrt(total)
    return [v / norm for v in out]


def pack_vector(vec) -> bytes:
    return struct.pack('<%df' % len(vec), *vec)


def unpack_vector(blob):
    if not blob:
        return []
    count = len(blob) // 4
    if count <= 0:
        return []
    return list(struct.unpack('<%df' % count, bytes(blob[:count * 4])))


def _detail(text) -> str:
    cleaned = _ANSI_RE.sub('', str(text or ''))
    cleaned = ' '.join(cleaned.split())
    return cleaned[:200]


# ---------------- embedding 接口 ----------------
def _post_batch(batch):
    """一次 /embeddings 请求，返回与 batch 对齐的原始向量列表。"""
    key = model_config.embed_key()
    if not key:
        raise EmbedError(model_config.embed_missing_hint())
    model = model_config.embed_model()
    endpoint = model_config.embed_endpoint()
    headers = {'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'}
    body = {'model': model, 'input': list(batch)}
    last = ''
    for attempt in range(HTTP_RETRIES):
        try:
            resp = requests.post(endpoint, json=body, headers=headers, timeout=EMBED_TIMEOUT)
        except requests.exceptions.Timeout:
            last = '向量接口超时，请稍后重试'
        except requests.exceptions.RequestException as exc:
            last = '无法连接向量接口：' + _detail(exc)
        else:
            if resp.status_code >= 400:
                last = '向量接口返回错误 %s：%s' % (resp.status_code, _detail(resp.text))
                if resp.status_code != 429 and resp.status_code < 500:
                    raise EmbedError(last)
            else:
                try:
                    data = resp.json().get('data') or []
                except Exception as exc:
                    raise EmbedError('向量接口返回格式异常：' + str(exc))
                if not isinstance(data, list) or not data:
                    raise EmbedError('向量接口没有返回向量')
                ordered = [None] * len(batch)
                for pos, item in enumerate(data):
                    if not isinstance(item, dict):
                        continue
                    index = item.get('index', pos)
                    try:
                        index = int(index)
                    except (TypeError, ValueError):
                        index = pos
                    if 0 <= index < len(ordered):
                        ordered[index] = item.get('embedding')
                return ordered
        if attempt + 1 < HTTP_RETRIES:
            time.sleep(0.5 * (attempt + 1))
    raise EmbedError(last)


def _validate_batch(raw_vectors, want_dim: int):
    """校验并归一化一批向量；任何一条不合规整批作废。"""
    out = []
    for raw in raw_vectors:
        if not isinstance(raw, (list, tuple)) or not raw:
            raise EmbedError('向量接口返回了空向量')
        if len(raw) != want_dim:
            raise EmbedError('向量接口返回 %d 维，与 EMBED_DIM=%d 不一致，'
                             '请修改环境变量后重建向量' % (len(raw), want_dim))
        vec = normalize(raw)
        if vec is None:
            raise EmbedError('向量接口返回了非法数值（空值 / NaN / 零向量）')
        out.append(vec)
    return out


def embed(texts) -> dict:
    """批量向量化。返回 {vectors, model, dim, status, error}。

    vectors 与 texts 对齐，失败的位置是 None；status 为 ok / partial / failed / skipped。
    """
    items = [str(t or '') for t in (texts or [])]
    model = model_config.embed_model()
    want_dim = model_config.embed_dim()
    result = {'vectors': [None] * len(items), 'model': model, 'dim': want_dim,
              'status': 'skipped', 'error': ''}
    if not items:
        result['status'] = 'ok'
        return result
    if not model_config.embed_ready():
        result['error'] = model_config.embed_missing_hint()
        return result

    size = embed_batch_size()
    ok_count = 0
    errors = []
    for start in range(0, len(items), size):
        batch = items[start:start + size]
        try:
            raw = _post_batch(batch)
            vectors = _validate_batch(raw, want_dim)
        except EmbedError as exc:
            # 整批失败时逐条再试一次，定位坏样本，别拖累同批其他文本
            if len(batch) == 1:
                errors.append(str(exc))
                continue
            for offset, text in enumerate(batch):
                try:
                    raw = _post_batch([text])
                    vectors = _validate_batch(raw, want_dim)
                    result['vectors'][start + offset] = vectors[0]
                    ok_count += 1
                except EmbedError as one_exc:
                    errors.append(str(one_exc))
            continue
        for offset, vec in enumerate(vectors):
            result['vectors'][start + offset] = vec
        ok_count += len(vectors)

    if ok_count >= len(items):
        result['status'] = 'ok'
    elif ok_count > 0:
        result['status'] = 'partial'
        result['error'] = errors[0] if errors else '部分文本向量化失败'
    else:
        result['status'] = 'failed'
        result['error'] = errors[0] if errors else '向量化失败'
    return result


# ---------------- SQLite 向量检索（始终可用） ----------------
def _sqlite_search(doc_id: str, user: str, query_vec, model: str, dim: int, top_k: int):
    conn = storage.connect()
    try:
        rows = conn.execute(
            'SELECT id, embedding FROM kb_chunks WHERE doc_id=? AND user=? '
            'AND embedding IS NOT NULL AND emb_model=? AND emb_dim=?',
            (doc_id, user, model, dim)).fetchall()
    finally:
        conn.close()
    scored = []
    for row in rows:
        vec = unpack_vector(row['embedding'])
        if len(vec) != len(query_vec):
            continue
        score = 0.0
        for a, b in zip(vec, query_vec):
            score += a * b
        scored.append((int(row['id']), score))
    scored.sort(key=lambda item: (-item[1], item[0]))
    return scored[:max(1, top_k)]


# ---------------- Milvus Lite 索引（懒加载） ----------------
def _needs_import_error(exc) -> str:
    text = _detail(exc)
    return 'Milvus Lite 不可用（%s），已改用 SQLite 向量检索' % text if text else \
        'Milvus Lite 不可用，已改用 SQLite 向量检索'


def _get_client():
    """返回 (client, reason)。不可用时 client 为 None，reason 说明原因。"""
    global _milvus_client, _milvus_checked, _milvus_error
    requested = backend_requested()
    if requested == 'sqlite':
        return None, '已设置为使用 SQLite 向量检索'
    with _milvus_lock:
        if _milvus_client is not None:
            return _milvus_client, ''
        if _milvus_checked:
            return None, _milvus_error
        _milvus_checked = True
        try:
            from pymilvus import MilvusClient  # 懒加载：Windows 没装也不影响
        except Exception as exc:
            _milvus_error = _needs_import_error(exc)
            return None, _milvus_error
        try:
            folder = kb_dir()
            folder.mkdir(parents=True, exist_ok=True)
            client = MilvusClient(str(folder / 'kb_milvus.db'))
        except Exception as exc:
            _milvus_error = _needs_import_error(exc)
            return None, _milvus_error
        _milvus_client = client
        _milvus_error = ''
        return client, ''


def _reset_milvus_state() -> None:
    """测试 / 重建时清空进程内 Milvus 状态。"""
    global _milvus_client, _milvus_checked, _milvus_error
    with _milvus_lock:
        if _milvus_client is not None:
            try:
                _milvus_client.close()
            except Exception:
                pass
        _milvus_client = None
        _milvus_checked = False
        _milvus_error = ''
        _milvus_synced.clear()


def _collection_name(dim: int) -> str:
    return _MILVUS_PREFIX + str(int(dim))


def _escape_filter(value: str) -> str:
    return str(value).replace('\\', '\\\\').replace('"', '\\"')


def _ensure_collection(client, dim: int):
    name = _collection_name(dim)
    if client.has_collection(name):
        return name
    from pymilvus import DataType, MilvusClient
    schema = MilvusClient.create_schema(auto_id=False, enable_dynamic_field=False)
    schema.add_field(field_name='id', datatype=DataType.VARCHAR, is_primary=True, max_length=64)
    schema.add_field(field_name='doc_id', datatype=DataType.VARCHAR, max_length=48)
    schema.add_field(field_name='user', datatype=DataType.VARCHAR, max_length=128)
    schema.add_field(field_name='seq', datatype=DataType.INT64)
    schema.add_field(field_name='embed_model', datatype=DataType.VARCHAR, max_length=128)
    schema.add_field(field_name='vector', datatype=DataType.FLOAT_VECTOR, dim=int(dim))
    index_params = client.prepare_index_params()
    index_params.add_index(field_name='vector', index_type='AUTOINDEX', metric_type='IP')
    try:
        client.create_collection(collection_name=name, schema=schema,
                                 index_params=index_params)
    except Exception:
        # 有些版本不接受 index_params，退回不带索引创建，搜索仍可用
        if client.has_collection(name):
            return name
        client.create_collection(collection_name=name, schema=schema)
    return name


def _sync_dim(client, dim: int) -> None:
    """首次使用某个维度时，把 SQLite 里的向量幂等回填进 Milvus。"""
    with _milvus_lock:
        if dim in _milvus_synced:
            return
        name = _ensure_collection(client, dim)
        conn = storage.connect()
        try:
            rows = conn.execute(
                'SELECT id, doc_id, user, seq, emb_model, embedding FROM kb_chunks '
                'WHERE embedding IS NOT NULL AND emb_dim=?', (dim,)).fetchall()
        finally:
            conn.close()
        payload = []
        for row in rows:
            vec = unpack_vector(row['embedding'])
            if len(vec) != dim:
                continue
            payload.append({
                'id': str(row['id']), 'doc_id': str(row['doc_id']),
                'user': str(row['user']), 'seq': int(row['seq']),
                'embed_model': str(row['emb_model']), 'vector': vec,
            })
        for start in range(0, len(payload), _UPSERT_BATCH):
            client.upsert(collection_name=name, data=payload[start:start + _UPSERT_BATCH])
        _milvus_synced.add(dim)


def _milvus_search(doc_id: str, user: str, query_vec, model: str, dim: int, top_k: int):
    client, reason = _get_client()
    if client is None:
        return None, reason
    with _milvus_lock:
        try:
            _sync_dim(client, dim)
            name = _collection_name(dim)
            expr = ('doc_id == "%s" and user == "%s" and embed_model == "%s"'
                    % (_escape_filter(doc_id), _escape_filter(user), _escape_filter(model)))
            res = client.search(
                collection_name=name, data=[list(query_vec)], anns_field='vector',
                filter=expr, limit=max(1, top_k), output_fields=['id'],
                search_params={'metric_type': 'IP'})
        except Exception as exc:
            return None, 'Milvus 检索失败，已改用 SQLite 向量检索：' + _detail(exc)
    hits = []
    try:
        groups = res if isinstance(res, list) else []
        first = groups[0] if groups else []
        for item in first:
            if isinstance(item, dict):
                raw_id = item.get('id', item.get('pk'))
            else:
                raw_id = getattr(item, 'id', None)
            try:
                hits.append((int(raw_id), float(item.get('distance', 0.0))))
            except (TypeError, ValueError):
                continue
    except Exception:
        return None, 'Milvus 检索结果无法解析，已改用 SQLite 向量检索'
    return hits, ''


def vector_search(doc_id: str, user: str, query_vec, model: str, dim: int, top_k: int = 20):
    """返回 (hits, backend, reason)。

    hits 是 [(chunk_id, similarity)]，完全无法检索时为 None；
    backend 是 'milvus' 或 'sqlite'；reason 是回退原因（正常为空串）。
    """
    backend = 'sqlite'
    reason = ''
    if backend_requested() != 'sqlite':
        try:
            hits, milvus_reason = _milvus_search(doc_id, user, query_vec, model, dim, top_k)
        except Exception as exc:
            hits, milvus_reason = None, 'Milvus 检索异常，已改用 SQLite 向量检索：' + _detail(exc)
        if hits is not None:
            return hits, 'milvus', ''
        reason = milvus_reason or 'Milvus 不可用，已改用 SQLite 向量检索'
    try:
        return _sqlite_search(doc_id, user, query_vec, model, dim, top_k), backend, reason
    except storage.StorageUnavailable as exc:
        return None, backend, str(exc)
    except sqlite3.Error as exc:
        return None, backend, 'SQLite 向量检索失败：' + _detail(exc)


# ---------------- 写入 / 删除 / 重建（全部 best-effort） ----------------
def index_chunks(rows) -> None:
    """把 chunks 的向量写进 Milvus（失败静默，SQLite 里已经有事实源）。"""
    items = list(rows or [])
    if not items:
        return
    client, _ = _get_client()
    if client is None:
        return
    by_dim = {}
    for row in items:
        blob = row.get('embedding')
        dim = int(row.get('emb_dim') or 0)
        if not blob or dim <= 0:
            continue
        by_dim.setdefault(dim, []).append(row)
    if not by_dim:
        return
    with _milvus_lock:
        for dim, group in by_dim.items():
            try:
                name = _ensure_collection(client, dim)
                payload = []
                for row in group:
                    vec = unpack_vector(row.get('embedding'))
                    if len(vec) != dim:
                        continue
                    payload.append({
                        'id': str(row['id']), 'doc_id': str(row.get('doc_id') or ''),
                        'user': str(row.get('user') or ''), 'seq': int(row.get('seq') or 0),
                        'embed_model': str(row.get('emb_model') or ''), 'vector': vec,
                    })
                for start in range(0, len(payload), _UPSERT_BATCH):
                    client.upsert(collection_name=name,
                                  data=payload[start:start + _UPSERT_BATCH])
                _milvus_synced.add(dim)
            except Exception:
                continue


def delete_doc(doc_id: str) -> None:
    """删掉 Milvus 里该文档的向量（失败静默；SQLite 行已删，孤儿命中会被丢弃）。"""
    client, _ = _get_client()
    if client is None:
        return
    expr = 'doc_id == "%s"' % _escape_filter(doc_id)
    with _milvus_lock:
        try:
            names = list(client.list_collections() or [])
        except Exception:
            return
        for name in names:
            if not str(name).startswith(_MILVUS_PREFIX):
                continue
            try:
                client.delete(collection_name=name, filter=expr)
            except Exception:
                continue


def _sqlite_dims():
    conn = storage.connect()
    try:
        rows = conn.execute(
            'SELECT DISTINCT emb_dim FROM kb_chunks '
            'WHERE embedding IS NOT NULL AND emb_dim > 0').fetchall()
    finally:
        conn.close()
    return [int(row['emb_dim']) for row in rows]


def rebuild(force: bool = True) -> dict:
    """删除并重建 Milvus 索引（从 SQLite 全量回填）。"""
    backend = backend_requested()
    if backend == 'sqlite':
        return {'ok': True, 'backend': 'sqlite', 'counts': {}, 'chunks': 0,
                'message': '当前使用 SQLite 向量检索，无需重建索引'}
    if force:
        _reset_milvus_state()
    client, reason = _get_client()
    if client is None:
        return {'ok': False, 'backend': 'sqlite', 'counts': {}, 'chunks': 0,
                'message': reason}
    with _milvus_lock:
        try:
            names = list(client.list_collections() or [])
        except Exception:
            names = []
        for name in names:
            if str(name).startswith(_MILVUS_PREFIX):
                try:
                    client.drop_collection(collection_name=name)
                except Exception:
                    continue
        _milvus_synced.clear()
    counts = {}
    total = 0
    try:
        dims = _sqlite_dims()
    except storage.StorageUnavailable as exc:
        return {'ok': False, 'backend': 'sqlite', 'counts': {}, 'chunks': 0,
                'message': str(exc)}
    for dim in dims:
        try:
            _sync_dim(client, dim)
        except Exception as exc:
            return {'ok': False, 'backend': 'sqlite', 'counts': counts, 'chunks': total,
                    'message': _detail(exc) or '回填 Milvus 失败'}
        conn = storage.connect()
        try:
            row = conn.execute(
                'SELECT COUNT(*) AS n FROM kb_chunks WHERE embedding IS NOT NULL AND emb_dim=?',
                (dim,)).fetchone()
        finally:
            conn.close()
        count = int(row['n']) if row else 0
        counts[str(dim)] = count
        total += count
    return {'ok': True, 'backend': 'milvus', 'counts': counts, 'chunks': total,
            'message': ''}


def status() -> dict:
    """给 /kb/api/status 用：embedding 配置 + 实际向量后端。"""
    requested = backend_requested()
    active = 'sqlite'
    reason = ''
    if requested != 'sqlite':
        client, why = _get_client()
        if client is not None:
            active = 'milvus'
        else:
            reason = why
    else:
        reason = '已设置为使用 SQLite 向量检索'
    return {
        'embedReady': bool(model_config.embed_ready()),
        'embedModel': model_config.embed_model(),
        'embedDim': model_config.embed_dim(),
        'embedMissingHint': '' if model_config.embed_ready() else model_config.embed_missing_hint(),
        'vectorBackendRequested': requested,
        'vectorBackendActive': active,
        'vectorReason': reason,
    }
