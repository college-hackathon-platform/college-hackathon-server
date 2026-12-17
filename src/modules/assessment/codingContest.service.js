const prisma = require('../../config/database');
const { z } = require('zod');
const { httpError } = require('./assessment.access');
const { audit } = require('./creationWorkflow.service');

const uuidSchema = z.string().uuid();
const decimalScore = z.number().finite().min(0).max(99999.99);
const positiveMarks = decimalScore.refine((v) => v > 0, 'Marks must be positive.');
const registrationApprovalModeSchema = z.enum(['MANUAL', 'AUTOMATIC']);

const createContestSchema = z.object({
  title: z.string().trim().min(3, 'Title must be at least 3 characters.').max(180),
  description: z.string().trim().max(10000).optional().default(''),
  instructions: z.string().trim().max(20000).optional().default(''),
  assignmentId: uuidSchema.optional(),
  startsAt: z.union([z.string().datetime({ offset: true }).transform((v) => new Date(v)), z.literal(null)]).optional(),
  endsAt: z.union([z.string().datetime({ offset: true }).transform((v) => new Date(v)), z.literal(null)]).optional(),
  durationMinutes: z.number().int().min(1).max(1440).optional().default(60),
  allowedLanguages: z.array(z.string().trim().toLowerCase()).min(1, 'Select at least one allowed programming language.').default(['javascript', 'python', 'cpp', 'java']),
  scoringConfig: z.record(z.string(), z.any()).optional().default({}),
  maxProblems: z.number().int().min(1).max(50).optional().default(10),
  registrationApprovalMode: registrationApprovalModeSchema.optional(),
  requiresApproval: z.boolean().optional(),
}).strict().superRefine((val, ctx) => {
  if (val.startsAt && val.endsAt && val.endsAt <= val.startsAt) {
    ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'End time must be after start time.' });
  }
});

const updateContestSchema = z.object({
  title: z.string().trim().min(3).max(180).optional(),
  description: z.string().trim().max(10000).optional(),
  instructions: z.string().trim().max(20000).optional(),
  startsAt: z.union([z.string().datetime({ offset: true }).transform((v) => new Date(v)), z.literal(null)]).optional(),
  endsAt: z.union([z.string().datetime({ offset: true }).transform((v) => new Date(v)), z.literal(null)]).optional(),
  durationMinutes: z.number().int().min(1).max(1440).optional(),
  allowedLanguages: z.array(z.string().trim().toLowerCase()).min(1).optional(),
  scoringConfig: z.record(z.string(), z.any()).optional(),
  maxProblems: z.number().int().min(1).max(50).optional(),
  registrationApprovalMode: registrationApprovalModeSchema.optional(),
  requiresApproval: z.boolean().optional(),
}).strict().superRefine((val, ctx) => {
  if (val.startsAt && val.endsAt && val.endsAt <= val.startsAt) {
    ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'End time must be after start time.' });
  }
});

const testCaseInputSchema = z.object({
  position: z.number().int().min(1).optional(),
  input: z.string().max(50000),
  expectedOutput: z.string().max(50000),
  isSample: z.boolean().optional().default(false),
  weight: decimalScore.optional().default(1),
}).strict();

const createProblemSchema = z.object({
  title: z.string().trim().min(2, 'Title is required.').max(180),
  statement: z.string().trim().min(5, 'Problem statement is required.').max(30000),
  position: z.number().int().min(1).optional(),
  inputFormat: z.string().trim().max(5000).optional().default(''),
  outputFormat: z.string().trim().max(5000).optional().default(''),
  constraints: z.string().trim().max(5000).optional().default(''),
  examples: z.array(z.object({
    input: z.string(),
    output: z.string(),
    explanation: z.string().optional(),
  })).optional().default([]),
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD']).default('EASY'),
  marks: positiveMarks.default(10),
  languages: z.array(z.string().trim().toLowerCase()).optional().default([]),
  testCases: z.array(testCaseInputSchema).optional().default([]),
}).strict();

