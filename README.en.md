<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/banner-dark.png">
  <img alt="FusionKit: an AI-powered desktop toolkit for subtitles" src="docs/assets/readme/en/banner-light.png" width="100%">
</picture>

<p>
  <a href="https://github.com/QiuYeDx/FusionKit/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/QiuYeDx/FusionKit?style=flat-square&color=0f766e"></a>
  <a href="https://github.com/QiuYeDx/FusionKit/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/QiuYeDx/FusionKit/total?style=flat-square&color=4f46e5"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-52525b?style=flat-square">
  <img alt="Electron" src="https://img.shields.io/badge/Electron-41-47848f?style=flat-square&logo=electron&logoColor=white">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-52525b?style=flat-square"></a>
</p>

<p>
  <a href="#download">Download</a> ·
  <a href="#features">Features</a> ·
  <a href="#privacy-and-data">Privacy</a> ·
  <a href="#development">Development</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="README.md">简体中文</a>
</p>

</div>

**FusionKit** is a cross-platform desktop app for working with subtitles and translation. It brings on-device transcription, AI subtitle translation and revision, format conversion and batch export into one workspace, and ships with **FusionKit Agent**: say what you need in one sentence, and the Agent finds the files, prepares the tasks and, once you confirm, carries out the whole workflow.

- **One Subtitle Studio**: transcribe, translate, proofread, listen to the original audio and export, all in one place.
- **Local first**: media is transcribed with Whisper models on your own device and never uploaded; subtitle documents stay on your computer.
- **Reviewable and reversible**: every AI change is shown as a diff first, written only after you confirm, and can be undone.
- **Bring your own API key**: FusionKit does not provide a model API. AI features use your own key for DeepSeek, OpenAI or any OpenAI-compatible service, with live token usage and estimated cost.

## Features

### Subtitle Studio

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/studio-dark.png">
  <img alt="Subtitle Studio: the document library on the left, Japanese source next to the Chinese translation on the right" src="docs/assets/readme/en/studio-light.png">
</picture>

Subtitles are documents you keep working on, and they are still there after you restart the app.

- **Import and organize**: import and export SRT, LRC, VTT, ASS, SSA and SBV. Bilingual subtitles are split into source and translation on import, and a document can keep several translation tracks.
- **Transcribe**: drop in audio or video, pick the audio track, model and VAD, and generate subtitles on your device. Optionally translate automatically and save the result next to the media file when transcription finishes.
- **Translate and revise**: translate a whole document or the selected cues, using the terms and requirements from your translation materials. Describe a fix in plain words ("spell this name the same way everywhere", "this word was misheard") and the AI proposes cue-by-cue revisions with diffs that you apply in one step.
- **Proofread**: edit source and translation inline, merge, split and insert cues, edit or shift timing. Play the original audio of any cue, retime cues with keyboard shortcuts while listening, or re-recognize a few lines with a local model.
- **Batch work**: search, filter and select across pages to translate, export or delete in bulk. Every edit can be undone and redone.

### FusionKit Agent

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/agent-dark.png">
  <img alt="FusionKit Agent finds the untranslated subtitles from one request and prepares a translation waiting for confirmation" src="docs/assets/readme/en/agent-light.png">
</picture>

Drive the whole app from a conversation on the home page:

- Look up Studio documents, import subtitles, and prepare transcription and translation tasks. Hand over "transcribe → translate → save subtitles" in one go: the Agent asks for the settings up front, then finishes on its own and reports the results.
- Use subtitle translation, format conversion, language extraction, file name translation and more, and read the real progress of each task. Complex requests get a visible step-by-step plan.
- Three execution modes: **Queue Only**, **Ask Before Execute** and **Auto Execute**. Outside Auto Execute, anything that writes is listed on a card and takes effect only after you confirm.
- Curate translation materials, and optionally verify names on the web (off by default; only search terms are sent).
- Export and import conversations, with live context usage, token counts and cost.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/dock-dark.png">
  <img alt="The floating Agent panel open in Subtitle Studio, showing the current page and suggestions" src="docs/assets/readme/en/dock-light.png">
</picture>

On every other page, the Agent button in the bottom-left corner opens a floating panel that shares the same conversation as the home page. The Agent knows which page you are on and what it shows: in the Studio you can say "this word should always be spelled like that", and on a tool page "switch the target language to English".

