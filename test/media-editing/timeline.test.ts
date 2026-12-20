import { describe, expect, it } from 'vitest';
import { cut, initialEdit, RATE, type Span } from '../../src/audio-editor/timeline';
import { fromText, mapCaptions, mappedFiles, planCuts, snap, sourceAt } from '../../src/media-editing/timeline';
import { parseCaptions } from '../../electron/main/media-editing/captions';
import { assertLegacyEditorChannelAllowed } from '../../electron/preload/audio-editor-api';

const s = (start: number, end: number) => ({ start: start * RATE, end: end * RATE });
const edit = cut({ ...initialEdit(24 * RATE), selection: s(8, 11) }, 'delete')!;
const cues = [s(7, 12), s(8, 11), s(12, 14), s(7, 8), s(11, 12)].map((p, i) => ({ ...p, text: 'Line ' + i }));

describe('source intervals → edited timeline', () => {
  it('removes complete deletions, shifts surviving lines, and marks crossings once without splitting dialogue', () => {
    const mapped = mapCaptions(cues, edit.parts);
    expect(mapped.map(m => m.output)).toEqual([s(7, 9), null, s(9, 11), s(7, 8), s(8, 9)]);
    expect(mapped.map(m => m.review)).toEqual([true, false, false, false, false]);
    expect(sourceAt(edit.parts, 8 * RATE)).toBe(11 * RATE);
    const result = mappedFiles({ name: 'dialogue.srt', cues }, edit.parts);
    expect(result.srt.match(/Line 0/g)).toHaveLength(1);
    expect(result.srt).not.toContain('Line 1');
    expect(result.srt).toContain('00:00:09,000 --> 00:00:11,000\nLine 2');
    expect(JSON.parse(result.mapping).cues[0].review).toBe(true);
  });
  it('leaves adjacent splits intact and clips partial cues on separately saved clips', () => {
    expect(mapCaptions(cues, [s(0, 8), s(8, 24)])[0].review).toBe(false);
    expect(mapCaptions(cues, [s(11, 24)])[0]).toMatchObject({ output: s(0, 1), review: true });
    expect(mappedFiles({ name: 'cut', cues }, [s(16, 20)]).srt).toBe('');
  });
  it('unions overlapping checks in time order without reintroducing deleted dialogue', () => {
    expect(fromText(edit.parts, [s(13, 14), s(7, 12), s(12, 13.5)])).toEqual([s(7, 8), s(11, 14)]);
    expect(fromText(edit.parts, [s(8, 11)])).toEqual([]);
  });
  it('steps by VFR presentation time and switches sides at a join', () => {
    const frames = new Float64Array([0, 1600, 3200, 8000, 8800, 12000]);
    const parts: Span[] = [{ start: 0, end: 3200 }, { start: 8000, end: 12000 }];
    expect(snap(parts, frames, 3200, -1)).toBe(1600);
    expect(snap(parts, frames, 3200, 1)).toBe(4000);
    expect(snap(parts, frames, 7200, -1)).toBe(4000);
    expect(fromText(parts, [{ start: 1800, end: 8200 }], frames)).toEqual([{ start: 1600, end: 3200 }, { start: 8000, end: 8800 }]);
  });
  it('computes actual keyframe bounds and refuses to silently join disjoint stream copies', () => {
    const keys = [0, 4, 8, 12, 16, 20].map(n => n * RATE);
    expect(planCuts(edit, 'all', 'copy', keys, 24 * RATE)).toEqual([]);
    expect(planCuts(edit, 'split', 'copy', keys, 24 * RATE).map(p => p.parts[0])).toEqual([s(0, 8), s(8, 24)]);
    expect(planCuts({ ...edit, selection: s(9, 11) }, 'selection', 'copy', keys, 24 * RATE)[0]).toEqual({ wanted: [s(12, 14)], parts: [s(12, 16)] });
  });
  it.each([['srt','1\n00:00:01,000 --> 00:00:02,000\n你好\n'], ['vtt', 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n你好\n'],
    ['lrc', '[00:01.00]你好\n[00:02.00]再见']])('imports studio %s times', (ext, text) => {
    expect(parseCaptions(Buffer.from(text), 'test.' + ext, 4 * RATE).cues[0]).toEqual({ ...s(1, 2), text: '你好' });
  });
  it('isolates the trimmer from the legacy preload', () => {
    expect(() => assertLegacyEditorChannelAllowed('video-trimmer:drop')).toThrow();
    expect(() => assertLegacyEditorChannelAllowed('video-trimmer:start')).toThrow();
  });
});
