import { createServer, type Server } from 'node:http';
import { appendFile, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { expect as uiExpect, type ElectronApplication } from '@playwright/test';
import { ARTIFACTS, agentMediaAvailable, codecsOf, defaultCompression, launchApp, makeClip, ready, shot } from './support/agentMedia';

/**
 * The built-in assistant with a scripted model and the platform's real engine (V-AGENT-03-2): a typed path
 * becomes a card, confirming it converts the file, the status comes back with the output path, and what
 * the user did not type or ask for is refused.
 */
type Body = { instructions: string; tools: { name: string }[]; input: { type?: string; output?: string }[] };
const stream = (events: Record<string, unknown>[]) => [...events, { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 40, output_tokens: 12, total_tokens: 52 } } }]
  .map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
const text = (value: string) => [{ type: 'response.output_text.delta', delta: value }];
let calls = 0;
function call(name: string, args: unknown) {
  const id = `media-${++calls}`;
  const item = { id, type: 'function_call', call_id: id, name, arguments: JSON.stringify(args), status: 'completed' };
  return [{ type: 'response.output_item.added', output_index: 0, item }, { type: 'response.output_item.done', output_index: 0, item }];
}

describe.runIf(agentMediaAvailable)('the assistant converts media', () => {
  it('prepares a card from a typed path, converts once confirmed and refuses the rest', async () => {
    await mkdir(ARTIFACTS, { recursive: true });
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fusionkit-home-media-')));
    const clip = path.join(root, 'clips', '一段名字特别长的旅行素材用来检查卡片在窄窗口里会不会把布局撑破.mp4');
    await makeClip(clip);
    let app: ElectronApplication | undefined, server: Server | undefined;
    const requests: Body[] = [];
    const queue: Record<string, unknown>[][] = [];
    try {
      server = createServer(async (request, response) => {
        let body = ''; for await (const part of request) body += part.toString();
        response.setHeader('Content-Type', 'text/event-stream');
        if (String(JSON.parse(body).instructions ?? '').startsWith('You name conversations.')) { response.end(stream(text('会话标题'))); return; }
        requests.push(JSON.parse(body));
        response.end(stream(queue.shift() ?? text('好的。')));
      });
      await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const opened = await launchApp(path.join(root, 'profile'));
      ({ app } = opened);
      const { page, errors, look, resize } = opened;
      await page.evaluate(port => {
        const profile = { id: 'media-agent', name: 'Controlled agent', provider: 'Other', apiKey: 'synthetic-agent-key', baseUrl: `http://127.0.0.1:${port}/v1`, modelKey: 'agent-model', apiFormat: 'responses', outputTokenParameter: 'max_tokens', tokenPricing: { inputTokensPerMillion: 0, outputTokensPerMillion: 0 } };
        localStorage.setItem('fusionkit-model', JSON.stringify({ version: 5, state: { profiles: [profile], assignment: { agent: 'media-agent', taskExecution: 'media-agent' }, audioProfiles: [], audioAssignment: {} } }));
        location.hash = '/';
      }, port);
      await look('zh', 'light');
      const home = page.getByTestId('home-agent');
      await home.waitFor(); await ready(page);
      const ask = async (message: string) => { await page.getByTestId('agent-input').fill(message); await page.getByTestId('agent-input').press('Enter'); };
      const answers = () => requests.at(-1)!.input.filter(item => item.type === 'function_call_output').map(item => JSON.parse(item.output!));
      const card = () => page.getByTestId('agent-prepared-action').last();

      queue.push(call('prepare_media_conversion', { task: 'compress', paths: [clip] }), text('已准备好，请在卡片上确认。'));
      await ask(`把 \`${clip}\` 压缩一下`);
      await uiExpect(card()).toHaveAttribute('data-action-status', 'ready', { timeout: 60_000 });
      await uiExpect(card()).toContainText('压缩视频');
      const { codec, label } = await defaultCompression(page);
      await uiExpect(card()).toContainText(`1 个视频 · 均衡 · ${label} · 保持原分辨率 · 保存在各自原文件旁`);
      expect(requests[0].tools.map(item => item.name)).toEqual(expect.arrayContaining(['inspect_media_files', 'prepare_media_conversion', 'get_media_tasks']));
      expect(await readdir(path.dirname(clip))).toHaveLength(1);
      await shot(page, 'home-01-ready-zh-light-1280');

      queue.push(text('已加入转换队列。'));
      await card().getByRole('button', { name: '确认' }).first().click();
      await uiExpect(card()).toHaveAttribute('data-action-status', 'completed');
      const output = clip.replace(/\.mp4$/, '-compressed.mp4');
      await uiExpect.poll(async () => readdir(path.dirname(clip)), { timeout: 60_000 }).toEqual(expect.arrayContaining([path.basename(output)]));
      expect(codecsOf(output)).toEqual([codec, 'aac']);
      queue.push(call('get_media_tasks', {}), text('压缩完成。'));
      await ask('好了吗？');
      await uiExpect.poll(() => requests.length).toBeGreaterThanOrEqual(5);
      expect(answers().at(-1)).toMatchObject({ success: true, data: { items: [{ status: 'succeeded', path: clip, outputs: [{ path: output }] }] } });

      // A path the user never typed, and an overwrite they did not ask for, make no card.
      const cards = await page.getByTestId('agent-prepared-action').count();
      queue.push(call('prepare_media_conversion', { task: 'compress', paths: ['/Users/someone/private.mp4'] }), call('prepare_media_conversion', { task: 'convert', format: 'mkv', paths: [clip], conflict: 'overwrite' }), text('无法处理。'));
      await ask('继续');
      await uiExpect(home.getByText('无法处理。')).toBeVisible();
      expect(answers().slice(-2)).toMatchObject([{ success: false, error: 'media_path_not_typed' }, { success: false, error: 'media_overwrite_not_requested' }]);
      expect(await page.getByTestId('agent-prepared-action').count()).toBe(cards);

      // What is lost is on the card, also in a narrow dark window.
      queue.push(call('prepare_media_conversion', { task: 'extract_audio', format: 'flac', paths: [clip] }), text('Please confirm.'));
      await ask('提取成 flac');
      await uiExpect(page.getByTestId('prepared-media-warnings')).toContainText('有损音频转为无损格式');
      const toBottom = async () => { const button = page.getByRole('button', { name: /回到最下方/ }).first(); if (await button.isVisible().catch(() => false)) await button.click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(700); };
      await toBottom();
      await shot(page, 'home-02-losses-zh-light-1280');
      // The file changed between the card and the click: nothing runs, and the card says why.
      await appendFile(clip, Buffer.alloc(16));
      queue.push(text('文件已变化，需要重新准备。'));
      await card().getByRole('button', { name: '确认执行' }).click();
      await uiExpect(card()).toHaveAttribute('data-action-status', 'failed');
      await uiExpect(card()).toContainText('没有可以转换的文件。');
      await uiExpect(card()).toContainText('文件在检查后被修改，未处理。请重新准备。');
      expect((await readdir(path.dirname(clip))).filter(name => name.endsWith('.flac'))).toEqual([]);
      await toBottom();
      await shot(page, 'home-04-failed-zh-light-1280');
      queue.push(call('prepare_media_conversion', { task: 'extract_audio', format: 'flac', paths: [clip] }), text('Please confirm.'));
      await ask('再准备一次');
      await uiExpect(card()).toHaveAttribute('data-action-status', 'ready');
      await page.evaluate(() => { document.documentElement.classList.remove('light'); document.documentElement.classList.add('dark'); });
      await resize(640, 800);
      await page.waitForTimeout(400); await toBottom();
      const overflow = await card().evaluate(element => element.scrollWidth - element.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await shot(page, 'home-03-losses-zh-dark-640');
      expect(errors).toEqual([]);
    } catch (error) {
      await app?.windows()[0]?.screenshot({ path: path.join(ARTIFACTS, 'home-failure.png') }).catch(() => undefined);
      throw error;
    } finally {
      await app?.close().catch(() => undefined);
      server?.closeAllConnections(); server?.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 240_000);
});
