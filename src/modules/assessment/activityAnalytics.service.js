const prisma = require('../../config/database');
const { httpError } = require('./assessment.access');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateId(value, name) {
  if (!UUID.test(String(value || ''))) throw httpError(400, `Invalid ${name} identifier.`);
  return value;
}

async function accessibleAssessment(actor, assessmentId) {
  validateId(assessmentId, 'assessment');
  const assessment = await prisma.assessment.findFirst({
    where: { id: assessmentId, ...(actor.role === 'ADMIN' ? {} : { creatorId: actor.id }) },
    select: { id: true, title: true, status: true, passingScore: true, totalMarks: true },
  });
  if (!assessment) throw httpError(404, 'Assessment not found.');
  return assessment;
}

async function accessibleContest(actor, contestId) {
  validateId(contestId, 'contest');
  const contest = await prisma.codingContest.findFirst({
    where: {
      id: contestId,
      ...(actor.role === 'ADMIN' ? {} : { OR: [{ creatorId: actor.id }, { assignment: { facultyId: actor.id } }] }),
    },
    select: { id: true, title: true, status: true, startsAt: true, endsAt: true, resultsReleased: true },
  });
  if (!contest) throw httpError(404, 'Coding contest not found.');
  return contest;
}

function percentage(part, total) {
  return total ? Number(((part / total) * 100).toFixed(2)) : 0;
}

