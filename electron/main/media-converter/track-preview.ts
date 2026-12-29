import type { MediaToolRunner } from './engine/runtime';
import type { MediaQueue } from './queue/queue';
import type { Media } from '../media-editing/stream';
import { wavHeader } from '../audio-recorder/wav';

const PCM = { sampleRate: 24000, channels: 1 };
const LIMIT = PCM.sampleRate * 2 * 6;

/** One preview at a time. The renderer can name a stream on its own item, never a file. */
export class TrackPreview {
  private active?: AbortController;
  constructor(private runtime: MediaToolRunner, private queue: Pick<MediaQueue, 'previewInput'>, private blocked: () => boolean) {}
  stop() { this.active?.abort(); }
  async read(id: string, rest: string[]): Promise<Media> {
    if (this.blocked() || rest.length !== 2 || !rest.every(n => /^\d{1,10}$/.test(n))) throw new Error('Invalid preview');
    const [track, ms] = rest.map(Number);
    this.stop();
    const stop = this.active = new AbortController();
    try {
      const source = await this.queue.previewInput(id);
      if (!source || !source.media.audio.some(a => a.index === track) || ms > (source.media.durationUs ?? 0) / 1000 || this.blocked())
        throw new Error('Invalid preview source');
      stop.signal.throwIfAborted();
      const output = await this.runtime.run('ffmpeg', [
        '-v', 'error', '-nostdin', ...ms ? ['-ss', (ms / 1000).toFixed(3)] : [],
        '-f', source.media.container.demuxer, '-protocol_whitelist', 'file', '-i', 'file:' + source.file,
        '-map', '0:' + track, '-t', '6', '-vn', '-sn', '-dn', '-ac', '1', '-ar', String(PCM.sampleRate),
        '-f', 's16le', 'pipe:1',
      ], { timeoutMs: 15000, stdoutMaxBytes: LIMIT + 4096, stderrMaxBytes: 8192, signal: stop.signal });
      const latest = await this.queue.previewInput(id);
      if (stop.signal.aborted || this.blocked() || !latest || latest.file !== source.file || latest.generation !== source.generation ||
        output.status !== 'closed' || output.exitCode || output.timedOut || output.outputExceeded || output.aborted || !output.stdout.length)
        throw new Error('Preview unavailable');
      const pcm = output.stdout.subarray(0, LIMIT);
      const wav = Buffer.concat([wavHeader(PCM, pcm.length), pcm]);
      return { size: wav.length, async *read(start, end) { yield wav.subarray(start, end + 1); } };
    } finally { if (this.active === stop) this.active = undefined; }
  }
}
