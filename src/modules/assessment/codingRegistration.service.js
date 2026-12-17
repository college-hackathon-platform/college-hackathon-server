const prisma = require('../../config/database');
const { z } = require('zod');
const { httpError } = require('./assessment.access');

const uuid = z.string().uuid();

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

async function registerStudent(actor, contestId, payload = {}) {
  if (actor.role !== 'STUDENT') throw httpError(403, 'Only students can register for contests.');
  uuid.parse(contestId);

  return prisma.$transaction(async (tx) => {
    // Lock contest row to prevent capacity races
    await tx.$queryRaw`SELECT "id" FROM "CodingContest" WHERE "id" = ${contestId}::uuid FOR UPDATE`;

    const contest = await tx.codingContest.findUnique({ where: { id: contestId } });
    if (!contest) throw httpError(404, 'Contest not found.');
    if (!['PUBLISHED'].includes(contest.status)) {
      throw httpError(409, 'This contest is not open for registration.');
    }
    if (contest.visibility === 'INVITATION_ONLY') {
      throw httpError(403, 'This contest is invitation-only.');
    }

    const now = new Date();
    if (contest.registrationDeadline && contest.registrationDeadline < now) {
      throw httpError(409, 'Registration deadline has passed.');
    }

    // Eligibility checks
    const user = await tx.user.findUnique({ where: { id: actor.id } });
    if (!user || user.status !== 'ACTIVE') throw httpError(403, 'Your account is not active.');

    // Only approved participants consume capacity; applications awaiting review do not block other eligible students.
    if (contest.maxParticipants) {
      const approvedCount = await tx.codingRegistration.count({ where: { contestId, status: 'APPROVED' } });
      if (approvedCount >= contest.maxParticipants) throw httpError(409, 'Contest has reached maximum participant capacity.');
    }

    const profile = await tx.studentProfile.findUnique({ where: { userId: actor.id }, select: { branch: true, batch: true, graduationYear: true } });
    const branch = profile?.branch || payload?.branch || null;
    const batch = profile?.batch || payload?.batch || null;
    const academicYear = profile?.graduationYear || payload?.academicYear || null;
    if (contest.eligibleBranches?.length && (!branch || !contest.eligibleBranches.includes(branch))) throw httpError(403, 'Your branch is not eligible for this contest.');
    if (contest.eligibleBatches?.length && (!batch || !contest.eligibleBatches.includes(batch))) throw httpError(403, 'Your batch is not eligible for this contest.');
    if (contest.eligibleYears?.length && (!academicYear || !contest.eligibleYears.includes(Number(academicYear)))) throw httpError(403, 'Your academic year is not eligible for this contest.');

    // registrationApprovalMode is canonical; requiresApproval is the legacy
    // mirror kept in sync by codingContest.service. Fall back to the legacy
    // flag for rows created before the mode column existed.
    const manualApproval = contest.registrationApprovalMode
      ? contest.registrationApprovalMode === 'MANUAL'
      : Boolean(contest.requiresApproval);
    const initialStatus = manualApproval ? 'PENDING' : 'APPROVED';

    // Prevent duplicate registration
    const existing = await tx.codingRegistration.findUnique({
      where: { contestId_userId: { contestId, userId: actor.id } },
    });
    if (existing) {
      if (existing.status === 'CANCELLED') {
        // Allow re-registration
        return tx.codingRegistration.update({
          where: { id: existing.id },
          data: {
            status: initialStatus,
            rejectionReason: null,
            reviewedById: null,
            reviewedAt: null,
            branch,
            batch,
            academicYear,
            registeredAt: new Date(),
          },
        });
      }
      throw httpError(409, 'You are already registered for this contest.');
    }

    return tx.codingRegistration.create({
      data: {
        contestId,
        userId: actor.id,
        status: initialStatus,
        branch,
        batch,
        academicYear,
      },
    });
  }, { isolationLevel: 'Serializable' });
}

