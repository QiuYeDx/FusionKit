import path from 'node:path';
import { rename, writeFile } from 'node:fs/promises';
import { touchSourceMetadata } from './helpers/source-metadata';
import { SourceLocationService } from '../../electron/main/subtitle-studio/source-location-service';
import { afterEach, expect, it, vi } from 'vitest';
import { DocumentRepository } from '../../electron/main/subtitle-studio/document-repository';
import { createTranscriptionTaskService, type TranscriptionTaskServiceOptions } from '../../electron/main/subtitle-studio/transcription/task-service';
import { LocalSubtitleCapabilityLeaseCoordinator, LocalSubtitleInputAuthorizationRegistry,
  LocalSubtitleOutputDirectoryAuthorizationRegistry } from '../../electron/main/subtitle-studio/transcription/native/authorizations';
import { LocalSubtitleBackendResolver } from '../../electron/main/subtitle-studio/transcription/native/backend-resolver';
import { verifyLocalSubtitleRuntimeBundle } from '../../electron/main/subtitle-studio/transcription/native/resource-path';
import type { LocalSubtitleJobBatchRuntime } from '../../electron/main/subtitle-studio/transcription/native/job-manager';
import type { TranscriptionTaskExecutionContext, TranscriptExecutionResult } from '../../electron/main/subtitle-studio/transcription/transcript-executor';
import type { EnqueueTranscriptionRequest } from '../../src/subtitle-studio/transcription/task-contract';
import { createRuntimeFixture } from './transcription/runtimeFixture';
import { createAcceleratorFixture } from './transcription/acceleratorFixture';
import { ASMR_VAD_DEFINITION } from '../../electron/main/speech-resources/engine/asmr-vad-definition';
import { JAPANESE_ASMR_MODEL_ID } from '../../src/subtitle-studio/transcription/japanese-asmr-contract';
import { StudioError } from '../../src/subtitle-studio/domain';
import { LOCAL_SUBTITLE_PRODUCTION_CONTRACT, createLocalSubtitleError } from '../../src/subtitle-studio/transcription/domain';
import { TranslationService } from '../../electron/main/subtitle-studio/translation-service';
import { createAutomaticTranslationCoordinator } from '../../electron/main/subtitle-studio/automatic-translation';
import type { AutomaticTranslationRequest } from '../../src/subtitle-studio/automatic-translation-contract';
import { buildFrozenAutomaticKnowledge } from '../../src/translation-knowledge/automatic-snapshot-contract';
import { knowledgeFixture } from '../translation-knowledge/fixtures';

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const dispose of disposals.splice(0)) await dispose(); });
const ownerA = { webContentsId: 31, ownerSessionId: 'owner-a' };
const ownerB = { webContentsId: 32, ownerSessionId: 'owner-b' };
const config: EnqueueTranscriptionRequest['config'] = { modelId: 'test-model', devicePreference: 'cpu', language: 'en',
  taskMode: 'transcribe', vadEnabled: false, advanced: { beamSize: 5, temperature: 0, vadMinSilenceMs: 500,
    maxCueDurationMs: 7000, maxCueChars: 80, maxLineChars: 40 } };
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };
const automaticRequest = (): AutomaticTranslationRequest => ({ config: { model: { profileId: 'profile', modelKey: 'model', endpoint: 'https://example.invalid/v1', apiFormat: 'chat_completions' }, language: 'ja', instructions: '', contextWindow: 8192, maxOutputTokens: 1024, maxBatchCues: 32 }, apiKey: 'private-task-key' });
async function eventually(predicate: () => boolean) {
  for (let index = 0; index < 100; index++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error('Condition did not occur.');
}

async function fixture(extra: Partial<TranscriptionTaskServiceOptions> = {}, cuda = false) {
  const bundle = await createRuntimeFixture(cuda ? { platform: 'win32' } : {});
  const verified = await verifyLocalSubtitleRuntimeBundle({ environment: bundle.environment, scope: 'server', signatureVerifier: async () => true });
  const inputs = new LocalSubtitleInputAuthorizationRegistry();
  const outputs = new LocalSubtitleOutputDirectoryAuthorizationRegistry();
  const leases = new LocalSubtitleCapabilityLeaseCoordinator(inputs, outputs);
  const repository = new DocumentRepository(path.join(bundle.tempRoot, 'documents'));
  const model = { storage: 'managed' as const, id: config.modelId, absolutePath: path.join(bundle.tempRoot, 'model.bin'), byteSize: 42, sha256: 'a'.repeat(64) };
  const modelResolver = { resolveManagedModel: vi.fn(async (_id: string) => model), resolveManagedVad: vi.fn(async (): Promise<typeof model> => { throw new Error('Unexpected VAD.'); }) };
  const accelerator = cuda ? await createAcceleratorFixture() : undefined;
  const backendResolver = new LocalSubtitleBackendResolver({ verifyServerRuntime: async () => verified,
    ...(accelerator ? { cudaAttestationAvailable: true, resolveCudaAccelerator: async () => accelerator.proof } : {}) });
  const media = { verifyRuntime: vi.fn(async () => ({ runtimeGeneration: verified.runtimeGeneration })),
    bindTaskMediaSelection: vi.fn(), releaseTaskMediaSelection: vi.fn() };
  const transcript = { schemaVersion: 1 as const, source: { displayName: 'speech.wav', durationMs: 5000 },
    model: { engine: 'whisper_cpp' as const, modelId: model.id, modelHash: model.sha256, backend: 'cpu' as const },
    segments: [{ id: 'segment-1', startMs: 0, endMs: 3000, text: 'Hello world.' }] };
  const executor = { beginBatchSlice: vi.fn(() => ({} as LocalSubtitleJobBatchRuntime)),
    execute: vi.fn(async (_context: TranscriptionTaskExecutionContext): Promise<TranscriptExecutionResult> => ({ status: 'transcript_ready',
      transcript, durationMs: 5000, cueSummary: { cueCount: 1, exceedsTargetCount: 0 } })), endBatchSlice: vi.fn() };
  const timers: { callback: () => void; cancelled: boolean }[] = [];
  const scheduleLeaseRenewal = vi.fn((callback: () => void) => { const timer = { callback, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; });
  const options: TranscriptionTaskServiceOptions = { inputs, leases, repository, media, modelResolver, backendResolver, executor, scheduleLeaseRenewal,
    probeRetry: async () => [{ ordinal: 1, streamId: 'fresh-0' }, { ordinal: 2, streamId: 'fresh-1' }], ...extra };
  const service = createTranscriptionTaskService(options);
  let sequence = 0;
  const request = async (owner = ownerA, count = 1, streams = false): Promise<EnqueueTranscriptionRequest> => {
    const files = [];
    for (let index = 0; index < count; index++) {
      const filePath = path.join(bundle.tempRoot, `input-${++sequence}.wav`); await writeFile(filePath, `audio-${sequence}`);
      const input = await inputs.authorize(owner, filePath, ['probe', 'transcribe', 'derive_source_output']);
      files.push({ fileToken: input.fileToken, ...(streams ? { audioStreamId: `audio-${index}` } : {}) });
    }
    return { files, config: structuredClone(config) };
  };
  disposals.push(async () => { await service.shutdown(); service.confirmCleanup(); await bundle.cleanup(); });
  if (accelerator) disposals.push(accelerator.cleanup);
  return { service, inputs, leases, repository, model, modelResolver, backendResolver, media, executor, request, timers, options, transcript };
}

async function asmrQueue(allow = vi.fn(async () => true), extra: Partial<TranscriptionTaskServiceOptions> = {}) {
  const f = await fixture({ lookahead: { durationMs: () => 120_000, allow }, ...extra }, true);
  const vad = { ...f.model, id: ASMR_VAD_DEFINITION.resourceId, byteSize: ASMR_VAD_DEFINITION.byteSize, sha256: ASMR_VAD_DEFINITION.sha256 };
  f.modelResolver.resolveManagedModel.mockResolvedValue({ ...f.model, id: JAPANESE_ASMR_MODEL_ID });
  f.modelResolver.resolveManagedVad.mockResolvedValue(vad);
  const batch = async (count: number, devicePreference: 'cuda' | 'cpu' = 'cuda', owner = ownerA) => {
    const request = await f.request(owner, count, true);
    request.config = { ...request.config, devicePreference, mode: 'japanese_asmr', modelId: JAPANESE_ASMR_MODEL_ID, language: 'ja', vadEnabled: true };
    return request;
  };
  const ready = (): TranscriptExecutionResult => ({ status: 'transcript_ready', durationMs: 5000, cueSummary: { cueCount: 1, exceedsTargetCount: 0 },
    transcript: { ...f.transcript, detectedLanguage: 'ja', model: { ...f.transcript.model, modelId: JAPANESE_ASMR_MODEL_ID, backend: 'cuda' } } });
  return { ...f, allow, batch, ready };
}

it('prepares one adjacent file and preserves FIFO inference, task-owned tracks and document/automation order', async () => {
  const exports: string[] = [];
  const f = await asmrQueue(undefined, { automaticExport: { exportDocument: vi.fn(async (id: string) => { exports.push(id); }) } });
  const first = deferred(), second = deferred();
  const inference: string[] = [];
  f.executor.execute.mockImplementation(async context => {
    context.updateAsmr?.({ stage: 'timing' }, 25);
    await context.preparation?.takeTurn('recognition');
    inference.push(context.taskId);
    context.updateAsmr?.({ stage: 'recognizing', total: 1, done: 0 }, 60);
    context.onRecognitionStarted?.();
    if (inference.length === 1) await first.promise;
    else if (inference.length === 2) await second.promise;
    return f.ready();
  });
  const request = await f.batch(3);
  const { tasks } = await f.service.enqueue(ownerA, { ...request, autoExport: { mode: 'source', format: 'srt',
    order: 'source-first', conflictPolicy: 'indexed' } });
  const ids = tasks.map(task => task.taskId);
  try {
    await eventually(() => f.service.list(ownerA)[1]?.phase?.stage === 'waiting_recognition');
    expect(f.service.list(ownerA).map(task => task.phase?.stage ?? task.status)).toEqual(['recognizing', 'waiting_recognition', 'queued']);
    expect(f.executor.execute).toHaveBeenCalledTimes(2);
    expect(inference).toEqual(ids.slice(0, 1));
    expect(exports).toEqual([]);
    expect(await f.repository.list()).toHaveLength(0);
    expect(f.service.isResourceBusy(ASMR_VAD_DEFINITION.resourceId)).toBe(true);
    expect(f.allow).toHaveBeenCalledWith(ownerA, ids[0], expect.objectContaining({ durationMs: 120_000, backend: 'cuda' }));
    first.resolve();
    await eventually(() => f.service.list(ownerA)[2]?.phase?.stage === 'waiting_recognition');
    expect(inference).toEqual(ids.slice(0, 2));
    expect(exports).toEqual([f.service.list(ownerA)[0]!.documentId]);
    expect(f.executor.execute.mock.calls.map(([c]) => c.audioStreamId)).toEqual(['audio-0', 'audio-1', 'audio-2']);
  } finally { first.resolve(); second.resolve(); }
  await f.service.waitForIdle();
  const completed = f.service.list(ownerA);
  expect(inference).toEqual(ids);
  expect(exports).toEqual(completed.map(task => task.documentId));
  expect(completed.map(task => task.status)).toEqual(['completed', 'completed', 'completed']);
  expect(completed.map(task => task.asmrMetrics?.preparedAhead)).toEqual([false, true, true]);
  expect(f.executor.endBatchSlice).toHaveBeenCalledTimes(3);
  expect(f.media.releaseTaskMediaSelection).toHaveBeenCalledTimes(3);
});

it('promotes an in-flight decode without starting the same task twice', async () => {
  const f = await asmrQueue(), release = deferred(), preparing = deferred();
  f.executor.execute.mockImplementation(async context => {
    if (!context.preparation) { context.onRecognitionStarted?.(); await release.promise; }
    else { await preparing.promise; await context.preparation.takeTurn('recognition'); }
    return { status: 'no_content' };
  });
  await f.service.enqueue(ownerA, await f.batch(2));
  try {
    await eventually(() => f.executor.execute.mock.calls.length === 2);
    const context = f.executor.execute.mock.calls[1]![0];
    expect(context.preparation?.inBackground()).toBe(true);
    release.resolve();
    await eventually(() => context.preparation?.inBackground() === false);
    expect(f.service.list(ownerA)[1]!.status).toBe('preparing_media');
  } finally { release.resolve(); preparing.resolve(); }
  await f.service.waitForIdle();
  expect(f.executor.execute).toHaveBeenCalledTimes(2);
  expect(f.service.list(ownerA).map(item => item.status)).toEqual(['no_content', 'no_content']);
});

it.each(['cancel-a', 'cancel-b', 'change-source', 'change-model', 'release', 'shutdown'] as const)(
  'joins both sides of an ASMR handoff on %s', async scenario => {
    const first = deferred(), f = await asmrQueue();
    const recognized: string[] = [];
    f.executor.execute.mockImplementation(async context => {
      if (context.preparation) {
        context.updateAsmr?.({ stage: 'timing' }, 50);
        await context.preparation.takeTurn('recognition');
      } else {
        context.onRecognitionStarted?.();
        await first.promise;
      }
      if (context.signal.aborted) return { status: 'cancelled' };
      recognized.push(context.taskId);
      return { status: 'no_content' };
    });
    const request = await f.batch(2);
    const { tasks } = await f.service.enqueue(ownerA, request);
    const a = tasks[0]!.taskId, b = tasks[1]!.taskId;
    let closing: Promise<void> | undefined;
    try {
      await eventually(() => f.service.list(ownerA)[1]?.phase?.stage === 'waiting_recognition');
      expect(() => f.service.cancel(ownerB, b)).toThrow('access_denied');
      if (scenario === 'cancel-a') f.service.cancel(ownerA, a);
      if (scenario === 'cancel-b') {
        f.service.cancel(ownerA, b);
        await eventually(() => f.service.list(ownerA)[1]?.status === 'cancelled');
        expect(f.executor.execute.mock.calls[0]![0].signal.aborted).toBe(false);
        await expect(f.inputs.resolveTaskLease(ownerA, b, 'transcribe')).rejects.toBeDefined();
      }
      if (scenario === 'change-source') {
        const input = await f.inputs.resolveTaskLease(ownerA, b, 'transcribe');
        await writeFile(input.filePath, 'replaced after timing');
      }
      if (scenario === 'change-model') f.modelResolver.resolveManagedModel.mockResolvedValue({ ...f.model,
        id: JAPANESE_ASMR_MODEL_ID, sha256: 'b'.repeat(64) });
      if (scenario === 'release' || scenario === 'shutdown') {
        closing = scenario === 'release' ? f.service.releaseOwner(ownerA) : f.service.shutdown();
        expect(f.executor.execute.mock.calls.map(([context]) => context.signal.aborted)).toEqual([true, true]);
      }
    } finally { first.resolve(); }
    await closing;
    await f.service.waitForIdle();
    expect(recognized).toEqual(closing ? [] : [scenario === 'cancel-a' ? b : a]);
    if (!closing) {
      const summaries = f.service.list(ownerA);
      expect(summaries.map(task => task.status)).toEqual(scenario === 'cancel-a' ? ['cancelled', 'no_content']
        : ['no_content', scenario === 'cancel-b' ? 'cancelled' : 'failed']);
      if (scenario === 'change-model') expect(summaries[1]?.error?.code).toBe('model_corrupt');
    }
    expect(f.executor.endBatchSlice).toHaveBeenCalledTimes(2);
    expect(f.media.releaseTaskMediaSelection).toHaveBeenCalledTimes(2);
    expect(await f.repository.list()).toHaveLength(0);
  });

it.each(['cpu', 'separate-batches', 'denied', 'budget-failed', 'late-budget'] as const)(
  'leaves the next task serial when lookahead is unavailable (%s)', async scenario => {
    const gate = deferred(), budget = deferred();
    const f = await asmrQueue(vi.fn(async () => {
      if (scenario === 'budget-failed') throw new Error('volume unavailable');
      if (scenario === 'late-budget') { await budget.promise; return true; }
      return scenario !== 'denied';
    }));
    f.executor.execute.mockImplementation(async context => {
      if (context.audioStreamId === 'audio-0') {
        context.onRecognitionStarted?.();
        await gate.promise;
      }
      return { status: 'no_content' };
    });
    const split = scenario === 'separate-batches';
    await f.service.enqueue(ownerA, await f.batch(split ? 1 : 2, scenario === 'cpu' ? 'cpu' : 'cuda'));
    try {
      if (split) await f.service.enqueue(ownerB, await f.batch(1, 'cuda', ownerB));
      await eventually(() => f.executor.execute.mock.calls.length > 0);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(f.executor.execute).toHaveBeenCalledOnce();
      expect(f.allow).toHaveBeenCalledTimes(split || scenario === 'cpu' ? 0 : 1);
      gate.resolve();
      await eventually(() => f.executor.execute.mock.calls.length === 2);
    } finally { gate.resolve(); budget.resolve(); }
    await f.service.waitForIdle();
    expect(f.executor.execute).toHaveBeenCalledTimes(2);
    expect(f.executor.execute.mock.calls[1]![0].preparation).toBeUndefined();
  });

it('keeps queued leases, renewals and document source bindings valid after external metadata changes', async () => {
  const f = await fixture(), request = await f.request(ownerA, 2);
  const paths = await Promise.all(request.files.map(file => f.inputs.resolveDraft(ownerA, file.fileToken, 'transcribe').then(input => input.filePath)));
  paths.forEach(touchSourceMetadata);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  f.executor.execute.mockImplementationOnce(async () => {
    await gate;
    return { status: 'transcript_ready', transcript: f.transcript, durationMs: 5000, cueSummary: { cueCount: 1, exceedsTargetCount: 0 } };
  });
  const admission = await f.service.enqueue(ownerA, request);
  try {
    await eventually(() => f.executor.execute.mock.calls.length === 1);
    paths.forEach(touchSourceMetadata);
    for (const [index, task] of admission.tasks.entries()) {
      await f.inputs.renewTaskLease(ownerA, task.taskId);
      await f.inputs.resolveTaskSourceOutputDirectory(ownerA, task.taskId, request.files[index].fileToken);
    }
  } finally { release(); }
  await f.service.waitForIdle();
  const tasks = f.service.list(ownerA);
  expect(tasks.map(task => task.status)).toEqual(['completed', 'completed']);
  for (const task of tasks) expect(await new SourceLocationService(f.repository).get(task.documentId!)).toEqual({ status: 'ready', origin: 'input' });
});

it('publishes documents that remember the audio track each file is transcribed from', async () => {
  const describeAudioTrack = vi.fn((_owner: unknown, _fileToken: string, audioStreamId?: string) => audioStreamId === 'audio-1' ? { ordinal: 2, language: 'ja', title: 'Interpretation' } : { ordinal: 1 });
  const f = await fixture({ describeAudioTrack }), request = await f.request(ownerA, 2, true);
  await f.service.enqueue(ownerA, request);
  await f.service.waitForIdle();
  expect(describeAudioTrack.mock.calls.map(([, fileToken, stream]) => [fileToken, stream])).toEqual(request.files.map(file => [file.fileToken, file.audioStreamId]));
  const documents = await Promise.all(f.service.list(ownerA).map(task => f.repository.read(task.documentId!)));
  expect(documents.map(doc => doc.origin.format === 'media' && doc.origin.audioTrack)).toEqual([{ ordinal: 1 }, { ordinal: 2, language: 'ja', title: 'Interpretation' }]);
  // Without a description (an earlier probe that is gone) nothing is remembered.
  const plain = await fixture({ describeAudioTrack: () => undefined });
  await plain.service.enqueue(ownerA, await plain.request(ownerA));
  await plain.service.waitForIdle();
  const [task] = plain.service.list(ownerA);
  expect((await plain.repository.read(task.documentId!)).origin).not.toHaveProperty('audioTrack');
});

it('rejects duplicate source objects authorized on either side of a metadata update', async () => {
  const f = await fixture(), request = await f.request(ownerA);
  const input = await f.inputs.resolveDraft(ownerA, request.files[0].fileToken, 'transcribe');
  touchSourceMetadata(input.filePath);
  const second = await f.inputs.authorize(ownerA, input.filePath, ['probe', 'transcribe', 'derive_source_output']);
  request.files.push({ fileToken: second.fileToken });
  await expect(f.service.enqueue(ownerA, request)).rejects.toThrow('invalid_input');
  expect(f.service.list(ownerA)).toEqual([]);
});

it('admits bounded media capabilities and sequentially publishes complete documents without output authority', async () => {
  const f = await fixture(), request = await f.request(ownerA, 2, true);
  const admission = await f.service.enqueue(ownerA, request);
  await f.service.waitForIdle();
  const tasks = f.service.list(ownerA);
  expect(tasks.map(task => task.status)).toEqual(['completed', 'completed']);
  expect(await f.repository.list()).toHaveLength(2);
  expect(f.executor.execute).toHaveBeenCalledTimes(2);
  for (const [context] of f.executor.execute.mock.calls) {
    expect(Object.isFrozen(context.config)).toBe(true);
    expect(Object.isFrozen(context.config.inference.advanced)).toBe(true);
    expect(context.config).not.toHaveProperty('output'); expect(context.config).not.toHaveProperty('postAction');
  }
  expect(f.media.bindTaskMediaSelection).toHaveBeenCalledTimes(2);
  expect(f.media.releaseTaskMediaSelection).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(tasks)).not.toContain(request.files[0]!.fileToken);
  expect(JSON.stringify(tasks)).not.toContain('absolutePath');
  const document = await f.repository.read(tasks[0]!.documentId!);
  expect(document.origin.format).toBe('media'); expect(document.cues[0]!.source.plain).toBe('Hello world.');
  await expect(f.inputs.resolveTaskLease(ownerA, admission.tasks[0]!.taskId, 'transcribe')).rejects.toBeDefined();
  expect(f.service.isResourceBusy(config.modelId)).toBe(false);
});

it('freezes the audio type into the task snapshot and names it on the task, leaving standard tasks unchanged', async () => {
  const f = await fixture();
  const vad = { storage: 'managed' as const, id: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.id, absolutePath: path.join(path.dirname(f.model.absolutePath), 'vad.bin'),
    byteSize: 885_098, sha256: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.sha256 };
  f.modelResolver.resolveManagedVad.mockImplementation(async () => vad);
  const profiled = await f.request(), standard = await f.request();
  profiled.config = { ...profiled.config, vadEnabled: true, advanced: { ...profiled.config.advanced, audioProfile: 'noisy_music_v1' } };
  standard.config = { ...standard.config, vadEnabled: true };
  const [first, second] = [await f.service.enqueue(ownerA, profiled), await f.service.enqueue(ownerA, standard)];
  expect(first.tasks[0]).toMatchObject({ audioProfile: 'noisy_music_v1' }); expect(second.tasks[0]).not.toHaveProperty('audioProfile');
  await f.service.waitForIdle();
  const [profiledContext, standardContext] = f.executor.execute.mock.calls.map(([context]) => context);
  expect(profiledContext!.config.inference).toMatchObject({ vad: { enabled: true }, advanced: { audioProfile: 'noisy_music_v1' } });
  expect(Object.isFrozen(profiledContext!.config.inference.advanced)).toBe(true);
  expect(standardContext!.config.inference.advanced).not.toHaveProperty('audioProfile');
  expect(f.service.list(ownerA).map(task => [task.status, task.audioProfile])).toEqual([['completed', 'noisy_music_v1'], ['completed', undefined]]);
  // The contract refuses a profile without voice detection before anything is admitted.
  const refused = await f.request();
  refused.config = { ...refused.config, advanced: { ...refused.config.advanced, audioProfile: 'quiet_whisper_v1' } };
  await expect(f.service.enqueue(ownerA, refused)).rejects.toThrow('invalid_input');
  expect(f.executor.execute).toHaveBeenCalledTimes(2);
});

it('refuses what a model cannot do before resolving anything, and admits the same model used as it can be', async () => {
  const f = await fixture();
  f.modelResolver.resolveManagedModel.mockImplementation(async (id: string) => ({ ...f.model, id }));
  // Recognize-only models (even in their own language, without a hint), and English output from the fast model.
  for (const change of [{ modelId: 'anime-whisper-q8_0', language: 'ja' }, { modelId: 'belle-large-v3-turbo-zh', language: 'zh' },
    { modelId: 'large-v3-turbo-q8_0', taskMode: 'translate_to_english' as const }]) {
    const request = await f.request();
    request.config = { ...request.config, ...change };
    await expect(f.service.enqueue(ownerA, request)).rejects.toMatchObject({ code: 'invalid_input' });
  }
  expect(f.modelResolver.resolveManagedModel).not.toHaveBeenCalled();
  expect(f.service.list(ownerA)).toEqual([]);
  const fast = await f.request();
  fast.config = { ...fast.config, modelId: 'large-v3-turbo-q8_0', language: 'ja', advanced: { ...fast.config.advanced, initialPrompt: '人名' } };
  const admitted = await f.service.enqueue(ownerA, fast);
  expect(admitted.tasks.map(task => task.modelId)).toEqual(['large-v3-turbo-q8_0']);
  await f.service.waitForIdle();
  expect(f.executor.execute.mock.calls[0]![0].config).toMatchObject({ model: { modelId: 'large-v3-turbo-q8_0' }, taskMode: 'transcribe', language: 'ja',
    inference: { advanced: { initialPrompt: '人名' } } });
});

it('finishes an empty result, releases all references and continues the queue without creating an empty document or translating it', async () => {
  const f = await fixture(), handoff = vi.fn(async (_documentId: string) => ({ taskId: '00000000-0000-4000-8000-000000000001' }));
  const release = vi.fn();
  Object.assign(f.options, { automaticTranslation: { handoff },
    automaticKnowledge: { capture: vi.fn(async () => ({ snapshot: automaticKnowledgeSnapshot(), release })) } });
  f.executor.execute.mockResolvedValueOnce({ status: 'no_content', durationMs: 5000 });
  const request = { ...await f.request(ownerA, 2, true), autoTranslation: automaticKnowledgeRequest() };
  await f.service.enqueue(ownerA, request); await f.service.waitForIdle();
  const tasks = f.service.list(ownerA);
  expect(tasks.map(task => task.status)).toEqual(['no_content', 'completed']);
  expect(tasks[0]).toMatchObject({ progress: 100, durationMs: 5000 });
  expect(tasks[0].documentId).toBeUndefined(); expect(tasks[0].error).toBeUndefined();
  expect(tasks[0].automaticTranslation).toBeUndefined(); expect(tasks[0].documentDurability).toBeUndefined();
  expect(await f.repository.list()).toHaveLength(1); expect(handoff).toHaveBeenCalledOnce();
  expect(handoff.mock.calls[0][0]).toBe(tasks[1].documentId); expect(release).toHaveBeenCalledOnce();
  expect(f.media.releaseTaskMediaSelection).toHaveBeenCalledTimes(2);
  await expect(f.inputs.resolveTaskLease(ownerA, tasks[0].taskId, 'transcribe')).rejects.toBeDefined();
  expect(f.service.isResourceBusy(config.modelId)).toBe(false);
  expect(f.service.cancel(ownerA, tasks[0].taskId).status).toBe('no_content');
  f.service.remove(ownerA, tasks[0].taskId); expect(f.service.list(ownerA)).toHaveLength(1);
});

it.each(['batch', 'binding', 'cancel'] as const)('keeps %s cleanup or cancellation authoritative over an empty transcription', async kind => {
  const f = await fixture(), release = vi.fn(), handoff = vi.fn();
  Object.assign(f.options, { automaticTranslation: { handoff },
    automaticKnowledge: { capture: vi.fn(async () => ({ snapshot: automaticKnowledgeSnapshot(), release })) } });
  f.executor.execute.mockResolvedValueOnce({ status: 'no_content', durationMs: 5000 });
  if (kind === 'binding') f.media.releaseTaskMediaSelection.mockImplementationOnce(() => { throw new Error('binding cleanup failed'); });
  if (kind === 'batch') f.executor.endBatchSlice.mockImplementationOnce(() => { throw new Error('batch cleanup failed'); });
  if (kind === 'cancel') f.executor.endBatchSlice.mockImplementationOnce(() => {
    f.service.cancel(ownerA, f.service.list(ownerA)[0].taskId);
  });
  await f.service.enqueue(ownerA, { ...await f.request(ownerA, 1, true), autoTranslation: automaticKnowledgeRequest() });
  await f.service.waitForIdle();
  const task = f.service.list(ownerA)[0];
  expect(task.status).toBe(kind === 'cancel' ? 'cancelled' : 'failed');
  if (kind !== 'cancel') expect(task).toMatchObject({ error: { code: 'cleanup_failed' }, cleanupPending: true });
  expect(task.documentId).toBeUndefined(); expect(task.automaticTranslation).toBeUndefined();
  expect(await f.repository.list()).toEqual([]); expect(handoff).not.toHaveBeenCalled(); expect(release).toHaveBeenCalledOnce();
});

it('hands two real published intents to one real translation service with one task each and no credentials in summaries', async () => {
  const f = await fixture();
  const send = vi.fn(async (request: import('../../electron/main/ai/model-runtime-client').ModelRuntimeTextRequest) => ({ apiFormat: request.model.apiFormat, content: JSON.stringify({ items: JSON.parse(request.messages[1].content).items.map((item: { id: string; text: string }) => ({ ...item, text: `Translated ${item.text}` })) }), finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }));
  const translation = new TranslationService(f.repository, send), automatic = createAutomaticTranslationCoordinator({ repository: f.repository, translation });
  Object.assign(f.options, { automaticTranslation: automatic });
  try {
    await automatic.initialize(); const request = { ...await f.request(ownerA, 2), autoTranslation: automaticRequest() };
    await f.service.enqueue(ownerA, request); await f.service.waitForIdle();
    const tasks = f.service.list(ownerA); expect(tasks.map(task => task.status)).toEqual(['completed', 'completed']);
    for (const task of tasks) {
      expect(task.automaticTranslation?.status).toBe('admitted'); await translation.settled(task.automaticTranslation!.taskId!);
      const snapshot = await f.repository.readSnapshot(task.documentId!);
      expect(snapshot.automaticTranslation).toMatchObject({ state: 'admitted', sourceTaskId: task.taskId, translationTaskId: task.automaticTranslation!.taskId });
      expect(snapshot.tasks).toHaveLength(1); expect(snapshot.tasks[0].status).toBe('completed');
      expect(JSON.stringify(snapshot)).not.toContain(request.autoTranslation.apiKey);
    }
    expect(send).toHaveBeenCalledTimes(2); expect(JSON.stringify(tasks)).not.toContain(request.autoTranslation.apiKey);
  } finally { await automatic.shutdown(); await translation.dispose(); }
});
it('keeps successful ASR publication when automatic handoff fails and clears automatic plans on cancellation', async () => {
  const f = await fixture(), handoff = vi.fn(async () => { throw new Error('controlled handoff failure'); }); Object.assign(f.options, { automaticTranslation: { handoff } });
  await f.service.enqueue(ownerA, { ...await f.request(), autoTranslation: automaticRequest() }); await f.service.waitForIdle();
  const completed = f.service.list(ownerA)[0]; expect(completed).toMatchObject({ status: 'completed', automaticTranslation: { status: 'needs_configuration' } });
  expect((await f.repository.readSnapshot(completed.documentId!)).automaticTranslation?.state).toBe('pending');
  f.executor.execute.mockResolvedValueOnce({ status: 'cancelled' });
  await f.service.enqueue(ownerA, { ...await f.request(), autoTranslation: automaticRequest() }); await f.service.waitForIdle();
  expect(f.service.list(ownerA)[1]).toMatchObject({ status: 'cancelled' }); expect(f.service.list(ownerA)[1].automaticTranslation).toBeUndefined();
  expect(handoff).toHaveBeenCalledOnce(); expect(await f.repository.list()).toHaveLength(1);
});
it('rejects enabled automatic translation without a coordinator before creating input leases', async () => {
  const f = await fixture(), request = { ...await f.request(), autoTranslation: automaticRequest() };
  await expect(f.service.enqueue(ownerA, request)).rejects.toMatchObject({ code: 'needs_configuration' });
  expect(f.executor.execute).not.toHaveBeenCalled(); expect(f.service.list(ownerA)).toEqual([]);
  await expect(f.inputs.resolveDraft(ownerA, request.files[0].fileToken, 'transcribe')).resolves.toBeDefined();
});

const automaticKnowledgeRequest = (): AutomaticTranslationRequest => ({ ...automaticRequest(), knowledge: {
  knowledgeGeneration: 1,
  selection: { version: 2, languagePair: { source: 'en', target: 'ja' }, collectionIds: [], disabledEntryIds: [] },
} });
const automaticKnowledgeSnapshot = () => buildFrozenAutomaticKnowledge({
  generation: 1, data: knowledgeFixture(),
}, automaticKnowledgeRequest().knowledge!);

it('rejects automatic knowledge without capture support before any native admission instead of dropping its selection', async () => {
  const f = await fixture(), handoff = vi.fn(); Object.assign(f.options, { automaticTranslation: { handoff } });
  const request = { ...await f.request(), autoTranslation: automaticKnowledgeRequest() };
  await expect(f.service.enqueue(ownerA, request)).rejects.toMatchObject({ code: 'unsupported_feature' });
  expect(f.modelResolver.resolveManagedModel).not.toHaveBeenCalled(); expect(f.media.verifyRuntime).not.toHaveBeenCalled();
  expect(f.executor.execute).not.toHaveBeenCalled(); expect(handoff).not.toHaveBeenCalled();
  await expect(f.inputs.resolveDraft(ownerA, request.files[0].fileToken, 'transcribe')).resolves.toBeDefined();
});

it('rejects a forged non-English knowledge source for English ASR output before capture or native work', async () => {
  const f = await fixture(), capture = vi.fn(), handoff = vi.fn(), automatic = automaticKnowledgeRequest();
  automatic.knowledge!.selection.languagePair.source = 'ja';
  Object.assign(f.options, { automaticTranslation: { handoff }, automaticKnowledge: { capture } });
  const request = { ...await f.request(), config: { ...config, taskMode: 'translate_to_english' as const }, autoTranslation: automatic };
  await expect(f.service.enqueue(ownerA, request)).rejects.toMatchObject({ code: 'invalid_input' });
  expect(capture).not.toHaveBeenCalled(); expect(f.modelResolver.resolveManagedModel).not.toHaveBeenCalled();
  expect(f.media.verifyRuntime).not.toHaveBeenCalled(); expect(f.executor.execute).not.toHaveBeenCalled();
});

it('rejects a failed knowledge capture before native authorities and retains reusable input drafts', async () => {
  const f = await fixture(), capture = vi.fn(async () => { throw new StudioError('revision_conflict'); }), handoff = vi.fn();
  Object.assign(f.options, { automaticTranslation: { handoff }, automaticKnowledge: { capture } });
  const request = { ...await f.request(), autoTranslation: automaticKnowledgeRequest() };
  await expect(f.service.enqueue(ownerA, request)).rejects.toMatchObject({ code: 'revision_conflict' });
  expect(capture).toHaveBeenCalledOnce(); expect(f.modelResolver.resolveManagedModel).not.toHaveBeenCalled();
  expect(f.media.verifyRuntime).not.toHaveBeenCalled(); expect(f.executor.execute).not.toHaveBeenCalled();
  expect(handoff).not.toHaveBeenCalled(); expect(await f.repository.list()).toEqual([]);
  await expect(f.inputs.resolveDraft(ownerA, request.files[0].fileToken, 'transcribe')).resolves.toBeDefined();
});

it('captures once before native admission and holds the batch reference until every document has its durable intent', async () => {
  const f = await fixture(), snapshot = automaticKnowledgeSnapshot(), release = vi.fn(), gate = deferred();
  const capture = vi.fn(async () => ({ snapshot, release }));
  const handoff = vi.fn(async (documentId: string) => {
    expect((await f.repository.readSnapshot(documentId)).automaticTranslation?.knowledge).toEqual(snapshot);
    return { taskId: '00000000-0000-4000-8000-000000000001' };
  });
  Object.assign(f.options, { automaticTranslation: { handoff }, automaticKnowledge: { capture } });
  f.modelResolver.resolveManagedModel.mockImplementationOnce(async () => {
    expect(capture).toHaveBeenCalledOnce(); expect(release).not.toHaveBeenCalled(); return f.model;
  });
  const transcriptResult = { status: 'transcript_ready' as const, transcript: f.transcript, cueSummary: { cueCount: 1, exceedsTargetCount: 0 } };
  f.executor.execute.mockImplementationOnce(async () => transcriptResult)
    .mockImplementationOnce(async () => { await gate.promise; return transcriptResult; });
  const admission = await f.service.enqueue(ownerA, { ...await f.request(ownerA, 2), autoTranslation: automaticKnowledgeRequest() });
  await eventually(() => f.executor.execute.mock.calls.length === 2);
  expect(release).not.toHaveBeenCalled(); expect(handoff).toHaveBeenCalledOnce();
  const first = f.service.list(ownerA)[0];
  expect((await f.repository.readSnapshot(first.documentId!)).automaticTranslation?.knowledge).toMatchObject({ digest: snapshot.digest });
  gate.resolve(); await f.service.waitForIdle();
  expect(release).toHaveBeenCalledOnce(); expect(capture).toHaveBeenCalledOnce(); expect(handoff).toHaveBeenCalledTimes(2);
  for (const task of f.service.list(ownerA)) {
    const saved = await f.repository.readSnapshot(task.documentId!);
    expect(saved.automaticTranslation).toMatchObject({ sourceTaskId: task.taskId, knowledge: snapshot });
    expect(JSON.stringify(saved)).not.toContain(automaticKnowledgeRequest().apiKey);
  }
  await f.service.releaseOwner(ownerA); expect(release).toHaveBeenCalledOnce();
  expect(admission.tasks).toHaveLength(2);
});

it('releases the shared knowledge reference after queued and executing tasks cancel without publishing', async () => {
  const f = await fixture(), release = vi.fn(), gate = deferred(), handoff = vi.fn();
  Object.assign(f.options, { automaticTranslation: { handoff }, automaticKnowledge: { capture: vi.fn(async () => ({ snapshot: automaticKnowledgeSnapshot(), release })) } });
  f.executor.execute.mockImplementationOnce(async () => { await gate.promise; return { status: 'cancelled' }; });
  const admission = await f.service.enqueue(ownerA, { ...await f.request(ownerA, 2), autoTranslation: automaticKnowledgeRequest() });
  await eventually(() => f.executor.execute.mock.calls.length === 1);
  f.service.cancel(ownerA, admission.tasks[1].taskId); expect(release).not.toHaveBeenCalled();
  f.service.cancel(ownerA, admission.tasks[0].taskId); expect(release).not.toHaveBeenCalled();
  gate.resolve(); await f.service.waitForIdle();
  expect(release).toHaveBeenCalledOnce(); expect(handoff).not.toHaveBeenCalled(); expect(await f.repository.list()).toEqual([]);
});

it('joins an in-flight capture during shutdown and releases its late lease without starting native work', async () => {
  const f = await fixture(), release = vi.fn(), gate = deferred();
  const capture = vi.fn(async () => { await gate.promise; return { snapshot: automaticKnowledgeSnapshot(), release }; });
  Object.assign(f.options, { automaticTranslation: { handoff: vi.fn() }, automaticKnowledge: { capture } });
  const pending = f.service.enqueue(ownerA, { ...await f.request(), autoTranslation: automaticKnowledgeRequest() });
  const rejected = expect(pending).rejects.toMatchObject({ code: 'access_denied' });
  let stopped = false; const shutdown = f.service.shutdown().then(() => { stopped = true; });
  await Promise.resolve(); expect(stopped).toBe(false); expect(release).not.toHaveBeenCalled();
  gate.resolve(); await rejected; await shutdown;
  expect(release).toHaveBeenCalledOnce(); expect(f.modelResolver.resolveManagedModel).not.toHaveBeenCalled();
  expect(f.media.verifyRuntime).not.toHaveBeenCalled(); expect(f.executor.execute).not.toHaveBeenCalled();
});

it('releases captured knowledge when later native admission fails', async () => {
  const f = await fixture(), release = vi.fn();
  Object.assign(f.options, { automaticTranslation: { handoff: vi.fn() }, automaticKnowledge: { capture: vi.fn(async () => ({ snapshot: automaticKnowledgeSnapshot(), release })) } });
  f.media.bindTaskMediaSelection.mockImplementationOnce(() => { throw new StudioError('invalid_input'); });
  await expect(f.service.enqueue(ownerA, { ...await f.request(ownerA, 2, true), autoTranslation: automaticKnowledgeRequest() })).rejects.toMatchObject({ code: 'invalid_input' });
  expect(release).toHaveBeenCalledOnce(); expect(f.executor.execute).not.toHaveBeenCalled();
  expect(f.service.list(ownerA)).toEqual([]); expect(await f.repository.list()).toEqual([]);
});

it('transfers knowledge before a delayed handoff and joins a late owner release without revoking the committed intent', async () => {
  const f = await fixture(), release = vi.fn(), gate = deferred(), snapshot = automaticKnowledgeSnapshot();
  const handoff = vi.fn(async (documentId: string) => {
    expect(release).toHaveBeenCalledOnce();
    expect((await f.repository.readSnapshot(documentId)).automaticTranslation?.knowledge).toEqual(snapshot);
    await gate.promise; return { taskId: '00000000-0000-4000-8000-000000000001' };
  });
  Object.assign(f.options, { automaticTranslation: { handoff }, automaticKnowledge: { capture: vi.fn(async () => ({ snapshot, release })) } });
  let released: Promise<void> | undefined, joined = false;
  const unsubscribe = f.repository.subscribe(() => { released = f.service.releaseOwner(ownerA).then(() => { joined = true; }); });
  try {
    await f.service.enqueue(ownerA, { ...await f.request(), autoTranslation: automaticKnowledgeRequest() });
    await eventually(() => handoff.mock.calls.length === 1); expect(joined).toBe(false);
    gate.resolve(); await f.service.waitForIdle(); await released;
    expect(joined).toBe(true); expect(release).toHaveBeenCalledOnce();
    const documents = await f.repository.list(); expect(documents).toHaveLength(1);
    expect((await f.repository.readSnapshot(documents[0].id)).automaticTranslation?.knowledge).toEqual(snapshot);
  } finally { gate.resolve(); unsubscribe(); }
});

it('shows a knowledge conflict as automatic translation needing attention while retaining the successful transcription', async () => {
  const f = await fixture(), data = knowledgeFixture(), release = vi.fn(), automatic = automaticKnowledgeRequest();
  automatic.config.language = 'zh-Hans'; automatic.knowledge!.selection.languagePair.target = 'zh-Hans';
  automatic.knowledge!.selection.collectionIds = [data.collections[0].id];
  const term = data.entries.find(entry => entry.kind === 'term')!;
  term.enabled = true; if (term.kind === 'term') term.payload.strength = 'required';
  const conflicting = { ...structuredClone(term), id: '50000000-0000-4000-8000-000000000011', payload: { ...term.payload, target: '检查站' } };
  data.entries.push(conflicting);
  const snapshot = buildFrozenAutomaticKnowledge({ generation: 1, data }, automatic.knowledge!);
  f.transcript.segments[0].text = 'We reached the checkpoint.';
  const send = vi.fn(), translation = new TranslationService(f.repository, send);
  const coordinator = createAutomaticTranslationCoordinator({ repository: f.repository, translation });
  Object.assign(f.options, { automaticTranslation: coordinator, automaticKnowledge: { capture: vi.fn(async () => ({ snapshot, release })) } });
  try {
    await coordinator.initialize(); await f.service.enqueue(ownerA, { ...await f.request(), autoTranslation: automatic }); await f.service.waitForIdle();
    const task = f.service.list(ownerA)[0], saved = await f.repository.readSnapshot(task.documentId!);
    expect(task).toMatchObject({ status: 'completed', automaticTranslation: { status: 'needs_configuration', taskId: saved.tasks[0].id } });
    expect(saved.tasks[0]).toMatchObject({ status: 'failed', attempts: 0, translation: { error: 'knowledge_check_failed' } });
    expect(saved.document.cues[0].source.plain).toBe('We reached the checkpoint.');
    expect(saved.automaticTranslation?.knowledge).toEqual(snapshot); expect(send).not.toHaveBeenCalled(); expect(release).toHaveBeenCalledOnce();
  } finally { await coordinator.shutdown(); await translation.dispose(); }
});

it('claims FIFO before await even when the later owner finishes admission first', async () => {
  const f = await fixture(), a = await f.request(), b = await f.request(ownerB), gate = deferred();
  f.modelResolver.resolveManagedModel.mockImplementationOnce(async () => { await gate.promise; return f.model; });
  const first = f.service.enqueue(ownerA, a);
  await f.service.enqueue(ownerB, b);
  expect(f.executor.execute).not.toHaveBeenCalled();
  gate.resolve(); await first; await f.service.waitForIdle();
  expect(f.executor.execute.mock.calls.map(([context]) => context.owner)).toEqual([ownerA, ownerB]);
});

it('skips a released pending admission without blocking another owner and joins late work', async () => {
  const f = await fixture(), a = await f.request(), b = await f.request(ownerB), gate = deferred();
  f.modelResolver.resolveManagedModel.mockImplementationOnce(async () => { await gate.promise; return f.model; });
  const first = f.service.enqueue(ownerA, a); void first.catch(() => undefined);
  await f.service.enqueue(ownerB, b);
  const released = f.service.releaseOwner(ownerA);
  let joined = false; void released.then(() => { joined = true; });
  await f.service.waitForIdle(ownerB);
  expect(joined).toBe(false); expect(f.executor.execute.mock.calls.map(([context]) => context.owner)).toEqual([ownerB]);
  gate.resolve(); await expect(first).rejects.toMatchObject({ code: 'access_denied' }); await released;
  expect(() => f.service.list(ownerA)).toThrow(StudioError);
});

it('rolls back every input and selection when one file cannot be bound', async () => {
  const f = await fixture(), request = await f.request(ownerA, 2, true);
  f.media.bindTaskMediaSelection.mockImplementationOnce(() => undefined).mockImplementationOnce(() => { throw new StudioError('invalid_input'); });
  await expect(f.service.enqueue(ownerA, request)).rejects.toMatchObject({ code: 'invalid_input' });
  expect(f.service.list(ownerA)).toEqual([]); expect(f.executor.execute).not.toHaveBeenCalled();
  expect(f.media.releaseTaskMediaSelection).toHaveBeenCalledTimes(2);
  for (const file of request.files) await expect(f.inputs.resolveDraft(ownerA, file.fileToken, 'transcribe')).resolves.toBeDefined();
  expect(f.service.isResourceBusy(config.modelId)).toBe(false);
});

it('rejects unbranded backend proof before input leases or execution', async () => {
  const f = await fixture(), request = await f.request();
  const real = await f.backendResolver.resolveBackend({ model: f.model, devicePreference: 'cpu',
    admittedRuntimeGeneration: (await f.media.verifyRuntime()).runtimeGeneration });
  vi.spyOn(f.backendResolver, 'resolveBackend').mockResolvedValue({ ...real });
  await expect(f.service.enqueue(ownerA, request)).rejects.toMatchObject({ code: 'invalid_input' });
  expect(f.executor.execute).not.toHaveBeenCalled();
  await expect(f.inputs.resolveDraft(ownerA, request.files[0]!.fileToken, 'transcribe')).resolves.toBeDefined();
});

it('revalidates managed identity at execution and never publishes if it changed', async () => {
  const f = await fixture(), request = await f.request();
  f.modelResolver.resolveManagedModel.mockResolvedValueOnce(f.model).mockResolvedValue({ ...f.model, sha256: 'b'.repeat(64) });
  await f.service.enqueue(ownerA, request); await f.service.waitForIdle();
  expect(f.service.list(ownerA)[0]).toMatchObject({ status: 'failed', error: { code: 'model_corrupt' } });
  expect(f.executor.execute).not.toHaveBeenCalled(); expect(await f.repository.list()).toEqual([]);
});

it('fences active cancellation, cancels a queued sibling, and prevents document publication', async () => {
  const f = await fixture(), gate = deferred();
  f.executor.execute.mockImplementation(async context => { await gate.promise;
    expect(context.signal.aborted).toBe(true); return { status: 'cancelled' }; });
  const admission = await f.service.enqueue(ownerA, await f.request(ownerA, 2));
  await eventually(() => f.executor.execute.mock.calls.length === 1);
  expect(() => f.service.remove(ownerA, admission.tasks[0]!.taskId)).toThrow(StudioError);
  expect(() => f.service.cancel(ownerB, admission.tasks[0]!.taskId)).toThrow(StudioError);
  f.service.cancel(ownerA, admission.tasks[0]!.taskId); f.service.cancel(ownerA, admission.tasks[1]!.taskId);
  gate.resolve(); await f.service.waitForIdle();
  expect(f.service.list(ownerA).map(task => task.status)).toEqual(['cancelled', 'cancelled']);
  expect(f.executor.execute).toHaveBeenCalledTimes(1); expect(await f.repository.list()).toEqual([]);
  for (const task of admission.tasks) f.service.remove(ownerA, task.taskId);
  expect(f.service.list(ownerA)).toEqual([]);
});

it('keeps completed document receipts when owner release arrives after publication', async () => {
  const f = await fixture();
  let release: Promise<void> | undefined;
  const unsubscribe = f.repository.subscribe(() => { release = f.service.releaseOwner(ownerA); });
  try {
    await f.service.enqueue(ownerA, await f.request()); await f.service.waitForIdle(); await release;
    expect(await f.repository.list()).toHaveLength(1);
    expect(f.service.isResourceBusy(config.modelId)).toBe(false);
  } finally { unsubscribe(); }
});

it('retains native cleanup failures and resource locks until whole-runtime cleanup is confirmed', async () => {
  const f = await fixture();
  f.executor.endBatchSlice.mockImplementation(() => { throw new Error('private /native/path cleanup failed'); });
  const admission = await f.service.enqueue(ownerA, await f.request()); await f.service.waitForIdle();
  expect(f.service.list(ownerA)[0]).toMatchObject({ status: 'failed', error: { code: 'cleanup_failed' }, cleanupPending: true });
  expect(JSON.stringify(f.service.list(ownerA))).not.toContain('/native/path');
  expect(await f.repository.list()).toEqual([]);
  expect(() => f.service.remove(ownerA, admission.tasks[0]!.taskId)).toThrow(StudioError);
  expect(f.service.isResourceBusy(config.modelId)).toBe(true);
  await f.service.shutdown(); expect(f.service.isResourceBusy(config.modelId)).toBe(true);
  f.service.confirmCleanup(); expect(f.service.isResourceBusy(config.modelId)).toBe(false);
});

it('renews queued and active leases per owner and aborts a task whose lease fails', async () => {
  const f = await fixture(), gate = deferred();
  f.executor.execute.mockImplementation(async () => { await gate.promise; return { status: 'cancelled' }; });
  await f.service.enqueue(ownerA, await f.request()); await eventually(() => f.executor.execute.mock.calls.length === 1);
  const renew = vi.spyOn(f.inputs, 'renewTaskLease').mockRejectedValue(new StudioError('access_denied'));
  f.timers[0]!.callback(); await eventually(() => renew.mock.calls.length === 1);
  await eventually(() => f.executor.execute.mock.calls[0]![0].signal.aborted);
  gate.resolve(); await f.service.waitForIdle();
  expect(f.service.list(ownerA)[0]).toMatchObject({ status: 'failed', error: { code: 'access_denied' } });
  expect(await f.repository.list()).toEqual([]);
});

it('keeps a second owner renewing twice and executing while the first owner renewal is stalled', async () => {
  const f = await fixture(), executionGate = deferred(), renewalGate = deferred();
  f.executor.execute.mockImplementationOnce(async () => { await executionGate.promise; return { status: 'cancelled' }; });
  await f.service.enqueue(ownerA, await f.request()); await eventually(() => f.executor.execute.mock.calls.length === 1);
  await f.service.enqueue(ownerB, await f.request(ownerB));
  const realRenew = f.inputs.renewTaskLease.bind(f.inputs);
  const renew = vi.spyOn(f.inputs, 'renewTaskLease').mockImplementation(async (owner, taskId, ttl) => {
    if (owner.ownerSessionId === ownerA.ownerSessionId) await renewalGate.promise;
    return realRenew(owner, taskId, ttl);
  });
  f.timers[0]!.callback(); f.timers[1]!.callback();
  await eventually(() => f.timers.length === 3);
  f.timers[2]!.callback();
  await eventually(() => renew.mock.calls.filter(([owner]) => owner.ownerSessionId === ownerB.ownerSessionId).length === 2);
  const released = f.service.releaseOwner(ownerA);
  executionGate.resolve();
  await f.service.waitForIdle(ownerB);
  expect(f.service.list(ownerB)[0]!.status).toBe('completed');
  renewalGate.resolve(); await released;
});

it('frees the execution slot when a released owner was waiting for its stalled renewal', async () => {
  const f = await fixture(), firstGate = deferred(), renewalGate = deferred();
  f.executor.execute.mockImplementationOnce(async () => { await firstGate.promise; return { status: 'cancelled' }; });
  await f.service.enqueue(ownerB, await f.request(ownerB)); await eventually(() => f.executor.execute.mock.calls.length === 1);
  await f.service.enqueue(ownerA, await f.request());
  await f.service.enqueue(ownerB, await f.request(ownerB));
  const originalRenew = f.inputs.renewTaskLease.bind(f.inputs);
  vi.spyOn(f.inputs, 'renewTaskLease').mockImplementation(async (owner, taskId, ttl) => {
    if (owner.ownerSessionId === ownerA.ownerSessionId) await renewalGate.promise;
    return originalRenew(owner, taskId, ttl);
  });
  f.timers[1]!.callback(); firstGate.resolve();
  await new Promise(resolve => setTimeout(resolve, 20));
  const released = f.service.releaseOwner(ownerA);
  await f.service.waitForIdle(ownerB);
  expect(f.service.list(ownerB).map(task => task.status)).toEqual(['cancelled', 'completed']);
  renewalGate.resolve(); await released;
});

it('retries a failed lease release but retains the cleanup lock until native cleanup confirmation', async () => {
  const f = await fixture();
  const release = vi.spyOn(f.inputs, 'releaseTaskLease').mockImplementationOnce(() => { throw new Error('private capability cleanup failure'); });
  const admission = await f.service.enqueue(ownerA, await f.request()); await f.service.waitForIdle();
  expect(f.service.list(ownerA)[0]).toMatchObject({ status: 'completed', cleanupPending: true });
  expect(await f.repository.list()).toHaveLength(1);
  expect(() => f.service.remove(ownerA, admission.tasks[0]!.taskId)).toThrow(StudioError);
  await f.service.releaseOwner(ownerA); expect(release).toHaveBeenCalledTimes(2);
  expect(f.service.isResourceBusy(config.modelId)).toBe(true);
  await f.service.shutdown(); f.service.confirmCleanup(); expect(f.service.isResourceBusy(config.modelId)).toBe(false);
});

it('rejects media changed while queued before starting the second executor', async () => {
  const f = await fixture(), gate = deferred(), request = await f.request(ownerA, 2);
  const second = await f.inputs.resolveDraft(ownerA, request.files[1]!.fileToken, 'transcribe');
  f.executor.execute.mockImplementationOnce(async () => { await gate.promise; return { status: 'cancelled' }; });
  await f.service.enqueue(ownerA, request); await eventually(() => f.executor.execute.mock.calls.length === 1);
  await writeFile(second.filePath, 'changed audio source'); gate.resolve(); await f.service.waitForIdle();
  expect(f.executor.execute).toHaveBeenCalledTimes(1);
  expect(f.service.list(ownerA)[1]).toMatchObject({ status: 'failed', error: { code: 'media_changed' } });
  expect(await f.repository.list()).toEqual([]);
});

it('surfaces publication failure without manufacturing a completed document or retaining retry authority', async () => {
  const f = await fixture();
  vi.spyOn(f.repository, 'createConfirmed').mockRejectedValueOnce(new StudioError('output_write_failed'));
  const admission = await f.service.enqueue(ownerA, await f.request()); await f.service.waitForIdle();
  expect(f.service.list(ownerA)[0]).toMatchObject({ status: 'failed', error: { code: 'output_write_failed' } });
  expect(f.service.list(ownerA)[0]).not.toHaveProperty('documentId');
  expect(await f.repository.list()).toEqual([]); expect(f.service.isResourceBusy(config.modelId)).toBe(false);
  f.service.remove(ownerA, admission.tasks[0]!.taskId);
});

it('rejects cancellation at the final repository publication guard', async () => {
  const f = await fixture(), gate = deferred();
  const publish = f.repository.createConfirmed.bind(f.repository);
  const write = vi.spyOn(f.repository, 'createConfirmed').mockImplementation(async (document, guard) => { await gate.promise; return publish(document, guard); });
  const admission = await f.service.enqueue(ownerA, await f.request()); await eventually(() => write.mock.calls.length === 1);
  f.service.cancel(ownerA, admission.tasks[0]!.taskId); gate.resolve(); await f.service.waitForIdle();
  expect(f.service.list(ownerA)[0]!.status).toBe('cancelled'); expect(await f.repository.list()).toEqual([]);
});

it('aborts a pending enqueue from its lifetime signal and admits the next owner', async () => {
  const f = await fixture(), gate = deferred(), controller = new AbortController();
  f.modelResolver.resolveManagedModel.mockImplementationOnce(async () => { await gate.promise; return f.model; });
  const pending = f.service.enqueue(ownerA, await f.request(), controller.signal); void pending.catch(() => undefined);
  await f.service.enqueue(ownerB, await f.request(ownerB)); controller.abort();
  await f.service.waitForIdle(ownerB); expect(f.service.list(ownerB)[0]!.status).toBe('completed');
  gate.resolve(); await expect(pending).rejects.toMatchObject({ code: 'interrupted' });
});

it.each(['runtime', 'draft'] as const)('joins a held %s validator after a peer rejects before reporting owner idle or shutdown', async held => {
  const f = await fixture(), gate = deferred(), request = await f.request(ownerA, 2), rejected = new StudioError('invalid_input');
  if (held === 'runtime') {
    f.modelResolver.resolveManagedModel.mockRejectedValueOnce(rejected);
    const runtime = await f.media.verifyRuntime();
    f.media.verifyRuntime.mockImplementationOnce(async () => { await gate.promise; return runtime; });
  } else {
    const resolve = f.inputs.resolveDraft.bind(f.inputs);
    vi.spyOn(f.inputs, 'resolveDraft').mockImplementationOnce(async (...args) => { await gate.promise; return resolve(...args); })
      .mockRejectedValueOnce(rejected);
  }
  const pending = f.service.enqueue(ownerA, request); void pending.catch(() => undefined);
  let idle = false, stopped = false;
  const waiting = f.service.waitForIdle(ownerA).then(() => { idle = true; });
  const shutdown = f.service.shutdown().then(() => { stopped = true; });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(idle).toBe(false); expect(stopped).toBe(false);
  gate.resolve(); await expect(pending).rejects.toBe(rejected); await waiting; await shutdown;
  expect(f.executor.execute).not.toHaveBeenCalled();
});

it('caches shutdown before synchronous abort listeners can reenter it', async () => {
  const f = await fixture(), gate = deferred(); let reentrant: Promise<void> | undefined;
  f.executor.execute.mockImplementation(async context => { context.signal.addEventListener('abort', () => { reentrant = f.service.shutdown(); gate.resolve(); }, { once: true });
    await gate.promise; return { status: 'cancelled' }; });
  await f.service.enqueue(ownerA, await f.request()); await eventually(() => f.executor.execute.mock.calls.length === 1);
  const outer = f.service.shutdown(); expect(reentrant).toBe(outer); expect(f.service.shutdown()).toBe(outer); await outer;
});

it('retries failed timer cancellation and attempts capability release before reporting shutdown failure', async () => {
  const f = await fixture();
  await f.service.enqueue(ownerA, await f.request()); await f.service.waitForIdle();
  const timer = f.timers[0]!;
  const release = vi.spyOn(f.inputs, 'releaseTaskLease');
  const service = createTranscriptionTaskService({ ...f.options, scheduleLeaseRenewal: () => {
    let attempts = 0; return () => { if (++attempts === 1) throw new Error('timer cancellation failed'); timer.cancelled = true; };
  } });
  await service.enqueue(ownerB, await f.request(ownerB)); await service.waitForIdle();
  await expect(service.shutdown()).rejects.toThrow('shutdown');
  await expect(service.shutdown()).resolves.toBeUndefined(); service.confirmCleanup();
  expect(timer.cancelled).toBe(true); expect(release).toHaveBeenCalled();
});

it('reclaims clean released-owner task history so later owners do not inherit exhausted capacity', async () => {
  const f = await fixture();
  f.executor.execute.mockResolvedValue({ status: 'cancelled' });
  for (let batch = 0; batch < 50; batch++) {
    await f.service.enqueue(ownerA, await f.request(ownerA, 20)); await f.service.waitForIdle();
  }
  expect(f.service.list(ownerA)).toHaveLength(1000);
  const later = await f.request(ownerB);
  await expect(f.service.enqueue(ownerB, later)).rejects.toMatchObject({ code: 'limit_exceeded' });
  await f.service.releaseOwner(ownerA);
  await expect(f.service.enqueue(ownerB, later)).resolves.toBeDefined(); await f.service.waitForIdle();
  expect(f.service.list(ownerB)).toHaveLength(1);
}, 15000);

it('reveals only the admitted unchanged source for the live owner, including after lease release', async () => {
  const f = await fixture(), request = await f.request();
  const source = await f.inputs.resolveDraft(ownerA, request.files[0].fileToken, 'transcribe');
  const admission = await f.service.enqueue(ownerA, request), id = admission.tasks[0].taskId;
  await f.service.waitForIdle();
  const reveal = vi.fn();
  await f.service.revealInput(ownerA, id, reveal, () => {});
  expect(reveal).toHaveBeenCalledWith(source.filePath);
  expect(JSON.stringify(f.service.list(ownerA))).not.toContain(source.filePath);
  reveal.mockClear();
  await expect(f.service.revealInput(ownerB, id, reveal, () => {})).rejects.toMatchObject({ code: 'access_denied' });
  await expect(f.service.revealInput(ownerA, id, reveal, () => { throw new StudioError('access_denied'); })).rejects.toMatchObject({ code: 'access_denied' });
  await writeFile(source.filePath, 'replaced source content');
  await expect(f.service.revealInput(ownerA, id, reveal, () => {})).rejects.toMatchObject({ code: 'output_write_failed' });
  f.service.remove(ownerA, id);
  await expect(f.service.revealInput(ownerA, id, reveal, () => {})).rejects.toMatchObject({ code: 'access_denied' });
  expect(reveal).not.toHaveBeenCalled();
});

it('submits a failed or empty task again as a new task from the same file, with its own settings or the change asked for', async () => {
  const f = await fixture({ describeAudioTrack: (_owner, _file, stream) => ({ ordinal: stream?.endsWith('-1') ? 2 : 1 }) });
  const vad = { storage: 'managed' as const, id: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.id, absolutePath: path.join(path.dirname(f.model.absolutePath), 'vad.bin'),
    byteSize: 885_098, sha256: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.sha256 };
  f.modelResolver.resolveManagedVad.mockImplementation(async () => vad);
  f.executor.execute.mockResolvedValueOnce({ status: 'no_content', durationMs: 5000 })
    .mockResolvedValueOnce({ status: 'failed', error: createLocalSubtitleError('out_of_memory', 'Out of memory.', { stage: 'transcribing' }), durationMs: 5000 });
  const request = await f.request(ownerA, 2, true);
  request.config = { ...request.config, devicePreference: 'auto', language: 'ja', advanced: { ...request.config.advanced, initialPrompt: '人名', beamSize: 3 } };
  const original = await f.service.enqueue(ownerA, request); await f.service.waitForIdle();
  const [empty, failed] = f.service.list(ownerA);
  expect([empty!.status, failed!.status]).toEqual(['no_content', 'failed']);
  // A native failure keeps where it happened.
  expect(failed!.error).toEqual({ code: 'out_of_memory', stage: 'transcribing' });
  // The same settings and audio track, under a new authorization: the task's own token ended with it.
  const plain = await f.service.prepareRetry(ownerA, failed!.taskId);
  expect(plain).toEqual({ files: [{ fileToken: expect.any(String), audioStreamId: 'fresh-1' }], config: request.config });
  expect(plain.files[0]!.fileToken).not.toBe(request.files[1]!.fileToken);
  expect((await f.inputs.resolveDraft(ownerA, plain.files[0]!.fileToken, 'transcribe')).filePath)
    .toBe((await f.inputs.resolveDraft(ownerA, plain.files[0]!.fileToken, 'probe')).filePath);
  // The suggested changes: the quiet audio type turns voice detection on; the device changes alone.
  const quiet = await f.service.prepareRetry(ownerA, empty!.taskId, { audioProfile: 'quiet_whisper_v1' });
  expect(quiet.config).toEqual({ ...request.config, vadEnabled: true, advanced: { ...request.config.advanced, audioProfile: 'quiet_whisper_v1' } });
  const cpu = await f.service.prepareRetry(ownerA, failed!.taskId, { devicePreference: 'cpu' });
  expect(cpu.config).toEqual({ ...request.config, devicePreference: 'cpu' });
  expect(f.inputs.revokeDraft(ownerA, plain.files[0]!.fileToken)).toBe(true);
  const [quietAdmission, cpuAdmission] = [await f.service.enqueue(ownerA, quiet), await f.service.enqueue(ownerA, cpu)];
  await f.service.waitForIdle();
  // New tasks in new batches; the originals stay until they are removed.
  expect(quietAdmission.batchId).not.toBe(original.batchId);
  expect(quietAdmission.tasks[0]).toMatchObject({ displayName: empty!.displayName, audioProfile: 'quiet_whisper_v1' });
  expect(f.service.list(ownerA).map(task => [task.taskId, task.status])).toEqual([[empty!.taskId, 'no_content'], [failed!.taskId, 'failed'],
    [quietAdmission.tasks[0]!.taskId, 'completed'], [cpuAdmission.tasks[0]!.taskId, 'completed']]);
  const [, , quietContext, cpuContext] = f.executor.execute.mock.calls.map(([context]) => context);
  expect([quietContext!.audioStreamId, cpuContext!.audioStreamId]).toEqual(['fresh-0', 'fresh-1']);
  expect(quietContext!.config).toMatchObject({ devicePreference: 'auto', language: 'ja',
    inference: { vad: { enabled: true }, advanced: { audioProfile: 'quiet_whisper_v1', initialPrompt: '人名', beamSize: 3 } } });
  expect(cpuContext!.config).toMatchObject({ devicePreference: 'cpu', resolvedBackend: 'cpu', inference: { vad: { enabled: false } } });
  expect(cpuContext!.config.inference.advanced).not.toHaveProperty('audioProfile');
  expect(f.media.bindTaskMediaSelection.mock.calls.slice(2).map(([selection]) => selection.audioStreamId)).toEqual(['fresh-0', 'fresh-1']);
  // A retried task can itself be retried once it fails or comes back empty; a completed one cannot.
  await expect(f.service.prepareRetry(ownerA, quietAdmission.tasks[0]!.taskId)).rejects.toMatchObject({ code: 'invalid_input' });
});

it('refuses to retry a file moved or modified since, another owner\'s task, or one still running', async () => {
  const f = await fixture(), gate = deferred();
  f.executor.execute.mockResolvedValueOnce({ status: 'no_content', durationMs: 5000 }).mockResolvedValueOnce({ status: 'no_content', durationMs: 5000 })
    .mockImplementationOnce(async () => { await gate.promise; return { status: 'no_content', durationMs: 5000 }; });
  const request = await f.request(ownerA, 3);
  const paths = await Promise.all(request.files.map(file => f.inputs.resolveDraft(ownerA, file.fileToken, 'transcribe').then(input => input.filePath)));
  await f.service.enqueue(ownerA, request);
  await eventually(() => f.executor.execute.mock.calls.length === 3);
  const [modified, moved, running] = f.service.list(ownerA);
  await expect(f.service.prepareRetry(ownerA, running!.taskId)).rejects.toMatchObject({ code: 'invalid_input' });
  gate.resolve(); await f.service.waitForIdle();
  await expect(f.service.prepareRetry(ownerB, modified!.taskId)).rejects.toMatchObject({ code: 'access_denied' });
  await writeFile(paths[0]!, 'replaced audio content');
  await rename(paths[1]!, `${paths[1]}.moved`);
  for (const task of [modified!, moved!]) await expect(f.service.prepareRetry(ownerA, task.taskId)).rejects.toMatchObject({ code: 'media_changed' });
  // Metadata alone (permissions, access time) is not a change.
  touchSourceMetadata(paths[2]!);
  await expect(f.service.prepareRetry(ownerA, running!.taskId)).resolves.toMatchObject({ files: [{ fileToken: expect.any(String) }] });
  // Nothing was retried; a removed task has nothing to retry.
  expect(f.service.list(ownerA)).toHaveLength(3);
  f.service.remove(ownerA, modified!.taskId);
  await expect(f.service.prepareRetry(ownerA, modified!.taskId)).rejects.toMatchObject({ code: 'access_denied' });
});

it('revokes a retry authorization when the selected audio track is no longer found', async () => {
  const f = await fixture({ describeAudioTrack: () => ({ ordinal: 3 }) });
  f.executor.execute.mockResolvedValueOnce({ status: 'no_content', durationMs: 5000 });
  const { tasks: [task] } = await f.service.enqueue(ownerA, await f.request(ownerA, 1, true));
  await f.service.waitForIdle();
  const revoke = vi.spyOn(f.inputs, 'revokeDraft');
  await expect(f.service.prepareRetry(ownerA, task!.taskId)).rejects.toMatchObject({ code: 'media_changed' });
  expect(revoke).toHaveBeenCalledTimes(1);
});

it.each(['transcript_ready', 'no_content'] as const)('keeps optional ASMR playback without requiring review or suppressing automatic translation (%s)', async status => {
  const { ASMR_VAD_DEFINITION: timing } = await import('../../electron/main/speech-resources/engine/asmr-vad-definition');
  const modelId = 'anime-whisper-q8_0', handoff = vi.fn();
  const f = await fixture({ automaticTranslation: { handoff }, describeAudioTrack: () => ({ ordinal: 1 }) });
  f.modelResolver.resolveManagedModel.mockResolvedValue({ ...f.model, id: modelId });
  f.modelResolver.resolveManagedVad.mockImplementation(async () =>
    ({ ...f.model, id: timing.resourceId, byteSize: timing.byteSize, sha256: timing.sha256 }));
  const asmrReview = [{ startMs: 3200, endMs: 4050, reason: 'empty' as const, optional: true as const }];
  f.executor.execute.mockResolvedValueOnce(status === 'no_content' ? { status, durationMs: 5000, asmrReview }
    : { status, durationMs: 5000, asmrReview, cueSummary: { cueCount: 1, exceedsTargetCount: 0 },
      transcript: { ...f.transcript, detectedLanguage: 'ja', model: { ...f.transcript.model, modelId } } });
  const input = await f.request(ownerA, 1, true);
  await f.service.enqueue(ownerA, { ...input, config: { ...input.config, mode: 'japanese_asmr', modelId, language: 'ja', vadEnabled: true },
    autoTranslation: automaticRequest(), holdOnReview: true });
  await f.service.waitForIdle();
  const [task] = f.service.list(ownerA);
  expect(task!.asmrReviewCount).toBeUndefined();
  expect(task!.asmrAutomationHeld).toBeUndefined();
  expect(task!.asmrOptionalReviewCount).toBe(1);
  expect(f.service.review(ownerA, task!.taskId, 0, 50)).toEqual({ total: 0, ranges: [] });
  expect(f.service.review(ownerA, task!.taskId, 0, 50, true)).toEqual({ total: 1, ranges: asmrReview });
  if (status === 'no_content') {
    expect(task).toMatchObject({ status, asmrNoContent: 'optional' });
    expect(handoff).not.toHaveBeenCalled();
  } else {
    expect(task!.status).toBe('completed');
    expect(handoff).toHaveBeenCalledOnce();
    const snapshot = await f.repository.readSnapshot(task!.documentId!);
    expect(snapshot.automaticTranslation).toMatchObject({ state: 'pending', sourceTaskId: task!.taskId });
  }
});

it.each([
  { translate: true, exportFile: true, hold: true },
  { translate: true, exportFile: false, hold: false },
  { translate: false, exportFile: true, hold: true },
  { translate: false, exportFile: true, hold: false },
  { translate: false, exportFile: false, hold: true },
])('keeps partial ASMR subtitles with translation=$translate, export=$exportFile, hold=$hold', async ({ translate, exportFile, hold }) => {
  const { ASMR_VAD_DEFINITION: timing } = await import('../../electron/main/speech-resources/engine/asmr-vad-definition');
  const modelId = 'anime-whisper-q8_0';
  const handoff = vi.fn();
  const exportDocument = vi.fn();
  const f = await fixture({ automaticTranslation: { handoff }, automaticExport: { exportDocument }, describeAudioTrack: () => ({ ordinal: 2 }) });
  const voice = { ...f.model, id: modelId };
  const vad = { ...f.model, id: timing.resourceId, byteSize: timing.byteSize, sha256: timing.sha256 };
  f.modelResolver.resolveManagedModel.mockResolvedValue(voice);
  f.modelResolver.resolveManagedVad.mockImplementation(async () => vad);
  const ranges = [{ startMs: 3200, endMs: 4400, reason: 'empty' as const }];
  const optional = { startMs: 3020, endMs: 3160, reason: 'empty' as const, optional: true as const };
  f.executor.execute.mockImplementationOnce(async context => {
    expect(context.managedVad).toBeUndefined();
    expect(context.asmrVad).toEqual(vad);
    expect(context.audioStreamId).toBe('audio-0');
    expect(f.service.isResourceBusy(timing.resourceId)).toBe(true);
    context.updateAsmr?.({ stage: 'timing' }, 55);
    context.updateAsmr?.({ stage: 'recognizing', total: 2, done: 1 }, 80);
    return { status: 'transcript_ready', durationMs: 5000, cueSummary: { cueCount: 1, exceedsTargetCount: 0 },
      asmrReview: [optional, ...ranges], transcript: { ...f.transcript, detectedLanguage: 'ja',
        model: { ...f.transcript.model, modelId }, segments: [{ id: 'asmr-1', startMs: 0, endMs: 3000, text: 'こんにちは。' }] } };
  });
  const input = await f.request(ownerA, 1, true);
  const request = { ...input, config: { ...input.config, mode: 'japanese_asmr' as const, modelId, language: 'ja', vadEnabled: true },
    ...(translate ? { autoTranslation: automaticRequest() } : {}),
    ...(exportFile ? { autoExport: { format: 'srt', mode: 'source', order: 'source-first', conflictPolicy: 'indexed' } as const } : {}),
    ...(hold ? { holdOnReview: true } : {}) };
  const { tasks: [admitted] } = await f.service.enqueue(ownerA, request);
  await f.service.waitForIdle();
  const [task] = f.service.list(ownerA);
  expect(task).toMatchObject({ status: 'completed', progress: 100, mode: 'japanese_asmr', asmrReviewCount: 1, asmrOptionalReviewCount: 1,
    asmrTimingModel: { id: timing.resourceId, sha256: timing.sha256, backend: 'cpu' } });
  const snapshot = await f.repository.readSnapshot(task.documentId!);
  expect(snapshot.document.cues[0]?.source.plain).toBe('こんにちは。');
  if (hold && (translate || exportFile)) {
    // A hold is meaningful only if an automatic step was requested.
    expect(task.asmrAutomationHeld).toBe(true);
    expect(task.automaticTranslation).toBeUndefined();
    expect(snapshot.automaticTranslation).toBeUndefined();
    expect(snapshot.tasks).toHaveLength(0);
    expect(handoff).not.toHaveBeenCalled();
    expect(exportDocument).not.toHaveBeenCalled();
  } else {
    expect(task.asmrAutomationHeld).toBeUndefined();
    expect(!!task.automaticTranslation).toBe(translate);
    expect(handoff).toHaveBeenCalledTimes(translate ? 1 : 0);
    expect(exportDocument).toHaveBeenCalledTimes(exportFile && !translate ? 1 : 0);
  }
  expect(f.service.review(ownerA, admitted.taskId, 0, 1)).toEqual({ total: 1, ranges });
  expect(f.service.review(ownerA, admitted.taskId, 0, 1, true)).toEqual({ total: 1, ranges: [optional] });
  expect(await f.service.locateReview(ownerA, admitted.taskId, 0, 1, true)).toMatchObject({ total: 1, ranges: [optional] });
  const playOptional = vi.fn(async () => ({ kind: 'unavailable', reason: 'no_audio' } as const));
  await expect(f.service.readReviewAudio(ownerB, admitted.taskId, 0, playOptional, true)).rejects.toThrow(StudioError);
  expect(playOptional).not.toHaveBeenCalled();
  await f.service.readReviewAudio(ownerA, admitted.taskId, 0, playOptional, true);
  expect(playOptional).toHaveBeenCalledWith(expect.any(String), 2, optional);
  expect(f.service.review(ownerA, admitted.taskId, 1, 1)).toEqual({ total: 1, ranges: [] });
  expect(() => f.service.review(ownerB, admitted.taskId, 0, 1)).toThrow(StudioError);
  // The located page names the cue each range falls at: the first one starting at or after it, else the last.
  const located = await f.service.locateReview(ownerA, admitted.taskId, 0, 1);
  expect(located.total).toBe(1);
  expect(located.ranges[0]).toMatchObject({ ...ranges[0], cue: { id: snapshot.document.cues[0]!.id, index: 0, text: 'こんにちは。' } });
  await expect(f.service.locateReview(ownerB, admitted.taskId, 0, 1)).rejects.toThrow(StudioError);
  const read = vi.fn(async () => ({ kind: 'unavailable', reason: 'no_audio' } as const));
  await expect(f.service.readReviewAudio(ownerB, admitted.taskId, 0, read)).rejects.toThrow(StudioError);
  await expect(f.service.readReviewAudio(ownerA, admitted.taskId, 1, read)).rejects.toThrow(StudioError);
  expect(read).not.toHaveBeenCalled();
  await expect(f.service.readReviewAudio(ownerA, admitted.taskId, 0, read)).resolves.toMatchObject({ reason: 'no_audio' });
  expect(read).toHaveBeenCalledWith(expect.any(String), 2, ranges[0]);
  const changed = await f.service.readReviewAudio(ownerA, admitted.taskId, 0, async file => {
    await writeFile(file, 'replacement audio');
    return { kind: 'unavailable', reason: 'no_audio' };
  });
  expect(changed).toMatchObject({ reason: 'media_unavailable' });
  await expect(f.service.readReviewAudio(ownerA, admitted.taskId, 0, read)).resolves.toMatchObject({ reason: 'media_unavailable' });
  expect(read).toHaveBeenCalledTimes(1);
  expect(f.service.isResourceBusy(timing.resourceId)).toBe(false);
});
