const assert = require('node:assert/strict');
const test = require('node:test');
const {
  createAssessmentSchema,
  updateAssessmentSchema,
} = require('./assessment.validation');

const validAssessment = {
  title: 'Grading policy assessment',
  durationMinutes: 30,
};

test('applies safe grading-policy defaults to new assessments', () => {
  const result = createAssessmentSchema.parse(validAssessment);

  assert.equal(result.objectiveGradingPolicy, 'EXACT_MATCH');
  assert.equal(result.allowNegativeTotalScore, false);
  assert.equal(result.unansweredAnswerPolicy, 'ZERO_SCORE');
  assert.equal(result.scorePrecision, 2);
  assert.equal(result.scoreRoundingMode, 'HALF_UP');
});

test('validates explicit total marks and supported grading policies', () => {
  assert.equal(createAssessmentSchema.safeParse({
    ...validAssessment,
    totalMarks: 10.25,
    objectiveGradingPolicy: 'EXACT_MATCH',
    scorePrecision: 1,
  }).success, true);
  assert.equal(createAssessmentSchema.safeParse({
    ...validAssessment,
    totalMarks: 10.256,
  }).success, false);
  assert.equal(createAssessmentSchema.safeParse({
    ...validAssessment,
    objectiveGradingPolicy: 'PARTIAL_CREDIT',
  }).success, false);
  assert.equal(updateAssessmentSchema.safeParse({ scorePrecision: 3 }).success, false);
});
