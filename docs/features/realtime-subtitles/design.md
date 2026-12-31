# 实时字幕技术路线（方案 A）

> 日期：2026-12-31 · 基线：`v0.6.0` / `1b19ba3d`
> 状态：**技术路线草案，尚无代码或真机验证**。需求与优先级见 [requirements.md](requirements.md)。实现 Agent 应在 I0 完成实测后补充细化设计与任务，不照搬本文件中的示意类型/路径。
> 目标：将系统播放音频连续送到专用 ASR，按已确定字幕进行独立文本翻译，低延迟显示在桌面；按合理的模块边界接入 FusionKit，既保留现有体验，也能按需替换 ASR/翻译供应商。

## 1. 选型与现状

### 1.1 供应商事实（2026-12-31 查阅官方文档）

| 能力 | qwen-audio-4-asr-streaming（本期） | qwen-audio-4-asr（非实时） |
| --- | --- | --- |
| 调用 | WebSocket 双向连续音频 | 完整短文件、HTTP/SSE 输出 |
| 输入 | 音频，不接受画面 | 文本、图片、视频、音频 |
| 识别 | 153 个语种，含日语；实时增量和终稿、上下文与热词 | 153 个语种，短文件转写，分角色及视觉上下文能力 |
| 说话人 | 实时分角色为邀测；正常识别不依赖它 | 支持分角色 |
| 计费（国内北京） | ¥0.00025/秒，¥0.90/h | ¥0.0002/秒，¥0.72/h |
| 计费（国际站新加坡） | $0.00005/秒，$0.18/h | $0.00003/秒，$0.108/h |

非实时 ASR 即便开启 SSE，也不是持续上传实时流的接口，不采用它滚动反复重传短音频来模拟直播。流式 ASR 仅识别，不把「153 种语言」理解成 153 种跨语言翻译能力。截图式视觉上下文与实时说话人能力并不是全部由同一开放 API 提供；不依赖未开放的功能，也不将分角色标签理解成分离音轨。

文本翻译初始选用 `qwen-mt-flash`（输入 ¥0.70/M Token、输出 ¥1.95/M Token，国内北京）；支持日中互译、单轮、术语/翻译记忆/领域提示，支持增量流式输出。国内模型页当前为 60 RPM、35,000 TPM；实际配额须以账户与地域为准。

可选对照是 `qwen3.8-livetranslate-flash-realtime`，原生同传并可传入图像，但其计费、服务契约和优化目标不同。不属已选方案，I1 不接入；若后续对复杂混音或翻译连贯性比较，使用相同音源实测并分别计费，而不是宣称哪种一定更准确。

### 1.2 现有代码与可复用边界

已只读检查目标分支，以下路径存在；设计复用点仍需后续工程探针。

