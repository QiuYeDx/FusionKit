import { describe, expect, it } from 'vitest';
import { SessionTime, SpeechPcm, TaskTimes, type SpeechFrame } from '../../electron/main/realtime-subtitles/pcm';

/** Interleaved stereo; `left` and `right` give the sample at a time in seconds. */
function stereo(seconds: number, rate: number, left: (t: number) => number, right = left) {
  const samples = new Float32Array(Math.round(seconds * rate) * 2);
  for (let i = 0; i < samples.length / 2; i++) { samples[2 * i] = left(i / rate); samples[2 * i + 1] = right(i / rate); }
  return samples;
}
function convert(samples: Float32Array, sampleRate: number, block: number) {
  const pcm = new SpeechPcm(), frames: SpeechFrame[] = [];
  for (let at = 0; at < samples.length; at += block * 2) frames.push(...pcm.push({ samples: samples.subarray(at, at + block * 2), sampleRate, channels: 2 }));
  const data = Buffer.concat(frames.map(frame => frame.data));
  return { frames, values: Array.from({ length: data.length / 2 }, (_, i) => data.readInt16LE(i * 2) / 32768) };
}
const sine = (frequency: number, gain = 0.5) => (t: number) => gain * Math.sin(2 * Math.PI * frequency * t);
/** How strong a frequency is, from the middle of the sound. */
function strength(values: number[], frequency: number) {
  const part = values.slice(1600, 1600 + 8000);
  let re = 0, im = 0;
  part.forEach((value, i) => { const angle = 2 * Math.PI * frequency * i / 16000; re += value * Math.cos(angle); im += value * Math.sin(angle); });
  return 2 * Math.hypot(re, im) / part.length;
}

describe('sound for the speech service', () => {
  it.each([[48000, 4800], [44100, 4410], [48000, 1237]])('keeps speech and length at %i Hz in blocks of %i', (rate, block) => {
    const { frames, values } = convert(stereo(1, rate, sine(1000)), rate, block);
    expect(frames.every(frame => frame.data.length === 3200)).toBe(true);
    expect(frames.length).toBeGreaterThanOrEqual(9);
    expect(strength(values, 1000)).toBeCloseTo(0.5, 2);
    // No seam between the blocks: next to nothing at other frequencies.
    expect(strength(values, 2300)).toBeLessThan(0.002);
  });
  it('removes what 16 kHz cannot hold instead of folding it back', () => {
    const { values } = convert(stereo(1, 48000, sine(11000)), 48000, 4800);
    expect(strength(values, 5000)).toBeLessThan(0.003);
  });
  it('does not drift over a long time', () => {
    const pcm = new SpeechPcm();
    let frames = 0;
    const block = new Float32Array(4410 * 2);
    for (let i = 0; i < 6000; i++) frames += pcm.push({ samples: block, sampleRate: 44100, channels: 2 }).length;
    expect(Math.abs(frames - 6000)).toBeLessThanOrEqual(1);
  });
  it('uses one side when the two cancel each other out, and clips what is too loud', () => {
    expect(strength(convert(stereo(1, 48000, sine(1000), t => -sine(1000)(t)), 48000, 4800).values, 1000)).toBeCloseTo(0.5, 1);
    expect(strength(convert(stereo(1, 48000, sine(1000), () => 0), 48000, 4800).values, 1000)).toBeCloseTo(0.25, 1);
    const loud = convert(stereo(0.5, 48000, () => 3), 48000, 4800);
    expect(Math.max(...loud.values)).toBeLessThanOrEqual(1);
    expect(loud.frames[0].peak).toBe(1);
    expect(convert(stereo(0.3, 48000, () => 0), 48000, 4800).frames[0].peak).toBe(0);
  });
});

describe('time', () => {
  it('stays steady over jitter and jumps over a hole', () => {
    const time = new SessionTime();
    expect([100, 230, 290, 410].map(at => time.place(at).at)).toEqual([0, 100, 200, 300]);
    expect(time.place(1500)).toEqual({ at: 1400, missing: 1000 });
    expect(time.place(1580)).toEqual({ at: 1500, missing: 0 });
    time.restart();
    expect(time.place(1590)).toEqual({ at: 1600, missing: 0 });
    time.restart();
    expect(time.place(9000)).toEqual({ at: 8900, missing: 0 });
  });
  it('counts gaps in captured blocks, ignoring batched IPC, duplicates and the filter tail', () => {
    const time = new SessionTime();
    expect(time.acceptBlock(0, 342)).toBe(true);
    expect(time.acceptBlock(1, 442)).toBe(true);
    expect(time.place(442)).toEqual({ at: 242, missing: 0 });
    // Receipt paused for > 500 ms. All intervening audio later arrived in order.
    for (let seq = 2; seq <= 6; seq++) {
      expect(time.acceptBlock(seq, 990)).toBe(true);
      expect(time.place(990)).toEqual({ at: 242 + (seq - 1) * 100, missing: 0 });
    }
    for (const duplicate of [6, 4, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
      expect(time.acceptBlock(duplicate, 990)).toBe(false);
    }
    expect(time.acceptBlock(8, 1142)).toBe(true);
    expect(time.place(1142)).toEqual({ at: 842, missing: 0 });
    expect(time.acceptBlock(9, 1242)).toBe(true);
    expect(time.place(1242)).toEqual({ at: 1042, missing: 100 });
    time.restart();
    expect(time.acceptBlock(0, 9400)).toBe(true);
    expect(time.place(9500)).toEqual({ at: 9300, missing: 0 });
  });
  it('maps the times of a task to the session across holes', () => {
    const times = new TaskTimes();
    for (const at of [5000, 5100, 5200, 9000, 9100]) times.add(at);
    expect(times.sentMs).toBe(500);
    expect(times.toSession(0)).toBe(5000);
    expect(times.toSession(250)).toBe(5250);
    expect(times.toSession(300)).toBe(9000);
    expect(times.toSession(300, true)).toBe(5300);
    expect(times.toSession(450)).toBe(9150);
    expect(times.toSession(null)).toBeNull();
    expect(times.toSession(Number.NaN)).toBeNull();
    expect(new TaskTimes().toSession(10)).toBeNull();
  });
});
