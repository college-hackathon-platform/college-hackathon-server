const { z } = require('zod');

const assessmentIdSchema = z.string().uuid('Invalid assessment ID.');
const enrollmentIdSchema = z.string().uuid('Invalid enrollment ID.');
const lifecycleStatusSchema = z.object({
  status: z.enum(['PUBLISHED', 'PAUSED', 'ARCHIVED']),
}).strict();

const listEnrollmentSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['INVITED', 'ELIGIBLE', 'ENROLLED', 'REVOKED', 'COMPLETED']).optional(),
  search: z.string().trim().max(100).optional().default(''),
  sortBy: z.enum(['createdAt', 'enrolledAt', 'status', 'userName']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
}).strict();

const createEnrollmentSchema = z.object({
  userId: z.string().uuid('Invalid student ID.'),
  teamId: z.string().uuid('Invalid team ID.').optional(),
  invitationExpiresInHours: z.number().int().min(1).max(720).optional(),
}).strict();

const revokeEnrollmentSchema = z.object({
  status: z.literal('REVOKED'),
}).strict();

const studentAssessmentListSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional().default(''),
}).strict();

const studentEnrollmentSchema = z.object({
  invitationToken: z.string().min(32).max(256).optional(),
  teamId: z.string().uuid('Invalid team ID.').optional(),
}).strict();

module.exports = {
  assessmentIdSchema,
  createEnrollmentSchema,
  enrollmentIdSchema,
  lifecycleStatusSchema,
  listEnrollmentSchema,
  revokeEnrollmentSchema,
  studentAssessmentListSchema,
  studentEnrollmentSchema,
};
