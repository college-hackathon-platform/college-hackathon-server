'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  editCandidate,
  approveCandidate,
  rejectCandidate,
  bulkReviewCandidates,
  regenerateCandidate,
  getCandidateHistory,
  restoreCandidateRevision,
} = require('./aiReview.service');

const adminActor = { id: '11111111-1111-4111-8111-111111111111', role: 'ADMIN' };
const facultyActor = { id: '22222222-2222-4222-8222-222222222222', role: 'FACULTY' };
const otherFacultyActor = { id: '33333333-3333-4333-8333-333333333333', role: 'FACULTY' };
const studentActor = { id: '44444444-4444-4444-8444-444444444444', role: 'STUDENT' };

const BATCH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const Q1_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const Q2_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const Q3_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function makeFakePrisma({
  batchOwnerId = facultyActor.id,
  candidates = [],
  revisions = [],
  events = [],
  usages = [],
} = {}) {
  const state = {
    batch: {
      id: BATCH_ID,
      createdById: batchOwnerId,
      targetModule: 'ASSESSMENT',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      requirements: {
        requestedCount: 3,
        academicContext: { subject: 'Algorithms', topic: 'Sorting', subtopics: [], language: 'English' },
        typeDistribution: { SINGLE_CHOICE: 1, MULTIPLE_CHOICE: 1, TRUE_FALSE: 1 },
        difficulty: 'MEDIUM',
        marksPerQuestion: 2,
        explanationsRequired: true,
        tagsRequired: true,
      },
      generatedCount: candidates.length,
      validatedCount: candidates.filter((c) => c.validationStatus === 'VALID').length,
      approvedCount: candidates.filter((c) => c.reviewStatus === 'APPROVED').length,
      rejectedCount: candidates.filter((c) => c.reviewStatus === 'REJECTED').length,
    },
    candidates: candidates.map((c) => ({ ...c })),
    revisions: revisions.map((r) => ({ ...r })),
    events: events.map((e) => ({ ...e })),
    usages: usages.map((u) => ({ ...u })),
  };

  let idSeq = 100;
  const nextId = (prefix) => `${prefix}-${++idSeq}`;

  const client = {
    state,
    $queryRaw: async () => [],
    $executeRaw: async () => 1,
    $transaction: async (fn) => fn(client),
    aIGenerationBatch: {
      findFirst: async ({ where }) => {
        if (where.id && where.id !== state.batch.id) return null;
        if (where.createdById && where.createdById !== state.batch.createdById) return null;
        if (where.targetModule && where.targetModule !== state.batch.targetModule) return null;
        return { ...state.batch };
      },
      update: async ({ where, data }) => {
        if (where.id === state.batch.id) {
          Object.assign(state.batch, data);
        }
        return { ...state.batch };
      },
    },
    aIGeneratedQuestion: {
      findFirst: async ({ where, include }) => {
        const found = state.candidates.find((c) => c.id === where.id && (!where.batchId || c.batchId === where.batchId));
        if (!found) return null;
        if (include?.revisions) {
          const revs = state.revisions.filter((r) => r.questionId === found.id).sort((a, b) => b.revision - a.revision);
          return { ...found, revisions: include.revisions.take ? revs.slice(0, include.revisions.take) : revs };
        }
        return { ...found };
      },
      findUnique: async ({ where }) => {
        const found = state.candidates.find((c) => c.id === where.id);
        return found ? { ...found } : null;
      },
      findMany: async ({ where }) => {
        return state.candidates.filter((c) => {
          if (where.batchId && c.batchId !== where.batchId) return false;
          if (where.id?.in && !where.id.in.includes(c.id)) return false;
          if (where.id?.not && c.id === where.id.not) return false;
          return true;
        }).map((c) => {
          const revs = state.revisions.filter((r) => r.questionId === c.id).sort((a, b) => b.revision - a.revision);
          return { ...c, revisions: revs.slice(0, 1) };
        });
      },
      count: async ({ where }) => state.candidates.filter((c) => {
        if (where.batchId && c.batchId !== where.batchId) return false;
        if (where.validationStatus && c.validationStatus !== where.validationStatus) return false;
        if (where.reviewStatus && c.reviewStatus !== where.reviewStatus) return false;
        return true;
      }).length,
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const c of state.candidates) {
          if (where.id && c.id !== where.id) continue;
          if (where.currentRevision !== undefined && c.currentRevision !== where.currentRevision) continue;
          if (where.reviewStatus?.not && c.reviewStatus === where.reviewStatus.not) continue;
          Object.assign(c, data, { updatedAt: new Date() });
          count += 1;
        }
        return { count };
      },
      update: async ({ where, data }) => {
        const c = state.candidates.find((item) => item.id === where.id);
        Object.assign(c, data, { updatedAt: new Date() });
        return { ...c };
      },
    },
    aIGeneratedQuestionRevision: {
      findFirst: async ({ where }) => {
        return state.revisions.find((r) => r.questionId === where.questionId && r.revision === where.revision) || null;
      },
      findMany: async ({ where }) => {
        return state.revisions
          .filter((r) => r.questionId === where.questionId)
          .sort((a, b) => a.revision - b.revision)
          .map((r) => ({ ...r, changedBy: { id: r.changedById, name: 'Reviewer', role: 'FACULTY' } }));
      },
      create: async ({ data }) => {
        const created = { id: nextId('rev'), createdAt: new Date(), ...data };
        state.revisions.push(created);
        return created;
      },
    },
    aIQuestionReviewEvent: {
      findFirst: async ({ where }) => {
        return state.events.find((e) => {
          if (where.questionId && e.questionId !== where.questionId) return false;
          if (where.action && e.action !== where.action) return false;
          if (where.details?.path?.[0] === 'idempotencyKey') {
            return e.details?.idempotencyKey === where.details.equals;
          }
          return true;
        }) || null;
      },
      findMany: async ({ where }) => {
        return state.events
          .filter((e) => e.questionId === where.questionId)
          .sort((a, b) => a.createdAt - b.createdAt)
          .map((e) => ({ ...e, actor: { id: e.actorId, name: 'Reviewer', role: 'FACULTY' } }));
      },
      create: async ({ data }) => {
        const created = { id: nextId('evt'), createdAt: new Date(), ...data };
        state.events.push(created);
        return created;
      },
    },
    aIGenerationUsage: {
      findMany: async () => [],
      findFirst: async ({ where }) => {
        if (where?.batchId) {
          const list = state.usages.filter((u) => u.batchId === where.batchId).sort((a, b) => b.requestNumber - a.requestNumber);
          return list[0] || null;
        }
        return null;
      },
      aggregate: async () => ({ _sum: { totalTokens: 0, reservedTokens: 0 } }),
      create: async ({ data }) => {
        const created = { id: nextId('usage'), createdAt: new Date(), ...data };
        state.usages.push(created);
        return created;
      },
      upsert: async ({ where, create }) => {
        const existing = state.usages.find((u) => u.batchId === where.batchId_requestId?.batchId && u.requestId === where.batchId_requestId?.requestId);
        if (existing) return existing;
        const created = { id: nextId('usage'), createdAt: new Date(), ...create };
        state.usages.push(created);
        return created;
      },
      update: async ({ where, data }) => {
        const u = state.usages.find((item) => item.id === where.id);
        if (u) Object.assign(u, data);
        return u;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const u of state.usages) {
          if (u.batchId === where.batchId && u.requestId === where.requestId && u.status === where.status) {
            Object.assign(u, data);
            count += 1;
          }
        }
        return { count };
      },
    },
  };

  return client;
}