const updateProblemSchema = z.object({
  title: z.string().trim().min(2).max(180).optional(),
  statement: z.string().trim().min(5).max(30000).optional(),
  position: z.number().int().min(1).optional(),
  inputFormat: z.string().trim().max(5000).optional(),
  outputFormat: z.string().trim().max(5000).optional(),
  constraints: z.string().trim().max(5000).optional(),
  examples: z.array(z.object({
    input: z.string(),
    output: z.string(),
    explanation: z.string().optional(),
  })).optional(),
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD']).optional(),
  marks: positiveMarks.optional(),
  languages: z.array(z.string().trim().toLowerCase()).optional(),
}).strict().refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update.');

const contestStatusSchema = z.object({
  status: z.enum(['DRAFT', 'UNDER_REVIEW', 'APPROVED', 'PUBLISHED', 'PAUSED', 'ARCHIVED']),
  reviewNote: z.string().trim().max(2000).optional(),
}).strict();

function normalizeActor(actorInput) {
  if (typeof actorInput === 'string') return { id: actorInput, role: 'FACULTY' };
  return actorInput || { id: null, role: null };
}

async function getContestWithAccess(db, contestId, actorInput, { requireEditable = false } = {}) {
  const actor = normalizeActor(actorInput);
  uuidSchema.parse(contestId);

  const contest = await db.codingContest.findUnique({
    where: { id: contestId },
    include: {
      creator: { select: { id: true, name: true, email: true, role: true } },
      assignment: { select: { id: true, facultyId: true, status: true, title: true } },
      problems: {
        orderBy: { position: 'asc' },
        include: {
          testCases: {
            orderBy: { position: 'asc' },
          },
        },
      },
      _count: {
        select: {
          participants: true,
          submissions: true,
        },
      },
    },
  });

  if (!contest) throw httpError(404, 'Coding contest not found.');

  if (actor.role === 'ADMIN') {
    return contest;
  }

  // Faculty access check: must be creator or assigned faculty
  const isCreator = contest.creatorId === actor.id;
  const isAssigned = contest.assignment && contest.assignment.facultyId === actor.id;
  if (!isCreator && !isAssigned) {
    throw httpError(403, 'You do not have permission to access this coding contest.');
  }

  if (requireEditable) {
    if (['PUBLISHED', 'ARCHIVED'].includes(contest.status)) {
      throw httpError(409, `Cannot modify a contest in ${contest.status} status.`);
    }
  }

  return contest;
}

function resolveApprovalFields(input) {
  const mode = input.registrationApprovalMode
    || (input.requiresApproval === undefined ? undefined : (input.requiresApproval ? 'MANUAL' : 'AUTOMATIC'));
  if (!mode) return {};
  return { registrationApprovalMode: mode, requiresApproval: mode === 'MANUAL' };
}

async function createContest(actorInput, payload) {
  const actor = normalizeActor(actorInput);
  const validated = createContestSchema.parse(payload);
  const { assignmentId, registrationApprovalMode, requiresApproval, ...contestData } = validated;
  const approvalFields = resolveApprovalFields(validated);

  return prisma.$transaction(async (tx) => {
    let linkedAssignment = null;
    if (actor.role === 'FACULTY') {
      const assignmentQuery = {
        moduleType: 'CODING_CONTEST',
        facultyId: actor.id,
        status: { in: ['ACCEPTED', 'IN_PROGRESS'] },
      };
      if (assignmentId) assignmentQuery.id = assignmentId;

      linkedAssignment = await tx.creationAssignment.findFirst({
        where: assignmentQuery,
      });

      if (!linkedAssignment) {
        throw httpError(403, 'You need an accepted coding contest creation assignment before creating a contest.');
      }
    } else if (assignmentId) {
      linkedAssignment = await tx.creationAssignment.findUnique({
        where: { id: assignmentId },
      });
      if (!linkedAssignment) throw httpError(404, 'Creation assignment not found.');
    }

    const contest = await tx.codingContest.create({
      data: {
        ...contestData,
        ...approvalFields,
        creatorId: actor.id,
        assignmentId: linkedAssignment ? linkedAssignment.id : null,
        status: 'DRAFT',
      },
      include: {
        creator: { select: { id: true, name: true, email: true } },
        problems: true,
      },
    });

    if (linkedAssignment) {
      await tx.creationAssignment.update({
        where: { id: linkedAssignment.id },
        data: {
          targetContestId: contest.id,
          status: linkedAssignment.status === 'ACCEPTED' ? 'IN_PROGRESS' : linkedAssignment.status,
        },
      });
    }

    await audit(tx, actor, 'CODING_CONTEST', contest.id, 'CREATE', {
      title: contest.title,
      assignmentId: linkedAssignment?.id || null,
    });

    return contest;
  }, { isolationLevel: 'Serializable' });
}

