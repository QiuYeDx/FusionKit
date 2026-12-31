# 实时字幕设计（定稿）

> 日期：2026-12-30 · 目标分支：`v0.6.0` · 基线：`f3bfc40c`
> 状态：**I1 已实现，I2 完成了导出、送入字幕工作台和术语带入**；真实服务和真机表现待用户验收（§12.3）。需求与验收条目见 [requirements.md](requirements.md)。
> 本文取代原来的技术路线草案；与草案不同的地方集中写在 §2，实现结果与未验证项写在 §12。

把电脑正在播放的声音连续送到阿里云百炼的流式识别，用最终句单独翻译，显示在桌面置顶字幕窗里。识别和翻译是两条独立的链路，翻译慢或失败不影响识别。

## 1. 官方接口核实（2026-12-30 逐页查阅）

| 项目 | 核实结果 |
| --- | --- |
| 识别模型 | `qwen-audio-4-asr-streaming`，北京、新加坡可用。官方推荐用于“会议、课堂、字幕等持续转写” |
| 协议 | `run-task` → 等 `task-started` → 二进制音频帧，同时收 `result-generated` → `finish-task` → 等 `task-finished`。每个任务一个 UUID，同一连接可串行复用，失败后必须换连接 |
| 端点 | `wss://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference`，新加坡把地域换成 `ap-southeast-1`。错误码文档写明旧域名 `dashscope.aliyuncs.com`、`dashscope-intl.aliyuncs.com`“现有域名仍可正常使用”，推荐迁到专属域名 |
| 鉴权 | 握手请求头 `Authorization: Bearer <key>`；无效时握手返回 401/403 |
| 中间结果 | 默认关闭，必须传 `intermediate_result_enabled: true` |
| 结果字段 | 正文只读 `payload.output.sentence.text`；`sentence_end=true` 是一句结束；心跳 `sentence_id=0`；`stash` 是下一句的暂存预览，空的 `stash` 表示清除预览 |
| 时间 | `begin_time`、`end_time` 相对本任务的音频起点，毫秒；中间结果的 `end_time` 可能为空 |
| 静音 | 不传 `heartbeat: true` 时，持续静音也会超时断开；超过约 23 秒不发数据同样会断开 |
| 断句 | `max_sentence_silence` 默认 800 ms，范围 200–6000；`multi_threshold_mode_enabled` 默认关闭，用来防止一句切得过长 |
| 热词 | `vocabulary` 是“词 → 权重”对象，普通权重 1–5，建议从 4 开始，合计最多 2000 个。含非 ASCII 字符的词最多 15 个字符，纯 ASCII 的词按空格最多 7 段 |
| 时长 | 使用限制表只对 3.x 流式模型写“不限”，**没有列出 4 的上限**。所以设计按“服务端随时可能结束任务”处理 |
| 限流 | 识别 1200 RPM、200 并发；`qwen-mt-*` 60 RPM，北京 flash 35,000 TPM |
| 识别计费 | 只按音频时长：从起点到最后一个有效句尾，四舍五入到秒，含开头和句间静音，不含末尾静音。`payload.usage.duration` 是任务内累计值，不能相加 |
| 翻译 | `qwen-mt-flash` / `-lite` / `-plus`，OpenAI 兼容的 `chat/completions`，只能有一条 user 消息，配置放顶层 `translation_options`（`source_lang`、`target_lang`、`terms`、`domains`、`tm_list`）；领域提示只支持英文；支持 `max_tokens`；输入上限 8192 Token。繁体中文为 `Traditional Chinese` |

价格（中国站价目表，人民币）：

| 地域 | 识别 | mt-flash 输入 / 输出（每百万 Token） | mt-lite | mt-plus |
| --- | --- | --- | --- | --- |
| 北京 | 0.00025 元/秒（0.90 元/小时） | 0.7 / 1.95 | 0.6 / 1.6 | 1.8 / 5.4 |
| 新加坡 | 0.000365 元/秒（1.314 元/小时） | 1.174 / 3.596 | 0.881 / 2.642 | 18.055 / 54.09 |

免费额度只有北京有（识别 36,000 秒，翻译 100 万 Token，90 天内）。国际站账户按美元结算，界面注明以账单为准，不做汇率换算。

**没有核实的**：真实账户下旧域名能否调用这个识别模型、单个任务的真实时长上限、简繁输出质量、真实延迟。这些要用户自己的 Key 才能测，见 §12。

