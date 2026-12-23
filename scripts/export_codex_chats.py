# -*- coding: utf-8 -*-
"""
把 Codex CLI 的会话记录（rollout-*.jsonl）导出成可读的 Markdown
================================================================

默认读取：
    ~/.codex/sessions/**/rollout-*.jsonl

默认输出：
    downloads/codex-chat-export/
        ├─ index.md                 # 会话索引（按项目分组）
        ├─ Codex对话合集.md          # 所有会话拼在一起
        ├─ <开始日期>_<结束日期>_<会话id>.md
        └─ images/<会话id>/...       # 聊天里粘贴的截图

默认只导出「你」和 Codex 的正文；工具调用、思考过程、
系统上下文（environment_context / AGENTS.md）默认不写入，可用参数打开。

用法：
    python scripts/export_codex_chats.py                      # 默认导出全部项目
    python scripts/export_codex_chats.py --cwd D:\\pythonproject\\newpro
    python scripts/export_codex_chats.py --with-tools         # 附带工具调用
    python scripts/export_codex_chats.py --with-thinking      # 附带思考过程
    python scripts/export_codex_chats.py --keep-summaries     # 保留压缩摘要
    python scripts/export_codex_chats.py --src <目录> --out <目录>
"""
from __future__ import annotations

import argparse
import base64
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_SRC = Path.home() / '.codex' / 'sessions'
DEFAULT_OUT = BASE_DIR / 'downloads' / 'codex-chat-export'

LOCAL_TZ = timezone(timedelta(hours=8))          # 北京时间，避免依赖 tzdata
IDE_MARKER = "## User's Current IDE Context"
SUMMARY_PREFIX = 'Another language model started'

# Codex 自动注入的上下文消息，不算用户提问。
AUTO_PREFIXES = (
    '<environment_context>',
    '<user_instructions>',
    '<turn_aborted>',
    '<model_switch>',
    '<multi_agent_mode>',
    '<skills_instructions>',
    '<permissions instructions>',
    '<collaboration_mode>',
    '<personality>',
    '# AGENTS.md instructions',
    '# Instructions',
)

IMAGE_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
}
DATA_URI_RE = re.compile(r'^data:(image/[\w.+-]+);base64,(.+)$', re.S)


def _local_time(raw: str) -> datetime | None:
    if not raw:
        return None
    try:
        moment = datetime.fromisoformat(raw.replace('Z', '+00:00'))
    except ValueError:
        return None
    return moment.astimezone(LOCAL_TZ)


def _clean_user_text(text: str) -> str:
    text = (text or '').strip()
    # IDE 打开的文件上下文是追加在用户原话后面的，截掉。
    if IDE_MARKER in text:
        text = text.split(IDE_MARKER, 1)[0].strip()
    # 兼容旧版 "## My request for Codex:" 包装。
    if text.startswith('## My request for Codex:'):
        text = text[len('## My request for Codex:'):].strip()
    return text


def _is_auto_context(text: str) -> bool:
    return any(text.startswith(prefix) for prefix in AUTO_PREFIXES)


def _text_blocks(content, kinds=('input_text', 'output_text', 'text')):
    texts = []
    for block in content or []:
        if not isinstance(block, dict):
            continue
        if block.get('type') in kinds:
            texts.append(block.get('text') or '')
    return texts


def _tool_detail(payload: dict) -> str:
    raw = payload.get('arguments')
    if raw is None:
        raw = payload.get('input')
    if raw is None:
        raw = payload.get('query') or ''

    data = None
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
        except ValueError:
            data = None

    if isinstance(data, dict):
        for key in ('command', 'cmd', 'description', 'file_path', 'path',
                    'pattern', 'query', 'prompt', 'target'):
            if data.get(key):
                detail = str(data[key])
                break
        else:
            detail = json.dumps(data, ensure_ascii=False)
    else:
        detail = str(raw)

    detail = ' '.join(detail.split()).replace('`', "'")
    if len(detail) > 160:
        detail = detail[:157] + '...'
    return detail


def _reasoning_text(payload: dict) -> str:
    parts = []
    for item in payload.get('summary') or []:
        if isinstance(item, dict) and item.get('text'):
            parts.append(item['text'])
    for item in payload.get('content') or []:
        if isinstance(item, dict) and item.get('text'):
            parts.append(item['text'])
    return '\n\n'.join(parts).strip()


def _save_image(img_dir: Path, index: int, data_uri: str) -> str:
    match = DATA_URI_RE.match(data_uri or '')
    if not match:
        return ''
    media_type, data = match.group(1), match.group(2)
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


UUID_TAIL_RE = re.compile(
    r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.I)


def _session_id(path: Path, meta: dict) -> str:
    # 续聊会另起一个 rollout 文件，但 session_meta 里的 id 指回原线程；
    # 文件名末尾的 id 才是这份文件自己的，用它保证不重名。
    match = UUID_TAIL_RE.search(path.stem)
    if match:
        return match.group(0)
    if meta.get('session_id'):
        return str(meta['session_id'])
    return path.stem


