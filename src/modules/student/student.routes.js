const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticate } = require('../../middleware/authenticate');
const authorizeRoles = require('../../middleware/authorize');
const assessmentEnrollmentController = require('../assessment/assessment.enrollment.controller');
const assessmentAttemptController = require('../assessment/assessment.attempt.controller');
const codingContestController = require('../assessment/codingContest.controller');
const codingRegistrationController = require('../assessment/codingRegistration.controller');
const codingSubmissionController = require('../assessment/codingSubmission.controller');
const studentProfileController = require('./studentProfile.controller');
const practiceArenaController = require('./practiceArena.controller');
const codingSecurityController = require('../assessment/codingSecurity.controller');
const studentActivitiesController = require('../assessment/studentActivities.controller');
const assessmentQuestionsPublicController = require('../assessment/assessmentQuestions.public.controller');

const router = express.Router();
const codingRunLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 5,
  keyGenerator: (req) => String(req.user.id),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({
    success: false,
    message: 'Too many code runs. Please wait before trying again.',
    errors: { code: 'RUN_RATE_LIMITED' },
  }),
});

router.get('/access-check', authenticate, authorizeRoles('STUDENT'), (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Student access authorized.',
  });
});

router.use(authenticate, authorizeRoles('STUDENT'));
router.get('/practice/overview', practiceArenaController.getOverview);
router.get('/practice/history', practiceArenaController.listHistory);
router.get('/practice/questions', practiceArenaController.listQuestions);
router.get('/practice/questions/:questionId', practiceArenaController.getQuestion);
router.post('/practice/questions/:questionId/view', practiceArenaController.recordQuestionView);
router.get('/activities', studentActivitiesController.list);
router.get('/profile', studentProfileController.get);
router.patch('/profile', studentProfileController.update);
router.get('/assessments', assessmentEnrollmentController.listStudentAssessments);
router.get('/assessments/:assessmentId', assessmentEnrollmentController.getStudentAssessment);
router.get('/assessments/:assessmentId/enrollment', assessmentEnrollmentController.getStudentEnrollment);
router.get('/assessments/:assessmentId/problems', assessmentQuestionsPublicController.get);
router.post('/assessments/:assessmentId/enrollment', assessmentEnrollmentController.createStudentEnrollment);
router.get('/assessments/:assessmentId/attempts/active', assessmentAttemptController.getActiveAttempt);
router.get('/assessments/:assessmentId/attempts', assessmentAttemptController.getAttemptHistory);
router.post('/assessments/:assessmentId/attempts', assessmentAttemptController.startAttempt);
router.get('/attempts/:attemptId', assessmentAttemptController.getAttempt);
router.put('/attempts/:attemptId/answers/:questionId', assessmentAttemptController.saveAnswer);
router.post('/attempts/:attemptId/submit', assessmentAttemptController.submitAttempt);

router.get('/coding-contests', codingContestController.list);
router.get('/coding-contests/:contestId', codingContestController.getById);
router.get('/coding-contests/:contestId/arena', codingSecurityController.getArena);
router.post('/coding-contests/:contestId/instructions/accept', codingSecurityController.acceptInstructions);
router.post('/coding-contests/:contestId/start', codingSecurityController.startAttempt);
router.get('/coding-contests/:contestId/problems/:problemId/arena', codingSecurityController.getProblem);
router.post('/coding-contests/:contestId/security-events', codingSecurityController.recordEvent);
router.get('/coding-contests/:contestId/result-summary', codingContestController.getResultSummary);
router.get('/coding-contests/:contestId/submissions', codingContestController.getStudentSubmissions);
router.post('/coding-contests/:contestId/register', codingContestController.registerForContest);
router.delete('/coding-contests/:contestId/register', codingContestController.cancelRegistration);
router.get('/coding-contests/:contestId/my-registration', codingContestController.getMyRegistration);
router.get('/coding-contests/:contestId/leaderboard', codingContestController.getContestLeaderboard);

router.post('/coding-contests/:contestId/problems/:problemId/run', codingRunLimiter, codingContestController.runCustomCode);
router.post('/coding-contests/:contestId/problems/:problemId/submit', codingContestController.submitSolution);
router.get('/coding-contests/:contestId/submissions/:submissionId', codingContestController.getSubmissionStatus);

module.exports = router;
