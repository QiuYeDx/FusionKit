import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { MediaRuntime } from '../../electron/main/media-converter/engine/runtime';
import { MediaProber } from '../../electron/main/media-converter/engine/probe';
import { indexVideo, exportVideos, shownAs, type VideoInput } from '../../electron/main/media-editing/video';
import { editorTiming, audioCoverage } from '../../electron/main/media-editing/timing';
import { render, peaks, exportAudio } from '../../electron/main/audio-editor/render';
import { initialEdit, RATE } from '../../src/audio-editor/timeline';
import { copyIssue, mapCaptions } from '../../src/media-editing/timeline';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, makeMedia, lavfi } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';

describe.runIf(MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1')('video clocks and stream copy preflight', () => {
  it.each(['bframes', 'delayed', 'mp4', 'mkv', 'fractional-mkv', 'fractional-mp4'])('guards %s and checks the resulting frames', async kind => {
    const run = await createTestRun(path.resolve('test-results/media-round3'), 'cuts-');
    const b = kind === 'bframes', late = kind === 'delayed';
    const fps = kind.startsWith('fractional') ? '24000/1001' : kind === 'mkv' ? '30' : '25';
    const file = await makeMedia(run, 'test.' + (kind.endsWith('mkv') ? 'mkv' : 'mp4'), [
      '-f','lavfi','-i','testsrc2=size=320x180:rate=' + fps + ':duration=8',
      ...(late ? ['-itsoffset', '1.5'] : []), ...lavfi.tone({ seconds: late ? 6 : 8 }),
      '-c:v', b ? 'mpeg4' : FIXTURE_H264, '-b:v','500k','-g','50', ...(b ? ['-bf','2'] : []), '-c:a','aac']);
    const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run, 'work') });
    const prober = new MediaProber({ runtime });
    try {
      const probe = await prober.probe(file);
      if (!probe.ok) throw new Error('Probe failed');
      const { info } = probe;
      const signal = new AbortController().signal;
      const ix = await indexVideo(runtime, file, info, signal);
      const audio = info.audio[0].index;
      const project = { ...ix, ...shownAs(ix.video), fps: ix.video.fps!, audioTracks: [{ copy: true, index: audio, coverage: audioCoverage(info.audio[0], ix.first) }] };
      const parts = late ? [{ start: 0, end: 4 * RATE }] : [{ start: ix.keys[1], end: ix.keys[2] }];
      const problem = copyIssue(project, [{ parts }], audio);
      expect(problem).toBe(b ? 'frames' : late ? 'audio' : null);
      if (late) {
        expect(copyIssue(project, [{ parts }], null)).toBeNull();
        expect(copyIssue(project, [{ parts: [{ start: 2 * RATE, end: 4 * RATE }] }], audio)).toBeNull();
        expect(copyIssue(project, [{ parts: [{ start: 6 * RATE, end: 8 * RATE }] }], audio)).toBe('audio');
      }
      const source = { ...ix, runtime, signal, info, path: file, project } as unknown as VideoInput;
      const [out] = await exportVideos(source, prober, [{ mode: problem ? 'exact' : 'copy', audio, parts, quality: 'standard' }],
        run, async () => {}, { files: [], running: true, elapsed: 0, progress: 0, total: 1 });
      expect((await readFile(out)).length).toBeGreaterThan(1024);
    } finally { prober.dispose(); }
  }, 30000);

  it.each(['late', 'early', 'short', 'long-delay'])('aligns %s and a second full audio track to video zero', async kind => {
    const run = await createTestRun(path.resolve('test-results/media-round3'), 'tracks-');
    const early = kind === 'early', late = kind === 'late', long = kind === 'long-delay';
    const seconds = long ? 38 : 8;
    const file = await makeMedia(run, 'dual.mp4', [
      ...(early ? ['-itsoffset', '1'] : []), ...lavfi.video({ seconds }),
      ...(late || long ? ['-itsoffset', long ? '31.5' : '1.5'] : []), ...lavfi.tone({ seconds: kind === 'short' ? 2 : 6 }),
      ...lavfi.tone({ seconds: seconds + 1, frequency: 880 }), '-map','0:v','-map','1:a','-map','2:a',
      '-c:v',FIXTURE_H264,'-b:v','400k','-c:a','aac']);
    const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run, 'work') });
    const prober = new MediaProber({ runtime });
    try {
      const result = await prober.probe(file);
      if (!result.ok) throw new Error('Probe failed');
      const { info } = result;
      const track = (i: number) => ({ ...editorTiming(info, info.audio[i]), index: info.audio[i].index, codec:'aac', channels:1, label:'', sampleRate: RATE });
      const input = { path: file, track: track(0), runtime, cache: {}, signal: new AbortController().signal, demuxer:info.container.demuxer };
      const frames = seconds * RATE;
      expect(input.track.frames).toBe(frames);
      if (early) expect(input.track.clock?.start).toBe(-RATE);
      const edit = initialEdit(frames);
      const start = long ? 30 * RATE : 0;
      const pcm = await render(input, edit, { start, end: frames });
      const data = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
      const first = data.findIndex(x => Math.abs(x) > 100);
      const last = data.findLastIndex(x => Math.abs(x) > 100);
      console.log(kind, input.track.clock, { first, last });
      expect(Math.abs(first - (late || long ? 72000 : 0))).toBeLessThan(96);
      expect(Math.abs(last - RATE * (early ? 5 : kind === 'short' ? 2 : late || long ? 7.5 : 6))).toBeLessThan(128);
      const { peaks: bars } = await peaks(input, long ? 1 : 0);
      expect(Math.abs(bars.findIndex(v => v > 0.01) - Math.floor(first / 480))).toBeLessThanOrEqual(1);
      expect(bars.at(-1)).toBe(0);
      const second = await render({ ...input, track: track(1) }, edit, { start, end: frames });
      expect(second.subarray(-9600).some(value => value !== 0)).toBe(true);
      const [out] = await exportAudio(input, edit, [{ start: 0, end: frames }], { format: 'wav', bitrate: 192 }, run, prober, async () => {}, () => {});
      const wav = await readFile(out);
      expect(wav.length).toBe(44 + frames * 2);
      expect(wav.subarray(44 + start * 2).equals(pcm)).toBe(true);
      if (long) expect(wav.subarray(44, 44 + start * 2).every(value => !value)).toBe(true);
      const cue = { start: start + first, end: start + first + RATE, text: 'hello' };
      expect(mapCaptions([cue], edit.parts)[0].output?.start).toBe(cue.start);
    } finally { prober.dispose(); }
  }, 30000);
});
