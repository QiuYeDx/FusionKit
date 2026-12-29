import { z } from "zod";
import { savedAt, steadyTempo, stretches, type Tempo } from "./pace";
import { clips, duration, length, RATE, slice, spanSchema, timeline, type Edit, type Span } from "../audio-editor/timeline";

export const captionsSchema = z.object({
  name: z.string().max(512),
  skipped: z.number().int().positive().optional(),
  cues: z.array(spanSchema.extend({ text: z.string().max(65536) })).min(1).max(100000),
}).strict();
export type Captions = z.infer<typeof captionsSchema>;
export type Cue = Captions["cues"][number];
export type Mapped = { index: number; source: Cue; output: Span | null; review: boolean };

/** Keep selections from other searches unless the user explicitly replaces them. */
export function selectMatches(selected: ReadonlySet<number>, rows: readonly Mapped[], replace = false) {
  const next = replace ? new Set<number>() : new Set(selected);
  for (const row of rows) if (row.output) next.add(row.index);
  return next;
}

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

/** Locate the same outward-rounded source fragments as "keep checked", in edited time. */
export function cueSelection(parts: Span[], cue: Span, frames?: ArrayLike<number>): Span | null {
  const kept = fromText(parts, [cue], frames);
  if (!kept.length) return null;
  const first = kept[0].start;
  const clip = timeline(parts).find(p => p.source.start <= first && first < p.source.end)!;
  const start = clip.start + first - clip.source.start;
  return { start, end: start + duration(kept) };
}

export type Scope = "all" | "selection" | "split" | "favorites";
export type Favorite = NonNullable<Edit["favorites"]>[number];

export function addFavorites(edit: Edit, areas: Span[]) {
  const favorites = [...(edit.favorites ?? [])];
  for (const { start, end } of areas) {
    if (end <= start || favorites.some(s => s.start === start && s.end === end)) continue;
    favorites.push({ start, end, name: "", enabled: true });
    if (favorites.length > MAX_FILES) return null;
  }
  return { ...edit, favorites: favorites.sort((a, b) => a.start - b.start || a.end - b.end) };
}

export function favoriteClips(edit: Pick<Edit, "parts" | "favorites">) {
  return (edit.favorites ?? []).flatMap((favorite, index) => {
    if (!favorite.enabled) return [];
    const range = cueSelection(edit.parts, favorite);
    return range ? [{ ...range, index, name: favorite.name, source: favorite }] : [];
  }).sort((a, b) => a.start - b.start || a.end - b.end);
}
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

/** Shared by the confirmation UI and the main process. Check the expanded output, not the requested selection. */
export function copyIssue(project: { unsafeKeys: number[]; audioTracks: { index: number; copy?: boolean; coverage?: Span }[] },
  plans: { parts: Span[] }[], audio: number | null) {
  const track = project.audioTracks.find(item => item.index === audio);
  if (audio !== null && !track?.copy) return "codec";
  for (const { parts } of plans) {
    for (const { start, end } of parts) {
      const unsafe = project.unsafeKeys;
      if (unsafe[lowerBound(unsafe, start)] === start || unsafe[lowerBound(unsafe, end)] === end) return "frames";
      if (track && (!track.coverage || start < track.coverage.start || end > track.coverage.end)) return "audio";
    }
  }
  return null;
}

/** The most files one export makes. */
export const MAX_FILES = 200;
export function planCuts(edit: Edit, scope: Scope, mode: Mode, keys: number[], total: number) {
  const files = (scope === "selection" ? [edit.selection] : scope === "split" ? clips(edit) : scope === "favorites" ? favoriteClips(edit) : [{ start: 0, end: duration(edit.parts) }])
    .map(({ start, end }) => mergeSpans(slice(edit.parts, start, end)));
  // A copy cannot join what is apart, and a clip may hold shortened pauses.
  if (files.length > MAX_FILES || files.some(parts => !parts.length || (mode === "copy" && parts.length > 1)) || (mode === "copy" && !keys.length)) return [];
  if (mode === "exact") return files.map(parts => ({ parts, wanted: parts }));
  return files.map(wanted => ({ wanted, parts: wanted.map(part => {
    const i = lowerBound(keys, part.start);
    return { start: keys[i] === part.start ? part.start : keys[i - 1] ?? 0,
      end: keys[lowerBound(keys, part.end)] ?? total };
  }) }));
}

