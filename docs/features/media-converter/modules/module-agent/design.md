# agent 设计

本模块属于 I5。2026-12-16 细化并获批准。

## 现状与约束

- **外部 Agent：** 目录在 `src/agent/external/catalog.ts`；主进程只校验、按档位拒绝、转发；渲染进程的 `confirmed()` 负责弹窗与活动记录。经典工具（I4）是最接近的参照：先收集文件，再生成确认内容，最后执行。
- **内置 Agent：** 用 `registerPreparedAction` 生成卡片，用 `exposePrepared` 决定自动执行还是等待确认；`requiresConfirmation` 的卡片在任何执行模式下都要用户点击。
- **转换队列：** `queue.add` 会把同一文件合并到已有条目，`start` 只接受 `idle` 条目，已结束的条目不能换设置再启动。Agent 直接套用会动到用户的条目，也无法对同一文件先压缩再提取音频。
- **路径：** AC-ENGINE-07 规定渲染进程不提交路径，也拿不到路径。Agent 必须给出路径并拿到输出路径。

## 方案与取舍

### 主进程的 Agent 入口

新增一组 Agent 专用通道，由 `electron/main/media-converter/agent/` 实现，不改动现有通道：

| 通道 | 作用 |
| --- | --- |
| `agent-inspect` | 展开路径、探测，返回摘要；不进队列 |
| `agent-plan` | 展开路径、探测、生成处理计划与目标文件名，返回摘要和 `planId` |
| `agent-start` | 按 `planId` 执行一次；参数只有 `planId` 和「是否接受覆盖、损失」 |
| `agent-tasks` | 分页查询任务，Agent 任务带路径 |
| `agent-cancel` | 取消 Agent 任务 |

**先计划再执行。** `planId` 由主进程保存（最多 20 个，30 分钟有效，用一次即作废），内容包括文件身份、冻结的设置、计划、目标文件名和将被替换的文件。渲染进程无法在确认之后更换文件或设置。`agent-start` 前重新核对文件身份。

**队列。** `MediaQueue` 增加一个入口，把已计划好的文件直接作为 `queued` 条目加入，因此页面上的「开始」不会误启动它们。条目增加可选的 `origin: "agent"`，写入 `state.json`；旧文件没有这个字段，按用户发起处理。调度、执行、取消、持久化沿用现有代码。`InputRegistry` 增加「总是新建条目」的登记方式。

**输出文件夹。** 主进程核对为已存在的真实文件夹后只放进这次计划，不调用 `rememberOutputDirectory`，避免挤掉用户最近使用的文件夹。

**路径展开。** 复用 `electron/main/fs/typed-paths.ts` 与 `PICK_FILE_EXTENSIONS`，单个文件再经 `readInputState` 检查。

**取舍。** 也考虑过复用 `add` + `start`：代码更少，但会启动用户未开始的条目，并且确认后文件和计划可能已变化，所以不采用。

### 外部工具

`tools/media.ts` 实现四个工具。`start_media_conversion` 依次调用 `agent-plan`、`confirmed()`、`agent-start`。确认内容新增 `media` 动作和 `losses` 列表；覆盖时 `destructive: true`。按 Q-05 的结论，信任档位沿用现有的 `approvalNeed`，不加例外。

### 内置工具

`src/agent/media-tools.ts` 导出 `mediaAgentTools`，在 `tools.ts` 组合。参数 schema 与外部工具共用 `src/media-converter/agent-contract.ts`，没有收到的设置由 `SettingsResolver` 从页面偏好补齐。会覆盖或有损失时设置 `requiresConfirmation`。

### 界面

沿用现有的任务卡片与确认对话框，只增加媒体任务的摘要行、损失列表与替换列表，不新建组件样式。损失文字复用 `media` 命名空间已有的说明。参照为现有的转写卡片和经典工具确认框；验收时在亮色、暗色与窄窗口下查看，长文件名不撑破布局。

## 代码落点

| 路径 | 内容 |
| --- | --- |
| `src/media-converter/agent-contract.ts`、`contract.ts`、`channels.ts` | Agent 参数、请求与结果 schema、通道 |
| `electron/main/media-converter/agent/` | 路径展开、计划保存、任务视图 |
| `electron/main/media-converter/queue/`、`engine/inputs.ts`、`ipc.ts`、`index.ts` | 入队入口、来源字段、通道注册 |
| `electron/preload/media-converter-api.ts` | `agent*` 方法 |
| `src/agent/external/`（`catalog`、`contract`、`approval`、`confirmations`、`activity*`、`instructions`、`tools/media.ts`、`tools/status.ts`、`tools/navigation.ts`） | 外部工具 |
| `src/services/media-converter/agent-media.ts`、`agent-labels.ts` | 两类 Agent 共用的调用、结果与文案 |
| `src/agent/media-tools.ts`、`tools.ts`、`capability-catalog.ts`、`navigation-tools.ts`、`prepared-actions.ts` | 内置工具与能力登记 |
| `src/pages/HomeAgent/`、`src/pages/AgentDock/ExternalAgentConfirmDialog.tsx`、`src/pages/Setting/`、`src/locales/` | 卡片、确认框、权限与文案 |
| `.agents/skills/fusionkit-app/SKILL.md`、`docs/features/external-agent/` | 使用说明与文档 |

## 需求映射

| 需求 | 设计元素 |
| --- | --- |
| R-AGENT-01 | 内置工具、任务卡片、能力登记 |
| R-AGENT-02 | 外部工具、`media_files` 确认组、权限码 |
| R-AGENT-03 | 主进程 Agent 入口、共用参数、入队与查询 |

## 验证与风险

- **单元：** 计划过期与重放、文件变化、覆盖名单、不触碰用户条目、来源持久化、各档位与平台。
- **真实引擎：** 在 Apple 芯片 Mac 上用生成的 2 秒小样完成三种任务。引擎目录 `build/media-tools-resources` 不入库，worktree 中需要另行提供。
- **端到端：** 用真实 Electron 应用和 MCP 客户端走完「检查 → 发起 → 确认 → 查询 → 输出」，并检查卡片与确认框的渲染结果。
- **路径穿越：** `userMentionedPath` 按父目录逐级匹配，`已输入的文件夹/../别处` 会被当作文件夹内的路径。媒体参数直接拒绝含 `.`、`..` 的路径。
- **未覆盖：** Windows 上的真实编码需要用户在 Windows 上运行。
- **风险：** 主进程与预加载的入口文件受溯源审计约束，修改后按 engine 约束重新登记。当前 macOS 上的溯源测试本来就失败，对比时以基线为准。
