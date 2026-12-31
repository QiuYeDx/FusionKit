import { z } from 'zod';
import { captionKeyState, changeCaptionKey } from './shortcuts';
import { inputIdSchema, type InputDevice } from '../audio-recorder/contract';
import type { Cue } from './cues';
import { noteLabelsSchema, type NotesResult } from './notes';
import { DOCUMENT_FORMATS, recordId, speakerId, speakerNameSchema, speakerSchema, type RecordInfo, type Transcript } from './transcript';
export { speakerNameSchema } from './transcript';
import { EXPORT_FORMATS } from './export';
import { GLOSSARY_MAX_CHARACTERS } from './glossary';
import { SPEECH_LANGUAGES, TARGET_LANGUAGES } from './languages';
import { MT_MODELS, REGIONS, type Region } from './pricing';

/**
 * The shared contract of realtime subtitles (docs/features/realtime-subtitles/design.md). It depends on zod
 * only, because the preload bundle imports it at runtime. The API key goes in once, with `saveConnection`,
 * and never comes back.
 */

export const REALTIME_ERROR_CODES = [
  'platform_unsupported', 'invalid_request', 'busy', 'not_running', 'permission_denied', 'microphone_denied', 'capture_failed', 'capture_ended',
  'key_missing', 'key_unreadable', 'auth', 'balance', 'access_denied', 'model_unavailable', 'rate_limited', 'network', 'proxy', 'server', 'rejected',
  'budget_reached', 'duration_reached', 'token_limit_reached', 'glossary_conflict', 'task_model_missing', 'timeout', 'incomplete', 'nothing_to_translate', 'nothing_to_export', 'save_failed', 'shortcut_duplicate', 'record_changed', 'studio_unavailable', 'unknown',
] as const;
export const realtimeErrorCodeSchema = z.enum(REALTIME_ERROR_CODES);
export type RealtimeErrorCode = z.infer<typeof realtimeErrorCodeSchema>;
export const shortcutEventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('start') }).strict(),
  z.object({ kind: z.literal('export'), sessionId: z.string().min(1).max(80) }).strict(),
  z.object({ kind: z.literal('saved') }).strict(),
  z.object({ kind: z.literal('error'), code: realtimeErrorCodeSchema }).strict(),
]);
export type CaptionShortcutEvent = z.infer<typeof shortcutEventSchema>;

export const REALTIME_PHASES = ['idle', 'starting', 'running', 'reconnecting', 'paused', 'stopping'] as const;
export type RealtimePhase = (typeof REALTIME_PHASES)[number];
export const PAUSE_REASONS = ['user', 'duration', 'budget', 'connection', 'sleep', 'capture'] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

/** `source`: no translation is asked for at all. */
export const DISPLAY_MODES = ['bilingual', 'target', 'source'] as const;
export type DisplayMode = (typeof DISPLAY_MODES)[number];
export const TRANSLATION_ENGINES = [...MT_MODELS, 'task-model'] as const;
export type TranslationEngine = (typeof TRANSLATION_ENGINES)[number];
export const SCENES = ['general', 'stream', 'talk'] as const;
export type Scene = (typeof SCENES)[number];
/** The quiet after which the service ends a sentence, ms; 800 is its own default. */
export const SENTENCE_SILENCES = [500, 800, 1200] as const;
export type SentenceSilence = (typeof SENTENCE_SILENCES)[number];

/** Part of a host name, so nothing but letters, digits and hyphens. */
export const workspaceIdSchema = z.string().trim().max(63).regex(/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)?$/);

export const LIMITS = Object.freeze({ minutes: { min: 1, max: 720, initial: 120 }, budget: { min: 0.1, max: 500, initial: 3 }, tokens: { min: 1000, max: 20_000_000, initial: 500_000 } });
export const limitsSchema = z.object({
  minutes: z.number().int().min(LIMITS.minutes.min).max(LIMITS.minutes.max),
  /** CNY, for the speech service and Qwen-MT. */
  budget: z.number().min(LIMITS.budget.min).max(LIMITS.budget.max),
  /** For the task model, whose price is in another currency or unknown. */
  tokens: z.number().int().min(LIMITS.tokens.min).max(LIMITS.tokens.max),
}).strict();
export type SessionLimits = z.infer<typeof limitsSchema>;

