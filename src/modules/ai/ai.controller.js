'use strict';

const { asyncController } = require('../assessment/assessment.http');
const { getPublicAIConfigStatus, runGeminiSmokeTest } = require('./services/aiConfig.service');
const { sanitizeProviderError } = require('./errors/aiProvider.errors');

const getStatus = asyncController(async () => ({
  statusCode: 200,
  message: 'AI provider configuration status retrieved.',
  data: getPublicAIConfigStatus(),
}));

const smokeTest = asyncController(async () => {
  try {
    const result = await runGeminiSmokeTest();
    return { statusCode: 200, message: 'AI provider connectivity verified.', data: result };
  } catch (error) {
    const safeError = sanitizeProviderError(error);
    const response = safeError.toSafeJSON();
    const wrapped = new Error(response.message);
    const clientSafeStatusCode = safeError.statusCode && safeError.statusCode >= 400 && safeError.statusCode < 500
      ? safeError.statusCode
      : 503;
    wrapped.statusCode = [400, 401, 403, 404, 408, 409, 422, 429].includes(clientSafeStatusCode)
      ? clientSafeStatusCode
      : 503;
    wrapped.errors = { code: response.code, retryable: response.retryable };
    wrapped.statusCode = [400, 401, 403, 404, 408, 409, 422, 429].includes(wrapped.statusCode) ? wrapped.statusCode : 503;
    wrapped.origin = 'gemini';
    wrapped.operation = 'gemini_smoke_test';
    throw wrapped;
  }
});

module.exports = { getStatus, smokeTest };
