import * as files from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';
import { createRecorderHandlers } from '../../electron/main/audio-recorder/ipc';
import { mkdtemp, mkdir, open, rename, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { RecorderCommands } from '../../electron/main/audio-recorder/commands';
import { defaultPreferences } from '../../electron/main/audio-recorder/settings';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECORDER_LIMITS, recorderSnapshotSchema, type LevelEvent, type RecorderSnapshot, type ShortcutsState, type StartRequest } from '../../src/audio-recorder/contract';
import { FinalizeError, RecordingFinalizer, type FfmpegRunner } from '../../electron/main/audio-recorder/finalize';
import type { PcmBlock } from '../../electron/main/audio-recorder/pcm';
import { givenName, RecorderError, RecorderService, recordingBaseName } from '../../electron/main/audio-recorder/service';
import { SourceStartError, type PcmFrameSource, type SourceEndReason, type SourceOrigin, type SourceStart } from '../../electron/main/audio-recorder/source';
import { SessionStore } from '../../electron/main/audio-recorder/store';
import { Spool } from '../../electron/main/audio-recorder/spool';
import { parseWavHeader, wavHeader, WAV_HEADER_BYTES } from '../../electron/main/audio-recorder/wav';

// Native ESM exports are immutable. Wrap only the hard-link primitive for fallback tests.
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, link: vi.fn(fs.link) };
});

class FakeSource implements PcmFrameSource {
  blockListener: ((block: PcmBlock) => void) | null = null;
  endListener: ((reason: SourceEndReason) => void) | null = null;
  setPaused = vi.fn((_paused: boolean) => {});
  starts = 0;
  stops = 0;
  failStarts = 0;
  startGate: Promise<void> | null = null;
  /** What the system says it delivers; undefined when it says nothing. */
  origin: SourceOrigin | undefined = { sampleRate: 48_000, channels: 2 };
  async start(): Promise<SourceStart> {
    this.starts += 1;
    if (this.startGate) await this.startGate;
    if (this.failStarts > 0) { this.failStarts -= 1; throw new Error('capture refused'); }
    return { sampleRate: 48_000, channels: 2, origin: this.origin };
  }
  async stop() { this.stops += 1; }
  setBlockListener(listener: ((block: PcmBlock) => void) | null) { this.blockListener = listener; }
  setEndListener(listener: ((reason: SourceEndReason) => void) | null) { this.endListener = listener; }
  /** A 100 ms block of a constant level. */
  block(level = 0.25, ms = 100) {
    const frames = (48_000 * ms) / 1000;
    this.blockListener?.({ samples: new Float32Array(frames * 2).fill(level), sampleRate: 48_000, channels: 2 });
  }
}

const request = (overrides: Partial<StartRequest> = {}): StartRequest => ({
  format: 'wav', bitrateKbps: 192, excludeOwnAudio: true, preventSleep: false, namePrefix: 'Recording', ...overrides,
});

let root: string;
let output: string;
let clock: number;
let source: FakeSource;
let snapshots: RecorderSnapshot[];
let levels: LevelEvent[];
let ffmpeg: FfmpegRunner;
let counter: number;
let store: SessionStore;
let free: number | null;
let mutes: boolean[];
let muteApp: ((muted: boolean) => void) | undefined;

const SHORTCUTS: ShortcutsState = {
  enabled: true,
  bindings: {
    start: { accelerator: 'Ctrl+Alt+R', status: 'active' }, pause: { accelerator: 'Ctrl+Alt+P', status: 'active' },
    mark: { accelerator: 'Ctrl+Alt+M', status: 'active' },
    stop: { accelerator: 'Ctrl+Alt+S', status: 'active' }, discard: { accelerator: 'Ctrl+Alt+D', status: 'unavailable' },
  },
};

function createService(finalizer = new RecordingFinalizer({ run: (tool, args, limits) => ffmpeg.run(tool, args, limits) }), heartbeatMs?: number,
  sleep: (ms: number) => Promise<void> = async () => undefined, maxPartFrames?: number) {
  return new RecorderService({
    heartbeatMs, muteApp, maxPartFrames,
    source, store, finalizer, outputDirectory: () => ({ path: output, isDefault: false }),
    shortcuts: () => SHORTCUTS,
    power: { start: () => 7, stop: () => undefined },
    now: () => clock, epoch: () => new Date(2026, 11, 12, 16, 45, 12).getTime(),
    freeDiskBytes: async () => free, newId: () => `rec-${++counter}`, sleep,
    emit: snapshot => snapshots.push(snapshot), emitLevel: level => levels.push(level), log: () => undefined,
  });
}

/** Records `seconds` of audio in 100 ms blocks, advancing the clock with them. */
function feed(seconds: number, level = 0.25) {
  for (let i = 0; i < seconds * 10; i++) { clock += 100; source.block(level); }
}

const settle = async (service: RecorderService, predicate: (snapshot: RecorderSnapshot) => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (predicate(service.snapshot())) return service.snapshot();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error(`The recorder did not settle: ${JSON.stringify(service.snapshot().recordings)}`);
};

beforeEach(async () => {
  mutes = [];
  muteApp = undefined;
  root = await mkdtemp(path.join(os.tmpdir(), 'fk-rec-'));
  output = path.join(root, 'out');
  store = new SessionStore(path.join(root, 'sessions'));
  await mkdir(store.root, { recursive: true });
  clock = 1_000;
  source = new FakeSource();
  snapshots = [];
  levels = [];
  counter = 0;
  free = 10 * 1024 ** 3;
  ffmpeg = { run: async () => { throw new Error('ffmpeg is not expected here'); } };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});


