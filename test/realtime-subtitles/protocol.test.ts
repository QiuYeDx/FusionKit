import http from 'node:http';
import https from 'node:https';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashScopeSpeechTask, readMessage, runTask, serviceUrls, SpeechError, type SpeechResult } from '../../electron/main/realtime-subtitles/asr';
import { serviceFailure } from '../../electron/main/realtime-subtitles/errors';
import { QwenMtTranslator, TaskModelTranslator, TranslationError } from '../../electron/main/realtime-subtitles/translate';
import { connectWebSocket, encodeFrame } from '../../electron/main/realtime-subtitles/websocket';
import { SENTENCES, startFakeService, type FakeService } from './fake-service';

vi.mock('electron', () => ({ BrowserWindow: class {}, ipcMain: {}, session: {} }));

let service: FakeService;
afterEach(() => service?.close());
const settings = { language: 'ja', sentenceSilence: 800, hotwords: { ぺこら: 4 } } as const;
const frame = Buffer.alloc(3200, 1);
function task(key = 'sk-test-key') {
  const results: SpeechResult[] = [], billed: number[] = [], ends: (string | null)[] = [];
  const speech = new DashScopeSpeechTask({ url: `ws://${service.address}/speech`, apiKey: key, settings }, {
    onResults: more => results.push(...more), onBilled: seconds => billed.push(seconds), onEnd: failure => ends.push(failure && failure.failure.code),
  });
  return { speech, results, billed, ends };
}
const failure = async (work: Promise<unknown>) => { try { await work; } catch (error) { return error as any; } throw new Error('It should have failed.'); };

