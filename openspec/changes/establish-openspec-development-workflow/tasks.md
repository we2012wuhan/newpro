# Tasks

## 1. OpenSpec 项目上下文与规则

- [ ] 1.1 更新 `openspec/config.yaml` 的 `context`，写入工具箱的 FastAPI、原生 HTML/JavaScript、SQLite、Windows/PowerShell、手机/TWA、深浅主题、公共组件和单用户定位；运行 `openspec context --json` 确认根目录仍可解析
- [ ] 1.2 为 `proposal`、`specs`、`design`、`tasks` 配置 artifact rules，要求 proposal 含非目标、spec 只写可验证行为、design 含取舍与回滚、tasks 每项含验证方式；运行 `openspec instructions proposal --change "establish-openspec-development-workflow" --json` 检查规则可读取
- [ ] 1.3 为 apply 与 archive 配置操作指导：数据库测试使用临时 `TB_DB_PATH`，服务器变更必须单独取得用户确认，归档前必须完成验证；运行 `openspec context --json` 和配置文本检查确认三项都存在

## 2. 项目开发指南

- [ ] 2.1 新增 `openspec/DEVELOPMENT.md`，说明变更分级、四阶段操作、常用提示语、产物职责和“小修豁免”；检查文档包含探索、提案、实施、归档四个明确章节
- [ ] 2.2 在指南中加入项目验证矩阵：纯文档、Python/API、前端交互、数据库、手机布局和发布分别验证什么；逐项核对矩阵覆盖 `TB_DB_PATH`、浏览器运行错误、375–390px、健康检查和回滚
- [ ] 2.3 在指南中加入 artifact 审查清单和推荐任务模板，明确 spec 不写类名/函数名、tasks 不只有“修改某文件”；用一份通知规则示例证明行为、设计、任务分别落在正确产物

## 3. 新会话入口

- [ ] 3.1 在根目录 `AGENTS.md` 增加简短 OpenSpec 入口：重要行为变更先检查 active changes/specs，再使用 explore 或 propose；纯文案、颜色和无行为布局修补可不建 change
- [ ] 3.2 让 `AGENTS.md` 链接到 `openspec/DEVELOPMENT.md`，且不复制其中的完整规则；检查入口不超过必要范围，原有服务器审批与 PowerShell/BOM 规则保持原文和优先级

## 4. 既有 Change 收尾审计

- [ ] 4.1 只读运行 `openspec status --change "add-first-principles-tool" --json` 并检查 `tasks.md` 的 4.4，向用户确认服务器发布是否实际完成；验证输出明确指出未完成项和处理结论，不执行部署
- [ ] 4.2 若用户确认 4.4 已完成，勾选该任务并按 OpenSpec archive 流程归档；若未完成则保持原 change 进行中并记录原因。验证 `openspec list --json` 的状态与用户确认一致

## 5. 集成验证与交付

- [ ] 5.1 运行 `openspec validate "establish-openspec-development-workflow" --strict`，修复所有格式、场景或 requirement 描述问题，直到通过
- [ ] 5.2 运行 `openspec status --change "establish-openspec-development-workflow" --json`，确认四类产物和全部规划依赖完整；验证 `isPlanningComplete` 与 artifact 状态一致
- [ ] 5.3 检查本次实现只修改 OpenSpec 配置、开发指南和项目智能体入口，没有改业务代码、数据库、部署脚本或服务器；用 `git diff --name-only` 与 OpenSpec change 文件清单对照

## Workflow follow-up

- 用户审查通过后，使用 `$openspec-archive-change` 归档本 change，使 `engineering-workflow` 进入长期 `openspec/specs`。
- 下一次重要功能开发先检查 active changes 和 specs，再根据需求进入 `$openspec-explore` 或 `$openspec-propose`。
