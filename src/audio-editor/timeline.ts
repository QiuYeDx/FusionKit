import { z } from "zod";

export const RATE = 48_000;
// Shortening the pauses of a long talk leaves far more pieces than cutting by hand does.
export const MAX_PARTS = 2048;
export const MAX_FADE = 30 * RATE;
export const MAX_NAME = 40;
export const BLOCK = 30 * RATE;
export const PREVIEW = 5 * RATE;
const frame = z.number().int().min(0).max(100 * 24 * 3600 * RATE);
export const spanSchema = z.object({ start: frame, end: frame }).strict();
const stemSchema = z.object({
  gain: z.number().int().min(0).max(200), muted: z.boolean(), silence: z.array(spanSchema).max(MAX_PARTS),
}).strict();
// Drafts from before 0.6.0 had a switch for a fixed 0.2 s fade.
const fadeSchema = z.preprocess(value => value === true ? RATE / 5 : value === false ? 0 : value, z.number().int().min(0).max(MAX_FADE));
const levelSchema = spanSchema.extend({ gain: z.number().int().min(0).max(200) });
/** Stretches of the source with a speed of their own, in order and apart; everything else has the speed of the whole. */
export const MAX_PACES = 64;
export const speedSchema = z.number().int().min(25).max(400);
export const paceSchema = spanSchema.extend({ speed: speedSchema });
export type Pace = z.infer<typeof paceSchema>;
export const validPaces = (paces: Pace[], total: number) => paces.every((pace, i) => pace.start >= (paces[i - 1]?.end ?? 0) && pace.start < pace.end && pace.end <= total);
export const editSchema = z.object({
  stems: z.object({ system: stemSchema, input: stemSchema }).strict().optional(),
  parts: z.array(spanSchema).min(1).max(MAX_PARTS),
  selection: spanSchema, cursor: frame,
  gain: z.number().int().min(0).max(200), muted: z.boolean(),
  fadeIn: fadeSchema, fadeOut: fadeSchema,
  selectionFade: z.number().int().min(0).max(MAX_FADE).optional(),
  softenCuts: z.boolean().optional(),
  protectedRanges: z.array(spanSchema).max(MAX_PARTS).optional(),
  favorites: z.array(spanSchema.extend({ name: z.string().max(MAX_NAME), enabled: z.boolean() })).max(200).optional(),
  /** The volume of stretches of the source, in order and apart; 0 is silence, what is not listed is 100. */
  levels: z.array(levelSchema).max(MAX_PARTS).default([]),
  /** Starts of parts that carry on the one before (a shortened pause), so they begin no clip of their own. */
  glue: z.array(frame).max(MAX_PARTS).default([]),
  /** Names of clips, each tied to a moment of the source inside its clip. */
  names: z.array(z.object({ at: frame, text: z.string().min(1).max(MAX_NAME) }).strict()).max(MAX_PARTS).default([]),
  /** Takes the background out that is heard alone in `sample`, a stretch of the source. */
  denoise: z.object({ strength: z.enum(["light", "medium", "strong"]), sample: spanSchema }).strict().nullable().default(null),
  /** Evens the volume out by `even` percent and brings the whole to `target` LUFS. */
  leveling: z.object({ target: z.number().int().min(-36).max(-9), even: z.number().int().min(0).max(100) }).strict().nullable().default(null),
  /** In percent, of the sound editor only: a video has its speed with its picture (`Look`). The timeline stays as long as the source. */
  speed: speedSchema.default(100),
  paces: z.array(paceSchema).max(MAX_PACES).default([]),
}).strict();

export type Span = z.infer<typeof spanSchema>;
export type Edit = z.infer<typeof editSchema>;
export type Level = Edit["levels"][number];
export type Cut = "delete" | "keep" | "split";
export const point = (start: number): Span => ({ start, end: start });
export const length = ({ start, end }: Span) => end - start;
export const duration = (parts: Span[]) => parts.reduce((sum, part) => sum + length(part), 0);
export const initialEdit = (end: number, mix?: { system: number; input: number }): Edit => ({
  ...(mix && { stems: {
    system: { gain: mix.system, muted: false, silence: [] },
    input: { gain: mix.input, muted: false, silence: [] },
  } }),
  parts: [{ start: 0, end }], selection: point(0), cursor: 0,
  gain: 100, muted: false, fadeIn: 0, fadeOut: 0, levels: [], glue: [], names: [], denoise: null, leveling: null, speed: 100, paces: [],
});