### External agents (MCP)

Already using Claude Code, Codex, Cursor or another AI agent? Let it work in FusionKit directly. FusionKit serves MCP: an external agent can read Subtitle Studio, import and transcribe, **write its own translations** back into Studio and export subtitle files; it can also split or insert cues, convert subtitle formats, keep one language of bilingual subtitles and rename files to names it translated (undoable), **with no API key configured in FusionKit**.

1. In **Settings → External agents**, turn on “Allow external agents to connect”.
2. Pick your client and follow the steps shown; terminal and desktop versions both work:
   - **Claude Code**: run the command shown in a terminal; the Code tab in the Claude app shares this configuration.
   - **Claude app (Claude Desktop)**: click “Write to config file” (it goes into `claude_desktop_config.json`, with a backup of the previous file), then quit and reopen Claude. It reaches this computer through stdio only.
   - **Codex** (terminal, desktop app and IDE extension share `~/.codex/config.toml`): click “Write to config file”; in the desktop app, click Restart under Settings → MCP servers.
   - **Cursor**: click “Add to Cursor” and confirm in the Cursor desktop app; or write it into `~/.cursor/mcp.json`, or a project's `.cursor/mcp.json`.
   - **Other clients**: copy the configuration; for clients that only take a form, fill in the URL, header or command listed on the page.
   stdio starts FusionKit when it is not running.
3. Optionally install the bundled skill so the agent knows FusionKit's translation workflow.

There are five permission levels: **Read only**, **Ask before changes** (default), **Automatic**, **Full access** and **Custom**. Imports, written translations, exports and other changes ask for your OK in FusionKit (you can allow a kind of change for the rest of a connection); in Automatic, replacing existing files, renaming files and changing translation materials still ask; Full access runs everything without asking; Custom lets you choose Deny, Ask or Allow for each operation (each permission code). Everything an agent does is recorded on this computer in the External agent activity page (click the connection indicator at the top right to open a small panel with links to the page and settings), so changes you allowed for a connection still leave a trail you can review, open or undo. Translations written by an agent are marked as unreviewed AI translations that you can review and undo in Studio. The service listens on 127.0.0.1 only, requires a token and is off by default.

### Translation materials

Group terms, translation requirements and background into a collection per title or streamer, and tick collections (or pick a preset) when translating or revising so names, forms of address and terms stay consistent. Type terms straight into the table; they apply as soon as they are saved and can be disabled one by one. Materials are stored locally and can be shared as `.fktk.json` files with diff previews. Each task pins the version of the materials it used, so later edits never rewrite past tasks.

### More tools

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/en/tools-dark.png">
  <img alt="The Tools page: Subtitle Studio, Translation materials and the classic tools" src="docs/assets/readme/en/tools-light.png">
</picture>

