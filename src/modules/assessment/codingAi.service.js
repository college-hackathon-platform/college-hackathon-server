const prisma = require('../../config/database');
const { httpError } = require('./assessment.access');
const { SUPPORTED_LANGUAGES } = require('./codingLanguages');

function actorId(actor) { if (!actor || !['ADMIN', 'FACULTY'].includes(actor.role)) throw httpError(403, 'AI coding review access denied.'); return actor; }

async function accessibleCodingBatch(actor, batchId) {
  actorId(actor);
  const batch = await prisma.aIGenerationBatch.findFirst({ where: { id: batchId, ...(actor.role === 'ADMIN' ? {} : { createdById: actor.id }) }, select: { id: true, createdById: true, targetModule: true, targetQuestionBankId: true, requirements: true } });
  if (!batch) throw httpError(404, 'AI generation batch not found.');
  return batch;
}

async function getCodingBatch(actor, batchId) {
  const batch = await accessibleCodingBatch(actor, batchId);
  const candidates = await prisma.aIGeneratedQuestion.findMany({ where: { batchId, targetModule: 'CODING_ARENA' }, orderBy: { ordinal: 'asc' }, select: { id: true, ordinal: true, questionType: true, content: true, answerData: true, difficulty: true, marks: true, tags: true, metadata: true, validationStatus: true, validationErrors: true, reviewStatus: true, savedCodingQuestionId: true, savedAt: true, currentRevision: true } });
  return { batch, candidates: candidates.map((c) => ({ ...c, marks: c.marks == null ? null : Number(c.marks), eligibleForSave: c.reviewStatus === 'APPROVED' && c.validationStatus === 'VALID' && !c.savedCodingQuestionId, saved: Boolean(c.savedCodingQuestionId) })) };
}

async function reviewCodingCandidate(actor, batchId, candidateId, action, reviewNote = '') {
  actorId(actor);
  if (!['APPROVE', 'REJECT'].includes(action)) throw httpError(422, 'Action must be APPROVE or REJECT.');
  return prisma.$transaction(async (tx) => {
    const batch = await tx.aIGenerationBatch.findFirst({ where: { id: batchId, ...(actor.role === 'ADMIN' ? {} : { createdById: actor.id }) }, select: { id: true } });
    if (!batch) throw httpError(404, 'AI generation batch not found.');
    const candidate = await tx.aIGeneratedQuestion.findFirst({ where: { id: candidateId, batchId, targetModule: 'CODING_ARENA' } });
    if (!candidate) throw httpError(404, 'Generated coding candidate not found.');
    if (candidate.savedCodingQuestionId) throw httpError(409, 'A saved candidate cannot be reviewed again.');
    if (action === 'APPROVE' && candidate.validationStatus !== 'VALID') throw httpError(409, 'Only valid candidates can be approved.');
    const updated = await tx.aIGeneratedQuestion.update({ where: { id: candidateId }, data: { reviewStatus: action === 'APPROVE' ? 'APPROVED' : 'REJECTED', reviewedById: actor.id, reviewedAt: new Date() } });
    await tx.aIQuestionReviewEvent.create({ data: { questionId: candidateId, actorId: actor.id, action: action === 'APPROVE' ? 'APPROVED' : 'REJECTED', details: { source: 'AI_GENERATED_CODING', reviewNote } } });
    return { candidate: { id: updated.id, reviewStatus: updated.reviewStatus } };
  });
}

