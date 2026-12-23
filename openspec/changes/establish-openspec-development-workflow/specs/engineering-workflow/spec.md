# Spec Delta

## Purpose

为工具箱建立一致、可审计且不过度繁重的需求与开发流程，使每一次重要改动都能先明确行为边界，再通过可验证任务实施并沉淀为长期规范。

## ADDED Requirements

### Requirement: 变更分级

项目 SHALL 按风险与行为影响选择直接修改或 OpenSpec change。改变用户可见行为、公共组件、API、数据库、第三方服务、跨工具流程或新增工具时 MUST 使用 OpenSpec；仅修改文案、颜色、排版细节或不改变行为的普通缺陷修复可以直接处理。

#### Scenario: 新功能进入规范流程
- **WHEN** 用户要求新增工具、接口、数据字段或改变已有业务行为
- **THEN** 项目先建立 OpenSpec change，不在规划确认前修改业务代码

#### Scenario: 小型修补直接处理
- **WHEN** 用户只要求修改错别字、颜色或没有行为变化的局部样式
- **THEN** 可以直接修改，但仍需执行与该改动相称的检查

### Requirement: Change 生命周期

所有 OpenSpec change SHALL 遵循“探索、提案、审查、实施、验证、归档”的生命周期。规划阶段 MUST NOT 修改业务代码或部署服务器；只有规划产物完整并得到实施授权后才可进入 apply。

#### Scenario: 从探索开始
- **WHEN** 用户提出尚未明确的重要需求
- **THEN** 先检查当前 changes、已有 specs 和相关代码，再进行需求探索

#### Scenario: 规划完成后进入实施
- **WHEN** proposal、specs、design 和 tasks 已完成并通过用户审查
- **THEN** 用户明确要求 apply 后，实施才从任务清单开始

### Requirement: 规划产物职责

Change 的四类规划产物 SHALL 各自承担单一职责：proposal 说明动机、范围和影响；specs 定义可观察行为；design 说明关键技术决策、风险和回滚；tasks 把实施拆成带验证方式的可执行步骤。

#### Scenario: 提案包含边界
- **WHEN** 创建 proposal
- **THEN** 文档包含 Why、What Changes、Capabilities 和 Impact，并明确不做什么

#### Scenario: 规范只写行为
- **WHEN** 创建 spec
- **THEN** 使用 SHALL/MUST 描述用户或下游系统可观察的行为，并用 WHEN/THEN 场景验收，不写具体类名、函数名或临时实现步骤

#### Scenario: 任务可验证
- **WHEN** 创建 tasks
- **THEN** 每项实现任务都说明完成后的验证方式，不把“修改某文件”当作唯一结果

### Requirement: 项目约束进入规划上下文

OpenSpec 配置 SHALL 包含工具箱的技术栈、数据、界面、测试和服务器安全约束。每个 change 的 proposal、design 和 tasks MUST 遵守这些约束，但不得把上下文原文复制进产物充数。

#### Scenario: 使用统一技术背景
- **WHEN** 智能体生成或实施 change
- **THEN** 默认遵守 FastAPI、原生 JavaScript、SQLite、Windows/PowerShell、手机适配、深色主题和公共组件复用约定

#### Scenario: 约束进入验收
- **WHEN** change 涉及数据库或浏览器界面
- **THEN** tasks 分别包含临时数据库测试以及桌面/手机验证

### Requirement: 实施验证证据

应用代码任务 SHALL 仅在对应验证实际执行后勾选完成。涉及数据库的测试 MUST 使用临时数据库；涉及前端交互的测试 MUST 检查运行时错误；涉及布局的测试 MUST 覆盖手机宽度。

#### Scenario: 数据库验证
- **WHEN** 任务修改数据读写
- **THEN** 使用临时 `TB_DB_PATH` 启动服务并完成接口或交互验证，正式 `data/app.db` 不被测试污染

#### Scenario: 未执行验证
- **WHEN** 任务只写了代码但没有运行验证
- **THEN** 该任务保持未完成，并在交付说明中明确尚未验证的内容

### Requirement: 服务器变更门禁

任何会改变服务器状态的操作 SHALL 在实施前取得用户明确同意。OpenSpec 任务 MUST 把发布、重建、上传配置或重启服务与功能实现分开，并预先说明影响范围和回滚路径。

#### Scenario: 功能已完成但未获发布授权
- **WHEN** 本地实现和验证完成但用户尚未同意部署
- **THEN** 交付结果停留在本地，发布任务保持未完成

#### Scenario: 请求发布
- **WHEN** 用户明确同意发布
- **THEN** 执行发布链路并完成健康检查后才勾选发布任务

### Requirement: Change 与规范基线维护

项目 SHALL 在开始新工作前检查 active changes 和已有 specs；已完成的 change MUST 及时归档。对既有工具箱采用渐进式基线策略：首次改变某个能力时补齐该能力的行为 spec，不要求一次性为全部历史工具补写文档。

#### Scenario: 新任务开工
- **WHEN** 用户提出新的重要功能
- **THEN** 先检查是否已有重叠 change 或 spec，再决定新建、更新或继续现有 change

#### Scenario: 完成并归档
- **WHEN** change 的实现任务和验证全部完成
- **THEN** 归档该 change，使增量要求进入 `openspec/specs` 成为后续修改的基线

#### Scenario: 不为历史功能批量造规范
- **WHEN** 某既有工具本轮没有被修改
- **THEN** 不为了填满 specs 目录而凭空补写该工具的历史需求
