import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REALTIME_METHODS, REALTIME_OVERLAY_CHANNELS, realtimeChannel } from '../../src/realtime-subtitles/channels';
import { DEFAULT_OVERLAY, OVERLAY_BACKGROUNDS, OVERLAY_COLORS, OVERLAY_FONT, OVERLAY_TEXTS, overlayStyleSchema, realtimeRequestSchemas, workspaceIdSchema } from '../../src/realtime-subtitles/contract';
import { ConnectionStore, type KeyBox } from '../../electron/main/realtime-subtitles/credentials';
import { registerRealtimeIpc, sampleUnits, testServer, type RealtimeHandlers } from '../../electron/main/realtime-subtitles';
import { defaultBounds, fitBounds, growBounds, OVERLAY_SIZE, panelPlace, placeBounds, resizeBounds, scaleHeight, snapBounds } from '../../electron/main/realtime-subtitles/geometry';
import { savedStyle } from '../../electron/main/realtime-subtitles/overlay';
import { assertLegacyRealtimeSubtitlesChannelAllowed, createRealtimeSubtitlesApi } from '../../electron/preload/realtime-subtitles-api';

vi.mock('electron', () => ({ app: {}, BrowserWindow: class {}, dialog: {}, globalShortcut: {}, ipcMain: {}, powerMonitor: {}, powerSaveBlocker: {}, safeStorage: {}, screen: {}, session: {}, shell: {} }));

