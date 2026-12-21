'use strict';

const { asyncController } = require('../../assessment/assessment.http');
const { getGenerationBatch, getGenerationCandidate, generateQuestions, listGenerationBatches } = require('./aiGeneration.service');
const {
  editCandidate,
  approveCandidate,
  rejectCandidate,
  bulkReviewCandidates,
  regenerateCandidate,
  getCandidateHistory,
  restoreCandidateRevision,
} = require('./aiReview.service');
const { generationRequestSchema, listGenerationsSchema } = require('../validators/aiGeneration.validation');
const { httpError } = require('../../assessment/assessment.access');
const { sanitizeProviderError } = require('../errors/aiProvider.errors');

function safeGenerationError(error) {
  if (error?.name === 'ZodError') {
    const sanitized = new Error(error.issues?.[0]?.message || 'Invalid generation request.');
    sanitized.name = 'ZodError';
    sanitized.issues = error.issues?.map((issue) => ({ path: issue.path, message: issue.message }));
    throw sanitized;
  }
  if (error?.statusCode && error.statusCode < 500) {
    if (error.code && (!error.errors || !error.errors.code)) {
      error.errors = { ...(error.errors || {}), code: error.code };
    }
    throw error;
  }
  if (error?.code === 'AI_DAILY_QUOTA_EXCEEDED' || error?.code === 'AI_MONTHLY_QUOTA_EXCEEDED') {
    throw httpError(429, error.message, { code: error.code });
  }
  if (error?.code === 'AI_QUOTA_CONCURRENT_REQUEST') throw httpError(409, error.message, { code: error.code });
  const safe = sanitizeProviderError(error).toSafeJSON();
  const normalized = httpError(503, safe.message, { code: safe.code, retryable: safe.retryable });
  normalized.origin = 'gemini';
  normalized.operation = 'assessment_question_generation';
  normalized.requestId = error?.requestId || null;
  throw normalized;
}

const generate = asyncController(async (req) => {
  const payload = generationRequestSchema.parse(req.body);
  let result;
  try {
    result = await generateQuestions({ actor: req.user, payload });
  } catch (error) {
    safeGenerationError(error);
  }
  return {
    statusCode: 201,
    message: 'AI generation batch processed.',
    data: { batch: result },
  };
});

const list = asyncController(async (req) => {
  const filters = listGenerationsSchema.parse(req.query);
  const result = await listGenerationBatches({ actor: req.user, filters });
  return { statusCode: 200, message: 'AI generation batches retrieved.', data: result };
});

const getBatch = asyncController(async (req) => {
  const batch = await getGenerationBatch({ actor: req.user, batchId: req.params.batchId });
  return {
    statusCode: 200,
    message: 'AI generation batch retrieved.',
    data: { batch },
  };
});

const getCandidate = asyncController(async (req) => {
  const candidate = await getGenerationCandidate({ actor: req.user, batchId: req.params.batchId, candidateId: req.params.candidateId });
  return {
    statusCode: 200,
    message: 'AI generated candidate retrieved.',
    data: { candidate },
  };
});

const updateCandidate = asyncController(async (req) => {
  let candidate;
  try {
    candidate = await editCandidate({
      actor: req.user,
      batchId: req.params.batchId,
      candidateId: req.params.candidateId,
      payload: req.body,
    });
  } catch (error) {
    safeGenerationError(error);
  }
  return {
    statusCode: 200,
    message: 'AI generated candidate updated.',
    data: { candidate },
  };
});

const regenerate = asyncController(async (req) => {
  let candidate;
  try {
    candidate = await regenerateCandidate({
      actor: req.user,
      batchId: req.params.batchId,
      candidateId: req.params.candidateId,
      payload: req.body,
    });
  } catch (error) {
    safeGenerationError(error);
  }
  return {
    statusCode: 200,
    message: 'AI generated candidate regenerated.',
    data: { candidate },
  };
});

const approve = asyncController(async (req) => {
  let candidate;
  try {
    candidate = await approveCandidate({
      actor: req.user,
      batchId: req.params.batchId,
      candidateId: req.params.candidateId,
    });
  } catch (error) {
    safeGenerationError(error);
  }
  return {
    statusCode: 200,
    message: 'AI generated candidate approved.',
    data: { candidate },
  };
});

const reject = asyncController(async (req) => {
  let candidate;
  try {
    candidate = await rejectCandidate({
      actor: req.user,
      batchId: req.params.batchId,
      candidateId: req.params.candidateId,
      payload: req.body,
    });
  } catch (error) {
    safeGenerationError(error);
  }
  return {
    statusCode: 200,
    message: 'AI generated candidate rejected.',
    data: { candidate },
  };
});

const bulkReview = asyncController(async (req) => {
  let result;
  try {
    result = await bulkReviewCandidates({
      actor: req.user,
      batchId: req.params.batchId,
      payload: req.body,
    });
  } catch (error) {
    safeGenerationError(error);
  }
  return {
    statusCode: 200,
    message: 'Bulk review completed.',
    data: result,
  };
});

const getHistory = asyncController(async (req) => {
  let history;
  try {
    history = await getCandidateHistory({
      actor: req.user,
      batchId: req.params.batchId,
      candidateId: req.params.candidateId,
    });
  } catch (error) {
    safeGenerationError(error);
  }
  return {
    statusCode: 200,
    message: 'Candidate revision and review history retrieved.',
    data: history,
  };
});

const restoreRevision = asyncController(async (req) => {
  let candidate;
  try {
    candidate = await restoreCandidateRevision({
      actor: req.user,
      batchId: req.params.batchId,
      candidateId: req.params.candidateId,
      revisionNumber: req.params.revision,
      payload: req.body,
    });
  } catch (error) {
    safeGenerationError(error);
  }
  return {
    statusCode: 200,
    message: 'Candidate revision restored.',
    data: { candidate },
  };
});

module.exports = {
  generate,
  getBatch,
  getCandidate,
  list,
  updateCandidate,
  regenerate,
  approve,
  reject,
  bulkReview,
  getHistory,
  restoreRevision,
};
