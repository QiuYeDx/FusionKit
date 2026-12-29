import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from './fixtures/probe/vfr.json';
import { defaultCompressSettings, DEFAULT_QUEUE_OPTIONS } from '../../src/media-converter/contract';
import { normalizeProbe } from '../../electron/main/media-converter/engine/probe';
import type { MediaRunLimits } from '../../electron/main/media-converter/engine/runtime';
import { MediaOutputs } from '../../electron/main/media-converter/engine/output';
import { CompressionTrials } from '../../electron/main/media-converter/trial';

describe('bounded compression trials', () => {
  let root: string, outputs: MediaOutputs;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'fk-trial-'));
    outputs = new MediaOutputs({ root, platform: 'win32', trashItem: async () => undefined });
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  function setup(options: { truncated?: boolean; stale?: boolean; hold?: boolean; holdProbe?: boolean } = {}) {
    const normalized = normalizeProbe(fixture.ffprobe, fixture.file);
    if (!normalized.ok) throw new Error('invalid fixture');
    const media = normalized.info;
    let reads = 0;
    const previewInput = async () => ({ media, file: path.join(root, 'owned.mp4'), generation: options.stale ? ++reads : 1 });
    const run = vi.fn(async (_tool: string, _args: readonly string[], limits: MediaRunLimits) => {
      if (options.hold && !limits.signal?.aborted) await new Promise(resolve => limits.signal?.addEventListener('abort', resolve, { once: true }));
      return { status: 'closed', exitCode: 0, stdout: Buffer.from('png'), stderr: Buffer.alloc(0), aborted: !!limits.signal?.aborted };
    });
    const durationUs = options.truncated ? 3_000_000 : 10_000_000;
    let release: (() => void) | undefined;
    const prober = { dispose: vi.fn(() => release?.()), probe: vi.fn(async () => {
      if (options.holdProbe) await new Promise<void>(resolve => { release = resolve; });
      return { ok: true as const, info: { ...media, durationUs, sizeBytes: 800000, video: [{ ...media.video[0], durationUs }] } };
    }) };
    const trials = new CompressionTrials({
      queue: { previewInput, options: { ...DEFAULT_QUEUE_OPTIONS } }, outputs, runtime: { run } as never, makeProber: () => prober,
      capabilities: { planner: async () => ({ ok: true, capabilities: { encoders: {}, degraded: [], nvencMin: { width: 144, height: 120 } } }) },
    });
    const request = { itemId: 'item', requestId: randomUUID(), startMs: 5000, settings: defaultCompressSettings('h264') };
    return { trials, run, prober, request };
  }

  it('uses the planned codec and limits, offsets only the source frames, and cleans up its private sample', async () => {
    const { trials, request, run } = setup();
    try {
      const sample = await trials.start(request);
      expect(sample).toMatchObject({ encoder: 'libopenh264', startMs: 5000, durationMs: 10000, bytes: 800000 });
      const args = run.mock.calls[0][1];
      expect(args[args.indexOf('-ss') + 1]).toBe('5.000000');
      expect(args[args.indexOf('-t') + 1]).toBe('10.000000');
      expect(Number(args[args.indexOf('-fs') + 1])).toBe(128 * 1024 ** 2);
      expect(args.at(-1)).toContain(outputs.workRoot);
      await expect(trials.read('other', [request.requestId, 'source', '1000'])).rejects.toThrow();
      await expect(trials.read('item', [request.requestId, 'source', '10000'])).rejects.toThrow();
      for (const side of ['source', 'output']) await trials.read('item', [request.requestId, side, '2000']);
      const times = run.mock.calls.slice(1).map(([, frame]) => Number(frame[frame.indexOf('-ss') + 1]));
      expect(times[0] - times[1]).toBeCloseTo(5, 1);
      expect(await trials.stop(randomUUID())).toBe(false);
      await expect(trials.start({ ...request, requestId: randomUUID() })).rejects.toMatchObject({ code: 'busy' });
    } finally { await trials.stop(request.requestId); }
    expect(await readdir(outputs.workRoot)).toEqual([]);
    await expect(trials.read('item', [request.requestId, 'output', '0'])).rejects.toThrow();
  });

  it('does not seek over the audio priming samples at the start and owns only the trial probe', async () => {
    const { trials, request, run, prober } = setup({ holdProbe: true });
    const result = trials.start({ ...request, startMs: 0 }).catch(() => null);
    await vi.waitFor(() => expect(prober.probe).toHaveBeenCalledOnce());
    expect(run.mock.calls[0][1]).not.toContain('-ss');
    await trials.stop(request.requestId);
    expect(prober.dispose).toHaveBeenCalledOnce();
    expect(await result).toBeNull();
    expect(await readdir(outputs.workRoot)).toEqual([]);
  });

  it.each([{ truncated: true }, { stale: true }])('rejects %j before offering any frame or size estimate', async options => {
    const { trials, request } = setup(options);
    await expect(trials.start(request)).rejects.toThrow();
    expect(await readdir(outputs.workRoot)).toEqual([]);
  });

  it('joins a cancelled encoder before removing the workspace and never probes the partial result', async () => {
    const { trials, request, run, prober } = setup({ hold: true });
    const result = trials.start(request).catch(() => null);
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(await trials.stop(request.requestId)).toBe(true);
    expect(await result).toBeNull();
    expect(prober.probe).not.toHaveBeenCalled();
    expect(await readdir(outputs.workRoot)).toEqual([]);
  });
});
