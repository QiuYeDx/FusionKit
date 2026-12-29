import { execFileSync } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { _electron as electron, expect as uiExpect, type ElectronApplication, type Page } from 'playwright/test';
import { buildTranscriptionUiApp } from '../subtitle-studio/helpers/transcription-ui-build';
import { BUNDLED_FFMPEG, BUNDLED_FFPROBE, dropFiles, lavfi, makeMedia, openRoute, setAppearance, waitForApp } from '../media-converter/helpers/media-ui';

type Snapshot = { tasks: Array<{ taskId: string }> };
async function control(app: ElectronApplication, command: Record<string, unknown>): Promise<Snapshot> {
  return app.evaluate(async (_electron, value) =>
    (globalThis as unknown as { __studioT06Control(command: typeof value): Promise<Snapshot> }).__studioT06Control(value), command);
}

// Decode a full second away from AAC priming, so a correct label alone cannot mask a switch to track one.
function trackFrequency(file: string) {
  const samples = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-ss', '0.5', '-i', file,
    '-map', '0:a:0', '-t', '1', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'], { windowsHide: true, timeout: 20_000 });
  expect(samples.length).toBe(96000);
  let hz = 0;
  for (let i = 2; i < samples.length; i += 2) if (samples.readInt16LE(i - 2) <= 0 && samples.readInt16LE(i) > 0) hz++;
  expect(Math.abs(hz - 880)).toBeLessThanOrEqual(6);
  return hz;
}

