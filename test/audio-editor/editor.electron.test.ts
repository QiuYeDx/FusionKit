import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, rename } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { BUNDLED_FFMPEG, MEDIA_TOOLS_HOST, dropFiles, hasHorizontalOverflow, launchMediaApp, lavfi, makeMedia, openRoute, setAppearance, setWindowSize, settle, stubDialogs } from '../media-converter/helpers/media-ui';
import { parseWavHeader } from '../../electron/main/audio-recorder/wav';

const route = '/tools/media/editor';
const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_EDITOR_E2E === '1';
const formats = ['FLAC', 'MP3', 'M4A', 'Opus'];
const copy = 'music-剪辑.flac';
async function pick(page: Page, id: string, option: string | RegExp) {
  await page.getByTestId('editor-' + id).click();
  await page.getByRole('option', { name: option }).click();
  await page.getByRole('listbox').waitFor({ state: 'detached' });
}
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
      await id('fine').click();
      await id('start-later').click();
      expect(await id('start').inputValue()).toBe('00:08.010');
      await id('start-earlier').click();
      expect(await id('start').inputValue()).toBe('00:08.000');
      await id('selection-fade').click();
      await page.getByRole('option', { name: '50 ms', exact: true }).click();
      await id('undo').click();
      await id('fine').click();
      await id('loop').click();
      expect(await id('loop').getAttribute('aria-pressed')).toBe('true');
      await id('loop').click();
      await page.getByTestId('audio-versions').click();
      await page.getByTestId('version-name').fill('完整旁白');
      await page.getByTestId('version-create').click();
      await page.getByTestId('version-restore').waitFor();
      await page.keyboard.press('Escape');
      await id('keep').click();
      expect(await id('duration').innerText()).toBe('00:03.000');
      await page.getByTestId('audio-versions').click();
      await page.getByTestId('version-restore').click();
      await page.getByTestId('version-confirm').click();
      await expect.poll(() => id('duration').innerText()).toBe('00:24.000');
      expect(await id('start').inputValue()).toBe('00:08.000');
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
      await pick(page, 'scope', '按片段分别保存');
      await id('undo').click();
      await page.getByTestId('export-scope-issue').waitFor();
      expect(await id('export').isDisabled()).toBe(true);
      expect(await id('scope').innerText()).toContain('按片段分别保存');
      await page.getByTestId('export-switch-all').click();
      await id('delete').click();
      await id('undo').click();
      await id('redo').click();
      const custom = page.getByTestId('export-name');
      await custom.fill('片?头/试剪.wav');
      expect(await page.getByTestId('export-planned-name').innerText()).toBe('片头试剪.wav');
      await custom.clear();
      await id('export').click();
      await id('output').waitFor();
      const copy = path.join(path.dirname(file), '旁白-剪辑.wav');
      const result = await readFile(copy);
      expect(parseWavHeader(result)?.dataBytesInHeader).toBe(21 * 96000);
      expect(result.subarray(44).equals(Buffer.concat([source.subarray(source.length - 24 * 96000, source.length - 16 * 96000), source.subarray(source.length - 13 * 96000)]))).toBe(true);
      expect((await readFile(file)).equals(source)).toBe(true);
      await time('start', '1');
      await time('end', '4');
      await pick(page, 'scope', '只导出选区');
      await id('clear').click();
      await page.getByTestId('export-scope-issue').waitFor();
      expect(await id('scope').innerText()).toContain('只导出选区');
      expect(await id('export').isDisabled()).toBe(true);
      await time('start', '1');
      await time('end', '4');
      expect(await id('export').innerText()).toContain('00:03.000');
      // The chosen directory has disappeared. Keep the selection and retry into a working one.
      const gone = path.join(run, 'missing-output-directory');
      await stubDialogs(app, { directory: gone });
      await id('directory').click();
      await expect.poll(() => id('directory').getAttribute('title')).toBe(gone);
      await id('export').click();
      await page.getByTestId('export-problem').waitFor();
      expect(await page.getByTestId('export-problem').getAttribute('data-reason')).toBe('directory');
      expect(await id('start').inputValue()).toBe('00:01.000');
      expect(await id('end').inputValue()).toBe('00:04.000');
      await stubDialogs(app, { directory: path.dirname(file) });
      await page.getByTestId('export-change-folder').click();
      await expect.poll(() => id('directory').getAttribute('title')).toBe(path.dirname(file));
      await page.getByTestId('export-retry').click();
      await expect.poll(() => id('output').allTextContents()).toEqual([expect.stringContaining('旁白-剪辑 (1).wav')]);
      expect(await readdir(path.dirname(file))).toHaveLength(3);
      const name = (await readdir(path.dirname(file))).find(name => name.includes('剪辑') && name !== path.basename(copy))!;
      expect(name).toBe('旁白-剪辑 (1).wav');
      expect((await readFile(path.join(path.dirname(file), name))).length).toBe(44 + 3 * 96000);
      await id('transcribe').click();
      await page.waitForURL(/studio.*transcription/);
      await openRoute(page, route);
      await id('scope').waitFor();
      expect(await id('scope').innerText()).toContain('只导出选区');
      expect(await id('export').innerText()).toContain('00:03.000');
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
      await page.getByTestId('editor-end').fill('0.5');
      await page.getByTestId('editor-end').press('Enter');
      await pick(page, 'scope', '只导出选区');
      await dropFiles(page, '[data-testid=editor-timeline]', [file]);
      await page.getByText('03:00:00.000', { exact: true }).first().waitFor();
      expect(await page.getByTestId('editor-scope').innerText()).toContain('整段成品');
      await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached' });
      await pick(page, 'fadeIn', '3 秒');
      const tail = await page.evaluate(async () => {
        const api = window.audioEditor!;
        const project = await api.resume();
        if (!project || project === 'missing') return null;
        return (await api.peaks({ id: project.id, track: project.tracks[0].index, block: 359 })).peaks.length;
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
      expect(await page.getByTestId('editor-fadeIn').innerText()).toBe('3 秒');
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
      await pick(page, 'fadeOut', '1 秒');
      const edited = await id('duration').innerText();
      await page.getByRole('button', { name: '保存到原文件夹' }).click();
      for (const format of formats) {
        await pick(page, 'format', new RegExp(format));
        expect(await id('bitrate').count()).toBe(format === 'FLAC' ? 0 : 1);
        await id('export').click();
        await expect.poll(() => id('output').allTextContents(), { timeout: 15000 }).toEqual([expect.stringContaining('music-剪辑.' + format.toLowerCase())]);
      }
      expect((await readFile(original)).equals(bytes)).toBe(true);
      await dropFiles(page, '[data-testid=editor-timeline]', [path.join(run, copy)]);
      await page.getByText(copy, { exact: true }).waitFor();
      expect(await id('fadeOut').innerText()).toBe('关闭');
      await dropFiles(page, '[data-testid=editor-timeline]', [original]);
      await page.getByText('music.mp3', { exact: true }).waitFor();
      expect(await id('duration').innerText()).toBe(edited);
      expect(await id('fadeOut').innerText()).toBe('1 秒');
      await id('reset').click();
      expect(await id('fadeOut').innerText()).toBe('关闭');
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
          api.exportCopy({ ...args, edit: { ...p.edit, parts: [{ start: 0, end: 48000 * 900 }] }, format: 'wav', bitrate: 192, scope: 'all' }),
          api.exportCopy({ ...args, edit: { ...p.edit, selection: { start: 0, end: 0 } }, format: 'wav', bitrate: 192, scope: 'selection' }),
          api.exportCopy({ ...args, edit: { ...p.edit, parts: [{ start: 0, end: 48000 }], cursor: 0, selection: { start: 0, end: 0 } }, format: 'wav', bitrate: 192, scope: 'clips' }),
        ]);
        return results.map(r => r.status);
      });
      expect(invalid).toEqual(Array(6).fill('rejected'));
      // Windows cannot rename an input while ffmpeg still has the last waveform block open.
      await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached' });
      await page.getByText(/正在载入/).waitFor({ state: 'hidden' });
      await id('start').fill('1'); await id('start').press('Enter');
      await id('end').fill('2'); await id('end').press('Enter');
      await pick(page, 'scope', '只导出选区');
      const moved = path.join(path.dirname(original), 'relocated.mp3');
      await rename(original, moved);
      await id('export').click();
      await page.getByRole('alert').filter({ hasText: /导出失败/ }).waitFor();
      expect(await page.getByTestId('export-problem').getAttribute('data-reason')).toBe('source');
      expect(await page.getByTestId('export-retry').count()).toBe(0);
      expect((await readdir(path.dirname(original))).some(name => name.includes('partial') || name.endsWith('.wav'))).toBe(false);
      await stubDialogs(app, { files: [moved] });
      await page.getByTestId('export-relink').click();
      await page.getByText('relocated.mp3', { exact: true }).first().waitFor();
      expect(await id('scope').innerText()).toContain('只导出选区');
      expect(await id('export').innerText()).toContain('00:01.000');
      expect(await id('duration').innerText()).toBe(edited);
    } catch (e) {
      console.log(run, (await page.locator('body').innerText()).slice(-800));
      throw e;
    } finally { await media.close(); }
  }, 100000);

  it.runIf(process.env.FUSIONKIT_MEDIA_ACCEPTANCE === '1')('decodes both named pieces in all five audio formats in the right order', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-editor'), 'formats-');
    const file = await makeMedia(run, '两句.wav', [...lavfi.tone({ seconds: 2 }), ...lavfi.tone({ seconds: 4, frequency: 880 }),
      '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1', '-c:a', 'pcm_s16le']);
    const original = await readFile(file);
    const media = await launchMediaApp({ run, size: { width: 1180, height: 880 } });
    const { page } = media;
    const id = (key: string) => page.getByTestId('editor-' + key);
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await dropFiles(page, '[data-testid=editor-picker]', [file]);
      await id('end').fill('2'); await id('end').press('Enter');
      await id('split').click();
      await pick(page, 'scope', '按片段分别保存');
      for (const [index, name] of ['开场', '答复'].entries()) {
        const label = id('piece-name').nth(index);
        await label.fill(name);
        await label.press('Enter');
      }
      for (const format of ['WAV', ...formats]) {
        await pick(page, 'format', new RegExp(format));
        await id('export').click();
        const names = ['两句-剪辑-01 开场', '两句-剪辑-02 答复'].map(base => base + '.' + format.toLowerCase());
        await expect.poll(() => id('output').getByRole('status').getAttribute('title'), { timeout: 30_000 }).toBe(names.join('\n'));
        for (const [index, name] of names.entries()) {
          const samples = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-xerror', '-i', path.join(path.dirname(file), name),
            '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'], { timeout: 20_000, windowsHide: true });
          expect(Math.abs(samples.length / 96000 - (index === 0 ? 2 : 4))).toBeLessThan(0.05);
          let hz = 0;
          for (let i = 48000; i < 144000; i += 2) if (samples.readInt16LE(i) > 0 && samples.readInt16LE(i - 2) <= 0) hz++;
          expect(Math.abs(hz - (index === 0 ? 440 : 880))).toBeLessThanOrEqual(4);
        }
      }
      expect((await readFile(file)).equals(original)).toBe(true);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 180_000);

  it('shortens long pauses, sets the volume of a selection and saves named clips', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-editor'), 'pauses-');
    // Speech in 0-4, 6-10 and 13-16 s over a faint room tone.
    const file = await makeMedia(run, '访谈.wav', ['-f', 'lavfi', '-i',
      "aevalsrc='0.002*sin(2*PI*90*t)+0.4*sin(2*PI*300*t)*(lt(t,4)+between(t,6,10)+gte(t,13))':s=48000:d=16", '-c:a', 'pcm_s16le']);
    const media = await launchMediaApp({ run, size: { width: 1180, height: 880 } });
    const { app, page } = media;
    page.setDefaultTimeout(12000);
    const id = (name: string) => page.getByTestId('editor-' + name);
    const shot = async (name: string) => { await settle(page); await page.screenshot({ path: path.join(run, name + '.png'), scale: 'css', fullPage: true }); };
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { files: [file] });
      await id('picker').getByRole('button').click();
      await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached' });
      await page.getByTestId('pause-find').click();
      await expect.poll(() => page.getByTestId('pause-row').count()).toBe(2);
      await expect.poll(() => page.getByTestId('editor-mark').count()).toBe(2);
      await page.getByTestId('pause-row').last().getByRole('checkbox').click();
      expect(await page.getByTestId('pause-apply').innerText()).toMatch(/缩短 1 处/);
      await shot('pauses');
      await page.getByTestId('pause-row').last().getByRole('checkbox').click();
      await page.getByTestId('pause-row').first().getByTestId('pause-hear').click();
      await expect.poll(() => id('play').getAttribute('data-mode')).toBe('seam');
      await expect.poll(() => id('play').getAttribute('data-mode'), { timeout: 8000 }).toBe('idle');
      await page.getByTestId('pause-apply').click();
      await page.getByTestId('pause-none').waitFor();
      // 16 s less (2 - 0.3) and (3 - 0.3).
      expect(await id('duration').innerText()).toMatch(/^00:11\.[56]/);
      expect(await id('clip').count()).toBe(0);
      // Two clips, the first with a silent second in it.
      for (const [field, value] of [['start', '1'], ['end', '2']]) { await id(field).fill(value); await id(field).press('Enter'); }
      await id('level-mute').click();
      await id('level').waitFor();
      await id('level-gain').focus();
      expect(await id('level-gain').inputValue()).toBe('0');
      await id('end').fill('4.15'); await id('end').press('Enter');
      await id('split').click();
      await expect.poll(() => id('clip').count()).toBe(2);
      await pick(page, 'scope', '按片段分别保存');
      await id('piece-name').last().fill('回答/一');
      await id('piece-name').last().press('Enter');
      await expect.poll(() => id('piece').last().innerText()).toContain('访谈-剪辑-02 回答一.wav');
      // The compact timeline deliberately hides the clip list while editing the name in the export panel.
      await settle(page);
      if (await id('undock').isVisible()) await id('undock').click();
      await id('clip').last().waitFor({ state: 'visible' });
      await expect.poll(() => id('clip').last().innerText()).toContain('回答一');
      await pick(page, 'format', /MP3/);
      await pick(page, 'bitrate', '128 kbps');
      await pick(page, 'fadeIn', '0.5 秒');
      await shot('clips');
      await id('export').click();
      await page.getByText('已保存 2 个文件').waitFor();
      const names = (await readdir(path.dirname(file))).sort();
      expect(names).toEqual(['访谈-剪辑-01.mp3', '访谈-剪辑-02 回答一.mp3', '访谈.wav'].sort());
      await shot('saved');
      // The same again as WAV: numbered as a set, and the silence is in the file.
      await pick(page, 'format', /WAV/);
      await id('export').click();
      await expect.poll(async () => (await readdir(path.dirname(file))).filter(name => name.endsWith('.wav')).length).toBe(3);
      const first = await readFile(path.join(path.dirname(file), '访谈-剪辑-01.wav'));
      const loudest = (from: number, to: number) => {
        let peak = 0;
        for (let i = 44 + Math.round(from * 48000) * 2; i < 44 + Math.round(to * 48000) * 2; i += 2) peak = Math.max(peak, Math.abs(first.readInt16LE(i)));
        return peak;
      };
      expect(loudest(1.01, 1.99)).toBe(0);
      expect(loudest(2.1, 3)).toBeGreaterThan(12000);
      await id('convert').click();
      await page.waitForURL(/media\/converter/);
      await setWindowSize(media, { width: 790, height: 700 });
      for (const [language, theme] of [['en', 'dark'], ['ja', 'light']] as const) {
        await setAppearance(page, { language, theme, route });
        await id('duration').waitFor();
        // The edit, its names and its volumes are there again; the format is remembered.
        expect(await id('clip').count()).toBe(2);
        expect(await id('format').innerText()).toContain('WAV');
        await pick(page, 'scope', /per clip|クリップごと/);
        await page.getByTestId('pause-find').click();
        await page.getByTestId('pause-min').waitFor();
        await page.getByTestId('pause-threshold').waitFor();
        expect(await hasHorizontalOverflow(page)).toBe(false);
        await shot(language);
      }
      expect(media.errors).toEqual([]);
    } catch (e) {
      console.log(run, (await page.locator('body').innerText()).slice(-900));
      await shot('failure').catch(() => undefined);
      throw e;
    } finally { await media.close(); }
  }, 120000);

  it('reduces noise, evens out the volume, compares with the original while playing and exports what was heard', async () => {
    const run = await createTestRun(path.resolve('test-results/audio-editor'), 'sound-');
    // A loud and a quiet speaker over hiss and hum; 5-8 s and 13-16 s hold only the background.
    const file = await makeMedia(run, '对谈.wav', ['-f', 'lavfi', '-i',
      "aevalsrc='0.006*(2*random(0)-1)+0.006*sin(2*PI*50*t)+(0.25*lt(t,5)+0.04*between(t,8,13))*(0.6+0.4*sin(2*PI*3*t))*(sin(2*PI*220*t)+0.5*sin(2*PI*880*t))':s=48000:d=16", '-c:a', 'pcm_s16le']);
    const music = await makeMedia(run, '长音.wav', [...lavfi.tone({ seconds: 6, frequency: 300 }), '-c:a', 'pcm_s16le']);
    const media = await launchMediaApp({ run, size: { width: 1180, height: 880 } });
    const { app, page } = media;
    page.setDefaultTimeout(12000);
    const id = (name: string) => page.getByTestId('editor-' + name);
    const sound = (name: string) => page.getByTestId('sound-' + name);
    const shot = async (name: string) => { await settle(page); await page.screenshot({ path: path.join(run, name + '.png'), scale: 'css' }); };
    const loud = (wav: Buffer, from: number, to: number) => {
      let sum = 0;
      for (let i = 44 + from * 96000; i < 44 + to * 96000; i += 2) sum += (wav.readInt16LE(i) / 32768) ** 2;
      return 10 * Math.log10(sum / ((to - from) * 48000));
    };
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { files: [file] });
      await id('picker').getByRole('button').click();
      await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached' });
      await sound('denoise').click();
      await sound('sample').waitFor();
      expect(await sound('sample').innerText()).toMatch(/^00:(05|06|07|13|14|15)/);
      await sound('strong').click();
      await sound('leveling').click();
      await expect.poll(() => sound('loudness').innerText(), { timeout: 8000 }).toMatch(/→ −16\.0 LUFS$/);
      await shot('result');
      await id('play').click();
      await expect.poll(() => id('cursor').innerText(), { timeout: 8000 }).toMatch(/^00:01\./);
      await page.keyboard.press('b');
      await expect.poll(() => sound('original').getAttribute('aria-checked')).toBe('true');
      // Comparing neither stops nor restarts the sound.
      expect(await id('play').getAttribute('data-mode')).toBe('play');
      await expect.poll(() => id('cursor').innerText(), { timeout: 8000 }).toMatch(/^00:02\./);
      await shot('original');
      await sound('result').click();
      await id('play').click();
      await id('export').click();
      await id('output').waitFor();
      const [before, after] = await Promise.all([file, path.join(path.dirname(file), '对谈-剪辑.wav')].map(name => readFile(name)));
      expect(after.length - 44).toBe(16 * 96000);
      const source = before.subarray(before.length - 16 * 96000 - 44);
      expect(loud(source, 1, 4) - loud(source, 9, 12)).toBeGreaterThan(14);
      expect(loud(after, 1, 4) - loud(after, 9, 12)).toBeLessThan(10);
      // The background is further below the voice than it was.
      expect((loud(after, 1, 4) - loud(after, 6, 7)) - (loud(source, 1, 4) - loud(source, 6, 7))).toBeGreaterThan(12);
      const same = await page.evaluate(async () => {
        const p = await window.audioEditor!.resume();
        if (!p || p === 'missing') return null;
        const data = await window.audioEditor!.preview({ id: p.id, track: p.track!, edit: p.edit!, start: 48000 * 3, end: 48000 * 3 + 4800 });
        return typeof data === 'string' ? null : Array.from(data);
      });
      expect(after.subarray(44 + 3 * 96000, 44 + 3 * 96000 + 9600).equals(Buffer.from(same!))).toBe(true);
      await setWindowSize(media, { width: 790, height: 700 });
      for (const [language, theme] of [['en', 'dark'], ['ja', 'light']] as const) {
        await setAppearance(page, { language, theme, route });
        await sound('loudness').waitFor();
        expect(await sound('strong').getAttribute('aria-checked')).toBe('true');
        await sound('loudness').scrollIntoViewIfNeeded();
        expect(await hasHorizontalOverflow(page)).toBe(false);
        await shot(language);
      }
      await setAppearance(page, { language: 'zh', theme: 'light', route });
      await dropFiles(page, '[data-testid=editor-timeline]', [music]);
      await page.getByText('长音.wav', { exact: true }).waitFor();
      await sound('denoise').click();
      await page.getByText(/没有找到只有背景声的部分/).waitFor();
      expect(await sound('denoise').isChecked()).toBe(false);
      expect(await sound('learn').isDisabled()).toBe(true);
      for (const [field, value] of [['start', '1'], ['end', '2']]) { await id(field).fill(value); await id(field).press('Enter'); }
      await sound('learn').click();
      expect(await sound('sample').innerText()).toBe('00:01.0 – 00:02.0');
      expect(media.errors).toEqual([]);
    } catch (e) {
      console.log(run, (await page.locator('body').innerText()).slice(-900));
      await shot('failure').catch(() => undefined);
      throw e;
    } finally { await media.close(); }
  }, 120000);
});
