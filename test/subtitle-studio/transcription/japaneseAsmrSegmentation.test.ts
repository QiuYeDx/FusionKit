import { describe, expect, it, vi } from 'vitest';
import { createAsmrTimingReader, planJapaneseAsmrDecoding, scanJapaneseAsmrTiming, type JapaneseAsmrFrameTrack } from '../../../electron/main/subtitle-studio/transcription/native/japanese-asmr-segmentation';
import { containsJapaneseWords, japaneseAsmrReadingsAgree, judgeJapaneseAsmrReading } from '../../../electron/main/subtitle-studio/transcription/native/japanese-asmr-recovery';

const samples = (ms: number) => 16 * ms;
type Span = readonly [fromMs: number, toMs: number];
const inside = (position: number, [from, to]: Span) => position >= samples(from) && position < samples(to);

/** A track of steady speech at -20 dB, with `pauses` that are silent to both the model and the level meter. */
function speechTrack(totalMs: number, pauses: readonly Span[] = [], probability = 0.9): JapaneseAsmrFrameTrack {
  const frames = Math.ceil(samples(totalMs) / 320);
  const paused = (frame: number) => pauses.some(pause => inside(frame * 320, pause));
  return { probability: Uint8Array.from({ length: frames }, (_, frame) => paused(frame) ? 10 : probability * 255),
    levelDb: Int8Array.from({ length: frames }, (_, frame) => paused(frame) ? -70 : -20) };
}

/** Runs the scan with audio of a given amplitude and a model that scores each frame from what it hears. */
async function scan(totalMs: number, amplitude: (position: number) => number, score: (amplitude: number, position: number) => number) {
  const read = vi.fn(async (start: number, end: number) => {
    return Float32Array.from({ length: end - start }, (_, i) => amplitude(start + i));
  });
  const infer = vi.fn(async (pcm: Float32Array, windowStart: number) => Float32Array.from({ length: Math.ceil(pcm.length / 320) },
    (_, frame) => score(pcm[Math.min(pcm.length - 1, frame * 320 + 160)]!, windowStart + frame * 320)));
  const progress = vi.fn();
  const plan = await scanJapaneseAsmrTiming({ totalFrames: samples(totalMs), read, infer, progress, signal: new AbortController().signal });
  return { plan, infer, progress };
}

