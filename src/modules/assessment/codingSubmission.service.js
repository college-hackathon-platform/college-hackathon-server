const prisma = require('../../config/database');
const { z } = require('zod');
const { httpError } = require('./assessment.access');
const judge0 = require('../../services/judge0.service');
const { getCodingExecutionReadiness, isCodingExecutionAvailable } = require('../../services/codingExecutionReadiness');
const codingSecurityService = require('./codingSecurity.service');
const { SUPPORTED_LANGUAGES } = require('./codingLanguages');

const uuid = z.string().uuid();

const VERDICT_SCORES = {
  ACCEPTED: 100,
  PARTIAL_SCORE: 50,
  WRONG_ANSWER: 0,
  TIME_LIMIT_EXCEEDED: 0,
  MEMORY_LIMIT_EXCEEDED: 0,
  COMPILATION_ERROR: 0,
  RUNTIME_ERROR: 0,
  SYSTEM_ERROR: 0,
};

const MAX_SOURCE_CODE_BYTES = 64 * 1024;
const MAX_CUSTOM_INPUT_BYTES = 100000;
const MAX_SAMPLE_CASES = 10;
const MAX_SAMPLE_AGGREGATE_BYTES = 512 * 1024;
const MAX_RUN_EXECUTION_MS = 60000;

const runPayloadSchema = z.object({
  sourceCode: z.string().superRefine((value, ctx) => {
    if (!value.trim()) ctx.addIssue({ code: 'custom', message: 'Source code is required.' });
    if (Buffer.byteLength(value, 'utf8') > MAX_SOURCE_CODE_BYTES) ctx.addIssue({ code: 'custom', message: 'Source code exceeds the 64 KiB limit.' });
  }),
  language: z.string().trim().toLowerCase().pipe(z.enum(SUPPORTED_LANGUAGES)),
  customInput: z.string().optional(),
}).strict().superRefine((request, ctx) => {
  if (request.customInput !== undefined && Buffer.byteLength(request.customInput, 'utf8') > MAX_CUSTOM_INPUT_BYTES) {
    ctx.addIssue({ code: 'custom', path: ['customInput'], message: 'Custom input exceeds the 100 KB limit.' });
  }
});

const submitPayloadSchema = z.object({
  sourceCode: z.string().superRefine((value, ctx) => {
    if (!value.trim()) ctx.addIssue({ code: 'custom', message: 'Source code is required.' });
    if (Buffer.byteLength(value, 'utf8') > MAX_SOURCE_CODE_BYTES) ctx.addIssue({ code: 'custom', message: 'Source code exceeds the 64 KiB limit.' });
  }),
  language: z.string().trim().toLowerCase().pipe(z.enum(SUPPORTED_LANGUAGES)),
}).strict();

const runExecutionResultSchema = z.object({
  passed: z.boolean().nullable(),
  verdict: z.enum(['ACCEPTED', 'WRONG_ANSWER', 'TIME_LIMIT_EXCEEDED', 'MEMORY_LIMIT_EXCEEDED', 'COMPILATION_ERROR', 'RUNTIME_ERROR', 'SYSTEM_ERROR', 'QUEUED', 'RUNNING']),
  executionStatus: z.enum(['QUEUED', 'RUNNING', 'COMPLETED']),
  timeMs: z.number().finite().nonnegative().nullable(),
  memoryKb: z.number().finite().nonnegative().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  compileOutput: z.string(),
  stdoutTruncated: z.boolean(),
  stderrTruncated: z.boolean(),
  compileOutputTruncated: z.boolean(),
  outputTruncated: z.boolean(),
}).superRefine((result, ctx) => {
  const nonTerminal = result.executionStatus === 'QUEUED' || result.executionStatus === 'RUNNING';
  if (nonTerminal) {
    if (result.verdict !== result.executionStatus || result.passed !== null) {
      ctx.addIssue({ code: 'custom', message: 'Non-terminal execution status and verdict must match.' });
    }
  } else if (['QUEUED', 'RUNNING'].includes(result.verdict)
    || typeof result.passed !== 'boolean'
    || result.passed !== (result.verdict === 'ACCEPTED')) {
    ctx.addIssue({ code: 'custom', message: 'Completed execution status and verdict are inconsistent.' });
  }
});

