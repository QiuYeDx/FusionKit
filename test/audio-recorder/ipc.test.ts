import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RECORDER_CHANNELS } from '../../src/audio-recorder/channels';
import { RECORDER_METHODS, createRecorderHandlers, registerRecorderIpc, toRecorderErrorCode, type RecorderHandlers } from '../../electron/main/audio-recorder/ipc';
import { RecorderError } from '../../electron/main/audio-recorder/service';
import { createAudioRecorderApi } from '../../electron/preload/audio-recorder-api';
import { assertLegacyAudioRecorderChannelAllowed } from '../../electron/preload/audio-recorder-channel-policy';

type Handler = (event: unknown, input: unknown) => Promise<any>;
function fakeIpc() {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    ipc: { handle: (channel: string, handler: Handler) => { handlers.set(channel, handler); }, removeHandler: (channel: string) => { handlers.delete(channel); } },
  };
}
const silent = () => undefined;
const fakeHandlers = (): RecorderHandlers => Object.fromEntries(RECORDER_METHODS.map(method => [method, vi.fn(async () => ({}))])) as unknown as RecorderHandlers;

describe('audio recorder IPC', () => {
  it('registers every channel and answers platform_unsupported without handlers', async () => {
    const { ipc, handlers } = fakeIpc();
    registerRecorderIpc({ ipc: ipc as never, handlers: null, trust: () => true, log: silent });
    expect(handlers.size).toBe(RECORDER_METHODS.length);
    expect(await handlers.get(RECORDER_CHANNELS.getSnapshot)!({}, {})).toEqual({ ok: false, error: { code: 'platform_unsupported' } });
  });

  it('refuses an untrusted sender and an invalid request before any handler runs', async () => {
    const { ipc, handlers } = fakeIpc();
    const impl = fakeHandlers();
    let trusted = false;
    registerRecorderIpc({ ipc: ipc as never, handlers: impl, trust: () => trusted, log: silent });
    expect(await handlers.get(RECORDER_CHANNELS.stop)!({}, {})).toEqual({ ok: false, error: { code: 'invalid_request' } });
    trusted = true;
    expect(await handlers.get(RECORDER_CHANNELS.testInput)!({}, { inputId: '' })).toMatchObject({ ok: false });
    expect(await handlers.get(RECORDER_CHANNELS.testInput)!({}, { inputId: 'default', video: true })).toMatchObject({ ok: false });
    const { defaultPreferences } = await import('../../electron/main/audio-recorder/settings');
    const preferences = defaultPreferences();
    expect(await handlers.get(RECORDER_CHANNELS.syncPreferences)!({}, {
      ...preferences, start: { ...preferences.start, inputId: 'forbidden' },
    })).toEqual({ ok: false, error: { code: 'invalid_request' } });
    expect(await handlers.get(RECORDER_CHANNELS.remove)!({}, { id: 'x', path: 'C:/x' })).toEqual({ ok: false, error: { code: 'invalid_request' } });
    expect(await handlers.get(RECORDER_CHANNELS.start)!({}, { format: 'mp3', bitrateKbps: 100, excludeOwnAudio: true, preventSleep: true, namePrefix: 'a' })).toEqual({ ok: false, error: { code: 'invalid_request' } });
    for (const method of RECORDER_METHODS) expect(impl[method]).not.toHaveBeenCalled();
  });

  it('maps results and errors, waits for ready, and answers busy after close', async () => {
    const { ipc, handlers } = fakeIpc();
    const impl = fakeHandlers();
    (impl.stop as any).mockRejectedValueOnce(new RecorderError('not_recording', 'no'));
    (impl.pause as any).mockRejectedValueOnce(new Error('boom'));
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const registration = registerRecorderIpc({ ipc: ipc as never, handlers: impl, ready, trust: () => true, log: silent });
    const pending = handlers.get(RECORDER_CHANNELS.resume)!({}, {});
    await Promise.resolve();
    expect(impl.resume).not.toHaveBeenCalled();
    release();
    expect(await pending).toEqual({ ok: true, value: {} });
    expect(await handlers.get(RECORDER_CHANNELS.stop)!({}, {})).toEqual({ ok: false, error: { code: 'not_recording' } });
    expect(await handlers.get(RECORDER_CHANNELS.pause)!({}, {})).toEqual({ ok: false, error: { code: 'unknown' } });
    registration.close();
    expect(await handlers.get(RECORDER_CHANNELS.resume)!({}, {})).toEqual({ ok: false, error: { code: 'busy' } });
    registration.dispose();
    expect(handlers.size).toBe(0);
  });

  it('turns unknown errors into unknown', () => {
    expect(toRecorderErrorCode(new TypeError('x'), silent)).toBe('unknown');
    expect(toRecorderErrorCode(new RecorderError('disk_space_low', 'x'), silent)).toBe('disk_space_low');
  });
});

