/**
 * Judge0 CE integration service.
 *
 * IMPORTANT: This service communicates with an external Judge0 CE instance.
 * It must NEVER be called from within the Express request handler for official
 * submissions — those go through the BullMQ worker (codingJudge.worker.js).
 *
 * The Run endpoint (sample/custom input) may call this directly since it is
 * non-authoritative and does not affect scores.
 *
 * JUDGE0_URL, JUDGE0_ALLOWED_HOSTS, JUDGE0_API_KEY and JUDGE0_LANGUAGE_MAP are
 * backend-only settings. JUDGE0_SECURITY_VERIFIED is not an execution switch;
 * the centralized readiness module must be independently verified first.
 *
 * Execution remains disabled until provider setup and independent verification are complete.
 * The operator security-attestation flag alone never enables execution.
 */

const https = require('https');
const http = require('http');
const { isCodingExecutionAvailable } = require('./codingExecutionReadiness');
const { SUPPORTED_LANGUAGES } = require('../modules/assessment/codingLanguages');

const PROVIDER_REQUEST_TIMEOUT_MS = 8000;
const EXECUTION_DEADLINE_MS = 55000;
const MAX_PROVIDER_REQUEST_BYTES = 4 * 1024 * 1024;
const MAX_PROVIDER_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_POLL_ATTEMPTS = 100;
const POLL_INTERVAL_MS = 500;
const MAX_OUTPUT_LENGTHS = { stdout: 10000, stderr: 5000, compileOutput: 5000 };

function parseProviderConfiguration(env = process.env) {
  let url = null;
  try {
    if (env.JUDGE0_URL) url = new URL(env.JUDGE0_URL);
  } catch {
    url = null;
  }

  const allowedOrigins = new Set();
  for (const entry of String(env.JUDGE0_ALLOWED_HOSTS || '').split(',').map((item) => item.trim()).filter(Boolean)) {
    try {
      const allowedUrl = new URL(entry.includes('://') ? entry : `https://${entry}`);
      if (allowedUrl.protocol === 'https:'
        && !allowedUrl.username
        && !allowedUrl.password
        && !allowedUrl.search
        && !allowedUrl.hash
        && allowedUrl.pathname === '/'
        && !allowedUrl.hostname.includes('*')) {
        allowedOrigins.add(allowedUrl.origin);
      }
    } catch {
      // Invalid allowlist entries are ignored; an invalid/empty allowlist fails closed.
    }
  }
  const hostname = url?.hostname.toLowerCase() || '';
  const isLoopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
  const localDevelopmentHttp = ['development', 'test'].includes(env.NODE_ENV) && isLoopback && url?.protocol === 'http:';
  const transportSecure = url?.protocol === 'https:' || localDevelopmentHttp;
  const destinationAllowed = Boolean(url && (localDevelopmentHttp || allowedOrigins.has(url.origin)));
  const validUrl = Boolean(url && !url.username && !url.password && !url.search && !url.hash);
  const credentialsConfigured = Boolean(String(env.JUDGE0_API_KEY || '').trim());
  const securityAttested = env.JUDGE0_SECURITY_VERIFIED === 'true';
  let languageMap = {};

  try {
    const configuredMap = JSON.parse(env.JUDGE0_LANGUAGE_MAP || '{}');
    if (configuredMap && typeof configuredMap === 'object' && !Array.isArray(configuredMap)) {
      for (const [language, mapping] of Object.entries(configuredMap)) {
        if (SUPPORTED_LANGUAGES.includes(language)
          && Number.isSafeInteger(mapping?.id) && mapping.id > 0
          && typeof mapping.name === 'string' && mapping.name.trim()) {
          languageMap[language] = { id: mapping.id, name: mapping.name.trim() };
        }
      }
    }
  } catch {
    languageMap = {};
  }

  const languageMappingsConfigured = Object.keys(languageMap).length > 0;
  return {
    enabled: Boolean(validUrl && transportSecure && destinationAllowed && credentialsConfigured && securityAttested && languageMappingsConfigured && isCodingExecutionAvailable()),
    url: validUrl ? new URL(url.toString().replace(/\/$/, '')) : null,
    apiKey: credentialsConfigured ? String(env.JUDGE0_API_KEY).trim() : '',
    languageMap,
    configured: Boolean(url),
    transportSecure: Boolean(transportSecure),
    destinationAllowed,
    credentialsConfigured,
    securityAttested,
    languageMappingsConfigured,
  };
}

