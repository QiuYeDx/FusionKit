import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { z } from 'zod';
import type { EditorInvitation, ReturnAnswer, ReturnRequest } from '../../../src/subtitle-studio/editor-return-contract';
import { captionsSchema, type Captions } from '../../../src/media-editing/timeline';
import { RATE } from '../../../src/audio-editor/timeline';
import type { SubtitleDocument } from '../../../src/subtitle-studio/domain';
import { sourceDigest } from '../subtitle-studio/translation-planner';

export const prepareTranscript = z.strictObject({ id: z.uuid(), track: z.number().int().nonnegative() });
export const acceptTranscript = z.strictObject({
  token: z.uuid(), documentId: z.uuid(), revision: z.number().int().positive(),
  translation: z.uuid().optional(), confirmation: z.uuid().optional(),
});
type Document = Extract<SubtitleDocument, { schemaVersion: 2 }>;
export type StudioReader = (id: string, file: string) => Promise<Document>;
interface Destination {
  file: string;
  ordinal: number;
  frames: number;
  offset: number;
  current: () => Captions | undefined;
  verify: () => Promise<void>;
  write: (captions: Captions) => Promise<void>;
}

type Failure = Extract<ReturnAnswer, { kind: 'error' }>['reason'];
const fail = (reason: Failure) => ({ kind: 'error' as const, reason });

/** Studio normalizes at container zero. Both editors use ticks from their own first displayed frame. */
export function studioCaptions(document: Document, translation: string | undefined, frames: number, offset: number) {
  const track = translation ? document.translationTracks.find(t => t.id === translation) : undefined;
  if (translation && !track) return fail('translation');
  if (!Number.isSafeInteger(frames) || frames <= 0 || !Number.isSafeInteger(offset)) return fail('timing');
  const cues: Captions['cues'] = [];
  let skipped = 0;
  for (const cue of document.cues) {
    const start = Math.max(0, Math.round(cue.timing.startMs * RATE / 1000) - offset);
    const end = Math.min(frames, Math.round(cue.timing.endMs * RATE / 1000) - offset);
    if (end <= start || !cue.source.plain.trim()) { skipped++; continue; }
    let text = cue.source.plain;
    if (track) {
      const row = track.entries[cue.id];
      if (!row?.text.plain.trim() || row.sourceRevision !== cue.sourceRevision || row.sourceHash !== sourceDigest(cue))
        return fail('translation');
      text = row.text.plain;
    }
    cues.push({ start, end, text: text.trim() });
  }
  cues.sort((a, b) => a.start - b.start);
  const name = document.origin.displayName + (track ? ' · ' + (track.name ?? track.language) : '');
  const result = captionsSchema.safeParse({ name, cues, ...(skipped && { skipped }) });
  return result.success ? { kind: 'ready' as const, captions: result.data } : fail('timing');
}

interface Review {
  key: string; revision: number; documentId: string; translation?: string; before?: Captions;
}

/** The page never sends caption text or an input path. A reviewed replacement is single-use. */
export class StudioReturn {
  #pending?: { token: string; target: Destination; review?: Review };
  #writing = false;
  constructor(private tool: EditorInvitation['tool'], private read?: StudioReader) {}

  async prepare(target: Destination) {
    if (this.#writing || !this.read) throw new Error('Subtitle handoff is unavailable.');
    await target.verify();
    const invitation = { tool: this.tool, token: randomUUID(), ordinal: target.ordinal };
    this.#pending = { token: invitation.token, target };
    return { invitation, path: target.file };
  }

  async accept(request: ReturnRequest): Promise<ReturnAnswer> {
    const pending = this.#pending;
    if (!pending || !this.read || this.#writing || pending.token !== request.token) return fail('source');
    const { target } = pending;
    try {
      await target.verify();
      const doc = await this.read(request.documentId, await realpath(target.file));
      await target.verify();
      if (pending !== this.#pending) return fail('source');
      if (doc.id !== request.documentId || doc.revision !== request.revision) return fail('revision');
      if (doc.origin.audioTrack?.ordinal !== target.ordinal) return fail('track');
      const result = studioCaptions(doc, request.translation, target.frames, target.offset);
      if (result.kind === 'error') return result;
      const before = target.current();
      if (!request.confirmation) {
        const confirmation = randomUUID();
        pending.review = { key: confirmation, revision: doc.revision, documentId: doc.id, translation: request.translation, before };
        return { kind: 'review', confirmation, replaces: !!before, lines: result.captions.cues.length, skipped: result.captions.skipped ?? 0 };
      }
      const review = pending.review;
      if (!review || this.#writing || review.key !== request.confirmation || before !== review.before ||
          review.revision !== doc.revision || review.documentId !== doc.id || review.translation !== request.translation)
        return fail('revision');
      pending.review = undefined;
      this.#writing = true;
      try { await target.write(result.captions); return { kind: 'applied' }; }
      catch { return fail('write'); }
      finally { this.#writing = false; }
    } catch { return fail('source'); }
  }
}
