const prisma = require('../../config/database');
const { httpError } = require('./assessment.access');

async function getPublishedQuestionDetails(actor, assessmentId) {
  if (actor?.role !== 'STUDENT') throw httpError(403, 'Student assessment access required.');
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { id: true, title: true, status: true, instructions: true, opensAt: true, closesAt: true, durationMinutes: true, maxAttempts: true, passingScore: true, totalMarks: true, enrollmentPolicy: true, resultVisibility: true, event: { select: { title: true } }, _count: { select: { questions: true } }, questions: { orderBy: { position: 'asc' }, select: { id: true, position: true, questionType: true, prompt: true, marks: true, options: { orderBy: { position: 'asc' }, select: { id: true, text: true, position: true } } } }, enrollments: { where: { userId: actor.id }, select: { id: true, status: true, source: true, enrolledAt: true } } },
  });
  if (!assessment || assessment.status !== 'PUBLISHED') throw httpError(404, 'Assessment not found.');
  const enrollment = assessment.enrollments[0] || null;
  const canViewProblems = enrollment?.status === 'ENROLLED' || enrollment?.status === 'COMPLETED';
  return {
    assessment: { id: assessment.id, title: assessment.title, instructions: assessment.instructions, status: assessment.status, opensAt: assessment.opensAt, closesAt: assessment.closesAt, durationMinutes: assessment.durationMinutes, maxAttempts: assessment.maxAttempts, passingScore: assessment.passingScore == null ? null : Number(assessment.passingScore), totalMarks: assessment.totalMarks == null ? null : Number(assessment.totalMarks), enrollmentPolicy: assessment.enrollmentPolicy, resultVisibility: assessment.resultVisibility, event: assessment.event, questionCount: assessment._count.questions, enrollment },
    questions: canViewProblems ? assessment.questions.map((q) => ({ id: q.id, position: q.position, questionType: q.questionType, prompt: q.prompt, marks: Number(q.marks), options: q.questionType === 'CODING' ? [] : q.options.map((o) => ({ id: o.id, text: o.text, position: o.position })) })) : [],
  };
}

module.exports = { getPublishedQuestionDetails };
