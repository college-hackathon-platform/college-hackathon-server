const codingSubmissionService = require('./codingSubmission.service');
const { asyncController } = require('./assessment.http');

const runCustomCode = asyncController(async (req) => {
  const result = await codingSubmissionService.runCustomCode(req.user, req.params.contestId, req.params.problemId, req.body);
  return { statusCode: 200, message: 'Code executed successfully.', data: result };
});

const submitSolution = asyncController(async (req) => {
  const { submission, judgeJob } = await codingSubmissionService.submitSolution(req.user, req.params.contestId, req.params.problemId, req.body);
  return { statusCode: 201, message: 'Solution submitted successfully and queued for judging.', data: { submission, judgeJob } };
});

const getSubmissionStatus = asyncController(async (req) => {
  const submission = await codingSubmissionService.getSubmissionStatus(req.user, req.params.submissionId);
  return { statusCode: 200, message: 'Submission status retrieved.', data: { submission } };
});

const rejudgeSubmission = asyncController(async (req) => {
  const submission = await codingSubmissionService.rejudgeSubmission(req.user, req.params.submissionId);
  return { statusCode: 200, message: 'Submission queued for rejudging.', data: { submission } };
});

const listSubmissions = asyncController(async (req) => {
  const result = await codingSubmissionService.listSubmissions(req.user, req.params.contestId, req.query);
  return { statusCode: 200, message: 'Submissions retrieved successfully.', data: result };
});

const getContestLeaderboard = asyncController(async (req) => {
  const leaderboard = await codingSubmissionService.getContestLeaderboard(req.user, req.params.contestId);
  return { statusCode: 200, message: 'Leaderboard retrieved successfully.', data: { leaderboard } };
});

module.exports = {
  runCustomCode,
  submitSolution,
  getSubmissionStatus,
  rejudgeSubmission,
  listSubmissions,
  getContestLeaderboard,
};
