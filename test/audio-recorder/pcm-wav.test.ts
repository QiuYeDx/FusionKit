import { describe, expect, it } from 'vitest';
import { convertBlock, measureBlock, Timeline } from '../../electron/main/audio-recorder/pcm';
import { dataBytesToMs, floatToPcm16, parseWavHeader, repairedDataBytes, wavHeader, WAV_HEADER_BYTES } from '../../electron/main/audio-recorder/wav';

describe('wav', () => {
  it('writes a header that parses back', () => {
    const header = wavHeader({ sampleRate: 48_000, channels: 2 }, 192_000);
    expect(header.length).toBe(WAV_HEADER_BYTES);
    expect(parseWavHeader(header)).toEqual({ sampleRate: 48_000, channels: 2, dataBytesInHeader: 192_000 });
    expect(header.readUInt32LE(4)).toBe(36 + 192_000);
    expect(header.readUInt32LE(28)).toBe(48_000 * 4);
  });

  it('refuses sizes and formats a WAV cannot hold', () => {
    expect(() => wavHeader({ sampleRate: 48_000, channels: 2 }, 0xffff_ffff)).toThrow(RangeError);
    expect(() => wavHeader({ sampleRate: 100, channels: 2 }, 0)).toThrow(RangeError);
    expect(() => wavHeader({ sampleRate: 48_000, channels: 0 }, 0)).toThrow(RangeError);
  });

  it('does not parse what it did not write', () => {
    expect(parseWavHeader(Buffer.alloc(10))).toBeNull();
    const other = wavHeader({ sampleRate: 48_000, channels: 2 }, 0);
    other.write('JUNK', 0, 'ascii');
    expect(parseWavHeader(other)).toBeNull();
  });

  it('repairs the data size from the file length, in whole sample frames', () => {
    const format = { sampleRate: 48_000, channels: 2 };
    expect(repairedDataBytes(format, WAV_HEADER_BYTES)).toBe(0);
    expect(repairedDataBytes(format, WAV_HEADER_BYTES + 4 * 100)).toBe(400);
    expect(repairedDataBytes(format, WAV_HEADER_BYTES + 4 * 100 + 3)).toBe(400);
    expect(repairedDataBytes(format, 10)).toBe(0);
  });

  it('reports the duration of its data', () => {
    expect(dataBytesToMs({ sampleRate: 48_000, channels: 2 }, 48_000 * 4 * 2)).toBe(2_000);
  });

  it('converts float to 16-bit with clamping and NaN safety', () => {
    const pcm = floatToPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5, Number.NaN]));
    const values = Array.from({ length: 7 }, (_, i) => pcm.readInt16LE(i * 2));
    expect(values).toEqual([0, 32767, -32768, 32767, -32768, 16384, 0]);
  });
});

describe('measureBlock', () => {
  it('reports each channel and keeps mono symmetric', () => {
    expect(measureBlock(new Float32Array([0.5, -0.25, 0.1, 0.75]), 2).peak).toEqual([0.5, 0.75]);
    const mono = measureBlock(new Float32Array([0.2, -0.6]), 1).peak;
    expect(mono[0]).toBeCloseTo(0.6, 5);
    expect(mono[1]).toBe(mono[0]);
    expect(measureBlock(new Float32Array([Number.NaN, 3]), 1).peak[0]).toBe(1);
  });
});

describe('convertBlock', () => {
  it('leaves a matching block alone', () => {
    const samples = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    expect(convertBlock({ samples, sampleRate: 48_000, channels: 2 }, { sampleRate: 48_000, channels: 2 })).toBe(samples);
  });

  it('copies mono to stereo and averages stereo to mono', () => {
    expect(Array.from(convertBlock({ samples: new Float32Array([0.5, 1]), sampleRate: 48_000, channels: 1 }, { sampleRate: 48_000, channels: 2 }))).toEqual([0.5, 0.5, 1, 1]);
    expect(Array.from(convertBlock({ samples: new Float32Array([0.5, 1, 0, 1]), sampleRate: 48_000, channels: 2 }, { sampleRate: 48_000, channels: 1 }))).toEqual([0.75, 0.5]);
  });

  it('resamples to the session rate and keeps the duration', () => {
    const frames = 4_410;
    const samples = new Float32Array(frames * 2).fill(0.25);
    const out = convertBlock({ samples, sampleRate: 44_100, channels: 2 }, { sampleRate: 48_000, channels: 2 });
    expect(out.length / 2).toBe(4_800);
    expect(out.every(value => Math.abs(value - 0.25) < 1e-6)).toBe(true);
  });
});

describe('Timeline', () => {
  const rate = 48_000;
  const block = rate / 10; // 100 ms

  it('adds nothing while blocks arrive on time', () => {
    const timeline = new Timeline(rate);
    let pads = 0;
    for (let i = 1; i <= 50; i++) pads += timeline.accept(block, i * 100);
    expect(pads).toBe(0);
    expect(timeline.frames).toBe(50 * block);
  });

  it('pads a silent gap so the file keeps the wall-clock length', () => {
    const timeline = new Timeline(rate);
    timeline.accept(block, 100);
    timeline.accept(block, 200);
    // Nothing arrives for 3 seconds, then a block.
    const pad = timeline.accept(block, 3_300);
    expect(pad).toBe(3_000 * 48);
    expect(timeline.frames).toBe(33 * block);
  });

  it('ignores jitter below the threshold', () => {
    const timeline = new Timeline(rate, 250);
    timeline.accept(block, 100);
    expect(timeline.accept(block, 400)).toBe(0); // 100 ms late
  });

  it('removes paused time instead of adding silence', () => {
    const timeline = new Timeline(rate);
    timeline.accept(block, 100);
    timeline.pause(150);
    timeline.resume(5_150);
    expect(timeline.accept(block, 5_250)).toBe(0);
    expect(timeline.frames).toBe(2 * block);
  });

  it('pads a quiet tail when the recording stops', () => {
    const timeline = new Timeline(rate);
    timeline.accept(block, 100);
    expect(timeline.tail(2_100)).toBe(2_000 * 48);
    expect(timeline.tail(2_100)).toBe(0);
  });

  it('reports drift when the source runs ahead of the clock', () => {
    const timeline = new Timeline(rate);
    timeline.accept(block, 100);
    timeline.accept(block, 150); // two blocks in 150 ms of wall clock
    expect(timeline.driftMs).toBeGreaterThan(40);
  });
});
