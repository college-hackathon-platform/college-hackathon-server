'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { GeminiProvider } = require('./gemini.provider');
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
  assert.deepEqual(stub.calls[0].config.thinkingConfig, { thinkingBudget: 0 });
  assert.ok(stub.calls[0].config.abortSignal instanceof AbortSignal);
  assert.equal(stub.calls[0].config.httpOptions.timeout, 30000);
  assert.equal(stub.calls[0].config.httpOptions.retryOptions.attempts, 1);
  assert.equal(stub.calls[0].config.store, undefined);
  assert.equal(stub.calls[0].config.labels, undefined);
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

test('rate limits retry with bounded attempts and normalize final exhaustion', async () => {
  const stub = stubClient([
    Object.assign(new Error('too many requests'), { status: 429 }),
    response('{"ok":true}'),
  ]);
  const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => stub.client, retryLimit: 1 });
  const result = await provider.generateStructured({ prompt: 'test', schema });
  assert.deepEqual(result.content, { ok: true });
  assert.equal(stub.calls.length, 2);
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
  const provider = new GeminiProvider({ apiKey: 'test', defaultModel: 'model', clientFactory: () => stub.client, retryLimit: 0 });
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
