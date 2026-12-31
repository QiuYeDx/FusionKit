import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright/test';
import { afterEach, describe, expect, it } from 'vitest';
import { hasHorizontalOverflow, launchMediaApp, openRoute, setAppearance, settle, shoot, type Language, type MediaApp, waitForApp, type Theme } from '../media-converter/helpers/media-ui';
import { createTestRun } from '../support/testRun';
import { SENTENCES, startFakeService, type FakeService, type Script } from './fake-service';

/**
 * Realtime subtitles in the real app, quiet. The sound is a tone and the services are a server in this process
 * (FUSIONKIT_TEST_REALTIME, honoured only by an unpackaged build); the capture page, the WebSocket, the session, the
 * subtitle window and the page are the real ones. Run after `pnpm run pretest` with FUSIONKIT_REALTIME_E2E=1.
 */
const ROUTE = '/tools/subtitle/realtime';
const KEY = 'sk-made-up-key-0001';
let service: FakeService, media: MediaApp;
const id = (name: string) => `[data-testid=${name}]`;
const panel = (phase: string) => `[data-testid=realtime-panel][data-phase=${phase}]`;

afterEach(async () => { delete process.env.FUSIONKIT_TEST_REALTIME; await media?.close(); await service?.close(); });

async function open(name: string, script: Partial<Script> = {}, look: { theme?: Theme; language?: Language; size?: { width: number; height: number } } = {}) {
  const root = await createTestRun(path.resolve('test-results/realtime-subtitles'), name + '-');
  service = await startFakeService(script);
  process.env.FUSIONKIT_TEST_REALTIME = service.address;
  media = await launchMediaApp({ run: root, size: look.size ?? { width: 1080, height: 786 } });
  await setAppearance(media.page, { theme: look.theme ?? 'light', language: look.language ?? 'zh', route: ROUTE });
  await media.page.locator('[data-testid=realtime-subtitles][data-load=ready]').waitFor();
  return { root, page: media.page };
}
async function configure(page: Page) {
  await page.locator(id('realtime-connect')).click();
  await page.locator(id('realtime-key')).fill(KEY);
  await page.locator(id('realtime-save')).click();
  await page.locator('[data-testid=realtime-connect][data-key=saved]').waitFor();
  await page.locator(id('realtime-connection')).waitFor({ state: 'detached' });
}
async function start(page: Page) {
  await page.locator(id('realtime-start')).click();
  const confirm = page.getByRole('button', { name: '同意并开始' });
  if (await confirm.waitFor({ timeout: 1500 }).then(() => true, () => false)) await confirm.click();
  await page.locator(panel('running')).waitFor();
}
async function overlay(name = 'overlay'): Promise<Page> {
  const find = () => media.app.windows().find(window => window.url().includes('realtime-subtitles-' + name));
  for (let i = 0; i < 100 && !find(); i++) await media.page.waitForTimeout(50);
  return find()!;
}
const cue = (page: Page, text: string) => page.locator(id('realtime-cue')).filter({ hasText: text });

