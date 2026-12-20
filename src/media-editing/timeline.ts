import { z } from "zod";
import { duration, length, RATE, slice, spanSchema, timeline, type Edit, type Span } from "../audio-editor/timeline";

export const captionsSchema = z.object({
  name: z.string().max(512),
  skipped: z.number().int().positive().optional(),
  cues: z.array(spanSchema.extend({ text: z.string().max(65536) })).min(1).max(100000),
}).strict();
export type Captions = z.infer<typeof captionsSchema>;
export type Cue = Captions["cues"][number];
export type Mapped = { index: number; source: Cue; output: Span | null; review: boolean };

export function lowerBound(values: ArrayLike<number>, value: number) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (values[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Joined adjacent splits have no missing dialogue. A cue affected by a real cut keeps
 * one copy of the text and the envelope of its surviving fragments. */
export function mapCaptions(cues: Cue[], parts: Span[]): Mapped[] {
  const clips = timeline(parts);
  const ends = parts.map(p => p.end);
  return cues.map((source, index) => {
    let output: Span | null = null;
    for (let i = lowerBound(ends, source.start + 1); i < clips.length; i++) {
      const p = clips[i];
      if (p.source.start >= source.end) break;
      const start = p.start + Math.max(0, source.start - p.source.start);
      const end = p.start + Math.min(source.end, p.source.end) - p.source.start;
      if (start >= end) continue;
      if (output) output.end = end;
      else output = { start, end };
    }
    return { index, source, output, review: !!output && length(output) !== length(source) };
  });
}

export function mergeSpans(ranges: Span[]) {
  const result: Span[] = [];
  for (const part of ranges.slice().sort((a, b) => a.start - b.start)) {
    if (part.start >= part.end) continue;
    const prev = result.at(-1);
    if (prev && part.start <= prev.end) prev.end = Math.max(prev.end, part.end);
    else result.push({ ...part });
  }
  return result;
}

/** Only intersect with the current edit. Selecting a sentence must never resurrect deleted media. */
export function fromText(parts: Span[], selected: Span[], frames?: ArrayLike<number>) {
  const cues = mergeSpans(selected.map(cue => {
    if (!frames) return cue;
    const first = lowerBound(frames, cue.start);
    return { start: frames[frames[first] === cue.start ? first : Math.max(0, first - 1)],
      end: frames[Math.min(frames.length - 1, lowerBound(frames, cue.end))] };
  }));
  const result: Span[] = [];
  let i = 0;
  for (const p of parts) {
    while (i < cues.length && cues[i].end <= p.start) i++;
    for (let k = i; k < cues.length && cues[k].start < p.end; k++) {
      result.push({ start: Math.max(cues[k].start, p.start), end: Math.min(cues[k].end, p.end) });
    }
  }
  return result;
}

export type Scope = "all" | "selection" | "split";
export type Mode = "exact" | "copy";
export type Index = { frames: Float64Array; keys: number[] };
export function nearest(frames: ArrayLike<number>, at: number) {
  const i = lowerBound(frames, at);
  if (i === 0) return frames[0];
  if (i === frames.length || at - frames[i - 1] < frames[i] - at) return frames[i - 1];
  return frames[i];
}

export function sourceAt(parts: Span[], cursor: number) {
  const clip = timeline(parts).find(p => cursor < p.end);
  return clip ? clip.source.start + cursor - clip.start : parts[parts.length - 1].end;
}

export function snap(parts: Span[], frames: ArrayLike<number>, time: number, step = 0) {
  const total = duration(parts);
  const at = Math.max(0, Math.min(total, time));
  const p = timeline(parts).find(c => step < 0 ? at <= c.end : at < c.end);
  if (!p) {
    if (step >= 0) return total;
    return total - (frames[frames.length - 1] - frames[frames.length - 2]);
  }
  const source = p.source.start + at - p.start;
  const frame = step ? frames[Math.max(0, Math.min(frames.length - 1, lowerBound(frames, source) + step))] : nearest(frames, source);
  return Math.max(p.start, Math.min(p.end, p.start + frame - p.source.start));
}

export function planCuts(edit: Edit, scope: Scope, mode: Mode, keys: number[], total: number) {
  const wanted = scope === "selection" ? slice(edit.parts, edit.selection.start, edit.selection.end) : edit.parts;
  const parts = scope === "split" ? wanted : mergeSpans(wanted);
  if (!parts.length || parts.length > 32 || (mode === "copy" && (scope !== "split" && parts.length > 1 || !keys.length))) return [];
  const adjusted = parts.map(part => {
    if (mode === "exact") return part;
    const i = lowerBound(keys, part.start);
    return { start: keys[i] === part.start ? part.start : keys[i - 1] ?? 0,
      end: keys[lowerBound(keys, part.end)] ?? total };
  });
  return scope === "split" ? adjusted.map((p, i) => ({ parts: [p], wanted: [parts[i]] })) : [{ parts: adjusted, wanted: parts }];
}

function timestamp(ms: number) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return pad(Math.floor(ms / 3600000)) + ":" + pad(Math.floor(ms / 60000) % 60) + ":" +
    pad(Math.floor(ms / 1000) % 60) + "," + String(ms % 1000).padStart(3, "0");
}
export function mappedFiles(captions: Captions, parts: Span[]) {
  const mapped = mapCaptions(captions.cues, parts);
  const kept = mapped.filter(m => m.output);
  const srt = kept.map(({ source, output }, i) => {
    const start = Math.round(output!.start * 1000 / RATE);
    const end = Math.max(start + 1, Math.round(output!.end * 1000 / RATE));
    return [String(i + 1), timestamp(start) + " --> " + timestamp(end), source.text].join("\n");
  }).join("\n\n");
  const mapping = { version: 1, ticksPerSecond: RATE, clips: timeline(parts), cues: mapped.map(({ index, source, output, review }) =>
    ({ number: index + 1, original: { start: source.start, end: source.end }, output, review })) };
  return { srt: srt ? srt + "\n" : "", mapping: JSON.stringify(mapping), review: kept.filter(c => c.review).length };
}
