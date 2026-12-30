import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createStudioTranscriptionController, getAutomaticKnowledgeProblem, getTranscriptionReadiness, type StudioTranscriptionController } from '../../src/services/subtitle-studio/transcription-controller';
import type { SubtitleStudioApi, StudioResult, TranscriptionMediaSelection, TranscriptionResources } from '../../src/subtitle-studio/ipc-contract';
import type { LocalSubtitleAuthorizedMedia, LocalSubtitleMediaProbeSummary } from '../../src/subtitle-studio/transcription/ipc-contract';
import { STUDIO_TRANSCRIPTION_MAX_FILES, type TranscriptionTaskSummary } from '../../src/subtitle-studio/transcription/task-contract';
import { LOCAL_SUBTITLE_PRODUCTION_CONTRACT } from '../../src/subtitle-studio/transcription/domain';
import { DEFAULT_LOCAL_SUBTITLE_TRANSCRIBER_PREFERENCES, DEFAULT_LOCAL_SUBTITLE_TRANSCRIBER_DRAFT_PREFERENCES } from '../../src/subtitle-studio/transcription/config';
import { DEFAULT_AUTOMATIC_KNOWLEDGE, DEFAULT_TRANSCRIPTION_PREFERENCES } from '../../src/subtitle-studio/transcription/preferences-contract';
import { DEFAULT_AUTOMATIC_EXPORT_PREFERENCES } from '../../src/subtitle-studio/automatic-export-contract';
import type { LibrarySnapshot } from '../../src/translation-knowledge/ipc-contract';
import { knowledgeFixture } from '../translation-knowledge/fixtures';

const controllers: StudioTranscriptionController[] = [];
const ok = <T>(value: T): StudioResult<T> => ({ ok: true, value });
const deferred = <T>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };
const tick = async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); };
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-12T08:00:00Z')); });
afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });
const task = (id = '11111111-1111-4111-8111-111111111111', status: TranscriptionTaskSummary['status'] = 'queued'): TranscriptionTaskSummary => ({
  taskId: id, batchId: '22222222-2222-4222-8222-222222222222', generation: 1, displayName: 'speech.wav', status, progress: 0,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), modelId: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.launchModel.id,
  resolvedBackend: 'cpu', ...(status === 'completed' ? { documentId: '33333333-3333-4333-8333-333333333333', documentDurability: 'confirmed' as const } : {}) });
function media(id = '1', expiresAt = Date.now() + 60000): LocalSubtitleAuthorizedMedia {
  return { fileToken: `ls-input-${id}`, sourceKey: `ls-source-${id}`, displayName: `speech-${id}.wav`, byteSize: 1000, expiresAt };
}
function probe(input = media()): LocalSubtitleMediaProbeSummary {
  return { fileToken: input.fileToken, displayName: input.displayName, durationMs: 6000, autoSelectedStreamId: 'stream-1',
    audioTracks: [{ streamId: 'stream-1', ordinal: 1, isDefault: true, language: 'en' }, { streamId: 'stream-2', ordinal: 2, isDefault: false, language: 'ja' }] };
}
function selected(...inputs: LocalSubtitleAuthorizedMedia[]): TranscriptionMediaSelection {
  return { items: inputs.map(input => ({ displayName: input.displayName, ok: true, media: input, probe: probe(input) })) };
}
function resources(): TranscriptionResources {
  return { resources: [
    { resourceId: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.launchModel.id, resourceType: 'model', displayName: 'Whisper model', status: 'ready', byteSize: 100,
      isDefault: true, compatibleBackends: ['cpu', 'cuda', 'metal'] },
    { resourceId: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.vad.id, resourceType: 'vad', displayName: 'VAD', status: 'ready', byteSize: 100,
      isDefault: true, compatibleBackends: ['cpu', 'cuda', 'metal'] },
    { resourceId: 'cuda-pack', resourceType: 'accelerator', displayName: 'CUDA', status: 'ready', byteSize: 100,
      isDefault: false, compatibleBackends: ['cuda'] },
  ], jobs: [] };
}
function fixture(sharedResources?: import('../../src/speech-resources/events').SpeechResourcesNotifications, options: import('../../src/services/subtitle-studio/transcription-controller').StudioTranscriptionControllerOptions = {}) {
  const api = {
    selectTranscriptionMedia: vi.fn<SubtitleStudioApi['selectTranscriptionMedia']>().mockResolvedValue(ok(null)),
    authorizeTranscriptionPaths: vi.fn<SubtitleStudioApi['authorizeTranscriptionPaths']>(),
    dropTranscriptionMedia: vi.fn<SubtitleStudioApi['dropTranscriptionMedia']>().mockResolvedValue(ok({ items: [] })),
    probeTranscriptionMedia: vi.fn<SubtitleStudioApi['probeTranscriptionMedia']>().mockResolvedValue(ok(probe())),
    revokeTranscriptionMedia: vi.fn<SubtitleStudioApi['revokeTranscriptionMedia']>().mockResolvedValue(ok({ revoked: true })),
    inspectTranscriptionRuntime: vi.fn<SubtitleStudioApi['inspectTranscriptionRuntime']>().mockResolvedValue(ok({ status: 'verified', runtimeGeneration: 'a'.repeat(64), target: { platform: 'win32', arch: 'x64' } })),
    listTranscriptionResources: vi.fn<SubtitleStudioApi['listTranscriptionResources']>().mockResolvedValue(ok(resources())),
    listTranscriptionTasks: vi.fn<SubtitleStudioApi['listTranscriptionTasks']>().mockResolvedValue(ok([])),
    enqueueTranscription: vi.fn<SubtitleStudioApi['enqueueTranscription']>().mockResolvedValue(ok({ batchId: task().batchId, tasks: [task()] })),
    cancelTranscriptionTask: vi.fn<SubtitleStudioApi['cancelTranscriptionTask']>().mockResolvedValue(ok(task(undefined, 'cancelled'))),
    removeTranscriptionTask: vi.fn<SubtitleStudioApi['removeTranscriptionTask']>().mockResolvedValue(ok(null)),
    retryTranscriptionTask: vi.fn<SubtitleStudioApi['retryTranscriptionTask']>().mockResolvedValue(ok({ status: 'source_changed' })),
    importTranscriptionModel: vi.fn<SubtitleStudioApi['importTranscriptionModel']>().mockResolvedValue(ok(null)),
    deleteTranscriptionResource: vi.fn<SubtitleStudioApi['deleteTranscriptionResource']>().mockResolvedValue(ok({ deleted: true })),
    installTranscriptionResource: vi.fn<SubtitleStudioApi['installTranscriptionResource']>().mockResolvedValue(ok({ jobId: 'job-1', resourceId: 'cuda-pack', resourceType: 'accelerator',
      status: 'queued', progress: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })),
    cancelTranscriptionResourceJob: vi.fn<SubtitleStudioApi['cancelTranscriptionResourceJob']>().mockResolvedValue(ok({ cancelled: true })),
  };
  const controller = createStudioTranscriptionController({ getApi: () => api, sharedResources, cleanupRetryDelaysMs: [100, 200], cleanupAttemptTimeoutMs: 500, ...options });
  controllers.push(controller);
  const choose = async (...inputs: LocalSubtitleAuthorizedMedia[]) => { api.selectTranscriptionMedia.mockResolvedValueOnce(ok(selected(...inputs))); await controller.selectMedia(); };
  return { controller, api, choose };
}

it('keeps the chosen audio ordinal through admission and associates only the completed result with the edit', async () => {
  const f = fixture(), input = media('clip');
  const editor = { tool: 'video' as const, ordinal: 2, token: '61b8100a-7410-4d72-a9df-8b5e535d4be9' };
  f.api.authorizeTranscriptionPaths.mockResolvedValueOnce(ok({ ...selected(input), matched: 1 }));
  expect(await f.controller.addEditorSource('clip.mkv', editor)).toBe('added');
  expect(f.controller.getState().drafts[0]).toMatchObject({ audioStreamId: 'stream-2', editor });
  expect(f.api.enqueueTranscription).not.toHaveBeenCalled();
  const done = task(undefined, 'completed');
  f.api.listTranscriptionTasks.mockResolvedValue(ok([done]));
  await f.controller.enqueue();
  await tick();
  expect(f.api.enqueueTranscription.mock.calls[0][0].files).toEqual([{ fileToken: input.fileToken, audioStreamId: 'stream-2' }]);
  expect(f.controller.editorFor(done.documentId!)).toEqual(editor);
  expect(f.controller.editorFor('unrelated')).toBeUndefined();
});

