'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { GeminiProvider, retryAfterMs, retryDelayMs } = require('./gemini.provider');
const { AI_PROVIDER_ERROR_CODES } = require('../errors/aiProvider.errors');

const schema = {
  type: 'object',
  properties: { ok: { type: 'boolean' } },
  required: ['ok'],
  additionalProperties: false,
};

function stubClient(responses) {
  const calls = [];
  return {
    calls,
    client: {
      models: {
        async generateContent(request) {
          calls.push(request);
          const next = responses.shift();
          if (next instanceof Error) throw next;
          return next;
        },
      },
    },
  };
}

function response(text, fields = {}) {
  return { text, candidates: [{ finishReason: 'STOP' }], ...fields };
}

test('Gemini adapter uses verified SDK structured-output request and normalizes real usage fields', async () => {
  const stub = stubClient([response('{"ok":true}', {
    modelVersion: 'gemini-test-model',
    responseId: 'req-123',
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 6, totalTokenCount: 16 },
  })]);
  const provider = new GeminiProvider({ apiKey: 'server-key', defaultModel: 'gemini-test-model', clientFactory: () => stub.client });
  const result = await provider.generateStructured({ prompt: 'private prompt excluded from logs', schema, metadata: { requestLabel: 'unit_test' } });
  assert.deepEqual(result.content, { ok: true });
  assert.equal(result.provider, 'gemini');
  assert.equal(result.model, 'gemini-test-model');
  assert.deepEqual(result.usage, { inputTokens: 10, outputTokens: 6, totalTokens: 16 });
  assert.equal(result.requestId, 'req-123');
  assert.equal(stub.calls[0].config.responseMimeType, 'application/json');
  assert.equal(stub.calls[0].config.maxOutputTokens, 8192);
  assert.deepEqual(stub.calls[0].config.responseJsonSchema, schema);
  assert.equal(stub.calls[0].config.automaticContinuation, false);
  assert.equal(stub.calls[0].config.thinkingConfig, undefined);
  assert.ok(stub.calls[0].config.abortSignal instanceof AbortSignal);
  assert.equal(stub.calls[0].config.httpOptions.timeout, 30000);
  assert.equal(stub.calls[0].config.httpOptions.retryOptions.attempts, 1);
  assert.equal(stub.calls[0].config.store, undefined);
  assert.equal(stub.calls[0].config.labels, undefined);
});

test('per-request timeout is bounded consistently in both SDK timeout settings', async () => {
  const stub = stubClient([response('{"ok":true}')]);
  const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', timeoutMs: 30000, clientFactory: () => stub.client });
  await provider.generateStructured({ prompt: 'test', schema, timeoutMs: 45000 });
  assert.equal(stub.calls[0].config.httpOptions.timeout, 45000);
  assert.ok(stub.calls[0].config.abortSignal instanceof AbortSignal);
});

test('token counts remain null when Google does not provide them', async () => {
  const stub = stubClient([response('{"ok":true}')]);
  const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => stub.client });
  const result = await provider.generateStructured({ prompt: 'test', schema });
  assert.deepEqual(result.usage, { inputTokens: null, outputTokens: null, totalTokens: null });
});

test('invalid API credentials and unsupported model responses are categorized without retries', async () => {
  const auth = stubClient([Object.assign(new Error('key secret xyz unauthorized'), { status: 401 })]);
  const authProvider = new GeminiProvider({ apiKey: 'secret', defaultModel: 'model', clientFactory: () => auth.client });
  await assert.rejects(authProvider.generateStructured({ prompt: 'test', schema }), { code: AI_PROVIDER_ERROR_CODES.INVALID_API_KEY });
  assert.equal(auth.calls.length, 1);

  const model = stubClient([Object.assign(new Error('model not found'), { status: 404 })]);
  const modelProvider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => model.client });
  await assert.rejects(modelProvider.generateStructured({ prompt: 'test', schema }), { code: AI_PROVIDER_ERROR_CODES.UNSUPPORTED_MODEL });
  assert.equal(model.calls.length, 1);
});

test('429, 500, 502, 503, and 504 errors retry within configured bounds', async () => {
  for (const status of [429, 500, 502, 503, 504]) {
    const stub = stubClient([
      Object.assign(new Error(`temporary provider failure ${status}`), { status }),
      response('{"ok":true}'),
    ]);
    const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => stub.client, retryLimit: 1 });
    const result = await provider.generateStructured({ prompt: 'test', schema });
    assert.deepEqual(result.content, { ok: true }, `status ${status}`);
    assert.equal(stub.calls.length, 2, `status ${status}`);
  }
});

