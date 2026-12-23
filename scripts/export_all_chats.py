# -*- coding: utf-8 -*-
"""
把 Claude Code 和 Codex CLI 的会话合并导出成一条时间线
======================================================

默认读取：
    ~/.claude/projects/<本项目>/*.jsonl
    ~/.codex/sessions/**/rollout-*.jsonl

默认输出：
    downloads/chat-export/
        ├─ index.md                 # 全部会话按开始时间排序的总索引
        ├─ 对话合集.md               # 全部会话按时间线拼接
        ├─ claude/                  # Claude 会话（含 images/）
        └─ codex/                   # Codex 会话（含 images/）

用法：
    python scripts/export_all_chats.py
    python scripts/export_all_chats.py --with-tools --with-thinking
    python scripts/export_all_chats.py --out downloads/chat-export

单边导出仍可用：
    python scripts/export_claude_chats.py
    python scripts/export_codex_chats.py
"""
from __future__ import annotations

import argparse
import re
import shutil
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))

import export_claude_chats as claude_exporter      # noqa: E402
import export_codex_chats as codex_exporter        # noqa: E402

DEFAULT_OUT = BASE_DIR / 'downloads' / 'chat-export'
LOCAL_TZ = timezone(timedelta(hours=8))


def _display_time(raw: str, fallback: str) -> str:
    if raw:
        try:
            moment = datetime.fromisoformat(raw).astimezone(LOCAL_TZ)
            return moment.strftime('%Y-%m-%d %H:%M')
        except ValueError:
            pass
    return fallback


def _sort_key(session: dict) -> tuple:
    return (session.get('start_ts') or (session['start'] + 'T00:00:00+08:00'),
            session.get('source', ''), session['session_id'])


def _first_user_title(body: str) -> str:
    """取第一条用户消息当标题。"""
    match = re.search(r'^## 你(?: · [^\n]*)?\n\n(.+)$', body, re.M)
    if not match:
        return ''
    text = match.group(1).strip().split('\n', 1)[0]
    text = re.sub(r'[#*`<>\[\]!]', '', text).strip()
    if not text or text.startswith('聊天截图'):
        return ''
    return text[:28] + ('…' if len(text) > 28 else '')


def _session_title(session: dict) -> str:
    if session['source'] == 'Codex' and session.get('thread_name'):
        return session['thread_name']
    return (_first_user_title(session['body'])
            or session.get('thread_name') or '（未命名）')


def _combined_body(session: dict) -> str:
    # 合集文件和会话文件不在同一层目录，图片链接要补上子目录前缀。
    prefix = session['rel_dir'] + '/'
    return session['body'].replace('](images/', '](%s/images/' % session['rel_dir'])


