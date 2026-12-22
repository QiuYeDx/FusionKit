import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { denoise, noiseProfile } from '../../electron/main/audio-editor/denoise';
import { peaks, render, type Input } from '../../electron/main/audio-editor/render';
import { findNoise, integrated, levelCurve, STEP, timelinePower } from '../../src/audio-editor/loudness';
import { cut, initialEdit, RATE, setLevel, untreated, validEdit, type Edit } from '../../src/audio-editor/timeline';
import { wavHeader } from '../../electron/main/audio-recorder/wav';
import { BUNDLED_FFMPEG, MEDIA_TOOLS_HOST } from '../media-converter/helpers/media-ui';
import { createTestRun } from '../support/testRun';

const s = (start: number, end: number) => ({ start: start * RATE, end: end * RATE });
/** A repeatable hiss. */
function random(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 31 - 1; };
}
/** Bursts of a voice-like tone: 0-6 s loud, 10-16 s 14 dB lower, 20-26 s loud, a short crack at 12 s; hiss and hum throughout. */
function talk({ noise = 0, seconds = 30, channels = 1 } = {}) {
  const hiss = random(7);
  const pcm = new Int16Array(seconds * RATE * channels);
  for (let i = 0; i < seconds * RATE; i++) {
    const t = i / RATE;
    const on = (t < 6 ? 0.3 : t >= 10 && t < 16 ? 0.06 : t >= 20 && t < 26 ? 0.3 : 0) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t));
    let value = on * (Math.sin(2 * Math.PI * 220 * t) + 0.5 * Math.sin(2 * Math.PI * 660 * t) + 0.3 * Math.sin(2 * Math.PI * 1760 * t));
    if (t >= 12 && t < 12.002) value = 0.95;
    value += noise * (hiss() + Math.sin(2 * Math.PI * 50 * t));
    for (let c = 0; c < channels; c++) pcm[i * channels + c] = Math.round(Math.max(-1, Math.min(1, value * (c ? 0.5 : 1))) * 32767);
  }
  return pcm;
}
const level = (pcm: Int16Array, from: number, to: number) => {
  let sum = 0;
  for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) sum += (pcm[i] / 32768) ** 2;
  return 10 * Math.log10(sum / ((to - from) * RATE) + 1e-12);
};
const samples = (data: Buffer) => new Int16Array(Uint8Array.from(data).buffer);
/** Reads what ffmpeg would decode from memory. */
function inputOf(pcm: Int16Array, channels = 1): Input {
  const run = vi.fn(async (_tool: string, args: string[]) => {
    const at = args.indexOf('-ss');
    const seek = at < 0 ? 0 : Math.round(Number(args[at + 1]) * RATE);
    const [, from, to] = /start_sample=(\d+):end_sample=(\d+)/.exec(args[args.indexOf('-af') + 1])!.map(Number);
    return { status: 'closed', exitCode: 0, stdout: Buffer.from(pcm.slice((seek + from) * channels, (seek + to) * channels).buffer) };
  });
  return { runtime: { run }, signal: new AbortController().signal, cache: {}, path: 'a.wav', demuxer: 'wav',
    track: { channels, index: 0, frames: pcm.length / channels } } as unknown as Input;
}
async function measured(input: Input, edit: Edit) {
  const blocks = await Promise.all(Array.from({ length: Math.ceil(input.track.frames / (30 * RATE)) }, (_, i) => peaks(input, i)));
  const power = timelinePower(edit, block => blocks[block].power);
  return { power, read: (block: number) => blocks[block].power, curve: edit.leveling ? levelCurve(power, edit.leveling) : null };
}