describe('paired capture uses one timeline and recoverable stereo stems', () => {
  const pairRequest = (extra: Partial<StartRequest> = {}) => request({
    inputId: 'usb', mix: { system: 50, input: 25, keepTracks: true }, ...extra,
  });
  function emit(sequence: number, system = 0.5, input = 0.25, missing = 0) {
    clock += 100;
    source.blockListener?.({ sequence, samples: new Float32Array(9600).fill(system), input: new Float32Array(9600).fill(input),
      sampleRate: 48000, channels: 2, missing });
  }
  const done = (s: RecorderSnapshot) => s.recordings[0]?.status === 'done';
  it('checks both real signal paths without a journal, playback, or a captured output', async () => {
    const start = vi.spyOn(source, 'start');
    const service = createService();
    try {
      await service.testInput('usb', undefined, pairRequest().mix, true);
      expect(start).toHaveBeenCalledWith({ inputId: 'usb', dual: true, excludeOwnAudio: true });
      emit(1, 0.5, 0, 2);
      expect(levels.at(-1)?.dual).toMatchObject({ system: 0.5, input: 0, missing: 2 });
      expect(service.snapshot()).toMatchObject({ activeId: null, testingInput: true, recordings: [] });
      expect(await readdir(store.root)).toEqual([]);
      source.endListener?.('track_ended');
      await settle(service, state => !state.testingInput);
      expect(service.snapshot().testEnded).toBe(true);
      expect(source.stops).toBe(1);
    } finally { await service.shutdown(); }
  });

  it('cleans up a prepared but unused dual volume on recovery and retains a started one', async () => {
    const service = createService(undefined, undefined, undefined, 48000);
    await service.start(pairRequest({ partMinutes: 15 }));
    await vi.waitFor(async () => expect((await store.read('rec-2'))?.reservedPart).toBe(true));
    const template = (await store.read('rec-2'))!;
    await service.shutdown();
    for (const id of ['unused', 'started']) {
      await store.ensure(id);
      await store.write({ ...template, id });
      for (const name of ['audio.wav', 'system.wav', 'input.wav']) {
        const file = path.join(store.directory(id), name);
        const payload = id === 'unused' ? 0 : 48000;
        await writeFile(file, Buffer.concat([wavHeader({ channels: 2, sampleRate: 48000 }, payload), Buffer.alloc(payload)]));
      }
    }
    const recovered = createService();
    try {
      await recovered.initialize();
      expect(recovered.snapshot().recordings).toMatchObject([{ id: 'started', durationMs: 250 }]);
      expect(await readdir(store.root)).not.toContain('unused');
    } finally { await recovered.shutdown(); }
  });

  it('keeps the first volume intact if exclusive preparation of the next fails', async () => {
    const service = createService(undefined, undefined, undefined, 48_000 * 0.75);
    await store.ensure('rec-2');
    await writeFile(path.join(store.directory('rec-2'), 'keep'), 'existing');
    try {
      await service.start(pairRequest({ partMinutes: 15 }));
      for (let i = 0; i < 10; i++) emit(i);
      const result = await settle(service, done);
      expect(result.recordings[0].durationMs).toBe(750);
      expect(await readFile(path.join(store.directory('rec-2'), 'keep'), 'utf8')).toBe('existing');
      expect(source.starts).toBe(1);
    } finally { await service.shutdown(); }
  });

  it('crosses a volume boundary inside a block without a restart and keeps marks in local time', async () => {
    const service = createService(undefined, undefined, undefined, 48_000 * 0.55);
    try {
      await service.start(pairRequest({ partMinutes: 15 }));
      await vi.waitFor(async () => expect((await store.read('rec-2'))?.state).toBe('recording'));
      for (let i = 0; i < 4; i++) emit(i);
      expect(service.mark()).toBe(true);
      for (let i = 4; i < 8; i++) emit(i, 0.5, i === 5 ? 0 : 0.25, i === 5 ? 2 : 0);
      expect(service.mark()).toBe(true);
      emit(8); emit(9);
      expect(service.snapshot().partNumber).toBe(2);
      await service.stop();
      const { recordings } = await settle(service, s => s.recordings.length === 2 && s.recordings.every(r => r.status === 'done'));
      const [first, second] = [...recordings].sort((a, b) => a.fileName.localeCompare(b.fileName));
      expect(source.starts).toBe(1);
      expect([first.durationMs, second.durationMs]).toEqual([550, 450]);
      expect(first.marks).toEqual([400]);
      expect(second.marks).toEqual([250]);
      expect(first.gaps).toContainEqual({ role: 'input', start: 24000, frames: 2400 });
      expect(second.gaps).toContainEqual({ role: 'input', start: 0, frames: 2400 });
      expect(await service.transcriptionFile(second.id, 'input')).toBe(service.publishedPath(second.id, 'input'));
      await service.editMarks(second.id, [150], ['Answer'], [250]);
      expect((await store.read(second.id))?.markLabels).toEqual(['Answer']);
      await expect(service.editMarks(second.id, [450], ['Bad'], [150], ['Answer'])).rejects.toMatchObject({ code: 'invalid_request' });
      await expect(service.editMarks(second.id, [], [], [250])).rejects.toMatchObject({ code: 'busy' });
      await expect(service.editMarks(second.id, [150], ['Stale label'], [150], ['Old'])).rejects.toMatchObject({ code: 'busy' });
      await service.editMarks(second.id, [], [], [150], ['Answer']);
      expect((await store.read(second.id))?.marks).toEqual([]);
      expect(await readdir(store.root)).toHaveLength(2);
    } finally { await service.shutdown(); }
  });
  it.each(['input', 'system', 'dual', 'pre-roll'])('discards all paused worklet samples in %s capture, including incomplete blocks', async mode => {
    const paired = mode === 'dual' || mode === 'pre-roll';
    const service = createService();
    type Block = { epoch: number; system: ArrayBuffer; input?: ArrayBuffer; missing?: number; sequence?: number };
    type Processor = { process(inputs: Float32Array[][]): void; port: { onmessage(event: { data: { paused: boolean; epoch: number } }): void } };
    let processor!: Processor;
    let epoch = 0;
    const postMessage = (block: Block) => {
      expect(block.epoch).toBe(epoch);
      source.blockListener?.({ samples: new Float32Array(block.system), input: block.input && new Float32Array(block.input),
        sampleRate: 48000, channels: 2, sequence: block.sequence, missing: block.missing });
    };
    runInNewContext(readFileSync(new URL('../../public/audio-recorder-worklet.js', import.meta.url), 'utf8'), {
      sampleRate: 48000, Float32Array, AudioWorkletProcessor: class { port = { postMessage }; },
      registerProcessor: (_name: string, Worklet: new (options: unknown) => Processor) => {
        processor = new Worklet({ processorOptions: { dual: paired } });
      },
    });
    source.setPaused.mockImplementation(paused => processor.port.onmessage({ data: { paused, epoch: ++epoch } }));
    const step = (count: number, value: number) => {
      const samples = new Float32Array(128).fill(value);
      for (let i = 0; i < count; i++) {
        clock += 128000 / 48000;
        processor.process([[samples], [samples]]);
      }
    };
    await service.start(paired ? pairRequest({ startOnSound: mode === 'pre-roll' }) : request(mode === 'input' ? { inputId: 'usb' } : {}));
    step(225, 0);
    service.pause(); step(18, 0.75); service.resume(); step(57, 0);
    for (const count of [1, 37, 86]) {
      service.pause(); step(count, 0.75); service.resume(); step(3, 0);
    }
    if (mode === 'pre-roll') expect(service.snapshot().waitingForSound).toBe(true);
    step(225, 0.125);
    await service.stop();
    const item = (await settle(service, done)).recordings[0];
    for (const role of paired ? [undefined, 'system', 'input'] as const : [undefined]) {
      const file = await readFile(service.publishedPath(item.id, role)!);
      const samples = new Int16Array(file.buffer, file.byteOffset + WAV_HEADER_BYTES, (file.length - WAV_HEADER_BYTES) / 2);
      expect(samples.some(value => value > 0)).toBe(true);
      expect(samples.filter(value => value > 4100)).toHaveLength(0);
    }
    await service.shutdown();
  });

  it.each(['single', 'dual', 'jump', 'sleep'] as const)('uses capture sequence instead of callback delays for %s', async mode => {
    const service = createService();
    await service.start(mode === 'single' ? request({ inputId: 'mic' }) : pairRequest());
    const send = (sequence: number) => {
      const samples = new Float32Array(9600).fill(0.25);
      source.blockListener?.({ samples, channels: 2, sampleRate: 48000, sequence, input: mode === 'single' ? undefined : samples });
    };
    for (let i = 0; i < 6; i++) { clock += 100; send(i); }
    clock += mode === 'sleep' ? 3600000 : 700;
    for (let i = 6; i < 13; i++) if (mode !== 'jump' || i !== 7) send(i);
    send(12); send(4);
    await service.stop();
    const item = (await settle(service, done)).recordings[0];
    expect(item.durationMs).toBe(1300);
    expect(item.gaps ?? []).toEqual(mode === 'jump' ? ['system', 'input'].map(role => ({ role, start: 33600, frames: 4800 })) : []);
    const pcm = await readFile(service.publishedPath(item.id)!);
    expect(pcm.length).toBe(44 + 1300 * 192);
    expect(pcm.readInt16LE(44 + 700 * 192)).toBe(mode === 'jump' ? 0 : mode === 'single' ? 8192 : 6144);
    expect(pcm.readInt16LE(44 + 800 * 192)).toBeGreaterThan(0);
  });

  it('measures a host outage once and restarts the source sequence', async () => {
    const service = createService(undefined, undefined, async delay => { clock += delay; });
    await service.start(pairRequest());
    for (let i = 0; i < 6; i++) emit(i);
    source.endListener?.('host_crashed');
    await vi.waitFor(() => expect(source.starts).toBe(2));
    for (let i = 0; i < 4; i++) emit(i);
    await service.stop();
    const item = (await settle(service, done)).recordings[0];
    expect(item.durationMs).toBe(1500);
    expect(item.gaps).toEqual(['system', 'input'].map(role => ({ role, start: 28800, frames: 24000 })));
  });

  it('rejects invalid pairs before opening devices and releases spools on a denied start', async () => {
    const service = createService();
    await expect(service.start(pairRequest({ inputId: undefined }))).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(service.start(pairRequest({ mix: { input: 0, system: 0, keepTracks: true } }))).rejects.toMatchObject({ code: 'invalid_request' });
    expect(source.starts).toBe(0);
    source.failStarts = 1;
    await expect(service.start(pairRequest())).rejects.toMatchObject({ code: 'input_failed' });
    expect(await store.list()).toEqual([]);
    expect(service.snapshot().phase).toBe('idle');
    await service.shutdown();
  });
  it('keeps dry levels, stereo alignment, pause boundaries, skip detection and independent gain', async () => {
    const service = createService();
    const start = vi.spyOn(source, 'start');
    await service.start(pairRequest({ channels: 1 }));
    expect(start).toHaveBeenCalledWith({ dual: true, inputId: 'usb', excludeOwnAudio: true });
    emit(0); emit(1); emit(2);
    expect(levels.at(-1)?.dual).toMatchObject({ system: 0.5, input: 0.25, clipped: false });
    service.pause();
    emit(3); emit(4);
    service.resume();
    emit(5);
    clock += 100;
    emit(7, 0.5, 0, 2);
    emit(8);
    await service.stop();
    const item = (await settle(service, done)).recordings[0];
    expect(item.durationMs).toBe(700);
    expect(item.tracks).toEqual(['system', 'input']);
    expect(item.gaps).toEqual([{ role: 'system', start: 19200, frames: 4800 }, { role: 'input', start: 19200, frames: 9600 }]);
    const mix = await readFile(service.publishedPath(item.id)!);
    const mic = await readFile(service.publishedPath(item.id, 'input')!);
    const sys = await readFile(service.publishedPath(item.id, 'system')!);
    expect([mix.length, mic.length, sys.length]).toEqual(Array(3).fill(44 + 33600 * 4));
    expect(mix.readInt16LE(44)).toBe(10240);
    expect(mic.readInt16LE(44)).toBe(8192);
    expect(sys.readInt16LE(44)).toBe(16384);
    expect(mic.readInt16LE(44 + 24000 * 4)).toBe(0);
    expect(mix.readInt16LE(44 + 24000 * 4)).toBe(8192);
    expect(await service.clearFinished()).toBe(1);
    expect((await readFile(path.join(output, item.fileName + '.tracks', 'input.wav'))).equals(mic)).toBe(true);
    await service.shutdown();
  });
  it('starts on either source without phase cancellation and applies the same pre-roll and quiet tail to all outputs', async () => {
    const service = createService();
    await service.start(pairRequest({ startOnSound: true, silenceStopSec: 10, mix: { system: 50, input: 50, keepTracks: true } }));
    for (let i = 0; i < 12; i++) emit(i, 0, 0);
    expect(service.snapshot().waitingForSound).toBe(true);
    emit(12, -0.5, 0.5);
    expect(service.snapshot().waitingForSound).toBe(false);
    for (let i = 13; i < 124; i++) emit(i, 0, 0, 2);
    expect(service.snapshot().phase).toBe('recording');
    emit(124, 0, 0.5);
    for (let i = 125; i <= 225; i++) emit(i, 0, 0);
    const item = (await settle(service, done)).recordings[0];
    expect(item.autoStop).toBe('silence');
    expect(item.durationMs).toBe(12600);
    for (const role of ['input', 'system'] as const) expect((await stat(service.publishedPath(item.id, role)!)).size).toBe(44 + 12600 * 192);
    await service.shutdown();
  });
  it.each(['input', 'system'] as const)('salvages a healthy %s original even when the other track and mix are corrupt', async role => {
    const service = createService();
    await service.start(pairRequest());
    for (let i = 0; i < 8; i++) emit(i);
    const id = service.snapshot().activeId!;
    await service.shutdown();
    const survivor = await readFile(path.join(store.directory(id), role + '.wav'));
    await writeFile(path.join(store.directory(id), role === 'input' ? 'system.wav' : 'input.wav'), 'bad header');
    await rm(store.audioPath(id));
    const next = createService();
    await next.initialize();
    expect(next.snapshot().recordings[0].status).toBe('interrupted');
    next.recover(id);
    const item = (await settle(next, done)).recordings[0];
    expect(item.tracks).toEqual([role]);
    expect(item.gaps?.[0].frames).toBe(38400);
    expect((await readFile(next.publishedPath(id, role)!)).equals(survivor)).toBe(true);
    expect((await readFile(next.publishedPath(id)!)).equals(survivor)).toBe(true);
    await next.shutdown();
  });
  async function recordPair(keepTracks = true, interrupt = false) {
    const service = createService();
    await service.start(pairRequest({ mix: { system: 80, input: 0, keepTracks } }));
    const id = service.snapshot().activeId!;
    for (let i = 0; i < 10; i++) emit(i);
    if (interrupt) await service.shutdown();
    else {
      await service.stop();
      await settle(service, done);
    }
    return { service, id };
  }

  it.each(['copy', 'overwrite', 'directory', 'missing', 'mix', 'legacy'] as const)('refuses to trash any file after %s substitution', async kind => {
    const { id, service } = await recordPair();
    const target = service.publishedPath(id, kind === 'mix' ? undefined : 'input')!;
    const original = await readFile(target);
    await service.shutdown();
    if (kind === 'legacy') {
      const journal = (await store.read(id))!;
      delete journal.identities;
      await store.write(journal);
    } else if (kind === 'overwrite') await writeFile(target, Buffer.alloc(original.length, 9));
    else {
      await rename(target, target + '.real');
      if (kind === 'directory') await mkdir(target);
      if (kind === 'mix' || kind === 'copy') await writeFile(target, original);
    }
    const next = createService();
    await next.initialize();
    const trash = vi.fn();
    await expect(next.trashRecording(id, ['system', 'input'], trash)).rejects.toMatchObject({ code: 'file_changed' });
    expect(trash).not.toHaveBeenCalled();
    expect(next.snapshot().recordings).toHaveLength(1);
    if (kind === 'legacy') expect(next.snapshot().recordings[0].canTrash).toBe(false);
    await next.remove(id);
    expect(await readdir(output)).not.toHaveLength(0);
  });

  it('checks single-source files too and never exposes identity data in snapshots', async () => {
    const service = createService();
    await service.start(request({ inputId: 'usb' }));
    feed(1);
    await service.stop();
    const item = (await settle(service, done)).recordings[0];
    expect(item.canTrash).toBe(true);
    expect(item).not.toHaveProperty('identities');
    const file = service.publishedPath(item.id)!;
    await rename(file, file + '.old');
    await writeFile(file, 'UNRELATED');
    const trash = vi.fn();
    await expect(service.trashRecording(item.id, [], trash)).rejects.toMatchObject({ code: 'file_changed' });
    expect(trash).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf8')).toBe('UNRELATED');
  });

  it('renames a pair with its track folder, keeps what proves the files and never replaces another', async () => {
    const { id, service } = await recordPair();
    const mix = service.publishedPath(id)!;
    const extension = path.extname(mix), taken = path.join(path.dirname(mix), '已有' + extension);
    await writeFile(taken, 'UNRELATED');
    await expect(service.rename(id, '已有')).rejects.toMatchObject({ code: 'name_taken' });
    await expect(service.rename(id, ' .. ')).rejects.toMatchObject({ code: 'invalid_request' });
    expect(service.publishedPath(id)).toBe(mix);
    expect(await readFile(taken, 'utf8')).toBe('UNRELATED');
    expect(await service.rename(id, ' 周会: 第一部分/甲. ')).toBe('周会 第一部分 甲' + extension);
    expect(service.snapshot().recordings[0].fileName).toBe('周会 第一部分 甲' + extension);
    await expect(readFile(mix)).rejects.toMatchObject({ code: 'ENOENT' });
    for (const role of ['system', 'input'] as const) expect((await readFile(service.publishedPath(id, role)!)).length).toBeGreaterThan(44);
    // Only the case differs: the same file on most disks.
    expect(await service.rename(id, '周会 第一部分 a')).toBe('周会 第一部分 a' + extension);
    expect(await service.rename(id, '周会 第一部分 A')).toBe('周会 第一部分 A' + extension);
    expect((await readdir(path.dirname(mix))).filter(name => name.startsWith('周会'))).toEqual(expect.arrayContaining(['周会 第一部分 A' + extension]));
    await service.shutdown();
    const next = createService();
    await next.initialize();
    const moved: string[] = [];
    await next.trashRecording(id, ['system', 'input'], async file => { moved.push(path.basename(file)); await rename(file, file + '.moved'); });
    expect(moved).toEqual(['system.wav', 'input.wav', '周会 第一部分 A' + extension]);
  });

  it('will not rename a file that took the place of the recording', async () => {
    const { id, service } = await recordPair();
    const mix = service.publishedPath(id)!;
    await rename(mix, mix + '.old');
    await writeFile(mix, 'UNRELATED');
    await expect(service.rename(id, 'other')).rejects.toMatchObject({ code: 'file_changed' });
    expect(await readFile(mix, 'utf8')).toBe('UNRELATED');
  });

  it('keeps a name-only history entry from renaming an unrelated file', async () => {
    const { id, service } = await recordPair(false);
    const mix = service.publishedPath(id)!;
    await service.shutdown();
    const journal = (await store.read(id))!;
    delete journal.identities;
    await store.write(journal);
    await rename(mix, mix + '.old');
    await writeFile(mix, 'UNRELATED');
    const next = createService();
    await next.initialize();
    expect(next.snapshot().recordings[0]).toMatchObject({ canRename: false, canTrash: false });
    await expect(next.rename(id, 'other')).rejects.toMatchObject({ code: 'file_changed' });
    expect(await readFile(mix, 'utf8')).toBe('UNRELATED');
    await next.remove(id);
    expect(await readFile(mix, 'utf8')).toBe('UNRELATED');
    await next.shutdown();
  });

  it('refuses a late name collision without hard links, restores both tracks and can retry', async () => {
    const { id, service } = await recordPair();
    const mix = service.publishedPath(id)!;
    const taken = path.join(path.dirname(mix), 'other' + path.extname(mix));
    const contents = await readFile(mix);
    const unsupported = () => Object.assign(new Error('No links'), { code: 'ENOTSUP' });
    vi.mocked(files.link).mockImplementationOnce(async () => {
      await writeFile(taken, 'UNRELATED');
      throw unsupported();
    });
    await expect(service.rename(id, 'other')).rejects.toMatchObject({ code: 'name_taken' });
    expect(await readFile(taken, 'utf8')).toBe('UNRELATED');
    expect(await readFile(mix)).toEqual(contents);
    for (const role of ['system', 'input'] as const) expect((await stat(service.publishedPath(id, role)!)).isFile()).toBe(true);
    vi.mocked(files.link).mockRejectedValueOnce(unsupported());
    await service.rename(id, 'retry');
    expect(await readFile(service.publishedPath(id)!)).toEqual(contents);
    await expect(stat(mix)).rejects.toMatchObject({ code: 'ENOENT' });
    await service.shutdown();
  });

  it.each([['CON', '_CON'], ['a/b\\c', 'a b c'], ['名'.repeat(200), '名'.repeat(66)], ['...x...', 'x'], ['\u0000 ', '']])('makes a file name of %j', (text, name) => { expect(givenName(text)).toBe(name); });

  it('persists each successful move, excludes concurrent operations and retries only what remains', async () => {
    const { id, service } = await recordPair();
    const sys = service.publishedPath(id, 'system')!, mic = service.publishedPath(id, 'input')!, mix = service.publishedPath(id)!;
    const moved: string[] = [];
    const move = async (file: string) => {
      await rename(file, file + '.moved');
      moved.push(file);
    };
    await expect(service.trashRecording(id, ['system', 'input'], async file => {
      if (file === mic) throw new Error('shell refused');
      await expect(service.trashRecording(id, [], move)).rejects.toMatchObject({ code: 'busy' });
      await expect(service.remove(id)).rejects.toMatchObject({ code: 'busy' });
      expect(await service.clearFinished()).toBe(0);
      await move(file);
    })).rejects.toMatchObject({ code: 'trash_failed' });
    expect(service.snapshot().recordings[0].tracks).toEqual(['input']);
    expect(service.publishedPath(id, 'system')).toBeNull();
    expect(service.publishedMix(id)).toBeUndefined();
    expect((await store.read(id))?.tracks).toEqual(['input']);
    await service.shutdown();
    const next = createService();
    await next.initialize();
    await next.trashRecording(id, ['input'], move);
    expect(moved).toEqual([sys, mic, mix]);
    expect(await store.list()).toEqual([]);
    expect(next.snapshot().recordings).toEqual([]);
  });

  it('revalidates a later selection if replaced while the first shell call is pending', async () => {
    const { id, service } = await recordPair();
    const mic = service.publishedPath(id, 'input')!;
    const trash = vi.fn(async (file: string) => {
      await rename(file, file + '.moved');
      await writeFile(mic, 'UNRELATED');
    });
    await expect(service.trashRecording(id, ['system', 'input'], trash)).rejects.toMatchObject({ code: 'file_changed' });
    expect(trash).toHaveBeenCalledTimes(1);
    expect(await readFile(mic, 'utf8')).toBe('UNRELATED');
    expect(service.snapshot().recordings[0].tracks).toEqual(['input']);
  });

  it.each([true, false])('uses independent policy with both journal copies gone, mix intact=%s', async intact => {
    const { id } = await recordPair(false, true);
    const mix = await readFile(store.audioPath(id));
    await writeFile(store.journalPath(id), '{');
    await writeFile(store.journalPath(id) + '.tmp', '{');
    if (!intact) await rm(store.audioPath(id));
    const next = createService();
    await next.initialize();
    expect(next.snapshot().recordings[0].mix).toEqual({ system: 80, input: 0, keepTracks: false });
    next.recover(id, true); // renderer cannot override a known policy
    const item = (await settle(next, done)).recordings[0];
    const result = await readFile(next.publishedPath(id)!);
    expect(await readdir(output)).toEqual([item.fileName]);
    expect(result.readInt16LE(44)).toBe(mix.readInt16LE(44));
    expect(item.tracks).toEqual([]);
    expect(await readdir(store.directory(id))).toEqual(['journal.json']);
  });

  it('never promotes a surviving muted mic to full gain', async () => {
    const { id } = await recordPair(false, true);
    await rm(store.audioPath(id));
    await rm(path.join(store.directory(id), 'system.wav'));
    const next = createService();
    await next.initialize();
    next.recover(id);
    await settle(next, done);
    const mix = await readFile(next.publishedPath(id)!);
    expect(mix.subarray(44).some(value => value !== 0)).toBe(false);
    expect(await readdir(output)).toHaveLength(1);
  });

  it.each([true, false])('retains orphan stems until the user chooses keepTracks=%s, including across restarts', async keep => {
    const { id } = await recordPair(false, true);
    await rm(store.journalPath(id));
    await writeFile(path.join(store.directory(id), 'policy.json'), JSON.stringify({
      version: 1, id: 'other-session', mix: { system: 100, input: 100, keepTracks: true },
    }));
    for (let i = 0; i < 2; i++) {
      const service = createService();
      await service.initialize();
      expect(service.snapshot().recordings[0]).toMatchObject({ needsMixChoice: true, mix: { keepTracks: false } });
      expect(() => service.recover(id)).toThrow(RecorderError);
      expect(await readdir(store.directory(id))).toContain('input.wav');
      await service.shutdown();
    }
    const next = createService();
    await next.initialize();
    next.recover(id, keep);
    const item = (await settle(next, done)).recordings[0];
    expect(item.tracks?.length).toBe(keep ? 2 : 0);
    expect((await readdir(output)).some(file => file.endsWith('.tracks'))).toBe(keep);
  });

  it('marks a real cleanup failure, retains private spools and completes cleanup on next startup', async () => {
    const write = store.write.bind(store);
    let interrupted = false;
    vi.spyOn(store, 'write').mockImplementation(async journal => {
      await write(journal);
      if (journal.state === 'published' && journal.cleanupPending && !interrupted) {
        interrupted = true;
        // A directory must never be recursively removed in place of a private audio file.
        const file = path.join(store.directory(journal.id), 'input.wav');
        await rename(file, file + '.held');
        await mkdir(file);
      }
    });
    const { service, id } = await recordPair(false);
    expect(service.snapshot().recordings[0]).toMatchObject({ cleanupPending: true, canTrash: false });
    const file = path.join(store.directory(id), 'input.wav');
    expect((await stat(file)).isDirectory()).toBe(true);
    expect((await store.read(id))?.cleanupPending).toBe(true);
    await service.shutdown();
    await rm(file, { recursive: true });
    await rename(file + '.held', file);
    const next = createService();
    await next.initialize();
    expect(next.snapshot().recordings[0]).toMatchObject({ cleanupPending: false, canTrash: true });
    expect(await readdir(store.directory(id))).toEqual(['journal.json']);
    expect(await readdir(output)).toHaveLength(1);
  });

  it.each([true, false])('retries interrupted cleanup only if published audio still matches, unchanged=%s', async unchanged => {
    const { service, id } = await recordPair(false);
    const mix = service.publishedPath(id)!;
    await service.shutdown();
    const file = path.join(store.directory(id), 'input.wav');
    await writeFile(file, 'temporary');
    await store.write({ ...(await store.read(id))!, cleanupPending: true });
    if (!unchanged) await writeFile(mix, 'replacement');
    const next = createService();
    await next.initialize();
    expect((await store.read(id))?.cleanupPending).toBe(!unchanged);
    expect((await readdir(store.directory(id))).includes('input.wav')).toBe(!unchanged);
    if (!unchanged) {
      expect(await next.clearFinished()).toBe(0);
      await expect(next.remove(id)).rejects.toMatchObject({ code: 'busy' });
      expect(await readFile(file, 'utf8')).toBe('temporary');
    }
  });

  it('skips occupied track directories and mix names as a unit', async () => {
    const service = createService();
    await service.start(pairRequest());
    const journal = (await store.read(service.snapshot().activeId!))!;
    const base = journal.baseName;
    const existing = path.join(output, base + '.wav.tracks');
    await mkdir(existing, { recursive: true });
    await writeFile(path.join(existing, 'tracks.json'), 'owned by user');
    await writeFile(path.join(output, base + ' (1).wav'), 'different');
    for (let i = 0; i < 10; i++) emit(i);
    await service.stop();
    const item = (await settle(service, done)).recordings[0];
    expect(item.fileName).toBe(base + ' (2).wav');
    expect(await readFile(path.join(existing, 'tracks.json'), 'utf8')).toBe('owned by user');
    expect(await readdir(output)).not.toContain(base + '.wav');
    expect((await readdir(path.join(output, item.fileName + '.tracks'))).sort()).toEqual(['input.wav', 'system.wav', 'tracks.json']);
  });

  it.each(['ENOSPC', 'copy'])('rolls back an interrupted track group on %s before exposing a mix', async fault => {
    const write = store.write.bind(store);
    let injected = false;
    vi.spyOn(store, 'write').mockImplementation(async journal => {
      if (journal.delivery?.system && !injected) {
        injected = true;
        if (fault === 'ENOSPC') throw Object.assign(new Error('full'), { code: 'ENOSPC' });
        const file = path.join(store.directory(journal.id), 'input.wav');
        await rename(file, file + '.held');
      }
      await write(journal);
    });
    const service = createService();
    await service.start(pairRequest());
    for (let i = 0; i < 10; i++) emit(i);
    await service.stop();
    const item = (await settle(service, snap => snap.recordings[0]?.status === 'failed')).recordings[0];
    expect(injected).toBe(true);
    expect(await readdir(output)).toEqual([]);
    if (fault === 'copy') {
      const file = path.join(store.directory(item.id), 'input.wav');
      await rename(file + '.held', file);
    }
    service.recover(item.id);
    await settle(service, done);
    expect((await readdir(output)).sort()).toEqual([item.fileName, item.fileName + '.tracks']);
  });

  it.each(['complete', 'partial', 'replaced'])('recovers a %s copy on a volume without hard links', async state => {
    const links = vi.mocked(files.link).mockRejectedValue(Object.assign(new Error('No links'), { code: 'ENOTSUP' }));
    const write = store.write.bind(store);
    let checkpoint = false;
    const writes = vi.spyOn(store, 'write').mockImplementation(async journal => {
      if (checkpoint) throw new Error('Process stopped before journal update');
      await write(journal);
      if (journal.delivery?.copying?.part === 'mix') checkpoint = true;
    });
    const service = createService();
    try {
      await service.start(pairRequest());
      for (let i = 0; i < 10; i++) emit(i);
      await service.stop();
      const item = (await settle(service, s => s.recordings[0]?.status === 'failed')).recordings[0];
      expect(checkpoint).toBe(true);
      await service.shutdown();
      writes.mockRestore();
      const mix = path.join(output, item.fileName);
      const bytes = await readFile(mix);
      expect(bytes.length).toBe(192044);
      if (state === 'partial') await files.truncate(mix, 1024);
      if (state === 'replaced') { await rename(mix, mix + '.real'); await writeFile(mix, 'other'); }
      const next = createService();
      await next.initialize();
      if (state === 'replaced') {
        expect(await readFile(mix, 'utf8')).toBe('other');
        expect(next.snapshot().recordings[0].status).toBe('failed');
        expect((await stat(store.audioPath(item.id))).size).toBe(192044);
      } else {
        if (state === 'partial') {
          expect(await readdir(output)).toEqual([]);
          next.recover(item.id);
        }
        await settle(next, done);
        expect((await readFile(mix)).equals(bytes)).toBe(true);
        expect(await readdir(output)).toHaveLength(2);
      }
      await next.shutdown();
    } finally { links.mockImplementation((await vi.importActual<typeof files>('node:fs/promises')).link); writes.mockRestore(); }
  });

  it.each([true, false])('reuses the verified group after a lost final journal update, restart=%s', async restart => {
    const write = store.write.bind(store);
    let injected = false;
    vi.spyOn(store, 'write').mockImplementation(async journal => {
      if (!injected && journal.state === 'published') { injected = true; throw new Error('journal unavailable'); }
      if (!injected || journal.state !== 'failed') await write(journal);
    });
    const service = createService();
    await service.start(pairRequest());
    for (let i = 0; i < 10; i++) emit(i);
    await service.stop();
    const failed = (await settle(service, snap => snap.recordings[0]?.status === 'failed')).recordings[0];
    const file = path.join(output, failed.fileName);
    const original = await stat(file, { bigint: true });
    expect((await store.read(failed.id))?.delivery?.prepared).toBeTruthy();
    const next = restart ? createService() : service;
    if (restart) { await service.shutdown(); await next.initialize(); }
    else next.recover(failed.id);
    const item = (await settle(next, done)).recordings[0];
    expect(item.fileName).toBe(failed.fileName);
    expect((await stat(file, { bigint: true })).ino).toBe(original.ino);
    expect((await readdir(output)).sort()).toEqual([item.fileName, item.fileName + '.tracks']);
    expect(await readdir(store.directory(item.id))).toEqual(['journal.json']);
    expect((await store.read(item.id))?.delivery).toBeUndefined();
    await next.shutdown();
  });

  it('keeps all temporary sources through a failed mix-only encode', async () => {
    const service = createService();
    await service.start(pairRequest({ format: 'mp3', mix: { system: 100, input: 100, keepTracks: false } }));
    const id = service.snapshot().activeId!;
    for (let i = 0; i < 8; i++) emit(i, 0.8, 0.9);
    expect(levels.at(-1)?.dual?.clipped).toBe(true);
    await service.stop();
    await settle(service, snapshot => snapshot.recordings[0]?.status === 'failed');
    for (const file of ['audio.wav', 'system.wav', 'input.wav']) expect((await stat(path.join(store.directory(id), file))).size).toBeGreaterThan(44);
    await service.shutdown();
  });
  it('recovers the surviving stem even when both journal copies and the mix are missing', async () => {
    const service = createService();
    await service.start(pairRequest());
    for (let i = 0; i < 10; i++) emit(i);
    const id = service.snapshot().activeId!;
    await service.shutdown();
    await rm(store.journalPath(id));
    await rm(store.audioPath(id));
    await rm(path.join(store.directory(id), 'system.wav'));
    const next = createService();
    await next.initialize();
    next.recover(id);
    const item = (await settle(next, done)).recordings[0];
    expect(item.tracks).toEqual(['input']);
    expect(item.durationMs).toBe(1000);
    await next.shutdown();
  });
  it('reports a real ENOSPC write failure in one stem and preserves the other and the mix', async () => {
    const service = createService();
    await service.start(pairRequest());
    const id = service.snapshot().activeId!;
    const probe = await open(store.audioPath(id), 'r');
    const proto = Object.getPrototypeOf(probe);
    await probe.close();
    const write = vi.spyOn(proto, 'write').mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }));
    try {
      for (let i = 0; i < 10; i++) emit(i);
      await service.stop();
      expect(write).toHaveBeenCalled();
    } finally { write.mockRestore(); }
    const item = (await settle(service, done)).recordings[0];
    expect(item.warning).toBe('disk_space_low');
    expect(item.tracks).toEqual(['input']);
    expect(item.gaps).toContainEqual({ role: 'system', start: 0, frames: 48000 });
    expect((await readFile(service.publishedPath(id, 'input')!)).length).toBe(192044);
    await service.shutdown();
  });
  it('retains the three spools when a successful encoder reports an invalid compressed output', async () => {
    const service = createService();
    ffmpeg = { run: async (tool, args) => {
      if (tool === 'ffmpeg') await writeFile(args.at(-1)!, 'truncated');
      return { status: 'closed', exitCode: 0, stdout: Buffer.from('{"streams":[{"channels":2}],"format":{"duration":"0.01"}}') } as never;
    } };
    await service.start(pairRequest({ format: 'mp3', mix: { system: 50, input: 50, keepTracks: false } }));
    const id = service.snapshot().activeId!;
    for (let i = 0; i < 10; i++) emit(i);
    await service.stop();
    const item = (await settle(service, s => s.recordings[0]?.status === 'failed')).recordings[0];
    expect(item.failure).toBe('encode_failed');
    expect(await readdir(output)).toEqual([]);
    expect((await readdir(store.directory(id))).filter(file => file.endsWith('.wav'))).toHaveLength(3);
    await service.shutdown();
  });
  it('stops for insufficient space and allows recovery of all three files', async () => {
    const service = createService(undefined, 15);
    free = 1;
    await expect(service.start(pairRequest())).rejects.toMatchObject({ code: 'disk_space_low' });
    expect(source.starts).toBe(0);
    free = 1000000000;
    await service.start(pairRequest());
    for (let i = 0; i < 8; i++) emit(i);
    free = 0;
    const failed = (await settle(service, s => s.recordings[0]?.status === 'failed')).recordings[0];
    expect(failed.failure).toBe('disk_space_low');
    free = 1000000000;
    service.recover(failed.id);
    const item = (await settle(service, done)).recordings[0];
    expect(item.warning).toBe('disk_space_low');
    expect(item.tracks).toHaveLength(2);
    await service.shutdown();
  });
});

