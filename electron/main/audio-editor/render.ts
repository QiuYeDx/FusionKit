import { randomUUID } from 'node:crypto';
import { open, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { isLossyFormat, roles, type Role } from '../../../src/audio-recorder/contract';
import type { Format, Measured, Track } from '../../../src/audio-editor/contract';
import { BLOCK, duration, length, levelAt, RATE, slice, timeline, type Edit, type Span } from '../../../src/audio-editor/timeline';
import { isSteady, savedLength, stretches } from '../../../src/media-editing/pace';
import { Stretcher } from '../../../src/audio-editor/stretch';
import { curveAt, STEP } from '../../../src/audio-editor/loudness';
import { denoise, LEAD, noiseProfile, TAIL } from './denoise';
import { encoderArgs } from '../audio-recorder/finalize';
import { exportStem } from '../../../src/media-editing/names';
import { pieceSuffix, publishGroup, type ReportPublication } from '../media-editing/publish';
import { atPiece, checkExportSource, encoderFailure, ExportFailure } from '../media-editing/export-errors';
import { wavHeader } from '../audio-recorder/wav';
import type { MediaToolRunner } from '../media-converter/engine/runtime';
import type { MediaProber } from '../media-converter/engine/probe';

type Window = { key: string; start: number; end: number; pcm: Buffer };
export interface DecodeCache {
  /** The blocks used last, newest first: comparing with the original needs both versions at hand. */
  windows?: Window[];
  profile?: { key: string; noise: Float64Array };
}
const KEPT = 4;

export interface Input {
  cache?: DecodeCache;
  stemFrames?: Record<Role, number>;
  stems?: Record<Role, string>;
  path: string;
  demuxer: string;
  track: Track;
  runtime: MediaToolRunner;
  signal: AbortSignal;
  /** Of a video: sound that ends sooner than the file says is followed by silence instead of being refused. */
  lenient?: boolean;
  /** The volume of each step of the timeline; needed for an edit with leveling (`levelCurve`). */
  curve?: Float32Array;
}
type Denoise = Edit['denoise'];
const seconds = (frames: number) => (frames / RATE).toFixed(8);

async function decodeWindow(input: Input, range: Span) {
  const { track, runtime, signal } = input;
  const bytes = length(range) * track.channels * 2;
  if (length(range) <= 0 || length(range) > BLOCK + LEAD + TAIL) throw new Error('Invalid decode window');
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
      !input.lenient && (!pcm.length || pcm.length < (frames - slack) * stride)) throw new Error('Audio decode failed');
  if (clock) {
    const aligned = Buffer.alloc(bytes);
    pcm.copy(aligned, leading * stride, 0, frames * stride);
    return aligned;
  }
  return pcm.subarray(0, bytes);
}

const samplesOf = (pcm: Buffer) => {
  // A piece of a larger buffer can start at an odd address, which a typed array cannot.
  const own = pcm.byteOffset % 2 ? Buffer.from(pcm) : pcm;
  return new Int16Array(own.buffer, own.byteOffset, Math.floor(own.length / 2));
};

/** One block of a track, or of one side of a double recording, as it is or without its background. */
async function readBlock(input: Input, range: Span, role: Role | undefined, treat: Denoise): Promise<Buffer> {
  const channels = role ? 2 : input.track.channels;
  const read = (span: Span) => role ? readStem(input.stems![role], span, input.signal, input.stemFrames?.[role]) : decodeWindow(input, span);
  if (!treat) return read(range);
  const { sample, strength } = treat;
  const key = [role, input.track.index, input.track.channels, sample.start, sample.end].join();
  let profile = input.cache?.profile;
  if (profile?.key !== key) {
    profile = { key, noise: noiseProfile(samplesOf(await read(sample)), channels) };
    if (input.cache) input.cache.profile = profile;
  }
  const wide = { start: Math.max(0, range.start - LEAD), end: Math.min(input.track.frames, range.end + TAIL) };
  const clean = await denoise(samplesOf(await read(wide)), channels, profile.noise, strength, input.signal);
  const from = (range.start - wide.start) * channels;
  // A copy: a view would keep the lead and tail in memory.
  return Buffer.from(clean.slice(from, from + length(range) * channels).buffer);
}

