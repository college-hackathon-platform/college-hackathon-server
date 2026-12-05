const { Prisma } = require('@prisma/client');
const prisma = require('../../config/database');
const { resolveAssessmentAnalyticsRange } = require('./assessmentAnalytics.validation');

const ASSESSMENT_STATUSES = ['DRAFT', 'PUBLISHED', 'PAUSED', 'ARCHIVED'];
const ENROLLMENT_STATUSES = ['INVITED', 'ELIGIBLE', 'ENROLLED', 'REVOKED', 'COMPLETED'];
const ENROLLMENT_SOURCES = ['VOLUNTARY', 'MANDATORY', 'INVITATION', 'EVENT_REGISTRATION'];
const ACTIVE_ENROLLMENT_STATUSES = ['ENROLLED'];

function countsByKey(rows, key) {
  return Object.fromEntries(rows.map((row) => [row[key], row._count._all]));
}

function fillMissingCounts(keys, counts) {
  return Object.fromEntries(keys.map((key) => [key, counts[key] || 0]));
}

function countRowsByAssessment(rows) {
  return new Map(rows.map((row) => [row.assessmentId, row._count._all]));
}

function dateKey(value) {
  if (typeof value === 'string') return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

function fillDailySeries(rows, range) {
  const counts = new Map(rows.map((row) => [dateKey(row.day), Number(row.count)]));
  const series = [];
  const cursor = new Date(range.start);

  while (cursor < range.endExclusive) {
    const date = dateKey(cursor);
    series.push({ date, count: counts.get(date) || 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return series;
}

async function getDailyTrend(model, range) {
  const table = model === 'assessment' ? 'Assessment' : 'AssessmentEnrollment';
  return prisma.$queryRaw`
    SELECT to_char(date_trunc('day', "createdAt" AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
      COUNT(*)::int AS count
    FROM ${Prisma.raw(`"${table}"`)}
    WHERE "createdAt" >= ${range.start}
      AND "createdAt" < ${range.endExclusive}
    GROUP BY 1
    ORDER BY 1
  `;
}

async function getAssessmentAnalyticsOverview(filters, now = new Date()) {
  const range = resolveAssessmentAnalyticsRange(filters, now);
  const [
    assessmentTotal,
    assessmentStatusGroups,
    scheduledAssessments,
    completedAssessments,
    enrollmentTotal,
    enrollmentStatusGroups,
    enrollmentSourceGroups,
    enrollmentAssessmentGroups,
    assessmentTrendRows,
    enrollmentTrendRows,
  ] = await Promise.all([
    prisma.assessment.count(),
    prisma.assessment.groupBy({
      by: ['status'],
      _count: { _all: true },
    }),
    prisma.assessment.count({
      where: {
        status: 'PUBLISHED',
        opensAt: { gt: now },
        OR: [{ closesAt: null }, { closesAt: { gt: now } }],
      },
    }),
    prisma.assessment.count({
      where: {
        status: { in: ['PUBLISHED', 'PAUSED'] },
        closesAt: { lte: now },
      },
    }),
    prisma.assessmentEnrollment.count(),
    prisma.assessmentEnrollment.groupBy({
      by: ['status'],
      _count: { _all: true },
    }),
    prisma.assessmentEnrollment.groupBy({
      by: ['source'],
      _count: { _all: true },
    }),
    prisma.assessmentEnrollment.groupBy({
      by: ['assessmentId'],
      _count: { _all: true },
      orderBy: [{ _count: { id: 'desc' } }, { assessmentId: 'asc' }],
      take: 10,
    }),
    getDailyTrend('assessment', range),
    getDailyTrend('enrollment', range),
  ]);

  const assessmentStatusCounts = countsByKey(assessmentStatusGroups, 'status');
  const enrollmentStatusCounts = countsByKey(enrollmentStatusGroups, 'status');
  const enrollmentSourceCounts = countsByKey(enrollmentSourceGroups, 'source');
  const topAssessmentIds = enrollmentAssessmentGroups.map((row) => row.assessmentId);
  const [activeEnrollmentAssessmentGroups, topAssessments] = topAssessmentIds.length
    ? await Promise.all([
      prisma.assessmentEnrollment.groupBy({
        by: ['assessmentId'],
        where: {
          assessmentId: { in: topAssessmentIds },
          status: { in: ACTIVE_ENROLLMENT_STATUSES },
        },
        _count: { _all: true },
      }),
      prisma.assessment.findMany({
        where: { id: { in: topAssessmentIds } },
        select: { id: true, title: true, status: true, enrollmentPolicy: true },
      }),
    ])
    : [[], []];
  const activeByAssessment = countRowsByAssessment(activeEnrollmentAssessmentGroups);
  const assessmentsById = new Map(topAssessments.map((assessment) => [assessment.id, assessment]));

  return {
    scope: 'GLOBAL_PLATFORM',
    asOf: now.toISOString(),
    assessments: {
      total: assessmentTotal,
      byStatus: fillMissingCounts(ASSESSMENT_STATUSES, assessmentStatusCounts),
      scheduled: scheduledAssessments,
      completed: completedAssessments,
      scheduleDefinitions: {
        scheduled: 'PUBLISHED with opensAt in the future and closesAt absent or in the future.',
        completed: 'PUBLISHED or PAUSED with closesAt at or before asOf; ARCHIVED and DRAFT are excluded.',
      },
    },
    enrollments: {
      total: enrollmentTotal,
      active: enrollmentStatusCounts.ENROLLED || 0,
      revoked: enrollmentStatusCounts.REVOKED || 0,
      byStatus: fillMissingCounts(ENROLLMENT_STATUSES, enrollmentStatusCounts),
      bySource: fillMissingCounts(ENROLLMENT_SOURCES, enrollmentSourceCounts),
      activeDefinition: 'Only ENROLLED records count as active; INVITED and ELIGIBLE are not enrolled, and COMPLETED is reported separately.',
      topAssessments: enrollmentAssessmentGroups.map((row) => {
        const assessment = assessmentsById.get(row.assessmentId);
        return {
          assessmentId: row.assessmentId,
          title: assessment?.title || null,
          status: assessment?.status || null,
          enrollmentPolicy: assessment?.enrollmentPolicy || null,
          totalRecords: row._count._all,
          activeEnrollments: activeByAssessment.get(row.assessmentId) || 0,
        };
      }),
      topAssessmentsLimit: 10,
    },
    trends: {
      timezone: range.timezone,
      interval: range.interval,
      startDate: range.startDate,
      endDate: range.endDate,
      assessmentsCreated: fillDailySeries(assessmentTrendRows, range),
      enrollmentsCreated: fillDailySeries(enrollmentTrendRows, range),
    },
  };
}

module.exports = {
  fillMissingCounts,
  getAssessmentAnalyticsOverview,
};
