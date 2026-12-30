import { spawnSync } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron, type Page } from '@playwright/test';
import { BUNDLED_FFMPEG, BUNDLED_FFPROBE } from '../media-converter/helpers/bundled-paths';
import { FIXTURE_H264, realFfmpegAvailable } from '../media-converter/helpers/real-runtime';
import { desktopEnvironment } from './desktopEnvironment';

/** Real engine and synthetic clips in an isolated profile. Windows requires an explicit acceptance run. */
const environment = { mode: 'development', appRoot: process.cwd() } as const;
const enabled = process.env.FUSIONKIT_SKIP_E2E !== '1' && process.env.CODEX_SANDBOX !== 'seatbelt'
  && (process.platform === 'darwin' || (process.platform === 'win32' && process.env.FUSIONKIT_MEDIA_ACCEPTANCE === '1'));
export const agentMediaAvailable = enabled && await realFfmpegAvailable(environment);
export const ARTIFACTS = path.resolve('test-results/agent-media');

function tool(name: 'ffmpeg' | 'ffprobe', args: string[]): string {
  const result = spawnSync(name === 'ffmpeg' ? BUNDLED_FFMPEG : BUNDLED_FFPROBE, args, { windowsHide: true, timeout: 60_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}
export async function makeClip(file: string, seconds = 2) {
  await mkdir(path.dirname(file), { recursive: true });
  tool('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=25:d=${seconds}`, '-f', 'lavfi', '-i', `sine=d=${seconds}`,
    '-c:v', FIXTURE_H264, '-b:v', '6M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
}

/** Resolve the expected default only after the first plan has finished detecting this machine's encoders. */
export async function defaultCompression(page: Page) {
  const hardware = await page.evaluate(async () => {
    const snapshot = await window.mediaConverter!.getSnapshot();
    if (!snapshot.ok) throw new Error('Media converter snapshot unavailable');
    return !!snapshot.value.resolvedEncoders.hevc.gpuOn?.hardware;
  });
  return process.platform === 'darwin' || hardware ? { codec: 'hevc', label: 'HEVC' } : { codec: 'h264', label: 'H.264' };
}
export const codecsOf = (file: string) => (JSON.parse(tool('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file])) as { streams: { codec_name: string }[] }).streams.map(stream => stream.codec_name);

export async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

export async function launchApp(profile: string) {
  const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
    cwd: process.cwd(), env: desktopEnvironment({ FUSIONKIT_TEST_WINDOW: 'quiet' }) });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const resize = async (width: number, height: number) => { await (await app.browserWindow(page)).evaluate((window, size) => { window.setMinimumSize(300, 300); window.setSize(size[0], size[1]); window.webContents.setBackgroundThrottling(false); window.show(); }, [width, height]); };
  await resize(1280, 860);
  // Only the fixture's own files can be moved. Keep earlier versions in this same isolated run.
  await app.evaluate(({ shell, BrowserWindow }, root) => {
    const trashed: string[] = [];
    (globalThis as unknown as { trashed: string[] }).trashed = trashed;
    shell.trashItem = async target => {
      const fs = process.getBuiltinModule('node:fs/promises') as typeof import('node:fs/promises');
      const paths = process.getBuiltinModule('node:path') as typeof import('node:path');
      const relative = paths.relative(await fs.realpath(root), await fs.realpath(target));
      if (!relative || relative.startsWith('..') || paths.isAbsolute(relative) || !(await fs.lstat(target)).isFile()) {
        throw new Error('Unexpected replacement outside the test files');
      }
      const previous = paths.join(root, 'previous-outputs');
      await fs.mkdir(previous, { recursive: true });
      await fs.rename(target, paths.join(previous, String(trashed.length)));
      trashed.push(target);
    };
    BrowserWindow.getAllWindows()[0].flashFrame = () => {};
  }, path.dirname(profile));
  const look = async (lang: string, theme: 'light' | 'dark') => {
    await page.evaluate(({ lang, theme }) => { localStorage.setItem('lang', lang); localStorage.setItem('fusionkit-theme', JSON.stringify({ state: { theme }, version: 0 })); }, { lang, theme });
    await page.reload();
    await ready(page);
  };
  return { app, page, errors, resize, look, trashed: () => app.evaluate(() => (globalThis as unknown as { trashed: string[] }).trashed) };
}
export const ready = (page: Page) => page.waitForFunction(() => !document.querySelector('.app-loading-wrap') && !document.querySelector('#app-loading-style'));
export async function shot(page: Page, name: string) { await page.waitForTimeout(450); await page.screenshot({ path: path.join(ARTIFACTS, `${name}.png`) }); }
