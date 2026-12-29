import { z } from 'zod';

/**
 * The shared contract of the audio recorder (docs/features/audio-recorder/design.md §7). It depends
 * on zod only, because the preload bundle imports it at runtime. The renderer never passes a path:
 * the output folder comes from a main-process dialog and a recording is named by its id.
 */

export const RECORDING_FORMATS = ['mp3', 'flac', 'wav', 'm4a', 'opus'] as const;
export type RecordingFormat = (typeof RECORDING_FORMATS)[number];

/** Formats whose size depends on a bitrate choice. */
export const LOSSY_FORMATS = ['mp3', 'm4a', 'opus'] as const satisfies readonly RecordingFormat[];
export const isLossyFormat = (format: RecordingFormat): boolean => (LOSSY_FORMATS as readonly string[]).includes(format);

export const BITRATES_KBPS = [96, 128, 192, 256, 320] as const;
export type BitrateKbps = (typeof BITRATES_KBPS)[number];
export const DEFAULT_RECORDING_FORMAT: RecordingFormat = 'mp3';
export const DEFAULT_BITRATE_KBPS: BitrateKbps = 192;

/**
 * Where the recorder runs. Windows delivers the system sound through WASAPI loopback, macOS through an
 * audio tap that exists since 14.2 (before that it would need the screen recording permission).
 */
export type RecorderPlatform = 'win32' | 'darwin' | 'other';
export type RecorderUnsupportedReason = 'platform' | 'macos_version';
export const recorderPlatformOf = (platform: string): RecorderPlatform => platform === 'win32' || platform === 'darwin' ? platform : 'other';

/** Null where the recorder runs, else why it does not. `systemVersion` is macOS's own (`14.2.1`). */
export function recorderUnsupportedReason(platform: string, systemVersion: string): RecorderUnsupportedReason | null {
  if (platform === 'win32') return null;
  if (platform !== 'darwin') return 'platform';
  const [major = 0, minor = 0] = systemVersion.split('.').map(part => Number.parseInt(part, 10) || 0);
  return major > 14 || (major === 14 && minor >= 2) ? null : 'macos_version';
}

/** What can be saved: everything by the bundled ffmpeg on Windows, what the system's own encoder writes on macOS. */
const MAC_FORMATS: readonly RecordingFormat[] = ['m4a', 'flac', 'wav'];
export const recordingFormatsFor = (platform: string): readonly RecordingFormat[] => platform === 'darwin' ? MAC_FORMATS : RECORDING_FORMATS;
/** The first choice where a format is not available (or nothing was chosen yet). */
export const defaultFormatFor = (platform: string): RecordingFormat => platform === 'darwin' ? 'm4a' : DEFAULT_RECORDING_FORMAT;

/** Recording ends by itself after this much quiet, or this much recorded time. */
export const SILENCE_STOP_SECONDS = [10, 30, 60, 180, 300] as const;
export type SilenceStopSeconds = (typeof SILENCE_STOP_SECONDS)[number];
export const MAX_DURATION_MINUTES = [5, 15, 30, 60, 90, 120, 180] as const;
export const PART_MINUTES = [15, 30, 60, 120, 180] as const;
export type PartMinutes = (typeof PART_MINUTES)[number];
export type MaxDurationMinutes = (typeof MAX_DURATION_MINUTES)[number];
/** Why a recording ended without being asked to: nothing is lost, so this is not a warning. */
export const AUTO_STOP_REASONS = ['silence', 'duration'] as const;
export const autoStopSchema = z.enum(AUTO_STOP_REASONS);
export type AutoStopReason = z.infer<typeof autoStopSchema>;