const PROVIDER_CONFIG = parseProviderConfiguration();
const providerState = { reachable: false, authenticated: false, checkedAt: null };

// In-memory provider language listing cache; configured IDs are rechecked by exact name.
let languageCache = null;
let languageCacheAt = null;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function isConfiguredForExecution() { return PROVIDER_CONFIG.enabled; }

function getConfiguredLanguages() {
  return PROVIDER_CONFIG.enabled ? Object.keys(PROVIDER_CONFIG.languageMap) : [];
}

function getProviderStatus() {
  return {
    configured: PROVIDER_CONFIG.configured,
    transportSecure: PROVIDER_CONFIG.transportSecure,
    destinationAllowed: PROVIDER_CONFIG.destinationAllowed,
    credentialsConfigured: PROVIDER_CONFIG.credentialsConfigured,
    securityAttested: PROVIDER_CONFIG.securityAttested,
    languageMappingsConfigured: PROVIDER_CONFIG.languageMappingsConfigured,
    enabled: PROVIDER_CONFIG.enabled,
    reachable: providerState.reachable,
    authenticated: providerState.authenticated,
    checkedAt: providerState.checkedAt,
  };
}

function buildHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (PROVIDER_CONFIG.apiKey) headers['X-Auth-Token'] = PROVIDER_CONFIG.apiKey;
  return headers;
}

function providerError(code, message = 'Code execution provider is unavailable.') {
  const error = new Error(message);
  error.name = 'Judge0ProviderError';
  error.origin = 'judge0';
  error.code = code;
  error.statusCode = 503;
  return error;
}

function collectBoundedResponse(response, maxBytes = MAX_PROVIDER_RESPONSE_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    const rejectOnce = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    response.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > maxBytes) {
        const error = providerError('JUDGE0_RESPONSE_TOO_LARGE');
        error.code = 'JUDGE0_RESPONSE_TOO_LARGE';
        response.destroy();
        rejectOnce(error);
        return;
      }
      chunks.push(buffer);
    });
    response.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, bytes));
    });
    response.on('error', () => rejectOnce(providerError('JUDGE0_RESPONSE_READ_FAILED')));
    response.on('aborted', () => rejectOnce(providerError('JUDGE0_RESPONSE_INCOMPLETE')));
  });
}

