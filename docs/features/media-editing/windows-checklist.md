# 0.6.0 媒体工具 Windows 测试清单

12 月 27 日新增[导出范围和转写交接](export-handoff-2026-12-27.md)以及[双路会议、轻声录音和多音轨录播](media-followup-2026-12-27.md)三条验收路径。两批改动的结果及实机验证范围见[本轮 Windows 验收记录](windows-media-acceptance-2026-12-27.md)。

12 月 21 日 Windows 第三轮验证之后，分支又增加了播放、变速、降噪、分段导出、录音标记、重命名和画质对比等功能。Apple 芯片 Mac 上的验证记录见相应提交。Windows 补测分四步。

1. 准备环境
2. 跑自动测试
3. 手动试用
4. 打安装包（可选，发布前必须做）

时间不够时，先做第 1、2 步和第 3 步里标了 ★ 的项目。

命令都在 **PowerShell** 里运行，位置是仓库根目录。

## 1. 准备环境

需要 64 位 Windows 10 或 11、Node.js 18 以上、pnpm 8。

**1.1** 仅检查源码和已准备的构建资源时可以保留正在使用的应用。在启动开发版、回归或安装新版前，先保存工作并退出已安装的 FusionKit。

**1.2** 拉取代码并安装依赖：

```powershell
git switch v0.6.0
git pull --ff-only
pnpm install --frozen-lockfile
```

**1.3** 检查 FFmpeg 是否已经就位：

```powershell
Test-Path build\subtitle-studio-resources\transcription\win-x64\media\ffmpeg.exe
```

- 显示 `True`：跳到 1.4。
- 显示 `False`：FFmpeg 不随 Git 同步，可以从已安装的 FusionKit 0.5.2 复制，两个版本要求的文件相同：

```powershell
robocopy "$env:LOCALAPPDATA\Programs\FusionKit\resources\subtitle-studio\transcription" build\subtitle-studio-resources\transcription /E
```

如果安装时改过位置，把引号里的 `$env:LOCALAPPDATA\Programs\FusionKit` 换成实际的安装文件夹。复制后再运行一次 `Test-Path`，应显示 `True`。

**1.4** 确认 FFmpeg 能运行，第一行应出现 `ffmpeg version`：

```powershell
.\build\subtitle-studio-resources\transcription\win-x64\media\ffmpeg.exe -version
```

> 之后如果界面提示“缺少编码组件”，说明 FFmpeg 不在原位，回到 1.3 检查即可，不用重装。

**1.5** 只做静态检查时，到这里即可。这些命令不启动 Electron、Vitest 或录音设备。最后一条还需要第 4 节中的经典转写资源。

```powershell
pnpm exec tsc --noEmit
pnpm run i18n:check
node scripts/subtitle-studio/check-boundaries.mjs
node scripts/translation-knowledge/build-artifacts.mjs --check
node scripts/media-tools/audit-windows.mjs
```

## 2. 自动测试（会启动真实窗口）

静默模式会尽量让应用在屏幕外运行，系统弹窗仍可能出现。需要避免打扰时请推迟本节和第 3 节。以下配置使用合成音源，保留真实录音和全局按键测试的关闭状态。运行期间不要同时开着 `pnpm dev`，也不要重新构建。

**2.1** 构建测试包：

```powershell
pnpm run pretest
```

**2.2** 打开测试开关：

```powershell
$env:FUSIONKIT_TEST_WINDOW = 'quiet'
$env:FUSIONKIT_RECORDER_E2E_KEYS = '0'
$env:FUSIONKIT_RECORDER_STABILITY = '1'
$env:FUSIONKIT_TRIM_E2E = '1'
$env:FUSIONKIT_EDITOR_E2E = '1'
$env:FUSIONKIT_RECORDER_E2E = '1'
$env:FUSIONKIT_RECORDER_DUAL_E2E = '1'
$env:FUSIONKIT_RECORDER_INPUT_E2E = '1'
$env:FUSIONKIT_RECORDER_RECOVERY_E2E = '1'
$env:FUSIONKIT_MEDIA_E2E = '1'
$env:FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic'
$env:FUSIONKIT_MEDIA_ACCEPTANCE = '1'
$env:FUSIONKIT_RECORDER_VOLUME_E2E = '1'
```