describe('audio recorder preload bridge', () => {
  it('invokes the channel of each method, validates events, and refuses the legacy bridge', () => {
    const invoke = vi.fn(async () => ({ ok: true, value: {} }));
    const listeners = new Map<string, (event: unknown, payload: unknown) => void>();
    const api = createAudioRecorderApi({
      invoke,
      on: (channel, listener) => { listeners.set(channel, listener); },
      removeListener: channel => { listeners.delete(channel); },
    }, 'win32');
    expect(api.supported).toBe(true);
    expect(createAudioRecorderApi({ invoke, on: () => undefined, removeListener: () => undefined }, 'linux').supported).toBe(false);
    void api.stop();
    expect(invoke).toHaveBeenCalledWith(RECORDER_CHANNELS.stop, {});
    void api.storageBudget();
    expect(invoke).toHaveBeenCalledWith(RECORDER_CHANNELS.storageBudget, {});
    const marks = { id: 'abc', expected: [10], expectedLabels: ['Intro'], marks: [30], labels: ['Opening'] };
    void api.editMarks(marks);
    expect(invoke).toHaveBeenCalledWith(RECORDER_CHANNELS.editMarks, marks);
    void api.reveal({ id: 'abc' });
    expect(invoke).toHaveBeenCalledWith(RECORDER_CHANNELS.reveal, { id: 'abc' });

    const received: unknown[] = [];
    const off = api.onLevel(level => received.push(level));
    listeners.get(RECORDER_CHANNELS.level)!({}, { nope: true });
    listeners.get(RECORDER_CHANNELS.level)!({}, { recordedMs: 100, peak: [0.5, 0.25], silentMs: 0 });
    expect(received).toEqual([{ recordedMs: 100, peak: [0.5, 0.25], silentMs: 0 }]);
    off();
    expect(listeners.has(RECORDER_CHANNELS.level)).toBe(false);

    expect(() => assertLegacyAudioRecorderChannelAllowed(RECORDER_CHANNELS.start)).toThrow();
    expect(() => assertLegacyAudioRecorderChannelAllowed('audio-recorder-host:pcm')).toThrow();
    expect(() => assertLegacyAudioRecorderChannelAllowed('something-else')).not.toThrow();
  });
});

describe('audio recorder handlers for the list', () => {
  async function setup(published: Record<string, string>, addToConverter: (file: string) => Promise<{ itemId: string; duplicate: boolean } | null> = async () => null) {
    const calls: string[] = [];
    const service = {
      capturing: false,
      publishedPath: (id: string) => published[id] ?? null,
      trashRecording: vi.fn(async (_id: string, _tracks: string[], _trash: (file: string) => Promise<void>) => {}),
      remove: vi.fn(async (id: string) => { calls.push(`remove ${id}`); }),
      clearFinished: vi.fn(async () => 3),
    };
    const preferences = { get: () => ({ a: 1 }), set: vi.fn(async () => undefined) };
    const shell = { openPath: vi.fn(async () => ''), openExternal: vi.fn(async () => undefined), showItemInFolder: vi.fn(), trashItem: vi.fn(async (file: string) => { calls.push(`trash ${path.basename(file)}`); }) };
    const handlers = createRecorderHandlers({
      service: service as never, settings: {} as never, shortcuts: { setEnabled: vi.fn(), setBinding: vi.fn(), reset: vi.fn(), hold: vi.fn() } as never,
      preferences: preferences as never,
      dialog: {} as never, getWindow: () => null, shell, addToConverter, log: silent,
    });
    return { handlers, service, shell, calls, preferences };
  }

  it('does not begin internal or external playback while checking devices or recording', async () => {
    const { service, shell, handlers } = await setup({ one: process.execPath });
    service.capturing = true;
    await expect(handlers.open({ id: 'one' })).rejects.toMatchObject({ code: 'busy' });
    await expect(handlers.listen({ id: 'one' })).rejects.toMatchObject({ code: 'busy' });
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it('locates the new or existing conversion without exposing a path and reports a refusal', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fk-ipc-'));
    try {
      const file = path.join(dir, 'a.mp3');
      await writeFile(file, 'x');
      const add = vi.fn().mockResolvedValueOnce({ itemId: 'a', duplicate: false })
        .mockResolvedValueOnce({ itemId: 'a', duplicate: true }).mockResolvedValue(null);
      const { handlers } = await setup({ one: file }, add);
      for (const duplicate of [false, true]) {
        expect(await handlers.openInConverter({ id: 'one' })).toEqual({ itemId: 'a', duplicate });
      }
      expect(add).toHaveBeenCalledWith(file);
      await expect(handlers.openInConverter({ id: 'one' })).rejects.toMatchObject({ code: 'busy' });
      await expect(handlers.openInConverter({ id: 'missing' })).rejects.toMatchObject({ code: 'not_found' });
      expect(add).toHaveBeenCalledTimes(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('delegates the entire selection to the service and never accepts a renderer path', async () => {
    const { handlers, service, shell } = await setup({});
    await handlers.trashRecording({ id: 'one', tracks: ['input'] });
    expect(service.trashRecording).toHaveBeenCalledWith('one', ['input'], expect.any(Function));
    expect(shell.trashItem).not.toHaveBeenCalled();
    await service.trashRecording.mock.calls[0][2]('verified.wav');
    expect(shell.trashItem).toHaveBeenCalledWith('verified.wav');
  });

  it('trashes nothing for an unknown recording or a file that is gone, and keeps the record', async () => {
    const { handlers, shell, service } = await setup({ gone: path.join(os.tmpdir(), 'fk-never-there.mp3') });
    service.trashRecording.mockRejectedValue(new RecorderError('not_found', 'missing'));
    await expect(handlers.trashRecording({ id: 'nope' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(handlers.trashRecording({ id: 'gone' })).rejects.toMatchObject({ code: 'not_found' });
    expect(shell.trashItem).not.toHaveBeenCalled();
    expect(service.remove).not.toHaveBeenCalled();
  });

  it('answers how many records were cleared', async () => {
    const { handlers } = await setup({});
    expect(await handlers.clearFinished({})).toEqual({ removed: 3 });
  });

  it('writes the preferences only when they changed', async () => {
    const { handlers, preferences } = await setup({});
    await handlers.syncPreferences({ a: 1 } as never);
    expect(preferences.set).not.toHaveBeenCalled();
    await handlers.syncPreferences({ a: 2 } as never);
    expect(preferences.set).toHaveBeenCalledTimes(1);
  });
});