| 现有位置 | 发现 / 建议 |
| --- | --- |
| `docs/TODO.md`、`src/lib/legacy-storage-cleanup.ts` | v0.5.0 已移除旧实时字幕与音频工具设置；新能力以独立命名空间新增，保持旧键清理，不复活旧存储或依赖旧工具 |
| `electron/main/audio-recorder/source.ts` | `PcmFrameSource` 已提供 start/stop、约 100 ms PCM block 单监听及结束回调；探针复用帧源而非复用整套录制文件/编码流程 |
| `electron/main/audio-recorder/host.ts`、`pcm.ts`、`src/audio-recorder/contract.ts` | 独立隐藏窗口、专属 session、仅自身顶层 frame 的 IPC 校验；Float32 交错采样，录音目标 48 kHz/双声道。可复用安全采集及 PCM 校验思路，不能直接把录音格式发给 ASR |
| `docs/features/audio-recorder/design.md`、`docs/features/screen-recorder/design.md` | 已具系统音频平台适配（Windows，macOS 14.2+）、暂停/关闭、录制控制条等。录屏另有画面采集；实时字幕不需要它的编码、文件或屏幕请求 |
| `electron/main/screen-recorder/overlay.ts` | 独立透明窗口、安全 preload、防导航、不抢焦点等可参考；录屏的区域/控制窗口职责不同，不能直接把它的状态机作为字幕窗 |
| `src/store/useModelStore.ts`、`src/pages/Setting/components/ModelConfig.tsx` | 文本模型档案目前有 agent/taskExecution 分配；实时字幕读取独立的翻译选择，不覆盖其它角色。ASR 是新的长连接协议，不能假装成普通文本模型档案 |
| `electron/main/ai/model-runtime-client.ts`、`adapters/chat-completions-adapter.ts` | 现有通用文本客户端可在协议兼容时复用。Qwen-MT 专用字段需薄适配/探针；仅用普通聊天请求不保证可调用 |
| `electron/main/network/runtime.ts`、`proxy-resolver.ts` | 现有主进程网络设置、代理解析和 HTTP(S) agent 应沿用；WebSocket Upgrade 使用同一代理策略的可行性待验证 |
| `electron/main/subtitle-studio/`、`src/subtitle-studio/`、[工作台架构](../subtitle-studio/architecture.md) | 工作台有稳定 cue、原文修订与未复核翻译轨、导出契约；I2 显式交接最终字幕，不把直播每条临时事件写入工作台文档 |
| `src/translation-knowledge/`、`electron/main/translation-knowledge/`、[资料 v2](../knowledge-v2/architecture.md) | 复用已选资料、版本快照、术语匹配和冲突处理；ASR 热词、MT 术语和普通 LLM 提示词分别适配，避免整库发送 |

项目实际为 Electron 41.10.6 / React 19 / TypeScript，使用 Vite、Tailwind 4、Zustand、i18next、zod、Vitest/Playwright。项目历史以 pnpm 构建，避免引入未经批准的新依赖。基线 `package.json` 未声明直接的 WebSocket 客户端依赖；I0 验证已有/运行时传输能否同时满足鉴权请求头、二进制桥接、代理和取消。如果确需新依赖，说明原由与打包安全影响后请用户确认，再按项目规则使用 pnpm，不依赖传递依赖或自行升级锁文件。

## 2. 推荐架构与所有权

```mermaid
flowchart TD
  A["用户显式开始 / 权限"] --> C["主进程会话管理"]
  S["系统播放声音（独立隐藏采集宿主）"] --> P["PCM 规范化、时间映射、有限队列"]
  P --> W["ASR WebSocket 适配器（百炼）"]
  W --> R["事件归并：临时句 / 最终句"]
  R --> H["会话字幕仓库（内存/有限历史）"]
  R -->|"仅最终句、且开启翻译"| T["翻译调度 + 术语匹配"]
  T --> M["Qwen-MT / 用户选定文本适配器"]
  M --> H
  H --> U["工具页 / 置顶字幕窗"]
  H --> E["显式复制 / I2 导出与工作台交接"]
  C --> B["预算、心跳、失联处理、停止"]
  B --> P
  B --> T
```

- **主进程**是会话、计费、音频网络发送、翻译调度和资源释放的唯一权威。Renderer 页面/Zustand 只承载设置草稿和只读投影；视图重载读取快照 + 后续增量，不重启网络会话。
- **隐藏采集宿主**只负责采集与 PCM 帧发送；不持有 ASR Key、不发外网请求，不读文件。复用底层采集能力时保留独立 session / preload / 发送者校验，禁止使用音频录制的通用公开 IPC 作为裸 PCM 网络通道。
- **ASR 适配器**、**翻译适配器**各自描述能力、支持地区、价格单位、限流、接入契约和错误分类。调用接口、渲染 DTO 和持久化/导出 DTO 分离，不将第三方原始 JSON 直接渲染。
- **置顶字幕窗**本身不拥有会话生命周期、API Key 或系统采集权限。只接收受信任会话的快照/字幕增量、显示状态，窄白名单允许用户的显式暂停/停止等操作。

拟议目录（命名由实现 Agent 查实项目路由和约定后调整，以下是新建候选，不是现存代码）：

