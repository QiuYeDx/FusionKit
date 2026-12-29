import { expect, it, vi } from 'vitest';
import { asmrTimingThreads, canPrepareAsmrAhead } from '../../electron/main/subtitle-studio/transcription/lookahead';
import { AsmrPerformance, createCudaObservations, TemporaryMediaUsage } from '../../electron/main/subtitle-studio/transcription/performance';
import { asmrMetricsSchema } from '../../src/subtitle-studio/transcription/task-contract';

const GiB = 1024 ** 3;
const resources = { parallelism: 8, freeBytes: 4 * GiB, totalBytes: 16 * GiB };
const input = { backend: 'cuda' as const, sourcePath: 'D:\\audio.wav', sourceBytes: GiB / 8, durationMs: 7200_000 };

it('limits lookahead to bounded CUDA workloads with room for the active file', () => {
  expect(canPrepareAsmrAhead(input, resources)).toBe(true);
  for (const backend of ['cpu', 'metal'] as const)
    expect(canPrepareAsmrAhead({ ...input, backend }, resources)).toBe(false);
  for (const sourcePath of ['\\\\server\\track.wav', '//host/track.wav'])
    expect(canPrepareAsmrAhead({ ...input, sourcePath }, resources)).toBe(false);
  for (const sourceBytes of [0, NaN, -1, GiB + 1])
    expect(canPrepareAsmrAhead({ ...input, sourceBytes }, resources)).toBe(false);
  for (const durationMs of [undefined, 0, 21600_001])
    expect(canPrepareAsmrAhead({ ...input, durationMs }, resources)).toBe(false);
  for (const change of [{ parallelism: 4 }, { freeBytes: GiB }, { totalBytes: 64 * GiB }])
    expect(canPrepareAsmrAhead(input, { ...resources, ...change })).toBe(false);
  expect([asmrTimingThreads(true, 12), asmrTimingThreads(false, 12), asmrTimingThreads(false, 1)]).toEqual([2, 4, 1]);
});

it('keeps a single timeline per file, accumulates repeated stages and records overlapping storage', () => {
  const usage = new TemporaryMediaUsage();
  let now = 0;
  const first = new AsmrPerformance(usage, () => now);
  const next = new AsmrPerformance(usage, () => now);
  first.mediaBytes(100);
  now = 10; first.enter('first');
  now = 15; first.enter('window'); first.windowBytes(12);
  now = 20; next.preparedAhead = true; next.startOverlap(); next.enter('copy'); next.mediaBytes(200);
  first.windowBytes(0);
  now = 25; first.enter('first');
  now = 30; first.enter('retry'); next.enter('detect');
  now = 35; first.enter('confirm'); next.endOverlap(); next.enter('wait');
  now = 40; first.enter('cleanup');
  now = 45;
  const done = first.finish();
  expect(done).toMatchObject({ elapsedMs: 45, preparedAhead: false, peakTemporaryBytes: 112,
    peakConcurrentTemporaryBytes: 312, requests: { first: 2, retry: 1, confirm: 1 },
    stagesMs: { queue: 10, first: 10, window: 10, retry: 5, confirm: 5, cleanup: 5 } });
  now = 50; next.endOverlap(); next.enter('modelLoad'); next.mediaBytes(300);
  now = 65; next.observeWorker(42); next.observeWorker(5); next.observeWorker(Infinity);
  expect(next.finish()).toMatchObject({ preparedAhead: true, overlapMs: 15, peakTimingRssBytes: 42, peakConcurrentTemporaryBytes: 312,
    stagesMs: { queue: 20, copy: 10, detect: 5, wait: 15, modelLoad: 15 } });
  expect(first.finish()).toBe(done);
  expect(asmrMetricsSchema.parse(done)).toEqual(done);
  expect(asmrMetricsSchema.safeParse({ ...done, filePath: 'not allowed' }).success).toBe(false);
  expect(asmrMetricsSchema.safeParse({ ...done, stagesMs: { transcript: 1 } }).success).toBe(false);
});

it('reuses the attested GPU sample only for the verified process and does not poll by default', async () => {
  const probe = vi.fn(async () => 42);
  const cuda = createCudaObservations(probe, false);
  const signal = new AbortController().signal;
  const stats = new AsmrPerformance(new TemporaryMediaUsage());
  expect(await cuda.verify({ processId: 12, signal })).toBe(42);
  cuda.watch(20, signal, stats);
  expect(cuda.watch(12, signal, stats)).toBeUndefined();
  expect(stats.finish()).toMatchObject({ cudaSamples: 1, peakCudaBytes: 42 });
  expect(probe).toHaveBeenCalledOnce();
});

it('does not stack slow GPU probes and joins a pending sample on shutdown', async () => {
  vi.useFakeTimers();
  try {
    const probe = vi.fn(async ({ signal }: { signal: AbortSignal }) =>
      new Promise<number | undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true })));
    probe.mockResolvedValueOnce(32).mockResolvedValueOnce(80);
    const cuda = createCudaObservations(probe, true);
    const signal = new AbortController().signal;
    const stats = new AsmrPerformance(new TemporaryMediaUsage());
    await cuda.verify({ processId: 44, signal });
    const stop = cuda.watch(44, signal, stats)!;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(probe).toHaveBeenCalledTimes(3);
    await stop();
    expect(probe.mock.calls[2]![0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(probe).toHaveBeenCalledTimes(3);
    expect(stats.finish()).toMatchObject({ peakCudaBytes: 80, cudaSamples: 2 });
  } finally { vi.useRealTimers(); }
});
