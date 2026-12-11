'use strict';

const { GoogleGenAI } = require('@google/genai');
const { AIProvider, normalizeProviderResult } = require('./aiProvider.interface');
const {
  AIProviderError,
  AI_PROVIDER_ERROR_CODES,
  sanitizeProviderError,
} = require('../errors/aiProvider.errors');

class GeminiProvider extends AIProvider {
  constructor({ apiKey, defaultModel, timeoutMs = 30000, retryLimit = 2, clientFactory } = {}) {
    super('gemini');
    this.apiKey = String(apiKey || '').trim();
    this.defaultModel = String(defaultModel || '').trim();
    this.timeoutMs = timeoutMs;
    this.retryLimit = retryLimit;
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
    const boundedRetries = Math.min(Math.max(Number(retryLimit) || 0, 0), 5);
    let lastError;

    for (let attempt = 0; attempt <= boundedRetries; attempt += 1) {
      const startedAt = Date.now();
      try {
        const response = await this.client.models.generateContent({
          model: requestModel,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseJsonSchema: schema,
            maxOutputTokens: boundedOutputTokens,
            automaticContinuation: false,
            thinkingConfig: { thinkingBudget: 0 },
            abortSignal: AbortSignal.timeout(boundedTimeout),
            httpOptions: {
              timeout: boundedTimeout,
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
        if (safeError.code === AI_PROVIDER_ERROR_CODES.EMPTY_RESPONSE
          || safeError.code === AI_PROVIDER_ERROR_CODES.MALFORMED_RESPONSE
          || safeError.code === AI_PROVIDER_ERROR_CODES.TRUNCATED_RESPONSE
          || safeError.code === AI_PROVIDER_ERROR_CODES.UNSUPPORTED_STRUCTURED_OUTPUT) {
          throw safeError;
        }
        lastError = safeError;
        if (!safeError.retryable || attempt >= boundedRetries) throw safeError;
        await new Promise((resolve) => setTimeout(resolve, Math.min(250 * (2 ** attempt), 2000)));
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

module.exports = { GeminiProvider };
