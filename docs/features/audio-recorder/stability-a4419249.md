# 系统录音稳定性与恢复专项测试

2026-12-20，Windows，`v0.6.0` 的 `a4419249` 是修复前的基线。所有录音来自合成信号，故障仅在独立测试数据和测试进程上触发。

## 修复后复测

原有 9 个失败用例已全部通过。最终运行共 120 项通过、0 项失败。服务及故障注入 115 项通过，Windows Electron 5 项通过。另有 5 项 macOS 用例和 1 项真实声卡回录未执行。TypeScript、四语言、测试构建与预加载检查通过。

Windows 强制退出复测恢复了 61.771 秒 WAV，文件头落后的 1.7 秒也已补回。输出文件共 11,860,044 字节，与修复后的暂存文件逐字节一致。FFmpeg 解码成功。采集进程重启时，53.400 至 54.102 秒约 0.702 秒为静音。中断期间未采集的内容无法恢复。持续无帧超过 5 秒后停录时保留已有音频并提示中断，避免生成长段空白。五种输出格式与三小时加速测试均再次通过，真实设备和长时写盘的验证范围与下文相同。

- 启动时检查会话编号与日志是否一致。主日志损坏时检查临时副本。两份都无法解析时，完整的暂存音频可以按 WAV 恢复，原文件名与编码偏好可能无法找回。出现读写异常时保留暂存文件。损坏的 WAV 头无法解析时提示失败，文件恢复可读后可再次尝试。
- 写盘时补齐短写。首块写满磁盘时报告失败，输出目录没有空 WAV。写入 2 秒后发生故障时保住了 384,000 字节 PCM，修复后的文件头、实际音频和列表均为 2 秒。部分保存会带警告。
- 放弃确认和断流重试只对发起它们的录音有效。采集窗口延迟加载成功和失败都不能影响下一段录音。开始等待、暂停、无首帧、超过时限仍无帧、连续收到积压的静音块及停录同时退出都已加入测试。
- 已完成记录按保存时间保留最近 30 条，保留原录制时间和文件名。101 条未完成录音可以同时出现在快照中。补测时发现，已满 30 条时，新恢复的旧录音会被立即淘汰。已改用保存时间排序，验证恢复后再次启动仍然可见。

## 修复前的发现

最先处理三类可能永久丢失内容的问题。启动恢复误删、放弃快捷键跨录音生效，以及写入失败后错误地宣布保存成功。9 个专项失败用例均已复跑确认，共涉及 7 类问题。

| 优先级 | 现象与触发方式 | 建议修复与验收 |
| --- | --- | --- |
| P0 | 启动时会话日志损坏但有完整临时日志，或读取 WAV 时注入一次 EIO。两种场景下，原本完整的 2 秒暂存音频均被删除，复查返回 ENOENT | `service.initialize`、`SessionStore.read`、`repairSpoolFile` 区分空文件、缺失、损坏和暂时无法读取。优先保留音频，校验临时日志，允许重试。保留清理确认为空的会话的能力 |
| P0 | 先对 A 按一次放弃，用界面停止 A、开始 B，4 秒内对 B 按一次放弃。B 直接回到 idle，未要求第二次确认 | `RecorderCommands` 将确认时限绑定到 activeId。新会话第一次按键只提示确认 |
| P0 | 暂存写入注入 ENOSPC。首次写失败时导出 44 字节空 WAV，列表显示完成、1 秒。已写 2 秒后失败时，实际 2 秒、列表 3 秒、文件头数据长度为 0。两者都带低空间警告 | `Spool` 区分已排队和已写入长度。停止时按实际文件修复并确认可用后再发布。无法修复时保留暂存并显示失败，禁止把空 WAV 标为完成 |
| P1 | 一段未完成录音之后新增 30 条已完成记录，未完成项从界面消失。暂存仍在，清空已完成记录后重新出现 | `snapshot()` 单独限制已完成记录数量，优先展示未完成项，并考虑 IPC 列表容量 |
| P1 | A 断流进入重连等待，停止 A 并开始 B，B 在 A 的等待结束前也断流。总共只有两次启动，B 未发起重连 | `#restarting` 仅对当前会话生效，过期回调不得影响新会话 |
| P1 | 设置最长 5 分钟，收到 1 秒音频后不再收到任何数据块，也没有结束事件。模拟时钟又过 310 秒，经过心跳后仍在录制 | `#endWhenDue` 配合单调时钟，排除等待与暂停时间。限制断流补零，保证无帧时仍能停止 |
| P2 | 开启有声才录，收到 0.3 秒静音块后断流 30 秒，随后收到 1 秒声音。保存了 31.3 秒 | 有声到达时重新过滤过期预录块，开头最多保留 300 毫秒 |

