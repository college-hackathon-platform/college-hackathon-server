'use strict';

const { z } = require('zod');
const { supportedTypes } = require('./aiGeneration.validation');

const rawOptionSchema = z.object({
  text: z.string().trim().min(1).max(1000),
  isCorrect: z.boolean(),
}).strict();

const rawQuestionSchema = z.object({
  questionType: z.string().trim().min(1).max(60),
  prompt: z.string().trim().max(10000).optional().default(''),
  options: z.array(rawOptionSchema).max(20).optional().default([]),
  answerData: z.object({
    correctAnswer: z.union([z.string(), z.boolean()]).optional(),
    referenceAnswer: z.string().max(10000).optional(),
    rubric: z.string().max(10000).optional(),
  }).passthrough().optional().default({}),
  explanation: z.string().max(10000).optional().default(''),
  difficulty: z.string().trim().max(30).optional().default(''),
  marks: z.number().finite().optional(),
  metadata: z.object({
    subject: z.string().max(180).optional(),
    topic: z.string().max(180).optional(),
    subtopics: z.array(z.string().max(180)).max(50).optional().default([]),
    tags: z.array(z.string().max(80)).max(50).optional().default([]),
    language: z.string().max(35).optional(),
  }).passthrough().optional().default({}),
}).passthrough();

function normalizeTag(tag) {
  return tag.trim().replace(/\s+/g, ' ').slice(0, 80);
}

function validateAndNormalizeCandidate(rawInput, requirements) {
  const parsed = rawQuestionSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { valid: false, issues: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) };
  }
  const raw = parsed.data;
  const issues = [];
  const type = raw.questionType.toUpperCase();
  if (!supportedTypes.includes(type)) issues.push({ path: 'questionType', message: 'Question type is not supported by this assessment platform.' });
  if (!raw.prompt.trim() || raw.prompt.trim().length < 8) issues.push({ path: 'prompt', message: 'Question prompt must contain at least 8 characters.' });
  if (!difficultyValues().includes(raw.difficulty.toUpperCase())) issues.push({ path: 'difficulty', message: 'Difficulty must be EASY, MEDIUM, or HARD.' });
  if (!Number.isFinite(raw.marks) || raw.marks <= 0 || Math.abs(raw.marks * 100 - Math.round(raw.marks * 100)) > 1e-8) {
    issues.push({ path: 'marks', message: 'Marks must be positive and support at most two decimal places.' });
  }
  if (raw.marks !== undefined && Math.abs(raw.marks - requirements.marksPerQuestion) > 0.009) {
    issues.push({ path: 'marks', message: 'Candidate marks do not match requested marksPerQuestion.' });
  }
  if (requirements.explanationsRequired && !raw.explanation.trim()) issues.push({ path: 'explanation', message: 'An explanation is required.' });
  const expectedDifficulty = requirements.difficulty;
  if (expectedDifficulty && !requirements.difficultyDistribution && raw.difficulty.toUpperCase() !== expectedDifficulty) {
    issues.push({ path: 'difficulty', message: 'Candidate difficulty does not match the requested difficulty.' });
  }
  const options = raw.options.map((option) => ({ text: option.text.trim(), isCorrect: option.isCorrect }));
  const optionTexts = options.map((option) => option.text.toLocaleLowerCase());
  if (new Set(optionTexts).size !== optionTexts.length) issues.push({ path: 'options', message: 'Options must not contain duplicates.' });

  if (['SINGLE_CHOICE', 'MULTIPLE_CHOICE'].includes(type)) {
    const correctCount = options.filter((option) => option.isCorrect).length;
    if (options.length < 2) issues.push({ path: 'options', message: 'Choice questions require at least two options.' });
    if (correctCount < 1) issues.push({ path: 'options', message: 'At least one option must be marked correct.' });
    if (type === 'SINGLE_CHOICE' && correctCount !== 1) issues.push({ path: 'options', message: 'Single-choice questions require exactly one correct option.' });
    if (type === 'MULTIPLE_CHOICE' && correctCount >= options.length) issues.push({ path: 'options', message: 'Multiple-choice questions require at least one incorrect option.' });
  } else if (type === 'TRUE_FALSE') {
    const labels = options.map((option) => option.text.toLowerCase()).sort();
    if (labels.length !== 2 || labels[0] !== 'false' || labels[1] !== 'true') issues.push({ path: 'options', message: 'True/false questions require exactly the True and False options.' });
    if (options.filter((option) => option.isCorrect).length !== 1) issues.push({ path: 'options', message: 'True/false questions require exactly one correct option.' });
    if (typeof raw.answerData.correctAnswer !== 'boolean') issues.push({ path: 'answerData.correctAnswer', message: 'The true/false answer must be a boolean.' });
    if (typeof raw.answerData.correctAnswer === 'boolean') {
      const expected = raw.answerData.correctAnswer ? 'true' : 'false';
      if (!options.some((option) => option.text.toLowerCase() === expected && option.isCorrect)) {
        issues.push({ path: 'answerData.correctAnswer', message: 'Boolean answer does not match the marked correct option.' });
      }
    }
  } else if (type === 'SHORT_ANSWER') {
    if (!raw.answerData.referenceAnswer?.trim()) issues.push({ path: 'answerData.referenceAnswer', message: 'A reference answer is required.' });
  } else if (type === 'DESCRIPTIVE') {
    if (!raw.answerData.referenceAnswer?.trim()) issues.push({ path: 'answerData.referenceAnswer', message: 'A reference answer is required.' });
    if (!raw.answerData.rubric?.trim()) issues.push({ path: 'answerData.rubric', message: 'A suggested evaluation rubric is required.' });
  }

  const requestedTypeCount = requirements.typeDistribution[type] || 0;
  if (!requestedTypeCount) issues.push({ path: 'questionType', message: 'Candidate type was not requested in the type distribution.' });

  const metadata = raw.metadata;
  const tags = [...new Set(metadata.tags.map(normalizeTag).filter(Boolean))];
  if (requirements.tagsRequired && tags.length === 0) issues.push({ path: 'metadata.tags', message: 'At least one tag is required.' });

  const question = {
    questionType: type,
    prompt: raw.prompt.trim(),
    options: options.map(({ text }, index) => ({ position: index + 1, text })),
    gradingMode: ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE'].includes(type) ? 'AUTOMATIC' : 'MANUAL',
    shortAnswerMatchMode: null,
    rubric: type === 'DESCRIPTIVE' ? raw.answerData.rubric?.trim() || null : null,
    explanation: raw.explanation.trim() || null,
    difficulty: raw.difficulty.toUpperCase(),
    marks: raw.marks,
    metadata: {
      subject: metadata.subject?.trim() || requirements.academicContext.subject,
      topic: metadata.topic?.trim() || requirements.academicContext.topic || null,
      subtopics: metadata.subtopics.length ? metadata.subtopics.map((item) => item.trim()) : requirements.academicContext.subtopics,
      language: metadata.language?.trim() || requirements.academicContext.language,
      tags,
    },
    answerData: {
      ...(type === 'SINGLE_CHOICE' || type === 'MULTIPLE_CHOICE'
        ? { correctOptionIndexes: options.map((option, index) => (option.isCorrect ? index : -1)).filter((index) => index >= 0) }
        : {}),
      ...(type === 'TRUE_FALSE' ? { correctAnswer: raw.answerData.correctAnswer } : {}),
      ...(['SHORT_ANSWER', 'DESCRIPTIVE'].includes(type)
        ? { referenceAnswer: raw.answerData.referenceAnswer?.trim() || null }
        : {}),
      ...(type === 'DESCRIPTIVE' ? { rubric: raw.answerData.rubric?.trim() || null } : {}),
    },
  };
  return { valid: issues.length === 0, issues, question };
}

