const { validateQuestionDefinition } = require('./question.validation');

const ASSESSMENT_TRANSITIONS = {
  DRAFT: new Set(['PUBLISHED', 'ARCHIVED']),
  PUBLISHED: new Set(['PAUSED', 'ARCHIVED']),
  PAUSED: new Set(['PUBLISHED', 'ARCHIVED']),
  ARCHIVED: new Set(),
};

function isValidAssessmentTransition(currentStatus, nextStatus) {
  return Boolean(ASSESSMENT_TRANSITIONS[currentStatus]?.has(nextStatus));
}

function validatePublishReadiness(assessment, questions, now = new Date()) {
  const issues = [];
  if (!Array.isArray(questions) || questions.length === 0) {
    issues.push({ path: 'questions', message: 'Add at least one valid question before publishing.' });
  }
  if (!Number.isInteger(assessment.durationMinutes) || assessment.durationMinutes < 1 || assessment.durationMinutes > 1440) {
    issues.push({ path: 'durationMinutes', message: 'Assessment duration must be between 1 and 1440 minutes.' });
  }
  if (!Number.isInteger(assessment.maxAttempts) || assessment.maxAttempts < 1 || assessment.maxAttempts > 50) {
    issues.push({ path: 'maxAttempts', message: 'Maximum attempts must be between 1 and 50.' });
  }
  if (assessment.opensAt && assessment.closesAt && assessment.closesAt <= assessment.opensAt) {
    issues.push({ path: 'closesAt', message: 'Assessment close time must be after its open time.' });
  }
  if (assessment.closesAt && assessment.closesAt <= now) {
    issues.push({ path: 'closesAt', message: 'Assessment close time must be in the future when publishing.' });
  }
  if (assessment.enrollmentPolicy === 'EVENT_REGISTRATION' && !assessment.eventId) {
    issues.push({ path: 'eventId', message: 'Event-registration assessments must be associated with an event.' });
  }
  if ((assessment.objectiveGradingPolicy ?? 'EXACT_MATCH') !== 'EXACT_MATCH') {
    issues.push({ path: 'objectiveGradingPolicy', message: 'Select a supported objective grading policy.' });
  }
  if (typeof (assessment.allowNegativeTotalScore ?? false) !== 'boolean') {
    issues.push({ path: 'allowNegativeTotalScore', message: 'Negative total score policy must be enabled or disabled.' });
  }
  if ((assessment.unansweredAnswerPolicy ?? 'ZERO_SCORE') !== 'ZERO_SCORE') {
    issues.push({ path: 'unansweredAnswerPolicy', message: 'Select a supported unanswered-answer policy.' });
  }
  const scorePrecision = assessment.scorePrecision ?? 2;
  if (!Number.isInteger(scorePrecision) || scorePrecision < 0 || scorePrecision > 2) {
    issues.push({ path: 'scorePrecision', message: 'Score precision must be between zero and two decimal places.' });
  }
  if (!['HALF_UP', 'HALF_EVEN', 'TOWARD_ZERO'].includes(assessment.scoreRoundingMode ?? 'HALF_UP')) {
    issues.push({ path: 'scoreRoundingMode', message: 'Select a supported score rounding mode.' });
  }

  let totalMarksCents = 0;
  const positions = new Set();
  for (const [index, question] of (questions || []).entries()) {
    const marks = Number(question.marks);
    const negativeMarks = Number(question.negativeMarks);
    if (typeof question.prompt !== 'string' || question.prompt.trim().length === 0) {
      issues.push({ path: `questions.${index}.prompt`, message: 'Every question must have prompt text.' });
    }
    if (!Number.isInteger(question.position) || question.position < 1) {
      issues.push({ path: `questions.${index}.position`, message: 'Question position must be a positive integer.' });
    } else if (positions.has(question.position)) {
      issues.push({ path: `questions.${index}.position`, message: 'Question positions must be unique.' });
    } else {
      positions.add(question.position);
    }
    if (!Number.isFinite(marks) || marks <= 0) {
      issues.push({ path: `questions.${index}.marks`, message: 'Every question must have positive marks.' });
    } else {
      totalMarksCents += Math.round(marks * 100);
    }
    if (!Number.isFinite(negativeMarks) || negativeMarks < 0 || negativeMarks > marks) {
      issues.push({ path: `questions.${index}.negativeMarks`, message: 'Negative marks must be between zero and the question marks.' });
    }
    for (const definitionIssue of validateQuestionDefinition(question)) {
      issues.push({
        path: `questions.${index}.${definitionIssue.path.join('.') || 'question'}`,
        message: definitionIssue.message,
      });
    }
    if ((question.options || []).some((option) => typeof option.text !== 'string' || option.text.trim().length === 0)) {
      issues.push({ path: `questions.${index}.options`, message: 'Question options must contain non-empty text.' });
    }
  }

  let maximumMarksCents = totalMarksCents;
  if (assessment.totalMarks !== null && assessment.totalMarks !== undefined) {
    const configuredTotal = Number(assessment.totalMarks);
    if (
      !Number.isFinite(configuredTotal)
      || configuredTotal <= 0
      || configuredTotal > 999999.99
      || Math.abs(configuredTotal * 100 - Math.round(configuredTotal * 100)) >= 1e-8
    ) {
      issues.push({ path: 'totalMarks', message: 'Configured total marks must be positive and support at most two decimal places.' });
    } else {
      maximumMarksCents = Math.round(configuredTotal * 100);
      if (maximumMarksCents !== totalMarksCents) {
        issues.push({ path: 'totalMarks', message: 'Configured total marks must equal the sum of question marks.' });
      }
    }
  }

  if (assessment.passingScore !== null && assessment.passingScore !== undefined) {
    const passingScore = Number(assessment.passingScore);
    if (
      !Number.isFinite(passingScore)
      || passingScore < 0
      || passingScore > 999999.99
      || Math.abs(passingScore * 100 - Math.round(passingScore * 100)) >= 1e-8
      || Math.round(passingScore * 100) > maximumMarksCents
    ) {
      issues.push({ path: 'passingScore', message: 'Passing score cannot exceed the assessment total marks.' });
    }
  }

  return issues;
}

function isWithinEnrollmentWindow(assessment, now = new Date()) {
  return (!assessment.opensAt || assessment.opensAt <= now)
    && (!assessment.closesAt || assessment.closesAt > now);
}

module.exports = {
  isValidAssessmentTransition,
  isWithinEnrollmentWindow,
  validatePublishReadiness,
};
