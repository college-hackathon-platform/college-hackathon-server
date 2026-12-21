const crypto = require('crypto');
const { Prisma } = require('@prisma/client');
const prisma = require('../../config/database');
const mailService = require('../../services/mailService');
const { getMailConfig } = require('../../config/env');

const INVITATION_DAYS = 7;

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

async function expirePending() {
  await prisma.assessmentEvaluatorInvitation.updateMany({
    where: { status: 'PENDING', expiresAt: { lte: new Date() } },
    data: { status: 'EXPIRED' },
  });
}

const SAFE_SELECT = {
  id: true, assessmentId: true, email: true, name: true, status: true,
  emailDeliveryStatus: true, emailDeliveryError: true, emailedAt: true,
  expiresAt: true, acceptedAt: true, acceptedByUserId: true, revokedAt: true,
  createdById: true, createdAt: true, updatedAt: true,
};

async function listInvitations(assessmentId, payload) {
  await expirePending();
  const assessment = await prisma.assessment.findUnique({ where: { id: assessmentId }, select: { id: true } });
  if (!assessment) throw httpError(404, 'Assessment not found.');

  const where = { assessmentId };
  if (payload.status) where.status = payload.status;
  if (payload.search) {
    where.OR = [
      { email: { contains: payload.search, mode: 'insensitive' } },
      { name: { contains: payload.search, mode: 'insensitive' } },
    ];
  }

  const [invitations, total] = await Promise.all([
    prisma.assessmentEvaluatorInvitation.findMany({
      where,
      select: {
        ...SAFE_SELECT,
        acceptedBy: { select: { id: true, name: true, email: true, role: true } },
      },
      orderBy: { [payload.sortBy]: payload.sortOrder },
      skip: (payload.page - 1) * payload.limit,
      take: payload.limit,
    }),
    prisma.assessmentEvaluatorInvitation.count({ where }),
  ]);

  return { invitations, pagination: { page: payload.page, limit: payload.limit, total, totalPages: Math.ceil(total / payload.limit) } };
}

async function inviteEvaluator(assessmentId, payload, createdById) {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { id: true, title: true, status: true, creator: { select: { name: true } } },
  });
  if (!assessment) throw httpError(404, 'Assessment not found.');
  if (assessment.status === 'ARCHIVED') throw httpError(409, 'Evaluator invitations cannot be created for an archived assessment.');

  await expirePending();
  const existing = await prisma.assessmentEvaluatorInvitation.findFirst({
    where: { assessmentId, email: payload.email, status: 'PENDING', expiresAt: { gt: new Date() } },
  });
  if (existing) throw httpError(409, 'A pending evaluator invitation already exists for this email and assessment.');

  const secret = createSecret();
  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000);

  try {
    const invitation = await prisma.assessmentEvaluatorInvitation.create({
      data: {
        assessmentId,
        email: payload.email,
        name: payload.name || null,
        tokenHash: hashToken(secret),
        status: 'PENDING',
        emailDeliveryStatus: 'PENDING',
        expiresAt,
        createdById,
      },
      select: SAFE_SELECT,
    });
    return deliverInvitation(invitation, assessment, secret);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw httpError(409, 'A pending evaluator invitation already exists for this email and assessment.');
    }
    throw error;
  }
}

async function revokeInvitation(invitationId) {
  const invitation = await prisma.assessmentEvaluatorInvitation.findUnique({ where: { id: invitationId } });
  if (!invitation) throw httpError(404, 'Assessment evaluator invitation not found.');
  if (!['PENDING', 'ACCEPTED'].includes(invitation.status)) throw httpError(409, 'Only pending or accepted invitations can be revoked.');
  return prisma.assessmentEvaluatorInvitation.update({
    where: { id: invitationId },
    data: { status: 'REVOKED', revokedAt: new Date() },
    select: SAFE_SELECT,
  });
}

