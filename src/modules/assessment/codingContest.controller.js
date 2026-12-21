const codingContestService = require('./codingContest.service');
const codingQuestionBankService = require('./codingQuestionBank.service');
const codingRegistrationService = require('./codingRegistration.service');
const codingSubmissionService = require('./codingSubmission.service');
const { asyncController } = require('./assessment.http');

const create = asyncController(async (req) => {
  const contest = await codingContestService.createContest(req.user, req.body);
  return {
    statusCode: 201,
    message: 'Coding contest created successfully.',
    data: { contest },
  };
});

const list = asyncController(async (req) => {
  const result = await codingContestService.listContests(req.user, req.query);
  return {
    statusCode: 200,
    message: 'Coding contests retrieved successfully.',
    data: result,
  };
});

const getById = asyncController(async (req) => {
  const contest = await codingContestService.getContest(req.user, req.params.contestId);
  return {
    statusCode: 200,
    message: 'Coding contest retrieved successfully.',
    data: { contest },
  };
});

const update = asyncController(async (req) => {
  const contest = await codingContestService.updateContest(req.user, req.params.contestId, req.body);
  return {
    statusCode: 200,
    message: 'Coding contest updated successfully.',
    data: { contest },
  };
});

const remove = asyncController(async (req) => {
  const result = await codingContestService.deleteContest(req.user, req.params.contestId);
  return {
    statusCode: 200,
    message: 'Coding contest deleted successfully.',
    data: result,
  };
});

const addProblem = asyncController(async (req) => {
  const problem = await codingContestService.addProblem(req.user, req.params.contestId, req.body);
  return {
    statusCode: 201,
    message: 'Problem added to contest successfully.',
    data: { problem },
  };
});

const updateProblem = asyncController(async (req) => {
  const problem = await codingContestService.updateProblem(req.user, req.params.contestId, req.params.problemId, req.body);
  return {
    statusCode: 200,
    message: 'Contest problem updated successfully.',
    data: { problem },
  };
});

const removeProblem = asyncController(async (req) => {
  const result = await codingContestService.deleteProblem(req.user, req.params.contestId, req.params.problemId);
  return {
    statusCode: 200,
    message: 'Problem removed from contest successfully.',
    data: result,
  };
});

const attachQuestionsFromBank = asyncController(async (req) => {
  const problems = await codingContestService.addQuestionsFromBank(req.user, req.params.contestId, req.body);
  return {
    statusCode: 201,
    message: 'Approved question-bank items attached to the contest.',
    data: { problems },
  };
});

const addTestCase = asyncController(async (req) => {
  const testCase = await codingContestService.addTestCase(req.user, req.params.contestId, req.params.problemId, req.body);
  return {
    statusCode: 201,
    message: 'Test case added to problem successfully.',
    data: { testCase },
  };
});

const updateTestCase = asyncController(async (req) => {
  const testCase = await codingContestService.updateTestCase(req.user, req.params.contestId, req.params.problemId, req.params.testCaseId, req.body);
  return {
    statusCode: 200,
    message: 'Test case updated successfully.',
    data: { testCase },
  };
});

const removeTestCase = asyncController(async (req) => {
  const result = await codingContestService.deleteTestCase(req.user, req.params.contestId, req.params.problemId, req.params.testCaseId);
  return {
    statusCode: 200,
    message: 'Test case removed successfully.',
    data: result,
  };
});

const submitForReview = asyncController(async (req) => {
  const contest = await codingContestService.submitContestForReview(req.user, req.params.contestId);
  return {
    statusCode: 200,
    message: 'Contest submitted for Admin review successfully.',
    data: { contest },
  };
});

const review = asyncController(async (req) => {
  const contest = await codingContestService.reviewContest(req.user, req.params.contestId, req.body);
  return {
    statusCode: 200,
    message: `Contest ${req.body.action === 'APPROVE' ? 'approved' : 'returned with changes requested'}.`,
    data: { contest },
  };
});

const updateStatus = asyncController(async (req) => {
  const contest = await codingContestService.updateContestStatus(req.user, req.params.contestId, req.body.status);
  return {
    statusCode: 200,
    message: `Contest status changed to ${req.body.status}.`,
    data: { contest },
  };
});

