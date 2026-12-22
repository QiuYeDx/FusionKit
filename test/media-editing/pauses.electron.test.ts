import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { BUNDLED_FFPROBE, MEDIA_TOOLS_HOST, hasHorizontalOverflow, launchMediaApp, makeMedia, setAppearance, setWindowSize, settle, stubDialogs } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';
describe.runIf(enabled)('long pauses of a video in Electron', () => {
  it('finds them, plays one as it will be, cuts them all to frames and saves one file', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'pauses-');
    // Two seconds of speech and one and a half of nothing, forty times: more cuts than the 32 clips there used to be.
    const file = await makeMedia(run, '讲解.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=140', '-f', 'lavfi', '-i',
      'aevalsrc=0.002*sin(2*PI*90*t)+0.3*sin(2*PI*400*t)*lt(mod(t\\,3.5)\\,2):s=48000:d=140', '-c:v', FIXTURE_H264, '-b:v', '800k', '-g', '50', '-c:a', 'aac']);
    const media = await launchMediaApp({ run, size: { width: 1180, height: 880 } });
    const { page, app } = media;
    page.setDefaultTimeout(15000);
    const id = (name: string) => page.getByTestId(name);
    const shot = async (name: string) => { await settle(page); await page.screenshot({ path: path.join(run, name + '.png'), scale: 'css' }); };
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/trimmer' });
      await stubDialogs(app, { files: [file] });
      await id('trim-picker').getByRole('button').click();
      await id('trim-frame').waitFor({ timeout: 30000 });
      await id('pause-find').click();
      await expect.poll(() => id('pause-summary').innerText(), { timeout: 15000 }).toMatch(/找到 (39|40) 处/);
      await shot('found');
      await id('pause-row').nth(1).getByTestId('pause-hear').click();
      const first = await id('editor-start').inputValue();
      expect(first).toMatch(/^00:05\.[67]/);
      await page.waitForFunction(() => (document.querySelector('[data-testid=trim-video]') as HTMLVideoElement)?.currentTime > 0.2);
      // It plays over the gap: the playhead jumps to what follows the pause.
      await expect.poll(() => id('editor-cursor').innerText(), { timeout: 8000 }).toMatch(/^00:0[78]\./);
      await id('trim-video').waitFor({ state: 'detached', timeout: 8000 });
      expect(await id('editor-duration').innerText()).toBe('02:20.000');
      await id('pause-apply').click();
      await id('pause-none').waitFor();
      const [minutes, seconds] = (await id('editor-duration').innerText()).split(':').map(Number);
      const kept = minutes * 60 + seconds;
      // 40 × (2 + 0.3) s; a pause at the very end keeps 0.3 s too.
      expect(kept).toBeGreaterThan(90);
      expect(kept).toBeLessThan(94);
      expect(await id('editor-clip').count()).toBe(0);
      const project = await page.evaluate(async () => { const p = await window.videoTrimmer!.resume(); return p && p !== 'missing' ? { parts: p.edit.parts, frames: Array.from(p.frames) } : null; });
      expect(project!.parts.length).toBeGreaterThan(32);
      expect(project!.parts.every(({ start, end }) => project!.frames.includes(start) && project!.frames.includes(end))).toBe(true);
      await id('trim-play').click();
      await page.waitForFunction(() => (document.querySelector('[data-testid=trim-video]') as HTMLVideoElement)?.currentTime > 1);
      await id('trim-play').click();
      await id('trim-export').click();
      const seen = new Set<number>();
      await expect.poll(async () => {
        const job = await page.evaluate(() => window.videoTrimmer!.status());
        if (job?.running) seen.add(job.progress);
        return job && !job.running ? job.failure ? 'failed' : job.files.join() : '';
      }, { timeout: 60000, interval: 120 }).toBe('讲解-裁剪.mp4');
      // The bar moves within a single file.
      expect(seen.size).toBeGreaterThan(3);
      const [video, audio] = JSON.parse(execFileSync(BUNDLED_FFPROBE, ['-v', 'error', '-show_streams', '-of', 'json', path.join(path.dirname(file), '讲解-裁剪.mp4')], { windowsHide: true, encoding: 'utf8' })).streams;
      expect(Number(video.duration)).toBeCloseTo(kept, 1);
      expect(Math.abs(Number(audio.duration) - kept)).toBeLessThan(0.1);
      await setWindowSize(media, { width: 790, height: 760 });
      await setAppearance(page, { theme: 'dark', language: 'en', route: '/tools/media/trimmer' });
      await id('pause-find').click();
      await id('pause-none').waitFor();
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await page.keyboard.press('Control+z');
      await shot('en');
      expect(media.errors).toEqual([]);
    } catch (e) {
      console.log(run, (await page.locator('body').innerText()).slice(-900), media.errors, media.mainLog.slice(-6));
      await page.screenshot({ path: path.join(run, 'failure.png') });
      throw e;
    } finally { await media.close(); }
  }, 150000);
});
