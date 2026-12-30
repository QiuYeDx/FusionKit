import type { EditorInvitation } from '../../subtitle-studio/editor-return-contract';
import { DEFAULT_STUDIO_TRANSCRIPTION_MODE, JAPANESE_ASMR_MODEL_ID, JAPANESE_ASMR_VAD_MODEL_ID, type StudioTranscriptionMode } from '../../subtitle-studio/transcription/japanese-asmr-contract';
import { StudioError, type ErrorCode } from '../../subtitle-studio/domain';
import { speechResourceIsBusy, type SpeechResourcesNotifications, type SpeechResourcesStatus } from '../../speech-resources/events';
import type { StudioResult, SubtitleStudioApi, TranscriptionMediaSelection, TranscriptionPathSelection, TranscriptionResourceJob, TranscriptionResources,
  TranscriptionRuntimeSummary } from '../../subtitle-studio/ipc-contract';
import { LOCAL_SUBTITLE_PRODUCTION_CONTRACT } from '../../subtitle-studio/transcription/domain';
import { localSubtitleAuthorizedMediaSchema, localSubtitleMediaProbeSummarySchema, type LocalSubtitleAuthorizedMedia,
  type LocalSubtitleMediaProbeSummary, type LocalSubtitleManagedResourceSummary } from '../../subtitle-studio/transcription/ipc-contract';
import { enqueueTranscriptionRequestSchema, STUDIO_TRANSCRIPTION_MAX_FILES, STUDIO_TRANSCRIPTION_PATH_LIMIT, transcriptionTaskConfigSchema, transcriptionTaskSummarySchema,
  type EnqueueTranscriptionRequest, type TranscriptionBatchAdmission, type TranscriptionTaskSummary } from '../../subtitle-studio/transcription/task-contract';
import { automaticTranslationRequestSchema, type AutomaticTranslationRequest } from '../../subtitle-studio/automatic-translation-contract';
import { DEFAULT_STUDIO_TRANSCRIPTION_CONFIG, DEFAULT_TRANSCRIPTION_PREFERENCES, automaticTranslationPreferencesSchema, readTranscriptionPreferences,
  automaticKnowledgePreferencesSchema, type AutomaticKnowledgePreferences, type AutomaticTranslationPreferences, type TranscriptionPreferences } from '../../subtitle-studio/transcription/preferences-contract';
import { knowledgeSelectionSchema, type KnowledgeSelection } from '../../translation-knowledge/execution-contract';
import type { LibrarySnapshot } from '../../translation-knowledge/ipc-contract';
import { automaticExportFromPreferences, automaticExportPreferencesSchema, DEFAULT_AUTOMATIC_EXPORT_PREFERENCES,
  type AutomaticExportPreferences, type AutomaticExportSpec } from '../../subtitle-studio/automatic-export-contract';
import { transcriptionAudioTypeOf, withTranscriptionAudioType, type TranscriptionAudioType } from '../../subtitle-studio/transcription-audio-profiles';
import { fitTranscriptionConfig, transcriptionModelMismatch } from '../../subtitle-studio/transcription-model-profiles';
import { useStudioPreferences } from '../../store/tools/subtitle-studio/preferences';
import useModelStore from '../../store/useModelStore';
export { DEFAULT_STUDIO_TRANSCRIPTION_CONFIG } from '../../subtitle-studio/transcription/preferences-contract';

type Config = EnqueueTranscriptionRequest['config'];
type Api = Pick<SubtitleStudioApi, 'selectTranscriptionMedia' | 'dropTranscriptionMedia' | 'authorizeTranscriptionPaths' | 'probeTranscriptionMedia' | 'revokeTranscriptionMedia'
  | 'inspectTranscriptionRuntime' | 'listTranscriptionResources' | 'importTranscriptionModel' | 'installTranscriptionResource'
  | 'deleteTranscriptionResource' | 'cancelTranscriptionResourceJob' | 'enqueueTranscription' | 'listTranscriptionTasks' | 'cancelTranscriptionTask' | 'removeTranscriptionTask'
  | 'retryTranscriptionTask'> & Partial<Pick<SubtitleStudioApi, 'listTranscriptionReview'>>;
/** What a one-click retry changes: the audio type or the device; anything else is the task's own settings. */
export type TranscriptionRetryChoice = Omit<Parameters<Api['retryTranscriptionTask']>[0], 'taskId'>;
type Timer = () => void;
export type MediaAdmission = 'added' | 'existing' | 'failed' | 'pending';
export interface StudioTranscriptionDraft {
  readonly id: string; readonly displayName: string;
  readonly media?: LocalSubtitleAuthorizedMedia; readonly probe?: LocalSubtitleMediaProbeSummary;
  readonly audioStreamId?: string;
  /** In-memory link only. The project identity stays in the editor process. */
  readonly editor?: EditorInvitation;
  readonly status: 'ready' | 'error' | 'expired' | 'probing' | 'submitting' | 'submission_unknown';
  readonly error?: ErrorCode;
}
export interface StudioTranscriptionState {
  readonly phase: 'idle' | 'loading' | 'ready';
  readonly runtime: TranscriptionRuntimeSummary | null;
  readonly resources: readonly LocalSubtitleManagedResourceSummary[];
  readonly resourceJobs: readonly TranscriptionResourceJob[];
  /** Jobs started by importing a model file (the others download), so a failure is described right. */
  readonly importJobIds: readonly string[];
  readonly sharedResources?: SpeechResourcesStatus;
  readonly drafts: readonly StudioTranscriptionDraft[];
  readonly tasks: readonly TranscriptionTaskSummary[];
  /** Tasks this window started with the automatic device, so a CPU result can say why. */
  readonly autoDeviceTaskIds: readonly string[];
  /** Failed or empty tasks whose file was moved or modified after they ran: a retry needs the file added again. */
  readonly sourceChangedTaskIds: readonly string[];
  readonly config: Config;
  readonly mode?: StudioTranscriptionMode;
  readonly asmrDevice?: Config['devicePreference'];
  /** Japanese ASMR: results with ranges to check wait for the user before automatic translation and export. Off by default. */
  readonly asmrHoldOnReview?: boolean;
  readonly autoTranslation: AutomaticTranslationPreferences;
  readonly autoTranslationReady: boolean;
  /** Write each result next to its media when it is done (Studio setting). */
  readonly autoExport: AutomaticExportPreferences;
  readonly autoKnowledgeLibrary: LibrarySnapshot | null;
  readonly autoKnowledgeLoading: boolean;
  readonly autoKnowledgeStale: boolean;
  readonly error: ErrorCode | null;
  readonly selecting: boolean; readonly submitting: boolean; readonly refreshing: boolean;
  readonly resourceActions: readonly string[]; readonly taskActions: readonly string[];
  readonly cancellingTaskIds: readonly string[]; readonly cleanupPendingCount: number;
  readonly queueAction: QueueAction | null;
  readonly queueResult: QueueActionResult | null;
}
/** A prepared batch carries preferences, never an API key or a writable Studio preference override. */
export interface TranscriptionBatchSettings {
  readonly config: Config;
  readonly autoTranslation: AutomaticTranslationPreferences;
  readonly knowledgeGeneration?: number;
}
export type QueueAction = 'clear_completed' | 'clear_terminal' | 'cancel_active';
export interface QueueActionResult {
  readonly action: QueueAction; readonly succeeded: number; readonly failed: number; readonly skipped: number;
}
export interface StudioTranscriptionControllerOptions {
  readonly sharedResources?: SpeechResourcesNotifications;
  readonly getApi?: () => Api; readonly now?: () => number;
  readonly schedule?: (callback: () => void, delayMs: number) => Timer;
  readonly taskPollIntervalMs?: number; readonly resourcePollIntervalMs?: number;
  readonly cleanupRetryDelaysMs?: readonly number[]; readonly cleanupAttemptTimeoutMs?: number;
  readonly preferences?: { read(): unknown; write(value: TranscriptionPreferences): void };
  /** The mode used until a saved choice says otherwise. Without it a new controller starts in the standard mode. */
  readonly defaultMode?: StudioTranscriptionMode;
  readonly resolveAutomaticTranslation?: (value: AutomaticTranslationPreferences) => AutomaticTranslationRequest | null;
  readonly readAutomaticKnowledge?: () => Promise<LibrarySnapshot>;
}
export const automaticKnowledgeTargetLanguage = (language: string) => language === 'zh' ? 'zh-Hans' : language;
export type AutomaticKnowledgeProblem = 'library' | 'source' | 'resources' | 'language';
/** Check shared references before submission; cue-dependent checks happen after transcription. */
export function getAutomaticKnowledgeProblem(value: AutomaticKnowledgePreferences, target: string, englishOutput: boolean, library: LibrarySnapshot | null): AutomaticKnowledgeProblem | null {
  if (!library) return 'library';
  const source = englishOutput ? 'en' : value.sourceLanguage;
  if (!source) return 'source';
  const selected = value.collectionIds.map(id => library.data.collections.find(item => item.id === id));
  if (selected.some(item => !item || item.archived)
    || value.disabledEntryIds.some(id => !library.data.entries.some(item => item.id === id && value.collectionIds.includes(item.collectionId)))) return 'resources';
  const languagePair = { source, target: automaticKnowledgeTargetLanguage(target) };
  if (!knowledgeSelectionSchema.shape.languagePair.safeParse(languagePair).success
    || selected.some(item => item!.languagePair.source !== languagePair.source || item!.languagePair.target !== languagePair.target)) return 'language';
  return null;
}
function freezeAutomatic(value: AutomaticTranslationPreferences): AutomaticTranslationPreferences {
  const copy = structuredClone(value);
  if (copy.knowledge) {
    Object.freeze(copy.knowledge.collectionIds); Object.freeze(copy.knowledge.disabledEntryIds); Object.freeze(copy.knowledge);
  }
  return Object.freeze(copy);
}
const activeTask = (task: TranscriptionTaskSummary) => !['completed', 'no_content', 'failed', 'cancelled'].includes(task.status);
const activeResource = (job: TranscriptionResourceJob) => !['completed', 'failed', 'cancelled'].includes(job.status);
const asError = (error: unknown): ErrorCode => error instanceof StudioError ? error.code : 'transcription_failed';
const freezeConfig = (config: Config): Config => Object.freeze({ ...config, advanced: Object.freeze({ ...config.advanced }) });
async function unwrap<T>(operation: Promise<StudioResult<T>>): Promise<T> {
  const result = await operation;
  if (!result.ok) throw new StudioError(result.error);
  return result.value;
}
export type TranscriptionReadinessReason = 'busy' | 'uncertain_submission' | 'configuration_invalid' | 'runtime_not_ready'
  | 'model_not_ready' | 'vad_not_ready' | 'accelerator_not_ready' | 'device_unavailable' | 'no_media' | 'automatic_translation_not_ready';
