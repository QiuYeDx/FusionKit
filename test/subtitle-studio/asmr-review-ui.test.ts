import { cp, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { it, expect } from 'vitest';
import { _electron as electron, expect as ui, type ElectronApplication } from 'playwright/test';
import { buildTranscriptionUiApp } from './helpers/transcription-ui-build';
import { desktopEnvironment } from '../support/desktopEnvironment';

// Opt-in local acceptance. Provide one recording with only review ranges and one
// with both cues and review ranges. The model files and profile stay isolated.
const { FUSIONKIT_ASMR_UI_EMPTY: empty, FUSIONKIT_ASMR_UI_PARTIAL: partial, FUSIONKIT_ASMR_UI_RESOURCES: resources } = process.env;
it.runIf(empty && partial && resources)('plays an ASMR review range with and without a document in the real Studio', async () => {
  // Omit to exercise the user's normal automatic selection. An explicit pass must use the requested backend.
  const device = process.env.FUSIONKIT_ASMR_UI_DEVICE ?? 'auto';
  const allowed = ['auto', 'cpu', ...(process.platform === 'win32' ? ['cuda'] : process.platform === 'darwin' ? ['metal'] : [])];
  if (!allowed.includes(device)) throw new Error('Choose a supported ASMR test device for this machine.');
  const fixture = await buildTranscriptionUiApp('actual-missing', { mediaRuntime: true });
  const locale = JSON.parse(await readFile('src/locales/zh/studio.json', 'utf8'));
  let app: ElectronApplication | undefined;
  try {
    const files = ['models/anime-whisper-q8_0', 'vad/whisper-vad-encdec-asmr-onnx'];
    if (process.platform === 'win32' && device !== 'cpu' && existsSync(path.join(resources!, 'accelerators'))) files.push('accelerators');
    for (const item of files) {
      await cp(path.join(resources!, item), path.join(fixture.profile, 'speech-resources', item), { recursive: true });
    }
    const env = desktopEnvironment({ FUSIONKIT_TEST_WINDOW: 'quiet' });
    app = await electron.launch({ args: [fixture.appRoot, `--user-data-dir=${fixture.profile}`], cwd: fixture.appRoot, env });
    const page = await app.firstWindow();
    page.setDefaultTimeout(20_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const shot = (name: string) => page.screenshot({ path: path.join(fixture.artifacts, name + '.png'), animations: 'disabled', scale: 'css' });
    try {
      await page.evaluate(() => {
        localStorage.setItem('lang', 'zh');
        localStorage.setItem('subtitle-converter-tour-done', '1');
        localStorage.setItem('fusionkit-theme', JSON.stringify({ state: { theme: 'light' }, version: 0 }));
        location.hash = '/tools/subtitle/studio';
      });
      await page.reload();
      await page.getByTestId('subtitle-studio').waitFor();
      await page.waitForFunction(() => !document.querySelector('.app-loading-wrap, #app-loading-style'));
      await page.getByRole('tab', { name: locale.workspace_transcription, exact: true }).click();
      await ui(page.getByTestId('studio-transcription-asmr-models')).toBeVisible();
      if (device !== 'auto') {
        await page.locator('#studio-transcription-device').click();
        await page.getByRole('option', { name: locale.transcription['device_' + device], exact: true }).click();
      }
      await app.evaluate(({ BrowserWindow, dialog }, files) => {
        for (const win of BrowserWindow.getAllWindows()) win.webContents.setAudioMuted(true);
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
      }, [path.resolve(empty!), path.resolve(partial!)]);
      await page.getByTestId('studio-transcription-picker').getByRole('button', { name: locale.transcription.choose_media, exact: true }).click();
      await ui(page.getByTestId('studio-transcription-media-row')).toHaveCount(2, { timeout: 60_000 });
      const start = page.getByTestId('studio-transcription-start');
      await ui(start).toBeEnabled({ timeout: 30_000 });
      await start.click();
      const rows = page.getByTestId('studio-transcription-task-row');
      await ui(rows).toHaveCount(2, { timeout: 60_000 });
      await ui(page.getByTestId('studio-transcription-review')).toHaveCount(2, { timeout: 600_000 });
      const elapsed = page.getByTestId('studio-asmr-elapsed');
      await ui(elapsed).toHaveCount(2);
      await elapsed.first().focus();
      await ui(elapsed.first()).toBeFocused();
      await ui(elapsed.first()).toHaveAttribute('aria-label', new RegExp(locale.transcription.elapsed_total));
      await elapsed.first().hover();
      const breakdown = page.getByTestId('studio-asmr-breakdown').filter({ visible: true }).first();
      await ui(breakdown).toContainText(locale.transcription.elapsed_timing);
      await ui(breakdown).toContainText(locale.transcription.elapsed_queue);
      await page.keyboard.press('Escape');
      if (device !== 'auto') await ui(rows.locator('.studio-task-model[data-backend="' + device + '"]')).toHaveCount(2);
      await ui(page.getByTestId('studio-task-cleanup-pending')).toHaveCount(0);
      const win = await app.browserWindow(page);
      for (const status of ['no_content', 'completed']) {
        const dark = status === 'completed';
        await win.evaluate((window, width) => window.setSize(width, 720), dark ? 786 : 1280);
        await page.evaluate(enabled => document.documentElement.classList.toggle('dark', enabled), dark);
        await page.locator(`[data-testid="studio-transcription-task-row"][data-state="${status}"]`).getByTestId('studio-transcription-review').click();
        const list = page.getByTestId('studio-transcription-review-ranges');
        const play = list.getByTestId('studio-transcription-review-play').first();
        await play.click();
        await ui(play).toHaveAttribute('data-state', 'playing', { timeout: 15_000 });
        await page.locator('.studio-transcription-review-dialog').screenshot({ path: path.join(fixture.artifacts, status + '.png'), animations: 'disabled', scale: 'css' });
        expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await play.click();
        await ui(play).toHaveAttribute('aria-pressed', 'false');
        const switchGroup = page.getByTestId('studio-review-switch');
        if (await switchGroup.isVisible()) {
          const firstTime = list.locator('.studio-review-time').first();
          const original = await firstTime.innerText();
          await switchGroup.click();
          await ui(firstTime).toBeVisible();
          await ui(firstTime).not.toHaveText(original);
          await play.click();
          await ui(play).toHaveAttribute('data-state', 'playing', { timeout: 15_000 });
          await page.locator('.studio-transcription-review-dialog').screenshot({ path: path.join(fixture.artifacts, status + '-optional.png'), animations: 'disabled', scale: 'css' });
          await switchGroup.click();
          await ui(play).toHaveAttribute('aria-pressed', 'false');
          await ui(firstTime).toHaveText(original);
        }
        if (dark) await list.getByTestId('studio-transcription-review-range').first().click();
        else await page.keyboard.press('Escape');
        await ui(list).not.toBeVisible();
        if (!dark) {
          // A reprobe mints a different stream ID. A retry on the same file
          // must reach the queue instead of showing the moved-file warning.
          const emptyRows = page.locator('[data-testid="studio-transcription-task-row"][data-state="no_content"]');
          await emptyRows.getByTestId('studio-transcription-retry').click();
          await ui(rows).toHaveCount(3, { timeout: 60_000 });
          await ui(emptyRows).toHaveCount(2, { timeout: 180_000 });
        }
      }
      expect(errors).toEqual([]);
    } catch (error) { await shot('failure'); throw error; }
  } finally {
    await app?.close();
    await fixture.cleanup();
  }
}, 960_000);
