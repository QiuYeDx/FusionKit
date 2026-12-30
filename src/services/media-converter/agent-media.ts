import {
  type AgentMediaTask, type MediaConversionInput, type MediaInspectInput, type MediaTasksInput,
  agentTaskName,
} from '@/media-converter/agent-contract';
import type {
  AgentOutput, AgentPlan, AgentRefused, AgentSettings, AgentStarted, AgentTask, ConversionSettings, MediaConverterApi, MediaConverterResult, MediaInfo,
} from '@/media-converter/contract';

/**
 * The media operations both kinds of agent call (R-AGENT-03), over `window.mediaConverter`'s agent
 * methods. Who may name a path and who confirms is each agent's own concern: `modern` tools check
 * what the user typed, external tools the trust level. Failures are stable codes.
 */

export class MediaAgentError extends Error {
  constructor(readonly code: string, readonly detail?: Record<string, unknown>) { super(code); this.name = 'MediaAgentError'; }
}

const HINTS: Partial<Record<string, string>> = {
  platform_unsupported: 'The media converter runs on Windows and on Macs with Apple silicon only.',
  busy: 'The media engine is still being checked, or FusionKit is closing. Try again in a minute; nothing was started.',
  no_media_found: 'No audio or video file was found there. Folders give their own files only, unless recursive is true.',
  too_many_files: 'Name fewer files or smaller folders. Nothing was started.',
  output_directory_unavailable: 'The output folder must exist already. Nothing was started.',
  plan_expired: 'The files were checked too long ago. Start the conversion again.',
  not_started_by_agent: 'The user started this task in FusionKit; only they can cancel it there.',
  not_running: 'This task is not waiting or running any more.',
  runtime_missing: 'The media engine of this installation is missing. Reinstalling FusionKit restores it.',
};
export const mediaError = (code: string, detail: Record<string, unknown> = {}) =>
  new MediaAgentError(code, HINTS[code] || Object.keys(detail).length ? { ...(HINTS[code] ? { hint: HINTS[code] } : {}), ...detail } : undefined);

function api(): MediaConverterApi {
  const value = typeof window === 'undefined' ? undefined : window.mediaConverter;
  if (!value) throw mediaError('fusionkit_window_unavailable');
  if (!value.supported) throw mediaError('platform_unsupported');
  return value;
}
async function unwrap<T extends { status: 'ok' }>(pending: Promise<MediaConverterResult<T | AgentRefused>>): Promise<T> {
  const result = await pending;
  if (!result.ok) throw mediaError(result.error.code);
  const value = result.value;
  if (value.status === 'refused') throw mediaError(value.code, value.limit === undefined ? {} : { limit: value.limit });
  return value as T;
}

export const mediaConverterAvailable = (): boolean => typeof window !== 'undefined' && window.mediaConverter?.supported === true;
/** Throws `platform_unsupported` before anything else is looked at (AC-AGENT-03-7). */
export function assertMediaSupported(): void { api(); }

const round = (value: number, digits = 2) => Number(value.toFixed(digits));
const seconds = (us: number | null) => us === null ? null : round(us / 1_000_000);

/** A file as an agent needs it to choose a conversion; titles and other tags stay out. */
export function describeMedia(path: string, media: MediaInfo) {
  const video = media.video.find(stream => stream.index === media.primaryVideoIndex);
  const turned = video?.rotation === 90 || video?.rotation === 270;
  return {
    path, kind: media.kind, container: media.container.identity, durationSeconds: seconds(media.durationUs), sizeBytes: media.sizeBytes,
    bitRateKbps: media.bitRate === null ? null : Math.round(media.bitRate / 1000),
    ...(video ? { video: { codec: video.codec, width: turned ? video.height : video.width, height: turned ? video.width : video.height, fps: video.fps === null ? null : round(video.fps), hdr: video.hdr.format } } : {}),
    audio: media.audio.slice(0, 20).map(stream => ({ codec: stream.codec, channels: stream.channels, language: stream.language })),
    subtitleCount: media.subtitles.length, chapterCount: media.chapters,
  };
}

export async function inspectMedia(input: MediaInspectInput) {
  const found = await unwrap(api().agentInspect({ paths: input.paths, recursive: input.recursive }));
  return { files: found.files.map(file => describeMedia(file.path, file.media)), rejected: found.rejected,
    ...(found.truncated ? { truncated: true, note: 'Only the first 50 files are described.' } : {}) };
}

export const outputOf = (input: Pick<MediaConversionInput, 'outputDirectory'>): AgentOutput =>
  input.outputDirectory ? { mode: 'path', directory: input.outputDirectory } : { mode: 'source' };

/** A checked plan with at least one file to convert; otherwise `nothing_to_convert` with why, per file. */
export async function planMedia(input: MediaConversionInput, settings: AgentSettings, output: AgentOutput): Promise<AgentPlan & { planId: string }> {
  const plan = await unwrap(api().agentPlan({ paths: input.paths, recursive: input.recursive, settings, output, conflict: input.conflict === 'overwrite' ? 'overwrite' : 'number' }));
  if (!plan.planId) throw mediaError('nothing_to_convert', { skipped: plan.skipped.slice(0, 50), rejected: plan.rejected.slice(0, 50) });
  return plan as AgentPlan & { planId: string };
}

