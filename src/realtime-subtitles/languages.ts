/**
 * The languages of realtime subtitles (docs/features/realtime-subtitles/design.md §1). The speech model takes
 * ISO codes as hints, the translation model takes the English names of its own table.
 */
export const SPEECH_LANGUAGES = ['ja', 'auto', 'en', 'ko', 'zh', 'fr', 'de', 'es', 'ru', 'pt', 'it', 'th', 'vi', 'id'] as const;
export type SpeechLanguage = (typeof SPEECH_LANGUAGES)[number];
export const TARGET_LANGUAGES = ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'pt'] as const;
export type TargetLanguage = (typeof TARGET_LANGUAGES)[number];

/** Qwen-MT's names (qwen-mt "支持的语言"); `auto` is its own value for "find out". */
const NAMES: Readonly<Record<SpeechLanguage | TargetLanguage, string>> = Object.freeze({
  auto: 'auto', ja: 'Japanese', en: 'English', ko: 'Korean', zh: 'Chinese', 'zh-Hans': 'Chinese', 'zh-Hant': 'Traditional Chinese',
  fr: 'French', de: 'German', es: 'Spanish', ru: 'Russian', pt: 'Portuguese', it: 'Italian', th: 'Thai', vi: 'Vietnamese', id: 'Indonesian',
});
export const translationName = (language: SpeechLanguage | TargetLanguage): string => NAMES[language];
/** The same for a general model, which should not have to guess which Chinese is meant. */
export const promptName = (language: SpeechLanguage | TargetLanguage): string => language === 'zh-Hans' ? 'Simplified Chinese' : NAMES[language];
/** A sentence in the language it would be translated into needs no request. */
export const sameLanguage = (source: SpeechLanguage, target: TargetLanguage): boolean => source !== 'auto' && NAMES[source] === NAMES[target];
