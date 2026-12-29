# 音视频转换与压缩（v0.6.0）

在 FusionKit 本机完成常见音视频的格式转换、视频压缩和音频提取。视频压缩是重点：在保留画质的前提下，把文件尽量压小。

- 简单模式提供画质优先、均衡、体积优先三档。单音轨 SDR 视频可以选择限制大小，也能指定一小段试压再对比画面。
- 队列支持筛选、搜索和多选。提取音频时，可试听并勾选指定音轨，或按语言和声道匹配。[操作与验收场景](../media-editing/media-followup-2026-12-27.md)
- 支持添加整个文件夹。符合条件的转码视频可以对比原片和成品画质。自定义码率模式和滤镜仍在规划中。
- 文件全程留在本机，不上传，不需要 API Key，没有广告。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [discovery.md](discovery.md) | 调研：用户原话、业界工具对比、本机实测、方案评估 |
| [brd.md](brd.md) | 业务目标、范围外、BR-01–BR-08 与路线图 |
| [modules/module-engine](modules/module-engine/) | 主进程：ffmpeg 校验、探测、真实参数能力探测、进程、执行器、队列、安全输出、IPC |
| [modules/module-encode](modules/module-encode/) | 编码策略：兼容矩阵与任务矩阵、流规划、参数表、像素格式、HDR 与色彩、音频；I2/I3 算法草案 |
| [modules/module-workbench](modules/module-workbench/) | 界面：入口、设置、损失提示与确认、队列与结果、设计基准 |
| [modules/module-agent](modules/module-agent/) | Agent 接入（I5）：内置 Agent 的任务卡片、外部 Agent 的 MCP 工具 |
| [records/spec-review-2026-10-26.md](records/spec-review-2026-10-26.md) | 文档评审：91 条发现及处理方式 |
| [spec.json](spec.json) | 批次、批准状态与决策 |

## 架构

```
渲染进程（工具页）                           主进程
┌──────────────────────────┐   invoke    ┌──────────────────────────────────────────┐
│ MediaConverter 页面       │ ──────────▶ │ media-converter/ipc.ts（受信任主窗口 + zod）    │
│  设置面板 ─ 偏好 store     │             │   │                                      │
│  队列 ─ 控制器单例          │ ◀────────── │   ▼                                      │
│  (useSyncExternalStore)  │  changed    │ queue（状态机 · 持久化 · 关停 · 电源 · 批次）    │
└──────────────────────────┘  事件+seq    │   ▼                                      │
      ▲ 预加载：File → 路径（同步）          │ executor：前置检查 → buildPlan/toFfmpegArgs    │
                                         │   → process（优先级/亲和性/进度/停滞/脱敏）      │
                                         │   → 成功判定 → 不变大 → 发布（回收站覆盖）        │
                                         │ engine：runtime · probe（格式白名单）· capabilities │
                                         │   ▼ 随附 ffmpeg/ffprobe（LGPL 8.1.2，已校验）     │
                                         └──────────────────────────────────────────┘
```

## 压缩技术要点

| 技术 | 做法 | 增量 |
| --- | --- | --- |
| SVT-AV1 10-bit | preset 6，CRF 按档位和分辨率取值；本机实测 10-bit 比 8-bit 小约 12% | I1 |
| 硬件编码器 | 用生产参数实测后才启用。NVENC 已在本机实测调优（p7、UHQ/HQ、CQ）；QSV/AMF 先用初值，待在对应设备上校准，参数被拒绝时自动跳过 | I1 |
| 智能流规划 | 能只换封装就不重新编码；音频能直通就直通；字幕、章节、元数据按容器规则保留；容器选「自动」时，按字幕类型决定用 MP4 还是 MKV；会丢失的内容在开始前提示 | I1 |
| 正确性 | 旋转、色彩标记（setparams）、全范围转有限范围、HDR 保留或色调映射、杜比视界识别、VFR、去隔行 | I1 |
| 安全 | 不变大保护（98%）、输出字节上限、按卷检查磁盘、覆盖前把旧文件移到回收站、错误日志脱敏、拒绝播放列表 | I1 |
| 感知画质目标 | 参照 ab-av1：分段采样，插值二分搜索 CRF，用 VMAF 评分并加低分位保护；目标分数 96/94/91 | I2 |
| 目标大小 | 已实现按时长分配码率、低码率提示和至多一次超限修正。两遍编码和自动降分辨率仍在规划中 | I2 |
| 预览对比 | 已实现指定起点试压、原片与样片静帧对比、耗时和大小区间。VMAF 和连续播放待评估 | I2 |
| 高级控制 | CRF/CQ、VBR 1/2-pass、带上限的 CRF、CBR、preset、tune、GOP、胶片颗粒、滤镜、响度 | I3 |

## 路线图

| 批次 | 内容 | 状态 |
| --- | --- | --- |
| I1 | Windows 端到端主链路（简单模式） | 已实现主要流程，真实样片校准和验收待完成（A-07） |
| I2 | 智能压缩、预估和预览对比 | [大小上限与试压](../media-editing/media-followup-2026-12-27.md)已实现。另见[转码后静帧对比](changes/2026-12-22-quality-compare.md)和[Windows 验收记录](../media-editing/windows-media-acceptance-2026-12-27.md) |
| I3 | 高阶设置与预设 | 草案 |
| I4 | macOS 媒体引擎（Q-02） | 2026-12-14 用户同意提前实施；已实现，待验收（engine 设计 §12） |
| I5 | Agent 接入 | 2026-12-16 已批准并实现，待验收（[acceptance-I5.md](acceptance-I5.md)） |
| I6 | 0.6.0 发布收尾（Q-04 许可） | 已核对 Windows 两套 FFmpeg 的版本和 FFTW 标记。分发方式、对应源码交付与[Windows 验收](../media-editing/windows-checklist.md)待完成，见[工程记录](records/i6/licenses.md) |

## 决策（2026-10-26 用户确认）

| 编号 | 问题 | 结论 |
| --- | --- | --- |
| Q-01 | 「压缩视频」的默认输出编码 | 选项 B：有 HEVC 硬件编码器时默认 HEVC，否则默认 H.264；AV1 作为「最小体积」，由用户主动选择 |
| Q-02 | macOS 方案 | 自建 LGPL 视频版 ffmpeg，作为独立运行时，由用户在 Mac 上构建，在 I4 交付 |
| Q-03 | GPL 编码器扩展包（x264/x265） | v0.6.0 不提供 |
| Q-04 | 许可与编解码专利（QA-005、openh264/kvazaar） | 发布前补齐许可声明与源码提供；保留 CPU 兜底，并如实说明 |
| A-07 | 校准样片 | 待用户提供 4–6 段真实视频，用于 I1 校准与验收（只阻断校准与验收） |

## 最终验收（用户）

验收由用户执行。Agent 只提供材料和自动化证据，不代签。每个批次的验收清单写在 `acceptance-I<n>.md`，在该批次实现完成后生成。