describe('audio input capture', () => {
  const input = { id: 'usb-42', label: 'USB Audio' };
  const opened = { sampleRate: 48000, channels: 2, input };

  it('uses the selected device for a ten-second meter test with no session or output', async () => {
    vi.useFakeTimers();
    const start = vi.spyOn(source, 'start').mockResolvedValue(opened);
    const service = createService();
    try {
      await service.testInput(input.id);
      expect(start).toHaveBeenCalledWith({ inputId: input.id, excludeOwnAudio: false });
      expect(service.snapshot()).toMatchObject({ phase: 'idle', testingInput: true, activeId: null, inputLabel: input.label });
      feed(1);
      expect(levels.at(-1)?.peak[0]).toBeGreaterThan(0);
      await expect(service.start(request())).rejects.toMatchObject({ code: 'busy' });
      await expect(service.testInput('default')).rejects.toMatchObject({ code: 'busy' });
      await vi.advanceTimersByTimeAsync(9999);
      expect(service.snapshot().testingInput).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(service.snapshot().testingInput).toBe(false);
      expect(source.stops).toBe(1);
      expect(service.snapshot().recordings).toEqual([]);
      expect(await readdir(store.root)).toEqual([]);
      await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { vi.useRealTimers(); await service.shutdown(); }
  });

  it('cancels an input test still requesting access without stopping a subsequent session', async () => {
    let resolve!: (value: SourceStart) => void;
    vi.spyOn(source, 'start').mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const service = createService();
    const pending = service.testInput(input.id);
    await service.stopInputTest();
    await service.start(request());
    resolve(opened);
    await pending;
    await service.stopInputTest();
    expect(service.snapshot()).toMatchObject({ phase: 'recording', testingInput: false });
    await service.discardActive();
  });

  it('pins the default to its resolved endpoint, restores the label and never journals the id', async () => {
    const start = vi.spyOn(source, 'start').mockResolvedValue(opened);
    const service = createService();
    await service.start(request({ inputId: 'default', channels: 1 }));
    feed(1);
    await expect(service.testInput(input.id)).rejects.toMatchObject({ code: 'busy' });
    source.endListener!('track_ended');
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ inputId: input.id }));
    feed(1);
    await service.shutdown();
    const restored = createService();
    await restored.initialize();
    expect(restored.snapshot().recordings[0]).toMatchObject({ status: 'interrupted', inputLabel: input.label, durationMs: 2000 });
    expect(await readFile(store.journalPath('rec-1'), 'utf8')).not.toContain(input.id);
    restored.recover('rec-1');
    const saved = await settle(restored, s => s.recordings[0]?.status === 'done');
    expect(saved.recordings[0].inputLabel).toBe(input.label);
    expect(parseWavHeader(await readFile(restored.publishedPath('rec-1')!))?.channels).toBe(1);
  });

  it('never reopens a changing default after a disconnect when the actual id is unavailable', async () => {
    const start = vi.spyOn(source, 'start').mockResolvedValue({ ...opened, input: { ...input, id: 'default' } });
    const service = createService();
    await service.start(request({ inputId: 'default' }));
    feed(1);
    source.endListener!('track_ended');
    const saved = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(saved.recordings[0].warning).toBe('source_ended');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('stops metering on disconnect and does not reacquire the microphone', async () => {
    const service = createService();
    await service.testInput('default');
    source.endListener!('track_ended');
    await settle(service, s => !s.testingInput);
    expect(source.starts).toBe(1);
    expect(source.stops).toBe(1);
    expect(await readdir(store.root)).toEqual([]);
  });

  it.each(['input_denied', 'input_missing', 'input_busy', 'input_failed'] as const)('handles %s during testing and recording without switching to loopback', async code => {
    const service = createService();
    const start = vi.spyOn(source, 'start').mockRejectedValue(new SourceStartError(code, 'test'));
    await expect(service.testInput(input.id)).rejects.toMatchObject({ code });
    await expect(service.start(request({ inputId: input.id }))).rejects.toMatchObject({ code });
    expect(start).toHaveBeenCalledTimes(2);
    expect(service.snapshot()).toMatchObject({ phase: 'idle', testingInput: false, recordings: [] });
    expect(await readdir(store.root)).toEqual([]);
  });
});

