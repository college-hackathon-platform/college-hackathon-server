'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { reserveGenerationQuota, settleGenerationQuota } = require('./aiQuota.service');

function fakePrisma(existingUsage = [], requestNumber = 0) {
  const state = { usage: [...existingUsage], requestNumber };
  const tx = {
    async $queryRaw() { },
    async $executeRaw() { return 1; },
    aIGenerationUsage: {
      async findMany() { return state.usage; },
      async findFirst() { return state.requestNumber ? { requestNumber: state.requestNumber } : null; },
      async create({ data }) { state.requestNumber = data.requestNumber; state.usage.push({ ...data, id: `usage-${data.requestNumber}`, createdAt: new Date('2026-01-01T00:00:00Z') }); return state.usage[state.usage.length - 1]; },
      async update({ where, data }) { const row = state.usage.find((item) => item.id === where.id); Object.assign(row, data); return row; },
    },
  };
  return { state, $transaction: async (fn) => fn(tx), aIGenerationUsage: tx.aIGenerationUsage };
}

const base = {
  batchId: 'batch-1', userId: 'user-1', provider: 'gemini', model: 'model',
  requestedTokens: 100, dailyLimit: 200, monthlyLimit: 500,
  now: new Date('2026-01-01T12:00:00Z'),
};

test('quota reserves tokens and assigns increasing per-batch request sequence', async () => {
  const prisma = fakePrisma([], 2);
  const reservation = await reserveGenerationQuota({ prisma, ...base });
  assert.equal(reservation.requestNumber, 3);
  assert.equal(reservation.usage.reservedTokens, 100);
  assert.equal(reservation.usage.status, 'RESERVED');
  assert.ok(reservation.requestId);
  assert.equal(reservation.usage.requestId, reservation.requestId);
});

test('daily and monthly quotas reject before creating reservation', async () => {
  const full = fakePrisma([{ createdAt: new Date('2026-01-01T08:00:00Z'), totalTokens: 120, reservedTokens: 0, status: 'SUCCEEDED' }]);
  await assert.rejects(reserveGenerationQuota({ prisma: full, ...base, dailyLimit: 150 }), { code: 'AI_DAILY_QUOTA_EXCEEDED' });
  await assert.rejects(reserveGenerationQuota({ prisma: full, ...base, dailyLimit: 0, monthlyLimit: 150 }), { code: 'AI_MONTHLY_QUOTA_EXCEEDED' });
  assert.equal(full.state.usage.length, 1);
});

test('successful request settles reservation against actual tokens', async () => {
  const prisma = fakePrisma();
  const reservation = await reserveGenerationQuota({ prisma, ...base });
  const settled = await settleGenerationQuota({ prisma, usageId: reservation.usage.id, actualTokens: 67, status: 'SUCCEEDED', requestDurationMs: 50 });
  assert.equal(settled.totalTokens, 67);
  assert.equal(settled.reservedTokens, 0);
  assert.equal(settled.status, 'SUCCEEDED');
});
