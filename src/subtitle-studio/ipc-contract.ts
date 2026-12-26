import { z } from 'zod';
import type { ModelErrorCategory } from '../lib/model-error-category';
import { agentTrackOwnerSchema, encodingSchema, idSchema, LIMITS, SUBTITLE_TEXT_FORMATS, translationTrackNameSchema, type ErrorCode, type SubtitleDocument } from './domain';
import { translationConfigSchema, translationModelSchema, translationScopeSchema, type TranslationPlanSummary } from './translation-contract';
import { cueEditOperationSchema, type CueEditResult } from './cue-edit-contract';
import { cueRevisionRequestSchemas, type CueFindResult, type CueRevisionLocation, type CueRevisionResult } from './cue-revision-contract';
import { consistencyRequestSchemas, type ConsistencyResult } from './consistency-contract';
import { cueAudioRequestSchemas, type CueAudioResult, type CueMediaStatus } from './cue-audio';
import { cueRecognizeRequestSchemas, type CueRecognizeResult } from './cue-recognize-contract';
import { cueShiftRequestSchemas, cueStretchRequestSchemas, type CueShiftPreview, type CueStretchPreview } from './cue-shift';
import { cueSplitRequestSchemas, type CueSplitSuggestion } from './cue-split';
import { cueFindRequestSchemas, type CueFindResult as CueSearchResult } from './cue-find';
import { cueReviewRequestSchemas, type CueReviewResult } from './transcription-review';
import type { DocumentSnapshot } from './persistence-contract';
import { bilingualOptionsSchema, type BilingualPreview } from './bilingual-contract';
import { canRevertBilingual, hasBilingualCandidates, isBilingualRecommended } from './bilingual';
import { exportOptionsSchema, exportIssueCodeSchema, exportDestinationSchema, type SourceLocationSummary, type ExportPlanSummary, type ExportResult } from './export-contract';
import { batchRequestSchemas, type BatchImportResult, type DeleteBatchResult, type TranslationBatchPlan, type TranslationBatchResult, type ExportBatchPlan, type ExportBatchResult, type SourceBatchResult, type UnavailableDocument } from './batch-contract';
import { enqueueTranscriptionRequestSchema, STUDIO_TRANSCRIPTION_MAX_FILES, STUDIO_TRANSCRIPTION_PATH_LIMIT, transcriptionTaskConfigSchema, type TranscriptionTaskSummary, type TranscriptionBatchAdmission, type JapaneseAsmrReviewItem } from './transcription/task-contract';
import { TRANSCRIPTION_AUDIO_PROFILES } from './transcription-audio-profiles';
import type { LocalSubtitleAuthorizedMedia, LocalSubtitleMediaProbeSummary, LocalSubtitleManagedResourceSummary } from './transcription/ipc-contract';
import type { LocalSubtitleResourceJobSummary } from './transcription/domain';
import type { SpeechResourcesStatus } from '../speech-resources/events';
import { knowledgeTrialRequestSchemas, type KnowledgeTrialPreview, type KnowledgeTrialResult } from './knowledge-trial-contract';
import { knowledgeBatchRequestSchemas, type KnowledgeBatchTranslationPreview, type KnowledgeBatchTranslationResult } from './knowledge-batch-contract';
import { knowledgeTranslationRequestSchemas, type KnowledgeTranslationPreview } from './knowledge-translation-contract';
import { readExecutionRecordSchema, type ExecutionRecordPage } from './execution-view-contract';
import { readAutomaticKnowledgeReportSchema, type AutomaticKnowledgeReportPage } from './automatic-knowledge-report-contract';
import { summarizeAutomaticExport, type AutomaticExportSummary } from './automatic-export-contract';

