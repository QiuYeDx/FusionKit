import { randomUUID } from 'node:crypto';
import type { TimedWord } from '../../../src/realtime-subtitles/segments';
import { ASR_MODEL, type Region } from '../../../src/realtime-subtitles/pricing';
import type { SentenceSilence } from '../../../src/realtime-subtitles/contract';
import type { SpeechLanguage } from '../../../src/realtime-subtitles/languages';
import { connectionFailure, serviceFailure, type ServiceFailure } from './errors';
import { SPEECH_RATE } from './pcm';
import { connectWebSocket, type WebSocketConnection } from './websocket';

/**
 * One recognition task of qwen-audio-4-asr-streaming over its own connection (design §1, §5): run-task, sound
 * once the task has started, finish-task, and the last results until the task has finished.
 */

const HOSTS: Readonly<Record<Region, { shared: string; own: string }>> = Object.freeze({
  beijing: { shared: 'dashscope.aliyuncs.com', own: 'cn-beijing.maas.aliyuncs.com' },
  singapore: { shared: 'dashscope-intl.aliyuncs.com', own: 'ap-southeast-1.maas.aliyuncs.com' },
});
/** With a workspace the host of its own, which the service recommends; without one the shared host. */
export const serviceHost = (region: Region, workspaceId: string): string => workspaceId ? `${workspaceId.toLowerCase()}.${HOSTS[region].own}` : HOSTS[region].shared;
export interface ServiceUrls { speech: string; translation: string }
export function serviceUrls(region: Region, workspaceId: string): ServiceUrls {
  const host = serviceHost(region, workspaceId);
  return { speech: `wss://${host}/api-ws/v1/inference`, translation: `https://${host}/compatible-mode/v1/chat/completions` };
}

export interface SpeechSettings { diarization?: boolean; language: SpeechLanguage; sentenceSilence: SentenceSilence; hotwords: Record<string, number> }
export function runTask(taskId: string, { language, sentenceSilence, hotwords, diarization }: SpeechSettings) {
  return {
    header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
    payload: {
      task_group: 'audio', task: 'asr', function: 'recognition', model: ASR_MODEL,
      parameters: {
        format: 'pcm', sample_rate: SPEECH_RATE, ...(language === 'auto' ? {} : { language_hints: [language] }),
        intermediate_result_enabled: true, heartbeat: true, max_sentence_silence: sentenceSilence,
        ...(diarization ? { speaker_diarization_enabled: true } : {}),
        ...(Object.keys(hotwords).length ? { vocabulary: hotwords } : {}),
      },
      input: {},
    },
  };
}

/** Times are the task's own, ms from its first sound. */
export interface SpeechResult { words?: TimedWord[]; speakerId?: string; sentence: number; beginMs: number | null; endMs: number | null; text: string; final: boolean; language: string | null }
export interface SpeechMessage { event: 'started' | 'results' | 'finished' | 'failed'; results: SpeechResult[]; billedSeconds: number | null; failure: ServiceFailure | null; providerCode: string }

const record = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
const time = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const text = (value: unknown, limit = 4000) => typeof value === 'string' ? value.slice(0, limit) : '';

