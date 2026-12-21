'use strict';

const { AIProviderError, AI_PROVIDER_ERROR_CODES } = require('../errors/aiProvider.errors');

function utcDayStart(now) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function utcMonthStart(now) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

async function reserveGenerationQuota({
  prisma,
  batchId,
  userId,
  provider,
  model,
  requestedTokens,
  dailyLimit,
  monthlyLimit,
  now = new Date(),
} = {}) {
  if (!prisma?.$transaction || !batchId || !userId || !Number.isSafeInteger(requestedTokens) || requestedTokens < 1) {
    throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
  }
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      const startDay = utcDayStart(now);
      const startMonth = utcMonthStart(now);
      const usageRows = await tx.aIGenerationUsage.findMany({
        where: { userId, createdAt: { gte: startMonth } },
        select: { createdAt: true, totalTokens: true, reservedTokens: true, status: true },
      });
      const billableUsage = usageRows.filter((row) => ['RESERVED', 'SUCCEEDED'].includes(row.status));
      const usedToday = billableUsage.filter((row) => row.createdAt >= startDay)
        .reduce((sum, row) => sum + (row.totalTokens ?? row.reservedTokens ?? 0), 0);
      const usedMonth = billableUsage.reduce((sum, row) => sum + (row.totalTokens ?? row.reservedTokens ?? 0), 0);
      if (dailyLimit > 0 && usedToday + requestedTokens > dailyLimit) {
        const error = new Error('Your daily AI token allowance would be exceeded by this request.');
        error.statusCode = 429;
        error.code = 'AI_DAILY_QUOTA_EXCEEDED';
        throw error;
      }
      if (monthlyLimit > 0 && usedMonth + requestedTokens > monthlyLimit) {
        const error = new Error('Your monthly AI token allowance would be exceeded by this request.');
        error.statusCode = 429;
        error.code = 'AI_MONTHLY_QUOTA_EXCEEDED';
        throw error;
      }
      const latest = await tx.aIGenerationUsage.findFirst({
        where: { batchId },
        orderBy: { requestNumber: 'desc' },
        select: { requestNumber: true },
      });
      const requestNumber = (latest?.requestNumber || 0) + 1;
      const requestId = require('node:crypto').randomUUID();
      const reserved = await tx.aIGenerationUsage.create({
        data: {
          batchId,
          userId,
          provider,
          model,
          attemptNumber: 1,
          requestNumber,
          requestId,
          reservedTokens: requestedTokens,
          status: 'RESERVED',
        },
      });
      return { usage: reserved, requestNumber, requestId, reservedTokens: requestedTokens };
    }, { isolationLevel: 'Serializable', timeout: 10000 });
  } catch (error) {
    if (error.code === 'AI_DAILY_QUOTA_EXCEEDED' || error.code === 'AI_MONTHLY_QUOTA_EXCEEDED') throw error;
    if (error.code === 'P2034' || (error.code === 'P2010' && error.meta?.code === '40001')) {
      const conflict = new Error('AI usage changed concurrently. Retry this generation request.');
      conflict.statusCode = 409;
      conflict.code = 'AI_QUOTA_CONCURRENT_REQUEST';
      throw conflict;
    }
    throw error;
  }
}

async function settleGenerationQuota({ prisma, usageId, actualTokens, status, errorCategory = null, requestDurationMs = null } = {}) {
  if (!prisma?.aIGenerationUsage?.update || !usageId) throw new AIProviderError(AI_PROVIDER_ERROR_CODES.INVALID_CONFIGURATION);
  return prisma.aIGenerationUsage.update({
    where: { id: usageId },
    data: {
      status,
      inputTokens: null,
      outputTokens: null,
      totalTokens: Number.isSafeInteger(actualTokens) && actualTokens >= 0 ? actualTokens : null,
      reservedTokens: 0,
      errorCategory: errorCategory ? String(errorCategory).slice(0, 80) : null,
      requestDurationMs: Number.isSafeInteger(requestDurationMs) && requestDurationMs >= 0 ? requestDurationMs : null,
    },
  });
}

module.exports = { reserveGenerationQuota, settleGenerationQuota, utcDayStart, utcMonthStart };