最后两项可按需要分别开启。第一项增加 12 分钟长视频、字幕工作台往返后分段导出、轻声应答保护、五种音频格式分段回读、文件夹交接、真实编码器和四语缩放检查。显示比例只作用于当前测试进程。第二项会用两路合成音**实际录满 15 分钟**，检查跨卷后的采样、标记和重启恢复。请为这条用例单独预留至少 1 GiB 临时空间。

受控转写用例选择“标准转写”，使用测试提供的识别结果和本地文档存储，不下载模型。命令中的开关不会要求授权采集真实麦克风或当前桌面声音。需要保留通过用例的本地截图、读回成品和指标时，加设 `$env:FUSIONKIT_KEEP_TEST_RUNS = '1'`，并留意磁盘占用。

开关只对当前这个 PowerShell 窗口有效。**第 3 步必须另开一个新窗口**，否则录音会一直录到合成音，而不是真实声音。

**2.3** 跑四个媒体工具的测试：

```powershell
pnpm exec vitest run test/media-editing test/audio-editor test/audio-recorder test/media-converter --minWorkers=1 --maxWorkers=1 --reporter=default --reporter=json --outputFile.json=test-results/windows-media.json
```

单独检查助手与 MCP 的媒体操作时，使用同一测试构建，保留 `FUSIONKIT_MEDIA_ACCEPTANCE=1`，在上一组结束后串行执行下列命令。只在允许桌面测试的时间运行。它们使用回环服务、临时配置和随附的 FFmpeg，替换文件移到本次测试的隔离目录。跳过的用例不能计为通过，尤其应核对运行时是否齐全。

```powershell
pnpm exec vitest run test/home-agent-media.electron.test.ts test/external-agent-media.electron.test.ts --minWorkers=1 --maxWorkers=1
```

按[人工验收清单](../media-converter/acceptance-I5.md)另外核对用户授权、取消范围和成品，自动化不代替人工验收。

**2.4** 跑其余测试。这个过滤条件只排除了以 `.electron.test.ts` 结尾的文件，其他名称的界面测试仍可能打开窗口。

```powershell
pnpm exec vitest run --exclude "**/*.electron.test.ts" --minWorkers=1 --maxWorkers=4 --reporter=default --reporter=json --outputFile.json=test-results/windows-unit.json
```

记录退出码、通过、失败和跳过的数量。确认四个模块均实际执行，特别检查录音恢复、改名和导出失败后的清理。单独标注 macOS 专用、缺少开关、环境不支持等跳过原因。

**有失败时**，先单独重跑那个文件，排除电脑太忙造成的超时，例如：

```powershell
pnpm exec vitest run test/media-editing/playback.electron.test.ts
```

重跑仍失败的，把下面这些发给我：

- 终端里从 `Failed Tests` 开始到结尾的文字
- `test-results\windows-media.json` 和 `test-results\windows-unit.json`（里面有本机的文件路径，不要公开贴出）
- `test-results` 下对应文件夹里的截图（如果有）

## 3. 手动试用

**另开一个新的 PowerShell 窗口**，回到仓库根目录运行：

```powershell
pnpm dev
```

准备三个素材：一段手机拍的视频（最好是竖拍）、一段 10 分钟以上有人说话的视频、一段有背景噪声的说话录音。

### 视频裁剪

