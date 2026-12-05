function httpError(statusCode, message, errors = null) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (errors) error.errors = errors;
  return error;
}

async function lockAssessment(tx, assessmentId) {
  await tx.$queryRaw`SELECT "id" FROM "Assessment" WHERE "id" = ${assessmentId}::uuid FOR UPDATE`;
}

function normalizeActor(actor) {
  // Accepts either a plain user id (legacy callers, treated as non-admin) or an
  // authenticated user object { id, role }.
  if (typeof actor === 'string') return { id: actor, role: 'FACULTY' };
  return actor || {};
}

async function getOwnedAssessment(db, assessmentId, actorInput) {
  const actor = normalizeActor(actorInput);
  const assessment = await db.assessment.findFirst({
    where: { id: assessmentId, ...(actor.role === 'ADMIN' ? {} : { creatorId: actor.id }) },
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

  if (!assessment) throw httpError(404, 'Assessment not found.');
  return assessment;
}

async function assertDraftAssessment(tx, assessmentId, actorInput, { checkAttempts = false } = {}) {
  const actor = normalizeActor(actorInput);
  await lockAssessment(tx, assessmentId);
  const assessment = await getOwnedAssessment(tx, assessmentId, actor);
  if (assessment.status !== 'DRAFT') {
    throw httpError(409, 'Only draft assessments can be modified.');
  }

  if (checkAttempts) {
    const attempts = await tx.assessmentAttempt.count({ where: { assessmentId } });
    if (attempts > 0) {
      throw httpError(409, 'An assessment with attempt history cannot be modified.');
    }
  }
  return assessment;
}

module.exports = {
  assertDraftAssessment,
  getOwnedAssessment,
  httpError,
  lockAssessment,
};
