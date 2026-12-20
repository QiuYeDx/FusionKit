import type { JapaneseAsmrDecodeInterval } from './japanese-asmr-segmentation';

/** Starting values from whisper.cpp's own defaults (-1.0 / 0.6), stricter where detection is weak. Not yet tuned on labelled audio. */
const POLICY = {
  minLogProbability: { detected: -1, long_speech: -1, possible: -0.8 },
  maxNoSpeechProbability: 0.6,
  maxCharactersPerSecond: 20,
  minAgreement: 0.6,
} as const;

export interface JapaneseAsmrReading {
  readonly text: string;
  readonly segments: readonly Readonly<{ averageLogProbability: number; noSpeechProbability: number }>[];
}

/** `no_speech` covers empty text and text made only of breaths, mouth sounds and sound effects. */
export type JapaneseAsmrVerdict = 'accepted' | 'uncertain' | 'no_speech';

// A missing response gives us no evidence. Only a literal placeholder can
// qualify, and only after a second pass with wider context and gated gain.
export function isAsmrPlaceholder(text: string): boolean {
  return /^[.。、・…⋯\s]+$/u.test(text.trim().normalize('NFKC'));
}

/** A listening shortcut, never a decision to remove a subtitle. */
export function canDeferAsmrReview(retry: string, interval: JapaneseAsmrDecodeInterval): boolean {
  // Longer stretches could contain a whole sentence. Keep uncertain cuts
  // and even very short replies (うん, え, はい) in the main review list.
  if (interval.evidence !== 'detected' || interval.endFrame - interval.startFrame >= 3 * 16_000) return false;
  if (isAsmrPlaceholder(retry)) return true;
  // The stricter recovery vocabulary is not a silence detector. Require a
  // recognisable sound pattern, not merely a failed word/score check.
  const sound = toHiragana(retry.normalize('NFKC')).replace(/[.。、・…⋯\sーっ]/gu, '');
  return /^(?:ちゅ(?:ぱ|ぷ|る)?|じゅ(?:る|ぷ|ぽ)|れろ|ぺろ|ぐちゅ|くちゅ|ぬぷ|すん){2,}$/u.test(sound);
}

/**
 * Judges text for audio the plain two-stage pass would have left without a subtitle. The model
 * writes sound effects down as confidently as speech, so the text has to contain words as well.
 */
export function judgeJapaneseAsmrReading(
  reading: JapaneseAsmrReading,
  interval: Pick<JapaneseAsmrDecodeInterval, 'evidence' | 'startFrame' | 'endFrame'>,
): JapaneseAsmrVerdict {
  if (!containsJapaneseWords(reading.text)) return 'no_speech';
  const spoken = lettersOf(reading.text);
  const seconds = (interval.endFrame - interval.startFrame) / 16_000;
  if (/(.{1,12}?)\1{5,}/u.test(spoken) || [...spoken].length > Math.max(10, seconds * POLICY.maxCharactersPerSecond)) return 'uncertain';
  const confident = reading.segments.every(segment => segment.averageLogProbability >= POLICY.minLogProbability[interval.evidence]
    && (interval.evidence !== 'possible' || segment.noSpeechProbability <= POLICY.maxNoSpeechProbability));
  return confident ? 'accepted' : 'uncertain';
}

/** Real speech reads much the same at another volume and crop; text made up from noise usually does not. */
export function japaneseAsmrReadingsAgree(left: string, right: string): boolean {
  const a = [...toHiragana(lettersOf(left))], b = [...toHiragana(lettersOf(right))];
  if (!a.length || !b.length) return false;
  // Longest common subsequence.
  let row = new Array<number>(b.length + 1).fill(0);
  for (const char of a) {
    const next = [0];
    for (let i = 0; i < b.length; i++) next.push(char === b[i] ? row[i]! + 1 : Math.max(row[i + 1]!, next[i]!));
    row = next;
  }
  return 2 * row[b.length]! / (a.length + b.length) >= POLICY.minAgreement;
}

/** Kana of breaths, moans and laughter. A phrase of nothing else is not taken as speech. */
const BREATH_KANA = new Set('あいうえおはひふへほやゆよわむくぐ');
/** Mouth sounds and cries, matched before small ゃゅょ are dropped. */
const MOUTH_SOUNDS = /[ちじぢくぐぬぴびぶぷずひにきぎみ]ゅ[るりぱぷぽぶぼん]*|[にひきぴ]ゃ|[れぺち]ろ|[ぬずじ]ぷ|ごく[りん]?/gu;
/** Short words the general rule would miss, written without small kana and long marks. */
const SHORT_WORDS = new RegExp(`^(?:${[
  'はい', 'いえ', 'いいえ', 'いい[よねのな]', 'ねえ?', 'おはよう', 'はやく', 'いく[よねの]', 'だめ', 'やだ', 'やた', 'まて', 'きて', 'みて', 'して', 'した',
  'ほら', 'よし', 'そう', 'そか', 'どう', 'もう', 'もと', 'まだ', 'すき', 'うそ', 'でも', 'だて', 'だから', 'なに', 'なんで', 'なんか', 'だれ', 'ほんと', 'ほんとう',
  'ちと', 'さき', 'じあ', 'ごめん', 'ごめんね', 'ない', 'ある', 'いる', 'だ[よね]', 'です', '[こそあど][れのこ]', '[こそあど]んな', 'みんな',
].join('|')})+$`, 'u');

/** Whether the text holds actual words. Deliberately strict with short kana: 「うん」 and 「あっ」 do not count. */
export function containsJapaneseWords(text: string): boolean {
  // Bracketed parts describe sounds, such as （ため息）.
  const plain = toHiragana(text.normalize('NFKC').toLowerCase()).replace(/\([^)]*\)|\[[^\]]*\]|【[^】]*】|\*[^*]*\*/gu, ' ');
  return plain.split(/[^\p{L}\p{N}ー]+/u).some(phrase => {
    if (/\p{Script=Han}|\p{N}/u.test(phrase)) return true;
    if (/[a-z]{2}/u.test(phrase) && !/^[ahmuz]+$/u.test(phrase)) return true;
    const kana = phrase.replace(/[^ぁ-ゖ]|[ぁぃぅぇぉっゎ]/gu, '');
    if (SHORT_WORDS.test(kana.replace(/[ゃゅょ]/gu, ''))) return true;
    // Sound effects are mostly one or two kana repeated: ぴちゃぴちゃ, かりかり, どくん.
    const rest = new Set(kana.replace(MOUTH_SOUNDS, '').replace(/[ゃゅょん]/gu, '').replace(/(.{2,3}?)\1+/gu, ''));
    return rest.size >= 3 && [...rest].some(char => !BREATH_KANA.has(char));
  });
}

function lettersOf(text: string): string {
  return text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
}

function toHiragana(text: string): string {
  return text.replace(/[ァ-ヶ]/gu, kana => String.fromCodePoint(kana.codePointAt(0)! - 0x60));
}
