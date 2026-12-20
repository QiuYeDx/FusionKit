import { randomUUID } from 'node:crypto';
import { open, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { roles, type Role } from '../../../src/audio-recorder/contract';
import type { Format, Track } from '../../../src/audio-editor/contract';
import { BLOCK, duration, length, RATE, slice, type Edit, type Span } from '../../../src/audio-editor/timeline';
import { encoderArgs, publishWithoutOverwrite } from '../audio-recorder/finalize';
import { wavHeader } from '../audio-recorder/wav';
import type { MediaToolRunner } from '../media-converter/engine/runtime';
import type { MediaProber } from '../media-converter/engine/probe';

export interface DecodeCache {
  window?: { track: number; start: number; end: number; pcm: Buffer };
}

export interface Input {
  cache?: DecodeCache;
  stemFrames?: Record<Role, number>;
  stems?: Record<Role, string>;
  path: string;
  demuxer: string;
  track: Track;
  runtime: MediaToolRunner;
  signal: AbortSignal;
}
const seconds = (frames: number) => (frames / RATE).toFixed(8);

async function decodeWindow(input: Input, range: Span) {
  const { track, runtime, signal } = input;
  const bytes = length(range) * track.channels * 2;
  if (length(range) <= 0 || length(range) > BLOCK) throw new Error('Invalid decode window');
  // Seek on a whole second to retain the resampling phase. Warm the codec (MP3 bit
  // reservoir, AAC overlap) and resampler before trimming in output sample units.
  const clock = track.clock;
  if (clock && (range.end <= clock.start || range.start >= clock.end)) return Buffer.alloc(bytes);
  const sourceStart = range.start + (clock?.origin ?? 0);
  const seek = Math.max(0, Math.floor(sourceStart / RATE) - 2) * RATE;
  const skip = Math.max(0, sourceStart - seek);
  const leading = Math.max(0, -sourceStart);
  const frames = Math.min(range.end, clock?.end ?? range.end) - range.start - leading;
  if (frames <= 0) return Buffer.alloc(bytes);
  const resample = 'aresample=' + RATE + (clock ? ':async=1:first_pts=0' : '');
  const result = await runtime.run('ffmpeg', [
    // A zero seek can skip the negative-PTS AAC priming packet.
    '-hide_banner', '-nostdin', '-loglevel', 'error', ...(seek ? ['-ss', seconds(seek)] : []),
    '-f', input.demuxer, '-protocol_whitelist', 'file', '-i', 'file:' + input.path,
    '-map', '0:' + track.index, '-vn', '-sn', '-dn',
    '-af', resample + ',atrim=start_sample=' + skip + ':end_sample=' + (skip + frames) + ',asetpts=PTS-STARTPTS',
    '-t', seconds(length(range)),
    '-ac', String(track.channels), '-ar', String(RATE), '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
  ], { signal, timeoutMs: 60_000, stdoutMaxBytes: bytes + 65536, stderrMaxBytes: 65536 });
  const pcm = result.stdout;
  // Some compressed formats report a duration that includes codec delay/padding.
  const slack = range.end >= (clock?.end ?? track.frames) || range.end === track.frames ? RATE / 8 : 2;
  const stride = track.channels * 2;
  if (result.status !== 'closed' || result.exitCode !== 0 || result.aborted || result.timedOut || result.outputExceeded ||
      !pcm.length || pcm.length < (frames - slack) * stride) throw new Error('Audio decode failed');
  if (clock) {
    const aligned = Buffer.alloc(bytes);
    pcm.copy(aligned, leading * stride, 0, frames * stride);
    return aligned;
  }
  return pcm.subarray(0, bytes);
}

// One bounded, source-aligned window per session. Preview, peaks and export reuse the
// continuous decode regardless of selection boundaries. Never cache aborted decodes.
async function decode(input: Input, range: Span) {
  const { cache, track, signal } = input;
  if (!cache) return decodeWindow(input, range);
  const stride = track.channels * 2;
  const pieces: Buffer[] = [];
  for (let pos = range.start; pos < range.end;) {
    signal.throwIfAborted();
    const start = Math.floor(pos / BLOCK) * BLOCK;
    const end = Math.min(start + BLOCK, track.frames);
    if (end <= pos) throw new Error('Invalid source range');
    let chunk = cache.window;
    if (!chunk || chunk.track !== track.index || chunk.start !== start || chunk.end !== end) {
      const pcm = await decodeWindow(input, { start, end });
      signal.throwIfAborted();
      chunk = cache.window = { track: track.index, start, end, pcm };
    }
    const until = Math.min(range.end, end);
    pieces.push(chunk.pcm.subarray((pos - start) * stride, (until - start) * stride));
    pos = until;
  }
  return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
}

async function readStem(file: string, range: Span, signal: AbortSignal, frames = range.end) {
  signal.throwIfAborted();
  const handle = await open(file, 'r');
  try {
    const data = Buffer.alloc(length(range) * 4);
    // Pad only the known absent tail. Unexpected truncation after opening is still an error.
    const bytes = Math.max(0, Math.min(frames, range.end) - range.start) * 4;
    for (let offset = 0; offset < bytes;) {
      const { bytesRead } = await handle.read(data, offset, bytes - offset, 44 + range.start * 4 + offset);
      if (!bytesRead) throw new Error('Short track read');
      offset += bytesRead;
    }
    return data;
  } finally { await handle.close(); }
}

function masterGain(edit: Edit, frame: number, total: number) {
  const fade = Math.min(RATE / 5, Math.max(1, Math.floor(total / 2)));
  return edit.gain / 100 * Math.min(1, edit.fadeIn ? frame / fade : 1, edit.fadeOut ? (total - 1 - frame) / fade : 1);
}

async function remix(input: Input, edit: Edit, range: Span, outputStart: number, total: number) {
  const buffers = await Promise.all(roles.map(async role => {
    const stem = edit.stems![role];
    if (stem.muted || stem.gain === 0) return null;
    const data = await readStem(input.stems![role], range, input.signal, input.stemFrames?.[role]);
    for (const mute of stem.silence) {
      if (mute.start >= range.end || mute.end <= range.start) continue;
      data.fill(0, Math.max(0, mute.start - range.start) * 4, Math.min(length(range), mute.end - range.start) * 4);
    }
    return data;
  }));
  const out = Buffer.alloc(length(range) * 4);
  const { system, input: mic } = edit.stems!;
  for (let i = 0; i < out.length; i += 2) {
    const sample = ((buffers[0]?.readInt16LE(i) ?? 0) * system.gain + (buffers[1]?.readInt16LE(i) ?? 0) * mic.gain) / 100;
    const gain = masterGain(edit, outputStart + Math.floor(i / 4), total);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample * gain))), i);
  }
  return out;
}

