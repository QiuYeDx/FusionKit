import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { z } from 'zod';
import { inputIdSchema } from '@/audio-recorder/contract';
import { COUNTDOWNS, FRAME_RATES, QUALITIES, regionSchema, RESOLUTIONS, STOP_AFTER } from '@/screen-recorder/contract';

export const SCREEN_RECORDER_PREFERENCES_KEY = 'fusionkit.screen-recorder.preferences.v1';

/** What is recorded: a whole screen, one window, or a part of a screen. */
export const CAPTURE_MODES = ['screen', 'window', 'region'] as const;
export type CaptureMode = (typeof CAPTURE_MODES)[number];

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
  /** The last frame, with the screen it was drawn on: ids change, the name and the size say whether it is the same one. */
  region: z.object({ screen: z.string().max(300), width: z.number().int().positive(), height: z.number().int().positive(), frame: regionSchema }).nullable().catch(null),
});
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
