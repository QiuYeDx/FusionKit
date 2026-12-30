import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { expect as uiExpect, type ElectronApplication, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ARTIFACTS, agentMediaAvailable, codecsOf, defaultCompression, freePort, launchApp, makeClip, shot } from './support/agentMedia';

/**
 * An external agent over MCP and the platform's real engine (V-AGENT-02-2): inspect, compress, poll and get
 * the output path; the dialog, its session allowance, a refusal, an overwrite per trust level, a cancel,
 * and the user's own items left alone.
 */
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 }) as { isError?: boolean; content: { text: string }[] };
  const value = JSON.parse(result.content[0].text);
  return { error: result.isError ? value.error as string : null, value };
}
const dialog = (page: Page) => page.getByRole('dialog');
const allow = (page: Page) => page.getByTestId('external-agent-confirm-allow');

describe.runIf(agentMediaAvailable)('external agents convert media', () => {
  it('checks, confirms, converts, reports and cancels', async () => {
    await mkdir(ARTIFACTS, { recursive: true });
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fusionkit-external-media-')));
    const media = path.join(root, '素材');
    const clip = path.join(media, '旅行 片段.mp4');
    await makeClip(clip);
    const original = await readFile(clip);
    let app: ElectronApplication | undefined, agent: Client | undefined;
    try {
      const opened = await launchApp(path.join(root, 'profile'));
      ({ app } = opened);
      const { page, errors, look, resize, trashed } = opened;
      await look('zh', 'light');
      const port = await freePort();
      const set = (update: Record<string, unknown>) => page.evaluate(update => {
        if (!window.externalAgent) throw new Error('External agent preload unavailable');
        return window.externalAgent.updateSettings(update as never);
      }, update);
      const enabled = await set({ enabled: true, port }) as { value: { token: string } };
      agent = new Client({ name: 'claude-code', version: '1.0.0' });
      await agent.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${enabled.value.token}` } } }));
      const client = agent;
      const ended = async (taskId: string) => {
        for (let round = 0; round < 300; round++) {
          const [task] = (await call(client, 'get_media_tasks', { taskIds: [taskId] })).value.items;
          if (!['queued', 'running', 'checking'].includes(task.status)) return task;
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        throw new Error('The conversion did not end.');
      };

      const { tools } = await client.listTools();
      expect(tools.find(item => item.name === 'start_media_conversion')).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: true } });
      expect((await call(client, 'get_fusionkit_status')).value.mediaConverter).toEqual({ supported: true, running: 0, queued: 0 });
      const inspected = await call(client, 'inspect_media_files', { paths: [media] });
      expect(inspected.value.files).toMatchObject([{ path: clip, kind: 'video', video: { codec: 'h264', width: 640, height: 360 }, audio: [{ codec: 'aac' }] }]);

      // Compress: the dialog says what was checked, refusing leaves nothing behind.
      const compress = { task: 'compress', paths: [clip], quality: 'size', maxShortSide: 720 };
      const declined = call(client, 'start_media_conversion', compress);
      await uiExpect(dialog(page)).toContainText('claude-code 请求转换音视频', { timeout: 60_000 });
      const { codec, label } = await defaultCompression(page);
      await uiExpect(dialog(page)).toContainText(`压缩 1 个视频：体积优先，${label}，最高 720p。输出保存在各自原文件旁。`);
      await uiExpect(page.getByTestId('external-agent-confirm-items')).toContainText(clip);
      await shot(page, 'external-01-compress-zh-light-1280');
      await page.locator('#external-agent-confirm-decline').click();
      expect((await declined).error).toBe('declined_by_user');
      expect(await readdir(media)).toEqual(['旅行 片段.mp4']);

      const started = call(client, 'start_media_conversion', compress);
      await uiExpect(allow(page)).toBeVisible();
      await page.getByRole('checkbox').click();
      await allow(page).click();
      const { value } = await started;
      expect(value).toMatchObject({ tasks: [{ path: clip }], settings: { task: 'compress', quality: 'size', codec } });
      const compressed = await ended(value.tasks[0].taskId);
      const output = path.join(media, '旅行 片段-compressed.mp4');
      expect(compressed).toMatchObject({ status: 'succeeded', startedBy: 'agent', path: clip, outputs: [{ path: output }] });
      expect(compressed.outputBytes).toBeLessThan(compressed.sourceBytes);
      expect(codecsOf(output)).toEqual([codec, 'aac']);

      // Allowed for this connection: convert and extract run without asking.
      const mkv = { task: 'convert', format: 'mkv', paths: [clip] };
      const converted = await call(client, 'start_media_conversion', mkv);
      expect(await ended(converted.value.tasks[0].taskId)).toMatchObject({ status: 'succeeded', outputs: [{ path: path.join(media, '旅行 片段.mkv') }] });
      const extracted = await call(client, 'start_media_conversion', { task: 'extract_audio', format: 'flac', paths: [clip], outputDirectory: root });
      // Lossy to lossless was accepted by the allowance and is still told.
      expect(extracted.value).toMatchObject({ losses: [{ path: clip, losses: ['lossy_to_lossless'] }], outputDirectory: root });
      expect(await ended(extracted.value.tasks[0].taskId)).toMatchObject({ status: 'succeeded' });
      expect(codecsOf(path.join(root, '旅行 片段.flac'))).toEqual(['flac']);
      await uiExpect(dialog(page)).toHaveCount(0);

      // Overwriting asks again whatever was allowed, and lists the file.
      const mkvFile = path.join(media, '旅行 片段.mkv');
      await writeFile(mkvFile, 'old');
      await look('en', 'dark'); await resize(900, 640);
      const overwriting = call(client, 'start_media_conversion', { ...mkv, conflict: 'overwrite' });
      await uiExpect(page.getByTestId('external-agent-confirm-replaces')).toContainText(/1 existing file will be replaced; the old one goes to the (Trash|Recycle Bin) first:\s*旅行 片段\.mkv/);
      await page.getByTestId('agent-replacement-details').locator('summary').click();
      await uiExpect(page.getByTestId('agent-replacement-paths').locator('li')).toHaveText([mkvFile]);
      await uiExpect(page.getByRole('checkbox')).toHaveCount(0);
      await shot(page, 'external-02-overwrite-en-dark-900');
      await allow(page).click();
      expect(await ended((await overwriting).value.tasks[0].taskId)).toMatchObject({ outputs: [{ path: mkvFile, replacedExisting: true }] });
      expect(await trashed()).toEqual([mkvFile]);

      // Another editor saves under the name shown by a pending overwrite. That new file is not approved.
      const changed = call(client, 'start_media_conversion', { ...mkv, conflict: 'overwrite' });
      await uiExpect(page.getByTestId('external-agent-confirm-replaces')).toBeVisible();
      await writeFile(mkvFile, 'saved while reviewing');
      await allow(page).click();
      const protectedOutput = await ended((await changed).value.tasks[0].taskId);
      expect(protectedOutput).toMatchObject({ status: 'succeeded', outputs: [{ path: path.join(media, '旅行 片段 (1).mkv') }] });
      expect(protectedOutput.outputs[0].replacedExisting).toBeUndefined();
      expect(await readFile(mkvFile, 'utf8')).toBe('saved while reviewing');
      expect(await trashed()).toEqual([mkvFile]);

      // Losses are listed before the start.
      const lossy = call(client, 'start_media_conversion', { task: 'extract_audio', format: 'wav', paths: [clip], conflict: 'overwrite' });
      await uiExpect(page.getByTestId('external-agent-confirm-losses')).toContainText('Lossy audio goes to a lossless format');
      await shot(page, 'external-03-losses-en-dark-900');
      await page.locator('#external-agent-confirm-decline').click();
      expect((await lossy).error).toBe('declined_by_user');

      // Q-05: the full level overwrites without asking, as every other tool does, and says what it replaced.
      await set({ trust: 'full' });
      const full = await call(client, 'start_media_conversion', { ...mkv, conflict: 'overwrite' });
      expect(full.value.replaced).toEqual(['旅行 片段.mkv']);
      expect(await ended(full.value.tasks[0].taskId)).toMatchObject({ status: 'succeeded' });
      expect(await trashed()).toHaveLength(2);

      // Cancelling a long encode leaves no partial file; a finished task cannot be cancelled.
      const long = path.join(root, 'long.mp4');
      await makeClip(long, 60);
      const running = await call(client, 'start_media_conversion', { task: 'compress', codec: 'av1', quality: 'quality', paths: [long] });
      const taskId = running.value.tasks[0].taskId;
      expect((await call(client, 'cancel_media_task', { taskId })).value).toMatchObject({ status: 'cancelling' });
      expect(await ended(taskId)).toMatchObject({ status: 'cancelled' });
      expect((await readdir(root)).filter(name => name.includes('partial') || name.startsWith('long-'))).toEqual([]);
      expect((await call(client, 'cancel_media_task', { taskId })).error).toBe('not_running');

      await set({ trust: 'read_only' });
      expect((await call(client, 'start_media_conversion', compress)).error).toBe('read_only');
      expect((await call(client, 'cancel_media_task', { taskId })).error).toBe('read_only');
      expect((await call(client, 'get_media_tasks')).value.total).toBe(7);

      // The page shows the agent's tasks, and the activity page what was done.
      await look('zh', 'light'); await resize(1280, 860);
      await call(client, 'open_fusionkit_page', { page: 'media_converter' });
      await uiExpect(page.getByText('旅行 片段.mp4').first()).toBeVisible();
      await shot(page, 'external-04-queue-zh-light-1280');
      await page.evaluate(() => { location.hash = '/external-agent'; });
      await uiExpect(page.getByText(`压缩 1 个视频（体积优先，${label}，最高 720p）`).first()).toBeVisible();
      await shot(page, 'external-05-activity-zh-light-1280');
      expect(Buffer.compare(await readFile(clip), original)).toBe(0);
      expect(errors).toEqual([]);
    } catch (error) {
      await app?.windows()[0]?.screenshot({ path: path.join(ARTIFACTS, 'external-failure.png') }).catch(() => undefined);
      throw error;
    } finally {
      await agent?.close().catch(() => undefined);
      await app?.close().catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  }, 300_000);
});