const label = z.string().min(1).max(200);
/** What the subtitle window says, in the user's language. */
export const OVERLAY_TEXTS = [
  'pause', 'resume', 'stop', 'hide', 'lock', 'unlock', 'larger', 'smaller', 'waiting', 'connecting', 'paused', 'standby', 'microphone', 'adjust', 'open', 'closePreview', 'sampleSource1', 'sampleTarget1', 'sampleSource2', 'sampleTarget2',
  'panelTitle', 'close', 'look', 'lookClassic', 'lookOutline', 'lookYellow', 'lookLight', 'show', 'bilingual', 'target', 'source', 'first', 'targetFirst', 'sourceFirst', 'size', 'sourceSize', 'color', 'sourceColor',
  'font', 'sans', 'serif', 'bold', 'edge', 'edgeNone', 'edgeShadow', 'edgeOutline', 'background', 'opacity', 'align', 'left', 'center', 'right', 'sentences', 'speakerMark', 'speakerName', 'speakerColor', 'speakerOff', 'keep', 'place', 'top', 'middle', 'bottom', 'wide', 'reset',
] as const;
export const overlayTextsSchema = z.object(Object.fromEntries(OVERLAY_TEXTS.map(key => [key, label])) as Record<(typeof OVERLAY_TEXTS)[number], typeof label>).strict();
export type OverlayTexts = z.infer<typeof overlayTextsSchema>;

export const taskModelSchema = z.object({
  name: z.string().max(200), apiKey: z.string().max(2000), modelKey: z.string().min(1).max(200), endpoint: z.string().min(1).max(2000),
  apiFormat: z.enum(['chat_completions', 'responses']), outputTokenParameter: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
  /** USD per million tokens; zero counts as unknown. */
  price: z.object({ input: z.number().min(0), output: z.number().min(0) }).strict(),
}).strict();
export type TaskModel = z.infer<typeof taskModelSchema>;

const savedSelection = z.object({ recordId, updatedAt: z.number().int().nonnegative() }).strict();
export const notesRequestSchema = z.object({
  id: z.string().uuid(),
  source: z.union([
    z.object({ sessionId: z.string().min(1).max(80) }).strict(),
    savedSelection,
  ]),
  ids: z.array(z.string().min(1).max(40)).min(1).max(4800),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  model: taskModelSchema,
  language: z.enum(['zh', 'en', 'zh-Hant', 'ja']),
  tokenLimit: z.number().int().min(LIMITS.tokens.min).max(LIMITS.tokens.max),
  confirmed: z.literal(true),
}).strict();
export type NotesRequest = z.infer<typeof notesRequestSchema>;
export const speakerEditSchema = z.object({
  sessionId: z.string().min(1).max(80),
  edit: z.discriminatedUnion('action', [
    z.object({ action: z.literal('rename'), id: speakerId, name: speakerNameSchema }).strict(),
    z.object({ action: z.literal('assign'), unit: z.string().min(1).max(40), id: speakerId.nullable() }).strict(),
    z.object({ action: z.literal('create'), unit: z.string().min(1).max(40), name: speakerNameSchema }).strict(),
  ]),
}).strict();
export type SpeakerEdit = z.infer<typeof speakerEditSchema>;
export const SPEAKER_MARKS = ['name', 'color', 'off'] as const;

