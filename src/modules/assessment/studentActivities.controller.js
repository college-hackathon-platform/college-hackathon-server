const { asyncController } = require('./assessment.http');
const service = require('./studentActivities.service');

const list = asyncController(async (req) => {
  const data = await service.listStudentActivities(req.user);
  return { statusCode: 200, message: 'Student activities retrieved.', data };
});

module.exports = { list };
