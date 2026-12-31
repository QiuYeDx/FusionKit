<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/zh/banner-dark.png">
  <img alt="FusionKit：AI 驱动的字幕与翻译桌面工具集" src="docs/assets/readme/zh/banner-light.png" width="100%">
</picture>

<p>
  <a href="https://github.com/QiuYeDx/FusionKit/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/QiuYeDx/FusionKit?style=flat-square&color=0f766e"></a>
  <a href="https://github.com/QiuYeDx/FusionKit/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/QiuYeDx/FusionKit/total?style=flat-square&color=4f46e5"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-52525b?style=flat-square">
  <img alt="Electron" src="https://img.shields.io/badge/Electron-41-47848f?style=flat-square&logo=electron&logoColor=white">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-52525b?style=flat-square"></a>
</p>

<p>
  <a href="#下载安装">下载安装</a> ·
  <a href="#功能">功能</a> ·
  <a href="#隐私与数据">隐私与数据</a> ·
  <a href="#参与开发">参与开发</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="README.en.md">English</a>
</p>

</div>

**FusionKit** 是一款面向字幕与翻译工作的跨平台桌面应用。它把本地音视频转写、AI 字幕翻译与修订、格式转换和批量导出放进同一个工作台，并内置 **FusionKit Agent**：用一句话说明要做的事，Agent 会查找文件、准备任务，在你确认后完成整套流程。

- **一站式字幕工作台**：转写、翻译、校对、试听原声、导出，全部在一个地方完成。
- **本地优先**：音视频转写使用设备上的 Whisper 模型，媒体文件不会上传；字幕文档保存在本机。
- **可审可撤**：AI 的每一次修改都先预览差异，由你确认后才写入，并且可以撤销。
- **接入你自己的模型服务**：应用不提供模型 API，AI 功能需要配置你自己的 API Key；支持 DeepSeek、OpenAI 及任意 OpenAI 兼容接口，Token 用量与预估费用实时可见。

## 功能

### 字幕工作台

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/zh/studio-dark.png">
  <img alt="字幕工作台：左侧为字幕文档库，右侧为日语原文与中文译文的对照预览" src="docs/assets/readme/zh/studio-light.png">
</picture>

把字幕当作可以持续编辑的文档来管理，关闭应用后再打开也不会丢失。

- **导入与整理**：支持 SRT、LRC、VTT、ASS、SSA、SBV 的导入与导出；导入双语字幕时自动拆分为原文与译文，可保留多个译文轨。
- **转写**：拖入音频或视频，选择音轨、模型与 VAD，在本机生成字幕；可设置转写完成后自动翻译、自动导出到媒体文件旁。
- **翻译与修订**：整份或按所选字幕翻译，可选用翻译资料中的术语与要求；用自然语言描述要改的地方（如“统一人名写法”“纠正误识别的词”），AI 逐条给出修订和差异，确认后一次应用。
- **校对**：行内编辑原文与译文，合并、拆分、插入字幕，修改与整体平移时间；试听每句对应的原声，边听边用快捷键重新定时间，或用本机模型重新识别某几句。
- **批量操作**：搜索、筛选、跨页多选后批量翻译、导出或删除；所有编辑都支持撤销与重做。

### FusionKit Agent

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/zh/agent-dark.png">
  <img alt="FusionKit Agent 根据一句话找到未翻译的字幕，并准备好待确认的翻译任务" src="docs/assets/readme/zh/agent-light.png">
</picture>

在首页用对话驱动整个应用：

