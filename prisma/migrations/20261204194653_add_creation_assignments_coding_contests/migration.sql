-- CreateEnum
CREATE TYPE "CreationModule" AS ENUM ('ASSESSMENT', 'CODING_CONTEST');

-- CreateEnum
CREATE TYPE "CreationAssignmentStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CodingContestStatus" AS ENUM ('DRAFT', 'UNDER_REVIEW', 'APPROVED', 'PUBLISHED', 'PAUSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ProblemDifficulty" AS ENUM ('EASY', 'MEDIUM', 'HARD');

-- CreateTable
CREATE TABLE "CreationAssignment" (
    "id" UUID NOT NULL,
    "moduleType" "CreationModule" NOT NULL,
    "facultyId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "title" VARCHAR(180) NOT NULL,
    "description" TEXT,
    "instructions" TEXT,
    "requirements" JSONB,
    "expectedQuestionTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "marksConfig" JSONB,
    "deadline" TIMESTAMP(3),
    "status" "CreationAssignmentStatus" NOT NULL DEFAULT 'PENDING',
    "targetAssessmentId" UUID,
    "targetContestId" UUID,
    "respondedAt" TIMESTAMP(3),
    "responseNote" TEXT,
    "submittedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reassignedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreationAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingContest" (
    "id" UUID NOT NULL,
    "title" VARCHAR(180) NOT NULL,
    "description" TEXT,
    "instructions" TEXT,
    "status" "CodingContestStatus" NOT NULL DEFAULT 'DRAFT',
    "creatorId" UUID NOT NULL,
    "assignmentId" UUID,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "durationMinutes" INTEGER,
    "allowedLanguages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scoringConfig" JSONB,
    "maxProblems" INTEGER NOT NULL DEFAULT 10,
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodingContest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingProblem" (
    "id" UUID NOT NULL,
    "contestId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "title" VARCHAR(180) NOT NULL,
    "statement" TEXT NOT NULL,
    "inputFormat" TEXT,
    "outputFormat" TEXT,
    "constraints" TEXT,
    "examples" JSONB NOT NULL DEFAULT '[]',
    "difficulty" "ProblemDifficulty" NOT NULL DEFAULT 'EASY',
    "marks" DECIMAL(8,2) NOT NULL DEFAULT 1,
    "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodingProblem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingTestCase" (
    "id" UUID NOT NULL,
    "problemId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "input" TEXT NOT NULL,
    "expectedOutput" TEXT NOT NULL,
    "isSample" BOOLEAN NOT NULL DEFAULT false,
    "weight" DECIMAL(5,2) NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodingTestCase_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CreationAssignment_targetContestId_key" ON "CreationAssignment"("targetContestId");

-- CreateIndex
CREATE INDEX "CreationAssignment_facultyId_status_idx" ON "CreationAssignment"("facultyId", "status");

-- CreateIndex
CREATE INDEX "CreationAssignment_createdById_idx" ON "CreationAssignment"("createdById");

-- CreateIndex
CREATE INDEX "CreationAssignment_moduleType_status_idx" ON "CreationAssignment"("moduleType", "status");

-- CreateIndex
CREATE INDEX "CreationAssignment_deadline_idx" ON "CreationAssignment"("deadline");

-- CreateIndex
CREATE INDEX "CodingContest_creatorId_status_idx" ON "CodingContest"("creatorId", "status");

-- CreateIndex
CREATE INDEX "CodingContest_status_startsAt_idx" ON "CodingContest"("status", "startsAt");

-- CreateIndex
CREATE INDEX "CodingProblem_contestId_idx" ON "CodingProblem"("contestId");

-- CreateIndex
CREATE UNIQUE INDEX "CodingProblem_contestId_position_key" ON "CodingProblem"("contestId", "position");

-- CreateIndex
CREATE INDEX "CodingTestCase_problemId_idx" ON "CodingTestCase"("problemId");

-- CreateIndex
CREATE UNIQUE INDEX "CodingTestCase_problemId_position_key" ON "CodingTestCase"("problemId", "position");

-- AddForeignKey
ALTER TABLE "CreationAssignment" ADD CONSTRAINT "CreationAssignment_facultyId_fkey" FOREIGN KEY ("facultyId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreationAssignment" ADD CONSTRAINT "CreationAssignment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreationAssignment" ADD CONSTRAINT "CreationAssignment_targetAssessmentId_fkey" FOREIGN KEY ("targetAssessmentId") REFERENCES "Assessment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreationAssignment" ADD CONSTRAINT "CreationAssignment_targetContestId_fkey" FOREIGN KEY ("targetContestId") REFERENCES "CodingContest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingContest" ADD CONSTRAINT "CodingContest_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingProblem" ADD CONSTRAINT "CodingProblem_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "CodingContest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingTestCase" ADD CONSTRAINT "CodingTestCase_problemId_fkey" FOREIGN KEY ("problemId") REFERENCES "CodingProblem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