export const CAPTURE_KINDS = ['system', 'microphone', 'both'] as const;
export type CaptureKind = (typeof CAPTURE_KINDS)[number];
export const startRequestSchema = z.object({
  region: z.enum(REGIONS),
  language: z.enum(SPEECH_LANGUAGES),
  display: z.enum(DISPLAY_MODES),
  target: z.enum(TARGET_LANGUAGES),
  engine: z.enum(TRANSLATION_ENGINES),
  scene: z.enum(SCENES),
  sentenceSilence: z.literal(SENTENCE_SILENCES),
  diarization: z.boolean().optional(),
  smartSplit: z.boolean().optional(),
  autoSave: z.boolean().optional(),
  /** Always explicit per start. The normal acknowledgement alone cannot request microphone access. */
  microphone: z.object({ inputId: inputIdSchema, dual: z.boolean(), confirmed: z.literal(true) }).strict().optional(),
  pretranslate: z.boolean().optional(),
  glossary: z.string().max(GLOSSARY_MAX_CHARACTERS),
  limits: limitsSchema,
  /** Required when `engine` is the task model. */
  taskModel: taskModelSchema.nullable(),
  /** The user has read what is sent where. */
  acknowledged: z.literal(true),
  texts: overlayTextsSchema,
}).strict();
export type StartRequest = z.infer<typeof startRequestSchema>;

export const OVERLAY_FONT = Object.freeze({ min: 16, max: 96, step: 2, initial: 28 });
/** Of the text, and of what is behind it. Checked against the panel's page by a test. */
export const OVERLAY_COLORS = ['#ffffff', '#ffe45c', '#7fe3ff', '#93f0a8', '#ffb3cf', '#ffb35c', '#111113'] as const;
export const OVERLAY_BACKGROUNDS = ['#0a0a0c', '#14264a', '#ffffff'] as const;
export const OVERLAY_PLACES = ['top', 'middle', 'bottom', 'wide'] as const;
export type OverlayPlace = (typeof OVERLAY_PLACES)[number];
export const overlayStyleSchema = z.object({
  visible: z.boolean(), locked: z.boolean(),
  fontSize: z.number().int().min(OVERLAY_FONT.min).max(OVERLAY_FONT.max),
  /** Of the background, 0 to 100. */
  opacity: z.number().int().min(0).max(100),
  background: z.enum(OVERLAY_BACKGROUNDS),
  /** Of the line that is read first, and of the original under it. */
  color: z.enum(OVERLAY_COLORS), sourceColor: z.enum(OVERLAY_COLORS),
  /** The original beside a translation, in percent of `fontSize`. */
  sourceSize: z.number().int().min(50).max(100),
  font: z.enum(['sans', 'serif']), bold: z.boolean(),
  edge: z.enum(['none', 'shadow', 'outline']),
  align: z.enum(['left', 'center', 'right']),
  first: z.enum(['target', 'source']),
  /** How many are shown at most. */
  sentences: z.number().int().min(1).max(4),
  /** Stays until the next sentence, also through a long silence. */
  keep: z.boolean(),
  speakerMark: z.enum(SPEAKER_MARKS),
}).strict();
export type OverlayStyle = z.infer<typeof overlayStyleSchema>;
export const DEFAULT_OVERLAY: Readonly<OverlayStyle> = Object.freeze({
  visible: true, locked: false, fontSize: OVERLAY_FONT.initial, opacity: 65, background: '#0a0a0c', color: '#ffffff', sourceColor: '#ffffff', sourceSize: 70, font: 'sans', bold: true, edge: 'shadow', align: 'center', first: 'target', sentences: 2, keep: false, speakerMark: 'name',
});

const amount = z.number().nonnegative();
const count = z.number().int().nonnegative();
export const usageSchema = z.object({
  /** Seconds of sound: sent, and billed according to the service. */
  sentSeconds: amount, billedSeconds: amount,
  requests: count, inputTokens: count, outputTokens: count,
  /** Requests that were sent and never answered: they may have been billed. */
  unknownRequests: count,
  /** CNY. `pending` is reserved for what is under way, `unknown` for what was never answered. */
  cost: z.object({ confirmed: amount, pending: amount, unknown: amount }).strict(),
  /** USD, for the task model; null: not used or no price. */
  taskModelCost: amount.nullable(),
}).strict();
export type RealtimeUsage = z.infer<typeof usageSchema>;

export const connectionSchema = z.object({
  region: z.enum(REGIONS), workspaceId: z.string().max(63),
  /** `unreadable`: saved, but this system account cannot decrypt it any more. */
  key: z.enum(['missing', 'saved', 'session', 'unreadable']),
  /** The last characters, to tell keys apart. */
  hint: z.string().max(8),
}).strict();
export type Connection = z.infer<typeof connectionSchema>;

