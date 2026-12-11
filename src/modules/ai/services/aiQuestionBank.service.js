'use strict';

const prismaDefault = require('../../../config/database');
const { validatePersistedCandidate } = require('./aiReview.service');
const { createQuestionBankQuestionSchema, defaultShortAnswerMatchMode } = require('../../assessment/question.validation');

const SUPPORTED_TYPES = new Set(['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE', 'SHORT_ANSWER', 'DESCRIPTIVE']);
const MATCH_MODES = new Set(['EXACT', 'CASE_INSENSITIVE', 'NORMALIZED']);

function appError(statusCode, code, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  error.errors = { code };
  return error;
}

function bankScope(actor, bankId) {
  return actor.role === 'ADMIN' ? { id: bankId } : { id: bankId, ownerId: actor.id };
}

function eligibilityError(candidate, requirements) {
  if (candidate.savedAssessmentQuestionId) return null;
  if (candidate.reviewStatus !== 'APPROVED' || candidate.validationStatus !== 'VALID') {
    return appError(409, 'AI_QUESTION_NOT_APPROVED', 'Only approved, valid AI questions can be saved to the Question Bank.');
  }
  const validation = validatePersistedCandidate(candidate, requirements || {});
  if (!validation.valid) return appError(422, 'AI_QUESTION_INVALID', 'This question no longer passes current AI and Question Bank validation.');
  return null;
}

function appendRubricSection(rubric, heading, value) {
  if (value === undefined || value === null || value === '') return rubric || null;
  const text = Array.isArray(value) ? value.join('\n') : String(value);
  if (!text.trim()) return rubric || null;
  return [rubric, `${heading}:\n${text.trim()}`].filter(Boolean).join('\n\n');
}

function mapAiQuestionToBankPayload(candidate) {
  const content = candidate.content && typeof candidate.content === 'object' ? candidate.content : {};
  const metadata = candidate.metadata && typeof candidate.metadata === 'object' ? candidate.metadata : {};
  const answerData = candidate.answerData && typeof candidate.answerData === 'object' ? candidate.answerData : {};
  const questionType = candidate.questionType;
  if (!SUPPORTED_TYPES.has(questionType)) throw appError(422, 'AI_QUESTION_INVALID', 'This AI question type is not supported by the assessment Question Bank.');

  const prompt = String(content.prompt || content.statement || '').trim();
  const rawOptions = Array.isArray(content.options) ? content.options : [];
  const options = rawOptions.map((option) => ({
    text: String(option.text || '').trim(),
    isCorrect: Boolean(option.isCorrect),
  }));
  let gradingMode = content.gradingMode || (['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE'].includes(questionType) ? 'AUTOMATIC' : 'MANUAL');
  let shortAnswerMatchMode = MATCH_MODES.has(content.shortAnswerMatchMode) ? content.shortAnswerMatchMode : null;
  let bankOptions = options;
  let rubric = questionType === 'DESCRIPTIVE' ? (answerData.rubric || content.rubric || null) : (content.rubric || null);

  // The destination has no separate private reference-answer/evaluation-criteria columns.
  // Its rubric is the established reviewer/grader guidance field, so preserve those values
  // there with explicit headings rather than dropping them or exposing them as question text.
  if (['SHORT_ANSWER', 'DESCRIPTIVE'].includes(questionType)) {
    rubric = appendRubricSection(rubric, 'Reference answer', answerData.referenceAnswer || answerData.expectedAnswer || answerData.answer);
    rubric = appendRubricSection(rubric, 'Evaluation criteria', answerData.evaluationCriteria || answerData.criteria);
  }

  if (questionType === 'SHORT_ANSWER' && gradingMode === 'AUTOMATIC') {
    if (!shortAnswerMatchMode) shortAnswerMatchMode = 'EXACT';
    if (bankOptions.length === 0) {
      const acceptedAnswers = Array.isArray(answerData.acceptedAnswers) ? answerData.acceptedAnswers : [];
      const referenceAnswer = answerData.referenceAnswer || answerData.expectedAnswer;
      bankOptions = [...new Set([...acceptedAnswers, ...(referenceAnswer ? [referenceAnswer] : [])])]
        .map((text) => String(text).trim()).filter(Boolean)
        .map((text) => ({ text, isCorrect: true }));
    }
  } else {
    shortAnswerMatchMode = null;
    if (questionType === 'SHORT_ANSWER') gradingMode = 'MANUAL';
  }

  const payload = {
    questionType,
    prompt,
    defaultMarks: Number(candidate.marks),
    negativeMarks: 0,
    gradingMode,
    shortAnswerMatchMode: defaultShortAnswerMatchMode({ questionType, gradingMode, shortAnswerMatchMode }),
    rubric,
    explanation: candidate.explanation || null,
    difficulty: candidate.difficulty || null,
    subject: metadata.subject || content.subject || null,
    topic: metadata.topic || content.topic || null,
    subtopics: Array.isArray(metadata.subtopics) ? metadata.subtopics : (Array.isArray(content.subtopics) ? content.subtopics : []),
    language: metadata.language || content.language || null,
    tags: Array.isArray(candidate.tags) ? candidate.tags : (Array.isArray(metadata.tags) ? metadata.tags : []),
    options: bankOptions,
  };
  const validatedPayload = createQuestionBankQuestionSchema.safeParse(payload);
  if (!validatedPayload.success) {
    const errors = Object.fromEntries(validatedPayload.error.issues.map((issue) => [issue.path.join('.') || 'question', issue.message]));
    const error = appError(422, 'AI_QUESTION_INVALID', validatedPayload.error.issues[0]?.message || 'Question Bank validation failed.');
    error.errors = errors;
    throw error;
  }
  return validatedPayload.data;
}