function baseCandidate(id, type = 'SINGLE_CHOICE', overrides = {}) {
  const defaults = {
    SINGLE_CHOICE: {
      content: {
        prompt: 'What is the worst-case time complexity of quicksort?',
        subject: 'Algorithms',
        topic: 'Sorting',
        options: [
          { position: 1, text: 'O(n log n)', isCorrect: false },
          { position: 2, text: 'O(n^2)', isCorrect: true },
        ],
      },
      answerData: { correctOptionIndexes: [1] },
    },
    MULTIPLE_CHOICE: {
      content: {
        prompt: 'Which sorting algorithms are stable?',
        subject: 'Algorithms',
        topic: 'Sorting',
        options: [
          { position: 1, text: 'Merge Sort', isCorrect: true },
          { position: 2, text: 'Insertion Sort', isCorrect: true },
          { position: 3, text: 'Heap Sort', isCorrect: false },
        ],
      },
      answerData: { correctOptionIndexes: [0, 1] },
    },
    TRUE_FALSE: {
      content: {
        prompt: 'Merge sort has O(n log n) worst-case time complexity.',
        subject: 'Algorithms',
        topic: 'Sorting',
        options: [
          { position: 1, text: 'True', isCorrect: true },
          { position: 2, text: 'False', isCorrect: false },
        ],
      },
      answerData: { correctAnswer: true },
    },
    SHORT_ANSWER: {
      content: {
        prompt: 'Name the divide-and-conquer sorting algorithm with O(n log n) worst-case.',
        subject: 'Algorithms',
        topic: 'Sorting',
        shortAnswerMatchMode: 'CASE_INSENSITIVE',
        options: [],
      },
      answerData: { referenceAnswer: 'Merge Sort' },
    },
    DESCRIPTIVE: {
      content: {
        prompt: 'Explain how quicksort partitions an array around a pivot element.',
        subject: 'Algorithms',
        topic: 'Sorting',
        options: [],
      },
      answerData: { referenceAnswer: 'Elements smaller than pivot go left; larger go right.', rubric: '2 marks for partition logic' },
    },
  }[type];

  return {
    id,
    batchId: BATCH_ID,
    ordinal: 1,
    targetModule: 'ASSESSMENT',
    questionType: type,
    content: defaults.content,
    answerData: defaults.answerData,
    explanation: 'Standard algorithmic analysis.',
    difficulty: 'MEDIUM',
    marks: 2,
    tags: ['algorithms', 'sorting'],
    metadata: { subject: 'Algorithms', topic: 'Sorting', subtopics: [], language: 'English', tags: ['algorithms', 'sorting'] },
    validationStatus: 'VALID',
    validationErrors: null,
    reviewStatus: 'PENDING',
    reviewedById: null,
    reviewedAt: null,
    savedAt: null,
    currentRevision: 1,
    createdAt: new Date('2026-12-08T10:00:00Z'),
    updatedAt: new Date('2026-12-08T10:00:00Z'),
    ...overrides,
  };
}