export const realtimeStatusSchema = z.object({
  /** Strictly increasing; an older status is dropped. */
  revision: count,
  phase: z.enum(REALTIME_PHASES),
  pauseReason: z.enum(PAUSE_REASONS).nullable(),
  /** Why the session paused or ended by itself. */
  error: realtimeErrorCodeSchema.nullable(),
  /** Nothing has been audible for a while: no task is open and nothing is billed. */
  standby: z.boolean(),
  session: z.object({
    capture: z.enum(CAPTURE_KINDS), inputLabel: z.string().max(256).optional(),
    autoSave: z.boolean().optional(), id: z.string().max(80), startedAt: count, region: z.enum(REGIONS), language: z.enum(SPEECH_LANGUAGES), target: z.enum(TARGET_LANGUAGES), engine: z.enum(TRANSLATION_ENGINES), limits: limitsSchema,
  }).strict().nullable(),
  display: z.enum(DISPLAY_MODES),
  recording: z.enum(['off', 'ready', 'saving', 'saved', 'failed']),
  activeRecord: recordId.optional(),
  speakers: z.enum(['off', 'pending', 'active', 'unassigned', 'unavailable']),
  /** Translation stopped by itself, while the speech goes on. */
  translationError: realtimeErrorCodeSchema.nullable(),
  activeMs: count,
  /** Sound that was captured but never sent. */
  lostMs: count,
  reconnects: count,
  /** 0 to 1, the loudest of the last moments. */
  level: z.number().min(0).max(1),
  usage: usageSchema,
  /** The middle of the last results: from the end of a sentence to its text, and on to its translation. */
  latency: z.object({ speechMs: count.nullable(), translationMs: count.nullable(), modelMs: count.nullable().optional(), earlyEnds: count.optional() }).strict(),
  waiting: count,
  untranslated: count,
  trimmed: count,
  connections: z.array(connectionSchema).max(REGIONS.length),
  /** False: the system cannot encrypt, so a key is kept only until FusionKit quits. */
  canSaveKey: z.boolean(),
  overlay: overlayStyleSchema,
  /** The subtitle window shows samples, to be set up without a session. */
  preview: z.boolean(),
  /** The keys that lock and unlock the subtitle window now; null: another program holds them, or the window is not open. */
  lockShortcut: z.string().max(60).nullable(),
  shortcuts: captionKeyState.optional(),
}).strict();
export type RealtimeStatus = z.infer<typeof realtimeStatusSchema>;

const cueSchema: z.ZodType<Cue> = z.object({
  id: z.string().max(40), epoch: count, sentence: count, beginMs: count, endMs: count.nullable(), source: z.string(), status: z.enum(['partial', 'final', 'interrupted']),
  language: z.string().max(20).nullable(), unit: z.string().max(40),
  part: count.optional(), estimated: z.boolean().optional(),
  speaker: speakerSchema.optional(), channel: z.enum(['MIC', 'SYS']).optional(),
  draft: z.object({ source: z.string(), text: z.string() }).strict().optional(),
  translation: z.object({ state: z.enum(['waiting', 'running', 'done', 'failed', 'skipped']), text: z.string(), language: z.string(), error: realtimeErrorCodeSchema.nullable() }).strict().nullable(),
}).strict();
export const cueEventSchema = z.object({
  /** One more than the event before, or the reader missed something and reads the snapshot again. */
  sequence: count, upsert: z.array(cueSchema), removed: z.array(z.string()),
}).strict();
export type CueEvent = z.infer<typeof cueEventSchema>;
export const realtimeSnapshotSchema = z.object({ status: realtimeStatusSchema, sequence: count, cues: z.array(cueSchema) }).strict();
export type RealtimeSnapshot = z.infer<typeof realtimeSnapshotSchema>;