/** Null for what belongs to another task or says nothing. */
export function readMessage(raw: string, taskId: string): SpeechMessage | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  const { header: h, payload: p } = record(parsed), header = record(h), payload = record(p);
  if (header.task_id !== taskId) return null;
  const duration = time(record(payload.usage).duration);
  const message: SpeechMessage = { event: 'results', results: [], billedSeconds: duration, failure: null, providerCode: '' };
  if (header.event === 'task-started') return { ...message, event: 'started' };
  if (header.event === 'task-finished') return { ...message, event: 'finished' };
  if (header.event === 'task-failed') {
    const providerCode = text(header.error_code, 120).replace(/[^\w.:-]/g, '_');
    return { ...message, event: 'failed', providerCode, failure: serviceFailure(providerCode, 0, text(header.error_message)) };
  }
  if (header.event !== 'result-generated') return null;
  // `output.text` and `output.output` repeat the sentence in older shapes.
  const sentence = record(record(payload.output).sentence), number = sentence.sentence_id;
  if (sentence.heartbeat !== true && Number.isSafeInteger(number) && (number as number) > 0) {
    const begin = time(sentence.begin_time), end = time(sentence.end_time), language = text(sentence.language, 20);
    const final = sentence.sentence_end === true;
    // The service documents a session-scoped string at sentence end; 0 is a valid first speaker.
    const rawId = sentence.speaker_id;
    const speakerId = typeof rawId === 'string' ? rawId.trim() : typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId >= 0 ? String(rawId) : '';
    const identified = final && /^[a-z0-9][a-z0-9_.:-]{0,63}$/i.test(speakerId) && !/^(?:unknown|null|none|undefined)$/i.test(speakerId);
    let words: TimedWord[] | undefined;
    if (final && Array.isArray(sentence.words) && sentence.words.length && sentence.words.length <= 4000) {
      const timed: TimedWord[] = [];
      for (const word of sentence.words) {
        const item = record(word), beginMs = time(item.begin_time), endMs = time(item.end_time);
        if (beginMs === null || endMs === null || typeof item.text !== 'string' || item.text.length > 256) break;
        timed.push({ text: item.text, beginMs, endMs });
      }
      if (timed.length === sentence.words.length) words = timed;
    }
    message.results.push({ ...(words ? { words } : {}), ...(identified ? { speakerId } : {}), sentence: number as number, beginMs: begin, endMs: end !== null && begin !== null && end < begin ? null : end, text: text(sentence.text), final, language: language && language !== 'unknown' ? language : null });
    // The beginning of the next sentence comes with the end of this one: a preview, nothing more.
    const stash = record(sentence.stash);
    if (Number.isSafeInteger(stash.sentence_id) && (stash.sentence_id as number) > (number as number) && text(stash.text)) {
      message.results.push({ sentence: stash.sentence_id as number, beginMs: time(stash.begin_time), endMs: null, text: text(stash.text), final: false, language: null });
    }
  }
  return message;
}

export class SpeechError extends Error {
  constructor(readonly failure: ServiceFailure, readonly providerCode = '', options?: ErrorOptions) { super(`Recognition failed: ${failure.code}`, options); this.name = 'SpeechError'; }
}

export const TASK_POLICY = Object.freeze({ connectMs: 15_000, startMs: 10_000, finishMs: 8_000, pingMs: 20_000, silentMs: 15_000 });

export interface SpeechTaskHandlers {
  onResults(results: SpeechResult[]): void;
  onBilled(seconds: number): void;
  /** Once, after it had started: null when it finished as asked, else why it is over. */
  onEnd(failure: SpeechError | null): void;
}
export interface SpeechTask {
  /** Resolves when the service takes sound; rejects with a `SpeechError`. */
  start(): Promise<void>;
  send(frame: Buffer, input?: Buffer): void;
  readonly buffered: number;
  /** No more sound: resolves when the last results are in, or after a while without them. */
  finish(): Promise<void>;
  destroy(): void;
}

export class DashScopeSpeechTask implements SpeechTask {
  readonly #id = randomUUID();
  readonly #abort = new AbortController();
  #connection: WebSocketConnection | null = null;
  #state: 'new' | 'starting' | 'started' | 'finishing' | 'over' = 'new';
  #settleStart: ((failure: SpeechError | null) => void) | null = null;
  #settleFinish: (() => void) | null = null;
  #heard = 0;
  #ping: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: { url: string; apiKey: string; settings: SpeechSettings; log?: (message: string) => void }, private readonly handlers: SpeechTaskHandlers) {}