it('does not replace a retained track, bind a different track, or guess a missing one', async () => {
  const f = fixture(), input = media();
  const editor = { tool: 'audio' as const, ordinal: 2, token: 'a363540f-4222-4f02-8eb4-42bfeebe49bb' };
  await f.choose(input);
  f.api.authorizeTranscriptionPaths.mockResolvedValueOnce(ok({ ...selected(input), matched: 1 }));
  expect(await f.controller.addEditorSource('clip.mov', editor)).toBe('different_track');
  expect(f.controller.getState().drafts[0].audioStreamId).toBe('stream-1');
  const done = task(undefined, 'completed');
  f.api.listTranscriptionTasks.mockResolvedValue(ok([done]));
  await f.controller.enqueue(); await tick();
  expect(f.controller.editorFor(done.documentId!)).toBeUndefined();
  f.api.authorizeTranscriptionPaths.mockResolvedValueOnce(ok({ ...selected(media('missing')), matched: 1 }));
  expect(await f.controller.addEditorSource('other.mov', { ...editor, ordinal: 5 })).toBe('failed');
  expect(f.controller.getState().drafts).toHaveLength(0);
});

it('counts ready tool drafts, same-token and same-source duplicates, and failed probes separately', async () => {
  const f = fixture(), first = media('1'), alias = { ...media('2'), sourceKey: first.sourceKey }, bad = media('3');
  await f.choose(first);
  const page = selected(first, alias, media('4'));
  page.items.splice(2, 0, { displayName: bad.displayName, ok: false, error: 'transcription_failed', media: bad });
  f.api.authorizeTranscriptionPaths.mockResolvedValueOnce(ok({ ...page, matched: 4 }));
  const paths = ['one.wav', 'alias.wav', 'bad.wav', 'four.wav'];
  expect(await f.controller.addMediaFiles(paths)).toEqual(['existing', 'existing', 'failed', 'added']);
  expect(f.api.authorizeTranscriptionPaths).toHaveBeenCalledWith({ paths, filesOnly: true });
  await tick();
  expect(f.controller.getState().drafts.map(draft => draft.id)).toEqual([first.fileToken, media('4').fileToken]);
  expect(f.api.revokeTranscriptionMedia).toHaveBeenCalledWith({ fileToken: alias.fileToken });
  expect(f.api.revokeTranscriptionMedia).toHaveBeenCalledWith({ fileToken: bad.fileToken });
  expect(f.api.revokeTranscriptionMedia).not.toHaveBeenCalledWith({ fileToken: first.fileToken });
  expect(f.api.enqueueTranscription).not.toHaveBeenCalled();
});

it('admits just the free slots and returns pending without creating more authorities when full', async () => {
  const f = fixture();
  await f.choose(...Array.from({ length: STUDIO_TRANSCRIPTION_MAX_FILES - 1 }, (_, i) => media(String(i))));
  const last = media('last'), extra = media('extra');
  f.api.authorizeTranscriptionPaths.mockResolvedValueOnce(ok({ ...selected(last, extra), matched: 2 }));
  expect(await f.controller.addMediaFiles(['last.wav', 'extra.wav'])).toEqual(['added', 'pending']);
  expect(f.controller.getState().drafts).toHaveLength(STUDIO_TRANSCRIPTION_MAX_FILES);
  expect(await f.controller.addMediaFiles(['extra.wav'])).toEqual(['pending']);
  expect(f.api.authorizeTranscriptionPaths).toHaveBeenCalledOnce();
  expect(f.api.revokeTranscriptionMedia).toHaveBeenCalledWith({ fileToken: extra.fileToken });
  expect(f.api.enqueueTranscription).not.toHaveBeenCalled();
});

it('keeps picker ownership, path paging and the tool-specific error result distinct', async () => {
  const f = fixture();
  const picking = f.controller.selectMedia();
  expect(await f.controller.addMediaFiles(['later.wav'])).toBeUndefined();
  await picking;
  await expect(f.controller.addMediaFiles(Array(21).fill('later.wav'))).rejects.toThrow();
  expect(f.api.authorizeTranscriptionPaths).not.toHaveBeenCalled();
  f.api.authorizeTranscriptionPaths.mockResolvedValueOnce({ ok: false, error: 'access_denied' });
  expect(await f.controller.addMediaFiles(['bad.wav'])).toEqual(['failed']);
  f.api.authorizeTranscriptionPaths.mockResolvedValueOnce(ok({ ...selected(media()), matched: 140, nextOffset: 100 }));
  expect(await f.controller.selectMediaFromPaths({ paths: ['folder'] })).toEqual({ matched: 140, nextOffset: 100 });
  expect(f.api.authorizeTranscriptionPaths).toHaveBeenLastCalledWith({ paths: ['folder'] });
});

it('captures native dropped Files synchronously before initialization and shares selection ownership', async () => {
  const f = fixture(), pending = deferred<StudioResult<TranscriptionMediaSelection>>();
  f.api.dropTranscriptionMedia.mockReturnValueOnce(pending.promise);
  const files = [{ name: 'native.wav' }] as File[];
  const dropped = f.controller.dropMedia(files);
  expect(f.api.dropTranscriptionMedia).toHaveBeenCalledWith(files);
  expect(f.api.listTranscriptionTasks).not.toHaveBeenCalled();
  expect(f.controller.selectMedia()).toBe(dropped); expect(f.api.selectTranscriptionMedia).not.toHaveBeenCalled();
  pending.resolve(ok(selected(media()))); await dropped;
  expect(f.controller.getState().drafts[0].status).toBe('ready');
  await f.controller.dropMedia(Array.from({ length: STUDIO_TRANSCRIPTION_MAX_FILES + 1 }, () => files[0]));
  expect(f.api.dropTranscriptionMedia).toHaveBeenCalledOnce(); expect(f.controller.getState().error).toBe('limit_exceeded');
});
it('hydrates transcription config before the first snapshot and saves no transient authority', async () => {
  const saved = structuredClone(DEFAULT_TRANSCRIPTION_PREFERENCES); saved.config.language = 'ja'; saved.config.advanced.beamSize = 8;
  const write = vi.fn(); const f = fixture(undefined, { preferences: { read: () => saved, write } });
  expect(f.controller.getState().config).toEqual(saved.config);
  await f.choose(media()); f.controller.setConfig({ ...saved.config, language: 'en' });
  expect(write).toHaveBeenLastCalledWith({ ...saved, config: { ...saved.config, language: 'en' }, autoExport: DEFAULT_AUTOMATIC_EXPORT_PREFERENCES });
  expect(JSON.stringify(write.mock.calls)).not.toContain('ls-input');
  expect(JSON.stringify(write.mock.calls)).not.toContain('drafts');
});
it('starts in the default mode only when no mode was saved, and keeps an explicit standard choice', () => {
  const fresh = structuredClone(DEFAULT_TRANSCRIPTION_PREFERENCES);
  expect(fixture(undefined, { preferences: { read: () => fresh, write: vi.fn() } }).controller.getState().mode).toBeUndefined();
  expect(fixture(undefined, { defaultMode: 'japanese_asmr', preferences: { read: () => fresh, write: vi.fn() } }).controller.getState().mode).toBe('japanese_asmr');
  expect(fixture(undefined, { defaultMode: 'japanese_asmr' }).controller.getState().mode).toBe('japanese_asmr');
  const standard = { ...structuredClone(DEFAULT_TRANSCRIPTION_PREFERENCES), mode: 'standard' as const };
  expect(fixture(undefined, { defaultMode: 'japanese_asmr', preferences: { read: () => standard, write: vi.fn() } }).controller.getState().mode).toBe('standard');
});
it('uses the confirmed ASMR device only for this batch without enabling page automation or saving its settings', async () => {
  const write = vi.fn();
  const saved = { ...structuredClone(DEFAULT_TRANSCRIPTION_PREFERENCES), mode: 'standard' as const, asmrDevice: 'cpu' as const,
    autoTranslation: { ...DEFAULT_TRANSCRIPTION_PREFERENCES.autoTranslation, enabled: true } };
  const f = fixture(undefined, { defaultMode: 'japanese_asmr', preferences: { read: () => saved, write } });
  f.api.listTranscriptionResources.mockResolvedValue(ok({ resources: [...resources().resources,
    { resourceId: 'anime-whisper-q8_0', resourceType: 'model', displayName: 'Anime Whisper', status: 'ready', byteSize: 100, isDefault: false, compatibleBackends: ['cpu', 'cuda'] },
    { resourceId: 'whisper-vad-encdec-asmr-onnx', resourceType: 'vad', displayName: 'ASMR VAD', status: 'ready', byteSize: 100, isDefault: false, compatibleBackends: ['cpu'] }], jobs: [] }));
  await f.choose(media());
  const page = f.controller.getState();
  const batch = { config: { ...page.config, mode: 'japanese_asmr' as const, devicePreference: 'cuda' as const },
    autoTranslation: { ...page.autoTranslation, enabled: false } };
  expect(f.controller.batchReadiness({ ...batch, config: { ...batch.config, devicePreference: 'metal' } }).reason).toBe('device_unavailable');
  expect(f.controller.batchReadiness(batch).canEnqueue).toBe(true);
  expect(await f.controller.enqueue({ batch, expectedDraftIds: page.drafts.map(row => row.id), autoExport: null })).not.toBeNull();
  const request = f.api.enqueueTranscription.mock.calls[0][0];
  expect(request.config).toMatchObject({ devicePreference: 'cuda', language: 'ja', modelId: 'anime-whisper-q8_0' });
  expect(request.autoTranslation).toBeUndefined();
  expect(f.controller.getState()).toMatchObject({ mode: 'standard', asmrDevice: 'cpu', autoTranslation: saved.autoTranslation });
  expect(write).not.toHaveBeenCalled();
});

