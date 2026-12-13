import { spawn } from 'node:child_process';
import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { BUNDLED_FFMPEG, launchMediaApp, openRoute, settle, shoot, shellCalls, stubDialogs, setAppearance } from '../media-converter/helpers/media-ui';

/**
 * The audio recorder in the real app, quiet. The system sound is replaced by a tone
 * (FUSIONKIT_TEST_RECORDER_SOURCE=synthetic, honoured only by an unpackaged build), so the whole
 * path runs without a person or a sound card: the capture window, the IPC, the spool, the encoder
 * and the page. Run after `pnpm run pretest` with FUSIONKIT_RECORDER_E2E=1.
 */
const RECORDER_E2E = process.env.FUSIONKIT_RECORDER_E2E === '1';
const ROUTE = '/tools/media/recorder';
const ARTIFACTS = path.resolve('test-results/audio-recorder');

/** The decoded length of a file in seconds, by the bundled ffmpeg. */
function probeSeconds(file: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(BUNDLED_FFMPEG, ['-hide_banner', '-nostdin', '-i', file, '-f', 'null', '-'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', () => {
      const times = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
      const last = times.at(-1);
      if (!last) reject(new Error(`No duration in: ${stderr}`));
      else resolve(Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]));
    });
  });
}

/** The loudest sample of a file in dB, by ffmpeg's volumedetect; -Infinity for silence. */
function peakDb(file: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(BUNDLED_FFMPEG, ['-hide_banner', '-nostdin', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', () => {
      const match = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr);
      if (!match) reject(new Error(`No volume in: ${stderr}`));
      else resolve(match[1] === '-inf' ? -Infinity : Number(match[1]));
    });
  });
}

/** Plays a WAV through the default output and resolves when it has ended. */
function playWav(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object System.Media.SoundPlayer '${file.replace(/'/g, "''")}').PlaySync()`], { windowsHide: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('close', () => resolve());
  });
}

// The real thing: a tone played through this computer's output, recorded through system loopback.
// Needs a sound device and a person who accepts that it beeps for three seconds.
describe.runIf(process.env.FUSIONKIT_RECORDER_E2E === 'real')('audio recorder with the real system sound (Electron)', () => {
  it('records a tone played by another process', async () => {
    delete process.env.FUSIONKIT_TEST_RECORDER_SOURCE;
    const run = await createTestRun(ARTIFACTS, 'real-');
    const output = path.join(run, 'out');
    await mkdir(output, { recursive: true });
    const tone = path.join(run, 'tone.wav');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(BUNDLED_FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=48000', '-af', 'volume=0.3', '-ac', '2', tone], { windowsHide: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('close', code => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`))));
    });
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    try {
      const { page, app } = media;
      await setAppearance(page, { theme: 'light', language: 'zh', route: ROUTE });
      await stubDialogs(app, { directory: output });
      await page.waitForFunction(() => document.querySelector('[data-testid=audio-recorder]')?.getAttribute('data-load') === 'ready');
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.waitForFunction(name => (document.querySelector('[data-slot=tool-config-panel] input') as HTMLInputElement | null)?.value === name, path.basename(output));
      await page.locator('[data-testid=recorder-format-wav]').click();

      const started = Date.now();
      await page.locator('[data-testid=recorder-start]').click();
      await page.waitForFunction(() => document.querySelector('[data-testid=recorder-panel]')?.getAttribute('data-phase') === 'recording', undefined, { timeout: 30_000 })
        .catch(async error => {
          console.log('[recorder real] main log:\n' + media.mainLog.slice(-40).join('\n'));
          console.log('[recorder real] toasts:', await page.locator('[data-sonner-toast]').allInnerTexts());
          await shoot(page, run, 'real-failed');
          throw error;
        });
      const startupMs = Date.now() - started;
      await page.waitForTimeout(800);
      const playing = playWav(tone);
      await page.waitForTimeout(1500);
      console.log('[recorder real] spec:', await page.locator('[data-testid=recorder-spec-value]').innerText(), '|', await page.locator('[data-testid=recorder-spec-note]').allInnerTexts());
      const metered = Number(await page.locator('[data-testid=recorder-meter-left]').getAttribute('aria-valuenow'));
      await shoot(page, run, 'real-recording');
      await playing;
      await page.waitForTimeout(800);
      await page.locator('[data-testid=recorder-stop]').click();
      await page.locator('[data-testid=recorder-item][data-status=done]').waitFor({ timeout: 60_000 });

      const files = (await readdir(output)).filter(name => !name.startsWith('.'));
      expect(files).toHaveLength(1);
      const file = path.join(output, files[0]);
      const seconds = await probeSeconds(file);
      const peak = await peakDb(file);
      console.log(`[recorder real] startup ${startupMs} ms, recorded ${seconds.toFixed(2)} s, file peak ${peak} dB, live meter ${metered}`);
      // Loopback is taken after the system volume, so the level depends on this computer; silence is -inf.
      expect(peak).toBeGreaterThan(-60);
      expect(seconds).toBeGreaterThan(4);
      expect(seconds).toBeLessThan(8);
    } finally {
      await media.close();
    }
  }, 180_000);
});

