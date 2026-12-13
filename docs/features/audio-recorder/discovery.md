# 系统录音工具 调研与可行性实测

> 日期：2026-12-12
> 状态：draft（未批准）
> 用途：为 [design.md](design.md) 的技术选型提供证据。本文只放事实、实测和结论，不放设计。

## 1. 要解决的问题

用户要一个便捷的录音工具，Windows 优先，**重点是录系统正在播放的声音，不是麦克风**。典型场景：

- 录直播、网课、会议回放、视频里的声音，随后拿去转写成字幕；
- 录游戏或软件里的音效、配乐片段；
- 没有下载入口的流媒体音频留存。

现有工具的问题：

- Windows 自带的「录音机」只录麦克风；
- 要录系统声音，普通用户得去开「立体声混音」，很多声卡驱动没有这个选项；
- Audacity、OBS 能做，但是要配置设备、术语多，录完还要再导出；
- 在线录音网站要上传、有时长限制。

FusionKit 已经有「字幕工作台」和「音视频转换」，录音可以接在它们前面：**录 → 转写 → 翻译**，整条链路都在本机完成。

## 2. 本仓库现状（已核对）

| 事实 | 依据 |
| --- | --- |
| Electron 41.10.6，Chromium 146.0.7680.216 | `node_modules/electron/package.json`；实测 `process.versions` |
| 旧音频工具（音频转文本、实时字幕等）已于 2026-10-14 移除，仓库里没有任何 `getUserMedia`、`getDisplayMedia`、`MediaRecorder`、`desktopCapturer` 的使用 | 对 `src/`、`electron/` 全文检索无命中；`.agents/skills/fusionkit-pitfall-guard/references/index.md` 开头说明 |
| 媒体转换（v0.6.0，Windows 专用）的范围外明确写了「屏幕录制、麦克风录音」 | `docs/features/media-converter/brd.md` 「范围外」 |
| 随附 ffmpeg 8.1.2（LGPL，BtbN）**没有任何 WASAPI 输入设备**，只有 `dshow`、`gdigrab`、`lavfi`、`openal`、`vfwcap` | 本机运行 `ffmpeg -devices` |
| 随附 ffmpeg 具备录音需要的全部编码器：`libmp3lame`、`aac`、`libopus`、`flac`、`alac`、`pcm_s16le`、`pcm_s24le`、`pcm_f32le` | 本机运行 `ffmpeg -encoders` |
| 本机没有 MSVC、cmake、cargo、rustc；只有 dotnet 和 Python | `where.exe cl cargo rustc cmake msbuild`；找不到 `vswhere` |
| 已有安全输出发布层、ffmpeg 运行时校验、电源阻止、工具注册、四语言 i18n、受信任主窗口 IPC 模式 | `electron/main/media-converter/engine/{output,runtime}.ts`、`electron/main/power.ts`、`src/pages/Tools/_shared/toolMeta.ts` |
| Electron 的 `Streams.audio` 支持 `'loopback'` 与 `'loopbackWithMute'`，只支持 Windows | `node_modules/electron/electron.d.ts` 中 `interface Streams` |

结论：

1. 不能靠 ffmpeg 采集系统声音，必须用 Electron 的 loopback 或自带原生采集程序。
2. 编码、封装、安全发布都可以复用现有能力，不必新造。
3. 这台机器没有原生工具链。如果方案依赖原生程序，要先补工具链，这是成本，不是小事。

## 3. 采集方案对比

| 方案 | 做法 | 优点 | 缺点 |
| --- | --- | --- | --- |
| **A. Electron loopback** | 隐藏窗口里 `getDisplayMedia`，主进程用 `setDisplayMediaRequestHandler` 返回 `audio: 'loopback'` | 无需原生代码、无需新依赖；与现有构建、打包、签名流程零冲突 | 只能录默认输出设备的整体混音；不能选设备、不能只录某个应用；依赖 Chromium 行为 |
| **B. 原生 WASAPI 助手程序** | 独立 exe：`AUDCLNT_STREAMFLAGS_LOOPBACK` 录设备，或 process loopback 录指定进程树；通过 stdout 管道给主进程 | 能选设备；能只录某个应用，或排除某个应用；不绑定渲染进程；崩溃不影响主程序 | 要新工具链、新打包与哈希校验流程、新许可审查；工作量显著更大 |
| C. N-API 原生扩展 | 在主进程里加载 `.node` | 少一个进程 | 崩溃会带走主进程；Electron ABI 与签名、加载证明的坑已有多条（FK-PIT-0065、0080） |
| D. ffmpeg `dshow` + 虚拟声卡 | 让用户装 VB-Cable 之类的驱动 | 无 | 要用户装驱动，违背「便捷」；排除 |
| E. 让用户开「立体声混音」 | 只是引导 | 无开发量 | 很多声卡没有该选项，不可靠；排除 |

对 B 的 Windows 能力说明（来自微软文档，未在本机实测）：

- 设备环回：Vista 起可用，录的是整个输出设备的混音，没声音时不产生数据包；
- 进程环回（`ActivateAudioInterfaceAsync` + `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`）：能只录某个进程树，或排除某个进程树；官方文档标注的最低版本为 Windows 10 build 20348。进程环回的格式由调用方指定，不能询问设备混音格式。

## 4. 本机实测（方案 A）

### 4.1 环境与方法

- 机器：Windows 11（`10.0.26200`）；Electron `41.10.6`；Chromium `146.0.7680.216`。默认输出设备型号未记录。
- 方法：在 `%TEMP%` 下建一次性 Electron 工程（不在仓库内），隐藏窗口调用 `getDisplayMedia`，用 `ScriptProcessorNode` 统计收到的采样数和每 0.5 秒的 RMS；3 秒后由主进程用 PowerShell 播放 `C:\Windows\Media\Alarm01.wav`。每次运行 8–10 秒。实验后已删除临时文件，并确认没有遗留 Electron 进程。
- 这是**可行性探针**，不是性能或稳定性测试。样本数极小，每个变体 1 次。

