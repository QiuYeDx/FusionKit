import { z } from 'zod';
import { speakerLetter } from './speakers';
import { timeLabel, type TranscriptDocument, type TranscriptLine } from './transcript';

export const NOTE_KINDS = ['point', 'decision', 'action'] as const;
export const noteItemSchema = z.object({
  kind: z.enum(NOTE_KINDS), text: z.string().trim().min(1).max(600),
  refs: z.array(z.number().int().positive()).min(1).max(6),
  owner: z.string().trim().max(100).optional(), due: z.string().trim().max(100).optional(),
}).strict();
export type NoteItem = z.infer<typeof noteItemSchema>;
export interface NotesResult {
  items: NoteItem[];
  requests: number;
  usage: { input: number; output: number } | null;
}
export const NOTE_OUTPUT = 2048;
const BATCH_BYTES = 20_000;
const MAX_BATCHES = 16;
const utf8 = new TextEncoder();

export interface NotesBatch { first: number; last: number; content: string }

/** One-based references are stable within this explicit selection. No connection, local speaker
 * aliases, translations, model-generated drafts, audio, or file paths are part of the prompt. */
export function planNotes(lines: readonly TranscriptLine[]) {
  const batches: NotesBatch[] = [];
  let parts: string[] = [], bytes = 2, first = 1, input = 0;
  const finish = (last: number) => {
    if (!parts.length) return;
    batches.push({ first, last, content: '[' + parts.join(',') + ']' });
    // Conservative byte-based estimate including room for the system message and framing.
    input += bytes + 1400;
    parts = []; bytes = 2; first = last + 1;
  };
  for (let i = 0; i < lines.length; i++) {
    const { source, channel, speaker } = lines[i];
    const part = JSON.stringify({ line: i + 1, channel, speaker: speaker ? speakerLetter(speaker.id) : undefined, text: source });
    const size = utf8.encode(part).length + 1;
    if (size + 2 > BATCH_BYTES) return null;
    if (bytes + size > BATCH_BYTES || parts.length >= 300) finish(i);
    if (batches.length >= MAX_BATCHES) return null;
    parts.push(part);
    bytes += size;
  }
  finish(lines.length);
  return { batches, input, output: batches.length * NOTE_OUTPUT };
}

/** Bind the confirmation to the exact text and anonymous turn labels shown for this selection.
 * A live unit can absorb another sentence after the dialog opens. Its ID alone is insufficient. */
export async function notesFingerprint(batches: readonly NotesBatch[]) {
  const bytes = utf8.encode(JSON.stringify(batches.map(batch => batch.content)));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export const noteLabelsSchema = z.object({
  point: z.string().min(1).max(80), decision: z.string().min(1).max(80), action: z.string().min(1).max(80),
  owner: z.string().min(1).max(80), due: z.string().min(1).max(80),
}).strict();
export type NoteLabels = z.infer<typeof noteLabelsSchema>;

export function notesDocument(title: string, items: NoteItem[], lines: readonly TranscriptLine[], labels: NoteLabels): TranscriptDocument {
  const rows = NOTE_KINDS.flatMap(kind => items.filter(item => item.kind === kind).map(item => ({
    heading: labels[kind] + '   ' + [...new Set(item.refs.map(ref => timeLabel(lines[ref - 1].beginMs)))].join(', '),
    paragraphs: [item.text, ...(item.owner ? [labels.owner + ' ' + item.owner] : []), ...(item.due ? [labels.due + ' ' + item.due] : [])],
  })));
  return { title, rows, missing: 0 };
}