describe('recording', () => {
  it('publishes a WAV as long as what was recorded and keeps no spool', async () => {
    const service = createService();
    await service.start(request());
    expect(service.snapshot().phase).toBe('recording');
    feed(2);
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    const item = done.recordings[0];
    expect(item.durationMs).toBe(2_000);
    expect(item.fileName).toBe('Recording 2026-12-12 16.45.12.wav');
    const file = path.join(output, item.fileName);
    const bytes = await readFile(file);
    expect(parseWavHeader(bytes)).toEqual({ sampleRate: 48_000, channels: 2, dataBytesInHeader: 48_000 * 4 * 2 });
    expect(bytes.length).toBe(WAV_HEADER_BYTES + 48_000 * 4 * 2);
    expect(await readdir(output)).toEqual([item.fileName]);
    await expect(stat(store.audioPath(item.id))).rejects.toThrow();
    expect(service.publishedPath(item.id)).toBe(file);
  });

  it('reports what was captured while recording and keeps it with the finished recording', async () => {
    source.origin = { sampleRate: 44_100, channels: 2 };
    const service = createService();
    expect(service.snapshot().activeCapture).toBeNull();
    await service.start(request());
    const expected = { sampleRate: 48_000, channels: 2, bitDepth: 16, sourceSampleRate: 44_100, sourceChannels: 2 };
    expect(service.snapshot().activeCapture).toEqual(expected);
    feed(1);
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.activeCapture).toBeNull();
    expect(done.recordings[0].capture).toEqual(expected);
    expect(done.recordings[0].bitrateKbps).toBe(192);
  });

  it('says nothing about the system format when the source does not report it', async () => {
    source.origin = undefined;
    const service = createService();
    await service.start(request());
    expect(service.snapshot().activeCapture).toEqual({ sampleRate: 48_000, channels: 2, bitDepth: 16, sourceSampleRate: null, sourceChannels: null });
    await service.discardActive();
  });

  it('keeps the file as long as the clock when the source goes quiet', async () => {
    const service = createService();
    await service.start(request());
    feed(1);
    clock += 4_000; // nothing arrives for 4 s
    feed(1);
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.recordings[0].durationMs).toBe(6_000);
  });

  it('pads a quiet tail at the end', async () => {
    const service = createService();
    await service.start(request());
    feed(1);
    clock += 3_000;
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.recordings[0].durationMs).toBe(4_000);
  });

  it('does not record while paused and does not pad the pause', async () => {
    const service = createService();
    await service.start(request());
    feed(1);
    service.pause();
    expect(service.snapshot().phase).toBe('paused');
    clock += 5_000;
    source.block(); // arrives while paused: dropped
    service.resume();
    feed(1);
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.recordings[0].durationMs).toBe(2_000);
  });

  it('reports a level and how long nothing was audible', async () => {
    const service = createService();
    await service.start(request());
    feed(1, 0.5);
    feed(2, 0);
    const last = levels.at(-1)!;
    expect(last.peak).toEqual([0, 0]);
    expect(last.silentMs).toBeGreaterThanOrEqual(1_800);
    expect(levels.some(level => level.peak[0] === 0.5)).toBe(true);
    await service.discardActive();
  });

  it('numbers a second recording with the same name instead of replacing the first', async () => {
    const service = createService();
    for (let i = 0; i < 2; i++) {
      await service.start(request());
      feed(1);
      await service.stop();
      await settle(service, s => s.recordings.length === i + 1 && s.recordings.every(item => item.status === 'done'));
    }
    expect((await readdir(output)).sort()).toEqual(['Recording 2026-12-12 16.45.12 (1).wav', 'Recording 2026-12-12 16.45.12.wav']);
  });

  it('saves nothing for a tap on the button', async () => {
    const service = createService();
    await service.start(request());
    clock += 100;
    source.block(0.25, 100);
    await service.stop();
    expect(service.snapshot().recordings).toEqual([]);
    expect(await readdir(store.root)).toEqual([]);
  });

  it('discarding throws the audio away', async () => {
    const service = createService();
    await service.start(request());
    feed(2);
    await service.discardActive();
    expect(service.snapshot().recordings).toEqual([]);
    expect(await readdir(store.root)).toEqual([]);
  });

  it('refuses a second recording and a pause without one', async () => {
    const service = createService();
    expect(() => service.pause()).toThrow(RecorderError);
    await service.start(request());
    await expect(service.start(request())).rejects.toMatchObject({ code: 'already_recording' });
    await service.discardActive();
  });
});

