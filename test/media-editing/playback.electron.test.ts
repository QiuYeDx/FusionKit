import path from 'node:path';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, dropFiles, launchMediaApp, lavfi, makeMedia, setAppearance } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';
import { fingerprint } from '../../electron/main/media-editing/files';
import { initialEdit, RATE } from '../../src/audio-editor/timeline';
import { mkdir, writeFile } from 'node:fs/promises';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';
const route = '/tools/media/trimmer';
const mode = (page: Page) => page.getByTestId('trim-frame').getAttribute('data-mode');

/** Follows what is on top while it plays: every frame shown, and how long the longest one stood. */
function follow(page: Page, seconds: number) {
  return page.evaluate(limit => new Promise<{ shown: number[]; longest: number; stops: number }>(resolve => {
    const box = document.querySelector('[data-testid=trim-stage]')!;
    const known = new WeakSet<HTMLVideoElement>();
    const shown: number[] = [];
    const began = performance.now();
    let last = began, longest = 0, stops = 0;
    const watch = (video: HTMLVideoElement) => {
      if (known.has(video)) return;
      known.add(video);
      const next: VideoFrameRequestCallback = (now, { mediaTime }) => {
        if (video.dataset.testid === 'trim-video') {
          longest = Math.max(longest, now - last);
          if (now - last > 120) stops++;
          last = now;
          shown.push(mediaTime);
        }
        video.requestVideoFrameCallback(next);
      };
      video.requestVideoFrameCallback(next);
    };
    const step = () => {
      box.querySelectorAll('video').forEach(watch);
      const over = !box.querySelector('[data-testid=trim-video]');
      if (over || performance.now() - began > limit * 1000) resolve({ shown, longest, stops }); else requestAnimationFrame(step);
    };
    step();
  }), seconds);
}

describe.runIf(enabled)('playing an edit straight from the file', () => {
  it('crosses cuts without a stop and keeps what was cut out out of sight', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'playback-');
    // The sound starts 0.72 s before the picture, and whole frames are far apart.
    const file = await makeMedia(run, 'cuts.mp4', ['-itsoffset', '0.7', ...lavfi.video({ seconds: 40 }), ...lavfi.tone({ seconds: 40 }), '-c:v', FIXTURE_H264, '-g', '125', '-b:v', '900k', '-c:a', 'aac']);
    const key = await fingerprint(file);
    const directory = path.join(run, 'profile', 'video-trimmer');
    // Kept: 1 s, then 0.4 s, then 1.2 s of every three seconds, from all over the file.
    const parts = Array.from({ length: 10 }, (_, i) => ({ start: i * 3 * RATE, end: Math.round((i * 3 + [1, 0.4, 1.2][i % 3]) * RATE) }));
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'last.json'), JSON.stringify({ path: file, key }));
    await writeFile(path.join(directory, key + '.json'), JSON.stringify({ version: 1, path: file, key, audio: 1, edit: { ...initialEdit(40 * RATE), selection: { start: 0, end: 0 }, parts } }));
    const media = await launchMediaApp({ run, size: { width: 1180, height: 900 } });
    const { page } = media;
    page.setDefaultTimeout(15000);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await page.getByTestId('trim-frame').waitFor();
      expect(await mode(page)).toBe('source');
      await page.waitForTimeout(800);
      await page.getByTestId('trim-play').click();
      const { shown, longest, stops } = await follow(page, 20);
      console.log('cuts', { frames: shown.length, longest: Math.round(longest), stops });
      const total = parts.reduce((sum, part) => sum + part.end - part.start, 0) / RATE;
      expect(shown.length).toBeGreaterThan(total * 25 * 0.85);
      const outside = shown.map(time => Math.round((time - 0.72) * RATE)).filter(at => !parts.some(part => at >= part.start - 96 && at < part.end));
      // On a busy machine a single picture may slip through before the change of places; never more.
      expect(outside.length).toBeLessThan(3);
      for (const at of outside) expect(parts.some(part => at >= part.end && at < part.end + RATE * 0.04)).toBe(true);
      for (const part of parts) expect(shown.some(time => (time - 0.72) * RATE >= part.start - 96 && (time - 0.72) * RATE < part.end)).toBe(true);
      expect(stops).toBeLessThan(3);
      expect(longest).toBeLessThan(250);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 60000);

  it('plays what the browser cannot decode from pieces, and picks the sound track', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'pieces-');
    const old = await makeMedia(run, 'old.mkv', [...lavfi.video({ seconds: 20 }), ...lavfi.tone({ seconds: 20 }), '-c:v', 'mpeg4', '-bf', '2', '-g', '50', '-c:a', 'ac3']);
    const mixed = await makeMedia(run, 'mixed.mov', [...lavfi.video({ seconds: 12 }), ...lavfi.tone({ seconds: 12 }), ...lavfi.tone({ seconds: 12, frequency: 880 }),
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', FIXTURE_H264, '-b:v', '600k', '-c:a:0', 'aac', '-c:a:1', 'alac']);
    const media = await launchMediaApp({ run, size: { width: 1180, height: 900 } });
    const { page } = media;
    const id = (name: string) => page.getByTestId(name);
    page.setDefaultTimeout(15000);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await dropFiles(page, '[data-testid=trim-picker]', [old]);
      await id('trim-frame').waitFor();
      expect(await mode(page)).toBe('pieces');
      await id('editor-start').fill('6'); await id('editor-start').press('Enter');
      // What stands there comes from the piece once it is made.
      await expect.poll(() => id('trim-frame').getAttribute('data-shown'), { timeout: 10000 }).toBe(String(6 * RATE));
      await id('trim-play').click();
      // Over the edge of a piece at eight seconds.
      await expect.poll(async () => (await id('editor-cursor').innerText()) > '00:09.500', { timeout: 12000 }).toBe(true);
      await id('trim-play').click();
      await dropFiles(page, '[data-testid=editor-timeline]', [mixed]);
      await page.getByText('mixed.mov', { exact: true }).first().waitFor();
      await expect.poll(() => mode(page).catch(() => ''), { timeout: 10000 }).toBe('source');
      await id('trim-audio').click();
      await page.getByRole('option').nth(1).click();
      // This track is one the browser has no decoder for.
      await expect.poll(() => mode(page), { timeout: 10000 }).toBe('pieces');
      await id('trim-audio').click();
      await page.getByRole('option').nth(0).click();
      await expect.poll(() => mode(page), { timeout: 10000 }).toBe('source');
      expect(media.errors).toEqual([]);
    } catch (error) {
      console.log(run, (await page.locator('body').innerText()).slice(-700), media.errors, media.mainLog.slice(-5));
      throw error;
    } finally { await media.close(); }
  }, 60000);
});
