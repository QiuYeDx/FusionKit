import path from 'node:path';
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
      await page.getByText(name, { exact: true }).first().waitFor();
      await openRoute(page, route);
      await second.getByTestId('media-row-output-transcribe').click();
      await page.waitForURL(/studio.*transcription/);
      await page.getByText(name, { exact: true }).first().waitFor();
      expect(await page.getByText('dual.track1.eng.m4a', { exact: true }).count()).toBe(0);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 90000);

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
      await notice.getByRole('button', { name: '查看' }).click();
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
      const down = () => id('pause-row').first().evaluate(element => { for (let box = element.parentElement; box; box = box.parentElement) if (box.scrollHeight > box.clientHeight + 40 && getComputedStyle(box).overflowY !== 'visible') { box.scrollTop = box.scrollHeight; return; } });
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
