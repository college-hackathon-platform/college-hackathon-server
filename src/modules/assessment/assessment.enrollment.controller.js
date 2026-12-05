const {
  assessmentIdSchema,
  createEnrollmentSchema,
  enrollmentIdSchema,
  lifecycleStatusSchema,
  listEnrollmentSchema,
  revokeEnrollmentSchema,
  studentAssessmentListSchema,
  studentEnrollmentSchema,
} = require('./assessment.lifecycle.validation');
const { serializeAssessment } = require('./assessment.serializers');
const { asyncController } = require('./assessment.http');
const assessmentEnrollmentService = require('./assessment.enrollment.service');
const assessmentLifecycleService = require('./assessment.lifecycle.service');

const transitionLifecycle = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const { status } = lifecycleStatusSchema.parse(req.body);
  const result = await assessmentLifecycleService.transitionAssessment(req.user, assessmentId, status);
  return {
    statusCode: 200,
    message: `Assessment ${status.toLowerCase()} successfully.`,
    data: {
      assessment: serializeAssessment(result.assessment),
      mandatoryEnrollmentsCreated: result.mandatoryEnrollmentsCreated,
    },
  };
});

const listAdminEnrollments = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const filters = listEnrollmentSchema.parse(req.query);
  const result = await assessmentEnrollmentService.listAdminEnrollments(req.user, assessmentId, filters);
  return {
    statusCode: 200,
    message: 'Assessment enrollments retrieved successfully.',
    data: result,
  };
});

const getAdminEnrollment = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const enrollmentId = enrollmentIdSchema.parse(req.params.enrollmentId);
  const enrollment = await assessmentEnrollmentService.getAdminEnrollment(req.user, assessmentId, enrollmentId);
  return {
    statusCode: 200,
    message: 'Assessment enrollment retrieved successfully.',
    data: { enrollment },
  };
});

const createAdminEnrollment = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const payload = createEnrollmentSchema.parse(req.body);
  const result = await assessmentEnrollmentService.createAdminEnrollment(req.user, assessmentId, payload);
  return {
    statusCode: 201,
    message: result.invitationToken ? 'Assessment invitation created successfully.' : 'Student enrolled successfully.',
    data: {
      enrollment: result.enrollment,
      ...(result.invitationToken ? { invitationToken: result.invitationToken } : {}),
    },
  };
});

const revokeAdminEnrollment = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const enrollmentId = enrollmentIdSchema.parse(req.params.enrollmentId);
  revokeEnrollmentSchema.parse(req.body);
  const enrollment = await assessmentEnrollmentService.revokeAdminEnrollment(
    req.user,
    assessmentId,
    enrollmentId,
  );
  return {
    statusCode: 200,
    message: 'Assessment enrollment revoked successfully.',
    data: { enrollment },
  };
});

const listStudentAssessments = asyncController(async (req) => {
  const filters = studentAssessmentListSchema.parse(req.query);
  const result = await assessmentEnrollmentService.listStudentAssessments(req.user.id, filters);
  return {
    statusCode: 200,
    message: 'Available assessments retrieved successfully.',
    data: result,
  };
});

const getStudentAssessment = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const result = await assessmentEnrollmentService.getStudentAssessment(req.user.id, assessmentId);
  return {
    statusCode: 200,
    message: 'Assessment retrieved successfully.',
    data: result,
  };
});

const getStudentEnrollment = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const result = await assessmentEnrollmentService.getStudentEnrollment(req.user.id, assessmentId);
  return {
    statusCode: 200,
    message: 'Assessment enrollment status retrieved successfully.',
    data: result,
  };
});

const createStudentEnrollment = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const payload = studentEnrollmentSchema.parse(req.body);
  const enrollment = await assessmentEnrollmentService.createStudentEnrollment(
    req.user.id,
    assessmentId,
    payload,
  );
  return {
    statusCode: 201,
    message: 'Assessment enrollment completed successfully.',
    data: { enrollment },
  };
});

const listFacultyAssessmentEnrollments = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const filters = listEnrollmentSchema.parse(req.query);
  const result = await assessmentEnrollmentService.listFacultyAssessmentEnrollments(
    req.user.id,
    assessmentId,
    filters,
  );
  return {
    statusCode: 200,
    message: 'Assessment enrollments retrieved successfully.',
    data: result,
  };
});

const getFacultyAssessmentEnrollment = asyncController(async (req) => {
  const assessmentId = assessmentIdSchema.parse(req.params.assessmentId);
  const enrollmentId = enrollmentIdSchema.parse(req.params.enrollmentId);
  const enrollment = await assessmentEnrollmentService.getFacultyAssessmentEnrollment(
    req.user.id,
    assessmentId,
    enrollmentId,
  );
  return {
    statusCode: 200,
    message: 'Assessment enrollment retrieved successfully.',
    data: { enrollment },
  };
});

module.exports = {
  createAdminEnrollment,
  createStudentEnrollment,
  getAdminEnrollment,
  getFacultyAssessmentEnrollment,
  getStudentAssessment,
  getStudentEnrollment,
  listAdminEnrollments,
  listFacultyAssessmentEnrollments,
  listStudentAssessments,
  revokeAdminEnrollment,
  transitionLifecycle,
};
