import { describe, expect, it } from 'vitest';
import { clips, initialEdit, muteRange, point, setLevel } from '../../src/audio-editor/timeline';
import { PLAIN } from '../../src/media-editing/look';
import { cutBudget, exportMix, scopeIssue, toggleSolo } from '../../src/media-editing/export-plan';
import { selectMatches, type Mapped } from '../../src/media-editing/timeline';

const dual = () => initialEdit(100, { system: 75, input: 95 });

describe('the requested export range stays explicit', () => {
  it('blocks an empty selection and accepts the new range without changing scope', () => {
    expect(scopeIssue('selection', point(90), 2)).toBe('selection');
    expect(scopeIssue('selection', { start: 20, end: 28 }, 1)).toBeNull();
    expect(scopeIssue('all', point(0), 1)).toBeNull();
  });

  it.each(['clips', 'split'] as const)('counts logical clips for %s, including after shortening a pause', scope => {
    const edit = dual();
    edit.parts = [{ start: 0, end: 30 }, { start: 70, end: 100 }];
    expect(scopeIssue(scope, edit.selection, clips(edit).length)).toBeNull();
    edit.glue = [70];
    expect(scopeIssue(scope, edit.selection, clips(edit).length)).toBe('pieces');
  });
});

describe('direct sharing limit on an exact cut', () => {
  const project = {
    frames: Float64Array.from({ length: 1501 }, (_, i) => i * 1920),
    width: 1920, height: 1080, aspect: 1, hdr: 'none', exact: true,
  };
  const clip = { parts: [{ start: 0, end: 60 * 48000 }] };
  it('counts the frames and duration actually kept with speed and scaling', () => {
    const original = cutBudget(project, [clip], PLAIN, null, 1, 10_000_000);
    const fast = cutBudget(project, [clip], { ...PLAIN, speed: 200 }, 720, 1, 10_000_000);
    if (!original.ok || !fast.ok) throw new Error('Expected two usable budgets');
    expect(fast.budget.audioBitRate).toBe(192000);
    expect(fast.budget.videoBitRate).toBeGreaterThan(original.budget.videoBitRate);
    expect(fast.budget.minimumBitRate).toBeLessThan(original.budget.minimumBitRate);
    expect(cutBudget(project, [clip], PLAIN, null, 1, 1_000_000)).toMatchObject({ reason: 'small' });
  });
  it('rejects a multi-output plan, missing audio and any non-SDR source', () => {
    expect(cutBudget(project, [clip, clip], PLAIN, null, 1, 50_000_000).ok).toBe(false);
    expect(cutBudget(project, [clip], PLAIN, null, null, 50_000_000).ok).toBe(false);
    expect(cutBudget({ ...project, hdr: 'hlg' }, [clip], PLAIN, null, 1, 50_000_000).ok).toBe(false);
  });
});

describe('dual recording export summary', () => {
  it('restores only a known solo and keeps earlier manual mutes and later gain edits', () => {
    const edit = dual(), original = edit.stems!;
    original.input.muted = true;
    expect(exportMix(edit, false)).toEqual({ route: 'system', partial: false });
    const solo = toggleSolo(original, 'input');
    expect(exportMix({ ...edit, stems: solo.stems }, false)?.route).toBe('input');
    const other = toggleSolo(solo.stems, 'system', solo.solo);
    other.stems.system.gain = 110;
    const restored = toggleSolo(other.stems, 'system', other.solo);
    expect(restored.solo).toBeUndefined();
    expect(restored.stems).toEqual({ ...original, system: { ...original.system, gain: 110 } });
    expect(original.system.gain).toBe(75);
    expect(original.input.muted).toBe(true);
  });

  it('distinguishes whole-track gain zero, master mute and a non-stem draft', () => {
    const edit = dual();
    expect(exportMix(initialEdit(100), false)).toBeNull();
    expect(exportMix(edit, false)).toEqual({ route: 'both', partial: false });
    edit.stems!.system.gain = 0;
    expect(exportMix(edit, false)).toEqual({ route: 'input', partial: false });
    expect(exportMix({ ...edit, muted: true }, false)?.route).toBe('none');
    expect(exportMix({ ...edit, gain: 0 }, false)?.route).toBe('none');
    edit.stems!.input.muted = true;
    expect(exportMix(edit, false)?.route).toBe('none');
  });

  it('intersects the actual selected source intervals with local mutes and shortened stems', () => {
    const edit = dual();
    edit.parts = [{ start: 10, end: 30 }, { start: 70, end: 100 }];
    edit.selection = { start: 15, end: 25 };
    const muted = muteRange(edit, 'system')!;
    expect(exportMix(muted, false)).toEqual({ route: 'both', partial: true });
    expect(exportMix(muted, true)).toEqual({ route: 'input', partial: true });
    expect(exportMix(muted, true, { system: 100, input: 25 })).toEqual({ route: 'none', partial: true });
    expect(exportMix(setLevel(muted, 0)!, true)).toEqual({ route: 'none', partial: true });
    expect(exportMix({ ...muted, selection: { start: 25, end: 40 } }, true)).toEqual({ route: 'both', partial: false });
  });
});

describe('bulk caption selection', () => {
  const row = (index: number, removed = false): Mapped => ({
    index, source: { start: index, end: index + 1, text: 'line' }, review: false,
    output: removed ? null : { start: index, end: index + 1 },
  });
  it('adds across searches, skips cut lines and only replaces on an explicit request', () => {
    const first = selectMatches(new Set(), [row(1), row(2), row(3)]);
    const other = [row(3), row(4), row(5), row(6), row(7), row(8, true)];
    expect([...selectMatches(first, other)]).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect([...selectMatches(first, other, true)]).toEqual([3, 4, 5, 6, 7]);
    expect([...first]).toEqual([1, 2, 3]);
  });
});
