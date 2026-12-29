import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, readdir, rename } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, BUNDLED_FFMPEG, BUNDLED_FFPROBE, dropFiles, hasHorizontalOverflow, launchMediaApp, lavfi, makeMedia, openRoute, setAppearance, setWindowSize, settle, stubDialogs } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';

const route = '/tools/media/trimmer';
const srt = '1\n00:00:01,000 --> 00:00:03,000\n保留 甲\n\n2\n00:00:07,000 --> 00:00:12,000\n跨越切点\n\n3\n00:00:08,500 --> 00:00:10,500\n删除 中间\n\n4\n00:00:12,000 --> 00:00:14,000\n保留 乙\n';
const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';
const probe = (file: string) => JSON.parse(execFileSync(BUNDLED_FFPROBE,
  ['-v','error','-show_streams','-show_format','-of','json',file], { windowsHide: true, encoding: 'utf8' }));
const pcm = (file: string) => execFileSync(BUNDLED_FFMPEG, ['-v','error','-i',file,'-map','0:a','-t','2','-ac','1','-ar','48000','-f','s16le','pipe:1'], { windowsHide: true });

describe.runIf(enabled)('video trimmer in Electron', () => {
  it('previews and trims long GOP footage, selects audio, maps imported and embedded captions, exports checked lines and keyframe copies', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'long-');
    const sub = path.join(run, 'dialogue.srt');
    await writeFile(sub, srt);
    const file = await makeMedia(run, '双音轨.mp4', [...lavfi.video({ seconds: 24 }), ...lavfi.tone({ seconds: 24 }), ...lavfi.tone({ seconds: 24, frequency: 880 }),
      '-i', sub, '-map','0:v','-map','1:a','-map','2:a','-map','3:s','-c:v',FIXTURE_H264,'-g','100','-b:v','600k','-c:a','aac','-c:s','mov_text']);
    const original = await readFile(file);
    const media = await launchMediaApp({ run, size: { width: 1180, height: 975 } });
    const { page, app } = media;
    page.setDefaultTimeout(13000);
    const id = (name: string) => page.getByTestId(name);
    const shot = async (name: string) => {
      await settle(page);
      await id('video-trimmer').evaluate(n => n.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(550);
      await page.screenshot({ path: path.join(run, name + '.png'), scale: 'css' });
    };
    async function time(field: string, n: string) {
      await id('editor-' + field).fill(n);
      await id('editor-' + field).press('Enter');
    }
    async function save() {
      // The previous export stays listed until this one ends, so its files are not ours.
      const before = (await page.evaluate(() => window.videoTrimmer!.status()))?.files ?? [];
      await id('trim-export').click();
      await expect.poll(async () => {
        const job = await page.evaluate(() => window.videoTrimmer!.status());
        return !!job && !job.running && (job.failure || job.files.join() !== before.join());
      }, { timeout: 20000 }).toBe(true);
      await id('trim-outputs').waitFor();
      const job = await page.evaluate(() => window.videoTrimmer!.status());
      expect(job?.failure).not.toBe(true);
      return job!.files.map(n => path.join(path.dirname(file), n));
    }
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools' });
      await page.locator('[data-tool-card=videoTrimmer]').click();
      await stubDialogs(app, { files: [file] });
      await id('trim-picker').getByRole('button').click();
      await id('trim-frame').waitFor({ timeout: 30000 });
      expect(await id('editor-duration').innerText()).toBe('00:24.000');
      await id('trim-next').click();
      expect(await id('editor-cursor').innerText()).toBe('00:00.040');
      await id('trim-audio').click();
      await page.getByRole('option').nth(1).click();
      await id('caption-embedded').click();
      await expect.poll(() => id('caption-row').count()).toBe(4);
      await time('start', '8');
      await time('end', '11');
      await id('trim-preview').click();
      await page.waitForFunction(() => (document.querySelector('video[data-testid=trim-video]') as HTMLVideoElement)?.currentTime > 0.05);
      await id('trim-play').click();
      await id('trim-delete').click();
      expect(await id('editor-duration').innerText()).toBe('00:21.000');
      expect(await id('caption-summary').innerText()).toContain('需复核 1');
      expect(await id('caption-row').last().innerText()).toContain('00:09.000');
      await shot('editor');
      const captionBase = path.join(path.dirname(file), '双音轨-字幕');
      await writeFile(captionBase + '.map.json', 'existing');
      await id('caption-save').click();
      await page.locator('[data-sonner-toast]', { hasText: '双音轨-字幕 (1).map.json' }).waitFor();
      expect(await readFile(captionBase + '.map.json', 'utf8')).toBe('existing');
      expect(await readFile(captionBase + ' (1).srt', 'utf8')).toContain('00:00:09,000 --> 00:00:11,000');
      const map = JSON.parse(await readFile(captionBase + ' (1).map.json', 'utf8'));
      expect(map.cues[1].review).toBe(true);
      expect(map.cues[2].output).toBeNull();
      const [out, subtitle, ...others] = await save();
      expect(others).toEqual([]);
      expect(probe(out).streams[0].nb_frames).toBe('525');
      const data = pcm(out);
      let crossings = 0;
      for (let i = 48000; i < 144000; i += 2) if (data.readInt16LE(i - 2) <= 0 && data.readInt16LE(i) > 0) crossings++;
      expect(Math.abs(crossings - 880)).toBeLessThan(5);
      const text = await readFile(subtitle, 'utf8');
      expect(text).toContain('00:00:09,000 --> 00:00:11,000');
      expect(text).not.toContain('删除 中间');
      await id('trim-undo').click();
      await time('start', '5.2');
      await time('end', '6.8');
      await id('trim-scope').click();
      await page.getByRole('option').nth(1).click();
      await id('editor-clear').click();
      await id('export-scope-issue').waitFor();
      expect(await id('trim-export').isDisabled()).toBe(true);
      expect(await id('trim-scope').innerText()).toContain('只导出选区');
      await time('start', '5.2');
      await time('end', '6.8');
      await id('export-scope-issue').waitFor({ state: 'hidden' });
      await id('trim-copy').click();
      expect(await id('trim-export').isDisabled()).toBe(true);
      expect(await id('trim-bounds').innerText()).toContain('00:04.000 – 00:08.000');
      await id('trim-copy-frames').locator('img').last().waitFor();
      await id('trim-copy-frames').evaluate(n => n.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(run, 'copy.png'), scale: 'css' });
      await id('trim-confirm').check();
      const [copy] = await save();
      expect(probe(copy).streams[0].nb_frames).toBe('100');
      await id('trim-exact').click();
      await stubDialogs(app, { files: [sub] });
      await id('caption-open').click();
      await page.getByText('dialogue.srt', { exact: true }).waitFor();
      await id('caption-search').fill('保留');
      await page.getByRole('button', { name: '勾选匹配项' }).click();
      expect(await id('caption-picked').innerText()).toContain('已选 2 句');
      await id('caption-search').fill('切点');
      await id('caption-add').click();
      expect(await id('caption-picked').innerText()).toContain('已选 3 句');
      await id('caption-search').fill('保留');
      await id('caption-match-options').click();
      await id('caption-replace').click();
      expect(await id('caption-picked').innerText()).toContain('已选 2 句');
      await id('caption-adjust').click();
      await id('caption-after').click();
      await page.getByRole('option', { name: '200 ms', exact: true }).click();
      expect(await id('caption-picked').innerText()).toContain('00:04.400');
      await id('caption-after').click();
      await page.getByRole('option', { name: '0 ms', exact: true }).click();
      await id('caption-keep').click();
      expect(await id('editor-duration').innerText()).toBe('00:04.000');
      await id('trim-scope').click();
      await page.getByRole('option').last().click();
      const split = await save();
      expect(split.filter(f => f.endsWith('.mp4')).map(f => probe(f).streams[0].nb_frames)).toEqual(['50','50']);
      // One draft per video. SRT sidecars never enter transcription.
      const batch = await page.evaluate(async () => (await window.videoTrimmer!.status())?.transcription);
      expect(batch?.count).toBe(2);
      const files = await page.evaluate(id => window.videoTrimmer!.transcriptionFiles({ id, indices: [1, 0] }), batch!.id);
      expect(files).toEqual(split.filter(f => f.endsWith('.mp4')).reverse());
      await id('view-export').click();
      await id('export-groups').waitFor();
      expect(await id('export-groups').getByRole('listitem').count()).toBe(2);
      expect(await id('export-result-file').count()).toBe(4);
      expect(await id('export-result-convert').count()).toBe(2);
      await page.keyboard.press('Escape');
      await id('export-results').waitFor({ state: 'hidden' });
      await id('trim-undo').click();
      await id('export-scope-issue').waitFor();
      expect(await id('trim-export').isDisabled()).toBe(true);
      expect((await readFile(file)).equals(original)).toBe(true);
      expect(await readFile(sub, 'utf8')).toBe(srt);
      expect(media.errors).toEqual([]);
    } catch (e) {
      console.log(run, (await page.locator('body').innerText()).slice(-1250), media.errors, media.mainLog.slice(-6));
      await page.screenshot({ path: path.join(run, 'failure.png') });
      throw e;
    } finally { await media.close(); }
  }, 140000);

  it('handles VFR, silent video, cancellation, restart, relink and audio text selection', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'vfr-');
    const file = await makeMedia(run, 'vfr.mp4', [...lavfi.video({ seconds: 12, rate: 30, size: '640x360' }),
      '-vf', "select='if(lt(t,5),not(mod(n,3)),1)'", '-fps_mode','vfr','-c:v',FIXTURE_H264,'-b:v','1M','-g','90']);
    const sub = path.join(run, 'external.srt');
    await writeFile(sub, srt);
    const media = await launchMediaApp({ run });
    try {
      const { page, app } = media;
      page.setDefaultTimeout(13000);
      await setAppearance(page, { theme: 'dark', language: 'en', route });
      await dropFiles(page, '[data-testid=trim-picker]', [file]);
      await page.getByTestId('trim-frame').waitFor({ timeout: 30000 });
      await page.getByTestId('trim-next').click();
      expect(await page.getByTestId('editor-cursor').innerText()).toBe('00:00.100');
      for (const [field, value] of [['start','2.04'],['end','7.12']]) {
        await page.getByTestId('editor-' + field).fill(value);
        await page.getByTestId('editor-' + field).press('Enter');
      }
      expect(await page.getByTestId('editor-end').inputValue()).toBe('00:07.133');
      await page.getByTestId('trim-delete').click();
      await page.getByTestId('trim-export').click();
      await page.waitForFunction(() => !!document.querySelector('[data-testid=trim-cancel]'));
      await page.getByTestId('trim-cancel').evaluate((el: HTMLButtonElement) => el.click());
      await expect.poll(() => page.evaluate(async () => (await window.videoTrimmer!.status())?.cancelled)).toBe(true);
      expect(await page.evaluate(async () => (await window.videoTrimmer!.status())?.problem)).toBeUndefined();
      expect(await page.getByTestId('export-problem').count()).toBe(0);
      expect(await readdir(path.dirname(file))).toEqual(['vfr.mp4']);
      await page.getByTestId('trim-export').click();
      await page.getByTestId('trim-outputs').waitFor({ timeout: 30000 });
      const out = probe(path.join(path.dirname(file), 'vfr-裁剪.mp4'));
      expect(out.streams).toHaveLength(1);
      expect(await page.getByTestId('trim-output-transcribe').count()).toBe(0);
      expect(await page.getByTestId('caption-transcribe').count()).toBe(0);
      expect(out.streams[0].nb_frames).toBe('166');
      await setWindowSize(media, { width: 790, height: 680 });
      for (const language of ['en', 'ja', 'zh-Hant'] as const) {
        await setAppearance(page, { language, theme: 'dark', route });
        await page.getByTestId('trim-frame').waitFor();
        expect(await hasHorizontalOverflow(page)).toBe(false);
        await page.screenshot({ path: path.join(run, language + '.png'), scale: 'css' });
      }
      await stubDialogs(app, { files: [sub] });
      await page.getByTestId('caption-open').click();
      await page.getByTestId('caption-summary').waitFor();
    } catch (error) {
      console.log(run, (await media.page.locator('body').innerText()).slice(-1000), media.errors, media.mainLog.slice(-5));
      throw error;
    } finally { await media.close(); }
    const moved = path.join(path.dirname(file), 'moved.mp4');
    await rename(file, moved);
    const next = await launchMediaApp({ run });
    try {
      const { page, app } = next;
      page.setDefaultTimeout(13000);
      await setAppearance(page, { language: 'zh', theme: 'light', route });
      await stubDialogs(app, { files: [moved] });
      await page.getByRole('button', { name: '重新定位原文件' }).click();
      await page.getByTestId('caption-summary').waitFor({ timeout: 25000 });
      expect(await page.getByTestId('editor-duration').innerText()).toBe('00:06.867');
      const audio = await makeMedia(run, 'audio.wav', [...lavfi.tone({ seconds: 24 }), '-c:a', 'pcm_s16le']);
      await openRoute(page, '/tools/media/editor');
      await stubDialogs(app, { files: [audio] });
      await page.getByTestId('editor-picker').getByRole('button').click();
      await stubDialogs(app, { files: [sub] });
      await page.getByTestId('caption-open').click();
      await page.getByTestId('caption-row').last().getByRole('button').click();
      expect(await page.getByTestId('editor-start').inputValue()).toBe('00:12.000');
      await page.getByTestId('editor-keep').click();
      const result = path.join(path.dirname(audio), 'audio-字幕');
      await writeFile(result + '.srt', 'existing');
      await page.getByTestId('caption-save').click();
      await page.locator('[data-sonner-toast]', { hasText: 'audio-字幕 (1).map.json' }).waitFor();
      expect(await readFile(result + '.srt', 'utf8')).toBe('existing');
      expect(await readFile(result + ' (1).srt', 'utf8')).toContain('00:00:00,000 --> 00:00:02,000');
      const map = JSON.parse(await readFile(result + ' (1).map.json', 'utf8'));
      expect(map.cues[3].output).toEqual({ start: 0, end: 96000 });
      expect(map.cues[0].output).toBeNull();
      expect(next.errors).toEqual([]);
    } finally { await next.close(); }
  }, 150000);
});
