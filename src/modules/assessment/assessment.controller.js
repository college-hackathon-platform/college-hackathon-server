const {
  assessmentIdSchema,
  createAssessmentSchema,
  listAssessmentsSchema,
  updateAssessmentSchema,
} = require('./assessment.validation');
const {
  serializeAssessment,
  serializeQuestionForAdmin,
} = require('./assessment.serializers');
const assessmentService = require('./assessment.service');
const assessmentQuestionService = require('./assessmentQuestion.service');
const { asyncController } = require('./assessment.http');
const {
  createAssessmentQuestionSchema,
  reorderAssessmentQuestionsSchema,
  updateAssessmentQuestionSchema,
  assessmentQuestionIdSchema,
} = require('./question.validation');

const create = asyncController(async (req) => {
  const payload = createAssessmentSchema.parse(req.body);
  const assessment = await assessmentService.createAssessment(req.user, payload);
  return {
    statusCode: 201,
    message: 'Assessment draft created successfully.',
    data: { assessment: serializeAssessment(assessment) },
  };
});

const list = asyncController(async (req) => {
  const filters = listAssessmentsSchema.parse(req.query);
  const result = await assessmentService.listAssessments(req.user, filters);
  return {
    statusCode: 200,
    message: 'Assessments retrieved successfully.',
    data: { ...result, items: result.items.map(serializeAssessment) },
  };
});

const getById = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const assessment = await assessmentService.getAssessment(req.user, assessmentId);
  return {
    statusCode: 200,
    message: 'Assessment retrieved successfully.',
    data: { assessment: serializeAssessment(assessment) },
  };
});

const update = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const payload = updateAssessmentSchema.parse(req.body);
  const assessment = await assessmentService.updateAssessment(req.user, assessmentId, payload);
  return {
    statusCode: 200,
    message: 'Assessment updated successfully.',
    data: { assessment: serializeAssessment(assessment) },
  };
});

const remove = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const result = await assessmentService.deleteAssessment(req.user, assessmentId);
  return { statusCode: 200, message: 'Assessment deleted successfully.', data: result };
});

const listQuestions = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const questions = await assessmentQuestionService.listAssessmentQuestions(req.user, assessmentId);
  return {
    statusCode: 200,
    message: 'Assessment questions retrieved successfully.',
    data: { items: questions.map(serializeQuestionForAdmin) },
  };
});

const addQuestion = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const payload = createAssessmentQuestionSchema.parse(req.body);
  const question = await assessmentQuestionService.createAssessmentQuestion(req.user, assessmentId, payload);
  return {
    statusCode: 201,
    message: 'Question added to assessment successfully.',
    data: { question: serializeQuestionForAdmin(question) },
  };
});

const updateQuestion = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const questionId = assessmentQuestionIdSchema.parse(req.params.questionId);
  const payload = updateAssessmentQuestionSchema.parse(req.body);
  const question = await assessmentQuestionService.updateAssessmentQuestion(req.user,
    assessmentId,
    questionId,
    payload,
  );
  return {
    statusCode: 200,
    message: 'Assessment question updated successfully.',
    data: { question: serializeQuestionForAdmin(question) },
  };
});

const reorderQuestions = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const { questionIds } = reorderAssessmentQuestionsSchema.parse(req.body);
  const questions = await assessmentQuestionService.reorderAssessmentQuestions(req.user,
    assessmentId,
    questionIds,
  );
  return {
    statusCode: 200,
    message: 'Assessment questions reordered successfully.',
    data: { items: questions.map(serializeQuestionForAdmin) },
  };
});

const removeQuestion = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const questionId = assessmentQuestionIdSchema.parse(req.params.questionId);
  const result = await assessmentQuestionService.deleteAssessmentQuestion(req.user,
    assessmentId,
    questionId,
  );
  return { statusCode: 200, message: 'Assessment question removed successfully.', data: result };
});

module.exports = {
  addQuestion,
  create,
  getById,
  list,
  listQuestions,
  remove,
  removeQuestion,
  reorderQuestions,
  update,
  updateQuestion,
};