describe('Japanese ASMR segmentation', () => {
  it('reads only fresh PCM, preserves exact signed samples, and reuses just two buffers', async () => {
    const input = Int16Array.from({ length: samples(81_000) + 17 }, (_, index) => (index * 127) % 65536 - 32768);
    const read = vi.fn(async (start: number, end: number) => input.subarray(start, end));
    const window = createAsmrTimingReader(read);
    const buffers = new Set<ArrayBufferLike>();
    for (const ms of [0, 25_000, 50_000, 75_000]) {
      const start = samples(ms), end = Math.min(input.length, start + samples(30_000));
      const pcm = await window(start, end);
      buffers.add(pcm.buffer);
      expect(pcm.length).toBe(end - start);
      expect(pcm.every((value, i) => value === input[start + i]! / 32768)).toBe(true);
    }
    expect(buffers.size).toBe(2);
    expect(read.mock.calls).toEqual([[0, 480_000], [480_000, 880_000], [880_000, 1_280_000], [1_280_000, input.length]]);
    await window(0, 480_000);
    await window(800_000, 1_280_000);
    expect(read.mock.calls.slice(-2)).toEqual([[0, 480_000], [800_000, 1_280_000]]);
    await expect(createAsmrTimingReader(async () => new Int16Array(1))(0, 320)).rejects.toMatchObject({ code: 'media_decode_failed' });
  });

  it('overlaps only the next read with inference and never issues concurrent model calls', async () => {
    const order: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let active = false;
    const result = await scanJapaneseAsmrTiming({ totalFrames: samples(56_000), signal: new AbortController().signal, progress: vi.fn(),
      read: async (start, end) => {
        order.push('read-' + start);
        if (start === 400_000) { expect(active).toBe(true); release(); }
        return new Float32Array(end - start);
      },
      infer: async pcm => {
        expect(active).toBe(false);
        active = true; order.push('infer');
        if (order.length === 2) await blocked;
        else await new Promise<void>(resolve => setImmediate(resolve));
        active = false; order.push('done');
        return new Float32Array(Math.ceil(pcm.length / 320));
      } });
    expect(order).toEqual(['read-0', 'infer', 'read-400000', 'done', 'infer', 'read-800000', 'done', 'infer', 'done']);
    expect(result.intervals).toEqual([]);
  });

  it.each(['read', 'infer', 'cancel'] as const)('joins the sibling work before cleaning up a failed first pass (%s)', async cause => {
    const cancel = new AbortController();
    let reads = 0, readEnded = false, inferEnded = false;
    const scan = scanJapaneseAsmrTiming({ totalFrames: samples(35_000), signal: cancel.signal, progress: vi.fn(),
      read: async (start, end) => {
        if (++reads === 2) {
          if (cause === 'cancel') cancel.abort();
          if (cause !== 'read') await new Promise<void>(resolve => setImmediate(resolve));
          readEnded = true;
          if (cause === 'read') throw new Error('read failed');
        }
        return new Float32Array(end - start);
      },
      infer: async () => {
        if (cause !== 'infer') await new Promise<void>(resolve => setImmediate(resolve));
        inferEnded = true;
        if (cause === 'infer') throw new Error('inference failed');
        return new Float32Array(1500);
      } });
    await expect(scan).rejects.toBeDefined();
    expect([reads, readEnded, inferEnded]).toEqual([2, true, true]);
  });

  it('does not call the timing model after a cancelled PCM read', async () => {
    const controller = new AbortController();
    const infer = vi.fn(async () => new Float32Array(1));
    await expect(scanJapaneseAsmrTiming({ totalFrames: 320, signal: controller.signal, progress: vi.fn(),
      read: async () => { controller.abort(); return new Float32Array(320); }, infer })).rejects.toMatchObject({ name: 'AbortError' });
    expect(infer).not.toHaveBeenCalled();
  });

  it('can receive an asynchronous cancel in the silent second pass without more reads', async () => {
    const controller = new AbortController();
    // The virtual recording reuses one small buffer, with no audio files and no model process.
    const silence = new Float32Array(samples(30_000));
    let queued = false;
    let last = 0;
    const scan = scanJapaneseAsmrTiming({ totalFrames: samples(2 * 60 * 60 * 1000), signal: controller.signal,
      read: async (start, end) => silence.subarray(0, end - start),
      infer: async samples => new Float32Array(Math.ceil(samples.length / 320)),
      progress(fraction) {
        last = fraction;
        if (!queued && fraction > 0.6) { queued = true; setImmediate(() => controller.abort()); }
      } });
    await expect(scan).rejects.toMatchObject({ name: 'AbortError' });
    expect(last).toBeLessThan(1);
  });

  it('joins a speech interval across overlapped windows and trims the padded final frame', async () => {
    const totalFrames = samples(31_000) + 17;
    const read = vi.fn(async (start: number, end: number) => new Float32Array(end - start));
    const infer = async (pcm: Float32Array, windowStart: number) => Float32Array.from({ length: Math.ceil(pcm.length / 320) }, (_, frame) => {
      const position = windowStart + frame * 320;
      return position >= samples(27_000) ? 0.9 : 0;
    });
    const progress = vi.fn();
    const result = await scanJapaneseAsmrTiming({ totalFrames, read, infer, progress, signal: new AbortController().signal });
    // Digital silence elsewhere has nothing to amplify, so no window is read twice.
    expect(read.mock.calls).toEqual([[0, samples(30_000)], [samples(25_000), totalFrames]]);
    expect(result).toEqual({ unreliableCuts: [], intervals: [{ startFrame: samples(27_000), endFrame: totalFrames, evidence: 'detected',
      decodeStartFrame: samples(26_880), decodeEndFrame: totalFrames, retryStartFrame: samples(26_520), retryEndFrame: totalFrames }] });
    expect(progress.mock.lastCall).toEqual([1]);
  });

  it('takes overlap predictions from the window whose interior contains that frame', async () => {
    const totalFrames = samples(32_000);
    const read = async (start: number, end: number) => new Float32Array(end - start);
    const infer = async (pcm: Float32Array, windowStart: number) => Float32Array.from({ length: Math.ceil(pcm.length / 320) }, (_, frame) => {
      const position = windowStart + frame * 320;
      return windowStart === 0 && position >= samples(28_000) ? 0.99 : 0;
    });
    expect((await scanJapaneseAsmrTiming({ totalFrames, read, infer, progress: vi.fn(), signal: new AbortController().signal })).intervals).toEqual([]);
  });

  it('pads only within surrounding gaps', () => {
    const first = { startFrame: samples(2_000), endFrame: samples(9_000) };
    const second = { startFrame: samples(9_120), endFrame: samples(11_000) };
    const { intervals } = planJapaneseAsmrDecoding({ detected: [first, second], totalFrames: samples(12_000), track: speechTrack(12_000) });
    expect(intervals).toEqual([
      { ...first, evidence: 'detected', decodeStartFrame: samples(1_880), decodeEndFrame: samples(9_060), retryStartFrame: samples(1_520), retryEndFrame: samples(9_060) },
      { ...second, evidence: 'detected', decodeStartFrame: samples(9_060), decodeEndFrame: samples(11_120), retryStartFrame: samples(9_060), retryEndFrame: samples(11_480) },
    ]);
  });

  it('recognizes a detected line from the same audio whether or not something faint is next to it', () => {
    const line = { startFrame: samples(3_000), endFrame: samples(5_000) };
    const faint = { startFrame: samples(5_100), endFrame: samples(6_000) };
    const plan = (possible: (typeof faint)[]) => planJapaneseAsmrDecoding({ detected: [line], possible, totalFrames: samples(9_000), track: speechTrack(9_000) }).intervals[0]!;
    const { decodeStartFrame, decodeEndFrame } = plan([]);
    expect(plan([faint])).toMatchObject({ decodeStartFrame, decodeEndFrame });
    expect(plan([faint]).retryEndFrame).toBe(samples(5_050));
  });

  it('cuts long speech at its short pauses', () => {
    const speech = { startFrame: 0, endFrame: samples(23_000) };
    const pauses: Span[] = [[6_000, 6_160], [12_500, 12_660], [18_000, 18_160]];
    const { intervals, unreliableCuts } = planJapaneseAsmrDecoding({ detected: [speech], totalFrames: samples(23_000), track: speechTrack(23_000, pauses) });
    expect(unreliableCuts).toEqual([]);
    expect(intervals).toHaveLength(4);
    intervals.slice(1).forEach((interval, index) => {
      expect(interval.startFrame).toBe(intervals[index]!.endFrame);
      expect(inside(interval.startFrame, pauses[index]!)).toBe(true);
    });
  });

  it('keeps lines up to 20 seconds whole even with pauses, and covers longer speech completely', () => {
    const whole = { startFrame: 0, endFrame: samples(19_000) };
    expect(planJapaneseAsmrDecoding({ detected: [whole], totalFrames: samples(19_000), track: speechTrack(19_000, [[6_000, 6_160], [12_500, 12_660]]) }).intervals)
      .toMatchObject([{ ...whole, evidence: 'detected' }]);

    const endless = { startFrame: samples(1_000), endFrame: samples(181_000) };
    const { intervals, unreliableCuts } = planJapaneseAsmrDecoding({ detected: [endless], totalFrames: samples(182_000), track: speechTrack(182_000) });
    expect(unreliableCuts).toEqual([endless]);
    expect(new Set(intervals.map(interval => interval.evidence))).toEqual(new Set(['long_speech']));
    expect(intervals[0]!.startFrame).toBe(endless.startFrame);
    expect(intervals.at(-1)!.endFrame).toBe(endless.endFrame);
    intervals.forEach((interval, index) => {
      if (index) expect(interval.startFrame).toBe(intervals[index - 1]!.endFrame);
      expect(interval.endFrame - interval.startFrame).toBeGreaterThanOrEqual(samples(2_000));
      expect(interval.retryEndFrame - interval.retryStartFrame).toBeLessThanOrEqual(samples(20_000));
    });
  });

  it('finds speech the model only half believes', async () => {
    const { plan } = await scan(20_000, () => 0.1, (_, position) => inside(position, [3_000, 5_000]) ? 0.9 : inside(position, [10_000, 12_000]) ? 0.4 : 0.02);
    expect(plan.intervals.map(({ startFrame, endFrame, evidence }) => [startFrame / 16, endFrame / 16, evidence])).toEqual([
      [3_000, 5_000, 'detected'], [10_000, 12_000, 'possible']]);
  });

  it.each([100, 120, 260, 280])('keeps weak candidates on opposite sides of a %d ms detected word separate', async length => {
    const { plan } = await scan(3_000, () => 0.1, (_, position) => inside(position, [1_400, 1_400 + length]) ? 0.9 : 0.3);
    expect(plan.intervals.map(({ startFrame, endFrame, evidence }) => [startFrame / 16, endFrame / 16, evidence])).toEqual([
      [0, 1_300, 'possible'], [1_400, 1_400 + length, 'detected'], [1_500 + length, 3_000, 'possible'],
    ]);
    for (const [i, line] of plan.intervals.entries()) {
      if (i) expect(line.retryStartFrame).toBeGreaterThanOrEqual(plan.intervals[i - 1]!.retryEndFrame);
    }
  });

  it('still merges nearby weak detections within one gap', async () => {
    const { plan } = await scan(3_000, () => 0.1, (_, position) => inside(position, [1_400, 1_700]) ? 0.01 : 0.3);
    expect(plan.intervals).toMatchObject([{ startFrame: 0, endFrame: samples(3_000), evidence: 'possible' }]);
  });

  it('listens again to quiet gaps with more gain', async () => {
    // A whisper at about -54 dB between normal speech, which the model hears only once it is louder.
    const amplitude = (position: number) => inside(position, [2_000, 4_000]) ? 0.2 : inside(position, [10_000, 12_000]) ? 0.002 : 0;
    const { plan, infer, progress } = await scan(20_000, amplitude, level => level > 0.03 ? 0.9 : 0.01);
    expect(infer).toHaveBeenCalledTimes(2);
    const found = plan.intervals.at(-1)!;
    expect(plan.intervals.map(interval => interval.evidence)).toEqual(['detected', 'possible']);
    expect(Math.abs(found.startFrame - samples(10_000))).toBeLessThanOrEqual(320);
    expect(Math.abs(found.endFrame - samples(12_000))).toBeLessThanOrEqual(320);
    const steps = progress.mock.calls.map(([value]) => value as number);
    expect(steps).toEqual([...steps].sort((left, right) => left - right));
    expect(steps.at(-1)).toBe(1);
  });

  it('does not recognize the fading tail of a line again', async () => {
    const { plan } = await scan(12_000, () => 0.1, (_, position) => inside(position, [3_000, 5_000]) ? 0.9 : inside(position, [5_000, 5_300]) ? 0.3 : 0.02);
    expect(plan.intervals).toHaveLength(1);
  });
});

