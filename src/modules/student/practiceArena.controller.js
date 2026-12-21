const { asyncController } = require('../assessment/assessment.http');
const practiceArenaService = require('./practiceArena.service');

const getOverview = asyncController(async (req) => {
  const data = await practiceArenaService.getOverview(req.user);
  return { statusCode: 200, message: 'Practice overview retrieved successfully.', data };
});

const listQuestions = asyncController(async (req) => {
  const data = await practiceArenaService.listQuestions(req.user, req.query);
  return { statusCode: 200, message: 'Practice questions retrieved successfully.', data };
});

const getQuestion = asyncController(async (req) => {
  const question = await practiceArenaService.getQuestion(req.user, req.params.questionId);
  return { statusCode: 200, message: 'Practice question retrieved successfully.', data: { question } };
});

const recordQuestionView = asyncController(async (req) => {
  const view = await practiceArenaService.recordQuestionView(req.user, req.params.questionId);
  return { statusCode: 200, message: 'Practice question view recorded successfully.', data: { view } };
});

const listHistory = asyncController(async (req) => {
  const data = await practiceArenaService.listHistory(req.user, req.query);
  return { statusCode: 200, message: 'Practice view history retrieved successfully.', data };
});

module.exports = {
  getOverview,
  listQuestions,
  getQuestion,
  recordQuestionView,
  listHistory,
};