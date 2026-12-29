import { spawn } from 'node:child_process';
import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ElectronApplication } from 'playwright/test';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { BUNDLED_FFMPEG, launchMediaApp, makeSample, openRoute, settle, shoot, shellCalls, stubDialogs, stubShell, setAppearance } from '../media-converter/helpers/media-ui';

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
      await stubShell(app, path.resolve(run));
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

/**
 * Presses a key chord for real (a keyboard event of the system, not of the page), so a global
 * shortcut of the application answers it whichever window is in front.
 */
function pressChord(virtualKeys: readonly number[]): Promise<void> {
  const script = [
    "Add-Type -Namespace K -Name U -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte vk, byte scan, int flags, int extra);'",
    `$keys = @(${virtualKeys.join(',')})`,
    'foreach ($key in $keys) { [K.U]::keybd_event($key, 0, 0, 0) }',
    'Start-Sleep -Milliseconds 80',
    '[array]::Reverse($keys)',
    'foreach ($key in $keys) { [K.U]::keybd_event($key, 0, 2, 0) }',
  ].join('; ');
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('close', code => (code === 0 ? resolve() : reject(new Error(`keybd_event exit ${code}`))));
  });
}
const VK = { ctrl: 0x11, alt: 0x12, shift: 0x10, f9: 0x78, f10: 0x79, f11: 0x7a, f12: 0x7b } as const;
const chord = (key: number) => [VK.ctrl, VK.alt, VK.shift, key];

/**
 * By default a press of a key goes straight to the callback the main process gave the system
 * (`globalShortcut.register` is wrapped), so a test run never types on the user's keyboard.
 * With FUSIONKIT_RECORDER_E2E_KEYS=1 the keys are pressed for real, which also proves the system
 * delivers them to the application.
 */
const REAL_KEYS = process.env.FUSIONKIT_RECORDER_E2E_KEYS === '1';
type ShortcutGlobals = typeof globalThis & { __recorderKeys?: Map<string, () => void> };

async function captureShortcuts(app: ElectronApplication) {
  if (REAL_KEYS) return;
  await app.evaluate(({ globalShortcut }) => {
    const keys = (globalThis as ShortcutGlobals).__recorderKeys ??= new Map();
    const unregister = globalShortcut.unregister.bind(globalShortcut);
    globalShortcut.register = ((accelerator: string, callback: () => void) => { keys.set(accelerator, callback); return true; }) as typeof globalShortcut.register;
    globalShortcut.unregister = ((accelerator: string) => { keys.delete(accelerator); unregister(accelerator); }) as typeof globalShortcut.unregister;
  });
}

async function press(app: ElectronApplication, number: 9 | 10 | 11 | 12, { registered = true } = {}) {
  if (REAL_KEYS) return pressChord(chord(VK[`f${number}` as 'f9']));
  const pressed = await app.evaluate((_, accelerator) => {
    const callback = (globalThis as ShortcutGlobals).__recorderKeys?.get(accelerator);
    callback?.();
    return Boolean(callback);
  }, `Ctrl+Alt+Shift+F${number}`);
  if (pressed !== registered) throw new Error(registered ? `No shortcut is registered for Ctrl+Alt+Shift+F${number}` : `Ctrl+Alt+Shift+F${number} is still registered`);
}

