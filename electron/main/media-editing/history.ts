import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ExportAction, ExportBatch, ExportFile, ExportPage, ExportProblem, ExportRecord } from '../../../src/media-editing/contract';
import { readExportPage } from './export-batch';
import { ExportFailure } from './export-errors';
import { stamp } from './files';
import { publicationProof, type Publication, type ReportPublication } from './publish';

export const fileAction = z.strictObject({
  id: z.uuid(), index: z.number().int().nonnegative(), action: z.enum(['play', 'reveal', 'convert']),
});

interface Entry {
  record: ExportRecord;
  published: Publication[];
  refs: { path: string; stamp: string; proof?: string }[];
  failedPiece?: number;
}

const kindOf = (file: string): ExportFile['kind'] => /\.srt$/i.test(file) ? 'srt'
  : /\.mp4$/i.test(file) ? 'video' : /\.gif$/i.test(file) ? 'gif' : 'audio';

/** Main-process references outlive project changes. Only display names and indices are listed. */
export class ExportHistory {
  #entries = new Map<string, Entry>();
  constructor(private actions: {
    capturing: () => boolean;
    open: (file: string) => Promise<string>;
    reveal: (file: string) => void;
    convert?: (file: string) => Promise<{ itemId: string; duplicate?: boolean } | null>;
  }) {}

  begin(source: string) {
    const id = randomUUID();
    const entry: Entry = { published: [], refs: [], record: {
      id, source: path.basename(source), created: Date.now(), status: 'running', files: [],
    } };
    this.#entries.set(id, entry);
    if (this.#entries.size > 20) this.#entries.delete(this.#entries.keys().next().value!);
    const report: ReportPublication = (files, failedPiece) => {
      entry.published = files;
      entry.failedPiece = failedPiece;
    };
    const check = async (paths: string[]) => {
      const files = await Promise.all(paths.map(async (file, i) => {
        const p = entry.published[i];
        if (!p || p.path !== file || !p.proof) return null;
        try {
          const known = await stamp(file);
          if (publicationProof(await lstat(file, { bigint: true })) === p.proof)
            return { path: file, stamp: known, proof: p.proof };
        } catch { /* Keep an unverified record for the user. */ }
        return null;
      }));
      entry.published.forEach((p, i) => { if (!files[i]) p.state = 'unverified'; });
      entry.refs = files.map((file, i) => file ?? { path: paths[i], stamp: '' });
      if (files.some(f => !f)) throw new ExportFailure('published');
      return entry.refs;
    };
    const finish = (job: { failure?: boolean; cancelled?: boolean; problem?: ExportProblem; transcription?: ExportBatch }) => {
      const record = entry.record;
      const groups = new Map<string, number>();
      record.files = entry.published.map(({ path: file, state }, index) => {
        const name = path.basename(file), base = path.parse(name).name;
        if (!groups.has(base)) groups.set(base, groups.size);
        return { index, name, kind: kindOf(name), group: groups.get(base)!, state };
      });
      const withdrawn = record.files.filter(f => f.state === 'withdrawn').length;
      const unverified = record.files.filter(f => f.state === 'unverified').length;
      if (unverified && job.cancelled) {
        delete job.cancelled;
        job.failure = true;
        job.problem = { reason: 'published' };
      }
      if (job.problem) {
        if (withdrawn) job.problem.withdrawn = withdrawn;
        if (unverified) job.problem.unverified = unverified;
        if (entry.failedPiece) job.problem.piece ??= entry.failedPiece;
        record.problem = job.problem;
      }
      record.status = job.failure ? 'failed' : job.cancelled ? 'cancelled' : 'saved';
      if (job.transcription && record.status === 'saved') record.transcription = job.transcription;
    };
    return { id, report, check, finish };
  }

  list(id?: string) {
    if (!id) return Array.from(this.#entries.values(), e => e.record).reverse();
    const entry = this.#entries.get(id);
    return entry ? [entry.record] : [];
  }

  transcription(request: ExportPage) {
    const files = this.#entries.get(request.id)?.refs.filter(f => !/\.(srt|gif)$/i.test(f.path)) ?? [];
    return readExportPage(request, () => this.#entries.get(request.id)?.record.transcription, files);
  }

  async act({ id, index, action }: ExportAction) {
    const entry = this.#entries.get(id);
    const file = entry?.record.files[index];
    const ref = entry?.refs[index];
    if (!entry || file?.state !== 'saved' || !ref?.proof ||
        (action !== 'reveal' && (file.kind === 'srt' || file.kind === 'gif' && action === 'convert')))
      throw new Error('Unavailable result');
    const current = await lstat(ref.path, { bigint: true }).then(publicationProof).catch(() => null);
    if (current !== ref.proof || this.#entries.get(id) !== entry) {
      file.state = 'unverified';
      throw new Error('Export changed');
    }
    if (action === 'convert') {
      const item = await this.actions.convert?.(ref.path);
      if (!item) throw new Error('Conversion unavailable');
      return item;
    }
    if (action === 'reveal') this.actions.reveal(ref.path);
    else if (this.actions.capturing() || await this.actions.open(ref.path)) throw new Error('Playback unavailable');
    return {};
  }
}
