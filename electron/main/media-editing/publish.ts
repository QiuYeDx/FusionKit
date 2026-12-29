import type { BigIntStats } from 'node:fs';
import { lstat, rm } from 'node:fs/promises';
import path from 'node:path';
export { pieceSuffix } from '../../../src/media-editing/names';
import { numberedName } from '../media-converter/engine/output';
import { publishExclusive } from '../fs/publish-exclusive';

const exists = (file: string) => lstat(file).then(() => true, error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

export type Publication = { path: string; state: 'saved' | 'withdrawn' | 'unverified'; proof?: string };
export type ReportPublication = (files: Publication[], failedPiece?: number) => void;

/** Ctime may legitimately change when the temporary hard link is removed. */
export function publicationProof(file: BigIntStats) {
  if (!file.isFile() || !file.size) throw new Error('Missing export');
  return [file.dev, file.ino, file.birthtimeNs, file.mtimeNs, file.size].join('/');
}

/** One suffix number for the whole set. Existence checks are hints, exclusive creation decides races. */
export async function publishGroup(directory: string, base: string, staged: { file: string; suffix: string; piece?: number }[], signal?: AbortSignal, report?: ReportPublication) {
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
    const created = new Map<string, BigIntStats>();
    try {
      for (const [index, target] of targets.entries()) {
        signal?.throwIfAborted();
        const { saved } = await publishExclusive(staged[index].file, target, signal);
        created.set(target, saved);
      }
      report?.(targets.map(file => ({ path: file, state: 'saved', proof: publicationProof(created.get(file)!) })));
      return targets;
    } catch (error) {
      const records: Publication[] = [];
      for (const [file, saved] of created) {
        let removed = false;
        // Never unlink a replacement, or the next file if rollback of an earlier one failed.
        if (saved.ino && await lstat(file, { bigint: true }).then(identity).catch(() => null) === identity(saved))
          removed = await rm(file, { force: true }).then(() => true, () => false);
        records.push({ path: file, state: removed ? 'withdrawn' : 'unverified' });
      }
      const failed = targets[created.size];
      const collision = (error as NodeJS.ErrnoException).code === 'EEXIST';
      if (!collision && failed && await exists(failed).catch(() => true)) records.push({ path: failed, state: 'unverified' });
      if (!collision || records.some(item => item.state === 'unverified')) {
        report?.(records, staged[created.size]?.piece);
        throw error;
      }
    }
  }
  throw new Error('No free output group name');
}

function identity(stats: BigIntStats) {
  if (!stats.isFile()) throw new Error('Invalid companion');
  return [stats.dev, stats.ino, stats.birthtimeNs, stats.ctimeNs, stats.size].join('/');
}
