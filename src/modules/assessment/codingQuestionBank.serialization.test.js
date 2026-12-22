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

test('generated Prisma client schema includes Coding Question Bank fields, relations, and enums', () => {
  const { Prisma } = require('@prisma/client');
  const models = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
  const enums = new Map(Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));

  const codingQuestion = models.get('CodingQuestion');
  assert.ok(codingQuestion, 'CodingQuestion model must exist in generated Prisma client');
  const cqFields = new Set(codingQuestion.fields.map((f) => f.name));
  for (const field of [
    'questionOrigin',
    'datasetName',
    'sourcePlatform',
    'originalRating',
    'reviewStatus',
    'validationStatus',
    'rightsReviewStatus',
    'importBatchId',
    'reviewedAt',
    'importJob',
  ]) {
    assert.ok(cqFields.has(field), `CodingQuestion.${field} missing from generated Prisma client`);
  }

  const importJob = models.get('CodingImportJob');
  assert.ok(importJob, 'CodingImportJob model must exist in generated Prisma client');
  const ijFields = new Set(importJob.fields.map((f) => f.name));
  assert.ok(ijFields.has('questions'), 'CodingImportJob.questions relation missing from generated Prisma client');

  assert.deepEqual(enums.get('CodingQuestionOrigin'), ['MANUAL', 'IMPORTED']);
  assert.deepEqual(enums.get('CodingQuestionReviewStatus'), ['PENDING_REVIEW', 'APPROVED', 'REJECTED']);
  assert.ok(enums.get('ProblemDifficulty')?.includes('UNRATED'), 'ProblemDifficulty.UNRATED missing');
});

test('GET coding-questions, facets, statistics, and import-history return expected response contracts', async (t) => {
  const app = express();
  app.use((req, res, next) => {
    req.user = admin;
    next();
  });
  app.get('/api/v1/admin/coding-questions/statistics', codingQuestionBankController.getQuestionBankStats);
  app.get('/api/v1/admin/coding-questions/facets', codingQuestionBankController.getFacets);
  app.get('/api/v1/admin/coding-questions/import-history', codingQuestionBankController.getImportHistory);
  app.get('/api/v1/admin/coding-questions', codingQuestionBankController.listQuestions);

  stubMethod(t, prisma.codingQuestion, 'findMany', async ({ distinct }) => {
    if (distinct) return [{ sourcePlatform: 'codeforces' }];
    return [{
      id: questionId,
      slug: 'two-sum',
      title: 'Two Sum',
      difficulty: 'EASY',
      status: 'PUBLISHED',
      questionOrigin: 'IMPORTED',
      datasetName: 'demo-dataset',
      sourcePlatform: 'codeforces',
      originalRating: 800,
      reviewStatus: 'APPROVED',
      validationStatus: 'PASSED',
      rightsReviewStatus: 'APPROVED',
      createdById: admin.id,
      timeLimitMs: 2000,
      memoryLimitKb: 262144,
      supportedLanguages: ['python'],
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      tags: [{ tag: { id: 'tag-1', name: 'Arrays', slug: 'arrays' } }],
      source: { id: 'src-1', name: 'Demo', license: 'MIT', kind: 'LICENSED_DATASET' },
      _count: { testCases: 2, versions: 1, problems: 0 },
    }];
  });
  stubMethod(t, prisma.codingQuestion, 'count', async () => 1);
  stubMethod(t, prisma.codingQuestion, 'groupBy', async ({ by }) => {
    const key = by[0];
    const valueMap = {
      questionOrigin: 'IMPORTED',
      difficulty: 'EASY',
      status: 'PUBLISHED',
      reviewStatus: 'APPROVED',
    };
    return [{ [key]: valueMap[key], _count: { _all: 1 } }];
  });
  stubMethod(t, prisma.codingQuestionTestCase, 'groupBy', async () => [
    { questionId, isSample: true, _count: { _all: 1 } },
    { questionId, isSample: false, _count: { _all: 1 } },
  ]);
  stubMethod(t, prisma.codingQuestionTag, 'findMany', async () => [{ id: 'tag-1', name: 'Arrays', slug: 'arrays' }]);
  stubMethod(t, prisma.codingQuestionSource, 'findMany', async () => [{
    id: 'src-1',
    name: 'Demo',
    license: 'MIT',
    url: 'https://example.test',
    kind: 'LICENSED_DATASET',
    datasetVersion: '1.0',
  }]);
  stubMethod(t, prisma.codingImportJob, 'findMany', async () => [{
    id: 'job-1',
    format: 'JSON',
    status: 'COMPLETED',
    totalRecords: 1,
    importedCount: 1,
    skippedCount: 0,
    failedCount: 0,
    source: { id: 'src-1', name: 'Demo' },
    createdBy: { id: admin.id, name: 'Admin' },
    questions: [{ id: questionId, title: 'Two Sum', status: 'PUBLISHED', questionOrigin: 'IMPORTED' }],
    _count: { questions: 1 },
  }]);
  stubMethod(t, prisma.codingImportJob, 'count', async () => 1);

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const [listRes, facetsRes, statsRes, historyRes] = await Promise.all([
    fetch(`${baseUrl}/api/v1/admin/coding-questions`),
    fetch(`${baseUrl}/api/v1/admin/coding-questions/facets`),
    fetch(`${baseUrl}/api/v1/admin/coding-questions/statistics`),
    fetch(`${baseUrl}/api/v1/admin/coding-questions/import-history`),
  ]);

  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.data.items.length, 1);
  assert.equal(listBody.data.items[0].sourcePlatform, 'codeforces');
  assert.equal(listBody.data.items[0].contestEligible, true);

  assert.equal(facetsRes.status, 200);
  const facetsBody = await facetsRes.json();
  assert.deepEqual(facetsBody.data.facets.platforms, ['codeforces']);
  assert.equal(facetsBody.data.facets.tags.length, 1);
  assert.equal(facetsBody.data.facets.sources.length, 1);

  assert.equal(statsRes.status, 200);
  const statsBody = await statsRes.json();
  assert.equal(statsBody.data.stats.total, 1);
  assert.equal(statsBody.data.stats.imported, 1);
  assert.equal(statsBody.data.stats.easy, 1);
  assert.equal(statsBody.data.stats.published, 1);

  assert.equal(historyRes.status, 200);
  const historyBody = await historyRes.json();
  assert.equal(historyBody.data.items.length, 1);
  assert.equal(historyBody.data.items[0].questions[0].questionOrigin, 'IMPORTED');
});

test('GET coding-questions rejects invalid status, difficulty, and sourceKind filter enums with ZodError', async () => {
  const { listQuestions } = require('./codingQuestionBank.service');
  await assert.rejects(
    () => listQuestions(admin, { status: 'NOT_A_STATUS' }),
    (error) => error && error.name === 'ZodError',
  );
  await assert.rejects(
    () => listQuestions(admin, { difficulty: 'IMPOSSIBLE' }),
    (error) => error && error.name === 'ZodError',
  );
  await assert.rejects(
    () => listQuestions(admin, { sourceKind: 'SCRAPED' }),
    (error) => error && error.name === 'ZodError',
  );
});
