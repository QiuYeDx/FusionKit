# 实施记录：T-AGENT-03

| 字段 | 值 |
| --- | --- |
| 任务 | T-AGENT-03 |
| 日期 | 2026-12-16 |
| 验证版本 | snapshot-sha256:9758b4596849a19b3bdf100b288add443ba2de9e0bb8a46c39c2358a689d1086（基线 c7878614 + 未提交工作树） |
| 环境 | macOS（Darwin 27.2.0，Apple 芯片）；Node v22.24.0；Vitest 2.1.9；Electron 测试为 quiet 模式；媒体引擎为主检出中已构建的 `build/media-tools-resources`（ffmpeg 8.1.2，不入库） |
| 任务指纹 | e19b9a7438ee51f860b13ffcce6f83dcef7103169603d7467c52bc19ea9931d6 |

## 实际结果

- `inspect_media_files`、`prepare_media_conversion`、`get_media_tasks` 已接入；能力目录登记 `mediaConverter`，测试改为核对「经典 + 精选 + 媒体转换」，并写明系统录音不开放。
- 发现 `userMentionedPath` 可以被 `已输入的文件夹/../别处` 绕过，媒体参数已拒绝含 `..` 的路径。其他已有工具也受影响，不在本任务范围内。
- 系统提示有 22,000 字上限，只加了一行，细节写在工具说明中。

渲染审查（`home-01` 至 `home-04`）：

- 工具行只显示「工具执行」→ 缺少名称映射 → 补上三个名称。
- 路径被拒时建议「改用文件选择器」，但媒体工具没有选择器 → 换成单独的提示。
- 卡片的待确认、已提交、有损失、失败四种状态，在 1280×860 亮色与 640×800 暗色下查看，40 字的文件名没有撑破布局。文件名在展开后显示，与转写卡片一致。

## 验证结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| V-AGENT-03-1 | 通过 | inline:src/agent 共 454 项，453 通过；唯一失败 knowledge-tools 的目录用例在基线名单中 |
| V-AGENT-03-2 | 通过 | inline:test/home-agent-media.electron.test.ts 通过（约 12 秒）：模拟模型、真实编码，卡片确认后得到 HEVC 输出，查询返回输出路径；文件改动后卡片失败并说明原因 |
| V-AGENT-03-3 | 通过 | inline:tsc 无输出，退出码 0；i18n 检查输出「All source translation keys resolve」 |

## AC 结果

| 验收 | 结果 | 关联检查 |
| --- | --- | --- |
| AC-AGENT-01-1 | 通过 | V-AGENT-03-1, V-AGENT-03-2 |
| AC-AGENT-01-2 | 通过 | V-AGENT-03-1, V-AGENT-03-2 |
| AC-AGENT-01-3 | 通过 | V-AGENT-03-1, V-AGENT-03-2 |
| AC-AGENT-01-4 | 通过 | V-AGENT-03-1, V-AGENT-03-2 |
| AC-AGENT-01-5 | 通过 | V-AGENT-03-1 |
| AC-AGENT-03-7 | 通过 | V-AGENT-03-1 |

## 风险与未执行项

- 模型回复是脚本，真实模型是否总能选对工具和参数没有测试。