test('each retry receives only the remaining request timeout budget', async () => {
  const stub = stubClient([
    Object.assign(new Error('high demand'), { status: 503 }),
    response('{"ok":true}'),
  ]);
  const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => stub.client, retryLimit: 1 });
  await provider.generateStructured({ prompt: 'test', schema, timeoutMs: 5000 });
  assert.equal(stub.calls.length, 2);
  assert.ok(stub.calls[1].config.httpOptions.timeout < 5000);
});

test('transient retry exhaustion is bounded and reports the final provider status', async () => {
  const stub = stubClient([
    Object.assign(new Error('high demand'), { status: 503 }),
    Object.assign(new Error('deadline expired'), { status: 504 }),
    Object.assign(new Error('high demand'), { status: 503 }),
  ]);
  const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => stub.client, retryLimit: 2 });
  await assert.rejects(provider.generateStructured({ prompt: 'test', schema }), { code: AI_PROVIDER_ERROR_CODES.PROVIDER_UNAVAILABLE, retryable: true, statusCode: 503 });
  assert.equal(stub.calls.length, 3);
});

test('Retry-After delay consumes the request deadline without starting another provider attempt', async () => {
  const stub = stubClient([
    Object.assign(new Error('high demand'), { status: 503, headers: { 'retry-after': '1' } }),
  ]);
  const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => stub.client, retryLimit: 2 });
  await assert.rejects(provider.generateStructured({ prompt: 'test', schema, timeoutMs: 1000 }), {
    code: AI_PROVIDER_ERROR_CODES.TIMEOUT,
    retryable: true,
  });
  assert.equal(stub.calls.length, 1);
});

test('retry delay respects Retry-After, exponential backoff, jitter, and caps', () => {
  assert.equal(retryAfterMs({ headers: { 'Retry-After': '3' } }, 0), 3000);
  assert.equal(retryAfterMs({ response: { headers: new Headers({ 'retry-after': '2' }) } }, 0), 2000);
  assert.equal(retryDelayMs(1, { headers: { 'retry-after': '3' } }, { random: () => 0, now: () => 0 }), 3000);
  assert.equal(retryDelayMs(0, null, { random: () => 0, now: () => 0 }), 800);
  assert.equal(retryDelayMs(0, null, { random: () => 0.999, now: () => 0 }), 1199);
});

test('HTTP-date Retry-After headers are honored and bounded to the maximum delay', () => {
  const now = Date.parse('2026-12-13T12:00:00Z');
  assert.equal(retryAfterMs({ headers: { 'retry-after': 'Sun, 13 Dec 2026 12:00:05 GMT' } }, now), 5000);
  assert.equal(retryDelayMs(0, { headers: { 'retry-after': '90' } }, { random: () => 0, now: () => 0 }), 30000);
});

test('request timeout aborts the SDK request and normalizes to a typed retryable error', async () => {
  const stub = {
    calls: [],
    client: {
      models: {
        async generateContent(request) {
          stub.calls.push(request);
          return new Promise((_, reject) => {
            request.config.abortSignal.addEventListener('abort', () => reject(request.config.abortSignal.reason), { once: true });
          });
        },
      },
    },
  };
  const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => stub.client, retryLimit: 1 });
  await assert.rejects(provider.generateStructured({ prompt: 'test', schema, timeoutMs: 1000 }), {
    code: AI_PROVIDER_ERROR_CODES.TIMEOUT,
    retryable: true,
  });
  assert.equal(stub.calls.length, 1);
});

test('empty, malformed, and truncated responses are not retried', async () => {
  for (const [providerResponse, expectedCode] of [
    [response('{broken'), AI_PROVIDER_ERROR_CODES.MALFORMED_RESPONSE],
    [response('   '), AI_PROVIDER_ERROR_CODES.EMPTY_RESPONSE],
    [response('{"ok":', { candidates: [{ finishReason: 'MAX_TOKENS' }] }), AI_PROVIDER_ERROR_CODES.TRUNCATED_RESPONSE],
  ]) {
    const stub = stubClient([providerResponse]);
    const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => stub.client, retryLimit: 2 });
    await assert.rejects(provider.generateStructured({ prompt: 'test', schema }), { code: expectedCode });
    assert.equal(stub.calls.length, 1);
  }
});

test('connectivity test confirms the configured model and never stores fake output', async () => {
  const stub = stubClient([response('{"ok":true}', { usageMetadata: { totalTokenCount: 2 } })]);
  const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'configured-model', clientFactory: () => stub.client });
  const result = await provider.smokeTest();
  assert.equal(result.model, 'configured-model');
  assert.deepEqual(result.content, { ok: true });
  assert.equal(stub.calls[0].model, 'configured-model');
});
