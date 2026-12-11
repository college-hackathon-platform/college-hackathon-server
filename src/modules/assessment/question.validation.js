const { z } = require('zod');

const questionTypes = z.enum([
  'SINGLE_CHOICE',
  'MULTIPLE_CHOICE',
  'DESCRIPTIVE',
  'SHORT_ANSWER',
  'TRUE_FALSE',
  'CODING',
]);
const gradingModes = z.enum(['AUTOMATIC', 'MANUAL', 'CODING']);
const shortAnswerMatchModes = z.enum(['EXACT', 'CASE_INSENSITIVE', 'NORMALIZED']);
const bankVisibilities = z.enum(['PRIVATE', 'SHARED']);
const questionBankIdSchema = z.string().uuid('Invalid question bank ID.');
const bankQuestionIdSchema = z.string().uuid('Invalid question ID.');
const assessmentQuestionIdSchema = z.string().uuid('Invalid assessment question ID.');
const optionIdSchema = z.string().uuid('Invalid option ID.');

const decimalScore = z.number()
  .finite()
  .min(0)
  .max(999999.99)
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-8, 'Score supports at most two decimal places.');
const positiveMarks = decimalScore.refine((value) => value > 0, 'Marks must be greater than zero.');

const questionDifficulty = z.enum(['EASY', 'MEDIUM', 'HARD']);
const questionBankMetadataShape = {
  explanation: z.string().trim().max(10000).nullable().optional(),
  difficulty: questionDifficulty.nullable().optional(),
  subject: z.string().trim().max(180).nullable().optional(),
  topic: z.string().trim().max(180).nullable().optional(),
  subtopics: z.array(z.string().trim().min(1).max(180)).max(50).optional(),
  language: z.string().trim().max(35).nullable().optional(),
};
const questionBankTagInputSchema = z.array(z.string().trim().min(1).max(80)).max(50).optional();

const optionInputSchema = z.object({
  text: z.string().trim().min(1, 'Option text is required.').max(1000, 'Option text is too long.'),
  isCorrect: z.boolean(),
}).strict();