function judge0Request(method, path, body, { signal, timeoutMs = PROVIDER_REQUEST_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    if (!PROVIDER_CONFIG.enabled || !PROVIDER_CONFIG.url) {
      reject(providerError('JUDGE0_NOT_CONFIGURED'));
      return;
    }

    const url = new URL(`${PROVIDER_CONFIG.url.toString().replace(/\/$/, '')}${path}`);
    const isHttps = url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const bodyStr = body ? JSON.stringify(body) : null;
    if (bodyStr && Buffer.byteLength(bodyStr) > MAX_PROVIDER_REQUEST_BYTES) {
      reject(providerError('JUDGE0_REQUEST_TOO_LARGE'));
      return;
    }
    const headers = buildHeaders();
    if (bodyStr) headers['Content-Length'] = Buffer.byteLength(bodyStr);

    const options = {
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method,
      headers,
      timeout: timeoutMs,
      signal,
    };

    const req = lib.request(options, (res) => {
      const contentLength = Number(res.headers['content-length']);
      if (Number.isFinite(contentLength) && contentLength > MAX_PROVIDER_RESPONSE_BYTES) {
        res.destroy();
        reject(providerError('JUDGE0_RESPONSE_TOO_LARGE'));
        return;
      }

      collectBoundedResponse(res).then((buffer) => {
        let responseBody = null;
        try {
          responseBody = buffer.length ? JSON.parse(buffer.toString('utf8')) : null;
        } catch {
          throw providerError('JUDGE0_MALFORMED_RESPONSE');
        }

        const status = res.statusCode || 0;
        providerState.checkedAt = new Date().toISOString();
        providerState.reachable = true;
        if (status === 401 || status === 403) {
          providerState.authenticated = false;
          throw providerError('JUDGE0_AUTH_FAILED');
        }
        if (status >= 200 && status < 300 && path !== '/languages') providerState.authenticated = true;
        if (status < 200 || status >= 300) throw providerError('JUDGE0_REQUEST_FAILED');
        resolve({ status, body: responseBody });
      }).catch((error) => {
        reject(error?.origin === 'judge0' ? error : providerError('JUDGE0_RESPONSE_READ_FAILED'));
      });
    });

    let timedOut = false;
    req.on('error', () => reject(providerError(signal?.aborted || timedOut ? 'JUDGE0_TIMEOUT' : 'JUDGE0_CONNECTION_FAILED')));
    req.on('timeout', () => {
      timedOut = true;
      req.destroy();
    });

    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function fetchLanguages(context) {
  const now = Date.now();
  if (languageCache && languageCacheAt && (now - languageCacheAt) < CACHE_TTL_MS) {
    return languageCache;
  }

  const response = await judge0Request('GET', '/languages', null, context);
  if (!Array.isArray(response.body)) {
    throw providerError('JUDGE0_MALFORMED_LANGUAGE_LIST');
  }

  const cache = {};
  for (const lang of response.body) {
    if (Number.isSafeInteger(lang?.id) && lang.id > 0 && typeof lang.name === 'string') {
      cache[lang.id] = lang.name;
    }
  }

  languageCache = cache;
  languageCacheAt = Date.now();
  return cache;
}

async function resolveLanguageId(languageName, context) {
  const canonicalName = String(languageName || '').toLowerCase();
  const configured = PROVIDER_CONFIG.languageMap[canonicalName];
  if (!configured || !PROVIDER_CONFIG.enabled) throw providerError('JUDGE0_LANGUAGE_NOT_CONFIGURED');

  const languages = await fetchLanguages(context);
  if (languages[configured.id] !== configured.name) {
    throw providerError('JUDGE0_LANGUAGE_MAPPING_MISMATCH');
  }

  return configured.id;
}

async function getAvailableLanguages() {
  const languages = await fetchLanguages({ timeoutMs: 3000 });
  return Object.entries(PROVIDER_CONFIG.languageMap)
    .filter(([, mapping]) => languages[mapping.id] === mapping.name)
    .map(([canonicalName, mapping]) => ({ id: mapping.id, name: mapping.name, canonicalName }));
}

async function withExecutionDeadline(action, parentContext) {
  const now = Date.now();
  const parentDeadlineAt = Number.isFinite(parentContext?.deadlineAt) ? parentContext.deadlineAt : Number.POSITIVE_INFINITY;
  const deadlineAt = Math.min(parentDeadlineAt, now + EXECUTION_DEADLINE_MS);
  if (parentContext?.signal?.aborted || deadlineAt <= now) throw providerError('JUDGE0_EXECUTION_TIMEOUT');

  const controller = new AbortController();
  const abortFromParent = () => controller.abort();
  parentContext?.signal?.addEventListener('abort', abortFromParent, { once: true });
  const timer = setTimeout(() => controller.abort(), deadlineAt - now);
  try {
    return await action({ signal: controller.signal, deadlineAt });
  } catch (error) {
    if (controller.signal.aborted) throw providerError('JUDGE0_EXECUTION_TIMEOUT');
    throw error;
  } finally {
    clearTimeout(timer);
    parentContext?.signal?.removeEventListener('abort', abortFromParent);
  }
}

function executionLimits(timeLimitMs, memoryLimitKb) {
  const requestedCpuMs = Number.isFinite(Number(timeLimitMs)) && Number(timeLimitMs) > 0 ? Number(timeLimitMs) : 2000;
  const requestedMemoryKb = Number.isFinite(Number(memoryLimitKb)) && Number(memoryLimitKb) > 0 ? Number(memoryLimitKb) : 262144;
  const cpuSeconds = Math.min(Math.max(requestedCpuMs / 1000, 0.1), 30);
  return {
    cpu_time_limit: cpuSeconds,
    memory_limit: Math.min(Math.max(requestedMemoryKb, 16384), 524288),
    enable_per_process_and_thread_time_limit: true,
    enable_per_process_and_thread_memory_limit: true,
    max_file_size: 1024,
    max_processes_and_or_threads: 15,
    wall_time_limit: Math.min(cpuSeconds * 3, 45),
  };
}

/**
 * Submit a single test case to Judge0 and wait for the result.
 * Uses the synchronous /submissions?wait=true endpoint.
 */
async function runSingle({ sourceCode, languageName, stdin, timeLimitMs, memoryLimitKb, executionContext }) {
  return withExecutionDeadline(async (context) => {
    const languageId = await resolveLanguageId(languageName, context);
    const payload = {
      source_code: Buffer.from(sourceCode).toString('base64'),
      language_id: languageId,
      stdin: Buffer.from(stdin || '').toString('base64'),
      ...executionLimits(timeLimitMs, memoryLimitKb),
    };
    const response = await judge0Request('POST', '/submissions?base64_encoded=true&wait=true', payload, { ...context, timeoutMs: 40000 });
    return normalizeResult(response.body);
  }, executionContext);
}

/**
 * Submit a batch of test cases to Judge0.
 * Returns an array of normalized results in the same order.
 */
async function runBatch({ sourceCode, languageName, testCases, timeLimitMs, memoryLimitKb, executionContext }) {
  if (!testCases || testCases.length === 0) return [];
  if (testCases.length > 10) throw providerError('JUDGE0_BATCH_LIMIT_EXCEEDED');

  return withExecutionDeadline(async (context) => {
    const languageId = await resolveLanguageId(languageName, context);
    const limits = executionLimits(timeLimitMs, memoryLimitKb);
    const submissions = testCases.map((tc) => ({
      source_code: Buffer.from(sourceCode).toString('base64'),
      language_id: languageId,
      stdin: Buffer.from(tc.input || '').toString('base64'),
      expected_output: Buffer.from(tc.expectedOutput || '').toString('base64'),
      ...limits,
    }));
    const submitResponse = await judge0Request('POST', '/submissions/batch?base64_encoded=true', { submissions }, context);
    if (!Array.isArray(submitResponse.body) || submitResponse.body.length !== testCases.length) {
      throw providerError('JUDGE0_MALFORMED_BATCH_RESPONSE');
    }
    const tokens = submitResponse.body.map((submission) => submission?.token);
    if (tokens.some((token) => typeof token !== 'string' || !token) || new Set(tokens).size !== tokens.length) {
      throw providerError('JUDGE0_MALFORMED_BATCH_RESPONSE');
    }

    const results = await pollBatch(tokens, context);
    return results.map(normalizeResult);
  }, executionContext);
}

async function pollBatch(tokens, context) {
  const tokenStr = encodeURIComponent(tokens.join(','));

  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
    await sleep(POLL_INTERVAL_MS, context.signal);
    const response = await judge0Request(
      'GET',
      `/submissions/batch?tokens=${tokenStr}&base64_encoded=true&fields=token,status,stdout,stderr,compile_output,time,memory,status_id`,
      null,
      context,
    );
    const submissions = response.body?.submissions;
    if (!Array.isArray(submissions) || submissions.length !== tokens.length) {
      throw providerError('JUDGE0_MALFORMED_BATCH_RESPONSE');
    }
    const byToken = new Map(submissions.map((submission) => [submission?.token, submission]));
    const ordered = tokens.map((token) => byToken.get(token));
    if (ordered.some((submission) => !submission || !Number.isSafeInteger(submission.status?.id))) {
      throw providerError('JUDGE0_MALFORMED_BATCH_RESPONSE');
    }
    if (ordered.every((submission) => submission.status.id > 2)) return ordered;
  }

  throw providerError('JUDGE0_EXECUTION_TIMEOUT');
}

function normalizeResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw providerError('JUDGE0_MALFORMED_RESPONSE');
  const statusId = raw.status?.id ?? raw.status_id;
  if (!Number.isSafeInteger(statusId) || statusId < 1) throw providerError('JUDGE0_MALFORMED_RESPONSE');
  const verdict = mapStatusToVerdict(statusId);
  const stdout = decodeOutput(raw.stdout);
  const stderr = decodeOutput(raw.stderr);
  const compileOutput = decodeOutput(raw.compile_output);
  const normalizedStdout = stdout.slice(0, MAX_OUTPUT_LENGTHS.stdout);
  const normalizedStderr = stderr.slice(0, MAX_OUTPUT_LENGTHS.stderr);
  const normalizedCompileOutput = compileOutput.slice(0, MAX_OUTPUT_LENGTHS.compileOutput);
  const incomplete = statusId === 1 || statusId === 2;
  const time = Number.parseFloat(raw.time);
  const memory = Number(raw.memory);
  const stdoutTruncated = stdout.length > MAX_OUTPUT_LENGTHS.stdout;
  const stderrTruncated = stderr.length > MAX_OUTPUT_LENGTHS.stderr;
  const compileOutputTruncated = compileOutput.length > MAX_OUTPUT_LENGTHS.compileOutput;

  return {
    verdict,
    executionStatus: statusId === 1 ? 'QUEUED' : statusId === 2 ? 'RUNNING' : 'COMPLETED',
    passed: incomplete ? null : verdict === 'ACCEPTED',
    timeMs: Number.isFinite(time) ? Math.round(time * 1000) : null,
    memoryKb: Number.isFinite(memory) && memory >= 0 ? memory : null,
    stdout: normalizedStdout,
    stderr: normalizedStderr,
    compileOutput: normalizedCompileOutput,
    stdoutTruncated,
    stderrTruncated,
    compileOutputTruncated,
    outputTruncated: stdoutTruncated || stderrTruncated || compileOutputTruncated,
    statusId,
    statusDescription: typeof raw.status?.description === 'string' ? raw.status.description.slice(0, 100) : '',
  };
}

