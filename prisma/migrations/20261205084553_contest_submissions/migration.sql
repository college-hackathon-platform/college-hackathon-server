-- CreateEnum
CREATE TYPE "CodingSubmissionVerdict" AS ENUM ('PENDING', 'QUEUED', 'RUNNING', 'ACCEPTED', 'WRONG_ANSWER', 'TIME_LIMIT_EXCEEDED', 'MEMORY_LIMIT_EXCEEDED', 'COMPILATION_ERROR', 'RUNTIME_ERROR', 'INTERNAL_ERROR');

-- AlterTable
ALTER TABLE "CodingContest" ADD COLUMN     "resultsReleased" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "resultsReleasedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CodingContestParticipant" (
    "id" UUID NOT NULL,
    "contestId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "registeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "score" DECIMAL(8,2) NOT NULL DEFAULT 0,

    CONSTRAINT "CodingContestParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodingContestSubmission" (
    "id" UUID NOT NULL,
    "contestId" UUID NOT NULL,
    "problemId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "participantId" UUID,
    "language" VARCHAR(50) NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "verdict" "CodingSubmissionVerdict" NOT NULL DEFAULT 'PENDING',
    "score" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "passedTestCases" INTEGER NOT NULL DEFAULT 0,
    "totalTestCases" INTEGER NOT NULL DEFAULT 0,
    "executionTimeMs" INTEGER,
    "memoryUsedKb" INTEGER,
    "compileOutput" TEXT,
    "testCaseResults" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodingContestSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CodingContestParticipant_contestId_score_idx" ON "CodingContestParticipant"("contestId", "score");

-- CreateIndex
CREATE INDEX "CodingContestParticipant_userId_idx" ON "CodingContestParticipant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CodingContestParticipant_contestId_userId_key" ON "CodingContestParticipant"("contestId", "userId");

-- CreateIndex
CREATE INDEX "CodingContestSubmission_contestId_userId_idx" ON "CodingContestSubmission"("contestId", "userId");

-- CreateIndex
CREATE INDEX "CodingContestSubmission_contestId_problemId_idx" ON "CodingContestSubmission"("contestId", "problemId");

-- CreateIndex
CREATE INDEX "CodingContestSubmission_createdAt_idx" ON "CodingContestSubmission"("createdAt");

-- AddForeignKey
ALTER TABLE "CodingContestParticipant" ADD CONSTRAINT "CodingContestParticipant_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "CodingContest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingContestParticipant" ADD CONSTRAINT "CodingContestParticipant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingContestSubmission" ADD CONSTRAINT "CodingContestSubmission_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "CodingContest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingContestSubmission" ADD CONSTRAINT "CodingContestSubmission_problemId_fkey" FOREIGN KEY ("problemId") REFERENCES "CodingProblem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingContestSubmission" ADD CONSTRAINT "CodingContestSubmission_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodingContestSubmission" ADD CONSTRAINT "CodingContestSubmission_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "CodingContestParticipant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
