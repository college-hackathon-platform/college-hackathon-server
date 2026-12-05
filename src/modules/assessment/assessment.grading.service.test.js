const assert = require('node:assert/strict');
const test = require('node:test');
const {
  fromMinorUnits,
  gradeObjectiveQuestion,
  isScoreVisible,
  roundMinorUnits,
  toMinorUnits,
} = require('./assessment.grading.service');

function question(questionType, correctOptionIndexes, values = {}) {
  return {
    questionType,
    gradingMode: 'AUTOMATIC',
    marks: '2.50',
    negativeMarks: '0.50',
    options: ['A', 'B', 'C'].map((id, index) => ({
      id,
      isCorrect: correctOptionIndexes.includes(index),
    })),
    ...values,
  };
}

function answer(...selectedOptionIds) {
  return { selectedOptions: selectedOptionIds.map((assessmentQuestionOptionId) => ({ assessmentQuestionOptionId })) };
}

test('single-choice questions award full marks only for the exact correct option', () => {
  const item = question('SINGLE_CHOICE', [0]);
  assert.equal(gradeObjectiveQuestion(item, answer('A'), 'EXACT_MATCH').awardedMinorUnits, 250n);
  assert.equal(gradeObjectiveQuestion(item, answer('B'), 'EXACT_MATCH').awardedMinorUnits, -50n);
  assert.equal(gradeObjectiveQuestion(item, null, 'EXACT_MATCH').awardedMinorUnits, 0n);
});

test('multiple-choice questions require the exact option set and ignore duplicate IDs', () => {
  const item = question('MULTIPLE_CHOICE', [0, 2]);
  assert.equal(gradeObjectiveQuestion(item, answer('A', 'C'), 'EXACT_MATCH').awardedMinorUnits, 250n);
  assert.equal(gradeObjectiveQuestion(item, answer('A'), 'EXACT_MATCH').awardedMinorUnits, -50n);
  assert.equal(gradeObjectiveQuestion(item, answer('A', 'B', 'C'), 'EXACT_MATCH').awardedMinorUnits, -50n);
  assert.equal(gradeObjectiveQuestion(item, answer(), 'EXACT_MATCH').awardedMinorUnits, 0n);
  assert.equal(gradeObjectiveQuestion(item, answer('A', 'A', 'C'), 'EXACT_MATCH').awardedMinorUnits, 250n);
});

test('true/false questions grade both correct values, incorrect values, and unanswered values', () => {
  const item = question('TRUE_FALSE', [0], {
    questionType: 'TRUE_FALSE',
    options: [{ id: 'true', isCorrect: true }, { id: 'false', isCorrect: false }],
  });
  assert.equal(gradeObjectiveQuestion(item, answer('true'), 'EXACT_MATCH').correct, true);
  assert.equal(gradeObjectiveQuestion({ ...item, options: [{ id: 'true', isCorrect: false }, { id: 'false', isCorrect: true }] }, answer('false'), 'EXACT_MATCH').correct, true);
  assert.equal(gradeObjectiveQuestion(item, answer('false'), 'EXACT_MATCH').awardedMinorUnits, -50n);
  assert.equal(gradeObjectiveQuestion(item, null, 'EXACT_MATCH').awardedMinorUnits, 0n);
});

test('grading rejects unsupported policies, malformed keys, and options outside the snapshot', () => {
  const item = question('SINGLE_CHOICE', [0]);
  assert.throws(() => gradeObjectiveQuestion(item, answer('A'), 'PARTIAL_CREDIT'), /unsupported objective grading policy/i);
  assert.throws(() => gradeObjectiveQuestion(question('SINGLE_CHOICE', []), answer('A'), 'EXACT_MATCH'), /invalid answer key/i);
  assert.throws(() => gradeObjectiveQuestion(item, answer('not-an-option'), 'EXACT_MATCH'), /outside its question snapshot/i);
});

test('decimal scores use configured precision and rounding modes for positive and negative values', () => {
  assert.equal(toMinorUnits('1.25'), 125n);
  assert.equal(fromMinorUnits(-5n), '-0.05');
  assert.equal(fromMinorUnits(roundMinorUnits(125n, 1, 'HALF_UP')), '1.30');
  assert.equal(fromMinorUnits(roundMinorUnits(125n, 1, 'HALF_EVEN')), '1.20');
  assert.equal(fromMinorUnits(roundMinorUnits(135n, 1, 'HALF_EVEN')), '1.40');
  assert.equal(fromMinorUnits(roundMinorUnits(-125n, 1, 'HALF_UP')), '-1.30');
  assert.equal(fromMinorUnits(roundMinorUnits(-125n, 1, 'HALF_EVEN')), '-1.20');
  assert.equal(fromMinorUnits(roundMinorUnits(-129n, 1, 'TOWARD_ZERO')), '-1.20');
});

test('student score visibility follows immediate, close-time, and release policies', () => {
  const now = new Date('2026-12-02T00:00:00Z');
  assert.equal(isScoreVisible({ resultVisibility: 'IMMEDIATE' }, null, now), true);
  assert.equal(isScoreVisible({ resultVisibility: 'AFTER_CLOSE', closesAt: new Date('2026-12-03T00:00:00Z') }, null, now), false);
  assert.equal(isScoreVisible({ resultVisibility: 'AFTER_CLOSE', closesAt: new Date('2026-12-01T00:00:00Z') }, null, now), true);
  assert.equal(isScoreVisible({ resultVisibility: 'AFTER_RELEASE' }, { status: 'READY' }, now), false);
  assert.equal(isScoreVisible({ resultVisibility: 'AFTER_RELEASE' }, { status: 'RELEASED' }, now), true);
  assert.equal(isScoreVisible({ resultVisibility: 'IMMEDIATE' }, { status: 'WITHHELD' }, now), false);
});
