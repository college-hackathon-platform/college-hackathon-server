const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const prisma = require('../../config/database');
const {
  getOwnedAssessment,
  httpError,
  lockAssessment,
} = require('./assessment.access');
const { isWithinEnrollmentWindow } = require('./assessment.lifecycle.rules');

const ENROLLMENT_SELECT = {
  id: true,
  assessmentId: true,
  userId: true,
  registrationId: true,
  teamId: true,
  invitedById: true,
  source: true,
  status: true,
  invitationExpiresAt: true,
  enrolledAt: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, name: true, email: true, status: true } },
  registration: { select: { id: true, eventId: true, teamId: true, status: true } },
  team: { select: { id: true, name: true, eventId: true, status: true } },
  invitedBy: { select: { id: true, name: true } },
};

const STUDENT_ENROLLMENT_SELECT = {
  id: true,
  assessmentId: true,
  userId: true,
  registrationId: true,
  teamId: true,
  source: true,
  status: true,
  invitationExpiresAt: true,
  enrolledAt: true,
  createdAt: true,
};

const STUDENT_ASSESSMENT_SELECT = {
  id: true,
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
  resultVisibility: true,
  version: true,
  publishedAt: true,
  event: { select: { id: true, title: true } },
  _count: { select: { questions: true } },
  enrollments: {
    select: STUDENT_ENROLLMENT_SELECT,
  },
};

function serializeStudentEnrollment(enrollment) {
  if (!enrollment) return null;
  return {
    id: enrollment.id,
    assessmentId: enrollment.assessmentId,
    userId: enrollment.userId,
    registrationId: enrollment.registrationId,
    teamId: enrollment.teamId,
    source: enrollment.source,
    status: enrollment.status,
    invitationExpiresAt: enrollment.invitationExpiresAt,
    enrolledAt: enrollment.enrolledAt,
    createdAt: enrollment.createdAt,
  };
}

function serializeAdminEnrollment(enrollment) {
  return {
    id: enrollment.id,
    assessmentId: enrollment.assessmentId,
    userId: enrollment.userId,
    registrationId: enrollment.registrationId,
    teamId: enrollment.teamId,
    invitedById: enrollment.invitedById,
    source: enrollment.source,
    status: enrollment.status,
    invitationExpiresAt: enrollment.invitationExpiresAt,
    enrolledAt: enrollment.enrolledAt,
    createdAt: enrollment.createdAt,
    updatedAt: enrollment.updatedAt,
    user: enrollment.user,
    registration: enrollment.registration,
    team: enrollment.team,
    invitedBy: enrollment.invitedBy,
  };
}

function serializeStudentAssessment(assessment, enrollment, canEnroll) {
  return {
    id: assessment.id,
    eventId: assessment.eventId,
    title: assessment.title,
    instructions: assessment.instructions,
    status: assessment.status,
    enrollmentPolicy: assessment.enrollmentPolicy,
    opensAt: assessment.opensAt,
    closesAt: assessment.closesAt,
    durationMinutes: assessment.durationMinutes,
    maxAttempts: assessment.maxAttempts,
    passingScore: assessment.passingScore === null ? null : assessment.passingScore.toString(),
    resultVisibility: assessment.resultVisibility,
    publishedAt: assessment.publishedAt,
    event: assessment.event,
    questionCount: assessment._count?.questions ?? 0,
    enrollment: serializeStudentEnrollment(enrollment),
    canEnroll,
  };
}

function hashInvitationToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function invitationTokenMatches(token, tokenHash) {
  if (typeof token !== 'string' || typeof tokenHash !== 'string') return false;
  const actual = Buffer.from(hashInvitationToken(token), 'hex');
  const expected = Buffer.from(tokenHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function throwValidationError(message, path) {
  throw httpError(422, message, { [path]: message });
}

async function assertActiveStudent(db, userId) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, status: true },
  });
  if (!user || user.role !== 'STUDENT') throw httpError(403, 'Only student accounts can enroll in assessments.');
  if (user.status !== 'ACTIVE') throw httpError(403, 'This student account is not active.');
}

