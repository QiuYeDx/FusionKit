# agent 任务

这里的每个任务块就是唯一的任务台账。范围于 2026-12-16 批准。

## 通用验证约定

- 测试用 Node 20 或更新版本运行。
- 开工前的基线：2026-12-16，`v0.6.0` 的 c7878614，Node 22，全量 43 项失败（24 个文件）。完成后与基线逐项对比，不允许新增失败。
- 静态检查：`npx tsc --noEmit`、`npm run i18n:check`。
- Electron 测试只在 quiet 模式下运行。

### T-AGENT-01 主进程 Agent 入口与队列来源

| 字段 | 值 |
| --- | --- |
| 状态 | 已完成 |
| 批次 | I5 |
| 需求 | R-AGENT-03 |
| 验收 | AC-AGENT-03-1, AC-AGENT-03-2, AC-AGENT-03-3, AC-AGENT-03-4, AC-AGENT-03-5, AC-AGENT-03-6, AC-AGENT-03-7, AC-AGENT-03-8 |
| 依赖 | - |
| 写集 | src/media-converter/agent-contract.ts, src/media-converter/contract.ts, src/media-converter/channels.ts, electron/main/media-converter/, electron/preload/media-converter-api.ts, src/vite-env.d.ts, test/media-converter/, docs/features/media-converter/modules/module-engine/ |
| 负责人 | Agent |
| 依赖确认 | - |
| 完成日期 | 2026-12-16 |
| 实施记录 | records/i5/T-AGENT-01.md |
| 集成版本 | - |

#### 实现要点

按 design「主进程的 Agent 入口」实现。先写失败测试：不触碰用户条目、确认后文件变化、计划重放、覆盖名单之外的新文件。按变更记录更新 AC-ENGINE-07 与 engine 设计。

#### 验证计划

| 检查 | 类型 | 要求 | 命令或步骤 | 不适用理由 |
| --- | --- | --- | --- | --- |
| V-AGENT-01-1 | unit | required | npx vitest run test/media-converter（含新增的 agent 测试；与基线对比） | - |
| V-AGENT-01-2 | integration | required | 在 Apple 芯片 Mac 上用真实引擎完成压缩、转换、提取音频，核对输出可解析、原文件不变、无残留临时文件 | - |
| V-AGENT-01-3 | static | required | npx tsc --noEmit；node scripts/check-preload-bundle.mjs | - |

### T-AGENT-02 外部 Agent 的四个媒体工具

| 字段 | 值 |
| --- | --- |
| 状态 | 已完成 |
| 批次 | I5 |
| 需求 | R-AGENT-02, R-AGENT-03 |
| 验收 | AC-AGENT-02-1, AC-AGENT-02-2, AC-AGENT-02-3, AC-AGENT-02-4, AC-AGENT-02-5, AC-AGENT-02-6, AC-AGENT-03-1, AC-AGENT-03-7 |
| 依赖 | T-AGENT-01 |
| 写集 | src/agent/external/, src/pages/AgentDock/ExternalAgentConfirmDialog.tsx, src/pages/Setting/components/, src/pages/ExternalAgentActivity/, src/locales/, scripts/i18n-usage-manifest.mjs, test/external-agent-media.electron.test.ts |
| 负责人 | Agent |
| 依赖确认 | T-AGENT-01 已完成（同一工作树） |
| 完成日期 | 2026-12-16 |
| 实施记录 | records/i5/T-AGENT-02.md |
| 集成版本 | - |

#### 实现要点

按 design「外部工具」与「界面」实现；信任档位逐格写测试。界面参照经典工具的确认框。

#### 验证计划

| 检查 | 类型 | 要求 | 命令或步骤 | 不适用理由 |
| --- | --- | --- | --- | --- |
| V-AGENT-02-1 | unit | required | npx vitest run src/agent/external test/external-agent | - |
| V-AGENT-02-2 | browser | required | quiet Electron + MCP 客户端：完成 AC-AGENT-02-1 的流程，并验证拒绝、覆盖、取消；在 1280×800 亮色和 900×640 暗色下查看确认框，修复后复查 | - |
| V-AGENT-02-3 | static | required | npx tsc --noEmit；npm run i18n:check | - |

### T-AGENT-03 内置 Agent 的任务卡片与能力登记

| 字段 | 值 |
| --- | --- |
| 状态 | 已完成 |
| 批次 | I5 |
| 需求 | R-AGENT-01, R-AGENT-03 |
| 验收 | AC-AGENT-01-1, AC-AGENT-01-2, AC-AGENT-01-3, AC-AGENT-01-4, AC-AGENT-01-5, AC-AGENT-03-7 |
| 依赖 | T-AGENT-01, T-AGENT-02 |
| 写集 | src/agent/, src/pages/HomeAgent/, src/pages/Tools/index.tsx, src/locales/, test/home-agent-media.electron.test.ts |
| 负责人 | Agent |
| 依赖确认 | T-AGENT-01、T-AGENT-02 已完成（同一工作树） |
| 完成日期 | 2026-12-16 |
| 实施记录 | records/i5/T-AGENT-03.md |
| 集成版本 | - |

#### 实现要点

按 design「内置工具」与「界面」实现；更新能力目录测试。界面参照转写任务卡片。

#### 验证计划

| 检查 | 类型 | 要求 | 命令或步骤 | 不适用理由 |
| --- | --- | --- | --- | --- |
| V-AGENT-03-1 | unit | required | npx vitest run src/agent（路径授权、覆盖授权、自动执行、损失确认、会话删除、能力目录） | - |
| V-AGENT-03-2 | browser | required | quiet Electron + 模拟模型：卡片准备、确认、失败三种状态；在亮色、暗色和窄窗口下查看，修复后复查 | - |
| V-AGENT-03-3 | static | required | npx tsc --noEmit；npm run i18n:check | - |

### T-AGENT-04 文档、Skill 与回归

| 字段 | 值 |
| --- | --- |
| 状态 | 已完成 |
| 批次 | I5 |
| 需求 | R-AGENT-01, R-AGENT-02 |
| 验收 | AC-AGENT-01-5, AC-AGENT-02-6 |
| 依赖 | T-AGENT-02, T-AGENT-03 |
| 写集 | .agents/skills/fusionkit-app/SKILL.md, docs/features/external-agent/, docs/features/media-converter/, CHANGELOG.md |
| 负责人 | Agent |
| 依赖确认 | T-AGENT-02、T-AGENT-03 已完成（同一工作树） |
| 完成日期 | 2026-12-16 |
| 实施记录 | records/i5/T-AGENT-04.md |
| 集成版本 | - |

#### 实现要点

更新 Skill、external-agent README 与工具模块、媒体转换 README、CHANGELOG 的「新增」与「当前范围」；写验收清单 `acceptance-I5.md`。不做发布收尾。

#### 验证计划

| 检查 | 类型 | 要求 | 命令或步骤 | 不适用理由 |
| --- | --- | --- | --- | --- |
| V-AGENT-04-1 | unit | required | npx vitest run test/external-agent/skill.test.ts src/agent/capability-catalog.test.ts | - |
| V-AGENT-04-2 | integration | required | 全量测试与基线逐项对比，没有新增失败 | - |
| V-AGENT-04-3 | static | required | npx tsc --noEmit；npm run i18n:check；规格检查器 | - |
