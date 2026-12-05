const express = require('express');
const { authenticate } = require('../../middleware/authenticate');
const evaluationController = require('../assessment/assessment.evaluation.controller');
const assessmentEvaluatorInvitationController = require('../assessment/assessmentEvaluatorInvitation.controller');

const router = express.Router();

router.use(authenticate);

// Invitation acceptance — authenticated user must match invitation email
router.post('/invitations/:token/accept', assessmentEvaluatorInvitationController.acceptInvitation);

// Evaluation workspace — access enforced inside assertEvaluationAccess per assessment
router.get('/evaluations/assessments', evaluationController.listAssessments);
router.get('/evaluations/assessments/:assessmentId', evaluationController.getAssessment);
router.get('/evaluations/assessments/:assessmentId/attempts', evaluationController.listAttempts);
router.get('/evaluations/assessments/:assessmentId/attempts/:attemptId', evaluationController.getAttempt);
router.get('/evaluations/assessments/:assessmentId/attempts/:attemptId/answers/:answerId', evaluationController.getAnswer);
router.put('/evaluations/assessments/:assessmentId/attempts/:attemptId/answers/:answerId', evaluationController.saveEvaluation);

module.exports = router;
