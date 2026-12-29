import { mkdir, open, statfs } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { CompressionTrial, MediaConverterRequest } from '../../../src/media-converter/contract';
import type { Media } from '../media-editing/stream';
import { FrameComparison, matrixOf } from './compare';
import type { MediaCapabilities } from './engine/capabilities';
import type { MediaOutputs } from './engine/output';
import type { MediaProber } from './engine/probe';
import type { MediaToolRunner } from './engine/runtime';
import { ffmpegSeconds, toFfmpegArgs } from './plan/args';
import { buildPlan } from './plan/stream-plan';
import type { MediaQueue } from './queue/queue';
import { MediaQueueError } from './queue/types';

const CAP = 128 * 1024 ** 2;
const TTL = 10 * 60 * 1000;
type Request = MediaConverterRequest<'trial'>;
interface Session {
  request: Request;
  controller: AbortController;
  work?: string;
  ready?: Promise<CompressionTrial>;
  frames?: FrameComparison;
  timer?: NodeJS.Timeout;
  duration?: number;
  cleanup?: Promise<void>;
}

export function trialRange(bytes: number, sampledMs: number, totalMs: number) {
  const rest = bytes * Math.max(0, totalMs - sampledMs) / sampledMs;
  // A broad scene-complexity allowance on the unsampled portion only.
  return { low: Math.round(bytes + rest * 0.65), high: Math.round(bytes + rest * 1.35) };
}

/** A private, cancellable sample, never a queue output. The renderer gets a pair of frames by ID. */
export class CompressionTrials {
  #active?: Session;
  constructor(private options: {
    runtime: MediaToolRunner;
    makeProber: () => Pick<MediaProber, 'probe' | 'dispose'>;
    queue: Pick<MediaQueue, 'options' | 'previewInput'>;
    capabilities: Pick<MediaCapabilities, 'planner'>;
    outputs: Pick<MediaOutputs, 'workRoot' | 'workDirectory' | 'removeWorkDirectory'>;
  }) {}

