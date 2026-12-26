import { describe, expect, it } from 'vitest';
import { atPiece, checkExportSource, encoderFailure, ExportFailure, exportEndState, exportProblem } from '../../electron/main/media-editing/export-errors';

describe('export recovery reasons', () => {
  it.each([
    ['ENOSPC', 'space'], ['EDQUOT', 'space'], ['EACCES', 'directory'], ['EPERM', 'directory'],
    ['EROFS', 'directory'], ['ENOENT', 'directory'], ['EFBIG', 'size'], ['runtime_missing', 'runtime'],
    ['runtime_spawn_failed', 'runtime'], ['runtime_version_mismatch', 'runtime'],
  ])('classifies %s without leaking the path', (code, reason) => {
    const error = Object.assign(new Error('private filename'), { code, path: 'private.wav' });
    expect(exportProblem(atPiece(error, 3, 'encoding'))).toEqual({ reason, piece: 3 });
  });

  it('distinguishes a missing source from a missing destination, and a published output from a failed write', async () => {
    await expect(checkExportSource(async () => { throw Object.assign(new Error(), { code: 'ENOENT' }); }))
      .rejects.toMatchObject({ reason: 'source' });
    expect(exportProblem(new ExportFailure('published'))).toEqual({ reason: 'published' });
    expect(exportProblem(atPiece(new Error('internal'), undefined, 'publish'))).toEqual({ reason: 'publish' });
    expect(exportProblem(atPiece(new Error('internal'), 2, 'verification'))).toEqual({ reason: 'verification', piece: 2 });
    expect(exportProblem(undefined)).toEqual({ reason: 'unknown' });
  });

  it('treats cancellation separately and preserves the warning for files already written', () => {
    const stop = new AbortController();
    expect(exportEndState(new ExportFailure('source'), stop.signal)).toEqual({ failure: true, problem: { reason: 'source' } });
    stop.abort();
    expect(exportEndState(stop.signal.reason, stop.signal)).toEqual({ cancelled: true });
    expect(exportEndState(new ExportFailure('published'), stop.signal)).toEqual({ failure: true, problem: { reason: 'published' } });
  });

  it('redacts file names before classifying stderr and gives a full disk priority', () => {
    const file = '/private/No space left on device.wav';
    expect(encoderFailure(Buffer.from('Cannot process ' + file), ['file:' + file]).reason).toBe('encoding');
    const failed = '[out#0/mp4 @ 1234] Error opening output file: Permission denied';
    expect(encoderFailure(Buffer.from(failed), []).reason).toBe('directory');
    expect(encoderFailure(Buffer.from(failed + '\nNo space left on device'), []).reason).toBe('space');
  });
});
