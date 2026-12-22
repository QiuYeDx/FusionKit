import { randomUUID } from 'node:crypto';
import { open, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { isLossyFormat, roles, type Role } from '../../../src/audio-recorder/contract';
import type { Format, Track } from '../../../src/audio-editor/contract';
import { BLOCK, clipName, duration, length, levelAt, RATE, slice, timeline, type Edit, type Span } from '../../../src/audio-editor/timeline';
import { encoderArgs } from '../audio-recorder/finalize';
import { publishGroup } from '../media-editing/publish';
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

/** A change of volume inside the timeline takes this long, so it does not click. */
const RAMP = RATE / 100;
/** At a joint left by a shortened pause the sound dips for a moment instead of jumping. */
const DIP = RATE / 200;

/** The volume of every frame of a window of the output, or null when nothing changes it. */
function envelope(edit: Edit, window: Span): Float64Array | null {
  const master = edit.gain / 100;
  const total = duration(edit.parts);
  if (master === 1 && !edit.fadeIn && !edit.fadeOut && !edit.levels.length && !edit.glue.length) return null;
  const gains = new Float64Array(length(window));
  const half = Math.max(1, Math.floor(total / 2));
  const fadeIn = Math.min(edit.fadeIn, half), fadeOut = Math.min(edit.fadeOut, half);
  for (let i = 0, frame = window.start; i < gains.length; i++, frame++)
    gains[i] = master * Math.min(1, fadeIn ? frame / fadeIn : 1, fadeOut ? (total - 1 - frame) / fadeOut : 1);
  const glued = new Set(edit.glue);
  const runs: { source: Span; start: number; end: number }[] = [];
  for (const { source, start, end } of timeline(edit.parts)) {
    const last = runs.at(-1);
    if (last?.source.end === source.start) { last.source.end = source.end; last.end = end; }
    else runs.push({ source: { ...source }, start, end });
    if (glued.has(source.start) && start) for (let frame = Math.max(window.start, start - DIP); frame < Math.min(window.end, start + DIP); frame++)
      gains[frame - window.start] *= Math.abs(frame - start) / DIP;
  }
  for (const { source, start, end } of edit.levels.length ? runs : []) {
    const from = Math.max(window.start, start), to = Math.min(window.end, end);
    if (from >= to) continue;
    // Steps in the source, each smoothed over RAMP around its edge. At a cut there is nothing beyond the edge to lead into.
    const level = new Float64Array(to - from).fill(1);
    const offset = source.start + from - start;
    const near = edit.levels.filter(l => l.end > offset - RAMP && l.start < offset + level.length + RAMP);
    for (const l of near) level.fill(l.gain / 100, Math.max(0, Math.min(level.length, l.start - offset)), Math.max(0, Math.min(level.length, l.end - offset)));
    for (const edge of new Set(near.flatMap(l => [l.start, l.end]))) {
      if (edge <= source.start || edge >= source.end) continue;
      const change = (levelAt(edit.levels, edge) - levelAt(edit.levels, edge - 1)) / 100;
      for (let i = Math.max(0, edge - RAMP / 2 - offset); i < Math.min(level.length, edge + RAMP / 2 - offset); i++) {
        const at = i + offset - edge;
        level[i] += change * ((at + RAMP / 2) / RAMP - (at >= 0 ? 1 : 0));
      }
    }
    for (let i = 0; i < level.length; i++) gains[from - window.start + i] *= level[i];
  }
  return gains;
}

async function remix(input: Input, edit: Edit, range: Span, gains: Float64Array | undefined) {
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
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample * (gains ? gains[i >> 2] : 1)))), i);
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
  const gains = envelope(edit, window);
  const mixed = input.stems && edit.stems;
  let offset = 0;
  const ranges: Span[] = [];
  for (const part of slice(edit.parts, window.start, window.end)) {
    const last = ranges.at(-1);
    if (last?.end === part.start) last.end = part.end;
    else ranges.push(part);
  }
  for (const range of ranges) {
    input.signal.throwIfAborted();
    const pcm = mixed ? await remix(input, edit, range, gains?.subarray(offset / 4, offset / 4 + length(range))) : await decode(input, range);
    pcm.copy(output, offset);
    offset += length(range) * channels * 2;
  }
  if (!mixed && gains) {
    for (let frame = 0, i = 0; frame < gains.length; frame++) {
      for (let c = 0; c < channels; c++, i += 2) {
        output.writeInt16LE(Math.min(32767, Math.max(-32768, Math.round(output.readInt16LE(i) * gains[frame]))), i);
      }
    }
  }
  return output;
}

