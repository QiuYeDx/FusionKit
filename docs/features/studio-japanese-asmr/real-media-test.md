# 日语 / ASMR 漏字幕补救：真实素材测试交接

2026-12-20 已完成一轮 Windows 真机对照，见[修订与实测记录](records/2026-12-20_recovery-and-review.md)。后续在有素材的设备上复测，需区分纯标点占位、拟声词和实际台词。请重点回答三个问题。

1. 以前漏掉的句子，现在有字幕了吗？
2. 有没有多出不该有的字幕（喘息、音效、幻觉）？
3. 有没有原来正常的字幕变差或丢失，耗时增加多少？

改动原因和参数见[补救记录](records/2026-12-15_missing-speech-recovery.md)，整体设计见[设计文档](design.md)。

## 规则

- 先测试、出报告，不要边测边改参数。需要调参时按第 5 步给出建议和依据，等用户同意后再改。
- 素材、音频、字幕和报告只放在 `test-results/`（已被 Git 忽略）或仓库外。不要提交素材或整段字幕，也不要上传到任何服务。
- 你可能听不到声音。**不要凭文字判断一条字幕对不对**，需要听原声的条目列给用户确认，报告中标为「待听」。
- 下载模型或安装依赖前先征得用户同意。

## 1. 准备

本轮新增的[候选版核对清单](../media-editing/desktop-followup-2026-12-29.md)覆盖了模式、设备、批次取消和待听校。留出集对照与盲听仍按 A-02 延期。以下步骤只在允许进行回归时执行。

1. 确认代码包含本次改动，下面的文件必须存在，否则先拉取最新的 `v0.6.0` 分支：
   `electron/main/subtitle-studio/transcription/native/japanese-asmr-recovery.ts`
2. Node 18 以上（推荐 20），用 `corepack pnpm@8.7.0 install` 安装依赖，不要升级锁文件。
3. 从源码运行需要 Whisper 运行时 `build/subtitle-studio-resources/transcription/`（不在 Git 里）。这台设备以前从源码跑过转写就应该已经有了。如果缺失，先告诉用户，不要自行拼凑：它有固定的文件清单和哈希校验，由 `scripts/subtitle-studio/transcription/runtime/` 下的脚本生成。
4. 先跑不需要模型的测试，应全部通过：

```bash
corepack pnpm@8.7.0 exec vitest run test/subtitle-studio/transcription/japaneseAsmrSegmentation.test.ts test/subtitle-studio/transcription/productionExecutor.test.ts test/asr-quality/asmr-recall.test.ts
```

5. 用 `corepack pnpm@8.7.0 dev` 启动应用。**先退出已安装的 FusionKit**，两者共用用户数据且只允许一个实例。在「字幕工作台 → 转写 → 管理资源」确认两个模型都已安装：Whisper VAD EncDec ASMR（约 119 MB）和 Anime Whisper（约 818 MB）。

## 2. 选素材并记录漏掉的时间段

请用户提供 3 个以上文件，每类至少一个：

- 15–30 分钟的 ASMR，含很轻的耳语
- 带背景音乐或游戏声的日语直播
- 有较长的纯喘息、音效或音乐，用来检查误出字

每个文件建一个目录，例如 `test-results/asmr-recall/sample-1/`。请用户指出以前漏掉的位置，写进其中的 `ranges.txt`，每行一段，时间后面可以写备注：

```text
# 已知漏掉的时间段
03:12 - 03:18 说了一句悄悄话
0:14:05.5 - 0:14:30 连续说话，整段没有字幕
```

用户记不清时先留空，第 4 步的报告会列出新增字幕供确认。

## 3. 生成改动前后的字幕

**改动后**：在当前分支运行应用，用「日语 / ASMR」模式转写，导出 **SRT 原文**，存为该目录下的 `after.srt`。记录总耗时、处理设备、「N 段待听校」的数量，以及每段的时间和原因。

**改动前**：用户手上若有 0.6.0 改动前以同一音轨、同一模式导出的 SRT，直接作为 `before.srt`。没有的话，确认工作区干净后切到改动前的提交，重启 `dev`，用同一文件、音轨和设备再转写一次，完成后切回：

```bash
git switch --detach 32b3bc19
```

```bash
git switch v0.6.0
```

转写时把自动翻译和自动导出关掉，避免影响耗时。

也可以用 FusionKit 的外部 Agent 接口操作（「设置 → 外部 Agent」，默认关闭，由用户开启并授权）：

| 步骤 | 工具 |
| --- | --- |
| 开始转写 | `start_studio_transcription`，`mode: "japanese_asmr"` |
| 查看进度和待听校数量 | `get_studio_tasks`，`kind: "transcription"` |
| 读取待听校区间 | `list_studio_transcription_review` |
| 导出 | `export_studio_document`，`content: "source"`、`format: "srt"`。文件会保存在原素材旁边，再复制到样本目录 |

## 4. 生成对照报告

PowerShell（Windows），路径换成实际样本目录：

```powershell
$env:FUSIONKIT_ASMR_OUT="test-results/asmr-recall/sample-1"; $env:FUSIONKIT_ASMR_BEFORE="$env:FUSIONKIT_ASMR_OUT/before.srt"; $env:FUSIONKIT_ASMR_AFTER="$env:FUSIONKIT_ASMR_OUT/after.srt"; $env:FUSIONKIT_ASMR_RANGES="$env:FUSIONKIT_ASMR_OUT/ranges.txt"; corepack pnpm@8.7.0 exec vitest run test/asr-quality/asmr-recall.test.ts
```