const none = z.object({}).strict();
export const realtimeRequestSchemas = {
  getSnapshot: none,
  changeShortcut: changeCaptionKey,
  showMain: none,
  start: startRequestSchema,
  pause: none,
  /** The limits as they are now: raising them is how a session that reached one goes on. */
  resume: z.object({ limits: limitsSchema }).strict(),
  stop: none,
  editSpeaker: speakerEditSchema,
  makeNotes: notesRequestSchema,
  closeNotes: z.object({ id: z.string().uuid() }).strict(),
  exportNotes: z.object({ id: z.string().uuid(), format: z.enum(DOCUMENT_FORMATS), name: label, labels: noteLabelsSchema }).strict(),
  saveRecord: z.object({ sessionId: z.string().min(1).max(80) }).strict(),
  listRecords: none,
  listInputs: none,
  readRecord: z.object({ id: recordId }).strict(),
  deleteRecord: z.object({ id: recordId }).strict(),
  setDisplay: z.object({ display: z.enum(DISPLAY_MODES) }).strict(),
  setOverlay: overlayStyleSchema.partial().strict(),
  resetOverlay: none,
  /** Opens the panel of the subtitle window; without a session, over samples. */
  adjustOverlay: z.object({ display: z.enum(DISPLAY_MODES), texts: overlayTextsSchema }).strict(),
  closePreview: none,
  /** Null: every sentence that has none. */
  translate: z.object({ unit: z.string().max(40).nullable() }).strict(),
  clear: none,
  saveConnection: z.object({ region: z.enum(REGIONS), workspaceId: workspaceIdSchema, /** Null keeps the saved one. */ apiKey: z.string().trim().min(8).max(400).regex(/^[\x21-\x7e]+$/).nullable() }).strict(),
  forgetKey: z.object({ region: z.enum(REGIONS) }).strict(),
  testConnection: z.object({ region: z.enum(REGIONS), model: z.enum(MT_MODELS).nullable() }).strict(),
  openPrivacySettings: z.object({ microphone: z.boolean().optional() }).strict(),
  /** Asks where to save; the content is what the page shows. */
  exportSubtitles: z.object({ record: savedSelection.optional(), format: z.enum([...EXPORT_FORMATS, ...DOCUMENT_FORMATS]), content: z.enum(DISPLAY_MODES), name: z.string().min(1).max(60) }).strict(),
  /** Writes the session for Subtitle Studio to read; the file goes when FusionKit quits. */
  prepareStudio: z.object({ content: z.enum(DISPLAY_MODES), name: z.string().min(1).max(60) }).strict(),
} as const;
export type RealtimeMethod = keyof typeof realtimeRequestSchemas;
export type RealtimeRequest<K extends RealtimeMethod> = z.input<(typeof realtimeRequestSchemas)[K]>;
export interface RealtimeValues {
  changeShortcut: object; showMain: object;
  getSnapshot: RealtimeSnapshot; start: object; pause: object; resume: object; stop: object; editSpeaker: object; setDisplay: object; setOverlay: object; resetOverlay: object; adjustOverlay: object; closePreview: object;
  translate: { units: number }; clear: object; saveConnection: { stored: boolean }; forgetKey: object;
  /** What each part answered; null: it works, or it was not asked. */
  testConnection: { speech: RealtimeErrorCode | null; translation: RealtimeErrorCode | null };
  openPrivacySettings: object;
  /** Null: the user cancelled. */
  exportSubtitles: { fileName: string; path: string; missing: number } | null;
  listInputs: InputDevice[];
  listRecords: { entries: RecordInfo[]; unreadable: number };
  readRecord: Transcript;
  saveRecord: { id: string };
  makeNotes: NotesResult;
  closeNotes: object;
  exportNotes: RealtimeValues['exportSubtitles'];
  deleteRecord: object;
  prepareStudio: { path: string; missing: number };
}
export type RealtimeResult<T> = { ok: true; value: T } | { ok: false; error: { code: RealtimeErrorCode } };
export type RealtimeApi = { readonly supported: boolean; readonly platform: 'win32' | 'darwin' | 'other' } & {
  [K in RealtimeMethod]: (request: RealtimeRequest<K>) => Promise<RealtimeResult<RealtimeValues[K]>>;
} & { onShortcut(listener: (event: CaptionShortcutEvent) => void): () => void; onStatus(listener: (status: RealtimeStatus) => void): () => void; onCues(listener: (event: CueEvent) => void): () => void };
export type { Region };
