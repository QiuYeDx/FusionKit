import path from 'node:path';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, dropFiles, launchMediaApp, lavfi, makeMedia, openRoute, setAppearance, settle, stubDialogs } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';

const route = '/tools/media/trimmer';
const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';

describe.runIf(enabled)('trim preflight and shared clocks in Electron', () => {
  it('blocks unsafe keyframes and missing audio before confirmation, then switches to exact export', async () => {
    const run = await createTestRun(path.resolve('test-results/media-round3'), 'preflight-');
    const video = await makeMedia(run, 'bframes.mp4', [...lavfi.video({ seconds: 8 }), '-c:v', 'mpeg4', '-bf', '2', '-g', '50']);
    const delayed = await makeMedia(run, 'delayed.mp4', [...lavfi.video({ seconds: 8 }), '-itsoffset', '1.5', ...lavfi.tone({ seconds: 6 }),
      '-c:v',FIXTURE_H264,'-b:v','500k','-g','50','-c:a','aac']);
    const sub = path.join(run, 'lines.srt');
    await writeFile(sub, '1\n00:00:00,010 --> 00:00:00,015\n短句\n\n2\n00:00:01,500 --> 00:00:02,000\n开始发声\n');
    const media = await launchMediaApp({ run, size: { width: 1100, height: 880 } });
    const { app, page } = media;
    const id = (name: string) => page.getByTestId(name);
    page.setDefaultTimeout(15000);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      for (const [file, start, end, issue] of [[video, '2.04', '3.96', '解码顺序'], [delayed, '0', '4', '所选音轨']]) {
        await dropFiles(page, file === video ? '[data-testid=trim-picker]' : '[data-testid=editor-timeline]', [file]);
        await page.getByText(path.basename(file), { exact: true }).first().waitFor();
        await id('trim-frame').waitFor();
        for (const [field, value] of [['start', start], ['end', end]]) {
          await id('editor-' + field).fill(value);
          await id('editor-' + field).press('Enter');
        }
        await id('trim-scope').click();
        await page.getByRole('option').nth(1).click();
        await id('trim-copy').click();
        expect(await id('trim-plan-issue').innerText()).toContain(issue);
        expect(await id('trim-export').isDisabled()).toBe(true);
        expect(await id('trim-confirm').count()).toBe(0);
        await id('trim-plan-issue').scrollIntoViewIfNeeded();
        await settle(page);
        await page.screenshot({ path: path.join(run, path.parse(file).name + '.png'), scale: 'css' });
        const rejected = await page.evaluate(async () => {
          const api = window.videoTrimmer!;
          const p = await api.resume();
          if (!p || p === 'missing') throw new Error('Project missing');
          const selection = p.edit.selection;
          return api.start({ id:p.id, edit:p.edit, audio:p.audio, confirmed:[[selection]], mode:'copy', scope:'selection', quality:'standard' })
            .then(() => false, () => true);
        });
        expect(rejected).toBe(true);
        await id('trim-use-exact').click();
        await id('trim-export').click();
        await id('trim-outputs').waitFor();
        expect(await page.evaluate(() => window.videoTrimmer!.status())).toMatchObject({ progress: 100, running: false });
      }
      await stubDialogs(app, { files:[sub] });
      await id('caption-open').click();
      const row = id('caption-row').first();
      await row.getByRole('button').click();
      expect(await id('editor-start').inputValue()).toBe('00:00.000');
      expect(await id('editor-end').inputValue()).toBe('00:00.040');
      await row.getByRole('checkbox').check();
      await id('caption-keep').click();
      expect(await id('editor-duration').innerText()).toBe('00:00.040');
      await openRoute(page, '/tools/media/editor');
      await dropFiles(page, '[data-testid=editor-picker]', [delayed]);
      await id('editor-track').first().click();
      await id('editor-video-clock').waitFor();
      expect(await id('editor-duration').innerText()).toBe('00:08.000');
      await stubDialogs(app, { files:[sub] });
      await id('caption-open').click();
      await id('caption-row').last().getByRole('button').click();
      expect(await id('editor-start').inputValue()).toBe('00:01.500');
      await id('editor-export').click();
      await id('editor-output').waitFor();
      const wav = await readFile(path.join(path.dirname(delayed), 'delayed-剪辑.wav'));
      expect(wav.length).toBe(44 + 8 * 96000);
      expect(wav.subarray(44, 44 + 96000).every(n => !n)).toBe(true);
      expect(wav.subarray(44 + 144000, 44 + 192000).some(n => n)).toBe(true);
      expect(wav.subarray(-24000).every(n => !n)).toBe(true);
      expect((await readdir(path.dirname(video))).filter(name => name.includes('-裁剪'))).toHaveLength(2);
      expect(media.errors).toEqual([]);
    } catch (error) {
      console.log(run, (await page.locator('body').innerText()).slice(-1100), media.errors);
      throw error;
    } finally { await media.close(); }
  }, 100000);
});
