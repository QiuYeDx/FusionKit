import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CAPTURE_SAMPLE_RATE as rate, roles, type Mix, type Role, type Gap } from '../../../src/audio-recorder/contract';
import { recordingIdentity } from './ownership';
import { FinalizeError } from './finalize';
import { measureBlock } from './pcm';
import { repairSpoolFile, Spool } from './spool';
import type { Journal, SessionStore } from './store';
import { floatToPcm16, WAV_HEADER_BYTES, wavHeader } from './wav';

export type Pair = { system: Float32Array; input: Float32Array; missing: number };
const stereo = { sampleRate: rate, channels: 2 };
const spoolPath = (store: SessionStore, id: string, role: Role) => path.join(store.directory(id), role + '.wav');
export const assetDirectory = (mix: string) => path.join(path.dirname(mix), path.basename(mix) + '.tracks');
export const assetPath = (mix: string, role: Role) => path.join(assetDirectory(mix), role + '.wav');

export function mixBlock(pair: Pair, mix: Mix) {
  const samples = new Float32Array(pair.system.length);
  let clipped = false;
  for (let i = 0; i < samples.length; i++) {
    const value = (pair.system[i] * mix.system + pair.input[i] * mix.input) / 100;
    if (Math.abs(value) > 1) clipped = true;
    samples[i] = Math.max(-1, Math.min(1, value));
  }
  const system = Math.max(...measureBlock(pair.system, 2).peak);
  const input = Math.max(...measureBlock(pair.input, 2).peak);
  return { samples, level: { system, input, clipped, missing: pair.missing } };
}

/** All three spools receive the same frame decisions, including pre-roll and silence padding. */
export class Stems {
  readonly gaps: Gap[] = [];
  readonly pauses: number[] = [];
  frames = 0;
  sequence?: number;
  missing = 0;
  private constructor(readonly files: Record<Role, Spool>) {}
  static async create(store: SessionStore, id: string) {
    const system = await Spool.create(spoolPath(store, id, 'system'), stereo);
    try { return new Stems({ system, input: await Spool.create(spoolPath(store, id, 'input'), stereo) }); }
    catch (error) { await system.close().catch(() => undefined); throw error; }
  }
  get error() { return this.files.system.error || this.files.input.error; }
  append(frames: number, pair?: Pair) {
    if (!frames) return;
    for (const role of roles) {
      const samples = pair?.[role];
      this.files[role].append(samples ? floatToPcm16(samples.subarray(0, frames * 2)) : Buffer.alloc(frames * 4));
      if (!pair || pair.missing & (role === 'system' ? 1 : 2)) {
        const last = this.gaps.findLast(gap => gap.role === role);
        if (last && last.start + last.frames === this.frames) last.frames += frames;
        else this.gaps.push({ role, start: this.frames, frames });
      }
    }
    this.frames += frames;
  }
  metadata() {
    return {
      gaps: this.gaps.filter(g => g.start < this.frames).map(g => ({ ...g, frames: Math.min(this.frames - g.start, g.frames) })),
      pauses: this.pauses.slice(), trackFrames: { system: this.files.system.dataBytes / 4, input: this.files.input.dataBytes / 4 },
    };
  }
  async flush() { await Promise.all(roles.map(role => this.files[role].patchHeader())); }
  async close(frames = this.frames) {
    this.frames = Math.min(frames, this.frames);
    const results = await Promise.allSettled(roles.map(role => this.files[role].close(this.frames * 4)));
    if (results.some(result => result.status === 'rejected')) throw new Error('A track write failed.');
  }
}

