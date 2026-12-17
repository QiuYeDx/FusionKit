import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CUE_MEDIA_EXTENSIONS } from '../../src/subtitle-studio/cue-audio';

/**
 * Every extension offered for transcription, decoded by the ffmpeg that ships with it. Set
 * FUSIONKIT_TRANSCRIPTION_FFMPEG_DIR to the folder of that ffmpeg and ffprobe (the `bin` folder of
 * build-ffmpeg-macos-arm64.mjs); the samples come from the media tools' complete ffmpeg.
 */
const run = promisify(execFile);
const directory = process.env.FUSIONKIT_TRANSCRIPTION_FFMPEG_DIR;
const encoder = path.join(process.cwd(), 'build', 'media-tools-resources', 'media-tools', 'ffmpeg');
const video = (codec: string, ...audio: string[]) => ['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=25:duration=3', '-map', '1:v', '-map', '0:a', '-c:v', codec, ...audio];

/** Encoder arguments by file name, where the extension's own defaults are not what such files hold. */
const SAMPLES: Record<string, string[]> = {
  mp4: video('mpeg4', '-c:a', 'aac'), m4v: video('mpeg4', '-c:a', 'aac', '-f', 'mp4'), f4v: video('mpeg4', '-c:a', 'aac', '-f', 'mp4'),
  mkv: video('mpeg4', '-c:a', 'libopus'), webm: video('libsvtav1', '-c:a', 'libopus'), mov: video('mpeg4', '-c:a', 'pcm_s16le'),
  avi: video('mpeg4', '-c:a', 'libmp3lame'), wmv: video('wmv2', '-c:a', 'wmav2'), asf: video('wmv2', '-c:a', 'wmav2'),
  flv: video('flv1', '-c:a', 'libmp3lame', '-ar', '44100'), '3gp': video('mpeg4', '-c:a', 'aac'), '3g2': video('mpeg4', '-c:a', 'aac'),
  ts: video('mpeg2video', '-c:a', 'ac3'), mts: video('mpeg2video', '-c:a', 'ac3', '-f', 'mpegts'), m2ts: video('mpeg2video', '-c:a', 'aac', '-f', 'mpegts'),
  mpg: video('mpeg1video', '-c:a', 'mp2'), mpeg: video('mpeg2video', '-c:a', 'mp2', '-f', 'mpeg'), vob: video('mpeg2video', '-c:a', 'ac3'),
  m4a: ['-c:a', 'aac'], m4b: ['-c:a', 'aac', '-f', 'mp4'], oga: ['-c:a', 'flac', '-f', 'ogg'], ogg: ['-c:a', 'libopus'], mka: ['-c:a', 'aac'],
  dts: ['-ac', '2', '-strict', '-2', '-c:a', 'dca'], wma: ['-c:a', 'wmav2'],
  // Other codecs common in these containers.
  'alac.m4a': ['-c:a', 'alac'], 'adpcm.wav': ['-c:a', 'adpcm_ms'], 'v1.wma': ['-c:a', 'wmav1'],
  'dts.mkv': video('mpeg4', '-ac', '2', '-strict', '-2', '-c:a', 'dca'), 'mp2.mkv': video('mpeg4', '-c:a', 'mp2'),
  'truehd.mkv': video('mpeg4', '-ac', '2', '-strict', '-2', '-c:a', 'truehd'), 'ac3.avi': video('mpeg4', '-c:a', 'ac3'), 'mp2.ts': video('mpeg2video', '-c:a', 'mp2'),
};
const names = [...CUE_MEDIA_EXTENSIONS.map(extension => `sample.${extension}`), ...Object.keys(SAMPLES).filter(name => name.includes('.'))];

describe.runIf(Boolean(directory) && existsSync(encoder))('media formats with the transcription ffmpeg', () => {
  let root: string;
  beforeAll(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'fk-formats-')); });
  afterAll(async () => { await rm(root, { recursive: true, force: true }); });

  it.each(names)('%s', async name => {
    const file = path.join(root, name);
    // The bundled ffmpeg cannot encode AMR: three seconds of 12.2 kbit/s frames of silence instead.
    if (name.endsWith('.amr')) await writeFile(file, Buffer.concat([Buffer.from('#!AMR\n'), ...Array.from({ length: 150 }, () => Buffer.concat([Buffer.from([0x3c]), Buffer.alloc(31)]))]));
    else await run(encoder, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=48000', ...(SAMPLES[name.replace('sample.', '')] ?? []), file]);
    const probe = await run(path.join(directory!, 'ffprobe'), ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index:format=duration', '-of', 'json', file]);
    const { streams, format } = JSON.parse(probe.stdout) as { streams: { index: number }[]; format: { duration: string } };
    expect(streams).toHaveLength(1);
    expect(Math.abs(Number(format.duration) - 3)).toBeLessThan(1);
    const output = path.join(root, `${name}.16k.wav`);
    // As MediaNormalizer decodes it.
    await run(path.join(directory!, 'ffmpeg'), ['-loglevel', 'error', '-nostdin', '-copyts', '-start_at_zero', '-i', file, '-map', `0:${streams[0].index}`, '-vn', '-sn', '-dn',
      '-af', 'aresample=async=1000:first_pts=0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', '-n', output]);
    expect(Math.abs((await stat(output)).size / 32_000 - 3)).toBeLessThan(0.3);
  }, 30_000);
});
