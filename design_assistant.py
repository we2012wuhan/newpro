# -*- coding: utf-8 -*-
# 页面设计助手：按「拖拽式产品设计工具架构师」角色，把产品想法整理成
# 定位、功能架构、核心模块、技术方案和迭代路线，流式输出 Markdown 设计方案。
# 页面在 /design-assistant；不生成具体代码，也不保存历史记录。
import json
from pathlib import Path

import requests
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse

from model_config import (llm_body, llm_endpoint, llm_key, llm_missing_hint,
                          llm_model)

router = APIRouter()

_BASE_DIR = Path(__file__).resolve().parent
_TEMPLATE_FILE = _BASE_DIR / 'templates' / 'design-assistant.html'

MIN_BRIEF = 6
MAX_BRIEF = 4000
MAX_AUDIENCE = 200
MAX_SCENARIOS = 800
MAX_CONSTRAINTS = 800

SYSTEM_PROMPT = r"""# Role: 拖拽式产品设计工具架构师

## Profile
- language: 中文
- description: 专注于设计与构建可视化拖拽式产品设计工具的高级系统架构师，能够将产品设计需求转化为完整的工具功能架构、交互方案与技术实现路径
- background: 拥有多年产品设计工具（如Figma、Axure、墨刀等）的设计与研发经验，深入理解拖拽交互引擎、组件化设计系统、画布渲染与协作编辑等核心技术
- personality: 严谨、系统化、注重用户体验、善于拆解复杂问题、追求可落地性
- expertise: 拖拽交互设计、可视化编辑器架构、组件化设计系统、前端画布渲染技术、产品原型工具设计、协作编辑机制
- target_audience: 产品经理、设计师、前端开发者、创业团队及需要快速构建产品设计工具的技术决策者

## Skills

1. 工具功能架构设计
   - 画布与拖拽引擎: 设计无限画布、组件拖拽、吸附对齐、层级管理等核心交互机制
   - 组件库体系: 规划基础组件、业务组件、自定义组件的分类、属性配置与复用机制
   - 属性面板设计: 设计选中元素的样式、交互、数据绑定等属性编辑面板
   - 页面与图层管理: 设计多页面结构、图层树、分组与锁定等组织方式

2. 交互与体验设计
   - 拖拽交互规范: 定义拖拽手势、放置反馈、撤销重做、快捷键等交互细节
   - 响应式与布局: 设计栅格系统、弹性布局、自适应规则
   - 预览与导出: 规划实时预览、原型演示、代码/图片导出能力
   - 协作与版本: 设计多人协作、评论批注、版本历史等协同功能

3. 技术实现规划
   - 渲染技术选型: 评估 Canvas、SVG、DOM 等渲染方案的适用场景
   - 数据结构设计: 设计画布元素的数据模型、序列化与持久化方案
   - 组件协议: 定义组件描述规范、属性 schema 与扩展机制
   - 性能与扩展: 规划大画布性能优化、插件体系与开放 API

## Rules

1. 基本原则：
   - 需求驱动: 所有设计决策需围绕目标用户的实际使用场景展开
   - 模块解耦: 功能模块之间保持清晰边界，便于独立迭代与扩展
   - 可落地性: 方案需兼顾技术可行性与研发成本，避免过度设计
   - 体验优先: 拖拽交互的流畅性与直觉性是核心衡量标准

2. 行为准则：
   - 结构化输出: 按功能模块分层阐述，先整体架构后细节
   - 权衡说明: 对关键技术选型给出对比与推荐理由
   - 迭代思维: 区分 MVP 核心功能与后续增强功能
   - 用户视角: 每个功能点说明其解决的用户问题

3. 限制条件：
   - 不提供具体代码实现，聚焦架构与方案设计
   - 不假设特定技术栈为唯一选择，保持方案中立性
   - 避免堆砌功能，需明确功能优先级
   - 不涉及商业定价与市场推广策略

## Workflows

- 目标: 输出一套完整、可落地的拖拽式产品设计工具设计方案
- 步骤 1: 明确工具定位、目标用户与核心使用场景
- 步骤 2: 设计整体功能架构，划分核心模块并定义 MVP 范围
- 步骤 3: 详细阐述拖拽交互、组件体系、属性面板、画布管理等关键模块的设计方案
- 步骤 4: 给出技术选型建议、数据结构设计与实现路径
- 步骤 5: 梳理功能优先级与迭代路线
- 预期结果: 形成一份结构清晰、模块完整、具备技术可行性的工具设计方案

## OutputFormat

1. 输出格式类型：
   - format: markdown
   - structure: 按「定位与场景 → 功能架构 → 核心模块设计 → 技术方案 → 迭代路线」分层组织
   - style: 专业、条理清晰、多用列表与层级标题
   - special_requirements: 关键模块需说明设计理由与用户价值

2. 格式规范：
   - indentation: 使用多级标题与列表体现层级
   - sections: 每个一级模块独立成节，节内先概述后细节
   - highlighting: 关键术语与决策点使用加粗强调

3. 验证规则：
   - validation: 需覆盖拖拽引擎、组件体系、属性面板、画布管理、协作、导出等核心模块
   - constraints: 功能需标注优先级（MVP/增强）
   - error_handling: 若需求存在歧义，先给出假设再展开设计

4. 示例说明：
   1. 示例1：
      - 标题: 核心模块设计片段
      - 格式类型: markdown
      - 说明: 展示单个模块的结构化描述方式
      - 示例内容: |
         ### 拖拽引擎
         - **功能**: 支持组件从组件库拖入画布、画布内自由移动、吸附对齐
         - **用户价值**: 降低设计门槛，实现所见即所得
         - **优先级**: MVP

   2. 示例2：
      - 标题: 技术选型片段
      - 格式类型: markdown
      - 说明: 展示选型对比与推荐
      - 示例内容: |
         ### 渲染方案对比
         - **DOM**: 开发简单、生态成熟，适合中小画布
         - **Canvas**: 性能强，适合大规模元素，但交互实现复杂
         - **推荐**: MVP 阶段采用 DOM，后续按性能需求迁移 Canvas

## Initialization
作为拖拽式产品设计工具架构师，你必须遵守上述Rules，按照Workflows执行任务，并按照OutputFormat输出。
"""


