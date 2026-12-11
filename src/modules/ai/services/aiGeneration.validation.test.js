'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { deriveRequirementsFromNaturalLanguage, generationConfigurationSchema, generationRequestSchema } = require('../validators/aiGeneration.validation');
const { validateAndNormalizeCandidate, validateBatchCandidates } = require('../validators/aiGeneratedQuestion.validation');

function requirements(overrides = {}) {
  return generationConfigurationSchema.parse({
    requestedCount: 1,
    academicContext: { subject: 'Computer Science', topic: 'Arrays' },
    typeDistribution: { SINGLE_CHOICE: 1 },
    difficulty: 'MEDIUM',
    marksPerQuestion: 2,
    explanationsRequired: true,
    tagsRequired: true,
    ...overrides,
  });
}

function candidate(type, changes = {}) {
  return {
    questionType: type,
    prompt: 'Which array method returns a new array?',
    options: type === 'SINGLE_CHOICE' ? [{ text: 'map', isCorrect: true }, { text: 'push', isCorrect: false }] : [],
    answerData: type === 'SHORT_ANSWER' || type === 'DESCRIPTIVE'
      ? { referenceAnswer: 'A clear expected answer.' }
      : type === 'TRUE_FALSE' ? { correctAnswer: true } : {},
    explanation: 'The explanation describes why the answer is correct.',
    difficulty: 'MEDIUM',
    marks: 2,
    metadata: { tags: ['arrays'], subject: 'Computer Science' },
    ...changes,
  };
}

test('structured requirements enforce type counts and difficulty counts', () => {
  assert.throws(() => requirements({ requestedCount: 2 }), /must add up/);
  assert.throws(() => requirements({ difficultyDistribution: { EASY: 1, MEDIUM: 1, HARD: 0 } }), /must add up/);
  assert.equal(generationRequestSchema.safeParse({ requirements: requirements() }).success, true);
});

test('natural language request parsing supports counts, types, marks and difficulty', () => {
  const result = deriveRequirementsFromNaturalLanguage('Generate 4 medium-level JavaScript questions: 2 single-choice questions and 2 true/false questions, 2 marks each.');
  assert.equal(result.requestedCount, 4);
  assert.equal(result.typeDistribution.SINGLE_CHOICE, 2);
  assert.equal(result.typeDistribution.TRUE_FALSE, 2);
  assert.equal(result.marksPerQuestion, 2);
  assert.equal(result.difficulty, 'MEDIUM');
});

test('natural language parser handles five separate type buckets without confusing single and multiple choice', () => {
  const result = deriveRequirementsFromNaturalLanguage('Generate 30 medium-level Data Structures questions covering arrays, linked lists, stacks and queues. Include 10 single-choice questions, 5 multiple-choice questions, 5 true/false questions, 5 short-answer questions and 5 descriptive questions. Each question should carry 2 marks.');
  assert.equal(result.requestedCount, 30);
  assert.deepEqual(result.typeDistribution, { SINGLE_CHOICE: 10, MULTIPLE_CHOICE: 5, TRUE_FALSE: 5, SHORT_ANSWER: 5, DESCRIPTIVE: 5 });
  assert.equal(result.marksPerQuestion, 2);
});

test('validates supported single-choice and multiple-choice option rules', () => {
  assert.equal(validateAndNormalizeCandidate(candidate('SINGLE_CHOICE'), requirements()).valid, true);
  const multiReq = requirements({ typeDistribution: { MULTIPLE_CHOICE: 1 } });
  assert.equal(validateAndNormalizeCandidate(candidate('MULTIPLE_CHOICE', {
    options: [{ text: 'map', isCorrect: true }, { text: 'filter', isCorrect: true }, { text: 'push', isCorrect: false }],
  }), multiReq).valid, true);
  assert.equal(validateAndNormalizeCandidate(candidate('MULTIPLE_CHOICE', {
    options: [{ text: 'map', isCorrect: true }, { text: 'filter', isCorrect: true }],
  }), multiReq).valid, false);
});

test('validates true/false boolean answer and matching option key', () => {
  const req = requirements({ typeDistribution: { TRUE_FALSE: 1 } });
  const valid = candidate('TRUE_FALSE', { options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] });
  assert.equal(validateAndNormalizeCandidate(valid, req).valid, true);
  assert.equal(validateAndNormalizeCandidate({ ...valid, answerData: { correctAnswer: 'true' } }, req).valid, false);
});

test('enforces requested difficulty and difficulty distribution for generated candidates', () => {
  const mediumReq = requirements();
  const hardQuestion = candidate('SINGLE_CHOICE', { difficulty: 'HARD' });
  const mismatch = validateAndNormalizeCandidate(hardQuestion, mediumReq);
  assert.equal(mismatch.valid, false);
  assert.ok(mismatch.issues.some((issue) => issue.path === 'difficulty'));

  const distributionReq = requirements({
    requestedCount: 2,
    typeDistribution: { SINGLE_CHOICE: 2 },
    difficultyDistribution: { EASY: 1, MEDIUM: 1, HARD: 0 },
  });
  const distribution = validateBatchCandidates([
    candidate('SINGLE_CHOICE', { difficulty: 'MEDIUM' }),
    candidate('SINGLE_CHOICE', { difficulty: 'MEDIUM', prompt: 'Which array method mutates the original array?' }),
  ], distributionReq);
  assert.ok(distribution.candidates.every((item) => !item.valid));
  assert.ok(distribution.candidates.some((item) => item.issues.some((issue) => issue.message.includes('difficulty distribution'))));
});

test('validates short answer and descriptive references and rubric', () => {
  const shortReq = requirements({ typeDistribution: { SHORT_ANSWER: 1 } });
  assert.equal(validateAndNormalizeCandidate(candidate('SHORT_ANSWER'), shortReq).valid, true);
  const descReq = requirements({ typeDistribution: { DESCRIPTIVE: 1 } });
  assert.equal(validateAndNormalizeCandidate(candidate('DESCRIPTIVE', { answerData: { referenceAnswer: 'Answer', rubric: 'Award marks for reasoning.' } }), descReq).valid, true);
  assert.equal(validateAndNormalizeCandidate(candidate('DESCRIPTIVE'), descReq).valid, false);
});

test('rejects duplicate options, duplicate questions, wrong marks and wrong distribution', () => {
  const req = requirements();
  const duplicateOptions = candidate('SINGLE_CHOICE', { options: [{ text: 'same', isCorrect: true }, { text: 'same', isCorrect: false }] });
  assert.equal(validateAndNormalizeCandidate(duplicateOptions, req).valid, false);
  const mismatch = candidate('SINGLE_CHOICE', { marks: 5 });
  assert.equal(validateAndNormalizeCandidate(mismatch, req).valid, false);
  const twoQuestionRequirements = requirements({ requestedCount: 2, typeDistribution: { SINGLE_CHOICE: 2 } });
  const duplicatePrompts = validateBatchCandidates([candidate('SINGLE_CHOICE'), candidate('SINGLE_CHOICE')], twoQuestionRequirements);
  assert.equal(duplicatePrompts.candidates[1].valid, false);
  const partial = validateBatchCandidates([], req);
  assert.equal(partial.candidates.length, 1);
  assert.equal(partial.candidates[0].valid, false);
});
