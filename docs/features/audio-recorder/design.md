# 系统录音工具 开发设计文档

> 日期：2026-12-12
> Feature Slug：`audio-recorder`
> 状态：**I1 已实现，待用户验收**（§13 按推荐默认值落地）。全局快捷键（附录 B）与 macOS 支持、自动开始/停止、标题栏胶囊、转写衔接（附录 C）已提前完成；麦克风混入、I3 与 Agent 能力未开始。实现与本文的偏差见文末「附录 A：I1 实现记录」，后续完善见「附录 B」。
> 规模与风险：M 偏 L（一个连贯功能，含主进程、隐藏采集窗口、界面、与现有工具的衔接；原生助手是后续增量）；风险 medium（涉及录音隐私、长时落盘、崩溃恢复）。
> 证据：[discovery.md](discovery.md)（含本机实测）。本文凡标「已实测」的结论都出自该文；标「未验证」的在 §11 列为探针任务。

## 1. 背景与目标

### 1.1 一句话

在 FusionKit 里加一个「录音」工具：点一下就录下电脑正在播放的声音（不是麦克风），停下后得到一个可直接用的音频文件，并能一键交给字幕工作台去转写。Windows 优先。

### 1.2 目标

| 编号 | 目标 |
| --- | --- |
| G-1 | **便捷**：打开工具，点「开始录制」即可，不用懂设备、驱动、立体声混音 |
| G-2 | **录系统声音**，而不是麦克风；麦克风声音默认不进入文件 |
| G-3 | **可靠**：长时间录制不丢内容；应用崩溃或被强退后，已录的部分可以找回；磁盘不足时体面停止并保留已录内容 |
| G-4 | **时间对得上**：文件时长等于墙钟时长（无声的时间也计入），转写出的时间轴和原声一致 |
| G-5 | **安全地落盘**：不覆盖已有文件；先写临时文件再原子发布；输出位置由用户在原生对话框里选 |
| G-6 | **接上现有工具**：录完可以一键送去字幕工作台转写，或送去音视频转换 |
| G-7 | **隐私可见**：录制中任何页面都能看到状态；不联网；Agent 不能代用户开始录音 |

### 1.3 非目标（本期明确不做）

- 录屏、录视频、录窗口画面（`discovery.md` 里的视频轨只是技术上的占位，会立刻丢弃）。
- 麦克风录音与混音（I2 再做，且只做「可选的混入」，默认关闭）。
- 只录某个应用、选择输出设备（需要原生助手，I3，视需求决定）。
- 剪辑、降噪、变速、波形编辑。
- 定时录制、监视某个应用出声自动开始（I2 之后再评估）。
- macOS（先显示「暂不支持此平台」，与媒体转换一致；Electron 的 loopback 只支持 Windows）。
- 绕过 DRM。受保护内容可能被系统静音，工具只做提示，不尝试规避。
- 上传、云端同步、付费 API、Agent 自动开始录音。

## 2. 现状与约束

已核对的事实（依据见 `discovery.md` §2）：

- Electron 41.10.6 / Chromium 146；`session.setDisplayMediaRequestHandler` 可返回 `audio: 'loopback'`，且视频源可以是 `WebFrameMain`。
- 随附 ffmpeg 8.1.2 没有 WASAPI 输入，编码器齐全；运行时只能通过 `electron/main/media-converter/engine/runtime.ts` 的校验入口取得（FK-PIT-0023），不读系统 PATH。
- 输出发布层 `electron/main/media-converter/engine/output.ts`（`MediaOutputs`、`partialName`、`numberedName`、磁盘检查、启动清理）可参考或复用。
- 工具注册：`src/pages/Tools/_shared/toolMeta.ts`（`ToolKey` 是封闭联合类型）、`src/constants/router.ts`、`src/pages/Tools/index.tsx`、`src/App.tsx`；类别已有 `media`；`isMediaConverterSupported()` 是「仅 Windows 显示」的现成写法。
- IPC：受信任主窗口 + zod；预加载公共桥与内部通道分开（FK-PIT-0007）；旧 `ipcRenderer` 桥拒绝带工具前缀的通道（见 `electron/preload/media-converter-channel-policy.ts`）。
- 电源：`electron/main/power.ts` 已有 `powerSaveBlocker` 封装；媒体转换队列直接注入 `powerSaveBlocker`。
- UI：`ToolDetailLayout` / `ToolConfigPanel` / `ToolOutputPathPicker` / `StudioTaskQueueRow` 等共用组件；约定见 `.agents/skills/fusionkit-ui-design/`。i18n 有 `zh / en / ja / zh-Hant` 四种。
- 用户规则：**本期设计不引入任何新依赖**，因此不会改动 `package.json` 与 `pnpm-lock.yaml`。如果实现中发现必须加依赖，在最终回复里给出 `pnpm install` 命令由用户执行，不自动安装。

## 3. 关键决策

### D-1 采集后端：I1 用 Electron loopback，I3 视需求再做原生助手

选项对比见 `discovery.md` §3。选择理由：

- 方案 A（Electron loopback）**已在本机实测可用**，不需要原生代码，不需要新依赖，也不碰打包、签名、哈希清单这些重流程。
- 本机没有 MSVC、cmake、cargo；原生助手要先补工具链，还要走一遍「运行时校验与来源登记」，成本远大于 A，而 I1 的主要风险不在采集本身，而在落盘、恢复、编码、界面这一整条链路。
- 采集后端放在一个窄接口后面（§5.2 的「PCM 帧源」），将来换成原生助手只换帧源，不动会话、落盘、编码、界面。

**不选** B（现在就做原生助手）的原因只有一条：现在做不划算。能力差距（选设备、只录某个应用）是真的，列在 I3。

### D-2 采集宿主：主进程拥有的隐藏窗口 + 独立 session

- 采集不放在主窗口的页面里。原因：主窗口会路由切换、重载、被渲染器崩溃拖垮；而录音要跨页面持续。隐藏窗口由主进程创建和销毁，生命周期只跟随一次录制会话。
- 隐藏窗口使用独立的 `session.fromPartition('audio-recorder-host')`（非持久），在这个 session 上**独占**注册 `setDisplayMediaRequestHandler`。默认 session（主窗口使用）**不注册**该 handler，因此主窗口里的任何页面内容都无法申请系统声音采集。
- 视频源用 `request.frame`（宿主页面自身），不用屏幕源，不使用 `desktopCapturer`（已实测，见 `discovery.md` §4.2 的变体 4）。拿到流后立刻停掉视频轨。

### D-3 数据通路：AudioWorklet → 主进程 → WAV 暂存文件 → 停止后编码

