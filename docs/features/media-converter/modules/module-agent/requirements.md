# agent 需求

需求行为只在这里定义；业务目标来源于 [brd.md](../../brd.md)。本模块属于 I5，2026-12-16 细化并获批准（依据见 [spec.json](../../spec.json)）。

## 目标与范围

让内置的 FusionKit Agent 和外部 Agent（MCP）都能压缩视频、转换格式、提取音频，并查询结果、拿到输出文件。这个功能不需要 API Key，符合外部 Agent 只开放「不需要 Key 的能力」的决策（external-agent A-06）。

两类 Agent 使用同一组媒体操作，区别只在授权方式：

| | 内置 Agent | 外部 Agent |
| --- | --- | --- |
| 可用的路径 | 用户在本会话中亲手输入过的文件，或其所在文件夹 | 外部 Agent 给出的绝对路径（以用户身份运行，external-agent A-02） |
| 确认方式 | 对话中的任务卡片 | FusionKit 中的确认对话框，按信任档位决定 |
| 没有指定的设置 | 沿用「音视频转换与压缩」页面当前的设置 | 固定的产品默认值 |

## 范围外

- 不让 Agent 拼接 ffmpeg 参数，也不让它执行任意命令；不开放编码器名称、码率、CRF、滤镜等高级参数。
- 不开放「仍要转换」「结果更大也保留」「AV1 使用显卡」「关闭优先换封装」；需要时用户在页面上操作。
- 内置 Agent 不打开文件选择窗口，也不提供取消工具；取消在页面上操作。
- Agent 不能重试、移除或清空队列，也不能修改低占用模式与并发数。
- 任务结束时不主动在对话中发消息；沿用现有的批次完成系统通知。
- 按目标大小压缩、画质预估与预览（I2）。
- 0.6.0 发布收尾（README 截图、官网、许可声明、版本号）。

## 需求

### R-AGENT-01 内置 Agent 准备转换任务

| 字段 | 值 |
| --- | --- |
| 来源 | BR-08 |
| 状态 | active |
| 批次 | I5 |
| 优先级 | P1 |

#### 说明

内置 Agent 有三个工具：

| 工具 | 作用 |
| --- | --- |
| `inspect_media_files` | 读取媒体摘要，不加入队列 |
| `prepare_media_conversion` | 检查文件并生成任务卡片；确认后加入转换队列 |
| `get_media_tasks` | 查询任务状态、进度和输出 |

参数见 R-AGENT-03。`prepare_media_conversion` 没有收到的设置沿用页面当前设置（包括输出位置），并在结果的 `appliedSettings` 中注明来源；页面上的「覆盖同名文件」不沿用。

#### 验收标准

- AC-AGENT-01-1: 在用户输入「把 D:\Videos\a.mov 压缩一下」后，Agent 调用 `prepare_media_conversion`，对话中出现任务卡片，列出任务类型、档位、编码、分辨率上限、输出位置、文件数与文件名。确认前不加入队列，也不产生文件；确认后任务加入转换队列，卡片显示已提交的数量和未能提交的原因。「转换格式」「提取音频」同样可用，卡片改为列出目标格式。
- AC-AGENT-01-2: 在工具收到用户没有在本会话中输入过的路径（包括输出文件夹）时，返回 `media_path_not_typed`，不读取文件、不生成卡片。只出现在工具结果、文件内容或界面事件中的路径同样被拒绝。
- AC-AGENT-01-3: 在用户最新一条消息没有明确要求覆盖时传入 `conflict: overwrite`，返回 `media_overwrite_not_requested`，不生成卡片。用户明确要求时，卡片列出将被替换的文件名，并说明旧文件会移到回收站。
- AC-AGENT-01-4: 在「自动执行」模式下，没有损失也不覆盖文件的任务直接加入队列。以下情况在任何执行模式下都必须由用户点击卡片确认：会替换已有文件；会丢失内容或降低质量（`PLAN_LOSS_CODES`）；有损音频转无损（`lossy_to_lossless`）。卡片用用户语言列出这些损失。
- AC-AGENT-01-5: `AGENT_CAPABILITIES` 登记 `mediaConverter` 及上述三个工具；能力目录测试改为核对「经典 + 精选 + 支持 Agent 的媒体工具」，并明确排除系统录音。在不支持的平台上，`list_agent_capabilities` 标明该能力不可用，首页能力列表不显示它。`open_app_page` 可以打开 `media_converter` 页面。

#### 边界与异常

- 会话已切换或删除时，卡片作废，不提交。
- 卡片对应的检查结果 30 分钟内有效，应用重启后也失效；过期后确认返回 `media_plan_expired`，需要重新准备。

