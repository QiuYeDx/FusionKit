import { execFile } from 'node:child_process';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Page } from 'playwright/test';
import { describe, expect, it } from 'vitest';
import { BUNDLED_FFMPEG, BUNDLED_FFPROBE, hasHorizontalOverflow, launchMediaApp, openRoute, setAppearance, setWindowSize, settle, shoot, stubDialogs, stubShell, waitForApp, type MediaApp } from '../media-converter/helpers/media-ui';
import { createTestRun } from '../support/testRun';

/**
 * The screen recorder in the real app, quiet. The picture is drawn and the sounds are tones
 * (FUSIONKIT_TEST_SCREEN_SOURCE=synthetic, honoured only by an unpackaged build), so nobody's screen is captured
 * and macOS asks for nothing; everything after the capture is the real thing. Run after `pnpm run pretest`
 * with FUSIONKIT_SCREEN_E2E=1.
 */
const ROUTE = '/tools/media/screen-recorder';
const run = promisify(execFile);

async function probe(file: string) {
  const { stdout } = await run(BUNDLED_FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,duration', '-of', 'json', file]);
  const streams = JSON.parse(stdout).streams as { codec_name: string; width?: number; height?: number; duration: string }[];
  const [video, audio] = [streams.find(stream => stream.width)!, streams.find(stream => !stream.width)];
  return { video: { ...video, seconds: Number(video.duration) }, audio: audio && { ...audio, seconds: Number(audio.duration) } };
}
/** The colour of one point of a frame near the start. */
async function colour(file: string, x: number, y: number) {
  const { stdout } = await run(BUNDLED_FFMPEG, ['-v', 'error', '-ss', '0.5', '-i', file, '-frames:v', '1', '-vf', `crop=2:2:${x}:${y},scale=1:1,format=rgb24`, '-f', 'rawvideo', '-'], { encoding: 'buffer' });
  return [...stdout.subarray(0, 3)];
}
/** Is there sound of this pitch? A narrow filter keeps it, or leaves next to nothing. */
async function tone(file: string, frequency: number) {
  const { stderr } = await run(BUNDLED_FFMPEG, ['-hide_banner', '-i', file, '-vn', '-af', `bandpass=f=${frequency}:width_type=h:w=20,bandpass=f=${frequency}:width_type=h:w=20,astats=measure_perchannel=none`, '-f', 'null', '-']);
  return Number(/RMS level dB: (-?[\d.]+|-inf)/.exec(stderr)?.[1] ?? NaN);
}

const phase = (page: Page, value: string) => page.locator(`[data-testid=screen-panel][data-phase=${value}]`).waitFor();

async function open(root: string, profile = 'profile', source = 'synthetic'): Promise<MediaApp & { output: string }> {
  process.env.FUSIONKIT_TEST_SCREEN_SOURCE = source;
  const output = path.join(root, 'out');
  await mkdir(output, { recursive: true });
  const media = await launchMediaApp({ run: root, profile, size: { width: 1080, height: 786 } });
  await setAppearance(media.page, { theme: 'light', language: 'zh', route: ROUTE });
  await stubDialogs(media.app, { directory: output });
  await stubShell(media.app, root);
  await media.page.locator('[data-testid=screen-recorder][data-load=ready]').waitFor();
  return { ...media, output };
}
async function chooseOutput(page: Page) {
  await page.locator('[data-testid=screen-settings] button[aria-label="选择保存文件夹"]').click();
  await page.waitForFunction(() => (document.querySelector('[data-testid=screen-settings] input') as HTMLInputElement | null)?.value === 'out');
}

/** Invoke registered callbacks without sending keys to other desktop applications. */
async function interceptShortcuts(app: MediaApp['app']) {
  await app.evaluate(({ globalShortcut, screen }) => {
    // The synthetic source belongs to the primary display even if the real pointer is elsewhere.
    screen.getCursorScreenPoint = () => {
      const { x, y } = screen.getPrimaryDisplay().bounds;
      return { x, y };
    };
    const keys = (globalThis as any).__screenKeys = new Map<string, () => void>();
    globalShortcut.register = ((accelerator: string, run: () => void) => { keys.set(accelerator, run); return true; }) as typeof globalShortcut.register;
    globalShortcut.unregister = ((accelerator: string) => { keys.delete(accelerator); }) as typeof globalShortcut.unregister;
  });
}

/** The floating bar of the running recording. */
async function controlsOf(media: MediaApp): Promise<Page> {
  const find = () => media.app.windows().find(window => window.url().includes('screen-recorder-controls'));
  while (!find()) await media.app.waitForEvent('window');
  const bar = find()!;
  await bar.waitForFunction(() => !!document.getElementById('clock')!.textContent);
  return bar;
}

describe.runIf(process.env.FUSIONKIT_SCREEN_E2E === '1')('screen recorder (Electron)', () => {
  it('records picture and both sounds, leaves the pause out and hands the file on', async () => {
    const root = await createTestRun(path.resolve('test-results/screen-recorder'), 'ui-');
    const media = await open(root);
    try {
      const { page, output } = media;
      await chooseOutput(page);
      await page.locator('[data-testid=screen-microphone]').click();
      await page.locator('[data-testid=screen-source][aria-checked=true]').waitFor();
      await settle(page);
      await shoot(page, root, 'idle');

      await page.locator('[data-testid=screen-start]').click();
      await phase(page, 'countdown');
      await phase(page, 'recording');
      expect(await media.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isMinimized()))).toBe(true);
      await page.waitForTimeout(2000);
      await page.locator('[data-testid=screen-pause]').click();
      await phase(page, 'paused');
      const paused = await page.locator('[data-testid=screen-clock]').innerText();
      await page.waitForTimeout(2500);
      expect(await page.locator('[data-testid=screen-clock]').innerText()).toBe(paused);
      await page.locator('[data-testid=screen-pause]').click();
      await phase(page, 'recording');
      await page.locator('[data-testid=screen-mute]').click();
      await page.locator('[data-testid=screen-mute][aria-pressed=true]').waitFor();
      await page.locator('[data-testid=screen-mute]').click();
      await page.locator('[data-testid=screen-mute][aria-pressed=false]').waitFor();
      await openRoute(page, '/tools');
      await page.locator('[data-testid=titlebar-screen]').waitFor();
      await page.waitForTimeout(1500);
      await page.locator('[data-testid=titlebar-screen-stop]').click();
      await page.locator('[data-sonner-toast]').filter({ hasText: '录屏已保存' }).waitFor();
      expect(await media.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isMinimized()))).toBe(false);

      const names = await readdir(output);
      expect(names).toEqual([expect.stringMatching(/^录屏 .*\.mp4$/)]);
      const file = path.join(output, names[0]);
      const { video, audio } = await probe(file);
      console.log('[screen e2e]', JSON.stringify({ video, audio }), '440 Hz', await tone(file, 440), '1000 Hz', await tone(file, 1000), '3000 Hz', await tone(file, 3000));
      expect(video).toMatchObject({ codec_name: 'h264', width: 1280, height: 720 });
      expect(audio).toMatchObject({ codec_name: 'aac' });
      // Two stretches of about 2 s and 1.5 s and the time the clicks took; with the pause it would be past 7.
      expect(video.seconds).toBeGreaterThan(3);
      expect(video.seconds).toBeLessThan(6.2);
      expect(Math.abs(video.seconds - audio!.seconds)).toBeLessThan(0.25);
      expect(await tone(file, 440)).toBeGreaterThan(-35);
      expect(await tone(file, 1000)).toBeGreaterThan(-35);
      expect(await tone(file, 3000)).toBeLessThan(-55);

      await openRoute(page, ROUTE);
      await page.locator('[data-testid=screen-item][data-status=done]').waitFor();
      await page.locator('[data-testid=screen-item-poster][data-picture]').waitFor();
      await page.locator('[data-testid=screen-item-more]').click();
      await page.locator('[data-testid=screen-item-rename]').click();
      await page.locator('[data-testid=screen-name]').fill('产品演示');
      await settle(page);
      await shoot(page, root, 'rename');
      await page.locator('[data-testid=screen-name-save]').click();
      await page.locator('[data-testid=screen-item]').filter({ hasText: '产品演示.mp4' }).waitFor();
      expect(await readdir(output)).toEqual(['产品演示.mp4']);
      await page.locator('[data-testid=screen-item-play]').click();
      await page.waitForFunction(() => { const video = document.querySelector<HTMLVideoElement>('[data-testid=screen-player]'); return !!video && video.videoWidth === 1280 && video.currentTime > 0.3 && video.duration > 3; });
      await settle(page);
      await shoot(page, root, 'player');
      await page.locator('[data-testid=screen-item-play]').click();
      await page.locator('[data-testid=screen-item-edit]').click();
      await page.waitForFunction(() => location.hash.includes('/tools/media/trimmer'));
      await page.waitForFunction(async () => { const project = await window.videoTrimmer!.resume(); return !!project && project !== 'missing' && project.width === 1280; });
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 120_000);

  it('records exactly the part of the screen that was framed', async () => {
    const root = await createTestRun(path.resolve('test-results/screen-recorder'), 'region-');
    const media = await open(root);
    try {
      const { page, app, output } = media;
      await chooseOutput(page);
      for (const id of ['screen-countdown-0', 'screen-minimize', 'screen-mode-region']) await page.locator(`[data-testid=${id}]`).click();
      await page.locator('[data-testid=screen-source][aria-checked=true]').waitFor();
      expect(await page.locator('[data-testid=screen-start]').isDisabled()).toBe(true);
      const overlayOpens = app.waitForEvent('window');
      await page.locator('[data-testid=screen-frame]').click();
      const overlay = await overlayOpens;
      await overlay.waitForFunction(() => document.getElementById('confirm')!.textContent === '使用此区域');
      const { width, height } = await overlay.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      // Inside the lower right quarter, which the test picture paints yellow.
      await overlay.mouse.move(width * 0.6, height * 0.6);
      await overlay.mouse.down();
      await overlay.mouse.move(width * 0.8, height * 0.8, { steps: 4 });
      await overlay.mouse.move(width * 0.9, height * 0.9, { steps: 4 });
      await overlay.mouse.up();
      await overlay.screenshot({ path: path.join(root, 'overlay.png') });
      // One arrow press moves the frame by one pixel, and the size stays.
      const box = () => overlay.evaluate(() => { const { left, width } = document.getElementById('frame')!.getBoundingClientRect(); return { left: left * devicePixelRatio, width }; });
      const placed = await box();
      await overlay.keyboard.press('ArrowLeft');
      expect((await box()).left).toBeCloseTo(placed.left - 1, 1);
      expect((await box()).width).toBeCloseTo(placed.width, 1);
      await overlay.locator('#confirm').click();
      await page.locator('[data-testid=screen-region]').filter({ hasText: '已选区域' }).waitFor();
      await settle(page);
      await shoot(page, root, 'region');
      await page.locator('[data-testid=screen-start]').click();
      await phase(page, 'recording');
      await page.waitForTimeout(1500);
      await shoot(page, root, 'recording');
      // The bar works like the page, and neither it nor the outline is in the way of quitting.
      const bar = await controlsOf(media);
      expect(await bar.locator('#mute').isHidden()).toBe(true);
      await bar.screenshot({ path: path.join(root, 'bar.png'), omitBackground: true });
      await bar.locator('#pause').click();
      await phase(page, 'paused');
      await bar.locator('body[data-phase=paused]').waitFor();
      await bar.locator('#pause').click();
      await phase(page, 'recording');
      expect(media.app.windows().some(window => window.url().includes('screen-recorder-outline'))).toBe(true);
      await bar.locator('#stop').click().catch(() => undefined);
      await page.locator('[data-testid=screen-item][data-status=done]').waitFor();
      expect(media.app.windows().some(window => /screen-recorder-(controls|outline)/.test(window.url()))).toBe(false);
      const file = path.join(output, (await readdir(output))[0]);
      const { video } = await probe(file);
      expect(Math.abs(video.width! - 1280 * 0.3)).toBeLessThanOrEqual(4);
      expect(Math.abs(video.height! - 720 * 0.3)).toBeLessThanOrEqual(4);
      for (const [x, y] of [[4, 4], [video.width! - 8, video.height! - 8]]) {
        const [red, green, blue] = await colour(file, x, y);
        expect(red).toBeGreaterThan(170); expect(green).toBeGreaterThan(140); expect(blue).toBeLessThan(90);
      }
      // Escape leaves the frame as it was.
      const again = app.waitForEvent('window');
      const before = await page.locator('[data-testid=screen-region]').innerText();
      await page.locator('[data-testid=screen-frame]').click();
      const second = await again;
      await second.waitForFunction(() => !!document.getElementById('confirm')!.textContent);
      // It begins with the frame there was.
      expect(await second.evaluate(() => document.getElementById('frame')!.getBoundingClientRect().width / innerWidth)).toBeCloseTo(0.3, 2);
      // The overlay closes on the key, often before the press is over.
      await second.keyboard.press('Escape').catch(() => undefined);
      await page.locator('[data-testid=screen-frame]:not([disabled])').waitFor();
      expect(await page.locator('[data-testid=screen-region]').innerText()).toBe(before);
      // A ready size, recorded straight from the overlay; the frame outlives the page.
      await openRoute(page, '/tools');
      await openRoute(page, ROUTE);
      await page.locator('[data-testid=screen-region]').filter({ hasText: before }).waitFor();
      const third = app.waitForEvent('window');
      await page.locator('[data-testid=screen-frame]').click();
      const direct = await third;
      await direct.locator('#presets button', { hasText: '1280 × 720' }).click();
      expect(await direct.locator('#size').innerText()).toBe('1280 × 720');
      await direct.screenshot({ path: path.join(root, 'overlay-preset.png') });
      await direct.locator('#start').click().catch(() => undefined);
      await phase(page, 'recording');
      await page.locator('[data-testid=screen-discard]').click();
      await page.locator('[role=alertdialog] button, [role=dialog] button').filter({ hasText: '放弃录制' }).click();
      await phase(page, 'idle');
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 90_000);

  it('selects and adjusts an area from another page, cancels or records without changing the direct target', async () => {
    const root = await createTestRun(path.resolve('test-results/screen-recorder'), 'region-key-');
    const media = await open(root);
    try {
      const { page, app, output } = media;
      await chooseOutput(page);
      await page.locator('[data-testid=screen-mode-window]').click();
      await page.locator('[data-testid=screen-source]').filter({ hasText: 'Test window' }).click();
      const key = page.locator('[data-testid=screen-region-key-key]');
      await key.click();
      await page.keyboard.press('Control+Alt+Shift+R');
      await page.locator('[data-sonner-toast]').filter({ hasText: '两个录制快捷键不能相同' }).waitFor();
      await page.locator('[data-testid=screen-region-key-clear]').click();
      await page.locator('[data-testid=screen-region-key][data-status=inactive]').waitFor();
      await interceptShortcuts(app);
      await key.click();
      await page.keyboard.press('Control+Alt+Shift+F8');
      await page.locator('[data-testid=screen-region-key][data-status=active]').waitFor();
      await openRoute(page, '/tools');
      const pick = async () => {
        const opened = app.waitForEvent('window');
        await app.evaluate(() => { (globalThis as any).__screenKeys.get('Ctrl+Alt+Shift+F8')(); });
        const overlay = await opened;
        await overlay.locator('#start').filter({ hasText: 'Enter' }).waitFor();
        expect(await overlay.locator('#confirm').isHidden()).toBe(true);
        expect(await overlay.locator('#start').isDisabled()).toBe(true);
        await overlay.keyboard.press('Enter');
        const [w, h] = await overlay.evaluate(() => [innerWidth, innerHeight]);
        await overlay.mouse.move(w * 0.1, h * 0.1);
        await overlay.mouse.down();
        await overlay.mouse.move(w * 0.4, h * 0.4, { steps: 4 });
        await overlay.mouse.up();
        await overlay.locator('[data-edge=se]').hover();
        await overlay.mouse.down();
        await overlay.mouse.move(w * 0.6, h * 0.6, { steps: 4 });
        await overlay.mouse.up();
        await overlay.keyboard.press('ArrowRight');
        expect(await overlay.locator('#start').isEnabled()).toBe(true);
        return overlay;
      };
      const cancelled = await pick();
      const closed = cancelled.waitForEvent('close');
      await cancelled.keyboard.press('Escape').catch(() => undefined);
      await closed;
      expect(await readdir(output)).toEqual([]);
      const overlay = await pick();
      await overlay.screenshot({ path: path.join(root, 'quick-region.png') });
      await overlay.keyboard.press('Enter').catch(() => undefined);
      await page.locator('[data-testid=titlebar-screen]').waitFor();
      expect(overlay.isClosed()).toBe(true);
      await page.waitForTimeout(1200);
      await page.locator('[data-testid=titlebar-screen-stop]').click();
      await openRoute(page, ROUTE);
      await page.locator('[data-testid=screen-item][data-status=done]').waitFor();
      await page.locator('[data-testid=screen-source][aria-checked=true]').filter({ hasText: 'Test window' }).waitFor();
      const { video } = await probe(path.join(output, (await readdir(output))[0]));
      expect(Math.abs(video.width! - 640)).toBeLessThanOrEqual(4);
      expect(Math.abs(video.height! - 360)).toBeLessThanOrEqual(4);
      for (const method of ['button', 'double-click']) {
        const next = await pick();
        if (method === 'button') await next.locator('#start').click().catch(() => undefined);
        else await next.locator('#frame').dblclick().catch(() => undefined);
        await phase(page, 'recording');
        await page.locator('[data-testid=screen-discard]').click();
        await page.locator('[role=alertdialog] button, [role=dialog] button').filter({ hasText: '放弃录制' }).click();
        await phase(page, 'idle');
      }
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 90_000);

  it('starts by its key, follows the sound to another output and says how often the picture changes', async () => {
    const root = await createTestRun(path.resolve('test-results/screen-recorder'), 'key-');
    const media = await open(root);
    try {
      const { page, app, output } = media;
      await chooseOutput(page);
      for (const id of ['screen-minimize', 'screen-fps-60', 'screen-quality-game']) await page.locator(`[data-testid=${id}]`).click();
      const key = page.locator('[data-testid=screen-start-key-key]');
      const shown = process.platform === 'darwin' ? '⌃⌥⇧F9' : 'Ctrl + Alt + Shift + F9';
      await interceptShortcuts(app);
      const held = () => app.evaluate(() => [...(globalThis as any).__screenKeys.keys()] as string[]);
      const press = () => app.evaluate(() => { (globalThis as any).__screenKeys.get('Ctrl+Alt+Shift+F9')(); });
      // The keys that stop a recording cannot start one.
      await key.click();
      await page.keyboard.press('Control+Alt+Shift+S');
      await page.locator('[data-sonner-toast]').filter({ hasText: '已用于停止或暂停录屏' }).waitFor();
      await key.click();
      expect(await held()).toEqual([]);
      await page.keyboard.press('Control+Alt+Shift+F9');
      await page.locator('[data-testid=screen-start-key][data-status=active]').waitFor();
      expect(await key.innerText()).toBe(shown);
      expect(await held()).toEqual(['Ctrl+Alt+Shift+F9', 'Ctrl+Alt+Shift+A']);
      await page.locator('[data-testid=screen-shortcuts]').scrollIntoViewIfNeeded();
      await settle(page);
      await shoot(page, root, 'shortcuts');

      // A window that was never chosen is not replaced by something else.
      await page.locator('[data-testid=screen-mode-window]').click();
      await page.locator('[data-testid=screen-source]').filter({ hasText: 'Test window' }).waitFor();
      await openRoute(page, '/tools');
      await press();
      await page.locator('[data-sonner-toast]').filter({ hasText: '还没有选好录制内容' }).waitFor();
      await openRoute(page, ROUTE);
      // A window, because the bar has no place beside a whole screen on a Mac with one display.
      await page.locator('[data-testid=screen-source]').click();
      await page.locator('[data-testid=screen-source][aria-checked=true]').waitFor();

      // From any page, and without the countdown of the settings.
      await openRoute(page, '/tools');
      await press();
      await page.locator('[data-testid=titlebar-screen]').waitFor();
      await openRoute(page, ROUTE);
      await phase(page, 'recording');
      await page.waitForTimeout(2500);
      const heard = await app.evaluate(async ({ BrowserWindow }) => {
        const host = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('screen-recorder-host'))!;
        return host.webContents.executeJavaScript("navigator.mediaDevices.dispatchEvent(new Event('devicechange'))");
      });
      expect(heard).toBe(true);
      // The test picture has 30 frames a second, half of what was asked for.
      await page.locator('[data-testid=screen-capture-slow]').waitFor();
      expect(await page.locator('[data-testid=screen-captured-fps]').innerText()).toMatch(/实际 (2[6-9]|3[0-3]) fps/);
      const bar = await controlsOf(media);
      await bar.locator('#rate[data-slow=true]').waitFor();
      await bar.screenshot({ path: path.join(root, 'bar-slow.png'), omitBackground: true });
      await page.locator('[data-testid=screen-panel]').scrollIntoViewIfNeeded();
      await shoot(page, root, 'capture-slow');
      await page.waitForTimeout(5500);
      await press();
      await phase(page, 'recording');
      await page.locator('[data-testid=screen-stop]').click();
      await page.locator('[data-testid=screen-item][data-status=done]').filter({ hasText: '画面更新比所选帧率慢' }).waitFor();
      const file = path.join(output, (await readdir(output))[0]);
      const { video, audio } = await probe(file);
      console.log('[screen e2e] key', JSON.stringify({ video, audio }), '440 Hz', await tone(file, 440), '660 Hz', await tone(file, 660));
      expect(Math.abs(video.seconds - audio!.seconds)).toBeLessThan(0.25);
      // Both outputs are heard, one after the other.
      expect(await tone(file, 440)).toBeGreaterThan(-35);
      expect(await tone(file, 660)).toBeGreaterThan(-35);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 90_000);

  it.each(['en', 'ja'] as const)('fits the smallest window in %s, dark', async language => {
    const root = await createTestRun(path.resolve('test-results/screen-recorder'), `narrow-${language}-`);
    const media = await open(root);
    try {
      const { page } = media;
      await setAppearance(page, { theme: 'dark', language, route: ROUTE });
      await setWindowSize(media, { width: 786, height: 540 });
      for (const id of ['screen-microphone', 'screen-mode-region']) await page.locator(`[data-testid=${id}]`).click();
      await page.locator('[data-testid=screen-source][aria-checked=true]').waitFor();
      await settle(page);
      // The highlight slides to the chosen kind and must end exactly behind it.
      await page.waitForFunction(() => {
        const option = document.querySelector('[data-testid=screen-mode-region]')!.getBoundingClientRect();
        const highlight = [...document.querySelectorAll('[data-testid=screen-sources] [data-slot=segmented-control-indicator]')].map(element => element.getBoundingClientRect()).find(box => box.width > 0);
        return !!highlight && Math.abs(highlight.left - option.left) < 2 && Math.abs(highlight.right - option.right) < 2;
      }, undefined, { timeout: 5000 });
      await page.locator('[data-testid=screen-panel]').scrollIntoViewIfNeeded();
      await shoot(page, root, 'panel');
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await page.locator('[data-testid=screen-settings]').scrollIntoViewIfNeeded();
      await shoot(page, root, 'settings');
      const shortcuts = page.locator('[data-testid=screen-shortcuts]');
      await shortcuts.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await settle(page);
      const bounds = await shortcuts.evaluate(element => {
        const { top, bottom } = element.getBoundingClientRect();
        return { top, below: innerHeight - bottom };
      });
      expect(bounds.top).toBeGreaterThan(40);
      expect(bounds.below).toBeGreaterThan(64);
      await shoot(page, root, 'shortcuts');
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 60_000);

  it.runIf(process.platform === 'darwin')('explains the permission macOS wants and offers nothing to record before', async () => {
    const root = await createTestRun(path.resolve('test-results/screen-recorder'), 'permission-');
    const media = await open(root, 'profile', 'none');
    try {
      const { app, page } = media;
      await app.evaluate(({ systemPreferences }) => { systemPreferences.getMediaAccessStatus = () => 'denied'; });
      await page.reload();
      await waitForApp(page);
      await page.locator('[data-testid=screen-permission]').waitFor();
      await settle(page);
      await shoot(page, root, 'permission');
      expect(await page.locator('[data-testid=screen-start]').isDisabled()).toBe(true);
      expect(await page.locator('[data-testid=screen-sources]').count()).toBe(0);
      expect(await page.evaluate(() => window.screenRecorder!.listSources({ kind: 'screen' }))).toEqual({ ok: false, error: { code: 'screen_denied' } });
      // Only the recorder's own hidden page may capture; the application's page is refused.
      expect(await page.evaluate(() => navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 'captured', error => error.name))).not.toBe('captured');
    } finally { await media.close(); }
  }, 60_000);

  it('saves by itself what was being recorded when the application was closed', async () => {
    const root = await createTestRun(path.resolve('test-results/screen-recorder'), 'quit-');
    const first = await open(root);
    await chooseOutput(first.page);
    for (const id of ['screen-countdown-0', 'screen-minimize']) await first.page.locator(`[data-testid=${id}]`).click();
    await first.page.locator('[data-testid=screen-source][aria-checked=true]').waitFor();
    await first.page.locator('[data-testid=screen-start]').click();
    await phase(first.page, 'recording');
    await first.page.waitForTimeout(3000);
    await first.close();
    const second = await open(root);
    try {
      await second.page.locator('[data-testid=screen-item][data-status=done]').waitFor();
      const { video } = await probe(path.join(second.output, (await readdir(second.output))[0]));
      expect(video.seconds).toBeGreaterThan(2.5);
      expect(second.errors).toEqual([]);
    } finally { await second.close(); }
  }, 90_000);

  it('recovers a recording after the application was killed', async () => {
    const root = await createTestRun(path.resolve('test-results/screen-recorder'), 'crash-');
    const first = await open(root);
    await chooseOutput(first.page);
    for (const id of ['screen-countdown-0', 'screen-minimize']) await first.page.locator(`[data-testid=${id}]`).click();
    await first.page.locator('[data-testid=screen-source][aria-checked=true]').waitFor();
    await first.page.locator('[data-testid=screen-start]').click();
    await phase(first.page, 'recording');
    await first.page.waitForTimeout(7000);
    const gone = new Promise(resolve => first.app.process().once('exit', resolve));
    first.app.process().kill('SIGKILL');
    await gone;
    const second = await open(root);
    try {
      const { page, output } = second;
      await page.locator('[data-testid=screen-item][data-status=interrupted]').waitFor();
      await settle(page);
      await shoot(page, root, 'interrupted');
      await page.locator('[data-testid=screen-item-recover]').click();
      await page.locator('[data-testid=screen-item][data-status=done]').waitFor();
      const { video } = await probe(path.join(output, (await readdir(output))[0]));
      console.log('[screen e2e] recovered seconds', video.seconds);
      // The last piece, about two seconds, may be lost.
      expect(video.seconds).toBeGreaterThan(4);
      expect(second.errors).toEqual([]);
    } finally { await second.close(); }
  }, 90_000);
});
