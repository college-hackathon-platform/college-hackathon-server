const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');
const test = require('node:test');
const studentRoutes = require('../student/student.routes');
const prisma = require('../../config/database');
const judge0 = require('../../services/judge0.service');
const codingSecurityService = require('./codingSecurity.service');
const {
  createExecutionAdmission,
  validateRunPayload,
  validateRunIdentifiers,
  validateSampleCases,
  runCustomCode,
} = require('./codingSubmission.service');

function withRunServiceMocks() {
  const originals = [];
  const calls = { batches: [], singles: [] };
  const contestId = '11111111-1111-4111-8111-111111111111';
  const problemId = '22222222-2222-4222-8222-222222222222';
  const now = new Date('2026-01-01T00:00:00.000Z');
  const sampleCases = [{ position: 1, input: 'sample input', expectedOutput: 'sample output' }];
  const contest = { allowedLanguages: ['python'] };
  const problem = {
    id: problemId,
    contestId,
    languages: ['python'],
    testCases: sampleCases,
    timeLimitMs: 2000,
    memoryLimitKb: 16384,
  };

  function stub(target, name, implementation) {
    originals.push({ target, name, original: target[name] });
    target[name] = implementation;
  }

  stub(prisma.codingProblem, 'findUnique', async () => problem);
  stub(prisma.codingContestParticipant, 'findUnique', async () => ({ startedAt: now }));
  stub(codingSecurityService, 'getContestAccess', async () => contest);
  stub(codingSecurityService, 'getDatabaseNow', async () => now);
  stub(codingSecurityService, 'assertStudentEligibility', async () => ({ registration: { status: 'APPROVED' } }));
  stub(codingSecurityService, 'assertContestExecutionWindow', () => {});
  stub(judge0, 'isConfiguredForExecution', () => true);
  stub(judge0, 'getConfiguredLanguages', () => ['python']);
  stub(judge0, 'runBatch', async (request) => {
    calls.batches.push(request);
    return request.testCases.map(() => ({
      passed: true,
      verdict: 'ACCEPTED',
      executionStatus: 'COMPLETED',
      stdout: 'sample output',
      stderr: '',
      compileOutput: '',
    }));
  });
  stub(judge0, 'runSingle', async (request) => {
    calls.singles.push(request);
    return {
      passed: true,
      verdict: 'ACCEPTED',
      executionStatus: 'COMPLETED',
      stdout: 'custom output',
      stderr: '',
      compileOutput: '',
    };
  });

  return {
    calls,
    contestId,
    problemId,
    run(payload) {
      return runCustomCode({ id: 'student-id', role: 'STUDENT' }, contestId, problemId, payload);
    },
    restore() {
      for (const { target, name, original } of originals.reverse()) target[name] = original;
    },
  };
}

test('Run payload validation requires non-empty bounded source and a canonical language', () => {
  assert.throws(() => validateRunPayload(null), { name: 'ZodError' });
  assert.throws(() => validateRunPayload({ sourceCode: '  ', language: 'python' }), { name: 'ZodError' });
  assert.throws(() => validateRunPayload({ sourceCode: 4, language: 'python' }), { name: 'ZodError' });
  assert.throws(() => validateRunPayload({ sourceCode: 'print(1)', language: 'brainfuck' }), { name: 'ZodError' });
  assert.throws(() => validateRunPayload({ sourceCode: 'x'.repeat(65537), language: 'python' }), { name: 'ZodError' });
});

test('Run identifiers must be valid UUIDs before any database or provider operation', () => {
  assert.throws(() => validateRunIdentifiers('invalid', 'also-invalid'), { name: 'ZodError' });
});

