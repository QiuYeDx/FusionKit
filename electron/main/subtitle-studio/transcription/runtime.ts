import { openJapaneseAsmrHost } from './native/japanese-asmr-host';
import { canPrepareAsmrAhead } from './lookahead';
import { JAPANESE_ASMR_VAD_MODEL_ID } from '../../../../src/subtitle-studio/transcription/japanese-asmr-contract';
import path from 'node:path';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { z } from 'zod';
import {
  LocalSubtitleCapabilityLeaseCoordinator, LocalSubtitleImportTokenRegistry,
  LocalSubtitleInputAuthorizationRegistry, LocalSubtitleOutputDirectoryAuthorizationRegistry,
  type LocalSubtitleOwnerKey,
} from './native/authorizations';
import { LocalSubtitleArtifactHandoffService, type LocalSubtitleTranslationImportTokenRegistry } from './native/artifact-handoff';
import { createLocalSubtitleProductionBackendAttestor, createWindowsCudaProcessMemoryProbe } from './native/backend-attestor';
import { createCudaObservations } from './performance';
import { LocalSubtitleBackendResolver } from './native/backend-resolver';
import { LOCAL_SUBTITLE_WINDOWS_CUDA_PACK_DEFINITION } from './native/accelerator-manager';
import { LocalSubtitleJobManager } from './native/job-manager';
import { LocalSubtitleMediaNormalizer, type LocalSubtitleMediaNormalizerOptions } from './native/media-normalizer';
import { LocalSubtitleModelManager, type LocalSubtitleModelManagerOptions } from './native/model-manager';
import { LocalSubtitleProductionExecutor } from './native/production-executor';
import { LocalSubtitleServerSupervisor, type LocalSubtitleServerSupervisorOptions } from './native/server-supervisor';
import { LocalSubtitleSessionRegistry, type LocalSubtitleResourceEventListener } from './native/session-registry';
import { LocalSubtitleSessionLifecycle } from './native/session-lifecycle';
import { LocalSubtitleArtifactRegistry } from './native/subtitle-artifact-registry';
import { LocalSubtitleExporter } from './native/subtitle-exporter';
import { cleanupLocalSubtitleResourceStartupOrphans } from './native/resource-startup-cleaner';
import { LocalSubtitleResourceError, assertSupportedLocalSubtitleRuntimeTarget } from './native/resource-manifest';
import {
  verifyLocalSubtitleRuntimeBundle, type LocalSubtitleResourceEnvironment,
  type LocalSubtitleRuntimeVerificationScope, type LocalSubtitleSignatureVerifier,
} from './native/resource-path';
import type { LocalSubtitleMainRuntimeShutdownReason, LocalSubtitleMainRuntimeTarget } from './native/main-runtime';
import { DocumentRepository } from '../document-repository';
import { TranscriptionExecutor } from './transcript-executor';
import { createTranscriptionTaskService, type TranscriptionRetryOverrides, type TranscriptionTaskService } from './task-service';
import type { EnqueueTranscriptionRequest } from '../../../../src/subtitle-studio/transcription/task-contract';
import { enqueueTranscriptionRequestSchema } from '../../../../src/subtitle-studio/transcription/task-contract';
import type { SpeechResourceService } from '../../speech-resources/service';
import { canonicalResourceId, SPEECH_CUDA_RESOURCE_ID } from '../../speech-resources/catalog';
import { createStudioSharedResources, type StudioSharedResources } from './shared-resources';
import { createLocalSubtitleServerSession } from './native/server-session';
import type { LocalSubtitleServerRawSegment } from './native/server-contract';
import { localSubtitleFileIdentityForPath } from './native/filesystem-object-identity';
import { LOCAL_SUBTITLE_PRODUCTION_CONTRACT, type LocalSubtitleDevicePreference } from '../../../../src/subtitle-studio/transcription/domain';
import type { LocalSubtitleMediaProbeSummary } from '../../../../src/subtitle-studio/transcription/ipc-contract';
import type { AudioTrack } from '../../../../src/subtitle-studio/domain';
import { audioTrackOfProbe } from '../../../../src/subtitle-studio/cue-audio';
import { cleanupSpeechResourceSessionStartupOrphans } from '../../speech-resources/engine/resource-startup-cleaner';
import type { AutomaticTranslationCoordinator } from '../automatic-translation';
import type { AutomaticKnowledgeCapture } from '../automatic-knowledge';
import type { AutomaticExporter } from '../automatic-export';

