const codingRegistrationService = require('./codingRegistration.service');
const { asyncController } = require('./assessment.http');

const register = asyncController(async (req) => {
  const registration = await codingRegistrationService.registerStudent(req.user, req.params.contestId);
  return { statusCode: 201, message: 'Successfully registered for the contest.', data: { registration } };
});

const cancelRegistration = asyncController(async (req) => {
  const registration = await codingRegistrationService.cancelRegistration(req.user, req.params.contestId);
  return { statusCode: 200, message: 'Registration cancelled successfully.', data: { registration } };
});

const reviewRegistration = asyncController(async (req) => {
  const registration = await codingRegistrationService.reviewRegistration(req.user, req.params.registrationId, req.body);
  return { statusCode: 200, message: `Registration ${req.body.action === 'APPROVE' ? 'approved' : 'rejected'} successfully.`, data: { registration } };
});

const listRegistrations = asyncController(async (req) => {
  const result = await codingRegistrationService.listRegistrations(req.user, req.params.contestId, req.query);
  return { statusCode: 200, message: 'Registrations retrieved successfully.', data: result };
});

const getMyRegistration = asyncController(async (req) => {
  const registration = await codingRegistrationService.getMyRegistration(req.user, req.params.contestId);
  return { statusCode: 200, message: 'Registration status retrieved.', data: { registration } };
});

const getRegistrationAnalytics = asyncController(async (req) => {
  const analytics = await codingRegistrationService.getRegistrationAnalytics(req.user, req.params.contestId);
  return { statusCode: 200, message: 'Registration analytics retrieved successfully.', data: { analytics } };
});

module.exports = {
  register,
  cancelRegistration,
  reviewRegistration,
  listRegistrations,
  getMyRegistration,
  getRegistrationAnalytics,
};
