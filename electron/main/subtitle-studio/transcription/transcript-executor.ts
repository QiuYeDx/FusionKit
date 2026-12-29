import { createAsmrTimingReader, scanJapaneseAsmrTiming, type JapaneseAsmrDecodeInterval, type JapaneseAsmrTimingPlan } from './native/japanese-asmr-segmentation';
import { canDeferAsmrReview, isAsmrPlaceholder, japaneseAsmrReadingsAgree, judgeJapaneseAsmrReading } from './native/japanese-asmr-recovery';
import type { JapaneseAsmrHost } from './native/japanese-asmr-host';
import type { AsmrPerformance } from './performance';
import { JAPANESE_ASMR_MODEL_ID, JAPANESE_ASMR_VAD_MODEL_ID } from '../../../../src/subtitle-studio/transcription/japanese-asmr-contract';
import type { JapaneseAsmrPhase, JapaneseAsmrReviewRange } from '../../../../src/subtitle-studio/transcription/task-contract';
import { hasVariantOverlapBudget, planVariantOverlapReview } from "./native/cue-variant-overlap-resolver";
import { planOverlapGroupReview } from "./native/overlap-group-review";
import { overlapGroupSourceOptions, selectOverlapGroupSource } from "./native/overlap-group-selection";
import { summarizeLocalSubtitleCues } from "./native/cue-summary";
import { restoreFinalLocalSubtitleSeparators } from "./native/cue-display-separators";
import { inspectVariantOverlapTiming } from "./native/cue-variant-overlap-evidence";
import { inspectShortOnsetSource, inspectShortOnsetView, inspectShortOnsetConsensus, type ShortOnsetAudio, type ShortOnsetView } from "./native/cue-short-onset-evidence";
import { hasContainedOverlapBudget, planContainedOverlapReview } from "./native/cue-contained-overlap-resolver";
import { inspectContainedOverlapTiming } from "./native/cue-contained-overlap-evidence";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { shouldRetryUnconditionedAudio } from "./native/quiet-audio";
import { planLocalSubtitleOverlapReview, resolveLocalSubtitleOverlap } from "./native/cue-overlap-resolver";
import { hasPrefixOverlapBudget, planPrefixOverlapReview } from "./native/cue-prefix-overlap-resolver";
import { hasMultiOverlapBudget, planMultiOverlapReview } from "./native/cue-multi-overlap-resolver";
import { inspectMultiOverlapTiming } from "./native/cue-multi-overlap-evidence";
import { inspectPrefixOverlapTiming, type PrefixOverlapView } from "./native/cue-prefix-overlap-evidence";
import { needsLocalSubtitleSeparators, needsLocalSubtitleDtwRefinement, restoreLocalSubtitleCueSeparators, refineLocalSubtitleCueWithDtw } from "./native/cue-separator-restorer";
import {
  LOCAL_SUBTITLE_ERROR_MANIFEST,
  LOCAL_SUBTITLE_LIMITS,
  LOCAL_SUBTITLE_PRODUCTION_CONTRACT,
  createLocalSubtitleError,
  isLocalSubtitleErrorCode,
  type LocalSubtitleError,
  type LocalSubtitleErrorCode,
  type LocalSubtitleCueSummary,
  type LocalSubtitleTranscript,
  type LocalSubtitleDiagnostics,
  type LocalSubtitleOperationStage,
} from "../../../../src/subtitle-studio/transcription/domain";
import type {
  LocalSubtitleJobBatchExecutionContext as NativeBatchExecutionContext,
  LocalSubtitleJobBatchRuntime,
  LocalSubtitleJobTaskExecutionContext as NativeTaskExecutionContext,
} from "./native/job-manager";
import {
  isLocalSubtitleVerifiedBackendResolution,
  matchesLocalSubtitleBackendResolutionAccelerator,
  matchesLocalSubtitleBackendResolutionRuntime,
  type LocalSubtitleVerifiedBackendResolution,
} from "./native/backend-resolver";
import {
  matchesLocalSubtitleVerifiedAcceleratorPack,
  type LocalSubtitleVerifiedAcceleratorPack,
} from "./native/accelerator-manager";
import {
  isLocalSubtitleBrandedPcmWindow,
  type LocalSubtitleBrandedPcmWindow,
  type LocalSubtitleMediaNormalizer,
  type LocalSubtitleMediaStructuralWindow,
  type LocalSubtitleNormalizedPcm,
  type LocalSubtitleResolvedPcmWindow,
} from "./native/media-normalizer";
import {
  verifyLocalSubtitleRuntimeBundle,
  type LocalSubtitleResourceEnvironment,
  type LocalSubtitleVerifiedRuntimeArtifact,
  type LocalSubtitleVerifiedRuntimeBundle,
} from "./native/resource-path";
import {
  invalidLocalSubtitleServerConfiguration,
  resolveLocalSubtitleAudioProfile,
  type LocalSubtitleAudioProfile,
  type LocalSubtitleServerInferenceRequest,
} from "./native/server-contract";
import type {
  LocalSubtitleServerInferenceOperation,
  LocalSubtitleServerLease,
  LocalSubtitleServerRuntimePin,
  LocalSubtitleServerSupervisor,
  LocalSubtitleServerSupervisorInferenceResponse,
} from "./native/server-supervisor";
import {
  sameLocalSubtitleFileIdentity,
} from "./native/filesystem-object-identity";
import {
  LocalSubtitlePostProcessorError,
  assessLocalSubtitleRawWindow,
  createSubtitlePostProcessPolicy,
  decideLocalSubtitleWindowRetry,
  dropLocalSubtitleSeamDuplicates,
  planLocalSubtitleRootWindows,
  postProcessLocalSubtitleTranscript,
  retimeLocalSubtitleSegmentsFromAnchor,
  throwLocalSubtitleWindowDecisionFailure,
  type LocalSubtitleAnchorRetiming,
  type LocalSubtitlePostProcessingWindow,
  type LocalSubtitlePostProcessingWindowAttempt,
  type LocalSubtitleSeamDuplicate,
} from "./native/subtitle-post-processor";

const DEFAULT_CPU_THREADS = 4;
const MIN_CPU_THREADS = 1;
const MAX_CPU_THREADS = 8;

export const LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY = Object.freeze({
  maxRetainedRawSegments: LOCAL_SUBTITLE_LIMITS.maxTranscriptSegments,
  maxRetainedRawTextBytes:
    LOCAL_SUBTITLE_PRODUCTION_CONTRACT.transcript.maxServerResponseBytes,
  maxQualityRecoveryReplays: 1,
  qualityRecoveryTemperatureStep: 0.2,
  separatorRequestTimeoutMs: 30_000,
  maxConsecutiveUnchangedSeparatorWindows: 2,
});

interface LocalSubtitleRetainedRawBudget {
  readonly maxSegments: number;
  readonly maxTextBytes: number;
}

interface LocalSubtitleRetainedRawUsage {
  segments: number;
  textBytes: number;
}

type ProductionMedia = Partial<Pick<LocalSubtitleMediaNormalizer, "readTimingSamples">> & Pick<
  LocalSubtitleMediaNormalizer,
  | "normalizeTask"
  | "materializeWindow"
  | "resolveWindow"
  | "readPrefixSamples"
  | "readQuietCandidates"
  | "disposeWindow"
  | "disposeNormalized"
>;

type ProductionSupervisor = Pick<
  LocalSubtitleServerSupervisor,
  | "acquireBatchRuntimePin"
  | "acquirePinnedTaskLease"
  | "acquirePinnedSeparatorLease"
  | "beginInference"
  | "cancelRequest"
  | "release"
  | "releaseBatchRuntimePin"
>;

interface ProductionBatchRuntimeRecord {
  readonly runtime: LocalSubtitleJobBatchRuntime;
  readonly owner: TranscriptionBatchExecutionContext["owner"];
  readonly batchId: string;
  readonly config: TranscriptionBatchExecutionContext["config"];
  readonly managedModel: TranscriptionBatchExecutionContext["managedModel"];
  readonly asmrVad?: TranscriptionBatchExecutionContext["asmrVad"];
  readonly managedVad?: TranscriptionBatchExecutionContext["managedVad"];
  readonly admittedRuntimeGeneration: string;
  readonly backendResolution: LocalSubtitleVerifiedBackendResolution;
  readonly signal: AbortSignal;
  active: boolean;
  pin?: LocalSubtitleServerRuntimePin;
  pinOperation?: Promise<LocalSubtitleServerRuntimePin>;
  pinnedIdentity?: PinnedServerRuntimeIdentity;
}

interface PinnedServerRuntimeIdentity {
  readonly runtimeRoot: string;
  readonly runtimeGeneration: string;
  readonly targetPlatform: LocalSubtitleVerifiedRuntimeBundle["target"]["platform"];
  readonly targetArch: LocalSubtitleVerifiedRuntimeBundle["target"]["arch"];
  readonly serverArtifact: Readonly<{
    id: string;
    kind: LocalSubtitleVerifiedRuntimeArtifact["kind"];
    backend: LocalSubtitleVerifiedRuntimeArtifact["backend"];
    absolutePath: string;
    byteSize: number;
    sha256: string;
    version: string;
    signatureKind: LocalSubtitleVerifiedRuntimeArtifact["signatureKind"];
  }>;
  readonly managedModel: TranscriptionBatchExecutionContext["managedModel"];
  readonly managedVad?: TranscriptionBatchExecutionContext["managedVad"];
  readonly acceleratorPack?: LocalSubtitleVerifiedAcceleratorPack;
}

export type TranscriptionBatchExecutionContext = Omit<NativeBatchExecutionContext, "config"> & {
  readonly asmrVad?: NativeBatchExecutionContext["managedModel"];
  readonly config: Omit<NativeBatchExecutionContext["config"], "output" | "postAction">;
};
export type TranscriptionTaskExecutionContext = Omit<NativeTaskExecutionContext, "config"> & {
  readonly config: TranscriptionBatchExecutionContext["config"];
  readonly asmrVad?: TranscriptionBatchExecutionContext["asmrVad"];
  readonly updateAsmr?: (phase: JapaneseAsmrPhase, progress: number) => void;
  readonly stats?: AsmrPerformance;
  readonly onRecognitionStarted?: () => void;
  readonly preparation?: {
    inBackground(): boolean;
    takeTurn(stage: "media" | "recognition"): Promise<void>;
  };
};
export type TranscriptExecutionResult =
  | Readonly<{ status: "transcript_ready"; transcript: LocalSubtitleTranscript; durationMs?: number; cueSummary: LocalSubtitleCueSummary; asmrReview?: readonly JapaneseAsmrReviewRange[];
      seamDuplicates?: readonly LocalSubtitleSeamDuplicate[]; anchorRetiming?: readonly LocalSubtitleAnchorRetiming[] }>
  | Readonly<{ status: "no_content"; durationMs?: number; asmrReview?: readonly JapaneseAsmrReviewRange[] }>
  | Readonly<{ status: "failed"; error: LocalSubtitleError; durationMs?: number }>
  | Readonly<{ status: "cancelled"; durationMs?: number }>;

export interface TranscriptionExecutorOptions {
  /** Optional internal test override. Normal application tasks use their frozen snapshot. */
  readonly rootWindowStrategy?: "fixed_v1" | "acoustic_quiet_v1";
  readonly media: ProductionMedia;
  readonly supervisor: ProductionSupervisor;
  readonly runtimeEnvironment?: LocalSubtitleResourceEnvironment;
  readonly verifyServerRuntime?: () => Promise<LocalSubtitleVerifiedRuntimeBundle>;
  readonly resolveCudaAccelerator?: (
    signal?: AbortSignal,
  ) => Promise<LocalSubtitleVerifiedAcceleratorPack>;
  readonly validateWindowBrand?: (
    window: LocalSubtitleBrandedPcmWindow,
  ) => boolean;
  readonly rootPlanIdFactory?: () => string;
  readonly cpuThreads?: number;
  readonly openAsmrHost?: (modelPath: string, signal: AbortSignal, background?: boolean, observeMemory?: (bytes: number) => void) => Promise<JapaneseAsmrHost>;
  readonly observeCuda?: (signal: AbortSignal, stats: AsmrPerformance) => (() => Promise<void>) | undefined;
  readonly retainedRawBudget?: LocalSubtitleRetainedRawBudget;
}

