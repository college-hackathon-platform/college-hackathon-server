const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const http = require('node:http');
const https = require('node:https');
const test = require('node:test');
const {
  collectBoundedResponse,
  normalizeResult,
  parseProviderConfiguration,
} = require('./judge0.service');

const secureConfig = {
  JUDGE0_URL: 'https://judge.example.test',
  JUDGE0_API_KEY: 'test-key',
  JUDGE0_ALLOWED_HOSTS: 'judge.example.test',
  JUDGE0_SECURITY_VERIFIED: 'true',
  JUDGE0_LANGUAGE_MAP: JSON.stringify({ python: { id: 90101, name: 'Test Python Fixture' } }),
  NODE_ENV: 'production',
};

function withMockedProvider(responses, envOverrides = {}) {
  const modulePath = require.resolve('./judge0.service');
  const cachedModule = require.cache[modulePath];
  const envKeys = ['JUDGE0_URL', 'JUDGE0_API_KEY', 'JUDGE0_ALLOWED_HOSTS', 'JUDGE0_SECURITY_VERIFIED', 'JUDGE0_LANGUAGE_MAP', 'NODE_ENV'];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const previousRequest = https.request;
  const previousHttpRequest = http.request;
  const requests = [];

  Object.assign(process.env, secureConfig, envOverrides);
  delete require.cache[modulePath];
  const client = require('./judge0.service');
  const request = (options, callback) => {
    const request = new EventEmitter();
    let requestBody = '';
    request.write = (chunk) => { requestBody += chunk.toString(); };
    request.destroy = () => { queueMicrotask(() => request.emit('error', new Error('mock socket closed'))); };
    request.end = () => {
      const next = responses.shift();
      requests.push({ options, body: requestBody });
      if (next?.timeout) {
        queueMicrotask(() => request.emit('timeout'));
        return;
      }
      const responseBody = next?.raw ?? JSON.stringify(next?.body ?? null);
      const response = Readable.from([Buffer.from(responseBody)]);
      response.statusCode = next?.status ?? 200;
      response.headers = next?.headers || {};
      callback(response);
    };
    return request;
  };
  https.request = request;
  http.request = request;

  return {
    client,
    requests,
    restore() {
      https.request = previousRequest;
      http.request = previousHttpRequest;
      delete require.cache[modulePath];
      if (cachedModule) require.cache[modulePath] = cachedModule;
      for (const key of envKeys) {
        if (previousEnv[key] === undefined) delete process.env[key];
        else process.env[key] = previousEnv[key];
      }
    },
  };
}

test('provider configuration fails closed without security attestation or host allowlist', () => {
  assert.equal(parseProviderConfiguration({ ...secureConfig, JUDGE0_SECURITY_VERIFIED: '' }).enabled, false);
  assert.equal(parseProviderConfiguration({ ...secureConfig, JUDGE0_ALLOWED_HOSTS: '' }).enabled, false);
  assert.equal(parseProviderConfiguration({ ...secureConfig, JUDGE0_URL: 'http://judge.example.test' }).enabled, false);
  assert.equal(parseProviderConfiguration({ ...secureConfig, JUDGE0_URL: 'http://localhost:2358', JUDGE0_ALLOWED_HOSTS: 'localhost', NODE_ENV: '' }).enabled, false);
});

test('provider configuration accepts only an allowlisted HTTPS endpoint and explicit runtime mappings', () => {
  const config = parseProviderConfiguration(secureConfig);
  assert.equal(config.enabled, true);
  assert.deepEqual(config.languageMap.python, { id: 90101, name: 'Test Python Fixture' });
  assert.equal(parseProviderConfiguration({ ...secureConfig, JUDGE0_URL: 'https://other.example.test' }).enabled, false);
});

test('provider allowlisting binds HTTPS scheme, normalized origin, hostname, and explicitly approved port', () => {
  const approvedCustomPort = parseProviderConfiguration({
    ...secureConfig,
    JUDGE0_URL: 'https://judge.example.test:8443',
    JUDGE0_ALLOWED_HOSTS: 'https://judge.example.test:8443',
  });
  assert.equal(approvedCustomPort.enabled, true);
  assert.equal(approvedCustomPort.url.port, '8443');

  const defaultPort = parseProviderConfiguration({
    ...secureConfig,
    JUDGE0_URL: 'https://judge.example.test:443',
    JUDGE0_ALLOWED_HOSTS: 'https://judge.example.test:443',
  });
  assert.equal(defaultPort.enabled, true);
  assert.equal(defaultPort.url.port, '');
  assert.equal(defaultPort.url.origin, 'https://judge.example.test');

  assert.equal(parseProviderConfiguration({ ...secureConfig, JUDGE0_URL: 'https://judge.example.test:8443' }).enabled, false);
  assert.equal(parseProviderConfiguration({ ...secureConfig, JUDGE0_URL: 'https://other.example.test' }).enabled, false);
});