const sampleCasesSchema = z.array(z.object({
  position: z.number().int().optional(),
  input: z.string(),
  expectedOutput: z.string(),
})).max(MAX_SAMPLE_CASES, `At most ${MAX_SAMPLE_CASES} sample cases may run at once.`).superRefine((testCases, ctx) => {
  let totalBytes = 0;
  testCases.forEach((testCase, index) => {
    const inputBytes = Buffer.byteLength(testCase.input, 'utf8');
    const expectedBytes = Buffer.byteLength(testCase.expectedOutput, 'utf8');
    if (inputBytes > MAX_CUSTOM_INPUT_BYTES) ctx.addIssue({ code: 'custom', path: [index, 'input'], message: 'Sample input exceeds the 100 KB limit.' });
    if (expectedBytes > MAX_CUSTOM_INPUT_BYTES) ctx.addIssue({ code: 'custom', path: [index, 'expectedOutput'], message: 'Sample expected output exceeds the 100 KB limit.' });
    totalBytes += inputBytes + expectedBytes;
  });
  if (totalBytes > MAX_SAMPLE_AGGREGATE_BYTES) {
    ctx.addIssue({ code: 'custom', message: 'Sample input and output exceed the 512 KiB aggregate limit.' });
  }
});

function validateRunPayload(payload) {
  return runPayloadSchema.parse(payload);
}

function validateRunIdentifiers(contestId, problemId) {
  return { contestId: uuid.parse(contestId), problemId: uuid.parse(problemId) };
}

function validateSampleCases(testCases) {
  return sampleCasesSchema.parse(testCases);
}

function createExecutionAdmission(maxConcurrent = 4) {
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) throw new TypeError('maxConcurrent must be a positive integer.');
  let activeExecutions = 0;
  return {
    acquire() {
      if (activeExecutions >= maxConcurrent) {
        throw httpError(429, 'Code execution capacity is busy. Please retry shortly.', { retryAfterSeconds: 1 });
      }
      activeExecutions += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        activeExecutions = Math.max(0, activeExecutions - 1);
      };
    },
  };
}

const executionAdmission = createExecutionAdmission(4);

function createRunExecutionContext() {
  const controller = new AbortController();
  const deadlineAt = Date.now() + MAX_RUN_EXECUTION_MS;
  const timer = setTimeout(() => controller.abort(), MAX_RUN_EXECUTION_MS);
  return {
    context: { signal: controller.signal, deadlineAt },
    clear: () => clearTimeout(timer),
  };
}

function providerUnavailableError(code, message = 'Code execution service is unavailable. Please try again later.') {
  const error = httpError(503, message);
  error.origin = 'judge0';
  error.code = code;
  return error;
}

function validateRunExecutionResult(result) {
  const parsed = runExecutionResultSchema.safeParse(result);
  if (!parsed.success) throw providerUnavailableError('JUDGE0_MALFORMED_RESPONSE');
  return parsed.data;
}

function requireAdminOrFaculty(actor) {
  if (!['ADMIN', 'FACULTY'].includes(actor?.role)) {
    throw httpError(403, 'Access denied.');
  }
}

async function getContestForManagement(tx, contestId, actor) {
  const contest = await tx.codingContest.findUnique({ where: { id: contestId } });
  if (!contest) throw httpError(404, 'Coding contest not found.');
  if (actor.role === 'FACULTY' && contest.creatorId !== actor.id) {
    throw httpError(403, 'You do not have permission to manage this contest.');
  }
  return contest;
}

async function getProblemForContest(tx, problemId, contestId) {
  const problem = await tx.codingProblem.findUnique({
    where: { id: problemId },
    include: { testCases: { orderBy: { position: 'asc' } } },
  });
  if (!problem) throw httpError(404, 'Problem not found.');
  if (problem.contestId !== contestId) throw httpError(404, 'Problem not found in this contest.');
  return problem;
}

