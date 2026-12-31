import { z } from 'zod';
import { acceleratorSchema, inputDeviceSchema, inputIdSchema, outputDirectorySummarySchema, RECORDING_NAME_MAX, type InputDevice } from '../audio-recorder/contract';

/**
 * The shared contract of the screen recorder (docs/features/screen-recorder/design.md). It depends on
 * zod only, because the preload bundle imports it at runtime. The renderer never passes a path: the
 * output folder comes from a main-process dialog, a picture source is named by the id the main process
 * listed, and a recording by its own id.
 */

export const SCREEN_ERROR_CODES = [
  'platform_unsupported', 'screen_denied', 'sound_denied', 'mic_denied', 'mic_missing', 'invalid_request', 'busy', 'not_recording',
  'source_missing', 'capture_failed', 'source_ended', 'output_dir_unwritable', 'disk_space_low', 'runtime_unavailable', 'save_failed',
  'nothing_chosen', 'frames_reduced', 'capture_slow', 'picture_incomplete', 'empty_recording', 'not_found', 'file_changed', 'name_taken', 'rename_failed', 'trash_failed', 'unknown',
] as const;
export const screenErrorCodeSchema = z.enum(SCREEN_ERROR_CODES);
export type ScreenErrorCode = z.infer<typeof screenErrorCodeSchema>;

/** `starting`: the picture and sound are being opened. `stopping`: the last seconds are being written. */
export const SCREEN_PHASES = ['idle', 'starting', 'countdown', 'recording', 'paused', 'stopping'] as const;
export type ScreenPhase = (typeof SCREEN_PHASES)[number];

export const FRAME_RATES = [15, 30, 60] as const;
export type FrameRate = (typeof FRAME_RATES)[number];
/** `source` keeps the picture's own size, up to {@link MAX_PICTURE}. */
export const RESOLUTIONS = ['source', '1080', '720'] as const;
export type Resolution = (typeof RESOLUTIONS)[number];
/** `game`: for a picture that moves everywhere at once, which the others smear. */
export const QUALITIES = ['small', 'standard', 'high', 'game'] as const;
export type Quality = (typeof QUALITIES)[number];
export const COUNTDOWNS = [0, 3, 5] as const;
export type Countdown = (typeof COUNTDOWNS)[number];
/** Minutes after which a recording ends by itself; 0: never. */
export const STOP_AFTER = [0, 5, 15, 30, 60, 120, 180] as const;
export type StopAfter = (typeof STOP_AFTER)[number];

export interface Size { width: number; height: number }
/** Above this the H.264 encoders of both systems fail or stall (a 5K picture never finished on an M4). */
export const MAX_PICTURE: Readonly<Size> = Object.freeze({ width: 3840, height: 2160 });
export const BOXES: Readonly<Record<Resolution, Size>> = { source: MAX_PICTURE, '1080': { width: 1920, height: 1080 }, '720': { width: 1280, height: 720 } };

/** The largest even size of the same shape inside the chosen resolution; an upright picture gets the box upright. Never enlarges. */
export function outputSize(picture: Size, resolution: Resolution): Size {
  const box = BOXES[resolution];
  const [width, height] = picture.width >= picture.height ? [box.width, box.height] : [box.height, box.width];
  const scale = Math.min(1, width / picture.width, height / picture.height);
  const even = (value: number) => Math.max(2, Math.floor(value * scale / 2 + 1e-6) * 2);
  return { width: even(picture.width), height: even(picture.height) };
}

