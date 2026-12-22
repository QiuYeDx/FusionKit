import { setImmediate } from 'node:timers/promises';
import { RATE } from '../../../src/audio-editor/timeline';
import type { Edit } from '../../../src/audio-editor/timeline';

/**
 * Takes a steady background (a fan, hum, hiss) out of 16-bit PCM, given a sample of it. A Wiener filter
 * on overlapping spectra: each frequency is lowered as far as it holds nothing but the noise. ffmpeg's
 * own `afftdn` took 1.5 dB off the same recordings; this takes what is asked for and is the same on
 * every system. Both channels share the filter, so the stereo image stays where it is.
 */
const SIZE = 2048, HOP = SIZE / 4, HALF = SIZE / 2;
/** How much before and after a stretch is needed for its edges to come out as in the whole recording. */
export const LEAD = RATE, TAIL = SIZE;
const REDUCTION = { light: 8, medium: 14, strong: 24 } as const;
export type Strength = NonNullable<Edit['denoise']>['strength'];

const cosine = Float64Array.from({ length: HALF }, (_, i) => Math.cos(2 * Math.PI * i / SIZE));
const sine = Float64Array.from({ length: HALF }, (_, i) => Math.sin(2 * Math.PI * i / SIZE));
const order = Uint16Array.from({ length: SIZE }, (_, i) => {
  let result = 0;
  for (let bit = 1, to = SIZE >> 1; bit < SIZE; bit <<= 1, to >>= 1) if (i & bit) result |= to;
  return result;
});
/** The square root of a Hann window, once before and once after: together they add up to 2 at this overlap. */
const taper = Float64Array.from({ length: SIZE }, (_, i) => Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE)));

function transform(re: Float64Array, im: Float64Array) {
  for (let i = 0; i < SIZE; i++) {
    const j = order[i];
    if (j <= i) continue;
    const a = re[i], b = im[i];
    re[i] = re[j]; im[i] = im[j]; re[j] = a; im[j] = b;
  }
  for (let size = 2; size <= SIZE; size <<= 1) {
    const half = size >> 1, stride = SIZE / size;
    for (let from = 0; from < SIZE; from += size) for (let k = 0, w = 0; k < half; k++, w += stride) {
      const a = from + k, b = a + half;
      const x = re[b] * cosine[w] + im[b] * sine[w], y = im[b] * cosine[w] - re[b] * sine[w];
      re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
    }
  }
}

/** Left as the real part and right as the imaginary: one transform does both. */
function load(pcm: Int16Array, channels: number, at: number, re: Float64Array, im: Float64Array) {
  const frames = pcm.length / channels;
  for (let i = 0; i < SIZE; i++) {
    const frame = at + i;
    const inside = frame >= 0 && frame < frames;
    re[i] = inside ? pcm[frame * channels] * taper[i] : 0;
    im[i] = inside && channels === 2 ? pcm[frame * 2 + 1] * taper[i] : 0;
  }
  transform(re, im);
}
const powerAt = (re: Float64Array, im: Float64Array, k: number) => {
  const mirror = (SIZE - k) % SIZE;
  return (re[k] ** 2 + im[k] ** 2 + re[mirror] ** 2 + im[mirror] ** 2) / 2;
};

/** The mean spectrum of the noise, a little wider with the frequency, keeping the peaks of a hum. */
export function noiseProfile(pcm: Int16Array, channels: number): Float64Array {
  const sum = new Float64Array(HALF + 1), re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  let count = 0;
  for (let at = 0; at + SIZE <= pcm.length / channels; at += HOP, count++) {
    load(pcm, channels, at, re, im);
    for (let k = 0; k <= HALF; k++) sum[k] += powerAt(re, im, k);
  }
  if (!count) throw new Error('The noise sample is too short');
  return sum.map((own, k) => {
    const reach = 1 + (k >> 6);
    let near = 0, bins = 0;
    for (let j = Math.max(0, k - reach); j <= Math.min(HALF, k + reach); j++, bins++) near += sum[j];
    return Math.max(own, near / bins) / count;
  });
}

/** Gives way to other work every few milliseconds: this runs in the main process. */
export async function denoise(pcm: Int16Array, channels: number, noise: Float64Array, strength: Strength, signal?: AbortSignal): Promise<Int16Array> {
  const frames = pcm.length / channels;
  const floor = 10 ** (-REDUCTION[strength] / 20);
  const sound = new Float32Array(pcm.length);
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  const before = new Float64Array(HALF + 1), gains = new Float64Array(HALF + 1).fill(floor);
  let slice = performance.now();
  for (let at = HOP - SIZE; at < frames; at += HOP) {
    if (performance.now() - slice > 6) {
      await setImmediate();
      signal?.throwIfAborted();
      slice = performance.now();
    }
    load(pcm, channels, at, re, im);
    for (let k = 0; k <= HALF; k++) {
      const power = powerAt(re, im, k), expected = noise[k] + 1e-9;
      // What was speech a moment ago counts for most: single bins cannot flicker into a "watery" sound.
      const likely = 0.94 * before[k] / expected + 0.06 * Math.max(0, power / expected - 1);
      const gain = likely / (1 + likely);
      before[k] = gain * gain * power;
      gains[k] = Math.max(floor, gain, gains[k] * 0.86);
    }
    for (let k = 0; k <= HALF; k++) {
      const gain = (gains[Math.max(0, k - 1)] + 2 * gains[k] + gains[Math.min(HALF, k + 1)]) / 4;
      re[k] *= gain; im[k] *= gain;
      if (k && k < HALF) { re[SIZE - k] *= gain; im[SIZE - k] *= gain; }
    }
    // Backwards: the same transform with the two parts exchanged.
    transform(im, re);
    for (let i = Math.max(0, -at); i < SIZE && at + i < frames; i++) {
      const to = (at + i) * channels, scale = taper[i] / (2 * SIZE);
      sound[to] += re[i] * scale;
      if (channels === 2) sound[to + 1] += im[i] * scale;
    }
  }
  const result = new Int16Array(pcm.length);
  for (let i = 0; i < result.length; i++) result[i] = Math.max(-32768, Math.min(32767, Math.round(sound[i])));
  return result;
}
