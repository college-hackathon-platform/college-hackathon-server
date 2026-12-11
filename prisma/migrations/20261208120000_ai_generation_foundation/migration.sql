-- Additive AI question-generation foundation and searchable Assessment Question Bank metadata.
-- This migration deliberately does not create or alter Assessment snapshots or CodeArena content models.

CREATE TYPE "QuestionDifficulty" AS ENUM ('EASY', 'MEDIUM', 'HARD');
CREATE TYPE "AITargetModule" AS ENUM ('ASSESSMENT', 'CODING_ARENA');
CREATE TYPE "AIGenerationStatus" AS ENUM ('PENDING', 'GENERATING', 'GENERATED', 'PARTIAL', 'FAILED', 'CANCELLED');
CREATE TYPE "AIGeneratedQuestionType" AS ENUM ('SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'DESCRIPTIVE', 'SHORT_ANSWER', 'TRUE_FALSE', 'CODING');
CREATE TYPE "AIValidationStatus" AS ENUM ('PENDING', 'VALID', 'INVALID');
CREATE TYPE "AIReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "AIUsageStatus" AS ENUM ('RESERVED', 'SUCCEEDED', 'FAILED', 'RATE_LIMITED', 'TIMED_OUT');
CREATE TYPE "AIQuestionReviewAction" AS ENUM ('EDITED', 'REGENERATED', 'APPROVED', 'REJECTED', 'SAVED', 'CANCELLED');

ALTER TABLE "QuestionBankQuestion"
  ADD COLUMN "explanation" TEXT,
  ADD COLUMN "difficulty" "QuestionDifficulty",
  ADD COLUMN "subject" VARCHAR(180),
  ADD COLUMN "topic" VARCHAR(180),
  ADD COLUMN "subtopics" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "language" VARCHAR(35);

CREATE TABLE "QuestionBankTag" (
  "id" UUID NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "slug" VARCHAR(80) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "QuestionBankTag_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "QuestionBankQuestionTagLink" (
  "questionId" UUID NOT NULL,
  "tagId" UUID NOT NULL,
  CONSTRAINT "QuestionBankQuestionTagLink_pkey" PRIMARY KEY ("questionId", "tagId")
);

CREATE TABLE "AIGenerationBatch" (
  "id" UUID NOT NULL,
  "createdById" UUID NOT NULL,
  "targetModule" "AITargetModule" NOT NULL,
  "targetAssessmentId" UUID,
  "targetQuestionBankId" UUID,
  "targetContestId" UUID,
  "provider" VARCHAR(40) NOT NULL,
  "model" VARCHAR(160) NOT NULL,
  "requirements" JSONB NOT NULL,
  "instructions" TEXT,
  "status" "AIGenerationStatus" NOT NULL DEFAULT 'PENDING',
  "requestedCount" INTEGER NOT NULL,
  "generatedCount" INTEGER NOT NULL DEFAULT 0,
  "validatedCount" INTEGER NOT NULL DEFAULT 0,
  "approvedCount" INTEGER NOT NULL DEFAULT 0,
  "savedCount" INTEGER NOT NULL DEFAULT 0,
  "rejectedCount" INTEGER NOT NULL DEFAULT 0,
  "errorMetadata" JSONB,
  "idempotencyKey" VARCHAR(128),
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AIGenerationBatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AIGeneratedQuestion" (
  "id" UUID NOT NULL,
  "batchId" UUID NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "targetModule" "AITargetModule" NOT NULL,
  "questionType" "AIGeneratedQuestionType" NOT NULL,
  "content" JSONB NOT NULL,
  "answerData" JSONB,
  "explanation" TEXT,
  "difficulty" "QuestionDifficulty",
  "marks" DECIMAL(8,2),
  "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "metadata" JSONB,
  "validationStatus" "AIValidationStatus" NOT NULL DEFAULT 'PENDING',
  "validationErrors" JSONB,
  "reviewStatus" "AIReviewStatus" NOT NULL DEFAULT 'PENDING',
  "reviewedById" UUID,
  "reviewedAt" TIMESTAMP(3),
  "savedAssessmentQuestionId" UUID,
  "savedCodingQuestionId" UUID,
  "savedAt" TIMESTAMP(3),
  "duplicateMetadata" JSONB,
  "currentRevision" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AIGeneratedQuestion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AIGeneratedQuestionRevision" (
  "id" UUID NOT NULL,
  "questionId" UUID NOT NULL,
  "revision" INTEGER NOT NULL,
  "content" JSONB NOT NULL,
  "answerData" JSONB,
  "explanation" TEXT,
  "difficulty" "QuestionDifficulty",
  "marks" DECIMAL(8,2),
  "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "metadata" JSONB,
  "changedById" UUID NOT NULL,
  "changeReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AIGeneratedQuestionRevision_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AIGenerationUsage" (
  "id" UUID NOT NULL,
  "batchId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "provider" VARCHAR(40) NOT NULL,
  "model" VARCHAR(160) NOT NULL,
  "inputTokens" INTEGER,
  "outputTokens" INTEGER,
  "totalTokens" INTEGER,
  "reservedTokens" INTEGER NOT NULL DEFAULT 0,
  "requestDurationMs" INTEGER,
  "attemptNumber" INTEGER NOT NULL DEFAULT 1,
  "requestNumber" INTEGER NOT NULL,
  "requestId" VARCHAR(160) NOT NULL,
  "status" "AIUsageStatus" NOT NULL,
  "errorCategory" VARCHAR(80),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AIGenerationUsage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AIQuestionReviewEvent" (
  "id" UUID NOT NULL,
  "questionId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "action" "AIQuestionReviewAction" NOT NULL,
  "revisionId" UUID,
  "previousRevisionId" UUID,
  "details" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AIQuestionReviewEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "QuestionBankTag_name_key" ON "QuestionBankTag"("name");
CREATE UNIQUE INDEX "QuestionBankTag_slug_key" ON "QuestionBankTag"("slug");
CREATE INDEX "QuestionBankQuestionTagLink_tagId_idx" ON "QuestionBankQuestionTagLink"("tagId");
CREATE UNIQUE INDEX "AIGenerationBatch_createdById_idempotencyKey_key" ON "AIGenerationBatch"("createdById", "idempotencyKey");
CREATE INDEX "AIGenerationBatch_createdById_createdAt_idx" ON "AIGenerationBatch"("createdById", "createdAt");
CREATE INDEX "AIGenerationBatch_targetModule_status_createdAt_idx" ON "AIGenerationBatch"("targetModule", "status", "createdAt");
CREATE INDEX "AIGenerationBatch_targetAssessmentId_idx" ON "AIGenerationBatch"("targetAssessmentId");
CREATE INDEX "AIGenerationBatch_targetQuestionBankId_idx" ON "AIGenerationBatch"("targetQuestionBankId");
CREATE INDEX "AIGenerationBatch_targetContestId_idx" ON "AIGenerationBatch"("targetContestId");
CREATE UNIQUE INDEX "AIGeneratedQuestion_savedAssessmentQuestionId_key" ON "AIGeneratedQuestion"("savedAssessmentQuestionId");
CREATE UNIQUE INDEX "AIGeneratedQuestion_savedCodingQuestionId_key" ON "AIGeneratedQuestion"("savedCodingQuestionId");
CREATE UNIQUE INDEX "AIGeneratedQuestion_batchId_ordinal_key" ON "AIGeneratedQuestion"("batchId", "ordinal");
CREATE INDEX "AIGeneratedQuestion_batchId_validationStatus_reviewStatus_idx" ON "AIGeneratedQuestion"("batchId", "validationStatus", "reviewStatus");
CREATE INDEX "AIGeneratedQuestion_targetModule_questionType_difficulty_idx" ON "AIGeneratedQuestion"("targetModule", "questionType", "difficulty");
CREATE INDEX "AIGeneratedQuestion_reviewedById_reviewedAt_idx" ON "AIGeneratedQuestion"("reviewedById", "reviewedAt");
CREATE UNIQUE INDEX "AIGeneratedQuestionRevision_questionId_revision_key" ON "AIGeneratedQuestionRevision"("questionId", "revision");
CREATE INDEX "AIGeneratedQuestionRevision_questionId_createdAt_idx" ON "AIGeneratedQuestionRevision"("questionId", "createdAt");
CREATE UNIQUE INDEX "AIGenerationUsage_batchId_requestNumber_key" ON "AIGenerationUsage"("batchId", "requestNumber");
CREATE UNIQUE INDEX "AIGenerationUsage_batchId_requestId_key" ON "AIGenerationUsage"("batchId", "requestId");
CREATE INDEX "AIGenerationUsage_batchId_attemptNumber_requestNumber_idx" ON "AIGenerationUsage"("batchId", "attemptNumber", "requestNumber");
CREATE INDEX "AIGenerationUsage_userId_createdAt_idx" ON "AIGenerationUsage"("userId", "createdAt");
CREATE INDEX "AIGenerationUsage_provider_model_createdAt_idx" ON "AIGenerationUsage"("provider", "model", "createdAt");
CREATE INDEX "AIGenerationUsage_batchId_createdAt_idx" ON "AIGenerationUsage"("batchId", "createdAt");
CREATE INDEX "AIQuestionReviewEvent_questionId_createdAt_idx" ON "AIQuestionReviewEvent"("questionId", "createdAt");
CREATE INDEX "AIQuestionReviewEvent_actorId_createdAt_idx" ON "AIQuestionReviewEvent"("actorId", "createdAt");
CREATE INDEX "QuestionBankQuestion_questionBankId_difficulty_idx" ON "QuestionBankQuestion"("questionBankId", "difficulty");
CREATE INDEX "QuestionBankQuestion_subject_topic_idx" ON "QuestionBankQuestion"("subject", "topic");

ALTER TABLE "QuestionBankQuestionTagLink" ADD CONSTRAINT "QuestionBankQuestionTagLink_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "QuestionBankQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "QuestionBankQuestionTagLink" ADD CONSTRAINT "QuestionBankQuestionTagLink_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "QuestionBankTag"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AIGenerationBatch" ADD CONSTRAINT "AIGenerationBatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AIGenerationBatch" ADD CONSTRAINT "AIGenerationBatch_targetAssessmentId_fkey" FOREIGN KEY ("targetAssessmentId") REFERENCES "Assessment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AIGenerationBatch" ADD CONSTRAINT "AIGenerationBatch_targetQuestionBankId_fkey" FOREIGN KEY ("targetQuestionBankId") REFERENCES "QuestionBank"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AIGenerationBatch" ADD CONSTRAINT "AIGenerationBatch_targetContestId_fkey" FOREIGN KEY ("targetContestId") REFERENCES "CodingContest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AIGeneratedQuestion" ADD CONSTRAINT "AIGeneratedQuestion_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "AIGenerationBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AIGeneratedQuestion" ADD CONSTRAINT "AIGeneratedQuestion_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AIGeneratedQuestion" ADD CONSTRAINT "AIGeneratedQuestion_savedAssessmentQuestionId_fkey" FOREIGN KEY ("savedAssessmentQuestionId") REFERENCES "QuestionBankQuestion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AIGeneratedQuestion" ADD CONSTRAINT "AIGeneratedQuestion_savedCodingQuestionId_fkey" FOREIGN KEY ("savedCodingQuestionId") REFERENCES "CodingQuestion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AIGeneratedQuestionRevision" ADD CONSTRAINT "AIGeneratedQuestionRevision_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "AIGeneratedQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AIGeneratedQuestionRevision" ADD CONSTRAINT "AIGeneratedQuestionRevision_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AIGenerationUsage" ADD CONSTRAINT "AIGenerationUsage_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "AIGenerationBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AIGenerationUsage" ADD CONSTRAINT "AIGenerationUsage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AIQuestionReviewEvent" ADD CONSTRAINT "AIQuestionReviewEvent_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "AIGeneratedQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AIQuestionReviewEvent" ADD CONSTRAINT "AIQuestionReviewEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AIQuestionReviewEvent" ADD CONSTRAINT "AIQuestionReviewEvent_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "AIGeneratedQuestionRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AIQuestionReviewEvent" ADD CONSTRAINT "AIQuestionReviewEvent_previousRevisionId_fkey" FOREIGN KEY ("previousRevisionId") REFERENCES "AIGeneratedQuestionRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;
