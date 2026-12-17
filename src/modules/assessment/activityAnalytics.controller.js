const { asyncController } = require('./assessment.http');
const service = require('./activityAnalytics.service');
const prisma = require('../../config/database');
const { accessibleAssessment, accessibleContest } = service;

const listAnalyticsItems = asyncController(async (req) => {
  const actor = req.user;
  const [assessments, contests] = await Promise.all([
    prisma.assessment.findMany({
      where: actor.role === 'ADMIN' ? {} : { creatorId: actor.id },
      orderBy: { createdAt: 'desc' }, take: 100,
      select: { id: true, title: true, status: true, opensAt: true, closesAt: true, _count: { select: { enrollments: true, questions: true } } },
    }),
    prisma.codingContest.findMany({
      where: actor.role === 'ADMIN' ? {} : { OR: [{ creatorId: actor.id }, { assignment: { facultyId: actor.id } }] },
      orderBy: { createdAt: 'desc' }, take: 100,
      select: { id: true, title: true, status: true, startsAt: true, endsAt: true, _count: { select: { registrations: true, problems: true, participants: true, submissions: true } } },
    }),
  ]);
  return { statusCode: 200, message: 'Analytics activity options retrieved.', data: { assessments, contests } };
});

const getAssessment = asyncController(async (req) => {
  const data = await service.assessmentAnalytics(req.user, req.params.assessmentId);
  return { statusCode: 200, message: 'Assessment item analytics retrieved.', data };
});

const getContest = asyncController(async (req) => {
  const data = await service.contestAnalytics(req.user, req.params.contestId);
  return { statusCode: 200, message: 'Coding contest item analytics retrieved.', data };
});

module.exports = { listAnalyticsItems, getAssessment, getContest, accessibleAssessment, accessibleContest };
