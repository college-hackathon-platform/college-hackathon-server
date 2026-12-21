const express = require('express');
const { authenticate } = require('../../middleware/authenticate');
const authorizeRoles = require('../../middleware/authorize');
const adminController = require('./admin.controller');
const adminEventController = require('./adminEvent.controller');
const adminTeamRegistrationService = require('./adminTeamRegistration.service');
const registrationController = require('../registration/registration.controller');
const facultyController = require('./facultyManagement.controller');
const evaluatorController = require('./evaluatorManagement.controller');
const platformSettingsController = require('./platformSettings.controller');
const analyticsController = require('./analytics/analytics.controller');
<<<<<<< HEAD
=======
const assessmentAnalyticsController = require('./assessmentAnalytics.controller');
const activityAnalyticsController = require('../assessment/activityAnalytics.controller');
const assessmentController = require('../assessment/assessment.controller');
const assessmentEnrollmentController = require('../assessment/assessment.enrollment.controller');
const questionBankController = require('../assessment/questionBank.controller');
const evaluationController = require('../assessment/assessment.evaluation.controller');
const assessmentEvaluatorInvitationController = require('../assessment/assessmentEvaluatorInvitation.controller');
const creationWorkflowController = require('../assessment/creationWorkflow.controller');
const codingContestController = require('../assessment/codingContest.controller');
const codingQuestionBankController = require('../assessment/codingQuestionBank.controller');
const codingRegistrationController = require('../assessment/codingRegistration.controller');
const codingSubmissionController = require('../assessment/codingSubmission.controller');
const codingSecurityController = require('../assessment/codingSecurity.controller');
const multer = require('multer');
>>>>>>> fa6bae2135b0e4b033fe24bdbd1c470a1e8ccc55
const rateLimit = require('express-rate-limit');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const router = express.Router();

const evaluatorEmailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many evaluator email actions. Please try again later.' },
});

router.get('/access-check', authenticate, authorizeRoles('ADMIN'), (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Admin access authorized.',
  });
});

router.use(authenticate, authorizeRoles('ADMIN'));

router.post('/assessments', assessmentController.create);
router.get('/assessments', assessmentController.list);
router.get('/assessments/:assessmentId', assessmentController.getById);
router.patch('/assessments/:assessmentId', assessmentController.update);
router.delete('/assessments/:assessmentId', assessmentController.remove);
router.patch('/assessments/:assessmentId/status', assessmentEnrollmentController.transitionLifecycle);
router.get('/assessments/:assessmentId/enrollments', assessmentEnrollmentController.listAdminEnrollments);
router.post('/assessments/:assessmentId/enrollments', assessmentEnrollmentController.createAdminEnrollment);
router.get('/assessments/:assessmentId/enrollments/:enrollmentId', assessmentEnrollmentController.getAdminEnrollment);
router.patch('/assessments/:assessmentId/enrollments/:enrollmentId', assessmentEnrollmentController.revokeAdminEnrollment);
router.get('/assessments/:assessmentId/questions', assessmentController.listQuestions);
router.post('/assessments/:assessmentId/questions', assessmentController.addQuestion);
router.patch('/assessments/:assessmentId/questions/reorder', assessmentController.reorderQuestions);
router.patch('/assessments/:assessmentId/questions/:questionId', assessmentController.updateQuestion);
router.delete('/assessments/:assessmentId/questions/:questionId', assessmentController.removeQuestion);

router.get('/evaluations/assessments', evaluationController.listAssessments);
router.get('/evaluations/assessments/:assessmentId', evaluationController.getAssessment);
router.get('/evaluations/assessments/:assessmentId/attempts', evaluationController.listAttempts);
router.get('/evaluations/assessments/:assessmentId/attempts/:attemptId', evaluationController.getAttempt);
router.get('/evaluations/assessments/:assessmentId/attempts/:attemptId/answers/:answerId', evaluationController.getAnswer);
router.put('/evaluations/assessments/:assessmentId/attempts/:attemptId/answers/:answerId', evaluationController.saveEvaluation);

