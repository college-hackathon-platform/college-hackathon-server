-- CreateEnum
CREATE TYPE "CodingQuestionStatus" AS ENUM ('DRAFT', 'READY', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "CodingQuestionSourceType" AS ENUM ('ORIGINAL', 'LICENSED_DATASET', 'EXTERNAL_METADATA');

-- CreateEnum
CREATE TYPE "OutputComparisonMode" AS ENUM ('EXACT', 'TRIMMED', 'TOKEN', 'FLOAT_TOLERANCE', 'CUSTOM_CHECKER');

-- CreateEnum
CREATE TYPE "CodingContestVisibility" AS ENUM ('PUBLIC', 'PRIVATE', 'INVITATION_ONLY');

-- CreateEnum
CREATE TYPE "CodingRegistrationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CodingJudgeJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CodingImportStatus" AS ENUM ('PENDING', 'VALIDATING', 'COMPLETED', 'FAILED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CodingSubmissionVerdict" ADD VALUE 'PARTIAL_SCORE';
ALTER TYPE "CodingSubmissionVerdict" ADD VALUE 'SYSTEM_ERROR';

-- AlterTable
ALTER TABLE "CodingContest" ADD COLUMN     "bannerUrl" VARCHAR(500),
ADD COLUMN     "category" VARCHAR(80),
ADD COLUMN     "eligibleBatches" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "eligibleBranches" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "eligibleYears" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
ADD COLUMN     "finalizedAt" TIMESTAMP(3),
ADD COLUMN     "freezeAt" TIMESTAMP(3),
ADD COLUMN     "maxAttempts" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "maxParticipants" INTEGER,
ADD COLUMN     "negativeMarking" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "partialScoring" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "registrationDeadline" TIMESTAMP(3),
ADD COLUMN     "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "rulesVersion" VARCHAR(40) NOT NULL DEFAULT 'v1',
ADD COLUMN     "settings" JSONB,
ADD COLUMN     "slug" VARCHAR(220),
ADD COLUMN     "visibility" "CodingContestVisibility" NOT NULL DEFAULT 'PUBLIC';

-- AlterTable
ALTER TABLE "CodingContestSubmission" ADD COLUMN     "attemptNumber" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "judgeMetadata" JSONB,
ADD COLUMN     "judgedAt" TIMESTAMP(3),
ADD COLUMN     "questionVersionId" UUID,
ADD COLUMN     "rejudgeCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "CodingProblem" ADD COLUMN     "codingQuestionId" UUID,
ADD COLUMN     "codingQuestionVersionId" UUID,
ADD COLUMN     "comparisonMode" "OutputComparisonMode",
ADD COLUMN     "memoryLimitKb" INTEGER,
ADD COLUMN     "snapshot" JSONB,
ADD COLUMN     "timeLimitMs" INTEGER,
ADD COLUMN     "topics" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "CodingQuestionSource" (
    "id" UUID NOT NULL,
    "name" VARCHAR(180) NOT NULL,
    "url" VARCHAR(500),
    "license" VARCHAR(180),
    "attribution" TEXT,
    "datasetVersion" VARCHAR(80),
    "kind" "CodingQuestionSourceType" NOT NULL DEFAULT 'ORIGINAL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodingQuestionSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingQuestionTag" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodingQuestionTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingQuestion" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(220) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "difficulty" "ProblemDifficulty" NOT NULL DEFAULT 'EASY',
    "statement" TEXT NOT NULL,
    "inputFormat" TEXT NOT NULL DEFAULT '',
    "outputFormat" TEXT NOT NULL DEFAULT '',
    "constraints" TEXT NOT NULL DEFAULT '',
    "hints" JSONB NOT NULL DEFAULT '[]',
    "editorial" TEXT,
    "referenceSolution" TEXT,
    "referenceLanguage" VARCHAR(40),
    "timeLimitMs" INTEGER NOT NULL DEFAULT 2000,
    "memoryLimitKb" INTEGER NOT NULL DEFAULT 262144,
    "supportedLanguages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "comparisonMode" "OutputComparisonMode" NOT NULL DEFAULT 'TRIMMED',
    "checkerConfig" JSONB,
    "status" "CodingQuestionStatus" NOT NULL DEFAULT 'DRAFT',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "sourceId" UUID,
    "externalId" VARCHAR(200),
    "license" VARCHAR(180),
    "attribution" TEXT,
    "authorName" VARCHAR(200),
    "validatedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodingQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingQuestionTagLink" (
    "questionId" UUID NOT NULL,
    "tagId" UUID NOT NULL,

    CONSTRAINT "CodingQuestionTagLink_pkey" PRIMARY KEY ("questionId","tagId")
);

-- CreateTable
CREATE TABLE "CodingQuestionTestCase" (
    "id" UUID NOT NULL,
    "questionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "groupName" VARCHAR(60),
    "input" TEXT NOT NULL,
    "expectedOutput" TEXT NOT NULL,
    "isSample" BOOLEAN NOT NULL DEFAULT false,
    "weight" DECIMAL(5,2) NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodingQuestionTestCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingQuestionVersion" (
    "id" UUID NOT NULL,
    "questionId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "status" "CodingQuestionStatus" NOT NULL DEFAULT 'DRAFT',
    "validatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodingQuestionVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingImportJob" (
    "id" UUID NOT NULL,
    "sourceId" UUID,
    "createdById" UUID NOT NULL,
    "fileName" VARCHAR(255),
    "format" VARCHAR(20) NOT NULL,
    "status" "CodingImportStatus" NOT NULL DEFAULT 'PENDING',
    "totalRecords" INTEGER NOT NULL DEFAULT 0,
    "importedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "errors" JSONB,
    "summary" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "CodingImportJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingRegistration" (
    "id" UUID NOT NULL,
    "contestId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "status" "CodingRegistrationStatus" NOT NULL DEFAULT 'PENDING',
    "branch" VARCHAR(80),
    "batch" VARCHAR(40),
    "academicYear" INTEGER,
    "rejectionReason" VARCHAR(500),
    "reviewedById" UUID,
    "reviewedAt" TIMESTAMP(3),
    "registeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodingRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingInstructionAcceptance" (
    "id" UUID NOT NULL,
    "contestId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "rulesVersion" VARCHAR(40) NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodingInstructionAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingContestViolation" (
    "id" UUID NOT NULL,
    "contestId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "type" VARCHAR(60) NOT NULL,
    "severity" VARCHAR(20) NOT NULL DEFAULT 'INFO',
    "metadata" JSONB,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodingContestViolation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingSubmissionTestResult" (
    "id" UUID NOT NULL,
    "submissionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "verdict" "CodingSubmissionVerdict" NOT NULL DEFAULT 'PENDING',
    "timeMs" INTEGER,
    "memoryKb" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodingSubmissionTestResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingJudgeJob" (
    "id" UUID NOT NULL,
    "submissionId" UUID NOT NULL,
    "status" "CodingJudgeJobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "CodingJudgeJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CodingQuestionSource_name_key" ON "CodingQuestionSource"("name");

-- CreateIndex
CREATE UNIQUE INDEX "CodingQuestionTag_name_key" ON "CodingQuestionTag"("name");

-- CreateIndex
CREATE UNIQUE INDEX "CodingQuestionTag_slug_key" ON "CodingQuestionTag"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "CodingQuestion_slug_key" ON "CodingQuestion"("slug");

-- CreateIndex
CREATE INDEX "CodingQuestion_status_difficulty_idx" ON "CodingQuestion"("status", "difficulty");

-- CreateIndex
CREATE INDEX "CodingQuestion_difficulty_idx" ON "CodingQuestion"("difficulty");

-- CreateIndex
CREATE INDEX "CodingQuestion_usageCount_idx" ON "CodingQuestion"("usageCount");

-- CreateIndex
CREATE INDEX "CodingQuestion_sourceId_idx" ON "CodingQuestion"("sourceId");

-- CreateIndex
CREATE INDEX "CodingQuestion_externalId_idx" ON "CodingQuestion"("externalId");

-- CreateIndex
CREATE INDEX "CodingQuestionTagLink_tagId_idx" ON "CodingQuestionTagLink"("tagId");

-- CreateIndex
CREATE INDEX "CodingQuestionTestCase_questionId_idx" ON "CodingQuestionTestCase"("questionId");

-- CreateIndex
CREATE UNIQUE INDEX "CodingQuestionTestCase_questionId_position_key" ON "CodingQuestionTestCase"("questionId", "position");

-- CreateIndex
CREATE INDEX "CodingQuestionVersion_questionId_version_idx" ON "CodingQuestionVersion"("questionId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "CodingQuestionVersion_questionId_version_key" ON "CodingQuestionVersion"("questionId", "version");

-- CreateIndex
CREATE INDEX "CodingImportJob_status_startedAt_idx" ON "CodingImportJob"("status", "startedAt");

-- CreateIndex
CREATE INDEX "CodingRegistration_contestId_status_idx" ON "CodingRegistration"("contestId", "status");

-- CreateIndex
CREATE INDEX "CodingRegistration_userId_idx" ON "CodingRegistration"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CodingRegistration_contestId_userId_key" ON "CodingRegistration"("contestId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "CodingInstructionAcceptance_contestId_userId_key" ON "CodingInstructionAcceptance"("contestId", "userId");

-- CreateIndex
CREATE INDEX "CodingContestViolation_contestId_userId_idx" ON "CodingContestViolation"("contestId", "userId");

-- CreateIndex
CREATE INDEX "CodingContestViolation_contestId_occurredAt_idx" ON "CodingContestViolation"("contestId", "occurredAt");

-- CreateIndex
CREATE INDEX "CodingSubmissionTestResult_submissionId_idx" ON "CodingSubmissionTestResult"("submissionId");

-- CreateIndex
CREATE UNIQUE INDEX "CodingSubmissionTestResult_submissionId_position_key" ON "CodingSubmissionTestResult"("submissionId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "CodingJudgeJob_submissionId_key" ON "CodingJudgeJob"("submissionId");

-- CreateIndex
CREATE INDEX "CodingJudgeJob_status_queuedAt_idx" ON "CodingJudgeJob"("status", "queuedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CodingContest_slug_key" ON "CodingContest"("slug");

-- CreateIndex
CREATE INDEX "CodingContest_visibility_status_idx" ON "CodingContest"("visibility", "status");

-- CreateIndex
CREATE INDEX "CodingContestSubmission_verdict_idx" ON "CodingContestSubmission"("verdict");

-- CreateIndex
CREATE INDEX "CodingProblem_codingQuestionId_idx" ON "CodingProblem"("codingQuestionId");

-- AddForeignKey
ALTER TABLE "CodingProblem" ADD CONSTRAINT "CodingProblem_codingQuestionId_fkey" FOREIGN KEY ("codingQuestionId") REFERENCES "CodingQuestion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingProblem" ADD CONSTRAINT "CodingProblem_codingQuestionVersionId_fkey" FOREIGN KEY ("codingQuestionVersionId") REFERENCES "CodingQuestionVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingQuestion" ADD CONSTRAINT "CodingQuestion_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "CodingQuestionSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingQuestion" ADD CONSTRAINT "CodingQuestion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingQuestionTagLink" ADD CONSTRAINT "CodingQuestionTagLink_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "CodingQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingQuestionTagLink" ADD CONSTRAINT "CodingQuestionTagLink_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "CodingQuestionTag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingQuestionTestCase" ADD CONSTRAINT "CodingQuestionTestCase_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "CodingQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingQuestionVersion" ADD CONSTRAINT "CodingQuestionVersion_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "CodingQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingImportJob" ADD CONSTRAINT "CodingImportJob_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "CodingQuestionSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingImportJob" ADD CONSTRAINT "CodingImportJob_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingRegistration" ADD CONSTRAINT "CodingRegistration_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "CodingContest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingRegistration" ADD CONSTRAINT "CodingRegistration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingRegistration" ADD CONSTRAINT "CodingRegistration_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingInstructionAcceptance" ADD CONSTRAINT "CodingInstructionAcceptance_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "CodingContest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingInstructionAcceptance" ADD CONSTRAINT "CodingInstructionAcceptance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingContestViolation" ADD CONSTRAINT "CodingContestViolation_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "CodingContest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingContestViolation" ADD CONSTRAINT "CodingContestViolation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingSubmissionTestResult" ADD CONSTRAINT "CodingSubmissionTestResult_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "CodingContestSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingJudgeJob" ADD CONSTRAINT "CodingJudgeJob_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "CodingContestSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

