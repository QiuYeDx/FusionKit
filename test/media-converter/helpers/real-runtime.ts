import type { PlannerCapabilities } from '../../../electron/main/media-converter/plan/types';
import { verifyMediaTools } from '../../../electron/main/media-converter/engine/media-tools';
import { verifyLocalSubtitleRuntimeBundle, type LocalSubtitleResourceEnvironment } from '../../../electron/main/subtitle-studio/transcription/native/resource-path';

/** Whether this checkout has the platform's real ffmpeg: the transcription runtime on Windows, the converter's own build on a Mac. */
export async function realFfmpegAvailable(environment: LocalSubtitleResourceEnvironment): Promise<boolean> {
  if (process.platform === 'win32') return verifyLocalSubtitleRuntimeBundle({ environment, scope: 'media' }).then(() => true, () => false);
  return process.platform === 'darwin' && verifyMediaTools(environment).then(() => true, () => false);
}

/** An H.264 encoder of that ffmpeg, to make fixtures with. */
export const FIXTURE_H264 = process.platform === 'darwin' ? 'h264_videotoolbox' : 'libopenh264';
/** The planner's table when only what every copy of that ffmpeg has may be used: the CPU encoders on Windows, the Mac's own on macOS. */
export const BASIC_ENCODERS: PlannerCapabilities['encoders'] = process.platform === 'darwin' ? {
  h264_videotoolbox: { variants: { '8bit': true } }, hevc_videotoolbox: { variants: { '10bit': true } },
  libopenh264: { variants: { '8bit': false } }, libkvazaar: { variants: { '8bit': false } },
} : {};