async function listContests(actorInput, filters = {}) {
  const actor = normalizeActor(actorInput);
  const page = Math.max(Number(filters.page || 1), 1);
  const limit = Math.min(Math.max(Number(filters.limit || 20), 1), 100);
  const search = String(filters.search || '').trim();
  const status = filters.status;

  const where = {};
  if (actor.role === 'FACULTY') {
    where.OR = [
      { creatorId: actor.id },
      { assignment: { facultyId: actor.id } },
    ];
  } else if (actor.role === 'STUDENT') {
    where.status = 'PUBLISHED';
  }

  if (status) where.status = status;
  if (search) {
    where.title = { contains: search, mode: 'insensitive' };
  }

  const [items, total] = await Promise.all([
    prisma.codingContest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        creator: { select: { id: true, name: true, email: true } },
        assignment: { select: { id: true, facultyId: true, status: true } },
        _count: { select: { problems: true, participants: true, submissions: true } },
      },
    }),
    prisma.codingContest.count({ where }),
  ]);

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

async function getContest(actorInput, contestId) {
  const actor = normalizeActor(actorInput);
  const contest = await getContestWithAccess(prisma, contestId, actor);

  // If student access, filter out non-sample test case outputs and hidden details
  if (actor.role === 'STUDENT') {
    return {
      ...contest,
      problems: (contest.problems || []).map((problem) => ({
        ...problem,
        testCases: (problem.testCases || []).filter((tc) => tc.isSample).map(({ expectedOutput, ...tc }) => tc),
      })),
    };
  }

  return contest;
}

async function updateContest(actorInput, contestId, payload) {
  const actor = normalizeActor(actorInput);
  const validated = updateContestSchema.parse(payload);
  const { registrationApprovalMode, requiresApproval, ...contestData } = validated;
  const data = { ...contestData, ...resolveApprovalFields(validated) };

  return prisma.$transaction(async (tx) => {
    const existing = await getContestWithAccess(tx, contestId, actor, { requireEditable: true });

    const updated = await tx.codingContest.update({
      where: { id: contestId },
      data,
      include: {
        creator: { select: { id: true, name: true, email: true } },
        problems: { include: { testCases: true } },
      },
    });

    await audit(tx, actor, 'CODING_CONTEST', contestId, 'UPDATE', validated);
    return updated;
  }, { isolationLevel: 'Serializable' });
}

async function deleteContest(actorInput, contestId) {
  const actor = normalizeActor(actorInput);

  return prisma.$transaction(async (tx) => {
    const contest = await getContestWithAccess(tx, contestId, actor);

    if (actor.role !== 'ADMIN' && contest.creatorId !== actor.id) {
      throw httpError(403, 'Only the creator or an Admin can delete this contest.');
    }

    if (contest.status === 'PUBLISHED') {
      throw httpError(409, 'Cannot delete a published contest. Archive it instead.');
    }

    const submissionCount = await tx.codingContestSubmission.count({
      where: { contestId },
    });
    if (submissionCount > 0) {
      throw httpError(409, 'Cannot delete a contest with existing submissions.');
    }

    await tx.codingContest.delete({ where: { id: contestId } });
    await audit(tx, actor, 'CODING_CONTEST', contestId, 'DELETE', { title: contest.title });

    return { deleted: true };
  }, { isolationLevel: 'Serializable' });
}

