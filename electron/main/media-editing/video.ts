import { randomUUID } from 'node:crypto';
import { lstat, mkdtemp, open, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { correctedRate, safetyCap, type SizeBudget } from '../../../src/media-converter/size-target';
import { exportStem } from '../../../src/media-editing/names';
import { pieceSuffix, publishGroup, type ReportPublication } from './publish';
import { atPiece, checkExportSource, encoderFailure, ExportFailure } from './export-errors';
import path from 'node:path';
import { BLOCK, duration, fadesOf, formatTime, initialEdit, length, RATE, timeline, treated, type Edit, type Span } from '../../../src/audio-editor/timeline';
import type { MediaInfo, VideoStreamInfo } from '../../../src/media-converter/contract';
import { lowerBound, mappedFiles, type Index, type Mode } from '../../../src/media-editing/timeline';
import { CLOSEST, gifSize, outputSize, PLAIN, samePicture, savedFrames, type Gif, type Look, type Size } from '../../../src/media-editing/look';
import { savedLength, steadyTempo, stretches } from '../../../src/media-editing/pace';
import type { VideoProject, VideoJob } from '../../../src/media-editing/contract';
import { LOCAL_SUBTITLE_MEDIA_PROCESS_POLICY } from '../subtitle-studio/transcription/native/media-process';
import { MediaRuntime, type MediaToolRunner } from '../media-converter/engine/runtime';
import { PacketIndex, streamPackets, IndexProblem } from './packet-index';
import type { MediaProber } from '../media-converter/engine/probe';
import { render as renderAudio, type DecodeCache, type Input as SoundInput } from '../audio-editor/render';
import { editorTiming } from './timing';
import { parseCaptions } from './captions';

const sec = (frames: number) => (frames / RATE).toFixed(8);
const flags = ['-hide_banner', '-nostdin', '-v', 'error', '-nostats'];
const input = (file: string, demuxer: string) => ['-f', demuxer, '-protocol_whitelist', 'file', '-i', 'file:' + file];
export type VideoInput = {
  runtime: MediaToolRunner; path: string; info: MediaInfo; video: VideoStreamInfo; project: VideoProject;
  offset: number; delays: Map<number, number>; signal: AbortSignal;
  /** What was decoded of the sound last, kept between previews. */
  sound?: DecodeCache;
};

async function run(runtime: MediaToolRunner, tool: 'ffprobe' | 'ffmpeg', args: string[], signal: AbortSignal,
  stdoutMaxBytes = 65536, timeoutMs = 60000) {
  signal.throwIfAborted();
  const result = await runtime.run(tool, args, { signal, timeoutMs, stdoutMaxBytes, stderrMaxBytes: 128 * 1024 });
  if (result.status !== 'closed' || result.exitCode !== 0 || result.outputExceeded || result.aborted || result.timedOut)
    throw tool === 'ffmpeg' ? encoderFailure(result.stderr, args) : new ExportFailure('verification');
  return result.stdout;
}

// Packet PTS in display order. Never substitute nominal fps for missing VFR timestamps.
export async function indexVideo(runtime: MediaToolRunner, file: string, info: MediaInfo, signal: AbortSignal,
  progress?: (frames: number) => void) {
  const video = info.video.find(v => v.index === info.primaryVideoIndex);
  if (!video || !video.width || !video.height) throw new IndexProblem('codec');
  const args = ['-v', 'error', '-select_streams', String(video.index), '-show_packets',
    '-show_entries', 'packet=pts_time,dts_time,duration_time,flags', '-of', 'csv=p=0', ...input(file, info.container.demuxer)];
  const table = new PacketIndex();
  if (runtime instanceof MediaRuntime) {
    await streamPackets(await runtime.acquire(), args, signal, data => { table.push(data); progress?.(table.count); });
  } else {
    const data = await run(runtime, 'ffprobe', args, signal, 48 * 1024 * 1024, 180000);
    for (let at = 0; at < data.length; at += 65536) table.push(data.subarray(at, at + 65536));
  }
  signal.throwIfAborted();
  const frames = table.finish();
  const { first, last, tail, unsafe, keyDts } = table;
  const total = last - first + (tail > 0 ? tail : Math.max(1, Math.round((video.durationUs ?? info.durationUs ?? 0) * RATE / 1e6) - (last - first)));
  if (!Number.isSafeInteger(total) || total <= frames[frames.length - 1] || total > 100 * 24 * 3600 * RATE) throw new IndexProblem('timestamps');
  const ticks = new Float64Array(frames.length + 1);
  ticks.set(frames);
  ticks[frames.length] = total;
  const keys = Array.from(keyDts.keys(), n => n - first).sort((a, b) => a - b);
  const delays = new Map(keys.map(key => [key, Math.max(0, first + key - (keyDts.get(first + key) ?? 0)) || 0]));
  const offset = Math.max(0, first - Math.round((info.startTimeUs ?? 0) * RATE / 1e6));
  const unsafeKeys = keys.filter(key => unsafe.has(first + key));
  return { video, frames: ticks, keys, delays, offset, total, unsafeKeys, first };
}

export function validBoundaries(index: Index, parts: Span[]) {
  return parts.every(p => [p.start, p.end].every(n => index.frames[lowerBound(index.frames, n)] === n));
}

/** Crop, turn and mirror, in the order the editor shows them. The ends of an odd picture are filled up to even. */
function pictureFilters(look: Look) {
  const { crop, rotate, flip } = look;
  return [
    crop ? `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1` : 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
    ...rotate === 90 ? ['transpose=1'] : rotate === 270 ? ['transpose=2'] : rotate === 180 ? ['hflip', 'vflip'] : [],
    ...flip ? ['hflip'] : [],
  ];
}

const frameArgs = ({ video, path, info, offset }: VideoInput, at: number, filters: string[]) => [...flags, '-ss', sec(Math.max(0, at + offset - 2)),
  ...input(path, info.container.demuxer), '-map', '0:' + video.index, '-an', '-frames:v', '1', '-vf', filters.join(',')];

export async function picture(source: VideoInput, at: number, small: boolean, look: Look = PLAIN) {
  const size = small ? '200:112' : '854:480';
  const bytes = await run(source.runtime, 'ffmpeg', [...frameArgs(source, at,
    [...samePicture(look, PLAIN) ? [] : pictureFilters(look), 'scale=' + size + ':force_original_aspect_ratio=decrease:force_divisible_by=2']), '-c:v', 'mjpeg',
    '-q:v', small ? '6' : '3', '-f', 'image2pipe', 'pipe:1'], source.signal, 4 * 1024 * 1024);
  if (!bytes.length) throw new Error('Frame missing');
  return 'data:image/jpeg;base64,' + bytes.toString('base64');
}

/** One frame in full size, with square pixels, beside the source or in the chosen folder. */
export async function snapshot(source: VideoInput, at: number, look: Look, directory: string) {
  const file = path.join(directory, '.fusionkit-' + randomUUID() + '.partial');
  const { width, height, aspect } = source.project;
  const size = outputSize(look, { width, height, aspect });
  const wide = look.rotate % 180 ? 1 / aspect : aspect;
  try {
    await run(source.runtime, 'ffmpeg', [...frameArgs(source, at, [...pictureFilters(look), ...aspect === 1 ? [] : [`scale=${Math.round(size.width * wide)}:${size.height}`], 'setsar=1']),
      '-c:v', 'png', '-f', 'image2pipe', 'file:' + file], source.signal);
    if (!(await lstat(file)).size) throw new Error('Frame missing');
    const [saved] = await publishGroup(directory, path.parse(source.path).name + '-截图-' + formatTime(at).replaceAll(':', '.'), [{ file, suffix: '.png' }], source.signal);
    return saved;
  } finally { await rm(file, { force: true }).catch(() => undefined); }
}

export async function embeddedText(source: VideoInput, stream: number) {
  const { info, runtime, path, signal, project } = source;
  if (!project.subtitles.some(s => s.index === stream)) throw new Error('Unsupported subtitle track');
  const bytes = await run(runtime, 'ffmpeg', [...flags, ...input(path, info.container.demuxer),
    '-map', '0:' + stream, '-c:s', 'srt', '-f', 'srt', 'pipe:1'], signal, 16 * 1024 * 1024);
  const captions = parseCaptions(bytes, 'Track-' + stream + '.srt', project.frames[project.frames.length - 1]);
  for (const cue of captions.cues) {
    cue.start = Math.max(0, cue.start - source.offset);
    cue.end = Math.max(0, cue.end - source.offset);
  }
  captions.cues = captions.cues.filter(cue => cue.end > cue.start);
  return captions;
}

/** The size a player gives the picture: turned as the file says, with the shape of its pixels. */
export function shownAs({ width, height, rotation, sampleAspectRatio }: VideoStreamInfo) {
  const [across, down] = (sampleAspectRatio ?? '1:1').split(':').map(Number);
  const aspect = across / down;
  return rotation % 180 ? { width: height, height: width, aspect: 1 / aspect } : { width, height, aspect };
}

/** The edit a render is a part of, beginning at `start` of its timeline: fades and leveling belong to all of it. */
export type Whole = { edit: Edit; start: number; curve?: Float32Array };
export type Render = { budget?: SizeBudget; gif?: Gif; whole?: Whole; parts: Span[]; audio: number | null; mode: Mode; quality: 'high' | 'standard'; look?: Look; size?: Size; name?: string; glue?: number[] };
/** Clips this close are read by one decoder that skips what is between them; more decoders than this never run at once. */
const NEAR = 10 * RATE, DECODERS = 24;
function decoders(parts: Span[]) {
  const gaps = parts.slice(1).map((part, i) => ({ at: i + 1, size: part.start - parts[i].end })).filter(gap => gap.size > NEAR);
  const splits = gaps.sort((a, b) => b.size - a.size).slice(0, DECODERS - 1).map(gap => gap.at).sort((a, b) => a - b);
  return [0, ...splits].map((from, i, all) => ({ from, to: all[i + 1] ?? parts.length }));
}

/** ffmpeg gives up on a sum of more than a hundred terms, but not on one of sums. */
function sum(terms: string[]): string {
  const half = terms.length >> 1;
  return half ? `(${sum(terms.slice(0, half))}+${sum(terms.slice(half))})` : terms[0];
}

/** To and from black, on the clock of the whole timeline: this render may begin in the middle of a fade. */
function fadeFilters({ whole, parts }: Render) {
  if (!whole) return [];
  const total = duration(whole.edit.parts), { start } = whole, end = start + duration(parts);
  const fades = fadesOf(whole.edit, total);
  const filters = [
    ...fades.in > start ? [`fade=t=in:st=0:d=${sec(fades.in)}`] : [],
    ...fades.out && total - fades.out < end ? [`fade=t=out:st=${sec(total - fades.out)}:d=${sec(fades.out)}`] : [],
  ];
  return filters.length ? [`settb=1/${RATE},setpts=PTS+${start}`, ...filters, `setpts=PTS-${start}`] : [];
}

/** The arguments before and after the filter, which can be too long for a command line. */
interface Command { before: string[]; filter: string; after: string[] }
/** A GIF is made in two rounds: the colours of all its pictures first, then the pictures in them. */
type GifStage = Gif & { palette: string; draw: boolean };
/** `sound`: the finished sound of these parts, as 16-bit samples (see `renderSound`). */
function videoCommand(source: VideoInput, render: Render, preview: boolean, sound: { file: string; channels: number } | null, gif?: GifStage): Command {
  const { path, info, video, project, offset } = source;
  const { parts, look = PLAIN } = render;
  const { frames } = project;
  const before = [...flags, '-n'];
  const filters: string[] = [], videos: string[] = [];
  const timed = timeline(parts);
  for (const [i, { from, to }] of decoders(parts).entries()) {
    const group = timed.slice(from, to);
    const first = group[0].source.start, end = group[group.length - 1].source.end;
    // Seek slightly early, within the same display-frame interval, to avoid a microsecond rounding up.
    before.push('-threads', '2', '-ss', sec(Math.max(0, first + offset - 2)), '-t', sec(end - first + 2), ...input(path, info.container.demuxer));
    const base = lowerBound(frames, first);
    // By number, never by time: which frames belong to a clip is known exactly from the index.
    let kept = 0;
    const chosen: string[] = [], skips: string[] = [];
    for (const [k, { source: part }] of group.entries()) {
      const a = lowerBound(frames, part.start) - base, b = lowerBound(frames, part.end) - base;
      chosen.push(`between(n\\,${a}\\,${b - 1})`);
      if (k) skips.push(`gte(N\\,${kept})*${part.start - group[k - 1].source.end}`);
      kept += b - a;
    }
    filters.push(`[${i}:${video.index}]${group.length > 1 ? 'select=' + sum(chosen) : 'trim=end_frame=' + kept},settb=1/${RATE},setpts=PTS-STARTPTS+${group[0].start}${skips.length ? '-' + sum(skips) : ''}[v${i}]`);
    videos.push(`[v${i}]`);
  }
  // Explicit presentation offsets avoid accumulating a nominal last-frame duration at VFR joins.
  const join = videos.length > 1 ? 'interleave=n=' + videos.length + ':duration=longest,' : '';
  const size = outputSize(look, project, render.size);
  const whole = outputSize(look, project);
  // The page crops, turns, speeds up and sets the volume of what it plays by itself, so that changing them needs no new preview.
  const tempo = preview ? steadyTempo(100) : look;
  const paces = stretches(parts, tempo), fastest = Math.max(...paces.map(pace => pace.speed));
  const even = paces.length === 1 && paces[0].speed === 100;
  const fades = preview ? [] : fadeFilters(render);
  const changes = preview ? ['scale=1280:1280:force_original_aspect_ratio=decrease:force_divisible_by=2'] : [
    ...fades,
    // Joining clips leaves the times in microseconds.
    ...even ? [] : [`settb=1/${RATE},setpts=${sum(paces.map(({ start, end, speed, at }, i) => `gte(PTS\\,${start})${i < paces.length - 1 ? `*lt(PTS\\,${end})` : ''}*(${at}+trunc((PTS-${start})*100/${speed}))`))}`],
    ...fastest > 100 ? [`select=isnan(prev_selected_pts)+gte(pts-prev_selected_pts\\,${CLOSEST})`] : [],
    ...pictureFilters(look), ...size.width === whole.width && size.height === whole.height ? [] : [`scale=${size.width}:${size.height}:flags=lanczos`],
  ];
  if (gif) {
    const { width, height } = gifSize(look, project, gif.width);
    filters.push(`${videos.join('')}${join}${changes.join(',')},fps=${gif.fps},scale=${width}:${height}:flags=lanczos,setsar=1[v]`);
    if (gif.draw) {
      before.push('-protocol_whitelist', 'file', '-i', 'file:' + gif.palette);
      filters.push(`[v][${videos.length}:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle[g]`);
      return { before, filter: filters.join(';'), after: ['-map', '[g]', '-c:v', 'gif', '-loop', '0', '-f', 'gif'] };
    }
    filters.push('[v]palettegen=stats_mode=diff[p]');
    return { before, filter: filters.join(';'), after: ['-map', '[p]', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe'] };
  }
  const mac = process.platform === 'darwin';
  const pixels = mac ? 'nv12' : 'yuv420p';
  filters.push(videos.join('') + join + changes.join(',') + ',format=' + pixels + '[v]');
  const saved = savedFrames(frames, parts, tempo);
  const after = ['-map', '[v]'];
  if (sound) {
    before.push('-f', 's16le', '-ar', String(RATE), '-ac', String(sound.channels), '-protocol_whitelist', 'file', '-i', 'file:' + sound.file);
    // Each stretch gets its exact length, whatever the change of tempo leaves over.
    if (!even) filters.push(...paces.length > 1 ? [`[${videos.length}:a]asplit=${paces.length}${paces.map((_, i) => `[s${i}]`).join('')}`] : [],
      ...paces.map(({ start, end, speed, saved }, i) => (paces.length > 1 ? `[s${i}]atrim=start_sample=${start}:end_sample=${end},asetpts=PTS-STARTPTS,` : `[${videos.length}:a]`)
        + (speed === 100 ? '' : `atempo=${speed / 100},`) + `apad,atrim=end_sample=${saved}[t${i}]`),
      ...paces.length > 1 ? [paces.map((_, i) => `[t${i}]`).join('') + `concat=n=${paces.length}:v=0:a=1[t]`] : []);
    filters.push((even ? `[${videos.length}:a]` : paces.length > 1 ? '[t]' : '[t0]') + [
      ...preview || look.volume === 100 ? ['anull'] : ['volume=' + look.volume / 100, ...look.volume > 100 ? ['alimiter=limit=0.97:level=0:latency=1'] : []],
    ].join(',') + '[a]');
    after.push('-map', '[a]', '-c:a', 'aac', '-b:a', render.budget && !preview ? String(render.budget.audioBitRate) : '192k');
  }
  const bitrate = Math.round(Math.max(500000, Math.min(80000000, size.width * size.height * Math.min(fastest > 100 ? 60 : Infinity, project.fps * fastest / 100) * (render.quality === 'high' ? 0.20 : 0.10))));
  after.push('-bsf:v', 'setts=duration=' + (saved.total - saved.times[saved.times.length - 1]), '-c:v', mac ? 'h264_videotoolbox' : 'libopenh264', ...mac ? ['-bf', '0'] : [],
    // The page jumps around in a preview, which costs as many frames as there are since the last whole one.
    '-b:v', preview ? '3000000' : String(render.budget?.videoBitRate ?? bitrate), '-g', String(Math.max(1, Math.round(project.fps * (preview ? 0.5 : 2)))),
    '-pix_fmt', pixels, '-fps_mode:v', 'passthrough', '-enc_time_base:v', '1:' + RATE);
  if (render.budget && !preview) after.push('-fs', String(safetyCap(render.budget.bytes)));
  return { before, filter: filters.join(';'), after };
}

function copyArgs({ path, info, video, offset, delays }: VideoInput, { parts: [part], audio }: Render) {
  const stop = part.end - (delays.get(part.end) ?? 0);
  return [...flags, '-n', '-ss', sec(part.start + offset), ...input(path, info.container.demuxer), '-t', sec(stop - part.start), '-map', '0:' + video.index,
    ...audio === null ? [] : ['-map', '0:' + audio], '-c', 'copy'];
}
const FILE = ['-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn', '-movflags', '+faststart', '-f', 'mp4'];

/** The track as the audio editor's renderer reads it: on the clock of the picture, silent where it has nothing. `most`: more channels are mixed down. */
export function soundInput(source: VideoInput, index: number, most = 8): SoundInput {
  const stream = source.info.audio.find(a => a.index === index);
  if (!stream) throw new Error('No such track');
  const { frames } = source.project;
  return {
    runtime: source.runtime, signal: source.signal, path: source.path, demuxer: source.info.container.demuxer, cache: source.sound ??= {}, lenient: true,
    track: { index, label: '', codec: stream.codec, sampleRate: stream.sampleRate ?? RATE, channels: Math.max(1, Math.min(most, stream.channels ?? 2)),
      frames: frames[frames.length - 1], clock: editorTiming(source.info, stream).clock },
  };
}

/** The sound of the parts, cut to the sample and joined, for any number of them. */
async function renderSound(source: VideoInput, render: Render, file: string, progress: (part: number) => void = () => undefined) {
  if (render.audio === null) return null;
  const { whole } = render;
  // Like the audio editor, which treats at most two.
  const sound = { ...soundInput(source, render.audio, whole && treated(whole.edit) ? 2 : 8), curve: whole?.curve };
  const edit = whole?.edit ?? { ...initialEdit(sound.track.frames), parts: render.parts, glue: render.glue ?? [] };
  const from = whole?.start ?? 0;
  const total = duration(render.parts);
  const out = await open(file, 'wx');
  try {
    for (let start = 0; start < total; start += BLOCK) {
      const end = Math.min(total, start + BLOCK);
      await out.writeFile(await renderAudio(sound, edit, { start: from + start, end: from + end }));
      progress(end / total);
    }
  } finally { await out.close(); }
  return { file, channels: sound.track.channels };
}

const INLINE = 6000;
async function encode(source: VideoInput, { before, filter, after }: Command, script: string, output: string[], timeoutMs?: number, container = FILE) {
  // Hundreds of clips do not fit into a Windows command line.
  if (filter.length > INLINE) await writeFile(script, filter);
  await run(source.runtime, 'ffmpeg', [...before, ...filter.length > INLINE ? ['-/filter_complex', script] : ['-filter_complex', filter], ...after, ...container, ...output], source.signal, 65536, timeoutMs);
}

/** Small and quick to jump around in, for what the page cannot play itself. `target` must not exist yet. */
export async function previewVideo(source: VideoInput, render: Render, target: string) {
  const name = target + '.' + randomUUID();
  const [temp, pcm, script] = ['.mp4', '.pcm', '.txt'].map(extension => name + extension);
  try {
    const sound = await renderSound(source, render, pcm);
    await encode(source, videoCommand(source, render, true, sound), script, ['file:' + temp]);
    await rename(temp, target);
  } finally { await Promise.allSettled([temp, pcm, script].map(file => rm(file, { force: true }))); }
}

const reporting = ({ before, ...rest }: Command, log: string): Command => ({ ...rest, before: [...before.slice(0, flags.length), '-progress', 'file:' + log, '-stats_period', '0.4', ...before.slice(flags.length)] });
/** Follows the report ffmpeg keeps writing, as a part of `total` frames of time. */
function watch(file: string, total: number, report: (part: number) => void) {
  const timer = setInterval(() => {
    void readFile(file, 'utf8').then(text => {
      const at = Number(/.*out_time_us=(\d+)/s.exec(text)?.[1]);
      if (at) report(Math.min(1, at * RATE / 1e6 / total));
    }, () => undefined);
  }, 400);
  return () => clearInterval(timer);
}

async function verifyGif({ runtime, signal, project }: VideoInput, { gif, look = PLAIN, parts }: Render, file: string) {
  const report = JSON.parse((await run(runtime, 'ffprobe', ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_name,width,height,nb_read_packets:format=duration', '-of', 'json', ...input(file, 'gif')], signal)).toString('utf8'));
  const [stream] = report.streams;
  const size = gifSize(look, project, gif!.width), seconds = savedLength(parts, look) / RATE;
  if (stream.codec_name !== 'gif' || stream.width !== size.width || stream.height !== size.height) throw new Error('Unexpected picture size');
  // Pictures that look the same become one that stands longer, so only the length says that all is there.
  if (!Number(stream.nb_read_packets) || Math.abs(Number(report.format.duration) - seconds) > 0.25) throw new Error('Unexpected length');
}

export async function verifyOutput(source: VideoInput, render: Render, file: string, prober: MediaProber) {
  const result = await prober.probe(file);
  if (!result.ok || result.info.video.length !== 1 || result.info.audio.length !== (render.audio === null ? 0 : 1)) throw new Error('Missing stream');
  if (render.budget && result.info.sizeBytes > render.budget.bytes) throw new ExportFailure('limit');
  const actual = await indexVideo(source.runtime, file, result.info, source.signal);
  const { times, total } = savedFrames(source.project.frames, render.parts, render.look ?? PLAIN);
  if (times.some((time, i) => i >= actual.frames.length - 1 || Math.abs(actual.frames[i] - time) > RATE * 0.002)) throw new Error('Unexpected frame timing');
  if (render.mode === 'exact') {
    const size = outputSize(render.look ?? PLAIN, source.project, render.size);
    if (actual.video.width !== size.width || actual.video.height !== size.height) throw new Error('Unexpected picture size');
  }
  if (times.length !== actual.frames.length - 1 || actual.offset > RATE * 0.05 ||
    Math.abs(actual.total - total) > RATE * 0.003) throw new Error('Unexpected length');
  if (render.audio !== null && Math.abs((result.info.audio[0].durationUs ?? 0) / 1e6 - total / RATE) > 0.15) throw new Error('Audio mismatch');
}

export async function exportVideos(source: VideoInput, prober: MediaProber, renders: Render[], directory: string,
  verify: () => Promise<void>, job: VideoJob, outputName?: string, publication?: ReportPublication) {
  const { signal, runtime, project } = source;
  const temp = await mkdtemp(path.join(directory, '.fusionkit-cut-'));
  const staged: { file: string; suffix: string; piece?: number }[] = [];
  const scratch: string[] = [];
  const base = exportStem(path.basename(source.path), 'video', renders[0]?.gif ? 'gif' : 'mp4',
    renders.length === 1 ? outputName ?? renders[0].name : undefined);
  let piece: number | undefined;
  let stage: 'encoding' | 'verification' | 'publish' = 'encoding';
  try {
    const whole = renders.reduce((sum, render) => sum + duration(render.parts), 0);
    let done = 0;
    for (const [i, render] of renders.entries()) {
      piece = renders.length > 1 ? i + 1 : undefined;
      stage = 'encoding';
      await checkExportSource(verify);
      signal.throwIfAborted();
      const suffix = renders.length > 1 ? pieceSuffix(base, i, renders.length, render.name ?? '') : '';
      const [file, pcm, script, log] = ['.mp4', '.pcm', '.txt', '.log'].map(extension => path.join(temp, i + extension));
      scratch.push(file, pcm, script, log);
      const own = duration(render.parts);
      const report = (part: number) => { job.progress = Math.max(job.progress, Math.floor((done + own * part) / whole * 97)); };
      const saved = savedLength(render.parts, render.look ?? PLAIN);
      const spanned = render.parts[render.parts.length - 1].end - render.parts[0].start;
      const timeout = Math.min(LOCAL_SUBTITLE_MEDIA_PROCESS_POLICY.maxTimeoutMs, Math.max(120000, Math.ceil(Math.max(saved, own, spanned) / RATE * 20000)));
      if (render.gif) {
        const palette = path.join(temp, i + '.png');
        scratch.push(palette);
        for (const draw of [false, true]) {
          await rm(log, { force: true });
          const command = videoCommand(source, render, false, null, { ...render.gif, palette, draw });
          const stop = watch(log, saved, part => report((draw ? 0.4 : 0) + part * (draw ? 0.56 : 0.4)));
          try { await encode(source, reporting(command, log), script, ['file:' + (draw ? file : palette)], timeout, []); } finally { stop(); }
        }
        stage = 'verification';
        await verifyGif(source, render, file);
        done += own;
        report(0);
        staged.push({ file, piece, suffix: suffix + '.gif' });
        continue;
      }
      if (render.mode === 'copy') await run(runtime, 'ffmpeg', [...copyArgs(source, render), ...FILE, 'file:' + file], signal, 65536, timeout);
      else {
        // The sound takes a small part of the time, the picture nearly all of it.
        const sound = await renderSound(source, render, pcm, part => report(part * 0.08));
        // On a correction both passes read the original and the same edited PCM. Never transcode
        // the first attempt or bypass the usual per-frame verification before publishing.
        let budget = render.budget;
        for (let pass = 0; pass < 2; pass++) {
          const command = videoCommand(source, { ...render, budget }, false, sound);
          const stop = watch(log, saved, part => report(0.08 + part * 0.88));
          try { await encode(source, reporting(command, log), script, ['file:' + file], timeout); }
          finally { stop(); }
          signal.throwIfAborted();
          if (!budget) break;
          const actual = (await lstat(file)).size;
          if (actual <= budget.bytes) break;
          const videoBitRate = pass === 0 ? correctedRate(budget, actual) : null;
          if (videoBitRate === null) throw new ExportFailure('limit');
          await checkExportSource(verify);
          await rm(file);
          await rm(log, { force: true });
          job.correcting = true;
          job.progress = 8;
          budget = { ...budget, videoBitRate };
        }
        await rm(pcm, { force: true });
      }
      stage = 'verification';
      await verifyOutput(source, render, file, prober);
      stage = 'publish';
      done += own;
      report(0);
      staged.push({ file, piece, suffix: suffix + '.mp4' });
      if (project.captions) {
        // The table of times comes only with the captions exported on their own.
        const { srt } = mappedFiles(project.captions, render.parts, render.look);
        if (srt) {
          const side = path.join(temp, i + '.srt');
          scratch.push(side);
          await writeFile(side, srt, { flag: 'wx' });
          staged.push({ file: side, piece, suffix: suffix + '.srt' });
        }
      }
    }
    piece = undefined;
    await checkExportSource(verify);
    stage = 'publish';
    return await publishGroup(directory, base, staged, signal, publication);
  } catch (error) {
    signal.throwIfAborted();
    if (stage !== 'publish' && !(error instanceof ExportFailure && error.reason === 'source')) await checkExportSource(verify);
    throw atPiece(error, piece, stage);
  } finally {
    await Promise.allSettled(scratch.map(file => rm(file, { force: true })));
    await rmdir(temp).catch(() => undefined);
  }
}
