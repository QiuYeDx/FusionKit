import { BrowserWindow, dialog, type WebContents } from 'electron';
import path from 'node:path';
import { CUE_AUDIO_LIMITS, paddedCueAudioRange } from '../../../src/subtitle-studio/cue-audio';
import type { CueAudioClipper } from './cue-audio-clip';
import { StudioError, type ErrorCode } from '../../../src/subtitle-studio/domain';
import { requestSchemas, type TranscriptionMediaSelection, type TranscriptionResourceJob, type TranscriptionRetryResult } from '../../../src/subtitle-studio/ipc-contract';
import { STUDIO_TRANSCRIPTION_MAX_FILES } from '../../../src/subtitle-studio/transcription/task-contract';
import { localSubtitleAuthorizedMediaSchema, localSubtitleMediaProbeSummarySchema, localSubtitleManagedResourceListSchema, localSubtitleResourceJobSummarySchema } from '../../../src/subtitle-studio/transcription/ipc-contract';
import type { LocalSubtitleOwnerKey } from './transcription/native/authorizations';
import type { TranscriptionRuntime } from './transcription/runtime';
import type { NativeInputSelection } from './drop-input-service';
import { collectTranscriptionMediaPaths, TRANSCRIPTION_MEDIA_EXTENSIONS } from './transcription-paths';

function nativeCode(error: unknown): unknown {
  const value = error && typeof error === 'object' ? error as { code?: unknown; localSubtitleCode?: unknown } : {};
  return value.localSubtitleCode ?? value.code;
}

export function transcriptionIpcError(error: unknown): ErrorCode {
  if (error instanceof StudioError) return error.code;
  const code = nativeCode(error);
  if (typeof code !== 'string') return 'transcription_failed';
  if (code === 'resource_busy') return 'resource_busy';
  if (['owner_released', 'authorization_expired', 'authorization_invalid', 'invalid_token', 'token_expired', 'runtime_closed'].includes(code)) return 'access_denied';
  if (['limit_exceeded', 'queue_full', 'insufficient_disk'].includes(code)) return 'limit_exceeded';
  if (['invalid_configuration', 'invalid_input', 'invalid_ipc_request', 'resource_not_allowed'].includes(code)) return 'invalid_input';
  if (['unsupported_platform', 'unsupported_architecture', 'unsupported_format', 'unsupported_media'].includes(code)) return 'unsupported_feature';
  if (code.endsWith('_missing') || code.endsWith('_invalid') || ['not_initialized', 'runtime_protocol_mismatch'].includes(code)) return 'needs_configuration';
  if (['cancelled', 'aborted'].includes(code)) return 'interrupted';
  return 'transcription_failed';
}

function resourceJob(value: unknown): TranscriptionResourceJob {
  const { error, ...job } = localSubtitleResourceJobSummarySchema.parse(value);
  return { ...job, ...(error ? { error: { code: error.code } } : {}) };
}

/** Both native selection surfaces share authorization, probing and partial results. */
export async function authorizeTranscriptionMedia(selections: readonly NativeInputSelection[], runtime: TranscriptionRuntime, owner: LocalSubtitleOwnerKey, alive: () => void,
  preservePositions = false): Promise<TranscriptionMediaSelection> {
  if (selections.length > STUDIO_TRANSCRIPTION_MAX_FILES) throw new StudioError('limit_exceeded');
  const result: TranscriptionMediaSelection = { items: [] };
  const seen = new Map<string, number>();
  for (const selection of selections) {
    alive();
    const displayName = selection.fileName.replace(/[\u0000-\u001f\u007f]/g, '\ufffd').slice(0, 256);
    if (selection.path === undefined) { result.items.push({ displayName, ok: false, error: selection.error }); continue; }
    const filePath = path.resolve(selection.path);
    const identity = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
    const previous = seen.get(identity);
    if (previous !== undefined) {
      // Tool handoffs need one outcome per input, but never a second probe or authority for an alias.
      if (preservePositions) result.items.push(result.items[previous]);
      continue;
    }
    seen.set(identity, result.items.length);
    let media: ReturnType<typeof localSubtitleAuthorizedMediaSchema.parse> | undefined;
    try {
      media = localSubtitleAuthorizedMediaSchema.parse(await runtime.media.authorizeInput(owner, filePath)); alive();
      const probe = localSubtitleMediaProbeSummarySchema.parse(await runtime.media.probe(owner, media.fileToken)); alive();
      result.items.push({ displayName, ok: true, media, probe });
    } catch (error) {
      alive();
      // Keep issued handles visible after probe failures so retry/revoke remains possible.
      result.items.push({ displayName, ok: false, error: transcriptionIpcError(error), ...(media ? { media } : {}) });
    }
  }
  return result;
}