export interface TranscriptionRuntimeOptions {
  readonly userDataRoot: string;
  readonly environment: LocalSubtitleResourceEnvironment;
}

/** Application-owned collaborators and low-level adapters for isolated hosts/tests. */
export interface TranscriptionRuntimeDependencies {
  readonly sharedResources?: SpeechResourceService;
  readonly automaticTranslation?: Pick<AutomaticTranslationCoordinator, 'handoff'>;
  readonly automaticKnowledge?: AutomaticKnowledgeCapture;
  readonly automaticExport?: Pick<AutomaticExporter, 'exportDocument'>;
  readonly signatureVerifier?: LocalSubtitleSignatureVerifier;
  readonly media?: Pick<LocalSubtitleMediaNormalizerOptions, 'processRunner' | 'availableBytes' | 'sourceEnvironment'>;
  readonly server?: Omit<LocalSubtitleServerSupervisorOptions, 'managedResourceRoot'>;
  readonly resources?: Pick<LocalSubtitleModelManagerOptions,
    'modelCatalog' | 'availableBytes' | 'downloadResource' | 'removeStagingDirectory'>;
  readonly startupCleanup?: typeof cleanupLocalSubtitleResourceStartupOrphans;
}

export class TranscriptionRuntimeError extends Error {
  constructor(readonly code: 'invalid_configuration' | 'runtime_busy' | 'not_initialized' | 'runtime_closed' | 'owner_released') {
    super(`Subtitle Studio transcription runtime: ${code}.`);
    this.name = 'TranscriptionRuntimeError';
  }
}

const ownerSchema = z.object({ webContentsId: z.number().int().positive(),
  ownerSessionId: z.string().min(1).max(128).refine(value => value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value)) }).strict();
const importSchema = z.object({ owner: ownerSchema, filePath: z.string().min(1), modelId: z.string().min(1) }).strict();
/** One short 16 kHz mono WAV to recognize again, outside the task queue. */
export type RecognizeClipRequest = {
  modelId: string; devicePreference: LocalSubtitleDevicePreference; language: string; initialPrompt?: string;
  /** A gained clip is sent with voice detection and this padding, as a gained transcription window is. */
  vadSpeechPadMs?: number;
  /** Text only, for a model whose timestamps are unusable: its segments span the clip. */
  noTimestamps?: true;
  filePath: string; signal?: AbortSignal;
};
/** What the server heard in a clip; segment times are the clip's own. */
export type RecognizedClip = Readonly<{ text: string; language: string; segments: readonly LocalSubtitleServerRawSegment[] }>;
/** Threads the transcription executor gives the server; a recognition reuses the same load. */
const RECOGNIZE_CPU_THREADS = 4;
const absolutePathSchema = z.string().min(1).refine(value => !value.includes('\0') && path.isAbsolute(value));
const targetFields = { platform: z.enum(['darwin', 'win32']).optional(), arch: z.enum(['arm64', 'x64']).optional() };
const optionsSchema = z.object({ userDataRoot: absolutePathSchema, environment: z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('development'), appRoot: absolutePathSchema, ...targetFields }).strict(),
  z.object({ mode: z.literal('packaged'), resourcesPath: absolutePathSchema, ...targetFields }).strict(),
]) }).strict();
const roots = new Map<string, object>();
type Phase = 'new' | 'initializing' | 'initialized' | 'failed' | 'closing' | 'closed';