it('submits a batch in the mode it was given, leaving the page in its own mode', async () => {
  const f = fixture(undefined, { defaultMode: 'japanese_asmr' });
  await f.choose(media());
  // The page's readiness wants the ASMR resources; a standard batch is not held back by them.
  expect(getTranscriptionReadiness(f.controller.getState()).reason).toBe('model_not_ready');
  expect(getTranscriptionReadiness(f.controller.getState(), 'standard').canEnqueue).toBe(true);
  expect(await f.controller.enqueue({ mode: 'standard' })).not.toBeNull();
  expect(f.api.enqueueTranscription.mock.calls[0][0].config).toMatchObject({ modelId: LOCAL_SUBTITLE_PRODUCTION_CONTRACT.launchModel.id, language: 'auto', vadEnabled: true });
  expect(f.api.enqueueTranscription.mock.calls[0][0].config).not.toHaveProperty('mode');
  expect(f.api.enqueueTranscription.mock.calls[0][0]).not.toHaveProperty('holdOnReview');
  expect(f.controller.getState().mode).toBe('japanese_asmr');
  // The same page can submit a Japanese/ASMR batch instead: locked Japanese config, VAD model named.
  await f.choose(media('2'));
  f.api.listTranscriptionResources.mockResolvedValue(ok({ resources: [...resources().resources,
    { resourceId: 'anime-whisper-q8_0', resourceType: 'model', displayName: 'Anime Whisper', status: 'ready', byteSize: 100, isDefault: false, compatibleBackends: ['cpu'] },
    { resourceId: 'whisper-vad-encdec-asmr-onnx', resourceType: 'vad', displayName: 'ASMR VAD', status: 'ready', byteSize: 100, isDefault: false, compatibleBackends: ['cpu'] }], jobs: [] }));
  await f.controller.refresh();
  expect(await f.controller.enqueue({ mode: 'japanese_asmr' })).not.toBeNull();
  expect(f.api.enqueueTranscription.mock.calls[1][0].config).toMatchObject({ mode: 'japanese_asmr', modelId: 'anime-whisper-q8_0', language: 'ja',
    taskMode: 'transcribe', vadEnabled: true, windowStrategy: 'fixed_v1', devicePreference: 'auto' });
  expect(f.api.enqueueTranscription.mock.calls[1][0].config.advanced).not.toHaveProperty('initialPrompt');
  // Holding the automatic steps on review is the page's setting, but a batch may say so itself.
  expect(f.api.enqueueTranscription.mock.calls[1][0]).not.toHaveProperty('holdOnReview');
  await f.choose(media('3'));
  await f.controller.enqueue({ mode: 'japanese_asmr', holdOnReview: true });
  expect(f.api.enqueueTranscription.mock.calls[2][0].holdOnReview).toBe(true);
});
it('keeps the export setting between sessions and applies it to the start button, unless a batch says otherwise', async () => {
  const saved = { ...structuredClone(DEFAULT_TRANSCRIPTION_PREFERENCES), autoExport: { ...DEFAULT_AUTOMATIC_EXPORT_PREFERENCES, enabled: true, format: 'lrc' as const, removeAfterExport: true } };
  const write = vi.fn(); const f = fixture(undefined, { preferences: { read: () => saved, write } });
  expect(f.controller.getState().autoExport).toEqual(saved.autoExport);
  // Nothing is translated, so the setting's bilingual content becomes the original.
  await f.choose(media()); await f.controller.enqueue();
  expect(f.api.enqueueTranscription.mock.calls[0][0].autoExport).toEqual({ format: 'lrc', mode: 'source', order: 'source-first', conflictPolicy: 'indexed', removeAfterExport: true });
  await f.choose(media('2')); await f.controller.enqueue({ autoExport: null });
  expect(f.api.enqueueTranscription.mock.calls[1][0]).not.toHaveProperty('autoExport');
  f.controller.setAutoExport({ ...saved.autoExport, enabled: false });
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ autoExport: { ...saved.autoExport, enabled: false } }));
  await f.choose(media('3')); await f.controller.enqueue();
  expect(f.api.enqueueTranscription.mock.calls[2][0]).not.toHaveProperty('autoExport');
});
it('omits default-off automatic translation and freezes enabled model configuration and credentials at submission', async () => {
  const automatic = { config: { model: { profileId: 'p', modelKey: 'deepseek-chat', endpoint: 'https://example.invalid/v1', apiFormat: 'chat_completions' as const, thinkingEnabled: true }, language: 'ja', instructions: '', contextWindow: 8192, maxOutputTokens: 1024, maxBatchCues: 32 }, apiKey: 'first-key' };
  const resolver = vi.fn(() => automatic);
  const f = fixture(undefined, { resolveAutomaticTranslation: resolver }); await f.choose(media());
  await f.controller.enqueue(); expect(f.api.enqueueTranscription.mock.calls[0][0]).not.toHaveProperty('autoTranslation'); expect(resolver).not.toHaveBeenCalled();
  await f.choose(media('2')); f.controller.setAutoTranslation({ ...DEFAULT_TRANSCRIPTION_PREFERENCES.autoTranslation, enabled: true, profileId: 'p' });
  const pending = f.controller.enqueue(); automatic.apiKey = 'changed-key'; automatic.config.language = 'en'; await pending;
  expect(f.api.enqueueTranscription.mock.calls[1][0].autoTranslation).toMatchObject({ apiKey: 'first-key', config: { language: 'ja', model: { thinkingEnabled: true } } });
  expect(JSON.stringify(f.controller.getState())).not.toContain('first-key');
});
it('blocks missing automatic configuration before enqueue and allows disabling it without losing drafts', async () => {
  const f = fixture(undefined, { resolveAutomaticTranslation: () => null }); await f.choose(media());
  f.controller.setAutoTranslation({ ...DEFAULT_TRANSCRIPTION_PREFERENCES.autoTranslation, enabled: true });
  expect(getTranscriptionReadiness(f.controller.getState()).reason).toBe('automatic_translation_not_ready');
  expect(await f.controller.enqueue()).toBeNull(); expect(f.api.enqueueTranscription).not.toHaveBeenCalled();
  f.controller.setAutoTranslation({ ...f.controller.getState().autoTranslation, enabled: false });
  expect(f.controller.getState().drafts).toHaveLength(1); expect(getTranscriptionReadiness(f.controller.getState()).canEnqueue).toBe(true);
});

