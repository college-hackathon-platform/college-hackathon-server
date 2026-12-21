'use strict';

const { z } = require('zod');
const { AIProviderError, AI_PROVIDER_ERROR_CODES } = require('../errors/aiProvider.errors');

const positiveIntegerEnv = (env, name, fallback, min, max) => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(String(raw))) {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
  }
  return value;
};

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

const aiConfigSchema = z.object({
  provider: z.enum(['gemini', 'groq']),
  geminiApiKey: z.string().trim().max(512).refine((key) => !/[\u0000-\u001f\u007f]/.test(key)),
  geminiModel: z.string().trim().min(1).max(160).refine((model) => !/[\u0000-\u001f\u007f]/.test(model)),
  timeoutMs: z.number().int().min(1000).max(120000),
  maxOutputTokens: z.number().int().min(128).max(65536),
  maxQuestionsPerBatch: z.number().int().min(1).max(200),
  retryLimit: z.number().int().min(0).max(5),
  dailyQuotaTokens: z.number().int().min(0),
  monthlyQuotaTokens: z.number().int().min(0),
}).strict();

function loadAIConfig(env = process.env, { requireProviderCredentials = false } = {}) {
  let timeoutMs;
  let maxOutputTokens;
  let maxQuestionsPerBatch;
  let retryLimit;
  let dailyQuotaTokens;
  let monthlyQuotaTokens;
  try {
    timeoutMs = positiveIntegerEnv(env, 'AI_TIMEOUT_MS', 30000, 1000, 120000);
    maxOutputTokens = positiveIntegerEnv(env, 'AI_MAX_OUTPUT_TOKENS', 8192, 128, 65536);
    maxQuestionsPerBatch = positiveIntegerEnv(env, 'AI_MAX_QUESTIONS_PER_BATCH', 50, 1, 200);
    retryLimit = positiveIntegerEnv(env, 'AI_RETRY_LIMIT', 2, 0, 5);
    dailyQuotaTokens = positiveIntegerEnv(env, 'AI_DAILY_QUOTA_TOKENS', 100000, 0, 1000000);
    monthlyQuotaTokens = positiveIntegerEnv(env, 'AI_MONTHLY_QUOTA_TOKENS', 1000000, 0, 2000000);
  } catch {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
  }

  const parsed = aiConfigSchema.safeParse({
    provider: String(env.AI_PROVIDER || 'gemini').trim().toLowerCase(),
    geminiApiKey: String(env.GEMINI_API_KEY || '').trim(),
    geminiModel: String(env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim(),
    timeoutMs,
    maxOutputTokens,
    maxQuestionsPerBatch,
    retryLimit,
    dailyQuotaTokens,
    monthlyQuotaTokens,
  });

  if (!parsed.success) {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
  }

  const config = parsed.data;
  if (requireProviderCredentials && config.provider === 'gemini' && !config.geminiApiKey) {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE);
  }
  return Object.freeze(config);
}

function getAIConfigStatus(env = process.env) {
  try {
    const config = loadAIConfig(env);
    const credentialsAvailable = config.provider === 'gemini' && Boolean(config.geminiApiKey);
    const supportedProvider = config.provider === 'gemini';
    return Object.freeze({
      provider: config.provider,
      model: config.provider === 'gemini' ? config.geminiModel : null,
      configured: credentialsAvailable,
      available: supportedProvider && credentialsAvailable,
      status: credentialsAvailable ? 'CONFIGURED' : 'CONFIGURATION_UNAVAILABLE',
    });
  } catch (error) {
    return Object.freeze({
      provider: null,
      model: null,
      configured: false,
      available: false,
      status: error?.code === AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE
        ? 'CONFIGURATION_UNAVAILABLE'
        : 'INVALID_CONFIGURATION',
    });
  }
}

module.exports = { aiConfigSchema, DEFAULT_GEMINI_MODEL, getAIConfigStatus, loadAIConfig };
