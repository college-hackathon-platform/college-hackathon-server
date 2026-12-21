const { z } = require('zod');
const prisma = require('../../config/database');
const { httpError } = require('./assessment.access');
const judge0 = require('../../services/judge0.service');
const { isCodingExecutionAvailable } = require('../../services/codingExecutionReadiness');
const { SUPPORTED_LANGUAGES } = require('./codingLanguages');

const uuid = z.string().uuid();
const eventSchema = z.object({
  type: z.enum(['TAB_SWITCH', 'WINDOW_BLUR', 'FULLSCREEN_EXIT', 'COPY_ATTEMPT', 'PASTE_ATTEMPT', 'CONTEXT_MENU_ATTEMPT', 'REPEATED_FOCUS_LOSS', 'OTHER_SUPPORTED_BROWSER_EVENT']),
  metadata: z.record(z.string(), z.any()).optional().default({}),
}).strict();

function studentContestAccessWhere(userId) {
  return {
    status: 'PUBLISHED',
    OR: [
      { visibility: 'PUBLIC' },
      { visibility: 'PRIVATE', registrations: { some: { userId, status: 'APPROVED' } } },
    ],
  };
}

function supportedLanguages(value) {
  return [...new Set((Array.isArray(value) ? value : [])
    .filter((language) => typeof language === 'string')
    .map((language) => language.trim().toLowerCase())
    .filter((language) => SUPPORTED_LANGUAGES.includes(language)))];
}

async function getDatabaseNow(tx) {
  const [row] = await tx.$queryRaw`SELECT clock_timestamp() AS "now"`;
  return row.now;
}

function assertContestExecutionWindow(contest, participant, now) {
  if (contest.status !== 'PUBLISHED') throw httpError(409, 'Contest is not accepting code execution.');
  if (contest.startsAt && contest.startsAt > now) throw httpError(409, 'Contest has not started yet.');
  if (contest.endsAt && contest.endsAt <= now) throw httpError(409, 'Contest has ended.');
  if (!participant?.startedAt) throw httpError(409, 'Start the contest before running or submitting code.');

  if (contest.durationMinutes !== null && contest.durationMinutes !== undefined) {
    const individualDeadline = new Date(participant.startedAt.getTime() + Number(contest.durationMinutes) * 60 * 1000);
    if (now >= individualDeadline) throw httpError(409, 'Your individual contest time has expired.');
  }
}

async function getContestAccess(tx, actor, contestId) {
  uuid.parse(contestId);
  if (actor.role === 'STUDENT' && !actor.id) throw httpError(403, 'Access denied.');
  if (!['STUDENT', 'FACULTY', 'ADMIN'].includes(actor.role)) throw httpError(403, 'Access denied.');

  const where = actor.role === 'STUDENT'
    ? { AND: [{ id: contestId }, studentContestAccessWhere(actor.id)] }
    : { id: contestId };
  const contest = await tx.codingContest.findFirst({
    where,
    select: { id: true, title: true, description: true, status: true, startsAt: true, endsAt: true, creatorId: true, assignment: { select: { facultyId: true } }, settings: true, slug: true, instructions: true, rulesVersion: true, registrationApprovalMode: true, requiresApproval: true, allowedLanguages: true, durationMinutes: true, maxAttempts: true, resultsReleased: true, maxParticipants: true, visibility: true, registrationDeadline: true, eligibleBranches: true, eligibleBatches: true, eligibleYears: true, problems: { orderBy: { position: 'asc' }, select: { id: true, position: true, title: true, difficulty: true, marks: true, languages: true } } },
  });
  if (!contest) throw httpError(404, 'Coding contest not found.');
  if (actor.role === 'FACULTY') {
    if (contest.creatorId !== actor.id && contest.assignment?.facultyId !== actor.id) throw httpError(403, 'You do not have permission to access this contest.');
  }
  return contest;
}

async function studentRegistration(tx, contestId, userId) {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true, status: true, studentProfile: { select: { branch: true, batch: true, graduationYear: true } } } });
  if (!user || user.status !== 'ACTIVE') throw httpError(403, 'Your account is not active.');
  const registration = await tx.codingRegistration.findUnique({ where: { contestId_userId: { contestId, userId } }, select: { id: true, status: true, rejectionReason: true, registeredAt: true } });
  return { user, registration };
}

