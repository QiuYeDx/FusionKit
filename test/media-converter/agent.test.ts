import { appendFile, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MediaAgentService, MEDIA_AGENT_POLICY, type MediaAgentServiceOptions } from '../../electron/main/media-converter/agent/service';
import { InputRegistry, readInputState } from '../../electron/main/media-converter/engine/inputs';
import type { ProbeOutcome } from '../../electron/main/media-converter/engine/probe';
import { resolveEncoders } from '../../electron/main/media-converter/engine/capabilities';
import { buildPlan } from '../../electron/main/media-converter/plan/stream-plan';
import type { PlannerCapabilities } from '../../electron/main/media-converter/plan/types';
import { MediaQueue } from '../../electron/main/media-converter/queue/queue';
import type { ExecutionHooks, ExecutionJob, ExecutionOutcome, MediaExecutor } from '../../electron/main/media-converter/queue/types';
import {
  AGENT_MEDIA_LIMITS, QUEUE_LIMITS, agentPlanRequestSchema, agentStartRequestSchema, mediaInfoSchema, queueEventSchema,
  type AgentPlan, type AgentPlanRequest, type MediaInfo, type QueueEvent,
} from '../../src/media-converter/contract';
import { keepAllTestRuns, pruneStaleRuns, removeTestRun } from '../support/staleRuns';

/**
 * What agents do with the converter (T-AGENT-01, R-AGENT-03), over the real queue and input
 * registry with a fake prober and executor: no item of the user is touched, a plan runs once and
 * exactly as it was checked, the file limits, and paths only for the tasks an agent started.
 */

const ARTIFACTS = path.join(process.cwd(), 'test-results', 'media-converter');
let root: string;
let runs = 0;
const MEDIA: MediaInfo = mediaInfoSchema.parse({
  kind: 'video',
  container: { demuxer: 'mov', formatName: 'mov,mp4,m4a,3gp,3g2,mj2', majorBrand: 'isom', matroskaDocType: null, extension: 'mp4', identity: 'mp4' },
  sizeBytes: 1_000_000, durationUs: 2_000_000, durationSource: 'format', startTimeUs: 0, bitRate: 4_000_000, primaryVideoIndex: 0,
  video: [{
    index: 0, typeIndex: 0, codec: 'h264', profile: 'High', pixFmt: 'yuv420p', bitDepth: 8, chromaSubsampling: '420', width: 640, height: 360,
    sampleAspectRatio: '1:1', rFrameRate: '25/1', avgFrameRate: '25/1', fps: 25, isVfr: false, rotation: 0, colorPrimaries: 'bt709',
    colorTransfer: 'bt709', colorSpace: 'bt709', colorRange: 'tv', fieldOrder: 'progressive', bitRate: 3_800_000, durationUs: 2_000_000,
    language: null, title: null, default: true, hdr: { format: 'none', dolbyVision: null, masteringDisplay: null, contentLight: null },
  }],
  audio: [{
    index: 1, typeIndex: 0, codec: 'aac', profile: 'LC', channels: 2, channelLayout: 'stereo', sampleRate: 48_000, sampleFormat: 'fltp',
    bitsPerRawSample: null, bitRate: 128_000, bitRateSource: 'stream', durationUs: 2_000_000, language: 'eng', title: null, default: true, forced: false,
  }],
  subtitles: [], covers: [], attachments: 0, chapters: 0, dataStreams: 0,
});
const CAPS: PlannerCapabilities = { encoders: { hevc_videotoolbox: { variants: { '10bit': true } }, h264_videotoolbox: { variants: { '8bit': true } } }, degraded: [], nvencMin: { width: 144, height: 120 } };
const TO_MKV = { task: 'convert', target: 'mkv', preferRemux: true, tier: 'balanced' } as const;
const COMPRESS = { task: 'compress', tier: 'balanced', codec: 'auto', container: 'auto', maxShortSide: null, useGpuForAv1: false, discardIfNotSmaller: true } as const;