// Imported captions are immutable. A new import gets a new array and its own index.
const indices = new WeakMap<Cue[], { sorted: Cue[]; starts: Float64Array; maxEnds: Float64Array; counts: Map<string, number> }>();

function cueIndex(cues: Cue[]) {
  const existing = indices.get(cues);
  if (existing) return existing;
  const sorted = cues.slice().sort((a, b) => a.start - b.start);
  const starts = new Float64Array(cues.length), maxEnds = new Float64Array(cues.length);
  let end = 0;
  for (const [i, cue] of sorted.entries()) {
    starts[i] = cue.start;
    maxEnds[i] = end = Math.max(end, cue.end);
  }
  const index = { sorted, starts, maxEnds, counts: new Map<string, number>() };
  indices.set(cues, index);
  return index;
}

export function activeCue(cues: Cue[], at: number) {
  const { maxEnds, sorted } = cueIndex(cues);
  const cue = sorted[lowerBound(maxEnds, at + 1)];
  return cue && cue.start <= at ? cue : undefined;
}

/** Exactly the cues crossing a retained boundary need review. A cue spanning several
 * cuts counts only at its first crossing within each output. Adjacent joins disappear. */
export function reviewCount(cues: Cue[], parts: Span[]) {
  const { sorted, starts, maxEnds, counts } = cueIndex(cues);
  const key = parts.map(p => p.start + "-" + p.end).join(",");
  const saved = counts.get(key);
  if (saved !== undefined) return saved;
  let count = 0, previous = -1;
  for (const span of mergeSpans(parts)) {
    for (const boundary of [span.start, span.end]) {
      const first = Math.max(lowerBound(maxEnds, boundary + 1), lowerBound(starts, previous));
      const end = lowerBound(starts, boundary);
      for (let i = first; i < end; i++) if (sorted[i].end > boundary) count++;
      previous = boundary;
    }
  }
  if (counts.size >= 256) counts.delete(counts.keys().next().value!);
  counts.set(key, count);
  return count;
}

/** Exactly the non-empty SRT condition of mappedFiles, without building all text and mappings. */
export function hasMappedCues(cues: Cue[], parts: Span[]) {
  const { starts, maxEnds } = cueIndex(cues);
  return parts.some(part => {
    const last = lowerBound(starts, part.end) - 1;
    return part.start < part.end && last >= 0 && maxEnds[last] > part.start;
  });
}

function timestamp(ms: number) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return pad(Math.floor(ms / 3600000)) + ":" + pad(Math.floor(ms / 60000) % 60) + ":" +
    pad(Math.floor(ms / 1000) % 60) + "," + String(ms % 1000).padStart(3, "0");
}
/** The files fit the saved video at its `tempo`, not the timeline of the editor. */
export function mappedFiles(captions: Captions, parts: Span[], tempo: Tempo = steadyTempo(100)) {
  const list = stretches(parts, tempo), { speed, paces } = tempo;
  const scaled = <T extends Span>(span: T): T => speed === 100 && !paces.length ? span : { ...span, start: savedAt(list, span.start), end: savedAt(list, span.end) };
  const mapped = mapCaptions(captions.cues, parts).map(cue => ({ ...cue, output: cue.output && scaled(cue.output) }));
  const kept = mapped.filter(m => m.output);
  const srt = kept.map(({ source, output }, i) => {
    const start = Math.round(output!.start * 1000 / RATE);
    const end = Math.max(start + 1, Math.round(output!.end * 1000 / RATE));
    return [String(i + 1), timestamp(start) + " --> " + timestamp(end), source.text].join("\n");
  }).join("\n\n");
  const mapping = { version: 1, ticksPerSecond: RATE, ...(speed === 100 ? {} : { speed: speed / 100 }),
    ...(paces.length ? { speeds: list.map(({ start, end, speed, at, saved }) => ({ edited: { start, end }, saved: { start: at, end: at + saved }, speed: speed / 100 })) } : {}), clips: timeline(parts).map(scaled), cues: mapped.map(({ index, source, output, review }) =>
    ({ number: index + 1, original: { start: source.start, end: source.end }, output, review })) };
  return { srt: srt ? srt + "\n" : "", mapping: JSON.stringify(mapping), review: kept.filter(c => c.review).length };
}