export class TranscriptionExecutor {
  readonly #media: ProductionMedia;
  readonly #openAsmrHost: TranscriptionExecutorOptions["openAsmrHost"];
  readonly #observeCuda: TranscriptionExecutorOptions["observeCuda"];
  readonly #rootWindowStrategy: "fixed_v1" | "acoustic_quiet_v1" | undefined;
  readonly #supervisor: ProductionSupervisor;
  readonly #verifyServerRuntime: () => Promise<LocalSubtitleVerifiedRuntimeBundle>;
  readonly #resolveCudaAccelerator:
    | ((signal?: AbortSignal) => Promise<LocalSubtitleVerifiedAcceleratorPack>)
    | undefined;
  readonly #validateWindowBrand: (
    window: LocalSubtitleBrandedPcmWindow,
  ) => boolean;
  readonly #rootPlanIdFactory: () => string;
  readonly #cpuThreads: number;
  readonly #retainedRawBudget: LocalSubtitleRetainedRawBudget;
  readonly #batchRuntimes = new WeakMap<
    LocalSubtitleJobBatchRuntime,
    ProductionBatchRuntimeRecord
  >();
  #nextRequestGeneration = 1;

  constructor(options: TranscriptionExecutorOptions) {
    if (options.rootWindowStrategy !== undefined && options.rootWindowStrategy !== "fixed_v1" && options.rootWindowStrategy !== "acoustic_quiet_v1")
      throw new TypeError("The local subtitle window strategy is invalid.");
    if (options.rootWindowStrategy === "acoustic_quiet_v1" && !hasMethods(options.media, ["readQuietCandidates"]))
      throw new TypeError("The local subtitle pause scanner is unavailable.");
    if (
      !hasMethods(options?.media, [
        "normalizeTask",
        "materializeWindow",
        "resolveWindow",
        "disposeWindow",
        "disposeNormalized",
      ]) ||
      !hasMethods(options?.supervisor, [
        "acquireBatchRuntimePin",
        "acquirePinnedTaskLease",
        "acquirePinnedSeparatorLease",
        "beginInference",
        "cancelRequest",
        "release",
        "releaseBatchRuntimePin",
      ])
    ) {
      throw new TypeError("The local subtitle production executor options are invalid.");
    }
    if (!options.verifyServerRuntime && !options.runtimeEnvironment) {
      throw new TypeError("A local subtitle server runtime verifier is required.");
    }
    if (
      options.resolveCudaAccelerator !== undefined &&
      typeof options.resolveCudaAccelerator !== "function"
    ) {
      throw new TypeError("The local subtitle CUDA accelerator resolver is invalid.");
    }
    const cpuThreads = options.cpuThreads ?? DEFAULT_CPU_THREADS;
    if (
      !Number.isSafeInteger(cpuThreads) ||
      cpuThreads < MIN_CPU_THREADS ||
      cpuThreads > MAX_CPU_THREADS
    ) {
      throw new TypeError("The local subtitle CPU thread count is invalid.");
    }
    const retainedRawBudget = options.retainedRawBudget ?? {
      maxSegments:
        LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.maxRetainedRawSegments,
      maxTextBytes:
        LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.maxRetainedRawTextBytes,
    };
    if (
      !isPositiveSafeIntegerAtMost(
        retainedRawBudget.maxSegments,
        LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.maxRetainedRawSegments,
      ) ||
      !isPositiveSafeIntegerAtMost(
        retainedRawBudget.maxTextBytes,
        LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.maxRetainedRawTextBytes,
      )
    ) {
      throw new TypeError("The local subtitle retained raw response budget is invalid.");
    }
    this.#media = options.media;
    this.#openAsmrHost = options.openAsmrHost;
    this.#observeCuda = options.observeCuda;
    this.#rootWindowStrategy = options.rootWindowStrategy;
    this.#supervisor = options.supervisor;
    this.#verifyServerRuntime = options.verifyServerRuntime ?? (() =>
      verifyLocalSubtitleRuntimeBundle({
        environment: options.runtimeEnvironment!,
        scope: "server",
      }));
    this.#resolveCudaAccelerator = options.resolveCudaAccelerator;
    this.#validateWindowBrand =
      options.validateWindowBrand ?? isLocalSubtitleBrandedPcmWindow;
    this.#rootPlanIdFactory =
      options.rootPlanIdFactory ?? (() => `plan-${randomUUID()}`);
    this.#cpuThreads = cpuThreads;
    this.#retainedRawBudget = Object.freeze({ ...retainedRawBudget });
  }

  beginBatchSlice(
    context: TranscriptionBatchExecutionContext,
  ): LocalSubtitleJobBatchRuntime {
    if (
      !isSupportedBatchExecutionContext(
        context,
      )
    ) {
      throw createLocalSubtitleError(
        "invalid_ipc_request",
        "The local subtitle batch runtime context is invalid.",
        { stage: "preflight" },
      );
    }
    const runtime = Object.freeze({}) as LocalSubtitleJobBatchRuntime;
    this.#batchRuntimes.set(runtime, {
      runtime,
      owner: Object.freeze({ ...context.owner }),
      batchId: context.batchId,
      config: context.config,
      managedModel: context.managedModel, asmrVad: context.asmrVad,
      ...(context.managedVad === undefined
        ? {}
        : { managedVad: context.managedVad }),
      admittedRuntimeGeneration: context.admittedRuntimeGeneration,
      backendResolution: context.backendResolution,
      signal: context.signal,
      active: true,
    });
    return runtime;
  }

  endBatchSlice(runtime: LocalSubtitleJobBatchRuntime): void {
    const record = this.#batchRuntimes.get(runtime);
    if (!record?.active) return;
    record.active = false;
    if (record.pin) {
      this.#supervisor.releaseBatchRuntimePin(record.pin);
      record.pin = undefined;
    }
  }

  async execute(
    context: TranscriptionTaskExecutionContext,
  ): Promise<TranscriptExecutionResult> {
    const batchRuntime = this.#resolveBatchRuntime(context);
    if (
      !batchRuntime ||
      !isSupportedExecutionContext(
        context,
      )
    ) {
      return failedResult("invalid_ipc_request", "preflight");
    }

    let stage: LocalSubtitleOperationStage = "preparing_media";
    const stats = context.stats;
    let normalized: LocalSubtitleNormalizedPcm | undefined;
    let lease: LocalSubtitleServerLease | undefined;
    let transcript:
      | ReturnType<typeof postProcessLocalSubtitleTranscript>["transcript"]
      | undefined;
    let seamDuplicates: readonly LocalSubtitleSeamDuplicate[] = [];
    const anchorRetiming: LocalSubtitleAnchorRetiming[] = [];
    let pipelineError: unknown;
    let durationMs: number | undefined;
    let asmrResult: { segments: LocalSubtitleTranscript["segments"]; review: JapaneseAsmrReviewRange[] } | undefined;

    execution: try {
      throwIfCancelled(context.signal);
      const audioProfile = taskAudioProfile(context);
      const quietAudioMode = audioProfile?.quietAudioMode;
      stats?.enter("media");
      let preparation = context.preparation;
      const prepareMedia = () => this.#media.normalizeTask({
        owner: context.owner,
        fileToken: context.fileToken,
        taskId: context.taskId,
        taskGeneration: context.generation,
        ...(context.asmrVad ? { joinPendingCleanup: true } : {}),
        ...(stats ? {
          onStage: (stage: "copy" | "probe" | "decode" | "verifyPcm" | "cleanup") => stats.enter(stage),
          onTemporaryBytes: (bytes: number) => stats.mediaBytes(bytes),
        } : {}),
        ...(context.audioStreamId === undefined
          ? {}
          : { audioStreamId: context.audioStreamId }),
        signal: context.signal,
        onProgress: (percentage) => {
          const progress = boundedPercentage(percentage);
          context.update({
            status: "preparing_media",
            progress: {
              stage: "preparing_media",
              stageProgress: progress,
              overallProgress: Math.floor(progress * 0.2),
            },
          });
        },
      });
      const startedAhead = preparation?.inBackground();
      if (startedAhead) stats?.startOverlap();
      try { normalized = await prepareMedia(); }
      catch (error) {
        // These two admission checks precede FFmpeg. Its private session, if
        // any, has already been cleaned. Never replay an actual decode failure.
        const reason = publicErrorCode(error, "preparing_media");
        if (!preparation || !startedAhead || context.signal.aborted ||
            (reason !== "insufficient_disk" && reason !== "resource_busy")) throw error;
        stats?.mediaBytes(0);
        await preparation.takeTurn("media");
        preparation = undefined;
        throwIfCancelled(context.signal);
        stats?.enter("media");
        normalized = await prepareMedia();
      }
      durationMs = normalized.durationMs;
      throwIfCancelled(context.signal);

      const policy = createSubtitlePostProcessPolicy(context.config.inference);
      let standardPlan: ReturnType<typeof planLocalSubtitleRootWindows> | undefined;
      let asmrPlan: JapaneseAsmrTimingPlan | undefined;
      if (context.asmrVad) {
        stage = "transcribing";
        const openHost = this.#openAsmrHost, readSamples = this.#media.readTimingSamples?.bind(this.#media);
        if (!openHost || !readSamples) throw createLocalSubtitleError("media_runtime_launch_failed", "ASMR CPU runtime is unavailable.", { stage: "loading_model" });
        context.updateAsmr?.({ stage: "timing" }, 20);
        stats?.enter("timingLoad");
        const host = await openHost(context.asmrVad.absolutePath, context.signal, preparation?.inBackground(),
          bytes => stats?.observeWorker(bytes));
        try {
          stats?.enter("detect");
          asmrPlan = await scanJapaneseAsmrTiming({ totalFrames: normalized.totalFrames, signal: context.signal,
            read: createAsmrTimingReader((start, end) => readSamples(normalized!, start, end, context.signal)),
            onRecovery: () => stats?.enter("recovery"),
            infer: host.run, progress: fraction => context.updateAsmr?.({ stage: "timing" }, 20 + fraction * 35),
          });
        } finally {
          stats?.enter("cleanup");
          try { await host.close(); }
          catch (error) { throw cleanupFailure(error, context.signal.aborted); }
        }
        throwIfCancelled(context.signal);
        if (!asmrPlan.intervals.length) {
          // An empty file has no clips to extract. Drop its entire PCM before
          // waiting, but keep the input lease until we can settle it in order.
          if (preparation) {
            const cleanupError = await this.#cleanupPipeline(undefined, normalized);
            normalized = undefined;
            if (cleanupError !== undefined) throw cleanupFailure(cleanupError, context.signal.aborted);
            stats?.mediaBytes(0);
            throwIfCancelled(context.signal);
            await preparation.takeTurn("recognition");
          }
          asmrResult = { segments: [], review: [] };
          break execution;
        }
        // The VAD process is gone. Only this task retains its PCM and timing plan.
        if (preparation) {
          stage = "loading_model";
          await preparation.takeTurn("recognition");
          throwIfCancelled(context.signal);
        }
      } else {
        // Keep the unvalidated >24h and VAD-off routes on their existing policy.
        const windowStrategy = this.#rootWindowStrategy ?? context.config.inference.windowStrategy ?? "fixed_v1";
        const pauseCandidates = windowStrategy === "acoustic_quiet_v1" &&
          context.config.inference.vad.enabled && normalized.totalFrames > 30 * 16000 &&
          normalized.totalFrames <= 24 * 60 * 60 * 16000
          ? await this.#media.readQuietCandidates(normalized, context.signal) : undefined;
        throwIfCancelled(context.signal);
        standardPlan = planLocalSubtitleRootWindows({
          rootPlanId: this.#rootPlanIdFactory(),
          totalFrames: normalized.totalFrames,
          policy,
          ...(pauseCandidates === undefined ? {} : { pauseCandidates }),
        });
      }
      stage = "loading_model";
      stats?.enter("modelLoad");
      context.update({
        status: "loading_model",
        progress: {
          stage: "loading_model",
          stageProgress: 0,
          overallProgress: asmrPlan ? 55 : 20,
        },
        durationMs,
      });
      const runtime = await this.#verifyServerRuntime();
      throwIfCancelled(context.signal);
      if (
        runtime.runtimeGeneration !== normalized.runtimeGeneration ||
        runtime.runtimeGeneration !== context.admittedRuntimeGeneration ||
        !matchesLocalSubtitleBackendResolutionRuntime(
          context.backendResolution,
          runtime,
        )
      ) {
        throw createLocalSubtitleError(
          "media_runtime_invalid",
          "The bundled runtime changed after batch admission or media normalization.",
          { stage: "loading_model" },
        );
      }
      const serverArtifactId = context.backendResolution.serverArtifact.id;
      let acceleratorPack: LocalSubtitleVerifiedAcceleratorPack | undefined;
      if (context.backendResolution.resolvedBackend === "cuda") {
        if (!this.#resolveCudaAccelerator) {
          throw createLocalSubtitleError(
            "backend_unverified",
            "The CUDA accelerator cannot be reverified for execution.",
            { stage: "loading_model" },
          );
        }
        try {
          acceleratorPack = await this.#resolveCudaAccelerator(context.signal);
        } catch {
          if (context.signal.aborted) throw new ExecutionCancelled();
          throw createLocalSubtitleError(
            "backend_unverified",
            "The CUDA accelerator failed execution-time verification.",
            { stage: "loading_model" },
          );
        }
        throwIfCancelled(context.signal);
        if (
          !matchesLocalSubtitleBackendResolutionAccelerator(
            context.backendResolution,
            acceleratorPack,
          )
        ) {
          throw createLocalSubtitleError(
            "media_runtime_invalid",
            "The CUDA accelerator changed after batch admission.",
            { stage: "loading_model" },
          );
        }
      }
      const pin = await this.#ensureBatchRuntimePin(
        batchRuntime,
        runtime,
        serverArtifactId,
        acceleratorPack,
        context.signal,
      );
      lease = await this.#supervisor.acquirePinnedTaskLease(pin, context.signal, {
        // Native process reuse changed the same audio after unrelated VAD requests.
        // Reuse within a file; start each affected task without prior inference state.
        freshInferenceState: Boolean(asmrPlan) || runtime.target.platform === "win32" &&
          context.config.resolvedBackend === "cuda" && context.config.inference.vad.enabled,
      });
      throwIfCancelled(context.signal);
      context.update({
        status: "loading_model",
        progress: {
          stage: "loading_model",
          stageProgress: 100,
          overallProgress: asmrPlan ? 60 : 30,
        },
        durationMs,
      });

      stage = "transcribing";
      if (asmrPlan) {
        const stop = stats && context.config.resolvedBackend === "cuda" ? this.#observeCuda?.(context.signal, stats) : undefined;
        try { asmrResult = await this.#recognizeAsmr(context, normalized, lease, asmrPlan); }
        finally { await stop?.(); }
        if (asmrResult.segments.length) {
          transcript = Object.freeze({ schemaVersion: context.config.schemaVersion,
            source: { displayName: normalized.displayName, durationMs },
            model: { engine: context.config.model.engine, modelId: context.managedModel.id,
              modelHash: context.managedModel.sha256, backend: context.config.resolvedBackend },
            detectedLanguage: "ja", segments: asmrResult.segments,
          });
        }
        stage = "post_processing";
        context.update({ status: "post_processing", progress: { stage: "post_processing", stageProgress: 100, overallProgress: 96 }, durationMs });
        break execution;
      }

      const rootPlan = standardPlan;
      if (!rootPlan) throw new Error("Missing standard transcription window plan.");

      const attempts: LocalSubtitlePostProcessingWindowAttempt[] = [];
      const requestsPerRoot = new Map<string, number>();
      const acceptedPrimaryCounts = new Map<string, number>();
      // The audio each accepted window was recognized from, for its timing anchor.
      const acceptedAudio = new Map<string, Readonly<{ conditionQuietAudio: boolean; sha256: string }>>();
      const consumedBrands = new WeakSet<object>();
      const consumedResponses = new Set<string>();
      const retainedRawUsage: LocalSubtitleRetainedRawUsage = {
        segments: 0,
        textBytes: 0,
      };
      let nextWindowAttempt = 1;
      let completedRootWindows = 0;
      // A preset task recognizes every window twice: with its fields, then as a timing anchor.
      const totalWindows = rootPlan.windows.length * (audioProfile ? 2 : 1);
      context.update({
        status: "transcribing",
        progress: {
          stage: "transcribing",
          stageProgress: 0,
          overallProgress: 30,
          completedWindows: 0,
          totalWindows,
        },
        durationMs,
      });

      const executeWindowAttempt = async (
        window: LocalSubtitlePostProcessingWindow,
        qualityRecoveryAttempt: number,
        conditionQuietAudio = context.config.inference.vad.enabled,
        separatorCandidate = false,
        budgetRootWindowKey = window.rootWindowKey,
        // A timing anchor resends an accepted window's exact audio with the standard
        // fields; it spends no request budget of the window.
        anchorAudioSha256?: string,
      ) => {
        throwIfCancelled(context.signal);
        let brand: LocalSubtitleBrandedPcmWindow | undefined;
        let operationError: unknown;
        let outcome:
          | Readonly<{
              attempt: LocalSubtitlePostProcessingWindowAttempt;
              assessment: ReturnType<typeof assessLocalSubtitleRawWindow>;
              decision: ReturnType<typeof decideLocalSubtitleWindowRetry>;
              quietAudioConditioned: boolean;
              audio: Readonly<{ conditionQuietAudio: boolean; sha256: string }>;
            }>
          | undefined;
        try {
          brand = await this.#media.materializeWindow({
            normalized: normalized!,
            descriptor: window,
            signal: context.signal,
            conditionQuietAudio,
            // The profile picks how a conditioned window is boosted; fallbacks stay unconditioned.
            ...(conditionQuietAudio && quietAudioMode ? { quietAudioMode } : {}),
          });
          assertWindowBrand(
            brand,
            window,
            context,
            normalized!.normalizationId,
            consumedBrands,
            this.#validateWindowBrand,
          );
          const before = await this.#media.resolveWindow(brand, {
            taskId: context.taskId,
            taskGeneration: context.generation,
            descriptor: window,
          });
          assertResolvedWindowMatchesBrand(brand, before);
          if (anchorAudioSha256 !== undefined && before.sha256 !== anchorAudioSha256) throw new TimingAnchorUnavailable();

          const windowAttempt = nextWindowAttempt;
          nextWindowAttempt = incrementSafeCounter(
            nextWindowAttempt,
            "windowAttempt",
          );
          const requestGeneration = this.#claimRequestGeneration();
          if (anchorAudioSha256 === undefined) {
            requestsPerRoot.set(budgetRootWindowKey, (requestsPerRoot.get(budgetRootWindowKey) ?? 0) + 1);
          }
          const request = createInferenceRequest(context, before, requestGeneration,
            qualityRecoveryAttempt, separatorCandidate, anchorAudioSha256 !== undefined);
          let inference: LocalSubtitleServerSupervisorInferenceResponse;
          const deadline = separatorCandidate ? new AbortController() : undefined;
          const cancelDeadline = () => deadline?.abort();
          const timeout = deadline ? setTimeout(cancelDeadline,
            LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.separatorRequestTimeoutMs) : undefined;
          if (context.signal.aborted) cancelDeadline();
          else if (deadline) context.signal.addEventListener("abort", cancelDeadline, { once: true });
          try {
            const signal = deadline?.signal ?? context.signal;
            inference = await this.#runInference(lease!, { ...request, signal }, signal);
            if (deadline?.signal.aborted) throw new SeparatorCandidateUnavailable();
          } catch (error) {
            if (separatorCandidate && !context.signal.aborted &&
                !isCleanupFailureCode(publicErrorCode(error, "transcribing"))) {
              throw new SeparatorCandidateUnavailable();
            }
            throw error;
          } finally {
            if (timeout !== undefined) clearTimeout(timeout);
            context.signal.removeEventListener("abort", cancelDeadline);
          }
          throwIfCancelled(context.signal);
          const after = await this.#media.resolveWindow(brand, {
            taskId: context.taskId,
            taskGeneration: context.generation,
            descriptor: window,
          });
          assertSameResolvedWindow(before, after);
          const attempt = bindAttempt({
            window,
            windowAttempt,
            requestGeneration,
            inference,
            consumedResponses,
          });
          const attemptPolicy = separatorCandidate ? Object.freeze({ ...policy, vadEnabled: false }) : policy;
          // Quality assessment remains segment-only; DTW points never become primary ASR evidence.
          const qualityAttempt = separatorCandidate && attempt.response.result.wordTimelineStatus === "dtw_token_points"
            ? { ...attempt, response: { ...attempt.response, result: { ...attempt.response.result,
              wordTimelineStatus: "not_requested" as const,
              segments: attempt.response.result.segments.map(({ dtwTokens: _points, ...segment }) => segment),
            } } } : attempt;
          const assessment = assessLocalSubtitleRawWindow({
            window,
            result: qualityAttempt.response.result,
            policy: attemptPolicy,
          });
          const decision = decideLocalSubtitleWindowRetry({
            attempt: qualityAttempt,
            assessment,
            policy: attemptPolicy,
          });
          outcome = Object.freeze({ attempt, assessment, decision,
            quietAudioConditioned: before.quietAudioGainDb !== undefined,
            audio: Object.freeze({ conditionQuietAudio, sha256: before.sha256 }) });
        } catch (error) {
          operationError = error;
        } finally {
          if (brand) {
            try {
              await this.#media.disposeWindow(brand);
            } catch (error) {
              operationError = cleanupFailure(error, context.signal.aborted);
            }
          }
        }
        if (operationError !== undefined) throw operationError;
        if (!outcome) {
          throw createLocalSubtitleError(
            "runtime_protocol_mismatch",
            "The local inference attempt produced no quality assessment.",
            { stage: "transcribing" },
          );
        }
        return outcome;
      };

      const retainAttempt = (
        attempt: LocalSubtitlePostProcessingWindowAttempt,
      ): void => {
        reserveRetainedRawResponse(
          attempt.response,
          retainedRawUsage,
          this.#retainedRawBudget,
        );
        attempts.push(attempt);
      };

      const dispatchWindow = async (
        window: LocalSubtitlePostProcessingWindow,
      ): Promise<void> => {
        let qualityRecoveryAttempts = 0;
        while (true) {
          let outcome = await executeWindowAttempt(window, qualityRecoveryAttempts);
          let unconditionedFallback = false;
          if (outcome.quietAudioConditioned && shouldRetryUnconditionedAudio(outcome.assessment)) {
            // Retry the original audio once, without recursively conditioning it.
            // Discard this candidate rather than letting display shaping hide it.
            outcome = await executeWindowAttempt(window, qualityRecoveryAttempts, false);
            unconditionedFallback = true;
          }
          const { attempt, assessment, decision } = outcome;
          if (decision.action === "accept") {
            retainAttempt(attempt);
            acceptedAudio.set(window.windowKey, outcome.audio);
            const count = requestsPerRoot.get(window.rootWindowKey);
            if (!window.retryDepth && !qualityRecoveryAttempts &&
                count === (unconditionedFallback ? 2 : 1)) acceptedPrimaryCounts.set(window.rootWindowKey, count);
            return;
          }
          if (decision.action === "split") {
            retainAttempt(attempt);
            for (const child of decision.children) {
              await dispatchWindow(child);
            }
            return;
          }
          if (
            decision.reason !== "contract_invalid" &&
            qualityRecoveryAttempts <
              LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.maxQualityRecoveryReplays
          ) {
            qualityRecoveryAttempts += 1;
            continue;
          }
          throwLocalSubtitleWindowDecisionFailure(decision, assessment, {
            qualityRecoveryAttempts,
            maxQualityRecoveryAttempts:
              LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.maxQualityRecoveryReplays,
          });
        }
      };

      for (const rootWindow of rootPlan.windows) {
        await dispatchWindow(rootWindow);
        completedRootWindows += 1;
        const stageProgress = Math.floor(
          (completedRootWindows / totalWindows) * 100,
        );
        context.update({
          status: "transcribing",
          progress: {
            stage: "transcribing",
            stageProgress,
            overallProgress: 30 + Math.floor(stageProgress * 0.5),
            completedWindows: completedRootWindows,
            totalWindows,
          },
          durationMs,
        });
      }

      // Every preset window was recognized above in the established request order,
      // so its text is unchanged. Each accepted window is then recognized again from
      // the same audio with the standard fields, and the segments of a window the
      // preset heard early take times from that anchor before post-processing. An
      // anchor that fails, hears nothing or does not align leaves the window's times,
      // as does a window not heard early; only cancellation and cleanup fail.
      if (audioProfile) {
        const accepted = attempts.flatMap((attempt, index) =>
          acceptedAudio.has(attempt.window.windowKey) ? [index] : []);
        for (const [order, index] of accepted.entries()) {
          throwIfCancelled(context.signal);
          const primary = attempts[index]!;
          const audio = acceptedAudio.get(primary.window.windowKey)!;
          let anchor: typeof primary.response.result.segments | undefined;
          let status: LocalSubtitleAnchorRetiming["status"] = "skipped";
          if (primary.response.result.segments.some(segment => segment.text.trim())) {
            try {
              const candidate = await executeWindowAttempt(primary.window, 0, audio.conditionQuietAudio, false,
                primary.window.rootWindowKey, audio.sha256);
              if (candidate.decision.action === "accept") anchor = candidate.attempt.response.result.segments;
              else status = "failed";
            } catch (error) {
              if (context.signal.aborted || isCleanupFailureCode(publicErrorCode(error, "transcribing"))) throw error;
              status = "failed";
            }
          }
          const retimed = anchor && retimeLocalSubtitleSegmentsFromAnchor(primary.response.result.segments, anchor,
            primary.window.endMs - primary.window.startMs);
          if (retimed) status = retimed.status;
          if (retimed?.status === "retimed") {
            const candidate = deepFreeze({ ...primary, response: { ...primary.response,
              result: { ...primary.response.result, segments: retimed.segments } } });
            // Post-processing assesses every window again; one the new times would
            // make it refuse, such as a stretched repeat, keeps its times.
            const assessment = assessLocalSubtitleRawWindow({ window: candidate.window, result: candidate.response.result, policy });
            if (decideLocalSubtitleWindowRetry({ attempt: candidate, assessment, policy }).action === "accept") {
              attempts[index] = candidate;
            } else status = "rejected";
          }
          anchorRetiming.push(Object.freeze({ windowIndex: order, startMs: primary.window.startMs, endMs: primary.window.endMs,
            anchorSegments: anchor?.length ?? 0, anchoredEdges: retimed?.anchoredEdges ?? 0,
            totalEdges: primary.response.result.segments.length * 2, medianShiftMs: retimed?.medianShiftMs ?? 0,
            maxShiftMs: retimed?.maxShiftMs ?? 0, status }));
          const completedWindows = rootPlan.windows.length +
            Math.floor(((order + 1) / accepted.length) * rootPlan.windows.length);
          const stageProgress = Math.floor((completedWindows / totalWindows) * 100);
          context.update({
            status: "transcribing",
            progress: {
              stage: "transcribing",
              stageProgress,
              overallProgress: 30 + Math.floor(stageProgress * 0.5),
              completedWindows,
              totalWindows,
            },
            durationMs,
          });
        }
      }

      stage = "post_processing";
      context.update({
        status: "post_processing",
        progress: {
          stage: "post_processing",
          stageProgress: 0,
          overallProgress: 80,
        },
        durationMs,
      });
      const processed = postProcessLocalSubtitleTranscript({
        source: {
          displayName: normalized.displayName,
          durationMs: normalized.durationMs,
          totalFrames: normalized.totalFrames,
          sampleRateHz: normalized.sampleRateHz,
        },
        model: {
          engine: context.config.model.engine,
          modelId: context.config.model.modelId,
          modelHash: context.config.model.modelHash,
          backend: context.config.resolvedBackend,
        },
        taskMode: context.config.taskMode,
        policy,
        rootPlan,
        attempts,
      });
      transcript = processed.transcript;
      // One optional pass retains primary words; qualified DTW points may divide a parent cue.
      // Non-Windows/backends remain on the previously verified production path.
      if (runtime.target.platform === "win32" && context.config.resolvedBackend === "cuda" &&
          context.config.taskMode === "transcribe" && context.config.inference.vad.enabled) {
        const segments = [...transcript.segments];
        const replacements = new Map<number, readonly typeof segments[number][]>();
        const appliedMultiRoots = new Set<string>();
        const appliedContainedRoots = new Set<string>();
        // References to budgeted observations from accepted repairs only. This
        // final display consumer makes no requests and retains no extra raw data.
        const displayViews: PrefixOverlapView[] = [];
        let firstOnsetView: ShortOnsetView | undefined;
        let extraCueBudget = LOCAL_SUBTITLE_LIMITS.maxTranscriptSegments - segments.length;
        const needsRefinement = context.config.model.modelId === "large-v3"
          ? needsLocalSubtitleDtwRefinement : needsLocalSubtitleSeparators;
        const seamReviews = context.config.model.modelId === "large-v3" ? rootPlan.windows.slice(1).flatMap((rightWindow, index) => {
          const leftWindow = rootPlan.windows[index]!;
          if (requestsPerRoot.get(leftWindow.rootWindowKey) !== 1 || requestsPerRoot.get(rightWindow.rootWindowKey) !== 1) return [];
          const left = attempts.find(a => a.window.windowKey === leftWindow.windowKey);
          const right = attempts.find(a => a.window.windowKey === rightWindow.windowKey);
          if (!left || !right || ![left, right].every(a => ["ja", "japanese"].includes(a.response.result.language.toLowerCase()))) return [];
          const review = planLocalSubtitleOverlapReview({ leftWindow, rightWindow, leftRaw: left.response.result.segments,
            rightRaw: right.response.result.segments, cues: segments });
          return review ? [review] : [];
        }).slice(0, 2) : [];
        const reservedSeamRoots = new Set(seamReviews.map(review => review.budgetRootWindowKey));
        const seamCueIndices = new Set(seamReviews.flatMap(review => [review.leftIndex, review.rightIndex]));
        const eligible = rootPlan.windows.flatMap(window => {
          if (requestsPerRoot.get(window.rootWindowKey) !== 1 || reservedSeamRoots.has(window.rootWindowKey)) return [];
          const primary = attempts.find(attempt => attempt.window.windowKey === window.windowKey);
          if (!primary || !["ja", "japanese"].includes(primary.response.result.language.toLowerCase())) return [];
          const cueIndices = segments.flatMap((cue, index) => !seamCueIndices.has(index) && needsRefinement(cue) &&
            cue.startMs >= window.startMs && cue.endMs <= window.endMs &&
            primary.response.result.segments.some(raw => raw.text === cue.text &&
              raw.startMs + window.startMs === cue.startMs && raw.endMs + window.startMs === cue.endMs) ? [index] : []);
          // Reuse this response for punctuated siblings; do not spend an extra
          // request solely on the expanded eligibility without a measured benefit.
          return cueIndices.some(index => needsLocalSubtitleSeparators(segments[index]!))
            ? [{ window, primary, cueIndices }] : [];
        });
        if (eligible.length || seamReviews.length) {
          await this.#supervisor.release(lease!);
          lease = undefined;
          try {
            lease = await this.#supervisor.acquirePinnedSeparatorLease(pin, context.signal);
          } catch (error) {
            if (context.signal.aborted || isCleanupFailureCode(publicErrorCode(error, "loading_model"))) throw error;
            // Optional model startup failure leaves all accepted primary cues available.
          }
          if (lease) {
            let unchanged = 0;
            for (let index = 0; index < eligible.length; index++) {
              throwIfCancelled(context.signal);
              const { window, primary, cueIndices } = eligible[index]!;
              let candidate: Awaited<ReturnType<typeof executeWindowAttempt>>;
              try {
                candidate = await executeWindowAttempt(window, 0, false, true);
              } catch (error) {
                if (error instanceof SeparatorCandidateUnavailable) break;
                throw error;
              }
              if (candidate.decision.action !== "accept") break;
              try {
                reserveRetainedRawResponse(candidate.attempt.response, retainedRawUsage, this.#retainedRawBudget);
              } catch {
                break;
              }
              let changed = false;
              if (index === 0 && window.startMs === 0 && window.endMs === 30000 &&
                  candidate.attempt.response.result.wordTimelineStatus === "dtw_token_points" &&
                  ["ja", "japanese"].includes(candidate.attempt.response.result.language.toLowerCase())) {
                firstOnsetView = { id: `${window.windowKey}.short-reference`, sourceIdentity: normalized.normalizationId,
                  originMs: 0, durationMs: 30000, segments: candidate.attempt.response.result.segments };
              }
              for (const cueIndex of cueIndices) {
                const cue = segments[cueIndex]!;
                const enhancement = { cue,
                  primary: primary.response.result.segments,
                  candidate: candidate.attempt.response.result.segments,
                  windowStartMs: window.startMs, windowDurationMs: window.endMs - window.startMs, targets: policy };
                let restored = candidate.attempt.response.result.wordTimelineStatus === "dtw_token_points"
                  ? refineLocalSubtitleCueWithDtw(enhancement) : [restoreLocalSubtitleCueSeparators(enhancement)];
                if (restored.length - 1 > extraCueBudget) restored = [restoreLocalSubtitleCueSeparators(enhancement)];
                extraCueBudget -= restored.length - 1;
                changed ||= restored.length !== 1 || restored[0] !== cue;
                replacements.set(cueIndex, restored);
              }
              unchanged = changed ? 0 : unchanged + 1;
              context.update({ status: "post_processing", progress: {
                stage: "post_processing", stageProgress: Math.floor((index + 1) / eligible.length * 100),
                overallProgress: 80 + Math.floor((index + 1) / eligible.length * 10),
              }, durationMs });
              if (unchanged >= LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.maxConsecutiveUnchangedSeparatorWindows) break;
            }
            // Keep the established separator request order; native decoding is stateful.
            for (const review of seamReviews) {
              throwIfCancelled(context.signal);
              // One bounded witness uses the right root's shared optional request.
              if (requestsPerRoot.get(review.budgetRootWindowKey) !== 1) continue;
              await this.#supervisor.release(lease!);
              lease = undefined;
              try {
                lease = await this.#supervisor.acquirePinnedSeparatorLease(pin, context.signal, { freshInferenceState: true });
              } catch (error) {
                if (context.signal.aborted || isCleanupFailureCode(publicErrorCode(error, "loading_model"))) throw error;
                break;
              }
              try {
                const candidate = await executeWindowAttempt(review.window, 0, false, true, review.budgetRootWindowKey);
                if (candidate.decision.action !== "accept" || candidate.attempt.response.result.wordTimelineStatus !== "dtw_token_points") continue;
                try { reserveRetainedRawResponse(candidate.attempt.response, retainedRawUsage, this.#retainedRawBudget); }
                catch { break; }
                const decision = resolveLocalSubtitleOverlap(review, candidate.attempt.response.result.segments);
                if (decision) {
                  replacements.set(review.leftIndex, [decision.replacement]);
                  replacements.set(review.rightIndex, []);
                  extraCueBudget++;
                }
              } catch (error) {
                if (error instanceof SeparatorCandidateUnavailable) break;
                throw error;
              }
            }
            transcript = Object.freeze({ ...transcript, segments: Object.freeze(segments.flatMap((cue, index) => replacements.get(index) ?? [cue])) });
          }
        }
        // A new seam is considered only after every established optional request.
        if (context.config.model.modelId === "large-v3") {
          const review = rootPlan.windows.slice(1).flatMap((rightWindow, index) => {
            const leftWindow = rootPlan.windows[index]!;
            if (!hasPrefixOverlapBudget([leftWindow.rootWindowKey, rightWindow.rootWindowKey],
              rootPlan.windows.length, acceptedPrimaryCounts, requestsPerRoot)) return [];
            const left = attempts.find(a => a.window.windowKey === leftWindow.windowKey);
            const right = attempts.find(a => a.window.windowKey === rightWindow.windowKey);
            if (!left || !right || ![left, right].every(a => ["ja", "japanese"].includes(a.response.result.language.toLowerCase()))) return [];
            const proposal = planPrefixOverlapReview({ sourceIdentity: normalized!.normalizationId, durationMs: normalized!.durationMs,
              leftWindow, rightWindow, leftRaw: left.response.result.segments, rightRaw: right.response.result.segments, cues: segments });
            return proposal && !replacements.has(proposal.leftIndex) && !replacements.has(proposal.rightIndex) ? [proposal] : [];
          })[0];
          if (review) {
            const views: PrefixOverlapView[] = [];
            for (const [index, window] of review.windows.entries()) {
              throwIfCancelled(context.signal);
              if (lease) await this.#supervisor.release(lease);
              lease = undefined;
              try {
                lease = await this.#supervisor.acquirePinnedSeparatorLease(pin, context.signal, { freshInferenceState: true });
              } catch (error) {
                if (context.signal.aborted || isCleanupFailureCode(publicErrorCode(error, "loading_model"))) throw error;
                break;
              }
              try {
                const candidate = await executeWindowAttempt(window, 0, false, true, review.budgetRoots[index]);
                if (candidate.decision.action !== "accept" || candidate.attempt.response.result.wordTimelineStatus !== "dtw_token_points" ||
                    !["ja", "japanese"].includes(candidate.attempt.response.result.language.toLowerCase())) break;
                try { reserveRetainedRawResponse(candidate.attempt.response, retainedRawUsage, this.#retainedRawBudget); }
                catch { break; }
                views.push({ id: window.windowKey, sourceIdentity: normalized!.normalizationId, mode: "uncompressed_non_vad",
                  windowStartMs: window.startMs, windowEndMs: window.endMs, segments: candidate.attempt.response.result.segments });
              } catch (error) {
                if (error instanceof SeparatorCandidateUnavailable) break;
                throw error;
              }
            }
            const decision = inspectPrefixOverlapTiming(review.source, views);
            if (decision.status === "supported") {
              displayViews.push(...views);
              replacements.set(review.rightIndex, [Object.freeze(decision.replacement)]);
            }
            transcript = Object.freeze({ ...transcript, segments: Object.freeze(segments.flatMap((cue, index) => replacements.get(index) ?? [cue])) });
          }
        }
        // Keep prefix repairs first; admit at most one additional complete multi-parent group.
        if (context.config.model.modelId === "large-v3") {
          const review = rootPlan.windows.slice(1).flatMap((rightWindow, index) => {
            const leftWindow = rootPlan.windows[index]!;
            if (!hasMultiOverlapBudget([leftWindow.rootWindowKey, rightWindow.rootWindowKey],
              rootPlan.windows.length, acceptedPrimaryCounts, requestsPerRoot)) return [];
            const left = attempts.find(a => a.window.windowKey === leftWindow.windowKey);
            const right = attempts.find(a => a.window.windowKey === rightWindow.windowKey);
            if (!left || !right || ![left, right].every(a => ["ja", "japanese"].includes(a.response.result.language.toLowerCase()))) return [];
            const proposal = planMultiOverlapReview({ sourceIdentity: normalized!.normalizationId, durationMs: normalized!.durationMs,
              leftWindow, rightWindow, leftRaw: left.response.result.segments, rightRaw: right.response.result.segments, cues: segments });
            return proposal && proposal.indices.every(i => !replacements.has(i)) ? [proposal] : [];
          })[0];
          if (review) {
            const views: PrefixOverlapView[] = [];
            for (const [index, window] of review.windows.entries()) {
              throwIfCancelled(context.signal);
              if (lease) await this.#supervisor.release(lease);
              lease = undefined;
              try {
                lease = await this.#supervisor.acquirePinnedSeparatorLease(pin, context.signal, { freshInferenceState: true });
              } catch (error) {
                if (context.signal.aborted || isCleanupFailureCode(publicErrorCode(error, "loading_model"))) throw error;
                break;
              }
              try {
                const candidate = await executeWindowAttempt(window, 0, false, true, review.budgetRoots[index]);
                if (candidate.decision.action !== "accept" || candidate.attempt.response.result.wordTimelineStatus !== "dtw_token_points" ||
                    !["ja", "japanese"].includes(candidate.attempt.response.result.language.toLowerCase())) break;
                try { reserveRetainedRawResponse(candidate.attempt.response, retainedRawUsage, this.#retainedRawBudget); }
                catch { break; }
                views.push({ id: window.windowKey, sourceIdentity: normalized!.normalizationId, mode: "uncompressed_non_vad",
                  windowStartMs: window.startMs, windowEndMs: window.endMs, segments: candidate.attempt.response.result.segments });
              } catch (error) {
                if (error instanceof SeparatorCandidateUnavailable) break;
                throw error;
              }
            }
            const decision = inspectMultiOverlapTiming(review.source, views);
            if (decision.status === "supported") {
              displayViews.push(...views);
              review.budgetRoots.forEach(root => appliedMultiRoots.add(root));
              replacements.set(review.indices[0], [Object.freeze(decision.replacements[0])]);
              replacements.set(review.indices[1], []);
              replacements.set(review.indices[2], [Object.freeze(decision.replacements[1])]);
            }
            transcript = Object.freeze({ ...transcript, segments: Object.freeze(segments.flatMap((cue, index) => replacements.get(index) ?? [cue])) });
          }
        }
        // Preserve established repairs before considering one window-edge contained group.
        if (context.config.model.modelId === "large-v3") {
          const review = rootPlan.windows.slice(1).flatMap((rightWindow, index) => {
            const leftWindow = rootPlan.windows[index]!;
            if (!hasContainedOverlapBudget([leftWindow.rootWindowKey, rightWindow.rootWindowKey],
              rootPlan.windows.length, acceptedPrimaryCounts, requestsPerRoot, appliedMultiRoots)) return [];
            const left = attempts.find(a => a.window.windowKey === leftWindow.windowKey);
            const right = attempts.find(a => a.window.windowKey === rightWindow.windowKey);
            if (!left || !right || ![left, right].every(a => ["ja", "japanese"].includes(a.response.result.language.toLowerCase()))) return [];
            const proposal = planContainedOverlapReview({ sourceIdentity: normalized!.normalizationId, durationMs: normalized!.durationMs,
              leftWindow, rightWindow, leftRaw: left.response.result.segments, rightRaw: right.response.result.segments, cues: segments });
            return proposal && proposal.indices.every(i => !replacements.has(i)) ? [proposal] : [];
          })[0];
          if (review) {
            const views: PrefixOverlapView[] = [];
            for (const [index, window] of review.windows.entries()) {
              throwIfCancelled(context.signal);
              if (lease) await this.#supervisor.release(lease);
              lease = undefined;
              try {
                lease = await this.#supervisor.acquirePinnedSeparatorLease(pin, context.signal, { freshInferenceState: true });
              } catch (error) {
                if (context.signal.aborted || isCleanupFailureCode(publicErrorCode(error, "loading_model"))) throw error;
                break;
              }
              try {
                const candidate = await executeWindowAttempt(window, 0, false, true, review.budgetRoots[index]);
                if (candidate.decision.action !== "accept" || candidate.attempt.response.result.wordTimelineStatus !== "dtw_token_points" ||
                    !["ja", "japanese"].includes(candidate.attempt.response.result.language.toLowerCase())) break;
                try { reserveRetainedRawResponse(candidate.attempt.response, retainedRawUsage, this.#retainedRawBudget); }
                catch { break; }
                views.push({ id: window.windowKey, sourceIdentity: normalized!.normalizationId, mode: "uncompressed_non_vad",
                  windowStartMs: window.startMs, windowEndMs: window.endMs, segments: candidate.attempt.response.result.segments });
              } catch (error) {
                if (error instanceof SeparatorCandidateUnavailable) break;
                throw error;
              }
            }
            const decision = inspectContainedOverlapTiming(review.source, views);
            if (decision.status === "supported") {
              displayViews.push(...views);
              review.budgetRoots.forEach(root => appliedContainedRoots.add(root));
              replacements.set(review.indices[0], [Object.freeze(decision.replacements[0])]);
              replacements.set(review.indices[1], [Object.freeze(decision.replacements[1])]);
              replacements.set(review.indices[2], [Object.freeze(decision.replacements[2])]);
            }
            transcript = Object.freeze({ ...transcript, segments: Object.freeze(segments.flatMap((cue, index) => replacements.get(index) ?? [cue])) });
          }
        }
        // Preserve established repairs before considering one terminal-variant sentence group.
        if (context.config.model.modelId === "large-v3") {
          const review = rootPlan.windows.slice(1).flatMap((rightWindow, index) => {
            const leftWindow = rootPlan.windows[index]!;
            if (!hasVariantOverlapBudget([leftWindow.rootWindowKey, rightWindow.rootWindowKey],
              rootPlan.windows.length, acceptedPrimaryCounts, requestsPerRoot, new Set([...appliedMultiRoots, ...appliedContainedRoots]))) return [];
            const left = attempts.find(a => a.window.windowKey === leftWindow.windowKey);
            const right = attempts.find(a => a.window.windowKey === rightWindow.windowKey);
            if (!left || !right || ![left, right].every(a => ["ja", "japanese"].includes(a.response.result.language.toLowerCase()))) return [];
            const proposal = planVariantOverlapReview({ sourceIdentity: normalized!.normalizationId, durationMs: normalized!.durationMs,
              leftWindow, rightWindow, leftRaw: left.response.result.segments, rightRaw: right.response.result.segments, cues: segments });
            return proposal && proposal.indices.every(i => !replacements.has(i)) ? [proposal] : [];
          })[0];
          if (review) {
            const views: PrefixOverlapView[] = [];
            for (const [index, window] of review.windows.entries()) {
              throwIfCancelled(context.signal);
              if (lease) await this.#supervisor.release(lease);
              lease = undefined;
              try {
                lease = await this.#supervisor.acquirePinnedSeparatorLease(pin, context.signal, { freshInferenceState: true });
              } catch (error) {
                if (context.signal.aborted || isCleanupFailureCode(publicErrorCode(error, "loading_model"))) throw error;
                break;
              }
              try {
                const candidate = await executeWindowAttempt(window, 0, false, true, review.budgetRoots[index]);
                if (candidate.decision.action !== "accept" || candidate.attempt.response.result.wordTimelineStatus !== "dtw_token_points" ||
                    !["ja", "japanese"].includes(candidate.attempt.response.result.language.toLowerCase())) break;
                try { reserveRetainedRawResponse(candidate.attempt.response, retainedRawUsage, this.#retainedRawBudget); }
                catch { break; }
                views.push({ id: window.windowKey, sourceIdentity: normalized!.normalizationId, mode: "uncompressed_non_vad",
                  windowStartMs: window.startMs, windowEndMs: window.endMs, segments: candidate.attempt.response.result.segments });
              } catch (error) {
                if (error instanceof SeparatorCandidateUnavailable) break;
                throw error;
              }
            }
            const decision = inspectVariantOverlapTiming(review.source, views);
            if (decision.status === "supported") {
              displayViews.push(...views);
              replacements.set(review.indices[0], [Object.freeze(decision.replacements[0])]);
              replacements.set(review.indices[1], [Object.freeze(decision.replacements[1])]);
              review.indices.slice(2).forEach(i => replacements.set(i, []));
            }
            transcript = Object.freeze({ ...transcript, segments: Object.freeze(segments.flatMap((cue, index) => replacements.get(index) ?? [cue])) });
          }
        }
        // Pause plans only. Preserve established repairs and reject lexical
        // differences before spending a bounded pair of fresh observations.
        if (rootPlan.schemaVersion === 2 && context.config.model.modelId === "large-v3") {
          const review = rootPlan.windows.slice(1).flatMap((rightWindow, index) => {
            const leftWindow = rootPlan.windows[index]!;
            if (!hasVariantOverlapBudget([leftWindow.rootWindowKey, rightWindow.rootWindowKey],
              rootPlan.windows.length, acceptedPrimaryCounts, requestsPerRoot, new Set())) return [];
            const left = attempts.find(a => a.window.windowKey === leftWindow.windowKey);
            const right = attempts.find(a => a.window.windowKey === rightWindow.windowKey);
            if (!left || !right || ![left, right].every(a => ["ja", "japanese"].includes(a.response.result.language.toLowerCase()))) return [];
            const proposal = planOverlapGroupReview({sourceIdentity: normalized!.normalizationId, durationMs: normalized!.durationMs,
              leftWindow, rightWindow, leftRaw: left.response.result.segments, rightRaw: right.response.result.segments, cues: segments});
            return proposal && proposal.indices.every(i => !replacements.has(i)) && overlapGroupSourceOptions(proposal, segments).length ? [proposal] : [];
          })[0];
          if (review) {
            const views: PrefixOverlapView[] = [];
            for (const [index, window] of review.windows.entries()) {
              throwIfCancelled(context.signal);
              if (lease) await this.#supervisor.release(lease);
              lease = undefined;
              try {
                lease = await this.#supervisor.acquirePinnedSeparatorLease(pin, context.signal, {freshInferenceState: true});
              } catch (error) {
                if (context.signal.aborted || isCleanupFailureCode(publicErrorCode(error, "loading_model"))) throw error;
                break;
              }
              try {
                const candidate = await executeWindowAttempt(window, 0, false, true, review.budgetRoots[index]);
                if (candidate.decision.action !== "accept" || candidate.attempt.response.result.wordTimelineStatus !== "dtw_token_points" ||
                    !["ja", "japanese"].includes(candidate.attempt.response.result.language.toLowerCase())) break;
                try { reserveRetainedRawResponse(candidate.attempt.response, retainedRawUsage, this.#retainedRawBudget); }
                catch { break; }
                views.push({id: window.windowKey, sourceIdentity: normalized!.normalizationId, mode: "uncompressed_non_vad",
                  windowStartMs: window.startMs, windowEndMs: window.endMs, segments: candidate.attempt.response.result.segments});
              } catch (error) {
                if (error instanceof SeparatorCandidateUnavailable) break;
                throw error;
              }
            }
            const selected = selectOverlapGroupSource(review, segments, views);
            if (selected.status === "supported") {
              replacements.set(review.indices[0], selected.draft.replacements);
              review.indices.slice(1).forEach(i => replacements.set(i, []));
            }
            transcript = Object.freeze({...transcript, segments: Object.freeze(segments.flatMap((cue, index) => replacements.get(index) ?? [cue]))});
          }
        }
        // Reuse the first established observation, then spend at most one fresh short witness.
        const firstRoot = rootPlan.windows[0];
        if (firstOnsetView && context.config.model.modelId === "large-v3" && normalized.totalFrames >= 18 * 16000 &&
            acceptedPrimaryCounts.get(firstRoot.rootWindowKey) === 1 && requestsPerRoot.get(firstRoot.rootWindowKey) === 2 &&
            transcript.segments.length < LOCAL_SUBTITLE_LIMITS.maxTranscriptSegments) {
          const cue = transcript.segments[0], following: typeof transcript.segments[number][] = [];
          for (const item of transcript.segments.slice(1, 5)) {
            following.push(item);
            if (Array.from(following.map(c => c.text).join("").replace(/[、。！？!?，,；;：:\s]/gu, "")).length >= 12) break;
          }
          const source = { sourceIdentity: normalized.normalizationId, cue, following };
          if (cue && following.length && following.at(-1)!.endMs <= 17600 &&
              !transcript.segments.some(c => c.id === cue.id + "-short") &&
              inspectShortOnsetSource(source).status === "short_source") {
            let audio: ShortOnsetAudio | undefined;
            try { audio = { sourceIdentity: normalized.normalizationId, originMs: 0,
              samples: await this.#media.readPrefixSamples(normalized, 18 * 16000, context.signal) }; }
            catch (error) {
              const code = publicErrorCode(error, "post_processing");
              if (context.signal.aborted || code === "media_changed" || code === "owner_released" || isCleanupFailureCode(code)) throw error;
            }
            if (audio && inspectShortOnsetView(source, audio, firstOnsetView).status === "short_onset_supported") {
              if (lease) await this.#supervisor.release(lease);
              lease = undefined;
              try { lease = await this.#supervisor.acquirePinnedSeparatorLease(pin, context.signal, { freshInferenceState: true }); }
              catch (error) { if (context.signal.aborted || isCleanupFailureCode(publicErrorCode(error, "loading_model"))) throw error; }
              if (lease) {
                const window: LocalSubtitlePostProcessingWindow = { ...firstRoot,
                  windowKey: `${firstRoot.windowKey}.short-onset`, rootWindowKey: `${firstRoot.windowKey}.short-onset`,
                  startMs: 0, endMs: 18000, coreStartMs: 0, coreEndMs: 18000,
                  startFrame: 0, endFrame: 18 * 16000, coreStartFrame: 0, coreEndFrame: 18 * 16000 };
                try {
                  const candidate = await executeWindowAttempt(window, 0, false, true, firstRoot.rootWindowKey);
                  if (candidate.decision.action === "accept" && candidate.attempt.response.result.wordTimelineStatus === "dtw_token_points" &&
                      ["ja", "japanese"].includes(candidate.attempt.response.result.language.toLowerCase())) {
                    let retained = false;
                    try { reserveRetainedRawResponse(candidate.attempt.response, retainedRawUsage, this.#retainedRawBudget);retained = true; } catch { /* Optional evidence exceeded its bound. */ }
                    if (retained) {
                      const decision = inspectShortOnsetConsensus(source, audio, [firstOnsetView,
                        { id: window.windowKey, sourceIdentity: normalized.normalizationId, originMs: 0, durationMs: 18000,
                          segments: candidate.attempt.response.result.segments }]);
                      if (decision.status === "supported") transcript = Object.freeze({ ...transcript,
                        segments: Object.freeze([...decision.replacements.map(c => Object.freeze(c)), ...transcript.segments.slice(1)]) });
                    }
                  }
                } catch (error) { if (!(error instanceof SeparatorCandidateUnavailable)) throw error; }
              }
            }
          }
        }
        if (displayViews.length) transcript = Object.freeze({ ...transcript,
          segments: Object.freeze(transcript.segments.map(cue =>
            restoreFinalLocalSubtitleSeparators(cue, normalized!.normalizationId, displayViews))) });
      }
      // The optional seam repairs above read the clipped cues first; a reported seam
      // duplicate leaves only while it and its kept cues are unchanged, and a kept
      // cue clipped to the same seam then gets that edge back. A long copy kept for
      // its far-end words also loses seam-side words that repeat the cue beside it.
      const seam = dropLocalSubtitleSeamDuplicates(processed.transcript.segments,
        processed.report.seamDuplicates, transcript.segments);
      seamDuplicates = seam.dropped;
      if (seam.dropped.length) transcript = Object.freeze({ ...transcript, segments: seam.segments });
      context.update({
        status: "post_processing",
        progress: {
          stage: "post_processing",
          stageProgress: 100,
          overallProgress: 90,
        },
        durationMs,
      });
    } catch (error) {
      pipelineError = error;
    }

    stats?.enter("cleanup");
    const cleanupError = await this.#cleanupPipeline(lease, normalized);
    if (!cleanupError) stats?.mediaBytes(0);
    lease = undefined;
    normalized = undefined;
    if (cleanupError !== undefined) {
      return failedResult(
        context.signal.aborted ? "cancel_failed" : "cleanup_failed",
        "cleanup",
        durationMs,
      );
    }
    if (pipelineError !== undefined) {
      const code = normalizeCleanupErrorCode(
        publicErrorCode(pipelineError, stage),
        context.signal.aborted,
      );
      if (isCleanupFailureCode(code)) {
        return failedResult(code, "cleanup", durationMs);
      }
      if (context.signal.aborted || pipelineError instanceof ExecutionCancelled) {
        return Object.freeze({ status: "cancelled", durationMs });
      }
      // Only the validated post-processor's empty result is a normal outcome.
      // Native, quality and cleanup failures must retain their failure semantics.
      if (code === "no_speech_detected" && stage === "post_processing"
        && pipelineError instanceof LocalSubtitlePostProcessorError) {
        return Object.freeze({ status: "no_content", durationMs });
      }
      return failedResult(
        code,
        code === "transcript_quality_failed"
          ? LOCAL_SUBTITLE_ERROR_MANIFEST[code].defaultStage
          : stage,
        durationMs,
        pipelineError,
      );
    }
    if (asmrResult && !transcript && !context.signal.aborted) {
      return Object.freeze({ status: "no_content", durationMs, asmrReview: Object.freeze(asmrResult.review) });
    }
    if (!transcript || context.signal.aborted) {
      return Object.freeze({ status: "cancelled", durationMs });
    }

    return Object.freeze({
      status: "transcript_ready",
      transcript,
      durationMs,
      ...(asmrResult ? { asmrReview: Object.freeze(asmrResult.review) } : {}),
      cueSummary: summarizeLocalSubtitleCues(transcript.segments, createSubtitlePostProcessPolicy(context.config.inference)),
      // Diagnostics only: the document receives the transcript without these cues.
      ...(seamDuplicates.length ? { seamDuplicates } : {}),
      // Preset tasks only; ids, counts and times of each window's timing anchor.
      ...(anchorRetiming.length ? { anchorRetiming: Object.freeze(anchorRetiming) } : {}),
    });
  }

  async #recognizeAsmr(context: TranscriptionTaskExecutionContext, normalized: LocalSubtitleNormalizedPcm,
    lease: LocalSubtitleServerLease, plan: JapaneseAsmrTimingPlan) {
    const segments: LocalSubtitleTranscript["segments"][number][] = [];
    const review = plan.unreliableCuts.map(range => reviewRange(range, "too_long"));
    const consumed = new WeakSet<object>();
    const rootPlanId = this.#rootPlanIdFactory();
    const total = plan.intervals.length;
    let done = 0;
    let bytes = 0;

    const decode = async (interval: JapaneseAsmrDecodeInterval, windowKey: string, attempt: "first" | "retry" | "confirm") => {
      throwIfCancelled(context.signal);
      const { startFrame, endFrame } = interval;
      const decodeStartFrame = attempt === "retry" ? interval.retryStartFrame : interval.decodeStartFrame;
      const decodeEndFrame = attempt === "retry" ? interval.retryEndFrame : interval.decodeEndFrame;
      const descriptor = { rootPlanId, windowKey, rootWindowKey: windowKey, retryDepth: 0,
        startFrame: decodeStartFrame, endFrame: decodeEndFrame, coreStartFrame: startFrame, coreEndFrame: endFrame,
        startMs: asmrMs(decodeStartFrame), endMs: asmrMs(decodeEndFrame), coreStartMs: asmrMs(startFrame), coreEndMs: asmrMs(endFrame) };
      context.stats?.enter("window");
      const window = await this.#media.materializeWindow({ normalized, descriptor, signal: context.signal,
        ...(attempt === "retry" ? { conditionQuietAudio: true, quietAudioMode: "gated_v1" as const } : {}) });
      try {
        context.stats?.windowBytes(window.byteSize);
        assertWindowBrand(window, descriptor, context, normalized.normalizationId, consumed, this.#validateWindowBrand);
        throwIfCancelled(context.signal);
        const resolved = await this.#media.resolveWindow(window, { taskId: context.taskId, taskGeneration: context.generation, descriptor });
        throwIfCancelled(context.signal);
        assertResolvedWindowMatchesBrand(window, resolved);
        const request = createInferenceRequest(context, resolved, this.#claimRequestGeneration());
        // whisper.cpp discards text it is unsure of once its own no-speech estimate passes this
        // threshold (0.6 by default). Later attempts keep that text, so it can be judged here instead.
        context.stats?.enter(attempt);
        const { response } = await this.#runInference(lease, { ...request, language: "ja", vadEnabled: false,
          noTimestamps: true, beamSize: 5, temperature: 0, ...(attempt === "first" ? {} : { noSpeechThreshold: 0.95 }) }, context.signal);
        return { text: response.result.text.trim().replace(/\r\n?/gu, "\n"), segments: response.result.segments };
      } finally {
        // Cleanup failure must remain visible even when the user just cancelled this batch.
        context.stats?.enter("cleanup");
        try { await this.#media.disposeWindow(window); context.stats?.windowBytes(0); }
        catch (error) { throw cleanupFailure(error, context.signal.aborted); }
      }
    };

    const finish = (index: number, text: string) => {
      const interval = plan.intervals[index]!;
      bytes += Buffer.byteLength(text);
      if (bytes > LOCAL_SUBTITLE_PRODUCTION_CONTRACT.transcript.maxServerResponseBytes || text.length > LOCAL_SUBTITLE_LIMITS.maxCueTextChars)
        throw createLocalSubtitleError("limit_exceeded", "ASMR transcript text exceeds the allowed size.", { stage: "transcribing" });
      if (text) segments.push({ id: `asmr-${index + 1}`, startMs: asmrMs(interval.startFrame), endMs: asmrMs(interval.endFrame), text });
      done++;
      context.updateAsmr?.({ stage: "recognizing", done, total }, 60 + 35 * done / total);
    };

    // Native decoding is stateful. Keep the primary requests in their original
    // order, without inserting retries or new candidates between working lines.
    const pending: number[] = [];
    const placeholders = new Set<number>();
    context.updateAsmr?.({ stage: "recognizing", done, total }, 60);
    context.onRecognitionStarted?.();
    for (const [index, interval] of plan.intervals.entries()) {
      throwIfCancelled(context.signal);
      if (interval.evidence === "detected") {
        const { text } = await decode(interval, `asmr-${index + 1}`, "first");
        // A bare ellipsis is common for quiet audio. Don't export or translate
        // it as a successful line. Keep even single-syllable replies like うん.
        if (/[\p{L}\p{N}]/u.test(text)) {
          finish(index, text);
          continue;
        }
        if (isAsmrPlaceholder(text)) placeholders.add(index);
      }
      pending.push(index);
    }
    for (const index of pending) {
      throwIfCancelled(context.signal);
      const interval = plan.intervals[index]!;
      const windowKey = `asmr-${index + 1}`;
      const { evidence } = interval;
      let text = "";
      const first = evidence === "long_speech" ? await decode(interval, windowKey, "first") : undefined;
      if (first && /[\p{L}\p{N}]/u.test(first.text)) {
        const verdict = judgeJapaneseAsmrReading(first, interval);
        if (verdict === "accepted") text = first.text;
        else if (verdict === "uncertain") review.push(reviewRange(interval, "uncertain"));
      } else {
        throwIfCancelled(context.signal);
        const retry = await decode(interval, windowKey, "retry");
        const reading = judgeJapaneseAsmrReading(retry, interval);
        let verdict = reading;
        if (verdict !== "no_speech") {
          throwIfCancelled(context.signal);
          const confirmation = await decode(interval, windowKey, "confirm");
          if (!japaneseAsmrReadingsAgree(retry.text, confirmation.text)) verdict = "no_speech";
        }
        if (verdict === "accepted") text = retry.text;
        else if (evidence !== "possible") {
          // Do not demote conflicting readings: even if confirmation failed,
          // a lexical retry is evidence that a listener should check the gap.
          const optional = placeholders.has(index) && reading === "no_speech" && canDeferAsmrReview(retry.text, interval);
          review.push({ ...reviewRange(interval, "empty"), ...(optional ? { optional: true as const } : {}) });
        }
        else if (verdict === "uncertain") review.push(reviewRange(interval, "uncertain"));
      }
      finish(index, text);
    }
    segments.sort((left, right) => left.startMs - right.startMs);
    review.sort((left, right) => left.startMs - right.startMs);
    return { segments, review };
  }

  async #runInference(
    lease: LocalSubtitleServerLease,
    request: LocalSubtitleServerInferenceRequest,
    signal: AbortSignal,
  ): Promise<LocalSubtitleServerSupervisorInferenceResponse> {
    let operation: LocalSubtitleServerInferenceOperation;
    operation = this.#supervisor.beginInference(lease, request);
    let cancelOperation: Promise<void> | undefined;
    let cancelError: unknown;
    const cancel = () => {
      if (cancelOperation) return;
      try {
        cancelOperation = Promise.resolve(
          this.#supervisor.cancelRequest(operation.ticket),
        ).catch((error) => {
          cancelError = error;
        });
      } catch (error) {
        cancelError = error;
        cancelOperation = Promise.resolve();
      }
    };
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    let result: LocalSubtitleServerSupervisorInferenceResponse | undefined;
    let operationError: unknown;
    try {
      result = await operation.result;
    } catch (error) {
      operationError = error;
    } finally {
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) cancel();
      await cancelOperation;
    }
    if (cancelError !== undefined) throw cleanupFailure(cancelError, true);
    if (operationError !== undefined) throw operationError;
    if (!result) {
      throw createLocalSubtitleError(
        "runtime_protocol_mismatch",
        "The local inference operation returned no response.",
        { stage: "transcribing" },
      );
    }
    return result;
  }

  async #cleanupPipeline(
    lease: LocalSubtitleServerLease | undefined,
    normalized: LocalSubtitleNormalizedPcm | undefined,
  ): Promise<unknown | undefined> {
    let firstFailure: unknown;
    if (lease) {
      try {
        await this.#supervisor.release(lease);
      } catch (error) {
        firstFailure = error;
      }
    }
    if (normalized) {
      try {
        await this.#media.disposeNormalized(normalized);
      } catch (error) {
        firstFailure ??= error;
      }
    }
    return firstFailure;
  }

  #claimRequestGeneration(): number {
    const generation = this.#nextRequestGeneration;
    this.#nextRequestGeneration = incrementSafeCounter(
      generation,
      "requestGeneration",
    );
    return generation;
  }

  #resolveBatchRuntime(
    context: TranscriptionTaskExecutionContext,
  ): ProductionBatchRuntimeRecord | undefined {
    const record = this.#batchRuntimes.get(context.batchRuntime);
    if (
      !record?.active ||
      record.signal.aborted ||
      record.batchId !== context.batchId ||
      record.owner.webContentsId !== context.owner.webContentsId ||
      record.owner.ownerSessionId !== context.owner.ownerSessionId ||
      record.config !== context.config ||
      record.managedModel !== context.managedModel ||
      record.managedVad !== context.managedVad || record.asmrVad !== context.asmrVad ||
      record.admittedRuntimeGeneration !== context.admittedRuntimeGeneration ||
      record.backendResolution !== context.backendResolution
    ) {
      return undefined;
    }
    return record;
  }

  async #ensureBatchRuntimePin(
    record: ProductionBatchRuntimeRecord,
    runtime: LocalSubtitleVerifiedRuntimeBundle,
    serverArtifactId: string,
    acceleratorPack: LocalSubtitleVerifiedAcceleratorPack | undefined,
    signal: AbortSignal,
  ): Promise<LocalSubtitleServerRuntimePin> {
    if (signal.aborted) throw new ExecutionCancelled();
    if (!record.active || record.signal.aborted) {
      throw createLocalSubtitleError(
        "owner_released",
        "The local subtitle batch runtime was released.",
        { stage: "loading_model" },
      );
    }
    const requestedIdentity = snapshotPinnedServerRuntimeIdentity(
      runtime,
      record.backendResolution,
      record.managedModel,
      record.managedVad,
      acceleratorPack,
    );
    if (
      record.pinnedIdentity &&
      !samePinnedServerRuntimeIdentity(record.pinnedIdentity, requestedIdentity)
    ) {
      throw createLocalSubtitleError(
        "media_runtime_invalid",
        "The bundled runtime changed while the batch runtime was pinned.",
        { stage: "loading_model" },
      );
    }
    if (record.pin) {
      return record.pin;
    }
    if (!record.pinOperation) {
      record.pinnedIdentity = requestedIdentity;
      let acquired: Promise<LocalSubtitleServerRuntimePin>;
      try {
        const common = {
          purpose: "inference" as const,
          verifiedRuntime: runtime,
          serverArtifactId,
          model: record.managedModel,
          ...(record.managedVad === undefined
            ? {}
            : { vadModel: record.managedVad }),
          threads: this.#cpuThreads,
        };
        acquired = record.backendResolution.resolvedBackend === "cuda"
          ? this.#supervisor.acquireBatchRuntimePin(
              record.owner,
              record.batchId,
              {
                ...common,
                backend: "cuda",
                acceleratorPack: acceleratorPack!,
              },
              record.signal,
            )
          : this.#supervisor.acquireBatchRuntimePin(
              record.owner,
              record.batchId,
              {
                ...common,
                backend: record.backendResolution.resolvedBackend,
              },
              record.signal,
            );
      } catch (error) {
        record.pinnedIdentity = undefined;
        throw error;
      }
      let operation!: Promise<LocalSubtitleServerRuntimePin>;
      operation = acquired
        .then((pin) => {
          if (!record.active || record.signal.aborted) {
            this.#supervisor.releaseBatchRuntimePin(pin);
            throw createLocalSubtitleError(
              "owner_released",
              "The local subtitle batch runtime was released during startup.",
              { stage: "loading_model" },
            );
          }
          record.pin = pin;
          return pin;
        })
        .catch((error: unknown) => {
          if (record.pinOperation === operation && !record.pin) {
            record.pinnedIdentity = undefined;
          }
          throw error;
        })
        .finally(() => {
          if (record.pinOperation === operation) record.pinOperation = undefined;
        });
      record.pinOperation = operation;
      void operation.catch(() => undefined);
    }
    const operation = record.pinOperation;
    return waitForBatchPin(operation, signal);
  }
}

function waitForBatchPin(
  operation: Promise<LocalSubtitleServerRuntimePin>,
  signal: AbortSignal,
): Promise<LocalSubtitleServerRuntimePin> {
  if (signal.aborted) return Promise.reject(new ExecutionCancelled());
  return new Promise<LocalSubtitleServerRuntimePin>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = () => finish(() => reject(new ExecutionCancelled()));
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (pin) => finish(() => resolve(pin)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

function snapshotPinnedServerRuntimeIdentity(
  runtime: LocalSubtitleVerifiedRuntimeBundle,
  resolution: LocalSubtitleVerifiedBackendResolution,
  managedModel: TranscriptionBatchExecutionContext["managedModel"],
  managedVad: TranscriptionBatchExecutionContext["managedVad"],
  acceleratorPack: LocalSubtitleVerifiedAcceleratorPack | undefined,
): PinnedServerRuntimeIdentity {
  const artifact = resolution.serverArtifact;
  if (
    resolution.resolvedBackend !== "cuda" &&
    !runtime.artifactPaths[artifact.id]
  ) {
    throw createLocalSubtitleError(
      "runtime_protocol_mismatch",
      "The selected local inference server artifact is missing.",
      { stage: "loading_model" },
    );
  }
  return Object.freeze({
    runtimeRoot: runtime.root,
    runtimeGeneration: runtime.runtimeGeneration,
    targetPlatform: runtime.target.platform,
    targetArch: runtime.target.arch,
    serverArtifact: Object.freeze({
      id: artifact.id,
      kind: artifact.kind,
      backend: artifact.backend,
      absolutePath: artifact.absolutePath,
      byteSize: artifact.byteSize,
      sha256: artifact.sha256,
      version: artifact.version,
      signatureKind: artifact.signatureKind,
    }),
    managedModel: Object.freeze({ ...managedModel }),
    ...(managedVad === undefined
      ? {}
      : { managedVad: Object.freeze({ ...managedVad }) }),
    ...(acceleratorPack === undefined ? {} : { acceleratorPack }),
  });
}

function samePinnedServerRuntimeIdentity(
  current: PinnedServerRuntimeIdentity,
  requested: PinnedServerRuntimeIdentity,
): boolean {
  const left = current.serverArtifact;
  const right = requested.serverArtifact;
  return (
    current.runtimeRoot === requested.runtimeRoot &&
    current.runtimeGeneration === requested.runtimeGeneration &&
    current.targetPlatform === requested.targetPlatform &&
    current.targetArch === requested.targetArch &&
    left.id === right.id &&
    left.kind === right.kind &&
    left.backend === right.backend &&
    left.absolutePath === right.absolutePath &&
    left.byteSize === right.byteSize &&
    left.sha256 === right.sha256 &&
    left.version === right.version &&
    left.signatureKind === right.signatureKind &&
    sameManagedResourceIdentity(current.managedModel, requested.managedModel) &&
    sameOptionalManagedResourceIdentity(current.managedVad, requested.managedVad) &&
    samePinnedAcceleratorPack(
      current.acceleratorPack,
      requested.acceleratorPack,
    )
  );
}

function sameManagedResourceIdentity(
  current: TranscriptionBatchExecutionContext["managedModel"],
  requested: TranscriptionBatchExecutionContext["managedModel"],
): boolean {
  return (
    current.storage === requested.storage &&
    current.id === requested.id &&
    current.absolutePath === requested.absolutePath &&
    current.byteSize === requested.byteSize &&
    current.sha256 === requested.sha256
  );
}

function sameOptionalManagedResourceIdentity(
  current: TranscriptionBatchExecutionContext["managedVad"],
  requested: TranscriptionBatchExecutionContext["managedVad"],
): boolean {
  if (current === undefined || requested === undefined) {
    return current === requested;
  }
  return sameManagedResourceIdentity(current, requested);
}

function samePinnedAcceleratorPack(
  current: LocalSubtitleVerifiedAcceleratorPack | undefined,
  requested: LocalSubtitleVerifiedAcceleratorPack | undefined,
): boolean {
  if (!current || !requested) return current === requested;
  return matchesLocalSubtitleVerifiedAcceleratorPack(current, requested);
}

function createInferenceRequest(
  context: TranscriptionTaskExecutionContext,
  resolved: LocalSubtitleResolvedPcmWindow,
  requestGeneration: number,
  qualityRecoveryAttempt = 0,
  separatorCandidate = false,
  timingAnchor = false,
): LocalSubtitleServerInferenceRequest {
  const dtw = separatorCandidate && context.config.resolvedBackend === "cuda" && context.config.model.modelId === "large-v3";
  const configuredTemperature = context.config.inference.advanced.temperature;
  const temperature =
    qualityRecoveryAttempt === 0
      ? configuredTemperature
      : Math.min(
          1,
          Math.max(
            LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.qualityRecoveryTemperatureStep,
            configuredTemperature +
              qualityRecoveryAttempt *
                LOCAL_SUBTITLE_PRODUCTION_EXECUTOR_POLICY.qualityRecoveryTemperatureStep,
          ),
        );
  // Audio-profile fields apply to every VAD recognition request, quality replays included;
  // separator candidates run without VAD and keep their verified fields, and a timing
  // anchor sends the standard fields (1000 ms padding on conditioned audio as well).
  const vadEnabled = !separatorCandidate && context.config.inference.vad.enabled;
  const profile = vadEnabled && !timingAnchor ? taskAudioProfile(context) : undefined;
  const vadSpeechPadMs = !vadEnabled ? undefined
    : resolved.quietAudioGainDb !== undefined ? 1000 : profile?.vadSpeechPadMs;
  return Object.freeze({
    requestGeneration,
    filePath: resolved.filePath,
    expectedFileIdentity: Object.freeze({
      objectIdentity: Object.freeze({ ...resolved.fileIdentity.objectIdentity }),
      size: resolved.fileIdentity.size,
      mtimeMs: resolved.fileIdentity.mtimeMs,
      ctimeMs: resolved.fileIdentity.ctimeMs,
    }),
    language: dtw ? "ja" : context.config.language,
    ...(dtw ? { timingMode: "dtw_large_v3" as const } : {}),
    taskMode: context.config.taskMode,
    beamSize: context.config.inference.advanced.beamSize,
    temperature,
    vadEnabled: separatorCandidate ? false : context.config.inference.vad.enabled,
    vadMinSilenceMs: context.config.inference.advanced.vadMinSilenceMs,
    ...(profile ? { vadThreshold: profile.vadThreshold } : {}),
    ...(profile?.vadMinSpeechMs === undefined ? {} : { vadMinSpeechMs: profile.vadMinSpeechMs }),
    ...(vadSpeechPadMs === undefined ? {} : { vadSpeechPadMs }),
    ...(profile?.noSpeechThreshold === undefined ? {} : { noSpeechThreshold: profile.noSpeechThreshold }),
    ...(profile?.suppressNonSpeech === undefined ? {} : { suppressNonSpeech: profile.suppressNonSpeech }),
    ...(context.config.inference.advanced.initialPrompt === undefined
      ? {}
      : { initialPrompt: context.config.inference.advanced.initialPrompt }),
    signal: context.signal,
  });
}

/** Studio snapshots may name an audio profile; the frozen domain settings type predates it. */
type AudioProfileSettings = Readonly<{ audioProfile?: unknown }>;

/** The task's audio-profile fields; undefined for the standard type and historical snapshots. */
function taskAudioProfile(
  context: TranscriptionTaskExecutionContext,
): LocalSubtitleAudioProfile | undefined {
  const profile = resolveLocalSubtitleAudioProfile(
    (context.config.inference.advanced as AudioProfileSettings).audioProfile,
  );
  if (profile && !context.config.inference.vad.enabled) {
    throw invalidLocalSubtitleServerConfiguration("An audio profile requires VAD.");
  }
  return profile;
}

function assertWindowBrand(
  brand: LocalSubtitleBrandedPcmWindow,
  window: LocalSubtitleMediaStructuralWindow,
  context: TranscriptionTaskExecutionContext,
  normalizationId: string,
  consumed: WeakSet<object>,
  validate: (window: LocalSubtitleBrandedPcmWindow) => boolean,
): void {
  if (
    typeof brand !== "object" ||
    brand === null ||
    !Object.isFrozen(brand) ||
    !validate(brand) ||
    consumed.has(brand) ||
    brand.taskId !== context.taskId ||
    brand.taskGeneration !== context.generation ||
    brand.normalizationId !== normalizationId ||
    !sameWindowDescriptor(brand.descriptor, window)
  ) {
    throw createLocalSubtitleError(
      "media_changed",
      "The normalized inference window binding is invalid.",
      { stage: "transcribing" },
    );
  }
  consumed.add(brand);
}

function assertResolvedWindowMatchesBrand(
  brand: LocalSubtitleBrandedPcmWindow,
  resolved: LocalSubtitleResolvedPcmWindow,
): void {
  if (
    !path.isAbsolute(resolved.filePath) ||
    resolved.byteSize !== brand.byteSize ||
    resolved.sha256 !== brand.sha256 ||
    resolved.quietAudioGainDb !== brand.quietAudioGainDb ||
    resolved.fileIdentity.size !== brand.byteSize
  ) {
    throw createLocalSubtitleError(
      "media_changed",
      "The normalized inference window proof changed before dispatch.",
      { stage: "transcribing" },
    );
  }
}

function assertSameResolvedWindow(
  before: LocalSubtitleResolvedPcmWindow,
  after: LocalSubtitleResolvedPcmWindow,
): void {
  if (
    before.filePath !== after.filePath ||
    before.byteSize !== after.byteSize ||
    before.sha256 !== after.sha256 ||
    before.quietAudioGainDb !== after.quietAudioGainDb ||
    !sameFileIdentity(before.fileIdentity, after.fileIdentity)
  ) {
    throw createLocalSubtitleError(
      "media_changed",
      "The normalized inference window proof changed during dispatch.",
      { stage: "transcribing" },
    );
  }
}

function bindAttempt(input: {
  readonly window: LocalSubtitlePostProcessingWindow;
  readonly windowAttempt: number;
  readonly requestGeneration: number;
  readonly inference: LocalSubtitleServerSupervisorInferenceResponse;
  readonly consumedResponses: Set<string>;
}): LocalSubtitlePostProcessingWindowAttempt {
  const { inference, requestGeneration } = input;
  if (
    !Number.isSafeInteger(inference.processEpoch) ||
    inference.processEpoch < 1 ||
    inference.response.requestGeneration !== requestGeneration
  ) {
    throw createLocalSubtitleError(
      "runtime_protocol_mismatch",
      "The local inference response crossed a stale dispatch boundary.",
      { stage: "transcribing" },
    );
  }
  const responseKey = `${inference.processEpoch}:${requestGeneration}`;
  if (input.consumedResponses.has(responseKey)) {
    throw createLocalSubtitleError(
      "runtime_protocol_mismatch",
      "The local inference response identity was reused.",
      { stage: "transcribing" },
    );
  }
  input.consumedResponses.add(responseKey);
  const response = deepFreeze(structuredClone(inference.response));
  return deepFreeze({
    window: input.window,
    windowAttempt: input.windowAttempt,
    processEpoch: inference.processEpoch,
    requestGeneration,
    response,
  });
}

function reserveRetainedRawResponse(
  response: LocalSubtitleServerSupervisorInferenceResponse["response"],
  usage: LocalSubtitleRetainedRawUsage,
  budget: LocalSubtitleRetainedRawBudget,
): void {
  const segmentCount = response.result.segments.length;
  if (segmentCount > budget.maxSegments - usage.segments) {
    throw createLocalSubtitleError(
      "limit_exceeded",
      "The local subtitle raw response segment budget was exceeded.",
      { stage: "transcribing" },
    );
  }

  let responseTextBytes = Buffer.byteLength(response.result.text, "utf8");
  if (responseTextBytes > budget.maxTextBytes - usage.textBytes) {
    throw createLocalSubtitleError(
      "limit_exceeded",
      "The local subtitle raw response text budget was exceeded.",
      { stage: "transcribing" },
    );
  }
  for (const segment of response.result.segments) {
    const segmentBytes = Buffer.byteLength(segment.text, "utf8") +
      (segment.dtwTokens?.reduce((size, token) => size + Buffer.byteLength(token.text, "utf8") + 32, 0) ?? 0);
    if (segmentBytes > budget.maxTextBytes - usage.textBytes - responseTextBytes) {
      throw createLocalSubtitleError(
        "limit_exceeded",
        "The local subtitle raw response text budget was exceeded.",
        { stage: "transcribing" },
      );
    }
    responseTextBytes += segmentBytes;
  }

  usage.segments += segmentCount;
  usage.textBytes += responseTextBytes;
}

function failedResult(
  code: LocalSubtitleErrorCode,
  stage: LocalSubtitleOperationStage,
  durationMs?: number,
  cause?: unknown,
): TranscriptExecutionResult {
  const qualityFailure = qualityFailurePresentation(code, cause);
  return Object.freeze({
    status: "failed",
    error: createLocalSubtitleError(
      code,
      qualityFailure?.message ?? "The local subtitle task failed.",
      {
        stage,
        ...(qualityFailure?.details === undefined
          ? {}
          : { details: qualityFailure.details }),
      },
    ),
    ...(durationMs === undefined ? {} : { durationMs }),
  });
}

function qualityFailurePresentation(
  code: LocalSubtitleErrorCode,
  cause: unknown,
):
  | Readonly<{
      message: string;
      details: LocalSubtitleDiagnostics;
    }>
  | undefined {
  if (code !== "transcript_quality_failed") return undefined;

  const failure = snapshotQualityFailure(cause);
  if (!failure) {
    const internal = snapshotInternalFailure(cause);
    return Object.freeze({
      message:
        "Local transcript post-processing failed before a safe subtitle could be exported.",
      details: Object.freeze({
        summary:
          "An internal post-processing error was caught after transcription. The source media was not modified; retrying alone may not resolve this error.",
        lines: Object.freeze([
          `internal_error_type=${internal.type}`,
          `internal_error_message=${internal.message}`,
        ]),
        truncated: internal.truncated,
      }),
    });
  }

  const lines = [
    `post_processing_stage=${failure.stage}`,
    ...(failure.reason === undefined ? [] : [`reason=${failure.reason}`]),
    ...(failure.issues.length
      ? [`quality_issues=${failure.issues.join(",")}`]
      : []),
    ...(failure.windowStartMs === undefined ||
    failure.windowEndMs === undefined
      ? []
      : [
          `window=${formatDiagnosticSeconds(failure.windowStartMs)}-${formatDiagnosticSeconds(failure.windowEndMs)}`,
        ]),
    ...(failure.retryDepth === undefined
      ? []
      : [`split_retry_depth=${failure.retryDepth}`]),
    ...(failure.qualityRecoveryAttempts === undefined ||
    failure.maxQualityRecoveryAttempts === undefined
      ? []
      : [
          `automatic_quality_replays=${failure.qualityRecoveryAttempts}/${failure.maxQualityRecoveryAttempts}`,
        ]),
    ...(failure.rawSegmentCount === undefined
      ? []
      : [
          `raw_segments=${failure.rawSegmentCount}`,
          `unique_normalized_texts=${failure.normalizedUniqueTextCount}`,
          `longest_repeated_run=${failure.longestConsecutiveRepeatCueCount} cues / ${failure.longestConsecutiveRepeatSpanMs} ms`,
        ]),
  ];
  const metadata: NonNullable<LocalSubtitleDiagnostics["metadata"]> = {
    ...(failure.windowAttempt === undefined
      ? {}
      : { attempt: failure.windowAttempt }),
    ...(failure.maxQualityRecoveryAttempts === undefined
      ? {}
      : { maxAttempts: failure.maxQualityRecoveryAttempts + 1 }),
    ...(failure.rawSegmentCount === undefined
      ? {}
      : { observed: failure.rawSegmentCount }),
    ...(failure.limit === undefined ? {} : { limit: failure.limit }),
  };
  return Object.freeze({
    message:
      "Local transcription remained unstable after automatic quality recovery. No unreliable subtitle file was exported.",
    details: Object.freeze({
      summary:
        "The quality guard rejected a repeated or malformed transcript window after bounded automatic recovery. You can retry the task; the source media was not modified.",
      lines: Object.freeze(lines),
      metadata: Object.freeze(metadata),
      truncated: false,
    }),
  });
}

interface QualityFailureSnapshot {
  readonly stage: string;
  readonly reason?: string;
  readonly issues: readonly string[];
  readonly windowStartMs?: number;
  readonly windowEndMs?: number;
  readonly retryDepth?: number;
  readonly qualityRecoveryAttempts?: number;
  readonly maxQualityRecoveryAttempts?: number;
  readonly windowAttempt?: number;
  readonly limit?: number;
  readonly rawSegmentCount?: number;
  readonly normalizedUniqueTextCount?: number;
  readonly longestConsecutiveRepeatCueCount?: number;
  readonly longestConsecutiveRepeatSpanMs?: number;
}

function snapshotQualityFailure(cause: unknown): QualityFailureSnapshot | undefined {
  if (typeof cause !== "object" || cause === null) return undefined;
  const record = cause as Record<string, unknown>;
  if (
    !(cause instanceof LocalSubtitlePostProcessorError) &&
    record.name !== "LocalSubtitlePostProcessorError" &&
    record.localSubtitleCode !== "transcript_quality_failed"
  ) {
    return undefined;
  }
  const details =
    typeof record.details === "object" && record.details !== null
      ? record.details as Record<string, unknown>
      : undefined;
  const assessment =
    typeof details?.assessment === "object" && details.assessment !== null
      ? details.assessment as Record<string, unknown>
      : undefined;
  const issues = Array.isArray(assessment?.issues)
    ? assessment.issues.filter((value): value is string => typeof value === "string")
    : [];
  return Object.freeze({
    stage: typeof record.stage === "string" ? record.stage : "unknown",
    ...(typeof details?.reason === "string"
      ? { reason: diagnosticText(details.reason).value }
      : {}),
    issues: Object.freeze(issues.map((value) => diagnosticText(value).value)),
    ...optionalDiagnosticNumber(details, "windowStartMs"),
    ...optionalDiagnosticNumber(details, "windowEndMs"),
    ...optionalDiagnosticNumber(details, "retryDepth"),
    ...optionalDiagnosticNumber(details, "qualityRecoveryAttempts"),
    ...optionalDiagnosticNumber(details, "maxQualityRecoveryAttempts"),
    ...optionalDiagnosticNumber(details, "windowAttempt"),
    ...optionalDiagnosticNumber(details, "limit"),
    ...optionalDiagnosticNumber(assessment, "rawSegmentCount"),
    ...optionalDiagnosticNumber(assessment, "normalizedUniqueTextCount"),
    ...optionalDiagnosticNumber(assessment, "longestConsecutiveRepeatCueCount"),
    ...optionalDiagnosticNumber(assessment, "longestConsecutiveRepeatSpanMs"),
  });
}

function optionalDiagnosticNumber(
  record: Record<string, unknown> | undefined,
  key: keyof QualityFailureSnapshot,
): Partial<QualityFailureSnapshot> {
  const value = record?.[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? { [key]: value }
    : {};
}

function snapshotInternalFailure(cause: unknown): Readonly<{
  type: string;
  message: string;
  truncated: boolean;
}> {
  const record =
    typeof cause === "object" && cause !== null
      ? cause as Record<string, unknown>
      : undefined;
  const type = diagnosticText(
    typeof record?.name === "string" ? record.name : typeof cause,
  );
  const message = diagnosticText(
    typeof record?.message === "string"
      ? record.message
      : "No safe internal error message was available.",
  );
  return Object.freeze({
    type: type.value,
    message: message.value,
    truncated: type.truncated || message.truncated,
  });
}

function diagnosticText(value: string): Readonly<{
  value: string;
  truncated: boolean;
}> {
  const normalized = value
    .replace(/[\u0000-\u001f\u007f-\u009f]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const maximumLength = 300;
  return Object.freeze({
    value: normalized.slice(0, maximumLength) || "unknown",
    truncated: normalized.length > maximumLength,
  });
}

function formatDiagnosticSeconds(milliseconds: number): string {
  return `${(milliseconds / 1_000).toFixed(3)}s`;
}

function cleanupFailure(
  cause: unknown,
  cancellationRequested: boolean,
): LocalSubtitleError {
  return createLocalSubtitleError(
    cancellationRequested ? "cancel_failed" : "cleanup_failed",
    "The local subtitle task cleanup failed.",
    { stage: "cleanup", causeCode: publicErrorCode(cause, "cleanup") },
  );
}

function isCleanupFailureCode(code: LocalSubtitleErrorCode): boolean {
  return code === "cleanup_failed" || code === "cancel_failed";
}

function normalizeCleanupErrorCode(
  code: LocalSubtitleErrorCode,
  cancellationRequested: boolean,
): LocalSubtitleErrorCode {
  if (!isCleanupFailureCode(code)) return code;
  return cancellationRequested ? "cancel_failed" : "cleanup_failed";
}

function publicErrorCode(
  error: unknown,
  stage: LocalSubtitleOperationStage,
): LocalSubtitleErrorCode {
  if (typeof error === "object" && error !== null) {
    for (const key of ["localSubtitleCode", "code"] as const) {
      const value = (error as Record<string, unknown>)[key];
      if (typeof value === "string" && isLocalSubtitleErrorCode(value)) {
        return value;
      }
    }
  }
  if (stage === "preparing_media") return "media_decode_failed";
  if (stage === "loading_model") return "runtime_missing";
  if (stage === "transcribing") return "transcription_failed";
  if (stage === "post_processing") return "transcript_quality_failed";
  if (stage === "exporting") return "output_write_failed";
  return "cleanup_failed";
}

function isSupportedBatchExecutionContext(
  context: TranscriptionBatchExecutionContext,
): boolean {
  return (
    typeof context === "object" &&
    context !== null &&
    typeof context.batchId === "string" &&
    context.batchId.length > 0 &&
    context.batchId.length <= LOCAL_SUBTITLE_LIMITS.maxIdChars &&
    typeof context.owner === "object" &&
    context.owner !== null &&
    Number.isSafeInteger(context.owner.webContentsId) &&
    typeof context.owner.ownerSessionId === "string" &&
    typeof context.admittedRuntimeGeneration === "string" &&
    /^[a-f0-9]{64}$/u.test(context.admittedRuntimeGeneration) &&
    typeof context.signal?.aborted === "boolean" &&
    typeof context.managedModel === "object" &&
    context.managedModel !== null &&
    typeof context.config === "object" &&
    context.config !== null &&
    context.managedModel.storage === "managed" &&
    context.managedModel.id === context.config.model.modelId &&
    context.managedModel.sha256 === context.config.model.modelHash &&
    isSupportedManagedVadContext(context) &&
    isSupportedBackendResolutionContext(context) &&
    isSupportedProductionTaskMode(context.config.taskMode)
  );
}

function isSupportedExecutionContext(
  context: TranscriptionTaskExecutionContext,
): boolean {
  return (
    isSupportedBackendResolutionContext(context) &&
    isSupportedManagedVadContext(context) &&
    isSupportedProductionTaskMode(context.config.taskMode)
  );
}

function isSupportedProductionTaskMode(
  taskMode: TranscriptionTaskExecutionContext["config"]["taskMode"],
): boolean {
  return taskMode === "transcribe" || taskMode === "translate_to_english";
}

function asmrMs(samples: number) { return Math.round(samples / 16); }
function reviewRange(interval: Readonly<{ startFrame: number; endFrame: number }>, reason: JapaneseAsmrReviewRange["reason"]): JapaneseAsmrReviewRange {
  return Object.freeze({ startMs: asmrMs(interval.startFrame), endMs: asmrMs(interval.endFrame), reason });
}

function isSupportedManagedVadContext(
  context: Pick<
    TranscriptionBatchExecutionContext,
    "config" | "managedVad" | "asmrVad"
  >,
): boolean {
  const managedVad = context.managedVad;
  if (context.asmrVad) return managedVad === undefined && !context.config.inference.vad.enabled
    && context.asmrVad.storage === "managed" && context.asmrVad.id === JAPANESE_ASMR_VAD_MODEL_ID
    && context.config.model.modelId === JAPANESE_ASMR_MODEL_ID && context.config.language === "ja" && context.config.taskMode === "transcribe";
  if (!context.config.inference.vad.enabled) return managedVad === undefined;
  return (
    managedVad !== undefined &&
    managedVad.storage === "managed" &&
    managedVad.id === context.config.inference.vad.modelId &&
    managedVad.id === LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.id &&
    managedVad.sha256 === LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.sha256 &&
    Number.isSafeInteger(managedVad.byteSize) &&
    managedVad.byteSize > 0 &&
    typeof managedVad.absolutePath === "string" &&
    managedVad.absolutePath.length > 0
  );
}

function isSupportedBackendResolutionContext(
  context: Pick<
    TranscriptionBatchExecutionContext,
    | "backendResolution"
    | "config"
    | "managedModel"
    | "admittedRuntimeGeneration"
  >,
): boolean {
  const resolution = context.backendResolution;
  return (
    isLocalSubtitleVerifiedBackendResolution(resolution) &&
    (context.config.devicePreference === "auto" ||
      context.config.devicePreference === "cpu" ||
      context.config.devicePreference === "cuda" ||
      context.config.devicePreference === "metal") &&
    resolution.devicePreference === context.config.devicePreference &&
    (resolution.resolvedBackend === "cpu" ||
      resolution.resolvedBackend === "cuda" ||
      resolution.resolvedBackend === "metal") &&
    (resolution.resolvedBackend === "cpu"
      ? context.config.devicePreference === "auto" ||
        context.config.devicePreference === "cpu"
      : resolution.resolvedBackend === "cuda"
        ? context.config.devicePreference === "auto" ||
          context.config.devicePreference === "cuda"
        : context.config.devicePreference === "auto" ||
          context.config.devicePreference === "metal") &&
    resolution.resolvedBackend === context.config.resolvedBackend &&
    resolution.runtimeGeneration === context.admittedRuntimeGeneration &&
    resolution.model.id === context.managedModel.id &&
    resolution.model.sha256 === context.managedModel.sha256
  );
}

function sameWindowDescriptor(
  left: LocalSubtitleMediaStructuralWindow,
  right: LocalSubtitlePostProcessingWindow,
): boolean {
  return (
    left.windowKey === right.windowKey &&
    left.rootPlanId === right.rootPlanId &&
    left.rootWindowKey === right.rootWindowKey &&
    left.parentWindowKey === right.parentWindowKey &&
    left.retryDepth === right.retryDepth &&
    left.startFrame === right.startFrame &&
    left.endFrame === right.endFrame &&
    left.coreStartFrame === right.coreStartFrame &&
    left.coreEndFrame === right.coreEndFrame &&
    left.startMs === right.startMs &&
    left.endMs === right.endMs &&
    left.coreStartMs === right.coreStartMs &&
    left.coreEndMs === right.coreEndMs
  );
}

function sameFileIdentity(
  left: LocalSubtitleResolvedPcmWindow["fileIdentity"],
  right: LocalSubtitleResolvedPcmWindow["fileIdentity"],
): boolean {
  return sameLocalSubtitleFileIdentity(left, right);
}

function incrementSafeCounter(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value >= Number.MAX_SAFE_INTEGER) {
    throw createLocalSubtitleError(
      "limit_exceeded",
      `The local subtitle ${field} counter is exhausted.`,
      { stage: "transcribing" },
    );
  }
  return value + 1;
}

function isPositiveSafeIntegerAtMost(value: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= maximum;
}

function boundedPercentage(value: number): number {
  return Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.floor(value)))
    : 0;
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new ExecutionCancelled();
}

class ExecutionCancelled extends Error {
  readonly name = "ExecutionCancelled";
}

class SeparatorCandidateUnavailable extends Error {
  readonly name = "SeparatorCandidateUnavailable";
}

class TimingAnchorUnavailable extends Error {
  readonly name = "TimingAnchorUnavailable";
}

function hasMethods(
  value: unknown,
  methods: readonly string[],
): value is Record<string, (...args: never[]) => unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    methods.every(
      (method) => typeof (value as Record<string, unknown>)[method] === "function",
    )
  );
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child);
  }
  return value;
}