class FakeExecutor implements MediaExecutor {
  readonly runs: { job: ExecutionJob; hooks: ExecutionHooks; settle: (outcome: ExecutionOutcome) => void }[] = [];
  run(job: ExecutionJob, hooks: ExecutionHooks) {
    return new Promise<ExecutionOutcome>(settle => {
      hooks.signal.addEventListener('abort', () => settle({ status: 'cancelled' }));
      this.runs.push({ job, hooks, settle });
    });
  }
}
const published = (job: ExecutionJob): ExecutionOutcome => ({ status: 'succeeded', warnings: [],
  outputs: job.targets.map((target, index) => ({ index, path: path.join(target.directory, `${target.baseName}.${target.extension}`), sizeBytes: 400_000, replaced: false })) });

async function setup(name: string, files: string[] = [], overrides: Partial<MediaAgentServiceOptions> = {}, previous?: string) {
  const dir = previous ?? path.join(root, `${String(++runs).padStart(2, '0')}-${name}`);
  const media = path.join(dir, 'media');
  await mkdir(media, { recursive: true });
  for (const file of files) { await mkdir(path.dirname(path.join(media, file)), { recursive: true }); await writeFile(path.join(media, file), `content of ${file}`); }
  const executor = new FakeExecutor();
  const events: QueueEvent[] = [];
  const prober = { probe: vi.fn(async (_path: string): Promise<ProbeOutcome> => ({ ok: true, info: MEDIA })) };
  const queue = new MediaQueue({
    root: path.join(dir, 'state'), inputs: new InputRegistry(), prober, executor, wouldReplace: async () => null, log: () => {},
    capabilities: { planner: async () => ({ ok: true, capabilities: CAPS }), subscribe: () => () => {}, status: () => ({ runtime: { state: 'ready', version: 'n8.1.2' },
      capabilities: { state: 'ready', hardwareEncoders: [], degraded: [], driverUpdates: [], resolvedEncoders: resolveEncoders(CAPS), defaults: { compressCodec: 'hevc' } } }) },
    powerSaveBlocker: { start: () => 1, stop: () => {} }, emit: event => { events.push(queueEventSchema.parse(event)); },
  });
  let now = 0;
  const agent = new MediaAgentService({
    queue, prober, wouldReplace: async () => null, now: () => now, log: () => {},
    capabilities: { planner: async () => ({ ok: true, capabilities: CAPS }), defaults: () => ({ compressCodec: 'hevc' }) }, ...overrides,
  });
  return { dir, media, executor, events, prober, queue, agent, file: (file: string) => path.join(media, file), later: (ms: number) => { now += ms; } };
}
const request = (paths: string[], extra: Partial<AgentPlanRequest> = {}): AgentPlanRequest =>
  agentPlanRequestSchema.parse({ paths, recursive: false, settings: TO_MKV, output: { mode: 'source' }, conflict: 'number', ...extra });
const planned = (value: unknown) => { expect(value).toMatchObject({ status: 'ok', planId: expect.any(String) }); return value as AgentPlan & { planId: string }; };
const NOTHING = { replaceExisting: false, losses: false };
const ALL = { status: 'all', offset: 0, limit: 50 } as const;

beforeAll(async () => {
  await mkdir(ARTIFACTS, { recursive: true });
  await pruneStaleRuns(ARTIFACTS, 'agent-');
  root = await realpath(await mkdtemp(path.join(ARTIFACTS, 'agent-')));
});
afterAll(async () => { if (root && !keepAllTestRuns()) await removeTestRun(root); });

