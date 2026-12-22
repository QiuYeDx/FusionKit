import path from 'node:path';
import { expect, it } from 'vitest';
import type { Page } from '@playwright/test';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, dropFiles, launchMediaApp, lavfi, makeMedia, setAppearance, settle } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';
const line = '[data-testid=editor-timeline]';

/** The end of the timeline on screen and the width of what is being removed, every frame while `steps` click. */
const watch = (page: Page, steps: { at: number; click: string }[], length: number) => page.evaluate(({ steps, length, line }) => new Promise<{ time: number; red: number; tick: number }[]>(resolve => {
  const rows: { time: number; red: number; tick: number }[] = [];
  const left = steps.slice();
  let first = 0;
  const frame = (now: number) => {
    first ||= now;
    while (left.length && now - first >= left[0].at) (document.querySelector(`[data-testid=${left.shift()!.click}]`) as HTMLElement).click();
    const root = document.querySelector(line)!;
    const marks = [...root.previousElementSibling!.children].map(mark => mark.getBoundingClientRect().x);
    rows.push({ time: now - first, red: root.querySelector('[class*="bg-destructive"]')?.getBoundingClientRect().width ?? 0, tick: marks[1] - marks[0] });
    if (now - first < length) requestAnimationFrame(frame); else resolve(rows);
  };
  requestAnimationFrame(frame);
}), { steps, length, line });

it.runIf(enabled)('zooms under the pointer, deletes with Backspace and turns a cut round midway without a jump', async () => {
  const run = await createTestRun(path.resolve('test-results/media-interaction'), 'audio-');
  const file = await makeMedia(run, 'tone.wav', [...lavfi.tone({ seconds: 40 }), '-c:a', 'pcm_s16le']);
  const media = await launchMediaApp({ run, size: { width: 1180, height: 860 } });
  const { page } = media;
  const id = (name: string) => page.getByTestId('editor-' + name);
  try {
    await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/editor' });
    await dropFiles(page, '[data-testid=audio-editor]', [file]);
    await page.waitForSelector('[data-testid=editor-wave] path[d^=M]', { state: 'attached' });
    await settle(page);
    const box = (await id('timeline').boundingBox())!;
    const clickAt = async (part: number) => { await page.mouse.click(box.x + box.width * part, box.y + 70); return id('cursor').innerText(); };

    // A pinch keeps the time under the fingers where it is.
    const before = await clickAt(0.75);
    await id('timeline').evaluate((element, x) => {
      for (let i = 0; i < 24; i++) element.dispatchEvent(new WheelEvent('wheel', { deltaY: -6, ctrlKey: true, clientX: x, bubbles: true, cancelable: true }));
    }, box.x + box.width * 0.75);
    await expect.poll(async () => parseFloat(await id('zoom').innerText())).toBeGreaterThan(3);
    const seconds = (text: string) => text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    expect(Math.abs(seconds(await clickAt(0.75)) - seconds(before))).toBeLessThan(0.05);
    // A plain wheel is the page's; the zoom does not change.
    const zoom = await id('zoom').innerText();
    await page.mouse.wheel(0, 60);
    expect(await id('zoom').innerText()).toBe(zoom);
    await id('zoom').click();
    await expect.poll(() => id('zoom').innerText()).toBe('1×');

    const select = async () => {
      await id('start').fill('10'); await id('start').press('Enter');
      await id('end').fill('25'); await id('end').press('Enter');
    };
    await select();
    await id('timeline').focus();
    await page.keyboard.press('Backspace');
    expect(await id('duration').innerText()).toBe('00:25.000');
    await page.keyboard.press('ControlOrMeta+z');
    expect(await id('duration').innerText()).toBe('00:40.000');
    // In a field Backspace edits the text.
    await id('end').focus();
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Escape');
    expect(await id('duration').innerText()).toBe('00:40.000');
    await page.waitForTimeout(700);

    const rows = await watch(page, [{ at: 0, click: 'editor-delete' }, { at: 110, click: 'editor-undo' }], 1000);
    const widest = Math.max(...rows.map(row => row.red));
    expect(widest).toBeGreaterThan(200);
    // The marks spread while the cut closes and return: their distance never leaps, not even at the turn.
    const ticks = rows.filter((row, i) => i > 0 && Number.isFinite(row.tick) && Math.abs(row.tick - rows[i - 1].tick) < rows[0].tick * 0.4);
    const leaps = ticks.slice(1).map((row, i) => Math.abs(row.tick - ticks[i].tick) / Math.max(1, (row.time - ticks[i].time) / 16.7));
    expect(Math.max(...leaps)).toBeLessThan(rows[0].tick * 0.12);
    expect(Math.abs(rows.at(-1)!.tick - rows[0].tick)).toBeLessThan(0.6);
    expect(await id('duration').innerText()).toBe('00:40.000');

    // Without motion a cut is there at once.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(100);
    await select();
    const still = await watch(page, [{ at: 0, click: 'editor-delete' }], 250);
    expect(Math.max(...still.map(row => row.red))).toBe(0);
    expect(await id('duration').innerText()).toBe('00:25.000');
    expect(media.errors).toEqual([]);
  } finally { await media.close(); }
}, 60000);

it.runIf(enabled)('plays across the eight-second pieces of a preview without stopping, with the playhead moving every frame', async () => {
  const run = await createTestRun(path.resolve('test-results/media-interaction'), 'video-');
  const file = await makeMedia(run, 'clip.mp4', [...lavfi.video({ seconds: 14 }), ...lavfi.tone({ seconds: 14 }), '-c:v', FIXTURE_H264, '-b:v', '500k', '-c:a', 'aac']);
  const media = await launchMediaApp({ run, size: { width: 1180, height: 940 } });
  const { page } = media;
  try {
    await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/trimmer' });
    await dropFiles(page, '[data-testid=video-trimmer]', [file]);
    await page.getByTestId('trim-frame').waitFor();
    await page.getByTestId('trim-play').click();
    await page.waitForFunction(() => (document.querySelector('[data-testid=trim-video]') as HTMLVideoElement)?.currentTime > 0.2);
    const { longest, changes, last } = await page.evaluate(line => new Promise<{ longest: number; changes: number; last: number }>(resolve => {
      const root = document.querySelector(line)!;
      const began = performance.now();
      let value = Number(root.getAttribute('aria-valuenow')), since = began, longest = 0, changes = 0;
      const frame = (now: number) => {
        const next = Number(root.getAttribute('aria-valuenow'));
        if (next !== value) { longest = Math.max(longest, now - since); since = now; value = next; changes++; }
        if (next / 48000 > 10 || now - began > 14000) resolve({ longest, changes, last: next / 48000 }); else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }), line);
    console.log('preview', { longest: Math.round(longest), changes, last });
    expect(last).toBeGreaterThan(10);
    expect(longest).toBeLessThan(400);
    // 25 pictures a second for ten seconds; the video's own time events would give about four.
    expect(changes).toBeGreaterThan(150);
    expect(media.errors).toEqual([]);
  } finally { await media.close(); }
}, 60000);
