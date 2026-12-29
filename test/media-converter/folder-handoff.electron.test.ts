import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { expect as uiExpect } from 'playwright/test';
import {
  createMediaRun, dialogCalls, launchMediaApp, makeSample, openRoute, setAppearance, stubDialogs,
} from './helpers/media-ui';

const enabled = process.platform === 'win32' && process.env.FUSIONKIT_MEDIA_ACCEPTANCE === '1';

it.runIf(enabled)('picks a folder, opens a completed video in both tools and keeps it when extracting again', async () => {
  const run = await createMediaRun();
  const folder = path.join(run, '素材');
  const sub = path.join(folder, '子目录');
  await mkdir(sub, { recursive: true });
  await copyFile(await makeSample(run, 'h264-aac.mp4'), path.join(folder, '01.mp4'));
  await copyFile(await makeSample(run, 'tone.flac'), path.join(sub, '02.flac'));
  await writeFile(path.join(sub, 'notes.txt'), 'not media');
  const route = '/tools/media/converter';
  const media = await launchMediaApp({ run, switches: { caps: 'cpu_only' } });
  const { page, app } = media;
  const id = (name: string) => page.getByTestId(name);
  const row = id('media-queue-row').filter({ hasText: '01.mp4' });
  const snapshot = () => page.evaluate(async () => {
    const result = await window.mediaConverter!.getSnapshot();
    if (!result.ok) throw new Error(result.error.code);
    return result.value.items;
  });
  try {
    await setAppearance(page, { language: 'zh', theme: 'light', route });
    await uiExpect(id('media-engine-status')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
    await stubDialogs(app, { directory: folder });
    await id('media-upload-filter').click();
    await id('media-upload-filter-folder').click();
    await uiExpect(id('media-queue-row')).toHaveCount(2);
    expect((await dialogCalls(app)).at(-1)?.properties).toContain('openDirectory');
    expect((await snapshot()).map(item => item.displayName)).toEqual(['01.mp4', '02.flac']);
    await page.locator('#media-discard-if-not-smaller').click();
    await row.getByTestId('media-row-start').click();
    await uiExpect(row).toHaveAttribute('data-state', 'succeeded', { timeout: 45_000 });
    const output = (await snapshot())[0].result!.outputs[0];
    const original = path.join(folder, output.fileName);
    const saved = await readFile(original);
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.length).toBe(output.sizeBytes);

    await row.getByTestId('media-row-more').click();
    await id('media-row-edit').click();
    await page.waitForURL(/media\/trimmer/);
    await id('trim-frame').waitFor();
    await uiExpect(id('video-trimmer')).toContainText(output.fileName);
    await openRoute(page, route);
    await row.getByTestId('media-row-more').click();
    await id('media-row-transcribe').click();
    await page.waitForURL(/studio.*transcription/);
    await uiExpect(id('studio-transcription-media-row')).toHaveCount(1);
    await uiExpect(id('studio-transcription-media-row')).toContainText(output.fileName);
    await uiExpect(id('studio-transcription-task-row')).toHaveCount(0);
    await openRoute(page, route);

    await row.getByTestId('media-row-more').click();
    await id('media-row-again').click();
    await uiExpect(row).toHaveAttribute('data-state', 'idle');
    await id('media-task-extract-audio').click();
    await row.getByTestId('media-row-start').click();
    await uiExpect(row).toHaveAttribute('data-state', 'succeeded', { timeout: 30_000 });
    const [video, audio] = await snapshot();
    expect(audio.state.status).toBe('idle');
    expect(video.result!.outputs[0].fileName).toBe('01.m4a');
    expect((await readFile(path.join(folder, '01.m4a'))).length).toBeGreaterThan(0);
    expect((await readFile(original)).equals(saved)).toBe(true);
    expect(media.errors).toEqual([]);
  } finally { await media.close(); }
}, 180_000);
