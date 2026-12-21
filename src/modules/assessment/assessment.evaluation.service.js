const prisma = require('../../config/database');
const { httpError, lockAssessment } = require('./assessment.access');
const gradingService = require('./assessment.grading.service');
const { assertEvaluationAccess, getEvaluationAssessment } = require('./assessment.evaluation.access');

const SUBMITTED_ATTEMPT_STATUSES = gradingService.SUBMITTED_ATTEMPT_STATUSES;

function decimalValue(value) {
  if (value === null || value === undefined) return null;
  const text = value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return text || '0';
}

function serializeAssessmentForEvaluator(assessment, summary) {
  return {
    id: assessment.id,
    eventId: assessment.eventId,
    title: assessment.title,
    status: assessment.status,
    closesAt: assessment.closesAt,
    totalMarks: decimalValue(assessment.totalMarks),
    passingScore: decimalValue(assessment.passingScore),
    scorePrecision: assessment.scorePrecision,
    scoreRoundingMode: assessment.scoreRoundingMode,
    evaluation: summary,
  };
}

function serializeEvaluation(evaluation, questionMarks) {
  const revisions = [...(evaluation.revisions || [])].sort(
    (left, right) => right.revision - left.revision,
  );
  return {
    id: evaluation.id,
    assessmentAttemptId: evaluation.assessmentAttemptId,
    assessmentQuestionId: evaluation.assessmentQuestionId,
    assessmentId: evaluation.assessmentId,
    score: decimalValue(evaluation.score),
    maximumMarks: decimalValue(questionMarks),
    feedback: evaluation.feedback ?? null,
    comment: evaluation.comment ?? null,
    status: evaluation.status,
    revision: revisions[0]?.revision ?? 0,
    evaluatedAt: evaluation.evaluatedAt,
    updatedAt: evaluation.updatedAt,
    revisions: revisions.map((revision) => ({
      id: revision.id,
      revision: revision.revision,
      score: decimalValue(revision.score),
      feedback: revision.feedback ?? null,
      comment: revision.comment ?? null,
      status: revision.status,
      evaluatedAt: revision.evaluatedAt,
      createdAt: revision.createdAt,
      evaluator: revision.evaluator
        ? { id: revision.evaluator.id, name: revision.evaluator.name }
        : null,
    })),
  };
}

/**
 * Objective (automatically graded) questions without a persisted evaluation yet
 * are reported as PENDING; manual questions without an evaluation are reported
 * as null so the evaluator knows evaluation has not started.
 */
function placeholderEvaluation() {
  return {
    id: null,
    score: null,
    maximumMarks: null,
    feedback: null,
    comment: null,
    status: 'PENDING',
    revision: 0,
    evaluatedAt: null,
    updatedAt: null,
    revisions: [],
  };
}

/**
 * Resolves the assessmentWhere filter for listing assessments.
 * ADMIN -> every assessment; FACULTY -> assessments of assigned events plus
 * assessments with an accepted invitation; other authenticated users -> only
 * assessments where they have an accepted invitation.
 */
async function resolveAssessmentWhere(evaluator) {
  if (evaluator.role === 'ADMIN') return {};
  const where = { OR: [] };
  const invitations = await prisma.assessmentEvaluatorInvitation.findMany({
    where: { acceptedByUserId: evaluator.id, status: 'ACCEPTED' },
    select: { assessmentId: true },
  });
  if (invitations.length) {
    where.OR.push({ id: { in: invitations.map((inv) => inv.assessmentId) } });
  }
  if (evaluator.role === 'FACULTY') {
    const assignments = await prisma.eventFacultyAssignment.findMany({
      where: { facultyId: evaluator.id },
      select: { eventId: true },
    });
    if (assignments.length) {
      where.OR.push({ eventId: { in: assignments.map((assignment) => assignment.eventId) } });
    }
  }
  if (!where.OR.length) {
    // Matches nothing: the evaluator has no assignment and no accepted invitation.
    return { id: { in: [] } };
  }
  return where;
}