export const STUDIO_CHANNELS = {
  readAutomaticKnowledgeReport: 'subtitle-studio:read-automatic-knowledge-report',
  planKnowledgeTranslationBatch: 'subtitle-studio:plan-knowledge-translation-batch',
  createKnowledgeTranslationBatch: 'subtitle-studio:create-knowledge-translation-batch',
  cancelKnowledgeTranslationBatchPlan: 'subtitle-studio:cancel-knowledge-translation-batch-plan',
  planKnowledgeTranslation: 'subtitle-studio:plan-knowledge-translation',
  createKnowledgeTranslation: 'subtitle-studio:create-knowledge-translation',
  cancelKnowledgeTranslationPlan: 'subtitle-studio:cancel-knowledge-translation-plan',
  readExecutionRecord: 'subtitle-studio:read-execution-record',
  planKnowledgeTrial: 'subtitle-studio:plan-knowledge-trial',
  runKnowledgeTrial: 'subtitle-studio:run-knowledge-trial',
  cancelKnowledgeTrial: 'subtitle-studio:cancel-knowledge-trial',
  register: 'subtitle-studio:internal:register',
  importDroppedSubtitles: 'subtitle-studio:internal:import-dropped-subtitles',
  dropTranscriptionMedia: 'subtitle-studio:internal:drop-transcription-media',
  listTranslationTasks: 'subtitle-studio:list-translation-tasks',
  revealSource: 'subtitle-studio:reveal-source',
  getSourceLocation: 'subtitle-studio:get-source-location',
  selectSourceDirectory: 'subtitle-studio:select-source-directory',
  importSubtitle: 'subtitle-studio:import',
  importSubtitles: 'subtitle-studio:import-many',
  importSubtitlePaths: 'subtitle-studio:import-paths',
  revealUnavailable: 'subtitle-studio:reveal-unavailable',
  deleteUnavailable: 'subtitle-studio:delete-unavailable',
  planTranslationBatch: 'subtitle-studio:plan-translation-batch',
  createTranslationBatch: 'subtitle-studio:create-translation-batch',
  planExportBatch: 'subtitle-studio:plan-export-batch',
  exportBatch: 'subtitle-studio:export-batch',
  exportSources: 'subtitle-studio:export-sources',
  deleteDocuments: 'subtitle-studio:delete-documents',
  listDocuments: 'subtitle-studio:list',
  readDocumentPage: 'subtitle-studio:read-page',
  exportSource: 'subtitle-studio:export-source',
  planExport: 'subtitle-studio:plan-export',
  exportDocument: 'subtitle-studio:export-document',
  deleteDocument: 'subtitle-studio:delete-document',
  removeTask: 'subtitle-studio:remove-task',
  planTranslation: 'subtitle-studio:plan-translation',
  createTranslation: 'subtitle-studio:create-translation',
  cancelTask: 'subtitle-studio:cancel-task',
  resumeTask: 'subtitle-studio:resume-task',
  previewBilingual: 'subtitle-studio:preview-bilingual',
  applyBilingual: 'subtitle-studio:apply-bilingual',
  revertBilingual: 'subtitle-studio:revert-bilingual',
  removeTranslationTrack: 'subtitle-studio:remove-translation-track',
  renameTranslationTrack: 'subtitle-studio:rename-translation-track',
  createAgentTranslationTrack: 'subtitle-studio:create-agent-translation-track',
  editCues: 'subtitle-studio:edit-cues',
  locateCueRevision: 'subtitle-studio:locate-cue-revision',
  reviseCues: 'subtitle-studio:revise-cues',
  cancelCueRevision: 'subtitle-studio:cancel-cue-revision',
  findCues: 'subtitle-studio:find-cues',
  checkConsistency: 'subtitle-studio:check-consistency',
  cancelConsistency: 'subtitle-studio:cancel-consistency',
  getCueMedia: 'subtitle-studio:cue-media',
  chooseCueMedia: 'subtitle-studio:choose-cue-media',
  clearCueMedia: 'subtitle-studio:clear-cue-media',
  readCueAudio: 'subtitle-studio:read-cue-audio',
  recognizeCue: 'subtitle-studio:recognize-cue',
  cancelCueRecognition: 'subtitle-studio:cancel-cue-recognition',
  previewCueShift: 'subtitle-studio:preview-cue-shift',
  previewCueStretch: 'subtitle-studio:preview-cue-stretch',
  suggestCueSplit: 'subtitle-studio:suggest-cue-split',
  searchCues: 'subtitle-studio:search-cues',
  reviewCues: 'subtitle-studio:review-cues',
  changed: 'subtitle-studio:changed',
  selectTranscriptionMedia: 'subtitle-studio:select-transcription-media',
  authorizeTranscriptionPaths: 'subtitle-studio:authorize-transcription-paths',
  probeTranscriptionMedia: 'subtitle-studio:probe-transcription-media',
  revokeTranscriptionMedia: 'subtitle-studio:revoke-transcription-media',
  inspectTranscriptionRuntime: 'subtitle-studio:inspect-transcription-runtime',
  listTranscriptionResources: 'subtitle-studio:list-transcription-resources',
  importTranscriptionModel: 'subtitle-studio:import-transcription-model',
  installTranscriptionResource: 'subtitle-studio:install-transcription-resource',
  deleteTranscriptionResource: 'subtitle-studio:delete-transcription-resource',
  cancelTranscriptionResourceJob: 'subtitle-studio:cancel-transcription-resource-job',
  enqueueTranscription: 'subtitle-studio:enqueue-transcription',
  listTranscriptionTasks: 'subtitle-studio:list-transcription-tasks',
  listTranscriptionReview: 'subtitle-studio:list-transcription-review',
  readTranscriptionReviewAudio: 'subtitle-studio:read-transcription-review-audio',
  cancelTranscriptionTask: 'subtitle-studio:cancel-transcription-task',
  removeTranscriptionTask: 'subtitle-studio:remove-transcription-task',
  retryTranscriptionTask: 'subtitle-studio:retry-transcription-task',
} as const;
const transcriptionRefSchema = z.string().min(1).max(256).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/).refine(value => value !== '.' && value !== '..');
export const transcriptionRequestSchemas = {
  selectTranscriptionMedia: z.object({}).strict(),
  // Paths the user typed to the assistant; the assistant checks that before asking, main reads only media.
  authorizeTranscriptionPaths: z.object({
    paths: z.array(z.string().min(1).max(32768).refine(value => !value.includes('\0'))).min(1).max(STUDIO_TRANSCRIPTION_PATH_LIMIT),
    filesOnly: z.literal(true).optional(),
    recursive: z.boolean().optional(),
    offset: z.number().int().min(0).max(100000).optional(),
  }).strict(),
  probeTranscriptionMedia: z.object({ fileToken: transcriptionRefSchema }).strict(),
  revokeTranscriptionMedia: z.object({ fileToken: transcriptionRefSchema }).strict(),
  inspectTranscriptionRuntime: z.object({}).strict(),
  listTranscriptionResources: z.object({}).strict(),
  importTranscriptionModel: z.object({ modelId: transcriptionRefSchema }).strict(),
  installTranscriptionResource: z.object({ resourceId: transcriptionRefSchema }).strict(),
  deleteTranscriptionResource: z.object({ resourceId: transcriptionRefSchema }).strict(),
  cancelTranscriptionResourceJob: z.object({ jobId: transcriptionRefSchema }).strict(),
  enqueueTranscription: enqueueTranscriptionRequestSchema,
  listTranscriptionTasks: z.object({}).strict(),
  listTranscriptionReview: z.object({ taskId: idSchema, offset: z.number().int().min(0).max(200_000), limit: z.number().int().min(1).max(100), optional: z.boolean().optional() }).strict(),
  readTranscriptionReviewAudio: z.object({ taskId: idSchema, index: z.number().int().min(0).max(200_000), optional: z.boolean().optional() }).strict(),
  cancelTranscriptionTask: z.object({ taskId: idSchema }).strict(),
  removeTranscriptionTask: z.object({ taskId: idSchema }).strict(),
  // A failed or empty task again, from its own file and settings; an audio type or device instead when given.
  retryTranscriptionTask: z.object({ taskId: idSchema, audioProfile: z.enum(TRANSCRIPTION_AUDIO_PROFILES).optional(),
    devicePreference: transcriptionTaskConfigSchema.shape.devicePreference.optional() }).strict(),
};
// Paths are sent only by the dedicated preload File method, never public invoke.
export const droppedSubtitlesRequestSchema = z.object({
  encoding: encodingSchema,
  paths: z.array(z.string().min(1).max(32768).refine(value => !value.includes('\0'))).min(1).max(100),
}).strict();
export const droppedTranscriptionMediaRequestSchema = z.object({
  paths: z.array(z.string().min(1).max(32768).refine(value => !value.includes('\0'))).min(1).max(STUDIO_TRANSCRIPTION_MAX_FILES),
}).strict();
export const requestSchemas = {
  readAutomaticKnowledgeReport: readAutomaticKnowledgeReportSchema,
  readExecutionRecord: readExecutionRecordSchema,
  ...knowledgeTrialRequestSchemas,
  ...knowledgeTranslationRequestSchemas,
  ...knowledgeBatchRequestSchemas,
  ...transcriptionRequestSchemas,
  listTranslationTasks: z.object({ offset: z.number().int().min(0).max(100000000), pageSize: z.number().int().min(1).max(100), taskIds: z.array(idSchema).max(100).refine(ids => new Set(ids).size === ids.length).optional() }).strict(),
  revealSource: z.object({ kind: z.enum(['document', 'transcription']), id: idSchema }).strict(),
  getSourceLocation: z.object({ documentId: idSchema }).strict(),
  selectSourceDirectory: z.object({ documentId: idSchema }).strict(),
  importSubtitle: z.object({ encoding: encodingSchema }).strict(),
  importSubtitles: z.object({ encoding: encodingSchema }).strict(),
  // Paths the user typed to the assistant; the assistant checks that before asking, main reads only subtitle files.
  importSubtitlePaths: z.object({ encoding: encodingSchema, paths: z.array(z.string().min(1).max(32768).refine(value => !value.includes('\0'))).min(1).max(20), recursive: z.boolean().optional() }).strict(),
  revealUnavailable: z.object({ documentId: idSchema, token: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  deleteUnavailable: z.object({ documentId: idSchema, token: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  ...batchRequestSchemas,
  listDocuments: z.object({ offset: z.number().int().min(0).max(LIMITS.cues), query: z.string().max(500).optional(), format: z.enum(['all', ...SUBTITLE_TEXT_FORMATS, 'media']).optional(), status: z.enum(['all', 'untranslated', 'translated', 'active', 'attention']).optional(), sort: z.enum(['default', 'name-asc', 'name-desc', 'cue-count-asc', 'cue-count-desc', 'recent', 'oldest']).optional(), pageSize: z.number().int().min(1).max(LIMITS.pageSize).optional() }).strict(),
  readDocumentPage: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), offset: z.number().int().min(0).max(LIMITS.cues) }).strict(),
  exportSource: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), destination: exportDestinationSchema.optional() }).strict(),
  planExport: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), options: exportOptionsSchema }).strict(),
  exportDocument: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), planId: idSchema, acceptedLosses: z.array(exportIssueCodeSchema).max(32), destination: exportDestinationSchema.optional() }).strict(),
  deleteDocument: z.object({ documentId: idSchema, revision: z.number().int().positive().safe() }).strict(),
  removeTask: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), taskId: idSchema }).strict(),
  planTranslation: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), config: translationConfigSchema, scope: translationScopeSchema.optional() }).strict(),
  createTranslation: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), planId: idSchema, apiKey: z.string().min(1).max(8000) }).strict(),
  cancelTask: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), taskId: idSchema }).strict(),
  resumeTask: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), taskId: idSchema, model: translationModelSchema.nullable(), apiKey: z.string().max(8000) }).strict(),
  previewBilingual: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), options: bilingualOptionsSchema, offset: z.number().int().min(0).max(LIMITS.cues), reviewOnly: z.boolean().optional() }).strict(),
  applyBilingual: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), options: bilingualOptionsSchema }).strict(),
  revertBilingual: z.object({ documentId: idSchema, revision: z.number().int().positive().safe() }).strict(),
  removeTranslationTrack: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), trackId: idSchema }).strict(),
  renameTranslationTrack: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), trackId: idSchema, name: translationTrackNameSchema }).strict(),
  /** An empty track an external agent fills with its own translations. */
  createAgentTranslationTrack: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), language: z.string().trim().min(1).max(35), name: translationTrackNameSchema.optional(), agent: agentTrackOwnerSchema }).strict(),
  editCues: z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), operation: cueEditOperationSchema }).strict(),
  ...cueRevisionRequestSchemas,
  ...consistencyRequestSchemas,
  ...cueAudioRequestSchemas,
  ...cueRecognizeRequestSchemas,
  ...cueShiftRequestSchemas,
  ...cueStretchRequestSchemas,
  ...cueSplitRequestSchemas,
  ...cueFindRequestSchemas,
  ...cueReviewRequestSchemas,
};
export const studioEventSchema = z.object({ documentId: idSchema, revision: z.number().int().positive().safe(), sequence: z.number().int().positive().safe(), deleted: z.boolean() }).strict();
export type StudioEvent = z.infer<typeof studioEventSchema>;
export type DocumentListSnapshot = { documents: DocumentSummary[]; total: number; unavailableDocuments: number; sequence: number; allTotal?: number; unavailable?: UnavailableDocument[] };
export type DocumentSummary = Pick<SubtitleDocument, 'id' | 'revision' | 'origin' | 'capabilities' | 'diagnostics' | 'bilingualImport'> & {
  cueCount: number; bilingualAvailable?: boolean; bilingualRecommended?: boolean; updatedAt?: number;
  /** Separated into source and translation and not edited since: it can be imported again as it was. */
  bilingualRevertible?: boolean;
  translationStatus?: 'none' | 'partial' | 'complete';
  translationTracks?: Pick<SubtitleDocument['translationTracks'][number], 'id' | 'language' | 'origin' | 'name'>[];
  task?: { id: string; status: DocumentSnapshot['tasks'][number]['status']; model?: z.infer<typeof translationModelSchema>; completedBatches: number; totalBatches: number } | null;
  automaticExport?: AutomaticExportSummary;
  /** The local model a transcribed document came from (its preserved transcript), for re-recognizing with the same one. */
  transcriptionModelId?: string;
};
type StoredTask = DocumentSnapshot['tasks'][number];
export type TranslationTaskStatus = StoredTask['status'];
export type TranslationTaskSummary = {
  documentId: string; revision: number; taskId: string; trackId: string;
  displayName: string; status: TranslationTaskStatus; language: string; modelKey: string;
  completedBatches: number; totalBatches: number; notBefore?: number; canResume: boolean;
  /** API-reported usage for this task only; null when the provider did not report a field. */
  usage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null };
  error?: NonNullable<StoredTask['translation']>['error'];
};
export type TranslationTasksSnapshot = {
  sequence: number; total: number; unavailableDocuments: number;
  counts: Record<TranslationTaskStatus, number>; completedBatches: number; totalBatches: number;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number;
    unknownInput: number; unknownOutput: number; unknownTotal: number };
  items: TranslationTaskSummary[];
};
export type DocumentTask = Omit<StoredTask, 'translation'> & { translation?: Omit<NonNullable<StoredTask['translation']>, 'checkpoint'> & { checkpoint?: { version: 1 | 2 } } };
export type DocumentPage = { automaticKnowledgeReportTrackIds?: string[]; summary: DocumentSummary; offset: number; cues: SubtitleDocument['cues']; translationTracks: SubtitleDocument['translationTracks']; tasks: DocumentTask[] };
export type StudioResult<T> = { ok: true; value: T } | { ok: false; error: ErrorCode; category?: ModelErrorCategory };
export type TranscriptionMediaSelection = { items: Array<
  { displayName: string; ok: true; media: LocalSubtitleAuthorizedMedia; probe: LocalSubtitleMediaProbeSummary }
  | { displayName: string; ok: false; error: ErrorCode; media?: LocalSubtitleAuthorizedMedia }
> };
/** One page of the media under typed paths: `matched` counts all of it, `nextOffset` starts the next page. */
export type TranscriptionPathSelection = TranscriptionMediaSelection & { matched: number; nextOffset?: number };
export type TranscriptionResourceJob = Omit<LocalSubtitleResourceJobSummary, 'error'> & { error?: Pick<NonNullable<LocalSubtitleResourceJobSummary['error']>, 'code'> };
export type TranscriptionResources = { resources: LocalSubtitleManagedResourceSummary[]; jobs: TranscriptionResourceJob[]; shared?: SpeechResourcesStatus };
/** A retried task's new batch, or `source_changed`: its file was moved or modified since and has to be added again. */
export type TranscriptionRetryResult = { status: 'admitted'; admission: TranscriptionBatchAdmission } | { status: 'source_changed' };
export type TranscriptionRuntimeSummary = { status: 'verified'; runtimeGeneration: string; target: { platform: 'darwin' | 'win32'; arch: 'arm64' | 'x64' } }
  | { status: 'missing' | 'invalid'; code: string; stage: string };