describe.runIf(RECORDER_E2E && process.platform === 'win32')('audio recorder (Electron)', () => {
  it('registers the recorder in an empty Windows profile and restores a chosen directory on restart', async () => {
    const run = await createTestRun(ARTIFACTS, 'empty-home-');
    const directory = path.join(run, 'chosen-audio');
    await mkdir(directory);
    const options = { run, emptyWindowsHome: true, fakeAudioInput: true };
    let media = await launchMediaApp(options);
    const ready = async () => {
      await setAppearance(media.page, { theme: 'light', language: 'zh', route: ROUTE });
      await media.page.waitForSelector('[data-testid=audio-recorder][data-load=ready]', { timeout: 15_000 });
      await media.page.waitForSelector('[data-testid=recorder-panel][data-phase=idle]');
    };
    const folder = () => media.page.evaluate(async () => {
      const response = await window.audioRecorder!.getSnapshot();
      if (!response.ok) throw new Error(response.error.code);
      return response.value.outputDirectory;
    });
    try {
      await ready();
      expect(await folder()).toMatchObject({ displayName: 'FusionKit 录音', isDefault: true });
      await stubDialogs(media.app, { directory });
      await media.page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      const chosen = { displayName: 'chosen-audio', isDefault: false };
      await expect.poll(folder).toMatchObject(chosen);
      expect(media.errors).toEqual([]);
      await media.close();
      media = await launchMediaApp(options);
      await ready();
      expect(await folder()).toMatchObject(chosen);
      await media.page.getByTestId('recorder-output-reset').click();
      await expect.poll(folder).toMatchObject({ displayName: 'FusionKit 录音', isDefault: true });
      expect(await readdir(directory)).toEqual([]);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 90_000);

  it('locates the same recording from both notifications and converts it independently of a video', async () => {
    process.env.FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic';
    const run = await createTestRun(ARTIFACTS, 'handoff-');
    const output = path.join(run, 'out');
    await mkdir(output, { recursive: true });
    const video = await makeSample(run, 'h264-aac.mp4');
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    try {
      const { page, app } = media;
      await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/converter' });
      await stubDialogs(app, { files: [video] });
      await page.getByTestId('media-upload').locator('button:not([data-testid=media-upload-filter])').click();
      const videoRow = page.getByTestId('media-queue-row').filter({ hasText: 'h264-aac.mp4' });
      await videoRow.waitFor();
      await openRoute(page, ROUTE);
      await stubDialogs(app, { directory: output });
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.waitForFunction(name => (document.querySelector('[data-slot=tool-config-panel] input') as HTMLInputElement)?.value === name, path.basename(output));
      await page.getByTestId('recorder-start').click();
      await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
      await page.waitForTimeout(1500);
      await page.getByTestId('recorder-stop').click();
      await page.waitForSelector('[data-testid=recorder-item][data-status=done]');
      const send = async () => {
        await page.getByTestId('recorder-item-more').click();
        await page.getByTestId('recorder-item-convert').click();
      };
      await send();
      await page.locator('[data-sonner-toast]').getByRole('button', { name: '前往转换' }).click({ timeout: 10000 });
      const row = page.getByTestId('media-queue-row').filter({ hasText: '系统录音' });
      const target = row.getByTestId('media-recording-target');
      await target.waitFor({ timeout: 30000 });
      expect(await target.innerText()).toContain('M4A');
      expect(await row.getByTestId('media-row-switch-task').count()).toBe(0);
      await openRoute(page, ROUTE);
      await send();
      await page.locator('[data-sonner-toast]', { hasText: '这段录音已在转换队列中' }).waitFor({ timeout: 10000 });
      await page.getByTestId('titlebar-notifications').click();
      const inbox = page.getByTestId('notification-list');
      await inbox.getByText('定位任务').click({ timeout: 8000 });
      await target.waitFor({ timeout: 15000 });
      await expect.poll(() => row.evaluate(el => el.contains(document.activeElement))).toBe(true);
      expect(await page.getByTestId('media-queue-row').count()).toBe(2);
      expect(await page.getByTestId('media-settings-compress').isVisible()).toBe(true);
      await settle(page);
      await shoot(page, run, 'recording-queue');
      await target.click();
      expect(await page.getByRole('option', { name: 'MP3', exact: true }).count()).toBe(0);
      await page.getByRole('option', { name: 'FLAC', exact: true }).click();
      await row.getByTestId('media-recording-start').click();
      await page.getByTestId('media-confirm-start').click({ timeout: 10000 });
      await expect.poll(() => row.getAttribute('data-state'), { timeout: 30000 }).toBe('succeeded');
      expect(await videoRow.getAttribute('data-state')).toBe('idle');
      expect(await page.getByTestId('media-settings-compress').isVisible()).toBe(true);
      const files = await readdir(output);
      const flac = files.find(name => name.endsWith('.flac'));
      expect(files.some(name => name.endsWith('.mp3'))).toBe(true);
      expect(await probeSeconds(path.join(output, flac!))).toBeGreaterThan(1);
      expect(media.errors).toEqual([]);
    } catch (error) {
      await shoot(media.page, run, 'handoff-failed');
      throw error;
    } finally {
      await media.close();
    }
  }, 180_000);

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
      expect(files[0]).toMatch(/^系统录音 .*\.mp3$/);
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

  it('is controlled by global shortcuts, rebinds a key, and tidies the list', async () => {
    process.env.FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic';
    const run = await createTestRun(ARTIFACTS, 'keys-');
    const output = path.join(run, 'out');
    await mkdir(output, { recursive: true });
    const media = await launchMediaApp({ run, size: { width: 1080, height: 1100 } });
    try {
      const { page, app } = media;
      await setAppearance(page, { theme: 'light', language: 'zh', route: ROUTE });
      await stubDialogs(app, { directory: output });
      await stubShell(app, path.resolve(run));
      await captureShortcuts(app);
      await page.waitForFunction(() => document.querySelector('[data-testid=audio-recorder]')?.getAttribute('data-load') === 'ready');
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.waitForFunction(name => (document.querySelector('[data-slot=tool-config-panel] input') as HTMLInputElement | null)?.value === name, path.basename(output));
      await page.locator('[data-testid=recorder-format-wav]').click();

      const phase = () => page.locator('[data-testid=recorder-panel]').getAttribute('data-phase');
      const waitPhase = (expected: string) => page.waitForFunction(value => document.querySelector('[data-testid=recorder-panel]')?.getAttribute('data-phase') === value, expected, { timeout: 20_000 });
      const key = (action: string) => page.locator(`[data-testid=recorder-shortcut-${action}-key]`);

      // The defaults, spelled out.
      expect(await key('start').innerText()).toBe('Ctrl + Alt + R');
      expect(await key('pause').innerText()).toBe('Ctrl + Alt + P');
      expect(await key('stop').innerText()).toBe('Ctrl + Alt + S');
      expect(await key('discard').innerText()).toBe('Ctrl + Alt + D');

      // Typing a new key: Escape cancels (and does not leave the page), a key another action uses is refused.
      const url = page.url();
      await key('start').click();
      expect(await key('start').getAttribute('data-capturing')).toBe('true');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      expect(await key('start').getAttribute('data-capturing')).toBeNull();
      expect(page.url()).toBe(url);
      await key('start').click();
      await page.keyboard.press('Control+Alt+P');
      await page.waitForTimeout(300);
      expect(await key('start').innerText()).toBe('Ctrl + Alt + R');
      expect(await page.locator('[data-sonner-toast]').allInnerTexts()).toEqual(expect.arrayContaining([expect.stringContaining('已经用于其他操作')]));

      // Rare keys, so a running copy of the application does not get in the way of the test.
      for (const [action, combo, shown] of [
        ['start', 'Control+Alt+Shift+F9', 'Ctrl + Alt + Shift + F9'], ['pause', 'Control+Alt+Shift+F10', 'Ctrl + Alt + Shift + F10'],
        ['stop', 'Control+Alt+Shift+F11', 'Ctrl + Alt + Shift + F11'], ['discard', 'Control+Alt+Shift+F12', 'Ctrl + Alt + Shift + F12'],
      ] as const) {
        await key(action).click();
        await page.keyboard.press(combo);
        await page.waitForFunction(([name, text]) => document.querySelector(`[data-testid=recorder-shortcut-${name}-key]`)?.textContent === text, [action, shown]);
      }
      for (const action of ['start', 'pause', 'stop', 'discard']) {
        await page.waitForFunction(name => document.querySelector(`[data-testid=recorder-shortcut-${name}]`)?.getAttribute('data-status') === 'active', action, { timeout: 10_000 });
      }
      await shoot(page, run, '1-shortcuts');

      // Start, pause, resume and stop, by the real keyboard.
      await press(app, 9);
      await waitPhase('recording');
      expect(await page.locator('[data-testid=recorder-spec]').getAttribute('data-actual')).toBe('true');
      await press(app, 10);
      await waitPhase('paused');
      await press(app, 10);
      await waitPhase('recording');
      await page.waitForTimeout(1500);
      await press(app, 11);
      await page.locator('[data-testid=recorder-item][data-status=done]').waitFor({ timeout: 60_000 });
      expect(await phase()).toBe('idle');
      expect((await readdir(output)).filter(name => name.endsWith('.wav'))).toHaveLength(1);

      // Discarding needs two presses.
      await press(app, 9);
      await waitPhase('recording');
      await press(app, 12);
      await page.waitForTimeout(600);
      expect(await phase()).toBe('recording');
      await press(app, 12);
      await waitPhase('idle');
      await page.waitForTimeout(500);
      expect(await page.locator('[data-testid=recorder-item]').count()).toBe(1);

      // Switched off, a key does nothing.
      await page.locator('[data-testid=recorder-shortcuts-enabled] button[role=switch]').click();
      await page.waitForFunction(() => document.querySelector('[data-testid=recorder-shortcut-start]')?.getAttribute('data-status') === 'inactive');
      await press(app, 9, { registered: false });
      await page.waitForTimeout(1200);
      expect(await phase()).toBe('idle');
      await page.locator('[data-testid=recorder-shortcuts-enabled] button[role=switch]').click();
      await page.waitForFunction(() => document.querySelector('[data-testid=recorder-shortcut-start]')?.getAttribute('data-status') === 'active');

      // The list: clearing keeps the file; a file can be sent to the recycle bin.
      await shoot(page, run, '2-list');
      expect(await page.locator('[data-testid=recorder-retention]').innerText()).toContain('30');
      await page.locator('[data-testid=recorder-clear]').click();
      await page.locator('[data-testid=recorder-empty]').waitFor();
      expect((await readdir(output)).filter(name => name.endsWith('.wav'))).toHaveLength(1);

      await press(app, 9);
      await waitPhase('recording');
      await page.waitForTimeout(1200);
      await press(app, 11);
      await page.locator('[data-testid=recorder-item][data-status=done]').waitFor({ timeout: 60_000 });
      expect((await readdir(output)).filter(name => name.endsWith('.wav'))).toHaveLength(2);
      await page.locator('[data-testid=recorder-item-more]').click();
      await page.locator('[data-testid=recorder-item-trash]').click();
      await shoot(page, run, '3-trash-confirm');
      await page.locator('[role=dialog] button', { hasText: '移到回收站' }).click();
      await page.locator('[data-testid=recorder-empty]').waitFor();
      expect((await readdir(output)).filter(name => name.endsWith('.wav'))).toHaveLength(1);
      expect((await shellCalls(app)).filter(call => call.kind === 'trashItem')).toHaveLength(1);

      // The default keys come back.
      await page.locator('[data-testid=recorder-shortcuts-reset]').click();
      await page.waitForFunction(() => document.querySelector('[data-testid=recorder-shortcut-start-key]')?.textContent === 'Ctrl + Alt + R');
      expect(media.errors).toEqual([]);
    } finally {
      await media.close();
    }
  }, 240_000);});

// macOS: the same tone, the system's own encoder, the automation and the title bar.
describe.runIf(RECORDER_E2E && process.platform === 'darwin')('audio recorder on macOS (Electron)', () => {
  it('saves M4A, follows the recording in the title bar, stops it there and hands it to Subtitle Studio', async () => {
    process.env.FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic';
    const run = await createTestRun(ARTIFACTS, 'mac-');
    const output = path.join(run, 'out');
    await mkdir(output, { recursive: true });
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    try {
      const { page, app } = media;
      await setAppearance(page, { theme: 'light', language: 'zh', route: ROUTE });
      await stubDialogs(app, { directory: output });
      await page.waitForFunction(() => document.querySelector('[data-testid=audio-recorder]')?.getAttribute('data-load') === 'ready');
      expect(await page.evaluate(() => window.audioRecorder!.formats)).toEqual(['m4a', 'flac', 'wav']);
      // macOS cannot leave FusionKit out of the capture, so FusionKit goes quiet instead.
      expect(await page.locator('[data-testid=recorder-exclude-own]').innerText()).toContain('录制时将 FusionKit 静音');
      const muted = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.isVisible() || window.webContents.getURL().includes('index.html')).map(window => window.webContents.isAudioMuted()));
      expect(await muted()).toEqual([false]);
      expect(await page.locator('[data-testid=recorder-shortcut-start-key]').innerText()).toBe('⌃⌥R');
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.locator('[data-testid=recorder-channels-mono]').click();
      await page.locator('[data-testid=recorder-start-on-sound] button[role=switch]').click();
      await page.locator('[data-testid=recorder-start]').click();
      await page.waitForFunction(() => /^0?0:0[1-9]/.test(document.querySelector('[data-testid=recorder-clock]')?.textContent ?? ''), undefined, { timeout: 20_000 });
      expect(Number(await page.locator('[data-testid=recorder-meter-left]').getAttribute('aria-valuenow'))).toBeGreaterThan(0.2);
      expect(await page.locator('[data-testid=recorder-spec-value]').innerText()).toBe('48 kHz · 16 位 · 单声道');
      expect(await muted()).toEqual([true]);
      await page.locator('[data-testid=recorder-pause]').click();
      await page.waitForFunction(() => document.querySelector('[data-testid=recorder-panel]')?.getAttribute('data-phase') === 'paused');
      expect(await muted()).toEqual([false]);
      await page.locator('[data-testid=recorder-pause]').click();
      await page.waitForFunction(() => document.querySelector('[data-testid=recorder-panel]')?.getAttribute('data-phase') === 'recording');
      expect(await muted()).toEqual([true]);
      // The recorder's own page needs no capsule; every other page shows it and can stop the recording.
      expect(await page.locator('[data-testid=titlebar-recorder]').count()).toBe(0);
      await page.evaluate(() => { location.hash = '/tools'; });
      await page.locator('[data-testid=titlebar-recorder]').waitFor();
      await page.locator('[data-testid=titlebar-recorder-muted]').waitFor();
      await shoot(page, run, '1-titlebar');
      await page.locator('[data-testid=titlebar-recorder-stop]').click();
      await page.locator('[data-sonner-toast]', { hasText: '已保存' }).waitFor({ timeout: 30_000 });
      await page.locator('[data-testid=titlebar-recorder]').waitFor({ state: 'detached' });
      expect(await muted()).toEqual([false]);
      const files = await readdir(output);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^系统录音 .*\.m4a$/);
      await page.evaluate(() => { location.hash = '/tools/media/recorder'; });
      await page.locator('[data-testid=recorder-item-transcribe]').click();
      await page.waitForURL(/#\/tools\/subtitle\/studio/);
      await page.getByText(files[0]).first().waitFor();
      expect(media.errors).toEqual([]);
    } finally {
      await media.close();
    }
  }, 180_000);
});