router.get('/assessments/:assessmentId/evaluator-invitations', assessmentEvaluatorInvitationController.listInvitations);
router.post('/assessments/:assessmentId/evaluator-invitations', evaluatorEmailLimiter, assessmentEvaluatorInvitationController.invite);
router.get('/assessments/:assessmentId/evaluator-invitations/progress', assessmentEvaluatorInvitationController.getProgress);
router.patch('/assessment-evaluator-invitations/:invitationId/revoke', assessmentEvaluatorInvitationController.revoke);
router.post('/assessment-evaluator-invitations/:invitationId/resend', evaluatorEmailLimiter, assessmentEvaluatorInvitationController.resend);
router.post('/assessment-evaluator-invitations/:invitationId/regenerate', evaluatorEmailLimiter, assessmentEvaluatorInvitationController.regenerate);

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

router.get('/creation-assignments', creationWorkflowController.list);
router.post('/creation-assignments', creationWorkflowController.create);
router.get('/creation-assignments/:assignmentId', creationWorkflowController.getById);
router.post('/creation-assignments/:assignmentId/action', creationWorkflowController.action);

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
router.post('/coding-contests/:contestId/review', codingContestController.review);
router.patch('/coding-contests/:contestId/status', codingContestController.updateStatus);
router.patch('/coding-contests/:contestId/release-results', codingContestController.releaseResults);
router.get('/coding-contests/:contestId/result-summary', codingContestController.getResultSummary);
router.get('/coding-contests/:contestId/submissions', codingSubmissionController.listSubmissions);
router.patch('/coding-contests/:contestId/submissions/:submissionId/rejudge', codingSubmissionController.rejudgeSubmission);
router.get('/coding-contests/:contestId/registrations', codingRegistrationController.listRegistrations);
router.patch('/coding-contests/:contestId/registrations/:registrationId/review', codingRegistrationController.reviewRegistration);
router.get('/coding-contests/:contestId/registrations/analytics', codingRegistrationController.getRegistrationAnalytics);
router.get('/coding-contests/:contestId/leaderboard', codingContestController.getContestLeaderboard);
router.get('/coding-contests/:contestId/security-events', codingSecurityController.getViolations);

router.get('/coding-questions/statistics', codingQuestionBankController.getQuestionBankStats);
router.get('/coding-questions', codingQuestionBankController.listQuestions);
router.get('/coding-questions/import-history', codingQuestionBankController.getImportHistory);
router.get('/coding-questions/facets', codingQuestionBankController.getFacets);
router.get('/coding-questions/sources', codingQuestionBankController.listSources);
router.get('/coding-questions/:questionId/stats', codingQuestionBankController.getQuestionStats);
router.get('/coding-questions/:questionId', codingQuestionBankController.getQuestion);
router.post('/coding-questions', codingQuestionBankController.createQuestion);
router.patch('/coding-questions/:questionId', codingQuestionBankController.updateQuestion);
router.post('/coding-questions/:questionId/review', codingQuestionBankController.reviewQuestion);
router.post('/coding-questions/:questionId/rights-review', codingQuestionBankController.reviewQuestionRights);
router.post('/coding-questions/:questionId/validate', codingQuestionBankController.validateQuestion);
router.post('/coding-questions/:questionId/publish', codingQuestionBankController.publishQuestion);
router.post('/coding-questions/:questionId/archive', codingQuestionBankController.archiveQuestion);
router.post('/coding-questions/:questionId/restore', codingQuestionBankController.restoreQuestion);
router.post('/coding-questions/import', codingQuestionBankController.importQuestions);
router.post('/coding-questions/sources', codingQuestionBankController.createSource);