describe('inspecting', () => {
  it('describes files in name order and changes nothing', async () => {
    const h = await setup('inspect', ['b.mp4', 'a.mkv', 'notes.txt', 'sub/c.mp3']);
    const flat = await h.agent.inspect({ paths: [h.media], recursive: false });
    expect(flat).toMatchObject({ status: 'ok', rejected: [], truncated: false });
    expect(flat.status === 'ok' && flat.files.map(file => path.basename(file.path))).toEqual(['a.mkv', 'b.mp4']);
    const deep = await h.agent.inspect({ paths: [h.media], recursive: true });
    expect(deep.status === 'ok' && deep.files.map(file => path.basename(file.path))).toEqual(['a.mkv', 'b.mp4', 'c.mp3']);
    expect(h.queue.snapshot().items).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it('names what cannot be used, never follows a link, and takes a named file whatever its extension', async () => {
    const h = await setup('inspect-refused', ['real.mp4', 'clip.bin', 'broken.mp4']);
    await symlink(h.file('real.mp4'), h.file('link.mp4'));
    h.prober.probe.mockImplementation(async file => file.endsWith('broken.mp4') ? { ok: false, code: 'probe_failed' } : { ok: true, info: MEDIA });
    const result = await h.agent.inspect({ paths: [h.file('clip.bin'), h.file('link.mp4'), h.file('missing.mp4'), h.file('broken.mp4'), 'relative.mp4'], recursive: false });
    expect(result.status === 'ok' && result.files.map(file => path.basename(file.path))).toEqual(['clip.bin']);
    expect(result.status === 'ok' && Object.fromEntries(result.rejected.map(item => [path.basename(item.path), item.code]))).toEqual({
      'link.mp4': 'not_a_regular_file', 'missing.mp4': 'file_unavailable', 'relative.mp4': 'file_unavailable', 'broken.mp4': 'probe_failed' });
    const folder = await h.agent.inspect({ paths: [h.media], recursive: false });
    expect(folder.status === 'ok' && folder.files.map(file => path.basename(file.path))).toEqual(['real.mp4']);
  });

  it('answers no_media_found for a folder without media, and marks what it left out', async () => {
    const h = await setup('inspect-empty', ['notes.txt']);
    expect(await h.agent.inspect({ paths: [h.media], recursive: false })).toEqual({ status: 'refused', code: 'no_media_found' });
    const many = await setup('inspect-many', Array.from({ length: AGENT_MEDIA_LIMITS.inspectFiles + 1 }, (_, index) => `${index}.mp4`));
    const result = await many.agent.inspect({ paths: [many.media], recursive: false });
    expect(result.status === 'ok' && [result.files.length, result.truncated]).toEqual([AGENT_MEDIA_LIMITS.inspectFiles, true]);
  });
});

describe('planning and starting', () => {
  it('plans without touching the queue, then runs exactly that plan once', async () => {
    const h = await setup('start', ['a.mp4']);
    const plan = planned(await h.agent.plan(request([h.file('a.mp4')])));
    expect(plan).toMatchObject({ directory: null, skipped: [], rejected: [], files: [{ path: h.file('a.mp4'), remuxOnly: true, losses: [], replaces: [], outputs: [{ fileName: 'a.mkv', container: 'mkv' }] }] });
    expect(h.queue.snapshot().items).toEqual([]);

    const started = await h.agent.start({ planId: plan.planId, accepted: NOTHING });
    expect(started).toMatchObject({ status: 'ok', rejected: [], tasks: [{ path: h.file('a.mp4') }] });
    expect(await h.agent.start({ planId: plan.planId, accepted: NOTHING })).toEqual({ status: 'refused', code: 'plan_expired' });
    await vi.waitFor(() => expect(h.executor.runs).toHaveLength(1));
    expect(h.executor.runs[0].job).toMatchObject({ inputPath: h.file('a.mp4'), settings: TO_MKV, conflict: 'number', confirmedReplace: [] });
  });

  it('forgets a plan after half an hour and keeps at most twenty', async () => {
    const h = await setup('expiry', ['a.mp4']);
    const first = planned(await h.agent.plan(request([h.file('a.mp4')])));
    h.later(MEDIA_AGENT_POLICY.planLifetimeMs);
    expect(await h.agent.start({ planId: first.planId, accepted: NOTHING })).toEqual({ status: 'refused', code: 'plan_expired' });
    const oldest = planned(await h.agent.plan(request([h.file('a.mp4')])));
    for (let index = 0; index < MEDIA_AGENT_POLICY.plans; index++) await h.agent.plan(request([h.file('a.mp4')]));
    expect(await h.agent.start({ planId: oldest.planId, accepted: NOTHING })).toEqual({ status: 'refused', code: 'plan_expired' });
  });

  it('never runs a file that changed or went after it was planned', async () => {
    const h = await setup('changed', ['a.mp4', 'b.mp4', 'c.mp4']);
    const plan = planned(await h.agent.plan(request([h.media])));
    await appendFile(h.file('a.mp4'), 'edited');
    await removeTestRun(h.file('b.mp4'));
    const started = await h.agent.start({ planId: plan.planId, accepted: NOTHING });
    expect(started).toMatchObject({ status: 'ok', tasks: [{ path: h.file('c.mp4') }],
      rejected: [{ path: h.file('a.mp4'), code: 'input_changed' }, { path: h.file('b.mp4'), code: 'input_missing' }] });
  });

  it('leaves the user\'s item of the same file alone, and lets one file have several tasks', async () => {
    const h = await setup('own-items', ['a.mp4']);
    const { added: [userItem] } = await h.queue.add([h.file('a.mp4')]);
    await h.queue.drain();
    const before = h.queue.snapshot().items[0];
    const first = planned(await h.agent.plan(request([h.file('a.mp4')])));
    const second = planned(await h.agent.plan(request([h.file('a.mp4')], { settings: { task: 'extract-audio', format: 'copy', tier: 'balanced', allTracks: false } })));
    await h.agent.start({ planId: first.planId, accepted: NOTHING });
    await h.agent.start({ planId: second.planId, accepted: NOTHING });
    const { items } = h.queue.snapshot();
    expect(items).toHaveLength(3);
    expect(items.find(item => item.id === userItem)).toEqual(before);
    // The agent's items were never idle: the page's start could not have taken them.
    for (const event of h.events) if (event.kind === 'items') for (const item of event.items) if (item.id !== userItem) expect(item.state.status).not.toBe('idle');
  });

  it('skips what is already in the target format and refuses a plan of nothing', async () => {
    const h = await setup('nothing', ['a.mp4']);
    const plan = await h.agent.plan(request([h.file('a.mp4')], { settings: { ...TO_MKV, target: 'mp4' } }));
    expect(plan).toMatchObject({ status: 'ok', planId: null, files: [], skipped: [{ path: h.file('a.mp4'), reason: 'already_target' }] });
  });

  it('resolves the codec of this computer for auto', async () => {
    const h = await setup('auto', ['a.mp4']);
    const plan = planned(await h.agent.plan(request([h.file('a.mp4')], { settings: COMPRESS })));
    expect(plan.settings).toMatchObject({ task: 'compress', codec: 'hevc' });
    expect(plan.files[0].outputs).toEqual([{ fileName: 'a-compressed.mp4', container: 'mp4' }]);
  });

  it('takes at most a hundred files', async () => {
    const h = await setup('limit', Array.from({ length: AGENT_MEDIA_LIMITS.files + 1 }, (_, index) => `${index}.mp4`));
    expect(await h.agent.plan(request([h.media]))).toEqual({ status: 'refused', code: 'too_many_files', limit: AGENT_MEDIA_LIMITS.files });
    expect(h.prober.probe).not.toHaveBeenCalled();
  });

  it('asks for what it would replace and lose, and replaces only the files it listed', async () => {
    const lossy = { ...MEDIA, kind: 'audio' as const, video: [], primaryVideoIndex: null, container: { ...MEDIA.container, identity: 'm4a' as const, extension: 'm4a', majorBrand: 'M4A ' } };
    const h = await setup('confirm', ['a.m4a'], { wouldReplace: async (_directory, base, extension) => `${base}.${extension}` });
    await writeFile(h.file('a.flac'), 'existing');
    h.prober.probe.mockResolvedValue({ ok: true, info: lossy });
    const plan = planned(await h.agent.plan(request([h.file('a.m4a')], { settings: { ...TO_MKV, target: 'flac' }, conflict: 'overwrite' })));
    expect(plan.files[0]).toMatchObject({ losses: ['lossy_to_lossless'], replaces: ['a.flac'] });
    for (const accepted of [NOTHING, { replaceExisting: true, losses: false }, { replaceExisting: false, losses: true }]) {
      expect(await h.agent.start({ planId: plan.planId, accepted })).toEqual({ status: 'refused', code: 'confirmation_required' });
    }
    expect(await h.agent.start({ planId: plan.planId, accepted: { replaceExisting: true, losses: true } })).toMatchObject({ status: 'ok', tasks: [{}] });
    await vi.waitFor(() => expect(h.executor.runs[0]?.job).toMatchObject({ conflict: 'overwrite', confirmedReplace: ['a.flac'] }));
    expect(h.executor.runs[0].job.agentReplacements).toEqual([{ fileName: 'a.flac', state: await readInputState(h.file('a.flac')) }]);
    expect(JSON.stringify(plan)).not.toContain('objectIdentity');
    expect(JSON.stringify(h.queue.snapshot())).not.toContain('agentReplacements');
  });

  it('writes into a given folder for this call only', async () => {
    const h = await setup('directory', ['a.mp4', 'out/keep.txt']);
    const out = h.file('out');
    const plan = planned(await h.agent.plan(request([h.file('a.mp4')], { output: { mode: 'path', directory: out } })));
    expect(plan.directory).toBe(out);
    await h.agent.start({ planId: plan.planId, accepted: NOTHING });
    await vi.waitFor(() => expect(h.executor.runs[0]?.job.targets).toEqual([{ directory: out, baseName: 'a', extension: 'mkv' }]));
    expect(h.queue.snapshot().outputDirectories).toEqual([]);
    for (const directory of [h.file('nowhere'), h.file('a.mp4'), 'relative']) {
      expect(await h.agent.plan(request([h.file('a.mp4')], { output: { mode: 'path', directory } }))).toEqual({ status: 'refused', code: 'output_directory_unavailable' });
    }
  });

  it('reports a full queue instead of dropping unfinished items', async () => {
    const h = await setup('full', ['a.mp4']);
    const state = await readInputState(h.file('a.mp4'));
    if (typeof state === 'string') throw new Error(state);
    const base = { path: h.file('a.mp4'), state, media: MEDIA, settings: TO_MKV, targets: [{ directory: h.media, baseName: 'a', extension: 'mkv' }],
      output: { directory: h.media, beside: true, conflict: 'number' as const, confirmedReplace: [] } };
    const outcome = buildPlan(MEDIA, TO_MKV, CAPS);
    if (outcome.status !== 'ready') throw new Error(outcome.status);
    const results = await h.queue.enqueuePlanned(Array.from({ length: QUEUE_LIMITS.items + 1 }, () => ({ ...base, plan: outcome.plan })));
    expect(results.filter(result => result.ok)).toHaveLength(QUEUE_LIMITS.items);
    expect(results.at(-1)).toEqual({ ok: false, code: 'queue_full' });
    await h.queue.shutdown();
  });

  it('answers busy when checking takes too long, leaving nothing behind', async () => {
    const h = await setup('slow', ['a.mp4'], { prepareTimeoutMs: 20 });
    h.prober.probe.mockImplementation(() => new Promise(() => {}));
    await expect(h.agent.plan(request([h.file('a.mp4')]))).rejects.toMatchObject({ code: 'busy' });
    expect(await h.queue.taskViews()).toEqual([]);
  });
});

describe('tasks', () => {
  it('gives paths for the agent\'s tasks only, also after a restart', async () => {
    const h = await setup('tasks', ['mine.mp4', 'theirs.mp4']);
    const { added: [userItem] } = await h.queue.add([h.file('theirs.mp4')]);
    await h.queue.drain();
    const plan = planned(await h.agent.plan(request([h.file('mine.mp4')])));
    const started = await h.agent.start({ planId: plan.planId, accepted: NOTHING });
    const taskId = started.status === 'ok' ? started.tasks[0].taskId : '';
    expect(await h.agent.tasks({ ...ALL, status: 'finished' })).toEqual({ status: 'ok', total: 0, tasks: [] });
    await vi.waitFor(() => expect(h.executor.runs).toHaveLength(1));
    h.executor.runs[0].settle(published(h.executor.runs[0].job));
    const done = { taskId, startedBy: 'agent', path: h.file('mine.mp4'), state: { status: 'succeeded' }, outputs: [{ path: h.file('mine.mkv'), fileName: 'mine.mkv', sizeBytes: 400_000, replaced: false }] };
    await vi.waitFor(async () => expect(await h.agent.tasks({ ...ALL, taskIds: [taskId] })).toMatchObject({ total: 1, tasks: [done] }));
    const all = await h.agent.tasks(ALL);
    const theirs = all.tasks.find(task => task.taskId === userItem)!;
    expect(theirs).toMatchObject({ startedBy: 'user', fileName: 'theirs.mp4', folderName: 'media', path: null });
    expect(JSON.stringify(theirs)).not.toContain(h.media);
    // The page's snapshot still carries no path at all (AC-ENGINE-07-3).
    expect(JSON.stringify(h.queue.snapshot())).not.toContain(h.media);

    await h.queue.shutdown();
    expect(JSON.parse(await readFile(path.join(h.dir, 'state', 'state.json'), 'utf8')).items.map((item: { origin?: string }) => item.origin)).toEqual([undefined, 'agent']);
    const next = await setup('tasks', [], {}, h.dir);
    expect(await next.agent.tasks({ ...ALL, taskIds: [taskId] })).toMatchObject({ tasks: [done] });
    expect(await next.agent.cancel({ taskId })).toEqual({ status: 'refused', code: 'not_running' });
  });

  it('cancels only what an agent started', async () => {
    const h = await setup('cancel', ['mine.mp4', 'theirs.mp4']);
    const { added: [userItem] } = await h.queue.add([h.file('theirs.mp4')]);
    await h.queue.drain();
    await h.queue.start({ itemIds: [userItem], settings: TO_MKV, output: { mode: 'source', conflict: 'number' }, confirmed: { lossyToLossless: [], replaceExisting: false } });
    expect(await h.agent.cancel({ taskId: userItem })).toEqual({ status: 'refused', code: 'not_started_by_agent' });
    expect(await h.agent.cancel({ taskId: 'nothing' })).toEqual({ status: 'refused', code: 'task_not_found' });
    const plan = planned(await h.agent.plan(request([h.file('mine.mp4')])));
    const started = await h.agent.start({ planId: plan.planId, accepted: NOTHING });
    const taskId = started.status === 'ok' ? started.tasks[0].taskId : '';
    expect(await h.agent.cancel({ taskId })).toEqual({ status: 'ok' });
    expect(await h.agent.tasks({ ...ALL, taskIds: [taskId] })).toMatchObject({ tasks: [{ state: { status: 'cancelled' } }] });
    expect(await h.agent.cancel({ taskId })).toEqual({ status: 'refused', code: 'not_running' });
    expect(h.queue.snapshot().items.find(item => item.id === userItem)?.state.status).toBe('running');
    await h.queue.shutdown();
  });
});

describe('requests', () => {
  it('have no room for ffmpeg arguments or unknown encoders', () => {
    const valid = { paths: ['/a.mp4'], recursive: false, settings: COMPRESS, output: { mode: 'source' }, conflict: 'number' };
    expect(agentPlanRequestSchema.safeParse(valid).success).toBe(true);
    for (const settings of [{ ...COMPRESS, args: ['-i'] }, { ...COMPRESS, codec: 'libx264' }, { ...COMPRESS, crf: 18 }, { ...TO_MKV, target: 'mp4 -y' }]) {
      expect(agentPlanRequestSchema.safeParse({ ...valid, settings }).success).toBe(false);
    }
    expect(agentPlanRequestSchema.safeParse({ ...valid, paths: Array(AGENT_MEDIA_LIMITS.paths + 1).fill('/a.mp4') }).success).toBe(false);
    expect(agentPlanRequestSchema.safeParse({ ...valid, paths: ['/a\0.mp4'] }).success).toBe(false);
    expect(agentStartRequestSchema.safeParse({ planId: 'x', accepted: NOTHING, paths: ['/other.mp4'] }).success).toBe(false);
  });
});
