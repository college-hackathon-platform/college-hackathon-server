const evaluationService = require('./assessment.evaluation.service');
const {
  answerIdSchema,
  assessmentIdSchema,
  attemptIdSchema,
  listAssessmentsSchema,
  listAttemptsSchema,
  saveEvaluationSchema,
} = require('./assessment.evaluation.validation');
const { asyncController } = require('./assessment.http');

const listAssessments = asyncController(async (req) => {
  const filters = listAssessmentsSchema.parse(req.query);
  const result = await evaluationService.listAssignedAssessments(req.user, filters);
  return {
    statusCode: 200,
    message: 'Evaluation assessments retrieved successfully.',
    data: result,
  };
});

const getAssessment = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const result = await evaluationService.getAssessmentEvaluation(req.user, assessmentId);
  return {
    statusCode: 200,
    message: 'Assessment evaluation retrieved successfully.',
    data: result,
  };
});

const listAttempts = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const filters = listAttemptsSchema.parse(req.query);
  const result = await evaluationService.listAttemptQueue(req.user, assessmentId, filters);
  return {
    statusCode: 200,
    message: 'Evaluation attempt queue retrieved successfully.',
    data: result,
  };
});

const getAttempt = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const attemptId = attemptIdSchema.parse(req.params.attemptId);
  const result = await evaluationService.getAttemptEvaluationDetail(req.user, assessmentId, attemptId);
  return {
    statusCode: 200,
    message: 'Evaluation attempt detail retrieved successfully.',
    data: result,
  };
});

const getAnswer = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const attemptId = attemptIdSchema.parse(req.params.attemptId);
  const answerId = answerIdSchema.parse(req.params.answerId);
  const result = await evaluationService.getAnswerEvaluationDetail(
    req.user,
    assessmentId,
    attemptId,
    answerId,
  );
  return {
    statusCode: 200,
    message: 'Answer evaluation retrieved successfully.',
    data: result,
  };
});

const saveEvaluation = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const attemptId = attemptIdSchema.parse(req.params.attemptId);
  const answerId = answerIdSchema.parse(req.params.answerId);
  const payload = saveEvaluationSchema.parse(req.body);
  const result = await evaluationService.saveAnswerEvaluation(
    req.user,
    assessmentId,
    attemptId,
    answerId,
    payload,
  );
  return {
    statusCode: 200,
    message: 'Evaluation saved successfully.',
    data: result,
  };
});

module.exports = {
  getAnswer,
  getAssessment,
  getAttempt,
  listAssessments,
  listAttempts,
  saveEvaluation,
};
