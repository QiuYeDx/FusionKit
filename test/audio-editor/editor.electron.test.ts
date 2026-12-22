import path from 'node:path';
import { readFile, readdir, rename } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, dropFiles, hasHorizontalOverflow, launchMediaApp, lavfi, makeMedia, openRoute, setAppearance, setWindowSize, settle, stubDialogs } from '../media-converter/helpers/media-ui';
import { parseWavHeader } from '../../electron/main/audio-recorder/wav';

const route = '/tools/media/editor';
const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_EDITOR_E2E === '1';
// Edited copies are WAV only on a Mac.
const mac = process.platform === 'darwin';
const formats = mac ? ['WAV'] : ['FLAC', 'MP3'];
const copy = 'music-剪辑.' + formats[0].toLowerCase();
describe.runIf(enabled)('audio editor in Electron', () => {
  it('returns continuous MP3 samples through the preview bridge and the exported WAV', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-editor'), 'seams-');
    const file = await makeMedia(run, 'tone.mp3', [...lavfi.tone({ seconds: 35, sampleRate: 44100, frequency: 913 }), '-c:a', 'libmp3lame']);
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    const { app, page } = media;
    page.setDefaultTimeout(18000);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { files: [file] });
      await page.getByTestId('editor-picker').getByRole('button').click();
      await page.getByTestId('editor-export').click();
      await page.getByTestId('editor-output').waitFor();
      const wav = await readFile(path.join(path.dirname(file), 'tone-剪辑.wav'));
      for (const second of [5, 30]) {
        const preview = await page.evaluate(async start => {
          const api = window.audioEditor!;
          const p = await api.resume();
          if (!p || p === 'missing') throw new Error('No source');
          const data = await api.preview({ id: p.id, track: p.track!, edit: p.edit!, start, end: start + 4800 });
          if (typeof data === 'string') throw new Error(data);
          return Array.from(data);
        }, second * 48000);
        expect(preview.length).toBe(9600);
        const offset = 44 + second * 96000;
        expect(wav.subarray(offset, offset + 9600).equals(Buffer.from(preview))).toBe(true);
        expect(wav.subarray(offset, offset + 96).some(byte => byte !== 0)).toBe(true);
      }
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 60000);

  it('edits a 24 s source, auditions a seam, checks the resulting audio and hands off the copy', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-editor'), 'edit-');
    const file = await makeMedia(run, '旁白.wav', [...lavfi.tone({ seconds: 24, frequency: 417 }), '-af', 'volume=3,tremolo=f=1.2:d=0.97,tremolo=f=6:d=0.75', '-c:a', 'pcm_s16le']);
    const source = await readFile(file);
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    const { app, page } = media;
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => console.log('renderer', e.message));
    const id = (name: string) => page.getByTestId('editor-' + name);
    const time = async (field: string, n: string) => {
      await id(field).fill(n);
      await id(field).press('Enter');
    };
    const shot = async (name: string) => {
      await settle(page);
      await page.screenshot({ path: path.join(run, name + '.png'), scale: 'css' });
    };
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools' });
      await page.locator('[data-tool-card=audioEditor]').click();
      await stubDialogs(app, { files: [file] });
      await id('picker').getByRole('button').click();
      await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached', timeout: 25000 });
      expect(await id('duration').innerText()).toBe('00:24.000');
      const rect = (await id('timeline').boundingBox())!;
      await page.mouse.move(rect.x + rect.width / 4, rect.y + 60);
      await page.mouse.down();
      await page.mouse.move(rect.x + rect.width / 2, rect.y + 60, { steps: 4 });
      await page.mouse.up();
      expect(await id('start').inputValue()).toMatch(/^00:0[56]/);
      await time('start', '8');
      await time('end', '00:11.000');
      await shot('editor');
      await id('preview').click();
      await expect.poll(() => id('cursor').innerText()).toMatch(/^00:08\./);
      await id('play').click();
      expect(await id('play').getAttribute('data-mode')).toBe('idle');
      await id('seam').click();
      await expect.poll(() => id('cursor').innerText(), { timeout: 7000 }).toMatch(/^00:11\.[1-9]/);
      await expect.poll(() => id('play').getAttribute('data-mode'), { timeout: 6000 }).toBe('idle');
      expect(await id('duration').innerText()).toBe('00:24.000');
      await id('delete').click();
      expect(await id('duration').innerText()).toBe('00:21.000');
      await page.keyboard.press('Control+z');
      expect(await id('duration').innerText()).toBe('00:24.000');
      expect(await id('start').inputValue()).toBe('00:08.000');
      await id('keep').click();
      expect(await id('duration').innerText()).toBe('00:03.000');
      await id('undo').click();
      // Pause leaves the playhead where playback stopped. Move it back to the selection end.
      await time('end', '11');
      expect(await id('cursor').innerText()).toBe('00:11.000');
      await id('split').click();
      expect(await id('clip').count()).toBe(2);
      await id('clip').last().click();
      expect(await id('start').inputValue()).toBe('00:11.000');
      await id('undo').click();
      await id('delete').click();
      await id('undo').click();
      await id('redo').click();
      await id('export').click();
      await id('output').waitFor();
      const copy = path.join(path.dirname(file), '旁白-剪辑.wav');
      const result = await readFile(copy);
      expect(parseWavHeader(result)?.dataBytesInHeader).toBe(21 * 96000);
      expect(result.subarray(44).equals(Buffer.concat([source.subarray(source.length - 24 * 96000, source.length - 16 * 96000), source.subarray(source.length - 13 * 96000)]))).toBe(true);
      expect((await readFile(file)).equals(source)).toBe(true);
      await time('start', '1');
      await time('end', '4');
      await id('scope').click();
      await page.getByRole('option').last().click();
      await id('export').click();
      // The first copy stays listed until this export ends.
      await expect.poll(() => id('output').allTextContents()).toEqual([expect.stringContaining('旁白-剪辑 (1).wav')]);
      expect(await readdir(path.dirname(file))).toHaveLength(3);
      const name = (await readdir(path.dirname(file))).find(name => name.includes('剪辑') && name !== path.basename(copy))!;
      expect(name).toBe('旁白-剪辑 (1).wav');
      expect((await readFile(path.join(path.dirname(file), name))).length).toBe(44 + 3 * 96000);
      await id('transcribe').click();
      await page.waitForURL(/studio.*transcription/);
      await openRoute(page, route);
      await id('convert').click();
      await page.waitForURL(/media\/converter/);
      await setWindowSize(media, { width: 790, height: 640 });
      for (const language of ['en', 'ja', 'zh-Hant'] as const) {
        await setAppearance(page, { language, theme: 'dark', route });
        await id('duration').waitFor();
        expect(await id('duration').innerText()).toBe('00:21.000');
        expect(await hasHorizontalOverflow(page)).toBe(false);
        await shot(language);
      }
    } catch (e) {
      console.log('run', run, (await page.locator('body').innerText()).slice(-900), media.mainLog.slice(-5));
      await shot('failure');
      throw e;
    } finally { await media.close(); }
  }, 120000);

  it('selects video audio, drops a new source, cancels and relinks a persisted draft after restart', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-editor'), 'resume-');
    const video = await makeMedia(run, 'dual.mp4', [...lavfi.video(), ...lavfi.tone(), ...lavfi.tone({ frequency: 880 }),
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'mpeg4', '-c:a', 'aac']);
    const file = await makeMedia(run, 'sample.flac', ['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=10800', '-c:a', 'flac']);
    const moved = path.join(path.dirname(file), 'moved.flac');
    const media = await launchMediaApp({ run });
    try {
      const { page } = media;
      page.setDefaultTimeout(15000);
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await dropFiles(page, '[data-testid=editor-picker]', [video]);
      await page.getByTestId('editor-track').last().click();
      expect(await page.evaluate(async () => {
        const p = await window.audioEditor!.resume();
        return p && p !== 'missing' ? p.tracks.length : 0;
      })).toBe(2);
      await page.getByTestId('editor-export').click();
      await page.getByTestId('editor-output').waitFor();
      const audio = await readFile(path.join(path.dirname(video), 'dual-剪辑.wav'));
      // The chosen second stream is 880 Hz. Count positive crossings away from AAC edge padding.
      let crossings = 0;
      for (let i = 44 + 48000; i < 44 + 144000; i += 2) {
        if (audio.readInt16LE(i) > 0 && audio.readInt16LE(i - 2) <= 0) crossings++;
      }
      expect(Math.abs(crossings - 880)).toBeLessThan(4);
      await dropFiles(page, '[data-testid=editor-timeline]', [file]);
      await page.getByText('03:00:00.000', { exact: true }).first().waitFor();
      await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached' });
      await page.getByTestId('editor-fadeIn').click();
      const tail = await page.evaluate(async () => {
        const api = window.audioEditor!;
        const project = await api.resume();
        if (!project || project === 'missing') return null;
        return (await api.peaks({ id: project.id, track: project.tracks[0].index, block: 359 })).length;
      });
      expect(tail).toBe(3000);
      await page.getByTestId('editor-export').click();
      await page.getByTestId('editor-cancel').click();
      await page.getByText('已取消导出').waitFor();
      expect((await readdir(path.dirname(file))).some(f => f.includes('partial') || f.startsWith('sample-'))).toBe(false);
    } catch (e) { console.log(run, (await media.page.locator('body').innerText()).slice(-800)); throw e; }
    finally { await media.close(); }
    await rename(file, moved);
    const again = await launchMediaApp({ run });
    try {
      const { page, app } = again;
      page.setDefaultTimeout(10000);
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { files: [video] });
      await page.getByTestId('editor-relink').click();
      await page.getByText(/文件与草稿不匹配/).first().waitFor();
      await stubDialogs(app, { files: [moved] });
      await page.getByTestId('editor-relink').click();
      expect(await page.getByTestId('editor-fadeIn').isChecked()).toBe(true);
    } finally { await again.close(); }
  }, 100000);

  it('renders the offered formats, restores per-source edits, protects against changed media and forged requests', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-editor'), 'encode-');
    const original = await makeMedia(run, 'music.mp3', [...lavfi.tone({ seconds: 36, sampleRate: 44100 }), '-ac', '2', '-c:a', 'libmp3lame']);
    const bytes = await readFile(original);
    const media = await launchMediaApp({ run });
    const { app, page } = media;
    const id = (name: string) => page.getByTestId('editor-' + name);
    page.setDefaultTimeout(14000);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { files: [original], directory: run });
      await id('picker').getByRole('button').click();
      await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached', timeout: 22000 });
      await id('timeline').focus();
      await page.keyboard.press('Shift+ArrowRight');
      await page.keyboard.press('i');
      await page.keyboard.press('Shift+ArrowRight');
      await page.keyboard.press('o');
      expect(await id('start').inputValue()).toBe('00:01.000');
      expect(await id('end').inputValue()).toBe('00:02.000');
      await id('end').focus();
      await page.keyboard.press('Delete');
      expect(await id('delete').isEnabled()).toBe(true);
      await id('timeline').focus();
      await page.keyboard.press('Delete');
      await id('fadeOut').click();
      const edited = await id('duration').innerText();
      await page.getByRole('button', { name: '保存到原文件夹' }).click();
      for (const format of formats) {
        if (mac) expect(await id('format').isDisabled()).toBe(true);
        else {
          await id('format').click();
          await page.getByRole('option', { name: new RegExp(format) }).click();
        }
        await id('export').click();
        await expect.poll(() => id('output').allTextContents(), { timeout: 15000 }).toEqual([expect.stringContaining('music-剪辑.' + format.toLowerCase())]);
      }
      expect((await readFile(original)).equals(bytes)).toBe(true);
      await dropFiles(page, '[data-testid=editor-timeline]', [path.join(run, copy)]);
      await page.getByText(copy, { exact: true }).waitFor();
      expect(await id('fadeOut').isChecked()).toBe(false);
      await dropFiles(page, '[data-testid=editor-timeline]', [original]);
      await page.getByText('music.mp3', { exact: true }).waitFor();
      expect(await id('duration').innerText()).toBe(edited);
      expect(await id('fadeOut').isChecked()).toBe(true);
      await id('reset').click();
      expect(await id('fadeOut').isChecked()).toBe(false);
      await id('undo').click();
      expect(await id('duration').innerText()).toBe(edited);
      const invalid = await page.evaluate(async () => {
        const api = window.audioEditor!;
        const p = await api.resume();
        if (!p || p === 'missing' || !p.edit || p.track === null) return null;
        const args = { id: p.id, track: p.track, edit: p.edit };
        const results = await Promise.allSettled([
          api.save({ ...args, id: crypto.randomUUID() }),
          api.peaks({ ...args, block: 1000 }),
          api.preview({ ...args, start: 0, end: 48000 * 30 }),
          api.exportCopy({ ...args, edit: { ...p.edit, parts: [{ start: 0, end: 48000 * 900 }] }, format: 'wav', selection: false }),
        ]);
        return results.map(r => r.status);
      });
      expect(invalid).toEqual(Array(4).fill('rejected'));
      // Windows cannot rename an input while ffmpeg still has the last waveform block open.
      await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached' });
      await page.getByText(/正在载入/).waitFor({ state: 'hidden' });
      await rename(original, original + '.moved');
      await id('export').click();
      await page.getByRole('alert').filter({ hasText: /导出失败/ }).waitFor();
      expect((await readdir(path.dirname(original))).some(name => name.includes('partial') || name.endsWith('.wav'))).toBe(false);
    } catch (e) {
      console.log(run, (await page.locator('body').innerText()).slice(-800));
      throw e;
    } finally { await media.close(); }
  }, 100000);
});
