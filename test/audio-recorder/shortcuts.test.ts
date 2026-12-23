import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCELERATOR_PATTERN, DEFAULT_SHORTCUTS, acceleratorSchema, recorderRequestSchemas, type PreferencesRequest } from '../../src/audio-recorder/contract';
import { acceleratorFromKeyPress, formatAccelerator } from '../../src/pages/Tools/Media/AudioRecorder/accelerator';
import { DISCARD_CONFIRM_WINDOW_MS, RecorderCommands } from '../../electron/main/audio-recorder/commands';
import { RecorderError } from '../../electron/main/audio-recorder/service';
import { createPreferenceSettings, createShortcutSettings, defaultPreferences } from '../../electron/main/audio-recorder/settings';
import { HOLD_LIMIT_MS, RecorderShortcuts, type GlobalShortcutLike } from '../../electron/main/audio-recorder/shortcuts';

const press = (code: string, modifiers: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) =>
  acceleratorFromKeyPress({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers });

describe('accelerators', () => {
  it('turns a key press into the canonical accelerator, by key position', () => {
    expect(press('KeyR', { ctrlKey: true, altKey: true })).toEqual({ accelerator: 'Ctrl+Alt+R' });
    expect(press('KeyR', { shiftKey: true, ctrlKey: true, altKey: true })).toEqual({ accelerator: 'Ctrl+Alt+Shift+R' });
    expect(press('Digit7', { altKey: true })).toEqual({ accelerator: 'Alt+7' });
    expect(press('F9', { ctrlKey: true })).toEqual({ accelerator: 'Ctrl+F9' });
    expect(press('ArrowUp', { ctrlKey: true })).toEqual({ accelerator: 'Ctrl+Up' });
    expect(press('Space', { shiftKey: true, altKey: true })).toEqual({ accelerator: 'Alt+Shift+Space' });
  });

  it('says why a press is not a shortcut', () => {
    expect(press('ControlLeft', { ctrlKey: true })).toEqual({ rejected: 'modifier_only' });
    expect(press('ShiftRight', { shiftKey: true })).toEqual({ rejected: 'modifier_only' });
    expect(press('KeyR')).toEqual({ rejected: 'no_modifier' });
    expect(press('F9')).toEqual({ rejected: 'no_modifier' });
    expect(press('KeyR', { ctrlKey: true, metaKey: true })).toEqual({ rejected: 'windows_key' });
    expect(press('Escape', { ctrlKey: true })).toEqual({ rejected: 'unsupported_key' });
    expect(press('Numpad1', { ctrlKey: true })).toEqual({ rejected: 'unsupported_key' });
  });

  it('accepts what the contract accepts and nothing else', () => {
    for (const value of Object.values(DEFAULT_SHORTCUTS)) expect(acceleratorSchema.safeParse(value).success).toBe(true);
    for (const bad of ['R', 'F9', 'Ctrl', 'Ctrl+', 'Shift+Ctrl+R', 'Ctrl+r', 'Super+R', 'Ctrl+Alt+Esc', 'Ctrl+F25', 'Ctrl+Alt+RR', 'CommandOrControl+R', '']) {
      expect(acceleratorSchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(ACCELERATOR_PATTERN.test('Ctrl+Alt+Shift+PageDown')).toBe(true);
    expect(formatAccelerator('Ctrl+Alt+R')).toBe('Ctrl + Alt + R');
  });

  it('validates the shortcut requests of the bridge', () => {
    expect(recorderRequestSchemas.setShortcut.safeParse({ action: 'start', accelerator: 'Ctrl+Alt+R' }).success).toBe(true);
    expect(recorderRequestSchemas.setShortcut.safeParse({ action: 'start', accelerator: null }).success).toBe(true);
    expect(recorderRequestSchemas.setShortcut.safeParse({ action: 'start', accelerator: 'R' }).success).toBe(false);
    expect(recorderRequestSchemas.setShortcut.safeParse({ action: 'quit', accelerator: 'Ctrl+Q' }).success).toBe(false);
    expect(recorderRequestSchemas.setShortcutsEnabled.safeParse({ enabled: 'yes' }).success).toBe(false);
    expect(recorderRequestSchemas.holdShortcuts.safeParse({ hold: true, extra: 1 }).success).toBe(false);
    const preferences = defaultPreferences();
    expect(recorderRequestSchemas.syncPreferences.safeParse(preferences).success).toBe(true);
    expect(recorderRequestSchemas.syncPreferences.safeParse({ ...preferences, notices: { ...preferences.notices, started: '' } }).success).toBe(false);
  });
});

class FakeGlobalShortcut implements GlobalShortcutLike {
  readonly registered = new Map<string, () => void>();
  readonly taken = new Set<string>();
  readonly throwing = new Set<string>();
  register(accelerator: string, callback: () => void): boolean {
    if (this.throwing.has(accelerator)) throw new TypeError('invalid accelerator');
    if (this.taken.has(accelerator) || this.registered.has(accelerator)) return false;
    this.registered.set(accelerator, callback);
    return true;
  }
  unregister(accelerator: string): void { this.registered.delete(accelerator); }
  press(accelerator: string) { this.registered.get(accelerator)?.(); }
}

let root: string;
let system: FakeGlobalShortcut;
let runs: string[];
let changes: number;

async function createShortcuts() {
  const settings = createShortcutSettings(path.join(root, 'shortcuts.json'));
  await settings.load();
  const shortcuts = new RecorderShortcuts({
    settings, globalShortcut: system, run: action => { runs.push(action); }, onChange: () => { changes += 1; }, log: () => undefined,
  });
  return { settings, shortcuts };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'fk-keys-'));
  system = new FakeGlobalShortcut();
  runs = [];
  changes = 0;
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

describe('recorder shortcuts', () => {
  it('registers the defaults and runs the action of the key that is pressed', async () => {
    const { shortcuts } = await createShortcuts();
    shortcuts.initialize();
    expect([...system.registered.keys()].sort()).toEqual(Object.values(DEFAULT_SHORTCUTS).sort());
    expect(shortcuts.state().enabled).toBe(true);
    expect(shortcuts.state().bindings.start).toEqual({ accelerator: 'Ctrl+Alt+R', status: 'active' });
    system.press('Ctrl+Alt+P');
    system.press('Ctrl+Alt+S');
    await Promise.resolve();
    await Promise.resolve();
    expect(runs).toEqual(['pause', 'stop']);
    expect(changes).toBeGreaterThan(0);
  });

  it('reports a key another program holds as unavailable and keeps the others', async () => {
    system.taken.add('Ctrl+Alt+S');
    system.throwing.add('Ctrl+Alt+D');
    const { shortcuts } = await createShortcuts();
    shortcuts.initialize();
    const { bindings } = shortcuts.state();
    expect(bindings.start.status).toBe('active');
    expect(bindings.stop).toEqual({ accelerator: 'Ctrl+Alt+S', status: 'unavailable' });
    expect(bindings.discard.status).toBe('unavailable');
  });

  it('switches off and on, keeping the keys', async () => {
    const { shortcuts } = await createShortcuts();
    shortcuts.initialize();
    await shortcuts.setEnabled(false);
    expect(system.registered.size).toBe(0);
    expect(shortcuts.state().bindings.start).toEqual({ accelerator: 'Ctrl+Alt+R', status: 'inactive' });
    await shortcuts.setEnabled(true);
    expect(system.registered.size).toBe(5);
    const saved = JSON.parse(await readFile(path.join(root, 'shortcuts.json'), 'utf8'));
    expect(saved.enabled).toBe(true);
  });

  it('changes and clears a key, saves it, and refuses a key another action uses', async () => {
    const { shortcuts } = await createShortcuts();
    shortcuts.initialize();
    await shortcuts.setBinding('start', 'Ctrl+Shift+F9');
    expect(system.registered.has('Ctrl+Alt+R')).toBe(false);
    expect(system.registered.has('Ctrl+Shift+F9')).toBe(true);
    await expect(shortcuts.setBinding('pause', 'ctrl+shift+f9')).rejects.toMatchObject({ code: 'shortcut_conflict' });
    await shortcuts.setBinding('pause', null);
    expect(shortcuts.state().bindings.pause).toEqual({ accelerator: null, status: 'inactive' });
    expect(system.registered.has('Ctrl+Alt+P')).toBe(false);

    const again = await createShortcuts();
    again.shortcuts.dispose();
    const reloaded = createShortcutSettings(path.join(root, 'shortcuts.json'));
    await reloaded.load();
    expect(reloaded.get().bindings).toMatchObject({ start: 'Ctrl+Shift+F9', pause: null, stop: 'Ctrl+Alt+S' });
  });

  it('restores the default keys without touching the switch', async () => {
    const { shortcuts } = await createShortcuts();
    shortcuts.initialize();
    await shortcuts.setBinding('start', 'Ctrl+Shift+F9');
    await shortcuts.setEnabled(false);
    await shortcuts.reset();
    expect(shortcuts.state().enabled).toBe(false);
    expect(shortcuts.state().bindings.start.accelerator).toBe('Ctrl+Alt+R');
  });

  it('holds every key while one is typed, and lets go of the hold by itself', async () => {
    vi.useFakeTimers();
    const { shortcuts } = await createShortcuts();
    shortcuts.initialize();
    shortcuts.hold(true);
    expect(system.registered.size).toBe(0);
    shortcuts.hold(false);
    expect(system.registered.size).toBe(5);
    shortcuts.hold(true);
    vi.advanceTimersByTime(HOLD_LIMIT_MS + 1);
    expect(system.registered.size).toBe(5);
  });

  it('gives settings from before the mark key its default, unless another action has it', async () => {
    const old = { start: 'Ctrl+Alt+F8', pause: null, stop: 'Ctrl+Alt+S', discard: null };
    await writeFile(path.join(root, 'shortcuts.json'), JSON.stringify({ enabled: false, bindings: old }), 'utf8');
    const first = await createShortcuts();
    expect(first.settings.get()).toEqual({ enabled: false, bindings: { ...old, mark: DEFAULT_SHORTCUTS.mark } });
    await writeFile(path.join(root, 'shortcuts.json'), JSON.stringify({ enabled: true, bindings: { ...old, start: DEFAULT_SHORTCUTS.mark } }), 'utf8');
    const second = await createShortcuts();
    expect(second.settings.get().bindings).toEqual({ ...old, start: DEFAULT_SHORTCUTS.mark, mark: null });
    // A key that was taken away stays away.
    await second.shortcuts.setBinding('start', null);
    const third = await createShortcuts();
    expect(third.settings.get().bindings).toEqual({ ...old, start: null, mark: null });
  });

  it('gives the keys back at the end and survives a damaged settings file', async () => {
    await writeFile(path.join(root, 'shortcuts.json'), '{"enabled":"maybe"', 'utf8');
    const { shortcuts, settings } = await createShortcuts();
    expect(settings.get().enabled).toBe(true);
    shortcuts.initialize();
    expect(system.registered.size).toBe(5);
    shortcuts.dispose();
    expect(system.registered.size).toBe(0);
    await shortcuts.setEnabled(false).catch(() => undefined);
    expect(system.registered.size).toBe(0);
  });

  it('never lets an action that throws escape into the system callback', async () => {
    const settings = createShortcutSettings(path.join(root, 'shortcuts.json'));
    await settings.load();
    const log = vi.fn();
    const shortcuts = new RecorderShortcuts({ settings, globalShortcut: system, run: () => { throw new Error('boom'); }, onChange: () => undefined, log });
    shortcuts.initialize();
    expect(() => system.press('Ctrl+Alt+R')).not.toThrow();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(log).toHaveBeenCalled();
  });
});

describe('preferences file', () => {
  it('keeps what the page sent and falls back to the defaults for a bad file', async () => {
    const file = path.join(root, 'preferences.json');
    const settings = createPreferenceSettings(file);
    await settings.load();
    expect(settings.get()).toEqual(defaultPreferences());
    const sent: PreferencesRequest = { ...defaultPreferences(), start: { ...defaultPreferences().start, format: 'flac', namePrefix: '系统录音' } };
    await settings.set(sent);
    const reloaded = createPreferenceSettings(file);
    await reloaded.load();
    expect(reloaded.get()).toEqual(sent);
    await writeFile(file, '{"start":1}', 'utf8');
    await reloaded.load();
    expect(reloaded.get()).toEqual(defaultPreferences());
  });
});

describe('what a shortcut does', () => {
  function setup(phase: 'idle' | 'starting' | 'recording' | 'paused') {
    const state = { phase };
    const calls: string[] = [];
    const messages: string[] = [];
    const preferences = defaultPreferences();
    let clock = 1_000;
    const service = {
      snapshot: () => ({ phase: state.phase, activeId: state.phase === 'idle' ? null : 'current' }) as never,
      start: vi.fn(async () => { calls.push('start'); state.phase = 'recording'; }),
      pause: vi.fn(() => { calls.push('pause'); state.phase = 'paused'; }),
      resume: vi.fn(() => { calls.push('resume'); state.phase = 'recording'; }),
      stop: vi.fn(async () => { calls.push('stop'); state.phase = 'idle'; }),
      discardActive: vi.fn(async () => { calls.push('discard'); state.phase = 'idle'; }),
    };
    const commands = new RecorderCommands({ service, preferences: () => preferences, notify: message => messages.push(message), now: () => clock, log: () => undefined });
    return { commands, service, calls, messages, preferences, advance: (ms: number) => { clock += ms; } };
  }

  it('starts with what the page last sent, and says so', async () => {
    const { commands, service, messages, preferences } = setup('idle');
    await commands.run('start');
    expect(service.start).toHaveBeenCalledWith(preferences.start);
    expect(messages).toEqual([preferences.notices.started]);
    await commands.run('start');
    expect(service.start).toHaveBeenCalledTimes(1);
    expect(messages).toHaveLength(1);
  });

  it('tells when a recording could not be started', async () => {
    const { commands, service, messages, preferences } = setup('idle');
    service.start.mockRejectedValueOnce(new RecorderError('capture_failed', 'no'));
    await commands.run('start');
    expect(messages).toEqual([preferences.notices.failed]);
  });

  it('pauses and resumes with one key, and stops', async () => {
    const { commands, calls, messages, preferences } = setup('recording');
    await commands.run('pause');
    await commands.run('pause');
    await commands.run('stop');
    expect(calls).toEqual(['pause', 'resume', 'stop']);
    expect(messages).toEqual([preferences.notices.paused, preferences.notices.resumed, preferences.notices.stopped]);
  });

  it('does nothing when there is no recording to act on', async () => {
    const { commands, calls, messages } = setup('idle');
    await commands.run('pause');
    await commands.run('stop');
    await commands.run('discard');
    expect(calls).toEqual([]);
    expect(messages).toEqual([]);
  });

  it('discards only on the second press within the window', async () => {
    const { commands, calls, messages, preferences, advance } = setup('recording');
    await commands.run('discard');
    expect(calls).toEqual([]);
    expect(messages).toEqual([preferences.notices.discardArm]);
    advance(DISCARD_CONFIRM_WINDOW_MS + 1);
    await commands.run('discard');
    expect(calls).toEqual([]);
    await commands.run('discard');
    expect(calls).toEqual(['discard']);
    expect(messages.at(-1)).toBe(preferences.notices.discarded);
  });

  it('forgets the first discard press when another action comes between', async () => {
    const { commands, calls, advance } = setup('recording');
    await commands.run('discard');
    advance(100);
    await commands.run('pause');
    await commands.run('pause');
    await commands.run('discard');
    expect(calls).toEqual(['pause', 'resume']);
  });
});
