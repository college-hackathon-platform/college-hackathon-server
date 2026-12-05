const { httpError } = require('./assessment.access');

const OBJECTIVE_QUESTION_TYPES = ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE'];
const SUBMITTED_ATTEMPT_STATUSES = ['SUBMITTED', 'AUTO_SUBMITTED'];

function toMinorUnits(value) {
  const text = value && typeof value.toString === 'function' ? value.toString() : String(value);
  const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new RangeError('Marks must be a decimal value with at most two fractional digits.');
  const sign = match[1] === '-' ? -1n : 1n;
  const fraction = (match[3] || '').padEnd(2, '0');
  return sign * (BigInt(match[2]) * 100n + BigInt(fraction || '0'));
}

function fromMinorUnits(value) {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / 100n;
  const fraction = (absolute % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function roundMinorUnits(value, precision, roundingMode) {
  if (!Number.isInteger(precision) || precision < 0 || precision > 2) {
    throw new RangeError('Score precision must be between zero and two decimal places.');
  }
  if (!['HALF_UP', 'HALF_EVEN', 'TOWARD_ZERO'].includes(roundingMode)) {
    throw new RangeError('Unsupported score rounding mode.');
  }

  const unit = 10n ** BigInt(2 - precision);
  const quotient = value / unit;
  const remainder = value % unit;
  const absoluteRemainder = remainder < 0n ? -remainder : remainder;
  if (roundingMode === 'TOWARD_ZERO' || absoluteRemainder * 2n < unit) {
    return quotient * unit;
  }

  const isHalfway = absoluteRemainder * 2n === unit;
  if (roundingMode === 'HALF_EVEN' && isHalfway && (quotient < 0n ? -quotient : quotient) % 2n === 0n) {
    return quotient * unit;
  }

  return (quotient + (value < 0n ? -1n : 1n)) * unit;
}

function getSelectedOptionIds(answer) {
  return (answer?.selectedOptions || answer?.selectedOptionIds || [])
    .map((option) => (typeof option === 'string' ? option : option.assessmentQuestionOptionId));
}

function gradeObjectiveQuestion(question, answer, gradingPolicy) {
  if (!OBJECTIVE_QUESTION_TYPES.includes(question.questionType)) {
    throw new TypeError('Only single-choice, multiple-choice, and true/false questions can be auto-graded.');
  }
  if (gradingPolicy !== 'EXACT_MATCH') {
    throw httpError(422, 'The assessment uses an unsupported objective grading policy.');
  }
  if (question.gradingMode !== 'AUTOMATIC') {
    throw httpError(422, 'An objective question is not configured for automatic grading.');
  }

  const correctIds = new Set(
    question.options.filter((option) => option.isCorrect).map((option) => option.id),
  );
  const validIds = new Set(question.options.map((option) => option.id));
  if (
    correctIds.size === 0
    || (question.questionType !== 'MULTIPLE_CHOICE' && correctIds.size !== 1)
  ) {
    throw httpError(422, 'An objective question has an invalid answer key.');
  }

  const selectedIds = new Set(getSelectedOptionIds(answer));
  if ([...selectedIds].some((optionId) => !validIds.has(optionId))) {
    throw httpError(422, 'An answer contains an option outside its question snapshot.');
  }

  const maximumMinorUnits = toMinorUnits(question.marks);
  const negativeMinorUnits = toMinorUnits(question.negativeMarks ?? 0);
  if (maximumMinorUnits < 0n || negativeMinorUnits < 0n) {
    throw httpError(422, 'An objective question has invalid marks configuration.');
  }

  const attempted = selectedIds.size > 0;
  const correct = attempted
    && selectedIds.size === correctIds.size
    && [...selectedIds].every((optionId) => correctIds.has(optionId));
  const awardedMinorUnits = correct
    ? maximumMinorUnits
    : attempted
      ? -negativeMinorUnits
      : 0n;

  return {
    attempted,
    correct,
    maximumMinorUnits,
    awardedMinorUnits,
  };
}

function isScoreVisible(assessment, result, now = new Date()) {
  if (result?.status === 'WITHHELD') return false;
  if (assessment.resultVisibility === 'IMMEDIATE') return true;
  if (assessment.resultVisibility === 'AFTER_CLOSE') {
    return Boolean(assessment.closesAt && assessment.closesAt <= now);
  }
  return assessment.resultVisibility === 'AFTER_RELEASE' && result?.status === 'RELEASED';
}

async function evaluateSubmittedAttempt(tx, attemptId, submittedAt) {
  const attempt = await tx.assessmentAttempt.findUnique({
    where: { id: attemptId },
    select: { id: true, assessmentId: true },
  });
  if (!attempt) throw httpError(404, 'Assessment attempt not found.');

  const assessment = await tx.assessment.findUnique({
    where: { id: attempt.assessmentId },
    select: {
      objectiveGradingPolicy: true,
      allowNegativeTotalScore: true,
      unansweredAnswerPolicy: true,
      scorePrecision: true,
      scoreRoundingMode: true,
      totalMarks: true,
      passingScore: true,
    },
  });
  if (!assessment) throw httpError(404, 'Assessment not found.');
  if (assessment.unansweredAnswerPolicy !== 'ZERO_SCORE') {
    throw httpError(422, 'The assessment uses an unsupported unanswered-answer policy.');
  }

  const [questions, answers, currentEvaluations] = await Promise.all([
    tx.assessmentQuestion.findMany({
      where: { assessmentId: attempt.assessmentId },
      orderBy: { position: 'asc' },
      select: {
        id: true,
        questionType: true,
        gradingMode: true,
        marks: true,
        negativeMarks: true,
        options: { select: { id: true, isCorrect: true } },
      },
    }),
    tx.assessmentAnswer.findMany({
      where: { assessmentAttemptId: attemptId },
      select: {
        assessmentQuestionId: true,
        selectedOptions: { select: { assessmentQuestionOptionId: true } },
      },
    }),
    tx.assessmentEvaluation.findMany({
      where: { assessmentAttemptId: attemptId },
      select: { id: true, assessmentQuestionId: true, score: true, status: true },
    }),
  ]);
  if (!questions.length) throw httpError(422, 'An assessment with no questions cannot be evaluated.');

  const answersByQuestion = new Map(answers.map((answer) => [answer.assessmentQuestionId, answer]));
  const evaluationsByQuestion = new Map(currentEvaluations.map((evaluation) => [
    evaluation.assessmentQuestionId,
    evaluation,
  ]));

  for (const question of questions) {
    if (evaluationsByQuestion.has(question.id)) continue;

    const isObjective = OBJECTIVE_QUESTION_TYPES.includes(question.questionType);
    const grade = isObjective
      ? gradeObjectiveQuestion(question, answersByQuestion.get(question.id), assessment.objectiveGradingPolicy)
      : null;
    const score = grade ? fromMinorUnits(grade.awardedMinorUnits) : '0.00';
    const status = grade ? 'COMPLETED' : 'PENDING';
    const evaluatedAt = grade ? submittedAt : null;
    const evaluation = await tx.assessmentEvaluation.create({
      data: {
        assessmentAttemptId: attemptId,
        assessmentQuestionId: question.id,
        assessmentId: attempt.assessmentId,
        score,
        status,
        evaluatedAt,
        revisions: {
          create: {
            revision: 1,
            score,
            status,
            evaluatedAt,
          },
        },
      },
      select: { id: true, assessmentQuestionId: true, score: true, status: true },
    });
    evaluationsByQuestion.set(question.id, evaluation);
  }

  const allQuestionsEvaluated = questions.every(
    (question) => evaluationsByQuestion.get(question.id)?.status === 'COMPLETED',
  );
  if (!allQuestionsEvaluated) return;

  let totalMinorUnits = questions.reduce(
    (sum, question) => sum + toMinorUnits(evaluationsByQuestion.get(question.id).score),
    0n,
  );
  if (!assessment.allowNegativeTotalScore && totalMinorUnits < 0n) totalMinorUnits = 0n;
  totalMinorUnits = roundMinorUnits(
    totalMinorUnits,
    assessment.scorePrecision,
    assessment.scoreRoundingMode,
  );

  const rawMaximum = assessment.totalMarks;
  // When totalMarks is not configured, the question marks are already summed in
  // minor units — they must not be converted a second time.
  const maximumMinorUnits = rawMaximum != null
    ? roundMinorUnits(
      toMinorUnits(rawMaximum),
      assessment.scorePrecision,
      assessment.scoreRoundingMode,
    )
    : questions.reduce(
      (sum, question) => sum + toMinorUnits(question.marks),
      0n,
    );
  const totalScore = fromMinorUnits(totalMinorUnits);
  const maximumScore = fromMinorUnits(maximumMinorUnits);
  const passingScore = assessment.passingScore === null
    || totalMinorUnits >= toMinorUnits(assessment.passingScore);
  const existingResult = await tx.assessmentResult.findUnique({
    where: { assessmentAttemptId: attemptId },
    select: { id: true, status: true },
  });

  if (!existingResult) {
    await tx.assessmentResult.create({
      data: {
        assessmentAttemptId: attemptId,
        totalScore,
        maximumScore,
        passed: passingScore,
        status: 'READY',
        evaluatedAt: submittedAt,
      },
    });
  } else if (existingResult.status === 'PENDING') {
    await tx.assessmentResult.update({
      where: { id: existingResult.id },
      data: {
        totalScore,
        maximumScore,
        passed: passingScore,
        status: 'READY',
        evaluatedAt: submittedAt,
      },
    });
  }
}

async function getAttemptEvaluationSummary(tx, attemptId, now = new Date()) {
  const attempt = await tx.assessmentAttempt.findUnique({
    where: { id: attemptId },
    select: { assessmentId: true, status: true },
  });
  if (!attempt) throw httpError(404, 'Assessment attempt not found.');
  if (attempt.status === 'IN_PROGRESS' || attempt.status === 'VOID') {
    return {
      status: 'NOT_EVALUATED',
      objectiveStatus: 'NOT_EVALUATED',
      pendingEvaluationCount: 0,
      pendingManualEvaluationCount: 0,
    };
  }

  const [assessment, questions, evaluations, answers, result] = await Promise.all([
    tx.assessment.findUnique({
      where: { id: attempt.assessmentId },
      select: {
        resultVisibility: true,
        closesAt: true,
        allowNegativeTotalScore: true,
        objectiveGradingPolicy: true,
        scorePrecision: true,
        scoreRoundingMode: true,
      },
    }),
    tx.assessmentQuestion.findMany({
      where: { assessmentId: attempt.assessmentId },
      select: {
        id: true,
        questionType: true,
        gradingMode: true,
        marks: true,
        negativeMarks: true,
        options: { select: { id: true, isCorrect: true } },
      },
    }),
    tx.assessmentEvaluation.findMany({
      where: { assessmentAttemptId: attemptId },
      select: { assessmentQuestionId: true, score: true, status: true },
    }),
    tx.assessmentAnswer.findMany({
      where: { assessmentAttemptId: attemptId },
      select: {
        assessmentQuestionId: true,
        selectedOptions: { select: { assessmentQuestionOptionId: true } },
      },
    }),
    tx.assessmentResult.findUnique({
      where: { assessmentAttemptId: attemptId },
      select: {
        totalScore: true,
        maximumScore: true,
        passed: true,
        status: true,
      },
    }),
  ]);

  const evaluationByQuestion = new Map(evaluations.map((evaluation) => [
    evaluation.assessmentQuestionId,
    evaluation,
  ]));
  if (!assessment) throw httpError(404, 'Assessment not found.');
  const answerByQuestion = new Map(answers.map((answer) => [answer.assessmentQuestionId, answer]));
  const objectiveQuestions = questions.filter((question) => (
    OBJECTIVE_QUESTION_TYPES.includes(question.questionType)
  ));
  const pendingEvaluationCount = questions.filter(
    (question) => evaluationByQuestion.get(question.id)?.status !== 'COMPLETED',
  ).length;
  const pendingManualEvaluationCount = questions.filter((question) => (
    question.gradingMode === 'MANUAL'
    && evaluationByQuestion.get(question.id)?.status !== 'COMPLETED'
  )).length;
  const completedObjectiveCount = objectiveQuestions.filter(
    (question) => evaluationByQuestion.get(question.id)?.status === 'COMPLETED',
  ).length;
  const objectiveStatus = objectiveQuestions.length === 0
    ? 'NOT_APPLICABLE'
    : completedObjectiveCount === objectiveQuestions.length
      ? 'AUTOMATICALLY_EVALUATED'
      : 'PENDING';
  const status = pendingEvaluationCount === 0
    ? 'COMPLETED'
    : pendingManualEvaluationCount > 0
      ? 'AWAITING_MANUAL'
      : 'PENDING';
  const summary = {
    status,
    objectiveStatus,
    pendingEvaluationCount,
    pendingManualEvaluationCount,
  };

  if (!isScoreVisible(assessment, result, now)) return summary;

  if (objectiveStatus === 'AUTOMATICALLY_EVALUATED') {
    let objectiveMaximum = 0n;
    let objectiveAwarded = 0n;
    let attemptedQuestions = 0;
    let correctAnswers = 0;
    for (const question of objectiveQuestions) {
      const evaluation = evaluationByQuestion.get(question.id);
      if (evaluation?.status !== 'COMPLETED') continue;
      const grade = gradeObjectiveQuestion(
        question,
        answerByQuestion.get(question.id),
        assessment.objectiveGradingPolicy,
      );
      objectiveMaximum += grade.maximumMinorUnits;
      objectiveAwarded += toMinorUnits(evaluation.score);
      if (grade.attempted) attemptedQuestions += 1;
      if (grade.correct) correctAnswers += 1;
    }
    if (!assessment.allowNegativeTotalScore && objectiveAwarded < 0n) objectiveAwarded = 0n;
    objectiveAwarded = roundMinorUnits(
      objectiveAwarded,
      assessment.scorePrecision,
      assessment.scoreRoundingMode,
    );
    summary.objective = {
      totalQuestions: objectiveQuestions.length,
      attemptedQuestions,
      correctAnswers,
      incorrectAnswers: attemptedQuestions - correctAnswers,
      unansweredQuestions: objectiveQuestions.length - attemptedQuestions,
      maximumMarks: fromMinorUnits(roundMinorUnits(
        objectiveMaximum,
        assessment.scorePrecision,
        assessment.scoreRoundingMode,
      )),
      awardedMarks: fromMinorUnits(objectiveAwarded),
    };
  }

  if (result && ['READY', 'RELEASED'].includes(result.status)) {
    summary.result = {
      status: result.status,
      totalScore: result.totalScore.toString(),
      maximumScore: result.maximumScore.toString(),
      passed: result.passed,
    };
  }
  return summary;
}

async function getAttemptEvaluationStatuses(tx, attempts, totalQuestions, objectiveQuestionCount) {
  if (!attempts.length) return new Map();
  const evaluations = await tx.assessmentEvaluation.findMany({
    where: { assessmentAttemptId: { in: attempts.map((attempt) => attempt.id) } },
    select: {
      assessmentAttemptId: true,
      assessmentQuestionId: true,
      status: true,
      question: { select: { questionType: true, gradingMode: true } },
    },
  });
  const byAttempt = new Map();
  for (const evaluation of evaluations) {
    if (!byAttempt.has(evaluation.assessmentAttemptId)) byAttempt.set(evaluation.assessmentAttemptId, []);
    byAttempt.get(evaluation.assessmentAttemptId).push(evaluation);
  }
  return new Map(attempts.map((attempt) => {
    const attemptEvaluations = byAttempt.get(attempt.id) || [];
    if (attempt.status === 'IN_PROGRESS' || attempt.status === 'VOID') {
      return [attempt.id, {
        status: 'NOT_EVALUATED',
        objectiveStatus: 'NOT_EVALUATED',
      }];
    }
    const completedObjectives = attemptEvaluations.filter((evaluation) => (
      OBJECTIVE_QUESTION_TYPES.includes(evaluation.question.questionType)
      && evaluation.status === 'COMPLETED'
    )).length;
    const pendingManual = attemptEvaluations.some((evaluation) => (
      evaluation.question.gradingMode === 'MANUAL' && evaluation.status !== 'COMPLETED'
    ));
    const pending = attemptEvaluations.length < totalQuestions
      || attemptEvaluations.some((evaluation) => evaluation.status !== 'COMPLETED');
    return [attempt.id, {
      status: pending ? (pendingManual ? 'AWAITING_MANUAL' : 'PENDING') : 'COMPLETED',
      objectiveStatus: objectiveQuestionCount === 0
        ? 'NOT_APPLICABLE'
        : completedObjectives === objectiveQuestionCount
          ? 'AUTOMATICALLY_EVALUATED'
          : 'PENDING',
    }];
  }));
}

module.exports = {
  OBJECTIVE_QUESTION_TYPES,
  SUBMITTED_ATTEMPT_STATUSES,
  evaluateSubmittedAttempt,
  fromMinorUnits,
  getAttemptEvaluationStatuses,
  getAttemptEvaluationSummary,
  gradeObjectiveQuestion,
  isScoreVisible,
  roundMinorUnits,
  toMinorUnits,
};
