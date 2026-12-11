'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createProvider } = require('./aiProvider.service');
const { AI_PROVIDER_ERROR_CODES } = require('../errors/aiProvider.errors');

test('provider factory selects Gemini and supports injected SDK client factory', () => {
  const config = { AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'server-key', GEMINI_MODEL: 'configured-model' };
  const provider = createProvider({ env: config, clientFactory: (apiKey) => ({ apiKey, models: { generateContent: async () => ({ text: '{"ok":true}' }) } }) });
  assert.equal(provider.providerName, 'gemini');
  assert.equal(provider.defaultModel, 'configured-model');
});

test('provider factory reports missing credentials and does not silently switch providers', () => {
  assert.throws(() => createProvider({ env: { AI_PROVIDER: 'gemini', GEMINI_MODEL: 'configured-model' } }), {
    code: AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE,
  });
  assert.throws(() => createProvider({ env: { AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test', GEMINI_MODEL: 'configured-model', AI_TIMEOUT_MS: 'invalid' } }), {
    code: AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION,
  });
  assert.throws(() => createProvider({ env: { AI_PROVIDER: 'groq', GEMINI_API_KEY: '', GEMINI_MODEL: '' } }), {
    code: AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE,
  });
});
