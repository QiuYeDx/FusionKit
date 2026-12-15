import { spawn } from 'node:child_process';
import { appendFile, copyFile, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MediaCapabilities, missingSoftware, parseEncoderList, parseFilterList, parseMuxerList } from '../../electron/main/media-converter/engine/capabilities';
import { MediaConversionExecutor } from '../../electron/main/media-converter/engine/executor';
import { InputRegistry } from '../../electron/main/media-converter/engine/inputs';
import { endOrphanedTools, mediaToolsDirectory, orphanedTools, verifyMediaTools } from '../../electron/main/media-converter/engine/media-tools';
import { MediaOutputs } from '../../electron/main/media-converter/engine/output';
import { MediaProber } from '../../electron/main/media-converter/engine/probe';
import { runEncodeProcess, type EncodeRunResult } from '../../electron/main/media-converter/engine/process';
import { MediaRuntime, type MediaTools } from '../../electron/main/media-converter/engine/runtime';
import { buildPlan } from '../../electron/main/media-converter/plan/stream-plan';
import type { LocalSubtitleResourceEnvironment } from '../../electron/main/subtitle-studio/transcription/native/resource-path';
import { DEFAULT_CONVERT_SETTINGS, DEFAULT_EXTRACT_AUDIO_SETTINGS, defaultCompressSettings, type ConversionSettings, type MediaInfo } from '../../src/media-converter/contract';
import { realFfmpegAvailable } from './helpers/real-runtime';

/**
 * The converter on a Mac (R-ENGINE-09) with the real tools of `scripts/media-tools`: their
 * verification, the encoder detection, whole conversions through the production planner and
 * executor, and what only a Mac needs (picture order with VideoToolbox's B-frames, the background
 * policy, encodes left behind by a crash). Skipped elsewhere and until the tools are built.
 */

const environment: LocalSubtitleResourceEnvironment = { mode: 'development', appRoot: process.cwd() };
const available = process.platform === 'darwin' && await realFfmpegAvailable(environment);
const LIMITS = { timeoutMs: 60_000, stdoutMaxBytes: 8 * 1024 * 1024, stderrMaxBytes: 1024 * 1024 };
type Source = { path: string; info: MediaInfo };

describe('left-over encodes', () => {
  it('are only this ffmpeg, and only without a living parent', () => {
    const ours = '/Applications/Fusion Kit.app/Contents/Resources/media-tools/ffmpeg';
    const listing = [`  101     1 ${ours} -i a`, `  102   900 ${ours} -i a`, '  103     1 /opt/homebrew/bin/ffmpeg -i a', `  104     1 ${ours}probe -i a`, `  105     1 grep ${ours} x`, ''].join('\n');
    expect(orphanedTools(listing, ours)).toEqual([101]);
  });
});

