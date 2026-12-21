const { z } = require('zod');
const prisma = require('../../config/database');
const { httpError } = require('../assessment/assessment.access');

const profileSchema = z.object({
  displayName: z.string().trim().max(80).optional().default(''),
  bio: z.string().trim().max(500).optional().default(''),
  branch: z.string().trim().max(60).optional().default(''),
  batch: z.string().trim().max(30).optional().default(''),
  graduationYear: z.union([z.number().int().min(2000).max(2100), z.literal(null)]).optional().default(null),
  skills: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([]),
  interests: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([]),
}).strict();

function sanitizeLists(list) {
  return [...new Set((list || []).map((item) => item.trim()).filter(Boolean))];
}

async function getStudentProfile(actor) {
  if (!actor || actor.role !== 'STUDENT') throw httpError(403, 'Student profile access is restricted to students.');
  const user = await prisma.user.findUnique({
    where: { id: actor.id },
    select: { id: true, name: true, email: true, role: true, createdAt: true, studentProfile: true },
  });
  if (!user) throw httpError(404, 'Student account not found.');
  return { user: { id: user.id, name: user.name, email: user.email, role: user.role, createdAt: user.createdAt }, profile: user.studentProfile || null };
}

async function updateStudentProfile(actor, payload) {
  if (!actor || actor.role !== 'STUDENT') throw httpError(403, 'Student profile updates are restricted to students.');
  const validated = profileSchema.parse(payload || {});
  const data = { ...validated, skills: sanitizeLists(validated.skills), interests: sanitizeLists(validated.interests) };
  const values = [data.displayName, data.bio, data.branch, data.batch, data.graduationYear, data.skills.length, data.interests.length];
  const completeness = Math.round((values.filter((value) => value !== '' && value !== null && value !== 0 && value !== false).length / values.length) * 100);
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: actor.id }, select: { id: true, name: true, email: true, role: true } });
    if (!user || user.role !== 'STUDENT') throw httpError(403, 'Student account required.');
    const profile = await tx.studentProfile.upsert({
      where: { userId: actor.id },
      create: { userId: actor.id, ...data },
      update: data,
    });
    return { user, profile: { ...profile, completeness } };
  }, { isolationLevel: 'Serializable' });
}

module.exports = { getStudentProfile, updateStudentProfile, profileSchema };