async function addProblem(actorInput, contestId, payload) {
  const actor = normalizeActor(actorInput);
  const validated = createProblemSchema.parse(payload);
  const { testCases, ...problemData } = validated;

  return prisma.$transaction(async (tx) => {
    const contest = await getContestWithAccess(tx, contestId, actor, { requireEditable: true });

    const currentCount = await tx.codingProblem.count({ where: { contestId } });
    if (currentCount >= contest.maxProblems) {
      throw httpError(422, `Contest has reached its maximum problem limit of ${contest.maxProblems}.`);
    }

    let position = validated.position;
    if (!position) {
      const maxPos = await tx.codingProblem.aggregate({
        where: { contestId },
        _max: { position: true },
      });
      position = (maxPos._max.position || 0) + 1;
    }

    const problem = await tx.codingProblem.create({
      data: {
        ...problemData,
        contestId,
        position,
        testCases: {
          create: testCases.map((tc, idx) => ({
            position: tc.position || idx + 1,
            input: tc.input,
            expectedOutput: tc.expectedOutput,
            isSample: tc.isSample ?? false,
            weight: tc.weight ?? 1,
          })),
        },
      },
      include: {
        testCases: { orderBy: { position: 'asc' } },
      },
    });

    await audit(tx, actor, 'CODING_PROBLEM', problem.id, 'CREATE', { contestId, title: problem.title });
    return problem;
  }, { isolationLevel: 'Serializable' });
}

async function updateProblem(actorInput, contestId, problemId, payload) {
  const actor = normalizeActor(actorInput);
  uuidSchema.parse(problemId);
  const validated = updateProblemSchema.parse(payload);

  return prisma.$transaction(async (tx) => {
    await getContestWithAccess(tx, contestId, actor, { requireEditable: true });

    const existing = await tx.codingProblem.findFirst({
      where: { id: problemId, contestId },
    });
    if (!existing) throw httpError(404, 'Coding problem not found in this contest.');

    const updated = await tx.codingProblem.update({
      where: { id: problemId },
      data: validated,
      include: { testCases: { orderBy: { position: 'asc' } } },
    });

    await audit(tx, actor, 'CODING_PROBLEM', problemId, 'UPDATE', validated);
    return updated;
  }, { isolationLevel: 'Serializable' });
}

async function deleteProblem(actorInput, contestId, problemId) {
  const actor = normalizeActor(actorInput);
  uuidSchema.parse(problemId);

  return prisma.$transaction(async (tx) => {
    await getContestWithAccess(tx, contestId, actor, { requireEditable: true });

    const problem = await tx.codingProblem.findFirst({
      where: { id: problemId, contestId },
    });
    if (!problem) throw httpError(404, 'Coding problem not found in this contest.');

    await tx.codingProblem.delete({ where: { id: problemId } });
    await audit(tx, actor, 'CODING_PROBLEM', problemId, 'DELETE', { contestId, title: problem.title });

    return { deleted: true };
  }, { isolationLevel: 'Serializable' });
}

async function addTestCase(actorInput, contestId, problemId, payload) {
  const actor = normalizeActor(actorInput);
  uuidSchema.parse(problemId);
  const validated = testCaseInputSchema.parse(payload);

  return prisma.$transaction(async (tx) => {
    await getContestWithAccess(tx, contestId, actor, { requireEditable: true });

    const problem = await tx.codingProblem.findFirst({
      where: { id: problemId, contestId },
    });
    if (!problem) throw httpError(404, 'Coding problem not found.');

    let position = validated.position;
    if (!position) {
      const maxPos = await tx.codingTestCase.aggregate({
        where: { problemId },
        _max: { position: true },
      });
      position = (maxPos._max.position || 0) + 1;
    }

    const testCase = await tx.codingTestCase.create({
      data: {
        problemId,
        position,
        input: validated.input,
        expectedOutput: validated.expectedOutput,
        isSample: validated.isSample ?? false,
        weight: validated.weight ?? 1,
      },
    });

    return testCase;
  }, { isolationLevel: 'Serializable' });
}

async function updateTestCase(actorInput, contestId, problemId, testCaseId, payload) {
  const actor = normalizeActor(actorInput);
  uuidSchema.parse(problemId);
  uuidSchema.parse(testCaseId);
  const validated = testCaseInputSchema.partial().parse(payload);

  return prisma.$transaction(async (tx) => {
    await getContestWithAccess(tx, contestId, actor, { requireEditable: true });

    const testCase = await tx.codingTestCase.findFirst({
      where: { id: testCaseId, problemId },
    });
    if (!testCase) throw httpError(404, 'Test case not found.');

    const updated = await tx.codingTestCase.update({
      where: { id: testCaseId },
      data: validated,
    });

    return updated;
  }, { isolationLevel: 'Serializable' });
}