- 宿主页用 `AudioWorklet` 取 PCM（不用已废弃的 `ScriptProcessorNode`），每约 100 ms 一块，通过内部 IPC 发给主进程。码率很低（48 kHz × 2 声道 × float32 ≈ 384 KB/s），IPC 不是瓶颈。
- 主进程把 PCM 转成 16-bit 小端，边收边写入**暂存 WAV 文件**。文件头先写占位大小，录制中每约 5 秒回写一次真实大小；停止时最终回写。这样即使进程被强杀，暂存文件也基本可读，恢复时按文件长度修正头即可。
- 用户选 WAV 时，发布就是「把暂存文件复制到输出目录的 `.partial`，再原子改名」。选 FLAC/MP3/M4A/Opus 时，用随附 ffmpeg 读暂存 WAV 转码到 `.partial`，再原子改名。
- 不在录制时实时转码：这样录制路径最简单，崩溃恢复也只有一种暂存格式；代价是停止后要等几秒到几十秒的转码，界面要显示进度。
- 暂存格式固定 16-bit。依据：Chromium 报告的轨道 `sampleSize` 为 16，24-bit 的真实收益未验证；以后要加 24-bit 再扩展，不在 I1 承诺。
- 单文件上限 4 GiB（WAV 头限制，约 5.8 小时）。接近上限时自动停止并提示；RF64 或自动分段留到后续。

### D-4 崩溃恢复：每次录制一个会话目录 + 日志

位置：`userData/audio-recorder/sessions/<sessionId>/`，包含：

- `audio.wav`：暂存音频；
- `journal.json`：会话元数据（创建时间、格式与质量选择、输出目录、状态、已写字节、最后一次心跳时间）；不含音频内容。

应用启动时扫描未完成会话（状态不是 `published`/`discarded`），界面上提示「发现 N 段未完成的录音」，用户可恢复（转码并发布）或丢弃。恢复不自动执行，不自动发布。

### D-5 输出：复用安全发布规则，不覆盖

- 默认目录：用户「音乐」目录下的 `FusionKit 录音`；用户可改，改动走主进程原生对话框。
- 默认文件名：`录音 2026-12-12 16.45.12`（本地时间），扩展名按格式；重名自动加序号，永不覆盖。
- 先写 `.partial` 再原子改名；失败时清理半成品；启动时清理遗留的 `.partial`（沿用 `MediaOutputs` 的做法）。
- 实现时先评估能否直接使用 `MediaOutputs`；若它与转换队列耦合过深，把需要的几个函数抽到共享层，**不得为复用而改变媒体转换的行为**（任务 T-FIN-01 的验收项）。

### D-6 平台

- I1 只在 Windows x64 提供。预加载暴露 `supported`，其他平台目录里不显示该工具，路由仍注册并给出说明（与 `isMediaConverterSupported()` 一致）。
- 主进程在其他平台仍注册全部通道，统一返回 `platform_unsupported`，不触碰任何采集能力。

## 4. 总体架构

```
渲染进程（主窗口）                          主进程                                   隐藏宿主窗口（独立 session）
┌───────────────────────┐   invoke      ┌──────────────────────────────────┐        ┌──────────────────────────┐
│ 录音页 AudioRecorder   │ ───────────▶ │ audio-recorder/ipc.ts             │        │ audio-recorder-host.html │
│  · 配置（格式/目录）    │              │  受信任主窗口 + zod               │        │  getDisplayMedia          │
│  · 录制面板（计时/电平） │ ◀─────────── │   │                               │        │  （video=request.frame，   │
│  · 最近录音 / 恢复      │   events     │   ▼                               │        │   audio=loopback）         │
│ 标题栏录制胶囊          │ （状态+电平） │ session.ts  状态机                │ ◀───── │  停视频轨，留音频轨        │
│ 控制器单例              │              │   ├ host.ts 创建/销毁宿主窗口      │ pcm    │  AudioWorklet → PCM 块     │
│ (useSyncExternalStore) │              │   │          + 授权 handler        │ 内部IPC │  电平计算                  │
└───────────────────────┘              │   ├ spool.ts 暂存 WAV + journal    │ ─────▶ └──────────────────────────┘
                                       │   ├ finalize.ts 转码/复制 → 发布    │
                                       │   │      └ 随附 ffmpeg（运行时校验） │
                                       │   └ recovery.ts 启动扫描未完成会话   │
                                       │  power.ts：录制期间阻止应用挂起      │
                                       └──────────────────────────────────┘
```

要点：

- 渲染进程**只**发命令、收状态；不碰音频数据、不碰原始路径之外的权限。
- 宿主窗口只有一个职责：采集并上报 PCM。它没有任何业务逻辑。
- 电平通过主进程转发，渲染进程收到的是节流后的数字（约 20 次/秒），不是音频。

## 5. 采集详细设计

### 5.1 宿主窗口

- `BrowserWindow`：`show:false`，`webPreferences.backgroundThrottling:false`，独立 session，加载应用自带的静态页（候选：放在 `public/` 下由 Vite 原样复制，开发时由 dev server 提供，打包后在 `dist/`；是否需要额外的 Vite 入口在 T-HOST-01 确认）。
- 宿主页只通过一个**专用预加载脚本**与主进程通信，只暴露 4 个内部通道：`ready`、`command`、`pcm`、`error`。这些通道**不进入**公共 `window.*` 桥，也不能通过通用 `invoke` 访问（FK-PIT-0007）。该预加载脚本是否需要新增构建入口，在 T-HOST-01 先看 `vite.config.ts` 的预加载构建方式与 FK-PIT-0048、0075 再定。
- 导航与权限全部收紧：禁止 `window.open`、禁止跳转、`will-attach-webview` 拒绝；`setPermissionRequestHandler` 与 `setPermissionCheckHandler` 只放行本宿主页的 `display-capture`（I2 加麦克风时再放行 `media`）；其余一律拒绝。
- 显示媒体请求 handler 的放行条件：请求的 `frame` 就是这个宿主窗口的主 frame，并且会话状态机当前处于 `starting`。否则返回空（拒绝）。

### 5.2 PCM 帧源（后端接口）

主进程只依赖下面这个抽象，I1 的实现是「宿主窗口帧源」，I3 可换成「原生助手帧源」：

```ts
interface PcmFrameSource {
  start(options: { excludeOwnAudio: boolean }): Promise<SourceFormat>; // 采样率、声道数
  onFrames(listener: (chunk: PcmChunk) => void): void;                 // float32 交错，带帧序号
  onLevel(listener: (level: LevelSample) => void): void;
  onEnded(listener: (reason: SourceEndReason) => void): void;          // 轨道结束、设备变化、宿主崩溃
  pause(): void; resume(): void;
  stop(): Promise<void>;
}
```