export const RECORDER_ERROR_CODES = [
  'platform_unsupported',
  'permission_denied',
  'invalid_request',
  'busy',
  'already_recording',
  'not_recording',
  'capture_failed',
  'input_denied',
  'input_missing',
  'input_busy',
  'input_failed',
  'source_ended',
  'output_dir_unwritable',
  'disk_space_low',
  'size_limit',
  'shortcut_conflict',
  'runtime_unavailable',
  'encode_failed',
  'publish_failed',
  'recovery_failed',
  'empty_recording',
  'not_found',
  'file_changed',
  'name_taken',
  'trash_failed',
  'unknown',
] as const;
export const recorderErrorCodeSchema = z.enum(RECORDER_ERROR_CODES);
export type RecorderErrorCode = z.infer<typeof recorderErrorCodeSchema>;

/** The recording that is being made right now. */
export const RECORDER_PHASES = ['idle', 'starting', 'recording', 'paused'] as const;
export const recorderPhaseSchema = z.enum(RECORDER_PHASES);
export type RecorderPhase = z.infer<typeof recorderPhaseSchema>;

/**
 * One recording in the list. `encoding` is the background step after stop; `interrupted` is what an
 * earlier run left behind (its audio is still kept and can be recovered); `failed` keeps the audio too.
 */
export const RECORDING_STATUSES = ['encoding', 'done', 'failed', 'interrupted'] as const;
export const recordingStatusSchema = z.enum(RECORDING_STATUSES);
export type RecordingStatus = z.infer<typeof recordingStatusSchema>;

/** The bit depth of everything that is recorded (the spool is 16-bit PCM). */
export const CAPTURE_BIT_DEPTH = 16;

/**
 * What a recording was actually captured as: the format of the audio that was written down, and,
 * when the system reports it, the format the system delivered (they differ when it had to be converted).
 */
export const captureSpecSchema = z.object({
  sampleRate: z.number().int().positive(),
  channels: z.number().int().min(1).max(8),
  bitDepth: z.literal(CAPTURE_BIT_DEPTH),
  sourceSampleRate: z.number().int().positive().nullable(),
  sourceChannels: z.number().int().min(1).max(8).nullable(),
}).strict();
export type CaptureSpec = z.infer<typeof captureSpecSchema>;

/** What every recording is written down as; whatever the system delivers is converted to it. */
export const CAPTURE_SAMPLE_RATE = 48_000;
export const CAPTURE_CHANNELS = 2;

export const inputIdSchema = z.string().min(1).max(512).regex(/^[^\u0000-\u001f]+$/);
export const inputDeviceSchema = z.object({ id: inputIdSchema, label: z.string().max(256) }).strict();
export type InputDevice = z.infer<typeof inputDeviceSchema>;
export const INPUT_TEST_MS = 10_000;

export const roles = ['system', 'input'] as const;
export type Role = typeof roles[number];
export const mixSchema = z.object({
  system: z.number().int().min(0).max(200), input: z.number().int().min(0).max(200),
  keepTracks: z.boolean(),
}).strict();
export type Mix = z.infer<typeof mixSchema>;
export const gapSchema = z.object({
  role: z.enum(roles), start: z.number().int().nonnegative(), frames: z.number().int().positive(),
}).strict();
export type Gap = z.infer<typeof gapSchema>;
/** Moments the user marked while recording, in ms of the recording, in order. */
export const MAX_MARKS = 500;
export const marksSchema = z.array(z.number().int().nonnegative()).max(MAX_MARKS);
export const markLabelsSchema = z.array(z.string().max(40).regex(/^[^\u0000-\u001f\u007f]*$/)).max(MAX_MARKS);
export type StorageBudget = { temporary: number; destination: number; shared: boolean };
export const recordingItemSchema = z.object({
  markLabels: markLabelsSchema.optional(),
  marks: marksSchema.optional(),
  needsMixChoice: z.boolean().optional(),
  canRename: z.boolean().optional(),
  canTrash: z.boolean().optional(),
  cleanupPending: z.boolean().optional(),
  mix: mixSchema.optional(),
  tracks: z.array(z.enum(roles)).optional(),
  gaps: z.array(gapSchema).optional(),
  inputLabel: z.string().max(256).optional(),
  id: z.string().min(1).max(80),
  status: recordingStatusSchema,
  format: z.enum(RECORDING_FORMATS),
  /** The bitrate chosen for a lossy format. */
  bitrateKbps: z.number().int().positive(),
  capture: captureSpecSchema,
  /** The published file's name; before that, the name it will get. */
  fileName: z.string().max(260),
  durationMs: z.number().int().nonnegative(),
  /** The published file's size; null until it exists. */
  sizeBytes: z.number().int().nonnegative().nullable(),
  createdAt: z.number().int().nonnegative(),
  failure: recorderErrorCodeSchema.nullable(),
  /** The recording lost something on the way (the source ended early, the disk filled up, a size limit). */
  warning: recorderErrorCodeSchema.nullable(),
  /** The recording ended by itself, as its settings asked. */
  autoStop: autoStopSchema.nullable(),
  /** Whether the published file is still on disk. */
  fileAvailable: z.boolean(),
}).strict();
export type RecordingItem = z.infer<typeof recordingItemSchema>;

