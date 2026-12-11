'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mapAiQuestionToBankPayload, saveCandidateToQuestionBank, saveBatchQuestionsToQuestionBank } = require('./aiQuestionBank.service');
const { createQuestionBankQuestionSchema } = require('../../assessment/question.validation');

function candidate(overrides = {}) {
  return {
    id: 'candidate-id',
    batchId: 'batch-id',
    currentRevision: 3,
    reviewedById: 'reviewer-id',
    reviewedAt: new Date('2026-01-01T00:00:00Z'),
    questionType: 'SINGLE_CHOICE',
    content: { prompt: 'Which structure is FIFO?', options: [{ text: 'Queue', isCorrect: true }, { text: 'Stack', isCorrect: false }], gradingMode: 'AUTOMATIC' },
    answerData: { correctOptionIndexes: [0] },
    explanation: 'A queue is FIFO.',
    difficulty: 'EASY',
    marks: 2,
    tags: ['data structures'],
    metadata: { subject: 'Computer Science', topic: 'Queues', subtopics: ['Operations'], language: 'English' },
    validationStatus: 'VALID',
    reviewStatus: 'APPROVED',
    savedAssessmentQuestionId: null,
    ...overrides,
  };
}

function savePrisma({ batch = { id: 'batch-id', targetQuestionBankId: 'bank-id', requirements: { explanationsRequired: true, tagsRequired: true } }, question = candidate(), saveResultId = 'bank-question-id' } = {}) {
  const savedQuestion = { id: saveResultId, questionBankId: 'bank-id' };
  const tx = {
    $queryRaw: async () => [],
    aIGenerationBatch: { findFirst: async () => batch, update: async () => ({}) },
    aIGeneratedQuestion: {
      findFirst: async () => question,
      updateMany: async () => ({ count: 1 }),
      count: async ({ where }) => where.savedAssessmentQuestionId ? 1 : 1,
    },
    questionBank: { findFirst: async () => ({ id: 'bank-id' }) },
    questionBankTag: { upsert: async ({ create }) => ({ id: create.slug }) },
    questionBankQuestion: { create: async ({ data }) => { tx.createdQuestion = data; return savedQuestion } },
    aIGeneratedQuestionRevision: { findFirst: async () => ({ id: 'revision-id' }) },
    aIQuestionReviewEvent: { create: async ({ data }) => { tx.reviewEvent = data } },
  };
  return {
    tx,
    prisma: { $transaction: async (work) => work(tx), aIGenerationBatch: { findFirst: async () => batch }, aIGeneratedQuestion: { findMany: async () => [{ id: question.id }] } },
  };
}

const admin = { id: 'admin-id', role: 'ADMIN' };

test('maps approved generated choices and preserves supported Question Bank fields', () => {
  const mapped = mapAiQuestionToBankPayload(candidate());
  assert.equal(createQuestionBankQuestionSchema.safeParse(mapped).success, true);
  assert.equal(mapped.prompt, 'Which structure is FIFO?');
  assert.equal(mapped.defaultMarks, 2);
  assert.equal(mapped.gradingMode, 'AUTOMATIC');
  assert.deepEqual(mapped.options, [{ text: 'Queue', isCorrect: true }, { text: 'Stack', isCorrect: false }]);
  assert.equal(mapped.subject, 'Computer Science');
  assert.equal(mapped.topic, 'Queues');
  assert.deepEqual(mapped.subtopics, ['Operations']);
  assert.deepEqual(mapped.tags, ['data structures']);
  assert.equal(mapped.explanation, 'A queue is FIFO.');
});

test('stores reference answers and criteria in the supported grader rubric field', () => {
  const mapped = mapAiQuestionToBankPayload(candidate({
    questionType: 'DESCRIPTIVE',
    content: { prompt: 'Explain complexity analysis for algorithms in general terms.', options: [], gradingMode: 'MANUAL' },
    answerData: { referenceAnswer: 'Growth rate describes resource use.', rubric: 'Award up to five points.', evaluationCriteria: ['Define complexity', 'Compare cases'] },
  }));
  assert.match(mapped.rubric, /Award up to five points/);
  assert.match(mapped.rubric, /Reference answer:[\s\S]*Growth rate/);
  assert.match(mapped.rubric, /Evaluation criteria:[\s\S]*Define complexity/);
});

