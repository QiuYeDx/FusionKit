import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';

// BigInt avoids rounding Windows file IDs. Never authorize a move by name or content alone.
function stamp(info: BigIntStats) {
  if (!info.isFile() || !info.ino) throw new Error('No stable recording identity.');
  return [info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.mtimeNs, info.size].join('/');
}

/** Bounded reads even for a multi-hour WAV. Verify the open handle still names the same file. */
export async function recordingIdentity(file: string, track = false, proof: 'published' | 'link' | 'content' = 'published'): Promise<string> {
  if (track && !(await lstat(path.dirname(file))).isDirectory()) throw new Error('Invalid track folder.');
  const before = stamp(await lstat(file, { bigint: true }));
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat({ bigint: true });
    if (stamp(info) !== before) throw new Error('Recording changed during open.');
    const size = Number(info.size);
    // Publishing a hard link updates ctime. Only the in-flight delivery proof may ignore it.
    const stable = [info.dev, info.ino, info.birthtimeNs, info.mtimeNs, info.size].join('/');
    const hash = createHash('sha256').update(proof === 'content' ? String(info.size) : proof === 'link' ? stable : before);
    const buffer = Buffer.alloc(Math.min(size, 65536));
    const end = size - buffer.length;
    for (const position of new Set([0, Math.floor(end / 2), end])) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead !== buffer.length) throw new Error('Short recording read.');
      hash.update(buffer);
    }
    if (stamp(await lstat(file, { bigint: true })) !== before) throw new Error('Recording changed during read.');
    return hash.digest('hex');
  } finally { await handle.close(); }
}
