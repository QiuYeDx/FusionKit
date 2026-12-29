import path from 'node:path';
import { stat } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { MEDIA_TOOLS_HOST, dropFiles, hasHorizontalOverflow, launchMediaApp, lavfi, makeMedia, openRoute, revealedFiles, setAppearance, setWindowSize, settle, shellCalls, stubShell } from '../media-converter/helpers/media-ui';
import { createTestRun } from '../support/testRun';

/** Longer than Vitest waits by itself. */
const soon = <T>(read: () => T) => expect.poll(read, { timeout: 12000, interval: 50 });
const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';
describe.runIf(enabled)('the way through the editors in Electron', () => {
  it('hands the second extracted audio track to each action and never substitutes the first', async () => {
    const run = await createTestRun(path.resolve('test-results/editor-workflow'), 'tracks-');
    const file = await makeMedia(run, 'dual.mp4', [...lavfi.video(), ...lavfi.tone(), ...lavfi.tone({ frequency: 880 }),
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'mpeg4', '-c:a', 'aac',
      '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn']);
    const media = await launchMediaApp({ run, switches: { caps: 'cpu_only', reveal: 'record' } });
    const { page, app } = media;
    const route = '/tools/media/converter';
    const name = 'dual.track2.jpn.m4a';
    try {
      await stubShell(app, run);
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await page.locator('[data-testid=media-engine-status][data-state=ready]').waitFor({ timeout: 30000 });
      await page.getByTestId('media-task-extract-audio').click();
      await page.locator('#media-all-tracks').click();
      await dropFiles(page, '[data-testid=media-converter]', [file]);
      await page.getByTestId('media-start-all').click();
      const outputs = page.getByTestId('media-row-output');
      await soon(() => outputs.count()).toBe(2);
      const second = page.locator('[data-testid=media-row-output][data-output-index="1"]');
      expect(await second.innerText()).toContain('音轨 2');
      expect(await second.innerText()).toMatch(/日语|日文|jpn/i);
      expect(await page.getByTestId('media-row-open').count()).toBe(0);
      await second.getByTestId('media-row-output-play').click();
      await soon(async () => (await shellCalls(app)).filter(call => call.kind === 'openPath').map(call => path.basename(call.target))).toEqual([name]);
      await second.getByTestId('media-row-output-reveal').click();
      await soon(() => revealedFiles(media)).toEqual([name]);
      await second.getByTestId('media-row-output-edit').click();
      await page.waitForURL(/media\/editor/);
      await page.getByTestId('audio-editor').getByText(name, { exact: true }).first().waitFor();
      await openRoute(page, route);
      await second.getByTestId('media-row-output-transcribe').click();
      await page.waitForURL(/studio.*transcription/);
      // The converter can still be visible during its exit animation and contains both outputs.
      const drafts = page.getByTestId('studio-transcription-media-row');
      await soon(() => drafts.count()).toBe(1);
      await drafts.getByText(name, { exact: true }).first().waitFor();
      expect(await drafts.getByText('dual.track1.eng.m4a', { exact: true }).count()).toBe(0);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 90000);

  it('keeps the chosen stream on a round trip to drafts and sends only one named favorite for a size-limited sample', async () => {
    const run = await createTestRun(path.resolve('test-results/editor-workflow'), 'favorite-');
    const file = await makeMedia(run, 'streams.mp4', [...lavfi.video({ seconds: 18, size: '640x360' }),
      ...lavfi.tone({ seconds: 18 }), ...lavfi.tone({ seconds: 18, frequency: 880 }),
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'mpeg4', '-q:v', '5', '-g', '50', '-c:a', 'aac',
      '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn']);
    const media = await launchMediaApp({ run, switches: { caps: 'cpu_only' } });
    const { page } = media;
    page.setDefaultTimeout(20000);
    const id = (name: string) => page.getByTestId(name);
    const route = '/tools/media/trimmer';
    const favorite = async (start: number, end: number, name: string) => {
      for (const [field, value] of [['editor-start', String(start)], ['editor-end', String(end)]]) {
        await id(field).fill(value); await id(field).press('Enter');
      }
      await id('favorite-add').click();
      const input = id('favorite-row').last().getByRole('textbox');
      await input.fill(name); await input.press('Enter');
    };
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await dropFiles(page, '[data-testid=trim-picker]', [file]);
      await id('trim-audio').click();
      await page.getByRole('option').nth(1).click();
      await id('caption-transcribe').click();
      await id('editor-linked-draft').waitFor();
      expect(await id('editor-linked-draft').innerText()).toContain('音轨 2');
      expect(await id('studio-transcription-task-row').count()).toBe(0);
      await openRoute(page, route);
      await favorite(1, 13, '展示');
      await favorite(14, 16, '结尾');
      await id('favorite-export').click();
      await id('trim-copy').click();
      await soon(() => id('trim-review-row').count()).toBe(2);
      await id('trim-review-row').last().click();
      await id('trim-copy-frames').waitFor();
      expect(await id('trim-export').isDisabled()).toBe(true);
      await id('trim-exact').click();
      await id('favorite-row').last().getByRole('checkbox').click();
      expect(await id('export-planned-name').innerText()).toBe('展示.mp4');
      await id('export-name').fill('样?片/测试');
      expect(await id('export-planned-name').innerText()).toBe('样片测试.mp4');
      await id('trim-quality').click();
      await page.getByRole('option', { name: '限制文件大小', exact: true }).click();
      await id('trim-limit-mb').fill('0');
      expect(await id('trim-export').isDisabled()).toBe(true);
      await id('trim-limit-mb').fill('5');
      expect(await id('trim-size-budget').innerText()).toContain('5 MB');
      await id('trim-export').click();
      await id('trim-outputs').waitFor();
      expect((await stat(path.join(path.dirname(file), '样片测试.mp4'))).size).toBeLessThanOrEqual(5_000_000);
      await id('trim-compress').click();
      await page.waitForURL(/media\/converter/);
      await page.locator('[data-testid=media-queue-row][data-state=idle]').waitFor();
      expect(await id('media-queue-row').innerText()).toContain('样片测试.mp4');
      await id('media-size-limit').click();
      await id('media-limit-mb').fill('3');
      await soon(() => id('media-size-budget').innerText()).toContain('3 MB');
      await id('trial-open').click();
      await id('trial-start').fill('1');
      await id('trial-encode').click();
      await id('trial-result').waitFor({ timeout: 45000 });
      await id('media-compare-line').waitFor();
      await page.keyboard.press('Escape');
      await id('trial-result').waitFor({ state: 'hidden' });
      expect(await id('media-queue-row').getAttribute('data-state')).toBe('idle');
      await id('media-row-start').click();
      await page.locator('[data-testid=media-queue-row][data-state=succeeded]').waitFor({ timeout: 60000 });
      const output = await page.evaluate(async () => {
        const value = await window.mediaConverter!.getSnapshot();
        return value.ok ? value.value.items[0].result?.outputs[0].sizeBytes : null;
      });
      expect(output).toBeGreaterThan(0);
      expect(output).toBeLessThanOrEqual(3_000_000);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 180000);

  it('manages selected rows without changing the rest of a batch, including explicit audio extraction', async () => {
    const run = await createTestRun(path.resolve('test-results/editor-workflow'), 'subset-');
    const dual = await makeMedia(run, 'dual.mp4', [...lavfi.video(), ...lavfi.tone(), ...lavfi.tone({ frequency: 880 }),
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'mpeg4', '-c:a', 'aac',
      '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn']);
    const single = await makeMedia(run, 'other.mp4', [...lavfi.video(), ...lavfi.tone(), '-c:v', 'mpeg4', '-c:a', 'aac']);
    const media = await launchMediaApp({ run, switches: { caps: 'cpu_only' } });
    const { page } = media;
    const id = (name: string) => page.getByTestId(name);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/converter' });
      await page.locator('[data-testid=media-engine-status][data-state=ready]').waitFor({ timeout: 30000 });
      await id('media-task-extract-audio').click();
      await dropFiles(page, '[data-testid=media-converter]', [dual, single]);
      await soon(() => id('media-queue-row').count()).toBe(2);
      await id('track-picker').click();
      await id('track-choice').nth(1).getByRole('checkbox').click();
      await openRoute(page, '/tools');
      await openRoute(page, '/tools/media/converter');
      await id('track-reset').click();
      await soon(() => id('track-start').count()).toBe(0);
      await id('track-choice').nth(1).getByRole('checkbox').click();
      await id('track-start').click();
      await soon(() => id('media-row-output-name').innerText()).toContain('dual.track2.jpn.m4a');
      await id('queue-filter-pending').click();
      await soon(() => id('media-queue-row').count()).toBe(1);
      await id('queue-multi').click();
      await id('queue-all-visible').click();
      await id('queue-start-selected').click();
      await soon(() => id('media-queue-row').count()).toBe(0);
      await id('queue-filter-done').click();
      await soon(() => id('media-row-output-name').count()).toBe(2);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 100000);

  it('ends one thing after the other with Escape, keeps the tools in sight and goes on after saving', async () => {
    const run = await createTestRun(path.resolve('test-results/editor-workflow'), 'flow-');
    const file = await makeMedia(run, 'talk.mp4', [...lavfi.video({ size: '640x360', seconds: 12 }), ...lavfi.tone({ seconds: 12 }), '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'aac', '-shortest']);
    const upright = await makeMedia(run, 'phone.mp4', [...lavfi.video({ size: '360x640', seconds: 12 }), ...lavfi.tone({ seconds: 12 }),
      '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'aac', '-shortest']);
    // The size the application opens with.
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    const { page, app } = media;
    page.setDefaultTimeout(15000);
    const id = (name: string) => page.getByTestId(name);
    const shot = async (name: string) => { await settle(page); await page.screenshot({ path: path.join(run, name + '.png'), scale: 'css' }); };
    const away = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const select = async (from: string, to: string) => { for (const [name, value] of [['start', from], ['end', to]]) { await id('editor-' + name).fill(value); await id('editor-' + name).press('Enter'); } await away(); };
    try {
      await stubShell(app, run);
      for (const [tool, picker, play] of [['trimmer', 'trim-picker', 'trim-play'], ['editor', 'editor-picker', 'editor-play']]) {
        await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/' + tool });
        await dropFiles(page, `[data-testid=${picker}]`, [file]);
        await soon(() => id(play).isEnabled()).toBe(true);
        await select('00:02.000', '00:05.000');
        await id(play).click();
        await soon(() => id(play).innerText()).toBe('暂停');
        await away();
        await page.keyboard.press('Escape');
        await soon(() => id(play).innerText()).toBe('播放');
        expect(await id('editor-selection').getAttribute('data-active')).toBe('true');
        await page.keyboard.press('Escape');
        await soon(() => id('editor-selection').getAttribute('data-active')).toBeNull();
        await page.keyboard.press('Escape');
        await page.getByText('再按一次 Esc').first().waitFor();
        expect(page.url()).toContain(tool);
        await page.keyboard.press('Escape');
        await soon(() => page.url()).not.toContain(tool);
      }

      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/trimmer' });
      await select('00:02.000', '00:05.000');
      await page.mouse.move(5, 300);
      await settle(page);
      const bar = (await id('editor-selection').boundingBox())!;
      expect(bar.y + bar.height).toBeLessThanOrEqual(786);
      await shot('first-screen');

      await id('export-jump').click();
      await soon(() => page.evaluate(() => (document.activeElement as HTMLElement).dataset.testid)).toBe('trim-export');
      await soon(async () => { const box = (await id('trim-export').boundingBox())!; return box.y > 40 && box.y < 720; }).toBe(true);
      await id('trim-export').click();
      await id('trim-outputs').waitFor();
      await shot('exported');
      await id('trim-output-play').click();
      await soon(async () => (await shellCalls(app)).filter(call => call.kind === 'openPath').map(call => path.basename(call.target))).toEqual(['talk-裁剪.mp4']);
      await id('trim-output-transcribe').click();
      await soon(() => page.url()).toContain('view=transcription');
      await page.getByText('talk-裁剪.mp4').first().waitFor();

      // Saving goes on when the page is left, and says so when it is done.
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/trimmer' });
      await id('trim-audio').click();
      await page.getByRole('option', { name: '移除音频' }).click();
      await id('trim-export').click();
      await id('trim-cancel').waitFor();
      await page.evaluate(() => { location.hash = '#/tools'; });
      const notice = page.locator('[data-sonner-toast]', { hasText: '导出完成' });
      await notice.waitFor();
      const notifiedId = await page.evaluate(async () => (await window.videoTrimmer!.status())?.id);
      await notice.getByRole('button', { name: '查看' }).click();
      await id('export-result-file').first().waitFor();
      expect(await id('export-results').innerText()).toContain('#' + notifiedId!.slice(0, 8));
      expect(await id('export-results').getByTestId('trim-output-transcribe').count()).toBe(0);
      await page.keyboard.press('Escape');
      await id('export-results').waitFor({ state: 'hidden' });
      await id('trim-outputs').waitFor();
      expect(await id('trim-output-transcribe').count()).toBe(0);
      expect(await page.evaluate(async () => (await window.videoTrimmer!.status())?.transcription)).toBeUndefined();

      // The source itself can be transcribed where captions would be.
      await id('caption-transcribe').click();
      await soon(() => page.url()).toContain('view=transcription');
      await page.getByText('talk.mp4').first().waitFor();

      await setAppearance(page, { theme: 'dark', language: 'en', route: '/tools/media/trimmer' });
      await dropFiles(page, '[data-testid=editor-timeline]', [upright]);
      await page.getByText('phone.mp4', { exact: true }).first().waitFor();
      await page.waitForTimeout(1500);
      await shot('upright');
      await setWindowSize(media, { width: 786, height: 640 });
      expect(await hasHorizontalOverflow(page)).toBe(false);
      // The way to captions is not cut off where the panel is lowest.
      for (const language of ['en', 'ja', 'zh'] as const) {
        await setAppearance(page, { theme: 'dark', language, route: '/tools/media/trimmer' });
        await settle(page);
        expect(await page.evaluate(() => {
          const inside = (name: string) => { const button = document.querySelector(`[data-testid=${name}]`)!, a = button.getBoundingClientRect(), b = button.closest('section')!.getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom && a.left >= b.left && a.right <= b.right; };
          return inside('caption-open') && inside('caption-transcribe');
        }), language).toBe(true);
      }
      await shot('small');
      expect(media.errors).toEqual([]);
    } catch (error) { await page.screenshot({ path: path.join(run, 'failed.png') }); console.log(page.url(), media.errors, media.mainLog.slice(-5)); throw error; } finally { await media.close(); }
  }, 120000);

  it.each([['trimmer', 'trim-picker', 'trim-play'], ['editor', 'editor-picker', 'editor-play']])('keeps the timeline of the %s in reach while working below it', async (tool, picker, play) => {
    const run = await createTestRun(path.resolve('test-results/editor-workflow'), 'dock-' + tool + '-');
    const file = await makeMedia(run, 'talk.mp4', [...lavfi.video({ size: '640x360', seconds: 12 }), '-f', 'lavfi', '-i', "aevalsrc='0.001*sin(600*t)+0.4*sin(2000*t)*(lt(t,4)+gte(t,8))':s=48000:d=12", '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'aac', '-shortest']);
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    const { page } = media;
    page.setDefaultTimeout(15000);
    const id = (name: string) => page.getByTestId(name);
    const shot = async (name: string) => { await settle(page); await page.screenshot({ path: path.join(run, name + '.png'), scale: 'css' }); };
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/' + tool });
      await dropFiles(page, `[data-testid=${picker}]`, [file]);
      await soon(() => id(play).isEnabled()).toBe(true);
      const dock = id('docked');
      expect(await dock.getAttribute('data-docked')).toBeNull();
      await id('pause-find').click();
      await id('pause-row').first().waitFor();
      // The rest of its own panel stays free as long as it can be seen.
      const bar = id('editor-selection');
      await bar.evaluate(element => element.scrollIntoView({ block: 'start' }));
      await page.mouse.move(5, 400);
      await settle(page);
      expect(await dock.getAttribute('data-docked')).toBeNull();
      const down = async () => {
        // The animated pause panel briefly clips its content. Only the outer app viewport scrolls the page.
        const viewport = page.locator('.app > [data-slot=scroll-area] [data-slot=scroll-area-viewport]').first();
        await settle(page);
        await viewport.evaluate(element => element.scrollTo({ top: element.scrollHeight, behavior: 'instant' }));
        await soon(() => viewport.evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop))).toBeLessThan(2);
        await soon(() => bar.evaluate(element => element.getBoundingClientRect().bottom)).toBeLessThan(44);
      };
      if (tool === 'trimmer') await setWindowSize(media, { width: 1080, height: 660 });
      await down();
      await soon(() => dock.getAttribute('data-docked')).toBe('true');
      await settle(page);
      const line = (await id('editor-timeline').boundingBox())!;
      expect(line.y).toBeGreaterThan(40);
      expect(line.y + line.height).toBeLessThan(200);
      const top = () => page.evaluate(() => document.querySelector('[data-testid=pause-row]')!.getBoundingClientRect().top);
      const before = await top();
      // It is the same timeline: a click sets the playhead, and it plays.
      await page.mouse.click(line.x + line.width / 2, line.y + 30);
      await soon(() => id('editor-cursor').innerText()).toMatch(/^00:0[56]/);
      await id(play).click();
      await soon(() => id(play).innerText()).toBe('暂停');
      await id(play).click();
      expect(Math.abs(await top() - before)).toBeLessThan(1);
      await shot('docked');
      await setAppearance(page, { theme: 'dark', language: 'en', route: '/tools/media/' + tool });
      await setWindowSize(media, { width: 800, height: 640 });
      await id('pause-find').click();
      await id('pause-row').first().waitFor();
      await down();
      await soon(() => dock.getAttribute('data-docked')).toBe('true');
      await soon(async () => { const box = (await dock.boundingBox())!; return box.x >= 0 && box.x + box.width <= 800; }).toBe(true);
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await shot('docked-dark');
      await id('editor-undock').click();
      await soon(() => dock.getAttribute('data-docked')).toBeNull();
      await shot('back');
      expect(media.errors).toEqual([]);
    } catch (error) { await page.screenshot({ path: path.join(run, 'failed.png') }); throw error; } finally { await media.close(); }
  }, 90000);
});
