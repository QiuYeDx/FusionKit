import { JAPANESE_ASMR_VAD_MODEL_ID } from '../../../../src/subtitle-studio/transcription/japanese-asmr-contract';
import { ASMR_VAD_DEFINITION } from '../../speech-resources/engine/asmr-vad-definition';
import type { JapaneseAsmrReviewItem, JapaneseAsmrReviewRange } from '../../../../src/subtitle-studio/transcription/task-contract';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { StudioError, errorCodeSchema, type AudioTrack } from '../../../../src/subtitle-studio/domain';
import { LOCAL_SUBTITLE_CUE_POLICY, LOCAL_SUBTITLE_DOMAIN_SCHEMA_VERSION, LOCAL_SUBTITLE_LIMITS,
  LOCAL_SUBTITLE_MODEL_MANIFEST_VERSION, LOCAL_SUBTITLE_OPERATION_STAGES, LOCAL_SUBTITLE_PRODUCTION_CONTRACT, LOCAL_SUBTITLE_SERVER_HTTP_CONTRACT_VERSION,
  createLocalSubtitleError, isLocalSubtitleErrorCode, type LocalSubtitleDevicePreference, type LocalSubtitleOperationStage } from '../../../../src/subtitle-studio/transcription/domain';
import { enqueueTranscriptionRequestSchema, transcriptionTaskSummarySchema, type EnqueueTranscriptionRequest,
  type TranscriptionTaskSummary, type TranscriptionBatchAdmission } from '../../../../src/subtitle-studio/transcription/task-contract';
import { transcriptionModelMismatch } from '../../../../src/subtitle-studio/transcription-model-profiles';
import type { TranscriptionAudioProfile } from '../../../../src/subtitle-studio/transcription-audio-profiles';
import type { DocumentRepository } from '../document-repository';
import type { AutomaticTranslationCoordinator } from '../automatic-translation';
import type { AutomaticKnowledgeCapture } from '../automatic-knowledge';
import type { AutomaticTranslationIntent } from '../../../../src/subtitle-studio/automatic-translation-contract';
import { captureSourceInput, verifySourceLocation } from '../source-location-service';
import type { CueAudioResult } from '../../../../src/subtitle-studio/cue-audio';
import { createTranscriptionDocumentSink } from './document-sink';
import { createTranscriptionDocumentProducer } from './document-producer';
import type { TranscriptionExecutor, TranscriptionBatchExecutionContext, TranscriptionTaskExecutionContext } from './transcript-executor';
import type { LocalSubtitleCapabilityLeaseCoordinator, LocalSubtitleInputAuthorizationRegistry, LocalSubtitleOwnerKey,
  LocalSubtitleFileIdentity } from './native/authorizations';
import { isLocalSubtitleVerifiedBackendResolution } from './native/backend-resolver';
import { sameLocalSubtitleInputFileIdentity } from './native/filesystem-object-identity';
import type { LocalSubtitleJobBackendResolver, LocalSubtitleJobModelResolver, LocalSubtitleJobTaskUpdate } from './native/job-manager';
import type { LocalSubtitleMediaNormalizer } from './native/media-normalizer';
import type { AsmrPreparationCandidate } from './lookahead';
import { AsmrPerformance, TemporaryMediaUsage } from './performance';
import type { LocalSubtitleServerManagedResourceIdentity } from './native/server-process-contract';
import { LOCAL_SUBTITLE_WINDOWS_CUDA_PACK_DEFINITION } from './native/accelerator-manager';
import type { AutomaticExporter } from '../automatic-export';
import type { AutomaticExportSpec } from '../../../../src/subtitle-studio/automatic-export-contract';

type Managed = LocalSubtitleServerManagedResourceIdentity<'managed'>;
type Execution = Omit<TranscriptionBatchExecutionContext, 'signal'>;
type PublicError = NonNullable<TranscriptionTaskSummary['error']>;
interface Record {
  readonly owner: LocalSubtitleOwnerKey; readonly ownerKey: string; readonly taskId: string; readonly fileToken: string;
  readonly sourceKey: string; readonly inputPath: string; readonly inputIdentity: LocalSubtitleFileIdentity; readonly audioStreamId?: string;
  /** The track transcribed, as the probe described it; the published document remembers it. */
  readonly audioTrack?: AudioTrack;
  /** The settings its batch was requested with, so a failed or empty task can be submitted again. */
  readonly requestedConfig: EnqueueTranscriptionRequest['config'];
  readonly probedDurationMs?: number;
  stats?: AsmrPerformance;
  readonly execution: Execution; readonly controller: AbortController;
  summary: TranscriptionTaskSummary; running: boolean; leased: boolean; selectionBound: boolean; cleanupPending: boolean;
  leaseFailure?: unknown;
  asmrReview?: readonly JapaneseAsmrReviewRange[];
  asmrOptionalReview?: readonly JapaneseAsmrReviewRange[];
  /** The request asked to keep automatic translation and export waiting while review ranges remain. */
  readonly holdOnReview?: boolean;
  automatic?: { intent: AutomaticTranslationIntent; apiKey?: string };
  autoExport?: AutomaticExportSpec;
  releaseAutomaticKnowledge?: () => void;
}
interface Admission {
  readonly ownerKey: string; readonly modelId: string; readonly vadId?: string; readonly device: string;
  readonly controller: AbortController; readonly count: number;
  detach?: () => void;
  state: 'pending' | 'ready' | 'skipped'; records: Record[];
}
interface Owner {
  readonly owner: LocalSubtitleOwnerKey; readonly key: string;
  released: boolean; releaseOperation?: Promise<void>; timer?: () => void; renewal?: Promise<void>;
}
export interface TranscriptionTaskServiceOptions {
  readonly repository: DocumentRepository;
  readonly inputs: LocalSubtitleInputAuthorizationRegistry;
  readonly leases: LocalSubtitleCapabilityLeaseCoordinator;
  readonly media: Pick<LocalSubtitleMediaNormalizer, 'verifyRuntime' | 'bindTaskMediaSelection' | 'releaseTaskMediaSelection'>;
  readonly modelResolver: LocalSubtitleJobModelResolver;
  readonly backendResolver: LocalSubtitleJobBackendResolver;
  readonly executor: Pick<TranscriptionExecutor, 'beginBatchSlice' | 'execute' | 'endBatchSlice'>;
  /** Main-only. The renderer cannot opt into speculative work or provide resource budgets. */
  readonly lookahead?: {
    durationMs(owner: LocalSubtitleOwnerKey, token: string): number | undefined;
    allow(owner: LocalSubtitleOwnerKey, currentTaskId: string, candidate: AsmrPreparationCandidate): Promise<boolean>;
  };
  readonly leaseRenewalIntervalMs?: number;
  readonly scheduleLeaseRenewal?: (operation: () => void, delayMs: number) => () => void;
  readonly automaticTranslation?: Pick<AutomaticTranslationCoordinator, 'handoff'>;
  readonly automaticKnowledge?: AutomaticKnowledgeCapture;
  readonly automaticExport?: Pick<AutomaticExporter, 'exportDocument'>;
  /** The audio track a file will be transcribed from: the chosen stream, else the one chosen automatically. */
  readonly describeAudioTrack?: (owner: LocalSubtitleOwnerKey, fileToken: string, audioStreamId?: string) => AudioTrack | undefined;
  readonly probeRetry: (owner: LocalSubtitleOwnerKey, fileToken: string, signal?: AbortSignal) =>
    Promise<readonly { ordinal: number; streamId: string }[]>;
}