function decodeOutput(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw providerError('JUDGE0_MALFORMED_RESPONSE');
  }
  return Buffer.from(value, 'base64').toString('utf8');
}

function mapStatusToVerdict(statusId) {
  switch (statusId) {
    case 3: return 'ACCEPTED';
    case 4: return 'WRONG_ANSWER';
    case 5: return 'TIME_LIMIT_EXCEEDED';
    case 6: return 'COMPILATION_ERROR';
    case 11: return 'MEMORY_LIMIT_EXCEEDED';
    case 13: return 'SYSTEM_ERROR';
    case 14: return 'RUNTIME_ERROR';
    default:
      if (statusId >= 7 && statusId <= 12) return 'RUNTIME_ERROR';
      if (statusId === 1) return 'QUEUED';
      if (statusId === 2) return 'RUNNING';
      return 'SYSTEM_ERROR';
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(providerError('JUDGE0_EXECUTION_TIMEOUT'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(providerError('JUDGE0_EXECUTION_TIMEOUT'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

module.exports = {
  isConfiguredForExecution,
  getConfiguredLanguages,
  getProviderStatus,
  runSingle,
  runBatch,
  resolveLanguageId,
  getAvailableLanguages,
  normalizeResult,
  mapStatusToVerdict,
  parseProviderConfiguration,
  collectBoundedResponse,
};
