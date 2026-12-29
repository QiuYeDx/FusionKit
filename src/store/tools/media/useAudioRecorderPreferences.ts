import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  BITRATES_KBPS,
  DEFAULT_BITRATE_KBPS,
  inputIdSchema,
  defaultFormatFor,
  MAX_DURATION_MINUTES, PART_MINUTES, type PartMinutes,
  RECORDING_FORMATS,
  SILENCE_STOP_SECONDS,
  type BitrateKbps,
  type MaxDurationMinutes,
  type RecordingFormat,
  type SilenceStopSeconds,
  type StartRequest,
} from '@/audio-recorder/contract';

export const AUDIO_RECORDER_PREFERENCES_KEY = 'fusionkit.audio-recorder.preferences.v1';
export const AUDIO_RECORDER_PREFERENCES_VERSION = 1;

/** What the recorder's settings panel remembers; the output folder belongs to the main process. */
export interface AudioRecorderPreferences {
  inputId: string;
  format: RecordingFormat;
  bitrateKbps: BitrateKbps;
  /** Leave this application's own sound out of the recording. */
  excludeOwnAudio: boolean;
  /** Keep the computer awake while recording. */
  preventSleep: boolean;
  channels: 1 | 2;
  /** Write nothing before the first sound. */
  startOnSound: boolean;
  /** End after this much quiet; null: never. */
  silenceStopSec: SilenceStopSeconds | null;
  /** End after this much recorded time; null: never. */
  maxDurationMin: MaxDurationMinutes | null;
  partMinutes?: PartMinutes;
}

const availableFormats = (): readonly RecordingFormat[] => (typeof window === 'undefined' ? undefined : window.audioRecorder?.formats) ?? RECORDING_FORMATS;
const defaultFormat = (): RecordingFormat => defaultFormatFor((typeof window === 'undefined' ? undefined : window.audioRecorder?.platform) ?? 'win32');

export interface AudioRecorderPreferencesState extends AudioRecorderPreferences {
  /** Deliberately session-only. A cold start always opens on loopback. */
  inputMode: boolean;
  dual: boolean;
  mix: import("@/audio-recorder/contract").Mix;
  setMix: (mix: import("@/audio-recorder/contract").Mix) => void;
  setInputMode: (enabled: boolean, dual?: boolean) => void;
  setInputId: (id: string) => void;
  setFormat: (format: RecordingFormat) => void;
  setBitrate: (bitrateKbps: BitrateKbps) => void;
  setExcludeOwnAudio: (value: boolean) => void;
  setPreventSleep: (value: boolean) => void;
  setChannels: (value: 1 | 2) => void;
  setStartOnSound: (value: boolean) => void;
  setSilenceStop: (value: SilenceStopSeconds | null) => void;
  setPartMinutes: (value?: PartMinutes) => void;
  setMaxDuration: (value: MaxDurationMinutes | null) => void;
}

export const DEFAULT_AUDIO_RECORDER_PREFERENCES: Readonly<AudioRecorderPreferences> = Object.freeze({
  inputId: 'default',
  format: defaultFormat(),
  bitrateKbps: DEFAULT_BITRATE_KBPS,
  excludeOwnAudio: true,
  preventSleep: true,
  channels: 2,
  startOnSound: false,
  silenceStopSec: null,
  maxDurationMin: null,
});

/** What these preferences ask of the next recording. */
export function startRequestOf(preferences: AudioRecorderPreferences, namePrefix: string): StartRequest {
  const { format, bitrateKbps, excludeOwnAudio, preventSleep, channels, startOnSound, silenceStopSec, maxDurationMin } = preferences;
  return { format, bitrateKbps, excludeOwnAudio, preventSleep, channels, startOnSound, silenceStopSec, maxDurationMin, namePrefix,
    ...preferences.partMinutes && { partMinutes: preferences.partMinutes } };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Any stored value, read field by field: an invalid field keeps its default, the others survive. */
export function sanitizeAudioRecorderPreferences(value: unknown): AudioRecorderPreferences {
  const saved = isRecord(value) ? value : {};
  const fallback = DEFAULT_AUDIO_RECORDER_PREFERENCES;
  return {
    inputId: inputIdSchema.safeParse(saved.inputId).data ?? 'default',
    format: (availableFormats() as readonly unknown[]).includes(saved.format) ? saved.format as RecordingFormat : fallback.format,
    bitrateKbps: (BITRATES_KBPS as readonly unknown[]).includes(saved.bitrateKbps) ? saved.bitrateKbps as BitrateKbps : fallback.bitrateKbps,
    excludeOwnAudio: typeof saved.excludeOwnAudio === 'boolean' ? saved.excludeOwnAudio : fallback.excludeOwnAudio,
    preventSleep: typeof saved.preventSleep === 'boolean' ? saved.preventSleep : fallback.preventSleep,
    channels: saved.channels === 1 ? 1 : fallback.channels,
    startOnSound: typeof saved.startOnSound === 'boolean' ? saved.startOnSound : fallback.startOnSound,
    silenceStopSec: (SILENCE_STOP_SECONDS as readonly unknown[]).includes(saved.silenceStopSec) ? saved.silenceStopSec as SilenceStopSeconds : fallback.silenceStopSec,
    ...(PART_MINUTES as readonly unknown[]).includes(saved.partMinutes) && { partMinutes: saved.partMinutes as PartMinutes },
    maxDurationMin: (MAX_DURATION_MINUTES as readonly unknown[]).includes(saved.maxDurationMin) ? saved.maxDurationMin as MaxDurationMinutes : fallback.maxDurationMin,
  };
}

export const useAudioRecorderPreferences = create<AudioRecorderPreferencesState>()(persist(
  set => ({
    ...DEFAULT_AUDIO_RECORDER_PREFERENCES,
    inputMode: false,
    dual: false,
    mix: { system: 50, input: 50, keepTracks: true },
    setMix: mix => set({ mix }),
    setInputMode: (inputMode, dual = false) => set({ inputMode, dual }),
    setInputId: inputId => set({ inputId }),
    setFormat: format => { if ((availableFormats() as readonly string[]).includes(format)) set({ format }); },
    setBitrate: bitrateKbps => { if ((BITRATES_KBPS as readonly number[]).includes(bitrateKbps)) set({ bitrateKbps }); },
    setExcludeOwnAudio: excludeOwnAudio => set({ excludeOwnAudio }),
    setPreventSleep: preventSleep => set({ preventSleep }),
    setChannels: channels => set({ channels }),
    setStartOnSound: startOnSound => set({ startOnSound }),
    setSilenceStop: silenceStopSec => set({ silenceStopSec }),
    setPartMinutes: partMinutes => set({ partMinutes }),
    setMaxDuration: maxDurationMin => set({ maxDurationMin }),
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