async function resendInvitation(invitationId) {
  const invitation = await prisma.assessmentEvaluatorInvitation.findUnique({
    where: { id: invitationId },
    include: { assessment: { select: { id: true, title: true, status: true, creator: { select: { name: true } } } } },
  });
  if (!invitation) throw httpError(404, 'Assessment evaluator invitation not found.');
  if (invitation.status !== 'PENDING') throw httpError(409, 'Only pending invitations can be resent.');
  if (invitation.expiresAt <= new Date()) throw httpError(409, 'This invitation has expired. Regenerate it before resending.');

  const secret = createSecret();
  const updated = await prisma.assessmentEvaluatorInvitation.update({
    where: { id: invitationId },
    data: { tokenHash: hashToken(secret), emailDeliveryStatus: 'PENDING', emailDeliveryError: null },
    select: SAFE_SELECT,
  });
  return deliverInvitation(updated, invitation.assessment, secret);
}

async function regenerateInvitation(invitationId, createdById) {
  const invitation = await prisma.assessmentEvaluatorInvitation.findUnique({
    where: { id: invitationId },
    include: { assessment: { select: { id: true, title: true, status: true, creator: { select: { name: true } } } } },
  });
  if (!invitation) throw httpError(404, 'Assessment evaluator invitation not found.');
  if (invitation.status !== 'PENDING') throw httpError(409, 'Only pending invitations can be regenerated.');

  const secret = createSecret();
  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000);
  const regenerated = await prisma.assessmentEvaluatorInvitation.update({
    where: { id: invitationId },
    data: { tokenHash: hashToken(secret), expiresAt, revokedAt: null, emailDeliveryStatus: 'PENDING', emailDeliveryError: null, createdById },
    select: SAFE_SELECT,
  });
  return deliverInvitation(regenerated, invitation.assessment, secret);
}

async function deliverInvitation(invitation, assessment, secret) {
  const config = getMailConfig();
  let delivered = false;

  if (!config.configured) {
    await prisma.assessmentEvaluatorInvitation.update({
      where: { id: invitation.id },
      data: { emailDeliveryStatus: 'FAILED', emailDeliveryError: 'SMTP configuration is incomplete.' },
    });
  } else {
    try {
      await mailService.sendAssessmentEvaluatorInvitation({
        evaluatorName: invitation.name || invitation.email,
        evaluatorEmail: invitation.email,
        assessment,
        expiresAt: invitation.expiresAt,
        invitationToken: secret,
        inviterName: assessment.creator?.name || config.fromName,
      });
      delivered = true;
      await prisma.assessmentEvaluatorInvitation.update({
        where: { id: invitation.id },
        data: { emailDeliveryStatus: 'SENT', emailDeliveryError: null, emailedAt: new Date() },
      });
    } catch (error) {
      const parts = [];
      if (error?.code) parts.push(`code=${error.code}`);
      if (error?.responseCode) parts.push(`smtp=${error.responseCode}`);
      if (error?.response) parts.push(error.response);
      else if (error?.message) parts.push(error.message);
      const detail = parts.join(' | ') || 'Email delivery failed';
      console.error('[mail] assessment evaluator delivery failed:', detail);
      await prisma.assessmentEvaluatorInvitation.update({
        where: { id: invitation.id },
        data: { emailDeliveryStatus: 'FAILED', emailDeliveryError: detail.slice(0, 500) },
      });
    }
  }

  const updated = await prisma.assessmentEvaluatorInvitation.findUnique({
    where: { id: invitation.id },
    select: {
      ...SAFE_SELECT,
      acceptedBy: { select: { id: true, name: true, email: true, role: true } },
    },
  });

  return {
    invitation: updated,
    copyableLink: `/assessment-evaluator/invitations/${secret}`,
    emailDelivered: delivered,
  };
}

async function getInvitationByToken(token) {
  if (!token || token.length < 32) throw httpError(404, 'Invalid assessment evaluator invitation.');
  await expirePending();
  const invitation = await prisma.assessmentEvaluatorInvitation.findFirst({
    where: { tokenHash: hashToken(token) },
    include: {
      assessment: { select: { id: true, title: true, instructions: true, status: true } },
      createdBy: { select: { name: true } },
    },
  });
  if (!invitation) throw httpError(404, 'Invalid assessment evaluator invitation.');
  if (invitation.status === 'REVOKED') throw httpError(410, 'This evaluator invitation has been revoked.');
  if (invitation.status === 'EXPIRED' || invitation.expiresAt <= new Date()) throw httpError(410, 'This evaluator invitation has expired.');

  return {
    invitation: {
      id: invitation.id,
      email: invitation.email,
      name: invitation.name,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      acceptedAt: invitation.acceptedAt,
      assessment: invitation.assessment,
      inviterName: invitation.createdBy?.name || null,
    },
  };
}

