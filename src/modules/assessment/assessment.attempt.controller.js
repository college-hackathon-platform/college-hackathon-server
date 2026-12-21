const { asyncController } = require('./assessment.http');
const attemptService = require('./assessment.attempt.service');
const {
  assessmentIdSchema,
  assessmentQuestionIdSchema,
  attemptIdSchema,
  saveAnswerSchema,
} = require('./assessment.attempt.validation');

const startAttempt = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const attempt = await attemptService.startAssessmentAttempt(req.user.id, assessmentId);
  return {
    statusCode: 201,
    message: 'Assessment attempt started successfully.',
    data: { attempt },
  };
});

const getActiveAttempt = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const attempt = await attemptService.getActiveAssessmentAttempt(req.user.id, assessmentId);
  return {
    statusCode: 200,
    message: attempt ? 'Active assessment attempt retrieved.' : 'No active assessment attempt exists.',
    data: { attempt },
  };
});

const getAttemptHistory = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const result = await attemptService.getAssessmentAttemptHistory(req.user.id, assessmentId);
  return {
    statusCode: 200,
    message: 'Assessment attempt history retrieved successfully.',
    data: result,
  };
});

const getAttempt = asyncController(async (req) => {
  const attemptId = attemptIdSchema.parse(req.params.attemptId);
  const result = await attemptService.getAssessmentAttempt(req.user.id, attemptId);
  return {
    statusCode: 200,
    message: 'Assessment attempt retrieved successfully.',
    data: result,
  };
});

const saveAnswer = asyncController(async (req) => {
  const attemptId = attemptIdSchema.parse(req.params.attemptId);
  const questionId = assessmentQuestionIdSchema.parse(req.params.questionId);
  const payload = saveAnswerSchema.parse(req.body);
  const result = await attemptService.saveAssessmentAnswer(req.user.id, attemptId, questionId, payload);
  return {
    statusCode: 200,
    message: 'Answer saved successfully.',
    data: result,
  };
});

const submitAttempt = asyncController(async (req) => {
  const attemptId = attemptIdSchema.parse(req.params.attemptId);
  const result = await attemptService.submitAssessmentAttempt(req.user.id, attemptId);
  return {
    statusCode: 200,
    message: 'Assessment submission confirmed.',
    data: result,
  };
});

module.exports = {
  getActiveAttempt,
  getAttempt,
  getAttemptHistory,
  saveAnswer,
  startAttempt,
  submitAttempt,
};
