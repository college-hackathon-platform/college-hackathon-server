'use strict';

const { GoogleGenAI } = require('@google/genai');
const { AIProvider, normalizeProviderResult } = require('./aiProvider.interface');
const {
  AIProviderError,
  AI_PROVIDER_ERROR_CODES,
  sanitizeProviderError,
} = require('../errors/aiProvider.errors');

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRY_DELAY_MS = 30000;
const DEFAULT_RETRY_LIMIT = 3;
const MIN_RETRY_DELAY_MS = 500;
const MAX_RETRY_ATTEMPTS = 5;
const RETRY_BACKOFF_BASE_MS = 1000;

const JITTER_RATIO = 0.25;
// Keep the jittered backoff within the documented 0.8x–1.199x range.
const NON_RETRY_DELAY_RATIO = 0.8;
const RETRYABLE_ERROR_CODES = new Set([
  AI_PROVIDER_ERROR_CODES.TIMEOUT,
  AI_PROVIDER_ERROR_CODES.NETWORK_FAILURE,
  AI_PROVIDER_ERROR_CODES.RATE_LIMITED,
  AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE,
]);

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const target = name.toLowerCase();
  const key = Object.keys(headers).find((entry) => entry.toLowerCase() === target);
  return key ? headers[key] : null;
}

function retryAfterMs(error, now = Date.now()) {
  const value = error?.retryAfterMs ?? headerValue(error?.headers || error?.response?.headers, 'retry-after');
  if (value === null || value === undefined || value === '') return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  const date = Date.parse(String(value));
  return Number.isFinite(date) ? Math.min(Math.max(date - now, 0), MAX_RETRY_DELAY_MS) : null;
}

function calculateRetryDelay(attempt, error, { random = Math.random, now = Date.now } = {}) {
  const serverDelay = retryAfterMs(error, now());
  if (serverDelay !== null) {
    const unit = Math.min(Math.max(random(), 0), 0.999999);
    const jitter = serverDelay * JITTER_RATIO * unit;
    return Math.min(Math.ceil(serverDelay + jitter), MAX_RETRY_DELAY_MS);
  }
  // Exponential backoff with jitter: base * 2^attempt + jitter
  const baseDelay = RETRY_BACKOFF_BASE_MS * Math.pow(2, Math.min(attempt, 4));
  const cap = Math.min(baseDelay, MAX_RETRY_DELAY_MS);
  const unit = Math.min(Math.max(random(), 0), 0.999999);
  const jittered = Math.min(cap * (NON_RETRY_DELAY_RATIO + (2 * JITTER_RATIO * unit)), cap * 1.199);
  return Math.max(Math.floor(jittered), MIN_RETRY_DELAY_MS);
}

function retryDelayMs(attempt, error, { random = Math.random, now = Date.now } = {}) {
  return calculateRetryDelay(attempt, error, { random, now });
}

function shouldAllowRetry({ retryCount = 0 } = {}) {
  return retryCount < MAX_RETRY_ATTEMPTS;
}

