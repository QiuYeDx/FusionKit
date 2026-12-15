import type { JapaneseAsmrDecodeInterval } from './japanese-asmr-segmentation';

/** Starting values from whisper.cpp's own defaults (-1.0 / 0.6), stricter where detection is weak. Not yet tuned on labelled audio. */
const POLICY = {
  detected: { minLogProbability: -1 },
  possible: { minLogProbability: -0.8, maxNoSpeechProbability: 0.6 },
  maxCharactersPerSecond: 20,
} as const;

export type JapaneseAsmrRetryVerdict = 'accepted' | 'uncertain' | 'no_text';

/**
 * Judges text from a retry, which the decoder returns even when it doubts it. `no_text` covers
 * breaths and single sounds in weak intervals: they are not the missing lines a retry looks for.
 */
export function judgeJapaneseAsmrRetry(
  result: Readonly<{ text: string; segments: readonly Readonly<{ averageLogProbability: number; noSpeechProbability: number }>[] }>,
  interval: Pick<JapaneseAsmrDecodeInterval, 'evidence' | 'startFrame' | 'endFrame'>,
): JapaneseAsmrRetryVerdict {
  const spoken = result.text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
  if (!spoken) return 'no_text';
  const weak = interval.evidence === 'possible';
  if (weak && distinctSounds(spoken) < 2) return 'no_text';
  const seconds = (interval.endFrame - interval.startFrame) / 16_000;
  if (/(.{1,12}?)\1{5,}/u.test(spoken) || [...spoken].length > Math.max(10, seconds * POLICY.maxCharactersPerSecond)) return 'uncertain';
  const confident = result.segments.every(segment => segment.averageLogProbability >= POLICY[interval.evidence].minLogProbability
    && (!weak || segment.noSpeechProbability <= POLICY.possible.maxNoSpeechProbability));
  return confident ? 'accepted' : 'uncertain';
}

/** Different sounds once small kana and long marks are dropped and katakana is read as hiragana. */
function distinctSounds(text: string): number {
  const plain = text.replace(/[ァ-ヶ]/gu, kana => String.fromCodePoint(kana.codePointAt(0)! - 0x60)).replace(/[ぁぃぅぇぉっゃゅょゎー]/gu, '');
  return new Set(plain).size;
}
