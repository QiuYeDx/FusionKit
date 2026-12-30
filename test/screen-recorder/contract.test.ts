import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { captureErrorCode } from '../../electron/main/screen-recorder/host';
import { regionOnDisplay } from '../../electron/main/screen-recorder/region';
import { saveArgs } from '../../electron/main/screen-recorder/save';
import { assertLegacyScreenRecorderChannelAllowed, createScreenRecorderApi } from '../../electron/preload/screen-recorder-api';
import { SCREEN_HOST_CHANNELS, SCREEN_METHODS, SCREEN_REGION_CHANNELS } from '../../src/screen-recorder/channels';
import { outputSize, screenStartSchema, videoBitsPerSecond, type ScreenStart } from '../../src/screen-recorder/contract';
import { sanitizeScreenPreferences } from '../../src/store/tools/media/useScreenRecorderPreferences';

const start: ScreenStart = { sourceId: 'screen:1:0', region: null, systemSound: true, microphoneId: null, resolution: 'source', fps: 30, quality: 'standard', countdown: 3, minimize: true, namePrefix: '录屏' };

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
    expect(videoBitsPerSecond({ width: 3840, height: 2160 }, 60, 'high')).toBeLessThanOrEqual(50e6);
  });

  it('accepts a region only of a screen and only inside it', () => {
    const region = { x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
    expect(screenStartSchema.safeParse({ ...start, region }).success).toBe(true);
    expect(screenStartSchema.safeParse({ ...start, region, sourceId: 'window:2:0' }).success).toBe(false);
    expect(screenStartSchema.safeParse({ ...start, region: { ...region, x: 0.6 } }).success).toBe(false);
    expect(screenStartSchema.safeParse({ ...start, sourceId: '../etc' }).success).toBe(false);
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
    expect(sanitizeScreenPreferences(null)).toMatchObject({ mode: 'screen', systemSound: true, microphone: false });
  });
});

describe('screen recorder bridges', () => {
  it.each([['screen-recorder-host.ts', SCREEN_HOST_CHANNELS], ['screen-recorder-region.ts', SCREEN_REGION_CHANNELS]])('%s uses the names of channels.ts and imports only Electron', (file, channels) => {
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
