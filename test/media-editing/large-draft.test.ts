import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { expect, it } from 'vitest';
import { DraftStore } from '../../electron/main/media-editing/drafts';
import { activeCue, mapCaptions, reviewCount } from '../../src/media-editing/timeline';

it('indexes 100,000 cues once for 32 split exports, dragging, preview and recovery', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fk-large-draft-'));
  try {
    const store = new DraftStore(root);
    const key = 'b'.repeat(64);
    const cues = Array.from({ length: 100000 }, (_, i) => ({ start: i * 9600, end: i * 9600 + 9000, text: '本地测试字幕内容 ' + i }));
    const parts = Array.from({ length: 32 }, (_, i) => [{ start: i * 3125 * 9600, end: (i + 1) * 3125 * 9600 }]);
    const measure = (work: () => number) => {
      const start = performance.now();
      const count = work();
      return { ms: +(performance.now() - start).toFixed(3), count };
    };
    const baseline = measure(() => parts.reduce((n, ranges) => n + mapCaptions(cues, ranges).filter(cue => cue.review).length, 0));
    const indexed = () => measure(() => parts.reduce((n, ranges) => n + reviewCount(cues, ranges), 0));
    const first = indexed(), repeats = Array.from({ length: 5 }, indexed);
    expect(first.count).toBe(baseline.count);
    expect(repeats.every(n => n.count === baseline.count)).toBe(true);
    const drag = measure(() => {
      let count = 0;
      for (let i = 0; i < 1000; i++) count += reviewCount(cues, [{ start: i * 9600 + 1, end: (i + 10) * 9600 + 1 }]);
      return count;
    });
    expect(drag.count).toBe(2000);
    expect(activeCue(cues, cues.at(-1)!.start)).toBe(cues.at(-1));
    const captions = { name: 'test.srt', cues };
    const save = (cursor: number) => store.write(key, { cursor, parts: parts.flat() }, { key }, captions);
    await save(0);
    const body = (await readdir(root)).find(name => name.includes('.captions-'))!;
    const before = await stat(path.join(root, body), { bigint: true });
    await Promise.all(Array.from({ length: 32 }, (_, i) => save(i + 1)));
    const after = await stat(path.join(root, body), { bigint: true });
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    const draft = await readFile(store.draft(key), 'utf8');
    expect(draft.length).toBeLessThan(2500);
    expect(JSON.parse(draft).cursor).toBe(32);
    const reopened = new DraftStore(root);
    const restored = await reopened.captions(key, JSON.parse(draft));
    expect(restored?.cues).toHaveLength(100000);
    expect(JSON.stringify(restored)).toBe(JSON.stringify(captions));
    console.log('100k captions', { baseline, first, repeats, drag, draftBytes: Buffer.byteLength(draft), captionBytes: Number(after.size) });
    await writeFile(path.join(root, body), '{}');
    await expect(reopened.captions(key, JSON.parse(draft))).rejects.toThrow('revision changed');
    await reopened.write(key, { cursor: 33 }, { key }, undefined);
    expect((await readdir(root)).sort()).toEqual([key + '.json', 'last.json']);
    expect(await reopened.captions(key, { captions })).toBe(captions);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);