export const outputDirectorySummarySchema = z.object({
  /** The folder's own name, never its full path. */
  displayName: z.string().max(260),
  isDefault: z.boolean(),
}).strict();
export type OutputDirectorySummary = z.infer<typeof outputDirectorySummarySchema>;

/** What a global shortcut does. `pause` toggles between pausing and resuming; `discard` asks twice. */
export const SHORTCUT_ACTIONS = ['start', 'pause', 'mark', 'stop', 'discard'] as const;
export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number];

export const DEFAULT_SHORTCUTS: Readonly<Record<ShortcutAction, string>> = Object.freeze({
  start: 'Ctrl+Alt+R',
  pause: 'Ctrl+Alt+P',
  mark: 'Ctrl+Alt+M',
  stop: 'Ctrl+Alt+S',
  discard: 'Ctrl+Alt+D',
});

/**
 * Electron's accelerator in one canonical spelling: at least one of Ctrl, Alt and Shift (a bare key
 * would be taken from every other program), in that order, then one key. The Windows key is left
 * out: the system keeps most of its combinations.
 */
export const ACCELERATOR_PATTERN = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete)$/;
export const acceleratorSchema = z.string().max(40).regex(ACCELERATOR_PATTERN).refine(value => value.includes('+'));

/** `active`: registered with the system. `unavailable`: another program holds it. `inactive`: switched off or not set. */
export const SHORTCUT_STATUSES = ['active', 'unavailable', 'inactive'] as const;
export const shortcutBindingSchema = z.object({
  accelerator: acceleratorSchema.nullable(),
  status: z.enum(SHORTCUT_STATUSES),
}).strict();
export type ShortcutBinding = z.infer<typeof shortcutBindingSchema>;

export const shortcutsStateSchema = z.object({
  enabled: z.boolean(),
  bindings: z.object({
    start: shortcutBindingSchema,
    pause: shortcutBindingSchema,
    mark: shortcutBindingSchema,
    stop: shortcutBindingSchema,
    discard: shortcutBindingSchema,
  }).strict(),
}).strict();
export type ShortcutsState = z.infer<typeof shortcutsStateSchema>;

export const recorderSnapshotSchema = z.object({
  /** Those of the running recording. */
  activeMarks: marksSchema.optional(),
  partNumber: z.number().int().positive().optional(),
  mix: mixSchema.optional(),
  testingInput: z.boolean().optional(),
  testEnded: z.boolean().optional(),
  inputLabel: z.string().max(256).optional(),
  /** Strictly increasing; a snapshot older than the one already applied is dropped. */
  revision: z.number().int().nonnegative(),
  phase: recorderPhaseSchema,
  activeId: z.string().nullable(),
  activeFormat: z.enum(RECORDING_FORMATS).nullable(),
  /** The format of the running recording; null until the capture has started. */
  activeCapture: captureSpecSchema.nullable(),
  /** The recording has started but waits for the first sound; nothing is written yet. */
  waitingForSound: z.boolean(),
  /** FusionKit's own windows are silent so that they are not recorded (macOS only). */
  appMuted: z.boolean(),
  /** The disk is getting full while recording. */
  lowDisk: z.boolean(),
  shortcuts: shortcutsStateSchema,
  outputDirectory: outputDirectorySummarySchema,
  // The main process limits finished history. A backlog of unsaved recordings must remain actionable.
  recordings: z.array(recordingItemSchema),
}).strict();
export type RecorderSnapshot = z.infer<typeof recorderSnapshotSchema>;