describe('starting', () => {
  it('leaves nothing behind when capture cannot start', async () => {
    source.failStarts = 1;
    const service = createService();
    await expect(service.start(request())).rejects.toMatchObject({ code: 'capture_failed' });
    expect(service.snapshot().phase).toBe('idle');
    expect(await readdir(store.root)).toEqual([]);
  });

  it.each(['stop', 'discardActive', 'shutdown'] as const)('does not open either device if %s arrives during preparation', async action => {
    const service = createService();
    const pending = service.start(request({ inputId: 'usb', mix: { system: 50, input: 50, keepTracks: true } }));
    await Promise.all([pending, service[action]()]);
    expect(source.starts).toBe(0);
    expect(service.snapshot()).toMatchObject({ phase: 'idle', recordings: [] });
    expect(await store.list()).toEqual([]);
  });

  it('cancels after spool creation while the initial journal is still being written', async () => {
    const service = createService();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const writing = vi.spyOn(store, 'write').mockImplementationOnce(() => gate);
    const starting = service.start(request({ inputId: 'usb' }));
    await vi.waitFor(() => expect(writing).toHaveBeenCalledOnce());
    const stopping = service.stop();
    release();
    await Promise.all([starting, stopping]);
    expect(source.starts).toBe(0);
    expect(await store.list()).toEqual([]);
    expect(service.snapshot().phase).toBe('idle');
  });

  it('cancels shortcut startup during enumeration without a late started notice', async () => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    Object.assign(source, { listInputs: async () => { await wait; return []; } });
    const service = createService();
    const listing = service.listInputs();
    const notify = vi.fn();
    const keys = new RecorderCommands({ service, preferences: () => defaultPreferences(), notify, now: () => clock });
    const starting = keys.run('start');
    const stopping = keys.run('stop');
    release();
    await Promise.all([listing, starting, stopping]);
    expect(notify).not.toHaveBeenCalled();
    expect(source.starts).toBe(0);
    expect(service.snapshot().phase).toBe('idle');
  });

  it.each(['destroyed', 'render-process-gone'])('interrupts permission wait when the requesting page emits %s', async event => {
    const service = createService();
    const owner = new EventEmitter();
    let deny!: () => void;
    source.startGate = new Promise((_, reject) => { deny = () => reject(new Error('prompt closed')); });
    vi.spyOn(source, 'stop').mockImplementationOnce(async () => deny());
    const handlers = createRecorderHandlers({ service, getWindow: () => ({ webContents: owner }) } as never);
    const starting = handlers.start(request({ inputId: 'usb' }));
    await vi.waitFor(() => expect(source.starts).toBe(1));
    owner.emit(event);
    expect(source.stop).toHaveBeenCalledOnce();
    await starting;
    expect(owner.eventNames()).toEqual([]);
    expect(service.snapshot()).toMatchObject({ phase: 'idle', recordings: [] });
    expect(await store.list()).toEqual([]);
    source.startGate = null;
    await service.start(request());
    await handlers.stop({ startingOnly: true });
    expect(service.snapshot().phase).toBe('recording');
    await service.discardActive();
  });

  it('a stop while starting cancels the start and saves nothing', async () => {
    let release!: () => void;
    source.startGate = new Promise<void>(resolve => { release = resolve; });
    const service = createService();
    const starting = service.start(request());
    await vi.waitFor(() => expect(source.starts).toBe(1));
    expect(service.snapshot().phase).toBe('starting');
    const stopping = service.stop();
    release();
    await Promise.all([starting, stopping]);
    expect(service.snapshot().phase).toBe('idle');
    expect(source.stops).toBeGreaterThan(0);
    expect(await readdir(store.root)).toEqual([]);
  });
});

