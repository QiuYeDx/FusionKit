import { randomUUID } from 'node:crypto';
import { copyFile, link, lstat, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { duration, length, RATE, timeline, type Span } from '../../../src/audio-editor/timeline';
import type { MediaInfo, VideoStreamInfo } from '../../../src/media-converter/contract';
import { lowerBound, mappedFiles, type Index, type Mode } from '../../../src/media-editing/timeline';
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
    if (attrs.includes('K')) keyDts.set(frame, Math.round(Number(dts) * RATE));
  }
  if (!positions.length) throw new Error('No timestamps');
  const frames = Float64Array.from(positions, n => n - first).sort();
  for (let i = 1; i < frames.length; i++) if (frames[i] <= frames[i - 1]) throw new Error('Ambiguous timestamps');
  const total = last - first + (tail > 0 ? tail : Math.max(1, Math.round((video.durationUs ?? info.durationUs ?? 0) * RATE / 1e6) - (last - first)));
  const ticks = new Float64Array(frames.length + 1);
  ticks.set(frames);
  ticks[frames.length] = total;
  const keys = Array.from(keyDts.keys(), n => n - first).sort((a, b) => a - b);
  const delays = new Map(keys.map(key => [key, Math.max(0, first + key - (keyDts.get(first + key) ?? 0)) || 0]));
  const offset = Math.max(0, first - Math.round((info.startTimeUs ?? 0) * RATE / 1e6));
  return { video, frames: ticks, keys, delays, offset, total };
}

export function validBoundaries(index: Index, parts: Span[]) {
  return parts.every(p => [p.start, p.end].every(n => index.frames[lowerBound(index.frames, n)] === n));
}

export async function picture(source: VideoInput, at: number, small: boolean) {
  const { video, path, info, runtime, signal, offset } = source;
  const size = small ? '200:112' : '854:480';
  const bytes = await run(runtime, 'ffmpeg', [...flags, '-ss', sec(Math.max(0, at + offset - 2)),
    ...input(path, info.container.demuxer), '-map', '0:' + video.index, '-an', '-frames:v', '1',
    '-vf', 'scale=' + size + ':force_original_aspect_ratio=decrease:force_divisible_by=2', '-c:v', 'mjpeg',
    '-q:v', small ? '6' : '3', '-f', 'image2pipe', 'pipe:1'], signal, 4 * 1024 * 1024);
  if (!bytes.length) throw new Error('Frame missing');
  return 'data:image/jpeg;base64,' + bytes.toString('base64');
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

type Render = { parts: Span[]; audio: number | null; mode: Mode; quality: 'high' | 'standard' };
export function videoArgs(source: VideoInput, render: Render, preview: boolean) {
  const { video, path, info, project, offset } = source;
  const { parts, audio, mode } = render;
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
    const scale = preview ? 'scale=854:480:force_original_aspect_ratio=decrease:force_divisible_by=2' : 'pad=ceil(iw/2)*2:ceil(ih/2)*2';
    const mac = process.platform === 'darwin';
    const pixels = mac ? 'nv12' : 'yuv420p';
    filters.push(videos.join('') + join + scale + ',format=' + pixels + '[v]');
    if (audios.length > 1) filters.push(audios.join('') + 'concat=n=' + parts.length + ':v=0:a=1[a]');
    args.push('-filter_complex', filters.join(';'), '-map', '[v]');
    if (audio !== null) args.push('-map', audios.length > 1 ? '[a]' : '[a0]', '-c:a', 'aac', '-b:a', '192k');
    const bitrate = Math.round(Math.max(500000, Math.min(80000000, video.width * video.height * project.fps * (render.quality === 'high' ? 0.20 : 0.10))));
    const end = parts[parts.length - 1].end;
    const lastDuration = end - project.frames[lowerBound(project.frames, end) - 1];
    args.push('-bsf:v', 'setts=duration=' + lastDuration);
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
  const expected = source.project.frames;
  let count = 0;
  for (const clip of timeline(render.parts)) {
    for (let i = lowerBound(expected, clip.source.start); i < expected.length && expected[i] < clip.source.end; i++) {
      const pts = expected[i] - clip.source.start + clip.start;
      if (count >= actual.frames.length - 1 || Math.abs(actual.frames[count++] - pts) > RATE * 0.002) throw new Error('Unexpected frame timing');
    }
  }
  const total = duration(render.parts);
  if (count !== actual.frames.length - 1 || actual.offset > RATE * 0.05 ||
    Math.abs(actual.total - total) > RATE * 0.003) throw new Error('Unexpected length');
  if (render.audio !== null && Math.abs((result.info.audio[0].durationUs ?? 0) / 1e6 - total / RATE) > 0.15) throw new Error('Audio mismatch');
}

// Exclusive creation protects existing videos and subtitle sidecars, including on a naming race.
async function publish(staged: string, destination: string) {
  try { await link(staged, destination); }
  catch (e) {
    if (!['EPERM', 'EXDEV', 'ENOTSUP', 'ENOSYS', 'EINVAL'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    await copyFile(staged, destination, constants.COPYFILE_EXCL);
  }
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
      const suffix = renders.length > 1 ? '-' + String(i + 1).padStart(2, '0') : '';
      const file = path.join(temp, i + '.mp4');
      scratch.push(file);
      const seconds = duration(render.parts) / RATE;
      await run(runtime, 'ffmpeg', [...videoArgs(source, render, false), 'file:' + file], signal, 65536, Math.min(LOCAL_SUBTITLE_MEDIA_PROCESS_POLICY.maxTimeoutMs, Math.max(120000, Math.ceil(seconds * 20000))));
      await verifyOutput(source, render, file, prober);
      staged.push({ file, suffix: suffix + '.mp4' });
      if (project.captions) {
        const text = mappedFiles(project.captions, render.parts);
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
    for (let n = 0; n < 1000; n++) {
      signal.throwIfAborted();
      const prefix = base + (n ? ' (' + n + ')' : '');
      const created: string[] = [];
      try {
        for (const part of staged) {
          const dest = path.join(directory, prefix + part.suffix);
          await publish(part.file, dest);
          created.push(dest);
        }
        return created;
      } catch (error) {
        await Promise.all(created.map(file => rm(file, { force: true })));
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    throw new Error('No free name');
  } finally {
    await Promise.allSettled(scratch.map(file => rm(file, { force: true })));
    await rmdir(temp).catch(() => undefined);
  }
}
