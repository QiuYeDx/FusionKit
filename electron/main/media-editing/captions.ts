import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { LIMITS, SUBTITLE_TEXT_FORMATS } from '../../../src/subtitle-studio/domain';
import { importSubtitleText } from '../../../src/subtitle-studio/formats/import';
import { RATE, MAX_PARTS, spanSchema, type Span } from '../../../src/audio-editor/timeline';
import { captionsSchema, mappedFiles, type Captions } from '../../../src/media-editing/timeline';
import { lookSchema } from '../../../src/media-editing/look';
import type { Tempo } from '../../../src/media-editing/pace';
import { publishGroup } from './publish';
import { numberedName } from '../media-converter/engine/output';

export const captionRequest = z.object({ id: z.string().uuid(), stream: z.number().int().nonnegative().optional(), clear: z.boolean().optional() }).strict();
export const textRequest = z.object({ id: z.string().uuid(), parts: z.array(spanSchema).min(1).max(MAX_PARTS), tempo: lookSchema.pick({ speed: true, paces: true }).optional() }).strict();

export function parseCaptions(bytes: Buffer, name: string, total: number): Captions {
  const format = z.enum(SUBTITLE_TEXT_FORMATS).parse(path.extname(name).slice(1).toLowerCase());
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const doc = importSubtitleText(text, { format, displayName: name, encoding: 'utf-8',
    digest: createHash('sha256').update(bytes).digest('hex') }, randomUUID);
  const rows = doc.cues.slice().sort((a, b) => a.timing.startMs - b.timing.startMs);
  const cues: Captions['cues'] = [];
  let skipped = doc.diagnostics.filter(d => d.code === 'untimed_text').length;
  for (let i = 0; i < rows.length;) {
    const startMs = rows[i].timing.startMs;
    let next = i + 1;
    while (next < rows.length && rows[next].timing.startMs === startMs) next++;
    const inferredEnd = rows[next] ? rows[next].timing.startMs * RATE / 1000 : Math.min(total, (startMs + 5000) * RATE / 1000);
    for (; i < next; i++) {
      const { timing, source } = rows[i];
      const start = Math.max(0, timing.startMs * RATE / 1000);
      const end = timing.endMs === null ? inferredEnd : timing.endMs * RATE / 1000;
      const text = source.plain.trim();
      if (end > start && text) cues.push({ start, end, text });
      else skipped++;
    }
  }
  return captionsSchema.parse({ name, cues, ...(skipped ? { skipped } : {}) });
}

export async function readCaptions(file: string, total: number) {
  const stats = await lstat(file);
  if (!stats.isFile() || stats.size > LIMITS.inputBytes) throw new Error('Invalid subtitles');
  return parseCaptions(await readFile(file), path.basename(file), total);
}

export async function exportText(directory: string, name: string, captions: Captions, parts: Span[], tempo?: Tempo) {
  const data = mappedFiles(captions, parts, tempo);
  const base = numberedName(path.parse(name).name + '-字幕', '', 0);
  const staged: { file: string; suffix: string }[] = [];
  try {
    for (const [suffix, content] of [['.srt', data.srt], ['.map.json', data.mapping]]) {
      if (!content) continue;
      const file = path.join(directory, '.fusionkit-' + randomUUID() + '.partial');
      const handle = await open(file, 'wx');
      staged.push({ file, suffix });
      try { await handle.writeFile(content); } finally { await handle.close(); }
    }
    const files = await publishGroup(directory, base, staged);
    return files.map(file => path.basename(file));
  } finally {
    await Promise.allSettled(staged.map(({ file }) => rm(file, { force: true })));
  }
}
