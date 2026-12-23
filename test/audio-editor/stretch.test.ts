import { describe, expect, it } from 'vitest';
import { Stretcher } from '../../src/audio-editor/stretch';
import { RATE, type Span } from '../../src/audio-editor/timeline';
import { heardAt, savedAt, stretches, type Tempo } from '../../src/media-editing/pace';

const run = (sound: Float32Array, channels: number, parts: Span[], tempo: Tempo, size = 5 * RATE) => {
  const list = stretches(parts, tempo);
  const stretcher = new Stretcher(channels, list);
  const pieces: Float32Array[] = [];
  for (let at = 0; at < sound.length; at += size * channels) pieces.push(stretcher.push(sound.subarray(at, at + size * channels)));
  const out = new Float32Array(pieces.reduce((n, p) => n + p.length, 0));
  pieces.reduce((at, p) => { out.set(p, at); return at + p.length; }, 0);
  return { out, list };
};
const whole = (seconds: number) => [{ start: 0, end: seconds * RATE }];
/** Upward crossings of zero in a second. */
const pitch = (data: Float32Array) => { let n = 0; for (let i = 1; i < data.length; i++) if (data[i - 1] <= 0 && data[i] > 0) n++; return n / data.length * RATE; };
const level = (data: Float32Array) => Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length);
const steepest = (data: Float32Array) => { let most = 0; for (let i = 1; i < data.length; i++) most = Math.max(most, Math.abs(data[i] - data[i - 1])); return most; };
const speeds = [50, 75, 125, 150, 200, 300, 400];

describe('changing the speed of sound', () => {
  it.each(speeds)('keeps the pitch and the level of a voice-like tone at %i%%', speed => {
    // 130 Hz with overtones, as a low voice has.
    const sound = Float32Array.from({ length: 6 * RATE }, (_, i) => [1, 0.6, 0.4, 0.2].reduce((sum, gain, n) => sum + 0.3 * gain * Math.sin(2 * Math.PI * 130 * (n + 1) * i / RATE), 0));
    const { out } = run(sound, 1, whole(6), { speed, paces: [] });
    expect(out.length).toBe(Math.round(6 * RATE * 100 / speed));
    expect(Math.abs(pitch(out) - 130)).toBeLessThan(2);
    for (let at = 0; at + 4800 <= out.length; at += 4800) expect(level(out.subarray(at, at + 4800)) / level(sound.subarray(0, 4800 * 10))).toBeGreaterThan(0.9);
    expect(steepest(out)).toBeLessThan(steepest(sound) * 1.1);
  });

  it('puts every sound where the new speed says', () => {
    const sound = new Float32Array(20 * RATE);
    for (let beat = 1; beat < 20; beat++) for (let i = 0; i < 2400; i++) sound[beat * RATE + i] = 0.8 * Math.sin(2 * Math.PI * 600 * i / RATE) * Math.exp(-i / 700);
    for (const speed of speeds.filter(speed => speed <= 200)) {
      const { out } = run(sound, 1, whole(20), { speed, paces: [] });
      for (let beat = 1; beat < 20; beat++) {
        const at = beat * RATE * 100 / speed;
        const near = out.findIndex((x, i) => i > at - RATE / 5 && Math.abs(x) > 0.2);
        expect(Math.abs(near - at) / RATE, `${speed}% beat ${beat}`).toBeLessThan(0.04);
      }
    }
  });

  it('gives the same sound however it arrives, in both channels', () => {
    let seed = 7;
    const sound = Float32Array.from({ length: 2 * 9 * RATE }, (_, i) => (i % 2 ? 0.5 : 1) * (Math.sin(i / 90 + Math.sin(i / 30000) * 9) * 0.4 + ((seed = seed * 16807 % 2147483647) / 2147483647 - 0.5) * 0.05));
    const parts = [{ start: 0, end: 3 * RATE }, { start: 4 * RATE, end: 10 * RATE }];
    const tempo = { speed: 125, paces: [{ start: 2 * RATE, end: 5 * RATE, speed: 50 }, { start: 6 * RATE, end: 7 * RATE, speed: 100 }, { start: 8 * RATE, end: 8 * RATE + 900, speed: 400 }] };
    const { out, list } = run(sound, 2, parts, tempo);
    expect(out.length).toBe(2 * list.reduce((n, s) => n + s.saved, 0));
    expect(out.every(Number.isFinite)).toBe(true);
    for (const size of [777, 4800, 100000]) expect(run(sound, 2, parts, tempo, size).out).toEqual(out);
    // What keeps its speed is not touched at all.
    const plain = list.find(s => s.speed === 100)!;
    expect(out.slice(plain.at * 2, (plain.at + plain.saved) * 2)).toEqual(sound.slice(plain.start * 2, plain.end * 2));
    for (const at of [0, 12345, 3 * RATE, 5 * RATE, 9 * RATE - 1]) expect(Math.abs(heardAt(list, savedAt(list, at)) - at)).toBeLessThanOrEqual(4);
  });

  it('meets the next stretch without a step', () => {
    const sound = Float32Array.from({ length: 8 * RATE }, (_, i) => 0.7 * Math.sin(2 * Math.PI * 220 * i / RATE));
    const { out } = run(sound, 1, whole(8), { speed: 100, paces: [{ start: 2 * RATE + 311, end: 4 * RATE + 97, speed: 150 }, { start: 5 * RATE, end: 6 * RATE + 5, speed: 50 }] });
    expect(steepest(out)).toBeLessThan(steepest(sound) * 1.15);
  });

  it('is quick enough for long recordings', () => {
    const sound = Float32Array.from({ length: 2 * 60 * RATE }, (_, i) => Math.sin(i / 70) * 0.5);
    const before = performance.now();
    run(sound, 2, whole(60), { speed: 150, paces: [] });
    const spent = performance.now() - before;
    console.log('a minute of stereo at 1.5x:', Math.round(spent), 'ms');
    expect(spent).toBeLessThan(3000);
  });
});