test('provider configuration rejects unsafe URL forms and preserves only local development HTTP', () => {
  const rejectedUrls = [
    'http://judge.example.test',
    'ftp://judge.example.test',
    'https://user:password@judge.example.test',
    'https://judge.example.test?token=unexpected',
    'https://judge.example.test#unexpected',
  ];
  for (const JUDGE0_URL of rejectedUrls) {
    assert.equal(parseProviderConfiguration({ ...secureConfig, JUDGE0_URL }).enabled, false, JUDGE0_URL);
  }

  const localDevelopment = parseProviderConfiguration({
    ...secureConfig,
    JUDGE0_URL: 'http://localhost:2358',
    JUDGE0_ALLOWED_HOSTS: '',
    NODE_ENV: 'development',
  });
  assert.equal(localDevelopment.enabled, true);
  assert.equal(parseProviderConfiguration({
    ...secureConfig,
    JUDGE0_URL: 'http://localhost:2358',
    JUDGE0_ALLOWED_HOSTS: '',
    NODE_ENV: 'production',
  }).enabled, false);
});

test('provider request path sends credentials only to an approved origin', async () => {
  const approved = withMockedProvider([
    { body: [{ id: 90101, name: 'Test Python Fixture' }] },
  ], {
    JUDGE0_URL: 'https://judge.example.test:8443',
    JUDGE0_ALLOWED_HOSTS: 'https://judge.example.test:8443',
  });
  try {
    await approved.client.getAvailableLanguages();
    assert.equal(approved.requests.length, 1);
    assert.equal(approved.requests[0].options.hostname, 'judge.example.test');
    assert.equal(approved.requests[0].options.port, '8443');
    assert.equal(approved.requests[0].options.headers['X-Auth-Token'], 'test-key');
  } finally {
    approved.restore();
  }

  const rejectedUrls = [
    'https://judge.example.test:8443',
    'https://other.example.test',
    'http://judge.example.test',
    'ftp://judge.example.test',
    'https://user:password@judge.example.test',
    'https://judge.example.test?token=unexpected',
    'https://judge.example.test#unexpected',
  ];
  for (const JUDGE0_URL of rejectedUrls) {
    const rejected = withMockedProvider([], { JUDGE0_URL, JUDGE0_ALLOWED_HOSTS: 'judge.example.test' });
    try {
      await assert.rejects(rejected.client.getAvailableLanguages(), { code: 'JUDGE0_NOT_CONFIGURED' });
      assert.equal(rejected.requests.length, 0, `Unexpected request for ${JUDGE0_URL}`);
    } finally {
      rejected.restore();
    }
  }
});

test('permitted development loopback HTTP request retains its explicitly scoped configuration', async () => {
  const mock = withMockedProvider([
    { body: [{ id: 90101, name: 'Test Python Fixture' }] },
  ], {
    JUDGE0_URL: 'http://localhost:2358',
    JUDGE0_ALLOWED_HOSTS: '',
    NODE_ENV: 'test',
  });
  try {
    await mock.client.getAvailableLanguages();
    assert.equal(mock.requests.length, 1);
    assert.equal(mock.requests[0].options.hostname, 'localhost');
    assert.equal(mock.requests[0].options.port, '2358');
    assert.equal(mock.requests[0].options.headers['X-Auth-Token'], 'test-key');
  } finally {
    mock.restore();
  }
});

test('provider response collection rejects bodies over the configured byte bound', async () => {
  const response = Readable.from([Buffer.from('1234'), Buffer.from('5678')]);
  await assert.rejects(collectBoundedResponse(response, 6), { code: 'JUDGE0_RESPONSE_TOO_LARGE' });
});

test('result normalization does not turn incomplete statuses into failure or success', () => {
  const queued = normalizeResult({ status: { id: 2, description: 'Processing' } });
  assert.equal(queued.verdict, 'RUNNING');
  assert.equal(queued.passed, null);
  assert.throws(() => normalizeResult({ stdout: '' }), { code: 'JUDGE0_MALFORMED_RESPONSE' });
  assert.throws(() => normalizeResult({ status: { id: 3 }, stdout: '%%%=' }), { code: 'JUDGE0_MALFORMED_RESPONSE' });
  assert.equal(normalizeResult({ status: { id: 14 }, stdout: '', stderr: '', compile_output: '' }).verdict, 'RUNTIME_ERROR');
});

test('result normalization reports output truncation explicitly', () => {
  const normalized = normalizeResult({
    status: { id: 3, description: 'Accepted' },
    stdout: Buffer.from('x'.repeat(12000)).toString('base64'),
    stderr: '',
    compile_output: '',
  });
  assert.equal(normalized.stdout.length, 10000);
  assert.equal(normalized.stdoutTruncated, true);
  assert.equal(normalized.outputTruncated, true);
});

