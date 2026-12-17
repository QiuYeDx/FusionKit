import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { STUDIO_CHANNELS } from '../../src/subtitle-studio/ipc-contract';
import { pcm16WavHeader } from '../../src/subtitle-studio/cue-audio';
import { createSubtitleStudioApi } from '../../electron/preload/subtitle-studio-api';
import { assertLegacyStudioChannelAllowed, isPublicStudioChannel } from '../../electron/preload/subtitle-studio-channel-policy';
import { DocumentRepository } from '../../electron/main/subtitle-studio/document-repository';
import { TranslationService } from '../../electron/main/subtitle-studio/translation-service';
import * as modelRuntime from '../../electron/main/ai/model-runtime-client';
import { planTranslation } from '../../electron/main/subtitle-studio/translation-planner';
import { checkpointForPlan } from '../../electron/main/subtitle-studio/translation-recovery';
import type { ExportOptions } from '../../src/subtitle-studio/export-contract';
import type { KnowledgeTrialRequest } from '../../src/subtitle-studio/knowledge-trial-contract';
import type { LibrarySnapshot } from '../../src/translation-knowledge/ipc-contract';
import type { KnowledgeBatchTranslationRequest } from '../../src/subtitle-studio/knowledge-batch-contract';

const adapter = vi.hoisted(() => ({ handlers: new Map<string, Function>(), listeners: new Map<string, Function>(), directory: '', open: vi.fn(), save: vi.fn(), reveal: vi.fn(), openFolder: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => adapter.directory, getAppPath: () => process.cwd() },
  BrowserWindow: { fromWebContents: () => ({}) },
  dialog: { showOpenDialog: adapter.open, showSaveDialog: adapter.save },
  shell: { showItemInFolder: adapter.reveal, openPath: adapter.openFolder },
  ipcMain: { on: (channel: string, handler: Function) => adapter.listeners.set(channel, handler), handle: (channel: string, handler: Function) => adapter.handlers.set(channel, handler), removeAllListeners: (channel: string) => adapter.listeners.delete(channel), removeHandler: (channel: string) => adapter.handlers.delete(channel) },
}));
import { verifyLocalSubtitleRuntimeBundle } from '../../electron/main/subtitle-studio/transcription/native/resource-path';
import { registerSubtitleStudio } from '../../electron/main/subtitle-studio';

let registration: ReturnType<typeof registerSubtitleStudio> | undefined;
let sequence = 0;
const rendererUrl = pathToFileURL(path.join(process.cwd(), 'dist/index.html')).href;
function sender(url = rendererUrl) {
  return Object.assign(new EventEmitter(), { id: ++sequence, mainFrame: { url }, isDestroyed: () => false, send: vi.fn() });
}
function attach(client = sender()) {
  registration!.attach(client as never);
  const event = { sender: client, senderFrame: client.mainFrame, returnValue: null as unknown };
  adapter.listeners.get(STUDIO_CHANNELS.register)!(event, {});
  return { client, capability: event.returnValue, invoke: (method: string, payload: unknown, overrides = {}) => adapter.handlers.get(method)!({ sender: client, senderFrame: client.mainFrame, ...overrides }, { capability: event.returnValue, payload }) };
}
async function setup(content = '[00:01.00]<script>window.injected=true</script>\n', readKnowledge?: () => Promise<LibrarySnapshot>) {
  adapter.directory = await mkdtemp(path.join(tmpdir(), 'studio-ipc-'));
  const source = path.join(adapter.directory, 'sample.lrc');
  await writeFile(source, content);
  adapter.open.mockResolvedValue({ canceled: false, filePaths: [source] });
  registration = registerSubtitleStudio(undefined, readKnowledge);
  const owner = attach();
  const imported = await owner.invoke(STUDIO_CHANNELS.importSubtitle, { encoding: 'utf-8' });
  expect(imported.ok).toBe(true);
  return { owner, doc: imported.value, request: { documentId: imported.value.id, revision: imported.value.revision } };
}
afterEach(async () => {
  await registration?.dispose(); registration = undefined;
  if (adapter.directory) await rm(adapter.directory, { recursive: true, force: true });
  adapter.open.mockReset(); adapter.save.mockReset(); adapter.reveal.mockReset(); adapter.openFolder.mockReset();
  vi.restoreAllMocks();
});

function trialLibrary(): LibrarySnapshot {
  return { generation: 1, data: {
    format: 'fusionkit.translation-knowledge', schemaVersion: 2,
    package: { id: randomUUID(), revision: 1, name: 'IPC trial fixture', description: '', createdAt: '2026-09-14T00:00:00Z', generator: { name: 'IPC test' } },
    collections: [], entries: [], presets: [],
  } };
}
function trialInput(document: { documentId: string; revision: number }): KnowledgeTrialRequest {
  return { ...document, knowledgeGeneration: 1,
    config: { model: { profileId: 'trial-profile', modelKey: 'fixture-model', endpoint: 'https://example.invalid/v1', apiFormat: 'chat_completions' }, language: 'zh-Hans', instructions: '', contextWindow: 8192, maxOutputTokens: 1024, maxBatchCues: 20 },
    knowledge: { version: 2, languagePair: { source: 'en', target: 'zh-Hans' }, collectionIds: [], disabledEntryIds: [] },
  };
}
function mockTrialProvider() {
  return vi.spyOn(modelRuntime, 'sendModelRuntimeText').mockImplementation(async input => ({
    apiFormat: input.model.apiFormat, finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    content: JSON.stringify({ items: (JSON.parse(input.messages[1].content).items as Array<{ id: string }>).map(item => ({ id: item.id, text: '试译结果' })) }),
  }));
}

