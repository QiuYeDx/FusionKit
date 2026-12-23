import { execFile } from 'node:child_process';
import { mkdir, readdir, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { expect as uiExpect } from '@playwright/test';
import { mediaToolsDirectory } from '../../electron/main/media-converter/engine/media-tools';
import { MEDIA_CONVERTER_ROUTE } from '../../src/constants/router';
import { createMediaRun, describeMacMediaUi, launchMediaApp, openRoute, revealedFiles, setAppearance, shellCalls, shoot, stubDialogs } from './helpers/media-ui';

const run = promisify(execFile);

/** The whole way on a Mac, with its real encoders: `pnpm run pretest`, then FUSIONKIT_MEDIA_E2E=1. */
describeMacMediaUi('Media converter in Electron on a Mac', () => {
  it('is in the catalog, compresses with VideoToolbox and replaces through the Trash', async () => {
    const dir = await createMediaRun();
    const folder = path.join(dir, 'media');
    await mkdir(folder, { recursive: true });
    const clip = path.join(folder, '录屏 1.mov');
    await run(path.join(mediaToolsDirectory({ mode: 'development', appRoot: process.cwd() }), 'ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=4', '-f', 'lavfi', '-i', 'sine=d=4',
      '-c:v', 'h264_videotoolbox', '-b:v', '20M', '-pix_fmt', 'nv12', '-c:a', 'aac', clip]);
    const media = await launchMediaApp({ run: dir, switches: { reveal: 'record' }, size: { width: 1180, height: 780 } });
    try {
      const { page, app } = media;
      const id = (name: string) => page.getByTestId(name);
      await stubDialogs(app, { files: [clip] });
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools' });
      await uiExpect(page.getByRole('heading', { name: '音视频转换' })).toBeVisible();
      await setAppearance(page, { theme: 'light', language: 'zh', route: MEDIA_CONVERTER_ROUTE });
      await uiExpect(id('media-engine-status')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
      await uiExpect(id('media-engine-badge')).toHaveText('Apple VideoToolbox');
      // No Mac encodes AV1 in hardware, so there is no switch that could never be turned on.
      await uiExpect(page.getByText('使用显卡加速')).toHaveCount(0);

      // A whole folder from the menu; one without media says so.
      const empty = path.join(folder, '空文件夹');
      await mkdir(empty);
      const pick = async (directory: string) => {
        await stubDialogs(app, { directory });
        await id('media-upload-filter').click();
        await id('media-upload-filter-folder').click();
        await uiExpect(id('media-upload-filter-menu')).toHaveCount(0);
      };
      await pick(empty);
      await uiExpect(id('media-add-notice-folder_not_supported')).toHaveText('「空文件夹」里没有音视频文件。');
      await rmdir(empty);
      await pick(folder);
      await uiExpect(id('media-queue-row')).toHaveCount(1);
      await uiExpect(id('media-add-notice')).toHaveCount(0);
      await id('media-upload-filter').click();
      await shoot(page, dir, '0-folder-menu');
      await page.keyboard.press('Escape');
      await id('media-row-remove').click();
      await uiExpect(id('media-queue-row')).toHaveCount(0);
      await stubDialogs(app, { files: [clip] });

      const start = async () => {
        await id('media-start-all').click();
        await uiExpect(id('media-queue-row').first()).toContainText('已完成', { timeout: 60_000 });
      };
      await page.getByRole('button', { name: '选择文件', exact: true }).click();
      await uiExpect(id('media-queue-row')).toHaveCount(1);
      await uiExpect(id('media-queue-row')).toContainText('Apple VideoToolbox HEVC');
      await start();
      await shoot(page, dir, '1-done');
      const output = path.join(folder, '录屏 1-compressed.mp4');
      expect((await stat(output)).size).toBeLessThan((await stat(clip)).size);
      expect((await readdir(folder)).sort()).toEqual(['录屏 1-compressed.mp4', '录屏 1.mov'].sort());
      await id('media-row-reveal').first().click();
      await uiExpect.poll(() => revealedFiles(media)).toEqual(['录屏 1-compressed.mp4']);

      // Nothing is left to start; the result plays, and the file can go again with other settings.
      await uiExpect(id('media-start-all')).toBeDisabled();
      await id('media-row-open').first().click();
      await uiExpect.poll(async () => (await shellCalls(app)).filter(call => call.kind === 'openPath').map(call => path.basename(call.target))).toEqual(['录屏 1-compressed.mp4']);
      const more = async (action: string) => { await id('media-row-more').first().click(); await id('media-row-' + action).click(); };
      await more('again');
      await uiExpect(id('media-row-more')).toHaveCount(0);
      await page.getByRole('radio', { name: '提取音频' }).click();
      await uiExpect(id('media-start-all')).toBeEnabled();
      await start();
      expect((await readdir(folder)).sort()).toEqual(['录屏 1-compressed.mp4', '录屏 1.m4a', '录屏 1.mov'].sort());
      // The sound goes on to the audio editor.
      await more('edit');
      await uiExpect.poll(() => page.url()).toContain('/tools/media/editor');
      await uiExpect(page.getByText('录屏 1.m4a', { exact: true }).first()).toBeVisible();
      await openRoute(page, MEDIA_CONVERTER_ROUTE);
      await more('again');
      await page.getByRole('radio', { name: '压缩视频' }).click();
      await uiExpect(id('media-queue-row')).toContainText('Apple VideoToolbox HEVC');
      await start();

      await more('edit');
      await uiExpect.poll(() => page.url()).toContain('/tools/media/trimmer');
      await uiExpect(page.getByText('录屏 1-compressed (1).mp4', { exact: true }).first()).toBeVisible();
      await openRoute(page, MEDIA_CONVERTER_ROUTE);
      await more('transcribe');
      await uiExpect.poll(() => page.url()).toContain('view=transcription');
      await uiExpect(page.getByText('录屏 1-compressed (1).mp4').first()).toBeVisible();
      await openRoute(page, MEDIA_CONVERTER_ROUTE);

      // The same moment of both files, one over the other.
      await id('media-row-compare').click();
      await uiExpect(id('media-compare-stage')).toHaveAttribute('data-at', /\d+/, { timeout: 15_000 });
      const pictures = () => page.evaluate(() => Array.from(document.querySelectorAll<HTMLImageElement>('[data-testid=media-compare-stage] img')).map(image => {
        const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 36;
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0, 64, 36);
        return { width: image.naturalWidth, pixels: Array.from(context.getImageData(0, 0, 64, 36).data) };
      }));
      const [saved, source] = await pictures();
      expect([saved.width, source.width]).toEqual([1280, 1280]);
      // One frame off and the moving parts of the pattern would differ far more.
      expect(saved.pixels.reduce((sum, value, i) => sum + Math.abs(value - source.pixels[i]), 0) / saved.pixels.length).toBeLessThan(4);
      const line = id('media-compare-line');
      const stage = (await id('media-compare-stage').boundingBox())!;
      await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height * 0.7);
      await page.mouse.down();
      await page.mouse.move(stage.x + stage.width * 0.25, stage.y + stage.height * 0.7, { steps: 5 });
      await page.mouse.up();
      expect(Number(await line.getAttribute('aria-valuenow'))).toBe(25);
      await line.press('ArrowRight');
      expect(Number(await line.getAttribute('aria-valuenow'))).toBe(27);
      await page.waitForTimeout(400);
      await shoot(page, dir, '1b-compare');
      const before = await id('media-compare-stage').getAttribute('data-at');
      await id('media-compare-time').focus();
      await page.keyboard.press('End');
      await uiExpect(id('media-compare-stage')).not.toHaveAttribute('data-at', before!, { timeout: 15_000 });
      await id('media-compare-zoom-4').click();
      await shoot(page, dir, '1c-compare-zoom');
      await page.keyboard.press('Escape');
      await uiExpect(id('media-compare')).toHaveCount(0);

      // Overwriting: the words are a Mac's, and the old file goes to the Trash after a confirmation.
      await page.getByText('输出与性能').click();
      await page.getByRole('radio', { name: '覆盖' }).or(page.getByRole('button', { name: '覆盖' })).first().click();
      await uiExpect(id('media-overwrite-warning')).toContainText('废纸篓');
      await id('media-row-remove').first().click();
      await page.getByRole('button', { name: '选择文件', exact: true }).click();
      await uiExpect(id('media-queue-row')).toContainText('Apple VideoToolbox HEVC');
      await id('media-start-all').click();
      await uiExpect(id('media-confirm-replace')).toContainText('移到废纸篓：录屏 1-compressed.mp4');
      await shoot(page, dir, '2-confirm');
      await id('media-confirm-start').click();
      await uiExpect(id('media-queue-row').first()).toContainText('已完成', { timeout: 60_000 });
      expect((await shellCalls(app)).filter(call => call.kind === 'trashItem').map(call => path.basename(call.target))).toEqual(['录屏 1-compressed.mp4']);
      expect((await readdir(folder)).filter(name => name.endsWith('.partial'))).toEqual([]);
      expect(media.errors).toEqual([]);
      expect(media.mainLog.filter(line => /ffmpeg warned|could not/i.test(line))).toEqual([]);
    } finally { await media.close(); }
  }, 180_000);
});
