import { describe, expect, it, vi } from 'vitest';
import { cut, duration, editSchema, formatTime, initialEdit, parseTime, RATE, seam, slice, timeline, validEdit, editedAt, splitAt } from '../../src/audio-editor/timeline';
import { assertLegacyEditorChannelAllowed } from '../../electron/preload/audio-editor-api';
import { render, type Input } from '../../electron/main/audio-editor/render';

const base = { ...initialEdit(24 * RATE), selection: { start: 8 * RATE, end: 11 * RATE }, cursor: 9 * RATE };
describe('non-destructive timeline', () => {
  it('maps original 12s to edited 9s, including a second cut across the join', () => {
    const next = cut(base, 'delete')!;
    expect(duration(next.parts)).toBe(21 * RATE);
    expect(slice(next.parts, 9 * RATE, 10 * RATE)).toEqual([{ start: 12 * RATE, end: 13 * RATE }]);
    expect(slice(next.parts, 7 * RATE, 9 * RATE)).toEqual([{ start: 7 * RATE, end: 8 * RATE }, { start: 11 * RATE, end: 12 * RATE }]);
    expect(base.parts).toEqual(initialEdit(24 * RATE).parts);
    expect(timeline(next.parts).map(p => p.start)).toEqual([0, 8 * RATE]);
  });
  it('preserves one-sample spans and rejects empty or total deletes and duplicate splits', () => {
    const small = { ...initialEdit(3), cursor: 1, selection: { start: 1, end: 2 } };
    const split = cut(small, 'split')!;
    expect(cut(split, 'split')).toBeNull();
    expect(cut(small, 'keep')!.parts).toEqual([small.selection]);
    expect(cut(small, 'delete')!.parts).toEqual([{ start: 0, end: 1 }, { start: 2, end: 3 }]);
    expect(cut(initialEdit(4), 'delete')).toBeNull();
    expect(cut({ ...small, selection: { start: 0, end: 3 } }, 'delete')).toBeNull();
  });
  it('auditions only the 1.5s before and after a proposed cut, clipping at either end', () => {
    const plan = seam(base)!;
    expect(slice(plan.edit.parts, plan.start, plan.end)).toEqual([
      { start: 6.5 * RATE, end: 8 * RATE }, { start: 11 * RATE, end: 12.5 * RATE },
    ]);
    expect(seam({ ...base, selection: { start: 0, end: RATE } })).toMatchObject({ start: 0, end: 1.5 * RATE });
    expect(seam({ ...base, selection: { start: RATE, end: 24 * RATE } })).toMatchObject({ start: 0, end: RATE });
  });
  it('rejects untrusted drafts with overlaps, out-of-range references, illegal effects and injected options', () => {
    expect(editSchema.safeParse({ ...base, args: ['-i'] }).success).toBe(false);
    expect(editSchema.safeParse({ ...base, gain: -15 }).success).toBe(false);
    expect(editSchema.safeParse({ ...base, cursor: 3.4 }).success).toBe(false);
    expect(validEdit({ ...base, parts: [...base.parts, ...base.parts] }, 100 * RATE)).toBe(false);
    expect(validEdit(base, 12 * RATE)).toBe(false);
    expect(validEdit({ ...base, selection: { start: 5, end: 4 } }, 24 * RATE)).toBe(false);
  });
  it('handles long timelines without allocating PCM for the full source', () => {
    const end = RATE * 3600 * 12;
    expect(slice(initialEdit(end).parts, end - RATE, end)).toEqual([{ start: end - RATE, end }]);
    expect(parseTime('12:00:00.000')).toBe(end);
    expect(formatTime(end - RATE / 1000)).toBe('11:59:59.999');
    expect(parseTime('1,5')).toBe(RATE * 1.5);
    expect(parseTime('01:70')).toBeNull();
    expect(parseTime('-1')).toBeNull();
  });
  it('keeps every editor channel private to the narrow preload', () => {
    for (const name of ['drop', 'recording', 'save', 'export', 'output']) {
      expect(() => assertLegacyEditorChannelAllowed('audio-editor:' + name)).toThrow();
    }
  });
});

function fixture() {
  const run = vi.fn(async (_tool: string, args: string[]) => {
    const n = Math.round(Number(args[args.indexOf('-t') + 1]) * RATE);
    const data = Buffer.alloc(n * 4);
    for (let i = 0; i < data.length; i += 4) {
      data.writeInt16LE(25000, i);
      data.writeInt16LE(-25000, i + 2);
    }
    return { status: 'closed', exitCode: 0, stdout: data };
  });
  const input = { runtime: { run }, signal: new AbortController().signal, track: { channels: 2, index: 3, frames: RATE * 24 },
    path: 'test.mp4', demuxer: 'mov' } as unknown as Input;
  return { input, run };
}
describe('bounded PCM renderer', () => {
  it('pins the selected track and demuxer, decodes retained ranges only and saturates both channels', async () => {
    const { input, run } = fixture();
    const plan = seam(base)!;
    const bytes = await render(input, { ...plan.edit, gain: 200 }, plan);
    expect(bytes.length).toBe(3 * RATE * 4);
    expect(bytes.readInt16LE(0)).toBe(32767);
    expect(bytes.readInt16LE(2)).toBe(-32768);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0][1].join(' ')).toContain('-ss 4.00000000 -f mov -protocol_whitelist file -i file:test.mp4 -map 0:3');
    expect(run.mock.calls[1][1]).toContain('9.00000000');
    expect(run.mock.calls[0][1].join(' ')).toContain('atrim=start_sample=120000:end_sample=192000');
  });
  it('produces identical fades across chunk boundaries and when exporting the selection', async () => {
    const { input } = fixture();
    const edit = { ...initialEdit(RATE), fadeIn: RATE / 5, fadeOut: RATE / 5 };
    const whole = await render(input, edit, { start: 0, end: RATE });
    expect(whole.readInt16LE(0)).toBe(0);
    expect(whole.readInt16LE(whole.length - 4)).toBe(0);
    const part = await render(input, edit, { start: 4800, end: 7200 });
    expect(part.readInt16LE(0)).toBe(12500);
    expect(part.equals(whole.subarray(4800 * 4, 7200 * 4))).toBe(true);
  });
  it('rejects failed, short and oversized decodes', async () => {
    const { input, run } = fixture();
    run.mockResolvedValueOnce({ status: 'closed', exitCode: 0, stdout: Buffer.alloc(4) });
    await expect(render(input, base, { start: 0, end: RATE })).rejects.toThrow();
    await expect(render(input, base, { start: 0, end: 31 * RATE })).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

it('finds moments of the source again and splits at them', () => {
  const edit = { ...initialEdit(100), parts: [{ start: 0, end: 30 }, { start: 50, end: 100 }], glue: [50], cursor: 35, names: [{ at: 60, text: 'B' }] };
  expect([10, 30, 49, 50, 99, 100].map(at => editedAt(edit.parts, at))).toEqual([10, null, null, 30, 79, null]);
  const next = splitAt(edit, [70, 10, 40, 50, 0])!;
  expect(next.parts).toEqual([{ start: 0, end: 10 }, { start: 10, end: 30 }, { start: 50, end: 70 }, { start: 70, end: 100 }]);
  expect(next.glue).toEqual([]);
  expect(next.cursor).toBe(35);
  expect(next.names).toEqual(edit.names);
  expect(splitAt(next, [70, 10, 40, 50])).toBeNull();
  expect(splitAt(edit, [40, 0])).toBeNull();
});
