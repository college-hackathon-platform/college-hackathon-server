'use strict';

const { z } = require('zod');
const { asyncController } = require('../../assessment/assessment.http');
const { saveBatchQuestionsToQuestionBank, saveCandidateToQuestionBank } = require('./aiQuestionBank.service');

const batchSaveSchema = z.object({
  candidateIds: z.array(z.string().uuid()).min(1).max(200).optional(),
  targetQuestionBankId: z.string().uuid().optional(),
}).strict();
const singleSaveSchema = z.object({ targetQuestionBankId: z.string().uuid().optional() }).strict();
const candidateIdSchema = z.string().uuid();
const batchIdSchema = z.string().uuid();

const saveCandidate = asyncController(async (req) => {
  const batchId = batchIdSchema.parse(req.params.batchId);
  const candidateId = candidateIdSchema.parse(req.params.candidateId);
  const payload = singleSaveSchema.parse(req.body || {});
  const result = await saveCandidateToQuestionBank({ actor: req.user, batchId, candidateId, ...payload });
  return {
    statusCode: result.status === 'SAVED' ? 201 : 200,
    message: result.status === 'SAVED' ? 'Approved AI question saved to the Question Bank.' : 'AI question was already saved.',
    data: { result },
  };
});

const saveBatch = asyncController(async (req) => {
  const batchId = batchIdSchema.parse(req.params.batchId);
  const payload = batchSaveSchema.parse(req.body || {});
  const result = await saveBatchQuestionsToQuestionBank({ actor: req.user, batchId, ...payload });
  return { statusCode: 200, message: 'AI question bank save operation completed.', data: result };
});

module.exports = { saveBatch, saveCandidate };