### 5.3 采集流程

1. 主进程创建宿主窗口，等待宿主页 `ready`。
2. 主进程发 `command: start`；状态机进入 `starting`。
3. 宿主页调用：

   ```ts
   const stream = await navigator.mediaDevices.getDisplayMedia({
     video: true,
     audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio },
   });
   stream.getVideoTracks().forEach(t => t.stop());
   ```

4. 主进程 handler 返回 `{ video: request.frame, audio: 'loopback' }`。
5. 宿主页把音频轨接到 `AudioContext`（采样率取默认，实测 48000）→ `AudioWorkletNode`；worklet 每 ~100 ms 发一块 float32 交错 PCM，附带 `currentFrame`，并计算每 50 ms 的峰值/均方根。
6. 宿主页向主进程回报真实的采样率与声道数，状态机进入 `recording`。
7. 任一环节失败，主进程销毁宿主窗口并进入 `failed`，不留半个会话。

`echoCancellation/noiseSuppression/autoGainControl` 必须关闭，否则会破坏原声。

### 5.4 时间对齐与静音（G-4）

- **帧数是时间的真相**。主进程按「收到的帧数 / 采样率」累计录制时长，同时对比墙钟。
- 单路和双路采集线程都给音频块编号，静音时持续发送零样本。主进程按原始采样顺序累计帧数，忽略重复块和过期块。连续编号即使积压后集中送达也不补静音。确认跳号或采集宿主重启时，按缺失块数或重启耗时补一次静音。单次超过 5 秒的缺口不自动填充，避免休眠或异常序号产生大段空白。
- 对未提供采样序号的旧输入源，保留 250 毫秒的墙钟偏差阈值作为兜底。
- 若帧数反而超前墙钟：不丢帧，只记录漂移；超过阈值（默认 1 秒/10 分钟）在日志里告警。
- 暂停期间不累计、不补静音；继续后文件接着暂停前的内容（暂停是「剪掉」，不是「静音」）。
- U-01、U-05 的实测结果决定阈值是否需要调整；若 U-01 证明 Chromium 在空闲时稳定出帧，补零逻辑保留为兜底，不删除。

### 5.5 设备变化、睡眠与异常

| 情况 | 处理 |
| --- | --- |
| 音轨 `ended` / 设备切换导致断流（U-02） | 主进程收到 `onEnded`。能自动重建（再次 `getDisplayMedia`，约 0.2–1 秒）就重建并继续写入同一个暂存文件，补静音覆盖间隙，记一条「设备变化」；连续重建失败 3 次则停止录制，保留已录内容，状态为 `interrupted`，提示用户「已保存到此处，可恢复」 |
| 采样率变化（U-08） | 宿主页重建 `AudioContext` 并上报新格式；主进程把新旧采样率统一重采样到会话采样率（会话采样率在开始时固定为 48000）。若未验证出可靠做法，I1 退化为「停止并保留」 |
| 系统睡眠/休眠 | 录制期间用 `powerSaveBlocker('prevent-app-suspension')`，不阻止显示器关闭；若系统仍然睡眠，恢复后补静音覆盖，并记录「系统睡眠 X 秒」 |
| 宿主窗口崩溃 | `render-process-gone` → 状态 `interrupted`，已录内容保留 |
| 主窗口关闭或渲染器重载 | 不影响录制（宿主窗口属于主进程）；渲染器重新连接后从主进程读取当前状态 |
| 应用退出时仍在录制 | 弹确认；确认后走停止与发布流程（沿用现有应用关闭钩子 `electron/main/app-shutdown.ts` 的做法，所有清理步骤都要执行，见 FK-PIT-0051） |
| 磁盘剩余空间低于阈值（默认 500 MB） | 提前提示；低于 100 MB 时体面停止并保留 |
| 暂存目录与输出目录不在同一卷 | 发布一律「复制到输出目录的 `.partial` 再改名」，不假设同卷 |

### 5.6 自身声音（G-2 的补充）

- 默认开启 `restrictOwnAudio`，让 FusionKit 自己的声音（例如字幕工作台的片段试听）不进入录音。
- **该约束的真实效果未验证（U-03）。** I1 在 U-03 通过之前，界面不能承诺「不会录到 FusionKit 自身声音」，只能写「尽量排除」；通过后再改文案。

## 6. 主进程模块与代码落点

均为新增文件；不改动现有媒体转换行为。

| 路径 | 职责 |
| --- | --- |
| `src/audio-recorder/contract.ts` | 共享类型与 zod 契约：状态、设置、错误码、事件 |
| `src/audio-recorder/channels.ts` | 通道名与前缀 `audio-recorder:` |
| `electron/main/audio-recorder/index.ts` | 装配与生命周期（启动恢复扫描、关闭清理） |
| `electron/main/audio-recorder/ipc.ts` | 受信任主窗口校验、zod 校验、命令分发 |
| `electron/main/audio-recorder/host.ts` | 创建/销毁宿主窗口、独立 session、授权 handler、`PcmFrameSource` 的宿主窗口实现 |
| `electron/main/audio-recorder/session.ts` | 状态机、时间对齐、暂停/继续、事件广播、电源阻止 |
| `electron/main/audio-recorder/spool.ts` | 暂存 WAV 写入、头回写、磁盘检查、`journal.json` |
| `electron/main/audio-recorder/finalize.ts` | WAV 直接发布、ffmpeg 转码（经运行时校验入口）、`.partial` 与原子发布 |
| `electron/main/audio-recorder/recovery.ts` | 启动扫描未完成会话；恢复与丢弃 |
| `public/audio-recorder-host.html`、`public/audio-recorder-worklet.js`（候选） | 宿主页与 worklet；最终位置由 T-HOST-01 确认 |
| `electron/preload/audio-recorder-api.ts` | 公共桥 `window.audioRecorder`：`supported` + 公共方法 |
| `electron/preload/audio-recorder-channel-policy.ts` | 旧 `ipcRenderer` 桥拒绝 `audio-recorder:` 通道 |
| `electron/preload/audio-recorder-host.ts`（候选） | 宿主页专用内部桥 |
| `src/services/audio-recorder/controller.ts` | 渲染进程控制器单例，`useSyncExternalStore` |
| `src/store/tools/media/useAudioRecorderPreferences.ts` | 偏好（格式、质量、目录、开关），持久化；**不**持久化任何音频或会话数据 |
| `src/pages/Tools/Media/AudioRecorder/*` | 页面与组件 |
| `src/pages/Tools/_shared/toolMeta.ts`、`src/constants/router.ts`、`src/App.tsx`、`src/pages/Tools/index.tsx` | 注册工具（`ToolKey: audioRecorder`，路由 `/tools/media/recorder`） |
| `src/i18n/*`（四种语言） | 新命名空间 |