async function exportHighlights(page: Page, directory: string, lines: string[]) {
  const id = (name: string) => page.getByTestId(name);
  await id('favorite-export').click();
  await id('trim-exact').click();
  await id('trim-export').click();
  await id('trim-outputs').waitFor({ timeout: 60_000 });
  const batch = await page.evaluate(() => window.videoTrimmer!.status());
  const videos = batch!.files.filter(name => name.endsWith('.mp4'));
  expect(videos).toHaveLength(3);
  expect(batch!.files).toHaveLength(6);
  expect(batch!.transcription?.count).toBe(3);
  const clips = [];
  for (const [index, name] of videos.entries()) {
    const file = path.join(directory, name);
    const srt = await readFile(file.slice(0, -4) + '.srt', 'utf8');
    expect(srt.trim().split(/\r?\n/).slice(1)).toEqual([
      index === 0 ? '00:00:00,000 --> 00:00:02,000' : '00:00:00,200 --> 00:00:02,200', lines[index],
    ]);
    const frames = Number(execFileSync(BUNDLED_FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-count_frames',
      '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file], { timeout: 20_000, windowsHide: true, encoding: 'utf8' }).trim());
    expect(frames).toBe(index === 0 ? 55 : 60);
    clips.push({ name, frames, hz: trackFrequency(file), bytes: (await stat(file)).size, srt });
  }
  await id('view-export').click();
  await uiExpect(id('export-result-file')).toHaveCount(6);
  await uiExpect(id('export-result-convert')).toHaveCount(3);
  await id('export-result-convert').nth(1).click();
  await page.waitForURL(/media\/converter/);
  await uiExpect(id('media-queue-row')).toHaveCount(1);
  await uiExpect(id('media-queue-row')).toHaveAttribute('data-state', 'idle', { timeout: 90_000 });
  await uiExpect(id('media-queue-row')).toContainText(videos[1]);
  await id('media-size-limit').click();
  await id('media-limit-mb').fill('50');
  await uiExpect(id('media-size-budget')).toContainText('50 MB');
  await uiExpect(id('media-already-fits')).toContainText('原文件已符合上限');
  await id('media-row-start').click();
  await uiExpect(id('media-queue-row')).toHaveAttribute('data-state', 'succeeded', { timeout: 60_000 });
  await uiExpect(id('media-already-fits')).toHaveCount(0);
  const saved = await page.evaluate(async () => {
    const snapshot = await window.mediaConverter!.getSnapshot();
    return snapshot.ok ? snapshot.value.items[0].result?.outputs[0] : null;
  });
  const compressed = path.join(directory, saved!.fileName);
  const bytes = (await stat(compressed)).size;
  expect(bytes).toBe(saved!.sizeBytes);
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(50_000_000);
  await writeFile(path.join(directory, 'highlights.json'), JSON.stringify({
    clips, compressed: { name: saved!.fileName, hz: trackFrequency(compressed), bytes },
  }, null, 2));
}

const enabled = process.platform === 'win32' && process.env.FUSIONKIT_TRIM_E2E === '1';
describe.runIf(enabled)('Video editor and Subtitle Studio', () => {
  // The controlled app copies the Windows media runtime. Only speech recognition is simulated.
  it('returns the selected track through the real document repository and waits for replacement confirmation', async () => {
    const fixture = await buildTranscriptionUiApp('controlled', { mediaRuntime: true });
    let running: ElectronApplication | undefined;
    try {
      const film = await makeMedia(fixture.artifacts, 'interview.mp4', [
        ...lavfi.video({ seconds: 9 }), ...lavfi.tone({ seconds: 9 }), ...lavfi.tone({ seconds: 9, frequency: 880 }),
        '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'mpeg4', '-c:a', 'aac',
        '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn',
      ]);
      const text = path.join(fixture.artifacts, 'manual.srt');
      await writeFile(text, '1\n00:00:01,000 --> 00:00:02,000\nKeep this until confirmed\n');
      const app = running = await electron.launch({
        args: [fixture.appRoot, `--user-data-dir=${fixture.profile}`], cwd: fixture.appRoot,
        env: { ...process.env, VITE_DEV_SERVER_URL: '', NODE_ENV: 'test' },
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(20_000);
      const id = (name: string) => page.getByTestId(name);
      const project = () => page.evaluate(async () => {
        const current = await window.videoTrimmer!.resume();
        if (!current || current === 'missing') return null;
        return { id: current.id, track: current.audio, lines: current.captions?.cues.map(cue => cue.text) };
      });
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await waitForApp(page);
      await page.evaluate(() => localStorage.setItem('subtitle-converter-tour-done', '1'));
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/subtitle/studio' });
      await id('subtitle-studio').waitFor();
      // The runtime is lazy. The editor tab alone never initializes the controlled recognizer.
      await page.getByRole('tab', { name: '转写', exact: true }).click();
      await id('studio-transcription').waitFor();
      await uiExpect.poll(() => app.evaluate(() => typeof (globalThis as { __studioT06Control?: unknown }).__studioT06Control),
        { timeout: 20_000 }).toBe('function');
      await control(app, { operation: 'resources-ready' });
      await page.reload();
      await waitForApp(page);
      await openRoute(page, '/tools/media/trimmer');
      await dropFiles(page, '[data-testid=trim-picker]', [film]);
      await id('trim-audio').click();
      await page.getByRole('option').nth(1).click();
      await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, text);
      await id('caption-open').click();
      await uiExpect(id('caption-row')).toContainText('Keep this until confirmed');
      await id('caption-transcribe').click();
      await uiExpect(id('editor-linked-draft')).toContainText('音轨 2');
      expect((await control(app, { operation: 'snapshot' })).tasks).toHaveLength(0);
      const before = await project();
      expect(before).toMatchObject({ track: 2, lines: ['Keep this until confirmed'] });
      await uiExpect(id('studio-transcription-media-row')).toHaveAttribute('data-state', 'ready');
      await uiExpect(id('studio-transcription-media-row').getByRole('combobox')).toContainText('interpretation');
      // The controlled fixture supplies the standard model and VAD. A new profile can default to Japanese ASMR.
      await page.locator('#studio-transcription-pipeline').click();
      await page.getByRole('option', { name: '标准转写', exact: true }).click();
      await id('studio-transcription-check-again').click();
      await uiExpect(id('studio-transcription-check-again')).toBeEnabled();
      if (await id('studio-transcription-start').isDisabled()) {
        const reason = await page.locator('#studio-transcription-readiness').innerText();
        throw new Error('Transcription is disabled: ' + reason);
      }
      await id('studio-transcription-start').click();
      await uiExpect(id('studio-transcription-task-row')).toHaveCount(1);
      const { tasks } = await control(app, { operation: 'snapshot' });
      const lines = ['开场', '返场', '开场和返场'];
      await control(app, { operation: 'complete', taskId: tasks[0].taskId, texts: lines });
      await id('studio-open-for-editor').click();
      await id('return-editor').click();
      await uiExpect(id('return-editor-confirm')).toBeVisible();
      expect(await project()).toEqual(before);
      await page.keyboard.press('Escape');
      await uiExpect(id('return-editor-confirm')).toHaveCount(0);
      expect(await project()).toEqual(before);
      await id('return-editor').click();
      await id('return-editor-confirm').click();
      await uiExpect(id('caption-row')).toHaveCount(3);
      expect(await project()).toEqual({ ...before, lines });
      for (const keyword of ['开场', '返场']) {
        await id('caption-search').fill(keyword);
        await uiExpect(id('caption-row')).toHaveCount(2);
        await id('caption-add').click();
      }
      await uiExpect(id('caption-picked')).toContainText('已选 3 句');
      const full = process.env.FUSIONKIT_MEDIA_ACCEPTANCE === '1';
      if (full) {
        await id('caption-adjust').click();
        for (const side of ['before', 'after']) {
          await id('caption-' + side).click();
          await page.getByRole('option', { name: '200 ms', exact: true }).click();
        }
        await uiExpect(id('caption-picked')).toContainText('00:07.000');
      }
      await id('caption-collect').click();
      await uiExpect(id('favorite-row')).toHaveCount(3);
      if (full) await exportHighlights(page, path.dirname(film), lines);
      expect(errors).toEqual([]);
    } catch (error) {
      const page = running?.windows()[0];
      if (page) await page.screenshot({ path: path.join(fixture.artifacts, 'failed.png'), scale: 'css' }).catch(() => undefined);
      throw error;
    } finally {
      try { await running?.close(); } finally { await fixture.cleanup(); }
    }
  }, 360_000);
});