  get encoding() { return !!this.#active && !this.#active.frames; }

  async start(request: Request) {
    if (this.#active) throw new MediaQueueError('busy', 'Another sample is open.');
    const session: Session = { request, controller: new AbortController() };
    this.#active = session;
    session.ready = this.#encode(session);
    try {
      const value = await session.ready;
      session.controller.signal.throwIfAborted();
      this.#keep(session);
      return value;
    } catch (error) {
      await this.#cleanup(session);
      throw error;
    }
  }

  #keep(session: Session) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => { void this.stop(session.request.requestId); }, TTL);
    session.timer.unref();
  }

  async stop(requestId?: string) {
    const active = this.#active;
    if (!active || (requestId && requestId !== active.request.requestId)) return false;
    active.controller.abort();
    await active.ready?.catch(() => undefined);
    await this.#cleanup(active);
    return true;
  }

  #cleanup(session: Session) {
    return session.cleanup ??= (async () => {
      clearTimeout(session.timer);
      session.controller.abort();
      if (session.work) await this.options.outputs.removeWorkDirectory(session.work);
      if (this.#active === session) this.#active = undefined;
    })();
  }

  async read(id: string, rest: string[]): Promise<Media> {
    const session = this.#active;
    const [token, side, at] = rest;
    if (!session?.frames || rest.length !== 3 || id !== session.request.itemId || token !== session.request.requestId ||
        !/^\d{1,5}$/.test(at) || Number(at) >= session.duration! || (side !== 'source' && side !== 'output'))
      throw new Error('Unknown sample frame.');
    session.controller.signal.throwIfAborted();
    this.#keep(session);
    const absolute = Number(at) + (side === 'source' ? session.request.startMs : 0);
    return session.frames.read(id, ['0', side, String(absolute)]);
  }

  async #encode(session: Session): Promise<CompressionTrial> {
    const { outputs, queue, runtime, capabilities, makeProber } = this.options;
    const { itemId, startMs, settings } = session.request;
    const { signal } = session.controller;
    const source = await queue.previewInput(itemId);
    const video = source?.media.video.find(v => v.index === source.media.primaryVideoIndex);
    if (!source || !video || video.hdr.format !== 'none' || !source.media.durationUs)
      throw new MediaQueueError('invalid_request', 'An idle SDR video with known duration is required.');
    const totalMs = Math.floor(Math.min(source.media.durationUs, video.durationUs ?? Infinity) / 1000);
    const ms = Math.min(10_000, totalMs - startMs);
    if (ms < 1000) throw new MediaQueueError('invalid_request', 'Choose a longer sample.');
    const caps = await capabilities.planner();
    if (!caps.ok) throw new MediaQueueError(caps.code, 'No encoders available.');
    const plan = buildPlan(source.media, settings, caps.capabilities);
    if (plan.status !== 'ready') throw new MediaQueueError('invalid_request', 'This sample cannot be encoded.');
    const output = plan.plan.outputs[0];
    const picture = output.streams.find(d => d.source.kind === 'video');
    if (picture?.action !== 'encode') throw new MediaQueueError('invalid_request', 'No video selected.');
    signal.throwIfAborted();

    await mkdir(outputs.workRoot, { recursive: true });
    const disk = await statfs(outputs.workRoot);
    if (disk.bavail * disk.bsize < CAP + 512 * 1024 ** 2) throw new MediaQueueError('disk_space_low', 'No room for sample.');
    const work = 'sample-' + randomUUID();
    const directory = outputs.workDirectory(work);
    await mkdir(directory);
    session.work = work;
    const file = path.join(directory, 'sample.' + output.container.extension);
    await (await open(file, 'wx')).close();
    const args = toFfmpegArgs({ ...output, durationLimitUs: ms * 1000, capBytes: CAP }, {
      inputPath: source.file, demuxer: source.media.container.demuxer, partialPath: file, lowUsage: queue.options.lowUsage,
    });
    signal.throwIfAborted();
    const started = performance.now();
    const encoded = await runtime.run('ffmpeg', [
      '-hide_banner', '-nostdin', '-v', 'error', ...(startMs ? ['-ss', ffmpegSeconds(startMs * 1000)] : []), ...args,
    ], { signal, timeoutMs: 180_000, stdoutMaxBytes: 16384, stderrMaxBytes: 65536 });
    const elapsedMs = Math.round(performance.now() - started);
    signal.throwIfAborted();
    if (encoded.status !== 'closed' || encoded.exitCode !== 0 || encoded.aborted || encoded.outputExceeded || encoded.timedOut)
      throw new MediaQueueError('encode_failed', 'Sample encode failed.');
    // Cancelling an inspection must not stop the queue's concurrent input probes.
    const prober = makeProber();
    const cancel = () => prober.dispose();
    signal.addEventListener('abort', cancel, { once: true });
    const found = await prober.probe(file).finally(() => {
      signal.removeEventListener('abort', cancel);
      if (!signal.aborted) prober.dispose();
    });
    signal.throwIfAborted();
    const info = found.ok ? found.info : null;
    const result = info?.video.find(v => v.index === info.primaryVideoIndex);
    const durationMs = Math.floor((result?.durationUs ?? info?.durationUs ?? 0) / 1000);
    if (!info || !result || !info.sizeBytes || info.sizeBytes >= CAP || Math.abs(durationMs - ms) > Math.min(500, ms / 10))
      throw new MediaQueueError('encode_failed', 'The sample was truncated or unreadable.');
    const valid = async () => {
      signal.throwIfAborted();
      const latest = await queue.previewInput(itemId);
      signal.throwIfAborted();
      return latest?.generation === source.generation && latest.file === source.file;
    };
    if (!await valid()) throw new MediaQueueError('input_changed', 'The source changed.');
    session.duration = Math.min(ms, durationMs);
    session.frames = new FrameComparison({ runtime, signal, find: async () => await valid() ? {
      source: source.file, output: file, stream: video.index, matrix: matrixOf(video), fps: video.fps,
    } : null });
    return { startMs, durationMs: session.duration, elapsedMs, bytes: info.sizeBytes,
      encoder: picture.encode.encoder, variant: picture.encode.variant, width: result.width, height: result.height,
      estimate: trialRange(info.sizeBytes, durationMs, totalMs) };
  }
}