export async function peaks(input: Input, block: number, role?: Role) {
  const start = block * BLOCK;
  const range = { start, end: Math.min(input.track.frames, start + BLOCK) };
  const data = input.stems && role ? await readStem(input.stems[role], range, input.signal, input.stemFrames?.[role]) : await decode(input, range);
  const stride = RATE / 100 * input.track.channels * 2;
  const values = [];
  for (let i = 0; i < data.length; i += stride) {
    let peak = 0;
    for (let j = i; j + 1 < Math.min(data.length, i + stride); j += 2) peak = Math.max(peak, Math.abs(data.readInt16LE(j)));
    values.push(peak / 32768);
  }
  return values;
}

// Render the same timeline for audition and export. Selection exports keep the envelope
// heard in that selection. Seams preview the proposed edit, including its new endpoints.
export async function render(input: Input, edit: Edit, window: Span): Promise<Buffer> {
  const channels = input.track.channels;
  const total = duration(edit.parts);
  if (length(window) <= 0 || length(window) > BLOCK || window.end > total) throw new Error('Invalid render window');
  const output = Buffer.alloc(length(window) * channels * 2);
  if (edit.muted || edit.gain === 0) return output;
  let offset = 0;
  const ranges: Span[] = [];
  for (const part of slice(edit.parts, window.start, window.end)) {
    const last = ranges.at(-1);
    if (last?.end === part.start) last.end = part.end;
    else ranges.push(part);
  }
  for (const range of ranges) {
    input.signal.throwIfAborted();
    const pcm = input.stems && edit.stems ? await remix(input, edit, range, window.start + offset / 4, total) : await decode(input, range);
    pcm.copy(output, offset);
    offset += length(range) * channels * 2;
  }
  if (!(input.stems && edit.stems) && (edit.gain !== 100 || edit.fadeIn || edit.fadeOut)) {
    for (let frame = window.start, i = 0; frame < window.end; frame++) {
      const gain = masterGain(edit, frame, total);
      for (let c = 0; c < channels; c++, i += 2) {
        output.writeInt16LE(Math.min(32767, Math.max(-32768, Math.round(output.readInt16LE(i) * gain))), i);
      }
    }
  }
  return output;
}

export async function exportAudio(input: Input, edit: Edit, range: Span, format: Format, directory: string,
  prober: MediaProber, verifySource: () => Promise<void>, progress: (value: number) => void) {
  const { signal, track, runtime } = input;
  const bytes = length(range) * track.channels * 2;
  const header = wavHeader({ sampleRate: RATE, channels: track.channels }, bytes);
  const spool = path.join(directory, '.fusionkit-editor-' + randomUUID() + '.partial');
  const target = format === 'wav' ? spool : spool + '.encoded';
  const file = await open(spool, 'wx');
  try {
    try {
      await file.writeFile(header);
      for (let start = range.start; start < range.end; start += BLOCK) {
        signal.throwIfAborted();
        const end = Math.min(start + BLOCK, range.end);
        const data = await render(input, edit, { start, end });
        await file.writeFile(data);
        progress(Math.floor((end - range.start) / length(range) * (format === 'wav' ? 98 : 85)));
      }
    } finally { await file.close(); }
    if ((await stat(spool)).size !== header.length + bytes) throw new Error('Incomplete audio');
    signal.throwIfAborted();
    if (format !== 'wav') {
      const result = await runtime.run('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-n',
        '-f', 'wav', '-protocol_whitelist', 'file', '-i', 'file:' + spool, '-map_metadata', '-1',
        ...encoderArgs(format, 192), '-fs', String(bytes * 2 + 1024 * 1024), 'file:' + target],
        { timeoutMs: Math.max(120000, Math.ceil(length(range) / RATE * 1000) + 60000), stdoutMaxBytes: 65536, stderrMaxBytes: 65536, signal });
      if (result.status !== 'closed' || result.exitCode !== 0 || result.timedOut || result.outputExceeded || result.aborted) throw new Error('Encoding failed');
    }
    const checked = await prober.probe(target);
    if (!checked.ok || checked.info.audio.length !== 1 || !checked.info.durationUs ||
      Math.abs(checked.info.durationUs / 1e6 - length(range) / RATE) > (format === 'mp3' ? 0.15 : 0.001)) throw new Error('Invalid output');
    await verifySource();
    signal.throwIfAborted();
    return await publishWithoutOverwrite(target, directory, path.parse(input.path).name + '-剪辑', format);
  } finally {
    await rm(spool, { force: true }).catch(() => undefined);
    if (target !== spool) await rm(target, { force: true }).catch(() => undefined);
  }
}
