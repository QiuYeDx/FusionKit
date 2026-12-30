import { desktopEnvironment } from './support/desktopEnvironment';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { _electron as electron, expect as uiExpect, type ElectronApplication, type Page } from '@playwright/test';

// Subtitle files whose replacement was cut off: shown only while there is one, as a toast and a row in the
// notification center. The two requests are answered here, so it needs no native component.
const ARTIFACTS = path.resolve('test-results/overwrite-recovery');
const LIST = 'local-subtitle:list-overwrite-recoveries';
const RECOVER = 'local-subtitle:internal:recover-overwrite';

type Answer = { status: 'unavailable' | 'blocked' } | { status: 'ready'; items: Record<string, unknown>[] };
const item = (n: number, extra: Record<string, unknown> = {}) => ({
  recoveryId: `${String(n).repeat(8)}-1111-4111-8111-111111111111`, displayCode: `ABCDEF12345${n}`, taskId: `task-${n}`, generation: 1, format: 'SRT', direction: 'finalize', state: 'pending',
  createdAt: new Date(2026, 11, 13, 21, 4 + n).getTime(), requiresDirectorySelection: true, ...extra,
});

describe('interrupted subtitle replacements (Electron)', () => {
  let root: string;
  let app: ElectronApplication;
  let page: Page;
  beforeEach(async () => {
    await mkdir(ARTIFACTS, { recursive: true });
    root = await mkdtemp(path.join(os.tmpdir(), 'fk-overwrite-'));
    app = await electron.launch({ args: ['.', `--user-data-dir=${root}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'], cwd: process.cwd(),
      env: desktopEnvironment({ FUSIONKIT_TEST_WINDOW: 'quiet' }) });
    page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 786));
  });
  afterEach(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });

  const open = async (answer: Answer, look: { theme: string; lang: string }) => {
    await app.evaluate(({ ipcMain }, { LIST, RECOVER, answer }) => {
      const state = globalThis as unknown as { recoveries: Answer; failNext: boolean; asked: number };
      type Answer = { status: string; items?: Record<string, unknown>[] };
      state.recoveries = answer as Answer; state.failNext = true; state.asked = 0;
      ipcMain.removeHandler(LIST); ipcMain.removeHandler(RECOVER);
      ipcMain.handle(LIST, () => { state.asked += 1; return { ok: true, data: state.recoveries }; });
      ipcMain.handle(RECOVER, (_event, request) => {
        if (state.failNext) { state.failNext = false; return { ok: false, error: { code: 'output_write_failed', message: 'Overwrite recovery remains pending.', retryable: true, stage: 'exporting' } }; }
        const id = (JSON.stringify(request).match(/"recoveryId":"([^"]+)"/) ?? [])[1];
        const done = state.recoveries.items!.find(entry => entry.recoveryId === id)!;
        state.recoveries = { ...state.recoveries, items: state.recoveries.items!.filter(entry => entry !== done) };
        return { ok: true, data: { status: 'recovered', outcome: done.direction === 'finalize' ? 'finalized' : 'rolled_back' } };
      });
    }, { LIST, RECOVER, answer });
    await page.evaluate(({ theme, lang }) => { localStorage.setItem('lang', lang); localStorage.setItem('fusionkit-theme', JSON.stringify({ state: { theme }, version: 0 })); location.hash = '/tools'; }, look);
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('.app-loading-wrap') && !document.querySelector('#app-loading-style'));
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { asked: number }).asked)).toBeGreaterThan(0);
    await page.waitForTimeout(900);
  };
  const shot = async (name: string) => { await page.waitForTimeout(450); await page.screenshot({ path: path.join(ARTIFACTS, `${name}.png`) }); };

  it('shows nothing when the component is missing or its state cannot be read', async () => {
    for (const status of ['unavailable', 'blocked'] as const) {
      await open({ status }, { theme: 'dark', lang: 'zh' });
      await uiExpect(page.getByRole('dialog')).toHaveCount(0);
      await uiExpect(page.locator('[data-sonner-toast]')).toHaveCount(0);
      await uiExpect(page.getByTestId('titlebar-notifications-unread')).toHaveCount(0);
      await uiExpect(page.getByText(/恢复/)).toHaveCount(0);
      await shot(`nothing-${status}`);
    }
  }, 90_000);

  it('tells once, stays in the notification center, and goes away when every file is done', async () => {
    await open({ status: 'ready', items: [item(1), item(2, { format: 'LRC', direction: 'rollback', state: 'retry_failed' })] }, { theme: 'dark', lang: 'zh' });
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: '有 2 个字幕文件没有替换完' });
    await uiExpect(toast).toHaveCount(1);
    await uiExpect(page.getByRole('dialog')).toHaveCount(0);
    await uiExpect(page.getByTestId('titlebar-notifications-unread')).toHaveText('2');
    // Toasts follow the theme chosen in the app, whatever the system's is.
    await uiExpect(page.locator('[data-sonner-toaster]')).toHaveAttribute('data-sonner-theme', 'dark');
    await shot('1-toast');

    await page.getByTestId('titlebar-notifications').click();
    const pending = page.getByTestId('notification-pending');
    await uiExpect(pending).toBeVisible();
    await uiExpect(toast).toHaveCount(0);
    await uiExpect(page.getByTestId('notification-empty')).toHaveCount(0);
    await shot('2-center');
    await page.waitForTimeout(500);
    await pending.click();
    const items = page.getByTestId('overwrite-recovery-item');
    await uiExpect(items).toHaveCount(2);
    await uiExpect(toast).toHaveCount(0);
    await shot('3-dialog');

    // The first try fails, and says what to do; the next ones finish both files.
    await items.first().getByRole('button').click();
    await uiExpect(page.getByText('请确认选择的是当时的输出文件夹')).toBeVisible();
    await shot('4-dialog-error');
    await items.first().getByRole('button').click();
    await uiExpect(items).toHaveCount(1);
    // Closing with one left keeps it counted without announcing it again.
    await page.keyboard.press('Escape');
    await uiExpect(page.getByTestId('overwrite-recovery-dialog')).toHaveCount(0);
    await uiExpect(page.locator('[data-sonner-toast]').filter({ hasText: '没有替换完' })).toHaveCount(0);
    await page.getByTestId('titlebar-notifications').click();
    await page.waitForTimeout(600);
    await uiExpect(pending).toContainText('有 1 个字幕文件没有替换完');
    await pending.click();
    await items.first().getByRole('button').click();
    await uiExpect(page.getByTestId('overwrite-recovery-dialog')).toHaveCount(0);
    await uiExpect(page.locator('[data-sonner-toast]').filter({ hasText: '已恢复原来的字幕文件' })).toHaveCount(1);
    await uiExpect(pending).toHaveCount(0);
  }, 90_000);

  it('keeps the last known file visible but disabled until a successful recheck', async () => {
    const snapshot = { status: 'ready' as const, items: [item(1)] };
    await open(snapshot, { theme: 'light', lang: 'zh' });
    await app.evaluate(() => { (globalThis as unknown as { recoveries: Answer }).recoveries = { status: 'blocked' }; });
    await page.getByTestId('titlebar-notifications').click();
    await page.getByTestId('notification-pending').click();
    await uiExpect(page.getByTestId('overwrite-recovery-stale')).toBeVisible();
    const row = page.getByTestId('overwrite-recovery-item').getByRole('button');
    await uiExpect(row).toBeDisabled();
    await app.evaluate((_electron, current) => { (globalThis as unknown as { recoveries: Answer }).recoveries = current; }, snapshot);
    await page.getByTestId('overwrite-recovery-refresh').click();
    await uiExpect(row).toBeEnabled();
    await uiExpect(page.getByTestId('overwrite-recovery-stale')).toHaveCount(0);
  });

  it('opens from the toast, in a narrow window and the longest language', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(786, 700));
    await open({ status: 'ready', items: [item(1), item(2, { direction: 'rollback', state: 'retry_failed', requiresDirectorySelection: false })] }, { theme: 'light', lang: 'ja' });
    await shot('5-toast-ja');
    await page.locator('[data-sonner-toast] button[data-action]').click();
    await uiExpect(page.getByTestId('overwrite-recovery-item')).toHaveCount(2);
    await shot('6-dialog-ja');
  }, 90_000);
});
