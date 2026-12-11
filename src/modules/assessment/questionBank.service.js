const prisma = require('../../config/database');
const { httpError } = require('./assessment.access');
const {
  defaultShortAnswerMatchMode,
  validateQuestionDefinition,
} = require('./question.validation');

const BANK_SELECT = {
  id: true,
  ownerId: true,
  name: true,
  visibility: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { questions: true } },
};

const BANK_QUESTION_SELECT = {
  id: true,
  questionBankId: true,
  questionType: true,
  prompt: true,
  explanation: true,
  difficulty: true,
  subject: true,
  topic: true,
  subtopics: true,
  language: true,
  defaultMarks: true,
  negativeMarks: true,
  gradingMode: true,
  shortAnswerMatchMode: true,
  rubric: true,
  tags: {
    orderBy: { tag: { name: 'asc' } },
    select: { tag: { select: { id: true, name: true, slug: true } } },
  },
  createdAt: true,
  updatedAt: true,
  options: {
    orderBy: { position: 'asc' },
    select: { id: true, position: true, text: true, isCorrect: true, createdAt: true, updatedAt: true },
  },
  aiGeneratedFrom: { select: { id: true, batchId: true, reviewedById: true, reviewedAt: true, currentRevision: true, savedAt: true } },
};

function normalizeActor(actorInput) {
  if (typeof actorInput === 'string') return { id: actorInput, role: 'ADMIN' };
  return actorInput || { id: null, role: null };
}

function visibleBankWhere(bankId, actorInput) {
  const actor = normalizeActor(actorInput);
  if (actor.role === 'ADMIN') {
    return { id: bankId };
  }
  return {
    id: bankId,
    OR: [{ ownerId: actor.id }, { visibility: 'SHARED' }],
  };
}

function editableBankWhere(bankId, actorInput) {
  const actor = normalizeActor(actorInput);
  if (actor.role === 'ADMIN') {
    return { id: bankId };
  }
  return {
    id: bankId,
    ownerId: actor.id,
  };
}

async function lockBankQuestion(tx, questionId) {
  await tx.$queryRaw`SELECT "id" FROM "QuestionBankQuestion" WHERE "id" = ${questionId}::uuid FOR UPDATE`;
}

async function getOwnedBankQuestion(tx, bankId, questionId, actorInput) {
  const actor = normalizeActor(actorInput);
  const where = {
    id: questionId,
    questionBankId: bankId,
  };
  if (actor.role !== 'ADMIN') {
    where.questionBank = { ownerId: actor.id };
  }
  const question = await tx.questionBankQuestion.findFirst({
    where,
    select: BANK_QUESTION_SELECT,
  });
  if (!question) throw httpError(404, 'Question not found.');
  return question;
}

