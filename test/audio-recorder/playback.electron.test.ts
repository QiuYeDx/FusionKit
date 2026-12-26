import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionStore } from '../../electron/main/audio-recorder/store';
import { recordingIdentity } from '../../electron/main/audio-recorder/ownership';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, hasHorizontalOverflow, launchMediaApp, lavfi, makeMedia, setAppearance, setWindowSize, settle } from '../media-converter/helpers/media-ui';

const route = '/tools/media/recorder';
const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_RECORDER_DUAL_E2E === '1' && process.env.FUSIONKIT_TEST_RECORDER_SOURCE === 'synthetic';

describe.runIf(enabled)('listening to recordings where they are listed', () => {
  it('plays, jumps, changes the speed, renames and goes quiet for a new recording', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-recorder'), 'playback-');
    const store = new SessionStore(path.join(run, 'profile', 'audio-recorder', 'sessions'));
    for (const [i, name] of ['访谈', '会议'].entries()) {
      const file = await makeMedia(run, name + '.m4a', [...lavfi.tone({ seconds: 90 }), '-c:a', 'aac']);
      await store.ensure('done-' + i);
      await store.write({ version: 1, id: 'done-' + i, createdAt: Date.now() - i * 60000, state: 'published', format: 'm4a', bitrateKbps: 192, sampleRate: 48000, channels: 2,
        identities: i === 0 ? { mix: await recordingIdentity(file) } : undefined,
        durationMs: 90000, baseName: name, outputDirectory: path.dirname(file), publishedPath: file, sizeBytes: (await stat(file)).size, failure: null, warning: null });
    }
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    const { page } = media;
    const id = (name: string) => page.getByTestId(name);
    page.setDefaultTimeout(12000);
    const sound = () => page.evaluate(() => { const audio = document.querySelector<HTMLAudioElement>('[data-testid=recording-player] audio'); return audio && { at: audio.currentTime, paused: audio.paused, rate: audio.playbackRate, length: audio.duration }; });
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      const first = id('recorder-item').filter({ hasText: '访谈' });
      // The second entry predates identity records. Playback and history removal still work.
      await id('recorder-item').filter({ hasText: '会议' }).getByTestId('recorder-item-more').click();
      await id('recorder-item-rename').waitFor();
      expect(await id('recorder-item-rename').isDisabled()).toBe(true);
      expect(await id('recorder-item-trash').isDisabled()).toBe(true);
      expect(await id('recorder-item-remove').isEnabled()).toBe(true);
      await page.keyboard.press('Escape');
      await id('recorder-item-rename').waitFor({ state: 'hidden' });
      await first.getByTestId('recorder-item-play').click();
      await expect.poll(async () => (await sound())?.at ?? 0).toBeGreaterThan(0.3);
      expect((await sound())!.length).toBeCloseTo(90, 0);
      const seek = (await id('recording-seek').boundingBox())!;
      await page.mouse.click(seek.x + seek.width / 2, seek.y + seek.height / 2);
      await expect.poll(async () => (await sound())!.at).toBeGreaterThan(43);
      expect(await id('recording-time').innerText()).toMatch(/^00:4[3-7]$/);
      await id('recording-speed').click();
      await page.getByRole('option', { name: '1.5×' }).click();
      expect((await sound())!.rate).toBe(1.5);
      await settle(page);
      await page.screenshot({ path: path.join(run, 'player.png'), scale: 'css' });
      // Another one takes over, at the speed that was chosen.
      await id('recorder-item').filter({ hasText: '会议' }).getByTestId('recorder-item-play').click();
      await expect.poll(async () => { const now = await sound(); return !!now && !now.paused && now.at < 5 && now.rate === 1.5; }).toBe(true);
      await expect.poll(() => id('recording-player').count()).toBe(1);

      await first.getByTestId('recorder-item-more').click();
      await id('recorder-item-rename').click();
      await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.testid)).toBe('recorder-name');
      await id('recorder-name').fill('会议');
      await id('recorder-name').press('Enter');
      await page.locator('[data-sonner-toast]', { hasText: '同名文件' }).waitFor();
      await id('recorder-name').fill('访谈: 张三');
      await settle(page); await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(run, 'rename.png'), scale: 'css' });
      await id('recorder-name').press('Enter');
      const renamed = id('recorder-item').filter({ hasText: '访谈 张三.m4a' });
      await renamed.waitFor();
      expect((await readdir(path.join(run, 'media'))).sort()).toEqual(['会议.m4a', '访谈 张三.m4a']);
      await renamed.getByTestId('recorder-item-play').click();
      await expect.poll(async () => (await sound())?.paused === false).toBe(true);

      // A recording would pick this up.
      await id('recorder-start').click();
      await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
      await expect.poll(async () => (await sound())?.paused).toBe(true);
      expect(await id('recording-toggle').isDisabled()).toBe(true);
      expect(await id('recorder-item').filter({ hasText: '会议' }).getByTestId('recorder-item-play').isDisabled()).toBe(true);
      await page.waitForTimeout(700);
      await id('recorder-stop').click();
      await setWindowSize(media, { width: 790, height: 700 });
      await setAppearance(page, { theme: 'dark', language: 'en', route });
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      await renamed.getByTestId('recorder-item-play').click();
      await id('recording-player').waitFor();
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await id('recording-player').scrollIntoViewIfNeeded();
      await settle(page);
      await page.screenshot({ path: path.join(run, 'narrow.png'), scale: 'css' });
      expect(media.errors).toEqual([]);
    } catch (error) {
      console.log(run, (await page.locator('body').innerText()).slice(0, 900), media.errors, media.mainLog.slice(-6));
      throw error;
    } finally { await media.close(); }
  }, 60000);
});
