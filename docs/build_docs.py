# -*- coding: utf-8 -*-
"""Build project documentation as HTML, single HTML, DOCX, and pdoc API pages."""
from pathlib import Path
import subprocess
import sys

import pypandoc
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt
from lxml import etree, html


DOCS = Path(__file__).resolve().parent
ROOT = DOCS.parent
BUILD = DOCS / '_build'
HTML_OUT = BUILD / 'html'
SINGLE_OUT = BUILD / 'singlehtml'
DOCX_OUT = BUILD / 'docx'
PDOC_OUT = BUILD / 'pdoc'
REFERENCE = BUILD / 'reference.docx'
DOCX_FILE = DOCX_OUT / '我的工具箱软件设计说明书.docx'

PDOC_MODULES = [
    'storage.py',
    'model_config.py',
    'quick_ai.py',
    'awareness.py',
    'voice_nav.py',
    'translator.py',
    'design_assistant.py',
    'design_sense.py',
    'parametric_3d.py',
    'sleep_tool.py',
    'beat_em_up.py',
    'video_download.py',
    'video_gen.py',
    'realtime_voice.py',
]


def set_style_font(style, name, size=None, bold=None):
    style.font.name = name
    if size is not None:
        style.font.size = Pt(size)
    if bold is not None:
        style.font.bold = bold
    rpr = style.element.get_or_add_rPr()
    fonts = rpr.rFonts
    if fonts is None:
        fonts = OxmlElement('w:rFonts')
        rpr.append(fonts)
    fonts.set(qn('w:ascii'), name)
    fonts.set(qn('w:hAnsi'), name)
    fonts.set(qn('w:eastAsia'), name)
    lang = rpr.find(qn('w:lang'))
    if lang is None:
        lang = OxmlElement('w:lang')
        rpr.append(lang)
    lang.set(qn('w:val'), 'zh-CN')
    lang.set(qn('w:eastAsia'), 'zh-CN')


def add_page_number(paragraph):
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = paragraph.add_run()
    begin = OxmlElement('w:fldChar')
    begin.set(qn('w:fldCharType'), 'begin')
    instr = OxmlElement('w:instrText')
    instr.set(qn('xml:space'), 'preserve')
    instr.text = 'PAGE'
    end = OxmlElement('w:fldChar')
    end.set(qn('w:fldCharType'), 'end')
    run._r.append(begin)
    run._r.append(instr)
    run._r.append(end)


def make_reference_docx():
    doc = Document()
    section = doc.sections[0]
    section.top_margin = Cm(2.2)
    section.bottom_margin = Cm(2.2)
    section.left_margin = Cm(2.4)
    section.right_margin = Cm(2.4)

    normal = doc.styles['Normal']
    set_style_font(normal, 'Microsoft YaHei', 10.5)
    normal.paragraph_format.line_spacing = 1.5
    normal.paragraph_format.space_after = Pt(6)

    for style_name, size, bold in (
        ('Title', 24, True),
        ('Heading 1', 18, True),
        ('Heading 2', 15, True),
        ('Heading 3', 12.5, True),
    ):
        try:
            style = doc.styles[style_name]
            set_style_font(style, 'Microsoft YaHei', size, bold)
        except KeyError:
            pass

    for style_name in ('Source Code', 'Verbatim Char'):
        try:
            set_style_font(doc.styles[style_name], 'Consolas', 9)
        except KeyError:
            pass

    header = section.header.paragraphs[0]
    header.text = '我的工具箱 · 软件设计说明书'
    header.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    add_page_number(section.footer.paragraphs[0])
    doc.save(REFERENCE)


def run_sphinx(builder, output):
    cmd = [
        sys.executable, '-m', 'sphinx', '-E', '-a',
        '-b', builder, str(DOCS), str(output),
    ]
    subprocess.run(cmd, cwd=str(ROOT), check=True)


def make_clean_html():
    source = SINGLE_OUT / 'index.html'
    tree = html.parse(str(source))
    body = tree.xpath(
        '//div[contains(concat(" ", normalize-space(@class), " "), " body ")]'
    )
    if not body:
        body = tree.xpath('//main') or tree.xpath('//body')
    host = body[0]
    for bad in host.xpath('.//script|.//style|.//a[contains(@class,"headerlink")]'):
        bad.drop_tree()
    clean = html.Element('html')
    head = etree.SubElement(clean, 'head')
    meta = etree.SubElement(head, 'meta')
    meta.set('charset', 'utf-8')
    title = etree.SubElement(head, 'title')
    title.text = '我的工具箱软件设计说明书'
    out_body = etree.SubElement(clean, 'body')
    for child in list(host):
        out_body.append(child)
    target = BUILD / 'document.html'
    target.write_bytes(html.tostring(clean, encoding='utf-8', method='html'))
    return target


def build_docx(clean_html):
    DOCX_OUT.mkdir(parents=True, exist_ok=True)
    pypandoc.convert_file(
        str(clean_html),
        'docx',
        outputfile=str(DOCX_FILE),
        extra_args=[
            '--reference-doc=' + str(REFERENCE),
            '--toc',
            '--toc-depth=2',
            '--resource-path=' + str(SINGLE_OUT),
            '--metadata=title:我的工具箱软件设计说明书',
        ],
    )


def build_pdoc():
    PDOC_OUT.mkdir(parents=True, exist_ok=True)
    exe = Path(sys.executable).with_name('pdoc.exe')
    cmd = [
        str(exe),
        '--output-directory', str(PDOC_OUT),
        '--docformat', 'markdown',
        '--include-undocumented',
        '--footer-text', '我的工具箱 API 参考',
    ]
    cmd.extend(str(ROOT / name) for name in PDOC_MODULES)
    try:
        subprocess.run(cmd, cwd=str(ROOT), check=True)
        return True
    except subprocess.CalledProcessError:
        return False


def validate_docx():
    doc = Document(str(DOCX_FILE))
    text = '\n'.join(p.text for p in doc.paragraphs)
    required = ['项目概述', '系统架构', '工具清单', '数据设计', '接口设计', '部署与运维', '测试与质量']
    missing = [name for name in required if name not in text]
    if missing:
        raise RuntimeError('DOCX missing sections: ' + ', '.join(missing))
    return len(doc.paragraphs), len(doc.tables), DOCX_FILE.stat().st_size


def main():
    BUILD.mkdir(parents=True, exist_ok=True)
    make_reference_docx()
    run_sphinx('html', HTML_OUT)
    run_sphinx('singlehtml', SINGLE_OUT)
    clean = make_clean_html()
    build_docx(clean)
    pdoc_ok = build_pdoc()
    paragraphs, tables, size = validate_docx()
    print('HTML:', HTML_OUT / 'index.html')
    print('DOCX:', DOCX_FILE)
    print('DOCX paragraphs=%d tables=%d bytes=%d' % (paragraphs, tables, size))
    print('PDOC:', PDOC_OUT if pdoc_ok else 'failed (Sphinx DOCX/HTML is still complete)')


if __name__ == '__main__':
    main()
