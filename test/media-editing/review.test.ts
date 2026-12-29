import { describe, expect, it } from 'vitest';
import { clips, initialEdit, RATE, splitAt } from '../../src/audio-editor/timeline';
import { addFavorites, favoriteClips, planCuts } from '../../src/media-editing/timeline';
import { reviewCopies, reviewCursor, adjustSelection, collectLines, nextBoundary, protectedPauses, protectSelection } from '../../src/media-editing/review';

const s = (a: number, b: number) => ({ start: a * RATE, end: b * RATE });

describe('selection, markers and spoken lines', () => {
  it('keeps favorites in source order, filters cut or excluded items and never rejoins deleted frames in exact mode', () => {
    const base = initialEdit(20 * RATE);
    const edit = addFavorites(base, [s(15, 18), s(1, 8), s(1, 8), s(12, 13)])!;
    expect(base.favorites).toBeUndefined();
    expect(edit.favorites).toHaveLength(3);
    edit.parts = [s(0, 4), s(6, 9), s(14, 19)];
    edit.favorites[2].enabled = false;
    expect(favoriteClips(edit)).toMatchObject([{ start: RATE, end: 6 * RATE }]);
    expect(planCuts(edit, 'favorites', 'exact', [], 20 * RATE)[0].parts).toEqual([s(1, 4), s(6, 8)]);
    expect(planCuts(edit, 'favorites', 'copy', [0, 10 * RATE], 20 * RATE)).toEqual([]);
    expect(addFavorites(edit, Array.from({ length: 201 }, (_, i) => ({ start: i, end: i + 1 })))).toBeNull();
  });

  it('pins a review of removed footage to its cut even in a later part of the recording', () => {
    const parts = [s(4, 6), s(9, 12)];
    expect([1, 5, 7, 9, 10, 15].map(n => reviewCursor(parts, n * RATE) / RATE)).toEqual([0, 1, 2, 2, 3, 5]);
  });
  it('prioritizes restored deleted footage and overlap without changing export order', () => {
    const plans = [
      { wanted: [s(1, 4)], parts: [s(0, 4)] },
      { wanted: [s(5, 7)], parts: [s(4, 8)] },
      { wanted: [s(7, 9)], parts: [s(4, 12)] },
    ];
    const checks = reviewCopies(plans, [s(0, 4), s(5, 10)], [{ ...s(8, 10), text: 'ending' }]);
    expect(checks[0]).toMatchObject({ i: 2, deleted: 3 * RATE, overlap: true, captions: true });
    expect(checks.at(-1)?.i).toBe(0);
    expect(plans[0].wanted[0]).toEqual(s(1, 4));
  });
  it('keeps names at the markers, navigates strict boundaries and never inverts a range', () => {
    const edit = splitAt(initialEdit(8 * RATE), [2 * RATE, 4 * RATE], ['Intro', 'Answer'])!;
    expect(clips(edit).map(p => p.name)).toEqual(['', 'Intro', 'Answer']);
    expect(nextBoundary(edit, 2 * RATE, 1)).toBe(4 * RATE);
    expect(nextBoundary(edit, 2 * RATE, -1)).toBe(0);
    expect(adjustSelection(s(1, 2), 'start', 3 * RATE, 8 * RATE).start).toBe(2 * RATE - 1);
    expect(adjustSelection(s(1, 2), 'end', 10 * RATE, 8 * RATE).end).toBe(8 * RATE);
  });
  it('follows the original words, protected selection and marks through an earlier deletion', () => {
    const original = protectSelection({ ...initialEdit(15 * RATE), selection: s(6, 7) })!;
    const guarded = protectedPauses({ ...original, parts: [s(0, 2), s(5, 15)] }, [s(10, 11)], [12 * RATE]);
    expect([guarded(s(3, 4)), guarded(s(7, 8)), guarded(s(9, 10)), guarded(s(1, 2))]).toEqual([true, true, true, false]);
  });
  it('pads before snapping, merges overlaps and keeps deleted video out', () => {
    const parts = [s(0, 2), s(3, 7)];
    const frames = Array.from({ length: 8 }, (_, i) => i * RATE);
    expect(collectLines(parts, [s(1.2, 1.9), s(3.1, 3.5), s(4, 4.2)], 300, 300, frames)).toEqual([s(0, 2), s(3, 5)]);
  });
});
