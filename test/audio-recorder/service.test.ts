import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RECORDER_LIMITS, type LevelEvent, type RecorderSnapshot, type ShortcutsState, type StartRequest } from '../../src/audio-recorder/contract';
import { FinalizeError, RecordingFinalizer, type FfmpegRunner } from '../../electron/main/audio-recorder/finalize';
import type { PcmBlock } from '../../electron/main/audio-recorder/pcm';
import { RecorderError, RecorderService, recordingBaseName } from '../../electron/main/audio-recorder/service';
import type { PcmFrameSource, SourceEndReason, SourceOrigin, SourceStart } from '../../electron/main/audio-recorder/source';
import { SessionStore } from '../../electron/main/audio-recorder/store';
import { Spool } from '../../electron/main/audio-recorder/spool';
import { parseWavHeader, WAV_HEADER_BYTES } from '../../electron/main/audio-recorder/wav';

class FakeSource implements PcmFrameSource {
  blockListener: ((block: PcmBlock) => void) | null = null;
  endListener: ((reason: SourceEndReason) => void) | null = null;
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

const SHORTCUTS: ShortcutsState = {
  enabled: true,
  bindings: {
    start: { accelerator: 'Ctrl+Alt+R', status: 'active' }, pause: { accelerator: 'Ctrl+Alt+P', status: 'active' },
    stop: { accelerator: 'Ctrl+Alt+S', status: 'active' }, discard: { accelerator: 'Ctrl+Alt+D', status: 'unavailable' },
  },
};

function createService(finalizer = new RecordingFinalizer({ run: (tool, args, limits) => ffmpeg.run(tool, args, limits) }), heartbeatMs?: number) {
  return new RecorderService({
    heartbeatMs,
    source, store, finalizer, outputDirectory: () => ({ path: output, isDefault: false }),
    shortcuts: () => SHORTCUTS,
    power: { start: () => 7, stop: () => undefined },
    now: () => clock, epoch: () => new Date(2026, 11, 12, 16, 45, 12).getTime(),
    freeDiskBytes: async () => free, newId: () => `rec-${++counter}`, sleep: async () => undefined,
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

  it('a stop while starting cancels the start and saves nothing', async () => {
    let release!: () => void;
    source.startGate = new Promise<void>(resolve => { release = resolve; });
    const service = createService();
    const starting = service.start(request());
    await new Promise(resolve => setTimeout(resolve, 20));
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
    const spool = await Spool.create(store.audioPath(id), { sampleRate: 48_000, channels: 2 });
    spool.append(Buffer.alloc(48_000 * 4 * 3));
    await spool.flush();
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