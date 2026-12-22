import { randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { pieceSuffix, publishGroup } from './publish';
import path from 'node:path';
import { duration, formatTime, length, RATE, timeline, type Span } from '../../../src/audio-editor/timeline';
import type { MediaInfo, VideoStreamInfo } from '../../../src/media-converter/contract';
import { lowerBound, mappedFiles, type Index, type Mode } from '../../../src/media-editing/timeline';
import { CLOSEST, outputSize, PLAIN, samePicture, savedFrames, type Look, type Size } from '../../../src/media-editing/look';
import type { VideoProject, VideoJob } from '../../../src/media-editing/contract';
import { LOCAL_SUBTITLE_MEDIA_PROCESS_POLICY } from '../subtitle-studio/transcription/native/media-process';
import type { MediaToolRunner } from '../media-converter/engine/runtime';
import type { MediaProber } from '../media-converter/engine/probe';
import { parseCaptions } from './captions';

const sec = (frames: number) => (frames / RATE).toFixed(8);
const flags = ['-hide_banner', '-nostdin', '-v', 'error', '-nostats'];
const input = (file: string, demuxer: string) => ['-f', demuxer, '-protocol_whitelist', 'file', '-i', 'file:' + file];
export type VideoInput = {
  runtime: MediaToolRunner; path: string; info: MediaInfo; video: VideoStreamInfo; project: VideoProject;
  offset: number; delays: Map<number, number>; signal: AbortSignal;
};

async function run(runtime: MediaToolRunner, tool: 'ffprobe' | 'ffmpeg', args: string[], signal: AbortSignal,
  stdoutMaxBytes = 65536, timeoutMs = 60000) {
  signal.throwIfAborted();
  const result = await runtime.run(tool, args, { signal, timeoutMs, stdoutMaxBytes, stderrMaxBytes: 128 * 1024 });
  if (result.status !== 'closed' || result.exitCode !== 0 || result.outputExceeded || result.aborted || result.timedOut)
    throw new Error('Video processing failed');
  return result.stdout;
}

// Packet PTS in display order, never nominal fps * time. Keep only numbers after parsing.
// An incomplete index must not be used for seeking or preview/export comparison.
export async function indexVideo(runtime: MediaToolRunner, file: string, info: MediaInfo, signal: AbortSignal) {
  const video = info.video.find(v => v.index === info.primaryVideoIndex);
  if (!video || !video.width || !video.height) throw new Error('No video');
  const bytes = await run(runtime, 'ffprobe', ['-v', 'error', '-select_streams', String(video.index),
    '-show_packets', '-show_entries', 'packet=pts_time,dts_time,duration_time,flags', '-of', 'csv=p=0',
    ...input(file, info.container.demuxer)], signal, 48 * 1024 * 1024, 180000);
  const positions: number[] = [];
  const keyDts = new Map<number, number>();
  const unsafe = new Set<number>();
  let last = -Infinity, first = Infinity, tail = 0;
  for (let at = 0; at < bytes.length;) {
    const eol = bytes.indexOf(10, at);
    const end = eol === -1 ? bytes.length : eol;
    const [pts, dts, delta, attrs] = bytes.toString('utf8', at, end).trim().split(',', 4);
    at = end + 1;
    if (!attrs || attrs.includes('D')) continue;
    const frame = Math.round(Number(pts) * RATE);
    if (!Number.isSafeInteger(frame)) throw new Error('Missing presentation time');
    positions.push(frame);
    first = Math.min(first, frame);
    if (frame > last) { last = frame; tail = Math.round(Number(delta) * RATE); }
    if (attrs.includes('K')) {
      const decode = Math.round(Number(dts) * RATE);
      if (frame < last || !Number.isSafeInteger(decode) || decode > frame) unsafe.add(frame);
      keyDts.set(frame, decode);
    }
  }
  if (!positions.length) throw new Error('No timestamps');
  // Packets arrive in decode order. A later packet displayed before a keyframe
  // depends on the preceding GOP, so neither side of that cut is self-contained.
  let earliest = Infinity;
  for (let i = positions.length - 1; i >= 0; i--) {
    const pts = positions[i];
    if (keyDts.has(pts) && earliest < pts) unsafe.add(pts);
    earliest = Math.min(earliest, pts);
  }
  const frames = Float64Array.from(positions, n => n - first).sort();
  for (let i = 1; i < frames.length; i++) if (frames[i] <= frames[i - 1]) throw new Error('Ambiguous timestamps');
  const total = last - first + (tail > 0 ? tail : Math.max(1, Math.round((video.durationUs ?? info.durationUs ?? 0) * RATE / 1e6) - (last - first)));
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

export type Render = { parts: Span[]; audio: number | null; mode: Mode; quality: 'high' | 'standard'; look?: Look; size?: Size; name?: string };
export function videoArgs(source: VideoInput, render: Render, preview: boolean) {
  const { video, path, info, project, offset } = source;
  const { parts, audio, mode, look = PLAIN } = render;
  const args = [...flags, '-n'];
  if (mode === 'copy') {
    const p = parts[0];
    const stop = p.end - (source.delays.get(p.end) ?? 0);
    args.push('-ss', sec(p.start + offset), ...input(path, info.container.demuxer), '-t', sec(stop - p.start), '-map', '0:' + video.index);
    if (audio !== null) args.push('-map', '0:' + audio);
    args.push('-c', 'copy');
  } else {
    const filters: string[] = [];
    const videos: string[] = [], audios: string[] = [];
    for (const [i, clip] of timeline(parts).entries()) {
      const p = clip.source;
      // Seek slightly early, within the same display-frame interval, to avoid a microsecond rounding up.
      args.push('-threads', '2', '-ss', sec(Math.max(0, p.start + offset - 2)), '-t', sec(length(p) + 2), ...input(path, info.container.demuxer));
      const count = lowerBound(project.frames, p.end) - lowerBound(project.frames, p.start);
      filters.push('[' + i + ':' + video.index + ']trim=end_frame=' + count + ',settb=1/48000,setpts=PTS-STARTPTS+' + clip.start + '[v' + i + ']');
      videos.push('[v' + i + ']');
      if (audio !== null) {
        filters.push('[' + i + ':' + audio + ']aresample=48000:async=1:first_pts=0,apad,atrim=end_sample=' +
          length(p) + ',asetpts=PTS-STARTPTS[a' + i + ']');
        audios.push('[a' + i + ']');
      }
    }
    // Explicit presentation offsets avoid accumulating a nominal last-frame duration at VFR joins.
    const join = parts.length > 1 ? 'interleave=n=' + parts.length + ':duration=longest,' : '';
    const size = outputSize(look, project, render.size);
    const whole = outputSize(look, project);
    // The page crops, turns and speeds up what it plays by itself, so that changing them needs no new preview.
    const speed = preview ? 100 : look.speed;
    const changes = preview ? ['scale=854:480:force_original_aspect_ratio=decrease:force_divisible_by=2'] : [
      // Joining clips leaves the times in microseconds.
      ...speed === 100 ? [] : [`settb=1/${RATE},setpts=trunc(PTS*100/${speed})`],
      ...speed > 100 ? [`select=isnan(prev_selected_pts)+gte(pts-prev_selected_pts\\,${CLOSEST})`] : [],
      ...pictureFilters(look), ...size.width === whole.width && size.height === whole.height ? [] : [`scale=${size.width}:${size.height}:flags=lanczos`],
    ];
    const mac = process.platform === 'darwin';
    const pixels = mac ? 'nv12' : 'yuv420p';
    filters.push(videos.join('') + join + changes.join(',') + ',format=' + pixels + '[v]');
    const saved = savedFrames(project.frames, parts, speed);
    const sound = [
      ...audios.length > 1 ? ['concat=n=' + parts.length + ':v=0:a=1'] : [],
      ...look.volume === 100 ? [] : ['volume=' + look.volume / 100, ...look.volume > 100 ? ['alimiter=limit=0.97:level=0:latency=1'] : []],
      ...speed === 100 ? [] : ['atempo=' + speed / 100, 'apad', 'atrim=end_sample=' + saved.total],
    ];
    if (sound.length && audio !== null) filters.push(audios.join('') + sound.join(',') + '[a]');
    args.push('-filter_complex', filters.join(';'), '-map', '[v]');
    if (audio !== null) args.push('-map', sound.length ? '[a]' : '[a0]', '-c:a', 'aac', '-b:a', '192k');
    const bitrate = Math.round(Math.max(500000, Math.min(80000000, size.width * size.height * Math.min(look.speed > 100 ? 60 : Infinity, project.fps * speed / 100) * (render.quality === 'high' ? 0.20 : 0.10))));
    args.push('-bsf:v', 'setts=duration=' + (saved.total - saved.times[saved.times.length - 1]));
    args.push('-c:v', mac ? 'h264_videotoolbox' : 'libopenh264');
    if (mac) args.push('-bf', '0');
    args.push('-b:v', preview ? '1200000' : String(bitrate), '-g', String(Math.max(1, Math.round(project.fps * 2))),
      '-pix_fmt', pixels, '-fps_mode:v', 'passthrough', '-enc_time_base:v', '1:48000');
  }
  args.push('-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn', '-movflags', '+faststart', '-f', 'mp4');
  return args;
}

export async function previewVideo(source: VideoInput, render: Render, root: string) {
  const temp = path.join(root, randomUUID() + '.mp4');
  try {
    await run(source.runtime, 'ffmpeg', [...videoArgs(source, render, true), '-fs', '16777216', 'file:' + temp], source.signal);
    if ((await lstat(temp)).size >= 16777216) throw new Error('Preview too large');
    return new Uint8Array(await readFile(temp));
  } finally { await rm(temp, { force: true }).catch(() => undefined); }
}

export async function verifyOutput(source: VideoInput, render: Render, file: string, prober: MediaProber) {
  const result = await prober.probe(file);
  if (!result.ok || result.info.video.length !== 1 || result.info.audio.length !== (render.audio === null ? 0 : 1)) throw new Error('Missing stream');
  const actual = await indexVideo(source.runtime, file, result.info, source.signal);
  const { times, total } = savedFrames(source.project.frames, render.parts, render.look?.speed ?? 100);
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
  verify: () => Promise<void>, job: VideoJob) {
  const { signal, runtime, project } = source;
  const temp = await mkdtemp(path.join(directory, '.fusionkit-cut-'));
  const staged: { file: string; suffix: string }[] = [];
  const scratch: string[] = [];
  const base = path.parse(source.path).name + '-裁剪';
  try {
    for (const [i, render] of renders.entries()) {
      await verify();
      signal.throwIfAborted();
      const suffix = renders.length > 1 ? pieceSuffix(base, i, renders.length, render.name ?? '') : '';
      const file = path.join(temp, i + '.mp4');
      scratch.push(file);
      const seconds = duration(render.parts) / RATE * Math.max(1, 100 / (render.look?.speed ?? 100));
      await run(runtime, 'ffmpeg', [...videoArgs(source, render, false), 'file:' + file], signal, 65536, Math.min(LOCAL_SUBTITLE_MEDIA_PROCESS_POLICY.maxTimeoutMs, Math.max(120000, Math.ceil(seconds * 20000))));
      await verifyOutput(source, render, file, prober);
      staged.push({ file, suffix: suffix + '.mp4' });
      if (project.captions) {
        const text = mappedFiles(project.captions, render.parts, render.look?.speed);
        for (const [ext, content] of [['.srt', text.srt], ['.map.json', text.mapping]]) {
          if (!content) continue;
          const side = path.join(temp, i + ext);
          scratch.push(side);
          await writeFile(side, content, { flag: 'wx' });
          staged.push({ file: side, suffix: suffix + ext });
        }
      }
      job.progress = Math.round((i + 1) * 95 / renders.length);
    }
    await verify();
    return await publishGroup(directory, base, staged, signal);
  } finally {
    await Promise.allSettled(scratch.map(file => rm(file, { force: true })));
    await rmdir(temp).catch(() => undefined);
  }
}
