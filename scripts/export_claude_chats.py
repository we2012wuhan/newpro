# -*- coding: utf-8 -*-
"""
把本项目在 Claude Code 里的会话记录（.jsonl）导出成可读的 Markdown
====================================================================

默认读取：
    ~/.claude/projects/D--pythonproject-newpro/*.jsonl

默认输出：
    downloads/claude-chat-export/
        ├─ index.md                 # 会话索引
        ├─ Claude对话合集.md         # 所有会话拼在一起
        ├─ <日期范围>_<会话id>.md    # 每个会话一份
        └─ images/<会话id>/...       # 聊天里粘贴的截图

默认只导出「你」和「Claude」的正文；工具调用、思考过程、
系统自动生成的上下文压缩摘要默认不写入，可用参数打开。

用法：
    python scripts/export_claude_chats.py                    # 默认导出
    python scripts/export_claude_chats.py --with-tools       # 附带工具调用
    python scripts/export_claude_chats.py --with-thinking    # 附带思考过程
    python scripts/export_claude_chats.py --keep-summaries   # 保留压缩摘要
    python scripts/export_claude_chats.py --src <目录> --out <目录>
"""
from __future__ import annotations

import argparse
import base64
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
# Claude Code 用「把路径里的 : 和分隔符换成 -」的方式给项目起目录名。
DEFAULT_PROJECT = str(BASE_DIR).replace(':', '-').replace('\\', '-').replace('/', '-')
DEFAULT_SRC = Path.home() / '.claude' / 'projects' / DEFAULT_PROJECT
DEFAULT_OUT = BASE_DIR / 'downloads' / 'claude-chat-export'

SUMMARY_PREFIX = ('This session is being continued from a previous conversation '
                  'that ran out of context.')
IMG_PLACEHOLDER_RE = re.compile(r'^\[Image: original \d+x\d+')
REMINDER_RE = re.compile(r'<system-reminder>.*?</system-reminder>', re.S)
LOCAL_TZ = timezone(timedelta(hours=8))          # 北京时间，避免依赖 tzdata

IMAGE_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
}


def _local_time(raw: str) -> datetime | None:
    if not raw:
        return None
    try:
        moment = datetime.fromisoformat(raw.replace('Z', '+00:00'))
    except ValueError:
        return None
    return moment.astimezone(LOCAL_TZ)


def _clean_text(text: str) -> str:
    text = REMINDER_RE.sub('', text or '')
    return text.strip()


def _user_parts(message: dict):
    """返回 (正文列表, 图片列表[(media_type, base64)])。"""
    content = message.get('content')
    texts, images = [], []
    if isinstance(content, str):
        texts.append(content)
    elif isinstance(content, list):
        for block in content:
            if not isinstance(block, dict):
                continue
            kind = block.get('type')
            if kind == 'text':
                texts.append(block.get('text') or '')
            elif kind == 'image':
                source = block.get('source') or {}
                if source.get('type') == 'base64' and source.get('data'):
                    images.append((source.get('media_type') or 'image/png',
                                   source['data']))
    cleaned = []
    for text in texts:
        text = _clean_text(text)
        if not text or IMG_PLACEHOLDER_RE.match(text):
            continue
        cleaned.append(text)
    return cleaned, images


def _assistant_parts(message: dict, with_thinking: bool):
    """返回按原始顺序排列的 Markdown 片段。"""
    content = message.get('content')
    parts = []
    if isinstance(content, str):
        text = _clean_text(content)
        if text:
            parts.append(text)
        return parts
    if not isinstance(content, list):
        return parts
    for block in content:
        if not isinstance(block, dict):
            continue
        kind = block.get('type')
        if kind == 'text':
            text = _clean_text(block.get('text') or '')
            if text:
                parts.append(text)
        elif kind == 'thinking' and with_thinking:
            thought = (block.get('thinking') or '').strip()
            if thought:
                parts.append('<details><summary>思考过程</summary>\n\n%s\n\n</details>'
                             % thought)
        elif kind == 'tool_use':
            name = block.get('name') or 'tool'
            detail = _tool_detail(block.get('input'))
            parts.append('> 🔧 **%s** `%s`' % (name, detail))
    return parts


