const prisma = require('../../config/database');
const { z } = require('zod');
const { httpError } = require('./assessment.access');
const { SUPPORTED_LANGUAGES } = require('./codingLanguages');

const uuid = z.string().uuid();

const testCaseSchema = z.object({
  input: z.string().max(100000),
  expectedOutput: z.string().max(100000),
  isSample: z.boolean().default(false),
  weight: z.number().positive().max(99999).default(1),
  groupName: z.string().max(120).optional(),
});

const createQuestionSchemaBase = z.object({
  title: z.string().trim().min(3).max(200),
  slug: z.string().trim().min(2).max(220).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase alphanumeric with hyphens.'),
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD', 'UNRATED']),
  statement: z.string().trim().min(20).max(100000),
  inputFormat: z.string().trim().max(20000).default(''),
  outputFormat: z.string().trim().max(20000).default(''),
  constraints: z.string().trim().max(20000).default(''),
  hints: z.array(z.string().max(5000)).default([]),
  editorial: z.string().max(100000).optional(),
  referenceSolution: z.string().max(100000).optional(),
  referenceLanguage: z.enum(SUPPORTED_LANGUAGES).optional(),
  timeLimitMs: z.number().int().min(100).max(30000).default(2000),
  memoryLimitKb: z.number().int().min(16384).max(2097152).default(262144),
  supportedLanguages: z.array(z.enum(SUPPORTED_LANGUAGES)).min(1),
  comparisonMode: z.enum(['EXACT', 'TRIMMED', 'TOKEN', 'FLOAT_TOLERANCE', 'CUSTOM_CHECKER']).default('TRIMMED'),
  checkerConfig: z.record(z.string(), z.unknown()).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).default([]),
  sourceId: uuid.optional(),
  externalId: z.string().max(200).optional(),
  license: z.string().max(180).optional(),
  attribution: z.string().max(10000).optional(),
  authorName: z.string().max(200).optional(),
  testCases: z.array(testCaseSchema).default([]),
}).strict();

const createQuestionSchema = createQuestionSchemaBase;

const updateQuestionSchema = createQuestionSchemaBase.partial().omit({ slug: true }).extend({
  inputFormat: z.string().trim().max(20000).optional(),
  outputFormat: z.string().trim().max(20000).optional(),
  constraints: z.string().trim().max(20000).optional(),
  hints: z.array(z.string().max(5000)).optional(),
  timeLimitMs: z.number().int().min(100).max(30000).optional(),
  memoryLimitKb: z.number().int().min(16384).max(2097152).optional(),
  comparisonMode: z.enum(['EXACT', 'TRIMMED', 'TOKEN', 'FLOAT_TOLERANCE', 'CUSTOM_CHECKER']).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).optional(),
  testCases: z.array(testCaseSchema).optional(),
}).refine(
  (v) => Object.keys(v).length > 0,
  'Provide at least one field to update.',
);

const importRecordSchema = z.object({
  title: z.string().trim().min(3).max(200),
  slug: z.string().trim().min(2).max(220).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD', 'UNRATED']),
  statement: z.string().trim().min(20).max(100000),
  inputFormat: z.string().trim().max(20000).default(''),
  outputFormat: z.string().trim().max(20000).default(''),
  constraints: z.string().trim().max(20000).default(''),
  hints: z.array(z.string().max(5000)).default([]),
  editorial: z.string().max(100000).optional(),
  referenceSolution: z.string().max(100000).optional(),
  referenceLanguage: z.enum(SUPPORTED_LANGUAGES).optional(),
  timeLimitMs: z.number().int().min(100).max(30000).default(2000),
  memoryLimitKb: z.number().int().min(16384).max(2097152).default(262144),
  supportedLanguages: z.array(z.enum(SUPPORTED_LANGUAGES)).min(1),
  comparisonMode: z.enum(['EXACT', 'TRIMMED', 'TOKEN', 'FLOAT_TOLERANCE', 'CUSTOM_CHECKER']).default('TRIMMED'),
  tags: z.array(z.string().trim().min(1).max(80)).default([]),
  sourceName: z.string().trim().min(1).max(180).optional(),
  sourceUrl: z.string().url().max(500).optional(),
  externalId: z.string().max(200).optional(),
  license: z.string().max(180).optional(),
  attribution: z.string().max(10000).optional(),
  authorName: z.string().max(200).optional(),
  testCases: z.array(testCaseSchema).min(1),
}).superRefine((q, ctx) => {
  if (!q.testCases.some((tc) => !tc.isSample)) {
    ctx.addIssue({ code: 'custom', path: ['testCases'], message: 'At least one hidden test case is required.' });
  }
});

const reviewQuestionSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  reviewNote: z.string().trim().max(2000).optional().default(''),
}).strict();

const rightsReviewSchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']),
}).strict();

const validateQuestionSchema = z.object({
  acceptWarnings: z.boolean().optional().default(false),
}).strict();

function requireAdminOrFaculty(actor) {
  if (!['ADMIN', 'FACULTY'].includes(actor?.role)) {
    throw httpError(403, 'Question bank access denied.');
  }
}

