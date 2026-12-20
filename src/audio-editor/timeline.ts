import { z } from "zod";

export const RATE = 48_000;
export const MAX_PARTS = 512;
export const BLOCK = 30 * RATE;
export const PREVIEW = 5 * RATE;
const frame = z.number().int().min(0).max(100 * 24 * 3600 * RATE);
export const spanSchema = z.object({ start: frame, end: frame }).strict();
const stemSchema = z.object({
  gain: z.number().int().min(0).max(200), muted: z.boolean(), silence: z.array(spanSchema).max(MAX_PARTS),
}).strict();
export const editSchema = z.object({
  stems: z.object({ system: stemSchema, input: stemSchema }).strict().optional(),
  parts: z.array(spanSchema).min(1).max(MAX_PARTS),
  selection: spanSchema, cursor: frame,
  gain: z.number().int().min(0).max(200), muted: z.boolean(),
  fadeIn: z.boolean(), fadeOut: z.boolean(),
}).strict();

export type Span = z.infer<typeof spanSchema>;
export type Edit = z.infer<typeof editSchema>;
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
  gain: 100, muted: false, fadeIn: false, fadeOut: false,
});

// Parts are ordered, half-open source intervals. No repeated source, gaps in the output or empty clips.
export function validEdit(edit: Edit, frames: number) {
  const total = duration(edit.parts);
  if (edit.stems && Object.values(edit.stems).some(stem => stem.silence.some((s, i, list) =>
    s.start < (list[i - 1]?.end ?? 0) || s.start >= s.end || s.end > frames))) return false;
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

export function cut(edit: Edit, action: Cut): Edit | null {
  const { parts, cursor, selection } = edit;
  const total = duration(parts);
  const { start, end } = action === "split" ? point(cursor) : selection;
  if (action === "split") {
    if (parts.length >= MAX_PARTS || !timeline(parts).some(p => cursor > p.start && cursor < p.end)) return null;
  } else if (start >= end || end - start === total) return null;
  const next = action === "keep" ? slice(parts, start, end) : [...slice(parts, 0, start), ...slice(parts, end, total)];
  if (next.length > MAX_PARTS) return null;
  const at = action === "keep" ? 0 : start;
  return { ...edit, parts: next, selection: point(at), cursor: at };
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
