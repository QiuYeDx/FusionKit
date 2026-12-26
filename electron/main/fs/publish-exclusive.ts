import type { BigIntStats } from 'node:fs';
import { link, lstat, open, unlink } from 'node:fs/promises';

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

/** Publish without replacing an existing name, including on volumes without hard links. */
export async function publishExclusive(source: string, target: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const original = await lstat(source, { bigint: true });
  if (!original.isFile()) throw new Error('Expected a regular media file');
  try {
    await link(source, target);
  } catch (error) {
    if (!['EPERM', 'EXDEV', 'ENOTSUP', 'ENOSYS', 'EINVAL', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    return copyExclusive(source, target, original, signal);
  }
  const saved = await lstat(target, { bigint: true });
  if (!sameFile(original, saved) || original.size !== saved.size) throw new Error('Media link changed');
  return { method: 'linked' as const, saved };
}

async function copyExclusive(source: string, target: string, original: BigIntStats, signal?: AbortSignal) {
  // A failed copy does not prove we ever owned the destination. Keep the exclusive
  // handle until the copy is complete and only clean up a matching file on failure.
  const input = await open(source, 'r');
  try {
    const opened = await input.stat({ bigint: true });
    if (!sameFile(original, opened) || opened.size !== original.size) throw new Error('Media source changed');
    const size = Number(opened.size);
    const output = await open(target, 'wx', Number(opened.mode & 0o777n));
    let created: BigIntStats | undefined;
    try {
      created = await output.stat({ bigint: true });
      const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, size));
      for (let offset = 0; offset < size;) {
        signal?.throwIfAborted();
        const { bytesRead } = await input.read(chunk, 0, Math.min(chunk.length, size - offset), offset);
        if (!bytesRead) throw new Error('Incomplete media source');
        await output.writeFile(chunk.subarray(0, bytesRead));
        offset += bytesRead;
      }
      signal?.throwIfAborted();
      await output.close();
      const saved = await lstat(target, { bigint: true });
      if (!sameFile(created, saved) || saved.size !== BigInt(size)) throw new Error('Media copy changed');
      return { method: 'copied' as const, saved };
    } catch (error) {
      await output.close().catch(() => undefined);
      const current = await lstat(target, { bigint: true }).catch(() => null);
      if (created?.ino && current && sameFile(created, current)) await unlink(target).catch(() => undefined);
      throw error;
    }
  } finally { await input.close(); }
}
