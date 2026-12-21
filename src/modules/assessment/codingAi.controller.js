const { asyncController } = require('./assessment.http');
const service = require('./codingAi.service');
const generation = require('./codingAiGeneration.service');

const generate = asyncController(async (req) => {
  const data = await generation.generateCodingQuestions(req.user, req.body);
  return { statusCode: data.replay ? 200 : 201, message: 'Coding question AI generation processed.', data };
});

const getBatch = asyncController(async (req) => {
  const data = await service.getCodingBatch(req.user, req.params.batchId);
  return { statusCode: 200, message: 'Coding generation batch retrieved.', data };
});
const review = asyncController(async (req) => {
  const data = await service.reviewCodingCandidate(req.user, req.params.batchId, req.params.candidateId, req.body?.action, req.body?.reviewNote);
  return { statusCode: 200, message: 'Coding candidate review saved.', data };
});
const save = asyncController(async (req) => {
  const data = await service.saveApprovedCodingCandidate(req.user, req.params.batchId, req.params.candidateId);
  return { statusCode: data.status === 'SAVED' ? 201 : 200, message: data.status === 'SAVED' ? 'Approved coding question saved to the Coding Question Bank.' : 'Coding candidate was already saved.', data };
});
module.exports = { generate, getBatch, review, save };