async function assessmentAnalytics(actor, assessmentId) {
  if (!['ADMIN', 'FACULTY'].includes(actor?.role)) throw httpError(403, 'Analytics access denied.');
  const assessment = await accessibleAssessment(actor, assessmentId);
  const [enrollments, allAttempts, questions, answers, results] = await Promise.all([
    prisma.assessmentEnrollment.findMany({
      where: { assessmentId },
      select: {
        id: true, userId: true, status: true,
        user: { select: { name: true } },
        attempts: { orderBy: { attemptNumber: 'asc' }, select: { id: true, status: true, startedAt: true, submittedAt: true } },
      },
      take: 500,
    }),
    prisma.assessmentAttempt.groupBy({ by: ['status'], where: { assessmentId }, _count: { _all: true } }),
    prisma.assessmentQuestion.findMany({
      where: { assessmentId }, orderBy: { position: 'asc' },
      select: { id: true, position: true, prompt: true, questionType: true, marks: true },
    }),
    prisma.assessmentAnswer.findMany({
      where: { attempt: { assessmentId }, attempt: { status: { in: ['SUBMITTED', 'AUTO_SUBMITTED'] } } },
      select: {
        assessmentAttemptId: true, assessmentQuestionId: true, answerText: true,
        selectedOptions: { select: { assessmentQuestionOptionId: true } },
      },
    }),
    prisma.assessmentResult.findMany({
      where: { attempt: { assessmentId } },
      select: { assessmentAttemptId: true, status: true, totalScore: true, maximumScore: true, passed: true },
    }),
  ]);
  const submittedStatuses = new Set(['SUBMITTED', 'AUTO_SUBMITTED']);
  const submittedAttempts = enrollments.flatMap((e) => e.attempts.filter((a) => submittedStatuses.has(a.status)));
  const started = enrollments.reduce((sum, e) => sum + e.attempts.length, 0);
  const submitted = submittedAttempts.length;
  const resultByAttempt = new Map(results.map((r) => [r.assessmentAttemptId, r]));
  const resultPercentages = results.filter((r) => Number(r.maximumScore) > 0)
    .map((r) => Number(((Number(r.totalScore) / Number(r.maximumScore)) * 100).toFixed(2)));
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  const scoreBuckets = Array.from({ length: 10 }, (_, i) => ({ label: `${i * 10}-${(i + 1) * 10}%`, count: 0 }));
  for (const value of resultPercentages) scoreBuckets[Math.min(9, Math.max(0, Math.floor(value / 10)))].count += 1;
  const answeredByQuestion = new Map();
  for (const answer of answers) {
    if (!answer.answerText?.trim() && !answer.selectedOptions.length) continue;
    answeredByQuestion.set(answer.assessmentQuestionId, (answeredByQuestion.get(answer.assessmentQuestionId) || 0) + 1);
  }
  const questionStats = questions.map((q) => ({
    id: q.id, position: q.position, title: q.prompt.length > 140 ? `${q.prompt.slice(0, 137)}...` : q.prompt,
    questionType: q.questionType, marks: Number(q.marks), answered: answeredByQuestion.get(q.id) || 0,
    notAttempted: Math.max(0, submitted - (answeredByQuestion.get(q.id) || 0)),
  }));
  const countBy = (values) => values.reduce((acc, label) => {
    const row = acc.find((entry) => entry.label === label);
    if (row) row.count += 1; else acc.push({ label, count: 1 });
    return acc;
  }, []);
  const students = enrollments.map((e) => {
    const latest = [...e.attempts].reverse().find((a) => submittedStatuses.has(a.status));
    const r = latest ? resultByAttempt.get(latest.id) : null;
    return {
      userId: e.userId, name: e.user.name, enrollmentStatus: e.status, attempts: e.attempts.length,
      status: latest?.status || e.attempts.at(-1)?.status || 'NOT_STARTED',
      score: r ? Number(r.totalScore) : null, maximumScore: r ? Number(r.maximumScore) : null,
      percentage: r && Number(r.maximumScore) > 0 ? Number(((Number(r.totalScore) / Number(r.maximumScore)) * 100).toFixed(2)) : null,
      passed: r ? r.passed : null, resultStatus: r?.status || null,
    };
  });
  const durations = submittedAttempts.filter((a) => a.startedAt && a.submittedAt).map((a) => (a.submittedAt - a.startedAt) / 60000);
  const enrollmentCounts = countBy(enrollments.map((e) => e.status));
  return {
    assessment,
    metrics: {
      totalEnrolledStudents: enrollments.filter((e) => ['ENROLLED', 'COMPLETED'].includes(e.status)).length,
      enrollmentRecords: enrollments.length,
      enrollmentByStatus: enrollmentCounts,
      totalStartedAttempts: started, totalSubmittedAttempts: submitted,
      completionRate: percentage(submitted, started),
      averageScore: resultPercentages.length ? Number((resultPercentages.reduce((a, b) => a + b, 0) / resultPercentages.length).toFixed(2)) : null,
      highestScore: resultPercentages.length ? Math.max(...resultPercentages) : null,
      lowestScore: resultPercentages.length ? Math.min(...resultPercentages) : null,
      passed, failed,
      passRate: percentage(passed, results.length),
      attemptStatusDistribution: allAttempts.map((r) => ({ label: r.status, count: r._count._all })),
      scoreDistribution: scoreBuckets,
      averageDurationMinutes: durations.length ? Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(1)) : null,
      timeDataNote: 'Completion time is the interval between server-recorded start and submission timestamps.',
    },
    questions: questionStats,
    questionTypeDistribution: countBy(questions.map((q) => q.questionType.replaceAll('_', ' '))),
    marksDistribution: countBy(questions.map((q) => `${Number(q.marks)} marks`)),
    students,
  };
}

