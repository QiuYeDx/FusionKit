import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { parseWavHeader, WAV_HEADER_BYTES } from '../../electron/main/audio-recorder/wav';
import { launchMediaApp, setAppearance, stubDialogs } from '../media-converter/helpers/media-ui';
import { createTestRun } from '../support/testRun';

const enabled = process.env.FUSIONKIT_RECORDER_VOLUME_E2E === '1' &&
  process.env.FUSIONKIT_TEST_RECORDER_SOURCE === 'synthetic';
const route = '/tools/media/recorder';
const framesPerSecond = 48_000;
const bytesPerSecond = 4 * framesPerSecond;

/** Read only a second on the relevant side of the boundary, even for a large recording. */
async function edge(file: string, tail: boolean) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const header = Buffer.alloc(WAV_HEADER_BYTES);
    const data = Buffer.alloc(bytesPerSecond);
    await handle.read(header, 0, header.length, 0);
    expect(parseWavHeader(header)).toMatchObject({ channels: 2, sampleRate: framesPerSecond, dataBytesInHeader: size - WAV_HEADER_BYTES });
    expect((await handle.read(data, 0, data.length, tail ? size - data.length : WAV_HEADER_BYTES)).bytesRead).toBe(data.length);
    return { size, data };
  } finally { await handle.close(); }
}

function frequency(data: Buffer) {
  let count = 0;
  for (let i = 4; i < data.length; i += 4) if (data.readInt16LE(i) > 0 && data.readInt16LE(i - 4) <= 0) count++;
  return count;
}

// This is deliberately separate from the fast suite. It uses the production 15-minute limit and no fake timers.
it.runIf(enabled)('records through a real-time 15-minute boundary, keeps both originals and restores both volumes after restart', async () => {
  const run = await createTestRun(path.resolve('test-results/dual'), 'long-volumes-');
  const out = path.join(run, 'out');
  await mkdir(out);
  const options = { run, fakeAudioInput: true, size: { width: 1120, height: 856 } };
  let media = await launchMediaApp(options);
  const { page, app } = media;
  const id = (name: string) => page.getByTestId(name);
  const snapshot = async () => {
    const result = await media.page.evaluate(() => window.audioRecorder!.getSnapshot());
    if (!result.ok) throw new Error('Recorder status unavailable');
    return result.value;
  };
  try {
    expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch('use-fake-device-for-media-stream'))).toBe(true);
    await setAppearance(page, { route, language: 'zh', theme: 'light' });
    await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
    await stubDialogs(app, { directory: out });
    await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
    await expect.poll(async () => (await snapshot()).outputDirectory.displayName).toBe('out');
    await id('recorder-format-wav').click();
    await id('recorder-source-dual').click();
    await id('recorder-device').click();
    await page.getByRole('option', { name: 'USB Microphone' }).click();
    expect(await id('dual-keep').isChecked()).toBe(true);
    await id('recorder-parts').click();
    await page.getByRole('option', { name: '15 分钟', exact: true }).click();
    const started = Date.now();
    await id('recorder-start').click();
    await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
    expect((await snapshot()).partNumber).toBe(1);
    await page.waitForTimeout(2100);
    await id('recorder-mark').click();
    await id('recorder-pause').click();
    await page.waitForSelector('[data-testid=recorder-panel][data-phase=paused]');
    await page.waitForTimeout(1100);
    await id('recorder-pause').click();
    await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
    await page.screenshot({ path: path.join(run, 'volume-1.png'), scale: 'css' });

    let previousMinute = -1;
    for (;;) {
      const state = await snapshot();
      expect(state.phase).toBe('recording');
      if (state.partNumber === 2) break;
      expect(state.partNumber).toBe(1);
      const elapsed = (Date.now() - started) / 1000;
      if (Math.floor(elapsed / 60) !== previousMinute) {
        previousMinute = Math.floor(elapsed / 60);
        const clock = await id('recorder-clock').innerText();
        await writeFile(path.join(run, 'progress.json'), JSON.stringify({ elapsed, clock, volume: state.partNumber }));
      }
      expect(elapsed).toBeLessThan(980);
      await page.waitForTimeout(elapsed > 895 ? 250 : 5000);
    }
    const rolledAfter = Date.now() - started;
    await page.waitForTimeout(2100);
    await id('recorder-mark').click();
    await page.waitForTimeout(1900);
    await page.screenshot({ path: path.join(run, 'volume-2.png'), scale: 'css' });
    await id('recorder-stop').click();
    await expect.poll(async () => (await snapshot()).recordings.filter(r => r.status === 'done').length,
      { interval: 500, timeout: 90_000 }).toBe(2);
    const parts = [...(await snapshot()).recordings].sort((a, b) => a.fileName.localeCompare(b.fileName));
    expect(parts[0].durationMs).toBe(900_000);
    expect(parts[1].durationMs).toBeGreaterThan(3000);
    expect(parts[1].durationMs).toBeLessThan(30_000);
    expect(parts[0].id).not.toBe(parts[1].id);
    const evidence = [];
    for (const [index, part] of parts.entries()) {
      expect(part.marks).toHaveLength(1);
      expect(part.marks![0]).toBeGreaterThan(1000);
      expect(part.marks![0]).toBeLessThan(Math.min(20_000, part.durationMs));
      const file = path.join(out, part.fileName);
      const dir = file + '.tracks';
      const [mix, system, input] = await Promise.all([file, path.join(dir, 'system.wav'), path.join(dir, 'input.wav')].map(f => edge(f, !index)));
      expect(system.size).toBe(mix.size);
      expect(input.size).toBe(mix.size);
      expect(Math.round((mix.size - WAV_HEADER_BYTES) * 1000 / bytesPerSecond)).toBe(part.durationMs);
      const systemHz = frequency(system.data), inputHz = frequency(input.data);
      expect(Math.abs(systemHz - 440)).toBeLessThanOrEqual(4);
      expect(Math.abs(inputHz - 1000)).toBeLessThanOrEqual(4);
      let error = 0;
      for (let i = 0; i < mix.data.length; i += 2) {
        error = Math.max(error, Math.abs(mix.data.readInt16LE(i) - (system.data.readInt16LE(i) + input.data.readInt16LE(i)) / 2));
      }
      expect(error).toBeLessThanOrEqual(1);
      const metadata = JSON.parse(await readFile(path.join(dir, 'tracks.json'), 'utf8'));
      expect(metadata.pauses ?? []).toHaveLength(index === 0 ? 1 : 0);
      evidence.push({ durationMs: part.durationMs, marks: part.marks, gaps: part.gaps, bytes: mix.size, systemHz, inputHz, error });
    }
    await writeFile(path.join(run, 'evidence.json'), JSON.stringify({ rolledAfter, evidence }, null, 2));
    expect(media.errors).toEqual([]);
    await media.close();
    media = await launchMediaApp(options);
    await setAppearance(media.page, { route, language: 'zh', theme: 'dark' });
    await media.page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
    const restored = [...(await snapshot()).recordings].sort((a, b) => a.fileName.localeCompare(b.fileName));
    expect(restored.map(r => [r.id, r.status, r.durationMs, r.marks, r.tracks])).toEqual(
      parts.map(r => [r.id, 'done', r.durationMs, r.marks, r.tracks]));
    expect(media.errors).toEqual([]);
  } finally { await media.close(); }
}, 1_140_000);