- 查询工作台文档、导入字幕、准备转写与翻译任务；可以一次交办“转写 → 翻译 → 保存字幕”，Agent 问清设置后自动完成并汇报结果。
- 调用字幕翻译、格式转换、语言提取、文件名翻译等工具，读取任务的真实进度；复杂请求会生成可见的执行计划。
- 三种执行模式：**仅添加**、**询问执行**、**自动执行**。除自动执行外，涉及写入的操作都会以卡片列出，确认后才生效。
- 可整理翻译资料，并可选择开启联网查证译名（默认关闭，只发送检索词）。
- 会话支持导出与导入，并实时显示上下文占用、Token 用量与费用。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/zh/dock-dark.png">
  <img alt="在字幕工作台中展开的 Agent 悬浮面板，显示当前页面与相关建议" src="docs/assets/readme/zh/dock-light.png">
</picture>

在其他页面，左下角的 Agent 入口会展开一个悬浮面板，与首页共享同一个会话。Agent 了解你所在的页面和当前状态：在工作台里可以直接说“文中的某个词都应该是另一个写法”，在工具页可以说“把目标语言改成英文”。

### 外部 Agent 接入（MCP）

已经在用 Claude Code、Codex、Cursor 等 AI Agent？可以让它们直接操作 FusionKit：FusionKit 提供 MCP 服务，外部 Agent 能读取字幕工作台、导入与转写、**自己撰写译文**写回工作台并导出字幕，还能拆分或补插字幕、转换字幕格式、提取双语字幕中的一种语言，以及按它给出的译名批量重命名文件（可撤销），**无需在 FusionKit 中配置任何 API Key**。

1. 在 **设置 → 外部 Agent** 打开「允许外部 Agent 连接」。
2. 选择你的客户端，按页面上的步骤接入，终端版与桌面版都支持：
   - **Claude Code**：终端运行页面给出的命令；Claude 应用里的 Code 标签与终端共用这份配置。
   - **Claude 桌面端**：点「写入配置文件」（写入 `claude_desktop_config.json`，原文件自动备份），然后完全退出并重新打开 Claude。它只能用 stdio 方式连接本机。
   - **Codex**（终端版、桌面版、IDE 扩展共用 `~/.codex/config.toml`）：点「写入配置文件」，桌面版再到「设置 → MCP 服务器」里点「重启」。
   - **Cursor**：点「添加到 Cursor」，Cursor 桌面版会弹出安装确认；也可以写入 `~/.cursor/mcp.json` 或放进项目的 `.cursor/mcp.json`。
   - **其他客户端**：复制配置；只能用表单添加服务器的客户端，按页面列出的地址、请求头或命令逐项填写。
   stdio 方式在 FusionKit 未运行时会自动启动它。
3. 可一键安装随附的 Skill，让 Agent 了解 FusionKit 的翻译流程。

权限分五档：**只读**、**修改前询问**（默认）、**自动执行**、**完全开放**与**自定义**。导入、写入译文、导出等修改会在 FusionKit 中弹出确认（可在一次连接内放行同类操作）；自动执行时，覆盖已有文件、重命名文件与修改翻译资料仍需确认；完全开放时所有操作都直接执行，不再询问；自定义可为每种操作（每个权限码）单独选择“不允许 / 需批准 / 允许”。外部 Agent 做过的每件事都记录在本机的“外部 Agent 活动”页面（点击右上角的连接指示展开小面板，可进入活动页面或设置），即使放行了同类操作也能查看、打开相关文档或撤销重命名。外部 Agent 写入的译文标为未复核的 AI 译文，可在工作台复核与撤销。服务只监听本机 127.0.0.1，需要令牌才能连接，默认关闭。

### 翻译资料

按作品或主播把术语、翻译要求和背景整理成资料集，翻译与修订时勾选资料集或直接选用预设，保证人名、称谓和术语前后一致。在表格里直接录入术语，保存即生效，可单条停用；资料保存在本地，支持 `.fktk.json` 导入导出与差异预览；任务会固定所用资料的版本，事后修改资料不会改写历史任务。

### 更多工具

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/zh/tools-dark.png">
  <img alt="工具页：字幕工作台、翻译资料与经典工具列表" src="docs/assets/readme/zh/tools-light.png">
</picture>

