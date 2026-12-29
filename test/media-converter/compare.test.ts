import { describe, expect, it, vi } from 'vitest';
import { FrameComparison, matrixOf } from '../../electron/main/media-converter/compare';

const done = (stdout: Buffer) => ({ status: 'closed' as const, exitCode: 0, stdout, stderr: '', outputExceeded: false, timedOut: false, aborted: false });
const files = { source: '/a/in.mov', output: '/a/out.mp4', stream: 2, fps: 25, matrix: 'bt709' };

describe('frames of a conversion to compare', () => {
  it('reads both sides at the same half frame, once, in the same colours', async () => {
    const run = vi.fn(async (_tool: string, args: readonly string[]) => done(Buffer.from(args.join(' '))));
    const comparison = new FrameComparison({ runtime: { run } as never, find: async () => files });
    const text = async (side: string, at: string) => { const media = await comparison.read('item', ['0', side, at]); if (typeof media === 'string') throw new Error(); const parts = []; for await (const part of media.read(0, media.size - 1)) parts.push(part); return Buffer.concat(parts).toString(); };
    const source = await text('source', '1010'), output = await text('output', '1010');
    expect(source).toContain('-ss 0.980000');
    expect(source).toContain('file:/a/in.mov -map 0:2 ');
    expect(output).toContain('-ss 0.980000');
    expect(output).toContain('file:/a/out.mp4 -map 0:V:0 ');
    for (const args of [source, output]) {
      expect(args).toContain('in_color_matrix=bt709');
      expect(args).toContain('format=rgb24,setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=gbr');
    }
    await text('source', '1010');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each([[['0', 'other', '1']], [['x', 'source', '1']], [['0', 'source', '-1']], [['0', 'source', '1.5']]])('refuses %j', async rest => {
    const run = vi.fn();
    const comparison = new FrameComparison({ runtime: { run } as never, find: async () => files });
    await expect(comparison.read('item', rest)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });

  it('tries again after a failure, and has nothing for files that changed', async () => {
    const run = vi.fn().mockResolvedValueOnce(done(Buffer.alloc(0))).mockResolvedValue(done(Buffer.from('png')));
    let found: typeof files | null = files;
    const comparison = new FrameComparison({ runtime: { run } as never, find: async () => found });
    await expect(comparison.read('item', ['0', 'source', '0'])).rejects.toThrow();
    expect(await comparison.read('item', ['0', 'source', '0'])).toMatchObject({ size: 3 });
    found = null;
    await expect(comparison.read('item', ['0', 'source', '0'])).rejects.toThrow();
  });

  it.each([['bt709', 640, 360, 'bt709'], [null, 1920, 1080, 'bt709'], [null, 720, 1280, 'bt709'], [null, 720, 576, 'smpte170m'], ['bt470bg', 1920, 1080, 'bt470'], ['bt2020nc', 3840, 2160, 'bt2020']])('takes %s at %i × %i as %s', (colorSpace, width, height, matrix) => {
    expect(matrixOf({ colorSpace, width, height })).toBe(matrix);
  });
});
