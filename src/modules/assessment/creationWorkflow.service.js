const prisma = require('../../config/database');
const { z } = require('zod');
const { httpError } = require('./assessment.access');
const id = z.string().uuid();
const text = z.string().trim().max(20000);
const assignmentSchema = z.object({
  moduleType: z.enum(['ASSESSMENT', 'CODING_CONTEST']), facultyId: id,
  title: z.string().trim().min(3).max(180), description: text.optional(), instructions: text.optional(),
  requirements: z.record(z.string(), z.json()).optional(), marksConfig: z.record(z.string(), z.json()).optional(),
  expectedQuestionTypes: z.array(z.enum(['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE', 'SHORT_ANSWER', 'DESCRIPTIVE', 'CODING'])).max(6).default([]),
  deadline: z.iso.datetime().transform(v => new Date(v)).nullable().optional(),
}).strict();
const actionSchema = z.object({ action: z.enum(['ACCEPT', 'DECLINE', 'SUBMIT', 'APPROVE', 'REJECT', 'REQUEST_CHANGES', 'CANCEL', 'REASSIGN']), note: text.optional(), facultyId: id.optional() }).strict();
const listAssignmentsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(200),
  search: z.string().trim().max(100).optional().default(''),
  moduleType: z.enum(['ASSESSMENT', 'CODING_CONTEST']).optional(),
  status: z.enum(['PENDING', 'ACCEPTED', 'DECLINED', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(),
  facultyId: id.optional(),
}).strict();
function audit(tx, actor, resourceType, resourceId, action, details = {}) {
  return tx.managementAudit.create({ data: { actorId: actor.id, resourceType, resourceId, action, details } });
}
async function activeFaculty(tx, facultyId) {
  if (!await tx.user.findFirst({ where: { id: facultyId, role: 'FACULTY', status: 'ACTIVE' }, select: { id: true } })) throw httpError(422, 'Select an ACTIVE Faculty account.');
}
const include = {
  faculty: {
    select: { id: true, name: true, email: true, status: true },
  },
};
async function list(actor, filters = {}) {
  const { page, limit, search, moduleType, status, facultyId } = listAssignmentsSchema.parse(filters);
  const where = actor.role === 'ADMIN' ? {} : { facultyId: actor.id };
  if (actor.role === 'ADMIN' && facultyId) where.facultyId = facultyId;
  if (moduleType) where.moduleType = moduleType;
  if (status) where.status = status;
  if (search) {
    where.OR = [
      { title: { contains: search, mode: 'insensitive' } },
      { faculty: { name: { contains: search, mode: 'insensitive' } } },
      { faculty: { email: { contains: search, mode: 'insensitive' } } },
    ];
  }
  const [items, total] = await Promise.all([
    prisma.creationAssignment.findMany({
      where,
      include: {
        ...include,
        targetAssessment: { select: { id: true, title: true, status: true } },
        targetContest: { select: { id: true, title: true, status: true } },
      },
      orderBy: { updatedAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.creationAssignment.count({ where }),
  ]);
  return { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function getById(actor, assignmentId) {
  id.parse(assignmentId);
  const item = await prisma.creationAssignment.findFirst({
    where: {
      id: assignmentId,
      ...(actor.role === 'ADMIN' ? {} : { facultyId: actor.id }),
    },
    include: {
      ...include,
      targetAssessment: { select: { id: true, title: true, status: true, totalMarks: true } },
      targetContest: { select: { id: true, title: true, status: true } },
    },
  });
  if (!item) throw httpError(404, 'Creation assignment not found.');
  return item;
}
async function create(actor, input) {
  if (actor.role !== 'ADMIN') throw httpError(403, 'Admin access required.');
  const payload = assignmentSchema.parse(input);
  return prisma.$transaction(async tx => {
    await activeFaculty(tx, payload.facultyId);
    const item = await tx.creationAssignment.create({ data: { ...payload, createdById: actor.id }, include });
    await audit(tx, actor, 'ASSIGNMENT', item.id, 'CREATE', { facultyId: payload.facultyId });
    return item;
  }, { isolationLevel: 'Serializable' });
}
async function action(actor, assignmentId, input) {
  id.parse(assignmentId);
  const { action: command, note = '', facultyId } = actionSchema.parse(input);
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "CreationAssignment" WHERE "id" = ${assignmentId}::uuid FOR UPDATE`;
    const item = await tx.creationAssignment.findFirst({ where: { id: assignmentId, ...(actor.role === 'ADMIN' ? {} : { facultyId: actor.id }) } });
    if (!item) throw httpError(404, 'Assignment not found.');
    const admin = actor.role === 'ADMIN';
    if (admin ? ['ACCEPT', 'DECLINE', 'SUBMIT'].includes(command) : !['ACCEPT', 'DECLINE', 'SUBMIT'].includes(command)) throw httpError(403, 'Action is not permitted for your role.');
    const allowed = { ACCEPT: ['PENDING'], DECLINE: ['PENDING'], SUBMIT: ['ACCEPTED', 'IN_PROGRESS', 'REJECTED'], APPROVE: ['SUBMITTED'], REJECT: ['SUBMITTED'], REQUEST_CHANGES: ['SUBMITTED'], CANCEL: ['PENDING', 'ACCEPTED', 'IN_PROGRESS', 'SUBMITTED', 'REJECTED', 'DECLINED'], REASSIGN: ['PENDING', 'ACCEPTED', 'IN_PROGRESS', 'REJECTED', 'DECLINED'] };
    if (!allowed[command].includes(item.status)) throw httpError(409, `Cannot ${command.toLowerCase()} a ${item.status} assignment.`);
    const next = { ACCEPT: 'ACCEPTED', DECLINE: 'DECLINED', SUBMIT: 'SUBMITTED', APPROVE: 'APPROVED', REJECT: 'REJECTED', REQUEST_CHANGES: 'REJECTED', CANCEL: 'CANCELLED', REASSIGN: 'PENDING' }[command];
    const data = { status: next };
    if (['ACCEPT', 'DECLINE'].includes(command)) Object.assign(data, { respondedAt: new Date(), responseNote: note });
    if (['APPROVE', 'REJECT', 'REQUEST_CHANGES'].includes(command)) Object.assign(data, { reviewedAt: new Date(), reviewNote: note });
    if (command === 'CANCEL') data.cancelledAt = new Date();
    if (command === 'REASSIGN') {
      if (!facultyId) throw httpError(422, 'Faculty is required.');
      await activeFaculty(tx, facultyId);
      Object.assign(data, { facultyId, reassignedAt: new Date(), respondedAt: null, responseNote: null, submittedAt: null, reviewNote: null });
      if (item.targetAssessmentId) await tx.assessment.update({ where: { id: item.targetAssessmentId }, data: { creatorId: facultyId } });
      if (item.targetContestId) await tx.codingContest.update({ where: { id: item.targetContestId }, data: { creatorId: facultyId, status: 'DRAFT' } });
    }
    if (command === 'SUBMIT') {
      if (item.moduleType === 'ASSESSMENT') {
        if (!item.targetAssessmentId || !await tx.assessmentQuestion.count({ where: { assessmentId: item.targetAssessmentId } })) throw httpError(422, 'Create the assessment and add at least one question before submitting.');
      } else {
        const contest = item.targetContestId && await tx.codingContest.findUnique({
          where: { id: item.targetContestId },
          include: {
            problems: {
              include: { testCases: true },
            },
          },
        });
        if (!contest || !contest.allowedLanguages.length || !contest.durationMinutes || !contest.problems.length || contest.problems.some(p => !p.testCases.length)) throw httpError(422, 'Contest needs duration, languages, problems and test cases.');
        await tx.codingContest.update({ where: { id: contest.id }, data: { status: 'UNDER_REVIEW' } });
      }
      data.submittedAt = new Date();
    }
    if (item.targetContestId && ['APPROVE', 'REJECT', 'REQUEST_CHANGES'].includes(command)) await tx.codingContest.update({ where: { id: item.targetContestId }, data: { status: command === 'APPROVE' ? 'APPROVED' : 'DRAFT', reviewNote: note, reviewedAt: new Date() } });
    const updated = await tx.creationAssignment.update({ where: { id: assignmentId }, data, include });
    await audit(tx, actor, 'ASSIGNMENT', item.id, command, { from: item.status, to: next, note, ...(facultyId ? { facultyId } : {}) });
    return updated;
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}
module.exports = { list, getById, create, action, audit, activeFaculty, assignmentSchema, actionSchema, listAssignmentsSchema };
