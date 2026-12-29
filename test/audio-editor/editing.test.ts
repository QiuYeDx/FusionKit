import { describe, expect, it, vi } from 'vitest';
import {
  clipName, clips, cut, duration, editSchema, initialEdit, levelAt, RATE, selectionLevel, setLevel, setName, takeOut, validEdit, type Edit,
} from '../../src/audio-editor/timeline';
import { BIN, excess, findPauses, loudness, suggestThreshold } from '../../src/audio-editor/pauses';
import { render, type Input } from '../../electron/main/audio-editor/render';

const s = (start: number, end: number) => ({ start: start * RATE, end: end * RATE });
const base = (selection = s(0, 0)): Edit => ({ ...initialEdit(24 * RATE), selection });

describe('volume of a selection', () => {
  it('replaces, splits and merges ranges, and 100% removes them', () => {
    const quiet = setLevel(base(s(4, 10)), 50)!;
    const hole = setLevel({ ...quiet, selection: s(6, 8) }, 0)!;
    expect(hole.levels).toEqual([{ ...s(4, 6), gain: 50 }, { ...s(6, 8), gain: 0 }, { ...s(8, 10), gain: 50 }]);
    expect(validEdit(hole, 24 * RATE)).toBe(true);
    expect([3, 5, 7, 9, 10].map(at => levelAt(hole.levels, at * RATE))).toEqual([100, 50, 0, 50, 100]);
    expect(selectionLevel({ ...hole, selection: s(6, 8) })).toBe(0);
    expect(selectionLevel({ ...hole, selection: s(5, 7) })).toBeNull();
    expect(selectionLevel({ ...hole, selection: s(11, 12) })).toBe(100);
    expect(setLevel(hole, 50)!.levels).toEqual(quiet.levels);
    expect(setLevel({ ...hole, selection: s(0, 24) }, 100)!.levels).toEqual([]);
    expect(setLevel(base(), 50)).toBeNull();
  });
  it('stays on the same sound after an earlier cut', () => {
    const next = cut({ ...setLevel(base(s(12, 14)), 0)!, selection: s(2, 5) }, 'delete')!;
    expect(selectionLevel({ ...next, selection: s(9, 11) })).toBe(0);
    expect(selectionLevel({ ...next, selection: s(8, 9) })).toBe(100);
  });
});

describe('clips, names and drafts', () => {
  it('names clips, survives trims and forgets deleted ones', () => {
    let edit = cut({ ...base(), cursor: 8 * RATE }, 'split')!;
    edit = setName(edit, clips(edit)[1], ' 第二/段. ');
    expect(clips(edit).map(c => c.name)).toEqual(['', '第二段']);
    const trimmed = cut({ ...edit, selection: s(7, 10) }, 'delete')!;
    expect(clips(trimmed).map(c => c.name)).toEqual(['', '第二段']);
    expect(cut({ ...edit, selection: s(8, 24) }, 'delete')!.names).toEqual([]);
    expect(clipName('../a:b\u202e|')).toBe('..ab');
    expect(clipName(' .. ')).toBe('');
  });
  it('opens drafts from before fades had a length', () => {
    const { levels, glue, names, ...old } = initialEdit(RATE);
    expect([levels, glue, names]).toEqual([[], [], []]);
    expect(editSchema.parse({ ...old, fadeIn: true, fadeOut: false })).toEqual({ ...initialEdit(RATE), fadeIn: RATE / 5 });
    expect(editSchema.safeParse({ ...old, fadeIn: 31 * RATE }).success).toBe(false);
  });
});