/** The meter: sent often, never part of the snapshot. Peaks are 0..1. */
export const levelEventSchema = z.object({
  dual: z.object({ system: z.number().min(0).max(1), input: z.number().min(0).max(1),
    missing: z.number().int().min(0).max(3), clipped: z.boolean() }).optional(),
  recordedMs: z.number().int().nonnegative(),
  peak: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]),
  /** How long nothing audible has been heard, in ms. */
  silentMs: z.number().int().nonnegative(),
}).strict();
export type LevelEvent = z.infer<typeof levelEventSchema>;

export const startRequestSchema = z.object({
  mix: mixSchema.optional(),
  /** Absent for system loopback. */
  inputId: inputIdSchema.optional(),
  format: z.enum(RECORDING_FORMATS),
  bitrateKbps: z.literal(BITRATES_KBPS),
  excludeOwnAudio: z.boolean(),
  preventSleep: z.boolean(),
  /** 1 mixes both sides into one channel. The fields from here to `maxDurationMin` came later: left out, they are off (stereo, no automation). */
  channels: z.literal([1, 2]).optional(),
  /** Nothing is written before the first sound. */
  startOnSound: z.boolean().optional(),
  /** Ends after this much quiet, once something has been heard. */
  silenceStopSec: z.literal(SILENCE_STOP_SECONDS).nullable().optional(),
  /** Ends once this much has been recorded (pauses do not count). */
  maxDurationMin: z.literal(MAX_DURATION_MINUTES).nullable().optional(),
  partMinutes: z.literal(PART_MINUTES).optional(),
  /** The localized start of the file name (`Recording`, `录音`); the main process adds the time and removes unsafe characters. */
  namePrefix: z.string().min(1).max(40),
}).strict();
export type StartRequest = { partMinutes?: PartMinutes; mix?: Mix; inputId?: string; format: RecordingFormat; bitrateKbps: BitrateKbps; excludeOwnAudio: boolean; preventSleep: boolean; namePrefix: string;
  channels?: 1 | 2; startOnSound?: boolean; silenceStopSec?: SilenceStopSeconds | null; maxDurationMin?: MaxDurationMinutes | null };

/**
 * What the main process needs to act without the page (global shortcuts): the settings a recording
 * starts with, and the short messages it shows in the system's notifications, in the interface language.
 */
const notice = z.string().min(1).max(120);
export const shortcutNoticesSchema = z.object({
  // Absent in what earlier builds stored.
  marked: notice.optional(),
  started: notice, paused: notice, resumed: notice, stopped: notice, discardArm: notice, discarded: notice, failed: notice,
}).strict();
export type ShortcutNotices = z.infer<typeof shortcutNoticesSchema>;
export const preferencesRequestSchema = z.object({ start: startRequestSchema.omit({ inputId: true, mix: true }), notices: shortcutNoticesSchema }).strict();
export type PreferencesRequest = { start: StartRequest; notices: ShortcutNotices };

const idRequestSchema = z.object({ id: z.string().min(1).max(80) }).strict();
const emptyRequestSchema = z.object({}).strict();