| 位置 | 职责 |
| --- | --- |
| `src/realtime-subtitles/` | 共享类型、zod 契约、事件归并纯逻辑、计费公式、渠道 |
| `electron/main/realtime-subtitles/` | register/dispose、session service、帧源适配、ASR transport、MT scheduler、budget、overlay |
| `electron/preload/realtime-subtitles-api.ts` 等 | 主窗口受控 IPC、事件订阅、channel-policy；另给字幕窗最小专用 bridge |
| `src/pages/Tools/Subtitle/RealtimeSubtitles/` | 工具详情页、会话控制、历史与高级设置，复用既有工具布局 |
| `src/store/tools/realtime-subtitles/`、`src/locales/` | 非敏感偏好、四语文案 |
| `test/realtime-subtitles/` | 事件 fixture、假 ASR server、假 MT、Electron mock 与真机验收记录 |

工具注册检查 `src/pages/Tools/_shared/toolMeta.ts`、`src/constants/router.ts`、`src/pages/Tools/index.tsx`、`src/App.tsx`；主进程注册/退出与 preload 入口同时复核。初始化失败不阻塞其他工具，退出仅释放自有资源。

## 3. 音频采集和时钟

1. I0 先验证现有 `PcmFrameSource` / `HostFrameSource` 是否能被封装为实时字幕独立 source（具体宿主/handler 与进程所有权需查实）。当前设置单个 block listener 会替换前一个，且特定 session 的 handler 是独占的；不能简单在录音实例上再挂第二个 listener。首期由统一采集租约/互斥策略隔离实时字幕与另一录制会话；获取租约与错误释放都测试。不要通过轮询录音生成的 WAV/MP4 文件实现低延迟。
2. 系统音频默认只取系统轨，不混麦克风；设备选择和 per-app capture 不作首期承诺。系统混音可能包含通知、聊天、游戏语音，开始前明确说明。对平台导致的空流、输出设备切换、权限丢失检测并提示；禁止因采集失败偷偷改麦克风。
3. Frame pipeline：Float32 interleaved → mono（按实际声道处理，测试左右抵消等）→ 低通/有状态重采样至 16 kHz → clamp/saturate 转 PCM signed 16-bit little-endian → 约 100 ms 二进制帧（16k × 0.1 × 2 = 3200 bytes）。与厂商示例对齐，不在每个块独立重采样而累计丢/重采样点。验证 44.1k/48k、实际块长不齐、重连、设备采样率改变，估算长期漂移。单路数据约 32 KB/s（不含协议开销）。
4. 时间映射：以一次用户会话的单调时钟为零点，包含暂停和连接中断，保存每个发送任务 epoch 和帧索引 → 会话时间的映射。供应商 begin/end 相对本任务音频起点；将它们映射回会话，非连续帧不能单纯套一个固定 offset。缺失帧/无效时间显式 gap；只在已证实连续的音频跨度内插值。用户暂停时不发送静音补齐，只建立下一段的映射。绝不拿译文生成时间做字幕起止或把它当视频进度。
5. 内存队列需有界（建议音频队列不超过 1～2 s、字幕可见窗口有限、最终历史按条数/字节限额，I0 后定值）。WebSocket 堆积达到阈值立即停止继续填队列，短抖动可丢弃过旧帧并标出 gap，长断线进入显式中断；应用不应追赶几分钟前的积压导致“实时”字幕滞后。避免默认重传已发送但未知 ACK 的音频；重复送会重复收费、重复字幕。长静音应按服务商策略退出/重连或在允许情况下按预算保活，不能为了维持套接字无限计费。没有可靠语音检测前不采用 aggressive 本地 VAD 跳过弱声；音乐/耳语场景要保留对照。

## 4. ASR 协议与事件归并

### 4.1 接入契约

官方 [WebSocket API](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-api) 与 [客户端事件](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-client-events)、[服务端事件](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-server-events)。北京业务空间端点示例 `wss://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference`；新加坡 `wss://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference`；使用对应地域的 Key/WorkspaceId，鉴权放握手 Header，WSS/TLS 验证保持开启。不要把 Key 塞进 URL 查询串或字幕页，不能用 Renderer 的普通浏览器 WebSocket 假装支持自定义鉴权头。