| Tool | What it does |
| --- | --- |
| **AI subtitle translation** | Translates LRC / SRT in parallel chunks into 9 languages, bilingual or translation only; interrupted tasks resume from a recovery file |
| **Subtitle format conversion** | Converts between SRT, VTT, LRC, ASS, SSA and SBV, keeping ASS / SSA styling and alignment where possible |
| **Subtitle language extraction** | Extracts one language from bilingual subtitles, keeping the original format |
| **Local subtitle transcription** | Batch-transcribes audio and video to SRT / LRC with local Whisper models and can hand the results to subtitle translation |
| **Realtime Subtitles** (Windows / macOS 14.2+) | Transcribe system audio, a microphone, or both on separate channels. Show original, translated, or bilingual captions in a desktop overlay. Use smart segmentation, optional translation previews, speaker labels, global shortcuts, and time and cost limits. Save encrypted transcripts locally on request, export SRT, VTT, TXT, Markdown, Word, or PDF, or continue editing in Subtitle Studio. Speech recognition sends the selected audio to Alibaba Cloud Model Studio and requires your own API key. [Guide in Chinese](docs/features/realtime-subtitles/usage.md) |
| **Media Converter** | Compresses video, converts formats and extracts audio; three levels from best quality to smallest size, hardware encoders when available, everything on your computer |
| **Audio Recorder** (Windows / macOS 14.2+) | Record system sound, a microphone or line input, or both at once with the two original tracks kept. Check levels for 10 seconds, start and stop automatically, recover interrupted recordings and send audio for transcription. Listen to recordings in the list, at any speed, and rename them there. Save M4A, FLAC or WAV, plus MP3 and Opus on Windows. The global start shortcut records system sound only. |
| **Screen Recorder** (Windows / macOS 14.2+) | Record a whole screen, one window or a selected area, with system sound and a microphone. Floating controls that stay out of the video, countdown, pause, microphone mute, a time limit and recovery after a crash. Saves MP4 that you can watch, trim, transcribe or compress right away |
| **Audio Editor** | Delete, keep or split parts on the waveform and hear the joint before exporting. Reduce noise, even out the volume, shorten long pauses, change the speed without changing the pitch, and save clips separately. Opens recordings, audio files or one audio track of a video, and can select by subtitle line. The original file never changes |
| **Video Trimmer** | Pick start and end frame by frame and keep or remove several parts. Re-encode for exact cuts, or cut quickly at keyframes. Crop, rotate, change the speed, reduce noise, even out the volume, shorten long pauses together, or save a part as a GIF. Subtitle times are remapped to the result |
| **File and folder name translation** | AI-translates the names you select; review and edit before renaming. Renames run deepest-first, roll back on failure and can be undone |
| **Long text translation** (Beta) | TXT, Markdown or pasted text, read side by side segment by segment; sample runs, re-translate or lock single segments, pause and resume, re-translate from any segment, export translation only or bilingual |

Also included: dark and light themes; Simplified Chinese, Traditional Chinese, English and Japanese interfaces; in-app updates; system or custom proxy; notifications when tasks finish; and sleep prevention during long tasks.

## Download

