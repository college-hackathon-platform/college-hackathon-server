'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { AI_PROVIDER_ERROR_CODES } = require('../errors/aiProvider.errors');
const { getAIConfigStatus, loadAIConfig } = require('./aiConfig.validation');

const baseEnv = {
  AI_PROVIDER: 'gemini',
  GEMINI_API_KEY: 'server-test-key',
  GEMINI_MODEL: 'gemini-3.8-flash',
};

test('configuration supplies safe non-secret limits and preserves configured model', () => {
  const config = loadAIConfig({ ...baseEnv });
  assert.equal(config.provider, 'gemini');
  assert.equal(config.geminiModel, 'gemini-3.8-flash');
  assert.equal(config.timeoutMs, 30000);
  assert.equal(config.maxQuestionsPerBatch, 50);
  assert.equal(config.retryLimit, 2);
});

test('unsupported providers and malformed resource limits fail validation safely', () => {
  assert.throws(() => loadAIConfig({ ...baseEnv, AI_PROVIDER: 'unsupported' }), { code: AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION });
  assert.throws(() => loadAIConfig({ ...baseEnv, AI_TIMEOUT_MS: 'forever' }), { code: AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION });
  assert.equal(getAIConfigStatus({ ...baseEnv, AI_RETRY_LIMIT: '-1' }).status, 'INVALID_CONFIGURATION');
  assert.throws(() => loadAIConfig({ ...baseEnv, AI_DAILY_QUOTA_TOKENS: '1000001' }), { code: AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION });
});

test('missing credentials do not break app configuration but prevent provider use safely', () => {
  const env = { NODE_ENV: 'development', AI_PROVIDER: 'gemini', GEMINI_MODEL: 'gemini-3.8-flash' };
  assert.equal(getAIConfigStatus(env).status, 'CONFIGURATION_UNAVAILABLE');
  assert.throws(() => loadAIConfig(env, { requireProviderCredentials: true }), { code: AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE });
});

test('public config status never includes the API key', () => {
  const status = getAIConfigStatus({ ...baseEnv });
  assert.equal(status.available, true);
  assert.equal(JSON.stringify(status).includes(baseEnv.GEMINI_API_KEY), false);
});

test('supported Groq selection can be validated without silently claiming it is implemented', () => {
  assert.equal(loadAIConfig({ AI_PROVIDER: 'groq', GEMINI_API_KEY: '', GEMINI_MODEL: 'future-model' }).provider, 'groq');
  assert.equal(getAIConfigStatus({ AI_PROVIDER: 'groq', GEMINI_API_KEY: '' }).available, false);
});