## 2. 与草案不同的地方

| 草案 | 定稿 | 原因 |
| --- | --- | --- |
| 必须填 WorkspaceId | 业务空间 ID 选填。填了用专属域名，不填用旧域名 | 官方说明旧域名仍可用；少一个必填项，首次配置更容易 |
| 没有声音时靠心跳维持 | 仍传 `heartbeat`；连续 30 秒几乎无声（低于 −70 dBFS）就正常结束任务，转为“等待声音”，听到声音再开新任务，并补上触发前的声音 | 句间静音会计费。暂停视频几十分钟再继续，靠心跳会把这段全部算进账单。阈值接近数字静音，不会跳过耳语 |
| 暂停时保留采集 | 暂停时连采集窗口一起关掉，继续时重新打开 | “暂停不发送音频”由“根本没有在采集”保证，最简单也最可信 |
| 到达上限后结束会话 | 到达时长或预算上限时**暂停**并说明原因，提高上限后可以继续同一场 | 结束会丢掉已有字幕的上下文；暂停同样不产生费用 |
| 与录音、录屏互斥 | 不互斥，但采集彼此独立：各自的隐藏窗口、各自的会话分区、只认自己窗口的消息 | 草案担心的是共用同一分区时，后一个会覆盖前一个的授权处理函数。分开之后互不影响，用户可以一边录屏一边看字幕 |
| 翻译流式输出 | 一次性返回 | 直播单句很短，流式省不了多少时间，还会让译文闪动，并多一种“半截译文”的失败状态 |
| 首句后固定等 300–800 ms 合并短句 | 不固定等待。只在请求已经排队时，把相邻的短句合成一个单元 | 平时每句都不多等；忙时自然合并，省请求数 |
| `tm_list` 传前文 | Qwen-MT 不传前文；选“任务模型”翻译时带最近 3 句 | 官方定义 `tm_list` 是风格示例，把前文放进去可能让译文重复旧内容，没有真实数据前不默认打开 |
| 断句全用厂商默认 | `multi_threshold_mode_enabled` 打开；静音阈值默认仍是 800 ms，可选 500 / 800 / 1200 | 直播常常连续说话加背景音乐，没有长停顿，一句会切得过长，译文迟迟不来。需要用真实素材对照 |
| 可能要新依赖 | 自带约 200 行的 WebSocket 客户端，建在 Node 的 `http.request` 上 | Node 自带的 `WebSocket` 不能使用 FusionKit 的代理设置；`ws` 只是间接依赖。自带实现直接复用 `getNetworkAgents()`，代理、TLS 校验与其他功能一致，不改 `package.json` |
| 平台 I1 只做 Windows | Windows 与 macOS 14.2+ 一起提供 | 采集层两边都已经由录音工具验证过，没有额外实现 |

## 3. 模块与所有权

```mermaid
flowchart LR
  UI["工具页 / 标题栏胶囊"] -->|"窄 IPC"| S["RealtimeService（主进程）"]
  H["隐藏采集窗口（独立分区）"] -->|"Float32 48k 双声道"| P["PcmPipeline：单声道 16k s16le + 时间映射"]
  P --> Q["有界音频队列（3 秒）"] --> A["AsrTask：WebSocket"]
  A --> B["CueBook：句子归并"]
  B --> T["TranslationQueue"] --> M["Qwen-MT / 任务模型"]
  T --> B
  B --> UI
  B --> O["置顶字幕窗"]
  L["Ledger：预算"] --- S
```

主进程是唯一权威：会话、网络、计费、密钥都在这里。页面只拿快照和增量，重载后重新读取，不影响会话。

| 位置 | 职责 |
| --- | --- |
| `src/realtime-subtitles/contract.ts`、`channels.ts` | zod 契约、错误码、通道名 |
| `src/realtime-subtitles/cues.ts` | 句子归并与显示单元（纯逻辑） |
| `src/realtime-subtitles/pricing.ts`、`languages.ts`、`glossary.ts`、`export.ts` | 价目表与公式、语种映射、术语表、SRT/VTT 导出 |
| `electron/main/realtime-subtitles/websocket.ts` | WebSocket 客户端 |
| `electron/main/realtime-subtitles/asr.ts` | 百炼识别任务 |
| `electron/main/realtime-subtitles/pcm.ts` | 混成单声道、重采样、分帧、时间映射 |
| `electron/main/realtime-subtitles/translate.ts`、`queue.ts` | 两种翻译适配器、排队与限流 |
| `electron/main/realtime-subtitles/ledger.ts` | 费用三个桶与上限 |
| `electron/main/realtime-subtitles/credentials.ts` | 密钥加密保存 |
| `electron/main/realtime-subtitles/overlay.ts`、`public/realtime-subtitles-overlay.*` | 桌面字幕窗 |
| `electron/main/realtime-subtitles/service.ts`、`index.ts` | 会话状态机与装配 |
| `src/pages/Tools/Subtitle/RealtimeSubtitles/` | 工具页 |

