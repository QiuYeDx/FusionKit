# 音频剪辑 · 阶段 B

[功能方案](README.md) · [交互原型](prototype.html) · [时间线](../../../src/audio-editor/timeline.ts) · [渲染和导出](../../../electron/main/audio-editor/render.ts)

## 上手

从「工具 → 媒体 → 音频剪辑」打开或拖入一个文件。也可以点已保存录音旁边的剪刀。视频和多音轨文件先选一条音轨，最后只输出音频。

1. 单击波形定位，拖动框选，拖动选区两端微调。时间框支持输入秒数、分秒或时分秒。聚焦时间轴后按左右键微调 10 毫秒，按住 Shift 则每次移动 1 秒。
2. 空格播放或暂停，I 和 O 标记起止点。「试听删后接缝」跳过拟删除范围，播放前后各 1.5 秒，靠近两端时自动缩短。
3. Delete 删除选区。「仅保留选区」截出一段。「分割」在播放位置切开，点击波形下的片段编号可选中整段。Ctrl / ⌘ + Z 撤销，增加 Shift 重做。最多保留 100 步操作，重启后可用「恢复原音轨」重新开始。
4. 「整体音量」作用于全部声音。「选区音量」只改选中的一段，拖到 0 或点喇叭即静音，时长不变。淡入和淡出可选 0.2–10 秒，波形按实际音量显示。选区导出采用整段时间线上的音量变化。若需要在选区两端淡化，先点「仅保留选区」。静音时禁止试听和导出。录音期间暂停本工具的试听和新波形分析。
5. 「降噪」自动找一段只有背景声的地方作样本，分轻、中、强三档。找不到时，在时间轴上选一段没有人说话的地方（0.3–10 秒），点「用选区作样本」。「统一音量」拉近忽大忽小的说话声，并把整体调到所选的目标响度。播放时可以随时切换「处理后」和「原声」，快捷键 B。
6. 「查找停顿」列出超过设定时长的安静部分，并标在波形上。取消不想动的，点一行可以试听缩短后的效果，再点「缩短」一次处理。安静判定按这段录音的背景噪声和说话音量自动给出，也可以手动调。
7. 选择「整段成品」「只导出选区」或「按片段分别保存」，可另选格式、音质和保存文件夹。成品以原名加「-剪辑」命名，重名自动编号。按片段保存时为「原名-剪辑-01 片段名」，整组共用一个编号。完成后可以播放、定位、送去转写或转换。转写由用户在字幕工作台启动。

## 数据和边界

