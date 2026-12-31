import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenRecorderError } from '../../electron/main/screen-recorder/errors';
import type { Acquired, ScreenCapture } from '../../electron/main/screen-recorder/host';
import { saveRecording } from '../../electron/main/screen-recorder/save';
import { ScreenRecorderService, type ServiceDependencies } from '../../electron/main/screen-recorder/service';
import { ScreenStore } from '../../electron/main/screen-recorder/store';
import { MediaRuntimeError } from '../../electron/main/media-converter/engine/runtime';
import { SCREEN_SHORTCUTS, type ScreenSnapshot, type ScreenStart } from '../../src/screen-recorder/contract';

const request: ScreenStart = { sourceId: 'screen:1:0', region: null, systemSound: true, microphoneId: null, resolution: 'source', fps: 30, quality: 'standard', countdown: 0, minimize: false, stopAfter: 0, controls: null, namePrefix: '录屏' };
const source = { id: 'screen:1:0', name: 'Display' };
const exists = (file: string) => access(file).then(() => true, () => false);

class FakeCapture implements ScreenCapture {
  onChunk: ScreenCapture['onChunk'] = null;
  onProgress: ScreenCapture['onProgress'] = null;
  onLost: ScreenCapture['onLost'] = null;
  calls: string[] = [];
  /** Delivered while stopping, as the last seconds are. */
  tail = 'end';
  acquired: () => Promise<Acquired> = async () => ({ width: 1920, height: 1080, container: 'mp4', audio: 'aac' });
  #reject: ((error: Error) => void) | null = null;
  listMicrophones = async () => [];
  acquire() {
    this.calls.push('acquire');
    return Promise.race([this.acquired(), new Promise<never>((_, reject) => { this.#reject = reject; })]);
  }
  begin() { this.calls.push('begin'); }
  pause() { this.calls.push('pause'); }
  resume() { this.calls.push('resume'); }
  mute(muted: boolean) { this.calls.push(muted ? 'mute' : 'unmute'); }
  async stop() { this.calls.push('stop'); if (this.tail) this.feed(this.tail); return 4200; }
  close() { this.#reject?.(new ScreenRecorderError('capture_failed', 'closed')); this.#reject = null; }
  feed(text: string) { this.onChunk?.(Buffer.from(text)); }
}

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'fk-screen-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function setup(change: Partial<ServiceDependencies> = {}) {
  const capture = new FakeCapture();
  const store = new ScreenStore(path.join(root, 'sessions'));
  const keys = new Map<string, () => void>();
  const snapshots: ScreenSnapshot[] = [];
  let count = 0;
  const output = path.join(root, 'out');
  const abort = { status: 'closed', exitCode: 0, signal: null, aborted: false, timedOut: false, outputExceeded: false, stdout: Buffer.from('4.2\n'), stderr: Buffer.alloc(0) };
  /** ffmpeg that copies the file, as `-c copy` nearly does. */
  const runtime = { run: vi.fn(async (tool: string, args: readonly string[]) => {
    if (tool === 'ffmpeg') await writeFile(args.at(-1)!.slice(5), await readFile(args[args.indexOf('-i') + 1].slice(5)));
    return abort as any;
  }) };
  const window = { minimize: vi.fn(() => true), restore: vi.fn() };
  const deps: ServiceDependencies = {
    capture, store, window, outputDirectory: () => ({ path: output, isDefault: true }), screenAccess: () => 'granted',
    save: (file, journal, signal) => saveRecording(runtime, file, journal, async () => 1e12, signal),
    startKeys: () => ({ start: { accelerator: 'Ctrl+Alt+Shift+R', active: true }, region: null }), shortcuts: { register: (key, run) => { keys.set(key, run); return true; }, unregister: key => { keys.delete(key); } },
    power: { start: () => 7, stop: vi.fn() }, freeBytes: async () => 1e12, newId: () => `rec-${++count}`, now: () => Date.UTC(2026, 11, 30, 4) + count * 1000,
    sleep: async () => undefined, emit: snapshot => snapshots.push(snapshot), emitProgress: vi.fn(), log: vi.fn(), ...change,
  };
  const service = new ScreenRecorderService(deps);
  const saved = (status = 'done') => vi.waitFor(() => { const item = service.snapshot().recordings[0]; expect(item?.status).toBe(status); return item; });
  return { capture, store, keys, snapshots, output, runtime, window, deps, service, saved };
}

describe('screen recorder service', () => {
  it('restores a window minimized before drawing without minimizing it again', async () => {
    const { service, window } = setup();
    await service.start({ ...request, minimize: true }, source, null, true);
    expect(window.minimize).not.toHaveBeenCalled();
    expect(window.restore).not.toHaveBeenCalled();
    await service.discard();
    expect(window.restore).toHaveBeenCalledOnce();
  });

  it('writes the pieces in order, saves the file and drops the capture', async () => {
    const { capture, service, saved, store, output, deps, keys } = setup();
    await service.start(request, source, null);
    expect(service.snapshot()).toMatchObject({ phase: 'recording', active: { width: 1920, fps: 30, microphone: null }, shortcuts: SCREEN_SHORTCUTS });
    capture.feed('one '); capture.feed('two ');
    await service.stop();
    const item = await saved();
    expect(item).toMatchObject({ durationMs: 4200, sizeBytes: 11, hasSound: true, fileAvailable: true, warning: null });
    expect(await readFile(path.join(output, item.fileName), 'utf8')).toBe('one two end');
    expect(await exists(store.capture({ id: 'rec-1', container: 'mp4' }))).toBe(false);
    expect(deps.power.stop).toHaveBeenCalledWith(7);
    expect(keys.size).toBe(0);
    expect(service.snapshot()).toMatchObject({ phase: 'idle', activeId: null });
  });

  it('never replaces a file that has the same name', async () => {
    const { capture, service, saved, output } = setup({ now: () => 1_800_000_000_000 });
    for (const text of ['first', 'second']) {
      capture.tail = text;
      await service.start(request, source, null);
      await service.stop();
      await saved();
      await vi.waitFor(() => expect(service.snapshot().recordings.every(item => item.status === 'done')).toBe(true));
    }
    const names = service.snapshot().recordings.map(item => item.fileName).sort();
    expect(new Set(names).size).toBe(2);
    expect((await Promise.all(names.map(name => readFile(path.join(output, name), 'utf8')))).sort()).toEqual(['first', 'second']);
  });

  it('counts down, leaves the screen before it begins and comes back afterwards', async () => {
    const { capture, service, snapshots, window, saved } = setup();
    window.minimize.mockImplementation(() => { expect(capture.calls).not.toContain('begin'); return true; });
    await service.start({ ...request, countdown: 3, minimize: true }, source, null);
    expect(snapshots.filter(s => s.phase === 'countdown').map(s => s.countdown)).toEqual([3, 2, 1]);
    expect(window.minimize).toHaveBeenCalledOnce();
    expect(window.restore).not.toHaveBeenCalled();
    await service.stop();
    expect(window.restore).toHaveBeenCalledOnce();
    await saved();
  });

  it('leaves a window alone that was already out of sight', async () => {
    const { service, window } = setup();
    window.minimize.mockReturnValue(false);
    await service.start({ ...request, minimize: true }, source, null);
    await service.discard();
    expect(window.restore).not.toHaveBeenCalled();
  });

  it.each([['while the capture opens', true], ['during the countdown', false]])('can be called off %s without a trace', async (_name, early) => {
    let tick!: () => void;
    const { capture, service, store } = setup({ sleep: () => new Promise(resolve => { tick = resolve; }) });
    if (early) capture.acquired = () => new Promise(() => undefined);
    const starting = service.start({ ...request, countdown: 3 }, source, null);
    await vi.waitFor(() => expect(service.snapshot().phase).toBe(early ? 'starting' : 'countdown'));
    await service.stop();
    if (!early) tick();
    await starting;
    expect(service.snapshot()).toMatchObject({ phase: 'idle', recordings: [] });
    expect(await store.list()).toEqual([]);
    expect(capture.calls).not.toContain('begin');
  });

  it('says so when the picture is lost during the countdown', async () => {
    let tick!: () => void;
    const { capture, service } = setup({ sleep: () => new Promise(resolve => { tick = resolve; }) });
    const starting = service.start({ ...request, countdown: 3 }, source, null);
    await vi.waitFor(() => expect(service.snapshot().phase).toBe('countdown'));
    capture.onLost!();
    tick();
    await expect(starting).rejects.toMatchObject({ code: 'source_ended' });
    expect(service.snapshot().phase).toBe('idle');
  });

  it('keeps a refusal apart from other failures and stays usable', async () => {
    const { capture, service } = setup();
    capture.acquired = async () => { throw new ScreenRecorderError('sound_denied', 'no'); };
    await expect(service.start(request, source, null)).rejects.toMatchObject({ code: 'sound_denied' });
    capture.acquired = async () => ({ width: 2, height: 2, container: 'mp4', audio: null });
    await service.start(request, source, null);
    await expect(service.start(request, source, null)).rejects.toMatchObject({ code: 'busy' });
    expect(service.snapshot().phase).toBe('recording');
  });

  it('pauses and stops by the shortcuts', async () => {
    const { capture, service, keys, saved } = setup();
    await service.start(request, source, null);
    keys.get(SCREEN_SHORTCUTS.pause)!();
    expect(service.snapshot().phase).toBe('paused');
    expect(() => service.pause()).toThrow();
    keys.get(SCREEN_SHORTCUTS.pause)!();
    expect(service.snapshot().phase).toBe('recording');
    keys.get(SCREEN_SHORTCUTS.stop)!();
    await saved();
    expect(capture.calls).toEqual(['acquire', 'begin', 'pause', 'resume', 'stop']);
  });

  it('reports a key another program holds', async () => {
    const { service } = setup({ shortcuts: { register: key => key !== SCREEN_SHORTCUTS.stop, unregister: () => undefined } });
    await service.start(request, source, null);
    expect(service.snapshot().shortcuts).toEqual({ stop: null, pause: SCREEN_SHORTCUTS.pause, start: { accelerator: 'Ctrl+Alt+Shift+R', active: true }, region: null });
  });

  it('saves what there is when the source ends', async () => {
    const { capture, service, saved } = setup();
    await service.start(request, source, null);
    capture.feed('half');
    capture.onLost!();
    expect(await saved()).toMatchObject({ warning: 'source_ended', fileAvailable: true });
  });

  it('stops while saving still fits on the disk', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let free = 1e12;
      const { capture, service, saved } = setup({ freeBytes: async () => free });
      await service.start(request, source, null);
      capture.feed('x');
      free = 1024 ** 3;
      await vi.advanceTimersByTimeAsync(5000);
      await vi.waitFor(() => expect(service.snapshot().lowDisk).toBe(true));
      free = 200 * 1024 ** 2;
      await vi.advanceTimersByTimeAsync(5000);
      expect(await saved()).toMatchObject({ warning: 'disk_space_low' });
    } finally { vi.useRealTimers(); }
  });

  it('refuses to begin on a full disk and leaves nothing behind', async () => {
    const { service, store } = setup({ freeBytes: async () => 1024 });
    await expect(service.start(request, source, null)).rejects.toMatchObject({ code: 'disk_space_low' });
    expect(await store.list()).toEqual([]);
  });

  it('ends by itself at the chosen length, and pauses do not count', async () => {
    const { capture, service, saved } = setup();
    const progress = (recordedMs: number) => capture.onProgress!({ recordedMs, system: 0, microphone: null, systemLost: false, microphoneLost: false, slowedTo: null, capturedFps: 30, captureSlow: false });
    await service.start({ ...request, stopAfter: 5 }, source, null);
    expect(service.snapshot().active).toMatchObject({ stopAfterMs: 300_000 });
    progress(299_900);
    expect(service.snapshot().phase).toBe('recording');
    progress(300_000); progress(300_100);
    expect(await saved()).toMatchObject({ warning: null });
    expect(capture.calls.filter(call => call === 'stop')).toHaveLength(1);
  });

  it('says so when the encoder was too slow, and more clearly when picture is missing', async () => {
    const { capture, service, saved, runtime } = setup();
    const lengths = (picture: string) => Buffer.from(JSON.stringify({ format: { duration: '20.0' }, streams: [{ codec_type: 'audio', duration: '20.0' }, { codec_type: 'video', duration: picture }] }));
    const usual = runtime.run.getMockImplementation()!;
    let picture = '19.9';
    runtime.run.mockImplementation(async (tool, args) => { const result = await usual(tool, args); return tool === 'ffprobe' ? { ...result, stdout: lengths(picture) } : result; });
    const record = async (slowedTo: number | null) => {
      await service.start(request, source, null);
      capture.onProgress!({ recordedMs: 1000, system: 0, microphone: null, systemLost: false, microphoneLost: false, slowedTo, capturedFps: 30, captureSlow: false });
      capture.onProgress!({ recordedMs: 2000, system: 0, microphone: null, systemLost: false, microphoneLost: false, slowedTo: null, capturedFps: 30, captureSlow: false });
      await service.stop();
      const { id, warning, durationMs } = await saved();
      await service.remove(id);
      return { warning, durationMs };
    };
    expect(await record(null)).toEqual({ warning: null, durationMs: 20_000 });
    expect(await record(30)).toEqual({ warning: 'frames_reduced', durationMs: 20_000 });
    picture = '4.7';
    expect(await record(null)).toMatchObject({ warning: 'picture_incomplete' });
    expect(await record(30)).toMatchObject({ warning: 'picture_incomplete' });
  });

  it('mentions a slow capture only when it lasted, and never instead of something graver', async () => {
    const { capture, service, saved, runtime } = setup();
    const record = async (slowSeconds: number, seconds: number, slowedTo: number | null = null) => {
      await service.start(request, source, null);
      for (let at = 1; at <= seconds; at++) capture.onProgress!({ recordedMs: at * 1000, system: 0, microphone: null, systemLost: false, microphoneLost: false, slowedTo, capturedFps: 20, captureSlow: at <= slowSeconds });
      await service.stop();
      const { id, warning } = await saved();
      await service.remove(id);
      return warning;
    };
    expect(await record(4, 8)).toBeNull();
    expect(await record(6, 60)).toBeNull();
    expect(await record(8, 20)).toBe('capture_slow');
    expect(await record(8, 20, 30)).toBe('frames_reduced');
    runtime.run.mockRejectedValue(new MediaRuntimeError('runtime_missing', 'none'));
    expect(await record(8, 20)).toBe('runtime_unavailable');
  });

  it('mutes only a microphone that is recorded, and starts the next one open', async () => {
    const { capture, service } = setup();
    await service.start(request, source, null);
    expect(() => service.mute(true)).toThrow();
    await service.discard();
    await service.start({ ...request, microphoneId: 'default' }, source, '');
    service.mute(true);
    expect(service.snapshot().active).toMatchObject({ microphone: '', microphoneMuted: true });
    service.mute(false);
    service.mute(true);
    await service.discard();
    expect(capture.calls.filter(call => call.endsWith('mute'))).toEqual(['mute', 'unmute', 'mute']);
    expect(() => service.mute(false)).toThrow();
    await service.start({ ...request, microphoneId: 'default' }, source, '');
    expect(service.snapshot().active).toMatchObject({ microphoneMuted: false });
  });

  it('renames the saved file, never over another one, and still knows it afterwards', async () => {
    const { service, saved, output } = setup();
    await service.start(request, source, null);
    await service.stop();
    const { id, fileName } = await saved();
    await writeFile(path.join(output, 'taken.mp4'), 'mine');
    await expect(service.rename(id, 'taken')).rejects.toMatchObject({ code: 'name_taken' });
    await expect(service.rename(id, ' .. ')).rejects.toMatchObject({ code: 'invalid_request' });
    expect(await readFile(path.join(output, 'taken.mp4'), 'utf8')).toBe('mine');
    expect(await service.rename(id, 'demo: one/two')).toBe('demo one two.mp4');
    expect(service.snapshot().recordings[0]).toMatchObject({ fileName: 'demo one two.mp4', fileAvailable: true });
    expect(await exists(path.join(output, fileName))).toBe(false);
    const move = vi.fn(async () => undefined);
    const again = setup();
    await again.service.initialize();
    await again.service.trash(id, move);
    expect(move).toHaveBeenCalledWith(path.join(output, 'demo one two.mp4'));
    expect(again.service.snapshot().recordings).toEqual([]);
  });

  it('does not rename a file that was replaced', async () => {
    const { service, saved, output } = setup();
    await service.start(request, source, null);
    await service.stop();
    const { id, fileName } = await saved();
    await writeFile(path.join(output, fileName), 'someone else wrote this');
    await expect(service.rename(id, 'new')).rejects.toMatchObject({ code: 'file_changed' });
    expect(await exists(path.join(output, 'new.mp4'))).toBe(false);
  });

  it('discards without saving', async () => {
    const { capture, service, store, runtime } = setup();
    await service.start(request, source, null);
    capture.feed('secret');
    await service.discard();
    expect(await store.list()).toEqual([]);
    expect(runtime.run).not.toHaveBeenCalled();
    expect(service.snapshot().recordings).toEqual([]);
  });

  it('offers a recording the last run left and saves it into the folder chosen now', async () => {
    const first = setup();
    await first.service.start(request, source, null);
    first.capture.feed('before the crash');
    await vi.waitFor(async () => expect((await stat(first.store.capture({ id: 'rec-1', container: 'mp4' }))).size).toBe(16));
    // No goodbye: the process is gone.
    const second = setup();
    await second.service.initialize();
    expect(second.service.snapshot().recordings[0]).toMatchObject({ status: 'interrupted', fileAvailable: false });
    await second.service.recover('rec-1');
    const item = await second.saved();
    expect(await readFile(path.join(second.output, item.fileName), 'utf8')).toBe('before the crash');
  });

  it('finds a capture whose journal is damaged', async () => {
    const first = setup();
    await first.service.start(request, source, null);
    first.capture.feed('data');
    await vi.waitFor(async () => expect((await first.store.captured('rec-1'))?.bytes).toBe(4));
    await writeFile(path.join(first.store.directory('rec-1'), 'journal.json'), '{');
    const second = setup();
    await second.service.initialize();
    await second.service.recover('rec-1');
    expect(await second.saved()).toMatchObject({ fileAvailable: true });
  });

  it('ends a running recording when the application quits and saves it next time', async () => {
    const first = setup();
    await first.service.start(request, source, null);
    first.capture.feed('some ');
    await first.service.shutdown();
    expect(first.runtime.run).not.toHaveBeenCalled();
    const second = setup();
    await second.service.initialize();
    const item = await second.saved();
    expect(item).toMatchObject({ durationMs: 4200, warning: null });
    expect(await readFile(path.join(second.output, item.fileName), 'utf8')).toBe('some end');
  });

  it('keeps the capture when saving fails, and tries again', async () => {
    let broken = true;
    const base = setup();
    const { capture, service, saved, store } = setup({ save: (...args) => broken ? Promise.reject(new ScreenRecorderError('output_dir_unwritable', 'no')) : base.deps.save(...args) });
    await service.start(request, source, null);
    capture.feed('kept');
    await service.stop();
    expect(await saved('failed')).toMatchObject({ failure: 'output_dir_unwritable' });
    expect(await store.captured('rec-1')).not.toBeNull();
    broken = false;
    await service.recover('rec-1');
    expect(await saved()).toMatchObject({ failure: null });
  });

  it('saves the raw capture when the media tools are missing', async () => {
    const { capture, runtime, service, saved } = setup();
    runtime.run.mockRejectedValue(new MediaRuntimeError('runtime_missing', 'none'));
    await service.start(request, source, null);
    capture.feed('raw ');
    await service.stop();
    expect(await saved()).toMatchObject({ warning: 'runtime_unavailable', durationMs: 4200, sizeBytes: 7 });
  });

  it('moves only the file it saved to the trash', async () => {
    const { service, saved, output } = setup();
    await service.start(request, source, null);
    await service.stop();
    const { id, fileName } = await saved();
    const move = vi.fn(async () => undefined);
    const file = path.join(output, fileName);
    await writeFile(file, 'someone else wrote this');
    await expect(service.trash(id, move)).rejects.toMatchObject({ code: 'file_changed' });
    expect(move).not.toHaveBeenCalled();
    await rm(file);
    await expect(service.file(id)).rejects.toMatchObject({ code: 'not_found' });
    expect(service.snapshot().recordings[0].fileAvailable).toBe(false);
  });

  it('keeps the thirty newest records and every unfinished one, and no file goes with a record', async () => {
    const { service, store, output } = setup();
    const journal = { version: 1 as const, container: 'mp4' as const, audio: 'aac' as const, width: 2, height: 2, durationMs: 1, sourceName: '', outputDirectory: output, sizeBytes: 1, failure: null, warning: null };
    for (let i = 0; i < 31; i++) await store.create({ ...journal, id: 'old-' + i, state: 'published', createdAt: i, savedAt: i, baseName: 'old' + i, publishedPath: path.join(output, `old${i}.mp4`) });
    await store.create({ ...journal, id: 'cut', state: 'recording', createdAt: 0, baseName: 'cut', publishedPath: null });
    await writeFile(store.capture({ id: 'cut', container: 'mp4' }), 'x');
    await service.initialize();
    await service.start(request, source, null);
    await service.stop();
    await vi.waitFor(() => expect(service.snapshot().recordings.filter(item => item.status === 'done')).toHaveLength(30));
    expect(service.snapshot().recordings.some(item => item.id === 'cut')).toBe(true);
    expect(await service.clearFinished()).toBe(30);
    expect(service.snapshot().recordings.map(item => item.id)).toEqual(['cut']);
  });
});