function requireAdmin(actor) {
  if (actor?.role !== 'ADMIN') {
    throw httpError(403, 'Only Admins can perform this action on the coding question bank.');
  }
}

function facultyQuestionVisibility(actor, { contestEligible = false } = {}) {
  const eligible = {
    reviewStatus: 'APPROVED',
    rightsReviewStatus: 'APPROVED',
    validationStatus: { in: ['PASSED', 'VALIDATED'] },
  };
  const ownQuestion = {
    createdById: actor.id,
    ...(contestEligible
      ? { status: { in: ['READY', 'PUBLISHED'] }, ...eligible }
      : { status: { not: 'ARCHIVED' } }),
  };
  const centralQuestion = {
    createdBy: { is: { role: 'ADMIN' } },
    status: 'PUBLISHED',
    ...eligible,
  };

  return { OR: [ownQuestion, centralQuestion] };
}

function facultyCanViewQuestion(question, actor) {
  if (question.createdById === actor.id) return question.status !== 'ARCHIVED';
  return question.createdBy?.role === 'ADMIN'
    && question.status === 'PUBLISHED'
    && question.reviewStatus === 'APPROVED'
    && question.rightsReviewStatus === 'APPROVED'
    && ['PASSED', 'VALIDATED'].includes(question.validationStatus);
}

function getContestEligibilityReasons(question, actor, { samples, hidden }) {
  const reasons = [];
  if (question.status === 'ARCHIVED') reasons.push('Archived questions cannot be selected.');
  else if (!['READY', 'PUBLISHED'].includes(question.status)) reasons.push('Question must be ready or published.');
  if (question.reviewStatus !== 'APPROVED') reasons.push('Admin review approval is required.');
  if (question.rightsReviewStatus !== 'APPROVED') reasons.push('Redistribution rights approval is required.');
  if (!['PASSED', 'VALIDATED'].includes(question.validationStatus)) reasons.push('Technical validation must pass.');
  if (samples < 1) reasons.push('At least one public sample test case is required.');
  if (hidden < 1) reasons.push('At least one hidden test case is required.');
  if (actor.role === 'ADMIN' && question.questionOrigin !== 'MANUAL' && question.status !== 'PUBLISHED') {
    reasons.push('Imported questions must be published before Admin contest attachment.');
  }
  if (actor.role === 'FACULTY' && question.createdById !== actor.id && question.status !== 'PUBLISHED') {
    reasons.push('Shared Admin questions must be published before Faculty selection.');
  }
  return reasons;
}

function serializeFacultyQuestion(question) {
  return redactFacultyQuestionData(serializeQuestion(question));
}

function redactFacultyQuestionData(value) {
  if (Array.isArray(value)) return value.map(redactFacultyQuestionData);
  if (!value || typeof value !== 'object') return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;

  const redacted = {};
  for (const [key, item] of Object.entries(value)) {
    if (['referenceSolution', 'referenceLanguage', 'editorial', 'solution', 'judgeData', 'checker'].includes(key)) continue;
    if (key === 'testCases' && Array.isArray(item)) {
      redacted.testCases = item
        .filter((testCase) => testCase.isSample)
        .map(redactFacultyQuestionData);
    } else {
      redacted[key] = redactFacultyQuestionData(item);
    }
  }
  return redacted;
}

async function ensureTagsExist(tx, tagNames) {
  const tags = [];
  for (const name of tagNames) {
    const slug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    const tag = await tx.codingQuestionTag.upsert({
      where: { slug },
      create: { name, slug },
      update: {},
      select: { id: true },
    });
    tags.push(tag);
  }
  return tags;
}