const releaseResults = asyncController(async (req) => {
  const contest = await codingContestService.releaseResults(req.user, req.params.contestId, req.body.release !== false);
  return {
    statusCode: 200,
    message: contest.resultsReleased ? 'Contest results released successfully.' : 'Contest results withheld.',
    data: { contest },
  };
});

const getResultSummary = asyncController(async (req) => {
  const result = await codingContestService.getContestResultSummary(req.user, req.params.contestId);
  return {
    statusCode: 200,
    message: 'Contest result summary retrieved successfully.',
    data: result,
  };
});

const getStudentSubmissions = asyncController(async (req) => {
  const submissions = await codingContestService.getStudentSubmissions(req.user, req.params.contestId);
  return {
    statusCode: 200,
    message: 'Student contest submissions retrieved successfully.',
    data: { items: submissions },
  };
});

const getQuestionBankQuestions = asyncController(async (req) => {
  const result = await codingQuestionBankService.listQuestions(req.user, req.query);
  return {
    statusCode: 200,
    message: 'Coding questions retrieved successfully.',
    data: result,
  };
});

const registerForContest = asyncController(async (req) => {
  const registration = await codingRegistrationService.registerStudent(req.user, req.params.contestId);
  return {
    statusCode: 201,
    message: 'Successfully registered for the contest.',
    data: { registration },
  };
});

const cancelRegistration = asyncController(async (req) => {
  const registration = await codingRegistrationService.cancelRegistration(req.user, req.params.contestId);
  return {
    statusCode: 200,
    message: 'Registration cancelled successfully.',
    data: { registration },
  };
});

const getMyRegistration = asyncController(async (req) => {
  const registration = await codingRegistrationService.getMyRegistration(req.user, req.params.contestId);
  return {
    statusCode: 200,
    message: 'Registration status retrieved.',
    data: { registration },
  };
});

const runCustomCode = asyncController(async (req) => {
  const result = await codingSubmissionService.runCustomCode(req.user, req.params.contestId, req.params.problemId, req.body);
  return {
    statusCode: 200,
    message: 'Code executed successfully.',
    data: result,
  };
});

const submitSolution = asyncController(async (req) => {
  const { submission, judgeJob } = await codingSubmissionService.submitSolution(req.user, req.params.contestId, req.params.problemId, req.body);
  if (req.user?.role === 'STUDENT') {
    return {
      statusCode: 201,
      message: 'Solution submitted successfully and queued for judging.',
      data: {
        submission: {
          id: submission.id,
          contestId: submission.contestId,
          problemId: submission.problemId,
          language: submission.language,
          verdict: submission.verdict,
          score: Number(submission.score || 0),
          passedTestCases: submission.passedTestCases,
          totalTestCases: submission.totalTestCases,
          createdAt: submission.createdAt,
        },
        status: 'QUEUED',
      },
    };
  }
  return {
    statusCode: 201,
    message: 'Solution submitted successfully and queued for judging.',
    data: { submission, judgeJob },
  };
});

const getSubmissionStatus = asyncController(async (req) => {
  const submission = await codingSubmissionService.getSubmissionStatus(req.user, req.params.contestId, req.params.submissionId)
  return {
    statusCode: 200,
    message: 'Submission status retrieved.',
    data: { submission },
  };
});

const getContestLeaderboard = asyncController(async (req) => {
  const leaderboard = await codingSubmissionService.getContestLeaderboard(req.user, req.params.contestId);
  return {
    statusCode: 200,
    message: 'Leaderboard retrieved successfully.',
    data: { leaderboard },
  };
});

module.exports = {
  create,
  list,
  getById,
  update,
  remove,
  addProblem,
  updateProblem,
  removeProblem,
  attachQuestionsFromBank,
  addTestCase,
  updateTestCase,
  removeTestCase,
  submitForReview,
  review,
  updateStatus,
  releaseResults,
  getResultSummary,
  getStudentSubmissions,
  getQuestionBankQuestions,
  registerForContest,
  cancelRegistration,
  getMyRegistration,
  runCustomCode,
  submitSolution,
  getSubmissionStatus,
  getContestLeaderboard,
};
