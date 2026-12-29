import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportStem, pieceSuffix } from '../../src/media-editing/names';
import { hasMappedCues, mappedFiles, type Captions } from '../../src/media-editing/timeline';
import { ExportHistory, fileAction } from '../../electron/main/media-editing/history';
import { publishGroup } from '../../electron/main/media-editing/publish';

describe('shared output preview', () => {
  it('keeps the format, strips path syntax, guards device names and leaves room for numbered variants', () => {
    expect(exportStem('session.wav', 'audio', 'flac')).toBe('session-剪辑');
    expect(exportStem('session.mov', 'video', 'mp4', ' ../Con.MP4 ')).toBe('_Con');
    expect(exportStem('movie.mov', 'video', 'mp4', ' \u202e第?二/段:* ')).toBe('第二段');
    const base = exportStem('movie.mov', 'video', 'mp4', '🎉'.repeat(100));
    const name = base + pieceSuffix(base, 6, 101, '样'.repeat(80)) + ' (999).mp4';
    expect(name).toContain('-007 ');
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255);
    expect(name).not.toContain('\ufffd');
  });
  it('predicts a sidecar only for visible subtitle text, even when a long earlier cue overlaps', () => {
    const captions = { name: 'test.srt', cues: [
      { start: 10, end: 50, text: 'long' }, { start: 15, end: 20, text: 'short' }, { start: 60, end: 80, text: 'last' },
    ] } as Captions;
    for (const [start, end] of [[0, 10], [10, 15], [30, 31], [50, 60], [55, 62], [80, 90]]) {
      const parts = [{ start, end }];
      expect(hasMappedCues(captions.cues, parts)).toBe(!!mappedFiles(captions, parts).srt);
    }
  });
});

describe('session result history', () => {
  let dir: string, staged: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fk-result-'));
    staged = path.join(dir, 'staged');
    await writeFile(staged, 'media');
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  function fixture() {
    const actions = { open: vi.fn(async () => ''), reveal: vi.fn(), convert: vi.fn(async () => ({ itemId: 'queued' })), capturing: vi.fn(() => false) };
    return { actions, history: new ExportHistory(actions) };
  }
  it('retains the original batch after another input, groups SRT, uses the actual numbered name and rejects replaced files', async () => {
    const { actions, history } = fixture();
    const entry = history.begin(path.join(dir, 'private.mov'));
    const id = entry.id;
    await writeFile(path.join(dir, 'out.srt'), 'do not replace');
    const files = await publishGroup(dir, 'out', [{ file: staged, suffix: '.mp4' }, { file: staged, suffix: '.srt' }], undefined, entry.report);
    await rm(staged);
    await entry.check(files);
    entry.finish({ transcription: { id, count: 1 } });
    history.begin('new.wav').finish({ cancelled: true });
    const record = history.list()[1];
    expect(history.list(id)).toEqual([record]);
    expect(record.files.map(f => [f.name, f.group, f.state])).toEqual([['out (1).mp4', 0, 'saved'], ['out (1).srt', 0, 'saved']]);
    expect(JSON.stringify(record)).not.toContain(dir);
    expect(await history.transcription({ id, indices: [0] })).toEqual([files[0]]);
    await expect(history.transcription({ id, indices: [1] })).rejects.toThrow();
    expect(await history.act({ id, index: 0, action: 'convert' })).toEqual({ itemId: 'queued' });
    await expect(history.act({ id, index: 1, action: 'convert' })).rejects.toThrow();
    expect(actions.convert).toHaveBeenCalledTimes(1);
    actions.capturing.mockReturnValue(true);
    await expect(history.act({ id, index: 0, action: 'play' })).rejects.toThrow();
    expect(actions.open).not.toHaveBeenCalled();
    await rm(files[0]);
    await writeFile(files[0], 'other');
    expect(await history.transcription({ id, indices: [0] })).toEqual([null]);
    await expect(history.act({ id, index: 0, action: 'reveal' })).rejects.toThrow();
    expect(history.list()[1].files[0].state).toBe('unverified');
    await history.act({ id, index: 1, action: 'reveal' });
    expect(actions.reveal).toHaveBeenCalledWith(files[1]);
    expect(fileAction.safeParse({ id, index: 0, action: 'play', path: staged }).success).toBe(false);
  });
  it('records only confirmed rollback, identifies the affected piece, and evicts old batches', async () => {
    const { history } = fixture();
    const first = history.begin('source.mkv');
    await expect(publishGroup(dir, 'set', [
      { file: staged, piece: 1, suffix: '-01.mp4' },
      { file: staged + '.missing', piece: 2, suffix: '-02.mp4' },
    ], undefined, first.report)).rejects.toThrow();
    first.finish({ failure: true, problem: { reason: 'publish' } });
    expect(history.list()[0]).toMatchObject({ status: 'failed', problem: { piece: 2, withdrawn: 1 }, files: [{ state: 'withdrawn', name: 'set-01.mp4' }] });
    await expect(history.act({ id: first.id, index: 0, action: 'play' })).rejects.toThrow();
    for (let i = 0; i < 20; i++) history.begin(i + '.wav').finish({ cancelled: true });
    expect(history.list()).toHaveLength(20);
    expect(history.list().some(record => record.id === first.id)).toBe(false);
    expect(history.list(first.id)).toEqual([]);
  });
});