describe('noise reduction', () => {
  it('lowers a steady background by what was asked and leaves the voice', async () => {
    const noisy = talk({ noise: 0.01 }), clean = talk();
    const profile = noiseProfile(noisy.slice(7 * RATE, 8 * RATE), 1);
    const before = level(noisy, 7, 9);
    for (const [strength, low, high] of [['light', 6, 9], ['medium', 11, 16], ['strong', 18, 27]] as const) {
      const result = await denoise(noisy, 1, profile, strength);
      expect(before - level(result, 7, 9)).toBeGreaterThan(low);
      expect(before - level(result, 7, 9)).toBeLessThan(high);
      expect(Math.abs(level(result, 1, 5) - level(clean, 1, 5))).toBeLessThan(0.3);
      expect(Math.abs(level(result, 11, 15) - level(clean, 11, 15))).toBeLessThan(1);
    }
  });
  it('keeps length, place and both channels, and stops when cancelled', async () => {
    const stereo = talk({ channels: 2, seconds: 4 });
    const same = await denoise(stereo, 2, new Float64Array(1025), 'medium');
    let worst = 0;
    for (let i = 0; i < stereo.length; i++) worst = Math.max(worst, Math.abs(same[i] - stereo[i]));
    expect(worst).toBeLessThanOrEqual(1);
    await expect(denoise(talk({ noise: 0.01 }), 1, new Float64Array(1025), 'medium', AbortSignal.abort())).rejects.toThrow();
    expect(() => noiseProfile(new Int16Array(100), 1)).toThrow();
  });
  it('finds a place with only the background, and none in digital silence or an even tone', async () => {
    const edit = initialEdit(30 * RATE);
    const find = async (pcm: Int16Array) => findNoise(edit.parts, (await measured(inputOf(pcm), edit)).read);
    const found = (await find(talk({ noise: 0.01 })))!;
    expect(found.end - found.start).toBe(RATE);
    expect([[6, 10], [16, 20], [26, 30]].some(([a, b]) => found.start >= a * RATE && found.end <= b * RATE)).toBe(true);
    expect(await find(talk())).toBeNull();
    expect(await find(Int16Array.from({ length: 30 * RATE }, (_, i) => 9000 * Math.sin(i / 20)))).toBeNull();
  });
  it('renders alike in any window and across blocks', async () => {
    const pcm = talk({ noise: 0.01, seconds: 40 });
    const edit = { ...initialEdit(40 * RATE), denoise: { strength: 'medium' as const, sample: s(7, 8) } };
    const whole = samples(await render(inputOf(pcm), edit, s(20, 40)));
    const part = samples(await render(inputOf(pcm), edit, s(29, 32)));
    expect(Buffer.from(part.buffer).equals(Buffer.from(whole.slice(9 * RATE, 12 * RATE).buffer))).toBe(true);
    // The second block begins with settled filters, not with a burst of noise.
    expect(Math.abs(level(whole, 10, 10.2) - level(whole, 12, 13))).toBeLessThan(2);
    expect(validEdit({ ...edit, denoise: { strength: 'medium', sample: s(7, 7.1) } }, 40 * RATE)).toBe(false);
    expect(validEdit({ ...edit, denoise: { strength: 'medium', sample: s(39.5, 40.5) } }, 40 * RATE)).toBe(false);
  });
});

it('treats only the microphone of a double recording, and measures both sides together', async () => {
  const run = await createTestRun(path.resolve('test-results/audio-editor'), 'sides-');
  const noisy = talk({ noise: 0.01, channels: 2 });
  const data = Buffer.from(noisy.buffer);
  const file = path.join(run, 'side.wav');
  await writeFile(file, Buffer.concat([wavHeader({ sampleRate: RATE, channels: 2 }, data.length), data]));
  const input = { stems: { system: file, input: file }, stemFrames: { system: 30 * RATE, input: 30 * RATE }, cache: {}, signal: new AbortController().signal,
    track: { channels: 2, index: 0, frames: 30 * RATE } } as unknown as Input;
  const edit: Edit = { ...initialEdit(30 * RATE, { system: 100, input: 100 }), denoise: { strength: 'strong', sample: s(7, 8) } };
  const only = (role: 'system' | 'input') => ({ ...edit, stems: { ...edit.stems!, [role === 'input' ? 'system' : 'input']: { ...edit.stems!.system, muted: true } } });
  const window = s(17, 19);
  expect((await render(input, only('system'), window)).equals(data.subarray(17 * RATE * 4, 19 * RATE * 4))).toBe(true);
  const left = (pcm: Buffer) => samples(pcm).filter((_, i) => i % 2 === 0);
  expect(level(left(data.subarray(17 * RATE * 4, 19 * RATE * 4)), 0, 2) - level(left(await render(input, only('input'), window)), 0, 2)).toBeGreaterThan(18);
  const [system, mic] = [await peaks(input, 0, 'system'), await peaks(input, 0, 'input', edit.denoise)];
  expect(mic.peaks[1700]).toBeLessThan(system.peaks[1700] / 3);
  const power = timelinePower(edit, () => system.power);
  expect(power[20]).toBeCloseTo(system.power[20] * 2, 8);
});

