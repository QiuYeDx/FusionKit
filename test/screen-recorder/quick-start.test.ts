import { describe, expect, it, vi } from 'vitest';
import { ScreenRecorderError } from '../../electron/main/screen-recorder/errors';
import { QuickStart, type QuickStartDependencies } from '../../electron/main/screen-recorder/quick-start';
import type { QuickStartPlan, ScreenSource } from '../../src/screen-recorder/contract';

const source = (id: string, name = id): ScreenSource => ({ id, kind: id.startsWith('screen') ? 'screen' : 'window', name, size: id.startsWith('screen') ? { width: 100, height: 100 } : null, thumbnail: '', icon: '' });
const plan: QuickStartPlan = {
  key: 'Ctrl+F9', mode: 'screen', sourceId: null, region: null,
  regionKey: null, regionTexts: { hint: 'Draw', start: 'Start', cancel: 'Cancel' },
  settings: { systemSound: true, microphoneId: null, resolution: 'source', fps: 60, quality: 'game', countdown: 3, minimize: true, stopAfter: 0, controls: null, namePrefix: 'x' },
};
function setup(change: Partial<QuickStartDependencies> = {}) {
  const keys = new Map<string, () => void>();
  const start = vi.fn(async () => undefined), refused = vi.fn();
  const quick = new QuickStart({
    shortcuts: { register: (key, run) => { keys.set(key, run); return true; }, unregister: key => { keys.delete(key); } },
    busy: () => false, list: async kind => kind === 'screen' ? [source('screen:1:0', 'Left'), source('screen:2:0', 'Right')] : [source('window:7:0')],
    atCursor: screens => screens[1], focused: () => false, start, selectAndStart: vi.fn(), refused, log: vi.fn(), ...change,
  });
  return { quick, keys, start, refused };
}

describe('start shortcut', () => {
  it('holds one key at a time and says whether it works', () => {
    const { quick, keys } = setup();
    expect(quick.state().start).toBeNull();
    quick.set(plan);
    quick.set({ ...plan, key: 'Ctrl+F10' });
    expect([...keys.keys()]).toEqual(['Ctrl+F10']);
    expect(quick.state().start).toEqual({ accelerator: 'Ctrl+F10', active: true });
    quick.set({ ...plan, key: null });
    expect([keys.size, quick.state().start]).toEqual([0, null]);
    quick.set(plan);
    quick.dispose();
    expect(keys.size).toBe(0);
    const taken = setup({ shortcuts: { register: () => false, unregister: () => undefined } });
    taken.quick.set(plan);
    expect(taken.quick.state().start).toEqual({ accelerator: 'Ctrl+F9', active: false });
  });

  it('keeps independent registrations, swaps and releases both, and reports a conflict on just one', () => {
    const { quick, keys } = setup();
    quick.set({ ...plan, regionKey: 'Ctrl+F10' });
    quick.set({ ...plan, key: 'Ctrl+F10', regionKey: 'Ctrl+F9' });
    expect([...keys.keys()]).toEqual(['Ctrl+F10', 'Ctrl+F9']);
    quick.dispose();
    expect(keys.size).toBe(0);
    const partial = setup({ shortcuts: { register: key => key === plan.key, unregister: vi.fn() } });
    partial.quick.set({ ...plan, regionKey: 'Ctrl+F10' });
    expect(partial.quick.state()).toEqual({ start: { accelerator: plan.key, active: true }, region: { accelerator: 'Ctrl+F10', active: false } });
  });

  it('selects on the pointer display regardless of page mode, blocking both keys until dismissed', async () => {
    let dismiss!: () => void;
    const selectAndStart = vi.fn(() => new Promise<void>(resolve => { dismiss = resolve; }));
    const { quick, keys, start, refused } = setup({ selectAndStart });
    quick.set({ ...plan, mode: 'window', sourceId: 'window:7:0', regionKey: 'Ctrl+F10' });
    const pending = quick.press('region');
    await vi.waitFor(() => expect(selectAndStart).toHaveBeenCalledWith(source('screen:2:0', 'Right'), { ...plan.settings, minimize: false, countdown: 0 }, plan.regionTexts));
    for (const press of keys.values()) press();
    dismiss();
    await pending;
    expect(selectAndStart).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
    await quick.press();
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'window:7:0', region: null }));
  });

  it('never substitutes another screen if the pointer display cannot be matched', async () => {
    const selectAndStart = vi.fn();
    const { quick, start, refused } = setup({ selectAndStart, atCursor: () => undefined });
    quick.set({ ...plan, key: null, regionKey: 'Ctrl+F10' });
    await quick.press('region');
    expect(refused).toHaveBeenCalledWith('source_missing');
    expect(selectAndStart).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('starts at once with the settings of the page and leaves a window alone that is not in front', async () => {
    const { quick, keys, start } = setup();
    quick.set(plan);
    keys.get('Ctrl+F9')!();
    await vi.waitFor(() => expect(start).toHaveBeenCalledWith({ ...plan.settings, sourceId: 'screen:2:0', region: null, countdown: 0, minimize: false }));
    const front = setup({ focused: () => true });
    front.quick.set({ ...plan, sourceId: 'screen:1:0' });
    await front.quick.press();
    expect(front.start).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'screen:1:0', minimize: true }));
  });

  it('finds the screen a frame was drawn on', async () => {
    const { quick, start, refused } = setup();
    const frame = { x: 0, y: 0, width: 0.5, height: 0.5 };
    quick.set({ ...plan, mode: 'region', region: { screen: 'Right', width: 100, height: 100, frame } });
    await quick.press();
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'screen:2:0', region: frame }));
    quick.set({ ...plan, mode: 'region', region: { screen: 'Right', width: 200, height: 100, frame } });
    await quick.press();
    expect(refused.mock.calls).toEqual([['source_missing']]);
  });

  it('never records something else than what was chosen', async () => {
    const { quick, start, refused } = setup();
    for (const change of [{ mode: 'window' }, { mode: 'window', sourceId: 'window:8:0' }, { mode: 'region' }, { sourceId: 'screen:9:0' }] as const) { quick.set({ ...plan, ...change }); await quick.press(); }
    expect(refused.mock.calls.flat()).toEqual(['nothing_chosen', 'source_missing', 'nothing_chosen', 'source_missing']);
    expect(start).not.toHaveBeenCalled();
  });

  it('does nothing while a recording runs, starts once, and tells what went wrong', async () => {
    const running = setup({ busy: () => true });
    running.quick.set(plan);
    await running.quick.press();
    expect(running.start).not.toHaveBeenCalled();
    const { quick, start, refused } = setup();
    quick.set(plan);
    await Promise.all([quick.press(), quick.press()]);
    expect(start).toHaveBeenCalledOnce();
    start.mockRejectedValueOnce(new ScreenRecorderError('busy', 'no'));
    await quick.press();
    expect(refused).not.toHaveBeenCalled();
    start.mockRejectedValueOnce(new ScreenRecorderError('sound_denied', 'no'));
    await quick.press();
    expect(refused).toHaveBeenCalledWith('sound_denied');
  });
});
