const { createHash } = require('node:crypto');
const prisma = require('../../config/database');
const { httpError, lockAssessment } = require('./assessment.access');
const gradingService = require('./assessment.grading.service');
const enrollmentService = require('./assessment.enrollment.service');

const ATTEMPT_SELECT = {
  id: true,
  assessmentEnrollmentId: true,
  assessmentId: true,
  attemptNumber: true,
  status: true,
  assessmentVersion: true,
  startedAt: true,
  expiresAt: true,
  submittedAt: true,
  enrollment: {
    select: {
      userId: true,
      assessment: {
        select: {
          id: true,
          title: true,
          instructions: true,
        },
      },
    },
  },
  submission: {
    select: {
      source: true,
      submittedAt: true,
    },
  },
};

async function lockEnrollment(tx, enrollmentId) {
  await tx.$queryRaw`
    SELECT "id" FROM "AssessmentEnrollment"
    WHERE "id" = ${enrollmentId}::uuid
    FOR UPDATE
  `;
}

async function lockAttempt(tx, attemptId) {
  await tx.$queryRaw`
    SELECT "id" FROM "AssessmentAttempt"
    WHERE "id" = ${attemptId}::uuid
    FOR UPDATE
  `;
}

function isAnswered(answer) {
  return Boolean(
    answer
    && (
      (typeof answer.answerText === 'string' && answer.answerText.trim().length > 0)
      || (answer.selectedOptions && answer.selectedOptions.length > 0)
    ),
  );
}

async function getAttemptForStudent(db, attemptId, userId) {
  const attempt = await db.assessmentAttempt.findFirst({
    where: { id: attemptId, enrollment: { is: { userId } } },
    select: ATTEMPT_SELECT,
  });
  if (!attempt) throw httpError(404, 'Assessment attempt not found.');
  return attempt;
}

