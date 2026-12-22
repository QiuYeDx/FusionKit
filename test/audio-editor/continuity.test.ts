import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { exportAudio, peaks, render, type Input } from '../../electron/main/audio-editor/render';
import { MediaRuntime } from '../../electron/main/media-converter/engine/runtime';
import { MediaProber } from '../../electron/main/media-converter/engine/probe';
import { initialEdit, RATE } from '../../src/audio-editor/timeline';
import { MEDIA_TOOLS_HOST, BUNDLED_FFMPEG, makeMedia, lavfi } from '../media-converter/helpers/media-ui';
import { createTestRun } from '../support/testRun';

describe.runIf(MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1')('continuous decode reference', () => {
  it.each([['mp3','libmp3lame',44100], ['m4a','aac',44100], ['wav','pcm_s16le',48000]] as const)(
    'preserves %s waveform across preview blocks, export blocks and fractional seams', async (ext, codec, sampleRate) => {
      const run = await createTestRun(path.resolve('test-results/audio-editor'), 'decode-');
      const file = await makeMedia(run, 'tone.' + ext, [...lavfi.tone({ sampleRate, seconds: 35, frequency: 913 }), '-c:a', codec]);
      const reference = execFileSync(BUNDLED_FFMPEG, ['-v','error','-i',file,'-ac','1','-ar','48000','-f','s16le','pipe:1'],
        { maxBuffer: 5 * 1024 ** 2, windowsHide: true });
      const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run,'work') });
      const prober = new MediaProber({ runtime });
      try {
        const result = await prober.probe(file);
        if (!result.ok) throw new Error('Missing source');
        const audio = result.info.audio[0];
        const frames = Math.round((audio.durationUs ?? result.info.durationUs!) * RATE / 1e6);
        const input: Input = { runtime, signal: new AbortController().signal, path: file, demuxer: result.info.container.demuxer,
          cache: {}, track: { channels: 1, index: audio.index, frames, codec, label: 'test', sampleRate } };
        const edit = initialEdit(frames);
        let maxError = 0, silence = 0;
        const check = (pcm: Buffer, start: number, count: number) => {
          expect(pcm.length).toBeGreaterThanOrEqual(count * 2);
          let quiet = 0;
          for (let i = 0; i < count; i++) {
            const sample = pcm.readInt16LE(i * 2);
            maxError = Math.max(maxError, Math.abs(sample - reference.readInt16LE((start + i) * 2)));
            quiet = Math.abs(sample) < 100 ? quiet + 1 : 0;
            silence = Math.max(silence, quiet);
          }
        };
        for (const start of [5 * RATE, 30 * RATE, 632274, 30 * RATE - 613]) {
          check(await render(input, edit, { start, end: start + RATE }), start, RATE);
          check(await render({ ...input, cache: undefined }, edit, { start, end: start + RATE }), start, RATE);
        }
        const seam = { ...edit, parts: [{ start: 0, end: 632274 }, { start: 1467211, end: frames }] };
        const joined = await render(input, seam, { start: 631274, end: 633274 });
        check(joined, 631274, 1000);
        check(joined.subarray(2000), 1467211, 1000);
        const [exported] = await exportAudio(input, edit, [{ start: 0, end: frames }], { format: 'wav', bitrate: 192 }, run, prober, async () => {}, () => {});
        const data = await readFile(exported);
        for (const second of [5, 30]) check(data.subarray(44 + second * 96000 - 9600), second * RATE - 4800, 9600);
        console.log(ext, { maxError, longestQuietFrames: silence });
        expect(maxError).toBeLessThanOrEqual(2);
        expect(silence).toBeLessThan(5);
      } finally { prober.dispose(); }
    }, 30000);
});

it('sums before master gain and fades, and virtually pads only the confirmed missing tail', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fk-stem-'));
  try {
    const stems = { system: path.join(dir, 'system.wav'), input: path.join(dir, 'input.wav') };
    const raw = Buffer.alloc(44 + RATE * 4);
    for (let off = 44; off < raw.length; off += 4) { raw.writeInt16LE(24000, off); raw.writeInt16LE(-24000, off + 2); }
    await writeFile(stems.system, raw);
    await writeFile(stems.input, raw.subarray(0, 44 + RATE * 2));
    const input = { stems, stemFrames: { system: RATE, input: RATE / 2 }, signal: new AbortController().signal,
      track: { channels: 2, frames: RATE } } as Input;
    const edit = { ...initialEdit(RATE, { system: 100, input: 100 }), gain: 50 };
    const range = { start: 0, end: RATE };
    const mix = await render(input, edit, range);
    expect([mix.readInt16LE(0), mix.readInt16LE(2), mix.readInt16LE(RATE * 2)]).toEqual([24000, -24000, 12000]);
    const faded = await render(input, { ...edit, fadeIn: RATE / 5, fadeOut: RATE / 5 }, range);
    expect([faded.readInt16LE(0), faded.readInt16LE(4800 * 4), faded.readInt16LE(faded.length - 2)]).toEqual([0, 12000, 0]);
    expect((await peaks(input, 0, 'input')).peaks.slice(50).every(v => v === 0)).toBe(true);
    edit.stems!.input.muted = true;
    expect((await render(input, { ...edit, gain: 100 }, range)).equals(raw.subarray(44))).toBe(true);
    edit.stems!.input.muted = false;
    for (let off = 44; off < raw.length; off += 2) raw.writeInt16LE(-raw.readInt16LE(off), off);
    await writeFile(stems.input, raw);
    input.stemFrames!.input = RATE;
    expect((await render(input, edit, range)).every(value => value === 0)).toBe(true);
    await writeFile(stems.input, raw.subarray(0, 48));
    await expect(render(input, edit, range)).rejects.toThrow('Short track read');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