async function assertAssessmentEnrollmentOpen(db, assessment, now) {
  if (assessment.status !== 'PUBLISHED') {
    throw httpError(409, 'Assessment is not open for new enrollments.');
  }
  if (!isWithinEnrollmentWindow(assessment, now)) {
    throw httpError(409, 'Assessment is outside its enrollment window.');
  }
  if (assessment.eventId) {
    const event = await db.event.findUnique({
      where: { id: assessment.eventId },
      select: { id: true, status: true },
    });
    if (!event) throw httpError(404, 'Assessment event not found.');
    if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
      throw httpError(409, 'Enrollment is closed for this event.');
    }
  }
}

async function findEligibleEventRegistration(db, userId, eventId, teamId) {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, status: true },
  });
  if (!event) throw httpError(404, 'Assessment event not found.');
  if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
    throw httpError(409, 'Enrollment is closed for this event.');
  }

  const memberships = await db.teamMember.findMany({
    where: {
      userId,
      status: 'ACTIVE',
      team: {
        eventId,
        status: 'ACTIVE',
        registrations: { some: { eventId, status: 'CONFIRMED' } },
      },
    },
    select: {
      teamId: true,
      team: {
        select: {
          id: true,
          eventId: true,
          status: true,
          registrations: {
            where: { eventId, status: 'CONFIRMED' },
            select: { id: true, eventId: true, teamId: true, status: true },
          },
        },
      },
    },
  });

  const eligible = memberships.flatMap((membership) => {
    if (membership.team.status !== 'ACTIVE' || membership.team.eventId !== eventId) return [];
    return membership.team.registrations
      .filter((registration) => (
        registration.eventId === eventId
        && registration.teamId === membership.team.id
        && registration.status === 'CONFIRMED'
      ))
      .map((registration) => ({
        registrationId: registration.id,
        teamId: membership.team.id,
      }));
  });

  const unique = [...new Map(eligible.map((item) => [`${item.registrationId}:${item.teamId}`, item])).values()];
  const candidates = teamId ? unique.filter((item) => item.teamId === teamId) : unique;
  if (candidates.length === 0) {
    throw httpError(403, 'An active team membership with a confirmed registration for this event is required.');
  }
  if (!teamId && candidates.length > 1) {
    throw httpError(409, 'Select one of your eligible event teams to enroll.');
  }
  return candidates[0];
}

async function findEligibleEventMap(db, userId, eventIds) {
  const ids = [...new Set(eventIds.filter(Boolean))];
  if (ids.length === 0) return new Map();

  const memberships = await db.teamMember.findMany({
    where: {
      userId,
      status: 'ACTIVE',
      team: {
        eventId: { in: ids },
        status: 'ACTIVE',
        registrations: { some: { eventId: { in: ids }, status: 'CONFIRMED' } },
      },
    },
    select: {
      team: {
        select: {
          id: true,
          eventId: true,
          status: true,
          registrations: {
            where: { eventId: { in: ids }, status: 'CONFIRMED' },
            select: { id: true, eventId: true, teamId: true, status: true },
          },
        },
      },
    },
  });
  const eventStatus = await db.event.findMany({
    where: { id: { in: ids } },
    select: { id: true, status: true },
  });
  const availableEventIds = new Set(
    eventStatus.filter((event) => !['CANCELLED', 'COMPLETED'].includes(event.status)).map((event) => event.id),
  );
  const eligibleByEvent = new Map();

  for (const membership of memberships) {
    const team = membership.team;
    if (team.status !== 'ACTIVE' || team.eventId === null || !availableEventIds.has(team.eventId)) continue;
    for (const registration of team.registrations) {
      if (
        registration.eventId !== team.eventId
        || registration.teamId !== team.id
        || registration.status !== 'CONFIRMED'
      ) continue;
      if (!eligibleByEvent.has(team.eventId)) eligibleByEvent.set(team.eventId, registration);
    }
  }
  return eligibleByEvent;
}