async function listQuestions(actor, filters = {}) {
  requireAdminOrFaculty(actor);

  const page = Math.max(Number(filters.page || 1), 1);
  const limit = Math.min(Math.max(Number(filters.limit || 20), 1), 50);
  const search = String(filters.search || '').trim();

  const where = {};

  const availableForContest = filters.availableForContest === 'true' || filters.availableForContest === true;
  if (filters.status) {
    where.status = z.enum(['DRAFT', 'READY', 'PUBLISHED', 'ARCHIVED']).parse(String(filters.status));
  }
  if (availableForContest) {
    where.AND = [
      ...(where.AND || []),
      { testCases: { some: { isSample: true } } },
      { testCases: { some: { isSample: false } } },
    ];
  }
  if (availableForContest && actor.role === 'ADMIN') {
    where.status = { in: ['READY', 'PUBLISHED'] };
    where.reviewStatus = 'APPROVED';
    where.rightsReviewStatus = 'APPROVED';
    where.validationStatus = { in: ['PASSED', 'VALIDATED'] };
    where.AND = [...(where.AND || []), { OR: [{ questionOrigin: 'MANUAL' }, { status: 'PUBLISHED' }] }];
  }

  if (filters.difficulty === 'UNRATED') {
    where.questionOrigin = 'IMPORTED';
    where.originalRating = null;
  } else if (filters.difficulty) {
    where.difficulty = z.enum(['EASY', 'MEDIUM', 'HARD', 'UNRATED']).parse(String(filters.difficulty));
  }
  if (filters.origin) where.questionOrigin = z.enum(['MANUAL', 'IMPORTED']).parse(String(filters.origin));
  if (filters.reviewStatus) {
    where.reviewStatus = z.enum(['PENDING_REVIEW', 'APPROVED', 'REJECTED']).parse(String(filters.reviewStatus));
  }
  if (filters.sourcePlatform) {
    where.sourcePlatform = { equals: String(filters.sourcePlatform), mode: 'insensitive' };
  }

  if (filters.language) {
    where.supportedLanguages = { has: String(filters.language).toLowerCase() };
  }

  if (filters.sourceId) {
    uuid.parse(filters.sourceId);
    where.sourceId = filters.sourceId;
  }
  if (filters.importBatchId && actor.role === 'ADMIN') {
    uuid.parse(filters.importBatchId);
    where.importBatchId = filters.importBatchId;
  }

  if (filters.tag) {
    where.tags = {
      some: { tag: { slug: String(filters.tag).toLowerCase() } },
    };
  }

  if (filters.category) {
    where.AND = [...(where.AND || []), {
      OR: [
      { tags: { some: { tag: { name: { equals: String(filters.category), mode: 'insensitive' } } } } },
      { tags: { some: { tag: { slug: String(filters.category).toLowerCase() } } } },
      ],
    }];
  }

  if (actor.role !== 'ADMIN') {
    const visibility = facultyQuestionVisibility(actor, { contestEligible: availableForContest });
    where.AND = [...(where.AND || []), visibility];
  }
  if (filters.sourceKind) {
    const sourceKind = z.enum(['AI', 'MANUAL']).parse(String(filters.sourceKind));
    if (sourceKind === 'AI') where.aiGeneratedFrom = { isNot: null };
    if (sourceKind === 'MANUAL') where.aiGeneratedFrom = { is: null };
  }

  if (search) {
    where.AND = [...(where.AND || []), {
      OR: [
        { title: { contains: search, mode: 'insensitive' } },
        { slug: { contains: search, mode: 'insensitive' } },
        { externalId: { contains: search, mode: 'insensitive' } },
        { statement: { contains: search, mode: 'insensitive' } },
        { tags: { some: { tag: { name: { contains: search, mode: 'insensitive' } } } } },
      ],
    }];
  }

  const [items, total] = await Promise.all([
    prisma.codingQuestion.findMany({
      where,
      orderBy: [{ usageCount: 'desc' }, { title: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        slug: true,
        title: true,
        difficulty: true,
        status: true,
        questionOrigin: true,
        datasetName: true,
        sourcePlatform: true,
        originalRating: true,
        reviewStatus: true,
        validationStatus: true,
        rightsReviewStatus: true,
        createdById: true,
        timeLimitMs: true,
        memoryLimitKb: true,
        supportedLanguages: true,
        createdAt: true,
        updatedAt: true,
        tags: { select: { tag: { select: { id: true, name: true, slug: true } } } },
        source: { select: { id: true, name: true, license: true, kind: true } },
        _count: { select: { testCases: true, versions: true, problems: true } },
      },
    }),
    prisma.codingQuestion.count({ where }),
  ]);

  const groupedTestCounts = items.length
    ? await prisma.codingQuestionTestCase.groupBy({
      by: ['questionId', 'isSample'],
      where: { questionId: { in: items.map((item) => item.id) } },
      _count: { _all: true },
    })
    : [];
  const testCountsByQuestion = new Map();
  for (const row of groupedTestCounts) {
    const counts = testCountsByQuestion.get(row.questionId) || { samples: 0, hidden: 0 };
    if (row.isSample) counts.samples = row._count._all;
    else counts.hidden = row._count._all;
    testCountsByQuestion.set(row.questionId, counts);
  }

  return {
    items: items.map((item) => {
      const counts = testCountsByQuestion.get(item.id) || { samples: 0, hidden: 0 };
      const serialized = serializeQuestion(item);
      delete serialized.createdById;
      const eligibilityReasons = getContestEligibilityReasons(item, actor, {
        samples: counts.samples,
        hidden: counts.hidden,
      });
      return {
        ...serialized,
        ...(actor.role === 'FACULTY' ? { isOwnedByActor: item.createdById === actor.id } : {}),
        sampleTestCaseCount: counts.samples,
        hiddenTestCaseCount: counts.hidden,
        contestEligible: eligibilityReasons.length === 0,
        eligibilityReasons,
      };
    }),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

async function getQuestion(actor, id) {
  uuid.parse(id);
  requireAdminOrFaculty(actor);

  const question = await prisma.codingQuestion.findFirst({
    where: actor.role === 'ADMIN'
      ? { id }
      : { id, ...facultyQuestionVisibility(actor) },
    include: {
      tags: { include: { tag: { select: { id: true, name: true, slug: true } } } },
      source: { select: { id: true, name: true, url: true, license: true, attribution: true } },
      createdBy: { select: { role: true } },
      versions: { orderBy: { version: 'desc' }, take: 10 },
      _count: { select: { problems: true, testCases: true } },
    },
  });

  if (!question) throw httpError(404, 'Coding question not found.');
  if (actor.role !== 'ADMIN' && !facultyCanViewQuestion(question, actor)) {
    throw httpError(404, 'Coding question not found.');
  }
  delete question.createdBy;

  question.testCases = await prisma.codingQuestionTestCase.findMany({
    where: {
      questionId: id,
      ...((actor.role !== 'ADMIN' || question.questionOrigin === 'IMPORTED') ? { isSample: true } : {}),
    },
    orderBy: { position: 'asc' },
  });
  let result = serializeQuestion(question);

  if (actor.role !== 'ADMIN') {
    result = redactFacultyQuestionData(result);
  } else {
    result.testCases = serializeBigInts(question.testCases);
  }
  result.sampleTestCaseCount = question.testCases.filter((tc) => tc.isSample).length;
  result.hiddenTestCaseCount = question._count.testCases - result.sampleTestCaseCount;
  const ownsQuestion = question.createdById === actor.id;
  result.eligibilityReasons = getContestEligibilityReasons(question, actor, {
    samples: result.sampleTestCaseCount,
    hidden: result.hiddenTestCaseCount,
  });
  result.contestEligible = result.eligibilityReasons.length === 0;
  if (actor.role === 'FACULTY') {
    delete result.createdById;
    result.isOwnedByActor = ownsQuestion;
  }

  return result;
}

async function createQuestion(actor, payload) {
  requireAdminOrFaculty(actor);
  const validated = createQuestionSchema.parse(payload);
  const { tags, testCases, ...questionData } = validated;

  return prisma.$transaction(async (tx) => {
    const existing = await tx.codingQuestion.findUnique({ where: { slug: questionData.slug }, select: { id: true } });
    if (existing) throw httpError(409, `A question with slug "${questionData.slug}" already exists.`);

    const tagRecords = await ensureTagsExist(tx, tags);

    const question = await tx.codingQuestion.create({
      data: {
        ...questionData,
        status: 'DRAFT',
        reviewStatus: 'PENDING_REVIEW',
        validationStatus: 'REQUIRES_REVIEW',
        rightsReviewStatus: 'PENDING',
        validatedAt: null,
        createdById: actor.id,
        tags: {
          create: tagRecords.map((t) => ({ tagId: t.id })),
        },
        testCases: {
          create: testCases.map((tc, idx) => ({
            position: idx + 1,
            input: tc.input,
            expectedOutput: tc.expectedOutput,
            isSample: tc.isSample,
            weight: tc.weight,
            groupName: tc.groupName,
          })),
        },
      },
      include: {
        tags: { include: { tag: true } },
        testCases: { orderBy: { position: 'asc' } },
      },
    });

    // Create initial version snapshot
    await tx.codingQuestionVersion.create({
      data: {
        questionId: question.id,
        version: 1,
        snapshot: buildSnapshot(question),
        status: 'DRAFT',
      },
    });

    return actor.role === 'ADMIN' ? serializeQuestion(question) : serializeFacultyQuestion(question);
  }, { isolationLevel: 'Serializable' });
}

async function updateQuestion(actor, id, payload) {
  requireAdminOrFaculty(actor);
  uuid.parse(id);
  const validated = updateQuestionSchema.parse(payload);
  const { tags, testCases, ...questionData } = validated;

  return prisma.$transaction(async (tx) => {
    const existing = await tx.codingQuestion.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    if (!existing) throw httpError(404, 'Coding question not found.');
    if (existing.status === 'ARCHIVED') throw httpError(409, 'Cannot update an archived question.');
    if (actor.role === 'FACULTY' && existing.createdById !== actor.id) {
      throw httpError(403, 'Faculty may only edit questions they created.');
    }

    const updateData = { ...questionData };

    if (tags !== undefined) {
      const tagRecords = await ensureTagsExist(tx, tags);
      await tx.codingQuestionTagLink.deleteMany({ where: { questionId: id } });
      await tx.codingQuestionTagLink.createMany({
        data: tagRecords.map((t) => ({ questionId: id, tagId: t.id })),
      });
    }

    if (testCases !== undefined) {
      await tx.codingQuestionTestCase.deleteMany({ where: { questionId: id } });
      await tx.codingQuestionTestCase.createMany({
        data: testCases.map((tc, idx) => ({
          questionId: id,
          position: idx + 1,
          input: tc.input,
          expectedOutput: tc.expectedOutput,
          isSample: tc.isSample,
          weight: tc.weight,
          groupName: tc.groupName,
        })),
      });
    }

    const updated = await tx.codingQuestion.update({
      where: { id },
      data: {
        ...updateData,
        status: 'DRAFT',
        reviewStatus: 'PENDING_REVIEW',
        validationStatus: 'REQUIRES_REVIEW',
        rightsReviewStatus: 'PENDING',
        reviewNote: null,
        reviewedById: null,
        reviewedAt: null,
        validatedAt: null,
        publishedAt: null,
        updatedAt: new Date(),
      },
      include: {
        tags: { include: { tag: true } },
        testCases: { orderBy: { position: 'asc' } },
      },
    });

    // Create new version snapshot
    const lastVersion = existing.versions[0]?.version || 0;
    await tx.codingQuestionVersion.create({
      data: {
        questionId: id,
        version: lastVersion + 1,
        snapshot: buildSnapshot(updated),
        status: updated.status,
      },
    });

    await tx.codingQuestion.update({
      where: { id },
      data: { currentVersion: lastVersion + 1 },
    });

    return actor.role === 'ADMIN' ? serializeQuestion(updated) : serializeFacultyQuestion(updated);
  }, { isolationLevel: 'Serializable' });
}

async function publishQuestion(actor, id) {
  requireAdmin(actor);
  uuid.parse(id);

  return prisma.$transaction(async (tx) => {
    const question = await tx.codingQuestion.findUnique({
      where: { id },
      include: { testCases: true },
    });
    if (!question) throw httpError(404, 'Coding question not found.');
    if (question.status === 'PUBLISHED') throw httpError(409, 'Question is already published.');
    if (question.status === 'ARCHIVED') throw httpError(409, 'Cannot publish an archived question.');
    if (
      question.reviewStatus !== 'APPROVED'
      || question.rightsReviewStatus !== 'APPROVED'
      || !['PASSED', 'VALIDATED'].includes(question.validationStatus)
    ) {
      throw httpError(409, 'Question review, technical validation, and redistribution rights approval are required before publishing.');
    }

    const hasSample = question.testCases.some((tc) => tc.isSample);
    const hasHidden = question.testCases.some((tc) => !tc.isSample);
    if (!hasSample || !hasHidden) {
      throw httpError(422, 'Question must have at least one sample and one hidden test case before publishing.');
    }

    const updated = await tx.codingQuestion.update({
      where: { id },
      data: { status: 'PUBLISHED', publishedAt: new Date() },
    });

    await tx.codingQuestionVersion.updateMany({
      where: { questionId: id, version: updated.currentVersion },
      data: { status: 'PUBLISHED' },
    });

    return serializeQuestion(updated);
  }, { isolationLevel: 'Serializable' });
}

async function reviewQuestion(actor, id, payload) {
  requireAdmin(actor);
  uuid.parse(id);
  const review = reviewQuestionSchema.parse(payload);

  return prisma.$transaction(async (tx) => {
    const question = await tx.codingQuestion.findUnique({ where: { id } });
    if (!question) throw httpError(404, 'Coding question not found.');
    if (question.status === 'ARCHIVED') throw httpError(409, 'Archived questions cannot be reviewed.');

    const updated = await tx.codingQuestion.update({
      where: { id },
      data: review.action === 'APPROVE'
        ? {
          reviewStatus: 'APPROVED',
          reviewNote: review.reviewNote || null,
          reviewedById: actor.id,
          reviewedAt: new Date(),
        }
        : {
          reviewStatus: 'REJECTED',
          reviewNote: review.reviewNote || null,
          reviewedById: actor.id,
          reviewedAt: new Date(),
          status: 'DRAFT',
        },
    });
    return serializeQuestion(updated);
  }, { isolationLevel: 'Serializable' });
}

async function reviewQuestionRights(actor, id, payload) {
  requireAdmin(actor);
  uuid.parse(id);
  const review = rightsReviewSchema.parse(payload);
  return prisma.$transaction(async (tx) => {
    const question = await tx.codingQuestion.findUnique({ where: { id } });
    if (!question) throw httpError(404, 'Coding question not found.');
    if (question.status === 'ARCHIVED') throw httpError(409, 'Archived questions cannot have rights reviewed.');

    const updated = await tx.codingQuestion.update({
      where: { id },
      data: { rightsReviewStatus: review.status },
    });
    return serializeQuestion(updated);
  }, { isolationLevel: 'Serializable' });
}

async function validateQuestion(actor, id, payload = {}) {
  requireAdmin(actor);
  uuid.parse(id);
  const request = validateQuestionSchema.parse(payload);

  return prisma.$transaction(async (tx) => {
    const question = await tx.codingQuestion.findUnique({
      where: { id },
      include: {
        testCases: { orderBy: { position: 'asc' } },
      },
    });
    if (!question) throw httpError(404, 'Coding question not found.');
    if (question.status === 'ARCHIVED') throw httpError(409, 'Archived questions cannot be validated.');

    const errors = [];
    if (typeof question.title !== 'string' || question.title.trim().length < 3) errors.push('A title of at least 3 characters is required.');
    if (typeof question.statement !== 'string' || question.statement.trim().length < 20) errors.push('A problem statement of at least 20 characters is required.');
    if (!Array.isArray(question.supportedLanguages) || question.supportedLanguages.length === 0) errors.push('At least one supported language is required.');
    else if (question.supportedLanguages.some((language) => !SUPPORTED_LANGUAGES.includes(String(language).trim().toLowerCase()))) errors.push('Unsupported languages must be removed before this question can be validated.');
    if (question.referenceLanguage && !SUPPORTED_LANGUAGES.includes(String(question.referenceLanguage).trim().toLowerCase())) errors.push('The reference solution language is not supported.');
    if (!Number.isInteger(question.timeLimitMs) || question.timeLimitMs < 100 || question.timeLimitMs > 30000) errors.push('The time limit is outside the supported range.');
    if (!Number.isInteger(question.memoryLimitKb) || question.memoryLimitKb < 16384 || question.memoryLimitKb > 2097152) errors.push('The memory limit is outside the supported range.');
    if (!(question.testCases || []).some((testCase) => testCase.isSample)) errors.push('At least one public sample test case is required.');
    if (!(question.testCases || []).some((testCase) => !testCase.isSample)) errors.push('At least one hidden test case is required.');
    for (const [index, testCase] of (question.testCases || []).entries()) {
      if (typeof testCase.input !== 'string' || typeof testCase.expectedOutput !== 'string') {
        errors.push(`Test case ${index + 1} must have string input and expected output.`);
      }
      if (testCase.input?.length > 100000 || testCase.expectedOutput?.length > 100000) {
        errors.push(`Test case ${index + 1} exceeds the supported content size.`);
      }
    }
    if (question.comparisonMode === 'CUSTOM_CHECKER' && !question.checkerConfig) errors.push('Custom checker configuration is required for CUSTOM_CHECKER questions.');

    const warnings = Array.isArray(question.reviewWarnings) ? question.reviewWarnings : [];
    if (warnings.length && !request.acceptWarnings) {
      errors.push('Review warnings require explicit Admin acknowledgement before technical validation can pass.');
    }

    if (errors.length) {
      await tx.codingQuestion.update({ where: { id }, data: { validationStatus: 'REQUIRES_REVIEW', validatedAt: null } });
      await tx.codingQuestionVersion.updateMany({
        where: { questionId: id, version: question.currentVersion },
        data: { validatedAt: null },
      });
      return { valid: false, validationStatus: 'REQUIRES_REVIEW', errors, warnings };
    }

    const validatedAt = new Date();
    const updated = await tx.codingQuestion.update({
      where: { id },
      data: { validationStatus: 'PASSED', validatedAt },
    });
    await tx.codingQuestionVersion.updateMany({
      where: { questionId: id, version: question.currentVersion },
      data: { validatedAt },
    });
    return { valid: true, validationStatus: updated.validationStatus, errors: [], warnings };
  }, { isolationLevel: 'Serializable' });
}

async function archiveQuestion(actor, id) {
  requireAdmin(actor);
  uuid.parse(id);

  const question = await prisma.codingQuestion.findUnique({ where: { id } });
  if (!question) throw httpError(404, 'Coding question not found.');

  const updated = await prisma.codingQuestion.update({
    where: { id },
    data: { status: 'ARCHIVED', archivedAt: new Date() },
  });
  return serializeQuestion(updated);
}

async function restoreQuestion(actor, id) {
  requireAdmin(actor);
  uuid.parse(id);

  const question = await prisma.codingQuestion.findUnique({ where: { id } });
  if (!question) throw httpError(404, 'Coding question not found.');
  if (question.status !== 'ARCHIVED') throw httpError(409, 'Only archived questions can be restored.');

  const updated = await prisma.codingQuestion.update({
    where: { id },
    data: { status: 'DRAFT', archivedAt: null },
  });
  return serializeQuestion(updated);
}

async function importQuestions(actor, records, sourceId) {
  requireAdmin(actor);

  const input = z.array(z.unknown()).min(1).max(500).parse(records);
  if (sourceId) uuid.parse(sourceId);
  const importJob = await prisma.codingImportJob.create({
    data: {
      sourceId: sourceId || null,
      createdById: actor.id,
      fileName: 'Coding Question Bank API batch',
      format: 'JSON',
      status: 'VALIDATING',
      totalRecords: input.length,
      summary: { source: 'admin-api' },
    },
    select: { id: true },
  });
  const results = [];
  let importedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (let index = 0; index < input.length; index += 1) {
    const parsed = importRecordSchema.safeParse(input[index]);
    if (!parsed.success) {
      failedCount += 1;
      results.push({
        index,
        status: 'REJECTED',
        errors: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      });
      continue;
    }

    const record = parsed.data;

    try {
      const result = await prisma.$transaction(async (tx) => {
        // Duplicate detection
        const duplicate = await tx.codingQuestion.findFirst({
          where: {
            OR: [
              { slug: record.slug },
              ...(record.externalId ? [{ externalId: record.externalId }] : []),
            ],
          },
          select: { id: true, slug: true },
        });

        if (duplicate) {
          return { status: 'DUPLICATE', questionId: duplicate.id };
        }

        // Resolve or create source
        let resolvedSourceId = sourceId || null;
        if (!resolvedSourceId && record.sourceName) {
          const source = await tx.codingQuestionSource.upsert({
            where: { name: record.sourceName },
            create: {
              name: record.sourceName,
              url: record.sourceUrl,
              license: record.license,
              kind: 'LICENSED_DATASET',
            },
            update: {},
            select: { id: true },
          });
          resolvedSourceId = source.id;
        }

        const tagRecords = await ensureTagsExist(tx, record.tags);

        const question = await tx.codingQuestion.create({
          data: {
            slug: record.slug,
            title: record.title,
            difficulty: record.difficulty,
            statement: record.statement,
            inputFormat: record.inputFormat,
            outputFormat: record.outputFormat,
            constraints: record.constraints,
            hints: record.hints,
            editorial: record.editorial,
            referenceSolution: record.referenceSolution,
            referenceLanguage: record.referenceLanguage,
            timeLimitMs: record.timeLimitMs,
            memoryLimitKb: record.memoryLimitKb,
            supportedLanguages: record.supportedLanguages,
            comparisonMode: record.comparisonMode,
            externalId: record.externalId,
            license: record.license,
            attribution: record.attribution,
            authorName: record.authorName,
            sourceId: resolvedSourceId,
            importBatchId: importJob.id,
            createdById: actor.id,
            questionOrigin: 'IMPORTED',
            status: 'DRAFT',
            reviewStatus: 'PENDING_REVIEW',
            validationStatus: 'REQUIRES_REVIEW',
            rightsReviewStatus: 'PENDING',
            validatedAt: null,
            tags: { create: tagRecords.map((t) => ({ tagId: t.id })) },
            testCases: {
              create: record.testCases.map((tc, idx) => ({
                position: idx + 1,
                input: tc.input,
                expectedOutput: tc.expectedOutput,
                isSample: tc.isSample,
                weight: tc.weight,
                groupName: tc.groupName,
              })),
            },
          },
          include: { testCases: { orderBy: { position: 'asc' } } },
        });

        await tx.codingQuestionVersion.create({
          data: {
            questionId: question.id,
            version: 1,
            snapshot: buildSnapshot(question),
            status: 'DRAFT',
          },
        });

        return { status: 'IMPORTED', questionId: question.id };
      }, { isolationLevel: 'Serializable' });

      if (result.status === 'DUPLICATE') {
        skippedCount += 1;
      } else {
        importedCount += 1;
      }
      results.push({ index, ...result });
    } catch (error) {
      failedCount += 1;
      results.push({ index, status: 'FAILED', errors: [{ message: error.message }] });
    }
  }

  const errors = results.filter((result) => ['REJECTED', 'FAILED'].includes(result.status));
  const systemFailures = results.filter((result) => result.status === 'FAILED').length;
  await prisma.codingImportJob.update({
    where: { id: importJob.id },
    data: {
      status: systemFailures ? 'FAILED' : 'COMPLETED',
      importedCount,
      skippedCount,
      failedCount,
      errors,
      summary: {
        source: 'admin-api',
        importedCount,
        skippedCount,
        rejectedCount: results.filter((result) => result.status === 'REJECTED').length,
        systemFailureCount: systemFailures,
      },
      completedAt: new Date(),
    },
  });

  return {
    total: input.length,
    importJobId: importJob.id,
    importedCount,
    skippedCount,
    failedCount,
    results,
  };
}

async function getImportHistory(actor, filters = {}) {
  requireAdmin(actor);
  const page = Math.max(Number(filters.page || 1), 1);
  const limit = Math.min(Math.max(Number(filters.limit || 20), 1), 50);

  const [items, total] = await Promise.all([
    prisma.codingImportJob.findMany({
      orderBy: { startedAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        source: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true } },
        questions: {
          orderBy: { title: 'asc' },
          take: 10,
          select: { id: true, title: true, status: true, questionOrigin: true },
        },
        _count: { select: { questions: true } },
      },
    }),
    prisma.codingImportJob.count(),
  ]);

  return { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function getFacets(actor) {
  requireAdminOrFaculty(actor);

  const questionFilter = actor.role === 'ADMIN' ? {} : facultyQuestionVisibility(actor);

  const [tags, sources, platformRecords] = await Promise.all([
    prisma.codingQuestionTag.findMany({
      where: { questions: { some: { question: questionFilter } } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, slug: true },
    }),
    prisma.codingQuestionSource.findMany({
      where: actor.role === 'ADMIN' ? undefined : { questions: { some: questionFilter } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, license: true, url: true, kind: true, datasetVersion: true },
    }),
    prisma.codingQuestion.findMany({
      where: { ...questionFilter, sourcePlatform: { not: null } },
      distinct: ['sourcePlatform'],
      orderBy: { sourcePlatform: 'asc' },
      select: { sourcePlatform: true },
    }),
  ]);

  return {
    tags,
    sources,
    platforms: platformRecords.map((record) => record.sourcePlatform).filter(Boolean),
    languages: SUPPORTED_LANGUAGES,
  };
}

async function getQuestionStats(actor, id) {
  requireAdmin(actor);
  uuid.parse(id);

  const question = await prisma.codingQuestion.findUnique({
    where: { id },
    include: {
      _count: { select: { testCases: true, versions: true, problems: true } },
    },
  });
  if (!question) throw httpError(404, 'Coding question not found.');

  const groupedTests = await prisma.codingQuestionTestCase.groupBy({
    by: ['isSample'],
    where: { questionId: id },
    _count: { _all: true },
  });
  const sampleCount = groupedTests.find((row) => row.isSample)?._count._all || 0;
  const hiddenCount = groupedTests.find((row) => !row.isSample)?._count._all || 0;

  return {
    id: question.id,
    title: question.title,
    status: question.status,
    usageCount: question.usageCount,
    totalTestCases: question._count.testCases,
    sampleTestCases: sampleCount,
    hiddenTestCases: hiddenCount,
    versions: question._count.versions,
    contestUsages: question._count.problems,
  };
}

async function getQuestionBankStats(actor) {
  requireAdminOrFaculty(actor);
  const visible = actor.role === 'ADMIN'
    ? {}
    : {
      status: { in: ['READY', 'PUBLISHED'] },
      reviewStatus: 'APPROVED',
      rightsReviewStatus: 'APPROVED',
      validationStatus: { in: ['PASSED', 'VALIDATED'] },
    };
  const [total, origins, difficulties, publicationStatuses, reviews] = await Promise.all([
    prisma.codingQuestion.count({ where: visible }),
    prisma.codingQuestion.groupBy({ by: ['questionOrigin'], where: visible, _count: { _all: true } }),
    prisma.codingQuestion.groupBy({ by: ['difficulty'], where: visible, _count: { _all: true } }),
    prisma.codingQuestion.groupBy({ by: ['status'], where: visible, _count: { _all: true } }),
    prisma.codingQuestion.groupBy({ by: ['reviewStatus'], where: visible, _count: { _all: true } }),
  ]);
  const counts = (rows, key) => Object.fromEntries(rows.map((row) => [row[key], row._count._all]));
  const originCounts = counts(origins, 'questionOrigin');
  const difficultyCounts = counts(difficulties, 'difficulty');
  const statusCounts = counts(publicationStatuses, 'status');
  const reviewCounts = counts(reviews, 'reviewStatus');
  return {
    total,
    imported: originCounts.IMPORTED || 0,
    manual: originCounts.MANUAL || 0,
    easy: difficultyCounts.EASY || 0,
    medium: difficultyCounts.MEDIUM || 0,
    hard: difficultyCounts.HARD || 0,
    unrated: difficultyCounts.UNRATED || 0,
    pendingReview: reviewCounts.PENDING_REVIEW || 0,
    published: statusCounts.PUBLISHED || 0,
  };
}

async function listSources(actor) {
  requireAdminOrFaculty(actor);
  return prisma.codingQuestionSource.findMany({
    where: actor.role === 'ADMIN' ? undefined : {
      questions: { some: facultyQuestionVisibility(actor) },
    },
    orderBy: { name: 'asc' },
    ...(actor.role === 'ADMIN' ? { include: { _count: { select: { questions: true, importJobs: true } } } } : {}),
  });
}

async function createSource(actor, payload) {
  requireAdmin(actor);
  const schema = z.object({
    name: z.string().trim().min(1).max(180),
    url: z.string().url().max(500).optional(),
    license: z.string().max(180).optional(),
    attribution: z.string().max(10000).optional(),
    datasetVersion: z.string().max(80).optional(),
    kind: z.enum(['ORIGINAL', 'LICENSED_DATASET', 'EXTERNAL_METADATA']).default('ORIGINAL'),
  }).strict();

  const validated = schema.parse(payload);
  if (validated.url && !['http:', 'https:'].includes(new URL(validated.url).protocol)) {
    throw httpError(422, 'Source URL must use HTTP or HTTPS.');
  }
  return prisma.codingQuestionSource.create({ data: validated });
}

function buildSnapshot(question) {
  return {
    title: question.title,
    slug: question.slug,
    difficulty: question.difficulty,
    statement: question.statement,
    inputFormat: question.inputFormat,
    outputFormat: question.outputFormat,
    constraints: question.constraints,
    timeLimitMs: question.timeLimitMs,
    memoryLimitKb: question.memoryLimitKb,
    supportedLanguages: question.supportedLanguages,
    comparisonMode: question.comparisonMode,
    checkerConfig: question.checkerConfig,
    editorial: question.editorial,
    referenceSolution: question.referenceSolution,
    referenceLanguage: question.referenceLanguage,
    sourceId: question.sourceId,
    externalId: question.externalId,
    license: question.license,
    attribution: question.attribution,
    authorName: question.authorName,
    tags: (question.tags || []).map((link) => (
      typeof link === 'string' ? link : link.tag?.name || link.name || ''
    )).filter(Boolean).sort(),
    testCases: (question.testCases || []).map((testCase, index) => ({
      position: testCase.position || index + 1,
      groupName: testCase.groupName || null,
      input: testCase.input,
      expectedOutput: testCase.expectedOutput,
      isSample: testCase.isSample,
      weight: testCase.weight == null ? 1 : Number(testCase.weight),
    })),
  };
}

function serializeBigInts(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(serializeBigInts);
  if (!value || typeof value !== 'object') return value;

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, serializeBigInts(item)]),
  );
}

function serializeQuestion(question) {
  const serialized = serializeBigInts(question);
  return {
    ...serialized,
    tags: (serialized.tags || []).map((link) => link.tag || link),
  };
}

module.exports = {
  listQuestions,
  getQuestion,
  createQuestion,
  updateQuestion,
  publishQuestion,
  reviewQuestion,
  reviewQuestionRights,
  validateQuestion,
  archiveQuestion,
  restoreQuestion,
  importQuestions,
  getImportHistory,
  getFacets,
  getQuestionStats,
  getQuestionBankStats,
  listSources,
  createSource,
  buildSnapshot,
  serializeQuestion,
  createQuestionSchema,
  importRecordSchema,
  SUPPORTED_LANGUAGES,
};
