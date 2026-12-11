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
 * Environment variables required:
 *   JUDGE0_URL       — base URL of the Judge0 CE instance, e.g. http://localhost:2358
 *   JUDGE0_API_KEY   — optional API key (X-Auth-Token header)
 *
 * Language IDs are fetched from the live Judge0 instance on first use and
 * cached in memory. Do NOT hardcode IDs — they vary across Judge0 versions.
 */

const https = require('https');
const http = require('http');

const JUDGE0_URL = (process.env.JUDGE0_URL || '').replace(/\/$/, '');
const JUDGE0_API_KEY = process.env.JUDGE0_API_KEY || '';

// In-memory language ID cache: { [languageName]: id }
let languageCache = null;
let languageCacheAt = null;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

// Canonical language name → Judge0 language name fragment for matching
const LANGUAGE_ALIASES = {
  c: ['C (GCC'],
  cpp: ['C++ (GCC'],
  java: ['Java (OpenJDK'],
  python: ['Python (3'],
  javascript: ['JavaScript (Node'],
  csharp: ['C# (Mono'],
  go: ['Go ('],
};

function isAvailable() {
  return Boolean(JUDGE0_URL);
}

function buildHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (JUDGE0_API_KEY) headers['X-Auth-Token'] = JUDGE0_API_KEY;
  return headers;
}

function judge0Request(method, path, body) {
  return new Promise((resolve, reject) => {
    if (!JUDGE0_URL) {
      reject(new Error('JUDGE0_URL is not configured. Code execution is unavailable.'));
      return;
    }

    const url = new URL(JUDGE0_URL + path);
    const isHttps = url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const bodyStr = body ? JSON.stringify(body) : null;
    const headers = buildHeaders();
    if (bodyStr) headers['Content-Length'] = Buffer.byteLength(bodyStr);

    const options = {
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method,
      headers,
      timeout: 30000,
    };

    const req = lib.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Judge0 request timed out.'));
    });

    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function fetchLanguages() {
  const now = Date.now();
  if (languageCache && languageCacheAt && (now - languageCacheAt) < CACHE_TTL_MS) {
    return languageCache;
  }

  const response = await judge0Request('GET', '/languages', null);
  if (response.status !== 200 || !Array.isArray(response.body)) {
    throw new Error(`Failed to fetch Judge0 languages: HTTP ${response.status}`);
  }

  const cache = {};
  for (const lang of response.body) {
    cache[lang.id] = lang.name;
  }

  languageCache = cache;
  languageCacheAt = now;
  return cache;
}

async function resolveLanguageId(languageName) {
  const languages = await fetchLanguages();
  const aliases = LANGUAGE_ALIASES[languageName.toLowerCase()] || [languageName];

  for (const [id, name] of Object.entries(languages)) {
    for (const alias of aliases) {
      if (name.startsWith(alias)) {
        return Number(id);
      }
    }
  }

  throw new Error(`Language "${languageName}" is not available on this Judge0 instance.`);
}

async function getAvailableLanguages() {
  const languages = await fetchLanguages();
  const result = [];

  for (const [canonicalName, aliases] of Object.entries(LANGUAGE_ALIASES)) {
    for (const [id, name] of Object.entries(languages)) {
      for (const alias of aliases) {
        if (name.startsWith(alias)) {
          result.push({ id: Number(id), name, canonicalName });
          break;
        }
      }
    }
  }

  return result;
}

/**
 * Submit a single test case to Judge0 and wait for the result.
 * Uses the synchronous /submissions?wait=true endpoint.
 */
async function runSingle({ sourceCode, languageName, stdin, timeLimitMs, memoryLimitKb }) {
  const languageId = await resolveLanguageId(languageName);

  const payload = {
    source_code: Buffer.from(sourceCode).toString('base64'),
    language_id: languageId,
    stdin: stdin ? Buffer.from(stdin).toString('base64') : '',
    cpu_time_limit: Math.min((timeLimitMs || 2000) / 1000, 30),
    memory_limit: Math.min(memoryLimitKb || 262144, 524288),
    enable_per_process_and_thread_time_limit: false,
    enable_per_process_and_thread_memory_limit: false,
    max_file_size: 1024,
    max_processes_and_or_threads: 60,
    wall_time_limit: Math.min(((timeLimitMs || 2000) / 1000) * 3, 60),
  };

  const response = await judge0Request('POST', '/submissions?base64_encoded=true&wait=true', payload);

  if (response.status !== 200 && response.status !== 201) {
    throw new Error(`Judge0 submission failed: HTTP ${response.status}`);
  }

  return normalizeResult(response.body);
}

/**
 * Submit a batch of test cases to Judge0.
 * Returns an array of normalized results in the same order.
 */
async function runBatch({ sourceCode, languageName, testCases, timeLimitMs, memoryLimitKb }) {
  if (!testCases || testCases.length === 0) return [];

  const languageId = await resolveLanguageId(languageName);
  const cpuLimit = Math.min((timeLimitMs || 2000) / 1000, 30);
  const memLimit = Math.min(memoryLimitKb || 262144, 524288);

  const submissions = testCases.map((tc) => ({
    source_code: Buffer.from(sourceCode).toString('base64'),
    language_id: languageId,
    stdin: tc.input ? Buffer.from(tc.input).toString('base64') : '',
    expected_output: tc.expectedOutput ? Buffer.from(tc.expectedOutput).toString('base64') : '',
    cpu_time_limit: cpuLimit,
    memory_limit: memLimit,
    enable_per_process_and_thread_time_limit: false,
    enable_per_process_and_thread_memory_limit: false,
    max_file_size: 1024,
    max_processes_and_or_threads: 60,
    wall_time_limit: cpuLimit * 3,
  }));

  const submitResponse = await judge0Request('POST', '/submissions/batch?base64_encoded=true', { submissions });

  if (submitResponse.status !== 201 || !Array.isArray(submitResponse.body)) {
    throw new Error(`Judge0 batch submission failed: HTTP ${submitResponse.status}`);
  }

  const tokens = submitResponse.body.map((s) => s.token);

  // Poll until all complete
  const results = await pollBatch(tokens);
  return results.map(normalizeResult);
}

async function pollBatch(tokens, maxAttempts = 20, intervalMs = 1000) {
  const tokenStr = tokens.join(',');

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    await sleep(intervalMs);

    const response = await judge0Request(
      'GET',
      `/submissions/batch?tokens=${tokenStr}&base64_encoded=true&fields=token,status,stdout,stderr,compile_output,time,memory,status_id`,
      null,
    );

    if (response.status !== 200 || !response.body?.submissions) {
      throw new Error(`Judge0 batch poll failed: HTTP ${response.status}`);
    }

    const submissions = response.body.submissions;
    const allDone = submissions.every((s) => s.status?.id > 2);

    if (allDone) return submissions;
  }

  throw new Error('Judge0 batch execution timed out waiting for results.');
}

