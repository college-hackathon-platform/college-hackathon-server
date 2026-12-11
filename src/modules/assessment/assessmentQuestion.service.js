const prisma = require('../../config/database');
const {
  assertDraftAssessment,
  getOwnedAssessment,
  httpError,
} = require('./assessment.access');
const {
  defaultShortAnswerMatchMode,
  validateQuestionDefinition,
} = require('./question.validation');

const ASSESSMENT_QUESTION_SELECT = {
  id: true,
  assessmentId: true,
  questionBankQuestionId: true,
  questionType: true,
  prompt: true,
  position: true,
  marks: true,
  negativeMarks: true,
  gradingMode: true,
  shortAnswerMatchMode: true,
  rubric: true,
  createdAt: true,
  updatedAt: true,
  questionBankQuestion: {
    select: {
      id: true,
      aiGeneratedFrom: { select: { id: true, batchId: true, reviewedById: true, reviewedAt: true, currentRevision: true, savedAt: true } },
    },
  },
  options: {
    orderBy: { position: 'asc' },
    select: { id: true, position: true, text: true, isCorrect: true, createdAt: true, updatedAt: true },
  },
};

async function assertQuestionDefinition(question) {
  const issues = validateQuestionDefinition(question);
  if (issues.length) {
    const errors = Object.fromEntries(issues.map((issue) => [issue.path.join('.') || 'question', issue.message]));
    throw httpError(422, issues[0].message, errors);
  }
}

async function assertPositionAvailable(tx, assessmentId, position, excludeQuestionId = null) {
  const duplicate = await tx.assessmentQuestion.findFirst({
    where: {
      assessmentId,
      position,
      ...(excludeQuestionId ? { id: { not: excludeQuestionId } } : {}),
    },
    select: { id: true },
  });
  if (duplicate) {
    throw httpError(422, 'Question position is already in use.', {
      position: 'Question position is already in use.',
    });
  }
}

async function getNextPosition(tx, assessmentId) {
  const result = await tx.assessmentQuestion.aggregate({
    where: { assessmentId },
    _max: { position: true },
  });
  return (result._max.position || 0) + 1;
}

async function findQuestionBankSource(tx, questionBankQuestionId, actor) {
  const bankScope = actor.role === 'ADMIN'
    ? {}
    : {
      OR: [
        { questionBank: { ownerId: actor.id } },
        { questionBank: { visibility: 'SHARED' } },
      ],
    };
  const question = await tx.questionBankQuestion.findFirst({
    where: {
      id: questionBankQuestionId,
      ...bankScope,
    },
    select: {
      id: true,
      questionType: true,
      prompt: true,
      defaultMarks: true,
      negativeMarks: true,
      gradingMode: true,
      shortAnswerMatchMode: true,
      rubric: true,
      explanation: true,
      difficulty: true,
      subject: true,
      topic: true,
      subtopics: true,
      language: true,
      aiGeneratedFrom: { select: { id: true, batchId: true, reviewedById: true, reviewedAt: true, currentRevision: true, savedAt: true } },
      options: {
        orderBy: { position: 'asc' },
        select: { position: true, text: true, isCorrect: true },
      },
    },
  });
  if (!question) throw httpError(404, 'Question bank question not found.');
  return question;
}

async function bumpAssessmentVersion(tx, assessmentId) {
  await tx.assessment.update({
    where: { id: assessmentId },
    data: { version: { increment: 1 } },
    select: { id: true },
  });
}