async function getAssessmentEvaluationSummary(evaluator, assessmentId, tx = prisma) {
  const assessment = await assertEvaluationAccess(tx, evaluator, assessmentId);
  const db = tx;
  const [
    descriptiveQuestionCount,
    submittedAttempts,
    pendingManualEvaluations,
    completedManualEvaluations,
    pendingAttemptsGrouped,
    results,
  ] = await Promise.all([
    db.assessmentQuestion.count({
      where: { assessmentId, questionType: 'DESCRIPTIVE', gradingMode: 'MANUAL' },
    }),
    db.assessmentAttempt.count({
      where: { assessmentId, status: { in: SUBMITTED_ATTEMPT_STATUSES } },
    }),
    db.assessmentEvaluation.count({
      where: {
        assessmentId,
        status: { in: ['PENDING', 'IN_PROGRESS', 'RETURNED'] },
        question: { is: { questionType: 'DESCRIPTIVE', gradingMode: 'MANUAL' } },
      },
    }),
    db.assessmentEvaluation.count({
      where: {
        assessmentId,
        status: 'COMPLETED',
        question: { is: { questionType: 'DESCRIPTIVE', gradingMode: 'MANUAL' } },
      },
    }),
    db.assessmentAttempt.findMany({
      where: { assessmentId, status: { in: SUBMITTED_ATTEMPT_STATUSES } },
      select: {
        id: true,
        evaluations: {
          where: { question: { is: { questionType: 'DESCRIPTIVE', gradingMode: 'MANUAL' } } },
          select: { status: true },
        },
      },
    }),
    db.assessmentResult.findMany({
      where: { attempt: { is: { assessmentId } } },
      select: { status: true },
    }),
  ]);
  const fullyEvaluatedAttempts = submittedAttempts > 0 && descriptiveQuestionCount === 0
    ? submittedAttempts
    : pendingAttemptsGrouped.filter((attempt) => (
      attempt.evaluations.length === descriptiveQuestionCount
      && descriptiveQuestionCount > 0
      && attempt.evaluations.every((evaluation) => evaluation.status === 'COMPLETED')
    )).length;
  const releasedResults = results.filter((result) => result.status === 'RELEASED').length;
  return {
    descriptiveQuestions: descriptiveQuestionCount,
    submittedAttempts,
    pendingManualEvaluations,
    completedManualEvaluations,
    fullyEvaluatedAttempts,
    releasedResults,
    evaluationCompletionStatus: submittedAttempts === 0
      ? 'NOT_STARTED'
      : fullyEvaluatedAttempts === submittedAttempts
        ? 'COMPLETED'
        : 'AWAITING_EVALUATION',
  };
}

async function listAssignedAssessments(evaluator, filters) {
  const where = await resolveAssessmentWhere(evaluator);
  // An empty scope means the caller has no accepted invitation and no faculty
  // assignment: they are not an evaluator and must not see the workspace.
  if (evaluator.role !== 'ADMIN'
    && Array.isArray(where.id?.in)
    && where.id.in.length === 0
    && (!where.OR || where.OR.length === 0)) {
    throw httpError(403, 'You do not have evaluator access to any assessment.');
  }
  if (filters.search) {
    where.title = { contains: filters.search, mode: 'insensitive' };
  }
  const [items, total] = await Promise.all([
    prisma.assessment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
      select: { id: true, title: true, status: true, closesAt: true, createdAt: true },
    }),
    prisma.assessment.count({ where }),
  ]);
  const itemsWithSummary = await Promise.all(items.map(async (item) => ({
    ...item,
    evaluation: await getAssessmentEvaluationSummary(evaluator, item.id),
  })));
  return {
    items: itemsWithSummary,
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.limit)),
    },
  };
}

async function getAssessmentEvaluation(evaluator, assessmentId) {
  const assessment = await assertEvaluationAccess(prisma, evaluator, assessmentId);
  const summary = await getAssessmentEvaluationSummary(evaluator, assessmentId);
  return {
    assessment: serializeAssessmentForEvaluator(assessment, summary),
  };
}

/**
 * Lists submitted attempts of one assessment for the evaluation queue, with the
 * per-attempt descriptive evaluation progress.
 */