不放进 `electron/main/media-converter/`：录音是独立功能，只通过窄接口使用转换引擎提供的 ffmpeg 运行时和发布规则，依赖方向是「录音 → 转换引擎的公开出口」，反过来不依赖。

## 7. 契约

### 7.1 会话状态机

```
idle ──start──▶ starting ──ok──▶ recording ⇄ paused
                   │                │  │
                 fail             stop  ├─ 设备/宿主异常且无法恢复 ─▶ interrupted
                   ▼                ▼
                failed          finalizing ──▶ published
                                    │
                                  failed（暂存保留，可重试）

interrupted / failed(暂存保留) ──恢复──▶ finalizing
任何状态 ──丢弃──▶ discarded（删除暂存，不删除已发布文件）
```

规则：

- 同一时间只允许一个会话；重复 `start` 返回 `already_recording`。
- `start` 在 `starting` 期间被 `stop` 打断：取消、销毁宿主窗口、不产生任何文件。
- `stop` 之后，`finalizing` 可以被取消；取消时保留暂存，用户之后仍能恢复。
- 状态变更事件带单调递增的 `revision`，渲染进程丢弃旧于已见的事件（FK-PIT-0037、0050）。

### 7.2 渲染进程公共方法（`window.audioRecorder`）

| 方法 | 说明 |
| --- | --- |
| `supported: boolean` | 同步属性，仅 Windows 为 true |
| `getState()` | 当前会话状态快照（含 `revision`） |
| `start(options)` | 开始录制；`options` 含格式、质量、`excludeOwnAudio`；不含路径 |
| `pause()` / `resume()` / `stop()` / `discard()` | 控制当前会话 |
| `chooseOutputDirectory()` | 主进程原生对话框，返回已授权的输出目录句柄与展示名 |
| `listRecordings()` | 最近发布的录音（来自主进程记录，不扫描磁盘） |
| `listRecoverable()` / `recover(id)` / `discardRecoverable(id)` | 未完成会话 |
| `reveal(id)` | 在资源管理器中定位 |
| `onState(cb)` / `onLevel(cb)` | 订阅状态与电平 |

渲染进程**不**传任意路径给主进程；输出目录来自主进程对话框，录音文件通过主进程发放的 id 引用。

### 7.3 主进程内部通道（宿主 ↔ 主进程）

仅宿主页专用预加载使用：`audio-recorder-host:ready`、`:command`、`:pcm`、`:error`。每个入站消息都要校验发送者就是当前宿主窗口的 `webContents`，且会话状态允许该消息。

### 7.4 错误码（初稿）

`platform_unsupported`、`already_recording`、`capture_denied`、`capture_failed`、`source_ended`、`host_crashed`、`output_dir_unwritable`、`disk_space_low`、`runtime_unavailable`（转码用的 ffmpeg 不可用）、`encode_failed`、`publish_failed`、`recovery_failed`。每个码都有面向用户的中文说明和可采取的动作，不显示原始异常栈。

## 8. 界面设计

遵循 `fusionkit-ui-design`：中性主题、清晰边框、受控工具色、紧凑信息结构；不做展示型大标题。

### 8.1 设计基准

- **参照页面**：媒体转换页 `src/pages/Tools/Media/MediaConverter/`（配置列 + 主工作区 + 队列行），以及字幕工作台转写的队列行。
- **共用壳层**：`ToolDetailLayout`、`ToolPageHeader`、`ToolConfigPanel`、`ToolField`、`ToolRadioButtonGroup`、`ToolSwitchRow`、`ToolOutputPathPicker`、`ToolPanel`。不另造组件，不新增 raw Dialog（FK-PIT-0003）。
- **工具色**：沿用 `--tool-media`。
- **主要工作流**：打开页面 → 看到「开始录制」 → 点击 → 看到计时和电平 → 停止 → 看到结果行 → 点「转写」或「打开位置」。
- **最容易撑坏布局的数据**：很长的输出目录；很长的自定义文件名；一小时以上的计时（`01:23:45`）；转码进度；很多条最近录音。

### 8.2 页面结构

```
┌ ToolPageHeader：录音（系统声音）                                  ┐
├ 配置列（320px）                    │ 主工作区                       ┤
│  声音来源   ● 系统声音（I1 仅此）   │ ┌ 录制面板 ──────────────────┐ │
│  格式      [MP3|FLAC|WAV|M4A|Opus]│ │ 00:12:34        ● 录制中    │ │
│  质量      192 kbps ▾（有损格式）  │ │ ▮▮▮▮▮▮▯▯▯▯  L              │ │
│  保存位置  D:\…\FusionKit 录音  📁 │ │ ▮▮▮▮▮▯▯▯▯▯  R              │ │
│  ─────────                        │ │ [暂停]  [停止]              │ │
│  尽量排除 FusionKit 自身声音  ⚪   │ └────────────────────────────┘ │
│  录制时防止系统休眠          ⚪   │ 未完成的录音（有则显示）        │
│                                   │ 最近录音（队列行）              │
└───────────────────────────────────┴────────────────────────────────┘
```

- 空闲时录制面板中央是一个明确的「开始录制」按钮和一行说明「录制电脑正在播放的声音，不包含麦克风」。
- 录制中：计时、两路电平、状态文字。状态文字区分：
  - 「正在录制」；
  - 「已 N 秒没有检测到声音」（超过 10 秒才显示，提示可能是源静音、设备被切换或内容受保护，**不**直接断言原因）。
- 停止后：面板回到空闲，最近录音新增一行并显示转码进度；完成后行内按钮：打开位置、转写（交给字幕工作台）、转换（交给音视频转换）、从列表移除（不删文件）。
- 窄窗口（最小 786×540）：单列，配置在录制面板之后还是之前，沿用 FK-PIT-0083 的约定，先放主工作流。

### 8.3 全局可见性

- 录制进行中，在标题栏现有的胶囊区域显示「● 录制中 00:12:34」，点击回到录音页；录制结束或页面不在时都能看到。实现前先读标题栏胶囊（外部 Agent / 会话列表）的现有组件，复用其展开收起与过渡，不新建一套。
- 通知中心：所有 toast 走 `src/utils/toast.ts` 外观（FK-PIT-0202），例如「录音已保存」「发现未完成的录音」。