async function runCustomCode(actor, contestId, problemId, payload) {
  if (actor?.role !== 'STUDENT') throw httpError(403, 'Only students can run code.');
  validateRunIdentifiers(contestId, problemId);
  const request = validateRunPayload(payload);
  if (!isCodingExecutionAvailable()) throw providerUnavailableError('JUDGE0_NOT_CONFIGURED', getCodingExecutionReadiness().message);

  const releaseExecution = executionAdmission.acquire();
  const runExecution = createRunExecutionContext();
  try {
    const { sourceCode, language, customInput } = request;

    const contest = await codingSecurityService.getContestAccess(prisma, actor, contestId);
    const [problem, participant, now] = await Promise.all([
      prisma.codingProblem.findUnique({
        where: { id: problemId },
        include: { testCases: { where: { isSample: true }, orderBy: { position: 'asc' }, take: MAX_SAMPLE_CASES + 1 } },
      }),
      prisma.codingContestParticipant.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } }, select: { startedAt: true } }),
      codingSecurityService.getDatabaseNow(prisma),
    ]);
    const { registration } = await codingSecurityService.assertStudentEligibility(prisma, actor, contest, now);
    if (!problem || problem.contestId !== contestId) throw httpError(404, 'Problem not found in this contest.');
    if (registration?.status !== 'APPROVED') throw httpError(403, 'Approved registration is required to run code.');
    codingSecurityService.assertContestExecutionWindow(contest, participant, now);

    const contestLanguages = (contest.allowedLanguages || []).map((item) => String(item).toLowerCase());
    const problemLanguages = (problem.languages || []).map((item) => String(item).toLowerCase());
    if ((problemLanguages.length && !problemLanguages.includes(language)) || (contestLanguages.length && !contestLanguages.includes(language))) {
      throw httpError(422, 'This programming language is not allowed for this problem.');
    }
    if (!judge0.isConfiguredForExecution()) throw providerUnavailableError('JUDGE0_NOT_CONFIGURED');
    if (!judge0.getConfiguredLanguages().includes(language)) throw httpError(422, 'This language is not configured for Run execution.');

    const sampleCases = validateSampleCases(problem.testCases || []);
    const timeLimitMs = problem.timeLimitMs || 2000;
    const memoryLimitKb = problem.memoryLimitKb || 262144;
    const results = [];

    if (sampleCases.length > 0) {
      const tcResults = await judge0.runBatch({
        sourceCode,
        languageName: language,
        testCases: sampleCases,
        timeLimitMs,
        memoryLimitKb,
        executionContext: runExecution.context,
      });
      if (!Array.isArray(tcResults) || tcResults.length !== sampleCases.length) throw providerUnavailableError('JUDGE0_MALFORMED_BATCH_RESPONSE');

      results.push({
        type: 'sample',
        testCases: sampleCases.map((testCase, index) => {
          const result = validateRunExecutionResult(tcResults[index]);
          return {
            position: testCase.position,
            passed: result.passed,
            verdict: result.verdict,
            executionStatus: result.executionStatus,
            timeMs: result.timeMs,
            memoryKb: result.memoryKb,
            stdout: result.stdout,
            stderr: result.stderr,
            compileOutput: result.compileOutput,
            stdoutTruncated: result.stdoutTruncated,
            stderrTruncated: result.stderrTruncated,
            compileOutputTruncated: result.compileOutputTruncated,
            outputTruncated: result.outputTruncated,
          };
        }),
      });
    }

    if (customInput !== undefined) {
      const customResult = validateRunExecutionResult(await judge0.runSingle({
        sourceCode,
        languageName: language,
        stdin: customInput,
        timeLimitMs,
        memoryLimitKb,
        executionContext: runExecution.context,
      }));
      results.push({
        type: 'custom',
        input: customInput,
        passed: customResult.passed,
        verdict: customResult.verdict,
        executionStatus: customResult.executionStatus,
        timeMs: customResult.timeMs,
        memoryKb: customResult.memoryKb,
        stdout: customResult.stdout,
        stderr: customResult.stderr,
        compileOutput: customResult.compileOutput,
        stdoutTruncated: customResult.stdoutTruncated,
        stderrTruncated: customResult.stderrTruncated,
        compileOutputTruncated: customResult.compileOutputTruncated,
        outputTruncated: customResult.outputTruncated,
      });
    }

    return { results };
  } finally {
    runExecution.clear();
    releaseExecution();
  }
}

