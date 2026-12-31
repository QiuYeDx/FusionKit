import type { PcmBlock } from '../audio-recorder/pcm';

/** What the speech service gets: 16 kHz, one channel, 16 bit, in pieces of 100 ms (design §4). */
export const SPEECH_RATE = 16_000;
export const FRAME_MS = 100;
export const FRAME_SAMPLES = SPEECH_RATE * FRAME_MS / 1000;

/** The low pass reaches this many output samples to each side. */
const LOBES = 16;
const CUTOFF = 0.45;
const PHASES = 128;

/** Windowed-sinc weights for every fraction of an input sample. */
function kernels(ratio: number): { half: number; table: Float32Array[] } {
  const half = Math.ceil(LOBES * Math.max(1, ratio));
  const scale = 2 * CUTOFF / Math.max(1, ratio);
  const table = Array.from({ length: PHASES }, (_, phase) => {
    const weights = new Float32Array(2 * half);
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
      const distance = i - half + 1 - phase / PHASES;
      const angle = Math.PI * scale * distance;
      const window = Math.abs(distance) >= half ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * distance / half) + 0.08 * Math.cos(2 * Math.PI * distance / half);
      weights[i] = (angle === 0 ? 1 : Math.sin(angle) / angle) * window;
      sum += weights[i];
    }
    for (let i = 0; i < weights.length; i++) weights[i] /= sum;
    return weights;
  });
  return { half, table };
}

/** Resamples one channel without a seam between the blocks. */
export class Resampler {
  readonly #ratio: number;
  readonly #half: number;
  readonly #table: Float32Array[];
  #tail: Float32Array;
  /** Where the next output sample lies in `#tail`. */
  #position: number;

