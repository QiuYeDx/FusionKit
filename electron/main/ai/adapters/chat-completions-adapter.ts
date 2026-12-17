import axios, { type AxiosError } from "axios";
import { normalizeModelEndpoint } from "@/lib/model-endpoint";
import { getAxiosProxyConfig } from "../../network/runtime";
import { classifyNetworkError } from "../../network/errors";
import { providerErrorFromBody, responseBodySignals } from "@/lib/model-error-category";
import type {
  ModelRuntimeTextRequest,
  ModelRuntimeTextResult,
  ModelRuntimeUsage,
} from "../model-runtime-client";
import {
  DEFAULT_MODEL_RUNTIME_RETRY_OPTIONS,
  ModelRuntimeClientError,
  apiKeyHeaderError,
  type ModelRuntimeErrorDetails,
  type ModelRuntimeRetryOptions,
} from "../model-runtime-errors";
import {
  classifyProviderErrorRetryability,
  extractProviderErrorMetadata,
  isRetryableModelHttpStatus,
  type ProviderErrorMetadata,
} from "../provider-error-classification";

export async function sendChatCompletionsText(
  request: ModelRuntimeTextRequest,
): Promise<ModelRuntimeTextResult> {
  const retry = { ...DEFAULT_MODEL_RUNTIME_RETRY_OPTIONS, ...request.retry };
  let attempt = 0;

  while (true) {
    throwIfAborted(request.signal);

    try {
      return await sendOnce(request, attempt);
    } catch (error) {
      const clientError = toRuntimeError(error, request.model.apiKey, attempt);
      if (!clientError.retryable || attempt >= retry.maxRetries) {
        throw clientError;
      }

      const retryDelay = resolveRetryDelay(clientError, attempt, retry);
      await delay(retryDelay, request.signal);
      attempt += 1;
    }
  }
}

async function sendOnce(
  request: ModelRuntimeTextRequest,
  attempt: number,
): Promise<ModelRuntimeTextResult> {
  const keyError = apiKeyHeaderError(request.model.apiKey, attempt);
  if (keyError) throw keyError;
  const response = await axios.post(
    normalizeModelEndpoint(request.model.endpoint).chatCompletionsUrl,
    buildChatCompletionBody(request),
    {
      headers: {
        Authorization: `Bearer ${request.model.apiKey}`,
        "Content-Type": "application/json",
      },
      timeout: request.timeoutMs ?? 60_000,
      signal: request.signal,
      validateStatus: () => true,
      ...(request.maxResponseBytes !== undefined
        ? { maxContentLength: request.maxResponseBytes }
        : {}),
      ...(request.proxy !== undefined
        ? { proxy: request.proxy }
        : getAxiosProxyConfig()),
    },
  );

  if (response.status < 200 || response.status >= 300) {
    throw httpErrorFromResponse(
      response.status,
      response.data,
      parseRetryAfter(response.headers["retry-after"]),
      attempt,
      request.model.apiKey,
    );
  }

  return parseChatCompletionResponse(response.data, attempt, request.model.apiKey);
}

export function buildChatCompletionBody(
  request: ModelRuntimeTextRequest,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.model.modelKey,
    messages: request.messages,
  };

  if (request.temperature !== undefined) {
    body.temperature = request.temperature;
  }

  if (request.maxOutputTokens !== undefined) {
    body[request.model.outputTokenParameter ?? "max_tokens"] =
      request.maxOutputTokens;
  }

  if (
    request.model.modelKey.trim().toLowerCase().startsWith("deepseek-") &&
    request.model.thinkingEnabled !== undefined
  ) {
    body.thinking = {
      type: request.model.thinkingEnabled ? "enabled" : "disabled",
    };
  }

  if (request.responseFormat === "json_object") {
    body.response_format = { type: "json_object" };
  }

  return body;
}

