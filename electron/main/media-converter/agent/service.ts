import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { z } from 'zod';
import {
  AGENT_MEDIA_LIMITS, isPlanLoss,
  type AgentInspection, type AgentOutput, type AgentPlan, type AgentPlanRequest, type AgentPlannedFile, type AgentRefused, type AgentRejectedFile,
  type AgentSettings, type AgentStarted, type AgentTask, type AgentTaskPage, type AgentTasksRequest, type ConversionSettings, type ItemStatus, type MediaInfo,
  type agentInspectRequestSchema, type agentStartRequestSchema,
} from '../../../../src/media-converter/contract';
import { collectTypedPaths } from '../../fs/typed-paths';
import type { MediaCapabilities } from '../engine/capabilities';
import { PICK_FILE_EXTENSIONS, fullyQualifiedPath, readInputState, type AgentReplacement, type InputFileState } from '../engine/inputs';
import { usableObjectIdentity, type ProbeOutcome } from '../engine/probe';
import { buildPlan } from '../plan/stream-plan';
import { outputTargets, type MediaQueue, type PlannedFile } from '../queue/queue';
import { MediaQueueError, type QueuePlanner } from '../queue/types';

/**
 * What the assistant and external agents do with the converter (module-agent design, R-AGENT-03):
 * describe files, plan a conversion, start exactly that plan, read tasks and cancel their own. They
 * name files by path; the caller in the window has authorized the paths (typed by the user, or an
 * external agent the user's trust level allows), and this checks the files themselves: regular files
 * only, links never followed, folders expanded to their media files in name order.
 *
 * A plan is kept here and runs once under its id, so what the user confirmed is what runs: the
 * renderer cannot change files, settings or the list of files to replace afterwards. Conversions go
 * through the one queue, as items of their own that never touch the user's.
 */

export const MEDIA_AGENT_POLICY = Object.freeze({
  /** A plan can be started this long. */
  planLifetimeMs: 30 * 60_000,
  /** Plans waiting to be started; the oldest goes first. */
  plans: 20,
  /** Checking files waits at most this long, the first verification of the engine and encoder detection included. */
  prepareTimeoutMs: 90_000,
});

const MEDIA_EXTENSIONS = Object.freeze([...PICK_FILE_EXTENSIONS.video, ...PICK_FILE_EXTENSIONS.audio]);
const ACTIVE: ReadonlySet<ItemStatus> = new Set(['analyzing', 'idle', 'queued', 'running']);
const CANCELLABLE: ReadonlySet<ItemStatus> = new Set(['queued', 'running', 'analyzing']);

interface StoredPlan {
  readonly files: readonly PlannedFile[];
  readonly replacesFiles: boolean;
  readonly hasLosses: boolean;
  readonly expiresAt: number;
}

export interface MediaAgentServiceOptions {
  queue: Pick<MediaQueue, 'enqueuePlanned' | 'taskViews' | 'cancel' | 'outputDirectoryPath'>;
  prober: { probe(filePath: string): Promise<ProbeOutcome> };
  capabilities: Pick<MediaCapabilities, 'planner' | 'defaults'>;
  wouldReplace: (directory: string, baseName: string, extension: string) => Promise<string | null>;
  planner?: QueuePlanner;
  platform?: NodeJS.Platform | string;
  createId?: () => string;
  /** Monotonic milliseconds. */
  now?: () => number;
  prepareTimeoutMs?: number;
  log?: (message: string, error?: unknown) => void;
}

type Collected = { files: { path: string; state: InputFileState }[]; rejected: AgentRejectedFile[]; more: boolean };
const refused = (code: AgentRefused['code'], limit?: number): AgentRefused => ({ status: 'refused', code, ...(limit === undefined ? {} : { limit }) });

export class MediaAgentService {
  readonly #options: MediaAgentServiceOptions;
  readonly #platform: NodeJS.Platform | string;
  readonly #now: () => number;
  readonly #createId: () => string;
  readonly #planner: QueuePlanner;
  readonly #plans = new Map<string, StoredPlan>();
  /** Started by an agent since the application started: the only tasks an agent may cancel. */
  readonly #started = new Set<string>();

  constructor(options: MediaAgentServiceOptions) {
    this.#options = options;
    this.#platform = options.platform ?? process.platform;
    this.#now = options.now ?? (() => performance.now());
    this.#createId = options.createId ?? randomUUID;
    this.#planner = options.planner ?? buildPlan;
  }

