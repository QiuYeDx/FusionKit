import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { controlsClock, controlsRate, menuEntries, placeControls, recordedArea, type ControlsState } from '../../electron/main/screen-recorder/controls';
import { captureErrorCode } from '../../electron/main/screen-recorder/host';
import { regionOnDisplay, regionOnOverlay } from '../../electron/main/screen-recorder/region';
import { saveArgs } from '../../electron/main/screen-recorder/save';
import { assertLegacyScreenRecorderChannelAllowed, createScreenRecorderApi } from '../../electron/preload/screen-recorder-api';
import { SCREEN_CONTROLS_CHANNELS, SCREEN_HOST_CHANNELS, SCREEN_METHODS, SCREEN_REGION_CHANNELS } from '../../src/screen-recorder/channels';
import { DEFAULT_REGION_KEY, DEFAULT_START_KEY, MAX_VIDEO_BITS, outputSize, quickStartSchema, SCREEN_SHORTCUTS, screenStartSchema, videoBitsPerSecond, type ScreenStart } from '../../src/screen-recorder/contract';
import { sanitizeScreenPreferences } from '../../src/store/tools/media/useScreenRecorderPreferences';

const start: ScreenStart = { sourceId: 'screen:1:0', region: null, systemSound: true, microphoneId: null, resolution: 'source', fps: 30, quality: 'standard', countdown: 3, minimize: true, stopAfter: 0, controls: null, namePrefix: '录屏' };

