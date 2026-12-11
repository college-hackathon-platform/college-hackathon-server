'use strict';

const { loadAIConfig } = require('../validators/aiConfig.validation');
const { GeminiProvider } = require('../providers/gemini.provider');
const { AIProviderError, AI_PROVIDER_ERROR_CODES } = require('../errors/aiProvider.errors');

function createProvider({ env = process.env, clientFactory } = {}) {
  const config = loadAIConfig(env, { requireProviderCredentials: true });
  if (config.provider === 'gemini') {
    return new GeminiProvider({
      apiKey: config.geminiApiKey,
      defaultModel: config.geminiModel,
      timeoutMs: config.timeoutMs,
      retryLimit: config.retryLimit,
      clientFactory,
    });
  }
  throw new AIProviderError(AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE);
}

module.exports = { createProvider };