### 8.4 文案与国际化

- 所有用户可见文案放进新命名空间，同步 `zh / en / ja / zh-Hant`，登记 i18n 使用清单，并跑 `pnpm i18n:check`。
- 文案必须准确，不夸大：
  - 在 U-03 通过前，只写「尽量排除」；
  - DRM 提示写「部分受保护的内容可能无法被录制，录到的可能是静音」。

### 8.5 渲染验收

实现后必须在真实 Electron 里看：空闲、录制中、暂停、转码中、完成、失败、恢复提示、窄窗口、深浅主题、长目录名、1 小时以上计时。截图要等全局预加载 loading 完全退出后再取（FK-PIT-0001、0154）。

## 9. 安全与隐私

| 项 | 做法 |
| --- | --- |
| 谁能触发采集 | 只有受信任主窗口通过 `audio-recorder:` 通道；默认 session 上不注册显示媒体 handler，所以主窗口里的网页内容无法请求系统声音 |
| 宿主窗口 | 独立 session，不加载远程内容，禁止导航与新窗口，权限只放行 `display-capture` |
| Agent | 内置 Agent 与外部 Agent（MCP）**不能开始、停止或读取录音内容**。最多在 I4 提供「列出录音文件名」这类只读能力，并且需要单独评审 |
| 路径 | 渲染进程不传原始路径；输出目录来自主进程原生对话框；录音文件通过主进程发放的 id 引用 |
| 日志与持久化 | 不记录音频内容；`journal.json` 只有元数据；偏好存储里不存会话或音频；错误详情脱敏路径 |
| 联网 | 不联网，不上传，不调用任何 API |
| 录制可见 | 录制中界面与标题栏有明确状态；不做静默录制，不做隐藏界面的开始方式 |
| 版权与合规 | 工具首次使用时一次性提示：只录制你有权录制的内容；DRM 保护内容可能录不到 |

## 10. 错误与边界

| 场景 | 预期 |
| --- | --- |
| 点开始后 3 秒内没有拿到流 | 取消并销毁宿主窗口，提示失败，可重试，不留文件 |
| 没有输出设备或系统静音 | 录制可以开始；界面显示「没有检测到声音」提示；产出文件是静音，这是正确行为 |
| 输出目录被删除、无写入权限、磁盘满 | 停止时给出明确错误；暂存保留；可改目录后重试 |
| ffmpeg 运行时校验失败 | 仍可录制和保存为 WAV；其他格式提示「转码组件不可用」并保留暂存，可稍后恢复 |
| 转码中途应用退出 | 暂存保留；下次启动出现在「未完成的录音」 |
| 暂存目录被杀毒软件占用 | 沿用 Windows 重试策略（FK-PIT-0071、0051），不吞错 |
| 用户在转码期间又开始新录制 | 允许：新会话使用新暂存目录；转码在后台继续，但同时最多 1 个转码任务 |
| 录制时间超过 4 GiB 上限 | 自动停止并发布，通知用户已达上限 |
| 时区/时钟变化 | 文件名用本地时间，时长用帧数，不依赖墙钟的绝对值 |

## 11. 验证计划

### 11.1 I0 探针（I1 开工前）

用一次性、可重复的探针脚本（建议放在 `scripts/audio-recorder/loopback-probe.mjs`，不进入产品包）逐项回答 `discovery.md` §5 的 U-01～U-08，结果追加到 `discovery.md`。**U-01、U-02、U-04、U-06 是阻断项**：

- U-01 失败 → 补零逻辑成为主路径，需单独验收；
- U-02 失败（切设备后无法自动重建）→ 把「切设备」降级为「停止并保留」，并写进限制说明；
- U-04 显示捕获提示 → 重新评估用户体验与文案；
- U-06 后台停止出帧 → 方案 A 不成立，I1 直接转为原生助手方案。

### 11.2 验收标准（I1，可观察）

| 编号 | 标准 |
| --- | --- |
| AC-REC-01 | 播放一段已知信号（例如 1 kHz 正弦波，-12 dBFS，10 秒），录制并导出 WAV；用 ffprobe 读到 48 kHz、双声道；分析主频在 1 kHz ± 5 Hz，电平与源相差不超过 1 dB |
| AC-REC-02 | 录制期间对着麦克风说话，同时系统静音：输出文件没有人声（RMS 低于噪声基线） |
| AC-REC-03 | 无声 60 秒后停止，文件时长 60 ± 0.5 秒；有声无声交替的 10 分钟录音，时长 600 ± 1 秒 |
| AC-REC-04 | MP3、FLAC、WAV、M4A、Opus 各录一次，均可被 ffprobe 解析，时长与 WAV 暂存一致（±50 ms 内，Opus/AAC 的编码延迟除外并记录），能在系统播放器打开 |
| AC-REC-05 | 暂停 5 秒再继续：输出时长等于未暂停的录制时长之和，暂停段不出现在文件中 |
| AC-REC-06 | 录制中强杀 FusionKit 进程：重启后列出该未完成录音；恢复后得到可播放文件，时长误差不超过最后一次头回写间隔（约 5 秒） |
| AC-REC-07 | 输出目录已有同名文件时自动加序号，原文件字节未变；转码失败后输出目录没有 `.partial` 残留 |
| AC-REC-08 | 在字幕工作台点「转写」，录音被送入并创建转写任务（接口见 T-LINK-01） |
| AC-REC-09 | 切换页面、重载主窗口，录制不中断，回到页面后状态与计时正确 |
| AC-REC-10 | 标题栏在录制期间显示录制状态，停止后消失 |
| AC-REC-11 | 默认 session 上没有显示媒体 handler；主窗口里调用 `getDisplayMedia` 被拒绝（测试可断言） |
| AC-REC-12 | 其他平台：工具不出现在目录中，所有通道返回 `platform_unsupported` |
| AC-REC-13 | 2 小时连续录制：无明显内存增长（主进程与宿主窗口各自 RSS 增长 < 100 MB）；时长漂移 < 0.5 秒（依赖 U-05） |
| AC-REC-14 | i18n 检查通过；真实 Electron 渲染审查通过（§8.5） |

### 11.3 自动化与手动