  /** Describes media files; nothing enters the queue. */
  inspect(request: z.infer<typeof agentInspectRequestSchema>): Promise<AgentInspection | AgentRefused> {
    return this.#within(async () => {
      const found = await this.#collect(request.paths, request.recursive, AGENT_MEDIA_LIMITS.inspectFiles);
      if (!found.files.length && !found.rejected.length) return refused('no_media_found');
      const probed = await this.#probe(found);
      return { status: 'ok', files: probed.files.map(file => ({ path: file.path, media: file.media })), rejected: probed.rejected, truncated: found.more };
    });
  }

  /** Checks and plans every file; `planId` starts it, unchanged, once. */
  plan(request: AgentPlanRequest): Promise<AgentPlan | AgentRefused> {
    return this.#within(() => this.#prepare(request));
  }

  async #prepare(request: AgentPlanRequest): Promise<AgentPlan | AgentRefused> {
    const directory = await this.#directory(request.output);
    if (directory === undefined) return refused('output_directory_unavailable');
    const found = await this.#collect(request.paths, request.recursive, AGENT_MEDIA_LIMITS.files);
    if (found.more) return refused('too_many_files', AGENT_MEDIA_LIMITS.files);
    if (!found.files.length && !found.rejected.length) return refused('no_media_found');
    const probed = await this.#probe(found);
    const caps = await this.#options.capabilities.planner();
    const settings = this.#resolve(request.settings);
    const result: AgentPlan = { status: 'ok', planId: null, settings, directory, files: [], skipped: [], rejected: probed.rejected };
    const planned: PlannedFile[] = [];
    for (const file of probed.files) {
      const reject = (code: AgentRejectedFile['code']) => { result.rejected.push({ path: file.path, code }); };
      if (!caps.ok) { reject(caps.code); continue; }
      let outcome: ReturnType<QueuePlanner>;
      try { outcome = this.#planner(file.media, settings, caps.capabilities); }
      catch (error) { this.#options.log?.('An agent\'s conversion could not be planned.', error); reject('encode_failed'); continue; }
      if (outcome.status === 'skipped') { result.skipped.push({ path: file.path, reason: outcome.reason }); continue; }
      if (outcome.status !== 'ready') { reject(outcome.reason); continue; }
      const folder = directory ?? path.dirname(file.path);
      const targets = outputTargets(outcome.plan, file.path, folder, this.#platform);
      if (typeof targets === 'string') { reject(targets); continue; }
      const replacements: AgentReplacement[] = [];
      if (request.conflict === 'overwrite') {
        for (const target of targets) {
          const name = await this.#options.wouldReplace(target.directory, target.baseName, target.extension).catch(() => null);
          if (!name || path.basename(name) !== name || replacements.some(item => item.fileName === name)) continue;
          const state = await readInputState(path.join(target.directory, name));
          if (typeof state !== 'string' && usableObjectIdentity(state.objectIdentity)) replacements.push({ fileName: name, state });
        }
      }
      const replaces = replacements.map(item => item.fileName);
      const summary = outcome.plan.summary;
      const losses: AgentPlannedFile['losses'] = [...new Set([
        ...summary.warnings.map(warning => warning.code).filter(isPlanLoss), ...summary.confirmations,
      ])];
      planned.push({
        path: file.path, state: file.state, media: file.media, settings, plan: outcome.plan, targets, agentReplacements: replacements,
        output: { directory: folder, beside: directory === null, conflict: request.conflict, confirmedReplace: replaces },
      });
      result.files.push({
        path: file.path, remuxOnly: summary.remuxOnly, losses, replaces,
        outputs: targets.map((target, index) => ({ fileName: `${target.baseName}.${target.extension}`, container: summary.outputs[index].container })),
      });
    }
    if (planned.length) {
      result.planId = this.#createId();
      this.#plans.set(result.planId, {
        files: planned, expiresAt: this.#now() + MEDIA_AGENT_POLICY.planLifetimeMs,
        replacesFiles: result.files.some(file => file.replaces.length > 0), hasLosses: result.files.some(file => file.losses.length > 0),
      });
      while (this.#plans.size > MEDIA_AGENT_POLICY.plans) this.#plans.delete(this.#plans.keys().next().value!);
    }
    return result;
  }

  /** Queues a plan. It is used up whatever happens, except when a confirmation is still missing. */
  async start(request: z.infer<typeof agentStartRequestSchema>): Promise<AgentStarted | AgentRefused> {
    const plan = this.#plans.get(request.planId);
    if (!plan || plan.expiresAt <= this.#now()) { this.#plans.delete(request.planId); return refused('plan_expired'); }
    if ((plan.replacesFiles && !request.accepted.replaceExisting) || (plan.hasLosses && !request.accepted.losses)) return refused('confirmation_required');
    // Claimed before anything awaits: a second start of the same plan finds nothing.
    this.#plans.delete(request.planId);
    const outcomes = await this.#options.queue.enqueuePlanned(plan.files);
    const result: AgentStarted = { status: 'ok', tasks: [], rejected: [] };
    outcomes.forEach((outcome, index) => {
      const filePath = plan.files[index].path;
      if (!outcome.ok) { result.rejected.push({ path: filePath, code: outcome.code }); return; }
      this.#started.add(outcome.id);
      result.tasks.push({ taskId: outcome.id, path: filePath });
    });
    return result;
  }

  /** Tasks, the latest first (or those asked for, in that order); paths only for those an agent started (AC-AGENT-03-6). */
  async tasks(request: AgentTasksRequest): Promise<AgentTaskPage> {
    const views = await this.#options.queue.taskViews();
    const byId = new Map(views.map(view => [view.id, view]));
    const chosen = (request.taskIds ? [...new Set(request.taskIds)].flatMap(id => byId.get(id) ?? []) : views)
      .filter(view => request.status === 'all' || ACTIVE.has(view.summary.state.status) === (request.status === 'active'));
    const tasks = chosen.slice(request.offset, request.offset + request.limit).map((view): AgentTask => {
      const { summary } = view;
      const own = view.origin === 'agent';
      return {
        taskId: view.id, startedBy: view.origin, fileName: summary.displayName, folderName: summary.folderName, path: own ? view.path : null,
        settings: summary.job?.settings ?? null, state: summary.state, progress: summary.progress,
        sourceBytes: summary.result?.sourceBytes ?? summary.media?.sizeBytes ?? null,
        outputs: (summary.result?.outputs ?? []).map((output, index) => ({
          fileName: output.fileName, path: own ? view.outputPaths[index] : null, sizeBytes: output.sizeBytes, replaced: output.replaced,
        })),
        warnings: summary.result?.warnings ?? summary.job?.plan.warnings.map(warning => warning.code) ?? [],
        addedAt: summary.addedAt, finishedAt: summary.finishedAt,
      };
    });
    return { status: 'ok', total: chosen.length, tasks };
  }

  /** Cancels a task an agent started since the application started; the user's own are theirs (AC-AGENT-02-5). */
  async cancel({ taskId }: { taskId: string }): Promise<{ status: 'ok' } | AgentRefused> {
    const view = (await this.#options.queue.taskViews()).find(item => item.id === taskId);
    if (!view) return refused('task_not_found');
    if (view.origin !== 'agent') return refused('not_started_by_agent');
    if (!this.#started.has(taskId)) return refused('not_running');
    if (!CANCELLABLE.has(view.summary.state.status)) return refused('not_running');
    const { affected } = await this.#options.queue.cancel({ itemIds: [taskId] });
    return affected ? { status: 'ok' } : refused('not_running');
  }

  /** `auto` becomes the codec this computer compresses to by default (Q-01), known once the encoders are detected. */
  #resolve(settings: AgentSettings): ConversionSettings {
    if (settings.task !== 'compress') return settings;
    return { ...settings, codec: settings.codec === 'auto' ? this.#options.capabilities.defaults().compressCodec : settings.codec };
  }

  /** The output folder, null beside the sources, undefined when it cannot be used. It stays out of the page's recent folders. */
  async #directory(output: AgentOutput): Promise<string | null | undefined> {
    if (output.mode === 'source') return null;
    const chosen = output.mode === 'path' ? output.directory : await this.#options.queue.outputDirectoryPath(output.directoryId);
    if (!chosen || !fullyQualifiedPath(chosen)) return undefined;
    const stats = await stat(chosen).catch(() => null);
    return stats?.isDirectory() ? path.resolve(chosen) : undefined;
  }

  /** A named file is taken whatever its extension (ffprobe decides); a folder gives its media files. One entry per file. */
  async #collect(paths: readonly string[], recursive: boolean, limit: number): Promise<Collected> {
    const files = new Map<string, Collected['files'][number]>();
    const rejected = new Map<string, AgentRejectedFile>();
    const key = (filePath: string) => this.#platform === 'win32' ? filePath.toLowerCase() : filePath;
    const take = async (filePath: string) => {
      const state = await readInputState(filePath);
      const normalized = path.normalize(filePath);
      if (typeof state === 'string') rejected.set(key(normalized), { path: filePath, code: state });
      else files.set(key(normalized), { path: normalized, state });
      return state;
    };
    for (const input of paths) {
      if (files.size > limit) break;
      if (await take(input) !== 'folder_not_supported') continue;
      rejected.delete(key(path.normalize(input)));
      const listed = await collectTypedPaths([input], { extensions: MEDIA_EXTENSIONS, recursive, limit: limit + 1 });
      for (const entry of listed) if (entry.path !== undefined) await take(entry.path);
    }
    const found = [...files.values()];
    return { files: found.slice(0, limit), rejected: [...rejected.values()].slice(0, limit), more: found.length > limit };
  }

  async #probe(found: Collected) {
    const rejected = [...found.rejected];
    const outcomes = await Promise.all(found.files.map(file => this.#options.prober.probe(file.path).catch(() => ({ ok: false as const, code: 'probe_failed' as const }))));
    const files: { path: string; state: InputFileState; media: MediaInfo }[] = [];
    found.files.forEach((file, index) => {
      const outcome = outcomes[index];
      if (outcome.ok) files.push({ ...file, media: outcome.info });
      else rejected.push({ path: file.path, code: outcome.code });
    });
    return { files, rejected };
  }

  /** `busy` when the files are not checked in time; a probe still running ends on its own and starts nothing. */
  async #within<T>(work: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new MediaQueueError('busy', 'Checking the files took too long.')), this.#options.prepareTimeoutMs ?? MEDIA_AGENT_POLICY.prepareTimeoutMs);
    });
    try { return await Promise.race([work(), late]); } finally { clearTimeout(timer); }
  }
}