describe('source trouble', () => {
  it('brings a source that ended back and goes on recording', async () => {
    const service = createService();
    await service.start(request());
    feed(1);
    source.endListener?.('track_ended');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(source.starts).toBe(2);
    expect(service.snapshot().phase).toBe('recording');
    clock += 500;
    feed(1);
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.recordings[0].warning).toBeNull();
    expect(done.recordings[0].durationMs).toBe(2_500);
  });

  it('gives up after three tries and saves what it has with a warning', async () => {
    const service = createService();
    await service.start(request());
    feed(2);
    source.failStarts = 3;
    source.endListener?.('host_crashed');
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(source.starts).toBe(4);
    expect(done.phase).toBe('idle');
    expect(done.recordings[0].warning).toBe('source_ended');
    expect(done.recordings[0].durationMs).toBeGreaterThanOrEqual(2_000);
  });

  it('stops with what it has when the disk runs out', async () => {
    const service = createService(undefined, 10);
    await service.start(request());
    feed(1);
    free = 300 * 1024 ** 2;
    await settle(service, s => s.lowDisk);
    free = 10 * 1024 ** 2;
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.phase).toBe('idle');
    expect(done.lowDisk).toBe(false);
    expect(done.recordings[0]).toMatchObject({ warning: 'disk_space_low', durationMs: 1_000 });
  });
});

describe('saving other formats', () => {
  it('encodes with the bundled ffmpeg and publishes', async () => {
    const seen: string[][] = [];
    ffmpeg = {
      run: async (_tool, args) => {
        seen.push([...args]);
        await writeFile(args.at(-1)!, Buffer.from('encoded'));
        return { status: 'closed', exitCode: 0, timedOut: false, aborted: false, outputExceeded: false } as never;
      },
    };
    const service = createService();
    await service.start(request({ format: 'mp3', bitrateKbps: 256 }));
    feed(2);
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.recordings[0].fileName).toBe('Recording 2026-12-12 16.45.12.mp3');
    expect(await readFile(path.join(output, done.recordings[0].fileName), 'utf8')).toBe('encoded');
    expect(seen[0]).toContain('libmp3lame');
    expect(seen[0]).toContain('256k');
    expect(seen[0]).toContain('-nostdin');
    expect((await readdir(output)).filter(name => name.endsWith('.partial'))).toEqual([]);
  });

  it('keeps the audio when encoding fails and saves it after a retry', async () => {
    let fail = true;
    ffmpeg = {
      run: async (_tool, args) => {
        if (fail) return { status: 'closed', exitCode: 1, timedOut: false, aborted: false, outputExceeded: false } as never;
        await writeFile(args.at(-1)!, Buffer.from('ok'));
        return { status: 'closed', exitCode: 0, timedOut: false, aborted: false, outputExceeded: false } as never;
      },
    };
    const service = createService();
    await service.start(request({ format: 'flac' }));
    feed(2);
    await service.stop();
    const failed = await settle(service, s => s.recordings[0]?.status === 'failed');
    expect(failed.recordings[0].failure).toBe('encode_failed');
    expect(await readdir(output)).toEqual([]);
    await stat(store.audioPath(failed.recordings[0].id));
    fail = false;
    service.recover(failed.recordings[0].id);
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.recordings[0].fileName.endsWith('.flac')).toBe(true);
    await expect(stat(store.audioPath(done.recordings[0].id))).rejects.toThrow();
  });

  it('reports an unavailable encoder as its own failure', async () => {
    const service = createService(new RecordingFinalizer({ run: async () => { const { MediaRuntimeError } = await import('../../electron/main/media-converter/engine/runtime'); throw new MediaRuntimeError('runtime_missing', 'x'); } }));
    await service.start(request({ format: 'opus' }));
    feed(1);
    await service.stop();
    const failed = await settle(service, s => s.recordings[0]?.status === 'failed');
    expect(failed.recordings[0].failure).toBe('runtime_unavailable');
  });

  it('shows a published file that was deleted afterwards as gone', async () => {
    const service = createService();
    await service.start(request());
    feed(1);
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    await rm(path.join(output, done.recordings[0].fileName));
    await service.refreshAvailability();
    expect(service.snapshot().recordings[0].fileAvailable).toBe(false);
  });
});

describe('after a crash', () => {
  it('offers a recording that was cut off, repaired to its real length', async () => {
    // A writer killed mid-recording: placeholder header, three seconds of data, journal still "recording".
    const id = 'crashed-1';
    await store.ensure(id);
    await writeFile(store.audioPath(id), Buffer.concat([
      wavHeader({ sampleRate: 48_000, channels: 2 }, 0), Buffer.alloc(48_000 * 4 * 3),
    ]));
    await store.write({
      version: 1, id, state: 'recording', createdAt: 5, format: 'wav', bitrateKbps: 192, sampleRate: 48_000, channels: 2, durationMs: 0,
      baseName: 'Recording crashed', outputDirectory: output, publishedPath: null, sizeBytes: null, failure: null, warning: null,
    });
    const service = createService();
    await service.initialize();
    const item = service.snapshot().recordings[0];
    expect(item).toMatchObject({ id, status: 'interrupted', durationMs: 3_000 });
    service.recover(id);
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    const bytes = await readFile(path.join(output, done.recordings[0].fileName));
    expect(parseWavHeader(bytes)?.dataBytesInHeader).toBe(48_000 * 4 * 3);
  });

  it('removes an empty leftover and a folder without a journal', async () => {
    await store.ensure('empty-1');
    await store.ensure('orphan-1');
    await writeFile(path.join(store.directory('orphan-1'), 'audio.wav'), 'junk');
    const service = createService();
    await service.initialize();
    expect(service.snapshot().recordings).toEqual([]);
    expect(await readdir(store.root)).toEqual([]);
  });

  it('keeps a recording running at shutdown for recovery', async () => {
    const service = createService();
    await service.start(request());
    feed(2);
    await service.shutdown();
    const again = createService();
    await again.initialize();
    expect(again.snapshot().recordings[0]).toMatchObject({ status: 'interrupted', durationMs: 2_000 });
  });
});

describe('finalizer', () => {
  it('refuses an empty spool without touching the output folder', async () => {
    const finalizer = new RecordingFinalizer({ run: async () => { throw new Error('no'); } });
    await expect(finalizer.run({
      id: 'x', spoolPath: path.join(root, 'missing.wav'), format: 'wav', bitrateKbps: 192, durationMs: 1, outputDirectory: output, baseName: 'a',
    })).rejects.toBeInstanceOf(FinalizeError);
    expect(await readdir(output)).toEqual([]);
  });
});

describe('names', () => {
  it('builds a Windows-safe name from the prefix and the local time', () => {
    const at = new Date(2026, 11, 12, 16, 45, 12).getTime();
    expect(recordingBaseName('录音', at)).toBe('录音 2026-12-12 16.45.12');
    expect(recordingBaseName('a/b:c*', at)).toBe('a b c 2026-12-12 16.45.12');
    expect(recordingBaseName('  ...  ', at)).toBe('Recording 2026-12-12 16.45.12');
  });
});

describe('the list of recordings', () => {
  const record = async (service: RecorderService, options: Partial<StartRequest> = {}) => {
    await service.start(request(options));
    feed(1);
    await service.stop();
  };

  it('puts the shortcuts into the snapshot', () => {
    expect(createService().snapshot().shortcuts).toEqual(SHORTCUTS);
  });

  it('clears the finished records, keeps their files and the recordings that are not finished', async () => {
    const service = createService();
    await record(service);
    await settle(service, s => s.recordings[0]?.status === 'done');
    ffmpeg = { run: async () => ({ status: 'closed', exitCode: 1, timedOut: false, aborted: false, outputExceeded: false }) as never };
    await record(service, { format: 'flac' });
    const before = await settle(service, s => s.recordings.length === 2 && s.recordings.some(item => item.status === 'failed'));
    const finishedItem = before.recordings.find(item => item.status === 'done')!;
    const failedItem = before.recordings.find(item => item.status === 'failed')!;

    expect(await service.clearFinished()).toBe(1);
    const after = service.snapshot();
    expect(after.recordings.map(item => item.id)).toEqual([failedItem.id]);
    expect(await readdir(output)).toEqual([finishedItem.fileName]);
    await stat(store.audioPath(failedItem.id));
    await expect(stat(store.directory(finishedItem.id))).rejects.toThrow();
    expect(await service.clearFinished()).toBe(0);
  });

  it('keeps the records after a restart and the newest ones only', async () => {
    const service = createService();
    for (let i = 0; i < RECORDER_LIMITS.historyItems + 2; i++) {
      clock += 1;
      await record(service);
      // All records share one time here, so the list cannot tell the new one from the old: wait for its file.
      for (let wait = 0; wait < 200 && (await readdir(output).catch(() => [])).length < i + 1; wait++) await new Promise(resolve => setTimeout(resolve, 5));
    }
    for (let wait = 0; wait < 200 && (await readdir(store.root)).length > RECORDER_LIMITS.historyItems; wait++) await new Promise(resolve => setTimeout(resolve, 5));
    const kept = service.snapshot().recordings;
    expect(kept.length).toBe(RECORDER_LIMITS.historyItems);
    expect((await readdir(store.root)).length).toBe(RECORDER_LIMITS.historyItems);
    expect(await readdir(output)).toHaveLength(RECORDER_LIMITS.historyItems + 2);

    const restarted = createService();
    await restarted.initialize();
    expect(restarted.snapshot().recordings.map(item => item.id).sort()).toEqual(kept.map(item => item.id).sort());
  });
});

