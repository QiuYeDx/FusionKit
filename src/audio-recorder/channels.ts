import { levelEventSchema, recorderSnapshotSchema } from './contract';

/**
 * IPC channel names of the audio recorder. The preload bundle imports this file at runtime, so it
 * depends on zod only (through `contract.ts`).
 */
export const RECORDER_CHANNEL_PREFIX = 'audio-recorder:';
export const RECORDER_CHANNELS = {
  listInputs: 'audio-recorder:list-inputs',
  testInput: 'audio-recorder:test-input',
  storageBudget: 'audio-recorder:storage-budget',
  editMarks: 'audio-recorder:edit-marks',
  stopInputTest: 'audio-recorder:stop-input-test',
  getSnapshot: 'audio-recorder:get-snapshot',
  start: 'audio-recorder:start',
  pause: 'audio-recorder:pause',
  resume: 'audio-recorder:resume',
  mark: 'audio-recorder:mark',
  stop: 'audio-recorder:stop',
  discardActive: 'audio-recorder:discard-active',
  pickOutputDirectory: 'audio-recorder:pick-output-directory',
  resetOutputDirectory: 'audio-recorder:reset-output-directory',
  recover: 'audio-recorder:recover',
  remove: 'audio-recorder:remove',
  reveal: 'audio-recorder:reveal',
  open: 'audio-recorder:open',
  listen: 'audio-recorder:listen',
  rename: 'audio-recorder:rename',
  transcriptionSource: 'audio-recorder:transcription-source',
  openPrivacySettings: 'audio-recorder:open-privacy-settings',
  openInConverter: 'audio-recorder:open-in-converter',
  trashRecording: 'audio-recorder:trash-recording',
  clearFinished: 'audio-recorder:clear-finished',
  setShortcutsEnabled: 'audio-recorder:set-shortcuts-enabled',
  setShortcut: 'audio-recorder:set-shortcut',
  resetShortcuts: 'audio-recorder:reset-shortcuts',
  holdShortcuts: 'audio-recorder:hold-shortcuts',
  syncPreferences: 'audio-recorder:sync-preferences',
  /** Main process → renderer: a whole `recorderSnapshotSchema`. */
  changed: 'audio-recorder:changed',
  /** Main process → renderer: `levelEventSchema`, about fifteen times a second while recording. */
  level: 'audio-recorder:level',
} as const;

export const recorderChangedEventSchema = recorderSnapshotSchema;
export const recorderLevelEventSchema = levelEventSchema;

/**
 * The channels between the main process and the hidden capture window. They are internal: the
 * public bridge and the legacy `ipcRenderer` bridge never reach them (FK-PIT-0007).
 */
export const RECORDER_HOST_CHANNELS = {
  inputs: 'audio-recorder-host:inputs',
  /** host → main: the page is loaded and listens. */
  ready: 'audio-recorder-host:ready',
  /** main → host: `{type:'start', restrictOwnAudio, synthetic}` or `{type:'stop'}`. */
  command: 'audio-recorder-host:command',
  /** host → main: capture is running; carries `{sampleRate, channels}`. */
  started: 'audio-recorder-host:started',
  /** host → main: interleaved float32 PCM or a sequenced pair of stereo blocks on one clock. */
  pcm: 'audio-recorder-host:pcm',
  /** host → main: the capture track ended; carries `{reason}`. */
  ended: 'audio-recorder-host:ended',
  /** host → main: capture could not start; carries `{message}`. */
  failed: 'audio-recorder-host:failed',
} as const;
