import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { z } from 'zod';
import { DISPLAY_MODES, LIMITS, limitsSchema, SCENES, SENTENCE_SILENCES, TRANSLATION_ENGINES, type CaptureKind } from '@/realtime-subtitles/contract';
import { GLOSSARY_MAX_CHARACTERS } from '@/realtime-subtitles/glossary';
import { SPEECH_LANGUAGES, TARGET_LANGUAGES } from '@/realtime-subtitles/languages';
import { REGIONS } from '@/realtime-subtitles/pricing';

/** Not one of the keys of the captions tool removed in 0.5.0, which are deleted at every start. */
export const REALTIME_PREFERENCES_KEY = 'fusionkit.realtime-subtitles.preferences.v1';

/** Each field falls back alone. The API key is not here: the main process keeps it. */
const preferencesSchema = z.object({
  region: z.enum(REGIONS).catch('beijing'),
  language: z.enum(SPEECH_LANGUAGES).catch('ja'),
  display: z.enum(DISPLAY_MODES).catch('bilingual'),
  target: z.enum(TARGET_LANGUAGES).catch('zh-Hans'),
  engine: z.enum(TRANSLATION_ENGINES).catch('qwen-mt-flash'),
  scene: z.enum(SCENES).catch('stream'),
  pretranslate: z.boolean().catch(false),
  diarization: z.boolean().catch(true),
  smartSplit: z.boolean().catch(true),
  /** Missing on upgrades, so the original consent cannot opt anyone into storage. */
  autoSave: z.boolean().nullable().catch(null),
  sentenceSilence: z.literal(SENTENCE_SILENCES).catch(800),
  glossary: z.string().max(GLOSSARY_MAX_CHARACTERS).catch(''),
  minutes: limitsSchema.shape.minutes.catch(LIMITS.minutes.initial),
  budget: limitsSchema.shape.budget.catch(LIMITS.budget.initial),
  tokens: limitsSchema.shape.tokens.catch(LIMITS.tokens.initial),
  /** The user has read what is sent where. */
  acknowledged: z.boolean().catch(false),
  /** Opt in independently before a system-wide key can begin sending playback in the background. */
  quickStart: z.boolean().catch(false),
});
export type RealtimePreferences = z.infer<typeof preferencesSchema>;
export const sanitizeRealtimePreferences = (value: unknown): RealtimePreferences => preferencesSchema.parse(typeof value === 'object' && value !== null ? value : {});
/** Input selection lives only in the current renderer. A reload returns to system audio. */
type InputSelection = { capture: CaptureKind; inputId: string };
export interface RealtimePreferencesState extends RealtimePreferences, InputSelection { set: (change: Partial<RealtimePreferences & InputSelection>) => void }
export const limitsOf = ({ minutes, budget, tokens }: RealtimePreferences) => ({ minutes, budget, tokens });

export const useRealtimeSubtitlesPreferences = create<RealtimePreferencesState>()(persist(
  set => ({ ...sanitizeRealtimePreferences({}), capture: 'system', inputId: 'default', set: change => set(change) }),
  {
    name: REALTIME_PREFERENCES_KEY,
    version: 1,
    // Storage that fails keeps the live choice.
    storage: createJSONStorage(() => ({
      getItem: name => { try { return globalThis.localStorage?.getItem(name) ?? null; } catch { return null; } },
      setItem: (name, value) => { try { globalThis.localStorage?.setItem(name, value); } catch { /* The live choice stays. */ } },
      removeItem: name => { try { globalThis.localStorage?.removeItem(name); } catch { /* Nothing else is stored here. */ } },
    })),
    partialize: state => sanitizeRealtimePreferences(state),
    merge: (persisted, current) => ({ ...current, ...sanitizeRealtimePreferences(persisted) }),
  },
));