async function saveApprovedCodingCandidate(actor, batchId, candidateId) {
  actorId(actor);
  return prisma.$transaction(async (tx) => {
    const batch = await tx.aIGenerationBatch.findFirst({ where: { id: batchId, ...(actor.role === 'ADMIN' ? {} : { createdById: actor.id }) }, select: { id: true, requirements: true } });
    if (!batch) throw httpError(404, 'AI generation batch not found.');
    const candidate = await tx.aIGeneratedQuestion.findFirst({ where: { id: candidateId, batchId, targetModule: 'CODING_ARENA' } });
    if (!candidate) throw httpError(404, 'Generated coding candidate not found.');
    if (candidate.savedCodingQuestionId) return { status: 'ALREADY_SAVED', questionId: candidate.savedCodingQuestionId };
    if (candidate.reviewStatus !== 'APPROVED' || candidate.validationStatus !== 'VALID') throw httpError(409, 'Only reviewed, approved, valid coding candidates can be saved to the Coding Question Bank.');
    const content = candidate.content || {}; const answerData = candidate.answerData || {};
    const tests = Array.isArray(content.testCases) ? content.testCases : Array.isArray(answerData.testCases) ? answerData.testCases : [];
    if (tests.length < 2 || !tests.some((tc) => tc.isSample) || !tests.some((tc) => !tc.isSample)) throw httpError(422, 'Add at least one sample and one hidden test case before saving this AI coding candidate.');
    const candidateLanguages = Array.isArray(content.supportedLanguages) ? content.supportedLanguages : [];
    if (candidateLanguages.some((language) => !SUPPORTED_LANGUAGES.includes(language))) throw httpError(422, 'The AI candidate contains unsupported programming languages and cannot be saved.');
    const supportedLanguages = candidateLanguages.length ? candidateLanguages : [...SUPPORTED_LANGUAGES];
    const referenceLanguage = String(answerData.referenceLanguage || '');
    if (referenceLanguage && !SUPPORTED_LANGUAGES.includes(referenceLanguage)) throw httpError(422, 'The AI candidate reference solution language is not supported.');
    const title = String(content.title || candidate.title || '').trim();
    if (title.length < 3) throw httpError(422, 'A coding question title is required.');
    const slug = String(content.slug || `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${String(candidateId).slice(0, 8)}`).slice(0, 200);
    const existing = await tx.codingQuestion.findUnique({ where: { slug }, select: { id: true } });
    if (existing) throw httpError(409, 'A question with this slug already exists.');
    const rawTags = Array.isArray(candidate.tags)
      ? candidate.tags
      : Array.isArray(content.tags)
        ? content.tags
        : [];
    const tagNames = [...new Set(rawTags.map((t) => String(t || '').trim()).filter((t) => t.length > 0 && t.length <= 80))];
    const tagRecords = [];
    for (const name of tagNames) {
      const tagSlug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
      if (!tagSlug) continue;
      const tag = await tx.codingQuestionTag.upsert({
        where: { slug: tagSlug },
        create: { name, slug: tagSlug },
        update: {},
        select: { id: true },
      });
      tagRecords.push(tag);
    }
    const hints = Array.isArray(content.hints) ? content.hints.map((h) => String(h)).filter(Boolean) : [];
    const editorial = content.editorial || answerData.editorial || undefined;
    const referenceSolution = answerData.referenceSolution || content.referenceSolution || undefined;
    const question = await tx.codingQuestion.create({
      data: {
        slug,
        title,
        difficulty: candidate.difficulty || content.difficulty || 'MEDIUM',
        statement: String(content.statement || content.prompt || '').trim(),
        inputFormat: String(content.inputFormat || ''),
        outputFormat: String(content.outputFormat || ''),
        constraints: String(content.constraints || ''),
        hints,
        editorial: editorial ? String(editorial) : undefined,
        referenceSolution: referenceSolution ? String(referenceSolution) : undefined,
        timeLimitMs: Number(content.timeLimitMs || 2000),
        memoryLimitKb: Number(content.memoryLimitKb || 262144),
        supportedLanguages,
        referenceLanguage: referenceLanguage || undefined,
        comparisonMode: content.comparisonMode || 'TRIMMED',
        questionOrigin: 'MANUAL',
        status: 'READY',
        reviewStatus: 'APPROVED',
        rightsReviewStatus: 'APPROVED',
        validationStatus: 'PASSED',
        validatedAt: new Date(),
        createdById: actor.id,
        authorName: 'AI Question Studio',
        attribution: 'Generated with AI and approved through the AI Question Studio review workflow.',
        ...(tagRecords.length ? { tags: { create: tagRecords.map((t) => ({ tagId: t.id })) } } : {}),
        testCases: { create: tests.map((tc, idx) => ({ position: idx + 1, input: String(tc.input ?? ''), expectedOutput: String(tc.expectedOutput ?? ''), isSample: Boolean(tc.isSample), weight: Number(tc.weight || 1) })) },
      },
      select: { id: true, title: true, status: true },
    });
    await tx.codingQuestionVersion.create({ data: { questionId: question.id, version: 1, snapshot: { ...content, title, statement: String(content.statement || content.prompt || '') }, status: 'READY', validatedAt: new Date() } });
    const updated = await tx.aIGeneratedQuestion.updateMany({ where: { id: candidateId, reviewStatus: 'APPROVED', validationStatus: 'VALID', savedCodingQuestionId: null }, data: { savedCodingQuestionId: question.id, savedAt: new Date() } });
    if (updated.count !== 1) throw httpError(409, 'This candidate changed while it was being saved. Retry.');
    const savedCount = await tx.aIGeneratedQuestion.count({ where: { batchId, targetModule: 'CODING_ARENA', savedCodingQuestionId: { not: null } } });
    await tx.aIGenerationBatch.update({ where: { id: batchId }, data: { savedCount } });
    return { status: 'SAVED', questionId: question.id, question };
  }, { isolationLevel: 'Serializable' });
}

module.exports = { getCodingBatch, reviewCodingCandidate, saveApprovedCodingCandidate };
