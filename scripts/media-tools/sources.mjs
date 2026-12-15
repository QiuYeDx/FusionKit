/**
 * The pinned sources of the macOS media tools (ffmpeg and ffprobe for the media converter), each
 * from its project's own release page. A build refuses anything with another size or checksum.
 * ffmpeg's values are those of the transcription runtime, whose signature was verified there.
 */
export const MEDIA_TOOLS_VERSION = "8.1.2";
export const MEDIA_TOOLS_LICENSE = "LGPL-2.1-or-later";
/** Electron 41's own minimum. */
export const MEDIA_TOOLS_DEPLOYMENT_TARGET = "12.0";

const source = (value) => Object.freeze(value);
export const MEDIA_TOOLS_SOURCES = Object.freeze([
  source({
    name: "FFmpeg", version: "8.1.2", file: "ffmpeg-8.1.2.tar.xz", directory: "ffmpeg-8.1.2", license: "LGPL-2.1-or-later", licenseFile: "COPYING.LGPLv2.1",
    url: "https://ffmpeg.org/releases/ffmpeg-8.1.2.tar.xz", byteSize: 11_710_924, sha256: "464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c",
  }),
  source({
    name: "SVT-AV1", version: "4.3.0", file: "SVT-AV1-v4.3.0.tar.gz", directory: "SVT-AV1-v4.3.0", license: "BSD-3-Clause-Clear", licenseFile: "LICENSE.md", patentFile: "PATENTS.md",
    url: "https://gitlab.com/AOMediaCodec/SVT-AV1/-/archive/v4.3.0/SVT-AV1-v4.3.0.tar.gz", byteSize: 11_191_942, sha256: "95ce8fc2381ba707e65ac8b9b2e165915bfbe9cd4d2f7b0f58d64ce31bd98f6d",
  }),
  source({
    name: "dav1d", version: "1.5.5", file: "dav1d-1.5.5.tar.xz", directory: "dav1d-1.5.5", license: "BSD-2-Clause", licenseFile: "COPYING",
    url: "https://downloads.videolan.org/pub/videolan/dav1d/1.5.5/dav1d-1.5.5.tar.xz", byteSize: 1_051_484, sha256: "ca96b1d0ba3f01f55de7231d775892b64994ba061aaeeaaa4f662a390b3abf9e",
  }),
  source({
    name: "Opus", version: "1.5.2", file: "opus-1.5.2.tar.gz", directory: "opus-1.5.2", license: "BSD-3-Clause", licenseFile: "COPYING",
    url: "https://downloads.xiph.org/releases/opus/opus-1.5.2.tar.gz", byteSize: 7_839_412, sha256: "65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1",
  }),
  source({
    name: "LAME", version: "3.100", file: "lame-3.100.tar.gz", directory: "lame-3.100", license: "LGPL-2.0-or-later", licenseFile: "COPYING",
    url: "https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz", byteSize: 1_524_133, sha256: "ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e",
  }),
  source({
    name: "zimg", version: "3.0.6", file: "zimg-release-3.0.6.tar.gz", directory: "zimg-release-3.0.6", license: "WTFPL", licenseFile: "COPYING",
    url: "https://github.com/sekrit-twc/zimg/archive/refs/tags/release-3.0.6.tar.gz", byteSize: 326_725, sha256: "be89390f13a5c9b2388ce0f44a5e89364a20c1c57ce46d382b1fcc3967057577",
  }),
  source({
    name: "soxr", version: "0.1.3", file: "soxr-0.1.3-Source.tar.xz", directory: "soxr-0.1.3-Source", license: "LGPL-2.1-or-later", licenseFile: "COPYING.LGPL",
    url: "https://downloads.sourceforge.net/project/soxr/soxr-0.1.3-Source.tar.xz", byteSize: 94_384, sha256: "b111c15fdc8c029989330ff559184198c161100a59312f5dc19ddeb9b5a15889",
  }),
]);
