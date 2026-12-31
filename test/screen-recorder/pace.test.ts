import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

interface Reader { add(data: ArrayBuffer): void; milliseconds(): number | null; started(): boolean }
interface Pace {
  wrote(recorded: number, picture: number): void; update(recorded: number, picture: number): void;
  interval(): number; slowedTo(): number | null; rest(recorded: number, picture: number, most: number, started: boolean): number;
}
interface Arrival { frame(): void; reset(now: number): void; tick(now: number): void; rate(): number | null; slow(): boolean }
interface Silence { update(peak: number, now: number): boolean }
const host = { module: { exports: {} as { createFragmentReader(): Reader; createPace(fps: number): Pace; createArrival(fps: number): Arrival; createSilence(): Silence } }, DataView };
vm.runInNewContext(readFileSync(path.resolve('public/screen-recorder-pace.js'), 'utf8'), host);
const { createFragmentReader, createPace, createArrival, createSilence } = host.module.exports;

const u32 = (...values: number[]) => { const bytes = Buffer.alloc(values.length * 4); values.forEach((value, i) => bytes.writeUInt32BE(value, i * 4)); return bytes; };
const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]); };
const data = (...boxes: Buffer[]) => new Uint8Array(Buffer.concat(boxes)).buffer as ArrayBuffer;
const trak = (id: number, scale: number, handler: string) => box('trak', box('tkhd', u32(0, 0, 0, id)), box('mdia', box('mdhd', u32(0, 0, 0, scale)), box('hdlr', u32(0, 0), Buffer.from(handler, 'latin1'))));
const head = box('moov', trak(1, 48000, 'soun'), trak(2, 1000, 'vide'));
/** Frames of `each` in a track, from `start` on. */
const part = (id: number, start: number, frames: number, each: number, own = true) => box('moof', box('traf',
  box('tfhd', own ? u32(0, id) : u32(8, id, each)), box('tfdt', u32(0, start)),
  box('trun', own ? u32(0x101, frames, 0, ...Array(frames).fill(each)) : u32(1, frames, 0))));

describe('length of the picture in a growing file', () => {
  it('follows the picture and not the sound', () => {
    const reader = createFragmentReader();
    expect([reader.milliseconds(), reader.started()]).toEqual([0, false]);
    reader.add(data(box('ftyp', u32(1)), head));
    expect([reader.milliseconds(), reader.started()]).toEqual([0, true]);
    reader.add(data(part(1, 0, 10, 48000), box('mdat', u32(1, 2))));
    expect(reader.milliseconds()).toBe(0);
    reader.add(data(part(2, 0, 4, 500), box('mdat', u32(1))));
    expect(reader.milliseconds()).toBe(2000);
    reader.add(data(part(2, 2000, 2, 250, false)));
    expect(reader.milliseconds()).toBe(2500);
  });
  it('gives up on what it cannot read, for good', () => {
    const reader = createFragmentReader();
    reader.add(data(u32(0x1a45dfa3, 0x9f428681)));
    expect(reader.milliseconds()).toBeNull();
    reader.add(data(head, part(2, 0, 4, 500)));
    expect(reader.milliseconds()).toBeNull();
  });
});

