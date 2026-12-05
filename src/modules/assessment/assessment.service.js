const prisma = require('../../config/database');
const { assertDraftAssessment, getOwnedAssessment, httpError } = require('./assessment.access');
const {
  OBJECTIVE_QUESTION_TYPES,
  SUBMITTED_ATTEMPT_STATUSES,
} = require('./assessment.grading.service');

function normalizeActor(actor) {
  if (typeof actor === 'string') return { id: actor, role: 'FACULTY' };
  return actor || { id: null, role: null };
}

/**
 * Faculty may only create assessments through an accepted (or in-progress)
 * assessment creation assignment. Admins create assessments directly.
 */
async function assertFacultyCanCreateAssessment(tx, actor, payload) {
  if (actor.role === 'ADMIN') return null;

  const where = {
    moduleType: 'ASSESSMENT',
    facultyId: actor.id,
    status: { in: ['ACCEPTED', 'IN_PROGRESS'] },
  };
  if (payload.assignmentId) where.id = payload.assignmentId;

  const assignment = await tx.creationAssignment.findFirst({
    where,
    select: { id: true, status: true },
  });
  if (!assignment) {
    throw httpError(403, 'You need an accepted assessment creation assignment before creating an assessment.');
  }
  return assignment;
}

const ASSESSMENT_SELECT = {
  id: true,
  creatorId: true,
  eventId: true,
  title: true,
  instructions: true,
  status: true,
  enrollmentPolicy: true,
  opensAt: true,
  closesAt: true,
  durationMinutes: true,
  maxAttempts: true,
  passingScore: true,
  totalMarks: true,
  objectiveGradingPolicy: true,
  allowNegativeTotalScore: true,
  unansweredAnswerPolicy: true,
  scorePrecision: true,
  scoreRoundingMode: true,
  resultVisibility: true,
  version: true,
  publishedAt: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
};

const ASSESSMENT_DETAIL_SELECT = {
  ...ASSESSMENT_SELECT,
  event: { select: { id: true, title: true, status: true } },
  _count: { select: { questions: true, enrollments: true } },
};

function validateResultingSchedule(assessment) {
  if (assessment.opensAt && assessment.closesAt && assessment.closesAt <= assessment.opensAt) {
    throw httpError(422, 'Assessment close time must be after its open time.', {
      closesAt: 'Assessment close time must be after its open time.',
    });
  }
}

async function validateEventReference(db, eventId) {
  if (!eventId) return;
  const event = await db.event.findUnique({ where: { id: eventId }, select: { id: true } });
  if (!event) throw httpError(404, 'Event not found.');
}

