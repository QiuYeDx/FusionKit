import axios from 'axios';
import type { MtModel } from '../../../src/realtime-subtitles/pricing';
import { estimateTokens } from '../../../src/realtime-subtitles/pricing';
import type { RealtimeErrorCode, Scene, TaskModel } from '../../../src/realtime-subtitles/contract';
import { promptName, translationName, type SpeechLanguage, type TargetLanguage } from '../../../src/realtime-subtitles/languages';
import { sendModelRuntimeText } from '../ai/model-runtime-client';
import { modelErrorCategory, ModelRuntimeClientError } from '../ai/model-runtime-errors';
import { getAxiosProxyConfig } from '../network';
import { classifyNetworkError } from '../network/errors';
import { serviceFailure } from './errors';

/** One unit of subtitles to translate (design §6). */
export interface TranslationJob { text: string; terms: { source: string; target: string }[]; before: { source: string; target: string }[] }
export interface TokenCount { input: number; output: number }
export interface Translator {
  /** The most a job can take, reserved before it is sent. */
  estimate(job: TranslationJob): TokenCount;
  translate(job: TranslationJob, signal: AbortSignal): Promise<{ text: string; usage: TokenCount | null }>;
}

/** `usage`: what it cost although it failed; `none` when it never got there, null when nobody knows. */
export class TranslationError extends Error {
  constructor(readonly code: RealtimeErrorCode, readonly usage: TokenCount | 'none' | null, readonly retryable = false, options?: ErrorOptions) { super(`Translation failed: ${code}`, options); this.name = 'TranslationError'; }
  /** The next sentence would fail the same way. */
  get stops() { return ['auth', 'balance', 'access_denied', 'model_unavailable'].includes(this.code); }
}

const TIMEOUT_MS = 20_000;
/** The service takes domain hints in English only. */
const DOMAINS: Readonly<Record<Scene, string>> = Object.freeze({
  general: 'The text is a line of live subtitles for spoken language. Translate it as a natural, concise subtitle line. Keep names, numbers, negation and tone, and add nothing.',
  stream: 'The text is a line of live subtitles of a video game livestream, spoken casually by the streamer or by game characters. Translate it as a natural, concise, colloquial subtitle line. Keep names, game terms, numbers, negation and emotion, and add nothing.',
  talk: 'The text is a line of live subtitles of a talk, lecture or interview. Translate it as a clear, concise subtitle line. Keep names, technical terms, numbers and negation, and add nothing.',
});

const clean = (text: string) => text.replace(/\s*\r?\n\s*/g, ' ').trim();

export function mtRequest(model: MtModel, source: SpeechLanguage, target: TargetLanguage, scene: Scene, job: TranslationJob, maxTokens: number) {
  return {
    model, messages: [{ role: 'user', content: job.text }], max_tokens: maxTokens,
    translation_options: { source_lang: translationName(source), target_lang: translationName(target), domains: DOMAINS[scene], ...(job.terms.length ? { terms: job.terms } : {}) },
  };
}

export class QwenMtTranslator implements Translator {
  constructor(private readonly options: { url: string; apiKey: string; model: MtModel; source: SpeechLanguage; target: TargetLanguage; scene: Scene }) {}

  estimate(job: TranslationJob): TokenCount {
    const terms = job.terms.reduce((sum, term) => sum + estimateTokens(term.source + term.target) + 8, 0);
    return { input: estimateTokens(job.text) + estimateTokens(DOMAINS[this.options.scene]) + terms + 60, output: Math.min(2048, 128 + 4 * estimateTokens(job.text)) };
  }