Get the installer for your platform from [Releases](https://github.com/QiuYeDx/FusionKit/releases/latest):

| Platform | Architecture | Package |
| --- | --- | --- |
| macOS | Apple Silicon (arm64) | `.dmg` / `.zip` |
| Windows | x64 | `.exe` (NSIS installer) |

### System requirements

- **Windows**: Windows 10 or 11, 64-bit (x64). About 850 MB after installing; the Microsoft VC++ runtime it needs comes with the installer and is installed when missing.
- **macOS**: macOS 12 or later, Apple silicon only (M1 or newer).
- **Local transcription**: the recommended transcription model needs about 1 GB more, downloaded in the app with one click; no Python, FFmpeg or CUDA to install.

### If FusionKit won't open

Personal builds do not use an Apple Developer ID or a Microsoft code-signing certificate. The Apple silicon build uses local ad-hoc signing and has no Apple notarization. Verify the source and check the checksum when provided. Stop if the source is unknown or the checksum differs.

- If **macOS cannot verify the developer**, follow [Apple’s instructions](https://support.apple.com/en-us/102445) only after verifying the app. Look for FusionKit under System Settings → Privacy & Security and select “Open Anyway”. On macOS 12, use System Preferences → Security & Privacy → General. macOS may ask again after an update.
- If **macOS reports damage**, get a fresh copy from a trusted source, check its integrity and drag the app into Applications. Ask the sender to check the build if the warning persists. Stop if the system reports malware or tampering.
- For **Windows SmartScreen**, verify the source and contents first. “More info” shows whether “Run anyway” is available.

The DMG also contains a help page with these steps, "打不开请看这里 Can't open".

### Getting started

1. The first launch opens a setup guide. Choose **DeepSeek** (reachable from mainland China and inexpensive), click "Get key" to create a key, paste it and click "Test and save": the Agent and translation tasks can use it right away. You can also choose another service (OpenAI or any OpenAI-compatible API), or external agents if you use Claude Code, Codex or Cursor, which need no key. Change it later under **Setting → AI Model**, or reopen the guide from the Help page.
2. Choose a transcription mode in the setup guide or in Subtitle Studio. **Japanese / ASMR** is the initial default and uses Anime Whisper and ASMR VAD. Use **Standard** for other languages. Quick setup in Manage resources downloads only the missing models for that mode in the background. Change the download source in **Settings → Network**. On Windows, follow the repair prompt if the Microsoft runtime is missing.
   - Switching modes keeps your files and audio tracks. Studio remembers an explicit Standard choice. The built-in assistant and external agents share a separate default under **Settings → Assistant**.
   - In Japanese / ASMR, use the ear icon to listen to flagged intervals. If you enabled the review hold, translate or export manually after reviewing the audio.
   - In a Japanese / ASMR batch using CUDA, Studio can prepare the timing of the next file while recognizing the current one when resources allow. Recognition stays in order. You can cancel either file separately. Hover over or focus the clock on a finished task to see the time spent at each stage.
3. Go back to the home page and tell the Agent what you need, or open a tool from the **Tools** page and work with it directly.

With Clash or a similar proxy app, turning on its "system proxy" is enough: FusionKit follows the system proxy by default. The Windows version downloads and installs new versions in the app; the macOS version links to the new DMG. If something goes wrong, start with **Help** in the bottom navigation.

Local transcription runs on Windows x64 (CPU / CUDA) and macOS arm64 (Metal / CPU); its speed depends on your hardware, the model size and the media. Resource sizes, disk space and platform support are covered in the [local subtitle transcription notes](docs/v0.2.11/local-subtitle-transcriber/local-subtitle-transcriber_release_notes.md) (in Chinese).

## Privacy and data

FusionKit has no server of its own and collects no usage data. Apart from resource downloads, update checks and network tests you start yourself, data only goes to the services you configure:

| When | What is sent, and where |
| --- | --- |
| Local transcription | Nothing by default: media and subtitles stay on your device |
| Transcription resources and the changelog | The model, voice detection and NVIDIA pack come from their official addresses; with the download source set to "Auto" or "Mirror First", third-party mirrors are used too (ModelScope, hf-mirror.com, jsDelivr, ghfast.top, ghproxy.net). Only the files are requested and none of your content is sent; every resource is checked against its fixed size and SHA-256 after download. The changelog may also come through jsDelivr or ghfast.top |
| Network test (manual) | When you click Test in Settings → Network: the configured model service addresses (no key is sent), the current download source and GitHub, only to see whether they can be reached |
| AI translation, revision and the Agent | Subtitle or text content goes to the model service in your settings |
| Web lookup (off by default) | Only search terms and page links; never subtitles or translation materials |
| External agents (off by default) | Listens on 127.0.0.1 only and requires a token; subtitles an external agent reads are handled by that agent's own model service |
| Update checks | GitHub Releases, for new version information; the mirrors ghfast.top and ghproxy.net when GitHub cannot be reached (installed in the app only when GitHub or two mirrors agree; when a mirror answers first, GitHub is asked once more to confirm) |

API keys are kept in the app's local settings and used only to call the services you configured. They are never written to subtitle recovery files or error details; long text documents and translations are stored locally in `<userData>/long-text`, and the API key stays in memory only while translating. Before using a third-party model service, check its privacy and data retention policy. Your provider's bill is the source of truth for cost.

## Development

### Requirements

- Node.js 18 or later
- pnpm 8 (the lockfile is v6; use pnpm 8.7.0, for example through [Corepack](https://nodejs.org/api/corepack.html), so the lockfile is not upgraded)

### Run locally

```bash
git clone https://github.com/QiuYeDx/FusionKit.git
cd FusionKit
pnpm install
pnpm dev
```

The ffmpeg used by the converter, audio editor and video trimmer is not tracked in Git. On a Mac with Apple silicon, build it once before you start, or these tools report that the encoder is missing:

```bash
brew install cmake meson ninja pkgconf
node scripts/media-tools/build-macos-arm64.mjs --download
```

This also needs the Xcode command line tools (`xcode-select --install`). You can copy the whole `build/media-tools-resources` folder from another Mac that has built it instead.

On Windows there is nothing to build: copy it from an installed FusionKit, as step 1.3 of the [Windows checklist](docs/features/media-editing/windows-checklist.md) (in Chinese) shows.

### Test

For static checks without launching FusionKit, run these commands.

```bash
pnpm exec tsc --noEmit
pnpm run i18n:check
```

Run the regression suite when windows can open. Build the test bundle explicitly because pnpm 8 can skip the automatic `pretest` step.

```bash
pnpm run pretest
pnpm test
```

After building, you can also run one file with `pnpm exec vitest run test/subtitle-studio/cue-editing-ui.test.ts`.

UI tests launch real FusionKit windows. The default **quiet mode** renders the app off-screen, hides its taskbar entry and suppresses notifications and sound. System dialogs, startup errors and windows from other processes can still appear. Switch modes to watch a run.

| Command | Windows |
| --- | --- |
| `pnpm test` | Quiet mode (default) |
| `pnpm test:inactive [test files...]` | Shown on screen, but never take focus or go full screen; still muted |
| `pnpm test:visible [test files...]` | Exactly like the app in normal use |

You can also set `FUSIONKIT_TEST_WINDOW` (`quiet` / `inactive` / `visible`) and run `vitest` directly; see `electron/main/test-window-mode.ts`. Some UI tests only run behind an extra switch (such as `FUSIONKIT_STUDIO_E2E=1`); see the `describe.runIf` condition at the top of each test file.

Other checks:

```bash
pnpm i18n:check
```

### Build

```bash
pnpm build
```

Before packaging on a Mac, build ffmpeg as described under "Run locally" (`node scripts/media-tools/build-macos-arm64.mjs --download`).

The output goes to `release`. The build verifies and packages the native resources used by local transcription and Subtitle Studio (`build/*-resources`, not tracked in Git) and stops if they are missing or fail verification. macOS signing and notarization are described in the [release signing notes](docs/features/subtitle-studio/records/2026-09-14-release-signing-readiness.md) (in Chinese).

### Tech stack

| Area | Technology |
| --- | --- |
| App | Electron 41 · React 19 · TypeScript |
| Build | Vite 5 · electron-builder |
| UI | Tailwind CSS 4 · shadcn/ui (Radix UI) · Motion |
| State and i18n | Zustand · i18next |
| AI | Vercel AI SDK · OpenAI Compatible Provider |
| Local transcription | whisper.cpp · Silero VAD · FFmpeg |
| Testing | Vitest · Playwright |

### Project layout

```
FusionKit/
├── electron/
│   ├── main/        # Main process: windows, IPC, translation / transcription / conversion engines, file system, updates
│   └── preload/     # Preload scripts (Context Bridge)
├── src/
│   ├── agent/       # FusionKit Agent: orchestration, tool definitions, sessions
│   ├── pages/       # Pages: home Agent, tools, Subtitle Studio, translation materials, settings
│   ├── components/  # UI components (shadcn/ui and custom components)
│   ├── subtitle-studio/ · translation-knowledge/ · services/ · store/
│   └── locales/     # Interface translations
├── scripts/         # Build checks, i18n checks and README screenshot scripts
├── test/            # Unit, integration and Electron UI tests
└── docs/            # Design and development docs
```

### Contributing

Issues and pull requests are welcome:

1. Search the existing [issues](https://github.com/QiuYeDx/FusionKit/issues) first. When reporting a bug, include your OS, the app version and steps to reproduce.
2. Branch from `main` and follow [Conventional Commits](https://www.conventionalcommits.org/) (for example `feat(subtitle-studio): ...` or `fix: ...`).
3. When you change interface text, update every language under `src/locales` and run `pnpm i18n:check`.
4. Make sure `pnpm test` passes, then open a pull request and fill in the template.

The screenshots in this README are generated from the real app by `scripts/readme-screenshots`. After UI changes, regenerate them with:

```bash
node scripts/readme-screenshots/capture.mjs en
```

## License

FusionKit is released under the [PolyForm Noncommercial License 1.0.0](LICENSE): you may read, use, modify and share the source, **for noncommercial purposes only**. Third-party components shipped with the app keep their own licenses; those of FFmpeg and its libraries are listed in the [media component notices](public/licenses/media-tools.md).

## Acknowledgements

FusionKit is built on many excellent open source projects, including [Electron](https://www.electronjs.org/), [React](https://react.dev/), [whisper.cpp](https://github.com/ggml-org/whisper.cpp), [FFmpeg](https://ffmpeg.org/), [Silero VAD](https://github.com/snakers4/silero-vad), [Vercel AI SDK](https://ai-sdk.dev/), [shadcn/ui](https://ui.shadcn.com/) and [Radix UI](https://www.radix-ui.com/).

<div align="center">
<sub>Made by <a href="https://qiuvision.com">QiuYeDx</a> · <a href="https://github.com/QiuYeDx/FusionKit/issues">Report an issue</a></sub>
</div>
