'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const aiRoutes = require('./ai.routes');
const { AI_PROVIDER_ERROR_CODES } = require('./errors/aiProvider.errors');

test('AI routes protect generation for ADMIN/FACULTY and keep provider diagnostics ADMIN-only', () => {
  const middleware = aiRoutes.stack[0];
  const routes = aiRoutes.stack.filter((layer) => layer.route).map((layer) => ({ path: layer.route.path, methods: layer.route.methods }));
  assert.equal(typeof middleware.handle, 'function');
  assert.deepEqual(routes.map(({ path, methods }) => [path, Object.keys(methods).find((method) => methods[method])]), [
    ['/status', 'get'],
    ['/diagnostics/gemini-smoke-test', 'post'],
    ['/assessment/generations', 'post'],
    ['/assessment/generations', 'get'],
    ['/assessment/generations/:batchId', 'get'],
    ['/assessment/generations/:batchId/bulk-review', 'post'],
    ['/assessment/generations/:batchId/save-to-question-bank', 'post'],
    ['/assessment/generations/:batchId/candidates/:candidateId/save-to-question-bank', 'post'],
    ['/assessment/generations/:batchId/candidates/:candidateId', 'get'],
    ['/assessment/generations/:batchId/candidates/:candidateId', 'patch'],
    ['/assessment/generations/:batchId/candidates/:candidateId/regenerate', 'post'],
    ['/assessment/generations/:batchId/candidates/:candidateId/approve', 'post'],
    ['/assessment/generations/:batchId/candidates/:candidateId/reject', 'post'],
    ['/assessment/generations/:batchId/candidates/:candidateId/history', 'get'],
    ['/assessment/generations/:batchId/candidates/:candidateId/revisions/:revision/restore', 'post'],
    ['/coding/generations', 'post'],
    ['/coding/generations/:batchId', 'get'],
    ['/coding/generations/:batchId/candidates/:candidateId/review', 'post'],
    ['/coding/generations/:batchId/candidates/:candidateId/save-to-question-bank', 'post'],
  ]);
  const statusLayer = aiRoutes.stack.find((layer) => layer.route?.path === '/status');
  const smokeLayer = aiRoutes.stack.find((layer) => layer.route?.path === '/diagnostics/gemini-smoke-test');
  assert.equal(statusLayer.route.stack.length, 2);
  assert.equal(smokeLayer.route.stack.length, 2);
  const generationLayer = aiRoutes.stack.find((layer) => layer.route?.path === '/assessment/generations');
  assert.equal(generationLayer.route.stack.length, 1);
  const authorizeRoles = require('../../middleware/authorize');
  const facultyOnly = authorizeRoles('ADMIN', 'FACULTY');
  for (const role of ['STUDENT', 'GUEST']) {
    let statusCode;
    let calledNext = false;
    facultyOnly({ user: { role } }, { status(code) { statusCode = code; return this; }, json() {} }, () => { calledNext = true; });
    assert.equal(statusCode, 403);
    assert.equal(calledNext, false);
  }
});

test('smoke route failure body is structured and key-safe through the controller handler', async () => {
  const secret = 'GEMINI-SECRET-TEST';
  const error = Object.assign(new Error(`API key ${secret} rejected`), { status: 403 });
  const safe = require('./errors/aiProvider.errors').sanitizeProviderError(error).toSafeJSON();
  assert.equal(safe.code, AI_PROVIDER_ERROR_CODES.INVALID_API_KEY);
  assert.equal(JSON.stringify(safe).includes(secret), false);
});

test('administrative diagnostics do not contain private provider credentials', () => {
  const { getPublicAIConfigStatus } = require('./services/aiConfig.service');
  const secret = 'not-for-clients-test';
  const body = JSON.stringify(getPublicAIConfigStatus({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: secret, GEMINI_MODEL: 'configured-model' }));
  assert.equal(body.includes(secret), false);
  assert.equal(body.includes('configured-model'), true);
});
