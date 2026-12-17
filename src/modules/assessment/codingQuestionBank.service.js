const prisma = require('../../config/database');
const { z } = require('zod');
const { httpError } = require('./assessment.access');

const uuid = z.string().uuid();

const SUPPORTED_LANGUAGES = ['c', 'cpp', 'java', 'python', 'javascript', 'csharp', 'go'];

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
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD']),
  statement: z.string().trim().min(20).max(100000),
  inputFormat: z.string().trim().max(20000).default(''),
  outputFormat: z.string().trim().max(20000).default(''),
  constraints: z.string().trim().max(20000).default(''),
  hints: z.array(z.string().max(5000)).default([]),
  editorial: z.string().max(100000).optional(),
  referenceSolution: z.string().max(100000).optional(),
  referenceLanguage: z.string().max(40).optional(),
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

const createQuestionSchema = createQuestionSchemaBase.superRefine((q, ctx) => {
  if (q.testCases.length > 0 && !q.testCases.some((tc) => !tc.isSample)) {
    ctx.addIssue({ code: 'custom', path: ['testCases'], message: 'At least one hidden test case is required when test cases are provided.' });
  }
});

const updateQuestionSchema = createQuestionSchemaBase.partial().omit({ slug: true }).refine(
  (v) => Object.keys(v).length > 0,
  'Provide at least one field to update.',
);

