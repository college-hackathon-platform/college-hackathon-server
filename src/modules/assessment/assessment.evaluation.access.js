const { httpError } = require('./assessment.access');

/**
 * Evaluation authorization.
 *
 * - ADMIN may access evaluation operations for every assessment.
 * - FACULTY may access evaluation operations for assessments linked to an event
 *   they were explicitly assigned to through EventFacultyAssignment.
 * - Any authenticated user (including STUDENT-role accounts used by external
 *   evaluators, since self-registration only creates STUDENT accounts) who holds
 *   an ACCEPTED AssessmentEvaluatorInvitation for the specific assessment may
 *   access evaluation operations for that assessment only.
 * - Users without an accepted invitation or an authorized assignment are rejected.
 */
async function getEvaluationAssessment(db, assessmentId) {
  const assessment = await db.assessment.findUnique({
    where: { id: assessmentId },
    select: {
      id: true,
      creatorId: true,
      eventId: true,
      title: true,
      status: true,
      totalMarks: true,
      passingScore: true,
      scorePrecision: true,
      scoreRoundingMode: true,
      allowNegativeTotalScore: true,
      resultVisibility: true,
      closesAt: true,
    },
  });
  if (!assessment) throw httpError(404, 'Assessment not found.');
  return assessment;
}

async function findAcceptedInvitation(db, assessmentId, userId) {
  return db.assessmentEvaluatorInvitation.findFirst({
    where: {
      assessmentId,
      acceptedByUserId: userId,
      status: 'ACCEPTED',
    },
    select: { id: true },
  });
}

async function assertEvaluationAccess(db, evaluator, assessmentId) {
  const assessment = await getEvaluationAssessment(db, assessmentId);
  if (!evaluator) {
    throw httpError(403, 'You do not have permission to access evaluation data.');
  }
  if (evaluator.role === 'ADMIN') {
    return assessment;
  }
  // Accepted invitation grants access regardless of the account role, because
  // external evaluators register through the public signup (STUDENT accounts).
  const acceptedInvitation = await findAcceptedInvitation(db, assessmentId, evaluator.id);
  if (acceptedInvitation) {
    return assessment;
  }
  if (evaluator.role === 'FACULTY') {
    if (!assessment.eventId) {
      throw httpError(403, 'You are not assigned to this assessment event.');
    }
    const assignment = await db.eventFacultyAssignment.findUnique({
      where: { eventId_facultyId: { eventId: assessment.eventId, facultyId: evaluator.id } },
      select: { id: true },
    });
    if (assignment) {
      return assessment;
    }
    throw httpError(403, 'You are not assigned to this assessment event.');
  }
  throw httpError(403, 'You do not have permission to access evaluation data.');
}

module.exports = {
  assertEvaluationAccess,
  getEvaluationAssessment,
};
