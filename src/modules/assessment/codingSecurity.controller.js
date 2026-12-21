const { asyncController } = require('./assessment.http');
const service = require('./codingSecurity.service');

const getArena = asyncController(async (req) => {
  const data = await service.getArena(req.user, req.params.contestId);
  return { statusCode: 200, message: 'Contest arena details retrieved.', data };
});

const acceptInstructions = asyncController(async (req) => {
  const acceptance = await service.acceptInstructions(req.user, req.params.contestId, req.body || {});
  return { statusCode: 200, message: 'Contest instructions acknowledged.', data: { acceptance } };
});

const startAttempt = asyncController(async (req) => {
  const data = await service.startAttempt(req.user, req.params.contestId);
  return { statusCode: data.resumed ? 200 : 201, message: data.resumed ? 'Contest attempt resumed.' : 'Contest attempt started.', data };
});

const getProblem = asyncController(async (req) => {
  const data = await service.getProblem(req.user, req.params.contestId, req.params.problemId);
  return { statusCode: 200, message: 'Contest problem retrieved.', data };
});

const recordEvent = asyncController(async (req) => {
  const data = await service.recordEvent(req.user, req.params.contestId, req.body);
  return { statusCode: 201, message: 'Security event recorded.', data };
});

const getViolations = asyncController(async (req) => {
  const items = await service.getAdminViolations(req.user, req.params.contestId);
  return { statusCode: 200, message: 'Contest security events retrieved.', data: { items } };
});

module.exports = { getArena, acceptInstructions, startAttempt, getProblem, recordEvent, getViolations };
