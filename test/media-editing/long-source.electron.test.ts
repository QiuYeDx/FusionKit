import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { expect as uiExpect } from 'playwright/test';
import { createTestRun } from '../support/testRun';
import { BUNDLED_FFPROBE, MEDIA_TOOLS_HOST, dropFiles, launchMediaApp, lavfi, makeMedia, setAppearance, settle } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_MEDIA_ACCEPTANCE === '1';
const route = '/tools/media/trimmer';
const command = promisify(execFile);
type Stream = { codec_type: string; width?: number; height?: number; duration: string; start_time: string; nb_read_packets: string };

/** A separate readback of the saved MP4, independent of the UI's estimate and the export job. */
async function readback(file: string, seconds: number, rate: number) {
  const { stdout } = await command(BUNDLED_FFPROBE, ['-v', 'error', '-count_packets', '-show_streams', '-of', 'json', file],
    { windowsHide: true, timeout: 30000, encoding: 'utf8' });
  const { streams } = JSON.parse(stdout) as { streams: Stream[] };
  const video = streams.find(stream => stream.codec_type === 'video')!;
  const audio = streams.find(stream => stream.codec_type === 'audio')!;
  expect(Number(video.nb_read_packets)).toBe(seconds * rate);
  expect(video).toMatchObject({ width: 640, height: 360 });
  expect(Math.abs(Number(video.duration) - seconds)).toBeLessThan(0.01);
  expect(Math.abs(Number(audio.duration) - seconds)).toBeLessThan(0.15);
  expect(Math.abs(Number(video.start_time) - Number(audio.start_time))).toBeLessThan(0.1);
  return { bytes: (await stat(file)).size, frames: Number(video.nb_read_packets), video: video.duration, audio: audio.duration };
}

it.runIf(enabled)('cancels without replacing an open project and verifies late cuts in both qualities on a twelve-minute source', async () => {
  const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'long-acceptance-');
  const seed = await makeMedia(run, 'seed.mp4', [...lavfi.video({ seconds: 12, size: '640x360' }),
    '-c:v', FIXTURE_H264, '-b:v', '1400k', '-g', '75', '-an']);
  const file = await makeMedia(run, 'long.mp4', ['-stream_loop', '59', '-i', seed, ...lavfi.tone({ seconds: 720 }),
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', '-t', '720', '-movflags', '+faststart']);
  const media = await launchMediaApp({ run, size: { width: 1240, height: 920 } });
  const { page } = media;
  const id = (key: string) => page.getByTestId(key);
  const timings: Record<string, unknown> = {};
  // Observe only this test app. These KiB readings exclude the external FFmpeg children.
  const memory: Record<string, unknown> = {};
  const measure = async (step: string) => {
    memory[step] = await media.app.evaluate(({ app }) => app.getAppMetrics()
      .filter(entry => ['Browser', 'Tab'].includes(entry.type))
      .map(({ type, memory }) => ({ type, workingSetKiB: memory.workingSetSize, peakKiB: memory.peakWorkingSetSize })));
  };
  timings.memory = memory;
  page.setDefaultTimeout(30_000);
  try {
    await setAppearance(page, { theme: 'dark', language: 'zh', route });
    await dropFiles(page, '[data-testid=trim-picker]', [seed]);
    await uiExpect(id('editor-duration')).toHaveText('00:12.000', { timeout: 30_000 });
    await measure('before');
    const cancelled = await page.evaluate(async file => {
      const api = window.videoTrimmer!;
      const before = await api.resume();
      if (!before || before === 'missing') throw new Error('No initial project');
      const start = performance.now();
      const operation = api.open(file).then(() => false, () => true);
      const opening = await api.opening();
      if (opening) await api.cancelOpening(opening.id);
      const rejected = await operation;
      const after = await api.resume();
      return { stage: opening?.stage, issue: (await api.opening())?.issue, rejected,
        same: !!after && after !== 'missing' && after.id === before.id, elapsed: Math.round(performance.now() - start) };
    }, file);
    timings.cancelled = cancelled;
    expect(cancelled).toMatchObject({ issue: 'cancelled', rejected: true, same: true });
    for (const [source, duration, label] of [[file, '12:00.000', 'first'], [seed, '00:12.000', 'seed'], [file, '12:00.000', 'repeat']]) {
      const start = Date.now();
      await dropFiles(page, '[data-testid=editor-timeline]', [source]);
      await uiExpect(id('editor-duration')).toHaveText(duration, { timeout: 40_000 });
      timings[label] = Date.now() - start;
      await measure(label);
    }
    await id('trim-frame').waitFor();
    expect(await page.evaluate(async () => {
      const project = await window.videoTrimmer!.resume();
      return project && project !== 'missing' ? project.frames.length - 1 : 0;
    })).toBe(18_000);
    const mark = async (edge: string, at: number) => {
      await id('editor-' + edge).fill(String(at));
      await id('editor-' + edge).press('Enter');
    };
    await mark('start', 654);
    await mark('end', 684);
    await id('trim-preview').click();
    await page.waitForFunction(() => {
      const video = document.querySelector<HTMLVideoElement>('[data-testid=trim-video]');
      return video && !video.paused && video.currentTime > 654.15 && video.currentTime < 684;
    });
    await id('trim-play').click();
    await id('trim-exact').click();
    await id('trim-scope').click();
    await page.getByRole('option').nth(1).click();
    await uiExpect(id('export-preview')).toContainText('00:30.000');
    await settle(page);
    await page.screenshot({ path: path.join(run, 'late-selection.png'), scale: 'css' });
    for (const [index, name] of ['standard', 'high', 'bounded'].entries()) {
      await id('trim-quality').click();
      await page.getByRole('option').nth(index).click();
      if (index === 2) await id('trim-limit-mb').fill('3');
      await id('export-name').fill(name);
      const previous = (await page.evaluate(() => window.videoTrimmer!.status()))?.id;
      const start = Date.now();
      await id('trim-export').click();
      await expect.poll(async () => {
        const job = await page.evaluate(() => window.videoTrimmer!.status());
        return !!job && job.id !== previous && !job.running;
      }, { interval: 100, timeout: 120_000 }).toBe(true);
      const job = await page.evaluate(() => window.videoTrimmer!.status());
      expect(job?.problem).toBeUndefined();
      expect(job?.files).toEqual([name + '.mp4']);
      const elapsed = Date.now() - start;
      const saved = await readback(path.join(path.dirname(file), name + '.mp4'), 30, 25);
      timings[name] = { elapsed, corrected: !!job?.correcting, ...saved };
      await measure(name);
      if (index === 2) expect(saved.bytes).toBeLessThanOrEqual(3_000_000);
    }
    expect(media.errors).toEqual([]);
  } catch (error) {
    await page.screenshot({ path: path.join(run, 'failed.png'), scale: 'css' }).catch(() => undefined);
    throw error;
  } finally {
    try { await writeFile(path.join(run, 'timings.json'), JSON.stringify(timings, null, 2)); }
    finally { await media.close(); }
  }
}, 540_000);
