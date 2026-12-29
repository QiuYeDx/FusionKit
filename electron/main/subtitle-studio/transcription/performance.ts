import type { AsmrMetrics, AsmrStage } from '../../../../src/subtitle-studio/transcription/task-contract';
import type { LocalSubtitleCudaProcessMemoryProbe } from './native/backend-attestor';

/** Current files only. Workers, clocks and paths never enter this map or IPC. */
export class TemporaryMediaUsage {
  private readonly files = new Map<AsmrPerformance, number>();
  update(task: AsmrPerformance, bytes: number) {
    if (bytes) this.files.set(task, bytes);
    else this.files.delete(task);
    let total = 0;
    for (const size of this.files.values()) total += size;
    for (const file of this.files.keys()) file.observeConcurrentBytes(total);
  }
}

/** One monotonic timeline per task. Count each interval exactly once, even on
 * cancellation or early return. Round totals only at publication. */
export class AsmrPerformance {
  private readonly start: number;
  private last: number;
  private lastSample = -Infinity;
  private stage: AsmrStage = 'queue';
  private readonly durations: Partial<Record<AsmrStage, number>> = {};
  private readonly requests = { first: 0, retry: 0, confirm: 0 };
  private main = 0;
  private worker = 0;
  private gpu = 0;
  private samples = 0;
  private temporary = 0;
  private concurrent = 0;
  private pcm = 0;
  private result?: Readonly<AsmrMetrics>;
  private overlapStart?: number;
  private overlapMs = 0;
  preparedAhead = false;

  constructor(private readonly storage: TemporaryMediaUsage, private readonly now = () => performance.now()) {
    this.start = this.last = now();
  }

  /** Stop at the earlier of promotion and the end of timing. Time spent
   * waiting with a finished plan is not work overlapping the previous task. */
  startOverlap() { this.overlapStart = this.now(); }
  endOverlap() {
    if (this.overlapStart === undefined) return;
    this.overlapMs = Math.max(0, this.now() - this.overlapStart);
    this.overlapStart = undefined;
  }
  private record() {
    const now = this.now();
    this.durations[this.stage] = (this.durations[this.stage] ?? 0) + Math.max(0, now - this.last);
    this.last = now;
    this.sampleMemory(now);
  }
  sampleMemory(now = this.now()) {
    if (now - this.lastSample >= 500) {
      this.lastSample = now;
      this.main = Math.max(this.main, process.memoryUsage.rss());
    }
  }
  enter(stage: AsmrStage) {
    if (this.result) return;
    this.record();
    this.stage = stage;
    if (stage === 'first' || stage === 'retry' || stage === 'confirm') this.requests[stage]++;
  }
  observeWorker(bytes: number) {
    if (Number.isSafeInteger(bytes) && bytes > 0) this.worker = Math.max(this.worker, bytes);
  }
  observeCuda(bytes: number) {
    if (this.result || !Number.isSafeInteger(bytes) || bytes <= 0) return;
    this.gpu = Math.max(this.gpu, bytes);
    this.samples++;
  }
  observeConcurrentBytes(bytes: number) { this.concurrent = Math.max(this.concurrent, bytes); }
  mediaBytes(bytes: number) {
    this.pcm = bytes;
    this.windowBytes(0);
  }
  windowBytes(bytes: number) {
    if (this.result) return;
    const total = this.pcm + bytes;
    if (!Number.isSafeInteger(total) || total < 0) return;
    this.temporary = Math.max(this.temporary, total);
    this.storage.update(this, total);
  }
  finish(): Readonly<AsmrMetrics> {
    if (this.result) return this.result;
    this.endOverlap();
    this.record();
    this.storage.update(this, 0);
    return this.result = Object.freeze({
      preparedAhead: this.preparedAhead, overlapMs: Math.round(this.overlapMs), elapsedMs: Math.round(this.last - this.start),
      stagesMs: Object.freeze(Object.fromEntries(Object.entries(this.durations).map(([key, ms]) => [key, Math.round(ms)]))),
      requests: Object.freeze({ ...this.requests }), peakMainRssBytes: this.main,
      ...(this.worker ? { peakTimingRssBytes: this.worker } : {}),
      ...(this.samples ? { peakCudaBytes: this.gpu } : {}), cudaSamples: this.samples,
      peakTemporaryBytes: this.temporary, peakConcurrentTemporaryBytes: this.concurrent,
    });
  }
}

/** Reuse the exact server's required CUDA attestation sample. Additional WDDM
 * probes are opt-in for profiling and never run on the critical path. */
export function createCudaObservations(probe: LocalSubtitleCudaProcessMemoryProbe, profile: boolean) {
  let verified: { pid: number; bytes: number } | undefined;
  const verify: LocalSubtitleCudaProcessMemoryProbe = async input => {
    const bytes = await probe(input);
    if (!input.signal.aborted && bytes && bytes > 0) verified = { pid: input.processId, bytes };
    return bytes;
  };
  function watch(pid: number | undefined, signal: AbortSignal, stats: AsmrPerformance) {
    if (!pid || !Number.isSafeInteger(pid) || pid < 1 || signal.aborted || verified?.pid !== pid) return;
    stats.observeCuda(verified.bytes);
    if (!profile) return;
    const stop = new AbortController();
    const combined = AbortSignal.any([signal, stop.signal]);
    let pending: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (pending || combined.aborted) return;
      pending = probe({ processId: pid, signal: combined }).then(bytes => {
        if (!combined.aborted && bytes) stats.observeCuda(bytes);
      }).catch(() => undefined).finally(() => { pending = undefined; });
    }, 10_000);
    timer.unref?.();
    return async () => {
      clearInterval(timer);
      stop.abort();
      await pending;
    };
  }
  return { verify, watch };
}
