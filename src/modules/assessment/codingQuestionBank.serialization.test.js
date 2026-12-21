const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const test = require('node:test');
const prisma = require('../../config/database');
const codingQuestionBankController = require('./codingQuestionBank.controller');

const questionId = '2820bf95-1739-4a20-a3ee-2dbea5d1a4e5';
const largeContestId = 9007199254740993123n;
const admin = { id: '00000000-0000-4000-8000-000000000001', role: 'ADMIN' };
const faculty = { id: '00000000-0000-4000-8000-000000000002', role: 'FACULTY' };

function makeQuestion(overrides = {}) {
  return {
    id: questionId,
    slug: 'bigint-question',
    title: 'BigInt question',
    difficulty: 'MEDIUM',
    statement: 'A problem statement long enough for a coding question.',
    status: 'DRAFT',
    questionOrigin: 'IMPORTED',
    createdById: null,
    cfContestId: largeContestId,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    tags: [],
    source: null,
    versions: [{
      version: 1,
      snapshot: { external: { contestIds: [largeContestId] } },
    }],
    _count: { problems: 0, testCases: 2 },
    ...overrides,
  };
}

function stubMethod(t, delegate, name, implementation) {
  const original = delegate[name];
  delegate[name] = implementation;
  t.after(() => {
    delegate[name] = original;
  });
}

async function startControllerServer(t, actor) {
  const app = express();
  app.use((req, res, next) => {
    req.user = actor;
    next();
  });
  app.get('/api/v1/admin/coding-questions/:questionId', codingQuestionBankController.getQuestion);
  app.post('/api/v1/admin/coding-questions/:questionId/archive', codingQuestionBankController.archiveQuestion);

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('GET coding-question details serializes top-level and nested BigInts without exposing hidden tests', async (t) => {
  const sample = {
    id: 'sample',
    input: '1\n',
    expectedOutput: '1\n',
    isSample: true,
    metadata: { sourceCaseId: largeContestId },
  };
  const hidden = { id: 'hidden', input: 'secret input', expectedOutput: 'secret output', isSample: false };
  const question = makeQuestion({
    tags: [{ tag: { id: 'tag-id', name: 'Math', slug: 'math' } }],
    testCases: [sample, hidden],
  });

  stubMethod(t, prisma.codingQuestion, 'findFirst', async () => question);
  stubMethod(t, prisma.codingQuestionTestCase, 'findMany', async ({ where }) => (
    where.isSample ? [sample] : [sample, hidden]
  ));

  const baseUrl = await startControllerServer(t, admin);
  const response = await fetch(`${baseUrl}/api/v1/admin/coding-questions/${questionId}`);
  const rawBody = await response.text();
  const body = JSON.parse(rawBody);

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.data.question.cfContestId, largeContestId.toString());
  assert.deepEqual(body.data.question.versions[0].snapshot.external.contestIds, [largeContestId.toString()]);
  assert.equal(body.data.question.testCases[0].metadata.sourceCaseId, largeContestId.toString());
  assert.equal(body.data.question.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(body.data.question.testCases.length, 1);
  assert.equal(rawBody.includes('secret input'), false);
  assert.equal(rawBody.includes('secret output'), false);
});

test('GET coding-question details keeps public sample outputs and protects hidden testcases and solutions', async (t) => {
  const sample = {
    id: 'sample',
    input: '1\n',
    expectedOutput: '1\n',
    isSample: true,
    metadata: { sourceCaseId: largeContestId },
  };
  const hidden = { id: 'hidden', input: 'private input', expectedOutput: 'private output', isSample: false };
  const question = makeQuestion({
    status: 'READY',
    questionOrigin: 'MANUAL',
    createdById: faculty.id,
    referenceSolution: 'private solution',
    editorial: 'private editorial',
    testCases: [sample, hidden],
  });

  stubMethod(t, prisma.codingQuestion, 'findFirst', async () => question);
  stubMethod(t, prisma.codingQuestionTestCase, 'findMany', async () => [sample, hidden]);

  const baseUrl = await startControllerServer(t, faculty);
  const response = await fetch(`${baseUrl}/api/v1/admin/coding-questions/${questionId}`);
  const rawBody = await response.text();
  const body = JSON.parse(rawBody);

  assert.equal(response.status, 200);
  assert.equal(body.data.question.testCases.length, 1);
  assert.equal(body.data.question.testCases[0].metadata.sourceCaseId, largeContestId.toString());
  assert.equal(body.data.question.testCases[0].expectedOutput, '1\n');
  assert.equal(rawBody.includes('private input'), false);
  assert.equal(rawBody.includes('private output'), false);
  assert.equal(Object.hasOwn(body.data.question, 'referenceSolution'), false);
  assert.equal(Object.hasOwn(body.data.question, 'editorial'), false);
  assert.equal(rawBody.includes('private solution'), false);
  assert.equal(rawBody.includes('private editorial'), false);
});

test('POST archive persists the archived state and returns valid JSON with exact BigInt strings', async (t) => {
  let storedQuestion = makeQuestion();
  let updateCount = 0;
  stubMethod(t, prisma.codingQuestion, 'findUnique', async ({ where }) => (
    where.id === storedQuestion.id ? { ...storedQuestion } : null
  ));
  stubMethod(t, prisma.codingQuestion, 'update', async ({ data }) => {
    updateCount += 1;
    storedQuestion = { ...storedQuestion, ...data };
    return { ...storedQuestion };
  });

  const baseUrl = await startControllerServer(t, admin);
  const response = await fetch(`${baseUrl}/api/v1/admin/coding-questions/${questionId}/archive`, {
    method: 'POST',
  });
  const rawBody = await response.text();
  const body = JSON.parse(rawBody);

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.data.question.status, 'ARCHIVED');
  assert.equal(body.data.question.cfContestId, largeContestId.toString());
  assert.equal(storedQuestion.status, 'ARCHIVED');
  assert.equal(storedQuestion.cfContestId, largeContestId);
  assert.equal(updateCount, 1);

  const repeatedArchive = await fetch(`${baseUrl}/api/v1/admin/coding-questions/${questionId}/archive`, {
    method: 'POST',
  });
  assert.equal(repeatedArchive.status, 200);
  assert.equal((await repeatedArchive.json()).data.question.status, 'ARCHIVED');
  assert.equal(storedQuestion.status, 'ARCHIVED');
  assert.equal(updateCount, 2);
});

test('archive preserves not-found and admin-only authorization responses', async (t) => {
  let updateCount = 0;
  stubMethod(t, prisma.codingQuestion, 'findUnique', async () => null);
  stubMethod(t, prisma.codingQuestion, 'update', async () => {
    updateCount += 1;
    throw new Error('Unexpected database update');
  });

  const adminBaseUrl = await startControllerServer(t, admin);
  const missingResponse = await fetch(`${adminBaseUrl}/api/v1/admin/coding-questions/${questionId}/archive`, {
    method: 'POST',
  });
  const missingBody = await missingResponse.json();
  assert.equal(missingResponse.status, 404);
  assert.equal(missingBody.success, false);
  assert.equal(updateCount, 0);

  const facultyBaseUrl = await startControllerServer(t, faculty);
  const forbiddenResponse = await fetch(`${facultyBaseUrl}/api/v1/admin/coding-questions/${questionId}/archive`, {
    method: 'POST',
  });
  const forbiddenBody = await forbiddenResponse.json();
  assert.equal(forbiddenResponse.status, 403);
  assert.equal(forbiddenBody.success, false);
  assert.equal(updateCount, 0);
});