function automaticKnowledgeFixture() {
  const library: LibrarySnapshot = { generation: 12, data: knowledgeFixture() };
  const knowledge = { ...structuredClone(DEFAULT_AUTOMATIC_KNOWLEDGE), enabled: true, sourceLanguage: 'en', collectionIds: [library.data.collections[0].id] };
  const automatic = { config: { model: { profileId: 'p', modelKey: 'controlled-model', endpoint: 'https://example.invalid/v1', apiFormat: 'chat_completions' as const }, language: 'zh', instructions: '', contextWindow: 8192, maxOutputTokens: 1024, maxBatchCues: 32 }, apiKey: 'ephemeral-key' };
  const preferences = { ...structuredClone(DEFAULT_TRANSCRIPTION_PREFERENCES), autoTranslation: { ...DEFAULT_TRANSCRIPTION_PREFERENCES.autoTranslation, enabled: true, knowledge } };
  return { library, knowledge, automatic, preferences };
}
it('requires a library and captures shared choices, language and generation without persisting runtime authority', async () => {
  const source = automaticKnowledgeFixture(), write = vi.fn();
  const f = fixture(undefined, { preferences: { read: () => source.preferences, write }, resolveAutomaticTranslation: () => source.automatic, readAutomaticKnowledge: async () => source.library });
  await f.choose(media());
  expect(getTranscriptionReadiness(f.controller.getState()).reason).toBe('automatic_translation_not_ready');
  expect(await f.controller.enqueue()).toBeNull(); expect(f.api.enqueueTranscription).not.toHaveBeenCalled();
  await f.controller.refreshAutomaticKnowledge();
  expect(getTranscriptionReadiness(f.controller.getState()).canEnqueue).toBe(true);
  expect(f.controller.setAutomaticKnowledge({ ...source.knowledge, instructions: '' }, 12)).toBe(true);
  const pending = f.controller.enqueue();
  source.library.generation = 99; source.knowledge.collectionIds.length = 0; source.automatic.apiKey = 'changed-key';
  f.controller.setAutoTranslation({ ...source.preferences.autoTranslation, enabled: false });
  await pending;
  const sent = f.api.enqueueTranscription.mock.calls[0][0].autoTranslation!;
  expect(sent.knowledge).toEqual({ knowledgeGeneration: 12,
    selection: { version: 2, languagePair: { source: 'en', target: 'zh-Hans' }, collectionIds: [source.library.data.collections[0].id], disabledEntryIds: [], instructions: '' } });
  expect(JSON.stringify(write.mock.calls)).not.toMatch(/ephemeral-key|knowledgeGeneration|fileToken/);
  expect(f.controller.getState().autoTranslation.enabled).toBe(true);
});
it('requires review after a stale generation rejection and retains the selected media', async () => {
  const source = automaticKnowledgeFixture();
  const f = fixture(undefined, { preferences: { read: () => source.preferences, write: vi.fn() }, resolveAutomaticTranslation: () => source.automatic, readAutomaticKnowledge: async () => source.library });
  await f.choose(media()); await f.controller.refreshAutomaticKnowledge();
  f.api.enqueueTranscription.mockResolvedValueOnce({ ok: false, error: 'revision_conflict' });
  expect(await f.controller.enqueue()).toBeNull();
  expect(f.controller.getState()).toMatchObject({ autoKnowledgeStale: true, autoTranslationReady: false, drafts: [{ status: 'ready' }] });
  expect(await f.controller.enqueue()).toBeNull(); expect(f.api.enqueueTranscription).toHaveBeenCalledOnce();
  source.library.generation = 13; await f.controller.refreshAutomaticKnowledge();
  expect(f.controller.getState().autoKnowledgeStale).toBe(true);
  expect(f.controller.setAutomaticKnowledge(source.knowledge, 12)).toBe(false);
  expect(f.controller.setAutomaticKnowledge(source.knowledge, 13)).toBe(true);
  await f.controller.enqueue();
  expect(f.api.enqueueTranscription.mock.calls[1][0].autoTranslation?.knowledge?.knowledgeGeneration).toBe(13);
});
it('deduplicates library reads, blocks unavailable knowledge, and only omits it after an explicit disable', async () => {
  const source = automaticKnowledgeFixture(), pending = deferred<LibrarySnapshot>();
  const read = vi.fn().mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('unavailable'));
  const f = fixture(undefined, { preferences: { read: () => source.preferences, write: vi.fn() }, resolveAutomaticTranslation: () => source.automatic, readAutomaticKnowledge: read });
  await f.choose(media());
  const first = f.controller.refreshAutomaticKnowledge(); expect(f.controller.refreshAutomaticKnowledge()).toBe(first);
  expect(f.controller.getState().autoKnowledgeLoading).toBe(true);
  pending.resolve(source.library); await first; expect(read).toHaveBeenCalledOnce();
  await f.controller.refreshAutomaticKnowledge(); expect(f.controller.getState().autoKnowledgeLibrary).toBeNull();
  expect(await f.controller.enqueue()).toBeNull(); expect(f.api.enqueueTranscription).not.toHaveBeenCalled();
  expect(f.controller.getState().autoTranslation.knowledge).toEqual(source.knowledge);
  f.controller.setAutoTranslation({ ...source.preferences.autoTranslation, knowledge: { ...source.knowledge, enabled: false } });
  await f.controller.enqueue();
  expect(f.api.enqueueTranscription.mock.calls[0][0].autoTranslation).not.toHaveProperty('knowledge');
});
it('uses generated English subtitles as the knowledge source and rejects collections of a different pair', async () => {
  const source = automaticKnowledgeFixture();
  source.knowledge.sourceLanguage = 'ja';
  const f = fixture(undefined, { preferences: { read: () => source.preferences, write: vi.fn() }, resolveAutomaticTranslation: () => source.automatic, readAutomaticKnowledge: async () => source.library });
  await f.choose(media()); await f.controller.refreshAutomaticKnowledge();
  f.controller.setConfig({ ...f.controller.getState().config, language: 'ja', taskMode: 'translate_to_english' });
  await f.controller.enqueue();
  expect(f.api.enqueueTranscription.mock.calls[0][0].autoTranslation?.knowledge?.selection.languagePair).toEqual({ source: 'en', target: 'zh-Hans' });
  expect(f.controller.getState().autoTranslation.knowledge?.sourceLanguage).toBe('ja');
  expect(getAutomaticKnowledgeProblem(source.knowledge, 'zh', false, source.library)).toBe('language');
  expect(getAutomaticKnowledgeProblem({ ...source.knowledge, sourceLanguage: 'en' }, 'ja', false, source.library)).toBe('language');
});
it('makes missing or archived resources repairable while refusing unspecified source languages', () => {
  const source = automaticKnowledgeFixture();
  expect(getAutomaticKnowledgeProblem({ ...source.knowledge, sourceLanguage: '' }, 'zh', false, source.library)).toBe('source');
  expect(getAutomaticKnowledgeProblem({ ...source.knowledge, collectionIds: ['11111111-1111-4111-8111-111111111111'] }, 'zh', false, source.library)).toBe('resources');
  expect(getAutomaticKnowledgeProblem({ ...source.knowledge, disabledEntryIds: ['11111111-1111-4111-8111-111111111111'] }, 'zh', false, source.library)).toBe('resources');
  source.library.data.collections[0].archived = true;
  expect(getAutomaticKnowledgeProblem(source.knowledge, 'zh', false, source.library)).toBe('resources');
});

it('keeps shared invalidation during a pending read and refreshes off-route without runtime probes', async () => {
  let changed!: (event: { revision: number }) => void;
  const unsubscribe = vi.fn();
  const status = { shared: true as const, revision: 0, busyResourceIds: [], migrationIssues: [], cleanupPending: false };
  const f = fixture({ onChanged: listener => { changed = listener; return unsubscribe; }, getStatus: vi.fn(async () => status) });
  await f.controller.start();
  const pending = deferred<StudioResult<TranscriptionResources>>();
  f.api.listTranscriptionResources.mockReturnValueOnce(pending.promise);
  changed({ revision: 1 }); await tick();
  changed({ revision: 2 });
  const next = resources(); next.resources[0].status = 'not_installed'; next.shared = { ...status, revision: 2 };
  f.api.listTranscriptionResources.mockResolvedValue(ok(next));
  pending.resolve(ok(resources())); await tick(); await vi.advanceTimersByTimeAsync(2); await tick();
  expect(f.controller.getState().resources[0].status).toBe('not_installed');
  expect(f.api.inspectTranscriptionRuntime).toHaveBeenCalledOnce();
  expect(f.api.listTranscriptionResources).toHaveBeenCalledTimes(3);
  changed({ revision: 1 }); await tick(); expect(f.api.listTranscriptionResources).toHaveBeenCalledTimes(3);
  f.controller.dispose(); expect(unsubscribe).toHaveBeenCalledOnce();
});

