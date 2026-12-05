-- CreateEnum
CREATE TYPE "ObjectiveGradingPolicy" AS ENUM ('EXACT_MATCH');

-- CreateEnum
CREATE TYPE "ShortAnswerMatchMode" AS ENUM ('EXACT', 'CASE_INSENSITIVE', 'NORMALIZED');

-- CreateEnum
CREATE TYPE "UnansweredAnswerPolicy" AS ENUM ('ZERO_SCORE');

-- CreateEnum
CREATE TYPE "ScoreRoundingMode" AS ENUM ('HALF_UP', 'HALF_EVEN', 'TOWARD_ZERO');

-- AlterTable
ALTER TABLE "Assessment" ADD COLUMN     "allowNegativeTotalScore" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "objectiveGradingPolicy" "ObjectiveGradingPolicy" NOT NULL DEFAULT 'EXACT_MATCH',
ADD COLUMN     "scorePrecision" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "scoreRoundingMode" "ScoreRoundingMode" NOT NULL DEFAULT 'HALF_UP',
ADD COLUMN     "totalMarks" DECIMAL(8,2),
ADD COLUMN     "unansweredAnswerPolicy" "UnansweredAnswerPolicy" NOT NULL DEFAULT 'ZERO_SCORE';

-- AlterTable
ALTER TABLE "AssessmentQuestion" ADD COLUMN     "shortAnswerMatchMode" "ShortAnswerMatchMode";

-- AlterTable
ALTER TABLE "QuestionBankQuestion" ADD COLUMN     "shortAnswerMatchMode" "ShortAnswerMatchMode";

-- Existing automatic short-answer questions use exact matching unless explicitly configured otherwise.
UPDATE "QuestionBankQuestion"
SET "shortAnswerMatchMode" = 'EXACT'
WHERE "questionType" = 'SHORT_ANSWER'
  AND "gradingMode" = 'AUTOMATIC';

UPDATE "AssessmentQuestion"
SET "shortAnswerMatchMode" = 'EXACT'
WHERE "questionType" = 'SHORT_ANSWER'
  AND "gradingMode" = 'AUTOMATIC';

-- CreateTable
CREATE TABLE "AssessmentEvaluationRevision" (
    "id" UUID NOT NULL,
    "assessmentEvaluationId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "evaluatorId" UUID,
    "score" DECIMAL(8,2) NOT NULL,
    "feedback" TEXT,
    "status" "EvaluationStatus" NOT NULL,
    "evaluatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssessmentEvaluationRevision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssessmentEvaluationRevision_assessmentEvaluationId_created_idx" ON "AssessmentEvaluationRevision"("assessmentEvaluationId", "createdAt");

-- CreateIndex
CREATE INDEX "AssessmentEvaluationRevision_evaluatorId_createdAt_idx" ON "AssessmentEvaluationRevision"("evaluatorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentEvaluationRevision_assessmentEvaluationId_revisio_key" ON "AssessmentEvaluationRevision"("assessmentEvaluationId", "revision");

-- AddForeignKey
ALTER TABLE "AssessmentEvaluationRevision" ADD CONSTRAINT "AssessmentEvaluationRevision_assessmentEvaluationId_fkey" FOREIGN KEY ("assessmentEvaluationId") REFERENCES "AssessmentEvaluation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentEvaluationRevision" ADD CONSTRAINT "AssessmentEvaluationRevision_evaluatorId_fkey" FOREIGN KEY ("evaluatorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Preserve each current evaluation as the first revision in the new history table.
INSERT INTO "AssessmentEvaluationRevision" (
    "id",
    "assessmentEvaluationId",
    "revision",
    "evaluatorId",
    "score",
    "feedback",
    "status",
    "evaluatedAt",
    "createdAt"
)
SELECT
    "id",
    "id",
    1,
    "evaluatorId",
    "score",
    "feedback",
    "status",
    "evaluatedAt",
    "updatedAt"
FROM "AssessmentEvaluation";
