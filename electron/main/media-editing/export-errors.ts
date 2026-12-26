import type { ExportProblem, ExportReason } from '../../../src/media-editing/contract';
import { classifyStderrLine } from '../media-converter/engine/process';
import { createLogRedactor } from '../media-converter/engine/progress';

/** Only reason codes and piece numbers cross IPC. Never forward file paths or raw encoder errors. */
export class ExportFailure extends Error {
  constructor(readonly reason: ExportReason, readonly piece?: number) {
    super(reason);
  }
}

export function exportProblem(error: unknown, fallback: ExportReason = 'unknown'): ExportProblem {
  if (error instanceof ExportFailure) return { reason: error.reason, ...(error.piece && { piece: error.piece }) };
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case 'ENOSPC': case 'EDQUOT': return { reason: 'space' };
    case 'EFBIG': return { reason: 'size' };
    case 'EACCES': case 'EPERM': case 'EROFS': case 'ENOTDIR': case 'ENAMETOOLONG':
    case 'ENOENT': return { reason: 'directory' };
    case 'runtime_missing': case 'runtime_invalid': case 'runtime_spawn_failed': case 'runtime_version_mismatch':
    case 'platform_unsupported': return { reason: 'runtime' };
    default: return { reason: fallback };
  }
}

export function encoderFailure(stderr: Buffer, args: readonly string[]) {
  const redact = createLogRedactor({ inputs: args.filter(arg => arg.startsWith('file:')).map(arg => arg.slice(5)) });
  let reason: ExportReason = 'encoding';
  for (const line of stderr.toString('utf8').split(/\r?\n/)) {
    const failure = classifyStderrLine(redact(line));
    if (failure === 'disk_full') return new ExportFailure('space');
    if (failure === 'output_open_failed') reason = 'directory';
  }
  return new ExportFailure(reason);
}

export async function checkExportSource(verify: () => Promise<void>) {
  try { await verify(); }
  catch { throw new ExportFailure('source'); }
}

export function atPiece(error: unknown, piece: number | undefined, fallback: ExportReason) {
  const problem = exportProblem(error, fallback);
  return new ExportFailure(problem.reason, problem.piece ?? piece);
}

/** Cancellation can race the final stat. Never tell the user a published file was cancelled. */
export function exportEndState(error: unknown, signal: AbortSignal) {
  const problem = exportProblem(error);
  return signal.aborted && problem.reason !== 'published' ? { cancelled: true } as const
    : { failure: true, problem } as const;
}