describe('automatic start and stop, and channels', () => {
  const wav = async () => {
    const [name] = await readdir(output);
    const bytes = await readFile(path.join(output, name));
    return { header: parseWavHeader(bytes.subarray(0, WAV_HEADER_BYTES))!, data: bytes.subarray(WAV_HEADER_BYTES) };
  };

  it('writes nothing before the first sound, but keeps a moment from before it', async () => {
    const service = createService();
    await service.start(request({ startOnSound: true }));
    feed(5, 0);
    expect(service.snapshot()).toMatchObject({ phase: 'recording', waitingForSound: true });
    expect(levels.at(-1)!.recordedMs).toBe(0);
    feed(1);
    expect(service.snapshot().waitingForSound).toBe(false);
    await service.stop();
    const done = await settle(service, snapshot => snapshot.recordings[0]?.status === 'done');
    expect(done.recordings[0].durationMs).toBe(1_300);
    const { data } = await wav();
    expect(data.readInt16LE(0)).toBe(0);
    expect(data.readInt16LE(data.length - 2)).toBeGreaterThan(8_000);
  });

  it('saves nothing when the sound never came, and a pause while waiting adds nothing', async () => {
    const service = createService();
    await service.start(request({ startOnSound: true }));
    feed(1, 0);
    service.pause(); clock += 60_000; service.resume();
    feed(1, 0);
    await service.stop();
    expect(service.snapshot().recordings).toEqual([]);
    await service.start(request({ startOnSound: true }));
    service.pause(); clock += 60_000; service.resume();
    feed(1);
    await service.stop();
    const done = await settle(service, snapshot => snapshot.recordings[0]?.status === 'done');
    expect(done.recordings[0].durationMs).toBe(1_000);
  });

  it('ends after the chosen quiet, only once something was heard, and trims it', async () => {
    const service = createService();
    await service.start(request({ silenceStopSec: 10 }));
    feed(15, 0);
    expect(service.snapshot().phase).toBe('recording');
    feed(2);
    feed(9.9, 0);
    expect(service.snapshot().phase).toBe('recording');
    feed(0.1, 0);
    const done = await settle(service, snapshot => snapshot.recordings[0]?.status === 'done');
    expect(done.phase).toBe('idle');
    expect(done.recordings[0]).toMatchObject({ autoStop: 'silence', warning: null, durationMs: 18_000 });
    const { header, data } = await wav();
    expect(data.length).toBe(18 * 48_000 * 4);
    expect(header.dataBytesInHeader).toBe(data.length);
  });

  it('ends at the maximum length without counting pauses', async () => {
    const service = createService();
    // One-second mono blocks: five minutes of sound, but little to write.
    const feedSeconds = (seconds: number) => { for (let i = 0; i < seconds; i++) { clock += 1_000; source.block(0.25, 1_000); } };
    await service.start(request({ maxDurationMin: 5, channels: 1 }));
    feedSeconds(200);
    service.pause(); clock += 600_000; service.resume();
    feedSeconds(99);
    expect(service.snapshot().phase).toBe('recording');
    feedSeconds(1);
    await vi.waitFor(() => expect(service.snapshot().recordings[0]?.status).toBe('done'), { timeout: 15_000 });
    const done = service.snapshot();
    expect(done.recordings[0]).toMatchObject({ autoStop: 'duration', durationMs: 300_000 });
  });

  it('mixes both sides into one channel for mono while the meter still shows both', async () => {
    const service = createService();
    await service.start(request({ channels: 1 }));
    for (let i = 0; i < 10; i++) {
      clock += 100;
      const samples = new Float32Array(9_600);
      for (let frame = 0; frame < 4_800; frame++) samples[frame * 2] = 0.5;
      source.blockListener?.({ samples, sampleRate: 48_000, channels: 2 });
    }
    expect(levels.at(-1)!.peak).toEqual([0.5, 0]);
    expect(service.snapshot().activeCapture).toMatchObject({ channels: 1, sourceChannels: 2 });
    await service.stop();
    await settle(service, snapshot => snapshot.recordings[0]?.status === 'done');
    const { header, data } = await wav();
    expect(header).toMatchObject({ channels: 1, sampleRate: 48_000 });
    expect(data.length).toBe(48_000 * 2);
    expect(Math.abs(data.readInt16LE(1_000) - 8_192)).toBeLessThan(4);
  });

  it('says that the permission is missing instead of a general failure', async () => {
    const service = createService();
    source.start = async () => { throw new SourceStartError('permission_denied', 'refused'); };
    await expect(service.start(request())).rejects.toMatchObject({ code: 'permission_denied' });
    expect(service.snapshot().phase).toBe('idle');
  });
});

describe('keeping the application silent where the capture cannot leave it out', () => {
  beforeEach(() => { muteApp = muted => mutes.push(muted); });

  it('mutes before the capture starts, gives the sound back in a pause and at the end', async () => {
    const service = createService();
    const start = source.start.bind(source);
    source.start = async () => { expect(mutes).toEqual([true]); return start(); };
    await service.start(request());
    expect(service.snapshot().appMuted).toBe(true);
    feed(1);
    service.pause();
    expect(mutes).toEqual([true, false]);
    expect(service.keepsAppSilent).toBe(false);
    service.resume();
    feed(1);
    await service.stop();
    expect(mutes).toEqual([true, false, true, false]);
    expect(service.snapshot().appMuted).toBe(false);
  });

  it('gives the sound back when the start fails, a recording is discarded or the application closes', async () => {
    const service = createService();
    source.failStarts = 1;
    await expect(service.start(request())).rejects.toBeInstanceOf(RecorderError);
    expect(mutes).toEqual([true, false]);
    await service.start(request());
    await service.discardActive();
    expect(mutes).toEqual([true, false, true, false]);
    await service.start(request());
    await service.shutdown();
    expect(mutes).toEqual([true, false, true, false, true, false]);
  });

  it('leaves the sound alone when the setting is off or the capture can leave the application out', async () => {
    const off = createService();
    await off.start(request({ excludeOwnAudio: false }));
    expect(off.keepsAppSilent).toBe(false);
    await off.discardActive();
    expect(mutes).toEqual([]);
    muteApp = undefined;
    const windows = createService();
    await windows.start(request());
    expect(windows.snapshot().appMuted).toBe(false);
    // Notification sounds come from the system, so they are still to be silent.
    expect(windows.keepsAppSilent).toBe(true);
    await windows.discardActive();
  });
});

