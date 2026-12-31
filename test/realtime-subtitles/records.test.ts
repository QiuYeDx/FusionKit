import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cue } from '../../src/realtime-subtitles/cues';
import { unitsOf } from '../../src/realtime-subtitles/cues';
import { realtimeRequestSchemas, type RealtimeSnapshot, type RealtimeStatus } from '../../src/realtime-subtitles/contract';
import { documentOf, restoredUnits, textDocument, toLines, transcriptSchema } from '../../src/realtime-subtitles/transcript';
import { SessionRecords, TranscriptStore } from '../../electron/main/realtime-subtitles/records';
import { printMarkup, wordDocument } from '../../electron/main/realtime-subtitles/documents';
import { sanitizeRealtimePreferences } from '../../src/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences';

vi.mock('electron', () => ({ BrowserWindow: class {} }));
const session = (autoSave = true): NonNullable<RealtimeStatus['session']> => ({
  id: randomUUID(), capture: 'system', language: 'ja', target: 'zh-Hans', region: 'beijing', engine: 'qwen-mt-flash', startedAt: 1,
  limits: { minutes: 10, budget: 1, tokens: 1000 }, autoSave,
});
const fixture = (n: number): Cue => ({
  id: '1-' + n, unit: '1-' + n, epoch: 1, sentence: n, status: 'final', beginMs: n * 1000, endMs: n * 1000 + 900,
  speaker: { id: 1, name: '小林' }, language: 'ja', source: 'おはよう ' + n, draft: { source: 'temp', text: 'draft only' },
  translation: { state: 'done', text: '早上好', language: 'zh-Hans', error: null },
});
const box = { available: () => true, encrypt: (s: string) => Buffer.from(s).reverse(), decrypt: (b: Buffer) => Buffer.from(b).reverse().toString() };