async function createAnswerHash(tx, attemptId) {
  const answers = await tx.assessmentAnswer.findMany({
    where: { assessmentAttemptId: attemptId },
    select: {
      assessmentQuestionId: true,
      answerText: true,
      revision: true,
      selectedOptions: { select: { assessmentQuestionOptionId: true } },
    },
    orderBy: { assessmentQuestionId: 'asc' },
  });
  const canonical = answers.map((answer) => ({
    questionId: answer.assessmentQuestionId,
    answerText: answer.answerText,
    revision: answer.revision,
    optionIds: answer.selectedOptions
      .map((option) => option.assessmentQuestionOptionId)
      .sort(),
  }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

async function finalizeAttempt(tx, attempt, source, submittedAt) {
  // Ensure every assessment question has an answer row so that unanswered
  // descriptive questions can still receive a manual evaluation. The rows are
  // created before the submission hash is computed.
  const [questions, existingAnswers] = await Promise.all([
    tx.assessmentQuestion.findMany({
      where: { assessmentId: attempt.assessmentId },
      select: { id: true },
    }),
    tx.assessmentAnswer.findMany({
      where: { assessmentAttemptId: attempt.id },
      select: { assessmentQuestionId: true },
    }),
  ]);
  const answeredQuestionIds = new Set(existingAnswers.map((answer) => answer.assessmentQuestionId));
  const missingQuestions = questions.filter((question) => !answeredQuestionIds.has(question.id));
  if (missingQuestions.length) {
    await tx.assessmentAnswer.createMany({
      data: missingQuestions.map((question) => ({
        assessmentAttemptId: attempt.id,
        assessmentQuestionId: question.id,
        assessmentId: attempt.assessmentId,
      })),
    });
  }

  const submission = await tx.assessmentSubmission.findUnique({
    where: { assessmentAttemptId: attempt.id },
    select: { id: true, source: true, submittedAt: true },
  });
  const timestamp = submission?.submittedAt || submittedAt;
  const finalSource = submission?.source || source;
  if (!submission) {
    await tx.assessmentSubmission.create({
      data: {
        assessmentAttemptId: attempt.id,
        source,
        answerHash: await createAnswerHash(tx, attempt.id),
        submittedAt,
      },
    });
  }
  const status = finalSource === 'SYSTEM' ? 'AUTO_SUBMITTED' : 'SUBMITTED';
  const finalizedAttempt = await tx.assessmentAttempt.update({
    where: { id: attempt.id },
    data: { status, submittedAt: timestamp },
    select: ATTEMPT_SELECT,
  });
  await gradingService.evaluateSubmittedAttempt(tx, attempt.id, timestamp);
  return finalizedAttempt;
}

async function finalizeExpiredAttempts(tx, enrollmentId, now) {
  const expiredIds = await tx.$queryRaw`
    SELECT "id" FROM "AssessmentAttempt"
    WHERE "assessmentEnrollmentId" = ${enrollmentId}::uuid
      AND "status" = 'IN_PROGRESS'
      AND "expiresAt" <= ${now}
    FOR UPDATE
  `;
  for (const { id } of expiredIds) {
    const attempt = await tx.assessmentAttempt.findUnique({
      where: { id },
      select: ATTEMPT_SELECT,
    });
    if (attempt?.status === 'IN_PROGRESS' && attempt.expiresAt <= now) {
      await finalizeAttempt(tx, attempt, 'SYSTEM', attempt.expiresAt);
    }
  }
}

async function buildAttemptPayload(tx, attempt) {
  const questions = await tx.assessmentQuestion.findMany({
    where: { assessmentId: attempt.assessmentId },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      questionType: true,
      prompt: true,
      position: true,
      marks: true,
      negativeMarks: true,
      options: {
        orderBy: { position: 'asc' },
        select: { id: true, position: true, text: true },
      },
    },
  });
  const answers = await tx.assessmentAnswer.findMany({
    where: { assessmentAttemptId: attempt.id },
    select: {
      id: true,
      assessmentQuestionId: true,
      answerText: true,
      revision: true,
      savedAt: true,
      selectedOptions: { select: { assessmentQuestionOptionId: true } },
    },
  });
  const answersByQuestion = new Map(answers.map((answer) => [answer.assessmentQuestionId, answer]));
  const answeredCount = answers.filter(isAnswered).length;
  const serverTime = new Date();
  const attemptData = {
    id: attempt.id,
    assessmentId: attempt.assessmentId,
    attemptNumber: attempt.attemptNumber,
    status: attempt.status,
    startedAt: attempt.startedAt,
    expiresAt: attempt.expiresAt,
    submittedAt: attempt.submittedAt,
    serverTime,
    remainingSeconds: attempt.status === 'IN_PROGRESS'
      ? Math.max(0, Math.ceil((attempt.expiresAt.getTime() - serverTime.getTime()) / 1000))
      : 0,
    assessment: attempt.enrollment.assessment,
    progress: {
      totalQuestions: questions.length,
      answeredQuestions: answeredCount,
      unansweredQuestions: questions.length - answeredCount,
    },
  };

  if (attempt.status !== 'IN_PROGRESS') {
    return {
      attempt: {
        ...attemptData,
        evaluation: attempt.status === 'VOID'
          ? null
          : await gradingService.getAttemptEvaluationSummary(tx, attempt.id),
      },
      questions: [],
    };
  }

  return {
    attempt: attemptData,
    questions: questions.map((question) => {
      const saved = answersByQuestion.get(question.id);
      const objective = ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE'].includes(question.questionType);
      return {
        id: question.id,
        questionType: question.questionType,
        prompt: question.prompt,
        position: question.position,
        marks: question.marks.toString(),
        negativeMarks: question.negativeMarks.toString(),
        ...(objective ? {
          options: question.options.map((option) => ({
            id: option.id,
            position: option.position,
            text: option.text,
          })),
        } : {}),
        answer: saved ? {
          answerText: saved.answerText,
          selectedOptionIds: saved.selectedOptions.map((option) => option.assessmentQuestionOptionId),
          revision: saved.revision,
          savedAt: saved.savedAt,
        } : {
          answerText: null,
          selectedOptionIds: [],
          revision: 0,
          savedAt: null,
        },
      };
    }),
  };
}

async function startAssessmentAttempt(userId, assessmentId) {
  const result = await prisma.$transaction(async (tx) => {
    await lockAssessment(tx, assessmentId);
    let context = await enrollmentService.getStudentAttemptContext(tx, userId, assessmentId);
    await lockEnrollment(tx, context.enrollment.id);
    const now = new Date();
    context = await enrollmentService.getStudentAttemptContext(tx, userId, assessmentId, now);
    const { assessment, enrollment } = context;

    if (assessment.opensAt && assessment.opensAt > now) {
      throw httpError(409, 'This assessment has not opened yet.');
    }
    if (assessment.closesAt && assessment.closesAt <= now) {
      throw httpError(409, 'The assessment closing time has passed.');
    }

    const questions = await tx.assessmentQuestion.findMany({
      where: { assessmentId },
      orderBy: { position: 'asc' },
      select: { id: true, questionType: true },
    });
    if (questions.length === 0) throw httpError(422, 'This assessment has no questions.');
    if (questions.some((question) => question.questionType === 'CODING')) {
      throw httpError(422, 'This assessment contains coding questions, which are not supported in the Exam Room yet.');
    }

    const nowExpired = await tx.assessmentAttempt.findMany({
      where: { assessmentEnrollmentId: enrollment.id, status: 'IN_PROGRESS', expiresAt: { lte: now } },
      select: { id: true },
    });
    for (const item of nowExpired) {
      await lockAttempt(tx, item.id);
      const expiredAttempt = await tx.assessmentAttempt.findUnique({
        where: { id: item.id },
        select: ATTEMPT_SELECT,
      });
      if (expiredAttempt?.status === 'IN_PROGRESS' && expiredAttempt.expiresAt <= now) {
        await finalizeAttempt(tx, expiredAttempt, 'SYSTEM', expiredAttempt.expiresAt);
      }
    }

    const activeAttempt = await tx.assessmentAttempt.findFirst({
      where: { assessmentEnrollmentId: enrollment.id, status: 'IN_PROGRESS' },
      select: { id: true, expiresAt: true },
    });
    if (activeAttempt) {
      return { activeAttemptId: activeAttempt.id };
    }

    const usedAttempts = await tx.assessmentAttempt.count({
      where: { assessmentEnrollmentId: enrollment.id },
    });
    if (usedAttempts >= assessment.maxAttempts) {
      throw httpError(409, 'The maximum number of attempts has been reached.');
    }

    const durationDeadline = new Date(now.getTime() + assessment.durationMinutes * 60_000);
    const expiresAt = assessment.closesAt && assessment.closesAt < durationDeadline
      ? assessment.closesAt
      : durationDeadline;
    const attempt = await tx.assessmentAttempt.create({
      data: {
        assessmentEnrollmentId: enrollment.id,
        assessmentId,
        attemptNumber: usedAttempts + 1,
        assessmentVersion: assessment.version,
        startedAt: now,
        expiresAt,
      },
      select: ATTEMPT_SELECT,
    });
    return { payload: await buildAttemptPayload(tx, attempt) };
  }, { isolationLevel: 'Serializable', timeout: 15000 });

  if (result.activeAttemptId) {
    const error = httpError(409, 'An active attempt already exists. Resume that attempt instead.');
    error.errors = { attemptId: result.activeAttemptId };
    throw error;
  }
  return result.payload;
}

async function getActiveAssessmentAttempt(userId, assessmentId) {
  await enrollmentService.assertActiveStudent(prisma, userId);
  const enrollment = await prisma.assessmentEnrollment.findUnique({
    where: { assessmentId_userId: { assessmentId, userId } },
    select: { id: true },
  });
  if (!enrollment) throw httpError(404, 'Assessment enrollment not found.');

  return prisma.$transaction(async (tx) => {
    const now = new Date();
    await finalizeExpiredAttempts(tx, enrollment.id, now);
    const attempt = await tx.assessmentAttempt.findFirst({
      where: { assessmentEnrollmentId: enrollment.id, status: 'IN_PROGRESS' },
      orderBy: { attemptNumber: 'desc' },
      select: ATTEMPT_SELECT,
    });
    if (!attempt) return null;
    return (await buildAttemptPayload(tx, attempt)).attempt;
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

async function getAssessmentAttemptHistory(userId, assessmentId) {
  await enrollmentService.assertActiveStudent(prisma, userId);
  const enrollment = await prisma.assessmentEnrollment.findUnique({
    where: { assessmentId_userId: { assessmentId, userId } },
    select: {
      id: true,
      status: true,
      assessment: {
        select: {
          id: true,
          status: true,
          maxAttempts: true,
          opensAt: true,
          closesAt: true,
        },
      },
    },
  });
  if (!enrollment) throw httpError(404, 'Assessment enrollment not found.');

  return prisma.$transaction(async (tx) => {
    const now = new Date();
    await finalizeExpiredAttempts(tx, enrollment.id, now);
    const attempts = await tx.assessmentAttempt.findMany({
      where: { assessmentEnrollmentId: enrollment.id },
      orderBy: { attemptNumber: 'desc' },
      select: {
        id: true,
        assessmentId: true,
        attemptNumber: true,
        status: true,
        startedAt: true,
        expiresAt: true,
        submittedAt: true,
        answers: {
          select: {
            answerText: true,
            selectedOptions: { select: { assessmentQuestionOptionId: true } },
          },
        },
      },
    });
    const questionCount = await tx.assessmentQuestion.count({ where: { assessmentId } });
    const objectiveQuestionCount = await tx.assessmentQuestion.count({
      where: { assessmentId, questionType: { in: gradingService.OBJECTIVE_QUESTION_TYPES } },
    });
    const evaluationStatuses = await gradingService.getAttemptEvaluationStatuses(
      tx,
      attempts,
      questionCount,
      objectiveQuestionCount,
    );
    const usedAttempts = attempts.length;
    const active = attempts.some((attempt) => attempt.status === 'IN_PROGRESS');
    const codingQuestion = await tx.assessmentQuestion.findFirst({
      where: { assessmentId, questionType: 'CODING' },
      select: { id: true },
    });
    let startBlockedReason = null;
    if (codingQuestion) startBlockedReason = 'Assessments with coding questions are not supported in the Exam Room yet.';
    else if (questionCount === 0) startBlockedReason = 'This assessment does not contain any questions.';
    else if (active) startBlockedReason = 'An active attempt already exists. Resume it to continue.';
    else if (enrollment.status !== 'ENROLLED') startBlockedReason = 'An active enrollment is required to start an attempt.';
    else if (enrollment.assessment.status !== 'PUBLISHED') startBlockedReason = 'This assessment is not currently published.';
    else if (enrollment.assessment.opensAt && enrollment.assessment.opensAt > now) startBlockedReason = 'This assessment has not opened yet.';
    else if (enrollment.assessment.closesAt && enrollment.assessment.closesAt <= now) startBlockedReason = 'The assessment closing time has passed.';
    else if (usedAttempts >= enrollment.assessment.maxAttempts) startBlockedReason = 'The maximum number of attempts has been reached.';

    if (!startBlockedReason) {
      try {
        await enrollmentService.getStudentAttemptContext(tx, userId, assessmentId, now);
      } catch (error) {
        if ([403, 404, 409].includes(error.statusCode)) startBlockedReason = error.message;
        else throw error;
      }
    }

    return {
      attempts: attempts.map((attempt) => ({
        id: attempt.id,
        assessmentId: attempt.assessmentId,
        attemptNumber: attempt.attemptNumber,
        status: attempt.status,
        startedAt: attempt.startedAt,
        expiresAt: attempt.expiresAt,
        submittedAt: attempt.submittedAt,
        progress: {
          totalQuestions: questionCount,
          answeredQuestions: attempt.answers.filter(isAnswered).length,
          unansweredQuestions: questionCount - attempt.answers.filter(isAnswered).length,
        },
        evaluation: evaluationStatuses.get(attempt.id),
      })),
      maxAttempts: enrollment.assessment.maxAttempts,
      usedAttempts,
      remainingAttempts: Math.max(0, enrollment.assessment.maxAttempts - usedAttempts),
      canStart: !startBlockedReason,
      startBlockedReason,
    };
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

async function getAssessmentAttempt(userId, attemptId) {
  await enrollmentService.assertActiveStudent(prisma, userId);
  return prisma.$transaction(async (tx) => {
    let attempt = await getAttemptForStudent(tx, attemptId, userId);
    await lockAttempt(tx, attemptId);
    attempt = await getAttemptForStudent(tx, attemptId, userId);
    const now = new Date();
    if (attempt.status === 'IN_PROGRESS' && attempt.expiresAt <= now) {
      attempt = await finalizeAttempt(tx, attempt, 'SYSTEM', attempt.expiresAt);
    }
    return buildAttemptPayload(tx, attempt);
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

async function saveAssessmentAnswer(userId, attemptId, questionId, payload) {
  await enrollmentService.assertActiveStudent(prisma, userId);
  const result = await prisma.$transaction(async (tx) => {
    let attempt = await getAttemptForStudent(tx, attemptId, userId);
    await lockAttempt(tx, attemptId);
    attempt = await getAttemptForStudent(tx, attemptId, userId);
    const now = new Date();
    if (attempt.status === 'IN_PROGRESS' && attempt.expiresAt <= now) {
      await finalizeAttempt(tx, attempt, 'SYSTEM', attempt.expiresAt);
      return { expired: true };
    }
    if (attempt.status !== 'IN_PROGRESS') throw httpError(409, 'Answers cannot be changed after submission.');

    const question = await tx.assessmentQuestion.findFirst({
      where: { id: questionId, assessmentId: attempt.assessmentId },
      select: {
        id: true,
        questionType: true,
        options: { select: { id: true } },
      },
    });
    if (!question) throw httpError(404, 'Question not found in this attempt.');

    const choiceQuestion = ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE'].includes(question.questionType);
    const selectedOptionIds = payload.selectedOptionIds || [];
    if (choiceQuestion) {
      if (payload.answerText !== undefined) {
        throw httpError(422, 'This question requires selecting an option.');
      }
      if (
        ['SINGLE_CHOICE', 'TRUE_FALSE'].includes(question.questionType)
        && selectedOptionIds.length > 1
      ) {
        throw httpError(422, 'Select only one option for this question.');
      }
      if (selectedOptionIds.some((id) => !question.options.some((option) => option.id === id))) {
        throw httpError(422, 'One or more selected options do not belong to this question.');
      }
    } else {
      if (payload.selectedOptionIds !== undefined && selectedOptionIds.length > 0) {
        throw httpError(422, 'This question requires a text response.');
      }
      if (payload.answerText === undefined) {
        throw httpError(422, 'A text response is required for this question.');
      }
    }

    const existing = await tx.assessmentAnswer.findUnique({
      where: {
        assessmentAttemptId_assessmentQuestionId: {
          assessmentAttemptId: attemptId,
          assessmentQuestionId: questionId,
        },
      },
      select: { id: true, revision: true },
    });
    const currentRevision = existing?.revision || 0;
    if (payload.expectedRevision !== currentRevision) {
      const error = httpError(409, 'This answer changed elsewhere. Reload the saved response before retrying.');
      error.errors = { currentRevision };
      throw error;
    }

    const answerData = {
      answerText: choiceQuestion ? null : (payload.answerText ?? ''),
      savedAt: now,
      revision: currentRevision + 1,
    };
    let answer;
    if (existing) {
      answer = await tx.assessmentAnswer.update({
        where: { id: existing.id },
        data: answerData,
        select: { id: true, answerText: true, revision: true, savedAt: true },
      });
      await tx.assessmentAnswerOption.deleteMany({ where: { assessmentAnswerId: existing.id } });
    } else {
      answer = await tx.assessmentAnswer.create({
        data: {
          assessmentAttemptId: attemptId,
          assessmentQuestionId: questionId,
          assessmentId: attempt.assessmentId,
          ...answerData,
        },
        select: { id: true, answerText: true, revision: true, savedAt: true },
      });
    }
    if (selectedOptionIds.length) {
      await tx.assessmentAnswerOption.createMany({
        data: selectedOptionIds.map((optionId) => ({
          assessmentAnswerId: answer.id,
          assessmentQuestionOptionId: optionId,
          assessmentQuestionId: questionId,
        })),
      });
    }
    return {
      answer: {
        questionId,
        answerText: answer.answerText,
        selectedOptionIds,
        revision: answer.revision,
        savedAt: answer.savedAt,
      },
    };
  }, { isolationLevel: 'Serializable', timeout: 15000 });
  if (result.expired) throw httpError(422, 'The attempt deadline has passed; the attempt was submitted automatically.');
  return result;
}

async function getSubmissionSummary(tx, attempt) {
  const [questionCount, answers] = await Promise.all([
    tx.assessmentQuestion.count({ where: { assessmentId: attempt.assessmentId } }),
    tx.assessmentAnswer.findMany({
      where: { assessmentAttemptId: attempt.id },
      select: {
        answerText: true,
        selectedOptions: { select: { assessmentQuestionOptionId: true } },
      },
    }),
  ]);
  const answeredQuestions = answers.filter(isAnswered).length;
  return {
    assessmentId: attempt.assessmentId,
    assessmentTitle: attempt.enrollment.assessment.title,
    attemptId: attempt.id,
    attemptNumber: attempt.attemptNumber,
    status: attempt.status,
    source: attempt.submission?.source || (attempt.status === 'AUTO_SUBMITTED' ? 'SYSTEM' : 'STUDENT'),
    submittedAt: attempt.submission?.submittedAt || attempt.submittedAt,
    totalQuestions: questionCount,
    answeredQuestions,
    unansweredQuestions: questionCount - answeredQuestions,
    evaluation: await gradingService.getAttemptEvaluationSummary(tx, attempt.id),
  };
}

async function submitAssessmentAttempt(userId, attemptId) {
  await enrollmentService.assertActiveStudent(prisma, userId);
  return prisma.$transaction(async (tx) => {
    let attempt = await getAttemptForStudent(tx, attemptId, userId);
    await lockAttempt(tx, attemptId);
    attempt = await getAttemptForStudent(tx, attemptId, userId);
    const now = new Date();
    if (attempt.status === 'IN_PROGRESS') {
      if (attempt.expiresAt <= now) {
        attempt = await finalizeAttempt(tx, attempt, 'SYSTEM', attempt.expiresAt);
      } else {
        attempt = await finalizeAttempt(tx, attempt, 'STUDENT', now);
      }
    } else if (attempt.status === 'VOID') {
      throw httpError(409, 'This attempt has been voided and cannot be submitted.');
    }
    const refreshed = await getAttemptForStudent(tx, attemptId, userId);
    return { submission: await getSubmissionSummary(tx, refreshed) };
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

module.exports = {
  getActiveAssessmentAttempt,
  getAssessmentAttempt,
  getAssessmentAttemptHistory,
  saveAssessmentAnswer,
  startAssessmentAttempt,
  submitAssessmentAttempt,
};
