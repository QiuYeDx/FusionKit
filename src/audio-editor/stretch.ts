import { length } from "./timeline";
import type { Stretch } from "../media-editing/pace";

/** Every 20 ms the output passes, over as long, to another place in the source. */
const HOP = 960;
/** How far that place may be from where it should be, to go on in step with the wave (15 ms each way). */
const REACH = 720;
/** The search looks at averages of this many samples first. */
const COARSE = 6;
const RISE = Float32Array.from({ length: HOP }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / HOP));

/**
 * Plays stretches of sound faster or slower without changing their pitch (WSOLA). It takes the edited
 * timeline from its start in pieces of any size and gives back what is ready; how it is cut up makes no
 * difference. Each stretch comes out exactly as long as its `saved`, and begins and ends where its
 * source does, so that stretches meet without a step. Listening and saving both go through here.
 */
export class Stretcher {
  private index = 0;
  /** What is still needed of the source, interleaved, from the frame `base` of the timeline on. */
  private held = new Float32Array(0);
  private base = 0;
  private end = 0;
  /** In the stretch at hand: the next crossing, and where in its source the last one led to. */
  private step = 0;
  private place = 0;
  private given = 0;

  constructor(private readonly channels: number, private readonly list: readonly Stretch[]) {}

  /** `scale` is what a full sample of the input counts, such as 32768. */
  push(samples: ArrayLike<number>, scale = 1): Float32Array {
    const { channels } = this;
    const kept = (this.end - this.base) * channels;
    const next = new Float32Array(kept + samples.length);
    next.set(this.held.subarray(0, kept));
    for (let i = 0; i < samples.length; i++) next[kept + i] = samples[i] / scale;
    this.held = next;
    this.end += samples.length / channels;
    const ready: Float32Array[] = [];
    for (let piece = this.next(); piece; piece = this.next()) ready.push(piece);
    const result = new Float32Array(ready.reduce((sum, piece) => sum + piece.length, 0));
    let at = 0;
    for (const piece of ready) { result.set(piece, at); at += piece.length; }
    return result;
  }

  private next(): Float32Array | null {
    const { channels } = this;
    const stretch = this.list[this.index];
    if (!stretch) return null;
    const size = length(stretch), { start, saved } = stretch;
    const known = this.end - start;
    const close = (piece: Float32Array) => { this.index++; this.step = this.place = this.given = 0; this.drop(stretch.end); return piece; };
    if (size === saved) {
      const from = this.given, to = Math.min(size, known);
      if (to <= from) return null;
      const piece = this.copy(start + from, start + to);
      this.given = to;
      if (to === size) return close(piece);
      this.drop(start + to);
      return piece;
    }
    if (size < 4 * HOP || saved < 4 * HOP) {
      // Too short to have a pitch of its own.
      if (known < size) return null;
      const piece = new Float32Array(saved * channels);
      for (let i = 0; i < saved; i++) {
        const at = Math.min(size - 1, i * size / saved), a = Math.floor(at), b = Math.min(size - 1, a + 1);
        for (let c = 0; c < channels; c++) piece[i * channels + c] = this.sample(start + a, c) * (1 - at + a) + this.sample(start + b, c) * (at - a);
      }
      return close(piece);
    }
    if (!this.step) {
      if (known < HOP) return null;
      this.step = 1;
      return this.copy(start, start + HOP);
    }
    const last = Math.floor(saved / HOP) - 1;
    const old = this.place + HOP;
    if (this.step === last) {
      if (known < size) return null;
      const place = size - (saved - last * HOP);
      const rest = this.copy(start + place + HOP, start + size);
      const piece = new Float32Array(HOP * channels + rest.length);
      piece.set(this.cross(start + old, start + place));
      piece.set(rest, HOP * channels);
      return close(piece);
    }
    const wanted = Math.round(this.step * HOP * size / saved);
    const low = Math.max(0, Math.min(size - 2 * HOP, wanted - REACH)), high = Math.min(size - 2 * HOP, wanted + REACH);
    if (known < Math.min(size, Math.max(high, old) + 2 * HOP)) return null;
    const place = this.match(start + old, start + low, start + high, start + Math.max(low, Math.min(high, wanted))) - start;
    const piece = this.cross(start + old, start + place);
    this.place = place;
    this.step++;
    this.drop(start + Math.max(0, Math.min(place + HOP, Math.round(this.step * HOP * size / saved) - REACH, size - 2 * HOP)));
    return piece;
  }

  private sample(frame: number, channel: number) { return this.held[(frame - this.base) * this.channels + channel]; }
  private copy(from: number, to: number) { return this.held.slice((from - this.base) * this.channels, (to - this.base) * this.channels); }
  private drop(before: number) {
    const from = Math.min(before, this.end);
    if (from <= this.base) return;
    this.held = this.held.subarray((from - this.base) * this.channels);
    this.base = from;
  }
  private cross(old: number, place: number) {
    const { channels, held, base } = this;
    const piece = new Float32Array(HOP * channels);
    const a = (old - base) * channels, b = (place - base) * channels;
    for (let i = 0; i < HOP; i++) for (let c = 0; c < channels; c++) {
      const k = i * channels + c;
      piece[k] = held[a + k] * (1 - RISE[i]) + held[b + k] * RISE[i];
    }
    return piece;
  }
  /** Both sides together, from a frame on. */
  private mono(from: number, frames: number) {
    const { channels, held, base } = this;
    const result = new Float32Array(frames);
    for (let i = 0, k = (from - base) * channels; i < frames; i++) for (let c = 0; c < channels; c++) result[i] += held[k++];
    return result;
  }
  /** Where between `low` and `high` the sound goes on most like it would from `old`; `wanted` if nothing says otherwise. */
  private match(old: number, low: number, high: number, wanted: number) {
    if (high <= low) return low;
    const target = this.mono(old, HOP), field = this.mono(low, high - low + HOP);
    const thin = (data: Float32Array) => {
      const result = new Float32Array(Math.floor(data.length / COARSE));
      for (let i = 0; i < result.length; i++) for (let j = 0; j < COARSE; j++) result[i] += data[i * COARSE + j];
      return result;
    };
    const search = (target: Float32Array, field: Float32Array, from: number, to: number, start: number) => {
      let best = start, highest = -Infinity;
      const score = (at: number) => {
        let product = 0, power = 1e-9;
        for (let i = 0; i < target.length; i++) { const value = field[at + i]; product += target[i] * value; power += value * value; }
        return product / Math.sqrt(power);
      };
      highest = score(start) + 1e-7;
      for (let at = from; at <= to; at++) { const value = score(at); if (value > highest) { highest = value; best = at; } }
      return best;
    };
    const small = thin(target), wide = thin(field), most = wide.length - small.length;
    const near = search(small, wide, 0, most, Math.min(most, Math.round((wanted - low) / COARSE))) * COARSE;
    const from = Math.max(0, near - COARSE), to = Math.min(high - low, near + COARSE);
    return low + search(target, field, from, to, Math.min(to, near));
  }
}