/** Main-selected paths never become renderer inputs; every operation is owner-bound. */
export async function handleTranscriptionRequest(input: {
  clipper?: Pick<CueAudioClipper, 'claim' | 'decode'>;
  method: string; payload: unknown; sender: WebContents; owner: LocalSubtitleOwnerKey;
  runtime: TranscriptionRuntime; alive: () => void;
}): Promise<unknown> {
  const { method, payload, sender, owner, runtime, alive } = input;
  alive();
  if (method === 'selectTranscriptionMedia') {
    const window = BrowserWindow.fromWebContents(sender);
    if (!window) throw new StudioError('access_denied');
    const selection = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio / Video', extensions: [...TRANSCRIPTION_MEDIA_EXTENSIONS] }] });
    alive();
    if (selection.canceled || !selection.filePaths.length) return null;
    return authorizeTranscriptionMedia(selection.filePaths.map(filePath => ({ path: filePath, fileName: path.basename(filePath) })), runtime, owner, alive);
  }
  if (method === 'authorizeTranscriptionPaths') {
    const { paths, recursive, filesOnly, offset = 0 } = requestSchemas.authorizeTranscriptionPaths.parse(payload);
    const found = await collectTranscriptionMediaPaths(paths, { recursive, filesOnly }); alive();
    // One page at a time: a transcription batch takes a bounded number of media files.
    const page = found.slice(offset, offset + STUDIO_TRANSCRIPTION_MAX_FILES);
    const value = await authorizeTranscriptionMedia(page, runtime, owner, alive, filesOnly);
    return { ...value, matched: found.length, ...(offset + page.length < found.length ? { nextOffset: offset + page.length } : {}) };
  }
  if (method === 'probeTranscriptionMedia') {
    const { fileToken } = requestSchemas.probeTranscriptionMedia.parse(payload);
    const probe = localSubtitleMediaProbeSummarySchema.parse(await runtime.media.probe(owner, fileToken));
    alive();
    return probe;
  }
  if (method === 'revokeTranscriptionMedia') {
    const { fileToken } = requestSchemas.revokeTranscriptionMedia.parse(payload);
    return { revoked: await runtime.media.revokeInput(owner, fileToken) };
  }
  if (method === 'inspectTranscriptionRuntime') return runtime.inspectRuntime();
  if (method === 'listTranscriptionResources') {
    const resources = localSubtitleManagedResourceListSchema.parse(await runtime.resources.list(owner)); alive();
    const status = runtime.resources.status();
    const shared = status && { shared: true as const, revision: status.revision,
      busyResourceIds: [...status.busyResourceIds], ...(status.mutationResourceId ? { mutationResourceId: status.mutationResourceId } : {}),
      migrationIssues: status.migrationIssues.map(issue => ({ code: issue.code, ...(issue.resourceId ? { resourceId: issue.resourceId } : {}) })),
      cleanupPending: status.cleanupPending };
    return { resources, jobs: runtime.resources.snapshot(owner).resourceJobs.map(resourceJob), ...(shared ? { shared } : {}) };
  }
  if (method === 'importTranscriptionModel') {
    const { modelId } = requestSchemas.importTranscriptionModel.parse(payload);
    const window = BrowserWindow.fromWebContents(sender);
    if (!window) throw new StudioError('access_denied');
    const selection = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'GGML', extensions: ['bin'] }] }); alive();
    if (selection.canceled || !selection.filePaths.length) return null;
    return resourceJob(await runtime.resources.importModel({ owner, filePath: selection.filePaths[0], modelId }));
  }
  if (method === 'installTranscriptionResource') return resourceJob(await runtime.resources.install(owner, requestSchemas.installTranscriptionResource.parse(payload).resourceId));
  if (method === 'deleteTranscriptionResource') return runtime.resources.delete(owner, requestSchemas.deleteTranscriptionResource.parse(payload).resourceId);
  if (method === 'cancelTranscriptionResourceJob') return runtime.resources.cancel(owner, requestSchemas.cancelTranscriptionResourceJob.parse(payload).jobId);
  if (method === 'enqueueTranscription') return runtime.tasks.enqueue(owner, requestSchemas.enqueueTranscription.parse(payload));
  if (method === 'readTranscriptionReviewAudio') {
    const { taskId, index, optional } = requestSchemas.readTranscriptionReviewAudio.parse(payload);
    const { clipper } = input;
    if (!clipper) throw new StudioError('needs_configuration');
    const lane = `${owner.webContentsId}:play`;
    const ticket = clipper.claim(lane);
    return runtime.tasks.readReviewAudio(owner, taskId, index, async (file, ordinal, range) => {
      alive();
      const startMs = range.startMs, endMs = Math.min(range.endMs, startMs + CUE_AUDIO_LIMITS.clipMs);
      const truncated = endMs < range.endMs;
      const { clipStartMs, clipEndMs } = paddedCueAudioRange({ startMs, endMs, truncated }, 1000);
      const decoded = await clipper.decode(lane, ticket, file, clipStartMs, clipEndMs, 1, undefined, ordinal);
      alive();
      return decoded.kind === 'wav' ? { kind: 'clip', bytes: decoded.bytes, mimeType: 'audio/wav', revision: 1,
        startMs, endMs, truncated, clipStartMs, clipEndMs, tempo: 1 } : decoded;
    }, optional);
  }
  if (method === 'listTranscriptionReview') {
    const { taskId, offset, limit, optional } = requestSchemas.listTranscriptionReview.parse(payload);
    return runtime.tasks.locateReview(owner, taskId, offset, limit, optional);
  }
  if (method === 'listTranscriptionTasks') return runtime.tasks.list(owner);
  if (method === 'cancelTranscriptionTask') return runtime.tasks.cancel(owner, requestSchemas.cancelTranscriptionTask.parse(payload).taskId);
  if (method === 'removeTranscriptionTask') { await runtime.tasks.remove(owner, requestSchemas.removeTranscriptionTask.parse(payload).taskId); return null; }
  if (method === 'retryTranscriptionTask') {
    const { taskId, ...overrides } = requestSchemas.retryTranscriptionTask.parse(payload);
    try { return { status: 'admitted', admission: await runtime.tasks.retry(owner, taskId, overrides) } satisfies TranscriptionRetryResult; }
    catch (error) {
      // The file was moved or modified since (or its audio track is gone): the user adds it again.
      if (nativeCode(error) === 'media_changed') return { status: 'source_changed' } satisfies TranscriptionRetryResult;
      throw error;
    }
  }
  throw new StudioError('invalid_input');
}