断流用例模拟底层停止交付音频块。正常静音时工作线程持续发零值块，常规静音停录与剪尾测试通过。快捷键跨会话和重连交叉用例使用真实服务与可控时钟或等待信号，没有向系统发送真实按键。

## 修复前通过的场景和测试范围

- 单元与服务测试共 95 项通过、9 项失败、4 项 macOS 专属跳过。常规测试 87 项全部通过。另选取 4 项 Windows Electron 测试，全部通过。以上只计最终运行，复跑未重复计数。
- Windows Electron 使用独立配置和 1 kHz 合成声。录制中切页、刷新、使采集渲染进程崩溃，观察新采集进程继续写入，再强制结束测试应用。重启找回 62.050 秒 WAV。文件头落后 2.1 秒，修复后共 11,913,564 字节，导出内容与修复后的暂存文件一致。FFmpeg 检测到采集重连处有 0.780 秒静音，崩溃期间未捕获的声音无法恢复。正常录音保存、快捷键模拟、列表管理和独立转换通过。
- 2 秒单声道合成录音中途模拟暂停 60 秒，关停后重启恢复，使用项目带的编解码工具验证。WAV、FLAC、MP3、Opus 解码时长 2,000 毫秒，M4A 约 2,005 毫秒。WAV、FLAC 解码 PCM 与原始数据一致。
- 输出目的地被文件占用时未覆盖原文件，重启并切换目录后成功导出一次。编码中退出时保留音频，重启能清理遗留的临时输出。
- 加速测试以 108,000 个 100 毫秒音频块覆盖 3 小时，期间暂停 8 次。双声道 PCM 总量 2,073,600,000 字节，录制时长 10,800,000 毫秒，达到上限自动停止。写盘替换为内存计数。未验证 2 小时真实声卡连续录制的内存与漂移、物理设备切换、排除实际应用声音或 macOS 真机。

## 复跑

使用已准备好本地媒体运行时的 Windows 开发环境。以下为 PowerShell 命令。专项故障用例默认关闭。进程中断测试只对独立测试目录启动的非打包实例运行，测试先核实进程和配置目录。

```powershell
$env:FUSIONKIT_RECORDER_STABILITY='1'
node node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1 test/audio-recorder/service.test.ts test/audio-recorder/host-preload.test.ts test/audio-recorder/ipc.test.ts test/audio-recorder/pcm-wav.test.ts test/audio-recorder/platform.test.ts test/audio-recorder/shortcuts.test.ts test/audio-recorder/host.test.ts
Remove-Item Env:FUSIONKIT_RECORDER_STABILITY

pnpm run pretest
$env:FUSIONKIT_TEST_WINDOW='quiet'
$env:FUSIONKIT_TEST_RECORDER_SOURCE='synthetic'
$env:FUSIONKIT_RECORDER_RECOVERY_E2E='1'
$env:FUSIONKIT_RECORDER_E2E='1'
$env:FUSIONKIT_RECORDER_E2E_KEYS='0'
node node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1 test/audio-recorder/recovery.electron.test.ts test/audio-recorder/audio-recorder.electron.test.ts -t 'recorder process recovery|locates the same|records the synthetic|is controlled by global'
```