function parseChatCompletionResponse(
  data: unknown,
  attempt: number,
  apiKey: string,
): ModelRuntimeTextResult {
  if (!isRecord(data)) {
    throw new ModelRuntimeClientError(
      "invalid_response",
      "Model response is not an object.",
      true,
      { attempt, ...responseBodySignals(data) },
    );
  }
  const usage = parseUsage(data.usage);
  if (!Array.isArray(data.choices) && isRecord(data.error)) {
    throw errorFromSuccessBody(data, attempt, apiKey, usage);
  }

  const choice = Array.isArray(data.choices) ? data.choices[0] : undefined;
  if (!isRecord(choice)) {
    throw new ModelRuntimeClientError(
      "invalid_response",
      "Model response does not contain a chat completion choice.",
      true,
      { attempt, usage },
    );
  }

  const finishReason =
    typeof choice.finish_reason === "string" ? choice.finish_reason : undefined;
  const message = isRecord(choice.message) ? choice.message : undefined;
  const content = cleanThinkTags(extractMessageContent(message?.content));
  if (finishReason === "length") {
    throw new ModelRuntimeClientError(
      "length_truncated",
      "Model response was truncated by the output-token limit. Consider reducing the slice token limit or using a model with a larger context window.",
      false,
      { attempt, usage, partialContent: content },
    );
  }

  if (!content.trim()) {
    throw new ModelRuntimeClientError(
      "empty_response",
      "Model response content is empty.",
      true,
      { attempt, usage },
    );
  }

  return {
    content,
    reasoningContent:
      typeof message?.reasoning_content === "string"
        ? message.reasoning_content
        : undefined,
    finishReason,
    usage,
    responseId: typeof data.id === "string" ? data.id : undefined,
    model: typeof data.model === "string" ? data.model : undefined,
    apiFormat: "chat_completions",
  };
}

export function cleanThinkTags(text: string): string {
  let normalized = text.replace(/^\uFEFF/, "").trim();
  while (/^<think>/i.test(normalized)) {
    const closingIndex = normalized.toLowerCase().indexOf("</think>");
    if (closingIndex < 0) break;
    normalized = normalized.slice(closingIndex + "</think>".length).trim();
  }
  return normalized;
}

function extractMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((part) => {
      if (!isRecord(part)) return "";
      if (typeof part.text === "string") return part.text;
      if (typeof part.content === "string") return part.content;
      return "";
    })
    .join("");
}

function parseUsage(usage: unknown): ModelRuntimeUsage | undefined {
  if (!isRecord(usage)) return undefined;

  const completionDetails = isRecord(usage.completion_tokens_details)
    ? usage.completion_tokens_details
    : undefined;
  const promptDetails = isRecord(usage.prompt_tokens_details)
    ? usage.prompt_tokens_details
    : undefined;

  return {
    inputTokens: numberOrUndefined(usage.prompt_tokens),
    outputTokens: numberOrUndefined(usage.completion_tokens),
    totalTokens: numberOrUndefined(usage.total_tokens),
    reasoningTokens: numberOrUndefined(completionDetails?.reasoning_tokens),
    cachedInputTokens:
      numberOrUndefined(promptDetails?.cached_tokens) ??
      numberOrUndefined(usage.prompt_cache_hit_tokens),
  };
}

function httpErrorFromResponse(
  status: number,
  body: unknown,
  retryAfterMs: number | undefined,
  attempt: number,
  apiKey: string,
): ModelRuntimeClientError {
  const providerError = providerErrorMetadata(body);
  const providerDetails = {
    ...toProviderErrorDetails(providerError),
    ...responseBodySignals(body),
    ...(providerError.message
      ? { providerMessage: sanitizeErrorMessage(providerError.message, apiKey) }
      : {}),
  };
  const providerRetryability =
    classifyProviderErrorRetryability(providerError);
  const message = sanitizeErrorMessage(
    extractHttpErrorMessage(providerError, status),
    apiKey,
  );
  if (status === 401) {
    return new ModelRuntimeClientError(
      "http_unauthorized",
      message,
      false,
      { status, attempt, ...providerDetails },
    );
  }
  if (status === 403) {
    return new ModelRuntimeClientError("http_forbidden", message, false, {
      status,
      attempt,
      ...providerDetails,
    });
  }
  if (status === 429) {
    const retryable = providerRetryability !== false;
    return new ModelRuntimeClientError(
      retryable ? "http_rate_limited" : "http_non_retryable",
      message,
      retryable,
      {
        status,
        ...(retryable ? { retryAfterMs } : {}),
        attempt,
        ...providerDetails,
      },
    );
  }
  if (isRetryableModelHttpStatus(status) || providerRetryability === true) {
    return new ModelRuntimeClientError("http_retryable", message, true, {
      status,
      retryAfterMs,
      attempt,
      ...providerDetails,
    });
  }
  return new ModelRuntimeClientError("http_non_retryable", message, false, {
    status,
    attempt,
    ...providerDetails,
  });
}