| | 操作 | 应该看到 |
| --- | --- | --- |
| ★ V1 | 打开长视频，点播放，再在时间轴上点几个位置、来回拖动 | 播放立即开始，画面跟着拖动走，不用等 |
| ★ V2 | 打开手机拍的视频 | 方向和宽高正确。如果拖动明显比 V1 慢，记下视频格式（右键文件 → 属性 → 详细信息）和显卡型号 |
| ★ V3 | 删掉中间两段，从第一个切点前开始播放 | 经过切点不停顿，不闪出被删的画面 |
| ★ V4 | 选“精确裁剪”，标准画质和高画质各导出一次 | 用 Windows 自带播放器能打开，声音和画面对得上。记下视频时长、导出用时，以及画质有没有明显变差 |
| V5 | 裁切画面（C），再旋转、翻转，导出 | 成品和预览一致 |
| V6 | 选中一段，“选区速度”设为 2 倍，再选另一段设为 0.5 倍，导出 | 声音不变调，变速前后声画都同步 |
| V7 | 淡入、淡出各设 2 秒，播放并导出 | 画面和声音一起渐变 |
| V8 | 点“查找停顿”，试听几处，勾选后缩短 | 没有把轻声说话当成停顿，接缝自然 |
| V9 | 选一段 5 秒左右的画面，导出 GIF | 能循环播放，颜色正常 |
| V10 | 保存当前画面 | 得到 PNG，和预览一致 |
| V11 | 按住 Ctrl 滚动滚轮；按 Delete、Ctrl+Z | 以鼠标位置为中心缩放；删除和撤销正常 |
| V12 | 导出一段长视频，导出途中回到工具列表 | 完成后弹出通知，点“查看”回到成品。再点“播放”，用系统播放器打开 |

### 音频剪辑

| | 操作 | 应该看到 |
| --- | --- | --- |
| ★ A1 | 打开有噪声的录音，开“降噪”，播放时按 B 切换 | 切换不停顿，人声不发闷。轻、中、强各听一次 |
| A2 | 开“统一音量”，听轻声和大声的部分 | 过渡自然，停顿里的底噪没有变大 |
| ★ A3 | 分割成两段，选“按片段分别保存”，分别用 WAV、FLAC、MP3、M4A、Opus 导出 | 每种格式都得到两个文件，都能播放 |
| A4 | 剪几刀后关掉 FusionKit 再打开 | 能接着上次的草稿继续剪 |
| A5 | 打开另一个文件，再点右上角“最近剪辑”回到前一个 | 回到之前的进度。视频裁剪里同样试一次，列表有画面缩略图 |
| A6 | “速度”设为 1.5 倍，再选一段把“选区速度”设为 0.75 倍，播放并导出 | 声音不变调，切换速度的地方没有爆音，成品长度和界面上写的一致 |
| A7 | 查找停顿后往下滚动，直到时间轴面板离开画面 | 时间轴缩小后固定在顶部，点一下能定位，点右侧的箭头回到原处 |

### 录音

这一组会用到真实的声音设备，由你决定是否录。

| | 操作 | 应该看到 |
| --- | --- | --- |
| ★ R1 | 放一首歌，录系统声音 10 秒 | 能录到，波形连续滚动，成品没有断音 |
| ★ R2 | 选输入设备，先“试音 10 秒”，再录一段 | 电平会动，录音清楚 |
| ★ R3 | 选“同时录制”，边放声音边说话 | 混音里两路都有，另有两个原声 WAV |
| R4 | 在录音记录里播放、拖动、变速、重命名 | 都在列表里完成，不会跳到其他播放器 |
| R4a | 在临时目录里用双路样本尝试改成已有文件名，再换成空闲名称并重启 | 同名文件未变，冲突时混音和原轨仍在原位。成功后记录能打开新文件及两条原轨 |
| R4b | 找一条缺少文件身份的旧测试记录 | 重命名和移到回收站均不可用，仍能只移除历史 |
| R5 | 切到其他程序，按 Ctrl+Alt+R 开始，Ctrl+Alt+S 停止 | 后台也能控制 |
| R6 | 录音中途拔掉 USB 麦克风（有的话） | 有明确提示，已录的部分保留 |
| R7 | 录音时切到其他程序，按两次 Ctrl+Alt+M，停止后在录音记录里播放，点标记；再点剪刀打开音频剪辑，点“按标记分割” | 跳到对应时刻；波形上有两个小旗，分成三段 |

