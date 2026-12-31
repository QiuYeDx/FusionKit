import { withSpeaker } from './speakers';
import type { DisplayMode } from './contract';
import type { CueUnit } from './cues';

/** A session as a subtitle file (R-RTS-06). Its times are those of the session, not of the video. */
export const EXPORT_FORMATS = ['srt', 'vtt'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export interface ExportedSubtitles { text: string; cues: number; /** Sentences without a translation that was asked for. */ missing: number }

const pad = (value: number, length = 2) => String(value).padStart(length, '0');
const time = (ms: number, mark: string) => `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${mark}${pad(ms % 1000, 3)}`;
const line = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
/** For a sentence whose end is not known: long enough to be read, and not into the next one. */
const readingMs = (text: string) => Math.min(8000, Math.max(1200, [...text].length * 180));

export function exportSubtitles(units: readonly CueUnit[], content: DisplayMode, format: ExportFormat): ExportedSubtitles {
  const settled = units.filter(unit => unit.status !== 'partial' && line(unit.source));
  const rows: { begin: number; end: number; lines: string[] }[] = [];
  let missing = 0;
  settled.forEach((unit, index) => {
    const source = line(unit.source), translated = unit.translation?.state === 'done' ? line(unit.translation.text) : '';
    if (content !== 'source' && !translated) missing++;
    // Nothing is made up: without a translation the original stands alone, or the cue is left out.
    const lines = content === 'source' ? [source] : content === 'target' ? [translated] : [source, translated];
    const kept = lines.filter(Boolean);
    if (!kept.length) return;
    kept[0] = withSpeaker(unit, kept[0]);
    const next = settled[index + 1]?.beginMs ?? Infinity;
    const end = unit.endMs ?? Math.max(unit.beginMs + 1, Math.min(unit.beginMs + readingMs(source), next));
    rows.push({ begin: unit.beginMs, end: Math.max(unit.beginMs + 1, end), lines: kept });
  });
  const escape = (text: string) => format === 'srt' ? text : text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const mark = format === 'srt' ? ',' : '.';
  const blocks = rows.map(({ begin, end, lines }, index) => `${index + 1}\n${time(begin, mark)} --> ${time(end, mark)}\n${lines.map(escape).join('\n')}\n`);
  return { text: (format === 'vtt' ? 'WEBVTT\n\nNOTE Times count from the start of the captured session.\n\n' : '') + blocks.join('\n'), cues: rows.length, missing };
}

/** `Prefix 2026-12-30 21.05`; only what every system takes in a name. */
export function exportName(prefix: string, startedAt: number): string {
  const date = new Date(startedAt);
  // eslint-disable-next-line no-control-regex
  const clean = prefix.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim() || 'Subtitles';
  return `${clean} ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}`;
}
