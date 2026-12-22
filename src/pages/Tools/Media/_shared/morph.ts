import type { Span } from "@/audio-editor/timeline";

/**
 * A stretch of the source on the timeline while an edit settles: the share of its width it had when
 * the move began and the share it ends with. A removed stretch closes (1 → 0), a restored one opens.
 */
export interface Segment extends Span { from: number; to: number }

export const steady = (parts: Span[]): Segment[] => parts.map(({ start, end }) => ({ start, end, from: 1, to: 1 }));
export const share = (segment: Segment, progress: number) => segment.from + (segment.to - segment.from) * progress;

/** The move from what is on screen now (`segments` at `progress`, perhaps midway) to `parts`. */
export function retarget(segments: Segment[], progress: number, parts: Span[]): Segment[] {
  const edges = Array.from(new Set([...segments, ...parts].flatMap(({ start, end }) => [start, end]))).sort((a, b) => a - b);
  const result: Segment[] = [];
  let i = 0, j = 0;
  for (let k = 0; k + 1 < edges.length; k++) {
    const start = edges[k], end = edges[k + 1];
    while (i < segments.length && segments[i].end <= start) i++;
    while (j < parts.length && parts[j].end <= start) j++;
    const from = segments[i]?.start <= start ? share(segments[i], progress) : 0;
    const to = parts[j]?.start <= start ? 1 : 0;
    if (!from && !to) continue;
    const last = result.at(-1);
    if (last && last.end === start && last.from === from && last.to === to) last.end = end;
    else result.push({ start, end, from, to });
  }
  return result;
}

/** Where the source is on the timeline at this moment of the move, in frames. */
export function geometry(segments: Segment[], progress: number) {
  const offsets: number[] = [];
  let total = 0;
  for (const segment of segments) {
    offsets.push(total);
    total += (segment.end - segment.start) * share(segment, progress);
  }
  return {
    offsets, total,
    /** A point that is not shown sits where its gap closed. */
    at(source: number) {
      let low = 0, high = segments.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (segments[middle].end <= source) low = middle + 1;
        else high = middle;
      }
      if (low === segments.length) return total;
      return offsets[low] + Math.max(0, source - segments[low].start) * share(segments[low], progress);
    },
  };
}