macOS：

```bash
D=test-results/asmr-recall/sample-1; FUSIONKIT_ASMR_OUT=$D FUSIONKIT_ASMR_BEFORE=$D/before.srt FUSIONKIT_ASMR_AFTER=$D/after.srt FUSIONKIT_ASMR_RANGES=$D/ranges.txt corepack pnpm@8.7.0 exec vitest run test/asr-quality/asmr-recall.test.ts
```

结果在样本目录的 `compare.md`：已知漏段的覆盖率、新增字幕、丢失字幕、超过 12 秒的字幕。把「新增」和「丢失」两份清单交给用户逐条听，标注为：正确、文字有误、不该有。条目太多时，新增字幕随机抽 30 条，丢失字幕全部检查。

没有 `ranges.txt` 时不要设置 `FUSIONKIT_ASMR_RANGES`。

## 5. 定位仍然漏掉的句子

对还没有字幕的时间段，先查它是否在待听校列表里，再用打轴诊断确认。

诊断需要 16 kHz 单声道 WAV，用运行时目录里附带的 ffmpeg 提取。`0:a:0` 是第一条音轨，要与转写时选的一致：

```text
ffmpeg -i <素材> -map 0:a:0 -ac 1 -ar 16000 -c:a pcm_s16le <样本目录>/audio.wav
```

沿用第 4 步的 `FUSIONKIT_ASMR_OUT` 和 `FUSIONKIT_ASMR_RANGES`，再设置下面两个变量，运行同一条 vitest 命令，结果写入 `probe.md`。它只跑打轴（CPU），不跑文字识别：

| 变量 | 值 |
| --- | --- |
| `FUSIONKIT_ASMR_WAV` | `audio.wav` 的路径 |
| `FUSIONKIT_ASMR_MODEL` | 用户数据目录下的 `speech-resources/vad/whisper-vad-encdec-asmr-onnx/model.onnx`。Windows 通常在 `%APPDATA%\FusionKit`，macOS 在 `~/Library/Application Support/FusionKit` |

这一项没有用真实模型跑过。如果报错，把完整错误写进报告。

| 现象 | 卡在哪里 | 可能要调的参数 |
| --- | --- | --- |
| `probe.md` 中该段没有区间，最高概率低于 0.25 | 打轴没听出人声 | `japanese-asmr-segmentation.ts` 的 `POSSIBLE.onset` / `offset`。概率接近 0 时降阈值没有意义，需要换思路 |
| 概率超过 0.25 但没有区间 | 太短、离相邻语音太近，或空隙太短 | `POSSIBLE.minSpeech`、`GAP_GUARD`、`MIN_GAP` |
| 有 `possible` 区间，待听校原因是「疑似有人声，识别不可靠」 | 文字没通过把关 | `japanese-asmr-recovery.ts` 的 `POLICY.minLogProbability.possible` 和 `maxNoSpeechProbability` |
| 有 `possible` 区间，待听校里也没有 | 识别结果为空、只有拟声词，或两次识别结果不一致 | 同一文件的 `containsJapaneseWords`、`SHORT_WORDS` 和 `POLICY.minAgreement` |
| 有 `long_speech` 区间，但没有字幕 | 该段只识别出拟声词，或文字不可靠（见待听校） | 同上，以及 `POLICY.minLogProbability.long_speech` |
| 有 `detected` 区间，待听校原因是「未识别到文字」 | 重试后仍为空、只有拟声词或不可靠 | `POLICY.minLogProbability.detected`，或识别模型的限制 |
| 时间段有字幕，但只有一部分文字 | 识别漏字，不是打轴问题 | 记录该字幕的时长 |

前两个文件都在 `electron/main/subtitle-studio/transcription/native/`。

## 6. 判断标准

以下是建议值，最终由用户决定：

- 已知漏段至少 80% 有了对应字幕
- 抽查的新增字幕中，「不该有」不超过 10%
- 没有确认的退步：原来正确的字幕没有丢失或明显变差
- 总耗时不超过改动前的 1.5 倍
- 任务都正常完成，取消一次转写后没有残留进程

## 7. 交付

详细的逐条对照报告留在 `test-results/` 或仓库外。可跟踪的开发记录只写汇总数字、时间点和结论，不写素材名和字幕正文。

```markdown
# 真实素材测试结果

环境：<系统 / CPU / GPU / 处理设备>，代码提交：<git rev-parse HEAD>

| 样本 | 类型 | 时长 | 已知漏段 | 已补上 | 新增条数 | 抽查：正确/有误/不该有/待听 | 丢失（确认退步） | 待听校 empty/too_long/uncertain | 耗时 前/后 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

## 仍然漏掉
| 样本 | 时间段 | 最高概率 原/放大 | 有无区间 | 待听校原因 | 卡在哪里 |
| --- | --- | --- | --- | --- | --- |

## 结论与调参建议
（逐条对照判断标准；每条建议写明参数、现值、建议值和支持它的时间段）

## 没有验证的内容
```