// Bounded, source-aligned windows per session. Preview, peaks and export reuse the
// continuous decode regardless of selection boundaries. Never cache aborted decodes.
// Reading the whole file for the waveform (`passing`) must not push out what is being played.
async function decode(input: Input, range: Span, role?: Role, treat: Denoise = null, passing = false) {
  const { cache, track, signal } = input;
  if (!treat && (role || !cache)) return readBlock(input, range, role, null);
  const stride = (role ? 2 : track.channels) * 2;
  const key = [role, track.index, track.channels, treat && [treat.strength, treat.sample.start, treat.sample.end]].join();
  const pieces: Buffer[] = [];
  for (let pos = range.start; pos < range.end;) {
    signal.throwIfAborted();
    const start = Math.floor(pos / BLOCK) * BLOCK;
    const end = Math.min(start + BLOCK, track.frames);
    if (end <= pos) throw new Error('Invalid source range');
    let chunk = cache?.windows?.find(w => w.key === key && w.start === start && w.end === end);
    if (!chunk) {
      const pcm = await readBlock(input, { start, end }, role, treat);
      signal.throwIfAborted();
      chunk = { key, start, end, pcm };
    }
    if (cache) {
      const others = (cache.windows ?? []).filter(w => w !== chunk);
      if (!passing) cache.windows = [chunk, ...others].slice(0, KEPT);
      else if (others.length < KEPT) cache.windows = [...others, chunk];
    }
    const until = Math.min(range.end, end);
    pieces.push(chunk.pcm.subarray((pos - start) * stride, (until - start) * stride));
    pos = until;
  }
  return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
}

