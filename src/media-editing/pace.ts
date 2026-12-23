import { length, MAX_PACES, paceSchema, slice, speedSchema, timeline, validPaces, type Pace, type Span } from "../audio-editor/timeline";

export { MAX_PACES, paceSchema, speedSchema, validPaces, type Pace };
export interface Tempo { speed: number; paces: Pace[] }
export const steadyTempo = (speed: number): Tempo => ({ speed, paces: [] });

/** `start` to `end` of the edited timeline at one speed, and where it lands in the saved file. */
export interface Stretch extends Span { speed: number; at: number; saved: number }

/** The timeline in stretches of one speed. Each takes whole frames of time, so nothing adds up to a drift. */
export function stretches(parts: Span[], { speed, paces }: Tempo): Stretch[] {
  const result: Stretch[] = [];
  const add = (start: number, end: number, speed: number) => {
    if (start >= end) return;
    const last = result.at(-1);
    if (last?.speed === speed) last.end = end;
    else result.push({ start, end, speed, at: 0, saved: 0 });
  };
  for (const { source, start } of timeline(parts)) {
    let from = source.start;
    const move = start - source.start;
    for (const pace of paces) {
      if (pace.end <= from || pace.start >= source.end) continue;
      const a = Math.max(from, pace.start), b = Math.min(source.end, pace.end);
      add(from + move, a + move, speed);
      add(a + move, b + move, pace.speed);
      from = b;
    }
    add(from + move, source.end + move, speed);
  }
  let at = 0;
  for (const stretch of result) {
    stretch.at = at;
    stretch.saved = Math.round(length(stretch) * 100 / stretch.speed);
    at += stretch.saved;
  }
  return result;
}
export const savedLength = (parts: Span[], tempo: Tempo) => stretches(parts, tempo).reduce((sum, { saved }) => sum + saved, 0);

/** Where a moment of the edited timeline is in the saved file. */
export function savedAt(list: Stretch[], time: number) {
  let low = 0, high = list.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle].end <= time) low = middle + 1;
    else high = middle;
  }
  const stretch = list[low];
  return stretch ? stretch.at + Math.min(stretch.saved, Math.round((time - stretch.start) * 100 / stretch.speed)) : 0;
}

/** The moment of the edited timeline that is heard at a moment of the saved file. */
export function heardAt(list: Stretch[], saved: number) {
  let low = 0, high = list.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle].at + list[middle].saved <= saved) low = middle + 1;
    else high = middle;
  }
  const stretch = list[low];
  return stretch ? Math.min(stretch.end, stretch.start + Math.round((saved - stretch.at) * stretch.speed / 100)) : 0;
}
export const isSteady = ({ speed, paces }: Tempo) => speed === 100 && !paces.length;

/** The speed at a moment of the source, in percent. */
export function speedAt({ speed, paces }: Tempo, at: number) {
  let low = 0, high = paces.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (paces[middle].end <= at) low = middle + 1;
    else high = middle;
  }
  return paces[low]?.start <= at ? paces[low].speed : speed;
}

/** Gives what is selected a speed of its own, or with null that of the whole again. Null if there would be too many. */
export function setPace<T extends Tempo>(tempo: T, parts: Span[], selection: Span, speed: number | null): T | null {
  const spans = slice(parts, selection.start, selection.end);
  if (!spans.length) return null;
  let rest = tempo.paces;
  for (const { start, end } of spans) rest = rest.flatMap(pace => [{ ...pace, end: Math.min(pace.end, start) }, { ...pace, start: Math.max(pace.start, end) }].filter(piece => piece.start < piece.end));
  const added: Pace[] = [];
  for (const span of speed === null ? [] : spans) {
    const last = added.at(-1);
    // What was cut out between two parts takes the same speed: it is not heard, and one stretch stays one.
    if (last && !rest.some(pace => pace.start < span.start && pace.end > last.end)) last.end = span.end;
    else added.push({ ...span, speed: speed! });
  }
  const paces: Pace[] = [];
  for (const pace of [...rest, ...added].sort((a, b) => a.start - b.start)) {
    const last = paces.at(-1);
    if (last && last.end === pace.start && last.speed === pace.speed) last.end = pace.end;
    else paces.push({ ...pace });
  }
  return paces.length > MAX_PACES ? null : { ...tempo, paces };
}

/** The own speed of what is selected: a number, null if it has none, undefined where there is more than one. */
export function paceOf({ paces }: Tempo, parts: Span[], selection: Span): number | null | undefined {
  let found: number | null | undefined, first = true;
  for (const span of slice(parts, selection.start, selection.end)) {
    let at = span.start;
    const see = (speed: number | null) => { if (first) { found = speed; first = false; } else if (found !== speed) found = undefined; };
    for (const pace of paces) {
      if (pace.end <= at || pace.start >= span.end) continue;
      if (pace.start > at) see(null);
      see(pace.speed);
      at = pace.end;
    }
    if (at < span.end) see(null);
  }
  return found;
}