function eligibilityError(contest, user, now) {
  if (contest.startsAt && contest.startsAt > now) return 'This contest has not started yet.';
  if (contest.endsAt && contest.endsAt <= now) return 'This contest has ended.';
  if (contest.eligibleBranches?.length && (!user.studentProfile?.branch || !contest.eligibleBranches.includes(user.studentProfile.branch))) return 'Your branch is not eligible for this contest.';
  if (contest.eligibleBatches?.length && (!user.studentProfile?.batch || !contest.eligibleBatches.includes(user.studentProfile.batch))) return 'Your batch is not eligible for this contest.';
  if (contest.eligibleYears?.length && (!user.studentProfile?.graduationYear || !contest.eligibleYears.includes(user.studentProfile.graduationYear))) return 'Your year is not eligible for this contest.';
  return null;
}

async function assertStudentEligibility(tx, actor, contest, now) {
  const { user, registration } = await studentRegistration(tx, contest.id, actor.id);
  const message = eligibilityError(contest, user, now);
  if (message) throw httpError(409, message);
  return { user, registration };
}

function manualApproval(contest) {
  return contest.registrationApprovalMode ? contest.registrationApprovalMode === 'MANUAL' : Boolean(contest.requiresApproval);
}

function activityState(contest, registration, now, activeAttempt) {
  if (contest.status !== 'PUBLISHED') return 'CLOSED';
  if (contest.endsAt && contest.endsAt <= now) return 'CLOSED';
  if (contest.startsAt && contest.startsAt > now) return 'UPCOMING';
  if (!registration) return manualApproval(contest) ? 'AVAILABLE_TO_JOIN' : 'AVAILABLE_TO_JOIN';
  if (registration.status === 'PENDING') return 'PENDING_APPROVAL';
  if (registration.status === 'REJECTED' || registration.status === 'CANCELLED') return 'NOT_ELIGIBLE';
  if (registration.status === 'APPROVED') return activeAttempt ? 'IN_PROGRESS' : 'READY';
  return 'AVAILABLE_TO_JOIN';
}

async function getArena(actor, contestId) {
  if (actor.role !== 'STUDENT') throw httpError(403, 'Student arena access is restricted to students.');
  const contest = await getContestAccess(prisma, actor, contestId);
  const now = await getDatabaseNow(prisma);
  const { user, registration } = await studentRegistration(prisma, contestId, actor.id);
  const [acceptance, attempts, submissions, violations] = await Promise.all([
    prisma.codingInstructionAcceptance.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } } }),
    prisma.codingContestParticipant.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } } }),
    prisma.codingContestSubmission.findMany({ where: { contestId, userId: actor.id }, orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, language: true, verdict: true, score: true, passedTestCases: true, totalTestCases: true, createdAt: true, problem: { select: { id: true, title: true } } } }),
    prisma.codingContestViolation.count({ where: { contestId, userId: actor.id } }),
  ]);
  const eligibleError = eligibilityError(contest, user, now);
  if (eligibleError) throw httpError(409, eligibleError);
  const approved = registration?.status === 'APPROVED';
  if (attempts?.startedAt) assertContestExecutionWindow(contest, attempts, now);
  const state = activityState(contest, registration, now, attempts);
  const settings = contest.settings && typeof contest.settings === 'object' ? contest.settings : {};
  return {
    contest: { id: contest.id, title: contest.title, description: contest.description, instructions: contest.instructions, startsAt: contest.startsAt, endsAt: contest.endsAt, durationMinutes: contest.durationMinutes, allowedLanguages: supportedLanguages(contest.allowedLanguages), maxAttempts: contest.maxAttempts, status: contest.status, rulesVersion: contest.rulesVersion, resultsReleased: contest.resultsReleased, registrationApprovalMode: manualApproval(contest) ? 'MANUAL' : 'AUTOMATIC', maxParticipants: contest.maxParticipants, registrationDeadline: contest.registrationDeadline, visibility: contest.visibility, settings: { restrictClipboard: Boolean(settings.restrictClipboard), blockContextMenu: settings.blockContextMenu !== false }, problems: approved && attempts?.startedAt ? contest.problems.map((p) => ({ ...p, languages: supportedLanguages(p.languages), marks: Number(p.marks) })) : [], eligibleBranches: contest.eligibleBranches, eligibleBatches: contest.eligibleBatches, eligibleYears: contest.eligibleYears },
    registration: registration ? { ...registration, approvalMode: manualApproval(contest) ? 'MANUAL' : 'AUTOMATIC' } : null,
    state, eligible: !eligibleError, eligibilityMessage: eligibleError,
    instructionAccepted: Boolean(acceptance), acceptedAt: acceptance?.acceptedAt || null,
    attempt: attempts ? { id: attempts.id, startedAt: attempts.startedAt, finishedAt: attempts.finishedAt, score: Number(attempts.score) } : null,
    submissions: submissions.map((s) => ({ ...s, score: Number(s.score) })),
    violationCount: violations,
    serverTime: now.toISOString(),
    canStart: Boolean(approved && !eligibleError && acceptance),
  };
}