async function acceptInvitation(token, userId) {
  if (!token || token.length < 32) throw httpError(404, 'Invalid assessment evaluator invitation.');
  await expirePending();

  return prisma.$transaction(async (tx) => {
    const invitation = await tx.assessmentEvaluatorInvitation.findFirst({
      where: { tokenHash: hashToken(token) },
      include: { assessment: { select: { id: true, title: true, status: true } } },
    });
    if (!invitation) throw httpError(404, 'Invalid assessment evaluator invitation.');
    if (invitation.status === 'REVOKED') throw httpError(410, 'This evaluator invitation has been revoked.');
    if (invitation.status === 'EXPIRED' || invitation.expiresAt <= new Date()) throw httpError(410, 'This evaluator invitation has expired.');
    if (invitation.assessment.status === 'ARCHIVED') throw httpError(410, 'This assessment has been archived and can no longer accept evaluator invitations.');
    if (invitation.status === 'ACCEPTED') throw httpError(409, 'This invitation has already been accepted.');

    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, email: true, role: true } });
    if (!user) throw httpError(404, 'User not found.');
    if (user.email.toLowerCase() !== invitation.email.toLowerCase()) {
      throw httpError(403, 'This invitation was issued to a different email address.');
    }

    const updated = await tx.assessmentEvaluatorInvitation.update({
      where: { id: invitation.id },
      data: { status: 'ACCEPTED', acceptedAt: new Date(), acceptedByUserId: userId },
      select: { ...SAFE_SELECT, acceptedBy: { select: { id: true, name: true, email: true, role: true } } },
    });

    return { invitation: updated, assessment: invitation.assessment };
  });
}

async function getEvaluationProgress(assessmentId) {
  const assessment = await prisma.assessment.findUnique({ where: { id: assessmentId }, select: { id: true } });
  if (!assessment) throw httpError(404, 'Assessment not found.');

  const [invitations, submittedAttempts, pendingManual, completedManual, manualCompletions] = await Promise.all([
    prisma.assessmentEvaluatorInvitation.findMany({
      where: { assessmentId, status: 'ACCEPTED' },
      select: {
        id: true, email: true, name: true, acceptedAt: true,
        acceptedBy: { select: { id: true, name: true, email: true } },
      },
    }),
    prisma.assessmentAttempt.count({ where: { assessmentId, status: { in: ['SUBMITTED', 'AUTO_SUBMITTED'] } } }),
    prisma.assessmentEvaluation.count({
      where: { assessmentId, status: { in: ['PENDING', 'IN_PROGRESS', 'RETURNED'] }, question: { is: { gradingMode: 'MANUAL' } } },
    }),
    prisma.assessmentEvaluation.count({
      where: { assessmentId, status: 'COMPLETED', question: { is: { gradingMode: 'MANUAL' } } },
    }),
    prisma.assessmentEvaluation.findMany({
      where: {
        assessmentId,
        status: 'COMPLETED',
        evaluatorId: { not: null },
        question: { is: { gradingMode: 'MANUAL' } },
      },
      select: { evaluatorId: true },
    }),
  ]);
  const completionsByEvaluator = new Map();
  for (const evaluation of manualCompletions) {
    completionsByEvaluator.set(evaluation.evaluatorId, (completionsByEvaluator.get(evaluation.evaluatorId) || 0) + 1);
  }

  return {
    assignedEvaluators: invitations.map((invitation) => ({
      ...invitation,
      completedManualEvaluations: completionsByEvaluator.get(invitation.acceptedByUserId) || 0,
    })),
    submittedAttempts,
    pendingManualEvaluations: pendingManual,
    completedManualEvaluations: completedManual,
  };
}

module.exports = {
  listInvitations,
  inviteEvaluator,
  revokeInvitation,
  resendInvitation,
  regenerateInvitation,
  getInvitationByToken,
  acceptInvitation,
  getEvaluationProgress,
};
