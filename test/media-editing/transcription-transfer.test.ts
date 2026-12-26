import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { exportPageSchema, readExportPage } from '../../electron/main/media-editing/export-batch';
import { stamp } from '../../electron/main/media-editing/files';
import type { ExportPage } from '../../src/media-editing/contract';
import { ExportTransfer } from '../../src/media-editing/transcription-transfer';
import type { MediaAdmission } from '../../src/services/subtitle-studio/transcription-controller';

function fixture(count: number, occupied = 0) {
  const transfer = new ExportTransfer({ id: randomUUID(), count });
  const state = { drafts: Array<string>(occupied).fill('other'), selecting: false, submitting: false };
  const api = { transcriptionFiles: vi.fn(async ({ indices }: ExportPage): Promise<(string | null)[]> => indices.map(i => i + '.wav')) };
  const studio = {
    getState: () => state,
    addMediaFiles: vi.fn(async (paths: string[]): Promise<MediaAdmission[] | undefined> => paths.map(file => {
      if (state.drafts.includes(file)) return 'existing';
      if (state.drafts.length >= 100) return 'pending';
      state.drafts.push(file);
      return 'added';
    })),
  };
  const send = (current?: () => boolean) => transfer.send(api, studio, current);
  return { transfer, state, api, studio, send };
}

describe('export to transcription drafts', () => {
  it.each([1, 20, 21, 100, 101, 200])('accounts for all %i files at both limits and resumes in order', async count => {
    const f = fixture(count);
    const first = Math.min(count, 100);
    expect(await f.send()).toMatchObject({ added: first, existing: 0, failed: 0, pending: count - first, busy: false });
    if (count > 100) {
      expect(f.transfer.getState().blocked).toBe('full');
      f.state.drafts.length = 0;
      expect(await f.send()).toMatchObject({ added: count, pending: 0, failed: 0 });
    }
    await f.send();
    const pages = f.api.transcriptionFiles.mock.calls.map(([request]) => request);
    expect(pages.every(page => page.id === f.transfer.batch.id && page.indices.length <= 20)).toBe(true);
    expect(pages.flatMap(page => page.indices)).toEqual(Array.from({ length: count }, (_, i) => i));
    expect(f.studio.addMediaFiles.mock.calls.map(([paths]) => paths.length)).toEqual(pages.map(page => page.indices.length));
    expect(pages).toHaveLength(Math.ceil(count / 20));
  });

  it('adds only 90 of 120 with ten drafts present, then revalidates just the remaining 30', async () => {
    const f = fixture(120, 10);
    expect(await f.send()).toMatchObject({ added: 90, pending: 30, blocked: 'full' });
    expect(f.state.drafts).toHaveLength(100);
    expect(f.api.transcriptionFiles.mock.calls.map(([p]) => p.indices.length)).toEqual([20, 20, 20, 20, 10]);
    await f.send();
    expect(f.api.transcriptionFiles).toHaveBeenCalledTimes(5);
    f.state.drafts.length = 70;
    expect(await f.send()).toMatchObject({ added: 120, pending: 0, blocked: undefined });
    expect(f.api.transcriptionFiles.mock.calls[5][0].indices[0]).toBe(90);
    expect(f.state.drafts).toHaveLength(100);
  });

  it('does not count duplicates or unreadable files as additions or shift subsequent positions', async () => {
    const f = fixture(5);
    f.api.transcriptionFiles.mockResolvedValueOnce(['a.wav', null, 'a.wav', 'bad.wav', 'e.wav']);
    f.studio.addMediaFiles.mockResolvedValueOnce(['added', 'existing', 'failed', 'added']);
    expect(await f.send()).toMatchObject({ added: 2, existing: 1, failed: 2, pending: 0 });
    expect(f.studio.addMediaFiles).toHaveBeenCalledWith(['a.wav', 'a.wav', 'bad.wav', 'e.wav']);
    expect(await f.send()).toMatchObject({ added: 4, existing: 1, failed: 0, pending: 0 });
    expect(f.api.transcriptionFiles).toHaveBeenLastCalledWith({ id: f.transfer.batch.id, indices: [1, 3] });
  });

  it('stops at an intervening admission and does not replay an already accepted file', async () => {
    const f = fixture(3);
    f.studio.addMediaFiles.mockResolvedValueOnce(['existing', 'added', 'pending']);
    expect(await f.send()).toMatchObject({ added: 1, existing: 1, pending: 1, blocked: 'full' });
    f.state.selecting = true;
    expect(await f.send()).toMatchObject({ blocked: 'busy', pending: 1 });
    f.state.selecting = false;
    f.studio.addMediaFiles.mockResolvedValueOnce(undefined);
    expect(await f.send()).toMatchObject({ blocked: 'busy', pending: 1 });
    expect(await f.send()).toMatchObject({ added: 2, existing: 1, pending: 0 });
    expect(f.studio.addMediaFiles).toHaveBeenLastCalledWith(['2.wav']);
  });

  it('suppresses double clicks, stale results and changed pages', async () => {
    const f = fixture(21);
    let current = true;
    const pending = f.send(() => current);
    current = false;
    expect(await f.send()).toBeUndefined();
    expect(await pending).toMatchObject({ busy: false, pending: 21 });
    expect(f.studio.addMediaFiles).not.toHaveBeenCalled();
    f.api.transcriptionFiles.mockResolvedValueOnce(['wrong.wav']);
    expect(await f.send()).toMatchObject({ pending: 21, blocked: 'changed' });
    f.api.transcriptionFiles.mockRejectedValueOnce(new Error('Stale export'));
    expect(await f.send()).toMatchObject({ pending: 21, blocked: 'changed' });
    expect(f.studio.addMediaFiles).not.toHaveBeenCalled();
  });
});

describe('main-process export identity', () => {
  it('takes only distinct bounded positions, never paths', () => {
    const id = randomUUID();
    const indices = Array.from({ length: 20 }, (_, i) => i);
    expect(exportPageSchema.safeParse({ id, indices }).success).toBe(true);
    for (const bad of [[], [0, 0], [-1], [0.1], [...indices, 20]]) {
      expect(exportPageSchema.safeParse({ id, indices: bad }).success).toBe(false);
    }
    expect(exportPageSchema.safeParse({ id, indices, path: 'other.wav' }).success).toBe(false);
  });

  it('rechecks identity on retry, rejects a changed batch, and retains one slot per missing output', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'fk-transfer-'));
    try {
      const batch = { id: randomUUID(), count: 3 };
      const files = await Promise.all(['a.wav', 'b.wav', 'c.wav'].map(async name => {
        const file = path.join(folder, name);
        await writeFile(file, name);
        return { path: file, stamp: await stamp(file) };
      }));
      const request = { id: batch.id, indices: [2, 0, 1] };
      await rm(files[0].path);
      await writeFile(files[1].path, 'replacement');
      expect(await readExportPage(request, () => batch, files)).toEqual([files[2].path, null, null]);
      await expect(readExportPage({ ...request, indices: [3] }, () => batch, files)).rejects.toThrow('Stale');
      await expect(readExportPage({ ...request, id: randomUUID() }, () => batch, files)).rejects.toThrow('Stale');
      let current: typeof batch | undefined = batch;
      const read = readExportPage(request, () => current, files);
      current = undefined;
      await expect(read).rejects.toThrow('changed');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
