import { execFileSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestRun } from '../support/testRun';
import { BUNDLED_FFMPEG, BUNDLED_FFPROBE, MEDIA_TOOLS_HOST, hasHorizontalOverflow, launchMediaApp, lavfi, makeMedia, setAppearance, setWindowSize, settle, stubDialogs } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';

const route = '/tools/media/trimmer';
const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';
const probe = (file: string) => JSON.parse(execFileSync(BUNDLED_FFPROBE, ['-v', 'error', '-show_streams', '-of', 'json', file], { windowsHide: true, encoding: 'utf8' })).streams;
const nameOf = ([r, g, b]: Uint8Array) => r > 128 && g > 128 && b > 128 ? 'white' : r > 128 ? 'red' : g > 128 ? 'green' : b > 128 ? 'blue' : 'black';
function corners(file: string) {
  const rgb = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=4:4:flags=area,format=rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
  return [0, 3, 12, 15].map(i => nameOf(rgb.subarray(i * 3, i * 3 + 3))).join(' ');
}

describe.runIf(enabled)('picture and speed of the video trimmer in Electron', () => {
  it('crops by hand, turns, speeds up, saves a frame and exports named clips that look like the preview', async () => {
    const run = await createTestRun(path.resolve('test-results/video-trimmer'), 'look-ui-');
    const file = await makeMedia(run, '四色.mp4', ['-f', 'lavfi', '-i',
      'color=black:s=1280x720:r=30:d=6,geq=r=255*(lt(X\\,640)*lt(Y\\,360)+gte(X\\,640)*gte(Y\\,360)):g=255*gte(X\\,640):b=255*gte(Y\\,360),format=yuv420p', ...lavfi.tone({ seconds: 6 }),
      '-map', '0:v', '-map', '1:a', '-c:v', FIXTURE_H264, '-b:v', '2M', '-g', '30', '-c:a', 'aac']);
    const media = await launchMediaApp({ run, size: { width: 1180, height: 880 } });
    const { page, app } = media;
    page.setDefaultTimeout(13000);
    const id = (name: string) => page.getByTestId(name);
    const shot = async (name: string) => { await settle(page); await page.screenshot({ path: path.join(run, name + '.png'), scale: 'css' }); };
    const pick = async (name: string, option: string | RegExp) => {
      await id(name).click();
      await page.getByRole('option', { name: option }).click();
      await page.getByRole('listbox').waitFor({ state: 'detached' });
    };
    /** The colours a user sees in the four quadrants of the picture on the page. */
    const seen = async () => {
      await id('trim-stage').evaluate(node => node.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(900);
      const png = path.join(run, 'stage.png');
      const box = (await id('trim-stage').boundingBox())!;
      await page.screenshot({ path: png, clip: box });
      const raw = execFileSync(BUNDLED_FFMPEG, ['-v', 'error', '-i', png, '-vf', 'format=rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true, maxBuffer: 64e6 });
      const { width, height } = probe(png)[0];
      const at = (x: number, y: number) => raw.subarray((Math.round(y) * width + Math.round(x)) * 3);
      // The picture is centred; find how wide it is on the middle line above and below.
      let left = 0, top = 0;
      while (left < width / 2 && nameOf(at(left, height * 0.3)) === 'black') left++;
      while (top < height / 2 && nameOf(at(width / 2 - 30, top)) === 'black') top++;
      // Sample inside each quadrant. A constant bottom inset hits the source time badge at high DPI.
      const pictureWidth = width - 2 * left, pictureHeight = height - 2 * top;
      const colours = [0.25, 0.75].flatMap(y => [0.25, 0.75].map(x =>
        nameOf(at(left + pictureWidth * x, top + pictureHeight * y))));
      return { colours: colours.join(' '), shape: pictureWidth / pictureHeight };
    };
    const jobDone = async (count: number) => {
      await expect.poll(async () => {
        const job = await page.evaluate(() => window.videoTrimmer!.status());
        return job && !job.running ? job.failure ? 'failed' : job.files.length : 0;
      }, { timeout: 30000 }).toBe(count);
      return (await page.evaluate(() => window.videoTrimmer!.status()))!.files.map(name => path.join(path.dirname(file), name));
    };
    try {
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { files: [file] });
      await id('trim-picker').getByRole('button').click();
      await id('trim-frame').waitFor({ timeout: 30000 });
      expect((await seen()).colours).toBe('red green blue white');
      await shot('plain');
      await pick('trim-size', '480p');
      expect(await id('trim-result').innerText()).toContain('854 × 480');
      await pick('trim-size', '原分辨率');

      await id('trim-crop-start').click();
      // Opening the crop brings the whole picture into the window by itself.
      await expect.poll(async () => { const box = (await id('trim-stage').boundingBox())!; return box.y >= 40 && box.y + box.height <= 880; }, { timeout: 4000 }).toBe(true);
      await id('trim-shape-9:16').click();
      expect(await id('trim-crop-size').innerText()).toMatch(/^40[46] × 720$/);
      await page.waitForTimeout(800);
      await shot('crop');
      // To the right half, by hand; one undo takes the whole move back.
      const area = (await id('trim-crop').boundingBox())!;
      await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
      await page.mouse.down();
      await page.mouse.move(area.x + area.width / 2 + 400, area.y + area.height / 2, { steps: 12 });
      await page.mouse.up();
      const moved = await page.evaluate(async () => { const p = await window.videoTrimmer!.resume(); return p && p !== 'missing' ? p.look.crop : null; });
      await expect.poll(() => page.evaluate(async () => { const p = await window.videoTrimmer!.resume(); return p && p !== 'missing' ? p.look.crop!.x + p.look.crop!.width : 0; })).toBe(1280);
      expect(moved === null || moved.width < 410).toBe(true);
      await page.keyboard.press('Control+z');
      await expect.poll(() => page.evaluate(async () => { const p = await window.videoTrimmer!.resume(); return p && p !== 'missing' ? p.look.crop!.x : 0; })).toBeLessThan(450);
      await page.keyboard.press('Control+Shift+z');
      // A corner keeps the shape; the free shape does not.
      await id('trim-crop').evaluate(element => {
        element.addEventListener('pointercancel', () => element.setAttribute('data-cancelled', 'true'));
      });
      const pullTo = async (handle: string, dx: number, dy: number | 'bottom') => {
        await page.waitForTimeout(450);
        const box = (await id('trim-crop-' + handle).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        // Stay near the picture. A 300px overshoot can leave a short Electron window.
        const end = dy === 'bottom' ? area.y + area.height + 5 : box.y + box.height / 2 + dy;
        await page.mouse.move(box.x + box.width / 2 + dx, end, { steps: 8 });
        await page.mouse.up();
        await settle(page, '[data-testid=trim-crop]');
      };
      await pullTo('sw', 40, -60);
      const [w, h] = (await id('trim-crop-size').innerText()).split(' × ').map(Number);
      expect(w / h).toBeCloseTo(9 / 16, 1);
      expect(h).toBeLessThan(720);
      await page.getByTestId('trim-shape-free').click();
      await pullTo('s', 0, 'bottom');
      const [w2, h2] = (await id('trim-crop-size').innerText()).split(' × ').map(Number);
      expect(await id('trim-crop').getAttribute('data-cancelled')).toBeNull();
      expect([w2, h2]).toEqual([w, 720]);
      await page.keyboard.press('Escape');
      await id('trim-crop').waitFor({ state: 'detached' });
      const cropped = await seen();
      expect(cropped.colours).toBe('green green white white');
      expect(cropped.shape).toBeCloseTo(w2 / h2, 1);

      await id('trim-turn-right').click();
      await id('trim-flip').click();
      const turned = await seen();
      // Clockwise puts the white bottom at the left; the mirror brings it to the right.
      expect(turned.colours).toBe('green white green white');
      expect(turned.shape).toBeCloseTo(h2 / w2, 1);
      await pick('trim-speed', '2×');
      await shot('turned');
      await id('trim-play').click();
      await page.waitForFunction(() => { const v = document.querySelector<HTMLVideoElement>('[data-testid=trim-video]'); return !!v && v.currentTime > 0.6 && v.playbackRate === 2; });
      expect((await seen()).colours).toBe('green white green white');
      await id('trim-play').click();

      await id('trim-shoot').click();
      await expect.poll(async () => (await readdir(path.dirname(file))).some(name => name.endsWith('.png'))).toBe(true);
      const still = path.join(path.dirname(file), (await readdir(path.dirname(file))).find(name => name.endsWith('.png'))!);
      expect(path.basename(still)).toMatch(/^四色-截图-00\.0\d\.\d{3}\.png$/);
      expect([probe(still)[0].width, probe(still)[0].height, corners(still)]).toEqual([h2, w2, 'green white green white']);

      await id('editor-start').fill('3'); await id('editor-start').press('Enter');
      await id('trim-split').click();
      await pick('trim-scope', '分段保存');
      await id('editor-piece-name').last().fill('结尾');
      await id('editor-piece-name').last().press('Enter');
      expect(await id('trim-copy').isEnabled()).toBe(true);
      await id('trim-copy').click();
      await page.getByText(/快速裁剪直接复制原画面/).waitFor();
      await id('trim-use-exact').click();
      expect(await id('trim-result').innerText()).toContain(`${h2} × ${w2} · 2×`);
      await id('trim-result').scrollIntoViewIfNeeded();
      await shot('export');
      await id('trim-export').click();
      const files = await jobDone(2);
      expect(files.map(name => path.basename(name))).toEqual(['四色-裁剪-01.mp4', '四色-裁剪-02 结尾.mp4']);
      for (const name of files) {
        const [video, audio] = probe(name);
        expect([video.width, video.height, corners(name)]).toEqual([h2, w2, 'green white green white']);
        expect(Number(video.duration)).toBeCloseTo(1.5, 1);
        expect(Number(audio.duration)).toBeCloseTo(1.5, 1);
      }

      await setWindowSize(media, { width: 790, height: 760 });
      for (const [language, theme] of [['en', 'dark'], ['ja', 'light']] as const) {
        await setAppearance(page, { language, theme, route });
        await id('trim-frame').waitFor();
        // The look is part of the draft.
        expect(await id('trim-speed').innerText()).toBe('2×');
        expect((await seen()).colours).toBe('green white green white');
        expect(await hasHorizontalOverflow(page)).toBe(false);
        await shot(language);
        await id('trim-crop-start').click();
        await page.waitForTimeout(700);
        expect(await hasHorizontalOverflow(page)).toBe(false);
        await shot(language + '-crop');
        await id('trim-crop-done').click();
      }
      expect(media.errors).toEqual([]);
    } catch (e) {
      console.log(run, (await page.locator('body').innerText()).slice(-900), media.errors, media.mainLog.slice(-6));
      await page.screenshot({ path: path.join(run, 'failure.png') });
      throw e;
    } finally { await media.close(); }
  }, 150000);
});