describe.runIf(process.env.FUSIONKIT_REALTIME_E2E === '1')('realtime subtitles (Electron)', () => {
  it('goes from the sound of the computer to bilingual subtitles on the desktop, and stops for good', async () => {
    const { root, page } = await open('flow');
    await settle(page);
    await shoot(page, root, 'first');
    // Nothing is sent before the user has set it up and agreed.
    expect(service.tasks).toHaveLength(0);
    await page.locator(id('realtime-connect')).click();
    await page.locator(id('realtime-key')).fill(KEY);
    await settle(page);
    await shoot(page, root, 'connection');
    await page.locator(id('realtime-test')).click();
    await page.locator(id('realtime-test-result')).getByText('可以使用').nth(1).waitFor();
    expect(service.tasks[0].frames).toBe(0);
    await page.locator(id('realtime-save')).click();
    await page.locator(id('realtime-connection')).waitFor({ state: 'detached' });
    await page.locator(id('realtime-start')).click();
    await page.getByRole('button', { name: '同意并开始' }).waitFor();
    await settle(page);
    await shoot(page, root, 'consent');
    expect(service.tasks).toHaveLength(1);
    await page.getByRole('button', { name: '同意并开始' }).click();
    await page.locator(panel('running')).waitFor();

    const subs = await overlay();
    await cue(page, SENTENCES[1]).filter({ hasText: '今天继续玩《空洞骑士》。' }).waitFor();
    await subs.locator('.unit').filter({ hasText: '今天继续玩《空洞骑士》。' }).waitFor();
    await subs.screenshot({ path: path.join(root, 'overlay.png'), omitBackground: false });
    await shoot(page, root, 'running');
    // The service repeats its packets; the page has every sentence once.
    expect(await cue(page, SENTENCES[0]).count()).toBe(1);
    expect(service.translations.filter(request => request.messages[0].content === SENTENCES[0])).toHaveLength(1);
    const task = service.tasks[1];
    expect(task.authorization).toBe(`Bearer ${KEY}`);
    expect([...task.sizes]).toEqual([3200]);
    expect(task.start.payload.parameters.language_hints).toEqual(['ja']);

    // The window lies over the others and never takes the focus.
    const state = await media.app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(one => one.webContents.getURL().includes('realtime-subtitles-overlay'))!;
      return { focusable: window.isFocusable(), focused: window.isFocused(), visible: window.isVisible() };
    });
    expect(state).toEqual({ focusable: false, focused: false, visible: true });

    // It goes on when the page is left, and the title bar shows it.
    await openRoute(page, '/tools');
    await page.locator(id('titlebar-realtime')).waitFor();
    await settle(page);
    await shoot(page, root, 'tools');
    const before = service.frames();
    await page.waitForTimeout(700);
    expect(service.frames()).toBeGreaterThan(before);
    await page.locator(id('titlebar-realtime-stop')).click();
    await page.locator(id('titlebar-realtime')).waitFor({ state: 'detached' });
    const sent = service.frames(), asked = service.translations.length;
    await page.waitForTimeout(1200);
    expect(service.frames()).toBe(sent);
    expect(service.translations).toHaveLength(asked);
    expect(service.tasks.at(-1)).toMatchObject({ finished: true, closed: true });
    expect(media.app.windows().some(one => /overlay|recorder-host/.test(one.url()))).toBe(false);

    // The subtitles are still there, also after the page is loaded again.
    await page.reload();
    await waitForApp(page);
    await openRoute(page, ROUTE);
    await cue(page, SENTENCES[0]).waitFor();
    await settle(page);
    await shoot(page, root, 'ended');
    expect(media.errors).toEqual([]);

    // Saved where the user says, and opened in Subtitle Studio.
    const file = path.join(root, 'saved.srt');
    await media.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as unknown as typeof dialog.showSaveDialog; }, file);
    await page.locator(id('realtime-export')).click();
    await page.locator(id('realtime-export-srt')).waitFor();
    await settle(page);
    await shoot(page, root, 'export');
    await page.locator(id('realtime-export-srt')).click();
    await page.locator('[data-sonner-toast]').filter({ hasText: 'saved.srt' }).waitFor();
    expect(await readFile(file, 'utf8')).toContain('みなさん、こんばんは。\n大家晚上好。');
    await page.locator('[role=menu]').waitFor({ state: 'detached' });
    await settle(page);
    await page.locator(id('realtime-export')).click();
    await page.locator(id('realtime-export-studio')).click();
    await page.waitForFunction(() => location.hash.includes('/tools/subtitle/studio'));
    await page.getByText(SENTENCES[0]).first().waitFor();
    await settle(page);
    await shoot(page, root, 'studio');

    // The key is nowhere a page, a log or a readable file could show it.
    const seen = await page.evaluate(async () => JSON.stringify({ ...localStorage }) + JSON.stringify(await window.realtimeSubtitles!.getSnapshot({})));
    expect(seen).not.toContain(KEY);
    expect(media.mainLog.join('\n')).not.toContain(KEY);
    const folder = path.join(root, 'profile', 'realtime-subtitles');
    for (const file of (await readdir(folder, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name)) expect(await readFile(path.join(folder, file), 'utf8')).not.toContain(KEY);
  }, 90_000);

  it('pauses, reconnects, switches what it shows, and locks the window', async () => {
    const { root, page } = await open('control');
    await configure(page);
    await start(page);
    await cue(page, SENTENCES[0]).waitFor();
    await page.locator(id('realtime-pause')).click();
    await page.locator(panel('paused')).waitFor();
    const subs = await overlay();
    await settle(page);
    await shoot(page, root, 'paused');
    const sent = service.frames();
    await page.waitForTimeout(1000);
    expect(service.frames()).toBe(sent);
    expect(media.app.windows().some(one => one.url().includes('recorder-host'))).toBe(false);

    // The next connection drops after a second, and comes back by itself.
    service.script.dropAfter = 10;
    await subs.locator('#bar [data-action=pause]').dispatchEvent('click');
    await page.locator(panel('reconnecting')).waitFor();
    await shoot(page, root, 'reconnecting');
    await page.locator(panel('running')).waitFor();
    expect(service.tasks.length).toBe(3);

    // The original only: no translation is asked for.
    await page.locator(id('realtime-display-source')).click();
    await page.waitForTimeout(300);
    const asked = service.translations.length, count = await page.locator(id('realtime-cue')).count();
    await page.waitForFunction(count => document.querySelectorAll('[data-testid=realtime-cue][data-status=final]').length > count, count);
    expect(service.translations).toHaveLength(asked);
    await page.locator(id('realtime-display-target')).click();
    await page.locator(id('realtime-translate-missing')).click();
    await page.waitForFunction(() => !document.querySelector('[data-testid=realtime-translate-missing]'));
    expect(service.translations.length).toBeGreaterThan(asked);

    // Locked, clicks go through; the small lock, the switch and the buttons still work.
    await subs.evaluate(() => document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 50, clientY: 50 })));
    await subs.waitForTimeout(250);
    await subs.screenshot({ path: path.join(root, 'overlay-hover.png') });
    const before = await subs.evaluate(() => document.body.style.fontSize);
    await subs.locator('#bar [data-action=larger]').click();
    await subs.waitForFunction(before => document.body.style.fontSize !== before, before);
    await subs.locator('#bar [data-action=lock]').click();
    await subs.waitForFunction(() => document.body.dataset.locked === 'true');
    await page.locator('#realtime-locked[data-state=checked]').waitFor();
    await subs.screenshot({ path: path.join(root, 'overlay-locked.png') });
    await subs.locator('#unlock').dispatchEvent('click');
    await subs.waitForFunction(() => document.body.dataset.locked === 'false');

    // An earlier sentence is shown whole or not at all.
    const cut = await subs.evaluate(async () => {
      let found = 0;
      for (let i = 0; i < 15; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        const units = [...document.querySelectorAll<HTMLElement>('.unit:not(.leaving)')];
        found += units.slice(0, -1).filter(unit => unit.offsetTop < 0 && !unit.classList.contains('hidden')).length;
      }
      return found;
    });
    expect(cut).toBe(0);

    // Dragged and resized by hand.
    const bounds = () => media.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(one => one.webContents.getURL().includes('realtime-subtitles-overlay'))!.getBounds());
    const old = await bounds();
    await subs.mouse.move(100, 60);
    await subs.mouse.down();
    await subs.mouse.move(140, 80, { steps: 3 });
    await subs.mouse.up();
    const moved = await bounds();
    expect([moved.width, moved.height]).toEqual([old.width, old.height]);
    expect(moved.x !== old.x || moved.y !== old.y).toBe(true);

    // Hidden is not stopped.
    await subs.locator('#bar [data-action=hide]').dispatchEvent('click');
    await page.locator('[data-testid=realtime-window-toggle][aria-pressed=false]').waitFor();
    const frames = service.frames();
    await page.waitForTimeout(500);
    expect(service.frames()).toBeGreaterThan(frames);
    await page.locator(id('realtime-window-toggle')).click();
    await page.locator('[data-testid=realtime-window-toggle][aria-pressed=true]').waitFor();
    await subs.locator('#bar [data-action=stop]').dispatchEvent('click');
    await page.locator(panel('idle')).waitFor();
    expect(media.errors).toEqual([]);
  }, 90_000);

  it('is set up on the desktop before a session, and floats on without the main window', async () => {
    const { root, page } = await open('look');
    await page.locator(id('realtime-adjust')).click();
    const subs = await overlay(), look = await overlay('panel');
    await subs.locator('.unit').nth(1).waitFor();
    await look.locator('[data-key=fontSize]').waitFor();
    await page.locator(id('realtime-close-preview')).waitFor();
    await settle(page);
    await shoot(page, root, 'preview-page');
    await look.waitForTimeout(300);
    await look.screenshot({ path: path.join(root, 'panel.png') });
    await subs.screenshot({ path: path.join(root, 'preview.png') });
    // Nothing is heard and nobody is asked.
    expect(service.tasks).toHaveLength(0);
    expect(media.app.windows().some(one => one.url().includes('recorder-host'))).toBe(false);
    const size = () => media.app.evaluate(({ BrowserWindow }) => { const { width, height } = BrowserWindow.getAllWindows().find(one => one.webContents.getURL().includes('realtime-subtitles-overlay'))!.getBounds(); return { width, height }; });
    const before = await size();

    const styles = () => subs.evaluate(() => { const main = getComputedStyle(document.querySelector('.unit .main')!), panel = getComputedStyle(document.getElementById('panel')!); return { color: main.color, stroke: main.webkitTextStrokeWidth, align: main.textAlign, size: main.fontSize, font: main.fontFamily.includes('Songti'), units: document.querySelectorAll('.unit:not(.leaving)').length, panel: panel.backgroundColor, first: document.body.dataset.first }; });
    await look.locator('[data-value=lookYellow]').click();
    await look.locator('[data-value=right]').click();
    await look.locator('[data-value=serif]').click();
    await look.locator('[aria-labelledby=label-sentences] [data-value="3"]').click();
    await look.locator('[aria-labelledby=label-first] [data-value=source]').click();
    await look.locator('[data-key=fontSize]').fill('40');
    await subs.waitForFunction(() => document.body.style.fontSize === '40px' && document.querySelectorAll('.unit:not(.leaving)').length === 3);
    expect(await styles()).toMatchObject({ color: 'rgb(255, 228, 92)', align: 'right', size: '40px', font: true, units: 3, first: 'source' });
    expect((await styles()).stroke).not.toBe('0px');
    expect((await size()).height).toBeGreaterThan(before.height);
    await subs.waitForTimeout(300);
    await subs.screenshot({ path: path.join(root, 'yellow.png') });
    await look.screenshot({ path: path.join(root, 'panel-changed.png') });
    await look.locator('[data-value=lookLight]').click();
    await subs.waitForTimeout(300);
    await subs.screenshot({ path: path.join(root, 'light.png') });
    // What it shows here is what the page and the next session show.
    await look.locator('[aria-labelledby=label-show] [data-value=target]').click();
    await page.locator('[data-testid=realtime-display-target][aria-checked=true], [data-testid=realtime-display-target][data-state=on], [data-testid=realtime-display-target][aria-pressed=true]').waitFor();
    await subs.waitForFunction(() => [...document.querySelectorAll('.unit .second')].every(node => !node.textContent));
    await look.locator('#reset').click();
    await subs.waitForFunction(() => document.body.style.fontSize === '28px');
    expect(await size()).toEqual(before);

    // The session takes the window over; minimized, the main window takes nothing with it.
    await look.locator('[data-value=lookOutline]').click();
    await configure(page);
    await start(page);
    await subs.locator('.unit').filter({ hasText: '大家晚上好。' }).waitFor();
    expect(await subs.locator('.unit').filter({ hasText: '字幕会显示在这里' }).count()).toBe(0);
    const main = (what: 'minimize' | 'state') => media.app.evaluate(({ BrowserWindow }, what) => {
      const all = BrowserWindow.getAllWindows(), own = all.find(one => /index\.html/.test(one.webContents.getURL()))!;
      if (what === 'minimize') own.minimize();
      return { minimized: own.isMinimized(), subtitles: all.find(one => one.webContents.getURL().includes('realtime-subtitles-overlay'))!.isVisible() };
    }, what);
    await main('minimize');
    await expect.poll(() => main('state')).toEqual({ minimized: true, subtitles: true });
    const frames = service.frames(), said = await subs.locator('.unit').last().textContent();
    await subs.waitForFunction(said => document.querySelector('.unit:last-child')?.textContent !== said, said);
    expect(service.frames()).toBeGreaterThan(frames);
    // Still set up by hand, and the way back to FusionKit is on the window.
    await look.locator('[aria-labelledby=label-color] [data-value="#93f0a8"]').click();
    await subs.waitForFunction(() => document.body.style.getPropertyValue('--color') === '#93f0a8');
    await subs.locator('#bar [data-action=adjust]').dispatchEvent('click');
    await expect.poll(() => media.app.windows().some(one => one.url().includes('realtime-subtitles-panel'))).toBe(false);
    await subs.locator('#bar [data-action=open]').dispatchEvent('click');
    await expect.poll(() => main('state')).toEqual({ minimized: false, subtitles: true });
    await page.locator(id('realtime-stop')).click();
    await page.locator(panel('idle')).waitFor();
    await expect.poll(() => media.app.windows().some(one => /overlay|panel/.test(one.url()))).toBe(false);
    expect(media.errors).toEqual([]);
  }, 90_000);

  it.runIf(process.platform === 'darwin')('goes on when the main window is closed, and brings it back', async () => {
    const { page } = await open('closed');
    await configure(page);
    await start(page);
    const subs = await overlay();
    await subs.locator('.unit').first().waitFor();
    await page.evaluate(() => { window.close(); });
    await expect.poll(() => media.app.windows().some(one => /index\.html/.test(one.url()))).toBe(false);
    const frames = service.frames();
    await subs.waitForTimeout(2500);
    expect(service.frames()).toBeGreaterThan(frames);
    // Hiding the subtitles too would leave nothing that shows it runs.
    await subs.locator('#bar [data-action=hide]').dispatchEvent('click');
    await expect.poll(() => media.app.windows().some(one => /index\.html/.test(one.url())), { timeout: 10_000 }).toBe(true);
    const again = media.app.windows().find(one => /index\.html/.test(one.url()))!;
    await waitForApp(again);
    await openRoute(again, ROUTE);
    await again.locator(panel('running')).waitFor();
    await again.locator(id('realtime-stop')).click();
    await again.locator(panel('idle')).waitFor();
    expect(media.mainLog.filter(line => /has been destroyed|Uncaught/.test(line))).toEqual([]);
  }, 60_000);

  it('says what is wrong, and stops before it costs more than allowed', async () => {
    const { root, page } = await open('limits', { refuse: { status: 401, code: 'InvalidApiKey' } }, { theme: 'dark' });
    await configure(page);
    await page.locator(id('realtime-start')).click();
    await page.getByRole('button', { name: '同意并开始' }).click();
    await page.locator(id('realtime-notice')).filter({ hasText: 'API Key 无效' }).waitFor();
    await settle(page);
    await shoot(page, root, 'refused');
    expect(service.frames()).toBe(0);
    expect(media.app.windows().some(one => one.url().includes('recorder-host'))).toBe(false);

    service.script.refuse = null;
    // The money for translations is gone at the provider; the speech goes on.
    service.script.translate = () => ({ status: 400, body: { error: { code: 'Arrearage', message: 'made up' } } });
    await start(page);
    await page.locator(id('realtime-translation-notice')).filter({ hasText: '欠费' }).waitFor();
    await cue(page, SENTENCES[1]).waitFor();
    await settle(page);
    await shoot(page, root, 'translation-stopped');
    expect(service.translations).toHaveLength(1);
    await page.locator(id('realtime-stop')).click();
    await page.locator(panel('idle')).waitFor();

    // The smallest budget is 400 seconds of sound, so the limit is reached through the time.
    await page.locator(id('realtime-advanced')).click();
    await page.locator(id('realtime-glossary')).fill('ホロウナイト=空洞骑士\nホロウナイト=空洞骑兵');
    await page.getByText('这些词写了两个不同的译名').waitFor();
    await settle(page);
    await shoot(page, root, 'advanced');
    await page.locator(id('realtime-start')).click();
    await page.locator(id('realtime-notice')).filter({ hasText: '两个不同的译名' }).waitFor();
    expect(media.errors).toEqual([]);
  }, 90_000);

  it('runs beside a recording without either getting in the way of the other', async () => {
    process.env.FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic';
    try {
      const { page } = await open('beside');
      await configure(page);
      await start(page);
      await openRoute(page, '/tools/media/recorder');
      await page.evaluate(async () => { await window.audioRecorder!.start({ format: 'wav', bitrateKbps: 192, excludeOwnAudio: true, preventSleep: false, namePrefix: 'test' } as never); });
      await page.waitForFunction(async () => { const result = await window.audioRecorder!.getSnapshot(); return result.ok && result.value.phase === 'recording'; });
      const before = service.frames();
      await page.waitForTimeout(1000);
      expect(service.frames() - before).toBeGreaterThanOrEqual(7);
      expect(media.app.windows().filter(one => one.url().includes('audio-recorder-host'))).toHaveLength(2);
      // Ending the subtitles leaves the recording alone.
      await page.locator(id('titlebar-realtime-stop')).click();
      await page.locator(id('titlebar-realtime')).waitFor({ state: 'detached' });
      expect(await page.evaluate(async () => { const result = await window.audioRecorder!.getSnapshot(); return result.ok && result.value.phase; })).toBe('recording');
      expect(media.app.windows().filter(one => one.url().includes('audio-recorder-host'))).toHaveLength(1);
      await page.evaluate(() => window.audioRecorder!.discardActive());
      expect(media.errors).toEqual([]);
    } finally { delete process.env.FUSIONKIT_TEST_RECORDER_SOURCE; }
  }, 60_000);

  it.each([
    ['narrow-ja', { theme: 'light', language: 'ja', size: { width: 786, height: 640 } }], ['dark-en', { theme: 'dark', language: 'en', size: { width: 1280, height: 860 } }],
  ] as const)('fits its window (%s)', async (name, look) => {
    const { root, page } = await open(name, {}, look);
    await configure(page);
    await settle(page);
    expect(await hasHorizontalOverflow(page)).toBe(false);
    await shoot(page, root, 'idle');
    await page.locator(id('realtime-start')).click();
    await page.locator('[role=dialog] button').last().click();
    await page.locator(panel('running')).waitFor();
    await cue(page, SENTENCES[2]).waitFor();
    await page.waitForTimeout(400);
    expect(await hasHorizontalOverflow(page)).toBe(false);
    await shoot(page, root, 'running');
    await (await overlay()).screenshot({ path: path.join(root, 'overlay.png') });
    await page.locator(id('realtime-adjust')).click();
    const sheet = await overlay('panel');
    await sheet.locator('[data-value=wide]').waitFor();
    await sheet.waitForTimeout(300);
    await sheet.screenshot({ path: path.join(root, 'panel.png') });
    // Every word of the panel is there to be read.
    expect(await sheet.evaluate(() => [...document.querySelectorAll<HTMLElement>('.options button, .looks button, .row > span')].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline').map(node => node.textContent))).toEqual([]);
    expect(media.errors).toEqual([]);
  }, 60_000);
});