async function createAssessmentQuestion(actor, assessmentId, payload) {
  return prisma.$transaction(async (tx) => {
    await assertDraftAssessment(tx, assessmentId, actor, { checkAttempts: true });

    let question;
    let options;
    let questionBankQuestionId = null;
    if (payload.questionBankQuestionId) {
      const source = await findQuestionBankSource(tx, payload.questionBankQuestionId, actor);
      const existingSelection = await tx.assessmentQuestion.findFirst({
        where: { assessmentId, questionBankQuestionId: source.id },
        select: { id: true },
      });
      if (existingSelection) throw httpError(409, 'This Question Bank question is already selected for this assessment.');
      if (source.aiGeneratedFrom?.reviewedById) {
        const sourceAIQuestion = await tx.aIGeneratedQuestion.findUnique({
          where: { id: source.aiGeneratedFrom.id },
          select: { reviewStatus: true, validationStatus: true, currentRevision: true },
        });
        if (!sourceAIQuestion || sourceAIQuestion.reviewStatus !== 'APPROVED' || sourceAIQuestion.validationStatus !== 'VALID' || sourceAIQuestion.currentRevision !== source.aiGeneratedFrom.currentRevision) {
          throw httpError(409, 'AI-generated questions must remain approved and valid to be used in an assessment.');
        }
      }
      question = {
        questionType: source.questionType,
        prompt: source.prompt,
        marks: payload.marks ?? source.defaultMarks,
        negativeMarks: payload.negativeMarks ?? source.negativeMarks,
        gradingMode: source.gradingMode,
        shortAnswerMatchMode: defaultShortAnswerMatchMode(source),
        rubric: source.rubric,
      };
      options = source.options;
      questionBankQuestionId = source.id;
    } else {
      question = {
        questionType: payload.questionType,
        prompt: payload.prompt,
        marks: payload.marks,
        negativeMarks: payload.negativeMarks ?? 0,
        gradingMode: payload.gradingMode,
        shortAnswerMatchMode: defaultShortAnswerMatchMode(payload),
        rubric: payload.rubric,
      };
      options = payload.options || [];
    }

    await assertQuestionDefinition({ ...question, options });
    const position = payload.position ?? await getNextPosition(tx, assessmentId);
    await assertPositionAvailable(tx, assessmentId, position);
    const created = await tx.assessmentQuestion.create({
      data: {
        assessmentId,
        questionBankQuestionId,
        ...question,
        position,
        options: {
          create: options.map((option, index) => ({
            position: index + 1,
            text: option.text,
            isCorrect: option.isCorrect,
          })),
        },
      },
      select: {
        id: true,
        assessmentId: true,
        questionBankQuestionId: true,
        questionType: true,
        prompt: true,
        position: true,
        marks: true,
        negativeMarks: true,
        gradingMode: true,
        shortAnswerMatchMode: true,
        rubric: true,
        createdAt: true,
        updatedAt: true,
        options: {
          orderBy: { position: 'asc' },
          select: { id: true, position: true, text: true, isCorrect: true, createdAt: true, updatedAt: true },
        },
      },
    });
    await bumpAssessmentVersion(tx, assessmentId);
    return created;
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

async function listAssessmentQuestions(actor, assessmentId) {
  await getOwnedAssessment(prisma, assessmentId, actor);
  return prisma.assessmentQuestion.findMany({
    where: { assessmentId },
    select: ASSESSMENT_QUESTION_SELECT,
    orderBy: { position: 'asc' },
  });
}

async function updateAssessmentQuestion(actor, assessmentId, questionId, payload) {
  return prisma.$transaction(async (tx) => {
    await assertDraftAssessment(tx, assessmentId, actor, { checkAttempts: true });
    const existing = await tx.assessmentQuestion.findFirst({
      where: { id: questionId, assessmentId },
      select: ASSESSMENT_QUESTION_SELECT,
    });
    if (!existing) throw httpError(404, 'Assessment question not found.');

    const options = payload.options === undefined
      ? existing.options
      : payload.options.map((option, index) => ({ ...option, position: index + 1 }));
    const resultingQuestion = {
      ...existing,
      ...payload,
      shortAnswerMatchMode: payload.shortAnswerMatchMode === undefined
        ? existing.shortAnswerMatchMode
        : payload.shortAnswerMatchMode,
    };
    resultingQuestion.shortAnswerMatchMode = defaultShortAnswerMatchMode(resultingQuestion);
    await assertQuestionDefinition({
      ...resultingQuestion,
      options,
    });
    const position = payload.position ?? existing.position;
    await assertPositionAvailable(tx, assessmentId, position, questionId);

    const { options: replacementOptions, ...questionData } = payload;
    const updated = await tx.assessmentQuestion.update({
      where: { id: questionId },
      data: {
        ...questionData,
        shortAnswerMatchMode: resultingQuestion.shortAnswerMatchMode,
      },
      select: { id: true },
    });
    if (replacementOptions !== undefined) {
      await tx.assessmentQuestionOption.deleteMany({ where: { assessmentQuestionId: updated.id } });
      if (replacementOptions.length) {
        await tx.assessmentQuestionOption.createMany({
          data: replacementOptions.map((option, index) => ({
            assessmentQuestionId: updated.id,
            position: index + 1,
            text: option.text,
            isCorrect: option.isCorrect,
          })),
        });
      }
    }
    await bumpAssessmentVersion(tx, assessmentId);
    return tx.assessmentQuestion.findUnique({
      where: { id: questionId },
      select: ASSESSMENT_QUESTION_SELECT,
    });
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

async function reorderAssessmentQuestions(actor, assessmentId, questionIds) {
  return prisma.$transaction(async (tx) => {
    await assertDraftAssessment(tx, assessmentId, actor, { checkAttempts: true });
    const currentQuestions = await tx.assessmentQuestion.findMany({
      where: { assessmentId },
      select: { id: true, position: true },
    });
    if (
      currentQuestions.length !== questionIds.length
      || questionIds.some((id) => !currentQuestions.some((question) => question.id === id))
    ) {
      throw httpError(422, 'The reorder request must contain every assessment question exactly once.');
    }

    const positions = currentQuestions.map((question) => question.position);
    const offset = Math.max(...positions) - Math.min(...positions) + questionIds.length + 1;
    await tx.assessmentQuestion.updateMany({
      where: { assessmentId },
      data: { position: { increment: offset } },
    });
    for (let index = 0; index < questionIds.length; index += 1) {
      await tx.assessmentQuestion.update({
        where: { id: questionIds[index] },
        data: { position: index + 1 },
      });
    }

    await bumpAssessmentVersion(tx, assessmentId);
    return tx.assessmentQuestion.findMany({
      where: { assessmentId },
      select: ASSESSMENT_QUESTION_SELECT,
      orderBy: { position: 'asc' },
    });
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

async function deleteAssessmentQuestion(actor, assessmentId, questionId) {
  return prisma.$transaction(async (tx) => {
    await assertDraftAssessment(tx, assessmentId, actor, { checkAttempts: true });
    const question = await tx.assessmentQuestion.findFirst({
      where: { id: questionId, assessmentId },
      select: { id: true },
    });
    if (!question) throw httpError(404, 'Assessment question not found.');

    await tx.assessmentQuestion.delete({ where: { id: questionId } });
    await bumpAssessmentVersion(tx, assessmentId);
    return { deleted: true };
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

module.exports = {
  createAssessmentQuestion,
  deleteAssessmentQuestion,
  listAssessmentQuestions,
  reorderAssessmentQuestions,
  updateAssessmentQuestion,
};