/** A noise sample: long enough to know the noise, short enough to be nothing else. */
export const validSample = (span: Span, frames: number) => length(span) >= 0.3 * RATE && length(span) <= 10 * RATE && span.end <= frames;

// Parts are ordered, half-open source intervals. No repeated source, gaps in the output or empty clips.
export function validEdit(edit: Edit, frames: number) {
  const total = duration(edit.parts);
  if (edit.stems && Object.values(edit.stems).some(stem => stem.silence.some((s, i, list) =>
    s.start < (list[i - 1]?.end ?? 0) || s.start >= s.end || s.end > frames))) return false;
  if (edit.levels.some((s, i, list) => s.start < (list[i - 1]?.end ?? 0) || s.start >= s.end || s.end > frames)) return false;
  if (edit.favorites?.some(s => s.start >= s.end || s.end > frames)) return false;
  if (edit.protectedRanges?.some((s, i, list) => s.start < (list[i - 1]?.end ?? 0) || s.start >= s.end || s.end > frames)) return false;
  if (edit.denoise && !validSample(edit.denoise.sample, frames)) return false;
  if (!validPaces(edit.paces, frames)) return false;
  return edit.parts.every((p, i, all) => p.start >= (all[i - 1]?.end ?? 0) && p.end > p.start && p.end <= frames)
    && edit.cursor <= total && length(edit.selection) >= 0 && edit.selection.end <= total;
}

export function timeline(parts: Span[]) {
  let at = 0;
  return parts.map(source => {
    const start = at;
    at += length(source);
    return { source, start, end: at };
  });
}

export function slice(parts: Span[], start: number, end: number): Span[] {
  return timeline(parts).flatMap(p => {
    const a = Math.max(start, p.start), b = Math.min(end, p.end);
    return a < b ? [{ start: p.source.start + a - p.start, end: p.source.start + b - p.start }] : [];
  });
}

/** The edit as it sounds without noise reduction and leveling, to compare. */
export const untreated = (edit: Edit): Edit => ({ ...edit, denoise: null, leveling: null });
/** How long the fades of an edit really are: together never longer than all of it. */
export function fadesOf(edit: Pick<Edit, "fadeIn" | "fadeOut">, total: number) {
  const half = Math.max(1, Math.floor(total / 2));
  return { in: Math.min(edit.fadeIn, half), out: Math.min(edit.fadeOut, half) };
}
/** How much of the sound and picture there is at a moment of the timeline, 0 to 1. */
export function fadeAt(edit: Pick<Edit, "fadeIn" | "fadeOut">, total: number, at: number) {
  const fades = fadesOf(edit, total);
  return Math.max(0, Math.min(1, fades.in ? at / fades.in : 1, fades.out ? (total - at) / fades.out : 1));
}
export const treated = (edit: Edit) => !!(edit.denoise || edit.leveling);

export function silent(edit: Edit) {
  return edit.muted || !edit.gain || !!(edit.stems && Object.values(edit.stems).every(stem => stem.muted || !stem.gain));
}

// Store mutes in source coordinates so subsequent linked cuts cannot shift them to other words.
export function muteRange(edit: Edit, role: "system" | "input") {
  if (!edit.stems || !length(edit.selection)) return null;
  const stem = edit.stems[role];
  const combined = [...stem.silence, ...slice(edit.parts, edit.selection.start, edit.selection.end)].sort((a, b) => a.start - b.start);
  const silence: Span[] = [];
  for (const part of combined) {
    const last = silence.at(-1);
    if (last && last.end >= part.start) last.end = Math.max(last.end, part.end);
    else silence.push({ ...part });
  }
  if (silence.length > MAX_PARTS) return null;
  return { ...edit, stems: { ...edit.stems, [role]: { ...stem, silence } } };
}

/** Overlapping or touching spans as one, in order. */
function union(spans: Span[]) {
  const result: Span[] = [];
  for (const span of spans.slice().sort((a, b) => a.start - b.start)) {
    const last = result.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else result.push({ ...span });
  }
  return result;
}