/** Every request and the value it answers with; the schemas are what the main process validates. */
/** Of a name the user gives a recording, without its extension. */
export const RECORDING_NAME_MAX = 120;
export const recorderRequestSchemas = {
  listInputs: emptyRequestSchema,
  testInput: z.object({ inputId: inputIdSchema, mix: mixSchema.optional(), excludeOwnAudio: z.boolean().optional() }).strict(),
  storageBudget: emptyRequestSchema,
  editMarks: idRequestSchema.extend({ marks: marksSchema, labels: markLabelsSchema, expected: marksSchema, expectedLabels: markLabelsSchema }),
  stopInputTest: emptyRequestSchema,
  getSnapshot: emptyRequestSchema,
  start: startRequestSchema,
  pause: emptyRequestSchema,
  resume: emptyRequestSchema,
  mark: emptyRequestSchema,
  stop: emptyRequestSchema.extend({ startingOnly: z.literal(true).optional() }),
  discardActive: emptyRequestSchema,
  pickOutputDirectory: emptyRequestSchema,
  resetOutputDirectory: emptyRequestSchema,
  recover: idRequestSchema.extend({ keepTracks: z.boolean().optional() }),
  remove: idRequestSchema,
  reveal: idRequestSchema.extend({ role: z.enum(roles).optional() }),
  open: idRequestSchema,
  listen: idRequestSchema,
  rename: idRequestSchema.extend({ name: z.string().min(1).max(RECORDING_NAME_MAX) }),
  transcriptionSource: idRequestSchema.extend({ role: z.enum(roles).optional() }),
  openPrivacySettings: emptyRequestSchema,
  openInConverter: idRequestSchema,
  trashRecording: idRequestSchema.extend({ tracks: z.array(z.enum(roles)).max(2).optional() }),
  clearFinished: emptyRequestSchema,
  setShortcutsEnabled: z.object({ enabled: z.boolean() }).strict(),
  setShortcut: z.object({ action: z.enum(SHORTCUT_ACTIONS), accelerator: acceleratorSchema.nullable() }).strict(),
  resetShortcuts: emptyRequestSchema,
  holdShortcuts: z.object({ hold: z.boolean() }).strict(),
  syncPreferences: preferencesRequestSchema,
} as const;
export type RecorderMethod = keyof typeof recorderRequestSchemas;

export interface RecorderValues {
  listInputs: InputDevice[];
  testInput: Record<string, never>;
  storageBudget: StorageBudget | null;
  editMarks: Record<string, never>;
  stopInputTest: Record<string, never>;
  getSnapshot: RecorderSnapshot;
  start: Record<string, never>;
  pause: Record<string, never>;
  resume: Record<string, never>;
  /** False right after another mark, while waiting for the first sound, and when there are too many. */
  mark: { marked: boolean };
  stop: Record<string, never>;
  discardActive: Record<string, never>;
  /** False when the dialog was cancelled. */
  pickOutputDirectory: { changed: boolean };
  resetOutputDirectory: Record<string, never>;
  recover: Record<string, never>;
  remove: Record<string, never>;
  reveal: Record<string, never>;
  open: Record<string, never>;
  /** Where the page can play it from; `busy` while a recording runs, which would record it. */
  listen: { url: string };
  rename: { fileName: string };
  /** The one place a path leaves the main process: the user sends this file to Subtitle Studio, whose own import takes paths. */
  transcriptionSource: { path: string };
  openPrivacySettings: Record<string, never>;
  openInConverter: { itemId: string; duplicate: boolean };
  trashRecording: Record<string, never>;
  /** How many records left the list. */
  clearFinished: { removed: number };
  setShortcutsEnabled: Record<string, never>;
  setShortcut: Record<string, never>;
  resetShortcuts: Record<string, never>;
  holdShortcuts: Record<string, never>;
  syncPreferences: Record<string, never>;
}

export type RecorderResult<T> = { ok: true; value: T } | { ok: false; error: { code: RecorderErrorCode } };