export function effectiveTranscriptionConfig(state: Pick<StudioTranscriptionState, 'config' | 'mode' | 'asmrDevice'>): Config {
  if (state.mode !== 'japanese_asmr') return state.config;
  return { ...DEFAULT_STUDIO_TRANSCRIPTION_CONFIG, mode: 'japanese_asmr', modelId: JAPANESE_ASMR_MODEL_ID,
    devicePreference: state.asmrDevice ?? state.config.devicePreference, language: 'ja', windowStrategy: 'fixed_v1' };
}
/**
 * Readiness for the batch about to be submitted. `mode` is the mode that batch runs in, which a caller such as the
 * assistant may set for one batch without changing the mode the page shows.
 */
export function getTranscriptionReadiness(state: StudioTranscriptionState, mode: StudioTranscriptionMode | undefined = state.mode): { canEnqueue: boolean; readyCount: number; reason: TranscriptionReadinessReason | null } {
  const config = effectiveTranscriptionConfig(mode === state.mode ? state : { ...state, mode });
  const readyCount = state.drafts.filter(draft => draft.status === 'ready').length;
  const reason: TranscriptionReadinessReason | null = state.submitting || state.selecting ? 'busy'
    : state.drafts.some(draft => draft.status === 'submission_unknown') ? 'uncertain_submission'
      : !enqueueTranscriptionRequestSchema.safeParse({ files: [{ fileToken: 'validation-token' }], config: config }).success
        || transcriptionModelMismatch(config) ? 'configuration_invalid'
        : state.autoTranslation.enabled && !state.autoTranslationReady ? 'automatic_translation_not_ready'
        : state.runtime?.status !== 'verified' ? 'runtime_not_ready'
          : !state.resources.some(resource => resource.resourceType === 'model' && resource.resourceId === config.modelId && resource.status === 'ready') ? 'model_not_ready'
            : config.vadEnabled && !state.resources.some(resource => resource.resourceId === (mode === 'japanese_asmr' ? JAPANESE_ASMR_VAD_MODEL_ID : LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.id) && resource.status === 'ready') ? 'vad_not_ready'
              : (config.devicePreference === 'cuda' && state.runtime.target.platform !== 'win32')
                || (config.devicePreference === 'metal' && state.runtime.target.platform !== 'darwin') ? 'device_unavailable'
              : config.devicePreference === 'cuda' && !state.resources.some(resource => resource.resourceType === 'accelerator' && resource.compatibleBackends.includes('cuda') && resource.status === 'ready') ? 'accelerator_not_ready'
                : !readyCount ? 'no_media' : null;
  return { canEnqueue: reason === null, readyCount, reason };
}
interface Revocation {
  readonly media: LocalSubtitleAuthorizedMedia; attempts: number; inFlight: boolean; timer?: Timer;
}

/** One renderer-session owner. Route subscribers are views, not capability or task owners. */
export class StudioTranscriptionController {
  private readonly api: () => Api;
  private readonly now: () => number;
  private readonly schedule: (callback: () => void, delayMs: number) => Timer;
  private readonly taskInterval: number;
  private readonly resourceInterval: number;
  private readonly retryDelays: readonly number[];
  private readonly revokeTimeout: number;
  private readonly subscribers = new Set<() => void>();
  private readonly revocations = new Map<string, Revocation>();
  private readonly resourceActions = new Set<string>();
  private readonly importJobs = new Set<string>();
  private readonly editorTasks = new Map<string, EditorInvitation>();
  private readonly editorDocuments = new Map<string, EditorInvitation>();
  editorFor = (documentId: string) => this.editorDocuments.get(documentId);
  private readonly autoDeviceTasks = new Set<string>();
  private readonly sourceChanged = new Set<string>();
  private readonly taskActions = new Set<string>();
  private readonly cancelling = new Set<string>();
  private readonly probing = new Map<string, object>();
  private state: StudioTranscriptionState = Object.freeze({ phase: 'idle', runtime: null, resources: [], resourceJobs: [], importJobIds: [], drafts: [], tasks: [], autoDeviceTaskIds: [], sourceChangedTaskIds: [],
    config: DEFAULT_STUDIO_TRANSCRIPTION_CONFIG, autoTranslation: DEFAULT_TRANSCRIPTION_PREFERENCES.autoTranslation, autoTranslationReady: true,
    autoExport: DEFAULT_AUTOMATIC_EXPORT_PREFERENCES,
    autoKnowledgeLibrary: null, autoKnowledgeLoading: false, autoKnowledgeStale: false,
    error: null, selecting: false, submitting: false, refreshing: false,
    resourceActions: [], taskActions: [], cancellingTaskIds: [], cleanupPendingCount: 0, queueAction: null, queueResult: null });
  private queueOperation?: Promise<QueueActionResult>;
  private startOperation?: Promise<void>;
  private refreshOperation?: Promise<void>;
  private taskRead?: Promise<void>;
  private resourceRead?: Promise<void>;
  private selection?: Promise<void>;
  private enqueueOperation?: Promise<TranscriptionBatchAdmission | null>;
  private taskVersion = 0;
  private resourceVersion = 0;
  private taskDirty = false;
  private resourceDirty = false;
  private nextTasksAt = 0;
  private nextResourcesAt = 0;
  private pollTimer?: Timer;
  private draftSequence = 0;
  private disposed = false;
  private configTouched = false;
  private receivedResources = false;
  private readonly sharedApi?: SpeechResourcesNotifications;
  private readonly unsubscribeShared?: () => void;
  private sharedRevision = -1;
  private sharedStatusRead?: Promise<void>;
  private readonly preferences?: StudioTranscriptionControllerOptions['preferences'];
  private readonly resolveAutomatic?: StudioTranscriptionControllerOptions['resolveAutomaticTranslation'];
  private readonly readAutomaticKnowledge: () => Promise<LibrarySnapshot>;
  private automaticKnowledgeRead?: Promise<LibrarySnapshot | null>;