async function deleteTestCase(actorInput, contestId, problemId, testCaseId) {
  const actor = normalizeActor(actorInput);
  uuidSchema.parse(problemId);
  uuidSchema.parse(testCaseId);

  return prisma.$transaction(async (tx) => {
    await getContestWithAccess(tx, contestId, actor, { requireEditable: true });

    const testCase = await tx.codingTestCase.findFirst({
      where: { id: testCaseId, problemId },
    });
    if (!testCase) throw httpError(404, 'Test case not found.');

    await tx.codingTestCase.delete({ where: { id: testCaseId } });
    return { deleted: true };
  }, { isolationLevel: 'Serializable' });
}

const addQuestionsFromBankSchema = z.object({
  questionIds: z.array(z.string().uuid()).min(1, 'Select at least one question.').max(50),
  marksOverride: z.number().finite().min(0).max(99999.99).optional(),
});

async function addQuestionsFromBank(actorInput, contestId, payload) {
  const actor = normalizeActor(actorInput);
  const validated = addQuestionsFromBankSchema.parse(payload);
  uuidSchema.parse(contestId);

  return prisma.$transaction(async (tx) => {
    const contest = await getContestWithAccess(tx, contestId, actor, { requireEditable: true });

    if (new Set(validated.questionIds).size !== validated.questionIds.length) throw httpError(422, 'Duplicate question selections are not allowed.');
    const currentCount = await tx.codingProblem.count({ where: { contestId } });
    if (currentCount + validated.questionIds.length > contest.maxProblems) {
      throw httpError(
        422,
        `Adding ${validated.questionIds.length} questions would exceed the contest limit of ${contest.maxProblems} problems (${currentCount} already attached).`,
      );
    }

    const questions = await tx.codingQuestion.findMany({
      where: { id: { in: validated.questionIds }, status: { in: ['READY', 'PUBLISHED'] }, ...(actor.role === 'ADMIN' ? {} : { OR: [{ createdById: null }, { createdById: actor.id }] }) },
      include: {
        tags: { include: { tag: { select: { id: true, name: true, slug: true } } } },
        testCases: { orderBy: { position: 'asc' } },
      },
    });

    if (questions.length !== new Set(validated.questionIds).size) {
      throw httpError(404, 'One or more selected questions were not found or are not available for use.');
    }
    const orderedQuestions = validated.questionIds.map((qid) => questions.find((q) => q.id === qid)).filter(Boolean);
    if (orderedQuestions.length !== validated.questionIds.length) throw httpError(409, 'Duplicate question selections are not allowed.');

    const existingLinks = await tx.codingProblem.findMany({
      where: {
        contestId,
        codingQuestionId: { in: validated.questionIds },
      },
      select: { codingQuestionId: true },
    });
    const alreadyAttached = new Set(existingLinks.map((p) => p.codingQuestionId));
    const duplicates = validated.questionIds.filter((id) => alreadyAttached.has(id));
    if (duplicates.length > 0) {
      throw httpError(409, `The following questions are already attached to this contest: ${duplicates.join(', ')}.`);
    }

    const maxPos = await tx.codingProblem.aggregate({
      where: { contestId },
      _max: { position: true },
    });
    let position = (maxPos._max.position || 0) + 1;

    const createdProblems = [];
    for (const question of orderedQuestions) {
      const problem = await tx.codingProblem.create({
        data: {
          contestId,
          position: position++,
          title: question.title,
          statement: question.statement,
          inputFormat: question.inputFormat || null,
          outputFormat: question.outputFormat || null,
          constraints: question.constraints || null,
          difficulty: question.difficulty,
          marks: validated.marksOverride !== undefined ? validated.marksOverride : 10,
          languages: question.supportedLanguages,
          examples: [],
          topics: question.tags.map((link) => link.tag.name),
          timeLimitMs: question.timeLimitMs,
          memoryLimitKb: question.memoryLimitKb,
          comparisonMode: question.comparisonMode,
          codingQuestionId: question.id,
          codingQuestionVersionId: null,
          snapshot: {
            title: question.title,
            difficulty: question.difficulty,
            statement: question.statement,
            inputFormat: question.inputFormat,
            outputFormat: question.outputFormat,
            constraints: question.constraints,
            timeLimitMs: question.timeLimitMs,
            memoryLimitKb: question.memoryLimitKb,
            supportedLanguages: question.supportedLanguages,
            comparisonMode: question.comparisonMode,
          },
          testCases: {
            create: question.testCases.map((tc, idx) => ({
              position: idx + 1,
              input: tc.input,
              expectedOutput: tc.expectedOutput,
              isSample: tc.isSample,
              weight: tc.weight,
            })),
          },
        },
        include: {
          testCases: { orderBy: { position: 'asc' } },
        },
      });

      await audit(tx, actor, 'CODING_PROBLEM', problem.id, 'ATTACH_FROM_BANK', {
        contestId,
        questionId: question.id,
        title: question.title,
      });

      createdProblems.push(problem);
    }

    return createdProblems;
  }, { isolationLevel: 'Serializable' });
}

