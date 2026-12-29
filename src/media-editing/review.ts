import { clips, duration, length, MAX_PARTS, RATE, slice, timeline, type Edit, type Span } from "../audio-editor/timeline";
import { fromText, lowerBound, mergeSpans, reviewCount, type Cue } from "./timeline";

export function nextBoundary(edit: Edit, at: number, direction: -1 | 1) {
  const edges = [...clips(edit).map(piece => piece.start), duration(edit.parts)];
  const i = lowerBound(edges, at);
  return edges[Math.max(0, Math.min(edges.length - 1, direction === -1 ? i - 1 : i + Number(edges[i] === at)))];
}

export function adjustSelection(selection: Span, edge: keyof Span, delta: number, total: number): Span {
  if (edge === "start") return { ...selection, start: Math.max(0, Math.min(selection.start + delta, selection.end - 1)) };
  return { ...selection, end: Math.min(total, Math.max(selection.end + delta, selection.start + 1)) };
}

export function protectSelection(edit: Edit) {
  const protectedRanges = mergeSpans([...(edit.protectedRanges ?? []), ...slice(edit.parts, edit.selection.start, edit.selection.end)]);
  if (!length(edit.selection) || protectedRanges.length > MAX_PARTS) return null;
  return { ...edit, protectedRanges };
}

/** Project the sources onto the edited timeline once. Lookups are logarithmic even with long SRT files. */
export function protectedPauses(edit: Pick<Edit, "parts" | "protectedRanges">, captions: readonly Span[], marks: readonly number[]) {
  const guarded = mergeSpans([...captions, ...(edit.protectedRanges ?? []), ...marks.map(at => ({ start: at - RATE / 4, end: at + RATE / 4 }))]);
  const starts = guarded.map(s => s.start);
  const intervals: Span[] = [];
  for (const part of timeline(edit.parts)) {
    const offset = part.start - part.source.start;
    for (let i = Math.max(0, lowerBound(starts, part.source.start) - 1); i < guarded.length && guarded[i].start < part.source.end; i++) {
      const a = Math.max(part.source.start, guarded[i].start), b = Math.min(part.source.end, guarded[i].end);
      if (a < b) intervals.push({ start: a + offset, end: b + offset });
    }
  }
  const left = intervals.map(s => s.start);
  return (range: Span) => {
    const i = lowerBound(left, range.end);
    return i > 0 && intervals[i - 1].end > range.start;
  };
}

/** Pad first, round out to actual video frames, intersect with retained media, then merge contiguous results. */
export function collectLines(parts: Span[], lines: Span[], leadMs: number, tailMs: number, frames?: ArrayLike<number>) {
  const expanded = lines.map(line => ({
    start: Math.max(0, line.start - Math.round(leadMs * RATE / 1000)),
    end: line.end + Math.round(tailMs * RATE / 1000),
  }));
  return mergeSpans(fromText(parts, expanded, frames));
}

/** Deleted frames in a keyframe review have no edited position. Pin them to the cut. */
export function reviewCursor(parts: Span[], source: number): number {
  let at = 0;
  for (const part of parts) {
    if (source < part.start) return at;
    if (source < part.end) return at + source - part.start;
    at += length(part);
  }
  return at;
}

/** Review only. The export order is always the original plan order. */
export function reviewCopies(plans: { wanted: Span[]; parts: Span[] }[], retained: Span[], cues?: Cue[]) {
  return plans.map(({ wanted: [wanted], parts: [actual] }, i) => {
    const extra = [{ start: actual.start, end: wanted.start }, { start: wanted.end, end: actual.end }].filter(s => length(s) > 0);
    const deleted = duration(extra) - duration(fromText(retained, extra));
    const overlap = plans.some((p, j) => i !== j && p.parts[0].start < actual.end && p.parts[0].end > actual.start);
    const captions = !!cues && (reviewCount(cues, [actual]) > 0 || reviewCount(cues, [wanted]) > 0);
    const risk = Number(deleted > 0) * 8 + Number(overlap) * 4 + Number(captions) * 2 + Number(extra.length > 0);
    return { i, actual, wanted, extra, deleted, overlap, captions, risk };
  }).sort((a, b) => b.risk - a.risk || a.i - b.i);
}