it('reads shared occupancy without catalog hashing and prevents busy delete/import/install', async () => {
  const id = LOCAL_SUBTITLE_PRODUCTION_CONTRACT.launchModel.id;
  const status = { shared: true as const, revision: 1, busyResourceIds: [id], migrationIssues: [], cleanupPending: false };
  const getStatus = vi.fn(async () => status);
  const f = fixture({ onChanged: () => () => {}, getStatus });
  await f.controller.start(); await f.controller.refreshSharedStatus();
  await f.controller.installResource(id); await f.controller.importModel(id);
  expect(await f.controller.deleteResource(id)).toBe(false);
  expect(f.api.installTranscriptionResource).not.toHaveBeenCalled(); expect(f.api.importTranscriptionModel).not.toHaveBeenCalled();
  expect(f.api.deleteTranscriptionResource).not.toHaveBeenCalled(); expect(f.controller.getState().error).toBe('resource_busy');
  expect(f.api.listTranscriptionResources).toHaveBeenCalledOnce(); expect(f.api.inspectTranscriptionRuntime).toHaveBeenCalledOnce();
  getStatus.mockResolvedValue({ ...status, busyResourceIds: [] }); await f.controller.refreshSharedStatus();
  f.api.deleteTranscriptionResource.mockResolvedValueOnce({ ok: false, error: 'resource_busy' });
  expect(await f.controller.deleteResource(id)).toBe(false); expect(f.controller.getState().error).toBe('resource_busy');
  await tick(); expect(await f.controller.deleteResource(id)).toBe(true);
  expect(f.api.deleteTranscriptionResource).toHaveBeenLastCalledWith({ resourceId: id });
});

it('initializes once, preserves drafts and config across SPA subscriptions, and refreshes idle viewed task state', async () => {
  const f = fixture(); const detach = f.controller.subscribe(vi.fn()); await f.controller.start();
  await f.choose(media()); f.controller.setConfig({ ...f.controller.getState().config, language: 'ja' });
  f.controller.setAudioStream('ls-input-1', 'stream-2'); detach();
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.api.inspectTranscriptionRuntime).toHaveBeenCalledTimes(1);
  const before = f.api.listTranscriptionTasks.mock.calls.length;
  const detachAgain = f.controller.subscribe(vi.fn()); await tick();
  expect(f.controller.getState().drafts[0]!.audioStreamId).toBe('stream-2');
  expect(f.controller.getState().config.language).toBe('ja');
  f.api.listTranscriptionTasks.mockResolvedValue(ok([task(undefined, 'completed')]));
  await vi.advanceTimersByTimeAsync(2000);
  expect(f.api.listTranscriptionTasks.mock.calls.length).toBeGreaterThan(before);
  expect(f.controller.getState().tasks[0]!.status).toBe('completed'); expect(f.api.inspectTranscriptionRuntime).toHaveBeenCalledTimes(1); detachAgain();
});

it('keeps active task polling without a view and skips manual runtime preflight until idle', async () => {
  const f = fixture(); f.api.listTranscriptionTasks.mockResolvedValue(ok([task()]));
  await f.controller.start(); expect(f.api.inspectTranscriptionRuntime).not.toHaveBeenCalled();
  await f.controller.refresh(); expect(f.api.inspectTranscriptionRuntime).not.toHaveBeenCalled();
  f.api.listTranscriptionTasks.mockResolvedValue(ok([task(undefined, 'completed')]));
  await vi.advanceTimersByTimeAsync(1000); expect(f.controller.getState().tasks[0]!.status).toBe('completed');
  const calls = f.api.listTranscriptionTasks.mock.calls.length; await vi.advanceTimersByTimeAsync(3000);
  expect(f.api.listTranscriptionTasks).toHaveBeenCalledTimes(calls);
  await f.controller.refresh(); expect(f.api.inspectTranscriptionRuntime).toHaveBeenCalledTimes(1);
});

it('stops polling no-content results and clears them with completed records without cancelling failures', async () => {
  const f = fixture(); f.api.listTranscriptionTasks.mockResolvedValue(ok([task()]));
  await f.controller.start();
  const empty = { ...task(undefined, 'no_content'), progress: 100 };
  const completed = task('44444444-4444-4444-8444-444444444444', 'completed');
  const failed = task('55555555-5555-4555-8555-555555555555', 'failed');
  f.api.listTranscriptionTasks.mockResolvedValue(ok([empty, completed, failed]));
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.controller.getState().tasks[0]).toEqual(empty);
  const calls = f.api.listTranscriptionTasks.mock.calls.length;
  await vi.advanceTimersByTimeAsync(3000);
  expect(f.api.listTranscriptionTasks).toHaveBeenCalledTimes(calls);
  f.api.listTranscriptionTasks.mockResolvedValue(ok([failed]));
  expect(await f.controller.clearCompleted()).toMatchObject({ succeeded: 2, failed: 0 });
  expect(f.api.removeTranscriptionTask.mock.calls.map(([request]) => request.taskId)).toEqual([empty.taskId, completed.taskId]);
  expect(f.api.cancelTranscriptionTask).not.toHaveBeenCalled();
  expect(f.controller.getState().tasks).toEqual([failed]);
});

it('deduplicates appended source selections while preserving existing audio choices and bounds draft count', async () => {
  const f = fixture(); await f.choose(...Array.from({ length: STUDIO_TRANSCRIPTION_MAX_FILES }, (_, index) => media(String(index))));
  f.controller.setAudioStream('ls-input-0', 'stream-2');
  const duplicate = { ...media('new'), sourceKey: 'ls-source-0' };
  await f.choose(duplicate, media('excess')); await tick();
  expect(f.controller.getState().drafts).toHaveLength(STUDIO_TRANSCRIPTION_MAX_FILES); expect(f.controller.getState().drafts[0]!.audioStreamId).toBe('stream-2');
  expect(f.controller.getState().error).toBe('limit_exceeded');
  expect(f.api.revokeTranscriptionMedia.mock.calls.map(([request]) => request.fileToken)).toEqual(['ls-input-new', 'ls-input-excess']);
});

it('retains failed revoke handles across navigation and accepts revoked:false on retry', async () => {
  const f = fixture(); f.api.revokeTranscriptionMedia.mockResolvedValueOnce({ ok: false, error: 'access_denied' }).mockResolvedValueOnce(ok({ revoked: false }));
  const detach = f.controller.subscribe(vi.fn()); await f.choose(media());
  f.controller.removeDraft('ls-input-1'); detach(); await tick();
  expect(f.controller.getState().drafts).toEqual([]); expect(f.controller.getState().cleanupPendingCount).toBe(1);
  await vi.advanceTimersByTimeAsync(100); expect(f.controller.getState().cleanupPendingCount).toBe(0);
  expect(f.api.revokeTranscriptionMedia).toHaveBeenCalledTimes(2);
});

it('bounds cleanup retries and drops authority at its expiry even after repeated transport rejection', async () => {
  const f = fixture(); f.api.revokeTranscriptionMedia.mockRejectedValue(new Error('IPC failed'));
  await f.choose(media('1', Date.now() + 1000)); f.controller.removeDraft('ls-input-1'); await tick();
  await vi.advanceTimersByTimeAsync(999); expect(f.controller.getState().cleanupPendingCount).toBe(1);
  expect(f.api.revokeTranscriptionMedia).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1); expect(f.controller.getState().cleanupPendingCount).toBe(0);
});

it('times out a hung revoke and retries without losing its handle', async () => {
  const f = fixture(); f.api.revokeTranscriptionMedia.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(ok({ revoked: false }));
  await f.choose(media()); f.controller.removeDraft('ls-input-1'); await tick();
  await vi.advanceTimersByTimeAsync(600); expect(f.api.revokeTranscriptionMedia).toHaveBeenCalledTimes(2);
  expect(f.controller.getState().cleanupPendingCount).toBe(0);
});

it('retries failed probes and ignores a late probe response after its draft is removed', async () => {
  const f = fixture(), input = media();
  f.api.selectTranscriptionMedia.mockResolvedValueOnce(ok({ items: [{ displayName: input.displayName, ok: false, error: 'transcription_failed', media: input }] }));
  await f.controller.selectMedia(); await f.controller.retryProbe(input.fileToken);
  expect(f.controller.getState().drafts[0]!.status).toBe('ready');
  const pending = deferred<StudioResult<LocalSubtitleMediaProbeSummary>>(); f.api.probeTranscriptionMedia.mockReturnValueOnce(pending.promise);
  const retried = f.controller.retryProbe(input.fileToken); f.controller.removeDraft(input.fileToken);
  pending.resolve(ok(probe(input))); await retried;
  expect(f.controller.getState().drafts).toEqual([]); expect(f.api.revokeTranscriptionMedia).toHaveBeenCalledTimes(1);
});

