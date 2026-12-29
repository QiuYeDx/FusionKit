import { availableParallelism, freemem, totalmem } from 'node:os';

const MiB = 1024 * 1024;
export interface AsmrPreparationCandidate {
  readonly backend: 'cpu' | 'cuda' | 'metal';
  readonly sourcePath: string;
  readonly sourceBytes: number;
  readonly durationMs?: number;
}

/** A hint only. The normalizer checks the real staging volume and enforces hard limits. */
export function canPrepareAsmrAhead(input: AsmrPreparationCandidate,
  resources = { parallelism: availableParallelism(), freeBytes: freemem(), totalBytes: totalmem() }) {
  return input.backend === 'cuda'
    && !/^[\\/]{2}/.test(input.sourcePath)
    && Number.isSafeInteger(input.sourceBytes) && input.sourceBytes > 0 && input.sourceBytes <= 1024 * MiB
    && input.durationMs !== undefined && Number.isSafeInteger(input.durationMs)
    && input.durationMs > 0 && input.durationMs <= 6 * 60 * 60 * 1000
    && resources.parallelism >= 6
    && resources.freeBytes >= Math.max(2048 * MiB, resources.totalBytes * 0.1);
}

/** Keep cores free for the foreground recognizer, media I/O and the desktop. */
export function asmrTimingThreads(background: boolean, parallelism = availableParallelism()) {
  return Math.max(1, Math.min(background ? 2 : 4, parallelism - 1));
}