- 仅在本机处理。主进程接收录音 ID、原生选择结果或预加载层从拖入文件取得的路径。后续请求使用会话 ID 和音轨索引，主进程校验片段边界和效果参数。
- 时间线以 48 kHz 整数帧表示，源片段为按时间递增的左闭右开区间，最多 2048 段。分割保留相邻片段，解码时可合并相邻读取。波形按 30 秒分块，缓存不同精度的峰值。试听按最多 5 秒一块调度。试听、波形与导出共用按原音频对齐的 30 秒解码窗口。随机读取时提前解码，重采样后按帧截取所需区间。
- 打开视频时，所有音轨都按主画面的起点和时长对齐。画面前的声音会被截去，音轨晚开始或早结束的空白部分补静音。波形、试听、导出和外部字幕使用同一时间轴。纯音频仍按音轨自身的时长编辑。
- 草稿保存在应用数据目录下的 `audio-editor`，包含原路径、指纹、所选音轨、片段和效果，不含音频。字幕正文单独存储，旧版草稿会在保存时迁移。每份源文件保留最近一次剪辑，切换音轨会开始新的剪辑。重新定位会核对大小、修改时间和文件头、中、尾的抽样摘要。它不是全文件哈希，修改时间发生变化的副本需要重新剪辑。
- 变速存在 `edit.speed` 和 `edit.paces` 里，范围 0.5–4 倍，单独设定的最多 64 段。时间轴仍按原来的长度显示，成品长度另外标出；淡入淡出、音量和声音处理都按时间轴计算，变速在它们之后进行。
- 变速算法是 [stretch.ts](../../../src/audio-editor/stretch.ts)（WSOLA）：每 20 ms 在前后 15 ms 内找波形最接近的位置衔接，所以音高不变。试听在界面里处理，导出在主进程处理，用的是同一份代码，不依赖各平台的 FFmpeg。每段的长度精确到采样，没有变速的部分原样保留。
- “最近剪辑”直接列出草稿文件夹里最近修改的 30 个剪辑，视频裁剪相同。界面只拿到文件名和所在文件夹的名称，不拿完整路径。重新打开时要核对指纹，原文件移动后由用户重新选择；移除记录会删掉草稿、字幕正文和缩略图，不动原文件。
- 选区音量（`levels`）和片段名（`names`）按原音频时间保存，之后再剪也跟着原来的声音走。音量变化在边界处用 10 毫秒过渡，恰好落在切点上时不过渡。
- 缩短停顿产生的接缝记在 `glue` 里：它们不算片段边界，因此不会让分段导出多出文件；接缝前后各 5 毫秒压低音量，避免爆音。在接缝处分割可以把它变成真正的边界。用户自己剪出的接缝保持逐帧拼接，不做处理。
- 停顿在界面侧用波形的 10 毫秒峰值查找（[pauses.ts](../../../src/audio-editor/pauses.ts)），与波形共用读取缓存。用户主动静音的部分不算停顿。
- 降噪（[denoise.ts](../../../electron/main/audio-editor/denoise.ts)）是自带的频谱维纳滤波，2048 点、四分之三重叠，双声道共用增益。没有用 FFmpeg 的 `afftdn`：在带粉红噪声和 50 Hz 电流声的说话样本上，它只降约 1.5 dB，且有 25 毫秒延迟；自带实现按档位降约 8、14、24 dB，各平台结果相同。按 30 秒原音频块处理，每块多读前 1 秒让滤波稳定。运算在主进程分片进行，每约 6 毫秒让出一次。双路录音只处理麦克风。
- 响度按 ITU-R BS.1770 测量（[loudness.ts](../../../src/audio-editor/loudness.ts)），K 加权功率随波形峰值一起读取，每 100 毫秒一个值。统一音量按剪辑后的时间线计算增益曲线：以约 3 秒窗口拉近各句，最多增减 12 dB，停顿沿用前后说话的增益，不会把底噪抬起来；最后整体补到目标响度，最多 30 dB。用户单独调过的选区音量不参与计算，仍保持相对差别。
- 开启统一音量后，峰值限制在 -1 dBFS（按采样值，不是真峰值），提前和延后各约 20 毫秒平滑。限制器只依赖附近的声音，因此试听和导出逐采样一致。
- 旧草稿里的淡入淡出是开关，读取时换算成 0.2 秒。
- 单声道保持单声道，其余输出为立体声。Windows 和 macOS Apple Silicon 都提供 WAV、FLAC、MP3、M4A 和 Opus，有损格式 96–320 kbps。使用 48 kHz、16 位 PCM 中间文件，受标准 WAV 约 4 GiB 上限约束。压缩导出需同时容纳临时 WAV 和编码结果。导出完成后校验音轨和时长，再以不覆盖方式发布。
- 阶段 B 提供单轨编辑。[阶段 C](dual-recording.md) 增加双路录音、分轨混音和联动剪切。[阶段 D](video-trimmer.md) 增加按文字选段、字幕时间映射和视频裁剪。字幕工作台工程回写留待后续。

## 验证

在仓库根目录用 PowerShell 运行。Electron 测试使用独立配置、临时合成文件和虚拟输入设备。

```powershell
node node_modules/vite/bin/vite.js build --mode=test
node scripts/check-preload-bundle.mjs
$env:FUSIONKIT_TEST_WINDOW = 'quiet'
$env:FUSIONKIT_EDITOR_E2E = '1'
$env:FUSIONKIT_RECORDER_INPUT_E2E = '1'
$env:FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic'
node node_modules/vitest/vitest.mjs run --minWorkers=1 --maxWorkers=1 test/audio-editor test/audio-recorder/input.electron.test.ts
```

[编辑测试](../../../test/audio-editor/editing.test.ts) 覆盖选区音量、片段命名、停顿查找和音量过渡。[声音测试](../../../test/audio-editor/sound.test.ts) 覆盖降噪量、噪声样本查找、目标响度、限制器，并把响度与 FFmpeg `ebur128` 对照（相差不超过 0.2 LU）。[单元测试](../../../test/audio-editor/timeline.test.ts) 覆盖切点映射、接缝、时间精度、增益和参数校验。[Electron 测试](../../../test/audio-editor/editor.electron.test.ts) 校验 24 秒删去 3 秒的实际音频、重名副本、输出交接、视频音轨、三小时素材首尾分块、取消、重启和重新定位。[录音交接测试](../../../test/audio-recorder/input.electron.test.ts) 使用 Chromium 虚拟麦克风和合成线路输入。

在搭载 Apple 芯片的 Mac 上，先按[媒体工具构建说明](../../../scripts/media-tools/build-macos-arm64.mjs)准备 `build/media-tools-resources`，再在仓库根目录运行：

```bash
node_modules/.bin/vite build --mode=test && node scripts/check-preload-bundle.mjs
FUSIONKIT_TEST_WINDOW=quiet FUSIONKIT_EDITOR_E2E=1 FUSIONKIT_RECORDER_INPUT_E2E=1 FUSIONKIT_TEST_RECORDER_SOURCE=synthetic node_modules/.bin/vitest run --minWorkers=1 --maxWorkers=1 test/audio-editor test/audio-recorder/input.electron.test.ts
```