async function submitSolution(actor, contestId, problemId, payload) {
  if (actor?.role !== 'STUDENT') throw httpError(403, 'Only students can submit solutions.');
  uuid.parse(contestId);
  uuid.parse(problemId);
  const { sourceCode, language } = submitPayloadSchema.parse(payload);
  if (!isCodingExecutionAvailable()) throw providerUnavailableError('JUDGE0_NOT_CONFIGURED', getCodingExecutionReadiness().message);

  return prisma.$transaction(async (tx) => {
    // Lock contest to check status and deadline
    await tx.$queryRaw`SELECT "id" FROM "CodingContest" WHERE "id" = ${contestId}::uuid FOR UPDATE`;

    const contest = await codingSecurityService.getContestAccess(tx, actor, contestId);
    const now = await codingSecurityService.getDatabaseNow(tx);

    const { registration } = await codingSecurityService.assertStudentEligibility(tx, actor, contest, now);

    if (!registration || registration.status !== 'APPROVED') {
      throw httpError(403, 'An approved contest registration is required for submission.');
    }
    const participant = await tx.codingContestParticipant.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } }, select: { id: true, startedAt: true } });
    codingSecurityService.assertContestExecutionWindow(contest, participant, now);
    const problem = await tx.codingProblem.findUnique({
      where: { id: problemId },
      include: { testCases: { orderBy: { position: 'asc' } } },
    });

    if (!problem || problem.contestId !== contestId) throw httpError(404, 'Problem not found in this contest.');
    if ((problem.languages?.length && !problem.languages.map((item) => item.toLowerCase()).includes(language.toLowerCase())) || (contest.allowedLanguages?.length && !contest.allowedLanguages.includes(language.toLowerCase()))) {
      throw httpError(422, 'This programming language is not allowed for this problem.');
    }

    const submissionCount = await tx.codingContestSubmission.count({
      where: { contestId, problemId, userId: actor.id },
    });

    if (submissionCount >= contest.maxAttempts) {
      throw httpError(409, `Maximum attempts (${contest.maxAttempts}) reached for this problem.`);
    }
    const lastSubmission = await tx.codingContestSubmission.findFirst({
      where: { contestId, problemId, userId: actor.id },
      orderBy: { attemptNumber: 'desc' },
      select: { attemptNumber: true },
    });
    const attemptNumber = (lastSubmission?.attemptNumber || 0) + 1;

    // Create submission record
    const submission = await tx.codingContestSubmission.create({
      data: {
        contestId,
        problemId,
        userId: actor.id,
        participantId: participant.id,
        language,
        sourceCode,
        verdict: 'QUEUED',
        attemptNumber,
      },
      include: { user: { select: { id: true, name: true, email: true } } },
    });

    // Create judge job
    const judgeJob = await tx.codingJudgeJob.create({
      data: { submissionId: submission.id },
    });

    // Create test result records (pre-allocated)
    const testResults = await tx.codingSubmissionTestResult.createMany({
      data: problem.testCases.map((tc, idx) => ({
        submissionId: submission.id,
        position: idx + 1,
        passed: false,
        verdict: 'QUEUED',
      })),
      skipDuplicates: true,
    });

    return { submission, judgeJob };
  }, { isolationLevel: 'Serializable' });
}

async function getSubmissionStatus(actor, contestId, submissionId) {
  if (!['ADMIN', 'FACULTY', 'STUDENT'].includes(actor?.role)) throw httpError(403, 'Access denied.');
  uuid.parse(contestId);
  uuid.parse(submissionId);

  const where = actor.role === 'STUDENT'
    ? {
      id: submissionId,
      contestId,
      userId: actor.id,
      contest: { is: codingSecurityService.studentContestAccessWhere(actor.id) },
    }
    : { id: submissionId, contestId };
  const submission = await prisma.codingContestSubmission.findFirst({
    where,
    include: {
      problem: { select: { id: true, title: true } },
      judgeJob: true,
      testResults: { orderBy: { position: 'asc' } },
    },
  });

  if (!submission) throw httpError(404, 'Submission not found.');
  if (actor.role === 'FACULTY') {
    const contest = await prisma.codingContest.findUnique({ where: { id: submission.contestId }, select: { creatorId: true, assignment: { select: { facultyId: true } } } });
    if (!contest || (contest.creatorId !== actor.id && contest.assignment?.facultyId !== actor.id)) throw httpError(403, 'You do not have permission to view this submission.');
  } else if (actor.role === 'STUDENT') {
    const participant = await prisma.codingContestParticipant.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } }, select: { id: true } });
    if (!participant || (submission.participantId && participant.id !== submission.participantId)) throw httpError(404, 'Submission not found.');
  }
  if (actor.role === 'STUDENT') {
    return { id: submission.id, contestId: submission.contestId, problemId: submission.problemId, problem: submission.problem, language: submission.language, verdict: submission.verdict, score: Number(submission.score), passedTestCases: submission.passedTestCases, totalTestCases: submission.totalTestCases, executionTimeMs: submission.executionTimeMs, memoryUsedKb: submission.memoryUsedKb, compileOutput: submission.compileOutput, createdAt: submission.createdAt, judgedAt: submission.judgedAt };
  }
  return submission;
}