async function submitContestForReview(actorInput, contestId) {
  const actor = normalizeActor(actorInput);

  return prisma.$transaction(async (tx) => {
    const contest = await getContestWithAccess(tx, contestId, actor);

    if (contest.status !== 'DRAFT') {
      throw httpError(409, `Only draft contests can be submitted for review (current status: ${contest.status}).`);
    }

    if (!contest.problems || contest.problems.length === 0) {
      throw httpError(422, 'Cannot submit contest without any coding problems.');
    }

    for (const problem of contest.problems) {
      if (!problem.testCases || problem.testCases.length === 0) {
        throw httpError(422, `Problem "${problem.title}" must have at least one test case.`);
      }
    }

    const updated = await tx.codingContest.update({
      where: { id: contestId },
      data: { status: 'UNDER_REVIEW' },
    });

    if (contest.assignmentId) {
      await tx.creationAssignment.update({
        where: { id: contest.assignmentId },
        data: { status: 'SUBMITTED', submittedAt: new Date() },
      });
    }

    await audit(tx, actor, 'CODING_CONTEST', contestId, 'SUBMIT_FOR_REVIEW', { status: 'UNDER_REVIEW' });
    return updated;
  }, { isolationLevel: 'Serializable' });
}

async function reviewContest(actorInput, contestId, { action: reviewAction, reviewNote = '' }) {
  const actor = normalizeActor(actorInput);
  if (actor.role !== 'ADMIN') throw httpError(403, 'Admin role required to review contests.');

  return prisma.$transaction(async (tx) => {
    const contest = await getContestWithAccess(tx, contestId, actor);

    if (contest.status !== 'UNDER_REVIEW') {
      throw httpError(409, `Contest must be under review to approve or reject (current: ${contest.status}).`);
    }

    const newStatus = reviewAction === 'APPROVE' ? 'APPROVED' : 'DRAFT';
    const updated = await tx.codingContest.update({
      where: { id: contestId },
      data: {
        status: newStatus,
        reviewNote,
        reviewedAt: new Date(),
      },
    });

    if (contest.assignmentId) {
      await tx.creationAssignment.update({
        where: { id: contest.assignmentId },
        data: {
          status: reviewAction === 'APPROVE' ? 'APPROVED' : 'REJECTED',
          reviewNote,
          reviewedAt: new Date(),
        },
      });
    }

    await audit(tx, actor, 'CODING_CONTEST', contestId, reviewAction, { newStatus, reviewNote });
    return updated;
  }, { isolationLevel: 'Serializable' });
}

async function updateContestStatus(actorInput, contestId, requestedStatus) {
  const actor = normalizeActor(actorInput);
  if (actor.role !== 'ADMIN') throw httpError(403, 'Only Admins can update contest lifecycle status.');

  return prisma.$transaction(async (tx) => {
    const contest = await getContestWithAccess(tx, contestId, actor);

    if (requestedStatus === 'PUBLISHED') {
      if (contest.problems.length === 0) {
        throw httpError(422, 'Cannot publish a contest with no problems.');
      }
      for (const p of contest.problems) {
        if (p.testCases.length === 0) {
          throw httpError(422, `Cannot publish: problem "${p.title}" has no test cases.`);
        }
      }
    }

    const data = { status: requestedStatus };
    if (requestedStatus === 'PUBLISHED') data.publishedAt = contest.publishedAt || new Date();
    if (requestedStatus === 'ARCHIVED') data.archivedAt = new Date();

    const updated = await tx.codingContest.update({
      where: { id: contestId },
      data,
    });

    await audit(tx, actor, 'CODING_CONTEST', contestId, 'TRANSITION_STATUS', { from: contest.status, to: requestedStatus });
    return updated;
  }, { isolationLevel: 'Serializable' });
}