describe.skipIf(!available)('the media converter on this Mac', () => {
  let root: string, media: string, runtime: MediaRuntime, prober: MediaProber, tools: MediaTools, capabilities: MediaCapabilities;
  let ramp: Source, vfr: Source, hdr: Source;
  let count = 0;

  const ffmpeg = async (...args: string[]) => {
    const result = await runtime.run('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...args], LIMITS);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString('utf8'));
    return result.stdout.toString('utf8');
  };
  const probe = async (file: string): Promise<MediaInfo> => {
    const outcome = await prober.probe(file);
    if (!outcome.ok) throw new Error(`${path.basename(file)}: ${outcome.code}`);
    return outcome.info;
  };
  const source = async (name: string, ...args: string[]): Promise<Source> => {
    const file = path.join(media, name);
    await ffmpeg(...args, file);
    return { path: file, info: await probe(file) };
  };

  /** Plans and runs one conversion as the queue would; gives what was published. */
  async function convert(from: Source, settings: ConversionSettings, options: { lowUsage?: boolean; signal?: AbortSignal; slow?: boolean } = {}) {
    const dir = path.join(root, `run-${++count}`), out = path.join(dir, 'out');
    await mkdir(out, { recursive: true });
    const outputs = new MediaOutputs({ root: path.join(dir, 'state'), trashItem: async () => { throw new Error('nothing is replaced here'); } });
    const inputs = new InputRegistry();
    const runs: EncodeRunResult[] = [];
    const logs: string[] = [];
    const executor = new MediaConversionExecutor({
      runtime, inputs, outputs, prober, capabilities, log: (message, error) => { logs.push(`${message} ${String(error ?? '')}`); },
      process: { run: async (request, dependencies) => {
        const args = [...request.args];
        if (options.slow) args.splice(args.indexOf('-i') - 4, 0, '-readrate', '0.5');
        const result = await runEncodeProcess({ ...request, args }, dependencies);
        runs.push(result);
        return result;
      } },
    });
    const added = await inputs.add(from.path);
    const caps = await capabilities.planner();
    if (!added.ok || !caps.ok) throw new Error('not ready');
    const planned = buildPlan(from.info, settings, caps.capabilities);
    if (planned.status !== 'ready') throw new Error(`The plan is ${JSON.stringify(planned)}`);
    const targets = planned.plan.outputs.map(output => ({ directory: out, baseName: `${path.parse(from.path).name}${output.container.baseName ? '-x' : ''}`, extension: output.container.extension }));
    const outcome = await executor.run({
      itemId: added.input.id, inputPath: from.path, media: from.info, settings, plan: planned.plan, targets, conflict: 'number', confirmedReplace: [],
      lowUsage: options.lowUsage ?? false, inputPaths: [from.path],
    }, { signal: options.signal ?? new AbortController().signal, phase: () => undefined, progress: () => undefined });
    expect(logs.map(line => `${line}\n${runs.at(-1)?.redactedTail()}`)).toEqual([]);
    return { outcome, runs, plan: planned.plan, out, files: await readdir(out), work: await readdir(path.join(dir, 'state', 'work')).catch(() => []) };
  }
  async function published(from: Source, settings: ConversionSettings, options = {}) {
    const result = await convert(from, settings, options);
    if (result.outcome.status !== 'succeeded') throw new Error(`${JSON.stringify(settings)}: ${JSON.stringify(result.outcome)}`);
    const file = result.outcome.outputs[0].path;
    return { ...result, file, info: await probe(file) };
  }
  /** Time and mean brightness of every picture as a player shows them: the fixtures count up in brightness, so a picture out of place shows. */
  async function pictures(file: string) {
    const text = await ffmpeg('-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-vf', 'format=yuv420p,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-');
    const times = [...text.matchAll(/pts_time:([\d.-]+)/g)].map(match => Number(match[1]));
    const levels = [...text.matchAll(/YAVG=([\d.]+)/g)].map(match => Number(match[1]));
    return { times, levels };
  }
  async function expectSamePictures(file: string, from: Source, tolerance = 4) {
    const [a, b] = [await pictures(from.path), await pictures(file)];
    expect(b.levels).toHaveLength(a.levels.length);
    b.levels.forEach((level, index) => expect(Math.abs(level - a.levels[index]), `picture ${index}`).toBeLessThan(tolerance));
    b.times.forEach((time, index) => expect(Math.abs((time - b.times[0]) - (a.times[index] - a.times[0])), `time ${index}`).toBeLessThan(0.002));
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fk-mac-')));
    // Chinese, a space and a decomposed accent: what Finder hands over.
    media = path.join(root, '影片 café');
    await mkdir(media, { recursive: true });
    runtime = new MediaRuntime({ environment, workingDirectory: path.join(root, 'work') });
    prober = new MediaProber({ runtime });
    tools = await runtime.acquire();
    capabilities = new MediaCapabilities({ runtime, root: path.join(root, 'caps'), platform: 'darwin', gpuInfo: async () => null, isHardwareEncodeRunning: () => false, log: message => { throw new Error(message); } });
    const counting = (rate: string) => `nullsrc=s=640x360:r=${rate}:d=2,format=yuv420p,geq=lum='20+mod(N\\,64)*3+4*sin(X/9)*sin(Y/7)':cb=128:cr=128`;
    const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2'];
    ramp = await source('倒计时.mkv', '-f', 'lavfi', '-i', counting('30'), ...tone, '-c:v', 'ffv1', '-c:a', 'flac');
    vfr = await source('vfr.mkv', '-f', 'lavfi', '-i', `${counting('30')},select='not(mod(n\\,7))+gt(mod(n\\,5)\\,1)'`, '-fps_mode', 'passthrough', '-c:v', 'ffv1');
    hdr = await source('hdr.mkv', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=1', '-vf', 'format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv', '-c:v', 'ffv1');
  }, 60_000);
  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  it('accepts only the tools the build wrote', async () => {
    const real = mediaToolsDirectory(environment);
    const copy = { mode: 'packaged', resourcesPath: path.join(root, 'resources') } as const;
    await expect(verifyMediaTools(copy)).rejects.toMatchObject({ code: 'runtime_missing' });
    await mkdir(mediaToolsDirectory(copy), { recursive: true });
    for (const name of ['manifest.json', 'ffmpeg', 'ffprobe']) await copyFile(path.join(real, name), path.join(mediaToolsDirectory(copy), name));
    await expect(verifyMediaTools(copy)).resolves.toMatchObject({ version: '8.1.2' });
    await appendFile(path.join(mediaToolsDirectory(copy), 'ffprobe'), 'x');
    await expect(verifyMediaTools(copy)).rejects.toMatchObject({ code: 'runtime_invalid' });
    await rm(path.join(mediaToolsDirectory(copy), 'ffprobe'));
    await expect(verifyMediaTools(copy)).rejects.toMatchObject({ code: 'runtime_missing' });
    await writeFile(path.join(mediaToolsDirectory(copy), 'manifest.json'), '{}');
    await expect(verifyMediaTools(copy)).rejects.toMatchObject({ code: 'runtime_invalid' });
    await expect(verifyMediaTools({ ...environment, arch: 'x64' })).rejects.toMatchObject({ code: 'platform_unsupported' });
  });

  it('has everything the planner may ask for, finds the Mac\'s encoders and takes HEVC by default', async () => {
    const list = async (flag: string) => (await runtime.run('ffmpeg', ['-hide_banner', flag], LIMITS)).stdout.toString('utf8');
    expect(missingSoftware({ encoders: parseEncoderList(await list('-encoders')), muxers: parseMuxerList(await list('-muxers')), filters: parseFilterList(await list('-filters')) })).toEqual([]);
    await capabilities.planner();
    expect(capabilities.report()!.results.map(({ encoder, variant, outcome }) => `${encoder}:${variant}:${outcome}`)).toEqual(['h264_videotoolbox:8bit:available', 'hevc_videotoolbox:10bit:available']);
    expect(capabilities.defaults()).toEqual({ compressCodec: 'hevc' });
    const resolved = capabilities.resolvedEncoders();
    expect([resolved.h264.gpuOff?.encoder, resolved.hevc.gpuOff?.encoder, resolved.av1.gpuOn?.encoder]).toEqual(['h264_videotoolbox', 'hevc_videotoolbox', 'libsvtav1']);
  });

  it.each(['h264', 'hevc', 'av1'] as const)('compresses to %s at every tier with every picture in its place', async codec => {
    let larger = Infinity;
    for (const tier of ['quality', 'balanced', 'size'] as const) {
      const { file, info, runs } = await published(ramp, { ...defaultCompressSettings(codec), tier, discardIfNotSmaller: false });
      expect(info.container.identity).toBe('mp4');
      expect(info.video[0]).toMatchObject({ codec, bitDepth: codec === 'h264' ? 8 : 10, width: 640, height: 360, colorRange: 'tv' });
      expect(info.audio[0].codec).toBe('aac');
      await expectSamePictures(file, ramp);
      expect(runs[0].redactedTail()).not.toMatch(/Invalid DTS|Non-monotonic|non monotonically/i);
      expect(info.sizeBytes).toBeLessThanOrEqual(larger);
      larger = info.sizeBytes;
      if (codec === 'av1') continue;
      const streams = await runtime.run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_tag_string,has_b_frames,start_time', '-of', 'json', file], LIMITS);
      const [picture, sound] = JSON.parse(streams.stdout.toString('utf8')).streams;
      expect(picture.has_b_frames).toBeGreaterThan(0);
      expect(picture.codec_tag_string).toBe(codec === 'hevc' ? 'hvc1' : 'avc1');
      expect(Math.abs(Number(picture.start_time) - Number(sound.start_time))).toBeLessThan(0.03);
    }
  }, 60_000);

  it('keeps the times of a variable frame rate', async () => {
    for (const codec of ['h264', 'hevc'] as const) {
      const { file, info, runs } = await published(vfr, { ...defaultCompressSettings(codec), discardIfNotSmaller: false });
      expect(info.video[0].codec).toBe(codec);
      await expectSamePictures(file, vfr);
      expect(runs[0].redactedTail()).not.toMatch(/Invalid DTS/);
    }
  }, 60_000);

  it('keeps HDR in HEVC and maps it to SDR in H.264', async () => {
    const kept = await published(hdr, { ...defaultCompressSettings('hevc'), discardIfNotSmaller: false });
    expect(kept.info.video[0]).toMatchObject({ bitDepth: 10, colorTransfer: 'smpte2084', colorPrimaries: 'bt2020' });
    const mapped = await published(hdr, { ...defaultCompressSettings('h264'), discardIfNotSmaller: false });
    expect(mapped.info.video[0]).toMatchObject({ bitDepth: 8, colorTransfer: 'bt709', colorPrimaries: 'bt709' });
  }, 60_000);

  it('converts to every kind of file and takes the audio out', async () => {
    const targets = { mp4: 'h264', mov: 'h264', webm: 'av1', mp3: 'mp3', m4a: 'aac', opus: 'opus', flac: 'flac', wav: 'pcm_s16le' } as const;
    for (const [target, codec] of Object.entries(targets)) {
      const { info } = await published(ramp, { ...DEFAULT_CONVERT_SETTINGS, target } as ConversionSettings);
      expect([...info.video, ...info.audio].map(stream => stream.codec), target).toContain(codec);
      expect(Math.abs((info.durationUs ?? 0) - 2_000_000), target).toBeLessThan(150_000);
    }
    const mp4 = await published(ramp, { ...defaultCompressSettings('h264'), discardIfNotSmaller: false });
    const mkv = await published({ path: mp4.file, info: mp4.info }, { ...DEFAULT_CONVERT_SETTINGS, target: 'mkv' });
    expect(mkv.plan.outputs[0].remux).toBe(true);
    await expectSamePictures(mkv.file, ramp);
    const audio = await published(ramp, DEFAULT_EXTRACT_AUDIO_SETTINGS);
    expect(audio.info.video).toHaveLength(0);
  }, 90_000);

  it('moves a low-usage encode to the background and still finishes it', async () => {
    const { runs } = await published(ramp, { ...defaultCompressSettings('av1'), discardIfNotSmaller: false }, { lowUsage: true, slow: true });
    expect(runs[0].tuning).toMatchObject({ priority: 'idle', priorityApplied: true, affinity: 'applied' });
  }, 60_000);

  it('stops at once when cancelled and leaves nothing behind', async () => {
    const controller = new AbortController();
    const pending = convert(ramp, { ...defaultCompressSettings('hevc'), discardIfNotSmaller: false }, { signal: controller.signal, slow: true });
    await new Promise(resolve => setTimeout(resolve, 1_200));
    const at = performance.now();
    controller.abort();
    const { outcome, runs, files, work } = await pending;
    expect(performance.now() - at).toBeLessThan(1_500);
    expect(outcome.status).toBe('cancelled');
    expect(runs[0]).toMatchObject({ cancelled: true, signalCode: 'SIGKILL' });
    expect([files, work]).toEqual([[], []]);
  }, 30_000);

  it('ends an encode whose application is gone, and no other', async () => {
    const args = ['-hide_banner', '-nostdin', '-loglevel', 'quiet', '-re', '-f', 'lavfi', '-i', 'color=s=64x64', '-t', '30', '-f', 'null', '-'];
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const child = spawn(tools.ffmpeg, args, { stdio: 'ignore' });
    const shell = spawn('/bin/sh', ['-c', `"$0" "$@" >/dev/null 2>&1 & echo $!`, tools.ffmpeg, ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
    let printed = '';
    shell.stdout.on('data', chunk => { printed += chunk; });
    await new Promise(resolve => shell.once('close', resolve));
    const orphan = Number(printed.trim());
    try {
      expect([alive(orphan), alive(child.pid!)]).toEqual([true, true]);
      expect(await endOrphanedTools(environment)).toBeGreaterThanOrEqual(1);
      await expect.poll(() => alive(orphan)).toBe(false);
      expect(alive(child.pid!)).toBe(true);
    } finally { child.kill('SIGKILL'); if (alive(orphan)) process.kill(orphan, 'SIGKILL'); }
  });
});
