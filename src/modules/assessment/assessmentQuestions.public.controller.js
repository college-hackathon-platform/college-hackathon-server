const { asyncController } = require('./assessment.http');
const service = require('./assessmentQuestions.public');

const get = asyncController(async (req) => {
  const data = await service.getPublishedQuestionDetails(req.user, req.params.assessmentId);
  return { statusCode: 200, message: 'Assessment problems retrieved.', data };
});
module.exports = { get };
