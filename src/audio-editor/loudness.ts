import { roles, type Role } from "../audio-recorder/contract";
import { BLOCK, duration, RATE, timeline, type Edit, type Span } from "./timeline";

/** Power is measured in steps of 100 ms, K-weighted as ITU-R BS.1770 asks, summed over the channels. */
export const STEP = RATE / 10;
export const TARGETS = [-14, -16, -19, -23] as const;
export type ReadPower = (block: number, role?: Role) => ArrayLike<number> | undefined;

const loudnessOf = (power: number) => -0.691 + 10 * Math.log10(power);
const powerOf = (loudness: number) => 10 ** ((loudness + 0.691) / 10);

/** The power of each step of the edited timeline. Volumes of single stretches do not count: they are meant to stay different. */
export function timelinePower(edit: Pick<Edit, "parts" | "stems">, read: ReadPower) {
  const steps = new Float64Array(Math.ceil(duration(edit.parts) / STEP));
  const heard = edit.stems ? roles.filter(role => !edit.stems![role].muted).map(role => ({ role, ...edit.stems![role] }))
    : [{ role: undefined, gain: 100, silence: [] as Span[] }];
  for (const { source, start, end } of timeline(edit.parts)) {
    // A step belongs to the part that holds its middle.
    for (let i = Math.max(0, Math.ceil((start - STEP / 2) / STEP)); i < steps.length && i * STEP + STEP / 2 < end; i++) {
      const at = source.start + i * STEP + STEP / 2 - start;
      for (const { role, gain, silence } of heard) {
        if (silence.some(span => span.start <= at && at < span.end)) continue;
        steps[i] += (read(Math.floor(at / BLOCK), role)?.[Math.floor(at % BLOCK / STEP)] ?? 0) * (gain / 100) ** 2;
      }
    }
  }
  return steps;
}

/** Integrated loudness (LUFS): 400 ms blocks, gated at -70 and then 10 below the rest. Silence is -Infinity. */
export function integrated(steps: ArrayLike<number>) {
  const blocks: number[] = [];
  const size = Math.min(4, steps.length);
  for (let i = 0, sum = 0; i < steps.length; i++) {
    sum += steps[i] - (i >= size ? steps[i - size] : 0);
    if (i >= size - 1) blocks.push(Math.max(0, sum / size));
  }
  const mean = (gate: number) => {
    let sum = 0, count = 0;
    for (const block of blocks) if (block > gate) { sum += block; count++; }
    return count ? sum / count : 0;
  };
  const rough = mean(powerOf(-70));
  return rough ? loudnessOf(mean(Math.max(powerOf(-70), rough / 10))) : -Infinity;
}

/** The most a voice is lifted or lowered towards the others, and the whole towards the target, in dB. */
const REACH = 12, LIFT = 30;

/**
 * The volume of each step that evens out loud and quiet speakers and brings the whole to the target.
 * Pauses take the volume of the speech around them, so the room is not pumped up between sentences.
 */
export function levelCurve(steps: Float64Array, { target, even }: NonNullable<Edit["leveling"]>) {
  const before = integrated(steps);
  const gains = new Float32Array(steps.length).fill(1);
  if (!Number.isFinite(before)) return { gains, before, after: before };
  const speech = powerOf(before - 18);
  const sums = new Float64Array(steps.length + 1), counts = new Uint32Array(steps.length + 1);
  for (let i = 0; i < steps.length; i++) {
    const heard = steps[i] > speech;
    sums[i + 1] = sums[i] + (heard ? steps[i] : 0);
    counts[i + 1] = counts[i] + (heard ? 1 : 0);
  }
  // About three seconds around each moment of speech: a sentence, not a syllable.
  const wanted = new Float64Array(steps.length);
  let last = -1;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i] <= speech) continue;
    const from = Math.max(0, i - 15), to = Math.min(steps.length, i + 16);
    const local = loudnessOf((sums[to] - sums[from]) / (counts[to] - counts[from]));
    wanted[i] = Math.max(-REACH, Math.min(REACH, (before - local) * even / 100));
    for (let k = last + 1; k < i; k++) wanted[k] = last < 0 ? wanted[i] : wanted[last] + (wanted[i] - wanted[last]) * (k - last) / (i - last);
    last = i;
  }
  for (let k = last + 1; k < steps.length; k++) wanted[k] = last < 0 ? 0 : wanted[last];
  // Twice a second of averaging: no step can be heard.
  let smooth = wanted;
  for (let pass = 0; pass < 2; pass++) {
    const total = new Float64Array(smooth.length + 1);
    for (let i = 0; i < smooth.length; i++) total[i + 1] = total[i] + smooth[i];
    smooth = smooth.map((_, i) => {
      const from = Math.max(0, i - 5), to = Math.min(smooth.length, i + 6);
      return (total[to] - total[from]) / (to - from);
    });
  }
  const evened = integrated(steps.map((power, i) => power * 10 ** (smooth[i] / 10)));
  const whole = Math.max(-LIFT, Math.min(LIFT, target - evened));
  for (let i = 0; i < gains.length; i++) gains[i] = 10 ** ((smooth[i] + whole) / 20);
  return { gains, before, after: evened + whole };
}

/** The curve between the middles of its steps. */
export function curveAt(gains: ArrayLike<number>, frame: number) {
  const at = Math.max(0, Math.min(gains.length - 1, (frame - STEP / 2) / STEP));
  const i = Math.floor(at);
  return i + 1 < gains.length ? gains[i] + (gains[i + 1] - gains[i]) * (at - i) : gains[i] ?? 1;
}

/**
 * A second (or at least 0.4) with nothing but the room in it: the quietest steady stretch, clearly
 * below the voice. Digital silence says nothing about the noise. Null when there is no such place.
 */
export function findNoise(parts: Span[], read: (block: number) => ArrayLike<number> | undefined): Span | null {
  const all: number[] = [];
  const runs: { at: number; power: number[] }[] = [];
  for (const { start, end } of parts) {
    const run = { at: Math.ceil(start / STEP) * STEP, power: [] as number[] };
    for (let at = run.at; at + STEP <= end; at += STEP) run.power.push(read(Math.floor(at / BLOCK))?.[at % BLOCK / STEP] ?? 0);
    runs.push(run);
    for (const power of run.power) all.push(power);
  }
  if (!all.length) return null;
  all.sort((a, b) => a - b);
  const voice = all[Math.floor(all.length * 0.9)];
  for (const size of [10, 4]) {
    let best = voice / 10, found: Span | null = null;
    for (const { at, power } of runs) for (let i = 0; i + size <= power.length; i++) {
      let sum = 0, low = Infinity, high = 0;
      for (let k = i; k < i + size; k++) { sum += power[k]; low = Math.min(low, power[k]); high = Math.max(high, power[k]); }
      if (low < 1e-10 || high > low * 5 || sum / size >= best) continue;
      best = sum / size;
      found = { start: at + i * STEP, end: at + (i + size) * STEP };
    }
    if (found) return found;
  }
  return null;
}