it('prevents duplicate enqueue, freezes captured choices, then revokes consumed draft capabilities', async () => {
  const f = fixture(), pending = deferred<Awaited<ReturnType<SubtitleStudioApi['enqueueTranscription']>>>();
  await f.choose(media()); f.api.enqueueTranscription.mockReturnValueOnce(pending.promise);
  const first = f.controller.enqueue(), second = f.controller.enqueue(); expect(first).toBe(second);
  await tick(); expect(f.api.enqueueTranscription).toHaveBeenCalledTimes(1);
  f.controller.setConfig({ ...f.controller.getState().config, language: 'ja' });
  expect(f.api.enqueueTranscription.mock.calls[0]![0].config.language).toBe('auto');
  f.api.listTranscriptionTasks.mockResolvedValue(ok([task()])); pending.resolve(ok({ batchId: task().batchId, tasks: [task()] })); await first; await tick();
  expect(f.controller.getState().drafts).toEqual([]); expect(f.controller.getState().tasks).toHaveLength(1);
  expect(f.api.revokeTranscriptionMedia).toHaveBeenCalledWith({ fileToken: 'ls-input-1' });
});

it('admits the complete explicitly confirmed draft set exactly once', async () => {
  const f = fixture(); await f.choose(media('1'), media('2'));
  const tasks = [task(), task('44444444-4444-4444-8444-444444444444')];
  f.api.enqueueTranscription.mockResolvedValueOnce(ok({ batchId: task().batchId, tasks }));
  expect(await f.controller.enqueue({ expectedDraftIds: ['ls-input-2', 'ls-input-1'] })).toMatchObject({ tasks });
  expect(f.api.enqueueTranscription).toHaveBeenCalledTimes(1);
  expect(f.api.enqueueTranscription.mock.calls[0][0].files).toEqual([
    { fileToken: 'ls-input-1', audioStreamId: 'stream-1' }, { fileToken: 'ls-input-2', audioStreamId: 'stream-1' }]);
  expect(f.controller.getState().drafts).toEqual([]);
});

it.each([
  ['extra current draft', ['ls-input-1']],
  ['missing expected draft', ['ls-input-1', 'ls-input-2', 'ls-input-3']],
  ['duplicate expected draft', ['ls-input-1', 'ls-input-1']],
  ['empty expected scope', []],
] as const)('rejects scoped enqueue with %s without consuming any draft', async (_label, expectedDraftIds) => {
  const f = fixture(); await f.choose(media('1'), media('2'));
  expect(await f.controller.enqueue({ expectedDraftIds })).toBeNull();
  expect(f.api.enqueueTranscription).not.toHaveBeenCalled();
  expect(f.api.revokeTranscriptionMedia).not.toHaveBeenCalled();
  expect(f.controller.getState()).toMatchObject({ error: 'revision_conflict', drafts: [{ status: 'ready' }, { status: 'ready' }] });
});

it('checks expiry at scoped admission without silently falling back to the remaining ready subset', async () => {
  const f = fixture(); await f.choose(media('1', Date.now() + 100), media('2', Date.now() + 2000));
  // Move the clock without firing the poll: both rows still appear ready until enqueue expires them.
  vi.setSystemTime(Date.now() + 101);
  expect(f.controller.getState().drafts.every(draft => draft.status === 'ready')).toBe(true);
  expect(await f.controller.enqueue({ expectedDraftIds: ['ls-input-1', 'ls-input-2'] })).toBeNull();
  expect(f.api.enqueueTranscription).not.toHaveBeenCalled();
  expect(f.controller.getState()).toMatchObject({ error: 'revision_conflict', drafts: [{ status: 'expired' }, { status: 'ready' }] });
  // The existing workbench intentionally starts its ready subset when no exact scope was requested.
  await f.controller.enqueue();
  expect(f.api.enqueueTranscription).toHaveBeenCalledTimes(1);
  expect(f.api.enqueueTranscription.mock.calls[0][0].files).toEqual([{ fileToken: 'ls-input-2', audioStreamId: 'stream-1' }]);
  expect(f.controller.getState().drafts).toMatchObject([{ id: 'ls-input-1', status: 'expired' }]);
});

it('rejects a scoped admission when a prepared media probe has failed', async () => {
  const f = fixture(); await f.choose(media('1'), media('2'));
  f.api.probeTranscriptionMedia.mockResolvedValueOnce({ ok: false, error: 'transcription_failed' });
  await f.controller.retryProbe('ls-input-1');
  expect(await f.controller.enqueue({ expectedDraftIds: ['ls-input-1', 'ls-input-2'] })).toBeNull();
  expect(f.api.enqueueTranscription).not.toHaveBeenCalled();
  expect(f.controller.getState().drafts).toMatchObject([{ status: 'error' }, { status: 'ready' }]);
});

it('does not return another admission receipt to a scoped confirmation during an in-flight enqueue', async () => {
  const f = fixture(), pending = deferred<Awaited<ReturnType<SubtitleStudioApi['enqueueTranscription']>>>();
  await f.choose(media()); f.api.enqueueTranscription.mockReturnValueOnce(pending.promise);
  const first = f.controller.enqueue();
  expect(await f.controller.enqueue({ expectedDraftIds: ['ls-input-other'] })).toBeNull();
  expect(f.controller.getState().error).toBe('resource_busy');
  pending.resolve(ok({ batchId: task().batchId, tasks: [task()] })); await first;
  expect(f.api.enqueueTranscription).toHaveBeenCalledTimes(1);
});

it('restores editable drafts on definite enqueue rejection but blocks retries after uncertain transport failure', async () => {
  const f = fixture(); await f.choose(media());
  f.api.enqueueTranscription.mockResolvedValueOnce({ ok: false, error: 'needs_configuration' });
  await f.controller.enqueue(); expect(f.controller.getState().drafts[0]!.status).toBe('ready');
  f.api.enqueueTranscription.mockRejectedValueOnce(new Error('response lost'));
  await f.controller.enqueue(); expect(f.controller.getState().drafts[0]!.status).toBe('submission_unknown');
  expect(getTranscriptionReadiness(f.controller.getState()).reason).toBe('uncertain_submission');
  await f.controller.enqueue(); expect(f.api.enqueueTranscription).toHaveBeenCalledTimes(2);
  expect(f.api.revokeTranscriptionMedia).not.toHaveBeenCalled();
});

it('rejects stale task polls across successful removal and refreshes a current snapshot', async () => {
  const f = fixture(); f.api.listTranscriptionTasks.mockResolvedValue(ok([task(undefined, 'completed')])); await f.controller.start();
  const stale = deferred<Awaited<ReturnType<SubtitleStudioApi['listTranscriptionTasks']>>>(); f.api.listTranscriptionTasks.mockReturnValueOnce(stale.promise);
  const detach = f.controller.subscribe(vi.fn()); await tick();
  await f.controller.removeTask(task().taskId); f.api.listTranscriptionTasks.mockResolvedValue(ok([]));
  stale.resolve(ok([task(undefined, 'completed')])); await tick(); await vi.advanceTimersByTimeAsync(1);
  expect(f.controller.getState().tasks).toEqual([]); detach();
});

it('retries a failed or empty task as a new task, keeps the original, and says when the file has to be added again', async () => {
  const failedId = '44444444-4444-4444-8444-444444444444', emptyId = '55555555-5555-4555-8555-555555555555';
  const retried = { ...task('66666666-6666-4666-8666-666666666666'), batchId: '77777777-7777-4777-8777-777777777777', resolvedBackend: 'cpu' as const };
  const f = fixture(); f.api.listTranscriptionTasks.mockResolvedValue(ok([{ ...task(failedId, 'failed'), resolvedBackend: 'cuda', error: { code: 'out_of_memory', stage: 'transcribing' } },
    { ...task(emptyId, 'no_content'), progress: 100 }]));
  await f.controller.start();
  expect(f.controller.getState().tasks[0]!.error).toEqual({ code: 'out_of_memory', stage: 'transcribing' });
  const pending = deferred<Awaited<ReturnType<SubtitleStudioApi['retryTranscriptionTask']>>>();
  f.api.retryTranscriptionTask.mockReturnValueOnce(pending.promise);
  const retry = f.controller.retryTask(failedId, { devicePreference: 'cpu' });
  // One request at a time per task, shown as the task's action.
  expect(f.controller.getState().taskActions).toEqual([failedId]);
  await f.controller.retryTask(failedId); expect(f.api.retryTranscriptionTask).toHaveBeenCalledOnce();
  pending.resolve(ok({ status: 'admitted', admission: { batchId: retried.batchId, tasks: [retried] } })); await retry;
  expect(f.api.retryTranscriptionTask).toHaveBeenCalledWith({ taskId: failedId, devicePreference: 'cpu' });
  expect(f.controller.getState().tasks.map(item => [item.taskId, item.status])).toEqual([[failedId, 'failed'], [emptyId, 'no_content'], [retried.taskId, 'queued']]);
  expect(f.controller.getState().taskActions).toEqual([]);
  // A moved or modified file: the row says so until a later retry or the task is gone.
  await f.controller.retryTask(emptyId, { audioProfile: 'quiet_whisper_v1' });
  expect(f.api.retryTranscriptionTask).toHaveBeenLastCalledWith({ taskId: emptyId, audioProfile: 'quiet_whisper_v1' });
  expect(f.controller.getState().sourceChangedTaskIds).toEqual([emptyId]); expect(f.controller.getState().error).toBeNull();
  f.api.retryTranscriptionTask.mockResolvedValueOnce({ ok: false, error: 'resource_busy' });
  await f.controller.retryTask(emptyId);
  expect(f.controller.getState().sourceChangedTaskIds).toEqual([]); expect(f.controller.getState().error).toBe('resource_busy');
  f.api.listTranscriptionTasks.mockResolvedValue(ok([retried])); await f.controller.retryTask(emptyId); await f.controller.refresh();
  expect(f.controller.getState().sourceChangedTaskIds).toEqual([]);
});

