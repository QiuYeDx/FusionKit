import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { LIMITS, SUBTITLE_TEXT_FORMATS } from '../../../src/subtitle-studio/domain';
import { importSubtitleText } from '../../../src/subtitle-studio/formats/import';
import { RATE, MAX_PARTS, spanSchema, type Span } from '../../../src/audio-editor/timeline';
import { captionsSchema, mappedFiles, type Captions } from '../../../src/media-editing/timeline';
import { publishWithoutOverwrite } from '../audio-recorder/finalize';

export const captionRequest = z.object({ id: z.string().uuid(), stream: z.number().int().nonnegative().optional(), clear: z.boolean().optional() }).strict();
export const textRequest = z.object({ id: z.string().uuid(), parts: z.array(spanSchema).min(1).max(MAX_PARTS) }).strict();

export function parseCaptions(bytes: Buffer, name: string, total: number): Captions {
  const format = z.enum(SUBTITLE_TEXT_FORMATS).parse(path.extname(name).slice(1).toLowerCase());
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const doc = importSubtitleText(text, { format, displayName: name, encoding: 'utf-8',
    digest: createHash('sha256').update(bytes).digest('hex') }, randomUUID);
  const rows = doc.cues.slice().sort((a, b) => a.timing.startMs - b.timing.startMs);
  const cues = rows.map(({ timing, source }, index) => ({
    start: Math.max(0, timing.startMs * RATE / 1000),
    end: (timing.endMs ?? rows[index + 1]?.timing.startMs ?? Math.min(total * 1000 / RATE, timing.startMs + 5000)) * RATE / 1000,
    text: source.plain.trim(),
  })).filter(c => c.end > c.start && c.text);
  return captionsSchema.parse({ name, cues });
}

export async function readCaptions(file: string, total: number) {
  const stats = await lstat(file);
  if (!stats.isFile() || stats.size > LIMITS.inputBytes) throw new Error('Invalid subtitles');
  return parseCaptions(await readFile(file), path.basename(file), total);
}

export async function exportText(directory: string, name: string, captions: Captions, parts: Span[]) {
  const files: string[] = [];
  const data = mappedFiles(captions, parts);
  const base = path.parse(name).name + '-字幕';
  for (const [extension, content] of [['srt', data.srt], ['map.json', data.mapping]]) {
    if (!content) continue;
    const temp = path.join(directory, '.fusionkit-' + randomUUID() + '.partial');
    await writeFile(temp, content, { flag: 'wx' });
    try { files.push(path.basename(await publishWithoutOverwrite(temp, directory, base, extension))); }
    finally { await rm(temp, { force: true }).catch(() => undefined); }
  }
  return files;
}
