const express = require('express');
const prisma = require('../../config/database');
const { authenticate } = require('../../middleware/authenticate');
const authorizeRoles = require('../../middleware/authorize');
const assessmentController = require('../assessment/assessment.controller');
const assessmentEnrollmentController = require('../assessment/assessment.enrollment.controller');
const questionBankController = require('../assessment/questionBank.controller');
const evaluationController = require('../assessment/assessment.evaluation.controller');
const codingQuestionBankController = require('../assessment/codingQuestionBank.controller');
const creationWorkflowController = require('../assessment/creationWorkflow.controller');
const codingContestController = require('../assessment/codingContest.controller');
const activityAnalyticsController = require('../assessment/activityAnalytics.controller');
const codingSecurityController = require('../assessment/codingSecurity.controller');
const codingRegistrationController = require('../assessment/codingRegistration.controller');
const codingSubmissionController = require('../assessment/codingSubmission.controller');
const multer = require('multer');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const router = express.Router();

router.get('/access-check', authenticate, authorizeRoles('FACULTY'), (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Faculty access authorized.',
  });
});

router.use(authenticate, authorizeRoles('FACULTY'));

router.get('/me', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Faculty profile retrieved successfully.',
    data: { user: req.user },
  });
});

router.get('/events', async (req, res, next) => {
  try {
    const assignments = await prisma.eventFacultyAssignment.findMany({
      where: { facultyId: req.user.id },
      include: { event: { select: { id: true, title: true, status: true } } },
    });
    return res.status(200).json({
      success: true,
      message: 'Faculty events retrieved successfully.',
      data: { events: assignments.map((a) => a.event) },
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/coding-questions', codingQuestionBankController.listQuestions);
router.get('/coding-questions/facets', codingQuestionBankController.getFacets);
router.get('/coding-questions/sources', codingQuestionBankController.listSources);
router.get('/coding-questions/:questionId', codingQuestionBankController.getQuestion);
router.post('/coding-questions', codingQuestionBankController.createQuestion);
router.patch('/coding-questions/:questionId', codingQuestionBankController.updateQuestion);

router.get('/item-analytics/items', activityAnalyticsController.listAnalyticsItems);
router.get('/item-analytics/assessments/:assessmentId', activityAnalyticsController.getAssessment);
router.get('/item-analytics/coding-contests/:contestId', activityAnalyticsController.getContest);

router.get('/creation-assignments', creationWorkflowController.list);
router.get('/creation-assignments/:assignmentId', creationWorkflowController.getById);
router.post('/creation-assignments/:assignmentId/action', creationWorkflowController.action);

router.post('/assessments', assessmentController.create);
router.get('/assessments', assessmentController.list);
router.get('/assessments/:assessmentId', assessmentController.getById);
router.patch('/assessments/:assessmentId', assessmentController.update);
router.delete('/assessments/:assessmentId', assessmentController.remove);
router.get('/assessments/:assessmentId/questions', assessmentController.listQuestions);
router.post('/assessments/:assessmentId/questions', assessmentController.addQuestion);
router.patch('/assessments/:assessmentId/questions/reorder', assessmentController.reorderQuestions);
router.patch('/assessments/:assessmentId/questions/:questionId', assessmentController.updateQuestion);
router.delete('/assessments/:assessmentId/questions/:questionId', assessmentController.removeQuestion);
router.get('/assessments/:assessmentId/enrollments', assessmentEnrollmentController.listFacultyAssessmentEnrollments);
router.get('/assessments/:assessmentId/enrollments/:enrollmentId', assessmentEnrollmentController.getFacultyAssessmentEnrollment);

router.post('/coding-contests', codingContestController.create);
router.get('/coding-contests', codingContestController.list);
router.get('/coding-contests/:contestId', codingContestController.getById);
router.patch('/coding-contests/:contestId', codingContestController.update);
router.delete('/coding-contests/:contestId', codingContestController.remove);
router.post('/coding-contests/:contestId/problems', codingContestController.addProblem);
router.post('/coding-contests/:contestId/problems/from-question-bank', codingContestController.attachQuestionsFromBank);
router.patch('/coding-contests/:contestId/problems/:problemId', codingContestController.updateProblem);
router.delete('/coding-contests/:contestId/problems/:problemId', codingContestController.removeProblem);
router.post('/coding-contests/:contestId/problems/:problemId/test-cases', codingContestController.addTestCase);
router.patch('/coding-contests/:contestId/problems/:problemId/test-cases/:testCaseId', codingContestController.updateTestCase);
router.delete('/coding-contests/:contestId/problems/:problemId/test-cases/:testCaseId', codingContestController.removeTestCase);
router.post('/coding-contests/:contestId/submit-review', codingContestController.submitForReview);
router.get('/coding-contests/:contestId/result-summary', codingContestController.getResultSummary);
router.get('/coding-contests/:contestId/submissions', codingSubmissionController.listSubmissions);
router.get('/coding-contests/:contestId/registrations', codingRegistrationController.listRegistrations);
router.patch('/coding-contests/:contestId/registrations/:registrationId/review', codingRegistrationController.reviewRegistration);
router.get('/coding-contests/:contestId/registrations/analytics', codingRegistrationController.getRegistrationAnalytics);
router.get('/coding-contests/:contestId/leaderboard', codingContestController.getContestLeaderboard);
router.get('/coding-contests/:contestId/security-events', codingSecurityController.getViolations);

router.post('/question-banks', questionBankController.createBank);
router.get('/question-banks', questionBankController.listBanks);
router.post('/question-banks/import-preview', upload.single('file'), questionBankController.previewDocumentImport);
router.post('/question-banks/:bankId/import-save', questionBankController.saveImportedQuestions);
router.get('/question-banks/:bankId', questionBankController.getBank);
router.patch('/question-banks/:bankId', questionBankController.updateBank);
router.get('/question-banks/:bankId/questions', questionBankController.listQuestions);
router.post('/question-banks/:bankId/questions', questionBankController.createQuestion);
router.patch('/question-banks/:bankId/questions/:questionId', questionBankController.updateQuestion);
router.delete('/question-banks/:bankId/questions/:questionId', questionBankController.removeQuestion);
router.post('/question-banks/:bankId/questions/:questionId/options', questionBankController.addOption);
router.patch('/question-banks/:bankId/questions/:questionId/options/:optionId', questionBankController.updateOption);
router.delete('/question-banks/:bankId/questions/:questionId/options/:optionId', questionBankController.removeOption);

router.get('/evaluations/assessments', evaluationController.listAssessments);
router.get('/evaluations/assessments/:assessmentId', evaluationController.getAssessment);
router.get('/evaluations/assessments/:assessmentId/attempts', evaluationController.listAttempts);
router.get('/evaluations/assessments/:assessmentId/attempts/:attemptId', evaluationController.getAttempt);
router.get('/evaluations/assessments/:assessmentId/attempts/:attemptId/answers/:answerId', evaluationController.getAnswer);
router.put('/evaluations/assessments/:assessmentId/attempts/:attemptId/answers/:answerId', evaluationController.saveEvaluation);

module.exports = router;