function difficultyValues() {
  return ['EASY', 'MEDIUM', 'HARD'];
}

function validateBatchCandidates(rawQuestions, requirements) {
  if (!Array.isArray(rawQuestions)) return { candidates: [], issues: ['Provider response did not contain a question array.'] };
  const seen = new Set();
  const requestedCount = requirements.requestedCount;
  const questionsToValidate = rawQuestions.slice(0, requestedCount);
  const candidates = questionsToValidate.map((raw, index) => {
    const result = validateAndNormalizeCandidate(raw, requirements);
    if (result.question) {
      const canonical = result.question.prompt.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
      if (seen.has(canonical)) {
        result.valid = false;
        result.issues.push({ path: 'prompt', message: 'Duplicate question prompt within this batch.' });
      }
      seen.add(canonical);
    }
    return { ordinal: index + 1, ...result };
  });
  const rawTypeCounts = Object.fromEntries(supportedTypes.map((type) => [type, 0]));
  for (const candidate of candidates) {
    const type = String(candidate.question?.questionType || '').toUpperCase();
    if (Object.hasOwn(rawTypeCounts, type)) rawTypeCounts[type] += 1;
  }
  for (const type of supportedTypes) {
    const requested = requirements.typeDistribution[type] || 0;
    if (rawTypeCounts[type] !== requested) {
      candidates.forEach((candidate) => {
        if (candidate.question?.questionType === type && candidate.valid) {
          candidate.valid = false;
          candidate.issues.push({ path: 'questionType', message: 'Returned question-type distribution does not match requested distribution.' });
        }
      });
    }
  }
  if (requirements.difficultyDistribution) {
    const difficultyCounts = Object.fromEntries(difficultyValues().map((difficulty) => [difficulty, 0]));
    for (const candidate of candidates) {
      const difficulty = String(candidate.question?.difficulty || '').toUpperCase();
      if (Object.hasOwn(difficultyCounts, difficulty)) difficultyCounts[difficulty] += 1;
    }
      const distributionMatches = difficultyValues().every((difficulty) => (
      difficultyCounts[difficulty] === (requirements.difficultyDistribution[difficulty] || 0)
    ));
    if (!distributionMatches) {
      candidates.forEach((candidate) => {
        if (candidate.valid) {
          candidate.valid = false;
          candidate.issues.push({ path: 'difficulty', message: 'Returned difficulty distribution does not match requested distribution.' });
        }
      });
    }
  }
  for (let index = candidates.length; index < requestedCount; index += 1) {
    candidates.push({ ordinal: index + 1, valid: false, issues: [{ path: 'questions', message: 'Provider returned fewer questions than requested.' }], question: null });
  }
  return { candidates, issues: [] };
}

module.exports = { validateAndNormalizeCandidate, validateBatchCandidates };
