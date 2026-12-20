import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

class Track extends EventTarget {
  constructor(readonly deviceId: string) { super(); }
  label = 'External Mic';
  muted = false;
  readyState = 'live';
  stop() { this.readyState = 'ended'; }
  getSettings() { return { deviceId: this.deviceId }; }
  disconnect() { this.stop(); this.dispatchEvent(new Event('ended')); }
}

async function capture(denySystem = false) {
  const timers: Array<() => void> = [];
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } });
  const masks: number[] = [];
  const pins: string[] = [];
  const tracks: Track[] = [];
  const video = new Track('never captured');
  let command!: (data: object) => void;
  const bridge = {
    onCommand(fn: typeof command) { command = fn; },
    ready: vi.fn(), started: vi.fn(), ended: vi.fn(), failed: vi.fn(),
  };
  const stream = (id: string) => {
    const next = new Track(id);
    tracks.push(next);
    return { getAudioTracks: () => [next], getVideoTracks: () => [video], getTracks: () => [next] };
  };
  let replacement = 'mic-A';
  const devices = Object.assign(new EventTarget(), {
    enumerateDevices: async () => ['default', 'mic-A'].map(deviceId => ({ deviceId, kind: 'audioinput', groupId: 'pair' })),
    getUserMedia: async (request: { audio: { deviceId: { exact: string } } }) => {
      pins.push(request.audio.deviceId.exact);
      return stream(replacement);
    },
    getDisplayMedia: async () => {
      if (denySystem) throw new DOMException('refused', 'NotAllowedError');
      return stream('system');
    },
  });
  runInNewContext(readFileSync(new URL('../../public/audio-recorder-host.js', import.meta.url), 'utf8'), {
    window: { recorderHost: bridge }, navigator: { mediaDevices: devices }, DOMException,
    setTimeout: (fn: () => void) => { timers.push(fn); },
    AudioContext: class {
      sampleRate = 48000;
      createGain = node;
      createMediaStreamSource = node;
      audioWorklet = { addModule: async () => undefined };
      async close() {}
      async resume() {}
    },
    AudioWorkletNode: class {
      port = { postMessage: (mask: number) => masks.push(mask) };
      connect() {}
      disconnect() {}
    },
    MediaStream: class {},
  });
  command({ type: 'start', dual: true, inputId: 'default', restrictOwnAudio: true });
  await vi.waitFor(() => expect(bridge.started.mock.calls.length + bridge.failed.mock.calls.length).toBe(1));
  return { bridge, tracks, masks, video, pins, command, timers, replace(id: string) { replacement = id; } };
}

it('forwards both gate boundaries to the connected worklet and ignores a delayed gate', async () => {
  const session = await capture();
  session.command({ type: 'gate', paused: true, epoch: 1 });
  session.command({ type: 'gate', paused: false, epoch: 2 });
  session.command({ type: 'gate', paused: true, epoch: 1 });
  expect(session.masks.slice(-2)).toEqual([{ paused: true, epoch: 1 }, { paused: false, epoch: 2 }]);
  session.command({ type: 'stop' });
});

it('reconnects the pinned input only, leaves system capture alive and releases both on stop', async () => {
  const session = await capture();
  expect(session.video.readyState).toBe('ended');
  const [mic, system] = session.tracks;
  mic.disconnect();
  expect(session.masks.at(-1)).toBe(2);
  expect(system.readyState).toBe('live');
  session.timers.shift()!();
  await vi.waitFor(() => expect(session.masks.at(-1)).toBe(0));
  expect(session.pins).toEqual(['mic-A', 'mic-A']);
  system.disconnect();
  expect(session.masks.at(-1)).toBe(1);
  session.timers.shift()!();
  await vi.waitFor(() => expect(session.masks.at(-1)).toBe(0));
  expect(session.bridge.ended).not.toHaveBeenCalled();
  session.command({ type: 'stop' });
  expect(session.tracks.every(t => t.readyState === 'ended')).toBe(true);
});

it('refuses a substituted endpoint even if getUserMedia resolves and pads only the bad leg', async () => {
  const session = await capture();
  session.replace('other');
  session.tracks[0].disconnect();
  session.timers.shift()!();
  await vi.waitFor(() => expect(session.tracks[2]?.readyState).toBe('ended'));
  expect(session.tracks[1].readyState).toBe('live');
  expect(session.masks.at(-1)).toBe(2);
  expect(session.bridge.ended).not.toHaveBeenCalled();
  session.command({ type: 'stop' });
});

it('does not retain the open microphone if system capture is denied', async () => {
  const session = await capture(true);
  expect(session.bridge.failed).toHaveBeenCalledWith('System:NotAllowedError');
  expect(session.bridge.started).not.toHaveBeenCalled();
  expect(session.tracks[0].readyState).toBe('ended');
});
