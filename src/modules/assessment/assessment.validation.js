const { z } = require('zod');

const assessmentStatuses = z.enum(['DRAFT', 'PUBLISHED', 'PAUSED', 'ARCHIVED']);
const enrollmentPolicies = z.enum(['VOLUNTARY', 'MANDATORY', 'INVITATION', 'EVENT_REGISTRATION']);
const resultVisibilities = z.enum(['IMMEDIATE', 'AFTER_CLOSE', 'AFTER_RELEASE']);
const objectiveGradingPolicies = z.enum(['EXACT_MATCH']);
const unansweredAnswerPolicies = z.enum(['ZERO_SCORE']);
const scoreRoundingModes = z.enum(['HALF_UP', 'HALF_EVEN', 'TOWARD_ZERO']);
const eventIdSchema = z.string().uuid('Invalid event ID.');
const assessmentIdSchema = z.string().uuid('Invalid assessment ID.');

const isoDate = z.string()
  .datetime({ offset: true, message: 'Date must be a valid ISO 8601 timestamp with timezone.' })
  .transform((value) => new Date(value));
const optionalDate = z.union([isoDate, z.literal(null)]).optional();
const passingScore = z.number()
  .finite()
  .min(0, 'Passing score cannot be negative.')
  .max(999999.99, 'Passing score exceeds the supported range.')
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-8, 'Passing score supports at most two decimal places.');
const totalMarks = passingScore.refine((value) => value > 0, 'Total marks must be greater than zero.');

function validateSchedule(value, context) {
  if (value.opensAt instanceof Date && value.closesAt instanceof Date && value.closesAt <= value.opensAt) {
    context.addIssue({
      code: 'custom',
      path: ['closesAt'],
      message: 'Assessment close time must be after its open time.',
    });
  }
}

const createAssessmentSchema = z.object({
  assignmentId: z.string().uuid().optional(),
  title: z.string().trim().min(3, 'Title must be at least 3 characters.').max(180, 'Title is too long.'),
  instructions: z.string().trim().max(20000, 'Instructions are too long.').optional().default(''),
  eventId: eventIdSchema.nullable().optional(),
  enrollmentPolicy: enrollmentPolicies.optional().default('VOLUNTARY'),
  opensAt: optionalDate,
  closesAt: optionalDate,
  durationMinutes: z.number().int().min(1, 'Duration must be at least one minute.').max(1440, 'Duration cannot exceed 24 hours.'),
  maxAttempts: z.number().int().min(1).max(50, 'Maximum attempts cannot exceed 50.').optional().default(1),
  passingScore: passingScore.nullable().optional(),
  totalMarks: totalMarks.nullable().optional(),
  objectiveGradingPolicy: objectiveGradingPolicies.optional().default('EXACT_MATCH'),
  allowNegativeTotalScore: z.boolean().optional().default(false),
  unansweredAnswerPolicy: unansweredAnswerPolicies.optional().default('ZERO_SCORE'),
  scorePrecision: z.number().int().min(0).max(2).optional().default(2),
  scoreRoundingMode: scoreRoundingModes.optional().default('HALF_UP'),
  resultVisibility: resultVisibilities.optional().default('AFTER_RELEASE'),
}).strict().superRefine(validateSchedule);

const updateAssessmentSchema = z.object({
  title: z.string().trim().min(3).max(180).optional(),
  instructions: z.string().trim().max(20000).optional(),
  eventId: eventIdSchema.nullable().optional(),
  enrollmentPolicy: enrollmentPolicies.optional(),
  opensAt: optionalDate,
  closesAt: optionalDate,
  durationMinutes: z.number().int().min(1).max(1440).optional(),
  maxAttempts: z.number().int().min(1).max(50).optional(),
  passingScore: passingScore.nullable().optional(),
  totalMarks: totalMarks.nullable().optional(),
  objectiveGradingPolicy: objectiveGradingPolicies.optional(),
  allowNegativeTotalScore: z.boolean().optional(),
  unansweredAnswerPolicy: unansweredAnswerPolicies.optional(),
  scorePrecision: z.number().int().min(0).max(2).optional(),
  scoreRoundingMode: scoreRoundingModes.optional(),
  resultVisibility: resultVisibilities.optional(),
}).strict()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update.')
  .superRefine(validateSchedule);

const listAssessmentsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional().default(''),
  eventId: eventIdSchema.optional(),
  status: assessmentStatuses.optional(),
  enrollmentPolicy: enrollmentPolicies.optional(),
  sortBy: z.enum(['title', 'status', 'opensAt', 'closesAt', 'createdAt', 'updatedAt']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
}).strict();

module.exports = {
  assessmentIdSchema,
  createAssessmentSchema,
  updateAssessmentSchema,
  listAssessmentsSchema,
};