export interface Output { format: Format; bitrate: number }
export interface Piece extends Span { name?: string }

/** Writes one stretch of the edit into a checked file of ours; the caller publishes or removes it. */
async function encodePiece(input: Input, edit: Edit, range: Span, { format, bitrate }: Output, directory: string, prober: MediaProber,
  scratch: string[], progress: (part: number) => void) {
  const { signal, track, runtime } = input;
  const bytes = length(range) * track.channels * 2;
  const header = wavHeader({ sampleRate: RATE, channels: track.channels }, bytes);
  const spool = path.join(directory, '.fusionkit-editor-' + randomUUID() + '.partial');
  const target = format === 'wav' ? spool : spool + '.encoded';
  const file = await open(spool, 'wx');
  scratch.push(spool, target);
  try {
    await file.writeFile(header);
    for (let start = range.start; start < range.end; start += BLOCK) {
      signal.throwIfAborted();
      const end = Math.min(start + BLOCK, range.end);
      await file.writeFile(await render(input, edit, { start, end }));
      progress((end - range.start) / length(range) * (format === 'wav' ? 1 : 0.87));
    }
  } finally { await file.close(); }
  if ((await stat(spool)).size !== header.length + bytes) throw new Error('Incomplete audio');
  signal.throwIfAborted();
  if (format !== 'wav') {
    const result = await runtime.run('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-n',
      '-f', 'wav', '-protocol_whitelist', 'file', '-i', 'file:' + spool, '-map_metadata', '-1',
      ...encoderArgs(format, bitrate), '-fs', String(bytes * 2 + 1024 * 1024), 'file:' + target],
      { timeoutMs: Math.max(120000, Math.ceil(length(range) / RATE * 1000) + 60000), stdoutMaxBytes: 65536, stderrMaxBytes: 65536, signal });
    if (result.status !== 'closed' || result.exitCode !== 0 || result.timedOut || result.outputExceeded || result.aborted) throw new Error('Encoding failed');
    await rm(spool, { force: true });
  }
  const checked = await prober.probe(target);
  if (!checked.ok || checked.info.audio.length !== 1 || !checked.info.durationUs ||
    Math.abs(checked.info.durationUs / 1e6 - length(range) / RATE) > (isLossyFormat(format) ? 0.15 : 0.001)) throw new Error('Invalid output');
  progress(1);
  return target;
}

/** `-01 name.mp3`, short enough for the longest file name every system takes. */
function pieceSuffix(base: string, index: number, count: number, name: string) {
  const number = '-' + String(index + 1).padStart(Math.max(2, String(count).length), '0');
  const points = Array.from(clipName(name));
  while (points.length && Buffer.byteLength(base + number + points.join('')) > 220) points.pop();
  const text = points.join('').trimEnd();
  return number + (text ? ' ' + text : '');
}

/** One file, or a numbered set. Nothing appears in the folder before every file is ready and checked. */
export async function exportAudio(input: Input, edit: Edit, pieces: Piece[], output: Output, directory: string,
  prober: MediaProber, verifySource: () => Promise<void>, progress: (value: number) => void) {
  const base = path.parse(input.path).name + '-剪辑';
  const total = pieces.reduce((sum, piece) => sum + length(piece), 0);
  const scratch: string[] = [];
  let done = 0;
  try {
    const staged = [];
    for (const [i, piece] of pieces.entries()) {
      const file = await encodePiece(input, edit, piece, output, directory, prober, scratch,
        part => progress(Math.floor((done + part * length(piece)) / total * 98)));
      done += length(piece);
      staged.push({ file, suffix: (pieces.length > 1 ? pieceSuffix(base, i, pieces.length, piece.name ?? '') : '') + '.' + output.format });
    }
    await verifySource();
    input.signal.throwIfAborted();
    return await publishGroup(directory, base, staged, input.signal);
  } finally {
    await Promise.allSettled(scratch.map(file => rm(file, { force: true })));
  }
}
