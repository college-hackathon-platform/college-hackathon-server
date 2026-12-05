function decimalValue(value) {
  return value === null || value === undefined ? value : value.toString();
}

function serializeAssessment(assessment) {
  return {
    id: assessment.id,
    creatorId: assessment.creatorId,
    eventId: assessment.eventId,
    title: assessment.title,
    instructions: assessment.instructions,
    status: assessment.status,
    enrollmentPolicy: assessment.enrollmentPolicy,
    opensAt: assessment.opensAt,
    closesAt: assessment.closesAt,
    durationMinutes: assessment.durationMinutes,
    maxAttempts: assessment.maxAttempts,
    passingScore: decimalValue(assessment.passingScore),
    totalMarks: decimalValue(assessment.totalMarks),
    objectiveGradingPolicy: assessment.objectiveGradingPolicy,
    allowNegativeTotalScore: assessment.allowNegativeTotalScore,
    unansweredAnswerPolicy: assessment.unansweredAnswerPolicy,
    scorePrecision: assessment.scorePrecision,
    scoreRoundingMode: assessment.scoreRoundingMode,
    resultVisibility: assessment.resultVisibility,
    version: assessment.version,
    publishedAt: assessment.publishedAt,
    archivedAt: assessment.archivedAt,
    createdAt: assessment.createdAt,
    updatedAt: assessment.updatedAt,
    ...(assessment.event ? { event: assessment.event } : {}),
    ...(assessment._count ? { counts: assessment._count } : {}),
    ...(assessment.gradingSummary ? { gradingSummary: assessment.gradingSummary } : {}),
  };
}

function serializeQuestionBank(bank) {
  return {
    id: bank.id,
    ownerId: bank.ownerId,
    name: bank.name,
    visibility: bank.visibility,
    questionCount: bank._count?.questions ?? undefined,
    createdAt: bank.createdAt,
    updatedAt: bank.updatedAt,
  };
}

function serializeQuestionContent(question) {
  return {
    id: question.id,
    questionType: question.questionType,
    prompt: question.prompt,
    position: question.position,
    marks: decimalValue(question.marks ?? question.defaultMarks),
    negativeMarks: decimalValue(question.negativeMarks),
    gradingMode: question.gradingMode,
    shortAnswerMatchMode: question.shortAnswerMatchMode,
    options: (question.options || []).map((option) => ({
      id: option.id,
      position: option.position,
      text: option.text,
    })),
  };
}

function serializeQuestionForAdmin(question) {
  return {
    ...serializeQuestionContent(question),
    questionBankQuestionId: question.questionBankQuestionId,
    rubric: question.rubric,
    options: (question.options || []).map((option) => ({
      id: option.id,
      position: option.position,
      text: option.text,
      isCorrect: option.isCorrect,
    })),
  };
}

function serializeBankQuestionForAdmin(question) {
  return {
    id: question.id,
    questionBankId: question.questionBankId,
    questionType: question.questionType,
    prompt: question.prompt,
    defaultMarks: decimalValue(question.defaultMarks),
    negativeMarks: decimalValue(question.negativeMarks),
    gradingMode: question.gradingMode,
    shortAnswerMatchMode: question.shortAnswerMatchMode,
    rubric: question.rubric,
    options: (question.options || []).map((option) => ({
      id: option.id,
      position: option.position,
      text: option.text,
      isCorrect: option.isCorrect,
    })),
    createdAt: question.createdAt,
    updatedAt: question.updatedAt,
  };
}

function serializeQuestionForParticipant(question) {
  return {
    id: question.id,
    questionType: question.questionType,
    prompt: question.prompt,
    position: question.position,
    marks: decimalValue(question.marks ?? question.defaultMarks),
    options: (question.options || []).map((option) => ({
      id: option.id,
      position: option.position,
      text: option.text,
    })),
  };
}

function serializeBankOption(option) {
  return {
    id: option.id,
    questionBankQuestionId: option.questionBankQuestionId,
    position: option.position,
    text: option.text,
    isCorrect: option.isCorrect,
    createdAt: option.createdAt,
    updatedAt: option.updatedAt,
  };
}

module.exports = {
  serializeBankOption,
  serializeAssessment,
  serializeBankQuestionForAdmin,
  serializeQuestionBank,
  serializeQuestionContent,
  serializeQuestionForAdmin,
  serializeQuestionForParticipant,
};