async function listAttemptQueue(evaluator, assessmentId, filters) {
  await assertEvaluationAccess(prisma, evaluator, assessmentId);
  const where = {
    assessmentId,
    status: { in: SUBMITTED_ATTEMPT_STATUSES },
  };
  if (filters.search) {
    where.enrollment = {
      is: {
        user: {
          OR: [
            { name: { contains: filters.search, mode: 'insensitive' } },
            { email: { contains: filters.search, mode: 'insensitive' } },
          ],
        },
      },
    };
  }
  const [attempts, total, descriptiveQuestionCount] = await Promise.all([
    prisma.assessmentAttempt.findMany({
      where,
      orderBy: [
        { submittedAt: 'asc' },
        { attemptNumber: 'asc' },
      ],
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
      select: {
        id: true,
        attemptNumber: true,
        status: true,
        submittedAt: true,
        startedAt: true,
        expiresAt: true,
        submission: { select: { source: true, submittedAt: true } },
        enrollment: {
          select: {
            id: true,
            user: { select: { id: true, name: true, email: true } },
            team: { select: { id: true, name: true } },
          },
        },
        evaluations: {
          select: {
            id: true,
            status: true,
            question: {
              select: { id: true, questionType: true, gradingMode: true },
            },
          },
        },
      },
    }),
    prisma.assessmentAttempt.count({ where }),
    prisma.assessmentQuestion.count({
      where: { assessmentId, questionType: 'DESCRIPTIVE', gradingMode: 'MANUAL' },
    }),
  ]);

  const items = attempts.map((attempt) => {
    const manualEvaluations = attempt.evaluations.filter(
      (evaluation) => evaluation.question.questionType === 'DESCRIPTIVE'
        && evaluation.question.gradingMode === 'MANUAL',
    );
    const completed = manualEvaluations.filter(
      (evaluation) => evaluation.status === 'COMPLETED',
    ).length;
    const queueStatus = descriptiveQuestionCount === 0
      ? 'COMPLETED'
      : completed === descriptiveQuestionCount
        ? 'COMPLETED'
        : completed > 0
          ? 'AWAITING_MANUAL'
          : 'PENDING';
    return {
      id: attempt.id,
      attemptNumber: attempt.attemptNumber,
      status: attempt.status,
      submittedAt: attempt.submission?.submittedAt || attempt.submittedAt,
      submissionSource: attempt.submission?.source || null,
      student: {
        id: attempt.enrollment.user.id,
        name: attempt.enrollment.user.name,
        email: attempt.enrollment.user.email,
        ...(attempt.enrollment.team ? { team: { id: attempt.enrollment.team.id, name: attempt.enrollment.team.name } } : {}),
      },
      evaluationProgress: {
        totalDescriptiveQuestions: descriptiveQuestionCount,
        completedDescriptiveEvaluations: completed,
        pendingDescriptiveEvaluations: descriptiveQuestionCount - completed,
      },
      queueStatus,
    };
  });
  const filteredItems = filters.evaluationStatus
    ? items.filter((item) => item.queueStatus === filters.evaluationStatus)
    : items;
  return {
    items: filteredItems,
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.limit)),
    },
  };
}

async function assertSubmittedAttemptInAssessment(db, attemptId, assessmentId) {
  const attempt = await db.assessmentAttempt.findUnique({
    where: { id: attemptId },
    select: {
      id: true,
      assessmentId: true,
      status: true,
      attemptNumber: true,
      submittedAt: true,
      submission: { select: { source: true, submittedAt: true } },
    },
  });
  if (!attempt || attempt.assessmentId !== assessmentId) {
    throw httpError(404, 'Assessment attempt not found.');
  }
  if (!SUBMITTED_ATTEMPT_STATUSES.includes(attempt.status)) {
    throw httpError(409, 'Only submitted attempts can be evaluated.');
  }
  return attempt;
}

/**
 * Attempt detail for the evaluator: student answers for descriptive questions,
 * maximum marks, rubric and current evaluation state. Objective answer keys,
 * other students' data and coding execution artifacts are never returned.
 */