class GeminiProvider extends AIProvider {
  constructor({ apiKey, defaultModel, timeoutMs = 30000, retryLimit = 3, clientFactory } = {}) {
    super('gemini');
    this.apiKey = String(apiKey || '').trim();
    this.defaultModel = String(defaultModel || '').trim();
    this.timeoutMs = timeoutMs;
    this.retryLimit = Math.min(Math.max(Number(retryLimit) || DEFAULT_RETRY_LIMIT, 0), MAX_RETRY_ATTEMPTS);
    this.clientFactory = clientFactory || ((key, timeout) => new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        timeout,
        retryOptions: {
          attempts: 1,
          httpStatusCodes: [],
        },
      },
    }));
    this.client = null;
    if (this.apiKey) {
      try {
        this.client = this.clientFactory(this.apiKey, this.timeoutMs);
      } catch {
        throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
      }
    }
  }

  async generateStructured({
    model = this.defaultModel,
    prompt,
    schema,
    maxOutputTokens = 8192,
    timeoutMs = this.timeoutMs,
    metadata = {},
    retryLimit = this.retryLimit,
    onAttempt,
    onFailure,
  } = {}) {
    if (!this.apiKey || !this.client) {
      throw new AIProviderError(AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE);
    }
    if (!model || typeof model !== 'string' || !model.trim()) {
      throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
    }
    if (typeof prompt !== 'string' || !prompt.trim() || !schema || typeof schema !== 'object') {
      throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
    }

    const requestModel = model.trim();
    const requestedOutputTokens = Number(maxOutputTokens);
    if (!Number.isSafeInteger(requestedOutputTokens) || requestedOutputTokens < 1) {
      throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
    }
    const boundedOutputTokens = Math.min(requestedOutputTokens, 65536);
    const boundedTimeout = Math.min(Math.max(Number(timeoutMs) || this.timeoutMs, 1000), 120000);
    const boundedRetries = Math.min(Math.max(Number(retryLimit) || this.retryLimit, 0), MAX_RETRY_ATTEMPTS);
    let lastError;
    const requestDeadline = Date.now() + boundedTimeout;

    for (let attempt = 0; attempt <= boundedRetries; attempt += 1) {
      const startedAt = Date.now();
      const attemptTimeoutMs = Math.max(1, requestDeadline - Date.now());
      if (onAttempt) await onAttempt({ attemptNumber: attempt + 1 });
      try {
        const response = await this.client.models.generateContent({
          model: requestModel,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseJsonSchema: schema,
            maxOutputTokens: boundedOutputTokens,
            automaticContinuation: false,
            thinkingConfig: undefined,
            abortSignal: AbortSignal.timeout(attemptTimeoutMs),
            httpOptions: {
              timeout: attemptTimeoutMs,
              retryOptions: { attempts: 1, httpStatusCodes: [] },
            },
          },
        });

        const candidate = response?.candidates?.[0];
        const finishStatus = candidate?.finishReason || null;
        const rawText = typeof response?.text === 'string' ? response.text.trim() : '';
        if (!rawText) {
          const finishReason = String(finishStatus || '').toUpperCase();
          const truncated = ['MAX_TOKENS', 'LENGTH'].includes(finishReason);
          throw new AIProviderError(
            truncated ? AI_PROVIDER_ERROR_CODES.TRUNCATED_RESPONSE : response?.promptFeedback?.blockReason
              ? AI_PROVIDER_ERROR_CODES.MALFORMED_RESPONSE
              : AI_PROVIDER_ERROR_CODES.EMPTY_RESPONSE,
          );
        }

        let content;
        try {
          content = JSON.parse(rawText);
        } catch (error) {
          const candidate = response?.candidates?.[0];
          const finishReason = String(candidate?.finishReason || '').toUpperCase();
          const truncated = finishReason === 'MAX_TOKENS' || finishReason === 'LENGTH'
            || /unexpected end|unterminated/i.test(error?.message || '');
          throw new AIProviderError(
            truncated ? AI_PROVIDER_ERROR_CODES.TRUNCATED_RESPONSE : AI_PROVIDER_ERROR_CODES.MALFORMED_RESPONSE,
            { cause: error },
          );
        }

        if (['MAX_TOKENS', 'LENGTH'].includes(String(finishStatus || '').toUpperCase())) {
          throw new AIProviderError(AI_PROVIDER_ERROR_CODES.TRUNCATED_RESPONSE);
        }

        const usage = response?.usageMetadata || {};
        return normalizeProviderResult({
          content,
          provider: this.providerName,
          model: response?.modelVersion || requestModel,
          inputTokens: usage.promptTokenCount,
          outputTokens: usage.candidatesTokenCount,
          totalTokens: usage.totalTokenCount,
          durationMs: Date.now() - startedAt,
          finishStatus,
          requestId: response?.responseId || response?.sdkHttpResponse?.headers?.['x-request-id'] || null,
        });
      } catch (error) {
        const safeError = sanitizeProviderError(error);
        lastError = safeError;
        const requestDurationMs = Date.now() - startedAt;
        if (onFailure) await onFailure({ attemptNumber: attempt + 1, error: safeError, requestDurationMs });
        const providerMessage = String(error?.error?.message || error?.message || '');
        const requestId = headerValue(error?.headers || error?.response?.headers, 'x-request-id')
          || headerValue(error?.headers || error?.response?.headers, 'request-id');
        console.error('[Gemini provider failure]', JSON.stringify({
          origin: 'gemini',
          operation: metadata.requestLabel || 'generate_structured',
          model: requestModel,
          statusCode: safeError.statusCode,
          errorCategory: safeError.code,
          providerStatus: String(error?.error?.status || '').slice(0, 80) || null,
          requestId: requestId ? String(requestId).slice(0, 160) : null,
          attempt: attempt + 1,
          message: providerMessage
            .replace(/(key|api_key|apikey)=\S+/gi, '$1=[REDACTED]')
            .replace(/AIza[\w-]{20,}/g, '[REDACTED]')
            .slice(0, 300),
        }));
        // Only retry transient errors, not authentication or validation failures
        const isTransientError = RETRYABLE_ERROR_CODES.has(safeError.code)
          || (safeError.statusCode && RETRYABLE_HTTP_STATUSES.has(safeError.statusCode));
        const isRetryable = isTransientError && (safeError.retryable || RETRYABLE_HTTP_STATUSES.has(safeError.statusCode)) && attempt < boundedRetries;
        if (!isRetryable) {
          throw safeError;
        }
        if (!shouldAllowRetry({ now: Date.now, retryCount: attempt })) {
          console.warn('[Gemini retry suppressed]', JSON.stringify({
            operation: metadata.requestLabel || 'generate_structured',
            model: requestModel,
            statusCode: safeError.statusCode,
            errorCategory: safeError.code,
            reason: 'max_attempts_exceeded',
          }));
          throw safeError;
        }
        const delay = calculateRetryDelay(attempt, error);
        if (Date.now() + delay >= requestDeadline) {
          throw new AIProviderError(AI_PROVIDER_ERROR_CODES.TIMEOUT, {
            retryable: true,
            statusCode: safeError.statusCode,
            cause: error,
          });
        }
        console.warn('[Gemini retry scheduled]', JSON.stringify({
          provider: 'gemini',
          operation: metadata.requestLabel || 'generate_structured',
          model: requestModel,
          statusCode: safeError.statusCode,
          errorCategory: safeError.code,
          attempt: attempt + 1,
          maxAttempts: boundedRetries + 1,
          delayMs: delay,
        }));
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, delay);
          timer.unref?.();
        });
      }
    }

    throw lastError || new AIProviderError(AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE);
  }

  async smokeTest() {
    return this.generateStructured({
      model: this.defaultModel,
      prompt: 'Return exactly this JSON object: {"ok":true}. This is a connectivity test; do not include any other content.',
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
        required: ['ok'],
        additionalProperties: false,
      },
      maxOutputTokens: 64,
      timeoutMs: this.timeoutMs,
      retryLimit: 0,
      metadata: { requestLabel: 'smoke_test' },
    }).then((result) => {
      if (result.content?.ok !== true) {
        throw new AIProviderError(AI_PROVIDER_ERROR_CODES.MALFORMED_RESPONSE);
      }
      return result;
    });
  }
}

module.exports = {
  GeminiProvider,
  RETRYABLE_HTTP_STATUSES,
  shouldAllowRetry,
  retryAfterMs,
  retryDelayMs,
  calculateRetryDelay,
};
