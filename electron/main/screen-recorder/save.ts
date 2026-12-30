import { constants } from 'node:fs';
import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ScreenErrorCode } from '../../../src/screen-recorder/contract';
import { FinalizeError, publishWithoutOverwrite, type FfmpegRunner } from '../audio-recorder/finalize';
import { recordingIdentity } from '../audio-recorder/ownership';
import { MediaRuntimeError } from '../media-converter/engine/runtime';
import { ScreenRecorderError } from './errors';
import type { ScreenJournal } from './store';

/**
 * Turns the captured file into the published one. The capture is written in fragments, which survive a crash but
 * leave the length and the index out; ffmpeg copies the picture as it is into a plain MP4 with both. The file
 * appears in the output folder under a name of its own only when it is complete.
 */
export interface Saved { filePath: string; sizeBytes: number; identity?: string; warning: ScreenErrorCode | null;
  /** What the file itself says; null when it could not be read. */
  durationMs: number | null }

export function saveArgs(source: string, journal: Pick<ScreenJournal, 'container' | 'audio'>, target: string): string[] {
  const sound = journal.container === 'mp4' && journal.audio === 'opus' ? ['-c:a', 'aac', '-b:a', '192k'] : ['-c:a', 'copy'];
  return ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', 'file:' + source,
    '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-c:v', 'copy', ...sound,
    ...(journal.container === 'mp4' ? ['-movflags', '+faststart', '-f', 'mp4'] : ['-f', 'webm']), 'file:' + target];
}

const codeOf = (error: unknown): ScreenErrorCode => {
  if (error instanceof ScreenRecorderError) return error.code;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'disk_space_low';
  return ['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'EROFS', 'EISDIR'].includes(code ?? '') ? 'output_dir_unwritable' : 'save_failed';
};

/** The length of the whole file, and of its picture alone. */
async function lengthOf(runtime: FfmpegRunner, file: string, signal: AbortSignal): Promise<{ file: number | null; picture: number | null }> {
  try {
    const { stdout } = await runtime.run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration:stream=codec_type,duration', '-of', 'json', 'file:' + file],
      { timeoutMs: 30_000, stdoutMaxBytes: 64 * 1024, stderrMaxBytes: 64 * 1024, signal });
    const { format, streams } = JSON.parse(stdout.toString('utf8')) as { format?: { duration?: string }; streams?: { codec_type?: string; duration?: string }[] };
    const milliseconds = (value: string | undefined) => { const seconds = Number.parseFloat(value ?? ''); return seconds > 0 ? Math.round(seconds * 1000) : null; };
    return { file: milliseconds(format?.duration), picture: milliseconds(streams?.find(stream => stream.codec_type === 'video')?.duration) };
  } catch { return { file: null, picture: null }; }
}

/** A small JPEG from early in the file, past a first picture that may still be fading in. */
export async function makePoster(runtime: FfmpegRunner, file: string, durationMs: number, target: string, signal: AbortSignal): Promise<void> {
  const at = Math.min(1, durationMs / 2000).toFixed(2);
  const { status, exitCode } = await runtime.run('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-protocol_whitelist', 'file', '-ss', at, '-i', 'file:' + file,
    '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=w=240:h=150:force_original_aspect_ratio=decrease:force_divisible_by=2', '-c:v', 'mjpeg', '-q:v', '5', '-f', 'image2', '-update', '1', 'file:' + target],
  { timeoutMs: 30_000, stdoutMaxBytes: 64 * 1024, stderrMaxBytes: 64 * 1024, signal });
  if (status !== 'closed' || exitCode !== 0) throw new Error('No picture could be taken from the file.');
}

export async function saveRecording(runtime: FfmpegRunner, source: string, journal: ScreenJournal, freeBytes: (directory: string) => Promise<number>, signal: AbortSignal): Promise<Saved> {
  const partial = path.join(journal.outputDirectory, `.fusionkit-screen-${journal.id}.partial`);
  try {
    const captured = await stat(source).catch(() => null);
    if (!captured?.size) throw new ScreenRecorderError('empty_recording', 'Nothing was captured.');
    await mkdir(journal.outputDirectory, { recursive: true });
    if (await freeBytes(journal.outputDirectory).catch(() => Infinity) < captured.size + 16 * 1024 ** 2) throw new ScreenRecorderError('disk_space_low', 'No room for the file.');
    let warning: ScreenErrorCode | null = null;
    try {
      const result = await runtime.run('ffmpeg', saveArgs(source, journal, partial),
        { timeoutMs: Math.max(300_000, journal.durationMs), stdoutMaxBytes: 64 * 1024, stderrMaxBytes: 1024 * 1024, signal });
      if (result.aborted) throw new ScreenRecorderError('busy', 'Saving was cancelled.');
      if (result.status !== 'closed' || result.exitCode !== 0 || result.timedOut) throw new ScreenRecorderError('save_failed', 'ffmpeg failed.');
      const written = await stat(partial).catch(() => null);
      // The picture is copied, so a file that lost most of it was cut short.
      if (!written || written.size < captured.size * 0.5) throw new ScreenRecorderError('save_failed', 'The file is incomplete.');
    } catch (error) {
      if (!(error instanceof MediaRuntimeError)) throw error;
      // Without ffmpeg the capture itself still plays; only jumping around in it is slower.
      await rm(partial, { force: true });
      await copyFile(source, partial, constants.COPYFILE_EXCL);
      warning = 'runtime_unavailable';
    }
    signal.throwIfAborted();
    const filePath = await publishWithoutOverwrite(partial, journal.outputDirectory, journal.baseName, journal.container, signal);
    const length = warning ? null : await lengthOf(runtime, filePath, signal);
    // The sound went on without the picture: never let that pass in silence.
    if (length?.file && length.picture && length.file - length.picture > Math.max(1500, length.file * 0.02)) warning = 'picture_incomplete';
    return { filePath, sizeBytes: (await stat(filePath)).size, identity: await recordingIdentity(filePath).catch(() => undefined), warning, durationMs: length?.file ?? null };
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    if (signal.aborted) throw new ScreenRecorderError('busy', 'Saving was cancelled.', { cause: error });
    if (error instanceof FinalizeError) throw new ScreenRecorderError('save_failed', error.message, { cause: error });
    throw new ScreenRecorderError(codeOf(error), 'The recording could not be saved.', { cause: error });
  }
}