/** A block of a track of the source as 16-bit samples, for a player: no cuts, no volume, but without the noise if asked. */
export function readTrack(input: Input, block: number, treat: Denoise = null): Promise<Buffer> {
  const start = block * BLOCK;
  return readBlock(input, { start, end: Math.min(input.track.frames, start + BLOCK) }, undefined, treat);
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
function envelope(edit: Edit, window: Span, curve?: Float32Array, selectionEdges?: boolean): Float64Array | null {
  const master = edit.gain / 100;
  const total = duration(edit.parts);
  const edges = selectionEdges && edit.selectionFade && length(edit.selection) > 0 ? edit.selection : null;
  if (!edges && !edit.softenCuts && master === 1 && !edit.fadeIn && !edit.fadeOut && !edit.levels.length && !edit.glue.length && !curve) return null;
  const gains = new Float64Array(length(window));
  const first = edges?.start ?? 0, end = edges?.end ?? total;
  const half = Math.max(1, Math.floor((end - first) / 2));
  const fadeIn = Math.min(edges ? edit.selectionFade! : edit.fadeIn, half);
  const fadeOut = Math.min(edges ? edit.selectionFade! : edit.fadeOut, half);
  for (let i = 0, frame = window.start; i < gains.length; i++, frame++)
    gains[i] = master * Math.max(0, Math.min(1, fadeIn ? (frame - first) / fadeIn : 1, fadeOut ? (end - 1 - frame) / fadeOut : 1));
  if (curve) for (let i = 0; i < gains.length; i++) gains[i] *= curveAt(curve, window.start + i);
  const glued = new Set(edit.glue);
  const runs: { source: Span; start: number; end: number }[] = [];
  for (const { source, start, end } of timeline(edit.parts)) {
    const last = runs.at(-1);
    if (last?.source.end === source.start) { last.source.end = source.end; last.end = end; }
    else runs.push({ source: { ...source }, start, end });
    if ((glued.has(source.start) || edit.softenCuts && last && last.end === start) && start) for (let frame = Math.max(window.start, start - DIP); frame < Math.min(window.end, start + DIP); frame++)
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

/** The sum of both sides, before any limit, in 16-bit units. */
async function remix(input: Input, edit: Edit, range: Span) {
  const buffers = await Promise.all(roles.map(async role => {
    const stem = edit.stems![role];
    if (stem.muted || stem.gain === 0) return null;
    // The noise is in the microphone's side; what the computer plays is left as it is.
    const read = await decode(input, range, role, role === 'input' ? edit.denoise : null);
    const data = stem.silence.length ? Buffer.from(read) : read;
    for (const mute of stem.silence) {
      if (mute.start >= range.end || mute.end <= range.start) continue;
      data.fill(0, Math.max(0, mute.start - range.start) * 4, Math.min(length(range), mute.end - range.start) * 4);
    }
    return data;
  }));
  const out = new Float64Array(length(range) * 2);
  const { system, input: mic } = edit.stems!;
  for (let i = 0; i < out.length; i++) out[i] = ((buffers[0]?.readInt16LE(i * 2) ?? 0) * system.gain + (buffers[1]?.readInt16LE(i * 2) ?? 0) * mic.gain) / 100;
  return out;
}

/** The weighting of BS.1770 for 48 kHz: the head's lift of the treble, then a cut of the deep bass. */
const FILTERS = [
  [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
  [1, -2, 1, -1.99004745483398, 0.99007225036621],
] as const;
function weightedPower(data: Buffer, channels: number) {
  const frames = data.length / 2 / channels;
  const power = new Array<number>(Math.ceil(frames / STEP)).fill(0);
  const [[b0, b1, b2, a1, a2], [c0, c1, c2, d1, d2]] = FILTERS;
  for (let c = 0; c < channels; c++) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let frame = 0; frame < frames; frame++) {
      const sample = data.readInt16LE((frame * channels + c) * 2) / 32768;
      const x = b0 * sample + x1;
      x1 = b1 * sample - a1 * x + x2; x2 = b2 * sample - a2 * x;
      const y = c0 * x + y1;
      y1 = c1 * x - d1 * y + y2; y2 = c2 * x - d2 * y;
      power[Math.floor(frame / STEP)] += y * y;
    }
  }
  return power.map((sum, i) => sum / Math.min(STEP, frames - i * STEP));
}

export async function peaks(input: Input, block: number, role?: Role, treat: Denoise = null): Promise<Measured> {
  const start = block * BLOCK;
  const range = { start, end: Math.min(input.track.frames, start + BLOCK) };
  const side = input.stems ? role : undefined;
  const data = await decode(input, range, side, treat, true);
  const channels = side ? 2 : input.track.channels;
  const stride = RATE / 100 * channels * 2;
  const values = [];
  for (let i = 0; i < data.length; i += stride) {
    let peak = 0;
    for (let j = i; j + 1 < Math.min(data.length, i + stride); j += 2) peak = Math.max(peak, Math.abs(data.readInt16LE(j)));
    values.push(peak / 32768);
  }
  return { peaks: values, power: weightedPower(data, channels) };
}

/** -1 dBFS, in cells of 1 ms: a peak is lowered over some 20 ms before and after it, which is not heard as a step. */
const CEILING = 32767 * 10 ** (-1 / 20), CELL = RATE / 1000, SPREAD = 20;
/** What the limiter needs to know around a window to treat it as in the whole. */
const AROUND = (2 * SPREAD + 4) * CELL;
function limit(sound: Float64Array, channels: number, start: number) {
  const frames = sound.length / channels;
  const first = Math.floor(start / CELL);
  const need = new Float64Array(Math.floor((start + frames - 1) / CELL) - first + 1).fill(1);
  let over = false;
  for (let i = 0; i < sound.length; i++) {
    const level = Math.abs(sound[i]);
    if (level <= CEILING) continue;
    over = true;
    const cell = Math.floor((start + Math.floor(i / channels)) / CELL) - first;
    need[cell] = Math.min(need[cell], CEILING / level);
  }
  if (!over) return;
  const lowest = need.map((_, i) => {
    let low = 1;
    for (let k = Math.max(0, i - SPREAD - 1); k <= Math.min(need.length - 1, i + SPREAD + 1); k++) low = Math.min(low, need[k]);
    return low;
  });
  const gains = lowest.map((_, i) => {
    // Beyond either end the nearest cell counts on, so that the ends are no louder than the rest allows.
    let sum = 0;
    for (let k = i - SPREAD; k <= i + SPREAD; k++) sum += lowest[Math.max(0, Math.min(lowest.length - 1, k))];
    return sum / (2 * SPREAD + 1);
  });
  for (let frame = 0; frame < frames; frame++) {
    const at = Math.max(0, Math.min(gains.length - 1, (start + frame) / CELL - first - 0.5));
    const i = Math.floor(at);
    const gain = gains[i] + ((gains[i + 1] ?? gains[i]) - gains[i]) * (at - i);
    for (let c = 0; c < channels; c++) sound[frame * channels + c] *= gain;
  }
}

// Render the same timeline for audition and export. Selection exports keep the envelope
// heard in that selection. Seams preview the proposed edit, including its new endpoints.
export async function render(input: Input, edit: Edit, window: Span, selectionEdges = false): Promise<Buffer> {
  const channels = input.track.channels;
  const total = duration(edit.parts);
  if (length(window) <= 0 || length(window) > BLOCK || window.end > total) throw new Error('Invalid render window');
  if (edit.leveling && !input.curve) throw new Error('The loudness has not been measured');
  if (edit.muted || edit.gain === 0) return Buffer.alloc(length(window) * channels * 2);
  const curve = edit.leveling ? input.curve : undefined;
  const wide = curve ? { start: Math.max(0, window.start - AROUND), end: Math.min(total, window.end + AROUND) } : window;
  const gains = envelope(edit, wide, curve, selectionEdges);
  const ranges: Span[] = [];
  for (const part of slice(edit.parts, wide.start, wide.end)) {
    const last = ranges.at(-1);
    if (last?.end === part.start) last.end = part.end;
    else ranges.push(part);
  }
  const sound = new Float64Array(length(wide) * channels);
  let offset = 0;
  for (const range of ranges) {
    input.signal.throwIfAborted();
    if (input.stems && edit.stems) sound.set(await remix(input, edit, range), offset);
    else {
      const pcm = await decode(input, range, undefined, edit.denoise);
      // A last block shorter than its duration says stays silent at its end.
      for (let i = 0; i * 2 + 1 < pcm.length; i++) sound[offset + i] = pcm.readInt16LE(i * 2);
    }
    offset += length(range) * channels;
  }
  if (gains) for (let i = 0; i < sound.length; i++) sound[i] *= gains[Math.floor(i / channels)];
  if (curve) limit(sound, channels, wide.start);
  const output = Buffer.alloc(length(window) * channels * 2);
  const skip = (window.start - wide.start) * channels;
  for (let i = 0; i * 2 < output.length; i++) output.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sound[skip + i]))), i * 2);
  return output;
}

