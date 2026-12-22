# 双路录音与分轨混音 · 阶段 C

[设计方案](README.md) · [音频剪辑](audio-editor.md) · [采集宿主](../../../public/audio-recorder-host.js) · [分轨保存与恢复](../../../electron/main/audio-recorder/dual.ts)

## 如何使用

1. 进入「工具 → 媒体 → 录音」，选择「同时录制」。选定麦克风、线路输入或其他输入设备。试音只检测输入电平。普通启动和后台开始快捷键仍使用系统声音。
2. 开录前调整两路混音音量。默认各 50%，相加后峰值可能超过上限时会提示。每条原轨保持采集电平。建议戴耳机，排除应用自身声音仅作用于系统回环，无法消除麦克风收到的扬声器声音。
3. 默认勾选「保留两条原声 WAV」。取消勾选后只保存混音，成功保存并完成校验后清理暂存文件。正式录音不实时回放，暂停期间设备仍保持连接。
4. 停止后列表显示一条记录。播放、转写和转换使用混音。点击原轨名称可以在文件夹中定位。移到回收站时只处理混音及明确勾选的原轨。清空历史和记录淘汰不删除成品或原轨。
5. 从录音记录点击剪刀进入剪辑器。两条完整原轨可用时，切点和时间选区联动，分别支持音量、静音、单听和选区静音。例如只消除一句话间的咳嗽，选中时段后点击输入设备行的「选区静音」，其余声音和总时长都保留。试听、另存、撤销和草稿恢复共用这份编辑状态。单听也会影响导出，导出完整混音前要退出单听。
6. 只有混音可用时，仍可单轨剪辑。单独从文件选择器打开一个音频文件按普通单轨处理。需要重新混音时请从录音记录进入，并保留原始目录结构。

## 文件和空间

以 `双路录音 2026-12-20 12.30.00.mp3` 为例，同一目录下有 `双路录音 2026-12-20 12.30.00.mp3.tracks`。其中 `system.wav`、`input.wav` 分别保存系统声和输入原声，`tracks.json` 记录增益、帧数、暂停点和缺口。每路保存为 48 kHz、16 位立体声，保留线路输入的左右声道，单声道麦克风复制到左右声道。

| 内容 | 每小时约占空间 |
| --- | ---: |
| 两条原轨 | 1.38 GB |
| 两条原轨和暂存混音 | 2.07 GB |
| 最终 WAV 混音 | 0.69 GB |
| 最终 MP3 混音（192 kbps） | 0.086 GB |

保存期间需要同时容纳暂存和成品，暂存与成品在同一卷时需相加。选择「只保留混音」同样需要双路暂存空间。磁盘余量不足将阻止启动或提前停止。保存失败后可以调整保存位置再恢复。

## 时间与恢复

- 一个 48 kHz AudioContext 连接两个输入，同一个 AudioWorklet 按 4,800 帧一组交付两路立体声。主进程校验顺序、帧数及同一时间线上的间隙。两路共同暂停、预录、裁尾和达到最长时长。检测到任一原始输入有声音即可触发自动开始。来源缺失期间不会按静音停录。
- 启动失败会释放已打开的设备，改为单路须用户明确选择。录制期间一条轨道中断时另一条继续，失联的输入仅尝试重连原端点。缺失部分补静音，记录来源、起点和长度。缺口按 100 毫秒采集块标记，不能恢复未采集的声音。
- 混音和两条原声各自写入独立 WAV 暂存。异常退出后根据完整帧修复文件头。混音损坏时可以从原轨重新生成，只有一条原轨健康时仍能保存它。保留原轨时，混音与分轨目录使用同一编号。先保存并核验原声和清单，再发布混音。若最后的日志更新中断，恢复会先核验并复用已交付的文件。未交付的录音重试时使用当前输出目录。
- 原轨的有效时长不同时，剪辑器核对清单中的实际帧数，显示短轨缺失的时长，在波形、试听和导出中给短轨末尾补静音，保留原文件。调整各轨音量、总音量和淡化后再统一限幅。

## 验证与边界

- [Electron 测试](../../../test/audio-recorder/dual.electron.test.ts) 用 440 Hz 和 1,000 Hz 合成源，验证两条原轨、混音每个样本、暂停恢复、切页标题栏、单听导出、单轨区间静音、只保留 MP3 和暂存清理。
- [宿主测试](../../../test/audio-recorder/dual-host.test.ts) 模拟设备热拔插、端点被替换和系统声启动失败。[会话测试](../../../test/audio-recorder/service.test.ts) 覆盖磁盘写入错误、压缩输出异常、缺口和独立恢复。
- [工作线程测试](../../../test/audio-recorder/dual-worklet.test.ts) 加速处理两小时的 128 帧输入，共 72,000 组。已知两个标记相隔 31 帧，检查首尾及中间抽样。测试覆盖软件时间线，不测驱动和硬件链路。
- Windows 和 macOS 仍需分别用真实回环和输入设备做同步验收。用同一脉冲同时送入两路，单独记录开始时偏差，连续录制两小时后对比末尾偏差。以偏差的变化量评估相对漂移，初始目标不超过 50 毫秒。还需实测休眠、拔插和权限撤销。

在 Windows 上用以下命令复跑双路专项。测试配置使用虚拟设备和合成音频。

```powershell
node node_modules/vite/bin/vite.js build --mode=test
node scripts/check-preload-bundle.mjs
$env:FUSIONKIT_TEST_WINDOW = 'quiet'
$env:FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic'
$env:FUSIONKIT_RECORDER_DUAL_E2E = '1'
$env:FUSIONKIT_RECORDER_STABILITY = '1'
node node_modules/vitest/vitest.mjs run --minWorkers=1 --maxWorkers=1 test/audio-recorder/dual-host.test.ts test/audio-recorder/dual-worklet.test.ts test/audio-recorder/service.test.ts test/audio-recorder/dual.electron.test.ts
```

在搭载 Apple 芯片的 Mac 上，先按[媒体工具构建说明](../../../scripts/media-tools/build-macos-arm64.mjs)准备 `build/media-tools-resources`，再在仓库根目录运行：

```bash
node_modules/.bin/vite build --mode=test && node scripts/check-preload-bundle.mjs
FUSIONKIT_TEST_WINDOW=quiet FUSIONKIT_TEST_RECORDER_SOURCE=synthetic FUSIONKIT_RECORDER_DUAL_E2E=1 FUSIONKIT_RECORDER_STABILITY=1 node_modules/.bin/vitest run --minWorkers=1 --maxWorkers=1 test/audio-recorder/dual-host.test.ts test/audio-recorder/dual-worklet.test.ts test/audio-recorder/service.test.ts test/audio-recorder/dual.electron.test.ts
```
