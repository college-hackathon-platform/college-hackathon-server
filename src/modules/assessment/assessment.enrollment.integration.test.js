const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const test = require('node:test');

require('dotenv').config({ quiet: true });

const prisma = require('../../config/database');
const enrollmentService = require('./assessment.enrollment.service');
const lifecycleService = require('./assessment.lifecycle.service');
const assessmentQuestionService = require('./assessmentQuestion.service');
const questionBankService = require('./questionBank.service');
const { generateAccessToken } = require('../../utils/token');

const integrationEnabled = process.env.ASSESSMENT_INTEGRATION_TESTS === '1';

async function createQuestion(assessmentId) {
  return prisma.assessmentQuestion.create({
    data: {
      assessmentId,
      questionType: 'TRUE_FALSE',
      prompt: 'Integration test: the platform is running.',
      position: 1,
      marks: 2,
      negativeMarks: 0,
      gradingMode: 'AUTOMATIC',
      options: {
        create: [
          { position: 1, text: 'True', isCorrect: true },
          { position: 2, text: 'False', isCorrect: false },
        ],
      },
    },
  });
}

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
        let responseBody;
        try {
          responseBody = JSON.parse(rawBody);
        } catch {
          return reject(new Error('The API returned a non-JSON test response.'));
        }
        return resolve({ status: response.statusCode, body: responseBody });
      });
    });
    request.on('error', reject);
    if (body) request.write(JSON.stringify(body));
    request.end();
  });
}