async function getAttemptEvaluationDetail(evaluator, assessmentId, attemptId) {
  await assertEvaluationAccess(prisma, evaluator, assessmentId);
  return prisma.$transaction(async (tx) => {
    const attempt = await assertSubmittedAttemptInAssessment(tx, attemptId, assessmentId);
    const [questions, answers, evaluations] = await Promise.all([
      tx.assessmentQuestion.findMany({
        where: { assessmentId },
        orderBy: { position: 'asc' },
        select: {
          id: true,
          questionType: true,
          gradingMode: true,
          prompt: true,
          position: true,
          marks: true,
          negativeMarks: true,
          rubric: true,
        },
      }),
      tx.assessmentAnswer.findMany({
        where: { assessmentAttemptId: attemptId },
        select: {
          id: true,
          assessmentQuestionId: true,
          answerText: true,
          revision: true,
          savedAt: true,
        },
      }),
      tx.assessmentEvaluation.findMany({
        where: { assessmentAttemptId: attemptId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          assessmentQuestionId: true,
          score: true,
          feedback: true,
          comment: true,
          status: true,
          evaluatedAt: true,
          updatedAt: true,
          revisions: {
            orderBy: { revision: 'desc' },
            select: {
              id: true,
              revision: true,
              score: true,
              feedback: true,
              comment: true,
              status: true,
              evaluatedAt: true,
              createdAt: true,
              evaluator: { select: { id: true, name: true } },
            },
          },
        },
      }),
    ]);
    const answersByQuestion = new Map(answers.map((answer) => [answer.assessmentQuestionId, answer]));
    const evaluationsByQuestion = new Map(
      evaluations.map((evaluation) => [evaluation.assessmentQuestionId, evaluation]),
    );
    const items = questions.map((question) => {
      const answer = answersByQuestion.get(question.id) || null;
      const evaluation = evaluationsByQuestion.get(question.id) || null;
      return {
        question: {
          id: question.id,
          questionType: question.questionType,
          gradingMode: question.gradingMode,
          prompt: question.prompt,
          position: question.position,
          marks: decimalValue(question.marks),
          rubric: question.rubric ?? null,
        },
        answer: answer && ['DESCRIPTIVE', 'SHORT_ANSWER', 'CODING'].includes(question.questionType)
          ? {
            id: answer.id,
            answerText: answer.answerText,
            revision: answer.revision,
            savedAt: answer.savedAt,
          }
          : null,
        evaluation: evaluation
          ? serializeEvaluation(evaluation, question.marks)
          : (question.gradingMode === 'AUTOMATIC' ? placeholderEvaluation() : null),
      };
    });
    const descriptiveTotal = questions.filter(
      (question) => question.questionType === 'DESCRIPTIVE' && question.gradingMode === 'MANUAL',
    ).length;
    const completedDescriptive = items.filter(
      (item) => item.question.questionType === 'DESCRIPTIVE'
        && item.question.gradingMode === 'MANUAL'
        && item.evaluation?.status === 'COMPLETED',
    ).length;
    return {
      attempt: {
        id: attempt.id,
        attemptNumber: attempt.attemptNumber,
        status: attempt.status,
        submittedAt: attempt.submission?.submittedAt || attempt.submittedAt,
        submissionSource: attempt.submission?.source || null,
      },
      progress: {
        totalDescriptiveQuestions: descriptiveTotal,
        completedDescriptiveEvaluations: completedDescriptive,
        pendingDescriptiveEvaluations: descriptiveTotal - completedDescriptive,
      },
      items,
    };
  }, { timeout: 10000 });
}

function assertDescriptiveQuestion(question) {
  if (question.questionType !== 'DESCRIPTIVE' || question.gradingMode !== 'MANUAL') {
    throw httpError(422, 'Only manually graded descriptive questions can be evaluated.');
  }
}

/**
 * Saves (or revises) a manual evaluation for one descriptive answer.
 *
 * - Runs in a transaction: evaluation row, revision row and (when all required
 *   evaluations are complete) the attempt result are written atomically.
 * - Evaluator identity always comes from the authenticated user, never from the payload.
 * - `expectedRevision` enables optimistic concurrency: a stale request fails with 409
 *   instead of silently overwriting another evaluator's update.
 * - Objective evaluations are never touched; the score aggregation in
 *   gradingService.evaluateSubmittedAttempt reuses the existing objective scores.
 */