async function assertEventEligibility(db, userId, assessment, teamId) {
  if (!assessment.eventId) {
    throwValidationError('This enrollment policy requires an event association.', 'eventId');
  }
  return findEligibleEventRegistration(db, userId, assessment.eventId, teamId);
}

async function validateAdminTarget(db, userId) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, status: true },
  });
  if (!user || user.role !== 'STUDENT') throw httpError(404, 'Student not found.');
  if (user.status !== 'ACTIVE') throw httpError(409, 'Only active student accounts may be enrolled.');
}

function enrollmentSource(policy) {
  return {
    VOLUNTARY: 'VOLUNTARY',
    MANDATORY: 'MANDATORY',
    INVITATION: 'INVITATION',
    EVENT_REGISTRATION: 'EVENT_REGISTRATION',
  }[policy];
}

function enrollmentWindowReason(assessment, now) {
  if (assessment.status !== 'PUBLISHED') return 'Assessment is not published.';
  if (assessment.opensAt && assessment.opensAt > now) return 'Assessment enrollment has not opened.';
  if (assessment.closesAt && assessment.closesAt <= now) return 'Assessment enrollment has closed.';
  return null;
}

async function createStudentEnrollment(userId, assessmentId, payload) {
  return prisma.$transaction(async (tx) => {
    await lockAssessment(tx, assessmentId);
    await assertActiveStudent(tx, userId);
    const assessment = await tx.assessment.findUnique({ where: { id: assessmentId } });
    if (!assessment) throw httpError(404, 'Assessment not found.');
    const now = new Date();
    await assertAssessmentEnrollmentOpen(tx, assessment, now);

    if (payload.invitationToken && assessment.enrollmentPolicy !== 'INVITATION') {
      throwValidationError('An invitation token is only accepted for invitation-based assessments.', 'invitationToken');
    }
    if (payload.teamId && !assessment.eventId) {
      throwValidationError('A team can only be selected for an event-linked assessment.', 'teamId');
    }
    if (assessment.enrollmentPolicy === 'MANDATORY') {
      throw httpError(403, 'Mandatory enrollment is assigned by an administrator.');
    }

    const existing = await tx.assessmentEnrollment.findUnique({
      where: { assessmentId_userId: { assessmentId, userId } },
      select: {
        id: true,
        source: true,
        status: true,
        teamId: true,
        invitationTokenHash: true,
        invitationExpiresAt: true,
      },
    });
    if (
      assessment.enrollmentPolicy === 'INVITATION'
      && existing?.teamId
      && payload.teamId
      && existing.teamId !== payload.teamId
    ) {
      throw httpError(403, 'The invitation is associated with a different event team.');
    }
    const requestedTeamId = existing?.source === 'INVITATION'
      ? existing.teamId || payload.teamId
      : payload.teamId;
    const eventEligibility = assessment.eventId
      ? await assertEventEligibility(tx, userId, assessment, requestedTeamId)
      : null;

    if (assessment.enrollmentPolicy === 'INVITATION') {
      if (!payload.invitationToken) throwValidationError('An invitation token is required.', 'invitationToken');
      if (
        !existing
        || existing.source !== 'INVITATION'
        || existing.status !== 'INVITED'
        || !existing.invitationExpiresAt
        || existing.invitationExpiresAt <= now
        || !invitationTokenMatches(payload.invitationToken, existing.invitationTokenHash)
      ) {
        throw httpError(403, 'The invitation is invalid, expired, or no longer active.');
      }

      return tx.assessmentEnrollment.update({
        where: { id: existing.id },
        data: {
          status: 'ENROLLED',
          enrolledAt: now,
          invitationTokenHash: null,
          invitationExpiresAt: null,
          ...(eventEligibility ? { registrationId: eventEligibility.registrationId, teamId: eventEligibility.teamId } : {}),
        },
        select: STUDENT_ENROLLMENT_SELECT,
      });
    }

    if (!['VOLUNTARY', 'EVENT_REGISTRATION'].includes(assessment.enrollmentPolicy)) {
      throw httpError(409, 'This assessment does not allow student-initiated enrollment.');
    }
    if (existing && existing.status !== 'ELIGIBLE') {
      throw httpError(409, 'An enrollment record already exists for this assessment.');
    }

    const data = {
      assessmentId,
      userId,
      source: enrollmentSource(assessment.enrollmentPolicy),
      status: 'ENROLLED',
      enrolledAt: now,
      ...(eventEligibility ? { registrationId: eventEligibility.registrationId, teamId: eventEligibility.teamId } : {}),
    };
    if (existing) {
      return tx.assessmentEnrollment.update({
        where: { id: existing.id },
        data: {
          source: data.source,
          status: data.status,
          enrolledAt: data.enrolledAt,
          registrationId: data.registrationId ?? null,
          teamId: data.teamId ?? null,
        },
        select: STUDENT_ENROLLMENT_SELECT,
      });
    }
    return tx.assessmentEnrollment.create({ data, select: STUDENT_ENROLLMENT_SELECT });
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

async function createAdminEnrollment(adminId, assessmentId, payload) {
  return prisma.$transaction(async (tx) => {
    await lockAssessment(tx, assessmentId);
    const assessment = await getOwnedAssessment(tx, assessmentId, adminId);
    await validateAdminTarget(tx, payload.userId);
    const now = new Date();
    await assertAssessmentEnrollmentOpen(tx, assessment, now);
    if (payload.invitationExpiresInHours !== undefined && assessment.enrollmentPolicy !== 'INVITATION') {
      throwValidationError('Invitation expiry can only be set for invitation-based assessments.', 'invitationExpiresInHours');
    }

    const eventEligibility = assessment.eventId
      ? await assertEventEligibility(tx, payload.userId, assessment, payload.teamId)
      : null;
    if (payload.teamId && !assessment.eventId) {
      throwValidationError('A team can only be selected for an event-linked assessment.', 'teamId');
    }

    const existing = await tx.assessmentEnrollment.findUnique({
      where: { assessmentId_userId: { assessmentId, userId: payload.userId } },
      select: { id: true, status: true, source: true, invitationExpiresAt: true },
    });
    const baseData = {
      registrationId: eventEligibility?.registrationId ?? null,
      teamId: eventEligibility?.teamId ?? null,
    };

    if (assessment.enrollmentPolicy === 'INVITATION') {
      if (existing && (
        existing.status !== 'INVITED'
        || (existing.invitationExpiresAt && existing.invitationExpiresAt > now)
      )) {
        throw httpError(409, 'This student already has an active or completed enrollment record.');
      }
      const token = randomBytes(32).toString('hex');
      const invitationExpiresAt = new Date(
        now.getTime() + (payload.invitationExpiresInHours ?? 168) * 60 * 60 * 1000,
      );
      const enrollment = existing
        ? await tx.assessmentEnrollment.update({
          where: { id: existing.id },
          data: {
            ...baseData,
            source: 'INVITATION',
            status: 'INVITED',
            invitedById: adminId,
            invitationTokenHash: hashInvitationToken(token),
            invitationExpiresAt,
            enrolledAt: null,
          },
          select: ENROLLMENT_SELECT,
        })
        : await tx.assessmentEnrollment.create({
          data: {
            assessmentId,
            userId: payload.userId,
            ...baseData,
            source: 'INVITATION',
            status: 'INVITED',
            invitedById: adminId,
            invitationTokenHash: hashInvitationToken(token),
            invitationExpiresAt,
          },
          select: ENROLLMENT_SELECT,
        });
      return { enrollment, invitationToken: token };
    }

    if (existing && existing.status !== 'ELIGIBLE') {
      throw httpError(409, 'An enrollment record already exists for this student.');
    }
    const data = {
      ...baseData,
      source: enrollmentSource(assessment.enrollmentPolicy),
      status: 'ENROLLED',
      enrolledAt: now,
    };
    const enrollment = existing
      ? await tx.assessmentEnrollment.update({
        where: { id: existing.id },
        data,
        select: ENROLLMENT_SELECT,
      })
      : await tx.assessmentEnrollment.create({
        data: {
          assessmentId,
          userId: payload.userId,
          ...data,
        },
        select: ENROLLMENT_SELECT,
      });
    return { enrollment, invitationToken: null };
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

async function revokeAdminEnrollment(adminId, assessmentId, enrollmentId) {
  return prisma.$transaction(async (tx) => {
    await lockAssessment(tx, assessmentId);
    await getOwnedAssessment(tx, assessmentId, adminId);
    const enrollment = await tx.assessmentEnrollment.findFirst({
      where: { id: enrollmentId, assessmentId },
      select: { id: true, status: true, invitationTokenHash: true },
    });
    if (!enrollment) throw httpError(404, 'Assessment enrollment not found.');
    if (!['INVITED', 'ELIGIBLE', 'ENROLLED'].includes(enrollment.status)) {
      throw httpError(409, `A ${enrollment.status} enrollment cannot be revoked.`);
    }
    const attempts = await tx.assessmentAttempt.count({
      where: { assessmentEnrollmentId: enrollmentId },
    });
    if (attempts > 0) throw httpError(409, 'Enrollment with attempt history cannot be revoked.');

    return tx.assessmentEnrollment.update({
      where: { id: enrollmentId },
      data: {
        status: 'REVOKED',
        invitationTokenHash: null,
        invitationExpiresAt: null,
      },
      select: ENROLLMENT_SELECT,
    });
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

async function listAdminEnrollments(adminId, assessmentId, filters) {
  await getOwnedAssessment(prisma, assessmentId, adminId);
  const where = { assessmentId };
  if (filters.status) where.status = filters.status;
  if (filters.search) {
    where.user = {
      OR: [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { email: { contains: filters.search, mode: 'insensitive' } },
      ],
    };
  }
  const orderBy = filters.sortBy === 'userName'
    ? { user: { name: filters.sortOrder } }
    : { [filters.sortBy]: filters.sortOrder };
  const [items, total, grouped] = await Promise.all([
    prisma.assessmentEnrollment.findMany({
      where,
      select: ENROLLMENT_SELECT,
      orderBy,
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
    }),
    prisma.assessmentEnrollment.count({ where }),
    prisma.assessmentEnrollment.groupBy({
      by: ['status'],
      where: { assessmentId },
      _count: { _all: true },
    }),
  ]);
  const counts = Object.fromEntries(
    ['INVITED', 'ELIGIBLE', 'ENROLLED', 'REVOKED', 'COMPLETED']
      .map((status) => [status, grouped.find((entry) => entry.status === status)?._count._all || 0]),
  );
  return {
    items: items.map(serializeAdminEnrollment),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
    counts: { total: Object.values(counts).reduce((sum, count) => sum + count, 0), ...counts },
  };
}

async function getAdminEnrollment(adminId, assessmentId, enrollmentId) {
  await getOwnedAssessment(prisma, assessmentId, adminId);
  const enrollment = await prisma.assessmentEnrollment.findFirst({
    where: { id: enrollmentId, assessmentId },
    select: ENROLLMENT_SELECT,
  });
  if (!enrollment) throw httpError(404, 'Assessment enrollment not found.');
  return serializeAdminEnrollment(enrollment);
}

async function getStudentAssessmentRow(db, assessmentId, userId) {
  return db.assessment.findUnique({
    where: { id: assessmentId },
    select: {
      ...STUDENT_ASSESSMENT_SELECT,
      enrollments: {
        where: { userId },
        select: STUDENT_ENROLLMENT_SELECT,
      },
    },
  });
}

function isActiveInvitation(enrollment, now) {
  return enrollment?.status === 'INVITED'
    && Boolean(enrollment.invitationExpiresAt)
    && enrollment.invitationExpiresAt > now;
}

async function hasStudentAssessmentAccess(db, userId, assessment, enrollment, now) {
  if (assessment.status !== 'PUBLISHED') return false;
  if (enrollment?.status === 'REVOKED') return false;
  let allowedByPolicy = false;
  if (assessment.enrollmentPolicy === 'MANDATORY') {
    allowedByPolicy = enrollment?.status === 'ENROLLED';
  } else if (assessment.enrollmentPolicy === 'INVITATION') {
    allowedByPolicy = enrollment?.status === 'ENROLLED' || isActiveInvitation(enrollment, now);
  } else if (assessment.enrollmentPolicy === 'VOLUNTARY') {
    allowedByPolicy = true;
  } else if (assessment.enrollmentPolicy === 'EVENT_REGISTRATION') {
    allowedByPolicy = Boolean(assessment.eventId);
  }
  if (!allowedByPolicy) return false;
  if (!assessment.eventId) return assessment.enrollmentPolicy !== 'EVENT_REGISTRATION';

  try {
    if (enrollment?.teamId) {
      await findEligibleEventRegistration(db, userId, assessment.eventId, enrollment.teamId);
    } else {
      const eligibleEvents = await findEligibleEventMap(db, userId, [assessment.eventId]);
      if (!eligibleEvents.has(assessment.eventId)) return false;
    }
    return true;
  } catch (error) {
    if ([403, 409].includes(error.statusCode)) return false;
    throw error;
  }
}

async function canStudentEnroll(db, userId, assessment, enrollment, now, knownEventEligibility) {
  if (enrollmentWindowReason(assessment, now)) return false;
  if (assessment.enrollmentPolicy === 'MANDATORY') return false;
  if (assessment.enrollmentPolicy === 'INVITATION') {
    if (!isActiveInvitation(enrollment, now)) return false;
  } else if (enrollment && enrollment.status !== 'ELIGIBLE') {
    return false;
  }
  if (assessment.enrollmentPolicy === 'EVENT_REGISTRATION' && !assessment.eventId) return false;
  if (!assessment.eventId) {
    return assessment.enrollmentPolicy === 'VOLUNTARY' || assessment.enrollmentPolicy === 'INVITATION';
  }
  if (knownEventEligibility !== undefined) return knownEventEligibility;
  try {
    if (enrollment?.teamId) {
      await findEligibleEventRegistration(db, userId, assessment.eventId, enrollment.teamId);
      return true;
    }
    const eligibleEvents = await findEligibleEventMap(db, userId, [assessment.eventId]);
    return eligibleEvents.has(assessment.eventId);
  } catch (error) {
    if ([403, 409].includes(error.statusCode)) return false;
    throw error;
  }
}

async function getStudentAttemptContext(db, userId, assessmentId, now = new Date()) {
  await assertActiveStudent(db, userId);
  const assessment = await getStudentAssessmentRow(db, assessmentId, userId);
  if (!assessment) throw httpError(404, 'Assessment not found.');
  if (assessment.status !== 'PUBLISHED') {
    throw httpError(409, 'This assessment is not available for attempts.');
  }

  const enrollment = assessment.enrollments[0] || null;
  if (!enrollment || enrollment.status !== 'ENROLLED') {
    throw httpError(403, 'An active assessment enrollment is required to start an attempt.');
  }
  if (!(await hasStudentAssessmentAccess(db, userId, assessment, enrollment, now))) {
    throw httpError(403, 'You are no longer eligible to take this assessment.');
  }
  return { assessment, enrollment };
}

async function listStudentAssessments(userId, filters) {
  await assertActiveStudent(prisma, userId);
  const where = {
    status: 'PUBLISHED',
    ...(filters.search ? {
      OR: [
        { title: { contains: filters.search, mode: 'insensitive' } },
        { instructions: { contains: filters.search, mode: 'insensitive' } },
        { event: { title: { contains: filters.search, mode: 'insensitive' } } },
      ],
    } : {}),
  };
  const batchSize = 100;
  const now = new Date();
  const items = [];
  let total = 0;
  let skip = 0;

  while (true) {
    const assessments = await prisma.assessment.findMany({
      where,
      select: {
        ...STUDENT_ASSESSMENT_SELECT,
        enrollments: {
          where: { userId },
          select: STUDENT_ENROLLMENT_SELECT,
        },
      },
      orderBy: [{ opensAt: 'asc' }, { createdAt: 'desc' }],
      skip,
      take: batchSize,
    });
    if (assessments.length === 0) break;
    skip += assessments.length;

    const eventIds = assessments.map((assessment) => assessment.eventId).filter(Boolean);
    const eligibleEvents = await findEligibleEventMap(prisma, userId, eventIds);
    for (const assessment of assessments) {
      const enrollment = assessment.enrollments[0] || null;
      const hasEventEligibility = !assessment.eventId || eligibleEvents.has(assessment.eventId);
      let eligible = false;
      if (assessment.enrollmentPolicy === 'VOLUNTARY') eligible = hasEventEligibility;
      if (assessment.enrollmentPolicy === 'EVENT_REGISTRATION') eligible = Boolean(assessment.eventId && hasEventEligibility);
      if (assessment.enrollmentPolicy === 'MANDATORY') {
        eligible = enrollment?.status === 'ENROLLED' && hasEventEligibility;
      }
      if (assessment.enrollmentPolicy === 'INVITATION') {
        eligible = Boolean(
          enrollment
          && (enrollment.status === 'ENROLLED' || isActiveInvitation(enrollment, now))
          && hasEventEligibility,
        );
      }
      if (enrollment?.status === 'REVOKED') eligible = false;
      if (!eligible) continue;

      total += 1;
      if (total > (filters.page - 1) * filters.limit && total <= filters.page * filters.limit) {
        const canEnroll = await canStudentEnroll(
          prisma,
          userId,
          assessment,
          enrollment,
          now,
          hasEventEligibility,
        );
        items.push(serializeStudentAssessment(assessment, enrollment, canEnroll));
      }
    }
  }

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

async function getStudentAssessment(userId, assessmentId) {
  await assertActiveStudent(prisma, userId);
  const assessment = await getStudentAssessmentRow(prisma, assessmentId, userId);
  if (!assessment || assessment.status !== 'PUBLISHED') throw httpError(404, 'Published assessment not found.');
  const enrollment = assessment.enrollments[0] || null;
  const now = new Date();
  const accessible = await hasStudentAssessmentAccess(prisma, userId, assessment, enrollment, now);
  if (!accessible) throw httpError(404, 'Assessment is not available to this student.');
  const aggregate = await prisma.assessmentQuestion.aggregate({
    where: { assessmentId },
    _sum: { marks: true },
  });
  return {
    assessment: serializeStudentAssessment(
      { ...assessment, _count: assessment._count },
      enrollment,
      await canStudentEnroll(prisma, userId, assessment, enrollment, now),
    ),
    totalMarks: aggregate._sum.marks?.toString() || '0',
  };
}

async function getStudentEnrollment(userId, assessmentId) {
  await assertActiveStudent(prisma, userId);
  const assessment = await getStudentAssessmentRow(prisma, assessmentId, userId);
  if (!assessment) throw httpError(404, 'Assessment not found.');
  const enrollment = assessment.enrollments[0] || null;
  const now = new Date();
  if (
    assessment.status === 'DRAFT'
    || (assessment.status === 'PUBLISHED' && !(await hasStudentAssessmentAccess(
      prisma,
      userId,
      assessment,
      enrollment,
      now,
    )))
    || (assessment.status !== 'PUBLISHED' && !enrollment)
  ) {
    throw httpError(404, 'Assessment enrollment is not available to this student.');
  }
  return {
    assessment: serializeStudentAssessment(
      assessment,
      enrollment,
      await canStudentEnroll(prisma, userId, assessment, enrollment, now),
    ),
    enrollment: serializeStudentEnrollment(enrollment),
  };
}

async function listFacultyAssessmentEnrollments(facultyId, assessmentId, filters) {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { id: true, eventId: true },
  });
  if (!assessment) throw httpError(404, 'Assessment not found.');
  if (!assessment.eventId) throw httpError(404, 'Event-linked assessment not found.');
  const assignment = await prisma.eventFacultyAssignment.findUnique({
    where: { eventId_facultyId: { eventId: assessment.eventId, facultyId } },
    select: { id: true },
  });
  if (!assignment) throw httpError(403, 'You are not assigned to this assessment event.');
  return listAdminEnrollmentsForAssessment(assessmentId, filters);
}

async function listAdminEnrollmentsForAssessment(assessmentId, filters) {
  const where = { assessmentId };
  if (filters.status) where.status = filters.status;
  if (filters.search) {
    where.user = {
      OR: [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { email: { contains: filters.search, mode: 'insensitive' } },
      ],
    };
  }
  const orderBy = filters.sortBy === 'userName'
    ? { user: { name: filters.sortOrder } }
    : { [filters.sortBy]: filters.sortOrder };
  const [items, total, grouped] = await Promise.all([
    prisma.assessmentEnrollment.findMany({
      where,
      select: ENROLLMENT_SELECT,
      orderBy,
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
    }),
    prisma.assessmentEnrollment.count({ where }),
    prisma.assessmentEnrollment.groupBy({
      by: ['status'],
      where: { assessmentId },
      _count: { _all: true },
    }),
  ]);
  const counts = Object.fromEntries(
    ['INVITED', 'ELIGIBLE', 'ENROLLED', 'REVOKED', 'COMPLETED']
      .map((status) => [status, grouped.find((entry) => entry.status === status)?._count._all || 0]),
  );
  return {
    items: items.map(serializeAdminEnrollment),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
    counts: { total: Object.values(counts).reduce((sum, count) => sum + count, 0), ...counts },
  };
}

async function getFacultyAssessmentEnrollment(facultyId, assessmentId, enrollmentId) {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { id: true, eventId: true },
  });
  if (!assessment) throw httpError(404, 'Assessment not found.');
  if (!assessment.eventId) throw httpError(404, 'Event-linked assessment not found.');
  const assignment = await prisma.eventFacultyAssignment.findUnique({
    where: { eventId_facultyId: { eventId: assessment.eventId, facultyId } },
    select: { id: true },
  });
  if (!assignment) throw httpError(403, 'You are not assigned to this assessment event.');
  const enrollment = await prisma.assessmentEnrollment.findFirst({
    where: { id: enrollmentId, assessmentId },
    select: ENROLLMENT_SELECT,
  });
  if (!enrollment) throw httpError(404, 'Assessment enrollment not found.');
  return serializeAdminEnrollment(enrollment);
}

module.exports = {
  createAdminEnrollment,
  createStudentEnrollment,
  assertActiveStudent,
  getStudentAttemptContext,
  getAdminEnrollment,
  getFacultyAssessmentEnrollment,
  getStudentAssessment,
  getStudentEnrollment,
  listAdminEnrollments,
  listFacultyAssessmentEnrollments,
  listStudentAssessments,
  revokeAdminEnrollment,
};
