const assert = require('node:assert/strict');
const test = require('node:test');
const { saveAnswerSchema } = require('./assessment.attempt.validation');

test('answer requests require a revision and a response shape', () => {
  assert.equal(saveAnswerSchema.safeParse({ expectedRevision: 0, selectedOptionIds: [] }).success, true);
  assert.equal(saveAnswerSchema.safeParse({ expectedRevision: 0, answerText: '' }).success, true);
  assert.equal(saveAnswerSchema.safeParse({ expectedRevision: 0 }).success, false);
  assert.equal(saveAnswerSchema.safeParse({ expectedRevision: -1, answerText: 'answer' }).success, false);
});

test('answer requests reject duplicate options and unexpected fields', () => {
  assert.equal(saveAnswerSchema.safeParse({
    expectedRevision: 0,
    selectedOptionIds: ['18f490c0-020c-49ef-a62f-9f4e000d70f8', '18f490c0-020c-49ef-a62f-9f4e000d70f8'],
  }).success, false);
  assert.equal(saveAnswerSchema.safeParse({
    expectedRevision: 0,
    answerText: 'answer',
    studentId: '18f490c0-020c-49ef-a62f-9f4e000d70f8',
  }).success, false);
});
