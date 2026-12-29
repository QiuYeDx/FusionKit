import { createLocalSubtitleError, LOCAL_SUBTITLE_LIMITS } from '../../../../../src/subtitle-studio/transcription/domain';
import type { JapaneseAsmrSpeechInterval } from '../../../../../src/subtitle-studio/transcription/japanese-asmr-contract';

const SAMPLES_PER_FRAME = 320;
const WINDOW = 480_000;
const OVERLAP = 80_000;
const STEP = WINDOW - OVERLAP;
const CUT = OVERLAP / 2;
const ms = (value: number) => value * 16;
const TARGET_SAMPLES = ms(8_000);
const MAX_DECODE_SAMPLES = ms(20_000);
const MERGE_GAP = ms(480);
const CONTEXT = ms(120);
const RETRY_CONTEXT = ms(480);

interface DetectionPolicy { readonly onset: number; readonly offset: number; readonly minSpeech: number }
const DETECTED: DetectionPolicy = { onset: 0.5, offset: 0.35, minSpeech: ms(100) };
/**
 * Applied only where the first pass found nothing. Sound effects pass it too, so every hit
 * still has to be recognized as actual words, twice, before it becomes a subtitle.
 */
const POSSIBLE: DetectionPolicy = { onset: 0.25, offset: 0.15, minSpeech: ms(300) };
const CLOSE_SILENCE = ms(180);
/** Kept clear of detected speech, so its fading tail is not recognized a second time. */
const GAP_GUARD = ms(100);
const MIN_GAP = ms(500);

/** Gain for the second look at a gap: quiet chunks are lifted towards a normal speaking level. */
const BOOST = { chunk: ms(5_000), ramp: ms(20), percentile: 0.95, silenceDb: -80, targetDb: -23, minGainDb: 6, maxGainDb: 30 };

/** Splitting of speech longer than a subtitle line. Lengths are samples, the rest describes a pause. */
const SPLIT = { minPiece: ms(2_000), forcedFrom: ms(4_000), forcedTo: ms(12_000), smoothingFrames: 5, pauseProbability: 0.35, pauseDropDb: 20 };

export interface JapaneseAsmrDecodeInterval extends JapaneseAsmrSpeechInterval {
  readonly decodeStartFrame: number;
  readonly decodeEndFrame: number;
  /** Wider audio for another attempt when the first one returns no text. */
  readonly retryStartFrame: number;
  readonly retryEndFrame: number;
  /**
   * `long_speech` is a piece of continuous speech too long for one request, `possible` was only
   * found by the relaxed second look. Text from either is checked before it becomes a subtitle.
   */
  readonly evidence: 'detected' | 'long_speech' | 'possible';
}

export interface JapaneseAsmrTimingPlan {
  readonly intervals: readonly JapaneseAsmrDecodeInterval[];
  /** Continuous speech that had to be cut without a trustworthy pause. It is recognized all the same. */
  readonly unreliableCuts: readonly JapaneseAsmrSpeechInterval[];
}

/** One value per 20 ms frame: speech probability in 1/255 steps and level in whole dBFS. */
export interface JapaneseAsmrFrameTrack { readonly probability: Uint8Array; readonly levelDb: Int8Array }

type Line = JapaneseAsmrSpeechInterval & Pick<JapaneseAsmrDecodeInterval, 'evidence'>;

/** One reader per normalized file. The caller holds at most the current window and its successor. */
export function createAsmrTimingReader(readPcm: (start: number, end: number) => Promise<Int16Array>) {
  let previous: { start: number; end: number; buffer: Float32Array } | undefined;
  let spare: Float32Array | undefined;
  return async (start: number, end: number) => {
    const length = end - start;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || length < 1 || length > WINDOW)
      throw new RangeError('Invalid timing window.');
    // Reuse only the shared edge of adjacent windows. A recovery pass can seek backwards
    // or skip quiet windows. In either case go back to the branded, unmodified PCM.
    const carry = previous && start === previous.start + STEP && previous.end === start + OVERLAP
      && end > previous.end ? OVERLAP : 0;
    const pcm = await readPcm(start + carry, end);
    if (pcm.length !== length - carry) throw createLocalSubtitleError('media_decode_failed', 'Incomplete timing window.', { stage: 'preparing_media' });
    const buffer = spare && spare.length >= length ? spare : new Float32Array(length);
    if (carry) buffer.set(previous!.buffer.subarray(STEP, WINDOW));
    for (let i = 0; i < pcm.length; i++) buffer[carry + i] = pcm[i]! / 32768;
    spare = previous?.buffer;
    previous = { start, end, buffer };
    return buffer.length === length ? buffer : buffer.subarray(0, length);
  };
}