const ownerSchema = z.object({ webContentsId: z.number().int().positive().safe(),
  ownerSessionId: z.string().min(1).max(128).refine(value => value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value)) }).strict();
const withAudioTrack = (audioTrack: AudioTrack | undefined) => audioTrack ? { audioTrack } : {};
const keyOf = (owner: LocalSubtitleOwnerKey) => JSON.stringify([owner.webContentsId, owner.ownerSessionId]);
const terminal = (record: Record) => ['completed', 'no_content', 'failed', 'cancelled'].includes(record.summary.status);
const cleanupError = () => createLocalSubtitleError('cleanup_failed', 'Transcription cleanup failed.', { stage: 'cleanup' });
const timestamp = () => new Date().toISOString();

/** Ephemeral document-producing queue. Native proofs and capabilities never cross this boundary. */
export function createTranscriptionTaskService(options: TranscriptionTaskServiceOptions) {
  const records = new Map<string, Record>();
  const temporary = new TemporaryMediaUsage();
  const owners = new Map<string, Owner>();
  const admissions = new Set<Admission>();
  const tickets: Admission[] = [];
  const sourceClaims = new Set<string>();
  const operations = new Map<Promise<unknown>, string>();
  const waiters = new Set<{ ownerKey?: string; resolve: () => void }>();
  let active: Record | undefined;
  let preparing: { record: Record; promote: () => void } | undefined;
  let closed = false;
  let scheduled = false;
  let shutdownOperation: Promise<void> | undefined;
  const interval = options.leaseRenewalIntervalMs ?? Math.max(1, Math.floor(options.inputs.leaseTtlMs / 3));
  if (!Number.isSafeInteger(interval) || interval < 1 || interval >= options.inputs.leaseTtlMs) throw new StudioError('invalid_input');
  const scheduleRenewal = options.scheduleLeaseRenewal ?? ((operation: () => void, delay: number) => {
    const handle = setTimeout(operation, delay); handle.unref?.(); return () => clearTimeout(handle);
  });

  function ownerFor(value: LocalSubtitleOwnerKey, allowReleased = false): Owner {
    const parsed = ownerSchema.safeParse(value);
    if (!parsed.success) throw new StudioError('invalid_input');
    const key = keyOf(parsed.data);
    let owner = owners.get(key);
    if (!allowReleased && (closed || owner?.released)) throw new StudioError('access_denied');
    if (!owner) { owner = { owner: Object.freeze(parsed.data), key, released: false }; owners.set(key, owner); }
    return owner;
  }
  function assertLive(owner: Owner, signal?: AbortSignal) {
    if (closed || owner.released) throw new StudioError('access_denied');
    if (signal?.aborted) throw new StudioError('interrupted');
  }
  function assertActive(record: Record) {
    assertLive(owners.get(record.ownerKey)!, record.controller.signal);
    if (records.get(record.taskId) !== record || terminal(record)) throw new StudioError('interrupted');
    if (record.leaseFailure !== undefined) throw record.leaseFailure;
  }
  function publicSummary(value: TranscriptionTaskSummary): TranscriptionTaskSummary {
    const parsed = transcriptionTaskSummarySchema.parse(value);
    return Object.freeze({ ...parsed, ...(parsed.error ? { error: Object.freeze(parsed.error) } : {}) });
  }
  function update(record: Record, change: Partial<TranscriptionTaskSummary>) {
    record.summary = publicSummary({ ...record.summary, ...change, updatedAt: timestamp() });
  }
  function tracked<T>(promise: Promise<T>, ownerKey: string): Promise<T> {
    operations.set(promise, ownerKey);
    const finish = () => { operations.delete(promise); flushWaiters(); };
    void promise.then(finish, finish);
    return promise;
  }
  function idle(ownerKey?: string) {
    return ![...operations.values()].some(key => ownerKey === undefined || ownerKey === key)
      && ![...records.values()].some(record => (ownerKey === undefined || record.ownerKey === ownerKey) && !terminal(record));
  }
  function flushWaiters() {
    for (const waiter of waiters) if (idle(waiter.ownerKey)) { waiters.delete(waiter); waiter.resolve(); }
  }
  function waitForIdle(value?: LocalSubtitleOwnerKey): Promise<void> {
    const ownerKey = value ? ownerFor(value, true).key : undefined;
    if (idle(ownerKey)) return Promise.resolve();
    return new Promise(resolve => waiters.add({ ownerKey, resolve }));
  }
  function sourceClaim(ownerKey: string, sourceKey: string) { return JSON.stringify([ownerKey, sourceKey]); }
  function releaseBindings(record: Record): unknown[] {
    const failures: unknown[] = [];
    if (record.selectionBound) try { options.media.releaseTaskMediaSelection(record.owner, record.taskId); record.selectionBound = false; }
    catch (error) { failures.push(error); }
    if (record.leased) try { options.inputs.releaseTaskLease(record.owner, record.taskId); record.leased = false; }
    catch (error) { failures.push(error); }
    if (failures.length) { record.cleanupPending = true; update(record, { cleanupPending: true }); }
    return failures;
  }
  function finish(record: Record, change: Partial<TranscriptionTaskSummary>) {
    update(record, { phase: undefined, ...change, ...(record.stats ? { asmrMetrics: record.stats.finish() } : {}),
      ...(record.automatic && change.status !== 'completed' ? { automaticTranslation: undefined } : {}) });
    record.stats = undefined;
    record.automatic = undefined;
    // Completion is reported only after the document and intent commit together.
    // Failed/cancelled records can no longer publish; each returns its batch share once.
    const releaseKnowledge = record.releaseAutomaticKnowledge; record.releaseAutomaticKnowledge = undefined;
    releaseKnowledge?.();
    if (record.summary.error?.code === 'cleanup_failed' || record.summary.error?.code === 'cancel_failed') record.cleanupPending = true;
    const failures = releaseBindings(record);
    if (record.cleanupPending) update(record, { cleanupPending: true,
      // A committed receipt remains authoritative even if subsequent capability release failed.
      ...(record.summary.status === 'completed' ? {} : { status: 'failed', error: failures.length ? { code: 'cleanup_failed' } : record.summary.error }) });
    if (!record.cleanupPending) sourceClaims.delete(sourceClaim(record.ownerKey, record.sourceKey));
    flushWaiters();
  }
  function launch(record: Record, turn?: Promise<void>) {
    record.running = true;
    const work = execute(record, turn).finally(() => {
      record.running = false;
      if (active === record) active = undefined;
      if (preparing?.record === record) preparing = undefined;
      schedulePump();
      flushWaiters();
    });
    tracked(work, record.ownerKey);
  }
  async function prepareNext(current: Record) {
    const policy = options.lookahead;
    if (!policy || closed || active !== current || preparing || !current.execution.asmrVad
      || current.execution.config.resolvedBackend !== 'cuda') return;
    const ticket = tickets[0];
    if (ticket?.state !== 'ready') return;
    const next = ticket.records.find(item => !terminal(item));
    // Execution identity is unique to one admitted batch (including owner, track
    // authorities, device and models). Never jump a pending admission or a different batch.
    if (!next || next.execution !== current.execution || next.controller.signal.aborted) return;
    try {
      if (!await policy.allow(current.owner, current.taskId, { backend: next.execution.config.resolvedBackend,
        sourcePath: next.inputPath, sourceBytes: next.inputIdentity.size, durationMs: next.probedDurationMs })) return;
    } catch { return; } // An inconclusive disk/memory check leaves the real task queued.
    if (closed || active !== current || current.controller.signal.aborted || terminal(current) || preparing
      || tickets[0] !== ticket || next.controller.signal.aborted || terminal(next)
      || ticket.records.find(item => !terminal(item)) !== next) return;
    ticket.records.splice(ticket.records.indexOf(next), 1);
    let promote!: () => void;
    const turn = new Promise<void>(resolve => { promote = resolve; });
    preparing = { record: next, promote };
    launch(next, turn);
  }
  function schedulePump() {
    if (scheduled) return; scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (active || closed) return;
      if (preparing) {
        // Promote the existing execution, even when it is still decoding. Its own
        // finally block also joins cancellation, so no third file can slip past it.
        active = preparing.record;
        active.stats?.endOverlap();
        const { promote } = preparing;
        preparing = undefined;
        promote();
        return;
      }
      while (tickets.length) {
        const ticket = tickets[0]!;
        if (ticket.state === 'pending') return;
        if (ticket.state === 'skipped') { tickets.shift(); continue; }
        const record = ticket.records.shift();
        if (!record) { tickets.shift(); continue; }
        if (terminal(record) || owners.get(record.ownerKey)?.released) continue;
        active = record;
        launch(record);
        return;
      }
      flushWaiters();
    });
  }
  async function renew(record: Record) {
    if (!record.leased || terminal(record)) return;
    try { await options.inputs.renewTaskLease(record.owner, record.taskId); }
    catch (error) {
      if (!terminal(record) && !owners.get(record.ownerKey)?.released) {
        record.leaseFailure = error;
        record.controller.abort();
        if (!record.running) finish(record, { status: 'failed', error: publicError(error) });
      }
      throw error;
    }
  }
  function armRenewal(owner: Owner) {
    if (closed || owner.released || owner.timer || owner.renewal
      || ![...records.values()].some(record => record.ownerKey === owner.key && record.leased && !terminal(record))) return;
    try {
      owner.timer = scheduleRenewal(() => {
        owner.timer = undefined;
        if (closed || owner.released) return;
        const work = Promise.allSettled([...records.values()]
          .filter(record => record.ownerKey === owner.key && record.leased && !terminal(record)).map(renew)).then(() => undefined);
        owner.renewal = tracked(work, owner.key);
        void work.finally(() => { owner.renewal = undefined; armRenewal(owner); });
      }, interval);
    } catch (error) {
      for (const record of records.values()) if (record.ownerKey === owner.key && !terminal(record)) {
        record.leaseFailure = error; record.controller.abort();
        if (!record.running) finish(record, { status: 'failed', error: { code: 'cleanup_failed' } });
      }
    }
  }
  async function validateResources(record: Record, timingOnly: boolean) {
    record.stats?.enter('validate');
    const renewal = owners.get(record.ownerKey)?.renewal;
    if (renewal) await waitWhileActive(renewal, record.controller.signal);
    assertActive(record);
    await renew(record);
    const [model, vad] = await joined([
      timingOnly ? undefined : options.modelResolver.resolveManagedModel(record.execution.managedModel.id, record.controller.signal),
      resolveTaskVad(options.modelResolver, record.execution.asmrVad?.id ?? record.execution.managedVad?.id, record.controller.signal),
    ] as const);
    assertActive(record);
    if ((!timingOnly && !sameResource(model, record.execution.managedModel)) || !sameResource(vad, record.execution.asmrVad ?? record.execution.managedVad))
      throw createLocalSubtitleError('model_corrupt', 'Managed transcription resources changed.', { stage: 'loading_model' });
  }
  async function execute(record: Record, turn?: Promise<void>) {
    try {
      if (record.stats) record.stats.preparedAhead = !!turn;
      await validateResources(record, !!turn);
      assertActive(record);
      update(record, { status: 'preparing_media' });
      const batch: TranscriptionBatchExecutionContext = Object.freeze({ ...record.execution, signal: record.controller.signal });
      const task: Omit<TranscriptionTaskExecutionContext, 'batchRuntime'> = Object.freeze({ ...batch,
        taskId: record.taskId, generation: 1, fileToken: record.fileToken,
        ...(record.stats ? { stats: record.stats } : {}),
        ...(record.audioStreamId ? { audioStreamId: record.audioStreamId } : {}),
        ...(turn ? { preparation: {
          inBackground: () => active !== record,
          async takeTurn(stage: 'media' | 'recognition') {
            assertActive(record);
            record.stats?.endOverlap();
            if (stage === 'media' && record.stats) record.stats.preparedAhead = false;
            if (active !== record) {
              record.stats?.enter('wait');
              update(record, stage === 'media' ? { status: 'queued', phase: undefined } :
                { status: 'transcribing', phase: { stage: 'waiting_recognition' }, progress: Math.max(55, record.summary.progress) });
              await waitWhileActive(turn, record.controller.signal);
            }
            assertActive(record);
            if (active !== record) throw new StudioError('interrupted');
            await validateResources(record, false);
            const source = await options.inputs.resolveTaskLease(record.owner, record.taskId, 'transcribe', record.fileToken);
            assertActive(record);
            if (!sameLocalSubtitleInputFileIdentity(source.identity, record.inputIdentity))
              throw createLocalSubtitleError('media_changed', 'Prepared input changed.', { stage: 'preparing_media' });
            if (stage === 'media') update(record, { status: 'preparing_media' });
          },
        } } : {}),
        ...(record.execution.asmrVad && options.lookahead ? { onRecognitionStarted() {
          assertActive(record);
          tracked(prepareNext(record), record.ownerKey);
        } } : {}),
        ...(record.execution.asmrVad ? { updateAsmr(phase: NonNullable<TranscriptionTaskSummary['phase']>, progress: number) {
          assertActive(record);
          record.stats?.sampleMemory();
          update(record, { status: 'transcribing', phase, progress: Math.max(record.summary.progress, progress) });
        } } : {}),
        update(value: LocalSubtitleJobTaskUpdate) {
          assertActive(record);
          if (value.status === 'exporting') throw new StudioError('unsupported_feature');
          record.stats?.sampleMemory();
          update(record, { status: value.status, phase: undefined, progress: record.execution.asmrVad ? Math.max(record.summary.progress, Math.min(100, value.progress.overallProgress))
              : Math.max(0, Math.min(100, value.progress.overallProgress)),
            ...(validDuration(value.durationMs) ? { durationMs: value.durationMs } : {}) });
          // The derived executor never reads this legacy callback return value.
          return undefined as unknown as ReturnType<TranscriptionTaskExecutionContext['update']>;
        },
      });
      const sink = createTranscriptionDocumentSink({ repository: options.repository, owner: record.owner,
        taskId: record.taskId, generation: 1, assertActive: () => {
          assertActive(record);
          if (active !== record) throw new StudioError('interrupted');
        },
        ...(record.automatic ? { automaticTranslation: record.automatic.intent } : {}),
        ...(record.autoExport ? { automaticExport: record.autoExport } : {}),
        ...withAudioTrack(record.audioTrack),
        async resolveSourceLocation() {
          const input = await options.inputs.resolveTaskLease(record.owner, record.taskId, 'transcribe', record.fileToken);
          const directory = await options.inputs.resolveTaskSourceOutputDirectory(record.owner, record.taskId, record.fileToken);
          const capture = await captureSourceInput(input.filePath, input.identity, directory.identity);
          assertActive(record); return capture;
        } });
      const executor = { beginBatchSlice: options.executor.beginBatchSlice.bind(options.executor),
        execute: options.executor.execute.bind(options.executor),
        async endBatchSlice(runtime: Parameters<TranscriptionExecutor['endBatchSlice']>[0]) {
          try { await options.executor.endBatchSlice(runtime); }
          catch (error) { throw new AggregateError([error], 'Transcription batch cleanup failed.'); }
        } };
      const producer = createTranscriptionDocumentProducer({ executor, sink, batch, task, holdAutomationOnReview: record.holdOnReview === true,
        assertActive: () => assertActive(record) });
      const result = await producer.run();
      const duration = validDuration(result.durationMs) ? { durationMs: result.durationMs } : {};
      const ranges = 'asmrReview' in result ? result.asmrReview : undefined;
      const review = record.asmrReview = ranges?.filter(range => !range.optional);
      const optional = record.asmrOptionalReview = ranges?.filter(range => range.optional);
      // Review ranges alone never stop the automatic steps: only a request that asked to hold them does.
      const held = result.status === 'committed' && !!review?.length && record.holdOnReview === true;
      const asmr = {
        ...(review?.length ? { asmrReviewCount: review.length } : {}),
        ...(optional?.length ? { asmrOptionalReviewCount: optional.length } : {}),
        ...(held ? { automaticTranslation: undefined, asmrAutomationHeld: true as const } : {}),
      };
      if (result.status === 'committed') {
        const intentId = record.automatic?.intent.intentId, apiKey = record.automatic?.apiKey ?? '';
        finish(record, { status: 'completed', progress: 100, documentId: result.documentId, documentDurability: result.durability, phase: undefined, ...duration, ...asmr });
        if (held) return;
        // Without a translation the transcript is the final result; with one, its completion exports.
        if (record.autoExport && !intentId) void options.automaticExport?.exportDocument(result.documentId);
        if (intentId) {
          try {
            // Publication transferred ownership to the durable document. A late ASR
            // owner release must not invalidate its already-authorized translation.
            const translation = await options.automaticTranslation!.handoff(result.documentId, intentId, apiKey);
            const snapshot = await options.repository.readSnapshot(result.documentId);
            const translated = snapshot.tasks.find(task => task.id === translation.taskId);
            const blocked = translated?.status === 'failed' || translated?.status === 'needs_configuration';
            update(record, { automaticTranslation: { status: blocked ? 'needs_configuration' : 'admitted', taskId: translation.taskId } });
          } catch {
            // Never turn a committed transcription into a retryable ASR failure.
            update(record, { automaticTranslation: { status: 'needs_configuration' } });
          }
        }
      }
      else if (result.status === 'no_content') {
        assertActive(record);
        finish(record, { status: 'no_content', progress: 100, phase: undefined, ...duration, ...asmr,
          ...(record.execution.asmrVad ? { asmrNoContent: review?.length ? 'review' : optional?.length ? 'optional' : 'no_speech' } : {}) });
      }
      else if (result.status === 'failed') finish(record, { status: 'failed', error: publicError(result.error), ...duration });
      else finish(record, { status: record.leaseFailure ? 'failed' : 'cancelled',
        ...(record.leaseFailure ? { error: publicError(record.leaseFailure) } : {}), ...duration });
    } catch (error) {
      const direct = publicError(error);
      const code = direct.code === 'cleanup_failed' || direct.code === 'cancel_failed' || !record.leaseFailure
        ? direct : publicError(record.leaseFailure);
      const cleanup = code.code === 'cleanup_failed' || code.code === 'cancel_failed';
      finish(record, { status: !cleanup && !record.leaseFailure && record.controller.signal.aborted ? 'cancelled' : 'failed',
        ...(!cleanup && !record.leaseFailure && record.controller.signal.aborted ? {} : { error: code }) });
    }
  }

  function enqueue(value: LocalSubtitleOwnerKey, request: EnqueueTranscriptionRequest, signal?: AbortSignal): Promise<TranscriptionBatchAdmission> {
    const owner = ownerFor(value);
    const parsed = enqueueTranscriptionRequestSchema.safeParse(request);
    if (!parsed.success) return Promise.reject(new StudioError('invalid_input'));
    // The model's profile: no recognize-only model, English output, hint or language it does not support.
    if (transcriptionModelMismatch(parsed.data.config)) return Promise.reject(new StudioError('invalid_input'));
    if (parsed.data.autoTranslation?.knowledge && !options.automaticKnowledge) return Promise.reject(new StudioError('unsupported_feature'));
    if (parsed.data.autoTranslation && !options.automaticTranslation) return Promise.reject(new StudioError('needs_configuration'));
    if (parsed.data.autoExport && !options.automaticExport) return Promise.reject(new StudioError('unsupported_feature'));
    if (signal?.aborted) return Promise.reject(new StudioError('interrupted'));
    if (records.size + [...admissions].reduce((sum, admission) => sum + admission.count, 0) + parsed.data.files.length > LOCAL_SUBTITLE_LIMITS.maxSessionTasks)
      return Promise.reject(new StudioError('limit_exceeded'));
    // Synchronous ticket acquisition preserves invocation order across asynchronous authorities.
    const admission: Admission = { ownerKey: owner.key, modelId: parsed.data.config.modelId, vadId: selectedVad(parsed.data.config),
      device: parsed.data.config.devicePreference, controller: new AbortController(), count: parsed.data.files.length, state: 'pending', records: [] };
    admissions.add(admission); tickets.push(admission);
    if (signal) {
      const abort = () => { admission.state = 'skipped'; admission.controller.abort(); schedulePump(); };
      signal.addEventListener('abort', abort, { once: true });
      admission.detach = () => signal.removeEventListener('abort', abort);
    }
    return tracked(admit(owner, admission, parsed.data), owner.key);
  }
  async function admit(owner: Owner, admission: Admission, request: EnqueueTranscriptionRequest): Promise<TranscriptionBatchAdmission> {
    let transaction: Awaited<ReturnType<LocalSubtitleCapabilityLeaseCoordinator['reserveBatch']>> | undefined;
    let knowledge: Awaited<ReturnType<AutomaticKnowledgeCapture['capture']>> | undefined;
    let knowledgeReleased = false, knowledgeRemaining = request.files.length;
    const releaseKnowledge = () => { if (!knowledgeReleased && knowledge) { knowledgeReleased = true; const captured = knowledge; knowledge = undefined; captured.release(); } };
    const claims: string[] = [];
    const created: Record[] = [];
    let published = false;
    let admissionFailed = false;
    let admissionFailure: unknown;
    try {
      const signal = admission.controller.signal;
      const batchId = randomUUID();
      if (request.autoTranslation?.knowledge) {
        knowledge = await options.automaticKnowledge!.capture(request.autoTranslation.knowledge, () => assertLive(owner, signal));
        assertLive(owner, signal);
      }
      const [managedModel, managedVad, inputs, runtime] = await joined([
        options.modelResolver.resolveManagedModel(request.config.modelId, signal),
        resolveTaskVad(options.modelResolver, admission.vadId, signal),
        joined(request.files.map(file => options.inputs.resolveDraft(owner.owner, file.fileToken, 'transcribe'))),
        options.media.verifyRuntime({ owner: owner.owner, signal }),
      ] as const);
      assertLive(owner, signal);
      assertModel(managedModel, request.config.modelId);
      const asmrMode = request.config.mode === 'japanese_asmr';
      if (admission.vadId) {
        assertModel(managedVad!, admission.vadId);
        const expectedHash = asmrMode ? ASMR_VAD_DEFINITION.sha256 : LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.sha256;
        if (managedVad!.sha256 !== expectedHash || (asmrMode && managedVad!.byteSize !== ASMR_VAD_DEFINITION.byteSize)) throw new StudioError('invalid_input');
      }
      if (!/^[a-f0-9]{64}$/.test(runtime.runtimeGeneration)) throw new StudioError('invalid_input');
      for (let index = 0; index < inputs.length; index++) {
        const input = inputs[index]!;
        if (inputs.slice(0, index).some(other => sameLocalSubtitleInputFileIdentity(other.identity, input.identity))) throw new StudioError('invalid_input');
        const claim = sourceClaim(owner.key, input.sourceKey);
        if (sourceClaims.has(claim)) throw createLocalSubtitleError('resource_busy', 'This source already has an active transcription.');
        sourceClaims.add(claim); claims.push(claim);
      }
      const backendResolution = await options.backendResolver.resolveBackend({ model: managedModel,
        devicePreference: request.config.devicePreference, admittedRuntimeGeneration: runtime.runtimeGeneration, signal });
      assertLive(owner, signal);
      if (!isLocalSubtitleVerifiedBackendResolution(backendResolution)
        || backendResolution.runtimeGeneration !== runtime.runtimeGeneration || backendResolution.model.id !== managedModel.id
        || backendResolution.model.sha256 !== managedModel.sha256 || backendResolution.devicePreference !== request.config.devicePreference)
        throw new StudioError('invalid_input');
      const config = freezeConfig(request, managedModel, backendResolution.resolvedBackend);
      const execution: Execution = Object.freeze({ owner: owner.owner, batchId, config,
        managedModel: Object.freeze({ ...managedModel }), ...(managedVad ? { [asmrMode ? 'asmrVad' : 'managedVad']: Object.freeze({ ...managedVad }) } : {}),
        admittedRuntimeGeneration: runtime.runtimeGeneration, backendResolution });
      const requestedConfig = Object.freeze({ ...request.config, advanced: Object.freeze({ ...request.config.advanced }) });
      for (let index = 0; index < inputs.length; index++) {
        const input = inputs[index]!, file = request.files[index]!, taskId = randomUUID(), now = timestamp();
        created.push({ owner: owner.owner, ownerKey: owner.key, taskId, fileToken: file.fileToken, sourceKey: input.sourceKey,
          inputPath: input.filePath, inputIdentity: input.identity, ...(file.audioStreamId ? { audioStreamId: file.audioStreamId } : {}), requestedConfig, execution,
          ...(asmrMode && options.lookahead ? { probedDurationMs: options.lookahead.durationMs(owner.owner, file.fileToken) } : {}),
          ...withAudioTrack(options.describeAudioTrack?.(owner.owner, file.fileToken, file.audioStreamId)),
          controller: new AbortController(), running: false, leased: false, selectionBound: false, cleanupPending: false,
          ...(request.autoTranslation ? { automatic: { apiKey: request.autoTranslation.apiKey,
            intent: { intentId: randomUUID(), sourceTaskId: taskId, generation: 1 as const, config: structuredClone(request.autoTranslation.config), state: 'pending' as const,
              ...(knowledge ? { knowledge: knowledge.snapshot } : {}) } } } : {}),
          ...(knowledge ? { releaseAutomaticKnowledge: () => { if (--knowledgeRemaining === 0) releaseKnowledge(); } } : {}),
          ...(request.autoExport ? { autoExport: structuredClone(request.autoExport) } : {}),
          ...(request.holdOnReview && asmrMode && (request.autoTranslation || request.autoExport) ? { holdOnReview: true } : {}),
          summary: publicSummary({ taskId, batchId, generation: 1, displayName: input.displayName, status: 'queued', progress: 0,
            createdAt: now, updatedAt: now, modelId: managedModel.id, ...(request.config.mode ? { mode: request.config.mode } : {}), resolvedBackend: backendResolution.resolvedBackend,
            ...(asmrMode && managedVad ? { asmrTimingModel: { id: JAPANESE_ASMR_VAD_MODEL_ID, backend: 'cpu' as const, sha256: managedVad.sha256 } } : {}),
            ...(request.config.advanced.audioProfile ? { audioProfile: request.config.advanced.audioProfile } : {}),
            ...(request.autoTranslation ? { automaticTranslation: { status: 'pending' as const } } : {}) }) });
      }
      transaction = await options.leases.reserveBatch({ owner: owner.owner, batchId,
        inputs: created.map(record => ({ fileToken: record.fileToken, taskId: record.taskId })) });
      assertLive(owner, signal);
      for (const record of created) if (record.audioStreamId) {
        record.selectionBound = true;
        options.media.bindTaskMediaSelection({ owner: owner.owner, taskId: record.taskId, fileToken: record.fileToken,
          audioStreamId: record.audioStreamId, inputIdentity: record.inputIdentity, runtimeGeneration: runtime.runtimeGeneration });
      }
      transaction.commitAndRun(() => {
        assertLive(owner, signal);
        for (const record of created) {
          record.leased = true;
          if (record.execution.asmrVad) record.stats = new AsmrPerformance(temporary);
          records.set(record.taskId, record);
        }
      });
      transaction = undefined; published = true;
      admission.records = created; admission.state = 'ready';
      armRenewal(owner); schedulePump();
      return Object.freeze({ batchId, tasks: Object.freeze(created.map(record => record.summary)) });
    } catch (error) {
      admissionFailed = true; admissionFailure = error; throw error;
    } finally {
      const failures: unknown[] = [];
      if (!published) {
        releaseKnowledge();
        try { transaction?.rollback(); } catch (error) { failures.push(error); }
        for (const record of created) {
          failures.push(...releaseBindings(record));
          if (record.cleanupPending) { records.set(record.taskId, record); finish(record, { status: 'failed', error: { code: 'cleanup_failed' } }); }
          else records.delete(record.taskId);
        }
        for (const claim of claims) if (!created.some(record => record.cleanupPending && sourceClaim(owner.key, record.sourceKey) === claim)) sourceClaims.delete(claim);
        admission.state = 'skipped';
      }
      admission.detach?.(); admissions.delete(admission); schedulePump(); flushWaiters();
      if (failures.length) throw new AggregateError(admissionFailed ? [admissionFailure, ...failures] : failures, 'Transcription admission cleanup failed.');
    }
  }
  function owned(value: LocalSubtitleOwnerKey, taskId: string) {
    const owner = ownerFor(value), record = records.get(taskId);
    if (!record || record.ownerKey !== owner.key) throw new StudioError('access_denied');
    return record;
  }
  function fence(owner: Owner) {
    owner.released = true;
    for (const admission of admissions) if (admission.ownerKey === owner.key) { admission.state = 'skipped'; admission.controller.abort(); }
    for (const record of records.values()) if (record.ownerKey === owner.key && !terminal(record)) {
      record.controller.abort();
      if (!record.running) finish(record, { status: 'cancelled' });
    }
    schedulePump();
  }
  async function cleanupOwner(owner: Owner) {
    const failures: unknown[] = [];
    if (owner.timer) try { owner.timer(); owner.timer = undefined; } catch (error) { failures.push(error); }
    await waitForIdle(owner.owner);
    for (const record of records.values()) if (record.ownerKey === owner.key) {
      failures.push(...releaseBindings(record));
      if (terminal(record) && !record.running && !record.cleanupPending) {
        records.delete(record.taskId); sourceClaims.delete(sourceClaim(record.ownerKey, record.sourceKey));
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Transcription owner cleanup failed.');
  }
  function releaseOwner(value: LocalSubtitleOwnerKey): Promise<void> {
    const owner = ownerFor(value, true);
    if (owner.releaseOperation) return owner.releaseOperation;
    const operation = Promise.resolve().then(() => cleanupOwner(owner));
    owner.releaseOperation = operation;
    void operation.catch(() => { if (owner.releaseOperation === operation) owner.releaseOperation = undefined; });
    fence(owner);
    return operation;
  }
  function shutdown(_reason?: unknown): Promise<void> {
    if (shutdownOperation) return shutdownOperation;
    closed = true;
    const operation = Promise.resolve().then(async () => {
      const results = await Promise.allSettled([...owners.values()].map(cleanupOwner));
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length) throw new AggregateError(failures, 'Transcription task shutdown failed.');
    });
    shutdownOperation = operation;
    void operation.catch(() => { if (shutdownOperation === operation) shutdownOperation = undefined; });
    for (const owner of owners.values()) fence(owner);
    return operation;
  }
  return Object.freeze({ enqueue, waitForIdle, releaseOwner, shutdown,
    async revealInput(value: LocalSubtitleOwnerKey, taskId: string, action: (inputPath: string) => void, guard: () => void) {
      const record = owned(value, taskId);
      const capture = await captureSourceInput(record.inputPath, record.inputIdentity);
      guard();
      if (owned(value, taskId) !== record) throw new StudioError('access_denied');
      if (capture.origin !== 'input') throw new StudioError('access_denied');
      action(capture.inputPath);
    },
    /**
     * The request that submits a failed or empty task again as a new task: its own file under a new authorization
     * (the task's token was released when it ended) and the settings its batch was requested with, an audio type or
     * device instead when given. A file moved or modified since is refused with media_changed, to be added again.
     * The new authorization is probed here and is the caller's to enqueue or revoke.
     */
    async prepareRetry(value: LocalSubtitleOwnerKey, taskId: string, overrides: TranscriptionRetryOverrides = {}, signal?: AbortSignal): Promise<EnqueueTranscriptionRequest> {
      const record = owned(value, taskId);
      if (!['failed', 'no_content'].includes(record.summary.status) || record.cleanupPending) throw new StudioError('invalid_input');
      const changed = () => createLocalSubtitleError('media_changed', 'The transcribed file was moved or modified.', { stage: 'preflight' });
      let inputPath: string;
      try {
        const capture = await captureSourceInput(record.inputPath, record.inputIdentity);
        if (capture.origin !== 'input') throw changed();
        inputPath = capture.inputPath;
      } catch { throw changed(); }
      if (owned(value, taskId) !== record) throw new StudioError('access_denied');
      const media = await options.inputs.authorize(record.owner, inputPath, ['probe', 'transcribe', 'derive_source_output']);
      let audioStreamId: string | undefined;
      try {
        // The authorization looked at the file again: it must still be the one transcribed.
        const input = await options.inputs.resolveDraft(record.owner, media.fileToken, 'transcribe');
        if (!sameLocalSubtitleInputFileIdentity(input.identity, record.inputIdentity)) throw changed();
        if (owned(value, taskId) !== record) throw new StudioError('access_denied');
        // Stream IDs belong to one probe. Only the ordinal survives reauthorization
        // of the same file. Never fall back to another track for an explicit choice.
        const tracks = await options.probeRetry(record.owner, media.fileToken, signal);
        if (owned(value, taskId) !== record) throw new StudioError('access_denied');
        if (record.audioStreamId) {
          audioStreamId = tracks.find(track => track.ordinal === record.audioTrack?.ordinal)?.streamId;
          if (!audioStreamId) throw changed();
        }
      } catch (error) { options.inputs.revokeDraft(record.owner, media.fileToken); throw error; }
      const requested = record.requestedConfig, { audioProfile, devicePreference } = overrides;
      return { files: [{ fileToken: media.fileToken, ...(audioStreamId ? { audioStreamId } : {}) }],
        config: { ...requested, ...(devicePreference ? { devicePreference } : {}),
          // An audio type tunes voice detection, so it turns it on, as choosing one in the settings does.
          ...(audioProfile && requested.mode !== 'japanese_asmr' ? { vadEnabled: true, advanced: { ...requested.advanced, audioProfile } } : {}) } };
    },
    list(value: LocalSubtitleOwnerKey): readonly TranscriptionTaskSummary[] {
      const owner = ownerFor(value); return Object.freeze([...records.values()].filter(record => record.ownerKey === owner.key).map(record => record.summary));
    },
    cancel(value: LocalSubtitleOwnerKey, taskId: string): TranscriptionTaskSummary {
      const record = owned(value, taskId);
      if (!terminal(record)) { record.controller.abort(); if (!record.running) finish(record, { status: 'cancelled' }); schedulePump(); }
      return record.summary;
    },
    remove(value: LocalSubtitleOwnerKey, taskId: string): void {
      const record = owned(value, taskId);
      if (!terminal(record) || record.running || record.cleanupPending) throw new StudioError('invalid_input');
      const failures = releaseBindings(record); if (failures.length) throw cleanupError();
      records.delete(taskId); sourceClaims.delete(sourceClaim(record.ownerKey, record.sourceKey));
    },
    /** Only the owning task can select the source, track and time range, even without a document. */
    async readReviewAudio(value: LocalSubtitleOwnerKey, taskId: string, index: number,
      read: (file: string, ordinal: number, range: JapaneseAsmrReviewRange) => Promise<CueAudioResult>, optional = false): Promise<CueAudioResult> {
      const record = owned(value, taskId);
      const range = (optional ? record.asmrOptionalReview : record.asmrReview)?.[index];
      if (!range || !['completed', 'no_content'].includes(record.summary.status)) throw new StudioError('invalid_input');
      const unavailable = { kind: 'unavailable', reason: 'media_unavailable' } as const;
      if (!record.audioTrack) return unavailable;
      const capture = await captureSourceInput(record.inputPath, record.inputIdentity).catch(() => undefined);
      if (owned(value, taskId) !== record || capture?.origin !== 'input') return unavailable;
      const clip = await read(capture.inputPath, record.audioTrack.ordinal, range);
      try { await verifySourceLocation(capture); } catch { return unavailable; }
      if (owned(value, taskId) !== record) throw new StudioError('access_denied');
      return clip;
    },
    review(value: LocalSubtitleOwnerKey, taskId: string, offset: number, limit: number, optional = false) {
      const record = owned(value, taskId);
      const ranges = (optional ? record.asmrOptionalReview : record.asmrReview) ?? [];
      return Object.freeze({ total: ranges.length, ranges: Object.freeze(ranges.slice(offset, offset + limit)) });
    },
    /**
     * A page of review ranges with the cue each one falls at in the committed document, so the list can open the
     * document there. A document that is gone or unreadable leaves the ranges without a location.
     */
    async locateReview(value: LocalSubtitleOwnerKey, taskId: string, offset: number, limit: number, optional = false) {
      const record = owned(value, taskId);
      const ranges = (optional ? record.asmrOptionalReview : record.asmrReview) ?? [];
      const page = ranges.slice(offset, offset + limit);
      const documentId = record.summary.documentId;
      let cues: readonly { id: string; timing: { startMs: number }; source: { plain: string } }[] = [];
      if (documentId && page.length) {
        try { cues = (await options.repository.read(documentId)).cues; } catch { /* The ranges alone still list. */ }
        owned(value, taskId);
      }
      const items: JapaneseAsmrReviewItem[] = page.map(range => {
        // Cues are in time order: the first one starting at or after the range, else the last.
        let index = cues.findIndex(cue => cue.timing.startMs >= range.startMs);
        if (index < 0) index = cues.length - 1;
        const cue = cues[index];
        return Object.freeze(cue ? { ...range, cue: Object.freeze({ id: cue.id, index, text: cue.source.plain.replace(/\s+/g, ' ').trim().slice(0, 80) }) } : { ...range });
      });
      return Object.freeze({ total: ranges.length, ranges: Object.freeze(items) });
    },
    isResourceBusy(resourceId: string): boolean {
      return [...admissions].some(admission => admission.modelId === resourceId
        || admission.vadId === resourceId
        || (['auto', 'cuda'].includes(admission.device) && resourceId === LOCAL_SUBTITLE_WINDOWS_CUDA_PACK_DEFINITION.resourceId))
        || [...records.values()].some(record => (!terminal(record) || record.running || record.cleanupPending)
          && (record.execution.managedModel.id === resourceId || record.execution.managedVad?.id === resourceId || record.execution.asmrVad?.id === resourceId
            || record.execution.backendResolution.acceleratorPack?.resourceId === resourceId));
    },
    /** Main-only: called after all native runtime cleanup has succeeded. */
    confirmCleanup(): void {
      if (!closed || !idle() || [...records.values()].some(record => record.leased || record.selectionBound)) throw new StudioError('invalid_input');
      records.clear(); sourceClaims.clear(); tickets.length = 0;
    },
  });
}