def _load_thread_names(src: Path) -> dict[str, str]:
    """~/.codex/session_index.jsonl 里有会话标题（thread_name）。"""
    names = {}
    for candidate in (src.parent / 'session_index.jsonl',
                      src / 'session_index.jsonl'):
        if not candidate.is_file():
            continue
        with candidate.open(encoding='utf-8') as handle:
            for line in handle:
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                if record.get('id') and record.get('thread_name'):
                    names[str(record['id'])] = str(record['thread_name'])
        break
    return names


def export_session(path: Path, out_dir: Path, thread_names: dict,
                   with_tools: bool, with_thinking: bool,
                   keep_summaries: bool) -> dict | None:
    events = []                  # [(role, heading, body)]
    images = []                  # [data_uri]
    skipped_summaries = 0
    first_ts = last_ts = None
    meta = {}
    model = ''
    source = ''
    previous_user_text = None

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
            payload = record.get('payload')
            if not isinstance(payload, dict):
                continue

            moment = _local_time(record.get('timestamp') or '')
            if moment:
                first_ts = first_ts or moment
                last_ts = moment

            if kind == 'session_meta':
                meta = payload
                source = payload.get('source') or payload.get('originator') or ''
                continue
            if kind == 'turn_context':
                model = model or payload.get('model') or ''
                continue
            if kind == 'event_msg':
                if payload.get('type') == 'thread_settings_applied':
                    settings = payload.get('thread_settings') or {}
                    model = model or settings.get('model') or ''
                continue
            if kind == 'compacted':
                if keep_summaries and payload.get('message'):
                    events.append((
                        '摘要',
                        _role_heading('上下文压缩摘要（系统生成）', moment),
                        payload['message']))
                else:
                    skipped_summaries += 1
                continue
            if kind != 'response_item':
                continue

            item_type = payload.get('type')
            if item_type == 'message':
                role = payload.get('role')
                if role == 'user':
                    texts = _text_blocks(payload.get('content'), ('input_text', 'text'))
                    body_parts = []
                    for text in texts:
                        text = _clean_user_text(text)
                        if not text or _is_auto_context(text):
                            continue
                        body_parts.append(text)
                    if not body_parts:
                        continue
                    joined = '\n\n'.join(body_parts)
                    if joined.startswith(SUMMARY_PREFIX):
                        skipped_summaries += 1
                        continue
                    # 重试/恢复时偶发连续重复的同一条提问。
                    if joined == previous_user_text:
                        continue
                    previous_user_text = joined
                    for block in payload.get('content') or []:
                        if isinstance(block, dict) and block.get('type') == 'input_image':
                            images.append(block.get('image_url') or '')
                            body_parts.append('![聊天截图](@@IMG_%d@@)' % len(images))
                    events.append(('你', _role_heading('你', moment),
                                   '\n\n'.join(body_parts)))
                elif role == 'assistant':
                    parts = [text.strip() for text in
                             _text_blocks(payload.get('content'), ('output_text', 'text'))
                             if text.strip()]
                    if parts:
                        events.append(('Codex', _role_heading('Codex', moment),
                                       '\n\n'.join(parts)))
                # developer 消息是系统注入的，忽略。
            elif item_type == 'reasoning':
                if with_thinking:
                    thought = _reasoning_text(payload)
                    if thought:
                        events.append(('Codex', _role_heading('Codex', moment),
                                       '<details><summary>思考过程</summary>\n\n%s\n\n'
                                       '</details>' % thought))
            elif item_type in ('function_call', 'custom_tool_call',
                               'web_search_call', 'tool_search_call'):
                if not with_tools:
                    continue
                name = payload.get('name') or item_type
                detail = _tool_detail(payload)
                events.append(('Codex', _role_heading('Codex', moment),
                               '> 🔧 **%s** `%s`' % (name, detail)))

    if not events:
        return None

    session_id = _session_id(path, meta)
    cwd = meta.get('cwd') or '（未知项目）'
    thread_name = (thread_names.get(str(meta.get('session_id') or ''))
                   or thread_names.get(session_id) or '')

    img_dir = out_dir / 'images' / session_id
    saved = {}
    for index, data_uri in enumerate(images, start=1):
        rel = _save_image(img_dir, index, data_uri)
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
    title = 'Codex 对话 · %s ~ %s' % (start_text, end_text)
    user_messages = sum(1 for role, _, _ in events if role == '你')
    assistant_messages = sum(1 for role, _, _ in events if role == 'Codex')

    header = [
        '# %s' % title,
        '',
        '- 项目：`%s`' % cwd,
        '- 会话文件：`%s`' % path.name,
        '- 时间范围：%s ~ %s' % (start_text, end_text),
        '- 消息数：你 %d 条 / Codex %d 条' % (user_messages, assistant_messages),
        '- 图片：%d 张' % len(images),
    ]
    if thread_name:
        header.insert(2, '- 标题：%s' % thread_name)
    if model:
        header.append('- 模型：%s' % model)
    if source:
        header.append('- 来源：%s' % source)
    if skipped_summaries and not keep_summaries:
        header.append('- 已省略系统上下文压缩摘要 %d 条' % skipped_summaries)
    header.append('')
    content = '\n'.join(header) + '\n' + body + '\n'

    # Codex 的会话 id 是 UUIDv7，同一天连续开的会话前几位会重复，
    # 所以文件名用完整 id，避免互相覆盖。
    name = '%s_%s_%s.md' % (start_text, end_text, session_id)
    target = out_dir / name
    target.write_text(content, encoding='utf-8')

    return {
        'session_id': session_id,
        'thread_id': str(meta.get('session_id') or ''),
        'thread_name': thread_name,
        'path': target,
        'title': title,
        'cwd': cwd,
        'model': model,
        'start': start_text,
        'end': end_text,
        'start_ts': first_ts.isoformat() if first_ts else '',
        'end_ts': last_ts.isoformat() if last_ts else '',
        'user_messages': user_messages,
        'assistant_messages': assistant_messages,
        'images': len(images),
        'skipped_summaries': skipped_summaries,
        'body': body,
    }