const BITS_PER_PIXEL: Record<Quality, number> = { small: 0.04, standard: 0.07, high: 0.12, game: 0.25 };
/** Twice the frames do not need twice the bits: neighbouring frames are more alike. */
const RATE_FACTOR: Record<FrameRate, number> = { 15: 0.65, 30: 1, 60: 1.5 };
export const bitsPerPixelSecond = (fps: FrameRate, quality: Quality): number => 30 * BITS_PER_PIXEL[quality] * RATE_FACTOR[fps];
export const MAX_VIDEO_BITS = 70e6;
/** The most a second of picture takes; a screen on which little happens takes far less. */
export function videoBitsPerSecond({ width, height }: Size, fps: FrameRate, quality: Quality): number {
  return Math.round(Math.min(MAX_VIDEO_BITS, Math.max(1e6, width * height * bitsPerPixelSecond(fps, quality))));
}

/** A part of a screen, as fractions of its width and height. */
export const regionSchema = z.object({
  x: z.number().min(0).max(1), y: z.number().min(0).max(1), width: z.number().gt(0).max(1), height: z.number().gt(0).max(1),
}).strict().refine(r => r.x + r.width <= 1.0001 && r.y + r.height <= 1.0001);
export type Region = z.infer<typeof regionSchema>;

export const sourceIdSchema = z.string().max(80).regex(/^(?:screen|window):[\w:-]+$/);
export const screenSourceSchema = z.object({
  id: sourceIdSchema,
  kind: z.enum(['screen', 'window']),
  name: z.string().max(300),
  /** Pixels of a screen; null for a window, whose size is known once it is captured. */
  size: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict().nullable(),
  /** A small picture as a data URL; empty when the system gave none. */
  thumbnail: z.string(),
  /** The same for the icon of a window's program. */
  icon: z.string(),
}).strict();
export type ScreenSource = z.infer<typeof screenSourceSchema>;

export const RECORDING_STATES = ['saving', 'done', 'failed', 'interrupted'] as const;
export const screenItemSchema = z.object({
  id: z.string().min(1).max(80),
  status: z.enum(RECORDING_STATES),
  fileName: z.string().max(260),
  sourceName: z.string().max(300),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  createdAt: z.number().int().nonnegative(),
  hasSound: z.boolean(),
  failure: screenErrorCodeSchema.nullable(),
  /** The recording is saved, but ended early or lacks something. */
  warning: screenErrorCodeSchema.nullable(),
  fileAvailable: z.boolean(),
}).strict();
export type ScreenItem = z.infer<typeof screenItemSchema>;

/** What is recorded: a whole screen, one window, or a part of a screen. */
export const CAPTURE_MODES = ['screen', 'window', 'region'] as const;
export type CaptureMode = (typeof CAPTURE_MODES)[number];
/** A frame with the screen it was drawn on: ids change, the name and the size say whether it is the same one. */
export const framedRegionSchema = z.object({ screen: z.string().max(300), width: z.number().int().positive(), height: z.number().int().positive(), frame: regionSchema });
export type FramedRegion = z.infer<typeof framedRegionSchema>;
export const frameOn = (region: FramedRegion | null, source: Pick<ScreenSource, 'name' | 'size'> | null | undefined): Region | null =>
  region && source?.size && region.screen === source.name && region.width === source.size.width && region.height === source.size.height ? region.frame : null;

/** Work only while a recording runs. */
export const SCREEN_SHORTCUTS = Object.freeze({ stop: 'Ctrl+Alt+Shift+S', pause: 'Ctrl+Alt+Shift+P' });
export type ScreenShortcut = keyof typeof SCREEN_SHORTCUTS;
/** Starts a recording from any program; the user may choose another key or none. */
export const DEFAULT_START_KEY = 'Ctrl+Alt+Shift+R';
export const DEFAULT_REGION_KEY = 'Ctrl+Alt+Shift+A';
export const isRecordingKey = (accelerator: string) => (Object.values(SCREEN_SHORTCUTS) as string[]).includes(accelerator);
export const startKeySchema = acceleratorSchema.refine(key => !isRecordingKey(key)).nullable();
const startBinding = z.object({ accelerator: z.string(), active: z.boolean() }).strict().nullable();

