const {
  assessmentAnalyticsDateRangeSchema,
} = require('./assessmentAnalytics.validation');
const assessmentAnalyticsService = require('./assessmentAnalytics.service');
const { successResponse } = require('./analytics/analytics.response');

async function getOverview(req, res, next) {
  try {
    const filters = assessmentAnalyticsDateRangeSchema.parse(req.query);
    const data = await assessmentAnalyticsService.getAssessmentAnalyticsOverview(filters);
    return successResponse(
      res,
      'Assessment analytics overview retrieved successfully.',
      data,
      {
        startDate: data.trends.startDate,
        endDate: data.trends.endDate,
        timezone: data.trends.timezone,
        interval: data.trends.interval,
      },
    );
  } catch (error) {
    if (error?.name === 'ZodError') {
      return res.status(422).json({
        success: false,
        message: error.issues[0]?.message || 'Invalid assessment analytics filters.',
        errors: Object.fromEntries(
          error.issues.map((issue) => [issue.path.join('.') || 'request', issue.message]),
        ),
      });
    }
    return next(error);
  }
}

module.exports = { getOverview };