async function cancelRegistration(actor, contestId) {
  if (actor.role !== 'STUDENT') throw httpError(403, 'Only students can cancel their registration.');
  uuid.parse(contestId);

  return prisma.$transaction(async (tx) => {
    const registration = await tx.codingRegistration.findUnique({
      where: { contestId_userId: { contestId, userId: actor.id } },
    });
    if (!registration) throw httpError(404, 'Registration not found.');
    if (registration.status === 'CANCELLED') throw httpError(409, 'Registration is already cancelled.');

    const contest = await tx.codingContest.findUnique({ where: { id: contestId } });
    if (contest?.status === 'PUBLISHED' && contest.startsAt && contest.startsAt <= new Date()) {
      throw httpError(409, 'Cannot cancel registration after the contest has started.');
    }

    return tx.codingRegistration.update({
      where: { id: registration.id },
      data: { status: 'CANCELLED' },
    });
  }, { isolationLevel: 'Serializable' });
}

async function reviewRegistration(actor, registrationId, { action, rejectionReason }) {
  requireAdminOrFaculty(actor);
  uuid.parse(registrationId);

  if (!['APPROVE', 'REJECT'].includes(action)) {
    throw httpError(422, 'Action must be APPROVE or REJECT.');
  }

  return prisma.$transaction(async (tx) => {
    const registration = await tx.codingRegistration.findUnique({
      where: { id: registrationId },
      include: { contest: true },
    });
    if (!registration) throw httpError(404, 'Registration not found.');

    if (actor.role === 'FACULTY' && registration.contest.creatorId !== actor.id) {
      throw httpError(403, 'You do not have permission to review this registration.');
    }

    if (registration.status !== 'PENDING') {
      throw httpError(409, `Cannot ${action.toLowerCase()} a registration with status ${registration.status}.`);
    }

    return tx.codingRegistration.update({
      where: { id: registrationId },
      data: {
        status: action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        rejectionReason: action === 'REJECT' ? (rejectionReason || null) : null,
        reviewedById: actor.id,
        reviewedAt: new Date(),
      },
    });
  }, { isolationLevel: 'Serializable' });
}

async function listRegistrations(actor, contestId, filters = {}) {
  requireAdminOrFaculty(actor);
  uuid.parse(contestId);

  await getContestForManagement(prisma, contestId, actor);

  const page = Math.max(Number(filters.page || 1), 1);
  const limit = Math.min(Math.max(Number(filters.limit || 20), 1), 100);
  const search = String(filters.search || '').trim();
  const where = { contestId };

  if (filters.status) where.status = String(filters.status);
  if (search) {
    where.user = {
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ],
    };
  }

  const [items, total] = await Promise.all([
    prisma.codingRegistration.findMany({
      where,
      orderBy: { registeredAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        user: { select: { id: true, name: true, email: true } },
        reviewedBy: { select: { id: true, name: true } },
      },
    }),
    prisma.codingRegistration.count({ where }),
  ]);

  return { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function getMyRegistration(actor, contestId) {
  if (actor.role !== 'STUDENT') throw httpError(403, 'Students only.');
  uuid.parse(contestId);

  const registration = await prisma.codingRegistration.findUnique({
    where: { contestId_userId: { contestId, userId: actor.id } },
    include: { contest: { select: { id: true, title: true, status: true, startsAt: true, endsAt: true } } },
  });

  return registration;
}

async function getRegistrationAnalytics(actor, contestId) {
  requireAdminOrFaculty(actor);
  uuid.parse(contestId);

  await getContestForManagement(prisma, contestId, actor);

  const [statusCounts, dailyTrend, total] = await Promise.all([
    prisma.codingRegistration.groupBy({
      by: ['status'],
      where: { contestId },
      _count: { status: true },
    }),
    prisma.$queryRaw`
      SELECT DATE("registeredAt") as date, COUNT(*)::int as count
      FROM "CodingRegistration"
      WHERE "contestId" = ${contestId}::uuid
      GROUP BY DATE("registeredAt")
      ORDER BY date ASC
    `,
    prisma.codingRegistration.count({ where: { contestId } }),
  ]);

  const byStatus = {};
  for (const row of statusCounts) {
    byStatus[row.status] = row._count.status;
  }

  return {
    total,
    byStatus: {
      PENDING: byStatus.PENDING || 0,
      APPROVED: byStatus.APPROVED || 0,
      REJECTED: byStatus.REJECTED || 0,
      CANCELLED: byStatus.CANCELLED || 0,
    },
    dailyTrend,
  };
}

module.exports = {
  registerStudent,
  cancelRegistration,
  reviewRegistration,
  listRegistrations,
  getMyRegistration,
  getRegistrationAnalytics,
};