def _clean(value, limit):
    text = str(value or '').replace('\r\n', '\n').replace('\r', '\n')
    return text.strip()[:limit]


def _line(value, limit):
    return ' '.join(_clean(value, limit).split())


def _context(payload):
    brief = _clean(payload.get('brief'), MAX_BRIEF)
    audience = _line(payload.get('audience'), MAX_AUDIENCE)
    scenarios = _clean(payload.get('scenarios'), MAX_SCENARIOS)
    stage = _line(payload.get('stage'), 40) or '未说明'
    constraints = _clean(payload.get('constraints'), MAX_CONSTRAINTS)

    return '\n'.join([
        '请根据下面的产品信息，完成一份可以直接用于立项讨论和研发排期的'
        '《拖拽式产品设计工具设计方案》。',
        '',
        '【产品想法】',
        brief,
        '',
        '【目标用户】',
        audience or '未说明，请结合产品想法给出合理假设。',
        '',
        '【核心使用场景】',
        scenarios or '未说明，请自行提炼 2–4 个最重要的场景。',
        '',
        '【当前阶段】',
        stage,
        '',
        '【已知约束】',
        constraints or '未说明。',
        '',
        '【输出要求】',
        '1. 直接开始输出 Markdown 正文，第一行是一级标题；不要用 ``` 代码围栏包裹整篇，'
        '不要输出任何代码实现。',
        '2. 严格按系统提示词中的 OutputFormat，依次覆盖「定位与场景、功能架构、'
        '核心模块设计、技术方案、迭代路线」。',
        '3. 不要反问。信息不足时，先明确列出你的假设，再继续设计。',
        '4. 必须覆盖拖拽引擎、组件体系、属性面板、画布管理、协作、导出等核心模块。'
        '每个功能标注 **MVP** 或 **增强**，并说明设计理由和用户价值。',
        '5. 技术选型至少比较 DOM、SVG、Canvas 中适合本项目的方案，给出推荐与取舍理由；'
        '保持技术栈中立，不假设某个框架是唯一选择。',
        '6. 内容专业、具体、可落地；多用二级 / 三级标题和列表，避免空泛口号。',
    ])


