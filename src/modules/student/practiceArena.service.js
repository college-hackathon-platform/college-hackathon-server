const { z } = require('zod');
const prisma = require('../../config/database');
const { httpError } = require('../assessment/assessment.access');
const { SUPPORTED_LANGUAGES } = require('../assessment/codingLanguages');

const QUESTION_DIFFICULTIES = ['EASY', 'MEDIUM', 'HARD', 'UNRATED'];
const MAX_PAGE = 100000;
const MAX_PAGE_SIZE = 50;
const OVERVIEW_RECENT_VIEW_LIMIT = 5;
const uuidSchema = z.string().uuid();

function requireStudent(actor) {
  if (actor?.role !== 'STUDENT') {
    throw httpError(403, 'Practice Arena access is restricted to students.');
  }
}

function authenticatedStudentId(actor) {
  requireStudent(actor);
  if (typeof actor.id !== 'string' || !actor.id) {
    throw httpError(403, 'Practice activity requires an authenticated student account.');
  }
  return actor.id;
}

function practiceQuestionEligibilityWhere() {
  return {
    status: 'PUBLISHED',
    reviewStatus: 'APPROVED',
    rightsReviewStatus: 'APPROVED',
    validationStatus: { in: ['PASSED', 'VALIDATED'] },
    supportedLanguages: { hasSome: SUPPORTED_LANGUAGES },
  };
}

function normalizeTagSlug(value) {
  return value.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
}

const pageNumberSchema = (defaultValue, maxValue) => z.preprocess(
  (value) => value === undefined || value === '' ? defaultValue : typeof value === 'string' ? Number(value) : value,
  z.number().int().min(1).max(maxValue),
);

const optionalDifficultySchema = z.preprocess(
  (value) => value === undefined || value === '' ? undefined : typeof value === 'string' ? value.trim().toUpperCase() : value,
  z.enum(QUESTION_DIFFICULTIES).optional(),
);

const optionalTagSchema = z.preprocess(
  (value) => value === undefined || value === '' ? undefined : value,
  z.string().trim().min(1).max(80).transform(normalizeTagSlug).refine(Boolean, 'Tag filter is invalid.').optional(),
);

const optionalLanguageSchema = z.preprocess(
  (value) => value === undefined || value === '' ? undefined : typeof value === 'string' ? value.trim().toLowerCase() : value,
  z.enum(SUPPORTED_LANGUAGES).optional(),
);

const listQuestionsQuerySchema = z.object({
  page: pageNumberSchema(1, MAX_PAGE),
  limit: pageNumberSchema(20, MAX_PAGE_SIZE),
  search: z.preprocess(
    (value) => value === undefined ? '' : value,
    z.string().trim().max(200),
  ),
  difficulty: optionalDifficultySchema,
  tag: optionalTagSchema,
  language: optionalLanguageSchema,
}).strict();

const historyQuerySchema = z.object({
  page: pageNumberSchema(1, MAX_PAGE),
  limit: pageNumberSchema(20, MAX_PAGE_SIZE),
}).strict();

function supportedLanguagesFor(question) {
  return question.supportedLanguages.filter((language) => SUPPORTED_LANGUAGES.includes(language));
}

function serializeTags(tagLinks) {
  return tagLinks.map(({ tag }) => ({ name: tag.name, slug: tag.slug }));
}

const practiceViewSelect = {
  questionId: true,
  firstViewedAt: true,
  lastViewedAt: true,
  question: {
    select: {
      id: true,
      title: true,
      difficulty: true,
      supportedLanguages: true,
      tags: { select: { tag: { select: { name: true, slug: true } } } },
    },
  },
};

function serializePracticeView(view) {
  return {
    activity: 'VIEWED',
    firstViewedAt: view.firstViewedAt,
    lastViewedAt: view.lastViewedAt,
    question: {
      id: view.question.id,
      title: view.question.title,
      difficulty: view.question.difficulty,
      supportedLanguages: supportedLanguagesFor(view.question),
      tags: serializeTags(view.question.tags),
    },
  };
}

function eligiblePracticeViewsWhere(userId) {
  return {
    userId,
    question: { is: practiceQuestionEligibilityWhere() },
  };
}

async function getRecentPracticeViews(userId, take) {
  const views = await prisma.practiceQuestionView.findMany({
    where: eligiblePracticeViewsWhere(userId),
    orderBy: [{ lastViewedAt: 'desc' }, { questionId: 'asc' }],
    take,
    select: practiceViewSelect,
  });
  return views.map(serializePracticeView);
}