- **单元测试（Vitest）**：状态机；时间对齐（补零、漂移）；WAV 头写入与按文件长度修正；会话日志读写与恢复判定；输出命名与不覆盖；错误码映射；控制器的 revision 处理。宿主窗口用假的 `PcmFrameSource` 替代。
- **Electron 集成测试**：宿主页在测试模式下可以切换到**合成信号源**（`OscillatorNode`），不依赖真实声卡，用于验证采集 → 落盘 → 转码 → 发布整条链路。合成源只在测试模式启用（沿用 `electron/main/test-window-mode.ts` 的做法），生产路径不得包含假实现。UI 测试用静默模式，避免抢焦点（FK-PIT-0188）。
- **真实设备验收**：AC-REC-01、02、03、13 与 U 系列探针需要真实声卡，由探针脚本与手工步骤完成，结果写入验收记录；**不得用合成源的通过冒充真实设备的通过**。
- 最终验收由用户执行；Agent 只提供材料与证据。

## 12. 增量与任务

### 12.1 路线图

| 增量 | 内容 | 进入条件 |
| --- | --- | --- |
| **I0** | 探针：完成 U-01～U-08；产出结论与阈值 | 本文获批 |
| **I1** | Windows 主链路：采集、暂存、暂停/继续、停止、转码/发布、恢复、界面、标题栏胶囊、转写衔接、i18n | I0 的阻断项（U-01、02、04、06）通过 |
| **I2** | 体验增强：全局快捷键（已完成，见附录 B）、可选混入麦克风（单独开关，默认关）、静音自动提示/自动停止、应用内试听、开始前倒计时 | I1 验收 |
| **I3** | 原生 WASAPI 助手：选择输出设备、只录/排除某个应用（进程环回）、Win10 回退。需要先补工具链并走运行时登记与哈希校验 | 用户确认有需求；U-09 通过 |
| **I4** | Agent 只读能力（列出录音）、macOS 评估 | 另行评审 |

### 12.2 I0 / I1 任务草案

依赖按顺序写，具体写集在进入实施前细化。

| 任务 | 内容 | 依赖 |
| --- | --- | --- |
| T-PROBE-01 | 探针脚本与 U-01～U-08 实测记录 | — |
| T-HOST-01 | 宿主窗口、独立 session、授权 handler、宿主页与 worklet；确认宿主页与预加载的构建落点 | T-PROBE-01 |
| T-SPOOL-01 | 暂存 WAV 写入、头回写、`journal.json`、磁盘检查 | — |
| T-SESS-01 | 会话状态机、时间对齐、暂停/继续、事件与 revision、电源阻止 | T-HOST-01、T-SPOOL-01 |
| T-FIN-01 | 评估并复用/抽取输出发布层；WAV 发布与 ffmpeg 转码；不覆盖与原子发布 | T-SPOOL-01 |
| T-REC-01 | 启动扫描、恢复与丢弃 | T-SPOOL-01、T-FIN-01 |
| T-IPC-01 | 通道、zod、预加载公共桥、旧桥拒绝策略、非 Windows 返回 | T-SESS-01 |
| T-UI-01 | 工具注册、路由、页面、控制器单例、偏好存储、i18n | T-IPC-01 |
| T-UI-02 | 标题栏录制胶囊 | T-UI-01 |
| T-LINK-01 | 与字幕工作台、音视频转换的衔接：核对现有导入入口与授权方式后实现，不新造并行入口 | T-FIN-01、T-UI-01 |
| T-QA-01 | 合成源集成测试、真实设备验收脚本、渲染审查、清理进程 | 全部 |
| T-PIT-01 | 把实测得到的可复用经验写入 `fusionkit-pitfall-guard`（例如「显示媒体 handler 需要视频源，用 `request.frame`」） | T-QA-01 |

## 13. 待决策事项

产品取舍由用户决定；下面每条都给出推荐，用户没意见就按推荐执行。

| 编号 | 问题 | 推荐 | 备选与影响 |
| --- | --- | --- | --- |
| Q-01 | 工具名称与位置 | 「录音」，放在媒体类别，路由 `/tools/media/recorder` | 也可放独立的「音频」类别，但会新增类别并牵动目录与测试 |
| Q-02 | I1 是否包含麦克风混入 | 不含，I2 再做 | 含则要处理两路时钟与回声，I1 变大 |
| Q-03 | 默认格式 | MP3 192 kbps（最大兼容），同时提供 FLAC、WAV 无损 | 默认 FLAC 更适合留存，但部分设备兼容性差 |
| Q-04 | 默认保存位置 | `音乐\FusionKit 录音` | 也可默认与最近一次相同 |
| Q-05 | I3 是否要做原生助手 | 先做 I1，看用户是否真的需要「只录某个应用」 | 要做则需先补 MSVC 或 Rust 工具链、运行时登记与许可审查（可参考微软官方 ApplicationLoopback 示例，使用前需复核许可） |
| Q-06 | 全局快捷键 | I2 提供，默认不启用，由用户设置。**实际**：已提供，默认启用，可改键或整体关闭（附录 B） | 过早提供可能与其他软件冲突 |
| Q-07 | 版权提示文案 | §9 末行的一次性提示 | 需要你确认措辞 |

## 14. 文档落地方式

本文是一份面向评审的整体设计。批准后，按 spec-driven 流程落成：

```
docs/features/audio-recorder/
├─ discovery.md          已有
├─ design.md             本文，批准后按下面拆分
├─ brd.md                业务目标、范围外、路线图（取自 §1、§12.1）
├─ spec.json             增量、批准状态与决策（Q-01～Q-07 的结论）
├─ requirements.md       R/AC（取自 §11.2，每条 AC 绑定到需求）
├─ tasks.md              任务与验证计划（取自 §12.2）
└─ records/              每个任务的实施与验收证据
```

拆分时 AC 的唯一来源是 `requirements.md`；本文的 §11.2 只是评审用副本，拆分后在本文里改成引用，避免两处漂移。

I0 开始前，建议把 `discovery.md` 的 U-01～U-08 先跑完。如果 U-06 不通过，整个 I1 要改方案，那时本文的 §3 D-1 与 §5 需要重写。

## 15. 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 方案 A 依赖 Chromium 行为，升级 Electron 可能改变（如视频源要求、`restrictOwnAudio` 语义） | 采集失效或行为变化 | 探针脚本可重复运行；Electron 升级清单里加一项；采集在 `PcmFrameSource` 后面，可替换 |
| U-01 不通过，空闲时无帧 | 时间轴偏移 | §5.4 的补零兜底已在设计中；AC-REC-03 专门验收 |
| 隐藏窗口在后台被系统降权 | 丢帧 | `backgroundThrottling:false`；U-06 实测；帧数与墙钟对比能发现 |
| 长时间录制磁盘占用大（16-bit 48 kHz 立体声约 11.5 MB/分钟，约 690 MB/小时） | 磁盘满 | 开始前显示预估；低空间提示；体面停止 |
| 用户误以为 DRM 内容能录 | 录到静音后误判为工具坏了 | 「没有检测到声音」提示里写明可能原因；首次使用提示 |
| 录音涉及隐私与版权 | 误用风险 | 不联网、可见状态、不允许 Agent 触发、首次使用提示 |
| 复用媒体转换的发布层造成耦合 | 改一处坏另一处 | T-FIN-01 要求只用公开出口，并以现有测试护栏；必要时抽共享层，不改变转换行为 |