describe('pace of the frames', () => {
  /** A recording in steps of 100 ms; the picture comes out in groups of two seconds, `speed` as fast as it is shown. */
  function run(pace: Pace, from: number, to: number, picture: (now: number) => number) { for (let now = from; now <= to; now += 100) pace.update(now, picture(now)); }
  const healthy = (now: number) => Math.max(0, Math.floor(now / 2000) * 2000 - (now < 4000 ? 2000 : 0));

  it('passes every frame while the encoder keeps up', () => {
    const pace = createPace(60);
    run(pace, 0, 60_000, healthy);
    expect([pace.interval(), pace.slowedTo()]).toEqual([0, null]);
  });
  it('halves step by step while it is behind, and lets hardly any pass when it is far behind', () => {
    const pace = createPace(60);
    run(pace, 0, 5200, () => 0);
    expect(pace.slowedTo()).toBeNull();
    run(pace, 5300, 5300, () => 0);
    expect(pace.slowedTo()).toBe(30);
    run(pace, 5400, 8900, () => 0);
    expect(pace.slowedTo()).toBe(8);
    run(pace, 9000, 12_000, () => 0);
    expect([pace.interval(), pace.slowedTo()]).toEqual([1000, 1]);
  });
  it('comes back when there is room, and waits longer after each try that failed', () => {
    const pace = createPace(30);
    const trouble = (at: number) => pace.update(at, at - 4000);
    const calmUntilRaised = (from: number) => { let now = from; while (pace.slowedTo() !== null) { now += 100; pace.update(now, now - 100); if (now > from + 200_000) throw new Error('never'); } return now - from; };
    trouble(10_000);
    expect(pace.slowedTo()).toBe(15);
    expect(calmUntilRaised(10_000)).toBe(10_000);
    trouble(21_000);
    expect(calmUntilRaised(21_000)).toBe(20_000);
  });
  it('waits at the end only for as long as frames are left', () => {
    const good = createPace(30);
    good.wrote(4080, 4000); good.wrote(6080, 6000);
    good.update(7500, 6000);
    expect(good.rest(7500, 6000, 10_000, true)).toBe(100);
    const slow = createPace(30);
    slow.wrote(4000, 2000); slow.wrote(8000, 4000);
    slow.update(8100, 4000);
    expect(slow.rest(8100, 4000, 10_000, true)).toBe(9200);
    expect(slow.rest(30_000, 4000, 10_000, true)).toBe(10_000);
    expect(createPace(30).rest(1500, 0, 10_000, false)).toBe(700);
    expect(createPace(30).rest(3500, 0, 10_000, false)).toBe(10_000);
    expect(createPace(30).rest(3000, 0, 10_000, true)).toBe(100);
  });
});

describe('how often the picture changes', () => {
  /** Seconds with so many new pictures each. */
  const play = (arrival: Arrival, from: number, seconds: number[]) => { let now = from; for (const frames of seconds) { for (let i = 0; i < frames; i++) arrival.frame(); now += 1000; arrival.tick(now); } return now; };
  const slow = (asked: number, seconds: number[]) => { const arrival = createArrival(asked); arrival.reset(0); play(arrival, 0, seconds); return arrival.slow(); };
  it('gives the number of the last two seconds, never more than was asked for', () => {
    const arrival = createArrival(60);
    arrival.reset(0);
    arrival.tick(500);
    expect(arrival.rate()).toBeNull();
    const now = play(arrival, 0, [61, 62]);
    expect(arrival.rate()).toBe(60);
    play(arrival, now, [20, 30]);
    expect(arrival.rate()).toBe(25);
    arrival.reset(9000);
    expect(arrival.rate()).toBeNull();
  });
  it('calls it slow only when it moves all the time and too seldom', () => {
    expect(slow(60, [25, 27, 24, 26, 25])).toBe(true);
    expect(slow(60, [25, 27, 24, 26])).toBe(false);
    expect(slow(60, [58, 60, 59, 57, 60])).toBe(false);
    // Typing and moving the mouse now and then, a still screen, one hiccup, and a film of 24 frames in a recording of 30.
    expect(slow(60, [12, 0, 45, 8, 20])).toBe(false);
    expect(slow(60, [0, 0, 0, 0, 0])).toBe(false);
    expect(slow(60, [60, 60, 30, 60, 60])).toBe(false);
    expect(slow(30, [24, 24, 24, 24, 24])).toBe(false);
  });
});

describe('a system sound that is silent', () => {
  it('is opened again less and less often, and eagerly again after a sound', () => {
    const silence = createSilence(), tries: number[] = [];
    for (let now = 0; now <= 200_000; now += 100) if (silence.update(0, now)) tries.push(now);
    expect(tries).toEqual([10_000, 30_000, 70_000, 130_000, 190_000]);
    silence.update(0.2, 200_100);
    expect(silence.update(0, 200_200)).toBe(false);
    expect(silence.update(0, 210_200)).toBe(true);
  });
  it('does not count the quietest sound', () => {
    const silence = createSilence();
    for (let now = 0; now < 100_000; now += 100) expect(silence.update(1e-5, now)).toBe(false);
  });
});