function toPcm(samples: Float32Array) {
  const pcm = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]))), i * 2);
  return pcm;
}

export interface Output { outputName?: string; format: Format; bitrate: number; selectionEdges?: boolean }
export interface Piece extends Span { name?: string }

/** Writes one stretch of the edit into a checked file of ours; the caller publishes or removes it. */
async function encodePiece(input: Input, edit: Edit, range: Span, { format, bitrate, selectionEdges }: Output, directory: string, prober: MediaProber,
  scratch: string[], progress: (part: number) => void) {
  const { signal, track, runtime } = input;
  // Of this stretch alone, whose time begins at its start.
  const parts = slice(edit.parts, range.start, range.end);
  const stretcher = isSteady(edit) ? null : new Stretcher(track.channels, stretches(parts, edit));
  const frames = stretcher ? savedLength(parts, edit) : length(range);
  const bytes = frames * track.channels * 2;
  if (bytes > 0xffff_ffff - 36) throw new ExportFailure('size');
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
      const sound = await render(input, edit, { start, end }, selectionEdges);
      await file.writeFile(stretcher ? toPcm(stretcher.push(samplesOf(sound))) : sound);
      progress((end - range.start) / length(range) * (format === 'wav' ? 1 : 0.87));
    }
  } finally { await file.close(); }
  if ((await stat(spool)).size !== header.length + bytes) throw new Error('Incomplete audio');
  signal.throwIfAborted();
  if (format !== 'wav') {
    const result = await runtime.run('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-n',
      '-f', 'wav', '-protocol_whitelist', 'file', '-i', 'file:' + spool, '-map_metadata', '-1',
      ...encoderArgs(format, bitrate), '-fs', String(bytes * 2 + 1024 * 1024), 'file:' + target],
      { timeoutMs: Math.max(120000, Math.ceil(frames / RATE * 1000) + 60000), stdoutMaxBytes: 65536, stderrMaxBytes: 65536, signal });
    if (result.status !== 'closed' || result.exitCode !== 0 || result.timedOut || result.outputExceeded || result.aborted)
      throw encoderFailure(result.stderr, ['file:' + spool, 'file:' + target]);
    await rm(spool, { force: true });
  }
  const checked = await prober.probe(target);
  if (!checked.ok || checked.info.audio.length !== 1 || !checked.info.durationUs ||
    Math.abs(checked.info.durationUs / 1e6 - frames / RATE) > (isLossyFormat(format) ? 0.15 : 0.001)) throw new ExportFailure('verification');
  progress(1);
  return target;
}

/** One file, or a numbered set. Nothing appears in the folder before every file is ready and checked. */
export async function exportAudio(input: Input, edit: Edit, pieces: Piece[], output: Output, directory: string,
  prober: MediaProber, verifySource: () => Promise<void>, progress: (value: number) => void, report?: ReportPublication) {
  const base = exportStem(path.basename(input.path), 'audio', output.format, pieces.length === 1 ? output.outputName : undefined);
  const total = pieces.reduce((sum, piece) => sum + length(piece), 0);
  const scratch: string[] = [];
  let done = 0;
  try {
    const staged = [];
    for (const [i, piece] of pieces.entries()) {
      const file = await encodePiece(input, edit, piece, output, directory, prober, scratch,
        part => progress(Math.floor((done + part * length(piece)) / total * 98))).catch(async error => {
          input.signal.throwIfAborted();
          await checkExportSource(verifySource);
          throw atPiece(error, pieces.length > 1 ? i + 1 : undefined, 'encoding');
        });
      done += length(piece);
      staged.push({ file, piece: pieces.length > 1 ? i + 1 : undefined, suffix: (pieces.length > 1 ? pieceSuffix(base, i, pieces.length, piece.name ?? '') : '') + '.' + output.format });
    }
    await checkExportSource(verifySource);
    input.signal.throwIfAborted();
    return await publishGroup(directory, base, staged, input.signal, report).catch(error => { throw atPiece(error, undefined, 'publish'); });
  } finally {
    await Promise.allSettled(scratch.map(file => rm(file, { force: true })));
  }
}