describe('subtitle window', () => {
  const left = { x: 0, y: 25, width: 1440, height: 875 }, right = { x: 1440, y: 0, width: 1920, height: 1080 };
  it('begins at the bottom in the middle and stays whole on its screen', () => {
    expect(defaultBounds(left)).toEqual({ x: 240, y: 684, width: 960, height: OVERLAY_SIZE.height });
    expect(defaultBounds({ x: 0, y: 0, width: 800, height: 600 }).width).toBe(640);
    expect(fitBounds({ x: 3100, y: 1000, width: 500, height: 200 }, [left, right])).toEqual({ x: 2860, y: 880, width: 500, height: 200 });
    expect(fitBounds({ x: -100, y: 100, width: 1700, height: 10 }, [right, left])).toEqual({ x: 0, y: 100, width: 1440, height: OVERLAY_SIZE.minHeight });
  });
  it('comes back to a screen that is there', () => {
    expect(fitBounds({ x: 1600, y: 500, width: 900, height: 160 }, [left])).toEqual(defaultBounds(left));
    expect(fitBounds(null, [right, left])).toEqual(defaultBounds(right));
  });
  it('goes to a place, and to the middle or an edge it is dragged near', () => {
    const bounds = { x: 100, y: 300, width: 600, height: 200 };
    expect(placeBounds(bounds, left, 'top')).toEqual({ x: 420, y: 73, width: 600, height: 200 });
    expect(placeBounds(bounds, left, 'middle').y).toBe(363);
    expect(placeBounds(bounds, right, 'bottom')).toEqual({ x: 2100, y: 832, width: 600, height: 200 });
    expect(placeBounds(bounds, left, 'wide')).toEqual({ x: 0, y: 300, width: 1440, height: 200 });
    expect(snapBounds({ ...bounds, x: 411, y: 34 }, left)).toMatchObject({ x: 420, y: 25 });
    expect(snapBounds({ ...bounds, x: 400, y: 60 }, left)).toMatchObject({ x: 400, y: 60 });
  });
  it('is resized from any side, and the other side stays', () => {
    const bounds = { x: 100, y: 300, width: 600, height: 200 };
    expect(resizeBounds(bounds, 'se', 50, 20)).toEqual({ x: 100, y: 300, width: 650, height: 220 });
    expect(resizeBounds(bounds, 'nw', -50, 20)).toEqual({ x: 50, y: 320, width: 650, height: 180 });
    expect(resizeBounds(bounds, 'n', 99, 999)).toEqual({ x: 100, y: 500 - OVERLAY_SIZE.minHeight, width: 600, height: OVERLAY_SIZE.minHeight });
    expect(resizeBounds(bounds, 'w', 999, 0)).toMatchObject({ x: 700 - OVERLAY_SIZE.minWidth, width: OVERLAY_SIZE.minWidth });
  });
  it('grows with its text and comes back to the size it had', () => {
    const low = defaultBounds(left), high = { ...low, y: 40 }, large = { ...DEFAULT_OVERLAY, fontSize: 56 }, largest = { ...large, fontSize: OVERLAY_FONT.max, sentences: 4 };
    const wanted = scaleHeight(low.height, DEFAULT_OVERLAY, large), grown = growBounds(low, left, wanted);
    expect(grown.height).toBeGreaterThan(low.height * 1.6);
    expect(grown.y + grown.height).toBe(low.y + low.height);
    expect(growBounds(high, left, wanted).y).toBe(40);
    const most = scaleHeight(wanted, large, largest), full = growBounds(grown, left, most);
    expect(full.height).toBe(612);
    expect(growBounds(full, left, scaleHeight(most, largest, DEFAULT_OVERLAY))).toEqual(low);
  });
  it('has its panel where there is room for it', () => {
    const size = { width: 300, height: 500 }, low = defaultBounds(left);
    expect(panelPlace(low, size, left)).toEqual({ x: 900, y: low.y - 510 });
    expect(panelPlace({ ...low, y: 25 }, size, left).y).toBe(25 + low.height + 10);
    // Neither over nor under: beside it, or at least on the screen.
    expect(panelPlace({ x: 400, y: 300, width: 600, height: 300 }, size, left)).toEqual({ x: 1010, y: 300 });
    // No room at all: at the edge of the screen that is farther from the subtitles.
    expect(panelPlace({ x: 0, y: 400, width: 1440, height: 400 }, size, left)).toEqual({ x: 1140, y: 25 });
    expect(panelPlace({ x: 0, y: 100, width: 1440, height: 400 }, size, left)).toEqual({ x: 1140, y: 400 });
  });
  it('keeps what it can of a saved look', () => {
    // As version 0.6.0 first wrote it, and with values nobody can set.
    expect(savedStyle({ visible: true, locked: false, fontSize: 34, opacity: 20 })).toEqual({ visible: true, locked: false, fontSize: 34, opacity: 20 });
    expect(savedStyle({ fontSize: 34, color: 'url(x)', edge: 'outline', more: 1 })).toEqual({ fontSize: 34, edge: 'outline' });
    expect(overlayStyleSchema.parse(DEFAULT_OVERLAY)).toEqual(DEFAULT_OVERLAY);
  });
  it('shows samples in turn, the first of them last', () => {
    const texts = Object.fromEntries(OVERLAY_TEXTS.map(key => [key, key])) as never;
    expect(sampleUnits(texts, 1).map(unit => unit.source)).toEqual(['sampleSource1']);
    expect(sampleUnits(texts, 3).map(unit => [unit.source, unit.translation!.text])).toEqual([['sampleSource1', 'sampleTarget1'], ['sampleSource2', 'sampleTarget2'], ['sampleSource1', 'sampleTarget1']]);
    expect(new Set(sampleUnits(texts, 4).map(unit => unit.id)).size).toBe(4);
  });
  it('offers in its panel what the contract allows', () => {
    const source = readFileSync(path.resolve('public/realtime-subtitles-panel.js'), 'utf8');
    const list = (values: readonly string[]) => `[${values.map(value => `'${value}'`).join(', ')}]`;
    expect(source).toContain(`COLORS = ${list(OVERLAY_COLORS)}`);
    expect(source).toContain(`BACKGROUNDS = ${list(OVERLAY_BACKGROUNDS)}`);
    expect(source).toContain(`'fontSize', ${OVERLAY_FONT.min}, ${OVERLAY_FONT.max}, ${OVERLAY_FONT.step}`);
  });
  it('has a bridge of its own that imports nothing of the application', () => {
    const source = readFileSync(path.resolve('electron/preload/realtime-subtitles-overlay.ts'), 'utf8');
    for (const [key, name] of Object.entries(REALTIME_OVERLAY_CHANNELS)) expect(source).toContain(`${key}: '${name}'`);
    expect([...source.matchAll(/^import .* from '(.+)'/gm)].map(match => match[1])).toEqual(['electron']);
  });
});