describe('screen recorder contract', () => {
  it('keeps the shape, never enlarges and always gives an even size', () => {
    expect(outputSize({ width: 5120, height: 2880 }, 'source')).toEqual({ width: 3840, height: 2160 });
    expect(outputSize({ width: 2560, height: 1600 }, '1080')).toEqual({ width: 1728, height: 1080 });
    expect(outputSize({ width: 1080, height: 1920 }, '720')).toEqual({ width: 720, height: 1280 });
    expect(outputSize({ width: 801, height: 601 }, '1080')).toEqual({ width: 800, height: 600 });
    for (const [width, height] of [[1366, 768], [3456, 2234], [333, 77]]) for (const resolution of ['source', '1080', '720'] as const) {
      const size = outputSize({ width, height }, resolution);
      expect(size.width % 2 + size.height % 2).toBe(0);
      expect(size.width).toBeLessThanOrEqual(width);
    }
  });

  it('spends more bits on more picture, within bounds', () => {
    const full = { width: 1920, height: 1080 };
    expect(videoBitsPerSecond(full, 60, 'standard')).toBeGreaterThan(videoBitsPerSecond(full, 30, 'standard'));
    expect(videoBitsPerSecond(full, 60, 'standard')).toBeLessThan(videoBitsPerSecond(full, 30, 'standard') * 2);
    expect(videoBitsPerSecond({ width: 100, height: 100 }, 15, 'small')).toBe(1e6);
    expect(videoBitsPerSecond({ width: 3840, height: 2160 }, 60, 'game')).toBeLessThanOrEqual(MAX_VIDEO_BITS);
    // At least what YouTube asks of an upload, for fast motion.
    for (const [width, height, fps, wanted] of [[1920, 1080, 60, 12e6], [2560, 1440, 60, 24e6], [3840, 2160, 30, 45e6], [3840, 2160, 60, 68e6]] as const) expect(videoBitsPerSecond({ width, height }, fps, 'game')).toBeGreaterThanOrEqual(wanted);
  });

  it('accepts a region only of a screen and only inside it', () => {
    const region = { x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
    expect(screenStartSchema.safeParse({ ...start, region }).success).toBe(true);
    expect(screenStartSchema.safeParse({ ...start, region, sourceId: 'window:2:0' }).success).toBe(false);
    expect(screenStartSchema.safeParse({ ...start, region: { ...region, x: 0.6 } }).success).toBe(false);
    expect(screenStartSchema.safeParse({ ...start, sourceId: '../etc' }).success).toBe(false);
  });

  it('takes no start key that already stops or pauses', () => {
    const { sourceId, region, ...settings } = start;
    const plan = { key: DEFAULT_START_KEY, regionKey: DEFAULT_REGION_KEY, regionTexts: { hint: 'Draw', start: 'Start', cancel: 'Cancel' }, mode: 'screen', sourceId, region, settings };
    expect(quickStartSchema.safeParse(plan).success).toBe(true);
    for (const key of [...Object.values(SCREEN_SHORTCUTS), 'R']) expect(quickStartSchema.safeParse({ ...plan, key }).success).toBe(false);
    for (const regionKey of [...Object.values(SCREEN_SHORTCUTS), DEFAULT_START_KEY, 'A']) expect(quickStartSchema.safeParse({ ...plan, regionKey }).success).toBe(false);
    expect(quickStartSchema.safeParse({ ...plan, key: null, regionKey: null }).success).toBe(true);
  });

  it('maps a frame drawn on an overlay that sits lower than its display', () => {
    const display = { x: 0, y: 0, width: 1000, height: 1000 };
    expect(regionOnDisplay({ x: 0, y: 0, width: 1, height: 1 }, display, display)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    const mapped = regionOnDisplay({ x: 0, y: 0, width: 0.5, height: 0.5 }, { x: 0, y: 100, width: 1000, height: 900 }, display)!;
    expect(mapped.y).toBeCloseTo(0.1);
    expect(mapped.height).toBeCloseTo(0.45);
    expect(regionOnDisplay({ x: 0, y: 0, width: 1, height: 1 }, { x: 2000, y: 0, width: 500, height: 500 }, display)).toBeNull();
  });

  it('names what was refused', () => {
    expect(captureErrorCode('picture', 'NotAllowedError')).toBe('screen_denied');
    expect(captureErrorCode('sound', 'NotAllowedError')).toBe('sound_denied');
    expect(captureErrorCode('microphone', 'NotAllowedError')).toBe('mic_denied');
    expect(captureErrorCode('microphone', 'OverconstrainedError')).toBe('mic_missing');
    expect(captureErrorCode('encoder', 'NotSupportedError')).toBe('capture_failed');
  });

  it('copies the picture and only converts sound an MP4 player may not know', () => {
    expect(saveArgs('/in', { container: 'mp4', audio: 'aac' }, '/out')).toEqual(expect.arrayContaining(['-c:v', 'copy', '-c:a', 'copy', '+faststart']));
    expect(saveArgs('/in', { container: 'mp4', audio: 'opus' }, '/out')).toEqual(expect.arrayContaining(['-c:v', 'copy', '-c:a', 'aac']));
    expect(saveArgs('/in', { container: 'webm', audio: 'opus' }, '/out')).toEqual(expect.arrayContaining(['-c:a', 'copy', 'webm']));
  });

  it('reads stored preferences field by field', () => {
    expect(sanitizeScreenPreferences({ fps: 60, quality: 'absurd', mode: 'window' })).toMatchObject({ fps: 60, quality: 'standard', mode: 'window' });
    const region = { screen: 'Display', width: 100, height: 100, frame: { x: 0, y: 0, width: 0.5, height: 0.5 } };
    expect(sanitizeScreenPreferences({ region, stopAfter: 7 })).toMatchObject({ region, stopAfter: 0, controls: true });
    expect(sanitizeScreenPreferences({ region: { ...region, frame: { ...region.frame, x: 0.9 } } }).region).toBeNull();
    expect(['Ctrl+F9', null, SCREEN_SHORTCUTS.stop, 'R', undefined].map(startKey => sanitizeScreenPreferences({ startKey }).startKey)).toEqual(['Ctrl+F9', null, DEFAULT_START_KEY, DEFAULT_START_KEY, DEFAULT_START_KEY]);
    expect(sanitizeScreenPreferences(null)).toMatchObject({ mode: 'screen', systemSound: true, microphone: false });
    expect(sanitizeScreenPreferences({ startKey: 'Ctrl+F9' })).toMatchObject({ startKey: 'Ctrl+F9', regionKey: DEFAULT_REGION_KEY });
    expect(sanitizeScreenPreferences({ startKey: DEFAULT_REGION_KEY })).toMatchObject({ startKey: DEFAULT_REGION_KEY, regionKey: null });
    expect(sanitizeScreenPreferences({ regionKey: null }).regionKey).toBeNull();
  });
});

describe('floating controls', () => {
  const size = { width: 200, height: 56 };
  const first = { x: 0, y: 30, width: 1600, height: 870 }, second = { x: 1600, y: 0, width: 1000, height: 800 };
  const screen = { x: 0, y: 0, width: 1600, height: 1000 };
  const place = (recorded: typeof screen | null, areas = [first], excluded = false) => placeControls({ recorded, areas, size, excluded });
  const meets = (a: typeof screen, b: typeof screen) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  it('stay out of the recorded part wherever that is', () => {
    for (const region of [{ x: 0.1, y: 0.1, width: 0.3, height: 0.3 }, { x: 0.4, y: 0.6, width: 0.5, height: 0.4 }, { x: 0, y: 0, width: 0.7, height: 1 }, { x: 0.3, y: 0, width: 0.7, height: 1 }]) {
      const recorded = recordedArea(screen, region), bar = place(recorded)!;
      expect(meets(bar, recorded)).toBe(false);
      expect(bar.x >= first.x && bar.y >= first.y && bar.x + bar.width <= 1600 && bar.y + bar.height <= 900).toBe(true);
    }
  });
  it('go to another display, or away, when all of this one is recorded on macOS', () => {
    expect(place(screen, [first, second])!.x).toBeGreaterThanOrEqual(1600);
    expect(place(screen)).toBeNull();
  });
  it('stay on the recorded display where the system leaves them out, and for a window', () => {
    expect(place(screen, [first, second], true)).toEqual({ x: 700, y: 820, ...size });
    expect(place(null)).toEqual({ x: 700, y: 820, ...size });
  });
  it('offer what can be done now', () => {
    const texts = { pause: 'P', resume: 'R', stop: 'S', cancel: 'C', mute: 'M', unmute: 'U', recording: 'r', paused: 'p' };
    const labels = (change: Partial<ControlsState>) => menuEntries({ phase: 'recording', clock: '', muted: null, texts, rate: null, ...change }).map(entry => entry.label);
    expect(labels({})).toEqual(['P', 'S']);
    expect(labels({ phase: 'paused', muted: true })).toEqual(['R', 'U', 'S']);
    expect(labels({ phase: 'countdown', muted: false })).toEqual(['C']);
    expect(labels({ phase: 'stopping' })).toEqual([]);
    expect([controlsClock(0), controlsClock(65_400), controlsClock(3_909_000)]).toEqual(['00:00', '01:05', '1:05:09']);
  });
  it('say how many frames there are, but not while the picture stands still', () => {
    expect(controlsRate({ capturedFps: 58, captureSlow: false, slowedTo: null })).toEqual({ fps: 58, slow: false });
    expect(controlsRate({ capturedFps: 25, captureSlow: true, slowedTo: null })).toEqual({ fps: 25, slow: true });
    expect(controlsRate({ capturedFps: 60, captureSlow: false, slowedTo: 30 })).toEqual({ fps: 30, slow: true });
    for (const capturedFps of [null, 0, 2]) expect(controlsRate({ capturedFps, captureSlow: false, slowedTo: null })).toBeNull();
  });
  it('show last time\'s frame where it was, on an overlay that sits lower than its display', () => {
    const display = { x: 0, y: 0, width: 1000, height: 1000 }, overlay = { x: 0, y: 100, width: 1000, height: 900 };
    const frame = { x: 0.2, y: 0.3, width: 0.4, height: 0.5 };
    const back = regionOnDisplay(regionOnOverlay(frame, overlay, display)!, overlay, display)!;
    for (const key of ['x', 'y', 'width', 'height'] as const) expect(back[key]).toBeCloseTo(frame[key]);
  });
});

describe('screen recorder bridges', () => {
  it.each([['screen-recorder-host.ts', SCREEN_HOST_CHANNELS], ['screen-recorder-region.ts', SCREEN_CONTROLS_CHANNELS], ['screen-recorder-region.ts', SCREEN_REGION_CHANNELS]])('%s uses the names of channels.ts and imports only Electron', (file, channels) => {
    const source = readFileSync(path.resolve('electron/preload', file), 'utf8');
    for (const [key, name] of Object.entries(channels)) expect(source).toContain(`${key}: '${name}'`);
    expect([...source.matchAll(/^import .* from '(.+)'/gm)].map(match => match[1])).toEqual(['electron']);
  });

  it('offers every request, drops malformed events and keeps the legacy bridge out', async () => {
    const listeners = new Map<string, (event: unknown, payload: unknown) => void>();
    const ipc = { invoke: vi.fn(async () => ({ ok: true, value: {} })), on: (channel: string, listener: any) => listeners.set(channel, listener), removeListener: (channel: string) => listeners.delete(channel) };
    const api = createScreenRecorderApi(ipc, 'darwin', '14.2');
    expect(api.supported).toBe(true);
    expect(createScreenRecorderApi(ipc, 'darwin', '13.6').supported).toBe(false);
    expect(createScreenRecorderApi(ipc, 'linux', '6').supported).toBe(false);
    for (const method of SCREEN_METHODS) expect(api[method]).toBeTypeOf('function');
    await api.stop({});
    expect(ipc.invoke).toHaveBeenCalledWith('screen-recorder:stop', {});
    const heard = vi.fn();
    const off = api.onChanged(heard);
    listeners.get('screen-recorder:changed')!(null, { phase: 'nonsense' });
    expect(heard).not.toHaveBeenCalled();
    off();
    expect(listeners.size).toBe(0);
    for (const channel of ['screen-recorder:start', 'screen-recorder-host:chunk', 'screen-recorder-region:done']) expect(() => assertLegacyScreenRecorderChannelAllowed(channel)).toThrow();
  });
});