### 音视频转换

| | 操作 | 应该看到 |
| --- | --- | --- |
| ★ C1 | 打开转换页，看编码器状态 | 列出的显卡编码器和你的显卡一致 |
| ★ C2 | 用“均衡”档压缩一段视频，完成后点“画质对比” | 左右是同一时刻的画面，颜色一致。分界线能拖动，能放大到 4 倍 |
| C3 | 编码选“最小体积（AV1）”，开、关“使用显卡加速”各压缩一次 | 都能完成，记下两次用时。没有支持 AV1 的显卡时开关是灰的，只做一次 |
| C4 | 把同名文件的处理方式设为“覆盖”，同一文件再转一次 | 旧文件进了回收站 |
| C5 | 把一个有子文件夹的视频文件夹拖进转换页，再试一次菜单里的“选择文件夹” | 里面的音视频文件按名称加入队列，其他文件不会加入 |
| C6 | 压缩完成后在“更多操作”里点“用当前设置再转一次”，把任务改成“提取音频”再开始 | 得到音频文件，之前的压缩成品还在 |
| C7 | 在完成的视频上点“更多操作”，分别试“裁剪成品”和“转写为字幕” | 直接打开对应的工具，文件已经在里面 |

### 显示

| | 操作 | 应该看到 |
| --- | --- | --- |
| D1 | 系统缩放设为 125% 或 150%，打开四个工具 | 文字和按钮不重叠、不截断 |
| D2 | 把窗口缩到最小，再切换深色模式 | 主要按钮仍然够得着，文字看得清 |

## 4. 打安装包（可选）

安装包需要两份组件。除了 1.3 的那份，再检查这一份：

```powershell
Test-Path build\local-subtitle-resources\local-subtitle
```

显示 `False` 时，同样从已安装的 0.5.2 复制：

```powershell
robocopy "$env:LOCALAPPDATA\Programs\FusionKit\resources\local-subtitle" build\local-subtitle-resources\local-subtitle /E
```

然后打包。第一次会从微软下载 VC++ 运行库安装程序：

```powershell
pnpm build
```

先对默认输出目录运行以下只读核对。自定义输出目录时相应调整路径。

```powershell
node scripts/media-tools/audit-windows.mjs --resources release\0.6.0\win-unpacked\resources
```

成品是 `release\0.6.0\FusionKit_0.6.0_x64.exe`。选用已备份的测试环境，确认允许安装后再覆盖安装 0.5.2 并检查以下项目。

- 原来的设置、录音记录和字幕工作台的内容都还在。
- 检查新用户首次启动。在解包版的独立测试进程中，将 `USERPROFILE` 指向空目录，用 `--user-data-dir` 指定独立配置。确认录音页可打开，选择测试保存位置后重启仍保留，恢复默认值时不会创建录音文件。不要删除真实用户的音乐目录来模拟这一情况。
- 不开 `pnpm dev`，重做 V1、V4、A3、R1、C2。安装版读取 FFmpeg 的位置和开发版不同，所以要再试一次。

这个安装包先不要公开发布，Windows 自带 FFmpeg 的分发方式还没定，见[许可核对记录](../media-converter/records/i6/licenses.md)。

## 5. 结果

把这一段复制出来填好发给我。没做的写“未做”。

```text
电脑：Windows 版本 / CPU / 显卡 / 内存
2.3 媒体工具测试：通过 __ 失败 __
2.4 单元测试：通过 __ 失败 __
有问题的项目：（编号 + 看到了什么）
V4：视频时长 __ 分辨率 __ 标准用时 __ 高画质用时 __
C2：视频时长 __ 用时 __
C3：显卡用时 __ CPU 用时 __
安装包：未做 / 正常 / 有问题
```

界面上出错的地方，附一张截图最有用。
