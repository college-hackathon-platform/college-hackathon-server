const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const test = require('node:test');

require('dotenv').config({ quiet: true });

const prisma = require('../../config/database');
const { generateAccessToken } = require('../../utils/token');
const gradingService = require('./assessment.grading.service');

const integrationEnabled = process.env.ASSESSMENT_INTEGRATION_TESTS === '1';

function requestJson(port, method, path, token, body) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
    }, (response) => {
      let rawBody = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { rawBody += chunk; });
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode, body: JSON.parse(rawBody) });
        } catch {
          reject(new Error('The API returned a non-JSON test response.'));
        }
      });
    });
    request.on('error', reject);
    if (body) request.write(JSON.stringify(body));
    request.end();
  });
}

test('student assessment attempt lifecycle integration', { skip: !integrationEnabled }, async (t) => {
  const suffix = randomUUID();
  const userIds = [];
  const assessmentIds = [];
  const enrollmentIds = [];
  const attemptIds = [];
  let server;
  let attemptId;

  async function createUser(role, prefix) {
    const user = await prisma.user.create({
      data: {
        name: `${prefix} ${suffix.slice(0, 8)}`,
        email: `${prefix.toLowerCase()}-${suffix}@example.invalid`,
        passwordHash: `integration-test-${suffix}`,
        role,
        status: 'ACTIVE',
      },
      select: { id: true, role: true },
    });
    userIds.push(user.id);
    return user;
  }

  async function createAssessment(adminId, values = {}) {
    const assessment = await prisma.assessment.create({
      data: {
        creatorId: adminId,
        title: `Attempt test ${suffix.slice(0, 8)}`,
        instructions: 'Complete each question and submit once.',
        status: 'PUBLISHED',
        enrollmentPolicy: 'VOLUNTARY',
        opensAt: new Date(Date.now() - 60_000),
        closesAt: new Date(Date.now() + 60 * 60_000),
        durationMinutes: 20,
        maxAttempts: 2,
        resultVisibility: 'AFTER_RELEASE',
        ...values,
      },
      select: { id: true, closesAt: true },
    });
    assessmentIds.push(assessment.id);
    return assessment;
  }

  async function createEnrollment(assessmentId, studentId) {
    const enrollment = await prisma.assessmentEnrollment.create({
      data: {
        assessmentId,
        userId: studentId,
        source: 'VOLUNTARY',
        status: 'ENROLLED',
        enrolledAt: new Date(),
      },
      select: { id: true },
    });
    enrollmentIds.push(enrollment.id);
    return enrollment;
  }

  async function createQuestions(assessmentId) {
    const choice = await prisma.assessmentQuestion.create({
      data: {
        assessmentId,
        questionType: 'SINGLE_CHOICE',
        prompt: 'Choose one option.',
        position: 1,
        marks: 2,
        gradingMode: 'AUTOMATIC',
        options: {
          create: [
            { position: 1, text: 'Public option', isCorrect: true },
            { position: 2, text: 'Other option', isCorrect: false },
          ],
        },
      },
      select: { id: true, options: { select: { id: true } } },
    });
    const multiple = await prisma.assessmentQuestion.create({
      data: {
        assessmentId,
        questionType: 'MULTIPLE_CHOICE',
        prompt: 'Choose all matching options.',
        position: 2,
        marks: 2,
        gradingMode: 'AUTOMATIC',
        options: {
          create: [
            { position: 1, text: 'First correct option', isCorrect: true },
            { position: 2, text: 'Incorrect option', isCorrect: false },
            { position: 3, text: 'Second correct option', isCorrect: true },
          ],
        },
      },
      select: { id: true, options: { select: { id: true } } },
    });
    const trueFalse = await prisma.assessmentQuestion.create({
      data: {
        assessmentId,
        questionType: 'TRUE_FALSE',
        prompt: 'Choose true or false.',
        position: 3,
        marks: 1,
        gradingMode: 'AUTOMATIC',
        options: {
          create: [
            { position: 1, text: 'True', isCorrect: true },
            { position: 2, text: 'False', isCorrect: false },
          ],
        },
      },
      select: { id: true, options: { select: { id: true } } },
    });
    const short = await prisma.assessmentQuestion.create({
      data: {
        assessmentId,
        questionType: 'SHORT_ANSWER',
        prompt: 'Provide a short answer.',
        position: 4,
        marks: 3,
        gradingMode: 'AUTOMATIC',
        shortAnswerMatchMode: 'EXACT',
        options: {
          create: [{ position: 1, text: `private-answer-${suffix}`, isCorrect: true }],
        },
      },
      select: { id: true, options: { select: { id: true } } },
    });
    const descriptive = await prisma.assessmentQuestion.create({
      data: {
        assessmentId,
        questionType: 'DESCRIPTIVE',
        prompt: 'Explain your reasoning.',
        position: 5,
        marks: 4,
        gradingMode: 'MANUAL',
      },
      select: { id: true },
    });
    return { choice, multiple, trueFalse, short, descriptive };
  }

  try {
    const admin = await createUser('ADMIN', 'admin');
    const student = await createUser('STUDENT', 'student');
    const otherStudent = await createUser('STUDENT', 'other');
    const assessment = await createAssessment(admin.id);
    const enrollment = await createEnrollment(assessment.id, student.id);
    const questions = await createQuestions(assessment.id);
    const app = require('../../app');
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const port = server.address().port;
    const studentToken = generateAccessToken(student);
    const otherToken = generateAccessToken(otherStudent);
    const adminToken = generateAccessToken(admin);
    const base = `/api/v1/student/assessments/${assessment.id}/attempts`;

    await t.test('requires authentication and starts one eligible student attempt', async () => {
      const unauthenticated = await requestJson(port, 'POST', base, null);
      assert.equal(unauthenticated.status, 401);

      const nonStudent = await requestJson(port, 'POST', base, adminToken);
      assert.equal(nonStudent.status, 403);

      const starts = await Promise.all([
        requestJson(port, 'POST', base, studentToken),
        requestJson(port, 'POST', base, studentToken),
      ]);
      const started = starts.find((result) => result.status === 201);
      assert.ok(started);
      assert.ok(starts.some((result) => result.status === 409));
      assert.equal(started.status, 201);
      const attempt = started.body.data.attempt;
      attemptId = attempt.attempt.id;
      attemptIds.push(attemptId);
      assert.equal(attempt.attempt.status, 'IN_PROGRESS');
      assert.equal(attempt.attempt.attemptNumber, 1);
      assert.ok(attempt.attempt.expiresAt);
      assert.equal(attempt.questions.length, 5);
      assert.equal(attempt.questions[0].options[0].text, 'Public option');
      assert.equal(Object.prototype.hasOwnProperty.call(attempt.questions[0].options[0], 'isCorrect'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(attempt.attempt.assessment, 'objectiveGradingPolicy'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(attempt.questions[3], 'shortAnswerMatchMode'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(attempt.questions[3], 'options'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(attempt.questions[4], 'options'), false);
      assert.equal(JSON.stringify(attempt).includes(`private-answer-${suffix}`), false);

      const active = await requestJson(
        port,
        'GET',
        `/api/v1/student/assessments/${assessment.id}/attempts/active`,
        studentToken,
      );
      assert.equal(active.status, 200);
      assert.equal(active.body.data.attempt.id, attemptId);

      const anotherStudent = await requestJson(
        port,
        'GET',
        `/api/v1/student/attempts/${attemptId}`,
        otherToken,
      );
      assert.equal(anotherStudent.status, 404);
    });

    await t.test('validates answer type, option ownership and optimistic revisions', async () => {
      const route = `/api/v1/student/attempts/${attemptId}/answers/${questions.choice.id}`;
      const invalidOption = await requestJson(port, 'PUT', route, studentToken, {
        expectedRevision: 0,
        selectedOptionIds: questions.short.options.map((option) => option.id),
      });
      assert.equal(invalidOption.status, 422);

      const saved = await requestJson(port, 'PUT', route, studentToken, {
        expectedRevision: 0,
        selectedOptionIds: [questions.choice.options[0].id],
      });
      assert.equal(saved.status, 200);
      assert.equal(saved.body.data.answer.revision, 1);

      const stale = await requestJson(port, 'PUT', route, studentToken, {
        expectedRevision: 0,
        selectedOptionIds: [questions.choice.options[1].id],
      });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.errors.currentRevision, 1);

      const concurrentSaves = await Promise.all([
        requestJson(port, 'PUT', route, studentToken, {
          expectedRevision: 1,
          selectedOptionIds: [questions.choice.options[0].id],
        }),
        requestJson(port, 'PUT', route, studentToken, {
          expectedRevision: 1,
          selectedOptionIds: [questions.choice.options[1].id],
        }),
      ]);
      assert.equal(concurrentSaves.filter((result) => result.status === 200).length, 1);
      assert.equal(concurrentSaves.filter((result) => result.status === 409).length, 1);

      const cleared = await requestJson(port, 'PUT', route, studentToken, {
        expectedRevision: 2,
        selectedOptionIds: [],
      });
      assert.equal(cleared.status, 200);

      const multipleAnswer = await requestJson(
        port,
        'PUT',
        `/api/v1/student/attempts/${attemptId}/answers/${questions.multiple.id}`,
        studentToken,
        { expectedRevision: 0, selectedOptionIds: questions.multiple.options.filter((_, index) => index !== 1).map((option) => option.id) },
      );
      assert.equal(multipleAnswer.status, 200);

      const trueFalseAnswer = await requestJson(
        port,
        'PUT',
        `/api/v1/student/attempts/${attemptId}/answers/${questions.trueFalse.id}`,
        studentToken,
        { expectedRevision: 0, selectedOptionIds: [questions.trueFalse.options[1].id] },
      );
      assert.equal(trueFalseAnswer.status, 200);

      const shortAnswer = await requestJson(
        port,
        'PUT',
        `/api/v1/student/attempts/${attemptId}/answers/${questions.short.id}`,
        studentToken,
        { expectedRevision: 0, answerText: 'Student response' },
      );
      assert.equal(shortAnswer.status, 200);

      const descriptiveAnswer = await requestJson(
        port,
        'PUT',
        `/api/v1/student/attempts/${attemptId}/answers/${questions.descriptive.id}`,
        studentToken,
        { expectedRevision: 0, answerText: 'A longer student response.' },
      );
      assert.equal(descriptiveAnswer.status, 200);

      const restored = await requestJson(port, 'GET', `/api/v1/student/attempts/${attemptId}`, studentToken);
      assert.equal(restored.status, 200);
      assert.deepEqual(restored.body.data.questions[0].answer.selectedOptionIds, []);
      assert.equal(restored.body.data.questions[1].answer.selectedOptionIds.length, 2);
      assert.equal(restored.body.data.questions[2].answer.selectedOptionIds[0], questions.trueFalse.options[1].id);
      assert.equal(restored.body.data.questions[3].answer.answerText, 'Student response');
      assert.equal(restored.body.data.questions[4].answer.answerText, 'A longer student response.');
      assert.equal(JSON.stringify(restored.body.data).includes('isCorrect'), false);
    });

    await t.test('submission is idempotent and freezes saved answers', async () => {
      const path = `/api/v1/student/attempts/${attemptId}/submit`;
      const [first, repeated] = await Promise.all([
        requestJson(port, 'POST', path, studentToken),
        requestJson(port, 'POST', path, studentToken),
      ]);
      assert.ok([200, 409].includes(first.status));
      assert.ok([200, 409].includes(repeated.status));
      assert.equal(await prisma.assessmentSubmission.count({ where: { assessmentAttemptId: attemptId } }), 1);
      const submittedAttempt = await requestJson(port, 'GET', `/api/v1/student/attempts/${attemptId}`, studentToken);
      assert.equal(submittedAttempt.status, 200);
      assert.equal(submittedAttempt.body.data.attempt.progress.answeredQuestions, 4);
      assert.equal(submittedAttempt.body.data.attempt.evaluation.status, 'AWAITING_MANUAL');
      assert.equal(submittedAttempt.body.data.attempt.evaluation.objectiveStatus, 'AUTOMATICALLY_EVALUATED');
      assert.equal(submittedAttempt.body.data.attempt.evaluation.pendingEvaluationCount, 2);
      assert.equal(submittedAttempt.body.data.attempt.evaluation.pendingManualEvaluationCount, 1);
      assert.equal(Object.hasOwn(submittedAttempt.body.data.attempt.evaluation, 'objective'), false);
      assert.equal(Object.hasOwn(submittedAttempt.body.data.attempt.evaluation, 'result'), false);
      assert.equal(
        (await requestJson(port, 'GET', `/api/v1/student/attempts/${attemptId}`, otherToken)).status,
        404,
      );
      assert.equal(
        (await requestJson(port, 'PUT', `/api/v1/student/attempts/${attemptId}/evaluation`, studentToken, {
          score: 999,
          feedback: 'forged',
          status: 'COMPLETED',
        })).status,
        404,
      );
      const evaluationRows = await prisma.assessmentEvaluation.findMany({
        where: { assessmentAttemptId: attemptId },
        select: { assessmentQuestionId: true, score: true, status: true },
      });
      assert.equal(evaluationRows.length, 5);
      assert.equal(evaluationRows.filter((evaluation) => evaluation.status === 'COMPLETED').length, 3);
      assert.equal(evaluationRows.filter((evaluation) => evaluation.status === 'PENDING').length, 2);
      assert.equal(await prisma.assessmentEvaluationRevision.count({
        where: { evaluation: { assessmentAttemptId: attemptId } },
      }), 5);
      assert.equal(await prisma.assessmentResult.count({ where: { assessmentAttemptId: attemptId } }), 0);

      const adminAssessment = await requestJson(
        port,
        'GET',
        `/api/v1/admin/assessments/${assessment.id}`,
        adminToken,
      );
      assert.equal(adminAssessment.status, 200);
      assert.equal(adminAssessment.body.data.assessment.gradingSummary.submittedAttempts, 1);
      assert.equal(adminAssessment.body.data.assessment.gradingSummary.automaticallyEvaluatedAttempts, 1);
      assert.equal(adminAssessment.body.data.assessment.gradingSummary.pendingEvaluations, 2);
      assert.equal(adminAssessment.body.data.assessment.gradingSummary.pendingManualEvaluations, 1);
      assert.equal(adminAssessment.body.data.assessment.gradingSummary.fullyEvaluatedAttempts, 0);
      const unauthorizedAdminView = await requestJson(
        port,
        'GET',
        `/api/v1/admin/assessments/${assessment.id}`,
        studentToken,
      );
      assert.equal(unauthorizedAdminView.status, 403);

      const saved = await requestJson(
        port,
        'PUT',
        `/api/v1/student/attempts/${attemptId}/answers/${questions.choice.id}`,
        studentToken,
        { expectedRevision: 1, selectedOptionIds: [] },
      );
      assert.equal(saved.status, 409);
      const history = await requestJson(
        port,
        'GET',
        `/api/v1/student/assessments/${assessment.id}/attempts`,
        studentToken,
      );
      assert.equal(history.status, 200);
      assert.equal(history.body.data.usedAttempts, 1);
      assert.equal(history.body.data.attempts[0].status, 'SUBMITTED');
      assert.equal(history.body.data.attempts[0].evaluation.status, 'AWAITING_MANUAL');
      assert.equal(history.body.data.attempts[0].evaluation.objectiveStatus, 'AUTOMATICALLY_EVALUATED');

      const secondAttempt = await requestJson(port, 'POST', base, studentToken);
      assert.equal(secondAttempt.status, 201);
      const secondAttemptId = secondAttempt.body.data.attempt.attempt.id;
      attemptIds.push(secondAttemptId);
      const secondSubmission = await requestJson(
        port,
        'POST',
        `/api/v1/student/attempts/${secondAttemptId}/submit`,
        studentToken,
      );
      assert.equal(secondSubmission.status, 200);
      const limitReached = await requestJson(port, 'POST', base, studentToken);
      assert.equal(limitReached.status, 409);
    });

    await t.test('persists rounded objective results and keeps grading idempotent', async () => {
      const gradedAssessment = await createAssessment(admin.id, {
        title: `Rounded grading test ${suffix.slice(0, 8)}`,
        totalMarks: 2,
        passingScore: 1.25,
        scorePrecision: 1,
        resultVisibility: 'IMMEDIATE',
      });
      await createEnrollment(gradedAssessment.id, student.id);
      const gradedQuestion = await prisma.assessmentQuestion.create({
        data: {
          assessmentId: gradedAssessment.id,
          questionType: 'SINGLE_CHOICE',
          prompt: 'Select the correct answer.',
          position: 1,
          marks: 1.25,
          negativeMarks: 0.25,
          gradingMode: 'AUTOMATIC',
          options: {
            create: [
              { position: 1, text: 'Correct option', isCorrect: true },
              { position: 2, text: 'Incorrect option', isCorrect: false },
            ],
          },
        },
        select: { id: true, options: { select: { id: true, isCorrect: true } } },
      });
      await prisma.assessmentQuestion.create({
        data: {
          assessmentId: gradedAssessment.id,
          questionType: 'TRUE_FALSE',
          prompt: 'Answer this second question.',
          position: 2,
          marks: 0.75,
          negativeMarks: 0.25,
          gradingMode: 'AUTOMATIC',
          options: {
            create: [
              { position: 1, text: 'True', isCorrect: true },
              { position: 2, text: 'False', isCorrect: false },
            ],
          },
        },
      });
      const start = await requestJson(
        port,
        'POST',
        `/api/v1/student/assessments/${gradedAssessment.id}/attempts`,
        studentToken,
      );
      assert.equal(start.status, 201);
      const gradedAttemptId = start.body.data.attempt.attempt.id;
      attemptIds.push(gradedAttemptId);
      const save = await requestJson(
        port,
        'PUT',
        `/api/v1/student/attempts/${gradedAttemptId}/answers/${gradedQuestion.id}`,
        studentToken,
        { expectedRevision: 0, selectedOptionIds: [gradedQuestion.options[0].id] },
      );
      assert.equal(save.status, 200);

      const submission = await requestJson(
        port,
        'POST',
        `/api/v1/student/attempts/${gradedAttemptId}/submit`,
        studentToken,
        { score: 999, isCorrect: false, marks: 999 },
      );
      assert.equal(submission.status, 200);
      assert.equal(submission.body.data.submission.evaluation.status, 'COMPLETED');
      assert.equal(submission.body.data.submission.evaluation.objectiveStatus, 'AUTOMATICALLY_EVALUATED');
      assert.equal(submission.body.data.submission.evaluation.objective.awardedMarks, '1.30');
      assert.equal(submission.body.data.submission.evaluation.objective.maximumMarks, '2.00');
      assert.equal(submission.body.data.submission.evaluation.objective.correctAnswers, 1);
      assert.equal(submission.body.data.submission.evaluation.objective.totalQuestions, 2);
      assert.equal(submission.body.data.submission.evaluation.objective.unansweredQuestions, 1);
      assert.equal(submission.body.data.submission.evaluation.result.totalScore, '1.3');
      assert.equal(submission.body.data.submission.evaluation.result.maximumScore, '2');
      assert.equal(submission.body.data.submission.evaluation.result.passed, true);
      assert.equal(JSON.stringify(submission.body).includes('isCorrect'), false);
      assert.equal(JSON.stringify(submission.body).includes('Correct option'), false);

      const persistedEvaluation = await prisma.assessmentEvaluation.findUnique({
        where: {
          assessmentAttemptId_assessmentQuestionId: {
            assessmentAttemptId: gradedAttemptId,
            assessmentQuestionId: gradedQuestion.id,
          },
        },
        select: { score: true, status: true, revisions: { select: { revision: true, score: true } } },
      });
      assert.equal(persistedEvaluation.score.toString(), '1.25');
      assert.equal(persistedEvaluation.status, 'COMPLETED');
      assert.deepEqual(persistedEvaluation.revisions.map((revision) => revision.revision), [1]);

      const submissionRecord = await prisma.assessmentSubmission.findUnique({
        where: { assessmentAttemptId: gradedAttemptId },
        select: { submittedAt: true },
      });
      await prisma.$transaction((tx) => gradingService.evaluateSubmittedAttempt(
        tx,
        gradedAttemptId,
        submissionRecord.submittedAt,
      ));
      assert.equal(await prisma.assessmentEvaluation.count({ where: { assessmentAttemptId: gradedAttemptId } }), 2);
      assert.equal(await prisma.assessmentEvaluationRevision.count({
        where: { evaluation: { assessmentAttemptId: gradedAttemptId } },
      }), 2);
      assert.equal(await prisma.assessmentResult.count({ where: { assessmentAttemptId: gradedAttemptId } }), 1);
    });

    await t.test('hides scores until an AFTER_RELEASE result is released', async () => {
      const hiddenAssessment = await createAssessment(admin.id, {
        title: `Hidden score test ${suffix.slice(0, 8)}`,
        resultVisibility: 'AFTER_RELEASE',
        totalMarks: 1,
      });
      await createEnrollment(hiddenAssessment.id, student.id);
      const hiddenQuestion = await prisma.assessmentQuestion.create({
        data: {
          assessmentId: hiddenAssessment.id,
          questionType: 'TRUE_FALSE',
          prompt: 'Is this statement true?',
          position: 1,
          marks: 1,
          negativeMarks: 0,
          gradingMode: 'AUTOMATIC',
          options: {
            create: [
              { position: 1, text: 'True', isCorrect: true },
              { position: 2, text: 'False', isCorrect: false },
            ],
          },
        },
        select: { id: true, options: { select: { id: true } } },
      });
      const start = await requestJson(
        port,
        'POST',
        `/api/v1/student/assessments/${hiddenAssessment.id}/attempts`,
        studentToken,
      );
      const hiddenAttemptId = start.body.data.attempt.attempt.id;
      attemptIds.push(hiddenAttemptId);
      const save = await requestJson(
        port,
        'PUT',
        `/api/v1/student/attempts/${hiddenAttemptId}/answers/${hiddenQuestion.id}`,
        studentToken,
        { expectedRevision: 0, selectedOptionIds: [hiddenQuestion.options[0].id] },
      );
      assert.equal(save.status, 200);
      const submission = await requestJson(
        port,
        'POST',
        `/api/v1/student/attempts/${hiddenAttemptId}/submit`,
        studentToken,
      );
      assert.equal(submission.status, 200);
      assert.equal(submission.body.data.submission.evaluation.status, 'COMPLETED');
      assert.equal(Object.hasOwn(submission.body.data.submission.evaluation, 'objective'), false);
      assert.equal(Object.hasOwn(submission.body.data.submission.evaluation, 'result'), false);

      const summary = await requestJson(
        port,
        'GET',
        `/api/v1/student/attempts/${hiddenAttemptId}`,
        studentToken,
      );
      assert.equal(summary.status, 200);
      assert.equal(Object.hasOwn(summary.body.data.attempt.evaluation, 'objective'), false);
      assert.equal(Object.hasOwn(summary.body.data.attempt.evaluation, 'result'), false);
      assert.equal(JSON.stringify(summary.body.data).includes('isCorrect'), false);
    });

    await t.test('applies configured negative marks and respects the negative-total policy', async () => {
      for (const allowNegativeTotalScore of [false, true]) {
        const negativeAssessment = await createAssessment(admin.id, {
          title: `Negative marking test ${suffix.slice(0, 8)} ${allowNegativeTotalScore}`,
          totalMarks: 1,
          passingScore: 0.5,
          allowNegativeTotalScore,
          resultVisibility: 'IMMEDIATE',
        });
        await createEnrollment(negativeAssessment.id, student.id);
        const negativeQuestion = await prisma.assessmentQuestion.create({
          data: {
            assessmentId: negativeAssessment.id,
            questionType: 'SINGLE_CHOICE',
            prompt: 'Choose the incorrect option.',
            position: 1,
            marks: 1,
            negativeMarks: 1,
            gradingMode: 'AUTOMATIC',
            options: {
              create: [
                { position: 1, text: 'Correct option', isCorrect: true },
                { position: 2, text: 'Incorrect option', isCorrect: false },
              ],
            },
          },
          select: { id: true, options: { select: { id: true } } },
        });
        const start = await requestJson(
          port,
          'POST',
          `/api/v1/student/assessments/${negativeAssessment.id}/attempts`,
          studentToken,
        );
        const negativeAttemptId = start.body.data.attempt.attempt.id;
        attemptIds.push(negativeAttemptId);
        const save = await requestJson(
          port,
          'PUT',
          `/api/v1/student/attempts/${negativeAttemptId}/answers/${negativeQuestion.id}`,
          studentToken,
          { expectedRevision: 0, selectedOptionIds: [negativeQuestion.options[1].id] },
        );
        assert.equal(save.status, 200);
        const submission = await requestJson(
          port,
          'POST',
          `/api/v1/student/attempts/${negativeAttemptId}/submit`,
          studentToken,
        );
        assert.equal(submission.status, 200);
        const evaluation = await prisma.assessmentEvaluation.findUnique({
          where: {
            assessmentAttemptId_assessmentQuestionId: {
              assessmentAttemptId: negativeAttemptId,
              assessmentQuestionId: negativeQuestion.id,
            },
          },
          select: { score: true },
        });
        assert.equal(evaluation.score.toString(), '-1');
        assert.equal(
          submission.body.data.submission.evaluation.result.totalScore,
          allowNegativeTotalScore ? '-1' : '0',
        );
      }
    });

    await t.test('grading failure rolls back submission and attempt finalization', async () => {
      const invalidAssessment = await createAssessment(admin.id, {
        title: `Rollback grading test ${suffix.slice(0, 8)}`,
      });
      await createEnrollment(invalidAssessment.id, student.id);
      const invalidQuestion = await prisma.assessmentQuestion.create({
        data: {
          assessmentId: invalidAssessment.id,
          questionType: 'SINGLE_CHOICE',
          prompt: 'Invalid legacy grading configuration.',
          position: 1,
          marks: 1,
          gradingMode: 'MANUAL',
          options: {
            create: [{ position: 1, text: 'Option', isCorrect: true }],
          },
        },
        select: { id: true },
      });
      const start = await requestJson(
        port,
        'POST',
        `/api/v1/student/assessments/${invalidAssessment.id}/attempts`,
        studentToken,
      );
      assert.equal(start.status, 201);
      const invalidAttemptId = start.body.data.attempt.attempt.id;
      attemptIds.push(invalidAttemptId);
      const submission = await requestJson(
        port,
        'POST',
        `/api/v1/student/attempts/${invalidAttemptId}/submit`,
        studentToken,
      );
      assert.equal(submission.status, 422);
      const attempt = await prisma.assessmentAttempt.findUnique({
        where: { id: invalidAttemptId },
        select: { status: true, submittedAt: true },
      });
      assert.equal(attempt.status, 'IN_PROGRESS');
      assert.equal(attempt.submittedAt, null);
      assert.equal(await prisma.assessmentSubmission.count({ where: { assessmentAttemptId: invalidAttemptId } }), 0);
      assert.equal(await prisma.assessmentEvaluation.count({ where: { assessmentAttemptId: invalidAttemptId } }), 0);
      assert.ok(invalidQuestion.id);
    });

    await t.test('attempt deadline is bounded by the assessment close and expired attempts auto-submit', async () => {
      const closeBoundAssessment = await createAssessment(admin.id, {
        title: `Close-bound test ${suffix.slice(0, 8)}`,
        closesAt: new Date(Date.now() + 5 * 60_000),
        durationMinutes: 30,
        maxAttempts: 2,
      });
      const closeEnrollment = await createEnrollment(closeBoundAssessment.id, student.id);
      const closeQuestion = await prisma.assessmentQuestion.create({
        data: {
          assessmentId: closeBoundAssessment.id,
          questionType: 'TRUE_FALSE',
          prompt: 'True or false?',
          position: 1,
          marks: 1,
          gradingMode: 'AUTOMATIC',
          options: {
            create: [
              { position: 1, text: 'True', isCorrect: true },
              { position: 2, text: 'False', isCorrect: false },
            ],
          },
        },
        select: { id: true },
      });
      const closeStart = await requestJson(
        port,
        'POST',
        `/api/v1/student/assessments/${closeBoundAssessment.id}/attempts`,
        studentToken,
      );
      assert.equal(closeStart.status, 201);
      const closeAttempt = closeStart.body.data.attempt.attempt;
      attemptIds.push(closeAttempt.id);
      assert.ok(new Date(closeAttempt.expiresAt).getTime() <= closeBoundAssessment.closesAt.getTime());
      assert.ok(closeEnrollment.id);
      assert.ok(closeQuestion.id);

      await prisma.assessmentAttempt.update({
        where: { id: closeAttempt.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const rejectedSave = await requestJson(
        port,
        'PUT',
        `/api/v1/student/attempts/${closeAttempt.id}/answers/${closeQuestion.id}`,
        studentToken,
        { expectedRevision: 0, selectedOptionIds: [] },
      );
      assert.equal(rejectedSave.status, 422);
      const expired = await requestJson(port, 'GET', `/api/v1/student/attempts/${closeAttempt.id}`, studentToken);
      assert.equal(expired.status, 200);
      assert.equal(expired.body.data.attempt.status, 'AUTO_SUBMITTED');
      assert.equal(await prisma.assessmentSubmission.count({ where: { assessmentAttemptId: closeAttempt.id } }), 1);
      assert.equal(await prisma.assessmentEvaluation.count({ where: { assessmentAttemptId: closeAttempt.id } }), 1);
      assert.equal(await prisma.assessmentEvaluationRevision.count({
        where: { evaluation: { assessmentAttemptId: closeAttempt.id } },
      }), 1);
      assert.equal(await prisma.assessmentResult.count({ where: { assessmentAttemptId: closeAttempt.id } }), 1);
      assert.equal(expired.body.data.attempt.evaluation.status, 'COMPLETED');
    });

    await t.test('rejects attempts before opening and clearly blocks coding assessments', async () => {
      const opensAt = new Date(Date.now() + 60 * 60_000);
      const futureAssessment = await createAssessment(admin.id, {
        opensAt,
        closesAt: new Date(opensAt.getTime() + 60 * 60_000),
      });
      await createEnrollment(futureAssessment.id, student.id);
      await createQuestions(futureAssessment.id);
      const beforeOpen = await requestJson(
        port,
        'POST',
        `/api/v1/student/assessments/${futureAssessment.id}/attempts`,
        studentToken,
      );
      assert.equal(beforeOpen.status, 409);

      const codingAssessment = await createAssessment(admin.id);
      await createEnrollment(codingAssessment.id, student.id);
      await prisma.assessmentQuestion.create({
        data: {
          assessmentId: codingAssessment.id,
          questionType: 'CODING',
          prompt: 'Implement a function.',
          position: 1,
          marks: 5,
          gradingMode: 'CODING',
        },
      });
      const unsupported = await requestJson(
        port,
        'POST',
        `/api/v1/student/assessments/${codingAssessment.id}/attempts`,
        studentToken,
      );
      assert.equal(unsupported.status, 422);
      const history = await requestJson(
        port,
        'GET',
        `/api/v1/student/assessments/${codingAssessment.id}/attempts`,
        studentToken,
      );
      assert.equal(history.body.data.canStart, false);
      assert.match(history.body.data.startBlockedReason, /coding questions/i);
    });
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (assessmentIds.length) {
      const existingAttempts = await prisma.assessmentAttempt.findMany({
        where: { assessmentId: { in: assessmentIds } },
        select: { id: true },
      });
      const ids = existingAttempts.map((attempt) => attempt.id);
      if (ids.length) {
        const evaluations = await prisma.assessmentEvaluation.findMany({
          where: { assessmentAttemptId: { in: ids } },
          select: { id: true },
        });
        if (evaluations.length) {
          await prisma.assessmentEvaluationRevision.deleteMany({
            where: { assessmentEvaluationId: { in: evaluations.map((evaluation) => evaluation.id) } },
          });
          await prisma.assessmentEvaluation.deleteMany({ where: { id: { in: evaluations.map((evaluation) => evaluation.id) } } });
        }
        await prisma.assessmentResult.deleteMany({ where: { assessmentAttemptId: { in: ids } } });
        const answers = await prisma.assessmentAnswer.findMany({
          where: { assessmentAttemptId: { in: ids } },
          select: { id: true },
        });
        if (answers.length) {
          await prisma.assessmentAnswerOption.deleteMany({
            where: { assessmentAnswerId: { in: answers.map((answer) => answer.id) } },
          });
        }
        await prisma.assessmentSubmission.deleteMany({ where: { assessmentAttemptId: { in: ids } } });
        await prisma.assessmentAnswer.deleteMany({ where: { assessmentAttemptId: { in: ids } } });
        await prisma.assessmentAttempt.deleteMany({ where: { id: { in: ids } } });
      }
      await prisma.assessmentEnrollment.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessmentQuestion.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessment.deleteMany({ where: { id: { in: assessmentIds } } });
    }
    if (enrollmentIds.length) {
      await prisma.assessmentEnrollment.deleteMany({ where: { id: { in: enrollmentIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