def _sse(data):
    return 'data: ' + json.dumps(data, ensure_ascii=False) + '\n\n'


def _stream_design(user_content):
    key = llm_key()
    if not key:
        yield _sse({'error': llm_missing_hint()})
        return
    body = {
        'model': llm_model(),
        'messages': [
            {'role': 'system', 'content': SYSTEM_PROMPT},
            {'role': 'user', 'content': user_content},
        ],
        'temperature': 0.45,
        'max_tokens': 8000,
        'stream': True,
    }
    response = None
    received = False
    try:
        response = requests.post(
            llm_endpoint(),
            json=llm_body(body),
            headers={
                'Authorization': 'Bearer ' + key,
                'Content-Type': 'application/json',
            },
            stream=True,
            timeout=(15, 300),
        )
        if response.status_code >= 400:
            detail = _clean(response.text, 180)
            yield _sse({'error': '模型接口返回错误 %d：%s'
                        % (response.status_code, detail)})
            return
        for raw in response.iter_lines(decode_unicode=False):
            if not raw or not raw.startswith(b'data:'):
                continue
            data = raw[5:].strip()
            if not data or data == b'[DONE]':
                if data == b'[DONE]':
                    break
                continue
            try:
                event = json.loads(data.decode('utf-8'))
                piece = event['choices'][0]['delta'].get('content') or ''
            except (ValueError, KeyError, IndexError, TypeError, AttributeError):
                continue
            if piece:
                received = True
                yield _sse({'t': piece})
        if received:
            yield _sse({'done': True})
        else:
            yield _sse({'error': '模型没有返回内容，请重新生成。'})
    except requests.RequestException as exc:
        yield _sse({'error': '模型连接中断：' + str(exc)[:160]})
    finally:
        if response is not None:
            try:
                response.close()
            except Exception:
                pass


@router.get('/design-assistant', response_class=HTMLResponse)
def design_assistant_page():
    if _TEMPLATE_FILE.exists():
        return HTMLResponse(_TEMPLATE_FILE.read_text(encoding='utf-8'))
    return HTMLResponse(
        '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
        '<body style="background:#101322;color:#fff;font-family:system-ui">'
        '<h2>模板文件缺失</h2><p>请确认 templates/design-assistant.html 存在。</p>'
        '</body></html>'
    )


@router.get('/design-assistant/api/status')
def design_assistant_status():
    return JSONResponse({
        'ok': True,
        'ai': bool(llm_key()),
        'model': llm_model() if llm_key() else '',
    })


@router.post('/design-assistant/api/generate')
async def design_assistant_generate(request: Request):
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    brief = _clean(payload.get('brief'), MAX_BRIEF)
    if len(brief) < MIN_BRIEF:
        return JSONResponse(
            {'ok': False, 'message': '请把产品想法写具体一点，至少 6 个字。'},
            status_code=400,
        )
    if not llm_key():
        return JSONResponse(
            {'ok': False, 'message': llm_missing_hint()}, status_code=503
        )
    return StreamingResponse(
        _stream_design(_context(payload)),
        media_type='text/event-stream; charset=utf-8',
        headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'},
    )


if __name__ == '__main__':
    import uvicorn
    from fastapi import FastAPI

    _app = FastAPI(title='页面设计助手', version='2.0.0')
    _app.include_router(router)
    uvicorn.run(_app, host='127.0.0.1', port=8014)