async function ensureTags(tx, tagNames) {
  const names = [...new Set(tagNames.map((tag) => String(tag).trim()).filter(Boolean))];
  const tags = [];
  for (const name of names) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
    if (!slug) continue;
    tags.push(await tx.questionBankTag.upsert({
      where: { slug },
      create: { name: name.slice(0, 80), slug },
      update: {},
      select: { id: true },
    }));
  }
  return tags;
}

function actorCanUseBatchWhere(actor, batchId) {
  return { id: batchId, targetModule: 'ASSESSMENT', ...(actor.role === 'ADMIN' ? {} : { createdById: actor.id }) };
}

async function saveCandidateToQuestionBank({ actor, batchId, candidateId, targetQuestionBankId, prisma = prismaDefault } = {}) {
  if (!actor?.id || !['ADMIN', 'FACULTY'].includes(actor.role)) throw appError(403, 'AI_FORBIDDEN', 'You do not have permission to save AI questions.');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "AIGeneratedQuestion" WHERE "id" = ${candidateId}::uuid FOR UPDATE`;
    const batch = await tx.aIGenerationBatch.findFirst({
      where: actorCanUseBatchWhere(actor, batchId),
      select: { id: true, targetQuestionBankId: true, requirements: true },
    });
    if (!batch) throw appError(404, 'AI_BATCH_NOT_FOUND', 'Generation batch not found.');
    const candidate = await tx.aIGeneratedQuestion.findFirst({
      where: { id: candidateId, batchId, targetModule: 'ASSESSMENT' },
      include: {
        savedAssessmentQuestion: { select: { id: true, questionBankId: true } },
      },
    });
    if (!candidate) throw appError(404, 'AI_CANDIDATE_NOT_FOUND', 'Generated question not found.');
    if (candidate.savedAssessmentQuestionId) {
      return { status: 'ALREADY_SAVED', candidateId, questionBankQuestionId: candidate.savedAssessmentQuestionId };
    }
    const eligibility = eligibilityError(candidate, batch.requirements);
    if (eligibility) throw eligibility;

    const bankId = targetQuestionBankId || batch.targetQuestionBankId;
    if (!bankId) throw appError(422, 'AI_TARGET_NOT_FOUND', 'Choose an accessible Question Bank before saving approved questions.');
    const bank = await tx.questionBank.findFirst({ where: bankScope(actor, bankId), select: { id: true } });
    if (!bank) throw appError(404, 'AI_TARGET_NOT_FOUND', 'Question bank not found or not editable.');

    const payload = mapAiQuestionToBankPayload(candidate);
    const tags = await ensureTags(tx, payload.tags);
    const savedQuestion = await tx.questionBankQuestion.create({
      data: {
        questionBankId: bank.id,
        questionType: payload.questionType,
        prompt: payload.prompt,
        defaultMarks: payload.defaultMarks,
        negativeMarks: payload.negativeMarks,
        gradingMode: payload.gradingMode,
        shortAnswerMatchMode: payload.shortAnswerMatchMode,
        rubric: payload.rubric,
        explanation: payload.explanation,
        difficulty: payload.difficulty,
        subject: payload.subject,
        topic: payload.topic,
        subtopics: payload.subtopics,
        language: payload.language,
        tags: { create: tags.map((tag) => ({ tagId: tag.id })) },
        options: { create: payload.options.map((option, index) => ({ position: index + 1, text: option.text, isCorrect: option.isCorrect })) },
      },
      select: { id: true, questionBankId: true },
    });

    const linked = await tx.aIGeneratedQuestion.updateMany({
      where: {
        id: candidateId,
        reviewStatus: 'APPROVED',
        validationStatus: 'VALID',
        currentRevision: candidate.currentRevision,
        reviewedById: candidate.reviewedById,
        reviewedAt: candidate.reviewedAt,
        savedAssessmentQuestionId: null,
      },
      data: { savedAssessmentQuestionId: savedQuestion.id, savedAt: new Date() },
    });
    if (linked.count !== 1) throw appError(409, 'AI_QUESTION_SAVE_CONFLICT', 'This question changed while it was being saved. Retry to retrieve its saved record.');

      const [savedCount, approvedCount] = await Promise.all([
      tx.aIGeneratedQuestion.count({ where: { batchId, savedAssessmentQuestionId: { not: null } } }),
      tx.aIGeneratedQuestion.count({ where: { batchId, reviewStatus: 'APPROVED' } }),
    ]);
    await tx.aIGenerationBatch.update({ where: { id: batchId }, data: { savedCount, approvedCount } });
    const revision = await tx.aIGeneratedQuestionRevision.findFirst({
      where: { questionId: candidateId, revision: candidate.currentRevision },
      select: { id: true },
    });
    await tx.aIQuestionReviewEvent.create({
      data: {
        questionId: candidateId,
        actorId: actor.id,
        action: 'SAVED',
        revisionId: revision?.id || null,
        details: { source: 'AI_GENERATED', targetQuestionBankId: bank.id, questionBankQuestionId: savedQuestion.id, sourceRevision: candidate.currentRevision, reviewedById: candidate.reviewedById, reviewedAt: candidate.reviewedAt },
      },
    });
    return { status: 'SAVED', candidateId, questionBankQuestionId: savedQuestion.id, questionBankId: bank.id };
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

async function saveBatchQuestionsToQuestionBank({ actor, batchId, candidateIds, targetQuestionBankId, prisma = prismaDefault } = {}) {
  if (!actor?.id || !['ADMIN', 'FACULTY'].includes(actor.role)) throw appError(403, 'AI_FORBIDDEN', 'You do not have permission to save AI questions.');
  const batch = await prisma.aIGenerationBatch.findFirst({
    where: actorCanUseBatchWhere(actor, batchId),
    select: { id: true, targetQuestionBankId: true },
  });
  if (!batch) throw appError(404, 'AI_BATCH_NOT_FOUND', 'Generation batch not found.');
  const ids = candidateIds?.length
    ? [...new Set(candidateIds)]
    : (await prisma.aIGeneratedQuestion.findMany({ where: { batchId, targetModule: 'ASSESSMENT' }, select: { id: true } })).map((item) => item.id);
  const results = [];
  for (const candidateId of ids) {
    try {
      results.push(await saveCandidateToQuestionBank({ actor, batchId, candidateId, targetQuestionBankId: targetQuestionBankId || batch.targetQuestionBankId, prisma }));
    } catch (error) {
      results.push({ status: 'FAILED', candidateId, code: error.code || 'AI_QUESTION_SAVE_FAILED', message: error.statusCode && error.statusCode < 500 ? error.message : 'Question could not be saved. Retry safely.' });
    }
  }
  const summary = {
    requested: results.length,
    saved: results.filter((result) => result.status === 'SAVED').length,
    alreadySaved: results.filter((result) => result.status === 'ALREADY_SAVED').length,
    failed: results.filter((result) => result.status === 'FAILED').length,
  };
  return { results, summary };
}

module.exports = { mapAiQuestionToBankPayload, saveBatchQuestionsToQuestionBank, saveCandidateToQuestionBank };
