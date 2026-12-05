const prisma = require('../../config/database');
const {
  getOwnedAssessment,
  httpError,
  lockAssessment,
} = require('./assessment.access');
const {
  isValidAssessmentTransition,
  validatePublishReadiness,
} = require('./assessment.lifecycle.rules');

function normalizeActor(actor) {
  if (typeof actor === 'string') return { id: actor, role: 'FACULTY' };
  return actor || { id: null, role: null };
}

async function enrollMandatoryEventRoster(tx, assessment, now) {
  if (assessment.enrollmentPolicy !== 'MANDATORY' || !assessment.eventId) return 0;

  const registrations = await tx.eventRegistration.findMany({
    where: {
      eventId: assessment.eventId,
      status: 'CONFIRMED',
      team: { eventId: assessment.eventId, status: 'ACTIVE' },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      eventId: true,
      teamId: true,
      team: {
        select: {
          id: true,
          eventId: true,
          members: {
            where: {
              status: 'ACTIVE',
              user: { role: 'STUDENT', status: 'ACTIVE' },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { userId: true },
          },
        },
      },
    },
  });

  const byUserId = new Map();
  for (const registration of registrations) {
    if (registration.eventId !== assessment.eventId || registration.team.eventId !== assessment.eventId) continue;
    for (const member of registration.team.members) {
      if (!byUserId.has(member.userId)) {
        byUserId.set(member.userId, {
          assessmentId: assessment.id,
          userId: member.userId,
          registrationId: registration.id,
          teamId: registration.teamId,
          source: 'MANDATORY',
          status: 'ENROLLED',
          enrolledAt: now,
        });
      }
    }
  }

  if (byUserId.size === 0) return 0;
  const result = await tx.assessmentEnrollment.createMany({
    data: [...byUserId.values()],
    skipDuplicates: true,
  });
  return result.count;
}

async function transitionAssessment(adminId, assessmentId, requestedStatus) {
  return prisma.$transaction(async (tx) => {
    await lockAssessment(tx, assessmentId);
    const assessment = await getOwnedAssessment(tx, assessmentId, adminId);
    if (!isValidAssessmentTransition(assessment.status, requestedStatus)) {
      throw httpError(409, `Assessment cannot transition from ${assessment.status} to ${requestedStatus}.`);
    }

    if (requestedStatus === 'PUBLISHED') {
      const questions = await tx.assessmentQuestion.findMany({
        where: { assessmentId },
        orderBy: { position: 'asc' },
        select: {
          questionType: true,
          prompt: true,
          position: true,
          marks: true,
          negativeMarks: true,
          gradingMode: true,
          shortAnswerMatchMode: true,
          options: { select: { text: true, isCorrect: true }, orderBy: { position: 'asc' } },
        },
      });
      const issues = validatePublishReadiness(assessment, questions);
      if (issues.length) {
        throw httpError(422, 'Assessment is not ready to publish.', Object.fromEntries(
          issues.map((issue) => [issue.path, issue.message]),
        ));
      }

      const attempts = assessment.status === 'DRAFT'
        ? await tx.assessmentAttempt.count({ where: { assessmentId } })
        : 0;
      if (attempts > 0) {
        throw httpError(409, 'An assessment with attempt history cannot be republished.');
      }
      if (assessment.eventId) {
        const event = await tx.event.findUnique({
          where: { id: assessment.eventId },
          select: { id: true, status: true },
        });
        if (!event) throw httpError(404, 'Assessment event not found.');
        if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
          throw httpError(409, 'An assessment for a cancelled or completed event cannot be published.');
        }
      }
    }

    const now = new Date();
    const updated = await tx.assessment.update({
      where: { id: assessmentId },
      data: {
        status: requestedStatus,
        ...(requestedStatus === 'PUBLISHED' ? { publishedAt: assessment.publishedAt || now } : {}),
        ...(requestedStatus === 'ARCHIVED' ? { archivedAt: now } : {}),
      },
      select: {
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
      },
    });

    const mandatoryEnrollmentsCreated = requestedStatus === 'PUBLISHED'
      ? await enrollMandatoryEventRoster(tx, assessment, now)
      : 0;

    return { assessment: updated, mandatoryEnrollmentsCreated };
  }, { isolationLevel: 'Serializable', timeout: 30000 });
}

module.exports = {
  transitionAssessment,
};
