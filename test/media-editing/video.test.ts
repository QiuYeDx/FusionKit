import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { MediaRuntime } from '../../electron/main/media-converter/engine/runtime';
import { MediaProber } from '../../electron/main/media-converter/engine/probe';
import { indexVideo, exportVideos, previewVideo, type VideoInput } from '../../electron/main/media-editing/video';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, BUNDLED_FFMPEG, makeMedia, lavfi } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';

describe.runIf(MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1')('timestamp-verified exports', () => {
  it('verifies VFR frame presentation times and supports cancellation before publication', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'engine-');
    const file = await makeMedia(run, 'input.mp4', [...lavfi.video({ seconds: 12, rate: 30, size: '640x360' }),
      '-vf', "select='if(lt(t,5),not(mod(n,3)),1)'", '-fps_mode','vfr','-c:v',FIXTURE_H264,'-b:v','1M','-g','90']);
    const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run,'work') });
    const prober = new MediaProber({ runtime });
    const result = await prober.probe(file);
    if (!result.ok) throw new Error('Probe failed');
    const { info } = result;
    const stop = new AbortController();
    const data = await indexVideo(runtime, file, info, stop.signal);
    const source: VideoInput = { ...data, runtime, info, path: file, signal: stop.signal, project: { ...data, fps: data.video.fps! } as unknown as VideoInput['project'] };
    const render = { audio: null, parts: [{start:0,end:96000},{start:342400,end:576000}], mode: 'exact' as const, quality: 'standard' as const };
    const state = { files: [], running: true, elapsed: 0, progress: 0, total: 1 };
    const dir = path.dirname(file);
    const preview = await previewVideo(source, render, run);
    expect(preview.length).toBeGreaterThan(200);
    const [out] = await exportVideos(source, prober, [render], dir, async () => {}, state);
    const outputInfo = await prober.probe(out);
    if (!outputInfo.ok) throw new Error('Bad export');
    const actual = await indexVideo(runtime, out, outputInfo.info, stop.signal);
    expect(actual.frames.length).toBe(167);
    expect(actual.frames[20]).toBe(96000);
    const previewPath = path.join(run, 'preview.mp4');
    await writeFile(previewPath, preview);
    const decode = (path: string, indices: number[]) => execFileSync(BUNDLED_FFMPEG, ['-v','error','-i',path,
      '-vf', 'select=' + indices.map(i => 'eq(n\\,' + i + ')').join('+') + ',scale=160:90,format=gray',
      '-fps_mode','passthrough','-f','rawvideo','pipe:1'], { windowsHide: true });
    // Compare decoded imagery at both edges and on both sides of the join, not only container duration.
    const expected = decode(file, [0, 19, 114, 259]);
    expect(expected.length).toBe(4 * 160 * 90);
    for (const copy of [previewPath, out]) {
      const decoded = decode(copy, [0, 19, 20, 165]);
      expect(decoded.length).toBe(expected.length);
      for (let i = 0; i < 4; i++) {
        let error = 0;
        for (let p = i * 14400; p < (i + 1) * 14400; p++) error += Math.abs(expected[p] - decoded[p]);
        expect(error / 14400).toBeLessThan(5);
      }
    }
    const original = await readFile(out);
    stop.abort();
    await expect(exportVideos(source, prober, [render], dir, async () => {}, state)).rejects.toThrow();
    expect((await readFile(out)).equals(original)).toBe(true);
    expect(await readdir(dir)).toHaveLength(2);
    prober.dispose();
  }, 60000);
});
