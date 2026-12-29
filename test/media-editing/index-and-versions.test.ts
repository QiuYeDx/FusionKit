import { describe, expect, it } from 'vitest';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PacketIndex } from '../../electron/main/media-editing/packet-index';
import { AudioVersions } from '../../electron/main/audio-editor/versions';
import { DraftStore } from '../../electron/main/media-editing/drafts';
import { recentEdits } from '../../electron/main/media-editing/recent';
import { initialEdit, RATE } from '../../src/audio-editor/timeline';

it('keeps recent video covers on the right project while the representative frame is pending', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fk-recent-'));
  try {
    const store = new DraftStore(root);
    const current = 'a'.repeat(64), other = 'b'.repeat(64);
    for (const key of [other, current]) {
      const file = path.join(root, key[0] + '.mp4');
      await writeFile(file, 'test');
      const pointer = { key, path: file };
      void store.write(key, { ...pointer, edit: initialEdit(RATE) }, pointer);
    }
    // The IPC request can immediately follow the save, with the thumbnail still being decoded.
    const initial = await recentEdits(store, current, 'first frame');
    expect(initial).toHaveLength(2);
    expect(initial.find(item => item.current)).toMatchObject({ name: 'a.mp4', picture: 'first frame' });
    expect(initial.find(item => !item.current)?.picture).toBeUndefined();
    await store.keepPicture(current, 'cached frame');
    const refreshed = await recentEdits(store, current, 'first frame');
    expect(refreshed.find(item => item.current)?.picture).toBe('cached frame');
  } finally { await rm(root, { recursive: true, force: true }); }
});

describe('bounded index of real frame timestamps', () => {
  it('keeps split CSV rows, irregular timestamps and unsafe GOP information', () => {
    const index = new PacketIndex();
    const body = Buffer.from('0,0,0.04,K_\r\n0.12,0.02,0.04,K_\n0.04,0.04,0.08,__\n0.1,0.1,0.01,_D\n0.16,0.16,0.04,__');
    for (let i = 0; i < body.length; i += 7) index.push(body.subarray(i, i + 7));
    expect([...index.finish()]).toEqual([0, 1920, 5760, 7680]);
    expect(index.unsafe.has(5760)).toBe(true);
    expect(index.tail).toBe(1920);
  });
  it('accepts side data and rejects an interrupted final timestamp even after complete packets', () => {
    const index = new PacketIndex();
    index.push(Buffer.from('0,0,0.1,K_,MPEGTS Stream ID,224\n\n0.1,0.1,0.1,__\n0.2,0.'));
    expect(index.count).toBe(2);
    expect(() => index.finish()).toThrow('timestamps');
  });
  it('rejects invalid timing and unbounded lines instead of inventing a frame rate', () => {
    expect(() => new PacketIndex().push(Buffer.alloc(65537, 97))).toThrow('budget');
    expect(() => new PacketIndex().push(Buffer.from('N/A,0,0.04,K_\n'))).toThrow('timestamps');
    const index = new PacketIndex();
    index.push(Buffer.from('0,0,0.1,K_\n0,0,0.1,__\n'));
    expect(() => index.finish()).toThrow('timestamps');
  });
});

describe('named audio snapshots', () => {
  it('isolates tracks and fingerprints and retains a shared immutable subtitle edition until its last reference is gone', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fk-audio-versions-'));
    try {
      const store = new AudioVersions(root);
      const key = 'a'.repeat(64), other = 'b'.repeat(64);
      const captions = { name: 'cut.srt', cues: [{ start: 0, end: RATE, text: 'voice' }] };
      const edit = initialEdit(10 * RATE, { input: 60, system: 40 });
      const [v1, v2] = await Promise.all([store.create(key, 1, 'first', edit, captions), store.create(key, 1, 'quiet', { ...edit, gain: 35 }, captions)]);
      expect((await store.list(key, 1)).map(v => v.name)).toEqual(['quiet', 'first']);
      await expect(store.read(other, 1, v1.id)).rejects.toThrow();
      await expect(store.read(key, 2, v1.id)).rejects.toThrow();
      await store.remove(key, 1, v1.id);
      const drafts = new DraftStore(root);
      await drafts.write(key, { edit }, { fingerprint: key }, captions);
      await drafts.forget(key);
      expect(await readdir(root)).toEqual(['snapshots']);
      expect(await new AudioVersions(root).read(key, 1, v2.id)).toMatchObject({ edit: { gain: 35, stems: edit.stems }, captions });
      const text = (await readdir(path.join(root, 'snapshots'))).filter(n => n.includes('version-text'));
      expect(text).toHaveLength(1);
      await writeFile(path.join(root, 'snapshots', text[0]), '{}');
      await expect(store.read(key, 1, v2.id)).rejects.toThrow('Caption version changed');
      await store.remove(key, 1, v2.id);
      expect(await store.list(key, 1)).toEqual([]);
      expect((await readdir(path.join(root, 'snapshots'))).filter(n => n.includes('version-text'))).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
