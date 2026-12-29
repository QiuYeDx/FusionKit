import path from 'node:path';

export const BUNDLED_FFMPEG = path.resolve(process.platform === 'darwin'
  ? 'build/media-tools-resources/media-tools/ffmpeg'
  : 'build/subtitle-studio-resources/transcription/win-x64/media/ffmpeg.exe');
export const BUNDLED_FFPROBE = path.join(path.dirname(BUNDLED_FFMPEG), process.platform === 'darwin' ? 'ffprobe' : 'ffprobe.exe');