/** The user (or the permissions they set) accepted what the plan replaces and loses. */
export function startMediaPlan(planId: string): Promise<AgentStarted> {
  return unwrap(api().agentStart({ planId, accepted: { replaceExisting: true, losses: true } }));
}

/** What a started plan did, in the words both agents answer with. */
export function startedResult(plan: AgentPlan, started: AgentStarted) {
  const ran = new Set(started.tasks.map(task => task.path));
  const losses = plan.files.filter(file => ran.has(file.path) && file.losses.length).map(file => ({ path: file.path, losses: file.losses }));
  const replaced = plan.files.filter(file => ran.has(file.path)).flatMap(file => file.replaces);
  return {
    tasks: started.tasks, settings: describeSettings(plan.settings), outputDirectory: plan.directory ?? 'next to each file',
    ...(losses.length ? { losses } : {}), ...(replaced.length ? { replaced } : {}),
    ...(plan.skipped.length ? { skipped: plan.skipped } : {}), ...(plan.rejected.length || started.rejected.length ? { rejected: [...plan.rejected, ...started.rejected] } : {}),
  };
}

export function describeSettings(settings: ConversionSettings) {
  const task: AgentMediaTask = agentTaskName(settings.task);
  switch (settings.task) {
    case 'compress': return { task, quality: settings.tier, codec: settings.codec, container: settings.container, ...(settings.maxShortSide ? { maxShortSide: settings.maxShortSide } : {}) };
    case 'convert': return { task, format: settings.target, quality: settings.tier };
    case 'extract-audio': return { task, format: settings.format, quality: settings.tier, ...(settings.allTracks ? { allTracks: true } : {}) };
  }
}

const STATUS = { analyzing: 'checking', idle: 'not_started', unsupported: 'failed' } as const;
/** One task: paths only for those an agent started, the file name for the user's own. */
export function describeTask(task: AgentTask) {
  const { state, progress } = task;
  const status = state.status in STATUS ? STATUS[state.status as keyof typeof STATUS] : state.status;
  const outputBytes = task.outputs.reduce((sum, output) => sum + output.sizeBytes, 0);
  return {
    taskId: task.taskId, startedBy: task.startedBy, name: task.fileName, ...(task.path ? { path: task.path } : { folderName: task.folderName }),
    ...(task.settings ? describeSettings(task.settings) : {}), status,
    ...(state.status === 'running' ? { phase: state.phase, progressPercent: progress?.fraction == null ? null : Math.floor(progress.fraction * 100),
      ...(progress?.speed != null ? { speed: round(progress.speed) } : {}), ...(progress?.etaMs != null ? { etaSeconds: Math.round(progress.etaMs / 1000) } : {}) } : {}),
    ...(state.status === 'skipped' ? { reason: state.reason } : {}),
    ...(state.status === 'failed' || state.status === 'unsupported' ? { error: state.code, ...(state.status === 'failed' && state.partial ? { partial: true } : {}) } : {}),
    sourceBytes: task.sourceBytes,
    ...(task.outputs.length ? { outputBytes, outputs: task.outputs.map(output => ({ name: output.fileName, ...(output.path ? { path: output.path } : {}), sizeBytes: output.sizeBytes, ...(output.replaced ? { replacedExisting: true } : {}) })) } : {}),
    ...(task.warnings.length ? { warnings: task.warnings } : {}),
  };
}

export async function listMediaTasks(input: MediaTasksInput) {
  const page = await unwrap(api().agentTasks({ ...(input.taskIds ? { taskIds: input.taskIds } : {}), status: input.status, offset: input.offset, limit: input.limit }));
  const end = input.offset + page.tasks.length;
  return { total: page.total, offset: input.offset, nextOffset: end < page.total ? end : null, items: page.tasks.map(describeTask) };
}

export async function findMediaTask(taskId: string): Promise<AgentTask> {
  const page = await unwrap(api().agentTasks({ taskIds: [taskId], status: 'all', offset: 0, limit: 1 }));
  const [task] = page.tasks;
  if (!task || task.taskId !== taskId) throw mediaError('task_not_found');
  return task;
}
export async function cancelMediaTask(taskId: string): Promise<void> { await unwrap(api().agentCancel({ taskId })); }

/** Whether the converter runs here and how much it has to do; it starts nothing, not even the encoder detection. */
export async function mediaConverterStatus() {
  if (!mediaConverterAvailable()) return { supported: false };
  try {
    let running = 0, queued = 0;
    for (let offset = 0; ; ) {
      const page = await unwrap(api().agentTasks({ status: 'active', offset, limit: 50 }));
      for (const task of page.tasks) { if (task.state.status === 'running') running++; else if (task.state.status === 'queued') queued++; }
      offset += page.tasks.length;
      if (!page.tasks.length || offset >= page.total) return { supported: true, running, queued };
    }
  } catch { return { supported: true }; }
}
