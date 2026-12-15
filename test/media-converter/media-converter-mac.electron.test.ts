import { execFile } from 'node:child_process';
import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { expect as uiExpect } from '@playwright/test';
import { mediaToolsDirectory } from '../../electron/main/media-converter/engine/media-tools';
import { MEDIA_CONVERTER_ROUTE } from '../../src/constants/router';
import { createMediaRun, describeMacMediaUi, launchMediaApp, revealedFiles, setAppearance, shellCalls, shoot, stubDialogs } from './helpers/media-ui';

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
