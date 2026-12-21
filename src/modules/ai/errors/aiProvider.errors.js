'use strict';

const AI_PROVIDER_ERROR_CODES = Object.freeze({
  CONFIGURATION_UNAVAILABLE: 'AI_CONFIGURATION_UNAVAILABLE',
  INVALID_CONFIGURATION: 'AI_INVALID_CONFIGURATION',
  INVALID_API_KEY: 'AI_INVALID_API_KEY',
  UNSUPPORTED_MODEL: 'AI_UNSUPPORTED_MODEL',
  RATE_LIMITED: 'AI_RATE_LIMITED',
  QUOTA_EXHAUSTED: 'AI_QUOTA_EXHAUSTED',
  TIMEOUT: 'AI_TIMEOUT',
  NETWORK_FAILURE: 'AI_NETWORK_FAILURE',
  PROVIDER_UNAVAILABLE: 'AI_PROVIDER_UNAVAILABLE',
  MALFORMED_RESPONSE: 'AI_MALFORMED_RESPONSE',
  EMPTY_RESPONSE: 'AI_EMPTY_RESPONSE',
  TRUNCATED_RESPONSE: 'AI_TRUNCATED_RESPONSE',
  UNSUPPORTED_STRUCTURED_OUTPUT: 'AI_UNSUPPORTED_STRUCTURED_OUTPUT',
});

const SAFE_MESSAGES = Object.freeze({
  [AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE]: 'AI provider configuration is unavailable.',
  [AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION]: 'AI provider configuration is invalid.',
  [AI_PROVIDER_ERROR_CODES.INVALID_API_KEY]: 'The AI provider rejected the configured API credentials.',
  [AI_PROVIDER_ERROR_CODES.UNSUPPORTED_MODEL]: 'The configured AI model is unavailable or unsupported for this request.',
  [AI_PROVIDER_ERROR_CODES.RATE_LIMITED]: 'The AI provider rate limit was reached. Please retry later.',
  [AI_PROVIDER_ERROR_CODES.QUOTA_EXHAUSTED]: 'The AI provider account quota is exhausted.',
  [AI_PROVIDER_ERROR_CODES.TIMEOUT]: 'The AI provider request timed out.',
  [AI_PROVIDER_ERROR_CODES.NETWORK_FAILURE]: 'The AI provider could not be reached because of a network error.',
  [AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE]: 'The AI provider is temporarily unavailable.',
  [AI_PROVIDER_ERROR_CODES.MALFORMED_RESPONSE]: 'The AI provider returned a malformed structured response.',
  [AI_PROVIDER_ERROR_CODES.EMPTY_RESPONSE]: 'The AI provider returned an empty response.',
  [AI_PROVIDER_ERROR_CODES.TRUNCATED_RESPONSE]: 'The AI provider response was truncated before completion.',
  [AI_PROVIDER_ERROR_CODES.UNSUPPORTED_STRUCTURED_OUTPUT]: 'The configured AI model does not support the requested structured output.',
});

class AIProviderError extends Error {
  constructor(code, { retryable = false, statusCode = null, retryAfterMs = null, cause = undefined } = {}) {
    super(SAFE_MESSAGES[code] || SAFE_MESSAGES[AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE], cause ? { cause } : undefined);
    this.name = 'AIProviderError';
    this.code = SAFE_MESSAGES[code] ? code : AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE;
    this.retryable = Boolean(retryable);
    this.statusCode = statusCode;
    this.retryAfterMs = Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? retryAfterMs : null;
  }

  toSafeJSON() {
    return { code: this.code, message: this.message, retryable: this.retryable };
  }
}

function sanitizeProviderError(error) {
  if (error instanceof AIProviderError) return error;

  const statusCode = Number(error?.status ?? error?.statusCode ?? error?.response?.status) || null;
  const text = `${error?.name || ''} ${error?.message || ''} ${error?.error?.status || ''} ${error?.error?.message || ''}`.toLowerCase();
  const structured = `${error?.message || ''} ${error?.error?.status || ''} ${error?.error?.message || ''}`.toLowerCase();
  let code = AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE;
  let retryable = false;

  if (statusCode === 401 || statusCode === 403 || /api key|api_key|unauthorized|permission denied|invalid_argument.*api key/.test(text)) {
    code = AI_PROVIDER_ERROR_CODES.INVALID_API_KEY;
  } else if (statusCode === 404 || /model.*(not found|unsupported|does not exist)|unsupported.*model|not found.*model/.test(text)) {
    code = AI_PROVIDER_ERROR_CODES.UNSUPPORTED_MODEL;
  } else if (statusCode === 429 || /rate.?limit|resource exhausted|too many requests|quota_exceeded/.test(text)) {
    code = /quota|billing|daily limit|resource_exhausted/.test(text)
      ? AI_PROVIDER_ERROR_CODES.QUOTA_EXHAUSTED
      : AI_PROVIDER_ERROR_CODES.RATE_LIMITED;
    retryable = code === AI_PROVIDER_ERROR_CODES.RATE_LIMITED;
  } else if (statusCode === 408 || /aborterror|timed out|timeout|deadline.{0,24}(expired|exceeded)|deadline expired/.test(text)) {
    code = AI_PROVIDER_ERROR_CODES.TIMEOUT;
    retryable = true;
  } else if ([500, 502, 503, 504].includes(statusCode)) {
    code = AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE;
    retryable = true;
  } else if ((statusCode === 400 || statusCode === 422)
    && /schema|structured|response.?mime|response.?schema|response_json_schema/.test(text)) {
    code = AI_PROVIDER_ERROR_CODES.UNSUPPORTED_STRUCTURED_OUTPUT;
  } else if (structured.includes('invalid_argument')
    && /schema|structured|response.?mime|response.?schema/.test(structured)) {
    code = AI_PROVIDER_ERROR_CODES.UNSUPPORTED_STRUCTURED_OUTPUT;
  } else if (/enotfound|econnreset|econnrefused|network|fetch failed|socket/.test(text)) {
    code = AI_PROVIDER_ERROR_CODES.NETWORK_FAILURE;
    retryable = true;
  }

  const retryHeader = error?.headers?.get?.('retry-after')
    ?? error?.response?.headers?.get?.('retry-after')
    ?? error?.headers?.['retry-after']
    ?? error?.headers?.['Retry-After']
    ?? error?.response?.headers?.['retry-after']
    ?? error?.response?.headers?.['Retry-After'];
  const retrySeconds = Number(retryHeader);
  const retryDate = retryHeader ? Date.parse(String(retryHeader)) : NaN;
  const retryAfterMs = Number.isFinite(retrySeconds) && retrySeconds >= 0
    ? Math.min(retrySeconds * 1000, 30000)
    : Number.isFinite(retryDate) ? Math.min(Math.max(retryDate - Date.now(), 0), 30000) : null;
  return new AIProviderError(code, { retryable, statusCode, retryAfterMs, cause: error });
}

module.exports = {
  AI_PROVIDER_ERROR_CODES,
  AIProviderError,
  sanitizeProviderError,
};
