-- AlterTable
ALTER TABLE "AssessmentEvaluation" ADD COLUMN     "comment" TEXT;

-- AlterTable
ALTER TABLE "AssessmentEvaluationRevision" ADD COLUMN     "comment" TEXT;

-- AlterTable
ALTER TABLE "EventEvaluatorInvitation" ALTER COLUMN "designation" DROP DEFAULT;