### R-AGENT-02 外部 Agent 媒体工具

| 字段 | 值 |
| --- | --- |
| 来源 | BR-08 |
| 状态 | active |
| 批次 | I5 |
| 优先级 | P1 |

#### 说明

新增四个工具：

| 工具 | 类别 | 确认组 | 用途 |
| --- | --- | --- | --- |
| `inspect_media_files` | 读取 | - | 返回媒体摘要，不加入队列 |
| `start_media_conversion` | 写入；`conflict: overwrite` 为破坏性 | `media_files` | 发起压缩、转换或提取音频，返回任务 id |
| `get_media_tasks` | 读取 | - | 查询任务状态、进度与输出 |
| `cancel_media_task` | 写入 | `media_files` | 取消由 Agent 发起的任务 |

各信任档位的行为：

| 档位 | 发起 / 取消 | 覆盖已有文件 |
| --- | --- | --- |
| 只读 | 拒绝（`read_only`） | 拒绝 |
| 修改前询问 | 询问；可在本次连接内放行 | 每次询问，不可放行 |
| 自动执行 | 直接执行 | 每次询问 |
| 自定义 | 按 `start_media_conversion`、`cancel_media_task` 两个权限码，默认允许 | 取工具权限与 `overwrite_files` 中更严格的一个：允许则直接执行，询问则每次询问，拒绝则拒绝；`overwrite_files` 默认询问 |
| 完全开放 | 直接执行 | 直接执行（Q-05） |

#### 验收标准

- AC-AGENT-02-1: 在「修改前询问」档位，外部 Agent 能对一个本机视频完成「`inspect_media_files` → `start_media_conversion`（压缩）→ 用户在对话框中允许 → `get_media_tasks` 轮询到 `succeeded` → 得到输出文件的绝对路径」。转换格式和提取音频走同一流程。
- AC-AGENT-02-2: 确认对话框由 FusionKit 根据参数和检查结果生成，列出任务类型、档位、编码或目标格式、输出位置、文件数与文件名、会发生的损失、将被替换的文件名；不显示外部 Agent 写的说明文字。用户拒绝时返回 `declined_by_user`，不加入队列；45 秒未决定时沿用 `confirmation_pending` 流程。
- AC-AGENT-02-3: 各档位的行为与上表一致。在「只读」档位，两个写入工具返回 `read_only`，两个读取工具照常返回。覆盖在上表标为「每次询问」时弹出确认，且不提供本次连接放行，拒绝则文件不变；标为「直接执行」时不弹确认，被替换的文件名在结果的 `replaced` 中列出。无论是否询问，旧文件都先移到回收站再替换。
- AC-AGENT-02-4: 不需要弹窗的调用（自动执行、完全开放、自定义允许、本次连接已放行）遇到会丢失内容、降低质量或有损转无损的文件时照常执行，并在结果的 `losses` 中逐个文件列出。原文件始终不变。
- AC-AGENT-02-5: `cancel_media_task` 只能取消本次应用运行期间由 Agent（内置或外部）发起的任务，取消后不留临时文件；用户在页面上发起的任务返回 `not_started_by_agent`，已结束的任务返回 `not_running`，都不改变任务。
- AC-AGENT-02-6: 同步更新并由测试或检查覆盖：两个权限码及设置页文字、确认对话框、活动记录说明与输出链接、连接说明（`instructions.ts`）、`get_fusionkit_status`（增加 `mediaConverter`：是否可用、正在运行与排队的数量）、`open_fusionkit_page`（增加 `media_converter`）、随附 Skill 与 external-agent README。界面文字覆盖四种语言。

#### 边界与异常

- 同一份文件已在队列中时，Agent 的任务仍是单独的条目，不会启动、修改或移除用户加入的条目。
- 连接断开不取消已经开始的任务。

### R-AGENT-03 两类 Agent 共用的媒体操作

| 字段 | 值 |
| --- | --- |
| 来源 | BR-08 |
| 状态 | active |
| 批次 | I5 |
| 优先级 | P1 |

#### 说明

`prepare_media_conversion` 与 `start_media_conversion` 使用同一组参数：

