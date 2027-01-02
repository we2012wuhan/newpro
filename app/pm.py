# -*- coding: utf-8 -*-
# 项目管理工作台（页面在 /pm）—— PMBOK 第六版第一期试水版
# ------------------------------------------------------------
# 只抽取个人 / 小团队真正会用的几件工具，做成一个轻量工作台：
#   - 项目档案 + 一页纸项目章程（目标、范围、交付物、成功标准、约束）
#   - WBS 范围分解（树形节点、计划工时、负责人、进度，父节点自动汇总）
#   - 风险登记册（概率 × 影响矩阵、评分、应对策略、触发条件、状态）
#   - 问题 / 变更日志
#   - 经验教训 / 复盘登记册
#
# 数据存 SQLite 独立表（pm_projects / pm_wbs / pm_risks / pm_issues / pm_lessons），
# 全部按登录用户隔离；删除项目会级联删掉它的子项。暂不做甘特图、挣值、干系人矩阵。
#
#   GET    /pm                                 页面
#   GET    /pm/api/meta                        枚举与上限
#   GET    /pm/api/projects                    项目列表（带汇总）
#   POST   /pm/api/projects                    新建项目
#   GET    /pm/api/projects/{pid}              项目详情（章程 + WBS + 风险 + 问题变更 + 复盘）
#   PATCH  /pm/api/projects/{pid}              修改项目 / 章程
#   DELETE /pm/api/projects/{pid}              删除项目和全部子项
#   POST   /pm/api/projects/{pid}/wbs          新建 WBS 节点（parentId 为 0 是顶级）
#   PATCH  /pm/api/wbs/{rid}                   修改 WBS 节点
#   DELETE /pm/api/wbs/{rid}                   删除节点及其子节点
#   POST   /pm/api/projects/{pid}/risks        新建风险
#   PATCH  /pm/api/risks/{rid}                 修改风险
#   DELETE /pm/api/risks/{rid}                 删除风险
#   POST   /pm/api/projects/{pid}/issues       新建问题 / 变更
#   PATCH  /pm/api/issues/{rid}                修改问题 / 变更
#   DELETE /pm/api/issues/{rid}                删除问题 / 变更
#   POST   /pm/api/projects/{pid}/lessons      新建经验教训 / 复盘
#   PATCH  /pm/api/lessons/{rid}               修改经验教训 / 复盘
#   DELETE /pm/api/lessons/{rid}               删除经验教训 / 复盘
from __future__ import annotations

import json
import sqlite3
from datetime import date
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse

from . import storage

router = APIRouter()

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'pm.html'

PROJECT_MAX = 50
WBS_MAX = 300
RISK_MAX = 300
ISSUE_MAX = 300
LESSON_MAX = 300
TITLE_MAX = 120
NAME_MAX = 160
OWNER_MAX = 60
NOTE_MAX = 1000
LONG_MAX = 4000
HOUR_MAX = 99999
TEXT_LIMITS = {
    'objective': 1000,
    'background': 2000,
    'scope': 2000,
    'scope_out': 2000,
    'deliverables': 2000,
    'success': 1000,
    'constraints': 2000,
}

PROJECT_STATUSES = (
    ('active', '进行中'),
    ('paused', '暂停'),
    ('done', '已完成'),
)
RISK_CATEGORIES = (
    ('scope', '范围'),
    ('schedule', '进度'),
    ('cost', '成本'),
    ('quality', '质量'),
    ('resource', '资源'),
    ('communication', '沟通'),
    ('other', '其他'),
)
RISK_STRATEGIES = (
    ('mitigate', '减轻'),
    ('avoid', '规避'),
    ('transfer', '转移'),
    ('accept', '接受'),
    ('exploit', '开拓'),
    ('enhance', '提高'),
    ('share', '分享'),
)
RISK_STATUSES = (
    ('open', '待处理'),
    ('watching', '观察中'),
    ('closed', '已关闭'),
)
ISSUE_KINDS = (
    ('issue', '问题'),
    ('change', '变更'),
)
ISSUE_STATUSES = (
    ('open', '待处理'),
    ('doing', '处理中'),
    ('closed', '已关闭'),
)
LESSON_CATEGORIES = (
    ('good', '做得好'),
    ('bad', '踩坑'),
    ('improve', '下次改进'),
)

PROJECT_STATUS_KEYS = tuple(k for k, _ in PROJECT_STATUSES)
RISK_CATEGORY_KEYS = tuple(k for k, _ in RISK_CATEGORIES)
RISK_STRATEGY_KEYS = tuple(k for k, _ in RISK_STRATEGIES)
RISK_STATUS_KEYS = tuple(k for k, _ in RISK_STATUSES)
ISSUE_KIND_KEYS = tuple(k for k, _ in ISSUE_KINDS)
ISSUE_STATUS_KEYS = tuple(k for k, _ in ISSUE_STATUSES)
LESSON_CATEGORY_KEYS = tuple(k for k, _ in LESSON_CATEGORIES)


class _Err(Exception):
    def __init__(self, message: str, code: int = 400):
        super().__init__(message)
        self.message = message
        self.code = code


def _user(request: Request) -> str:
    """LoginGate 中间件把登录用户名写在这里；没登录根本走不到路由。"""
    return getattr(request.state, 'user', '') or ''


async def _body(request: Request) -> dict:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    return payload if isinstance(payload, dict) else {}


def _error(message: str, code: int = 400) -> JSONResponse:
    return JSONResponse({'ok': False, 'message': message}, status_code=code)