def _tool_detail(payload) -> str:
    if isinstance(payload, dict):
        for key in ('command', 'file_path', 'description', 'pattern', 'prompt'):
            if payload.get(key):
                detail = str(payload[key])
                break
        else:
            detail = json.dumps(payload, ensure_ascii=False)
    else:
        detail = str(payload)
    detail = ' '.join(detail.split()).replace('`', "'")
    if len(detail) > 160:
        detail = detail[:157] + '...'
    return detail


def _save_image(img_dir: Path, index: int, media_type: str, data: str) -> str:
    ext = IMAGE_EXT.get(media_type, 'png')
    img_dir.mkdir(parents=True, exist_ok=True)
    target = img_dir / ('%02d.%s' % (index, ext))
    try:
        target.write_bytes(base64.b64decode(data))
    except (ValueError, TypeError):
        return ''
    return target.relative_to(img_dir.parent.parent).as_posix()


def _role_heading(role: str, moment: datetime | None) -> str:
    stamp = moment.strftime('%Y-%m-%d %H:%M:%S') if moment else ''
    return '## %s%s' % (role, ' · ' + stamp if stamp else '')


def export_session(path: Path, out_dir: Path, with_tools: bool,
                   with_thinking: bool, keep_summaries: bool) -> dict:
    session_id = path.stem
    events = []                  # [(role, heading, body)]
    images = []                  # [(media_type, base64)]
    skipped_summaries = 0
    prompts = 0
    first_ts = last_ts = None

    with path.open(encoding='utf-8') as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
            except ValueError:
                continue
            kind = record.get('type')
            if kind not in ('user', 'assistant'):
                continue
            message = record.get('message')
            if not isinstance(message, dict):
                continue
            moment = _local_time(record.get('timestamp') or '')
            if moment:
                first_ts = first_ts or moment
                last_ts = moment

            if kind == 'user':
                if message.get('role') not in (None, 'user'):
                    continue
                texts, images_here = _user_parts(message)
                if not texts and not images_here:
                    continue
                if not keep_summaries and texts and texts[0].startswith(SUMMARY_PREFIX):
                    skipped_summaries += 1
                    continue
                prompts += 1
                body_parts = []
                for text in texts:
                    if text.startswith(SUMMARY_PREFIX):
                        text = ('<details><summary>上下文压缩摘要（系统生成）</summary>'
                                '\n\n%s\n\n</details>' % text)
                    body_parts.append(text)
                for media_type, data in images_here:
                    images.append((media_type, data))
                    body_parts.append('![聊天截图](@@IMG_%d@@)' % len(images))
                events.append(('你', _role_heading('你', moment),
                               '\n\n'.join(body_parts)))
            else:
                parts = _assistant_parts(message, with_thinking)
                if not with_tools:
                    parts = [part for part in parts
                             if not part.startswith('> 🔧 **')]
                if not parts:
                    continue
                events.append(('Claude', _role_heading('Claude', moment),
                               '\n\n'.join(parts)))

    # 图片按出现顺序落盘，并把占位符替换成真实相对路径。
    img_dir = out_dir / 'images' / session_id
    saved = {}
    for index, (media_type, data) in enumerate(images, start=1):
        rel = _save_image(img_dir, index, media_type, data)
        saved[index] = rel

    def replace_markers(text: str) -> str:
        for index, rel in saved.items():
            marker = '@@IMG_%d@@' % index
            if rel:
                text = text.replace(marker, rel)
        return re.sub(r'!\[聊天截图\]\(@@IMG_\d+@@\)', '![聊天截图](图片缺失)', text)

    body = '\n\n'.join('%s\n\n%s' % (heading, replace_markers(content))
                       for _, heading, content in events)

    start_text = first_ts.strftime('%Y-%m-%d') if first_ts else '未知日期'
    end_text = last_ts.strftime('%Y-%m-%d') if last_ts else '未知日期'
    title = 'Claude Code 对话 · %s ~ %s' % (start_text, end_text)
    header = [
        '# %s' % title,
        '',
        '- 会话文件：`%s`' % path.name,
        '- 时间范围：%s ~ %s' % (start_text, end_text),
        '- 消息数：你 %d 条 / Claude %d 条' % (
            sum(1 for role, _, _ in events if role == '你'),
            sum(1 for role, _, _ in events if role == 'Claude')),
        '- 图片：%d 张' % len(images),
    ]
    if skipped_summaries and not keep_summaries:
        header.append('- 已省略系统上下文压缩摘要 %d 条' % skipped_summaries)
    header.append('')
    content = '\n'.join(header) + '\n' + body + '\n'

    name = '%s_%s_%s.md' % (start_text, end_text, session_id[:8])
    target = out_dir / name
    target.write_text(content, encoding='utf-8')

    return {
        'session_id': session_id,
        'path': target,
        'title': title,
        'start': start_text,
        'end': end_text,
        'start_ts': first_ts.isoformat() if first_ts else '',
        'end_ts': last_ts.isoformat() if last_ts else '',
        'user_messages': sum(1 for role, _, _ in events if role == '你'),
        'assistant_messages': sum(1 for role, _, _ in events if role == 'Claude'),
        'prompts': prompts,
        'images': len(images),
        'skipped_summaries': skipped_summaries,
        'body': body,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description='导出 Claude Code 会话记录')
    parser.add_argument('--src', default=str(DEFAULT_SRC), help='会话 jsonl 所在目录')
    parser.add_argument('--out', default=str(DEFAULT_OUT), help='导出目录')
    parser.add_argument('--with-tools', action='store_true', help='附带工具调用摘要')
    parser.add_argument('--with-thinking', action='store_true', help='附带思考过程')
    parser.add_argument('--keep-summaries', action='store_true',
                        help='保留系统生成的上下文压缩摘要')
    args = parser.parse_args()

    src = Path(args.src).expanduser()
    out_dir = Path(args.out).expanduser()
    if not src.is_dir():
        print('找不到会话目录：%s' % src)
        return 1
    files = sorted(src.glob('*.jsonl'))
    if not files:
        print('目录里没有 .jsonl 会话文件：%s' % src)
        return 1

    out_dir.mkdir(parents=True, exist_ok=True)
    sessions = [export_session(path, out_dir, args.with_tools,
                               args.with_thinking, args.keep_summaries)
                for path in files]
    sessions.sort(key=lambda item: (item['start'], item['session_id']))

    stamp = datetime.now(LOCAL_TZ).strftime('%Y-%m-%d %H:%M:%S')
    index_lines = [
        '# Claude Code 对话导出',
        '',
        '- 导出时间：%s' % stamp,
        '- 来源目录：`%s`' % src,
        '- 会话数：%d' % len(sessions),
        '- 说明：默认只保留你和 Claude 的正文；工具调用、思考过程、'
        '系统压缩摘要默认省略。',
        '',
        '| # | 时间范围 | 你 | Claude | 图片 | 文件 |',
        '|---|---|---|---|---|---|',
    ]
    for number, session in enumerate(sessions, start=1):
        index_lines.append('| %d | %s ~ %s | %d | %d | %d | [%s](%s) |' % (
            number, session['start'], session['end'],
            session['user_messages'], session['assistant_messages'],
            session['images'], session['title'], session['path'].name))
    (out_dir / 'index.md').write_text('\n'.join(index_lines) + '\n',
                                      encoding='utf-8')

    combined = ['# Claude Code 对话合集', '',
                '导出时间：%s' % stamp, '']
    for number, session in enumerate(sessions, start=1):
        combined.append('---\n')
        combined.append('## 会话 %d · %s ~ %s' % (
            number, session['start'], session['end']))
        combined.append('')
        combined.append(session['body'])
        combined.append('')
    (out_dir / 'Claude对话合集.md').write_text('\n'.join(combined),
                                               encoding='utf-8')

    total_images = sum(session['images'] for session in sessions)
    print('导出目录：%s' % out_dir)
    print('会话：%d 个；图片：%d 张' % (len(sessions), total_images))
    for session in sessions:
        print('  - %s（你 %d / Claude %d，图片 %d）→ %s' % (
            session['title'], session['user_messages'],
            session['assistant_messages'], session['images'],
            session['path'].name))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
