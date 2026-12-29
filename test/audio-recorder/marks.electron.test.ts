import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, hasHorizontalOverflow, launchMediaApp, setAppearance, setWindowSize, settle, stubDialogs } from '../media-converter/helpers/media-ui';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_RECORDER_DUAL_E2E === '1' && process.env.FUSIONKIT_TEST_RECORDER_SOURCE === 'synthetic';

describe.runIf(enabled)('marks set while recording', () => {
  it('shows them with the recording, jumps to them and carries them into the audio editor', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-recorder'), 'marks-');
    const output = path.join(run, 'out');
    await mkdir(output);
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    const { page, app } = media;
    const id = (name: string) => page.getByTestId(name);
    page.setDefaultTimeout(15000);
    const shot = (name: string) => page.screenshot({ path: path.join(run, name + '.png'), scale: 'css' });
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/recorder' });
      await stubDialogs(app, { directory: output });
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await id('recorder-start').click();
      await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
      await page.waitForTimeout(1500);
      await id('recorder-mark').click();
      await expect.poll(() => id('recorder-mark-count').innerText()).toBe('1');
      await page.waitForTimeout(1500);
      await id('recorder-mark').click();
      await expect.poll(() => id('recorder-mark-count').innerText()).toBe('2');
      await page.waitForTimeout(700);
      await shot('recording');
      await id('recorder-pause').click();
      expect(await id('recorder-mark').isDisabled()).toBe(true);
      await id('recorder-pause').click();
      await page.waitForTimeout(800);
      await id('recorder-stop').click();
      const item = id('recorder-item');
      await page.waitForSelector('[data-testid=recorder-item][data-status=done]');
      expect(await item.getByTestId('recorder-item-marks').innerText()).toBe('2 个标记');
      const marks = await page.evaluate(async () => {
        const answer = await window.audioRecorder!.getSnapshot();
        return answer.ok ? answer.value.recordings[0].marks! : [];
      });
      expect(marks).toHaveLength(2);
      expect(marks[0]).toBeGreaterThan(1000);
      expect(marks[1] - marks[0]).toBeGreaterThan(1200);

      await item.getByTestId('recorder-item-play').click();
      const chips = id('recording-marks').getByRole('button');
      await chips.nth(1).click();
      await expect.poll(() => page.evaluate(() => document.querySelector<HTMLAudioElement>('[data-testid=recording-player] audio')!.currentTime * 1000)).toBeGreaterThanOrEqual(marks[1] - 1);
      await settle(page);
      await shot('player');

      await id('recording-edit-marks').click();
      await id('mark-name').fill('开场');
      await id('mark-time').fill('00:00.750');
      await id('mark-save').click();
      await expect.poll(() => chips.first().innerText()).toContain('开场');
      await item.getByTestId('recorder-item-edit').click();
      const flags = id('editor-flag');
      await expect.poll(() => flags.count()).toBe(2);
      expect(await flags.first().getAttribute('title')).toContain('开场');
      await flags.nth(1).click();
      const clock = (text: string) => text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) * 1000;
      expect(Math.abs(clock(await id('editor-cursor').innerText()) - marks[1])).toBeLessThan(2);
      await id('editor-split-marks').click();
      await expect.poll(() => id('editor-clip').count()).toBe(3);
      expect(await id('editor-split-marks').isDisabled()).toBe(true);
      await settle(page);
      await shot('editor');
      // What is cut away takes its mark along; reopening brings the rest back.
      await id('editor-clip').nth(1).click();
      await id('editor-delete').click();
      await expect.poll(() => flags.count()).toBe(1);
      await setAppearance(page, { theme: 'dark', language: 'en', route: '/tools/media/recorder' });
      await setWindowSize(media, { width: 790, height: 700 });
      await setAppearance(page, { theme: 'dark', language: 'en', route: '/tools/media/editor' });
      await expect.poll(() => flags.count()).toBe(1);
      await settle(page);
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await shot('editor-dark');
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 90000);
});
