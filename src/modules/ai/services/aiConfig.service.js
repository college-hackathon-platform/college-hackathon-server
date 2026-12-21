'use strict';

const { getAIConfigStatus, loadAIConfig } = require('../validators/aiConfig.validation');
const { createProvider } = require('./aiProvider.service');
const { AIProviderError, AI_PROVIDER_ERROR_CODES, sanitizeProviderError } = require('../errors/aiProvider.errors');

function getPublicAIConfigStatus(env = process.env) {
  return getAIConfigStatus(env);
}

async function runGeminiSmokeTest({ env = process.env, clientFactory } = {}) {
  if (env.NODE_ENV !== 'development') {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE);
  }
  const config = loadAIConfig(env, { requireProviderCredentials: true });
  if (config.provider !== 'gemini') {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE);
  }
  const provider = createProvider({ env, clientFactory });
  let result;
  try {
    result = await provider.smokeTest();
  } catch (error) {
    const safe = sanitizeProviderError(error);
    safe.origin = 'gemini';
    safe.operation = 'gemini_smoke_test';
    throw safe;
  }
  return Object.freeze({
    status: 'CONNECTED',
    provider: result.provider,
    model: result.model,
    durationMs: result.durationMs,
    requestId: result.requestId,
  });
}

module.exports = { getPublicAIConfigStatus, runGeminiSmokeTest };
