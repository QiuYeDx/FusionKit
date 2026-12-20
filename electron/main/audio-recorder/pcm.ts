/**
 * Block-level PCM helpers of the recorder: measuring a block for the meter, converting a block to
 * the session's format when the source changed it (a device switch can change the sample rate or
 * channel count), and the timeline that keeps the file as long as the wall clock (design §5.4).
 */

export interface PcmBlock {
  /** A paired block uses the same frame clock for both stereo streams. */
  input?: Float32Array;
  missing?: number;
  sequence?: number;
  /** Interleaved float32. */
  samples: Float32Array;
  sampleRate: number;
  channels: number;
}

export interface BlockLevel {
  /** Per output channel, 0..1; a mono block reports the same value twice. */
  peak: [number, number];
}

export function measureBlock(samples: Float32Array, channels: number): BlockLevel {
  const peaks = [0, 0];
  for (let i = 0; i < samples.length; i++) {
    const value = Math.abs(samples[i]);
    const channel = channels > 1 ? Math.min(i % channels, 1) : 0;
    if (value > peaks[channel]) peaks[channel] = value;
  }
  const clamp = (value: number) => (Number.isFinite(value) ? Math.min(1, value) : 0);
  return channels > 1 ? { peak: [clamp(peaks[0]), clamp(peaks[1])] } : { peak: [clamp(peaks[0]), clamp(peaks[0])] };
}

/** Anything below this is "silence" for the "nothing audible" hint (about -60 dBFS). */
export const AUDIBLE_PEAK = 0.001;

/** Changes the channel count: mono is copied to both sides, more than two is folded by the first two, stereo to mono is averaged. */
function remixChannels(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples;
  const frames = Math.floor(samples.length / from);
  const out = new Float32Array(frames * to);
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < to; channel++) {
      if (to === 1) {
        let sum = 0;
        for (let source = 0; source < from; source++) sum += samples[frame * from + source];
        out[frame] = sum / from;
      } else {
        out[frame * to + channel] = samples[frame * from + (channel < from ? channel : from - 1)];
      }
    }
  }
  return out;
}

/** Linear resampling of interleaved samples. Good enough for a rare source change; it is not a mastering resampler. */
function resampleLinear(samples: Float32Array, channels: number, from: number, to: number): Float32Array {
  if (from === to) return samples;
  const inFrames = Math.floor(samples.length / channels);
  const outFrames = Math.floor((inFrames * to) / from);
  const out = new Float32Array(outFrames * channels);
  const ratio = from / to;
  for (let frame = 0; frame < outFrames; frame++) {
    const position = frame * ratio;
    const index = Math.floor(position);
    const next = Math.min(index + 1, inFrames - 1);
    const fraction = position - index;
    for (let channel = 0; channel < channels; channel++) {
      const a = samples[index * channels + channel];
      const b = samples[next * channels + channel];
      out[frame * channels + channel] = a + (b - a) * fraction;
    }
  }
  return out;
}

export function convertBlock(block: PcmBlock, target: { sampleRate: number; channels: number }): Float32Array {
  const remixed = remixChannels(block.samples, block.channels, target.channels);
  return resampleLinear(remixed, target.channels, block.sampleRate, target.sampleRate);
}

/**
 * The time the file should have reached. Frames are the truth of the recording's length; the wall
 * clock only tells how many silent frames are missing when the source stays quiet without
 * delivering anything (design §5.4). Pausing removes time instead of adding silence.
 */
export class Timeline {
  readonly #sampleRate: number;
  readonly #thresholdMs: number;
  #origin: number | null = null;
  #pausedTotalMs = 0;
  #pausedAt: number | null = null;
  #frames = 0;
  #driftMs = 0;

  constructor(sampleRate: number, thresholdMs = 250) {
    this.#sampleRate = sampleRate;
    this.#thresholdMs = thresholdMs;
  }

  get frames(): number { return this.#frames; }
  /** How far the file is ahead of the wall clock (positive) or behind it (negative) at the last block, in ms. */
  get driftMs(): number { return this.#driftMs; }

  /** Start the clock before the first block unless the user asked to wait for sound. */
  start(now: number) { this.#origin ??= now; }
  elapsedFrames(now: number): number { return Math.max(this.#frames, this.#expectedFrames(now)); }

  pause(now: number) { if (this.#pausedAt === null) this.#pausedAt = now; }
  resume(now: number) {
    if (this.#pausedAt === null) return;
    // A pause before the first block is before the recording's time begins.
    if (this.#origin !== null) this.#pausedTotalMs += now - this.#pausedAt;
    this.#pausedAt = null;
  }

  #expectedFrames(now: number): number {
    if (this.#origin === null) return 0;
    const live = (this.#pausedAt ?? now) - this.#origin - this.#pausedTotalMs;
    return Math.max(0, Math.round((live * this.#sampleRate) / 1000));
  }

  wallFrames(now: number): number { return this.#expectedFrames(now); }

  /**
   * Accounts for a block of `frames` that has just arrived at `now` and returns how many silent
   * frames to write before it. The first block fixes the origin (its own length before `now`).
   */
  accept(frames: number, now: number, sequenced = false): number {
    if (this.#origin === null) this.#origin = now - (frames * 1000) / this.#sampleRate;
    const expected = this.#expectedFrames(now);
    const missing = expected - (this.#frames + frames);
    this.#driftMs = ((this.#frames + frames - expected) * 1000) / this.#sampleRate;
    const pad = !sequenced && (missing * 1000) / this.#sampleRate > this.#thresholdMs ? missing : 0;
    this.#frames += pad + frames;
    return pad;
  }

  /** The silent frames still missing at the end of the recording (a source that never delivered in a quiet tail). */
  tail(now: number): number {
    const missing = this.#expectedFrames(now) - this.#frames;
    const pad = missing > 0 && (missing * 1000) / this.#sampleRate > this.#thresholdMs ? missing : 0;
    this.#frames += pad;
    return pad;
  }
}
