const express = require('express');
const { authenticate } = require('../../middleware/authenticate');
const authorizeRoles = require('../../middleware/authorize');
const assessmentEnrollmentController = require('../assessment/assessment.enrollment.controller');
const assessmentAttemptController = require('../assessment/assessment.attempt.controller');
const codingContestController = require('../assessment/codingContest.controller');

const router = express.Router();

router.get('/access-check', authenticate, authorizeRoles('STUDENT'), (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Student access authorized.',
  });
});

router.use(authenticate, authorizeRoles('STUDENT'));
router.get('/assessments', assessmentEnrollmentController.listStudentAssessments);
router.get('/assessments/:assessmentId', assessmentEnrollmentController.getStudentAssessment);
router.get('/assessments/:assessmentId/enrollment', assessmentEnrollmentController.getStudentEnrollment);
router.post('/assessments/:assessmentId/enrollment', assessmentEnrollmentController.createStudentEnrollment);
router.get('/assessments/:assessmentId/attempts/active', assessmentAttemptController.getActiveAttempt);
router.get('/assessments/:assessmentId/attempts', assessmentAttemptController.getAttemptHistory);
router.post('/assessments/:assessmentId/attempts', assessmentAttemptController.startAttempt);
router.get('/attempts/:attemptId', assessmentAttemptController.getAttempt);
router.put('/attempts/:attemptId/answers/:questionId', assessmentAttemptController.saveAnswer);
router.post('/attempts/:attemptId/submit', assessmentAttemptController.submitAttempt);

router.get('/coding-contests', codingContestController.list);
router.get('/coding-contests/:contestId', codingContestController.getById);
router.get('/coding-contests/:contestId/result-summary', codingContestController.getResultSummary);
router.get('/coding-contests/:contestId/submissions', codingContestController.getStudentSubmissions);

module.exports = router;