async function createAssessment(actorInput, payload) {
  const actor = normalizeActor(actorInput);
  const { assignmentId, ...fields } = payload;
  return prisma.$transaction(async (tx) => {
    const assignment = await assertFacultyCanCreateAssessment(tx, actor, { assignmentId });
    await validateEventReference(tx, fields.eventId);
    const created = await tx.assessment.create({
      data: {
        ...fields,
        creatorId: actor.id,
        status: 'DRAFT',
        version: 1,
      },
      select: ASSESSMENT_SELECT,
    });
    if (assignment) {
      await tx.creationAssignment.update({
        where: { id: assignment.id },
        data: {
          targetAssessmentId: created.id,
          ...(assignment.status === 'ACCEPTED' ? { status: 'IN_PROGRESS' } : {}),
        },
      });
    }
    return created;
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

async function listAssessments(actorInput, filters) {
  const actor = normalizeActor(actorInput);
  const where = actor.role === 'ADMIN' ? {} : { creatorId: actor.id };
  if (filters.eventId) where.eventId = filters.eventId;
  if (filters.status) where.status = filters.status;
  if (filters.enrollmentPolicy) where.enrollmentPolicy = filters.enrollmentPolicy;
  if (filters.search) {
    where.OR = [
      { title: { contains: filters.search, mode: 'insensitive' } },
      { instructions: { contains: filters.search, mode: 'insensitive' } },
    ];
  }

  const [items, total] = await Promise.all([
    prisma.assessment.findMany({
      where,
      select: ASSESSMENT_SELECT,
      orderBy: { [filters.sortBy]: filters.sortOrder },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
    }),
    prisma.assessment.count({ where }),
  ]);
  return {
    items,
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
  };
}

async function getAssessment(actorInput, assessmentId) {
  const actor = normalizeActor(actorInput);
  const assessment = await prisma.assessment.findFirst({
    where: { id: assessmentId, ...(actor.role === 'ADMIN' ? {} : { creatorId: actor.id }) },
    select: ASSESSMENT_DETAIL_SELECT,
  });
  if (!assessment) throw httpError(404, 'Assessment not found.');
  const gradingSummary = await getAssessmentGradingSummary(assessmentId);
  return { ...assessment, gradingSummary };
}

async function getAssessmentGradingSummary(assessmentId) {
  const [
    objectiveQuestionCount,
    submittedAttempts,
    pendingEvaluations,
    pendingManualEvaluations,
    completedObjectiveGroups,
    fullyEvaluatedAttempts,
  ] = await Promise.all([
    prisma.assessmentQuestion.count({
      where: { assessmentId, questionType: { in: OBJECTIVE_QUESTION_TYPES } },
    }),
    prisma.assessmentAttempt.count({
      where: { assessmentId, status: { in: SUBMITTED_ATTEMPT_STATUSES } },
    }),
    prisma.assessmentEvaluation.count({
      where: {
        assessmentId,
        status: { in: ['PENDING', 'IN_PROGRESS', 'RETURNED'] },
      },
    }),
    prisma.assessmentEvaluation.count({
      where: {
        assessmentId,
        status: { in: ['PENDING', 'IN_PROGRESS', 'RETURNED'] },
        question: { is: { gradingMode: 'MANUAL' } },
      },
    }),
    prisma.assessmentEvaluation.groupBy({
      by: ['assessmentAttemptId'],
      where: {
        assessmentId,
        status: 'COMPLETED',
        question: { is: { questionType: { in: OBJECTIVE_QUESTION_TYPES } } },
        attempt: { is: { status: { in: SUBMITTED_ATTEMPT_STATUSES } } },
      },
      _count: { _all: true },
    }),
    prisma.assessmentResult.count({
      where: {
        status: { in: ['READY', 'RELEASED', 'WITHHELD'] },
        attempt: { is: { assessmentId } },
      },
    }),
  ]);
  const automaticallyEvaluatedAttempts = objectiveQuestionCount > 0
    ? completedObjectiveGroups.filter((group) => group._count._all === objectiveQuestionCount).length
    : 0;
  return {
    submittedAttempts,
    automaticallyEvaluatedAttempts,
    pendingEvaluations,
    pendingManualEvaluations,
    fullyEvaluatedAttempts,
    objectiveGradingStatus: objectiveQuestionCount === 0
      ? 'NOT_APPLICABLE'
      : submittedAttempts === 0
        ? 'NOT_STARTED'
        : automaticallyEvaluatedAttempts === submittedAttempts
          ? 'AUTOMATICALLY_EVALUATED'
          : 'PENDING',
    evaluationCompletionStatus: submittedAttempts === 0
      ? 'NOT_STARTED'
      : fullyEvaluatedAttempts === submittedAttempts
        ? 'COMPLETED'
        : 'AWAITING_EVALUATION',
  };
}

async function updateAssessment(actorInput, assessmentId, payload) {
  const actor = normalizeActor(actorInput);
  return prisma.$transaction(async (tx) => {
    const existing = await assertDraftAssessment(tx, assessmentId, actor, { checkAttempts: true });
    const resulting = { ...existing, ...payload };
    validateResultingSchedule(resulting);
    if (payload.eventId !== undefined) await validateEventReference(tx, payload.eventId);

    return tx.assessment.update({
      where: { id: assessmentId },
      data: { ...payload, version: { increment: 1 } },
      select: ASSESSMENT_SELECT,
    });
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

async function deleteAssessment(actorInput, assessmentId) {
  const actor = normalizeActor(actorInput);
  return prisma.$transaction(async (tx) => {
    await assertDraftAssessment(tx, assessmentId, actor, { checkAttempts: true });
    const [questions, enrollments] = await Promise.all([
      tx.assessmentQuestion.count({ where: { assessmentId } }),
      tx.assessmentEnrollment.count({ where: { assessmentId } }),
    ]);
    if (questions || enrollments) {
      throw httpError(409, 'An assessment with questions or enrollment history cannot be deleted.');
    }

    await tx.assessment.delete({ where: { id: assessmentId } });
    return { deleted: true };
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

module.exports = {
  createAssessment,
  deleteAssessment,
  getAssessment,
  listAssessments,
  updateAssessment,
};