describe('production Subtitle Studio IPC handler composition', () => {
  it('keeps automatic report inspection read-only, owner-bound and fenced after a document read', async () => {
    const send = mockTrialProvider(), readKnowledge = vi.fn(async () => trialLibrary());
    const { owner, request } = await setup('[00:01]Retained source.\n', readKnowledge);
    const repository = new DocumentRepository(path.join(adapter.directory, 'subtitle-studio/documents'));
    const trackId = randomUUID();
    const before = await repository.transact(request.documentId, request.revision, snapshot => {
      snapshot.document.translationTracks.push({ id: trackId, language: 'zh-Hans', revision: 1, origin: 'ai', entries: {} });
    });
    const initialize = vi.spyOn(TranslationService.prototype, 'initialize');
    const ipc = { sendSync: () => owner.capability,
      invoke: vi.fn((channel: string, envelope: unknown) => adapter.handlers.get(channel)!({ sender: owner.client, senderFrame: owner.client.mainFrame }, envelope)),
      on: vi.fn(), removeListener: vi.fn() };
    const api = createSubtitleStudioApi(ipc), query = { documentId: request.documentId, trackId };
    expect(await api.readAutomaticKnowledgeReport(query)).toEqual({ ok: true, value: { state: 'none' } });
    expect(await repository.readSnapshot(request.documentId)).toEqual(before);
    expect(initialize).not.toHaveBeenCalled();
    expect(readKnowledge).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
    expect(isPublicStudioChannel(STUDIO_CHANNELS.readAutomaticKnowledgeReport)).toBe(true);
    expect(() => assertLegacyStudioChannelAllowed(STUDIO_CHANNELS.readAutomaticKnowledgeReport)).toThrow();
    const other = attach();
    expect(await other.invoke(STUDIO_CHANNELS.readAutomaticKnowledgeReport, query)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.readAutomaticKnowledgeReport, query, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
    for (const invalid of [{ ...query, path: '/forged' }, { ...query, trackId: '../../forged' }, { ...query, apiKey: 'forged' }])
      expect(await owner.invoke(STUDIO_CHANNELS.readAutomaticKnowledgeReport, invalid)).toEqual({ ok: false, error: 'invalid_input' });
    expect(await api.readAutomaticKnowledgeReport({ ...query, trackId: randomUUID() })).toEqual({ ok: false, error: 'revision_conflict' });
    const originalRead = DocumentRepository.prototype.readSnapshot;
    vi.spyOn(DocumentRepository.prototype, 'readSnapshot').mockImplementationOnce(async function (id) {
      const value = await originalRead.call(this, id);
      owner.client.emit('did-start-navigation', {}, 'https://example.invalid', false, true);
      return value;
    });
    expect(await api.readAutomaticKnowledgeReport(query)).toEqual({ ok: false, error: 'access_denied' });
    expect(initialize).not.toHaveBeenCalled();
  });

  it('routes the fixed batch knowledge bridge and creates independent records for owner-scoped files', async () => {
    const send = mockTrialProvider();
    const library = trialLibrary();
    const { owner, request: first } = await setup('[00:01]First file.\n', async () => library);
    const secondPath = path.join(adapter.directory, 'second.lrc');
    await writeFile(secondPath, '[00:01]Second file.\n');
    adapter.open.mockResolvedValueOnce({ canceled: false, filePaths: [secondPath] });
    const imported = await owner.invoke(STUDIO_CHANNELS.importSubtitles, { encoding: 'utf-8' });
    expect(imported.ok).toBe(true);
    const second = imported.value.items[0].ok ? imported.value.items[0].document : undefined;
    expect(second).toBeDefined();
    if (!second) return;
    const ipc = { sendSync: () => owner.capability,
      invoke: vi.fn((channel: string, envelope: unknown) => adapter.handlers.get(channel)!({ sender: owner.client, senderFrame: owner.client.mainFrame }, envelope)),
      on: vi.fn(), removeListener: vi.fn() };
    const api = createSubtitleStudioApi(ipc);
    const input: KnowledgeBatchTranslationRequest = {
      documents: [first, { documentId: second.id, revision: second.revision }], knowledgeGeneration: 1,
      config: trialInput(first).config,
      knowledge: { version: 2, languagePair: { source: 'en', target: 'zh-Hans' }, collectionIds: [], disabledEntryIds: [] },
    };
    const planned = await api.planKnowledgeTranslationBatch(input);
    expect(planned).toMatchObject({ ok: true, value: { readyCount: 2, items: [{ ok: true }, { ok: true }] } });
    if (!planned.ok) throw new Error('Batch plan unavailable');
    expect(send).not.toHaveBeenCalled();
    const other = attach();
    expect(await other.invoke(STUDIO_CHANNELS.createKnowledgeTranslationBatch, { planId: planned.value.planId, apiKey: 'fixture' })).toEqual({ ok: false, error: 'access_denied' });
    expect(await other.invoke(STUDIO_CHANNELS.cancelKnowledgeTranslationBatchPlan, {})).toEqual({ ok: true, value: null });
    const started = await api.createKnowledgeTranslationBatch({ planId: planned.value.planId, apiKey: 'fixture' });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.items.filter(item => item.ok)).toHaveLength(2);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    const firstSnapshot = await new DocumentRepository(path.join(adapter.directory, 'subtitle-studio/documents')).readSnapshot(first.documentId);
    const secondSnapshot = await new DocumentRepository(path.join(adapter.directory, 'subtitle-studio/documents')).readSnapshot(second.id);
    expect(firstSnapshot.document.translationTracks[0].executionRef).toBeDefined();
    expect(secondSnapshot.document.translationTracks[0].executionRef).toBeDefined();
    expect(Object.keys(firstSnapshot.executionRecords ?? {})).toHaveLength(1);
    expect(Object.keys(secondSnapshot.executionRecords ?? {})).toHaveLength(1);
    await api.cancelKnowledgeTranslationBatchPlan({});
    expect(ipc.invoke.mock.calls.map(([channel]) => channel)).toEqual([
      STUDIO_CHANNELS.planKnowledgeTranslationBatch,
      STUDIO_CHANNELS.createKnowledgeTranslationBatch,
      STUDIO_CHANNELS.cancelKnowledgeTranslationBatchPlan,
    ]);
    for (const method of ['planKnowledgeTranslationBatch', 'createKnowledgeTranslationBatch', 'cancelKnowledgeTranslationBatchPlan'] as const) {
      expect(isPublicStudioChannel(STUDIO_CHANNELS[method])).toBe(true);
      expect(isPublicStudioChannel(`${STUDIO_CHANNELS[method]}:internal`)).toBe(false);
      expect(() => assertLegacyStudioChannelAllowed(STUDIO_CHANNELS[method])).toThrow();
    }
    expect(Object.keys(api)).not.toContain('capability');
  });

  it('rejects removed v1 selection fields, forged document access, and stale knowledge generation before reads or model calls', async () => {
    const send = mockTrialProvider();
    const read = vi.fn(async () => trialLibrary());
    const { owner, request } = await setup('[00:01]One sentence.', read);
    const validShared = {
      documents: [request], knowledgeGeneration: 1, config: trialInput(request).config,
      knowledge: { version: 2, languagePair: { source: 'en', target: 'zh-Hans' }, collectionIds: [], disabledEntryIds: [] },
    };
    for (const invalid of [
      { ...validShared, documentTopicIds: [] },
      { ...validShared, knowledge: { ...validShared.knowledge, bindings: [], confirmations: [] } },
      { ...validShared, knowledge: { ...validShared.knowledge, recipeId: randomUUID() } },
      { ...validShared, knowledge: { ...validShared.knowledge, version: 1 } },
    ]) expect(await owner.invoke(STUDIO_CHANNELS.planKnowledgeTranslationBatch, invalid)).toEqual({ ok: false, error: 'invalid_input' });
    expect(read).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
    const other = attach();
    expect(await other.invoke(STUDIO_CHANNELS.planKnowledgeTranslationBatch, validShared)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.planKnowledgeTranslationBatch, validShared, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
    for (const payload of [
      { ...validShared, prepared: {} }, { ...validShared, path: '/tmp/forged' },
      { ...validShared, documents: Array.from({ length: 21 }, () => ({ documentId: randomUUID(), revision: 1 })) },
    ]) expect(await owner.invoke(STUDIO_CHANNELS.planKnowledgeTranslationBatch, payload)).toEqual({ ok: false, error: 'invalid_input' });
    expect(read).not.toHaveBeenCalled();
    expect(await owner.invoke(STUDIO_CHANNELS.planKnowledgeTranslationBatch, { ...validShared, knowledgeGeneration: 2 })).toEqual({ ok: false, error: 'revision_conflict' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(await owner.invoke(STUDIO_CHANNELS.cancelKnowledgeTranslationBatchPlan, { forged: true })).toEqual({ ok: false, error: 'invalid_input' });
    const plan = await owner.invoke(STUDIO_CHANNELS.planKnowledgeTranslationBatch, validShared);
    expect(plan.ok).toBe(true);
    owner.client.emit('did-start-navigation', {}, 'https://example.invalid', false, true);
    expect(await owner.invoke(STUDIO_CHANNELS.createKnowledgeTranslationBatch, { planId: plan.value.planId, apiKey: 'fixture' })).toEqual({ ok: false, error: 'access_denied' });
    expect(send).not.toHaveBeenCalled();
  });

  it('admits whole-file knowledge plans only through the owner-bound fixed bridge', async () => {
    const send = mockTrialProvider(), library = trialLibrary();
    const { owner, request } = await setup(Array.from({ length: 21 }, (_, i) => `[00:${String(i + 1).padStart(2, '0')}]Sentence ${i + 1}.`).join('\n'), async () => library);
    const ipc = { sendSync: () => owner.capability,
      invoke: vi.fn((channel: string, envelope: unknown) => adapter.handlers.get(channel)!({ sender: owner.client, senderFrame: owner.client.mainFrame }, envelope)),
      on: vi.fn(), removeListener: vi.fn() };
    const api = createSubtitleStudioApi(ipc), input = trialInput(request);
    const planned = await api.planKnowledgeTranslation(input);
    expect(planned).toMatchObject({ ok: true, value: { canRun: true, cueCount: 21, batchCount: 2 } });
    if (!planned.ok) throw new Error('Formal plan unavailable');
    const other = attach(), start = { planId: planned.value.planId, apiKey: 'PRIVATE_FORMAL_KEY' };
    await other.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 });
    expect(await other.invoke(STUDIO_CHANNELS.createKnowledgeTranslation, start)).toEqual({ ok: false, error: 'access_denied' });
    expect(await other.invoke(STUDIO_CHANNELS.cancelKnowledgeTranslationPlan, {})).toEqual({ ok: true, value: null });
    expect(send).not.toHaveBeenCalled();
    const admitted = await api.createKnowledgeTranslation(start);
    expect(admitted.ok).toBe(true);
    const repository = new DocumentRepository(path.join(adapter.directory, 'subtitle-studio/documents'));
    await vi.waitFor(async () => expect((await repository.readSnapshot(request.documentId)).tasks[0].status).toBe('completed'));
    const snapshot = await repository.readSnapshot(request.documentId);
    const detail = await api.readExecutionRecord({ documentId: request.documentId, trackId: snapshot.document.translationTracks[0].id, batchOffset: 1 });
    expect(detail).toMatchObject({ ok: true, value: { state: 'available', knowledge: { generation: 1 }, batch: { items: [{ id: 'u21', text: 'Sentence 21.' }] } } });
    expect(JSON.stringify(detail)).not.toContain('PRIVATE_FORMAL_KEY');
    await api.cancelKnowledgeTranslationPlan({});
    for (const method of ['planKnowledgeTranslation', 'createKnowledgeTranslation', 'cancelKnowledgeTranslationPlan'] as const) {
      expect(isPublicStudioChannel(STUDIO_CHANNELS[method])).toBe(true);
      expect(ipc.invoke.mock.calls.some(([channel]) => channel === STUDIO_CHANNELS[method])).toBe(true);
    }
  });

  it('rejects forged formal plan data, subframes and revoked owners before knowledge reads or model calls', async () => {
    const send = mockTrialProvider(), read = vi.fn(async () => trialLibrary());
    const { owner, request } = await setup('[00:01]One sentence.', read), other = attach();
    const input = trialInput(request);
    expect(await other.invoke(STUDIO_CHANNELS.planKnowledgeTranslation, input)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.planKnowledgeTranslation, input, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
    for (const invalid of [{ ...input, prepared: {} }, { ...input, path: '/tmp/forged' }, { ...input, documentTopicIds: [] },
      { ...input, knowledge: { ...input.knowledge, recipeId: randomUUID() } }, { ...input, knowledge: { ...input.knowledge, bindings: [], confirmations: [] } }])
      expect(await owner.invoke(STUDIO_CHANNELS.planKnowledgeTranslation, invalid)).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.createKnowledgeTranslation, { planId: randomUUID(), apiKey: 'fixture', knowledge: {} })).toEqual({ ok: false, error: 'invalid_input' });
    expect(read).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
    const planned = await owner.invoke(STUDIO_CHANNELS.planKnowledgeTranslation, input);
    expect(planned.ok).toBe(true);
    owner.client.emit('did-start-navigation', {}, 'https://example.invalid', false, true);
    expect(await owner.invoke(STUDIO_CHANNELS.createKnowledgeTranslation, { planId: planned.value.planId, apiKey: 'fixture' })).toEqual({ ok: false, error: 'access_denied' });
    expect(send).not.toHaveBeenCalled();
  });

  it('reads one frozen execution batch through the fixed preload after task cleanup, with owner and private data boundaries', async () => {
    const send = mockTrialProvider();
    const { owner, request } = await setup('[00:01]First source.\n[00:02]Second source.\n');
    const config = { ...trialInput(request).config, maxBatchCues: 1 };
    const plan = await owner.invoke(STUDIO_CHANNELS.planTranslation, { ...request, config });
    expect(plan.ok).toBe(true);
    const started = await owner.invoke(STUDIO_CHANNELS.createTranslation, { ...request, planId: plan.value.planId, apiKey: 'PRIVATE_EXECUTION_KEY' });
    expect(started.ok).toBe(true);
    const repository = new DocumentRepository(path.join(adapter.directory, 'subtitle-studio/documents'));
    await vi.waitFor(async () => expect((await repository.readSnapshot(request.documentId)).tasks[0].status).toBe('completed'));
    const snapshot = await repository.readSnapshot(request.documentId);
    const trackId = snapshot.document.translationTracks[0].id;
    const ipc = { sendSync: () => owner.capability,
      invoke: vi.fn((channel: string, envelope: unknown) => adapter.handlers.get(channel)!({ sender: owner.client, senderFrame: owner.client.mainFrame }, envelope)),
      on: vi.fn(), removeListener: vi.fn() };
    const api = createSubtitleStudioApi(ipc);
    const query = { documentId: request.documentId, trackId, batchOffset: 1 };
    const detail = await api.readExecutionRecord(query);
    expect(detail).toMatchObject({ ok: true, value: { state: 'available', batchOffset: 1, totalBatches: 2,
      batch: { items: [{ id: 'u2', text: 'Second source.' }], request: { priorModelTranslations: ['试译结果'] } } } });
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(detail)).not.toContain('PRIVATE_EXECUTION_KEY');
    const page = await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { documentId: request.documentId, revision: snapshot.document.revision, offset: 0 });
    expect(page.value.tasks[0].translation.checkpoint).toEqual({ version: 2 });
    expect(page.value.translationTracks[0].executionRef).toBeDefined();
    for (const forbidden of ['executionRecords', 'baseRequests', 'httpBody', 'PRIVATE_EXECUTION_KEY']) expect(JSON.stringify(page)).not.toContain(forbidden);
    const other = attach();
    expect(await other.invoke(STUDIO_CHANNELS.readExecutionRecord, query)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.readExecutionRecord, query, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
    for (const invalid of [{ ...query, batchOffset: -1 }, { ...query, batchOffset: 100001 }, { ...query, path: '/forged' }, { ...query, apiKey: 'forged' }])
      expect(await owner.invoke(STUDIO_CHANNELS.readExecutionRecord, invalid)).toEqual({ ok: false, error: 'invalid_input' });
    const cleared = await owner.invoke(STUDIO_CHANNELS.removeTask, { documentId: request.documentId, revision: snapshot.document.revision, taskId: started.value.taskId });
    expect(cleared.ok).toBe(true);
    expect(await api.readExecutionRecord(query)).toEqual(detail);
    const stored = await repository.readSnapshot(request.documentId);
    expect(stored.tasks).toEqual([]);
    expect(stored.executionRecords).toBeDefined();
    expect(isPublicStudioChannel(STUDIO_CHANNELS.readExecutionRecord)).toBe(true);
  });

  it('runs the three fixed trial methods through the real preload and authorized main handlers without document writes', async () => {
    const send = mockTrialProvider();
    const readKnowledge = vi.fn(async () => trialLibrary());
    const { owner, request } = await setup('[00:01]A source sentence.\n', readKnowledge);
    const initial = await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, offset: 0 });
    const ipc = {
      sendSync: () => owner.capability,
      invoke: vi.fn((channel: string, envelope: unknown) => adapter.handlers.get(channel)!({ sender: owner.client, senderFrame: owner.client.mainFrame }, envelope)),
      on: vi.fn(), removeListener: vi.fn(),
    };
    const api = createSubtitleStudioApi(ipc);
    const input = trialInput(request);
    const planned = await api.planKnowledgeTrial(input);
    expect(planned).toMatchObject({ ok: true, value: { canRun: true, cueCount: 1, documentId: request.documentId, revision: 1 } });
    if (!planned.ok) throw new Error('Trial planning failed.');
    const run = { planId: planned.value.planId, apiKey: 'IPC_TEST_KEY' };
    expect(await api.runKnowledgeTrial(run)).toMatchObject({ ok: true, value: { status: 'completed', requestCount: 1, items: [{ target: '试译结果' }] } });
    expect(await api.cancelKnowledgeTrial({})).toEqual({ ok: true, value: null });
    expect(ipc.invoke.mock.calls).toEqual([
      [STUDIO_CHANNELS.planKnowledgeTrial, { capability: owner.capability, payload: input }],
      [STUDIO_CHANNELS.runKnowledgeTrial, { capability: owner.capability, payload: run }],
      [STUDIO_CHANNELS.cancelKnowledgeTrial, { capability: owner.capability, payload: {} }],
    ]);
    expect(readKnowledge).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].model.apiKey).toBe('IPC_TEST_KEY');
    expect(JSON.stringify(planned)).not.toContain('IPC_TEST_KEY');
    expect(await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, offset: 0 })).toEqual(initial);
    expect(Object.keys(api)).not.toContain('capability');
    expect(Object.keys(api)).not.toContain('invoke');
  });

  it('rejects unauthorized trial plans and forged DTOs and keeps cancellation isolated to its owner', async () => {
    const send = mockTrialProvider();
    const readKnowledge = vi.fn(async () => trialLibrary());
    const { owner, request } = await setup('[00:01]Another sentence.\n', readKnowledge);
    const other = attach();
    const input = trialInput(request);
    expect(await other.invoke(STUDIO_CHANNELS.planKnowledgeTrial, input)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.planKnowledgeTrial, input, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
    for (const payload of [
      { ...input, path: '/private/forged.lrc' },
      { ...input, knowledgeGeneration: undefined },
      { ...input, knowledge: { ...input.knowledge, snapshotId: randomUUID() } },
      { ...input, config: { ...input.config, model: { ...input.config.model, apiKey: 'injected' } } },
    ]) expect(await owner.invoke(STUDIO_CHANNELS.planKnowledgeTrial, payload)).toEqual({ ok: false, error: 'invalid_input' });
    expect(readKnowledge).not.toHaveBeenCalled();
    expect(await owner.invoke(STUDIO_CHANNELS.planKnowledgeTrial, { ...input, knowledgeGeneration: 2 })).toEqual({ ok: false, error: 'revision_conflict' });
    expect(send).not.toHaveBeenCalled();
    const planned = await owner.invoke(STUDIO_CHANNELS.planKnowledgeTrial, input);
    expect(planned.ok).toBe(true);
    const run = { planId: planned.value.planId, apiKey: 'IPC_TEST_KEY' };
    // Even learning the document through listDocuments does not grant another owner's plan.
    await other.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 });
    expect(await other.invoke(STUDIO_CHANNELS.runKnowledgeTrial, run)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.runKnowledgeTrial, { ...run, documentId: request.documentId })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.runKnowledgeTrial, run, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.cancelKnowledgeTrial, { owner: other.client.id })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await other.invoke(STUDIO_CHANNELS.cancelKnowledgeTrial, {})).toEqual({ ok: true, value: null });
    expect(send).not.toHaveBeenCalled();
    expect(await owner.invoke(STUDIO_CHANNELS.runKnowledgeTrial, run)).toMatchObject({ ok: true, value: { status: 'completed', requestCount: 1 } });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('revokes a trial plan with its owner session and rejects reusing it after re-registration', async () => {
    const send = mockTrialProvider();
    const { owner, request } = await setup('[00:01]Session-bound sample.\n', async () => trialLibrary());
    const planned = await owner.invoke(STUDIO_CHANNELS.planKnowledgeTrial, trialInput(request));
    expect(planned.ok).toBe(true);
    const run = { planId: planned.value.planId, apiKey: 'IPC_TEST_KEY' };
    const replacement = attach(owner.client);
    expect(replacement.capability).not.toEqual(owner.capability);
    for (const [channel, payload] of [
      [STUDIO_CHANNELS.planKnowledgeTrial, trialInput(request)],
      [STUDIO_CHANNELS.runKnowledgeTrial, run],
      [STUDIO_CHANNELS.cancelKnowledgeTrial, {}],
    ] as const) expect(await owner.invoke(channel, payload)).toEqual({ ok: false, error: 'access_denied' });
    await replacement.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 });
    expect(await replacement.invoke(STUDIO_CHANNELS.runKnowledgeTrial, run)).toEqual({ ok: false, error: 'access_denied' });
    expect(send).not.toHaveBeenCalled();
  });

  it('exposes exactly the public trial channels and rejects internal, suffixed and legacy bridge access', async () => {
    const methods = ['planKnowledgeTrial', 'runKnowledgeTrial', 'cancelKnowledgeTrial'] as const;
    for (const method of methods) {
      expect(isPublicStudioChannel(STUDIO_CHANNELS[method])).toBe(true);
      expect(isPublicStudioChannel(`${STUDIO_CHANNELS[method]}:internal`)).toBe(false);
      expect(() => assertLegacyStudioChannelAllowed(STUDIO_CHANNELS[method])).toThrow();
    }
    for (const channel of [STUDIO_CHANNELS.register, STUDIO_CHANNELS.changed, STUDIO_CHANNELS.importDroppedSubtitles, 'subtitle-studio:internal:run-knowledge-trial', 'subtitle-studio:invoke']) {
      expect(isPublicStudioChannel(channel)).toBe(false);
    }
    const ipc = { sendSync: () => null, invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() };
    const api = createSubtitleStudioApi(ipc);
    expect(await api.planKnowledgeTrial(trialInput({ documentId: randomUUID(), revision: 1 }))).toEqual({ ok: false, error: 'access_denied' });
    expect(await api.runKnowledgeTrial({ planId: randomUUID(), apiKey: 'IPC_TEST_KEY' })).toEqual({ ok: false, error: 'access_denied' });
    expect(await api.cancelKnowledgeTrial({})).toEqual({ ok: false, error: 'access_denied' });
    expect(ipc.invoke).not.toHaveBeenCalled();
    for (const internal of ['invoke', 'register', 'capability', 'internal']) expect(api).not.toHaveProperty(internal);
  });

  it('plays original audio through owner-bound fixed channels without exposing media paths', async () => {
    const { owner, doc } = await setup();
    // Two seconds of a 440 Hz tone beside the imported sample.lrc.
    const samples = new Int16Array(96000).map((_, i) => Math.round(Math.sin(2 * Math.PI * 440 * i / 48000) * 8000));
    await writeFile(path.join(adapter.directory, 'sample.wav'), Buffer.concat([pcm16WavHeader(samples.byteLength, 48000, 1), new Uint8Array(samples.buffer)]));
    const chosen = path.join(adapter.directory, 'picked', 'Interview take 2.wav');
    await mkdir(path.dirname(chosen)); await writeFile(chosen, await readFile(path.join(adapter.directory, 'sample.wav')));
    for (const method of ['getCueMedia', 'chooseCueMedia', 'clearCueMedia', 'readCueAudio'] as const) {
      expect(isPublicStudioChannel(STUDIO_CHANNELS[method])).toBe(true);
      expect(isPublicStudioChannel(`${STUDIO_CHANNELS[method]}:internal`)).toBe(false);
    }
    const media = { documentId: doc.id };
    const status = await owner.invoke(STUDIO_CHANNELS.getCueMedia, media);
    expect(status).toEqual({ ok: true, value: { status: 'ready', via: 'matched', name: 'sample.wav' } });
    const page = await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { documentId: doc.id, revision: doc.revision, offset: 0 });
    const read = { documentId: doc.id, target: { cueIds: [page.value.cues[0].id] }, padMs: 0 };
    const audio = await owner.invoke(STUDIO_CHANNELS.readCueAudio, read);
    // The clip is cut with the bundled ffmpeg; without a staged runtime the channel says so instead.
    if (await verifyLocalSubtitleRuntimeBundle({ environment: { mode: 'development', appRoot: process.cwd() }, scope: 'media' }).then(() => true, () => false)) {
      expect(audio.ok && audio.value).toMatchObject({ kind: 'clip', mimeType: 'audio/wav', startMs: 1000, endMs: 6000 });
      // The tone ends at two seconds, so the decoded audio does too.
      expect((audio.value.bytes.length - 44) / 96000).toBeCloseTo(1, 1);
    } else expect(audio).toEqual({ ok: true, value: { kind: 'unavailable', reason: 'runtime_unavailable' } });
    const directory = await realpath(adapter.directory);
    expect(JSON.stringify({ ...audio.value, bytes: undefined })).not.toContain(path.basename(directory));
    expect(await attach().invoke(STUDIO_CHANNELS.readCueAudio, read)).toEqual({ ok: false, error: 'access_denied' });
    expect(await attach().invoke(STUDIO_CHANNELS.getCueMedia, media)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.readCueAudio, { ...read, path: adapter.directory })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.chooseCueMedia, { ...media, path: chosen })).toEqual({ ok: false, error: 'invalid_input' });
    adapter.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await owner.invoke(STUDIO_CHANNELS.chooseCueMedia, media)).toEqual({ ok: true, value: null });
    adapter.open.mockResolvedValueOnce({ canceled: false, filePaths: [chosen] });
    expect(await owner.invoke(STUDIO_CHANNELS.chooseCueMedia, media)).toEqual({ ok: true, value: { status: 'ready', via: 'linked', name: 'Interview take 2.wav' } });
    expect(adapter.open.mock.calls.at(-1)?.[1]).toMatchObject({ properties: ['openFile'], defaultPath: directory });
    expect(await owner.invoke(STUDIO_CHANNELS.clearCueMedia, media)).toEqual({ ok: true, value: { status: 'ready', via: 'matched', name: 'sample.wav' } });
    const ipc = { sendSync: () => null, invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() };
    const api = createSubtitleStudioApi(ipc);
    for (const method of ['getCueMedia', 'chooseCueMedia', 'clearCueMedia', 'readCueAudio', 'recognizeCue', 'cancelCueRecognition'] as const) expect(typeof api[method]).toBe('function');
    // Recognizing again: fixed public channels, owner-bound documents, strict requests.
    for (const method of ['recognizeCue', 'cancelCueRecognition'] as const) {
      expect(isPublicStudioChannel(STUDIO_CHANNELS[method])).toBe(true);
      expect(isPublicStudioChannel(`${STUDIO_CHANNELS[method]}:internal`)).toBe(false);
    }
    const recognize = { documentId: doc.id, cueId: page.value.cues[0].id, modelId: 'large-v3-q5_0', language: 'auto' };
    expect(await attach().invoke(STUDIO_CHANNELS.recognizeCue, recognize)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.recognizeCue, { ...recognize, filePath: adapter.directory })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.cancelCueRecognition, {})).toEqual({ ok: true, value: null });
    // Previewing a whole-document shift reads only: owner-bound, strict, and revision-checked.
    expect(typeof api.previewCueShift).toBe('function');
    expect(isPublicStudioChannel(STUDIO_CHANNELS.previewCueShift)).toBe(true);
    const shift = { documentId: doc.id, revision: page.value.summary.revision, deltaMs: -500 };
    expect(await attach().invoke(STUDIO_CHANNELS.previewCueShift, shift)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.previewCueShift, { ...shift, deltaMs: 0 })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.previewCueShift, { ...shift, revision: shift.revision + 1 })).toEqual({ ok: false, error: 'revision_conflict' });
    expect(await owner.invoke(STUDIO_CHANNELS.previewCueShift, shift)).toEqual({ ok: true, value: { count: page.value.summary.cueCount } });
    expect(await owner.invoke(STUDIO_CHANNELS.previewCueShift, { ...shift, deltaMs: -page.value.cues[0].timing.startMs - 1 }))
      .toEqual({ ok: true, value: { count: page.value.summary.cueCount, problem: 'negative' } });
    // The stretch preview reads only, like the shift preview.
    expect(typeof api.previewCueStretch).toBe('function');
    expect(isPublicStudioChannel(STUDIO_CHANNELS.previewCueStretch)).toBe(true);
    const stretch = { documentId: doc.id, revision: page.value.summary.revision, ratio: { num: 1001, den: 960 } };
    expect(await attach().invoke(STUDIO_CHANNELS.previewCueStretch, stretch)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.previewCueStretch, { ...stretch, ratio: { num: 3, den: 1 } })).toEqual({ ok: false, error: 'invalid_input' });
    const lastStart = (await owner.invoke(STUDIO_CHANNELS.previewCueStretch, stretch) as { ok: true; value: { count: number; lastBeforeMs: number; lastAfterMs: number } }).value;
    expect(lastStart).toMatchObject({ count: page.value.summary.cueCount });
    expect(lastStart.lastAfterMs).toBe(Math.round(lastStart.lastBeforeMs * 1001 / 960));
    expect((await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { documentId: doc.id, revision: page.value.summary.revision, offset: 0 }) as { ok: boolean }).ok).toBe(true);
    // Suggesting where to split reads only, like the shift preview.
    expect(typeof api.suggestCueSplit).toBe('function');
    expect(isPublicStudioChannel(STUDIO_CHANNELS.suggestCueSplit)).toBe(true);
    const split = { documentId: doc.id, revision: page.value.summary.revision, cueId: page.value.cues[0].id, offset: 1 };
    expect(await attach().invoke(STUDIO_CHANNELS.suggestCueSplit, split)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.suggestCueSplit, { ...split, offset: 0 })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.suggestCueSplit, split)).toMatchObject({ ok: true, value: { basis: expect.any(String), splitMs: expect.any(Number) } });
    // Searching reads only as well.
    expect(typeof api.searchCues).toBe('function');
    expect(isPublicStudioChannel(STUDIO_CHANNELS.searchCues)).toBe(true);
    const search = { documentId: doc.id, revision: page.value.summary.revision, query: page.value.cues[0].source.plain.slice(0, 2), field: 'source' as const, matchCase: true };
    expect(await attach().invoke(STUDIO_CHANNELS.searchCues, search)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.searchCues, { ...search, query: '  ' })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.searchCues, { ...search, trackId: randomUUID() })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.searchCues, search)).toMatchObject({ ok: true, value: { cues: expect.arrayContaining([expect.objectContaining({ cueId: page.value.cues[0].id })]), truncated: false } });
    // Regular expressions and whole words; an invalid pattern has its own error.
    const escaped = search.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(await owner.invoke(STUDIO_CHANNELS.searchCues, { ...search, query: escaped, regex: true, wholeWord: false })).toMatchObject({ ok: true, value: { cues: expect.arrayContaining([expect.objectContaining({ cueId: page.value.cues[0].id })]) } });
    expect(await owner.invoke(STUDIO_CHANNELS.searchCues, { ...search, query: '(', regex: true })).toEqual({ ok: false, error: 'invalid_pattern' });
    expect(await owner.invoke(STUDIO_CHANNELS.searchCues, { ...search, regex: 'yes' })).toEqual({ ok: false, error: 'invalid_input' });
  }, 30_000);

  it('reveals a bound source folder without granting path or cross-owner authority', async () => {
    const { owner, doc } = await setup();
    adapter.openFolder.mockResolvedValue('');
    const payload = { kind: 'document', id: doc.id };
    expect(await owner.invoke(STUDIO_CHANNELS.revealSource, payload)).toEqual({ ok: true, value: null });
    expect(adapter.openFolder).toHaveBeenCalledWith(await realpath(adapter.directory));
    adapter.openFolder.mockClear();
    expect(await attach().invoke(STUDIO_CHANNELS.revealSource, payload)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.revealSource, { ...payload, path: adapter.directory })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.revealSource, payload, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
    await writeFile(path.join(adapter.directory, 'sample.lrc'), 'replaced input');
    expect(await owner.invoke(STUDIO_CHANNELS.revealSource, payload)).toEqual({ ok: false, error: 'output_write_failed' });
    expect(adapter.openFolder).not.toHaveBeenCalled();
  });

  it('imports native dropped files with per-file results and rejects other frames and forged payload fields', async () => {
    const parent = path.resolve('test-results'); await mkdir(parent, { recursive: true });
    adapter.directory = await mkdtemp(path.join(parent, 'studio-drop-ipc-'));
    const first = path.join(adapter.directory, 'one.vtt'); const second = path.join(adapter.directory, 'two.lrc');
    const unsupported = path.join(adapter.directory, 'notes.txt'); const folder = path.join(adapter.directory, 'folder');
    await writeFile(first, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOne\n'); await writeFile(second, '[00:01]Two\n');
    await writeFile(unsupported, 'not subtitles'); await mkdir(folder);
    registration = registerSubtitleStudio(); const owner = attach();
    const input = { encoding: 'utf-8', paths: [first, second, unsupported, folder] };
    expect(await owner.invoke(STUDIO_CHANNELS.importDroppedSubtitles, input, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.importDroppedSubtitles, { ...input, source: 'picker' })).toEqual({ ok: false, error: 'invalid_input' });
    const imported = await owner.invoke(STUDIO_CHANNELS.importDroppedSubtitles, input);
    expect(imported).toMatchObject({ ok: true, value: { items: [{ ok: true, document: { origin: { format: 'vtt' } } }, { ok: true }, { ok: false, error: 'unsupported_feature' }, { ok: false, error: 'invalid_input' }] } });
    expect(adapter.open).not.toHaveBeenCalled();
    const summary = imported.value.items[0].document;
    expect(await owner.invoke(STUDIO_CHANNELS.getSourceLocation, { documentId: summary.id })).toEqual({ ok: true, value: { status: 'ready', origin: 'input' } });
    expect(JSON.stringify(imported)).not.toContain(adapter.directory);
    expect(await readFile(first, 'utf8')).toContain('WEBVTT');
  });

  it('exports beside the persisted source without a picker and fences source rebinding against old plans', async () => {
    const { owner, request } = await setup('[00:01]Preserve input\n');
    const other = attach();
    expect(await other.invoke(STUDIO_CHANNELS.getSourceLocation, { documentId: request.documentId })).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.selectSourceDirectory, { documentId: request.documentId, path: 'C:\\forged' })).toEqual({ ok: false, error: 'invalid_input' });
    const options: ExportOptions = { mode: 'source', format: 'lrc', order: 'source-first', encoding: 'utf-8', bom: false, newline: 'lf', incomplete: 'block', missingEnd: { mode: 'block' } };
    const planned = await owner.invoke(STUDIO_CHANNELS.planExport, { ...request, options });
    expect(planned).toMatchObject({ ok: true, value: { fileName: 'sample.lrc', sourceLocation: { status: 'ready', origin: 'input' } } });
    const openCount = adapter.open.mock.calls.length;
    const exported = await owner.invoke(STUDIO_CHANNELS.exportDocument, { ...request, planId: planned.value.planId, acceptedLosses: [], destination: 'source-directory' });
    expect(exported).toMatchObject({ ok: true, value: { fileName: 'sample (1).lrc' } });
    expect(adapter.open).toHaveBeenCalledTimes(openCount); expect(adapter.save).not.toHaveBeenCalled();
    expect(await readFile(path.join(adapter.directory, 'sample.lrc'), 'utf8')).toBe('[00:01]Preserve input\n');
    expect(await owner.invoke(STUDIO_CHANNELS.exportSource, { ...request, destination: 'source-directory' })).toMatchObject({ ok: true, value: { fileName: 'sample (2).lrc' } });
    expect(await readFile(path.join(adapter.directory, 'sample (2).lrc'), 'utf8')).toBe('[00:01]Preserve input\n');
    const next = await owner.invoke(STUDIO_CHANNELS.planExport, { ...request, options });
    const replacement = path.join(adapter.directory, 'chosen'); await mkdir(replacement);
    adapter.open.mockResolvedValueOnce({ canceled: false, filePaths: [replacement] });
    expect(await owner.invoke(STUDIO_CHANNELS.selectSourceDirectory, { documentId: request.documentId })).toMatchObject({ ok: true, value: { status: 'ready', origin: 'user-selected-directory' } });
    expect(await owner.invoke(STUDIO_CHANNELS.exportDocument, { ...request, planId: next.value.planId, acceptedLosses: [], destination: 'source-directory' })).toEqual({ ok: false, error: 'revision_conflict' });
    await registration!.dispose(); registration = registerSubtitleStudio();
    const reopened = attach(); await reopened.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 });
    expect(await reopened.invoke(STUDIO_CHANNELS.getSourceLocation, { documentId: request.documentId })).toMatchObject({ ok: true, value: { status: 'ready', origin: 'user-selected-directory' } });
  });

  it('reports an unreadable historical document without blocking native import, preview or restart', async () => {
    adapter.directory = await mkdtemp(path.join(tmpdir(), 'studio-ipc-'));
    const brokenId = randomUUID();
    const folder = path.join(adapter.directory, 'subtitle-studio', 'documents', brokenId);
    await mkdir(folder, { recursive: true });
    const pointer = JSON.stringify({ schemaVersion: 1, generation: randomUUID() });
    await writeFile(path.join(folder, 'current.json'), pointer);
    const source = path.join(adapter.directory, 'new.lrc');
    await writeFile(source, '[00:01]Still usable\n');
    adapter.open.mockResolvedValue({ canceled: false, filePaths: [source] });
    registration = registerSubtitleStudio();
    const owner = attach();
    expect(await owner.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toMatchObject({ ok: true, value: { total: 0, unavailableDocuments: 1 } });
    const imported = await owner.invoke(STUDIO_CHANNELS.importSubtitle, { encoding: 'utf-8' });
    expect(imported.ok).toBe(true);
    expect(adapter.open).toHaveBeenCalledTimes(1);
    expect(await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { documentId: imported.value.id, revision: 1, offset: 0 })).toMatchObject({ ok: true, value: { cues: [{ source: { plain: 'Still usable' } }] } });
    registration.dispose(); registration = registerSubtitleStudio();
    expect(await attach().invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toMatchObject({ ok: true, value: { total: 1, unavailableDocuments: 1 } });
    expect(await readFile(path.join(folder, 'current.json'), 'utf8')).toBe(pointer);
  });
  const exportOptions: ExportOptions = { mode: 'source', format: 'lrc', order: 'source-first', encoding: 'utf-8', bom: false, newline: 'lf', incomplete: 'block', missingEnd: { mode: 'block' } };
  it('imports a native multiple selection with ordered independent failures and a bounded selection size', async () => {
    const { owner } = await setup();
    const valid = path.join(adapter.directory, '日本語.lrc'); await writeFile(valid, '[00:01]Japanese\n');
    const invalid = path.join(adapter.directory, 'broken.lrc'); await writeFile(invalid, Buffer.from([0xff, 0xfe, 0xff]));
    const other = path.join(adapter.directory, 'second.srt'); await writeFile(other, '1\n00:00:01,000 --> 00:00:02,000\nSecond\n');
    adapter.open.mockResolvedValueOnce({ canceled: false, filePaths: [valid, invalid, other] });
    const result = await owner.invoke(STUDIO_CHANNELS.importSubtitles, { encoding: 'utf-8' });
    expect(adapter.open.mock.calls.at(-1)?.[1].properties).toEqual(['openFile', 'multiSelections']);
    expect(result).toMatchObject({ ok: true, value: { items: [{ fileName: '日本語.lrc', ok: true }, { fileName: 'broken.lrc', ok: false, error: 'encoding_required' }, { fileName: 'second.srt', ok: true }] } });
    expect(await owner.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toMatchObject({ ok: true, value: { total: 3 } });
    const before = adapter.open.mock.calls.length;
    expect(await owner.invoke(STUDIO_CHANNELS.importSubtitles, { encoding: 'utf-8', paths: [valid] })).toEqual({ ok: false, error: 'invalid_input' });
    expect(adapter.open).toHaveBeenCalledTimes(before);
    adapter.open.mockResolvedValueOnce({ canceled: false, filePaths: Array.from({ length: 101 }, (_, index) => path.join(adapter.directory, `${index}.lrc`)) });
    expect(await owner.invoke(STUDIO_CHANNELS.importSubtitles, { encoding: 'utf-8' })).toEqual({ ok: false, error: 'limit_exceeded' });
    adapter.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await owner.invoke(STUDIO_CHANNELS.importSubtitles, { encoding: 'utf-8' })).toEqual({ ok: true, value: null });
  });
  it('reveals and deletes only an enumerated unreadable record using its exact owner grant and recovery token', async () => {
    const { owner, doc } = await setup();
    const brokenId = randomUUID(); const directory = path.join(adapter.directory, 'subtitle-studio', 'documents', brokenId);
    await mkdir(directory); await writeFile(path.join(directory, 'current.json'), '{}');
    const listed = await owner.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 }); const record = listed.value.unavailable[0];
    const request = { documentId: record.id, token: record.token };
    const other = attach();
    for (const method of [STUDIO_CHANNELS.revealUnavailable, STUDIO_CHANNELS.deleteUnavailable]) {
      expect(await other.invoke(method, request)).toEqual({ ok: false, error: 'access_denied' });
      expect(await owner.invoke(method, { ...request, path: adapter.directory })).toEqual({ ok: false, error: 'invalid_input' });
      expect(await owner.invoke(method, { ...request, token: 'a'.repeat(64) })).toEqual({ ok: false, error: 'access_denied' });
      expect(await owner.invoke(method, { ...request, documentId: doc.id })).toEqual({ ok: false, error: 'access_denied' });
    }
    expect(await owner.invoke(STUDIO_CHANNELS.revealUnavailable, request)).toEqual({ ok: true, value: null });
    expect(adapter.reveal).toHaveBeenCalledTimes(1); expect(adapter.reveal).toHaveBeenCalledWith(directory);
    expect(await owner.invoke(STUDIO_CHANNELS.deleteUnavailable, request)).toEqual({ ok: true, value: { cleanupPending: false } });
    expect(await owner.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toMatchObject({ ok: true, value: { total: 1, unavailableDocuments: 0, unavailable: [] } });
    registration!.dispose(); registration = registerSubtitleStudio();
    expect(await attach().invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toMatchObject({ ok: true, value: { total: 1, unavailableDocuments: 0 } });
    expect(await readFile(path.join(adapter.directory, 'sample.lrc'), 'utf8')).toContain('window.injected');
  });
  it('uses one native directory selection for a batch, preserves cancelled plans and rejects revoked or other owners', async () => {
    const { owner, request } = await setup('[00:01]Original\n');
    const planned = await owner.invoke(STUDIO_CHANNELS.planExportBatch, { documents: [request], options: exportOptions });
    expect(planned).toMatchObject({ ok: true, value: { items: [{ ok: true }] } });
    const execute = { batchId: planned.value.batchId, acceptedLosses: [] };
    expect(await attach().invoke(STUDIO_CHANNELS.exportBatch, execute)).toEqual({ ok: false, error: 'access_denied' });
    adapter.open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await owner.invoke(STUDIO_CHANNELS.exportBatch, execute)).toEqual({ ok: true, value: null });
    adapter.open.mockResolvedValueOnce({ canceled: false, filePaths: [adapter.directory] });
    expect(await owner.invoke(STUDIO_CHANNELS.exportBatch, execute)).toMatchObject({ ok: true, value: { items: [{ ok: true, result: { fileName: 'sample (1).lrc' } }] } });
    expect(adapter.open.mock.calls.at(-1)?.[1].properties).toEqual(['openDirectory', 'createDirectory']);
    expect(adapter.save).not.toHaveBeenCalled();
    expect(await readFile(path.join(adapter.directory, 'sample (1).lrc'), 'utf8')).toBe('[00:01.000]Original\n');
    const next = await owner.invoke(STUDIO_CHANNELS.planExportBatch, { documents: [request], options: exportOptions });
    adapter.open.mockImplementationOnce(async () => { owner.client.emit('did-start-navigation', {}, rendererUrl, false, true); return { canceled: false, filePaths: [adapter.directory] }; });
    expect(await owner.invoke(STUDIO_CHANNELS.exportBatch, { batchId: next.value.batchId, acceptedLosses: [] })).toEqual({ ok: false, error: 'access_denied' });
    await expect(readFile(path.join(adapter.directory, 'sample.source (1).lrc'))).rejects.toThrow();
  });
  it('validates export plans and exposes only fixed public export methods', async () => {
    const { owner, request } = await setup('[00:01.00]Original\n');
    const other = attach();
    const payload = { ...request, options: exportOptions };
    expect(await other.invoke(STUDIO_CHANNELS.planExport, payload)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.planExport, { ...payload, path: '/private/forged' })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.planExport, { ...payload, options: { ...exportOptions, unsafe: true } })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.planExport, { ...payload, revision: 2 })).toEqual({ ok: false, error: 'revision_conflict' });
    const planned = await owner.invoke(STUDIO_CHANNELS.planExport, payload);
    expect(planned).toMatchObject({ ok: true, value: { documentId: request.documentId, revision: 1, cueCount: 1 } });
    expect(planned.value.planId).toBeTypeOf('string');
    expect(planned.value).not.toHaveProperty('bytes');
    expect(planned.value).not.toHaveProperty('path');
    const commit = { ...request, planId: planned.value.planId, acceptedLosses: [] };
    expect(await other.invoke(STUDIO_CHANNELS.exportDocument, commit)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.exportDocument, { ...commit, path: '/private/forged' })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.exportDocument, { ...commit, acceptedLosses: ['unknown'] })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.exportDocument, { ...commit, acceptedLosses: ['styles_removed'] })).toEqual({ ok: false, error: 'invalid_input' });
    expect(adapter.save).not.toHaveBeenCalled();
    const capability = randomUUID();
    const ipc = { sendSync: () => capability, invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(), removeListener: vi.fn() };
    const api = createSubtitleStudioApi(ipc);
    await api.planExport(payload); await api.exportDocument(commit);
    expect(ipc.invoke.mock.calls).toEqual([[STUDIO_CHANNELS.planExport, { capability, payload }], [STUDIO_CHANNELS.exportDocument, { capability, payload: commit }]]);
  });
  it('keeps a cancelled export plan and publishes its original revision after a new commit during native save', async () => {
    const { owner, request } = await setup('[00:01.00]Original\n');
    const planned = await owner.invoke(STUDIO_CHANNELS.planExport, { ...request, options: exportOptions });
    const commit = { ...request, planId: planned.value.planId, acceptedLosses: [] };
    adapter.save.mockResolvedValueOnce({ canceled: true });
    expect(await owner.invoke(STUDIO_CHANNELS.exportDocument, commit)).toEqual({ ok: true, value: null });
    let finish!: (value: unknown) => void;
    adapter.save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = owner.invoke(STUDIO_CHANNELS.exportDocument, commit);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const repository = new DocumentRepository(path.join(adapter.directory, 'subtitle-studio/documents'));
    await repository.transact(request.documentId, 1, value => {
      const cue = value.document.cues[0]; cue.sourceRevision++;
      cue.source = { plain: 'New result', spans: [{ text: 'New result', marks: [] }] };
    });
    const output = path.join(adapter.directory, 'frozen.lrc');
    finish({ canceled: false, filePath: output });
    expect(await pending).toMatchObject({ ok: true, value: { fileName: 'frozen.lrc', revision: 1, mode: 'source', partial: false } });
    expect(await readFile(output, 'utf8')).toBe('[00:01.000]Original\n');
    expect((await repository.read(request.documentId)).cues[0].source.plain).toBe('New result');
  });
  it.each(['delete', 'navigate'])('does not publish a frozen export when %s occurs during native save', async action => {
    const { owner, request } = await setup('[00:01.00]Original\n');
    const planned = await owner.invoke(STUDIO_CHANNELS.planExport, { ...request, options: exportOptions });
    let finish!: (value: unknown) => void;
    adapter.save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const output = path.join(adapter.directory, 'preserve.lrc'); await writeFile(output, 'old export');
    const pending = owner.invoke(STUDIO_CHANNELS.exportDocument, { ...request, planId: planned.value.planId, acceptedLosses: [] });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    if (action === 'delete') expect(await owner.invoke(STUDIO_CHANNELS.deleteDocument, request)).toMatchObject({ ok: true });
    else owner.client.emit('did-start-navigation', {}, rendererUrl, false, true);
    finish({ canceled: false, filePath: output });
    expect(await pending).toEqual({ ok: false, error: action === 'delete' ? 'document_unavailable' : 'access_denied' });
    expect(await readFile(output, 'utf8')).toBe('old export');
  });
  it('uses no-clobber index publication when the native default filename is claimed while its dialog is open', async () => {
    const { owner, request } = await setup('[00:01.00]Original\n');
    const planned = await owner.invoke(STUDIO_CHANNELS.planExport, { ...request, options: exportOptions });
    let claimed = '';
    adapter.save.mockImplementationOnce(async (_window, options) => {
      claimed = options.defaultPath; await writeFile(claimed, 'another export');
      return { canceled: false, filePath: claimed };
    });
    const result = await owner.invoke(STUDIO_CHANNELS.exportDocument, { ...request, planId: planned.value.planId, acceptedLosses: [] });
    expect(result).toMatchObject({ ok: true, value: { fileName: 'sample (2).lrc' } });
    expect(await readFile(claimed, 'utf8')).toBe('another export');
    expect(await readFile(path.join(adapter.directory, result.value.fileName), 'utf8')).toBe('[00:01.000]Original\n');
  });
  it.skipIf(process.platform !== 'win32').each(['exportDocument', 'exportSource'] as const)(
    'preserves a claimed Windows default path when native %s returns different path casing', async method => {
      const original = '[00:01.00]Original\n';
      const { owner, request } = await setup(original);
      const payload = method === 'exportDocument'
        ? { ...request, planId: (await owner.invoke(STUDIO_CHANNELS.planExport, { ...request, options: exportOptions })).value.planId, acceptedLosses: [] }
        : request;
      let claimed = '';
      adapter.save.mockImplementationOnce(async (_window, options) => {
        claimed = options.defaultPath;
        await writeFile(claimed, 'another export');
        const filePath = claimed.replace(/^[a-z]:/i, (drive: string) => drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase());
        expect(filePath).not.toBe(claimed);
        return { canceled: false, filePath };
      });
      const result = await owner.invoke(STUDIO_CHANNELS[method], payload);
      expect(result).toMatchObject({ ok: true, value: { fileName: 'sample (2).lrc' } });
      expect(await readFile(claimed, 'utf8')).toBe('another export');
      expect(await readFile(path.join(adapter.directory, 'sample.lrc'), 'utf8')).toBe(original);
      expect(await readFile(path.join(adapter.directory, result.value.fileName), 'utf8'))
        .toBe(method === 'exportSource' ? original : '[00:01.000]Original\n');
    },
  );
  it('rejects cross-owner grants, forged senders/frames/tokens, paths and revisions', async () => {
    const { owner, request } = await setup();
    const other = attach();
    const read = { ...request, offset: 0 };
    expect(await other.invoke(STUDIO_CHANNELS.readDocumentPage, read)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.readDocumentPage, read, { sender: other.client })).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.readDocumentPage, read, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
    expect(await adapter.handlers.get(STUDIO_CHANNELS.listDocuments)!({ sender: owner.client, senderFrame: owner.client.mainFrame }, { capability: randomUUID(), payload: { offset: 0 } })).toEqual({ ok: false, error: 'access_denied' });
    for (const payload of [{ ...read, path: '/private/file' }, { ...read, documentId: '../escape' }, { ...read, revision: 0 }]) expect(await owner.invoke(STUDIO_CHANNELS.readDocumentPage, payload)).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.exportSource, { ...request, revision: 2 })).toEqual({ ok: false, error: 'revision_conflict' });
    expect(adapter.save).not.toHaveBeenCalled();
    expect(adapter.handlers.has('subtitle-studio:invoke')).toBe(false);
    expect(adapter.handlers.has(STUDIO_CHANNELS.changed)).toBe(false);
    expect(await other.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toMatchObject({ ok: true, value: { total: 1, sequence: 1 } });
    expect(await other.invoke(STUDIO_CHANNELS.readDocumentPage, read)).toMatchObject({ ok: true });
    expect(await other.invoke(STUDIO_CHANNELS.deleteDocument, { ...request, revision: 2 })).toEqual({ ok: false, error: 'revision_conflict' });
  });
  it('denies remote registrations and invalidates capabilities on navigation/destruction', async () => {
    const { owner } = await setup();
    expect(attach(sender('https://example.com')).capability).toBeNull();
    owner.client.emit('did-start-navigation', {}, rendererUrl, false, true);
    expect(await owner.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toEqual({ ok: false, error: 'access_denied' });
    const other = attach(); other.client.emit('destroyed');
    expect(await other.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toEqual({ ok: false, error: 'access_denied' });
  });
  it('does not publish an export after deletion while its save dialog is open', async () => {
    const { owner, request } = await setup();
    let resolve!: (value: unknown) => void;
    adapter.save.mockImplementation(() => new Promise(done => { resolve = done; }));
    const exportPath = path.join(adapter.directory, 'export.lrc');
    await writeFile(exportPath, 'previous export');
    const exporting = owner.invoke(STUDIO_CHANNELS.exportSource, request);
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
    expect(await owner.invoke(STUDIO_CHANNELS.deleteDocument, request)).toEqual({ ok: true, value: { cleanupPending: false } });
    resolve({ canceled: false, filePath: exportPath });
    expect(await exporting).toEqual({ ok: false, error: 'document_unavailable' });
    expect(await readFile(exportPath, 'utf8')).toBe('previous export');
    expect(owner.client.send).toHaveBeenCalledWith(STUDIO_CHANNELS.changed, expect.objectContaining({ event: expect.objectContaining({ documentId: request.documentId, deleted: true }) }));
    expect(await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, offset: 0 })).toEqual({ ok: false, error: 'access_denied' });
  });
  it('deletes granted documents in one request at their committed revision with one change event each', async () => {
    const { owner, request } = await setup('[00:01.00]First\n');
    const file = path.join(adapter.directory, 'second.lrc');
    await writeFile(file, '[00:01.00]Second\n');
    adapter.open.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
    const imported = await owner.invoke(STUDIO_CHANNELS.importSubtitle, { encoding: 'utf-8' });
    const second = { documentId: imported.value.id, revision: imported.value.revision };
    const stranger = attach();
    expect(await stranger.invoke(STUDIO_CHANNELS.deleteDocuments, { documents: [request, second] })).toEqual({ ok: true, value: { cleanupPending: false,
      items: [{ documentId: request.documentId, ok: false, error: 'access_denied' }, { documentId: second.documentId, ok: false, error: 'access_denied' }] } });
    for (const payload of [{ documents: [] }, { documents: Array.from({ length: 101 }, () => ({ documentId: randomUUID(), revision: 1 })) }, { documents: [request, request] },
      { documents: [request], force: true }, { documents: [{ ...request, path: '/private' }] }])
      expect(await owner.invoke(STUDIO_CHANNELS.deleteDocuments, payload)).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toMatchObject({ ok: true, value: { total: 2 } });
    // A commit the window has not observed yet is deleted with the rest, not reported as a conflict.
    await new DocumentRepository(path.join(adapter.directory, 'subtitle-studio/documents')).transact(second.documentId, second.revision, snapshot => { snapshot.document.origin.displayName = 'renamed.lrc'; });
    owner.client.send.mockClear();
    expect(await owner.invoke(STUDIO_CHANNELS.deleteDocuments, { documents: [request, second] })).toEqual({ ok: true, value: { cleanupPending: false,
      items: [{ documentId: request.documentId, ok: true }, { documentId: second.documentId, ok: true }] } });
    const events = owner.client.send.mock.calls.filter(([channel]) => channel === STUDIO_CHANNELS.changed).map(([, message]) => message.event);
    expect(events.map(({ documentId, revision, deleted }) => ({ documentId, revision, deleted }))).toEqual([
      { documentId: request.documentId, revision: 2, deleted: true }, { documentId: second.documentId, revision: 3, deleted: true }]);
    expect(events[1].sequence).toBeGreaterThan(events[0].sequence);
    for (const document of [request, second]) expect(await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...document, offset: 0 })).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.deleteDocuments, { documents: [request] })).toEqual({ ok: true, value: { cleanupPending: false, items: [{ documentId: request.documentId, ok: false, error: 'access_denied' }] } });
    expect(await owner.invoke(STUDIO_CHANNELS.listDocuments, { offset: 0 })).toMatchObject({ ok: true, value: { total: 0 } });
  });
  it('routes batch deletion through the fixed preload channel', async () => {
    const capability = randomUUID();
    const ipc = { sendSync: () => capability, invoke: vi.fn(async () => ({ ok: true, value: { items: [], cleanupPending: false } })), on: vi.fn(), removeListener: vi.fn() };
    const payload = { documents: [{ documentId: randomUUID(), revision: 1 }] };
    expect(await createSubtitleStudioApi(ipc).deleteDocuments(payload)).toEqual({ ok: true, value: { items: [], cleanupPending: false } });
    expect(ipc.invoke).toHaveBeenCalledWith(STUDIO_CHANNELS.deleteDocuments, { capability, payload });
    expect(isPublicStudioChannel(STUDIO_CHANNELS.deleteDocuments)).toBe(true);
  });
  it('rejects a delayed dialog response from a revoked owner', async () => {
    const { owner, request } = await setup();
    adapter.save.mockImplementation(async () => {
      owner.client.emit('did-start-navigation', {}, 'https://example.com', false, true);
      return { canceled: false, filePath: path.join(adapter.directory, 'export.lrc') };
    });
    expect(await owner.invoke(STUDIO_CHANNELS.exportSource, request)).toEqual({ ok: false, error: 'access_denied' });
    await expect(readFile(path.join(adapter.directory, 'export.lrc'))).rejects.toThrow();
  });
  it('keeps capabilities and Electron event objects private in the fixed preload API', () => {
    const bus = new EventEmitter();
    const capability = randomUUID();
    const ipc = { sendSync: () => capability, invoke: vi.fn(async () => ({ ok: true })), on: bus.on.bind(bus), removeListener: bus.removeListener.bind(bus) };
    const api = createSubtitleStudioApi(ipc);
    expect(Object.isFrozen(api)).toBe(true);
    expect('invoke' in api || 'capability' in api).toBe(false);
    const listener = vi.fn(); const unsubscribe = api.subscribe(listener);
    const event = { documentId: randomUUID(), sequence: 1, revision: 1, deleted: false };
    bus.emit(STUDIO_CHANNELS.changed, { sender: 'private' }, { capability: randomUUID(), event });
    bus.emit(STUDIO_CHANNELS.changed, {}, { capability, event: { ...event, path: '/private' } });
    expect(listener).not.toHaveBeenCalled();
    bus.emit(STUDIO_CHANNELS.changed, { sender: 'private' }, { capability, event });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(event);
    unsubscribe(); expect(bus.listenerCount(STUDIO_CHANNELS.changed)).toBe(0);
  });

  it('previews, applies and clears bilingual content through the three authorized handlers', async () => {
    const source = '[00:01.00]\u3053\u3093\u306b\u3061\u306f\n[00:01.00]Hello\n[00:03.00]\u307e\u305f\u660e\u65e5\n[00:03.00]See you tomorrow\n';
    const { owner, request, doc } = await setup(source);
    const options = { sourceSide: 'first', splitInline: false, overrides: [] };
    expect(doc.bilingualAvailable).toBe(true);
    const before = await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, offset: 0 });
    expect(await owner.invoke(STUDIO_CHANNELS.previewBilingual, { ...request, options, offset: 0 }))
      .toMatchObject({ ok: true, value: { revision: 1, originalCueCount: 4, cueCount: 2, pairedCount: 2 } });
    expect(await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, offset: 0 })).toEqual(before);
    const applied = await owner.invoke(STUDIO_CHANNELS.applyBilingual, { ...request, options });
    expect(applied).toMatchObject({ ok: true, value: { revision: 2, cueCount: 2, bilingualAvailable: false, bilingualImport: { sourceSide: 'first' } } });
    const page = await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, revision: 2, offset: 0 });
    expect(page.ok).toBe(true);
    expect(page.value.translationTracks[0].origin).toBe('imported');
    expect(page.value.cues.map((cue: { source: { plain: string } }) => cue.source.plain)).toEqual(['\u3053\u3093\u306b\u3061\u306f', '\u307e\u305f\u660e\u65e5']);
    const trackId = page.value.translationTracks[0].id;
    expect(await owner.invoke(STUDIO_CHANNELS.removeTranslationTrack, { ...request, revision: 2, trackId }))
      .toMatchObject({ ok: true, value: { revision: 3, cueCount: 2, bilingualAvailable: false } });
    const cleared = await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, revision: 3, offset: 0 });
    expect(cleared.value.translationTracks).toEqual([]);
    expect(cleared.value.cues).toEqual(page.value.cues);
    expect(await readFile(path.join(adapter.directory, 'sample.lrc'), 'utf8')).toBe(source);
    expect(owner.client.send).toHaveBeenCalledWith(STUDIO_CHANNELS.changed, expect.objectContaining({ event: expect.objectContaining({ documentId: request.documentId, revision: 3 }) }));
  });

  it('rejects forged bilingual options, paths, duplicate overrides and unauthorized documents', async () => {
    const { owner, request } = await setup('[00:01]\u3053\u3093\u306b\u3061\u306f\n[00:01]Hello\n');
    const options = { sourceSide: 'first', splitInline: false, overrides: [] };
    const other = attach();
    const page = await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, offset: 0 });
    const cueId = page.value.cues[0].id;
    for (const method of [STUDIO_CHANNELS.previewBilingual, STUDIO_CHANNELS.applyBilingual]) {
      const valid = { ...request, options, ...(method === STUDIO_CHANNELS.previewBilingual ? { offset: 0 } : {}) };
      expect(await other.invoke(method, valid)).toEqual({ ok: false, error: 'access_denied' });
      expect(await owner.invoke(method, valid, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
      for (const payload of [
        { ...valid, path: '/private/not-authorized.lrc' },
        { ...valid, documentId: '../escape' },
        { ...valid, options: { ...options, sourceSide: 'third' } },
        { ...valid, options: { ...options, splitInline: 'true' } },
        { ...valid, options: { ...options, language: 'en' } },
        { ...valid, options: { ...options, overrides: [{ cueId, splitAt: null }, { cueId, splitAt: null }] } },
        { ...valid, options: { ...options, overrides: [{ cueId, splitAt: -1 }] } },
        { ...valid, options: { ...options, overrides: [{ cueId: randomUUID(), splitAt: null }] } },
      ]) expect(await owner.invoke(method, payload)).toEqual({ ok: false, error: 'invalid_input' });
      expect(await owner.invoke(method, { ...valid, revision: 2 })).toEqual({ ok: false, error: 'revision_conflict' });
    }
    expect(await owner.invoke(STUDIO_CHANNELS.previewBilingual, { ...request, options, offset: -1 })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, offset: 0 })).toEqual(page);
    await owner.invoke(STUDIO_CHANNELS.applyBilingual, { ...request, options });
    const applied = await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { ...request, revision: 2, offset: 0 });
    const trackId = applied.value.translationTracks[0].id;
    const removal = { ...request, revision: 2, trackId };
    expect(await other.invoke(STUDIO_CHANNELS.removeTranslationTrack, removal)).toEqual({ ok: false, error: 'access_denied' });
    expect(await owner.invoke(STUDIO_CHANNELS.removeTranslationTrack, { ...removal, path: '/private/file' })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.removeTranslationTrack, { ...removal, trackId: '../escape' })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.removeTranslationTrack, { ...removal, trackId: randomUUID() })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.removeTranslationTrack, { ...removal, revision: 1 })).toEqual({ ok: false, error: 'revision_conflict' });
    owner.client.emit('did-start-navigation', {}, rendererUrl, false, true);
    expect(await owner.invoke(STUDIO_CHANNELS.removeTranslationTrack, removal)).toEqual({ ok: false, error: 'access_denied' });
  });

  it('routes the public bilingual bridge through fixed channels without leaking its capability', async () => {
    const capability = randomUUID();
    const ipc = { sendSync: () => capability, invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(), removeListener: vi.fn() };
    const api = createSubtitleStudioApi(ipc);
    const request = { documentId: randomUUID(), revision: 1 };
    const options = { sourceSide: 'first' as const, splitInline: false, overrides: [] };
    await api.previewBilingual({ ...request, options, offset: 0 });
    await api.applyBilingual({ ...request, options });
    const trackId = randomUUID();
    await api.removeTranslationTrack({ ...request, trackId });
    expect(ipc.invoke.mock.calls).toEqual([
      [STUDIO_CHANNELS.previewBilingual, { capability, payload: { ...request, options, offset: 0 } }],
      [STUDIO_CHANNELS.applyBilingual, { capability, payload: { ...request, options } }],
      [STUDIO_CHANNELS.removeTranslationTrack, { capability, payload: { ...request, trackId } }],
    ]);
    expect(Object.keys(api)).not.toContain('capability');
  });

  it('guards recovery and cancellation with owner, exact DTO, task identity and document revision', async () => {
    const { owner, request } = await setup('[00:01]A short sentence.\n');
    const repository = new DocumentRepository(path.join(adapter.directory, 'subtitle-studio/documents'));
    const doc = await repository.read(request.documentId);
    const config = { model: { profileId: 'frozen-profile', modelKey: 'fixture', endpoint: 'https://example.invalid/v1', apiFormat: 'chat_completions' as const }, language: 'zh', instructions: '', contextWindow: 8192, maxOutputTokens: 1024, maxBatchCues: 1 };
    const plan = planTranslation(doc, config);
    const taskId = randomUUID(); const trackId = randomUUID();
    const snapshot = await repository.transact(doc.id, doc.revision, value => {
      value.document.translationTracks.push({ id: trackId, revision: 1, language: 'zh', entries: {} });
      value.tasks.push({ id: taskId, trackId, generation: 1, status: 'interrupted', completedBatchIds: [], uncertainBatchIds: [], attempts: 0,
        translation: { config, totalBatches: 1, estimatedInputTokens: plan.batches[0].estimatedInputTokens, outputTokenReserve: 1024,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, checkpoint: checkpointForPlan(plan, doc) } });
    });
    const current = { documentId: doc.id, revision: snapshot.document.revision, taskId };
    const publicPage = await owner.invoke(STUDIO_CHANNELS.readDocumentPage, { documentId: doc.id, revision: snapshot.document.revision, offset: 0 });
    expect(publicPage.value.tasks[0].translation.checkpoint).toEqual({ version: 1 });
    expect(JSON.stringify(publicPage.value.tasks)).not.toContain('cueIds');
    const other = attach();
    for (const method of [STUDIO_CHANNELS.resumeTask, STUDIO_CHANNELS.cancelTask]) {
      const valid = { ...current, ...(method === STUDIO_CHANNELS.resumeTask ? { model: null, apiKey: '' } : {}) };
      expect(await other.invoke(method, valid)).toEqual({ ok: false, error: 'access_denied' });
      expect(await owner.invoke(method, valid, { senderFrame: { url: rendererUrl } })).toEqual({ ok: false, error: 'access_denied' });
      expect(await owner.invoke(method, { ...valid, path: '/private/forged' })).toEqual({ ok: false, error: 'invalid_input' });
      expect(await owner.invoke(method, { ...valid, revision: 1 })).toEqual({ ok: false, error: 'revision_conflict' });
      expect(await owner.invoke(method, { ...valid, taskId: randomUUID() })).toMatchObject({ ok: false });
    }
    expect(await owner.invoke(STUDIO_CHANNELS.resumeTask, { ...current, model: { ...config.model, apiKey: 'not-a-model-field' }, apiKey: '' })).toEqual({ ok: false, error: 'invalid_input' });
    expect(await owner.invoke(STUDIO_CHANNELS.resumeTask, { ...current, model: null, apiKey: '' })).toEqual({ ok: true, value: { taskId } });
    const waiting = await repository.readSnapshot(doc.id);
    expect(waiting.tasks[0].status).toBe('needs_configuration');
    expect(waiting.tasks[0].attempts).toBe(0);
    expect(await owner.invoke(STUDIO_CHANNELS.cancelTask, { ...current, revision: waiting.document.revision })).toEqual({ ok: true, value: { taskId } });
    const cancelled = await repository.readSnapshot(doc.id);
    expect(cancelled.tasks[0].status).toBe('cancelled');
    expect(cancelled.tasks[0].generation).toBeGreaterThan(waiting.tasks[0].generation);
    expect(cancelled.document.cues).toEqual(doc.cues);
    expect(cancelled.document.translationTracks[0].entries).toEqual({});
    expect(await owner.invoke(STUDIO_CHANNELS.resumeTask, { ...current, revision: cancelled.document.revision, model: null, apiKey: '' })).toMatchObject({ ok: false });
  });

  it('routes resume and cancel through fixed preload channels without exposing credentials in events', async () => {
    const capability = randomUUID();
    const ipc = { sendSync: () => capability, invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(), removeListener: vi.fn() };
    const api = createSubtitleStudioApi(ipc);
    const request = { documentId: randomUUID(), revision: 3, taskId: randomUUID() };
    await api.cancelTask(request);
    await api.resumeTask({ ...request, model: null, apiKey: '' });
    expect(ipc.invoke.mock.calls).toEqual([
      [STUDIO_CHANNELS.cancelTask, { capability, payload: request }],
      [STUDIO_CHANNELS.resumeTask, { capability, payload: { ...request, model: null, apiKey: '' } }],
    ]);
    expect(Object.keys(api)).not.toContain('capability');
  });
});