| 工具 | 说明 |
| --- | --- |
| **字幕 AI 翻译** | 分片并发翻译 LRC / SRT，支持 9 种语言、双语或仅译文输出，任务中断后可从恢复清单继续 |
| **字幕格式转换** | 在 SRT、VTT、LRC、ASS、SSA、SBV 之间互转，尽量保留 ASS / SSA 的样式与对齐 |
| **字幕语言提取** | 从双语字幕中提取指定语言，输出保持原格式 |
| **本地字幕转写** | 使用本地 Whisper 模型批量把音视频转写为 SRT / LRC，可交接给字幕翻译 |
| **实时字幕**（Windows / macOS 14.2+） | 选择系统声音、麦克风或两路分开转写。桌面字幕可显示原文、译文或双语，支持智能分段、实时预翻译、说话人标注和全局快捷键。可设时长与费用上限，按需加密保存本地记录，导出 SRT、VTT、TXT、Markdown、Word、PDF 或在字幕工作台继续编辑。语音识别需要自己的阿里云百炼 API Key，采集的声音会发送至百炼。[使用说明](docs/features/realtime-subtitles/usage.md) |
| **音视频转换与压缩** | 压缩视频、转换格式、提取音频；画质优先 / 均衡 / 体积优先三档，有硬件编码器时自动使用，全程在本机处理 |
| **录音**（Windows / macOS 14.2+） | 录制系统声音、麦克风或声卡等输入设备，也可以两者同时录制并另存两条原声。支持 10 秒电平试音、自动启停、异常恢复和直接转写；录好后可以直接在列表里试听、变速和改名。可保存为 M4A、FLAC、WAV，Windows 另有 MP3、Opus。全局开始快捷键只录系统声音 |
| **录屏**（Windows / macOS 14.2+） | 录制整个屏幕、单个窗口或框选区域，可带系统声音和麦克风。录制时有不会录进视频的悬浮控制条，支持倒计时、暂停、麦克风静音、定时停止和异常退出后恢复，可用全局快捷键在游戏里直接开始，保存为 MP4，录完可直接观看、裁剪、转写或压缩 |
| **音频剪辑** | 在波形上删除、截取、分割，先试听接缝再导出，也能降噪、统一音量、一次缩短长停顿、单独调整一段的音量、变速不变调、按片段分别保存；可打开录音、音频文件或视频里的一条音轨，也可以按台词选段。原文件不变 |
| **视频裁剪** | 逐帧选取起止点，保留或删除多个片段；可重新编码精确裁剪，或按关键帧快速裁剪；支持裁切画面、旋转、变速、降噪和统一音量，也能一次剪短长停顿，或把一段导出为 GIF；字幕时间随成品重新对齐 |
| **文件名 / 文件夹名翻译** | 勾选条目后由 AI 翻译名称，核对修改后重命名；按“由深到浅”执行，失败自动回滚，完成后可撤销 |
| **长文本翻译**（Beta） | TXT / Markdown / 粘贴文本，逐段对照阅读、试译、单段重译与锁定、暂停续译、从任一段起重新翻译、仅译文或双语导出 |

此外：深色 / 浅色主题，简体中文、繁體中文、English、日本語界面，应用内自动更新，系统 / 自定义代理，任务完成通知，长任务期间防止系统休眠。

## 下载安装