// A corrupt header or a missing companion cannot make the other audio disappear.
async function inspect(file: string) {
  try {
    if (!(await lstat(file)).isFile()) return null;
    const fixed = await repairSpoolFile(file);
    return fixed?.dataBytes && fixed.format.sampleRate === rate && fixed.format.channels === 2 ? fixed : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
export async function repairPair(store: SessionStore, journal: Journal) {
  const { id } = journal;
  const system = await inspect(spoolPath(store, id, 'system'));
  const input = await inspect(spoolPath(store, id, 'input'));
  const trackFrames = { system: (system?.dataBytes ?? 0) / 4, input: (input?.dataBytes ?? 0) / 4 };
  const tracks = roles.filter(role => trackFrames[role] > 0);
  const mix = await inspect(store.audioPath(id));
  const frames = Math.max(trackFrames.system, trackFrames.input, (mix?.dataBytes ?? 0) / 4);
  if (!frames) throw new FinalizeError('empty_recording', 'No intact audio frames.');
  const gaps = [...(journal.gaps ?? [])];
  for (const role of roles) {
    const start = trackFrames[role];
    if (start < frames && !gaps.some(g => g.role === role && g.start === start && g.frames === frames - start))
      gaps.push({ role, start, frames: frames - start });
  }
  return { ...journal, tracks, trackFrames, gaps, durationMs: Math.round(frames * 1000 / rate),
    warning: gaps.length ? journal.warning ?? 'source_ended' as const : journal.warning };
}

/** Rebuild a missing/short mix from surviving aligned originals without modifying them. */
export async function recoverMix(store: SessionStore, journal: Journal, signal: AbortSignal) {
  const mix = store.audioPath(journal.id);
  const lengths = journal.trackFrames!;
  const frames = Math.max(lengths.system, lengths.input);
  if (((await inspect(mix))?.dataBytes ?? 0) >= frames * 4) return mix;
  const target = path.join(store.directory(journal.id), 'recovered.wav');
  await rm(target, { force: true });
  const output = await open(target, 'wx');
  const handles = new Map<Role, typeof output>();
  try {
    for (const role of journal.tracks!) handles.set(role, await open(spoolPath(store, journal.id, role), 'r'));
    await output.writeFile(wavHeader(stereo, frames * 4));
    for (let start = 0; start < frames; start += rate) {
      signal.throwIfAborted();
      const size = Math.min(rate, frames - start) * 4;
      const mixed = Buffer.alloc(size);
      const sums = new Float64Array(size / 2);
      for (const [role, handle] of handles) {
        const mix = journal.mix!;
        const gain = handles.size === 1 && mix.keepTracks && mix[role] > 0 ? 1 : mix[role] / 100;
        const chunk = Buffer.alloc(size);
        const count = Math.max(0, Math.min(size, (lengths[role] - start) * 4));
        const { bytesRead } = await handle.read(chunk, 0, count, WAV_HEADER_BYTES + start * 4);
        if (bytesRead !== count) throw new Error('Short track read');
        for (let i = 0; i < count; i += 2) sums[i / 2] += chunk.readInt16LE(i) * gain;
      }
      for (let i = 0; i < size; i += 2) mixed.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sums[i / 2]))), i);
      await output.writeFile(mixed);
    }
    return target;
  } finally { await Promise.all([output.close(), ...Array.from(handles.values(), h => h.close())]); }
}

export async function publishTracks(store: SessionStore, journal: Journal, mix: string, identities: NonNullable<Journal['identities']>) {
  const tracks = journal.mix?.keepTracks ? journal.tracks ?? [] : [];
  if (!tracks.length) return [];
  const dir = assetDirectory(mix);
  await mkdir(dir);
  const created: string[] = [];
  try {
    for (const role of tracks) {
      const target = assetPath(mix, role);
      await copyFile(spoolPath(store, journal.id, role), target, constants.COPYFILE_EXCL);
      created.push(target);
      if ((await stat(target)).size !== WAV_HEADER_BYTES + journal.trackFrames![role] * 4) throw new Error('Incomplete track');
      identities[role] = await recordingIdentity(target, true).catch(() => undefined);
    }
    await writeFile(path.join(dir, 'tracks.json'), JSON.stringify({ version: 1, sampleRate: rate, channels: 2, tracks,
      mix: journal.mix, frames: journal.trackFrames, gaps: journal.gaps, pauses: journal.pauses }, null, 2), { flag: 'wx' });
    return tracks;
  } catch (error) {
    // The private spools remain the authoritative copy until the entire save has succeeded.
    await Promise.allSettled(created.map(file => rm(file)));
    throw error;
  }
}

export async function clearSpools(store: SessionStore, id: string) {
  for (const name of ['system.wav', 'input.wav', 'recovered.wav', 'audio.wav', 'policy.json']) {
    await rm(path.join(store.directory(id), name), { force: true });
  }
}