async function saveAnswerEvaluation(evaluator, assessmentId, attemptId, answerId, payload) {
  const assessment = await getEvaluationAssessment(prisma, assessmentId);
  await assertEvaluationAccess(prisma, evaluator, assessmentId);
  const evaluatorId = evaluator.id;

  return prisma.$transaction(async (tx) => {
    await lockAssessment(tx, assessmentId);
    const attempt = await assertSubmittedAttemptInAssessment(tx, attemptId, assessmentId);
    const answer = await tx.assessmentAnswer.findUnique({
      where: { id: answerId },
      select: {
        id: true,
        assessmentAttemptId: true,
        assessmentQuestionId: true,
        assessmentId: true,
      },
    });
    if (!answer
      || answer.assessmentAttemptId !== attemptId
      || answer.assessmentId !== assessmentId) {
      throw httpError(404, 'Assessment answer not found.');
    }
    const question = await tx.assessmentQuestion.findUnique({
      where: { id: answer.assessmentQuestionId },
      select: {
        id: true,
        questionType: true,
        gradingMode: true,
        marks: true,
        assessmentId: true,
      },
    });
    if (!question || question.assessmentId !== assessmentId) {
      throw httpError(404, 'Assessment question not found.');
    }
    assertDescriptiveQuestion(question);

    const maximumMinorUnits = gradingService.toMinorUnits(question.marks);
    const awardedMinorUnits = gradingService.toMinorUnits(
      payload.score.toFixed(2),
    );
    if (awardedMinorUnits < 0n) {
      throw httpError(422, 'Awarded marks cannot be negative.');
    }
    if (awardedMinorUnits > maximumMinorUnits) {
      throw httpError(422, 'Awarded marks cannot exceed the question maximum marks.');
    }
    const score = gradingService.fromMinorUnits(awardedMinorUnits);
    const evaluatedAt = new Date();
    const now = new Date();
    if (evaluatedAt > now) throw httpError(422, 'Evaluation timestamp cannot be in the future.');

    const existing = await tx.assessmentEvaluation.findUnique({
      where: {
        assessmentAttemptId_assessmentQuestionId: {
          assessmentAttemptId: attemptId,
          assessmentQuestionId: question.id,
        },
      },
      select: {
        id: true,
        status: true,
        revisions: { orderBy: { revision: 'desc' }, take: 1, select: { revision: true } },
      },
    });
    if (existing && payload.expectedRevision !== undefined) {
      const currentRevision = existing.revisions[0]?.revision || 0;
      if (payload.expectedRevision !== currentRevision) {
        const error = httpError(
          409,
          'This evaluation changed elsewhere. Reload the evaluation before retrying.',
        );
        error.errors = { currentRevision };
        throw error;
      }
    }

    let evaluation;
    if (existing) {
      const nextRevision = (existing.revisions[0]?.revision || 0) + 1;
      evaluation = await tx.assessmentEvaluation.update({
        where: { id: existing.id },
        data: {
          evaluatorId,
          score,
          feedback: payload.feedback ?? null,
          comment: payload.comment ?? null,
          status: payload.status ?? 'COMPLETED',
          evaluatedAt,
          updatedAt: evaluatedAt,
          revisions: {
            create: {
              revision: nextRevision,
              evaluatorId,
              score,
              feedback: payload.feedback ?? null,
              comment: payload.comment ?? null,
              status: payload.status ?? 'COMPLETED',
              evaluatedAt,
            },
          },
        },
        select: { id: true, assessmentQuestionId: true, status: true },
      });
    } else {
      evaluation = await tx.assessmentEvaluation.create({
        data: {
          assessmentAttemptId: attemptId,
          assessmentQuestionId: question.id,
          assessmentId,
          evaluatorId,
          score,
          feedback: payload.feedback ?? null,
          comment: payload.comment ?? null,
          status: payload.status ?? 'COMPLETED',
          evaluatedAt,
          revisions: {
            create: {
              revision: 1,
              evaluatorId,
              score,
              feedback: payload.feedback ?? null,
              comment: payload.comment ?? null,
              status: payload.status ?? 'COMPLETED',
              evaluatedAt,
            },
          },
        },
        select: { id: true, assessmentQuestionId: true, status: true },
      });
    }

    // Finalize the attempt result exactly like automatic grading does, so the
    // objective part is never recomputed and questions are never counted twice.
    await gradingService.evaluateSubmittedAttempt(tx, attemptId, attempt.submission?.submittedAt || attempt.submittedAt);

    const serialized = await tx.assessmentEvaluation.findUnique({
      where: { id: evaluation.id },
      select: {
        id: true,
        assessmentAttemptId: true,
        assessmentQuestionId: true,
        assessmentId: true,
        score: true,
        feedback: true,
        comment: true,
        status: true,
        evaluatedAt: true,
        updatedAt: true,
        revisions: {
          orderBy: { revision: 'desc' },
          select: {
            id: true,
            revision: true,
            score: true,
            feedback: true,
            comment: true,
            status: true,
            evaluatedAt: true,
            createdAt: true,
            evaluator: { select: { id: true, name: true } },
          },
        },
      },
    });
    return {
      evaluation: serializeEvaluation(serialized, question.marks),
      maximumMarks: decimalValue(question.marks),
    };
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

async function getAnswerEvaluationDetail(evaluator, assessmentId, attemptId, answerId) {
  await assertEvaluationAccess(prisma, evaluator, assessmentId);
  return prisma.$transaction(async (tx) => {
    const attempt = await assertSubmittedAttemptInAssessment(tx, attemptId, assessmentId);
    const answer = await tx.assessmentAnswer.findUnique({
      where: { id: answerId },
      select: {
        id: true,
        assessmentAttemptId: true,
        assessmentQuestionId: true,
        assessmentId: true,
      },
    });
    if (!answer
      || answer.assessmentAttemptId !== attemptId
      || answer.assessmentId !== assessmentId) {
      throw httpError(404, 'Assessment answer not found.');
    }
    const question = await tx.assessmentQuestion.findUnique({
      where: { id: answer.assessmentQuestionId },
      select: {
        id: true,
        questionType: true,
        gradingMode: true,
        marks: true,
        prompt: true,
        rubric: true,
        assessmentId: true,
      },
    });
    if (!question || question.assessmentId !== assessmentId) {
      throw httpError(404, 'Assessment question not found.');
    }
    assertDescriptiveQuestion(question);
    const evaluation = await tx.assessmentEvaluation.findUnique({
      where: {
        assessmentAttemptId_assessmentQuestionId: {
          assessmentAttemptId: attemptId,
          assessmentQuestionId: question.id,
        },
      },
      select: {
        id: true,
        assessmentAttemptId: true,
        assessmentQuestionId: true,
        assessmentId: true,
        score: true,
        feedback: true,
        comment: true,
        status: true,
        evaluatedAt: true,
        updatedAt: true,
        revisions: {
          orderBy: { revision: 'desc' },
          select: {
            id: true,
            revision: true,
            score: true,
            feedback: true,
            comment: true,
            status: true,
            evaluatedAt: true,
            createdAt: true,
            evaluator: { select: { id: true, name: true } },
          },
        },
      },
    });
    return {
      question: {
        id: question.id,
        prompt: question.prompt,
        marks: decimalValue(question.marks),
        rubric: question.rubric ?? null,
      },
      answer: {
        id: answer.id,
        answerText: answer.answerText ?? null,
        revision: answer.revision,
        savedAt: answer.savedAt,
      },
      evaluation: evaluation ? serializeEvaluation(evaluation, question.marks) : null,
    };
  }, { timeout: 10000 });
}

module.exports = {
  getAnswerEvaluationDetail,
  getAssessmentEvaluation,
  getAssessmentEvaluationSummary,
  getAttemptEvaluationDetail,
  listAssignedAssessments,
  listAttemptQueue,
  saveAnswerEvaluation,
};
