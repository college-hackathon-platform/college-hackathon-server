const { z } = require('zod');

const assessmentIdSchema = z.string().uuid('Invalid assessment ID.');
const attemptIdSchema = z.string().uuid('Invalid attempt ID.');
const answerIdSchema = z.string().uuid('Invalid answer ID.');
const evaluationStatuses = z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'RETURNED']);

const listAssessmentsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional().default(''),
}).strict();

const listAttemptsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  evaluationStatus: z.enum(['PENDING', 'AWAITING_MANUAL', 'COMPLETED', 'NOT_EVALUATED']).optional(),
  search: z.string().trim().max(100).optional().default(''),
}).strict();

const saveEvaluationSchema = z.object({
  score: z.number()
    .finite('Awarded marks must be a finite number.')
    .min(0, 'Awarded marks cannot be negative.')
    .max(999999.99, 'Awarded marks exceed the supported range.')
    .refine(
      (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-8,
      'Awarded marks support at most two decimal places.',
    ),
  feedback: z.string().trim().max(2000, 'Feedback is too long.').optional(),
  comment: z.string().trim().max(2000, 'Evaluation comment is too long.').optional(),
  status: evaluationStatuses.optional(),
  expectedRevision: z.number().int().min(1).max(100000).optional(),
}).strict().superRefine((value, context) => {
  if (value.status === 'PENDING') {
    context.addIssue({
      code: 'custom',
      path: ['status'],
      message: 'A saved evaluation cannot be set back to PENDING.',
    });
  }
});

module.exports = {
  answerIdSchema,
  assessmentIdSchema,
  attemptIdSchema,
  listAssessmentsSchema,
  listAttemptsSchema,
  saveEvaluationSchema,
};
