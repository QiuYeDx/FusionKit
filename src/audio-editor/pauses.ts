import { roles, type Role } from "../audio-recorder/contract";
import { BLOCK, duration, length, RATE, timeline, type Edit, type Span } from "./timeline";

/** One peak: 10 ms. */
export const BIN = RATE / 100;
const FLOOR = -100;
/** A click this short does not end a pause. */
const BLIP = 2;

/** The blocks of peaks an edit needs, in order. */
export function blocksOf(parts: Span[]) {
  const blocks = new Set<number>();
  for (const { start, end } of parts) for (let block = Math.floor(start / BLOCK); block * BLOCK < end; block++) blocks.add(block);
  return Array.from(blocks);
}

/**
 * How loud each 10 ms of the edited timeline is, in dB of full scale, with the volume of each track.
 * The volume of a selection does not count: whoever silences a cough wants to keep its length.
 */
export function loudness(edit: Pick<Edit, "parts" | "stems">, read: (block: number, role?: Role) => number[] | undefined) {
  const levels = new Float32Array(Math.ceil(duration(edit.parts) / BIN));
  const heard = edit.stems ? roles.filter(role => !edit.stems![role].muted).map(role => ({ role, gain: edit.stems![role].gain / 100, silence: edit.stems![role].silence }))
    : [{ role: undefined, gain: 1, silence: [] as Span[] }];
  for (const { source, start, end } of timeline(edit.parts)) {
    for (let i = Math.floor(start / BIN); i * BIN < end; i++) {
      const at = source.start + Math.max(0, i * BIN - start);
      const block = Math.floor(at / BLOCK), bin = Math.floor(at % BLOCK / BIN);
      let peak = 0;
      for (const { role, gain, silence } of heard) {
        if (silence.some(span => span.start <= at && at < span.end)) continue;
        peak += (read(block, role)?.[bin] ?? 0) * gain;
      }
      levels[i] = Math.max(levels[i], peak);
    }
  }
  for (let i = 0; i < levels.length; i++) levels[i] = levels[i] > 1e-5 ? 20 * Math.log10(levels[i]) : FLOOR;
  return levels;
}

export const QUIETEST = -60, LOUDEST = -20;
/** Between the background and the voice of this very recording, nearer to the background. */
export function suggestThreshold(levels: Float32Array) {
  const counts = new Uint32Array(1 - FLOOR);
  for (const level of levels) counts[Math.min(-FLOOR, Math.max(0, Math.round(level) - FLOOR))]++;
  const percentile = (part: number) => {
    let seen = 0;
    for (let i = 0; i < counts.length; i++) if ((seen += counts[i]) >= levels.length * part) return i + FLOOR;
    return 0;
  };
  const background = Math.max(-70, percentile(0.1)), voice = percentile(0.9);
  return Math.max(QUIETEST, Math.min(-30, Math.round(background + Math.max(0, voice - background) / 4)));
}

/** Quiet stretches of at least `min` frames, on the edited timeline. */
export function findPauses(levels: Float32Array, threshold: number, min: number, total: number): Span[] {
  const result: Span[] = [];
  let first = -1, last = -1;
  const close = () => {
    const pause = { start: first * BIN, end: Math.min(total, (last + 1) * BIN) };
    // A recording that is quiet from end to end has no pauses to shorten.
    if (first >= 0 && length(pause) >= min && length(pause) < total) result.push(pause);
    first = -1;
  };
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] < threshold) {
      if (first < 0) first = i;
      last = i;
    } else if (first >= 0 && i - last > BLIP) close();
  }
  close();
  return result;
}

/** What to take out of a pause so that `keep` of it stays, next to what was said before and after. */
export function excess({ start, end }: Span, keep: number, total: number): Span {
  if (start === 0) return { start, end: Math.max(start, end - keep) };
  if (end === total) return { start: Math.min(end, start + keep), end };
  const side = Math.min(Math.round(keep / 2), Math.floor((end - start) / 2));
  return { start: start + side, end: end - side };
}
