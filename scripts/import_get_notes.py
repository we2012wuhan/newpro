# -*- coding: utf-8 -*-
"""
把「得到」每日笔记导出的 md 目录导入本项目的每日记录（/notes）
================================================================

导出目录里是一天一个 md（或同一天多个 md），正文用空行分段、用 1./2. 编号。
导入规则：
  * 日期优先取文件名（8 位 YYYYMMDD，或 4 位 MMDD 补 2026 年）；
    文件名认不出来时退回笔记里的 created_at；只有 3月18日笔记 按标题特判。
  * 正文按“空行段落 + 编号行”拆成独立条目，和 App 里一条条记录一致。
  * 图片按用户要求【不导入】：图片行会从正文里去掉，不复制文件、不写图片表。
  * 同一天多个文件按 created_at（其次文件名）排序，条目顺序保持原文从上到下。
  * 每条记录的 created_at 用当天 08:00 起算的秒级时间倒排，
    这样 /notes 页面按 created_at DESC 展示时，原文第 1 条仍然在最上面。
  * 重复执行安全：同一天里内容完全相同的记录已经存在就跳过。

用法：
    python scripts/import_get_notes.py                  # 只预览，不写库
    python scripts/import_get_notes.py --apply          # 备份后真正写入
    python scripts/import_get_notes.py --src <目录>     # 指定导出目录
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, time as dtime, timedelta
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))
from app import storage  # noqa: E402

DEFAULT_SRC = BASE_DIR / 'downloads' / '每日笔记-EJ9NOMXn'
SKIP_FILES = {'index.md'}                 # 导出目录的索引页，不是笔记
IMAGE_LINE_RE = re.compile(r'!\[[^\]]*\]\(\s*images/[^)\s]*')
NUMBER_LINE_RE = re.compile(r'^\s*\d+[.、]?\s')
NAME8_RE = re.compile(r'^(\d{8})(?!\d)')
NAME4_RE = re.compile(r'^(\d{4})')
CREATED_RE = re.compile(r'^created_at:\s*"([^"]+)"', re.M)
TAGS_RE = re.compile(r'^tags:\s*(\[.*?\])\s*$', re.M)
TITLE_RE = re.compile(r'^title:\s*"([^"]*)"', re.M)
HEADING_RE = re.compile(r'^\s{0,3}#{1,6}\s+')
BLANK_CHARS = {'\xa0', '　'}


def _split_note(text: str):
    """拆出 frontmatter 和正文；顺便去掉 BOM。"""
    if text.startswith('﻿'):
        text = text[1:]
    if text.startswith('---'):
        parts = text.split('---', 2)
        if len(parts) == 3:
            return parts[1], parts[2]
    return '', text


def _parse_created(front: str) -> datetime | None:
    match = CREATED_RE.search(front)
    if not match:
        return None
    try:
        return datetime.fromisoformat(match.group(1))
    except ValueError:
        return None


def _parse_tags(front: str) -> list:
    match = TAGS_RE.search(front)
    if not match:
        return []
    try:
        values = json.loads(match.group(1))
    except ValueError:
        return []
    if not isinstance(values, list):
        return []
    return [str(item).strip() for item in values if str(item).strip()]


def _note_title(front: str, fallback: str) -> str:
    match = TITLE_RE.search(front)
    return match.group(1) if match else fallback


def _note_date(name: str, front: str, created: datetime | None):
    """文件名 → 日期。返回 (date, 依据说明)。"""
    title = _note_title(front, name)
    # 只有这一篇标题里写了日期，文件名没有。
    if name.startswith('3月18日') or title.startswith('3月18日'):
        return date(2026, 3, 18), '标题 3月18日'

    match = NAME8_RE.match(name)
    if match:
        raw = match.group(1)
        year, month, day = int(raw[:4]), int(raw[4:6]), int(raw[6:])
        if 1970 <= year <= 2100:
            try:
                return date(year, month, day), '文件名 8 位'
            except ValueError:
                pass

    match = NAME4_RE.match(name)
    if match:
        raw = match.group(1)
        month, day = int(raw[:2]), int(raw[2:])
        try:
            return date(2026, month, day), '文件名 4 位（补 2026）'
        except ValueError:
            pass

    if created is not None:
        return created.date(), '笔记创建时间'
    return None, '无法识别'


def _clean_text(lines) -> str:
    out = []
    for raw in lines:
        line = raw.replace('&nbsp;', '')
        for char in BLANK_CHARS:
            line = line.replace(char, ' ')
        line = line.rstrip()
        line = HEADING_RE.sub('', line)      # App 不渲染 markdown 标题，去掉 # 更干净
        out.append(line)
    return '\n'.join(out).strip()


def _parse_entries(text: str):
    """正文 → 条目列表；图片行直接丢弃。"""
    _, body = _split_note(text)
    blocks, current = [], []
    for raw in body.splitlines():
        plain = raw.replace('&nbsp;', '').strip()
        for char in BLANK_CHARS:
            plain = plain.replace(char, '')
        if not plain:
            if current:
                blocks.append(current)
                current = []
            continue
        current.append(raw)
    if current:
        blocks.append(current)

    entries = []
    for block in blocks:
        lines = [line for line in block if not IMAGE_LINE_RE.search(line)]
        # 去掉笔记标题（单个 #）和“创建时间”那一行；三级标题等正文保留。
        lines = [line for line in lines
                 if not re.match(r'^#\s', line.lstrip())
                 and not line.lstrip().startswith('> 创建时间')]
        if not lines:
            continue
        items, current = [], []
        for line in lines:
            if NUMBER_LINE_RE.match(line):
                if current:
                    items.append(current)
                current = [line]
            else:
                current.append(line)
        if current:
            items.append(current)
        for item in items:
            content = _clean_text(item)
            if content:
                entries.append(content)
    return entries


def _load_records(src: Path):
    records, skipped, image_lines = [], [], 0
    for path in sorted(src.glob('*.md')):
        if path.name in SKIP_FILES:
            continue
        text = path.read_text(encoding='utf-8')
        front, body = _split_note(text)
        created = _parse_created(front)
        day, reason = _note_date(path.name, front, created)
        image_lines += len(IMAGE_LINE_RE.findall(body))
        if day is None:
            skipped.append((path.name, '日期无法识别'))
            continue
        entries = _parse_entries(text)
        if not entries:
            skipped.append((path.name, '没有正文（可能只有图片）'))
            continue
        records.append({
            'name': path.name,
            'day': day,
            'reason': reason,
            'created': created,
            'entries': entries,
            'tags': _parse_tags(front),
        })
    return records, skipped, image_lines


def _build_plan(records, user: str):
    """把同一批记录按日期归组并排好展示顺序。"""
    by_day = defaultdict(list)
    for record in records:
        by_day[record['day']].append(record)

    conn = storage.connect()
    try:
        existing = Counter(
            (row['day'], row['content'])
            for row in conn.execute(
                'SELECT day, content FROM daily_notes WHERE user = ?', (user,)))
    finally:
        conn.close()

    plan, duplicates = [], Counter()
    day_stats = {}
    for day in sorted(by_day):
        ordered = sorted(
            by_day[day],
            key=lambda item: (item['created'] or datetime.min, item['name']))
        sequence = []
        for record in ordered:
            for index, content in enumerate(record['entries']):
                tags = record['tags'] if index == 0 else []
                sequence.append((content, tags, record['name']))
        total = len(sequence)
        day_stats[day] = {
            'entries': total,
            'files': [item['name'] for item in ordered],
        }
        for index, (content, tags, source) in enumerate(sequence):
            # 条目顺序保持原文从上到下：第 1 条拿到最新时间，页面倒序展示时才在最上面。
            stamp = datetime.combine(day, dtime(8, 0, 0)) + timedelta(
                seconds=total - 1 - index)
            key = (day.isoformat(), content)
            duplicates[key] += 1
            if duplicates[key] <= existing[key]:
                continue
            plan.append({
                'day': day.isoformat(),
                'content': content,
                'tags': tags,
                'created_at': stamp.strftime('%Y-%m-%d %H:%M:%S'),
                'source': source,
            })
    return plan, day_stats


def _backup_db() -> Path:
    """用 sqlite 在线备份 API，服务开着也能拿到一致的快照。"""
    db = storage.db_path()
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    target = db.with_name(db.name + '.import-backup-' + stamp)
    src = sqlite3.connect(str(db))
    try:
        dst = sqlite3.connect(str(target))
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()
    return target


def _apply(plan, user: str) -> int:
    if not plan:
        return 0
    rows = []
    for item in plan:
        _, tags_blob, tags_text = storage._daily_tags_parts(item['tags'])
        rows.append((
            user, item['day'], item['content'], tags_blob, tags_text,
            item['created_at'], item['created_at']))
    conn = storage.connect()
    try:
        conn.executemany(
            'INSERT INTO daily_notes(user, day, content, tags, tags_text, '
            'created_at, updated_at) VALUES (?,?,?,?,?,?,?)', rows)
        conn.commit()
    finally:
        conn.close()
    return len(rows)


def _preview(plan, day_stats, records, skipped, image_lines, src: Path, user: str):
    print('导出目录：%s' % src)
    print('写入账号：%s' % user)
    print('笔记文件：%d 个；可导入记录：%d 条（%d 天）；已存在而跳过：%d 条'
          % (len(records), sum(s['entries'] for s in day_stats.values()),
             len(day_stats),
             sum(s['entries'] for s in day_stats.values()) - len(plan)))
    print('图片：按你的要求忽略，共跳过 %d 处图片引用。' % image_lines)
    if skipped:
        print('跳过文件：')
        for name, reason in skipped:
            print('  - %s（%s）' % (name, reason))

    reasons = Counter(record['reason'] for record in records)
    print('日期识别方式：' + '；'.join('%s %d 个' % (k, v) for k, v in reasons.items()))
    special = [record for record in records
               if record['reason'] not in ('文件名 8 位', '文件名 4 位（补 2026）')]
    if special:
        print('特殊日期对应：')
        for record in special:
            print('  - %s → %s（%s）' % (record['name'], record['day'], record['reason']))

    multi = {day: stat for day, stat in day_stats.items() if len(stat['files']) > 1}
    if multi:
        print('同一天多个文件（会合并到同一天）：')
        for day in sorted(multi):
            print('  - %s：%s' % (day, '、'.join(multi[day]['files'])))

    print('条数最多的 5 天：')
    for day, count in sorted(((d.isoformat(), s['entries']) for d, s in day_stats.items()),
                             key=lambda item: item[1], reverse=True)[:5]:
        print('  - %s：%d 条' % (day, count))

    samples = [date(2026, 3, 7), date(2026, 3, 24), date(2026, 5, 7), date(2026, 3, 18)]
    print('抽样预览：')
    for day in samples:
        items = [item for item in plan if item['day'] == day.isoformat()]
        print('  [%s] 共 %d 条' % (day, len(items)))
        for item in items[:3]:
            snippet = item['content'].replace('\n', ' ')[:60]
            print('    · %s' % snippet)


def main() -> int:
    parser = argparse.ArgumentParser(description='把得到每日笔记导入 /notes')
    parser.add_argument('--src', default=str(DEFAULT_SRC), help='导出目录')
    parser.add_argument('--apply', action='store_true', help='真正写库（默认只预览）')
    parser.add_argument('--user', default='', help='写入哪个账号（默认读 data/auth.json）')
    args = parser.parse_args()

    src = Path(args.src).expanduser()
    if not src.is_dir():
        print('找不到导出目录：%s' % src)
        return 1

    if args.user.strip():
        username = args.user.strip()
    else:
        try:
            username = json.loads((BASE_DIR / 'data' / 'auth.json').read_text(
                encoding='utf-8')).get('username') or 'admin'
        except (OSError, ValueError):
            username = 'admin'

    records, skipped, image_lines = _load_records(src)
    plan, day_stats = _build_plan(records, username)
    _preview(plan, day_stats, records, skipped, image_lines, src, username)

    if not args.apply:
        print('\n这是预览模式，没有写库。确认后加 --apply 执行。')
        return 0

    if not plan:
        print('\n没有需要新增的记录。')
        return 0

    backup = _backup_db()
    print('\n已备份数据库：%s' % backup)
    inserted = _apply(plan, username)
    print('导入完成：新增 %d 条，跳过已存在 %d 条。'
          % (inserted, sum(s['entries'] for s in day_stats.values()) - inserted))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