describe.runIf(RECORDER_E2E)('audio recorder (Electron)', () => {
  it('records the synthetic system sound, pauses, saves an MP3 and lists it', async () => {
    process.env.FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic';
    const run = await createTestRun(ARTIFACTS, 'ui-');
    const output = path.join(run, 'out');
    await mkdir(output, { recursive: true });
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    try {
      const { page, app } = media;
      await setAppearance(page, { theme: 'light', language: 'zh', route: ROUTE });
      await stubDialogs(app, { directory: output });
      const root = page.locator('[data-testid=audio-recorder]');
      await root.waitFor();
      expect(await root.getAttribute('data-platform')).toBe('supported');
      await page.waitForFunction(() => document.querySelector('[data-testid=audio-recorder]')?.getAttribute('data-load') === 'ready');
      expect(await page.locator('h1').innerText()).toBe('录音');

      // The folder comes from the (stubbed) main-process dialog.
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.waitForFunction(name => (document.querySelector('[data-slot=tool-config-panel] input') as HTMLInputElement | null)?.value === name, path.basename(output));
      // Before recording, the fixed format is shown as such.
      expect(await page.locator('[data-testid=recorder-spec]').getAttribute('data-actual')).toBe('false');
      expect(await page.locator('[data-testid=recorder-spec-value]').innerText()).toBe('48 kHz · 16 位 · 立体声');
      await shoot(page, run, '1-idle');

      await page.locator('[data-testid=recorder-start]').click();
      await page.waitForFunction(() => document.querySelector('[data-testid=recorder-panel]')?.getAttribute('data-phase') === 'recording', undefined, { timeout: 20_000 });
      // Time moves and the meter shows the tone.
      await page.waitForFunction(() => /^0?0:0[1-9]/.test(document.querySelector('[data-testid=recorder-clock]')?.textContent ?? ''), undefined, { timeout: 10_000 });
      const meter = await page.locator('[data-testid=recorder-meter-left]').getAttribute('aria-valuenow');
      expect(Number(meter)).toBeGreaterThan(0.2);
      expect(await page.locator('[data-testid=recorder-exclude-own] button[role=switch]').isDisabled()).toBe(true);
      // While recording, the format the capture really started with.
      expect(await page.locator('[data-testid=recorder-spec]').getAttribute('data-actual')).toBe('true');
      expect(await page.locator('[data-testid=recorder-spec-value]').innerText()).toBe('48 kHz · 16 位 · 立体声');
      console.log('[recorder ui] spec note:', await page.locator('[data-testid=recorder-spec-note]').allInnerTexts());
      await shoot(page, run, '2-recording');

      await page.locator('[data-testid=recorder-pause]').click();
      await page.waitForFunction(() => document.querySelector('[data-testid=recorder-panel]')?.getAttribute('data-phase') === 'paused');
      await page.waitForTimeout(1500);
      await page.locator('[data-testid=recorder-pause]').click();
      await page.waitForFunction(() => document.querySelector('[data-testid=recorder-panel]')?.getAttribute('data-phase') === 'recording');
      await page.waitForTimeout(1500);

      await page.locator('[data-testid=recorder-stop]').click();
      await page.locator('[data-testid=recorder-item][data-status=done]').waitFor({ timeout: 60_000 });
      await settle(page);
      expect(await page.locator('[data-testid=recorder-item-spec]').innerText()).toBe('48 kHz · 16 位 · 立体声');
      await shoot(page, run, '3-done');

      const files = (await readdir(output)).filter(name => !name.startsWith('.'));
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^录音 .*\.mp3$/);
      expect(await readdir(output)).toEqual(files);
      const file = path.join(output, files[0]);
      expect((await stat(file)).size).toBeGreaterThan(10_000);
      // About 3 s of sound: the 1.5 s before and after the pause; the pause itself is cut out.
      const seconds = await probeSeconds(file);
      expect(seconds).toBeGreaterThan(2.4);
      expect(seconds).toBeLessThan(6);

      await page.locator('[data-testid=recorder-item-reveal]').click();
      await expect.poll(async () => (await shellCalls(app)).filter(call => call.kind === 'showItemInFolder').map(call => call.target.toLowerCase()))
        .toContain(file.toLowerCase());
      expect(media.errors).toEqual([]);
    } finally {
      await media.close();
    }
  }, 180_000);
});