## 附录 A：I1 实现记录（相对本文的偏差与新发现）

- **权限**：`getDisplayMedia` 在 Chromium 146 中会向 session 请求 `media` 权限（不止 `display-capture`）。宿主 session 的权限请求/检查处理器仅对宿主自己的 WebContents 放行这两项。
- **应答方式**：`setDisplayMediaRequestHandler` 仅在“启动待决”期间、且只对宿主自身 frame 应答 `{ video: request.frame, audio: 'loopback' }`；仅音频的应答会失败，视频轨取到后立即停止。
- **预加载构建**：宿主需要独立的内部预加载，`vite.config.ts` 因此有两个 preload 入口，并设置 `output.inlineDynamicImports: false`；宿主预加载不得 import 共享代码（沙盒预加载无法加载分块），常量在其内自包含。
- **采集源结束**：采集源意外结束时自动收尾并保存已录部分，带 `source_ended` 警告，而不是丢弃。
- **输出命名**：新增 `namePrefix`；发布沿用不覆盖规则（`numberedName`）。
- **转换器衔接**：`electron/main/media-converter/index.ts` 新增 `addPaths(paths)`，录音完成后可“在转换器中打开”。
- **完成状态**：只有写完日志并移除暂存音频后，列表才显示“已保存”，避免出现“已保存但暂存仍在”的瞬间。
- **实测**：真实回环（Windows）启动约 261 ms，时长、音调、暂停扣除均正确，MP3 保存并列出；合成源 E2E 通过。
- **采集规格显示**：录音面板在开始前显示固定规格（48 kHz · 16 位 · 立体声），录制中显示实际规格，并附上系统自报的流格式（取自采集轨的 `getSettings()`，未报告则不显示；与写入规格不同时标注“已转换”）。录音列表每条记录显示采集规格与保存格式（无损或码率），规格存在会话日志里，历史记录同样可看。真机回环实测系统自报 48 kHz 立体声。
- **未做**：标题栏录音胶囊、“发送到字幕工作台转写”、长时（U-05）探针、原生助手（I3）。

## 附录 B：快捷键、命名与记录管理（I1 之后的完善）

- **命名**：目前只录系统声音，工具名与说明据此收窄为“系统录音 / System Audio Recorder / システム音声録音 / 系統錄音”，说明明确“不是麦克风”。文件名前缀同步为“系统录音”。若将来支持其他录音来源，再恢复通用名称。
- **全局快捷键**：用 Electron `globalShortcut` 注册，软件在后台或最小化时也能控制录音。默认 Ctrl+Alt+R 开始 / P 暂停·继续 / S 停止并保存 / D 放弃；可在页面“快捷键”面板中改键、清除、恢复默认、整体关闭。设置保存在 `<userData>/audio-recorder/shortcuts.json`。
  - 组合必须带修饰键（Ctrl / Alt / Shift 至少一个）、不含 Windows 键；同一组合不能分配给两个操作（`shortcut_conflict`）。被其他软件占用时该项标记“不可用”，不影响其他键。
  - 改键时由主进程暂时释放所有全局快捷键（`holdShortcuts`，最长 30 秒自动恢复），避免输入的组合被自己触发。
  - 放弃录音为破坏性操作，需 4 秒内连按两次，第一次只提示。其余操作在不适用的状态下不做任何事。
  - 快捷键触发后用静音系统通知反馈（静音，避免提示音被录进去）；文案由页面在加载时同步给主进程（`syncPreferences`，存于 `preferences.json`，同时保存按快捷键开始录音时使用的格式、码率、文件夹等设置）。
  - 限制：软件从未打开过录音页时，快捷键沿用上次同步的设置；首次使用前会按默认设置。
- **记录的持久化**：每次录音在 `<userData>/audio-recorder/sessions/<id>/` 有一个日志，列表由这些日志生成，重启后仍在。已完成的记录最多保留最近 30 条（保存时自动淘汰最旧的），只淘汰记录，不删音频文件；未完成（失败/中断）的记录与其暂存音频一直保留，直到用户手动处理。
- **清理与删除**：列表头“清空记录”只清除已完成的记录，不碰音频文件、不动未完成项；单条记录可“移到回收站”（确认后连同文件，记录一并移除）或“移除记录”（保留文件）。
- **验证**：单元测试覆盖快捷键注册、冲突、持久化与损坏恢复、命令行为、列表清理与淘汰；Electron E2E 用真实键盘事件（`keybd_event`）验证开始/暂停/继续/停止、放弃需连按两次、关闭后失效、改键冲突与 Esc 取消、清空与移到回收站（测试用 stub，不动用户回收站）。

## 附录 C：macOS 支持、自动开始与停止、界面完善（2026-12-14）

本附录与正文冲突时以本附录为准（D-6、§1.3 的“macOS 暂不支持”、§8.2 的电平条、附录 A“未做”中的标题栏胶囊与转写衔接）。

### macOS

- **采集**：Electron 41.10.6 / Chromium 146 在 macOS 上同样接受 `{ video: request.frame, audio: 'loopback' }`，不需要任何 feature 开关，也不需要屏幕录制权限。实测（macOS 27.2.1，Mac mini）1000 Hz 测试音的频率与幅度都原样录到。Electron 的类型注释仍写“仅 Windows”，以实测为准。
- **系统要求**：macOS 14.2 及以上（系统音频 tap 从该版本开始提供）；更低版本不显示工具，路由页说明原因。14.2 至 26 未在真机上验证。
- **权限**：`Info.plist` 需要 `NSAudioCaptureUsageDescription`（两个 electron-builder 配置的 `mac.extendInfo`）。没有权限时 `getDisplayMedia` **不会报错**，而是返回一条 `readyState` 已为 `ended` 的音轨，也不触发 `ended` 事件；采集页检查这一点并报告 `permission_denied`，页面给出说明和系统设置入口。首次询问期间启动超时放宽到 120 秒。
- **调试注意**：权限记在“负责进程”上。从终端、Playwright 或其他应用直接启动 Electron 可执行文件时，负责进程是那个应用，会被静默拒绝；要录到真实声音，需用 `open -n -a …/Electron.app --args <项目目录>` 启动。
- **编码**：随附的 macOS ffmpeg 只有 `pcm_s16le` 编码器，因此 M4A、FLAC 用系统自带的 `/usr/bin/afconvert`（固定绝对路径，不查 PATH），WAV 直接复制。它不能写 MP3 和 Ogg Opus，所以 macOS 不提供这两种格式，默认 M4A。单声道 AAC 最高 256 kbps。
- **差异**：`restrictOwnAudio` 在 macOS 上会被接受但不生效（实测仍录到本应用的声音），改用下面的静音方式；快捷键显示为 `⌃⌥R` 形式；“回收站”改称“废纸篓”；不显示“转换格式”（音视频转换仅 Windows）。

