import { recordingIdentity } from './ownership';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { RecorderErrorCode, RecordingFormat } from '../../../src/audio-recorder/contract';
import { numberedName } from '../media-converter/engine/output';
import { WAV_HEADER_BYTES } from './wav';
import { MediaRuntimeError, type MediaRunLimits, type MediaRunResult, type MediaTool } from '../media-converter/engine/runtime';

/**
 * Turns a finished spool into the published recording (design D-3, D-5): a WAV is copied, every
 * other format is encoded from the spool by the bundled ffmpeg, both into a hidden `.partial` in the
 * output folder, which is then published under a name that does not exist yet (never overwriting,
 * numbering on a clash). A failure removes the partial; the spool is the caller's to keep.
 */

export class FinalizeError extends Error {
  constructor(readonly code: RecorderErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'FinalizeError';
  }
}

/** The part of `MediaRuntime` the encoder needs; tests substitute it. */
export interface FfmpegRunner {
  run(tool: MediaTool, args: readonly string[], limits: MediaRunLimits): Promise<MediaRunResult>;
}

export interface FinalizeJob {
  id: string;
  spoolPath: string;
  format: RecordingFormat;
  bitrateKbps: number;
  durationMs: number;
  channels?: number;
  outputDirectory: string;
  /** The file name without extension. */
  baseName: string;
  signal?: AbortSignal;
  verifyMix?: boolean;
  publish?: (partial: string) => Promise<string>;
}

export interface FinalizeResult {
  identity?: string;
  filePath: string;
  sizeBytes: number;
}

const EXTENSIONS: Record<RecordingFormat, string> = { mp3: 'mp3', flac: 'flac', wav: 'wav', m4a: 'm4a', opus: 'opus' };
export const recordingExtension = (format: RecordingFormat): string => EXTENSIONS[format];

/** Encoder arguments per format; `-f` is explicit because the partial's extension says nothing. */
export function encoderArgs(format: Exclude<RecordingFormat, 'wav'>, bitrateKbps: number): string[] {
  switch (format) {
    case 'mp3': return ['-c:a', 'libmp3lame', '-b:a', `${bitrateKbps}k`, '-f', 'mp3'];
    case 'flac': return ['-c:a', 'flac', '-compression_level', '5', '-f', 'flac'];
    case 'm4a': return ['-c:a', 'aac', '-b:a', `${bitrateKbps}k`, '-movflags', '+faststart', '-f', 'mp4'];
    case 'opus': return ['-c:a', 'libopus', '-b:a', `${bitrateKbps}k`, '-application', 'audio', '-f', 'ogg'];
  }
}

export const partialFileName = (id: string): string => `.fusionkit-recording-${id}.partial`;

const errnoOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;

function mapFilesystemError(error: unknown, fallback: RecorderErrorCode): FinalizeError {
  if (error instanceof FinalizeError) return error;
  const code = errnoOf(error);
  if (code === 'ENOSPC' || code === 'EDQUOT') return new FinalizeError('disk_space_low', 'The disk is full.', { cause: error });
  if (code === 'EACCES' || code === 'EPERM' || code === 'ENOENT' || code === 'ENOTDIR' || code === 'EROFS' || code === 'EISDIR') {
    return new FinalizeError('output_dir_unwritable', 'The output folder cannot be written.', { cause: error });
  }
  return new FinalizeError(fallback, 'The recording could not be saved.', { cause: error });
}

/**
 * Publishes `partial` as `<baseName>.<ext>` in `directory` under the first free name. A hard link
 * is the no-clobber primitive; a volume without hard links (exFAT) falls back to an exclusive copy.
 */
export async function publishWithoutOverwrite(partial: string, directory: string, baseName: string, extension: string): Promise<string> {
  for (let index = 0; index < 1_000; index++) {
    const target = path.join(directory, numberedName(baseName, extension, index));
    try {
      await link(partial, target);
    } catch (error) {
      const code = errnoOf(error);
      if (code === 'EEXIST') continue;
      if (code === 'EPERM' || code === 'ENOSYS' || code === 'EINVAL' || code === 'ENOTSUP' || code === 'EXDEV') {
        try { await copyFile(partial, target, constants.COPYFILE_EXCL); }
        catch (copyError) {
          if (errnoOf(copyError) === 'EEXIST') continue;
          await rm(target, { force: true }).catch(() => undefined);
          throw copyError;
        }
      } else {
        throw error;
      }
    }
    await unlink(partial).catch(() => undefined);
    return target;
  }
  throw new FinalizeError('publish_failed', 'No free file name was found.');
}

