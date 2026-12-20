import { once } from 'node:events';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { launchMediaApp, openRoute, setAppearance, settle, stubDialogs, waitForApp } from '../media-converter/helpers/media-ui';
import { createTestRun } from '../support/testRun';
import { parseWavHeader, wavHeader, WAV_HEADER_BYTES } from '../../electron/main/audio-recorder/wav';
import { SessionStore } from '../../electron/main/audio-recorder/store';

// Explicit opt-in. Only terminate the Electron child launched here, after verifying the profile and PID.
const enabled = process.platform === 'win32' && process.env.FUSIONKIT_RECORDER_RECOVERY_E2E === '1';
const route = '/tools/media/recorder';
describe.runIf(enabled)('recorder process recovery', () => {
  it('keeps a failed recovery ahead of a full history and lets the user retry in place', async () => {
    process.env.FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic';
    const run = await createTestRun(path.resolve('test-results/audio-recorder'), 'history-');
    const output = path.join(run, 'out');
    await mkdir(output);
    const store = new SessionStore(path.join(run, 'profile', 'audio-recorder', 'sessions'));
    const id = 'damaged';
    const format = { sampleRate: 48000, channels: 2 };
    const bytes = Buffer.concat([wavHeader(format, 192000), Buffer.alloc(192000, 1)]);
    await store.ensure(id);
    const damaged = Buffer.from(bytes);
    damaged.fill(0, 0, 4);
    await writeFile(store.audioPath(id), damaged);
    for (let n = 0; n <= 30; n++) {
      const key = n === 0 ? id : 'done-' + n;
      await store.ensure(key);
      await store.write({
        version: 1, id: key, createdAt: Date.now() + n, state: n ? 'published' : 'recording',
        format: 'wav', bitrateKbps: 192, ...format, durationMs: 1000, baseName: key,
        outputDirectory: output, publishedPath: n ? path.join(output, key + '.wav') : null,
        sizeBytes: null, failure: null, warning: null,
      });
    }
    const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
    try {
      const { page, app } = media;
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { directory: output });
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      const items = page.getByTestId('recorder-item');
      await expect.poll(() => items.count()).toBe(31);
      const first = items.first();
      expect(await first.getAttribute('data-status')).toBe('failed');
      expect(await first.getByTestId('recorder-item-note').innerText()).toContain('暂存文件已保留');
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.waitForFunction(() => (document.querySelector('[data-slot=tool-config-panel] input') as HTMLInputElement)?.value === 'out');
      await settle(page);
      await first.screenshot({ path: path.join(run, 'failed.png'), scale: 'css' });
      await first.getByTestId('recorder-item-recover').click();
      await page.locator('[data-sonner-toast]', { hasText: '录音未能保存' }).waitFor({ timeout: 8000 });
      expect((await readFile(store.audioPath(id))).equals(damaged)).toBe(true);
      expect(await readdir(output)).toEqual([]);
      // Simulate the file becoming readable again, then retry without restarting the app.
      await writeFile(store.audioPath(id), bytes);
      await first.getByTestId('recorder-item-recover').click();
      await expect.poll(() => readdir(output), { timeout: 10000 }).toEqual(['damaged.wav']);
      expect((await readFile(path.join(output, 'damaged.wav'))).equals(bytes)).toBe(true);
      await expect.poll(() => items.count()).toBe(30);
      expect(await first.getAttribute('data-status')).toBe('done');
      expect(await first.innerText()).toContain('damaged.wav');
      expect(await first.getByTestId('recorder-item-play').isVisible()).toBe(true);
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }, 60000);

  it('keeps writing while navigating and reloading, reconnects a crashed capture host and repairs audio after an abrupt exit', async () => {
    process.env.FUSIONKIT_TEST_RECORDER_SOURCE = 'synthetic';
    const run = await createTestRun(path.resolve('test-results/audio-recorder'), 'recovery-');
    const output = path.join(run, 'out');
    await mkdir(output);
    const profile = path.join(run, 'profile');
    const sessions = path.join(profile, 'audio-recorder', 'sessions');
    const first = await launchMediaApp({ run });
    const child = first.app.process();
    let rawBytes = 0;
    let spool = '';
    try {
      const { app, page } = first;
      const instance = await app.evaluate(({ app }) => ({
        profile: app.getPath('userData'), pid: process.pid, parent: process.ppid, packaged: app.isPackaged,
        source: process.env.FUSIONKIT_TEST_RECORDER_SOURCE,
      }));
      expect(instance).toMatchObject({ profile, packaged: false, source: 'synthetic' });
      // Playwright can return Electron's Node launcher instead of the application on Windows.
      expect([instance.pid, instance.parent]).toContain(child.pid);
      await setAppearance(page, { theme: 'light', language: 'zh', route });
      await stubDialogs(app, { directory: output });
      await page.waitForSelector('[data-testid=audio-recorder][data-load=ready]');
      await page.locator('[data-slot=tool-config-panel] button[aria-label="选择保存文件夹"]').click();
      await page.waitForFunction(() => (document.querySelector('[data-slot=tool-config-panel] input') as HTMLInputElement)?.value === 'out');
      await page.getByTestId('recorder-format-wav').click();
      await page.getByTestId('recorder-start-on-sound').getByRole('switch').click();
      await page.getByTestId('recorder-start').click();
      await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
      const started = Date.now();
      const ids = await readdir(sessions);
      expect(ids).toHaveLength(1);
      spool = path.join(sessions, ids[0], 'audio.wav');
      const frames = async () => (await stat(spool)).size - WAV_HEADER_BYTES;
      const sample = async () => {
        const memory = await app.evaluate(({ app, BrowserWindow }) => {
          const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('audio-recorder-host.html'));
          const metrics = app.getAppMetrics();
          const mb = (pid: number) => Math.round((metrics.find(m => m.pid === pid)?.memory.workingSetSize ?? 0) / 1024);
          return { mainMB: mb(process.pid), hostMB: host ? mb(host.webContents.getOSProcessId()) : 0 };
        });
        return { elapsed: Date.now() - started, pcmMs: Math.round(await frames() / 192), ...memory };
      };
      await expect.poll(frames, { timeout: 15000 }).toBeGreaterThan(192000 * 2);
      const observations = [await sample()];
      await openRoute(page, '/tools');
      await page.getByTestId('titlebar-recorder').waitFor();
      await page.reload();
      await waitForApp(page);
      await page.getByTestId('titlebar-recorder').waitFor();
      await openRoute(page, route);
      await page.waitForSelector('[data-testid=recorder-panel][data-phase=recording]');
      for (let i = 0; i < 3; i++) {
        await page.waitForTimeout(15000);
        observations.push(await sample());
      }
      const before = await frames();
      const hostPid = await app.evaluate(({ BrowserWindow }) => {
        const host = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('audio-recorder-host.html'));
        if (!host || host.isVisible() || host.webContents.getOSProcessId() === process.pid) throw new Error('No isolated capture host');
        const pid = host.webContents.getOSProcessId();
        host.webContents.forcefullyCrashRenderer();
        return pid;
      });
      await expect.poll(frames, { timeout: 15000 }).toBeGreaterThan(before + 192000 * 3);
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
        .find(w => w.webContents.getURL().includes('audio-recorder-host.html'))?.webContents.getOSProcessId())).not.toBe(hostPid);
      await page.waitForTimeout(5200);
      observations.push(await sample());
      const exited = once(child, 'exit');
      await app.evaluate(({ app }, expected) => {
        if (process.pid !== expected.pid || app.getPath('userData') !== expected.profile || app.isPackaged
          || process.env.FUSIONKIT_TEST_RECORDER_SOURCE !== 'synthetic') throw new Error('Unexpected app instance');
        setTimeout(() => process.kill(process.pid, 'SIGKILL'), 100);
      }, instance);
      await exited;
      rawBytes = await frames();
      const data = await readFile(spool);
      const lastHeader = parseWavHeader(data)!.dataBytesInHeader;
      const report = { observations, rawBytes, headerLagMs: (rawBytes - lastHeader) / 192 };
      console.log('before recovery', JSON.stringify(report));
      await writeFile(path.join(run, 'result.json'), JSON.stringify(report, null, 2));
    } finally {
      if (child.exitCode === null && child.signalCode === null) await first.close();
    }
    const second = await launchMediaApp({ run });
    try {
      const { page } = second;
      await openRoute(page, route);
      await page.waitForSelector('[data-testid=recorder-item][data-status=interrupted]');
      const repaired = await readFile(spool);
      expect(parseWavHeader(repaired)?.dataBytesInHeader).toBe(rawBytes);
      await page.getByTestId('recorder-item-recover').click();
      await page.waitForSelector('[data-testid=recorder-item][data-status=done]');
      const files = await readdir(output);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/\.wav$/i);
      const saved = await readFile(path.join(output, files[0]));
      expect(saved.equals(repaired)).toBe(true);
      expect(saved.subarray(-192000).some(byte => byte !== 0)).toBe(true);
      await expect(stat(spool)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(second.errors).toEqual([]);
      console.log('recovered WAV', saved.length, 'bytes; PCM ms', rawBytes / 192);
    } finally { await second.close(); }
  }, 180_000);
});