test('mocked provider executes a single input and applies bounded Judge0 parameters', async () => {
  const mock = withMockedProvider([
    { body: [{ id: 90101, name: 'Test Python Fixture' }] },
    { body: { status: { id: 3, description: 'Accepted' }, stdout: Buffer.from('ok').toString('base64'), stderr: '', compile_output: '', time: '0.01', memory: 1024 } },
  ]);
  try {
    const result = await mock.client.runSingle({ sourceCode: 'print(1)', languageName: 'python', stdin: '', timeLimitMs: 2000, memoryLimitKb: 262144 });
    assert.equal(result.executionStatus, 'COMPLETED');
    assert.equal(result.passed, true);
    assert.equal(result.stdout, 'ok');
    assert.deepEqual({
      configured: mock.client.getProviderStatus().configured,
      reachable: mock.client.getProviderStatus().reachable,
      authenticated: mock.client.getProviderStatus().authenticated,
    }, { configured: true, reachable: true, authenticated: true });
    const submission = JSON.parse(mock.requests[1].body);
    assert.equal(submission.stdin, '');
    assert.equal(submission.language_id, 90101);
    assert.equal(submission.max_processes_and_or_threads, 15);
    assert.equal(submission.enable_per_process_and_thread_time_limit, true);
    assert.equal(mock.requests[1].options.timeout, 40000);
  } finally {
    mock.restore();
  }
});

test('an expired Run-wide deadline prevents subsequent provider submissions', async () => {
  const mock = withMockedProvider([]);
  const controller = new AbortController();
  controller.abort();
  try {
    await assert.rejects(mock.client.runSingle({
      sourceCode: 'print(1)',
      languageName: 'python',
      stdin: '',
      executionContext: { signal: controller.signal, deadlineAt: Date.now() + 1000 },
    }), { code: 'JUDGE0_EXECUTION_TIMEOUT' });
    assert.equal(mock.requests.length, 0);
  } finally {
    mock.restore();
  }
});

test('mocked provider batch polling returns terminal results in token order', async () => {
  const mock = withMockedProvider([
    { body: [{ id: 90101, name: 'Test Python Fixture' }] },
    { status: 201, body: [{ token: 'fixture-token' }] },
    { body: { submissions: [{ token: 'fixture-token', status: { id: 2, description: 'Processing' } }] } },
    { body: { submissions: [{ token: 'fixture-token', status: { id: 6, description: 'Compilation Error' }, compile_output: Buffer.from('compile issue').toString('base64') }] } },
  ]);
  try {
    const [result] = await mock.client.runBatch({
      sourceCode: 'invalid fixture',
      languageName: 'python',
      testCases: [{ input: '', expectedOutput: '' }],
      timeLimitMs: 1000,
      memoryLimitKb: 16384,
    });
    assert.equal(result.executionStatus, 'COMPLETED');
    assert.equal(result.verdict, 'COMPILATION_ERROR');
    assert.equal(result.passed, false);
    assert.equal(result.compileOutput, 'compile issue');
  } finally {
    mock.restore();
  }
});

test('mocked provider authentication, outage, malformed response, and timeout fail with typed errors', async () => {
  const cases = [
    { responses: [{ status: 401, body: { message: 'secret provider details' } }], code: 'JUDGE0_AUTH_FAILED', operation: 'languages' },
    { responses: [{ status: 503, body: { message: 'secret provider details' } }], code: 'JUDGE0_REQUEST_FAILED', operation: 'languages' },
    { responses: [{ raw: '{malformed' }], code: 'JUDGE0_MALFORMED_RESPONSE', operation: 'languages' },
    { responses: [{ body: [{ id: 90101, name: 'Test Python Fixture' }] }, { timeout: true }], code: 'JUDGE0_TIMEOUT', operation: 'run' },
    { responses: [{ body: [{ id: 90101, name: 'Different Test Fixture' }] }], code: 'JUDGE0_LANGUAGE_MAPPING_MISMATCH', operation: 'run' },
  ];

  for (const scenario of cases) {
    const mock = withMockedProvider(scenario.responses);
    try {
      const execution = scenario.operation === 'languages'
        ? mock.client.getAvailableLanguages()
        : mock.client.runSingle({ sourceCode: 'print(1)', languageName: 'python', stdin: '' });
      await assert.rejects(execution, (error) => {
        assert.equal(error.code, scenario.code);
        assert.equal(error.origin, 'judge0');
        assert.equal(error.message.includes('secret provider details'), false);
        return true;
      });
    } finally {
      mock.restore();
    }
  }
});