test('authorization: faculty can edit own, admin can edit any, other faculty and student are blocked', async () => {
  const c1 = baseCandidate(Q1_ID, 'SINGLE_CHOICE');
  const prisma = makeFakePrisma({
    batchOwnerId: facultyActor.id,
    candidates: [c1],
    revisions: [{ id: 'rev-1', questionId: Q1_ID, revision: 1, content: c1.content, answerData: c1.answerData, explanation: c1.explanation, difficulty: c1.difficulty, marks: c1.marks, tags: c1.tags, metadata: c1.metadata, changedById: facultyActor.id, changeReason: 'Initial', createdAt: new Date() }],
  });

  await assert.rejects(
    () => editCandidate({ actor: studentActor, batchId: BATCH_ID, candidateId: Q1_ID, payload: { prompt: 'Updated question text here', expectedRevision: 1 }, prisma }),
    (err) => err.statusCode === 403 && err.code === 'AI_FORBIDDEN',
  );

  await assert.rejects(
    () => editCandidate({ actor: otherFacultyActor, batchId: BATCH_ID, candidateId: Q1_ID, payload: { prompt: 'Updated question text here', expectedRevision: 1 }, prisma }),
    (err) => err.statusCode === 404 && err.code === 'AI_BATCH_NOT_FOUND',
  );

  const editedByFaculty = await editCandidate({
    actor: facultyActor,
    batchId: BATCH_ID,
    candidateId: Q1_ID,
    payload: { prompt: 'What is the worst-case runtime of quicksort?', expectedRevision: 1 },
    prisma,
  });
  assert.equal(editedByFaculty.currentRevision, 2);

  const editedByAdmin = await editCandidate({
    actor: adminActor,
    batchId: BATCH_ID,
    candidateId: Q1_ID,
    payload: { prompt: 'What is the worst-case complexity of quicksort?', expectedRevision: 2 },
    prisma,
  });
  assert.equal(editedByAdmin.currentRevision, 3);
});