export const screenSnapshotSchema = z.object({
  /** Strictly increasing; an older snapshot is dropped. */
  revision: z.number().int().nonnegative(),
  phase: z.enum(SCREEN_PHASES),
  activeId: z.string().nullable(),
  /** Seconds left before the recording begins. */
  countdown: z.number().int().nonnegative().nullable(),
  active: z.object({
    sourceName: z.string().max(300), width: z.number().int(), height: z.number().int(), fps: z.number().int(),
    systemSound: z.boolean(), microphone: z.string().max(256).nullable(), microphoneMuted: z.boolean(),
    /** The length at which it ends by itself. */
    stopAfterMs: z.number().int().positive().nullable(),
  }).strict().nullable(),
  lowDisk: z.boolean(),
  /** macOS asks for a permission before a screen can be captured; `granted` elsewhere. */
  screenAccess: z.enum(['granted', 'needed']),
  /** Stop and pause work during recording. The two start bindings are independently configurable. */
  shortcuts: z.object({ stop: z.string().nullable(), pause: z.string().nullable(), start: startBinding, region: startBinding }).strict(),
  outputDirectory: outputDirectorySummarySchema,
  recordings: z.array(screenItemSchema),
}).strict();
export type ScreenSnapshot = z.infer<typeof screenSnapshotSchema>;

const peak = z.number().min(0).max(1).nullable();
/** Sent a few times a second while recording, never part of the snapshot. A null peak: that sound is not recorded. */
export const screenProgressSchema = z.object({
  recordedMs: z.number().int().nonnegative(), bytes: z.number().int().nonnegative(),
  system: peak, microphone: peak, systemLost: z.boolean(), microphoneLost: z.boolean(),
  /** Frames a second while the encoder cannot keep up with those asked for; else null. */
  slowedTo: z.number().int().positive().nullable(),
  /** New pictures a second as the system delivers them; a still screen has none. Null until it was measured. */
  capturedFps: z.number().int().nonnegative().nullable(),
  /** The picture moves all the time, but clearly less often than asked for. */
  captureSlow: z.boolean(),
}).strict();
export type ScreenProgress = z.infer<typeof screenProgressSchema>;

/** The words on the floating controls and in the menu bar come from the page, in its language. */
const word = z.string().min(1).max(60);
export const controlTextsSchema = z.object({ pause: word, resume: word, stop: word, cancel: word, mute: word, unmute: word, recording: word, paused: word }).strict();
export type ControlTexts = z.infer<typeof controlTextsSchema>;

/** All of a start but what is recorded. */
export const screenSettingsSchema = z.object({
  systemSound: z.boolean(),
  microphoneId: inputIdSchema.nullable(),
  resolution: z.enum(RESOLUTIONS),
  fps: z.literal(FRAME_RATES),
  quality: z.enum(QUALITIES),
  countdown: z.literal(COUNTDOWNS),
  /** Take FusionKit off the screen before the recording begins and bring it back afterwards. */
  minimize: z.boolean(),
  stopAfter: z.literal(STOP_AFTER),
  /** Null: no floating controls. */
  controls: controlTextsSchema.nullable(),
  /** The localized start of the file name; the main process adds the time and removes unsafe characters. */
  namePrefix: z.string().min(1).max(40),
}).strict();
export type ScreenSettings = z.infer<typeof screenSettingsSchema>;
export const screenStartSchema = screenSettingsSchema.extend({ sourceId: sourceIdSchema, region: regionSchema.nullable() }).strict().refine(request => !request.region || request.sourceId.startsWith('screen:'));
export type ScreenStart = z.infer<typeof screenStartSchema>;

/** What the start key records. The page keeps it current, because the key is pressed while another program is in front. */
export const quickStartSchema = z.object({
  /** Null: no key. */
  key: startKeySchema,
  regionKey: startKeySchema,
  regionTexts: z.object({ hint: z.string().min(1).max(200), start: word, cancel: word }).strict(),
  mode: z.enum(CAPTURE_MODES),
  /** The screen or window chosen on the page since the application started. */
  sourceId: sourceIdSchema.nullable(),
  region: framedRegionSchema.nullable(),
  settings: screenSettingsSchema,
}).strict().refine(plan => !plan.key || plan.key !== plan.regionKey);
export type QuickStartPlan = z.infer<typeof quickStartSchema>;

