import { mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, launchMediaApp, openRoute, setAppearance, settle, stubDialogs } from '../media-converter/helpers/media-ui';
import { parseWavHeader } from '../../electron/main/audio-recorder/wav';

const route = '/tools/media/recorder';
const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_RECORDER_INPUT_E2E === '1';
describe.runIf(enabled)('audio input in Electron', () => {
  it.each(['chromium', 'synthetic'])('tests and records an explicitly selected %s input', async backend => {
    const previous = process.env.FUSIONKIT_TEST_RECORDER_SOURCE;
    process.env.FUSIONKIT_TEST_RECORDER_SOURCE = backend;
    const run = await createTestRun(path.resolve('test-results/audio-recorder'), 'inputs-');
    const output = path.join(run, 'out');
    await mkdir(output);
    const media = await launchMediaApp({ run, fakeAudioInput: true, size: { width: 1080, height: 786 } });
    const { app, page } = media;
    const id = (name: string) => page.getByTestId('recorder-' + name);
    const screenshot = async (name: string) => {
      await settle(page);
      await id('panel').evaluate(node => node.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(400);
      await id('panel').screenshot({ path: path.join(run, name + '.png'), scale: 'css', animations: 'disabled' });
    };
    try {
      expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch('use-fake-device-for-media-stream'))).toBe(true);
      await setAppearance(page, { theme: backend === 'chromium' ? 'light' : 'dark', language: 'zh', route });
      await stubDialogs(app, { directory: output });
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      expect(await id('device').count()).toBe(0);
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.waitForFunction(() => (document.querySelector('[data-slot=tool-config-panel] input') as HTMLInputElement)?.value === 'out');
      await id('format-wav').click();
      await id('source-input').click();
      await id('refresh').click();
      await id('device').click();
      const options = await page.getByRole('option').allTextContents();
      console.log('virtual inputs', backend, options);
      const choice = backend === 'synthetic' ? /Line In/ : /Fake Audio Input/i;
      // Do not proceed unless a virtual device has been positively identified.
      expect(options.some(label => choice.test(label))).toBe(true);
      await page.getByRole('option', { name: choice }).first().click();
      await id('test-input').click();
      await expect.poll(async () => Number(await id('meter-left').getAttribute('aria-valuenow')), { timeout: 8000 }).toBeGreaterThan(0.1);
      await expect.poll(() => id('active-device').innerText()).toMatch(choice);
      expect(await page.getByTestId('input-peak').innerText()).toContain('dBFS');
      expect(await id('start').count()).toBe(0);
      await screenshot('test');
      if (backend === 'synthetic') {
        await openRoute(page, '/tools');
        await expect.poll(() => page.evaluate(async () => {
          const data = await window.audioRecorder!.getSnapshot();
          return data.ok && !data.value.testingInput;
        })).toBe(true);
        await openRoute(page, route);
      } else {
        await id('start').waitFor({ timeout: 14000 });
        expect(await id('hint').innerText()).toContain('已检测到声音');
      }
      expect(await readdir(output)).toEqual([]);
      expect(await readdir(path.join(run, 'profile', 'audio-recorder', 'sessions')).catch(() => [])).toEqual([]);
      await id('test-input').click();
      await page.getByText('停止试音', { exact: true }).click();
      await id('start').click();
      await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
      expect(await id('active-device').innerText()).toMatch(choice);
      await page.waitForTimeout(1400);
      await openRoute(page, '/tools');
      await page.getByTestId('titlebar-input').waitFor();
      await page.getByTestId('titlebar-recorder-stop').click();
      await openRoute(page, route);
      await page.waitForSelector('[data-testid=recorder-item][data-status=done]');
      expect(await page.getByTestId('recording-input').innerText()).toMatch(choice);
      const files = await readdir(output);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^输入录音 .*\.wav$/);
      const bytes = await readFile(path.join(output, files[0]));
      expect(parseWavHeader(bytes)?.dataBytesInHeader).toBe(bytes.length - 44);
      expect(bytes.length).toBeGreaterThan(192044);
      expect(bytes.subarray(44).some(b => b !== 0)).toBe(true);
      await screenshot('saved');
      await id('source-system').click();
      // It fades out in place; meanwhile it takes no clicks.
      await expect.poll(() => id('device').count()).toBe(0);
      await id('source-input').click();
      await expect.poll(() => id('device').innerText()).toMatch(choice);
      await page.reload();
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      expect(await id('device').count()).toBe(0);
      await id('source-input').click();
      await expect.poll(() => id('device').innerText()).toMatch(choice);
      if (backend === 'synthetic') {
        await id('device').click();
        await page.getByRole('option', { name: '系统默认输入' }).click();
        await id('test-input').click();
        await expect.poll(() => id('active-device').innerText()).toContain('USB Microphone');
        await page.getByText('停止试音', { exact: true }).click();
      }
      await id('item-edit').click();
      await page.getByTestId('editor-timeline').waitFor();
      expect(await page.getByTestId('audio-editor').innerText()).toContain(files[0]);
      await page.getByTestId('editor-export').click();
      await page.getByTestId('editor-output').waitFor();
      expect((await readFile(path.join(output, files[0]))).equals(bytes)).toBe(true);
      expect(media.errors).toEqual([]);
    } catch (error) {
      console.log('test profile', run, 'toasts', await page.locator('[data-sonner-toast]').allTextContents(), 'errors', media.errors);
      await screenshot('failed');
      throw error;
    } finally {
      await media.close();
      if (previous === undefined) delete process.env.FUSIONKIT_TEST_RECORDER_SOURCE;
      else process.env.FUSIONKIT_TEST_RECORDER_SOURCE = previous;
    }
  }, 90000);
});