def main() -> int:
    parser = argparse.ArgumentParser(description='合并导出 Claude 与 Codex 会话')
    parser.add_argument('--claude-src', default=str(claude_exporter.DEFAULT_SRC),
                        help='Claude 会话 jsonl 目录')
    parser.add_argument('--codex-src', default=str(codex_exporter.DEFAULT_SRC),
                        help='Codex sessions 根目录')
    parser.add_argument('--out', default=str(DEFAULT_OUT), help='导出目录')
    parser.add_argument('--with-tools', action='store_true', help='附带工具调用摘要')
    parser.add_argument('--with-thinking', action='store_true', help='附带思考过程')
    parser.add_argument('--keep-summaries', action='store_true',
                        help='保留系统生成的上下文压缩摘要')
    args = parser.parse_args()

    out_dir = Path(args.out).expanduser()
    claude_src = Path(args.claude_src).expanduser()
    codex_src = Path(args.codex_src).expanduser()

    have_claude = claude_src.is_dir() and any(claude_src.glob('*.jsonl'))
    have_codex = codex_src.is_dir() and any(codex_src.rglob('*.jsonl'))
    if not have_claude and not have_codex:
        print('Claude 和 Codex 都找不到会话文件。')
        return 1

    # 每次重建，避免上一次的残留会话文件混进来。
    for sub in ('claude', 'codex'):
        shutil.rmtree(out_dir / sub, ignore_errors=True)
    (out_dir / 'claude').mkdir(parents=True, exist_ok=True)
    (out_dir / 'codex').mkdir(parents=True, exist_ok=True)

    sessions = []

    if have_claude:
        for path in sorted(claude_src.glob('*.jsonl')):
            session = claude_exporter.export_session(
                path, out_dir / 'claude', args.with_tools,
                args.with_thinking, args.keep_summaries)
            if not session:
                continue
            session['source'] = 'Claude'
            session['rel_dir'] = 'claude'
            session['project'] = str(BASE_DIR)
            session['heading_title'] = _session_title(session)
            sessions.append(session)

    if have_codex:
        thread_names = codex_exporter._load_thread_names(codex_src)
        for path in sorted(codex_src.rglob('*.jsonl')):
            session = codex_exporter.export_session(
                path, out_dir / 'codex', thread_names, args.with_tools,
                args.with_thinking, args.keep_summaries)
            if not session:
                continue
            session['source'] = 'Codex'
            session['rel_dir'] = 'codex'
            session['project'] = session['cwd']
            session['heading_title'] = _session_title(session)
            sessions.append(session)

    sessions.sort(key=_sort_key)

    counts = {
        'Claude': sum(1 for s in sessions if s['source'] == 'Claude'),
        'Codex': sum(1 for s in sessions if s['source'] == 'Codex'),
    }
    total_user = sum(s['user_messages'] for s in sessions)
    total_assistant = sum(s['assistant_messages'] for s in sessions)
    total_images = sum(s['images'] for s in sessions)
    stamp = datetime.now(LOCAL_TZ).strftime('%Y-%m-%d %H:%M:%S')

    index_lines = [
        '# Claude + Codex 对话导出',
        '',
        '- 导出时间：%s' % stamp,
        '- Claude 会话：%d 个（`%s`）' % (counts['Claude'], claude_src),
        '- Codex 会话：%d 个（`%s`）' % (counts['Codex'], codex_src),
        '- 合计：%d 个会话；你 %d 条 / 助手 %d 条；图片 %d 张' % (
            len(sessions), total_user, total_assistant, total_images),
        '- 排序：按会话开始时间',
        '- 说明：默认只保留正文；工具调用、思考过程、系统注入上下文默认省略。',
        '',
        '| # | 开始时间 | 来源 | 项目 | 标题 | 你 | 助手 | 图片 | 文件 |',
        '|---|---|---|---|---|---|---|---|---|',
    ]
    for number, session in enumerate(sessions, start=1):
        index_lines.append('| %d | %s | %s | `%s` | %s | %d | %d | %d | [%s](%s/%s) |' % (
            number,
            _display_time(session.get('start_ts', ''), session['start']),
            session['source'],
            session['project'],
            session['heading_title'].replace('|', '\\|'),
            session['user_messages'],
            session['assistant_messages'],
            session['images'],
            session['path'].name,
            session['rel_dir'], session['path'].name))
    (out_dir / 'index.md').write_text('\n'.join(index_lines) + '\n',
                                      encoding='utf-8')

    combined = [
        '# Claude + Codex 对话合集', '',
        '导出时间：%s' % stamp,
        '排序：按会话开始时间', '',
    ]
    for number, session in enumerate(sessions, start=1):
        combined.append('---\n')
        combined.append('## %d · %s · %s · %s' % (
            number,
            _display_time(session.get('start_ts', ''), session['start']),
            session['source'],
            session['heading_title']))
        combined.append('')
        combined.append(_combined_body(session))
        combined.append('')
    (out_dir / '对话合集.md').write_text('\n'.join(combined),
                                        encoding='utf-8')

    print('导出目录：%s' % out_dir)
    print('Claude 会话：%d 个；Codex 会话：%d 个；合计：%d 个' % (
        counts['Claude'], counts['Codex'], len(sessions)))
    print('你 %d 条 / 助手 %d 条；图片 %d 张；时间线：%s ~ %s' % (
        total_user, total_assistant, total_images,
        sessions[0]['start'] if sessions else '-',
        sessions[-1]['end'] if sessions else '-'))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