  async translate(job: TranslationJob, signal: AbortSignal) {
    const { url, apiKey, model, source, target, scene } = this.options;
    let response;
    try {
      response = await axios.post(url, mtRequest(model, source, target, scene, job, this.estimate(job).output), {
        ...getAxiosProxyConfig(), headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: TIMEOUT_MS, signal,
        maxContentLength: 512 * 1024, maxRedirects: 0, validateStatus: () => true, responseType: 'json',
      });
    } catch (error) {
      const category = classifyNetworkError(error);
      const code: RealtimeErrorCode = category === 'proxy_auth' || category === 'proxy_failed' ? 'proxy' : category === 'timeout' ? 'timeout' : 'network';
      // Only what never left this computer is known to be free.
      const sent = !['dns', 'refused', 'network_unreachable', 'proxy_auth', 'proxy_failed', 'tls'].includes(category);
      throw new TranslationError(code, sent ? null : 'none', !sent, { cause: error });
    }
    const body = (response.data ?? {}) as { code?: unknown; message?: unknown; error?: { code?: unknown; message?: unknown }; choices?: { finish_reason?: unknown; message?: { content?: unknown } }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
    if (response.status < 200 || response.status >= 300) {
      const failure = serviceFailure(String(body.error?.code ?? body.code ?? ''), response.status, String(body.error?.message ?? body.message ?? ''));
      throw new TranslationError(failure.code, 'none', failure.retryable);
    }
    const input = body.usage?.prompt_tokens, output = body.usage?.completion_tokens;
    const usage = Number.isSafeInteger(input) && Number.isSafeInteger(output) ? { input: input as number, output: output as number } : null;
    const choice = body.choices?.[0], text = typeof choice?.message?.content === 'string' ? clean(choice.message.content) : '';
    if (!text || choice?.finish_reason === 'length') throw new TranslationError('incomplete', usage);
    return { text, usage };
  }
}

const TASK_OUTPUT = 2048;
export class TaskModelTranslator implements Translator {
  constructor(private readonly options: { model: TaskModel; source: SpeechLanguage; target: TargetLanguage; scene: Scene; send?: typeof sendModelRuntimeText }) {}

  messages(job: TranslationJob) {
    const { source, target, scene } = this.options;
    const system = [
      `You translate live subtitles ${source === 'auto' ? '' : `from ${promptName(source)} `}into ${promptName(target)}.`, DOMAINS[scene],
      'The subtitles come from speech recognition and may contain mistakes; do not explain them.',
      'Translate only the text of "line". "before" is what was said before, with its translation; use it for context and never repeat it. Use the translations of "terms".',
      'Answer with the translation alone, on one line.',
    ].join('\n');
    const user = JSON.stringify({ ...(job.before.length ? { before: job.before } : {}), ...(job.terms.length ? { terms: job.terms } : {}), line: job.text });
    return [{ role: 'system' as const, content: system }, { role: 'user' as const, content: user }];
  }

  estimate(job: TranslationJob): TokenCount { return { input: this.messages(job).reduce((sum, message) => sum + estimateTokens(message.content), 30), output: TASK_OUTPUT }; }

  async translate(job: TranslationJob, signal: AbortSignal) {
    const { model: { apiKey, modelKey, endpoint, apiFormat, outputTokenParameter }, send = sendModelRuntimeText } = this.options;
    try {
      const result = await send({
        model: { apiKey, modelKey, endpoint, apiFormat, outputTokenParameter, thinkingEnabled: false }, messages: this.messages(job),
        temperature: 0.2, maxOutputTokens: TASK_OUTPUT, maxResponseBytes: 512 * 1024, timeoutMs: TIMEOUT_MS, signal, retry: { maxRetries: 0 },
      });
      const { inputTokens, outputTokens } = result.usage ?? {};
      const usage = inputTokens !== undefined && outputTokens !== undefined ? { input: inputTokens, output: outputTokens } : null;
      const text = clean(result.content);
      if (!text || result.finishReason === 'length') throw new TranslationError('incomplete', usage);
      return { text, usage };
    } catch (error) {
      if (error instanceof TranslationError) throw error;
      const category = modelErrorCategory(error);
      const code = ({ auth: 'auth', balance: 'balance', model_not_found: 'model_unavailable', rate_limited: 'rate_limited', network: 'network', proxy: 'proxy', server: 'server', bad_url: 'rejected', unknown: 'unknown' } as const)[category];
      const answered = error instanceof ModelRuntimeClientError && error.details.status !== undefined;
      throw new TranslationError(code, answered || category === 'proxy' ? 'none' : null, answered && error.retryable, { cause: error });
    }
  }
}