export class RecordingFinalizer {
  readonly #runtime: FfmpegRunner;
  readonly #systemEncoder: ((job: FinalizeJob, partial: string) => Promise<void>) | null;

  /** `systemEncoder` replaces ffmpeg where the bundled one cannot encode (macOS, `mac-encoder.ts`). */
  constructor(runtime: FfmpegRunner, systemEncoder: ((job: FinalizeJob, partial: string) => Promise<void>) | null = null) {
    this.#runtime = runtime;
    this.#systemEncoder = systemEncoder;
  }

  async run(job: FinalizeJob): Promise<FinalizeResult> {
    const partial = path.join(job.outputDirectory, partialFileName(job.id));
    try {
      await mkdir(job.outputDirectory, { recursive: true });
      const spool = await stat(job.spoolPath).catch(() => null);
      if (!spool?.isFile() || spool.size <= WAV_HEADER_BYTES) throw new FinalizeError('encode_failed', 'The recording has no audio.');
      if (job.signal?.aborted) throw new FinalizeError('busy', 'The save was cancelled.');
      if (job.format === 'wav') await copyFile(job.spoolPath, partial, constants.COPYFILE_EXCL).catch(async error => {
        // A partial left by an earlier attempt of this same recording is ours to replace.
        if (errnoOf(error) !== 'EEXIST') throw error;
        await rm(partial, { force: true });
        await copyFile(job.spoolPath, partial, constants.COPYFILE_EXCL);
      });
      else if (this.#systemEncoder) await this.#systemEncoder(job, partial);
      else await this.#encode(job, partial, spool.size);
      const written = await lstat(partial).catch(() => null);
      if (!written?.isFile() || written.size === 0) throw new FinalizeError('encode_failed', 'The output is empty.');
      if (job.verifyMix) {
        if (job.format === 'wav') {
          if (written.size !== spool.size) throw new FinalizeError('encode_failed', 'Incomplete PCM mix.');
        } else {
          const verify = await this.#runtime.run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mp3,mov,flac,ogg',
            '-select_streams', 'a:0', '-show_entries', 'stream=channels:format=duration', '-of', 'json', 'file:' + partial],
            { timeoutMs: 30000, stdoutMaxBytes: 65536, stderrMaxBytes: 65536, signal: job.signal });
          if (verify.status !== 'closed' || verify.exitCode !== 0 || verify.aborted || verify.timedOut || verify.outputExceeded)
            throw new FinalizeError('encode_failed', 'Unreadable mix.');
          const info = JSON.parse(verify.stdout.toString('utf8'));
          const duration = Number(info.format?.duration) * 1000;
          if (info.streams?.[0]?.channels !== 2 || !Number.isFinite(duration) || Math.abs(duration - job.durationMs) > 150)
            throw new FinalizeError('encode_failed', 'Unexpected mix format or duration.');
        }
        if (job.signal?.aborted) throw new FinalizeError('busy', 'The save was cancelled.');
      }
      const target = job.publish ? await job.publish(partial) : await publishWithoutOverwrite(partial, job.outputDirectory, job.baseName, recordingExtension(job.format));
      const published = await stat(target);
      return { filePath: target, sizeBytes: published.size, identity: await recordingIdentity(target).catch(() => undefined) };
    } catch (error) {
      await rm(partial, { force: true }).catch(() => undefined);
      throw mapFilesystemError(error, job.format === 'wav' ? 'publish_failed' : 'encode_failed');
    }
  }

  async #encode(job: FinalizeJob, partial: string, spoolBytes: number): Promise<void> {
    if (job.format === 'wav') return;
    // The output cannot sensibly exceed the PCM it came from; the cap keeps a runaway encoder bounded (FK-PIT-0042).
    const cap = spoolBytes * 2 + 1024 * 1024;
    const args = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-i', job.spoolPath, '-vn', '-map_metadata', '-1',
      ...encoderArgs(job.format, job.bitrateKbps), '-fs', String(cap), partial];
    let result: MediaRunResult;
    try {
      result = await this.#runtime.run('ffmpeg', args, { timeoutMs: Math.max(120_000, job.durationMs + 60_000), stdoutMaxBytes: 64 * 1024, stderrMaxBytes: 256 * 1024, signal: job.signal });
    } catch (error) {
      if (error instanceof MediaRuntimeError) throw new FinalizeError('runtime_unavailable', 'The encoder is not available.', { cause: error });
      throw error;
    }
    if (result.aborted) throw new FinalizeError('busy', 'The save was cancelled.');
    if (result.status !== 'closed' || result.exitCode !== 0 || result.timedOut || result.outputExceeded) {
      throw new FinalizeError('encode_failed', 'The encoder failed.');
    }
  }
}