describe('even volume', () => {
  const leveling = { target: -16, even: 100 };
  it('reaches the target, brings voices together and holds back peaks and pauses', async () => {
    const pcm = talk({ noise: 0.002 });
    const edit = { ...initialEdit(30 * RATE), leveling };
    const input = inputOf(pcm);
    const { curve } = await measured(input, edit);
    const result = samples(await render({ ...input, curve: curve!.gains }, edit, s(0, 30)));
    const again = await measured(inputOf(result), untreated(edit));
    expect(Math.abs(integrated(again.power) + 16)).toBeLessThan(0.6);
    expect(curve!.after).toBeCloseTo(-16, 5);
    expect(level(pcm, 2, 5) - level(pcm, 13, 15)).toBeGreaterThan(13);
    expect(level(result, 2, 5) - level(result, 13, 15)).toBeLessThan(5);
    let peak = 0;
    for (const value of result) peak = Math.max(peak, Math.abs(value));
    expect(peak).toBeLessThanOrEqual(29205);
    // The pause between two loud stretches is not lifted above what they get.
    expect(level(result, 27, 29) - level(pcm, 27, 29)).toBeLessThan(level(result, 21, 25) - level(pcm, 21, 25) + 1);
  });
  it('limits alike in any window', async () => {
    const pcm = talk();
    const edit = { ...initialEdit(30 * RATE), leveling: { target: -9, even: 100 } };
    const input = inputOf(pcm);
    const ready = { ...input, curve: (await measured(input, edit)).curve!.gains };
    const whole = await render(ready, edit, s(0, 30));
    for (const [a, b] of [[11.99, 12.01], [12.001, 13], [2.0005, 2.3], [0, 1]]) {
      const window = { start: Math.round(a * RATE), end: Math.round(b * RATE) };
      expect((await render(ready, edit, window)).equals(whole.subarray(window.start * 2, window.end * 2))).toBe(true);
    }
    await expect(render(input, edit, s(0, 1))).rejects.toThrow();
  });
  it('follows cuts, leaves a volume the user chose and copes with silence', async () => {
    const input = inputOf(talk());
    const edit = { ...initialEdit(30 * RATE), leveling };
    const lower = { ...setLevel({ ...edit, selection: s(1, 2) }, 50)! };
    expect((await measured(input, lower)).curve!.gains).toEqual((await measured(input, edit)).curve!.gains);
    const shorter = cut({ ...edit, selection: s(0, 9) }, 'delete')!;
    expect((await measured(input, shorter)).power).toHaveLength(210);
    const nothing = levelCurve(new Float64Array(50), leveling);
    expect(nothing.before).toBe(-Infinity);
    expect(Array.from(nothing.gains).every(gain => gain === 1)).toBe(true);
    // One step longer than a multiple still belongs to the last block.
    expect((await peaks(inputOf(talk({ seconds: 31 })), 1)).power).toHaveLength(RATE / STEP);
  });
  it.runIf(MEDIA_TOOLS_HOST)('measures what ffmpeg measures', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-editor'), 'loudness-');
    for (const channels of [1, 2]) {
      const pcm = talk({ noise: 0.003, channels });
      const file = path.join(run, channels + '.wav');
      const data = Buffer.from(pcm.buffer);
      await writeFile(file, Buffer.concat([wavHeader({ sampleRate: RATE, channels }, data.length), data]));
      const report = spawnSync(BUNDLED_FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128', '-f', 'null', '-'], { windowsHide: true }).stderr.toString();
      const theirs = Number(/Summary:[\s\S]*?I:\s+(-[\d.]+) LUFS/.exec(report)![1]);
      const ours = integrated((await measured(inputOf(pcm, channels), initialEdit(30 * RATE))).power);
      expect(Math.abs(ours - theirs)).toBeLessThan(0.2);
    }
  });
});
