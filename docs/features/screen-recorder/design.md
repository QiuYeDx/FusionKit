# 录屏工具设计

> 日期：2026-12-30　状态：已实现，**真实屏幕采集待真机验收**（见 §8）
> 参照：[录音工具设计](../audio-recorder/design.md)。两者共用平台判断、保存目录设置、不覆盖发布和文件身份校验，采集与状态各自独立。

## 1. 范围

录制整个屏幕、单个窗口或框选区域，可同时录下系统声音和麦克风（混成一条音轨），得到可直接播放的 MP4，并能送去视频裁剪、转写字幕、转换或压缩。支持 Windows 与 macOS 14.2 及以上（下限来自系统声音采集）。

不做：摄像头画中画、鼠标点击特效、标注、直播推流、两路声音分轨、由 Agent 发起录制。

## 2. 探针结论（Electron 41.10.6 / Chromium 146，M4，macOS 27.2.1）

| 问题 | 结论 | 设计上的处理 |
| --- | --- | --- |
| `MediaRecorder` 能否直接写 H.264 + AAC 的 MP4 | 能，边录边产出分片，暂停不计入时长 | 不需要自带采集或编码程序 |
| 静止画面 | 直接录制时没有新帧，数据要到停止才产出，崩溃会全部丢失；画面轨也比声音短 | 每 500 ms 重复最后一帧，2 秒一个关键帧 |
| 录制中窗口改变大小 | `avc1` 的编码参数中途变化，Chromium 明确警告不支持 | 所有帧画进首帧大小的画布，按比例加黑边 |
| 5K（5120×2880） | 编码器卡住，停止事件不再到来 | 上限 3840×2160，停止有超时，超时也保留已写内容 |
| 分片 MP4 没有总时长和索引 | 播放器拖动慢 | 停止后用随附 ffmpeg `-c copy +faststart` 重封装，不重新编码 |

## 3. 结构

```
渲染页 ── window.screenRecorder ──▶ 主进程 ScreenRecorderService ──▶ 隐藏采集窗口（独立 session）
                                        │  ▲ 分片 / 电平                 public/screen-recorder-host.js
                                        ▼
                     <userData>/screen-recorder/sessions/<id>/{capture.mp4, journal.json}
                                        ▼ ffmpeg -c copy
                                    视频/FusionKit 录屏/录屏 2026-12-30 15.04.05.mp4
```

| 文件 | 职责 |
| --- | --- |
| `src/screen-recorder/contract.ts`、`channels.ts` | 契约、zod 校验、尺寸与码率计算、通道名 |
| `electron/main/screen-recorder/service.ts` | 状态机、写盘、保存队列、恢复、列表 |
| `electron/main/screen-recorder/host.ts` | 隐藏窗口、授权、采集命令 |
| `electron/main/screen-recorder/sources.ts`、`region.ts` | 屏幕与窗口列表、框选遮罩 |
| `electron/main/screen-recorder/save.ts`、`store.ts` | 重封装与发布、会话目录 |

## 4. 采集

- 画面与系统声音是**两次**独立的显示媒体请求。画面用选中的来源；声音把采集页自身当作画面来源（与录音工具相同），所以切换输出设备导致声音中断时可以单独重连，画面不受影响。
- 只有采集窗口的 session 注册了显示媒体处理器，且只在录制请求存在时应答。应用自己的页面调用 `getDisplayMedia` 会被拒绝。
- 编码依次尝试 MP4（H.264 + AAC）、MP4（H.264 + Opus，保存时转成 AAC）、WebM（VP9 / VP8 + Opus）。后两种留给缺少系统编码器的 Windows N 版。
- 框选区域以屏幕宽高的比例保存，采集整屏后裁切，因此与缩放比例无关。

## 5. 状态与保存

`idle → starting → countdown → recording ⇄ paused → stopping → idle`，保存在后台排队。

- 先打开画面和声音再倒计时，权限问题在倒计时前就会暴露。开启“录制时最小化”时，窗口在最后一秒离开，停止后恢复；原本就不可见的窗口不处理。
- 停止（Ctrl+Alt+Shift+S）和暂停（Ctrl+Alt+Shift+P）快捷键只在录制期间占用，被其他软件占用时界面会说明。
- 分片按序号写盘，缺一片就停止并保存已有内容。每 5 秒检查磁盘，剩余空间不足以再写一份时自动停止。
- 日志写明已发布后才删除采集文件。异常退出、保存失败都保留采集文件，可在列表里恢复。媒体组件不可用时直接保存原始采集并提示。
- 移到回收站前核对文件身份，被改动过的文件不删除。

## 6. 隐私

不联网。来源、区域和文件都用 id 引用，路径只在用户主动送去其他工具时交给渲染页。macOS 未授权时不会自动触发系统询问，由用户点“打开系统设置”。录制中标题栏始终显示状态。内置与外部 Agent 都不能开始录制。

## 7. 测试

```bash
pnpm exec vitest run test/screen-recorder
pnpm run pretest
FUSIONKIT_SCREEN_E2E=1 pnpm exec vitest run test/screen-recorder/screen-recorder.electron.test.ts
```

“转写为字幕”依赖转写组件；源码目录没有构建它时，工作台会拒绝接收文件（录音工具的同名测试也会因此失败）。

端到端测试用合成画面和两个音调（`FUSIONKIT_TEST_SCREEN_SOURCE=synthetic`，仅未打包时有效），覆盖倒计时、最小化与恢复、暂停、音画时长、两路声音、播放、送去裁剪、区域裁切的像素颜色、强杀后恢复、未授权提示和窄窗口。

## 8. 真机验收清单（未完成）

合成画面通过**不等于**真实屏幕通过。以下需要授权后在真机确认：

- [ ] macOS：首次授权流程；屏幕、窗口、区域各录一段；系统声音与麦克风；Retina 缩放下的区域位置。
- [ ] Windows 11：屏幕、窗口、区域；系统声音；125% / 150% 缩放与多显示器；切换输出设备后声音重连。
- [ ] 安装包：授权归属于 FusionKit，而不是启动它的终端。
- [ ] 连续录制 1 小时：内存、音画同步、保存耗时。
