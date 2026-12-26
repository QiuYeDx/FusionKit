# 媒体组件许可核对（Q-04 / QA-005）

2026-12-21 建立，2026-12-27 补充 Windows 核对。对应 [spec.json](../../spec.json) 的 Q-04。已选方案 A 是保留 CPU 编码兜底、补充许可和源码说明。Windows 程序的分发方式仍待决定。本文记录工程证据，不构成法律意见。

## 已完成

- [media-tools.md](../../../../../public/licenses/media-tools.md) 列出 Windows 和 Mac 随附 FFmpeg 的外部库、许可、源码地址、固定版本，以及 OpenH264 与 Kvazaar 的专利情况。
- [media-tools-licenses.txt](../../../../../public/licenses/media-tools-licenses.txt) 是 Windows 各库的许可原文，按固定版本逐个取得。两份文件随应用打包。
- Windows 清单来自 BtbN 配方 `7a83528e` 的 `win64-lgpl` 变体。表中 79 行的版本号均可在该配方中找到，77 个不同名称都有对应的许可文本标题。表里包括构建工具及备选版本，例如三个 `nv-codec-headers` 版本。不能据此认定所有库都链接进了每个程序。

## 发现：Windows 的“LGPL 版”含有 GPL 代码

[Chromaprint 构建配方](https://github.com/BtbN/FFmpeg-Builds/blob/7a83528ea3431e9eca982a712bc3a7cd0789d5d0/scripts.d/50-chromaprint.sh) 用 `-DFFT_LIB=fftw3` 构建 Chromaprint，并把 `-lfftw3` 写入静态链接参数。[FFTW 构建配方](https://github.com/BtbN/FFmpeg-Builds/blob/7a83528ea3431e9eca982a712bc3a7cd0789d5d0/scripts.d/25-fftw3.sh) 启用静态库。[FFTW 官方许可说明](https://www.fftw.org/faq/section1.html)和 [Chromaprint 的 FFT 依赖说明](https://github.com/acoustid/chromaprint#dependencies)解释了 GPL 依赖的影响。

### Windows x64 实物

经典转写和字幕工作台各带一份相同的程序。两者的版本信息均为 `n8.1.2-21-gce3c09c101-20260630`，配置启用了 `--enable-chromaprint`。四个文件均找到 `fftw-3.3.11`、`fftw_wisdom` 和 `fftw_codelet_n1_2`。下表记录文件内的十进制字节偏移，供复核。两份运行时清单验证通过。

| 程序 | SHA-256 | FFTW 版本 | wisdom | codelet |
| --- | --- | ---: | ---: | ---: |
| ffmpeg.exe | `c623359f35e7db4820694b77d0f032f075e783a9c7207b81d908c28f148e8a68` | 101841473 | 101841485 | 101844352 |
| ffprobe.exe | `35a823fb08470f6a1e91149e6c305ffbc5ee76c9901444c850f302ecee146a37` | 101643201 | 101643213 | 101646080 |

从仓库根目录运行[只读核对脚本](../../../../../scripts/media-tools/audit-windows.mjs)，可选传入打包后的资源目录。脚本不会启动媒体程序。退出码 0 表示当前已知证据相符，`distribution` 仍为 `requires_review`。对于新构建，缺少这些字符串也不能证明没有链接 FFTW。

```powershell
node scripts/media-tools/audit-windows.mjs
node scripts/media-tools/audit-windows.mjs --resources release/0.6.0/win-unpacked/resources
```

### 源码和签名

- 已在本地忽略目录 `build/media-tools-sources/0.6.0/` 保存 FFmpeg 8.1.2 官方源码、分离签名和公钥。三项字节数与 SHA-256 均符合[签名核对脚本](../../../../../scripts/local-subtitle/runtime/ffmpeg-source-release.mjs)的固定值，Git for Windows 的 GPGV 确认签名指纹为 `FCF986EA15E6E293A5644F10B4322F04D67658D8`。
- Windows 实际使用 [FFmpeg ce3c09c1](https://github.com/FFmpeg/FFmpeg/tree/ce3c09c101c83add623774d414a9f9498caf5c25)，比 8.1.2 标签多 21 个提交。另已缓存这个提交、[BtbN 配方](https://github.com/BtbN/FFmpeg-Builds/tree/7a83528ea3431e9eca982a712bc3a7cd0789d5d0)、Chromaprint `6b13ce3a` 和 FFTW `5d0f4db2` 的源码归档。已核对归档根目录及版本号。上述官方签名仅覆盖 8.1.2 发布包。
- 这批缓存用于核对。上游版本表、四份 GitHub 归档和官方 8.1.2 源码包尚不能构成整个 Windows 构建的对应源码交付。缓存不随仓库或安装包分发。
- `resources/**/licenses/THIRD_PARTY_NOTICES.local-subtitle.md` 和来源记录保留了上游 LGPL 标记及 FFmpeg 自身的开关。原始凭据有固定摘要。公开分发前应使用户可见声明、实际构建和所选源码交付方式一致，并重新验证受影响的清单。

## 发布前需要决定

| 方案 | 影响 |
| --- | --- |
| 对现有两个程序按 GPL-3.0-or-later 评估分发 | 复核实际链接库和许可兼容性，收齐准确修订的源码、补丁与构建脚本，按 [GPL 第 6 节](https://spdx.org/licenses/GPL-3.0-or-later.html)核对同一下载处的源码获取方式和可用性 |
| 重新构建不含 Chromaprint 和 FFTW 的 Windows 版本 | 审查构建依赖、静态链接清单及许可。保留 CPU 编码器和 Windows 硬件加速能力，更新两套资源及其来源、摘要和声明，再验证转写、试听、转换、录音和剪辑 |

macOS 转写使用官方 8.1.2 源码。该构建的 [source offer](../../../../../resources/local-subtitle/licenses/FFmpeg-8.1.2-source-offer.json) 要求随发布提供源码、签名、许可和构建配方。Windows 仍需单独核对实际版本。

### 可选的 Windows 重构建方案

[候选补丁](../../../../../scripts/media-tools/btbn-win64-8.1.patch)仅用于 [BtbN 7a83528e](https://github.com/BtbN/FFmpeg-Builds/tree/7a83528ea3431e9eca982a712bc3a7cd0789d5d0) 的 `win64 lgpl 8.1` 组合。它把上游构建脚本中会随时间移动的 `release/8.1` 分支固定到当前 Windows 程序对应的提交，在生成构建图时跳过 FFTW 和 Chromaprint。上游 `ffbuild_unconfigure` 会传入 `--disable-chromaprint`。该变体本来就不启用依赖 FFTW 的 Rubber Band。

在支持 Docker Buildx 的隔离 Linux 构建环境中使用干净的上游副本。将 `PATCH` 指向上面补丁的绝对路径。在上游仓库根目录运行以下命令，保留上游许可证、补丁、实际镜像摘要、编译日志及生成的配置。

```bash
set -e
test "$(git rev-parse HEAD)" = 7a83528ea3431e9eca982a712bc3a7cd0789d5d0
git apply --check "$PATCH"
git apply "$PATCH"
./makeimage.sh win64 lgpl 8.1
./build.sh win64 lgpl 8.1
```

当前已在临时目录用固定配方核对补丁适用性，三个修改后的文件通过 `bash -n`。本机没有可用的 Docker CLI，尚未构建新二进制，也未修改 FusionKit 使用的运行时。固定源码提交不保证构建镜像、工具链及时间戳完全相同。

评估产物时，核对实际配置、静态链接命令、依赖及各库许可。与现版比较 Windows 解码器、滤镜和编码器清单，尤其检查硬件编码与 CPU 兜底。保留旧基线，完成新来源审计后再更新两套清单和核对脚本。需要在可运行回归的环境验证两个转写入口、原声试听、压缩、录音、音频剪辑和视频裁剪。
