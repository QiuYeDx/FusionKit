import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parseWavHeader } from '../../electron/main/audio-recorder/wav';
import { MEDIA_TOOLS_HOST, dropFiles, hasHorizontalOverflow, launchMediaApp, makeMedia, setAppearance, setWindowSize, settle } from '../media-converter/helpers/media-ui';
import { createTestRun } from '../support/testRun';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_EDITOR_E2E === '1';
describe.runIf(enabled)('speed of the audio editor in Electron', () => {
  it('changes the whole and a part, plays it in step and saves it with the pitch it had', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-editor'), 'speed-');
    const file = await makeMedia(run, '讲座.wav', ['-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*if(between(t,4,8),660,440)*t)':s=48000:d=12", '-c:a', 'pcm_s16le']);
    const media = await launchMediaApp({ run, size: { width: 1080, height: 860 } });
    const { page } = media;
    page.setDefaultTimeout(12000);
    const id = (name: string) => page.getByTestId('editor-' + name);
    const choose = async (name: string, option: string) => {
      await id(name).click();
      await page.getByRole('option', { name: option, exact: true }).click();
      await page.getByRole('listbox').waitFor({ state: 'detached' });
    };
    const select = async (from: string, to: string) => { for (const [name, value] of [['start', from], ['end', to]]) { await id(name).fill(value); await id(name).press('Enter'); } };
    const seconds = async (name: string) => (await id(name).innerText()).match(/[\d:.]+/)![0].split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    let last = '';
    const save = async () => {
      await id('export').click();
      const name = () => id('output').getByRole('status').innerText({ timeout: 500 }).catch(() => last);
      await expect.poll(name).not.toBe(last);
      last = await name();
      const wav = await readFile(path.join(path.dirname(file), last));
      const { channels, dataBytesInHeader } = parseWavHeader(wav)!;
      const frames = dataBytesInHeader / 2 / channels;
      const pitch = (from: number, to: number) => {
        let count = 0;
        for (let i = Math.round(from * 48000) + 1; i < to * 48000; i++) if (wav.readInt16LE(44 + (i - 1) * channels * 2) <= 0 && wav.readInt16LE(44 + i * channels * 2) > 0) count++;
        return count / (to - from);
      };
      return { frames, pitch };
    };
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/editor' });
      await dropFiles(page, '[data-testid=editor-picker]', [file]);
      await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached' });
      expect(await id('pace').isDisabled()).toBe(true);
      expect(await id('result').count()).toBe(0);
      await choose('speed', '2×');
      expect(await seconds('result')).toBeCloseTo(6, 2);
      await select('00:04.000', '00:08.000');
      await choose('pace', '4×');
      expect(await seconds('result')).toBeCloseTo(5, 2);
      expect(await id('label').innerText()).toBe('4×');
      expect(await seconds('duration')).toBeCloseTo(12, 2);
      await settle(page);
      await page.screenshot({ path: path.join(run, 'speed.png'), scale: 'css', fullPage: true });

      // 12 s of timeline in 5 s: two at twice the speed, one at four times, two at twice again.
      await select('00:00.000', '00:00.000');
      await page.evaluate(() => {
        const log: [number, number][] = [];
        Object.assign(window, { speedLog: log });
        const cursor = document.querySelector('[data-testid=editor-cursor]')!;
        new MutationObserver(() => {
          const at = cursor.textContent!.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
          if (at > 0) log.push([performance.now() / 1000, at]);
        }).observe(cursor, { childList: true, characterData: true, subtree: true });
      });
      await id('play').click();
      await expect.poll(() => id('play').getAttribute('data-mode'), { timeout: 9000, interval: 100 }).toBe('play');
      await expect.poll(() => id('play').getAttribute('data-mode'), { timeout: 9000, interval: 100 }).toBe('idle');
      const log = await page.evaluate(() => (window as unknown as { speedLog: [number, number][] }).speedLog);
      const rate = (from: number, to: number) => {
        const part = log.filter(([, at]) => at >= from && at <= to), [a, b] = [part[0], part.at(-1)!];
        return (b[1] - a[1]) / (b[0] - a[0]);
      };
      console.log('speeds heard', rate(0.2, 3.8).toFixed(2), rate(4.2, 7.8).toFixed(2), rate(8.2, 11.5).toFixed(2));
      expect(Math.abs(rate(0.2, 3.8) - 2)).toBeLessThan(0.2);
      expect(Math.abs(rate(4.2, 7.8) - 4)).toBeLessThan(0.5);
      expect(Math.abs(rate(8.2, 11.5) - 2)).toBeLessThan(0.2);

      const whole = await save();
      expect(last).toBe('讲座-剪辑.wav');
      expect(whole.frames).toBe(5 * 48000);
      expect(Math.abs(whole.pitch(0.2, 1.8) - 440)).toBeLessThan(3);
      expect(Math.abs(whole.pitch(2.1, 2.9) - 660)).toBeLessThan(5);
      expect(Math.abs(whole.pitch(3.2, 4.8) - 440)).toBeLessThan(3);

      // A selection alone, across the change; and back to the start by undoing.
      await select('00:06.000', '00:10.000');
      await id('scope').click();
      await page.getByRole('option', { name: '只导出选区' }).click();
      expect(await id('export').innerText()).toContain('00:01.500');
      expect((await save()).frames).toBe(1.5 * 48000);
      await id('undo').click();
      expect(await id('label').count()).toBe(0);
      await id('undo').click();
      expect(await id('speed').innerText()).toBe('1×');
      expect(await id('result').count()).toBe(0);
      await id('redo').click();
      await setWindowSize(media, { width: 790, height: 760 });
      await setAppearance(page, { theme: 'dark', language: 'en', route: '/tools/media/editor' });
      await expect.poll(() => id('speed').innerText()).toBe('2×');
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await settle(page);
      await page.screenshot({ path: path.join(run, 'dark.png'), scale: 'css', fullPage: true });
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 90000);
});