/** Construction is inert. Initialization owns private storage; native work remains explicit. */
export function createTranscriptionRuntime(options: TranscriptionRuntimeOptions, dependencies: TranscriptionRuntimeDependencies = {}, repository?: DocumentRepository) {
  const parsedOptions = optionsSchema.safeParse(options);
  if (!parsedOptions.success || path.parse(options.userDataRoot).root === path.resolve(options.userDataRoot)) {
    throw new TranscriptionRuntimeError('invalid_configuration');
  }
  const environment = Object.freeze({ ...parsedOptions.data.environment });
  if (repository !== undefined && !(repository instanceof DocumentRepository)) throw new TranscriptionRuntimeError('invalid_configuration');
  try { assertSupportedLocalSubtitleRuntimeTarget(environment.platform ?? process.platform, environment.arch ?? process.arch); }
  catch { throw new TranscriptionRuntimeError('invalid_configuration'); }
  const userDataRoot = path.resolve(options.userDataRoot);
  const managedResourceRoot = path.join(userDataRoot, 'subtitle-studio', 'transcription');
  const identity = {};
  const owners = new Map<string, { owner: LocalSubtitleOwnerKey; released: boolean; controller: AbortController }>();
  let phase: Phase = 'new';
  let lockKey: string | undefined;
  let initialization: Promise<void> | undefined;
  let shutdownOperation: Promise<void> | undefined;
  let terminal = false;
  let services: ReturnType<typeof compose> | undefined;
  const ownerReleases = new Map<string, Promise<void>>();
  const partial: { jobs?: LocalSubtitleJobManager; models?: LocalSubtitleModelManager | StudioSharedResources; media?: LocalSubtitleMediaNormalizer;
    server?: LocalSubtitleServerSupervisor; registry?: LocalSubtitleSessionRegistry } = {};

  function ownerKey(owner: LocalSubtitleOwnerKey) { return `${owner.webContentsId}:${owner.ownerSessionId}`; }
  // The latest probes of each owner, so a published transcript remembers which audio track it used.
  const probes = new Map<string, Map<string, LocalSubtitleMediaProbeSummary>>();
  function rememberProbe(owner: LocalSubtitleOwnerKey, summary: LocalSubtitleMediaProbeSummary) {
    const files = probes.get(ownerKey(owner)) ?? new Map<string, LocalSubtitleMediaProbeSummary>();
    probes.set(ownerKey(owner), files);
    files.delete(summary.fileToken); files.set(summary.fileToken, summary);
    if (files.size > 200) files.delete(files.keys().next().value!);
    return summary;
  }
  function describeAudioTrack(owner: LocalSubtitleOwnerKey, fileToken: string, audioStreamId?: string): AudioTrack | undefined {
    const summary = probes.get(ownerKey(owner))?.get(fileToken);
    return summary && audioTrackOfProbe(summary, audioStreamId);
  }
  function discardProbe(media: LocalSubtitleMediaNormalizer, owner: LocalSubtitleOwnerKey, fileToken: string) {
    probes.get(ownerKey(owner))?.delete(fileToken);
    media.releaseDraftProbe(owner, fileToken);
  }
  function requireReady() {
    if (terminal) throw new TranscriptionRuntimeError('runtime_closed');
    if (phase !== 'initialized' || !services) throw new TranscriptionRuntimeError('not_initialized');
    return services;
  }
  function requireOwner(value: LocalSubtitleOwnerKey) {
    const current = requireReady();
    const owner = Object.freeze(ownerSchema.parse(value));
    const key = ownerKey(owner);
    if (owners.get(key)?.released) throw new TranscriptionRuntimeError('owner_released');
    if (!owners.has(key)) owners.set(key, { owner, released: false, controller: new AbortController() });
    return { current, owner, signal: owners.get(key)!.controller.signal };
  }
  async function completeOwner<T>(owner: LocalSubtitleOwnerKey, work: Promise<T>): Promise<T> {
    const result = await work; requireOwner(owner); return result;
  }
  const ownerSignal = (signal: AbortSignal, external?: AbortSignal) => external ? AbortSignal.any([signal, external]) : signal;
  const verifyRuntime = (scope: LocalSubtitleRuntimeVerificationScope) => verifyLocalSubtitleRuntimeBundle({
    environment, scope, ...(dependencies.signatureVerifier ? { signatureVerifier: dependencies.signatureVerifier } : {}),
  });

  function compose() {
    const inputs = new LocalSubtitleInputAuthorizationRegistry();
    const outputs = new LocalSubtitleOutputDirectoryAuthorizationRegistry();
    const leases = new LocalSubtitleCapabilityLeaseCoordinator(inputs, outputs);
    const artifacts = new LocalSubtitleArtifactRegistry();
    const importTokens: LocalSubtitleTranslationImportTokenRegistry = new LocalSubtitleImportTokenRegistry();
    const handoffs = new LocalSubtitleArtifactHandoffService(artifacts, importTokens);
    const media = partial.media = new LocalSubtitleMediaNormalizer({ ...dependencies.media, environment, managedResourceRoot,
      inputAuthorizations: inputs, signatureVerifier: dependencies.signatureVerifier });
    const cudaProbe = (environment.platform ?? process.platform) === 'win32' && (environment.arch ?? process.arch) === 'x64'
      ? createWindowsCudaProcessMemoryProbe(process.env) : undefined;
    const cuda = cudaProbe && createCudaObservations(cudaProbe, process.env.FUSIONKIT_ASMR_PROFILE === '1');
    const attestor = createLocalSubtitleProductionBackendAttestor({ platform: environment.platform, arch: environment.arch,
      cudaProcessMemoryProbe: cuda?.verify });
    const server = partial.server = new LocalSubtitleServerSupervisor({ ...dependencies.server,
      managedResourceRoot: dependencies.sharedResources?.managedResourceRoot ?? managedResourceRoot,
      dependencies: { verifyBackend: attestor.verifyBackend, ...dependencies.server?.dependencies,
        ...(dependencies.sharedResources ? { createSession: () => createLocalSubtitleServerSession(managedResourceRoot) } : {}) } });
    const registry = partial.registry = new LocalSubtitleSessionRegistry();
    let jobs: LocalSubtitleJobManager | undefined;
    let tasks: TranscriptionTaskService | undefined;
    const isResourceBusy = (id: string) => phase !== 'closed' && Boolean(tasks?.isResourceBusy(id)
      || (id === SPEECH_CUDA_RESOURCE_ID && tasks?.isResourceBusy(LOCAL_SUBTITLE_WINDOWS_CUDA_PACK_DEFINITION.resourceId))
      || jobs?.isManagedModelBusy(id) || jobs?.isManagedVadBusy(id) || jobs?.isManagedAcceleratorBusy(id)
      || server.isManagedAcceleratorBusy(id) || server.snapshot.modelId === id || server.snapshot.vadModelId === id);
    const models = partial.models = dependencies.sharedResources ? createStudioSharedResources({ service: dependencies.sharedResources,
      isResourceBusy, platform: environment.platform, arch: environment.arch }) : new LocalSubtitleModelManager({ ...dependencies.resources,
      managedResourceRoot, runtimeEnvironment: environment, supervisor: server, sessionRegistry: registry,
      // The factory ran this exact cleanup before composing any service that could own live work.
      startupCleanup: async () => undefined,
      verifyServerRuntime: () => verifyRuntime('server'),
      isResourceBusy,
    });
    const resolveCudaAccelerator = (signal?: AbortSignal) => models.resolveManagedAccelerator(LOCAL_SUBTITLE_WINDOWS_CUDA_PACK_DEFINITION.resourceId, signal);
    const backendResolver = new LocalSubtitleBackendResolver({ runtimeEnvironment: environment,
      verifyServerRuntime: () => verifyRuntime('server'), resolveCudaAccelerator,
      metalAttestationAvailable: attestor.supportedBackends.includes('metal'), cudaAttestationAvailable: attestor.supportedBackends.includes('cuda') });
    if (repository) {
      const executor = new TranscriptionExecutor({ media, supervisor: server, runtimeEnvironment: environment, resolveCudaAccelerator,
        openAsmrHost: openJapaneseAsmrHost, observeCuda: (signal, stats) => cuda?.watch(server.snapshot.processId, signal, stats) });
      tasks = createTranscriptionTaskService({ repository, inputs, leases, media, modelResolver: models, backendResolver, executor,
        lookahead: {
          durationMs: (owner, token) => probes.get(ownerKey(owner))?.get(token)?.durationMs,
          allow: async (owner, taskId, next) => process.env.FUSIONKIT_ASMR_LOOKAHEAD !== '0' && canPrepareAsmrAhead(next)
            && media.allowAsmrLookahead(owner, taskId, next.sourceBytes, next.durationMs!),
        },
        automaticTranslation: dependencies.automaticTranslation, automaticKnowledge: dependencies.automaticKnowledge, automaticExport: dependencies.automaticExport,
        describeAudioTrack, probeRetry: async (owner, fileToken, signal) =>
          rememberProbe(owner, await media.probeDraft({ owner, fileToken, signal })).audioTracks });
    } else {
      // Retain the resource-only T03 host contract; no legacy job API is exposed.
      const exporter = new LocalSubtitleExporter(artifacts);
      const executor = new LocalSubtitleProductionExecutor({ media, supervisor: server, inputs, outputs, exporter,
        runtimeEnvironment: environment, resolveCudaAccelerator });
      jobs = partial.jobs = new LocalSubtitleJobManager({ registry, inputs, outputs, leases, runtimeVerifier: media,
        backendResolver, modelResolver: models, mediaSelections: media, executor, artifacts: handoffs });
    }
    // Document tasks are joined explicitly before resource/media shutdown begins.
    const taskTarget = jobs ?? { releaseOwner() {}, async shutdown() {} };
    const lifecycle = new LocalSubtitleSessionLifecycle(taskTarget, models, media, server, registry);
    return { inputs, outputs, artifacts, importTokens, media, server, models, registry, lifecycle, tasks, backendResolver };
  }

  function releaseCapabilities(owner: LocalSubtitleOwnerKey) {
    if (!services) return;
    const failures: unknown[] = [];
    for (const target of [services.inputs, services.outputs, services.artifacts, services.importTokens]) {
      try { target.releaseOwner(owner); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Transcription capabilities could not be released.');
  }
  function releaseLock() {
    if (lockKey && roots.get(lockKey) === identity) roots.delete(lockKey);
    lockKey = undefined;
  }
  async function closeServices(reason: LocalSubtitleMainRuntimeShutdownReason) {
    const failures: unknown[] = [];
    if (services) {
      try { await services.tasks?.shutdown(reason); } catch (error) { failures.push(error); }
      // Existing owner releases must finish before closing their backing services.
      const releases = await Promise.allSettled([...ownerReleases.values()]);
      for (const result of releases) if (result.status === 'rejected') failures.push(result.reason);
      try { await services.lifecycle.shutdown(reason); } catch (error) { failures.push(error); }
    } else {
      for (const targets of [[partial.jobs, partial.models], [partial.media, partial.server], [partial.registry]]) {
        const results = await Promise.allSettled(targets.filter((target): target is NonNullable<typeof target> => Boolean(target))
          .map(target => Promise.resolve().then(() => (target as LocalSubtitleMainRuntimeTarget).shutdown(reason))));
        for (const result of results) if (result.status === 'rejected') failures.push(result.reason);
      }
    }
    for (const record of owners.values()) {
      record.released = true;
      record.controller.abort();
      try { releaseCapabilities(record.owner); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Transcription runtime cleanup failed.');
    services?.tasks?.confirmCleanup();
    releaseLock();
  }

  function initialize(): Promise<void> {
    if (terminal) return Promise.reject(new TranscriptionRuntimeError('runtime_closed'));
    if (initialization) return initialization;
    phase = 'initializing';
    initialization = Promise.resolve().then(async () => {
      // The app's shared migration completes before any per-domain startup cleaner runs.
      await dependencies.sharedResources?.initialize();
      await mkdir(userDataRoot, { recursive: true, mode: 0o700 });
      const rootStat = await lstat(userDataRoot);
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new TranscriptionRuntimeError('invalid_configuration');
      const canonical = path.join(await realpath(userDataRoot), 'subtitle-studio', 'transcription');
      const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
      if (roots.has(key)) throw new TranscriptionRuntimeError('runtime_busy');
      roots.set(key, identity); lockKey = key;
      for (const directory of [path.dirname(managedResourceRoot), managedResourceRoot]) {
        await mkdir(directory, { recursive: false, mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
        const stat = await lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new TranscriptionRuntimeError('invalid_configuration');
      }
      if (terminal) throw new TranscriptionRuntimeError('runtime_closed');
      // The frozen cleaner also removes resource staging; preserve shared migration sources.
      if (!dependencies.sharedResources) await (dependencies.startupCleanup ?? cleanupLocalSubtitleResourceStartupOrphans)({ managedResourceRoot,
        platform: environment.platform ?? process.platform, arch: environment.arch ?? process.arch });
      else await cleanupSpeechResourceSessionStartupOrphans({ managedResourceRoot, platform: environment.platform ?? process.platform });
      if (terminal) throw new TranscriptionRuntimeError('runtime_closed');
      services = compose();
      await services.models.initialize();
      if (terminal) throw new TranscriptionRuntimeError('runtime_closed');
      phase = 'initialized';
    }).catch(async error => {
      phase = 'failed';
      try { await closeServices('fatal'); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Transcription initialization and cleanup failed.'); }
      throw error;
    });
    return initialization;
  }

  function enqueue(value: LocalSubtitleOwnerKey, request: EnqueueTranscriptionRequest) {
    const { current, owner, signal } = requireOwner(value);
    if (!current.tasks) throw new TranscriptionRuntimeError('invalid_configuration');
    const tasks = current.tasks;
    const submit = (batch: EnqueueTranscriptionRequest) => completeOwner(owner, tasks.enqueue(owner, batch, signal)).then(admission => {
      // Admission has copied the selected tracks into task-owned records. Failed submissions keep their drafts.
      for (const { fileToken } of batch.files) discardProbe(current.media, owner, fileToken);
      return admission;
    });
    if (!dependencies.sharedResources) return submit(request);
    const parsed = enqueueTranscriptionRequestSchema.parse(request), config = parsed.config;
    const use = dependencies.sharedResources.reserveUse([config.modelId,
      ...(config.mode === 'japanese_asmr' ? [JAPANESE_ASMR_VAD_MODEL_ID] : config.vadEnabled ? ['silero-vad-v6.2.0-ggml'] : []),
      ...((environment.platform ?? process.platform) === 'win32' && ['auto', 'cuda'].includes(config.devicePreference) ? [SPEECH_CUDA_RESOURCE_ID] : [])].map(canonicalResourceId));
    try { return submit(parsed).finally(() => use.release()); }
    catch (error) { use.release(); throw error; }
  }

  function shutdown(reason: LocalSubtitleMainRuntimeShutdownReason = 'app_quit'): Promise<void> {
    if (shutdownOperation) return shutdownOperation;
    if (phase === 'closed') return Promise.resolve();
    terminal = true; phase = 'closing';
    shutdownOperation = Promise.resolve().then(async () => {
      // Initialization reports its own error and cleans partial construction before this joins it.
      if (initialization) await Promise.allSettled([initialization]);
      await closeServices(reason);
      phase = 'closed';
    }).catch(error => { phase = 'failed'; shutdownOperation = undefined; throw error; });
    // Cache before synchronous abort callbacks can re-enter shutdown.
    for (const record of owners.values()) record.controller.abort();
    return shutdownOperation;
  }

  return Object.freeze({
    managedResourceRoot, initialize, shutdown,
    snapshot: () => Object.freeze({ phase, server: services?.server.snapshot ?? null }),
    releaseOwner(value: LocalSubtitleOwnerKey) {
      const owner = Object.freeze(ownerSchema.parse(value));
      const key = ownerKey(owner);
      probes.delete(key);
      const fence = () => {
        const record = owners.get(key);
        if (record) { record.released = true; record.controller.abort(); }
        else { const controller = new AbortController(); owners.set(key, { owner, released: true, controller }); controller.abort(); }
      };
      const failures: unknown[] = [];
      if (!services?.tasks) {
        fence();
        try { releaseCapabilities(owner); } catch (error) { failures.push(error); }
        try { services?.lifecycle.releaseOwner(owner); } catch (error) { failures.push(error); }
        if (failures.length) throw new AggregateError(failures, 'Transcription owner release failed.');
        return Promise.resolve();
      }
      if (ownerReleases.has(key)) return ownerReleases.get(key)!;
      const current = services;
      let resolveRelease!: () => void;
      let rejectRelease!: (error: unknown) => void;
      const operation = new Promise<void>((resolve, reject) => { resolveRelease = resolve; rejectRelease = reject; });
      ownerReleases.set(key, operation);
      void operation.then(() => { if (ownerReleases.get(key) === operation) ownerReleases.delete(key); },
        () => { if (ownerReleases.get(key) === operation) ownerReleases.delete(key); });
      // Both owner abort and task release can synchronously re-enter this facade.
      fence();
      try { releaseCapabilities(owner); } catch (error) { failures.push(error); }
      let joined: Promise<void> | undefined;
      try { joined = current.tasks!.releaseOwner(owner); } catch (error) { failures.push(error); }
      void Promise.resolve().then(async () => {
        try { await joined; } catch (error) { failures.push(error); }
        try { current.lifecycle.releaseOwner(owner); } catch (error) { failures.push(error); }
        if (failures.length) throw new AggregateError(failures, 'Transcription owner release failed.');
      }).then(resolveRelease, rejectRelease);
      return operation;
    },
    async inspectRuntime(scope: LocalSubtitleRuntimeVerificationScope = 'all') {
      requireReady();
      try {
        const result = await verifyRuntime(scope);
        requireReady();
        return Object.freeze({ status: 'verified' as const, runtimeGeneration: result.runtimeGeneration, target: result.target });
      } catch (error) {
        requireReady();
        if (!(error instanceof LocalSubtitleResourceError)) throw error;
        return Object.freeze({ status: error.code.endsWith('_missing') ? 'missing' as const : 'invalid' as const,
          code: error.code, stage: error.stage });
      }
    },
    media: Object.freeze({
      authorizeInput(value: LocalSubtitleOwnerKey, filePath: string) {
        const { current, owner } = requireOwner(value);
        return completeOwner(owner, current.inputs.authorize(owner, filePath, ['probe', 'transcribe', 'derive_source_output']));
      },
      revokeInput(value: LocalSubtitleOwnerKey, fileToken: string) {
        const { current, owner } = requireOwner(value);
        const revoked = current.inputs.revokeDraft(owner, fileToken);
        if (revoked) discardProbe(current.media, owner, fileToken);
        return revoked;
      },
      probe(value: LocalSubtitleOwnerKey, fileToken: string, signal?: AbortSignal) {
        const { current, owner, signal: lifetime } = requireOwner(value);
        return completeOwner(owner, current.media.probeDraft({ owner, fileToken, signal: ownerSignal(lifetime, signal) }).then(summary => rememberProbe(owner, summary)));
      },
    }),
    tasks: Object.freeze({
      enqueue,
      /**
       * Submits a failed or empty task again (task-service prepareRetry): the new authorization is probed as a chosen
       * file is, so its audio track can be bound and the document remembers it, then enqueued as any batch is. An
       * authorization that does not become a task is revoked.
       */
      async retry(value: LocalSubtitleOwnerKey, taskId: string, overrides?: TranscriptionRetryOverrides) {
        const { current, owner, signal } = requireOwner(value);
        if (!current.tasks) throw new TranscriptionRuntimeError('invalid_configuration');
        const request = await current.tasks.prepareRetry(owner, taskId, overrides, signal);
        const { fileToken } = request.files[0]!;
        try {
          return await enqueue(owner, request);
        } catch (error) {
          if (current.inputs.revokeDraft(owner, fileToken)) discardProbe(current.media, owner, fileToken);
          throw error;
        }
      },
      revealInput(value: LocalSubtitleOwnerKey, taskId: string, action: (inputPath: string) => void, guard: () => void) {
        const { current, owner } = requireOwner(value);
        if (!current.tasks) throw new TranscriptionRuntimeError('invalid_configuration');
        return completeOwner(owner, current.tasks.revealInput(owner, taskId, action, guard));
      },
      review(value: LocalSubtitleOwnerKey, taskId: string, offset: number, limit: number, optional = false) {
        const { current, owner } = requireOwner(value);
        if (!current.tasks) throw new TranscriptionRuntimeError('invalid_configuration');
        return current.tasks.review(owner, taskId, offset, limit, optional);
      },
      readReviewAudio(value: LocalSubtitleOwnerKey, taskId: string, index: number, read: Parameters<TranscriptionTaskService['readReviewAudio']>[3], optional = false) {
        const { current, owner } = requireOwner(value);
        if (!current.tasks) throw new TranscriptionRuntimeError('invalid_configuration');
        return completeOwner(owner, current.tasks.readReviewAudio(owner, taskId, index, read, optional));
      },
      locateReview(value: LocalSubtitleOwnerKey, taskId: string, offset: number, limit: number, optional = false) {
        const { current, owner } = requireOwner(value);
        if (!current.tasks) throw new TranscriptionRuntimeError('invalid_configuration');
        return completeOwner(owner, current.tasks.locateReview(owner, taskId, offset, limit, optional));
      },
      list(value: LocalSubtitleOwnerKey) {
        const { current, owner } = requireOwner(value);
        if (!current.tasks) throw new TranscriptionRuntimeError('invalid_configuration');
        return current.tasks.list(owner);
      },
      cancel(value: LocalSubtitleOwnerKey, taskId: string) {
        const { current, owner } = requireOwner(value);
        if (!current.tasks) throw new TranscriptionRuntimeError('invalid_configuration');
        return current.tasks.cancel(owner, taskId);
      },
      remove(value: LocalSubtitleOwnerKey, taskId: string) {
        const { current, owner } = requireOwner(value);
        if (!current.tasks) throw new TranscriptionRuntimeError('invalid_configuration');
        return current.tasks.remove(owner, taskId);
      },
      waitForIdle() { return requireReady().tasks?.waitForIdle() ?? Promise.resolve(); },
    }),
    resources: Object.freeze({
      status() { const { models } = requireReady(); return 'status' in models ? models.status() : undefined; },
      list(value: LocalSubtitleOwnerKey, signal?: AbortSignal) {
        const { current, owner, signal: lifetime } = requireOwner(value);
        return completeOwner(owner, current.models.listManagedResources(owner, ownerSignal(lifetime, signal)));
      },
      importModel(input: { owner: LocalSubtitleOwnerKey; filePath: string; modelId: string }) {
        const parsed = importSchema.parse(input);
        const { current, owner } = requireOwner(parsed.owner);
        return current.models.importModel({ owner, filePath: parsed.filePath, modelId: parsed.modelId, mode: 'copy' });
      },
      install(value: LocalSubtitleOwnerKey, resourceId: string) {
        const { current, owner } = requireOwner(value); return current.models.startResourceInstall(owner, resourceId);
      },
      cancel(value: LocalSubtitleOwnerKey, jobId: string) {
        const { current, owner } = requireOwner(value); return current.models.cancelResourceJob(owner, jobId);
      },
      delete(value: LocalSubtitleOwnerKey, resourceId: string) {
        const { current, owner } = requireOwner(value); return completeOwner(owner, current.models.deleteManagedResource(owner, resourceId));
      },
      resolveModel(value: LocalSubtitleOwnerKey, modelId: string, signal?: AbortSignal) {
        const { current, owner, signal: lifetime } = requireOwner(value);
        return completeOwner(owner, current.models.resolveManagedModel(modelId, ownerSignal(lifetime, signal)));
      },
      snapshot(value: LocalSubtitleOwnerKey) {
        const { current, owner } = requireOwner(value); return current.models.getSessionSnapshot(owner);
      },
      subscribe(value: LocalSubtitleOwnerKey, listener: LocalSubtitleResourceEventListener) {
        const { current, owner } = requireOwner(value); return current.models.onResourceEvent(owner, listener);
      },
      waitForIdle() { return requireReady().models.waitForIdle(); },
    }),
    recognize: Object.freeze({
      /**
       * Recognizes a short clip with an installed model, as a transcription task would: the model,
       * server runtime and backend are resolved the same way and the server process is shared when
       * the load matches; another model, or voice detection on or off, reloads it. VAD only for a
       * gained clip, as for a gained window; without an installed VAD the clip is sent without it.
       * A running transcription with another load makes the server busy.
       */
      async clip(value: LocalSubtitleOwnerKey, request: RecognizeClipRequest): Promise<RecognizedClip> {
        const { current, owner, signal: lifetime } = requireOwner(value);
        const signal = ownerSignal(lifetime, request.signal);
        const cuda = (environment.platform ?? process.platform) === 'win32' && ['auto', 'cuda'].includes(request.devicePreference);
        const vadId = LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.id, padded = request.vadSpeechPadMs !== undefined;
        const use = dependencies.sharedResources?.reserveUse([request.modelId, ...(padded ? [vadId] : []), ...(cuda ? [SPEECH_CUDA_RESOURCE_ID] : [])].map(canonicalResourceId));
        try {
          const model = await current.models.resolveManagedModel(request.modelId, signal);
          requireOwner(owner);
          const vad = padded ? await current.models.resolveManagedVad(vadId, signal).then(
            found => found.sha256 === LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.sha256 ? found : undefined,
            () => { signal.throwIfAborted(); return undefined; }) : undefined;
          requireOwner(owner);
          const runtime = await verifyRuntime('server');
          const resolution = await current.backendResolver.resolveBackend({ model, devicePreference: request.devicePreference,
            admittedRuntimeGeneration: runtime.runtimeGeneration, signal });
          requireOwner(owner);
          const common = { purpose: 'inference' as const, verifiedRuntime: runtime, serverArtifactId: resolution.serverArtifact.id, model,
            ...(vad ? { vadModel: vad } : {}), threads: RECOGNIZE_CPU_THREADS };
          const lease = await current.server.acquire(owner, resolution.resolvedBackend === 'cuda'
            ? { ...common, backend: 'cuda', acceleratorPack: resolution.acceleratorPack! }
            : { ...common, backend: resolution.resolvedBackend }, signal);
          try {
            const expectedFileIdentity = await localSubtitleFileIdentityForPath(request.filePath);
            const operation = current.server.beginInference(lease, { requestGeneration: 1, filePath: request.filePath, expectedFileIdentity,
              language: request.language, taskMode: 'transcribe', beamSize: 5, temperature: 0, vadEnabled: !!vad, vadMinSilenceMs: 500,
              ...(vad ? { vadSpeechPadMs: request.vadSpeechPadMs } : {}), ...(request.noTimestamps ? { noTimestamps: true as const } : {}),
              ...(request.initialPrompt ? { initialPrompt: request.initialPrompt } : {}), signal });
            const { result } = (await operation.result).response;
            requireOwner(owner);
            return Object.freeze({ text: result.text.trim(), language: result.language, segments: result.segments });
          } finally { await current.server.release(lease); }
        } finally { use?.release(); }
      },
    }),
  });
}

export type TranscriptionRuntime = ReturnType<typeof createTranscriptionRuntime>;
