import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { stat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { expect, it } from 'vitest';
import { expect as uiExpect } from 'playwright/test';
import { defaultCompressSettings, type CompressSettings } from '../../src/media-converter/contract';
import { BUNDLED_FFPROBE, createMediaRun, dropFiles, launchMediaApp, lavfi, makeMedia, setAppearance } from './helpers/media-ui';

const enabled = process.env.FUSIONKIT_MEDIA_ACCEPTANCE === '1' && process.platform === 'win32';
const command = promisify(execFile);

// No test override of the capability table. The requested encoder and the actual encoder both go in the evidence.
it.runIf(enabled)('compares a real sample, a size-limited MP4 and available software and hardware AV1 exports', async () => {
  const run = await createMediaRun();
  const source = await makeMedia(run, 'motion.mp4', [...lavfi.video({ size: '640x360', rate: 30, seconds: 18 }),
    ...lavfi.tone({ seconds: 18 }), '-c:v', 'mpeg4', '-q:v', '2', '-c:a', 'aac', '-b:a', '128k', '-shortest']);
  const media = await launchMediaApp({ run, size: { width: 1280, height: 800 } });
  const { page } = media;
  const evidence: Record<string, unknown> = { sourceBytes: (await stat(source)).size };
  const snapshot = async () => {
    const result = await page.evaluate(() => window.mediaConverter!.getSnapshot());
    if (!result.ok) throw new Error(result.error.code);
    return result.value;
  };
  try {
    await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/converter' });
    await uiExpect(page.getByTestId('media-engine-status')).toHaveAttribute('data-state', 'ready', { timeout: 150_000 });
    await dropFiles(page, '[data-testid=media-converter]', [source]);
    await expect.poll(async () => (await snapshot()).items[0]?.state.status, { timeout: 30_000 }).toBe('idle');
    const { items: [item], resolvedEncoders } = await snapshot();
    evidence.detected = resolvedEncoders;
    await page.getByTestId('media-size-limit').click();
    const limit = page.getByTestId('media-limit-mb');
    await limit.fill('50');
    await uiExpect(page.getByTestId('media-already-fits')).toBeVisible();
    await limit.fill('2');
    await uiExpect(page.getByTestId('media-size-budget')).toContainText('2 MB');
    await uiExpect(page.getByTestId('media-already-fits')).toHaveCount(0);
    await page.getByTestId('media-size-limit').click();
    const balanced: CompressSettings = { ...defaultCompressSettings('h264'), discardIfNotSmaller: false, container: 'mp4' };
    const limited: CompressSettings = { ...balanced, targetBytes: 2_000_000 };
    const requestId = randomUUID();
    try {
      const trial = await page.evaluate(args => window.mediaConverter!.trial(args), { itemId: item.id, requestId, settings: limited, startMs: 5000 });
      if (!trial.ok) throw new Error('Trial failed: ' + trial.error.code);
      evidence.sample = trial.value;
      expect(trial.value.durationMs).toBeGreaterThanOrEqual(9800);
      expect(trial.value.bytes).toBeGreaterThan(0);
    } finally { await page.evaluate(key => window.mediaConverter!.stopTrial({ requestId: key }), requestId); }
    expect((await snapshot()).items[0].state.status).toBe('idle');
    const av1: CompressSettings = { ...defaultCompressSettings('av1'), tier: 'size', discardIfNotSmaller: false, container: 'mp4' };
    const plans: [string, CompressSettings][] = [['bounded', limited], ['balanced', balanced], ['softwareAv1', av1]];
    if (resolvedEncoders.av1.gpuOn?.hardware) plans.push(['hardwareAv1', { ...av1, useGpuForAv1: true }]);
    const names = new Set<string>();
    for (const [name, settings] of plans) {
      if (names.size) {
        const retry = await page.evaluate(id => window.mediaConverter!.retry({ itemIds: [id], again: true }), item.id);
        expect(retry).toMatchObject({ ok: true, value: { affected: 1 } });
        await expect.poll(async () => (await snapshot()).items[0].state.status, { timeout: 30_000 }).toBe('idle');
      }
      const start = Date.now();
      const accepted = await page.evaluate(({ id, settings }) => window.mediaConverter!.start({
        itemIds: [id], settings, output: { mode: 'source', conflict: 'number' },
        confirmed: { lossyToLossless: [], replaceExisting: false },
      }), { id: item.id, settings });
      expect(accepted).toMatchObject({ ok: true, value: { started: [item.id] } });
      await expect.poll(async () => ['succeeded', 'skipped', 'failed', 'cancelled'].includes((await snapshot()).items[0].state.status),
        { interval: 150, timeout: 180_000 }).toBe(true);
      const checked = (await snapshot()).items[0], elapsedMs = Date.now() - start;
      evidence[name] = { state: checked.state, elapsedMs, encoders: checked.job?.plan.encoders, bytes: checked.result?.outputBytes, warnings: checked.result?.warnings };
      expect(checked.state).toMatchObject({ status: 'succeeded' });
      const output = checked.result!.outputs[0];
      expect(names.has(output.fileName)).toBe(false);
      names.add(output.fileName);
      const file = path.join(path.dirname(source), output.fileName);
      expect((await stat(file)).size).toBe(output.sizeBytes);
      if (settings.targetBytes) expect(output.sizeBytes).toBeLessThanOrEqual(settings.targetBytes);
      const { stdout } = await command(BUNDLED_FFPROBE, ['-v', 'error', '-count_packets', '-show_streams', '-of', 'json', file],
        { windowsHide: true, timeout: 30_000, encoding: 'utf8' });
      const { streams } = JSON.parse(stdout) as { streams: Array<{ codec_type: string; codec_name: string; nb_read_packets: string; duration: string }> };
      const video = streams.find(stream => stream.codec_type === 'video')!;
      const audio = streams.find(stream => stream.codec_type === 'audio')!;
      expect(video.codec_name).toBe(settings.codec);
      expect(Number(video.nb_read_packets)).toBe(540);
      expect(Math.abs(Number(video.duration) - 18)).toBeLessThan(0.05);
      expect(Math.abs(Number(audio.duration) - 18)).toBeLessThan(0.15);
      if (settings.codec === 'av1') {
        const chosen = resolvedEncoders.av1[settings.useGpuForAv1 ? 'gpuOn' : 'gpuOff'];
        expect(checked.job?.plan.encoders.map(item => item.encoder)).toContain(chosen?.encoder);
        expect(chosen?.hardware).toBe(settings.useGpuForAv1);
      }
      if (name === 'balanced') {
        await page.getByTestId('media-row-compare').click();
        const stage = page.getByTestId('media-compare-stage');
        await uiExpect(stage).toHaveAttribute('data-at', /\d+/, { timeout: 20_000 });
        // Check the decoded pictures, including colour range and temporal alignment, on the moving test pattern.
        const difference = await stage.evaluate(async node => {
          const [a, b] = await Promise.all(Array.from(node.querySelectorAll('img'), async image => {
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = 64; canvas.height = 36;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0, 64, 36);
            return { width: image.naturalWidth, pixels: context.getImageData(0, 0, 64, 36).data };
          }));
          return { widths: [a.width, b.width], mean: a.pixels.reduce((n, v, i) => n + Math.abs(v - b.pixels[i]), 0) / a.pixels.length };
        });
        evidence.comparison = { ...difference, at: await stage.getAttribute('data-at') };
        if (difference.mean >= 4) {
          const images = await stage.locator('img').evaluateAll(elements => elements.map(element => {
            const image = element as HTMLImageElement;
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
            canvas.getContext('2d')!.drawImage(image, 0, 0);
            return { url: image.currentSrc, bytes: canvas.toDataURL().split(',')[1] };
          }));
          evidence.urls = images.map(image => image.url);
          for (const [index, image] of images.entries())
            await writeFile(path.join(run, 'frame-' + index + '.png'), Buffer.from(image.bytes, 'base64'));
        }
        expect(difference.widths).toEqual([640, 640]);
        expect(difference.mean).toBeLessThan(4);
        const box = (await stage.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2, { steps: 6 });
        await page.mouse.up();
        await uiExpect(page.getByTestId('media-compare-line')).toHaveAttribute('aria-valuenow', '25');
        const before = await stage.getAttribute('data-at');
        await page.getByTestId('media-compare-time').press('End');
        await uiExpect(stage).not.toHaveAttribute('data-at', before!, { timeout: 20_000 });
        await page.getByTestId('media-compare-zoom-4').click();
        await uiExpect(stage.locator('img').first()).toHaveCSS('transform', /matrix\(4,/);
        await page.screenshot({ path: path.join(run, 'balanced-comparison.png'), scale: 'css' });
        await page.keyboard.press('Escape');
        await uiExpect(page.getByTestId('media-compare')).toHaveCount(0);
      }
    }
    for (const name of names) expect((await stat(path.join(path.dirname(source), name))).size).toBeGreaterThan(0);
    expect(media.errors).toEqual([]);
  } finally {
    try { await writeFile(path.join(run, 'compression-acceptance.json'), JSON.stringify(evidence, null, 2)); }
    finally { await media.close(); }
  }
}, 720_000);
