import { z } from 'zod';
import type { CueUnit } from './cues';
import { MAX_SPEAKERS, speakerLabel } from './speakers';
import type { DisplayMode } from './contract';
import { SPEECH_LANGUAGES, TARGET_LANGUAGES } from './languages';

export const DOCUMENT_FORMATS = ['txt', 'md', 'docx', 'pdf'] as const;
export type DocumentFormat = typeof DOCUMENT_FORMATS[number];

/** Explicit allow-list for saved records. Keep the request, interim text, drafts and connection outside. */
export const speakerNameSchema = z.string().trim().max(32).regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069<>\[\]]*$/u);
export const speakerId = z.number().int().min(1).max(MAX_SPEAKERS);
export const speakerSchema = z.object({ id: speakerId, name: speakerNameSchema.optional() }).strict();
const ms = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const recordId = z.string().uuid();
export const recordInfoSchema = z.object({
  version: z.literal(1), id: recordId, startedAt: ms, updatedAt: ms, count: z.number().int().positive().max(100_000),
  language: z.enum(SPEECH_LANGUAGES), target: z.enum(TARGET_LANGUAGES), trimmed: z.number().int().nonnegative(),
}).strict();
export type RecordInfo = z.infer<typeof recordInfoSchema>;
export const transcriptLineSchema = z.object({
  id: z.string().min(1).max(40), beginMs: ms, endMs: ms.nullable(), estimated: z.boolean().optional(),
  channel: z.enum(['SYS', 'MIC']).optional(), speaker: speakerSchema.optional(),
  interrupted: z.boolean(), source: z.string().min(1).max(16000), target: z.string().max(64000),
}).strict();
export type TranscriptLine = z.infer<typeof transcriptLineSchema>;
export const transcriptSchema = z.object({ info: recordInfoSchema, lines: z.array(transcriptLineSchema).max(100_000) }).strict()
  .refine(value => value.info.count === value.lines.length);
export type Transcript = z.infer<typeof transcriptSchema>;

export function toLines(units: readonly CueUnit[]): TranscriptLine[] {
  return units.filter(unit => unit.status !== 'partial' && unit.source.trim()).map(unit => ({
    id: unit.id, beginMs: unit.beginMs, endMs: unit.endMs, estimated: unit.estimated, speaker: unit.speaker, channel: unit.channel,
    interrupted: unit.status === 'interrupted', source: unit.source,
    target: unit.translation?.state === 'done' ? unit.translation.text : '',
  }));
}
export function restoredUnits(record: Transcript): CueUnit[] {
  return record.lines.map(line => ({
    id: line.id, members: [line.id], beginMs: line.beginMs, endMs: line.endMs, estimated: line.estimated,
    speaker: line.speaker, channel: line.channel, source: line.source, status: line.interrupted ? 'interrupted' : 'final',
    translation: line.target ? { language: record.info.target, text: line.target, state: 'done', error: null } : null,
  }));
}

export function timeLabel(ms: number) {
  const part = (n: number) => String(Math.floor(n)).padStart(2, '0');
  const fraction = ms % 1000 ? "." + String(ms % 1000).padStart(3, "0") : "";
  return `${part(ms / 3_600_000)}:${part(ms / 60_000 % 60)}:${part(ms / 1000 % 60)}${fraction}`;
}

export interface DocumentRow { heading: string; paragraphs: string[] }
export interface TranscriptDocument { title: string; rows: DocumentRow[]; missing: number }
export function documentOf(title: string, lines: TranscriptLine[], content: DisplayMode): TranscriptDocument {
  const rows: DocumentRow[] = [];
  let missing = 0;
  for (const line of lines) {
    if (!line.target && content !== 'source') missing++;
    const visible = content === 'source' ? [line.source] : content === 'target' ? [line.target] : [line.source, line.target];
    const paragraphs = visible.filter(text => text.trim()).map(text => text.replace(/[\r\n]+/g, ' ').trim());
    if (paragraphs.length) rows.push({
      heading: [`${line.estimated ? '≈' : ''}${timeLabel(line.beginMs)}`, speakerLabel(line), line.interrupted ? '…' : ''].filter(Boolean).join('  ·  '),
      paragraphs,
    });
  }
  return { title, rows, missing };
}

// Escape Markdown syntax including raw HTML, links, tables and headings in untrusted speech.
const literal = (s: string) => s.replace(/([#&*<>[\\\]^_\x60{|}~$])/g, '\\$1')
  .replace(/^([+\-=])|^(\d+)([.)])(?=\s)/gm, (_match, bullet, n, end) => bullet ? '\\' + bullet : n + '\\' + end);
export function textDocument(doc: TranscriptDocument, markdown: boolean) {
  const sections = doc.rows.map(({ heading, paragraphs }) => markdown
    ? [`**${literal(heading)}**`, ...paragraphs.map(literal)].join('  \n')
    : [heading, ...paragraphs].join('\n'));
  return [markdown ? `# ${literal(doc.title)}` : doc.title, ...sections].join('\n\n') + '\n';
}