async function contestAnalytics(actor, contestId) {
  if (!['ADMIN', 'FACULTY'].includes(actor?.role)) throw httpError(403, 'Analytics access denied.');
  const contest = await accessibleContest(actor, contestId);
  const [registrations, participants, submissions, problems] = await Promise.all([
    prisma.codingRegistration.findMany({
      where: { contestId }, select: { userId: true, status: true, registeredAt: true, user: { select: { name: true } } }, take: 500,
    }),
    prisma.codingContestParticipant.findMany({
      where: { contestId }, select: { id: true, userId: true, startedAt: true, finishedAt: true, score: true, user: { select: { name: true } } }, take: 500,
    }),
    prisma.codingContestSubmission.findMany({
      where: { contestId }, select: { id: true, userId: true, problemId: true, language: true, verdict: true, score: true, createdAt: true }, take: 5000,
    }),
    prisma.codingProblem.findMany({
      where: { contestId }, orderBy: { position: 'asc' }, select: { id: true, position: true, title: true, difficulty: true, marks: true },
    }),
  ]);
  const regs = registrations.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
  const verdictCounts = submissions.reduce((acc, s) => { acc[s.verdict] = (acc[s.verdict] || 0) + 1; return acc; }, {});
  const accepted = verdictCounts.ACCEPTED || 0;
  const pending = ['PENDING', 'QUEUED', 'RUNNING'].reduce((sum, key) => sum + (verdictCounts[key] || 0), 0);
  const rejected = submissions.filter((s) => !['ACCEPTED', 'PENDING', 'QUEUED', 'RUNNING'].includes(s.verdict)).length;
  const solvedByUser = new Map();
  for (const s of submissions) if (s.verdict === 'ACCEPTED') {
    if (!solvedByUser.has(s.userId)) solvedByUser.set(s.userId, new Set());
    solvedByUser.get(s.userId).add(s.problemId);
  }
  const languageMap = new Map();
  for (const s of submissions) languageMap.set(s.language, (languageMap.get(s.language) || 0) + 1);
  const problemStats = problems.map((p) => {
    const list = submissions.filter((s) => s.problemId === p.id);
    const ok = list.filter((s) => s.verdict === 'ACCEPTED').length;
    return {
      id: p.id, position: p.position, title: p.title, difficulty: p.difficulty, marks: Number(p.marks),
      submissions: list.length, accepted: ok, acceptanceRate: percentage(ok, list.length), solvedBy: solvedByUser.size ? [...solvedByUser.values()].filter((set) => set.has(p.id)).length : 0,
    };
  });
  const participantByUser = new Map(participants.map((p) => [p.userId, p]));
  const leaderboard = participants.map((p) => ({
    userId: p.userId, name: p.user.name, score: Number(p.score), solved: solvedByUser.get(p.userId)?.size || 0,
    startedAt: p.startedAt, finishedAt: p.finishedAt,
  })).sort((a, b) => b.score - a.score || b.solved - a.solved || String(a.finishedAt || '').localeCompare(String(b.finishedAt || '')))
    .map((p, index) => ({ rank: index + 1, ...p, provisional: pending > 0 }));
  const students = registrations.map((r) => ({
    userId: r.userId, name: r.user.name, registrationStatus: r.status, registeredAt: r.registeredAt,
    started: Boolean(participantByUser.get(r.userId)?.startedAt),
    solved: solvedByUser.get(r.userId)?.size || 0, score: Number(participantByUser.get(r.userId)?.score || 0),
  }));
  const maxMarks = problems.reduce((sum, p) => sum + Number(p.marks), 0) || 1;
  const scoreBuckets = Array.from({ length: 10 }, (_, i) => ({ label: `${i * 10}-${(i + 1) * 10}%`, count: 0 }));
  for (const p of participants) {
    const pct = Math.max(0, Math.min(100, (Number(p.score) / maxMarks) * 100));
    scoreBuckets[Math.min(9, Math.floor(pct / 10))].count += 1;
  }
  const startedParticipants = participants.filter((p) => p.startedAt).length;
  const completedParticipants = participants.filter((p) => p.finishedAt).length;
  return {
    contest,
    metrics: {
      registrations: { PENDING: regs.PENDING || 0, APPROVED: regs.APPROVED || 0, REJECTED: regs.REJECTED || 0, CANCELLED: regs.CANCELLED || 0 },
      totalRegistrations: registrations.length,
      approvedParticipants: participants.length,
      startedParticipants, completedParticipants,
      totalSubmissions: submissions.length, acceptedSubmissions: accepted, rejectedSubmissions: rejected, pendingSubmissions: pending,
      acceptanceRate: percentage(accepted, submissions.length),
      verdictDistribution: Object.entries(verdictCounts).map(([label, count]) => ({ label, count })),
      languageDistribution: [...languageMap.entries()].map(([label, count]) => ({ label, count })),
      scoreDistribution: scoreBuckets,
      participationRate: percentage(startedParticipants, participants.length),
      completionRate: percentage(completedParticipants, startedParticipants),
      judgingNote: pending > 0 ? 'Rankings are provisional while submissions await judging.' : 'No submissions are awaiting judging.',
    },
    problems: problemStats,
    leaderboard,
    students,
  };
}

module.exports = { accessibleAssessment, accessibleContest, assessmentAnalytics, contestAnalytics };
