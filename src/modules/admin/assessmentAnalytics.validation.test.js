const assert = require('node:assert/strict');
const test = require('node:test');
const {
  assessmentAnalyticsDateRangeSchema,
  resolveAssessmentAnalyticsRange,
} = require('./assessmentAnalytics.validation');

test('validates assessment analytics date filters strictly', () => {
  assert.equal(assessmentAnalyticsDateRangeSchema.safeParse({ startDate: '2026-11-01', endDate: '2026-11-30' }).success, true);
  assert.equal(assessmentAnalyticsDateRangeSchema.safeParse({ startDate: '2026-02-30' }).success, false);
  assert.equal(assessmentAnalyticsDateRangeSchema.safeParse({ unknown: 'value' }).success, false);
});

test('rejects reversed and overlong analytics date ranges', () => {
  assert.equal(assessmentAnalyticsDateRangeSchema.safeParse({
    startDate: '2026-11-30',
    endDate: '2026-11-01',
  }).success, false);
  assert.equal(assessmentAnalyticsDateRangeSchema.safeParse({
    startDate: '2020-01-01',
    endDate: '2021-01-01',
  }).success, false);
});

test('uses a bounded 30-day UTC trend range by default', () => {
  const range = resolveAssessmentAnalyticsRange({}, new Date('2026-11-28T15:40:00.000Z'));
  assert.equal(range.startDate, '2026-10-30');
  assert.equal(range.endDate, '2026-11-28');
  assert.equal(range.timezone, 'UTC');
  assert.equal(range.endExclusive.toISOString(), '2026-11-29T00:00:00.000Z');
});

test('fills a missing trend boundary using the supplied endpoint', () => {
  const range = resolveAssessmentAnalyticsRange({ endDate: '2026-11-20' }, new Date('2026-11-28T00:00:00.000Z'));
  assert.equal(range.startDate, '2026-10-22');
  assert.equal(range.endDate, '2026-11-20');
});