describe('long pauses', () => {
  /** Speech at -12 dB, a room at -52 dB, one click in the second pause. */
  const peaks = Array.from({ length: 3000 }, (_, i) => {
    const at = i / 100;
    if (i === 1500) return 0.3;
    return (at >= 4 && at < 6) || (at >= 14 && at < 17) || at >= 22 ? 0.0025 : 0.25;
  });
  const edit = base();
  const levels = loudness(edit, () => peaks);
  it('finds them between the voice and the room, across a click', () => {
    const threshold = suggestThreshold(levels);
    expect(threshold).toBeGreaterThan(-52);
    expect(threshold).toBeLessThan(-12);
    expect(findPauses(levels, threshold, RATE, 24 * RATE)).toEqual([s(4, 6), s(14, 17), s(22, 24)]);
    expect(findPauses(levels, threshold, 2.5 * RATE, 24 * RATE)).toEqual([s(14, 17)]);
    expect(findPauses(new Float32Array(100).fill(-100), -45, RATE / 2, 100 * BIN)).toEqual([]);
  });
  it('does not offer a stretch the user silenced, whose length is wanted', () => {
    const silenced = setLevel({ ...edit, selection: s(8, 11) }, 0)!;
    expect(Array.from(loudness(silenced, () => peaks))).toEqual(Array.from(levels));
  });
  it('keeps some of each, on the side of the speech at either end', () => {
    expect(excess(s(4, 6), RATE, 24 * RATE)).toEqual(s(4.5, 5.5));
    expect(excess(s(22, 24), RATE, 24 * RATE)).toEqual(s(23, 24));
    expect(excess(s(0, 3), RATE, 24 * RATE)).toEqual(s(0, 2));
  });
  it('takes them out together without making clips of the pieces', () => {
    const split = cut({ ...edit, cursor: 10 * RATE }, 'split')!;
    const next = takeOut({ ...split, cursor: 12 * RATE }, [s(4.5, 5.5), s(15, 16), s(23, 24)])!;
    expect(duration(next.parts)).toBe(21 * RATE);
    expect(next.cursor).toBe(11 * RATE);
    expect(next.parts).toHaveLength(4);
    expect(clips(next).map(c => [c.start / RATE, c.end / RATE])).toEqual([[0, 9], [9, 21]]);
    // Cutting on a joint opens it.
    expect(clips(cut({ ...next, cursor: 4.5 * RATE }, 'split')!)).toHaveLength(3);
    // A pause around the border of two clips leaves the border.
    expect(clips(takeOut(split, [s(9.5, 10.5)])!)).toHaveLength(2);
    expect(takeOut(edit, [s(0, 24)])).toBeNull();
    expect(takeOut(edit, [])).toBeNull();
  });
});

describe('rendered volumes', () => {
  const run = vi.fn(async (_tool: string, args: string[]) => {
    const data = Buffer.alloc(Math.round(Number(args[args.indexOf('-t') + 1]) * RATE) * 2);
    for (let i = 0; i < data.length; i += 2) data.writeInt16LE(10000, i);
    return { status: 'closed', exitCode: 0, stdout: data };
  });
  const input = { runtime: { run }, signal: new AbortController().signal, track: { channels: 1, index: 0, frames: RATE * 24 }, path: 'a.wav', demuxer: 'wav' } as unknown as Input;
  const at = (pcm: Buffer, second: number) => pcm.readInt16LE(Math.round(second * RATE) * 2);
  it('ramps into a range, alike in any window, and is hard at a cut', async () => {
    const quiet = setLevel(base(s(2, 3)), 0)!;
    const whole = await render(input, quiet, s(0, 5));
    expect([1.9, 2, 2.1, 2.9, 3, 3.1].map(t => at(whole, t))).toEqual([10000, 5000, 0, 0, 5000, 10000]);
    const part = await render(input, quiet, s(2.5, 3.5));
    expect(part.equals(whole.subarray(2.5 * RATE * 2, 3.5 * RATE * 2))).toBe(true);
    const ends = cut({ ...quiet, selection: s(1, 3) }, 'keep')!;
    expect(at(await render(input, ends, s(0, 2)), 2 - 1 / RATE)).toBe(0);
  });
  it('applies selection fades only to that audition and export and leaves full playback alone', async () => {
    const edit = { ...base(s(4, 6)), selectionFade: RATE / 10 };
    const full = await render(input, edit, edit.selection);
    const copy = await render(input, edit, edit.selection, true);
    expect([at(full, 0), at(copy, 0), at(copy, 0.05), at(copy, 1), at(copy, 2 - 1 / RATE)]).toEqual([10000, 0, 5000, 10000, 0]);
    const half = await render(input, edit, s(5, 6), true);
    expect(half.equals(copy.subarray(RATE * 2))).toBe(true);
    const joined = cut(base(s(2, 3)), 'delete')!;
    expect(at(await render(input, { ...joined, softenCuts: true }, s(1, 3)), 1)).toBe(0);
    const split = cut({ ...base(), cursor: 2 * RATE }, 'split')!;
    expect(at(await render(input, { ...split, softenCuts: true }, s(1, 3)), 1)).toBe(10000);
  });
  it('dips at a shortened pause only', async () => {
    const joined = await render(input, takeOut(base(), [s(2, 3)])!, s(1, 3));
    expect(at(joined, 1)).toBe(0);
    expect(at(joined, 1.01)).toBe(10000);
    const hard = await render(input, cut(base(s(2, 3)), 'delete')!, s(1, 3));
    expect(at(hard, 1)).toBe(10000);
  });
});
