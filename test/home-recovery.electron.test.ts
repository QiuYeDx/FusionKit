import { desktopEnvironment } from './support/desktopEnvironment';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { _electron as electron, expect as uiExpect, type ElectronApplication } from '@playwright/test';
import { createTestRun } from './support/testRun';

describe.runIf(process.env.FUSIONKIT_HOME_COMPOSER_E2E === '1')('home page when something is missing', () => {
  it('opens a small window at the top, says why nothing was sent, and sends a failed request again', async () => {
    const artifacts = path.resolve('test-results/home-recovery'); await mkdir(artifacts, { recursive: true });
    const root = await createTestRun(artifacts);
    let app: ElectronApplication | undefined;
    let failing = true; const sent: string[] = [];
    const server = createServer(async (request, response) => {
      let body = ''; for await (const part of request) body += part.toString();
      const { instructions = '', input } = JSON.parse(body);
      const title = instructions.startsWith('You name conversations.');
      if (!title) sent.push(JSON.stringify(input));
      if (failing) { response.statusCode = 401; response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ error: { message: 'Incorrect API key', code: 'invalid_api_key' } })); return; }
      const events = [{ type: 'response.output_text.delta', delta: title ? '整理字幕' : '好的，格式选 `SRT`。' }, { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 40, output_tokens: 12, total_tokens: 52 } } }];
      response.setHeader('Content-Type', 'text/event-stream');
      response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    });
    const errors: string[] = [];
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      app = await electron.launch({ args: ['.', `--user-data-dir=${path.join(root, 'profile')}`], cwd: process.cwd(), env: desktopEnvironment() });
      const page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
      const win = await app.browserWindow(page);
      await win.evaluate(window => { window.setSize(786, 600); window.webContents.setBackgroundThrottling(false); });
      const open = async () => {
        await page.reload(); await page.getByTestId('home-agent').waitFor();
        await page.waitForFunction(() => !document.querySelector('.app-loading-wrap') && !document.querySelector('#app-loading-style'));
        await page.waitForTimeout(600);
      };
      await page.evaluate(() => { localStorage.setItem('lang', 'zh'); localStorage.setItem('fusionkit-theme', JSON.stringify({ state: { theme: 'light' }, version: 0 })); location.hash = '/'; });
      await open();

      // The page is higher than this window; its title stays in view, below the title bar.
      const title = page.getByRole('heading', { level: 1, name: 'FusionKit Agent' });
      expect((await title.boundingBox())!.y).toBeGreaterThan(60);

      // Without a model, Enter keeps the text and draws the eye to the notice.
      const input = page.getByTestId('agent-input'), notice = page.getByTestId('agent-config-notice');
      await input.fill('翻译这个文件');
      const animated = notice.evaluate(element => new Promise<boolean>(resolve => { const end = Date.now() + 1500; const look = () => { const moved = getComputedStyle(element).transform !== 'none' || element.getAnimations().length > 0; if (moved || Date.now() > end) resolve(moved); else requestAnimationFrame(look); }; look(); }));
      await input.press('Enter');
      expect(await animated).toBe(true);
      await uiExpect(input).toHaveValue('翻译这个文件');
      await uiExpect(notice).toBeInViewport();
      expect(sent).toEqual([]);

      // A failed request can be sent again in its place, once the cause is dealt with.
      await page.evaluate(port => {
        const profile = { id: 'agent', name: 'Controlled agent', provider: 'Other', apiKey: 'synthetic-agent-key', baseUrl: `http://127.0.0.1:${port}/v1`, modelKey: 'agent-model', apiFormat: 'responses', outputTokenParameter: 'max_tokens', tokenPricing: { inputTokensPerMillion: 0, outputTokensPerMillion: 0 } };
        localStorage.setItem('fusionkit-model', JSON.stringify({ version: 5, state: { profiles: [profile], assignment: { agent: 'agent', taskExecution: 'agent' }, audioProfiles: [], audioAssignment: {} } }));
      }, port);
      await open();
      await input.fill('怎么导出字幕'); await input.press('Enter');
      const retry = page.locator('[data-action=retry]');
      await uiExpect(retry).toBeVisible();
      const sentBeforeEdit = sent.length;
      await input.fill('请保留我的下一条草稿');
      const restore = page.getByTestId('agent-restore-question');
      await restore.click();
      await restore.click();
      await uiExpect(input).toHaveValue('怎么导出字幕\n请保留我的下一条草稿');
      await uiExpect(input).toBeFocused();
      expect(sent.length).toBe(sentBeforeEdit);
      await input.fill('请保留我的下一条草稿');
      await page.screenshot({ path: path.join(artifacts, '01-failed.png') });
      failing = false; const before = sent.length;
      await retry.click();
      await uiExpect(page.locator('[data-message-role=assistant]')).toContainText('好的');
      await uiExpect(page.locator('[data-message-role=user]')).toHaveCount(1);
      await uiExpect(retry).toHaveCount(0);
      await uiExpect(restore).toHaveCount(0);
      await uiExpect(input).toHaveValue('请保留我的下一条草稿');
      expect(sent.length).toBe(before + 1);
      expect(sent.at(-1)!.split('怎么导出字幕').length - 1).toBe(1);

      // Inline code reads like the text around it.
      const [code, text] = await page.locator('[data-message-role=assistant] .inline-code').evaluate(element => [getComputedStyle(element).color, getComputedStyle(element.parentElement!).color]);
      expect(code).toBe(text);
      await page.screenshot({ path: path.join(artifacts, '02-answered.png') });
      expect(errors).toEqual([]);
    } finally { await app?.close().catch(() => undefined); server.closeAllConnections(); server.close(); }
  }, 120_000);
});
