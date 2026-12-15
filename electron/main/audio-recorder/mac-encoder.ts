import { spawn } from 'node:child_process';
import type { FinalizeJob } from './finalize';
import { FinalizeError } from './finalize';

/**
 * Encoding on macOS. The bundled macOS ffmpeg only writes PCM, so M4A and FLAC come from the system's
 * own `afconvert`: part of every macOS, on the sealed system volume, and always called by its absolute
 * path (never looked up in PATH). It has no MP3 or Opus writer, which is why those are not offered there.
 */
export const AFCONVERT_PATH = '/usr/bin/afconvert';
/** The system's AAC encoder refuses more than this for one channel. */
const MAX_MONO_AAC_KBPS = 256;

export function afconvertArgs(job: Pick<FinalizeJob, 'format' | 'bitrateKbps' | 'channels' | 'spoolPath'>, target: string): string[] {
  if (job.format === 'flac') return ['-f', 'flac', '-d', 'flac', job.spoolPath, target];
  if (job.format === 'm4a') {
    const kbps = job.channels === 1 ? Math.min(job.bitrateKbps, MAX_MONO_AAC_KBPS) : job.bitrateKbps;
    // -s 0: constant bitrate, so the file is the size the chosen quality says; -q 127: the best converter quality.
    return ['-f', 'm4af', '-d', 'aac', '-b', String(kbps * 1000), '-s', '0', '-q', '127', job.spoolPath, target];
  }
  throw new FinalizeError('encode_failed', `macOS cannot write ${job.format}.`);
}

export function encodeWithAfconvert(job: FinalizeJob, target: string, executable: string = AFCONVERT_PATH): Promise<void> {
  const args = afconvertArgs(job, target);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe'], signal: job.signal, timeout: Math.max(120_000, job.durationMs + 60_000), killSignal: 'SIGKILL' });
    let stderr = '';
    child.stderr.on('data', chunk => { if (stderr.length < 4_096) stderr += String(chunk); });
    child.once('error', error => {
      if (job.signal?.aborted) reject(new FinalizeError('busy', 'The save was cancelled.'));
      else reject(new FinalizeError((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'runtime_unavailable' : 'encode_failed', 'The encoder could not run.', { cause: error }));
    });
    child.once('close', code => {
      if (code === 0) resolve();
      else if (job.signal?.aborted) reject(new FinalizeError('busy', 'The save was cancelled.'));
      else reject(new FinalizeError('encode_failed', `The encoder failed (${code}). ${stderr.trim().slice(0, 300)}`));
    });
  });
}
