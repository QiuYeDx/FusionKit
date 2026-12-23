import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { MediaRuntime } from '../../electron/main/media-converter/engine/runtime';
import { MediaProber } from '../../electron/main/media-converter/engine/probe';
import { indexVideo, exportVideos, previewVideo, shownAs, snapshot, soundInput, type VideoInput } from '../../electron/main/media-editing/video';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, BUNDLED_FFMPEG, BUNDLED_FFPROBE, makeMedia, lavfi } from '../media-converter/helpers/media-ui';
import { initialEdit, RATE } from '../../src/audio-editor/timeline';
import { Loudness } from '../../electron/main/audio-editor/leveling';
import { PLAIN, type Look } from '../../src/media-editing/look';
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
    const source: VideoInput = { ...data, runtime, info, path: file, signal: stop.signal, project: { ...data, ...shownAs(data.video), fps: data.video.fps! } as unknown as VideoInput['project'] };
    const render = { audio: null, parts: [{start:0,end:96000},{start:342400,end:576000}], mode: 'exact' as const, quality: 'standard' as const };
    const state = { files: [], running: true, elapsed: 0, progress: 0, total: 1 };
    const dir = path.dirname(file);
    const previewPath = path.join(run, 'preview.mp4');
    await previewVideo(source, render, previewPath);
    const [out] = await exportVideos(source, prober, [render], dir, async () => {}, state);
    const outputInfo = await prober.probe(out);
    if (!outputInfo.ok) throw new Error('Bad export');
    const actual = await indexVideo(runtime, out, outputInfo.info, stop.signal);
    expect(actual.frames.length).toBe(167);
    expect(actual.frames[20]).toBe(96000);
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

  it('crops, turns, mirrors, resizes, speeds up and names what it saves, and the picture lands where the editor shows it', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'look-');
    // Four coloured quarters: red, green / blue, white; a phone would add the turn.
    const quarters = ['-f', 'lavfi', '-i', 'color=black:s=640x360:r=60:d=6,geq=r=255*(lt(X\\,320)*lt(Y\\,180)+gte(X\\,320)*gte(Y\\,180)):g=255*gte(X\\,320):b=255*gte(Y\\,180),format=yuv420p'];
    const plain = await makeMedia(run, 'plain.mp4', [...quarters, ...lavfi.tone({ seconds: 6, frequency: 440 }), '-map', '0:v', '-map', '1:a', '-c:v', FIXTURE_H264, '-b:v', '2M', '-g', '60', '-c:a', 'aac']);
    const phone = path.join(path.dirname(plain), 'phone.mp4');
    execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-display_rotation', '-90', '-i', plain, '-c', 'copy', phone], { windowsHide: true });
    const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run, 'work') });
    const prober = new MediaProber({ runtime });
    const open = async (file: string) => {
      const result = await prober.probe(file);
      if (!result.ok) throw new Error('Probe failed');
      const data = await indexVideo(runtime, file, result.info, new AbortController().signal);
      return { ...data, runtime, info: result.info, path: file, signal: new AbortController().signal,
        project: { ...data, ...shownAs(data.video), fps: data.video.fps! } as unknown as VideoInput['project'] } satisfies VideoInput;
    };
    /** The colours in the middle of the four quarters of one frame: top left, top right, bottom left, bottom right. */
    const corners = (file: string) => {
      const rgb = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=4:4:flags=area,format=rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
      return [[0, 0], [3, 0], [0, 3], [3, 3]].map(([x, y]) => {
        const [r, g, b] = [0, 1, 2].map(c => rgb[(y * 4 + x) * 3 + c] > 128);
        return r && g && b ? 'white' : r ? 'red' : g ? 'green' : b ? 'blue' : 'black';
      }).join(' ');
    };
    try {
      const flat = await open(plain), upright = await open(phone);
      expect([flat.project.width, flat.project.height, upright.project.width, upright.project.height]).toEqual([640, 360, 360, 640]);
      const save = async (source: VideoInput, look: Partial<Look>, more: object = {}) => {
        const state = { files: [], running: true, elapsed: 0, progress: 0, total: 1 };
        const render = { audio: 1, parts: [{ start: 0, end: 96000 }, { start: 144000, end: 288000 }], mode: 'exact' as const, quality: 'standard' as const, look: { ...PLAIN, ...look }, ...more };
        const [file] = await exportVideos(source, prober, [render], path.dirname(plain), async () => {}, state);
        const { info } = await prober.probe(file) as Extract<Awaited<ReturnType<MediaProber['probe']>>, { ok: true }>;
        return { file, info, size: info.video[0].width + 'x' + info.video[0].height, seconds: info.video[0].durationUs! / 1e6 };
      };
      expect(corners(plain)).toBe('red green blue white');
      const quarter = await save(flat, { rotate: 90 });
      expect([quarter.size, corners(quarter.file)]).toEqual(['360x640', 'blue red white green']);
      const mirrored = await save(flat, { rotate: 270, flip: true });
      expect(corners(mirrored.file)).toBe('white green blue red');
      expect(corners((await save(flat, { rotate: 180 })).file)).toBe('white blue green red');
      // The phone's own turn comes first; the crop is in the picture as it is seen.
      expect(corners(phone)).toBe('blue red white green');
      const crop = await save(upright, { crop: { x: 0, y: 0, width: 360, height: 320 } });
      expect([crop.size, corners(crop.file)]).toEqual(['360x320', 'blue red blue red']);
      const small = await save(flat, { crop: { x: 320, y: 0, width: 320, height: 360 }, speed: 200, volume: 200 }, { size: 240 as never });
      expect([small.size, corners(small.file)]).toEqual(['240x270', 'green green white white']);
      expect(small.seconds).toBeCloseTo(2.5, 1);
      // 60 frames a second at double speed keep every other frame.
      expect((await indexVideo(runtime, small.file, small.info, flat.signal)).frames.length - 1).toBe(150);
      const slow = await save(flat, { speed: 50 });
      expect(slow.seconds).toBeCloseTo(10, 1);
      expect(Math.abs(slow.info.audio[0].durationUs! / 1e6 - 10)).toBeLessThan(0.1);
      const pcm = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', slow.file, '-ss', '1', '-t', '2', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'], { windowsHide: true });
      let crossings = 0;
      for (let i = 2; i < pcm.length; i += 2) if (pcm.readInt16LE(i - 2) <= 0 && pcm.readInt16LE(i) > 0) crossings++;
      // Slower, not lower.
      expect(Math.abs(crossings / 2 - 440)).toBeLessThan(8);
      const still = await snapshot(upright, 48000, { ...PLAIN, crop: { x: 0, y: 320, width: 360, height: 320 }, flip: true }, path.dirname(plain));
      expect(path.basename(still)).toBe('phone-截图-00.01.000.png');
      expect(corners(still)).toBe('green white green white');
      const state = { files: [], running: true, elapsed: 0, progress: 0, total: 2 };
      const pieces = await exportVideos(flat, prober, [0, 1].map(i => ({ audio: null, parts: [{ start: i * 48000, end: (i + 1) * 48000 }], mode: 'exact', quality: 'standard', name: i ? '片尾' : '' } as const)), run, async () => {}, state);
      expect(pieces.map(file => path.basename(file))).toEqual(['plain-裁剪-01.mp4', 'plain-裁剪-02 片尾.mp4']);
    } finally { prober.dispose(); }
  }, 60000);

  it('keeps picture and sound together through 150 cuts, with one decoder for clips that are close', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'many-');
    // Every second a white flash and a tone of the same 0.2 s.
    const file = await makeMedia(run, 'beat.mp4', ['-f', 'lavfi', '-i', 'color=black:s=160x90:r=25:d=170,geq=lum=16+219*lt(mod(T\\,1)\\,0.2):cb=128:cr=128', '-f', 'lavfi', '-i',
      'aevalsrc=0.5*sin(2*PI*1000*t)*lt(mod(t\\,1)\\,0.2):s=48000:d=170', '-c:v', FIXTURE_H264, '-b:v', '300k', '-g', '50', '-c:a', 'aac']);
    const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run, 'work') });
    const prober = new MediaProber({ runtime });
    try {
      const result = await prober.probe(file);
      if (!result.ok) throw new Error('Probe failed');
      const data = await indexVideo(runtime, file, result.info, new AbortController().signal);
      const source = { ...data, runtime, info: result.info, path: file, signal: new AbortController().signal, project: { ...data, ...shownAs(data.video), fps: 25 } } as unknown as VideoInput;
      // 0.2 s before each beat to 0.52 s after it; beats 81-95 are gone altogether, which takes a second decoder.
      const parts = Array.from({ length: 165 }, (_, i) => i + 1).filter(beat => beat <= 80 || beat > 95).map(beat => ({ start: beat * 48000 - 9600, end: beat * 48000 + 24960 }));
      expect(parts).toHaveLength(150);
      const reports: number[] = [];
      const state = { files: [], running: true, elapsed: 0, total: 1, get progress() { return reports.at(-1) ?? 0; }, set progress(value: number) { reports.push(value); } };
      const [out] = await exportVideos(source, prober, [{ parts, glue: parts.slice(1).map(p => p.start), audio: result.info.audio[0].index, mode: 'exact', quality: 'standard' }], run, async () => {}, state);
      const light = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', out, '-vf', 'scale=1:1:flags=area,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
      const pcm = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', out, '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'], { windowsHide: true, maxBuffer: 64e6 });
      expect(light.length).toBe(150 * 18);
      for (const beat of [0, 1, 40, 79, 80, 81, 120, 149]) {
        const from = beat * 18;
        const flash = from + light.subarray(from, from + 18).findIndex(value => value > 128);
        expect(flash - from).toBe(5);
        let at = from * 1920;
        while (Math.abs(pcm.readInt16LE(at * 2)) < 3000) at++;
        // Within half a frame, at the last cut as at the first.
        expect(Math.abs(at / 48000 - flash / 25)).toBeLessThan(0.02);
      }
      expect(reports.every((value, i) => !i || value >= reports[i - 1])).toBe(true);
      reports.length = 0;
      expect(await readdir(run)).not.toContainEqual(expect.stringMatching(/partial|fusionkit-cut/));
      // Far more in one decoder than ffmpeg adds up at one level, and than a command line holds.
      const dense = Array.from({ length: 700 }, (_, i) => ({ start: i * 5760, end: i * 5760 + 3840 }));
      const [many] = await exportVideos(source, prober, [{ parts: dense, audio: result.info.audio[0].index, mode: 'exact', quality: 'standard' }], run, async () => {}, state);
      const info = await prober.probe(many);
      expect(info.ok && info.info.video[0].durationUs! / 1e6).toBeCloseTo(700 * 0.08, 2);
      await previewVideo(source, { parts: parts.slice(74, 86), audio: result.info.audio[0].index, mode: 'exact', quality: 'standard' }, path.join(run, 'preview.mp4'));
      const shown = await prober.probe(path.join(run, 'preview.mp4'));
      expect(shown.ok && shown.info.video[0].durationUs! / 1e6).toBeCloseTo(12 * 0.72, 1);
    } finally { prober.dispose(); }
  }, 60000);

  it('treats a later piece exactly as the whole would sound there', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'treated-');
    const file = await makeMedia(run, 'talk.mp4', [...lavfi.video({ seconds: 12 }), '-f', 'lavfi', '-i', 'aevalsrc=(0.05+0.03*t)*sin(2*PI*300*t):s=48000:d=12', '-c:v', FIXTURE_H264, '-b:v', '500k', '-c:a', 'aac']);
    const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run, 'work') });
    const prober = new MediaProber({ runtime });
    try {
      const result = await prober.probe(file);
      if (!result.ok) throw new Error('Probe failed');
      const { signal } = new AbortController();
      const data = await indexVideo(runtime, file, result.info, signal);
      const source: VideoInput = { ...data, runtime, info: result.info, path: file, signal, project: { ...data, ...shownAs(data.video), fps: 25 } as unknown as VideoInput['project'] };
      const audio = result.info.audio[0].index;
      const edit = { ...initialEdit(12 * RATE), parts: [{ start: 0, end: 3 * RATE }, { start: 5 * RATE, end: 12 * RATE }], leveling: { target: -16, even: 100 } };
      const { curve } = await new Loudness().prepare(soundInput(source, audio, 2), edit);
      const render = { audio, mode: 'exact' as const, quality: 'standard' as const };
      const state = { files: [], running: true, elapsed: 0, progress: 0, total: 1 };
      const [whole, later] = await exportVideos(source, prober, [{ ...render, parts: edit.parts, whole: { edit, start: 0, curve } },
        { ...render, parts: [{ start: 7 * RATE, end: 11 * RATE }], whole: { edit, start: 5 * RATE, curve } }], path.dirname(file), async () => {}, state);
      const level = (name: string, from: number) => {
        const pcm = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', name, '-map', '0:a', '-af', `atrim=${from}:${from + 0.5}`, '-ac', '1', '-f', 's16le', 'pipe:1'], { windowsHide: true });
        let sum = 0;
        for (let i = 0; i + 1 < pcm.length; i += 2) sum += pcm.readInt16LE(i) ** 2;
        return 10 * Math.log10(sum / pcm.length);
      };
      for (const at of [0.5, 1.5, 3]) expect(Math.abs(level(later, at) - level(whole, 5 + at))).toBeLessThan(0.2);
      // Evened out: the source rises by some 6 dB over these four seconds.
      expect(Math.abs(level(later, 3) - level(later, 0.5))).toBeLessThan(2);
    } finally { prober.dispose(); }
  }, 40000);

  it('makes a looping GIF of joined clips in the asked size and rate', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'gif-');
    const file = await makeMedia(run, 'demo.mp4', [...lavfi.video({ seconds: 8, size: '640x360' }), '-c:v', FIXTURE_H264, '-b:v', '1M', '-g', '50']);
    const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run, 'work') });
    const prober = new MediaProber({ runtime });
    try {
      const result = await prober.probe(file);
      if (!result.ok) throw new Error('Probe failed');
      const { signal } = new AbortController();
      const data = await indexVideo(runtime, file, result.info, signal);
      const source: VideoInput = { ...data, runtime, info: result.info, path: file, signal, project: { ...data, ...shownAs(data.video), fps: 25 } as unknown as VideoInput['project'] };
      const state = { files: [], running: true, elapsed: 0, progress: 0, total: 2 };
      const base = { audio: null, mode: 'exact' as const, quality: 'standard' as const };
      const files = await exportVideos(source, prober, [
        { ...base, parts: [{ start: 0, end: RATE }, { start: 4 * RATE, end: 7 * RATE }], look: { ...PLAIN, rotate: 90, speed: 200 }, gif: { width: 320, fps: 10 } },
        { ...base, parts: [{ start: 2 * RATE, end: 3 * RATE }], gif: { width: 480, fps: 20 }, name: '第二段' }], path.dirname(file), async () => {}, state);
      expect(files.map(name => path.basename(name))).toEqual(['demo-裁剪-01.gif', 'demo-裁剪-02 第二段.gif']);
      const seen = files.map(name => { const { streams: [stream], format } = JSON.parse(execFileSync(BUNDLED_FFPROBE, ['-v', 'error', '-count_frames', '-show_entries', 'stream=width,height,nb_read_frames:format=duration', '-of', 'json', name], { windowsHide: true, encoding: 'utf8' })); return [stream.width, stream.height, Number(stream.nb_read_frames), Number(Number(format.duration).toFixed(1))]; });
      expect(seen).toEqual([[320, 568, 20, 2], [480, 270, 20, 1]]);
      // It repeats for ever, and nothing else stays in the folder.
      expect((await readFile(files[0])).includes('NETSCAPE2.0')).toBe(true);
      expect((await readdir(path.dirname(file))).sort()).toEqual(['demo-裁剪-01.gif', 'demo-裁剪-02 第二段.gif', 'demo.mp4']);
      expect(state.progress).toBeGreaterThan(90);
    } finally { prober.dispose(); }
  }, 40000);

  it('fades picture and sound on the timeline of the whole, also in a piece that begins inside the fade', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'fade-');
    const file = await makeMedia(run, 'white.mp4', ['-f', 'lavfi', '-i', 'color=white:s=320x180:r=25:d=10', ...lavfi.tone({ seconds: 10 }), '-c:v', FIXTURE_H264, '-b:v', '500k', '-g', '25', '-c:a', 'aac']);
    const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run, 'work') });
    const prober = new MediaProber({ runtime });
    try {
      const result = await prober.probe(file);
      if (!result.ok) throw new Error('Probe failed');
      const { signal } = new AbortController();
      const data = await indexVideo(runtime, file, result.info, signal);
      const source: VideoInput = { ...data, runtime, info: result.info, path: file, signal, project: { ...data, ...shownAs(data.video), fps: 25 } as unknown as VideoInput['project'] };
      // Eight seconds: two in, two out, with a cut in the middle.
      const edit = { ...initialEdit(10 * RATE), parts: [{ start: 0, end: 4 * RATE }, { start: 6 * RATE, end: 10 * RATE }], fadeIn: 2 * RATE, fadeOut: 2 * RATE };
      const base = { audio: result.info.audio[0].index, mode: 'exact' as const, quality: 'standard' as const };
      const state = { files: [], running: true, elapsed: 0, progress: 0, total: 3 };
      const [whole, middle, end] = await exportVideos(source, prober, [
        { ...base, parts: edit.parts, whole: { edit, start: 0 } },
        { ...base, parts: [{ start: RATE, end: 3 * RATE }], whole: { edit, start: RATE } },
        { ...base, parts: [{ start: 7 * RATE, end: 10 * RATE }], whole: { edit, start: 5 * RATE } }], path.dirname(file), async () => {}, state);
      const light = (name: string, at: number) => execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', name, '-vf', `select=gte(t\\,${at}),scale=1:1,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true })[0] / 255;
      const loud = (name: string, at: number) => {
        const pcm = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', name, '-af', `atrim=${at}:${at + 0.1}`, '-ac', '1', '-f', 's16le', 'pipe:1'], { windowsHide: true });
        let sum = 0;
        for (let i = 0; i + 1 < pcm.length; i += 2) sum += pcm.readInt16LE(i) ** 2;
        return Math.sqrt(sum / (pcm.length / 2));
      };
      const full = loud(whole, 4);
      for (const [name, at, share] of [[whole, 0, 0], [whole, 1, 0.5], [whole, 3, 1], [whole, 5, 1], [whole, 7, 0.5], [middle, 0, 0.5], [middle, 1.5, 1], [end, 0.5, 1], [end, 2, 0.5]] as const) {
        expect(Math.abs(light(name, at) - share), `${path.basename(name)} ${at}`).toBeLessThan(0.06);
        expect(Math.abs(loud(name, at) / full - share), `${path.basename(name)} ${at} sound`).toBeLessThan(0.08);
      }
    } finally { prober.dispose(); }
  }, 40000);

  it('changes the speed of parts with picture and sound still together', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'pace-');
    // White with a tone from second 2 to 3 and from 6 to 7, dark and silent otherwise.
    const on = 'between(mod(t\\,4)\\,2\\,2.999)';
    const file = await makeMedia(run, 'flash.mp4', ['-f', 'lavfi', '-i', 'color=white:s=320x180:r=25:d=10', '-f', 'lavfi', '-i', `aevalsrc=0.4*sin(2*PI*500*t)*${on}:s=48000:d=10`,
      '-vf', `lutyuv=y=16,drawbox=c=white:t=fill:enable='between(mod(t\\,4)\\,2\\,2.999)'`, '-c:v', FIXTURE_H264, '-b:v', '500k', '-g', '25', '-c:a', 'pcm_s16le', '-f', 'mov']);
    const runtime = new MediaRuntime({ environment: { mode: 'development', appRoot: process.cwd() }, workingDirectory: path.join(run, 'work') });
    const prober = new MediaProber({ runtime });
    try {
      const result = await prober.probe(file);
      if (!result.ok) throw new Error('Probe failed');
      const { signal } = new AbortController();
      const data = await indexVideo(runtime, file, result.info, signal);
      const source: VideoInput = { ...data, runtime, info: result.info, path: file, signal, project: { ...data, ...shownAs(data.video), fps: 25 } as unknown as VideoInput['project'] };
      const base = { audio: result.info.audio[0].index, mode: 'exact' as const, quality: 'standard' as const, parts: [{ start: 0, end: 10 * RATE }] };
      const state = { files: [], running: true, elapsed: 0, progress: 0, total: 2 };
      const many = Array.from({ length: 64 }, (_, i) => ({ start: i * 7200, end: i * 7200 + 3840, speed: i % 2 ? 200 : 50 }));
      const [mixed, busy] = await exportVideos(source, prober, [
        { ...base, look: { ...PLAIN, paces: [{ start: 0, end: 2 * RATE, speed: 400 }, { start: 2 * RATE, end: 3 * RATE, speed: 50 }, { start: 6 * RATE, end: 7 * RATE, speed: 200 }] } },
        { ...base, look: { ...PLAIN, speed: 125, paces: many } }], path.dirname(file), async () => {}, state);
      // 0.5 s, then the first flash for 2 s, 3 s dark, the second for 0.5 s, 3 s dark.
      const probe = JSON.parse(execFileSync(BUNDLED_FFPROBE, ['-v', 'error', '-show_streams', '-of', 'json', mixed], { windowsHide: true, encoding: 'utf8' })).streams;
      for (const stream of probe) expect(Number(stream.duration)).toBeCloseTo(9, 1);
      const grey = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', mixed, '-vf', 'fps=50,scale=1:1,format=rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
      const pcm = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', mixed, '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'], { windowsHide: true });
      const edges = (on: (i: number) => boolean, count: number, step: number) => { const found: number[] = []; for (let i = 1; i < count; i++) if (on(i) !== on(i - 1)) found.push(i * step); return found; };
      const seen = edges(i => grey[i * 3] > 128, grey.length / 3, 0.02);
      const heard = edges(i => { let peak = 0; for (let k = 0; k < 480; k++) peak = Math.max(peak, Math.abs(pcm.readInt16LE((i * 480 + k) * 2))); return peak > 2500; }, Math.floor(pcm.length / 960), 0.01);
      expect(seen).toHaveLength(4);
      expect(heard).toHaveLength(4);
      for (const [i, at] of [0.5, 2.5, 5.5, 6].entries()) {
        expect(Math.abs(seen[i] - at), 'picture ' + at).toBeLessThan(0.05);
        expect(Math.abs(heard[i] - at), 'sound ' + at).toBeLessThan(0.06);
      }
      // As many as there may be, all short; the export checks every frame by itself.
      expect(busy).toContain('.mp4');
    } finally { prober.dispose(); }
  }, 60000);
});