export interface SubtitleStudioApi {
  readAutomaticKnowledgeReport(request: z.infer<typeof requestSchemas.readAutomaticKnowledgeReport>): Promise<StudioResult<AutomaticKnowledgeReportPage>>;
  readExecutionRecord(request: z.infer<typeof requestSchemas.readExecutionRecord>): Promise<StudioResult<ExecutionRecordPage>>;
  planKnowledgeTranslationBatch(request: z.infer<typeof requestSchemas.planKnowledgeTranslationBatch>): Promise<StudioResult<KnowledgeBatchTranslationPreview>>;
  createKnowledgeTranslationBatch(request: z.infer<typeof requestSchemas.createKnowledgeTranslationBatch>): Promise<StudioResult<KnowledgeBatchTranslationResult>>;
  cancelKnowledgeTranslationBatchPlan(request: z.infer<typeof requestSchemas.cancelKnowledgeTranslationBatchPlan>): Promise<StudioResult<null>>;
  planKnowledgeTranslation(request: z.infer<typeof requestSchemas.planKnowledgeTranslation>): Promise<StudioResult<KnowledgeTranslationPreview>>;
  createKnowledgeTranslation(request: z.infer<typeof requestSchemas.createKnowledgeTranslation>): Promise<StudioResult<{ taskId: string }>>;
  cancelKnowledgeTranslationPlan(request: z.infer<typeof requestSchemas.cancelKnowledgeTranslationPlan>): Promise<StudioResult<null>>;
  planKnowledgeTrial(request: z.infer<typeof requestSchemas.planKnowledgeTrial>): Promise<StudioResult<KnowledgeTrialPreview>>;
  runKnowledgeTrial(request: z.infer<typeof requestSchemas.runKnowledgeTrial>): Promise<StudioResult<KnowledgeTrialResult>>;
  cancelKnowledgeTrial(request: z.infer<typeof requestSchemas.cancelKnowledgeTrial>): Promise<StudioResult<null>>;
  revealSource(request: z.infer<typeof requestSchemas.revealSource>): Promise<StudioResult<null>>;
  getSourceLocation(request: z.infer<typeof requestSchemas.getSourceLocation>): Promise<StudioResult<SourceLocationSummary>>;
  selectSourceDirectory(request: z.infer<typeof requestSchemas.selectSourceDirectory>): Promise<StudioResult<SourceLocationSummary | null>>;
  importDroppedSubtitles(files: readonly File[], request: z.infer<typeof requestSchemas.importSubtitles>): Promise<StudioResult<BatchImportResult>>;
  listTranslationTasks(request: z.infer<typeof requestSchemas.listTranslationTasks>): Promise<StudioResult<TranslationTasksSnapshot>>;
  selectTranscriptionMedia(request: z.infer<typeof requestSchemas.selectTranscriptionMedia>): Promise<StudioResult<TranscriptionMediaSelection | null>>;
  dropTranscriptionMedia(files: readonly File[]): Promise<StudioResult<TranscriptionMediaSelection>>;
  authorizeTranscriptionPaths(request: z.infer<typeof requestSchemas.authorizeTranscriptionPaths>): Promise<StudioResult<TranscriptionPathSelection>>;
  probeTranscriptionMedia(request: z.infer<typeof requestSchemas.probeTranscriptionMedia>): Promise<StudioResult<LocalSubtitleMediaProbeSummary>>;
  revokeTranscriptionMedia(request: z.infer<typeof requestSchemas.revokeTranscriptionMedia>): Promise<StudioResult<{ revoked: boolean }>>;
  inspectTranscriptionRuntime(request: z.infer<typeof requestSchemas.inspectTranscriptionRuntime>): Promise<StudioResult<TranscriptionRuntimeSummary>>;
  listTranscriptionResources(request: z.infer<typeof requestSchemas.listTranscriptionResources>): Promise<StudioResult<TranscriptionResources>>;
  importTranscriptionModel(request: z.infer<typeof requestSchemas.importTranscriptionModel>): Promise<StudioResult<TranscriptionResourceJob | null>>;
  installTranscriptionResource(request: z.infer<typeof requestSchemas.installTranscriptionResource>): Promise<StudioResult<TranscriptionResourceJob>>;
  deleteTranscriptionResource(request: z.infer<typeof requestSchemas.deleteTranscriptionResource>): Promise<StudioResult<{ deleted: boolean }>>;
  cancelTranscriptionResourceJob(request: z.infer<typeof requestSchemas.cancelTranscriptionResourceJob>): Promise<StudioResult<{ cancelled: boolean }>>;
  enqueueTranscription(request: z.infer<typeof requestSchemas.enqueueTranscription>): Promise<StudioResult<TranscriptionBatchAdmission>>;
  listTranscriptionReview(request: z.infer<typeof requestSchemas.listTranscriptionReview>): Promise<StudioResult<{ readonly total: number; readonly ranges: readonly JapaneseAsmrReviewItem[] }>>;
  readTranscriptionReviewAudio(request: z.infer<typeof requestSchemas.readTranscriptionReviewAudio>): Promise<StudioResult<CueAudioResult>>;
  listTranscriptionTasks(request: z.infer<typeof requestSchemas.listTranscriptionTasks>): Promise<StudioResult<readonly TranscriptionTaskSummary[]>>;
  cancelTranscriptionTask(request: z.infer<typeof requestSchemas.cancelTranscriptionTask>): Promise<StudioResult<TranscriptionTaskSummary>>;
  removeTranscriptionTask(request: z.infer<typeof requestSchemas.removeTranscriptionTask>): Promise<StudioResult<null>>;
  /** Submits a failed or empty task again as a new task, without choosing the file again; the original stays until removed. */
  retryTranscriptionTask(request: z.infer<typeof requestSchemas.retryTranscriptionTask>): Promise<StudioResult<TranscriptionRetryResult>>;
  importSubtitle(request: z.infer<typeof requestSchemas.importSubtitle>): Promise<StudioResult<DocumentSummary | null>>;
  importSubtitles(request: z.infer<typeof requestSchemas.importSubtitles>): Promise<StudioResult<BatchImportResult | null>>;
  importSubtitlePaths(request: z.infer<typeof requestSchemas.importSubtitlePaths>): Promise<StudioResult<BatchImportResult>>;
  revealUnavailable(request: z.infer<typeof requestSchemas.revealUnavailable>): Promise<StudioResult<null>>;
  deleteUnavailable(request: z.infer<typeof requestSchemas.deleteUnavailable>): Promise<StudioResult<{ cleanupPending: boolean }>>;
  planTranslationBatch(request: z.infer<typeof requestSchemas.planTranslationBatch>): Promise<StudioResult<TranslationBatchPlan>>;
  createTranslationBatch(request: z.infer<typeof requestSchemas.createTranslationBatch>): Promise<StudioResult<TranslationBatchResult>>;
  planExportBatch(request: z.infer<typeof requestSchemas.planExportBatch>): Promise<StudioResult<ExportBatchPlan>>;
  exportBatch(request: z.infer<typeof requestSchemas.exportBatch>): Promise<StudioResult<ExportBatchResult | null>>;
  exportSources(request: z.infer<typeof requestSchemas.exportSources>): Promise<StudioResult<SourceBatchResult | null>>;
  /** Deletes documents in one step: one result per document, in request order, and one change event per deleted document. */
  deleteDocuments(request: z.infer<typeof requestSchemas.deleteDocuments>): Promise<StudioResult<DeleteBatchResult>>;
  listDocuments(request: z.infer<typeof requestSchemas.listDocuments>): Promise<StudioResult<DocumentListSnapshot>>;
  readDocumentPage(request: z.infer<typeof requestSchemas.readDocumentPage>): Promise<StudioResult<DocumentPage>>;
  exportSource(request: z.infer<typeof requestSchemas.exportSource>): Promise<StudioResult<{ fileName: string } | null>>;
  planExport(request: z.infer<typeof requestSchemas.planExport>): Promise<StudioResult<ExportPlanSummary>>;
  exportDocument(request: z.infer<typeof requestSchemas.exportDocument>): Promise<StudioResult<ExportResult | null>>;
  deleteDocument(request: z.infer<typeof requestSchemas.deleteDocument>): Promise<StudioResult<{ cleanupPending: boolean }>>;
  removeTask(request: z.infer<typeof requestSchemas.removeTask>): Promise<StudioResult<DocumentSummary>>;
  planTranslation(request: z.infer<typeof requestSchemas.planTranslation>): Promise<StudioResult<TranslationPlanSummary>>;
  createTranslation(request: z.infer<typeof requestSchemas.createTranslation>): Promise<StudioResult<{ taskId: string }>>;
  cancelTask(request: z.infer<typeof requestSchemas.cancelTask>): Promise<StudioResult<{ taskId: string }>>;
  resumeTask(request: z.infer<typeof requestSchemas.resumeTask>): Promise<StudioResult<{ taskId: string }>>;
  previewBilingual(request: z.infer<typeof requestSchemas.previewBilingual>): Promise<StudioResult<BilingualPreview>>;
  applyBilingual(request: z.infer<typeof requestSchemas.applyBilingual>): Promise<StudioResult<DocumentSummary>>;
  revertBilingual(request: z.infer<typeof requestSchemas.revertBilingual>): Promise<StudioResult<DocumentSummary>>;
  removeTranslationTrack(request: z.infer<typeof requestSchemas.removeTranslationTrack>): Promise<StudioResult<DocumentSummary>>;
  renameTranslationTrack(request: z.infer<typeof requestSchemas.renameTranslationTrack>): Promise<StudioResult<DocumentSummary>>;
  createAgentTranslationTrack(request: z.infer<typeof requestSchemas.createAgentTranslationTrack>): Promise<StudioResult<{ summary: DocumentSummary; trackId: string }>>;
  editCues(request: z.infer<typeof requestSchemas.editCues>): Promise<StudioResult<CueEditResult>>;
  locateCueRevision(request: z.infer<typeof requestSchemas.locateCueRevision>): Promise<StudioResult<CueRevisionLocation>>;
  reviseCues(request: z.infer<typeof requestSchemas.reviseCues>): Promise<StudioResult<CueRevisionResult>>;
  cancelCueRevision(request: z.infer<typeof requestSchemas.cancelCueRevision>): Promise<StudioResult<null>>;
  findCues(request: z.input<typeof requestSchemas.findCues>): Promise<StudioResult<CueFindResult>>;
  /** Finds names and terms written more than one way across documents; read-only. */
  checkConsistency(request: z.infer<typeof requestSchemas.checkConsistency>): Promise<StudioResult<ConsistencyResult>>;
  cancelConsistency(request: z.infer<typeof requestSchemas.cancelConsistency>): Promise<StudioResult<null>>;
  /** Which original media a document plays from: its file name and how it was found, never its path. */
  getCueMedia(request: z.infer<typeof requestSchemas.getCueMedia>): Promise<StudioResult<CueMediaStatus>>;
  /** Asks the user for a media file in the system dialog; null when cancelled. */
  chooseCueMedia(request: z.infer<typeof requestSchemas.chooseCueMedia>): Promise<StudioResult<CueMediaStatus | null>>;
  clearCueMedia(request: z.infer<typeof requestSchemas.clearCueMedia>): Promise<StudioResult<CueMediaStatus>>;
  /** Decodes the original audio of cues (or of a stretch) as WAV; a newer request from the window stops this one. */
  readCueAudio(request: z.infer<typeof requestSchemas.readCueAudio>): Promise<StudioResult<CueAudioResult>>;
  /** Recognizes a cue's original audio again with an installed local model; a newer request or cancel stops it. */
  recognizeCue(request: z.infer<typeof requestSchemas.recognizeCue>): Promise<StudioResult<CueRecognizeResult>>;
  cancelCueRecognition(request: z.infer<typeof requestSchemas.cancelCueRecognition>): Promise<StudioResult<null>>;
  /** How many cues a whole-document (or from-a-cue) shift moves, or why it cannot; changes nothing. */
  previewCueShift(request: z.infer<typeof requestSchemas.previewCueShift>): Promise<StudioResult<CueShiftPreview>>;
  previewCueStretch(request: z.infer<typeof requestSchemas.previewCueStretch>): Promise<StudioResult<CueStretchPreview>>;
  /** When to split a cue at a place in its text: at a word's start in an untouched transcript, else by the share of the text. */
  suggestCueSplit(request: z.infer<typeof requestSchemas.suggestCueSplit>): Promise<StudioResult<CueSplitSuggestion>>;
  /** Finds a literal text in every cue's source and/or translation, for the list's find bar. */
  searchCues(request: z.infer<typeof requestSchemas.searchCues>): Promise<StudioResult<CueSearchResult>>;
  /** The cues worth listening to again (transcription quality review), in document order with per-reason counts. */
  reviewCues(request: z.infer<typeof requestSchemas.reviewCues>): Promise<StudioResult<CueReviewResult>>;
  subscribe(listener: (event: StudioEvent) => void): () => void;
}