对现有代码的改动只有三处：`HostFrameSource` 增加可选的会话分区参数（默认值不变）；`mac.extendInfo` 的系统声音用途说明补充“实时字幕会把声音发给你选择的语音服务”；各处注册入口。

## 4. 采集、重采样与时间

- 复用录音的 `HostFrameSource`，只要系统声音，从不打开麦克风。
- 48 kHz 双声道 → 单声道 → 16 kHz 16-bit 小端，每 100 ms 一帧（3200 字节）。重采样用带状态的加窗 sinc 低通，跨块不断样；左右反相几乎抵消时渐变到左声道，不丢人声。
- **会话时间**从点“开始”算起，包含暂停和断线。每个识别任务记录“任务内音频时间 → 会话时间”的分段映射：连续的块沿用同一段，实际到达时间与预期差 250 ms 以上才开新段。服务端返回的时间经映射换算，所以断线、丢帧、暂停后时间都不会回到 0，也不会整体错位。
- 音频队列最多 3 秒。连接建立和重连期间的声音先留在队列里；超过就丢最旧的并计入“丢失时长”，不追赶。

## 5. 识别任务

```json
{
  "model": "qwen-audio-4-asr-streaming",
  "parameters": {
    "format": "pcm", "sample_rate": 16000, "language_hints": ["ja"],
    "intermediate_result_enabled": true, "heartbeat": true,
    "max_sentence_silence": 800, "multi_threshold_mode_enabled": true,
    "vocabulary": { "角色名": 4 }
  }
}
```

自动语种时不传 `language_hints`。润色和说话人分离不传，也不在界面出现。

- 握手 15 秒、`task-started` 10 秒、`finish-task` 后 8 秒，超时按失败处理。每 20 秒 ping 一次，15 秒没有任何回音视为断线。
- 可重试（网络、5xx、限流、服务端提前结束）：1、2、4、8、15 秒加抖动，连续 5 次没有连上就暂停并说明原因。鉴权、欠费、模型未开通、参数错误不重试。
- 每次重连、继续、从“等待声音”恢复都是新的任务和新的 epoch。未确认的音频不重发：重复发送会重复计费，也会出现重复字幕。

归并规则（`CueBook`）：键是 epoch + `sentence_id`。中间结果原地替换；最终句只提交一次，之后同一句的任何包都忽略；不按文字去重；任务断开时没有收到最终结果的句子标为“中断”，保留文字，不翻译，不冒充最终稿；起始时间不早于前一句。历史最多 5000 句，超出丢最旧的并提示。

## 6. 翻译

- 单位是最终句。排队时相邻句可以合并：间隔不超过 1.5 秒、同一任务、合计不超过 60 字、最多 4 句。合并后作为一个“显示单元”，译文属于整个单元，不猜测怎么切回各句。
- 并发 2，令牌桶每分钟 50 次（低于官方 60）。等待超过 12 个单元时放弃最旧的，标为“已跳过”，可以手动补译，保证直播字幕跟得上。
- 术语表每行一条，`原文=译文` 或只写原文。原文进识别热词，译名按句匹配后放进 `terms`，不会整表发送。同一原文写了两个译名时不能开始，先让用户改。
- 场景（通用 / 游戏直播 / 访谈讲座）对应一句英文领域提示。
- 重试：没有计费风险的失败（连不上、429、5xx）最多 2 次；发出后超时或断开的不自动重发，费用记为未知，用户可以手动重试。401/403、欠费、模型不可用时停止翻译并说明，识别继续。
- 切到“仅原文”后不再请求翻译；切回来只翻译之后的句子。停止之后才到的最终句不自动翻译，用“补译”按钮处理。
- 迟到的译文只写回自己的单元；句子已清除或会话已换时丢弃。
- “任务模型”选项使用设置里分配给翻译任务的模型，附带最近 3 句作为上下文，只取译文。价格是美元，与人民币预算分开显示，用 Token 上限约束（默认 50 万），不做汇率换算。