建议初始参数（精确范围与当前账号支持以官方协议和 I0 返回为准）：

```json
{
  "header": { "action": "run-task", "task_id": "<uuid>", "streaming": "duplex" },
  "payload": {
    "task_group": "audio",
    "task": "asr",
    "function": "recognition",
    "model": "qwen-audio-4-asr-streaming",
    "parameters": {
      "format": "pcm",
      "sample_rate": 16000,
      "language_hints": ["ja"],
      "intermediate_result_enabled": true,
      "disfluency_removal_enabled": false,
      "speaker_diarization_enabled": false
    },
    "input": {}
  }
}
```

- 默认模型、默认语言与授权地域明确；自动语种模式不传 language_hints。初始 VAD 以厂商默认及真实素材对照，官方断句静音默认 800ms，允许 200～6000ms；缩短仍可能过切、延长则更晚翻译。语言提示与热词不等于强制每句该语种。
- 顺序：connect → run-task → 等 task-started → 按实时速度持续二进制帧、同时接收 result-generated → 停止发送输入 → finish-task → 等 task-finished 或有界超时 → close。不能收到首句后当任务结束。启动期间不排队无限音频；每次重新连接、主动暂停/恢复或供应商会话到限均创建新任务 ID。
- `speaker_diarization_enabled` 仅在明确具备邀测权限后才允许选择。与 `disfluency_removal_enabled` 不能同时开启；UI 不出现不可用的默认开关。即使提供 speaker_id，也仅是当任务内标签，跨任务身份不可推断。不能承诺只听主播。热词按能力探针启用，优先即时词，必要时显式预编译。首次避免额外云端持久词表。
- 运行中若需更新上下文，官方支持 `continue-task`；I1 优先会话固定设置，选择变更明确在下次任务生效。识别传入的上下文/热词上限按文档校验，不能利用润色 prompt 作为替代翻译 API。

### 4.2 事件和字幕标识

- 读取 `payload.output.sentence.text`。不重复读取兼容的 `payload.output.output` 和拼接文本；`heartbeat=true`/sentence_id=0 忽略；`stash`（下一句暂存）只做预览，不追加正文；`sentence_end=true` 表示当前句结束，不表示任务结束。
- 归并键 = (sessionId, taskId/epoch, sentence_id)。初始预览更新该 ID；最终句一次 commit，旧 epoch、重包、已最终句迟到的 partial 不改变已提交内容。真正同一短句被两次发言时是两个 ID，不按文本内容全局去重。若服务端确实给最终修订，I0 确认协议后定义显式新修订与译文失效；不猜测。
- word/segment 时间戳需校验有限、非负、区间有效及原始文本关联，非法/缺失值标记未知。partial end_time 可为 null；不用临时 end_time 冒充最终。可保存供应商确认的语言标签；未知语言交给自动识别或明确设置。输出顺序按本次采集时间/序号，而不是翻译完成顺序，允许真实重叠。
- 应用内部只收最小 DTO（示意）：

```ts
type LiveCue = {
  id: string             // 稳定的应用身份，不用数组下标
  taskEpoch: number
  sourceRevision: number
  beginMs: number | null // 本次采集时间
  endMs: number | null
  source: string
  status: 'partial' | 'final' | 'interrupted'
  sourceLanguage?: string
  speakerId?: string     // 仅当有凭据且限定 taskEpoch
  translation?: {
    sourceRevision: number
    language: string
    state: 'queued' | 'running' | 'done' | 'failed' | 'skipped'
    text?: string
  }
}
```

`sessionId/epoch/sequence` 隔离所有副作用；在提交前复核活动身份及源修订，ASR/MT 失败错误文本按现有 provider 分类、安全裁剪，不将未可信 HTML 渲染。

## 5. 实时文本翻译

### 5.1 模型与请求

