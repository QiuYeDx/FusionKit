import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { BUNDLED_FFMPEG, MEDIA_TOOLS_HOST, dropFiles, launchMediaApp, lavfi, makeMedia, setAppearance } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';
import { fingerprint } from '../../electron/main/media-editing/files';
import { initialEdit, RATE } from '../../src/audio-editor/timeline';
import { mkdir, writeFile } from 'node:fs/promises';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';
const route = '/tools/media/trimmer';
const mode = (page: Page) => page.getByTestId('trim-frame').getAttribute('data-mode');

/** How far the treated sound is from the picture it plays with, in seconds; 9 if it does not play. */
const apart = (page: Page) => page.evaluate(() => {
  const video = document.querySelector<HTMLVideoElement>('[data-testid=trim-video]');
  const sound = video?.nextElementSibling as HTMLAudioElement | null;
  return !video || !sound || sound.paused || !sound.currentTime ? 9 : Math.abs(video.currentTime - sound.currentTime);
});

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
      // This track is one the browser has no decoder for: the picture stays, the sound comes through ffmpeg.
      await expect.poll(() => mode(page), { timeout: 10000 }).toBe('source');
      await page.waitForTimeout(600);
      await id('trim-play').click();
      await expect.poll(() => apart(page), { timeout: 8000 }).toBeLessThan(0.05);
      await page.waitForTimeout(1500);
      expect(await apart(page)).toBeLessThan(0.05);
      await id('trim-play').click();
      expect(media.errors).toEqual([]);
    } catch (error) {
      console.log(run, (await page.locator('body').innerText()).slice(-700), media.errors, media.mainLog.slice(-5));
      throw error;
    } finally { await media.close(); }
  }, 60000);

  it('takes the noise out and evens the volume, plays that in step with the picture and saves it', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'treated-');
    // Quiet speech, then loud, with a pause after every sentence, over a steady hiss.
    const speech = 'aevalsrc=(0.06*lt(t\\,20)+0.2*gte(t\\,20))*sin(2*PI*300*t)*lt(mod(t\\,4)\\,2.6):s=48000:d=40';
    const file = await makeMedia(run, 'talk.mp4', [...lavfi.video({ seconds: 40 }), '-f', 'lavfi', '-i', speech, '-f', 'lavfi', '-i', 'anoisesrc=d=40:a=0.004:r=48000:seed=4',
      '-filter_complex', '[1][2]amix=inputs=2:normalize=0[a]', '-map', '0:v', '-map', '[a]', '-c:v', FIXTURE_H264, '-b:v', '600k', '-c:a', 'aac', '-b:a', '192k']);
    const media = await launchMediaApp({ run, size: { width: 1180, height: 900 } });
    const { page } = media;
    const id = (name: string) => page.getByTestId(name);
    page.setDefaultTimeout(15000);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await dropFiles(page, '[data-testid=trim-picker]', [file]);
      await id('trim-frame').waitFor();
      await id('sound-denoise').click();
      await id('sound-sample').waitFor();
      await id('sound-leveling').click();
      await id('sound-loudness').waitFor();
      // A cut, so that the volume curve no longer matches the times of the source.
      await id('editor-start').fill('4'); await id('editor-start').press('Enter');
      await id('editor-end').fill('8'); await id('editor-end').press('Enter');
      await id('trim-delete').click();
      await id('sound-loudness').waitFor();
      await id('editor-start').fill('2'); await id('editor-start').press('Enter');
      await page.waitForTimeout(900);
      const began = Date.now();
      await id('trim-play').click();
      await expect.poll(() => apart(page), { timeout: 8000 }).toBeLessThan(0.05);
      console.log('treated sound after', Date.now() - began, 'ms');
      await page.keyboard.press('b');
      expect(await id('sound-original').getAttribute('aria-checked')).toBe('true');
      // Over the cut at 4 s, and still in step.
      await expect.poll(async () => (await id('editor-cursor').innerText()) > '00:05.500', { timeout: 9000 }).toBe(true);
      expect(await apart(page)).toBeLessThan(0.05);
      await page.keyboard.press('b');
      await id('trim-play').click();
      await id('sound-denoise').scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(run, 'sound.png'), scale: 'css' });
      await id('trim-export').click();
      await expect.poll(async () => { const job = await page.evaluate(() => window.videoTrimmer!.status()); return !!job && !job.running && (job.failure ? 'failed' : job.files.join()); }, { timeout: 30000 }).toBe('talk-裁剪.mp4');
      const read = (name: string, from: number, seconds: number) => {
        const pcm = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-ss', String(from), '-i', name, '-t', String(seconds), '-map', '0:a', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'], { windowsHide: true });
        let sum = 0;
        for (let i = 0; i + 1 < pcm.length; i += 2) sum += pcm.readInt16LE(i) ** 2;
        return 10 * Math.log10(sum / (pcm.length / 2) / 32768 ** 2 + 1e-12);
      };
      const saved = path.join(path.dirname(file), 'talk-裁剪.mp4');
      // In the file: speech some 10 dB apart. Saved: much closer, and the pauses quieter against the speech.
      const before = { quiet: read(file, 8.5, 1.5), loud: read(file, 32.5, 1.5), pause: read(file, 35, 0.7) };
      const after = { quiet: read(saved, 4.5, 1.5), loud: read(saved, 28.5, 1.5), pause: read(saved, 31, 0.7) };
      console.log('treated', before, after);
      expect(after.loud - after.quiet).toBeLessThan(before.loud - before.quiet - 4);
      expect(after.loud - after.pause).toBeGreaterThan(before.loud - before.pause + 8);
      await id('trim-copy').click();
      await id('trim-plan-issue').waitFor();
      expect(media.errors).toEqual([]);
    } catch (error) {
      console.log(run, (await page.locator('body').innerText()).slice(-700), media.errors, media.mainLog.slice(-5));
      throw error;
    } finally { await media.close(); }
  }, 90000);

  it('shows the picture under the pointer and saves a selection as a GIF', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'gif-');
    const file = await makeMedia(run, '演示.mp4', [...lavfi.video({ seconds: 80, size: '640x360' }), '-c:v', FIXTURE_H264, '-b:v', '900k', '-g', '50']);
    const media = await launchMediaApp({ run, size: { width: 1180, height: 900 } });
    const { page } = media;
    const id = (name: string) => page.getByTestId(name);
    page.setDefaultTimeout(15000);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await dropFiles(page, '[data-testid=trim-picker]', [file]);
      await id('trim-frame').waitFor();
      await page.waitForTimeout(800);
      const line = (await id('editor-timeline').boundingBox())!;
      const cursor = await id('editor-cursor').innerText();
      await page.mouse.move(line.x + line.width / 2, line.y + 50, { steps: 4 });
      await id('trim-hover').waitFor();
      expect(await id('trim-hover').innerText()).toMatch(/^00:(39|40)\./);
      await expect.poll(() => page.evaluate(() => { const card = document.querySelector<HTMLCanvasElement>('[data-testid=trim-hover] canvas')!; return Array.from(card.getContext('2d')!.getImageData(card.width / 2, card.height / 2, 40, 20).data).some((n, i) => i % 4 < 3 && n > 40); })).toBe(true);
      await page.screenshot({ path: path.join(run, 'hover.png'), scale: 'css' });
      expect(await id('editor-cursor').innerText()).toBe(cursor);
      await page.mouse.move(line.x + line.width / 2, line.y - 200);
      await id('trim-hover').waitFor({ state: 'detached' });
      // Fades: seen while it plays, on the timeline, and undone in one step.
      await id('trim-fade-in').click();
      await page.getByRole('option', { name: '2 秒' }).click();
      await id('editor-fadeIn').waitFor({ state: 'attached' });
      const dark = () => id('trim-fade').evaluate(node => Number((node as HTMLElement).style.opacity));
      expect(await dark()).toBe(0);
      await id('trim-play').click();
      await expect.poll(dark).toBeGreaterThan(0.5);
      await expect.poll(dark, { timeout: 5000 }).toBe(0);
      await id('trim-play').click();
      await page.screenshot({ path: path.join(run, 'fade.png'), scale: 'css' });
      await page.keyboard.press('Control+z');
      await expect.poll(() => id('trim-fade-in').innerText()).toBe('关闭');
      // The third to the fifth second at 4×: the player changes over by itself.
      await id('editor-start').fill('3'); await id('editor-start').press('Enter');
      await id('editor-end').fill('5'); await id('editor-end').press('Enter');
      await id('trim-pace').click();
      await page.getByRole('option', { name: '4×' }).click();
      expect(await id('editor-label').count()).toBe(1);
      expect(await id('trim-result').innerText()).toContain('1 段单独变速');
      await id('editor-start').fill('2'); await id('editor-start').press('Enter');
      expect(await id('trim-pace').innerText()).toBe('—');
      await id('editor-clear').click();
      await id('trim-play').click();
      const rate = () => page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid=trim-video]')?.playbackRate);
      await expect.poll(rate).toBe(1);
      await expect.poll(rate, { timeout: 5000 }).toBe(4);
      await expect.poll(rate, { timeout: 5000 }).toBe(1);
      expect(await id('editor-cursor').innerText()).toMatch(/^00:05/);
      await id('trim-play').click();
      await page.screenshot({ path: path.join(run, 'pace.png'), scale: 'css' });
      await id('trim-gif').click();
      // 80 seconds are too many.
      expect(await id('trim-plan-issue').innerText()).toContain('60 秒');
      expect(await id('trim-export').isDisabled()).toBe(true);
      await id('editor-start').fill('10'); await id('editor-start').press('Enter');
      await id('editor-end').fill('13'); await id('editor-end').press('Enter');
      await id('trim-scope').click();
      await page.getByRole('option').nth(1).click();
      expect(await id('trim-result').innerText()).toContain('480 × 270');
      expect(await id('trim-export').innerText()).toContain('00:03.000');
      await id('trim-result').scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(run, 'gif.png'), scale: 'css' });
      await id('trim-export').click();
      await expect.poll(async () => { const job = await page.evaluate(() => window.videoTrimmer!.status()); return !!job && !job.running && (job.failure ? 'failed' : job.files.join()); }, { timeout: 30000 }).toBe('演示-裁剪.gif');
      expect(media.errors).toEqual([]);
    } catch (error) {
      console.log(run, (await page.locator('body').innerText()).slice(-700), media.errors, media.mainLog.slice(-5));
      throw error;
    } finally { await media.close(); }
  }, 60000);
});
