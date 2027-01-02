# -*- coding: utf-8 -*-
# JSON 小工具：解析 / 格式化 / 着色 / 折叠视图 / 压缩转义 / Unicode 互转 /
# JSON↔XML / 生成实体 / JSON 对比。纯前端工具，全部在浏览器本地完成，
# 不上传内容、不写数据库；输入草稿和编辑区高度只记在浏览器 localStorage。
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import HTMLResponse

router = APIRouter()

_BASE_DIR = Path(__file__).resolve().parent.parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'json-tool.html'


@router.get('/json-tool', response_class=HTMLResponse)
def json_tool_page():
    if _TEMPLATE_FILE.exists():
        html = _TEMPLATE_FILE.read_text(encoding='utf-8')
    else:
        html = ('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
                '<body style="background:#0f172a;color:#fff;font-family:system-ui">'
                '<h2>模板文件缺失</h2>'
                '<p>请确认 templates/json-tool.html 存在。</p></body></html>')
    return HTMLResponse(html)


if __name__ == '__main__':
    import uvicorn
    from fastapi import FastAPI
    _standalone = FastAPI(title='JSON 小工具', description='解析 · 格式化 · 着色 · XML · 实体 · 对比', version='1.0.0')
    _standalone.include_router(router)
    uvicorn.run(_standalone, host='127.0.0.1', port=8005)
