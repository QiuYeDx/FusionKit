import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { compareTranscripts, parseRanges, parseSrt, probeTiming, readPcm16Wav, renderComparison, renderProbe } from './asmr-recall';

const env = process.env;
const output = path.resolve(env.FUSIONKIT_ASMR_OUT || 'test-results/asmr-recall');
const save = async (name: string, content: string) => {
  await mkdir(output, { recursive: true }); await writeFile(path.join(output, name), content); console.log(content); console.log(`Saved: ${path.join(output, name)}`);
};
const ranges = async () => env.FUSIONKIT_ASMR_RANGES ? parseRanges(await readFile(env.FUSIONKIT_ASMR_RANGES, 'utf8')) : [];

it('reports new, lost and still missing lines between two transcripts', () => {
  const srt = (cues: [string, string, string][]) => cues.map(([start, end, text], index) => `${index + 1}\r\n${start} --> ${end}\r\n${text}`).join('\r\n\r\n');
  const before = parseSrt(`﻿${srt([['00:00:01,000', '00:00:03,000', 'おはよう'], ['00:00:20,000', '00:00:22,000', 'またね']])}`);
  const after = parseSrt(srt([['00:00:01,000', '00:00:03,000', 'おはよう'], ['00:00:10,000', '00:00:12,000', '耳かきするね']]));
  const result = compareTranscripts(before, after, parseRanges('# 已知漏掉\n0:10 - 0:12 耳かき\n00:15.5 - 00:17'));
  expect(result.added.map(cue => cue.text)).toEqual(['耳かきするね']);
  expect(result.lost.map(cue => cue.text)).toEqual(['またね']);
  expect(result.missing.map(range => [range.startMs, range.coveredMs])).toEqual([[10_000, 2_000], [15_500, 0]]);
  expect(renderComparison(result)).toContain('00:00:15.500 – 00:00:17.000：覆盖 0% （仍没有字幕）');
  expect(() => parseRanges('12:00')).toThrow(/Invalid range/);
});

it('reads the audio and shows what each range passed on to recognition', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fusionkit-asmr-recall-'));
  try {
    const frames = 12 * 16_000, wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + frames * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16_000, 24); wav.writeUInt32LE(32_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
    for (let i = 4 * 16_000; i < 6 * 16_000; i++) wav.writeInt16LE(100, 44 + i * 2);
    const file = path.join(root, 'sample.wav'); await writeFile(file, wav);
    // Hears the quiet stretch only once it is amplified.
    const result = await probeTiming({ samples: await readPcm16Wav(file), ranges: parseRanges('4 - 6\n8 - 9'),
      infer: async pcm => Float32Array.from({ length: Math.ceil(pcm.length / 320) }, (_, frame) => pcm[frame * 320 + 160]! > 0.03 ? 0.9 : 0.05) });
    expect(result.ranges[0]!.original).toBeCloseTo(0.05); expect(result.ranges[0]!.amplified).toBeCloseTo(0.9);
    expect(result.ranges[0]!.intervals.map(interval => interval.evidence)).toEqual(['possible']);
    expect(result.ranges[1]!.intervals).toEqual([]);
    expect(renderProbe(result)).toContain('| 00:00:08.000 – 00:00:09.000 | 0.050 | 0.050 | 无 |');
    wav.writeUInt32LE(44_100, 24); await writeFile(file, wav);
    await expect(readPcm16Wav(file)).rejects.toThrow(/16 kHz/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps the first and last window scores on their own timeline even after read-ahead', async () => {
  let calls = 0;
  const result = await probeTiming({ samples: new Int16Array(33 * 16000), ranges: parseRanges('1 - 2\n31 - 32'),
    infer: async pcm => {
      const score = ++calls === 1 ? 0.8 : 0.6;
      await new Promise<void>(resolve => setImmediate(resolve));
      return new Float32Array(Math.ceil(pcm.length / 320)).fill(score);
    } });
  expect(result.ranges[0]!.original).toBeCloseTo(0.8);
  expect(result.ranges[1]!.original).toBeCloseTo(0.6);
  expect(result.ranges.every(range => range.amplified === undefined)).toBe(true);
});

// Explicit real-media runs; see docs/features/studio-japanese-asmr/real-media-test.md.
it.runIf(env.FUSIONKIT_ASMR_BEFORE && env.FUSIONKIT_ASMR_AFTER)('compares the two exported SRT files', async () => {
  const [before, after] = await Promise.all([env.FUSIONKIT_ASMR_BEFORE!, env.FUSIONKIT_ASMR_AFTER!].map(async file => parseSrt(await readFile(file, 'utf8'))));
  expect(before!.length && after!.length, 'Both files must be SRT with at least one subtitle.').toBeTruthy();
  await save('compare.md', renderComparison(compareTranscripts(before!, after!, await ranges())));
});

it.runIf(env.FUSIONKIT_ASMR_WAV && env.FUSIONKIT_ASMR_MODEL)('probes the timing stage with the installed model', async () => {
  const { createJapaneseAsmrOnnxVad } = await import('../../electron/main/subtitle-studio/transcription/native/japanese-asmr-onnx-vad');
  const vad = await createJapaneseAsmrOnnxVad(env.FUSIONKIT_ASMR_MODEL!);
  try { await save('probe.md', renderProbe(await probeTiming({ samples: await readPcm16Wav(env.FUSIONKIT_ASMR_WAV!), ranges: await ranges(), infer: vad.run }))); }
  finally { await vad.release(); }
}, 60 * 60_000);
