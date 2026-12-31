import type { RealtimeErrorCode } from '../../../src/realtime-subtitles/contract';
import { classifyNetworkError } from '../network/errors';
import { HandshakeError } from './websocket';

export class RealtimeError extends Error {
  constructor(readonly code: RealtimeErrorCode, options?: ErrorOptions) { super(code, options); this.name = 'RealtimeError'; }
}

export interface ServiceFailure { code: RealtimeErrorCode; /** Trying again can help. */ retryable: boolean }

/** What the service's own error code and HTTP status mean for the user (Model Studio "错误码"). */
export function serviceFailure(provider: string, status = 0, message = ''): ServiceFailure {
  const is = (pattern: RegExp) => pattern.test(provider);
  if (is(/arrear|insufficient|quota.?exceeded|AllocationQuota|FreeTierOnly/i) || status === 402) return { code: 'balance', retryable: false };
  if (is(/throttl|rate.?limit|too.?many/i) || status === 429) return { code: 'rate_limited', retryable: true };
  if (is(/InvalidApiKey|invalid_api_key|unauthori[sz]ed/i) || status === 401) return { code: 'auth', retryable: false };
  if (is(/model.?(not.?found|not.?exist)|ModelNotFound/i) || status === 404) return { code: 'model_unavailable', retryable: false };
  if (is(/access.?denied|not.?authorized|forbidden|unpurchased/i) || status === 403) return { code: 'access_denied', retryable: false };
  // "request timeout after 23 seconds": nothing arrived for a while, a new task helps.
  if (is(/timeout/i) || /timeout/i.test(message) || status === 408) return { code: 'timeout', retryable: true };
  if (is(/invalid.?parameter|bad.?request|unsupported|data_?inspection/i) || status >= 400 && status < 500) return { code: 'rejected', retryable: false };
  return { code: 'server', retryable: true };
}

export function connectionFailure(error: unknown): ServiceFailure {
  if (error instanceof HandshakeError) return serviceFailure(error.code, error.status);
  const category = classifyNetworkError(error);
  return category === 'proxy_auth' || category === 'proxy_failed' ? { code: 'proxy', retryable: true } : { code: 'network', retryable: true };
}