def _session_label(session: dict) -> str:
    return '%s ~ %s（%s）' % (session['start'], session['end'],
                              session['session_id'][:8])


def main() -> int:
    parser = argparse.ArgumentParser(description='导出 Codex CLI 会话记录')
    parser.add_argument('--src', default=str(DEFAULT_SRC), help='rollout jsonl 根目录')
    parser.add_argument('--out', default=str(DEFAULT_OUT), help='导出目录')
    parser.add_argument('--cwd', default='', help='只导出指定项目目录（完整路径）')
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
    files = sorted(src.rglob('*.jsonl'))
    if not files:
        print('目录里没有 .jsonl 会话文件：%s' % src)
        return 1

    out_dir.mkdir(parents=True, exist_ok=True)
    thread_names = _load_thread_names(src)
    sessions = []
    wanted_cwd = args.cwd.replace('/', '\\').rstrip('\\').lower()
    for path in files:
        session = export_session(path, out_dir, thread_names, args.with_tools,
                                 args.with_thinking, args.keep_summaries)
        if not session:
            continue
        if wanted_cwd and session['cwd'].replace('/', '\\').rstrip('\\').lower() != wanted_cwd:
            continue
        sessions.append(session)

    if not sessions:
        print('没有可导出的会话。')
        return 1

    sessions.sort(key=lambda item: (item['cwd'].lower(), item['start'],
                                    item['session_id']))

    grouped: dict[str, list[dict]] = {}
    for session in sessions:
        grouped.setdefault(session['cwd'], []).append(session)

    stamp = datetime.now(LOCAL_TZ).strftime('%Y-%m-%d %H:%M:%S')
    index_lines = [
        '# Codex 对话导出',
        '',
        '- 导出时间：%s' % stamp,
        '- 来源目录：`%s`' % src,
        '- 会话数：%d' % len(sessions),
        '- 项目数：%d' % len(grouped),
        '- 说明：默认只保留你和 Codex 的正文；工具调用、思考过程、'
        '系统注入上下文默认省略。',
        '',
    ]
    for cwd, items in grouped.items():
        index_lines.append('## %s' % cwd)
        index_lines.append('')
        index_lines.append('| 标题 | 时间范围 | 你 | Codex | 图片 | 文件 |')
        index_lines.append('|---|---|---|---|---|---|')
        for session in items:
            index_lines.append('| %s | %s ~ %s | %d | %d | %d | [%s](%s) |' % (
                session['thread_name'] or '（未命名）',
                session['start'], session['end'],
                session['user_messages'], session['assistant_messages'],
                session['images'], session['title'], session['path'].name))
        index_lines.append('')
    (out_dir / 'index.md').write_text('\n'.join(index_lines) + '\n',
                                      encoding='utf-8')

    combined = ['# Codex 对话合集', '', '导出时间：%s' % stamp, '']
    number = 0
    for cwd, items in grouped.items():
        combined.append('# 项目：%s' % cwd)
        combined.append('')
        for session in items:
            number += 1
            combined.append('---\n')
            if session['thread_name']:
                combined.append('## 会话 %d · %s（%s ~ %s）' % (
                    number, session['thread_name'],
                    session['start'], session['end']))
            else:
                combined.append('## 会话 %d · %s ~ %s' % (
                    number, session['start'], session['end']))
            combined.append('')
            combined.append(session['body'])
            combined.append('')
    (out_dir / 'Codex对话合集.md').write_text('\n'.join(combined),
                                              encoding='utf-8')

    total_images = sum(session['images'] for session in sessions)
    print('导出目录：%s' % out_dir)
    print('项目：%d 个；会话：%d 个；图片：%d 张' % (
        len(grouped), len(sessions), total_images))
    for cwd, items in grouped.items():
        print('  [%s] %d 个会话' % (cwd, len(items)))
        for session in items:
            print('    - %s（你 %d / Codex %d，图片 %d）→ %s' % (
                session['title'], session['user_messages'],
                session['assistant_messages'], session['images'],
                session['path'].name))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