describe('speech service', () => {
  it('uses the documented addresses and parameters', () => {
    expect(serviceUrls('beijing', '')).toEqual({ speech: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference', translation: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions' });
    expect(serviceUrls('singapore', 'llm-AbC1').speech).toBe('wss://llm-abc1.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference');
    const { header, payload } = runTask('id', settings);
    expect(header).toEqual({ action: 'run-task', task_id: 'id', streaming: 'duplex' });
    expect(payload).toMatchObject({ model: 'qwen-audio-4-asr-streaming', input: {}, parameters: { format: 'pcm', sample_rate: 16000, language_hints: ['ja'], intermediate_result_enabled: true, heartbeat: true, vocabulary: { ぺこら: 4 } } });
    expect(runTask('id', { ...settings, language: 'auto', hotwords: {} }).payload.parameters).not.toHaveProperty('language_hints');
    expect(payload.parameters).not.toHaveProperty('speaker_diarization_enabled');
  });

  it('runs a task from the first sound to the last result', async () => {
    service = await startFakeService();
    const { speech, results, billed, ends } = task();
    await speech.start();
    for (let i = 0; i < 26; i++) speech.send(frame);
    await speech.finish();
    speech.send(frame);
    expect(ends).toEqual([null]);
    expect(service.tasks[0]).toMatchObject({ authorization: 'Bearer sk-test-key', frames: 26, bytes: 26 * 3200, finished: true });
    expect(results.filter(result => result.final).map(result => result.text)).toEqual([SENTENCES[0], SENTENCES[0], SENTENCES[1], SENTENCES[1]]);
    expect(results.find(result => !result.final)).toMatchObject({ sentence: 1, endMs: null });
    expect(Math.max(...billed)).toBe(3);
  });

  it('tells a refused key from a server that is down, and why a task failed', async () => {
    service = await startFakeService({ refuse: { status: 401, code: 'InvalidApiKey' } });
    expect((await failure(task().speech.start())).failure).toEqual({ code: 'auth', retryable: false });
    service.script.refuse = { status: 503, code: '' };
    expect((await failure(task().speech.start())).failure).toEqual({ code: 'server', retryable: true });
    service.script.refuse = null;
    service.script.failAfter = { frames: 2, code: 'Arrearage' };
    const { speech, ends } = task();
    await speech.start();
    speech.send(frame); speech.send(frame);
    await vi.waitFor(() => expect(ends).toEqual(['balance']));
    await service.close();
    const down = await failure(task().speech.start());
    expect(down).toBeInstanceOf(SpeechError);
    expect(down.failure).toEqual({ code: 'network', retryable: true });
  });

  it('reports a lost connection once and nothing after it was destroyed', async () => {
    service = await startFakeService({ dropAfter: 3 });
    const lost = task();
    await lost.speech.start();
    for (let i = 0; i < 3; i++) lost.speech.send(frame);
    await vi.waitFor(() => expect(lost.ends).toEqual(['network']));
    const gone = task();
    const starting = failure(gone.speech.start());
    gone.speech.destroy();
    expect(await starting).toBeInstanceOf(SpeechError);
    expect(gone.ends).toEqual([]);
  });

  it('reads only what belongs to its task', () => {
    const message = (payload: object, header: object = {}) => readMessage(JSON.stringify({ header: { task_id: 'a', event: 'result-generated', ...header }, payload }), 'a');
    expect(readMessage('{', 'a')).toBeNull();
    expect(message({}, { task_id: 'b' })).toBeNull();
    expect(message({ output: { sentence: { sentence_id: 0, heartbeat: true, text: '' } }, usage: { duration: 2 } })).toMatchObject({ results: [], billedSeconds: 2 });
    expect(message({ output: { sentence: { sentence_id: 1, begin_time: 500, end_time: 100, text: 'あ', sentence_end: true, language: 'unknown', stash: { sentence_id: 2, text: 'い', begin_time: 900 } } } })!.results).toEqual([
      { sentence: 1, beginMs: 500, endMs: null, text: 'あ', final: true, language: null }, { sentence: 2, beginMs: 900, endMs: null, text: 'い', final: false, language: null },
    ]);
    expect(message({}, { event: 'task-failed', error_code: 'InvalidParameter', error_message: 'request timeout after 23 seconds.' })!.failure).toEqual({ code: 'timeout', retryable: true });
  });

  it('knows the documented errors', () => {
    expect(['InvalidApiKey', 'Arrearage', 'Throttling.RateQuota', 'AccessDenied.Unpurchased', 'ModelNotFound', 'InvalidParameter', 'InternalError'].map(code => serviceFailure(code).code))
      .toEqual(['auth', 'balance', 'rate_limited', 'access_denied', 'model_unavailable', 'rejected', 'server']);
  });
});