async function rejudgeSubmission(actor, submissionId) {
  requireAdminOrFaculty(actor);
  uuid.parse(submissionId);
  if (!isCodingExecutionAvailable()) throw providerUnavailableError('JUDGE0_NOT_CONFIGURED', getCodingExecutionReadiness().message);

  return prisma.$transaction(async (tx) => {
    const submission = await tx.codingContestSubmission.findUnique({
      where: { id: submissionId },
      include: { problem: { include: { testCases: true } } },
    });

    if (!submission) throw httpError(404, 'Submission not found.');

    // Update verdict to QUEUED to trigger rejudge
    const updated = await tx.codingContestSubmission.update({
      where: { id: submissionId },
      data: {
        verdict: 'QUEUED',
        score: 0,
        passedTestCases: 0,
        totalTestCases: submission.problem.testCases.length,
        executionTimeMs: null,
        memoryUsedKb: null,
        compileOutput: null,
        testCaseResults: null,
        judgedAt: null,
        rejudgeCount: { increment: 1 },
      },
      include: { judgeJob: true },
    });

    // Update or create judge job
    if (updated.judgeJob) {
      await tx.codingJudgeJob.update({
        where: { id: updated.judgeJob.id },
        data: { status: 'QUEUED', attempts: 0, lastError: null },
      });
    } else {
      await tx.codingJudgeJob.create({ data: { submissionId: updated.id } });
    }

    return updated;
  }, { isolationLevel: 'Serializable' });
}

async function listSubmissions(actor, contestId, filters = {}) {
  requireAdminOrFaculty(actor);
  uuid.parse(contestId);

  await getContestForManagement(prisma, contestId, actor);

  const page = Math.max(Number(filters.page || 1), 1);
  const limit = Math.min(Math.max(Number(filters.limit || 20), 1), 100);
  const where = { contestId };

  if (filters.userId) {
    uuid.parse(filters.userId);
    where.userId = filters.userId;
  }

  if (filters.verdict) where.verdict = String(filters.verdict);

  const [items, total] = await Promise.all([
    prisma.codingContestSubmission.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        user: { select: { id: true, name: true, email: true } },
        problem: { select: { id: true, title: true } },
        judgeJob: true,
      },
    }),
    prisma.codingContestSubmission.count({ where }),
  ]);

  return { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function getContestLeaderboard(actor, contestId) {
  uuid.parse(contestId);

  if (actor?.role === 'STUDENT') {
    const contest = await codingSecurityService.getContestAccess(prisma, actor, contestId);
    if (!contest.resultsReleased) throw httpError(403, 'Contest results have not been released yet.');
    const participant = await prisma.codingContestParticipant.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } }, select: { id: true } });
    if (!participant) throw httpError(403, 'An authorized contest participation is required to view the leaderboard.');
  } else {
    requireAdminOrFaculty(actor);
    await getContestForManagement(prisma, contestId, actor);
  }

  const participants = await prisma.codingContestParticipant.findMany({
    where: { contestId },
    orderBy: [{ score: 'desc' }, { finishedAt: 'asc' }],
    include: {
      user: { select: { id: true, name: true, email: true } },
      _count: { select: { submissions: { where: { verdict: 'ACCEPTED' } } } },
    },
  });

  return participants.map((p, idx) => ({
    rank: idx + 1,
    userId: p.userId,
    name: p.user.name,
    email: actor.role === 'STUDENT' ? undefined : p.user.email,
    score: Number(p.score),
    problemsSolved: p._count.submissions,
    lastAcceptedAt: p.finishedAt,
  }));
}

module.exports = {
  runCustomCode,
  submitSolution,
  getSubmissionStatus,
  rejudgeSubmission,
  listSubmissions,
  getContestLeaderboard,
  validateRunPayload,
  validateRunIdentifiers,
  validateSampleCases,
  createExecutionAdmission,
};
