import { describe, expect, it } from 'vitest';
import { cut, initialEdit, slice, RATE, type Span } from '../../src/audio-editor/timeline';
import { activeCue, cueSelection, reviewCount, fromText, mapCaptions, mappedFiles, planCuts, snap, sourceAt } from '../../src/media-editing/timeline';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { publishGroup } from '../../electron/main/media-editing/publish';
import { exportText, parseCaptions } from '../../electron/main/media-editing/captions';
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
  it('uses identical outward frame boundaries for click and keep, even at a cut and VFR boundaries', () => {
    const frames = new Float64Array([0, 1920, 3840, 6100, 7200, 9200, 14400]);
    const parts = [{ start: 0, end: 3840 }, { start: 7200, end: 14400 }];
    expect(cueSelection(parts, { start: 480, end: 720 }, frames)).toEqual({ start: 0, end: 1920 });
    expect(cueSelection(parts, { start: 3839, end: 7201 }, frames)).toEqual({ start: 1920, end: 5840 });
    expect(cueSelection(parts, { start: 3840, end: 7200 }, frames)).toBeNull();
    expect(cueSelection(parts, { start: 9199, end: 9200 }, frames)).toEqual({ start: 3840, end: 5840 });
    for (let start = 0; start < 14400; start += 37) {
      const cue = { start, end: start + 5 };
      const kept = fromText(parts, [cue], frames);
      const selection = cueSelection(parts, cue, frames);
      if (!kept.length) expect(selection).toBeNull();
      else expect(slice(parts, selection!.start, selection!.end)).toEqual(kept);
    }
  });

  it('counts crossings exactly once across overlaps, adjacent clips and caption revisions', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ start: (i * 191) % 513, end: (i * 191) % 513 + i % 47 + 1, text: String(i) }));
    rows.push({ start: 0, end: 620, text: 'long' });
    for (let i = 0; i < 128; i++) {
      const parts = [{ start: i, end: i + 40 }, { start: i + 40, end: i + 70 }, { start: i + 100, end: i + 120 }];
      expect(reviewCount(rows, parts)).toBe(mapCaptions(rows, parts).filter(row => row.review).length);
    }
    expect(activeCue(rows, 599)?.text).toBe('long');
    expect(activeCue(rows, 620)).toBeUndefined();
    expect(reviewCount([], [{ start: 10, end: 30 }])).toBe(0);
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
  it('groups duplicate LRC tags and languages, offsets timestamps and reports empty or untimed rows', () => {
    const result = parseCaptions(Buffer.from('[offset:+250]\n[00:01.00][00:01.00]甲\n[00:01.00]乙\n[00:04.00]丙\n[00:04.00]丁\nuntimed'), 'song.lrc', 6 * RATE);
    expect(result.cues).toEqual(['甲','甲','乙','丙','丁'].map((text, i) => ({ text, ...(i < 3 ? s(1.25, 4.25) : s(4.25, 6)) })));
    expect(result.skipped).toBe(1);
    const negative = parseCaptions(Buffer.from('[offset:-500]\n[00:00.25]A\n[00:01.50]\n[00:02.50]B'), 'song.lrc', 10 * RATE);
    expect(negative.cues).toEqual([{ ...s(0, 1), text: 'A' }, { ...s(2, 7), text: 'B' }]);
    expect(negative.skipped).toBe(1);
  });
  it('publishes one numbered group even in a race, rolls back partial groups and allows map-only output', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fk-map-'));
    try {
      const captions = { name: 'test', cues };
      const save = () => exportText(dir, 'a.wav', captions, edit.parts);
      const groups = await Promise.all([save(), save()]);
      expect(groups).toContainEqual(['a-字幕.srt', 'a-字幕.map.json']);
      expect(groups).toContainEqual(['a-字幕 (1).srt', 'a-字幕 (1).map.json']);
      const only = await exportText(dir, 'a.wav', captions, [s(16, 20)]);
      expect(only).toEqual(['a-字幕 (2).map.json']);
      expect(JSON.parse(await readFile(path.join(dir, only[0]), 'utf8')).cues.every((cue: { output: unknown }) => !cue.output)).toBe(true);
      const staged = path.join(dir, 'source');
      await writeFile(staged, 'ok');
      await expect(publishGroup(dir, 'rollback', [{ file: staged, suffix: '.srt' }, { file: staged + '-missing', suffix: '.map.json' }])).rejects.toThrow();
      expect(await readdir(dir)).toHaveLength(6);
      expect(await readFile(staged, 'utf8')).toBe('ok');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('isolates the trimmer from the legacy preload', () => {
    expect(() => assertLegacyEditorChannelAllowed('video-trimmer:drop')).toThrow();
    expect(() => assertLegacyEditorChannelAllowed('video-trimmer:start')).toThrow();
  });
});
