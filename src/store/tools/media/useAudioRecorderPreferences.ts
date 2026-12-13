import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  BITRATES_KBPS,
  DEFAULT_BITRATE_KBPS,
  DEFAULT_RECORDING_FORMAT,
  RECORDING_FORMATS,
  type BitrateKbps,
  type RecordingFormat,
} from '@/audio-recorder/contract';

export const AUDIO_RECORDER_PREFERENCES_KEY = 'fusionkit.audio-recorder.preferences.v1';
export const AUDIO_RECORDER_PREFERENCES_VERSION = 1;

/** What the recorder's settings panel remembers; the output folder belongs to the main process. */
export interface AudioRecorderPreferences {
  format: RecordingFormat;
  bitrateKbps: BitrateKbps;
  /** Leave this application's own sound out of the recording. */
  excludeOwnAudio: boolean;
  /** Keep the computer awake while recording. */
  preventSleep: boolean;
}

export interface AudioRecorderPreferencesState extends AudioRecorderPreferences {
  setFormat: (format: RecordingFormat) => void;
  setBitrate: (bitrateKbps: BitrateKbps) => void;
  setExcludeOwnAudio: (value: boolean) => void;
  setPreventSleep: (value: boolean) => void;
}

export const DEFAULT_AUDIO_RECORDER_PREFERENCES: Readonly<AudioRecorderPreferences> = Object.freeze({
  format: DEFAULT_RECORDING_FORMAT,
  bitrateKbps: DEFAULT_BITRATE_KBPS,
  excludeOwnAudio: true,
  preventSleep: true,
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Any stored value, read field by field: an invalid field keeps its default, the others survive. */
export function sanitizeAudioRecorderPreferences(value: unknown): AudioRecorderPreferences {
  const saved = isRecord(value) ? value : {};
  const fallback = DEFAULT_AUDIO_RECORDER_PREFERENCES;
  return {
    format: (RECORDING_FORMATS as readonly unknown[]).includes(saved.format) ? saved.format as RecordingFormat : fallback.format,
    bitrateKbps: (BITRATES_KBPS as readonly unknown[]).includes(saved.bitrateKbps) ? saved.bitrateKbps as BitrateKbps : fallback.bitrateKbps,
    excludeOwnAudio: typeof saved.excludeOwnAudio === 'boolean' ? saved.excludeOwnAudio : fallback.excludeOwnAudio,
    preventSleep: typeof saved.preventSleep === 'boolean' ? saved.preventSleep : fallback.preventSleep,
  };
}

export const useAudioRecorderPreferences = create<AudioRecorderPreferencesState>()(persist(
  set => ({
    ...DEFAULT_AUDIO_RECORDER_PREFERENCES,
    setFormat: format => { if ((RECORDING_FORMATS as readonly string[]).includes(format)) set({ format }); },
    setBitrate: bitrateKbps => { if ((BITRATES_KBPS as readonly number[]).includes(bitrateKbps)) set({ bitrateKbps }); },
    setExcludeOwnAudio: excludeOwnAudio => set({ excludeOwnAudio }),
    setPreventSleep: preventSleep => set({ preventSleep }),
  }),
  {
    name: AUDIO_RECORDER_PREFERENCES_KEY,
    version: AUDIO_RECORDER_PREFERENCES_VERSION,
    // Preferences never interrupt a recording: storage that fails keeps the live choice.
    storage: createJSONStorage(() => ({
      getItem: name => { try { return globalThis.localStorage?.getItem(name) ?? null; } catch { return null; } },
      setItem: (name, value) => { try { globalThis.localStorage?.setItem(name, value); } catch { /* The live preference stays valid. */ } },
      removeItem: name => { try { globalThis.localStorage?.removeItem(name); } catch { /* Nothing else is stored here. */ } },
    })),
    partialize: state => sanitizeAudioRecorderPreferences(state),
    migrate: persisted => sanitizeAudioRecorderPreferences(persisted),
    merge: (persisted, current) => ({ ...current, ...sanitizeAudioRecorderPreferences(persisted) }),
  },
));
