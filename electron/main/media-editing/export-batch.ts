import { lstat } from 'node:fs/promises';
import { publicationProof } from './publish';
import { z } from 'zod';
import { STUDIO_TRANSCRIPTION_PATH_LIMIT } from '../../../src/subtitle-studio/transcription/task-contract';
import type { ExportBatch, ExportPage } from '../../../src/media-editing/contract';
import { stamp } from './files';

export const exportPageSchema = z.strictObject({
  id: z.string().uuid(),
  indices: z.array(z.number().int().nonnegative()).min(1).max(STUDIO_TRANSCRIPTION_PATH_LIMIT)
    .refine(indices => new Set(indices).size === indices.length),
});

/** Use only the addressed completed export. Missing/replaced files fail individually, without shifting indices. */
export async function readExportPage(request: ExportPage, current: () => ExportBatch | undefined,
  files: readonly { path: string; stamp: string; proof?: string }[]) {
  const batch = current();
  if (!batch || batch.id !== request.id || files.length !== batch.count || request.indices.some(i => i >= files.length))
    throw new Error('Stale export');
  const result = await Promise.all(request.indices.map(async i => {
    const file = files[i];
    if (file.proof && await lstat(file.path, { bigint: true }).then(publicationProof).catch(() => null) !== file.proof) return null;
    return await stamp(file.path).catch(() => null) === file.stamp ? file.path : null;
  }));
  if (current() !== batch) throw new Error('Export changed');
  return result;
}