async function releaseResults(actorInput, contestId, release = true) {
  const actor = normalizeActor(actorInput);
  if (actor.role !== 'ADMIN') throw httpError(403, 'Only Admins can release contest results.');

  return prisma.$transaction(async (tx) => {
    await getContestWithAccess(tx, contestId, actor);

    const updated = await tx.codingContest.update({
      where: { id: contestId },
      data: {
        resultsReleased: Boolean(release),
        resultsReleasedAt: release ? new Date() : null,
      },
    });

    await audit(tx, actor, 'CODING_CONTEST', contestId, release ? 'RELEASE_RESULTS' : 'WITHHOLD_RESULTS', {
      resultsReleased: Boolean(release),
    });

    return updated;
  }, { isolationLevel: 'Serializable' });
}

async function getContestResultSummary(actorInput, contestId) {
  const actor = normalizeActor(actorInput);
  const contest = await getContestWithAccess(prisma, contestId, actor);

  if (actor.role === 'STUDENT' && !contest.resultsReleased) {
    throw httpError(403, 'Contest results have not been released yet.');
  }

  const [participants, submissions, problemAggregates] = await Promise.all([
    prisma.codingContestParticipant.findMany({
      where: { contestId },
      orderBy: [{ score: 'desc' }, { finishedAt: 'asc' }],
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
    }),
    prisma.codingContestSubmission.findMany({
      where: { contestId },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        user: { select: { id: true, name: true } },
        problem: { select: { id: true, title: true } },
      },
    }),
    prisma.codingProblem.findMany({
      where: { contestId },
      select: {
        id: true,
        title: true,
        marks: true,
        difficulty: true,
        _count: { select: { submissions: true } },
      },
    }),
  ]);

  const verdictCounts = submissions.reduce((acc, sub) => {
    acc[sub.verdict] = (acc[sub.verdict] || 0) + 1;
    return acc;
  }, {});

  return {
    contest: {
      id: contest.id,
      title: contest.title,
      status: contest.status,
      resultsReleased: contest.resultsReleased,
      resultsReleasedAt: contest.resultsReleasedAt,
      durationMinutes: contest.durationMinutes,
      totalProblems: contest.problems.length,
    },
    metrics: {
      totalParticipants: participants.length,
      totalSubmissions: submissions.length,
      verdictCounts,
    },
    leaderboard: participants.map((p, index) => ({
      rank: index + 1,
      userId: p.userId,
      name: p.user.name,
      email: actor.role === 'STUDENT' ? undefined : p.user.email,
      score: Number(p.score),
      startedAt: p.startedAt,
      finishedAt: p.finishedAt,
    })),
    problems: problemAggregates,
    recentSubmissions: submissions.map((s) => ({
      id: s.id,
      problemId: s.problemId,
      problemTitle: s.problem.title,
      userName: s.user.name,
      language: s.language,
      verdict: s.verdict,
      score: Number(s.score),
      passedTestCases: s.passedTestCases,
      totalTestCases: s.totalTestCases,
      executionTimeMs: s.executionTimeMs,
      memoryUsedKb: s.memoryUsedKb,
      createdAt: s.createdAt,
    })),
  };
}

async function getStudentSubmissions(actorInput, contestId) {
  const actor = normalizeActor(actorInput);
  uuidSchema.parse(contestId);
  return prisma.codingContestSubmission.findMany({
    where: { contestId, userId: actor.id },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      problemId: true,
      language: true,
      verdict: true,
      score: true,
      passedTestCases: true,
      totalTestCases: true,
      executionTimeMs: true,
      memoryUsedKb: true,
      createdAt: true,
    },
  });
}

module.exports = {
  createContest,
  listContests,
  getContest,
  updateContest,
  deleteContest,
  addProblem,
  updateProblem,
  deleteProblem,
  addTestCase,
  updateTestCase,
  deleteTestCase,
  addQuestionsFromBank,
  submitContestForReview,
  reviewContest,
  updateContestStatus,
  releaseResults,
  getContestResultSummary,
  getStudentSubmissions,
  createContestSchema,
  updateContestSchema,
  createProblemSchema,
  updateProblemSchema,
  testCaseInputSchema,
  contestStatusSchema,
};
