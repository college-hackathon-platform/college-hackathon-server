const codingQuestionBankService = require('./codingQuestionBank.service');
const { asyncController } = require('./assessment.http');

const listQuestions = asyncController(async (req) => {
  const result = await codingQuestionBankService.listQuestions(req.user, req.query);
  return { statusCode: 200, message: 'Coding questions retrieved successfully.', data: result };
});

const getQuestion = asyncController(async (req) => {
  const question = await codingQuestionBankService.getQuestion(req.user, req.params.questionId);
  return { statusCode: 200, message: 'Coding question retrieved successfully.', data: { question } };
});

const createQuestion = asyncController(async (req) => {
  const question = await codingQuestionBankService.createQuestion(req.user, req.body);
  return { statusCode: 201, message: 'Coding question created successfully.', data: { question } };
});

const updateQuestion = asyncController(async (req) => {
  const question = await codingQuestionBankService.updateQuestion(req.user, req.params.questionId, req.body);
  return { statusCode: 200, message: 'Coding question updated successfully.', data: { question } };
});

const publishQuestion = asyncController(async (req) => {
  const question = await codingQuestionBankService.publishQuestion(req.user, req.params.questionId);
  return { statusCode: 200, message: 'Coding question published successfully.', data: { question } };
});

const reviewQuestion = asyncController(async (req) => {
  const question = await codingQuestionBankService.reviewQuestion(req.user, req.params.questionId, req.body);
  return {
    statusCode: 200,
    message: req.body.action === 'APPROVE' ? 'Coding question approved for publication review.' : 'Coding question rejected.',
    data: { question },
  };
});

const reviewQuestionRights = asyncController(async (req) => {
  const question = await codingQuestionBankService.reviewQuestionRights(req.user, req.params.questionId, req.body);
  return { statusCode: 200, message: 'Question redistribution rights status updated.', data: { question } };
});

const validateQuestion = asyncController(async (req) => {
  const result = await codingQuestionBankService.validateQuestion(req.user, req.params.questionId, req.body);
  return {
    statusCode: 200,
    message: result.valid ? 'Technical validation passed.' : result.errors.join(' '),
    data: { validation: result },
  };
});

const archiveQuestion = asyncController(async (req) => {
  const question = await codingQuestionBankService.archiveQuestion(req.user, req.params.questionId);
  return { statusCode: 200, message: 'Coding question archived successfully.', data: { question } };
});

const restoreQuestion = asyncController(async (req) => {
  const question = await codingQuestionBankService.restoreQuestion(req.user, req.params.questionId);
  return { statusCode: 200, message: 'Coding question restored successfully.', data: { question } };
});

const importQuestions = asyncController(async (req) => {
  const { records, sourceId } = req.body;
  const result = await codingQuestionBankService.importQuestions(req.user, records, sourceId);
  return { statusCode: 200, message: `Import complete. ${result.importedCount} imported, ${result.skippedCount} duplicates, ${result.failedCount} failed.`, data: result };
});

const getImportHistory = asyncController(async (req) => {
  const result = await codingQuestionBankService.getImportHistory(req.user, req.query);
  return { statusCode: 200, message: 'Import history retrieved successfully.', data: result };
});

const getFacets = asyncController(async (req) => {
  const facets = await codingQuestionBankService.getFacets(req.user);
  return { statusCode: 200, message: 'Question bank facets retrieved successfully.', data: { facets } };
});

const getQuestionStats = asyncController(async (req) => {
  const stats = await codingQuestionBankService.getQuestionStats(req.user, req.params.questionId);
  return { statusCode: 200, message: 'Question statistics retrieved successfully.', data: { stats } };
});

const getQuestionBankStats = asyncController(async (req) => {
  const stats = await codingQuestionBankService.getQuestionBankStats(req.user);
  return { statusCode: 200, message: 'Coding question bank statistics retrieved successfully.', data: { stats } };
});

const listSources = asyncController(async (req) => {
  const sources = await codingQuestionBankService.listSources(req.user);
  return { statusCode: 200, message: 'Question sources retrieved successfully.', data: { sources } };
});

const createSource = asyncController(async (req) => {
  const source = await codingQuestionBankService.createSource(req.user, req.body);
  return { statusCode: 201, message: 'Question source created successfully.', data: { source } };
});

module.exports = {
  listQuestions,
  getQuestion,
  createQuestion,
  updateQuestion,
  publishQuestion,
  reviewQuestion,
  reviewQuestionRights,
  validateQuestion,
  archiveQuestion,
  restoreQuestion,
  importQuestions,
  getImportHistory,
  getFacets,
  getQuestionStats,
  getQuestionBankStats,
  listSources,
  createSource,
};