export interface RecorderApi {
  /** True only where the recorder runs (Windows, macOS 14.2 and later). */
  readonly supported: boolean;
  readonly platform: RecorderPlatform;
  readonly formats: readonly RecordingFormat[];
  listInputs(): Promise<RecorderResult<InputDevice[]>>;
  testInput(request: { inputId: string; mix?: Mix; excludeOwnAudio?: boolean }): Promise<RecorderResult<RecorderValues['testInput']>>;
  storageBudget(): Promise<RecorderResult<StorageBudget | null>>;
  editMarks(request: z.infer<typeof recorderRequestSchemas.editMarks>): Promise<RecorderResult<Record<string, never>>>;
  stopInputTest(): Promise<RecorderResult<RecorderValues['stopInputTest']>>;
  getSnapshot(): Promise<RecorderResult<RecorderSnapshot>>;
  start(request: StartRequest): Promise<RecorderResult<RecorderValues['start']>>;
  pause(): Promise<RecorderResult<RecorderValues['pause']>>;
  resume(): Promise<RecorderResult<RecorderValues['resume']>>;
  mark(): Promise<RecorderResult<RecorderValues['mark']>>;
  stop(request?: { startingOnly: true }): Promise<RecorderResult<RecorderValues['stop']>>;
  discardActive(): Promise<RecorderResult<RecorderValues['discardActive']>>;
  pickOutputDirectory(): Promise<RecorderResult<RecorderValues['pickOutputDirectory']>>;
  resetOutputDirectory(): Promise<RecorderResult<RecorderValues['resetOutputDirectory']>>;
  recover(request: { id: string; keepTracks?: boolean }): Promise<RecorderResult<RecorderValues['recover']>>;
  remove(request: { id: string }): Promise<RecorderResult<RecorderValues['remove']>>;
  reveal(request: { id: string; role?: Role }): Promise<RecorderResult<RecorderValues['reveal']>>;
  /** Plays the file in the system's default player. */
  open(request: { id: string }): Promise<RecorderResult<RecorderValues['open']>>;
  listen(request: { id: string }): Promise<RecorderResult<RecorderValues['listen']>>;
  rename(request: { id: string; name: string }): Promise<RecorderResult<RecorderValues['rename']>>;
  transcriptionSource(request: { id: string; role?: Role }): Promise<RecorderResult<RecorderValues['transcriptionSource']>>;
  /** macOS: the pane where the system sound is allowed. */
  openPrivacySettings(): Promise<RecorderResult<RecorderValues['openPrivacySettings']>>;
  openInConverter(request: { id: string }): Promise<RecorderResult<RecorderValues['openInConverter']>>;
  trashRecording(request: { id: string; tracks?: Role[] }): Promise<RecorderResult<RecorderValues['trashRecording']>>;
  clearFinished(): Promise<RecorderResult<RecorderValues['clearFinished']>>;
  setShortcutsEnabled(request: { enabled: boolean }): Promise<RecorderResult<RecorderValues['setShortcutsEnabled']>>;
  setShortcut(request: { action: ShortcutAction; accelerator: string | null }): Promise<RecorderResult<RecorderValues['setShortcut']>>;
  resetShortcuts(): Promise<RecorderResult<RecorderValues['resetShortcuts']>>;
  /** Lets go of every shortcut while a new one is being typed (they would act instead of being typed); it ends by itself after a while. */
  holdShortcuts(request: { hold: boolean }): Promise<RecorderResult<RecorderValues['holdShortcuts']>>;
  syncPreferences(request: PreferencesRequest): Promise<RecorderResult<RecorderValues['syncPreferences']>>;
  /** Returns the unsubscribe function. */
  onChanged(listener: (snapshot: RecorderSnapshot) => void): () => void;
  onLevel(listener: (level: LevelEvent) => void): () => void;
}

/** Limits that the main process enforces and the interface explains. */
export const RECORDER_LIMITS = Object.freeze({
  /** A WAV file cannot carry more data than this (the header's 32-bit size). */
  maxSpoolBytes: 4 * 1024 ** 3 - 4 * 1024 ** 2,
  /** A warning is shown below this much free space on the drive that holds the audio. */
  lowDiskBytes: 500 * 1024 ** 2,
  /** The recording stops, and keeps what it has, below this. */
  stopDiskBytes: 100 * 1024 ** 2,
  /** How much recent history the list keeps. */
  historyItems: 30,
});