function validateQuestionDefinition(question, { allowMissingShortAnswerMatchMode = false } = {}) {
  const issues = [];
  const options = question.options || [];
  const objectiveTypes = ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE'];
  const marks = question.marks ?? question.defaultMarks;
  const numericMarks = marks === undefined || marks === null ? null : Number(marks);
  const numericNegativeMarks = question.negativeMarks === undefined || question.negativeMarks === null
    ? null
    : Number(question.negativeMarks);

  if (
    Number.isFinite(numericMarks)
    && Number.isFinite(numericNegativeMarks)
    && numericNegativeMarks > numericMarks
  ) {
    issues.push({ path: ['negativeMarks'], message: 'Negative marks cannot exceed the question marks.' });
  }

  if (objectiveTypes.includes(question.questionType) && question.gradingMode !== 'AUTOMATIC') {
    issues.push({ path: ['gradingMode'], message: 'Objective questions must use automatic grading.' });
  }
  if (question.questionType === 'DESCRIPTIVE' && question.gradingMode !== 'MANUAL') {
    issues.push({ path: ['gradingMode'], message: 'Descriptive questions must use manual grading.' });
  }
  if (question.questionType === 'CODING' && question.gradingMode !== 'CODING') {
    issues.push({ path: ['gradingMode'], message: 'Coding questions must use coding grading.' });
  }
  if (
    question.questionType === 'SHORT_ANSWER'
    && !['AUTOMATIC', 'MANUAL'].includes(question.gradingMode)
  ) {
    issues.push({ path: ['gradingMode'], message: 'Short-answer questions must use automatic or manual grading.' });
  }
  const isAutomaticShortAnswer = question.questionType === 'SHORT_ANSWER'
    && question.gradingMode === 'AUTOMATIC';
  const matchMode = question.shortAnswerMatchMode ?? null;
  if (
    matchMode !== null
    && !['EXACT', 'CASE_INSENSITIVE', 'NORMALIZED'].includes(matchMode)
  ) {
    issues.push({ path: ['shortAnswerMatchMode'], message: 'Select a supported short-answer match mode.' });
  } else if (isAutomaticShortAnswer && matchMode === null && !allowMissingShortAnswerMatchMode) {
    issues.push({ path: ['shortAnswerMatchMode'], message: 'Automatically graded short-answer questions require a match mode.' });
  } else if (matchMode !== null && !isAutomaticShortAnswer) {
    issues.push({ path: ['shortAnswerMatchMode'], message: 'Short-answer match mode applies only to automatically graded short-answer questions.' });
  }

  if (objectiveTypes.includes(question.questionType)) {
    if (options.length < 2 || options.length > 20) {
      issues.push({ path: ['options'], message: 'Objective questions require between 2 and 20 options.' });
    }
    const correctCount = options.filter((option) => option.isCorrect).length;
    if (question.questionType === 'MULTIPLE_CHOICE' && correctCount < 1) {
      issues.push({ path: ['options'], message: 'Multiple-choice questions require at least one correct option.' });
    }
    if (
      (question.questionType === 'SINGLE_CHOICE' || question.questionType === 'TRUE_FALSE')
      && correctCount !== 1
    ) {
      issues.push({ path: ['options'], message: 'This question type requires exactly one correct option.' });
    }
    if (question.questionType === 'TRUE_FALSE') {
      const values = options.map((option) => option.text.trim().toLowerCase()).sort();
      if (values.length !== 2 || values[0] !== 'false' || values[1] !== 'true') {
        issues.push({ path: ['options'], message: 'True/false questions must have exactly the options True and False.' });
      }
    }
  } else if (question.questionType === 'SHORT_ANSWER' && question.gradingMode === 'AUTOMATIC') {
    if (options.length < 1 || options.length > 20 || options.some((option) => !option.isCorrect)) {
      issues.push({ path: ['options'], message: 'Automatically graded short-answer questions require 1 to 20 accepted-answer options, all marked correct.' });
    }
  } else if (options.length > 0) {
    issues.push({ path: ['options'], message: 'Descriptive, manually graded short-answer, and coding questions do not accept options.' });
  }

  const normalizedTexts = options.map((option) => option.text.trim().toLowerCase());
  if (new Set(normalizedTexts).size !== normalizedTexts.length) {
    issues.push({ path: ['options'], message: 'Option text must be unique within a question.' });
  }

  return issues;
}

function defaultShortAnswerMatchMode(question) {
  if (question.questionType !== 'SHORT_ANSWER' || question.gradingMode !== 'AUTOMATIC') return null;
  return question.shortAnswerMatchMode ?? 'EXACT';
}

function addQuestionDefinitionIssues(question, context, options) {
  for (const issue of validateQuestionDefinition(question, options)) {
    context.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  }
}

function addQuestionCreationIssues(question, context) {
  addQuestionDefinitionIssues(question, context, { allowMissingShortAnswerMatchMode: true });
}

const createQuestionBankSchema = z.object({
  name: z.string().trim().min(2, 'Question bank name must be at least 2 characters.').max(180),
  visibility: bankVisibilities.optional().default('PRIVATE'),
}).strict();

const updateQuestionBankSchema = z.object({
  name: z.string().trim().min(2).max(180).optional(),
  visibility: bankVisibilities.optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update.');

const listQuestionBanksSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional().default(''),
  visibility: bankVisibilities.optional(),
  sortBy: z.enum(['name', 'visibility', 'createdAt', 'updatedAt']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
}).strict();

const listBankQuestionsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional().default(''),
  questionType: questionTypes.optional(),
  difficulty: questionDifficulty.optional(),
  subject: z.string().trim().max(180).optional(),
  topic: z.string().trim().max(180).optional(),
  tag: z.string().trim().max(80).optional(),
  source: z.enum(['AI_GENERATED', 'MANUAL']).optional(),
  sortBy: z.enum(['questionType', 'difficulty', 'subject', 'topic', 'createdAt', 'updatedAt']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
}).strict();

const questionContentShape = {
  questionType: questionTypes,
  prompt: z.string().trim().min(1, 'Question prompt is required.').max(10000, 'Question prompt is too long.'),
  defaultMarks: positiveMarks,
  negativeMarks: decimalScore.optional().default(0),
  gradingMode: gradingModes,
  shortAnswerMatchMode: shortAnswerMatchModes.nullable().optional(),
  rubric: z.string().trim().max(10000).nullable().optional(),
  options: z.array(optionInputSchema).max(20).optional().default([]),
};