/** Sets the volume of the selection. It stays with the sound: later cuts cannot move it onto other words. */
export function setLevel(edit: Edit, gain: number): Edit | null {
  const spans = union(slice(edit.parts, edit.selection.start, edit.selection.end));
  if (!spans.length) return null;
  let rest: Level[] = edit.levels;
  for (const { start, end } of spans) rest = rest.flatMap(level => [
    { ...level, end: Math.min(level.end, start) }, { ...level, start: Math.max(level.start, end) },
  ].filter(piece => piece.start < piece.end));
  const levels: Level[] = [];
  for (const level of [...rest, ...(gain === 100 ? [] : spans.map(span => ({ ...span, gain })))].sort((a, b) => a.start - b.start)) {
    const last = levels.at(-1);
    if (last && last.end === level.start && last.gain === level.gain) last.end = level.end;
    else levels.push({ ...level });
  }
  return levels.length > MAX_PARTS ? null : { ...edit, levels };
}

/** The volume at a moment of the source. */
export function levelAt(levels: Level[], at: number) {
  let low = 0, high = levels.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (levels[middle].end <= at) low = middle + 1;
    else high = middle;
  }
  return levels[low]?.start <= at ? levels[low].gain : 100;
}

/** The volume of the selection, or null where it has more than one. */
export function selectionLevel(edit: Edit): number | null {
  let result: number | null = null;
  for (const span of slice(edit.parts, edit.selection.start, edit.selection.end)) {
    for (const at of [span.start, ...edit.levels.flatMap(level => [level.start, level.end]).filter(edge => edge > span.start && edge < span.end)]) {
      const gain = levelAt(edit.levels, at);
      if (result !== null && result !== gain) return null;
      result = gain;
    }
  }
  return result ?? 100;
}

export interface Clip extends Span { source: Span; name: string }
/** What the user cut the edit into: a file each when it is saved in pieces. */
export function clips({ parts, glue, names }: Pick<Edit, "parts" | "glue" | "names">): Clip[] {
  const glued = new Set(glue);
  const result: Clip[] = [];
  for (const { source, start, end } of timeline(parts)) {
    const last = result.at(-1);
    if (last && glued.has(source.start)) { last.end = end; last.source.end = source.end; }
    else result.push({ start, end, source: { ...source }, name: "" });
  }
  for (const { at, text } of names) {
    const clip = result.find(c => c.source.start <= at && at < c.source.end);
    if (clip && !clip.name) clip.name = text;
  }
  return result;
}