async function acceptInstructions(actor, contestId, payload = {}) {
  if (actor.role !== 'STUDENT') throw httpError(403, 'Only students can acknowledge contest instructions.');
  const contest = await getContestAccess(prisma, actor, contestId);
  const now = await getDatabaseNow(prisma);
  const { user, registration } = await studentRegistration(prisma, contestId, actor.id);
  const eligibleError = eligibilityError(contest, user, now);
  if (eligibleError) throw httpError(409, eligibleError);
  if (registration?.status !== 'APPROVED') throw httpError(403, 'An approved contest registration is required before acknowledging instructions.');
  if (payload.rulesVersion && payload.rulesVersion !== contest.rulesVersion) throw httpError(409, 'The contest rules have changed. Reload and review the current instructions.');
  return prisma.codingInstructionAcceptance.upsert({
    where: { contestId_userId: { contestId, userId: actor.id } },
    create: { contestId, userId: actor.id, rulesVersion: contest.rulesVersion },
    update: { rulesVersion: contest.rulesVersion, acceptedAt: now },
  });
}

async function startAttempt(actor, contestId) {
  if (actor.role !== 'STUDENT') throw httpError(403, 'Only students can start a coding contest.');
  uuid.parse(contestId);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CodingContest" WHERE "id" = ${contestId}::uuid FOR UPDATE`;
    const contest = await getContestAccess(tx, actor, contestId);
    const now = await getDatabaseNow(tx);
    const { user, registration } = await studentRegistration(tx, contestId, actor.id);
    const eligibleError = eligibilityError(contest, user, now);
    if (eligibleError) throw httpError(409, eligibleError);
    if (registration?.status !== 'APPROVED') throw httpError(403, 'Your contest registration must be approved before you can start.');
    const acceptance = await tx.codingInstructionAcceptance.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } } });
    if (!acceptance) throw httpError(409, 'Acknowledge the contest rules before starting.');
    const existing = await tx.codingContestParticipant.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } } });
    if (existing) return { participant: existing, resumed: true };
    if (contest.maxParticipants) {
      const count = await tx.codingContestParticipant.count({ where: { contestId } });
      if (count >= contest.maxParticipants) throw httpError(409, 'Contest participant capacity has been reached.');
    }
    const participant = await tx.codingContestParticipant.create({ data: { contestId, userId: actor.id, startedAt: now } });
    return { participant, resumed: false };
  }, { isolationLevel: 'Serializable' });
}