function normalizeResult(raw) {
  if (!raw) return { verdict: 'SYSTEM_ERROR', passed: false };

  const statusId = raw.status?.id || raw.status_id;
  const verdict = mapStatusToVerdict(statusId);

  const stdout = raw.stdout ? Buffer.from(raw.stdout, 'base64').toString('utf8') : '';
  const stderr = raw.stderr ? Buffer.from(raw.stderr, 'base64').toString('utf8') : '';
  const compileOutput = raw.compile_output ? Buffer.from(raw.compile_output, 'base64').toString('utf8') : '';

  return {
    verdict,
    passed: verdict === 'ACCEPTED',
    timeMs: raw.time ? Math.round(parseFloat(raw.time) * 1000) : null,
    memoryKb: raw.memory || null,
    stdout: stdout.slice(0, 10000),
    stderr: stderr.slice(0, 5000),
    compileOutput: compileOutput.slice(0, 5000),
    statusId,
    statusDescription: raw.status?.description || '',
  };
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
      if (statusId === 1 || statusId === 2) return 'QUEUED';
      return 'SYSTEM_ERROR';
  }
}

function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

module.exports = {
  isAvailable,
  runSingle,
  runBatch,
  resolveLanguageId,
  getAvailableLanguages,
  normalizeResult,
  mapStatusToVerdict,
};
