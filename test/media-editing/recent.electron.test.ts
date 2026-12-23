import { access, copyFile, mkdir, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MEDIA_TOOLS_HOST, dropFiles, hasHorizontalOverflow, launchMediaApp, lavfi, makeMedia, setAppearance, setWindowSize, settle, stubDialogs } from '../media-converter/helpers/media-ui';
import { createTestRun } from '../support/testRun';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';
const tools = [
  { name: 'trimmer', route: '/tools/media/trimmer', picker: 'trim-picker', timeline: 'editor-timeline', remove: 'trim-delete', store: 'video-trimmer', ext: '.mp4',
    make: (seconds: number) => [...lavfi.video({ seconds }), ...lavfi.tone({ seconds }), '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'aac', '-shortest'] },
  { name: 'editor', route: '/tools/media/editor', picker: 'editor-picker', timeline: 'editor-timeline', remove: 'editor-delete', store: 'audio-editor', ext: '.wav',
    make: (seconds: number) => lavfi.tone({ seconds }) },
];
describe.runIf(enabled).each(tools)('recent edits of the $name in Electron', ({ name, route, picker, timeline, remove, store, ext, make }) => {
  it('goes back to an earlier edit, follows a moved file and forgets one', async () => {
    const run = await createTestRun(path.resolve('test-results/recent-edits'), name + '-');
    const first = await makeMedia(run, '第一段访谈 with a rather long name that has to be cut' + ext, make(12));
    const second = await makeMedia(run, 'second' + ext, make(6));
    const third = await makeMedia(run, 'third' + ext, make(4));
    const shot = (label: string) => path.join(run, label + '.png');
    const saved = async () => (await readdir(path.join(run, 'profile', store))).filter(file => /^[0-9a-f]{64}\.json$/.test(file)).length;
    let media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    try {
      const { page, app } = media;
      page.setDefaultTimeout(20000);
      const id = (value: string) => page.getByTestId(value);
      const open = async (file: string, target: string) => {
        await dropFiles(page, `[data-testid=${target}]`, [file]);
        await page.getByText(path.basename(file), { exact: true }).first().waitFor();
      };
      const shown = () => id('editor-duration').innerText();
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await open(first, picker);
      expect(await id('recent-button').count()).toBe(0);
      const whole = await shown();
      // Cut two seconds out of the first one.
      await id(timeline).waitFor();
      await page.getByLabel('终点', { exact: true }).fill('00:02.000');
      await page.keyboard.press('Enter');
      await id(remove).click();
      await expect.poll(shown).not.toBe(whole);
      const cut = await shown();
      await open(second, timeline);
      await open(third, timeline);
      await id('recent-button').click();
      const items = id('recent-item');
      await expect.poll(() => items.count()).toBe(3);
      expect(await items.nth(0).innerText()).toContain('正在剪辑');
      expect(await items.nth(2).innerText()).toContain('00:10');
      if (name === 'trimmer') await expect.poll(() => items.locator('img').count()).toBe(3);
      await settle(page);
      await page.screenshot({ path: shot('list') });
      await items.nth(2).getByTestId('recent-open').click();
      await page.getByText(path.basename(first), { exact: true }).first().waitFor();
      await expect.poll(shown).toBe(cut);

      // The second one has moved: the list says so, and the file is asked for.
      const moved = path.join(path.dirname(second), 'moved' + ext);
      await rename(second, moved);
      await id('recent-button').click();
      const lost = page.locator('[data-testid=recent-item][data-missing=true]');
      await lost.waitFor();
      await stubDialogs(app, { files: [third] });
      await lost.getByTestId('recent-open').click();
      await page.getByText('文件与草稿不匹配', { exact: false }).first().waitFor();
      await stubDialogs(app, { files: [moved] });
      await id('recent-button').click();
      await lost.getByTestId('recent-open').click();
      await page.getByText('moved' + ext, { exact: true }).first().waitFor();

      // Forgetting takes two clicks and leaves the media alone.
      await expect.poll(saved).toBe(3);
      await id('recent-button').click();
      const gone = items.filter({ hasText: 'third' });
      await gone.hover();
      await gone.getByTestId('recent-forget').click();
      await settle(page);
      await page.screenshot({ path: shot('forget') });
      await gone.getByTestId('recent-forget-confirm').click();
      await expect.poll(() => items.count()).toBe(2);
      await expect.poll(saved).toBe(2);
      await access(third);
      await page.keyboard.press('Escape');
      await setAppearance(page, { theme: 'dark', language: 'en', route });
      await setWindowSize(media, { width: 786, height: 640 });
      await id('recent-button').click();
      await items.first().waitFor();
      await settle(page);
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await page.screenshot({ path: shot('dark') });
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }

    // The last file is gone: the start page offers the others.
    await mkdir(path.join(run, 'aside'));
    await rename(path.join(path.dirname(second), 'moved' + ext), path.join(run, 'aside', 'moved' + ext));
    await copyFile(first, path.join(run, 'aside', 'kept' + ext));
    media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    try {
      const { page } = media;
      page.setDefaultTimeout(20000);
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await page.getByTestId(picker).waitFor();
      await expect.poll(() => page.getByTestId('recent-item').count()).toBe(2);
      await settle(page);
      await page.screenshot({ path: shot('start') });
      await page.getByTestId('recent-item').filter({ hasText: '第一段访谈' }).getByTestId('recent-open').click();
      await page.getByTestId(timeline).waitFor();
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 120000);
});