function toRuntimeError(
  error: unknown,
  apiKey: string,
  attempt: number,
): ModelRuntimeClientError {
  if (error instanceof ModelRuntimeClientError) return error;

  if (isAxiosError(error)) {
    if (error.code === "ERR_CANCELED") {
      return new ModelRuntimeClientError(
        "aborted",
        "Model request was aborted.",
        false,
        { attempt },
      );
    }
    if (error.code === "ECONNABORTED") {
      return new ModelRuntimeClientError(
        "request_timeout",
        "Model request timed out.",
        true,
        { attempt, networkCategory: "timeout" },
      );
    }
    return new ModelRuntimeClientError(
      "network_error",
      sanitizeErrorMessage(error.message, apiKey),
      true,
      { attempt, networkCategory: classifyNetworkError(error) },
    );
  }

  if (error instanceof Error) {
    return new ModelRuntimeClientError(
      "network_error",
      sanitizeErrorMessage(error.message, apiKey),
      true,
      { attempt, networkCategory: classifyNetworkError(error) },
    );
  }

  return new ModelRuntimeClientError(
    "network_error",
    "Unknown model request error.",
    true,
    { attempt },
  );
}

function resolveRetryDelay(
  error: ModelRuntimeClientError,
  attempt: number,
  retry: ModelRuntimeRetryOptions,
): number {
  if (error.details.retryAfterMs !== undefined) {
    return Math.max(0, error.details.retryAfterMs);
  }

  const exponential = Math.min(
    retry.maxDelayMs,
    retry.baseDelayMs * 2 ** attempt,
  );
  const jitter = exponential * retry.jitterRatio * Math.random();
  return Math.round(exponential + jitter);
}

function parseRetryAfter(value: unknown): number | undefined {
  const header = Array.isArray(value) ? value[0] : value;
  if (typeof header !== "string") return undefined;

  const seconds = Number(header);
  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000);
  }

  const dateMs = Date.parse(header);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }

  return undefined;
}

/** The provider's error code, type and message; the message also from bodies that are not OpenAI-shaped. */
function providerErrorMetadata(body: unknown): ProviderErrorMetadata {
  const metadata = extractProviderErrorMetadata(body);
  if (metadata.message) return metadata;
  const message = providerErrorFromBody(body).message;
  return message ? { ...metadata, message } : metadata;
}

/** Some OpenAI-compatible gateways answer an error with HTTP 200 and an OpenAI-style error body. */
function errorFromSuccessBody(
  data: Record<string, unknown>,
  attempt: number,
  apiKey: string,
  usage: ModelRuntimeUsage | undefined,
): ModelRuntimeClientError {
  const providerError = providerErrorMetadata(data);
  const retryable = classifyProviderErrorRetryability(providerError) !== false;
  const providerMessage = providerError.message
    ? sanitizeErrorMessage(providerError.message, apiKey)
    : undefined;
  return new ModelRuntimeClientError(
    retryable ? "provider_retryable" : "invalid_response",
    providerMessage ?? "Model response is an error.",
    retryable,
    {
      attempt,
      usage,
      ...toProviderErrorDetails(providerError),
      ...(providerMessage ? { providerMessage } : {}),
    },
  );
}

function extractHttpErrorMessage(
  providerError: ProviderErrorMetadata,
  status: number,
): string {
  if (providerError.message) {
    return `Model request failed with HTTP ${status}: ${providerError.message}`;
  }
  return `Model request failed with HTTP ${status}.`;
}

function toProviderErrorDetails(
  providerError: ProviderErrorMetadata,
): Pick<ModelRuntimeErrorDetails, "providerCode" | "providerType"> {
  return {
    ...(providerError.code ? { providerCode: providerError.code } : {}),
    ...(providerError.type ? { providerType: providerError.type } : {}),
  };
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timeout);
      reject(
        new ModelRuntimeClientError(
          "aborted",
          "Model request was aborted.",
          false,
        ),
      );
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ModelRuntimeClientError(
      "aborted",
      "Model request was aborted.",
      false,
    );
  }
}

function sanitizeErrorMessage(message: string, apiKey: string): string {
  return apiKey ? message.replaceAll(apiKey, "[REDACTED_API_KEY]") : message;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAxiosError(error: unknown): error is AxiosError {
  return axios.isAxiosError(error);
}
