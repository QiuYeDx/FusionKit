import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, rename, rm, writeFile } from 'node:fs/promises';

export async function stamp(file: string) {
  const stat = await lstat(file);
  if (!stat.isFile() || !stat.size) throw new Error('Missing source');
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs].join('/');
}

// Sample a bounded amount even for multi-hour recordings. Relinking also requires matching size and mtime.
export async function fingerprint(file: string) {
  const handle = await open(file, 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    const hash = createHash('sha256').update(size + '/' + mtimeMs);
    const buffer = Buffer.alloc(Math.min(size, 65536));
    for (const position of new Set([0, Math.floor((size - buffer.length) / 2), size - buffer.length])) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally { await handle.close(); }
}

export async function saveJson(file: string, content: string) {
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(temp, content, { flag: 'wx' });
    await rename(temp, file);
  } finally { await rm(temp, { force: true }).catch(() => undefined); }
}
