import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { expect as uiExpect } from 'playwright/test';
import { createTestRun } from '../support/testRun';
import {
  MEDIA_TOOLS_HOST, dropFiles, hasHorizontalOverflow, launchMediaApp, makeSample, openRoute,
  setAppearance, setWindowSize, settle, type Language, type Theme,
} from '../media-converter/helpers/media-ui';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_MEDIA_ACCEPTANCE === '1' &&
  process.env.FUSIONKIT_TEST_RECORDER_SOURCE === 'synthetic';

describe.runIf(enabled)('the four media workspaces at desktop display scales', () => {
  it.each([1.25, 1.5] as const)('keeps the new controls reachable at %sx without changing Windows settings', async deviceScaleFactor => {
    const run = await createTestRun(path.resolve('test-results/media-layout'), 'dpi-' + deviceScaleFactor + '-');
    const movie = await makeSample(run, 'h264-aac.mp4', '短片-movie.mp4');
    const audio = await makeSample(run, 'tone.flac', '旁白-voice.flac');
    const media = await launchMediaApp({ run, deviceScaleFactor, fakeAudioInput: true, switches: { caps: 'cpu_only' } });
    const { page } = media;
    const id = (name: string) => page.getByTestId(name);
    const issues: string[] = [];
    const evidence: Record<string, unknown> = {};
    const matrix: Array<[Language, Theme, number, number]> = deviceScaleFactor === 1.25
      ? [['zh', 'light', 1280, 800], ['en', 'dark', 786, 540]]
      : [['ja', 'light', 786, 540], ['zh-Hant', 'dark', 1080, 786]];
    try {
      for (const [language, theme, width, height] of matrix) {
        const check = async (tool: string, key: string, controls: string[]) => {
          const label = [tool, language, theme, width].join('-');
          await id(key).first().waitFor();
          await id(key).first().evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
          await settle(page);
          await page.screenshot({ path: path.join(run, label + '.png'), animations: 'disabled', scale: 'css' });
          const bounds = await page.evaluate(ids => ids.map(testId => {
            const element = document.querySelector<HTMLElement>('[data-testid="' + testId + '"]');
            const rect = element?.getBoundingClientRect();
            return { testId, x: rect?.x, right: rect?.right, width: rect?.width, viewport: innerWidth,
              visible: !!rect && rect.width > 0 && rect.height > 0 && rect.x >= -1 && rect.right <= innerWidth + 1 };
          }), controls);
          const overflow = await hasHorizontalOverflow(page);
          const dpr = await page.evaluate(() => devicePixelRatio);
          evidence[label] = { bounds, overflow, dpr };
          if (overflow) issues.push(label + ' overflows');
          if (Math.abs(deviceScaleFactor - dpr) > 0.01) issues.push(label + ' scale ' + dpr);
          for (const target of bounds) if (!target.visible) issues.push(label + ' ' + target.testId);
        };
        await setAppearance(page, { theme, language, route: '/tools/media/converter' });
        await setWindowSize(media, { width, height });
        await uiExpect(id('media-engine-status')).toHaveAttribute('data-state', 'ready', { timeout: 30000 });
        if (!(await id('media-queue-row').count())) await dropFiles(page, '[data-testid=media-converter]', [movie]);
        if (await id('media-size-limit').getAttribute('aria-checked') !== 'true') await id('media-size-limit').click();
        await id('media-limit-mb').fill('10');
        await uiExpect(id('media-size-budget')).toContainText('10 MB');
        await check('compress', 'media-size-budget', ['media-size-limit', 'media-limit-mb', 'media-row-start', 'trial-open']);
        const actions = await id('trial-open').evaluate(button => {
          const row = button.closest('[data-testid=media-queue-row]')!;
          const start = row.querySelector('[data-testid=media-row-start]')!;
          return {
            overflow: button.scrollWidth - button.clientWidth,
            gap: start.getBoundingClientRect().left - button.getBoundingClientRect().right,
          };
        });
        if (actions.overflow > 1 || actions.gap < 0) issues.push('Trial label overlaps the start button at ' + width + ' / ' + language);
        await openRoute(page, '/tools/media/recorder');
        await id('recorder-estimate').waitFor();
        await id('recorder-source-dual').click();
        await check('record', 'recorder-test-input', ['recorder-estimate', 'recorder-start', 'recorder-test-input', 'recorder-parts']);
        await openRoute(page, '/tools/media/editor');
        await page.locator('[data-testid=editor-picker],[data-testid=editor-wave]').first().waitFor();
        if (await id('editor-picker').count()) await dropFiles(page, '[data-testid=editor-picker]', [audio]);
        await id('editor-fine').click();
        await check('edit', 'editor-selection-fade', ['editor-loop', 'editor-selection-fade', 'audio-versions', 'editor-export', 'editor-keep', 'editor-delete']);
        const positions = await page.evaluate(() => ['editor-split', 'editor-keep', 'editor-delete'].map(testId =>
          document.querySelector('[data-testid="' + testId + '"]')!.getBoundingClientRect().top));
        if (Math.max(...positions) - Math.min(...positions) > 1) issues.push('Split, keep and delete should stay together at ' + width + ' / ' + language);
        await openRoute(page, '/tools/media/trimmer');
        await page.locator('[data-testid=trim-picker],[data-testid=trim-frame]').first().waitFor();
        if (await id('trim-picker').count()) await dropFiles(page, '[data-testid=trim-picker]', [movie]);
        await id('trim-frame').waitFor();
        await id('trim-exact').click();
        await id('trim-quality').click();
        await page.getByRole('option').nth(2).click();
        await check('trim', 'trim-limit-mb', ['favorite-add', 'trim-limit-mb', 'trim-export', 'export-history', 'export-name']);
      }
      expect(media.errors).toEqual([]);
      expect(issues).toEqual([]);
    } catch (error) {
      await page.screenshot({ path: path.join(run, 'failed.png'), scale: 'css' }).catch(() => undefined);
      throw error;
    } finally {
      try { await writeFile(path.join(run, 'layout.json'), JSON.stringify({ issues, evidence }, null, 2)); }
      finally { await media.close(); }
    }
  }, 240_000);
});