test('assessment lifecycle and enrollment integration', { skip: !integrationEnabled }, async (t) => {
  const suffix = randomUUID();
  const userIds = [];
  const eventIds = [];
  const assessmentIds = [];
  const questionBankIds = [];
  const teamIds = [];

  async function createUser(role, name) {
    const user = await prisma.user.create({
      data: {
        name: `${name} ${suffix.slice(0, 8)}`,
        email: `${name.toLowerCase()}-${suffix}@example.invalid`,
        passwordHash: `integration-test-${suffix}`,
        role,
        status: 'ACTIVE',
      },
      select: { id: true },
    });
    userIds.push(user.id);
    return user;
  }

  async function createEvent(adminId, name) {
    const event = await prisma.event.create({
      data: {
        title: `${name} ${suffix.slice(0, 8)}`,
        slug: `${name.toLowerCase()}-${suffix}`,
        status: 'PUBLISHED',
        createdById: adminId,
      },
      select: { id: true },
    });
    eventIds.push(event.id);
    return event;
  }

  async function createTeam(eventId, leaderId, name, members, registrationStatus = 'CONFIRMED') {
    const team = await prisma.team.create({
      data: {
        name: `${name} ${suffix.slice(0, 8)}`,
        eventId,
        leaderId,
      },
      select: { id: true },
    });
    teamIds.push(team.id);
    for (const [index, userId] of members.entries()) {
      await prisma.teamMember.create({
        data: {
          teamId: team.id,
          userId,
          role: index === 0 ? 'LEADER' : 'MEMBER',
          status: 'ACTIVE',
        },
      });
    }
    const registration = await prisma.eventRegistration.create({
      data: { eventId, teamId: team.id, status: registrationStatus },
      select: { id: true },
    });
    return { teamId: team.id, registrationId: registration.id };
  }

  async function createAssessment(creatorId, values = {}) {
    const assessment = await prisma.assessment.create({
      data: {
        creatorId,
        eventId: values.eventId ?? null,
        title: `Lifecycle ${suffix.slice(0, 8)} ${assessmentIds.length}`,
        instructions: '',
        status: 'DRAFT',
        enrollmentPolicy: values.enrollmentPolicy ?? 'VOLUNTARY',
        opensAt: values.opensAt ?? new Date(Date.now() - 60_000),
        closesAt: values.closesAt ?? new Date(Date.now() + 60 * 60_000),
        durationMinutes: 30,
        maxAttempts: 1,
        passingScore: 1,
        resultVisibility: 'AFTER_RELEASE',
      },
    });
    assessmentIds.push(assessment.id);
    return assessment;
  }

  try {
    const admin = await createUser('ADMIN', 'admin');
    const otherAdmin = await createUser('ADMIN', 'other-admin');
    const student = await createUser('STUDENT', 'student');
    const secondStudent = await createUser('STUDENT', 'second-student');
    const faculty = await createUser('FACULTY', 'faculty');
    const otherFaculty = await createUser('FACULTY', 'other-faculty');
    const event = await createEvent(admin.id, 'assessment-event');
    const otherEvent = await createEvent(admin.id, 'other-event');
    const pendingEvent = await createEvent(admin.id, 'pending-event');
    const team = await createTeam(event.id, student.id, 'confirmed-team', [student.id, secondStudent.id]);
    const otherTeam = await createTeam(otherEvent.id, student.id, 'other-event-team', [student.id]);
    const pendingTeam = await createTeam(pendingEvent.id, secondStudent.id, 'pending-team', [secondStudent.id], 'SUBMITTED');

    await prisma.eventFacultyAssignment.create({
      data: { eventId: event.id, facultyId: faculty.id, assignedById: admin.id },
    });

    await t.test('mounts the APIs, enforces roles, and validates admin publishing requests', async () => {
      const app = require('../../app');
      const server = app.listen(0, '127.0.0.1');
      await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
      });
      try {
        const port = server.address().port;
        const studentToken = generateAccessToken(student);
        const adminToken = generateAccessToken(admin);
        const draft = await createAssessment(admin.id);
        const unauthenticated = await requestJson(port, 'GET', '/api/v1/student/assessments');
        assert.equal(unauthenticated.status, 401);
        const studentList = await requestJson(port, 'GET', '/api/v1/student/assessments', studentToken);
        assert.equal(studentList.status, 200);
        const studentOnAdminRoute = await requestJson(
          port,
          'PATCH',
          `/api/v1/admin/assessments/${draft.id}/status`,
          studentToken,
          { status: 'PUBLISHED' },
        );
        assert.equal(studentOnAdminRoute.status, 403);
        const studentOnFacultyRoute = await requestJson(
          port,
          'GET',
          `/api/v1/faculty/assessments/${draft.id}/enrollments`,
          studentToken,
        );
        assert.equal(studentOnFacultyRoute.status, 403);
        const invalidPublish = await requestJson(
          port,
          'PATCH',
          `/api/v1/admin/assessments/${draft.id}/status`,
          adminToken,
          { status: 'PUBLISHED' },
        );
        assert.equal(invalidPublish.status, 422);
        assert.equal(invalidPublish.body.success, false);
      } finally {
        await new Promise((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
    });

    await t.test('rejects publishing an incomplete assessment and enforces owner scope', async () => {
      const emptyAssessment = await createAssessment(admin.id);
      await assert.rejects(
        lifecycleService.transitionAssessment(admin.id, emptyAssessment.id, 'PUBLISHED'),
        (error) => error.statusCode === 422,
      );
      await assert.rejects(
        lifecycleService.transitionAssessment(admin.id, emptyAssessment.id, 'PAUSED'),
        (error) => error.statusCode === 409,
      );
      await createQuestion(emptyAssessment.id);
      await assert.rejects(
        lifecycleService.transitionAssessment(otherAdmin.id, emptyAssessment.id, 'PUBLISHED'),
        (error) => error.statusCode === 404,
      );
    });

    await t.test('rejects a configured total that differs from question marks', async () => {
      const assessment = await createAssessment(admin.id);
      await prisma.assessment.update({
        where: { id: assessment.id },
        data: { totalMarks: 5 },
      });
      await createQuestion(assessment.id);

      await assert.rejects(
        lifecycleService.transitionAssessment(admin.id, assessment.id, 'PUBLISHED'),
        (error) => error.statusCode === 422 && Boolean(error.errors.totalMarks),
      );
      const unchanged = await prisma.assessment.findUnique({
        where: { id: assessment.id },
        select: { status: true },
      });
      assert.equal(unchanged.status, 'DRAFT');
    });

    await t.test('copies short-answer matching policy from a question bank into the assessment snapshot', async () => {
      const bank = await prisma.questionBank.create({
        data: { ownerId: admin.id, name: `Grading test bank ${suffix}`, visibility: 'SHARED' },
        select: { id: true },
      });
      questionBankIds.push(bank.id);
      const bankQuestion = await questionBankService.createBankQuestion(admin.id, bank.id, {
        questionType: 'SHORT_ANSWER',
        prompt: 'Provide the normalized answer.',
        defaultMarks: 2,
        negativeMarks: 0,
        gradingMode: 'AUTOMATIC',
        shortAnswerMatchMode: 'NORMALIZED',
        options: [{ text: 'accepted answer', isCorrect: true }],
      });
      const assessment = await createAssessment(admin.id);
      const snapshot = await assessmentQuestionService.createAssessmentQuestion(
        admin,
        assessment.id,
        { questionBankQuestionId: bankQuestion.id },
      );
      const defaultedBankQuestion = await questionBankService.createBankQuestion(admin.id, bank.id, {
        questionType: 'SHORT_ANSWER',
        prompt: 'Provide the exact answer.',
        defaultMarks: 1,
        negativeMarks: 0,
        gradingMode: 'AUTOMATIC',
        options: [{ text: 'exact answer', isCorrect: true }],
      });
      const defaultedSnapshot = await assessmentQuestionService.createAssessmentQuestion(
        admin,
        assessment.id,
        { questionBankQuestionId: defaultedBankQuestion.id },
      );

      assert.equal(snapshot.shortAnswerMatchMode, 'NORMALIZED');
      assert.equal(snapshot.questionType, 'SHORT_ANSWER');
      assert.equal(snapshot.options[0].isCorrect, true);
      assert.equal(defaultedBankQuestion.shortAnswerMatchMode, 'EXACT');
      assert.equal(defaultedSnapshot.shortAnswerMatchMode, 'EXACT');
    });

    const eventAssessment = await createAssessment(admin.id, {
      eventId: event.id,
      enrollmentPolicy: 'EVENT_REGISTRATION',
    });
    await createQuestion(eventAssessment.id);
    await t.test('publishes event assessments and requires exact confirmed team eligibility', async () => {
      const published = await lifecycleService.transitionAssessment(admin.id, eventAssessment.id, 'PUBLISHED');
      assert.equal(published.assessment.status, 'PUBLISHED');
      const enrollment = await enrollmentService.createStudentEnrollment(student.id, eventAssessment.id, {});
      assert.equal(enrollment.source, 'EVENT_REGISTRATION');
      assert.equal(enrollment.registrationId, team.registrationId);
      await assert.rejects(
        enrollmentService.createStudentEnrollment(student.id, eventAssessment.id, { teamId: otherTeam.teamId }),
        (error) => error.statusCode === 403,
      );
      await assert.rejects(
        enrollmentService.createStudentEnrollment(student.id, eventAssessment.id, {}),
        (error) => error.statusCode === 409,
      );
      await assert.rejects(
        enrollmentService.createStudentEnrollment(secondStudent.id, eventAssessment.id, { teamId: pendingTeam.teamId }),
        (error) => error.statusCode === 403,
      );
    });

    await t.test('rejects enrollment after the student leaves the active team', async () => {
      await prisma.teamMember.update({
        where: { teamId_userId: { teamId: team.teamId, userId: student.id } },
        data: { status: 'LEFT' },
      });
      await assert.rejects(
        enrollmentService.createStudentEnrollment(student.id, eventAssessment.id, { teamId: team.teamId }),
        (error) => error.statusCode === 403,
      );
      await prisma.teamMember.update({
        where: { teamId_userId: { teamId: team.teamId, userId: student.id } },
        data: { status: 'ACTIVE' },
      });
    });

    await t.test('auto-enrolls eligible confirmed event participants under mandatory policy', async () => {
      const mandatory = await createAssessment(admin.id, {
        eventId: event.id,
        enrollmentPolicy: 'MANDATORY',
      });
      await createQuestion(mandatory.id);
      const result = await lifecycleService.transitionAssessment(admin.id, mandatory.id, 'PUBLISHED');
      assert.equal(result.mandatoryEnrollmentsCreated, 2);
      assert.equal(await prisma.assessmentEnrollment.count({ where: { assessmentId: mandatory.id } }), 2);
      await assert.rejects(
        enrollmentService.createStudentEnrollment(student.id, mandatory.id, {}),
        (error) => error.statusCode === 403,
      );
    });

    await t.test('creates and accepts a one-time invitation token', async () => {
      const invited = await createAssessment(admin.id, { enrollmentPolicy: 'INVITATION' });
      await createQuestion(invited.id);
      await lifecycleService.transitionAssessment(admin.id, invited.id, 'PUBLISHED');
      const invitation = await enrollmentService.createAdminEnrollment(admin.id, invited.id, { userId: student.id });
      assert.equal(invitation.enrollment.status, 'INVITED');
      assert.equal(invitation.enrollment.invitationTokenHash, undefined);
      await assert.rejects(
        enrollmentService.createStudentEnrollment(student.id, invited.id, { invitationToken: 'x'.repeat(64) }),
        (error) => error.statusCode === 403,
      );
      const accepted = await enrollmentService.createStudentEnrollment(student.id, invited.id, {
        invitationToken: invitation.invitationToken,
      });
      assert.equal(accepted.status, 'ENROLLED');
      assert.equal(accepted.source, 'INVITATION');
    });

    await t.test('does not let an invitation bypass event registration eligibility', async () => {
      const inviteOnly = await createAssessment(admin.id, {
        eventId: pendingEvent.id,
        enrollmentPolicy: 'INVITATION',
      });
      await createQuestion(inviteOnly.id);
      await lifecycleService.transitionAssessment(admin.id, inviteOnly.id, 'PUBLISHED');
      await assert.rejects(
        enrollmentService.createAdminEnrollment(admin.id, inviteOnly.id, {
          userId: secondStudent.id,
          teamId: pendingTeam.teamId,
        }),
        (error) => error.statusCode === 403,
      );
    });

    await t.test('rechecks event eligibility when an invited student views or accepts the invitation', async () => {
      const eventInvite = await createAssessment(admin.id, {
        eventId: event.id,
        enrollmentPolicy: 'INVITATION',
      });
      await createQuestion(eventInvite.id);
      await lifecycleService.transitionAssessment(admin.id, eventInvite.id, 'PUBLISHED');
      const invitation = await enrollmentService.createAdminEnrollment(admin.id, eventInvite.id, {
        userId: student.id,
        teamId: team.teamId,
      });
      await prisma.teamMember.update({
        where: { teamId_userId: { teamId: team.teamId, userId: student.id } },
        data: { status: 'LEFT' },
      });
      await assert.rejects(
        enrollmentService.getStudentAssessment(student.id, eventInvite.id),
        (error) => error.statusCode === 404,
      );
      await assert.rejects(
        enrollmentService.createStudentEnrollment(student.id, eventInvite.id, {
          invitationToken: invitation.invitationToken,
        }),
        (error) => error.statusCode === 403,
      );
      await prisma.teamMember.update({
        where: { teamId_userId: { teamId: team.teamId, userId: student.id } },
        data: { status: 'ACTIVE' },
      });
      const accepted = await enrollmentService.createStudentEnrollment(student.id, eventInvite.id, {
        invitationToken: invitation.invitationToken,
      });
      assert.equal(accepted.status, 'ENROLLED');
    });

    await t.test('uses the assessment schedule for enrollment availability', async () => {
      const future = new Date(Date.now() + 60 * 60_000);
      const futureAssessment = await createAssessment(admin.id, {
        opensAt: future,
        closesAt: new Date(future.getTime() + 60 * 60_000),
      });
      await createQuestion(futureAssessment.id);
      await lifecycleService.transitionAssessment(admin.id, futureAssessment.id, 'PUBLISHED');
      await assert.rejects(
        enrollmentService.createStudentEnrollment(student.id, futureAssessment.id, {}),
        (error) => error.statusCode === 409,
      );
      await lifecycleService.transitionAssessment(admin.id, futureAssessment.id, 'PAUSED');
      await assert.rejects(
        enrollmentService.createStudentEnrollment(student.id, futureAssessment.id, {}),
        (error) => error.statusCode === 409,
      );
    });

    await t.test('prevents duplicate rows during concurrent standalone enrollment', async () => {
      const standalone = await createAssessment(admin.id);
      await createQuestion(standalone.id);
      await lifecycleService.transitionAssessment(admin.id, standalone.id, 'PUBLISHED');
      const results = await Promise.allSettled([
        enrollmentService.createStudentEnrollment(secondStudent.id, standalone.id, {}),
        enrollmentService.createStudentEnrollment(secondStudent.id, standalone.id, {}),
      ]);
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      assert.equal(await prisma.assessmentEnrollment.count({
        where: { assessmentId: standalone.id, userId: secondStudent.id },
      }), 1);
    });

    await t.test('preserves enrollment history once an attempt exists', async () => {
      const assessment = await createAssessment(admin.id);
      await createQuestion(assessment.id);
      await lifecycleService.transitionAssessment(admin.id, assessment.id, 'PUBLISHED');
      const { enrollment } = await enrollmentService.createAdminEnrollment(admin.id, assessment.id, {
        userId: student.id,
      });
      await prisma.assessmentAttempt.create({
        data: {
          assessmentEnrollmentId: enrollment.id,
          assessmentId: assessment.id,
          attemptNumber: 1,
          assessmentVersion: 1,
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      });
      await assert.rejects(
        enrollmentService.revokeAdminEnrollment(admin.id, assessment.id, enrollment.id),
        (error) => error.statusCode === 409,
      );
      assert.equal((await prisma.assessmentEnrollment.findUnique({ where: { id: enrollment.id } })).status, 'ENROLLED');
    });

    await t.test('limits faculty enrollment views to assigned events and returns status counts', async () => {
      const adminView = await enrollmentService.listAdminEnrollments(admin.id, eventAssessment.id, {
        page: 1, limit: 20, search: '', sortBy: 'createdAt', sortOrder: 'desc',
      });
      assert.ok(adminView.counts.total >= 1);
      const facultyView = await enrollmentService.listFacultyAssessmentEnrollments(faculty.id, eventAssessment.id, {
        page: 1, limit: 20, search: '', sortBy: 'createdAt', sortOrder: 'desc',
      });
      assert.ok(facultyView.counts.total >= 1);
      await assert.rejects(
        enrollmentService.listFacultyAssessmentEnrollments(otherFaculty.id, eventAssessment.id, {
          page: 1, limit: 20, search: '', sortBy: 'createdAt', sortOrder: 'desc',
        }),
        (error) => error.statusCode === 403,
      );
    });
  } finally {
    if (assessmentIds.length) {
      await prisma.assessmentAttempt.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessmentEnrollment.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessment.deleteMany({ where: { id: { in: assessmentIds } } });
    }
    if (questionBankIds.length) {
      await prisma.questionBank.deleteMany({ where: { id: { in: questionBankIds } } });
    }
    if (eventIds.length) {
      await prisma.eventFacultyAssignment.deleteMany({ where: { eventId: { in: eventIds } } });
      await prisma.eventRegistration.deleteMany({ where: { eventId: { in: eventIds } } });
      await prisma.team.deleteMany({ where: { eventId: { in: eventIds } } });
      await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
