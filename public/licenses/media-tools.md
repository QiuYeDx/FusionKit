# Media components: licences and sources

FusionKit runs FFmpeg as a separate program (`ffmpeg`, `ffprobe`) for transcription, listening, conversion, recording and
editing. It is not linked into FusionKit. This page is an engineering record, not legal advice.

FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.

## macOS (Apple silicon)

Built by this repository with `scripts/media-tools/build-macos-arm64.mjs`, without GPL or nonfree parts. The complete configuration is in
`media-tools/manifest.json` inside the app, and the licence texts are in `media-tools/licenses`. FFmpeg as built is under LGPL-2.1-or-later.
The transcription runtime uses a second, smaller FFmpeg 8.1.2 build without external libraries, also under LGPL-2.1-or-later.

| Component | Version | Licence | Source |
| --- | --- | --- | --- |
| FFmpeg | 8.1.2 | LGPL-2.1-or-later | <https://ffmpeg.org/releases/ffmpeg-8.1.2.tar.xz> |
| SVT-AV1 | 4.3.0 | BSD-3-Clause-Clear | <https://gitlab.com/AOMediaCodec/SVT-AV1/-/archive/v4.3.0/SVT-AV1-v4.3.0.tar.gz> |
| dav1d | 1.5.5 | BSD-2-Clause | <https://downloads.videolan.org/pub/videolan/dav1d/1.5.5/dav1d-1.5.5.tar.xz> |
| Opus | 1.5.2 | BSD-3-Clause | <https://downloads.xiph.org/releases/opus/opus-1.5.2.tar.gz> |
| LAME | 3.100 | LGPL-2.0-or-later | <https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz> |
| zimg | 3.0.6 | WTFPL | <https://github.com/sekrit-twc/zimg/archive/refs/tags/release-3.0.6.tar.gz> |
| soxr | 0.1.3 | LGPL-2.1-or-later | <https://downloads.sourceforge.net/project/soxr/soxr-0.1.3-Source.tar.xz> |

## Windows (x64)

An unmodified binary from BtbN/FFmpeg-Builds, release `autobuild-2026-06-30-13-34`, `ffmpeg-n8.1.2-21-gce3c09c101-win64-lgpl-8.1.zip`.

- FFmpeg source: <https://github.com/FFmpeg/FFmpeg/tree/ce3c09c101c83add623774d414a9f9498caf5c25>
- Build recipe with all patches and options: <https://github.com/BtbN/FFmpeg-Builds/tree/7a83528ea3431e9eca982a712bc3a7cd0789d5d0>