def _patch_of(body: dict) -> dict:
    patch = body.get('patch')
    if isinstance(patch, dict):
        return patch
    return body


def _one(value) -> str:
    """单行文本：换行和连续空白都并成一个空格。"""
    return ' '.join(str(value or '').split())


def _text(value) -> str:
    """多行文本：保留换行，只去掉首尾空白。"""
    return str(value or '').replace('\r\n', '\n').replace('\r', '\n').strip()


def _clean_title(value, field='标题', limit=TITLE_MAX) -> str:
    text = _one(value)
    if not text:
        raise _Err('请先填写%s。' % field)
    if len(text) > limit:
        raise _Err('%s太长了，控制在 %d 个字以内。' % (field, limit))
    return text


def _clean_text(value, field, limit) -> str:
    text = _text(value)
    if len(text) > limit:
        raise _Err('%s太长了，控制在 %d 个字以内。' % (field, limit))
    return text


def _clean_owner(value) -> str:
    text = _one(value)
    if len(text) > OWNER_MAX:
        raise _Err('负责人太长了，控制在 %d 个字以内。' % OWNER_MAX)
    return text


def _valid_date(text: str) -> bool:
    if not text:
        return True
    try:
        date.fromisoformat(text)
    except ValueError:
        return False
    return True


def _clean_date(value, field) -> str:
    text = str(value or '').strip()
    if not _valid_date(text):
        raise _Err('%s格式不对，用 YYYY-MM-DD。' % field)
    return text


def _clean_choice(value, keys, message) -> str:
    text = str(value or '').strip()
    if text not in keys:
        raise _Err(message)
    return text


def _clean_int(value, low, high, field) -> int:
    try:
        num = int(value)
    except (TypeError, ValueError):
        raise _Err('%s需要是整数。' % field)
    if num < low or num > high:
        raise _Err('%s需要在 %d 到 %d 之间。' % (field, low, high))
    return num


def _clean_hours(value) -> float:
    if value in (None, ''):
        return 0.0
    try:
        num = float(value)
    except (TypeError, ValueError):
        raise _Err('计划工时需要是数字。')
    if num < 0 or num > HOUR_MAX:
        raise _Err('计划工时需要在 0 到 %d 小时之间。' % HOUR_MAX)
    return round(num, 2)


def _load_payload(raw) -> dict:
    if isinstance(raw, dict):
        return raw
    try:
        data = json.loads(raw or '{}')
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _shape_project_payload(raw) -> dict:
    data = _load_payload(raw)
    out = {}
    for key, limit in TEXT_LIMITS.items():
        out[key] = _text(data.get(key))[:limit]
    out['owner'] = _one(data.get('owner'))[:OWNER_MAX]
    start = str(data.get('startDate') or '').strip()
    target = str(data.get('targetDate') or '').strip()
    out['startDate'] = start if _valid_date(start) else ''
    out['targetDate'] = target if _valid_date(target) else ''
    return out


def _project_out(row) -> dict:
    payload = _shape_project_payload(row.get('payload'))
    status = str(row.get('status') or '').strip()
    item = {
        'id': row.get('id'),
        'title': str(row.get('title') or ''),
        'status': status if status in PROJECT_STATUS_KEYS else 'active',
        'createdAt': str(row.get('created_at') or ''),
        'updatedAt': str(row.get('updated_at') or ''),
    }
    item.update(payload)
    return item


def _wbs_out(row) -> dict:
    return {
        'id': row.get('id'),
        'projectId': row.get('project_id'),
        'parentId': int(row.get('parent_id') or 0),
        'title': str(row.get('title') or ''),
        'owner': str(row.get('owner') or ''),
        'plannedHours': round(float(row.get('planned_hours') or 0), 2),
        'progress': max(0, min(100, int(row.get('progress') or 0))),
        'note': str(row.get('note') or ''),
        'createdAt': str(row.get('created_at') or ''),
        'updatedAt': str(row.get('updated_at') or ''),
    }


def _risk_level(score: int) -> str:
    if score >= 15:
        return 'high'
    if score >= 8:
        return 'medium'
    return 'low'


def _risk_out(row) -> dict:
    prob = max(1, min(5, int(row.get('probability') or 3)))
    impact = max(1, min(5, int(row.get('impact') or 3)))
    score = prob * impact
    category = str(row.get('category') or 'other')
    strategy = str(row.get('strategy') or 'accept')
    status = str(row.get('status') or 'open')
    return {
        'id': row.get('id'),
        'projectId': row.get('project_id'),
        'title': str(row.get('title') or ''),
        'category': category if category in RISK_CATEGORY_KEYS else 'other',
        'probability': prob,
        'impact': impact,
        'score': score,
        'level': _risk_level(score),
        'strategy': strategy if strategy in RISK_STRATEGY_KEYS else 'accept',
        'response': str(row.get('response') or ''),
        'owner': str(row.get('owner') or ''),
        'trigger': str(row.get('trigger') or ''),
        'status': status if status in RISK_STATUS_KEYS else 'open',
        'createdAt': str(row.get('created_at') or ''),
        'updatedAt': str(row.get('updated_at') or ''),
    }


def _issue_out(row) -> dict:
    kind = str(row.get('kind') or 'issue')
    status = str(row.get('status') or 'open')
    return {
        'id': row.get('id'),
        'projectId': row.get('project_id'),
        'kind': kind if kind in ISSUE_KIND_KEYS else 'issue',
        'title': str(row.get('title') or ''),
        'detail': str(row.get('detail') or ''),
        'impact': str(row.get('impact') or ''),
        'owner': str(row.get('owner') or ''),
        'status': status if status in ISSUE_STATUS_KEYS else 'open',
        'due': str(row.get('due') or ''),
        'createdAt': str(row.get('created_at') or ''),
        'updatedAt': str(row.get('updated_at') or ''),
    }


