const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const test = require('node:test');

require('dotenv').config({ quiet: true });

const prisma = require('../../config/database');
const { generateAccessToken } = require('../../utils/token');

const integrationEnabled = process.env.ASSESSMENT_INTEGRATION_TESTS === '1';

function requestJson(port, method, path, token) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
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
    request.end();
  });
}

test('assessment analytics API integration', { skip: !integrationEnabled }, async (t) => {
  const suffix = randomUUID();
  const userIds = [];
  const assessmentIds = [];
  let server;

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

  async function createAssessment(creatorId, values) {
    const assessment = await prisma.assessment.create({
      data: {
        creatorId,
        title: `Analytics ${suffix.slice(0, 8)} ${assessmentIds.length}`,
        status: values.status,
        enrollmentPolicy: values.enrollmentPolicy || 'VOLUNTARY',
        durationMinutes: 30,
        opensAt: values.opensAt ?? null,
        closesAt: values.closesAt ?? null,
        createdAt: values.createdAt,
      },
      select: { id: true },
    });
    assessmentIds.push(assessment.id);
    return assessment;
  }

  try {
    const admin = await createUser('ADMIN', 'analytics-admin');
    const students = [];
    for (let index = 0; index < 5; index += 1) {
      students.push(await createUser('STUDENT', `analytics-student-${index}`));
    }
    const adminToken = generateAccessToken(admin);
    const now = new Date();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const createdToday = new Date(todayStart.getTime() + 12 * 60 * 60 * 1000);
    const createdTomorrow = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);
    const today = todayStart.toISOString().slice(0, 10);

    await t.test('rejects unauthenticated, non-admin, and invalid-filter requests', async () => {
      const app = require('../../app');
      server = app.listen(0, '127.0.0.1');
      await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
      });
      const port = server.address().port;

      const unauthenticated = await requestJson(port, 'GET', '/api/v1/admin/assessment-analytics/overview');
      assert.equal(unauthenticated.status, 401);

      const studentToken = generateAccessToken(students[0]);
      const forbidden = await requestJson(
        port,
        'GET',
        '/api/v1/admin/assessment-analytics/overview',
        studentToken,
      );
      assert.equal(forbidden.status, 403);

      const adminToken = generateAccessToken(admin);
      const invalid = await requestJson(
        port,
        'GET',
        '/api/v1/admin/assessment-analytics/overview?startDate=2026-02-30',
        adminToken,
      );
      assert.equal(invalid.status, 422);
    });

    const baselineResponse = await requestJson(
      server.address().port,
      'GET',
      `/api/v1/admin/assessment-analytics/overview?startDate=${today}&endDate=${today}`,
      adminToken,
    );
    assert.equal(baselineResponse.status, 200);
    const baseline = baselineResponse.body.data;

    const draft = await createAssessment(admin.id, { status: 'DRAFT', createdAt: createdToday });
    const scheduled = await createAssessment(admin.id, {
      status: 'PUBLISHED',
      opensAt: new Date(now.getTime() + 60 * 60 * 1000),
      closesAt: new Date(now.getTime() + 2 * 60 * 60 * 1000),
      createdAt: createdToday,
    });
    const completedPublished = await createAssessment(admin.id, {
      status: 'PUBLISHED',
      opensAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
      closesAt: new Date(now.getTime() - 60 * 1000),
      createdAt: createdToday,
    });
    const completedPaused = await createAssessment(admin.id, {
      status: 'PAUSED',
      closesAt: new Date(now.getTime() - 60 * 1000),
      createdAt: createdToday,
    });
    await createAssessment(admin.id, {
      status: 'ARCHIVED',
      closesAt: new Date(now.getTime() - 60 * 1000),
      createdAt: createdTomorrow,
    });
    const enrollments = [
      { status: 'INVITED', source: 'INVITATION' },
      { status: 'ELIGIBLE', source: 'VOLUNTARY' },
      { status: 'ENROLLED', source: 'EVENT_REGISTRATION' },
      { status: 'REVOKED', source: 'MANDATORY' },
      { status: 'COMPLETED', source: 'VOLUNTARY' },
    ];
    for (const [index, enrollment] of enrollments.entries()) {
      await prisma.assessmentEnrollment.create({
        data: {
          assessmentId: scheduled.id,
          userId: students[index].id,
          status: enrollment.status,
          source: enrollment.source,
          createdAt: createdToday,
        },
      });
    }

    await t.test('calculates schedule, enrollment, grouping, and inclusive date metrics', async () => {
      const response = await requestJson(
        server.address().port,
        'GET',
        `/api/v1/admin/assessment-analytics/overview?startDate=${today}&endDate=${today}`,
        adminToken,
      );
      assert.equal(response.status, 200);
      const { assessments: assessmentMetrics, enrollments: enrollmentMetrics, trends } = response.body.data;

      assert.equal(assessmentMetrics.total, baseline.assessments.total + 5);
      assert.equal(assessmentMetrics.byStatus.DRAFT, baseline.assessments.byStatus.DRAFT + 1);
      assert.equal(assessmentMetrics.byStatus.PUBLISHED, baseline.assessments.byStatus.PUBLISHED + 2);
      assert.equal(assessmentMetrics.byStatus.PAUSED, baseline.assessments.byStatus.PAUSED + 1);
      assert.equal(assessmentMetrics.byStatus.ARCHIVED, baseline.assessments.byStatus.ARCHIVED + 1);
      assert.equal(assessmentMetrics.scheduled, baseline.assessments.scheduled + 1);
      assert.equal(assessmentMetrics.completed, baseline.assessments.completed + 2);
      assert.equal(enrollmentMetrics.total, baseline.enrollments.total + enrollments.length);
      assert.equal(enrollmentMetrics.byStatus.INVITED, baseline.enrollments.byStatus.INVITED + 1);
      assert.equal(enrollmentMetrics.byStatus.ELIGIBLE, baseline.enrollments.byStatus.ELIGIBLE + 1);
      assert.equal(enrollmentMetrics.byStatus.ENROLLED, baseline.enrollments.byStatus.ENROLLED + 1);
      assert.equal(enrollmentMetrics.byStatus.REVOKED, baseline.enrollments.byStatus.REVOKED + 1);
      assert.equal(enrollmentMetrics.byStatus.COMPLETED, baseline.enrollments.byStatus.COMPLETED + 1);
      assert.equal(enrollmentMetrics.active, baseline.enrollments.active + 1);
      assert.equal(enrollmentMetrics.revoked, baseline.enrollments.revoked + 1);
      assert.equal(enrollmentMetrics.bySource.INVITATION, baseline.enrollments.bySource.INVITATION + 1);
      assert.equal(enrollmentMetrics.bySource.VOLUNTARY, baseline.enrollments.bySource.VOLUNTARY + 2);
      assert.equal(enrollmentMetrics.bySource.EVENT_REGISTRATION, baseline.enrollments.bySource.EVENT_REGISTRATION + 1);
      assert.equal(enrollmentMetrics.bySource.MANDATORY, baseline.enrollments.bySource.MANDATORY + 1);
      const scheduledAssessmentMetrics = enrollmentMetrics.topAssessments.find((item) => item.assessmentId === scheduled.id);
      assert.ok(scheduledAssessmentMetrics);
      assert.equal(scheduledAssessmentMetrics.totalRecords, enrollments.length);
      assert.equal(scheduledAssessmentMetrics.activeEnrollments, 1);
      assert.equal(trends.assessmentsCreated.length, 1);
      assert.equal(trends.assessmentsCreated[0].date, today);
      assert.equal(trends.assessmentsCreated[0].count, baseline.trends.assessmentsCreated[0].count + 4);
      assert.equal(trends.enrollmentsCreated[0].count, baseline.trends.enrollmentsCreated[0].count + enrollments.length);
      assert.equal(trends.timezone, 'UTC');
      assert.notEqual(draft.id, scheduled.id);
      assert.notEqual(completedPublished.id, completedPaused.id);
    });
  } finally {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    if (assessmentIds.length) {
      await prisma.assessmentEnrollment.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
      await prisma.assessment.deleteMany({ where: { id: { in: assessmentIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