router.get('/users/statistics', adminController.getStatistics);
router.get('/users', adminController.listUsers);
router.post('/users/faculty', adminController.createFaculty);
router.get('/users/:userId', adminController.getUserById);
router.patch('/users/:userId/role', adminController.updateUserRole);
router.patch('/users/:userId/status', adminController.updateUserStatus);
router.patch('/users/:userId', adminController.updateUser);
router.get('/settings', platformSettingsController.getSettings);
router.patch('/settings', platformSettingsController.updateSettings);
router.get('/analytics/metadata', analyticsController.getMetadata);
router.get('/analytics/overview', analyticsController.getOverview);
<<<<<<< HEAD
=======
router.get('/assessment-analytics/overview', assessmentAnalyticsController.getOverview);
router.get('/item-analytics/items', activityAnalyticsController.listAnalyticsItems);
router.get('/item-analytics/assessments/:assessmentId', activityAnalyticsController.getAssessment);
router.get('/item-analytics/coding-contests/:contestId', activityAnalyticsController.getContest);
>>>>>>> fa6bae2135b0e4b033fe24bdbd1c470a1e8ccc55
router.get('/analytics/users', analyticsController.getUsers);
router.get('/analytics/events', analyticsController.getEvents);
router.get('/analytics/teams-registrations', analyticsController.getTeamsRegistrations);
router.get('/analytics/reports/preview', analyticsController.getReportPreview);
router.get('/analytics/reports/export', analyticsController.exportReport);
router.get('/events/statistics', adminEventController.getStatistics);
router.get('/events', adminEventController.listEvents);
router.post('/events', adminEventController.createEvent);
router.get('/events/:eventId', adminEventController.getEventById);
router.patch('/events/:eventId/status', adminEventController.updateEventStatus);
router.patch('/events/:eventId', adminEventController.updateEvent);
router.get('/faculty', facultyController.list);
router.get('/faculty/:facultyId/assignments', facultyController.get);
router.get('/faculty/:facultyId', facultyController.get);
router.post('/events/:eventId/faculty', facultyController.assign);
router.delete('/events/:eventId/faculty/:facultyId', facultyController.remove);
router.get('/events/:eventId/evaluators', evaluatorController.list);
router.post('/events/:eventId/evaluators', evaluatorEmailLimiter, evaluatorController.invite);
router.patch('/evaluators/:invitationId/revoke', evaluatorController.revoke);
router.post('/evaluators/:invitationId/regenerate', evaluatorEmailLimiter, evaluatorController.regenerate);
router.post('/evaluators/:invitationId/resend', evaluatorEmailLimiter, evaluatorController.resend);
router.post('/mail/verify', evaluatorEmailLimiter, evaluatorController.verifyMail);
router.get('/teams/statistics', async (req, res, next) => {
  try {
    const statistics = await adminTeamRegistrationService.teamStatistics();
    return res.status(200).json({ success: true, message: 'Team statistics retrieved successfully.', data: { statistics } });
  } catch (error) {
    return next(error);
  }
});
router.get('/teams', async (req, res, next) => {
  try {
    const page = Math.max(Number(req.query.page || 1), 1);
    const limit = Math.min(Math.max(Number(req.query.limit || 20), 1), 100);
    const sortBy = ['name', 'createdAt', 'status'].includes(req.query.sortBy) ? req.query.sortBy : 'createdAt';
    const sortOrder = req.query.sortOrder === 'asc' ? 'asc' : 'desc';
    const result = await adminTeamRegistrationService.listTeams({
      page,
      limit,
      search: String(req.query.search || '').trim().slice(0, 100),
      eventId: req.query.eventId || undefined,
      status: req.query.status || undefined,
      sortBy,
      sortOrder,
    });
    return res.status(200).json({ success: true, message: 'Teams retrieved successfully.', data: result });
  } catch (error) {
    return next(error);
  }
});
router.get('/teams/:teamId', async (req, res, next) => {
  try {
    const team = await adminTeamRegistrationService.getTeam(req.params.teamId);
    if (!team) return res.status(404).json({ success: false, message: 'Team not found.' });
    return res.status(200).json({ success: true, message: 'Team retrieved successfully.', data: { team } });
  } catch (error) {
    return next(error);
  }
});
router.get('/registrations/statistics', registrationController.statistics);
router.get('/registrations', registrationController.listAdmin);
router.get('/registrations/:registrationId', registrationController.getAdmin);
router.patch('/registrations/:registrationId/status', registrationController.updateStatus);

module.exports = router;
