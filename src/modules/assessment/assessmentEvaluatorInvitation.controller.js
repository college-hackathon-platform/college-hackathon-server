const {
  assessmentIdSchema,
  invitationIdSchema,
  inviteEvaluatorSchema,
  listInvitationsSchema,
} = require('./assessmentEvaluatorInvitation.validation');
const invitationService = require('./assessmentEvaluatorInvitation.service');
const { asyncController } = require('./assessment.http');

const listInvitations = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const payload = listInvitationsSchema.parse(req.query);
  const result = await invitationService.listInvitations(assessmentId, payload);
  return { statusCode: 200, message: 'Assessment evaluator invitations retrieved successfully.', data: result };
});

const invite = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const payload = inviteEvaluatorSchema.parse(req.body);
  const result = await invitationService.inviteEvaluator(assessmentId, payload, req.user.id);
  return { statusCode: 201, message: result.emailDelivered ? 'Evaluator invitation sent successfully.' : 'Invitation created but email delivery failed.', data: result };
});

const revoke = asyncController(async (req) => {
  const invitationId = invitationIdSchema.parse(req.params.invitationId);
  const invitation = await invitationService.revokeInvitation(invitationId);
  return { statusCode: 200, message: 'Evaluator invitation revoked successfully.', data: { invitation } };
});

const resend = asyncController(async (req) => {
  const invitationId = invitationIdSchema.parse(req.params.invitationId);
  const result = await invitationService.resendInvitation(invitationId);
  return { statusCode: 200, message: result.emailDelivered ? 'Invitation email resent successfully.' : 'Invitation exists but email delivery failed.', data: result };
});

const regenerate = asyncController(async (req) => {
  const invitationId = invitationIdSchema.parse(req.params.invitationId);
  const result = await invitationService.regenerateInvitation(invitationId, req.user.id);
  return { statusCode: 201, message: result.emailDelivered ? 'Invitation regenerated and sent successfully.' : 'Invitation regenerated but email delivery failed.', data: result };
});

const getProgress = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const result = await invitationService.getEvaluationProgress(assessmentId);
  return { statusCode: 200, message: 'Evaluation progress retrieved successfully.', data: result };
});

const acceptInvitation = asyncController(async (req) => {
  const { token } = req.params;
  const result = await invitationService.acceptInvitation(token, req.user.id);
  return { statusCode: 200, message: 'Invitation accepted successfully.', data: result };
});

module.exports = { listInvitations, invite, revoke, resend, regenerate, getProgress, acceptInvitation };