## 7. 费用

`Ledger` 分三个桶：已确认（服务端回执）、在途（保守预留）、未知（发出去但没有回执）。

- 识别：任务进行中按“已发送秒数”预留，它是账单的上界；收到 `task-finished` 后按回执确认；没有正常结束的，确认部分取见过的最大 `duration`，其余记为未知。
- 翻译：发送前按输入估算加 `max_tokens` 预留，收到 `usage` 后结算。译文因 `max_tokens` 截断时按失败处理。
- 每帧音频和每个翻译请求发送前检查“已确认 + 在途 + 未知 + 本次”是否超过预算。超过就暂停。默认 120 分钟、3 元，都可以改。
- 时长只算运行中的时间。估算不等于账单，界面写明。

## 8. 会话状态

`idle → starting → running ⇄ reconnecting → paused → running → stopping → idle`

- 暂停原因：用户、时长、预算、网络、系统睡眠、声音采集中断。后两种不会自动恢复。
- 停止：立即关采集 → 结束识别任务并最多等 8 秒收尾 → 在途翻译最多再等 8 秒 → 结束。重复点停止无副作用。
- 每个异步回调先核对会话和 epoch，停止后的旧连接不能写回。
- 运行时阻止应用挂起；退出应用时先断采集再清理，不等网络。
- 上一场的字幕保留到下一场开始、用户清除或退出为止。只在内存里，不落盘。

## 9. 桌面字幕窗

- 独立的透明置顶窗口，不抢焦点（`focusable: false`，macOS 用 `panel`），进得了无边框全屏的桌面空间。记住位置和大小；原来的显示器不在时回到当前显示器底部居中。
- 显示最近 1–2 个单元。中间结果原地更新；最终句停留一段时间后淡出（按长度 6–14 秒）；上一句放不下时整句隐藏，最新文字始终可见。
- “仅译文”模式下，译文没到显示省略号，不闪原文；翻译失败时退回显示原文。
- 鼠标移入时出现工具条：暂停、字号、锁定、隐藏、停止。拖动和缩放由页面发指针坐标、主进程移动窗口，避免系统拖动区吞掉悬停事件。
- 锁定即点击穿透。解锁有三个入口：窗口角上的小锁（鼠标移到上面时才接管点击）、工具页的开关、会话期间的快捷键 `Ctrl+Alt+Shift+L`。
- 主窗口被关闭而会话还在运行时，自动把隐藏的字幕窗重新显示出来，避免没有任何界面却仍在计费。
- 隐藏不停止会话，标题栏胶囊仍显示正在运行；停止按钮才结束。
- 只接收字幕文字、外观和阶段，不接收密钥、错误原文和音频；只认自己窗口的消息。

## 10. 密钥与隐私

- Key 由主进程用系统加密（`safeStorage`）保存在 `userData/realtime-subtitles/connection.json`，按地域分开。页面只在保存时发送一次，之后只拿到“已配置”和末四位。系统加密不可用时只在本次运行中保留，不写明文。
- 第一次开始前说明发送内容和去向：整台电脑的声音，可能包含其他应用；发给阿里云百炼对应地域；翻译发送字幕文字和命中的术语。确认一次后记住。
- 日志和错误只有错误码。字幕、音频、Key 不写日志。不保存声音。
- Agent 和 MCP 没有任何入口可以开始或读取实时字幕。

## 11. 测试

- 单元：WebSocket 帧、识别协议、重采样与时间映射、归并、排队、费用、术语、密钥、会话状态机（可控时钟）。
- 真实 Electron：合成声音 + 本地假的识别和翻译服务。覆盖开始到双语字幕、切换显示、暂停继续、断线重连、预算暂停、停止后不再发送、密钥不进页面、字幕窗不抢焦点与锁定、四种状态的截图。
- 测试入口 `FUSIONKIT_TEST_REALTIME`（只在未打包的构建里生效）指向本地假服务。

## 12. 实现与验收记录

### 12.1 I1 验收条目

