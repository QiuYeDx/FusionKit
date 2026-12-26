import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishGroup } from '../../electron/main/media-editing/publish';
import { publishWithoutOverwrite } from '../../electron/main/audio-recorder/finalize';

vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, link: vi.fn(), open: vi.fn(real.open) };
});

describe('media publication on a volume without hard links', () => {
  let directory: string, source: string, target: string;
  const real = vi.importActual<typeof fs>('node:fs/promises');
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fk-out-'));
    source = path.join(directory, 'staged');
    target = path.join(directory, 'out.wav');
    await fs.writeFile(source, Buffer.alloc(1024 * 1024 + 7, 42));
    vi.mocked(fs.link).mockRejectedValue(Object.assign(new Error('Unsupported'), { code: 'ENOTSUP' }));
  });
  afterEach(async () => {
    vi.mocked(fs.open).mockReset().mockImplementation((await real).open);
    await fs.rm(directory, { recursive: true, force: true });
  });

  it.each(['recording', 'edit'])('never deletes an unowned destination after a denied %s copy', async kind => {
    const original = (await real).open;
    vi.mocked(fs.open).mockImplementation(async (file, flags, mode) => {
      if (file === target && flags === 'wx') {
        await fs.writeFile(target, 'other');
        throw Object.assign(new Error('Denied'), { code: 'EACCES' });
      }
      return original(file, flags, mode);
    });
    const save = kind === 'edit' ? publishGroup(directory, 'out', [{ file: source, suffix: '.wav' }])
      : publishWithoutOverwrite(source, directory, 'out', 'wav');
    await expect(save).rejects.toMatchObject({ code: 'EACCES' });
    expect(await fs.readFile(target, 'utf8')).toBe('other');
    expect((await fs.stat(source)).size).toBe(1024 * 1024 + 7);
  });

  it('copies the last short block, and rolls back completed copies when the next part is missing', async () => {
    await expect(publishGroup(directory, 'out', [{ file: source, suffix: '.wav' }, { file: source + '.missing', suffix: '.srt' }]))
      .rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readdir(directory)).toEqual(['staged']);
    expect(await publishGroup(directory, 'out', [{ file: source, suffix: '.wav' }])).toEqual([target]);
    expect((await fs.readFile(target)).equals(await fs.readFile(source))).toBe(true);
  });

  it('cleans up its own partial file if a multi-block copy is cancelled', async () => {
    const abort = new AbortController();
    const original = (await real).open;
    vi.mocked(fs.open).mockImplementation(async (file, flags, mode) => {
      const handle = await original(file, flags, mode);
      if (file === target && flags === 'wx') {
        const write = handle.writeFile.bind(handle);
        vi.spyOn(handle, 'writeFile').mockImplementationOnce(async data => {
          await write(data);
          abort.abort();
        });
      }
      return handle;
    });
    await expect(publishGroup(directory, 'out', [{ file: source, suffix: '.wav' }], abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await fs.readdir(directory)).toEqual(['staged']);
  });
});