| 参数 | 取值 | 适用任务 | 外部 Agent 的默认值 |
| --- | --- | --- | --- |
| `task` | `compress`、`convert`、`extract_audio` | 必填 | - |
| `paths` | 1–50 个绝对路径，文件或文件夹 | 必填 | - |
| `recursive` | 是否包含子文件夹 | 全部 | 否 |
| `quality` | `quality`、`balanced`、`size` | 全部 | `balanced` |
| `codec` | `auto`、`hevc`、`h264`、`av1` | 压缩 | `auto`：按本机能力，与页面相同（Q-01） |
| `container` | `auto`、`mp4`、`mkv` | 压缩 | `auto` |
| `maxShortSide` | 2160、1440、1080、720、480 | 压缩 | 保持原始分辨率 |
| `format` | 转换：`mp4`、`mkv`、`webm`、`mov`、`mp3`、`m4a`、`opus`、`flac`、`wav`、`alac`；提取音频：`copy` 或上述音频格式 | 转换（必填）、提取音频 | 提取音频为 `copy` |
| `allTracks` | 是否提取全部音轨 | 提取音频 | 否 |
| `outputDirectory` | 已存在的文件夹的绝对路径 | 全部 | 原文件旁 |
| `conflict` | `indexed`（自动编号）、`overwrite` | 全部 | `indexed` |

`inspect_media_files` 的参数：`paths`（1–50）、`recursive`。`get_media_tasks` 的参数：`taskIds`（最多 100 个，可省略）、`status`（`all`、`active`、`finished`）、`offset`、`limit`（最多 50）。`cancel_media_task` 的参数：`taskId`。

#### 验收标准

- AC-AGENT-03-1: 参数用严格的 schema 校验。把参数用在不适用的任务上、转换缺少 `format`、出现未知参数或非绝对路径时，返回参数错误并指出字段，不读取文件。没有任何参数能传入 ffmpeg 参数、编码器名称或命令。
- AC-AGENT-03-2: `inspect_media_files` 对每个文件返回路径、类型、容器、时长、体积、总码率、视频编码与旋转后的分辨率和帧率、HDR 类型、音轨（编码、声道、语言）、字幕与章节数量；无法使用的文件逐个给出原因码。一次最多 50 个文件，超出时注明数量。调用后队列内容不变。
- AC-AGENT-03-3: 发起前先在主进程检查全部文件并生成处理方案；用户确认的内容就是实际执行的内容。检查之后文件被替换或修改时，该文件不执行，返回 `input_changed`。确认后目标位置新出现的同名文件不会被替换，改为自动编号。
- AC-AGENT-03-4: 文件夹按名称顺序取其中的音视频文件，不跟随符号链接；一次最多 100 个文件，超过时返回 `too_many_files`，不执行。没有可用文件时返回 `no_media_found`；所有文件都不能处理时返回 `nothing_to_convert` 与逐个原因，不请求确认。部分文件不能处理时，其余文件照常执行，结果列出被拒绝和被跳过（`already_target`）的文件。
- AC-AGENT-03-5: 执行使用现有的转换队列、处理计划与安全输出：遵守一次运行一个任务、磁盘空间检查、自动编号、「结果不变小则不保存」，永不修改输入文件。Agent 发起的任务出现在转换页面的队列中，用户可以在页面上取消。Agent 指定的输出文件夹只用于这次任务，不改变页面的输出设置和最近文件夹列表。
- AC-AGENT-03-6: `get_media_tasks` 返回任务 id、任务类型、状态（`queued`、`running`、`succeeded`、`skipped`、`failed`、`cancelled`、`interrupted`、`input_changed`）、阶段、进度百分比、速度、剩余时间、输入与输出体积、警告、跳过原因或错误码，以及由 Agent 还是用户发起。Agent 发起的任务返回输入与输出的绝对路径；用户在页面上发起的任务只返回文件名和所在文件夹名。排队和运行中的任务不视为完成。应用重启后仍能查到历史任务。
- AC-AGENT-03-7: 在 Windows 与 Apple 芯片 Mac 之外的平台，所有媒体工具都返回 `platform_unsupported`，并说明支持的平台；不读取文件、不弹确认、不生成卡片。「只读」档位下的写入工具仍先返回 `read_only`。
- AC-AGENT-03-8: 主进程的 Agent 媒体通道只接受受信任的主窗口。现有通道继续不接收路径、不返回路径（AC-ENGINE-07）；只有 Agent 专用通道可以接收路径，并返回 Agent 任务的路径。

#### 边界与异常

- 第一次使用时需要校验引擎并探测编码器，检查阶段最长 90 秒，超时返回 `busy`，提示稍后重试，不留下任务。
- 队列已满（500 条且没有可清理的已结束条目）时，未加入的文件在结果中标为 `queue_full`。

## 约束

- 工具说明用英文（面向模型），参数用严格的 zod schema；外部工具只在 `catalog.ts` 定义一次。
- 执行时复用 engine 的队列、计划和输出，不另建一条执行路径。
- 日志与错误信息继续按现有规则脱敏；活动记录不保存媒体标题等标签内容。