const importRecordSchema = z.object({
  title: z.string().trim().min(3).max(200),
  slug: z.string().trim().min(2).max(220).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD']),
  statement: z.string().trim().min(20).max(100000),
  inputFormat: z.string().trim().max(20000).default(''),
  outputFormat: z.string().trim().max(20000).default(''),
  constraints: z.string().trim().max(20000).default(''),
  hints: z.array(z.string().max(5000)).default([]),
  editorial: z.string().max(100000).optional(),
  referenceSolution: z.string().max(100000).optional(),
  referenceLanguage: z.string().max(40).optional(),
  timeLimitMs: z.number().int().min(100).max(30000).default(2000),
  memoryLimitKb: z.number().int().min(16384).max(2097152).default(262144),
  supportedLanguages: z.array(z.string()).min(1),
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
  const limit = Math.min(Math.max(Number(filters.limit || 20), 1), 100);
  const search = String(filters.search || '').trim();

  const where = {};

  if (actor.role !== 'ADMIN') {
    where.status = { in: ['READY', 'PUBLISHED'] };
  } else if (filters.status) {
    where.status = String(filters.status);
  }

  if (filters.difficulty) where.difficulty = String(filters.difficulty);

  if (filters.language) {
    where.supportedLanguages = { has: String(filters.language).toLowerCase() };
  }

  if (filters.sourceId) {
    uuid.parse(filters.sourceId);
    where.sourceId = filters.sourceId;
  }

  if (filters.tag) {
    where.tags = {
      some: { tag: { slug: String(filters.tag).toLowerCase() } },
    };
  }

  if (filters.category) {
    where.OR = [
      ...(where.OR || []),
      { tags: { some: { tag: { name: { equals: String(filters.category), mode: 'insensitive' } } } } },
      { tags: { some: { tag: { slug: String(filters.category).toLowerCase() } } } },
    ];
  }

  if (actor.role !== 'ADMIN') where.createdById = actor.id;
  if (filters.sourceKind === 'AI') where.aiGeneratedFrom = { isNot: null };
  if (filters.sourceKind === 'MANUAL') where.aiGeneratedFrom = { is: null };

  if (search) {
    where.OR = [
      ...(where.OR || []),
      { title: { contains: search, mode: 'insensitive' } },
      { slug: { contains: search, mode: 'insensitive' } },
      { externalId: { contains: search, mode: 'insensitive' } },
      { statement: { contains: search, mode: 'insensitive' } },
      { tags: { some: { tag: { name: { contains: search, mode: 'insensitive' } } } } },
    ];
  }

  const [items, total] = await Promise.all([
    prisma.codingQuestion.findMany({
      where,
      orderBy: [{ usageCount: 'desc' }, { title: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
      include: {
        tags: { include: { tag: { select: { id: true, name: true, slug: true } } } },
        source: { select: { id: true, name: true, license: true } },
        _count: { select: { testCases: true, versions: true } },
      },
    }),
    prisma.codingQuestion.count({ where }),
  ]);

  return {
    items: items.map(serializeQuestion),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

async function getQuestion(actor, id) {
  uuid.parse(id);
  requireAdminOrFaculty(actor);

  const question = await prisma.codingQuestion.findUnique({
    where: { id },
    include: {
      tags: { include: { tag: { select: { id: true, name: true, slug: true } } } },
      source: { select: { id: true, name: true, license: true, attribution: true } },
      testCases: { orderBy: { position: 'asc' } },
      versions: { orderBy: { version: 'desc' }, take: 10 },
      _count: { select: { problems: true } },
    },
  });

  if (!question) throw httpError(404, 'Coding question not found.');
  if (actor.role !== 'ADMIN' && (question.createdById !== actor.id || !['READY', 'PUBLISHED'].includes(question.status))) {
    throw httpError(404, 'Coding question not found.');
  }

  const result = serializeQuestion(question);

  // Faculty only sees sample test cases without expected output
  if (actor.role !== 'ADMIN') {
    result.testCases = question.testCases
      .filter((tc) => tc.isSample)
      .map(({ expectedOutput: _eo, ...tc }) => tc);
    result.referenceSolution = undefined;
    result.editorial = undefined;
  } else {
    result.testCases = question.testCases;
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
        status: actor.role === 'ADMIN' ? 'DRAFT' : 'READY',
        validatedAt: actor.role === 'ADMIN' ? undefined : new Date(),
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

    return serializeQuestion(question);
  }, { isolationLevel: 'Serializable' });
}

async function updateQuestion(actor, id, payload) {
  requireAdmin(actor);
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
      data: { ...updateData, updatedAt: new Date() },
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

    return serializeQuestion(updated);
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

    const hasSample = question.testCases.some((tc) => tc.isSample);
    const hasHidden = question.testCases.some((tc) => !tc.isSample);
    if (!hasSample || !hasHidden) {
      throw httpError(422, 'Question must have at least one sample and one hidden test case before publishing.');
    }

    const updated = await tx.codingQuestion.update({
      where: { id },
      data: { status: 'PUBLISHED', publishedAt: new Date(), validatedAt: new Date() },
    });

    await tx.codingQuestionVersion.updateMany({
      where: { questionId: id, version: updated.currentVersion },
      data: { status: 'PUBLISHED', validatedAt: new Date() },
    });

    return updated;
  }, { isolationLevel: 'Serializable' });
}

async function archiveQuestion(actor, id) {
  requireAdmin(actor);
  uuid.parse(id);

  const question = await prisma.codingQuestion.findUnique({ where: { id } });
  if (!question) throw httpError(404, 'Coding question not found.');

  return prisma.codingQuestion.update({
    where: { id },
    data: { status: 'ARCHIVED', archivedAt: new Date() },
  });
}

async function restoreQuestion(actor, id) {
  requireAdmin(actor);
  uuid.parse(id);

  const question = await prisma.codingQuestion.findUnique({ where: { id } });
  if (!question) throw httpError(404, 'Coding question not found.');
  if (question.status !== 'ARCHIVED') throw httpError(409, 'Only archived questions can be restored.');

  return prisma.codingQuestion.update({
    where: { id },
    data: { status: 'DRAFT', archivedAt: null },
  });
}

async function importQuestions(actor, records, sourceId) {
  requireAdmin(actor);

  const input = z.array(z.unknown()).min(1).max(500).parse(records);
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
            createdById: actor.id,
            status: 'READY',
            validatedAt: new Date(),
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
            status: 'READY',
            validatedAt: new Date(),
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

  return {
    total: input.length,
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
      include: { source: { select: { id: true, name: true } }, createdBy: { select: { id: true, name: true } } },
    }),
    prisma.codingImportJob.count(),
  ]);

  return { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function getFacets(actor) {
  requireAdminOrFaculty(actor);

  const statusFilter = actor.role === 'ADMIN' ? {} : { status: { in: ['READY', 'PUBLISHED'] } };

  const [tags, sources] = await Promise.all([
    prisma.codingQuestionTag.findMany({
      where: { questions: { some: { question: statusFilter } } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, slug: true },
    }),
    prisma.codingQuestionSource.findMany({
      where: { questions: { some: statusFilter } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, license: true },
    }),
  ]);

  return { tags, sources, languages: SUPPORTED_LANGUAGES };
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

  const sampleCount = await prisma.codingQuestionTestCase.count({ where: { questionId: id, isSample: true } });
  const hiddenCount = await prisma.codingQuestionTestCase.count({ where: { questionId: id, isSample: false } });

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

async function listSources(actor) {
  requireAdminOrFaculty(actor);
  return prisma.codingQuestionSource.findMany({ orderBy: { name: 'asc' } });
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
  return prisma.codingQuestionSource.create({ data: validated });
}

function buildSnapshot(question) {
  return {
    title: question.title,
    difficulty: question.difficulty,
    statement: question.statement,
    inputFormat: question.inputFormat,
    outputFormat: question.outputFormat,
    constraints: question.constraints,
    timeLimitMs: question.timeLimitMs,
    memoryLimitKb: question.memoryLimitKb,
    supportedLanguages: question.supportedLanguages,
    comparisonMode: question.comparisonMode,
  };
}

function serializeQuestion(question) {
  return {
    ...question,
    tags: (question.tags || []).map((link) => link.tag || link),
  };
}

module.exports = {
  listQuestions,
  getQuestion,
  createQuestion,
  updateQuestion,
  publishQuestion,
  archiveQuestion,
  restoreQuestion,
  importQuestions,
  getImportHistory,
  getFacets,
  getQuestionStats,
  listSources,
  createSource,
  buildSnapshot,
  serializeQuestion,
  createQuestionSchema,
  importRecordSchema,
  SUPPORTED_LANGUAGES,
};
