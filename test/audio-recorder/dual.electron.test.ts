import { SessionStore } from '../../electron/main/audio-recorder/store';
import { wavHeader } from '../../electron/main/audio-recorder/wav';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { launchMediaApp, openRoute, setAppearance, settle, stubDialogs, hasHorizontalOverflow, setWindowSize } from '../media-converter/helpers/media-ui';

const route = '/tools/media/recorder';
// A Mac records M4A, FLAC and WAV; MP3 is offered on Windows only.
const lossy = process.platform === 'darwin' ? 'm4a' : 'mp3';
const enabled = process.env.FUSIONKIT_RECORDER_DUAL_E2E === '1' && process.env.FUSIONKIT_TEST_RECORDER_SOURCE === 'synthetic';
function frequency(bytes: Buffer) {
  let count = 0;
  for (let offset = 44 + 48000; offset < 44 + 144000; offset += 4) {
    if (bytes.readInt16LE(offset) > 0 && bytes.readInt16LE(offset - 4) <= 0) count++;
  }
  return count * 2;
}

describe.runIf(enabled)('dual audio capture and linked editing in Electron', () => {
  it('opens a recovered half-length mic in the mixer and exports each original with a virtual silent tail', async () => {
    const run = await createTestRun(path.resolve('test-results/dual'), 'short-');
    const output = path.join(run, 'out');
    await mkdir(output);
    const store = new SessionStore(path.join(run, 'profile', 'audio-recorder', 'sessions'));
    const key = 'interrupted-pair';
    await store.ensure(key);
    const header = wavHeader({ sampleRate: 48000, channels: 2 }, 192000);
    const full = Buffer.concat([header, Buffer.alloc(192000, 10)]);
    const short = Buffer.concat([header, Buffer.alloc(96000, 6)]);
    await writeFile(path.join(store.directory(key), 'system.wav'), full);
    await writeFile(path.join(store.directory(key), 'input.wav'), short);
    await store.savePolicy(key, { system: 100, input: 100, keepTracks: true });
    const media = await launchMediaApp({ run, fakeAudioInput: true, size: { width: 1080, height: 860 } });
    const { app, page } = media;
    const id = (name: string) => page.getByTestId(name);
    page.setDefaultTimeout(12000);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { directory: output });
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.waitForFunction(() => (document.querySelector('[data-slot=tool-config-panel] input') as HTMLInputElement)?.value === 'out');
      await id('recorder-item-recover').click();
      await id('recorder-item-edit').click();
      expect(await id('stem-short-input').innerText()).toContain('00:00.500');
      const mix = (await readdir(output)).find(file => file.endsWith('.wav'))!;
      const micPath = path.join(output, mix + '.tracks', 'input.wav');
      expect((await readFile(micPath)).length).toBe(96044);
      await id('stem-short-input').scrollIntoViewIfNeeded();
      await settle(page);
      await page.screenshot({ path: path.join(run, 'short.png'), scale: 'css' });
      await id('stem-solo-system').click();
      await id('editor-export').click();
      await id('editor-output').waitFor();
      const base = path.join(output, path.parse(mix).name + '-剪辑');
      expect((await readFile(base + '.wav')).equals(full)).toBe(true);
      await id('stem-solo-input').click();
      await id('editor-export').click();
      await expect.poll(() => id('editor-output').allTextContents()).toEqual([expect.stringContaining('(1).wav')]);
      const solo = await readFile(base + ' (1).wav');
      expect(solo.length).toBe(full.length);
      expect(solo.subarray(44, 96044).equals(short.subarray(44))).toBe(true);
      expect(solo.subarray(96044).every(byte => byte === 0)).toBe(true);
      expect((await readFile(micPath)).length).toBe(96044);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 60000);

  it('records two distinct tones, verifies dry tracks and the mix, edits, then keeps only a mix', async () => {
    const run = await createTestRun(path.resolve('test-results/dual'), 'capture-');
    const output = path.join(run, 'out');
    await mkdir(output);
    const media = await launchMediaApp({ run, fakeAudioInput: true, size: { width: 1080, height: 786 } });
    const { app, page } = media;
    page.setDefaultTimeout(12000);
    const id = (name: string) => page.getByTestId(name);
    const shot = async (name: string) => {
      await settle(page);
      await page.screenshot({ path: path.join(run, name + '.png'), scale: 'css' });
    };
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { directory: output });
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.waitForFunction(() => (document.querySelector('[data-slot=tool-config-panel] input') as HTMLInputElement)?.value === 'out');
      await id('recorder-format-wav').click();
      await id('recorder-source-dual').click();
      await id('recorder-device').click();
      await page.getByRole('option', { name: 'USB Microphone' }).click();
      expect(await id('dual-keep').isChecked()).toBe(true);
      await id('recorder-estimate').waitFor();
      await id('recorder-test-input').click();
      await expect.poll(() => id('dual-level-system').innerText()).toMatch(/^-?\d/);
      await expect.poll(() => id('dual-level-input').innerText()).toMatch(/^-?\d/);
      await id('recorder-test-input').click();
      await id('dual-check-result').waitFor();
      expect(await id('recorder-item').count()).toBe(0);
      expect(await readdir(output)).toEqual([]);
      await id('recorder-start').click();
      await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
      await openRoute(page, '/tools');
      await id('titlebar-dual').waitFor();
      await openRoute(page, route);
      await expect.poll(() => id('dual-level-system').innerText()).toMatch(/^-?\d/);
      await expect.poll(() => id('dual-level-input').innerText()).toMatch(/^-?\d/);
      await page.waitForTimeout(1100);
      await id('audio-recorder').evaluate(node => node.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(400);
      await shot('record');
      await id('recorder-pause').click();
      await page.waitForSelector('[data-testid=recorder-panel][data-phase=paused]');
      const time = await id('recorder-clock').innerText();
      await page.waitForTimeout(550);
      expect(await id('recorder-clock').innerText()).toBe(time);
      await id('recorder-pause').click();
      await page.waitForTimeout(1000);
      await id('recorder-stop').click();
      await id('recording-track-system').waitFor();
      await id('recording-track-input').waitFor();
      const names = await readdir(output);
      const mixName = names.find(name => name.endsWith('.wav'))!;
      const dir = path.join(output, mixName + '.tracks');
      const [mix, system, input] = await Promise.all([path.join(output, mixName), path.join(dir, 'system.wav'), path.join(dir, 'input.wav')].map(file => readFile(file)));
      expect(input.length).toBe(system.length);
      expect(input.length).toBe(mix.length);
      expect(mix.length).toBeGreaterThan(192044);
      expect(Math.abs(frequency(system) - 440)).toBeLessThanOrEqual(4);
      expect(Math.abs(frequency(input) - 1000)).toBeLessThanOrEqual(4);
      let error = 0;
      for (let i = 44; i < mix.length; i += 2) {
        error = Math.max(error, Math.abs(mix.readInt16LE(i) - (system.readInt16LE(i) + input.readInt16LE(i)) / 2));
      }
      expect(error).toBeLessThanOrEqual(1);
      expect(JSON.parse(await readFile(path.join(dir, 'tracks.json'), 'utf8')).pauses).toHaveLength(1);
      await id('recorder-item-edit').click();
      await id('editor-export-mix').waitFor();
      expect(await id('editor-export-mix').getAttribute('data-route')).toBe('both');
      expect(await id('editor-restore-mix').count()).toBe(0);
      await id('stem-solo-input').click();
      expect(await id('editor-export-mix').getAttribute('data-route')).toBe('input');
      await id('editor-restore-mix').click();
      expect(await id('editor-export-mix').getAttribute('data-route')).toBe('both');
      await id('stem-solo-input').click();
      await id('editor-export').click();
      await id('editor-output').waitFor();
      const solo = await readFile(path.join(output, path.parse(mixName).name + '-剪辑.wav'));
      expect(Math.abs(frequency(solo) - 1000)).toBeLessThanOrEqual(4);
      await id('editor-undo').click();
      for (const [side, value] of [['start', '0.25'], ['end', '0.75']]) {
        await id('editor-' + side).fill(value);
        await id('editor-' + side).press('Enter');
      }
      await id('stem-range-input').click();
      expect(await id('editor-export-mix').getAttribute('data-route')).toBe('both');
      expect(await id('editor-export-mix').innerText()).toContain('局部静音');
      await page.locator('[data-sonner-toast]').first().waitFor({ state: 'hidden' });
      await page.getByTestId('audio-editor').evaluate(node => node.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(400);
      await shot('editor');
      await id('editor-export').click();
      await expect.poll(() => id('editor-output').allTextContents()).toEqual([expect.stringContaining('(1).wav')]);
      const muted = await readFile(path.join(output, path.parse(mixName).name + '-剪辑 (1).wav'));
      expect(muted.length).toBe(mix.length);
      expect(Math.abs(frequency(muted) - 440)).toBeLessThanOrEqual(4);
      expect((await readFile(path.join(dir, 'input.wav'))).equals(input)).toBe(true);
      await setWindowSize(media, { width: 790, height: 660 });
      await setAppearance(page, { theme: 'dark', language: 'en', route });
      await id('recorder-source-dual').click();
      await id('dual-keep').uncheck();
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await shot('narrow');
      await id('recorder-format-' + lossy).click();
      await id('recorder-start').click();
      await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
      await page.waitForTimeout(1000);
      await id('recorder-stop').click();
      await expect.poll(() => page.locator('[data-testid=recorder-item][data-status=done]').count(), { timeout: 10000 }).toBe(2);
      expect((await readdir(output)).filter(name => name.endsWith('.tracks'))).toHaveLength(1);
      expect((await readdir(output)).filter(name => name.endsWith('.' + lossy))).toHaveLength(1);
      const sessions = path.join(run, 'profile', 'audio-recorder', 'sessions');
      for (const session of await readdir(sessions)) {
        expect((await readdir(path.join(sessions, session))).filter(f => f.endsWith('.wav'))).toEqual([]);
      }
      await openRoute(page, '/tools');
      await id('titlebar-dual').waitFor({ state: 'hidden' });
      for (const language of ['ja', 'zh-Hant'] as const) {
        await setAppearance(page, { theme: 'dark', language, route });
        await id('recorder-source-dual').click();
        await id('dual-mixer').waitFor();
        expect(await hasHorizontalOverflow(page)).toBe(false);
        await shot(language);
      }
      expect(media.errors).toEqual([]);
    } catch (e) {
      console.log(run, (await page.locator('body').innerText()).slice(-1200), media.mainLog.slice(-6), media.errors);
      await shot('failure');
      throw e;
    } finally { await media.close(); }
  }, 110000);
});
