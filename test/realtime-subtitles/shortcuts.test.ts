import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptionShortcuts } from '../../electron/main/realtime-subtitles/shortcuts';
import { DEFAULT_CAPTION_KEYS as keys, changeCaptionKey, captionKeySettings } from '../../src/realtime-subtitles/shortcuts';
import { shortcutEventSchema, type RealtimeStatus } from '../../src/realtime-subtitles/contract';
import { DEFAULT_SHORTCUTS } from '../../src/audio-recorder/contract';
import { SCREEN_SHORTCUTS, DEFAULT_START_KEY } from '../../src/screen-recorder/contract';
import { sanitizeRealtimePreferences } from '../../src/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences';

const idle = { phase: 'idle' as const, session: null, preview: false };
const live = { phase: 'running' as const, session: { id: 's' } as NonNullable<RealtimeStatus['session']>, preview: false };

describe('global caption controls', () => {
  let root: string, file: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'fk-caption-keys-'));
    file = path.join(root,'keys.json');
  });
  afterEach(async () => { vi.useRealTimers(); await rm(root, { recursive: true, force: true }); });

  function setup() {
    const bound = new Map<string, () => void>();
    const native = {
      register: vi.fn((key: string, cb: () => void) => {
        if (bound.has(key) || key === 'Ctrl+F22') return false;
        bound.set(key,cb); return true;
      }),
      unregister: vi.fn((key:string) => { bound.delete(key); }),
      isRegistered: (key:string) => bound.has(key),
    };
    const run = vi.fn(async (_key:string) => {});
    const manager = new CaptionShortcuts(file, native, run, vi.fn(), vi.fn());
    return { bound, native, run, manager };
  }

  it('reserves only relevant keys, ignores OS repeats and releases only its own bindings', async () => {
    vi.useFakeTimers({ now: 10000 });
    const { manager, bound, native, run } = setup();
    const foreign = vi.fn();
    bound.set(keys.lock, foreign);
    await manager.load();
    manager.follow(idle);
    expect([...bound.keys()]).toEqual([keys.lock,keys.start]);
    const stale = bound.get(keys.start)!;
    stale(); stale(); await vi.advanceTimersByTimeAsync(5);
    expect(run).toHaveBeenCalledTimes(1);
    manager.follow(live);
    expect(manager.state().bindings.lock.status).toBe('unavailable');
    expect(bound.get(keys.lock)).toBe(foreign);
    const calls = native.register.mock.calls.length;
    manager.follow(live);
    expect(native.register.mock.calls.length).toBe(calls);
    stale();
    bound.get(keys.pause)!(); await vi.advanceTimersByTimeAsync(810);
    manager.follow({ ...live, phase: 'paused' });
    bound.get(keys.pause)!(); await vi.advanceTimersByTimeAsync(10);
    manager.follow({ ...live, phase: 'idle' });
    expect(bound.has(keys.pause)).toBe(false);
    expect(bound.has(keys.save)).toBe(true);
    bound.get(keys.save)!(); bound.get(keys.export)!();
    expect(run.mock.calls.flat()).toEqual(['start','pause','pause','save','export']);
    await manager.close();
    expect([...bound.keys()]).toEqual([keys.lock]);
  });

  it('persists validated changes, survives conflicts, and releases the capture hold', async () => {
    vi.useFakeTimers({ now: 1000 });
    const { manager, bound } = setup();
    await manager.load();
    manager.follow(idle);
    await manager.change({ kind:'hold', hold:true });
    expect(bound.size).toBe(0);
    await vi.advanceTimersByTimeAsync(30010);
    expect(bound.has(keys.start)).toBe(true);
    await manager.change({ kind:'bind', action:'start', accelerator:'Ctrl+F22' });
    expect(manager.state().bindings.start.status).toBe('unavailable');
    await expect(manager.change({ kind:'bind', action:'pause', accelerator:'Ctrl+F22' })).rejects.toMatchObject({ code:'shortcut_duplicate' });
    await Promise.all([manager.change({ kind:'bind', action:'start', accelerator:'Ctrl+F21' }),manager.change({ kind:'bind', action:'visible', accelerator:null })]);
    await manager.close();
    const fresh = setup();
    await fresh.manager.load();
    fresh.manager.follow(idle);
    expect(fresh.bound.has('Ctrl+F21')).toBe(true);
    expect(fresh.manager.state().bindings.visible.accelerator).toBeNull();
    await fresh.manager.change({ kind:'enabled', enabled:false });
    expect(fresh.bound.size).toBe(0);
    expect(Object.keys(JSON.parse(await readFile(file,'utf8'))).sort()).toEqual(['bindings','enabled']);
    await fresh.manager.change({ kind:'reset' });
    expect(fresh.bound.has(keys.start)).toBe(true);
    await fresh.manager.close();
  });

  it('chooses distinct accelerators and never accepts a hotkey as a capture permission', () => {
    expect(sanitizeRealtimePreferences({ acknowledged:true }).quickStart).toBe(false);
    expect(captionKeySettings.safeParse({ enabled:true, bindings:keys }).success).toBe(true);
    const other = new Set<string>([...Object.values(DEFAULT_SHORTCUTS), ...Object.values(SCREEN_SHORTCUTS), DEFAULT_START_KEY]);
    expect(Object.values(keys).filter(k => other.has(k))).toEqual([]);
    for (const accelerator of ['L','Win+S','Alt+Alt+L','Shift+','Ctrl+Alt+Shift+F30']) {
      expect(changeCaptionKey.safeParse({ kind:'bind', action:'save', accelerator }).success).toBe(false);
    }
    expect(shortcutEventSchema.safeParse({ kind:'start', microphone: true, confirmed:true }).success).toBe(false);
    expect(shortcutEventSchema.safeParse({ kind:'export', path:'elsewhere' }).success).toBe(false);
  });
});