async function getOverview(actor) {
  const userId = authenticatedStudentId(actor);
  const [total, viewed, difficultyRows, languageCountRows, recentlyViewed] = await Promise.all([
    prisma.codingQuestion.count({ where: practiceQuestionEligibilityWhere() }),
    prisma.codingQuestion.count({
      where: {
        AND: [
          practiceQuestionEligibilityWhere(),
          { practiceQuestionViews: { some: { userId } } },
        ],
      },
    }),
    prisma.codingQuestion.groupBy({
      by: ['difficulty'],
      where: practiceQuestionEligibilityWhere(),
      _count: { _all: true },
    }),
    Promise.all(SUPPORTED_LANGUAGES.map(async (language) => ({
      language,
      count: await prisma.codingQuestion.count({
        where: {
          AND: [practiceQuestionEligibilityWhere(), { supportedLanguages: { has: language } }],
        },
      }),
    }))),
    getRecentPracticeViews(userId, OVERVIEW_RECENT_VIEW_LIMIT),
  ]);

  const difficultyDistribution = Object.fromEntries(QUESTION_DIFFICULTIES.map((difficulty) => [difficulty, 0]));
  for (const row of difficultyRows) difficultyDistribution[row.difficulty] = row._count._all;

  return {
    total,
    viewed,
    unviewed: Math.max(total - viewed, 0),
    difficultyDistribution,
    languageCounts: Object.fromEntries(languageCountRows.map(({ language, count }) => [language, count])),
    recentlyViewed,
  };
}

async function listQuestions(actor, query = {}) {
  requireStudent(actor);
  const filters = listQuestionsQuerySchema.parse(query);
  const conditions = [practiceQuestionEligibilityWhere()];

  if (filters.difficulty) conditions.push({ difficulty: filters.difficulty });
  if (filters.tag) conditions.push({ tags: { some: { tag: { slug: filters.tag } } } });
  if (filters.language) conditions.push({ supportedLanguages: { has: filters.language } });
  if (filters.search) {
    conditions.push({
      OR: [
        { title: { contains: filters.search, mode: 'insensitive' } },
        { statement: { contains: filters.search, mode: 'insensitive' } },
      ],
    });
  }

  const where = { AND: conditions };
  const [questions, total] = await Promise.all([
    prisma.codingQuestion.findMany({
      where,
      orderBy: [{ title: 'asc' }, { id: 'asc' }],
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
      select: {
        id: true,
        title: true,
        difficulty: true,
        supportedLanguages: true,
        tags: { select: { tag: { select: { name: true, slug: true } } } },
      },
    }),
    prisma.codingQuestion.count({ where }),
  ]);

  return {
    items: questions.map((question) => ({
      id: question.id,
      title: question.title,
      difficulty: question.difficulty,
      supportedLanguages: supportedLanguagesFor(question),
      tags: serializeTags(question.tags),
    })),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
  };
}

async function loadPublicQuestion(id) {
  const question = await prisma.codingQuestion.findFirst({
    where: {
      AND: [practiceQuestionEligibilityWhere(), { id }],
    },
    select: {
      id: true,
      title: true,
      statement: true,
      inputFormat: true,
      outputFormat: true,
      constraints: true,
      difficulty: true,
      supportedLanguages: true,
      tags: { select: { tag: { select: { name: true, slug: true } } } },
      testCases: {
        where: { isSample: true },
        orderBy: { position: 'asc' },
        select: {
          position: true,
          input: true,
          expectedOutput: true,
        },
      },
    },
  });

  if (!question) throw httpError(404, 'Practice question not found.');

  return {
    id: question.id,
    title: question.title,
    statement: question.statement,
    inputFormat: question.inputFormat,
    outputFormat: question.outputFormat,
    constraints: question.constraints,
    difficulty: question.difficulty,
    supportedLanguages: supportedLanguagesFor(question),
    tags: serializeTags(question.tags),
    samples: question.testCases,
  };
}

async function upsertQuestionView(userId, questionId) {
  const viewedAt = new Date();
  const [view] = await prisma.$queryRaw`
    INSERT INTO "PracticeQuestionView" ("userId", "questionId", "firstViewedAt", "lastViewedAt")
    VALUES (${userId}::uuid, ${questionId}::uuid, ${viewedAt}, ${viewedAt})
    ON CONFLICT ("userId", "questionId")
    DO UPDATE SET "lastViewedAt" = GREATEST("PracticeQuestionView"."lastViewedAt", EXCLUDED."lastViewedAt")
    RETURNING "questionId", "firstViewedAt", "lastViewedAt"
  `;
  return view;
}

async function getQuestion(actor, questionId) {
  const userId = authenticatedStudentId(actor);
  const id = uuidSchema.parse(questionId);
  const question = await loadPublicQuestion(id);
  await upsertQuestionView(userId, id);
  return question;
}

async function recordQuestionView(actor, questionId) {
  const userId = authenticatedStudentId(actor);
  const id = uuidSchema.parse(questionId);
  await loadPublicQuestion(id);
  const view = await upsertQuestionView(userId, id);
  return {
    questionId: view.questionId,
    activity: 'VIEWED',
    firstViewedAt: view.firstViewedAt,
    lastViewedAt: view.lastViewedAt,
  };
}

async function listHistory(actor, query = {}) {
  const userId = authenticatedStudentId(actor);
  const filters = historyQuerySchema.parse(query);
  const where = eligiblePracticeViewsWhere(userId);
  const [views, total] = await Promise.all([
    prisma.practiceQuestionView.findMany({
      where,
      orderBy: [{ lastViewedAt: 'desc' }, { questionId: 'asc' }],
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
      select: practiceViewSelect,
    }),
    prisma.practiceQuestionView.count({ where }),
  ]);

  return {
    items: views.map(serializePracticeView),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
  };
}

module.exports = {
  getOverview,
  listQuestions,
  getQuestion,
  recordQuestionView,
  listHistory,
};