  constructor(options: StudioTranscriptionControllerOptions = {}) {
    this.preferences = options.preferences; this.resolveAutomatic = options.resolveAutomaticTranslation;
    this.readAutomaticKnowledge = options.readAutomaticKnowledge ?? (async () => {
      const result = await window.translationKnowledge.read();
      if (!result.ok) throw new Error(result.error);
      return result.value;
    });
    if (options.defaultMode) this.state = Object.freeze({ ...this.state, mode: options.defaultMode });
    if (this.preferences) {
      let value: unknown;
      try { value = this.preferences.read(); } catch { /* Defaults keep the tool usable. */ }
      const saved = readTranscriptionPreferences(value);
      this.state = Object.freeze({ ...this.state, config: freezeConfig(fitTranscriptionConfig(saved.config)), mode: saved.mode ?? this.state.mode, asmrDevice: saved.asmrDevice, asmrHoldOnReview: saved.asmrHoldOnReview, autoTranslation: freezeAutomatic(saved.autoTranslation),
        autoExport: Object.freeze({ ...DEFAULT_AUTOMATIC_EXPORT_PREFERENCES, ...saved.autoExport }) });
      this.configTouched = true;
    }
    this.api = options.getApi ?? (() => window.subtitleStudio);
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? ((callback, delay) => { const timer = setTimeout(callback, delay); return () => clearTimeout(timer); });
    this.taskInterval = options.taskPollIntervalMs ?? 1000;
    this.resourceInterval = options.resourcePollIntervalMs ?? 2000;
    this.retryDelays = options.cleanupRetryDelaysMs ?? [250, 1000, 5000, 15000, 60000];
    this.revokeTimeout = options.cleanupAttemptTimeoutMs ?? 5000;
    this.sharedApi = options.sharedResources ?? (typeof window === 'undefined' ? undefined : window.speechResources);
    this.unsubscribeShared = this.sharedApi?.onChanged(({ revision }) => {
      if (revision <= this.sharedRevision || this.disposed) return;
      this.sharedRevision = revision;
      this.resourceVersion++; this.resourceDirty = true; this.nextResourcesAt = this.now();
      if (this.startOperation) void this.readResources();
    });
    this.refreshTranslationConfiguration();
  }
  getState = (): StudioTranscriptionState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener);
    if (!this.startOperation) void this.start();
    else if (this.state.phase === 'ready') void this.readTasks();
    this.armPoll(); this.retryCleanup();
    return () => { this.subscribers.delete(listener); this.armPoll(); };
  };
  private emit(change: Partial<StudioTranscriptionState> = {}) {
    if (this.disposed) return;
    if (change.tasks && this.editorTasks.size) {
      const present = new Set<string>();
      for (const task of change.tasks) {
        const editor = this.editorTasks.get(task.taskId);
        if (!editor) continue;
        present.add(task.taskId);
        if (task.status === 'completed' && task.documentId) {
          this.editorDocuments.set(task.documentId, editor);
          this.editorTasks.delete(task.taskId);
        }
      }
      for (const id of this.editorTasks.keys()) if (!present.has(id)) this.editorTasks.delete(id);
      while (this.editorDocuments.size > 40) this.editorDocuments.delete(this.editorDocuments.keys().next().value!);
    }
    this.state = Object.freeze({ ...this.state, ...change,
      resourceActions: Object.freeze([...this.resourceActions]), importJobIds: Object.freeze([...this.importJobs]), taskActions: Object.freeze([...this.taskActions]),
      autoDeviceTaskIds: Object.freeze([...this.autoDeviceTasks]), sourceChangedTaskIds: Object.freeze([...this.sourceChanged]),
      cancellingTaskIds: Object.freeze([...this.cancelling]), cleanupPendingCount: this.revocations.size });
    for (const listener of [...this.subscribers]) { try { listener(); } catch { /* View observers cannot interrupt capability bookkeeping. */ } }
  }
  clearError = () => { this.emit({ error: null }); };
  start = (): Promise<void> => {
    if (this.startOperation) return this.startOperation;
    this.startOperation = Promise.resolve().then(async () => {
      await this.readTasks();
      await Promise.allSettled([this.readResources(), this.state.tasks.some(activeTask) ? Promise.resolve() : this.readRuntime()]);
      this.expireDrafts(); this.emit({ phase: 'ready' }); this.armPoll();
    }).catch(error => { this.emit({ phase: 'ready', error: asError(error) }); });
    this.emit({ phase: 'loading' });
    return this.startOperation;
  };
  refresh = (): Promise<void> => {
    if (this.refreshOperation) return this.refreshOperation;
    if (!this.startOperation) return this.start();
    this.refreshOperation = Promise.resolve().then(async () => {
      await this.startOperation;
      await this.readTasks();
      await Promise.allSettled([this.readResources(), this.state.tasks.some(activeTask) || this.state.submitting ? Promise.resolve() : this.readRuntime()]);
      this.expireDrafts(); this.retryCleanup();
    }).catch(error => { this.emit({ error: asError(error) }); }).finally(() => {
      this.refreshOperation = undefined; this.emit({ refreshing: false }); this.armPoll();
    });
    this.emit({ refreshing: true, error: null });
    return this.refreshOperation;
  };
  private async readRuntime() {
    try { const runtime = await unwrap(this.api().inspectTranscriptionRuntime({})); this.emit({ runtime }); }
    catch (error) { this.emit({ error: asError(error) }); }
  }
  private readTasks(): Promise<void> {
    if (this.taskRead) return this.taskRead;
    if (this.taskActions.size || this.state.submitting) { this.taskDirty = true; return Promise.resolve(); }
    const version = this.taskVersion;
    this.taskDirty = false;
    this.taskRead = Promise.resolve().then(async () => {
      const raw = await unwrap(this.api().listTranscriptionTasks({}));
      const tasks = Object.freeze(raw.map(value => Object.freeze(transcriptionTaskSummarySchema.parse(value))));
      if (version !== this.taskVersion || this.taskActions.size || this.state.submitting) { this.taskDirty = true; return; }
      for (const id of this.cancelling) if (!tasks.some(task => task.taskId === id && activeTask(task))) this.cancelling.delete(id);
      for (const id of this.autoDeviceTasks) if (!tasks.some(task => task.taskId === id)) this.autoDeviceTasks.delete(id);
      for (const id of this.sourceChanged) if (!tasks.some(task => task.taskId === id)) this.sourceChanged.delete(id);
      this.emit({ tasks });
    }).catch(error => { this.emit({ error: asError(error) }); }).finally(() => {
      this.taskRead = undefined;
      this.nextTasksAt = this.now() + (this.state.tasks.some(activeTask) ? this.taskInterval : Math.max(this.taskInterval, 2000));
      if (this.taskDirty && !this.taskActions.size && !this.state.submitting) { this.nextTasksAt = this.now(); }
      this.armPoll();
    });
    return this.taskRead;
  }
  private readResources(): Promise<void> {
    if (this.resourceRead) return this.resourceRead;
    if (this.resourceActions.size) { this.resourceDirty = true; return Promise.resolve(); }
    const version = this.resourceVersion;
    this.resourceDirty = false;
    this.resourceRead = Promise.resolve().then(async () => {
      const result = await unwrap(this.api().listTranscriptionResources({}));
      if (version !== this.resourceVersion || this.resourceActions.size) { this.resourceDirty = true; return; }
      this.installResourceSnapshot(result);
    }).catch(error => { this.emit({ error: asError(error) }); }).finally(() => {
      this.resourceRead = undefined; this.nextResourcesAt = this.now() + this.resourceInterval;
      if (this.resourceDirty && !this.resourceActions.size) this.nextResourcesAt = this.now();
      this.armPoll();
    });
    return this.resourceRead;
  }
  private installResourceSnapshot(result: TranscriptionResources) {
    let config = this.state.config;
    if (!this.receivedResources && !this.configTouched && !result.resources.some(resource => resource.resourceType === 'model' && resource.resourceId === config.modelId)) {
      const model = result.resources.find(resource => resource.resourceType === 'model' && resource.isDefault)
        ?? result.resources.find(resource => resource.resourceType === 'model');
      if (model) config = freezeConfig({ ...config, modelId: model.resourceId });
    }
    this.receivedResources = true;
    this.emit({ resources: Object.freeze(result.resources.map(resource => Object.freeze({ ...resource }))),
      resourceJobs: Object.freeze(result.jobs.map(job => Object.freeze({ ...job }))), sharedResources: result.shared, config });
  }
  refreshSharedStatus = (): Promise<void> => {
    if (!this.sharedApi || this.disposed) return Promise.resolve();
    if (this.sharedStatusRead) return this.sharedStatusRead;
    this.sharedStatusRead = this.sharedApi.getStatus().then(status => {
      if (JSON.stringify(status) !== JSON.stringify(this.state.sharedResources)) this.emit({ sharedResources: status });
    }).catch(() => { /* Resource reads and mutations report actionable errors. */ }).finally(() => { this.sharedStatusRead = undefined; });
    return this.sharedStatusRead;
  };
  private armPoll() {
    this.pollTimer?.(); this.pollTimer = undefined;
    if (this.disposed || this.state.phase !== 'ready') return;
    const due: number[] = [];
    if (!this.taskRead && !this.taskActions.size && !this.state.submitting
      && (this.subscribers.size || this.state.tasks.some(activeTask) || this.taskDirty || this.state.drafts.some(draft => draft.status === 'submission_unknown'))) due.push(this.nextTasksAt);
    if (!this.resourceRead && !this.resourceActions.size && (this.state.resourceJobs.some(activeResource) || this.resourceDirty)) due.push(this.nextResourcesAt);
    for (const draft of this.state.drafts) if (draft.media && ['ready', 'error'].includes(draft.status)) due.push(draft.media.expiresAt);
    if (!due.length) return;
    this.pollTimer = this.schedule(() => {
      this.pollTimer = undefined;
      this.expireDrafts();
      if (this.nextTasksAt <= this.now() && (this.subscribers.size || this.state.tasks.some(activeTask) || this.taskDirty
        || this.state.drafts.some(draft => draft.status === 'submission_unknown'))) void this.readTasks();
      if (this.nextResourcesAt <= this.now() && (this.state.resourceJobs.some(activeResource) || this.resourceDirty)) void this.readResources();
      this.armPoll();
    }, Math.max(1, Math.min(...due) - this.now()));
  }
  private expireDrafts() {
    let changed = false;
    const drafts = this.state.drafts.map(draft => {
      if (draft.media && draft.media.expiresAt <= this.now() && ['ready', 'error'].includes(draft.status)) {
        changed = true; return Object.freeze({ ...draft, status: 'expired' as const, error: 'access_denied' as const });
      }
      return draft;
    });
    if (changed) this.emit({ drafts: Object.freeze(drafts) });
  }
  setConfig = (value: Config): void => {
    if (this.state.submitting) return;
    const parsed = transcriptionTaskConfigSchema.safeParse(value);
    if (!parsed.success) { this.emit({ error: 'invalid_input' }); return; }
    this.configTouched = true;
    // What the model cannot do falls back (English output to the original language, its own language, no hint).
    this.emit({ config: freezeConfig(fitTranscriptionConfig(parsed.data)), error: null });
    this.refreshTranslationConfiguration(); this.savePreferences();
  };
  setMode = (mode: StudioTranscriptionMode): void => {
    if (this.state.submitting) return;
    this.emit({ mode, error: null });
    this.refreshTranslationConfiguration();
    this.savePreferences();
  };
  setDevice = (devicePreference: Config['devicePreference']): void => {
    if (this.state.submitting) return;
    if (this.state.mode !== 'japanese_asmr') { this.setConfig({ ...this.state.config, devicePreference }); return; }
    this.emit({ asmrDevice: devicePreference, error: null });
    this.savePreferences();
  };
  setAsmrHoldOnReview = (asmrHoldOnReview: boolean): void => {
    if (this.state.submitting) return;
    this.emit({ asmrHoldOnReview, error: null });
    this.savePreferences();
  };
  listReview = (taskId: string, offset: number, optional = false) => {
    const api = this.api();
    if (!api.listTranscriptionReview) return Promise.reject(new StudioError('unsupported_feature'));
    return unwrap(api.listTranscriptionReview({ taskId, offset, limit: 50, ...(optional ? { optional } : {}) }));
  };
  /** A non-standard audio type tunes voice detection, so choosing one also turns it on. */
  setAudioType = (type: TranscriptionAudioType): void => {
    const config = this.state.config;
    this.setConfig({ ...config, ...(type === 'standard' ? {} : { vadEnabled: true }), advanced: withTranscriptionAudioType(config.advanced, type) });
  };
  /**
   * Turning voice detection off returns pause-based chunking and the audio type to their standard choices,
   * which need it. True when that changed the audio type, so the view can say why.
   */
  setVadEnabled = (enabled: boolean): boolean => {
    const config = this.state.config, reset = !enabled && transcriptionAudioTypeOf(config.advanced) !== 'standard';
    this.setConfig({ ...config, vadEnabled: enabled, ...(!enabled ? { windowStrategy: 'fixed_v1' as const, advanced: withTranscriptionAudioType(config.advanced, 'standard') } : {}) });
    return reset && !this.state.config.vadEnabled;
  };
  setAutoTranslation = (value: AutomaticTranslationPreferences): void => {
    if (this.state.submitting) return;
    const parsed = automaticTranslationPreferencesSchema.safeParse(value);
    if (!parsed.success) { this.emit({ error: 'invalid_input' }); return; }
    this.emit({ autoTranslation: freezeAutomatic(parsed.data), error: null });
    this.refreshTranslationConfiguration(); this.savePreferences();
  };
  setAutoExport = (value: AutomaticExportPreferences): void => {
    if (this.state.submitting) return;
    const parsed = automaticExportPreferencesSchema.safeParse(value);
    if (!parsed.success) { this.emit({ error: 'invalid_input' }); return; }
    this.emit({ autoExport: Object.freeze(parsed.data), error: null });
    this.savePreferences();
  };
  setAutomaticKnowledge = (value: AutomaticKnowledgePreferences, generation: number): boolean => {
    if (this.state.submitting || this.state.autoKnowledgeLoading || this.state.autoKnowledgeLibrary?.generation !== generation) return false;
    const parsed = automaticKnowledgePreferencesSchema.safeParse(value);
    if (!parsed.success || getAutomaticKnowledgeProblem(parsed.data, this.state.autoTranslation.language, effectiveTranscriptionConfig(this.state).taskMode === 'translate_to_english', this.state.autoKnowledgeLibrary)) return false;
    this.emit({ autoKnowledgeStale: false });
    this.setAutoTranslation({ ...this.state.autoTranslation, knowledge: parsed.data });
    return true;
  };
  refreshAutomaticKnowledge = (): Promise<LibrarySnapshot | null> => {
    if (this.automaticKnowledgeRead) return this.automaticKnowledgeRead;
    if (this.disposed) return Promise.resolve(null);
    this.automaticKnowledgeRead = Promise.resolve().then(() => this.readAutomaticKnowledge()).then(value => {
      if (this.disposed) return null;
      const library = structuredClone(value);
      this.emit({ autoKnowledgeLibrary: library, autoKnowledgeStale: this.state.autoKnowledgeStale
        || this.state.autoKnowledgeLibrary !== null && this.state.autoKnowledgeLibrary.generation !== library.generation });
      return library;
    }).catch(() => { this.emit({ autoKnowledgeLibrary: null }); return null; }).finally(() => {
      this.automaticKnowledgeRead = undefined; this.emit({ autoKnowledgeLoading: false }); this.refreshTranslationConfiguration();
    });
    this.emit({ autoKnowledgeLoading: true }); this.refreshTranslationConfiguration();
    return this.automaticKnowledgeRead;
  };
  private savePreferences() {
    try { this.preferences?.write({ version: 1, config: this.state.config, mode: this.state.mode, asmrDevice: this.state.asmrDevice, ...(this.state.asmrHoldOnReview !== undefined ? { asmrHoldOnReview: this.state.asmrHoldOnReview } : {}), autoTranslation: this.state.autoTranslation, autoExport: this.state.autoExport }); }
    catch { /* The in-memory choice and current operation remain valid. */ }
  }
  private automaticRequest(mode: StudioTranscriptionMode | undefined = this.state.mode, batch?: TranscriptionBatchSettings): AutomaticTranslationRequest | undefined {
    const automatic = batch?.autoTranslation ?? this.state.autoTranslation;
    if (!automatic.enabled) return;
    try {
      if (batch && !automaticTranslationPreferencesSchema.safeParse(automatic).success) return;
      const resolved = this.resolveAutomatic?.(automatic);
      if (!resolved) return;
      const config = batch?.config ?? effectiveTranscriptionConfig({ ...this.state, mode });
      const saved = automatic.knowledge;
      const preferences = saved && mode === 'japanese_asmr' ? { ...saved, sourceLanguage: 'ja' } : saved;
      let knowledge: AutomaticTranslationRequest['knowledge'];
      if (preferences?.enabled) {
        const library = this.state.autoKnowledgeLibrary;
        const stale = batch ? batch.knowledgeGeneration === undefined || batch.knowledgeGeneration !== library?.generation : this.state.autoKnowledgeStale;
        if (this.state.autoKnowledgeLoading || stale || getAutomaticKnowledgeProblem(preferences, resolved.config.language, config.taskMode === 'translate_to_english', library)) return;
        const selection: KnowledgeSelection = { version: 2,
          languagePair: { source: config.taskMode === 'translate_to_english' ? 'en' : preferences.sourceLanguage, target: automaticKnowledgeTargetLanguage(resolved.config.language) },
          collectionIds: preferences.collectionIds, disabledEntryIds: preferences.disabledEntryIds,
          ...(preferences.instructions !== undefined ? { instructions: preferences.instructions } : {}),
          ...(preferences.context !== undefined ? { context: preferences.context } : {}),
        };
        knowledge = { knowledgeGeneration: library!.generation, selection };
      }
      const result = automaticTranslationRequestSchema.safeParse({ config: resolved.config, apiKey: resolved.apiKey, ...(knowledge ? { knowledge } : {}) });
      if (result.success) return result.data;
    } catch { /* Readiness exposes missing or invalid model configuration. */ }
  }
  refreshTranslationConfiguration = (): void => {
    const ready = !this.state.autoTranslation.enabled || !!this.automaticRequest();
    if (ready !== this.state.autoTranslationReady) this.emit({ autoTranslationReady: ready });
  };
  /** Project a single batch over live resources and drafts. Never persist a tool's temporary settings. */
  batchReadiness = (batch: TranscriptionBatchSettings) => {
    const mode = batch.config.mode ?? 'standard';
    return getTranscriptionReadiness({ ...this.state, mode, config: batch.config, asmrDevice: batch.config.devicePreference,
      autoTranslation: batch.autoTranslation, autoTranslationReady: !batch.autoTranslation.enabled || !!this.automaticRequest(mode, batch) });
  };
  setAudioStream = (id: string, streamId: string): void => {
    const draft = this.state.drafts.find(row => row.id === id);
    if (!draft || draft.status !== 'ready' || !draft.probe?.audioTracks.some(track => track.streamId === streamId)) { this.emit({ error: 'invalid_input' }); return; }
    this.replaceDraft(id, { ...draft, audioStreamId: streamId });
  };
  selectMedia = (): Promise<void> => this.selectMediaUsing(() => this.api().selectTranscriptionMedia({}));
  dropMedia = (files: readonly File[]): Promise<void> => {
    const captured = [...files];
    if (!captured.length) return Promise.resolve();
    if (captured.length > STUDIO_TRANSCRIPTION_MAX_FILES) { this.emit({ error: 'limit_exceeded' }); return Promise.resolve(); }
    return this.selectMediaUsing(() => this.api().dropTranscriptionMedia(captured));
  };
  /** Media under paths the user typed to the assistant, one batch-sized page at a time. */
  selectMediaFromPaths = async (request: Parameters<Api['authorizeTranscriptionPaths']>[0]): Promise<{ matched: number; nextOffset?: number } | undefined> => {
    let page: { matched: number; nextOffset?: number } | undefined;
    await this.selectMediaUsing(() => this.api().authorizeTranscriptionPaths(request), result => {
      const { matched, nextOffset } = result as TranscriptionPathSelection;
      page = { matched, ...(nextOffset !== undefined ? { nextOffset } : {}) };
    });
    return page;
  };
  /** One page of individual tool outputs. Report what actually entered Studio, never the directory scan count. */
  addMediaFiles = async (paths: string[]): Promise<MediaAdmission[] | undefined> => {
    if (this.disposed || this.selection || this.state.submitting || this.state.selecting) return;
    if (!paths.length || paths.length > STUDIO_TRANSCRIPTION_PATH_LIMIT) throw new StudioError('invalid_input');
    if (this.state.drafts.length >= STUDIO_TRANSCRIPTION_MAX_FILES) return paths.map(() => 'pending');
    const admissions: MediaAdmission[] = [];
    await this.selectMediaUsing(() => this.api().authorizeTranscriptionPaths({ paths, filesOnly: true }), undefined, admissions);
    return admissions.length === paths.length ? admissions : paths.map(() => 'failed');
  };
  addEditorSource = async (path: string, editor: EditorInvitation): Promise<MediaAdmission | 'different_track' | undefined> => {
    if (this.disposed || this.selection || this.state.submitting || this.state.selecting) return;
    const answers: MediaAdmission[] = [];
    await this.selectMediaUsing(() => this.api().authorizeTranscriptionPaths({ paths: [path], filesOnly: true }),
      undefined, answers, editor);
    if (answers.length !== 1) return 'failed';
    const draft = this.state.drafts.find(d => d.editor?.token === editor.token);
    if (draft && draft.probe?.audioTracks.find(t => t.ordinal === editor.ordinal)?.streamId !== draft.audioStreamId)
      return 'different_track';
    return answers[0];
  };
  private selectMediaUsing(select: () => ReturnType<Api['selectTranscriptionMedia']>, onResult?: (result: TranscriptionMediaSelection) => void,
    admissions?: MediaAdmission[], editor?: EditorInvitation): Promise<void> {
    if (this.selection) return this.selection;
    if (this.disposed || this.state.submitting || this.state.selecting) return Promise.resolve();
    let selected!: ReturnType<Api['selectTranscriptionMedia']>;
    this.selection = Promise.resolve().then(async () => {
      const result = await unwrap(selected);
      await this.start();
      if (!result) return;
      if (editor && result.items.length !== 1) throw new StudioError('invalid_input');
      onResult?.(result);
      if (admissions) this.expireDrafts();
      const drafts = [...this.state.drafts];
      const accepted: MediaAdmission[] = [];
      let exceeded = false;
      for (const item of result.items) {
        const media = item.media ? localSubtitleAuthorizedMediaSchema.parse(item.media) : undefined;
        if (this.disposed) { if (media) this.queueRevoke(media); continue; }
        // A repeated token is the existing authority; revoking it would invalidate the retained row.
        const retained = media && (drafts.find(draft => draft.media?.fileToken === media.fileToken)
          ?? drafts.find(draft => draft.media?.sourceKey === media.sourceKey));
        if (retained) {
          if (media && retained.media?.fileToken !== media.fileToken) this.queueRevoke(media);
          if (editor && retained.status === 'ready') {
            const selected = retained.probe?.audioTracks.find(t => t.ordinal === editor.ordinal);
            if (!selected) { accepted.push('failed'); continue; }
            // Preserve a previous explicit choice. The user may change it in Studio.
            drafts[drafts.indexOf(retained)] = Object.freeze({ ...retained, editor, audioStreamId: retained.audioStreamId ?? selected.streamId });
          }
          accepted.push(retained.status === 'ready' ? 'existing' : 'failed');
          continue;
        }
        // A tool can recheck a failed file on retry. It should not use up a slot or leave an extra error row.
        if (admissions && (!item.ok || !media || media.expiresAt <= this.now())) {
          if (media) this.queueRevoke(media);
          accepted.push('failed'); continue;
        }
        if (drafts.length >= STUDIO_TRANSCRIPTION_MAX_FILES) { exceeded = true; if (media) this.queueRevoke(media); accepted.push('pending'); continue; }
        const probe = item.ok ? localSubtitleMediaProbeSummarySchema.parse(item.probe) : undefined;
        if (probe && probe.fileToken !== media?.fileToken) { if (media) this.queueRevoke(media); throw new StudioError('invalid_input'); }
        const selected = editor ? probe?.audioTracks.find(t => t.ordinal === editor.ordinal) : undefined;
        if (editor && !selected) {
          if (media) this.queueRevoke(media);
          accepted.push('failed');
          continue;
        }
        accepted.push('added');
        drafts.push(Object.freeze({ id: media?.fileToken ?? `selection-error-${++this.draftSequence}`, displayName: item.displayName,
          ...(media ? { media: Object.freeze(media) } : {}), ...(probe ? { probe: Object.freeze(probe), audioStreamId: selected?.streamId ?? probe.autoSelectedStreamId } : {}),
          ...(editor ? { editor } : {}),
          status: item.ok ? 'ready' : 'error', ...(!item.ok ? { error: item.error } : {}) }));
      }
      this.emit({ drafts: Object.freeze(drafts), ...(exceeded ? { error: 'limit_exceeded' as const } : {}) }); this.expireDrafts();
      admissions?.push(...accepted);
    }).catch(error => { this.emit({ error: asError(error) }); }).finally(() => {
      this.selection = undefined; this.emit({ selecting: false }); this.armPoll();
    });
    this.emit({ selecting: true, error: null });
    // Native File authority must be captured in the originating drop event.
    try { selected = select(); } catch (error) { selected = Promise.reject(error); }
    return this.selection;
  }
  private replaceDraft(id: string, replacement: StudioTranscriptionDraft) {
    this.emit({ drafts: Object.freeze(this.state.drafts.map(draft => draft.id === id ? Object.freeze(replacement) : draft)) });
  }
  retryProbe = async (id: string): Promise<void> => {
    const draft = this.state.drafts.find(row => row.id === id);
    if (!draft?.media || this.probing.has(id) || ['submitting', 'submission_unknown'].includes(draft.status)) return;
    if (draft.media.expiresAt <= this.now()) { this.expireDrafts(); return; }
    const ticket = {}; this.probing.set(id, ticket); this.replaceDraft(id, { ...draft, status: 'probing', error: undefined });
    try {
      const probe = localSubtitleMediaProbeSummarySchema.parse(await unwrap(this.api().probeTranscriptionMedia({ fileToken: draft.media.fileToken })));
      if (probe.fileToken !== draft.media.fileToken) throw new StudioError('invalid_input');
      if (this.probing.get(id) !== ticket || !this.state.drafts.some(row => row.id === id)) return;
      const selection = probe.audioTracks.some(track => track.streamId === draft.audioStreamId) ? draft.audioStreamId! : probe.autoSelectedStreamId;
      this.replaceDraft(id, { ...draft, probe: Object.freeze(probe), audioStreamId: selection, status: 'ready', error: undefined });
      this.expireDrafts();
    } catch (error) {
      if (this.probing.get(id) === ticket && this.state.drafts.some(row => row.id === id)) this.replaceDraft(id, { ...draft, status: 'error', error: asError(error) });
    } finally { if (this.probing.get(id) === ticket) this.probing.delete(id); this.armPoll(); }
  };
  removeDraft = (id: string): void => {
    const draft = this.state.drafts.find(row => row.id === id);
    if (!draft || draft.status === 'submitting') return;
    if (draft.media) this.queueRevoke(draft.media);
    this.probing.delete(id);
    this.emit({ drafts: Object.freeze(this.state.drafts.filter(row => row.id !== id)) }); this.armPoll();
  };
  clearDrafts = (): void => { for (const draft of this.state.drafts) this.removeDraft(draft.id); };
  /**
   * `autoExport` writes each result next to its media when it is done, for this batch only: a spec, `null` for none,
   * or left out to follow the Studio setting. `mode` runs this batch in a mode other than the page's (the assistant's
   * own choice, which leaves the page as the user left it); `holdOnReview` overrides that setting for this batch.
   */
  enqueue = (options?: { expectedDraftIds?: readonly string[]; autoExport?: AutomaticExportSpec | null;
    mode?: StudioTranscriptionMode; holdOnReview?: boolean; batch?: TranscriptionBatchSettings }): Promise<TranscriptionBatchAdmission | null> => {
    if (this.enqueueOperation) {
      // A scoped confirmation must never adopt another caller's in-flight batch.
      if (options?.expectedDraftIds) { this.emit({ error: 'resource_busy' }); return Promise.resolve(null); }
      return this.enqueueOperation;
    }
    this.refreshTranslationConfiguration();
    this.expireDrafts();
    if (options?.expectedDraftIds) {
      const expected = new Set(options.expectedDraftIds);
      // Check after expiry and immediately before constructing the actual request.
      // The workbench's default enqueue still admits its ready subset.
      if (!expected.size || expected.size !== options.expectedDraftIds.length || expected.size !== this.state.drafts.length
        || this.state.drafts.some(draft => !expected.has(draft.id) || draft.status !== 'ready' || !draft.media || !draft.probe)) {
        this.emit({ error: 'revision_conflict' }); return Promise.resolve(null);
      }
    }
    // A batch's mode is checked as it will be submitted, not as the page happens to be set.
    const batch = options?.batch;
    const mode = batch ? batch.config.mode ?? 'standard' : options?.mode ?? this.state.mode;
    if (batch && (!options?.expectedDraftIds || (options.mode && mode !== options.mode))) {
      this.emit({ error: 'invalid_input' }); return Promise.resolve(null);
    }
    if (!(batch ? this.batchReadiness(batch) : getTranscriptionReadiness(this.state, mode)).canEnqueue) return Promise.resolve(null);
    const drafts = this.state.drafts.filter(draft => draft.status === 'ready' && draft.media && draft.probe);
    const ids = new Set(drafts.map(draft => draft.id));
    const automatic = this.automaticRequest(mode, batch);
    const exported = options?.autoExport === undefined ? automaticExportFromPreferences(this.state.autoExport, !!automatic) : options.autoExport ?? undefined;
    if ((batch?.autoTranslation ?? this.state.autoTranslation).enabled && !automatic) { this.emit({ error: 'needs_configuration' }); return Promise.resolve(null); }
    const holdOnReview = options?.holdOnReview ?? this.state.asmrHoldOnReview;
    const config = effectiveTranscriptionConfig({ config: batch?.config ?? this.state.config, mode, asmrDevice: batch?.config.devicePreference ?? this.state.asmrDevice });
    const request = enqueueTranscriptionRequestSchema.parse({ files: drafts.map(draft => ({ fileToken: draft.media!.fileToken, audioStreamId: draft.audioStreamId })), config,
      ...(automatic ? { autoTranslation: automatic } : {}), ...(exported ? { autoExport: exported } : {}),
      ...(mode === 'japanese_asmr' && holdOnReview ? { holdOnReview: true } : {}) });
    this.taskVersion++; this.emit({ submitting: true, error: null, drafts: Object.freeze(this.state.drafts.map(draft => ids.has(draft.id) ? Object.freeze({ ...draft, status: 'submitting' as const }) : draft)) });
    this.enqueueOperation = Promise.resolve().then(async () => {
      let response: Awaited<ReturnType<Api['enqueueTranscription']>>;
      try { response = await this.api().enqueueTranscription(request); }
      catch {
        this.emit({ error: 'transcription_failed', drafts: Object.freeze(this.state.drafts.map(draft => ids.has(draft.id)
          ? Object.freeze({ ...draft, status: 'submission_unknown' as const, error: 'transcription_failed' as const }) : draft)) });
        return null;
      }
      if (!response.ok) {
        if (!batch && automatic?.knowledge && response.error === 'revision_conflict') this.emit({ autoKnowledgeStale: true, autoTranslationReady: false });
        this.emit({ error: response.error, drafts: Object.freeze(this.state.drafts.map(draft => ids.has(draft.id)
          ? Object.freeze({ ...draft, status: 'ready' as const }) : draft)) });
        return null;
      }
      const admission = response.value;
      const tasks = admission.tasks.map(task => Object.freeze(transcriptionTaskSummarySchema.parse(task)));
      if (tasks.length !== drafts.length || new Set(tasks.map(task => task.taskId)).size !== tasks.length
        || tasks.some(task => task.batchId !== admission.batchId)) throw new StudioError('invalid_input');
      const merged = new Map(this.state.tasks.map(task => [task.taskId, task]));
      for (const task of tasks) merged.set(task.taskId, task);
      // The task service admits the request in file order. The main process independently
      // checks the document's private source receipt and track before a return can be applied.
      drafts.forEach((draft, i) => {
        const editor = draft.editor;
        if (editor && draft.probe?.audioTracks.some(t => t.streamId === draft.audioStreamId && t.ordinal === editor.ordinal))
          this.editorTasks.set(tasks[i].taskId, editor);
        this.queueRevoke(draft.media!);
      });
      if (request.config.devicePreference === 'auto') for (const task of tasks) this.autoDeviceTasks.add(task.taskId);
      this.emit({ tasks: Object.freeze([...merged.values()]), drafts: Object.freeze(this.state.drafts.filter(draft => !ids.has(draft.id))) });
      return admission;
    }).catch(error => {
      // A malformed successful response is also ambiguous: never automatically send it twice.
      this.emit({ error: asError(error), drafts: Object.freeze(this.state.drafts.map(draft => ids.has(draft.id)
        ? Object.freeze({ ...draft, status: 'submission_unknown' as const }) : draft)) });
      return null;
    }).finally(() => {
      this.enqueueOperation = undefined; this.taskVersion++; this.taskDirty = true; this.emit({ submitting: false });
      this.expireDrafts(); void this.readTasks(); this.armPoll();
    });
    return this.enqueueOperation;
  };
  cancelTask = (taskId: string): Promise<void> => this.mutateTask(taskId, async () => {
    this.cancelling.add(taskId); this.emit();
    try {
      const task = transcriptionTaskSummarySchema.parse(await unwrap(this.api().cancelTranscriptionTask({ taskId })));
      if (task.taskId !== taskId) throw new StudioError('invalid_input');
      if (!activeTask(task)) this.cancelling.delete(taskId);
      this.emit({ tasks: Object.freeze(this.state.tasks.map(current => current.taskId === taskId ? Object.freeze(task) : current)) });
    } catch (error) { this.cancelling.delete(taskId); throw error; }
  });
  removeTask = (taskId: string): Promise<void> => this.mutateTask(taskId, async () => {
    await unwrap(this.api().removeTranscriptionTask({ taskId })); this.cancelling.delete(taskId);
    this.emit({ tasks: Object.freeze(this.state.tasks.filter(task => task.taskId !== taskId)) });
  });
  /**
   * Submits a failed or empty task again from the same file, without choosing it again: its own settings, or the
   * audio type or device given. The result is a new task; the original stays until it is removed.
   */
  retryTask = (taskId: string, choice: TranscriptionRetryChoice = {}): Promise<void> => this.mutateTask(taskId, async () => {
    this.sourceChanged.delete(taskId);
    const result = await unwrap(this.api().retryTranscriptionTask({ taskId, ...choice }));
    if (result.status === 'source_changed') { this.sourceChanged.add(taskId); return; }
    const tasks = result.admission.tasks.map(task => Object.freeze(transcriptionTaskSummarySchema.parse(task)));
    const merged = new Map(this.state.tasks.map(task => [task.taskId, task]));
    for (const task of tasks) merged.set(task.taskId, task);
    const editor = this.editorTasks.get(taskId);
    if (editor && tasks.length === 1) this.editorTasks.set(tasks[0].taskId, editor);
    // The same automatic device as before, so a CPU result can still say why.
    if (!choice.devicePreference && this.autoDeviceTasks.has(taskId)) for (const task of tasks) this.autoDeviceTasks.add(task.taskId);
    this.emit({ tasks: Object.freeze([...merged.values()]) });
  });
  clearCompleted = (): Promise<QueueActionResult> => this.mutateQueue('clear_completed');
  clearTerminal = (): Promise<QueueActionResult> => this.mutateQueue('clear_terminal');
  /** IDs come from the confirmation snapshot; tasks admitted afterwards are never cancelled. */
  cancelTasks = (taskIds: readonly string[]): Promise<QueueActionResult> => this.mutateQueue('cancel_active', taskIds);
  private mutateQueue(action: QueueAction, taskIds?: readonly string[]): Promise<QueueActionResult> {
    if (this.queueOperation) return this.queueOperation;
    const requested = taskIds && new Set(taskIds);
    const candidates = this.state.tasks.filter(task => action === 'cancel_active' ? requested?.has(task.taskId)
      : action === 'clear_completed' ? task.status === 'completed' || task.status === 'no_content' : !activeTask(task));
    const targets = candidates.filter(task => !this.taskActions.has(task.taskId)
      && (action === 'cancel_active' ? activeTask(task) && !this.cancelling.has(task.taskId) : !task.cleanupPending));
    const result: QueueActionResult = { action, succeeded: 0, failed: 0,
      skipped: (requested?.size ?? candidates.length) - targets.length };
    for (const task of targets) this.taskActions.add(task.taskId);
    this.taskVersion++;
    this.queueOperation = Promise.resolve().then(async () => {
      let succeeded = 0, failed = 0;
      if (action === 'cancel_active') {
        // Submit bounded groups so one slow IPC reply does not leave the rest of the queue running.
        // Keep only the IDs captured by the confirmation and wait for the actual terminal state.
        const width = 8;
        for (let start = 0; start < targets.length; start += width) {
          const group = targets.slice(start, start + width);
          for (const task of group) this.cancelling.add(task.taskId);
          this.emit();
          const responses = await Promise.allSettled(group.map(async ({ taskId, batchId, generation }) => {
            const task = transcriptionTaskSummarySchema.parse(await unwrap(this.api().cancelTranscriptionTask({ taskId })));
            if (task.taskId !== taskId || task.batchId !== batchId || task.generation !== generation) throw new StudioError('invalid_input');
            return Object.freeze(task);
          }));
          const changes = new Map<string, TranscriptionTaskSummary>();
          let problem: ErrorCode | undefined;
          responses.forEach((response, index) => {
            const { taskId } = group[index];
            if (response.status === 'rejected') {
              this.cancelling.delete(taskId); failed++; problem = asError(response.reason);
            } else {
              if (!activeTask(response.value)) this.cancelling.delete(taskId);
              changes.set(taskId, response.value); succeeded++;
            }
          });
          this.emit({ tasks: Object.freeze(this.state.tasks.map(current => changes.get(current.taskId) ?? current)),
            ...(problem ? { error: problem } : {}) });
        }
      } else {
        for (const { taskId } of targets) {
          try {
            await unwrap(this.api().removeTranscriptionTask({ taskId }));
            this.cancelling.delete(taskId);
            this.emit({ tasks: Object.freeze(this.state.tasks.filter(task => task.taskId !== taskId)) });
            succeeded++;
          } catch (error) { failed++; this.emit({ error: asError(error) }); }
        }
      }
      const completed = Object.freeze({ ...result, succeeded, failed });
      this.emit({ queueResult: completed });
      return completed;
    }).finally(() => {
      for (const task of targets) this.taskActions.delete(task.taskId);
      this.queueOperation = undefined; this.taskVersion++; this.taskDirty = true;
      this.emit({ queueAction: null }); void this.readTasks(); this.armPoll();
    });
    this.emit({ queueAction: action, queueResult: null, error: null });
    return this.queueOperation;
  }
  private async mutateTask(taskId: string, action: () => Promise<void>) {
    if (this.queueOperation || this.taskActions.has(taskId)) return;
    this.taskActions.add(taskId); this.taskVersion++; this.emit({ error: null });
    try { await action(); } catch (error) { this.emit({ error: asError(error) }); }
    finally { this.taskActions.delete(taskId); this.taskVersion++; this.taskDirty = true; this.emit(); void this.readTasks(); this.armPoll(); }
  }
  importModel = (modelId: string): Promise<void> => this.mutateResource(modelId, async () => {
    const job = await unwrap(this.api().importTranscriptionModel({ modelId }));
    if (job) this.importJobs.add(job.jobId);
    return job;
  });
  installResource = (resourceId: string): Promise<void> => this.mutateResource(resourceId, () => unwrap(this.api().installTranscriptionResource({ resourceId })));
  cancelResourceJob = (jobId: string): Promise<void> => this.mutateResource(jobId, async () => { await unwrap(this.api().cancelTranscriptionResourceJob({ jobId })); return null; });
  deleteResource = async (resourceId: string): Promise<boolean> => {
    if (this.resourceActions.has(resourceId)) return false;
    if (speechResourceIsBusy(this.state.sharedResources, resourceId)) { this.emit({ error: 'resource_busy' }); return false; }
    this.resourceActions.add(resourceId); this.resourceVersion++; this.emit({ error: null });
    try { return (await unwrap(this.api().deleteTranscriptionResource({ resourceId }))).deleted; }
    catch (error) { this.emit({ error: asError(error) }); return false; }
    finally { this.resourceActions.delete(resourceId); this.resourceVersion++; this.resourceDirty = true; this.emit(); void this.readResources(); this.armPoll(); }
  };
  private async mutateResource(id: string, action: () => Promise<TranscriptionResourceJob | null>) {
    if (this.resourceActions.has(id)) return;
    if (this.state.resources.some(resource => resource.resourceId === id) && speechResourceIsBusy(this.state.sharedResources, id)) { this.emit({ error: 'resource_busy' }); return; }
    this.resourceActions.add(id); this.resourceVersion++; this.emit({ error: null });
    try {
      const job = await action();
      if (job) this.emit({ resourceJobs: Object.freeze([...this.state.resourceJobs.filter(current => current.jobId !== job.jobId), Object.freeze(job)]) });
    } catch (error) { this.emit({ error: asError(error) }); }
    finally { this.resourceActions.delete(id); this.resourceVersion++; this.resourceDirty = true; this.emit(); void this.readResources(); this.armPoll(); }
  }
  private queueRevoke(media: LocalSubtitleAuthorizedMedia) {
    if (this.revocations.has(media.fileToken) || media.expiresAt <= this.now()) return;
    const entry: Revocation = { media, attempts: 0, inFlight: false };
    this.revocations.set(media.fileToken, entry); this.emit(); void this.attemptRevoke(entry);
  }
  private async attemptRevoke(entry: Revocation) {
    if (entry.inFlight || this.revocations.get(entry.media.fileToken) !== entry) return;
    entry.timer?.(); entry.timer = undefined;
    if (entry.media.expiresAt <= this.now()) { this.revocations.delete(entry.media.fileToken); this.emit(); return; }
    entry.inFlight = true; entry.attempts++;
    let timeout: Timer | undefined;
    try {
      const response = await Promise.race([Promise.resolve().then(() => this.api().revokeTranscriptionMedia({ fileToken: entry.media.fileToken })),
        new Promise<never>((_resolve, reject) => { timeout = this.schedule(() => reject(new StudioError('interrupted')), this.revokeTimeout); })]);
      if (!response.ok) throw new StudioError(response.error);
      this.revocations.delete(entry.media.fileToken);
    } catch {
      if (!this.disposed && this.revocations.get(entry.media.fileToken) === entry) {
        const retry = this.retryDelays[entry.attempts - 1];
        const delay = retry === undefined ? entry.media.expiresAt - this.now() : Math.min(retry, entry.media.expiresAt - this.now());
        entry.timer = this.schedule(() => { entry.timer = undefined; void this.attemptRevoke(entry); }, Math.max(1, delay));
      }
    } finally { timeout?.(); entry.inFlight = false; this.emit(); }
  }
  retryCleanup = (): void => {
    for (const entry of this.revocations.values()) if (!entry.inFlight) { entry.attempts = 0; void this.attemptRevoke(entry); }
  };
  /** Test/application teardown only; never use this for a route unmount. */
  dispose = (): void => {
    this.unsubscribeShared?.();
    this.disposed = true; this.pollTimer?.(); this.pollTimer = undefined;
    for (const entry of this.revocations.values()) entry.timer?.();
    this.editorTasks.clear(); this.editorDocuments.clear();
    this.subscribers.clear();
  };
}
export const createStudioTranscriptionController = (options: StudioTranscriptionControllerOptions = {}) => new StudioTranscriptionController(options);
let controller: StudioTranscriptionController | undefined;
export function getStudioTranscriptionController(): StudioTranscriptionController {
  return controller ??= createStudioTranscriptionController({
    defaultMode: DEFAULT_STUDIO_TRANSCRIPTION_MODE,
    preferences: { read: () => useStudioPreferences.getState().transcription, write: value => useStudioPreferences.getState().setTranscription(value) },
    resolveAutomaticTranslation(value) {
      const modelState = useModelStore.getState();
      const profile = modelState.profiles.find(item => item.id === (value.profileId || modelState.assignment.taskExecution))
        ?? (!value.profileId ? modelState.profiles[0] : undefined);
      if (!profile) return null;
      return { config: { model: { profileId: profile.id, modelKey: profile.modelKey, endpoint: profile.baseUrl,
        apiFormat: profile.apiFormat, outputTokenParameter: profile.outputTokenParameter }, language: value.language,
        instructions: value.instructions, contextWindow: value.contextWindow, maxOutputTokens: value.maxOutputTokens, maxBatchCues: value.maxBatchCues }, apiKey: profile.apiKey };
    },
  });
}