// Opt-in fault injection. No system capture, no changing real permissions and no filling the disk.
describe.runIf(process.env.FUSIONKIT_RECORDER_STABILITY === '1')('recorder stability', () => {
  const cutOff = async () => {
    const service = createService();
    await service.start(request());
    feed(2);
    await service.shutdown();
    const id = 'rec-1';
    const audio = await readFile(store.audioPath(id));
    expect(audio.length).toBe(WAV_HEADER_BYTES + 384000);
    return { id, audio };
  };

  const assertPreserved = async (id: string, original: Buffer) => {
    const data = await readFile(store.audioPath(id));
    expect(data.equals(original)).toBe(true);
  };

  it('retains valid PCM when the journal is malformed but a temporary copy survives', async () => {
    const { id, audio } = await cutOff();
    await writeFile(store.journalPath(id) + '.tmp', await readFile(store.journalPath(id)));
    await writeFile(store.journalPath(id), '{"version":');
    const next = createService();
    await next.initialize();
    expect(next.snapshot().recordings[0]).toMatchObject({ id, status: 'interrupted', durationMs: 2000, fileName: 'Recording 2026-12-12 16.45.12.wav' });
    await assertPreserved(id, audio);
  });

  it('reconstructs an orphaned WAV even when neither journal is usable', async () => {
    const { id, audio } = await cutOff();
    const wrong = { ...await store.read(id), id: 'other', format: 'mp3' };
    await writeFile(store.journalPath(id), JSON.stringify(wrong));
    await writeFile(store.journalPath(id) + '.tmp', 'broken');
    const next = createService();
    await next.initialize();
    expect(next.snapshot().recordings[0]).toMatchObject({ id, format: 'wav', status: 'interrupted' });
    next.recover(id);
    await settle(next, s => s.recordings[0]?.status === 'done');
    expect((await readFile(next.publishedPath(id)!)).equals(audio)).toBe(true);
  });

  it('keeps the session for a later retry if the spool is temporarily inaccessible', async () => {
    const { id, audio } = await cutOff();
    const probe = await open(store.audioPath(id), 'r');
    const proto = Object.getPrototypeOf(probe);
    await probe.close();
    const read = vi.spyOn(proto, 'read').mockRejectedValueOnce(Object.assign(new Error('I/O failure'), { code: 'EIO' }));
    const next = createService();
    try {
      await next.initialize();
      expect(read).toHaveBeenCalled();
    } finally { read.mockRestore(); }
    await assertPreserved(id, audio);
    expect(next.snapshot().recordings[0]).toMatchObject({ id, status: 'failed', failure: 'recovery_failed' });
    next.recover(id);
    await settle(next, s => s.recordings[0]?.status === 'done');
    expect((await readFile(next.publishedPath(id)!)).equals(audio)).toBe(true);
  });

  it('keeps corrupt nonempty spools intact through a failed retry', async () => {
    const { id, audio } = await cutOff();
    audio.fill(0, 0, 4);
    await writeFile(store.audioPath(id), audio);
    const next = createService();
    await next.initialize();
    next.recover(id);
    await settle(next, s => s.recordings[0]?.status === 'failed');
    await assertPreserved(id, audio);
    expect(next.publishedPath(id)).toBeNull();
  });

  it('exposes all unfinished sessions even if more than 100 must be recovered', async () => {
    const { id, audio } = await cutOff();
    const template = (await store.read(id))!;
    for (let i = 0; i < 100; i++) {
      const key = 'pending-' + i;
      await store.ensure(key);
      await store.write({ ...template, id: key });
      await writeFile(store.audioPath(key), audio.subarray(0, 444));
    }
    const next = createService();
    await next.initialize();
    expect(recorderSnapshotSchema.parse(next.snapshot()).recordings).toHaveLength(101);
    expect(await next.clearFinished()).toBe(0);
  }, 15000);

  it('keeps a still-recoverable item visible after 30 later finished recordings', async () => {
    const { id } = await cutOff();
    const old = (await store.read(id))!;
    for (let i = 1; i <= RECORDER_LIMITS.historyItems; i++) {
      const finished = { ...old, id: 'done-' + i, state: 'published' as const, createdAt: old.createdAt + i, publishedPath: path.join(output, i + '.wav') };
      await store.ensure(finished.id);
      await store.write(finished);
    }
    const next = createService();
    await next.initialize();
    const visible = next.snapshot().recordings.some(item => item.id === id);
    expect(next.snapshot().recordings).toHaveLength(31);
    expect(next.snapshot().recordings[0].id).toBe(id);
    expect((await stat(store.audioPath(id))).size).toBeGreaterThan(44);
    await next.clearFinished();
    expect(next.snapshot().recordings[0]?.id).toBe(id);
    expect(visible).toBe(true);
  });

  it('retains a just-recovered recording after a full history and another restart', async () => {
    const { id } = await cutOff();
    const saved = (await store.read(id))!;
    const originalDate = saved.createdAt - 60_000;
    await store.write({ ...saved, createdAt: originalDate });
    for (let i = 1; i <= RECORDER_LIMITS.historyItems; i++) {
      const key = 'history-' + i;
      await store.ensure(key);
      await store.write({ ...saved, id: key, state: 'published', createdAt: originalDate + 1000 * i, publishedPath: path.join(output, key + '.wav') });
    }
    const next = createService();
    await next.initialize();
    next.recover(id);
    await settle(next, state => state.recordings[0]?.id === id && state.recordings[0].status === 'done');
    const restarted = createService();
    await restarted.initialize();
    const { recordings } = restarted.snapshot();
    expect(recordings).toHaveLength(RECORDER_LIMITS.historyItems);
    expect(recordings[0]).toMatchObject({ id, status: 'done', createdAt: originalDate, fileAvailable: true });
    expect(recordings.some(item => item.id === 'history-1')).toBe(false);
  });

  it('requires two discard presses for the current recording even if the previous one was armed', async () => {
    const service = createService();
    const commands = new RecorderCommands({ service, preferences: defaultPreferences, notify: () => {}, now: () => clock });
    await service.start(request());
    feed(1);
    await commands.run('discard');
    await service.stop();
    await settle(service, s => s.recordings[0]?.status === 'done');
    await service.start(request());
    feed(1);
    await commands.run('discard');
    const after = service.snapshot();
    await service.shutdown();
    expect(after.phase).toBe('recording');
  });

  it('never pads time spent waiting for the first audible block across a frame gap', async () => {
    const service = createService();
    await service.start(request({ startOnSound: true }));
    feed(0.3, 0);
    clock += 30_000;
    feed(1);
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.recordings[0].durationMs).toBeLessThanOrEqual(1300);
  });

  it('bounds pre-roll by frame count even if silent callbacks arrive in a burst', async () => {
    const service = createService();
    await service.start(request({ startOnSound: true }));
    for (let i = 0; i < 20; i++) source.block(0);
    feed(1);
    await service.stop();
    const saved = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(saved.recordings[0].durationMs).toBe(1300);
  });

  it('stops on the duration limit even if no first frame arrives, without publishing silence', async () => {
    const service = createService(undefined, 10);
    await service.start(request({ maxDurationMin: 5 }));
    clock += 301000;
    try {
      const ended = await settle(service, s => s.phase === 'idle' && s.recordings[0]?.status === 'failed');
      expect(ended.recordings[0]).toMatchObject({ failure: 'empty_recording', durationMs: 0 });
      expect(service.publishedPath('rec-1')).toBeNull();
    } finally { await service.shutdown(); }
  });

  it('excludes the wait for sound and paused time from the duration limit', async () => {
    const service = createService(undefined, 10);
    await service.start(request({ startOnSound: true, maxDurationMin: 5 }));
    clock += 330000;
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(service.snapshot().waitingForSound).toBe(true);
    feed(1);
    service.pause();
    clock += 330000;
    service.resume();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(service.snapshot().phase).toBe('recording');
    feed(1);
    await service.stop();
    const done = await settle(service, s => s.recordings[0]?.status === 'done');
    expect(done.recordings[0].durationMs).toBe(2000);
  });

  it('keeps one complete spool when a stop overlaps shutdown', async () => {
    const service = createService();
    await service.start(request());
    feed(2);
    await Promise.all([service.stop(), service.shutdown()]);
    const next = createService();
    await next.initialize();
    expect(next.snapshot().recordings).toMatchObject([{ status: 'interrupted', durationMs: 2000 }]);
  });

  it('restarts a new recording that loses its source during the previous retry delay', async () => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const service = createService(undefined, undefined, () => waiting);
    await service.start(request());
    feed(1);
    source.endListener!('track_ended');
    await service.stop();
    await service.start(request());
    source.endListener!('track_ended');
    release();
    await new Promise(resolve => setImmediate(resolve));
    const starts = source.starts;
    await service.shutdown();
    expect(starts).toBe(3);
  });

  it('respects the five minute cap when the source stops delivering frames without ending', async () => {
    const service = createService(undefined, 25);
    await service.start(request({ maxDurationMin: 5, channels: 1 }));
    feed(1);
    clock += 310_000;
    await vi.waitFor(async () => expect((await store.read('rec-1'))?.durationMs).toBeGreaterThan(0));
    await new Promise(resolve => setTimeout(resolve, 100));
    const phase = service.snapshot().phase;
    if (phase === 'recording') await service.discardActive();
    else await service.shutdown();
    expect(phase).toBe('idle');
  });

  it('finishes a short filesystem write before accepting the next PCM block', async () => {
    const service = createService();
    await service.start(request());
    const probe = await open(store.audioPath('rec-1'), 'r');
    const proto = Object.getPrototypeOf(probe);
    await probe.close();
    const original = proto.write;
    const write = vi.spyOn(proto, 'write').mockImplementationOnce(function (this: typeof probe, data, offset, _length, position) {
      return original.call(this, data, offset, 77, position);
    });
    try {
      feed(1);
      await service.stop();
    } finally { write.mockRestore(); }
    await settle(service, s => s.recordings[0]?.status === 'done');
    const wav = await readFile(service.publishedPath('rec-1')!);
    expect(wav.length).toBe(WAV_HEADER_BYTES + 192000);
    expect(wav.subarray(WAV_HEADER_BYTES, WAV_HEADER_BYTES + 19200).equals(wav.subarray(WAV_HEADER_BYTES + 19200, WAV_HEADER_BYTES + 38400))).toBe(true);
  });

  it('never reports success for a header-only WAV when the first audio write hits ENOSPC', async () => {
    const service = createService();
    await service.start(request());
    const probe = await open(store.audioPath('rec-1'), 'r');
    const proto = Object.getPrototypeOf(probe);
    await probe.close();
    const write = vi.spyOn(proto, 'write').mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }));
    try {
      feed(1);
      await service.stop();
      expect(write).toHaveBeenCalled();
    } finally { write.mockRestore(); }
    const item = (await settle(service, s => s.recordings[0]?.status !== 'encoding')).recordings[0];
    console.log('ENOSPC', item.status, item.sizeBytes, item.durationMs, item.warning);
    expect(item).toMatchObject({ status: 'failed', failure: 'empty_recording', durationMs: 0, sizeBytes: null });
    expect(service.publishedPath(item.id)).toBeNull();
  });

  it('saves once after an unusable destination is replaced, including across a restart', async () => {
    await writeFile(output, 'occupied');
    const service = createService();
    await service.start(request());
    feed(2);
    await service.stop();
    const id = (await settle(service, s => s.recordings[0]?.status === 'failed')).recordings[0].id;
    expect(await readFile(output, 'utf8')).toBe('occupied');
    const pcm = await readFile(store.audioPath(id));
    output = path.join(root, 'another');
    const next = createService();
    await next.initialize();
    next.recover(id);
    expect(() => next.recover(id)).toThrow();
    const item = (await settle(next, s => s.recordings[0]?.status === 'done')).recordings[0];
    expect(await readdir(output)).toEqual([item.fileName]);
    expect((await readFile(path.join(output, item.fileName))).equals(pcm)).toBe(true);
  });

  it('repairs the last good PCM frames before publishing after a mid-recording disk error', async () => {
    const service = createService();
    await service.start(request());
    feed(2);
    const file = store.audioPath('rec-1');
    await vi.waitFor(async () => expect((await stat(file)).size).toBe(WAV_HEADER_BYTES + 384000));
    const probe = await open(file, 'r');
    const proto = Object.getPrototypeOf(probe);
    await probe.close();
    const write = vi.spyOn(proto, 'write').mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }));
    try {
      feed(1);
      await service.stop();
      expect(write).toHaveBeenCalled();
    } finally { write.mockRestore(); }
    const item = (await settle(service, s => s.recordings[0]?.status !== 'encoding')).recordings[0];
    if (item.status === 'failed' || item.status === 'interrupted') {
      expect((await stat(file)).size).toBe(WAV_HEADER_BYTES + 384000);
      return;
    }
    const wav = await readFile(path.join(output, item.fileName));
    const header = parseWavHeader(wav)!;
    console.log('mid-write ENOSPC', JSON.stringify({ status: item.status, claimedMs: item.durationMs, actualMs: (wav.length - WAV_HEADER_BYTES) / 192, header: header.dataBytesInHeader }));
    expect(header.dataBytesInHeader).toBe(wav.length - WAV_HEADER_BYTES);
    expect(item.durationMs).toBe(2000);
  });

  it('interrupts a pending encode on shutdown and clears the partial before retrying', async () => {
    const { partialFileName } = await import('../../electron/main/audio-recorder/finalize');
    const first = createService(new RecordingFinalizer({ run: async (_tool, args, limits) => {
      await writeFile(args.at(-1)!, 'unfinished');
      if (!limits.signal?.aborted) await new Promise(resolve => limits.signal!.addEventListener('abort', resolve, { once: true }));
      return { aborted: true } as never;
    } }));
    await first.start(request({ format: 'flac' }));
    feed(2);
    await first.stop();
    const partial = path.join(output, partialFileName('rec-1'));
    await vi.waitFor(async () => expect(await readFile(partial, 'utf8')).toBe('unfinished'));
    await first.shutdown();
    expect(await readdir(output)).toEqual([]);
    // The next run may also find a partial left behind by a hard kill.
    await writeFile(partial, 'stale');
    const second = createService();
    await second.initialize();
    expect(second.snapshot().recordings[0]).toMatchObject({ status: 'interrupted', durationMs: 2000 });
    expect(await readdir(output)).toEqual([]);
    expect((await stat(store.audioPath('rec-1'))).size).toBe(384044);
  });

  it.runIf(process.platform === 'win32').each(['wav', 'mp3', 'flac', 'm4a', 'opus'] as const)('repairs and decodes %s using the real bundled tools', async format => {
    const { MediaRuntime } = await import('../../electron/main/media-converter/engine/runtime');
    const { spawnSync } = await import('node:child_process');
    ffmpeg = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(root, 'work'), platform: process.platform });
    const first = createService();
    await first.start(request({ format, channels: 1 }));
    const samples = Float32Array.from({ length: 9600 }, (_, i) => 0.25 * Math.sin(Math.floor(i / 2) * Math.PI / 24));
    const tone = () => { for (let i = 0; i < 10; i++) { clock += 100; source.blockListener!({ samples, sampleRate: 48000, channels: 2 }); } };
    tone();
    first.pause(); clock += 60_000; first.resume();
    tone();
    await first.shutdown();
    const original = (await readFile(store.audioPath('rec-1'))).subarray(WAV_HEADER_BYTES);
    const second = createService();
    await second.initialize();
    second.recover('rec-1');
    await vi.waitFor(() => expect(second.snapshot().recordings[0]?.status).toBe('done'), { timeout: 15000 });
    const file = second.publishedPath('rec-1')!;
    const result = spawnSync(path.resolve('build/subtitle-studio-resources/transcription/win-x64/media/ffmpeg.exe'),
      ['-nostdin', '-loglevel', 'error', '-xerror', '-i', file, '-f', 's16le', '-'], { windowsHide: true });
    expect(result.status, result.stderr?.toString()).toBe(0);
    const ms = result.stdout.length / 96;
    console.log('decoded', format, ms, 'ms');
    expect(Math.abs(ms - 2000)).toBeLessThan(50);
    expect(result.stdout.some(value => value !== 0)).toBe(true);
    if (format === 'wav' || format === 'flac') expect(result.stdout.equals(original)).toBe(true);
    expect(await readdir(output)).toEqual([path.basename(file)]);
  }, 30000);

  it('reconciles three hours of 100 ms blocks at the duration limit without multi-GB disk writes', async () => {
    let bytes = 0;
    const fake = {
      get dataBytes() { return bytes; }, error: null,
      append: (buf: Buffer) => { bytes += buf.length; return true; },
      patchHeader: async () => {}, close: async () => {},
    };
    const create = vi.spyOn(Spool, 'create').mockResolvedValue(fake as unknown as Spool);
    const fakeFinalizer = new RecordingFinalizer(ffmpeg);
    vi.spyOn(fakeFinalizer, 'run').mockImplementation(async () => ({ filePath: path.join(output, 'test.wav'), sizeBytes: bytes + WAV_HEADER_BYTES }));
    const service = createService(fakeFinalizer);
    try {
      await service.start(request({ maxDurationMin: 180 }));
      const block = { samples: new Float32Array(9600).fill(0.125), sampleRate: 48000, channels: 2 };
      for (let i = 1; i <= 108000; i++) {
        clock += 100;
        source.blockListener!(block);
        if (i % 12000 === 0) {
          expect(bytes).toBe(i * 19200);
          expect(levels.at(-1)?.recordedMs).toBe(i * 100);
          levels.length = 0;
          if (i < 108000) { service.pause(); clock += 12500; service.resume(); }
        }
      }
      const item = (await settle(service, s => s.recordings[0]?.status === 'done')).recordings[0];
      expect(item).toMatchObject({ durationMs: 10800000, autoStop: 'duration' });
      console.log('3h PCM bytes', bytes, 'duration', item.durationMs);
    } finally { create.mockRestore(); await service.shutdown(); }
  }, 90000);
});
