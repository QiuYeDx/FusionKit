import { describe, expect, it, vi } from 'vitest';
import { RECORDER_CHANNELS } from '../../src/audio-recorder/channels';
import { RECORDER_METHODS, registerRecorderIpc, toRecorderErrorCode, type RecorderHandlers } from '../../electron/main/audio-recorder/ipc';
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