it('keeps cancelling state until a terminal poll and catches failed cancellation', async () => {
  const f = fixture(); f.api.listTranscriptionTasks.mockResolvedValue(ok([task()])); await f.controller.start();
  f.api.cancelTranscriptionTask.mockResolvedValueOnce(ok(task(undefined, 'transcribing')));
  await f.controller.cancelTask(task().taskId); await tick(); expect(f.controller.getState().cancellingTaskIds).toEqual([task().taskId]);
  f.api.listTranscriptionTasks.mockResolvedValue(ok([task(undefined, 'cancelled')])); await vi.advanceTimersByTimeAsync(1000);
  expect(f.controller.getState().cancellingTaskIds).toEqual([]);
  f.api.cancelTranscriptionTask.mockRejectedValueOnce(new Error('private failure')); await f.controller.cancelTask(task().taskId);
  expect(f.controller.getState().error).toBe('transcription_failed'); expect(f.controller.getState().taskActions).toEqual([]);
});

it('polls installation jobs until terminal and does not poll resources for task progress alone', async () => {
  const f = fixture(); await f.controller.start();
  const activeJob = { jobId: 'job-1', resourceId: 'cuda-pack', resourceType: 'accelerator' as const, status: 'acquiring' as const,
    progress: 30, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  f.api.listTranscriptionResources.mockResolvedValue(ok({ ...resources(), jobs: [activeJob] }));
  await f.controller.installResource('cuda-pack'); await tick();
  const calls = f.api.listTranscriptionResources.mock.calls.length;
  await vi.advanceTimersByTimeAsync(2000); expect(f.api.listTranscriptionResources.mock.calls.length).toBeGreaterThan(calls);
  f.api.listTranscriptionResources.mockResolvedValue(ok({ ...resources(), jobs: [{ ...activeJob, status: 'completed' }] }));
  await vi.advanceTimersByTimeAsync(2000); const finished = f.api.listTranscriptionResources.mock.calls.length;
  await vi.advanceTimersByTimeAsync(4000); expect(f.api.listTranscriptionResources).toHaveBeenCalledTimes(finished);
});

it('uses catalog fallback only for the initial untouched default and verifies model/VAD/CUDA readiness', async () => {
  const f = fixture(); const catalog = resources(); catalog.resources[0] = { ...catalog.resources[0]!, resourceId: 'fixture-model' };
  f.api.listTranscriptionResources.mockResolvedValue(ok(catalog)); await f.choose(media());
  expect(f.controller.getState().config.modelId).toBe('fixture-model'); expect(getTranscriptionReadiness(f.controller.getState()).canEnqueue).toBe(true);
  f.controller.setConfig({ ...f.controller.getState().config, modelId: 'absent-model' }); await f.controller.refresh();
  expect(f.controller.getState().config.modelId).toBe('absent-model'); expect(getTranscriptionReadiness(f.controller.getState()).reason).toBe('model_not_ready');
  f.controller.setConfig({ ...f.controller.getState().config, modelId: 'fixture-model', devicePreference: 'cuda' });
  catalog.resources[2] = { ...catalog.resources[2]!, status: 'not_installed' }; await f.controller.refresh();
  expect(getTranscriptionReadiness(f.controller.getState()).reason).toBe('accelerator_not_ready');
  catalog.resources[1] = { ...catalog.resources[1]!, status: 'not_installed' }; await f.controller.refresh();
  expect(getTranscriptionReadiness(f.controller.getState()).reason).toBe('vad_not_ready');
});

it('marks expired drafts without sending enqueue or probe requests', async () => {
  const f = fixture(); await f.choose(media('1', Date.now() + 100));
  await vi.advanceTimersByTimeAsync(100); expect(f.controller.getState().drafts[0]!.status).toBe('expired');
  await f.controller.enqueue(); await f.controller.retryProbe('ls-input-1');
  expect(f.api.enqueueTranscription).not.toHaveBeenCalled(); expect(f.api.probeTranscriptionMedia).not.toHaveBeenCalled();
});

it('publishes shared startup/refresh promises before observers can synchronously reenter them', async () => {
  const f = fixture(); let nestedStart: Promise<void> | undefined, nestedRefresh: Promise<void> | undefined;
  const detach = f.controller.subscribe(() => {
    if (f.controller.getState().phase === 'loading') nestedStart = f.controller.start();
    if (f.controller.getState().refreshing) nestedRefresh = f.controller.refresh();
  });
  const started = f.controller.start(); expect(nestedStart).toBe(started); await started;
  const refreshed = f.controller.refresh(); expect(nestedRefresh).toBe(refreshed); await refreshed;
  expect(f.api.inspectTranscriptionRuntime).toHaveBeenCalledTimes(2); detach();
});

it('ignores invalid audio selection and configuration while preserving accepted choices', async () => {
  const f = fixture(); await f.choose(media());
  f.controller.setAudioStream('ls-input-1', 'not-returned-by-main');
  expect(f.controller.getState().drafts[0]!.audioStreamId).toBe('stream-1'); expect(f.controller.getState().error).toBe('invalid_input');
  const config = f.controller.getState().config;
  f.controller.setConfig({ ...config, advanced: { ...config.advanced, beamSize: 99 } });
  expect(f.controller.getState().config).toBe(config); f.controller.clearError(); expect(f.controller.getState().error).toBeNull();
});

it('turns voice detection on for an audio profile, returns to standard when it is turned off, and submits the choice', async () => {
  const write = vi.fn();
  const f = fixture(undefined, { preferences: { read: () => ({ ...structuredClone(DEFAULT_TRANSCRIPTION_PREFERENCES),
    config: { ...DEFAULT_TRANSCRIPTION_PREFERENCES.config, vadEnabled: false, windowStrategy: 'fixed_v1' } }), write } });
  expect(f.controller.getState().config.advanced).not.toHaveProperty('audioProfile');
  f.controller.setAudioType('quiet_whisper_v1');
  expect(f.controller.getState().config).toMatchObject({ vadEnabled: true, advanced: { audioProfile: 'quiet_whisper_v1' } });
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ config: expect.objectContaining({ vadEnabled: true,
    advanced: expect.objectContaining({ audioProfile: 'quiet_whisper_v1' }) }) }));
  await f.choose(media()); await f.controller.enqueue();
  expect(f.api.enqueueTranscription.mock.calls[0][0].config).toMatchObject({ vadEnabled: true, advanced: { audioProfile: 'quiet_whisper_v1' } });
  f.controller.setConfig({ ...f.controller.getState().config, windowStrategy: 'acoustic_quiet_v1' });
  expect(f.controller.setVadEnabled(false)).toBe(true);
  expect(f.controller.getState().config).toMatchObject({ vadEnabled: false, windowStrategy: 'fixed_v1' });
  expect(f.controller.getState().config.advanced).not.toHaveProperty('audioProfile');
  // Turning it off again, or on, has no audio type to reset.
  expect(f.controller.setVadEnabled(false)).toBe(false); expect(f.controller.setVadEnabled(true)).toBe(false);
  expect(f.controller.getState().config.advanced).not.toHaveProperty('audioProfile');
  f.controller.setAudioType('noisy_music_v1'); f.controller.setAudioType('standard');
  expect(f.controller.getState().config).toMatchObject({ vadEnabled: true });
  expect(f.controller.getState().config.advanced).not.toHaveProperty('audioProfile');
  await f.choose(media('2')); await f.controller.enqueue();
  expect(f.api.enqueueTranscription.mock.calls[1][0].config.advanced).not.toHaveProperty('audioProfile');
  // A profile cannot be submitted without voice detection, even when set directly.
  f.controller.setConfig({ ...f.controller.getState().config, vadEnabled: false, advanced: { ...f.controller.getState().config.advanced, audioProfile: 'noisy_music_v1' } });
  expect(getTranscriptionReadiness(f.controller.getState()).reason).toBe('configuration_invalid');
});