The original archive name and the transcription runtime receipts describe the provider's LGPL configuration.
The [build recipe](https://github.com/BtbN/FFmpeg-Builds/blob/7a83528ea3431e9eca982a712bc3a7cd0789d5d0/scripts.d/50-chromaprint.sh)
links Chromaprint against [FFTW](https://www.fftw.org/faq/section1.html), licensed under GPL-2.0-or-later.
Both Windows executables contain FFTW 3.3.11 identifiers. We treat these builds of `ffmpeg.exe` and `ffprobe.exe`
as **GPL-3.0-or-later** for distribution review. See [media-tools-licenses.txt](media-tools-licenses.txt)
for the licence texts. The Windows build uses the FFmpeg commit above, 21 commits after the 8.1.2 tag.

The table is taken from that recipe for the `win64-lgpl` variant. It also names build-time parts and libraries used only by other
libraries. The licence texts, copied from these revisions, are in [media-tools-licenses.txt](media-tools-licenses.txt).

| Component | Licence | Source | Revision |
| --- | --- | --- | --- |
| AMF | MIT | <https://github.com/GPUOpen-LibrariesAndSDKs/AMF> | `eadd00804d5f7e5cd8c85d540073198312870776` |
| aom | BSD-2-Clause, AOM Patent License 1.0 | <https://aomedia.googlesource.com/aom> | `129a2ed2cbb3a4ecbad067b52d78df1cef93fc74` |
| aribb24 | LGPL-3.0 | <https://github.com/nkoriyama/aribb24> | `5e9be272f96e00f15a2f3c5f8ba7e124862aec38` |
| brotli | MIT | <https://github.com/google/brotli> | `6312ee24cebbe329cee30fe12087469e3014442b` |
| chromaprint | MIT, with LGPL-2.1 parts | <https://github.com/acoustid/chromaprint> | `6b13ce3a81ae931e7477c4856a86bece99157cd8` |
| dav1d | BSD-2-Clause | <https://code.videolan.org/videolan/dav1d> | `1718ff9aded99f0a89f5c7940d6afb8948301e33` |
| fftw3 | GPL-2.0-or-later | <https://github.com/FFTW/fftw3> | `5d0f4db2fc157867b7dc972b40418f171d77a6bc` |
| fontconfig | MIT-style | <https://gitlab.freedesktop.org/fontconfig/fontconfig> | `2c6cf188fb66092edc96b2f84528c5de7514f82a` |
| freetype | FTL OR GPL-2.0-only | <https://gitlab.freedesktop.org/freetype/freetype> | `7e0e56f84fd53cf38378d33c8fc8f92d12ab9ac6` |
| fribidi | LGPL-2.1-or-later | <https://github.com/fribidi/fribidi> | `5c85a174650ab8ef106ce85f13bcf2950d3fc65f` |
| game-music-emu | LGPL-2.1-or-later | <https://github.com/libgme/game-music-emu> | `dd3182a8bdae3ff761438632aace418fbcaed439` |
| gmplib | LGPL-3.0-or-later OR GPL-2.0-or-later | <https://github.com/BtbN/gmplib> | `9994908f090c694f8a152d660dc6852e0c48557a` |
| gnulib | LGPL-2.1-or-later (parts used by libiconv) | <https://git.savannah.gnu.org/git/gnulib> | `3104b047495f948f2e16f85bbfc2f82b9e3f4b7b` |
| harfbuzz | MIT-Modern-Variant | <https://github.com/harfbuzz/harfbuzz> | `22ea52f42fa4fc168be91ef4e56aee3affda6e28` |
| kvazaar | BSD-3-Clause | <https://github.com/ultravideo/kvazaar> | `d6815293f34a094e26ba6c50b8644660ddc13e09` |
| lame | LGPL-2.0-or-later | <https://svn.code.sf.net/p/lame/svn/trunk/lame> | `6531` |
| LCEVCdec | BSD-3-Clause-Clear | <https://github.com/v-novaltd/LCEVCdec> | `b033a6d1f68a80ac1d972f34cf1740000b544571` |
| libaribcaption | MIT | <https://github.com/xqq/libaribcaption> | `f9d8c50fe5e51c98d101f69d74591295cb568036` |
| libass | ISC | <https://github.com/libass/libass> | `c425f6d7ec9ca7e5dfa3f8bbed29a6ddbf39a596` |
| libbluray | LGPL-2.1-or-later | <https://code.videolan.org/videolan/libbluray> | `4dfb9b0123b006ce5d66592dc8058f61e5c0cdc8` |
| libiconv | LGPL-2.1-or-later | <https://git.savannah.gnu.org/git/libiconv> | `9d19c66d0a1768cffcf497b2db70bf4018b578d7` |
| libjxl | BSD-3-Clause | <https://github.com/libjxl/libjxl> | `af2970e27fc61fd0b3ca7af3c7de32236a9e4fdf` |
| libplacebo | LGPL-2.1-or-later | <https://code.videolan.org/videolan/libplacebo> | `464d6eab8900c87a539943d0cd8575fffe566f72` |
| libpng | libpng-2.0 | <https://github.com/glennrp/libpng> | `92c853c34e41570504baa48b8a8169e53b188324` |
| librist | BSD-2-Clause | <https://code.videolan.org/rist/librist> | `88467c0e4e3c9498e9a86d0df6da115848482c96` |
| libsamplerate | BSD-2-Clause | <https://github.com/libsndfile/libsamplerate> | `2ccde9568cca73c7b32c97fefca2e418c16ae5e3` |
| libssh | LGPL-2.1 | <https://gitlab.com/libssh/libssh-mirror> | `d94a96bf23a982e6047cf5c128804b014e1f92eb` |
| libudfread | LGPL-2.1-or-later | <https://code.videolan.org/videolan/libudfread> | `139a2194525f2745b98a98e4d8fa627d07440176` |
| libunibreak | Zlib | <https://github.com/adah1972/libunibreak> | `3ce4bfa3129ff3738046a44a6db533d2ce25af2b` |
| libvpl | MIT | <https://github.com/intel/libvpl> | `778a66d6c6537f08eabb91955dbbf1bce3812894` |
| libvpx | BSD-3-Clause | <https://chromium.googlesource.com/webm/libvpx> | `1963b530e4b09d1edf1339d3ad26a3aa5a5a7ac6` |
| libwebp | BSD-3-Clause | <https://chromium.googlesource.com/webm/libwebp> | `6178b1db7e5564da10c1ad41ea3a52706fd9dcd1` |
| libxml2 | MIT | <https://github.com/GNOME/libxml2> | `c71154dad39f65ead334bd9aec4092392b1c63a7` |
| libzmq | MPL-2.0 | <https://github.com/zeromq/libzmq> | `b946c18f676760387276cd095bbdd8c0e18c09bf` |
| lilv | ISC | <https://github.com/lv2/lilv> | `5318c9e495c5404d7f0a623aeba2a8f617a26a9d` |
| Little-CMS | MIT | <https://github.com/mm2/Little-CMS> | `19e786a7feb79ea9387a1afe7cb11e72ee644d36` |
| lv2 | ISC | <https://github.com/lv2/lv2> | `3c57dae600a5ad8d05acd53ee3490f7d91cb7be6` |
| mbedtls | Apache-2.0 OR GPL-2.0-or-later | <https://github.com/ARMmbed/mbedtls> | `v4.1.0` |
| mingw-std-threads | BSD-2-Clause | <https://github.com/meganz/mingw-std-threads> | `c931bac289dd431f1dd30fc4a5d1a7be36668073` |
| mingw-w64 | ZPL-2.1, MIT and others (runtime) | <https://git.code.sf.net/p/mingw-w64/mingw-w64> | `734e01d475c1caec5019d8b8eecd528524ff962a` |
| nv-codec-headers | MIT | <https://github.com/FFmpeg/nv-codec-headers> | `1b5a81ada8874efb2af0534ffe74049c557e212d` |
| nv-codec-headers | MIT | <https://github.com/FFmpeg/nv-codec-headers> | `33a9ede8d9914299d9262539c576a15bd0a19621` |
| nv-codec-headers | MIT | <https://github.com/FFmpeg/nv-codec-headers> | `afae1834257b919848c5deb21a17c7355616b1ee` |
| ogg | BSD-3-Clause | <https://github.com/xiph/ogg> | `06a5e0262cdc28aa4ae6797627a783b5010440f0` |
| openal-soft | LGPL-2.0-or-later | <https://github.com/kcat/openal-soft> | `83ea7236c6f23fc98e2b62eb9c5b3abfd4b2be86` |
| openapv | BSD-3-Clause | <https://github.com/AcademySoftwareFoundation/openapv> | `dd4f9d5dc0fc522abd2c8dcab8bdfe9a832d6baf` |
| OpenCL-Headers | Apache-2.0 | <https://github.com/KhronosGroup/OpenCL-Headers> | `6fe718c31a45fe25151362a72ef041c3a1047cbd` |
| OpenCL-ICD-Loader | Apache-2.0 | <https://github.com/KhronosGroup/OpenCL-ICD-Loader> | `b7bd2803acc779c03d96588e9ca9e9568a18698a` |
| opencore-amr | Apache-2.0 | <https://git.code.sf.net/p/opencore-amr/code> | `7dba8c32238418ce0b316a852b2224df586ca896` |
| openh264 | BSD-2-Clause | <https://github.com/cisco/openh264> | `e3f5b10438e2bacc155cf54578222bd4236c9f06` |
| openjpeg | BSD-2-Clause | <https://github.com/uclouvain/openjpeg> | `21b70b0d62807e270994f94302e323da4f0d776b` |
| openmpt | BSD-3-Clause | <https://github.com/OpenMPT/openmpt> | `0877aa7537e831e546770db5317f7748544c7d7e` |
| openssl | Apache-2.0 | <https://github.com/openssl/openssl> | `openssl-3.6.3` |
| opus | BSD-3-Clause | <https://github.com/xiph/opus> | `f8f99516092f4311a9b0784f190ff982df8eb2e6` |
| rav1e | BSD-2-Clause, AOM Patent License 1.0 | <https://github.com/xiph/rav1e> | `564ae3b0007ae2b06893fd7166bf88c5a84c5b63` |
| SDL | Zlib | <https://github.com/libsdl-org/SDL> | `1df9ae4338c43ad9dce4b27a77f807aa8d2b073b` |
| serd | ISC | <https://github.com/drobilla/serd> | `0317806d56f9288294183b41074a6fd50a924f5a` |
| shaderc | Apache-2.0 | <https://github.com/google/shaderc> | `b16fb67935326f7ea1ead8bd2b131608b4148230` |
| snappy | BSD-3-Clause | <https://github.com/google/snappy> | `27ab5f7f518430a021239bc26a5b2fd64affbc7b` |
| sord | ISC | <https://github.com/drobilla/sord> | `c9b049b3ac758cafe354cdf019422febd99abe45` |
| soxr | LGPL-2.1-or-later | <https://git.code.sf.net/p/soxr/code> | `945b592b70470e29f917f4de89b4281fbbd540c0` |
| SPIRV-Cross | Apache-2.0 | <https://github.com/KhronosGroup/SPIRV-Cross> | `38681a30e09679191cc3957719eeee76024f6daf` |
| SPIRV-Headers | MIT-style | <https://github.com/KhronosGroup/SPIRV-Headers> | `8c5559c134abcf432ec59db842404087b9906c1a` |
| sratom | ISC | <https://github.com/lv2/sratom> | `9e8ee84eed502e6030ce8bb49694fd28542b08fc` |
| srt | MPL-2.0 | <https://github.com/Haivision/srt> | `2e2ab20ee0f2eb43cf0fe974695aafec9767654f` |
| SVT-AV1 | BSD-3-Clause-Clear, AOM Patent License 1.0 | <https://gitlab.com/AOMediaCodec/SVT-AV1> | `f4872c656727e9da5aac12b733a203e1f468cbad` |
| theora | BSD-3-Clause | <https://github.com/xiph/theora> | `28fd5ec77f0ad0e07a371cef1047828116f6bd8a` |
| twolame | LGPL-2.1-or-later | <https://github.com/njh/twolame> | `6fced852d4d5cfad58cf9dbe3ea619b08e87d398` |
| uavs3d | BSD-3-Clause | <https://github.com/uavs3/uavs3d> | `0e20d2c291853f196c68922a264bcd8471d75b68` |
| vmaf | BSD-2-Clause-Patent | <https://github.com/Netflix/vmaf> | `32780bd9b635532f3dd63a7eb202b8cc54574fc6` |
| vorbis | BSD-3-Clause | <https://github.com/xiph/vorbis> | `1c5f57a2c42ddac91e5c5bb70eb4c56099d442a9` |
| Vulkan-Headers | Apache-2.0 OR MIT | <https://github.com/KhronosGroup/Vulkan-Headers> | `v1.4.352` |
| Vulkan-Shim-Loader | MIT | <https://github.com/BtbN/Vulkan-Shim-Loader> | `65b3936528cd92eb4ea3de485d03f858a3850484` |
| vvenc | BSD-3-Clause-Clear | <https://github.com/fraunhoferhhi/vvenc> | `182ad990a15c5300702202f184b332b7d146a841` |
| xz | 0BSD (liblzma) | <https://github.com/tukaani-project/xz> | `ebb0e6789cefe3be71756881aa8f2009fda9938c` |
| zimg | WTFPL | <https://github.com/sekrit-twc/zimg> | `fa52dee9ebd2d5bedb5a4068f72a4311ae88a419` |
| zix | ISC | <https://github.com/drobilla/zix> | `a4fab097251f8b8218d3838b40cce5ef39e56aaf` |
| zlib | Zlib | <https://github.com/madler/zlib> | `f9dd6009be3ed32415edf1e89d1bc38380ecb95d` |
| zvbi | LGPL-2.0-or-later, see its COPYING | <https://github.com/zapping-vbi/zvbi> | `41477c97c8edf7a01f1594b2a95b94f0117eed21` |

## Codec patents

A software licence does not grant patent rights for the formats themselves. H.264, HEVC, AAC and others may be covered by patents in
some countries.

- **OpenH264** (Windows, H.264 without a hardware encoder, and exact cuts in the video trimmer) is compiled from source by the provider. Cisco's patent
  arrangement covers only the binaries that Cisco distributes itself, so it does not apply here.
- **Kvazaar** (Windows, HEVC without a hardware encoder) comes with no patent licence for HEVC.
- **SVT-AV1, libaom, rav1e** come with the Alliance for Open Media Patent License 1.0.
- Hardware encoders (NVENC, Quick Sync, AMF, VideoToolbox) belong to the device or the operating system.