- **本应用的声音**：`excludeOwnAudio` 在 macOS 上显示为“录制时将 FusionKit 静音”，默认开启。启动采集前由 `app-mute.ts` 对除采集窗口外的所有窗口调用 `setAudioMuted(true)`，录制中新开的窗口同样静音；暂停、停止、放弃、启动失败和退出时恢复，只恢复由它静音的窗口。快照用 `appMuted` 表示，标题栏胶囊据此显示静音图标。应用的系统通知由系统播放提示音，不属于任何窗口，因此两个平台都在录制期间改为静音通知（`keepsAppSilent`）。“播放”打开的是系统默认播放器，属于其他应用，仍会被录到。
  - 实测（macOS 27.2.1）：FusionKit 播放 1500 Hz、系统另播 700 Hz。开关关闭时两者都录到（幅度 1311 / 1299）；开启时 1500 Hz 为 0，700 Hz 仍为 1299。

### 参数与自动化

- **声道**：立体声或单声道。单声道在写入暂存文件时混合，波形仍按左右声道显示。
- **有声音时再开始**：采集立即开始，但峰值达到 −60 dBFS 前不写入；保留触发前约 0.3 秒，避免切掉开头。快照用 `waitingForSound` 表示。等待期间停止不留下任何文件。
- **安静后停止**：10 秒至 5 分钟。只在听到过声音之后才计时；结束时剪到最后一次有声之后 1 秒。
- **最长录制**：5 分钟至 3 小时，按已录时长计算，不含暂停。
- 自动结束的原因记在日志的 `autoStop`（`silence` / `duration`），不属于警告。

### 界面

- 两条电平条改为实时波形：上半为左声道，下半为右声道，用 canvas 绘制，每秒约 15 次更新不触发 React 渲染；离开页面后再回来波形仍在。无障碍的 `meter` 保留。
- 格式与规格合并为面板右上角一行；系统自报格式移到悬停提示。去掉设置里只读的“录制来源”。
- 标题栏录音胶囊：除录音页外的任何页面显示时长与停止按钮。保存结果提示和快捷键设置同步移到这里，不再依赖录音页打开，因此附录 B“从未打开过录音页时沿用上次设置”的限制只剩启动后的瞬间。
- 录音记录：常用操作为播放（系统默认播放器）、转写为字幕、在文件夹中显示；其余收进“更多”。
- 2026-12-22 更新：“播放”改为在记录里展开播放器，通过 `fusionkit-media://recording/<id>` 直接读取原文件，可拖动和变速，并保留“用其他应用播放”；录音进行中不能播放，正在播放的会暂停。“更多”里新增“重命名”：校验文件身份后，混音与 `.tracks` 文件夹一起改名并更新校验信息，遇到同名文件时拒绝，中途失败会把文件夹改回原名。
- **转写衔接**：`transcriptionSource` 是唯一会把路径交给渲染进程的请求，只在用户点击时、只对本工具保存且仍存在的文件生效；随后走字幕工作台已有的 `authorizeTranscriptionPaths`，不新造导入入口，也不自动开始转写。

### 验证

- 单元测试覆盖等待声音、安静停止与剪尾、最长时长、单声道、权限错误、平台判断，以及在 macOS 上用 `afconvert` 真实编码（FLAC 解码后与原始数据逐字节一致）。
- macOS Electron：合成声源走完录制、标题栏停止、保存、转写衔接；真实系统声音录制、等待、自动停止通过；权限被拒的提示用真实拒绝验证。
- **未验证**：本次改动后的 Windows 真机；安装包中的授权弹窗（应用未签名，更新后系统可能重新询问）；macOS 长时间录制；录音中切换输出设备。

## 附录 D　单路输入录音

本附录更新前文关于只支持系统声音的范围。工具显示名改为「录音」，路由保持不变。Windows 与 macOS 14.2+ 用户可选择系统声音或一个输入端点。双路混音、原生多通道映射和剪辑另行规划。

- 应用启动时使用系统声音。切到输入设备时只枚举音频输入，可刷新列表。选过的设备标识保存在本地偏好中，设备标识若失效，需要重新选择。快捷键设置不接受输入设备标识，后台启动只录系统声音。
- 隐藏窗口通过独立的 Electron 会话申请采集。只有试音或开始输入录制才打开设备。输入请求只允许音频。系统回环仍使用原显示媒体授权通道。选定端点时使用精确匹配，并核对采集结果。设备断开只重试原端点，不能识别具体端点时停止并保留已有录音。
- 试音只传电平，最多 10 秒，手动停止、切页、刷新、采集结束或退出时释放，不产生暂存文件或历史记录。正式录音沿用暂停、继续、自动启停、停止保存、异常恢复和转换、转写流程。输入设备名称随录音记录保存，原始设备标识不写入会话日志。
- Windows 测试先准备测试构建，设置 `FUSIONKIT_RECORDER_INPUT_E2E=1` 后运行 `test/audio-recorder/input.electron.test.ts`。用 Chromium 虚拟设备验证枚举、精确选择、试音和正式录制，再用合成输入验证线路输入与默认设备。实体设备、系统隐私弹窗及 macOS 真机须另验。

## 标记（2026-12-23）

- 录制中点“标记”或按全局快捷键（默认 Ctrl+Alt+M），记下当时已录制的毫秒数，暂停的时间不计入。等待第一声、暂停和未录制时不能标记；300 ms 内的重复按键算一次，每段最多 500 个。
- 标记存在录音日志的 `marks` 里，立即写入；写入失败时由下一次心跳补写。自动停止剪掉安静结尾后，落在结尾里的标记一并去掉。异常退出后恢复的录音保留标记。
- 从录音记录打开音频剪辑时，标记换算成原音频的位置并存进剪辑草稿。剪掉的部分连同标记一起隐藏，撤销后恢复。
- 旧的快捷键设置没有这一项，读取时补上默认键；如果默认键已经用于其他操作，则留空。
