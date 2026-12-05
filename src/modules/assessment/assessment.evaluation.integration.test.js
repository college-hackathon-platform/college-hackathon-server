const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const test = require('node:test');
require('dotenv').config({ quiet: true });
const prisma = require('../../config/database');
const { generateAccessToken } = require('../../utils/token');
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

function evaluationRoutes(assessmentId, attemptId, answerId, role = 'faculty') {
  const base = `/api/v1/${role}/evaluations`;
  return {
    assessments: `${base}/assessments`,
    assessment: `${base}/assessments/${assessmentId}`,
    attempts: `${base}/assessments/${assessmentId}/attempts`,
    attempt: `${base}/assessments/${assessmentId}/attempts/${attemptId}`,
    answer: `${base}/assessments/${assessmentId}/attempts/${attemptId}/answers/${answerId}`,
  };
}

test('manual descriptive evaluation integration', { skip: !integrationEnabled }, async (t) => {
  const suffix = randomUUID();
  const userIds = [];
  const assessmentIds = [];
  const eventIds = [];
  const otherAttemptIds = [];
  let server;
  let port;
  let tokens;

  async function createUser(role, prefix) {
    const user = await prisma.user.create({
      data: {
        name: `${prefix} ${suffix.slice(0, 8)}`,
        email: `${prefix.toLowerCase()}-${suffix}@example.invalid`,
        passwordHash: `evaluation-test-${suffix}`,
        role,
        status: 'ACTIVE',
      },
      select: { id: true, role: true },
    });
    userIds.push(user.id);
    return user;
  }

  async function createEvent(adminId, label = 'evaluation-event') {
    const event = await prisma.event.create({
      data: {
        title: `Evaluation event ${suffix.slice(0, 8)}`,
        slug: `${label}-${suffix.slice(0, 20)}`,
        description: 'Event for manual evaluation tests.',
        status: 'PUBLISHED',
        createdById: adminId,
      },
      select: { id: true },
    });
    eventIds.push(event.id);
    return event;
  }

  async function createAssessment(adminId, eventId, values = {}) {
    const assessment = await prisma.assessment.create({
      data: {
        creatorId: adminId,
        eventId,
        title: `Evaluation test ${suffix.slice(0, 8)}`,
        instructions: 'Answer each question and submit.',
        status: 'PUBLISHED',
        enrollmentPolicy: 'VOLUNTARY',
        opensAt: new Date(Date.now() - 60_000),
        closesAt: new Date(Date.now() + 60 * 60_000),
        durationMinutes: 20,
        maxAttempts: 1,
        resultVisibility: 'AFTER_RELEASE',
        ...values,
      },
      select: { id: true, totalMarks: true, scorePrecision: true },
    });
    assessmentIds.push(assessment.id);
    return assessment;
  }

  async function createEnrollment(assessmentId, studentId) {
    return prisma.assessmentEnrollment.create({
      data: {
        assessmentId,
        userId: studentId,
        source: 'VOLUNTARY',
        status: 'ENROLLED',
        enrolledAt: new Date(),
      },
      select: { id: true },
    });
  }

  async function createAttempt(enrollmentId, assessmentId) {
    return prisma.assessmentAttempt.create({
      data: {
        assessmentEnrollmentId: enrollmentId,
        assessmentId,
        attemptNumber: 1,
        assessmentVersion: 1,
        status: 'SUBMITTED',
        startedAt: new Date(Date.now() - 20 * 60_000),
        expiresAt: new Date(Date.now() + 10 * 60_000),
        submittedAt: new Date(),
        submission: { create: { source: 'STUDENT', submittedAt: new Date() } },
      },
      select: { id: true },
    });
  }

  async function createQuestions(assessmentId) {
    const choice = await prisma.assessmentQuestion.create({
      data: {
        assessmentId,
        questionType: 'SINGLE_CHOICE',
        prompt: 'Choose the correct option.',
        position: 1,
        marks: 2,
        gradingMode: 'AUTOMATIC',
        options: {
          create: [
            { position: 1, text: 'Correct option', isCorrect: true },
            { position: 2, text: 'Other option', isCorrect: false },
          ],
        },
      },
      select: { id: true, options: { select: { id: true, isCorrect: true } } },
    });
    const descriptiveA = await prisma.assessmentQuestion.create({
      data: {
        assessmentId,
        questionType: 'DESCRIPTIVE',
        prompt: 'Explain your first answer.',
        position: 2,
        marks: 5,
        gradingMode: 'MANUAL',
        rubric: 'Full marks for a complete explanation.',
      },
      select: { id: true, marks: true },
    });
    const descriptiveB = await prisma.assessmentQuestion.create({
      data: {
        assessmentId,
        questionType: 'DESCRIPTIVE',
        prompt: 'Explain your second answer.',
        position: 3,
        marks: 3,
        gradingMode: 'MANUAL',
      },
      select: { id: true, marks: true },
    });
    return { choice, descriptiveA, descriptiveB };
  }

  async function createAnswer(attemptId, assessmentId, questionId, text) {
    return prisma.assessmentAnswer.create({
      data: {
        assessmentAttemptId: attemptId,
        assessmentQuestionId: questionId,
        assessmentId,
        answerText: text,
      },
      select: { id: true },
    });
  }

  try {
    const admin = await createUser('ADMIN', 'admin');
    const faculty = await createUser('FACULTY', 'faculty');
    const otherFaculty = await createUser('FACULTY', 'otherfaculty');
    const student = await createUser('STUDENT', 'student');
    const otherStudent = await createUser('STUDENT', 'otherstudent');
    tokens = {
      admin: generateAccessToken(admin),
      faculty: generateAccessToken(faculty),
      otherFaculty: generateAccessToken(otherFaculty),
      student: generateAccessToken(student),
      otherStudent: generateAccessToken(otherStudent),
    };

    const app = require('../../app');
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    port = server.address().port;

    const event = await createEvent(admin.id);
    const otherEvent = await createEvent(admin.id, 'unassigned-event');
    await prisma.eventFacultyAssignment.create({
      data: { eventId: event.id, facultyId: faculty.id, assignedById: admin.id },
    });
    const assessment = await createAssessment(admin.id, event.id);
    const otherAssessment = await createAssessment(admin.id, otherEvent.id, {
      title: `Unassigned event test ${suffix.slice(0, 8)}`,
    });
    const enrollment = await createEnrollment(assessment.id, student.id);
    const questions = await createQuestions(assessment.id);
    const attempt = await createAttempt(enrollment.id, assessment.id);
    const descriptiveAnswerA = await createAnswer(
      attempt.id,
      assessment.id,
      questions.descriptiveA.id,
      'Student descriptive answer A.',
    );
    const descriptiveAnswerB = await createAnswer(
      attempt.id,
      assessment.id,
      questions.descriptiveB.id,
      'Student descriptive answer B.',
    );
    await prisma.assessmentAnswerOption.create({
      data: {
        assessmentAnswerId: await createAnswer(attempt.id, assessment.id, questions.choice.id, null).then((a) => a.id),
        assessmentQuestionOptionId: questions.choice.options[1].id,
        assessmentQuestionId: questions.choice.id,
      },
    });
    const routes = evaluationRoutes(assessment.id, attempt.id, descriptiveAnswerA.id);

    await t.test('authentication and role guard blocks students and anonymous callers', async () => {
      const anonymous = await requestJson(port, 'GET', routes.assessments, null);
      assert.equal(anonymous.status, 401);
      const studentAccess = await requestJson(port, 'GET', routes.assessments, tokens.student);
      assert.equal(studentAccess.status, 403);
      const studentAttempt = await requestJson(port, 'GET', routes.attempt, tokens.student);
      assert.equal(studentAttempt.status, 403);
      const studentSave = await requestJson(port, 'PUT', routes.answer, tokens.student, { score: 1 });
      assert.equal(studentSave.status, 403);
    });

    await t.test('admin can access evaluation operations without an assignment', async () => {
      const adminRoutes = evaluationRoutes(assessment.id, attempt.id, descriptiveAnswerA.id, 'admin');
      const response = await requestJson(port, 'GET', adminRoutes.assessments, tokens.admin);
      assert.equal(response.status, 200);
      const assessmentResponse = await requestJson(port, 'GET', adminRoutes.assessment, tokens.admin);
      assert.equal(assessmentResponse.status, 200);
      assert.equal(assessmentResponse.body.data.assessment.id, assessment.id);
    });

    await t.test('assigned faculty can access their assessment queue', async () => {
      const response = await requestJson(port, 'GET', routes.assessments, tokens.faculty);
      assert.equal(response.status, 200);
      assert.ok(Array.isArray(response.body.data.items));
      const found = response.body.data.items.find((item) => item.id === assessment.id);
      assert.ok(found, 'assigned faculty should see the assessment');
      assert.equal(found.evaluation.descriptiveQuestions, 2);
      assert.equal(found.evaluation.submittedAttempts, 1);
      const attempts = await requestJson(port, 'GET', routes.attempts, tokens.faculty);
      assert.equal(attempts.status, 200);
      assert.equal(attempts.body.data.items.length, 1);
      assert.equal(attempts.body.data.items[0].student.id, student.id);
      assert.equal(attempts.body.data.items[0].queueStatus, 'PENDING');
      assert.equal(attempts.body.data.items[0].evaluationProgress.totalDescriptiveQuestions, 2);
      assert.equal(attempts.body.data.items[0].evaluationProgress.completedDescriptiveEvaluations, 0);
    });

    await t.test('unassigned faculty cannot access an assessment', async () => {
      const noAccess = await requestJson(port, 'GET', routes.assessment, tokens.otherFaculty);
      assert.equal(noAccess.status, 403);
      const otherAssessmentRoutes = evaluationRoutes(otherAssessment.id, attempt.id, descriptiveAnswerA.id, 'faculty');
      const attemptResponse = await requestJson(port, 'GET', otherAssessmentRoutes.attempt, tokens.faculty);
      assert.equal(attemptResponse.status, 403);
    });

    await t.test('cross-assessment access is rejected', async () => {
      const mismatched = evaluationRoutes(otherAssessment.id, attempt.id, descriptiveAnswerA.id, 'admin');
      const response = await requestJson(port, 'GET', mismatched.answer, tokens.admin);
      assert.equal(response.status, 404);
    });

    await t.test('cross-student access is rejected', async () => {
      const otherEnrollment = await createEnrollment(assessment.id, otherStudent.id);
      const otherAttempt = await createAttempt(otherEnrollment.id, assessment.id);
      const otherAnswer = await createAnswer(
        otherAttempt.id,
        assessment.id,
        questions.descriptiveA.id,
        'Other student answer.',
      );
      const crossRoutes = evaluationRoutes(assessment.id, otherAttempt.id, descriptiveAnswerA.id);
      const attemptMismatch = await requestJson(port, 'GET', crossRoutes.answer, tokens.faculty);
      assert.equal(attemptMismatch.status, 404);
      const crossRoutes2 = evaluationRoutes(assessment.id, attempt.id, otherAnswer.id);
      const answerMismatch = await requestJson(port, 'GET', crossRoutes2.answer, tokens.faculty);
      assert.equal(answerMismatch.status, 404);
      const crossSave = await requestJson(port, 'PUT', crossRoutes2.answer, tokens.faculty, { score: 1 });
      assert.equal(crossSave.status, 404);
      otherAttemptIds.push(otherAttempt.id);
    });

    await t.test('active attempts do not appear in the evaluation queue', async () => {
      const activeStudent = await createUser('STUDENT', 'activestudent');
      const activeEnrollment = await createEnrollment(assessment.id, activeStudent.id);
      const activeAttempt = await prisma.assessmentAttempt.create({
        data: {
          assessmentEnrollmentId: activeEnrollment.id,
          assessmentId: assessment.id,
          attemptNumber: 1,
          assessmentVersion: 1,
          status: 'IN_PROGRESS',
          startedAt: new Date(Date.now() - 60_000),
          expiresAt: new Date(Date.now() + 10 * 60_000),
        },
        select: { id: true },
      });
      const response = await requestJson(port, 'GET', routes.attempts, tokens.faculty);
      assert.equal(response.status, 200);
      assert.equal(response.body.data.items.some((item) => item.id === activeAttempt.id), false);
      const detail = await requestJson(
        port,
        'GET',
        evaluationRoutes(assessment.id, activeAttempt.id, descriptiveAnswerA.id, 'faculty').attempt,
        tokens.faculty,
      );
      assert.equal(detail.status, 409);
      otherAttemptIds.push(activeAttempt.id);
    });

    await t.test('descriptive answers display without exposing objective answer keys', async () => {
      const response = await requestJson(port, 'GET', routes.attempt, tokens.faculty);
      assert.equal(response.status, 200);
      const serialized = JSON.stringify(response.body);
      assert.equal(serialized.includes('isCorrect'), false);
      assert.equal(serialized.includes('Correct option'), false);
      const descriptiveItems = response.body.data.items.filter(
        (item) => item.question.questionType === 'DESCRIPTIVE',
      );
      assert.equal(descriptiveItems.length, 2);
      assert.equal(descriptiveItems[0].answer.answerText, 'Student descriptive answer A.');
      assert.equal(descriptiveItems[0].question.marks, '5');
      assert.equal(descriptiveItems[0].question.rubric, 'Full marks for a complete explanation.');
      assert.equal(descriptiveItems[0].evaluation, null);
      const choiceItem = response.body.data.items.find(
        (item) => item.question.questionType === 'SINGLE_CHOICE',
      );
      assert.equal(choiceItem.answer, null);
      assert.equal(choiceItem.evaluation.status, 'PENDING');
    });

    await t.test('marks validation rejects invalid evaluations', async () => {
      const negative = await requestJson(port, 'PUT', routes.answer, tokens.faculty, { score: -1 });
      assert.equal(negative.status, 422);
      const tooHigh = await requestJson(port, 'PUT', routes.answer, tokens.faculty, { score: 6 });
      assert.equal(tooHigh.status, 422);
      assert.match(tooHigh.body.message, /exceed/i);
      const badPrecision = await requestJson(port, 'PUT', routes.answer, tokens.faculty, { score: 1.234 });
      assert.equal(badPrecision.status, 422);
      const invalidAnswer = await requestJson(
        port,
        'PUT',
        evaluationRoutes(assessment.id, attempt.id, randomUUID()).answer,
        tokens.faculty,
        { score: 2 },
      );
      assert.equal(invalidAnswer.status, 404);
      const nonDescriptive = await requestJson(
        port,
        'PUT',
        evaluationRoutes(assessment.id, attempt.id, descriptiveAnswerA.id).answer,
        tokens.faculty,
        { score: 2, answerText: 'tampering' },
      );
      assert.equal(nonDescriptive.status, 422);
      const missingScore = await requestJson(port, 'PUT', routes.answer, tokens.faculty, {});
      assert.equal(missingScore.status, 422);
    });

    await t.test('evaluation of unsubmitted attempts is rejected', async () => {
      const pendingStudent = await createUser('STUDENT', 'pendingstudent');
      const pendingEnrollment = await createEnrollment(assessment.id, pendingStudent.id);
      const pendingAttempt = await prisma.assessmentAttempt.create({
        data: {
          assessmentEnrollmentId: pendingEnrollment.id,
          assessmentId: assessment.id,
          attemptNumber: 1,
          assessmentVersion: 1,
          status: 'IN_PROGRESS',
          startedAt: new Date(Date.now() - 60_000),
          expiresAt: new Date(Date.now() + 10 * 60_000),
        },
        select: { id: true },
      });
      const pendingAnswer = await createAnswer(
        pendingAttempt.id,
        assessment.id,
        questions.descriptiveA.id,
        'Answer in an active attempt.',
      );
      const response = await requestJson(
        port,
        'PUT',
        evaluationRoutes(assessment.id, pendingAttempt.id, pendingAnswer.id, 'faculty').answer,
        tokens.faculty,
        { score: 4 },
      );
      assert.equal(response.status, 409);
      otherAttemptIds.push(pendingAttempt.id);
    });

    await t.test('valid evaluation is persisted with evaluator identity and revision', async () => {
      const response = await requestJson(port, 'PUT', routes.answer, tokens.faculty, {
        score: 4.5,
        feedback: 'Good explanation.',
        comment: 'Consider adding an example.',
      });
      assert.equal(response.status, 200);
      const evaluation = response.body.data.evaluation;
      assert.equal(evaluation.score, '4.5');
      assert.equal(evaluation.feedback, 'Good explanation.');
      assert.equal(evaluation.comment, 'Consider adding an example.');
      assert.equal(evaluation.status, 'COMPLETED');
      assert.equal(evaluation.revision, 1);
      assert.equal(evaluation.evaluatedAt !== null, true);
      const persisted = await prisma.assessmentEvaluation.findUnique({
        where: {
          assessmentAttemptId_assessmentQuestionId: {
            assessmentAttemptId: attempt.id,
            assessmentQuestionId: questions.descriptiveA.id,
          },
        },
        select: {
          evaluatorId: true,
          score: true,
          status: true,
          evaluatedAt: true,
          revisions: { select: { revision: true, evaluatorId: true, score: true } },
        },
      });
      assert.equal(persisted.evaluatorId, faculty.id);
      assert.equal(persisted.score.toString(), '4.5');
      assert.equal(persisted.evaluatedAt !== null, true);
      assert.deepEqual(persisted.revisions.map((revision) => revision.revision), [1]);
      assert.deepEqual(persisted.revisions.map((revision) => revision.evaluatorId), [faculty.id]);

      const queue = await requestJson(port, 'GET', routes.attempts, tokens.faculty);
      assert.equal(queue.body.data.items[0].queueStatus, 'AWAITING_MANUAL');
      assert.equal(queue.body.data.items[0].evaluationProgress.completedDescriptiveEvaluations, 1);
    });

    await t.test('objective marks remain unchanged after descriptive evaluation', async () => {
      const objectiveEvaluation = await prisma.assessmentEvaluation.findUnique({
        where: {
          assessmentAttemptId_assessmentQuestionId: {
            assessmentAttemptId: attempt.id,
            assessmentQuestionId: questions.choice.id,
          },
        },
        select: { score: true, status: true, revisions: true },
      });
      assert.equal(objectiveEvaluation.status, 'COMPLETED');
      assert.equal(objectiveEvaluation.revisions.length, 1);
    });

    await t.test('concurrent updates are handled safely with expected revision', async () => {
      const [first, second] = await Promise.all([
        requestJson(port, 'PUT', routes.answer, tokens.faculty, {
          score: 3,
          feedback: 'Revision one.',
          expectedRevision: 1,
        }),
        requestJson(port, 'PUT', evaluationRoutes(assessment.id, attempt.id, descriptiveAnswerA.id, 'admin').answer, tokens.admin, {
          score: 2,
          feedback: 'Revision two.',
          expectedRevision: 1,
        }),
      ]);
      assert.ok([first, second].every((result) => [200, 409].includes(result.status)));
      const statuses = [first.status, second.status].sort();
      assert.deepEqual(statuses, [200, 409]);
      const current = await prisma.assessmentEvaluation.findUnique({
        where: {
          assessmentAttemptId_assessmentQuestionId: {
            assessmentAttemptId: attempt.id,
            assessmentQuestionId: questions.descriptiveA.id,
          },
        },
        select: { score: true, revisions: { orderBy: { revision: 'asc' }, select: { revision: true } } },
      });
      assert.deepEqual(current.revisions.map((revision) => revision.revision), [1, 2]);
      assert.ok(['3', '2'].includes(current.score.toString()));
    });

    await t.test('stale expected revision returns a conflict with the current revision', async () => {
      const stale = await requestJson(port, 'PUT', routes.answer, tokens.faculty, {
        score: 3,
        expectedRevision: 1,
      });
      assert.equal(stale.status, 409);
      assert.ok(stale.body.errors.currentRevision >= 2);
    });

    await t.test('second descriptive evaluation completes the attempt', async () => {
      // Make the descriptive A score deterministic before completing the attempt:
      // whichever concurrent update won, re-save it to 3 marks (revision 3).
      const normalize = await requestJson(
        port,
        'PUT',
        evaluationRoutes(assessment.id, attempt.id, descriptiveAnswerA.id, 'admin').answer,
        tokens.admin,
        { score: 3, expectedRevision: 2 },
      );
      assert.equal(normalize.status, 200);
      const routesB = evaluationRoutes(assessment.id, attempt.id, descriptiveAnswerB.id, 'admin');
      const response = await requestJson(port, 'PUT', routesB.answer, tokens.admin, { score: 2 });
      assert.equal(response.status, 200);
      const queue = await requestJson(port, 'GET', routes.attempts, tokens.faculty);
      assert.equal(queue.body.data.items[0].queueStatus, 'COMPLETED');
      const result = await prisma.assessmentResult.findUnique({
        where: { assessmentAttemptId: attempt.id },
        select: { totalScore: true, maximumScore: true, status: true },
      });
      assert.ok(result);
      assert.equal(result.status, 'READY');
      assert.equal(result.maximumScore.toString(), '10');
      assert.equal(result.totalScore.toString(), '5');
      assert.equal(
        await prisma.assessmentResult.count({ where: { assessmentAttemptId: attempt.id } }),
        1,
      );
    });

    await t.test('reopening an evaluated answer exposes revision history', async () => {
      const detail = await requestJson(port, 'GET', routes.answer, tokens.faculty);
      assert.equal(detail.status, 200);
      const revisions = detail.body.data.evaluation.revisions;
      assert.equal(revisions.length, 3);
      assert.equal(revisions[0].revision > revisions[1].revision, true);
      assert.ok(revisions[0].evaluator.name || revisions[0].evaluator === null);
      const current = revisions[0];
      assert.equal(current.score, '3');
      assert.equal(current.revision, 3);
    });

    await t.test('students cannot see evaluation feedback or comments', async () => {
      const response = await requestJson(
        port,
        'GET',
        `/api/v1/student/attempts/${attempt.id}`,
        tokens.student,
      );
      assert.equal(response.status, 200);
      const serialized = JSON.stringify(response.body);
      assert.equal(serialized.includes('Good explanation.'), false);
      assert.equal(serialized.includes('Revision one.'), false);
      assert.equal(serialized.includes('Revision two.'), false);
    });

    await t.test('failed transactions do not leave partial evaluation data', async () => {
      const before = await prisma.assessmentEvaluation.findUnique({
        where: {
          assessmentAttemptId_assessmentQuestionId: {
            assessmentAttemptId: attempt.id,
            assessmentQuestionId: questions.descriptiveA.id,
          },
        },
        select: { score: true, revisions: { select: { revision: true } } },
      });
      const response = await requestJson(port, 'PUT', routes.answer, tokens.faculty, {
        score: 5,
        expectedRevision: 999,
      });
      assert.equal(response.status, 409);
      const after = await prisma.assessmentEvaluation.findUnique({
        where: {
          assessmentAttemptId_assessmentQuestionId: {
            assessmentAttemptId: attempt.id,
            assessmentQuestionId: questions.descriptiveA.id,
          },
        },
        select: { score: true, revisions: { select: { revision: true } } },
      });
      assert.equal(after.revisions.length, before.revisions.length);
      assert.equal(after.score.toString(), before.score.toString());
    });

    await t.test('students cannot modify evaluation records', async () => {
      const response = await requestJson(
        port,
        'PUT',
        `/api/v1/student/attempts/${attempt.id}/evaluation`,
        tokens.student,
        { score: 999, status: 'COMPLETED' },
      );
      assert.equal(response.status, 404);
    });

    await t.test('score visibility respects the release policy', async () => {
      const response = await requestJson(
        port,
        'GET',
        `/api/v1/student/attempts/${attempt.id}`,
        tokens.student,
      );
      assert.equal(response.status, 200);
      assert.equal(Object.hasOwn(response.body.data.attempt.evaluation, 'result'), false);
      assert.equal(Object.hasOwn(response.body.data.attempt.evaluation, 'objective'), false);
    });
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (otherAttemptIds.length) {
      const evaluations = await prisma.assessmentEvaluation.findMany({
        where: { assessmentAttemptId: { in: otherAttemptIds } },
        select: { id: true },
      });
      if (evaluations.length) {
        await prisma.assessmentEvaluationRevision.deleteMany({
          where: { assessmentEvaluationId: { in: evaluations.map((evaluation) => evaluation.id) } },
        });
      }
      await prisma.assessmentEvaluation.deleteMany({
        where: { assessmentAttemptId: { in: otherAttemptIds } },
      });
      await prisma.assessmentResult.deleteMany({ where: { assessmentAttemptId: { in: otherAttemptIds } } });
      const answers = await prisma.assessmentAnswer.findMany({
        where: { assessmentAttemptId: { in: otherAttemptIds } },
        select: { id: true },
      });
      if (answers.length) {
        await prisma.assessmentAnswerOption.deleteMany({
          where: { assessmentAnswerId: { in: answers.map((answer) => answer.id) } },
        });
      }
      await prisma.assessmentSubmission.deleteMany({ where: { assessmentAttemptId: { in: otherAttemptIds } } });
      await prisma.assessmentAnswer.deleteMany({ where: { assessmentAttemptId: { in: otherAttemptIds } } });
      await prisma.assessmentAttempt.deleteMany({ where: { id: { in: otherAttemptIds } } });
    }
    if (assessmentIds.length) {
      const attempts = await prisma.assessmentAttempt.findMany({
        where: { assessmentId: { in: assessmentIds } },
        select: { id: true },
      });
      const attemptIds = attempts.map((attempt) => attempt.id);
      if (attemptIds.length) {
        const evaluations = await prisma.assessmentEvaluation.findMany({
          where: { assessmentAttemptId: { in: attemptIds } },
          select: { id: true },
        });
        if (evaluations.length) {
          await prisma.assessmentEvaluationRevision.deleteMany({
            where: { assessmentEvaluationId: { in: evaluations.map((evaluation) => evaluation.id) } },
          });
          await prisma.assessmentEvaluation.deleteMany({
            where: { id: { in: evaluations.map((evaluation) => evaluation.id) } },
          });
        }
        await prisma.assessmentResult.deleteMany({ where: { assessmentAttemptId: { in: attemptIds } } });
        const answers = await prisma.assessmentAnswer.findMany({
          where: { assessmentAttemptId: { in: attemptIds } },
          select: { id: true },
        });
        if (answers.length) {
          await prisma.assessmentAnswerOption.deleteMany({
            where: { assessmentAnswerId: { in: answers.map((answer) => answer.id) } },
          });
        }
        await prisma.assessmentSubmission.deleteMany({ where: { assessmentAttemptId: { in: attemptIds } } });
        await prisma.assessmentAnswer.deleteMany({ where: { assessmentAttemptId: { in: attemptIds } } });
        await prisma.assessmentAttempt.deleteMany({ where: { id: { in: attemptIds } } });
      }
      await prisma.assessmentEnrollment.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessmentQuestion.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessment.deleteMany({ where: { id: { in: assessmentIds } } });
    }
    if (eventIds.length) {
      await prisma.eventFacultyAssignment.deleteMany({ where: { eventId: { in: eventIds } } });
      await prisma.eventEvaluatorInvitation.deleteMany({ where: { eventId: { in: eventIds } } });
      await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
