import { constants } from 'node:fs';
import { copyFile, link, lstat, rm } from 'node:fs/promises';
import path from 'node:path';
import { clipName } from '../../../src/audio-editor/timeline';
import { numberedName } from '../media-converter/engine/output';

async function publish(staged: string, destination: string) {
  try { await link(staged, destination); }
  catch (error) {
    if (!['EPERM', 'EXDEV', 'ENOTSUP', 'ENOSYS', 'EINVAL'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    try { await copyFile(staged, destination, constants.COPYFILE_EXCL); }
    catch (failure) {
      // A copy that ran out of space leaves its beginning behind; a name that was taken is not ours.
      if ((failure as NodeJS.ErrnoException).code !== 'EEXIST') await rm(destination, { force: true }).catch(() => undefined);
      throw failure;
    }
  }
}

const exists = (file: string) => lstat(file).then(() => true, error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

/** `-01 name.mp3`, short enough for the longest file name every system takes. */
export function pieceSuffix(base: string, index: number, count: number, name: string) {
  const number = '-' + String(index + 1).padStart(Math.max(2, String(count).length), '0');
  const points = Array.from(clipName(name));
  while (points.length && Buffer.byteLength(base + number + points.join('')) > 220) points.pop();
  const text = points.join('').trimEnd();
  return number + (text ? ' ' + text : '');
}

/** One suffix number for the whole set. Existence checks are hints, exclusive creation decides races. */
export async function publishGroup(directory: string, base: string, staged: { file: string; suffix: string }[], signal?: AbortSignal) {
  const suffixes = new Set(staged.map(item => item.suffix));
  if (!staged.length || suffixes.size !== staged.length || staged.some(item => !/^(?:-\d+(?: [^<>:"/\\|?*\u0000-\u001f]{1,80})?)?\.(?:mp4|gif|png|srt|map\.json|wav|mp3|flac|m4a|opus)$/.test(item.suffix)))
    throw new Error('Invalid companion names');
  for (let n = 0; n < 1000; n++) {
    signal?.throwIfAborted();
    const prefix = numberedName(base, '', n);
    const targets = staged.map(part => path.join(directory, prefix + part.suffix));
    let taken = false;
    for (const target of targets) if (await exists(target)) { taken = true; break; }
    if (taken) continue;
    const created = new Map<string, string>();
    try {
      for (const [index, target] of targets.entries()) {
        signal?.throwIfAborted();
        await publish(staged[index].file, target);
        created.set(target, await identity(target));
      }
      return targets;
    } catch (error) {
      for (const [file, stamp] of created) {
        if (await identity(file).catch(() => null) === stamp) await rm(file, { force: true });
      }
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('No free output group name');
}

async function identity(file: string) {
  const stats = await lstat(file, { bigint: true });
  if (!stats.isFile()) throw new Error('Invalid companion');
  return [stats.dev, stats.ino, stats.birthtimeNs, stats.ctimeNs, stats.size].join('/');
}