test('maps automatic short answers with accepted answer options and matching fallback', () => {
  const mapped = mapAiQuestionToBankPayload(candidate({
    questionType: 'SHORT_ANSWER',
    content: { prompt: 'Name the primary key of a relational row.', options: [], gradingMode: 'AUTOMATIC' },
    answerData: { referenceAnswer: 'Primary key' },
  }));
  assert.equal(createQuestionBankQuestionSchema.safeParse(mapped).success, true);
  assert.equal(mapped.shortAnswerMatchMode, 'EXACT');
  assert.deepEqual(mapped.options, [{ text: 'Primary key', isCorrect: true }]);
});

test('rejects an invalid Question Bank mapping', () => {
  assert.throws(() => mapAiQuestionToBankPayload(candidate({ marks: 0 })), /greater than zero/);
});

test('maps validated boolean-correct options into the destination grading key', () => {
  const mapped = mapAiQuestionToBankPayload(candidate({
    questionType: 'TRUE_FALSE',
    content: { prompt: 'Stacks use last-in-first-out ordering.', options: [{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: true }], gradingMode: 'AUTOMATIC' },
    answerData: { correctAnswer: false },
  }));
  assert.equal(createQuestionBankQuestionSchema.safeParse(mapped).success, true);
  assert.deepEqual(mapped.options, [{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: true }]);
});

test('preserves explicit automatic short-answer matching mode and accepted answers', () => {
  const mapped = mapAiQuestionToBankPayload(candidate({
    questionType: 'SHORT_ANSWER',
    content: { prompt: 'Name a common HTTP method.', options: [{ text: 'GET', isCorrect: true }, { text: 'POST', isCorrect: true }], gradingMode: 'AUTOMATIC', shortAnswerMatchMode: 'CASE_INSENSITIVE' },
    answerData: { acceptedAnswers: ['GET', 'POST'] },
  }));
  assert.equal(createQuestionBankQuestionSchema.safeParse(mapped).success, true);
  assert.equal(mapped.shortAnswerMatchMode, 'CASE_INSENSITIVE');
  assert.deepEqual(mapped.options, [{ text: 'GET', isCorrect: true }, { text: 'POST', isCorrect: true }]);
});

test('rejects pending/rejected/invalid candidates and never reaches Question Bank creation', async () => {
  for (const override of [{ reviewStatus: 'PENDING' }, { reviewStatus: 'REJECTED' }, { validationStatus: 'INVALID' }]) {
    const { prisma, tx } = savePrisma({ question: candidate(override) });
    await assert.rejects(saveCandidateToQuestionBank({ actor: admin, batchId: 'batch-id', candidateId: 'candidate-id', prisma }));
    assert.equal(tx.createdQuestion, undefined);
  }
});

test('saves with one transaction, verifies DB approval, sets source reference, and returns existing record on retry', async () => {
  const { prisma, tx } = savePrisma();
  const result = await saveCandidateToQuestionBank({ actor: admin, batchId: 'batch-id', candidateId: 'candidate-id', prisma });
  assert.equal(result.status, 'SAVED');
  assert.equal(result.questionBankQuestionId, 'bank-question-id');
  assert.equal(tx.createdQuestion.prompt, 'Which structure is FIFO?');
  assert.equal(tx.reviewEvent.action, 'SAVED');
  const retry = await saveCandidateToQuestionBank({
    actor: admin,
    batchId: 'batch-id',
    candidateId: 'candidate-id',
    prisma: savePrisma({ question: candidate({ savedAssessmentQuestionId: 'bank-question-existing' }) }).prisma,
  });
  assert.equal(retry.status, 'ALREADY_SAVED');
  assert.equal(retry.questionBankQuestionId, 'bank-question-existing');
});

test('enforces faculty-owned batch and Question Bank checks', async () => {
  const { prisma } = savePrisma({ batch: null });
  await assert.rejects(saveCandidateToQuestionBank({ actor: { id: 'faculty-id', role: 'FACULTY' }, batchId: 'batch-id', candidateId: 'candidate-id', prisma }), /Generation batch not found/);
});

test('bulk save returns per-item status and accurate outcome counts', async () => {
  const { prisma } = savePrisma();
  const result = await saveBatchQuestionsToQuestionBank({ actor: admin, batchId: 'batch-id', candidateIds: ['candidate-id', 'candidate-id'], prisma });
  assert.deepEqual(result.summary, { requested: 1, saved: 1, alreadySaved: 0, failed: 0 });
  assert.equal(result.results[0].status, 'SAVED');
});