前往 [Releases](https://github.com/QiuYeDx/FusionKit/releases/latest) 下载对应平台的安装包：

| 平台 | 架构 | 安装包 |
| --- | --- | --- |
| macOS | Apple Silicon（arm64） | `.dmg` / `.zip` |
| Windows | x64 | `.exe`（NSIS 安装程序） |

### 系统要求

- **Windows**：Windows 10 或 11，64 位（x64）。安装后约占 850 MB；需要的微软 VC++ 运行库随安装包附带，缺少时自动安装。
- **macOS**：macOS 12 或更新版本，仅支持 Apple 芯片（M1 及更新）。
- **本地转写**：推荐的转写模型另需约 1 GB 磁盘空间，在应用内一键下载；不需要另外安装 Python、FFmpeg 或 CUDA。

### 打不开怎么办

个人构建不使用 Apple Developer ID 或微软代码签名证书。Apple 芯片版保留本地临时签名，未经 Apple 公证。只打开你自己构建或能确认来源的文件。有校验值时先核对，来源不明或校验不符时停止安装。

- **macOS 无法验证开发者**。确认文件可信后，按 [Apple 的打开应用说明](https://support.apple.com/zh-cn/102445)，在“系统设置 → 隐私与安全性”中找到 FusionKit，点“仍要打开”。macOS 12 使用“系统偏好设置 → 安全性与隐私 → 通用”。更新后系统可能再次询问。
- **macOS 提示已损坏**。先从可信来源重新获取安装包，核对完整性，再将应用拖入“应用程序”。若问题持续，请让提供者复核原始构建。系统提示恶意软件或文件被篡改时请勿运行。
- **Windows SmartScreen**。确认来源和文件完整后，可通过“更多信息”查看是否允许“仍要运行”。

DMG 里也附带了一份同样内容的说明“打不开请看这里 Can't open”。

### 首次使用

1. 第一次打开时会出现新手引导：选 **DeepSeek**（国内可直接访问、价格低），点“获取 Key”创建密钥并粘贴，点“测试并保存”，Agent 和翻译任务就都能用了。也可以选“使用其他服务”（OpenAI 或任意 OpenAI 兼容接口），或者在用 Claude Code、Codex、Cursor 时选择外部 Agent，不需要密钥。之后可在 **设置 → AI 模型** 修改，或从“帮助”页重新打开新手引导。
2. 在新手引导或字幕工作台的“转写”页选择模式。首次默认 **日语 / ASMR**，使用 Anime Whisper 和 ASMR VAD。其他语言请选 **标准转写**。在“管理资源”中点 **一键准备**，只会下载这一模式缺少的模型。下载在后台进行，可在 **设置 → 网络** 更改下载源。Windows 缺少微软运行库时可按提示修复。
   - 模式切换保留文件和音轨，已选的标准模式会在重启后保留。内置助手和外部 Agent 共用 **设置 → 助手 → 默认转写模式**，与工作台独立。
   - 日语 / ASMR 任务可从耳朵图标试听待听校区间。若开启“待听校时暂停自动步骤”，本次跳过的自动翻译和导出需在听校后手动执行。
   - 日语 / ASMR 批量转写使用 CUDA 且资源充足时，会在逐句识别期间提前为下一份素材打轴。识别顺序不变，可以单独取消。悬停或聚焦已结束任务的时钟图标可查看耗时。
3. 回到首页，直接告诉 Agent 你要做什么；或从 **工具** 页打开具体工具手动操作。

用 Clash 等代理软件时，打开它的“系统代理”即可，FusionKit 默认跟随系统代理。Windows 版发现新版本后可以在应用内下载并安装；macOS 版会给出新版 DMG 的下载链接。遇到问题时，可以先看底部导航里的 **帮助**。

本地转写支持 Windows x64（CPU / CUDA）与 macOS arm64（Metal / CPU），速度取决于设备性能、模型大小和媒体内容。资源体积、磁盘需求与平台支持详见[本地字幕转写说明](docs/v0.2.11/local-subtitle-transcriber/local-subtitle-transcriber_release_notes.md)。

## 隐私与数据

FusionKit 没有自己的服务器，也不收集使用数据。除了下载资源、检查更新和你手动发起的网络测试，数据只会发往你自己配置的服务：

| 场景 | 发送什么、发往哪里 |
| --- | --- |
| 本地转写 | 默认离线，媒体与字幕不出本机 |
| 下载转写资源与更新日志 | 模型、语音检测和显卡加速包从官方地址下载；“下载源”为“自动”或“国内镜像优先”时也会用第三方镜像（ModelScope、hf-mirror.com、jsDelivr、ghfast.top、ghproxy.net）。只请求文件本身，不发送你的内容；每个资源下载后按固定的大小和 SHA-256 核对。更新日志同样可能经 jsDelivr 或 ghfast.top 获取 |
| 网络测试（手动） | 在“设置 → 网络”点测试时，连接已配置的模型服务地址（不发送密钥）、当前下载源与 GitHub，只检查能否连通 |
| AI 翻译、修订与 Agent | 字幕或文本内容发送到你在设置中配置的模型服务 |
| 联网查证（默认关闭） | 只发送检索词与网页链接，不发送字幕或翻译资料 |
| 外部 Agent 接入（默认关闭） | 只监听本机 127.0.0.1 且需要令牌；外部 Agent 读取的字幕由它按自身的模型服务处理 |
| 检查更新 | 访问 GitHub Releases 获取新版本信息；连不上时改用国内镜像 ghfast.top、ghproxy.net（只有 GitHub 或两个镜像的信息一致时才会在应用内安装；镜像先回答时，也会再向 GitHub 要一次版本信息用于核对） |

API Key 保存在本机的应用设置中，只用于请求你配置的服务，不会写入字幕翻译恢复清单或错误详情；长文本翻译的文档与译文保存在本机 `<userData>/long-text`，API Key 只在翻译期间留在内存中。使用第三方模型服务前，请确认其隐私与数据保留政策；费用以服务商账单为准。

## 参与开发

### 环境要求

- Node.js 18 或更高版本
- pnpm 8（仓库锁文件为 lockfile v6，建议通过 [Corepack](https://nodejs.org/api/corepack.html) 使用 pnpm 8.7.0，避免升级锁文件）

### 本地运行

```bash
git clone https://github.com/QiuYeDx/FusionKit.git
cd FusionKit
pnpm install
pnpm dev
```

音视频转换、音频剪辑和视频裁剪用到的 ffmpeg 不随 Git 同步。在搭载 Apple 芯片的 Mac 上，第一次开发前先构建一次，否则这些工具会提示“缺少编码组件”：

```bash
brew install cmake meson ninja pkgconf
node scripts/media-tools/build-macos-arm64.mjs --download
```

还需要 Xcode 命令行工具（`xcode-select --install`）。也可以从另一台已构建好的 Mac 复制 `build/media-tools-resources` 整个文件夹。

在 Windows 上不用构建，从已安装的 FusionKit 复制即可，见 [Windows 测试清单](docs/features/media-editing/windows-checklist.md)的“准备环境”。

### 测试

需要避免弹窗时，可先运行静态检查。下面两条命令不会启动 FusionKit。

```bash
pnpm exec tsc --noEmit
pnpm run i18n:check
```

等可以打开测试窗口时，再运行回归。pnpm 8 可能跳过自动的 `pretest`，因此先显式构建测试包。

```bash
pnpm run pretest
pnpm test
```

也可以在构建后只运行单个文件，例如 `pnpm exec vitest run test/subtitle-studio/cue-editing-ui.test.ts`。

界面测试会启动真实的 FusionKit 窗口。默认的**静默模式**让应用窗口在屏幕外渲染，隐藏任务栏入口，并关闭通知和声音。系统对话框、启动异常和其他进程的窗口仍有可能出现。观看测试时可以切换模式。

| 命令 | 窗口表现 |
| --- | --- |
| `pnpm test` | 静默模式（默认） |
| `pnpm test:inactive [测试文件...]` | 显示在屏幕上，但不抢占焦点、不全屏，同样静音 |
| `pnpm test:visible [测试文件...]` | 与正常运行应用完全一致 |

也可以直接设置环境变量 `FUSIONKIT_TEST_WINDOW`（`quiet` / `inactive` / `visible`）后运行 `vitest`，实现见 `electron/main/test-window-mode.ts`。部分界面测试需要额外的开关才会运行（如 `FUSIONKIT_STUDIO_E2E=1`），见各测试文件开头的 `describe.runIf` 条件。

其他检查：

```bash
pnpm i18n:check
```

### 构建

```bash
pnpm build
```

在 Mac 上打包前，先按“本地运行”构建好 ffmpeg（`node scripts/media-tools/build-macos-arm64.mjs --download`）。

产物输出到 `release` 目录。构建会校验并打包本地转写与字幕工作台所需的原生资源（`build/*-resources`，不随 Git 同步），缺失或校验失败时会拒绝继续。macOS 签名与公证步骤见[发布签名与许可说明](docs/features/subtitle-studio/records/2026-09-14-release-signing-readiness.md)。

### 技术栈

| 分类 | 技术 |
| --- | --- |
| 应用框架 | Electron 41 · React 19 · TypeScript |
| 构建 | Vite 5 · electron-builder |
| 界面 | Tailwind CSS 4 · shadcn/ui（Radix UI）· Motion |
| 状态与国际化 | Zustand · i18next |
| AI | Vercel AI SDK · OpenAI Compatible Provider |
| 本地转写 | whisper.cpp · Silero VAD · FFmpeg |
| 测试 | Vitest · Playwright |

### 目录结构

```
FusionKit/
├── electron/
│   ├── main/        # 主进程：窗口、IPC、翻译 / 转写 / 转换引擎、文件系统与更新
│   └── preload/     # 预加载脚本（Context Bridge）
├── src/
│   ├── agent/       # FusionKit Agent：编排、工具定义与会话
│   ├── pages/       # 页面：首页 Agent、工具页、字幕工作台、翻译资料、设置
│   ├── components/  # UI 组件（shadcn/ui 与自定义组件）
│   ├── subtitle-studio/ · translation-knowledge/ · services/ · store/
│   └── locales/     # 界面多语言资源
├── scripts/         # 构建检查、i18n 检查与 README 截图脚本
├── test/            # 单元、集成与 Electron 界面测试
└── docs/            # 设计与开发文档
```

### 提交贡献

欢迎提交 Issue 与 Pull Request：

1. 提交前请先搜索已有 [Issues](https://github.com/QiuYeDx/FusionKit/issues)，描述问题时附上系统、版本与复现步骤。
2. 从 `main` 创建分支开发，提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/)（如 `feat(subtitle-studio): ...`、`fix: ...`）。
3. 涉及界面文案时同步更新 `src/locales` 下的各语言资源，并运行 `pnpm i18n:check`。
4. 确认 `pnpm test` 通过后发起 Pull Request，按模板说明改动与验证方式。

README 中的截图由 `scripts/readme-screenshots` 在真实应用中生成，界面变化后可以重新运行：

```bash
node scripts/readme-screenshots/capture.mjs zh
```

## 许可证

FusionKit 以 [PolyForm Noncommercial License 1.0.0](LICENSE) 发布：可以自由查看、使用、修改和分发源码，但**仅限非商业用途**。随应用分发的第三方组件遵循各自的许可证，其中 FFmpeg 及其外部库的许可与来源见[媒体组件许可说明](public/licenses/media-tools.md)。

## 致谢

FusionKit 构建在许多优秀的开源项目之上，包括 [Electron](https://www.electronjs.org/)、[React](https://react.dev/)、[whisper.cpp](https://github.com/ggml-org/whisper.cpp)、[FFmpeg](https://ffmpeg.org/)、[Silero VAD](https://github.com/snakers4/silero-vad)、[Vercel AI SDK](https://ai-sdk.dev/)、[shadcn/ui](https://ui.shadcn.com/) 与 [Radix UI](https://www.radix-ui.com/)。

<div align="center">
<sub>由 <a href="https://qiuvision.com">QiuYeDx</a> 制作 · <a href="https://github.com/QiuYeDx/FusionKit/issues">反馈问题</a></sub>
</div>