test('all five question types edit and validate properly, and invalid edits are rejected', async () => {
  for (const type of ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE', 'SHORT_ANSWER', 'DESCRIPTIVE']) {
    const cand = baseCandidate(Q1_ID, type);
    const prisma = makeFakePrisma({
      candidates: [cand],
      revisions: [{ id: 'rev-1', questionId: Q1_ID, revision: 1, content: cand.content, answerData: cand.answerData, explanation: cand.explanation, difficulty: cand.difficulty, marks: cand.marks, tags: cand.tags, metadata: cand.metadata, changedById: facultyActor.id, changeReason: 'Initial', createdAt: new Date() }],
    });

    const patch = {
      prompt: `Updated ${type} question statement with enough length`,
      expectedRevision: 1,
      ...(type === 'TRUE_FALSE' ? { answerData: { correctAnswer: false } } : {}),
      ...(type === 'SHORT_ANSWER' ? { shortAnswerMatchMode: 'EXACT', answerData: { referenceAnswer: 'Timsort' } } : {}),
      ...(type === 'DESCRIPTIVE' ? { answerData: { referenceAnswer: 'Updated reference', rubric: 'Updated rubric' } } : {}),
    };
    const updated = await editCandidate({ actor: facultyActor, batchId: BATCH_ID, candidateId: Q1_ID, payload: patch, prisma });
    assert.equal(updated.currentRevision, 2);
    assert.equal(updated.validationStatus, 'VALID');
  }

  // Invalid edit (too short prompt / missing correct option) is rejected with 422 and preserves revision 1
  const single = baseCandidate(Q1_ID, 'SINGLE_CHOICE');
  const prismaInvalid = makeFakePrisma({ candidates: [single] });
  await assert.rejects(
    () => editCandidate({
      actor: facultyActor,
      batchId: BATCH_ID,
      candidateId: Q1_ID,
      payload: {
        prompt: 'Short',
        options: [
          { position: 1, text: 'A', isCorrect: false },
          { position: 2, text: 'B', isCorrect: false },
        ],
        expectedRevision: 1,
      },
      prisma: prismaInvalid,
    }),
    (err) => err.statusCode === 422 && err.code === 'AI_VALIDATION_FAILED',
  );
  assert.equal(prismaInvalid.state.candidates[0].currentRevision, 1);
});

test('stale revision triggers 409 AI_STALE_REVISION', async () => {
  const cand = baseCandidate(Q1_ID, 'SINGLE_CHOICE', { currentRevision: 2 });
  const prisma = makeFakePrisma({ candidates: [cand] });
  await assert.rejects(
    () => editCandidate({ actor: facultyActor, batchId: BATCH_ID, candidateId: Q1_ID, payload: { prompt: 'Valid new prompt text', expectedRevision: 1 }, prisma }),
    (err) => err.statusCode === 409 && err.code === 'AI_STALE_REVISION',
  );
});

test('revision history tracks changed fields and restore creates a new revision without deleting history', async () => {
  const cand = baseCandidate(Q1_ID, 'SINGLE_CHOICE');
  const prisma = makeFakePrisma({
    candidates: [cand],
    revisions: [{ id: 'rev-1', questionId: Q1_ID, revision: 1, content: cand.content, answerData: cand.answerData, explanation: cand.explanation, difficulty: cand.difficulty, marks: cand.marks, tags: cand.tags, metadata: cand.metadata, changedById: facultyActor.id, changeReason: 'Initial', createdAt: new Date() }],
  });

  await editCandidate({
    actor: facultyActor,
    batchId: BATCH_ID,
    candidateId: Q1_ID,
    payload: { prompt: 'Updated prompt for revision two', difficulty: 'HARD', expectedRevision: 1 },
    prisma,
  });

  const history = await getCandidateHistory({ actor: facultyActor, batchId: BATCH_ID, candidateId: Q1_ID, prisma });
  assert.equal(history.revisions.length, 2);
  assert.ok(history.revisions[1].changedFields.some((f) => f.field === 'prompt'));
  assert.ok(history.revisions[1].changedFields.some((f) => f.field === 'difficulty'));

  const restored = await restoreCandidateRevision({
    actor: facultyActor,
    batchId: BATCH_ID,
    candidateId: Q1_ID,
    revisionNumber: 1,
    payload: { expectedRevision: 2 },
    prisma,
  });
  assert.equal(restored.currentRevision, 3);
  assert.equal(restored.difficulty, 'MEDIUM');
  assert.equal(prisma.state.revisions.length, 3);
});

