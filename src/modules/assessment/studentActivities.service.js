const prisma = require('../../config/database');
const { httpError } = require('./assessment.access');

function stateFor(item, now) {
  const start = item.opensAt || item.startsAt;
  const end = item.closesAt || item.endsAt;
  const statusLabel = item.statusLabel ?? item.registration?.status ?? null;
  if (item.status !== 'PUBLISHED') return { phase: 'CLOSED', action: 'View details' };
  if (end && new Date(end) <= now) return { phase: 'CLOSED', action: 'View results' };
  if (!item.registration && item.enrollable !== false) {
    if (start && new Date(start) > now) return { phase: 'UPCOMING', action: 'View details' };
    return { phase: 'AVAILABLE_TO_JOIN', action: 'Enroll' };
  }
  if (start && new Date(start) > now) return { phase: 'UPCOMING', action: 'View details' };
  if (statusLabel === 'ENROLLED' || statusLabel === 'APPROVED') return { phase: item.attemptStatus === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'READY', action: item.attemptStatus === 'IN_PROGRESS' ? 'Resume arena' : 'Enter arena' };
  if (statusLabel === 'PENDING') return { phase: 'PENDING_APPROVAL', action: 'View details' };
  if (statusLabel === 'COMPLETED' || statusLabel === 'SUBMITTED') return { phase: 'COMPLETED', action: 'View details' };
  if (statusLabel === 'REJECTED') return { phase: 'CLOSED', action: 'View details' };
  return { phase: 'CLOSED', action: 'View details' };
}

function serializeActivity(type, item, now) {
  const registration = type === 'ASSESSMENT' ? item.enrollments?.[0] || null : item.registrations?.[0] || null;
  const statusLabel = registration?.status || null;
  const phase = stateFor({ ...item, registration, statusLabel }, now);
  return {
    id: item.id, type, title: item.title, description: item.description || item.instructions || '',
    status: item.status, startsAt: item.opensAt || item.startsAt || null, endsAt: item.closesAt || item.endsAt || null,
    durationMinutes: item.durationMinutes || null,
    totalMarks: item.totalMarks ? Number(item.totalMarks) : null,
    problemCount: type === 'ASSESSMENT' ? item._count?.questions || 0 : item._count?.problems || 0,
    questionCount: type === 'ASSESSMENT' ? item._count?.questions || 0 : item._count?.problems || 0,
    registration: registration || null, registrationApprovalMode: type === 'ASSESSMENT' ? 'AUTOMATIC' : (item.registrationApprovalMode || 'AUTOMATIC'),
    eligibility: { branches: item.eligibleBranches || [], batches: item.eligibleBatches || [], years: item.eligibleYears || [], policy: item.enrollmentPolicy || null },
    phase: phase.phase, action: phase.action,
    canEnroll: type === 'CODING' ? !registration && item.status === 'PUBLISHED' && (!item.registrationDeadline || new Date(item.registrationDeadline) > now) && (!item.startsAt || new Date(item.startsAt) <= now) && (!item.endsAt || new Date(item.endsAt) > now) && item.visibility !== 'INVITATION_ONLY' : type === 'ASSESSMENT' && item.status === 'PUBLISHED' && item.enrollmentPolicy === 'VOLUNTARY' && !registration && (!item.opensAt || new Date(item.opensAt) <= now) && (!item.closesAt || new Date(item.closesAt) > now),
    detailPath: type === 'ASSESSMENT' ? `/student/assessments/${item.id}` : `/student/coding-contests/${item.id}`,
    arenaPath: type === 'ASSESSMENT' ? `/student/assessments/${item.id}` : `/student/coding-contests/${item.id}`,
  };
}

async function listStudentActivities(actor) {
  if (actor?.role !== 'STUDENT') throw httpError(403, 'Student activity access is restricted to students.');
  const now = new Date();
  const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { status: true, studentProfile: { select: { branch: true, batch: true, graduationYear: true } } } });
  if (!user || user.status !== 'ACTIVE') throw httpError(403, 'Student account is not active.');
  const [assessments, contests] = await Promise.all([
    prisma.assessment.findMany({
      where: { status: 'PUBLISHED', OR: [{ enrollmentPolicy: 'VOLUNTARY' }, { enrollments: { some: { userId: actor.id } } }] },
      orderBy: [{ opensAt: 'asc' }, { createdAt: 'desc' }], take: 100,
      include: { enrollments: { where: { userId: actor.id }, select: { id: true, status: true, source: true, enrolledAt: true } }, _count: { select: { questions: true } } },
    }),
    prisma.codingContest.findMany({
      where: { status: 'PUBLISHED', OR: [{ visibility: 'PUBLIC' }, { registrations: { some: { userId: actor.id } } }] },
      orderBy: [{ startsAt: 'asc' }, { createdAt: 'desc' }], take: 100,
      include: { registrations: { where: { userId: actor.id }, select: { id: true, status: true, registeredAt: true, rejectionReason: true } }, _count: { select: { problems: true } } },
    }),
  ]);
  const profile = user.studentProfile;
  const eligible = (item) => (!item.eligibleBranches?.length || (profile?.branch && item.eligibleBranches.includes(profile.branch))) && (!item.eligibleBatches?.length || (profile?.batch && item.eligibleBatches.includes(profile.batch))) && (!item.eligibleYears?.length || (profile?.graduationYear && item.eligibleYears.includes(profile.graduationYear)));
  const activities = [
    ...assessments.map((item) => serializeActivity('ASSESSMENT', item, now)),
    ...contests.filter(eligible).map((item) => serializeActivity('CODING', item, now)),
  ].sort((a, b) => String(a.startsAt || '9999').localeCompare(String(b.startsAt || '9999')));
  return { activities, serverTime: now.toISOString() };
}

module.exports = { listStudentActivities, serializeActivity, stateFor };