async function getProblem(actor, contestId, problemId) {
  if (actor.role !== 'STUDENT') throw httpError(403, 'Student arena access is restricted to students.');
  uuid.parse(problemId);
  const contest = await getContestAccess(prisma, actor, contestId);
  const now = await getDatabaseNow(prisma);
  const { user, registration } = await studentRegistration(prisma, contestId, actor.id);
  const eligibleError = eligibilityError(contest, user, now);
  if (eligibleError) throw httpError(409, eligibleError);
  if (registration?.status !== 'APPROVED') throw httpError(403, 'Approved registration is required to access contest problems.');
  const participant = await prisma.codingContestParticipant.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } } });
  if (!participant?.startedAt) throw httpError(409, 'Start the contest from its instructions page first.');
  assertContestExecutionWindow(contest, participant, now);
  const problem = await prisma.codingProblem.findFirst({
    where: { id: problemId, contestId }, select: { id: true, contestId: true, position: true, title: true, statement: true, inputFormat: true, outputFormat: true, constraints: true, examples: true, difficulty: true, marks: true, languages: true, topics: true, timeLimitMs: true, memoryLimitKb: true, testCases: { where: { isSample: true }, orderBy: { position: 'asc' }, select: { id: true, position: true, input: true, expectedOutput: true, isSample: true } } },
  });
  if (!problem) throw httpError(404, 'Problem not found in this contest.');
  const contestLanguages = supportedLanguages(contest.allowedLanguages);
  const problemLanguages = supportedLanguages(problem.languages);
  const hasProblemLanguageRestrictions = Array.isArray(problem.languages) && problem.languages.length > 0;
  const allowedLanguages = hasProblemLanguageRestrictions
    ? problemLanguages.filter((language) => !contestLanguages.length || contestLanguages.includes(language))
    : contestLanguages;
  const allowedLanguageSet = new Set((allowedLanguages || []).map((language) => String(language).toLowerCase()));
  let verifiedLanguages = [];
  if (isCodingExecutionAvailable() && judge0.isConfiguredForExecution()) {
    try {
      verifiedLanguages = await judge0.getAvailableLanguages();
    } catch {
      verifiedLanguages = [];
    }
  }
  const runLanguages = verifiedLanguages.map((language) => language.canonicalName).filter((language) => allowedLanguageSet.has(language));
  return { contest: { id: contest.id, title: contest.title, endsAt: contest.endsAt, startsAt: contest.startsAt, durationMinutes: contest.durationMinutes, allowedLanguages: contestLanguages }, problem: { ...problem, languages: problemLanguages, marks: Number(problem.marks), testCases: problem.testCases.map((tc) => ({ ...tc, expectedOutput: tc.expectedOutput })) }, allowedLanguages, runLanguages };
}

async function recordEvent(actor, contestId, payload) {
  if (actor.role !== 'STUDENT') throw httpError(403, 'Only students can record contest security events.');
  const validated = eventSchema.parse(payload || {});
  uuid.parse(contestId);
  const contest = await getContestAccess(prisma, actor, contestId);
  const participant = await prisma.codingContestParticipant.findUnique({ where: { contestId_userId: { contestId, userId: actor.id } }, select: { id: true, startedAt: true } });
  if (!participant?.startedAt) throw httpError(409, 'Security events can only be recorded during an active contest attempt.');
  const now = await getDatabaseNow(prisma);
  const { registration } = await assertStudentEligibility(prisma, actor, contest, now);
  if (registration?.status !== 'APPROVED') throw httpError(403, 'An approved contest registration is required.');
  assertContestExecutionWindow(contest, participant, now);
  const event = await prisma.codingContestViolation.create({ data: { contestId, userId: actor.id, type: validated.type, severity: ['TAB_SWITCH', 'FULLSCREEN_EXIT'].includes(validated.type) ? 'WARNING' : 'INFO', metadata: { ...validated.metadata, participantId: participant.id, userAgent: validated.metadata?.userAgent ? String(validated.metadata.userAgent).slice(0, 300) : undefined } } });
  const count = await prisma.codingContestViolation.count({ where: { contestId, userId: actor.id } });
  const policy = contest.settings && typeof contest.settings === 'object' ? contest.settings : {};
  const warningThreshold = Number(policy.warningThreshold || 3);
  const disqualificationThreshold = Number(policy.disqualificationThreshold || 8);
  return { event, violationCount: count, warningThreshold, disqualificationThreshold, warning: count >= warningThreshold, restricted: count >= disqualificationThreshold && Boolean(policy.enforceViolationPolicy) };
}

async function getAdminViolations(actor, contestId) {
  if (!['ADMIN', 'FACULTY'].includes(actor?.role)) throw httpError(403, 'Access denied.');
  uuid.parse(contestId);
  await getContestAccess(prisma, actor, contestId);
  const items = await prisma.codingContestViolation.findMany({ where: { contestId }, orderBy: { occurredAt: 'desc' }, take: 200, include: { user: { select: { id: true, name: true, email: true } } } });
  return items.map((item) => ({ id: item.id, userId: item.userId, name: item.user.name, email: item.user.email, type: item.type, severity: item.severity, metadata: item.metadata, occurredAt: item.occurredAt }));
}

module.exports = { getArena, acceptInstructions, startAttempt, getProblem, recordEvent, getAdminViolations, getContestAccess, getDatabaseNow, assertContestExecutionWindow, assertStudentEligibility, studentContestAccessWhere, eventSchema };
