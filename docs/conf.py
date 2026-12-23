# -*- coding: utf-8 -*-
from pathlib import Path


project = '我的工具箱'
author = '工具箱项目'
copyright = '2026, 工具箱项目'
release = '1.0'

extensions = [
    'myst_parser',
]

source_suffix = {
    '.md': 'markdown',
}
master_doc = 'index'
language = 'zh_CN'
exclude_patterns = ['_build', 'Thumbs.db', '.DS_Store']

myst_enable_extensions = [
    'colon_fence',
    'deflist',
    'fieldlist',
    'tasklist',
]
myst_heading_anchors = 3

html_theme = 'alabaster'
html_title = '我的工具箱软件设计说明书'
html_static_path = []
html_search_language = 'zh'

suppress_warnings = ['myst.header']