  get buffered() { return this.#connection?.buffered ?? 0; }

  async start(): Promise<void> {
    if (this.#state !== 'new') throw new Error('A task starts once.');
    this.#state = 'starting';
    let connection: WebSocketConnection;
    try {
      connection = await connectWebSocket({
        url: this.options.url, timeoutMs: TASK_POLICY.connectMs, signal: this.#abort.signal,
        headers: { Authorization: `Bearer ${this.options.apiKey}`, 'User-Agent': 'FusionKit' },
      }, { onText: raw => this.#read(raw), onActivity: () => { this.#heard = Date.now(); }, onClose: code => this.#closed(code) });
    } catch (error) {
      this.#state = 'over';
      throw new SpeechError(connectionFailure(error), '', { cause: error });
    }
    if (this.#abort.signal.aborted) { connection.destroy(); throw new SpeechError({ code: 'network', retryable: true }); }
    this.#connection = connection;
    this.#heard = Date.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.#settleStart?.(new SpeechError({ code: 'timeout', retryable: true })), TASK_POLICY.startMs);
      this.#settleStart = failure => {
        this.#settleStart = null;
        clearTimeout(timer);
        if (failure) { this.#over(); reject(failure); } else resolve();
      };
      connection.send(JSON.stringify(runTask(this.#id, this.options.settings)));
    });
  }

  #read(raw: string) {
    const message = readMessage(raw, this.#id);
    if (!message || this.#state === 'over') return;
    if (message.event === 'started') {
      if (this.#state !== 'starting') return;
      this.#state = 'started';
      this.#ping = setInterval(() => this.#check(), TASK_POLICY.pingMs);
      this.#settleStart?.(null);
      return;
    }
    if (message.event === 'failed') {
      this.options.log?.(`The recognition task failed (${message.providerCode || 'no code'}).`);
      this.#fail(new SpeechError(message.failure!, message.providerCode));
      return;
    }
    if (message.billedSeconds !== null) this.handlers.onBilled(message.billedSeconds);
    if (message.results.length) this.handlers.onResults(message.results);
    // The service may end a task by itself.
    if (message.event === 'finished') { if (this.#state === 'finishing') this.#end(null); else this.#fail(new SpeechError({ code: 'server', retryable: true })); }
  }

  /** A connection that answers nothing any more looks open until someone asks. */
  #check() {
    const asked = Date.now();
    this.#connection?.ping();
    setTimeout(() => { if (this.#heard < asked) this.#fail(new SpeechError({ code: 'network', retryable: true })); }, TASK_POLICY.silentMs).unref();
  }

  #closed(code: number) { this.#fail(new SpeechError(code === 1007 ? { code: 'model_unavailable', retryable: false } : { code: 'network', retryable: true })); }
  #fail(failure: SpeechError) {
    if (this.#state === 'over') return;
    if (this.#settleStart) this.#settleStart(failure);
    else this.#end(failure);
  }
  #end(failure: SpeechError | null) {
    // Before it had started, `start` tells.
    const began = this.#state === 'started' || this.#state === 'finishing';
    this.#over();
    if (began) this.handlers.onEnd(failure);
    this.#settleFinish?.();
  }
  #over() {
    this.#state = 'over';
    if (this.#ping) clearInterval(this.#ping);
    this.#ping = null;
    this.#connection?.close();
  }

  send(frame: Buffer) { if (this.#state === 'started') this.#connection!.send(frame); }

  async finish(): Promise<void> {
    if (this.#state !== 'started') { this.destroy(); return; }
    this.#state = 'finishing';
    this.#connection!.send(JSON.stringify({ header: { action: 'finish-task', task_id: this.#id, streaming: 'duplex' }, payload: { input: {} } }));
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => this.#fail(new SpeechError({ code: 'timeout', retryable: true })), TASK_POLICY.finishMs);
      this.#settleFinish = () => { this.#settleFinish = null; clearTimeout(timer); resolve(); };
    });
  }

  destroy() {
    if (this.#state === 'over') return;
    this.#abort.abort();
    this.#fail(new SpeechError({ code: 'network', retryable: true }));
    this.#connection?.destroy();
  }
}