async function ensureQuestionBankTags(tx, tagNames = []) {
  const normalized = [...new Set(tagNames.map((name) => name.trim()).filter(Boolean))];
  const tags = [];
  for (const name of normalized) {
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

function assertQuestionDefinition(question) {
  const issues = validateQuestionDefinition(question);
  if (issues.length) {
    const errors = Object.fromEntries(issues.map((issue) => [issue.path.join('.') || 'question', issue.message]));
    throw httpError(422, issues[0].message, errors);
  }
}

async function createQuestionBank(actorInput, payload) {
  const actor = normalizeActor(actorInput);
  return prisma.questionBank.create({
    data: { ...payload, ownerId: actor.id },
    select: BANK_SELECT,
  });
}

async function listQuestionBanks(actorInput, filters) {
  const actor = normalizeActor(actorInput);
  const where = actor.role === 'ADMIN'
    ? {}
    : {
      OR: [{ ownerId: actor.id }, { visibility: 'SHARED' }],
    };
  if (filters.visibility) where.visibility = filters.visibility;
  if (filters.search) where.name = { contains: filters.search, mode: 'insensitive' };

  const [items, total] = await Promise.all([
    prisma.questionBank.findMany({
      where,
      select: BANK_SELECT,
      orderBy: { [filters.sortBy]: filters.sortOrder },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
    }),
    prisma.questionBank.count({ where }),
  ]);
  return {
    items,
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
  };
}

async function getQuestionBank(actorInput, bankId) {
  const bank = await prisma.questionBank.findFirst({
    where: visibleBankWhere(bankId, actorInput),
    select: BANK_SELECT,
  });
  if (!bank) throw httpError(404, 'Question bank not found.');
  return bank;
}

async function updateQuestionBank(actorInput, bankId, payload) {
  const bank = await prisma.questionBank.findFirst({
    where: editableBankWhere(bankId, actorInput),
    select: { id: true },
  });
  if (!bank) throw httpError(404, 'Question bank not found or not editable.');
  return prisma.questionBank.update({ where: { id: bankId }, data: payload, select: BANK_SELECT });
}

async function listBankQuestions(actorInput, bankId, filters) {
  const bank = await prisma.questionBank.findFirst({
    where: visibleBankWhere(bankId, actorInput),
    select: { id: true },
  });
  if (!bank) throw httpError(404, 'Question bank not found.');

  const where = { questionBankId: bankId };
  if (filters.questionType) where.questionType = filters.questionType;
  if (filters.difficulty) where.difficulty = filters.difficulty;
  if (filters.subject) where.subject = { contains: filters.subject, mode: 'insensitive' };
  if (filters.topic) where.topic = { contains: filters.topic, mode: 'insensitive' };
  if (filters.source === 'AI_GENERATED') where.aiGeneratedFrom = { isNot: null };
  if (filters.source === 'MANUAL') where.aiGeneratedFrom = { is: null };
  if (filters.tag) {
    const tagSlug = filters.tag.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    where.tags = { some: { tag: { slug: tagSlug } } };
  }
  if (filters.search) {
    where.OR = [
      { prompt: { contains: filters.search, mode: 'insensitive' } },
      { subject: { contains: filters.search, mode: 'insensitive' } },
      { topic: { contains: filters.search, mode: 'insensitive' } },
      { tags: { some: { tag: { name: { contains: filters.search, mode: 'insensitive' } } } } },
    ];
  }
  const [items, total] = await Promise.all([
    prisma.questionBankQuestion.findMany({
      where,
      select: BANK_QUESTION_SELECT,
      orderBy: { [filters.sortBy]: filters.sortOrder },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
    }),
    prisma.questionBankQuestion.count({ where }),
  ]);
  return {
    items,
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
  };
}

async function createBankQuestion(actorInput, bankId, payload) {
  const bank = await prisma.questionBank.findFirst({
    where: editableBankWhere(bankId, actorInput),
    select: { id: true },
  });
  if (!bank) throw httpError(404, 'Question bank not found or not editable.');
  const shortAnswerMatchMode = defaultShortAnswerMatchMode(payload);
  assertQuestionDefinition({ ...payload, shortAnswerMatchMode });

  return prisma.$transaction(async (tx) => {
    const tagRecords = await ensureQuestionBankTags(tx, payload.tags);
    return tx.questionBankQuestion.create({
      data: {
        questionBankId: bankId,
        questionType: payload.questionType,
        prompt: payload.prompt,
        defaultMarks: payload.defaultMarks,
        negativeMarks: payload.negativeMarks,
        gradingMode: payload.gradingMode,
        shortAnswerMatchMode,
        rubric: payload.rubric,
        explanation: payload.explanation,
        difficulty: payload.difficulty,
        subject: payload.subject,
        topic: payload.topic,
        subtopics: payload.subtopics,
        language: payload.language,
        tags: { create: tagRecords.map((tag) => ({ tagId: tag.id })) },
        options: {
          create: payload.options.map((option, index) => ({ ...option, position: index + 1 })),
        },
      },
      select: BANK_QUESTION_SELECT,
    });
  }, { isolationLevel: 'Serializable' });
}

async function updateBankQuestion(actorInput, bankId, questionId, payload) {
  return prisma.$transaction(async (tx) => {
    await lockBankQuestion(tx, questionId);
    const existing = await getOwnedBankQuestion(tx, bankId, questionId, actorInput);
    const resulting = {
      ...existing,
      ...payload,
      shortAnswerMatchMode: payload.shortAnswerMatchMode === undefined
        ? existing.shortAnswerMatchMode
        : payload.shortAnswerMatchMode,
      options: existing.options,
    };
    resulting.shortAnswerMatchMode = defaultShortAnswerMatchMode(resulting);
    assertQuestionDefinition(resulting);

    const { tags, ...questionFields } = payload;
    const data = { ...questionFields, shortAnswerMatchMode: resulting.shortAnswerMatchMode };
    if (tags !== undefined) {
      const tagRecords = await ensureQuestionBankTags(tx, tags);
      await tx.questionBankQuestionTagLink.deleteMany({ where: { questionId } });
      data.tags = { create: tagRecords.map((tag) => ({ tagId: tag.id })) };
    }

    return tx.questionBankQuestion.update({
      where: { id: questionId },
      data,
      select: BANK_QUESTION_SELECT,
    });
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

async function deleteBankQuestion(actorInput, bankId, questionId) {
  return prisma.$transaction(async (tx) => {
    await lockBankQuestion(tx, questionId);
    await getOwnedBankQuestion(tx, bankId, questionId, actorInput);
    await tx.questionBankQuestion.delete({ where: { id: questionId } });
    return { deleted: true };
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

async function createBankOption(actorInput, bankId, questionId, payload) {
  return prisma.$transaction(async (tx) => {
    await lockBankQuestion(tx, questionId);
    const question = await getOwnedBankQuestion(tx, bankId, questionId, actorInput);
    const options = [...question.options, { ...payload, position: question.options.length + 1 }];
    assertQuestionDefinition({ ...question, options });

    return tx.questionBankOption.create({
      data: { ...payload, questionBankQuestionId: questionId, position: question.options.length + 1 },
      select: { id: true, questionBankQuestionId: true, position: true, text: true, isCorrect: true, createdAt: true, updatedAt: true },
    });
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

async function updateBankOption(actorInput, bankId, questionId, optionId, payload) {
  return prisma.$transaction(async (tx) => {
    await lockBankQuestion(tx, questionId);
    const question = await getOwnedBankQuestion(tx, bankId, questionId, actorInput);
    const option = question.options.find((item) => item.id === optionId);
    if (!option) throw httpError(404, 'Question option not found.');

    const clearOtherCorrectOptions = (
      payload.isCorrect === true
      && ['SINGLE_CHOICE', 'TRUE_FALSE'].includes(question.questionType)
    );
    const options = question.options.map((item) => ({
      ...item,
      ...(item.id === optionId ? payload : {}),
      ...(clearOtherCorrectOptions && item.id !== optionId ? { isCorrect: false } : {}),
    }));
    assertQuestionDefinition({ ...question, options });
    if (clearOtherCorrectOptions) {
      await tx.questionBankOption.updateMany({
        where: { questionBankQuestionId: questionId, id: { not: optionId } },
        data: { isCorrect: false },
      });
    }
    return tx.questionBankOption.update({
      where: { id: optionId },
      data: payload,
      select: { id: true, questionBankQuestionId: true, position: true, text: true, isCorrect: true, createdAt: true, updatedAt: true },
    });
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

async function deleteBankOption(actorInput, bankId, questionId, optionId) {
  return prisma.$transaction(async (tx) => {
    await lockBankQuestion(tx, questionId);
    const question = await getOwnedBankQuestion(tx, bankId, questionId, actorInput);
    if (!question.options.some((item) => item.id === optionId)) throw httpError(404, 'Question option not found.');

    const options = question.options.filter((item) => item.id !== optionId);
    assertQuestionDefinition({ ...question, options });
    await tx.questionBankOption.delete({ where: { id: optionId } });

    for (let index = 0; index < options.length; index += 1) {
      if (options[index].position !== index + 1) {
        await tx.questionBankOption.update({
          where: { id: options[index].id },
          data: { position: index + 1 },
        });
      }
    }
    return { deleted: true };
  }, { isolationLevel: 'Serializable', timeout: 10000 });
}

module.exports = {
  createBankOption,
  createBankQuestion,
  createQuestionBank,
  deleteBankOption,
  deleteBankQuestion,
  getQuestionBank,
  listBankQuestions,
  listQuestionBanks,
  updateBankOption,
  updateBankQuestion,
  updateQuestionBank,
};