const empty = z.object({}).strict();
const byId = z.object({ id: z.string().min(1).max(80) }).strict();
export const screenRequestSchemas = {
  getSnapshot: empty,
  listSources: z.object({ kind: z.enum(['screen', 'window']) }).strict(),
  listMicrophones: empty,
  /** The words of the overlay come from the page, in its language. */
  pickRegion: z.object({ sourceId: sourceIdSchema, initial: regionSchema.nullable(), hint: z.string().max(200), confirm: word, start: word, cancel: word }).strict(),
  requestAccess: empty,
  start: screenStartSchema,
  setQuickStart: quickStartSchema,
  pause: empty, resume: empty, stop: empty, discard: empty,
  mute: z.object({ muted: z.boolean() }).strict(),
  pickOutputDirectory: empty, resetOutputDirectory: empty,
  recover: byId, remove: byId, trash: byId, reveal: byId, open: byId, listen: byId, source: byId, openInConverter: byId, poster: byId,
  rename: byId.extend({ name: z.string().min(1).max(RECORDING_NAME_MAX) }),
  clearFinished: empty,
} as const;
export type ScreenMethod = keyof typeof screenRequestSchemas;
export type ScreenRequest<K extends ScreenMethod> = z.infer<(typeof screenRequestSchemas)[K]>;

type Nothing = Record<string, never>;
export interface ScreenValues {
  getSnapshot: ScreenSnapshot;
  listSources: ScreenSource[];
  listMicrophones: InputDevice[];
  /** Null when the user cancelled; `start`: they want to record it right away. */
  pickRegion: { region: Region; start: boolean } | null;
  requestAccess: Nothing;
  start: Nothing; setQuickStart: Nothing; pause: Nothing; resume: Nothing; stop: Nothing; discard: Nothing; mute: Nothing;
  pickOutputDirectory: { changed: boolean }; resetOutputDirectory: Nothing;
  recover: Nothing; remove: Nothing; trash: Nothing; reveal: Nothing; open: Nothing;
  listen: { url: string };
  /** The path leaves the main process only here: the user sends the file to the video trimmer or Subtitle Studio, which take paths. */
  source: { path: string };
  openInConverter: { itemId: string; duplicate: boolean };
  /** A small picture from the recording as a data URL; empty when none could be made. */
  poster: { image: string };
  rename: { fileName: string };
  clearFinished: { removed: number };
}
export type ScreenResult<T> = { ok: true; value: T } | { ok: false; error: { code: ScreenErrorCode } };

export type ScreenApi = {
  /** True where the recorder runs: Windows, macOS 14.2 and later. */
  readonly supported: boolean;
  readonly platform: 'win32' | 'darwin' | 'other';
  onChanged(listener: (snapshot: ScreenSnapshot) => void): () => void;
  onProgress(listener: (progress: ScreenProgress) => void): () => void;
  /** The start key was pressed and nothing could be recorded. */
  onRefused(listener: (code: ScreenErrorCode) => void): () => void;
} & { [K in ScreenMethod]: (request: ScreenRequest<K>) => Promise<ScreenResult<ScreenValues[K]>> };

export { inputDeviceSchema, RECORDING_NAME_MAX, type InputDevice };

export const SCREEN_LIMITS = Object.freeze({
  /** Saving writes the file a second time, so this much must stay free beyond the size recorded so far. */
  reserveBytes: 300 * 1024 ** 2,
  lowDiskBytes: 2 * 1024 ** 3,
  /** Finished recordings the list keeps; files are never removed with them. */
  historyItems: 30,
});
