const assert = require('node:assert/strict');
const test = require('node:test');
const {
  createAssessmentQuestionSchema,
  createQuestionBankQuestionSchema,
  validateQuestionDefinition,
} = require('./question.validation');

const singleChoiceQuestion = {
  questionType: 'SINGLE_CHOICE',
  prompt: 'Which option is correct?',
  defaultMarks: 2,
  negativeMarks: 0.5,
  gradingMode: 'AUTOMATIC',
  options: [
    { text: 'Correct', isCorrect: true },
    { text: 'Incorrect', isCorrect: false },
  ],
};

test('accepts a valid single-choice bank question', () => {
  assert.equal(createQuestionBankQuestionSchema.safeParse(singleChoiceQuestion).success, true);
});

test('rejects objective questions without the required correct-option structure', () => {
  const result = createQuestionBankQuestionSchema.safeParse({
    ...singleChoiceQuestion,
    options: [
      { text: 'One', isCorrect: true },
      { text: 'Two', isCorrect: true },
    ],
  });
  assert.equal(result.success, false);
});

test('rejects negative marks greater than the question marks', () => {
  const result = createQuestionBankQuestionSchema.safeParse({
    ...singleChoiceQuestion,
    negativeMarks: 2.5,
  });
  assert.equal(result.success, false);
});

test('rejects client-supplied ownership fields', () => {
  const result = createQuestionBankQuestionSchema.safeParse({
    ...singleChoiceQuestion,
    creatorId: '00000000-0000-4000-8000-000000000001',
  });
  assert.equal(result.success, false);
});

test('requires a valid correct-option structure for inline assessment questions', () => {
  const result = createAssessmentQuestionSchema.safeParse({
    questionType: 'MULTIPLE_CHOICE',
    prompt: 'Select all correct choices.',
    marks: 3,
    gradingMode: 'AUTOMATIC',
    options: [
      { text: 'One', isCorrect: false },
      { text: 'Two', isCorrect: false },
    ],
  });
  assert.equal(result.success, false);
});

test('accepts supported short-answer matching modes and rejects unknown modes', () => {
  const shortAnswer = {
    questionType: 'SHORT_ANSWER',
    prompt: 'What is the answer?',
    defaultMarks: 1,
    gradingMode: 'AUTOMATIC',
    shortAnswerMatchMode: 'NORMALIZED',
    options: [{ text: 'accepted answer', isCorrect: true }],
  };
  assert.equal(createQuestionBankQuestionSchema.safeParse(shortAnswer).success, true);
  assert.equal(createQuestionBankQuestionSchema.safeParse({
    ...shortAnswer,
    shortAnswerMatchMode: 'FUZZY',
  }).success, false);
});

test('defaults match mode on creation but rejects an automatic short answer without persisted mode at publish time', () => {
  const shortAnswerWithoutMode = {
    questionType: 'SHORT_ANSWER',
    prompt: 'What is the answer?',
    defaultMarks: 1,
    gradingMode: 'AUTOMATIC',
    shortAnswerMatchMode: 'EXACT',
    options: [{ text: 'accepted answer', isCorrect: true }],
  };
  delete shortAnswerWithoutMode.shortAnswerMatchMode;
  assert.equal(createQuestionBankQuestionSchema.safeParse(shortAnswerWithoutMode).success, true);
  assert.ok(validateQuestionDefinition({
    ...shortAnswerWithoutMode,
    marks: shortAnswerWithoutMode.defaultMarks,
  }).some((issue) => issue.path[0] === 'shortAnswerMatchMode'));
});

test('does not allow a grading-mode override when copying a bank question', () => {
  const result = createAssessmentQuestionSchema.safeParse({
    questionBankQuestionId: '00000000-0000-4000-8000-000000000001',
    shortAnswerMatchMode: 'EXACT',
  });
  assert.equal(result.success, false);
});
