const { z } = require('zod');

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateOnly(value) {
  if (!DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const assessmentAnalyticsDateRangeSchema = z.object({
  startDate: z.string().trim()
    .refine(isValidDateOnly, 'startDate must be a valid YYYY-MM-DD date.')
    .optional(),
  endDate: z.string().trim()
    .refine(isValidDateOnly, 'endDate must be a valid YYYY-MM-DD date.')
    .optional(),
}).strict().superRefine((filters, context) => {
  const today = new Date().toISOString().slice(0, 10);
  const effectiveEndDate = filters.endDate || today;
  const effectiveStartDate = filters.startDate || (() => {
    const date = new Date(`${effectiveEndDate}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() - 29);
    return date.toISOString().slice(0, 10);
  })();

  if (effectiveStartDate > effectiveEndDate) {
    context.addIssue({
      code: 'custom',
      path: ['startDate'],
      message: 'startDate cannot be later than endDate.',
    });
    return;
  }

  const start = new Date(`${effectiveStartDate}T00:00:00.000Z`);
  const end = new Date(`${effectiveEndDate}T00:00:00.000Z`);
  const days = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
  if (days > 366) {
    context.addIssue({
      code: 'custom',
      path: ['endDate'],
      message: 'The analytics date range cannot exceed 366 days.',
    });
  }
});

function formatUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

function resolveAssessmentAnalyticsRange(filters, now = new Date()) {
  const today = formatUtcDate(now);
  const endDate = filters.endDate || today;
  const defaultStart = new Date(`${endDate}T00:00:00.000Z`);
  defaultStart.setUTCDate(defaultStart.getUTCDate() - 29);
  const startDate = filters.startDate || formatUtcDate(defaultStart);
  const endExclusive = new Date(`${endDate}T00:00:00.000Z`);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);

  return {
    startDate,
    endDate,
    start: new Date(`${startDate}T00:00:00.000Z`),
    endExclusive,
    timezone: 'UTC',
    interval: 'DAY',
  };
}

module.exports = {
  assessmentAnalyticsDateRangeSchema,
  resolveAssessmentAnalyticsRange,
};
