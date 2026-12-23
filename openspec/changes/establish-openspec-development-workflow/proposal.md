## Why

工具箱已经安装 OpenSpec，但还没有形成可重复的开发闭环：正式 `openspec/specs/` 为空，已有 change 长期停在进行中，近期不少功能仍按“直接讨论后改代码”的方式完成。需要把探索、规范、设计、任务、验证和归档固化成项目规则，让下一次功能开发不再依赖临场记忆。

## What Changes

- 建立工具箱专属的 OpenSpec 开发分级：小修直接处理，用户可见行为、新工具、API、数据库、公共组件和跨工具变更必须走 OpenSpec。
- 固化 `explore → propose → review → apply → verify → archive` 生命周期，并明确每一步的进入条件、允许动作和停止点。
- 规定 `proposal`、`specs`、`design`、`tasks` 四类产物的质量标准，要求场景可验收、决策可追溯、任务可验证。
- 把项目技术条件和硬约束写入 OpenSpec 上下文与 artifact rules，包括 FastAPI、原生 JS、SQLite、Windows/PowerShell、手机与深色主题、临时库测试、公共组件复用和服务器审批。
- 在项目级智能体指令中加入简短的 OpenSpec 入口规则，避免以后新会话遗忘该流程。
- 增加一份项目开发指南，提供常用提示语、变更分级、artifact 模板和收尾清单。
- 审计现有 `add-first-principles-tool`：确认未完成发布任务后归档或保持进行中；不把已实现行为重复写成新需求。
- 不为所有既有工具一次性补写历史 spec；采用“以后改动哪个能力，就先把该能力作为基线补入 spec”的渐进方式。

## Capabilities

### New Capabilities

- `engineering-workflow`: 统一管理工具箱中需求探索、OpenSpec change 分级、规划产物、实现验证、服务器变更审批、规范归档和长期基线维护。

### Modified Capabilities

（无。当前 `openspec/specs/` 为空，本变更不修改既有产品能力。）

## Impact

- **新增**：OpenSpec change 规划产物；后续实现将新增项目开发指南和 `engineering-workflow` 长期 spec。
- **修改**：`openspec/config.yaml` 增加项目上下文、artifact rules 与操作指导；根目录 `AGENTS.md` 增加简短的 OpenSpec 必需入口。
- **不改动**：任何工具页面、API、数据库表、认证、部署脚本和生产运行逻辑。
- **风险**：规则过重会降低小修效率，因此必须保留直接修改的豁免范围；规则只写“必须达到什么”，不把具体 CSS 类名或临时实现细节写进 spec。