def _lesson_out(row) -> dict:
    category = str(row.get('category') or 'improve')
    return {
        'id': row.get('id'),
        'projectId': row.get('project_id'),
        'category': category if category in LESSON_CATEGORY_KEYS else 'improve',
        'title': str(row.get('title') or ''),
        'content': str(row.get('content') or ''),
        'action': str(row.get('action') or ''),
        'createdAt': str(row.get('created_at') or ''),
        'updatedAt': str(row.get('updated_at') or ''),
    }


def _conn():
    try:
        return storage.connect()
    except storage.StorageUnavailable:
        raise


def _fetchall(conn, sql, args=()):
    return [dict(r) for r in conn.execute(sql, args).fetchall()]


def _fetchone(conn, sql, args=()):
    row = conn.execute(sql, args).fetchone()
    return dict(row) if row else None


def _require_project(conn, user: str, pid: int) -> dict:
    row = _fetchone(conn, 'SELECT * FROM pm_projects WHERE id = ? AND user = ?', (pid, user))
    if not row:
        raise _Err('找不到这个项目。', 404)
    return row


def _touch_project(conn, user: str, pid: int) -> None:
    conn.execute('UPDATE pm_projects SET updated_at = ? WHERE id = ? AND user = ?',
                 (storage.now_str(), pid, user))


def _wbs_tree(rows) -> tuple:
    """把平铺的 WBS 行拼成树并按先序输出；父节点进度 / 工时由叶子节点汇总。

    返回 (有序列表, 汇总)。每个节点附带 depth / hasChildren / leafCount /
    rolledProgress / rolledHours。没有任何子节点的节点就是工作包（leaf）。
    """
    nodes = {}
    for row in rows:
        item = _wbs_out(row)
        nodes[item['id']] = item

    children = {}
    for item in nodes.values():
        pid = item['parentId']
        if pid == item['id'] or pid not in nodes:
            pid = 0
            item['parentId'] = 0
        children.setdefault(pid, []).append(item)
    for group in children.values():
        group.sort(key=lambda x: x['id'])

    ordered = []
    leaves = []
    visited = set()

    def measure(node, depth: int, ancestors: frozenset):
        if node['id'] in visited or node['id'] in ancestors:
            return [{'progress': node['progress'], 'hours': node['plannedHours']}]
        visited.add(node['id'])
        node['depth'] = depth
        kids = [c for c in children.get(node['id'], []) if c['id'] not in ancestors
                and c['id'] not in visited]
        node['hasChildren'] = bool(kids)
        ordered.append(node)
        if not kids:
            leaf = {'progress': node['progress'], 'hours': node['plannedHours']}
            node['leafCount'] = 1
            node['rolledProgress'] = node['progress']
            node['rolledHours'] = node['plannedHours']
            leaves.append(leaf)
            return [leaf]
        collected = []
        for child in kids:
            collected.extend(measure(child, depth + 1, ancestors | {node['id']}))
        hours = round(sum(x['hours'] for x in collected), 2)
        if hours > 0:
            progress = sum(x['progress'] * x['hours'] for x in collected) / hours
        elif collected:
            progress = sum(x['progress'] for x in collected) / len(collected)
        else:
            progress = 0
        node['leafCount'] = len(collected)
        node['rolledHours'] = hours
        node['rolledProgress'] = max(0, min(100, int(round(progress))))
        return collected

    for root in children.get(0, []):
        measure(root, 0, frozenset())

    # 脏数据里孤立成环的节点：也按叶子显示出来，不让它凭空消失
    for item in nodes.values():
        if item['id'] not in visited:
            item['depth'] = 0
            item['parentId'] = 0
            kids = [c for c in children.get(item['id'], []) if c['id'] not in visited]
            item['hasChildren'] = bool(kids)
            ordered.append(item)
            visited.add(item['id'])
            if not kids:
                item['leafCount'] = 1
                item['rolledProgress'] = item['progress']
                item['rolledHours'] = item['plannedHours']
                leaves.append({'progress': item['progress'], 'hours': item['plannedHours']})
            else:
                item['leafCount'] = 0
                item['rolledProgress'] = item['progress']
                item['rolledHours'] = item['plannedHours']

    summary = _wbs_summary(leaves, len(nodes))
    return ordered, summary


def _wbs_summary(leaves, total: int = 0) -> dict:
    hours = round(sum(x['hours'] for x in leaves), 2)
    if hours > 0:
        progress = sum(x['progress'] * x['hours'] for x in leaves) / hours
    elif leaves:
        progress = sum(x['progress'] for x in leaves) / len(leaves)
    else:
        progress = 0
    return {
        'wbsTotal': total or len(leaves),
        'wbsLeaves': len(leaves),
        'wbsDone': sum(1 for x in leaves if x['progress'] >= 100),
        'hours': hours,
        'progress': max(0, min(100, int(round(progress)))),
    }