const createQuestionBankQuestionSchema = z.object({
  ...questionContentShape,
  ...questionBankMetadataShape,
  tags: questionBankTagInputSchema,
})
  .strict()
  .superRefine(addQuestionCreationIssues);

const updateQuestionBankQuestionSchema = z.object({
  questionType: questionTypes.optional(),
  prompt: z.string().trim().min(1).max(10000).optional(),
  defaultMarks: positiveMarks.optional(),
  negativeMarks: decimalScore.optional(),
  gradingMode: gradingModes.optional(),
  shortAnswerMatchMode: shortAnswerMatchModes.nullable().optional(),
  rubric: z.string().trim().max(10000).nullable().optional(),
  ...questionBankMetadataShape,
  tags: questionBankTagInputSchema,
}).strict().refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update.');

const createOptionSchema = optionInputSchema;
const updateOptionSchema = z.object({
  text: z.string().trim().min(1).max(1000).optional(),
  isCorrect: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update.');

const createAssessmentQuestionSchema = z.object({
  questionBankQuestionId: bankQuestionIdSchema.optional(),
  questionType: questionTypes.optional(),
  prompt: z.string().trim().min(1).max(10000).optional(),
  position: z.number().int().min(1).optional(),
  marks: positiveMarks.optional(),
  negativeMarks: decimalScore.optional(),
  gradingMode: gradingModes.optional(),
  shortAnswerMatchMode: shortAnswerMatchModes.nullable().optional(),
  rubric: z.string().trim().max(10000).nullable().optional(),
  options: z.array(optionInputSchema).max(20).optional(),
}).strict().superRefine((value, context) => {
  if (value.questionBankQuestionId) {
    const inlineFields = ['questionType', 'prompt', 'gradingMode', 'shortAnswerMatchMode', 'rubric', 'options'];
    for (const field of inlineFields) {
      if (value[field] !== undefined) {
        context.addIssue({
          code: 'custom',
          path: [field],
          message: 'Question content is copied from the question bank; only position and marks may be overridden.',
        });
      }
    }
    return;
  }

  for (const field of ['questionType', 'prompt', 'marks', 'gradingMode']) {
    if (value[field] === undefined) {
      context.addIssue({ code: 'custom', path: [field], message: `${field} is required for an inline question.` });
    }
  }
  if (value.questionType && value.gradingMode) {
    addQuestionCreationIssues(value, context);
  }
});

const updateAssessmentQuestionSchema = z.object({
  questionType: questionTypes.optional(),
  prompt: z.string().trim().min(1).max(10000).optional(),
  position: z.number().int().min(1).optional(),
  marks: positiveMarks.optional(),
  negativeMarks: decimalScore.optional(),
  gradingMode: gradingModes.optional(),
  shortAnswerMatchMode: shortAnswerMatchModes.nullable().optional(),
  rubric: z.string().trim().max(10000).nullable().optional(),
  options: z.array(optionInputSchema).max(20).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update.');

const reorderAssessmentQuestionsSchema = z.object({
  questionIds: z.array(assessmentQuestionIdSchema).min(1),
}).strict().superRefine((value, context) => {
  if (new Set(value.questionIds).size !== value.questionIds.length) {
    context.addIssue({ code: 'custom', path: ['questionIds'], message: 'Question IDs must not contain duplicates.' });
  }
});

module.exports = {
  assessmentQuestionIdSchema,
  bankQuestionIdSchema,
  createAssessmentQuestionSchema,
  createOptionSchema,
  createQuestionBankQuestionSchema,
  createQuestionBankSchema,
  optionIdSchema,
  questionBankIdSchema,
  reorderAssessmentQuestionsSchema,
  updateAssessmentQuestionSchema,
  updateOptionSchema,
  updateQuestionBankQuestionSchema,
  updateQuestionBankSchema,
  listBankQuestionsSchema,
  listQuestionBanksSchema,
  defaultShortAnswerMatchMode,
  validateQuestionDefinition,
};