describe('requests', () => {
  const trusted = { ok: true };
  function register(handlers: Partial<RealtimeHandlers> | null) {
    const channels = new Map<string, (event: unknown, input: unknown) => Promise<unknown>>();
    registerRealtimeIpc({ handle: (channel: string, handler: never) => { channels.set(channel, handler); } } as never, handlers as RealtimeHandlers | null, Promise.resolve(), event => event as unknown === trusted);
    return (method: keyof typeof realtimeRequestSchemas, input: unknown, event: unknown = trusted) => channels.get(realtimeChannel(method))!(event, input);
  }
  it('answers only the own window, and only well-formed requests', async () => {
    const stop = vi.fn(async () => ({}));
    const call = register({ stop });
    expect(await call('stop', {})).toEqual({ ok: true, value: {} });
    expect(await call('stop', {}, {})).toEqual({ ok: false, error: { code: 'invalid_request' } });
    expect(await call('stop', { more: 1 })).toEqual({ ok: false, error: { code: 'invalid_request' } });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(await register(null)('getSnapshot', {})).toEqual({ ok: false, error: { code: 'platform_unsupported' } });
  });
  it('starts nothing without the consent, and takes no host in the place of a workspace', () => {
    const start = { region: 'beijing', language: 'ja', display: 'source', target: 'zh-Hans', engine: 'qwen-mt-flash', scene: 'stream', sentenceSilence: 800, glossary: '', limits: { minutes: 1, budget: 1, tokens: 1000 }, taskModel: null, texts: {} };
    expect(realtimeRequestSchemas.start.safeParse({ ...start, acknowledged: false }).error!.issues.map(issue => issue.path[0])).toContain('acknowledged');
    for (const bad of ['evil.com/', 'a.b', 'x@y', '-a', 'a b', 'a'.repeat(64)]) expect(workspaceIdSchema.safeParse(bad).success, bad).toBe(false);
    for (const good of ['', 'llm-abc123', 'ws1']) expect(workspaceIdSchema.safeParse(good).success, good).toBe(true);
  });
  it('is closed to the legacy bridge, and drops events that make no sense', () => {
    for (const channel of [realtimeChannel('start'), REALTIME_OVERLAY_CHANNELS.press]) expect(() => assertLegacyRealtimeSubtitlesChannelAllowed(channel)).toThrow();
    expect(() => assertLegacyRealtimeSubtitlesChannelAllowed('window-control')).not.toThrow();
    const listeners: ((event: unknown, payload: unknown) => void)[] = [], got: unknown[] = [];
    const api = createRealtimeSubtitlesApi({ invoke: async () => ({ ok: true, value: {} }), on: (_channel, listener) => { listeners.push(listener); }, removeListener: () => undefined }, 'darwin', '14.1');
    expect(api.supported).toBe(false);
    api.onCues(event => got.push(event));
    listeners[0](null, { sequence: 1, upsert: [{ id: '<script>' }], removed: [] });
    listeners[0](null, { sequence: 1, upsert: [], removed: ['1-1'] });
    expect(got).toEqual([{ sequence: 1, upsert: [], removed: ['1-1'] }]);
    expect(REALTIME_METHODS.every(method => typeof api[method] === 'function')).toBe(true);
  });
  it('uses the test server in development only', () => {
    expect(testServer({ FUSIONKIT_TEST_REALTIME: '127.0.0.1:99' }, false)).toBe('127.0.0.1:99');
    expect(testServer({ FUSIONKIT_TEST_REALTIME: '127.0.0.1:99' }, true)).toBeNull();
    expect(testServer({ FUSIONKIT_TEST_REALTIME: 'example.com:99' }, false)).toBeNull();
  });
});

describe('the key', () => {
  let folder: string;
  beforeEach(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'realtime-key-')); });
  afterEach(() => rm(folder, { recursive: true, force: true }));
  const box = (more: Partial<KeyBox> = {}): KeyBox => ({ available: () => true, encrypt: text => Buffer.from(text).reverse(), decrypt: data => Buffer.from(data).reverse().toString(), ...more });
  it('is written encrypted, per region, and only its end is shown', async () => {
    const file = path.join(folder, 'connection.json'), store = new ConnectionStore(file, box());
    expect(await store.save('beijing', 'llm-1', 'sk-secret-value-9876')).toBe(true);
    await store.save('beijing', 'llm-2', null);
    expect(await readFile(file, 'utf8')).not.toContain('sk-secret');
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o077).toBe(0);
    expect(store.list()).toEqual([{ region: 'beijing', workspaceId: 'llm-2', key: 'saved', hint: '9876' }, { region: 'singapore', workspaceId: '', key: 'missing', hint: '' }]);
    const again = new ConnectionStore(file, box());
    await again.load();
    expect(again.resolve('beijing')).toEqual({ apiKey: 'sk-secret-value-9876', workspaceId: 'llm-2' });
    expect(again.resolve('singapore')).toBe('missing');
    await again.forget('beijing');
    expect(await readFile(file, 'utf8')).toContain('"key":null');
    expect(again.resolve('beijing')).toBe('missing');
  });
  it('stays in memory where the system cannot encrypt, and says when it cannot be read', async () => {
    const file = path.join(folder, 'connection.json'), store = new ConnectionStore(file, box({ available: () => false }));
    expect(await store.save('beijing', '', 'sk-secret-value-9876')).toBe(false);
    expect(store.list()[0].key).toBe('session');
    expect(await readFile(file, 'utf8')).toContain('"key":null');
    await new ConnectionStore(file, box()).save('beijing', '', 'sk-secret-value-9876');
    const broken = new ConnectionStore(file, box({ decrypt: () => { throw new Error('no'); } }));
    await broken.load();
    expect(broken.resolve('beijing')).toBe('unreadable');
    expect(broken.list()[0].key).toBe('unreadable');
    await writeFile(file, '{broken');
    const empty = new ConnectionStore(file, box());
    await empty.load();
    expect(empty.resolve('beijing')).toBe('missing');
  });
});
