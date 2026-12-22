# 媒体组件许可核对（Q-04 / QA-005）

2026-12-21 · 对应 [spec.json](../../spec.json) 的 Q-04，结论为方案 A。工程记录，不构成法律意见。

## 已完成

- [media-tools.md](../../../../../public/licenses/media-tools.md) 列出 Windows 和 Mac 随附 FFmpeg 的外部库、许可、源码地址、固定版本，以及 OpenH264 与 Kvazaar 的专利情况。
- [media-tools-licenses.txt](../../../../../public/licenses/media-tools-licenses.txt) 是 Windows 各库的许可原文，按固定版本逐个取得。两份文件随应用打包。
- Windows 清单来自 BtbN 配方 `7a83528e` 的 `win64-lgpl` 变体。未在 Windows 上用 `ffmpeg -version` 核对实际启用项。

## 发现：Windows 的“LGPL 版”含有 GPL 代码

配方 `scripts.d/50-chromaprint.sh` 用 `-DFFT_LIB=fftw3` 构建 Chromaprint，并把 `-lfftw3` 写入静态链接参数。FFTW 3 的许可是 GPL-2.0-or-later，这个变体没有排除它。FFmpeg 自身没有 `--enable-gpl`，所以现有审计脚本检查不出来。以上结论来自配方，尚未检查二进制文件本身。

`resources/**/licenses/THIRD_PARTY_NOTICES.local-subtitle.md` 仍写着 LGPL-3.0-or-later、GPL 组件已关闭。该文件受来源审计固定，本次没有改动，以新的说明为准。

## 发布前需要决定

| 方案 | 影响 |
| --- | --- |
| 按 GPL-3.0-or-later 分发这两个可执行文件 | 说明已按此编写。发布时还要在 Release 附上对应源码包，或确保可长期取得 |
| 换成不含 Chromaprint 的自建 LGPL 版 | 与 Mac 做法一致，FusionKit 没有用到 Chromaprint。需要在 Windows 上构建并重新验证转写、转换和剪辑 |

任一方案都需要同时提供 FFmpeg 8.1.2 源码包和签名，现有 `FFmpeg-8.1.2-source-offer.json` 已有此要求。