def _summary_for(wbs_rows, risks, issues, lessons) -> dict:
    _ordered, wbs = _wbs_tree(wbs_rows)
    open_risks = [r for r in risks if r['status'] != 'closed']
    summary = dict(wbs)
    summary.update({
        'risksTotal': len(risks),
        'risksOpen': len(open_risks),
        'risksHigh': sum(1 for r in open_risks if r['level'] == 'high'),
        'risksMedium': sum(1 for r in open_risks if r['level'] == 'medium'),
        'issuesTotal': len(issues),
        'issuesOpen': sum(1 for i in issues if i['status'] != 'closed'),
        'changesOpen': sum(1 for i in issues if i['kind'] == 'change' and i['status'] != 'closed'),
        'lessons': len(lessons),
    })
    return summary


def _meta() -> dict:
    return {
        'projectStatuses': [{'k': k, 'n': n} for k, n in PROJECT_STATUSES],
        'riskCategories': [{'k': k, 'n': n} for k, n in RISK_CATEGORIES],
        'riskStrategies': [{'k': k, 'n': n} for k, n in RISK_STRATEGIES],
        'riskStatuses': [{'k': k, 'n': n} for k, n in RISK_STATUSES],
        'issueKinds': [{'k': k, 'n': n} for k, n in ISSUE_KINDS],
        'issueStatuses': [{'k': k, 'n': n} for k, n in ISSUE_STATUSES],
        'lessonCategories': [{'k': k, 'n': n} for k, n in LESSON_CATEGORIES],
        'limits': {
            'projects': PROJECT_MAX,
            'wbs': WBS_MAX,
            'risks': RISK_MAX,
            'issues': ISSUE_MAX,
            'lessons': LESSON_MAX,
            'title': TITLE_MAX,
            'name': NAME_MAX,
            'owner': OWNER_MAX,
            'note': NOTE_MAX,
            'long': LONG_MAX,
            'text': TEXT_LIMITS,
        },
    }


# ---------------- 页面 ----------------
@router.get('/pm', response_class=HTMLResponse)
def pm_page() -> HTMLResponse:
    if _TEMPLATE_FILE.exists():
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    else:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body style="font-family:system-ui"><h2>模板文件缺失</h2>'
                '<p>请确认 templates/pm.html 存在。</p></body></html>')
    return HTMLResponse(html)


@router.get('/pm/api/meta')
def pm_meta() -> JSONResponse:
    data = _meta()
    data['ok'] = True
    return JSONResponse(data)


# ---------------- 项目 ----------------
@router.get('/pm/api/projects')
def pm_projects(request: Request) -> JSONResponse:
    user = _user(request)
    try:
        conn = _conn()
        try:
            rows = _fetchall(
                conn,
                'SELECT * FROM pm_projects WHERE user = ? '
                'ORDER BY updated_at DESC, id DESC LIMIT ?', (user, PROJECT_MAX))
            wbs_rows = _fetchall(conn, 'SELECT * FROM pm_wbs WHERE user = ? ORDER BY id ASC',
                                 (user,))
            risk_rows = _fetchall(conn, 'SELECT * FROM pm_risks WHERE user = ? ORDER BY id ASC',
                                  (user,))
            issue_rows = _fetchall(conn, 'SELECT * FROM pm_issues WHERE user = ? ORDER BY id ASC',
                                   (user,))
            lesson_rows = _fetchall(conn, 'SELECT * FROM pm_lessons WHERE user = ? ORDER BY id ASC',
                                    (user,))
        finally:
            conn.close()
    except storage.StorageUnavailable as exc:
        return JSONResponse({'ok': False, 'items': [], 'message': str(exc)}, status_code=503)

    def group(rows, conv):
        out = {}
        for row in rows:
            out.setdefault(row.get('project_id'), []).append(conv(row))
        return out

    # WBS 保留原始行：_summary_for 里的 _wbs_tree 会自己转成输出结构并汇总
    wbs_by = {}
    for row in wbs_rows:
        wbs_by.setdefault(row.get('project_id'), []).append(row)
    risks_by = group(risk_rows, _risk_out)
    issues_by = group(issue_rows, _issue_out)
    lessons_by = group(lesson_rows, _lesson_out)

    items = []
    for row in rows:
        item = _project_out(row)
        pid = item['id']
        item['summary'] = _summary_for(
            wbs_by.get(pid, []), risks_by.get(pid, []),
            issues_by.get(pid, []), lessons_by.get(pid, []))
        items.append(item)
    return JSONResponse({'ok': True, 'items': items, 'count': len(items)})


