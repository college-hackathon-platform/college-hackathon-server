'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { AI_PROVIDER_ERROR_CODES, AIProviderError, sanitizeProviderError } = require('./aiProvider.errors');

test('provider errors expose only safe messages and categorized JSON', () => {
  const secret = 'AIzaSy-secret-value';
  const error = sanitizeProviderError(Object.assign(new Error(`invalid api key ${secret}`), { status: 403 }));
  assert.equal(error.code, AI_PROVIDER_ERROR_CODES.INVALID_API_KEY);
  assert.equal(error.retryable, false);
  assert.equal(JSON.stringify(error.toSafeJSON()).includes(secret), false);
  assert.equal(error.message.includes(secret), false);
});

test('HTTP 429 is rate-limited unless the response indicates account quota exhaustion', () => {
  assert.equal(sanitizeProviderError({ status: 429, message: 'Too many requests' }).code, AI_PROVIDER_ERROR_CODES.RATE_LIMITED);
  assert.equal(sanitizeProviderError({ status: 429, message: 'Daily quota exhausted' }).code, AI_PROVIDER_ERROR_CODES.QUOTA_EXHAUSTED);
  assert.equal(sanitizeProviderError({ status: 429, message: 'Too many requests' }).retryable, true);
  assert.equal(sanitizeProviderError({ status: 429, message: 'Resource exhausted: quota exceeded' }).retryable, false);
});

test('missing and unrecognized provider failures are normalized without leaking provider text', () => {
  assert.ok(new AIProviderError(AI_PROVIDER_ERROR_CODES.CONFIGURATION_UNAVAILABLE));
  const error = sanitizeProviderError(Object.assign(new Error('internal stack details'), { status: 500 }));
  assert.equal(error.code, AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE);
  assert.equal(error.retryable, true);
  assert.equal(error.message.includes('internal stack'), false);
});

test('SDK errors with nested error payloads classify unavailable models and unsupported JSON schema', () => {
  assert.equal(sanitizeProviderError({ status: 404, error: { message: 'model not found' } }).code, AI_PROVIDER_ERROR_CODES.UNSUPPORTED_MODEL);
  assert.equal(sanitizeProviderError({ status: 400, error: { status: 'INVALID_ARGUMENT', message: 'responseJsonSchema unsupported' } }).code, AI_PROVIDER_ERROR_CODES.UNSUPPORTED_STRUCTURED_OUTPUT);
});

test('transient upstream status codes retry, but invalid requests and credentials do not', () => {
  for (const status of [500, 502, 503, 504]) {
    const error = sanitizeProviderError({ status, message: 'upstream unavailable' });
    assert.equal(error.code, AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE);
    assert.equal(error.retryable, true);
  }
  assert.equal(sanitizeProviderError({ status: 401, message: 'unauthorized' }).retryable, false);
  assert.equal(sanitizeProviderError({ status: 400, message: 'invalid request' }).retryable, false);
});

test('Gemini deadline-exceeded responses classify as retryable timeouts', () => {
  const error = sanitizeProviderError({ status: 504, error: { status: 'DEADLINE_EXCEEDED', message: 'Deadline expired before operation could complete.' } });
  assert.equal(error.code, AI_PROVIDER_ERROR_CODES.TIMEOUT);
  assert.equal(error.retryable, true);
});
