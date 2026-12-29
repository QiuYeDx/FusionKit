import { spawn } from 'node:child_process';
import type { MediaTools } from '../media-converter/engine/runtime';
import { RATE } from '../../../src/audio-editor/timeline';

export class IndexProblem extends Error {
  constructor(readonly issue: 'budget' | 'timestamps' | 'codec') { super(issue); }
}

/** Store timestamps in typed chunks. The raw CSV never accumulates beyond one incomplete line. */
export class PacketIndex {
  static readonly chunk = 32768;
  static readonly maxPackets = 4_000_000;
  readonly unsafe = new Set<number>();
  readonly keyDts = new Map<number, number>();
  private readonly chunks: Float64Array[] = [];
  private pending = '';
  private bytes = 0;
  count = 0;
  first = Infinity;
  last = -Infinity;
  tail = 0;
  push(data: Buffer) {
    this.bytes += data.length;
    if (this.bytes > 256 * 1024 ** 2) throw new IndexProblem('budget');
    const lines = (this.pending + data.toString('ascii')).split('\n');
    this.pending = lines.pop()!;
    if (this.pending.length > 65536) throw new IndexProblem('budget');
    for (const line of lines) this.packet(line);
  }
  private packet(line: string) {
    const [pts, dts, delta, flags] = line.trim().split(',', 4);
    // ffprobe may add blank lines and side data after packets. Never silently drop part of a packet.
    if (!flags) {
      if (/^(?:[+-]?\d|N\/A)/.test(line.trim())) throw new IndexProblem('timestamps');
      return;
    }
    if (flags.includes('D')) return;
    if (this.count >= PacketIndex.maxPackets) throw new IndexProblem('budget');
    const frame = Math.round(Number(pts) * RATE);
    if (!pts || !Number.isSafeInteger(frame)) throw new IndexProblem('timestamps');
    if (this.count % PacketIndex.chunk === 0) this.chunks.push(new Float64Array(PacketIndex.chunk));
    this.chunks.at(-1)![this.count++ % PacketIndex.chunk] = frame;
    this.first = Math.min(this.first, frame);
    if (frame > this.last) { this.last = frame; this.tail = Math.round(Number(delta) * RATE); }
    if (flags.includes('K')) {
      if (this.keyDts.size >= 400_000) throw new IndexProblem('budget');
      const decode = Math.round(Number(dts) * RATE);
      if (!dts || frame < this.last || !Number.isSafeInteger(decode) || decode > frame) this.unsafe.add(frame);
      this.keyDts.set(frame, decode);
    }
  }
  finish() {
    if (this.pending) this.packet(this.pending);
    if (!this.count) throw new IndexProblem('timestamps');
    const frames = new Float64Array(this.count);
    // A later packet displayed before the keyframe can depend on the preceding GOP.
    let earliest = Infinity;
    for (let i = this.count - 1; i >= 0; i--) {
      const pts = this.chunks[Math.floor(i / PacketIndex.chunk)][i % PacketIndex.chunk];
      if (this.keyDts.has(pts) && earliest < pts) this.unsafe.add(pts);
      earliest = Math.min(earliest, pts);
      frames[i] = pts - this.first;
    }
    this.chunks.length = 0;
    frames.sort();
    for (let i = 1; i < frames.length; i++) if (frames[i] <= frames[i - 1]) throw new IndexProblem('timestamps');
    return frames;
  }
}

/** Only the bundled, verified probe and its isolated working directory are accepted. */
export async function streamPackets(tools: MediaTools, args: string[], signal: AbortSignal, consume: (data: Buffer) => void) {
  signal.throwIfAborted();
  const child = spawn(tools.ffprobe, args, {
    env: { ...tools.environment } as NodeJS.ProcessEnv, cwd: tools.workingDirectory, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'],
  });
  let problem: unknown;
  const stop = (error: unknown) => { if (!problem) { problem = error; child.kill('SIGKILL'); } };
  const cancel = () => stop(signal.reason);
  const timeout = setTimeout(() => stop(new IndexProblem('budget')), 180000);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const code = await new Promise<number | null>(resolve => {
      child.on('error', error => { problem ??= error; });
      child.stdout.on('error', stop);
      child.stdout.on('data', (chunk: Buffer) => {
        if (problem) return;
        try { consume(chunk); } catch (error) { stop(error); }
      });
      child.once('close', resolve);
    });
    if (problem) throw problem;
    if (code !== 0) throw new IndexProblem('codec');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}
