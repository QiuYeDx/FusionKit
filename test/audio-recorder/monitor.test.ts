import { describe, expect, it } from 'vitest';
import { recordingTime, SignalWatch, accumulateCheck } from '../../src/audio-recorder/monitor';
import { RECORDER_LIMITS, type LevelEvent } from '../../src/audio-recorder/contract';

const choice = { format: 'wav', bitrateKbps: 192, channels: 2 } as const;
const budget = { temporary: 2 ** 30, destination: 2 ** 30, shared: false };
const mix = { system: 50, input: 50, keepTracks: true };
describe('recording estimates', () => {
  it('includes spools, publishing copies and both retained originals on the correct volumes', () => {
    const available = budget.temporary - RECORDER_LIMITS.stopDiskBytes;
    const pcm = 48000 * 4;
    expect(recordingTime(budget, choice).seconds).toBe(Math.floor(available / (pcm * 2)));
    expect(recordingTime({ ...budget, shared: true }, { ...choice, mix }).seconds).toBe(Math.floor(available / (pcm * 7)));
    expect(recordingTime(budget, { ...choice, channels: 1 }).seconds).toBe(Math.floor(available / pcm));
    expect(recordingTime(null, choice).seconds).toBeNull();
    expect(recordingTime({ ...budget, destination: 100 }, choice).seconds).toBe(0);
    expect(recordingTime(budget, { ...choice, partMinutes: 15, maxDurationMin: 30 })).toEqual({ seconds: 1800, perFile: 900 });
  });
  it('keeps both peak measurements and distinguishes signal loss, gain zero and clipping', () => {
    const watch = new SignalWatch();
    const block = (ms: number): LevelEvent => ({ recordedMs: ms, peak: [1, 1], silentMs: 0,
      dual: { system: 0.5, input: 0, missing: 2, clipped: true } });
    expect(watch.update(block(0), mix)).toEqual([]);
    expect(watch.update(block(2500), mix).map(a => a.kind)).toEqual(['missing', 'clipped']);
    watch.reset();
    expect(watch.update(block(20000), mix)).toEqual([]);
    expect(watch.update(block(40000), { ...mix, input: 0 }).map(a => a.kind)).toEqual(['clipped']);
    const previous = accumulateCheck(null, block(0).dual!);
    expect(accumulateCheck(previous, { system: 0, input: 0.75, clipped: false, missing: 0 }))
      .toEqual({ system: 0.5, input: 0.75, clipped: true, missing: 2 });
  });
});