export function summarizeDocument(doc: SubtitleDocument, tasks: DocumentSnapshot['tasks'] = [], updatedAt?: number, automaticExport?: DocumentSnapshot['automaticExport']): DocumentSummary {
  const exported = summarizeAutomaticExport(automaticExport);
  const nonempty = doc.cues.filter(cue => cue.source.plain.trim());
  const translated = Math.max(0, ...doc.translationTracks.map(track => nonempty.filter(cue => {
    const entry = track.entries[cue.id];
    return entry?.sourceRevision === cue.sourceRevision && !!entry.text.plain.trim();
  }).length));
  const task = tasks.find(item => ['queued', 'running'].includes(item.status)) ?? [...tasks].reverse().find(item => ['interrupted', 'failed', 'needs_configuration'].includes(item.status)) ?? tasks.at(-1);
  return { id: doc.id, revision: doc.revision, origin: doc.origin, capabilities: doc.capabilities, diagnostics: doc.diagnostics, cueCount: doc.cues.length,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    translationStatus: translated ? translated === nonempty.length ? 'complete' : 'partial' : 'none',
    translationTracks: doc.translationTracks.map(({ id, language, origin, name }) => ({ id, language, ...(origin ? { origin } : {}), ...(name ? { name } : {}) })),
    task: task ? { id: task.id, status: task.status, ...(task.translation ? { model: task.translation.config.model } : {}), completedBatches: task.completedBatchIds.length, totalBatches: task.translation?.totalBatches ?? 0 } : null,
    ...(doc.bilingualImport ? { bilingualImport: doc.bilingualImport } : {}),
    ...(exported ? { automaticExport: exported } : {}),
    ...(doc.schemaVersion === 2 ? { transcriptionModelId: doc.preservation.transcript.model.modelId } : {}),
    bilingualAvailable: !doc.translationTracks.length && !doc.bilingualImport && hasBilingualCandidates(doc),
    bilingualRecommended: !doc.translationTracks.length && !doc.bilingualImport && isBilingualRecommended(doc),
    ...(canRevertBilingual(doc) && !tasks.length ? { bilingualRevertible: true } : {}) };
}

export function summarizeTask(task: StoredTask): DocumentTask {
  if (!task.translation) return task;
  const { checkpoint, ...progress } = task.translation;
  return { ...task, translation: { ...progress, ...(checkpoint ? { checkpoint: { version: checkpoint.version } } : {}) } };
}