Qwen-MT [官方使用指南](https://help.aliyun.com/zh/model-studio/machine-translation) / [模型价格与限流](https://help.aliyun.com/zh/model-studio/qwen-mt-flash)。北京地区 OpenAI 兼容 endpoint 示例 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions`。专用模型要求 `messages` 只有一条 user 内容，并使用顶层 `translation_options`（OpenAI SDK 为 extra_body），不支持普通 system message 与多轮历史。建议在现有通用网络代理/鉴权与错误归类上单独实现窄 MT adapter；优先复用通用 HTTP transport，但需检查它是否允许正确字段及返回形状。普通任务 LLM 作为用户显式选择的第二种 adapter，遵循对应 profile 价格、上下文和 JSON/纯文本响应，绝不在专用 MT 调用失败后自动切换。

示意请求（没有实际凭据）：

```json
{
  "model": "qwen-mt-flash",
  "messages": [{"role": "user", "content": "<本次待翻译的定稿原文>"}],
  "translation_options": {
    "source_lang": "Japanese",
    "target_lang": "Chinese"
  },
  "stream": true,
  "stream_options": {"include_usage": true}
}
```

翻译术语 `terms`、翻译记忆与 `domains`（当前领域提示需英文）按模型支持参数传入。简中/繁中等语言映射、术语格式和增量 usage 是否返回，I0 验证。不能把几轮前文直接拼进 messages 待译正文，否则模型会重复翻译已经显示的内容；专用 MT 使用已确认且有用的术语/翻译记忆、领域提示。若需要自然跨句指代或自定义输出协议，用支持这种输入的通用 LLM adapter 做对照。资料库选项冻结版本并显示传输范围，按命中与预算裁剪；不自动联网补词。用户语种/译文提示不要进入系统消息冒充模型支持。

### 5.2 调度策略

- 默认只翻一次 final。以 (sessionId, cueId, sourceRevision, targetLanguage, modelProfile, knowledgeSnapshot) 为幂等**本地**键；同文不同句不混淆。首先显示日文临时与最终稿，译文在对应位置异步填入，切换显示不再次请求。
- 单句优先低延迟。在句子过短、每分钟超过限流或排队时，可以在短等待窗口内（建议 300～800ms，从首个待翻句计）合并相邻同语境短句。合并后的单元有明确 member cue IDs 和整体时间窗口；MT 纯文本不能保证逐句分隔/对齐，不强行按字符或换行分摊译文，显示/导出使用整组译文或采用可靠多项协议的通用 adapter。不要将批中其它句的翻译误填回任意一条。
- 以账户 RPM/TPM 和延迟目标限制并发（起步 1～2 路、令牌桶、有限 pending 队列）；若前句上下文尚未确定则不并行依赖它，必要时短窗串行。每个请求带最大输出/可用额度与取消令牌；专用 API 不支持某种 output cap 时不得声称硬预算已保障，改用合法约束、保守预留或提示不能严格控制单次费用。
- 计费用量与结果分别接收，partial translation 按 delta 处理，仅在同一 revision 仍有效时显示；翻译最终稿以返回确认/完整结束为准，失败可回退待翻/原文显示，不能把残缺当成功。
- 背压时优先最新直播字幕，老队列可标记 deferred/skipped 供用户手动补齐，保持源稿完整。按节流等待，不无限自动补齐旧历史。对 429/短暂断线有限重试、退避和 jitter；断线后计费未知的请求不自动重发，保留未知账目与显式重试选项。401/403、无配额、模型/地域不符停止对应服务并提示。
- 不为每次切换文本显示、每个 ASR partial、或重复 provider 包重新翻译。低延迟与成本以接收真实直播流的实际测量取舍，不照搬批量字幕翻译几十句并发的配置。

## 6. 生命周期、UI 与持久化

主进程建议状态：`idle → configuring → starting → running ⇄ paused → stopping → ended`；运行中可有 `reconnecting`/ `asr_only_degraded` / `budget_limit` 等明确子状态，区分 ASR 和翻译是否在运行。错误为可恢复或终止；stop 幂等。在每个 async 回调检查所属 session + epoch，避免已停止的旧连接复活。暂停切断发送、停止新翻译；继续必须重获有效租约与预算，之前未提交/未知请求不默认重放。

退出/关闭/休眠顺序：先停止从源头采集及新任务派发，随后有界 drain、finish-task/close，取消翻译和定时器，释放采集宿主与 IPC 监听、窗口、全局快捷键、网络 lease、powerSaveBlocker；不得阻塞系统退出等待无界网络。页面切换仅退订；历史/窗口重连通过快照 + event revision 恢复显示。正常关闭窗口默认 stop；明确隐藏与关闭的差异。运行标识与停止入口跨导航仍可见（参考录音/录屏胶囊，但状态不混用）。

UI 参照 `.agents/skills/fusionkit-ui-design/SKILL.md` 和 `.agents/skills/fusionkit-pitfall-guard/SKILL.md`，主要流程保持轻量：
- 首次配置 ASR region/key/workspace 与独立 translation profile；测试连接需用户主动，可用非敏感短音频探针并提示可能收费，不能用麦克风做隐形“测试”。运行中锁定该次服务与计费选项，变更明确下次生效。
- 工具页当前字幕/历史区占主要空间，状态行展示来源、ASR/译文延迟、累计时间与费用、模型、降级/排队状态；高级热词、预算、外观等不挤主要操作。历史用分页/虚拟列表，显示层对高频 update 合并，同一 pending 行替换，不逐帧全量刷新。
- 字幕窗安全配置参考现有 overlay：独立透明窗口、sandbox/contextIsolation=true、nodeIntegration=false、禁新窗口/外部导航、事件 sender 严格校验；可调整位置、尺寸、外观，点击穿透下仍能从主窗口/明确快捷键恢复交互。多显示器/DPI/全屏 Spaces 进行真机验证，不能默认 Electron 置顶就覆盖全部应用。仅传本会话字幕与必要展示设置；不传真实 Key、PCM、provider 原始异常或任意 IPC。
- 默认临时历史仅在内存保持本会话，结束页仍可复制，下一会话/退出/用户清除时按明确策略释放。文本、时间标记与费用元数据设置上限；长历史超限时提前提示/提供导出途径，不悄悄无限积累。I2 显式保存最终 cue 才使用受控磁盘/原子发布，防覆盖；不记录原声。可先通过受控 SRT/VTT 中转复用工作台 importer，再评估直接适配器；保留未复核译文与缺少音频源的诚实语义，不伪造媒体来源、时长、时间戳或已审校标记。
- 密钥设置留在本机的受控模型凭据边界，主进程解析，Renderer 仅展示遮蔽信息与“已配置”状态。不要把密钥放入历史、日志、导出或新一轮 legacy cleanup 的旧键。分离非敏感偏好/任务 metadata；若凭据方案需迁移或安全存储能力不可用，给明确方案，不降级为明文日志。默认无服务器采集/遥测。

## 7. 计费与预算控制

当前价格来源：[国内百炼](https://help.aliyun.com/zh/model-studio/model-pricing)、[国际 Model Studio](https://www.alibabacloud.com/help/en/model-studio/model-pricing)、[Qwen-MT-Flash](https://help.aliyun.com/zh/model-studio/qwen-mt-flash)，查阅 2026-12-31。以账户当前地区与实际账单为准，不写死汇率或假定赠送额度已到账。

- ASR streaming 国内 ¥0.00025/秒；国际站新加坡 $0.00005/秒；国内账户新加坡区域人民币表 ¥0.000365/秒（不同计价表，不混算）。国内北京免费额度 36,000s（符合条件时 90 天，国际站新加坡另有当地政策）；不是每月续领。在每个 ASR task 内从音频起点至最后有效句尾按秒取整，包含片头/句间静音，末尾静音不计；不能把所有静音都从账单扣除。
- `qwen-audio-4-asr-streaming` 的 `payload.usage.duration` 为 task 内累计计费秒数；优先读该字段，不与 `payload.output.usage` 叠加，不把每个事件的累积值再相加。总额为各独立 task 的最终/最大确认用量之和；未成功收尾保留待核算时长。供应商返回的 context input_tokens 不是 ASR 音频计费 Token。
- MT 输入/输出按 Token（含术语、域提示、翻译记忆等）分别统计；国内 Qwen-MT Flash：¥0.70/M + ¥1.95/M。例：1h 计费 ASR 3600×0.00025 = ¥0.90；翻译合计 20,000 input + 12,000 output → ¥0.014 + ¥0.0234 = ¥0.0374；合计 **¥0.9374/h**，非真实直播实测，也不包含重复请求、其他模型/上下文成本。2h 约 ¥1.87、60h 约 ¥56.24 仅按这组假设。只转写 2h=¥1.80，60h=¥54。
- 同时维护 session 内 `confirmed`（服务回执换算）、`reserved`（在途请求保守预留）、`unknown`（发送过但未知结算）三桶。每批旧、新请求的 reservation 必须原子检查；ASR 可按下一批帧（取整及已发未确认秒数保守）累计预留，MT 发送前按可约束的 input+maxOutput 预留；用回执结算并释放余额。未知计费不当作零释放，不因超时自动重发/增加预算。估算不能替代最终计费明细。
- 到预算/时长上限先阻止新音频或相应 MT 请求，有界停止；预算不够的情况下不得静默换服务/自动充值；显式修改上限后由用户主动恢复。用户所见币种与地域一致，禁止把美元数值与人民币直接相加。模型定价配置应有版本/日期、可更新，缺少价格时明确未知，预算保障要阻止未知价格的自动调用或要求明确选择可承担的范围；不要宣传为服务商账户硬消费限制。

## 8. 开发与验证路线（建议）

| 批次 | 主工作 | 出口标准 |
| --- | --- | --- |
| I0 | 本地 PCM 探针及安全边界，假 ASR server → 真机短日语流（授权后），验证 WebSocket headers/proxy、task 时长/静音/限流与 timestamps；Qwen-MT 最小独立调用；采集宿主所有权与 overlay 最小原型 | 保存脱敏的真实事件顺序/字段样例、各平台差异、费用与延迟估算。确认协议、接入方式、是否需要新依赖，更新本设计；未获授权则只完成离线探针并记录待验证 |
| I1a | 共享契约 + 主进程会话、租约、流式 ASR、归并、时钟、预算与重连；模拟输入/假网络可全流程运行 | 纯逻辑/集成测试覆盖生命周期、部分/终稿、时钟、异常及无付费断点 |
| I1b | 译文适配与调度、热词/用量、工具页/字幕窗、状态、偏好、四语与可访问性 | 真正 Electron 跑通字幕窗从系统音频到双语；验证实际运行、无焦点打扰、预算与停止 |
| I1c | Windows 真机典型视频与直播、混音/耳语/静音和网络受限对照，60min 稳定性、与现有工具隔离回归 | 记录 CER、延迟 P50/P95、漏句/误出字、术语/译文质量、请求/时长/成本、资源和已知限制；按需求标准判定，不只看截图 |
| I2 | macOS 14.2+ 采集和 overlay 真机验证，正式资料集快照、可选导出/工作台交接（按优先级） | 真机授权、跨屏及会话导出往返；保持既有工作台数据契约与用户主动保存边界 |
| I3 | 分角色正式可用后，针对混音做对照、尝试可选人声增强/单应用采集 | 用同一真实素材跨模式对照；保留原声不失真、不宣传“AI 自动去掉所有游戏声音” |

### 8.1 自动化验证建议

- **无 API Key 默认跑通**：假 WebSocket 通过固定 fixture 发出 duplicate/partial/final/heartbeat/stash/task-failed/task-finished、异常顺序、断线/超时、重复 usage、旧 epoch 消息；假 MT 返回晚到、重复、空值、429、断流。注入可控时钟、PCM 样本和计费模型，测试断点、旧回调与预算 reservation。不得用合成音调识别结果作为真实语音质量结论。
- 采集与 PCM：有状态采样、毫秒映射、暂停/恢复、丢帧、设备拔插、重新采样、无麦克风。确认卸载后无网络、无音频、无进程/窗口泄漏；检查普通页面无权触发内部宿主通道、远程网页与字幕恶意内容不执行。
- UI：实际 Electron 的截图与 interaction 测试，主题/窄窗口/真实音量/浮窗切换/错误状态/语言；遵守项目中关于 preload loading、测试窗口与进程清理的约定。新增 i18n 文案更新 `zh / en / ja / zh-Hant`；`pnpm exec tsc --noEmit`、`pnpm run i18n:check`、`pnpm run pretest` 和针对该功能的 Vitest/Electron 测试。既有录音/录屏/字幕工作台/网络模型配置选相关回归；不要为了增加测试通过率修改旧产品行为。
- 真实媒体对照：同一合法使用的音源、同一音量/地区/网络，至少测试原文和双语，日志记录必要的时间/usage 且不保存原始私密音频。按场景统计 ASR 文字准确性、漏句、误出字、语言/术语、译文人工质量、首字/定稿/译文端到端延迟以及 p50/p95、稳定 60 分钟时 CPU/内存/网络/队列。仅在获得费用与素材上传授权后测试真实服务，先短样本再长测试。

### 8.2 I0 必须确认的未知项

1. 账户/地域/Key/WorkspaceId 实际开通及 qwen-audio-4-asr-streaming 可调用；语言提示与热词的 153 语种/实际接口枚举差异，分角色邀测默认关闭。
2. WebSocket 在目标 Electron runtime 的鉴权、代理、TLS/握手支持与打包；供应商任务/单连接真实时长或音频大小上限、静音超时、close/finish 回执及安全重连间隔。官方 64K 输入/1M 上下文不等于能无限保持一小时连接。
3. 与录音/录屏宿主的 handler、listener、系统采集租约互不覆盖；设备切换、系统权限、Windows/macOS 实机可用性与浮窗边界。
4. 当前 Qwen-MT 请求体、简/繁中语言映射、术语、流式 usage、最大输出约束及实际频率限制；多句有明确时间分组而非猜译句边界。是否满足建议延迟/成本由实测决定。
5. 资源预算与失败策略（队列、历史、长静音、断线、过载、未知收费）经 fault injection 后确定，不允许以“实验性实现”省略停止/权限/隐私。若需更新固定产品范围或引入依赖，先记录原因并待确认。

## 9. 参考资料

- [Qwen-Audio-4-ASR-Streaming 模型](https://help.aliyun.com/zh/model-studio/qwen-audio-4-asr-streaming)
- [Qwen-Audio-4-ASR 非实时模型](https://help.aliyun.com/zh/model-studio/qwen-audio-4-asr)
- [百炼语音识别概述（模型与语种）](https://docs.bailian.console.aliyun.com/zh/model-studio/asr-model)
- [实时语音识别使用指南](https://help.aliyun.com/zh/model-studio/real-time-speech-recognition-user-guide)
- [WebSocket API](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-api) / [客户端事件](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-client-events) / [服务端事件](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-server-events)
- [Qwen-MT API 与能力](https://help.aliyun.com/zh/model-studio/machine-translation) / [Flash 模型价格及限流](https://help.aliyun.com/zh/model-studio/qwen-mt-flash)
- [国内计费](https://help.aliyun.com/zh/model-studio/model-pricing) / [国际计费](https://www.alibabacloud.com/help/en/model-studio/model-pricing)
- [LiveTranslate 对照方案](https://help.aliyun.com/zh/model-studio/qwen3-5-livetranslate-flash-realtime)
- FusionKit：[录音设计](../audio-recorder/design.md)、[录屏设计](../screen-recorder/design.md)、[工作台整体架构](../subtitle-studio/architecture.md)、[翻译资料 v2](../knowledge-v2/architecture.md)、[日语 / ASMR 需求](../studio-japanese-asmr/requirements.md)。

文档阶段仅完成官方 API 资料和分支代码/设计核查，没有调用付费模型、发送音频、搭建原型或修改运行时代码。后续 Agent 先补 I0 证据与明确决策，再按分期实现；验收结论必须对应实际运行环境与可复现证据。
