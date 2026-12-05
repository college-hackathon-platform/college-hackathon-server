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
        try { resolve({ status: response.statusCode, body: JSON.parse(rawBody) }); }
        catch { reject(new Error('Non-JSON response')); }
      });
    });
    request.on('error', reject);
    if (body) request.write(JSON.stringify(body));
    request.end();
  });
}

test('assessment evaluator invitation lifecycle', { skip: !integrationEnabled }, async (t) => {
  const suffix = randomUUID();
  const userIds = [];
  const assessmentIds = [];
  const eventIds = [];
  const invitationIds = [];
  let server;
  let port;

  async function createUser(role, prefix) {
    const user = await prisma.user.create({
      data: {
        name: `${prefix} ${suffix.slice(0, 8)}`,
        email: `${prefix.toLowerCase()}-${suffix}@example.invalid`,
        passwordHash: `inv-test-${suffix}`,
        role,
        status: 'ACTIVE',
      },
      select: { id: true, role: true, email: true },
    });
    userIds.push(user.id);
    return user;
  }

  try {
    const admin = await createUser('ADMIN', 'admin');
    const faculty = await createUser('FACULTY', 'faculty');
    const evaluatorUser = await createUser('FACULTY', 'evaluator');
    const student = await createUser('STUDENT', 'student');
    const externalEvaluator = await createUser('STUDENT', 'externalevaluator');
    const otherUser = await createUser('STUDENT', 'other');

    const tokens = {
      admin: generateAccessToken(admin),
      faculty: generateAccessToken(faculty),
      evaluator: generateAccessToken(evaluatorUser),
      student: generateAccessToken(student),
      externalEvaluator: generateAccessToken(externalEvaluator),
      other: generateAccessToken(otherUser),
    };

    const event = await prisma.event.create({
      data: {
        title: `Inv test event ${suffix.slice(0, 8)}`,
        slug: `inv-test-event-${suffix.slice(0, 20)}`,
        description: 'Test',
        status: 'PUBLISHED',
        createdById: admin.id,
      },
      select: { id: true },
    });
    eventIds.push(event.id);

    const assessment = await prisma.assessment.create({
      data: {
        creatorId: admin.id,
        eventId: event.id,
        title: `Inv test assessment ${suffix.slice(0, 8)}`,
        instructions: '',
        status: 'PUBLISHED',
        enrollmentPolicy: 'VOLUNTARY',
        opensAt: new Date(Date.now() - 60_000),
        closesAt: new Date(Date.now() + 60 * 60_000),
        durationMinutes: 20,
        maxAttempts: 1,
        resultVisibility: 'AFTER_RELEASE',
      },
      select: { id: true },
    });
    assessmentIds.push(assessment.id);

    const archivedAssessment = await prisma.assessment.create({
      data: {
        creatorId: admin.id,
        title: `Archived ${suffix.slice(0, 8)}`,
        instructions: '',
        status: 'ARCHIVED',
        enrollmentPolicy: 'VOLUNTARY',
        durationMinutes: 10,
        maxAttempts: 1,
        resultVisibility: 'AFTER_RELEASE',
      },
      select: { id: true },
    });
    assessmentIds.push(archivedAssessment.id);

    const app = require('../../app');
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    port = server.address().port;

    const adminInvBase = `/api/v1/admin/assessments/${assessment.id}/evaluator-invitations`;
    const adminProgressUrl = `/api/v1/admin/assessments/${assessment.id}/evaluator-invitations/progress`;

    await t.test('unauthenticated request is rejected', async () => {
      const response = await requestJson(port, 'GET', adminInvBase, null);
      assert.equal(response.status, 401);
    });

    await t.test('student cannot access admin invitation routes', async () => {
      const response = await requestJson(port, 'GET', adminInvBase, tokens.student);
      assert.equal(response.status, 403);
    });

    await t.test('admin can invite an evaluator', async () => {
      const response = await requestJson(port, 'POST', adminInvBase, tokens.admin, {
        email: evaluatorUser.email,
        name: 'Test Evaluator',
      });
      assert.equal(response.status, 201);
      assert.ok(response.body.data.invitation.id);
      assert.equal(response.body.data.invitation.email, evaluatorUser.email);
      assert.equal(response.body.data.invitation.status, 'PENDING');
      assert.ok(response.body.data.copyableLink);
      // Raw token must not appear in the invitation record
      const inv = await prisma.assessmentEvaluatorInvitation.findUnique({
        where: { id: response.body.data.invitation.id },
        select: { tokenHash: true },
      });
      assert.ok(inv.tokenHash.length === 64, 'token must be stored as SHA-256 hex');
      invitationIds.push(response.body.data.invitation.id);
    });

    await t.test('duplicate active invitation is rejected', async () => {
      const response = await requestJson(port, 'POST', adminInvBase, tokens.admin, {
        email: evaluatorUser.email,
      });
      assert.equal(response.status, 409);
    });

    await t.test('invitation to archived assessment is rejected', async () => {
      const archivedBase = `/api/v1/admin/assessments/${archivedAssessment.id}/evaluator-invitations`;
      const response = await requestJson(port, 'POST', archivedBase, tokens.admin, {
        email: evaluatorUser.email,
      });
      assert.equal(response.status, 409);
    });

    await t.test('admin can list invitations', async () => {
      const response = await requestJson(port, 'GET', adminInvBase, tokens.admin);
      assert.equal(response.status, 200);
      assert.ok(Array.isArray(response.body.data.invitations));
      assert.equal(response.body.data.invitations.length >= 1, true);
    });

    await t.test('admin can view evaluation progress', async () => {
      const response = await requestJson(port, 'GET', adminProgressUrl, tokens.admin);
      assert.equal(response.status, 200);
      assert.ok(typeof response.body.data.submittedAttempts === 'number');
      assert.ok(Array.isArray(response.body.data.assignedEvaluators));
    });

    // Extract the copyable link token from the DB for acceptance tests
    const dbInvitation = await prisma.assessmentEvaluatorInvitation.findFirst({
      where: { assessmentId: assessment.id, email: evaluatorUser.email, status: 'PENDING' },
      select: { id: true, tokenHash: true },
    });
    assert.ok(dbInvitation);

    // We need the raw token — resend to rotate and capture from copyableLink
    const resendResponse = await requestJson(
      port,
      'POST',
      `/api/v1/admin/assessment-evaluator-invitations/${dbInvitation.id}/resend`,
      tokens.admin,
    );
    assert.equal(resendResponse.status, 200);
    const rawToken = resendResponse.body.data.copyableLink.split('/').pop();

    await t.test('public token lookup returns invitation details without sensitive data', async () => {
      const response = await requestJson(
        port,
        'GET',
        `/api/v1/assessment-evaluator/invitations/${encodeURIComponent(rawToken)}`,
        null,
      );
      assert.equal(response.status, 200);
      assert.equal(response.body.data.invitation.assessment.id, assessment.id);
      assert.equal(response.body.data.invitation.email, evaluatorUser.email);
      // tokenHash must not be exposed
      assert.equal(Object.hasOwn(response.body.data.invitation, 'tokenHash'), false);
    });

    await t.test('wrong-user cannot accept invitation', async () => {
      const response = await requestJson(
        port,
        'POST',
        `/api/v1/assessment-evaluator/invitations/${encodeURIComponent(rawToken)}/accept`,
        tokens.other,
      );
      assert.equal(response.status, 403);
    });

    await t.test('unauthenticated acceptance is rejected', async () => {
      const response = await requestJson(
        port,
        'POST',
        `/api/v1/assessment-evaluator/invitations/${encodeURIComponent(rawToken)}/accept`,
        null,
      );
      assert.equal(response.status, 401);
    });

    await t.test('correct user can accept invitation', async () => {
      const response = await requestJson(
        port,
        'POST',
        `/api/v1/assessment-evaluator/invitations/${encodeURIComponent(rawToken)}/accept`,
        tokens.evaluator,
      );
      assert.equal(response.status, 200);
      assert.equal(response.body.data.invitation.status, 'ACCEPTED');
      assert.ok(response.body.data.invitation.acceptedAt);
      assert.equal(response.body.data.invitation.acceptedByUserId, evaluatorUser.id);
    });

    await t.test('double-acceptance is rejected', async () => {
      const response = await requestJson(
        port,
        'POST',
        `/api/v1/assessment-evaluator/invitations/${encodeURIComponent(rawToken)}/accept`,
        tokens.evaluator,
      );
      assert.equal(response.status, 409);
    });

    await t.test('accepted evaluator can access evaluation workspace', async () => {
      const response = await requestJson(
        port,
        'GET',
        `/api/v1/assessment-evaluator/evaluations/assessments`,
        tokens.evaluator,
      );
      assert.equal(response.status, 200);
      const found = response.body.data.items.find((item) => item.id === assessment.id);
      assert.ok(found, 'accepted evaluator should see the assigned assessment');
    });

    await t.test('accepted evaluator cannot access unrelated assessment', async () => {
      const response = await requestJson(
        port,
        'GET',
        `/api/v1/assessment-evaluator/evaluations/assessments/${archivedAssessment.id}`,
        tokens.evaluator,
      );
      assert.equal(response.status, 403);
    });

    await t.test('student cannot access evaluator workspace', async () => {
      const response = await requestJson(
        port,
        'GET',
        `/api/v1/assessment-evaluator/evaluations/assessments`,
        tokens.student,
      );
      assert.equal(response.status, 403);
    });

    await t.test('admin can revoke an accepted invitation', async () => {
      const response = await requestJson(
        port,
        'PATCH',
        `/api/v1/admin/assessment-evaluator-invitations/${dbInvitation.id}/revoke`,
        tokens.admin,
      );
      assert.equal(response.status, 200);
      assert.equal(response.body.data.invitation.status, 'REVOKED');
    });

    await t.test('revoked evaluator loses workspace access', async () => {
      const response = await requestJson(
        port,
        'GET',
        `/api/v1/assessment-evaluator/evaluations/assessments/${assessment.id}`,
        tokens.evaluator,
      );
      assert.equal(response.status, 403);
    });

    await t.test('external STUDENT-role evaluator can accept and evaluate, and loses access on revocation', async () => {
      const inviteResponse = await requestJson(port, 'POST', adminInvBase, tokens.admin, {
        email: externalEvaluator.email,
        name: 'External Evaluator',
      });
      assert.equal(inviteResponse.status, 201);
      const externalToken = inviteResponse.body.data.copyableLink.split('/').pop();
      const externalInvitationId = inviteResponse.body.data.invitation.id;

      const accepted = await requestJson(
        port,
        'POST',
        `/api/v1/assessment-evaluator/invitations/${encodeURIComponent(externalToken)}/accept`,
        tokens.externalEvaluator,
      );
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body.data.invitation.status, 'ACCEPTED');

      const workspace = await requestJson(
        port,
        'GET',
        '/api/v1/assessment-evaluator/evaluations/assessments',
        tokens.externalEvaluator,
      );
      assert.equal(workspace.status, 200);
      assert.ok(
        (workspace.body.data.items || []).some((item) => item.id === assessment.id),
        'STUDENT-role external evaluator should see the assigned assessment',
      );
      const detail = await requestJson(
        port,
        'GET',
        `/api/v1/assessment-evaluator/evaluations/assessments/${assessment.id}`,
        tokens.externalEvaluator,
      );
      assert.equal(detail.status, 200);

      const revoked = await requestJson(
        port,
        'PATCH',
        `/api/v1/admin/assessment-evaluator-invitations/${externalInvitationId}/revoke`,
        tokens.admin,
      );
      assert.equal(revoked.status, 200);

      const afterRevoke = await requestJson(
        port,
        'GET',
        `/api/v1/assessment-evaluator/evaluations/assessments/${assessment.id}`,
        tokens.externalEvaluator,
      );
      assert.equal(afterRevoke.status, 403);
      const listAfterRevoke = await requestJson(
        port,
        'GET',
        '/api/v1/assessment-evaluator/evaluations/assessments',
        tokens.externalEvaluator,
      );
      assert.equal(listAfterRevoke.status, 403);
    });

    await t.test('revoked invitation token is rejected on public lookup', async () => {
      const response = await requestJson(
        port,
        'GET',
        `/api/v1/assessment-evaluator/invitations/${encodeURIComponent(rawToken)}`,
        null,
      );
      assert.equal(response.status, 410);
    });

    await t.test('invalid token returns 404', async () => {
      const response = await requestJson(
        port,
        'GET',
        `/api/v1/assessment-evaluator/invitations/invalid-token`,
        null,
      );
      assert.equal(response.status, 404);
    });

    await t.test('existing event evaluator invitations are unaffected', async () => {
      const eventInvResponse = await requestJson(
        port,
        'GET',
        `/api/v1/admin/events/${event.id}/evaluators`,
        tokens.admin,
      );
      assert.equal(eventInvResponse.status, 200);
      assert.ok(Array.isArray(eventInvResponse.body.data.invitations));
    });

  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));

    if (invitationIds.length) {
      await prisma.assessmentEvaluatorInvitation.deleteMany({ where: { id: { in: invitationIds } } });
    }
    if (assessmentIds.length) {
      await prisma.assessmentEvaluatorInvitation.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessmentEnrollment.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessmentQuestion.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessment.deleteMany({ where: { id: { in: assessmentIds } } });
    }
    if (eventIds.length) {
      await prisma.eventEvaluatorInvitation.deleteMany({ where: { eventId: { in: eventIds } } });
      await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