/** All returned boundaries are integer PCM samples on the normalized playback timeline. */
export async function scanJapaneseAsmrTiming(input: {
  totalFrames: number;
  read: (start: number, end: number) => Promise<Float32Array>;
  infer: (samples: Float32Array, windowStart: number) => Promise<Float32Array>;
  signal: AbortSignal;
  progress: (fraction: number) => void;
  onRecovery?: () => void;
}): Promise<JapaneseAsmrTimingPlan> {
  const { totalFrames, signal } = input;
  signal.throwIfAborted();
  const frameCount = Math.ceil(totalFrames / SAMPLES_PER_FRAME);
  const track: JapaneseAsmrFrameTrack = { probability: new Uint8Array(frameCount), levelDb: new Int8Array(frameCount).fill(-128) };

  async function infer(samples: Float32Array, windowStart: number) {
    signal.throwIfAborted();
    const probabilities = await input.infer(samples, windowStart);
    signal.throwIfAborted();
    if (probabilities.length !== Math.ceil(samples.length / SAMPLES_PER_FRAME))
      throw createLocalSubtitleError('transcription_failed', 'Unexpected ASMR timing response.', { stage: 'transcribing' });
    return probabilities;
  }

  const detector = createDetector(DETECTED, totalFrames);
  let prefetched: Float32Array | undefined;
  for (const window of timingWindows(totalFrames)) {
    signal.throwIfAborted();
    const samples = prefetched ?? await input.read(window.start, window.end);
    signal.throwIfAborted();
    // Start the worker first. Join the one outstanding read even if inference fails:
    // disposing the normalized file while its handle is still open can fail on Windows.
    const [prediction, next] = await Promise.allSettled([
      infer(samples, window.start),
      window.end === totalFrames ? undefined : Promise.resolve().then(() => {
        signal.throwIfAborted();
        return input.read(window.start + STEP, Math.min(totalFrames, window.start + STEP + WINDOW));
      }),
    ]);
    if (next.status === 'rejected') throw next.reason;
    if (prediction.status === 'rejected') throw prediction.reason;
    signal.throwIfAborted();
    prefetched = next.value;
    const probabilities = prediction.value;
    for (let i = window.begin; i < window.stop; i++) {
      const frame = window.start / SAMPLES_PER_FRAME + i;
      detector.push(frame, probabilities[i]!);
      track.probability[frame] = Math.round(probabilities[i]! * 255);
      track.levelDb[frame] = frameLevelDb(samples, i * SAMPLES_PER_FRAME);
    }
    input.progress(0.6 * Math.min(1, (window.start + window.stop * SAMPLES_PER_FRAME) / totalFrames));
  }
  const detected = detector.finish();

  input.onRecovery?.();
  const gaps = uncoveredGaps(detected, totalFrames);
  let firstGap = 0;
  let windows = 0;
  for (const window of timingWindows(totalFrames)) {
    // Quiet stretches may need no extra I/O. Let the main process receive cancellation even then.
    if (++windows % 12 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    signal.throwIfAborted();
    while (firstGap < gaps.length && gaps[firstGap]!.endFrame <= window.start) firstGap++;
    const boosts = planBoosts(gaps, firstGap, track, window.start, window.end).filter(({ startFrame, endFrame }) =>
      endFrame > window.start + window.begin * SAMPLES_PER_FRAME && startFrame < window.start + window.stop * SAMPLES_PER_FRAME);
    if (boosts.length) {
      const original = await input.read(window.start, window.end);
      signal.throwIfAborted();
      const samples = applyBoosts(original, boosts, window.start);
      const probabilities = await infer(samples, window.start);
      for (const { startFrame, endFrame } of boosts) {
        const first = Math.max(window.begin, (startFrame - window.start) / SAMPLES_PER_FRAME);
        const last = Math.min(window.stop, Math.ceil((endFrame - window.start) / SAMPLES_PER_FRAME));
        for (let i = first; i < last; i++) {
          const frame = window.start / SAMPLES_PER_FRAME + i;
          track.probability[frame] = Math.max(track.probability[frame]!, Math.round(probabilities[i]! * 255));
        }
      }
    }
    input.progress(0.6 + 0.4 * Math.min(1, (window.start + window.stop * SAMPLES_PER_FRAME) / totalFrames));
  }

  const possible: JapaneseAsmrSpeechInterval[] = [];
  signal.throwIfAborted();
  let processed = 0;
  for (const gap of gaps) {
    const search = createDetector(POSSIBLE, gap.endFrame);
    for (let frame = gap.startFrame / SAMPLES_PER_FRAME; frame * SAMPLES_PER_FRAME < gap.endFrame; frame++) {
      if (++processed % 65536 === 0) {
        await new Promise<void>(resolve => setImmediate(resolve));
        signal.throwIfAborted();
      }
      search.push(frame, track.probability[frame]! / 255);
    }
    for (const interval of search.finish()) possible.push(interval);
  }
  return planJapaneseAsmrDecoding({ detected, possible, totalFrames, track });
}

export function planJapaneseAsmrDecoding(input: {
  detected: readonly JapaneseAsmrSpeechInterval[];
  possible?: readonly JapaneseAsmrSpeechInterval[];
  totalFrames: number;
  track: JapaneseAsmrFrameTrack;
}): JapaneseAsmrTimingPlan {
  const { totalFrames, track } = input;
  const merged = mergeShortPauses(input.detected, input.possible ?? []);
  const unreliableCuts: JapaneseAsmrSpeechInterval[] = [];
  const lines: Line[] = [];
  for (const line of merged) {
    const { pieces, reliable } = splitLongSpeech(line, track);
    if (!reliable && line.evidence === 'detected') unreliableCuts.push({ startFrame: line.startFrame, endFrame: line.endFrame });
    const evidence = line.evidence === 'detected' && pieces.length > 1 ? 'long_speech' : line.evidence;
    lines.push(...pieces.map(piece => ({ ...piece, evidence })));
  }
  if (lines.length > LOCAL_SUBTITLE_LIMITS.maxTranscriptSegments)
    throw createLocalSubtitleError('limit_exceeded', 'Too many ASMR speech intervals.', { stage: 'transcribing' });
  // Weak finds must not change how a detected line is recognized, so its first attempt ignores them.
  const first = new Map([...padLines(lines, CONTEXT, totalFrames), ...padLines(lines.filter(line => line.evidence !== 'possible'), CONTEXT, totalFrames)]);
  const retry = padLines(lines, RETRY_CONTEXT, totalFrames);
  const intervals = lines.map(line => {
    const [decodeStartFrame, decodeEndFrame] = first.get(line)!;
    const [retryStartFrame, retryEndFrame] = retry.get(line)!;
    return { ...line, decodeStartFrame, decodeEndFrame, retryStartFrame, retryEndFrame };
  });
  return { intervals, unreliableCuts };
}

/** Adds context, capped at the midpoint of each gap so neighbouring decodes cannot overlap. */
function padLines(lines: readonly Line[], context: number, totalFrames: number) {
  return new Map(lines.map((line, index) => {
    const left = index === 0 ? 0 : Math.ceil((lines[index - 1]!.endFrame + line.startFrame) / 2);
    const right = index + 1 === lines.length ? totalFrames : Math.ceil((line.endFrame + lines[index + 1]!.startFrame) / 2);
    const spare = MAX_DECODE_SAMPLES - (line.endFrame - line.startFrame);
    const before = Math.max(0, Math.min(context, Math.floor(spare / 2), line.startFrame - left));
    const after = Math.max(0, Math.min(context, spare - before, right - line.endFrame));
    return [line, [line.startFrame - before, line.endFrame + after] as const] as const;
  }));
}

/** Overlapped 30 s windows; `begin` and `stop` keep the predictions furthest from each window edge. */
function* timingWindows(totalFrames: number) {
  for (let start = 0; start < totalFrames; start += STEP) {
    const end = Math.min(totalFrames, start + WINDOW);
    const last = end === totalFrames;
    yield { start, end, begin: start ? CUT / SAMPLES_PER_FRAME : 0,
      stop: last ? Math.ceil((end - start) / SAMPLES_PER_FRAME) : (WINDOW - CUT) / SAMPLES_PER_FRAME };
    if (last) return;
  }
}

/** Hysteresis: speech opens at `onset` and lasts until it stayed below `offset` for the closing silence. */
function createDetector(policy: DetectionPolicy, limit: number) {
  const intervals: JapaneseAsmrSpeechInterval[] = [];
  let startFrame: number | undefined;
  let lastSpeechEnd = 0;
  function close() {
    if (startFrame === undefined) return;
    if (lastSpeechEnd - startFrame >= policy.minSpeech) {
      if (intervals.length >= LOCAL_SUBTITLE_LIMITS.maxTranscriptSegments)
        throw createLocalSubtitleError('limit_exceeded', 'Too many ASMR speech intervals.', { stage: 'transcribing' });
      intervals.push({ startFrame, endFrame: lastSpeechEnd });
    }
    startFrame = undefined;
  }
  return {
    push(index: number, probability: number) {
      const frame = index * SAMPLES_PER_FRAME;
      if (startFrame === undefined && probability >= policy.onset) startFrame = frame;
      if (startFrame === undefined) return;
      if (probability >= policy.offset) lastSpeechEnd = Math.min(limit, frame + SAMPLES_PER_FRAME);
      else if (frame + SAMPLES_PER_FRAME - lastSpeechEnd >= CLOSE_SILENCE) close();
    },
    finish() { close(); return intervals; },
  };
}

/** Stretches without detected speech, starting on whole frames. */
function uncoveredGaps(detected: readonly JapaneseAsmrSpeechInterval[], totalFrames: number): JapaneseAsmrSpeechInterval[] {
  const gaps: JapaneseAsmrSpeechInterval[] = [];
  let previousEnd: number | undefined;
  for (const next of [...detected, undefined]) {
    const startFrame = previousEnd === undefined ? 0 : previousEnd + GAP_GUARD;
    const endFrame = next ? next.startFrame - GAP_GUARD : totalFrames;
    if (endFrame - startFrame >= MIN_GAP) gaps.push({ startFrame, endFrame });
    previousEnd = next?.endFrame;
  }
  return gaps;
}

type Boost = JapaneseAsmrSpeechInterval & { readonly gain: number };

function planBoosts(gaps: readonly JapaneseAsmrSpeechInterval[], firstGap: number, track: JapaneseAsmrFrameTrack, windowStart: number, windowEnd: number): Boost[] {
  const boosts: Boost[] = [];
  for (let index = firstGap; index < gaps.length; index++) {
    const gap = gaps[index]!;
    if (gap.startFrame >= windowEnd) break;
    const end = Math.min(gap.endFrame, windowEnd);
    for (let startFrame = Math.max(gap.startFrame, windowStart); startFrame < end; startFrame += BOOST.chunk) {
      const endFrame = Math.min(end, startFrame + BOOST.chunk);
      const level = percentile(track.levelDb.subarray(startFrame / SAMPLES_PER_FRAME, Math.ceil(endFrame / SAMPLES_PER_FRAME)), BOOST.percentile);
      const gainDb = Math.min(BOOST.maxGainDb, BOOST.targetDb - level);
      if (level > BOOST.silenceDb && gainDb >= BOOST.minGainDb) boosts.push({ startFrame, endFrame, gain: 10 ** (gainDb / 20) });
    }
  }
  return boosts;
}

function applyBoosts(samples: Float32Array, boosts: readonly Boost[], windowStart: number): Float32Array {
  const boosted = samples.slice();
  for (const { startFrame, endFrame, gain } of boosts) {
    for (let frame = startFrame; frame < endFrame; frame++) {
      // Short ramps keep the gain steps from sounding like clicks to the model.
      const ramp = Math.min(1, (frame - startFrame) / BOOST.ramp, (endFrame - frame) / BOOST.ramp);
      const index = frame - windowStart;
      boosted[index] = Math.max(-1, Math.min(1, samples[index]! * (1 + (gain - 1) * ramp)));
    }
  }
  return boosted;
}

function mergeShortPauses(detected: readonly JapaneseAsmrSpeechInterval[], possible: readonly JapaneseAsmrSpeechInterval[]): Line[] {
  // Keep both passes in time order. A short detected word and its two 100 ms guards
  // can fit inside MERGE_GAP, but are never a pause between two weak candidates.
  const intervals: Line[] = [
    ...detected.map(interval => ({ ...interval, evidence: 'detected' as const })),
    ...possible.map(interval => ({ ...interval, evidence: 'possible' as const })),
  ];
  intervals.sort((left, right) => left.startFrame - right.startFrame);
  const lines: Line[] = [];
  for (const line of intervals) {
    const { startFrame, endFrame, evidence } = line;
    const previous = lines.at(-1);
    if (previous?.evidence === evidence && startFrame - previous.endFrame < MERGE_GAP && endFrame - previous.startFrame <= TARGET_SAMPLES)
      lines[lines.length - 1] = { ...previous, endFrame };
    else lines.push(line);
  }
  return lines;
}

/**
 * Cuts speech too long for one request at its pauses, or at the quietest point where it has none.
 * Lines up to 20 s stay whole: cutting those only breaks working subtitles into fragments.
 */
function splitLongSpeech(line: JapaneseAsmrSpeechInterval, track: JapaneseAsmrFrameTrack): { pieces: JapaneseAsmrSpeechInterval[]; reliable: boolean } {
  const pieces: JapaneseAsmrSpeechInterval[] = [];
  let reliable = true;
  let startFrame = line.startFrame;
  if (line.endFrame - startFrame > MAX_DECODE_SAMPLES) {
    const pauseAt = createPauseFinder(line, track);
    while (line.endFrame - startFrame > TARGET_SAMPLES) {
      const latest = line.endFrame - SPLIT.minPiece;
      let cut = pauseAt(startFrame + SPLIT.minPiece, Math.min(latest, startFrame + TARGET_SAMPLES), true)
        ?? pauseAt(startFrame + TARGET_SAMPLES, Math.min(latest, startFrame + MAX_DECODE_SAMPLES), true);
      if (cut === undefined) {
        if (line.endFrame - startFrame <= MAX_DECODE_SAMPLES) break;
        cut = pauseAt(startFrame + SPLIT.forcedFrom, startFrame + SPLIT.forcedTo, false)!;
        reliable = false;
      }
      pieces.push({ startFrame, endFrame: cut });
      startFrame = cut;
    }
  }
  pieces.push({ startFrame, endFrame: line.endFrame });
  return { pieces, reliable };
}

/** Finds the lowest point of speech probability plus relative level, averaged over 100 ms. */
function createPauseFinder(line: JapaneseAsmrSpeechInterval, track: JapaneseAsmrFrameTrack) {
  const first = Math.floor(line.startFrame / SAMPLES_PER_FRAME);
  const last = Math.ceil(line.endFrame / SAMPLES_PER_FRAME);
  const speechDb = percentile(track.levelDb.subarray(first, last), 0.8);
  const radius = (SPLIT.smoothingFrames - 1) / 2;
  return (from: number, to: number, pauseOnly: boolean): number | undefined => {
    let best: { frame: number; cost: number } | undefined;
    for (let frame = Math.ceil(from / SAMPLES_PER_FRAME); frame * SAMPLES_PER_FRAME <= to; frame++) {
      let probability = 0, level = 0;
      for (let near = frame - radius; near <= frame + radius; near++) {
        const index = Math.max(first, Math.min(last - 1, near));
        probability += track.probability[index]! / 255 / SPLIT.smoothingFrames;
        level += track.levelDb[index]! / SPLIT.smoothingFrames;
      }
      const drop = (speechDb - level) / SPLIT.pauseDropDb;
      if (pauseOnly && probability >= SPLIT.pauseProbability && drop < 1) continue;
      const cost = probability - Math.max(0, Math.min(1, drop));
      if (!best || cost < best.cost) best = { frame, cost };
    }
    return best && best.frame * SAMPLES_PER_FRAME;
  };
}

function frameLevelDb(samples: Float32Array, start: number): number {
  const end = Math.min(samples.length, start + SAMPLES_PER_FRAME);
  let energy = 0;
  for (let i = start; i < end; i++) energy += samples[i]! * samples[i]!;
  return energy ? Math.max(-128, Math.round(10 * Math.log10(energy / (end - start)))) : -128;
}

function percentile(values: Int8Array, fraction: number): number {
  const sorted = Int8Array.from(values).sort();
  return sorted[Math.floor((sorted.length - 1) * fraction)]!;
}