test('approval, rejection, duplicate approval protection, and bulk review work accurately', async () => {
  const q1 = baseCandidate(Q1_ID, 'SINGLE_CHOICE', { ordinal: 1 });
  const q2 = baseCandidate(Q2_ID, 'TRUE_FALSE', { ordinal: 2 });
  const q3 = baseCandidate(Q3_ID, 'SINGLE_CHOICE', { ordinal: 3, validationStatus: 'INVALID', content: { prompt: 'Bad' }, answerData: {} });
  const prisma = makeFakePrisma({ candidates: [q1, q2, q3] });

  const approved = await approveCandidate({ actor: facultyActor, batchId: BATCH_ID, candidateId: Q1_ID, prisma });
  assert.equal(approved.reviewStatus, 'APPROVED');

  await assert.rejects(
    () => approveCandidate({ actor: facultyActor, batchId: BATCH_ID, candidateId: Q1_ID, prisma }),
    (err) => err.statusCode === 409 && err.code === 'AI_ALREADY_APPROVED',
  );

  await assert.rejects(
    () => rejectCandidate({ actor: facultyActor, batchId: BATCH_ID, candidateId: Q2_ID, payload: { reason: '  ' }, prisma }),
    (err) => err.name === 'ZodError',
  );

  const bulkApprove = await bulkReviewCandidates({
    actor: facultyActor,
    batchId: BATCH_ID,
    payload: { action: 'APPROVE', candidateIds: [Q1_ID, Q2_ID, Q3_ID] },
    prisma,
  });
  assert.equal(bulkApprove.summary.total, 3);
  assert.equal(bulkApprove.summary.succeeded, 1); // Q2 succeeded; Q1 already approved; Q3 invalid
  assert.equal(bulkApprove.summary.failed, 2);
  assert.equal(bulkApprove.batchCounters.approvedCount, 2);

  const bulkReject = await bulkReviewCandidates({
    actor: facultyActor,
    batchId: BATCH_ID,
    payload: { action: 'REJECT', candidateIds: [Q1_ID, Q3_ID], reason: 'Needs rewrite' },
    prisma,
  });
  assert.equal(bulkReject.summary.succeeded, 2);
  assert.equal(bulkReject.batchCounters.rejectedCount, 2);
  assert.equal(bulkReject.batchCounters.approvedCount, 1);
});

test('regeneration uses provider and quota, enforces idempotency, and preserves original on failure', async () => {
  const q1 = baseCandidate(Q1_ID, 'SINGLE_CHOICE');
  const prisma = makeFakePrisma({ candidates: [q1] });

  const env = {
    AI_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-key-for-unit-test',
    GEMINI_MODEL: 'gemini-2.5-flash',
    AI_DAILY_QUOTA_TOKENS: '100000',
    AI_MONTHLY_QUOTA_TOKENS: '1000000',
  };

  // Failing provider preserves original question
  const failingFactory = () => ({
    generateStructured: async () => {
      throw Object.assign(new Error('Service unavailable'), { status: 503 });
    },
  });
  await assert.rejects(
    () => regenerateCandidate({
      actor: facultyActor,
      batchId: BATCH_ID,
      candidateId: Q1_ID,
      payload: { additionalInstructions: 'Make harder' },
      prisma,
      providerFactory: failingFactory,
      env,
    }),
  );
  assert.equal(prisma.state.candidates[0].currentRevision, 1);
  assert.equal(prisma.state.candidates[0].content.prompt, q1.content.prompt);

  // Succeeding provider creates revision 2 and respects idempotencyKey
  let calls = 0;
  const okFactory = () => ({
    generateStructured: async () => {
      calls += 1;
      return {
        content: {
          questions: [{
            questionType: 'SINGLE_CHOICE',
            prompt: 'Which data structure gives O(1) average lookup time?',
            options: [
              { text: 'Hash Table', isCorrect: true },
              { text: 'Linked List', isCorrect: false },
            ],
            answerData: {},
            explanation: 'Hash tables use direct addressing.',
            difficulty: 'MEDIUM',
            marks: 2,
            metadata: { subject: 'Algorithms', topic: 'Sorting', tags: ['hashing'] },
          }],
        },
        usage: { inputTokens: 100, outputTokens: 150, totalTokens: 250 },
        durationMs: 320,
      };
    },
  });

  const regen1 = await regenerateCandidate({
    actor: facultyActor,
    batchId: BATCH_ID,
    candidateId: Q1_ID,
    payload: { additionalInstructions: 'Use a different topic', idempotencyKey: 'regen-key-123456' },
    prisma,
    providerFactory: okFactory,
    env,
  });
  assert.equal(regen1.currentRevision, 2);
  assert.equal(calls, 1);

  const regenReplay = await regenerateCandidate({
    actor: facultyActor,
    batchId: BATCH_ID,
    candidateId: Q1_ID,
    payload: { additionalInstructions: 'Use a different topic', idempotencyKey: 'regen-key-123456' },
    prisma,
    providerFactory: okFactory,
    env,
  });
  assert.equal(regenReplay.currentRevision, 2);
  assert.equal(calls, 1); // Did not call provider again
});