it('falls back to what the chosen model can do, saves and sends that, and never submits a recognize-only model', async () => {
  const write = vi.fn(), english = { ...structuredClone(DEFAULT_TRANSCRIPTION_PREFERENCES), config: { ...DEFAULT_TRANSCRIPTION_PREFERENCES.config, taskMode: 'translate_to_english' as const } };
  const f = fixture(undefined, { preferences: { read: () => english, write } });
  const catalog = resources();
  catalog.resources.push(...['large-v3-turbo-q8_0', 'anime-whisper-q8_0'].map(resourceId => ({ ...catalog.resources[0]!, resourceId, displayName: resourceId, isDefault: false })));
  f.api.listTranscriptionResources.mockResolvedValue(ok(catalog));
  expect(f.controller.getState().config.taskMode).toBe('translate_to_english');
  // The fast model cannot translate: English output returns to the original language.
  f.controller.setConfig({ ...f.controller.getState().config, modelId: 'large-v3-turbo-q8_0' });
  expect(f.controller.getState().config).toMatchObject({ modelId: 'large-v3-turbo-q8_0', taskMode: 'transcribe' });
  expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ config: expect.objectContaining({ modelId: 'large-v3-turbo-q8_0', taskMode: 'transcribe' }) }));
  f.controller.setConfig({ ...f.controller.getState().config, taskMode: 'translate_to_english' });
  expect(f.controller.getState().config.taskMode).toBe('transcribe');
  await f.choose(media()); await f.controller.enqueue();
  expect(f.api.enqueueTranscription.mock.calls[0][0].config).toMatchObject({ modelId: 'large-v3-turbo-q8_0', taskMode: 'transcribe' });
  // A recognize-only model set directly (as an agent could) takes its own language and loses the hint, but cannot start.
  f.controller.setConfig({ ...f.controller.getState().config, modelId: 'anime-whisper-q8_0', advanced: { ...f.controller.getState().config.advanced, initialPrompt: 'Names' } });
  expect(f.controller.getState().config).toMatchObject({ modelId: 'anime-whisper-q8_0', language: 'ja', taskMode: 'transcribe' });
  expect(f.controller.getState().config.advanced).not.toHaveProperty('initialPrompt');
  await f.choose(media('2'));
  expect(getTranscriptionReadiness(f.controller.getState()).reason).toBe('configuration_invalid');
  expect(await f.controller.enqueue()).toBeNull(); expect(f.api.enqueueTranscription).toHaveBeenCalledTimes(1);
  // Saved choices that do not fit their model are fitted as they are read.
  const saved = fixture(undefined, { preferences: { read: () => ({ ...english, config: { ...english.config, modelId: 'large-v3-turbo-q8_0' } }), write: vi.fn() } });
  expect(saved.controller.getState().config).toMatchObject({ modelId: 'large-v3-turbo-q8_0', taskMode: 'transcribe' });
});

it('keeps all production inference defaults aligned with the inherited baseline without output settings', () => {
  const f = fixture(), actual = f.controller.getState().config, baseline = DEFAULT_LOCAL_SUBTITLE_TRANSCRIBER_PREFERENCES;
  for (const key of ['modelId', 'devicePreference', 'language', 'vadEnabled', 'windowStrategy'] as const) expect(actual[key]).toBe(baseline[key]);
  for (const key of ['beamSize', 'temperature', 'vadMinSilenceMs', 'maxCueDurationMs', 'maxCueChars', 'maxLineChars'] as const)
    expect(actual.advanced[key]).toBe(baseline[key]);
  expect(actual.taskMode).toBe(DEFAULT_LOCAL_SUBTITLE_TRANSCRIBER_DRAFT_PREFERENCES.taskMode);
  expect(actual.advanced.initialPrompt ?? '').toBe(DEFAULT_LOCAL_SUBTITLE_TRANSCRIBER_DRAFT_PREFERENCES.initialPrompt);
  expect(actual).not.toHaveProperty('output'); expect(actual).not.toHaveProperty('postAction');
});

it('retains one row without revoking its authority if a malformed duplicate changes sourceKey but reuses its token', async () => {
  const f = fixture(); await f.choose(media());
  await f.choose({ ...media(), sourceKey: 'ls-source-other' });
  expect(f.controller.getState().drafts).toHaveLength(1); expect(f.api.revokeTranscriptionMedia).not.toHaveBeenCalled();
});

it('blocks automatic retry when a successful enqueue response cannot account for captured files', async () => {
  const f = fixture(); await f.choose(media());
  f.api.enqueueTranscription.mockResolvedValueOnce(ok({ batchId: task().batchId, tasks: [] }));
  await f.controller.enqueue(); expect(f.controller.getState().drafts[0]!.status).toBe('submission_unknown');
  await f.controller.enqueue(); expect(f.api.enqueueTranscription).toHaveBeenCalledTimes(1);
  expect(f.api.revokeTranscriptionMedia).not.toHaveBeenCalled();
});

it('does not let a stale resource snapshot erase a resource job just admitted by an install', async () => {
  const f = fixture(); await f.controller.start();
  const stale = deferred<Awaited<ReturnType<SubtitleStudioApi['listTranscriptionResources']>>>();
  f.api.listTranscriptionResources.mockReturnValueOnce(stale.promise);
  const refresh = f.controller.refresh(); await tick();
  const job = { jobId: 'job-fresh', resourceId: 'cuda-pack', resourceType: 'accelerator' as const,
    status: 'acquiring' as const, progress: 10, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  f.api.installTranscriptionResource.mockResolvedValueOnce(ok(job));
  await f.controller.installResource('cuda-pack');
  expect(f.controller.getState().resourceJobs.map(item => item.jobId)).toEqual(['job-fresh']);
  f.api.listTranscriptionResources.mockResolvedValue(ok({ ...resources(), jobs: [job] }));
  stale.resolve(ok(resources())); await refresh; await tick(); await vi.advanceTimersByTimeAsync(1);
  expect(f.controller.getState().resourceJobs.map(item => item.jobId)).toEqual(['job-fresh']);
});

it('remembers which resource jobs import a model file, so their failures are not described as downloads', async () => {
  const f = fixture(); await f.controller.start();
  const id = LOCAL_SUBTITLE_PRODUCTION_CONTRACT.launchModel.id;
  const at = new Date().toISOString();
  f.api.installTranscriptionResource.mockResolvedValueOnce(ok({ jobId: 'job-download', resourceId: id, resourceType: 'model' as const, status: 'acquiring' as const, progress: 1, createdAt: at, updatedAt: at }));
  f.api.importTranscriptionModel.mockResolvedValueOnce(ok({ jobId: 'job-import', resourceId: id, resourceType: 'model' as const, status: 'acquiring' as const, progress: 1, createdAt: at, updatedAt: at }));
  await f.controller.installResource(id); await f.controller.importModel(id);
  expect(f.controller.getState().importJobIds).toEqual(['job-import']);
  // A cancelled file picker starts no job.
  await f.controller.importModel(id);
  expect(f.controller.getState().importJobIds).toEqual(['job-import']);
});

it('does not reset an in-flight cleanup attempt when a view reattaches', async () => {
  const f = fixture(), pending = deferred<Awaited<ReturnType<SubtitleStudioApi['revokeTranscriptionMedia']>>>();
  f.api.revokeTranscriptionMedia.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(ok({ revoked: false }));
  await f.choose(media()); f.controller.removeDraft('ls-input-1'); await tick();
  const detach = f.controller.subscribe(vi.fn());
  pending.resolve({ ok: false, error: 'transcription_failed' }); await tick();
  await vi.advanceTimersByTimeAsync(100); expect(f.api.revokeTranscriptionMedia).toHaveBeenCalledTimes(2);
  expect(f.controller.getState().cleanupPendingCount).toBe(0); detach();
});
