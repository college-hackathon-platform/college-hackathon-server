'use strict';

const { AIProviderError, AI_PROVIDER_ERROR_CODES } = require('../errors/aiProvider.errors');

class AIProvider {
  constructor(providerName) {
    if (new.target === AIProvider) {
      throw new TypeError('AIProvider is an abstract provider contract.');
    }
    this.providerName = providerName;
  }

  async generateStructured(_request) {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE);
  }
}

function normalizeTokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeProviderResult({ content, provider, model, inputTokens, outputTokens, totalTokens, durationMs, finishStatus, requestId }) {
  return Object.freeze({
    content,
    provider: String(provider),
    model: String(model),
    usage: Object.freeze({
      inputTokens: normalizeTokenCount(inputTokens),
      outputTokens: normalizeTokenCount(outputTokens),
      totalTokens: normalizeTokenCount(totalTokens),
    }),
    durationMs: Number.isFinite(durationMs) && durationMs >= 0 ? Math.round(durationMs) : null,
    finishStatus: finishStatus || null,
    requestId: requestId || null,
  });
}

module.exports = { AIProvider, normalizeProviderResult, normalizeTokenCount };
