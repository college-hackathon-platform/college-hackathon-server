'use strict';

const { z } = require('zod');

const supportedTypes = ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE', 'SHORT_ANSWER', 'DESCRIPTIVE'];
const difficultyValues = ['EASY', 'MEDIUM', 'HARD'];
const typeCountSchema = z.object({
  SINGLE_CHOICE: z.number().int().min(0).optional(),
  MULTIPLE_CHOICE: z.number().int().min(0).optional(),
  TRUE_FALSE: z.number().int().min(0).optional(),
  SHORT_ANSWER: z.number().int().min(0).optional(),
  DESCRIPTIVE: z.number().int().min(0).optional(),
}).strict();
const difficultyCountSchema = z.object({
  EASY: z.number().int().min(0).optional(),
  MEDIUM: z.number().int().min(0).optional(),
  HARD: z.number().int().min(0).optional(),
}).strict().refine((distribution) => Object.values(distribution).some((count) => (count || 0) > 0), {
  message: 'At least one difficulty count must be greater than zero.',
});

const academicContextSchema = z.object({
  subject: z.string().trim().min(1).max(180),
  topic: z.string().trim().min(1).max(180).optional(),
  subtopics: z.array(z.string().trim().min(1).max(180)).max(50).default([]),
  educationLevel: z.string().trim().max(100).optional(),
  course: z.string().trim().max(120).optional(),
  semesterOrYear: z.string().trim().max(60).optional(),
  language: z.string().trim().min(2).max(35).default('English'),
}).strict();

const generationConfigurationSchema = z.object({
  requestedCount: z.number().int().min(1).max(200),
  academicContext: academicContextSchema,
  typeDistribution: typeCountSchema,
  difficultyDistribution: difficultyCountSchema.optional(),
  difficulty: z.enum(difficultyValues).optional(),
  marksPerQuestion: z.number().finite().gt(0).max(999.99),
  totalMarks: z.number().finite().gt(0).max(999.99).optional(),
  explanationsRequired: z.boolean().default(true),
  tagsRequired: z.boolean().default(true),
  instructions: z.string().trim().max(5000).optional(),
}).strict().superRefine((value, context) => {
  const typeTotal = supportedTypes.reduce((sum, type) => sum + (value.typeDistribution[type] || 0), 0);
  if (typeTotal !== value.requestedCount) {
    context.addIssue({ code: 'custom', path: ['typeDistribution'], message: 'Question type counts must add up to requestedCount.' });
  }
  const hasDifficultyDistribution = value.difficultyDistribution !== undefined;
  if (hasDifficultyDistribution) {
    const difficultyTotal = difficultyValues.reduce((sum, difficulty) => sum + (value.difficultyDistribution[difficulty] || 0), 0);
    if (difficultyTotal !== value.requestedCount) {
      context.addIssue({ code: 'custom', path: ['difficultyDistribution'], message: 'Difficulty counts must add up to requestedCount.' });
    }
  }
  if (value.totalMarks !== undefined
    && Math.abs(value.totalMarks - (value.requestedCount * value.marksPerQuestion)) > 0.009) {
    context.addIssue({ code: 'custom', path: ['totalMarks'], message: 'totalMarks must match requestedCount multiplied by marksPerQuestion.' });
  }
});

const generationRequestSchema = z.object({
  requirements: generationConfigurationSchema.optional(),
  naturalLanguageRequest: z.string().trim().min(10).max(8000).optional(),
  requestedCount: z.number().int().min(1).max(200).optional(),
  targetAssessmentId: z.string().uuid().optional(),
  targetQuestionBankId: z.string().uuid().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
}).strict().superRefine((value, context) => {
  if (!value.requirements && !value.naturalLanguageRequest) {
    context.addIssue({ code: 'custom', path: ['requirements'], message: 'Provide structured requirements or a natural-language request.' });
  }
  if (value.requirements && value.requestedCount !== undefined
    && value.requirements.requestedCount !== value.requestedCount) {
    context.addIssue({ code: 'custom', path: ['requestedCount'], message: 'requestedCount must match requirements.requestedCount.' });
  }
});

function deriveRequirementsFromNaturalLanguage(request, limits = {}) {
  const countMatch = request.match(/\b(?:generate|create|make)\s+(\d{1,3})\b/i)
    || request.match(/\b(\d{1,3})\s+(?:questions?|items?)\b/i);
  const requestedCount = Number(countMatch?.[1] || 0);
  if (!requestedCount || requestedCount > (limits.maxQuestionsPerBatch || 50)) {
    const error = new Error('Include a question count within the configured per-batch limit, or provide structured requirements.');
    error.statusCode = 422;
    throw error;
  }
  const difficultyMatch = request.match(/\b(easy|medium|hard)\b/i);
  const difficulty = (difficultyMatch?.[1] || 'MEDIUM').toUpperCase();
  const typeDistribution = Object.fromEntries(supportedTypes.map((type) => [type, 0]));
  const typeMatchers = [
    ['SINGLE_CHOICE', /single[ -]choice(?: questions?)?/i],
    ['MULTIPLE_CHOICE', /(?:multiple[ -]choice|multi[ -]select|multiple[ -]correct(?: answers?))(?: questions?)?/i],
    ['TRUE_FALSE', /true[ /-]false(?: questions?)?/i],
    ['SHORT_ANSWER', /short[ -]answer(?: questions?)?/i],
    ['DESCRIPTIVE', /(?:descriptive|essay)(?: questions?)?/i],
  ];
  let explicitCount = 0;
  for (const [type, matcher] of typeMatchers) {
    const match = request.match(new RegExp(`(\\d{1,3})\\s+${matcher.source}`, 'i'));
    if (match) {
      typeDistribution[type] = Number(match[1]);
      explicitCount += typeDistribution[type];
    }
  }
  if (!explicitCount) {
    typeDistribution.SINGLE_CHOICE = requestedCount;
  } else if (explicitCount > requestedCount) {
    const error = new Error('Question type counts found in the natural-language request exceed its requested count.');
    error.statusCode = 422;
    throw error;
  } else {
    // Distribute any remaining unspecified questions to the default type.
    typeDistribution.SINGLE_CHOICE += requestedCount - explicitCount;
  }
  const subject = request.match(/\b(?:for|in|about)\s+([A-Za-z][A-Za-z0-9 &+#.-]{1,80})/i)?.[1]?.trim() || 'General subject';
  const topic = request.match(/\bcovering\s+([^.;]{1,300})/i)?.[1]?.trim();
  const marks = Number(request.match(/\b(\d+(?:\.\d+)?)\s+marks?\b/i)?.[1] || 1);
  return generationConfigurationSchema.parse({
    requestedCount,
    academicContext: { subject: subject.slice(0, 180), ...(topic ? { topic: topic.slice(0, 180) } : {}), language: 'English' },
    typeDistribution,
    difficulty,
    marksPerQuestion: marks,
    explanationsRequired: /explanation/i.test(request),
    tagsRequired: true,
    instructions: request,
  });
}

const listGenerationsSchema = z.object({
  status: z.enum(['PENDING', 'GENERATING', 'GENERATED', 'PARTIAL', 'FAILED', 'CANCELLED']).optional(),
  targetModule: z.enum(['ASSESSMENT', 'CODING_ARENA']).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();

module.exports = {
  deriveRequirementsFromNaturalLanguage,
  generationConfigurationSchema,
  generationRequestSchema,
  listGenerationsSchema,
  supportedTypes,
};