export type TranscriptionTaskService = ReturnType<typeof createTranscriptionTaskService>;
/** What submitting a task again may change; everything else is what its batch was requested with. */
export interface TranscriptionRetryOverrides {
  readonly audioProfile?: TranscriptionAudioProfile;
  readonly devicePreference?: LocalSubtitleDevicePreference;
}

function publicError(error: unknown): PublicError {
  if (error instanceof AggregateError) return Object.freeze({ code: 'cleanup_failed' });
  if (error && typeof error === 'object') for (const key of ['localSubtitleCode', 'code'] as const) {
    const code = (error as { code?: unknown; localSubtitleCode?: unknown })[key];
    // A native failure keeps where it happened: a window's recognition, or the program before it ran.
    const stage = (error as { stage?: unknown }).stage;
    if (typeof code === 'string' && isLocalSubtitleErrorCode(code)) return Object.freeze({ code,
      ...((LOCAL_SUBTITLE_OPERATION_STAGES as readonly unknown[]).includes(stage) ? { stage: stage as LocalSubtitleOperationStage } : {}) });
    const studio = errorCodeSchema.safeParse(code); if (studio.success) return Object.freeze({ code: studio.data });
  }
  return Object.freeze({ code: 'transcription_failed' });
}
function validDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= LOCAL_SUBTITLE_LIMITS.maxDurationMs;
}
/** Join all started authority work, retaining the first rejection instead of orphaning slower siblings. */
async function joined<T extends readonly unknown[]>(values: T): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  let failed = false;
  let firstFailure: unknown;
  const results = await Promise.allSettled(values.map(value => Promise.resolve(value).catch(error => {
    if (!failed) { failed = true; firstFailure = error; }
    throw error;
  })));
  if (failed) throw firstFailure;
  return results.map(result => (result as PromiseFulfilledResult<unknown>).value) as { [K in keyof T]: Awaited<T[K]> };
}
function waitWhileActive(operation: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new StudioError('interrupted'));
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(new StudioError('interrupted')); };
    signal.addEventListener('abort', abort, { once: true });
    void operation.then(() => { signal.removeEventListener('abort', abort); resolve(); }, error => {
      signal.removeEventListener('abort', abort); reject(error);
    });
  });
}
function assertModel(model: Managed, id: string) {
  if (!model || model.storage !== 'managed' || model.id !== id || !Number.isSafeInteger(model.byteSize) || model.byteSize <= 0
    || !/^[a-f0-9]{64}$/.test(model.sha256) || typeof model.absolutePath !== 'string' || !model.absolutePath.length)
    throw new StudioError('invalid_input');
}
function sameResource(a: Managed | undefined, b: Managed | undefined) {
  return !a || !b ? a === b : a.storage === b.storage && a.id === b.id && a.absolutePath === b.absolutePath && a.byteSize === b.byteSize && a.sha256 === b.sha256;
}
function selectedVad(config: EnqueueTranscriptionRequest['config']) {
  return config.mode === 'japanese_asmr' ? JAPANESE_ASMR_VAD_MODEL_ID : config.vadEnabled ? LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.id : undefined;
}
function resolveTaskVad(resolver: LocalSubtitleJobModelResolver, id: string | undefined, signal: AbortSignal) {
  return id ? resolver.resolveManagedVad(id, signal) : undefined;
}
function freezeConfig(request: EnqueueTranscriptionRequest, model: Managed, backend: Execution['config']['resolvedBackend']): Execution['config'] {
  return Object.freeze({ schemaVersion: LOCAL_SUBTITLE_DOMAIN_SCHEMA_VERSION, serverHttpContractVersion: LOCAL_SUBTITLE_SERVER_HTTP_CONTRACT_VERSION,
    snapshotId: randomUUID(), createdAt: timestamp(),
    model: Object.freeze({ engine: 'whisper_cpp', engineVersion: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.engine.version,
      engineCommit: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.engine.commit, modelManifestVersion: LOCAL_SUBTITLE_MODEL_MANIFEST_VERSION,
      modelId: model.id, modelHash: model.sha256 }), devicePreference: request.config.devicePreference, resolvedBackend: backend,
    language: request.config.language, taskMode: request.config.taskMode,
    inference: Object.freeze({ cuePolicy: LOCAL_SUBTITLE_CUE_POLICY, windowStrategy: request.config.windowStrategy ?? 'fixed_v1',
      advanced: Object.freeze({ ...request.config.advanced }),
      vad: Object.freeze({ enabled: request.config.mode !== 'japanese_asmr' && request.config.vadEnabled, modelId: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.id,
        tokenTimestamps: false, timelinePolicy: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.timelinePolicy }),
      rawQualityGate: Object.freeze({ maxSegmentDurationMs: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.transcript.maxRawSegmentDurationMs,
        repeatedCueThreshold: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.transcript.repeatedCueThreshold,
        repeatedCoverageMs: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.transcript.repeatedCoverageMs,
        maxRetryDepth: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.transcript.maxRetryDepth }) }),
  });
}
