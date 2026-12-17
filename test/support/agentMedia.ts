import { spawnSync } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron, type Page } from '@playwright/test';
import { mediaToolsDirectory } from '../../electron/main/media-converter/engine/media-tools';
import { realFfmpegAvailable } from '../media-converter/helpers/real-runtime';

/** Shared by the two UI tests of agents and the media converter: this Mac's real engine, made clips, a quiet app. */
const environment = { mode: 'development', appRoot: process.cwd() } as const;
/** They encode for real, so they run where the Mac engine has been built; Windows is checked by hand. */
export const agentMediaAvailable = process.platform === 'darwin' && await realFfmpegAvailable(environment);
export const ARTIFACTS = path.resolve('test-results/agent-media');

function tool(name: 'ffmpeg' | 'ffprobe', args: string[]): string {
  const result = spawnSync(path.join(mediaToolsDirectory(environment), name), args);
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}
export async function makeClip(file: string, seconds = 2) {
  await mkdir(path.dirname(file), { recursive: true });
  tool('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=25:d=${seconds}`, '-f', 'lavfi', '-i', `sine=d=${seconds}`,
    '-c:v', 'h264_videotoolbox', '-b:v', '6M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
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
    cwd: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, VITE_DEV_SERVER_URL: '', NODE_ENV: 'test' } as Record<string, string> });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const resize = async (width: number, height: number) => { await (await app.browserWindow(page)).evaluate((window, size) => { window.setMinimumSize(300, 300); window.setSize(size[0], size[1]); window.webContents.setBackgroundThrottling(false); window.show(); }, [width, height]); };
  await resize(1280, 860);
  // Replaced files never reach the user's own Trash: the call is recorded and the file, which is in a temporary folder, removed.
  await app.evaluate(({ shell, BrowserWindow }) => {
    const trashed: string[] = [];
    (globalThis as unknown as { trashed: string[] }).trashed = trashed;
    shell.trashItem = async target => { trashed.push(target); await (process.getBuiltinModule('node:fs/promises') as typeof import('node:fs/promises')).rm(target); };
    BrowserWindow.getAllWindows()[0].flashFrame = () => {};
  });
  const look = async (lang: string, theme: 'light' | 'dark') => {
    await page.evaluate(({ lang, theme }) => { localStorage.setItem('lang', lang); localStorage.setItem('fusionkit-theme', JSON.stringify({ state: { theme }, version: 0 })); }, { lang, theme });
    await page.reload();
    await ready(page);
  };
  return { app, page, errors, resize, look, trashed: () => app.evaluate(() => (globalThis as unknown as { trashed: string[] }).trashed) };
}
export const ready = (page: Page) => page.waitForFunction(() => !document.querySelector('.app-loading-wrap') && !document.querySelector('#app-loading-style'));
export async function shot(page: Page, name: string) { await page.waitForTimeout(450); await page.screenshot({ path: path.join(ARTIFACTS, `${name}.png`) }); }
