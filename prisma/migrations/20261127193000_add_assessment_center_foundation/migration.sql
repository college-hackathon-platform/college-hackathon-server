-- CreateEnum
CREATE TYPE "AssessmentStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'PAUSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "EnrollmentPolicy" AS ENUM ('VOLUNTARY', 'MANDATORY', 'INVITATION', 'EVENT_REGISTRATION');

-- CreateEnum
CREATE TYPE "EnrollmentSource" AS ENUM ('VOLUNTARY', 'MANDATORY', 'INVITATION', 'EVENT_REGISTRATION');

-- CreateEnum
CREATE TYPE "EnrollmentStatus" AS ENUM ('INVITED', 'ELIGIBLE', 'ENROLLED', 'REVOKED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "QuestionBankVisibility" AS ENUM ('PRIVATE', 'SHARED');

-- CreateEnum
CREATE TYPE "QuestionType" AS ENUM ('SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'DESCRIPTIVE', 'SHORT_ANSWER', 'TRUE_FALSE', 'CODING');

-- CreateEnum
CREATE TYPE "GradingMode" AS ENUM ('AUTOMATIC', 'MANUAL', 'CODING');

-- CreateEnum
CREATE TYPE "AttemptStatus" AS ENUM ('IN_PROGRESS', 'SUBMITTED', 'AUTO_SUBMITTED', 'VOID');

-- CreateEnum
CREATE TYPE "SubmissionSource" AS ENUM ('STUDENT', 'SYSTEM', 'ADMIN');

-- CreateEnum
CREATE TYPE "EvaluationStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'RETURNED');

-- CreateEnum
CREATE TYPE "ResultVisibility" AS ENUM ('IMMEDIATE', 'AFTER_CLOSE', 'AFTER_RELEASE');

-- CreateEnum
CREATE TYPE "ResultStatus" AS ENUM ('PENDING', 'READY', 'RELEASED', 'WITHHELD');

-- CreateEnum
CREATE TYPE "ExecutionStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "Assessment" (
    "id" UUID NOT NULL,
    "creatorId" UUID NOT NULL,
    "eventId" UUID,
    "title" VARCHAR(180) NOT NULL,
    "instructions" TEXT NOT NULL DEFAULT '',
    "status" "AssessmentStatus" NOT NULL DEFAULT 'DRAFT',
    "enrollmentPolicy" "EnrollmentPolicy" NOT NULL DEFAULT 'VOLUNTARY',
    "opensAt" TIMESTAMP(3),
    "closesAt" TIMESTAMP(3),
    "durationMinutes" INTEGER NOT NULL,
    "maxAttempts" INTEGER NOT NULL DEFAULT 1,
    "passingScore" DECIMAL(8,2),
    "resultVisibility" "ResultVisibility" NOT NULL DEFAULT 'AFTER_RELEASE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "publishedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Assessment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentEnrollment" (
    "id" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "registrationId" UUID,
    "teamId" UUID,
    "invitedById" UUID,
    "source" "EnrollmentSource" NOT NULL,
    "status" "EnrollmentStatus" NOT NULL DEFAULT 'ELIGIBLE',
    "invitationTokenHash" VARCHAR(64),
    "invitationExpiresAt" TIMESTAMP(3),
    "enrolledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssessmentEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuestionBank" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "name" VARCHAR(180) NOT NULL,
    "visibility" "QuestionBankVisibility" NOT NULL DEFAULT 'PRIVATE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuestionBank_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuestionBankQuestion" (
    "id" UUID NOT NULL,
    "questionBankId" UUID NOT NULL,
    "questionType" "QuestionType" NOT NULL,
    "prompt" TEXT NOT NULL,
    "defaultMarks" DECIMAL(8,2) NOT NULL,
    "negativeMarks" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "gradingMode" "GradingMode" NOT NULL,
    "rubric" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuestionBankQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuestionBankOption" (
    "id" UUID NOT NULL,
    "questionBankQuestionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "isCorrect" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuestionBankOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentQuestion" (
    "id" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "questionBankQuestionId" UUID,
    "questionType" "QuestionType" NOT NULL,
    "prompt" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "marks" DECIMAL(8,2) NOT NULL,
    "negativeMarks" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "gradingMode" "GradingMode" NOT NULL,
    "rubric" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssessmentQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentQuestionOption" (
    "id" UUID NOT NULL,
    "assessmentQuestionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "isCorrect" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssessmentQuestionOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentAttempt" (
    "id" UUID NOT NULL,
    "assessmentEnrollmentId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "status" "AttemptStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "assessmentVersion" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssessmentAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentAnswer" (
    "id" UUID NOT NULL,
    "assessmentAttemptId" UUID NOT NULL,
    "assessmentQuestionId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "answerText" TEXT,
    "codeLanguage" VARCHAR(60),
    "codeStorageKey" VARCHAR(512),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssessmentAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentAnswerOption" (
    "id" UUID NOT NULL,
    "assessmentAnswerId" UUID NOT NULL,
    "assessmentQuestionOptionId" UUID NOT NULL,
    "assessmentQuestionId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssessmentAnswerOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentSubmission" (
    "id" UUID NOT NULL,
    "assessmentAttemptId" UUID NOT NULL,
    "idempotencyKey" VARCHAR(128),
    "source" "SubmissionSource" NOT NULL,
    "answerHash" VARCHAR(64),
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssessmentSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentEvaluation" (
    "id" UUID NOT NULL,
    "assessmentAttemptId" UUID NOT NULL,
    "assessmentQuestionId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "evaluatorId" UUID,
    "score" DECIMAL(8,2) NOT NULL,
    "feedback" TEXT,
    "status" "EvaluationStatus" NOT NULL DEFAULT 'PENDING',
    "evaluatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssessmentEvaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentResult" (
    "id" UUID NOT NULL,
    "assessmentAttemptId" UUID NOT NULL,
    "totalScore" DECIMAL(10,2) NOT NULL,
    "maximumScore" DECIMAL(10,2) NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "status" "ResultStatus" NOT NULL DEFAULT 'PENDING',
    "evaluatedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssessmentResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentExecution" (
    "id" UUID NOT NULL,
    "assessmentAnswerId" UUID NOT NULL,
    "jobKey" VARCHAR(128) NOT NULL,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'QUEUED',
    "language" VARCHAR(60) NOT NULL,
    "testCount" INTEGER NOT NULL DEFAULT 0,
    "passedCount" INTEGER NOT NULL DEFAULT 0,
    "score" DECIMAL(8,2),
    "artifactKey" VARCHAR(512),
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssessmentExecution_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Assessment_status_opensAt_closesAt_idx" ON "Assessment"("status", "opensAt", "closesAt");

-- CreateIndex
CREATE INDEX "Assessment_eventId_status_idx" ON "Assessment"("eventId", "status");

-- CreateIndex
CREATE INDEX "Assessment_creatorId_idx" ON "Assessment"("creatorId");

-- CreateIndex
CREATE INDEX "AssessmentEnrollment_assessmentId_status_idx" ON "AssessmentEnrollment"("assessmentId", "status");

-- CreateIndex
CREATE INDEX "AssessmentEnrollment_userId_status_idx" ON "AssessmentEnrollment"("userId", "status");

-- CreateIndex
CREATE INDEX "AssessmentEnrollment_registrationId_idx" ON "AssessmentEnrollment"("registrationId");

-- CreateIndex
CREATE INDEX "AssessmentEnrollment_teamId_idx" ON "AssessmentEnrollment"("teamId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentEnrollment_id_assessmentId_key" ON "AssessmentEnrollment"("id", "assessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentEnrollment_assessmentId_userId_key" ON "AssessmentEnrollment"("assessmentId", "userId");

-- CreateIndex
CREATE INDEX "QuestionBank_ownerId_visibility_idx" ON "QuestionBank"("ownerId", "visibility");

-- CreateIndex
CREATE INDEX "QuestionBankQuestion_questionBankId_createdAt_idx" ON "QuestionBankQuestion"("questionBankId", "createdAt");

-- CreateIndex
CREATE INDEX "QuestionBankOption_questionBankQuestionId_idx" ON "QuestionBankOption"("questionBankQuestionId");

-- CreateIndex
CREATE UNIQUE INDEX "QuestionBankOption_questionBankQuestionId_position_key" ON "QuestionBankOption"("questionBankQuestionId", "position");

-- CreateIndex
CREATE INDEX "AssessmentQuestion_assessmentId_idx" ON "AssessmentQuestion"("assessmentId");

-- CreateIndex
CREATE INDEX "AssessmentQuestion_questionBankQuestionId_idx" ON "AssessmentQuestion"("questionBankQuestionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentQuestion_id_assessmentId_key" ON "AssessmentQuestion"("id", "assessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentQuestion_assessmentId_position_key" ON "AssessmentQuestion"("assessmentId", "position");

-- CreateIndex
CREATE INDEX "AssessmentQuestionOption_assessmentQuestionId_idx" ON "AssessmentQuestionOption"("assessmentQuestionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentQuestionOption_id_assessmentQuestionId_key" ON "AssessmentQuestionOption"("id", "assessmentQuestionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentQuestionOption_assessmentQuestionId_position_key" ON "AssessmentQuestionOption"("assessmentQuestionId", "position");

-- CreateIndex
CREATE INDEX "AssessmentAttempt_assessmentEnrollmentId_status_idx" ON "AssessmentAttempt"("assessmentEnrollmentId", "status");

-- CreateIndex
CREATE INDEX "AssessmentAttempt_status_expiresAt_idx" ON "AssessmentAttempt"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentAttempt_id_assessmentId_key" ON "AssessmentAttempt"("id", "assessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentAttempt_assessmentEnrollmentId_attemptNumber_key" ON "AssessmentAttempt"("assessmentEnrollmentId", "attemptNumber");

-- CreateIndex
CREATE INDEX "AssessmentAnswer_assessmentId_idx" ON "AssessmentAnswer"("assessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentAnswer_id_assessmentQuestionId_key" ON "AssessmentAnswer"("id", "assessmentQuestionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentAnswer_assessmentAttemptId_assessmentQuestionId_key" ON "AssessmentAnswer"("assessmentAttemptId", "assessmentQuestionId");

-- CreateIndex
CREATE INDEX "AssessmentAnswerOption_assessmentQuestionOptionId_idx" ON "AssessmentAnswerOption"("assessmentQuestionOptionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentAnswerOption_assessmentAnswerId_assessmentQuestio_key" ON "AssessmentAnswerOption"("assessmentAnswerId", "assessmentQuestionOptionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentSubmission_assessmentAttemptId_key" ON "AssessmentSubmission"("assessmentAttemptId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentSubmission_idempotencyKey_key" ON "AssessmentSubmission"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AssessmentSubmission_submittedAt_idx" ON "AssessmentSubmission"("submittedAt");

-- CreateIndex
CREATE INDEX "AssessmentEvaluation_assessmentId_status_idx" ON "AssessmentEvaluation"("assessmentId", "status");

-- CreateIndex
CREATE INDEX "AssessmentEvaluation_evaluatorId_status_idx" ON "AssessmentEvaluation"("evaluatorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentEvaluation_assessmentAttemptId_assessmentQuestion_key" ON "AssessmentEvaluation"("assessmentAttemptId", "assessmentQuestionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentResult_assessmentAttemptId_key" ON "AssessmentResult"("assessmentAttemptId");

-- CreateIndex
CREATE INDEX "AssessmentResult_status_releasedAt_idx" ON "AssessmentResult"("status", "releasedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentExecution_jobKey_key" ON "AssessmentExecution"("jobKey");

-- CreateIndex
CREATE INDEX "AssessmentExecution_status_queuedAt_idx" ON "AssessmentExecution"("status", "queuedAt");

-- CreateIndex
CREATE INDEX "AssessmentExecution_assessmentAnswerId_queuedAt_idx" ON "AssessmentExecution"("assessmentAnswerId", "queuedAt");

-- AddForeignKey
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEnrollment" ADD CONSTRAINT "AssessmentEnrollment_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEnrollment" ADD CONSTRAINT "AssessmentEnrollment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEnrollment" ADD CONSTRAINT "AssessmentEnrollment_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "EventRegistration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEnrollment" ADD CONSTRAINT "AssessmentEnrollment_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEnrollment" ADD CONSTRAINT "AssessmentEnrollment_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuestionBank" ADD CONSTRAINT "QuestionBank_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuestionBankQuestion" ADD CONSTRAINT "QuestionBankQuestion_questionBankId_fkey" FOREIGN KEY ("questionBankId") REFERENCES "QuestionBank"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuestionBankOption" ADD CONSTRAINT "QuestionBankOption_questionBankQuestionId_fkey" FOREIGN KEY ("questionBankQuestionId") REFERENCES "QuestionBankQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentQuestion" ADD CONSTRAINT "AssessmentQuestion_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentQuestion" ADD CONSTRAINT "AssessmentQuestion_questionBankQuestionId_fkey" FOREIGN KEY ("questionBankQuestionId") REFERENCES "QuestionBankQuestion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentQuestionOption" ADD CONSTRAINT "AssessmentQuestionOption_assessmentQuestionId_fkey" FOREIGN KEY ("assessmentQuestionId") REFERENCES "AssessmentQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentAttempt" ADD CONSTRAINT "AssessmentAttempt_assessmentEnrollmentId_assessmentId_fkey" FOREIGN KEY ("assessmentEnrollmentId", "assessmentId") REFERENCES "AssessmentEnrollment"("id", "assessmentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentAnswer" ADD CONSTRAINT "AssessmentAnswer_assessmentAttemptId_assessmentId_fkey" FOREIGN KEY ("assessmentAttemptId", "assessmentId") REFERENCES "AssessmentAttempt"("id", "assessmentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentAnswer" ADD CONSTRAINT "AssessmentAnswer_assessmentQuestionId_assessmentId_fkey" FOREIGN KEY ("assessmentQuestionId", "assessmentId") REFERENCES "AssessmentQuestion"("id", "assessmentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentAnswerOption" ADD CONSTRAINT "AssessmentAnswerOption_assessmentAnswerId_assessmentQuesti_fkey" FOREIGN KEY ("assessmentAnswerId", "assessmentQuestionId") REFERENCES "AssessmentAnswer"("id", "assessmentQuestionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentAnswerOption" ADD CONSTRAINT "AssessmentAnswerOption_assessmentQuestionOptionId_assessme_fkey" FOREIGN KEY ("assessmentQuestionOptionId", "assessmentQuestionId") REFERENCES "AssessmentQuestionOption"("id", "assessmentQuestionId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentSubmission" ADD CONSTRAINT "AssessmentSubmission_assessmentAttemptId_fkey" FOREIGN KEY ("assessmentAttemptId") REFERENCES "AssessmentAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEvaluation" ADD CONSTRAINT "AssessmentEvaluation_assessmentAttemptId_assessmentId_fkey" FOREIGN KEY ("assessmentAttemptId", "assessmentId") REFERENCES "AssessmentAttempt"("id", "assessmentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEvaluation" ADD CONSTRAINT "AssessmentEvaluation_assessmentQuestionId_assessmentId_fkey" FOREIGN KEY ("assessmentQuestionId", "assessmentId") REFERENCES "AssessmentQuestion"("id", "assessmentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEvaluation" ADD CONSTRAINT "AssessmentEvaluation_evaluatorId_fkey" FOREIGN KEY ("evaluatorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentResult" ADD CONSTRAINT "AssessmentResult_assessmentAttemptId_fkey" FOREIGN KEY ("assessmentAttemptId") REFERENCES "AssessmentAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentExecution" ADD CONSTRAINT "AssessmentExecution_assessmentAnswerId_fkey" FOREIGN KEY ("assessmentAnswerId") REFERENCES "AssessmentAnswer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
