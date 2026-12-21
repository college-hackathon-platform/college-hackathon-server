'use strict';

const express = require('express');
const { authenticate } = require('../../middleware/authenticate');
const authorizeRoles = require('../../middleware/authorize');
const aiController = require('./ai.controller');
const aiGenerationController = require('./services/aiGeneration.controller');
const aiQuestionBankController = require('./services/aiQuestionBank.controller');
const codingAiController = require('../assessment/codingAi.controller');

const router = express.Router();
router.use(authenticate, authorizeRoles('ADMIN', 'FACULTY'));
router.get('/status', authorizeRoles('ADMIN'), aiController.getStatus);
router.post('/diagnostics/gemini-smoke-test', authorizeRoles('ADMIN'), aiController.smokeTest);
router.post('/assessment/generations', aiGenerationController.generate);
router.get('/assessment/generations', aiGenerationController.list);
router.get('/assessment/generations/:batchId', aiGenerationController.getBatch);
router.post('/assessment/generations/:batchId/bulk-review', aiGenerationController.bulkReview);
router.post('/assessment/generations/:batchId/save-to-question-bank', aiQuestionBankController.saveBatch);
router.post('/assessment/generations/:batchId/candidates/:candidateId/save-to-question-bank', aiQuestionBankController.saveCandidate);
router.get('/assessment/generations/:batchId/candidates/:candidateId', aiGenerationController.getCandidate);
router.patch('/assessment/generations/:batchId/candidates/:candidateId', aiGenerationController.updateCandidate);
router.post('/assessment/generations/:batchId/candidates/:candidateId/regenerate', aiGenerationController.regenerate);
router.post('/assessment/generations/:batchId/candidates/:candidateId/approve', aiGenerationController.approve);
router.post('/assessment/generations/:batchId/candidates/:candidateId/reject', aiGenerationController.reject);
router.get('/assessment/generations/:batchId/candidates/:candidateId/history', aiGenerationController.getHistory);
router.post('/assessment/generations/:batchId/candidates/:candidateId/revisions/:revision/restore', aiGenerationController.restoreRevision);
router.post('/coding/generations', codingAiController.generate);
router.get('/coding/generations/:batchId', codingAiController.getBatch);
router.post('/coding/generations/:batchId/candidates/:candidateId/review', codingAiController.review);
router.post('/coding/generations/:batchId/candidates/:candidateId/save-to-question-bank', codingAiController.save);

module.exports = router;