### 4.2 结果

| # | 变体 | 结果 |
| --- | --- | --- |
| 1 | handler 只返回 `{ audio: 'loopback' }`（不给视频），`getDisplayMedia({video:true, audio})` | **失败**：`AbortError: Invalid capture constraints`。结论：必须给一个视频源 |
| 2 | handler 返回 `{ video: <屏幕源>, audio: 'loopback' }`，拿到流后立即停掉视频轨 | 成功，约 0.9 秒拿到流；10 秒内收到 479232 帧，约为按墙钟应有帧数的 99.8%；警报声清晰可见（RMS 从约 0.0001 升到约 0.08，持续约 4.5 秒，与播放时段吻合） |
| 3 | 同 2，另外在音频约束里加 `restrictOwnAudio: true` | 约束被接受，轨道设置里有 `restrictOwnAudio` 字段；采集同样成功。**本次实验里应用自身没有播放声音，所以没有验证「排除自身声音」的实际效果** |
| 4 | handler 返回 `{ video: request.frame, audio: 'loopback' }`，即把**发起请求的宿主页面自己**当视频源 | 成功，约 0.16 秒拿到流（比屏幕源快得多）；8 秒内收到 99.2% 的帧；警报声的峰值 0.316 |

补充观察：

- 音轨设置：`sampleRate: 48000`，`channelCount: 2`，`deviceId: "loopback"`；`AudioContext` 采样率也是 48000。
- 实验 4 的视频轨是「宿主页面」，`displaySurface: "browser"`，不涉及屏幕捕获。
- 首次实验里 `ScriptProcessorNode` 没连到 destination，因此收到 0 帧。这是测试代码问题，不是方案问题，修正后正常。正式实现要用 `AudioWorklet`。

### 4.3 结论

1. **方案 A 在本机可行。** 采集到了真实系统声音，帧率稳定。
2. **用 `request.frame` 作为视频源。** 它避免了屏幕捕获，所以不涉及屏幕选择、不需要 `desktopCapturer`，也可能避开系统的屏幕捕获提示（后者未目视验证，见 §5）。
3. 视频轨拿到流后必须立即 `stop()`，只保留音频轨。
4. 麦克风声音不会出现在这条流里（`deviceId: "loopback"`，来源是输出设备的环回）。

## 5. 仍未验证的事项

下列每一项都可能改变设计。设计文档把它们列为 I0 探针任务，I1 开工前要有结论。

| 编号 | 未知项 | 为什么重要 | 验证方法 |
| --- | --- | --- | --- |
| U-01 | 输出设备**完全空闲**（没有任何应用在出声）时，是否仍持续有帧到达 | WASAPI 设备环回在空闲时不产生数据包；如果 Chromium 不补齐，文件时长会比墙钟短，后面的内容整体前移 | 关闭所有出声的应用，用探针录 30 秒，比较帧数与墙钟 |
| U-02 | 录制中切换默认输出设备（插拔耳机、切蓝牙、切 HDMI）会怎样 | 很常见；可能断流、静音或采样率变化 | 录制中手动切换设备；记录轨道 `ended`、`onmute`、帧中断时长 |
| U-03 | `restrictOwnAudio: true` 是否真的排除 FusionKit 自身（例如字幕工作台的试听）的声音 | 防止录到自己 | 在宿主页之外让应用自身播放测试音，对比有无该约束 |
| U-04 | 系统是否显示屏幕共享/捕获指示（黄色边框、任务栏图标、通知）；用 `request.frame` 时是否不显示 | 影响用户信任，也影响「便捷」 | 目视检查；探针窗口设为可见 |
| U-05 | 2 小时以上连续采集的稳定性：内存、帧间隙、时钟漂移 | 录课、录会议常超过 1 小时 | 合成信号或长视频持续录 2 小时，按 §4.1 的统计方法记录 |
| U-06 | 隐藏窗口在最小化、锁屏、显示器关闭、系统睡眠恢复后是否仍持续出帧 | 后台录制是核心用法 | 开启 `backgroundThrottling:false`，上述各状态各测一次 |
| U-07 | 受 DRM 保护的音频（部分流媒体应用、受保护播放路径）是否被静音 | 需要给用户准确提示，不能让用户以为录坏了 | 用 1–2 个常见流媒体应用测试，记录结果 |
| U-08 | 蓝牙耳机通话模式（HFP，窄带 16 kHz）或设备采样率变化时，轨道采样率与音质变化 | 影响重采样与「质量」承诺 | 与 U-02 一起测 |
| U-09 | 进程环回在目标机上的实际可用范围（仅 I3 需要） | 决定 I3 要不要做、Win10 如何回退 | I3 前用微软官方示例在目标机器验证 |

## 6. 排除项与依据

- **不用 ffmpeg 采集**：已实测，随附 ffmpeg 没有 WASAPI 输入设备。
- **不自带第三方 ffmpeg 或读取系统 PATH**：与 FK-PIT-0023、媒体转换 BRD 的既定约束冲突。
- **不要求用户安装驱动或开启立体声混音**：违背「便捷」。
- **I1 不做原生助手**：方案 A 已可行，而且本机没有原生工具链；先用 A 把整条链路（采集、落盘、编码、发布、恢复、界面）做通，再按用户需要决定是否做 B。这符合 FK-PIT-0026（前置证据与产品风险相称）和 FK-PIT-0027（先用已有能力，再考虑自建原生桥）。
