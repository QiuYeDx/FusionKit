import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  app: { isPackaged: false, getGPUInfo: async () => ({ gpuDevice: [] }), getPath: () => '' },
  protocol: { handle: () => undefined, unhandle: () => undefined },
  ipcMain: {}, dialog: {}, shell: { trashItem: vi.fn() }, powerSaveBlocker: { start: () => 1, stop: () => undefined },
}));
vi.mock('electron', () => electron);

import { registerMediaConverter } from '../../electron/main/media-converter';
import { BUNDLED_FFMPEG, BUNDLED_FFPROBE } from './helpers/bundled-paths';
import { MEDIA_CONVERTER_CHANNELS as C } from '../../src/media-converter/channels';
import type { AgentInspection, AgentPlan, AgentStarted, AgentTaskPage, ConversionSettings, MediaConverterSnapshot } from '../../src/media-converter/contract';
import { FIXTURE_H264, realFfmpegAvailable } from './helpers/real-runtime';

/**
 * The agent channels over the production composition and the host's real engine (V-AGENT-01-2):
 * inspect, plan, start, poll and read the output of a compression, a conversion and an audio
 * extraction, and an overwrite that goes through the trash.
 */
const environment = { mode: 'development', appRoot: process.cwd() } as const;
const enabled = process.platform === 'darwin' || (process.platform === 'win32' && process.env.FUSIONKIT_MEDIA_ACCEPTANCE === '1');
const available = enabled && await realFfmpegAvailable(environment);

describe.skipIf(!available)('agents with the real engine', () => {
  let root: string, clip: string, before: string;
  const handlers = new Map<string, (event: unknown, input: unknown) => Promise<{ ok: boolean; value?: unknown; error?: unknown }>>();
  let registration: ReturnType<typeof registerMediaConverter>;
  const hash = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex');
  const call = async <T>(channel: string, input: unknown): Promise<T> => {
    const result = await handlers.get(channel)!({}, input);
    expect(result, channel).toMatchObject({ ok: true });
    return result.value as T;
  };
  const probe = (file: string) => JSON.parse(spawnSync(BUNDLED_FFPROBE,
    ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { windowsHide: true, timeout: 30_000 }).stdout.toString()) as { streams: { codec_name: string; codec_type: string }[]; format: { duration: string } };

  async function convert(settings: ConversionSettings | (Omit<Extract<ConversionSettings, { task: 'compress' }>, 'codec'> & { codec: 'auto' }), conflict: 'number' | 'overwrite' = 'number') {
    const plan = await call<AgentPlan>(C.agentPlan, { paths: [clip], recursive: false, settings, output: { mode: 'source' }, conflict });
    expect(plan).toMatchObject({ status: 'ok', rejected: [] });
    const started = await call<AgentStarted>(C.agentStart, { planId: plan.planId, accepted: { replaceExisting: conflict === 'overwrite', losses: true } });
    const taskId = started.tasks[0].taskId;
    let task!: AgentTaskPage['tasks'][number];
    await vi.waitFor(async () => {
      task = (await call<AgentTaskPage>(C.agentTasks, { taskIds: [taskId], status: 'all', offset: 0, limit: 1 })).tasks[0];
      expect(task.finishedAt, JSON.stringify(task.state)).not.toBeNull();
    }, { timeout: 60_000, interval: 100 });
    expect(task.state).toEqual({ status: 'succeeded' });
    return { plan, task, streams: probe(task.outputs[0].path!).streams };
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fusionkit-agent-real-')));
    const media = path.join(root, '素材 folder');
    await mkdir(media);
    clip = path.join(media, '片段 clip.mp4');
    const made = spawnSync(BUNDLED_FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=2',
      '-f', 'lavfi', '-i', 'sine=d=2', '-c:v', FIXTURE_H264, '-b:v', '6M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip], { windowsHide: true, timeout: 30_000 });
    if (made.status !== 0) throw new Error(made.stderr.toString());
    before = await hash(clip);
    electron.shell.trashItem.mockImplementation(async (target: string) => {
      expect(target).toBe(path.join(media, '片段 clip.mkv'));
      await rename(target, path.join(root, 'previous.mkv'));
    });
    registration = registerMediaConverter({ getWindow: () => null, environment, userDataPath: path.join(root, 'data'), platform: process.platform, trust: () => true,
      ipc: { handle: (channel: string, handler: never) => { handlers.set(channel, handler); }, removeHandler: () => undefined } as never });
    await registration.ready;
  }, 60_000);
  afterAll(async () => {
    await registration?.shutdown('app_quit');
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('inspects, compresses, converts, extracts and replaces through the trash', async () => {
    const inspected = await call<AgentInspection>(C.agentInspect, { paths: [path.dirname(clip)], recursive: false });
    expect(inspected.files).toMatchObject([{ path: clip, media: { kind: 'video', video: [{ width: 640, height: 360 }] } }]);

    const compressed = await convert({ task: 'compress', tier: 'balanced', codec: 'auto', container: 'auto', maxShortSide: null, useGpuForAv1: false, discardIfNotSmaller: true });
    const snapshot = await call<MediaConverterSnapshot>(C.getSnapshot, {});
    const codec = process.platform === 'darwin' || snapshot.resolvedEncoders.hevc.gpuOn?.hardware ? 'hevc' : 'h264';
    expect(compressed.plan.settings).toMatchObject({ codec });
    expect(compressed.task.outputs[0].path).toBe(path.join(path.dirname(clip), '片段 clip-compressed.mp4'));
    expect(compressed.streams.map(stream => stream.codec_name)).toEqual([codec, 'aac']);
    expect(compressed.task.outputs[0].sizeBytes).toBeLessThan(compressed.task.sourceBytes!);

    const mkv = { task: 'convert', target: 'mkv', preferRemux: true, tier: 'balanced' } as const;
    const converted = await convert(mkv);
    expect(converted.streams.map(stream => stream.codec_name)).toEqual(['h264', 'aac']);
    expect((await convert(mkv)).task.outputs[0].fileName).toBe('片段 clip (1).mkv');
    const previous = await hash(converted.task.outputs[0].path!);
    expect(electron.shell.trashItem).not.toHaveBeenCalled();
    const replaced = await convert(mkv, 'overwrite');
    expect(replaced.plan.files[0].replaces).toEqual(['片段 clip.mkv']);
    expect(replaced.task.outputs[0]).toMatchObject({ fileName: '片段 clip.mkv', replaced: true });
    expect(electron.shell.trashItem).toHaveBeenCalledTimes(1);
    expect(await hash(path.join(root, 'previous.mkv'))).toBe(previous);

    const audio = await convert({ task: 'extract-audio', format: 'mp3', tier: 'balanced', allTracks: false });
    expect(audio.streams.map(stream => stream.codec_name)).toEqual(['mp3']);

    expect(await hash(clip)).toBe(before);
    expect((await readdir(path.dirname(clip))).sort()).toEqual(['片段 clip (1).mkv', '片段 clip-compressed.mp4', '片段 clip.mkv', '片段 clip.mp3', '片段 clip.mp4'].sort());
  }, 120_000);
});
