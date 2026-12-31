import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { z } from 'zod';
import { inputIdSchema } from '@/audio-recorder/contract';
import { CAPTURE_MODES, COUNTDOWNS, DEFAULT_REGION_KEY, DEFAULT_START_KEY, FRAME_RATES, framedRegionSchema, startKeySchema, QUALITIES, RESOLUTIONS, STOP_AFTER, type ScreenSource } from '@/screen-recorder/contract';

export const SCREEN_RECORDER_PREFERENCES_KEY = 'fusionkit.screen-recorder.preferences.v1';

/** Each field falls back alone, so that one bad value does not cost the others. The source itself is not kept: its id ends with the session. */
const preferencesSchema = z.object({
  mode: z.enum(CAPTURE_MODES).catch('screen'),
  systemSound: z.boolean().catch(true),
  microphone: z.boolean().catch(false),
  microphoneId: inputIdSchema.catch('default'),
  resolution: z.enum(RESOLUTIONS).catch('source'),
  fps: z.literal(FRAME_RATES).catch(30),
  quality: z.enum(QUALITIES).catch('standard'),
  countdown: z.literal(COUNTDOWNS).catch(3),
  minimize: z.boolean().catch(true),
  controls: z.boolean().catch(true),
  stopAfter: z.literal(STOP_AFTER).catch(0),
  /** The last frame. */
  region: framedRegionSchema.nullable().catch(null),
  /** Starts a recording from any program; null: no key. */
  startKey: startKeySchema.catch(DEFAULT_START_KEY),
  regionKey: startKeySchema.catch(DEFAULT_REGION_KEY),
}).transform(prefs => ({
  ...prefs,
  // An existing custom start key takes precedence over the new default.
  regionKey: prefs.regionKey === prefs.startKey ? null : prefs.regionKey,
}));
export type ScreenRecorderPreferences = z.infer<typeof preferencesSchema>;
export const sanitizeScreenPreferences = (value: unknown): ScreenRecorderPreferences => preferencesSchema.parse(typeof value === 'object' && value !== null ? value : {});

export interface ScreenRecorderPreferencesState extends ScreenRecorderPreferences { set: (change: Partial<ScreenRecorderPreferences>) => void }

export const useScreenRecorderPreferences = create<ScreenRecorderPreferencesState>()(persist(
  set => ({ ...sanitizeScreenPreferences({}), set: change => set(change) }),
  {
    name: SCREEN_RECORDER_PREFERENCES_KEY,
    version: 1,
    // Storage that fails keeps the live choice.
    storage: createJSONStorage(() => ({
      getItem: name => { try { return globalThis.localStorage?.getItem(name) ?? null; } catch { return null; } },
      setItem: (name, value) => { try { globalThis.localStorage?.setItem(name, value); } catch { /* The live choice stays. */ } },
      removeItem: name => { try { globalThis.localStorage?.removeItem(name); } catch { /* Nothing else is stored here. */ } },
    })),
    partialize: state => sanitizeScreenPreferences(state),
    merge: (persisted, current) => ({ ...current, ...sanitizeScreenPreferences(persisted) }),
  },
));

/** For as long as the application runs: what was chosen last, and whether a new start key is being typed (the old one rests meanwhile). */
export const useScreenChoice = create<{ chosen: Partial<Record<ScreenSource['kind'], string>>; typingKey: boolean }>()(() => ({ chosen: {}, typingKey: false }));
