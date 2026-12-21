const assert = require('node:assert/strict');
const test = require('node:test');
const {
  isValidAssessmentTransition,
  isWithinEnrollmentWindow,
  validatePublishReadiness,
} = require('./assessment.lifecycle.rules');
const {
  createEnrollmentSchema,
  lifecycleStatusSchema,
  studentEnrollmentSchema,
} = require('./assessment.lifecycle.validation');

const now = new Date('2026-11-27T12:00:00.000Z');
const validQuestion = {
  questionType: 'SINGLE_CHOICE',
  prompt: 'Choose the correct option.',
  position: 1,
  marks: 2,
  negativeMarks: 0.5,
  gradingMode: 'AUTOMATIC',
  options: [
    { text: 'Correct', isCorrect: true },
    { text: 'Incorrect', isCorrect: false },
  ],
};

const validAssessment = {
  durationMinutes: 30,
  maxAttempts: 1,
  enrollmentPolicy: 'VOLUNTARY',
  eventId: null,
  opensAt: new Date('2026-11-27T12:00:00.000Z'),
  closesAt: new Date('2026-11-27T13:00:00.000Z'),
  passingScore: 2,
};

test('allows only the supported draft, published, paused, and archived transitions', () => {
  assert.equal(isValidAssessmentTransition('DRAFT', 'PUBLISHED'), true);
  assert.equal(isValidAssessmentTransition('DRAFT', 'ARCHIVED'), true);
  assert.equal(isValidAssessmentTransition('PUBLISHED', 'PAUSED'), true);
  assert.equal(isValidAssessmentTransition('PAUSED', 'PUBLISHED'), true);
  assert.equal(isValidAssessmentTransition('PUBLISHED', 'DRAFT'), false);
  assert.equal(isValidAssessmentTransition('ARCHIVED', 'PUBLISHED'), false);
});

test('requires complete questions and valid scoring before publishing', () => {
  assert.equal(validatePublishReadiness(validAssessment, [validQuestion], now).length, 0);
  assert.ok(validatePublishReadiness(validAssessment, [], now).some((issue) => issue.path === 'questions'));
  assert.ok(validatePublishReadiness(
    { ...validAssessment, passingScore: 2.01 },
    [validQuestion],
    now,
  ).some((issue) => issue.path === 'passingScore'));
  assert.ok(validatePublishReadiness(
    validAssessment,
    [{ ...validQuestion, negativeMarks: 3 }],
    now,
  ).some((issue) => issue.path.endsWith('negativeMarks')));
});

test('requires a configured assessment total to equal question marks', () => {
  assert.equal(validatePublishReadiness(
    { ...validAssessment, totalMarks: 2 },
    [validQuestion],
    now,
  ).some((issue) => issue.path === 'totalMarks'), false);

  assert.ok(validatePublishReadiness(
    { ...validAssessment, totalMarks: 2.01 },
    [validQuestion],
    now,
  ).some((issue) => issue.path === 'totalMarks'));
});

test('rejects unsupported grading policies and invalid score precision before publish', () => {
  const issues = validatePublishReadiness(
    {
      ...validAssessment,
      objectiveGradingPolicy: 'PARTIAL_CREDIT',
      unansweredAnswerPolicy: 'APPLY_NEGATIVE_MARKS',
      scorePrecision: 3,
      scoreRoundingMode: 'UNKNOWN',
    },
    [validQuestion],
    now,
  );
  assert.ok(issues.some((issue) => issue.path === 'objectiveGradingPolicy'));
  assert.ok(issues.some((issue) => issue.path === 'unansweredAnswerPolicy'));
  assert.ok(issues.some((issue) => issue.path === 'scorePrecision'));
  assert.ok(issues.some((issue) => issue.path === 'scoreRoundingMode'));
});

test('rejects event-registration publishing without an associated event', () => {
  const issues = validatePublishReadiness(
    { ...validAssessment, enrollmentPolicy: 'EVENT_REGISTRATION', eventId: null },
    [validQuestion],
    now,
  );
  assert.ok(issues.some((issue) => issue.path === 'eventId'));
});

test('enrollment window starts inclusively and closes exclusively', () => {
  const assessment = { opensAt: now, closesAt: new Date(now.getTime() + 60_000) };
  assert.equal(isWithinEnrollmentWindow(assessment, now), true);
  assert.equal(isWithinEnrollmentWindow(assessment, new Date(now.getTime() + 60_000)), false);
  assert.equal(isWithinEnrollmentWindow({ opensAt: null, closesAt: null }, now), true);
});

test('lifecycle and enrollment request schemas reject identity and status injection', () => {
  assert.equal(lifecycleStatusSchema.safeParse({ status: 'PUBLISHED' }).success, true);
  assert.equal(lifecycleStatusSchema.safeParse({ status: 'DRAFT' }).success, false);
  assert.equal(lifecycleStatusSchema.safeParse({ status: 'PUBLISHED', creatorId: 'spoofed' }).success, false);
  assert.equal(createEnrollmentSchema.safeParse({
    userId: '00000000-0000-4000-8000-000000000001',
    creatorId: 'spoofed',
  }).success, false);
  assert.equal(studentEnrollmentSchema.safeParse({
    userId: '00000000-0000-4000-8000-000000000001',
  }).success, false);
});