describe('Japanese ASMR recovered text', () => {
  const judge = (text: string, evidence: 'detected' | 'long_speech' | 'possible', averageLogProbability = -0.3, noSpeechProbability = 0.1, ms = 2_000) =>
    judgeJapaneseAsmrReading({ text, segments: [{ averageLogProbability, noSpeechProbability }] }, { evidence, startFrame: 0, endFrame: samples(ms) });

  it.each(['こっちにおいで。', '好き', '来て…', 'ねえ', 'はい。', 'だめっ', 'もっともっと', 'まって！', 'まだまだ', 'いいよぉ', 'おはよう', 'おやすみ', 'ありがとう', 'すごい',
    'やばい', 'かわいい', 'ちょっと', 'どうしたの？', 'なにこれ', 'やめて', 'そんな', 'みんな！', 'きもちいい？', 'いっちゃう', 'コメントありがとう', 'OK', 'んっ…ちゅっ、好きだよ', 'はぁ…きもちいいね'])(
    'takes %s as speech', text => expect(containsJapaneseWords(text)).toBe(true));

  it.each(['', '…♡', 'はぁ…はぁ…', 'ンッ、んー', 'あっ、あんっ', 'うん', 'ふふっ', 'あはははっ', 'えへへ', 'ちゅっ', 'ちゅぱっ、れろぉ…', 'じゅるるっ、じゅぽっ', 'んちゅぅ、ちゅるっ', 'れろれろれろ',
    'くちゅくちゅ', 'ぴちゃぴちゃ', 'カリカリ', 'かりかりごりごり', 'ゴソゴソ', 'ざーっ…ざーっ…', 'ドンッ', 'どくん、どくん', 'ガタガタッ', 'パチパチパチ', 'ぐちゅっ、ぬぷっ', 'ごくっ…ごくり',
    'ふにゃあ', 'ひゃうっ', 'きゃあっ', 'すぅー…はぁー…', '（ため息）', '(拍手)', '*キス音*', 'Ahh', 'zzz'])(
    'does not take %s as speech', text => expect(containsJapaneseWords(text)).toBe(false));

  it('accepts confident speech and never sound words, however confident', () => {
    for (const evidence of ['detected', 'long_speech', 'possible'] as const) {
      expect(judge('こっちにおいで。', evidence)).toBe('accepted');
      expect(judge('んっ、ちゅっ…はぁ', evidence, -0.05, 0)).toBe('no_speech');
    }
    expect(judge('こっちにおいで。', 'detected', -0.9, 0.9)).toBe('accepted');
  });

  it('reports doubtful speech', () => {
    expect(judge('こっちにおいで。', 'possible', -0.9)).toBe('uncertain');
    expect(judge('こっちにおいで。', 'possible', -0.3, 0.8)).toBe('uncertain');
    expect(judge('こっちにおいで。', 'detected', -1.2)).toBe('uncertain');
    expect(judge('ねえねえねえねえねえねえねえ', 'detected')).toBe('uncertain');
    expect(judge('今日はとてもいい天気なので散歩に行きましょう', 'possible', -0.3, 0.1, 400)).toBe('uncertain');
  });

  it('compares two readings by their sounds', () => {
    expect(japaneseAsmrReadingsAgree('ねえ、こっちにおいで。', 'ネエこっちおいで')).toBe(true);
    expect(japaneseAsmrReadingsAgree('耳かきするね', '耳かきするよ')).toBe(true);
    expect(japaneseAsmrReadingsAgree('ご視聴ありがとう', 'そうだったんだね')).toBe(false);
    expect(japaneseAsmrReadingsAgree('こっちにおいで', '')).toBe(false);
  });
});
