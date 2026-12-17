const { asyncController } = require('../assessment/assessment.http');
const service = require('./studentProfile.service');

const get = asyncController(async (req) => {
  const data = await service.getStudentProfile(req.user);
  return { statusCode: 200, message: 'Student profile retrieved successfully.', data };
});

const update = asyncController(async (req) => {
  const data = await service.updateStudentProfile(req.user, req.body);
  return { statusCode: 200, message: 'Student profile updated successfully.', data };
});

module.exports = { get, update };
