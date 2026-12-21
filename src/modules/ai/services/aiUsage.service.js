'use strict';

const { AIProviderError, AI_PROVIDER_ERROR_CODES } = require('../errors/aiProvider.errors');

function assertPositiveInteger(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
  }
}

function createProviderRequestId() {
  return require('node:crypto').randomUUID();
}

function normalizeTokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function recordProviderRequestUsage({
  prisma,
  batchId,
  userId,
  provider,
  model,
  attemptNumber,
  requestNumber,
  requestId = createProviderRequestId(),
  inputTokens = null,
  outputTokens = null,
  totalTokens = null,
  reservedTokens = 0,
  requestDurationMs = null,
  status,
  errorCategory = null,
  createdAt,
} = {}) {
  if (!prisma?.aIGenerationUsage?.upsert || !batchId || !userId
    || typeof provider !== 'string' || !provider.trim()
    || typeof model !== 'string' || !model.trim()
    || typeof requestId !== 'string' || !requestId.trim() || requestId.trim().length > 160
    || !['RESERVED', 'SUCCEEDED', 'FAILED', 'RATE_LIMITED', 'TIMED_OUT'].includes(status)) {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
  }
  assertPositiveInteger(attemptNumber);
  assertPositiveInteger(requestNumber);

  const requestData = {
    batchId,
    userId,
    provider: provider.trim(),
    model: model.trim(),
    inputTokens: normalizeTokenCount(inputTokens),
    outputTokens: normalizeTokenCount(outputTokens),
    totalTokens: normalizeTokenCount(totalTokens),
    reservedTokens: Number.isSafeInteger(reservedTokens) && reservedTokens >= 0 ? reservedTokens : 0,
    requestDurationMs: Number.isSafeInteger(requestDurationMs) && requestDurationMs >= 0
      ? requestDurationMs
      : null,
    attemptNumber,
    requestNumber,
    requestId: requestId.trim(),
    status,
    errorCategory: typeof errorCategory === 'string' && errorCategory.trim()
      ? errorCategory.trim().slice(0, 80)
      : null,
    ...(createdAt instanceof Date ? { createdAt } : {}),
  };

  // A stable requestId deduplicates persistence retries; requestNumber is an ordered per-batch sequence.
  // Every actual provider request gets its own identity, including retries within one attempt.
  return prisma.aIGenerationUsage.upsert({
    where: {
      batchId_requestId: { batchId, requestId: requestId.trim() },
    },
    create: requestData,
    update: {},
  });
}

module.exports = { createProviderRequestId, recordProviderRequestUsage };