describe('websocket', () => {
  it('masks every size of frame', () => {
    for (const length of [0, 5, 125, 126, 65535, 65536]) {
      const frame = encodeFrame(2, Buffer.alloc(length, 7), Buffer.from([1, 2, 3, 4])), head = length < 126 ? 2 : length < 65536 ? 4 : 10;
      expect(frame.length).toBe(head + 4 + length);
      if (length) expect(frame[head + 4] ^ 1).toBe(7);
    }
  });
  /** A server that sends these bytes after the handshake. */
  async function raw(bytes: Buffer[]) {
    const { createHash } = await import('node:crypto');
    const server = http.createServer();
    server.on('upgrade', (request, socket) => {
      socket.on('error', () => undefined);
      socket.write(`HTTP/1.1 101 X\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')}\r\n\r\n`);
      for (const part of bytes) socket.write(part);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const texts: string[] = [], closes: number[] = [];
    const connection = await connectWebSocket({ url: `ws://127.0.0.1:${(server.address() as any).port}/`, timeoutMs: 2000, agents: { http: new http.Agent(), https: new https.Agent() } }, { onText: text => texts.push(text), onClose: code => closes.push(code) });
    return { texts, closes, connection, end: () => { connection.destroy(); server.closeAllConnections(); server.close(); } };
  }
  it('joins split messages, also when bytes come one by one, and ends on broken ones', async () => {
    const text = Buffer.from('字幕');
    const split = await raw([Buffer.from([0x01, 3]), text.subarray(0, 3), Buffer.from([0x89, 0]), Buffer.from([0x80, 3, ...text.subarray(3)]), Buffer.from([0x88, 2, 0x03, 0xef])]);
    await vi.waitFor(() => expect(split.closes).toEqual([1007]));
    expect(split.texts).toEqual(['字幕']);
    split.end();
    const broken = await raw([Buffer.from([0xc1, 1, 65])]);
    await vi.waitFor(() => expect(broken.closes).toEqual([1006]));
    broken.end();
  });
});

describe('translation services', () => {
  const job = { text: 'ぺこらが来た。', terms: [{ source: 'ぺこら', target: '佩克拉' }], before: [{ source: 'はい。', target: '好。' }] };
  const mt = () => new QwenMtTranslator({ url: `http://${service.address}/translation`, apiKey: 'sk-test-key', model: 'qwen-mt-flash', source: 'ja', target: 'zh-Hans', scene: 'stream' });

  it('asks Qwen-MT in its own format', async () => {
    service = await startFakeService();
    expect(await mt().translate(job, new AbortController().signal)).toEqual({ text: '【ぺこらが来た。】', usage: { input: 70, output: 12 } });
    const [request] = service.translations;
    expect(request.messages).toEqual([{ role: 'user', content: 'ぺこらが来た。' }]);
    expect(request.translation_options).toMatchObject({ source_lang: 'Japanese', target_lang: 'Chinese', terms: job.terms });
    expect(request).not.toHaveProperty('stream');
  });
  it('says what a failure cost and whether to go on', async () => {
    service = await startFakeService();
    const run = async (answer: ReturnType<FakeService['script']['translate']>) => { service.script.translate = () => answer; return await failure(mt().translate(job, new AbortController().signal)) as TranslationError; };
    expect(await run({ status: 429, body: { error: { code: 'limit_requests' } } })).toMatchObject({ code: 'rate_limited', usage: 'none', retryable: true, stops: false });
    expect(await run({ status: 401, body: { error: { code: 'invalid_api_key' } } })).toMatchObject({ code: 'auth', usage: 'none', retryable: false, stops: true });
    expect(await run({ body: { choices: [{ finish_reason: 'length', message: { content: '半' } }], usage: { prompt_tokens: 5, completion_tokens: 9 } } })).toMatchObject({ code: 'incomplete', usage: { input: 5, output: 9 } });
    expect(await run({ body: { choices: [{ message: { content: ' ' } }] } })).toMatchObject({ code: 'incomplete', usage: null });
    service.script.translate = () => ({ text: 'x', delayMs: 500 });
    expect(await failure(mt().translate(job, AbortSignal.timeout(50)))).toMatchObject({ usage: null, retryable: false });
    await service.close();
    expect(await failure(mt().translate(job, new AbortController().signal))).toMatchObject({ code: 'network', usage: 'none', retryable: true });
  });
  it('gives the task model the sentences before, and reads only the translation', async () => {
    const seen: any[] = [];
    const translator = new TaskModelTranslator({
      model: { name: 'm', apiKey: 'k', modelKey: 'm', endpoint: 'https://example.com/v1', apiFormat: 'chat_completions', price: { input: 0, output: 0 } }, source: 'auto', target: 'zh-Hant', scene: 'talk',
      send: async request => { seen.push(request); return { content: '佩克拉\n來了。', apiFormat: 'chat_completions', usage: { inputTokens: 9, outputTokens: 4 } }; },
    });
    expect(await translator.translate(job, new AbortController().signal)).toEqual({ text: '佩克拉 來了。', usage: { input: 9, output: 4 } });
    expect(seen[0]).toMatchObject({ retry: { maxRetries: 0 }, model: { thinkingEnabled: false } });
    expect(seen[0].messages[0].content).toContain('Traditional Chinese');
    expect(JSON.parse(seen[0].messages[1].content)).toEqual({ before: job.before, terms: job.terms, line: job.text });
  });
});