test('Run payload validation preserves explicit empty custom input but rejects invalid or oversized input', () => {
  const request = validateRunPayload({ sourceCode: 'print(input())', language: 'python', customInput: '' });
  assert.equal(request.customInput, '');
  assert.equal(Object.hasOwn(request, 'customInput'), true);
  assert.throws(() => validateRunPayload({ sourceCode: 'x', language: 'python', customInput: 2 }), { name: 'ZodError' });
  assert.throws(() => validateRunPayload({ sourceCode: 'x', language: 'python', customInput: 'x'.repeat(100001) }), { name: 'ZodError' });
  assert.equal(Object.hasOwn(validateRunPayload({ sourceCode: 'x', language: 'python' }), 'customInput'), false);
});

test('Run always executes public samples and runs custom input only when explicitly supplied', async () => {
  const mock = withRunServiceMocks();
  const sourceCode = 'print(input())';
  const language = 'python';
  try {
    const ordinaryRun = await mock.run({ sourceCode, language });
    assert.deepEqual(ordinaryRun.results.map((result) => result.type), ['sample']);
    assert.equal(mock.calls.singles.length, 0);

    const nonEmptyInputRun = await mock.run({ sourceCode, language, customInput: 'student input' });
    assert.deepEqual(nonEmptyInputRun.results.map((result) => result.type), ['sample', 'custom']);
    assert.equal(mock.calls.singles[0].stdin, 'student input');

    const explicitEmptyInputRun = await mock.run({ sourceCode, language, customInput: '' });
    assert.deepEqual(explicitEmptyInputRun.results.map((result) => result.type), ['sample', 'custom']);
    assert.equal(mock.calls.singles[1].stdin, '');
    assert.equal(mock.calls.batches.length, 3);
    assert.ok(mock.calls.batches.every((request) => request.testCases.length === 1));

    const runRoute = studentRoutes.stack.find((layer) => layer.route?.path === '/coding-contests/:contestId/problems/:problemId/run');
    const submitRoute = studentRoutes.stack.find((layer) => layer.route?.path === '/coding-contests/:contestId/problems/:problemId/submit');
    assert.ok(runRoute);
    assert.ok(submitRoute);
    assert.notEqual(runRoute.route.path, submitRoute.route.path);
  } finally {
    mock.restore();
  }
});

test('sample test cases are bounded by count, shape, and aggregate UTF-8 bytes', () => {
  assert.throws(() => validateSampleCases(Array(11).fill({ input: '', expectedOutput: '' })), { name: 'ZodError' });
  assert.throws(() => validateSampleCases([{ input: 'x'.repeat(100001), expectedOutput: '' }]), { name: 'ZodError' });
  assert.throws(() => validateSampleCases([{ input: 1, expectedOutput: '' }]), { name: 'ZodError' });
  assert.throws(() => validateSampleCases(Array(6).fill({ input: 'x'.repeat(50000), expectedOutput: 'x'.repeat(50000) })), { name: 'ZodError' });
  assert.equal(validateSampleCases([{ input: '', expectedOutput: '' }]).length, 1);
});

test('local execution admission enforces global capacity and releases permits exactly once', () => {
  const admission = createExecutionAdmission(1);
  const release = admission.acquire();
  assert.throws(() => admission.acquire(), { statusCode: 429 });
  release();
  release();
  assert.doesNotThrow(() => admission.acquire()());
});

test('student Run route rate limiter isolates users and returns retry-after when capped', async () => {
  const runRoute = studentRoutes.stack.find((layer) => layer.route?.path === '/coding-contests/:contestId/problems/:problemId/run');
  assert.ok(runRoute);
  const runLimiter = runRoute.route.stack[0].handle;
  const app = express();
  app.post('/run', (req, res, next) => {
    req.user = { id: req.get('x-test-student') };
    next();
  }, runLimiter, (req, res) => res.sendStatus(204));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const url = `http://127.0.0.1:${server.address().port}/run`;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(url, { method: 'POST', headers: { 'x-test-student': 'student-a' } });
      assert.equal(response.status, 204);
    }
    const limited = await fetch(url, { method: 'POST', headers: { 'x-test-student': 'student-a' } });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));
    const independent = await fetch(url, { method: 'POST', headers: { 'x-test-student': 'student-b' } });
    assert.equal(independent.status, 204);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});