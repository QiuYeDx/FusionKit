/** Timings are hints only. A provider can return different spellings in words and in sentence.text. */
export interface TimedWord { text: string; beginMs: number; endMs: number }
interface Part { source: string; beginMs: number; endMs: number; estimated: boolean }
const comparable = (text: string) => text.replace(/[\s\p{P}]/gu, '');
const ending = /[。！？!?…]|\.(?:["'”’)]*\s+|$)/u;
const weak = /[,，、;；:：]/u;
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Index by the amount of matching speech before the next word, never by an upstream byte offset. */
function wordBreaks(source: string, begin: number, end: number, words: readonly TimedWord[]) {
  const boundaries = new Map<number, { at: number; gap: number }>();
  let joined = '', last = begin;
  for (const word of words) {
    const text = comparable(word.text);
    if (!text) continue;
    if (word.beginMs < last || word.endMs < word.beginMs || word.endMs > end) return null;
    if (joined.length) boundaries.set(joined.length, { at: word.beginMs, gap: word.beginMs - last });
    joined += text;
    if (joined.length > source.length) return null;
    last = word.endMs;
  }
  return joined === comparable(source) ? boundaries : null;
}

/** Unpunctuated Japanese needs a clause edge as well as a lexical boundary. Never
 * cut an okurigana suffix, a compound in katakana, or a counter off its number. */
function japaneseBreak(before: string, next: string, gap: number): boolean {
  if (/[\d０-９一二三四五六七八九十百千万]$/u.test(before) && /^[\d０-９\p{Script=Han}年月日%％]/u.test(next)) return false;
  if (/^[ぁぃぅぇぉゃゅょっァィゥェォャュョッー々]/u.test(next)) return false;
  if (/[\p{Script=Han}々]$/u.test(before) && /^\p{Script=Hiragana}/u.test(next)) return false;
  if (/[\p{Script=Katakana}ー]$/u.test(before) && /^[\p{Script=Katakana}ー]/u.test(next)) return false;
  if (/^(?:って|った|たら|たけど|ず|れる|られる|られ|する|した|して|ください|ちゃう|ない|たい|じゃ|です|ます|だっ|なら|ので|けど|けれど|まで|ばかり|そうな|そうだ|ながら|みたい|だけ|という|から|んじゃ)$/u.test(next)) return false;
  if (/(?:ます|です|でした|ました|ません|ない|たい|だった|だろう|でしょう|よね|だね|じゃん|やん|だよ|けど|けれど|だから|ので|[いだなれたるてう]よ|[いたる]ね|する|した|った)$/u.test(before)) return true;
  if (gap >= 240 && /^(?:[\p{Script=Han}\p{Script=Katakana}]|[\p{Script=Hiragana}]{3,})/u.test(next)) return true;
  return /(?:けど|から|たら|には|[はがもとでにを])$/u.test(before) && /^[\p{Script=Han}\p{Script=Katakana}]/u.test(next);
}

/** Only split a settled long result. No extra languages are guessed and no translation is cut up.
 * ICU supplies lexical boundaries (including CJK). Prefer complete sentences near a balanced cut.
 * Without reliable timing mark the entire projection as approximate, leaving both endpoints intact. */
export function splitLongSentence(source: string, beginMs: number, endMs: number, words: readonly TimedWord[] = []): Part[] {
  const span = endMs - beginMs;
  const width = source.length + (source.match(/[\u3000-\u9fff\uff00-\uffef]/g)?.length ?? 0);
  if (span < 2400 || (span < 8000 && width < 142)) return [];
  const locale = /[ぁ-んァ-ン]/u.test(source) ? 'ja' : cjk.test(source) ? 'zh' : 'en';
  const segments = new Intl.Segmenter(locale, { granularity: 'word' });
  const breaks = wordBreaks(source, beginMs, endMs, words);
  const choices: { index: number; time: number; penalty: number; estimated: boolean }[] = [];
  let prior = 0, spoken = 0;
  for (const { index, segment, isWordLike } of segments.segment(source)) {
    if (!isWordLike) continue;
    const gap = source.slice(prior, index);
    spoken += comparable(gap).length;
    const stop = ending.test(gap), pause = weak.test(gap);
    const before = source.slice(Math.max(0, prior - 12), prior);
    if (prior && (stop || pause || /\s/u.test(gap) || cjk.test(segment)) &&
        !/[(“‘「『《【（]$/u.test(gap.trimEnd()) &&
        !(/\d$/u.test(before) && /^[\d０-９]/u.test(segment)) &&
        !(/^(?:は|が|を|に|へ|と|も|で|の|か|ね|よ|です|ます|て|た|から|まで|だ|ん)$/u.test(segment) && !stop) &&
        !(gap.trim() === '.' && /(?:\b[A-Z]|\bMr|\bMrs|\bDr|\bProf)$/u.test(before))) {
      const word = breaks?.get(spoken);
      // ICU and the ASR can both tokenize an inflection as a stem plus one kana. Neither
      // by itself is a safe Japanese subtitle break. Keep a longer line when in doubt.
      const safe = locale !== 'ja' || stop || pause || /\s/u.test(gap) || japaneseBreak(before, segment, word?.gap ?? 0);
      if (safe && (!breaks || word || stop)) {
        const time = word?.at ?? Math.round(beginMs + span * index / source.length);
        choices.push({ index, time, penalty: stop ? 0 : pause ? 0.22 : (word?.gap ?? 0) >= 180 ? 0.29 : 0.47, estimated: !word });
      }
    }
    prior = index + segment.length;
    spoken += comparable(segment).length;
  }
  const count = Math.min(8, Math.floor(span / 1200), Math.max(Math.ceil(span / 5600), Math.ceil(width / 105)));
  const points = [{ index: 0, time: beginMs }];
  let estimated = false;
  for (let i = 1; i < count; i++) {
    const previous = points.at(-1)!;
    const ideal = beginMs + span * i / count;
    let best, score = 1;
    for (const choice of choices) {
      if (choice.index <= previous.index || choice.time - previous.time < 1000 || endMs - choice.time < 1000) continue;
      const distance = Math.abs(choice.time - ideal) / (span / count);
      const value = distance + choice.penalty;
      if (distance <= (choice.penalty === 0 ? 0.68 : 0.5) && value < score) { best = choice; score = value; }
    }
    if (best) { points.push(best); estimated ||= best.estimated; }
  }
  if (points.length < 2) return [];
  points.push({ index: source.length, time: endMs });
  return points.slice(1).map((end, i) => ({
    source: source.slice(points[i].index, end.index).trim(), beginMs: points[i].time, endMs: end.time, estimated,
  }));
}