/** What of a name can be in a file name everywhere: no separators, reserved or direction characters. */
export function clipName(text: string) {
  const clean = text.replace(/[<>:"/\\|?*\u0000-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();
  return Array.from(clean).slice(0, MAX_NAME / 2).join("").replace(/[. ]+$/, "");
}

export function setName(edit: Edit, clip: Clip, text: string): Edit {
  const name = clipName(text);
  const names = edit.names.filter(({ at }) => at < clip.source.start || at >= clip.source.end);
  return { ...edit, names: name ? [...names, { at: clip.source.start, text: name }] : names };
}

/** The edit with other parts: joints that are gone are forgotten, and a clip that lost its beginning keeps its name. */
export function withParts(edit: Edit, parts: Span[], cursor = 0): Edit {
  const starts = new Set(parts.map(part => part.start));
  const before = edit.names.length ? clips(edit) : [];
  return {
    ...edit, parts, cursor, selection: point(cursor), glue: edit.glue.filter(start => starts.has(start)),
    names: edit.names.flatMap(name => {
      if (parts.some(part => part.start <= name.at && name.at < part.end)) return [name];
      const old = before.find(clip => clip.source.start <= name.at && name.at < clip.source.end);
      const next = old && parts.find(part => part.start >= name.at && part.start < old.source.end);
      return next ? [{ ...name, at: next.start }] : [];
    }),
  };
}

export function cut(edit: Edit, action: Cut): Edit | null {
  const { parts, cursor, selection } = edit;
  const total = duration(parts);
  const { start, end } = action === "split" ? point(cursor) : selection;
  if (action === "split") {
    const joint = timeline(parts).find(p => p.start === cursor)?.source.start;
    if (joint !== undefined && edit.glue.includes(joint)) return { ...edit, selection: point(cursor), glue: edit.glue.filter(at => at !== joint) };
    if (parts.length >= MAX_PARTS || !timeline(parts).some(p => cursor > p.start && cursor < p.end)) return null;
  } else if (start >= end || end - start === total) return null;
  const next = action === "keep" ? slice(parts, start, end) : [...slice(parts, 0, start), ...slice(parts, end, total)];
  if (next.length > MAX_PARTS) return null;
  return withParts(edit, next, action === "keep" ? 0 : start);
}

/** Takes many ranges of the edited timeline out at once, in order and apart, without cutting clips in two. */
export function takeOut(edit: Edit, ranges: Span[]): Edit | null {
  const total = duration(edit.parts);
  const edges = clips(edit).slice(1).map(clip => clip.start);
  const parts: Span[] = [], glue: number[] = [];
  let at = 0, removed = 0, cursor = edit.cursor;
  for (const range of [...ranges, point(total)]) {
    if (range.start > at) parts.push(...slice(edit.parts, at, range.start));
    if (range.end < total && length(range)) {
      const [next] = slice(edit.parts, range.end, Math.min(total, range.end + 1));
      if (!edges.some(edge => edge >= range.start && edge <= range.end)) glue.push(next.start);
    }
    if (length(range)) {
      if (edit.cursor >= range.end) cursor = edit.cursor - removed - length(range);
      else if (edit.cursor > range.start) cursor = range.start - removed;
      removed += length(range);
    }
    at = range.end;
  }
  if (!removed || !parts.length || parts.length > MAX_PARTS) return null;
  return withParts({ ...edit, glue: [...edit.glue, ...glue] }, parts, cursor);
}

/** Where a moment of the source is in the edit, or null if it was cut out. */
export function editedAt(parts: Span[], source: number): number | null {
  const part = timeline(parts).find(p => p.source.start <= source && source < p.source.end);
  return part ? part.start + source - part.source.start : null;
}

/** Splits at moments of the source, wherever they are still inside a clip. */
export function splitAt(edit: Edit, sources: number[], labels?: readonly string[]): Edit | null {
  const at = new Set(sources);
  const points = Array.from(at).sort((a, b) => a - b);
  const parts = edit.parts.flatMap(({ start, end }) => {
    const edges = [start, ...points.filter(point => point > start && point < end), end];
    return edges.slice(1).map((edge, i) => ({ start: edges[i], end: edge }));
  });
  const glue = edit.glue.filter(joint => !at.has(joint));
  if (parts.length > MAX_PARTS || (parts.length === edit.parts.length && glue.length === edit.glue.length)) return null;
  const result = withParts({ ...edit, glue }, parts, edit.cursor);
  if (labels?.length) {
    const cuts = new Set(parts.map(p => p.start));
    const named = new Set(result.names.map(n => n.at));
    sources.forEach((at, index) => {
      const text = clipName(labels[index] ?? "");
      if (text && cuts.has(at) && !named.has(at) && result.names.length < MAX_PARTS) {
        result.names.push({ at, text }); named.add(at);
      }
    });
  }
  return result;
}

export function seam(edit: Edit) {
  const next = cut(edit, "delete");
  if (!next) return null;
  const at = edit.selection.start;
  return { edit: next, start: Math.max(0, at - 1.5 * RATE), end: Math.min(duration(next.parts), at + 1.5 * RATE) };
}

export function formatTime(frames: number) {
  const ms = Math.round(frames * 1000 / RATE);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (ms >= 3600000 ? pad(Math.floor(ms / 3600000)) + ":" : "") +
    pad(Math.floor(ms / 60000) % 60) + ":" + pad(Math.floor(ms / 1000) % 60) + "." + String(ms % 1000).padStart(3, "0");
}

export function parseTime(value: string): number | null {
  if (!/^(?:\d+:){0,2}\d+(?:[.,]\d{1,6})?$/.test(value.trim())) return null;
  const fields = value.trim().replace(",", ".").split(":").map(Number);
  if (fields.slice(1).some(n => n >= 60)) return null;
  const frames = Math.round(fields.reduce((n, field) => n * 60 + field, 0) * RATE);
  return Number.isSafeInteger(frames) ? frames : null;
}
