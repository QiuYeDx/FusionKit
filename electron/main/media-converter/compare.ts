import type { Media } from '../media-editing/stream';
import type { MediaToolRunner } from './engine/runtime';

/**
 * Single frames of a finished conversion and of its source, for the page to lay over each other. Both
 * come from ffmpeg without loss: a player would show each file through a decoder and colours of its own.
 */
export interface ComparedFiles { source: string; output: string; stream: number; fps: number | null; matrix: string }
const MATRICES: Record<string, string> = { bt709: 'bt709', smpte170m: 'smpte170m', bt470bg: 'bt470', smpte240m: 'smpte240m', fcc: 'fcc', bt2020nc: 'bt2020', bt2020c: 'bt2020' };
/**
 * How the colours of a video are coded: as it says, else as players assume by its size. Both files are read
 * the same way: a source without the mark beside a result with one would look like a shift the conversion never made.
 */
export const matrixOf = ({ colorSpace, width, height }: { colorSpace: string | null; width: number; height: number }) =>
  MATRICES[colorSpace ?? ''] ?? (Math.min(width, height) >= 720 || Math.max(width, height) >= 1280 ? 'bt709' : 'smpte170m');
/** Wide enough for a 4K screen's window, small enough to send. */
const WIDEST = 2560;
const KEPT = 12;

export class FrameComparison {
  private frames = new Map<string, Promise<Buffer>>();
  constructor(private options: { runtime: MediaToolRunner; find: (itemId: string, output: number) => Promise<ComparedFiles | null>; signal?: AbortSignal }) {}

  /** `/<item>/<output>/<source|output>/<milliseconds>` */
  async read(itemId: string, [output, side, at]: string[]): Promise<Media> {
    if (!/^\d{1,5}$/.test(output) || !/^\d{1,12}$/.test(at) || (side !== 'source' && side !== 'output')) throw new Error('Unknown frame');
    const files = await this.options.find(itemId, Number(output));
    if (!files) throw new Error('Nothing to compare');
    const bytes = await this.frame(files, side, Number(at));
    return { size: bytes.length, async *read(start, end) { yield bytes.subarray(start, end + 1); } };
  }

  private frame(files: ComparedFiles, side: 'source' | 'output', at: number) {
    const key = [files[side], side, at].join('\n');
    const known = this.frames.get(key) ?? this.make(files, side, at);
    this.frames.delete(key);
    this.frames.set(key, known);
    known.catch(() => this.frames.delete(key));
    if (this.frames.size > KEPT) this.frames.delete(this.frames.keys().next().value!);
    return known;
  }
  private async make({ source, output, stream, fps, matrix }: ComparedFiles, side: 'source' | 'output', at: number) {
    // Half a frame after the start of one: containers round times differently, and both must land on the same picture.
    const rate = fps && fps > 0 ? Math.min(fps, 240) : 30;
    const seconds = Math.max(0, Math.floor(at / 1000 * rate) - 0.5) / rate;
    // These are SDR display copies. Even if the RGB bytes match, the PNG encoder would otherwise
    // pass through a colour profile on only the tagged side (e.g. SMPTE 170M after NVENC).
    // Give both images the same browser interpretation after the shared matrix conversion.
    const display = 'format=rgb24,setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=gbr';
    const result = await this.options.runtime.run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-ss', seconds.toFixed(6), '-protocol_whitelist', 'file',
      '-i', 'file:' + (side === 'source' ? source : output), '-map', side === 'source' ? '0:' + stream : '0:V:0', '-an', '-sn', '-dn', '-frames:v', '1',
      '-vf', `scale=w='trunc(min(${WIDEST},iw*max(sar,1))/2)*2':h=-2:in_color_matrix=${matrix}:flags=lanczos,setsar=1,${display}`, '-c:v', 'png', '-compression_level', '1', '-f', 'image2pipe', 'pipe:1'],
    { signal: this.options.signal, timeoutMs: 30_000, stdoutMaxBytes: 64 * 1024 * 1024, stderrMaxBytes: 64 * 1024 });
    if (this.options.signal?.aborted || result.status !== 'closed' || result.exitCode !== 0 || result.outputExceeded || result.timedOut || !result.stdout.length) throw new Error('No frame there');
    return result.stdout;
  }
}