@router.post('/pm/api/projects')
async def pm_project_create(request: Request) -> JSONResponse:
    body = await _body(request)
    user = _user(request)
    try:
        title = _clean_title(body.get('title'), '项目名称')
        status = _clean_choice(body.get('status') or 'active', PROJECT_STATUS_KEYS,
                               '项目状态只能是进行中、暂停或已完成。')
        payload = _build_project_payload(body, {})
    except _Err as exc:
        return _error(exc.message, exc.code)

    now = storage.now_str()
    try:
        conn = _conn()
        try:
            count = conn.execute('SELECT COUNT(*) FROM pm_projects WHERE user = ?',
                                 (user,)).fetchone()[0]
            if count >= PROJECT_MAX:
                raise _Err('项目已经有 %d 个，先删掉一些再新建。' % PROJECT_MAX, 409)
            cur = conn.execute(
                'INSERT INTO pm_projects(user, title, status, payload, created_at, updated_at) '
                'VALUES (?,?,?,?,?,?)',
                (user, title, status, json.dumps(payload, ensure_ascii=False), now, now))
            conn.commit()
            rid = cur.lastrowid
            row = _fetchone(conn, 'SELECT * FROM pm_projects WHERE id = ? AND user = ?',
                            (rid, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 500)

    item = _project_out(row)
    item['summary'] = _summary_for([], [], [], [])
    return JSONResponse({'ok': True, 'item': item})


def _build_project_payload(src: dict, current: dict) -> dict:
    """校验并合并章程字段；src 里出现的字段才更新，没出现保持 current。"""
    data = dict(current or {})
    for key, limit in TEXT_LIMITS.items():
        if key in src:
            data[key] = _clean_text(src.get(key), '章程内容', limit)
    if 'owner' in src:
        data['owner'] = _clean_owner(src.get('owner'))
    if 'startDate' in src:
        data['startDate'] = _clean_date(src.get('startDate'), '开始日期')
    if 'targetDate' in src:
        data['targetDate'] = _clean_date(src.get('targetDate'), '目标日期')
    return _shape_project_payload(data)


@router.get('/pm/api/projects/{pid}')
def pm_project_detail(pid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _require_project(conn, user, pid)
            wbs_rows = _fetchall(
                conn, 'SELECT * FROM pm_wbs WHERE project_id = ? AND user = ? ORDER BY id ASC',
                (pid, user))
            risk_rows = _fetchall(
                conn, 'SELECT * FROM pm_risks WHERE project_id = ? AND user = ? ORDER BY id ASC',
                (pid, user))
            issue_rows = _fetchall(
                conn, 'SELECT * FROM pm_issues WHERE project_id = ? AND user = ? ORDER BY id ASC',
                (pid, user))
            lesson_rows = _fetchall(
                conn, 'SELECT * FROM pm_lessons WHERE project_id = ? AND user = ? ORDER BY id ASC',
                (pid, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)

    project = _project_out(row)
    wbs, wbs_summary = _wbs_tree(wbs_rows)
    risks = [_risk_out(r) for r in risk_rows]
    issues = [_issue_out(r) for r in issue_rows]
    lessons = [_lesson_out(r) for r in lesson_rows]
    summary = _summary_for(wbs_rows, risks, issues, lessons)
    return JSONResponse({
        'ok': True,
        'project': project,
        'wbs': wbs,
        'wbsSummary': wbs_summary,
        'risks': risks,
        'issues': issues,
        'lessons': lessons,
        'summary': summary,
    })


@router.patch('/pm/api/projects/{pid}')
async def pm_project_update(pid: int, request: Request) -> JSONResponse:
    patch = _patch_of(await _body(request))
    if not patch:
        return _error('没有要改的内容。')
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _require_project(conn, user, pid)
            title = str(row.get('title') or '')
            status = str(row.get('status') or 'active')
            current = _shape_project_payload(row.get('payload'))
            if 'title' in patch:
                title = _clean_title(patch.get('title'), '项目名称')
            if 'status' in patch:
                status = _clean_choice(patch.get('status'), PROJECT_STATUS_KEYS,
                                       '项目状态只能是进行中、暂停或已完成。')
            payload = _build_project_payload(patch, current)
            now = storage.now_str()
            conn.execute(
                'UPDATE pm_projects SET title = ?, status = ?, payload = ?, updated_at = ? '
                'WHERE id = ? AND user = ?',
                (title, status, json.dumps(payload, ensure_ascii=False), now, pid, user))
            conn.commit()
            row = _fetchone(conn, 'SELECT * FROM pm_projects WHERE id = ? AND user = ?',
                            (pid, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)

    item = _project_out(row)
    return JSONResponse({'ok': True, 'item': item})


@router.delete('/pm/api/projects/{pid}')
def pm_project_delete(pid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        conn = _conn()
        try:
            _require_project(conn, user, pid)
            for table in ('pm_wbs', 'pm_risks', 'pm_issues', 'pm_lessons'):
                conn.execute('DELETE FROM %s WHERE project_id = ? AND user = ?' % table,
                             (pid, user))
            conn.execute('DELETE FROM pm_projects WHERE id = ? AND user = ?', (pid, user))
            conn.commit()
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True})


# ---------------- WBS ----------------
def _wbs_fields(src: dict, current: dict | None = None) -> dict:
    data = dict(current or {
        'title': '', 'owner': '', 'plannedHours': 0.0, 'progress': 0, 'note': '',
        'parentId': 0,
    })
    if 'title' in src:
        data['title'] = _clean_title(src.get('title'), '节点名称')
    if 'owner' in src:
        data['owner'] = _clean_owner(src.get('owner'))
    if 'plannedHours' in src:
        data['plannedHours'] = _clean_hours(src.get('plannedHours'))
    if 'progress' in src:
        data['progress'] = _clean_int(src.get('progress'), 0, 100, '进度')
    if 'note' in src:
        data['note'] = _clean_text(src.get('note'), '备注', NOTE_MAX)
    return data


@router.post('/pm/api/projects/{pid}/wbs')
async def pm_wbs_create(pid: int, request: Request) -> JSONResponse:
    body = await _body(request)
    user = _user(request)
    try:
        parent_id = _clean_int(body.get('parentId') or 0, 0, 10 ** 9, '父节点')
        data = _wbs_fields(body)
        conn = _conn()
        try:
            _require_project(conn, user, pid)
            count = conn.execute(
                'SELECT COUNT(*) FROM pm_wbs WHERE project_id = ? AND user = ?',
                (pid, user)).fetchone()[0]
            if count >= WBS_MAX:
                raise _Err('这个项目的 WBS 已经有 %d 个节点，先删掉一些再拆。' % WBS_MAX, 409)
            if parent_id:
                parent = _fetchone(
                    conn,
                    'SELECT id FROM pm_wbs WHERE id = ? AND project_id = ? AND user = ?',
                    (parent_id, pid, user))
                if not parent:
                    raise _Err('父节点不存在或不属于这个项目。')
            now = storage.now_str()
            cur = conn.execute(
                'INSERT INTO pm_wbs(user, project_id, parent_id, title, owner, '
                'planned_hours, progress, note, created_at, updated_at) '
                'VALUES (?,?,?,?,?,?,?,?,?,?)',
                (user, pid, parent_id, data['title'], data['owner'],
                 data['plannedHours'], data['progress'], data['note'], now, now))
            row_id = cur.lastrowid
            _touch_project(conn, user, pid)
            conn.commit()
            row = _fetchone(conn, 'SELECT * FROM pm_wbs WHERE id = ? AND user = ?',
                            (row_id, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    item = _wbs_out(row)
    item.update({'depth': 0, 'hasChildren': False, 'leafCount': 1,
                 'rolledProgress': item['progress'], 'rolledHours': item['plannedHours']})
    return JSONResponse({'ok': True, 'item': item})


@router.patch('/pm/api/wbs/{rid}')
async def pm_wbs_update(rid: int, request: Request) -> JSONResponse:
    patch = _patch_of(await _body(request))
    if not patch:
        return _error('没有要改的内容。')
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _fetchone(conn, 'SELECT * FROM pm_wbs WHERE id = ? AND user = ?', (rid, user))
            if not row:
                raise _Err('找不到这个 WBS 节点。', 404)
            current = _wbs_out(row)
            if 'parentId' in patch:
                # 父节点 = 0 是移到顶级；否则必须是同一项目里的节点，且不能挂到自己名下
                parent_id = _clean_int(patch.get('parentId') or 0, 0, 10 ** 9, '父节点')
                if parent_id == rid:
                    raise _Err('不能把节点挂到自己下面。')
                if parent_id:
                    parent = _fetchone(
                        conn,
                        'SELECT id FROM pm_wbs WHERE id = ? AND project_id = ? AND user = ?',
                        (parent_id, current['projectId'], user))
                    if not parent:
                        raise _Err('父节点不存在或不属于这个项目。')
                    # 不能挂到自己的后代下面，否则树会成环
                    all_rows = _fetchall(
                        conn,
                        'SELECT id, parent_id FROM pm_wbs WHERE project_id = ? AND user = ?',
                        (current['projectId'], user))
                    kids = {}
                    for item in all_rows:
                        kids.setdefault(item['parent_id'], []).append(item['id'])
                    stack, seen = [rid], set()
                    while stack:
                        cur_id = stack.pop()
                        if cur_id in seen:
                            continue
                        seen.add(cur_id)
                        stack.extend(kids.get(cur_id, []))
                    if parent_id in seen:
                        raise _Err('不能把节点挂到自己的子节点下面。')
                current['parentId'] = parent_id
            data = _wbs_fields(patch, current)
            now = storage.now_str()
            conn.execute(
                'UPDATE pm_wbs SET parent_id = ?, title = ?, owner = ?, planned_hours = ?, '
                'progress = ?, note = ?, updated_at = ? WHERE id = ? AND user = ?',
                (data['parentId'], data['title'], data['owner'], data['plannedHours'],
                 data['progress'], data['note'], now, rid, user))
            _touch_project(conn, user, current['projectId'])
            conn.commit()
            row = _fetchone(conn, 'SELECT * FROM pm_wbs WHERE id = ? AND user = ?', (rid, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    item = _wbs_out(row)
    item.update({'depth': 0, 'hasChildren': False, 'leafCount': 1,
                 'rolledProgress': item['progress'], 'rolledHours': item['plannedHours']})
    return JSONResponse({'ok': True, 'item': item})


@router.delete('/pm/api/wbs/{rid}')
def pm_wbs_delete(rid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _fetchone(conn, 'SELECT * FROM pm_wbs WHERE id = ? AND user = ?', (rid, user))
            if not row:
                raise _Err('找不到这个 WBS 节点。', 404)
            rows = _fetchall(
                conn,
                'SELECT id, parent_id FROM pm_wbs WHERE project_id = ? AND user = ?',
                (row['project_id'], user))
            kids = {}
            for item in rows:
                kids.setdefault(item['parent_id'], []).append(item['id'])
            remove, stack = set(), [rid]
            while stack:
                cur_id = stack.pop()
                if cur_id in remove:
                    continue
                remove.add(cur_id)
                stack.extend(kids.get(cur_id, []))
            marks = ','.join('?' for _ in remove)
            conn.execute(
                'DELETE FROM pm_wbs WHERE id IN (%s) AND user = ?' % marks,
                list(remove) + [user])
            _touch_project(conn, user, row['project_id'])
            conn.commit()
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'removed': len(remove)})


# ---------------- 风险 ----------------
def _risk_fields(src: dict, current: dict | None = None) -> dict:
    data = dict(current or {
        'title': '', 'category': 'other', 'probability': 3, 'impact': 3,
        'strategy': 'accept', 'response': '', 'owner': '', 'trigger': '', 'status': 'open',
    })
    if 'title' in src:
        data['title'] = _clean_title(src.get('title'), '风险描述', NAME_MAX)
    if 'category' in src:
        data['category'] = _clean_choice(src.get('category'), RISK_CATEGORY_KEYS,
                                         '风险类别不在可选范围里。')
    if 'probability' in src:
        data['probability'] = _clean_int(src.get('probability'), 1, 5, '发生概率')
    if 'impact' in src:
        data['impact'] = _clean_int(src.get('impact'), 1, 5, '影响程度')
    if 'strategy' in src:
        data['strategy'] = _clean_choice(src.get('strategy'), RISK_STRATEGY_KEYS,
                                         '风险应对策略不在可选范围里。')
    if 'response' in src:
        data['response'] = _clean_text(src.get('response'), '应对措施', NOTE_MAX)
    if 'owner' in src:
        data['owner'] = _clean_owner(src.get('owner'))
    if 'trigger' in src:
        data['trigger'] = _clean_text(src.get('trigger'), '触发条件', 400)
    if 'status' in src:
        data['status'] = _clean_choice(src.get('status'), RISK_STATUS_KEYS,
                                       '风险状态不在可选范围里。')
    return data


@router.post('/pm/api/projects/{pid}/risks')
async def pm_risk_create(pid: int, request: Request) -> JSONResponse:
    body = await _body(request)
    user = _user(request)
    try:
        data = _risk_fields(body)
        conn = _conn()
        try:
            _require_project(conn, user, pid)
            count = conn.execute(
                'SELECT COUNT(*) FROM pm_risks WHERE project_id = ? AND user = ?',
                (pid, user)).fetchone()[0]
            if count >= RISK_MAX:
                raise _Err('这个项目的风险已经有 %d 条，先清理一些。' % RISK_MAX, 409)
            now = storage.now_str()
            cur = conn.execute(
                'INSERT INTO pm_risks(user, project_id, title, category, probability, impact, '
                'strategy, response, owner, trigger, status, created_at, updated_at) '
                'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                (user, pid, data['title'], data['category'], data['probability'],
                 data['impact'], data['strategy'], data['response'], data['owner'],
                 data['trigger'], data['status'], now, now))
            row_id = cur.lastrowid
            _touch_project(conn, user, pid)
            conn.commit()
            row = _fetchone(conn, 'SELECT * FROM pm_risks WHERE id = ? AND user = ?',
                            (row_id, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': _risk_out(row)})


@router.patch('/pm/api/risks/{rid}')
async def pm_risk_update(rid: int, request: Request) -> JSONResponse:
    patch = _patch_of(await _body(request))
    if not patch:
        return _error('没有要改的内容。')
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _fetchone(conn, 'SELECT * FROM pm_risks WHERE id = ? AND user = ?', (rid, user))
            if not row:
                raise _Err('找不到这条风险。', 404)
            current = _risk_out(row)
            data = _risk_fields(patch, current)
            now = storage.now_str()
            conn.execute(
                'UPDATE pm_risks SET title = ?, category = ?, probability = ?, impact = ?, '
                'strategy = ?, response = ?, owner = ?, trigger = ?, status = ?, '
                'updated_at = ? WHERE id = ? AND user = ?',
                (data['title'], data['category'], data['probability'], data['impact'],
                 data['strategy'], data['response'], data['owner'], data['trigger'],
                 data['status'], now, rid, user))
            _touch_project(conn, user, row['project_id'])
            conn.commit()
            row = _fetchone(conn, 'SELECT * FROM pm_risks WHERE id = ? AND user = ?', (rid, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': _risk_out(row)})


@router.delete('/pm/api/risks/{rid}')
def pm_risk_delete(rid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _fetchone(conn, 'SELECT * FROM pm_risks WHERE id = ? AND user = ?', (rid, user))
            if not row:
                raise _Err('找不到这条风险。', 404)
            conn.execute('DELETE FROM pm_risks WHERE id = ? AND user = ?', (rid, user))
            _touch_project(conn, user, row['project_id'])
            conn.commit()
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True})


# ---------------- 问题 / 变更 ----------------
def _issue_fields(src: dict, current: dict | None = None) -> dict:
    data = dict(current or {
        'kind': 'issue', 'title': '', 'detail': '', 'impact': '', 'owner': '',
        'status': 'open', 'due': '',
    })
    if 'kind' in src:
        data['kind'] = _clean_choice(src.get('kind'), ISSUE_KIND_KEYS,
                                     '类型只能是问题或变更。')
    if 'title' in src:
        data['title'] = _clean_title(src.get('title'), '标题', NAME_MAX)
    if 'detail' in src:
        data['detail'] = _clean_text(src.get('detail'), '详细说明', LONG_MAX)
    if 'impact' in src:
        data['impact'] = _clean_text(src.get('impact'), '影响', 1000)
    if 'owner' in src:
        data['owner'] = _clean_owner(src.get('owner'))
    if 'status' in src:
        data['status'] = _clean_choice(src.get('status'), ISSUE_STATUS_KEYS,
                                       '状态只能是待处理、处理中或已关闭。')
    if 'due' in src:
        data['due'] = _clean_date(src.get('due'), '截止日期')
    return data


@router.post('/pm/api/projects/{pid}/issues')
async def pm_issue_create(pid: int, request: Request) -> JSONResponse:
    body = await _body(request)
    user = _user(request)
    try:
        data = _issue_fields(body)
        conn = _conn()
        try:
            _require_project(conn, user, pid)
            count = conn.execute(
                'SELECT COUNT(*) FROM pm_issues WHERE project_id = ? AND user = ?',
                (pid, user)).fetchone()[0]
            if count >= ISSUE_MAX:
                raise _Err('这个项目的问题 / 变更已经有 %d 条，先清理一些。' % ISSUE_MAX, 409)
            now = storage.now_str()
            cur = conn.execute(
                'INSERT INTO pm_issues(user, project_id, kind, title, detail, impact, '
                'owner, status, due, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                (user, pid, data['kind'], data['title'], data['detail'], data['impact'],
                 data['owner'], data['status'], data['due'], now, now))
            row_id = cur.lastrowid
            _touch_project(conn, user, pid)
            conn.commit()
            row = _fetchone(conn, 'SELECT * FROM pm_issues WHERE id = ? AND user = ?',
                            (row_id, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': _issue_out(row)})


@router.patch('/pm/api/issues/{rid}')
async def pm_issue_update(rid: int, request: Request) -> JSONResponse:
    patch = _patch_of(await _body(request))
    if not patch:
        return _error('没有要改的内容。')
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _fetchone(conn, 'SELECT * FROM pm_issues WHERE id = ? AND user = ?', (rid, user))
            if not row:
                raise _Err('找不到这条问题 / 变更。', 404)
            current = _issue_out(row)
            data = _issue_fields(patch, current)
            now = storage.now_str()
            conn.execute(
                'UPDATE pm_issues SET kind = ?, title = ?, detail = ?, impact = ?, '
                'owner = ?, status = ?, due = ?, updated_at = ? WHERE id = ? AND user = ?',
                (data['kind'], data['title'], data['detail'], data['impact'], data['owner'],
                 data['status'], data['due'], now, rid, user))
            _touch_project(conn, user, row['project_id'])
            conn.commit()
            row = _fetchone(conn, 'SELECT * FROM pm_issues WHERE id = ? AND user = ?',
                            (rid, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': _issue_out(row)})


@router.delete('/pm/api/issues/{rid}')
def pm_issue_delete(rid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _fetchone(conn, 'SELECT * FROM pm_issues WHERE id = ? AND user = ?', (rid, user))
            if not row:
                raise _Err('找不到这条问题 / 变更。', 404)
            conn.execute('DELETE FROM pm_issues WHERE id = ? AND user = ?', (rid, user))
            _touch_project(conn, user, row['project_id'])
            conn.commit()
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True})


# ---------------- 经验教训 / 复盘 ----------------
def _lesson_fields(src: dict, current: dict | None = None) -> dict:
    data = dict(current or {'category': 'improve', 'title': '', 'content': '', 'action': ''})
    if 'category' in src:
        data['category'] = _clean_choice(src.get('category'), LESSON_CATEGORY_KEYS,
                                         '复盘分类不在可选范围里。')
    if 'title' in src:
        data['title'] = _clean_title(src.get('title'), '标题', NAME_MAX)
    if 'content' in src:
        data['content'] = _clean_text(src.get('content'), '复盘内容', LONG_MAX)
    if 'action' in src:
        data['action'] = _clean_text(src.get('action'), '下次怎么做', 1000)
    return data


@router.post('/pm/api/projects/{pid}/lessons')
async def pm_lesson_create(pid: int, request: Request) -> JSONResponse:
    body = await _body(request)
    user = _user(request)
    try:
        data = _lesson_fields(body)
        conn = _conn()
        try:
            _require_project(conn, user, pid)
            count = conn.execute(
                'SELECT COUNT(*) FROM pm_lessons WHERE project_id = ? AND user = ?',
                (pid, user)).fetchone()[0]
            if count >= LESSON_MAX:
                raise _Err('这个项目的复盘已经有 %d 条，先清理一些。' % LESSON_MAX, 409)
            now = storage.now_str()
            cur = conn.execute(
                'INSERT INTO pm_lessons(user, project_id, category, title, content, action, '
                'created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
                (user, pid, data['category'], data['title'], data['content'],
                 data['action'], now, now))
            row_id = cur.lastrowid
            _touch_project(conn, user, pid)
            conn.commit()
            row = _fetchone(conn, 'SELECT * FROM pm_lessons WHERE id = ? AND user = ?',
                            (row_id, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': _lesson_out(row)})


@router.patch('/pm/api/lessons/{rid}')
async def pm_lesson_update(rid: int, request: Request) -> JSONResponse:
    patch = _patch_of(await _body(request))
    if not patch:
        return _error('没有要改的内容。')
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _fetchone(conn, 'SELECT * FROM pm_lessons WHERE id = ? AND user = ?',
                            (rid, user))
            if not row:
                raise _Err('找不到这条复盘。', 404)
            current = _lesson_out(row)
            data = _lesson_fields(patch, current)
            now = storage.now_str()
            conn.execute(
                'UPDATE pm_lessons SET category = ?, title = ?, content = ?, action = ?, '
                'updated_at = ? WHERE id = ? AND user = ?',
                (data['category'], data['title'], data['content'], data['action'],
                 now, rid, user))
            _touch_project(conn, user, row['project_id'])
            conn.commit()
            row = _fetchone(conn, 'SELECT * FROM pm_lessons WHERE id = ? AND user = ?',
                            (rid, user))
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True, 'item': _lesson_out(row)})


@router.delete('/pm/api/lessons/{rid}')
def pm_lesson_delete(rid: int, request: Request) -> JSONResponse:
    user = _user(request)
    try:
        conn = _conn()
        try:
            row = _fetchone(conn, 'SELECT * FROM pm_lessons WHERE id = ? AND user = ?',
                            (rid, user))
            if not row:
                raise _Err('找不到这条复盘。', 404)
            conn.execute('DELETE FROM pm_lessons WHERE id = ? AND user = ?', (rid, user))
            _touch_project(conn, user, row['project_id'])
            conn.commit()
        finally:
            conn.close()
    except _Err as exc:
        return _error(exc.message, exc.code)
    except storage.StorageUnavailable as exc:
        return _error(str(exc), 503)
    return JSONResponse({'ok': True})