  constructor(readonly rate: number) {
    this.#ratio = rate / SPEECH_RATE;
    const { half, table } = kernels(this.#ratio);
    this.#half = half;
    this.#table = table;
    this.#tail = new Float32Array(half);
    this.#position = half;
  }

  push(samples: Float32Array): Float32Array {
    const input = new Float32Array(this.#tail.length + samples.length);
    input.set(this.#tail);
    input.set(samples, this.#tail.length);
    const out = new Float32Array(Math.ceil(samples.length / this.#ratio) + 2);
    let made = 0, position = this.#position;
    for (;; position += this.#ratio) {
      let whole = Math.floor(position), phase = Math.round((position - whole) * PHASES);
      if (phase === PHASES) { phase = 0; whole++; }
      const first = whole - this.#half + 1;
      if (first + 2 * this.#half > input.length) break;
      const weights = this.#table[phase];
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += input[first + i] * weights[i];
      out[made++] = sum;
    }
    const keep = Math.max(0, Math.floor(position) - this.#half);
    this.#tail = input.slice(keep);
    this.#position = position - keep;
    return out.subarray(0, made);
  }
}

/** One frame of 100 ms, with the loudest sample of what it was made from. */
export interface SpeechFrame { data: Buffer; peak: number }

export class SpeechPcm {
  #resampler: Resampler | null = null;
  #frame = new Int16Array(FRAME_SAMPLES);
  #filled = 0;
  #peak = 0;
  /** How much of the left channel alone is used, 0 to 1. */
  #left = 0;

  push({ samples, sampleRate, channels }: Pick<PcmBlock, 'samples' | 'sampleRate' | 'channels'>): SpeechFrame[] {
    if (this.#resampler?.rate !== sampleRate) this.#resampler = new Resampler(sampleRate);
    const { mono, peak } = this.#mix(samples, channels);
    const frames: SpeechFrame[] = [];
    this.#peak = Math.max(this.#peak, peak);
    for (const value of this.#resampler.push(mono)) {
      const clean = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
      this.#frame[this.#filled++] = Math.round(clean < 0 ? clean * 0x8000 : clean * 0x7fff);
      if (this.#filled < FRAME_SAMPLES) continue;
      const data = Buffer.allocUnsafe(FRAME_SAMPLES * 2);
      for (let i = 0; i < FRAME_SAMPLES; i++) data.writeInt16LE(this.#frame[i], i * 2);
      frames.push({ data, peak: this.#peak });
      this.#filled = 0;
      this.#peak = peak;
    }
    return frames;
  }

  /** The middle of the channels; where they cancel each other out, the left one, faded in. */
  #mix(samples: Float32Array, channels: number): { mono: Float32Array; peak: number } {
    const count = Math.floor(samples.length / channels), mono = new Float32Array(count);
    let peak = 0, middle = 0, side = 0;
    for (let i = 0; i < count; i++) {
      let sum = 0;
      for (let channel = 0; channel < channels; channel++) { const value = samples[i * channels + channel]; sum += value; peak = Math.max(peak, Math.abs(value)); side += value * value; }
      mono[i] = sum / channels;
      middle += mono[i] * mono[i];
    }
    const goal = channels > 1 && side > 0 && middle < 0.02 * side / channels ? 1 : 0;
    if (goal || this.#left) {
      const from = this.#left;
      for (let i = 0; i < count; i++) { const share = from + (goal - from) * (i + 1) / count; mono[i] = mono[i] * (1 - share) + samples[i * channels] * share; }
      this.#left = goal;
    }
    return { mono, peak: Number.isFinite(peak) ? Math.min(1, peak) : 0 };
  }
}

/** A difference below this is jitter of the delivery, not a hole. */
export const GAP_MS = 250;

/** Map captured audio to session time. Numbered worklet blocks keep their audio clock across delayed IPC batches. */
export class SessionTime {
  #next: number | null = null;
  /** Time never runs backwards, also not over a pause. */
  #floor = 0;
  #source?: { sequence: number; at: number };
  readonly #captured: number[] = [];

  /** Each worklet block spans exactly one frame. The resampler holds its tail
   * for the next block, so assign timestamps before filtering, not on send. */
  acceptBlock(sequence: number, arrived: number): boolean {
    if (!Number.isSafeInteger(sequence) || sequence < 0) return false;
    const previous = this.#source;
    if (previous && sequence <= previous.sequence) return false;
    const at = previous ? previous.at + (sequence - previous.sequence) * FRAME_MS : Math.max(this.#floor, arrived - FRAME_MS);
    if (at > Number.MAX_SAFE_INTEGER) return false;
    this.#source = { sequence, at };
    this.#captured.push(at);
    return true;
  }

  /** `arrived`: session time at which the frame was complete. Returns when it began, and what is missing before it. */
  place(arrived: number): { at: number; missing: number } {
    const began = Math.max(this.#floor, arrived - FRAME_MS);
    const expected = this.#next;
    // A source without block numbers has only the arrival clock.
    const captured = this.#captured.shift();
    const at = captured === undefined ? (expected === null || began - expected > GAP_MS ? began : expected)
      : Math.max(this.#floor, captured);
    this.#next = this.#floor = at + FRAME_MS;
    return { at, missing: expected === null ? 0 : at - expected };
  }
  /** After a pause the hole is wanted. */
  restart() {
    this.#next = null;
    this.#source = undefined;
    this.#captured.length = 0;
  }
}

/** Where the sound of one recognition task lies in the session. The service counts from the first frame it got. */
export class TaskTimes {
  readonly #spans: { task: number; session: number }[] = [];
  #sent = 0;
  get sentMs() { return this.#sent; }
  add(sessionMs: number) {
    const last = this.#spans.at(-1);
    if (!last || Math.abs(last.session + this.#sent - last.task - sessionMs) > 1) this.#spans.push({ task: this.#sent, session: sessionMs });
    this.#sent += FRAME_MS;
  }
  toSession(taskMs: number | null | undefined, end = false): number | null {
    if (typeof taskMs !== 'number' || !Number.isFinite(taskMs) || taskMs < 0 || !this.#spans.length) return null;
    let span = this.#spans[0];
    // A sentence that ends exactly at a hole ends before it.
    for (const candidate of this.#spans) if (end ? candidate.task < taskMs : candidate.task <= taskMs) span = candidate;
    return Math.round(span.session + taskMs - span.task);
  }
}