describe('local transcripts', () => {
  let root: string, store: TranscriptStore;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'fk-records-'));
    store = new TranscriptStore(root, box);
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('saves nothing without consent, saves an explicit projection and restores after restart', async () => {
    expect(sanitizeRealtimePreferences({ acknowledged: true }).autoSave).toBeNull();
    const current = session(false), recorder = new SessionRecords(store, () => {});
    recorder.begin(current);
    const cues: Cue[] = [fixture(1), { ...fixture(2), status: 'partial' }];
    recorder.update(current, { sequence: 1, upsert: cues, removed: [] });
    await recorder.flush();
    expect(await readdir(root)).toEqual([]);
    const { id } = await recorder.save({ status: { session: current, trimmed: 0 }, cues } as RealtimeSnapshot);
    const next = new TranscriptStore(root, box);
    expect((await next.list()).entries).toMatchObject([{ id, count: 1 }]);
    const again = await next.read(id);
    expect(again.lines[0].target).toBe('早上好');
    expect(JSON.stringify(again)).not.toContain('draft only');
    expect(JSON.stringify(again)).not.toContain('limits');
    expect(JSON.stringify(again)).not.toContain('qwen');
    expect((await readFile(path.join(root, id + '.fktr'))).includes(Buffer.from('小林'))).toBe(false);
    expect(restoredUnits(again)[0]).toMatchObject({ source: 'おはよう 1', speaker: { name: '小林' } });
    recorder.update(current, { sequence: 2, upsert: [fixture(2)], removed: [] });
    await recorder.release();
    expect((await next.read(id)).lines).toHaveLength(1);
    await recorder.delete(id, false);
    expect((await next.list()).entries).toEqual([]);
  });

  it('survives live trimming, corrections and multiple queued writes without restoring deleted entries', async () => {
    const a = session(), recorder = new SessionRecords(store, () => {});
    recorder.begin(a);
    const id = recorder.currentId!;
    recorder.update(a, { sequence: 1, upsert: Array.from({ length: 5000 }, (_, i) => fixture(i + 1)), removed: [] });
    const saving = recorder.flush();
    recorder.update(a, { sequence: 2, upsert: [fixture(5001), { ...fixture(5000), source: 'corrected' }], removed: ['1-1'] });
    recorder.renameSpeaker({ id: 1, name: '真由' });
    await recorder.flush();
    await saving;
    expect(recorder.state).toBe('saved');
    const exported = recorder.exportUnits({ status: { session: a, trimmed: 1 }, cues: [fixture(5001)] } as RealtimeSnapshot);
    expect(exported).toHaveLength(5001);
    expect(exported[0]).toMatchObject({ speaker: { name: '真由' } });
    const transcript = await store.read(id);
    expect(transcript.lines).toHaveLength(5001);
    expect(transcript.lines[4999].source).toBe('corrected');
    expect(transcript.lines[0].speaker?.name).toBe('真由');
    await expect(recorder.delete(id, true)).rejects.toMatchObject({ code: 'busy' });
    const deleting = recorder.delete(id, false);
    recorder.update(a, { sequence: 3, upsert: [fixture(5002)], removed: [] });
    await deleting;
    recorder.update(a, { sequence: 3, upsert: [fixture(5002)], removed: [] });
    await recorder.release();
    expect((await store.list()).entries).toEqual([]);
  });

  it('seals a full record without allowing an earlier write to hide the warning', async () => {
    const a = session(), recorder = new SessionRecords(store, () => {}, 2);
    recorder.begin(a);
    const id = recorder.currentId!;
    recorder.update(a, { sequence: 1, upsert: [fixture(1), fixture(2), fixture(3)], removed: [] });
    await recorder.flush();
    expect(recorder.state).toBe('failed');
    expect((await store.read(id)).lines).toHaveLength(2);
    const manual = await recorder.save({ status: { session: a, trimmed: 2 }, cues: [fixture(3)] } as RealtimeSnapshot);
    expect(manual.id).not.toEqual(id);
    expect((await store.read(id)).lines[0].source).toBe('おはよう 1');
  });

  it('preserves an earlier manual save when a new snapshot has already lost older entries', async () => {
    const a = session(false), recorder = new SessionRecords(store, () => {});
    recorder.begin(a);
    const save = (n: number, trimmed: number) => recorder.save({ status: { session: a, trimmed }, cues: [fixture(n)] } as RealtimeSnapshot);
    const start = await save(1, 0), later = await save(5001, 1);
    expect(start.id).not.toBe(later.id);
    expect((await store.list()).entries).toHaveLength(2);
    expect((await store.read(start.id)).lines[0].source).toBe('おはよう 1');
    expect((await store.read(later.id)).info.trimmed).toBe(1);
  });

  it('rejects foreign paths, a damaged record and plaintext fallback', async () => {
    for (const id of ['../key', 'C:/connection.json', '', 'foo.fktr']) {
      await expect(store.read(id)).rejects.toMatchObject({ code: 'invalid_request' });
      expect(realtimeRequestSchemas.deleteRecord.safeParse({ id }).success).toBe(false);
    }
    const id = randomUUID();
    await writeFile(path.join(root, id + '.fktr'), 'bad');
    expect((await store.list()).unreadable).toBe(1);
    await expect(store.read(id)).rejects.toThrow();
    const secure = new TranscriptStore(root, { ...box, available: () => false });
    const s = session(), rec = new SessionRecords(secure, () => {});
    rec.begin(s);
    rec.update(s, { sequence: 1, upsert: [fixture(1)], removed: [] });
    await rec.flush();
    expect(rec.state).toBe('failed');
    expect(await readdir(root)).toEqual([id + '.fktr']);
    expect(transcriptSchema.safeParse({ apiKey: 'forbidden' }).success).toBe(false);
  });
});

it('writes timed office documents and literal Markdown without partial text or active markup', () => {
  const items = toLines(unitsOf([fixture(1), { ...fixture(2), source: '<script> & [link](https://invalid)', translation: null }, { ...fixture(3), status: 'partial' }]));
  expect(items).toHaveLength(2);
  const doc = documentOf('Transcript', items, 'bilingual');
  expect(doc.missing).toBe(1);
  expect(documentOf('Transcript', items, 'target').rows).toHaveLength(1);
  expect(textDocument(doc, false)).toContain('00:00:01  ·  小林\nおはよう 1\n早上好');
  expect(textDocument(doc, true)).not.toContain('[link](');
  expect(textDocument(doc, true)).toContain('**00:00:01  ·  小林**');
  expect(printMarkup(doc)).not.toContain('<script>');
  expect(printMarkup(doc)).toContain('&lt;script&gt;');
  expect(wordDocument(doc).subarray(0, 2).toString()).toBe('PK');
});