| 条目 | 实现 | 证据 |
| --- | --- | --- |
| R-RTS-01 启动、采集与会话 | 先开采集再连接；拒绝权限时没有任何任务；暂停关闭采集；切页、隐藏字幕窗不停止；标题栏胶囊可停止 | `service.test.ts` 17 项；端到端“goes from…”“pauses, reconnects…” |
| R-RTS-01 与录音、录屏的关系 | 独立分区，可以同时运行（与草案的互斥不同，见 §2） | 端到端“runs beside a recording…” |
| R-RTS-02 转写、时间轴、稳定显示 | `CueBook`、`SessionTime`、`TaskTimes` | `logic.test.ts`、`sound.test.ts`：多次修订、重复最终包、相同文本两次、乱序、空句、时钟回退、暂停和断线 |
| R-RTS-03 译文 | `TranslationQueue`，按单元回填；失败可单句或批量补译 | `service.test.ts`：先到后到、合并、积压跳过、关闭翻译后零请求 |
| R-RTS-04 桌面字幕窗 | `overlay.ts` 与独立页面 | 端到端检查不可获得焦点、锁定与解锁、拖动、隐藏、重新显示；四种语言中的三种、深浅主题、786 px 宽窗口的截图已看过 |
| R-RTS-05 费用与安全 | `Ledger`、`ConnectionStore`、窄 IPC | 预算边界、未知费用、限流、无效 Key；端到端确认 Key 不在页面、日志和可读文件里 |

另外做过两项一次性验证：

- **2 小时加速模拟**（可控时钟，8 次断线、2 次暂停、每 20 分钟一段静音）：2206 句全部有序，末句时间误差不超过一句，没有丢声音，没有未翻译的句子，堆内存增长 3 MB。
- **真实端点握手**（无效 Key，不发声音，不计费）：北京、新加坡旧域名都返回 401 `InvalidApiKey`，翻译接口返回 401 `invalid_api_key`，都被识别为“Key 无效”。说明 TLS、协议升级和错误解析在真实服务上可用。

### 12.2 I2 做了什么

- **导出 SRT / VTT**：内容跟随当前的显示方式。没有译文的句子在双语里只留原文，在仅译文里略去，并提示数量。时间是本场采集的时间，VTT 里有注明。
- **在字幕工作台打开**：主进程写一份临时 SRT 交给工作台导入，退出时删除。工作台会把双语自动拆成原文和译文，标为“导入译文，未复核”。
- **从翻译资料添加术语**：把所选资料集里语言一致的术语复制进术语表，之后修改资料不影响本场，冲突沿用术语表的检查。
- **没有做**：麦克风输入（需要另一套授权说明，且会改变“从不打开麦克风”的承诺）；完整的翻译要求和背景资料（Qwen-MT 没有对应的输入）；I3 全部。

### 12.3 待用户验收

以下需要用户自己的 API Key、真实声音或 Windows 电脑，**都没有验证过**：

1. 真实识别和翻译：准确率、延迟（§4 的指标）、简繁输出、`multi_threshold_mode_enabled` 和三档断句的效果。
2. 旧域名在有效 Key 下能否调用 `qwen-audio-4-asr-streaming`。如果不行，需要把业务空间 ID 改为必填。
3. 真实账单与估算的差异，单个识别任务能否连续运行一小时以上。
4. macOS 真机采集：开发版由终端启动时系统会拒绝系统声音（FK-PIT-0205），需要用安装包或 `open` 启动后授权。
5. Windows 真机：采集、不同缩放比例的多显示器上拖动字幕窗、无边框全屏游戏上的置顶效果。
6. `safeStorage` 在签名安装包里的钥匙串提示。

## 13. 参考资料

- [WebSocket 接入](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-api)、[客户端事件](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-client-events)、[服务端事件](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-server-events)
- [实时语音识别指南](https://help.aliyun.com/zh/model-studio/real-time-speech-recognition-user-guide)、[最佳实践](https://help.aliyun.com/zh/model-studio/speech-recognition-best-practices)、[提升识别准确率](https://help.aliyun.com/zh/model-studio/improve-asr-accuracy)
- [Qwen-MT](https://help.aliyun.com/zh/model-studio/machine-translation)、[价格](https://help.aliyun.com/zh/model-studio/model-pricing)、[限流](https://help.aliyun.com/zh/model-studio/rate-limit)、[错误码](https://help.aliyun.com/zh/model-studio/error-code)
- FusionKit：[录音设计](../audio-recorder/design.md)、[录屏设计](../screen-recorder/design.md)
